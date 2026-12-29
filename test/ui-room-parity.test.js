// SP_E2E=1 SP_REAL_E2E=1 CHROME_PATH=… node --test test/ui-room-parity.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { LOBBY_DEFAULT_VERSION } from '../shared/versions.js';
import { Client, ROOT, hasChrome, problemsOf, startRealServer } from './e2e/client.mjs';
import { TestClient } from './helpers/wsClient.js';

// Compare each screen's controls with and without the extra action at the same viewport and UI scale.
async function checkLayout(page, selectors, button = '[data-testid="journal-export"]') {
  await page.waitForSelector(selectors[0], { visible: true });
  await page.waitForFunction(sel => {
    const btn = document.querySelector(sel);
    const r = btn?.getBoundingClientRect();
    return r && btn.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }, {}, button);
  const { shown, hidden } = await page.evaluate((selectors, sel) => {
    const tools = document.querySelector(sel).parentElement;
    const measure = () => selectors.map(s => document.querySelector(s).getBoundingClientRect().toJSON());
    const shown = measure();
    tools.style.display = 'none';
    const hidden = measure();
    tools.style.removeProperty('display');
    return { shown, hidden };
  }, selectors, button);
  assert.deepEqual(shown, hidden);
}

test('room and setup tools leave the spectator controls, seat cards, reroll and draft in place', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 120000,
}, async () => {
  const srv = await startRealServer({ env: { SP_VERSIONS: 'all', SP_VERSION_DEFAULT: null } });
  const host = new Client((await import('puppeteer-core')).default, srv.base, 'host', { w: 1280, h: 720, lobbyVersion: LOBBY_DEFAULT_VERSION });
  const watchers = [];
  try {
    await host.open();
    await host.enter('阿米娅');
    const { page } = host;
    const { code } = await host.createCoop();
    await checkLayout(page, ['.specbar__label', '[data-testid="room-spectate"]'], '[data-testid="room-bot-import"]');
    await page.setViewport({ width: 640, height: 360 });
    await host.click('.rseat__add');
    await page.waitForSelector('.rseat-ai select');
    await page.waitForSelector('.rs-go:enabled');
    await page.evaluate(() => {
      // A server broadcast can arrive before the pending settings request completes.
      const net = globalThis.__SP__.net, send = net.request.bind(net);
      net.request = async (type, ...args) => {
        const result = await send(type, ...args);
        if (type === 'room.setBotForecast') await new Promise(resolve => { globalThis.finishForecast = resolve; });
        return result;
      };
    });
    await host.click('.rs-pill__gear');
    await host.click('.rs-bot-settings button');
    await page.waitForFunction(() => globalThis.finishForecast && !globalThis.__SP__.store.get().room.ai.forecast);
    await page.keyboard.press('Escape');
    assert.deepEqual(await page.$eval('.rs-go', btn => [btn.disabled, btn.getAttribute('aria-busy')]), [true, 'false']);
    await page.evaluate(() => globalThis.finishForecast());
    await page.waitForSelector('.rs-go:enabled');

    // The long labels and three names fill the strip. An import used to wrap it to a second line.
    const preferences = (lang, textSize) => page.evaluate(async (lang, textSize) => {
      await (await import('/js/ui/lang.js')).switchLang(lang);
      (await import('/js/ui/settings.js')).updateSettings({ textSize });
      await document.fonts.ready;
    }, lang, textSize);
    await preferences('en', 'xl');
    const input = await page.waitForSelector('.rs-bot-import input[webkitdirectory]');
    for (let i = 1; i <= 3; i++) {
      const watcher = await TestClient.connect(`ws://127.0.0.1:${srv.port}/ws`);
      watchers.push(watcher);
      await watcher.hello(`Watcher${i}`);
      assert.equal((await watcher.request({ t: 'room.spectate', code })).t, 'ok');
    }
    await page.waitForFunction(() => document.querySelectorAll('.specbar__who').length === 3);
    assert.ok(await input.evaluate(el => el.isConnected), 'a spectator joining must not detach the open picker');
    const seatHeight = () => page.$eval('.rs-seats', el => el.clientHeight);
    const before = await seatHeight();
    await input.uploadFile(path.join(ROOT, 'docs/examples/client-ai'));
    await page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.packages.length === 1);
    assert.equal(await seatHeight(), before);
    assert.ok(await page.$eval('.rseat__add', btn => btn.getBoundingClientRect().bottom <= btn.closest('.rseat__art').getBoundingClientRect().bottom));

    await preferences('zh', 'sm');
    await host.click('.rs-go');
    await checkLayout(page, ['.brief-reroll__actions', '.brief-reroll__text', '.brief-go']);
    assert.ok(await page.$eval('.brief-reroll button', b => !!b.closest('.brief-reroll__actions')));
    await host.click('.brief-go');
    await checkLayout(page, ['.draft-order__rows', '.draft-order__tip']);
    await host.click('.dband:not(.is-taken)');
    await page.waitForSelector('.draft-detail__btns');
    await checkLayout(page, ['.draft-order__rows']);
    assert.deepEqual(problemsOf([host]), []);
  } finally {
    await host.close();
    await Promise.all(watchers.map(c => c.close()));
    await srv.stop();
  }
});

