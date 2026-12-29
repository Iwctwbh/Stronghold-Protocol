// SP_E2E=1 CHROME_PATH=… node --test test/settlement-journal-parity.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHROME, hasChrome, startRealServer } from './e2e/client.mjs';

const action = '[data-testid="journal-export"]';

async function checkAction(page, width, height) {
  await page.setViewport({ width, height });
  // v0.4.2 reads rem on resize. The OS reduced-motion rule can leave rem in transition
  // when that event fires. Re-measure after it finishes and check the real stage dimensions.
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.documentElement.getAnimations().map(a => a.finished.catch(() => {})));
    window.dispatchEvent(new Event('resize'));
  });
  await page.waitForFunction(() => {
    const stage = document.querySelector('[data-testid="journal-export"]').closest('.settle__stage').getBoundingClientRect();
    return Math.abs(stage.width - Math.min(innerWidth, innerHeight * 16 / 9)) < 1;
  }, { timeout: 5000 });
  const layout = await page.$eval(action, async button => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const b = button.getBoundingClientRect();
    const obstacles = '.slogo, .sself__band, .sself__mode, .sself__title, .sops__row, .slv, .settle__next, '
      + '.tcard__head, .tcard__pin, .steam__outcome, .steam__rounds, .steam__when, .sbtn';
    const overlap = [...document.querySelectorAll(obstacles)].filter(el => {
      const r = el.getBoundingClientRect();
      return r.width && r.height && b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top;
    });
    return {
      overlap: overlap.map(el => el.className),
      clickable: [.2, .5, .8].every(f => button.contains(document.elementFromPoint(b.x + b.width / 2, b.y + f * b.height))),
      labeled: !!button.title && button.title === button.getAttribute('aria-label'),
      icon: button.querySelector('.icon')?.getBoundingClientRect().width > 0,
      text: !!button.innerText.trim(),
    };
  });
  assert.deepEqual(layout, { overlap: [], clickable: true, labeled: true, icon: true, text: width === 1440 });
}

test('settlement exports leave level, alliance cards and detail navigation accessible', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 60000,
}, async t => {
  const puppeteer = (await import('puppeteer-core')).default;
  const server = await startRealServer();
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--mute-audio'] });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.goto(server.base + '/dev/game-mock.html?shot=1&render=fallback&phase=RESULT&variant=equipped');
    await page.waitForSelector('.sself__title');
    assert.equal(await page.$(action), null, 'a result without a journal has no export');
    await page.waitForSelector('.slv__gain--daily');
    assert.equal(await page.$eval('.splate__gain .num', el => el.textContent), '5');
    await page.evaluate(() => {
      // Intercept only the final download, keeping the real button and its click handler.
      globalThis.__downloads = [];
      HTMLAnchorElement.prototype.click = function click() { globalThis.__downloads.push(this.download); };
      const { store } = globalThis.__MOCK__;
      const botOpsExport = { roomCode: 'ROOM', matchNo: 2, rounds: [] };
      store.patch('match', { result: { ...store.get().match.result, botOpsExport } });
    });
    await page.waitForSelector(action);
    for (const view of ['.sself__title', '.steam__title']) {
      await page.waitForSelector(view);
      for (const [w, h] of [[1440, 810], [568, 320], [640, 360]]) await checkAction(page, w, h);
      await page.click(action);
      if (view === '.sself__title') await page.click('.settle__next');
    }
    assert.equal(await page.$$eval('.tcard', cards => cards.length), 4);
    await page.click('.steam__detail');
    const back = '.settle__detail .result__foot button';
    await page.waitForSelector(back);
    assert.equal(await page.$(action), null);
    await page.click(back);
    await page.waitForSelector(action);
    assert.equal(await page.$('.settle__detail'), null);
    const files = await page.evaluate(() => globalThis.__downloads);
    assert.equal(files.length, 2);
    for (const file of files) assert.match(file, /^stronghold-operations-ROOM-match-2-.*\.json$/);
    await t.test('resuming shows no level, daily or trophy gain and preserves the original result', async () => {
      await page.evaluate(() => globalThis.__MOCK__.setPhase('INFO_CHECK'));
      await page.waitForSelector('.brief');
      await page.evaluate(() => {
        const { setPhase, store } = globalThis.__MOCK__;
        setPhase('RESULT');
        store.patch('match', { result: { ...store.get().match.result, restored: true } });
      });
      await page.waitForSelector('.slv__gain--restored');
      assert.equal(await page.$('.slv__gain--daily'), null);
      assert.equal(await page.$eval('.slv__exp b', el => el.textContent), '0');
      assert.equal(await page.$eval('.splate__gain .num', el => el.textContent), '0');
      await page.click('.settle__next');
      await page.waitForSelector('.tchip--cup');
      assert.deepEqual(await page.$$eval('.tchip--cup .num', els => els.map(el => el.textContent)), Array(4).fill('+0'));
      await page.click('.steam__detail');
      await page.waitForSelector(back);
      assert.equal(await page.$('.rcard__gain'), null);
      assert.deepEqual(await page.evaluate(() => {
        const p = globalThis.__MOCK__.store.get().match.result.players[0];
        return [p.reward, p.trophies];
      }), [425, 5]);
    });
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.stop(); }
  }
});
