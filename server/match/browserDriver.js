// Each assigned seat owns one decision window. The browser returns player intents,
// never a changed board. Upstream handlers keep the economy, pool and turn rules.
import { randomUUID } from 'node:crypto';
import { ERR, PHASE } from '../../shared/constants.js';
import { isPlacementDiagnostic } from '../../shared/roomAi.js';
import { battleReport, commandAllowed, observation, verbs } from './browserObservation.js';
import { OK, fail } from './match/common.js';

const MAX_ACTIONS = 64;
const PICK_MS = 5000;

export class BrowserBotDriver {
  constructor(match, config) {
    this.match = match;
    this.bySeat = new Map(config.map(entry => [entry.seat, entry]));
    this.windows = new Map();
    this.unavailable = new Set();
    this.results = new Map();
  }

  // A regulation briefing has one shared choice. Skill picks are independent,
  // once per delegated seat per revision, after that choice is settled.
  startBriefing() {
    const m = this.match;
    if (m.bondChoice?.picked !== null) return false;
    const revision = m.setupRevision;
    const valid = () => m.phase === PHASE.INFO_CHECK && m.setupRevision === revision && m.bondChoice?.picked === null;
    return m.order.some(bot => this.start(bot, {
      kind: 'briefing', valid, complete: () => !valid(),
      fallback: () => m.pickBotBondGroup(bot),
      settled: () => m.later(0, () => m.maybeEndInfo()),
    }));
  }

  startLoadouts() {
    const m = this.match;
    const revision = m.setupRevision;
    if (this.hasWindow('briefing')) return true;
    if (this.loadoutRevision !== revision) {
      this.loadoutRevision = revision;
      for (const bot of m.order) {
        let submitted = false;
        this.start(bot, {
          kind: 'loadout',
          valid: () => m.phase === PHASE.INFO_CHECK && m.setupRevision === revision && !submitted,
          complete: () => submitted,
          setSkills: entries => {
            if (m.setupVote) return fail(ERR.WRONG_PHASE);
            if (!bot.setLoadout(entries, undefined, { delegatedSkills: true })) return fail(ERR.BAD_TARGET);
            submitted = true;
            m.markPrivate(bot);
            return OK;
          },
          fallback: () => {}, // keep the current loadout
          settled: () => m.later(0, () => m.maybeEndInfo()),
        });
      }
    }
    return this.hasWindow('loadout');
  }

  hasWindow(kind) {
    for (const w of this.windows.values()) if (w.decision.kind === kind && w.decision.valid()) return true;
    return false;
  }

  startRecruit(bot) {
    const m = this.match;
    if (!this.bySeat.has(bot.seat)) return false;
    // Use the same roster as the built-in picker so the strategy can name legal slots.
    if (!Object.keys(bot.diy ?? {}).length) bot.synthesizeBotRoster(m._diyOff(), m.gd.diyBringLimits);
    return this.start(bot, {
      kind: 'recruit',
      valid: () => m.phase === PHASE.CUSTOM_CHECK && bot.diyBring == null,
      complete: () => bot.diyBring != null,
      fallback: () => { m._applyDiyBring(bot, m._diyChoice(bot)); m.maybeEndCustom(); },
    });
  }

  start(bot, decision) {
    const m = this.match;
    const assignment = this.bySeat.get(bot.seat);
    if (!assignment || !bot.isBot || bot.privateSeat || !bot.alive || this.unavailable.has(assignment.playerId)
      || m.ended || m.disposed || !Object.hasOwn(verbs, decision.kind) || !decision.valid()) return false;

    const previous = this.windows.get(bot.seat);
    if (previous?.decision.valid()) {
      // Plugin windows are distinguished by sequence, including equal offer ids.
      // Preserve a queued prep/card turn when a non-blocking offer overlaps it.
      if (previous.decision.kind !== 'offer') return decision.kind === previous.decision.kind;
      if (previous.decision.key !== decision.key) previous.pending.set(decision.key ?? decision.kind, decision);
      return true;
    }
    if (previous) this.finish(previous, previous.request ? 'superseded' : undefined);

    const now = m.sched.now();
    const deadline = decision.deadline ?? m.deadline;
    const phaseEnd = deadline > 0 ? deadline : Infinity;
    const until = decision.kind === 'prep' ? phaseEnd : Math.min(phaseEnd, now + PICK_MS);
    if (until <= now) return false;
    const w = { ...assignment, bot, decision, until, remaining: MAX_ACTIONS, id: randomUUID(), pending: new Map() };
    this.windows.set(bot.seat, w);
    if (Number.isFinite(until)) w.timer = m.later(until - now, () => this.finish(w, 'timeout'));
    this.send(w);
    return true;
  }

