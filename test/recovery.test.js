import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { readRecovery } from '../server/recovery.js';
import { startServer } from '../server/index.js';
import { TestClient } from './helpers/wsClient.js';
import { mergeArchive } from '../public/js/localArchive.js';
import { resumeRoom } from '../public/js/recoveryBackup.js';
import { LOBBY_DEFAULT_VERSION } from '../shared/versions.js';
import { Match } from '../server/match/Match.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { getVersionData } from '../server/data.js';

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
  await send('room.start');
  const save = await socket.waitFor('m.receipt', r => r.boundary === 'open', 20000);
  const origin = app.lobby.rooms.get(first.code).match;
  const emergency = [];
  app.lobby.journalSink = log => emergency.push(log);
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
  const { code } = await a.waitFor('room.state');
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
  const other = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  t.after(() => other.close());
  await other.hello('NewPeer');
  await ok(other, 'room.join', { code: resumed.code });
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
