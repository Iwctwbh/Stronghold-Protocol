// SP_E2E=1 CHROME_PATH=... node --test test/ui/ai-hud.e2e.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHROME, Client, hasChrome, problemsOf, startRealServer } from '../e2e/client.mjs';

const chrome = { skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 150000 };
const exportButton = '[data-testid="journal-export"]';
const journal = '.gm-ai-journal';
const select = journal + ' select';

async function mock(t) {
  const server = await startRealServer({ env: { SP_OPERATION_LOG_DIR: 'off' } });
  const browser = await (await import('puppeteer-core')).default.launch({ executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--mute-audio'] });
  t.after(async () => { try { await browser.close(); } finally { await server.stop(); } });
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  const open = async (params) => {
    await page.goto(server.base + '/dev/game-mock.html?shot=1&render=fallback&' + params);
    await page.waitForFunction(() => !!globalThis.__MOCK__);
    await page.evaluate(() => document.fonts.ready);
  };
  return { page, open };
}

async function captureDownloads(page) {
  await page.evaluate(() => {
    globalThis.__journals = [];
    const blobs = new Map();
    const create = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      const url = create(blob);
      if (blob.type === 'application/json') blobs.set(url, blob);
      return url;
    };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download.startsWith('stronghold-operations-')) return click.call(this);
      const filename = this.download;
      const blob = blobs.get(this.href);
      blobs.delete(this.href);
      blob.text().then((text) => globalThis.__journals.push({ filename, log: JSON.parse(text) }));
    };
  });
}

const paint = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function clickable(page, selector) {
  await page.waitForFunction((sel) => {
    const el = document.querySelector(sel);
    const r = el?.getBoundingClientRect();
    return r?.width > 0 && r.height > 0 && !el.disabled && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  }, { timeout: 10000 }, selector);
}

test('a failed journal stylesheet does not put an unstyled control into the native toolbar', chrome, async (t) => {
  const { page, open } = await mock(t);
  await page.setRequestInterception(true);
  let blocked = false;
  page.on('request', (req) => {
    if (new URL(req.url()).pathname !== '/css/ai-match.css') return req.continue();
    blocked = true;
    return req.abort();
  });
  await open('phase=PREP&version=regulation');
  await page.waitForSelector('.shopbar [data-shop-slot]');
  await paint(page);
  assert.ok(blocked);
  assert.ok(await page.$('.gm__corner .gm__gear'));
  assert.equal(await page.$(exportButton), null);
});

