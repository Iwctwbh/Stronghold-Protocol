import test from 'node:test';
import assert from 'node:assert/strict';
import { makeMatch } from './harness.js';
import { PHASE, ERR } from '../../shared/constants.js';
import { LOBBY_DEFAULT_VERSION } from '../../shared/versions.js';
import { getVersionData } from '../../server/data.js';
import { packState, unpackState } from '../../server/portableCheckpoint.js';

const runner = 'viewer';
const collaboration = [runner, 'cohost', 'other'];
const assignment = (seat = 0) => ({ playerId: runner, seat, bundle: { id: 'demo', build: 'd'.repeat(64) } });

function setup(t, overrides = {}) {
  const h = makeMatch({ seed: 42, fake: true, humans: 0, bots: 1, spectators: collaboration,
    roundControllers: collaboration.slice(0, 2), ...overrides });
  t.after(() => {
    h.m.dispose();
    assert.deepEqual(h.sched.errors, []);
    assert.deepEqual(h.logs.error, []);
  });
  const latest = () => h.lastTo(runner, 'm.aiDecision')?.observation;
  const send = (action, id = latest().id) => h.m.handle(runner, {
    t: 'g.aiAction', seat: h.lastTo(runner, 'm.aiDecision').seat, id, action,
  });
  const confirm = (pid, on = true, round = 1) => h.m.handle(pid, { t: 'g.spectatorReady', round, on });
  return { ...h, latest, send, confirm };
}

test('regulation delegates choose the group, skills and a legal roster before normal prep', t => {
  const data = getVersionData(LOBBY_DEFAULT_VERSION);
  const h = setup(t, { modeId: 'mode_single_1', data, browserBots: [assignment()] });
  h.start();
  assert.equal(h.latest().context.kind, 'briefing');
  assert.ok(h.send({ t: 'g.bondGroup', idx: 1, setupRevision: 0 }).ok);
  assert.ok(h.run(() => h.latest().context.kind === 'loadout'));
  assert.equal(h.latest().public.bondChoice.picked, 1);
  assert.ok(h.send({ t: 'g.aiLoadout', entries: {} }).ok);
  assert.ok(h.run(() => h.latest().context.kind === 'band'));
  assert.ok(h.send({ t: 'g.band', bandId: h.latest().context.bands[0] }).ok);
  assert.ok(h.run(() => h.latest().context.kind === 'recruit'));
  const { diy, diyBanned } = h.latest().own;
  const legal = Object.keys(diy).find(id => !diyBanned.includes(id));
  assert.ok(legal, 'the original auto roster is visible to the assigned seat');
  assert.ok(h.send({ t: 'g.diyBring', slots: [legal] }).ok);
  assert.ok(h.run(() => h.latest().context.kind === 'prep'));
  assert.deepEqual(h.latest().own.diyBring, [legal]);
  assert.equal(h.latest().context.untimed, true);
  assert.equal(h.latest().public.hiddenBossId, undefined);
  assert.equal(h.latest().public.botOps, undefined);
  assert.ok(h.send({ t: 'g.ready', ready: true }).ok);
  assert.ok(h.m.roundConfirmations);
});

test('a new setup revision replaces an outstanding skills request and preserves the lone human timer', t => {
  const h = setup(t, { humans: 1, browserBots: [assignment(1)], playerDecisionTimeScale: 1000 });
  h.start();
  const previous = h.latest();
  assert.equal(previous.context.kind, 'loadout');
  assert.ok(h.m.requestSetupReroll('p_0', 0).ok);
  assert.equal(h.latest().public.setupRevision, 1);
  assert.notEqual(previous.context.window, h.latest().context.window);
  assert.equal(h.send(null, previous.id).error, ERR.BAD_TARGET);
  assert.ok(h.send(null).ok);
  assert.equal(h.m.deadline, 0);
  assert.equal(h.m.roundControllers, null);
  assert.ok(h.m.handle('p_0', { t: 'g.infoReady', setupRevision: 1 }).ok);
  assert.ok(h.run(() => h.m.phase === PHASE.BAND_DRAFT));
});

test('unauthorized or replayed answers cannot spend attempts and the 64th rejected action releases the seat', t => {
  const h = setup(t, { browserBots: [assignment()] });
  h.start();
  const first = h.latest();
  assert.equal(h.m.handle('other', { t: 'g.aiAction', seat: 0, id: first.id, action: null }).error, ERR.BAD_TARGET);
  for (let i = 0; i < 64; i++) {
    const frame = h.latest();
    assert.equal(frame.context.remaining, 64 - i);
    if (i) assert.equal(frame.feedback.error, ERR.BAD_MSG);
    assert.ok(h.send({ t: 'g.ready', ready: false }).ok);
    assert.equal(h.send(null, frame.id).error, ERR.BAD_TARGET);
  }
  assert.equal(h.lastTo(runner, 'm.aiDecisionEnd').reason, 'limit');
  assert.equal(h.m.browserBots.windows.size, 0);
  assert.equal(h.m.journal.snapshot(true).events.filter(e => e.kind === 'clientFallback' && e.reason === 'limit').length, 1);
  assert.ok(h.run(() => h.latest().context.kind === 'band'));
});