test('mixed rooms keep the open folder picker, transfer host permissions and notify only a reloaded operator', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 90000,
}, async () => {
  const puppeteer = (await import('puppeteer-core')).default;
  const srv = await startRealServer();
  const host = new Client(puppeteer, srv.base, 'host', { w: 1280, h: 720 });
  const guest = new Client(puppeteer, srv.base, 'operator', { w: 1280, h: 720 });
  const folder = path.join(ROOT, 'docs/examples/client-ai');
  try {
    await host.open();
    await host.enter('Alice');
    const room = await host.createCoop();
    await guest.open('?room=' + room.code);
    await guest.enter('Bob');
    await guest.waitFor(s => s.room?.code === room.code, 'operator joined');
    for (let n = 1; n <= 2; n++) {
      await host.click('.rseat__add');
      await host.page.waitForFunction(count => document.querySelectorAll('.rseat-ai select').length === count, {}, n);
    }
    const { page } = guest;
    await page.waitForFunction(() => document.querySelectorAll('.rseat.is-bot').length === 2);
    assert.equal(await page.$('.rseat.is-bot .has-ai-strategy'), null, 'default AI seats use the stock cards for guests');
    const selector = '.rs-bot-import input[webkitdirectory]';
    const input = await page.waitForSelector(selector);
    const [dialog] = await Promise.all([page.waitForFileChooser(), guest.click('[data-testid="room-bot-import"]')]);
    await page.setViewport({ width: 568, height: 320 });
    await page.waitForSelector('.rs-clock__ping [data-testid="room-bot-import"]');
    assert.ok(await input.evaluate(el => el.isConnected));
    await dialog.accept([folder]);
    await host.page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.packages.length === 1);
    const selected = await host.page.$eval('.rseat-ai select', el => [...el.options].find(o => o.text.includes('Example')).value);
    await host.page.select('.rseat-ai select', selected);
    await page.waitForSelector('.rseat-ai button');
    assert.equal(await page.$$eval('.rseat.is-bot .has-ai-strategy', els => els.length), 1);
    await page.evaluate(async () => {
      await (await import('/js/ui/lang.js')).switchLang('ja');
      (await import('/js/ui/settings.js')).updateSettings({ textSize: 'xl' });
      await document.fonts.ready;
      // Hold the acceptance response long enough to exercise the single-request guard.
      const net = globalThis.__SP__.net, send = net.request.bind(net);
      net.request = async (type, ...args) => {
        const result = await send(type, ...args);
        if (type === 'room.aiAccept') await new Promise(resolve => { globalThis.finishAccept = resolve; });
        return result;
      };
    });
    await checkLayout(page, ['.rs-top', '.rs-seats', '.rseat.is-bot .rseat__art'], '[data-testid="room-bot-import"]');
    await guest.click('.rseat-ai button', 'このAIを担当');
    await page.waitForFunction(() => !!globalThis.finishAccept);
    assert.ok(await page.$eval('.rs-go', btn => btn.disabled));
    await page.evaluate(() => globalThis.finishAccept());
    await page.waitForSelector('.rs-go:enabled');
    await host.page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.assignments[2]?.accepted);
    assert.ok(await page.$eval('.rseat-ai select', el => el.disabled));

    await host.click('[data-testid="room-spectate"]');
    await host.click('.modal__actions button', '转为观战');
    await page.waitForSelector('.rseat-ai select:enabled');
    await host.page.waitForSelector('.rseat-ai select:disabled');
    await host.page.waitForSelector('.specbar > .btn:enabled');
    assert.ok(await host.page.evaluate(() => {
      const left = document.querySelector('.specbar__label').getBoundingClientRect().left;
      const right = document.querySelector('.specbar > .btn').getBoundingClientRect().right;
      return Math.abs(left + right - innerWidth) < 1;
    }), 'the import should not push a short spectator list and its sit button off centre');
    await host.click('.specbar button', '入座');
    await host.page.waitForSelector('.rseat.is-me');
    assert.equal(await host.page.$('.rseat-ai select:enabled'), null);

    await page.evaluateOnNewDocument(() => { globalThis.__SP_ENTRY_FILM__ = 'off'; });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const warning = '.rseat-ai [role="status"]';
    await page.waitForSelector(warning, { visible: true });
    assert.ok(await page.$eval(warning, el => el.getBoundingClientRect().bottom <= el.closest('.rseat__art').getBoundingClientRect().bottom));
    assert.equal(await host.page.$(warning), null);
    assert.equal(await page.$eval('.rseat-ai select', el => el.value), selected);
    await (await page.$(selector)).uploadFile(folder);
    await page.waitForSelector(warning, { hidden: true });
    assert.equal(await page.$eval('.rseat-ai select', el => el.value), selected);
    assert.deepEqual(problemsOf([host, guest]), []);
  } finally {
    await Promise.all([host.close(), guest.close()]);
    await srv.stop();
  }
});

