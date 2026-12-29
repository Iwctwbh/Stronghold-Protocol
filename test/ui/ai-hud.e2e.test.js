// SP_E2E=1 CHROME_PATH=… : real human setup, four-bot room, browser folder import and spectator HUD.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { LOBBY_DEFAULT_VERSION } from '../../shared/versions.js';
import { Client, ROOT, hasChrome, problemsOf, startRealServer } from '../e2e/client.mjs';

test('human setup and prep: the export button leaves the original controls usable on a phone', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 120000,
}, async () => {
  const srv = await startRealServer({ env: { SP_VERSIONS: 'all', SP_VERSION_DEFAULT: null } });
  const host = new Client((await import('puppeteer-core')).default, srv.base, 'player', {
    prefix: 'human-hud', w: 1440, h: 810, lobbyVersion: LOBBY_DEFAULT_VERSION,
  });
  try {
    await host.open();
    await host.enter('阿米娅');
    await host.createCoop();
    const { page } = host;
    assert.equal(await page.evaluate(() => globalThis.__SP__.store.get().room.version), LOBBY_DEFAULT_VERSION);
    await host.click('.rs-go');
    await page.setViewport({ width: 640, height: 360 });
    async function check(phase, control) {
      await page.waitForFunction((p, sel) => globalThis.__SP__.store.get().match?.public?.phase === p
        && document.querySelector(sel) && document.querySelector('[data-testid="journal-export"]'), {}, phase, control);
      await page.evaluate(() => document.fonts.ready);
      const result = await page.evaluate(() => {
        const buttons = document.querySelectorAll('[data-testid="journal-export"]');
        const btn = buttons[0];
        const r = btn.getBoundingClientRect();
        const selectors = '.brief-reroll__text,.brief-reroll__actions,.draft-order__tip,.diy-check__hint,.brief-go,.brief-ready,.readybtn';
        const overlaps = [...document.querySelectorAll(selectors)].filter(el => {
          const b = el.getBoundingClientRect();
          return b.width && b.height && r.left < b.right && b.left < r.right && r.top < b.bottom && b.top < r.bottom;
        }).map(el => el.className);
        return {
          count: buttons.length, ai: !!document.querySelector('.gm-ai-journal'), overlaps,
          hit: btn.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)),
        };
      });
      assert.deepEqual(result, { count: 1, ai: false, overlaps: [], hit: true }, phase);
    }
    await check('INFO_CHECK', '.brief-go');
    await host.click('.brief-go');
    await check('BAND_DRAFT', '.dband:not(.is-taken)');
    await host.click('.dband:not(.is-taken)');
    await host.click('.draft-detail__btns .btn--primary');
    await check('CUSTOM_CHECK', '[data-testid="diy-check-confirm"]');
    await host.click('[data-testid="diy-check-confirm"]');
    await check('PREP', '.readybtn');
    await host.click('.readybtn');
    await page.waitForFunction(() => globalThis.__SP__.store.get().match.public.phase === 'COMBAT');
    assert.deepEqual(problemsOf([host]), []);
  } finally {
    await host.close();
    await srv.stop();
  }
});

