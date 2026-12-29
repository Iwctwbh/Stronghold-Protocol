import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRecovery } from '../server/recovery.js';
import { createJournalSink } from '../server/journalSink.js';
import { RecoveryUploads } from '../server/roomRecovery.js';
import { packState, unpackState } from '../server/portableCheckpoint.js';
import { rangeRec } from '../server/match/bot.js';
import { startServer } from '../server/index.js';
import { TestClient } from './helpers/wsClient.js';
import { mergeArchive } from '../public/js/localArchive.js';
import { resumeRoom } from '../public/js/recoveryBackup.js';
import { LOBBY_DEFAULT_VERSION } from '../shared/versions.js';
import { Match } from '../server/match/Match.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { getVersionData } from '../server/data.js';
import { lobbyOptionsFrom } from '../server/http/config.js';

test('custom web roots and redirected directories cannot receive operation logs or private saves', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'sp-mount-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const publicDir = join(folder, 'web');
  const alias = join(folder, 'redirected');
  await mkdir(publicDir);
  await symlink(publicDir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const { customMounts } = lobbyOptionsFrom({ publicDir });
  const warnings = [];
  const logger = { warn: message => warnings.push(message) };
  assert.equal(createJournalSink(publicDir, logger, customMounts), null);
  await createJournalSink(alias, logger, customMounts)({ roomCode: 'ABC123' });
  assert.equal(warnings.length, 2);
  assert.ok(warnings.every(message => message.includes('outside the served directories')));
  assert.deepEqual(await readdir(publicDir), []);
  const logRoot = fileURLToPath(new URL('../logs', import.meta.url));
  await assert.rejects(readRecovery('a'.repeat(96), null, [logRoot]), /unsafe recovery path/);
});

test('a server shutdown drains pending JSON archives outside static mounts', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'sp-archive-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const warnings = [];
  const logger = { warn: message => warnings.push(message) };
  assert.equal(createJournalSink(' off ', logger), null);
  for (const root of ['public', 'shared', 'data', 'server']) {
    assert.equal(createJournalSink(root + '/export', logger), null);
  }
  assert.equal(warnings.length, 4);
  const archive = createJournalSink(folder, logger);
  const app = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  const socket = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  let release;
  const held = new Promise(resolve => { release = resolve; });
  app.lobby.journalSink = async log => {
    await held;
    await archive(log);
  };
  t.after(async () => { release(); await socket.close(); await app.close(); });
  await socket.hello('Owner');
  assert.equal((await socket.request({ t: 'room.create', mode: 'coop', difficulty: 'NORMAL' })).t, 'ok');
  const { code } = await socket.waitFor('room.state');
  assert.equal((await socket.request({ t: 'room.start' })).t, 'ok');
  app.lobby.rooms.get(code).match.finish({ victory: false, reason: 'test' });
  const result = await socket.waitFor('m.result');
  assert.ok(app.lobby.pendingArchives.size);
  const done = app.close();
  setImmediate(release);
  await done;
  assert.equal(app.lobby.pendingArchives.size, 0);
  const names = await readdir(folder);
  assert.equal(names.length, 1);
  assert.ok(names[0].includes('-' + code + '-') && names[0].endsWith('.json'));
  const log = JSON.parse(await readFile(join(folder, names[0]), 'utf8'));
  assert.deepEqual(log, { ...result.botOpsExport, roomCode: code });
  assert.equal(warnings.length, 4);
});

