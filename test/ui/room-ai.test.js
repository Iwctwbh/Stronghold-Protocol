import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_VERSION } from '../../shared/versions.js';
import { readBrowserBot, hasBrowserBot, attachBrowserBots } from '../../public/js/browserBots.js';
import { roomFacts, spectateSwitchReason } from '../../public/js/screens/room.js';
import { roomPluginFacts } from '../../public/js/ui/pluginTag.js';
import { botSeatOptions, showBotSeatStrategy } from '../../public/js/ui/roomAiPanel.js';

const file = (path, text = '') => ({ webkitRelativePath: path, size: Buffer.byteLength(text), text: async () => text });
const manifest = extra => file('demo/bot.json', JSON.stringify({
  id: 'demo', name: 'Demo', version: '1.0.0', gameVersions: [DEFAULT_VERSION], ...extra,
}));
const script = file('demo/bot.js', 'export default () => null;');

test('a browser strategy is one bounded directory with explicit, compatible metadata', async () => {
  const invalid = [
    [manifest({ id: undefined }), script],
    [manifest({ id: ['array'] }), script],
    [manifest({ version: ['1.0.0'] }), script],
    [manifest({ gameVersions: [] }), script],
    [manifest(), file('other/bot.js')],
    [manifest(), script, file('demo/../nested.js')],
    [manifest(), script, script],
    [manifest(), manifest(), script],
    [manifest(), script, { ...file('demo/big.js'), size: 6 * 1024 * 1024 }],
    [manifest(), script, ...Array.from({ length: 64 }, (_, i) => file(`demo/mod/${i}.js`))],
  ];
  for (const files of invalid) await assert.rejects(readBrowserBot(files, DEFAULT_VERSION), /invalid-ai-/);
});

function mockWorkers(t) {
  const workers = [];
  const original = globalThis.Worker;
  globalThis.Worker = class {
    constructor() { workers.push(this); }
    postMessage(data) {
      if (data.sources) queueMicrotask(() => this.onmessage({ data: { ready: true } }));
      else this.observations = [...this.observations ?? [], data.observation];
    }
    terminate() { this.terminated = true; }
  };
  t.after(() => {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
  });
  return workers;
}

test('only build metadata leaves the page, and equal labels distinguish different source trees', async t => {
  const workers = mockWorkers(t);
  const files = [manifest(), script, file('demo/helpers/a.js', 'export const count = 0;')];
  const a = await readBrowserBot(files, DEFAULT_VERSION);
  const same = await readBrowserBot([file('demo/image.png'), ...files.toReversed()], DEFAULT_VERSION);
  const b = await readBrowserBot([manifest(), script, file('demo/helpers/a.js', 'export const count = 1;')], DEFAULT_VERSION);
  assert.deepEqual(a, same);
  assert.notEqual(a.build, b.build);
  assert.deepEqual(Object.keys(a).sort(), ['build', 'gameVersion', 'id', 'name', 'version']);
  assert.ok(workers.every(w => w.terminated));
  assert.ok(hasBrowserBot(a.build));
  const room = { mode: 'coop', seats: [{ isBot: true }], ai: { strategies: {}, assignments: {},
    packages: [a, b].map(pkg => ({ ...pkg, playerId: 'peer', operator: 'Alice' })) } };
  assert.equal(showBotSeatStrategy(room, 0, false), false, 'default bot cards stay unchanged for guests');
  assert.equal(showBotSeatStrategy(room, 0, true), true);
  assert.equal(showBotSeatStrategy({ ...room, test: true }, 0, true), false);
  room.ai.assignments[0] = { playerId: 'peer', build: a.build, accepted: false };
  assert.equal(showBotSeatStrategy(room, 0, false), true);
  const { builds, selected, pending, local } = botSeatOptions(room, 0, 'peer');
  assert.equal(builds.length, 2);
  assert.notEqual(builds[0].label, builds[1].label);
  assert.equal(selected, builds[0].key);
  assert.ok(local && pending);
  room.ai.assignments[0].build = 'f'.repeat(64);
  assert.equal(botSeatOptions(room, 0, 'peer').missing, true);
  assert.equal(botSeatOptions(room, 0, 'host').missing, false);
  delete room.ai.assignments[0];
  room.seats[0].recoveryPlaceholder = true;
  const reserved = botSeatOptions(room, 0, 'host');
  assert.deepEqual(reserved.builds, []);
  assert.ok(reserved.reserved);
});

test('duplicate requests, late answers and a second failure cannot override an active worker response', async t => {
  const workers = mockWorkers(t);
  const { build } = await readBrowserBot([manifest(), script], DEFAULT_VERSION);
  const listeners = new Map(), replies = [];
  attachBrowserBots({ on: (event, fn) => listeners.set(event, fn), request: async (_, payload) => replies.push(payload) });
  const ask = id => listeners.get('m.aiDecision')({ seat: 1, build, window: 'prep', observation: {
    id, context: { match: 1, untimed: true },
  } });
  ask('first');
  await Promise.resolve();
  const worker = workers.at(-1);
  ask('first');
  assert.equal(worker.observations.length, 1);
  worker.onmessage({ data: { id: 'first', action: { t: 'g.refresh' } } });
  ask('second');
  worker.onmessage({ data: { id: 'first', error: true, message: 'late' } });
  worker.onmessage({ data: { id: 'second', action: null } });
  worker.onmessageerror();
  assert.deepEqual(replies, [
    { seat: 1, id: 'first', action: { t: 'g.refresh' } },
    { seat: 1, id: 'second', action: null },
  ]);
  assert.ok(worker.terminated);
  listeners.get('m.result')();
});

test('a watching host starts only with AI seats and loaded content, and saved rules stay locked', () => {
  const room = {
    mode: 'coop', hostId: 'h', seats: [], spectators: [{ playerId: 'h', connected: true }, { playerId: 'g' }],
    version: 'act3autochess@V3_1_1', content: { vanilla: true },
  };
  assert.equal(roomFacts(room, 'h').canStart, false);
  room.seats.push({ playerId: 'ai_0', isBot: true });
  assert.equal(roomFacts(room, 'h').canStart, false);
  room.spectators[0].content = 'ready';
  const facts = roomFacts(room, 'h');
  assert.ok(facts.canStart && facts.spectating && facts.hostingBots);
  assert.equal(facts.humans.length, 0);
  assert.equal(roomFacts(room, 'g').canStart, false);
  assert.equal(spectateSwitchReason(room), '');
  assert.equal(roomPluginFacts(room, 'h').editable, true);
  room.recoveryRound = 7;
  assert.ok(spectateSwitchReason(room));
  assert.equal(roomPluginFacts(room, 'h').editable, false);
});
