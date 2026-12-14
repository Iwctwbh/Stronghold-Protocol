// Resume with the private recovery receipt kept in the browser archive. The server-local save is tried first; when it
// is gone, the browser backup is uploaded in bounded frames and goes through the same validation.

export const RECOVERY_BACKUP_CHUNK = 48 * 1024;

export function recoveryReceipt(value) {
  if (typeof value === 'string' && /^[a-f0-9]{96}$/.test(value)) return { ticket: value, backup: null };
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || typeof value.ticket !== 'string' || !/^[a-f0-9]{96}$/.test(value.ticket)) return null;
  const backup = value.backup;
  if (backup == null) return { ticket: value.ticket, backup: null };
  if (!backup || typeof backup !== 'object' || Array.isArray(backup)
    || !['sp-recovery-backup/2', 'sp-recovery-backup/3'].includes(backup.format)
    || typeof backup.id !== 'string' || !/^[a-f0-9]{32}$/.test(backup.id)
    || !Number.isSafeInteger(backup.size) || backup.size < 28
    || typeof backup.body !== 'string' || !backup.body || backup.body.length > 160 * RECOVERY_BACKUP_CHUNK) return null;
  return { ticket: value.ticket, backup };
}

export function recoveryBackupChunks(backup) {
  if (!backup?.body) throw Error('backup');
  const count = Math.ceil(backup.body.length / RECOVERY_BACKUP_CHUNK);
  if (count < 1 || count > 160) throw Error('backup');
  const chunks = [];
  for (let index = 0; index < count; index++) {
    chunks.push(backup.body.slice(index * RECOVERY_BACKUP_CHUNK, (index + 1) * RECOVERY_BACKUP_CHUNK));
  }
  return chunks;
}

export async function resumeRoom(net, receipt, code = null) {
  const parsed = recoveryReceipt(receipt);
  if (!parsed) throw Error('receipt');
  const target = { ticket: parsed.ticket, ...(code && { code }) };
  try {
    return await net.request('room.resume', target);
  } catch (err) {
    // BAD_TARGET is also the server's “save unavailable” answer. A valid browser backup is the fallback for exactly
    // that case; every other refusal stays visible to the caller.
    if (!parsed.backup || err?.code !== 'BAD_TARGET' || err?.detail !== 'save unavailable') throw err;
  }
  const chunks = recoveryBackupChunks(parsed.backup);
  let reply;
  for (let index = 0; index < chunks.length; index++) {
    // Stay under the ordinary connection budget even on a loopback connection.
    if (index) await new Promise(resolve => setTimeout(resolve, 35));
    reply = await net.request('room.resumeBackup', {
      ...target, ...(parsed.backup.format === 'sp-recovery-backup/3' && { portable: true }), id: parsed.backup.id, count: chunks.length, index, data: chunks[index],
    });
  }
  return reply;
}