test('recovery upload retries stay on one live socket and one receipt', t => {
  const uploads = new RecoveryUploads();
  t.after(() => uploads.clear());
  const session = { connected: true, playerId: 'p', ws: {} };
  const lobby = { registry: { byId: () => session } };
  const msg = { ticket: 'a'.repeat(96), id: 'b'.repeat(32), count: 3, index: 2, data: 'QQ==', portable: true };
  const receive = fields => uploads.receive(lobby, session, { ...msg, ...fields });
  assert.deepEqual(receive({}), { ok: true });
  assert.deepEqual(receive({}), { ok: true });
  assert.deepEqual(receive({ data: 'Qg==' }), { error: 'BAD_MSG' });
  assert.deepEqual(receive({ index: 1, data: 'QUFB' }), { ok: true });
  session.ws = {};
  assert.deepEqual(receive({ index: 0, data: 'QUFB' }), { ok: true });
  assert.equal(uploads.pending.get('p').received, 1);
  assert.deepEqual(receive({ ticket: 'c'.repeat(96), index: 1 }), { ok: true });
  assert.equal(uploads.pending.get('p').received, 1);
  uploads.drop('p');
  assert.equal(uploads.pending.size, 0);
});

test('a spectator inheriting a delegated bot receives only future private checkpoints', async t => {
  const app = await startServer({ port: 0, host: '127.0.0.1', quiet: true, seedFn: () => 42 });
  t.after(() => app.close());
  const host = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  const viewer = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  t.after(() => host.close());
  t.after(() => viewer.close());
  const { playerId } = await host.hello('Host');
  await viewer.hello('Viewer');
  const ok = async (c, type, extra = {}) => assert.equal((await c.request({ t: type, ...extra })).t, 'ok', type);
  await ok(host, 'room.create', { mode: 'coop', difficulty: 'NORMAL' });
  const { code } = await host.waitFor('room.state');
  const room = app.lobby.rooms.get(code);
  await ok(host, 'room.addBot');
  await ok(host, 'room.setAiTakeover', { on: true });
  await ok(host, 'room.setBotStrategy', { seat: 1, strategy: 'adaptive' });
  const build = 'e'.repeat(64);
  await ok(host, 'room.aiRegister', { id: 'example', name: 'Example', version: '1.0.0', gameVersion: room.version, build });
  await ok(host, 'room.aiAssign', { seat: 1, build, playerId });
  await ok(viewer, 'room.spectate', { code });
  await ok(host, 'room.start');
  const m = room.match;
  m.guard(() => {
    m.enterBandDraft();
    m.finishBandDraft(true);
    m.startRound(1);
    m.enterPrep();
  });
  const before = await host.waitFor('m.receipt', msg => msg.boundary === 'open');
  const botId = room.seats[1].playerId;
  await ok(viewer, 'room.aiRequest', { botId });
  await ok(host, 'room.aiVote', { voteId: room.aiTakeoverVotes[0].id, approve: true });
  await viewer.waitFor('welcome', m => m.playerId === botId);
  assert.deepEqual(room.toState().ai.assignments, {});
  assert.deepEqual(room.toState().ai.strategies, {});
  assert.equal(viewer.log.some(m => m.t === 'm.receipt'), false);
  m.guard(() => m.endPrep());
  const after = await viewer.waitFor('m.receipt', msg => msg.boundary === 'ready');
  m.finish({ victory: false, reason: 'test' });
  assert.equal((await readRecovery(before.ticket, before.backup)).save.seats[1].isBot, true);
  const restored = await readRecovery(after.ticket, after.backup);
  assert.equal(restored.seat, 1);
  assert.equal(restored.save.seats[1].isBot, false);
  assert.equal(restored.save.seats[1].name, 'Viewer');
});

