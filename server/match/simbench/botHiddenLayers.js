// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { arrangeSteps, botPrepBeginSteps, createBotPrepSteps } from './bot.js';
import { defineBotStrategy } from './botStrategyContract.js';

const FINAL_PREP = createBotPrepSteps({
  arrangeSteps(m, ps, options) {
    const others = m.alivePlayers().reduce((sum, player) => sum + (player === ps ? 0 : player.activatedLayers()), 0);
    return arrangeSteps(m, ps, { ...options, activeLayerTarget: Math.max(0, m.gd.hiddenCore.multi - others) });
  },
});

export const HIDDEN_LAYERS_BOT = defineBotStrategy({
  id: 'hidden-layers',
  prepBegin(m, ps, options) {
    const final = !m.isSolo && m.difficulty === 'ABYSS' && m.gd.regulationBondDraw && m.round === m.gd.bossRound;
    return botPrepBeginSteps(m, ps, options, final ? FINAL_PREP : undefined);
  },
});
