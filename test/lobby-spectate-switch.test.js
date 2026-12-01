import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../server/lobby.js';
import { SessionRegistry } from '../server/net.js';
import { StubMatch } from '../server/match/StubMatch.js';
import { getData } from '../server/data.js';
import { ERR } from '../shared/constants.js';
import { describeError } from '../public/js/ui/toasts.js';
import { spectateSwitchReason } from '../public/js/screens/room.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const ok = (r) => assert.deepEqual(r, { ok: true });

function setup(t, mode = 'coop') {
  const registry = new SessionRegistry();
  const lobby = new Lobby({ registry, getData, MatchClass: StubMatch, log: quiet });
  t.after(() => lobby.shutdown());
  const frames = new Map();
  const player = (name) => {
    const session = registry.create(name);
    session.connected = true;
    const messages = [];
    frames.set(session.playerId, messages);
    session.ws = { readyState: 1, bufferedAmount: 0, send(bytes) { messages.push(JSON.parse(bytes)); } };
    return session;
  };
  const host = player('Host');
  ok(lobby.create(host, { mode, difficulty: 'FUNNY' }));
  const room = lobby.roomOf(host);
  const join = (name) => {
    const session = player(name);
    ok(lobby.join(session, { code: room.code }));
    return session;
  };
  return { lobby, room, host, player, join, frames };
}

test('a player switches in place, retries idempotently and sits back with saved settings but not ready', (t) => {
  const { lobby, room, join, frames } = setup(t);
  const guest = join('Guest');
  const prefs = { loadout: {}, ops: {}, notOwned: [], diy: {}, skins: {} };
  Object.assign(guest, prefs);
  Object.assign(room.seatOf(guest.playerId), prefs);
  ok(lobby.ready(guest, { ready: true }));
  const before = frames.get(guest.playerId).length;
  ok(lobby.spectate(guest, { code: room.code.toLowerCase() }));
  assert.equal(room.seatOf(guest.playerId), null);
  assert.equal(guest.roomCode, room.code);
  assert.equal(lobby.roomOf(guest), room);
  const states = frames.get(guest.playerId).slice(before).filter((f) => f.t === 'room.state');
  assert.equal(states.length, 1, 'one complete role change, no intermediate departure');
  assert.ok(states[0].spectators.some((s) => s.playerId === guest.playerId));
  assert.ok(!states[0].seats.some((s) => s?.playerId === guest.playerId));
  ok(lobby.spectate(guest, { code: room.code }));
  assert.equal(room.spectators.length, 1);
  assert.equal(lobby.ready(guest, { ready: true }).error, ERR.SPECTATOR);
  assert.equal(lobby.setDifficulty(guest, { difficulty: 'HARD' }).error, ERR.NOT_HOST);
  ok(lobby.join(guest, { code: room.code }));
  assert.equal(room.spectators.length, 0);
  const seat = room.seatOf(guest.playerId);
  assert.equal(seat.ready, false);
  for (const [key, value] of Object.entries(prefs)) assert.equal(seat[key], value, key);
});

test('the host becomes a spectator, hands over to a connected human, and does not reclaim host on rejoining', (t) => {
  const { lobby, room, host, join } = setup(t);
  const offline = join('Offline');
  const successor = join('Successor');
  offline.connected = room.seatOf(offline.playerId).connected = false;
  ok(lobby.ready(successor, { ready: true }));
  ok(lobby.spectate(host, { code: room.code }));
  assert.equal(room.hostId, successor.playerId);
  assert.equal(lobby.rooms.get(room.code), room);
  assert.equal(lobby.start(host).error, ERR.NOT_HOST);
  ok(lobby.join(host, { code: room.code }));
  assert.equal(room.hostId, successor.playerId);
  assert.equal(room.seatOf(host.playerId).ready, false);
});

test('a lone human can move to a spectator slot and fill the room with AI', (t) => {
  const { lobby, room, host, player } = setup(t);
  ok(lobby.spectate(player('Friend'), { code: room.code }));
  ok(lobby.spectate(host, { code: room.code }));
  assert.equal(room.seatOf(host.playerId), null);
  assert.equal(room.hostId, host.playerId);
  for (let i = 0; i < 4; i++) ok(lobby.addBot(host));
  assert.equal(room.fourBots(), true);
});

test('a connected spectator host is preferred to a disconnected player', (t) => {
  const { lobby, room, host, join } = setup(t);
  const guest = join('Offline');
  guest.connected = room.seatOf(guest.playerId).connected = false;
  ok(lobby.spectate(host, { code: room.code }));
  assert.equal(room.hostId, host.playerId);
  assert.ok(room.spectatorOf(host.playerId));
});

test('spectators do not fill or block additional spectator slots', (t) => {
  const { lobby, room, host, join, player } = setup(t);
  const guest = join('Guest');
  for (let i = 0; i < 5; i++) ok(lobby.spectate(player('Watcher' + i), { code: room.code }));
  ok(lobby.spectate(guest, { code: room.code }));
  assert.equal(room.seatOf(guest.playerId), null);
  assert.equal(room.spectators.length, 6);
  assert.equal(room.hostId, host.playerId);
});

test('a running match refuses a role change, retaining the original participant', (t) => {
  const { lobby, room, host, join } = setup(t);
  const guest = join('Guest');
  ok(lobby.ready(guest, { ready: true }));
  ok(lobby.start(host));
  const seat = room.seatOf(guest.playerId);
  assert.equal(lobby.spectate(guest, { code: room.code }).error, ERR.ROOM_STARTED);
  assert.equal(room.seatOf(guest.playerId), seat);
  assert.equal(room.spectators.length, 0);
});

test('solo rooms still have no spectator seats', (t) => {
  const { lobby, room, host } = setup(t, 'solo');
  const refused = lobby.spectate(host, { code: room.code });
  assert.equal(refused.error, ERR.ROOM_FULL);
  assert.equal(refused.detail, 'solo room');
  assert.equal(room.hostId, host.playerId);
  assert.ok(room.seatOf(host.playerId));
});

test('the spectate button only locks the player role once a match starts', () => {
  assert.equal(spectateSwitchReason({ mode: 'coop', inMatch: false }), '');
  assert.equal(spectateSwitchReason({ mode: 'coop', inMatch: true }), '模拟已开始');
});