test('the floating export leaves the native camera, toolbar and shop geometry unchanged', chrome, async (t) => {
  const { page, open } = await mock(t);
  async function check(tag) {
    await page.waitForSelector(exportButton);
    await paint(page);
    const { actual, base, obstacles, hits, matchesGuide } = await page.$eval(exportButton, async (button) => {
      const { hudBands } = await import('/js/ui/fieldHost.js');
      const anchor = button.parentElement;
      const controls = [...document.querySelectorAll('.gm__corner, .gm__corner > button, .ewheel__btn, .readybtn, [data-shop-slot]')];
      const native = async () => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return {
          camera: hudBands('prep', { width: innerWidth, height: innerHeight }, { shop: !!document.querySelector('.shopbar') }),
          controls: controls.map((el) => el.getBoundingClientRect().toJSON()),
        };
      };
      const actual = await native();
      const r = button.getBoundingClientRect();
      const targets = '.gtop__exit, .gm__corner > button, .team__btn, .team__fly-bg, .shopbar__row, .gm__watching, .ewheel__btn, .dpanel';
      const obstacles = [...document.querySelectorAll(targets)].filter((el) => {
        const b = el.getBoundingClientRect();
        return b.width && b.height && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
      }).map((el) => el.className);
      const guide = document.querySelector('.gm__guide');
      const matchesGuide = !button.matches('.gm__gear') && button.clientWidth === guide.clientWidth
        && button.querySelector('.icon').clientWidth === guide.querySelector('.icon').clientWidth;
      const hits = button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      anchor.style.display = 'none';
      const base = await native();
      anchor.style.removeProperty('display');
      return { actual, base, obstacles, hits, matchesGuide };
    });
    assert.deepEqual(actual, base, tag);
    assert.deepEqual(obstacles, [], tag);
    assert.equal(hits, true, tag);
    assert.equal(matchesGuide, true, tag);
    assert.equal(await page.$(journal), null);
  }
  for (const [width, height] of [[1440, 810], [640, 360], [568, 320]]) {
    const touch = width < 1000;
    await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    await open('phase=PREP&version=regulation');
    await page.waitForSelector('.shopbar [data-shop-slot]');
    await check(width + 'px');
    if (width === 640) {
      await page.evaluate(async () => (await import('/js/ui/settings.js')).updateSettings({ combatMetrics: true }));
      await page.waitForSelector('.gm__metrics');
      await check('statistics enabled');
      await page.evaluate(async () => (await import('/js/ui/settings.js')).updateSettings({ combatMetrics: false }));
    }
    if (width !== 568) {
      await page.click('.funds__collapse');
      await page.waitForSelector('.is-collapsed .shopbar-tab');
      await check('collapsed shop');
    }
  }
  await page.tap('.team__row:not(.is-self) .team__btn');
  await page.waitForSelector('.gm__watching');
  await page.waitForSelector('.team__fly-bg');
  await check('scouting with open flyout');
  await page.tap(exportButton);
  await page.waitForFunction(() => globalThis.__MOCK__.S().requests.some(([type]) => type === 'g.botOpsExport'));
  await open('phase=PREP&version=covenant&variant=reward');
  await page.tap('.shopbar__rwcards .scard');
  await page.waitForSelector('.dpanel');
  await check('reward details');
  await page.tap(exportButton);
  await page.waitForFunction(() => globalThis.__MOCK__.S().requests.some(([type]) => type === 'g.botOpsExport'));
});

test('personal and alliance results download their own immutable snapshot without a live match', chrome, async (t) => {
  const { page, open } = await mock(t);
  await open('phase=RESULT&variant=equipped');
  await page.waitForSelector('.sself__title');
  assert.equal(await page.$(exportButton), null);
  await captureDownloads(page);
  await page.evaluate(() => {
    const { store } = globalThis.__MOCK__;
    const botOpsExport = { roomCode: 'DEMO', matchNo: 5, rounds: [{ round: 1, events: [] }] };
    store.patch('match', { result: { ...store.get().match.result, botOpsExport } });
  });
  for (const view of ['.sself__title', '.steam__title']) {
    await page.waitForSelector(view);
    for (const [width, height] of [[1440, 810], [568, 320]]) {
      await page.setViewport({ width, height });
      await paint(page);
      await clickable(page, exportButton);
      assert.ok(await page.$eval(exportButton, (btn) => {
        const r = btn.getBoundingClientRect();
        const controls = '.slogo, .sops__row, .slv, .settle__next, .steam__detail, .settle__back, .tcard__head, .tcard__pin';
        return btn.title && btn.title === btn.getAttribute('aria-label') && [...document.querySelectorAll(controls)].every((el) => {
          const c = el.getBoundingClientRect();
          return c.left >= r.right || c.top >= r.bottom || c.bottom <= r.top || c.right <= r.left;
        });
      }));
    }
    await page.click(exportButton);
    if (view === '.sself__title') await page.click('.settle__next');
  }
  await page.waitForFunction(() => globalThis.__journals.length === 2);
  const exports = await page.evaluate(() => globalThis.__journals);
  for (const { filename, log } of exports) {
    assert.match(filename, /^stronghold-operations-DEMO-match-5-.*\.json$/);
    assert.deepEqual(log.rounds, [{ round: 1, events: [] }]);
  }
  assert.equal(await page.evaluate(() => globalThis.__MOCK__.S().requests.some(([type]) => type === 'g.botOpsExport')), false);
  await page.click('.steam__detail');
  await page.waitForSelector('.settle__detail');
  assert.equal(await page.$(exportButton), null);
  await page.click('.settle__detail .result__foot button');
  await page.waitForSelector(exportButton);

  await page.setViewport({ width: 1440, height: 810 });
  await paint(page);
  await page.evaluate(() => globalThis.__MOCK__.setPhase('INFO_CHECK'));
  await page.waitForSelector('.brief');
  const original = await page.evaluate(() => {
    const { store, setPhase } = globalThis.__MOCK__;
    setPhase('RESULT');
    const result = store.get().match.result;
    store.patch('match', { result: { ...result, restored: true } });
    return result.players.map((p) => [p.reward, p.trophies]);
  });
  await page.waitForSelector('.slv__gain--restored');
  assert.equal(await page.$('.slv__gain--daily'), null);
  assert.equal(await page.$eval('.splate__gain .num', (el) => el.textContent), '0');
  await clickable(page, '.settle__next');
  await page.click('.settle__next');
  await page.waitForSelector('.tchip--cup');
  assert.ok(await page.$$eval('.tchip--cup .num', (els) => els.every((el) => el.textContent === '+0')));
  await page.click('.steam__detail');
  await page.waitForSelector('.settle__detail');
  assert.equal(await page.$('.rcard__gain'), null);
  assert.deepEqual(await page.evaluate(() => globalThis.__MOCK__.store.get().match.result.players
    .map((p) => [p.reward, p.trophies])), original);
});

