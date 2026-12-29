import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Lobby } from '../server/lobby.js';
import { SessionRegistry } from '../server/net.js';
import { SIM_WORKER_CSP } from '../server/http/csp.js';
import { startServer } from '../server/index.js';
import { TestClient } from './helpers/wsClient.js';
import { DEFAULT_VERSION } from '../shared/versions.js';
import { getVersionData } from '../server/data.js';
import { loadoutOptions, validateC2S } from '../shared/protocol.js';
import { PHASE } from '../shared/constants.js';
import { BrowserBotDriver } from '../server/match/browserDriver.js';
import { MatchJournal } from '../server/match/matchJournal.js';
import { VirtualScheduler } from '../server/match/scheduler.js';
import { makeMatch } from './match/harness.js';
import { deriveSeed } from '../server/sim/rng.js';
import { attachBrowserBots, readBrowserBot } from '../public/js/browserBots.js';

test('the host selects a build, the owner accepts it, and a new seat never inherits the delegation', t => {
  const registry = new SessionRegistry();
  const lobby = new Lobby({ registry });
  t.after(() => lobby.shutdown());
  const user = name => Object.assign(registry.create(name), { connected: true });
  const host = user('Host'), runner = user('Runner'), other = user('Other');
  assert.ok(lobby.create(host, { mode: 'coop' }).ok);
  const room = lobby.roomOf(host);
  assert.ok(lobby.spectate(runner, { code: room.code }).ok);
  assert.ok(lobby.spectate(other, { code: room.code }).ok);
  assert.ok(lobby.addBot(host).ok);
  const request = (actor, t, args = {}) => lobby.onMessage(actor, { t, ...args });
  const build = 'f'.repeat(64);
  const manifest = { id: 'example', version: '1.2.3', name: 'Example', gameVersion: DEFAULT_VERSION, build };
  const offer = { seat: 1, playerId: runner.playerId, build };
  const accept = { seat: 1, build };
  const delegated = () => room.botConfig.matchOptions(room).browserBots;
  assert.equal(request(runner, 'room.aiRegister', { ...manifest, gameVersion: 'act1autochess' }).error, 'BAD_TARGET');
  assert.ok(request(runner, 'room.aiRegister', manifest).ok);
  assert.equal(request(runner, 'room.aiRegister', { ...manifest, name: 'Different' }).error, 'BAD_TARGET');
  assert.equal(request(other, 'room.aiAssign', offer).error, 'NOT_HOST');
  assert.equal(request(host, 'room.aiAssign', { ...offer, seat: 0 }).error, 'BAD_TARGET');
  assert.ok(request(host, 'room.aiAssign', offer).ok);
  assert.equal(delegated(), undefined);
  assert.equal(request(other, 'room.aiAccept', accept).error, 'BAD_TARGET');
  assert.equal(request(runner, 'room.aiAccept', { ...accept, build: 'e'.repeat(64) }).error, 'BAD_TARGET');
  assert.ok(request(runner, 'room.aiAccept', accept).ok);
  assert.deepEqual(delegated(), [{ ...offer, accepted: true, bundle: manifest }]);
  assert.ok(lobby.join(runner, { code: room.code }).ok);
  assert.equal(delegated().length, 1);
  runner.connected = false;
  lobby.onDisconnect(runner);
  assert.equal(delegated(), undefined);
  assert.deepEqual(room.toState().ai.packages, []);
  runner.connected = true;
  lobby.onHello(runner, { resumed: true });
  assert.equal(delegated().length, 1);
  assert.ok(lobby.removeBot(host, { seat: 1 }).ok);
  assert.ok(lobby.addBot(host).ok);
  assert.equal(delegated(), undefined);
  assert.deepEqual(room.toState().ai.assignments, {});
  assert.ok(lobby.leave(runner).ok);
  assert.deepEqual(room.toState().ai.packages, []);
});

test('the client AI protocol rejects source, invalid builds and unrecognized fields without changing normal intents', () => {
  const register = { t: 'room.aiRegister', id: 'example', name: 'Bot', version: '1.2.3',
    gameVersion: DEFAULT_VERSION, build: 'a'.repeat(64) };
  assert.equal(validateC2S(register), null);
  assert.ok(validateC2S({ ...register, sources: { 'bot.js': '' } }));
  assert.ok(validateC2S({ ...register, id: 'invalid/id' }));
  assert.ok(validateC2S({ ...register, build: 'x'.repeat(64) }));
  assert.ok(validateC2S({ t: 'room.aiAssign', seat: 0, playerId: 'player' }));
  assert.ok(validateC2S({ t: 'g.aiAction', seat: 0, id: 'd', action: null, $optional: [] }));
  assert.ok(validateC2S({ t: 'g.aiLoadout', entries: { chess: { skill: 1, module: null } } }));
  assert.equal(validateC2S({ t: 'g.refresh', oldField: 'retained' }), null);
});

test('only the two SES worker entry points receive the dedicated policy', async t => {
  const app = await startServer({ port: 0, host: '127.0.0.1', assetIndex: false, studio: false, quiet: true });
  t.after(() => app.close());
  const policy = async path => {
    const reply = await fetch('http://127.0.0.1:' + app.port + path, { method: 'HEAD' });
    assert.equal(reply.status, 200, path);
    return reply.headers.get('content-security-policy');
  };
  for (const path of ['/js/browserBotWorker.js', '/js/%62rowserBotWorker.js?v=1', '/js/battle/simWorker.js']) {
    assert.equal(await policy(path), SIM_WORKER_CSP);
  }
  for (const path of ['/', '/js/browserBots.js', '/shared/plugins/sandbox.js', '/sw.js']) {
    assert.doesNotMatch(await policy(path), /unsafe-eval/);
  }
});

