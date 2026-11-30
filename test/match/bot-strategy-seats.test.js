// #816 P1: per-seat strategy overrides (SP_BOT_STRATEGY_SEATS / opts.botStrategySeats). The default match keeps
// one strategy object for every seat; a seat override changes only that seat's hooks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEGACY_BOT, defineBotStrategy } from '../../server/match/botStrategyContract.js';
import { getBotStrategy, getBotStrategySeats } from '../../server/match/botStrategies.js';
import { replayTestMatch, decodeTestTrace } from '../../server/match/testReplay.js';
import { makeMatch, checkInvariants, giveItem, DATA } from './harness.js';
import { getVersionData } from '../../server/data.js';
const REGULATION = 'act3autochess@V3_1';
import { FakeBattle } from './fakeBattle.js';

const ENV = ['SP_BOT_STRATEGY', 'SP_BOT_STRATEGY_SEATS'];
/** Clear both variables for the test and restore them afterwards. */
function cleanEnv(t) {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  t.after(() => { for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });
}
const bots = (opts = {}) => makeMatch({ mode: 'coop', difficulty: 'NORMAL', humans: 0, bots: 3, seed: 7, fake: true, ...opts });
const journalLog = (entries) => ({ info(line) {
  if (line.startsWith('[test-input ')) entries.push(JSON.parse(line.slice(line.indexOf(']') + 2)));
} });

test('the seat list parses seat:id entries and rejects malformed ones', () => {
  assert.deepEqual(getBotStrategySeats(undefined), {});
  assert.deepEqual(getBotStrategySeats(''), {});
  const seats = getBotStrategySeats(' 1:ioleta , 3 : adaptive ');
  assert.deepEqual(Object.keys(seats), ['1', '3']);
  assert.equal(seats[1], getBotStrategy('ioleta'));
  assert.equal(seats[3], getBotStrategy('adaptive'));
  assert.ok(Object.isFrozen(seats));
  assert.equal(getBotStrategySeats({ 0: 'legacy' })[0], LEGACY_BOT);
  for (const [text, error] of [['4:legacy', /seat must be 0\.\.3, got "4"/], ['-1:legacy', /seat must be 0\.\.3/],
    ['a:legacy', /seat must be 0\.\.3/], ['1.5:legacy', /seat must be 0\.\.3/], ['1', /expected seat:id/],
    ['1:legacy,', /expected seat:id/], ['1:', /seat 1 needs a strategy id/], ['1:legacy,1:ioleta', /seat 1 is listed twice/],
    ['2:legcay', /seat 2: Unknown bot strategy: legcay; available: legacy/], ['0:legacy,1:legacy,2:legacy,3:legacy,0:legacy', /at most 4 seats/],
    [{ 1: '' }, /seat 1 needs a strategy id/], [{ 1: null }, /seat 1 needs a strategy id/], [['legacy'], /seat:id list or/], [42, /seat:id list or/]]) {
    assert.throws(() => getBotStrategySeats(text), error, String(text));
  }
});

test('a match without overrides plays every seat with its one strategy; explicit options win over the environment', (t) => {
  cleanEnv(t);
  const plain = bots();
  t.after(() => plain.m.dispose());
  assert.deepEqual(plain.m.seatBots, {});
  for (const ps of plain.m.order) assert.equal(plain.m.botFor(ps), LEGACY_BOT);
  process.env.SP_BOT_STRATEGY_SEATS = '1:ioleta';
  const fromEnv = bots();
  t.after(() => fromEnv.m.dispose());
  assert.equal(fromEnv.m.botFor(fromEnv.m.order[1]), getBotStrategy('ioleta'));
  assert.equal(fromEnv.m.botFor(fromEnv.m.order[0]), LEGACY_BOT);
  const explicit = bots({ botStrategySeats: {} });
  t.after(() => explicit.m.dispose());
  assert.deepEqual(explicit.m.seatBots, {});
  process.env.SP_BOT_STRATEGY_SEATS = '1:legcay';
  assert.throws(() => bots(), /seat 1: Unknown bot strategy: legcay/);
});