test('checkpoints omit the bot range cache and still restore older saves containing it', () => {
  const version = LOBBY_DEFAULT_VERSION;
  const make = extra => new Match({ roomCode: 'RANGE', mode: 'coop', difficulty: 'NORMAL', version,
    data: getVersionData(version), seed: 42, scheduler: new VirtualScheduler(), clientCombat: true,
    seats: [{ seat: 0, playerId: 'player', name: 'Player', connected: true },
      { seat: 1, playerId: 'bot', name: 'Bot', isBot: true, connected: true }],
    send: () => true, broadcast() {}, onEnd() {}, ...extra });
  const saves = [];
  const original = make({ saveRound: s => saves.push(s) });
  const bot = original.order[1];
  const id = bot.gd.visibleChess[0];
  const expected = rangeRec(bot, bot.gd.chess(id));
  assert.ok(bot._botRangeRecs.size);
  original.guard(() => {
    original.enterBandDraft();
    original.finishBandDraft(true);
    original.startRound(1);
    original.enterPrep();
    original.endPrep();
  });
  assert.deepEqual(original.errors, []);
  assert.deepEqual(saves.map(s => s.boundary), ['open', 'ready']);
  for (const save of saves) {
    const state = unpackState(save.bytes);
    assert.equal(Object.hasOwn(state.seats[1], '_botRangeRecs'), false);
    state.seats[1]._botRangeRecs = bot._botRangeRecs;
    for (const resumeBytes of [save.bytes, packState(state)]) {
      const restored = make({ resumeBytes, resumeBoundary: save.boundary });
      restored.start();
      assert.deepEqual(restored.errors, []);
      assert.equal(restored.phase, 'PREP');
      const seat = restored.order[1];
      assert.deepEqual(rangeRec(seat, seat.gd.chess(id)), expected);
      restored.guard(() => restored.endPrep());
      assert.deepEqual(restored.errors, []);
      assert.deepEqual([...restored.journal.replayFields.values()], [...original.journal.replayFields.values()]);
      restored.dispose();
    }
  }
  original.dispose();
});

test('reconnecting players and spectators get the current battle before archives and private receipts', async t => {
  const app = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  t.after(() => app.close());
  const connect = async () => {
    const c = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
    t.after(() => c.close());
    return c;
  };
  const host = await connect();
  const { token } = await host.hello('Player');
  assert.equal((await host.request({ t: 'room.create', mode: 'coop', difficulty: 'NORMAL' })).t, 'ok');
  const { code } = await host.waitFor('room.state');
  assert.equal((await host.request({ t: 'room.start' })).t, 'ok');
  const m = app.lobby.rooms.get(code).match;
  m.guard(() => {
    m.enterBandDraft();
    m.finishBandDraft(true);
    m.startRound(1);
    m.enterPrep();
    m.endPrep();
  });
  assert.deepEqual(m.errors, []);
  const open = await host.waitFor('m.receipt', r => r.boundary === 'open');
  const ready = await host.waitFor('m.receipt', r => r.boundary === 'ready');
  await host.close();
  const back = await connect();
  assert.equal((await back.hello('Player', token)).resumed, true);
  const start = await back.waitFor('b.start');
  await back.waitFor('m.receipt', r => r.boundary === 'ready');
  const frames = c => c.log.map(f => f.t).filter(type => ['m.public', 'm.private', 'b.start', 'm.archive', 'm.receipt'].includes(type));
  assert.deepEqual(frames(back).slice(0, 6), ['m.public', 'm.private', 'b.start', 'm.archive', 'm.receipt', 'm.receipt']);
  assert.deepEqual(back.log.filter(f => f.t === 'm.receipt').map(f => f.ticket), [open.ticket, ready.ticket]);
  const watcher = await connect();
  await watcher.hello('Watcher');
  assert.equal((await watcher.request({ t: 'room.spectate', code })).t, 'ok');
  const watched = await watcher.waitFor('b.start');
  const archive = await watcher.waitFor('m.archive');
  assert.deepEqual(frames(watcher).slice(0, 3), ['m.public', 'b.start', 'm.archive']);
  assert.ok(!frames(watcher).some(type => type === 'm.private' || type === 'm.receipt'));
  assert.equal(watched.battleId, start.battleId);
  assert.ok(watched.watch && !watched.authoritative);
  assert.ok(!watched.spec.players.some(p => Object.hasOwn(p.contentInfo ?? {}, 'funds')));
  assert.ok(archive.log.replay.battles.some(b => b.battleId === start.battleId));
});

