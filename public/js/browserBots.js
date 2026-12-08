import { sha256Hex } from '../../shared/sha256.js';
import { AI_BUILD_LIMIT } from '../../shared/roomAi.js';
import { DEFAULT_VERSION } from '../../shared/versions.js';
import { data, loadData } from './data.js';

const folder = new Map();
const ruleset = ['backups', 'bands', 'bonds', 'bosses', 'chess', 'choices', 'config', 'effects', 'enemies', 'factions', 'garrisons', 'items', 'stages', 'tokens', 'waves'];
const workerUrl = new URL('./browserBotWorker.js', import.meta.url);
const worker = () => new Worker(workerUrl, { type: 'module' });

function check(packageData) {
  return new Promise((resolve, reject) => {
    const instance = worker();
    const end = ok => {
      clearTimeout(timer);
      instance.terminate();
      if (ok) resolve();
      else reject(new Error('invalid-ai-package'));
    };
    const timer = setTimeout(() => end(false), 8000);
    instance.onmessage = ({ data }) => end(data.ready === true);
    instance.onerror = () => end(false);
    instance.postMessage(packageData);
  });
}

export async function readBrowserBot(files, gameVersion) {
  const sources = Object.create(null);
  let meta;
  let total = 0;
  for (const file of files) {
    const path = file.webkitRelativePath.split('/').slice(1).join('/');
    if (path !== 'bot.json' && !path.endsWith('.js')) continue;
    if (!/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.(js|json)$/i.test(path) || path.length > 160 || Object.hasOwn(sources, path)) throw new Error('invalid-ai-path');
    if ((total += file.size) > 6 * 1024 * 1024) throw new Error('invalid-ai-size');
    if (path === 'bot.json') {
      if (file.size > 8192 || meta) throw new Error('invalid-ai-manifest');
      meta = JSON.parse(await file.text());
    } else sources[path] = await file.text();
  }
  if (!meta || !Object.hasOwn(sources, 'bot.js') || Object.keys(sources).length > 64
      || !/^[a-z][a-z0-9-]{0,31}$/.test(meta.id) || typeof meta.name !== 'string' || !meta.name.trim() || meta.name.length > 64
      || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(meta.version) || !Array.isArray(meta.gameVersions) || !meta.gameVersions.includes(gameVersion)) {
    throw new Error('invalid-ai-manifest');
  }
  const description = { id: meta.id, name: meta.name.trim(), version: meta.version, gameVersion };
  const ordered = Object.keys(sources).sort().map(path => [path, sources[path]]);
  const build = sha256Hex(JSON.stringify([description, meta.gameData === true, ordered]));
  if (!folder.has(build) && folder.size >= AI_BUILD_LIMIT) throw new Error('ai-folder-full');
  let rules = null;
  if (meta.gameData === true) {
    await loadData(...ruleset);
    rules = Object.fromEntries(ruleset.map(key => [key, data.getRaw(key)]));
    if ((rules.config?.version?.id ?? DEFAULT_VERSION) !== gameVersion || ruleset.some(key => rules[key] == null)) throw new Error('wrong-ai-rules');
  }
  await check({ sources, rules });
  folder.set(build, { sources, rules });
  return { ...description, build };
}

export const hasBrowserBot = build => folder.has(build);

export function attachBrowserBots(net) {
  const slots = new Map();
  const histories = new Map();
  let matchId;
  const stop = seat => {
    const current = slots.get(seat);
    if (!current) return;
    clearTimeout(current.timer);
    current.worker.terminate();
    slots.delete(seat);
  };
  function reply(seat, id, action, placement, failure) {
    void net.request('g.aiAction', { seat, id, action, ...(placement && { placement }),
      ...(failure && { failure: String(failure).slice(0, 160) }) }).catch(() => {});
  }
  function queue(current) {
    if (!current.ready) return;
    current.worker.postMessage({ observation: current.observation });
  }
  function rememberBattle(seat, battle) {
    const history = histories.get(seat) ?? new Map();
    if (battle) {
      history.set(battle.round, battle);
      if (history.size > 64) history.delete(history.keys().next().value);
      histories.set(seat, history);
    }
    return history;
  }
  net.on('m.aiDecision', ({ seat, window, build, observation: incoming }) => {
    // The page retains only what this seat already received. Keep the history across Worker restarts.
    const { battleHistory: _serverHistory, ...observation } = incoming;
    void _serverHistory;
    if (matchId !== observation.context.match) {
      histories.clear();
      matchId = observation.context.match;
    }
    const history = rememberBattle(seat, observation.battle);
    const sources = folder.get(build);
    if (!sources) { reply(seat, observation.id, null); return; }
    let current = slots.get(seat);
    if (!current || current.build !== build || current.match !== observation.context.match) {
      stop(seat);
      current = { worker: worker(), build, match: observation.context.match, ready: false, seat };
      slots.set(seat, current);
      const local = current;
      local.worker.onmessage = ({ data }) => {
        if (slots.get(seat) !== local) return;
        if (data.ready) { local.ready = true; queue(local); return; }
        if (!data.error && data.id !== local.observation.id) return;
        clearTimeout(local.timer);
        reply(seat, local.observation.id, data.error ? null : data.action, data.error ? undefined : data.placement,
          data.error ? data.message : undefined);
        if (data.error) stop(seat);
      };
      local.worker.onerror = () => { reply(seat, local.observation.id, null, undefined, 'worker-error'); stop(seat); };
      local.worker.postMessage(sources);
    }
    current.observation = current.window !== window && history.size
      ? { ...observation, battleHistory: [...history.values()] } : observation;
    current.window = window;
    clearTimeout(current.timer);
    current.timer = setTimeout(() => {
      reply(seat, observation.id, null, undefined, 'worker-timeout');
      stop(seat);
    }, Math.max(1, Math.min(60000, observation.context.budgetMs)));
    queue(current);
  });
  net.on('m.aiDecisionEnd', ({ seat, window, reason }) => {
    const current = slots.get(seat);
    if (current?.window !== window) return;
    clearTimeout(current.timer);
    if (reason && reason !== 'yield') stop(seat);
  });
  const stopAll = () => {
    for (const seat of slots.keys()) stop(seat);
    histories.clear();
    matchId = undefined;
  };
  net.on('m.result', stopAll);
  net.on('room.closed', stopAll);
}