test('each seat runs only its own hooks: drafts, sliced prep and personal bounty choices', (t) => {
  cleanEnv(t);
  const seen = { base: new Set(), seat: new Set() };
  const probe = (id, into) => defineBotStrategy({ id,
    pickBand(m, ps) { into.add(`band:${ps.seat}`); return LEGACY_BOT.pickBand(m, ps); },
    pickCard(m, ps, cards, available) { into.add(`card:${ps.seat}`); return available.at(-1); },
    *prepBegin(m, ps, opts) { into.add(`begin:${ps.seat}`); return yield* LEGACY_BOT.prepBegin(m, ps, opts); },
    *prepEnd(m, ps, job) { into.add(`end:${ps.seat}`); yield* LEGACY_BOT.prepEnd(m, ps, job); },
  });
  const h = bots({ botStrategy: probe('probe-base', seen.base), botStrategySeats: { 1: probe('probe-seat', seen.seat) } });
  t.after(() => h.m.dispose());
  const { m } = h;
  h.start();
  assert.ok(h.run(() => m.phase === 'PREP' && m.order.every((ps) => ps.ready)));
  assert.deepEqual([...seen.seat].sort(), ['band:1', 'begin:1', 'end:1']);
  assert.deepEqual([...seen.base].sort(), ['band:0', 'band:2', 'begin:0', 'begin:2', 'end:0', 'end:2']);
  const ps = m.order[1];
  ps.ready = false;
  const art = giveItem(m, ps, 'chess_item_6_03_m');
  assert.ok(ps.useArt(art.uid, 10, 5).ok);
  m.autoPickPersonalChoice(ps, 'bot');
  assert.ok(seen.seat.has('card:1') && !seen.base.has('card:1'));
  checkInvariants(m);
  assert.deepEqual(h.logs.error, []);
});

test('no override, an empty override and an override naming the default play the same match', (t) => {
  cleanEnv(t);
  const play = (opts) => {
    const h = bots({ botStrategy: 'legacy', ...opts });
    t.after(() => h.m.dispose());
    h.start();
    assert.ok(h.run(() => h.m.round >= 3 && h.m.phase === 'PREP' && h.m.order.every((ps) => ps.ready)));
    return { pub: h.m.publicView(), own: h.m.order.map((ps) => ps.privateView()), rng: h.m.rngBots.state() };
  };
  const base = play({});
  for (const botStrategySeats of [{}, { 1: 'legacy' }, '0:legacy,2:legacy']) {
    assert.deepEqual(play({ botStrategySeats }), base, JSON.stringify(botStrategySeats));
  }
});

test('a seat under AI 托管 plays its seat override', (t) => {
  cleanEnv(t);
  const seats = new Set();
  const h = makeMatch({ mode: 'coop', difficulty: 'NORMAL', humans: 1, bots: 1, seed: 7, fake: true,
    botStrategySeats: { 0: defineBotStrategy({ id: 'probe-takeover',
      *prepBegin(m, ps, opts) { seats.add(ps.seat); return yield* LEGACY_BOT.prepBegin(m, ps, opts); } }) } });
  t.after(() => h.m.dispose());
  const { m } = h;
  h.start().toPrep();
  assert.ok(h.run(() => m.order[1].ready));
  assert.deepEqual([...seats], [], 'the AI teammate on seat 1 plays the match strategy');
  const human = m.order[0];
  assert.equal(human.isBot, false);
  m.setAutoplay(human, true);
  assert.ok(h.run(() => human.ready));
  assert.deepEqual([...seats], [0]);
});

