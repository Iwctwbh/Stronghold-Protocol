const STANDARD_STRATEGIES = Object.freeze(['legacy', 'adaptive', 'ioleta', 'ioleta-adaptive']);

export function roomBotStrategies() {
  return STANDARD_STRATEGIES;
}

export const BOT_OP_INTERVALS = Object.freeze([0, 100, 250, 500]);
export const DEFAULT_BOT_OP_INTERVAL = 100;
