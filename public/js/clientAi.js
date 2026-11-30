import { DEFAULT_VERSION } from '../../shared/versions.js';
import { MAX_CLIENT_AI_PACKAGES } from '../../shared/constants.js';
import { CLIENT_AI_LIMITS } from '../../shared/plugins/sandbox.js';
import { data as gameData, loadData } from './data.js';

const WORKER = new URL('./clientAiWorker.js', import.meta.url);
const publishedTables = ['backups', 'bands', 'bonds', 'bosses', 'chess', 'choices', 'config', 'effects', 'enemies',
  'factions', 'garrisons', 'items', 'stages', 'tokens', 'waves'];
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
    const timer = setTimeout(() => finish(false), 8000);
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
      || name.length > 160 || Object.hasOwn(sources, name) || Object.keys(sources).length >= CLIENT_AI_LIMITS.files && name !== 'bot.json') {
      throw new Error('invalid-client-ai');
    }
    bytes += file.size;
    if (bytes > CLIENT_AI_LIMITS.bytes || name === 'bot.json' && file.size > 8192) throw new Error('invalid-client-ai');
    const source = await file.text();
    if (name === 'bot.json') manifest = JSON.parse(source);
    else sources[name] = source;
  }
  if (!manifest || !Object.hasOwn(sources, 'bot.js') || !/^[a-z][a-z0-9-]{0,31}$/.test(manifest.id)
    || typeof manifest.name !== 'string' || !manifest.name.trim() || manifest.name.length > 64
    || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(manifest.version)
    || !Array.isArray(manifest.gameVersions) || !manifest.gameVersions.includes(gameVersion)) throw new Error('invalid-client-ai');
  const wantsRules = manifest.gameData === true;
  const entries = Object.keys(sources).sort().map(name => [name, sources[name]]);
  const payload = JSON.stringify([manifest.id, manifest.name.trim(), manifest.version, gameVersion, wantsRules, entries]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
  const build = [...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, '0')).join('');
  if (!packages.has(build) && packages.size >= MAX_CLIENT_AI_PACKAGES) throw new Error('client-ai-package-limit');
  let rules = null;
  if (wantsRules) {
    await loadData(...publishedTables);
    rules = Object.fromEntries(publishedTables.map(name => [name, gameData.getRaw(name)]));
    if ((rules.config?.version?.id ?? DEFAULT_VERSION) !== gameVersion || publishedTables.some(name => !rules[name])) {
      throw new Error('invalid-client-ai-data');
    }
  }
  await validateSources(sources);
  packages.set(build, { sources, rules });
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
    const plugin = packages.get(build);
    if (!plugin) { answer(seat, observation.id, null); return; }
    let job = jobs.get(seat);
    if (job?.build === build) {
      job.id = observation.id;
      job.window = window;
      job.observation = observation;
      if (job.ready) job.instance.postMessage({ observation });
      return;
    }
    stop(seat);
    try {
      const instance = worker();
      job = { instance, id: observation.id, window, build, observation, ready: false };
      jobs.set(seat, job);
      const fail = () => {
        if (jobs.get(seat) !== job) return;
        stop(seat, job.window);
        if (job.id) answer(seat, job.id, null);
      };
      instance.onerror = fail;
      instance.onmessage = ({ data }) => {
        if (jobs.get(seat) !== job) return;
        if (data.error) fail();
        else if (data.ready) {
          job.ready = true;
          if (job.observation) instance.postMessage({ observation: job.observation });
        }
        else if (data.id === job.id) answer(seat, data.id, data.action);
      };
      instance.postMessage(plugin);
    } catch {
      stop(seat);
      answer(seat, observation.id, null);
    }
  });

  net.on('m.aiDecisionEnd', ({ seat, window, reason }) => {
    const job = jobs.get(seat);
    if (job?.window !== window) return;
    if (reason) stop(seat, window);
    else { job.id = null; job.observation = null; }
  });
  const stopAll = () => { for (const seat of jobs.keys()) stop(seat); };
  net.on('m.result', stopAll);
  net.on('room.closed', stopAll);
  net.on('status', ({ status }) => { if (status !== 'online') stopAll(); });
}