test('journals record per-seat IDs beside botStrategy and replay them without reading the environment', (t) => {
  cleanEnv(t);
  const record = (opts) => {
    const entries = [];
    const h = bots({ test: true, log: journalLog(entries), ...opts });
    t.after(() => h.m.dispose());
    h.start();
    assert.ok(h.run(() => h.m.round >= 2 && h.m.phase === 'PREP' && h.m.order.every((ps) => ps.ready)));
    return { h, journal: decodeTestTrace(entries) };
  };
  const plain = record({});
  assert.equal(plain.journal[0].options.botStrategy, 'legacy');
  assert.equal('botStrategySeats' in plain.journal[0].options, false, 'no overrides: the old journal shape');
  const { h, journal } = record({ botStrategySeats: '1:adaptive' });
  assert.equal(journal[0].options.botStrategy, 'legacy');
  assert.deepEqual(journal[0].options.botStrategySeats, { 1: 'adaptive' });
  process.env.SP_BOT_STRATEGY_SEATS = '0:changed-after-recording';
  for (const recording of [journal, plain.journal]) {
    const copy = replayTestMatch(DATA, structuredClone(recording), { BattleClass: FakeBattle });
    try {
      const original = recording === journal ? h.m : plain.h.m;
      assert.deepEqual(copy.seatBots, recording === journal ? { 1: getBotStrategy('adaptive') } : {});
      assert.deepEqual(copy.publicView(), original.publicView());
      assert.deepEqual(copy.order.map((ps) => ps.privateView()), original.order.map((ps) => ps.privateView()));
      assert.equal(copy.rngBots.state(), original.rngBots.state());
      assert.equal(copy.errorCount, 0);
    } finally { copy.dispose(); }
  }
  const unknown = structuredClone(journal);
  unknown[0].options.botStrategySeats = { 1: 'unavailable-recorded-strategy' };
  assert.throws(() => replayTestMatch(DATA, unknown), /seat 1: Unknown bot strategy: unavailable-recorded-strategy/);
});

test('one external seat creates the one external host; only that seat asks it, within SP_EXTERNAL_AI_SEATS', (t) => {
  cleanEnv(t);
  const none = bots();
  t.after(() => none.m.dispose());
  assert.equal(none.m.externalAI, null);
  for (const [externalAI, asked] of [[undefined, [1]], [{ seats: [0, 1] }, [1]], [{ seats: [0] }, []]]) {
    const h = bots({ botStrategySeats: { 1: 'external' }, externalReplay: true, externalAI });
    t.after(() => h.m.dispose());
    const { m } = h;
    assert.ok(m.externalAI);
    const seats = [];
    const start = m.externalAI.start.bind(m.externalAI);
    m.externalAI.start = (ps, decision) => { seats.push(ps.seat); return start(ps, decision); };
    h.start();
    assert.ok(h.run(() => m.phase === 'BAND_DRAFT' && m.order.every((ps) => ps.bandId || m.externalAI.jobs.size > 0)));
    assert.deepEqual([...new Set(seats)], [1], JSON.stringify(externalAI));
    assert.deepEqual([...m.externalAI.states.keys()].map((id) => m.players.get(id).seat), asked);
  }
});

test('every spectator must ready during prep before an AI battle starts', (t) => {
  cleanEnv(t);
  const h = bots({ data: getVersionData(REGULATION), difficulty: 'ABYSS', bots: 4, modeId: 'mode_multi_abyss',
    spectators: ['host', 'friend'], hostId: 'host', manualRounds: true, botForecastEnabled: false });
  const { m } = h;
  t.after(() => m.dispose());
  m.clientCombat = false;
  const ready = (id, round, on = true) => m.handle(id, { t: 'g.spectatorReady', round, on });
  h.start();
  assert.ok(h.run(() => m.phase === 'PREP'));
  assert.equal(m.round, 1);
  assert.equal(ready('host', 1).error, 'WRONG_PHASE');
  assert.ok(h.run(() => m.publicView().roundReady?.round === 1));
  assert.equal(m.deadline, 0);
  assert.ok(m.order.every(ps => ps.ready));
  const events = m.publicView().botOps.events;
  assert.equal(events.filter(e => e.kind === 'band').length, 4);
  assert.equal(events.filter(e => e.kind === 'shop').length, 4);
  assert.ok(events.some(e => e.kind === 'buy' && e.id));
  assert.equal(ready('host', 2).error, 'BAD_TARGET');
  assert.equal(ready('host', 1).ok, true);
  assert.equal(m.phase, 'PREP');
  assert.equal(ready('host', 1, false).ok, true);
  assert.equal(ready('friend', 1).ok, true);
  assert.equal(m.phase, 'PREP');
  assert.deepEqual(m.publicView().roundReady.ready, ['friend']);
  assert.equal(ready('host', 1).ok, true);
  assert.ok(h.run(() => m.phase === 'COMBAT'));
  assert.equal(ready('host', 1).error, 'WRONG_PHASE');

  assert.ok(h.run(() => m.publicView().roundReady?.round === 2));
  assert.equal(m.phase, 'PREP');
  assert.equal(m.round, 2);
  assert.deepEqual(m.publicView().botOps.history, [{ round: 1, events }]);
  assert.equal(ready('host', 2).ok, true);
  m.removeSpectator('friend');
  assert.deepEqual(m.publicView().roundReady, { round: 2, ready: [], total: 1 });
  assert.equal(ready('host', 2).ok, true);
  assert.ok(h.run(() => m.phase === 'COMBAT'));
  assert.equal(m.publicView().roundReady, undefined);
  assert.ok(h.run(() => m.publicView().roundReady?.round === 3));
  assert.deepEqual(m.publicView().botOps.history.map(r => r.round), [1, 2]);
  assert.deepEqual(m.publicView().botOps.history[0].events, events);
  m.finish({ victory: false });
  assert.deepEqual(m.lastResultMsg.botOpsExport.rounds.map(r => r.round), [1, 2, 3]);
  assert.deepEqual(m.lastResultMsg.botOpsExport.rounds[0].events, events);
  assert.deepEqual(h.logs.error, []);
});

