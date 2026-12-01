import { parse } from '/vendor/acorn.mjs';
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
    self.postMessage({ id: data.observation.id, action: JSON.parse(json) });
  } catch {
    self.postMessage({ error: true });
  }
};
