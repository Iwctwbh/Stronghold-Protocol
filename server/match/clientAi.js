import { randomUUID } from 'node:crypto';
import { ERR } from '../../shared/constants.js';
import { C2S, validateC2S } from '../../shared/protocol.js';
import { DEFAULT_VERSION } from '../../shared/versions.js';

const AI_BOT_API = 'sp-aibot/1';
const OK = Object.freeze({ ok: true });
const actions = {
  briefing: ['g.bondGroup'],
  recruit: ['g.diyBring'],
  band: ['g.band', 'g.bandSkip', 'g.bandFocus'],
  card: ['g.choice'],
  offer: ['g.offer', 'g.offerRefresh'],
  prep: ['g.buy', 'g.sell', 'g.move', 'g.refresh', 'g.freeze', 'g.levelUp', 'g.equip', 'g.unequip', 'g.art',
    'g.destroy', 'g.reward', 'g.choice', 'g.command', 'g.commandChoice', 'g.ready'],
};
const publicKeys = ['phase', 'round', 'modeId', 'difficulty', 'stageId', 'factions', 'disabledBonds', 'drawnDisabledBonds',
  'bannedChess', 'bondDraw', 'bossId', 'bossRound', 'hiddenRound', 'bossPairs', 'players', 'draft', 'sp',
  'teamLp', 'offers', 'uniteResult', 'setupRevision', 'bondChoice', 'diyCheck', 'lastRound'];
const ownKeys = ['playerId', 'seat', 'lp', 'ready', 'funds', 'bandId', 'command', 'commandDraft', 'canReady', 'personalChoice', 'shop',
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
    kind, window: job.window, gameVersion: match.gd.config.version?.id ?? DEFAULT_VERSION, actions: actions[kind], remaining, budgetMs,
    forecastEnabled: match.botForecastEnabled !== false,
  };
  if (kind === 'band') context.bands = match.gd.bandIds().filter(band => !match.bandTaken(band, player.playerId));
  if (kind === 'recruit') own.diyBanned = match._diyBannedSlots(player);
  if (kind === 'prep' || kind === 'card') {
    own.side = match.deployFieldOf(player);
    own.scouted = match.alivePlayers().filter(seat => seat !== player).map(seat => {
      const { units, side, nextEnemies } = match.prepFieldMeta(seat);
      return { playerId: seat.playerId, units: units.filter(unit => unit.ownerId === seat.playerId), side, nextEnemies };
    });
    own.deployTiles = Array.from(player.deployMap(), ([tile, type]) => {
      const [row, col] = tile.split(',').map(Number);
      return { row, col, type };
    });
  }
  const strategy = select(plugin, ['id', 'name', 'version', 'build']);
  return { v: AI_BOT_API, id, strategy, context, public: state, own,
    ...(feedback && { feedback }), ...(battle && { battle }) };
}


function allowed(kind, intent) {
  if (!intent || !actions[kind].includes(intent.t) || validateC2S(intent) !== null) return false;
  const schema = C2S[intent.t];
  return Object.keys(intent).every(key => key === 't' || (key !== '$optional' && Object.hasOwn(schema, key)))
    && (intent.t !== 'g.ready' || intent.ready === true);
}

/** A temporary seat authority. Only the assigned room member can consume the outstanding request. */
export class ClientAi {
  constructor(match, assignments) {
    this.match = match;
    this.assignments = new Map(assignments.map(a => [a.seat, a]));
    this.pending = new Map();
    this.offline = new Set();
    this.lastBattles = new Map();
  }

  observe(player, hook, event) {
    if (hook !== 'onBattleResult' || !this.assignments.has(player.seat) || !event.result) return;
    const r = event.result;
    this.lastBattles.set(player.seat, { round: this.match.round, killed: r.killed, total: r.total, lpLoss: event.lpLoss,
      leaked: (r.leaked ?? []).map(enemy => ({ enemyKey: enemy.enemyKey, counted: enemy.counted, fly: enemy.fly, lpr: enemy.lpr })),
      perfect: r.perfect, cleared: r.reason === 'cleared', time: r.time,
      units: (r.unitStats || []).filter(unit => unit.kind === 'op').map(unit => ({
        uid: unit.uid, id: unit.defId, dmg: unit.dmg, heal: unit.heal, taken: unit.taken, kills: unit.kills,
      })) });
  }

