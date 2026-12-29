import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../server/lobby.js';
import { SessionRegistry } from '../server/net.js';
import { StubMatch } from '../server/match/StubMatch.js';
import { getData } from '../server/data.js';
import { ERR, MAX_SPECTATORS } from '../shared/constants.js';
import { describeError } from '../public/js/ui/toasts.js';
import { spectateSwitchReason, spectatorStripCompact } from '../public/js/screens/room.js';

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const ok = (r) => assert.deepEqual(r, { ok: true });

function setup(t, mode = 'coop', options = {}) {
  const registry = new SessionRegistry();
  const lobby = new Lobby({ registry, getData, MatchClass: StubMatch, log: quiet, options });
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

test('the last player can host as a viewer, then pass control to another viewer', (t) => {
  const { lobby, room, host, player } = setup(t);
  const watcher = player('Watcher');
  ok(lobby.addBot(host));
  ok(lobby.spectate(watcher, { code: room.code }));
  ok(lobby.spectate(host, { code: room.code }));
  assert.equal(room.seatOf(host.playerId), null);
  assert.equal(room.hostId, host.playerId);
  assert.equal(room.spectators.length, 2);
  assert.equal(lobby.removeSpectator(host, { playerId: host.playerId }).error, ERR.BAD_TARGET);
  for (let n = 1; n < 4; n++) ok(lobby.addBot(host));
  assert.equal(room.fourBots(), true);
  ok(lobby.leave(host));
  assert.equal(room.hostId, watcher.playerId);
  ok(lobby.leave(watcher));
  assert.equal(room.disposed, true);
});

test('an empty lobby survives an in-place host switch and still needs an occupied seat to start', (t) => {
  const { lobby, room, host, frames } = setup(t);
  ok(lobby.spectate(host, { code: room.code }));
  assert.equal(lobby.start(host).error, ERR.BAD_MSG);
  const before = frames.get(host.playerId).length;
  ok(lobby.join(host, { code: room.code }));
  assert.equal(frames.get(host.playerId).length, before + 1);
  assert.equal(lobby.roomOf(host), room);
  assert.equal(room.hostId, host.playerId);
  assert.equal(room.spectators.length, 0);
});

test('a disconnected guest keeps a seat while the host watches', (t) => {
  const { lobby, room, host, join } = setup(t);
  const offline = join('Offline');
  offline.connected = room.seatOf(offline.playerId).connected = false;
  ok(lobby.spectate(host, { code: room.code }));
  assert.equal(room.hostId, host.playerId);
  assert.equal(room.spectatorOf(host.playerId).playerId, host.playerId);
  assert.equal(room.seatOf(offline.playerId).playerId, offline.playerId);
  assert.equal(lobby.start(host).error, ERR.NOT_READY);
});

test('an online guest watching the room takes over from an offline host', (t) => {
  const { lobby, room, host, join } = setup(t);
  const guest = join('Guest');
  host.connected = room.seatOf(host.playerId).connected = false;
  ok(lobby.spectate(guest, { code: room.code }));
  assert.equal(room.hostId, guest.playerId);
  assert.equal(room.seatOf(guest.playerId), null);
  assert.equal(room.spectators.length, 1);
});

test('viewers can switch roles and join beyond the legacy display count', (t) => {
  const { lobby, room, host, join, player } = setup(t);
  const guest = join('Guest');
  for (let i = 0; i < MAX_SPECTATORS; i++) ok(lobby.spectate(player(`Watcher${i}`), { code: room.code }));
  ok(lobby.spectate(guest, { code: room.code }));
  const outsider = player('Outsider');
  ok(lobby.spectate(outsider, { code: room.code }));
  assert.equal(room.seatOf(guest.playerId), null);
  assert.equal(room.spectators.length, MAX_SPECTATORS + 2);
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

test('a player who left the running match cannot come back as a spectator of it (no ghost spectator entries)', (t) => {
  const { lobby, room, host, join, player } = setup(t);
  const guest = join('Guest');
  ok(lobby.ready(guest, { ready: true }));
  ok(lobby.start(host));
  ok(lobby.leave(guest));
  assert.equal(room.seatOf(guest.playerId)?.left, true, 'the departed seat stays until the match ends');
  for (let i = 0; i < MAX_SPECTATORS + 1; i++) {
    const r = lobby.spectate(guest, { code: room.code });
    assert.equal(r.error, ERR.ROOM_STARTED);
    assert.equal(r.detail, 'you left this match');
  }
  assert.equal(room.spectators.length, 0, 'no entry, so no spectator seat is taken');
  ok(lobby.spectate(player('Watcher'), { code: room.code }));
  assert.equal(room.spectators.length, 1);
});

test('solo rooms still have no spectator seats', (t) => {
  const { lobby, room, host } = setup(t, 'solo');
  const refused = lobby.spectate(host, { code: room.code });
  assert.equal(refused.error, ERR.ROOM_FULL);
  assert.equal(refused.detail, 'solo room');
  assert.equal(room.hostId, host.playerId);
  assert.ok(room.seatOf(host.playerId));
});

test('the spectate button allows the last player to watch and locks only running or recovered rosters', () => {
  const seat = (id, connected) => ({ playerId: id, isBot: false, connected, ready: false });
  const facts = (humans, spectators = []) => ({ humans, spectators, mine: humans[0] });
  const room = { mode: 'coop', inMatch: false, hostId: 'h' };
  assert.equal(spectateSwitchReason(room, facts([seat('h', true), seat('g', false)]), 'h'), '');
  assert.equal(spectateSwitchReason(room, facts([seat('h', true)]), 'h'), '');
  assert.ok(spectateSwitchReason({ ...room, recoveryRound: 2 }));
  assert.equal(spectateSwitchReason(room, facts([seat('h', true), seat('g', true)]), 'h'), '');
  assert.equal(spectateSwitchReason({ ...room, inMatch: true }, facts([seat('h', true), seat('g', true)]), 'h'), '模拟已开始');
  assert.equal(spectateSwitchReason(room, facts([seat('h', true), seat('g', true)], [{ playerId: 's1' }, { playerId: 's2' }]), 'h'), '');
  assert.equal(describeError({ code: ERR.NOT_READY, detail: 'at least one player must remain seated' }), '至少保留一名参赛博士');
  assert.equal(describeError({ code: ERR.ROOM_FULL, detail: 'no free spectator seat' }), '观战席已满');
  assert.equal(describeError({ code: ERR.ROOM_FULL, detail: 'solo room' }), '房间已满');
  assert.equal(describeError({ code: ERR.NOT_READY }), '仍有玩家未就绪');
  assert.equal(describeError({ code: ERR.ROOM_FULL }), '房间已满');
  assert.equal(spectatorStripCompact(0), false);
  assert.equal(spectatorStripCompact(3), false);
  assert.equal(spectatorStripCompact(4), true);
});

test('a configured count of four is still advertised and permits more viewers', (t) => {
  const { lobby, room, join, player } = setup(t, 'coop', { maxSpectators: 4 });
  assert.equal(room.maxSpectators, 4);
  assert.equal(room.toState().maxSpectators, 4);
  assert.equal(lobby.welcomeInfo().maxSpectators, 4);
  assert.equal(lobby.opts.maxSpectators, 4);
  const guest = join('Guest');
  for (let i = 0; i < 3; i++) ok(lobby.spectate(player(`Watcher${i}`), { code: room.code }));
  ok(lobby.spectate(guest, { code: room.code }));
  assert.equal(room.seatOf(guest.playerId), null);
  assert.equal(room.spectators.length, 4);
  const extra = join('Extra');
  ok(lobby.spectate(extra, { code: room.code }));
  assert.equal(room.seatOf(extra.playerId), null);
  ok(lobby.spectate(player('Outsider'), { code: room.code }));
  assert.equal(room.spectators.length, 6);

  const seat = (id, connected) => ({ playerId: id, isBot: false, connected, ready: false });
  const facts = (humans, spectators = []) => ({ humans, spectators });
  const wide = { mode: 'coop', inMatch: false, hostId: 'h', maxSpectators: 4 };
  const humans = [seat('h', true), seat('g', true)];
  assert.equal(spectateSwitchReason(wide, facts(humans, [{ playerId: 's1' }, { playerId: 's2' }]), 'h'), '');
  assert.equal(spectateSwitchReason(wide, facts(humans, [1, 2, 3, 4].map((n) => ({ playerId: `s${n}` }))), 'h'), '');
});

test('a legacy count of zero uses default metadata and leaves admission open', (t) => {
  const { lobby, room, player } = setup(t, 'coop', { maxSpectators: 0 });
  assert.equal(room.maxSpectators, MAX_SPECTATORS);
  assert.equal(room.toState().maxSpectators, undefined, 'the default is left out of room.state');
  assert.equal(lobby.welcomeInfo().maxSpectators, undefined, 'and out of the welcome');
  assert.equal(lobby.opts.maxSpectators, undefined);
  for (let i = 0; i < MAX_SPECTATORS; i++) ok(lobby.spectate(player(`Watcher${i}`), { code: room.code }));
  ok(lobby.spectate(player('Extra'), { code: room.code }));
  assert.equal(room.spectators.length, MAX_SPECTATORS + 1);
});
