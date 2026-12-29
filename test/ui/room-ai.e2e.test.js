// SP_E2E=1 CHROME_PATH=… node --test test/ui/room-ai.e2e.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { Client, ROOT, hasChrome, problemsOf, startRealServer } from '../e2e/client.mjs';
import { TestClient } from '../helpers/wsClient.js';

const browser = { skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 150000 };
const picker = '.rs-bot-import [webkitdirectory]';
const trigger = '[data-testid="room-bot-import"]';
const select = '.rseat-ai select';
const example = path.join(ROOT, 'docs/examples/client-ai');

async function setup(t) {
  const puppeteer = (await import('puppeteer-core')).default;
  // The waiting screen ships local fonts. Avoid depending on optional external fallback fonts for geometry.
  const launcher = { launch: async options => {
    const instance = await puppeteer.launch(options);
    for (const page of await instance.pages()) {
      await page.setRequestInterception(true);
      page.on('request', req => new URL(req.url()).hostname === 'fonts.googleapis.com'
        ? req.respond({ status: 200, contentType: 'text/css', body: '' }) : req.continue());
    }
    return instance;
  } };
  const server = await startRealServer({ env: { SP_VERSIONS: 'all', SP_OPERATION_LOG_DIR: 'off' } });
  const clients = [], viewers = [];
  t.after(async () => {
    await Promise.all([...clients, ...viewers].map(c => c.close()));
    await server.stop();
  });
  const enter = async (name, code) => {
    const c = new Client(launcher, server.base, name, { w: 1280, h: 720 });
    clients.push(c);
    await c.open(code ? '?room=' + code : '');
    await c.enter(name);
    if (code) await c.waitFor(s => s.room?.code === code, 'doctor joined the room');
    return c;
  };
  const host = await enter('Alice');
  const { code } = await host.createCoop();
  const watch = async () => {
    const client = await TestClient.connect(`ws://127.0.0.1:${server.port}/ws`);
    viewers.push(client);
    await client.hello('WWWWWWWWWWW' + viewers.length);
    assert.equal((await client.request({ t: 'room.spectate', code })).t, 'ok');
  };
  return { host, clients, enter, code, watch };
}

// Compare against the same page without the import action. Hiding it must not move any stock
// controls, including on a landscape phone where the native spectator button moves to the card.
async function inspect(page, short = false) {
  await page.waitForSelector(short ? '.rs-clock__ping ' + trigger : '.specbar ' + trigger, { visible: true });
  await page.waitForFunction(sel => {
    const button = document.querySelector(sel);
    const r = button?.getBoundingClientRect();
    return r && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }, {}, trigger);
  const result = await page.evaluate((sel, short) => {
    const action = document.querySelector(sel);
    const targets = [...document.querySelectorAll('.rs-top, .rs-seats, .rseat, .specbar__label, .specbar > button, .rs-foot')];
    const boxes = () => targets.map(el => el.getBoundingClientRect().toJSON());
    const row = [...document.querySelectorAll('.specbar__label, .specbar__who, .specbar > button')];
    const rect = action.getBoundingClientRect();
    const aligns = short || row.every(el => {
      const r = el.getBoundingClientRect();
      return !r.width || (r.right < rect.left && Math.abs(r.top + r.height / 2 - rect.top - rect.height / 2) < 2);
    });
    const shown = boxes();
    action.parentElement.style.display = 'none';
    const absent = boxes();
    action.parentElement.style.removeProperty('display');
    return { shown, absent, aligns };
  }, trigger, short);
  assert.deepEqual(result.shown, result.absent);
  assert.ok(result.aligns, 'every spectator control shares the import row without overlapping it');
}

