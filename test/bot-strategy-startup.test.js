import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAiBotCatalog } from '../server/match/aiBotCatalog.js';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server/index.js';
import { Match } from '../server/match/Match.js';
import { LEGACY_BOT } from '../server/match/botStrategyContract.js';
import { TestClient } from './helpers/wsClient.js';

test('invalid SP_BOT_STRATEGY rejects startup before data loading or listening', async () => {
  const previous = process.env.SP_BOT_STRATEGY;
  try {
    process.env.SP_BOT_STRATEGY = 'legcay';
    // A nonexistent data directory would fail first if validation were deferred until after loading.
    await assert.rejects(startServer({ port: 0, quiet: true, dataDir: 'missing-bot-strategy-test-data' }), (error) => {
      assert.match(error.message, /Invalid SP_BOT_STRATEGY/);
      assert.match(error.message, /Unknown bot strategy: legcay; available: legacy/);
      assert.match(error.message, /Unset SP_BOT_STRATEGY/);
      return true;
    });
  } finally {
    if (previous == null) delete process.env.SP_BOT_STRATEGY; else process.env.SP_BOT_STRATEGY = previous;
  }
});

test('unset, empty and explicit legacy selections start a real room with a working AI teammate', async (t) => {
  const previous = process.env.SP_BOT_STRATEGY;
  try {
    for (const selection of [undefined, '', 'legacy']) {
      await t.test(`SP_BOT_STRATEGY=${String(selection)}`, async () => {
        if (selection == null) delete process.env.SP_BOT_STRATEGY; else process.env.SP_BOT_STRATEGY = selection;
        let match, client;
        class OpeningMatch extends Match {
          constructor(opts) { super({ ...opts, timerScale: 0.01, botRehearsal: 0, botSliceMs: 0.001 }); match = this; }
        }
        const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true, assetIndex: false, studio: false,
          MatchClass: OpeningMatch, seedFn: () => 69 });
        try {
          const res = await fetch(`${srv.url}/healthz`);
          assert.equal(res.status, 200);
          client = await TestClient.connect(`ws://127.0.0.1:${srv.port}/ws`);
          const welcome = await client.hello('BotTest');
          const request = async (msg) => assert.equal((await client.request(msg)).t, 'ok', msg.t);
          await request({ t: 'room.create', mode: 'coop', difficulty: 'NORMAL' });
          await request({ t: 'room.addBot' });
          await request({ t: 'room.start' });
          await client.waitFor('m.public', (p) => p.phase === 'INFO_CHECK');
          assert.equal(match.bot, LEGACY_BOT);
          await request({ t: 'g.infoReady' });
          const draft = await client.waitFor('m.public', (p) => p.phase === 'BAND_DRAFT' && p.draft.turn === welcome.playerId, 10000);
          const taken = new Set(Object.values(draft.draft.picks));
          await request({ t: 'g.band', bandId: match.gd.bandIds().find((id) => !taken.has(id)) });
          await client.waitFor('m.public', (p) => p.phase === 'PREP' && p.round === 1 && p.players.some((ps) => ps.isBot && ps.ready), 10000);
          const ai = match.order.find((ps) => ps.isBot);
          assert.ok(ai.bandId && ai.ready && ai.board.size > 0, 'the real bot drafted, bought and deployed');
          assert.equal(match.errorCount, 0);
        } finally { await client?.terminate(); await srv.close(); }
      });
    }
  } finally {
    if (previous == null) delete process.env.SP_BOT_STRATEGY; else process.env.SP_BOT_STRATEGY = previous;
  }
});