  send(w, feedback) {
    w.request = randomUUID();
    w.feedback = feedback;
    const frame = observation(this.match, w, feedback, this.results.get(w.seat));
    this.match.sendTo(w.playerId, { t: 'm.aiDecision', seat: w.seat, window: w.id, build: w.bundle.build, observation: frame });
  }

  receive(playerId, { seat, id, action, placement, failure }) {
    const m = this.match;
    const w = this.windows.get(seat);
    if (!w?.request || w.request !== id || w.playerId !== playerId || this.unavailable.has(playerId)) return fail(ERR.BAD_TARGET);
    if (m.disposed || m.ended || !w.bot.isBot || !w.decision.valid() || m.sched.now() >= w.until) {
      this.finish(w, 'timeout');
      return fail(ERR.WRONG_PHASE);
    }

    // Consume the id before any game callback. Rejected intents also use one attempt.
    w.request = null;
    if (action === null) {
      const detail = typeof failure === 'string' && failure.length <= 160 ? failure : null;
      this.finish(w, detail ? 'error' : 'yield', detail);
      return OK;
    }
    w.remaining--;
    const result = this.apply(w, action, placement);
    if (this.windows.get(seat) !== w) return OK;
    if (w.decision.complete() || !w.decision.valid()) this.finish(w);
    else if (!w.remaining) this.finish(w, 'limit');
    else if (m.sched.now() >= w.until) this.finish(w, 'timeout');
    else this.send(w, result.error ? { error: result.error } : OK);
    return OK;
  }

  apply(w, action, placement) {
    const m = this.match;
    const { bot, decision, playerId, bundle } = w;
    if (!commandAllowed(decision, action)) return fail(ERR.BAD_MSG);
    const actor = { actor: 'client-ai', operatorId: playerId, build: bundle.build, strategy: bundle.id };
    if (action.t === 'g.aiLoadout') {
      return m.journal.observe(bot, actor, action, () => decision.setSkills(action.entries));
    }
    const at = action.t === 'g.ready' && { round: m.round, phase: m.phase, time: m.sched.now(),
      stageId: m.stageId, field: m.deployFieldOf(bot) };
    const result = m._handleSeatIntent(bot, action, actor);
    if (at && !result.error) m.journal.placement(bot, actor, isPlacementDiagnostic(placement) ? placement : null, at);
    if (action.t === 'g.move' && result.error) m.journal.rejectedMove(bot, actor, action, result.error);
    return result;
  }

  finish(w, reason, detail = null) {
    if (this.windows.get(w.seat) !== w) return;
    const m = this.match;
    this.windows.delete(w.seat);
    m.cancel(w.timer);
    m.sendTo(w.playerId, { t: 'm.aiDecisionEnd', seat: w.seat, window: w.id, ...(reason && { reason }) });
    if (m.ended || m.disposed || !w.bot.isBot) return;
    if (reason && w.decision.valid()) {
      if (reason !== 'yield' || w.decision.kind !== 'loadout') {
        m.journal.record(w.bot, { actor: 'system', kind: 'clientFallback', reason, strategy: w.bundle.id,
          ...(detail && { detail }) });
      }
      w.decision.fallback();
    }
    w.decision.settled?.();
    if (w.pending.size) m.later(0, () => {
      for (const next of w.pending.values()) {
        if (m.ended || m.disposed || !w.bot.isBot) return;
        if (next.valid() && !this.start(w.bot, next)) next.fallback();
      }
    });
  }

  releaseSeat(seat) {
    this.bySeat.delete(seat);
    this.results.delete(seat);
    const w = this.windows.get(seat);
    if (w) this.finish(w, 'handover');
  }

  disconnect(playerId) {
    this.unavailable.add(playerId);
    for (const w of this.windows.values()) if (w.playerId === playerId) this.finish(w, 'disconnect');
  }

  reconnect(playerId, resumed = false) {
    this.unavailable.delete(playerId);
    if (!resumed) return;
    for (const w of this.windows.values()) {
      if (w.playerId !== playerId || !w.request) continue;
      if (!w.decision.valid()) this.finish(w);
      else if (this.match.sched.now() >= w.until) this.finish(w, 'timeout');
      else this.send(w, w.feedback);
    }
  }

  observe(ps, hook, event) {
    if (hook === 'onBattleResult' && event?.result && this.bySeat.has(ps.seat)) {
      this.results.set(ps.seat, battleReport(this.match.round, event));
    }
  }

  close() {
    for (const w of this.windows.values()) this.finish(w);
  }
}