  start(player, decision) {
    const assignment = this.assignments.get(player.seat);
    const m = this.match;
    if (!player.isBot || !player.alive || !assignment || !this.canOperate(assignment.playerId) || m.disposed || m.ended) return false;
    const prior = this.pending.get(player.seat);
    if (prior) {
      if (prior.decision.valid()) return true;
      this.end(prior);
    }
    const now = m.sched.now();
    const until = decision.deadline ?? m.deadline;
    const budget = Math.floor(Math.min(decision.kind === 'prep' ? 12000 : 5000, until > 0 ? (until - now) / 2 : Infinity));
    if (budget <= 0) return false;
    const job = { player, decision, assignment, kind: decision.kind, plugin: assignment.plugin,
      remaining: 64, deadline: now + budget, window: randomUUID() };
    this.pending.set(player.seat, job);
    job.timer = m.later(budget, () => this.end(job, 'timeout'));
    this.request(job);
    return true;
  }

  active(job) {
    const m = this.match;
    return !m.ended && !m.disposed && job.player.isBot && job.player.alive && job.player.botControlled && job.decision.valid();
  }

  canOperate(playerId) {
    const operator = this.match.players.get(playerId) || this.match.spectators.get(playerId);
    return operator?.connected === true && !operator.isBot && !operator.left && !this.offline.has(playerId);
  }

  request(job, feedback) {
    const m = this.match;
    job.id = randomUUID();
    m.sendTo(job.assignment.playerId, { t: 'm.aiDecision', seat: job.player.seat, window: job.window,
      build: job.plugin.build, observation: aiBotObservation(m, job.player, job, job.id,
        Math.max(0, job.deadline - m.sched.now()), feedback, this.lastBattles.get(job.player.seat)) });
  }

  receive(playerId, { seat, id, action }) {
    const job = this.pending.get(seat);
    const m = this.match;
    if (!job || job.assignment.playerId !== playerId || !this.canOperate(playerId) || job.id !== id) return { error: ERR.BAD_TARGET };
    if (!this.active(job) || m.sched.now() >= job.deadline) {
      this.end(job, 'timeout');
      return { error: ERR.WRONG_PHASE };
    }
    job.id = null;
    if (action === null) { this.end(job, 'yield'); return OK; }
    job.remaining--;
    let result = { error: ERR.BAD_MSG };
    if (allowed(job.kind, action)) {
      const prior = m.clientAiApplying;
      m.clientAiApplying = { playerId: job.player.playerId, strategy: job.plugin.id, build: job.plugin.build };
      try { result = m._handleSeatIntent(job.player, action); } finally { m.clientAiApplying = prior; }
    }
    if (!this.active(job) || job.decision.complete()) this.end(job);
    else if (!job.remaining) this.end(job, 'limit');
    else this.request(job, result?.error ? { error: result.error } : OK);
    return OK;
  }

  end(job, reason) {
    if (this.pending.get(job.player.seat) !== job) return;
    const m = this.match;
    this.pending.delete(job.player.seat);
    m.cancel(job.timer);
    m.sendTo(job.assignment.playerId, { t: 'm.aiDecisionEnd', seat: job.player.seat, window: job.window, ...(reason && { reason }) });
    if (reason && this.active(job)) {
      m.logBotOperation(job.player, 'clientFallback', { reason, strategy: job.plugin.id, build: job.plugin.build });
      job.decision.fallback();
    }
  }

  reconnect(playerId) { this.offline.delete(playerId); }

  disconnect(playerId) {
    this.offline.add(playerId);
    for (const job of this.pending.values()) if (job.assignment.playerId === playerId) this.end(job, 'disconnect');
  }

  close() { for (const job of this.pending.values()) this.end(job); }
}
