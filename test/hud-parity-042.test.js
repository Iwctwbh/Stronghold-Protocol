// SP_E2E=1 CHROME_PATH=… node --test test/hud-parity-042.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHROME, hasChrome } from './e2e/client.mjs';

const chrome = { skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 90000 };

async function gamePage(t) {
  const { startServer } = await import('../server/index.js');
  const puppeteer = (await import('puppeteer-core')).default;
  const srv = await startServer({ port: 0, host: '127.0.0.1', quiet: true });
  t.after(() => srv.close());
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setBypassServiceWorker(true);
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  return { srv, page };
}

test('AI log export preserves toolbar, shop and camera geometry and stays clickable when scouting', chrome, async (t) => {
  const { srv, page } = await gamePage(t);
  async function check(label) {
    const result = await page.evaluate(async () => {
      const { hudBands } = await import('/js/ui/fieldHost.js');
      const tools = document.querySelector('.gm-journal-control--corner');
      const button = tools.querySelector('button');
      const native = [...document.querySelectorAll('.gm__corner, .gm__corner > button, .ewheel__btn, .readybtn, [data-shop-slot]')];
      const shop = !!document.querySelector('.shopbar');
      const read = async () => {
        // The shop refits in a ResizeObserver after the toolbar changes size.
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return {
          boxes: native.map(el => el.getBoundingClientRect().toJSON()),
          bands: hudBands('prep', { width: innerWidth, height: innerHeight }, { shop }),
        };
      };
      await document.fonts.ready;
      const shown = await read();
      const r = button.getBoundingClientRect();
      const gear = document.querySelector('.gm__guide');
      const size = el => [el.clientWidth, el.clientHeight, el.querySelector('.icon').getBoundingClientRect().width];
      const hit = button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      const collisions = [...document.querySelectorAll('.gm__corner > button, .ewheel__btn, .team__btn, .team__fly-bg, .gtop__exit, .shopbar__row, .gm__watching')].filter(el => {
        const b = el.getBoundingClientRect();
        return r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top;
      }).map(el => el.className);
      tools.style.display = 'none';
      const baseline = await read();
      tools.style.removeProperty('display');
      return { shown, baseline, hit, collisions, native: button.matches('.gm__gear'), icon: size(button), guide: size(gear) };
    });
    assert.deepEqual(result.shown, result.baseline, label);
    assert.equal(result.native, false, label);
    assert.deepEqual(result.icon, result.guide, label);
    assert.ok(result.hit, label);
    assert.deepEqual(result.collisions, [], label);
  }

  for (const [width, height] of [[1440, 810], [844, 390], [640, 360], [568, 320]]) {
    const touch = width <= 844;
    await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    await page.goto(srv.url + '/dev/game-mock.html?shot=1&render=fallback&phase=PREP&version=regulation');
    await page.waitForSelector('.shopbar [data-shop-slot]', { visible: true });
    await check(width + 'px');
    if (width === 640) {
      await page.evaluate(async () => (await import('/js/ui/settings.js')).updateSettings({ combatMetrics: true }));
      await page.waitForSelector('.gm__metrics');
      await check('with combat statistics');
      await page.evaluate(async () => (await import('/js/ui/settings.js')).updateSettings({ combatMetrics: false }));
    }
    if (width !== 568) {
      if (touch) await page.tap('.funds__collapse');
      else await page.click('.funds__collapse');
      await page.waitForSelector('.gm.is-collapsed .shopbar-tab');
      await check(width + 'px folded');
    }
    if (width <= 640) {
      await page.evaluate(async () => (await import('/js/ui/settings.js')).updateSettings({ textSize: 'xl' }));
      await page.tap('.team__row:not(.is-self) .team__btn');
      await page.waitForSelector('.gm__watching');
      await page.waitForSelector('.team__fly-bg');
      await check(width + 'px scouting');
      await page.tap('.gm-journal-control--corner button');
      await page.waitForFunction(() => globalThis.__MOCK__.S().requests.some(([type]) => type === 'g.botOpsExport'), { timeout: 3000 });
    }
  }
});