test('worker strategies get private buffers and relative modules without the gameplay SDK or browser globals', () => {
  // SES lockdown changes global intrinsics. Exercise it inside an independent JS realm.
  const source = `
    import { parse } from 'acorn';
    import assert from 'node:assert/strict';
    import { initializeSandbox, loadBotModules } from './shared/plugins/sandbox.js';
    await initializeSandbox({ loadSES: () => import('ses') });
    const load = sources => loadBotModules(sources, parse);
    const files = {
      'bot.js': "import { read } from './data/math.js'; let calls = 0; export default () => read(++calls);",
      'data/math.js': 'function* values(n) { yield n ** 2; } export const read = n => new Float32Array([...values(n)])[0];',
    };
    const decide = load(files);
    assert.equal(decide(), 1);
    assert.equal(decide(), 4);
    assert.equal(load(files)(), 1);
    const powers = load({ 'bot.js': 'export default () => [typeof fetch,typeof process,typeof Date,typeof SharedArrayBuffer,typeof Math.random];' });
    assert.ok(powers().every(type => type === 'undefined'));
    for (const spec of ['sp:sdk@1', './missing.js', '../outside.js']) {
      assert.throws(() => load({ 'bot.js': "import '" + spec + "'; export default () => null;" }), /PLUGIN_SANDBOX_IMPORT/);
    }
    assert.throws(() => load({ 'bot.js': "import './bot.js';" }), /PLUGIN_SANDBOX_IMPORT/);
    assert.throws(() => load({ 'bot.js': 'export default async () => null;' }), /PLUGIN_SANDBOX_SYNTAX/);
    assert.throws(() => load({ 'bot.js': ' '.repeat(6 * 1024 * 1024 + 1) }), /PLUGIN_SANDBOX_LIMIT/);
  `;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
});

test('client AI failure reasons accompany only an explicit null action', () => {
  assert.match(validateC2S({ t: 'room.setBotOpInterval', ms: 0 }), /^unknown type/);
  const base = { t: 'g.aiAction', seat: 0, id: 'decision', action: null };
  assert.equal(validateC2S({ ...base, failure: 'SimBench step budget' }), null);
  assert.equal(validateC2S({ ...base, action: { t: 'g.ready', ready: true }, failure: 'late error' }),
    'failure only on yield');
  assert.equal(validateC2S({ ...base, failure: 'x'.repeat(161) }), 'bad field failure');
});

test('shared journals protect balances and shops of manual, autoplay and departed human seats', () => {
  const people = [
    { playerId: 'human', seat: 0, isBot: false },
    { playerId: 'autoplay', seat: 1, isBot: false, autoplay: true, botControlled: true },
    { playerId: 'departed', seat: 2, isBot: false, left: true, botControlled: true },
    { playerId: 'bot', seat: 3, isBot: true, botControlled: true },
  ];
  const [human, autoplay, departed, bot] = people;
  const m = { startedAt: 0, sched: { now: () => 1 }, opts: {}, gd: { config: {} }, round: 1, phase: PHASE.PREP, order: people,
    markPublic() {}, botFor: () => ({ id: 'legacy' }) };
  const journal = new MatchJournal(m);
  const slots = [{ id: 'private-card', price: 2 }];
  journal.observe(human, { actor: 'human' }, { t: 'g.command', effectId: 'skill', target: { slot: 0 } }, () => {
    const effect = journal.effect(human, { kind: 'command', price: 1, level: 3, slots, commandTarget: { kind: 'shop', slot: 0 } });
    assert.equal(Object.hasOwn(effect, 'slots'), false);
    effect.funds = 8;
    return { ok: true };
  });
  journal.observe(human, { actor: 'human' }, { t: 'g.buy', slot: 0 }, () => {
    journal.effect(human, { kind: 'buy', id: 'private-card', slot: 0, price: 2, funds: 6 });
    return { ok: true };
  });
  const refresh = journal.effect(autoplay, { kind: 'refresh', level: 3, price: 1, funds: 7, slots });
  assert.equal(Object.hasOwn(refresh, 'slots'), false);
  const command = journal.effect(departed, { kind: 'command', price: 0 });
  command.funds = 6;
  journal.effect(departed, { kind: 'sell', gain: 2, funds: 8 });
  journal.effect(bot, { kind: 'shop', price: 0, funds: 5, slots });
  m.round = 2;
  bot.isBot = false;
  journal.effect(bot, { kind: 'refresh', price: 1, funds: 4, slots });
  assert.deepEqual(journal.snapshot(true).events, []);
  const [live] = journal.snapshot(true).history[0].events;
  assert.equal(live.kind, 'shop');
  assert.equal(live.funds, 5);
  assert.deepEqual(live.slots, slots);
  assert.equal(journal.snapshot(true).history[0].events.length, 1);

  const verifyExport = () => {
    const events = journal.snapshot().rounds.flatMap(row => row.events);
    const [manual, purchase, auto, leftCommand, leftSell, aiShop, takenOver] = events;
    assert.deepEqual(manual.action, { t: 'g.command', effectId: 'skill' });
    assert.deepEqual(manual.effects, [{ kind: 'command', level: 3 }]);
    assert.equal(purchase.kind, 'g.buy');
    assert.equal(purchase.action, undefined);
    assert.equal(purchase.effects, undefined);
    assert.equal(auto.actor, 'builtin-ai');
    assert.deepEqual([auto.price, auto.level, leftCommand.price, leftSell.gain], [undefined, undefined, undefined, undefined]);
    for (const event of [manual, auto, leftCommand, leftSell, takenOver]) {
      assert.equal(Object.hasOwn(event, 'funds'), false);
      assert.equal(Object.hasOwn(event, 'slots'), false);
    }
    assert.deepEqual([aiShop.funds, aiShop.slots], [5, slots]);
  };
  verifyExport();
  m.ended = true;
  verifyExport();
});

