import { sha256Hex } from '../../shared/sha256.js';
import { AI_BUILD_LIMIT } from '../../shared/roomAi.js';
import { DEFAULT_VERSION } from '../../shared/versions.js';
import { data, loadData } from './data.js';

const folder = new Map();
const ruleset = ['backups', 'bands', 'bonds', 'bosses', 'chess', 'choices', 'config', 'effects', 'enemies', 'factions', 'garrisons', 'items', 'stages', 'tokens', 'waves'];
const workerUrl = new URL('./browserBotWorker.js', import.meta.url);
const worker = () => new Worker(workerUrl, { type: 'module' });

/** Some strategy manifests already include their version in the display name. */
export function botLabel({ name, version }) {
  return !version || name.split(/\s+/).includes(version) ? name : name + ' ' + version;
}

function check(bundle) {
  return new Promise((resolve, reject) => {
    const instance = worker();
    const finish = valid => {
      clearTimeout(timer);
      instance.terminate();
      if (valid) resolve();
      else reject(new Error('invalid-ai-package'));
    };
    const timer = setTimeout(() => finish(false), 8000);
    instance.onmessage = ({ data }) => finish(data?.ready === true);
    instance.onmessageerror = instance.onerror = () => finish(false);
    try { instance.postMessage(bundle); } catch { finish(false); }
  });
}

// Only JS modules and the root manifest enter the worker. Check the whole listing before reading
// any bytes, including the number of modules and that all relevant files share one directory.
function botFiles(files) {
  const entries = new Map();
  let root, bytes = 0;
  for (const file of files) {
    const [directory, ...nested] = file.webkitRelativePath.split('/');
    const name = nested.join('/');
    if (name !== 'bot.json' && !name.endsWith('.js')) continue;
    root ??= directory;
    if (!root || root !== directory || entries.has(name) || name.length > 160 ||
        !/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.(js|json)$/i.test(name)) throw new Error('invalid-ai-path');
    if ((bytes += file.size) > 6 * 1024 * 1024 || entries.size >= 65) throw new Error('invalid-ai-size');
    entries.set(name, file);
  }
  if (!entries.has('bot.js') || !entries.has('bot.json') || entries.get('bot.json').size > 8192) throw new Error('invalid-ai-manifest');
  return entries;
}

async function gameRules(gameVersion) {
  await loadData(...ruleset);
  const rules = Object.fromEntries(ruleset.map(key => [key, data.getRaw(key)]));
  if ((rules.config?.version?.id ?? DEFAULT_VERSION) !== gameVersion || ruleset.some(key => rules[key] == null)) {
    throw new Error('wrong-ai-rules');
  }
  return rules;
}

export async function readBrowserBot(files, gameVersion) {
  const entries = botFiles(files);
  const meta = JSON.parse(await entries.get('bot.json').text());
  entries.delete('bot.json');
  if (typeof meta?.id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(meta.id)
      || typeof meta.name !== 'string' || !meta.name.trim() || meta.name.length > 64
      || typeof meta.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(meta.version)
      || !Array.isArray(meta.gameVersions) || !meta.gameVersions.includes(gameVersion)) throw new Error('invalid-ai-manifest');
  const description = { id: meta.id, name: meta.name.trim(), version: meta.version, gameVersion };
  const modules = await Promise.all([...entries.keys()].sort().map(async name => [name, await entries.get(name).text()]));
  const build = sha256Hex(JSON.stringify([description, meta.gameData === true, modules]));
  if (!folder.has(build) && folder.size >= AI_BUILD_LIMIT) throw new Error('ai-folder-full');
  const bundle = { sources: Object.fromEntries(modules), rules: meta.gameData === true ? await gameRules(gameVersion) : null };
  await check(bundle);
  // Another validation may have completed while this worker was starting up.
  if (!folder.has(build) && folder.size >= AI_BUILD_LIMIT) throw new Error('ai-folder-full');
  folder.set(build, bundle);
  return { ...description, build };
}

export const hasBrowserBot = build => folder.has(build);

