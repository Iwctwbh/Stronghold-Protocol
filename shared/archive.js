// Merge only projected journal frames. Private seat receipts stay separate from the shareable log.
export function mergeArchive(parts) {
  let log = null, reason;
  const receipts = {}, rounds = new Map(), battles = new Map(), samples = new Map();
  for (const part of parts) {
    if (part.receipt) {
      receipts[part.receipt.round + part.receipt.boundary] = part.receipt.backup
        ? { ticket: part.receipt.ticket, backup: part.receipt.backup }
        : part.receipt.ticket;
    }
    if (part.reason) reason = part.reason;
    if (!part.log) continue;
    reason = undefined;
    log = part.log;
    for (const row of log.rounds) {
      if (!rounds.has(row.round)) rounds.set(row.round, new Map());
      for (const e of row.events) rounds.get(row.round).set(e.n, e);
    }
    for (const b of log.replay?.battles ?? []) battles.set(b.round + ':' + b.fieldId, b);
    for (const s of log.replay?.bossPool ?? []) samples.set(JSON.stringify(s), s);
  }
  for (const { receipt } of parts) {
    if (Number.isInteger(receipt?.round) && !rounds.has(receipt.round)) rounds.set(receipt.round, new Map());
  }
  if (!log && Object.keys(receipts).length) {
    const boundaryRank = receipt => receipt.boundary === 'ready' ? 1 : 0;
    const latest = parts.map(part => part.receipt).filter(Boolean)
      .sort((a, b) => (Number(b.round) || 0) - (Number(a.round) || 0) || boundaryRank(b) - boundaryRank(a))[0];
    rounds.set(latest.round, new Map());
    log = {
      schema: 'stronghold-client-recovery-v1', roomCode: latest.code, matchNo: latest.matchNo,
      startedAt: latest.startedAt, serverVersion: latest.serverVersion, version: latest.version,
      partial: true, rounds: [{ round: latest.round, events: [] }], seats: [],
      replay: { schema: 1, battles: [], bossPool: [] }, recoveryOnly: true,
    };
  }
  if (log?.partial) log = { ...log, ...(reason && { interrupted: reason }), rounds: [...rounds].sort(([a], [b]) => a - b)
    .map(([round, events]) => ({ round, events: [...events.values()].sort((a, b) => a.n - b.n) })),
  replay: { schema: 1, battles: [...battles.values()], bossPool: [...samples.values()] } };
  return { log, receipts };
}
