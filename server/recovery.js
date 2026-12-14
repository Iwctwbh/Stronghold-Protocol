import { randomBytes, createCipheriv, createDecipheriv, createHash, createHmac } from 'node:crypto';
import { mkdir, realpath, writeFile, readFile, rename, unlink, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, sep } from 'node:path';
import { APP_VERSION } from '../shared/constants.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const ttl = 7 * 86400000;
const maxSave = 4 * 1024 * 1024;
const maxBackup = maxSave + 64 * 1024;
const backupFormat = 'sp-recovery-backup/2';
const random = () => randomBytes(16).toString('hex');
const digest = s => createHash('sha256').update(s).digest('hex');
const live = new Set();
let lastClean = 0;
let authKeyPromise;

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

// The encrypted save is client-carried only as a fallback. It is sealed again under a server-only key, so a participant
// can carry the whole room checkpoint without being able to read another seat's private shop or hand.
async function authKey() {
  const supplied = suppliedAuthKey();
  if (supplied) return createHash('sha256').update(supplied).digest();
  if (!authKeyPromise) {
    authKeyPromise = (async () => {
      const path = join(await directory(), '.recovery-auth.key');
      try {
        return await readFile(path);
      } catch (err) {
        if (err?.code !== 'ENOENT') throw err;
        const key = randomBytes(32);
        try {
          await writeFile(path, key, { flag: 'wx', mode: 0o600 });
          return key;
        } catch (writeErr) {
          if (writeErr?.code === 'EEXIST') return readFile(path);
          throw writeErr;
        }
      }
    })().catch(err => { authKeyPromise = null; throw err; });
  }
  return authKeyPromise;
}

function backupKey(id, key) {
  return createHmac('sha256', key).update(backupFormat).update('\0').update(id).digest();
}

async function backupOf(bytes) {
  const id = digest(bytes).slice(0, 32);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', backupKey(id, await authKey()), iv);
  const data = cipher.update(bytes);
  const end = cipher.final();
  const sealed = Buffer.concat([iv, cipher.getAuthTag(), data, end]);
  return { format: backupFormat, id, size: sealed.length, body: sealed.toString('base64') };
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

// The random key lives only in the private receipt. The server supplies the ciphertext,
// never a client. A separate per-seat capability authorizes each returning participant.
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
        const data = cipher.update(JSON.stringify({ ...meta, ...value, created: Date.now() }));
        const end = cipher.final();
        const bytes = Buffer.concat([iv, cipher.getAuthTag(), data, end]);
        const path = join(await directory(), digest(secret) + '.save');
        await writeFile(path + '.tmp', bytes, { flag: 'wx', mode: 0o600 });
        await rename(path + '.tmp', path);
        let backup = null;
        try {
          backup = await backupOf(bytes);
        } catch (err) {
          log.warn?.('[recovery] browser backup unavailable: ' + err.message);
        }
        for (const { id, claim } of grants) {
          const msg = { t: 'm.receipt', round: value.round, boundary: value.boundary, ticket: secret + claim,
            ...(backup && { backup }), serverVersion: APP_VERSION };
          if (!receipts.has(id)) receipts.set(id, new Map());
          receipts.get(id).set(value.round + value.boundary, msg);
          send(id, msg);
        }
      }).catch(err => log.warn?.('[recovery] ' + err.message));
      return tail;
    },
  };
}

export async function readRecovery(ticket, backup = null) {
  if (!/^[a-f0-9]{96}$/.test(ticket)) throw Error('ticket');
  const secret = ticket.slice(0, 64);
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
