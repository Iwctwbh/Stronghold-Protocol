// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { rehearsalCap } from './rehearsal.js';
import { deriveSeed } from '../../sim/rng.js';
import { visibleBattleOptions } from './botVisibleWave.js';
import { testSlice } from '../testTrace.js';

function* forecast(m, ps, card, confirm = false) {
  const options = visibleBattleOptions(m, ps, ps.board, [], card);
  if (!options) return null;
  if (confirm) options.seed = deriveSeed(options.seed, 'midgame-bounty-confirmation');
  const battle = m.newBattle(options, { preview: true });
  const limit = rehearsalCap(options.timeLimit);
  for (let tick = 0; tick < limit && !battle.finished; tick++) {
    battle.step();
    yield;
  }
  const result = battle.finished ? battle.result() : null;
  const own = result?.perPlayer?.[ps.playerId];
  if (!own || result.synthetic || result.errors) return null;
  const escaped = own.leaked.filter(leak => leak.counted !== false);
  const leaks = escaped.length;
  const leakCost = escaped.reduce((sum, leak) => sum + (leak.lpr ?? 1), 0);
  const clean = result.reason === 'cleared' && own.perfect !== false && leaks === 0;
  const perfectCoins = clean ? [...(ps.bounties || []).map(bounty => bounty.card), card]
    .reduce((coins, bounty) => coins + (bounty.payout === 'perfect' ? bounty.coin || 0 : 0), 0) : 0;
  const layers = Object.entries(options.players[0].bonds || {}).reduce((sum, [id, bond]) => bond.active
    ? sum + (bond.layers || 0) + (own.layerGains?.[id] || 0) : sum, 0);
  return { clean, coins: (own.coins || 0) + perfectCoins, leaks, leakCost, layers, clearMargin: options.timeLimit - result.time };
}

function* compareBounties(m, ps, cards, baseline, options) {
  let best = baseline;
  let value = yield* forecast(m, ps, cards[best]);
  if (!value) return best;
  for (const idx of options) {
    const result = yield* forecast(m, ps, cards[idx]);
    if (!result?.clean || result.coins <= value.coins) continue;
    value = result;
    best = idx;
  }
  return best;
}

// [ASSUMED] At the first public bounty draft, compare at most two greater
// payouts using the own field as it stands. Only a forecast clean clear
// can change the pick.
export function decideFirstBounty(m, ps, decision, pickDefault) {
  if (decision.kind !== 'card' || m.round !== 3 || m.isSolo || !m.gd.regulationBondDraw
    || !ps.isBot || ps.autoplay || !ps.deployCount) return false;
  const { cards, available, choose } = decision;
  if (!available.every(idx => cards[idx]?.kind === 'bounty')) return false;
  const baseline = pickDefault(m, ps, cards, available);
  const payout = card => (card.coin || 0) * (card.payout === 'perfect' ? 1 : card.count || 1);
  const options = available.filter(idx => payout(cards[idx]) > payout(cards[baseline]))
    .sort((a, b) => payout(cards[b]) - payout(cards[a])).slice(0, 2);
  if (!options.length) {
    choose(baseline);
    return true;
  }
  return runBountyDecision(m, ps, decision, baseline, compareBounties(m, ps, cards, baseline, options));
}

function* compareMidgameBounties(m, ps, cards, baseline, alternatives, {
  requireClean = false, preserveLayers = false, saveSeat = false,
} = {}) {
  const before = yield* forecast(m, ps, cards[baseline]);
  if (!before || before.leaks === 0) return baseline;
  if (saveSeat && before.leakCost < ps.lp) return baseline;
  let best = baseline;
  let result = before;
  for (const idx of alternatives) {
    const next = yield* forecast(m, ps, cards[idx]);
    if (next && (!saveSeat || next.leakCost < ps.lp) && (!requireClean || next.clean)
      && (!preserveLayers || next.layers >= before.layers)
      && (next.leaks < result.leaks || (next.leaks === result.leaks && next.coins > result.coins))) {
      best = idx;
      result = next;
    }
  }
  if (best === baseline || result.leaks >= before.leaks) return baseline;
  const original = yield* forecast(m, ps, cards[baseline], true);
  const proposed = yield* forecast(m, ps, cards[best], true);
  return original && proposed && (!saveSeat || (original.leakCost >= ps.lp && proposed.leakCost < ps.lp))
    && (!requireClean || proposed.clean)
    && (!preserveLayers || proposed.layers >= original.layers) && proposed.leaks <= original.leaks
    && (before.leaks - result.leaks) + (original.leaks - proposed.leaks) >= 2 ? best : baseline;
}

