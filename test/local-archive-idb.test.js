// SP_E2E=1 CHROME_PATH=… node --test test/local-archive-idb.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHROME, hasChrome, startRealServer } from './e2e/client.mjs';

test('a reconnect stores each unchanged private receipt once and retains replacements in arrival order', {
  skip: process.env.SP_E2E !== '1' || !hasChrome(), timeout: 60000,
}, async () => {
  const puppeteer = (await import('puppeteer-core')).default;
  const server = await startRealServer();
  let browser;
  try {
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--disable-gpu'] });
    const page = await browser.newPage();
    // Use a same-origin document without starting a game or its own archive listeners.
    await page.goto(server.base + '/js/localArchive.js');
    const receipt = { t: 'm.receipt', code: 'DEMO', matchNo: 1, startedAt: '2026-11-03T12:00:00Z',
      round: 1, boundary: 'open', ticket: 'private-A', backup: { id: 'one', body: 'private-backup' } };
    const archive = { t: 'm.archive', log: { roomCode: receipt.code, matchNo: 1, startedAt: receipt.startedAt,
      partial: true, seats: [], rounds: [{ round: 1, events: [{ n: 1, kind: 'g.move' }] }] } };
    const ready = { ...receipt, boundary: 'ready', ticket: 'private-ready' };
    const changed = { ...receipt, ticket: 'private-B' };
    const backup = { ...changed, backup: { ...changed.backup, body: 'private-replacement' } };
    const metadata = { ...backup, version: 'act2autochess' };

    const replay = (frames, abort = false) => page.evaluate(async ({ frames, abort }) => {
      const { attachArchive, listArchives, loadArchive } = await import('/js/localArchive.js');
      const handlers = new Map();
      let warnings = 0;
      attachArchive({ on: (type, fn) => handlers.set(type, fn) }, () => warnings++);
      const add = IDBObjectStore.prototype.add;
      if (abort) IDBObjectStore.prototype.add = function (...args) {
        const req = add.apply(this, args);
        if (this.name === 'chunks') this.transaction.abort();
        return req;
      };
      try {
        for (const f of frames) handlers.get(f.t)(f);
        const rows = await listArchives();
        const { log, receipts } = await loadArchive(rows[0].id);
        const chunks = await new Promise((resolve, reject) => {
          const open = indexedDB.open('sp-match-archive');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const read = db.transaction('chunks').objectStore('chunks').getAll();
            read.onsuccess = () => resolve(read.result);
            read.onerror = () => reject(read.error);
            db.close();
          };
        });
        return { warnings, rows, log, receipts, saved: chunks.filter(c => c.receipt).map(c => c.receipt) };
      } finally { IDBObjectStore.prototype.add = add; }
    }, { frames, abort });

    const first = await replay([receipt, receipt, ready]);
    assert.equal(first.rows[0].recoveryOnly, true);
    assert.equal(Object.hasOwn(first.rows[0], 'receiptKeys'), false);
    assert.deepEqual(first.saved, [receipt, ready]);
    await page.reload();
    const back = await replay([archive, receipt, ready, archive, receipt, ready]);
    assert.deepEqual(back.saved, first.saved);
    assert.equal(back.warnings, 0);
    assert.equal(back.log.rounds[0].events.length, 1);
    assert.equal(JSON.stringify([back.log, back.rows]).includes('private-'), false);
    const failed = await replay([changed], true);
    assert.equal(failed.warnings, 1);
    assert.deepEqual(failed.saved, first.saved);
    const retry = await replay([changed, changed, backup, backup, metadata, metadata, receipt, receipt]);
    assert.deepEqual(retry.saved, [receipt, ready, changed, backup, metadata, receipt]);
    assert.deepEqual(retry.receipts['1open'], { ticket: receipt.ticket, backup: receipt.backup });
    assert.equal(retry.receipts['1ready'].ticket, ready.ticket);
    // Recovery-only archives have no log delta to correct the index after an older replacement.
    await page.evaluate(async id => (await import('/js/localArchive.js')).deleteArchive(id), back.rows[0].id);
    const next = { ...receipt, round: 2, ticket: 'private-R2' };
    const replacement = { ...ready, ticket: 'private-R1-replaced' };
    const original = await replay([ready, next]);
    assert.deepEqual(original.saved, [ready, next]);
    assert.equal(original.rows[0].round, 2);
    await page.reload();
    const restored = await replay([replacement, next]);
    assert.deepEqual(restored.saved, [ready, next, replacement]);
    assert.equal(restored.receipts['1ready'].ticket, replacement.ticket);
    assert.equal(restored.receipts['2open'].ticket, next.ticket);
    assert.equal(restored.log.rounds.at(-1).round, 2);
    assert.equal(restored.rows[0].round, restored.log.rounds.at(-1).round);
  } finally {
    try { await browser?.close(); } finally { await server.stop(); }
  }
});
