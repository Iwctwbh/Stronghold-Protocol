// SP_E2E=1 node --test test/archive-read-order.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHROME, hasChrome, startRealServer } from './e2e/client.mjs';
import { seedReleaseRead } from './helpers/releaseNotes.js';

test('closing the archive or choosing a newer log retires an unfinished import', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 60000,
}, async () => {
  const puppeteer = (await import('puppeteer-core')).default;
  const server = await startRealServer();
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--mute-audio'] });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await seedReleaseRead(page);
    await page.setViewport({ width: 1600, height: 900 });
    await page.goto(server.base, { waitUntil: 'domcontentloaded' });
    const input = '.archive input[type=file]';
    const open = async () => {
      await page.waitForSelector('.title-stats', { visible: true });
      await page.click('.title-stats');
      const button = '[data-testid="stats-archive"]';
      await page.waitForSelector(button, { visible: true });
      await page.click(button);
      await page.waitForSelector(input, { visible: true });
    };
    const state = () => page.evaluate(async () => {
      const { shownVersion } = await import('/js/versions.js');
      const s = globalThis.__SP__.store.get();
      return { replay: s.replayVersion, shown: shownVersion(s) };
    });
    // Hold only the selected File's read; the input event and archive reader are the real ones.
    const choose = (roomCode, version, slow) => page.$eval(input, async (el, roomCode, version, slow) => {
      const log = { roomCode, version, rounds: [{ round: 1, events: [] }], seats: [] };
      const dt = new DataTransfer();
      dt.items.add(new File([JSON.stringify(log)], 'log.json', { type: 'application/json' }));
      el.files = dt.files;
      const file = el.files[0];
      if (slow) {
        const text = await file.text();
        file.text = () => new Promise(resolve => { globalThis.releaseLog = () => resolve(text); });
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, roomCode, version, slow);
    const release = () => page.evaluate(async () => {
      const finish = globalThis.releaseLog;
      delete globalThis.releaseLog;
      finish();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });

    await open();
    const initial = await state();
    await choose('LATE', 'act1autochess', true);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.st-tabs', { hidden: true });
    await release();
    assert.deepEqual(await state(), initial, 'a closed archive cannot change the lobby version');

    await open();
    await choose('SLOW', 'act1autochess', true);
    await choose('FAST', 'act2autochess', false);
    await page.waitForSelector('.archive-bar strong');
    await release();
    assert.match(await page.$eval('.archive-bar strong', el => el.textContent), /FAST/);
    assert.equal((await state()).replay, 'act2autochess');
    assert.deepEqual(errors, []);
  } finally {
    try { await browser?.close(); } finally { await server.stop(); }
  }
});
