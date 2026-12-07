import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botOpsExportSnapshot } from '../../public/js/ui/botOps.js';

test('a live operation export includes archived rounds and keeps the public log immutable', () => {
  const history = [{ round: 1, events: [{ n: 1, seat: 0, kind: 'buy' }] }];
  const events = [{ n: 2, seat: 1, kind: 'move' }];
  const log = { round: 2, history, events };
  const exportedAt = new Date('2026-12-07T10:20:30.000Z');
  const out = botOpsExportSnapshot(log, { exportedAt, roomCode: 'ABCD', version: '0.4.2' });

  assert.deepEqual(out, {
    schema: 'stronghold-ai-operations-v1',
    partial: true,
    exportedAt: '2026-12-07T10:20:30.000Z',
    roomCode: 'ABCD',
    version: '0.4.2',
    rounds: [
      { round: 1, events: [{ n: 1, seat: 0, kind: 'buy' }] },
      { round: 2, events: [{ n: 2, seat: 1, kind: 'move' }] },
    ],
  });
  assert.equal(log.history, history);
  assert.equal(log.events, events);
  assert.equal(log.round, 2);
});