test('scouting an AI on a phone leaves the entire return-to-board button uncovered', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 120000,
}, async () => {
  const srv = await startRealServer({ env: { SP_VERSIONS: 'all', SP_VERSION_DEFAULT: null } });
  const host = new Client((await import('puppeteer-core')).default, srv.base, 'host', {
    prefix: 'scout-ai', w: 1280, h: 720, lobbyVersion: LOBBY_DEFAULT_VERSION,
  });
  try {
    await host.open();
    await host.enter('阿米娅');
    await host.createCoop();
    const { page } = host;
    for (let i = 1; i <= 2; i++) {
      await host.click('.rseat__add');
      await page.waitForFunction(n => document.querySelectorAll('.rseat-ai select').length === n, {}, i);
    }
    await host.click('.rs-go');
    await host.click('.brief-go');
    await page.waitForFunction(() => {
      const s = globalThis.__SP__.store.get();
      return s.match?.public?.draft?.turn === s.me.playerId;
    });
    await host.click('.dband:not(.is-taken)');
    await host.click('.draft-detail__btns .btn--primary');
    await host.click('[data-testid="diy-check-confirm"]');
    await page.waitForSelector('.readybtn');
    await page.waitForFunction(() => globalThis.__SP__.store.get().match.public.players.some(p => p.isBot && p.ready));
    const bot = await page.evaluate(() => globalThis.__SP__.store.get().match.public.players.find(p => p.isBot && p.ready).playerId);
    await host.click(`.team__row[data-pid="${bot}"] .team__btn`);
    await page.waitForSelector('.team__ob, .gm__watching button');
    if (await page.$('.team__ob')) await host.click('.team__ob');
    await page.waitForSelector('.gm__watching button');
    await page.waitForSelector('.gm-ai-journal ol li');
    for (const [width, height] of [[1280, 720], [640, 360], [568, 320]]) {
      await page.setViewport({ width, height });
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(w => innerWidth === w, {}, width);
      // The team flyout stays open after 前往查看. Its last column used to be
      // entirely under the journal, including the strategy magnifiers.
      await page.waitForFunction(() => {
        const buttons = [...document.querySelectorAll('.team.has-fly button.team__fly-band')];
        return buttons.length === 3 && buttons.every(el => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
        });
      }, { timeout: 6000 });
      const state = await page.evaluate(() => {
        const journal = document.querySelector('.gm-ai-journal').getBoundingClientRect();
        const bar = document.querySelector('.gm__watching').getBoundingClientRect();
        const list = document.querySelector('.gm-ai-journal ol').getBoundingClientRect();
        const grip = document.querySelector('.gm-journal-resize').getBoundingClientRect();
        const event = document.querySelector('.gm-ai-journal ol > li').getBoundingClientRect();
        return {
          overlap: journal.left < bar.right && journal.right > bar.left && journal.top < bar.bottom && journal.bottom > bar.top,
          readable: Math.min(list.bottom, journal.bottom) - list.top >= 30 && event.left >= grip.right,
        };
      });
      assert.deepEqual(state, { overlap: false, readable: true }, width + 'px');
    }
    await host.click('button.team__fly-band');
    await page.waitForSelector('.team__fly-bandpop', { visible: true });
    await host.click('.team__fly-bandpop__close');
    await host.click('.gm__watching button');
    await page.waitForFunction(() => !document.querySelector('.gm__watching, .gm-ai-journal'));
    assert.deepEqual(problemsOf([host]), []);
  } finally {
    await host.close();
    await srv.stop();
  }
});

