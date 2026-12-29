// Shared by the room controls, the match and the browser worker. No policy code crosses the socket.
export const ROOM_BOTS = Object.freeze(['default', 'legacy', 'adaptive', 'ioleta', 'ioleta-adaptive']);
export const AI_API = 'sp-aibot/1';
export const AI_BUILD_LIMIT = 8;
export const DEFAULT_LOG_INTERVAL = 0;

const modes = new Set(['heuristic', 'visible-wave', 'visible-boss', 'insufficient-candidates', 'forecast-not-run',
  'package-budget', 'package-error', 'package-fallback']);
const rules = new Set(['boss-reach', 'safety', 'safety-fallback', 'high-ground', 'on-route', 'score']);
const exact = (row, keys) => !!row && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key));
const bounded = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
const index = n => n === null || bounded(n, 255);
const uid = n => bounded(n, 2 ** 31);
const score = n => Number.isFinite(n) && Math.abs(n) <= 1e10;
const list = (rows, max, valid) => Array.isArray(rows) && rows.length <= max && rows.every(valid);

function validResult(result) {
  return result === null || (exact(result, ['leaks', 'kills', 'time', 'cleared', 'layers', 'bossDamage'])
    && typeof result.cleared === 'boolean'
    && ['leaks', 'kills', 'layers'].every(key => bounded(result[key], 1e6))
    && ['time', 'bossDamage'].every(key => score(result[key]) && result[key] >= 0));
}

function validCandidate(candidate) {
  return exact(candidate, ['index', 'positions', 'picks', 'result']) && index(candidate.index)
    && list(candidate.positions, 24, p => Array.isArray(p) && p.length === 4 && uid(p[0])
      && bounded(p[1], 127) && bounded(p[2], 127) && ['UP', 'DOWN', 'LEFT', 'RIGHT'].includes(p[3]))
    && list(candidate.picks, 24, p => Array.isArray(p) && p.length === 4 && uid(p[0])
      && rules.has(p[1]) && score(p[2]) && score(p[3]))
    && validResult(candidate.result);
}

// Self-reported placement data is only used by the journal. Validate it separately from the action.
export function isPlacementDiagnostic(row) {
  return exact(row, ['mode', 'selected', 'candidateCount', 'units', 'candidates'])
    && modes.has(row.mode) && index(row.selected) && bounded(row.candidateCount, 256)
    && list(row.units, 32, unit => Array.isArray(unit) && unit.length === 2 && uid(unit[0])
      && typeof unit[1] === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(unit[1]))
    && list(row.candidates, 6, validCandidate);
}