test('four AI allow ordinary joins as spectators and wait for both round controllers', { timeout: 35000 }, async t => {
  // The journal assertions exercise a purchase from a specific twice-refreshed shop.
  const server = await startServer({ port: 0, host: '127.0.0.1', quiet: true, seedFn: () => 42 });
  t.after(() => server.close());
  const connect = async name => {
    const socket = await TestClient.connect('ws://127.0.0.1:' + server.port + '/ws');
    t.after(() => socket.close());
    return { socket, who: await socket.hello(name) };
  };
  const send = async (socket, type, payload = {}) => {
    const reply = await socket.request({ t: type, ...payload });
    assert.equal(reply.t, 'ok', JSON.stringify(reply));
  };
  const { socket, who } = await connect('host');
  let host = socket;
  await send(host, 'room.create', { mode: 'coop', difficulty: 'NORMAL' });
  const { code } = await host.waitFor('room.state');
  await send(host, 'room.spectate', { code });
  for (let n = 0; n < 4; n++) await send(host, 'room.addBot');
  const { socket: second, who: secondWho } = await connect('friend');
  await send(second, 'room.join', { code });
  const { socket: third } = await connect('third');
  await send(third, 'room.join', { code });
  const { socket: fourth } = await connect('fourth');
  await send(fourth, 'room.join', { code });
  const build = 'd'.repeat(64);
  const register = { id: 'example', name: 'Example', version: '1.0.0', gameVersion: DEFAULT_VERSION, build };
  await send(host, 'room.aiRegister', register);
  await send(host, 'room.aiRegister', { ...register, id: 'other', name: 'Other', build: 'e'.repeat(64) });
  await host.waitFor('room.state', m => m.ai?.packages.length === 2 && m.spectators?.length === 4);
  await send(host, 'room.aiAssign', { seat: 0, playerId: who.playerId, build });
  await send(host, 'room.setBotForecast', { on: false });
  await send(host, 'room.start');
  const liveMatch = server.lobby.rooms.get(code).match;
  const briefing = await second.waitFor('m.public', m => m.phase === PHASE.INFO_CHECK);
  assert.equal(Object.hasOwn(briefing, 'hiddenBossId'), false);
  assert.equal((await host.request({ t: 'g.spectatorReady', round: 1, on: true })).t, 'error');
  const placement = { mode: 'heuristic', selected: 0, candidateCount: 1, units: [[1, 'chess_example']],
    candidates: [{ index: 0, positions: [[1, 9, 6, 'RIGHT']], picks: [[1, 'safety', 1, 2]], result: null }] };
  let rejectedMove = false;
  let triedExtraMoveField = false;
  const data = getVersionData(DEFAULT_VERSION);
  const alternate = Object.entries(data.chess).flatMap(([id, unit]) => {
    if (unit.isGolden || unit.visible === false || unit.isHidden || unit.isDiy || (unit.baseId && unit.baseId !== id)) return [];
    const options = loadoutOptions(unit, data.chess[unit.goldenId]);
    const skill = options.skills.find(index => index !== options.defaultSkill);
    return skill === undefined ? [] : [{ id, skill }];
  })[0];
  assert.ok(alternate);
  let skillAttempts = 0;
  let resumedRequest;
  let triedLateSkill = false;
  let prepActed = false;
  let refreshes = 0;
  const refreshedShops = [];
  let bought = false;
  let balanceAfterBuy;
  const deadline = Date.now() + 24000;
  while (Date.now() < deadline) {
    const msg = await host.waitFor(null, m => m.t === 'm.aiDecision' || m.t === 'm.public' && m.roundReady, 24000);
    if (msg.roundReady) break;
    const { observation, seat } = msg;
    assert.equal(Object.hasOwn(observation.public, 'seed'), false);
    assert.equal(Object.hasOwn(observation.public, 'hiddenBossId'), false);
    assert.equal(observation.context.forecastEnabled, false);
    let action = null;
    if (observation.context.kind === 'loadout') {
      assert.equal(observation.public.phase, PHASE.INFO_CHECK);
      assert.deepEqual(observation.context.actions, ['g.aiLoadout']);
      assert.equal((await host.request({ t: 'g.aiLoadout', entries: {} })).t, 'error');
      assert.equal((await host.request({ t: 'g.aiAction', seat, id: observation.id, action: null, extra: true })).t, 'error');
      if (skillAttempts === 1) assert.ok(observation.feedback?.error);
      action = { t: 'g.aiLoadout', entries: { [alternate.id]: { skill: skillAttempts++ === 0 ? 9 : alternate.skill } } };
    }
    if (observation.context.kind === 'prep') {
      assert.equal(observation.own.loadout?.[alternate.id]?.skill, alternate.skill);
      if (!resumedRequest) {
        // Replace a live socket without a disconnect event. Only this operation,
        // not state.resync on the existing connection, may rotate a pending ID.
        resumedRequest = observation;
        host = await TestClient.connect('ws://127.0.0.1:' + server.port + '/ws');
        t.after(() => host.close());
        assert.equal((await host.hello('host', who.token)).resumed, true);
        continue;
      }
      if (!triedLateSkill) {
        assert.notEqual(observation.id, resumedRequest.id);
        assert.equal(observation.context.window, resumedRequest.context.window);
        assert.equal(observation.context.remaining, resumedRequest.context.remaining);
        assert.ok(observation.context.budgetMs <= resumedRequest.context.budgetMs);
        const expired = await host.request({ t: 'g.aiAction', seat, id: resumedRequest.id, action: null });
        assert.equal(expired.code, 'BAD_TARGET');
        await send(host, 'state.resync');
        triedLateSkill = true;
        await send(host, 'g.aiAction', { seat, id: observation.id, action: { t: 'g.aiLoadout', entries: {} } });
        continue;
      }
      if (!prepActed) {
        if (refreshes > refreshedShops.length) refreshedShops.push(observation.own);
        assert.equal((await second.request({ t: 'g.aiAction', seat, id: observation.id, action: { t: 'g.ready', ready: true } })).t, 'error');
        if (!triedExtraMoveField) {
          triedExtraMoveField = true;
          await send(host, 'g.aiAction', { seat, id: observation.id, action: { t: 'g.move', uid: 1, to: { area: 'hand', idx: 0, extra: true } } });
          continue;
        }
        if (!rejectedMove) {
          assert.equal(observation.feedback?.error, 'BAD_MSG');
          rejectedMove = true;
          action = { t: 'g.move', uid: 2 ** 31, to: { area: 'hand', idx: 0 } };
        } else if (refreshes < 2 && observation.own.funds >= observation.own.shop.refreshPrice) {
          action = { t: 'g.refresh' };
          refreshes += 1;
        } else if (!bought) {
          const slot = observation.own.shop.slots.findIndex(s => s?.kind === 'chess' && !s.sold && s.price <= observation.own.funds);
          assert.notEqual(slot, -1, 'the opening shop has an affordable operator after two refreshes');
          action = { t: 'g.buy', slot };
          bought = true;
        } else {
          balanceAfterBuy = observation.own.funds;
          action = { t: 'g.ready', ready: true };
          prepActed = true;
        }
      }
    }
    if (action?.t === 'g.ready') {
      const invalid = await host.request({ t: 'g.aiAction', seat, id: observation.id, action, placement: { ...placement, funds: 100 } });
      assert.equal(invalid.t, 'error');
    }
    await send(host, 'g.aiAction', { seat, id: observation.id, action, ...(action?.t === 'g.ready' && { placement }) });
    assert.equal((await host.request({ t: 'g.aiAction', seat, id: observation.id, action })).t, 'error');
  }
  assert.equal(prepActed, true);
  assert.equal(skillAttempts, 2);
  assert.equal(refreshes, 2);
  const wait = await second.waitFor('m.public', m => m.roundReady && m.phase === PHASE.PREP, 10000);
  assert.deepEqual(wait.roundReady.controllers, [who.playerId, secondWho.playerId]);
  assert.equal((await third.request({ t: 'g.spectatorReady', round: 1, on: true })).t, 'error');
  await send(host, 'g.spectatorReady', { round: 1, on: true });
  await second.waitFor('m.public', m => m.roundReady?.ready?.includes(who.playerId));
  await send(third, 'g.botOpsExport');
  const { log } = await third.waitFor('m.botOpsExport');
  assert.equal(log.partial, true);
  assert.equal(log.seats[0].clientStrategy.name, 'Example');
  assert.deepEqual(log.rounds[0].events.find(e => e.kind === 'g.aiLoadout')?.action.entries,
    { [alternate.id]: { skill: alternate.skill } });
  assert.ok(log.rounds.flatMap(r => r.events).some(e => e.kind === 'enemyPreview' && e.enemies.some(enemy => enemy.count > 0)));
  const review = log.rounds[0].events.find(e => e.kind === 'placementDecision');
  assert.deepEqual(review.diagnostic, placement);
  assert.equal(review.forecastEnabled, false);
  assert.ok(review.stageId && review.field === 'normal');
  assert.ok(log.rounds[0].events.some(e => e.kind === 'rejectedMove' && e.action.uid === 2 ** 31 && e.error));
  assert.ok(wait.botOps.events.every(e => e.kind !== 'placementDecision' && e.kind !== 'rejectedMove'));
  const shopEvents = log.rounds.flatMap(r => r.events).filter(e => e.actor === 'client-ai' && e.kind === 'refresh');
  assert.equal(shopEvents.length, 2);
  for (const [i, event] of shopEvents.entries()) {
    assert.equal(event.funds, refreshedShops[i].funds);
    assert.deepEqual(event.slots.map(s => s?.price ?? null), refreshedShops[i].shop.slots.map(s => s?.price ?? null));
  }
  assert.ok(shopEvents[0].n < shopEvents[1].n);
  const buy = log.rounds.flatMap(r => r.events).find(e => e.actor === 'client-ai' && e.kind === 'buy');
  assert.equal(buy?.funds, balanceAfterBuy);
  assert.equal(buy?.item, false);
  assert.ok(log.rounds.flatMap(r => r.events).some(e => e.actor === 'client-ai' && e.action.t === 'g.ready'));
  await send(third, 'room.leave');
  await send(second, 'g.spectatorReady', { round: 1, on: true });
  await host.waitFor('m.public', m => m.phase === PHASE.COMBAT, 6000);
  const battle = await host.waitFor('b.start');
  assert.match(battle.battleId, /^[0-9a-f]{24}\./);
  assert.equal(battle.spec.seed, liveMatch.battleSeed('n:1:0'));
  assert.notEqual(battle.spec.seed, deriveSeed(liveMatch.seed, 'n:1:0'));
  await send(second, 'g.botOpsExport');
  const partial = (await second.waitFor('m.botOpsExport')).log;
  assert.equal(partial.replay, undefined, 'battle seeds are exported only at settlement');
  server.lobby.rooms.get(code).match.finish({ victory: false, reason: 'test' });
  const result = await second.waitFor('m.result');
  assert.equal(Object.hasOwn(result, 'seed'), false);
  assert.equal(Object.hasOwn(result, 'hiddenBossId'), false);
  const playback = result.botOpsExport.replay;
  assert.equal(playback.schema, 1);
  assert.equal(playback.battles.length, 4);
  for (const spec of playback.battles) {
    assert.equal(spec.round, 1);
    assert.ok(spec.stageId && spec.routes.length && spec.spawns.length);
    assert.ok(spec.players.every(p => !('funds' in (p.contentInfo ?? {}))));
  }
});