test('changing observer playback interval preserves AI actions and RNG state', (t) => {
  cleanEnv(t);
  const trace = (botOpInterval) => {
    const h = bots({ data: getVersionData(REGULATION), difficulty: 'ABYSS', bots: 4, modeId: 'mode_multi_abyss',
      spectators: ['host'], manualRounds: true, botForecastEnabled: false, botOpInterval });
    const { m } = h;
    t.after(() => m.dispose());
    m.clientCombat = false;
    h.start();
    assert.ok(h.run(() => m.publicView().roundReady?.round === 1));
    const log = m.publicView().botOps;
    assert.equal(log.interval, botOpInterval);
    return { events: log.events, players: m.order.map(ps => ps.privateView()), meta: m.rngMeta.state(), bots: m.rngBots.state() };
  };
  assert.deepEqual(trace(0), trace(500));
});


test('client AI sends observations only to its operator and cannot replay or cross seats', (t) => {
  cleanEnv(t);
  const plugin = { id: 'fixture', name: 'Fixture', version: '1.0.0', build: 'a'.repeat(64) };
  const h = bots({ data: getVersionData(REGULATION), difficulty: 'ABYSS', bots: 4, modeId: 'mode_multi_abyss',
    spectators: ['host', 'friend'], manualRounds: true, botForecastEnabled: false,
    clientAi: [{ seat: 0, playerId: 'host', plugin }] });
  const { m } = h;
  t.after(() => m.dispose());
  const decisions = () => h.sent.filter(([, frame]) => frame.t === 'm.aiDecision');
  h.start();
  assert.ok(h.run(() => decisions().length > 0));
  const [recipient, first] = decisions()[0];
  if (first.observation.context.kind === 'briefing') {
    assert.equal(m.handle('host', { t: 'g.aiAction', seat: 0, id: first.observation.id,
      action: { t: 'g.bondGroup', idx: 0, setupRevision: first.observation.public.setupRevision } }).ok, true);
    assert.ok(h.run(() => decisions().some(([, frame]) => frame.observation.context.kind === 'band')));
  }
  const begin = decisions().find(([, frame]) => frame.observation.context.kind === 'band')[1];
  assert.equal(recipient, 'host');
  assert.equal(begin.seat, 0);
  assert.equal(begin.observation.own.seat, 0);
  assert.ok(!Object.hasOwn(begin.observation.public, 'botOps'));
  assert.ok(!Object.hasOwn(begin.observation.public, 'hiddenBossId'));
  assert.ok(!Object.hasOwn(begin.observation, 'seed'));
  const send = (who, frame, action) => m.handle(who, { t: 'g.aiAction', seat: frame.seat, id: frame.observation.id, action });
  assert.equal(send('friend', begin, null).error, 'BAD_TARGET');
  assert.equal(send('host', begin, { t: 'g.spectatorReady', round: 1, on: true }).ok, true);
  const retry = decisions().at(-1)[1];
  assert.equal(retry.observation.feedback.error, 'BAD_MSG');
  assert.equal(send('host', begin, null).error, 'BAD_TARGET');
  assert.equal(send('host', retry, { t: 'g.band', bandId: retry.observation.context.bands[0] }).ok, true);
  assert.ok(m.botOps.some(event => event.seat === 0 && event.kind === 'band' && event.clientStrategy === plugin.id));
  assert.ok(h.run(() => decisions().some(([, frame]) => ['recruit', 'prep'].includes(frame.observation.context.kind))));
  const next = decisions().at(-1)[1];
  if (next.observation.context.kind === 'recruit') {
    assert.equal(send('host', next, { t: 'g.diyBring', slots: [] }).ok, true);
    assert.ok(h.run(() => decisions().some(([, frame]) => frame.observation.context.kind === 'prep')));
  }
  const prep = decisions().at(-1)[1];
  assert.equal(prep.observation.context.kind, 'prep');
  m.onDisconnect('host');
  assert.equal(send('host', prep, { t: 'g.ready', ready: true }).error, 'BAD_TARGET');
  assert.ok(m.botOps.some(event => event.seat === 0 && event.kind === 'clientFallback' && event.reason === 'disconnect'));
});

