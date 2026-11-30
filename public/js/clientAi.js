import { DEFAULT_VERSION } from '../../shared/versions.js';

const WORKER = new URL('./clientAiWorker.js', import.meta.url);
const filesLimit = 32;
const bytesLimit = 512 * 1024;
const packages = new Map();

function worker() { return new Worker(WORKER, { type: 'module' }); }

function validateSources(sources) {
  return new Promise((resolve, reject) => {
    const instance = worker();
    const finish = result => {
      clearTimeout(timer);
      instance.terminate();
      if (result) resolve(null);
      else reject(new Error('invalid-client-ai'));
    };
    const timer = setTimeout(() => finish(false), 3000);
    instance.onmessage = ({ data }) => finish(data.ready);
    instance.onerror = () => finish(false);
    instance.postMessage({ sources });
  });
}

/** The selected folder stays in this browser. Only the returned metadata goes to the room. */
export async function importClientAi(picked, gameVersion = DEFAULT_VERSION) {
  const sources = {};
  let bytes = 0;
  let manifest;
  for (const file of picked) {
    const parts = (file.webkitRelativePath || file.name).split('/');
    const name = parts.slice(1).join('/');
    if (name !== 'bot.json' && !name.endsWith('.js')) continue;
    if (!/^[A-Za-z0-9_-]+(?:[./][A-Za-z0-9_-]+)*\.(?:js|json)$/.test(name)
      || name.length > 160 || Object.hasOwn(sources, name) || Object.keys(sources).length >= filesLimit && name !== 'bot.json') {
      throw new Error('invalid-client-ai');
    }
    bytes += file.size;
    if (bytes > bytesLimit || name === 'bot.json' && file.size > 8192) throw new Error('invalid-client-ai');
    const source = await file.text();
    if (name === 'bot.json') manifest = JSON.parse(source);
    else sources[name] = source;
  }
  if (!manifest || !Object.hasOwn(sources, 'bot.js') || !/^[a-z][a-z0-9-]{0,31}$/.test(manifest.id)
    || typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 64
    || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(manifest.version)
    || !Array.isArray(manifest.gameVersions) || !manifest.gameVersions.includes(gameVersion)) throw new Error('invalid-client-ai');
  const payload = JSON.stringify(Object.keys(sources).sort().map(name => [name, sources[name]]));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
  const build = [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
  await validateSources(sources);
  packages.clear();
  packages.set(build, sources);
  return { id: manifest.id, name: manifest.name.trim(), version: manifest.version, gameVersion, build };
}

export function hasClientAi(build) { return packages.has(build); }

export function installClientAi(net) {
  const jobs = new Map();

  function stop(seat, window) {
    const job = jobs.get(seat);
    if (job && (window == null || window === job.window)) {
      jobs.delete(seat);
      job.instance.terminate();
    }
  }

  function answer(seat, id, action) {
    void net.request('g.aiAction', { seat, id, action }).catch(() => {});
  }

  net.on('m.aiDecision', ({ seat, window, build, observation }) => {
    const sources = packages.get(build);
    if (!sources) { answer(seat, observation.id, null); return; }
    let job = jobs.get(seat);
    if (job?.window === window) {
      job.id = observation.id;
      job.instance.postMessage({ observation });
      return;
    }
    stop(seat);
    try {
      const instance = worker();
      job = { instance, id: observation.id, window };
      jobs.set(seat, job);
      const fail = () => {
        if (jobs.get(seat) !== job) return;
        stop(seat, window);
        answer(seat, job.id, null);
      };
      instance.onerror = fail;
      instance.onmessage = ({ data }) => {
        if (jobs.get(seat) !== job) return;
        if (data.error) fail();
        else if (data.ready) instance.postMessage({ observation });
        else if (data.id === job.id) answer(seat, data.id, data.action);
      };
      instance.postMessage({ sources });
    } catch {
      stop(seat);
      answer(seat, observation.id, null);
    }
  });

  net.on('m.aiDecisionEnd', ({ seat, window }) => stop(seat, window));
  const stopAll = () => { for (const seat of jobs.keys()) stop(seat); };
  net.on('m.result', stopAll);
  net.on('room.closed', stopAll);
  net.on('status', ({ status }) => { if (status !== 'online') stopAll(); });
}