test('a human-only match can export its own accepted actions during play and at settlement', { timeout: 15000 }, async t => {
  const app = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  t.after(() => app.close());
  const socket = await TestClient.connect('ws://127.0.0.1:' + app.port + '/ws');
  t.after(() => socket.close());
  const { playerId } = await socket.hello('Solo');
  assert.equal((await socket.request({ t: 'room.create', mode: 'solo', difficulty: 'NORMAL' })).t, 'ok');
  const roomState = await socket.waitFor('room.state');
  assert.equal((await socket.request({ t: 'room.start' })).t, 'ok');
  const briefing = await socket.waitFor('m.public', m => m.phase === PHASE.INFO_CHECK);
  assert.equal((await socket.request({ t: 'g.infoReady', setupRevision: briefing.setupRevision ?? 0 })).t, 'ok');
  assert.equal((await socket.request({ t: 'g.botOpsExport' })).t, 'ok');
  const { log } = await socket.waitFor('m.botOpsExport');
  const action = log.rounds.flatMap(r => r.events).find(e => e.action?.t === 'g.infoReady');
  assert.equal(action?.actor, 'human');
  assert.equal(action?.playerId, playerId);
  assert.equal(log.partial, true);
  assert.equal(briefing.botOps.events.some(e => e.actor === 'human'), false);
  app.lobby.rooms.get(roomState.code).match.finish({ victory: false, reason: 'test' });
  const finish = await socket.waitFor('m.result');
  assert.equal(finish.botOpsExport.partial, undefined);
  assert.equal(finish.botOpsExport.version, DEFAULT_VERSION);
  assert.match(finish.botOpsExport.serverVersion, /^\d+\.\d+\.\d+/);
  assert.ok(finish.botOpsExport.startedAt <= action.at);
  assert.ok(action.at <= finish.botOpsExport.endedAt);
  assert.ok(finish.botOpsExport.endedAt <= finish.botOpsExport.snapshotAt);
  assert.ok(finish.botOpsExport.rounds.some(r => r.events.some(e => e.n === action.n)));
});