test('two strategy folders, four bots, switching seats, resizing the journal and starting combat', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 150000,
}, async () => {
  // The first wave may also lead to a joint defense. Accelerate combat only, keeping the real prep and journal flow.
  const srv = await startRealServer({ fast: { timerScale: 1, combatSpeed: 8 }, env: { SP_VERSIONS: 'all' } });
  const host = new Client((await import('puppeteer-core')).default, srv.base, 'host', { prefix: 'ai-hud', w: 1440, h: 810 });
  try {
    await host.open();
    await host.enter('凯尔希');
    await host.createCoop();
    const { page } = host;
    await host.click('[data-testid="room-spectate"]');
    await host.click('.modal__actions button', '转为观战');
    await page.waitForFunction(() => globalThis.__SP__.store.get().room.spectators.length === 1);
    for (let i = 1; i <= 4; i++) {
      await host.click('.rseat__add');
      await page.waitForFunction(n => document.querySelectorAll('.rseat-ai select').length === n, {}, i);
    }
    for (const [i, folder] of ['client-ai', 'client-ai-shop'].entries()) {
      const file = await page.$('.rs-bot-import input[webkitdirectory]');
      await file.uploadFile(path.join(ROOT, 'docs/examples', folder));
      await page.waitForFunction(n => globalThis.__SP__.store.get().room.ai.packages.length === n, { timeout: 15000 }, i + 1);
    }
    const builds = await page.$eval('.rseat-ai select', el => [...el.options].filter(o => o.text.includes('Example')).map(o => o.value));
    assert.equal(builds.length, 2);
    for (const [i, seat] of (await page.$$('.rseat-ai select')).entries()) {
      await seat.select(builds[i % 2]);
      await page.waitForFunction(n => globalThis.__SP__.store.get().room.ai.assignments[n]?.accepted, {}, i);
    }
    await host.click('.rs-go');
    await page.waitForFunction(() => globalThis.__SP__.store.get().match?.public?.phase === 'PREP'
      && document.querySelector('.gm-ai-journal header select')?.options.length === 4, { timeout: 60000 });
    const select = '.gm-ai-journal header select';
    const [previous, next] = await page.$eval(select, el => [el.value, [...el.options].find(o => o.value !== el.value).value]);
    await page.select(select, next);
    await page.waitForFunction((sel, id) => document.querySelector(sel)?.value === id
      && document.querySelector('.gm__watching')?.textContent.includes(document.querySelector(sel).selectedOptions[0].text), {}, select, next);
    assert.notEqual(previous, next);
    assert.match(await page.$eval('.gm-journal-strategy', el => el.textContent), /Example/);
    // The grip moves while the first operations fill the list and as the header changes seats.
    await page.waitForFunction(() => document.querySelector('.gm-ai-journal ol li')
      && document.querySelector('.gm-ai-journal').getBoundingClientRect().height > 150);
    const drag = async (selector, dx, dy) => {
      const r = await (await page.$(selector)).boundingBox();
      await page.mouse.move(r.x + 12, r.y + 10);
      await page.mouse.down();
      await page.mouse.move(r.x + 12 + dx, r.y + 10 + dy, { steps: 5 });
      await page.mouse.up();
    };
    await drag('.gm-ai-journal header', -120, 20);
    await page.waitForFunction(() => document.querySelector('.gm-ai-journal')?.getBoundingClientRect().left < 1050);
    await drag('.gm-journal-resize', -60, 20);
    await page.waitForFunction(() => document.querySelector('.gm-ai-journal')?.getBoundingClientRect().width > 340);
    const box = () => page.$eval('.gm-ai-journal', el => {
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height];
    });
    const resized = await box();
    await host.click('.gm-journal-fold');
    await page.waitForSelector('.gm-journal-fold[aria-expanded="false"]');
    assert.ok((await box())[3] < 60);
    await host.click('.gm-journal-fold');
    await page.waitForSelector('.gm-journal-fold[aria-expanded="true"]');
    assert.deepEqual(await box(), resized);
    assert.equal(await page.$eval(select, el => el.value), next);
    await page.setViewport({ width: 640, height: 360 });
    await page.waitForFunction(() => {
      const r = document.querySelector('.gm-ai-journal')?.getBoundingClientRect();
      const ready = document.querySelector('.readybtn')?.getBoundingClientRect();
      return r && ready && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.top >= ready.bottom;
    }, { timeout: 15000, polling: 100 });
    for (const selector of [select, '.gm-journal-resize', '.readybtn', '[data-testid="journal-export"]']) {
      assert.ok(await page.$eval(selector, el => {
        const b = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2));
      }), selector);
    }
    await host.click('.readybtn');
    await page.waitForFunction(() => globalThis.__SP__.store.get().match.public.phase === 'COMBAT', { timeout: 30000 });
    // Real R2 history adds a third navigation button. Even on a short phone it must leave room for the R1 events.
    await page.waitForFunction(() => {
      const pub = globalThis.__SP__.store.get().match.public;
      return pub?.round === 2 && pub.phase === 'PREP' && document.querySelector('.gm-journal-step:enabled');
    }, { timeout: 60000 });
    await page.setViewport({ width: 568, height: 320 });
    await host.click('.gm-journal-step[aria-label="上一回合"]');
    await page.waitForSelector('.gm-journal-current');
    assert.equal(await page.$eval('.gm-ai-journal nav b', el => el.textContent), 'R1');
    assert.ok(await page.$eval('.gm-ai-journal', el => {
      const list = el.querySelector('ol').getBoundingClientRect();
      return el.querySelector('ol > li') && Math.min(list.bottom, el.getBoundingClientRect().bottom) - list.top >= 30;
    }));
    await host.click('.gm-journal-current');
    await page.waitForFunction(() => document.querySelector('.gm-ai-journal nav b')?.textContent === 'R2');
    assert.deepEqual(problemsOf([host]), []);
  } finally {
    await host.close();
    await srv.stop();
  }
});
