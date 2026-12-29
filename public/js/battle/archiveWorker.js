// Playback owns a separate simulator. No room, authority or battle reporting.
import { loadBrowserSim } from './simLoader.js';

const TICK = 1 / 30;
let battle, pool, field, limit, index;
globalThis.onmessage = async ({ data }) => {
  try {
    if (data.spec) {
      const { spec, content, seconds, samples } = data;
      const sim = await loadBrowserSim(content ? { data: content.data, bounds: content.bounds, cs: content.cs } : {});
      battle = sim.spec.createBattleFromSpec(spec, sim.ds, { resourceNumbers: true });
      field = spec.fieldId;
      // A solo field already owns its damage. Server acknowledgements can lead its local clock.
      index = 0;
      pool = samples.filter(s => s.round === spec.round && Number.isFinite(s.elapsed?.[field])
        && (Object.keys(s.elapsed).length > 1 || Object.keys(s.acked ?? {}).length > 1))
        .sort((a, b) => a.elapsed[field] - b.elapsed[field]);
      // Operation times are millisecond-rounded. Stop on the recorded simulation tick.
      limit = Math.min(3600, Number.isFinite(seconds) ? Math.round(seconds / TICK) * TICK : spec.timeLimit || 300);
      battle.start();
    }
    for (let i = 0; i < Math.min(24, data.steps || 0) && !battle.finished && battle.time < limit - 1e-7; i++) {
      while (index < pool.length && pool[index].elapsed[field] <= battle.time + 1e-7) { // loop-cap: bounded sample list
        const s = pool[index++];
        battle.sharedBoss?.sync?.(s.hp, s.acked?.[field]);
      }
      battle.step();
    }
    globalThis.postMessage({ ...(data.spec && { meta: battle.fieldMeta() }), snap: battle.snapshot(),
      ev: battle.drainEvents(), done: battle.finished || battle.time >= limit - 1e-7 });
  } catch { globalThis.postMessage({ failed: true }); }
};