test('delegated prep shares the scaled room deadline even without a human on the board', () => {
  for (const [humans, scale, delegated] of [[0, 100, true], [2, 1000, true], [0, 100, false], [0, 1, true]]) {
    const h = makeMatch({ bots: 4 - humans, humans, spectators: ['viewer'], fake: true, seed: 42 });
    const { m, sched } = h;
    try {
      h.start();
      assert.ok(h.drive(() => m.phase === PHASE.ROUND_START));
      m.playerDecisionTimeScale = scale;
      const bot = m.order.find(p => p.isBot);
      if (delegated) {
        m.browserBots = new BrowserBotDriver(m, [{ seat: bot.seat, playerId: 'viewer', bundle: { id: 'test' } }]);
      }
      h.toPrep();
      assert.equal(m.deadline - sched.now(), m.gd.prepTime(1) * 1000 * (delegated ? scale : 1));
      if (!humans) assert.equal(m.decisionSeconds(20), 20, 'separate plugin offers retain their base time');
      if (!delegated) continue;
      assert.ok(h.run(() => h.lastTo('viewer', 'm.aiDecision')));
      const { observation } = h.lastTo('viewer', 'm.aiDecision');
      assert.equal(observation.context.budgetMs, m.deadline - sched.now());
      assert.equal(observation.context.untimed, undefined);
      if (scale > 1) {
        sched.advance(125000);
        assert.ok(m.browserBots.windows.has(bot.seat));
        const reply = m.handle('viewer', { t: 'g.aiAction', id: observation.id, seat: bot.seat, action: { t: 'g.freeze' } });
        assert.equal(reply.ok, true);
        assert.equal(h.lastTo('viewer', 'm.aiDecision').observation.context.budgetMs, m.deadline - sched.now());
      }
      assert.deepEqual(h.logs.error, []);
    } finally { m.dispose(); }
  }
});

