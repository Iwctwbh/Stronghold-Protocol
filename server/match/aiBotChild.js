import { parse } from 'acorn';
import { initializeSandbox, loadSandboxAiBot } from '../../shared/plugins/sandbox.js';

await initializeSandbox({ loadSES: () => import('ses') });
let decide;
process.on('disconnect', () => process.exit(0));
process.on('message', ({ id, sources, observation }) => {
  try {
    if (!decide) decide = loadSandboxAiBot(sources, parse);
    const action = decide(globalThis.harden(JSON.parse(observation)));
    const encoded = JSON.stringify(action);
    if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > 8192) {
      process.send({ id, error: 'reply' });
      return;
    }
    process.send({ id, action: encoded });
  } catch {
    process.send({ id, error: 'script' });
  }
});