test('room AI import keeps the spectator row centred and survives rotation, a crowded strip and switching hosts', browser, async t => {
  const { host, clients, enter, code, watch } = await setup(t);
  await inspect(host.page);
  const operator = await enter('Bob', code);
  await host.click('.rseat__add');
  await host.page.waitForSelector(select);
  await operator.page.waitForSelector('.rseat.is-bot');
  assert.equal(await operator.page.$(select), null, 'a guest gets the original card for a default bot');
  const input = await operator.page.waitForSelector(picker);
  const [dialog] = await Promise.all([operator.page.waitForFileChooser(), operator.click(trigger)]);
  await operator.page.setViewport({ width: 640, height: 360 });
  await inspect(operator.page, true);
  for (let i = 0; i < 3; i++) await watch();
  await host.page.waitForFunction(() => document.querySelectorAll('.specbar__who').length === 3);
  await inspect(host.page);
  await host.page.evaluate(async () => {
    await (await import('/js/ui/lang.js')).switchLang('en');
    (await import('/js/ui/settings.js')).updateSettings({ textSize: 'xl' });
    await document.fonts.ready;
  });
  await host.page.setViewport({ width: 800, height: 600 });
  await host.page.waitForSelector('.specbar [data-testid="spectators"]');
  await inspect(host.page);
  await host.page.setViewport({ width: 1280, height: 720 });
  await host.page.evaluate(async () => {
    await (await import('/js/ui/lang.js')).switchLang('zh');
    (await import('/js/ui/settings.js')).updateSettings({ textSize: 'sm' });
  });
  await host.page.waitForFunction(() => document.querySelectorAll('.specbar__who').length === 3);
  assert.ok(await input.evaluate(el => el.isConnected));
  await dialog.accept([example]);
  await host.page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.packages.length === 1);
  const value = await host.page.$eval(select, s => [...s.options].find(o => o.text.includes('Example')).value);
  await host.page.select(select, value);
  await operator.page.waitForSelector('.rseat-ai button');
  assert.equal(await operator.page.$eval(select, s => s.disabled), true);
  await operator.page.evaluate(async () => {
    await (await import('/js/ui/lang.js')).switchLang('ja');
    (await import('/js/ui/settings.js')).updateSettings({ textSize: 'xl' });
  });
  await inspect(operator.page, true);
  await operator.click('.rseat-ai button');
  await host.page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.assignments[2]?.accepted);
  await host.click('[data-testid="room-spectate"]');
  await host.click('.modal__actions button', '转为观战');
  await operator.page.waitForSelector(select + ':enabled');
  await host.page.waitForSelector(select + ':disabled');
  await operator.page.evaluateOnNewDocument(() => { globalThis.__SP_ENTRY_FILM__ = 'off'; });
  await operator.page.reload({ waitUntil: 'domcontentloaded' });
  const warning = '.rseat-ai [role="status"]';
  await operator.page.waitForSelector(warning, { visible: true });
  assert.equal(await host.page.$(warning), null);
  assert.equal(await operator.page.$eval(select, s => s.value), value);
  await (await operator.page.$(picker)).uploadFile(example);
  await operator.page.waitForSelector(warning, { hidden: true });
  assert.equal(await operator.page.$eval(select, s => s.value), value);
  await operator.page.select(select, 'legacy');
  await host.page.waitForFunction(() => {
    const ai = globalThis.__SP__.store.get().room.ai;
    return ai.strategies[2] === 'legacy' && !ai.assignments[2];
  });
  assert.deepEqual(problemsOf(clients), []);
});

test('a solo observer starts one AI and the real browser worker responds to the server', browser, async t => {
  const { host, clients } = await setup(t);
  const { page } = host;
  await host.click('[data-testid="room-spectate"]');
  await host.click('.modal__actions button', '转为观战');
  await page.waitForSelector('.specbar__who.is-me');
  await host.click('.rseat__add');
  await page.waitForSelector(select);
  await host.click('.rs-pill__gear');
  await host.click('[data-testid="room-bot-forecast"]');
  await page.waitForFunction(() => !globalThis.__SP__.store.get().room.ai.forecast);
  await page.keyboard.press('Escape');
  await page.waitForSelector(trigger + ':enabled');
  await (await page.$(picker)).uploadFile(example);
  await page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.packages.length === 1);
  await page.select(select, await page.$eval(select, s => [...s.options].find(o => o.text.includes('Example')).value));
  await page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.assignments[0]?.accepted);
  await page.evaluate(() => {
    const { net } = globalThis.__SP__;
    const request = net.request.bind(net);
    globalThis.observedAi = [];
    net.request = (type, payload, ...rest) => {
      if (type === 'g.aiAction') globalThis.observedAi.push(payload);
      return request(type, payload, ...rest);
    };
  });
  await host.click('.rs-go');
  await page.waitForFunction(() => globalThis.observedAi.length > 0 &&
    globalThis.__SP__.store.get().match.public?.phase === 'PREP', { timeout: 60000 });
  const actions = await page.evaluate(() => globalThis.observedAi);
  assert.ok(actions.every(m => m.seat === 0 && m.id && !m.failure));
  assert.deepEqual(problemsOf(clients), []);
});

