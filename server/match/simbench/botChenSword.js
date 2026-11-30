// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { TICK } from '../../sim/constants.js';
import { dirVec } from '../../sim/dir.js';
import { bodyInRadius } from '../../sim/body.js';
const WAVE_SPEED = 1.5;

const WAVE_PROBE = 0.25;

const CHEN_SWORD_RADIUS = 1.3;

function waveBlocked(grid, w) {
  const r = Math.round(w.y + w.dr * WAVE_PROBE), c = Math.round(w.x + w.dc * WAVE_PROBE);
  if (!grid.inRect(r, c)) return true;
  const t = grid.tile(r, c);
  return t.height === 'HIGH' || t.special === 'start' || t.special === 'end';
}

function advanceChenSword(grid, w, dt) {
  let turns = 0;
  while (turns < 4 && waveBlocked(grid, w)) {
    const dr = w.dr;
    w.dr = 0 - w.dc; // clockwise, row up
    w.dc = dr;
    turns++;
  }
  if (turns < 4) { w.x += w.dc * WAVE_SPEED * dt; w.y += w.dr * WAVE_SPEED * dt; }
  return turns;
}

/** Estimate repeat hits from a single S3 cast against a stationary, visible leader. */
export function chenSwordContact(grid, target, row, col, direction, duration) {
  const [dr, dc] = dirVec(direction);
  const sword = { x: col, y: row, dr, dc };
  let hits = 0;
  let first = Infinity;
  let hitSegment = false;
  const ticks = Math.ceil(duration / TICK);
  for (let tick = 0; tick < ticks; tick++) {
    const turns = advanceChenSword(grid, sword, TICK);
    if (turns === 4) break; // No traversable direction, so no circulating sword.
    if (turns > 0) hitSegment = false;
    if (!hitSegment && bodyInRadius(target, sword.x, sword.y, CHEN_SWORD_RADIUS)) {
      hitSegment = true;
      if (hits === 0) first = tick * TICK;
      hits++;
    }
  }
  return { hits, first };
}
