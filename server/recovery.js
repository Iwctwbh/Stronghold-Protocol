import { randomBytes, createCipheriv, createDecipheriv, createHash, createHmac } from 'node:crypto';
import { readFile, unlink, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { APP_VERSION } from '../shared/constants.js';
import { privateFolder, writePrivateFile } from './journalSink.js';
import { unpackState } from './portableCheckpoint.js';

const ttl = 7 * 86400000;
const maxSave = 4 * 1024 * 1024;
const maxBackup = maxSave + 64 * 1024;
const backupFormat = 'sp-recovery-backup/2';
const random = () => randomBytes(16).toString('hex');
const digest = s => createHash('sha256').update(s).digest('hex');
const pending = new Map();
const live = new Set();
let lastClean = 0;

async function directory(mounts) {
  const folder = privateFolder('logs/recovery', mounts);
  if (!folder) throw Error('unsafe recovery path');
  const actual = await folder();
  if (Date.now() - lastClean > 3600000) {
    lastClean = Date.now();
    void clean(actual).catch(() => {});
  }
  return actual;
}

async function clean(folder) {
  for (const name of await readdir(folder)) {
    if (!/^[a-f0-9]{64}\.save(?:\.tmp)?$/.test(name)) continue;
    const path = join(folder, name);
    if ((await stat(path)).mtimeMs < Date.now() - ttl) await unlink(path);
  }
}

function suppliedAuthKey() {
  const secret = process.env.SP_RECOVERY_SECRET;
  return typeof secret === 'string' && secret.length >= 32 ? secret : null;
}

// Only legacy v2 backups depend on an old server key. Never create one for a new installation.
async function authKey(mounts) {
  const supplied = suppliedAuthKey();
  if (supplied) return createHash('sha256').update(supplied).digest();
  return readFile(join(await directory(mounts), '.recovery-auth.key'));
}

function backupKey(id, key) {
  return createHmac('sha256', key).update(backupFormat).update('\0').update(id).digest();
}

const portable = 'sp-recovery-backup/3';

function portableSave(backup, ticket) {
  if (typeof backup.body !== 'string' || !Number.isSafeInteger(backup.size)
    || backup.size < 1 || backup.size > maxBackup) throw Error('backup');
  const buf = Buffer.from(backup.body, 'base64');
  if (buf.length !== backup.size || buf.toString('base64') !== backup.body
    || digest(buf).slice(0, 32) !== backup.id) throw Error('backup');
  const save = JSON.parse(buf.toString());
  if (!save || save.app !== APP_VERSION || live.has(save.group)
    || typeof save.group !== 'string' || !/^[a-f0-9]{32}$/.test(save.group) || save.ticketHash !== digest(ticket.slice(0, 64))
    || !['open', 'ready'].includes(save.boundary) || !['coop', 'solo'].includes(save.mode)
    || typeof save.version !== 'string' || typeof save.difficulty !== 'string' || typeof save.soloUnlimited !== 'boolean'
    || (save.modeId !== null && typeof save.modeId !== 'string') || !Array.isArray(save.seats)
    || save.seats.length > (save.mode === 'solo' ? 1 : 4)) throw Error('metadata');
  const state = unpackState(save.bytes);
  if (!save.claims || typeof save.claims !== 'object' || Array.isArray(save.claims)
    || Object.keys(save.claims).some(key => !/^[a-f0-9]{64}$/.test(key))) throw Error('claim');
  const seat = save.claims[digest(ticket.slice(64))];
  if (state.fields.round !== save.round || state.seats.length !== save.seats.length
    || new Set(save.seats.map(s => s.seat)).size !== save.seats.length
    || new Set(save.seats.map(s => s.playerId)).size !== save.seats.length) throw Error('roster');
  save.seats = save.seats.map(({ seat, isBot, playerId, name }, i) => {
    const row = state.seats[i];
    if (!Number.isInteger(seat) || seat < 0 || seat > 3 || seat !== row.seat
      || typeof isBot !== 'boolean' || typeof row.isBot !== 'boolean' || (isBot && !row.isBot)
      || typeof name !== 'string' || name.length > 128 || typeof playerId !== 'string'
      || !/^[a-zA-Z0-9_-]{1,64}$/.test(playerId) || playerId !== row.playerId) throw Error('seat');
    return { seat, isBot, playerId, name };
  });
  // A human reservation occupied by a temporary bot cannot issue its own receipt.
  // Only a co-op observer may hold the single claim on a completely automated match.
  const players = new Set();
  for (const [i, row] of state.seats.entries()) {
    if ((row.privateSeat === true) !== (row.isBot && !save.seats[i].isBot)) throw Error('claim');
    if (!row.isBot) players.add(row.seat);
  }
  if (!players.size && save.mode === 'coop') players.add(-1);
  const claims = Object.values(save.claims);
  if (!players.has(seat) || claims.length !== players.size || !claims.every(index => players.delete(index))) throw Error('claim');
  save.test = false;
  save.portable = true;
  return { save, seat };
}

async function backupBytes(backup, mounts) {
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)
    || backup.format !== backupFormat || typeof backup.id !== 'string' || !/^[a-f0-9]{32}$/.test(backup.id)
    || !Number.isSafeInteger(backup.size) || backup.size < 28 || backup.size > maxBackup
    || typeof backup.body !== 'string') {
    throw Error('backup');
  }
  const sealed = Buffer.from(backup.body, 'base64');
  if (!sealed.length || sealed.toString('base64') !== backup.body || sealed.length !== backup.size) throw Error('backup');
  const decipher = createDecipheriv('aes-256-gcm', backupKey(backup.id, await authKey(mounts)), sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(12, 28));
  const bytes = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
  if (digest(bytes).slice(0, 32) !== backup.id) throw Error('backup');
  return bytes;
}

