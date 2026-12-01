import { test } from 'node:test';
import assert from 'node:assert/strict';
import { journalDownload } from '../../public/js/ui/operationJournal.js';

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
