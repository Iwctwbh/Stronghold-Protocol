// Recovery changes the initial roster and locks the original settings until room.start.
// Keep membership changes in Lobby.create/join so quotas, fixed codes and session cleanup still apply.
import { randomBytes } from 'node:crypto';
import { ERR } from '../shared/constants.js';
import { readRecovery } from './recovery.js';

const locked = new Set(['room.setDifficulty', 'room.setMode', 'room.setPlugins', 'room.proposeVersion',
  'room.setSoloUnlimited', 'room.addBot', 'room.removeBot']);
const invalid = Object.freeze({ error: ERR.BAD_TARGET });

export function recoveryLocked(room, type) {
  return !!room?.recovery && locked.has(type);
}

export function reservedHumans(room) {
  return room.recovery?.seats.filter(s => !s.isBot && room.seats[s.seat]?.isBot) ?? [];
}

export function allowCodeJoin(room) {
  return !room.match && room.mode === 'coop' && room.recovery?.portable === true;
}

export function recoverySeat(room, name) {
  if (!allowCodeJoin(room)) return null;
  const waiting = reservedHumans(room);
  return (waiting.find(s => s.name === name) ?? waiting[0])?.seat ?? null;
}

export function standIn(seat, name = 'AI · P' + (seat + 1)) {
  return { seat, name, playerId: 'ai_' + randomBytes(8).toString('hex'),
    isBot: true, ready: true, connected: true, left: false };
}

export function restoreRoster(lobby, room, session, { save, seat }) {
  room.recovery = save;
  for (const original of save.seats) {
    const i = original.seat;
    room.seats[i] = i === seat ? lobby.humanSeat(i, session, room) : standIn(i, original.isBot ? original.name : undefined);
  }
  if (seat === -1) {
    room.observerHosted = true;
    room.spectators.push({ playerId: session.playerId, name: session.name, connected: true });
  }
}

export function validRecoveryStart(room) {
  const save = room.recovery;
  return !save || (!room.modded && room.version === save.version && room.difficulty === save.difficulty
    && room.modeId === save.modeId && (room.content?.cs ?? null) === save.cs
    && room.seats.filter(Boolean).length === save.seats.length
    && save.seats.every(s => room.seats[s.seat] && (s.isBot ? room.seats[s.seat].isBot
      : !room.botConfig.assignments.has(s.seat))));
}

export async function resumeRoom(lobby, session, { ticket, code }, backup = null) {
  const socket = session.ws;
  let opened;
  try { opened = await readRecovery(ticket, backup, lobby.opts.customMounts); }
  catch { return { error: ERR.BAD_TARGET, detail: 'save unavailable' }; }
  if (!session.connected || session.ws !== socket || lobby.registry.byId(session.playerId) !== session) return invalid;
  if (lobby.roomOf(session)?.match) return { error: ERR.ROOM_STARTED };
  const { save, seat } = opened;
  if (code) {
    const room = lobby.rooms.get(code);
    if (!room?.recovery || room.match || room.recovery.group !== save.group || room.seatOf(session.playerId)
      || !reservedHumans(room).some(s => s.seat === seat)) return invalid;
    return lobby.join(session, { code }, seat);
  }
  const { version, mode, difficulty, modeId, soloUnlimited, cs } = save;
  if (!lobby.versionEnabled(version) || (lobby.baseContent(version)?.cs ?? null) !== cs) return { error: ERR.VERSION_UNKNOWN };
  if (!lobby.offered(version, mode).includes(difficulty)) return invalid;
  const expected = lobby.laddered(version, mode) ? lobby.ladderMode(version, mode, difficulty, modeId) : null;
  if (expected !== modeId) return invalid;
  return lobby.create(session, { version, mode, difficulty, modeId, soloUnlimited, plugins: [] }, opened);
}

// Accept out-of-order chunks and idempotent retries, with one short-lived upload per socket.
export class RecoveryUploads {
  pending = new Map();

  drop(playerId) {
    const upload = this.pending.get(playerId);
    if (upload) clearTimeout(upload.timer);
    this.pending.delete(playerId);
  }

  clear() {
    for (const id of this.pending.keys()) this.drop(id);
  }

  receive(lobby, session, msg) {
    const { playerId, ws } = session;
    if (!session.connected || lobby.registry.byId(playerId) !== session) return invalid;
    const { id, ticket, code, portable, count, index, data } = msg;
    if (index >= count) return { error: ERR.BAD_MSG };
    let upload = this.pending.get(playerId);
    if (upload && (upload.ws !== ws || upload.id !== id || upload.ticket !== ticket || upload.count !== count
      || upload.code !== code || upload.portable !== portable)) {
      this.drop(playerId);
      upload = null;
    }
    if (!upload) {
      if (this.pending.size >= 64) return { error: ERR.RATE };
      const timer = setTimeout(() => this.drop(playerId), 60_000);
      timer.unref();
      upload = { id, ticket, code, portable, count, ws, timer, chunks: new Array(count), received: 0 };
      this.pending.set(playerId, upload);
    }
    if (upload.chunks[index] != null) {
      return upload.chunks[index] === data ? { ok: true } : { error: ERR.BAD_MSG };
    }
    upload.chunks[index] = data;
    if (++upload.received < count) return { ok: true };
    this.drop(playerId);
    const body = upload.chunks.join('');
    return resumeRoom(lobby, session, msg, {
      format: portable ? 'sp-recovery-backup/3' : 'sp-recovery-backup/2', id, body, size: Buffer.byteLength(body, 'base64'),
    });
  }
}
