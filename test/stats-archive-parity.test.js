// SP_E2E=1 CHROME_PATH=… node --test test/stats-archive-parity.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHROME, hasChrome, startRealServer } from './e2e/client.mjs';
import { seedReleaseRead } from './helpers/releaseNotes.js';

test('local saves stay outside the four statistics tabs and work without a version filter or match history', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 60000,
}, async () => {
  const puppeteer = (await import('puppeteer-core')).default;
  const server = await startRealServer({ env: { SP_VERSIONS: 'act2autochess' } });
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox', '--mute-audio'] });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await seedReleaseRead(page);
    await page.setViewport({ width: 568, height: 320, isMobile: true, hasTouch: true });
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
    await page.evaluateOnNewDocument(() => localStorage.setItem('sp.pref.lang', JSON.stringify('en')));
    await page.goto(server.base + '/', { waitUntil: 'domcontentloaded' });
    const entry = '[data-testid="stats-archive"]';
    const openStats = async () => {
      await page.waitForSelector('.title-stats', { visible: true });
      await page.click('.title-stats');
      await page.waitForSelector(entry, { visible: true });
      assert.equal(await page.$('.st-verfilter'), null);
      assert.deepEqual(await page.$$eval('.st-tabs button', buttons => buttons.map(b => b.dataset.tab)),
        ['overview', 'bands', 'totals', 'history']);
      assert.ok(await page.$eval(entry, b => {
        const r = b.getBoundingClientRect();
        return !b.closest('.st-tabs') && r.left >= 0 && r.right <= innerWidth
          && b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }));
    };
    await openStats();
    await page.click('.st-tab[data-tab=bands]');
    await page.click(entry);
    await page.waitForSelector('.archive input[type=file]', { visible: true });
    assert.ok(await page.$eval('.st-top__right', el => el.hidden));
    await page.click(entry);
    await page.waitForSelector('.st-body[data-tab=bands]');
    assert.equal(await page.$('.archive'), null);
    assert.ok(await page.$eval('.st-top__right', el => !el.hidden));

    // A browser that got a recovery receipt but no final result still has a save after reload.
    await page.evaluate(async () => {
      const { attachArchive, listArchives } = await import('/js/localArchive.js');
      const handlers = new Map();
      attachArchive({ on: (key, listener) => handlers.set(key, listener) }, () => {});
      handlers.get('m.receipt')({ code: 'SAVE', round: 1, boundary: 'open', ticket: 'fixture',
        matchNo: 1, version: 'act2autochess', startedAt: '2026-11-03T12:00:00Z' });
      if (!(await listArchives()).length) throw Error('missing archive fixture');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await openStats();
    await page.click(entry);
    await page.waitForSelector('.archive-bar strong');
    assert.match(await page.$eval('.archive-bar strong', el => el.textContent), /SAVE/);
    await page.click('.archive-bar strong ~ button');
    await page.waitForFunction(() => !!globalThis.__SP__.store.get().replayVersion);
    await page.click('.st-tab[data-tab=overview]');
    await page.waitForFunction(() => !globalThis.__SP__.store.get().replayVersion && !document.querySelector('.archive'));
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.stop(); }
  }
});