test('restoring two human seats locks the saved setup and offers the reserved seat to a returning spectator', {
  ...browser, skip: process.env.SP_REAL_E2E !== '1' || !hasChrome(), timeout: 180000,
}, async t => {
  const { host, clients, enter, code } = await setup(t);
  const guest = await enter('Bob', code);
  const { page } = host;
  for (let count = 1; count <= 2; count++) {
    await host.click('.rseat__add');
    await page.waitForFunction(n => document.querySelectorAll('.rseat-ai select').length === n, {}, count);
  }
  await guest.click('.rs-go', '准备就绪');
  await host.click('.rs-go', '开始模拟');
  await Promise.all(clients.map(async client => {
    await client.click('.brief__foot .btn--primary', '准备就绪');
    await client.waitFor(s => s.phase === 'BAND_DRAFT' && s.draft.turn === s.me, 'human strategy choice');
    await client.click('.dband:not(.is-taken)');
    await client.click('.draft-detail__btns .btn--primary', '确认选择');
    await client.waitFor(s => s.phase === 'PREP', 'original round');
  }));
  await page.waitForFunction(async () => {
    const { listArchives, loadArchive } = await import('/js/localArchive.js');
    const [row] = await listArchives();
    return row && !!(await loadArchive(row.id)).receipts['1open'];
  });
  for (const client of [guest, host]) {
    await client.click('.gtop__exit');
    await client.click('.modal__actions button', '放弃模拟');
    await client.waitFor(s => !s.room && !s.phase, 'lobby after leaving');
  }
  await host.click('.lobby-screen .hub-ach, .lobby-screen .hub-plate--ach');
  await host.click('.achv__more', '查看完整统计');
  await host.click('[data-testid="stats-archive"]');
  await host.click('.archive-bar button', '查看');
  await host.click('.archive-bar button', '从整备开始续玩');
  const saved = await host.waitFor(s => !!s.room, 'waiting for the saved doctors');
  await page.waitForSelector(select + ':enabled');
  assert.equal(await page.$('.rseat.is-bot .rseat__kick, .rseat__add'), null);
  for (const name of ['room-spectate', 'seat-spectate', 'room-version']) {
    assert.ok(await page.$eval(`[data-testid="${name}"]`, el => el.disabled));
  }
  await host.click('.rs-pill__gear');
  assert.ok(await page.$eval('.rs-opts__ver', button => button.disabled));
  assert.ok(await page.$eval('[data-testid="room-bot-forecast"]', button => !button.disabled));
  await host.click('.rs-opts__diff');
  await page.waitForSelector('.proto-hint--ro');
  assert.equal(await page.$('.modal__box.proto .proto-start'), null);
  await page.keyboard.press('Escape');
  await (await page.$(picker)).uploadFile(example);
  await page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.packages.length === 1);
  const options = await page.$$eval(select, list => list.map(s => ({
    locked: s.disabled, example: [...s.options].find(o => o.text.includes('Example'))?.value,
  })));
  assert.deepEqual(options.map(o => [o.locked, !!o.example]), [[true, false], [false, true], [false, true]]);
  await (await page.$$(select))[1].select(options[1].example);
  await page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.assignments[2]?.accepted);
  await guest.click('.mode-card', '同盟模拟');
  await guest.click('.ally-key input');
  await guest.page.keyboard.type(saved.room.code);
  await guest.click('.join-spectate');
  await guest.click('.specbar button', '入座');
  await guest.page.waitForSelector('.rseat.is-me');
  assert.equal(await guest.page.evaluate(() => {
    const s = globalThis.__SP__.store.get();
    return s.room.seats.findIndex(p => p?.playerId === s.me.playerId);
  }), 1);
  await guest.click('.rs-go', '准备就绪');
  await host.click('.rs-go', '开始模拟');
  await Promise.all(clients.map(c => c.waitFor(s => s.phase === 'PREP' && s.round === 1, 'restored round')));
  assert.deepEqual(problemsOf(clients), []);
});