test('untimed prep has a JSON-safe budget and no timer, and releasing a seat cancels its request', () => {
  const h = makeMatch({ humans: 1, bots: 1, spectators: ['viewer'], fake: true, seed: 42 });
  const { m, sched } = h;
  try {
    h.start();
    assert.ok(h.drive(() => m.phase === PHASE.ROUND_START));
    const bot = m.order.find(p => p.isBot);
    m.browserBots = new BrowserBotDriver(m, [{ seat: bot.seat, playerId: 'viewer', bundle: { id: 'test' } }]);
    h.toPrep();
    assert.equal(m.deadline, 0);
    assert.ok(h.run(() => h.lastTo('viewer', 'm.aiDecision')));
    const { observation } = h.lastTo('viewer', 'm.aiDecision');
    assert.equal(observation.context.untimed, true);
    assert.equal(observation.context.budgetMs, 0x7fffffff);
    assert.equal(m.browserBots.windows.get(bot.seat).timer, undefined);
    sched.advance(600000);
    assert.equal(h.lastTo('viewer', 'm.aiDecisionEnd'), null);
    assert.equal(m.acceptAiHandover(bot.playerId, 'new player').ok, true);
    assert.equal(h.lastTo('viewer', 'm.aiDecisionEnd').reason, 'handover');
    assert.equal(m.browserBots.bySeat.has(bot.seat), false);
    assert.equal(m.browserBots.windows.size, 0);
    assert.equal(m.browserBots.receive('viewer', { seat: bot.seat, id: observation.id, action: null }).error, 'BAD_TARGET');
    assert.deepEqual(h.logs.error, []);
  } finally { m.dispose(); }
});

test('a fresh player socket recovers an untimed AI turn, resync leaves it alone, disconnect falls back', () => {
  const h = makeMatch({ humans: 1, bots: 1, fake: true, seed: 42 });
  const { m, sched } = h;
  try {
    h.start();
    assert.ok(h.drive(() => m.phase === PHASE.ROUND_START));
    const bot = m.order.find(p => p.isBot);
    const { playerId } = m.order.find(p => !p.isBot);
    m.browserBots = new BrowserBotDriver(m, [{ seat: bot.seat, playerId, bundle: { id: 'test' } }]);
    h.toPrep();
    assert.ok(h.run(() => h.lastTo(playerId, 'm.aiDecision')));
    const latest = () => h.lastTo(playerId, 'm.aiDecision').observation;
    const submit = id => m.browserBots.receive(playerId, { seat: bot.seat, id, action: { t: 'g.ready', ready: false } });
    assert.ok(submit(latest().id).ok);
    const pending = latest();
    assert.equal(pending.feedback.error, 'BAD_MSG');
    m.onReconnect(playerId);
    assert.equal(latest().id, pending.id);
    sched.advance(600000);
    m.onReconnect(playerId, true);
    assert.notEqual(latest().id, pending.id);
    assert.deepEqual(latest().context, pending.context);
    assert.deepEqual(latest().feedback, pending.feedback);
    assert.equal(submit(pending.id).error, 'BAD_TARGET');
    m.onDisconnect(playerId);
    assert.equal(m.browserBots.windows.size, 0);
    assert.equal(h.lastTo(playerId, 'm.aiDecisionEnd').reason, 'disconnect');
    assert.ok(h.run(() => bot.ready));
    assert.deepEqual(h.logs.error, []);
  } finally { m.dispose(); }
});

test('AI decisions continue immediately without an operation interval', () => {
  const sched = new VirtualScheduler();
  const card = { effectId: 'bounty_test', enemyKey: 'enemy_test', coin: 5, count: 1, payout: 'kill' };
  const bot = { isBot: true, alive: true, seat: 0, gd: {}, bounties: [{ id: 'selected', roundsLeft: 2, card }],
    privateView: () => ({}), deployMap: () => new Map() };
  const teammate = { ...bot, seat: 1 };
  const handled = [];
  const frames = [];
  const fallbacks = [];
  const match = {
    opts: {}, gd: { config: {} }, sched, round: 1, deadline: sched.now() + 130000,
    publicView: () => ({}), deployFieldOf: () => 'normal', alivePlayers: () => [bot],
    later: (ms, fn) => sched.setTimeout(fn, ms), cancel: h => sched.clearTimeout(h),
    sendTo: (_playerId, frame) => frames.push(frame),
    journal: { interval: 0, placement() {}, record: (_bot, record) => fallbacks.push(record.reason) },
    _handleSeatIntent: (_bot, action) => { handled.push(action.t); return { ok: true }; },
  };
  const operator = 'operator';
  const driver = new BrowserBotDriver(match, [0, 1].map(seat => ({ seat, playerId: operator, bundle: { id: 'test', build: 'a'.repeat(64) } })));
  driver.observe(bot, 'onBattleResult', { result: { killed: 4 } });
  driver.observe(teammate, 'onBattleResult', { result: { killed: 99 } });
  match.round = 2;
  driver.observe(bot, 'onBattleResult', { result: { killed: 7 } });
  driver.observe(bot, 'onBattleResult', { result: { killed: 8, leaked: [{ enemyKey: 'known', hiddenData: true }] } });
  assert.equal(driver.start(bot, { kind: 'prep', valid: () => true,
    complete: () => handled.at(-1) === 'g.ready', fallback: () => {} }), true);

  const first = frames.at(-1);
  assert.equal(first.t, 'm.aiDecision');
  assert.equal(first.observation.context.operationIntervalMs, 0);
  assert.equal(first.observation.context.budgetMs, 130000);
  sched.advance(98000);
  assert.equal(frames.length, 1, 'a slow boss forecast may take more than a minute');
  assert.equal(first.observation.own.activeBounties[0].card.coin, 5);
  assert.equal(first.observation.battle.killed, 8);
  assert.deepEqual(first.observation.battle.leaked, [{ enemyKey: 'known' }]);
  assert.equal(Object.hasOwn(first.observation, 'battleHistory'), false);
  assert.deepEqual(driver.receive(operator, { seat: 0, id: first.observation.id, action: { t: 'g.freeze' } }), { ok: true });
  assert.equal(frames.length, 2, 'the next request is sent synchronously');
  assert.equal(frames.at(-1).observation.context.remaining, 63);
  assert.equal(frames.at(-1).observation.context.budgetMs, 32000, 'the next action shares the same deadline');

  const second = frames.at(-1);
  assert.deepEqual(driver.receive(operator, { seat: 0, id: second.observation.id, action: { t: 'g.ready', ready: true } }), { ok: true });
  assert.deepEqual(handled, ['g.freeze', 'g.ready']);
  assert.deepEqual(fallbacks, []);
  assert.equal(frames.at(-1).t, 'm.aiDecisionEnd');

  for (const [kind, available, budget] of [['prep', 7800, 7800], ['briefing', 150000, 5000], ['briefing', 1700, 1700]]) {
    match.deadline = sched.now() + available;
    assert.ok(driver.start(bot, { kind, valid: () => true, complete: () => false, fallback: () => {} }));
    assert.equal(frames.at(-1).observation.context.budgetMs, budget);
    sched.advance(budget - 1);
    assert.equal(frames.at(-1).t, 'm.aiDecision');
    sched.advance(1);
    assert.equal(frames.at(-1).reason, 'timeout');
    assert.equal(driver.windows.size, 0);
  }
  assert.deepEqual(fallbacks, ['timeout', 'timeout', 'timeout']);
});

