import { randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { mkdir, realpath, writeFile, readFile, rename, unlink, readdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve, relative, sep } from 'node:path';
import { APP_VERSION } from '../shared/constants.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const ttl = 7 * 86400000;
const random = () => randomBytes(16).toString('hex');
const digest = s => createHash('sha256').update(s).digest('hex');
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
      if (value.bytes.length > 4 * 1024 * 1024) return;
      tail = tail.then(async () => {
        const key = randomBytes(32);
        const secret = key.toString('hex');
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const data = cipher.update(JSON.stringify({ ...meta, ...value, created: Date.now() }));
        const end = cipher.final();
        const path = join(await directory(), digest(secret) + '.save');
        await writeFile(path + '.tmp', Buffer.concat([iv, cipher.getAuthTag(), data, end]), { flag: 'wx', mode: 0o600 });
        await rename(path + '.tmp', path);
        for (const { id, claim } of grants) {
          const msg = { t: 'm.receipt', round: value.round, boundary: value.boundary, ticket: secret + claim };
          if (!receipts.has(id)) receipts.set(id, new Map());
          receipts.get(id).set(value.round + value.boundary, msg);
          send(id, msg);
        }
      }).catch(err => log.warn?.('[recovery] ' + err.message));
      return tail;
    },
  };
}

export async function readRecovery(ticket) {
  if (!/^[a-f0-9]{96}$/.test(ticket)) throw Error('ticket');
  const secret = ticket.slice(0, 64);
  const buf = await readFile(join(await directory(), digest(secret) + '.save'));
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'hex'), buf.subarray(0, 12));
  cipher.setAuthTag(buf.subarray(12, 28));
  const save = JSON.parse(Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString());
  const seat = save.claims[digest(ticket.slice(64))];
  if (!Number.isInteger(seat) || save.app !== APP_VERSION || Date.now() - save.created > ttl || live.has(save.group)) throw Error('unavailable');
  return { save, seat };
}
