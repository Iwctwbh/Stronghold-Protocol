export const SIMBENCH_LTS = 'simbench-lts-v2-6';
export const SIMBENCH_VERSION = 'act3autochess@V3_1';
const STANDARD_STRATEGIES = Object.freeze(['legacy', 'adaptive', 'ioleta', 'ioleta-adaptive']);

export function roomBotStrategies(version) {
  return version === SIMBENCH_VERSION ? [SIMBENCH_LTS, ...STANDARD_STRATEGIES] : STANDARD_STRATEGIES;
}

export function spectatorBotStrategy(version) {
  return version === SIMBENCH_VERSION ? SIMBENCH_LTS : 'legacy';
}

export const BOT_OP_INTERVALS = Object.freeze([0, 100, 250, 500]);
export const DEFAULT_BOT_OP_INTERVAL = 100;
