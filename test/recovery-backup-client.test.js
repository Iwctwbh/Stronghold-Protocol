import test from 'node:test';
import assert from 'node:assert/strict';
import { recoveryBackupChunks, recoveryReceipt, resumeRoom } from '../public/js/recoveryBackup.js';

const receipt = {
  ticket: 'a'.repeat(96),
  backup: { format: 'sp-recovery-backup/2', id: 'b'.repeat(32), size: 42, body: 'A'.repeat(70) },
};

test('recovery receipt accepts the legacy ticket and the sealed backup form', () => {
  assert.deepEqual(recoveryReceipt(receipt.ticket), { ticket: receipt.ticket, backup: null });
  assert.deepEqual(recoveryReceipt(receipt), receipt);
  assert.equal(recoveryReceipt({ ...receipt, backup: { ...receipt.backup, format: 'sp-recovery-backup/1' } }), null);
});

test('recovery chunks preserve the encrypted body and stay below the wire limit', () => {
  const chunks = recoveryBackupChunks(receipt.backup);
  assert.equal(chunks.join(''), receipt.backup.body);
  assert.ok(chunks.every(chunk => chunk.length <= 48 * 1024));
});

test('resumeRoom falls back to chunk upload only when the server save is unavailable', async () => {
  const calls = [];
  const net = {
    request(t, fields) {
      calls.push({ t, fields });
      if (t === 'room.resume') return Promise.reject(Object.assign(Error('missing'),
        { code: 'BAD_TARGET', detail: 'save unavailable' }));
      return Promise.resolve({ t: 'ok' });
    },
  };
  await resumeRoom(net, receipt, 'ABCD');
  assert.deepEqual(calls.map(call => call.t), ['room.resume', 'room.resumeBackup']);
  assert.equal(calls[1].fields.ticket, receipt.ticket);
  assert.equal(calls[1].fields.code, 'ABCD');
  assert.equal(calls[1].fields.id, receipt.backup.id);
  assert.equal(calls[1].fields.data, receipt.backup.body);
});

test('resumeRoom keeps non-recovery refusals and does not upload', async () => {
  let uploads = 0;
  const refusal = Object.assign(Error('running'), { code: 'ROOM_STARTED' });
  const net = {
    request(t) {
      if (t === 'room.resumeBackup') uploads++;
      return Promise.reject(refusal);
    },
  };
  await assert.rejects(resumeRoom(net, receipt), refusal);
  assert.equal(uploads, 0);
});

test('a legacy ticket-only receipt keeps the direct resume path', async () => {
  const calls = [];
  const net = { request(t, fields) { calls.push({ t, fields }); return Promise.resolve({ t: 'ok' }); } };
  await resumeRoom(net, receipt.ticket);
  assert.deepEqual(calls, [{ t: 'room.resume', fields: { ticket: receipt.ticket } }]);
});