test('the process entry exits with a clear configuration error for an invalid strategy', () => {
  const result = spawnSync(process.execPath, ['server/index.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, SP_BOT_STRATEGY: 'legcay', PORT: '0' },
    encoding: 'utf8', timeout: 15000, windowsHide: true,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\[boot\] failed to start/);
  assert.match(result.stderr, /Invalid SP_BOT_STRATEGY.*legcay.*available: legacy/);
  assert.match(result.stderr, /Unset SP_BOT_STRATEGY/);
  assert.doesNotMatch(result.stdout, /Local:/);
});

test('external selection requires operator transport configuration before listening', async () => {
  const previous = { strategy: process.env.SP_BOT_STRATEGY, transport: process.env.SP_EXTERNAL_AI_TRANSPORT };
  try {
    process.env.SP_BOT_STRATEGY = 'external';
    delete process.env.SP_EXTERNAL_AI_TRANSPORT;
    await assert.rejects(startServer({ port: 0, host: '127.0.0.1', quiet: true, dataDir: 'missing-external-test-data' }), /SP_EXTERNAL_AI_TRANSPORT/);
  } finally {
    if (previous.strategy == null) delete process.env.SP_BOT_STRATEGY; else process.env.SP_BOT_STRATEGY = previous.strategy;
    if (previous.transport == null) delete process.env.SP_EXTERNAL_AI_TRANSPORT; else process.env.SP_EXTERNAL_AI_TRANSPORT = previous.transport;
  }
});

test('invalid SP_BOT_STRATEGY_SEATS rejects startup before data loading or listening', async (t) => {
  const previous = process.env.SP_BOT_STRATEGY_SEATS;
  t.after(() => { if (previous == null) delete process.env.SP_BOT_STRATEGY_SEATS; else process.env.SP_BOT_STRATEGY_SEATS = previous; });
  for (const [value, reason] of [['1:legcay', /seat 1: Unknown bot strategy: legcay; available: legacy/],
    ['4:legacy', /seat must be 0\.\.3, got "4"/], ['1:legacy,1:ioleta', /seat 1 is listed twice/]]) {
    process.env.SP_BOT_STRATEGY_SEATS = value;
    await assert.rejects(startServer({ port: 0, quiet: true, dataDir: 'missing-bot-strategy-test-data' }), (error) => {
      assert.match(error.message, /Invalid SP_BOT_STRATEGY_SEATS/);
      assert.match(error.message, reason);
      assert.match(error.message, /Unset SP_BOT_STRATEGY_SEATS to use SP_BOT_STRATEGY for every seat/);
      return true;
    });
  }
});

test('an external seat requires operator transport configuration before listening', async (t) => {
  const previous = { seats: process.env.SP_BOT_STRATEGY_SEATS, transport: process.env.SP_EXTERNAL_AI_TRANSPORT };
  t.after(() => {
    if (previous.seats == null) delete process.env.SP_BOT_STRATEGY_SEATS; else process.env.SP_BOT_STRATEGY_SEATS = previous.seats;
    if (previous.transport == null) delete process.env.SP_EXTERNAL_AI_TRANSPORT; else process.env.SP_EXTERNAL_AI_TRANSPORT = previous.transport;
  });
  process.env.SP_BOT_STRATEGY_SEATS = '2:external';
  delete process.env.SP_EXTERNAL_AI_TRANSPORT;
  await assert.rejects(startServer({ port: 0, host: '127.0.0.1', quiet: true, dataDir: 'missing-external-test-data' }),
    /Invalid SP_BOT_STRATEGY_SEATS: External AI: configure SP_EXTERNAL_AI_TRANSPORT/);
});



test('AI bot folders snapshot files and skip an invalid version without disabling the catalog', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'stronghold-aibots-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const version = join(folder, 'demo', '1.0.0');
  await mkdir(join(version, 'lib'), { recursive: true });
  await mkdir(join(folder, 'demo', '2.0.0'), { recursive: true });
  await writeFile(join(version, 'bot.js'), "import { action } from './lib/action.js'; export default () => action;");
  await writeFile(join(version, 'lib', 'action.js'), 'export const action = null;');
  const warnings = [];
  const catalog = await loadAiBotCatalog(folder, { warn: x => warnings.push(x) });
  assert.deepEqual([...catalog.keys()], ['plugin.demo.1.0.0']);
  const original = catalog.get('plugin.demo.1.0.0');
  assert.equal(original.sources['lib/action.js'], 'export const action = null;');
  assert.match(warnings[0], /demo\/2.0.0.*missing bot.js/);
  await writeFile(join(version, 'lib', 'action.js'), 'export const action = {};');
  const updated = await loadAiBotCatalog(folder, { warn() {} });
  assert.notEqual(original.identity.build, updated.get(original.identity.id).identity.build);
});

