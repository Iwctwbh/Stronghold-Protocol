import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ERR } from '../../shared/constants.js';
import { C2S, validateC2S } from '../../shared/protocol.js';
import { DEFAULT_VERSION } from '../../shared/versions.js';

export const AI_BOT_API = 'sp-aibot/1';
const MAX_INTENTS = 64;
const WINDOW_BUDGET_MS = 5000;
const ENTRY = fileURLToPath(new URL('./aiBotChild.js', import.meta.url));
const RUNTIME_READ = [
  './aiBotChild.js', '../../package.json', '../../node_modules', '../../shared/plugins/sandbox.js', '../../shared/sha256.js',
  '../sim/detmath.js',
].map(path => '--allow-fs-read=' + fileURLToPath(new URL(path, import.meta.url)));
const actions = {
  band: ['g.band', 'g.bandSkip', 'g.bandFocus'],
  card: ['g.choice'],
  offer: ['g.offer', 'g.offerRefresh'],
  prep: ['g.buy', 'g.sell', 'g.move', 'g.refresh', 'g.freeze', 'g.levelUp', 'g.equip', 'g.unequip', 'g.art',
    'g.destroy', 'g.reward', 'g.choice', 'g.command', 'g.commandChoice', 'g.ready'],
};
const publicKeys = ['phase', 'round', 'modeId', 'difficulty', 'stageId', 'factions', 'disabledBonds', 'drawnDisabledBonds',
  'bannedChess', 'bondDraw', 'bossId', 'bossRound', 'hiddenRound', 'bossPairs', 'players', 'draft', 'sp',
  'teamLp', 'offers', 'uniteResult'];
const ownKeys = ['playerId', 'seat', 'lp', 'funds', 'bandId', 'command', 'commandDraft', 'canReady', 'personalChoice', 'shop',
  'hand', 'temp', 'stashCount', 'board', 'prepMapChars', 'deployCap', 'deployCount', 'bonds', 'effects', 'nextEnemies',
  'loadout', 'ops', 'standIns', 'diy', 'diyBanned', 'diyBring', 'bossMate', 'stats'];
const select = (view, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(view, key)).map(key => [key, view[key]]));

export function aiBotObservation(match, player, job, id, budgetMs, feedback, battle) {
  const { kind, remaining, plugin } = job;
  const own = select(player.privateView(), ownKeys);
  const wire = match.publicView();
  const state = select(wire, publicKeys);
  if (wire.hiddenRound != null && wire.round >= wire.hiddenRound && wire.hiddenBossId) state.hiddenBossId = wire.hiddenBossId;
  if (Array.isArray(wire.offers)) {
    state.offers = wire.offers.map(offer => ({ ...offer, seats: offer.seats.filter(seat => seat.playerId === player.playerId) }));
  }
  const context = {
    kind, gameVersion: match.gd.config.version?.id ?? DEFAULT_VERSION, actions: actions[kind], remaining, budgetMs,
    forecastEnabled: match.botForecastEnabled,
  };
  if (kind === 'band') context.bands = match.gd.bandIds().filter(band => !match.bandTaken(band, player.playerId));
  if (kind === 'prep') {
    own.deployTiles = Array.from(player.deployMap(), ([tile, type]) => {
      const [row, col] = tile.split(',').map(Number);
      return { row, col, type };
    });
  }
  const strategy = select(plugin.identity, ['id', 'name', 'version']);
  return { v: AI_BOT_API, id, strategy, context, public: state, own,
    ...(feedback && { feedback }), ...(battle && { battle }) };
}

function checkedIntent(kind, intent) {
  if (!intent || !actions[kind].includes(intent.t)) return null;
  const schema = C2S[intent.t];
  if (Object.keys(intent).some(key => key !== 't' && (key === '$optional' || !Object.hasOwn(schema, key)))
    || validateC2S(intent) !== null || (intent.t === 'g.ready' && !intent.ready)) return null;
  return intent;
}

/** Runs referee-validated human actions from a pinned, operator-installed sandbox. */
export class MatchAiBots {
  constructor(match, plugins) {
    this.match = match;
    this.plugins = plugins;
    this.jobs = new Map();
    this.lastBattles = new Map();
  }

  identity(seat) { return this.plugins[seat]?.identity; }

