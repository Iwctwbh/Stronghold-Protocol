// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
const NO_REINFORCEMENTS = Object.freeze([]);

function visibleRoster(m, ps) {
  const gd = ps.gd || m.gd;
  const reinforcements = (ps._botDiyDraft || ps._botPublicReinforcements) && Array.isArray(ps.diyBring)
    ? ps.diyBring : NO_REINFORCEMENTS;
  const cached = ps._botVisibleRoster;
  if (cached?.gd === gd && cached.bannedChess === m.bannedChess && cached.reinforcements === reinforcements) return cached;
  const banned = new Set(m.bannedChess);
  const entries = new Map();
  const bonds = new Set();
  for (const id of [...gd.visibleChess, ...reinforcements]) {
    if (banned.has(id)) continue;
    const cap = gd.poolCopies(id);
    if (!(cap > 0)) continue;
    entries.set(id, { cap, tier: gd.tierOf(id) });
    for (const bond of gd.chess(id)?.bonds || []) bonds.add(bond);
  }
  const roster = { gd, bannedChess: m.bannedChess, reinforcements, entries, bonds };
  ps._botVisibleRoster = roster;
  return roster;
}

/** Whether a public bond can still be built with the visible roster and briefing bans. */
export function publicBotBondPlayable(m, ps, id) {
  const { gd, bonds } = visibleRoster(m, ps);
  return !gd.modeInactiveBonds.has(id) && bonds.has(id)
    && !(gd.regulationBondDraw && gd.bond(id)?.isCore && m.disabledBonds.includes(id));
}

/** A recruitment effect can still find a shared roster member after a core ban. */
export function publicBotRecruitMinimumTier(m, ps, bond) {
  const { gd, entries } = visibleRoster(m, ps);
  let tier = Infinity;
  for (const [id, entry] of entries) {
    if (entry.tier < tier && gd.chess(id)?.bonds?.includes(bond)) tier = entry.tier;
  }
  return tier;
}

// [ASSUMED] Estimate supply from the published roster, bans, and what a player
// can scout. Other players' shop offers and actual remaining stock are excluded.
export function planningPool(m, ps) {
  if (!ps?._botPlayerView) return m.pool;
  const roster = visibleRoster(m, ps);
  const gd = roster.gd;
  const counts = new Map();
  const add = (id, copyCount) => {
    const base = gd.baseIdOf(id);
    counts.set(base, (counts.get(base) || 0) + copyCount);
  };
  const addChess = (pieces, teammate = false) => {
    for (const piece of pieces) {
      if (piece?.kind !== 'chess') continue;
      if (teammate && (ps._botDiyDraft || ps._botPublicReinforcements) && m.gd.chess(piece.id)?.isDiy) continue;
      const base = gd.baseIdOf(piece.id);
      add(base, gd.isGolden(piece.id) ? gd.mergeCount(base) || 3 : 1);
    }
  };
  addChess(ps.allChess());
  for (const mate of m.alivePlayers()) if (mate !== ps) addChess(mate.board.values(), true);
  for (const slot of ps.shop.slots) if (slot?.kind === 'chess' && !slot.sold) add(slot.id, 1);
  const observed = [...counts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const key = JSON.stringify(observed);
  const cached = ps._botVisibleSupply;
  if (cached?.roster === roster && cached.key === key) return cached.pool;
  const entries = new Map();
  for (const [id, { cap, tier }] of roster.entries) {
    entries.set(id, { cap, left: Math.max(0, cap - (counts.get(id) || 0)), tier });
  }
  const pool = { entries, left: id => entries.get(id)?.left || 0, has: id => entries.has(id) };
  ps._botVisibleSupply = { key, roster, pool };
  return pool;
}
