import { parse } from '/vendor/acorn.mjs';
import { isPlacementDiagnostic } from '../../shared/roomAi.js';
import { initializeSandbox, loadBotModules } from '../../shared/plugins/sandbox.js';

const setup = initializeSandbox({ loadSES: () => import('/vendor/ses.umd.js'), loadMath: () => import('/sim/detmath.js') });
let callback;
let rules;
self.onmessage = async ({ data }) => {
  try {
    await setup;
    if (data.sources) {
      callback = loadBotModules(data.sources, parse);
      rules = globalThis.harden(data.rules ?? null);
      self.postMessage({ ready: true });
      return;
    }
    const value = callback(globalThis.harden(data.observation), rules);
    const json = JSON.stringify(value);
    if (!json || json.length > 8192) throw new Error('Invalid bot action');
    const action = JSON.parse(json);
    let placement;
    if (action?.t === 'g.ready') {
      // Ignore malformed or throwing optional telemetry.
      try {
        const report = callback.placementDiagnostic?.();
        const packed = JSON.stringify(report);
        if (packed && packed.length <= 8192) {
          const safe = JSON.parse(packed);
          if (isPlacementDiagnostic(safe)) placement = safe;
        }
      } catch { /* optional, untrusted telemetry */ }
    }
    self.postMessage({ id: data.observation.id, action, placement });
  } catch {
    self.postMessage({ error: true });
  }
};