  observe(player, hook, event) {
    if (hook !== 'onBattleResult' || !this.identity(player.seat) || !event.result) return;
    const r = event.result;
    this.lastBattles.set(player.seat, {
      round: this.match.round, killed: r.killed, total: r.total, lpLoss: event.lpLoss,
      ...(event.boss && { boss: true }),
      units: (r.unitStats || []).filter(unit => unit.kind === 'op').map(unit => ({
        uid: unit.uid, id: unit.defId, dmg: unit.dmg, heal: unit.heal, taken: unit.taken, kills: unit.kills,
      })),
    });
  }

  start(player, decision) {
    const plugin = this.plugins[player.seat];
    const m = this.match;
    if (!plugin || !player.isBot || !player.alive || !actions[decision.kind] || m.ended || m.disposed) return false;
    const key = player.seat + ':' + (decision.key ?? decision.kind);
    const prior = this.jobs.get(key);
    if (prior) this.closeJob(prior);
    const now = m.sched.now();
    const phaseDeadline = decision.deadline ?? m.deadline;
    const budget = Math.floor(Math.min(WINDOW_BUDGET_MS, phaseDeadline > 0 ? (phaseDeadline - now) / 2 : Infinity));
    if (budget <= 0) return false;
    let child;
    try {
      child = fork(ENTRY, [], {
        windowsHide: true, env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        execArgv: ['--permission', ...RUNTIME_READ, '--max-old-space-size=64'],
      });
    } catch {
      m.logBotOperation(player, 'pluginFallback', { reason: 'script', strategy: plugin.identity.id });
      return false;
    }
    const job = { key, player, decision, kind: decision.kind, plugin, child, sequence: 0, remaining: MAX_INTENTS,
      deadline: now + budget, wallDeadline: performance.now() + budget };
    this.jobs.set(key, job);
    child.on('message', reply => m.guard(() => this.receive(job, reply)));
    child.on('error', () => m.guard(() => this.fallback(job, 'script')));
    child.on('exit', () => m.guard(() => this.fallback(job, 'script')));
    job.timer = m.later(budget, () => this.fallback(job, 'timeout'));
    this.request(job);
    return true;
  }

  active(job) {
    return this.jobs.get(job.key) === job && !this.match.ended && !this.match.disposed
      && job.player.alive && job.player.botControlled && job.decision.valid();
  }

  closeJob(job) {
    this.jobs.delete(job.key);
    this.match.cancel(job.timer);
    job.child.kill();
  }

  request(job, feedback = null) {
    if (!this.active(job)) { this.closeJob(job); return; }
    const left = Math.ceil(job.wallDeadline - performance.now());
    if (left <= 0) { this.fallback(job, 'timeout'); return; }
    const id = ++job.sequence;
    const observation = aiBotObservation(this.match, job.player, job, id, left, feedback, this.lastBattles.get(job.player.seat));
    job.child.send({ id, observation: JSON.stringify(observation),
      ...(id === 1 && { sources: job.plugin.sources }) }, error => {
      if (error) this.match.guard(() => this.fallback(job, 'script'));
    });
  }

  receive(job, reply) {
    if (this.jobs.get(job.key) !== job) return;
    if (!this.active(job)) { this.closeJob(job); return; }
    if (this.match.sched.now() >= job.deadline || performance.now() >= job.wallDeadline) { this.fallback(job, 'timeout'); return; }
    if (reply?.id !== job.sequence || reply.error || typeof reply.action !== 'string') {
      this.fallback(job, reply?.error === 'script' ? 'script' : 'reply');
      return;
    }
    let action;
    try { action = JSON.parse(reply.action); } catch { this.fallback(job, 'reply'); return; }
    if (action === null) { this.fallback(job, 'yield'); return; }
    const intent = checkedIntent(job.kind, action);
    job.remaining--;
    const result = intent ? this.match._handleSeatIntent(job.player, intent) : { error: ERR.BAD_MSG };
    if (!this.active(job) || job.decision.complete()) {
      if (this.jobs.get(job.key) === job) this.closeJob(job);
      return;
    }
    if (!job.remaining) { this.fallback(job, 'limit'); return; }
    this.request(job, result?.error ? { error: result.error } : { ok: true });
  }

  fallback(job, reason) {
    if (this.jobs.get(job.key) !== job) return;
    const active = this.active(job);
    this.closeJob(job);
    if (active) {
      this.match.logBotOperation(job.player, 'pluginFallback', { reason, strategy: job.plugin.identity.id });
      job.decision.fallback();
    }
  }

  close() { for (const job of this.jobs.values()) this.closeJob(job); }
}