test('untimed client responses retry the original one-shot ID only while its request is active', async t => {
  const timers = new Map(), handlers = new Map(), attempts = [];
  let broken;
  const errors = [];
  let key = 0;
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => { timers.set(++key, { fn, ms }); return key; });
  t.mock.method(globalThis, 'clearTimeout', id => { timers.delete(id); });
  const net = {
    on: (type, fn) => handlers.set(type, fn),
    async request(type, message) {
      assert.equal(type, 'g.aiAction');
      attempts.push(message);
      const code = errors.shift();
      if (code) throw Object.assign(new Error(code), { code });
    },
  };
  const workers = [];
  const Worker = globalThis.Worker;
  globalThis.Worker = class {
    constructor() {
      if (broken === 'constructor') throw new Error('worker failed');
      workers.push(this);
    }
    postMessage(frame) {
      if (broken === (frame.sources ? 'setup' : 'decide')) throw new Error('message failed');
      if (frame.sources) queueMicrotask(() => this.onmessage({ data: { ready: true } }));
      else this.frame = frame;
    }
    terminate() { this.stopped = true; }
  };
  t.after(() => {
    if (Worker === undefined) delete globalThis.Worker;
    else globalThis.Worker = Worker;
  });
  const file = (name, contents) => ({ webkitRelativePath: 'test/' + name, size: contents.length, text: async () => contents });
  const { build } = await readBrowserBot([
    file('bot.json', JSON.stringify({ id: 'reply-test', name: 'Reply test', version: '1.0.0', gameVersions: [DEFAULT_VERSION] })),
    file('bot.js', 'export default () => null;'),
  ], DEFAULT_VERSION);
  let onStore;
  attachBrowserBots(net, { subscribe: fn => { onStore = fn; } });
  const receive = async (id, window = 'w') => {
    handlers.get('m.aiDecision')({ seat: 1, window, build, observation: { id, context: { match: 'a', untimed: true } } });
    await Promise.resolve();
    const worker = workers.at(-1);
    worker.onmessage({ data: { id, action: { t: 'g.ready', ready: true } } });
    await Promise.resolve();
  };
  errors.push('RATE');
  await receive('a');
  assert.equal(timers.size, 1);
  const [id, timer] = [...timers][0];
  timers.delete(id);
  assert.ok(timer.ms > 0);
  timer.fn();
  await Promise.resolve();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.equal(timers.size, 0);
  errors.push('TIMEOUT');
  await receive('b');
  assert.equal(timers.size, 1);
  const stale = [...timers.values()][0].fn;
  await receive('c');
  stale();
  assert.deepEqual(attempts.map(x => x.id), ['a', 'a', 'b', 'c']);
  errors.push('RATE');
  await receive('d', 'next');
  handlers.get('m.aiDecisionEnd')({ seat: 1, window: 'w' });
  assert.equal(timers.size, 1);
  handlers.get('m.aiDecisionEnd')({ seat: 1, window: 'next' });
  assert.equal(timers.size, 0);
  errors.push('BAD_MSG');
  await receive('e', 'last');
  assert.deepEqual(attempts.at(-1), { seat: 1, id: 'e', action: null, failure: 'invalid-action' });
  errors.push('RATE');
  await receive('f', 'next2');
  handlers.get('m.result')();
  assert.equal(timers.size, 0);

  for (const [label, close] of [
    ['leave', () => onStore({ room: null }, { room: { inMatch: true, code: 'ABCD' } })],
    ['match-end', () => onStore({ room: { inMatch: false, code: 'ABCD' } }, { room: { inMatch: true, code: 'ABCD' } })],
    ['same-room takeover', () => {
      const room = { code: 'ABCD', inMatch: true };
      onStore({ room, me: { playerId: 'ai_1' } }, { room, me: { playerId: 'spectator' } });
    }],
    ['drop', () => handlers.get('status')({ status: 'reconnecting' })],
    ['replaced', () => handlers.get('status')({ status: 'closed' })],
  ]) {
    errors.push('RATE');
    await receive(label);
    const worker = workers.at(-1), count = attempts.length;
    assert.equal(timers.size, 1);
    close();
    assert.ok(worker.stopped, label);
    assert.equal(timers.size, 0, label);
    worker.onerror();
    assert.equal(attempts.length, count, label);
  }
  // A plugin can exhaust all the cards while the Worker is still choosing.
  const ask = (window, id) => handlers.get('m.aiDecision')({ seat: 1, window, build,
    observation: { id, context: { match: 'a', untimed: true } } });
  ask('card', 'card-1');
  await Promise.resolve();
  const late = workers.at(-1);
  handlers.get('m.aiDecisionEnd')({ seat: 1, window: 'card', reason: 'superseded' });
  assert.ok(late.stopped);
  ask('prep', 'prep-1');
  await Promise.resolve();
  const beforeError = attempts.length;
  late.onmessage({ data: { error: true, message: 'old card failed' } });
  assert.equal(attempts.length, beforeError);
  assert.equal(workers.at(-1).frame.observation.id, 'prep-1');
  handlers.get('m.result')();

  // A new socket can receive a live turn before the hosted match processes
  // resync. The reissued decision has a new ID but has not consumed an action.
  const resume = (id, remaining) => handlers.get('m.aiDecision')({ seat: 1, window: 'resume', build,
    observation: { id, context: { match: 'a', untimed: true, remaining } } });
  resume('before-resume', 45);
  await Promise.resolve();
  const prior = workers.at(-1);
  const sentBeforeResume = attempts.length;
  resume('reissued', 45);
  await Promise.resolve();
  const fresh = workers.at(-1);
  assert.ok(prior.stopped);
  assert.notEqual(prior, fresh);
  prior.onmessage({ data: { error: true, message: 'stale decision' } });
  prior.onerror();
  assert.equal(attempts.length, sentBeforeResume);
  assert.equal(fresh.frame.observation.id, 'reissued');
  fresh.onmessage({ data: { id: 'reissued', action: { t: 'g.refresh' } } });
  await Promise.resolve();
  assert.equal(attempts.at(-1).id, 'reissued');
  resume('heard', 44);
  await Promise.resolve();
  assert.equal(workers.at(-1), fresh, 'a normal acknowledgement keeps strategy memory');
  assert.equal(fresh.frame.observation.id, 'heard');
  handlers.get('m.result')();

  for (broken of ['constructor', 'setup', 'decide']) {
    handlers.get('m.aiDecision')({ seat: 1, window: broken, build,
      observation: { id: broken, context: { match: 'a', untimed: true } } });
    await Promise.resolve();
    assert.deepEqual(attempts.at(-1), { seat: 1, id: broken, action: null, failure: 'worker-error' });
    assert.equal(timers.size, 0);
  }
});

