import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spectatorClickWatches } from '../public/js/ui/teamPanel.js';
import { Client, ROOT, hasChrome, startRealServer } from './e2e/client.mjs';

test('the spectator shortcut distinguishes both halves of one shared battlefield', () => {
  const player = { playerId: 'second', fieldId: 'b1' };
  const sides = { first: 'L', second: 'R' };
  const click = (layer, options = {}) => spectatorClickWatches({
    player, watching: 'b1',
    observe: { direct: true, sharedCamera: { sides, layer }, canObserve: () => ({ fieldId: 'b1' }) },
    ...options,
  });
  assert.equal(click('ALL'), true);
  assert.equal(click('L'), true);
  assert.equal(click('R'), false, 'the camera already follows this player');
  assert.equal(click('L', { askedRecently: true }), false, 'the second click of a double-click');
  assert.equal(click('L', { player: { playerId: 'absent', fieldId: 'b1' } }), false);
});

const browser = process.env.SP_E2E === '1' && hasChrome() && existsSync(path.join(ROOT, 'public/assets'));

test('AI room ready key and shared-field avatar keep the same battle and follow the selected player', {
  skip: !browser && 'set SP_E2E=1 with Chrome and public/assets', timeout: 120000,
}, async (t) => {
  const server = await startRealServer({
    fast: { startRound: 'boss', seatPairs: true, combatSpeed: 1 },
    env: { SP_OPERATION_LOG_DIR: 'off' },
  });
  t.after(() => server.stop());
  const client = new Client((await import('puppeteer-core')).default, server.base, 'observer', { w: 1280, h: 720 });
  t.after(() => client.close());
  await client.open();
  await client.enter('Observer');
  const { code } = await client.createCoop();
  const { page } = client;
  await client.hookRequests();
  await page.evaluate(async (code) => {
    const { net } = globalThis.__SP__;
    await net.request('room.spectate', { code });
    await net.request('room.addBot');
    await net.request('room.addBot');
    await net.request('room.start');
  }, code);
  await page.waitForFunction(() => globalThis.__SP__.store.get().match.public?.roundReady
    && document.querySelector('.readybtn') && document.querySelector('.gm-ai-journal select'));
  const round = (await client.st()).round;
  await page.keyboard.press('Space');
  assert.deepEqual(await client.requests('g.spectatorReady'), [['g.spectatorReady', { round, on: true }]]);
  await page.waitForFunction(() => document.querySelector('.gm[data-camera="boss"] .chud__layers')
    && globalThis.__SP__.store.get().match.battle?.watch);
  const { fieldId, battleId, other, name } = await page.evaluate(() => {
    const { battle, field, public: pub } = globalThis.__SP__.store.get().match;
    const current = document.querySelector('.gm-ai-journal select').value;
    const other = field.players.find((id) => id !== current);
    return { fieldId: field.fieldId, battleId: battle.battleId, other, name: pub.players.find((p) => p.playerId === other)?.name };
  });
  assert.ok(other);
  await page.$eval(`.team__row[data-pid="${other}"] .team__btn`, (el) => el.click());
  await page.waitForFunction((id, name) => document.querySelector('.gm-ai-journal select')?.value === id
    && document.querySelector('.chud__layers .vswitch__label')?.textContent.includes(name), {}, other, name);
  const watches = (await client.requests('g.watch')).filter(([, request]) => request.fieldId === fieldId);
  assert.deepEqual(watches, [['g.watch', { fieldId, playerId: other }]]);
  assert.equal(await page.evaluate(() => globalThis.__SP__.store.get().match.battle.battleId), battleId);
});