test('regulation boss checkpoints keep both field assignments, combat inputs and shared life', () => {
  const version = LOBBY_DEFAULT_VERSION;
  const make = extra => new Match({ roomCode: 'BOSS', mode: 'coop', difficulty: 'ABYSS', version,
    modeId: 'mode_multi_abyss', liveRoom: true, data: getVersionData(version), seed: 42,
    seats: [0, 1, 2, 3].map(seat => ({ seat, playerId: 'p_' + seat, name: 'P' + seat, connected: true })),
    scheduler: new VirtualScheduler(), send: () => true, broadcast() {}, onEnd() {}, ...extra });
  for (const round of [14, 15]) {
    let save;
    const original = make({ saveRound: s => { save = s; } });
    original.guard(() => {
      original.enterBandDraft();
      original.finishBandDraft(true);
      original.startRound(round);
      if (round === 15) { original.teamLp = 11; original.hiddenReached = true; }
      original.enterPrep();
      original.endPrep();
    });
    assert.deepEqual(original.errors, []);
    assert.equal(save.boundary, 'ready');
    const restored = make({ seed: 18, resumeBytes: save.bytes, resumeBoundary: save.boundary });
    restored.start();
    assert.equal(restored.round, round);
    restored.guard(() => restored.endPrep());
    assert.deepEqual(restored.errors, []);
    assert.equal(restored.teamLp, original.teamLp);
    assert.equal(restored.journal.replayFields.size, 2);
    assert.deepEqual([...restored.journal.replayFields.values()].map(b => ({ ...b, battleId: null })),
      [...original.journal.replayFields.values()].map(b => ({ ...b, battleId: null })));
    original.dispose();
    restored.dispose();
  }
});

test('a version-hang returns the observer to lobby with a working private resume point', { timeout: 60000 }, async t => {
  const app = await startServer({ port: 0, host: '127.0.0.1', quiet: true,
    matchHost: { virtualTime: true, matchOptions: { botRehearsal: 0 } } });
  t.after(() => app.close());
  const socket = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  t.after(() => socket.close());
  await socket.hello('Viewer');
  const send = async (type, extra = {}) => {
    const reply = await socket.request({ t: type, ...extra });
    assert.equal(reply.t, 'ok', type + ' ' + reply.code);
  };
  await send('room.create', { mode: 'coop', version: LOBBY_DEFAULT_VERSION, difficulty: 'NORMAL' });
  const first = await socket.waitFor('room.state');
  await send('room.spectate', { code: first.code });
  await send('room.addBot');
  await send('room.contentReady', { cs: first.content.cs });
  const emergency = [];
  app.lobby.journalSink = log => emergency.push(log);
  await send('room.start');
  const save = await socket.waitFor('m.receipt', r => r.boundary === 'open', 20000);
  const origin = app.lobby.rooms.get(first.code).match;
  origin.crash('version-hang');
  await socket.waitFor('m.archive', f => f.reason === 'version-hang');
  assert.equal(emergency[0]?.interrupted, 'version-hang');
  assert.ok(emergency[0].partial && !JSON.stringify(emergency[0]).includes(save.ticket));
  assert.equal((await readRecovery(save.ticket, save.backup)).seat, -1);
  await send('room.resume', { ticket: save.ticket });
  const resumed = await socket.waitFor('room.state', s => s.recoveryRound === 1);
  assert.equal(resumed.spectators.length, 1);
  assert.equal(resumed.seats[0].isBot, true);
  await send('room.contentReady', { cs: resumed.content.cs });
  await send('room.start');
  const frame = await socket.waitFor('m.public', s => s.restored && s.roundReady, 20000);
  assert.equal(frame.round, 1);
  assert.equal(frame.phase, 'PREP');
});