test('the browser restores only its locally received battle history after a worker restart', async t => {
  const workers = [];
  const handlers = new Map();
  const net = { on: (name, fn) => handlers.set(name, fn), request: async () => ({ ok: true }) };
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', (_fn, ms) => { timers.push(ms); return 1; });
  const Worker = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { workers.push(this); }
    postMessage(msg) {
      if (msg.sources) queueMicrotask(() => this.onmessage({ data: { ready: true } }));
      else this.observation = msg.observation;
    }
    terminate() {}
  };
  t.after(() => {
    if (Worker === undefined) delete globalThis.Worker;
    else globalThis.Worker = Worker;
  });
  const file = (name, contents) => ({ webkitRelativePath: 'test/' + name, size: contents.length, text: async () => contents });
  const { build } = await readBrowserBot([
    file('bot.json', JSON.stringify({ id: 'history-test', name: 'History test', version: '1.0.0', gameVersions: [DEFAULT_VERSION] })),
    file('bot.js', 'export default () => null;'),
  ], DEFAULT_VERSION);
  attachBrowserBots(net);
  const send = async (seat, match, window, round, killed, budgetMs = 1000) => {
    handlers.get('m.aiDecision')({ seat, build, window, observation: { id: window, context: { match, budgetMs },
      battle: { round, killed }, battleHistory: [{ round: 0, killed: 99 }] } });
    await Promise.resolve();
    return workers.at(-1).observation.battleHistory;
  };
  assert.deepEqual(await send(0, 'a', 'w1', 1, 4), [{ round: 1, killed: 4 }]);
  handlers.get('m.aiDecisionEnd')({ seat: 0, window: 'w1', reason: 'timeout' });
  assert.deepEqual(await send(1, 'a', 'w2', 2, 20), [{ round: 2, killed: 20 }]);
  assert.deepEqual(await send(0, 'a', 'w3', 3, 8), [{ round: 1, killed: 4 }, { round: 3, killed: 8 }]);
  assert.deepEqual(await send(0, 'b', 'w4', 1, 2), [{ round: 1, killed: 2 }]);
  await send(0, 'b', 'w5', 4, 3, 100000);
  assert.equal(timers.at(-1), 100000, 'worker follows the remaining prep budget');
  const armed = timers.length;
  handlers.get('m.aiDecision')({ seat: 0, build, window: 'w6',
    observation: { id: 'w6', context: { match: 'b', kind: 'prep', untimed: true, budgetMs: 0x7fffffff } } });
  assert.equal(timers.length, armed, 'untimed prep does not arm a worker timer');
  handlers.get('m.result')();
});
