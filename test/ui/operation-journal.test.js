import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventLabel, journalBotOptions, journalDownload } from '../../public/js/ui/operationJournal.js';
import { botLabel } from '../../public/js/browserBots.js';

test('setup actions have readable labels in the journal and local archive', () => {
  assert.equal(eventLabel({ kind: 'g.infoReady' }), '确认本局信息');
  assert.equal(eventLabel({ kind: 'g.bandSkip' }), '跳过选择');
  assert.equal(eventLabel({ kind: 'g.diyBring' }), '选择自编');
});

test('strategy names show the actual package version once in the room and journal', () => {
  assert.equal(botLabel({ name: 'Demo 2.6.21 preview', version: '2.6.21' }), 'Demo 2.6.21 preview');
  assert.equal(botLabel({ name: 'Demo 2.6.21', version: '2.6.2' }), 'Demo 2.6.21 2.6.2');
});

test('journal downloads name the room, game and UTC timestamp and preserve the server timestamp', () => {
  const log = { roomCode: 'abcd', matchNo: 2, serverVersion: '0.4.1', partial: true,
    snapshotAt: '2026-12-01T11:02:02.003Z' };
  const out = journalDownload(log, new Date('2026-12-01T11:02:03.004Z'));
  assert.equal(out.filename, 'stronghold-operations-ABCD-match-2-v0.4.1-2026-12-01T11-02-03.004Z-partial.json');
  assert.equal(out.snapshot.exportedAt, '2026-12-01T11:02:03.004Z');
  assert.equal(out.snapshot.snapshotAt, log.snapshotAt);
  assert.equal(log.exportedAt, undefined);
  assert.ok(!journalDownload({ ...log, partial: false }, new Date(0)).filename.includes('-partial'));
});

test('the AI selector lists only active AI seats in roster order', () => {
  const bots = [
    { playerId: 'ai_1', name: '华法琳', isBot: true },
    { playerId: 'p_2', name: '博士', isBot: false },
    { playerId: 'ai_3', name: '阿米娅', isBot: true, alive: false },
    { playerId: 'ai_4', name: '惊蛰', isBot: true, status: 'left' },
    { playerId: 'ai_5', name: '杜宾', isBot: true },
  ];
  assert.deepEqual(journalBotOptions(bots).map((p) => p.playerId), ['ai_1', 'ai_5']);
  assert.deepEqual(journalBotOptions(null), []);
});