test('resuming a full co-op room locks the original rules but lets a spectator reclaim a reserved human seat', {
  skip: process.env.SP_REAL_E2E !== '1' || !hasChrome(), timeout: 120000,
}, async () => {
  const puppeteer = (await import('puppeteer-core')).default;
  const srv = await startRealServer({ env: { SP_VERSIONS: 'all' } });
  const [host, guest] = ['Alice', 'Bob'].map(label => new Client(puppeteer, srv.base, label, { w: 1440, h: 810 }));
  const clients = [host, guest];
  try {
    await host.open();
    await host.enter('Alice');
    const room = await host.createCoop();
    await guest.open('?room=' + room.code);
    await guest.enter('Bob');
    await guest.waitFor(s => s.room?.code === room.code, 'guest in original room');
    const { page } = host;
    for (let i = 1; i <= 2; i++) {
      await host.click('.rseat__add');
      await page.waitForFunction(n => document.querySelectorAll('.rseat.is-bot').length === n, {}, i);
    }
    await guest.click('.rs-go', '准备就绪');
    await host.click('.rs-go', '开始模拟');
    await Promise.all(clients.map(async c => {
      await c.click('.brief__foot .btn--primary', '准备就绪');
      await c.waitFor(s => s.phase === 'BAND_DRAFT' && s.draft.turn === s.me, 'human draft turn');
      await c.click('.dband:not(.is-taken)');
      await c.click('.draft-detail__btns .btn--primary', '确认选择');
      await c.waitFor(s => s.phase === 'PREP', 'original prep');
    }));
    await page.waitForFunction(async () => {
      const { listArchives, loadArchive } = await import('/js/localArchive.js');
      const [row] = await listArchives();
      return row && !!(await loadArchive(row.id)).receipts['1open'];
    });
    for (const c of [guest, host]) {
      await c.click('.gtop__exit');
      await c.click('.modal__actions button', '放弃模拟');
      await c.waitFor(s => !s.room && !s.phase, 'back to lobby');
    }
    await host.click('.lobby-screen .hub-ach, .lobby-screen .hub-plate--ach');
    await host.click('.achv__more', '查看完整统计');
    await host.click('[data-testid="stats-archive"]');
    await host.click('.archive-bar button', '查看');
    await host.click('.archive-bar button', '从整备开始续玩');
    const resumed = await host.waitFor(s => !!s.room, 'new waiting room');
    await page.waitForSelector('.rseat-ai select:enabled');
    assert.equal(await page.$('.rseat.is-bot .rseat__kick, .rseat__add'), null);
    for (const button of ['room-spectate', 'seat-spectate', 'room-version']) {
      assert.ok(await page.$eval(`[data-testid="${button}"]`, el => el.disabled));
    }
    await host.click('.rs-pill__gear');
    assert.ok(await page.$eval('.rs-opts__ver', el => el.disabled));
    assert.ok(await page.$eval('.rs-bot-settings button', el => !el.disabled));
    await host.click('.rs-opts__diff');
    await page.waitForSelector('.proto-hint--ro');
    assert.equal(await page.$('.modal__box.proto .proto-start'), null);
    await page.keyboard.press('Escape');
    await (await page.$('.rs-bot-import input')).uploadFile(path.join(ROOT, 'docs/examples/client-ai'));
    await page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.packages.length === 1);
    const builds = await page.$$eval('.rseat-ai select', els => els.map(el => [...el.options].find(o => o.text.includes('Example'))?.value));
    assert.deepEqual(builds.map(Boolean), [false, true, true]);
    await (await page.$$('.rseat-ai select'))[1].select(builds[1]);
    await page.waitForFunction(() => globalThis.__SP__.store.get().room.ai.assignments[2]?.accepted);
    await guest.click('.mode-card', '同盟模拟');
    await guest.click('.ally-key input');
    await guest.page.keyboard.type(resumed.room.code);
    await guest.click('.join-spectate');
    await guest.click('.specbar button', '入座');
    await guest.page.waitForSelector('.rseat.is-me');
    await guest.click('.rs-go', '准备就绪');
    await host.click('.rs-go', '开始模拟');
    await Promise.all(clients.map(c => c.waitFor(s => s.phase === 'PREP' && s.round === 1, 'resumed prep')));
    assert.deepEqual(problemsOf(clients), []);
  } finally {
    await Promise.all(clients.map(c => c.close()));
    await srv.stop();
  }
});

