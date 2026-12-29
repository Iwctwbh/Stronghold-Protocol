// Official matches at a quiescent PREP boundary. Browser saves use the portable
// codec. Only a server-authenticated legacy save may reach the V8 decoder.
import { PHASE } from '../../shared/constants.js';
import { packState, unpackState } from '../portableCheckpoint.js';
import { deserialize } from 'node:v8';
import { rngFromState } from '../sim/rng.js';
import { DiyStock, diyGameData } from './player/diy.js';

const streams = ['rngSetup', 'rngShop', 'rngWaves', 'rngDraft', 'rngBots', 'rngMeta'];
const keys = ('seed round stageId factions bossId hiddenBossId bondChoice disabledBonds staticInactiveBonds bannedChess '
  + 'setupRevision uidSeq draft wave bossWaves bossPairs bossPairsRound hiddenLayerSum hiddenReached teamLp '
  + 'offerSeq aiPicksLast lastResults').split(' ');
const omit = new Set(['m', 'gd', '_deployMap', '_deployField', '_lastPriv', '_lastPrivJson']);

export function checkpoint(m, boundary) {
  if (!m.opts.saveRound) return;
  try {
    const state = {
      fields: Object.fromEntries(keys.map(k => [k, m[k]])),
      streams: streams.map(k => m[k].state()), battleKey: m.battleKey,
      pool: m.pool.entries, banned: m.pool.banned, debt: m.itemPool.debt,
      // rangeRec rebuilds this cache on demand. Keep it out of new saves but accept it in older ones.
      seats: m.order.map(ps => Object.fromEntries(Object.entries(ps).filter(([k]) => !omit.has(k) && k !== '_botRangeRecs'))),
    };
    m.opts.saveRound({ round: m.round, boundary, startedAt: m.journal.startedAt, bytes: packState(state) });
  } catch (err) { m.log.warn?.('[checkpoint] ' + err.message); }
}

// Translate references (including Map keys and pair lists) for returning browser sessions.
function translate(value, ids, visited = new Set()) {
  if (typeof value === 'string') return ids.get(value) ?? value;
  if (!value || typeof value !== 'object' || visited.has(value) || ArrayBuffer.isView(value)) return value;
  visited.add(value);
  const walk = v => translate(v, ids, visited);
  if (value instanceof Map) {
    const rows = [...value]; value.clear();
    for (const [key, item] of rows) value.set(walk(key), walk(item));
  } else if (value instanceof Set) {
    const rows = [...value]; value.clear();
    for (const item of rows) value.add(walk(item));
  } else for (const key of Object.keys(value)) {
    const next = walk(value[key]);
    if (ids.has(key)) { delete value[key]; value[ids.get(key)] = next; }
    else value[key] = next;
  }
  return value;
}

export function resumePrep(m, bytes) {
  const state = bytes.startsWith('SP3:') ? unpackState(bytes) : deserialize(Buffer.from(bytes, 'base64'));
  if (!(state.pool instanceof Map) || !Array.isArray(state.banned) || !(state.debt instanceof Map)
    || state.seats.length !== m.order.length || !state.seats.some(row => row?.alive)
    || state.seats.some((row, i) => row?.seat !== m.order[i].seat || !(row.board instanceof Map)
      || !Array.isArray(row.hand) || !Array.isArray(row.shop?.slots))) throw Error('invalid match checkpoint');
  const ids = new Map(m.order.map((ps, i) => [state.seats[i].playerId, ps.playerId]));
  translate(state, ids);
  for (const k of keys) m[k] = state.fields[k];
  m.stage = m.gd.stage(m.stageId);
  m.battleKey = state.battleKey;
  streams.forEach((k, i) => { m[k] = rngFromState(state.streams[i]); });
  m.pool.entries = state.pool;
  m.pool.banned = state.banned;
  m.itemPool.debt = state.debt;
  m.order.forEach((ps, i) => {
    const { playerId, name, isBot, connected } = ps;
    const absent = isBot && (!state.seats[i].isBot || !!state.seats[i].privateSeat);
    const row = state.seats[i];
    for (const k of Object.keys(row)) {
      if (omit.has(k) || typeof ps[k] === 'function') throw Error('invalid seat field');
    }
    Object.assign(ps, row, { playerId, name, isBot, privateSeat: absent, connected, autoplay: false,
      ready: isBot && m.opts.resumeBoundary === 'ready', left: row.left });
    ps.diyStock = Object.assign(new DiyStock(), ps.diyStock);
    ps.gd = ps._diyRecords?.size ? diyGameData(m.gd, ps._diyRecords) : m.gd;
    ps.dirty();
  });
  m.phase = PHASE.PREP;
  m.openPrep(m.alivePlayers(), m.opts.resumeBoundary);
}