// [ASSUMED] When the existing formation cannot clear the baseline bounty,
// compare two lighter public offers. Preserve the heuristic pick on a tie.
export function decideSaferMidgameBounty(m, ps, decision, pickDefault, {
  allVisible = false, requireClean = false, exact = false, saveSeat = false, round = 9,
} = {}) {
  if (decision.kind !== 'card' || m.round !== round || m.isSolo || !m.gd.regulationBondDraw
    || !ps.isBot || ps.autoplay || !ps.deployCount) return false;
  const { cards, available } = decision;
  if (available.length < 2 || !available.every(idx => cards[idx]?.kind === 'bounty')) return false;
  const baseline = pickDefault(m, ps, cards, available);
  const load = idx => (m.gd.enemy(cards[idx].enemyKey)?.stats?.maxHp || 0) * (cards[idx].count || 1);
  const alternatives = available.filter(idx => idx !== baseline).sort((a, b) => load(a) - load(b));
  const options = allVisible ? alternatives : alternatives.slice(0, 2);
  if (!exact) {
    return runBountyDecision(m, ps, decision, baseline,
      compareMidgameBounties(m, ps, cards, baseline, options, { requireClean, saveSeat }));
  }
  const seat = Object.assign(Object.create(ps), {
    _botPreciseVisibleWave: true, _botTemplateSpawnOrder: true, _botSurvivalBountyTiming: true,
    _botSurvivalPrepLayers: true, _botVisiblePrepBondLayers: true,
  });
  const traced = {
    ...decision,
    choose(index) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.confirmedSaferBounty = {
        changed: index !== baseline, from: cards[baseline].enemyKey, to: cards[index].enemyKey,
      };
      ps._botBudget = budget;
      decision.choose(index);
    },
  };
  return runBountyDecision(m, ps, traced, baseline,
    compareMidgameBounties(m, seat, cards, baseline, options, { requireClean, preserveLayers: true, saveSeat }));
}

function* compareProfitableBounty(m, ps, cards, baseline, alternatives, minMargin) {
  const seat = Object.assign(Object.create(ps), {
    _botPreciseVisibleWave: true, _botTemplateSpawnOrder: true, _botSurvivalBountyTiming: true,
    _botSurvivalPrepLayers: true, _botVisiblePrepBondLayers: true,
  });
  const before = yield* forecast(m, seat, cards[baseline]);
  if (!before?.clean) return baseline;
  let best = baseline;
  let coins = before.coins + 1;
  for (const index of alternatives) {
    const result = yield* forecast(m, seat, cards[index]);
    if (!result?.clean || result.coins <= coins || result.layers < before.layers
      || (minMargin && !(result.clearMargin >= minMargin))) continue;
    best = index;
    coins = result.coins;
  }
  if (best === baseline) return baseline;
  const reference = yield* forecast(m, seat, cards[baseline], true);
  const trial = yield* forecast(m, seat, cards[best], true);
  return reference?.clean && trial?.clean && trial.coins >= reference.coins + 2 && trial.layers >= reference.layers
    && (!minMargin || trial.clearMargin >= minMargin)
    ? best : baseline;
}

// [ASSUMED] Earn a better disclosed payout when the current field can
// cleanly defeat both bounty choices in two separate public rehearsals.
export function decideProfitableBounty(m, ps, decision, pickDefault, { minMargin = 0, maxExtraShare = null } = {}) {
  if (decision.kind !== 'card' || (m.round !== 9 && m.round !== 11) || m.isSolo
    || m.gd.config.version?.id !== 'act3autochess@V3_1' || !ps._botPlayerView || !ps.isBot || ps.autoplay
    || !ps.deployCount || m.lastResults.get(ps.playerId)?.perfect !== true) return false;
  const { cards, available, choose } = decision;
  if (available.length < 2 || !available.every(index => cards[index]?.kind === 'bounty')) return false;
  const baseline = pickDefault(m, ps, cards, available);
  const payout = card => (card.coin || 0) * (card.payout === 'perfect' ? 1 : card.count || 1);
  let alternatives = available.filter(index => payout(cards[index]) >= payout(cards[baseline]) + 2)
    .sort((a, b) => payout(cards[b]) - payout(cards[a])).slice(0, 2);
  if (maxExtraShare != null && alternatives.length) {
    const gd = ps.gd || m.gd;
    const work = entry => {
      const stats = gd.enemy(entry.enemyKey)?.stats;
      if (!stats) return 0;
      // [ASSUMED] Approximate mixed fire on the disclosed opponent. The
      // public rehearsal still evaluates the actual damage types and skills.
      const physical = Math.max(0.05, 1 - (stats.def || 0) / 1000);
      const arts = Math.max(0.05, 1 - (stats.res || 0) / 100);
      return 2 * (stats.maxHp || 0) * (entry.count || 1) / (physical + arts);
    };
    const ordinary = m.nextEnemiesFor(ps).filter(row => row.source !== 'bounty' && !row.boss)
      .reduce((sum, row) => sum + work(row), 0);
    const limit = work(cards[baseline]) + maxExtraShare * ordinary;
    alternatives = alternatives.filter(index => work(cards[index]) <= limit);
  }
  if (!alternatives.length) {
    choose(baseline);
    return true;
  }
  const review = {
    ...decision,
    choose(index) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.profitableBounty = { baseline: cards[baseline].enemyKey, picked: cards[index].enemyKey, changed: index !== baseline };
      ps._botBudget = budget;
      choose(index);
    },
  };
  return runBountyDecision(m, ps, review, baseline, compareProfitableBounty(m, ps, cards, baseline, alternatives, minMargin));
}

function runBountyDecision(m, ps, { choose, valid }, baseline, steps) {
  const bounded = Number.isFinite(m.botSliceMs);
  const control = testSlice(m);
  const slice = () => {
    if (!valid()) return;
    const started = performance.now();
    let step;
    try {
      do {
        step = steps.next();
        control?.note(1);
      } while (!step.done && !(control ? control.wall(performance.now() - started, m.botSliceMs)
        : bounded && performance.now() - started >= m.botSliceMs)); // loop-cap: generator plus the draft time slice
    } catch (error) {
      m.reportError(`bot ${ps.playerId} bounty rehearsal`, error);
      choose(baseline);
      return;
    }
    if (step.done) choose(step.value);
    else m.later(0, slice);
  };
  slice();
  return true;
}
