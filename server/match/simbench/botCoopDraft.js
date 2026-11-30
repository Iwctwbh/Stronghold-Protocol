// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { botBandWeights, botPickBand, botPickCard, bountyKillChance } from './bot.js';
import { defineBotStrategy } from './botStrategyContract.js';

// [ASSUMED] Anchor the team with starting LP and a medic grant, then try two sources of extra resources.
const BAND_PRIORITY = ['band_sarkazb', 'band_amedic', 'band_equipment', 'band_cannot'];

const regulationAbyss = m => !m.isSolo && m.difficulty === 'ABYSS' && m.gd.regulationBondDraw;

export const COOP_DRAFT_BOT = defineBotStrategy({
  id: 'coop-draft',
  pickBand(m, ps) {
    if (!regulationAbyss(m)) return botPickBand(m, ps);
    const { pairs } = botBandWeights(m, ps);
    const eligible = new Set(pairs.filter(([id, weight]) => weight > 0 && !m.bandTaken(id, ps.playerId)).map(([id]) => id));
    const priority = BAND_PRIORITY.find(id => eligible.has(id));
    if (!priority) return botPickBand(m, ps);
    m.rngBots();
    return priority;
  },
  pickCard(m, ps, cards, available) {
    if (!regulationAbyss(m) || !available.length || !available.every(i => cards[i]?.kind === 'bounty')) {
      return botPickCard(m, ps, cards, available);
    }
    let best = available[0];
    let lowestRisk = Infinity;
    for (const i of available) {
      const card = cards[i];
      const p = bountyKillChance(m, ps, card);
      const count = Math.max(1, card.count || 1);
      const rounds = Math.max(1, card.rounds || 1);
      // [ASSUMED] Expected leaks plus a penalty for losing a clean defense and the chance to provide 联防.
      const risk = rounds * (count * (1 - p) + 1 - p ** count) + m.rngBots() * 1e-6;
      if (risk < lowestRisk) {
        best = i;
        lowestRisk = risk;
      }
    }
    return best;
  },
});