test('a player can run a bot teammate and still ready their own seat normally', (t) => {
  const plugin = { id: 'fixture', name: 'Fixture', version: '1.0.0', build: 'a'.repeat(64) };
  const h = bots({ humans: 1, bots: 1, spectators: ['viewer'],
    clientAi: [{ seat: 1, playerId: 'p_0', plugin }] });
  const { m } = h;
  t.after(() => m.dispose());
  h.onSend.push((id, frame) => {
    if (frame.t === 'm.aiDecision' && frame.observation.context.kind !== 'prep') {
      m.later(0, () => m.handle(id, { t: 'g.aiAction', seat: frame.seat, id: frame.observation.id, action: null }));
    }
  });
  h.start();
  assert.ok(h.drive(() => h.lastTo('p_0', 'm.aiDecision')?.observation.context.kind === 'prep', { ready: false }));
  const frame = h.lastTo('p_0', 'm.aiDecision');
  assert.equal(frame.observation.own.playerId, 'ai_0');
  assert.equal(m.publicView().players[1].clientBot.name, plugin.name);
  assert.equal(h.lastTo('viewer', 'm.aiDecision'), null);
  const ready = { t: 'g.ready', ready: true };
  const command = { t: 'g.aiAction', seat: 1, id: frame.observation.id, action: ready };
  assert.equal(m.handle('viewer', command).error, 'BAD_TARGET');
  assert.equal(m.handle('p_0', { ...command, seat: 0 }).error, 'BAD_TARGET');
  assert.equal(m.handle('p_0', command).ok, true);
  assert.equal(h.ps('ai_0').ready, true);
  assert.equal(h.ps('p_0').ready, false);
  assert.equal(m.handle('p_0', ready).ok, true);
  assert.ok(h.run(() => m.phase === 'COMBAT'));
  assert.equal(m.publicView().roundReady, undefined);
  assert.ok(m.publicView().botOps.events.some(event => event.seat === 1));
  m.finish({ victory: false, reason: 'test' });
  const playerExport = h.lastTo('p_0', 'm.result').botOpsExport;
  assert.equal(playerExport.seats[1].clientStrategy.name, plugin.name);
  assert.deepEqual(h.lastTo('viewer', 'm.result').botOpsExport, playerExport);
});

test('solo settlement can export its AI operation log even if no AI acted', (t) => {
  const h = makeMatch({ mode: 'solo', humans: 1, fake: true });
  t.after(() => h.m.dispose());
  assert.deepEqual(h.m.publicView().botOps.events, []);
  h.m.finish({ victory: false, reason: 'test' });
  assert.deepEqual(h.lastTo('p_0', 'm.result').botOpsExport.rounds, [{ round: 1, events: [] }]);
});