test('a left reward panel leaves Export clickable through pointer release and restores its position on close', chrome, async (t) => {
  const { srv, page } = await gamePage(t);
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const journal = '.gm-journal-control--corner [data-testid="journal-export"]';
  const center = () => page.$eval(journal, el => {
    const r = el.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  });
  for (const [width, height, ui, touch, metrics] of [
    [568, 320, 100, true, false], [568, 320, 100, false, false],
    [640, 360, 75, true, false], [640, 360, 75, true, true],
  ]) {
    const press = selector => touch ? page.tap(selector) : page.click(selector);
    await page.setViewport({ width, height, isMobile: touch, hasTouch: touch });
    const prefs = await page.evaluateOnNewDocument((ui, combatMetrics) => {
      localStorage.setItem('sp.pref.screenFit', JSON.stringify({ ui }));
      localStorage.setItem('sp.pref.settings', JSON.stringify({ combatMetrics, textSize: 'sm' }));
    }, ui, metrics);
    await page.goto(srv.url + '/dev/game-mock.html?shot=1&render=fallback&phase=PREP&variant=reward&version=covenant');
    await page.removeScriptToEvaluateOnNewDocument(prefs.identifier);
    await page.waitForSelector('.shopbar__rwcards .scard');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForFunction(ui => getComputedStyle(document.documentElement).fontSize === (40 * ui / 100) + 'px', { timeout: 3000 }, ui);
    if (metrics) await page.waitForSelector('.gm__metrics');
    await settle();
    const initial = await center();
    await press('.shopbar__rwcards .scard');
    await page.waitForSelector('.gm.has-left-detail .dpanel');
    await settle();
    const blocked = await page.$eval(journal, el => {
      const r = el.getBoundingClientRect();
      const buttons = document.querySelectorAll('.gtop__exit, .team__btn, .gm__corner > button, .dpanel, .shopbar__row');
      return [...buttons].filter(button => {
        const b = button.getBoundingClientRect();
        return r.left < b.right && r.top < b.bottom && r.right > b.left && r.bottom > b.top;
      }).map(button => button.className);
    });
    assert.deepEqual(blocked, [], width + 'px at ' + ui + '%');
    // The screen-wide pointerdown handler used to dismiss the panel and move Export before click.
    const point = await center();
    if (touch) await page.touchscreen.touchStart(...point);
    else { await page.mouse.move(...point); await page.mouse.down(); }
    await settle();
    assert.deepEqual(await center(), point);
    if (touch) await page.touchscreen.touchEnd();
    else await page.mouse.up();
    await page.waitForFunction(() => globalThis.__MOCK__.S().requests.some(([type]) => type === 'g.botOpsExport'), { timeout: 3000 });
    if (metrics) {
      // No room for an error message above the button. It must not cover Exit or intercept a retry.
      await page.evaluate(async () => {
        const { net } = await import('/js/net.js');
        const request = net.request;
        net.request = (type, args) => {
          if (type !== 'g.botOpsExport') return request(type, args);
          net.request = request;
          return Promise.reject(new Error('offline'));
        };
      });
      await press(journal);
      const message = await page.waitForSelector('.gm-journal-control--corner [role="status"]', { timeout: 3000 });
      assert.ok(await message.evaluate(el => el.getBoundingClientRect().top >= document.querySelector('.gtop__exit').getBoundingClientRect().bottom));
      await press(journal);
      await page.waitForFunction(() => globalThis.__MOCK__.S().requests.filter(([type]) => type === 'g.botOpsExport').length === 2, { timeout: 3000 });
    }
    // Measure the first layout, too. The reduced-motion stylesheet otherwise carries
    // the fixed panel offset into the toolbar's absolute coordinates for one frame.
    if (metrics) await page.evaluate(selector => {
      const gm = document.querySelector('.gm');
      const observer = new MutationObserver(() => {
        if (gm.classList.contains('has-left-detail')) return;
        observer.disconnect();
        const r = document.querySelector(selector).getBoundingClientRect();
        globalThis.__firstExportCenter = [r.x + r.width / 2, r.y + r.height / 2];
      });
      observer.observe(gm, { attributes: true, attributeFilter: ['class'] });
    }, journal);
    await press('.dpanel__close');
    await page.waitForSelector('.gm:not(.has-left-detail)');
    if (metrics) assert.deepEqual(await page.evaluate(() => globalThis.__firstExportCenter), initial);
    await settle();
    assert.deepEqual(await center(), initial);
  }
});