test('a version-host room runs copied strategy folders and blocks unsafe or unbounded bots', { timeout: 35000 }, async (t) => {
  const gameVersion = 'act3autochess@V3_1';
  const folder = await mkdtemp(join(tmpdir(), 'stronghold-aibots-'));
  let srv, client;
  t.after(async () => {
    await client?.terminate();
    await srv?.close();
    await rm(folder, { recursive: true, force: true });
  });
  const first = join(folder, 'demo', '1.0.0');
  await mkdir(join(first, 'lib'), { recursive: true });
  await writeFile(join(first, 'lib', 'select.js'), 'export const affordable = own => own.shop.slots.findIndex(s => s?.kind === "chess" && !s.sold && s.price <= own.funds);');
  await writeFile(join(first, 'bot.js'), [
    "import { affordable } from './lib/select.js';",
    'export default function decide({public: state, context, own, feedback}) {',
    '  if ([process, fetch, require, Date, Math.random, sp].some(x => x !== undefined)) throw Error("host globals");',
    '  if (own.seat !== 0 || context.forecastEnabled || state.botOps || state.seed || own.seed || state.hiddenBossId',
    '    || state.players.some(p => p.shop || p.hand)) throw Error("hidden observation");',
    '  if (context.kind === "band") return {t:"g.band",bandId:context.bands[0]};',
    '  if (context.kind !== "prep") return null;',
    '  if (!feedback) return {t:"room.start"};',
    '  if (feedback.error === "BAD_MSG" && affordable(own) >= 0) return {t:"g.buy",slot:affordable(own)};',
    '  return {t:"g.ready",ready:true};',
    '}',
  ].join('\n'));
  for (const [version, source] of [
    ['2.0.0', "import fs from 'node:fs'; export default () => fs;"],
    ['3.0.0', 'export default ({context}) => { if (context.kind === "prep") while (true) {} return null; };'],
  ]) {
    const dir = join(folder, 'demo', version);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'bot.js'), source);
  }
  srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true, studio: false, assetIndex: false, aiBotDir: folder,
    versions: { enabled: ['act2autochess', gameVersion] },
    matchHost: { transport: 'process', matchOptions: { timerScale: 0.05, botRehearsal: 0 } }, seedFn: () => 69 });
  await writeFile(join(first, 'bot.js'), 'throw Error("changed on disk after startup");');
  client = await TestClient.connect('ws://127.0.0.1:' + srv.port + '/ws');
  await client.hello('Host');
  const send = async msg => {
    const result = await client.request(msg);
    assert.equal(result.t, 'ok', JSON.stringify(result));
  };
  await send({ t: 'room.create', mode: 'coop', version: 'act2autochess' });
  await client.waitFor('room.state', state => !state.version && !state.aiBotStrategies);
  await send({ t: 'room.leave' });
  await send({ t: 'room.create', mode: 'coop', version: gameVersion });
  const room = await client.waitFor('room.state', state => state.version === gameVersion && state.aiBotStrategies?.length === 3);
  assert.deepEqual(room.aiBotStrategies.map(p => p.version), ['1.0.0', '2.0.0', '3.0.0']);
  assert.ok(room.aiBotStrategies.every(p => !Object.hasOwn(p, 'sources')));
  await send({ t: 'room.spectate', code: room.code });
  await send({ t: 'room.contentReady', cs: room.content.cs });
  for (let i = 0; i < 4; i++) await send({ t: 'room.addBot' });
  for (let i = 0; i < 3; i++) await send({ t: 'room.setBotStrategy', seat: i, strategy: 'plugin.demo.' + (i + 1) + '.0.0' });
  await send({ t: 'room.setBotForecast', on: false });
  await send({ t: 'room.start' });
  const state = await client.waitFor('m.public', state => state.phase === 'PREP'
    && state.round === 1 && state.players.every(p => p.ready), 26000);
  assert.deepEqual(state.players.slice(0, 3).map(player => player.aiBotStrategy.version), ['1.0.0', '2.0.0', '3.0.0']);
  assert.ok(state.botOps.events.some(row => row.seat === 0 && row.kind === 'buy'));
  assert.ok(state.botOps.events.some(row => row.seat === 1 && row.kind === 'pluginFallback' && row.reason === 'script'));
  assert.ok(state.botOps.events.some(row => row.seat === 2 && row.kind === 'pluginFallback' && row.reason === 'timeout'));
});
