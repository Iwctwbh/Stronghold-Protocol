// Browser-carried checkpoints are data, never V8 input. Only the internal server should
// accept portable saves: the checksum detects corruption, not edits by a participant.
import { gzipSync, gunzipSync } from 'node:zlib';

const limit = 12 * 1024 * 1024;
const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
function check(ok) { if (!ok) throw Error('invalid checkpoint'); }

// Encode shared references (notably shop/pool and draft records) and non-JSON types.
export function packState(state) {
  const seen = new Map();
  function visit(v) {
    if (v === undefined) return ['u'];
    if (typeof v === 'number' && !Number.isFinite(v)) return ['n', String(v)];
    if (!v || typeof v !== 'object') return v;
    if (seen.has(v)) return ['r', seen.get(v)];
    seen.set(v, seen.size);
    if (v instanceof Uint8Array) return ['b', Buffer.from(v).toString('base64')];
    if (ArrayBuffer.isView(v)) throw Error('unsupported view');
    if (Array.isArray(v)) return ['a', Array.from(v, visit)];
    if (v instanceof Set) return ['s', Array.from(v, visit)];
    if (v instanceof Map) return ['m', Array.from(v, ([k, x]) => [visit(k), visit(x)])];
    return ['o', Object.entries(v).map(([k, x]) => [k, visit(x)])];
  }
  const data = Buffer.from(JSON.stringify(visit(state)));
  check(data.length <= limit);
  return 'SP3:' + gzipSync(data, { level: 1 }).toString('base64');
}

export function unpackState(bytes) {
  check(typeof bytes === 'string' && bytes.startsWith('SP3:') && bytes.length <= 4194304);
  const raw = gunzipSync(Buffer.from(bytes.slice(4), 'base64'), { maxOutputLength: limit });
  const refs = [], active = new Set();
  let nodes = 0;
  function visit(v, depth = 0) {
    check(++nodes <= 500000 && depth <= 80);
    if (!Array.isArray(v)) {
      check(v === null || typeof v !== 'object');
      return v;
    }
    const [tag, data] = v;
    if (tag === 'u') return undefined;
    if (tag === 'n') { check(['NaN', 'Infinity', '-Infinity'].includes(data)); return Number(data); }
    if (tag === 'r') {
      check(Number.isInteger(data) && data >= 0 && data < refs.length && !active.has(data));
      return refs[data];
    }
    if (tag === 'b') {
      check(typeof data === 'string');
      const b = Buffer.from(data, 'base64');
      refs.push(b);
      return b;
    }
    check(Array.isArray(data) && ['o', 'm', 'a', 's'].includes(tag));
    const obj = tag === 'o' ? {} : tag === 'm' ? new Map() : tag === 's' ? new Set() : [];
    const id = refs.push(obj) - 1;
    active.add(id);
    const child = x => visit(x, depth + 1);
    for (const item of data) {
      if (Array.isArray(obj)) obj.push(child(item));
      else if (obj instanceof Set) obj.add(child(item));
      else {
        check(Array.isArray(item) && item.length === 2);
        const [key, x] = item;
        if (obj instanceof Map) obj.set(child(key), child(x));
        else {
          check(typeof key === 'string' && !forbidden.has(key));
          obj[key] = child(x);
        }
      }
    }
    active.delete(id);
    return obj;
  }
  const state = visit(JSON.parse(raw.toString()));
  check(state?.fields && Number.isInteger(state.fields.round) && state.fields.round > 0
    && typeof state.fields.stageId === 'string' && Array.isArray(state.streams)
    && state.streams.length === 6 && state.streams.every(Number.isInteger)
    && (state.battleKey === null || Buffer.isBuffer(state.battleKey) && state.battleKey.length === 32)
    && Array.isArray(state.seats) && state.seats.length > 0 && state.seats.length <= 4);
  return state;
}