test('a folder read started in another room or ruleset cannot register in the new one', browser, async t => {
  const { host, clients } = await setup(t);
  const { page } = host;
  await page.evaluate(() => {
    const text = File.prototype.text;
    File.prototype.text = async function () {
      if (this.name === 'bot.json') await new Promise(resolve => { globalThis.finishRead = resolve; });
      return text.call(this);
    };
    const { net } = globalThis.__SP__, send = net.request.bind(net);
    globalThis.registrations = 0;
    net.request = (type, ...args) => {
      if (type === 'room.aiRegister') globalThis.registrations++;
      return send(type, ...args);
    };
    const Worker = globalThis.Worker;
    globalThis.checked = 0;
    globalThis.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        if (String(url).endsWith('/browserBotWorker.js')) this.addEventListener('message', event => {
          if (event.data.ready) globalThis.checked++;
        }, { once: true });
      }
    };
  });
  for (const step of ['room', 'version']) {
    const original = await page.waitForSelector(picker);
    await original.uploadFile(example);
    await page.waitForFunction(() => !!globalThis.finishRead);
    if (step === 'room') {
      await host.click('.rs-exit');
      await host.createCoop();
    } else {
      await host.click('[data-testid="room-version"]');
      const target = '.verpick__pick[data-version="act2autochess@V2_1"]';
      await (await page.waitForSelector(target)).evaluate(el => el.scrollIntoView({ block: 'center' }));
      await host.click(target);
      await page.waitForFunction(() => globalThis.__SP__.store.get().room.version === 'act2autochess@V2_1');
    }
    await page.waitForSelector(trigger + ':enabled');
    assert.equal(await original.evaluate(el => el.isConnected), false);
    await page.evaluate(() => { globalThis.finishRead(); delete globalThis.finishRead; });
    await page.waitForFunction(n => globalThis.checked === n, {}, step === 'room' ? 1 : 2);
    assert.equal(await page.evaluate(() => globalThis.registrations), 0);
  }
  assert.deepEqual(problemsOf(clients), []);
});

test('the real strategy worker isolates seats, validates optional placement reports and bounds error replies', browser, async t => {
  const { host, clients } = await setup(t);
  const result = await host.page.evaluate(async () => {
    const sources = {
      'bot.js': `import { choose } from './lib/choose.js';
        function decide(obs, rules) {
          if (obs.fail) throw new Error('x'.repeat(200));
          if (obs.malformed) return { t: 'g.refresh', extra: 'x'.repeat(9000) };
          return choose(obs, rules);
        }
        decide.placementDiagnostic = () => ({ mode: 'heuristic', selected: null, candidateCount: 0, units: [], candidates: [] });
        export default decide;`,
      'lib/choose.js': `let count = 0;
        export function choose(obs, rules) {
          if (!Object.isFrozen(obs) || !Object.isFrozen(rules) || !rules.allowed) throw Error('bad tables');
          return ++count === 1 ? { t: 'g.ready', ready: true } : null;
        }`,
    };
    async function run() {
      const worker = new Worker('/js/browserBotWorker.js', { type: 'module' });
      const request = data => new Promise((resolve, reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage(data);
      });
      try {
        const init = await request({ sources, rules: { allowed: true } });
        const prep = id => ({ id, context: { kind: 'prep' } });
        const first = await request({ observation: prep('first') });
        const next = await request({ observation: prep('next') });
        const large = await request({ observation: { ...prep('large'), malformed: true } });
        const failure = await request({ observation: { ...prep('failure'), fail: true } });
        return { init, first, next, large, failure };
      } finally { worker.terminate(); }
    }
    return Promise.all([run(), run()]);
  });
  for (const { init, first, next, large, failure } of result) {
    assert.ok(init.ready);
    assert.deepEqual(first.action, { t: 'g.ready', ready: true });
    assert.equal(first.placement?.mode, 'heuristic');
    assert.equal(next.action, null);
    assert.ok(large.error && large.id === 'large');
    assert.ok(failure.error && failure.id === 'failure');
    assert.equal(failure.message.length, 160);
  }
  assert.deepEqual(problemsOf(clients), []);
});
