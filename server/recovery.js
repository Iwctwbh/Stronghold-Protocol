import { randomBytes, createCipheriv, createDecipheriv, createHash, createHmac } from 'node:crypto';
import { mkdir, realpath, writeFile, readFile, rename, unlink, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, sep } from 'node:path';
import { APP_VERSION } from '../shared/constants.js';

import { unpackState } from './portableCheckpoint.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const ttl = 7 * 86400000;
const maxSave = 4 * 1024 * 1024;
const maxBackup = maxSave + 64 * 1024;
const backupFormat = 'sp-recovery-backup/2';
const random = () => randomBytes(16).toString('hex');
const digest = s => createHash('sha256').update(s).digest('hex');
const pending = new Map();
const live = new Set();
let lastClean = 0;

async function directory() {
  const folder = resolve(root, 'logs/recovery');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const actual = await realpath(folder);
  for (const name of ['public', 'shared', 'data', 'server']) {
    const rel = relative(await realpath(resolve(root, name)), actual);
    if (!rel || rel !== '..' && !rel.startsWith('..' + sep) && !rel.includes(':')) throw Error('unsafe recovery path');
  }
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
async function authKey() {
  const supplied = suppliedAuthKey();
  if (supplied) return createHash('sha256').update(supplied).digest();
  return readFile(join(await directory(), '.recovery-auth.key'));
}

function backupKey(id, key) {
  return createHmac('sha256', key).update(backupFormat).update('\0').update(id).digest();
}

const portable = 'sp-recovery-backup/3';

function portableSave(backup, ticket) {
  const buf = Buffer.from(backup.body, 'base64');
  if (buf.length > maxBackup || buf.toString('base64') !== backup.body
    || digest(buf).slice(0, 32) !== backup.id) throw Error('backup');
  const save = JSON.parse(buf.toString());
  if (!save || save.app !== APP_VERSION || live.has(save.group)
    || !/^[a-f0-9]{32}$/.test(save.group) || save.ticketHash !== digest(ticket.slice(0, 64))
    || !['open', 'ready'].includes(save.boundary) || !['coop', 'solo'].includes(save.mode)
    || typeof save.version !== 'string' || typeof save.difficulty !== 'string'
    || (save.modeId !== null && typeof save.modeId !== 'string') || !Array.isArray(save.seats)
    || save.seats.length > (save.mode === 'solo' ? 1 : 4)) throw Error('metadata');
  const state = unpackState(save.bytes);
  const seat = save.claims[digest(ticket.slice(64))];
  if (state.fields.round !== save.round || state.seats.length !== save.seats.length
    || new Set(save.seats.map(s => s.seat)).size !== save.seats.length
    || new Set(save.seats.map(s => s.playerId)).size !== save.seats.length) throw Error('roster');
  save.seats = save.seats.map(({ seat, isBot, playerId, name }, i) => {
    const row = state.seats[i];
    if (!Number.isInteger(seat) || seat < 0 || seat > 3 || seat !== row.seat
      || typeof isBot !== 'boolean' || (isBot && !row.isBot)
      || typeof name !== 'string' || name.length > 128 || typeof playerId !== 'string'
      || !/^[a-zA-Z0-9_-]{1,64}$/.test(playerId) || playerId !== row.playerId) throw Error('seat');
    return { seat, isBot, playerId, name };
  });
  if (seat === -1) {
    // When the last player leaves a recovery lobby, the spectator host gets the only
    // receipt. The roster keeps the human reservations while bots play those seats.
    if (save.seats.some((s, i) => !s.isBot || state.seats[i].privateSeat === true)) {
      const allBots = state.seats.every((row, i) => row.isBot === true && row.privateSeat === !save.seats[i].isBot);
      if (save.mode !== 'coop' || Object.keys(save.claims).length !== 1 || !allBots) throw Error('claim');
    }
  } else if (!save.seats.some(s => !s.isBot && s.seat === seat)) throw Error('claim');
  save.test = false;
  save.portable = true;
  return { save, seat };
}

async function backupBytes(backup) {
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)
    || backup.format !== backupFormat || typeof backup.id !== 'string' || !/^[a-f0-9]{32}$/.test(backup.id)
    || !Number.isSafeInteger(backup.size) || backup.size < 28 || backup.size > maxBackup
    || typeof backup.body !== 'string') {
    throw Error('backup');
  }
  const sealed = Buffer.from(backup.body, 'base64');
  if (!sealed.length || sealed.toString('base64') !== backup.body || sealed.length !== backup.size) throw Error('backup');
  const decipher = createDecipheriv('aes-256-gcm', backupKey(backup.id, await authKey()), sealed.subarray(0, 12));
  decipher.setAuthTag(sealed.subarray(12, 28));
  const bytes = Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]);
  if (digest(bytes).slice(0, 32) !== backup.id) throw Error('backup');
  return bytes;
}

