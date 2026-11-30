// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { arrangeSteps, bossCampaignPlan, botPickBand, botPickCard, botPrepBeginSteps, botUseCommand, buyLoopSteps, chooseOpeningLevel, createBotPrepSteps, finalBossFallback, freezeBudgetTarget,
  fundVisibleCombatUpgrade, maybeFreeze, naturalBondPlan, openingDiyScore, planSpendSteps, previewOpeningRecruit,
  previewEarlyLevelOpportunity, previewHiddenGearCarrier, previewLifeFundedPurchase, previewPaidTailCommand, previewShopTierOpportunity,
  previewTransitionLevelPair,
  previewTransitionLevelRecruit, previewWaveGear, reviewCoreBeforeTierFive,
  coverUnassignedTeamMedic, siracusaPressureDraftFit, spendRemainingBudget,
  takeSurvivalOffersSteps } from './bot.js';
import { defineBotStrategy } from './botStrategyContract.js';
import { decideFirstBounty, decideProfitableBounty, decideSaferMidgameBounty } from './botBountyPreview.js';
import { pieceDir } from '../board.js';
import { commandSkill } from '../bandCommands.js';
import { activatedLayers } from '../bondsMeta.js';
import { loadoutOptions } from '../../../shared/protocol.js';
import { visibleFlightRebirth, visibleMeleeThreat, visibleRangedThreat } from './botWaveFormation.js';

const ASSAULT_PREP = createBotPrepSteps({
  arrangeSteps(m, ps, options) {
    return arrangeSteps(m, ps, { ...options, prioritizeLeader: true, leaderBondValue: !!ps._botBossOffenseBonds });
  },
});

const ASSAULT_ADDON_PREP = createBotPrepSteps({
  arrangeSteps(m, ps, options) {
    return arrangeSteps(m, ps, { ...options, prioritizeLeader: true, leaderBondValue: true });
  },
});

export const FINAL_ASSAULT_BOT = defineBotStrategy({
  id: 'final-assault',
  prepBegin(m, ps, options) {
    const bossRound = m.round === m.gd.bossRound || (ps._botLeaderHitbox && m.round === m.gd.hiddenRound);
    const assault = !m.isSolo && m.difficulty === 'ABYSS' && m.gd.regulationBondDraw && bossRound;
    return botPrepBeginSteps(m, ps, options, assault ? ASSAULT_PREP : undefined);
  },
});

const OPENING_ECONOMY_PREP = createBotPrepSteps({
  levelUp: chooseOpeningLevel,
  spendDown: spendRemainingBudget,
  maybeFreeze(m, ps) {
    if (!freezeBudgetTarget(m, ps)) maybeFreeze(m, ps);
  },
});

