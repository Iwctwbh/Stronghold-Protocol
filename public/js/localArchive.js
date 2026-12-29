import { mergeArchive } from '../../shared/archive.js';
export { mergeArchive };
// Separate private receipts and their whole-room backup from shareable logs. Store incoming deltas rather than
// rewriting a multi-MB log per action; a receipt alone still creates a resumable local archive row.
export const archiveKey = log => JSON.stringify([log.roomCode, log.matchNo, log.startedAt]);
let db;
function open() {
  if (!db) db = new Promise((resolve, reject) => {
    const req = indexedDB.open('sp-match-archive', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('index', { keyPath: 'id' });
      req.result.createObjectStore('chunks', { autoIncrement: true }).createIndex('match', 'id');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return db;
}

async function access(action, mode = 'readonly') {
  const connection = await open();
  return new Promise((resolve, reject) => {
    const tx = connection.transaction(['index', 'chunks'], mode);
    const result = action(tx.objectStore('index'), tx.objectStore('chunks'));
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error);
  });
}

function remove(index, chunks, id) {
  index.delete(id);
  const req = chunks.index('match').getAllKeys(id);
  req.onsuccess = () => { for (const key of req.result) chunks.delete(key); };
}

export const deleteArchive = id => access((index, chunks) => remove(index, chunks, id), 'readwrite');
export async function listArchives() {
  const rows = await access(index => index.getAll());
  for (const row of rows) delete row.receiptKeys;
  return rows.sort((a, b) => b.time - a.time);
}
export const loadArchive = async id => mergeArchive(await access((_, chunks) => chunks.index('match').getAll(id)));

// Receipt fields are JSON values. Compare the backup body directly to avoid serializing it twice.
function sameReceipt(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && sameReceipt(a[k], b[k]));
}

// A reconnect resends the seat's entire receipt history. Keep only numeric chunk keys in the
// index and compare with the latest receipt at this boundary, in the same write transaction.
// A replacement (even A → B → A) must still append in order. Older rows may have no keys.
function saveReceipt(chunks, row, receipt, commit) {
  const slot = receipt.round + ':' + receipt.boundary;
  const previous = row.receiptKeys?.[slot];
  function append() {
    const add = chunks.add({ id: row.id, receipt });
    add.onsuccess = () => {
      (row.receiptKeys ??= {})[slot] = add.result;
      commit();
    };
  }
  if (!Number.isSafeInteger(previous)) return append();
  const read = chunks.get(previous);
  read.onsuccess = () => {
    const prior = read.result;
    if (prior?.id === row.id && sameReceipt(prior.receipt, receipt)) return;
    append();
  };
}

export function attachArchive(net, warn) {
  let id, warned = false;
  const identity = new Map();
  function save(part) {
    if (part.log) {
      id = archiveKey(part.log);
      identity.set(part.log.roomCode + ':' + part.log.matchNo, id);
      if (identity.size > 10) identity.delete(identity.keys().next().value);
    }
    const receiptId = part.receipt?.code && Number.isSafeInteger(part.receipt.matchNo)
      ? archiveKey({ roomCode: part.receipt.code, matchNo: part.receipt.matchNo,
        startedAt: part.receipt.startedAt || new Date().toISOString() })
      : null;
    const key = part.receipt?.code
      ? part.receipt.startedAt ? receiptId : identity.get(part.receipt.code + ':' + part.receipt.matchNo) || receiptId
      : id;
    if (!key) return;
    access((index, chunks) => {
      const req = index.get(key);
      req.onsuccess = () => {
        const prev = req.result;
        const log = part.log;
        if (!prev && !log && !part.receipt) return;
        let row = log ? { id: key, time: Date.parse(log.startedAt), code: log.roomCode, version: log.version,
          partial: !!log.partial, round: log.rounds.at(-1)?.round, seats: log.seats, restored: log.restored,
          receiptKeys: prev?.receiptKeys } : prev;
        // An earlier replacement still gets saved below. The newest receipt may be a duplicate
        // on reconnect, so it won't write the index again to advance the displayed round.
        if (part.receipt && (!row || (row.recoveryOnly && part.receipt.round >= (row.round ?? 0)))) {
          const receipt = part.receipt;
          row = { ...row, id: key, time: Date.parse(receipt.startedAt) || row?.time || Date.now(), code: receipt.code,
            version: receipt.version, partial: true, round: receipt.round, seats: [], recoveryOnly: true };
        }
        if (part.reason && row?.partial) row.reason = part.reason;
        function commit() {
          index.put(row);
          if (prev) return;
          const all = index.getAll();
          all.onsuccess = () => {
            for (const old of all.result.sort((a, b) => b.time - a.time).slice(10)) remove(index, chunks, old.id);
          };
        }
        if (part.receipt) return saveReceipt(chunks, row, part.receipt, commit);
        chunks.add({ id: key, ...part });
        commit();
      };
    }, 'readwrite').catch(() => { if (!warned) warn(); warned = true; });
  }
  net.on('m.archive', msg => save(msg.log ? { log: msg.log } : { reason: msg.reason }));
  net.on('m.receipt', receipt => save({ receipt }));
  net.on('m.result', msg => { if (msg.botOpsExport) save({ log: msg.botOpsExport }); });
  net.on('status', s => { if (id && s.status === 'offline') save({ reason: 'offline' }); });
  net.on('room.closed', msg => { if (id) save({ reason: msg.reason }); id = null; });
  net.on('room.state', msg => { if (!msg.inMatch) id = null; });
}