test('private checkpoints survive room closure, reject tampering and restore both original human seats', async t => {
  const app = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  t.after(() => app.close());
  async function client(name) {
    const c = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
    t.after(() => c.close());
    await c.hello(name);
    return c;
  }
  const a = await client('A'), b = await client('B');
  const ok = async (c, type, extra = {}) => assert.equal((await c.request({ t: type, ...extra })).t, 'ok', type);
  await ok(a, 'room.create', { mode: 'coop', difficulty: 'NORMAL' });
  const { code } = await a.waitFor('room.state');
  await ok(b, 'room.join', { code });
  await ok(b, 'room.ready', { ready: true });
  await ok(a, 'room.start');
  const m = app.lobby.rooms.get(code).match;
  m.guard(() => {
    m.enterBandDraft();
    m.finishBandDraft(true);
    m.startRound(1);
    m.enterPrep();
    m.order[0].funds = 73;
    m.order[1].funds = 89;
    m.endPrep();
  });
  assert.deepEqual(m.errors, []);
  const ar = await a.waitFor('m.receipt', r => r.boundary === 'ready');
  const br = await b.waitFor('m.receipt', r => r.boundary === 'ready');
  assert.notEqual(ar.ticket, br.ticket);
  assert.notEqual((await a.request({ t: 'room.resume', ticket: ar.ticket })).t, 'ok');
  const expected = m.battleSeed('n:1:0');
  m.finish({ victory: false, reason: 'test' });
  const done = await a.waitFor('m.result');
  assert.ok(!JSON.stringify(done).includes(ar.ticket));
  const a2 = await client('NewA'), b2 = await client('NewB');
  assert.notEqual((await b2.request({ t: 'room.resume', ticket: br.ticket.slice(0, 64) + '0'.repeat(32) })).t, 'ok');
  await ok(a2, 'room.resume', { ticket: ar.ticket });
  const room = await a2.waitFor('room.state', s => s.recoveryRound === 1);
  assert.equal(room.recoveryCanJoin, true, 'current server saves are portable too');
  assert.equal(room.seats[1].recoveryPlaceholder, true);
  const waiting = app.lobby.rooms.get(room.code);
  for (const message of [{ t: 'room.setDifficulty', difficulty: 'HARD' }, { t: 'room.addBot' },
    { t: 'room.removeBot', seat: 1 }, { t: 'room.setBotStrategy', seat: 1, strategy: 'adaptive' }]) {
    assert.equal((await a2.request(message)).code, 'BAD_TARGET', message.t);
  }
  assert.equal((await b2.request({ t: 'room.resume', ticket: ar.ticket, code: room.code })).code, 'BAD_TARGET');
  const legacy = Object.assign(Object.create(waiting), { recovery: { ...waiting.recovery, portable: false } });
  assert.equal(legacy.toState().recoveryCanJoin, false, 'a legacy receipt requires the matching ticket');
  assert.equal(legacy.toState().seats[1].recoveryPlaceholder, true);
  await ok(b2, 'room.resume', { ticket: br.ticket, code: room.code });
  await ok(b2, 'room.ready', { ready: true });
  await ok(a2, 'room.start');
  const next = app.lobby.rooms.get(room.code).match;
  assert.deepEqual(next.errors, []);
  assert.deepEqual(next.order.map(p => p.funds), [73, 89]);
  assert.equal(next.battleSeed('n:1:0'), expected);
  assert.equal(next.rngShop.state(), m.rngShop.state());
  assert.deepEqual(next.pool.entries, m.pool.entries);
  assert.equal(next.order[0].ready, false);
  next.guard(() => next.endPrep());
  assert.deepEqual(next.errors, []);
  assert.deepEqual(next.journal.snapshot().restored, true);
  assert.equal(next.journal.replayFields.size, m.journal.replayFields.size);
});

