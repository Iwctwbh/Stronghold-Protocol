import { defineBotStrategy as define } from '../botStrategyContract.js';
import * as engine from './bot.js';

const base = Object.freeze({ id: 'legacy', pickBand: engine.botPickBand, pickCard: engine.botPickCard,
  prepBegin: engine.botPrepBeginSteps, prepEnd: engine.botPrepEndSteps, bountyKillChance: engine.bountyKillChance });

export function defineBotStrategy(definition) {
  return define({ base, ...definition });
}