export const OPENING_ECONOMY_BOT = defineBotStrategy({
  id: 'opening-economy',
  base: FINAL_ASSAULT_BOT,
  prepBegin(m, ps, options) {
    if (!m.isSolo && ps.isBot && !ps.autoplay && m.gd.regulationBondDraw && m.wave && m.round < m.gd.bossRound) {
      return botPrepBeginSteps(m, ps, options, OPENING_ECONOMY_PREP);
    }
    return FINAL_ASSAULT_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_VIEW_BOT = defineBotStrategy({
  id: 'player-view',
  base: OPENING_ECONOMY_BOT,
  pickBand(m, ps) {
    if (ps?.isBot && !ps.autoplay) ps._botPlayerView = true;
    return botPickBand(m, ps);
  },
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay) ps._botPlayerView = true;
    return OPENING_ECONOMY_BOT.prepBegin(m, ps, options);
  },
});

const PLAYER_OPENING_ACTIONS = {
  *buyLoopSteps(m, ps, options) {
    if (m.round === 2 && options.fillOnly) {
      const recruited = ps._botSurvivalOpeningPreview && (yield* previewOpeningRecruit(m, ps));
      if (!recruited) chooseOpeningLevel(m, ps, { beforeShopping: true });
    }
    if (m.round === 4 && options.fillOnly && ps._botForecastEarlyUpgrade) yield* previewEarlyLevelOpportunity(m, ps);
    if (!options.fillOnly && ps._botLifeFundedBeforeRoll) yield* previewLifeFundedPurchase(m, ps, true);
    yield* buyLoopSteps(m, ps, options);
    if (options.fillOnly && ps._botReviewCoreBeforeTierFive) yield* reviewCoreBeforeTierFive(m, ps);
    if (options.fillOnly && ps._botForecastTierFour) yield* previewShopTierOpportunity(m, ps);
    if (options.fillOnly && ps._botForecastTierFive) yield* previewShopTierOpportunity(m, ps, 5);
    if (options.fillOnly && ps._botReviewTierFiveVisibleRecruit) yield* previewTransitionLevelRecruit(m, ps, 5);
    if (options.fillOnly && ps._botTransitionLevelRecruit) yield* previewTransitionLevelRecruit(m, ps);
    if (options.fillOnly && ps._botTransitionLevelPair) yield* previewTransitionLevelPair(m, ps);
    if (ps._botRetryGainCommand) botUseCommand(m, ps, false, { retryGain: true });
  },
  levelUp(m, ps, options) {
    if (m.round !== 2 || ps.shop.level >= 2) chooseOpeningLevel(m, ps, options);
  },
  spendDown(m, ps) {
    spendRemainingBudget(m, ps, { compareBoth: true });
  },
  maybeFreeze(m, ps) {
    if (!freezeBudgetTarget(m, ps)) maybeFreeze(m, ps);
  },
};
const PLAYER_OPENING_PREP = createBotPrepSteps(PLAYER_OPENING_ACTIONS);

const PLAYER_SURVIVAL_PREP = createBotPrepSteps({
  ...PLAYER_OPENING_ACTIONS,
  takeOffersSteps: takeSurvivalOffersSteps,
  *beforeEquipmentSteps(m, ps) {
    if (ps._botPreviewHiddenGearCarrier) yield* previewHiddenGearCarrier(m, ps);
    if (ps._botLifeFundedPromotion) yield* previewLifeFundedPurchase(m, ps);
    if (ps._botPreviewVictoriaGear || ps._botPreviewWaveGear || ps._botPreviewContactGear || ps._botPreviewReachableScope) {
      yield* previewWaveGear(m, ps);
    }
    if (ps._botLateFundedVisiblePromotion) ps._botFundsBeforeEquipment = ps.funds;
    if (ps._botLatePromotionHandRoom) ps._botFullHandBeforeEquipment = ps.handSlot('chess') < 0;
  },
  *planSpendSteps(m, ps) {
    yield* planSpendSteps(m, ps);
    if (ps._botSafeTierTransform && commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_transform_char_up_tier')) {
      botUseCommand(m, ps, false, { afterShopping: true });
    }
    if (ps._botPreviewPaidTailCommand) yield* previewPaidTailCommand(m, ps);
  },
  spendDown(m, ps) {
    if (ps._botSurvivalLateCash || ps._botSurvivalEarlyCash) {
      fundVisibleCombatUpgrade(m, ps, { early: !!ps._botSurvivalEarlyCash });
    }
    PLAYER_OPENING_ACTIONS.spendDown(m, ps);
  },
  arrangeSteps(m, ps, options) {
    return arrangeSteps(m, ps, {
      ...options, rehearseVisibleWave: true, stackCoverage: ps._botSurvivalStack ? 'routes' : false,
      plannedStackPosition: !!ps._botPlannedStackPositions,
      rememberRole: !!ps._botSurvivalRoleMemory && m.round >= 6,
    });
  },
});

const PLAYER_DEFENSE_PREP = createBotPrepSteps({
  ...PLAYER_OPENING_ACTIONS,
  arrangeSteps(m, ps, options = {}) {
    const last = m.lastResults?.get(ps.playerId);
    const leaks = last?.leaked?.filter(l => l && l.counted !== false).length || 0;
    const cap = (ps.gd || m.gd).lpCapPerRound;
    const endangered = leaks >= Math.max(2, Math.ceil(cap / 3))
      || (ps.lp <= 2 * cap && (leaks > 0 || ps.lp <= cap));
    return arrangeSteps(m, ps, { ...options, defendVisibleWave: endangered });
  },
});

const PLAYER_STACK_POSITION_PREP = createBotPrepSteps({
  ...PLAYER_OPENING_ACTIONS,
  arrangeSteps(m, ps, options) {
    const plan = ps._botNaturalBonds;
    const safe = m.wave && m.round >= 3 && m.round < m.gd.bossRound && plan?.round === m.round && !plan.pressure;
    if (!safe) return arrangeSteps(m, ps, options);
    return arrangeSteps(m, ps, { ...options, stackCoverage: 'routes', plannedStackPosition: true });
  },
});

export const PLAYER_OPENING_BOT = defineBotStrategy({
  id: 'player-opening',
  base: PLAYER_VIEW_BOT,
  prepBegin(m, ps, options) {
    if (!m.isSolo && ps.isBot && !ps.autoplay && m.gd.regulationBondDraw && m.wave && m.round < m.gd.bossRound) {
      ps._botPlayerView = true;
      return botPrepBeginSteps(m, ps, options, PLAYER_OPENING_PREP);
    }
    return PLAYER_VIEW_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_PREVIEW_ROUTES_BOT = defineBotStrategy({
  id: 'player-preview-routes',
  base: PLAYER_OPENING_BOT,
});

function playerBondsBot(id, { gear = false, commands = false, scouting = false, stackPosition = false, publicProgress = false } = {}) {
  const publicBondPlan = (m, ps) => naturalBondPlan(m, ps, { timely: true, phased: true, publicReservations: true, gear, scouting, publicProgress });
  return defineBotStrategy({
    id,
    base: PLAYER_OPENING_BOT,
    pickBand(m, ps) {
      if (ps?.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
        ps._botPlayerView = true;
        return botPickBand(m, ps, { rosterFit: true, publicReservations: true });
      }
      return PLAYER_OPENING_BOT.pickBand(m, ps);
    },
    prepBegin(m, ps, options) {
      if (!m.isSolo && ps.isBot && !ps.autoplay && m.gd.regulationBondDraw && m.round <= m.gd.bossRound) {
        ps._botPlayerView = true;
        if (commands) ps._botCommandPlan = true;
        const assault = !m.wave && m.difficulty === 'ABYSS' && m.round === m.gd.bossRound;
        const prep = assault ? ASSAULT_PREP : stackPosition ? PLAYER_STACK_POSITION_PREP : PLAYER_OPENING_PREP;
        return botPrepBeginSteps(m, ps, options, prep, publicBondPlan);
      }
      return PLAYER_OPENING_BOT.prepBegin(m, ps, options);
    },
  });
}

export const PLAYER_BONDS_BOT = playerBondsBot('player-bonds');
export const PLAYER_GEAR_BOT = playerBondsBot('player-gear', { gear: true });
export const PLAYER_COMMAND_BOT = playerBondsBot('player-command', { gear: true, commands: true });
export const PLAYER_STACK_ENGINE_BOT = playerBondsBot('player-stack-engine', { gear: true, commands: true, scouting: true });
export const PLAYER_STACK_POSITION_BOT = playerBondsBot('player-stack-position', { gear: true, commands: true, stackPosition: true });
export const PLAYER_PUBLIC_PROGRESS_BOT = playerBondsBot('player-public-progress', { gear: true, commands: true, publicProgress: true });

export const PLAYER_SURVIVAL_BOT = defineBotStrategy({
  id: 'player-survival-preview',
  base: PLAYER_PREVIEW_ROUTES_BOT,
  prepBegin(m, ps, options) {
    const rehearses = m.round >= (ps._botSurvivalEarly ? 3 : 5);
    const roster = ps._botCombatRoster || ps._botRefreshBossRoster;
    if (!m.isSolo && ps.isBot && !ps.autoplay && m.gd.regulationBondDraw && m.wave
      && (rehearses || roster) && m.round < m.gd.bossRound) {
      ps._botPlayerView = true;
      const prep = rehearses ? PLAYER_SURVIVAL_PREP : PLAYER_OPENING_PREP;
      return botPrepBeginSteps(m, ps, options, prep, roster ? preBossRoster : null);
    }
    return PLAYER_PREVIEW_ROUTES_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_LINEUPS_BOT = defineBotStrategy({
  id: 'player-survival-lineups',
  base: PLAYER_SURVIVAL_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botSurvivalLineups = true;
    return PLAYER_SURVIVAL_BOT.prepBegin(m, ps, options);
  },
});

const preBossRoster = (m, ps) => naturalBondPlan(m, ps, { timely: true, phased: true, scouting: true,
  publicReservations: true, publicProgress: true, survival: true });

export const PLAYER_SURVIVAL_STAY_FOUR_BOT = defineBotStrategy({
  id: 'player-survival-stay-four',
  base: PLAYER_SURVIVAL_LINEUPS_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botSurvivalStayFour = true;
    return PLAYER_SURVIVAL_LINEUPS_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_PAIR_WINDOW_BOT = defineBotStrategy({
  id: 'player-survival-pair-window',
  base: PLAYER_SURVIVAL_STAY_FOUR_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botSurvivalPairWindow = true;
    return PLAYER_SURVIVAL_STAY_FOUR_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_FUNCTIONAL_DRAFT_BOT = defineBotStrategy({
  id: 'player-survival-functional-draft',
  base: PLAYER_SURVIVAL_PAIR_WINDOW_BOT,
  pickBand(m, ps) {
    if (!ps?.isBot || ps.autoplay || m.isSolo || !m.gd.regulationBondDraw) return PLAYER_SURVIVAL_PAIR_WINDOW_BOT.pickBand(m, ps);
    ps._botPlayerView = true;
    return botPickBand(m, ps, { functional: true });
  },
});

export const PLAYER_SURVIVAL_COMBAT_FIRST_BOT = defineBotStrategy({
  id: 'player-survival-combat-first',
  base: PLAYER_SURVIVAL_FUNCTIONAL_DRAFT_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botCombatFirst = true;
    return PLAYER_SURVIVAL_FUNCTIONAL_DRAFT_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_FUNCTIONAL_COMMAND_BOT = defineBotStrategy({
  id: 'player-survival-functional-commands',
  base: PLAYER_SURVIVAL_COMBAT_FIRST_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botCommandPlan = true;
      ps._botFunctionalCommands = true;
    }
    return PLAYER_SURVIVAL_COMBAT_FIRST_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_EARLY_FUNCTION_BOT = defineBotStrategy({
  id: 'player-survival-early-function',
  base: PLAYER_SURVIVAL_FUNCTIONAL_COMMAND_BOT,
  pickBand(m, ps) {
    if (!ps?.isBot || ps.autoplay || m.isSolo || !m.gd.regulationBondDraw) return PLAYER_SURVIVAL_FUNCTIONAL_COMMAND_BOT.pickBand(m, ps);
    ps._botPlayerView = true;
    return botPickBand(m, ps, { functional: true, immediate: true });
  },
});

export const PLAYER_SURVIVAL_FRONTLINE_BOT = defineBotStrategy({
  id: 'player-survival-frontline',
  base: PLAYER_SURVIVAL_EARLY_FUNCTION_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botFrontlinePriority = true;
    return PLAYER_SURVIVAL_EARLY_FUNCTION_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_HIGH_GROUND_BOT = defineBotStrategy({
  id: 'player-survival-high-ground',
  base: PLAYER_SURVIVAL_FRONTLINE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botRangedHighGround = true;
    return PLAYER_SURVIVAL_FRONTLINE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_COVERED_FRONTLINE_BOT = defineBotStrategy({
  id: 'player-survival-covered-frontline',
  base: PLAYER_SURVIVAL_HIGH_GROUND_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botScreenedContacts = true;
    return PLAYER_SURVIVAL_HIGH_GROUND_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_PLATFORM_SWAP_BOT = defineBotStrategy({
  id: 'player-survival-platform-swap',
  base: PLAYER_SURVIVAL_COVERED_FRONTLINE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botPlatformAlternatives = true;
    return PLAYER_SURVIVAL_COVERED_FRONTLINE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_PREVIEW_SUMMON_BOT = defineBotStrategy({
  id: 'player-survival-preview-summon',
  base: PLAYER_SURVIVAL_PLATFORM_SWAP_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botPreviewFrontTokens = true;
    return PLAYER_SURVIVAL_PLATFORM_SWAP_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_BOARD_REFRESH_BOT = defineBotStrategy({
  id: 'player-survival-board-refresh',
  base: PLAYER_SURVIVAL_PREVIEW_SUMMON_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botBoardRefreshCommand = true;
    return PLAYER_SURVIVAL_PREVIEW_SUMMON_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_SCREEN_SWITCH_BOT = defineBotStrategy({
  id: 'player-survival-screen-switch',
  base: PLAYER_SURVIVAL_BOARD_REFRESH_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botFrontlineSwitch = true;
    return PLAYER_SURVIVAL_BOARD_REFRESH_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_SCREEN_FIRST_BOT = defineBotStrategy({
  id: 'player-survival-screen-first',
  base: PLAYER_SURVIVAL_SCREEN_SWITCH_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botRequireScreen = true;
    return PLAYER_SURVIVAL_SCREEN_SWITCH_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_OWNED_BRIDGE_BOT = defineBotStrategy({
  id: 'player-survival-owned-bridge',
  base: PLAYER_SURVIVAL_SCREEN_FIRST_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botOwnedBridge = m.round >= 5 && m.round <= 8;
    return PLAYER_SURVIVAL_SCREEN_FIRST_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_COLLECTIVE_TACTICS_BOT = defineBotStrategy({
  id: 'player-survival-collective-tactics',
  base: PLAYER_SURVIVAL_OWNED_BRIDGE_BOT,
  pickCard(m, ps, cards, available) {
    if (ps.isBot && !ps.autoplay && ps._botPlayerView && !m.isSolo && m.gd.regulationBondDraw && m.round < m.gd.bossRound) {
      return botPickCard(m, ps, cards, available, { teamTactics: true });
    }
    return PLAYER_SURVIVAL_OWNED_BRIDGE_BOT.pickCard(m, ps, cards, available);
  },
});

export const PLAYER_SURVIVAL_PUBLIC_REINFORCEMENTS_BOT = defineBotStrategy({
  id: 'player-survival-public-reinforcements',
  base: PLAYER_SURVIVAL_OWNED_BRIDGE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botPublicReinforcements = true;
    return PLAYER_SURVIVAL_OWNED_BRIDGE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_EXCLUSIVE_CORES_BOT = defineBotStrategy({
  id: 'player-survival-exclusive-cores',
  base: PLAYER_SURVIVAL_PUBLIC_REINFORCEMENTS_BOT,
  pickBand(m, ps) {
    if (!ps?.isBot || ps.autoplay || m.isSolo || !m.gd.regulationBondDraw) {
      return PLAYER_SURVIVAL_PUBLIC_REINFORCEMENTS_BOT.pickBand(m, ps);
    }
    ps._botPlayerView = true;
    return botPickBand(m, ps, { functional: true, immediate: true, respectExclusiveCores: true });
  },
});

export const PLAYER_SURVIVAL_VISIBLE_COORDINATION_BOT = defineBotStrategy({
  id: 'player-survival-visible-coordination',
  base: PLAYER_SURVIVAL_EXCLUSIVE_CORES_BOT,
  pickCard: PLAYER_SURVIVAL_COLLECTIVE_TACTICS_BOT.pickCard,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botLegalDeployments = true;
      ps._botBountyFieldModel = true;
    }
    return PLAYER_SURVIVAL_EXCLUSIVE_CORES_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_LAST_CLEAR_BOT = defineBotStrategy({
  id: 'player-survival-last-clear',
  base: PLAYER_SURVIVAL_VISIBLE_COORDINATION_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw
      && m.round >= 9 && m.round < m.gd.bossRound) {
      const previous = m.lastResults.get(ps.playerId);
      const leaks = ps._botNearClearLayout ? previous?.leaked?.filter(row => row && row.counted !== false).length : 0;
      // [ASSUMED] Compare a clean former layout, or one with at most two
      // leaks and at least ten kills per leak, against the new public wave.
      if (previous?.perfect || (leaks > 0 && leaks <= 2 && previous.killed >= 10 * leaks)) {
        ps._botPreviousCleanLayout = { round: m.round, positions: [...ps.board]
          .filter(([, piece]) => piece.kind === 'chess').map(([key, piece]) => [key, piece.uid, pieceDir(piece)]) };
      }
    }
    return PLAYER_SURVIVAL_VISIBLE_COORDINATION_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_BOUNTY_PREVIEW_BOT = defineBotStrategy({
  id: 'player-survival-bounty-preview',
  base: PLAYER_SURVIVAL_VISIBLE_COORDINATION_BOT,
  decide(m, ps, decision) {
    return decideFirstBounty(m, ps, decision, PLAYER_SURVIVAL_VISIBLE_COORDINATION_BOT.pickCard);
  },
});

export const PLAYER_SURVIVAL_BOUNTY_LAST_CLEAR_BOT = defineBotStrategy({
  id: 'player-survival-bounty-last-clear',
  base: PLAYER_SURVIVAL_LAST_CLEAR_BOT,
  decide: PLAYER_SURVIVAL_BOUNTY_PREVIEW_BOT.decide,
});

export const PLAYER_SURVIVAL_SAFE_BOUNTY_LAST_CLEAR_BOT = defineBotStrategy({
  id: 'player-survival-safe-bounty-last-clear',
  base: PLAYER_SURVIVAL_BOUNTY_LAST_CLEAR_BOT,
  decide(m, ps, decision) {
    if (decision.kind !== 'card' || m.round !== 3 || !m.lastResults.get(ps.playerId)?.perfect) return false;
    return PLAYER_SURVIVAL_BOUNTY_PREVIEW_BOT.decide(m, ps, decision);
  },
});

export const PLAYER_SURVIVAL_LATE_ROUTE_DEFENSE_BOT = defineBotStrategy({
  id: 'player-survival-late-route-defense',
  base: PLAYER_SURVIVAL_SAFE_BOUNTY_LAST_CLEAR_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      const late = m.round >= m.gd.bossRound - 2 && m.round < m.gd.bossRound;
      ps._botWaveFormation = late;
      ps._botRouteDefense = late;
    }
    return PLAYER_SURVIVAL_SAFE_BOUNTY_LAST_CLEAR_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_COMPACT_LINES_BOT = defineBotStrategy({
  id: 'player-survival-compact-lines',
  base: PLAYER_SURVIVAL_LATE_ROUTE_DEFENSE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botCompactLines = m.round >= m.gd.bossRound - 2 && m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_LATE_ROUTE_DEFENSE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_EARLY_COMPACT_LINES_BOT = defineBotStrategy({
  id: 'player-survival-early-compact-lines',
  base: PLAYER_SURVIVAL_COMPACT_LINES_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      const late = m.round >= m.gd.bossRound - 4 && m.round < m.gd.bossRound;
      const early = ps._botEarlierShooterCoverage && m.round >= m.gd.bossRound - 6 && m.round < m.gd.bossRound - 4
        && m.nextEnemiesFor(ps).some(row => row.count >= 2 && visibleRangedThreat(row.enemyKey, (ps.gd || m.gd).enemy(row.enemyKey)));
      const active = late || early;
      ps._botCompactLines = active;
      ps._botWaveFormation = active;
      ps._botRouteDefense = active;
    }
    return PLAYER_SURVIVAL_SAFE_BOUNTY_LAST_CLEAR_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_COMPACT_STARTS_BOT = defineBotStrategy({
  id: 'player-survival-compact-starts',
  base: PLAYER_SURVIVAL_EARLY_COMPACT_LINES_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botCompactStarts = true;
    return PLAYER_SURVIVAL_EARLY_COMPACT_LINES_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_TAIL_PURCHASE_BOT = defineBotStrategy({
  id: 'player-survival-tail-purchase',
  base: PLAYER_SURVIVAL_COMPACT_STARTS_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botTailShopChoice = m.round >= 7 && m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_COMPACT_STARTS_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_DEDICATED_CORE_BOT = defineBotStrategy({
  id: 'player-survival-dedicated-core',
  base: PLAYER_SURVIVAL_TAIL_PURCHASE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botDedicatedCore = true;
    return PLAYER_SURVIVAL_TAIL_PURCHASE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_DEDICATED_OPENING_BOT = defineBotStrategy({
  id: 'player-survival-dedicated-opening',
  base: PLAYER_SURVIVAL_DEDICATED_CORE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      const gd = ps.gd || m.gd;
      const dedicated = gd.band(ps.bandId)?.bandType === 'BONDRELEVANT';
      const core = dedicated ? gd.bandBondIds(ps.bandId).find(id => gd.bond(id)?.isCore) : null;
      const openWindow = ps._botExtendedOpenPlan ? 8 : 5;
      const flexible = ps._botFlexibleOpeningRoster && !dedicated && m.round <= openWindow
        && !Object.entries(ps.bonds).some(([id, bond]) => bond.active && gd.bond(id)?.isCore);
      const dedicatedWindow = m.round <= 7 && !!core && !ps.bonds[core]?.active;
      ps._botCombatRoster = m.round >= 2 && (flexible || dedicatedWindow);
    }
    return PLAYER_SURVIVAL_DEDICATED_CORE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_RANGED_PRESSURE_BOT = defineBotStrategy({
  id: 'player-survival-ranged-pressure',
  base: PLAYER_SURVIVAL_DEDICATED_OPENING_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botExpandedRangedThreat = true;
    return PLAYER_SURVIVAL_DEDICATED_OPENING_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_DEDICATED_MINOR_TRANSITION_BOT = defineBotStrategy({
  id: 'player-survival-dedicated-minor-transition',
  base: PLAYER_SURVIVAL_RANGED_PRESSURE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botDedicatedMinorTransition = m.round >= 4 && m.round <= 8;
    }
    return PLAYER_SURVIVAL_RANGED_PRESSURE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_EFFECTIVE_CORE_BOT = defineBotStrategy({
  id: 'player-survival-effective-core',
  base: PLAYER_SURVIVAL_DEDICATED_MINOR_TRANSITION_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botEffectiveCoreSeed = m.round >= 6 && m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_DEDICATED_MINOR_TRANSITION_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_HARMONY_CORE_BOT = defineBotStrategy({
  id: 'player-survival-harmony-core',
  base: PLAYER_SURVIVAL_EFFECTIVE_CORE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botHarmonyCoreSeed = m.round >= 6 && m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_EFFECTIVE_CORE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_RESERVE_MORPH_BOT = defineBotStrategy({
  id: 'player-survival-reserve-morph',
  base: PLAYER_SURVIVAL_HARMONY_CORE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botReserveMorph = m.round >= 6 && m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_HARMONY_CORE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_SHARED_PATH_PRESSURE_BOT = defineBotStrategy({
  id: 'player-survival-shared-path-pressure',
  base: PLAYER_SURVIVAL_RESERVE_MORPH_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      const active = m.round >= m.gd.bossRound - 4 && m.round < m.gd.bossRound;
      ps._botSharedPathArrivals = active;
      ps._botArrivalPressure = active;
    }
    return PLAYER_SURVIVAL_RESERVE_MORPH_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_SCREENED_RANGED_CONTACT_BOT = defineBotStrategy({
  id: 'player-survival-screened-ranged-contact',
  base: PLAYER_SURVIVAL_SHARED_PATH_PRESSURE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botScreenedRangedContact = m.round >= 8 && m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_SHARED_PATH_PRESSURE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_SHARED_CONTACT_PRESSURE_BOT = defineBotStrategy({
  id: 'player-survival-shared-contact-pressure',
  base: PLAYER_SURVIVAL_SCREENED_RANGED_CONTACT_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botSharedContactPressure = m.round >= 8 && m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_SCREENED_RANGED_CONTACT_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_FORMATION_FIDELITY_BOT = defineBotStrategy({
  id: 'player-survival-formation-fidelity',
  base: PLAYER_SURVIVAL_SHARED_CONTACT_PRESSURE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botGrantedStackPartners = m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_SHARED_CONTACT_PRESSURE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_EQUIPMENT_BY_ROLE_BOT = defineBotStrategy({
  id: 'player-survival-equipment-by-role',
  base: PLAYER_SURVIVAL_FORMATION_FIDELITY_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botEquipmentByRole = true;
      ps._botWaveEquipment = m.round >= 3 && m.round < m.gd.bossRound;
      ps._botContactEquipment = ps._botWaveEquipment;
    }
    return PLAYER_SURVIVAL_FORMATION_FIDELITY_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_BOSS_OFFENSE_BONDS_BOT = defineBotStrategy({
  id: 'player-survival-boss-offense-bonds',
  base: PLAYER_SURVIVAL_EQUIPMENT_BY_ROLE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      const hidden = m.round === m.gd.hiddenRound;
      ps._botLeaderHitbox = !m.wave && hidden;
      ps._botBossOffenseBonds = !m.wave && (m.round === m.gd.bossRound || hidden);
    }
    return PLAYER_SURVIVAL_EQUIPMENT_BY_ROLE_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_VISIBLE_BOSS_PLACEMENT_BOT = defineBotStrategy({
  id: 'player-survival-visible-boss-placement',
  base: PLAYER_SURVIVAL_BOSS_OFFENSE_BONDS_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botVisibleBossPlacement = !m.wave && (m.round === m.gd.bossRound || m.round === m.gd.hiddenRound);
    }
    return PLAYER_SURVIVAL_BOSS_OFFENSE_BONDS_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_FULL_SUMMON_PREVIEW_BOT = defineBotStrategy({
  id: 'player-survival-full-summon-preview',
  base: PLAYER_SURVIVAL_VISIBLE_BOSS_PLACEMENT_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      const active = !!m.wave && m.round >= 8 && m.round < m.gd.bossRound;
      ps._botPreviewAllTokens = active && !ps._botHybridSummonPreview;
      ps._botKeepForecastTiles = active && !ps._botHybridSummonPreview;
    }
    return PLAYER_SURVIVAL_VISIBLE_BOSS_PLACEMENT_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_SUMMON_LEADER_COUNTER_BOT = defineBotStrategy({
  id: 'player-survival-summon-leader-counter',
  base: PLAYER_SURVIVAL_FULL_SUMMON_PREVIEW_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botVisibleLeaderCounter = !m.wave && (m.round === m.gd.bossRound || m.round === m.gd.hiddenRound);
    }
    return PLAYER_SURVIVAL_FULL_SUMMON_PREVIEW_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_VISIBLE_BOSS_RESERVE_BOT = defineBotStrategy({
  id: 'player-survival-visible-boss-reserve',
  base: PLAYER_SURVIVAL_SUMMON_LEADER_COUNTER_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botVisibleBossReserve = !m.wave && (m.round === m.gd.bossRound || m.round === m.gd.hiddenRound);
    }
    return PLAYER_SURVIVAL_SUMMON_LEADER_COUNTER_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_VISIBLE_REPRISE_FIT_BOT = defineBotStrategy({
  id: 'player-survival-visible-reprise-fit',
  base: PLAYER_SURVIVAL_VISIBLE_BOSS_RESERVE_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botRepriseRewardFit = m.round < m.gd.bossRound;
    }
    return PLAYER_SURVIVAL_VISIBLE_BOSS_RESERVE_BOT.prepBegin(m, ps, options);
  },
});

function configureR2RecruitPreview(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    const active = !!m.wave && m.round === 2;
    ps._botSurvivalOpeningPreview = active;
    ps._botOpeningOnlyLevelTrade = active;
    ps._botOpeningClearRecruit = active;
  }
}

function configurePressureSeedRehearsals(m, ps, lastRound) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    const leaks = m.lastResults.get(ps.playerId)?.leaked || [];
    ps._botSharedSeedRehearsals = !!m.wave && m.round >= 9 && m.round <= lastRound
      && leaks.filter(leak => leak && leak.counted !== false).length >= 2;
  }
}

export const PLAYER_SURVIVAL_HIDDEN_BENCH_CHOICES_BOT = defineBotStrategy({
  id: 'player-survival-hidden-bench-choices',
  base: PLAYER_SURVIVAL_VISIBLE_REPRISE_FIT_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botHiddenBenchChoices = !m.wave && m.round === m.gd.hiddenRound;
    }
    return PLAYER_SURVIVAL_VISIBLE_REPRISE_FIT_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_HIDDEN_PAIRED_BENCH_BOT = defineBotStrategy({
  id: 'player-survival-hidden-paired-bench',
  base: PLAYER_SURVIVAL_HIDDEN_BENCH_CHOICES_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botVisibleBossPair = !m.wave && m.round === m.gd.hiddenRound;
    }
    return PLAYER_SURVIVAL_HIDDEN_BENCH_CHOICES_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_CLEAR_PREP_PAIRS_BOT = defineBotStrategy({
  id: 'player-survival-clear-prep-pairs',
  base: PLAYER_SURVIVAL_HIDDEN_PAIRED_BENCH_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      const latest = ps._botLateProtectedStack ? 12 : 10;
      const ready = !!m.wave && m.round >= 5 && m.round <= latest && m.round < m.gd.bossRound
        && m.lastResults.get(ps.playerId)?.perfect === true;
      ps._botProtectedStackCandidate = ready;
      ps._botPreparedLayerTie = ready;
    }
    return PLAYER_SURVIVAL_HIDDEN_PAIRED_BENCH_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_PREP_PAIRS_R2_RECRUIT_BOT = defineBotStrategy({
  id: 'player-survival-prep-pairs-r2-recruit',
  base: PLAYER_SURVIVAL_CLEAR_PREP_PAIRS_BOT,
  prepBegin(m, ps, options) {
    configureR2RecruitPreview(m, ps);
    return PLAYER_SURVIVAL_CLEAR_PREP_PAIRS_BOT.prepBegin(m, ps, options);
  },
});

function configureRound8WaveOrder(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    const active = !!m.wave && m.round === 8 && m.round < m.gd.bossRound;
    ps._botPreciseVisibleWave = active;
    ps._botTemplateSpawnOrder = active;
    ps._botSurvivalBountyTiming = active;
  }
}

function configureEarlyGuardedContact(m, ps, firstRound) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    const active = !!m.wave && m.round >= firstRound && m.round <= 9 && m.round < m.gd.bossRound;
    ps._botEarlyGuardedContact = active;
    ps._botHoldAgainstRanged = active;
    ps._botHoldAgainstMelee = active;
  }
}

function configureRound8PrepLayers(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    const active = !!m.wave && m.round === 8 && m.round < m.gd.bossRound;
    ps._botSurvivalPrepLayers = active;
    ps._botVisiblePrepBondLayers = active;
  }
}

export const PLAYER_SURVIVAL_EARLY_RESERVE_LAYERS_BOT = defineBotStrategy({
  id: 'player-survival-early-reserve-layers',
  base: PLAYER_SURVIVAL_PREP_PAIRS_R2_RECRUIT_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      const active = !!m.wave && m.round >= 4 && m.round <= 8 && m.round < m.gd.bossRound
        && m.lastResults.get(ps.playerId)?.perfect === true;
      ps._botSurvivalBench = active;
      ps._botRefreshStacking = active;
    }
    return PLAYER_SURVIVAL_PREP_PAIRS_R2_RECRUIT_BOT.prepBegin(m, ps, options);
  },
});

function configureHiddenRouteFacing(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    ps._botHiddenRouteFacing = !m.wave && m.round === m.gd.hiddenRound;
  }
}

export const PLAYER_SURVIVAL_HIDDEN_ROUTE_FACING_BOT = defineBotStrategy({
  id: 'player-survival-hidden-route-facing',
  base: PLAYER_SURVIVAL_EARLY_RESERVE_LAYERS_BOT,
  prepBegin(m, ps, options) {
    configureHiddenRouteFacing(m, ps);
    return PLAYER_SURVIVAL_EARLY_RESERVE_LAYERS_BOT.prepBegin(m, ps, options);
  },
});

function configureLateVisibleAssist(m, ps, firstRound = 10) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    ps._botAssistReady = !!m.wave && m.round >= firstRound && m.round <= 12 && m.round < m.gd.bossRound
      && m.lastResults.get(ps.playerId)?.perfect === true
      && m.alivePlayers().some(teammate => teammate !== ps && !m._avatarView(teammate).winStreakLevel);
    ps._botAssistDamage = ps._botAssistReady;
  }
}

function visibleLaneOutnumbers(m, ps) {
  let lower = 0;
  let upper = 0;
  for (const batch of m.nextEnemiesFor(ps)) {
    if (batch.gate === 'lower') lower += batch.count;
    if (batch.gate === 'upper') upper += batch.count;
  }
  const smaller = Math.min(lower, upper);
  return smaller > 0 && Math.max(lower, upper) >= 2 * smaller;
}

function configureHiddenShellSpacing(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    ps._botHiddenShellSpacing = !m.wave && m.round === m.gd.hiddenRound;
  }
}

export const PLAYER_SURVIVAL_HIDDEN_SHELL_SPACING_BOT = defineBotStrategy({
  id: 'player-survival-hidden-shell-spacing',
  base: PLAYER_SURVIVAL_HIDDEN_ROUTE_FACING_BOT,
  prepBegin(m, ps, options) {
    configureHiddenShellSpacing(m, ps);
    return PLAYER_SURVIVAL_HIDDEN_ROUTE_FACING_BOT.prepBegin(m, ps, options);
  },
});

function configureReserveConversionPair(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) ps._botReserveConversionPair = m.round >= 10;
}

const SURVIVAL_CHESS_SKILLS = new Map([
  ['char_4027_heyak', 0], // 霍尔海雅：但为求索
  ['char_1038_whitw2', 1], // 荒芜拉普兰德：逐猎狂飙
  ['char_4037_demetr', 1], // 贝洛内：军师的手段
  ['char_291_aglina', 2], // 安洁莉娜：秘杖·反重力模式
  ['char_2026_yu', 1], // 余：厚礼上宾
]);

const YAN_CHEN = 'char_1050_chen3';

function regulationChessSkills(m, wanted = null, fixedSkill = null) {
  if (!m.gd.regulationBondDraw) return null;
  const entries = {};
  for (const id of m.gd.visibleChess) {
    const base = m.gd.chess(id);
    if (wanted && base.charId !== wanted) continue;
    const skill = fixedSkill ?? SURVIVAL_CHESS_SKILLS.get(base.charId);
    if (skill === undefined || !loadoutOptions(base, m.gd.chess(base.goldenId)).skills.includes(skill)) continue;
    entries[id] = { skill };
  }
  return entries;
}

function configurePressureGuardedContact(m, ps, early = false) {
  if (!ps.isBot || ps.autoplay || m.isSolo || !m.gd.regulationBondDraw) return;
  const leaks = (m.lastResults.get(ps.playerId)?.leaked || []).filter(leak => leak && leak.counted !== false).length;
  const midgame = (m.round === 9 || m.round === 11) && leaks >= 4;
  const opening = early && m.round === 7 && leaks >= 2 && visibleLaneOutnumbers(m, ps);
  const active = !!m.wave && (midgame || opening);
  // [ASSUMED] Offer a screened hold after a weak clear. It must
  // reduce actual escapes in the independent enemy-preview rehearsals.
  ps._botEarlyGuardedContact = active;
  ps._botHoldAgainstMelee = active;
  ps._botHoldAgainstRanged = active;
  ps._botGuardedLaneMustImprove = active;
  ps._botSharedSeedRehearsals = active;
}

function configureMidgameBountyTiming(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    // The enemy drawer lists bounty troops separately. Use the published
    // insertion rule so this seat rehearses its bounty and escort timings.
    ps._botSurvivalBountyTiming = !!m.wave && (m.round === 9 || m.round === 11) && ps.bounties.length > 0;
  }
}

function configureCompactBackupContact(m, ps, round, preemptive = false) {
  if (!ps.isBot || ps.autoplay || m.isSolo || !m.gd.regulationBondDraw) return;
  const previous = m.lastResults.get(ps.playerId)?.leaked || [];
  const active = !!m.wave && m.round === round
    && (preemptive || previous.filter(leak => leak && leak.counted !== false).length >= 3);
  ps._botCompactBackupContact = active;
  ps._botHoldAgainstMelee = active;
  ps._botHoldAgainstRanged = active;
  ps._botGuardedLaneMustImprove = active;
  ps._botGuardedMinGain = active ? 2 : 0;
  ps._botSharedSeedRehearsals = active;
}

export const PLAYER_SURVIVAL_COMPACT_BACKUP_CONTACT_BOT = defineBotStrategy({
  id: 'player-survival-compact-backup-contact',
  base: PLAYER_SURVIVAL_HIDDEN_SHELL_SPACING_BOT,
  prepBegin(m, ps, options) {
    configureCompactBackupContact(m, ps, m.gd.bossRound - 2);
    return PLAYER_SURVIVAL_HIDDEN_SHELL_SPACING_BOT.prepBegin(m, ps, options);
  },
});

function configureHiddenVisibleGear(ps, enabled) {
  ps._botHiddenBossEquipment = enabled;
  ps._botVisibleBossEquipment = enabled;
  ps._botHiddenVisibleOnlyGear = enabled;
}

function configureTargetedShellGear(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
    const hidden = !m.wave && m.round === m.gd.hiddenRound;
    const entry = hidden && m.nextEnemiesFor(ps).find(enemy => enemy.boss);
    const leader = entry && (ps.gd || m.gd).enemy(entry.enemyKey);
    // [ASSUMED] In this fight, equipment can also change the target of
    // the leader's published high-ATK projectile and the resulting uptime.
    configureHiddenVisibleGear(ps, !!leader?.abilities?.some(ability =>
      /攻击力最高.{0,8}干员/.test(ability.text) && /发射/.test(ability.text)));
  }
}

export const PLAYER_SURVIVAL_BACKUP_CONTACT_AND_SHELL_GEAR_BOT = defineBotStrategy({
  id: 'player-survival-backup-contact-and-shell-gear',
  base: PLAYER_SURVIVAL_COMPACT_BACKUP_CONTACT_BOT,
  prepBegin(m, ps, options) {
    configureTargetedShellGear(m, ps);
    return PLAYER_SURVIVAL_COMPACT_BACKUP_CONTACT_BOT.prepBegin(m, ps, options);
  },
});

export const PLAYER_SURVIVAL_UNITE_WORK_GUARD_BOT = defineBotStrategy({
  id: 'player-survival-unite-work-guard',
  base: PLAYER_SURVIVAL_BACKUP_CONTACT_AND_SHELL_GEAR_BOT,
  prepBegin(m, ps, options) {
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      ps._botGuardUniteWork = !!m.wave && m.round === m.gd.bossRound - 2;
    }
    return PLAYER_SURVIVAL_BACKUP_CONTACT_AND_SHELL_GEAR_BOT.prepBegin(m, ps, options);
  },
});

function configureTransitionBackup(m, ps) {
  if (!ps.isBot || ps.autoplay || m.isSolo || !m.gd.regulationBondDraw) return;
  const early = m.round === 7 || m.round === 8;
  if (early) configureCompactBackupContact(m, ps, m.round);
  ps._botEarlyGuardedContact = early && ps._botCompactBackupContact;
}

export const PLAYER_SURVIVAL_PRECISE_UNITE_WORK_GUARD_BOT = defineBotStrategy({
  id: 'player-survival-precise-unite-work-guard',
  base: PLAYER_SURVIVAL_UNITE_WORK_GUARD_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_UNITE_WORK_GUARD_BOT.prepBegin(m, ps, options);
    if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw) {
      // [ASSUMED] A guarded alternate must also stop the heavy enemies
      // under the exact route batches reconstructed from the public drawer.
      ps._botPreciseUniteGuard = ps._botGuardUniteWork && ps._botCompactBackupContact;
    }
    return prep;
  },
});

function configureRegularShellSpacing(m, ps) {
  if (ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw
    && !m.wave && m.round === m.gd.bossRound) ps._botHiddenShellSpacing = true;
}

function nearPublicHiddenGate(m, ps, firstRound, fraction, ceiling = 1) {
  const gd = ps.gd || m.gd;
  if (!ps.isBot || ps.autoplay || m.isSolo || !gd.regulationBondDraw || !m.wave || !gd.hiddenRound
    || m.round < firstRound || m.round >= gd.bossRound || !gd.hiddenCore.difficulties.includes(m.difficulty)) return false;
  const team = m.alivePlayers();
  if (team.length < 3) return false;
  const gate = gd.hiddenCore.multi + 1;
  const layers = team.reduce((sum, mate) => sum + activatedLayers(mate.bondsView()), 0);
  return layers >= fraction * gate && layers < ceiling * gate;
}

function configureGateReserveShortfall(m, ps) {
  const remaining = m.gd.bossRound - m.round;
  // [ASSUMED] Give the current layer engines credit for the remaining
  // ordinary rounds before protecting another bench spot.
  ps._botLateReserveEngine = nearPublicHiddenGate(m, ps, m.gd.bossRound - 2, 0.6,
    1 / (1 + 0.12 * Math.max(0, remaining)));
}

function canRecruitForRound7Relay(m, ps) {
  // [ASSUMED] A seat that just cleared may be able to clear R7 and help
  // its teammates with one of the currently offered recruits.
  return ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo && m.gd.regulationBondDraw
    && !!m.wave && m.round === 7 && m.alivePlayers().length > 1
    && m.lastResults.get(ps.playerId)?.perfect === true;
}

function announcedPatrolTrampleBoss(m, ps) {
  const gd = ps.gd || m.gd;
  const boss = gd.boss(m.bossId);
  const wave = boss && gd.wave(gd.roundCfg(gd.bossRound)?.bossTemplates?.[boss.bossId]);
  const start = wave?.spawns?.find(spawn => spawn.tag === 'boss');
  return start && wave.routes?.[start.routeIndex]?.steps?.some(step => step.t === 'patrol')
    && gd.enemy(boss.enemyKey)?.talents?.bb?.['Trample.range_radius'] > 0 ? boss : null;
}

export const PLAYER_SURVIVAL_FIRST_PRESSURE_CONTACT_BOT = defineBotStrategy({
  id: 'player-survival-first-pressure-contact',
  base: PLAYER_SURVIVAL_PRECISE_UNITE_WORK_GUARD_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_PRECISE_UNITE_WORK_GUARD_BOT.prepBegin(m, ps, options);
    ps._botTransitionContactOption = ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo
      && m.gd.regulationBondDraw && !!m.wave && (m.round === 7 || m.round === 8);
    return prep;
  },
});

function activeGateStackRound(m, ps) {
  const lastWave = m.round === m.gd.bossRound - 1;
  const active = ps._botPlayerView && nearPublicHiddenGate(m, ps, m.gd.bossRound - 2, lastWave ? 0.75 : 0.6)
    && m.lastResults.get(ps.playerId)?.perfect === true;
  return active ? m.round : 0;
}

export const PLAYER_SURVIVAL_FIRST_PRESSURE_RELAY_BOT = defineBotStrategy({
  id: 'player-survival-first-pressure-relay',
  base: PLAYER_SURVIVAL_FIRST_PRESSURE_CONTACT_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_FIRST_PRESSURE_CONTACT_BOT.prepBegin(m, ps, options);
    // [ASSUMED] Keep the new contact formation for the first pressure
    // rounds only when it consistently opens the team's joint defense.
    ps._botTransitionContactClean = ps._botTransitionContactOption;
    return prep;
  },
});

function publicUniteRouteCoverage(m, ps, firstRound) {
  const active = ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo
    && m.gd.regulationBondDraw && !!m.wave && m.round >= firstRound && m.round <= 9;
  const team = active ? m.alivePlayers() : [];
  return team.length >= 3 && team.some(mate => mate !== ps && mate.lp <= m.gd.lpCapPerRound);
}

function canCorrectLatePublicBatches(m, ps) {
  return ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo
    && m.gd.config.version?.id === 'act3autochess@V3_1' && !!m.wave && m.round >= m.gd.bossRound - 2
    && m.round < m.gd.bossRound && m.alivePlayers().length <= 2;
}

export const PLAYER_SURVIVAL_RELAY_AND_ROUND12_BATCHES_BOT = defineBotStrategy({
  id: 'player-survival-relay-and-round12-batches',
  base: PLAYER_SURVIVAL_FIRST_PRESSURE_RELAY_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_FIRST_PRESSURE_RELAY_BOT.prepBegin(m, ps, options);
    ps._botCorrectLateBatches = m.round === m.gd.bossRound - 2 && canCorrectLatePublicBatches(m, ps);
    return prep;
  },
});

function hasSellPriceLayerPair(m, ps) {
  if (!ps._botPlayerView || !ps.isBot || ps.autoplay || m.isSolo
    || !m.wave || m.round < 6 || m.round > 11 || m.gd.config.version?.id !== 'act3autochess@V3_1') return false;
  const gd = ps.gd || m.gd;
  const effects = new Set(ps.allChess().flatMap(piece => (gd.chess(piece.id)?.garrisonIds || []).flatMap(id => {
    const trait = gd.garrison(id);
    return trait?.eventType === 'SERVER_PREP_FIN' ? [trait.effectKey] : [];
  })));
  return effects.has('SERVER_SELF_SELL_PRICE_DELTA')
    && (effects.has('SERVER_ADD_BOND_POSITION_COUNT_SELL_PRICE') || effects.has('SERVER_ADD_BOND_BOARD_SELL_PRICE'));
}

function canConfirmEarlyStackLayers(m, ps, firstRound, lastRound) {
  return ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo && !!m.wave
    && m.round >= firstRound && m.round <= lastRound && m.gd.config.version?.id === 'act3autochess@V3_1'
    && m.lastResults.get(ps.playerId)?.perfect === true
    && Object.entries(ps.bonds).some(([id, bond]) => bond.active && m.gd.bond(id)?.isCore);
}

function disclosedRangedPressure(m, ps, round) {
  const gd = ps.gd || m.gd;
  const visible = ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo && !!m.wave
    && m.round === round && m.gd.config.version?.id === 'act3autochess@V3_1';
  // [ASSUMED] Compare a defended contact only for disclosed waves with
  // sustained ranged pressure. Leave the ordinary deployment available.
  return visible && m.nextEnemiesFor(ps).reduce((count, row) =>
    count + (visibleRangedThreat(row.enemyKey, gd.enemy(row.enemyKey), null) ? row.count : 0), 0) >= 8;
}

function disclosedMeleePressure(m, ps) {
  const gd = ps.gd || m.gd;
  const active = ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo && !!m.wave
    && m.round === gd.bossRound - 2 && m.gd.config.version?.id === 'act3autochess@V3_1';
  return active && m.nextEnemiesFor(ps).reduce((pressure, row) => pressure
    + (row.fly ? 0 : row.count * visibleMeleeThreat(row.enemyKey, gd.enemy(row.enemyKey), null)), 0) >= 6000;
}

function canConfirmBountyRelay(m, ps) {
  return ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo
    && !!m.wave && m.round === 9 && ps.bounties.length > 0 && m.alivePlayers().length > 1
    && m.gd.config.version?.id === 'act3autochess@V3_1';
}

function regulationBotWaveWindow(m, ps, firstRound = 7, lastRound = 9) {
  return ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo && !!m.wave
    && m.round >= firstRound && m.round <= lastRound && m.gd.config.version?.id === 'act3autochess@V3_1';
}

export const PLAYER_SURVIVAL_RELAY_LATE_FUNDED_PROMOTION_BOT = defineBotStrategy({
  id: 'player-survival-relay-late-funded-promotion',
  base: PLAYER_SURVIVAL_RELAY_AND_ROUND12_BATCHES_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_RELAY_AND_ROUND12_BATCHES_BOT.prepBegin(m, ps, options);
    ps._botLateFundedVisiblePromotion = regulationBotWaveWindow(m, ps);
    return prep;
  },
});

export const PLAYER_SURVIVAL_RELAY_KEEP_PROMOTED_FORMATION_BOT = defineBotStrategy({
  id: 'player-survival-relay-keep-promoted-formation',
  base: PLAYER_SURVIVAL_RELAY_LATE_FUNDED_PROMOTION_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_RELAY_LATE_FUNDED_PROMOTION_BOT.prepBegin(m, ps, options);
    ps._botKeepLatePromotionFormation = ps._botLateFundedVisiblePromotion;
    ps._botKeepPromotedFormation = ps._botLateFundedVisiblePromotion;
    return prep;
  },
});

function configureTierTwoLayerSale(m, ps) {
  ps._botLayerCommandOnPlannedSale = regulationBotWaveWindow(m, ps, 6, 11) && ps.bandId === 'band_sell';
  ps._botLayerSaleMinTier = ps._botLayerCommandOnPlannedSale ? 2 : 0;
}

export const PLAYER_SURVIVAL_RELAY_PROMOTION_AND_LAYER_SALE_BOT = defineBotStrategy({
  id: 'player-survival-relay-promotion-and-layer-sale',
  base: PLAYER_SURVIVAL_RELAY_KEEP_PROMOTED_FORMATION_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_RELAY_KEEP_PROMOTED_FORMATION_BOT.prepBegin(m, ps, options);
    configureTierTwoLayerSale(m, ps);
    return prep;
  },
});

export const PLAYER_SURVIVAL_TIMED_BOUNTY_PRESSURE_BOT = defineBotStrategy({
  id: 'player-survival-timed-bounty-pressure',
  base: PLAYER_SURVIVAL_RELAY_PROMOTION_AND_LAYER_SALE_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_RELAY_PROMOTION_AND_LAYER_SALE_BOT.prepBegin(m, ps, options);
    ps._botReviewBountyPressure = canConfirmBountyRelay(m, ps);
    return prep;
  },
});

export const PLAYER_SURVIVAL_REPEATABLE_BOUNTY_PRESSURE_BOT = defineBotStrategy({
  id: 'player-survival-repeatable-bounty-pressure',
  base: PLAYER_SURVIVAL_TIMED_BOUNTY_PRESSURE_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TIMED_BOUNTY_PRESSURE_BOT.prepBegin(m, ps, options);
    ps._botThirdBountyReview = ps._botReviewBountyPressure;
    return prep;
  },
});

export const PLAYER_SURVIVAL_REPEATABLE_EFFICIENT_BOUNTY_BOT = defineBotStrategy({
  id: 'player-survival-repeatable-efficient-bounty',
  base: PLAYER_SURVIVAL_REPEATABLE_BOUNTY_PRESSURE_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_REPEATABLE_BOUNTY_PRESSURE_BOT.prepBegin(m, ps, options);
    ps._botStopBountyReviewOnFailure = ps._botReviewBountyPressure;
    return prep;
  },
});

function visiblyStunnableWave(m, ps) {
  let count = 0;
  let vulnerable = 0;
  for (const row of m.nextEnemiesFor(ps)) {
    count += row.count;
    const enemy = (ps.gd || m.gd).enemy(row.enemyKey);
    if (enemy?.stats?.immunities && !enemy.stats.immunities.stun) vulnerable += row.count;
  }
  return count > 0 && vulnerable >= 0.65 * count;
}

export const PLAYER_SURVIVAL_CONFIRMED_HIDDEN_LAYER_GATE_BOT = defineBotStrategy({
  id: 'player-survival-confirmed-hidden-layer-gate',
  base: PLAYER_SURVIVAL_REPEATABLE_EFFICIENT_BOUNTY_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_REPEATABLE_EFFICIENT_BOUNTY_BOT.prepBegin(m, ps, options);
    const review = ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo && !m.wave
      && m.gd.config.version?.id === 'act3autochess@V3_1' && m.round === m.gd.bossRound;
    ps._botConfirmedLocalHiddenGate = review;
    ps._botReadyLocalHiddenGate = review;
    ps._botHoldDamageAtHiddenGate = review;
    return prep;
  },
});

export const PLAYER_SURVIVAL_PROJECTED_HIDDEN_LAYER_GATE_BOT = defineBotStrategy({
  id: 'player-survival-projected-hidden-layer-gate',
  base: PLAYER_SURVIVAL_CONFIRMED_HIDDEN_LAYER_GATE_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_CONFIRMED_HIDDEN_LAYER_GATE_BOT.prepBegin(m, ps, options);
    ps._botProjectOwnHiddenGateLayers = ps._botHoldDamageAtHiddenGate;
    return prep;
  },
});

export const PLAYER_SURVIVAL_SCOUTED_HIDDEN_LAYER_GATE_BOT = defineBotStrategy({
  id: 'player-survival-scouted-hidden-layer-gate',
  base: PLAYER_SURVIVAL_PROJECTED_HIDDEN_LAYER_GATE_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_PROJECTED_HIDDEN_LAYER_GATE_BOT.prepBegin(m, ps, options);
    ps._botProjectScoutedHiddenGateLayers = ps._botProjectOwnHiddenGateLayers;
    return prep;
  },
});

export const PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_SHOP_BOT = defineBotStrategy({
  id: 'player-survival-hidden-layer-gate-shop',
  base: PLAYER_SURVIVAL_SCOUTED_HIDDEN_LAYER_GATE_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_SCOUTED_HIDDEN_LAYER_GATE_BOT.prepBegin(m, ps, options);
    ps._botKeepBondsAtHiddenGate = ps._botProjectScoutedHiddenGateLayers;
    if (ps._botKeepBondsAtHiddenGate) {
      const team = m.alivePlayers();
      const layers = team.reduce((sum, mate) => sum + activatedLayers(mate.bondsView()), 0);
      ps._botHiddenGatePurchase = team.length >= 3 && layers >= 920 && layers <= m.gd.hiddenCore.multi;
    } else ps._botHiddenGatePurchase = false;
    return prep;
  },
});

export const PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_RECRUIT_BOT = defineBotStrategy({
  id: 'player-survival-hidden-layer-gate-recruit',
  base: PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_SHOP_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_SHOP_BOT.prepBegin(m, ps, options);
    ps._botAllowActiveMinorAtGate = ps._botKeepBondsAtHiddenGate;
    return prep;
  },
});

export const PLAYER_SURVIVAL_LAYER_GATE_AND_HIDDEN_AIM_BOT = defineBotStrategy({
  id: 'player-survival-layer-gate-and-hidden-aim',
  base: PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_RECRUIT_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_RECRUIT_BOT.prepBegin(m, ps, options);
    const review = ps._botPlayerView && ps.isBot && !ps.autoplay && !m.isSolo && !m.wave
      && m.gd.config.version?.id === 'act3autochess@V3_1' && m.round === m.gd.hiddenRound;
    ps._botReviewHiddenFixedCoverage = review;
    ps._botKeepHiddenCoverageRoster = review;
    return prep;
  },
});

export const PLAYER_SURVIVAL_HIDDEN_AIM_KEEP_ESCORT_PATHS_BOT = defineBotStrategy({
  id: 'player-survival-hidden-aim-keep-escort-paths',
  base: PLAYER_SURVIVAL_LAYER_GATE_AND_HIDDEN_AIM_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_LAYER_GATE_AND_HIDDEN_AIM_BOT.prepBegin(m, ps, options);
    ps._botKeepHiddenEscortPaths = ps._botReviewHiddenFixedCoverage;
    return prep;
  },
});

export const PLAYER_SURVIVAL_HIDDEN_ARTS_GEAR_BOT = defineBotStrategy({
  id: 'player-survival-hidden-arts-gear',
  base: PLAYER_SURVIVAL_HIDDEN_AIM_KEEP_ESCORT_PATHS_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_HIDDEN_AIM_KEEP_ESCORT_PATHS_BOT.prepBegin(m, ps, options);
    ps._botHiddenArtsGearOnly = ps._botKeepHiddenEscortPaths;
    if (ps._botHiddenArtsGearOnly) configureHiddenVisibleGear(ps, true);
    return prep;
  },
});

export const PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_BENCH_SHOP_BOT = defineBotStrategy({
  id: 'player-survival-hidden-layer-gate-bench-shop',
  base: PLAYER_SURVIVAL_HIDDEN_ARTS_GEAR_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_HIDDEN_ARTS_GEAR_BOT.prepBegin(m, ps, options);
    ps._botHiddenBenchGateShop = ps._botHiddenGatePurchase;
    return prep;
  },
});

export const PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_SCOUTED_BENCH_BOT = defineBotStrategy({
  id: 'player-survival-hidden-layer-gate-scouted-bench',
  base: PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_BENCH_SHOP_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_BENCH_SHOP_BOT.prepBegin(m, ps, options);
    ps._botBenchGateScoutedPrep = ps._botHiddenBenchGateShop;
    return prep;
  },
});

export const PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_PENDING_BENCH_BOT = defineBotStrategy({
  id: 'player-survival-hidden-layer-gate-pending-bench',
  base: PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_SCOUTED_BENCH_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_SCOUTED_BENCH_BOT.prepBegin(m, ps, options);
    ps._botBenchGatePendingAllowance = ps._botBenchGateScoutedPrep;
    return prep;
  },
});

export const PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_TAIL_BENCH_BOT = defineBotStrategy({
  id: 'player-survival-hidden-layer-gate-tail-bench',
  base: PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_PENDING_BENCH_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_PENDING_BENCH_BOT.prepBegin(m, ps, options);
    // [ASSUMED] Activate the bench alliance with the last discretionary
    // purchase so the seat can finish its normal roster first.
    ps._botBenchGateTailOnly = ps._botBenchGatePendingAllowance;
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_SAFE_AIM_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-safe-aim',
  base: PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_TAIL_BENCH_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_HIDDEN_LAYER_GATE_TAIL_BENCH_BOT.prepBegin(m, ps, options);
    ps._botHiddenSafeAimRetry = ps._botKeepHiddenEscortPaths;
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_GUARDED_TEAM_HEALING_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-guarded-team-healing',
  base: PLAYER_SURVIVAL_TAIL_GATE_SAFE_AIM_BOT,
  pickBand(m, ps) {
    const chosen = PLAYER_SURVIVAL_TAIL_GATE_SAFE_AIM_BOT.pickBand(m, ps);
    // [ASSUMED] Scheduled recruits and impactful later commands can be
    // part of clearing the final waves even without an early board effect.
    return coverUnassignedTeamMedic(m, ps, chosen, true);
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_EARLIER_TEAM_HEALING_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-earlier-team-healing',
  base: PLAYER_SURVIVAL_TAIL_GATE_GUARDED_TEAM_HEALING_BOT,
  pickBand(m, ps) {
    const chosen = PLAYER_SURVIVAL_TAIL_GATE_SAFE_AIM_BOT.pickBand(m, ps);
    return coverUnassignedTeamMedic(m, ps, chosen, true, 2);
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_ALTERNATE_RESERVES_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-alternate-reserves',
  base: PLAYER_SURVIVAL_TAIL_GATE_EARLIER_TEAM_HEALING_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_EARLIER_TEAM_HEALING_BOT.prepBegin(m, ps, options);
    // [ASSUMED] Another visible reserve can preserve the exact same active
    // tiers and still meet the gate without weakening leader output.
    ps._botReviewMoreHiddenGateSwaps = ps._botConfirmedLocalHiddenGate;
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_SOLO_EXACT_ESCORT_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-solo-exact-escort',
  base: PLAYER_SURVIVAL_TAIL_GATE_ALTERNATE_RESERVES_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_ALTERNATE_RESERVES_BOT.prepBegin(m, ps, options);
    const solo = ps._botKeepHiddenEscortPaths && m.alivePlayers().length === 3
      && m.bossGroupOf(ps)?.players.length === 1;
    ps._botHiddenSoloScreen = solo;
    ps._botHiddenSoloLeadReview = solo;
    ps._botHiddenSoloExactEscort = solo;
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_COVERED_CONTACT_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-covered-contact',
  base: PLAYER_SURVIVAL_TAIL_GATE_SOLO_EXACT_ESCORT_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_SOLO_EXACT_ESCORT_BOT.prepBegin(m, ps, options);
    // [ASSUMED] A blocking tile inside the existing ranged fire and
    // healing footprint can hold longer without changing the backline.
    ps._botReviewCoveredContactOnWinner = regulationBotWaveWindow(m, ps, 7, 8);
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_FUNDED_TIER_FIVE_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-funded-tier-five',
  base: PLAYER_SURVIVAL_TAIL_GATE_COVERED_CONTACT_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_COVERED_CONTACT_BOT.prepBegin(m, ps, options);
    // [ASSUMED] A clear last round does not justify spending the current
    // budget on tier five if it cannot pay for any unlocked recruit.
    ps._botRequireAffordableTierFive = regulationBotWaveWindow(m, ps, 8, 8);
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_CONTACT_FUNDED_LEVEL_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-contact-funded-level',
  base: PLAYER_SURVIVAL_TAIL_GATE_FUNDED_TIER_FIVE_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_FUNDED_TIER_FIVE_BOT.prepBegin(m, ps, options);
    // [ASSUMED] Keep the ordinary level timing except when the previous
    // round's clean result followed a change to this seat's blocking line.
    if (ps._botRequireAffordableTierFive) ps._botRequireAffordableTierFive = 'after-contact';
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_CONTACT_AND_PREP_RESERVE_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-contact-and-prep-reserve',
  base: PLAYER_SURVIVAL_TAIL_GATE_CONTACT_FUNDED_LEVEL_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_CONTACT_FUNDED_LEVEL_BOT.prepBegin(m, ps, options);
    ps._botReviewGatePreparedReserve = ps._botConfirmedLocalHiddenGate && ps._botHoldDamageAtHiddenGate;
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_RECURRING_LAYER_PROMOTION_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-recurring-layer-promotion',
  base: PLAYER_SURVIVAL_TAIL_GATE_CONTACT_AND_PREP_RESERVE_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_CONTACT_AND_PREP_RESERVE_BOT.prepBegin(m, ps, options);
    ps._botReviewRecurringLayerPromotion = regulationBotWaveWindow(m, ps, 6, 9)
      && ps._botTimeLimitedCommands?.promotion && ps._botTimeLimitedCommands?.previewPromotionTarget;
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_TIMED_LAYER_PROMOTION_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-timed-layer-promotion',
  base: PLAYER_SURVIVAL_TAIL_GATE_RECURRING_LAYER_PROMOTION_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_RECURRING_LAYER_PROMOTION_BOT.prepBegin(m, ps, options);
    if (!regulationBotWaveWindow(m, ps, 1, 13)) return prep;
    const command = (ps.gd || m.gd).band(ps.bandId)?.skills.some(skill =>
      skill.type === 'ACTIVE' && skill.cost === 0 && skill.availType === 'ALL_LIMIT'
      && skill.buffs.some(buff => buff.key === 'skill_upgrade_char'));
    if (command) {
      // [ASSUMED] An early cast must independently salvage defense. Otherwise
      // preserve the one cast for a proven midgame upgrade or layer source.
      ps._botTimeLimitedCommands = { ...ps._botTimeLimitedCommands, promotion: true, earlyPromotion: true,
        previewPromotionTarget: true, confirmPromotionBenefit: true, keepPromotionLayers: true };
      ps._botReviewRecurringLayerPromotion = m.round >= 6 && m.round <= 9;
    }
    return prep;
  },
});

export const PLAYER_SURVIVAL_TAIL_GATE_OPENING_PAIR_PROMOTION_BOT = defineBotStrategy({
  id: 'player-survival-tail-gate-opening-pair-promotion',
  base: PLAYER_SURVIVAL_TAIL_GATE_TIMED_LAYER_PROMOTION_BOT,
  prepBegin(m, ps, options) {
    const prep = PLAYER_SURVIVAL_TAIL_GATE_TIMED_LAYER_PROMOTION_BOT.prepBegin(m, ps, options);
    ps._botPreserveOpeningPromotionPair = regulationBotWaveWindow(m, ps, 2, 2)
      && ps._botTimeLimitedCommands?.promotion;
    return prep;
  },
});

const CAMPAIGN_PREP = createBotPrepSteps({
  arrangeSteps(m, ps, options) {
    return arrangeSteps(m, ps, { ...options, growLayers: ps._botBossRoute?.stackRound === m.round, stackCoverage: true });
  },
});

function stackCoverageBot(id, stackCoverage) {
  const prep = createBotPrepSteps({
    arrangeSteps(m, ps, options) {
      const previous = m.lastResults?.get(ps.playerId);
      const leaks = previous?.leaked?.filter(l => l && l.counted !== false).length ?? 0;
      const cap = m.gd.lpCapPerRound;
      // [ASSUMED] Only spend a lineup slot on pairing after a clean defense with LP to spare.
      const safe = !!previous && !leaks && previous.perfect !== false && ps.lp > 2 * cap;
      return arrangeSteps(m, ps, { ...options, stackCoverage, stackPairs: safe });
    },
  });
  return defineBotStrategy({
    id,
    base: FINAL_ASSAULT_BOT,
    prepBegin(m, ps, options) {
      if (!m.isSolo && m.wave && m.gd.regulationBondDraw) {
        return botPrepBeginSteps(m, ps, options, prep);
      }
      return FINAL_ASSAULT_BOT.prepBegin(m, ps, options);
    },
  });
}

export const STACK_COVERAGE_BOT = stackCoverageBot('stack-coverage', true);
export const STACK_ROUTE_COVERAGE_BOT = stackCoverageBot('stack-route-coverage', 'routes');

function naturalBondsBot(id, policy) {
  const plan = (m, ps) => naturalBondPlan(m, ps, policy);
  return defineBotStrategy({
    id,
    base: FINAL_ASSAULT_BOT,
    prepBegin(m, ps, options) {
      if (!m.isSolo && ps.isBot && !ps.autoplay && m.gd.regulationBondDraw && m.round <= m.gd.bossRound) {
        const assault = m.difficulty === 'ABYSS' && m.round === m.gd.bossRound;
        return botPrepBeginSteps(m, ps, options, assault ? ASSAULT_PREP : undefined, plan);
      }
      return FINAL_ASSAULT_BOT.prepBegin(m, ps, options);
    },
  });
}

export const NATURAL_BONDS_BOT = naturalBondsBot('natural-bonds', {});
export const TIMELY_BONDS_BOT = naturalBondsBot('timely-bonds', { timely: true });
export const PHASED_BONDS_BOT = naturalBondsBot('phased-bonds', { timely: true, phased: true });
export const SHARED_BONDS_BOT = naturalBondsBot('shared-bonds', { timely: true, phased: true, shared: true });

const FIRING_POSITION_PREP = createBotPrepSteps({
  arrangeSteps(m, ps, options) {
    return arrangeSteps(m, ps, { ...options, prioritizeLeader: true, respectLeaderSlots: true });
  },
});

function leaderPriorBot(id, leaderRolePrior) {
  const prep = createBotPrepSteps({
    arrangeSteps(m, ps, options) {
      return arrangeSteps(m, ps, { ...options, prioritizeLeader: true, leaderRolePrior });
    },
  });
  return defineBotStrategy({
    id,
    base: FINAL_ASSAULT_BOT,
    prepBegin(m, ps, options) {
      if (!m.isSolo && m.difficulty === 'ABYSS' && m.gd.regulationBondDraw && m.round === m.gd.bossRound) {
        return botPrepBeginSteps(m, ps, options, prep);
      }
      return FINAL_ASSAULT_BOT.prepBegin(m, ps, options);
    },
  });
}

export const BOSS_ROLE_PRIOR_BOT = leaderPriorBot('boss-role-prior', true);
export const BOSS_CONTACT_PRIOR_BOT = leaderPriorBot('boss-contact-prior', 'contact');

function fieldMemoryBot(id, rememberRole) {
  const prep = createBotPrepSteps({
    arrangeSteps(m, ps, options) {
      return arrangeSteps(m, ps, { ...options, rememberRole });
    },
  });
  return defineBotStrategy({
    id,
    base: FINAL_ASSAULT_BOT,
    prepBegin(m, ps, options) {
      if (!m.isSolo && ps.isBot && !ps.autoplay && m.wave && m.gd.regulationBondDraw && m.round >= m.gd.bossRound - 6) {
        return botPrepBeginSteps(m, ps, options, prep);
      }
      return FINAL_ASSAULT_BOT.prepBegin(m, ps, options);
    },
  });
}

export const FIELD_MEMORY_BOT = fieldMemoryBot('field-memory', true);
export const FIELD_MEMORY_PLACEMENT_BOT = fieldMemoryBot('field-memory-placement', 'placement');