export function attachBrowserBots(net, store) {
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
  // Four seats share one connection. A rate rejection can happen before
  // the server sees the action, leaving untimed prep waiting indefinitely.
  const replies = new Map();
  function cancelReply(seat) {
    clearTimeout(replies.get(seat)?.timer);
    replies.delete(seat);
  }
  function reply(seat, window, id, action, placement, failure) {
    cancelReply(seat);
    const pending = { window, delay: 125, timer: null };
    replies.set(seat, pending);
    const send = async message => {
      if (replies.get(seat) !== pending) return;
      try {
        await net.request('g.aiAction', message);
      } catch (error) {
        if (replies.get(seat) !== pending) return;
        if (error.code === 'RATE' || error.code === 'TIMEOUT') {
          // Reuse the same one-shot ID. Never repeat the strategy's decision.
          pending.timer = setTimeout(() => { void send(message); }, pending.delay);
          pending.delay = Math.min(2000, pending.delay * 2);
          return;
        }
        if (error.code === 'BAD_MSG' && message.action !== null) {
          return send({ seat, id, action: null, failure: 'invalid-action' });
        }
      }
      if (replies.get(seat) === pending) cancelReply(seat);
    };
    void send({ seat, id, action, ...(placement && { placement }),
      ...(failure && { failure: String(failure).slice(0, 160) }) });
  }
  function queue(current) {
    if (!current.ready || !current.waiting) return;
    try { current.worker.postMessage({ observation: current.observation }); }
    catch { current.worker.onerror(); }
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
      stopAll();
      matchId = observation.context.match;
    }
    if (slots.get(seat)?.observation?.id === observation.id) return;
    cancelReply(seat);
    const history = rememberBattle(seat, observation.battle);
    const sources = folder.get(build);
    if (!sources) { stop(seat); reply(seat, window, observation.id, null); return; }
    let current = slots.get(seat);
    // A resync can replace an in-flight ID without spending an action. The
    // old Worker might still report an error with no ID. Isolate its callbacks.
    const reissued = current?.window === window && Number.isInteger(observation.context.remaining)
      && current?.observation?.context.remaining === observation.context.remaining
      && current.observation.id !== observation.id;
    if (!current || reissued || current.build !== build || current.match !== observation.context.match) {
      stop(seat);
      let instance;
      try { instance = worker(); }
      catch { reply(seat, window, observation.id, null, undefined, 'worker-error'); return; }
      current = { worker: instance, build, match: observation.context.match, ready: false, seat };
      slots.set(seat, current);
      const local = current;
      local.worker.onmessage = ({ data }) => {
        if (slots.get(seat) !== local) return;
        if (data.ready) { local.ready = true; queue(local); return; }
        if (!local.waiting || (data.id !== local.observation.id && !(data.error && data.id == null))) return;
        local.waiting = false;
        clearTimeout(local.timer);
        reply(seat, local.window, local.observation.id, data.error ? null : data.action, data.error ? undefined : data.placement,
          data.error ? data.message : undefined);
        if (data.error) stop(seat);
      };
      local.worker.onmessageerror = local.worker.onerror = () => {
        if (slots.get(seat) !== local) return;
        if (local.waiting) reply(seat, local.window, local.observation.id, null, undefined, 'worker-error');
        stop(seat);
      };
      try { local.worker.postMessage(sources); }
      catch { stop(seat); reply(seat, window, observation.id, null, undefined, 'worker-error'); return; }
    }
    current.observation = current.window !== window && history.size
      ? { ...observation, battleHistory: [...history.values()] } : observation;
    current.window = window;
    current.waiting = true;
    clearTimeout(current.timer);
    const { budgetMs, untimed } = observation.context;
    current.timer = untimed ? null : setTimeout(() => {
      if (slots.get(seat) !== current || !current.waiting || current.observation.id !== observation.id) return;
      reply(seat, window, observation.id, null, undefined, 'worker-timeout');
      stop(seat);
    }, Math.max(1, Math.min(0x7fffffff, budgetMs)));
    queue(current);
  });
  net.on('m.aiDecisionEnd', ({ seat, window, reason }) => {
    if (replies.get(seat)?.window === window) cancelReply(seat);
    const current = slots.get(seat);
    if (current?.window !== window) return;
    clearTimeout(current.timer);
    if (current.waiting || (reason && reason !== 'yield')) stop(seat);
  });
  const stopWork = () => {
    for (const seat of replies.keys()) cancelReply(seat);
    for (const seat of slots.keys()) stop(seat);
  };
  const stopAll = () => {
    stopWork();
    histories.clear();
    matchId = undefined;
  };
  // Leaving clears room membership before the driver can send a final
  // m.aiDecisionEnd. Taking over an AI can change identity in the same room.
  store?.subscribe((next, prev) => {
    const changedPlayer = prev.me?.playerId != null && prev.me.playerId !== next.me?.playerId;
    const leftMatch = prev.room && (!next.room || prev.room.code !== next.room.code || (prev.room.inMatch && !next.room.inMatch));
    if (changedPlayer || leftMatch) stopAll();
  });
  net.on('status', ({ status }) => {
    if (status === 'closed') stopAll();
    else if (status === 'connecting' || status === 'reconnecting') stopWork();
  });
  net.on('m.result', stopAll);
  net.on('room.closed', stopAll);
}
