// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
// [ASSUMED] Search for a natural roster before committing to a route. Each row describes
// one distinct, obtainable base operator, with no equipment or extra bond counts.
const SEARCH_WIDTH = 6;

export function projectBondLineup(members, { core, target, cap, minors, avoid = new Map(), stackOpening = false, budget = Infinity }) {
  const initial = { board: [], counts: new Map(), score: 0, power: 0, cost: 0, key: '' };
  const countsAfter = (counts, member) => {
    const next = new Map(counts);
    for (const id of member.bonds) if (minors.has(id)) next.set(id, (next.get(id) || 0) + 1);
    return next;
  };
  const bondValue = counts => {
    let score = 0;
    for (const [id, count] of counts) {
      const { thresholds, value, max = Infinity } = minors.get(id);
      if (count > max) continue;
      const tiers = thresholds.filter(n => count >= n).length;
      score += value * (tiers ? 1 + 0.3 * (tiers - 1) : 0.35 * count / thresholds[0]);
    }
    return score;
  };
  const layerValue = (board, counts) => {
    let score = 0;
    for (const [id, n] of counts) {
      const { thresholds, max = Infinity } = minors.get(id);
      if (n < thresholds[0] || n > max) continue;
      const rate = board.reduce((sum, p) => sum + (p.stack?.get(id) || 0), 0);
      score += Math.min(12, 2 * rate);
    }
    return score;
  };
  let beam = [initial];
  for (let slot = 0; slot < cap; slot++) {
    const expanded = new Map();
    for (const plan of beam) {
      for (const p of members) {
        if ((slot < target && !p.bonds.includes(core)) || plan.board.includes(p)) continue;
        const cost = plan.cost + (p.cost || 0);
        if (cost > budget) continue;
        if (p.bonds.some(id => avoid.has(id)
          && plan.board.filter(q => q.bonds.includes(id)).length + 1 >= avoid.get(id))) continue;
        const board = [...plan.board, p];
        const key = board.map(p => p.base).sort().join('|');
        if (expanded.has(key)) continue;
        const counts = countsAfter(plan.counts, p);
        const power = plan.power + p.value;
        const roles = Number(board.some(p => p.blocks)) + Number(board.some(p => p.heals));
        const score = power + 3 * roles + bondValue(counts) + (stackOpening ? layerValue(board, counts) : 0);
        expanded.set(key, { board, counts, power, cost, score, key });
      }
    }
    if (!expanded.size) break;
    beam = [...expanded.values()].sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : 1)).slice(0, SEARCH_WIDTH);
  }
  const best = beam[0];
  if (best.board.length !== cap || best.board.filter(p => p.bonds.includes(core)).length < target) return null;
  const complete = counts => [...counts].filter(([id, n]) => {
    const { thresholds, max = Infinity } = minors.get(id);
    return n >= thresholds[0] && n <= max;
  }).map(([id]) => id);
  const boardBonds = complete(best.counts);
  // A counting-hand bond may be completed with an affordable bench pair, leaving both flex slots intact.
  const reserves = [];
  const counts = new Map(best.counts);
  let remaining = budget - best.cost;
  for (const [id, bond] of minors) {
    const need = bond.thresholds[0] - (counts.get(id) || 0);
    if (!bond.hand || need <= 0 || need + reserves.length > 2) continue;
    const add = members.filter(p => p.tier <= 3 && p.bonds.includes(id)
      && !best.board.includes(p) && !reserves.includes(p)).sort((a, b) => a.tier - b.tier || b.value - a.value).slice(0, need);
    if (add.length !== need) continue;
    const cost = add.reduce((sum, p) => sum + (p.cost || 0), 0);
    if (cost > remaining) continue;
    remaining -= cost;
    for (const p of add) {
      reserves.push(p);
      for (const b of p.bonds) if (minors.get(b)?.hand) counts.set(b, (counts.get(b) || 0) + 1);
    }
  }
  return { board: best.board.map(p => p.base), reserves: reserves.map(p => p.base), boardBonds,
    handBonds: complete(counts).filter(id => !boardBonds.includes(id)), score: best.score + 0.4 * (bondValue(counts) - bondValue(best.counts)) };
}
