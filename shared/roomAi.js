// Settings shared by the room controls and the server's bot selection.
export const ROOM_BOTS = Object.freeze(['default', 'legacy', 'adaptive', 'ioleta', 'ioleta-adaptive']);
export const LOG_INTERVALS = Object.freeze([0, 100, 250, 500]);
export const DEFAULT_LOG_INTERVAL = 100;
export const AI_BUILD_LIMIT = 8;
export const AI_API = 'sp-aibot/1';

const placementModes = ['heuristic', 'visible-wave', 'visible-boss', 'insufficient-candidates', 'forecast-not-run', 'package-budget', 'package-error', 'package-fallback'];
const exact = (row, keys) => row && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));
const bounded = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;

export function isPlacementDiagnostic(row) {
  return exact(row, ['mode', 'selected', 'candidateCount', 'units', 'candidates']) && placementModes.includes(row.mode)
    && (row.selected === null || bounded(row.selected, 255))
    && Array.isArray(row.units) && row.units.length <= 32
    && row.units.every(unit => Array.isArray(unit) && unit.length === 2 && bounded(unit[0], 2 ** 31)
      && typeof unit[1] === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(unit[1]))
    && bounded(row.candidateCount, 256) && Array.isArray(row.candidates) && row.candidates.length <= 6
    && row.candidates.every(candidate => exact(candidate, ['index', 'positions', 'picks', 'result'])
      && (candidate.index === null || bounded(candidate.index, 255))
      && Array.isArray(candidate.positions) && candidate.positions.length <= 24
      && candidate.positions.every(p => Array.isArray(p) && p.length === 4 && bounded(p[0], 2 ** 31)
        && bounded(p[1], 127) && bounded(p[2], 127) && ['UP', 'DOWN', 'LEFT', 'RIGHT'].includes(p[3]))
      && Array.isArray(candidate.picks) && candidate.picks.length <= 24
      && candidate.picks.every(p => Array.isArray(p) && p.length === 4 && bounded(p[0], 2 ** 31)
        && ['boss-reach', 'safety', 'safety-fallback', 'high-ground', 'on-route', 'score'].includes(p[1])
        && [p[2], p[3]].every(n => Number.isFinite(n) && Math.abs(n) <= 1e10))
      && (candidate.result === null || (exact(candidate.result, ['leaks', 'kills', 'time', 'cleared', 'layers', 'bossDamage'])
        && ['leaks', 'kills', 'layers'].every(key => bounded(candidate.result[key], 1e6))
        && typeof candidate.result.cleared === 'boolean'
        && ['time', 'bossDamage'].every(key => Number.isFinite(candidate.result[key])
          && candidate.result[key] >= 0 && candidate.result[key] <= 1e10))));
}