test('only permanent controller departures affect spectator approval and a new viewer can take over', t => {
  const h = setup(t);
  h.start();
  assert.ok(h.run(() => h.m.roundConfirmations));
  assert.equal(h.confirm('other').error, ERR.SPECTATOR);
  assert.equal(h.confirm(runner, true, 2).error, ERR.BAD_TARGET);
  assert.ok(h.confirm(runner).ok);
  h.m.onDisconnect('cohost');
  h.m.removeSpectator('other');
  assert.deepEqual(h.m.publicView().roundReady, { round: 1, controllers: [runner, 'cohost'], ready: [runner] });
  assert.ok(h.confirm(runner, false).ok);
  h.m.removeSpectator('cohost');
  h.m.removeSpectator(runner);
  h.sched.advance(600000);
  assert.equal(h.m.phase, PHASE.PREP);
  h.m.addSpectator('successor');
  assert.deepEqual(h.lastTo('successor', 'm.public').roundReady.controllers, ['successor']);
  assert.ok(h.confirm('successor').ok);
  assert.ok(h.run(() => h.m.phase === PHASE.COMBAT));
});

test('delegated prep uses the scaled deadline, then waits for explicit spectator approval', t => {
  const h = setup(t, { bots: 2, playerDecisionTimeScale: 5, browserBots: [assignment()] });
  h.start();
  h.runToPhase(PHASE.PREP);
  assert.equal(h.m.deadline - h.sched.now(), h.m.gd.prepTime(1) * 5000);
  assert.ok(h.run(() => h.latest().context.kind === 'prep'));
  const decision = h.latest();
  assert.equal(decision.context.budgetMs, h.m.deadline - h.sched.now());
  h.sched.advance(decision.context.budgetMs + 1);
  assert.equal(h.lastTo(runner, 'm.aiDecisionEnd').reason, 'timeout');
  assert.ok(h.m.order.every(p => p.ready));
  assert.equal(h.m.deadline, 0);
  assert.equal(h.send(null, decision.id).error, ERR.BAD_TARGET);
  assert.ok(h.confirm(runner).ok);
  h.sched.advance(600000);
  assert.equal(h.m.phase, PHASE.PREP);
  assert.ok(h.confirm('cohost').ok);
  assert.ok(h.run(() => h.m.phase === PHASE.COMBAT));
});

test('portable checkpoints preserve a zero RNG state and reject a broken board at startup', t => {
  let save;
  const original = setup(t);
  original.m.opts.saveRound = value => { save = value; };
  original.start().runToPhase(PHASE.PREP);
  assert.equal(save.boundary, 'open');
  const state = unpackState(save.bytes);
  state.streams[1] = 0;
  const resume = () => {
    const h = setup(t);
    h.m.opts.resumeBytes = packState(state);
    h.m.opts.resumeBoundary = save.boundary;
    return h;
  };
  const restored = resume().start();
  assert.equal(restored.m.rngShop.state(), 0);
  assert.ok(restored.run(() => restored.m.roundConfirmations));
  state.seats[0].board = null;
  const invalid = resume();
  assert.throws(() => invalid.start(), /invalid match checkpoint/);
  assert.equal(invalid.bc.length, 0);
});

test('a spectator inheriting an AI seat immediately restores player readiness instead of waiting on observers', t => {
  const h = setup(t);
  h.start();
  assert.ok(h.run(() => h.m.roundConfirmations));
  assert.ok(h.m.acceptAiHandover('ai_0', 'returning').ok);
  assert.equal(h.m.publicView().roundReady, undefined);
  assert.equal(h.confirm('cohost').error, ERR.SPECTATOR);
  assert.ok(h.m.handle('ai_0', { t: 'g.ready', ready: true }).ok);
  assert.ok(h.run(() => h.m.phase === PHASE.COMBAT));
});

test('a browser rehearsal skips reserved human seats and omits bot funds', t => {
  const h = setup(t, { humans: 1, bots: 2, hostId: 'p_0', botRehearsal: 3, botRehearsalDelegate: true });
  h.ps('ai_0').privateSeat = true;
  h.autoHumans().start().runToPhase(PHASE.SETTLE, 3);
  const tasks = h.allTo('p_0', 'b.rehearsal');
  assert.ok(tasks.length);
  for (const task of tasks) {
    assert.equal(task.playerId, 'ai_1');
    assert.doesNotMatch(JSON.stringify(task.specs), /"funds":/);
  }
});

test('restored human stand-ins never expose their shop to a browser assignment or the live journal', t => {
  const h = setup(t, { browserBots: [assignment()] });
  const ps = h.ps('ai_0');
  ps.privateSeat = true;
  h.start();
  assert.ok(h.run(() => h.m.roundConfirmations));
  assert.equal(h.latest(), undefined);
  assert.deepEqual(h.m.aiHandoverView().players, []);
  assert.equal(h.m.acceptAiHandover(ps.playerId, 'stranger').error, ERR.BAD_TARGET);
  assert.ok(ps.isBot && ps.privateSeat);
  assert.deepEqual(h.m.journal.snapshot(true).events, []);
  const events = h.m.journal.snapshot().rounds.flatMap(r => r.events);
  assert.ok(events.some(e => e.kind === 'shop'));
  assert.doesNotMatch(JSON.stringify(events), /"(funds|slots|price|gain)":/);
});
