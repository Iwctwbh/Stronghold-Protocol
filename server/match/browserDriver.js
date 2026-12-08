import { randomUUID } from 'node:crypto';
import { ERR, PHASE } from '../../shared/constants.js';
import { C2S, DIRS, validateC2S } from '../../shared/protocol.js';
import { AI_API, isPlacementDiagnostic } from '../../shared/roomAi.js';
import { DEFAULT_VERSION } from '../../shared/versions.js';
import { bountyCard } from './choices.js';

const verbs = {
  briefing: ['g.bondGroup'],
  loadout: ['g.aiLoadout'],
  recruit: ['g.diyBring'],
  band: ['g.band', 'g.bandSkip', 'g.bandFocus'],
  card: ['g.choice'],
  offer: ['g.offer', 'g.offerRefresh'],
  prep: ['g.buy', 'g.sell', 'g.move', 'g.refresh', 'g.freeze', 'g.levelUp', 'g.equip', 'g.unequip', 'g.art',
    'g.destroy', 'g.reward', 'g.choice', 'g.command', 'g.commandChoice', 'g.ready'],
};
const publicFields = 'phase round modeId difficulty stageId factions disabledBonds drawnDisabledBonds bannedChess bondDraw bossId bossRound hiddenRound bossPairs players draft sp teamLp uniteResult setupRevision bondChoice diyCheck lastRound'.split(' ');
const seatFields = 'playerId seat lp ready funds bandId command commandDraft canReady personalChoice shop hand temp stashCount board prepMapChars deployCap deployCount bonds effects nextEnemies loadout ops standIns diy diyBanned diyBring bossMate stats'.split(' ');
const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
const ok = Object.freeze({ ok: true });

function observation(m, window, feedback, battle) {
  const { bot, decision, request, id, until, remaining, bundle } = window;
  const kind = decision.kind;
  const pub = m.publicView();
  const own = pick(bot.privateView(), seatFields);
  const state = pick(pub, publicFields);
  if (pub.hiddenRound != null && pub.round >= pub.hiddenRound && pub.hiddenBossId) state.hiddenBossId = pub.hiddenBossId;
  if (Array.isArray(pub.offers)) state.offers = pub.offers.map(offer => ({ ...offer, seats: offer.seats.filter(s => s.playerId === bot.playerId) }));
  const context = { kind, window: id, match: m.roomCode + ':' + (m.opts.matchNo ?? 1), gameVersion: m.gd.config.version?.id ?? DEFAULT_VERSION, actions: verbs[kind],
    budgetMs: Math.max(0, until - m.sched.now()), remaining, forecastEnabled: m.opts.botForecast !== false, operationIntervalMs: 0 };
  if (kind === 'band') context.bands = m.gd.bandIds().filter(band => !m.bandTaken(band, bot.playerId));
  if (kind === 'recruit') own.diyBanned = m._diyBannedSlots(bot);
  if (kind === 'prep' || kind === 'card') {
    own.side = m.deployFieldOf(bot);
    own.scouted = m.alivePlayers().filter(ps => ps !== bot).map(ps => {
      const { units, side, nextEnemies } = m.prepFieldMeta(ps);
      return { playerId: ps.playerId, units: units.filter(unit => unit.ownerId === ps.playerId), side, nextEnemies };
    });
    own.deployTiles = Array.from(bot.deployMap(), ([key, type]) => {
      const [row, col] = key.split(',').map(Number);
      return { row, col, type };
    });
    own.activeBounties = (bot.bounties ?? []).map(({ id, card, roundsLeft }) => ({
      id, roundsLeft: roundsLeft >= 90 ? null : roundsLeft, card: bountyCard(bot.gd, card),
    }));
  }
  const frame = { v: AI_API, id: request, strategy: pick(bundle, ['id', 'name', 'version', 'build']),
    context, public: state, own, ...(feedback && { feedback }), ...(battle && { battle }) };
  // Optional view fields are omitted across both Node IPC and WebSocket transports.
  return JSON.parse(JSON.stringify(frame));
}

function commandAllowed(kind, action) {
  const allowed = action && verbs[kind]?.includes(action.t) && validateC2S(action) === null
    && Object.keys(action).every(key => key === 't' || (key !== '$optional' && Object.hasOwn(C2S[action.t], key)))
    && (action.t !== 'g.ready' || action.ready === true);
  if (!allowed || action.t !== 'g.move') return allowed;
  const to = action.to;
  const keys = to.area === 'board' ? ['area', 'row', 'col', 'dir'] : ['area', 'idx'];
  return Object.keys(to).every(key => keys.includes(key)) && (!Object.hasOwn(to, 'dir') || DIRS.includes(to.dir));
}

export class BrowserBotDriver {
  constructor(match, config) {
    this.match = match;
    this.bySeat = new Map(config.map(entry => [entry.seat, entry]));
    this.windows = new Map();
    this.unavailable = new Set();
    this.results = new Map();
    this.loadoutRevision = null;
  }

  start(bot, decision) {
    const m = this.match;
    const assignment = this.bySeat.get(bot.seat);
    if (!bot.isBot || !bot.alive || !assignment || this.unavailable.has(assignment.playerId)
        || !verbs[decision.kind] || m.ended || m.disposed) return false;
    const old = this.windows.get(bot.seat);
    if (old && old.decision.valid()) return true;
    if (old) this.finish(old);
    const now = m.sched.now();
    const deadline = decision.deadline || m.deadline;
    const phaseLeft = deadline > 0 ? Math.max(0, deadline - now) : Infinity;
    const budget = Math.min(decision.kind === 'prep' ? 60000 : 5000, phaseLeft);
    if (budget < 1) return false;
    const window = { ...assignment, bot, decision, id: randomUUID(), until: now + budget, remaining: 64 };
    this.windows.set(bot.seat, window);
    this.armTimeout(window);
    this.send(window);
    return true;
  }