async function startSpectator(t, seats, fast) {
  const server = await startRealServer({ fast, env: { SP_OPERATION_LOG_DIR: 'off' } });
  const client = new Client((await import('puppeteer-core')).default, server.base, 'spectator', { w: 1440, h: 810 });
  t.after(async () => { try { await client.close(); } finally { await server.stop(); } });
  await client.open();
  await client.enter('Observer');
  const { code } = await client.createCoop();
  const { page } = client;
  await client.hookRequests();
  await captureDownloads(page);
  await page.evaluate(async (room, n) => {
    const { net } = globalThis.__SP__;
    await net.request('room.spectate', { code: room });
    for (let i = 0; i < n; i++) await net.request('room.addBot');
    await net.request('room.start');
  }, code, seats);
  await page.waitForFunction((n) => globalThis.__SP__.store.get().match.public?.roundReady
    && document.querySelector('.gm-ai-journal select')?.options.length === n, { timeout: 60000 }, seats);
  await clickable(page, '.readybtn');
  return { client, page, code };
}

test('an AI spectator can refocus the other half of a shared battle without restarting it', chrome, async (t) => {
  const { client, page } = await startSpectator(t, 2, { startRound: 'boss', seatPairs: true, combatSpeed: 1 });
  await page.click('.readybtn');
  await page.waitForFunction(() => document.querySelector('.gm[data-camera="boss"] .chud__layers')
    && globalThis.__SP__.store.get().match.battle?.watch);
  const { other, fieldId, battleId, name } = await page.evaluate(() => {
    const { battle, field, public: pub } = globalThis.__SP__.store.get().match;
    const current = document.querySelector('.gm-ai-journal select').value;
    const other = field.players.find((id) => id !== current);
    return { other, fieldId: field.fieldId, battleId: battle.battleId, name: pub.players.find((p) => p.playerId === other)?.name };
  });
  assert.ok(other);
  // The renderer may request a fresh prep snapshot while entering the match. Count
  // only requests caused by the boss-field click and still reject duplicate sends.
  const before = (await client.requests('g.watch')).length;
  await page.click(`.team__row[data-pid="${other}"] .team__btn`);
  await page.waitForFunction((id, name) => document.querySelector('.gm-ai-journal select')?.value === id
    && document.querySelector('.chud__layers .vswitch__label')?.textContent.includes(name), {}, other, name);
  assert.equal(await page.evaluate(() => globalThis.__SP__.store.get().match.battle.battleId), battleId);
  assert.deepEqual((await client.requests('g.watch')).slice(before), [['g.watch', { fieldId, playerId: other }]]);
});