test('finishing folder validation after changing version or room cannot register the previous strategy', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 90000,
}, async () => {
  const srv = await startRealServer({ env: { SP_VERSIONS: 'all' } });
  const host = new Client((await import('puppeteer-core')).default, srv.base, 'host', { w: 1280, h: 720 });
  try {
    await host.open();
    await host.enter('Alice');
    await host.createCoop();
    const { page } = host;
    const selector = '.rs-bot-import input[webkitdirectory]';
    await page.evaluate(() => {
      // Pause the manifest read. Observe the real validation worker to wait for completion without a timer.
      const read = globalThis.File.prototype.text;
      globalThis.File.prototype.text = async function () {
        if (this.name === 'bot.json') await new Promise(resolve => { globalThis.resumeRead = resolve; });
        return read.call(this);
      };
      globalThis.validated = 0;
      globalThis.Worker = class extends globalThis.Worker {
        constructor(url, options) {
          super(url, options);
          if (String(url).endsWith('/browserBotWorker.js')) this.addEventListener('message', ev => {
            if (ev.data.ready) globalThis.validated++;
          }, { once: true });
        }
      };
      const net = globalThis.__SP__.net;
      const send = net.request.bind(net);
      globalThis.registered = [];
      net.request = (kind, payload) => {
        if (kind === 'room.aiRegister') globalThis.registered.push(payload.gameVersion);
        return send(kind, payload);
      };
    });
    // Both imports start on the example package's supported default version.
    for (const stage of ['room', 'version']) {
      const input = await page.waitForSelector(selector);
      await input.uploadFile(path.join(ROOT, 'docs/examples/client-ai'));
      await page.waitForFunction(() => !!globalThis.resumeRead);
      if (stage === 'version') {
        await host.click('[data-testid="room-version"]');
        const pick = '.verpick__pick[data-version="act2autochess@V2_1"]';
        await page.waitForSelector(pick);
        await page.$eval(pick, el => el.scrollIntoView({ block: 'center' }));
        await host.click(pick);
        await page.waitForFunction(() => globalThis.__SP__.store.get().room.version === 'act2autochess@V2_1');
      } else {
        await host.click('.rs-exit');
        await host.createCoop();
      }
      await page.waitForSelector('[data-testid="room-bot-import"]:enabled');
      assert.equal(await input.evaluate(el => el.isConnected), false);
      await page.evaluate(() => { globalThis.resumeRead(); delete globalThis.resumeRead; });
      await page.waitForFunction(n => globalThis.validated === n, {}, stage === 'room' ? 1 : 2);
      assert.deepEqual(await page.evaluate(() => globalThis.registered), []);
    }
    assert.deepEqual(problemsOf([host]), []);
  } finally {
    await host.close();
    await srv.stop();
  }
});
