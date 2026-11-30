import { initializeSandbox, loadSandboxAiBot } from '../../shared/plugins/sandbox.js';
import { parse } from '/vendor/acorn.mjs';

const ready = initializeSandbox({ loadSES: () => import('/vendor/ses.umd.js'), loadMath: () => import('/sim/detmath.js') });
let decide;
self.onmessage = async ({ data }) => {
  try {
    await ready;
    if (data.sources) {
      decide = loadSandboxAiBot(data.sources, parse);
      self.postMessage({ ready: true });
      return;
    }
    const action = decide(globalThis.harden(structuredClone(data.observation)));
    const encoded = JSON.stringify(action);
    if (typeof encoded !== 'string' || encoded.length > 8192) throw new Error('AI action exceeds its output limit');
    self.postMessage({ id: data.observation.id, action: JSON.parse(encoded) });
  } catch {
    self.postMessage({ error: true });
  }
};