test('the all-AI spectator uses native Ready, switches fields, resizes the log and reviews earlier operations', chrome, async (t) => {
  const { client, page, code } = await startSpectator(t, 4, { startRound: 1, timerScale: 1, combatSpeed: 8, finishAfter: 2 });
  assert.equal(await page.$('.shopbar, .shop-webgl, .ewheel'), null);
  await page.click('[data-testid="spectators"]');
  await page.waitForSelector('[data-testid="spectator-roster"]');
  assert.equal(await page.$('[data-testid="spectator-remove"]'), null, 'a spectator host cannot remove themselves');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="spectator-roster"]', { hidden: true });
  const id = await page.$eval(select, (el) => [...el.options].find((o) => o.value !== el.value).value);
  await page.select(select, id);
  await page.waitForFunction((pid) => document.querySelector('.gm-ai-journal select')?.value === pid
    && globalThis.__SP__.store.get().match.field?.fieldId === 'n:' + pid, {}, id);
  await page.waitForSelector('.gm-ai-journal ol > li');
  const drag = async (selector, dx, dy) => {
    const { x, y } = await (await page.$(selector)).boundingBox();
    await page.mouse.move(x + 12, y + 10);
    await page.mouse.down();
    await page.mouse.move(x + 12 + dx, y + 10 + dy, { steps: 5 });
    await page.mouse.up();
  };
  const bounds = () => page.$eval('.gm-ai-journal', (el) => el.getBoundingClientRect().toJSON());
  const initial = await bounds();
  await drag('.gm-ai-journal header', -130, 15);
  await drag('.gm-journal-resize', -70, 40);
  const resized = await bounds();
  assert.ok(resized.left < initial.left && resized.width > initial.width && resized.height > initial.height);
  await page.click('.gm-journal-fold');
  await page.waitForSelector('.gm-journal-fold[aria-expanded="false"]');
  assert.ok((await bounds()).height < 60);
  await page.click('.gm-journal-fold');
  await page.waitForSelector('.gm-journal-fold[aria-expanded="true"]');
  assert.deepEqual(await bounds(), resized);
  await page.setViewport({ width: 640, height: 360 });
  for (const control of [select, '.gm-journal-resize', '.readybtn', exportButton]) await clickable(page, control);
  await page.click(exportButton);
  await page.waitForFunction(() => globalThis.__journals[0]?.log.partial);
  await page.keyboard.press('Space');
  await client.waitFor((s) => s.phase === 'COMBAT', 'spectator starts combat', 15000);
  assert.deepEqual(await client.requests('g.spectatorReady'), [['g.spectatorReady', { round: 1, on: true }]]);
  assert.deepEqual(await client.requests('g.ready'), []);
  await page.waitForFunction(() => globalThis.__SP__.store.get().match.public?.roundReady?.round === 2, { timeout: 60000 });
  await page.setViewport({ width: 568, height: 320 });
  await clickable(page, '.gm-journal-step:enabled');
  await page.click('.gm-journal-step:enabled');
  await page.waitForSelector('.gm-journal-current');
  assert.equal(await page.$eval('.gm-ai-journal nav b', (b) => b.textContent), 'R1');
  assert.ok(await page.$eval('.gm-ai-journal ol', (ol) => ol.children.length && ol.clientHeight >= 30));
  const shop = await page.$eval('.gm-journal-shop', (row) => {
    const cells = [...row.children];
    const bounds = row.getBoundingClientRect();
    const rects = cells.map((cell) => cell.getBoundingClientRect());
    return {
      singleRow: cells.length > 1 && rects.every((r) => r.top === rects[0].top && r.left >= bounds.left && r.right <= bounds.right),
      labelled: cells.every((cell) => cell.title.length > 0 && cell.title === cell.getAttribute('aria-label')),
    };
  });
  assert.deepEqual(shop, { singleRow: true, labelled: true });
  await page.click('.gm-journal-current');
  await page.waitForFunction(() => document.querySelector('.gm-ai-journal nav b')?.textContent === 'R2');
  await page.click('.readybtn');
  await page.waitForSelector('.steam__detail', { timeout: 60000 });
  await page.click(exportButton);
  await page.waitForFunction(() => globalThis.__journals.length === 2);
  const downloads = await page.evaluate(() => globalThis.__journals.map(({ log }) => [log.roomCode, !!log.partial]));
  assert.deepEqual(downloads, [[code, true], [code, false]]);
  assert.equal((await client.requests('g.botOpsExport')).length, 1);
  assert.deepEqual(problemsOf([client]), []);
});
