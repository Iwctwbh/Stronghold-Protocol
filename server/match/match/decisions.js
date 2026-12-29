// Browser decisions and spectator controls use the same scheduler and validation as a normal Match.
// Installed on Match.prototype by Match.js. A room without a delegation never opens an AI window.
import { createHmac, randomBytes } from 'node:crypto';
import { ERR, PHASE } from '../../../shared/constants.js';
import { deriveSeed } from '../../sim/rng.js';
import { BrowserBotDriver } from '../browserDriver.js';
import { MatchJournal } from '../matchJournal.js';
import { OK, fail } from './common.js';

export function initDecisions(m, opts) {
  const scale = opts.playerDecisionTimeScale;
  m.playerDecisionTimeScale = !m.test && Number.isFinite(scale) && scale > 0 && scale <= 1000 ? scale : 1;
  if (opts.botForecast === false) m.botRehearsal = 0;
  m.browserBots = opts.browserBots?.length ? new BrowserBotDriver(m, opts.browserBots) : null;
  m.roundControllers = Array.isArray(opts.roundControllers) && !m.humans().length
    ? new Set(opts.roundControllers.filter(id => m.spectators.has(id))) : null;
  m.roundConfirmations = null;
  m.fillRoundController();
  m.journal = new MatchJournal(m);

  // Live battle specs are public. Keep the match's shop, draft and wave streams private.
  m.battleKey = opts.liveRoom ? randomBytes(32) : null;
  if (m.battleKey) m.battlePrefix = randomBytes(12).toString('hex');
}

export class MatchDecisions {
  battleSeed(salt) {
    if (!this.battleKey) return deriveSeed(this.seed, salt);
    return createHmac('sha256', this.battleKey).update(salt).digest().readUInt32LE(0) || 1;
  }

  decisionSeconds(seconds, player = null, includeDelegates = false) {
    if (!(seconds > 0) || this.test || this.playerDecisionTimeScale === 1) return seconds;
    const scale = player ? !player.botControlled : this.alivePlayers().some(p =>
      !p.botControlled || (includeDelegates && p.isBot && this.browserBots?.bySeat.has(p.seat)));
    return scale ? seconds * this.playerDecisionTimeScale : seconds;
  }

  setDecisionDeadline(seconds, fn, player = null) {
    const duration = this.decisionSeconds(seconds, player, this.phase === PHASE.PREP);
    this.setDeadline(duration, fn);
    if (duration !== seconds && this.deadline > 0) this.decisionTotalSeconds = this.scaled(duration * 1000) / 1000;
  }

  // Keep configured upstream strategies (including optional external ones) as the next handler.
  delegateBotTurn(ps, decision, strategy = this.botFor(ps)) {
    return this.browserBots?.start(ps, decision) || strategy.decide?.(this, ps, decision);
  }

  fillRoundController() {
    if (!this.roundControllers || this.roundControllers.size) return;
    const next = this.spectators.keys().next().value;
    if (next) this.roundControllers.add(next);
  }

  // Only an all-bot room has controllers. A new viewer cannot displace a confirmed one.
  confirmRound(ps, { round, on }) {
    if (!this.roundControllers?.has(ps.playerId)) return fail(ERR.SPECTATOR);
    if (this.phase !== PHASE.PREP || !this.roundConfirmations) return fail(ERR.WRONG_PHASE);
    if (round !== this.round) return fail(ERR.BAD_TARGET);
    if (on) this.roundConfirmations.add(ps.playerId);
    else this.roundConfirmations.delete(ps.playerId);
    this.markPublic();
    this.maybeEndPrep();
    return OK;
  }

  roundApproved() {
    if (!this.roundControllers) return true;
    if (!this.roundConfirmations) {
      this.roundConfirmations = new Set();
      this.setDeadline(0);
      this.markPublic();
    }
    return this.roundControllers.size > 0 && [...this.roundControllers].every(id => this.roundConfirmations.has(id));
  }
}
