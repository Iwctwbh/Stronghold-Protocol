// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { botPickBand } from './bot.js';
import { defineBotStrategy } from './botStrategyContract.js';
import { FINAL_ASSAULT_BOT } from './botFinalAssault.js';

export const DRAFT_FIT_BOT = defineBotStrategy({
  id: 'draft-fit',
  base: FINAL_ASSAULT_BOT,
  pickBand(m, ps) {
    return botPickBand(m, ps, { rosterFit: !m.isSolo && m.gd.regulationBondDraw });
  },
});