test('a portable browser backup restores after the server save and process are gone', { timeout: 60000 }, async t => {
  let app = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  let closed = false;
  t.after(async () => { if (!closed) await app.close(); });
  const a = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  await a.hello('Backup');
  const peer = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  await peer.hello('Peer');
  const ok = async (c, type, extra = {}) => assert.equal((await c.request({ t: type, ...extra })).t, 'ok', type);
  await ok(a, 'room.create', { mode: 'coop', difficulty: 'NORMAL' });
  const initial = await a.waitFor('room.state');
  const { code } = initial;
  assert.equal(Object.hasOwn(initial, 'recoveryCanJoin'), false);
  assert.ok(initial.seats.every(s => !s || !Object.hasOwn(s, 'recoveryPlaceholder')));
  await ok(peer, 'room.join', { code });
  await ok(a, 'room.addBot');
  await ok(a, 'room.addBot');
  await ok(peer, 'room.ready', { ready: true });
  await ok(a, 'room.start');
  const m = app.lobby.rooms.get(code).match;
  m.guard(() => {
    m.enterBandDraft();
    m.finishBandDraft(true);
    m.startRound(1);
    m.enterPrep();
    m.order[0].funds = 77;
    m.order[1].funds = 81;
    m.endPrep();
  });
  assert.deepEqual(m.errors, []);
  const receipt = await peer.waitFor('m.receipt', r => r.boundary === 'ready');
  const hostCopy = await a.waitFor('m.receipt', r => r.boundary === 'ready');
  assert.deepEqual(receipt.backup, hostCopy.backup);
  assert.notEqual(receipt.ticket, hostCopy.ticket);
  assert.equal(receipt.code, code);
  assert.ok(receipt.matchNo > 0);
  assert.ok(Number.isFinite(Date.parse(receipt.startedAt)));
  assert.equal(receipt.backup?.format, 'sp-recovery-backup/3');
  assert.equal(receipt.backup.size, Buffer.from(receipt.backup.body, 'base64').length);

  // No result frame or final archive. Only the non-host's checkpoint survives.
  await peer.close();
  await a.close();
  await app.close();
  closed = true;
  const secret = receipt.ticket.slice(0, 64);
  const file = fileURLToPath(new URL('../logs/recovery/' + createHash('sha256').update(secret).digest('hex') + '.save', import.meta.url));
  await readRecovery(receipt.ticket);
  await unlink(file);
  assert.equal((await readRecovery(receipt.ticket, receipt.backup)).seat, 1);
  assert.equal((await readRecovery(hostCopy.ticket, hostCopy.backup)).seat, 0);
  await assert.rejects(readRecovery(receipt.ticket, { ...receipt.backup, size: receipt.backup.size + 1 }), /backup/);

  app = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  closed = false;
  const b = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  t.after(() => b.close());
  await b.hello('BackupAgain');
  const net = {
    async request(t, fields) {
      const reply = await b.request({ t, ...fields });
      if (reply.t !== 'error') return reply;
      throw Object.assign(Error(reply.code), { code: reply.code, detail: reply.detail });
    },
  };

  const altered = { ...receipt.backup, body: receipt.backup.body.slice(0, -1) + (receipt.backup.body.endsWith('A') ? 'B' : 'A') };
  await assert.rejects(resumeRoom(net, { ticket: receipt.ticket, backup: altered }), undefined,
    'a corrupt portable backup must fail its checksum');
  await resumeRoom(net, { ticket: receipt.ticket, backup: receipt.backup });
  const resumed = await b.waitFor('room.state', s => s.recoveryRound === 1);
  assert.equal(resumed.recoveryCanJoin, true);
  assert.deepEqual(resumed.seats.map(s => !!s.recoveryPlaceholder), [true, false, false, false]);
  const other = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  t.after(() => other.close());
  await other.hello('NewPeer');
  await ok(other, 'room.join', { code: resumed.code });
  const filled = await other.waitFor('room.state', s => s.recoveryRound === 1);
  assert.equal(filled.recoveryCanJoin, false);
  assert.ok(filled.seats.every(s => !Object.hasOwn(s, 'recoveryPlaceholder')));
  await ok(other, 'room.ready', { ready: true });
  await ok(b, 'room.start');
  const restored = app.lobby.rooms.get(resumed.code).match;
  assert.deepEqual(restored.order.slice(0, 2).map(p => p.name), ['NewPeer', 'BackupAgain']);
  assert.equal(restored.order[0].funds, 77);
  assert.equal(restored.order[1].funds, 81);
  assert.deepEqual(restored.order.map(p => p.isBot), [false, false, true, true]);
  assert.equal(restored.battleSeed('n:1:0'), m.battleSeed('n:1:0'));
  assert.deepEqual(restored.errors, []);
});