// Local encrypted files and v2 receipts remain readable. New browser backups are independent.
export function recoveryWriter(room, seats, send, log, mounts = []) {
  const group = random();
  const people = seats.filter(s => !s.isBot).map(s => ({ id: s.playerId, seat: s.seat }));
  if (!people.length) people.push({ id: room.hostId, seat: -1 });
  let grants = people.map(p => ({ ...p, claim: random() }));
  const { mode, difficulty, modeId, version, soloUnlimited } = room;
  const meta = { group, mode, difficulty, modeId, version, soloUnlimited, cs: room.content?.cs ?? null,
    app: APP_VERSION, seats: seats.map(({ seat, isBot, playerId, name }) => ({
      seat, isBot: isBot && (room.recovery?.seats.find(s => s.seat === seat)?.isBot ?? true), playerId, name,
    })) };
  live.add(group);
  let tail = Promise.resolve();
  const receipts = new Map();
  return {
    close: () => live.delete(group),
    // Keep the roster and grants of already queued boundaries intact after a live handover.
    inherit({ playerId, seat, name }) {
      grants = [...grants.filter(p => p.seat !== -1), { id: playerId, seat, claim: random() }];
      meta.seats = meta.seats.map(s => s.seat === seat ? { ...s, isBot: false, name } : s);
    },
    resend(id) { for (const msg of receipts.get(id)?.values() ?? []) send(id, msg); },
    save(value) {
      if (value.bytes.length > maxSave) return;
      const recipients = grants;
      const roster = meta.seats;
      tail = tail.then(async () => {
        const key = randomBytes(32);
        const secret = key.toString('hex');
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const claims = Object.fromEntries(recipients.map(p => [digest(p.claim), p.seat]));
        const record = { ...meta, seats: roster, claims, ...value, created: Date.now(), portable: true, ticketHash: digest(secret) };
        const payload = Buffer.from(JSON.stringify(record));
        const data = cipher.update(payload);
        const end = cipher.final();
        const bytes = Buffer.concat([iv, cipher.getAuthTag(), data, end]);
        const backup = { format: portable, id: digest(payload).slice(0, 32),
          size: payload.length, body: payload.toString('base64') };
        const writing = directory(mounts).then(folder => writePrivateFile(join(folder, digest(secret) + '.save'), bytes));
        pending.set(secret, writing);
        try {
          for (const { id, claim } of recipients) {
            const msg = { t: 'm.receipt', round: value.round, boundary: value.boundary, ticket: secret + claim,
              backup, startedAt: value.startedAt, serverVersion: APP_VERSION };
            if (!receipts.has(id)) receipts.set(id, new Map());
            receipts.get(id).set(value.round + value.boundary, msg);
            send(id, msg);
          }
        } finally {
          try { await writing; } finally { pending.delete(secret); }
        }
      }).catch(err => log.warn?.('[recovery] ' + err.message));
      return tail;
    },
  };
}

export async function readRecovery(ticket, backup = null, mounts = []) {
  if (typeof ticket !== 'string' || !/^[a-f0-9]{96}$/.test(ticket)) throw Error('ticket');
  if (backup?.format === portable) return portableSave(backup, ticket);
  const secret = ticket.slice(0, 64);
  if (!backup) await pending.get(secret);
  const buf = backup
    ? await backupBytes(backup, mounts)
    : await readFile(join(await directory(mounts), digest(secret) + '.save'));
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), buf.subarray(0, 12));
  cipher.setAuthTag(buf.subarray(12, 28));
  const save = JSON.parse(Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString());
  const seat = save.claims[digest(ticket.slice(64))];
  if (!Number.isInteger(seat) || save.app !== APP_VERSION || Date.now() - save.created > ttl || live.has(save.group)) throw Error('unavailable');
  return { save, seat };
}