  startLoadouts() {
    const m = this.match;
    const revision = m.setupRevision;
    if (this.loadoutRevision !== revision) {
      this.loadoutRevision = revision;
      for (const bot of m.order) {
        let submitted = false;
        this.start(bot, {
          kind: 'loadout',
          valid: () => m.phase === PHASE.INFO_CHECK && m.setupRevision === revision && !submitted,
          complete: () => submitted,
          setSkills: entries => {
            if (m.setupVote) return { error: ERR.WRONG_PHASE };
            if (!bot.setLoadout(entries, undefined, { delegatedSkills: true })) return { error: ERR.BAD_TARGET };
            submitted = true;
            m.markPrivate(bot);
            return ok;
          },
          fallback: () => {},
          settled: () => m.later(0, () => m.maybeEndInfo()),
        });
      }
    }
    return [...this.windows.values()].some(w => w.decision.kind === 'loadout' && w.decision.valid());
  }

  armTimeout(window) {
    const m = this.match;
    m.cancel(window.timer);
    window.timer = m.later(window.until - m.sched.now(), () => this.finish(window, 'timeout'));
  }

  send(window, feedback) {
    window.request = randomUUID();
    const { playerId, seat, id, bundle } = window;
    this.match.sendTo(playerId, { t: 'm.aiDecision', seat, window: id, build: bundle.build,
      observation: observation(this.match, window, feedback, this.results.get(seat)) });
  }

  receive(playerId, { seat, id, action, placement, failure }) {
    const window = this.windows.get(seat);
    const m = this.match;
    if (!window || window.playerId !== playerId || window.request !== id || this.unavailable.has(playerId)) return { error: ERR.BAD_TARGET };
    if (m.ended || m.disposed || !window.bot.isBot || !window.decision.valid() || m.sched.now() >= window.until) {
      this.finish(window, 'timeout');
      return { error: ERR.WRONG_PHASE };
    }
    window.request = null;
    if (action === null) {
      const detail = typeof failure === 'string' && failure.length <= 160 ? failure : null;
      this.finish(window, detail ? 'error' : 'yield', detail);
      return ok;
    }
    window.remaining -= 1;
    const metadata = { actor: 'client-ai', operatorId: playerId, build: window.bundle.build, strategy: window.bundle.id };
    const at = { round: m.round, phase: m.phase, time: m.sched.now(), stageId: m.stageId,
      field: window.decision.kind === 'prep' ? m.deployFieldOf(window.bot) : null };
    const allowed = commandAllowed(window.decision.kind, action);
    let result = { error: ERR.BAD_MSG };
    if (allowed) {
      result = action.t === 'g.aiLoadout'
        ? m.journal.observe(window.bot, metadata, action, () => window.decision.setSkills(action.entries))
        : m._handleSeatIntent(window.bot, action, metadata);
    }
    if (window.decision.kind === 'prep' && allowed && window.bot.isBot) {
      if (action.t === 'g.ready' && !result.error) {
        m.journal.placement(window.bot, metadata, isPlacementDiagnostic(placement) ? placement : null, at);
      } else if (action.t === 'g.move' && result.error) {
        m.journal.rejectedMove(window.bot, metadata, action, result.error);
      }
    }
    if (window.decision.complete() || !window.decision.valid()) this.finish(window);
    else if (!window.remaining) this.finish(window, 'limit');
    else {
      const feedback = result.error ? { error: result.error } : ok;
      const respond = () => {
        if (this.windows.get(seat) !== window) return;
        window.responseTimer = null;
        if (!window.decision.valid()) this.finish(window);
        else if (m.sched.now() >= window.until) this.finish(window, 'timeout');
        else this.send(window, feedback);
      };
      respond();
    }
    return ok;
  }

  finish(window, reason, detail = null) {
    if (this.windows.get(window.seat) !== window) return;
    const m = this.match;
    this.windows.delete(window.seat);
    m.cancel(window.timer);
    m.cancel(window.responseTimer);
    m.sendTo(window.playerId, { t: 'm.aiDecisionEnd', seat: window.seat, window: window.id, ...(reason && { reason }) });
    if (reason && !m.ended && !m.disposed && window.bot.isBot && window.decision.valid()) {
      if (reason !== 'yield' || window.decision.kind !== 'loadout') {
        m.journal.record(window.bot, { actor: 'system', kind: 'clientFallback', reason, strategy: window.bundle.id,
          ...(detail && { detail }) });
      }
      window.decision.fallback();
    }
    if (!m.ended && !m.disposed) window.decision.settled?.();
  }

  disconnect(playerId) {
    this.unavailable.add(playerId);
    for (const window of this.windows.values()) if (window.playerId === playerId) this.finish(window, 'disconnect');
  }

  reconnect(playerId) { this.unavailable.delete(playerId); }

  observe(ps, hook, event) {
    const r = event?.result;
    if (hook !== 'onBattleResult' || !this.bySeat.has(ps.seat) || !r) return;
    this.results.set(ps.seat, { round: this.match.round, killed: r.killed, total: r.total, lpLoss: event.lpLoss,
      perfect: r.perfect, ...(event.battle && { cleared: event.battle.reason === 'cleared', time: event.battle.time }),
      leaked: (r.leaked ?? []).map(e => pick(e, ['enemyKey', 'counted', 'fly', 'lpr'])),
      units: (r.unitStats ?? []).filter(u => u.kind === 'op').map(u => ({ id: u.defId, ...pick(u, ['uid', 'dmg', 'heal', 'taken', 'kills']) })) });
  }

  close() { for (const window of this.windows.values()) this.finish(window); }
}