test('reconnect batches deduplicate operations and keep private receipts out of downloads', () => {
  const log = { partial: true, rounds: [{ round: 1, events: [{ n: 1 }] }], replay: { battles: [{ round: 1, fieldId: 'a' }] } };
  const saved = mergeArchive([{ log }, { receipt: { round: 1, boundary: 'ready', ticket: 'private' } }, { log }]);
  assert.equal(saved.log.rounds[0].events.length, 1);
  assert.equal(saved.log.replay.battles.length, 1);
  assert.equal(saved.receipts['1ready'], 'private');
  assert.ok(!JSON.stringify(saved.log).includes('private'));
});

test('archives retain a browser backup beside its private ticket', () => {
  const backup = { format: 'sp-recovery-backup/2', id: 'a'.repeat(32), size: 28, body: 'AAAA' };
  const saved = mergeArchive([{ receipt: { round: 2, boundary: 'open', ticket: 'private', backup,
    code: 'ABCD', matchNo: 1, startedAt: '2026-12-14T00:00:00.000Z', version: LOBBY_DEFAULT_VERSION } }]);
  assert.deepEqual(saved.receipts['2open'], { ticket: 'private', backup });
  assert.equal(saved.log.recoveryOnly, true);
  assert.equal(saved.log.roomCode, 'ABCD');
  assert.equal(saved.log.rounds[0].round, 2);
  assert.ok(!JSON.stringify(saved.log).includes('private'));
});

test('recovery-only rows allow navigation even when the journal never arrived', () => {
  const saved = mergeArchive([2, 1, 2].map(round => ({ receipt: {
    round, boundary: 'open', code: 'ABCD', matchNo: 1, ticket: 'private',
  } })));
  assert.deepEqual(saved.log.rounds.map(r => r.round), [1, 2]);
  assert.equal(saved.log.recoveryOnly, true);
});

