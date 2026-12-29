import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PHASE } from '../../shared/constants.js';
import { eventLabel, journalBotOptions, journalDownload } from '../../public/js/ui/operationJournal.js';
import { phaseTotalSeconds, spectatorReadyGate } from '../../public/js/ui/gameLogic/phases.js';
import { botLabel } from '../../public/js/browserBots.js';

test('the journal labels setup, client fallback, equipment and rewards', () => {
  for (const [kind, message] of [
    ['g.infoReady', '确认本局信息'], ['g.bandSkip', '跳过选择'], ['g.diyBring', '选择自编'],
    ['clientFallback', '使用服务器后备策略'], ['g.move', '移动干员'], ['other', 'other'],
  ]) assert.equal(eventLabel({ kind }), message);
  assert.equal(eventLabel({ kind: 'equip', outcome: 'merged' }), '合成道具');
  assert.equal(eventLabel({ kind: 'g.spectatorReady', action: { on: false } }), '取消准备');
  assert.equal(eventLabel({ kind: 'g.ready', action: { ready: false } }), '取消准备');
  assert.equal(eventLabel({ kind: 'freeze', frozen: false }), '解冻');
  assert.equal(eventLabel({ kind: 'reward', enemyKey: 'x' }), '选择悬赏敌人');
  assert.equal(eventLabel({ kind: 'reward', source: 'draft', item: true }), '选择机变道具');
  assert.equal(botLabel({ name: 'Example 2.1 preview', version: '2.1' }), 'Example 2.1 preview');
  assert.equal(botLabel({ name: 'Example 2.11', version: '2.1' }), 'Example 2.11 2.1');
});

test('a download keeps the snapshot time separate from export time and cannot inject path components', () => {
  const log = Object.freeze({ roomCode: 'demo', matchNo: 3, serverVersion: '0.4.2', snapshotAt: '2026-12-29T10:00:01.002Z', partial: true });
  const now = new Date('2026-12-29T10:00:02.003Z');
  const { filename, snapshot } = journalDownload(log, now);
  assert.equal(filename, 'stronghold-operations-DEMO-match-3-v0.4.2-2026-12-29T10-00-02.003Z-partial.json');
  assert.deepEqual(snapshot, { ...log, exportedAt: now.toISOString() });
  for (const roomCode of [null, 21, '../ROOM', undefined]) {
    const complete = journalDownload({ roomCode, serverVersion: 'a/b', matchNo: -1 }, now);
    assert.equal(complete.filename, 'stronghold-operations-LOCAL-match-1-2026-12-29T10-00-02.003Z.json');
  }
});

test('only the active AI seats can be selected, preserving roster order', () => {
  const players = [
    { playerId: 'B', isBot: true }, { playerId: 'H' }, null, { playerId: 'gone', isBot: true, status: 'left' },
    { playerId: 'out', isBot: true, alive: false }, { playerId: 'A', isBot: true },
  ];
  assert.deepEqual(journalBotOptions(players).map((p) => p.playerId), ['B', 'A']);
  assert.deepEqual(journalBotOptions(null), []);
});

test('the spectator control only accepts its current prep round and counts the designated observers', () => {
  const roundReady = { round: 2, controllers: ['a', 'b'], ready: ['b'] };
  const pub = { phase: PHASE.PREP, round: 2, roundReady };
  assert.deepEqual(spectatorReadyGate(pub, 'a'), { round: 2, ready: false, count: 1, total: 2 });
  assert.equal(spectatorReadyGate(pub, 'b').ready, true);
  assert.equal(spectatorReadyGate(pub, 'c'), null);
  for (const update of [{ round: 3 }, { phase: PHASE.COMBAT }, { roundReady: null }, { roundReady: { round: 2 } }]) {
    assert.equal(spectatorReadyGate({ ...pub, ...update }, 'a'), null);
  }
});

test('scaled decisions provide the full countdown length while a regular phase keeps its configured total', () => {
  const pub = { phase: PHASE.INFO_CHECK };
  const config = { timers: { infoCheck: 25 } };
  assert.equal(phaseTotalSeconds(pub, config), 25);
  assert.equal(phaseTotalSeconds({ ...pub, decisionTotalSeconds: 2500 }, config), 2500);
  assert.equal(phaseTotalSeconds({ ...pub, decisionTotalSeconds: -1 }, config), 25);
});