// Local encrypted files and v2 receipts remain readable. New browser backups are independent.
export function recoveryWriter(room, seats, send, log) {
  const group = random();
  const people = seats.filter(s => !s.isBot).map(s => ({ id: s.playerId, seat: s.seat }));
  if (!people.length) people.push({ id: room.hostId, seat: -1 });
  const grants = people.map(p => ({ ...p, claim: random() }));
  const claims = Object.fromEntries(grants.map(p => [digest(p.claim), p.seat]));
  const { mode, difficulty, modeId, version, soloUnlimited } = room;
  const meta = { group, claims, mode, difficulty, modeId, version, soloUnlimited, cs: room.content?.cs ?? null,
    app: APP_VERSION, seats: seats.map(({ seat, isBot, playerId, name }) => ({
      seat, isBot: isBot && (room.recovery?.seats.find(s => s.seat === seat)?.isBot ?? true), playerId, name,
    })) };
  live.add(group);
  let tail = Promise.resolve();
  const receipts = new Map();
  return {
    close: () => live.delete(group),
    resend(id) { for (const msg of receipts.get(id)?.values() ?? []) send(id, msg); },
    save(value) {
      if (value.bytes.length > maxSave) return;
      tail = tail.then(async () => {
        const key = randomBytes(32);
        const secret = key.toString('hex');
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const record = { ...meta, ...value, created: Date.now(), portable: true, ticketHash: digest(secret) };
        const payload = Buffer.from(JSON.stringify(record));
        const data = cipher.update(payload);
        const end = cipher.final();
        const bytes = Buffer.concat([iv, cipher.getAuthTag(), data, end]);
        const backup = { format: portable, id: digest(payload).slice(0, 32),
          size: payload.length, body: payload.toString('base64') };
        for (const { id, claim } of grants) {
          const msg = { t: 'm.receipt', round: value.round, boundary: value.boundary, ticket: secret + claim,
            backup, startedAt: value.startedAt, serverVersion: APP_VERSION };
          if (!receipts.has(id)) receipts.set(id, new Map());
          receipts.get(id).set(value.round + value.boundary, msg);
          send(id, msg);
        }
        const writing = (async () => {
          const path = join(await directory(), digest(secret) + '.save');
          await writeFile(path + '.tmp', bytes, { flag: 'wx', mode: 0o600 });
          await rename(path + '.tmp', path);
        })();
        pending.set(secret, writing);
        try { await writing; } finally { pending.delete(secret); }
      }).catch(err => log.warn?.('[recovery] ' + err.message));
      return tail;
    },
  };
}

export async function readRecovery(ticket, backup = null) {
  if (!/^[a-f0-9]{96}$/.test(ticket)) throw Error('ticket');
  if (backup?.format === portable) return portableSave(backup, ticket);
  const secret = ticket.slice(0, 64);
  if (!backup) await pending.get(secret);
  const buf = backup
    ? await backupBytes(backup)
    : await readFile(join(await directory(), digest(secret) + '.save'));
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), buf.subarray(0, 12));
  cipher.setAuthTag(buf.subarray(12, 28));
  const save = JSON.parse(Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString());
  const seat = save.claims[digest(ticket.slice(64))];
  if (!Number.isInteger(seat) || save.app !== APP_VERSION || Date.now() - save.created > ttl || live.has(save.group)) throw Error('unavailable');
  return { save, seat };
}