test('a successor spectator host can restore an all-bot checkpoint with reserved human seats', { timeout: 60000 }, async t => {
  const server = async () => {
    const app = await startServer({ port: 0, host: '127.0.0.1', quiet: true, assetIndex: false, studio: false, seedFn: () => 42 });
    t.after(() => app.close());
    return app;
  };
  const client = async (app, name) => {
    const c = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
    t.after(() => c.close());
    await c.hello(name);
    return c;
  };
  const ok = async (c, type, extra = {}) => assert.equal((await c.request({ t: type, ...extra })).t, 'ok', type);
  const app = await server();
  const player = await client(app, 'Player');
  await ok(player, 'room.create', { mode: 'coop', difficulty: 'NORMAL' });
  const { code } = await player.waitFor('room.state');
  for (let i = 1; i < 4; ++i) await ok(player, 'room.addBot');
  await ok(player, 'room.start');
  const original = app.lobby.rooms.get(code).match;
  original.guard(() => {
    original.enterBandDraft();
    original.finishBandDraft(true);
    original.startRound(1);
    original.enterPrep();
    original.endPrep();
  });
  assert.deepEqual(original.errors, []);
  const first = await player.waitFor('m.receipt', r => r.boundary === 'ready');
  original.finish({ victory: false, reason: 'test' });
  await player.waitFor('m.result');
  await ok(player, 'room.resume', { ticket: first.ticket });
  const resumed = await player.waitFor('room.state', s => s.recoveryRound === 1);
  const host = await client(app, 'Successor'), other = await client(app, 'Other');
  for (const c of [host, other]) await ok(c, 'room.spectate', { code: resumed.code });
  await ok(player, 'room.leave');
  // A human reservation still counts when the full roster looks like four bots.
  await ok(player, 'room.resume', { ticket: first.ticket, code: resumed.code });
  assert.equal(app.lobby.rooms.get(resumed.code).seats[0].isBot, false);
  await ok(player, 'room.leave');
  await ok(host, 'room.start');
  const match = app.lobby.rooms.get(resumed.code).match;
  const automated = [[true, true], [true, false], [true, false], [true, false]];
  assert.deepEqual(match.order.map(s => [s.isBot, s.privateSeat]), automated);
  const receipt = await host.waitFor('m.receipt', r => r.boundary === 'ready');
  match.finish({ victory: false, reason: 'test' });
  await other.waitFor('m.result');
  assert.ok(!other.log.some(f => f.t === 'm.receipt'));
  const { ticket, backup } = receipt;
  assert.equal((await readRecovery(ticket)).seat, -1);
  assert.equal((await readRecovery(ticket, backup)).seat, -1);

  // Check the roster rules independently of transport corruption using fresh test payloads.
  const rejects = async change => {
    const save = JSON.parse(Buffer.from(backup.body, 'base64').toString());
    const state = unpackState(save.bytes);
    change(save, state.seats);
    save.bytes = packState(state);
    const bytes = Buffer.from(JSON.stringify(save));
    const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
    await assert.rejects(readRecovery(ticket, { ...backup, id, size: bytes.length, body: bytes.toString('base64') }), /claim/);
  };
  await rejects((_, seats) => { delete seats[0].privateSeat; });
  await rejects((_, seats) => { seats[1].privateSeat = true; });
  await rejects(save => { save.seats[0].isBot = true; });
  await rejects((_, seats) => { seats[0].isBot = false; });
  await rejects(save => { save.claims.extra = -1; });
  await rejects(save => { save.claims.extra = 0; });
  await rejects((save, seats) => { save.mode = 'solo'; save.seats.length = 1; seats.length = 1; });

  // Force the real browser upload path, even though the test servers share a local save directory.
  const target = await server();
  const owner = await client(target, 'Owner');
  const upload = { async request(type, fields) {
    if (type === 'room.resume') throw Object.assign(Error('unavailable'), { code: 'BAD_TARGET', detail: 'save unavailable' });
    const response = await owner.request({ t: type, ...fields });
    if (response.t === 'error') throw Object.assign(Error(response.code), { code: response.code, detail: response.detail });
    return response;
  } };
  await resumeRoom(upload, receipt);
  const restored = await owner.waitFor('room.state', s => s.recoveryRound === 1);
  assert.equal(restored.spectators.length, 1);
  assert.equal(restored.hostId, restored.spectators[0].playerId);
  assert.deepEqual(restored.seats.map(s => [s.isBot, !!s.recoveryPlaceholder]), automated);
  await assert.rejects(resumeRoom(upload, receipt, restored.code), { code: 'BAD_TARGET' });
  const room = target.lobby.rooms.get(restored.code);
  assert.ok(room.seats.filter(Boolean).every(s => s.isBot));
  await ok(owner, 'room.setAiTakeover', { on: true });
  await ok(owner, 'room.start');
  assert.deepEqual(room.match.order.map(s => [s.isBot, s.privateSeat]), automated);
  const observer = await client(target, 'Observer');
  await ok(observer, 'room.spectate', { code: restored.code });
  const refused = await observer.request({ t: 'room.aiRequest', botId: room.seats[0].playerId });
  assert.equal(refused.code, 'BAD_TARGET');
  assert.match(refused.detail, /active AI/);
  assert.deepEqual(room.match.errors, []);
});
