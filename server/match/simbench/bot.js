// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
// server/match/bot.js — AI player (DESIGN §6.6). Used for AI teammates and "AI 托管" (g.autoplay; a departed human
// is eliminated, Match._quit). Every action goes through the same validated
// PlayerState handlers a human uses; randomness only from the match's bot rng (deterministic per seed).
//
// It reads only what a player can see: its own state, the shop, the shared pool's copies left, the teammates' bond
// strips, and the round's enemy preview (composition and routes, research 06 §4.3 "查看当前回合即将迎击的敌方单位").
//
// Prep routine (botPrep):
//   1. take a pending reward offer (merge progress, bond synergy, tier)
//   2. economy. The bond plan (bondPlan): a focus core bond — owned members, members the shop can still bring at this
//      level, banked layers, last round's focus (commit instead of flip-flopping), minus a teammate's main core bond
//      (its bond strip; the shop pool is shared) — and a second bond (most owned members, next threshold within
//      reach). A 职业队 strategy (one that supplies a core bond: 杜遥夜 炎, 贾维 叙拉古 …) makes that bond the focus from
//      round 1 and takes the refreshes it rigs toward it (杜遥夜's first two, 佩佩's after a 2 / 4 / 6 level-up) before the
//      level-up (§37.35). Keepers: the deployed operators, focus / second members, chess of tier ≥ shop level − 1. Sell bench
//      chess that neither make the lineup nor build toward something (a pair whose third copy can still come, a
//      keeper, an elite; ≤ BENCH_BUDGET spare units, pairs first), buy toward a full board (the deploy cap is 8 from
//      round 1), complete every merge it can afford — before a level-up can spend the funds —, level the 调度中心 on a
//      curve (free levels always; the −1/round discount is waited for early), then spend the rest (leftover funds are
//      lost at prep end; a band that keeps them, 坎诺特, holds its interest capital back — fundsReserve): with a full
//      board a purchase must be merge progress or a lineup upgrade AND worth more than the refreshes its price would
//      pay for — refreshValue: Σ over the held pairs of P(a refresh shows the third copy, the shop's copy-weighted odds
//      over the shared pool) × MERGE_HIT (an elite plus the merge's free pick of the next tier) — else it refreshes. A
//      third copy it cannot afford freezes the shop for the next round (maybeFreeze). Purchase scores: merge progress >
//      bond thresholds (focus, second) > role needs (blockers, anti-air when the wave flies, one or two healers) >
//      tier and armour fit (the share of a dealer's damage the round's DEF / RES lets through, effDps; an attack on every
//      enemy in range — 阵法术师 / 轰击术师 — counts double, splash and chain a little, CROWD). A merge that
//      consumes a deployed copy leaves the elite on that copy's tile (PRTS 卫戍协议/帮助, PlayerState._mergeChess):
//      nothing here assumes it in the hand — steps 3–4 plan it like any owned unit (kept, moved or benched).
//   3. lineup: the deployed set maximizes unit value (tier, elite, items, armour fit) + activated bond tiers (exact
//      counting via computeBonds; every deployed focus member counts toward the next threshold) + composition
//      (chooseLineup: greedy seed + swap hill-climbing).
//   4. placement (planLayout): the round's routes are traced over the own board from the enemy preview (ground
//      routes on the stage's device-aware ground paths, flying routes through their checkpoints; 近地悬浮 enemies walk
//      the ground path but count as flyers) and weighted by their enemies; an exposure model (tile time × DPS of the
//      covering units against the round's DEF / RES, blocker hold time, flyers only for anti-air) is maximized
//      greedily — blockers first, then damage dealers by DPS, then healers — over every
//      (legal tile, direction) pair of the server's deploy map (no 深水区). A MELEE operator is planned on the ground
//      tiles, where it blocks — except one whose trait reads 「可以放置于远程位」 (歌蕾蒂娅, 崖心, 见行者, any module:
//      placeClass 'all', shared/highGround.js), which takes a 高台 whose range covers the enemy road, else the ground
//      (owner 2026-10-04 for the 高台 preference, 2026-10-05 for who may use one). It stays a blocker in the lineup
//      (basePositionClass). A blocker whose range grid is its own tile only (range 0-1: 角峰, 古米, 泡泡, 折桠, 菲莱, 蛇屠箱,
//      塞雷娅, 余) is planned on a free tile of the enemy road first: off it nothing is blocked or hit. Each unit's range grid — the one it is
//      deployed with, rangeRec (loadoutRecord attackRangeGrid; 信仰搅拌机 S3 uses that skill's grid as-is, #31) — is rotated per direction (DESIGN §3; RIGHT is tried first
//      and kept on ties, so symmetric ranges and melee units whose front adds nothing stay facing the gates), so
//      ranged units turn toward the enemy path tiles they cover best and blockers toward the road; on 气流 tiles
//      (act2 m01 blowers) the DPS is scaled by the blower ATK bonus of that direction (with / against / across). The last
//      arrangement of a prep REHEARSES up to m.botRehearsal distinct layout variants with the real Battle and normal
//      battle inputs (isolated preview dispatch, no settlement) and keeps the one with the fewest leaks. The default plan is
//      placed first (the Final Assault puts the leader chain second, leaderChainPlan §37.33); other lineups go after the
//      usual candidates — the Final Assault's damage lineups (faDamageLineups §37.62) and, against 阿利斯泰尔's plus-shaped
//      strike, spaced body plans (§37.64), a co-op normal round's R5–R13 alternatives (coopAltLineups §37.63); Match steps the rehearsal
//      in wall-clock-bounded slices (botPrepBegin → job.run → botPrepEnd) so
//      whole simulated battles never block the server's event loop. With `m.botRehearsalDelegate` an AI teammate's
//      candidates go to the current host's browser instead (a human seat under AI 托管 keeps the server's rehearsal)
//      and the server simulates them only when nobody answers (MatchRehearsal).
//      The prep routine itself is sliced the same way:
//      botPrepBeginSteps / botPrepEndSteps (and planLayoutSteps, arrangeSteps, createRehearsalSteps) are step
//      generators that yield between whole actions (never with a transient board) — the same actions in the same
//      order as the one-shot functions (runSteps), hence the same rng draws and decisions.
//      The summon cards of the placed operators (赫默's 医疗探机, 伺夜's 狼群 …; user playtest #6) are placed after
//      them on the best remaining tiles — a tactician's 援军 (狼群 / 流形) only on a tile of its owner's attack range
//      (its tactical point: PlayerState.summonRange, the server's legality; player report #9 after 0.1.0) —, 凯瑟琳's
//      支援装置 next to the best operator no device faces yet, facing it. Legality is the server's: the bot plans on the deploy map (board.js legalTiles) and
//      a tile g.move refuses is skipped for the next best one.
//   5. items by what they do (itemTarget): equipment on the strongest deployed damage dealers (survival items on
//      blockers, bond signature items on a member), 信标 on a bench single, 拟态物质 on a pair, 博士投影 (both
//      qualities) on the strongest normal operator, 突变细胞 on the highest-tier normal single below 6阶 outside the focus
//      bond (cellTarget: never an elite or a pair member; the operator its transformation gains joins the bench — the buy loop's bench
//      shed leaves a piece gained since the last prep alone, rememberOwned — and steps 3–4 of the next prep deploy it
//      like any owned unit), bond items on a focus member; Arts (useArt): 画卷 copies the most valuable
//      deployed operator, 教鞭 / “神秘顾客” are used after a perfect battle and kept otherwise (consume-on-equip items /
//      Arts only with a handler)
//   6. resolve the temp slots (a 突变细胞 left there — it comes back after every transformation — gets a hand slot made
//      for it, makeHandRoom, instead of being destroyed), keep one hand slot free (freeHandSlot: a kept bounty Art goes
//      before a chess on a bot's own seat, never on a human's seat under AI 托管), then Ready.
// Strategy (botPickBand): weighted by starting LP among the offered bands, on 终极 also by the bots' measured strength with
// each band (bandStrength, §37.46), and in a co-op 终极 draft Touch (外勤医疗, a medic on every player's field) once another
// player holds 歌利亚 (teamMedicBoost, §37.63); a co-op seat gone before its pick (before the draft or during it) takes
// Touch while nobody else holds it, else any strategy alike, never 歌利亚 (departedWeight, §37.65); never one whose
// mechanic rides on a bond the mode switches off (gd.bandBondIds = bands.json bondIds: the bond its text names in <…> or
// its blackboards name — 标准's 潘格尼尼, 克莱门莎, 玛恩纳; DESIGN §21.26); alone, 老鲤's withheld first-round funds only
// rarely (× 0.02).
// 机变 (botPickCard): a bounty by its expected payout minus the expected LP lost — bountyKillChance runs the exposure
// model for that one enemy against the own board; a card the board is unlikely to beat wins only when nothing better
// is offered or it pays much more —; tactic cards by what they act on (a 盟誓 / 驰援 card on the own bonds, 升华 …);
// items by tier and use.
// Placement quality (tools/matchrun sweeps, research-faithful waves): the planner beats random layouts by ≈ 8 points
// of kill rate and rehearsal adds ≈ 5 more; see docs/META.md §1.5. Old vs new decisions on the same seeds:
// tools/botbench.mjs.

import { botBondUnavailable } from './botBondGroups.js';
import { projectBondLineup } from './botBondLineup.js';
import { planningPool, publicBotBondPlayable, publicBotRecruitMinimumTier } from './botVisiblePool.js';
import { limitVisibleBossPreview, limitVisibleBossTeamPreview, publishedBeastBlock, visibleBattleOptions,
  visibleBossBattleOptions, visibleBossMateInput, visibleReadyBossRemainder, visibleWave } from './botVisibleWave.js';
import { advisorPlan, planOf, planMain, planSells, planItemWanted, planEquips, planContains, planUnitWeight, planPlacementWeight,
  planBuyTarget } from '../aiPlan.js';
import { planProtected } from '../aiEconomy.js';
import { createPrepSteps } from './botPrep.js';
import { refineFormationSteps } from './botFormationCandidates.js';
import { leaderRangeFraction, peakWaveArrivals, refineWaveFormation, scoreWaveFormation, visibleAxisThreat, visibleChargeSpeed, visibleDeathSplash, visibleEquipmentBlock, visibleFlightRebirth, visibleLaneWeights, visibleMeleeAttack, visibleMeleeThreat, visibleMinimumBlock, visibleRangedThreat, visibleShotReach, visibleSkillRoles } from './botWaveFormation.js';
import { ASPD_MIN, COLS as SIM_COLS, TICK } from '../../sim/constants.js';
import { FA_LEAK_SECONDS, rehearsalCap, RehearsalRun, RehearsalScore } from './rehearsal.js';
import { Grid } from '../../sim/grid.js';
import { deriveSeed } from '../../sim/rng.js';
import { freeSlot, countFree, legalTiles, canPlace, positionClass, placeClass, basePositionClass, parseKey, tileKey, FIELD, pieceDir, boardTileOf, fieldTile, BOSS_MIRROR_COL } from '../board.js';
import { rotateOffset, normDir, mirrorDir, oppositeDir } from '../../sim/dir.js';
import { itemKey } from '../gamedata.js';
import { commandDraftView, commandSkill, commandTargets, commandView, keepsFunds, paramsOf, skillRows } from '../bandCommands.js';
import { activatedLayers, computeBonds, pieceBonds, thresholdsOf } from '../bondsMeta.js';
import { isFlyKey, bountySpawns, buildUniteWave, withBounties } from '../waves.js';
import { previewPlayer } from '../preview.js';
import { applyVisiblePrepLayers, projectedTierBandLayers } from './botVisiblePrepLayers.js';
import { bossPoolHp, SharedBossPool } from '../finalAssault.js';
import { gateOf, GEO, layerGainRoom, REHEARSAL_MAX_CANDIDATES } from '../../../shared/constants.js';
import { diySlot } from '../../../shared/diy.js';
import { mitigate } from '../../sim/attack.js';
import { HOVER_KEYS } from '../../sim/content/enemies.js';
import { SELF_BOUND, PLUS_STRIKE } from '../../sim/content/bosses.js';
import { bodyKeys, normHitArea } from '../../sim/body.js';
import { chenSwordContact } from './botChenSword.js';
import { activeSkillRangeGrid, attackRangeGrid, loadoutRecord, resolveRecordLoadout } from '../../../shared/loadoutRecord.js';
import { cultivateMul } from '../../../shared/potential.js';
import { morphSlotPolicy, ruleOption } from '../../../shared/plugins/rules.js';
import { chessIsDiy, itemForbidsDiy } from '../../../shared/itemRules.js';

/**
 * Drive a step generator (planLayoutSteps, createRehearsalSteps, arrangeSteps, botPrepBeginSteps …) to its end in one
 * go and return its value — the synchronous form every step generator also has (tools, tests, botPrep).
 */
export function runSteps(gen) {
  let r;
  do r = gen.next(); while (!r.done); // loop-cap: generator
  return r.value;
}

/**
 * [ASSUMED] §35.63: share of an advisor plan's unit weight (aiPlan planUnitWeight, up to +48) in a piece's lineup and
 * bench value. Unit power runs 10-25 and computeBonds already scores the plan's bonds exactly, so the full weight
 * benched tier 5/6 carries for tier 1-2 plan members (27 of 38 LLM preps from R10).
 */
const PLAN_UNIT_SHARE = 0.25;
/** Lineup value of each deployed member of the focus bond (up to its top threshold). */
const FOCUS_MEMBER = 4;
/**
 * [ASSUMED] §35.62: lineup value of a core bond at its second tier or above (6 拉特兰 / 叙拉古 …, 5 阿戈尔), on top of the
 * linear tier weight. The guides build around a 6-member main (handoff/round51 RESEARCH §2); measured on ABYSS solo, a
 * linear weight never fielded one (boards stayed 3 + 3 + 3) even with 6 distinct members owned.
 */
const CORE_TOP_TIER = 30;
/** §37.43: lineup bonus for the top tier of a core bond whose top threshold exceeds the deploy cap (炎 9). */
const TOP_ABOVE_CAP = 60;
/** [ASSUMED] §35.62: bench members of a core bond with at least this many distinct owned members are not sold as junk. */
const CORE_KEEP_OWNED = 4;
/**
 * [ASSUMED] §35.63 commitment to a 6-member core: last round's focus keeps CORE_LOCK (was 6) once 3 members are owned, a
 * new focus member is worth CORE_MEMBER more on the way to the top threshold, and a refresh that may show one is worth
 * CORE_HIT × P(shown) (coreGap).
 */
const CORE_LOCK = 16;
const CORE_MEMBER = 10;
const CORE_HIT = 20;
/**
 * [ASSUMED] §35.63 sustain floor: from HEAL_FROM the lineup values its first healer at HEAL_FIRST and a second one from R9
 * at HEAL_SECOND (buyScore: the first healer +14, a second from R8 +4). Bots fielded 0.1–0.5 healers in R4–R13 and died
 * to DOT / ELEMENT / SPECIAL rounds; 终极 co-op seats alive at the Final Assault rose with it. §37.40 [ASSUMED]: solo only
 * since — co-op enemies carry 2–2.5× the solo HP from R7, and with the bots of §37.37–§37.39 a co-op seat does better
 * fielding a dealer in that slot (see COOP_BENCH_BUDGET for the whole co-op change).
 */
const HEAL_FROM = 5;
const HEAL_FIRST = 16;
const HEAL_SECOND = 6;
/** Value per unit of armour fit (the share of a dealer's damage the round's DEF / RES lets through, armorFit). */
const ARMOR_WEIGHT = 10;
/** Least buy score of a purchase once the board is full (below it the bot refreshes instead). */
const BUY_FULL_MIN = 8;
/**
 * Value of completing an elite (+25 % stats, skill level 7, and the merge's free pick of three tier min(level + 1, 6)
 * chess — worth having for any pair, a cheap one included) and of making a keeper's pair; refreshValue weighs them by
 * the shop odds.
 */
const MERGE_HIT = 36;
const PAIR_HIT = 8;
/** Pairs the bench holds at once while refreshes hunt their third copies (each takes a hand slot or two). */
const MAX_PAIRS = 4;
/** Refreshes per prep at most (funds bound them first). */
const MAX_REFRESHES = 16;
/** Spare bench units kept beyond the lineup at the prep start (pairs first). */
const BENCH_BUDGET = 6;
/**
 * §37.40 [ASSUMED] co-op play: a co-op seat keeps 4 spare bench units (solo 6), fields no healer for its own sake (the
 * HEAL_FIRST / HEAL_SECOND lineup terms are solo only) and takes the bounty card with the least enemy HP (bountyPick).
 * 终极 co-op 1–320 against §37.39: 35.9 → 43.7 % pool completion (+7.8 ± 2.5 paired), wins 46 → 73; leaving one of the
 * three out cost 3.4 / 3.7 / 4.3 points. In solo none of them helped (−2.8 / −0.2 / −0.3).
 */
const COOP_BENCH_BUDGET = 4;
/**
 * Shop level the bot aims for at the start of round r (index = round). §35.63: L5 at R9 and L6 at R11 (were R10 / R12),
 * the community rhythm 3-5-7-9 (BV19UXZBJExQ reply; handoff/round51 RESEARCH §3.2) plus one step: 终极 solo boards
 * reached the Final Assault short of leader damage, and bots on this curve dealt about 40 % more of it.
 * §37.38 [ASSUMED]: no L6 (BOT_MAX_LEVEL). Its 10–11 funds at R11 and the tier-6 copies in every later shop cost more
 * than tier 6 brings: capped at L5 the bots field more elites (R13 1.6 → 2.1) and layers (171 → 202), and 终极 solo pool
 * completion rose 32.0 → 39.0 % on 160 seeds (+6.9 ± 2.3 paired). L4 as the cap, or L5 a round earlier or later, was worse.
 */
const LEVEL_TARGET = [1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 5, 5, 5, 5, 5];
const BOT_MAX_LEVEL = 5;
/**
 * AI 托管 of a human with 自选 picks (0.2.0; bots field none): the buy score of one of the player's own slotted pieces —
 * the operator the player chose to field (follow-up #13: under AI 托管 they were rarely bought) — and the 调度中心 is
 * levelled one round earlier for the step that opens a slotted tier (levelUp).
 */
export const DIY_PIECE_BONUS = 12;
const TIER_POWER = [0, 10, 12.5, 15, 18, 21.5, 25];
/** Prep-side 特质 that keep adding bond layers every round / every refresh (a player's main layer engine). */
const RECURRING_TRAIT_EVENTS = new Set(['SERVER_PREP_START', 'SERVER_PREP_FIN', 'SERVER_REFRESH_SHOP']);
const LAYER_TRAIT_RE = /BOND|LAYER/;
const ECON_TRAIT_RE = /GOLD|REFRESH|COIN/;
const DEFAULT_MELEE_RANGE = [[0, 0], [0, 1]];

/**
 * Band pick among the strategies the mode offers (gd.bandIds): weighted by starting LP (sturdier strategies are
 * preferred) — (LP − 18)², cubed on 终极 (§37.34 [ASSUMED]: most 终极 solo bots that fell did so in rounds 11–13 with
 * half the LP of those that reached the Final Assault; botbench 80 seeds: Final Assault reached 50 → 56). §37.39
 * [ASSUMED]: on 终极 co-op too — the team plays on while one seat lives, and the draft gives 歌利亚 (45 LP) to one seat at
 * most: co-op games with a 歌利亚 seat reached the Final Assault 52 % of the time against 36 % without (320 seeds), and
 * the cube puts one in 94 % of games instead of 69 %. Alone, a band that withholds the first rounds' funds (老鲤 "资金暂存": no operator in R1–R2, every enemy
 * leaks) is avoided — only 联防 teammates cover that. A band whose mechanic rides on a bond the mode switches off
 * (gd.bandBondIds ∩ gd.modeInactiveBonds — 标准: 潘格尼尼 <拉特兰>, 克莱门莎 <阿戈尔>, 玛恩纳 <卡西米尔>) weighs 0, never taken
 * (DESIGN §21.26). [ASSUMED] A living teammate's opening strategy soft-reserves those bonds before anyone is deployed:
 * the weight stays positive, at a quarter of the unreserved weight, so the strategy can still be drawn, and the
 * reservation ends when that teammate is eliminated (alivePlayers). #121 [ASSUMED]: a band whose mechanic also changes
 * the teammates' enemies (鸭爵 「神秘顾客」: from R5 some enemies of the player AND the teammates become 鸭爵 / 高普尼克 /
 * 流泪小子 / 圆仔, which break through boards built for the normal wave) burdens the whole team, so it keeps a tenth of its
 * weight while a teammate lives (MATE_BURDEN); alone it only touches the own field. §37.46 (the maintainer's choice of
 * 2026-10-30): on 终极 the weight is also multiplied by how well the bots play each band (bandStrength). With every band
 * excluded, the default band. One rng draw per call (deterministic per seed); a solo match has no teammate to reserve
 * against.
 */
const SOFT_BAND_RESERVE = 0.25;
const MATE_BURDEN = 0.1;
/**
 * §37.46: the bots' own strength with each band of the default version — 终极 solo pool completion (%) of 80 forced games
 * per band (seeds 1–80, botbench --band) at dev 17a075f1 (handoff/round57). Forced 40 games already ranked them far apart:
 * the passive combat buffs on top (阿米娅 +40 % ATK / HP with 5 active bonds, 华法琳's layers by distinct tiers), the
 * effects the bots barely use at the bottom; 歌利亚's 45 LP lands mid-table. Re-measure after a bot change that moves a
 * band (handoff/round57/sweep.sh).
 */
const BAND_STRENGTH = Object.freeze({
  band_amiya: 51.8, band_bldsk: 51.2, band_sciurus: 48.1, band_quintus: 47.7, band_ermengard: 47.2, band_qalaisa: 47.2,
  band_sarkazb: 47.1, band_mlyss: 46.5, band_cannot: 45.1, band_amedic: 44.6, band_ioleta: 43.0, band_harold: 42.9,
  band_chen: 42.3, band_makiri: 42.2, band_emperor: 41.6, band_dusk: 40.5, band_ducklord: 40.2, band_kirara: 39.9,
  band_yu: 39.9, band_jesica: 39.3, band_doberm: 39.2, band_orchid: 39.2, band_cathy: 38.8, band_chiave: 38.2,
  band_duyaoy: 35.8, band_mberry: 35.6, band_damaztic: 34.2, band_paganini: 33.8, band_humus: 32.0, band_malkie: 31.9,
  band_fang: 31.4, band_narant: 31.4, band_lisa: 31.3, band_pepe: 30.6, band_vodfox: 29.5, band_lmlee: 29.2,
  band_pith: 28.5, band_justin: 28.3, band_mlynar: 25.1, band_clementia: 18.6,
});
const BAND_STRENGTH_MEAN = Object.values(BAND_STRENGTH).reduce((s, v) => s + v, 0) / Object.keys(BAND_STRENGTH).length;
/** Pulled toward the mean by the 80-seed noise (SE ≈ 4 points against a spread of ≈ 7). */
const BAND_STRENGTH_SHRINK = 0.7;
const BAND_STRENGTH_POWER = 6;
/**
 * §37.46 [ASSUMED]: the 终极 pick multiplier of band `id` — (shrunk strength / 50)^6; against 歌利亚's: 阿米娅 ×1.5,
 * 杜宾 / 梓兰 ×0.45, 克莱门莎 ×0.03. 歌利亚 still leads on its LP (57 % of solo picks instead of 44 %). Pool completion
 * against the LP weight alone: solo 1–320 +1.9 ± 1.5, fresh seeds 481–640 +4.9 ± 2.2 (321–480 with a 40-game table:
 * +5.8 ± 2.1), wins 65 → 77 over the three; co-op 1–320 −0.6 ± 2.9, fresh 401–480 +8.0 ± 6.2 (321–400: +5.0 ± 5.1), wins
 * 113 → 111 — the table measures solo play, co-op about even. 1 off 终极 (only the default version has 终极: the other
 * versions' modes stop at 绝境); a band missing from the table (plugin data) counts as the mean.
 */
export function bandStrength(m, id) {
  if (m.difficulty !== 'ABYSS') return 1;
  const s = Object.hasOwn(BAND_STRENGTH, id) ? BAND_STRENGTH[id] : BAND_STRENGTH_MEAN;
  return ((BAND_STRENGTH_MEAN + BAND_STRENGTH_SHRINK * (s - BAND_STRENGTH_MEAN)) / 50) ** BAND_STRENGTH_POWER;
}
/**
 * §37.63 [ASSUMED] Co-op 终极: Touch's 外勤医疗 (TEAM_MEDIC) is a team grant — the reserve medic stands on every player's
 * field from the first battle and stays after its holder falls (§30.14) — while the weights above value a strategy for
 * its own seat, so the bots drafted it in 50 of 320 co-op 终极 games (with it: 64.9 % pool completion, without: 53.0 %).
 * A seat the AI drafts for (an AI seat, AI 托管; a seat gone before its pick, before the draft or during it, drafts by
 * departedWeight) takes it (× TEAM_MEDIC_BOOST) while no other player holds it, once another
 * player holds 歌利亚 (TEAM_ANCHOR, the 45-LP seat the team keeps as its last: never instead of it; at once in a version
 * without it), and not while a departed seat is still to pick: that seat takes it (§37.65). A plugin
 * strategy built on either (its effectRef) counts as it, like m.teamMedicGranted. Only while the seat drafts (m.draft
 * without its pick; tests also ask botPickBand after the draft).
 */
const TEAM_MEDIC = 'band_amedic';
const TEAM_ANCHOR = 'band_sarkazb';
const TEAM_MEDIC_BOOST = 1000;
/** A co-op seat gone before its strategy pick (before the draft or during it): eliminated when it left (_quit), so the AI
 * drafts for it at its turn (botControlled). */
const departed = (m, p) => !m.isSolo && p?.alive === false;
function teamMedicBoost(m, ps, ids) {
  if (m.isSolo || m.difficulty !== 'ABYSS' || !ps || !m.draft || m.draft.picks?.[ps.playerId] || !ids.includes(TEAM_MEDIC)) return 1;
  const gd = ps.gd || m.gd;
  const effect = (id) => gd.band(id)?.effectRef ?? id;
  const order = m.order || [];
  const others = order.filter((p) => p !== ps && p.bandId);
  if (order.length < 2 || others.some((p) => effect(p.bandId) === TEAM_MEDIC)) return 1;
  if (order.some((p) => p !== ps && departed(m, p) && !m.draft.picks?.[p.playerId])) return 1;
  return !ids.includes(TEAM_ANCHOR) || others.some((p) => effect(p.bandId) === TEAM_ANCHOR) ? TEAM_MEDIC_BOOST : 1;
}
/**
 * §37.65 [ASSUMED] The weight of band `id` for a seat gone before its pick (departed: a human who left during INFO_CHECK,
 * or during the draft before its pick — it keeps its place in the order, _quit). It has no field, so nothing the weights
 * above measure counts for it — its LP, the bots' strength with a band, its funds: by them a seat gone before the draft
 * drafted 歌利亚 in 8 of 20 probe games (2 humans + 2 AI, co-op 终极, one human gone), which no living teammate could then
 * take, and a living seat after it then took Touch, its 歌利亚 counting as the team's (teamMedicBoost); one leaving during
 * the draft took the default 华法琳. Its strategy acts only through a team grant that outlives its holder, Touch's 外勤医疗
 * (m.teamMedicGranted counts every seat, §30.14): it takes Touch while no other player holds it, else any offered
 * strategy alike, never 歌利亚 (a plugin strategy built on either counts as it); on every difficulty, the LP weight being
 * meaningless there too. A band whose bond the mode switches off stays out (DESIGN §21.26). Games with a seat gone before
 * the draft, paired against 46b5c55d (终极, seeds 1–40): pool completion 59.4 → 74.3 % (+14.9 ± 5.8), wins 15 → 17.
 */
function departedWeight(m, ps, gd, ids, inactive) {
  const effect = (id) => gd.band(id)?.effectRef ?? id;
  const medicFree = ids.some((id) => effect(id) === TEAM_MEDIC && !inactive(id))
    && !(m.order || []).some((p) => p !== ps && p.bandId && effect(p.bandId) === TEAM_MEDIC);
  return (id) => {
    if (inactive(id) || effect(id) === TEAM_ANCHOR) return 0;
    return !medicFree || effect(id) === TEAM_MEDIC ? 1 : 0;
  };
}
/**
 * §37.69 [ASSUMED] Solo 终极: 杰西卡 for 谢拉格. The owner (2026-11-03): 「谢拉格职业队挺弱的，谢拉格我都是玩杰西卡策略的」.
 * 杰西卡's 【集结指示】 gives a 寻呼模块 at the R4 / R7 / R10 / R13 preps; equipped, it offers three operators sharing a bond
 * with its carrier, one of them free (≤ the shop level). Under the weights above the bots drafted it in 0 of 480 solo
 * 终极 games (22 LP against 歌利亚's 45). The solo AI seat (not 托管) now drafts it whenever the shared pool can still
 * supply 谢拉格's top threshold (pagerPick: 6 distinct members of tier ≤ BOT_MAX_LEVEL — a drawn 本局禁用 谢拉格 removes
 * the single-bond ones), taking the one rng draw the weighted pick takes, and builds 谢拉格 from R1 as its main bond
 * (pagerSeat, bandMain): its 寻呼模块 go on the member most likely to bring a missing one (pagerCarrier), offers take a
 * missing member, and the shop hunt below (pagerPlan …) buys and keeps them.
 * Measured (handoff/round64, solo 终极): 6 谢拉格 swapped in for free is worth +16.9 ± 2.8 pool completion over the same
 * focus with random singles swapped in (CRN seeds 1–160). This route, natural seeds 1–480 against bfd2a920 + §37.68:
 * wins 105 → 149 (21.9 → 31.0 %, paired +9.2 ± 2.4 points: 91 games loss → win, 47 win → loss), pool completion
 * +5.2 ± 1.7, died before the Final Assault 52 → 68 (it starts with 22 LP).
 */
const PAGER_BAND = 'band_jesica';
const PAGER_BOND = 'kjeragShip';
const PAGER_ITEM = 'use_equip_reward_special_goods_char_chess';
/** The top threshold of `bond` (谢拉格: 6). */
function topThreshold(gd, bond) {
  const th = gd.bond(bond)?.thresholds;
  return Array.isArray(th) && th.length ? th[th.length - 1] : Infinity;
}
/**
 * Distinct members of `bond` a seat can still hold: its owned ones plus the unowned ones of tier ≤ BOT_MAX_LEVEL the
 * shared pool has copies of (banned chess are not in it).
 */
function bondReach(m, ps, bond, owned = null, maxLevel = BOT_MAX_LEVEL) {
  const gd = ps?.gd || m.gd;
  let n = owned ? owned.counts.get(bond) || 0 : 0;
  for (const [id, e] of planningPool(m, ps)?.entries || []) {
    if (!(e.left > 0) || e.tier > maxLevel || owned?.bases.has(id)) continue;
    if ((gd.chess(id)?.bonds || []).includes(bond)) n++;
  }
  return n;
}
/** §37.69: the strategy the solo AI seat drafts for 谢拉格 (null: the weighted pick decides). */
function pagerPick(m, ps, ids, inactive) {
  if (!m.isSolo || m.difficulty !== 'ABYSS' || !ps || !ps.isBot || ps.autoplay) return null;
  const gd = ps.gd || m.gd;
  if (botBondUnavailable(m, PAGER_BOND, ps)) return null;
  const id = ids.find((b) => (gd.band(b)?.effectRef ?? b) === PAGER_BAND && !inactive(b));
  return id && bondReach(m, ps, PAGER_BOND) >= topThreshold(gd, PAGER_BOND) ? id : null;
}
/**
 * §37.69: the solo AI seat that builds 谢拉格 on 杰西卡 — from R1. Decided at its first look: a 杰西卡 the weights drew
 * where 6 members can no longer come plays as before. §37.71: an advisor plan turns it off only by naming another core
 * bond as its main (planMain), for that prep.
 */
function pagerSeat(m, ps) {
  if (!pagerEligible(m, ps) || (planMain(m, ps) ?? PAGER_BOND) !== PAGER_BOND) return false;
  if (ps._botPager === undefined) ps._botPager = bondReach(m, ps, PAGER_BOND, ownedBonds(m, ps)) >= topThreshold(ps.gd || m.gd, PAGER_BOND);
  return ps._botPager;
}
/** The solo 终极 AI seat on 杰西卡 (or a plugin band built on it), its bond on, from R1. */
function pagerEligible(m, ps) {
  if (!ps || !m.isSolo || m.difficulty !== 'ABYSS' || !ps.isBot || ps.autoplay || !(m.round >= 1)) return false;
  const gd = ps.gd || m.gd;
  return (gd.band(ps.bandId)?.effectRef ?? ps.bandId) === PAGER_BAND && !botBondUnavailable(m, PAGER_BOND, ps);
}
/** §37.71: pagerSeat without a plan's main, its first look not cached (botIntent). */
function pagerSeatPeek(m, ps) {
  if (!pagerEligible(m, ps)) return false;
  return ps._botPager ?? bondReach(m, ps, PAGER_BOND, ownedBonds(m, ps)) >= topThreshold(ps.gd || m.gd, PAGER_BOND);
}
/**
 * The weights botPickBand draws from, without the draw: { forced, pairs: [[band id, weight]] } — `forced` a band a rule
 * takes outright (§37.69 杰西卡), else null with the weights. No draw, no cache: §37.71's digest shows them to an external
 * AI seat as the bot's default.
 */
export function botBandWeights(m, ps, { rosterFit = false, publicReservations = false, functional = false,
  immediate = false, decisive = false, openingFunds = false, publishedCombat = false, siracusaPressure = false,
  eliteOpening = false, protectedDraft = false, routeDraft = false, midgameCore = false, scheduledOpening = false,
  preserveTeamDeliveries = false } = {}) {
  const gd = ps?.gd || m.gd;
  const ids = gd.bandIds();
  if (!ids.length) return { forced: null, pairs: [] };
  if (functional) return { forced: null, pairs: functionalBandWeights(m, ps, gd, ids,
    { immediate, decisive, openingFunds, publishedCombat, siracusaPressure, eliteOpening, protectedDraft, routeDraft, midgameCore,
      scheduledOpening, preserveTeamDeliveries }) };
  const lateFunds = (id) => /暂存/.test(String(gd.band(id)?.desc || ''));
  const burdensMates = (id) => /队友遭遇/.test(String(gd.band(id)?.desc || ''));
  const mates = ps && typeof m.alivePlayers === 'function' ? m.alivePlayers().filter((p) => p !== ps) : [];
  const reserved = new Set(mates.flatMap((p) => gd.bandBondIds(p.bandId)));
  const exclusive = publicReservations && ps ? reservedPublicCores(m, ps) : null;
  const inactive = (id) => gd.bandBondIds(id).some((b) => botBondUnavailable(m, b, ps));
  // §37.69: 杰西卡 for 谢拉格 (solo 终极), with the draw the weighted pick takes
  const pager = pagerPick(m, ps, ids, inactive);
  if (pager) return { forced: pager, pairs: [] };
  const medic = teamMedicBoost(m, ps, ids);
  const gone = departed(m, ps) ? departedWeight(m, ps, gd, ids, inactive) : null;
  const pairs = ids.map((id) => {
    if (gone) return [id, gone(id)];
    if (inactive(id)) return [id, 0];
    let w = Math.max(1, (gd.startLp(id) - 18) ** (m.difficulty === 'ABYSS' ? 3 : 2)) * (m.isSolo && lateFunds(id) ? 0.02 : 1)
      * (mates.length && burdensMates(id) ? MATE_BURDEN : 1) * bandStrength(m, id) * (id === TEAM_MEDIC ? medic : 1);
    if (rosterFit && planningPool(m, ps)?.entries.size) w *= bandRosterFit(m, ps, gd, id);
    if (exclusive && gd.bandBondIds(id).some(b => exclusive.has(b))) w *= 0.25;
    return [id, gd.bandBondIds(id).some((b) => reserved.has(b)) ? w * SOFT_BAND_RESERVE : w];
  });
  return { forced: null, pairs };
}

export function botPickBand(m, ps, options) {
  const gd = ps?.gd || m.gd;
  if (!gd.bandIds().length) return gd.defaultBandId;
  const { forced, pairs } = botBandWeights(m, ps, options);
  if (forced) { m.rngBots(); return forced; }
  let total = 0;
  for (const [, w] of pairs) total += w;
  let r = m.rngBots() * total;
  if (!(total > 0)) return gd.defaultBandId;
  let last = null;
  for (const [id, w] of pairs) {
    if (!(w > 0)) continue;
    last = id;
    r -= w;
    if (r < 0) {
      const claims = options?.respectExclusiveCores && ps ? reservedPublicCores(m, ps, publicBondUnavailable(m, ps)) : null;
      const available = other => {
        if (options?.replaceEmptyOpening && delayedOpeningRounds(gd.band(other)) >= 2) return false;
        if (!claims?.size) return true;
        const cores = gd.bandBondIds(other).filter(bond => gd.bond(bond)?.isCore);
        return cores.length !== 1 || !claims.has(cores[0]);
      };
      const draw = 1 + r / w;
      if (available(id)) {
        if (options?.teamEarlyDeliveryFallback && delayedOnlyDelivery(gd, gd.band(id))) {
          const known = m.alivePlayers().filter(ally => ally !== ps && ally.bandId);
          if (known.length && !known.some(ally => openingBandHelp(gd, gd.band(ally.bandId)))) {
            const earlier = pairs.filter(([other, weight]) => weight > 0 && available(other)
              && (options.teamEarlyDeliveryFallback !== 'general' || gd.band(other)?.bandType === 'GENERAL')
              && openingBandHelp(gd, gd.band(other)));
            return weightedBandAt(earlier, draw) ?? id;
          }
        }
        const buffs = options?.scheduledOpeningLocal && gd.band(id)?.skills?.flatMap(skill => skill.buffs || []);
        const timing = buffs && openingDelivery(buffs, gd, options.preserveTeamDeliveries);
        if (!timing || ![...timing.values()].some(value => value < 1)) return id;
        // [ASSUMED] Discount the sampled late-delivery strategy locally.
        // Retain other draws and reuse this draw's remaining interval.
        const adjusted = botBandWeights(m, ps, { ...options, scheduledOpening: true }).pairs;
        const accepted = Math.min(1, (adjusted.find(([other]) => other === id)?.[1] ?? w) / w);
        if (draw < accepted || accepted >= 1) return id;
        return weightedBandAt(adjusted.filter(([other, weight]) => weight > 0 && available(other)),
          (draw - accepted) / (1 - accepted)) ?? id;
      }
      // [ASSUMED] Reuse the draw within this interval for a suitable
      // alternative. Other sampled strategies keep their original result.
      const fallback = pairs.filter(([other, weight]) => weight > 0 && other !== id && available(other));
      return weightedBandAt(fallback, draw) ?? id;
    }
  }
  return last;
}

function weightedBandAt(pairs, percentile) {
  let remaining = percentile * pairs.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [id, weight] of pairs) {
    remaining -= weight;
    if (remaining < 0) return id;
  }
  return pairs.at(-1)?.[0];
}

// [ASSUMED] Reachable board thresholds and early members make a core-dependent strategy less exposed to bans.
function bandRosterFit(m, ps, gd, id) {
  const cores = gd.bandBondIds(id).map(bond => gd.bond(bond)).filter(bond => bond?.isCore);
  const maxLevel = Math.min(gd.maxShopLevel, BOT_MAX_LEVEL);
  let fit = 1;
  for (const bond of cores) {
    const cap = bond.countMode === 'BOARD_AND_DECK' ? Infinity : gd.deployCap;
    const tiers = (bond.thresholds || []).filter(threshold => threshold > 0 && threshold <= cap);
    if (!tiers.length) continue;
    const total = bondReach(m, ps, bond.bondId, null, maxLevel);
    const early = bondReach(m, ps, bond.bondId, null, Math.min(3, maxLevel));
    const reachable = tiers.filter(threshold => threshold <= total).length / tiers.length;
    const opening = Math.min(1, early / tiers[0]);
    fit = Math.min(fit, 0.25 + 0.55 * reachable + 0.2 * opening);
  }
  return fit;
}

const BAND_EFFECT_VALUE = Object.freeze({
  preparation_start_gain_chess_from_round: 3.5, prep_start_gain_chess_from_pool_in_round: 4,
  prep_start_random_equip_in_round: 3, give_coin_in_round: 4,
  skill_upgrade_char: 5, skill_gain_gold_cd_by_gold: 5, skill_copy_char_with_equip: 4,
  skill_gain_bond_char: 4, skill_refresh_shop_bond_char: 3.5, skill_remove_gain_bond_char: 2.5,
  gain_bond_char_per_round: 5, buy_bond_char_gain_coin: 4.5, round_buy_bond_char_price: 3.5,
  shop_up_bond_refresh_once: 3.5, gain_bond_cnt_shop_up_discount: 3.5, refresh_shop_count_gain_coin_bond_char_chess: 4,
  n_round_refresh_cnt_gain_coin: 3.5, buy_bond_char_cnt_gain_equip: 4,
  promote_char_extra_award: 4.5, promote_equip_extra_award: 4, prep_finish_char_bond_add_layer: 3.5,
  coin_carry_over: 4, skill_next_equip_buy_discount: 3.5, skill_refresh_shop_board_char: 4,
  skill_take_shop_char: 3.5, env_gbuff_new_with_verify: 3.5, auto_chess_change_map: 3.5,
  skill_trigger_garr_event: 4, skill_transform_char_up_tier: 4.5,
  gain_band_skill_from_pool_in_prep: 4, skill_gain_all_shop_char: 3.5,
});

function delayedOpeningRounds(band) {
  const early = (band?.skills || []).filter(skill => skill.type === 'PASSIVE')
    .flatMap(skill => skill.buffs || []).map(buff => ({ key: buff.key, ...paramsOf(buff) }));
  const zero = new Set(early.filter(buff => buff.key === 'give_coin_in_round' && buff.coin === 0
    && [1, 2].includes(buff.round)).map(buff => buff.round));
  return [...zero].filter(round => !early.some(buff => ['preparation_start_gain_chess_from_round',
    'prep_start_gain_chess_from_pool_in_round'].includes(buff.key) && buff.round <= round && (buff.count ?? 1) > 0)).length;
}

// [ASSUMED] Guaranteed early deliveries can contribute for several rounds.
// Use only the published cadence; do not predict which random card is given.
function openingDelivery(buffs, gd, preserveTeamDeliveries = false) {
  const deliveries = new Map();
  for (const buff of buffs) {
    const recurring = buff.key === 'gain_bond_char_per_round';
    if (!recurring && !['preparation_start_gain_chess_from_round', 'prep_start_gain_chess_from_pool_in_round',
      'prep_start_random_equip_in_round'].includes(buff.key)) continue;
    const params = paramsOf(buff);
    if (!Number.isInteger(params.round) || params.round < 1) continue;
    if (preserveTeamDeliveries && params.type === 'equip' && gd.item(params.chess)?.buffs?.some(row =>
      row.key === 'equip_tier_recr_gift' || row.key === 'use_equip_recruit_new_char_and_give_char_to_player_most_bond')) {
      // This deployment transfer can grow another seat as well as replacing
      // the source operator. It should keep its full team draft value.
      deliveries.set(buff.key, 1);
      continue;
    }
    const interval = recurring ? Math.max(1, Math.trunc(params.preround) || 1) : 7;
    const count = Math.max(0, params.count ?? 1);
    let value = deliveries.get(buff.key) ?? 0;
    for (let round = params.round; round < 7; round += interval) value += count * (7 - round) / 6;
    deliveries.set(buff.key, value);
  }
  return deliveries;
}

function delayedOnlyDelivery(gd, band) {
  if (band?.bandType !== 'GENERAL') return false;
  const buffs = band.skills?.flatMap(skill => skill.buffs || []) || [];
  const delivered = openingDelivery(buffs, gd, true);
  return buffs.length > 0 && buffs.every(buff => delivered.has(buff.key) && paramsOf(buff).round >= 5);
}

function openingBandHelp(gd, band) {
  return (band?.skills || []).some(skill => {
    const passive = skill.type === 'PASSIVE';
    const quick = skill.type === 'ACTIVE' && skill.cost <= 2;
    if (!passive && !quick) return false;
    if (skill.unlockType !== 'band_skill_load'
      && (skill.unlockType !== 'band_skill_load_by_round' || Number(skill.unlockParam?.[0]) > 4)) return false;
    const buffs = skill.buffs || [];
    const deliveries = openingDelivery(buffs, gd, true);
    return buffs.some(buff => {
      const params = paramsOf(buff);
      if (deliveries.has(buff.key)) return params.round <= 4 && (params.count ?? 1) > 0;
      if (buff.key === 'give_coin_in_round') return params.round <= 4 && params.coin > 0;
      return (EARLY_BAND_EFFECT_VALUE[buff.key] || BAND_EFFECT_VALUE[buff.key] || 0) >= 4
        && !(params.round > 4);
    });
  });
}

// [ASSUMED] A late pick can cover missing shared battlefield healing
// when its sampled general strategy has no timely combat contribution.
export function coverUnassignedTeamMedic(m, ps, chosen, keepLaterEffects = false, minimumPicked = 3) {
  if (!ps?._botPlayerView || !ps.isBot || ps.autoplay || m.isSolo || !m.draft
    || m.gd.config.version?.id !== 'act3autochess@V3_1') return chosen;
  const gd = ps.gd || m.gd;
  const selected = gd.band(chosen);
  if (selected?.bandType !== 'GENERAL' || openingBandHelp(gd, selected)
    || !gd.bandIds().includes(TEAM_MEDIC) || m.bandTaken(TEAM_MEDIC, ps.playerId)) return chosen;
  if (keepLaterEffects) {
    const buffs = selected.skills?.flatMap(skill => skill.buffs || []) || [];
    if (openingDelivery(buffs, gd, true).size || buffs.some(buff => (
      ['skill_add_pos_effect_enemy', 'skill_gain_all_shop_char', 'skill_copy_char_with_equip'].includes(buff.key)
    ))) return chosen;
  }
  const others = m.alivePlayers().filter(player => player !== ps);
  if (others.length !== 3) return chosen;
  const picked = others.filter(player => m.draft.picks[player.playerId]);
  if (picked.length < minimumPicked) return chosen;
  return picked.some(player => (gd.band(player.bandId)?.effectRef ?? player.bandId) === TEAM_MEDIC) ? chosen : TEAM_MEDIC;
}

export function siracusaPressureDraftFit(m, ps, { heavy = true } = {}) {
  const gd = ps.gd || m.gd;
  const core = 'siracusaShip', band = 'band_siracusa';
  // [ASSUMED] Split briefings by overlapping mechanics, then require
  // the public Siracusa roster to cover the projected wave families.
  const pressure = m.factions.filter(family => ['FLY', 'TIMES', 'INVISIBLE', 'REBORN', 'ELEMENT'].includes(family)).length >= 2;
  if (pressure !== heavy || !gd.bandAllowed(band) || m.bandTaken(band, ps.playerId)
    || !publicBotBondPlayable(m, ps, core) || reservedPublicCores(m, ps, publicBondUnavailable(m, ps)).has(core)) return false;
  const bond = gd.bond(core);
  const members = [...planningPool(m, ps).entries].filter(([id, count]) =>
    count.left > 0 && count.tier <= BOT_MAX_LEVEL && gd.chess(id)?.bonds?.includes(core));
  const early = members.filter(([, count]) => count.tier <= 3).map(([id]) => gd.chess(id));
  const antiAir = early.filter(rec => hitsFly(rec) && !isHealer(rec) && rec.attackKind !== 'none').length;
  return early.length >= thresholdsOf(bond)[0]
    && members.length >= Math.min(topThreshold(gd, core), ps.deployCap)
    && (!m.factions.includes('FLY') || antiAir >= 2);
}

// [ASSUMED] Draft for earlier effective deployments, promotions and combat bonds.
function functionalBandWeights(m, ps, gd, ids,
  { immediate, decisive, openingFunds, publishedCombat, siracusaPressure, eliteOpening, protectedDraft, routeDraft, midgameCore,
    scheduledOpening, preserveTeamDeliveries }) {
  const pool = planningPool(m, ps);
  const unavailable = publicBondUnavailable(m, ps);
  const claims = reservedPublicCores(m, ps, unavailable);
  const others = m.alivePlayers().filter(mate => mate !== ps && mate.bandId);
  const medicTaken = others.some(mate => (gd.band(mate.bandId)?.effectRef ?? mate.bandId) === TEAM_MEDIC);
  const openingValue = openingRecruitmentValue(m, ps, { briefing: true, highCoverage: protectedDraft, draftRoutes: routeDraft });
  const coreFit = new Map();
  const earlyFitByCore = new Map();
  const siracusaReady = siracusaPressure && siracusaPressureDraftFit(m, ps);
  for (const id of gd.bondIds) {
    const bond = gd.bond(id);
    if (!bond?.isCore || unavailable(id)) continue;
    const members = [...pool.entries].filter(([base, stock]) => stock.left > 0 && stock.tier <= BOT_MAX_LEVEL
      && gd.chess(base)?.bonds?.includes(id));
    const early = members.filter(([, stock]) => stock.tier <= 3).map(([base]) => gd.chess(base));
    const strength = early.map(openingValue).sort((a, b) => b - a);
    const first = thresholdsOf(bond)[0];
    const top = Math.min(topThreshold(gd, id), ps.deployCap);
    const reach = Math.min(1, members.length / Math.max(first, top));
    // [ASSUMED] Cards still locked at tier five contribute less to the
    // chance of completing the core before the first heavy normal waves.
    const reachableEarlier = midgameCore ? members.filter(([, stock]) => stock.tier <= 4).length : members.length;
    const midgameReach = Math.min(1, (reachableEarlier + 0.35 * (members.length - reachableEarlier)) / Math.max(first, top));
    const earlyFit = Math.min(1, early.length / first);
    const value = strength.slice(0, first).reduce((sum, score) => sum + score, 0) / first;
    earlyFitByCore.set(id, earlyFit * (0.7 + 0.3 * Math.min(1, value / 5)));
    const overlap = new Map();
    for (const rec of early) for (const minor of rec.bonds) {
      const b = gd.bond(minor);
      if (!b || b.isCore || unavailable(minor) || !Object.keys(b.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key))) continue;
      overlap.set(minor, (overlap.get(minor) || 0) + 1);
    }
    const crossed = [...overlap].filter(([minor, count]) => count >= thresholdsOf(gd.bond(minor))[0]).length;
    const reachScore = midgameCore ? reach + 2 * midgameReach : 3 * reach;
    coreFit.set(id, reachScore + 1.5 * earlyFit + 0.35 * value + 0.55 * Math.min(2, crossed)
      - (early.length < first ? 1.5 : 0));
  }
  return ids.map(id => {
    if (m.bandTaken(id, ps.playerId)) return [id, 0];
    const band = gd.band(id);
    const bonds = gd.bandBondIds(id);
    if (bonds.some(unavailable)) return [id, 0];
    const buffs = (band?.skills || []).flatMap(skill => skill.buffs || []);
    const effects = new Set(buffs.map(buff => buff.key));
    const benefits = [...effects].map(key => BAND_EFFECT_VALUE[key] || 0).sort((a, b) => b - a);
    const explicit = bonds.filter(b => coreFit.has(b));
    const fit = explicit.length ? Math.max(...explicit.map(b => coreFit.get(b) - (claims.has(b) ? 5 : 0))) : 0;
    const medical = (band?.effectRef ?? id) === TEAM_MEDIC && !medicTaken ? 1.5 : 0;
    const burden = effects.has('round_start_all_player_change_enemy_2') ? 4 : 0;
    let value = (benefits[0] || 0) + (benefits[1] || 0) * 0.25 + fit * 0.65 + medical - burden;
    if (immediate) {
      // [ASSUMED] A theoretical full core is worth a smaller bonus than a
      // benefit available while the first affordable units are being bought.
      const open = explicit.length ? Math.max(...explicit.map(b => claims.has(b) ? 0.2 : earlyFitByCore.get(b))) : 1;
      const delivery = scheduledOpening ? openingDelivery(buffs, gd, preserveTeamDeliveries) : null;
      const useful = buffs.reduce((best, buff) => {
        const strength = publishedCombat ? openingCombatEffect(buff, gd, openingValue)
          : EARLY_BAND_EFFECT_VALUE[buff.key] || BAND_EFFECT_VALUE[buff.key] || 0;
        const timing = delivery?.has(buff.key) ? Math.max(0.25, Math.min(1, delivery.get(buff.key))) : 1;
        return Math.max(best, strength * timing);
      }, 0);
      const first = band?.skills?.[0];
      const opensLate = first?.unlockType === 'band_skill_load_by_round' && Number(first.unlockParam?.[0]) > 3;
      const available = opensLate ? 0.7 : first?.cost >= 7 ? 0.75 : 1;
      value = useful * available * (0.45 + 0.55 * open) + Math.max(-2, fit) * 0.25 + medical * 2.5 - burden;
    }
    if (openingFunds) {
      // [ASSUMED] A published income override of zero delays early combat
      // power unless the same strategy supplies actual recruits by then.
      for (let lost = delayedOpeningRounds(band); lost > 0; lost--) value -= 3;
    }
    if (id === 'band_siracusa' && siracusaReady) value += 3;
    if (eliteOpening) {
      // [ASSUMED] Promoting units or multiplying their rewards is more
      // reliable in the first heavy waves than a copy requiring equipment.
      if (effects.has('skill_upgrade_char') || effects.has('promote_char_extra_award')) value += 1.25;
      else if (effects.has('skill_copy_char_with_equip')) value += 0.65;
    }
    return [id, Math.exp(value / (decisive ? 1.35 : 2.2))];
  });
}

const EARLY_BAND_EFFECT_VALUE = Object.freeze({
  env_gbuff_new_with_verify: 5.5, auto_chess_change_map: 4.5,
  prep_finish_char_bond_add_layer: 5, prep_start_gain_chess_from_pool_in_round: 5,
  give_coin_in_round: 5, skill_upgrade_char: 6, skill_gain_gold_cd_by_gold: 6,
  promote_char_extra_award: 6, gain_bond_char_per_round: 5.5, gain_band_skill_from_pool_in_prep: 4.5,
});

// [ASSUMED] Published effects sharing a key can change the fight in very
// different ways. Value delivery timing and achievable damage over the key alone.
function openingCombatEffect(buff, gd, openingValue) {
  const { key, bb = {}, bbStr = {} } = buff;
  const base = EARLY_BAND_EFFECT_VALUE[key] || BAND_EFFECT_VALUE[key] || 0;
  if (key === 'preparation_start_gain_chess_from_round') {
    const round = Math.max(1, Number(bb.round) || 1);
    const recruit = bbStr.type === 'char' ? gd.chess(bbStr.chess) : null;
    return base - Math.min(2, Math.max(0, round - 3) / 3)
      + (recruit && round <= 2 ? 0.5 + Math.min(1, openingValue(recruit) / 7) : 0);
  }
  if (key !== 'env_gbuff_new_with_verify') return base;
  const damage = Math.max(0, Number(bb.atk ?? bb.atk_1 ?? bb.atk_per_cnt) || 0)
    + Math.max(0, Number(bb.attack_speed) || 0) / 100;
  if (damage > 0) {
    const reliable = bb.filter_autochess_golden || bb.max_stack_cnt ? 0.75 : 1;
    return 4 + Math.min(2, damage * 6 * reliable);
  }
  if (Number(bb.respawn_time) < 0) return 3.5 + Math.min(1, -Number(bb.respawn_time));
  return BAND_EFFECT_VALUE[key];
}

function publicBondUnavailable(m, ps) {
  return id => !publicBotBondPlayable(m, ps, id);
}

/**
 * 机变 card pick among the untaken indexes (a draft is one family: generateDraft). Bounties (extra enemies in the own
 * next battles) score their expected payout minus the expected LP lost (bountyScore: the enemy against the own board —
 * an expected-value comparison, so a card the board is unlikely to beat is taken only when no better one is offered or
 * its pay outweighs the expected leaks); items by tier and use (an item the bot cannot use is worth little); tactic
 * cards by what they act on (tacticScore: a 盟誓 / 驰援 card on the own bonds, 升华 …). Across families items and team
 * buffs come before bounties.
 */
export function botPickCard(m, ps, cards, available, { survivalBounty = false, combatBounty = false, teamTactics = false } = {}) {
  let best = available[0];
  let bestScore = -Infinity;
  for (const i of available) {
    const c = cards[i];
    if (!c) continue;
    let s = 0;
    if (c.kind === 'item') s = 8 + (c.tier || 1) * 4 + (canUseItem(m, ps, { id: c.id }) ? 0 : -8);
    else if (c.kind === 'bounty') {
      s = m.isSolo ? bountyScore(m, ps, c)
        : survivalBounty || combatBounty ? survivalBountyScore(m, ps, c, combatBounty) : -bountyHp(m, c) / 1000;
    }
    else if (c.kind === 'tactic') s = tacticScore(m, ps, c, teamTactics);
    s += m.rngBots() * 0.5;
    if (s > bestScore) { bestScore = s; best = i; }
  }
  return best;
}

/**
 * Chance that the own board as it stands (the 机变 draft comes before the prep) kills one enemy of a bounty card: the
 * planner's exposure model (Layout) for that single enemy — its HP × the round's multiplier against Σ over the tiles of
 * its route (the busiest route of its kind: flyers the flying routes, else the ground ones) of the time it spends there
 * × the DPS of every deployed unit covering the tile against its DEF / RES (dpsVs; flyers anti-air only), plus the
 * first blocker's hold on the ground. 0.5 without data.
 */
export function bountyKillChance(m, ps, card) {
  const gd = ps?.gd || m.gd;
  const e = card && gd.enemy(card.enemyKey);
  if (!e || !e.stats) return 0.5;
  const model = fieldModel(m, ps);
  const sc = gd.enemyScale(m.round);
  const hp = Math.max(1, (e.stats.maxHp || 1000) * sc.hpMul);
  const def = e.stats.def || 0;
  const res = e.stats.res || 0;
  const fly = isFlyKey(gd, card.enemyKey) || HOVER.has(card.enemyKey);
  const same = model.routes.filter((r) => !!r.fly === fly);
  const pool = same.length ? same : model.routes;
  if (!pool.length) return 0.5;
  const route = pool.reduce((a, b) => (b.n > a.n ? b : a));
  const speed = Math.max(0.05, (e.stats.moveSpeed || 1) * sc.speedMul);
  const tileTime = Math.max(0.4, Math.min(6, 1 / (speed * 0.5)));
  const units = [];
  for (const [k, p] of ps.board) {
    const rec = p.kind === 'token' ? gd.token(p.id) : rangeRec(ps, gd.chess(p.id));
    if (!rec) continue;
    const [r, c] = parseKey(k);
    const u = unitOf(rec, k, r, c, pieceDir(p), model);
    u.vs = dpsVs(rec, def, res) * u.atkMul;
    units.push(u);
  }
  let exp = 0;
  let held = false;
  for (const k of route.tiles) {
    let t = tileTime;
    if (!fly && !held && units.some((u) => u.block > 0 && u.key === k)) { t += LAYOUT_PARAMS.hold; held = true; }
    let dps = 0;
    for (const u of units) if (u.cover.has(k) && (fly ? u.air : u.ground)) dps += u.vs;
    exp += t * dps;
  }
  return 1 - Math.exp(-exp / (BOUNTY_KILL * hp));
}

/** Exposure (× HP) a bounty enemy needs for a 63 % kill chance (conservative: it fights beside the wave). */
const BOUNTY_KILL = 2;

/**
 * §37.40 [ASSUMED]: the HP a bounty card adds to the own battles (its enemy's max HP × count) — a co-op seat takes the card
 * with the least: the draft is bounty-only at R3 / R9, the enemies fight at the co-op HP scale (×3.6–6.7 from R7), and a
 * leak costs the seat its perfect battle (联防) besides the LP.
 */
function bountyHp(m, c) {
  return (Number(m.gd.enemy(c.enemyKey)?.stats?.maxHp) || 0) * (Number(c.count) || 1);
}

/**
 * Expected value of a bounty card: per battle it lasts, P(kill) × coin (kill payout) or P(kill)^n × coin (perfect
 * payout) minus the expected leaks × the value of an LP (2 + 20 / LP: dearer when low).
 */
function bountyScore(m, ps, card) {
  const p = bountyKillChance(m, ps, card);
  const n = Math.max(1, card.count || 1);
  const battles = Math.max(1, Math.min(3, card.rounds || 1));
  const lpCost = 2 + 20 / Math.max(1, ps.lp);
  const coin = Math.max(0, card.coin || 0);
  const gain = card.payout === 'perfect' ? p ** n * coin : p * n * coin;
  return battles * (gain - (1 - p) * n * lpCost);
}

// [ASSUMED] The early payout can buy bodies and promotions. At any stage a
// bounty that threatens a clean own field also reduces the chance to help teammates.
function survivalBountyScore(m, ps, card, combatBounty = false) {
  const chance = bountyKillChance(m, ps, card);
  const count = Math.max(1, card.count || 1);
  const bouts = Math.max(1, Math.min(card.rounds || 1, m.gd.bossRound - m.round, 3));
  const clean = chance ** count;
  const payouts = Math.max(0, card.coin || 0) * (card.payout === 'perfect' ? clean : count * chance);
  const early = m.round < 5;
  const expectedLeaks = count * (1 - chance);
  const leakCost = (early ? 2 : 4) + (combatBounty ? 0 : 20 / Math.max(1, ps.lp));
  const loss = expectedLeaks * leakCost + (1 - clean) * 3;
  return -(early ? 0.5 : 0.8) * bountyHp(m, card) / 1000 + bouts * ((early ? 3 : 1.5) * payouts - loss);
}

/** 机变 tactic card value by its effect (data/effects.json buffs), team cards a little more (teammates get it too). */
function tacticScore(m, ps, card, teamTactics = false) {
  const eff = m.gd.effect(card.id);
  const buffs = eff && Array.isArray(eff.buffs) ? eff.buffs.filter(Boolean) : [];
  const owned = ownedBonds(m, ps);
  const plan = bondPlan(m, ps, owned);
  const rel = (b) => (b === plan.focus ? 1 : b === plan.second ? 0.7 : (ps.bonds[b] && ps.bonds[b].active) ? 0.5 : owned.counts.get(b) ? 0.25 : 0.05);
  let s = 8;
  for (const b of buffs) {
    const bb = b.bb || {};
    const bs = b.bbStr || {};
    const count = Number.isFinite(bb.count) ? bb.count : 1;
    switch (b.key) {
      case 'global_special_choice_bond_addlayer': {
        const targets = bondList(bs.bond_list);
        let r = 0;
        for (const id of targets) r = Math.max(r, rel(id));
        s = 4 + r * count * 1.2;
        if (teamTactics && card.team) {
          // [ASSUMED] The publicly displayed active combat bonds of other
          // seats can benefit from the same team-wide layers this round.
          const combat = targets.filter(id => {
            const bond = m.gd.bond(id);
            return bond && (bond.isCore || Object.keys(bond.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key)));
          });
          for (const mate of m.alivePlayers()) {
            if (mate === ps) continue;
            const bonds = mate.bondsView();
            s += 0.55 * count * combat.filter(id => bonds[id]?.active).length;
          }
        }
        break;
      }
      case 'single_special_choice_gain_bond_chess': s = 5 + rel(bs.bond) * 10; break;
      case 'single_special_choice_gloden_char_chess': s = 16; break;
      case 'single_special_choice_gloden_equip_chess': s = 9; break;
      case 'global_special_choice_gain_equip': s = 10; break;
      case 'global_special_choice_refresh_free': s = 7 + count * 0.5; break;
      case 'global_special_choice_gain_coin': s = 4 + count; break;
      // 锐利 needs an empty hand at the prep end — the bot keeps a bench
      case 'global_special_choice_prep_finish_bench_at_most': s = 3; break;
      default: break;
    }
  }
  return s + (card.team ? 3 : 0);
}

// ---------------------------------------------------------------------------------------------------
// evaluation helpers

// a player's record of a chess id (its data view: a human's slotted 自选 slots are its operators, 0.2.0 player/diy.js)
const chessRec = (m, id, ps = null) => (ps?.gd || m.gd).chess(id);
const isHealer = (c) => !!c && (c.dmgType === 'heal' || c.attackKind === 'heal');
// the record's own position: a 钩索师 / 推击手 is a MELEE blocker like any other (a 高台 does not block)
const isBlocker = (c) => !!c && basePositionClass(c) === 'melee' && (c.stats?.blockCnt ?? 1) > 0 && c.attackKind !== 'none';
/** 近地悬浮 enemies walk a ground route but are air units (no block, anti-air only — DESIGN §19). */
const HOVER = new Set(HOVER_KEYS);
const hitsFly = (c) => !!c && !!c.canHitFly && !isHealer(c) && c.attackKind !== 'none';

/** Distinct owned members per bond (board + hand + temp), and per-bond member sets. */
function ownedBonds(m, ps, exclude = null) {
  const counts = new Map();
  const seen = new Set();
  const grants = ps._botEffectiveOwnedBonds ? new Map() : null;
  const gd = ps.gd || m.gd;
  for (const p of ps.allChess()) {
    if (exclude && p.uid === exclude) continue;
    const base = m.gd.baseIdOf(p.id);
    if (!grants && seen.has(base)) continue;
    seen.add(base);
    const bonds = grants ? pieceBonds(gd, p, m.rules) : gd.chess(p.id)?.bonds || [];
    if (grants && !grants.has(base)) grants.set(base, new Set());
    const counted = grants?.get(base);
    for (const id of bonds) {
      if (counted?.has(id)) continue;
      counted?.add(id);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  return { counts, bases: seen, ps };
}

/**
 * Per bond, from one pass over the shared pool: `reach` = distinct unowned members of tier ≤ shop level + 1 with copies
 * left (what the shop can still bring soon — a teammate draining a bond, or a bond of high-tier members only, makes it
 * a poor target), `supply` = the copies left of all its members.
 */
function bondPoolStats(m, ps, owned) {
  const reach = new Map();
  const supply = new Map();
  const maxTier = Math.min(6, ps.shop.level + 1);
  for (const [id, e] of planningPool(m, ps).entries) {
    if (!(e.left > 0)) continue;
    const c = m.gd.chess(id);
    if (!c || !Array.isArray(c.bonds)) continue;
    const reachable = c.tier <= maxTier && !owned.bases.has(m.gd.baseIdOf(id));
    for (const b of c.bonds) {
      supply.set(b, (supply.get(b) || 0) + e.left);
      if (reachable) reach.set(b, (reach.get(b) || 0) + 1);
    }
  }
  return { reach, supply };
}

/**
 * A teammate's main core bond as every player sees it (its public bond strip, ps.bonds): the core bond with the most
 * counted members, ≥ 2 (ties: data order); null when it builds none yet. Humans and bots alike.
 */
function mainCoreBond(m, p) {
  let top = null;
  let topN = 1;
  for (const id of m.gd.bondIds) {
    const b = p.bonds && p.bonds[id];
    const n = b ? b.count || 0 : 0;
    if (n > topN && m.gd.bond(id)?.isCore) { topN = n; top = id; }
  }
  return top;
}

/**
 * #121: the bonds the living teammates need, as every player sees them — each one's opening strategy bonds and its main
 * core bond (mainCoreBond, its public bond strip) — minus the bonds the own opening strategy needs and the bonds the
 * mode switches off. Humans and bots alike; an eliminated teammate needs nothing; empty alone.
 */
function teammateBonds(m, ps) {
  const out = new Set();
  if (!ps || typeof m.alivePlayers !== 'function') return out;
  const gd = ps.gd || m.gd;
  const own = new Set(gd.bandBondIds(ps.bandId));
  for (const p of m.alivePlayers()) {
    if (p === ps) continue;
    const declared = gd.bandBondIds(p.bandId);
    // [ASSUMED] A dedicated opening's temporary board does not claim a second core.
    const dedicated = ps._botDeclaredTeamCore && gd.band(p.bandId)?.bandType === 'BONDRELEVANT'
      && declared.some(id => gd.bond(id)?.isCore && !botBondUnavailable(m, id, ps));
    for (const id of [...declared, dedicated ? null : mainCoreBond(m, p)]) {
      if (id && !own.has(id) && !botBondUnavailable(m, id, ps)) out.add(id);
    }
  }
  return out;
}

// The opening strategy and the effect it declares are public. A strategy bound
// to one live core has priority over a teammate's uncommitted projected roster.
function reservedPublicCores(m, ps, unavailable = id => botBondUnavailable(m, id, ps)) {
  const gd = ps.gd || m.gd;
  const cores = new Set();
  for (const teammate of m.alivePlayers()) {
    if (teammate === ps) continue;
    const required = gd.bandBondIds(teammate.bandId).filter(id => gd.bond(id)?.isCore && !unavailable(id));
    if (required.length === 1) cores.add(required[0]);
  }
  return cores;
}

/**
 * §37.35 [ASSUMED] 职业队: the core bond the own opening strategy supplies (gd.bandBondIds — 杜遥夜 炎, 佩佩 / 娜仁图亚 萨尔贡,
 * 哈洛德 维多利亚, 休露丝 谢拉格, 潘格尼尼 拉特兰, 克莱门莎 阿戈尔, 玛恩纳 卡西米尔, 贾维 叙拉古), null for any other strategy or
 * when the mode switches the bond off. Owner 2026-10-28: without a strategy that reliably supplies its bond's operators
 * the draws decide whether layers can be stacked.
 */
function bandMain(m, ps) {
  const gd = ps.gd || m.gd;
  return gd.bandBondIds(ps.bandId).find((id) => gd.bond(id)?.isCore && !botBondUnavailable(m, id, ps))
    // §37.69: 谢拉格 for the solo 杰西卡 seat, built from 0 members like a 职业队 bond
    ?? (pagerSeat(m, ps) ? PAGER_BOND : null);
}

// [ASSUMED] Only a dedicated opening fixes a core for the whole run.
function dedicatedCore(m, ps) {
  const gd = ps.gd || m.gd;
  return ps._botDedicatedCore && gd.band(ps.bandId)?.bandType === 'BONDRELEVANT' ? bandMain(m, ps) : null;
}

/**
 * §37.69: the 杰西卡 seat's hunt state — { bond, k, top, owned } while it owns fewer distinct 谢拉格 members than the top
 * threshold, else null.
 */
function pagerPlan(m, ps, owned = null) {
  if (!pagerSeat(m, ps)) return null;
  const top = topThreshold(ps.gd || m.gd, PAGER_BOND);
  const o = owned || ownedBonds(m, ps);
  const k = o.counts.get(PAGER_BOND) || 0;
  return k < top ? { bond: PAGER_BOND, k, top, owned: o } : null;
}

/** §37.69: the 杰西卡 seat never sells (or drops) its last copy of a 谢拉格 member. */
function pagerKeeps(m, ps, p) {
  if (!p || p.kind !== 'chess' || !pagerSeat(m, ps) || !(chessRec(m, p.id, ps)?.bonds || []).includes(PAGER_BOND)) return false;
  const gd = ps.gd || m.gd;
  const base = gd.baseIdOf(p.id);
  return !ps.allChess().some((q) => q.uid !== p.uid && gd.baseIdOf(q.id) === base);
}

/**
 * The bonds the bot builds around (cached per round, owned set and public teammate claims): `focus` = the core bond with the best
 * owned members × 10 + reachable members (bondPoolStats, ≤ 4) + layers already banked (≤ 6) + commitment (16 with
 * ≥ 3 members, else 6). [ASSUMED] Subtract 30 for a living teammate's public main or opening strategy bond, except
 * bonds required by the own opening strategy (teammateBonds). Claims end on elimination and invalidate the cache
 * when they change within a prep. `second` = the other live
 * bond (core or add-on) with the most owned members whose next threshold is within reach (≥ 1 owned member).
 * `ps._botFocusId` keeps the focus across rounds. §35.62: an accepted advisor plan's primary core bond (its highest
 * priority) is the focus, owned members or not: the plan's direction leads legacy's procurement instead of competing with
 * it at +6..+30 per member. §37.35: without a plan, a 职业队 strategy's core bond (bandMain) is the focus the same way.
 */
/**
 * §37.41 [ASSUMED]: in solo, a prior on the focus core bond from the bots' own 终极 solo results by final focus (17155c3c,
 * seeds 1–80: 萨尔贡 65.8 %, 谢拉格 60.1, 拉特兰 47.4, 维多利亚 47.0, 卡西米尔 41.4, 阿戈尔 35.9, 叙拉古 34.9, 炎 26.6 of the
 * leader pool), (share − 45) / 3 points where a member counts 10. Judged on seeds 81–320; in co-op it did not help (the
 * teammates' claims already spread the bonds).
 */
const FOCUS_PRIOR = { sargonShip: 7, kjeragShip: 5, lateranoShip: 0.8, victoriaShip: 0.6, kazimierzShip: -1.2, egirShip: -3, siracusaShip: -3.4, yanShip: -6 };

export function bondPlan(m, ps, owned = ownedBonds(m, ps)) {
  const mates = teammateBonds(m, ps);
  // [ASSUMED] Reconsider the focus when a teammate's public main changes, including within the same prep.
  const reservations = [...mates].sort().join();
  const lockedCore = dedicatedCore(m, ps);
  const main = lockedCore ?? planMain(m, ps) ?? bandMain(m, ps);
  const key = `${m.round}|${ps.shop.level}|${[...owned.counts.entries()].map(([k, v]) => k + v).join()}|${reservations}|${main}|${lockedCore}`;
  if (ps._botFocus && ps._botFocus.key === key) return ps._botFocus;
  let focus = focusBond(m, ps, owned, mates, bondPoolStats(m, ps, owned));
  if (main) focus = main;
  const second = secondBond(m, ps, owned, focus, !!lockedCore);
  if (focus) ps._botFocusId = focus;
  ps._botFocus = { key, focus, second, lockedCore };
  return ps._botFocus;
}

/** bondPlan's best owned core bond; `pool` null leaves out the shared-pool terms (reach, supply: botIntent). */
function focusBond(m, ps, owned, mates, pool) {
  const prev = ps._botFocusId ?? null;
  let focus = null;
  let bestS = 0;
  for (const id of m.gd.bondIds) {
    const b = m.gd.bond(id);
    if (!b || !b.isCore || botBondUnavailable(m, id, ps)) continue;
    const k = owned.counts.get(id) || 0;
    if (!k) continue;
    const s = k * 10 + (pool ? Math.min(4, pool.reach.get(id) || 0) : 0) + Math.min(6, (ps.layers[id] || 0) / 10)
      // [ASSUMED] A public teammate claim outweighs commitment plus one member, but not an established large core.
      + (id === prev ? (k >= 3 ? CORE_LOCK : 6) : 0) - (mates.has(id) ? 30 : 0) + (pool ? Math.min(0.9, (pool.supply.get(id) || 0) / 100) : 0)
      + (m.isSolo ? FOCUS_PRIOR[id] || 0 : 0);
    if (s > bestS) { bestS = s; focus = id; }
  }
  return focus;
}

/** bondPlan's second bond: the other live bond with the most owned members, its next threshold near. */
function secondBond(m, ps, owned, focus, minorOnly = false) {
  let second = null;
  let bestK = 0;
  for (const id of m.gd.bondIds) {
    if (id === focus || botBondUnavailable(m, id, ps)) continue;
    const b = m.gd.bond(id);
    if (!b || (minorOnly && b.isCore) || b.thresholdTemplate === 'count_threshold_downward'
      || !Array.isArray(b.thresholds) || !b.thresholds.length) continue;
    const k = owned.counts.get(id) || 0;
    if (!k) continue;
    const next = b.thresholds.find((t) => t > k);
    const s = k * 10 + (next != null && next - k <= 1 ? 5 : 0) + (b.isCore ? 0 : 2);
    if (s > bestK) { bestK = s; second = id; }
  }
  return second;
}

/**
 * §37.71 [ASSUMED]: the built-in bot's own defaults for an external AI seat's digest (aiDigest `bot`), from seat-visible
 * state, with no draw and no cache written. A band turn: the draft shares (botBandWeights, the six largest, rounded) and
 * the band a rule takes (§37.69 杰西卡; a share ≥ 0.95, the co-op Touch boost of §37.63 / §37.65, counts as one). A prep:
 * the focus and second bonds as bondPlan scores them without an advisor plan and without its shared-pool terms (reach
 * and supply: stock a player does not see), the level the bot aims for this round and the 杰西卡 route. An empty plan plays
 * exactly these (the executor's own choices).
 */
export function botIntent(m, ps, kind) {
  if (kind === 'band') {
    const { forced, pairs } = botBandWeights(m, ps);
    const total = pairs.reduce((s, [, w]) => s + w, 0);
    const bands = total > 0 ? pairs.filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6)
      .map(([id, w]) => ({ id, share: Math.round((1000 * w) / total) / 1000 })) : [];
    return { bands, forced: forced ?? (bands[0]?.share >= 0.95 ? bands[0].id : null) };
  }
  const gd = ps.gd || m.gd;
  const owned = ownedBonds(m, ps);
  const pager = pagerSeatPeek(m, ps);
  const main = gd.bandBondIds(ps.bandId).find((id) => gd.bond(id)?.isCore && !botBondUnavailable(m, id, ps)) ?? (pager ? PAGER_BOND : null);
  const focus = main ?? focusBond(m, ps, owned, teammateBonds(m, ps), null);
  return { focus, second: secondBond(m, ps, owned, focus), levelTarget: Math.min(LEVEL_TARGET[Math.min(LEVEL_TARGET.length - 1, m.round)], BOT_MAX_LEVEL),
    route: pager ? 'pager' : null };
}

/**
 * §37.75 [ASSUMED]: a bot's own seat (not a human's under 托管) starts each prep naming its own focus as its plan's main,
 * priority 5 (aiPlan advisorPlan): the botIntent focus, fixed for the round, its members weighted +30 to buy and +7.5 in
 * the lineup (planUnitWeight) and kept while removing one would lower the bond's active tier (planProtected). 终极 1–480:
 * co-op wins 254 → 299 (+9.4 ± 2.5 pts, p = 0.0003), solo 149 → 183 (+7.1 ± 2.4, p = 0.005). Naming the second bond as
 * well (priority 3) was no better: co-op 1–240 main alone +13.3 ± 3.6, with it +7.9 ± 3.9 (share +9.1 and +9.0).
 */
function selfPlan(m, ps, planFor) {
  ps._botSelf = null;
  if (!ps.isBot || ps.autoplay) return;
  const plan = planFor?.(m, ps);
  if (plan) {
    ps._botSelf = { round: m.round, plan };
    return;
  }
  const focus = botIntent(m, ps, 'prep').focus;
  if (focus) ps._botSelf = { round: m.round, plan: Object.freeze({ bonds: Object.freeze([Object.freeze({ id: focus, priority: 5 })]) }) };
}

// [ASSUMED] Use the announced leader and current pool to plan two attainable core routes without rolling future waves.
export function bossCampaignPlan(m, ps) {
  const gd = ps.gd || m.gd;
  const boss = gd.boss(m.bossId);
  const leader = boss && gd.enemy(boss.enemyKey);
  const pool = planningPool(m, ps);
  if (!leader?.stats || !pool?.entries.size) return null;
  const uptime = ps._botBossForecast ??= campaignBossUptime(m, ps, gd, boss);
  const owned = ownedBonds(m, ps);
  const maxLevel = Math.min(BOT_MAX_LEVEL, gd.maxShopLevel);
  const claims = teammateBonds(m, ps);
  if (!ps._botPlayerView) for (const p of m.alivePlayers()) if (p !== ps && p._botBossRoute?.primary) claims.add(p._botBossRoute.primary);
  const air = isFlyKey(gd, boss.enemyKey) || HOVER.has(boss.enemyKey);
  const routes = [];
  for (const id of gd.bondIds) {
    const bond = gd.bond(id);
    if (!bond?.isCore || botBondUnavailable(m, id, ps)) continue;
    const tiers = (bond.thresholds || []).filter(n => n > 0 && (bond.countMode === 'BOARD_AND_DECK' || n <= ps.deployCap));
    if (!tiers.length) continue;
    const members = [];
    for (const [base, stock] of pool.entries) {
      if (!(stock.left > 0) && !owned.bases.has(base)) continue;
      if (stock.tier > maxLevel && !owned.bases.has(base)) continue;
      const rec = chessRec(m, base, ps);
      if (!rec?.bonds?.includes(id)) continue;
      const attack = air && !hitsFly(rec) ? 0 : dpsVs(rec, leader.stats.def || 0, leader.stats.res || 0) * uptime(rec) / crowdOf(rec);
      members.push({ base, tier: stock.tier, attack, engine: engineFor(m, rec, id) });
    }
    const count = owned.counts.get(id) || 0;
    const first = tiers[0];
    const reachable = bondReach(m, ps, id, owned, maxLevel);
    const target = tiers.filter(n => n <= reachable).at(-1);
    if (!target) continue;
    const carries = members.filter(p => p.attack > 0).sort((a, b) => b.attack - a.attack).slice(0, 3);
    const damage = carries.reduce((n, p) => n + p.attack, 0) / 3;
    const early = members.filter(p => p.tier <= 3).length;
    const engines = members.filter(p => p.engine && p.tier <= 4).length;
    const score = target + Math.min(5, early) * 1.5 + Math.min(3, engines) * 3 + damage / 100
      + (bandMain(m, ps) === id ? 9 : 0) - (claims.has(id) ? 14 : 0) + 2 * count;
    routes.push({ id, first, count, target, carries, score });
  }
  routes.sort((a, b) => b.score - a.score);
  if (!routes.length) return null;
  const state = ps._botBossRoute ??= { original: routes[0].id, primary: routes[0].id, backup: routes[1]?.id, layers: 0, pauses: 0 };
  let primary = routes.find(r => r.id === state.primary);
  // [ASSUMED] Recheck the opening plan once early enough to spend on a better supported route.
  if (m.round === 3 && primary && primary.count < primary.first) {
    const offers = ps.shop.slots.filter(s => s && !s.sold && s.kind === 'chess'
      && ps.priceOf(s) <= ps.funds && !owned.bases.has(gd.baseIdOf(s.id)));
    const progress = route => route.count + Number(offers.some(s => gd.chess(s.id)?.bonds?.includes(route.id)));
    const current = progress(primary);
    const candidate = routes.filter(r => r.count >= primary.count && progress(r) >= Math.max(2, current + 1))
      .sort((a, b) => progress(b) - progress(a) || b.score - a.score)[0];
    if (candidate) {
      state.backup = primary.id;
      state.primary = candidate.id;
      state.openingAdjust = m.round;
      primary = candidate;
    }
  }
  const ready = r => r.id !== state.primary && r.count >= r.first && r.count >= (primary?.count || 0) + 2;
  const alternative = routes.find(r => r.id === state.backup && ready(r)) || routes.find(ready);
  // Change once on visible progress. If a target can no longer be reached, use the best available route regardless.
  if (!primary || (!state.switchedAt && alternative && m.round >= 4 && primary.count < primary.first)) {
    primary = alternative || routes[0];
    state.primary = primary.id;
    state.backup = routes.find(r => r.id !== primary.id)?.id;
    state.switchedAt = m.round;
  }
  state.target = primary.target;
  state.count = primary.count;
  state.layers = ps.layers[primary.id] || 0;
  const cap = gd.lpCapPerRound;
  const last = m.lastResults?.get(ps.playerId);
  const leaks = last?.leaked?.filter(l => l && l.counted !== false).length ?? 0;
  const pressure = m.round >= 5 && ps.lp <= 2 * cap && leaks >= Math.ceil(cap / 2);
  state.stackRound = m.wave && m.round > 1 && last && leaks === 0 && ps.lp > 2 * cap ? m.round : null;
  const carry = primary.carries.find(p => p.tier <= ps.shop.level && !owned.bases.has(p.base));
  state.hint = m.wave && !pressure ? { round: m.round, bond: primary.id, base: carry?.base } : null;
  if (pressure) {
    state.pauses++;
    return null;
  }
  // Keep the ordinary focus until the projected route has enough distinct members and its alternatives have not pulled ahead.
  const progress = routes.reduce((n, r) => Math.max(n, r.count), 0);
  if (m.round < 4 || primary.count < primary.first || primary.count + 1 < progress) return null;
  state.commitRound ??= m.round;
  return { bonds: [{ id: primary.id, priority: 3 }] };
}

// [ASSUMED] Pick a natural core and its complementary units together. Keep the short-term
// wave and the ordinary purchase rules when fighting for survival.
const BOND_OFFENSE_KEYS = /^(?:base_)?(?:atk|attack_speed)(?:_|$)|^power_.*penetrate/;

// [ASSUMED] Staff the opening for the announced enemy families and actual board geometry.
// Family pools are public data. The individual picks of future waves are never read.
function openingRecruitmentValue(m, ps, { briefing = false, highCoverage = false, draftRoutes = false } = {}) {
  const gd = ps.gd || m.gd;
  const families = m.factions.map(id => (gd.factions.types?.[id]?.entries || []).map(key => ({ key, e: gd.enemy(key) })).filter(x => x.e?.stats));
  const tiles = briefing ? m.deployMapFor(ps, 'normal') : ps.deployMap();
  const paths = m.stage?.groundPathsWithDevices ?? m.stage?.groundPaths ?? {};
  const contact = briefing
    ? new Set(Object.values(paths).filter(Array.isArray)
      .flatMap(path => path.filter(([r, c]) => inRect(r, c)).slice(0, -1).map(([r, c]) => tileKey(r, c))))
    : new Set(fieldModel(m, ps).routes.flatMap(route => route.tiles));
  const entrances = new Map();
  if (draftRoutes) {
    for (const path of Object.values(paths).filter(Array.isArray)) {
      const steps = path.filter(([r, c]) => inRect(r, c));
      if (steps.length < 2) continue;
      const key = tileKey(...steps[0]);
      const tiles = entrances.get(key) || new Set();
      for (const [r, c] of steps.slice(0, -1)) tiles.add(tileKey(r, c));
      entrances.set(key, tiles);
    }
  }
  const lanes = [...entrances.values()];
  return rec => {
    if (isHealer(rec)) return 3;
    const stat = rec.stats || {};
    const cohorts = families.filter(group => group.length).map(group => group.reduce((sum, { key, e }) => {
      if (isFlyKey(gd, key) && !hitsFly(rec)) return sum;
      return sum + dpsVs(rec, e.stats.def || 0, e.stats.res || 0) / group.length;
    }, 0));
    const dps = cohorts.length ? cohorts.reduce((sum, n) => sum + n, 0) / cohorts.length : dpsVs(rec, 0, 0);
    let exposure = 0;
    let platformExposure = 0;
    let offRoadExposure = 0;
    for (const [r, c] of legalTiles(tiles, placeClass(ps, rec))) {
      const key = highCoverage ? tileKey(r, c) : null;
      for (const dir of PLAN_DIRS) {
        const range = rangeTiles(rec, r, c, dir);
        const hits = range.filter(tile => contact.has(tile)).length;
        // [ASSUMED] Compare both the depth of covered route and how many
        // disclosed entrances the same safe position can reach.
        const covered = lanes.length
          ? 3 * (0.65 * Math.min(1, hits / 5)
            + 0.35 * lanes.filter(lane => range.some(tile => lane.has(tile))).length / lanes.length)
          : hits;
        exposure = Math.max(exposure, covered);
        if (!highCoverage) continue;
        if (tiles.get(key) === 'ranged') platformExposure = Math.max(platformExposure, covered);
        else if (!contact.has(key)) offRoadExposure = Math.max(offRoadExposure, covered);
      }
    }
    // [ASSUMED] For ranged reinforcements use actual platform coverage and
    // safe off-path firing positions as the public map permits.
    if (highCoverage && basePositionClass(rec) === 'ranged') {
      exposure = platformExposure || offRoadExposure || exposure * 0.4;
    }
    return Math.min(7, dps / 80) * Math.min(1, exposure / 3) + (isBlocker(rec) ? Math.min(3, (stat.blockCnt || 1)) : 0);
  };
}

// [ASSUMED] Use the announced enemy families, opening strategies, map and
// eligible roster to pick useful reinforcements before the first shop.
export function openingDiyScore(m, ps, rec, off, { briefing = false, highCoverage = false } = {}) {
  const gd = m.gd;
  const draft = ps._botDiyDraft ??= (() => {
    const banned = new Set(m.bannedChess);
    const counts = new Map();
    for (const id of gd.visibleChess) {
      const candidate = gd.chess(id);
      if (candidate.tier > 5 || banned.has(id)) continue;
      for (const bond of candidate.bonds) counts.set(bond, (counts.get(bond) || 0) + Number(candidate.tier <= 3) + 0.5);
    }
    const primary = gd.bandBondIds(ps.bandId).find(id => gd.bond(id)?.isCore && !off.has(id));
    const unavailable = briefing ? publicBondUnavailable(m, ps) : undefined;
    return { counts, primary, reserved: reservedPublicCores(m, ps, unavailable),
      value: openingRecruitmentValue(m, ps, { briefing, highCoverage }) };
  })();
  let value = 1.75 * draft.value(rec);
  const stats = rec.stats || {};
  if (isHealer(rec)) value += Math.min(3, (stats.atk || 0) / 200);
  if (isBlocker(rec)) value += Math.min(3, (stats.maxHp || 0) / 1500);
  for (const id of rec.bonds || []) {
    if (off.has(id)) continue;
    const bond = gd.bond(id);
    if (!bond || (bond.isCore && draft.reserved.has(id) && id !== draft.primary)) continue;
    const threshold = bond.thresholds?.[0] || 2;
    const reach = Math.min(1, (draft.counts.get(id) || 0) / Math.max(1, 2 * (threshold - 1)));
    if (id === draft.primary) value += 7 * reach;
    else if (bond.isCore) value += (draft.primary ? 1.5 : 3.5) * reach;
    else if (Object.keys(bond.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key))) value += 2 * reach;
    else value += reach;
  }
  return value;
}

// [ASSUMED] An unlit core can keep its long-term route while immediately
// fielding a small-bond bridge funded by this shop and the current hand.
function visibleSurvivalBridge(m, ps, core, shown, late = false) {
  if (m.round < 4 || m.round > (late ? m.gd.bossRound - 1 : 8) || (core && ps.bonds[core]?.active)) return null;
  const gd = ps.gd || m.gd;
  const model = late ? fieldModel(m, ps) : null;
  const value = model ? rec => Math.min(10, effDps(model, rangeRec(ps, rec)) / 80) : openingRecruitmentValue(m, ps);
  const minors = new Map();
  for (const id of gd.bondIds) {
    const bond = gd.bond(id);
    if (!bond || bond.isCore || bond.countsGoldenOnly || bond.countMode !== 'BOARD' || botBondUnavailable(m, id, ps)) continue;
    const thresholds = (bond.thresholds || []).filter(n => n > 0);
    if (!thresholds.length || thresholds[0] > 3) continue;
    const offense = Object.keys(bond.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key));
    const max = bond.thresholdTemplate === 'count_threshold_downward' ? bond.maxCount : Infinity;
    const layers = ps.layers[id] || 0;
    minors.set(id, { thresholds, offense, max, value: (offense ? 12 : 8) + Math.min(late ? 12 : 5, layers / 10) });
  }
  const carryCore = ps._botCoreAlignedBridge ? dedicatedCore(m, ps) : null;
  const byBase = new Map();
  const add = (piece, cost) => {
    const gdRecord = gd.chess(piece.id);
    if (!gdRecord) return;
    const base = gd.baseIdOf(piece.id);
    const bonds = pieceBonds(gd, piece, m.rules);
    // [ASSUMED] A bridge operator that also brings the declared core
    // has a greater chance to keep its slot as the core comes together.
    const carriesCore = carryCore && bonds.includes(carryCore);
    const score = value(gdRecord) + 0.32 * power(gdRecord) - cost + (carriesCore ? 2.5 : 0);
    const candidate = { base, tier: gdRecord.tier, value: score, bonds,
      blocks: isBlocker(gdRecord), heals: isHealer(gdRecord), cost };
    const old = byBase.get(base);
    if (!old || (cost <= old.cost && score > old.value)) byBase.set(base, candidate);
  };
  for (const piece of ps.allChess()) add(piece, 0);
  const budget = Math.max(0, ps.funds - fundsReserve(m, ps));
  for (const slot of shown) {
    const cost = ps.priceOf(slot);
    if (cost <= budget && !byBase.has(gd.baseIdOf(slot.id))) add({ kind: 'chess', id: slot.id, items: [] }, cost);
  }
  const members = [...byBase.values()];
  const prices = members.map(p => p.cost).sort((a, b) => a - b);
  let cap = 0;
  let spent = 0;
  for (const price of prices.slice(0, ps.deployCap)) {
    if (spent + price > budget) break;
    spent += price;
    cap++;
  }
  if (cap < Math.min(4, ps.deployCap)) return null;
  const bridge = projectBondLineup(members, { core: null, target: 0, cap, minors, budget });
  return bridge && bridge.boardBonds.length >= 2 && bridge.boardBonds.some(id => minors.get(id).offense) ? bridge : null;
}

// Flat recurring gains get their stated amount. Conditional gains receive a small planning
// estimate and special positional stacking still needs a real eligible partner in placement.
function plannedStackRates(m, rec, scouting = false) {
  const cache = m._botPlannedStackRates ??= new Map();
  const key = `${rec.chessId}|${scouting}`;
  if (cache.has(key)) return cache.get(key);
  const rates = new Map();
  for (const id of rec.garrisonIds || []) {
    const g = m.gd.garrison(id);
    if (!g) continue;
    const { bb = {}, bbStr = {}, effectKey = '', eventType } = g;
    const recurring = RECURRING_TRAIT_EVENTS.has(eventType);
    const tagged = /ADD_.*(?:BOND|LAYER)/.test(effectKey);
    const refresh = scouting && eventType === 'SERVER_REFRESH_SHOP' && /^SERVER_GAIN_BOND_LAYER/.test(effectKey);
    const battle = scouting && eventType === 'IN_BATTLE' && bbStr.garrison_type === 'garrison_add_bond';
    if (!(recurring && tagged) && !refresh && !battle) continue;
    const targets = bbStr.bond || (battle ? bbStr.bond_id : '');
    const self = effectKey === 'SERVER_ADD_BOND_POSITION' || (battle && bbStr.bond_type === 'bond_self');
    const tracks = targets ? targets.split(',').map(id => id.trim()).filter(Boolean) : self ? rec.bonds : [];
    const count = Number(bb.count || bb.multi || bb.multiplier || (refresh ? bb.layer : 0) || 0);
    let rate = effectKey === 'SERVER_ADD_BOND' || refresh ? count : Math.min(3, count * 0.75);
    if (battle) {
      const trigger = bbStr.garrison_event_key || effectKey;
      const every = Math.max(1, Number(bb.check_cnt) || 1);
      const events = /selfkillenemy/.test(trigger) ? 1.5
        : /useskill|onstart/.test(trigger) ? 1 : 0.5;
      const cap = Number(bb.max_add_count_per_battle) || Infinity;
      rate = Math.min(cap, (Number(bb.bond_add_count) || 0) * events / every);
    }
    if (!(rate > 0)) continue;
    for (const bond of tracks || []) rates.set(bond, (rates.get(bond) || 0) + rate);
  }
  cache.set(key, rates);
  return rates;
}

export function naturalBondPlan(m, ps, { timely = false, phased = false, shared = false, publicReservations = false, gear = false, scouting = false, publicProgress = false, survival = false } = {}) {
  const gd = ps.gd || m.gd;
  const activeCores = ps._botRefreshBossRoster
    ? Object.keys(ps.bonds).filter(id => ps.bonds[id]?.active && gd.bond(id)?.isCore) : [];
  const lockedCore = dedicatedCore(m, ps) ?? (activeCores.length === 1 ? activeCores[0] : null);
  const boss = !survival || ps._botPublicBossCarryPlan ? gd.boss(m.bossId) : null;
  const leader = boss && gd.enemy(boss.enemyKey);
  const pool = planningPool(m, ps);
  if ((!survival && !leader?.stats) || !pool?.entries.size) return null;
  const owned = ownedBonds(m, ps);
  const maxTier = Math.min(BOT_MAX_LEVEL, gd.maxShopLevel);
  const planned = ps._botNaturalBonds;
  const shown = ps.shop.slots.filter(s => s && !s.sold && s.kind === 'chess');
  const offers = new Set(shown.map(s => gd.baseIdOf(s.id)));
  const available = id => owned.bases.has(id) || offers.has(id) || pool.left(id) > 0;
  let routes = planned?.routes;
  if (!routes?.length || m.round === 5 || m.round === 9 || planned.cap !== ps.deployCap
    || (ps._botRefreshBossRoster && lockedCore && routes.some(route => route.id && route.id !== lockedCore))
    || !routes.some(r => r.board.every(available))) {
    const model = survival ? fieldModel(m, ps) : null;
    const uptime = leader?.stats ? ps._botBossForecast ??= campaignBossUptime(m, ps, gd, boss) : null;
    const bossAir = boss && (isFlyKey(gd, boss.enemyKey) || HOVER.has(boss.enemyKey));
    const waveAir = survival && model.flyTotal > 0;
    const minors = new Map();
    for (const id of gd.bondIds) {
      const b = gd.bond(id);
      const thresholds = (b?.thresholds || []).filter(n => n > 0);
      if (!b || b.isCore || botBondUnavailable(m, id, ps) || !thresholds.length
        || b.countsGoldenOnly || b.countMode === 'BOARD_ALL_CHESS') continue;
      const hand = b.countMode === 'BOARD_AND_DECK';
      const economy = b.buffs?.some(({ key }) => /coin|disc|refresh|shop/.test(key));
      const offense = Object.keys(b.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key));
      const layers = ps.layers[id] || 0;
      const stackValue = timely ? Math.min(offense ? 7 : 4, layers / (offense ? 8 : 16)) : 0;
      const max = phased && b.thresholdTemplate === 'count_threshold_downward' ? b.maxCount : Infinity;
      minors.set(id, { hand, thresholds, offense, max, value: (economy ? (m.round < 8 ? 9 : 3) : offense ? 15 : 12) + stackValue });
    }
    const members = [];
    const earlyValue = phased || survival ? openingRecruitmentValue(m, ps) : null;
    for (const [base, stock] of pool.entries) {
      if (!available(base) || (stock.tier > maxTier && !owned.bases.has(base))) continue;
      const rec = gd.chess(base);
      if (!rec?.bonds?.length) continue;
      const bossDamage = uptime && (!bossAir || hitsFly(rec))
        ? dpsVs(rec, leader.stats.def || 0, leader.stats.res || 0) * uptime(rec) / crowdOf(rec) : 0;
      const waveDamage = survival ? effDps(model, rec) * (waveAir && !hitsFly(rec) ? 0.65 : 1) : 0;
      // [ASSUMED] Keep the current wave's role as the main driver. Use
      // the announced leader and both possible sides to break close carry choices.
      const damage = survival ? (uptime ? 0.8 * waveDamage + 0.2 * bossDamage : waveDamage) : bossDamage;
      const deployValue = survival ? 0.65 * earlyValue(rec) : 0;
      members.push({ base, rec, tier: stock.tier, bonds: rec.bonds, blocks: isBlocker(rec), heals: isHealer(rec), damage,
        value: 4 - stock.tier * 0.8 + Math.min(6, damage / 120) + deployValue + (owned.bases.has(base) ? 3 : 0) });
    }
    const claims = teammateBonds(m, ps);
    const opening = bandMain(m, ps);
    routes = [];
    for (const id of gd.bondIds) {
      const b = gd.bond(id);
      if (!b?.isCore || (lockedCore && id !== lockedCore) || botBondUnavailable(m, id, ps)) continue;
      const cores = members.filter(p => p.bonds.includes(id));
      const tiers = b.thresholds.filter(n => n > 0 && n <= Math.min(ps.deployCap, cores.length));
      if (!tiers.length) continue;
      const target = tiers.at(-1);
      const roster = members.map(p => engineFor(m, p.rec, id) ? { ...p, value: p.value + 3 } : p);
      const projection = projectBondLineup(roster, { core: id, target, cap: ps.deployCap, minors });
      if (!projection) continue;
      const prior = 4 * target + (id === opening ? 14 : 0) - (claims.has(id) && id !== opening ? 16 : 0);
      const openingPool = cores.filter(p => p.tier <= 3).length;
      routes.push({ id, first: tiers[0], target, openingPool, ...projection, score: projection.score + prior });
    }
    const avoid = new Map(routes.map(r => [r.id, r.first]));
    if (lockedCore) for (const id of gd.bondIds) {
      const bond = gd.bond(id);
      if (id !== lockedCore && bond?.isCore && bond.thresholds?.[0]) avoid.set(id, bond.thresholds[0]);
    }
    const flexMembers = timely ? members.filter(p => !p.bonds.some(id => gd.bond(id)?.activeType === 'MANI')) : members;
    const flex = projectBondLineup(flexMembers, { core: null, target: 0, cap: ps.deployCap, minors, avoid });
    const combat = flex?.boardBonds.filter(id => !minors.get(id).hand) || [];
    if (combat.length >= 3 && combat.some(id => minors.get(id).offense)) {
      routes.push({ id: null, first: 0, target: 0, ...flex, combat,
        score: flex.score + 4 * combat.length - (opening ? 12 : 0) });
    }
    if (phased && m.round <= 9) {
      const earlyCap = Math.min(4, ps.deployCap);
      const cheap = members.filter(p => p.tier <= 3)
        .map(p => ({ ...p, stack: plannedStackRates(m, p.rec, scouting), early: earlyValue(p.rec) }));
      for (const route of routes) {
        const finish = new Set(route.board);
        const lastingBonds = new Set([...route.boardBonds, ...route.handBonds]);
        const earlyMinors = new Map([...minors].filter(([, b]) => b.thresholds[0] <= 2).map(([id, b]) => [
          id, { ...b, value: b.value * (lastingBonds.has(id) ? 1.3 : b.hand ? 0.85 : 0.65) },
        ]));
        const projected = cheap.map(p => ({ ...p, value: p.early + 1.5 * (4 - p.tier)
          + (finish.has(p.base) ? 5 : route.id && p.bonds.includes(route.id) ? 2 : 0)
          + Math.min(3, p.stack.get(route.id) || 0) + (owned.bases.has(p.base) ? 2 : 0) }));
        route.opening = projectBondLineup(projected, { core: null, target: 0, cap: earlyCap, minors: earlyMinors, stackOpening: true });
        route.carries = members.filter(p => finish.has(p.base) && p.damage > 0).sort((a, b) => b.damage - a.damage).slice(0, 3).map(p => p.base);
        route.engines = cheap.filter(p => route.opening?.board.includes(p.base)
          && route.opening.boardBonds.some(id => (p.stack.get(id) || 0) > 0)).map(p => p.base);
      }
    }
    routes.sort((a, b) => b.score - a.score);
  }
  const mates = shared && !ps._botPlayerView ? m.alivePlayers().filter(p => p !== ps).flatMap(p => {
    const state = p._botNaturalBonds;
    if (!p.isBot || p.autoplay || !state?.primary || state.pressure || state.round < m.round - 1) return [];
    return [{
      core: state.primary.id,
      missing: new Set(state.primary.board.filter(id => !state.held.has(id))),
    }];
  }) : [];
  const openingCore = shared ? bandMain(m, ps) : null;
  // [ASSUMED] Between preps a teammate's displayed partial core matters, even if
  // its strategy was generic. Keep established boards and banked layers stable.
  const publicCounts = new Map();
  if (publicProgress && m.round >= 2 && m.round <= 8) {
    for (const p of m.alivePlayers()) {
      if (p === ps) continue;
      const id = mainCoreBond(m, p);
      const count = p.bonds?.[id]?.count || 0;
      if (id && count >= 2) publicCounts.set(id, Math.max(count, publicCounts.get(id) || 0));
    }
  }
  const ownCore = publicProgress ? bandMain(m, ps) : null;
  const rank = route => {
    const ownedPlan = route.board.filter(id => owned.bases.has(id)).length;
    const core = owned.counts.get(route.id) || 0;
    const layers = route.id ? ps.layers[route.id] || 0 : route.boardBonds.reduce((n, id) => n + (ps.layers[id] || 0), 0);
    // [ASSUMED] Early claims spread the four plans across the shared pool. Later, owned
    // cores keep their footing and only scarce pieces still wanted by multiple seats matter.
    const contested = mates.reduce((sum, mate) => {
      const same = route.id && mate.core === route.id;
      const coreCost = same && route.id !== openingCore && core < route.first ? (m.round <= 4 ? 34 : 16) : 0;
      const overlap = route.board.filter(id => !owned.bases.has(id) && mate.missing.has(id)
        && pool.left(id) <= 5).length;
      return sum + coreCost + Math.min(8, 2 * overlap);
    }, 0);
    const visibleClaim = route.id && route.id !== ownCore && core < route.first
      ? Math.min(12, Math.max(0, (publicCounts.get(route.id) || 0) - core) * 4) : 0;
    const retained = publicProgress && planned?.primary?.id === route.id && core >= route.first
      ? Math.min(8, (ps.layers[route.id] || 0) / 8) : 0;
    return route.score + 3 * ownedPlan + 2 * core + Math.min(10, layers * 0.08) + 0.12 * (route.opening?.score || 0)
      + (planned?.primary?.id === route.id ? 5 : 0) + retained - contested - visibleClaim;
  };
  let ranked = routes.filter(r => r.board.every(available)).sort((a, b) => rank(b) - rank(a));
  if (publicReservations) {
    const reserved = reservedPublicCores(m, ps);
    const own = bandMain(m, ps);
    const ownRoute = ranked.find(r => r.id === own && r.id && r.target > r.first);
    const independent = ranked.filter(r => !r.id || r.id === own || !reserved.has(r.id));
    if (independent.length) ranked = independent;
    if (ownRoute) ranked = [ownRoute, ...ranked.filter(r => r !== ownRoute)];
  }
  let [primary, backup] = ranked;
  if (timely && !primary?.id) {
    const viable = ranked.find(r => r.id && r.target > r.first && (m.round < 5
      ? r.openingPool >= r.first : (owned.counts.get(r.id) || 0) >= r.first));
    if (viable) {
      backup = primary;
      primary = viable;
    } else if (primary && m.round >= 5) {
      const affordable = new Set(shown.filter(s => ps.priceOf(s) <= ps.funds).map(s => gd.baseIdOf(s.id)));
      const currentMinors = primary.combat.filter(id => {
        const threshold = gd.bond(id).thresholds[0];
        const accessible = primary.board.filter(base => owned.bases.has(base) || affordable.has(base))
          .filter(base => gd.chess(base)?.bonds?.includes(id)).length;
        return accessible >= threshold;
      });
      const offense = currentMinors.some(id => Object.keys(gd.bond(id)?.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key)));
      if ((currentMinors.length < 2 || !offense) && backup) [primary, backup] = [backup, primary];
    }
  }
  if (!primary) return null;
  const previous = m.lastResults?.get(ps.playerId);
  const leaks = previous?.leaked?.filter(l => l && l.counted !== false).length || 0;
  const pressure = !!previous && (ps._botCombatFirst ? leaks >= 2 : leaks > 0 && ps.lp <= 2 * gd.lpCapPerRound);
  const bridge = ps._botSurvivalBridge ? visibleSurvivalBridge(m, ps, primary.id, shown) : null;
  ps._botNaturalBonds = { routes, cap: ps.deployCap, primary, backup, round: m.round, pressure, timely, phased, gear, scouting,
    held: owned.bases, bridge };
  const count = owned.counts.get(primary.id) || 0;
  if (pressure || count < primary.first) return null;
  if (!primary.id) return { bonds: [] };
  const current = botIntent(m, ps, 'prep').focus;
  if (current && current !== primary.id && (owned.counts.get(current) || 0) > count) return null;
  return { bonds: [{ id: primary.id, priority: 5 }] };
}

// [ASSUMED] A finished reserve core can replace the default focus if its equipped units have a clearly better shot at this boss.
export function finalBossFallback(m, ps) {
  const gd = ps.gd || m.gd;
  const group = bossWaveOf(m, ps);
  const spawn = group?.wave.spawns?.find(s => s.tag === 'boss');
  const lead = spawn && gd.enemy(spawn.enemyKey);
  const geometry = lead && assaultProfile(m, ps);
  if (!lead?.stats || !geometry) return null;
  const baseline = botIntent(m, ps, 'prep').focus;
  const owned = ownedBonds(m, ps);
  const model = { armor: [{ w: 1, def: lead.stats.def || 0, res: lead.stats.res || 0 }] };
  const duration = faFightSeconds(m);
  const dealers = new Map();
  for (const piece of ps.allChess()) {
    const rec = chessRec(m, piece.id, ps);
    if (!rec || isHealer(rec) || rec.attackKind === 'none') continue;
    const mods = faSumMods((piece.items || []).map(item => faItemMods(gd.item(item.id))));
    const damage = faModDps(rangeRec(ps, rec), model, mods, duration) * geometry.uptimeOf(rec) / crowdOf(rec);
    for (const id of rec.bonds || []) {
      if (!dealers.has(id)) dealers.set(id, []);
      dealers.get(id).push(damage);
    }
  }
  const candidates = [];
  for (const id of gd.bondIds) {
    const bond = gd.bond(id);
    if (!bond?.isCore || botBondUnavailable(m, id, ps)) continue;
    const count = owned.counts.get(id) || 0;
    const tiers = (bond.thresholds || []).filter(n => n > 0 && n <= count
      && (bond.countMode === 'BOARD_AND_DECK' || n <= ps.deployCap)).length;
    const damage = (dealers.get(id) || []).sort((a, b) => b - a).slice(0, 3).reduce((sum, dps) => sum + dps, 0);
    const layers = ps.layers[id] || 0;
    if (tiers && damage > 0) candidates.push({ id, tiers, damage, layers, score: damage * (1 + Math.min(150, layers) / 750) });
  }
  const base = candidates.find(r => r.id === baseline);
  const fallback = candidates.filter(r => r.id !== baseline && (!base || (r.tiers >= base.tiers && r.layers >= base.layers * 0.8
    && r.score > 1.2 * base.score))).sort((a, b) => b.score - a.score)[0];
  if (!fallback) return null;
  ps._botFinalFallback = { from: baseline, to: fallback.id };
  return { bonds: [{ id: fallback.id, priority: 3 }] };
}

/**
 * §35.63 layer trade: buy an operator whose 获得时 trait adds layers to the focus or an active bond, and sell it again unless
 * it starts a pair, fills the board or makes the lineup. The community stacks this way: 「买卖灵知／野鬃／忍冬／角峰／雪猎」
 * doubles their stacking under 投资人 (BV1qkDsBtEER pinned; cv47352364; handoff/round51 RESEARCH §3.3). [ASSUMED] From R4,
 * outside banking bands, and only when the layers per net fund (price − the 1 refund) are at least TRADE_MIN. §37.35: every
 * 获得时 layer trait counts (acquireLayers), and so do the deployed 小满 / 夕, which add layers for every operator gained in
 * the prep (gainCountLayers) — with both out, any cheap operator is a trade. Measured on 终极: see history §35.63, §37.35.
 */
const TRADE_MIN = 3;
/**
 * §37.60 [ASSUMED]: alone the bar is 4 layers per fund — the funds a 3-per-fund trade or refresh spends buy more in the
 * shop (终极 solo 1–320 +1.75 ± 1.04, fresh seeds 481–640 +3.15 ± 1.33, wins 63 → 75; 5 and 6 less). In co-op it stays 3:
 * 4 there was −1.49 ± 1.83 on 1–320.
 */
const SOLO_TRADE_MIN = 4;
export const tradeMin = (m) => (m.isSolo ? SOLO_TRADE_MIN : TRADE_MIN);
const TRADE_FROM = 4;
const bondList = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

/**
 * §37.35 [ASSUMED]: the layers one acquisition of `c` adds, per bond — every SERVER_GAIN layer trait: SERVER_ADD_BOND_CHESS_ALL
 * (野鬃 / 角峰 / 艾丝黛尔 / 深靛 +2, 雪猎 / 灵知 +5, 忍冬 +6, 星熊 / 锏 +8 on each of its bonds), 惊蛰's SERVER_ADD_BOND_METHOD
 * shoplv (the shop level), 烛煌's SERVER_ADD_BOND, 录武官's SERVER_ADD_MULTIPLE_BOND and 灰毫's
 * SERVER_ADD_BOND_ACTIVATED_MOST_LAYER (the active bond with the most layers).
 */
export function acquireLayers(m, ps, c) {
  const gd = ps.gd || m.gd;
  const out = new Map();
  const add = (b, n) => { if (b && n > 0) out.set(b, (out.get(b) || 0) + n); };
  for (const gid of c.garrisonIds || []) {
    const g = gd.garrison(gid);
    if (!g || g.eventType !== 'SERVER_GAIN') continue;
    const bb = g.bb || {}, bs = g.bbStr || {};
    if (g.effectKey === 'SERVER_ADD_BOND_CHESS_ALL') for (const b of c.bonds || []) add(b, Number(bb.count) || 0);
    else if (g.effectKey === 'SERVER_ADD_BOND_METHOD' && bs.add_method === 'shoplv') for (const b of bondList(bs.bond)) add(b, ps.shop.level * (Number(bb.multi) || 1));
    else if (g.effectKey === 'SERVER_ADD_BOND') for (const b of bondList(bs.bond)) add(b, Number(bb.count) || 0);
    else if (g.effectKey === 'SERVER_ADD_MULTIPLE_BOND') {
      const counts = bondList(bs.count).map(Number);
      bondList(bs.bond).forEach((b, i) => add(b, counts[i] || 0));
    } else if (g.effectKey === 'SERVER_ADD_BOND_ACTIVATED_MOST_LAYER') {
      const most = Object.entries(ps.bonds).filter(([, x]) => x && x.active).map(([id]) => id).sort((a, b) => (ps.layers[b] || 0) - (ps.layers[a] || 0))[0];
      add(most, Number(bb.count) || 0);
    }
  }
  return out;
}

/** §37.35 [ASSUMED]: layers per operator gained this prep from the deployed 小满 / 夕 (SERVER_PREP_FIN round_gain_char), active bonds only. */
export function gainCountLayers(m, ps) {
  const gd = ps.gd || m.gd;
  const gained = ps.round?.gainedChess || 0;
  let n = 0;
  for (const p of ps.board.values()) {
    if (p.kind !== 'chess') continue;
    for (const gid of chessRec(m, p.id, ps)?.garrisonIds || []) {
      const g = gd.garrison(gid);
      if (g?.eventType !== 'SERVER_PREP_FIN' || g.effectKey !== 'SERVER_ADD_BOND_METHOD' || g.bbStr?.add_method !== 'round_gain_char') continue;
      const each = Number(g.bb?.multi) || 1;
      const cap = Number(g.bb?.max);
      const marginal = ps._botGainLayerCaps && Number.isFinite(cap)
        ? Math.max(0, Math.min(each, cap - gained * each)) : each;
      for (const b of bondList(g.bbStr.bond)) if (ps.bonds[b]?.active) n += marginal;
    }
  }
  return n;
}

/**
 * §37.35 [ASSUMED]: layers the next manual refresh adds to active bonds — the deployed 阿罗玛 / 安洁莉娜
 * (SERVER_PREP_FIN SERVER_ADD_REFRESH_CNT_MULTIPLIER_BOND_LAYER: the multiplier per refresh of the round up to max_layer)
 * and, on the round's first refresh, every 拉普兰德 on the board or the bench (SERVER_GAIN_BOND_LAYER_BY_REFRESH_CNT).
 */
export function refreshLayers(m, ps, offset = 0) {
  const gd = ps.gd || m.gd;
  const done = (ps.round?.refreshes || 0) + offset;
  let n = 0;
  const scan = (p, onBoard) => {
    if (!p || p.kind !== 'chess') return;
    for (const gid of chessRec(m, p.id, ps)?.garrisonIds || []) {
      const g = gd.garrison(gid);
      if (!g) continue;
      const k = bondList(g.bbStr?.bond).filter((b) => ps.bonds[b]?.active).length;
      if (!k) continue;
      if (onBoard && g.eventType === 'SERVER_PREP_FIN' && g.effectKey === 'SERVER_ADD_REFRESH_CNT_MULTIPLIER_BOND_LAYER') {
        const mul = Number(g.bb?.multiplier) || 0;
        if (mul * (done + 1) <= (Number(g.bb?.max_layer) || Infinity)) n += mul * k;
      } else if (g.eventType === 'SERVER_REFRESH_SHOP' && g.effectKey === 'SERVER_GAIN_BOND_LAYER_BY_REFRESH_CNT') {
        const seen = ps._botRefreshStacking
          ? ps.pieceRoundCount(p, 'garrison:SERVER_GAIN_BOND_LAYER_BY_REFRESH_CNT:refreshes') + offset : done;
        const triggersAt = ps._botRefreshStacking ? Number(g.bb?.refresh_cnt) || 1 : 1;
        if (seen + 1 === triggersAt) n += (Number(g.bb?.layer) || 0) * k;
      }
    }
  };
  for (const p of ps.board.values()) scan(p, true);
  for (const p of ps.hand) scan(p, false);
  return n;
}

/**
 * §37.35 [ASSUMED]: refresh for the layers alone when they pay TRADE_MIN per fund (refreshLayers), keeping 2 funds — after a
 * merge copy or a missing focus member the shop shows is bought.
 */
function layerRefresh(m, ps) {
  const gd = ps.gd || m.gd;
  const cost = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
  if (ps.funds < cost + 2 || ps.shop.frozen || refreshLayers(m, ps) < tradeMin(m) * Math.max(1, cost)) return false;
  const ctx = context(m, ps);
  if (ps.shop.slots.some((s) => s && !s.sold && s.kind === 'chess' && ps.priceOf(s) <= ps.funds && (ps.completesChessMerge(s.id)
    || (ctx.focus && !ctx.owned.bases.has(gd.baseIdOf(s.id)) && (chessRec(m, s.id, ps)?.bonds || []).includes(ctx.focus))))) return false;
  return tryDo(() => ps.refresh());
}

function tradeOnce(m, ps, ctxOf) {
  if (m.round < TRADE_FROM || keepsFunds(ps) || freeSlot(ps.hand) < 0) return false;
  const gd = ps.gd || m.gd;
  const engine = gainCountLayers(m, ps);
  // the buy loop's context is built only when the shop shows an affordable layer unit (it runs every loop step)
  if (!ps.shop.slots.some((sl) => sl && !sl.sold && sl.kind === 'chess' && ps.priceOf(sl) <= ps.funds
    && (engine > 0 || acquireLayers(m, ps, gd.chess(sl.id) || {}).size))) return false;
  const ctx = ctxOf();
  const active = new Set(Object.entries(ps.bonds).filter(([, b]) => b && b.active).map(([id]) => id));
  if (ctx.focus) active.add(ctx.focus);
  let best = -1;
  let bestV = 0;
  ps.shop.slots.forEach((sl, i) => {
    if (!sl || sl.sold || sl.kind !== 'chess') return;
    const price = ps.priceOf(sl);
    const c = price <= ps.funds ? gd.chess(sl.id) : null;
    if (!c) return;
    let layers = engine;
    for (const [b, k] of acquireLayers(m, ps, c)) if (active.has(b)) layers += k;
    const v = layers / Math.max(1, price - 1);
    if (layers > 0 && v > bestV) { bestV = v; best = i; }
  });
  if (best < 0 || bestV < tradeMin(m)) return false;
  const before = new Set(ps.allChess().map((p) => p.uid));
  const keep = (ctx.copies.get(gd.baseIdOf(ps.shop.slots[best].id)) || 0) >= 1 || ps.allChess().length < ps.deployCap;
  if (!buyOffer(m, ps, best)) return false;
  const fresh = keep ? null : ps.allChess().find((p) => !before.has(p.uid));
  // a unit the lineup takes stays (the buy loop would have bought it anyway)
  if (fresh && !gd.isGolden(fresh.id) && !pagerKeeps(m, ps, fresh) && !planProtected(m, ps, fresh)
    && !chooseLineup(m, ps, context(m, ps)).set.includes(fresh)) tryDo(() => ps.sell(fresh.uid));
  return true;
}

/**
 * §35.63: the focus core bond (bondPlan) between 2 owned members and its top threshold (6; 阿戈尔 5), when buys and
 * refreshes still build toward it (null otherwise). Measured on 终极 bots: boards owning 6 members of one core at R11
 * went from 2/18 to 11/19, co-op seats alive at the Final Assault rose (handoff/round51 cycle 3, EXP_CORE). §37.35: a
 * 职业队 strategy's own core bond (bandMain) from its first member.
 */
function coreGap(m, focus, owned, ps = null) {
  const bond = focus ? m.gd.bond(focus) : null;
  const th = bond && bond.isCore && Array.isArray(bond.thresholds) && bond.thresholds.length ? bond.thresholds : null;
  const k = owned.counts.get(focus) || 0;
  const from = ps && focus === bandMain(m, ps) ? 0 : 2;
  return th && k >= from && k < th[th.length - 1] ? { k, top: th[th.length - 1] } : null;
}

/**
 * §37.35 [ASSUMED] Members of `bond` the opening strategy adds to the next refresh beyond the shop's own odds: 杜遥夜's
 * first two refreshes of a round show one (band_first_self_refresh_present_char), 佩佩's first refresh after a 2 / 4 / 6
 * level-up fills every chess slot (up_shop_next_refresh_must_present_bond_char), 贾维 grants one every 6 refreshes, at
 * most 2 a round (refresh_shop_count_gain_coin_bond_char_chess, spread over the refreshes). Counter names as in
 * server/sim/content/bands/meta.js. `sure`: only the refreshes that certainly bring one.
 */
export function bandRefreshGain(m, ps, bond, { sure = false } = {}) {
  const gd = ps.gd || m.gd;
  const counters = ps.counters || {};
  let n = 0;
  for (const b of gd.band(ps.bandId)?.buffs || []) {
    if (b.bbStr?.bond !== bond) continue;
    if (b.key === 'band_first_self_refresh_present_char' && (ps.round?.refreshes || 0) < 2) n += Number(b.bb?.count) || 1;
    else if (b.key === 'up_shop_next_refresh_must_present_bond_char' && (counters['band:pepe:special'] || 0) > 0) n += gd.shopSlots(ps.shop.level).chess;
    else if (!sure && b.key === 'refresh_shop_count_gain_coin_bond_char_chess') {
      const every = Number(b.bb?.refresh_count) || 0;
      const granted = counters['band:chiave:r'] === m.round ? counters['band:chiave'] || 0 : 0;
      if (every > 0 && granted < (Number(b.bb?.max_count) || Infinity)) n += 1 / every;
    }
  }
  return n;
}

/** Copies a merge takes (3; 风丸 2). */
const mergeNeed = (m, base) => m.gd.mergeCount(base) || 3;


/**
 * Bases worth merging ("keepers"): the deployed operators, the owned members of the focus / second bond, and owned
 * chess of a tier ≥ shop level − 1. A pair of anything else only clutters the bench and is sold later at a loss
 * (every sale returns 1).
 */
function keeperBases(m, ps, plan) {
  const out = new Set((advisorPlan(m, ps)?.keep || []).filter(id => !m.gd.isGolden(id)));
  for (const p of ps.board.values()) if (p.kind === 'chess') out.add(m.gd.baseIdOf(p.id));
  for (const p of ps.allChess()) {
    const c = chessRec(m, p.id, ps);
    if (!c) continue;
    const bonds = c.bonds || [];
    if ((plan.focus && bonds.includes(plan.focus)) || (plan.second && bonds.includes(plan.second)) || c.tier >= ps.shop.level - 1) out.add(m.gd.baseIdOf(p.id));
  }
  return out;
}

/** Role census of the owned chess. */
function roles(m, ps) {
  const r = { blockers: 0, antiAir: 0, healers: 0, total: 0 };
  for (const p of ps.allChess()) {
    const c = chessRec(m, p.id, ps);
    if (!c) continue;
    r.total++;
    if (isBlocker(c)) r.blockers++;
    if (hitsFly(c)) r.antiAir++;
    if (isHealer(c)) r.healers++;
  }
  return r;
}

/**
 * Bond value of adding chess `c` to what is owned (owned counts exclude it). `second`: the second bond (bondPlan);
 * once the focus has 3 owned members a member of another core bond is worth less unless it reaches a threshold (the
 * deploy cap holds about 6 members of one core bond + 2 others).
 */
function bondValue(m, ps, c, owned, focus, second = null) {
  let v = 0;
  const committed = focus && (owned.counts.get(focus) || 0) >= 3;
  const lockedCore = dedicatedCore(m, ps);
  for (const b of (c && c.bonds) || []) {
    const bond = m.gd.bond(b);
    if (!bond || (lockedCore && bond.isCore && b !== lockedCore) || botBondUnavailable(m, b, ps)) continue;
    const n = owned.counts.get(b) || 0;
    const th = Array.isArray(bond.thresholds) && bond.thresholds.length ? bond.thresholds : [bond.activeCount || 2];
    const w = bond.isCore ? 1.4 : 1;
    v += (2 + n * 2) * w;
    const hits = th.includes(n + 1);
    if (hits) v += 10 * w;
    else if (th.some((t) => t > n + 1 && t - (n + 1) <= 1)) v += 3 * w;
    if (bond.thresholdTemplate === 'count_threshold_downward') v -= n > 0 ? 12 : 0; // 独行 breaks with a second member
    // §37.41: 调和 (缪尔赛思) with the held bond item of a focus whose top tier needs her: two members (调和 + the conversion)
    if (bond.activeType === 'MANI' && owned.ps && (owned.counts.get(focus) || 0) >= 1 && topAboveCap(m, owned.ps, focus) && holdsBondItem(m, owned.ps, focus)) {
      const fn = owned.counts.get(focus) || 0, fth = m.gd.bond(focus).thresholds;
      v += 28 + 10 + (fth.some((t) => t > fn && t <= fn + 2) ? 14 : 0) + (fn >= 2 && fn < fth[fth.length - 1] ? CORE_MEMBER : 0);
    }
    if (b === focus) v += 10 + (bond.isCore && n >= 2 && n < th[th.length - 1] ? CORE_MEMBER : 0);
    else if (b === second) v += 4;
    else if (committed && bond.isCore && !hits) v -= 4;
  }
  return v;
}

/**
 * Power of a chess record. Base stats barely grow with the tier (research 03: T1 E1 Lv55 … T6 E2 Lv1); higher tiers
 * bring better skills and talents, elites (精锐) +25 % stats and skill level 7 — so the tier weight is modest and the
 * elite weight large.
 */
function power(c) {
  if (!c) return 0;
  const p = TIER_POWER[Math.max(1, Math.min(6, c.tier || 1))];
  return c.isGolden ? p * 1.9 : p;
}

/**
 * 特质 census of a chess (cached per match): recurring layer traits (every prep / refresh), one-shot layer traits
 * (获得时) and economy traits (funds / free refreshes). Humans build around the layer engines — so does the bot.
 */
function traitsOf(m, c) {
  const cache = m._botTraits || (m._botTraits = new Map());
  if (cache.has(c.chessId)) return cache.get(c.chessId);
  const t = { recurring: 0, gain: 0, econ: 0 };
  for (const gid of Array.isArray(c.garrisonIds) ? c.garrisonIds : []) {
    const g = m.gd.garrison(gid);
    if (!g || typeof g.effectKey !== 'string') continue;
    if (LAYER_TRAIT_RE.test(g.effectKey) && RECURRING_TRAIT_EVENTS.has(g.eventType)) t.recurring++;
    else if (LAYER_TRAIT_RE.test(g.effectKey) && g.eventType === 'SERVER_GAIN') t.gain++;
    else if (ECON_TRAIT_RE.test(g.effectKey) && g.eventType !== 'IN_BATTLE') t.econ++;
  }
  cache.set(c.chessId, t);
  return t;
}

/**
 * §37.36 [ASSUMED] engine-first: a piece whose recurring or battle 特质 adds layers to `bond` — its text names the bond
 * (「使已激活的【萨尔贡】层数+6」) or adds to its own bonds (「自身所属／自身已激活的盟约层数+4」) and it has `bond`. Not a
 * 获得时 one (the layer trade, acquireLayers), a layer-scaled bonus (「每叠加3层」) or one feeding whichever bond has the most
 * layers (号角, 塑心, 调香师: counting them cost co-op seats, history §37.36). Cached per match and bond.
 */
const ENGINE_BONUS = 10;
export function engineFor(m, c, bond) {
  if (!c || !bond) return false;
  const cache = m._botEngines || (m._botEngines = new Map());
  const key = `${c.chessId}|${bond}`;
  if (cache.has(key)) return cache.get(key);
  const name = m.gd.bond(bond)?.name;
  let yes = false;
  for (const gid of c.garrisonIds || []) {
    const g = m.gd.garrison(gid);
    const text = String(g?.desc || '');
    if (!g || g.eventType === 'SERVER_GAIN' || !/层数\+/.test(text)) continue;
    if ((name && text.includes(`【${name}】`)) || (/自身(所属|已激活)的?盟约/.test(text) && (c.bonds || []).includes(bond))) {
      yes = true;
      break;
    }
  }
  cache.set(key, yes);
  return yes;
}

// [ASSUMED] Reserve one announced-boss finisher for a dedicated 炎 seat
// when it has a forecast firing tile. Its regular-wave place still needs to earn its slot.
function yanChenBossValue(m, ps, rec, assault = null) {
  const ratio = Number(rec?.skill?.bb?.hp_ratio);
  if (!ps._botYanChenReserve || m.round < 9 || rec?.skill?.skillId !== 'skchr_chen3_3' || !(ratio > 0)
    || bandMain(m, ps) !== 'yanShip') return 0;
  let uptime;
  if (assault) uptime = assault.uptimeOf(rec);
  else {
    const gd = ps.gd || m.gd;
    const boss = gd.boss(m.bossId);
    if (!boss?.enemyKey) return 0;
    const forecast = ps._botYanChenForecast ??= campaignBossUptime(m, ps, gd, boss);
    uptime = forecast(rec);
  }
  return Math.min(18, 280 * ratio) * uptime;
}

// [ASSUMED] In the early shop, two operators of the same tier can produce
// different damage against the announced wave. Use explicit skill parameters
// for a modest adjustment. Blocking and healing retain their normal scores.
function visibleOperatorDamageValue(ps, rec, model) {
  if (!model?.routes.length || isHealer(rec) || rec.attackKind === 'none') return 0;
  const cache = model.operatorDamageValues ??= new Map();
  if (cache.has(rec)) return cache.get(rec);
  const body = ps.fieldRecord?.(rec) || rec;
  const equipped = loadoutRecord(body, resolveRecordLoadout(body, ps.loadoutFor?.(rec)));
  const skill = equipped?.skill;
  const bb = skill?.bb;
  let multiplier = 1;
  if (skill?.duration > 0 && skill.skillType !== 'PASSIVE' && (visibleSkillRoles(skill).damage
    || /攻击力|攻击速度/.test(skill.desc || ''))) {
    const toAtk = Math.max(1 + numOr(bb?.atk), numOr(bb?.atk_scale), numOr(bb?.['attack@atk_scale']), 1);
    const speed = 1 + Math.max(0, numOr(bb?.attack_speed)) / 100;
    const uptime = Math.min(0.6, skill.duration / (skill.duration + Math.max(1, skill.spCost || 0)));
    multiplier += uptime * (Math.min(2.5, toAtk * speed) - 1);
  }
  const coverage = basePositionClass(rec) === 'ranged' ? 0.9 + coveredFiringValue(ps, rec, model, true) / 25 : 1;
  const score = Math.max(-4, Math.min(8, effDps(model, body) * multiplier * coverage / 70 - 3.5));
  cache.set(rec, score);
  return score;
}

/** Stand-alone value of an owned piece (no bond context): power, items, role fit, layer engines. */
function unitBase(m, piece, ctx) {
  const c = chessRec(m, piece.id, ctx.ps);
  if (!c) return 0;
  let v = power(c) + (piece.items ? piece.items.length * 5 : 0) + PLAN_UNIT_SHARE * planUnitWeight(m, ctx.ps, piece.id);
  v += ctx.previousRoleScores?.get(piece.uid) || 0;
  if (m.round <= 11 && !ctx.ignoreRecurringTraits) v += traitsOf(m, c).recurring * 4;
  // §37.36: layers stop growing in the Final Assault
  if (!ctx.currentWaveOnly && m.round < m.gd.bossRound && engineFor(m, c, ctx.focus)) v += ENGINE_BONUS;
  if (c.attackKind === 'none' && !isHealer(c)) v -= 6;
  if (ctx.fly > 0 && hitsFly(c)) v += 2;
  if (ctx.model && !isHealer(c)) v += ARMOR_WEIGHT * (armorFit(ctx.model, c) - 0.6);
  v += coveredFiringValue(ctx.ps, c, ctx.model, ctx.coveredFiring);
  if (ctx.ps?._botVisibleOperatorDamage) v += visibleOperatorDamageValue(ctx.ps, c, ctx.model);
  // §37.62 a Final Assault damage lineup (faDamageLineups), §37.63 a co-op alternative (coopAltLineups): + W × the DPS
  // against the field's armour / 100
  const dpsWeight = ctx.faDps || ctx.coopDps || 0;
  if (dpsWeight > 0 && ctx.model) v += dpsWeight * effDps(ctx.model, rangeRec(ctx.ps, c)) / 100;
  if (ctx.airPriority && hitsFly(c)) v += Math.min(16, effDps(ctx.model, rangeRec(ctx.ps, c)) / 30);
  if (ctx.assault) v += ctx.assault.unitBonus(c) + yanChenBossValue(m, ctx.ps, c, ctx.assault);
  return v;
}

/** Value of an owned piece for bench / sell decisions (its bonds counted against the other owned chess). */
function pieceValue(m, ps, piece, ctx) {
  const c = chessRec(m, piece.id, ps);
  if (!c) return 0;
  const base = (ps.gd || m.gd).baseIdOf(piece.id);
  const bossReserve = ps._botYanChenReserve && !ctx.assault && (c.isGolden || (ctx.copies.get(base) || 0) <= 1)
    ? yanChenBossValue(m, ps, c) : 0;
  return unitBase(m, piece, ctx) + bondValue(m, ps, c, ownedBonds(m, ps, piece.uid), ctx.focus, ctx.second) * 0.8
    + survivalBenchGain(m, ps, c) * 7 + bossReserve;
}

// [ASSUMED] A cheap recurring bench effect is worth holding once a combat
// bond is active, while there are still enough ordinary rounds to benefit.
function survivalBenchGain(m, ps, rec, late = ps._botLateReserveEngine) {
  const keep = ps._botKeepReserveEngines || late;
  const prepLayers = ps._botSurvivalBench || keep;
  const refreshLayers = ps._botRefreshStacking || keep;
  if ((!prepLayers && !refreshLayers) || (m.round > 10 && !late) || m.round >= m.gd.bossRound) return 0;
  const gd = ps.gd || m.gd;
  if (refreshLayers) {
    let gain = 0;
    for (const id of rec.garrisonIds || []) {
      const trait = gd.garrison(id);
      if (trait?.eventType !== 'SERVER_REFRESH_SHOP' || trait.effectKey !== 'SERVER_GAIN_BOND_LAYER_BY_REFRESH_CNT'
        || trait.bbStr?.conditionkey === 'character_target_inboard') continue;
      const active = bondList(trait.bbStr?.bond).filter(bond => ps.bonds[bond]?.active).length;
      if ((Number(trait.bb?.refresh_cnt) || 1) === 1) gain += active * (Number(trait.bb?.layer) || 0);
    }
    if (gain || !prepLayers) return Math.min(3, gain);
  }
  let target = null;
  for (const id of gd.bondIds) {
    if (!ps.bonds[id]?.active) continue;
    if (!target || (ps.layers[id] || 0) > (ps.layers[target] || 0)) target = id;
  }
  if (!target || target === 'visiShip' || target === 'miraShip') return 0;
  let gain = 0;
  for (const gid of rec.garrisonIds || []) {
    const g = gd.garrison(gid);
    if (g?.effectKey === 'SERVER_ADD_BOND_ACTIVATED_MOST_LAYER' && g.eventType === 'SERVER_PREP_FIN'
      && g.bbStr?.conditionkey !== 'character_target_inboard') gain += Number(g.bb?.count) || 0;
  }
  return gain;
}

function survivalBenchPurchaseGain(m, ps, id, price, ctx) {
  if ((!ps._botSurvivalBench && !ps._botRefreshStacking) || m.round > 8 || price > 3 || countFree(ps.hand) < 3) return 0;
  const gd = ps.gd || m.gd;
  const base = gd.baseIdOf(id);
  if (ctx.owned.bases.has(base)) return 0;
  const rec = chessRec(m, id, ps);
  if (!rec) return 0;
  const gain = survivalBenchGain(m, ps, rec);
  if (!gain || ps.hand.some(p => p?.kind === 'chess' && survivalBenchGain(m, ps, chessRec(m, p.id, ps) || {}) > 0)) return 0;
  return gain;
}

// [ASSUMED] Estimate the damage a lit add-on can actually deliver. The battle still applies
// the full range, rider, target and mitigation rules.
function leaderAddonValue(m, ps, bond, active, set, assault) {
  const bb = bond?.bb;
  if (!bb || bond.isCore || bond.countMode === 'BOARD_AND_DECK') return 0;
  const layers = active.layers || 0;
  const atk = numOr(bb.base_atk ?? bb.atk_base) + numOr(bb.atk_per_stack) * layers;
  const aspd = (numOr(bb.base_attack_speed) + numOr(bb.attack_speed_per_stack) * layers) / 100;
  const wide = layers >= (bb.power_bond_stack_cnt ?? Infinity);
  const raidSpeed = wide ? numOr(bb.power_attack_speed) / 100 : 0;
  const pen = active.tier >= 2 ? Math.max(numOr(bb.power_def_penetrate), numOr(bb.power_magic_resist_penetrate)) : 0;
  if (!(atk > 0 || aspd > 0 || raidSpeed > 0 || pen > 0)) return 0;
  const gd = ps.gd || m.gd;
  let gain = 0;
  for (const p of set) {
    const c = chessRec(m, p.id, ps);
    if (!c || isHealer(c) || c.attackKind === 'none') continue;
    const member = pieceBonds(gd, p, m.rules).includes(bond.bondId);
    const penetrates = pen > 0 && (member || c.position === 'RANGED');
    const dpsWeight = assault.unitBonus(c);
    const speed = aspd * (member ? 0.65 : wide ? 0.3 : 0);
    const add = (member || penetrates ? atk : 0) + speed + raidSpeed
      + (penetrates ? pen * 0.6 : 0);
    gain += dpsWeight * Math.max(0, add);
  }
  return Math.min(22, gain * 0.6);
}

/**
 * Score of a deployed set: unit values + the bonds it activates (exact tiers via bondsMeta.computeBonds, hand
 * members still count for BOARD_AND_DECK bonds) + composition (blockers, anti-air when the wave flies, ≤ 2 healers).
 */
function lineupBonds(m, ps, set, handSlots = countFree(ps.hand)) {
  const gd = ps?.gd || m.gd;
  const board = new Map();
  set.forEach((p, i) => board.set(`x${i}`, p));
  const inSet = new Set(set.map((p) => p.uid));
  // arrangeSteps withdraws unchosen board chess before deployment, or sells them when the hand has no room.
  const withdrawn = [...ps.board.values()].filter((p) => p.kind === 'chess' && !inSet.has(p.uid)).slice(0, handSlots);
  const hand = [...ps.hand.filter((p) => p && !inSet.has(p.uid)), ...withdrawn];
  return computeBonds(gd, { board, hand, layers: ps.layers, bondCountBonus: ps.bondCountBonus });
}

function preservesDedicatedCore(m, ps, id, current, set, allowLowerTier = false) {
  if (!current) return true;
  const bonds = lineupBonds(m, ps, set);
  const next = bonds[id];
  const minimumTier = ps._botFlexibleCoreTier || allowLowerTier ? Math.min(1, current.tier) : current.tier;
  if (!next || next.tier < minimumTier) return false;
  if (next.count >= current.count || current.tier) return true;
  const gd = ps.gd || m.gd;
  return !Object.entries(bonds).some(([bondId, bond]) => bondId !== id && bond.active && gd.bond(bondId)?.isCore);
}

function lineupScore(m, ps, set, ctx, handSlots = countFree(ps.hand)) {
  const gd = ps?.gd || m.gd;
  const bonds = lineupBonds(m, ps, set, handSlots);
  let v = 0;
  for (const p of set) v += unitBase(m, p, ctx);
  const natural = ps._botNaturalBonds;
  const opening = natural?.phased && natural.round === m.round && !natural.pressure && m.round <= 8 ? natural.primary.opening : null;
  if (opening) {
    let gain = 0;
    for (const id of opening.boardBonds) {
      if (!bonds[id]?.active) continue;
      for (const p of set) {
        const rec = chessRec(m, p.id, ps);
        if (rec) gain += plannedStackRates(m, rec, natural.scouting).get(id) || 0;
      }
    }
    v += Math.min(12, gain * (9 - m.round) / 4);
  }
  if (ctx.assault?.slotLoss) v -= ctx.assault.slotLoss(set);
  if (ctx.stackPairs && m.round >= 3 && bonds[ctx.focus]?.active) v += stackPairBonus(m, ps, set, ctx.focus);
  for (const [id, b] of Object.entries(bonds)) {
    // every deployed focus member counts on the way to the next threshold (a swap alone never reaches the 6-member tier)
    if (id === ctx.focus) {
      const bond = gd.bond(id);
      const top = bond && Array.isArray(bond.thresholds) && bond.thresholds.length ? bond.thresholds[bond.thresholds.length - 1] : 3;
      const focusWeight = ctx.assault ? FOCUS_MEMBER * 0.4 : FOCUS_MEMBER;
      v += focusWeight * Math.min(b.count || 0, top);
    }
    if (!b.tier) continue;
    const bond = gd.bond(id);
    if (ctx.lockedCore && bond?.isCore && id !== ctx.lockedCore) {
      // [ASSUMED] While the opening's core cannot activate, prefer a bridge
      // built around small bonds without dropping a strong standalone recruit.
      if (ps._botDedicatedMinorTransition && !bonds[ctx.lockedCore]?.active) v -= 12;
      continue;
    }
    // An attainable tier of the opening core drives the formation before small-bond and role tie-breaks.
    if (id === ctx.lockedCore) v += 1000 + (b.tier - 1) * (ctx.tryLowerCoreTier ? 0 : ps._botFlexibleCoreTier ? 24 : 1000);
    const w = bond && bond.isCore ? 14 : 9;
    const topBonus = bond?.isCore && b.tier >= 2 && !(ctx.tryLowerCoreTier && id === ctx.lockedCore) ? CORE_TOP_TIER : 0;
    v += b.tier * w + Math.min(12, (b.layers || 0) * 0.1) + (id === ctx.focus ? 6 : 0) + topBonus;
    if (ctx.leaderBondValue && !botBondUnavailable(m, id, ps)) v += leaderAddonValue(m, ps, bond, b, set, ctx.assault);
    if (ctx.ordinaryBondValue && !botBondUnavailable(m, id, ps)) v += leaderAddonValue(m, ps, bond, b, set, ctx.ordinaryBondValue);
    // §37.43 [ASSUMED]: the top tier of a core bond whose top threshold exceeds the deploy cap (炎 9: two 炎佑, ×1.5 attack,
    // −90 % damage taken) is worth more than one more tier
    if (bond?.isCore && Array.isArray(bond.thresholds) && b.tier === bond.thresholds.length && bond.thresholds[bond.thresholds.length - 1] > ps.deployCap) v += TOP_ABOVE_CAP;
  }
  let blockers = 0;
  let air = 0;
  let healers = 0;
  for (const p of set) { const c = chessRec(m, p.id, ps); if (isBlocker(c)) blockers++; if (hitsFly(c)) air++; if (isHealer(c)) healers++; }
  // [ASSUMED] An owned blocking summon can cover the second contact
  // when the formation still has one full-time ground blocker.
  if (blockers === 1 && ctx.summonBlockerOwners && set.some(piece => ctx.summonBlockerOwners.has(piece.uid))) blockers++;
  // (§37.62 a damage lineup has no blocker or solo healer terms: a Final Assault seldom leaks)
  const damage = ctx.faDps > 0;
  if (ctx.assault) {
    if (ctx.assault.walking && ctx.roles.blockers > 0 && blockers === 0) v -= 18;
    if (healers > 0) v += 18;
  } else if (!damage) v -= Math.max(0, Math.min(2, ctx.roles.blockers) - blockers) * 15;
  if (ctx.fly > 0 && ctx.roles.antiAir > 0 && air === 0) v -= 12;
  v -= Math.max(0, healers - 2) * 10;
  if (m.round >= HEAL_FROM && m.isSolo && !damage) v += Math.min(healers, 1) * HEAL_FIRST + (healers >= 2 && m.round >= 9 ? HEAL_SECOND : 0);
  if (ctx.activeLayerTarget > 0) v += Math.min(80, Math.min(ctx.activeLayerTarget, activatedLayers(bonds)) * 0.25);
  return v;
}

/**
 * Best deployable set of at most `cap` owned chess: greedy seed + swap hill-climbing on lineupScore. §35.62: one swap at
 * a time cannot carry a core bond from 3 to 6 deployed members (every intermediate swap scores lower), so each core bond
 * with enough distinct owned members for a threshold above 3 also seeds a climb from that full threshold; the best
 * climb wins.
 */
function chooseLineup(m, ps, ctx) {
  const gd = ps?.gd || m.gd;
  const all = ps.allChess();
  const cap = Math.min(ps.deployCap, all.length);
  const value = new Map(all.map((p) => [p.uid, pieceValue(m, ps, p, ctx)]));
  const seed = all.slice().sort((a, b) => value.get(b.uid) - value.get(a.uid) || a.uid - b.uid);
  let best = climbLineup(m, ps, ctx, seed.slice(0, cap), seed.slice(cap));
  const planned = ps._botNaturalBonds;
  if (planned?.round === m.round && !planned.pressure) {
    const byBase = new Map();
    for (const p of seed) {
      const base = gd.baseIdOf(p.id);
      if (!byBase.has(base)) byBase.set(base, p);
    }
    const opening = planned.phased && m.round <= 8 ? planned.primary.opening : null;
    const roster = (opening?.board || planned.primary.board).map(id => byBase.get(id)).filter(Boolean);
    const ready = opening ? 2 : Math.max(3, planned.primary.target);
    if (roster.length >= ready && cap >= ready) {
      const used = new Set(roster.slice(0, cap));
      const start = [...used, ...seed.filter(p => !used.has(p))].slice(0, cap);
      const deployed = new Set(start);
      const run = climbLineup(m, ps, ctx, start, seed.filter(p => !deployed.has(p)));
      if (run.score > best.score + 0.5) best = run;
    }
  }
  if (ctx.leaderBondValue) {
    const potential = [];
    const memberOf = new Map(seed.map(p => [p.uid, pieceBonds(gd, p, m.rules)]));
    for (const id of gd.bondIds) {
      const bond = gd.bond(id);
      if (!bond || bond.isCore || botBondUnavailable(m, id, ps) || bond.countsGoldenOnly || bond.countMode !== 'BOARD'
        || !Object.keys(bond.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key))) continue;
      const unique = new Map();
      for (const p of seed) {
        const base = gd.baseIdOf(p.id);
        if (!unique.has(base) && memberOf.get(p.uid).includes(id)) unique.set(base, p);
      }
      const tiers = bond.thresholds.filter(t => t > 1 && t <= Math.min(unique.size, cap));
      if (!tiers.length) continue;
      const n = tiers.at(-1);
      const members = [...unique.values()].slice(0, n);
      const used = new Set(members);
      const start = [...members, ...seed.filter(p => !used.has(p))].slice(0, cap);
      const score = lineupScore(m, ps, start, ctx);
      potential.push({ start, score });
    }
    for (const { start } of potential.sort((a, b) => b.score - a.score).slice(0, 3)) {
      const used = new Set(start);
      const run = climbLineup(m, ps, ctx, start, seed.filter(p => !used.has(p)));
      if (run.score > best.score + 0.5) best = run;
    }
  }
  const effectiveMembership = ps._botEffectiveCoreSeed
    ? new Map(seed.map(piece => [piece.uid, pieceBonds(gd, piece, m.rules)])) : null;
  for (const id of gd.bondIds) {
    const bond = gd.bond(id);
    if (!bond || !bond.isCore || (ctx.lockedCore && id !== ctx.lockedCore)
      || botBondUnavailable(m, id, ps) || !Array.isArray(bond.thresholds)) continue;
    const members = [];
    const bases = new Set();
    for (const p of seed) {
      const base = gd.baseIdOf(p.id);
      const bonds = effectiveMembership?.get(p.uid) ?? chessRec(m, p.id, ps)?.bonds ?? [];
      if (bases.has(base) || !bonds.includes(id)) continue;
      bases.add(base);
      members.push(p);
    }
    // §37.43: harmony adds one to a core with a real member. Also consider
    // a reachable tier within the cap when single swaps cannot get there.
    const top = bond.thresholds[bond.thresholds.length - 1];
    const mani = top > cap || ps._botHarmonyCoreSeed
      ? seed.find(p => (chessRec(m, p.id, ps)?.bonds || []).some(b => gd.bond(b)?.activeType === 'MANI')) : null;
    const contribution = mani ? 1 + Number(pieceBonds(gd, mani, m.rules).includes(id)) : 0;
    const otherMembers = effectiveMembership && mani
      ? members.filter(piece => gd.baseIdOf(piece.id) !== gd.baseIdOf(mani.id)) : members;
    const target = ps._botHarmonyCoreSeed && mani ? bond.thresholds.findLast(threshold => {
      const needed = threshold - contribution;
      return needed >= 1 && needed + 1 <= cap && needed <= otherMembers.length;
    }) : top;
    const need = target - contribution;
    if (mani && need >= 1 && need + 1 <= cap && otherMembers.length >= need) {
      const pick = [mani, ...otherMembers.slice(0, need)];
      const inPick = new Set(pick.map((p) => p.uid));
      const start = pick.concat(seed.filter((p) => !inPick.has(p.uid))).slice(0, cap);
      const used = new Set(start.map((p) => p.uid));
      const run = climbLineup(m, ps, ctx, start, seed.filter((p) => !used.has(p.uid)));
      if (run.score > best.score + 0.5) best = run;
    }
    const t = bond.thresholds.filter((x) => x > (ctx.lockedCore ? 0 : 3) && x <= Math.min(cap, members.length)).pop();
    if (!t) continue;
    const core = new Set(members.slice(0, t).map((p) => p.uid));
    const start = members.slice(0, t).concat(seed.filter((p) => !core.has(p.uid))).slice(0, cap);
    const used = new Set(start.map((p) => p.uid));
    const run = climbLineup(m, ps, ctx, start, seed.filter((p) => !used.has(p.uid)));
    if (run.score > best.score + 0.5) best = run;
  }
  return best;
}

function climbLineup(m, ps, ctx, set0, bench0) {
  let set = set0.slice();
  let bench = bench0.slice();
  let score = lineupScore(m, ps, set, ctx);
  // identical pieces (same chess, same items — a bond can hang on an item pair) score alike: only the first is tried
  const sig = (p) => `${p.id}|${(p.items || []).map((it) => it.id).sort().join('+')}`;
  for (let iter = 0; iter < 12 && bench.length; iter++) {
    let best = null;
    const tried = new Set();
    for (let j = 0; j < bench.length; j++) {
      const sj = sig(bench[j]);
      if (tried.has(sj)) continue;
      tried.add(sj);
      for (let i = 0; i < set.length; i++) {
        if (sig(set[i]) === sj) continue;
        const trial = set.slice();
        trial[i] = bench[j];
        const s = lineupScore(m, ps, trial, ctx);
        if (s > score + 0.5 && (!best || s > best.s || (s === best.s && (i < best.i || (i === best.i && j < best.j))))) best = { i, j, s };
      }
    }
    if (!best) break;
    const out = set[best.i];
    set[best.i] = bench[best.j];
    bench[best.j] = out;
    score = best.s;
  }
  return { set, bench, score };
}

/** buyScore with a fresh context (tests). */
export function buyScoreOf(m, ps, id, policy = null) {
  return buyScore(m, ps, id, context(m, ps, policy));
}

/** Shop / reward score of acquiring one copy of chess `id` (0 = not worth it). */
function buyScore(m, ps, id, ctx) {
  const gd = ps?.gd || m.gd;
  const c = chessRec(m, id, ps);
  if (!c) return 0;
  let s = power(c) * 0.6 + planUnitWeight(m, ps, id, true);
  const hint = ps._botBossRoute?.hint;
  if (hint?.round === m.round && (gd.baseIdOf(id) === hint.base || engineFor(m, c, hint.bond))) s += 5;
  const tr = traitsOf(m, c);
  if (m.round <= 11) s += tr.recurring * 3 + tr.gain * 2 + tr.econ * (m.round <= 7 ? 2 : 0);
  if (m.round < m.gd.bossRound && engineFor(m, c, ctx.focus)) s += ENGINE_BONUS;
  const base = gd.baseIdOf(id);
  if (naturalBondPurchase(m, ps, base, ctx)) s += 7;
  if (!c.isGolden) {
    const copies = ctx.copies.get(base) || 0;
    if (copies > 0) {
      // merge progress: an elite plus the merge's free next-tier reward (MERGE_HIT) — for any pair; a new pair of a
      // non-keeper only while the bench has room for it (cheap tiers: the third copy is hunted with refreshes)
      const keep = ctx.keep.has(base);
      if (copies + 1 >= mergeNeed(m, base)) s += keep ? 40 : 30;
      else s += keep ? 14 : ctx.pairs < MAX_PAIRS && c.tier <= 3 ? 6 : 1;
      // §37.37: an elite engine gains twice the layers in the same board slot — its pair and its merge are worth more
      if (m.round < m.gd.bossRound && engineFor(m, c, ctx.focus)) s += copies + 1 >= mergeNeed(m, base) ? ENGINE_BONUS : ENGINE_BONUS / 2;
    }
  }
  if (!ctx.owned.bases.has(base)) s += bondValue(m, ps, c, ctx.owned, ctx.focus, ctx.second);
  // role needs
  if (isBlocker(c) && ctx.roles.blockers < 2) s += 10;
  if (hitsFly(c) && ctx.fly > 0 && ctx.roles.antiAir < 2) s += 8;
  if (isHealer(c)) s += ctx.roles.healers === 0 && m.round >= 3 ? 14 : ctx.roles.healers >= 2 ? -14 : ctx.roles.healers === 1 && m.round >= 8 ? 4 : -3;
  if (c.attackKind === 'none' && !isHealer(c)) s -= 4;
  if (ctx.model && !isHealer(c)) s += ARMOR_WEIGHT * 0.6 * (armorFit(ctx.model, c) - 0.6);
  s += 0.6 * coveredFiringValue(ps, c, ctx.model);
  if (ps?._botVisibleOperatorDamage) s += 0.6 * visibleOperatorDamageValue(ps, c, ctx.model);
  // the player's own 自选 piece (a slotted slot: its composed record carries diyFor) — AI 托管 of a human with picks
  if (c.diyFor) s += DIY_PIECE_BONUS;
  // [ASSUMED] A soft cooperation weight, not an official rule or a reserved card: leave shared chess to the living
  // teammates whose opening strategy or main core bond needs its faction (teammateBonds) — 18 for tiers 5–6 (PR #407),
  // 12 for tiers 1–4 (#121: a 歌利亚 bot hoarded a 潘格尼尼 player's low-tier <拉特兰>) — unless the own opening strategy
  // needs that bond too. Humans and bots count equally; one penalty however many teammates; an own merge (MERGE_HIT)
  // or a missing blocker / healer still outweighs it.
  if (!c.isGolden && !c.diyFor && planningPool(m, ps).has(base) && c.bonds.some((b) => ctx.mateBonds?.has(b))) {
    s -= c.tier >= 5 ? 18 : 12;
    if (ps._botFreeMinorOverlap && fitsFreeMinorOverlap(m, ps, c, ctx)) s += 6;
  }
  return s + (ctx.policy?.buyBonus(m, ps, id, ctx) || 0);
}

// [ASSUMED] A public max-tier core can leave a new member free as a
// cross-bond recruit, and the remaining cooperation penalty still applies.
function fitsFreeMinorOverlap(m, ps, rec, ctx) {
  const gd = ps.gd || m.gd;
  const own = ctx.lockedCore || ctx.focus;
  const base = gd.baseIdOf(rec.chessId);
  if (!own || !ps.bonds[own]?.active || ctx.owned.bases.has(base) || !m._prepBoardUnits) return false;
  const minor = rec.bonds.find(id => {
    const record = gd.bond(id);
    return record && !record.isCore && record.countMode === 'BOARD' && !record.countsGoldenOnly
      && !botBondUnavailable(m, id, ps) && (ps.bonds[id]?.count || 0) + 1 === thresholdsOf(record)[0]
      && Object.keys(record.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key));
  });
  if (!minor || (ps.deployCount >= ps.deployCap && ![...ps.board.values()].some(piece => {
    if (piece.kind !== 'chess') return false;
    const ids = pieceBonds(gd, piece, m.rules);
    return !ids.includes(own) && !ids.includes(minor);
  }))) return false;
  const mates = m.alivePlayers().filter(mate => mate !== ps).map(mate => ({
    mate, bonds: mate.bondsView(), declared: gd.bandBondIds(mate.bandId),
  }));
  return rec.bonds.filter(id => ctx.mateBonds.has(id)).every(id => {
    const bond = gd.bond(id);
    if (!bond?.isCore) return false;
    const holders = mates.filter(row => row.declared.includes(id) || row.bonds[id]?.active);
    return holders.length > 0 && holders.every(({ mate, bonds }) => bonds[id]?.tier >= thresholdsOf(bond).length
      && !m._prepBoardUnits(mate).some(unit => unit.kind === 'op' && gd.baseIdOf(unit.defId) === base));
  });
}

function naturalBondPurchase(m, ps, base, ctx) {
  const plan = ps._botNaturalBonds;
  if (!plan || plan.round !== m.round || ctx.owned.bases.has(base)) return false;
  if (plan.bridge?.board.includes(base)) return true;
  if (plan.pressure || ps._botBridgePurchasesOnly) return false;
  if (plan.phased && m.round <= 8 && plan.primary.opening?.board.includes(base)) return true;
  if (plan.phased && m.round <= 4) return plan.primary.reserves.includes(base);
  if (plan.primary.board.includes(base)) return !plan.timely || m.round >= 4
    || (planningPool(m, ps).entries.get(base)?.tier || 0) <= 2;
  return m.round < 9 && plan.primary.reserves.includes(base);
}

// [ASSUMED] Evaluate a guaranteed piece of equipment for a legal carrier
// on the current field. For distance effects, count the carrier's actual contact.
function visibleAcquisitionGear(m, ps, rec, ctx) {
  if (!rec || m.round < 3 || m.round >= m.gd.bossRound || !ctx.model?.routes.length) return 0;
  const gd = ps.gd || m.gd;
  let value = 0;
  for (const gid of rec.garrisonIds || []) {
    const trait = gd.garrison(gid);
    if (trait?.eventType !== 'SERVER_GAIN' || trait.effectKey !== 'SERVER_GAIN_EQUIP') continue;
    const item = gd.item(trait.bbStr?.chess);
    if (item?.itemType !== 'EQUIP' || !item.kind?.startsWith('passive')) continue;
    const carrier = itemTarget(m, ps, { id: item.id }, ctx);
    const location = carrier && ps.find(carrier.uid);
    if (location?.area !== 'board') continue;
    const fighter = rangeRec(ps, gd.chess(carrier.id));
    const [r, c] = parseKey(location.key);
    const range = new Set(rangeTiles(fighter, r, c, pieceDir(carrier)));
    for (const buff of item.buffs || []) {
      const bb = buff.bb || {};
      const min = Number(bb.radius) || 0;
      const scale = Number(bb.damage_scale) || 1;
      if (min > 0 && scale > 1 && !isHealer(fighter)) {
        let covered = 0;
        let distant = 0;
        for (const route of ctx.model.routes) {
          if (route.fly && !hitsFly(fighter)) continue;
          for (const key of route.tiles) {
            if (!range.has(key)) continue;
            const [y, x] = parseKey(key);
            covered += route.n;
            if (Math.hypot(r - y, c - x) >= min) distant += route.n;
          }
        }
        if (covered) value += 20 * (scale - 1) * distant / covered;
      }
    }
    const mod = faItemMods(item);
    if (mod && !isHealer(fighter)) value += 14 * (mod.atk + mod.aspd / 100 + mod.resPen / 2 + Number(mod.weak) / 3);
  }
  return Math.min(11, value);
}

// ---------------------------------------------------------------------------------------------------
// field model: where the round's enemies walk / fly over the own board, and an exposure model of a layout

const inRect = (r, c) => r >= FIELD.r0 && r <= FIELD.r1 && c >= 0 && c <= FIELD.c1;

/** Integer tiles along a polyline of [row, col] points (inclusive, consecutive duplicates removed). */
function traceLine(points) {
  const out = [];
  for (let i = 0; i + 1 < points.length; i++) {
    const [r0, c0] = points[i];
    const [r1, c1] = points[i + 1];
    const n = Math.max(1, Math.abs(r1 - r0), Math.abs(c1 - c0));
    for (let k = 0; k <= n; k++) {
      const t = [Math.round(r0 + ((r1 - r0) * k) / n), Math.round(c0 + ((c1 - c0) * k) / n)];
      const last = out[out.length - 1];
      if (!last || last[0] !== t[0] || last[1] !== t[1]) out.push(t);
    }
  }
  return out;
}

/** Boss field → own board: board.js boardTileOf (board rows 9–12 are boss rows 2–5; the right side mirrored). */
const BOSS_MID_COL = 10;
/** Dwell (s) the planner assumes on a leader's first own tiles (several leaders fight from their spawn point). */
const BOSS_DWELL = 30;
/** A leader is modeled as LEADER_WEIGHT enemies of LEADER_HP each (its route draws the damage dealers). */
const LEADER_WEIGHT = 10;
const LEADER_HP = 40000;
/**
 * §37.61 [ASSUMED] Boss candidates on a self-bound leader's body: the 自缚 leaders (content/bosses.js SELF_BOUND — 胄, 管,
 * 昆图斯, 阿利斯泰尔, “萨米的意志”) stand on their spawn tile all fight whatever their route says and are hit anywhere on
 * their body (data hitArea, sim body.js: a 5 × 3 block). The default model walks them down their route after BOSS_DWELL,
 * a leader worth 10 × 40 000 HP that is soon "killed" — most dealers then went to the escorts' road and several never
 * reached the leader. FA_BODY_PLANS more candidates are planned on the body model (`fieldModel(m, ps, true)`): every
 * damage dealer whose range touches the body adds FA_BODY_WEIGHT × its DPS, without saturation (the pool is millions).
 * They go in after the default plan and the default candidates stay: the rehearsal keeps whichever deals more (solo 终极
 * 1–320 with the damage-first boss score: 52.0 → 55.9 %, every leader ≥ 0).
 */
const FA_BODY_PLANS = 1;
const FA_BODY_WEIGHT = 0.005;
/**
 * §37.64 [ASSUMED] A leader's plus-shaped area strike (content/bosses.js PLUS_STRIKE: 阿利斯泰尔's 【王权号令】, 200 % ATK
 * every ~16 s on a random operator within its rangeRadius 3.4 and the four tiles beside it). The body plan packs the
 * dealers side by side next to the body, and one strike killed 2–4 of them at once in every 阿利斯泰尔 loss traced
 * (round61; with no operator able to die there the leader's games gained +14). One more body plan for the default
 * lineup and each damage lineup is spaced: two units side by side where the strike may pick one cost FA_STRIKE_PAIR ×
 * FA_BODY_WEIGHT × their mean DPS (at least STRIKE_DPS_FLOOR each), a non-blocker there FA_STRIKE_SAFE × the same (the
 * ones a hit is likely to kill; blockers survive it). They go in after every other candidate; the boss rehearsal picks.
 */
const FA_STRIKE_PAIR = 1;
const FA_STRIKE_SAFE = 0.5;
const STRIKE_DPS_FLOOR = 150;

/**
 * §37.74 [ASSUMED] The tiles a walking enemy crosses from point to point on the boss field ([r, c] field coordinates):
 * the sim's own flow-field path per leg (sim grid.js findPath, the stage's active crates / platforms / mounds as
 * obstacles — sim groundPaths.js builds its "with devices" paths the same way), or null when a leg has none. A leader
 * that walks a loop of checkpoints (卢西恩 and 铳: their 'patrol' steps) goes this way; straight lines between the
 * checkpoints (traceLine) cut through fences and walls — on every stage 3–7 of the 14 tiles of 卢西恩's modeled loop
 * were off the path he walks, 1–5 of them deployable, where a planned blocker blocks nothing (round 65). Cached per stage.
 */
function bossGroundPath(m, pts) {
  const st = m.stage;
  if (!st || !Array.isArray(st.rows) || pts.length < 2) return null;
  let cache = m._botBossGrid;
  if (!cache || cache.st !== st) {
    const grid = new Grid({ ...st, legend: st.tiles ?? st.legend }, GEO.BOSS_RECT);
    for (const d of Array.isArray(st.devices) ? st.devices : []) {
      if (d && d.active && Array.isArray(d.pos) && ['crate', 'platform', 'mound'].includes(d.role)) grid.setObstacle(d.pos[0], d.pos[1], true, d.role === 'crate' ? 'crate' : undefined);
    }
    cache = m._botBossGrid = { st, grid };
  }
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = cache.grid.findPath(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]);
    if (!p) return null;
    for (const t of p) { const l = out[out.length - 1]; if (!l || l[0] !== t[0] || l[1] !== t[1]) out.push(t); }
  }
  return out;
}

/** The boss-round wave of a player's group and its side ('L' | 'R'), or null (Match.bossGroupOf). */
function bossWaveOf(m, ps) {
  const g = typeof m.bossGroupOf === 'function' ? m.bossGroupOf(ps) : null;
  if (ps?._botPlayerView) return g ? { wave: visibleWave(m, ps, g), side: g.side } : null;
  return g && g.wave ? { wave: g.wave, side: g.side } : null;
}

/**
 * The round's routes over the own board (cached per round): [{ n, fly (air units: flyers, and the 近地悬浮 HOVER_KEYS
 * on their ground path), tiles: ['r,c'…] (gate → objective, own region only, objective tile excluded), tileTime (s per
 * tile), hp }], a tile → [[route, index]] index, and the
 * aggregated ground flow per tile. Built from the wave preview (spawn counts per route, enemy HP / speed with the
 * round's multipliers). Boss rounds (pass `ps`): the player's boss-field template mapped onto the own board (rows −7,
 * the right player's half mirrored; only the routes that end on the player's half), the leader weighted heavily with
 * a dwell on its first tiles so damage dealers reach it; missing data falls back to every ground path from the own
 * gates.
 */
export function fieldModel(m, ps = null, body = false, forecast = null, actualAirRoutes = false, fixedLeader = false) {
  const boss = forecast ?? (m.wave ? null : bossWaveOf(m, ps));
  const publicBountyPressure = !boss && ps?._botPlayerView && ps._botTimedBountyPressure;
  const wave = forecast?.wave ?? (m.wave ? (ps?._botPlayerView ? visibleWave(m, ps, null, publicBountyPressure) : m.wave) : boss?.wave);
  const waveProfile = (ps?._botMixedAirPressure ? '|mixed-air' : '') + (ps?._botModelStealth ? '|stealth' : '')
    + (ps?._botModelStealthTerrain ? '|concealed-terrain' : '') + (ps?._botHitCountFacing ? '|hit-count' : '')
    + (ps?._botReviewHiddenHitCount ? '|boss-hit-count' : '')
    + (ps?._botModelBossEscortBlock ? '|boss-escort-block' : '')
    + (ps?._botExactBossEscortRoutes ? '|boss-escort-path' : '')
    + (ps?._botArmorHitFacing ? '|armor-hit' : '')
    + (ps?._botVisibleRefraction ? '|refraction' : '') + (ps?._botVisibleCharge ? '|charge' : '')
    + (ps?._botVisibleFlightRebirth ? '|flight-rebirth' : '');
  const cacheKey = `${m.round}|${m.stageId}|${wave ? wave.templateId : 'boss'}|${boss ? boss.side : ''}${fixedLeader ? '|fixed' : ''}${waveProfile}`;
  // §37.61 the body model (a boss round only) has its own cache slot: the default model stays cached beside it
  body = !!(body && boss);
  const slot = forecast ? (forecast.side === 'R' ? '_botPathForecastR' : '_botPathForecastL')
    : body ? (fixedLeader ? '_botPathFixedLeader' : '_botPathBody') : actualAirRoutes ? '_botPathAirOnly' : '_botPath';
  const cache = ps?._botPlayerView ? ps : m;
  const publicWave = (ps?._botBountyFieldModel || ps?._botHitCountFacing || ps?._botArmorHitFacing)
    && ps._botPlayerView && !boss ? wave : null;
  if (cache[slot]?.key === cacheKey && (!publicWave || cache[slot].publicWave === publicWave)) return cache[slot];
  const gd = ps?.gd || m.gd;
  const st = m.stage;
  const gpaths = (st && (st.groundPathsWithDevices || st.groundPaths)) || {};
  const routesOut = [];
  const arrivalsByPath = ps?._botSharedPathArrivals && !boss ? new Map() : null;
  const toBoard = boss
    ? ([r, c]) => boardTileOf(boss.side === 'R' ? 'bossR' : 'bossL', r, c)
    : (p) => p;
  const bodyAt = ([r, c], area) => new Set(bodyKeys({ x: c, y: r, hitArea: area, side: 'enemy' }).map(k =>
    tileKey(...toBoard([Math.floor(k / SIM_COLS), k % SIM_COLS]))));
  const pushRoute = (tilesRC, n, fly, hp, speed, dwell = 0, shooters = [], defense = null, bodyArea = null, sharedLeader = false) => {
    const points = tilesRC.map(pos => ({ pos, tile: toBoard(pos) })).filter(({ tile }) => sharedLeader || inRect(...tile));
    if (points.length > 1) points.pop(); // the objective / last tile: an enemy there has already leaked
    if (!points.length) return;
    const tileTime = Math.max(0.4, Math.min(6, 1 / Math.max(0.05, speed * 0.5)));
    routesOut.push({ n, fly, tiles: points.map(({ tile }) => tileKey(...tile)), tileTime, hp: Math.max(100, hp), dwell,
      ...(bodyArea ? { hitTiles: points.map(({ pos }) => bodyAt(pos, bodyArea)) } : {}),
      ...(shooters.length ? { shooters } : {}),
      ...(defense?.size ? { defense: [...defense.values()] } : {}) });
  };
  const routes = wave && Array.isArray(wave.routes) ? wave.routes : [];
  const spawns = publicBountyPressure && wave && ps.bounties?.length
    ? withBounties(gd, m.round, { ...wave, spawns: wave.spawns.filter(spawn => spawn.tag !== 'bounty') }, ps.bounties, ps.playerId)
    : wave && Array.isArray(wave.spawns) ? wave.spawns : [];
  // boss pair templates route to both goals: keep the routes ending on this player's half (mirrored for 'R')
  const ownRoute = (rt) => {
    if (!boss || !Array.isArray(rt.end)) return true;
    const endCol = rt.end[1];
    return boss.side === 'R' ? endCol > BOSS_MID_COL : endCol <= BOSS_MID_COL;
  };
  const mirrorRoute = (rt) => {
    // the right player fights the mirror image of the routes that end on the left goal (its own copy of the leader)
    if (!boss || boss.side !== 'R' || !Array.isArray(rt.end) || rt.end[1] > BOSS_MID_COL) return rt;
    const mc = ([r, c]) => [r, BOSS_MIRROR_COL - c];
    return { ...rt, start: mc(rt.start), end: mc(rt.end), checkpoints: Array.isArray(rt.checkpoints) ? rt.checkpoints.map(mc) : [] };
  };
  const foes = new Map(); // DEF|RES → HP share of the round's enemies (effDps)
  const leadTiles = new Set();
  const strikeTiles = new Set();
  let leaderArmor = null;
  if (routes.length && spawns.length) {
    const per = new Map();
    for (const s of spawns) {
      const e = gd.enemy(s.enemyKey);
      const n = Math.max(1, s.count || 1);
      const isLeader = s.tag === 'boss';
      if (s.tag === 'part') continue;
      const def = e?.stats?.def || 0;
      const traits = e?.talents?.bb;
      const reflection = !boss && ps?._botVisibleRefraction
        ? Math.max(0, Number(traits?.['refracting.magic_resistance'] ?? traits?.['Refracting.magic_resistance']) || 0) : 0;
      // [ASSUMED] Treat the published refraction as active in the rough
      // damage model. Full rehearsal still handles when silence removes it.
      const res = (e?.stats?.res || 0) + reflection;
      if (e && e.stats) {
        const k = `${def}|${res}`;
        foes.set(k, (foes.get(k) || 0) + (isLeader ? LEADER_HP * LEADER_WEIGHT : (e.stats.maxHp || 1000) * n));
        if (isLeader && (ps?._botLeaderHitbox || fixedLeader)) leaderArmor ??= e.stats;
      }
      // the leader counts like LEADER_WEIGHT tough enemies: its huge pool makes damage on it worth a lot everywhere
      const hp = isLeader ? LEADER_HP : ((e && e.stats && e.stats.maxHp) || 1000) * ((s.mods && s.mods.hpMul) || 1);
      let spd = ((e && e.stats && e.stats.moveSpeed) || 1) * ((s.mods && s.mods.speedMul) || 1);
      if (!boss && ps?._botVisibleCharge) {
        const route = routes[s.routeIndex];
        if (route?.motion !== 'FLY' && route?.start && route?.end) {
          const [r0, c0] = route.start, [r1, c1] = route.end;
          spd = visibleChargeSpeed(e, spd, Math.abs(r1 - r0) + Math.abs(c1 - c0));
        }
      }
      const air = HOVER.has(s.enemyKey);
      const minimumEscort = boss && !isLeader && ps?._botModelBossEscortBlock;
      const minimumBlock = !air && (minimumEscort || (!boss && ps?._botVisibleMinimumBlock)) ? visibleMinimumBlock(e) : 1;
      const key = `${s.routeIndex}|${isLeader ? 'boss' : ''}|${air ? 'air' : ''}${minimumBlock > 1 ? '|' + minimumBlock : ''}`;
      const a = per.get(key) || { ri: s.routeIndex, boss: isLeader, air, n: 0, hp: 0, spd: 0, shooters: [],
        minimumBlock,
        defense: !boss && (ps?._botRouteDefense || ps?._botTransitionLaneArmor) ? new Map() : null,
        selfBound: isLeader && SELF_BOUND.includes(s.enemyKey), area: isLeader && e ? normHitArea(e.hitArea) : null,
        strike: isLeader && PLUS_STRIKE.includes(s.enemyKey) ? Number(e?.stats?.rangeRadius) || 0 : 0 };
      a.n += isLeader ? LEADER_WEIGHT : n; a.hp += hp * n; a.spd += spd * n;
      if (!boss && !air && ps?._botVisibleFlightRebirth && visibleFlightRebirth(e)) {
        const rebirth = a.flightRebirth ??= { n: 0, hp: 0, spd: 0 };
        rebirth.n += n;
        rebirth.hp += hp * n;
        rebirth.spd += spd * n;
      }
      if ((!boss && ps?._botHitCountFacing) || (boss && !isLeader && ps?._botReviewHiddenHitCount)) {
        const demand = visibleHitDemand(gd, s.enemyKey, n);
        if (demand.hits) { a.hits = (a.hits || 0) + demand.hits; a.artsHits = (a.artsHits || 0) + demand.artsHits; }
      }
      if (!boss && ps?._botArmorHitFacing && e?.abilities?.some(({ text }) =>
        text === '可以抵挡一次物理或法术伤害' || text === '初始护甲与法抗较高，但每次受到伤害后降低')) {
        a.armorHits = (a.armorHits || 0) + n;
      }
      if (!boss && ps?._botVisibleDeathSplash && visibleDeathSplash(e)) a.deathSplash = (a.deathSplash || 0) + n;
      if (ps?._botModelStealth && !boss && !air && e?.abilities?.some(row => /^隐匿(?:$|[（，、；。])/.test(row.text))) {
        a.stealthHp = (a.stealthHp || 0) + hp * n;
      }
      if (ps?._botHoldAgainstMelee && !boss && !air && routes[s.routeIndex]?.motion !== 'FLY') {
        a.meleeDps = (a.meleeDps || 0) + n * visibleMeleeThreat(s.enemyKey, e, s.mods);
        const attack = ps._botArmorContact ? visibleMeleeAttack(s.enemyKey, e, s.mods) : null;
        if (attack?.hit > 0) (a.meleeAttacks ??= []).push({ ...attack, count: n });
      }
      if (ps?._botArrivalPressure && !boss && !air && routes[s.routeIndex]?.motion !== 'FLY') {
        a.arrivals ??= [];
        for (let i = 0; i < n; i++) a.arrivals.push((s.time || 0) + i * (s.interval || 0));
      } else if (ps?._botMixedAirPressure && !boss) {
        a.mixedArrivals ??= [];
        for (let i = 0; i < n; i++) a.mixedArrivals.push((s.time || 0) + i * (s.interval || 0));
      }
      if (ps?._botRecoveryFormation && !boss && e?.stats?.hpRecoveryPerSec > 0) {
        a.recovery = (a.recovery || 0) + n * e.stats.hpRecoveryPerSec;
      }
      if (a.defense && e?.stats) {
        const key = `${def}|${res}`;
        const group = a.defense.get(key) || { def, res, hp: 0 };
        group.hp += hp * n;
        a.defense.set(key, group);
      }
      if (!boss && (ps?._botWaveFormation || (ps?._botEarlyGuardedContact && ps?._botCompactBackupContact))) {
        if (ps._botExpandedRangedThreat) {
          const threat = (ps._botVisibleAxisThreat ? visibleAxisThreat(e, s.mods) : null)
            || visibleRangedThreat(s.enemyKey, e, s.mods, ps._botTypedRangedContact);
          if (threat) a.shooters.push({ ...threat, count: n });
        } else if (e?.applyWay === 'RANGED' && e.dmgType !== 'heal' && e.dmgType !== 'none'
          && e.stats?.rangeRadius > 0 && e.stats.atk > 0) {
          a.shooters.push({ radius: e.stats.rangeRadius + 0.25, count: n, damage: e.stats.atk / Math.max(1, e.stats.bat || 1) });
        }
      }
      per.set(key, a);
    }
    for (const a of per.values()) {
      let rt = routes[a.ri];
      if (!rt || !Array.isArray(rt.start) || !Array.isArray(rt.end)) continue;
      if (boss && !a.boss && !ownRoute(rt)) continue;
      // The visible boss template has one leader for the whole field.
      // Keep its real side, including tiles a long-range operator can hit across the middle.
      const sharedLeader = !!(boss && a.boss && ps?._botSharedLeaderRoute);
      if (!sharedLeader) rt = mirrorRoute(rt);
      const stationary = a.selfBound || ((ps?._botLeaderHitbox || ps?._botFixedBossAimRepair || fixedLeader) && a.boss && a.area
        && rt.start[0] === rt.end[0] && rt.start[1] === rt.end[1]
        && !rt.checkpoints?.length && rt.steps?.length && rt.steps.every(step => step.t === 'wait'));
      // §37.61 the body model: a self-bound leader is the tiles of its body where it spawns (its route start), on the own
      // board — off-board tiles kept (a range reaches past the deploy area); it walks no route
      if (body && stationary) {
        for (const key of bodyAt(rt.start, a.area)) leadTiles.add(key);
        // §37.64 the own tiles where a plus-shaped strike may pick its target: within rangeRadius of where it stands
        if (a.strike > 0) {
          const [lr, lc] = toBoard(rt.start);
          for (let r = FIELD.r0; r <= FIELD.r1; r++) for (let c = FIELD.c0; c <= FIELD.c1; c++) {
            if ((r - lr) ** 2 + (c - lc) ** 2 <= a.strike ** 2 + 1e-9) strikeTiles.add(tileKey(r, c));
          }
        }
        continue;
      }
      const cnt = a.boss ? 1 : a.n;
      const dwell = a.boss ? BOSS_DWELL : 0;
      const before = routesOut.length;
      const area = ps?._botLeaderHitbox && body && a.boss ? a.area : null;
      let afterRebirth = null;
      if (rt.motion === 'FLY') {
        pushRoute(traceLine([rt.start, ...(Array.isArray(rt.checkpoints) ? rt.checkpoints : []), rt.end]), a.n, true,
          a.hp / cnt, a.spd / cnt, dwell, a.shooters, a.defense, area, sharedLeader);
      } else {
        const key = `${rt.start[0]},${rt.start[1]}->${rt.end[0]},${rt.end[1]}`;
        const cps = boss && Array.isArray(rt.checkpoints) ? rt.checkpoints : [];
        // §37.74 a walking leader's checkpoints joined by the path it walks (bossGroundPath), not by straight lines (a
        // self-bound one never walks them: its candidates are the §37.61 body plans)
        // On `patrol` steps it never reaches the goal: from the last checkpoint it goes back to the first (sim bosses.js patrolLoop).
        const patrol = Array.isArray(rt.steps) && rt.steps.some((st) => st && st.t === 'patrol');
        const walk = boss && (a.boss ? !stationary && (cps.length || ps?._botLeaderHitbox || sharedLeader)
          : ps?._botExactBossEscortRoutes || (ps?._botModelBossEscortBlock && a.minimumBlock > 1));
        const real = walk ? bossGroundPath(m, [rt.start, ...cps, patrol && cps.length ? cps[0] : rt.end]) : null;
        const path = real || (Array.isArray(gpaths[key]) ? gpaths[key] : traceLine([rt.start, ...cps, rt.end]));
        pushRoute(path, a.n, a.air, a.hp / cnt, a.spd / cnt, dwell, a.shooters, a.defense, area, sharedLeader);
        if (a.flightRebirth && path.length > 2) {
          afterRebirth = traceLine([path[Math.floor(path.length / 2)], rt.end]);
        }
      }
      if (routesOut.length > before) {
        if (a.boss) routesOut[before].lead = true;
        if (a.hits) routesOut[before].hitDemand = { hits: a.hits, artsHits: a.artsHits };
        if (a.armorHits) routesOut[before].armorHits = a.armorHits;
        if (a.minimumBlock > 1) routesOut[before].minimumBlock = a.minimumBlock;
        if (a.deathSplash) routesOut[before].deathSplash = a.deathSplash;
        if (a.recovery) routesOut[before].recovery = a.recovery / cnt;
        if (a.stealthHp) routesOut[before].stealth = a.stealthHp / a.hp;
        if (a.meleeDps) routesOut[before].meleeDps = a.meleeDps / cnt;
        if (a.meleeAttacks) routesOut[before].meleeAttacks = a.meleeAttacks;
        if (ps?._botMixedAirPressure) routesOut[before].mixedArrivals = a.arrivals || a.mixedArrivals;
        if (a.arrivals) {
          const route = routesOut[before];
          if (arrivalsByPath) {
            const key = route.tiles.join('|');
            if (ps._botSharedContactPressure) {
              route.contactArrivals = a.arrivals;
              route.pathKey = key;
            }
            const group = arrivalsByPath.get(key) || { routes: [], arrivals: [], batches: [] };
            group.routes.push(route);
            group.arrivals.push(...a.arrivals);
            if (ps._botArrivalAtContact) group.batches.push({ time: route.tileTime, arrivals: a.arrivals });
            arrivalsByPath.set(key, group);
          } else route.peak = peakWaveArrivals(a.arrivals);
        }
        if (!boss && (ps?._botCompactLines || ps?._botTransitionLaneArmor)) {
          routesOut[before].gate = gateOf(rt.start, false);
          routesOut[before].advance = Math.sign(rt.start[1] - rt.end[1]);
        }
        if (afterRebirth) {
          const { n, hp, spd } = a.flightRebirth;
          const next = routesOut.length;
          // [ASSUMED] Keep some anti-air coverage for survivors that
          // transform near the midpoint after taking damage as a statue.
          pushRoute(afterRebirth, n, true, 0.6 * hp / n, spd / n);
          if (routesOut.length > next) {
            routesOut[next].gate = gateOf(rt.start, false);
            routesOut[next].advance = Math.sign(rt.start[1] - rt.end[1]);
          }
        }
      }
    }
  }
  if (arrivalsByPath) {
    for (const { routes, arrivals, batches } of arrivalsByPath.values()) {
      const peak = peakWaveArrivals(arrivals);
      // [ASSUMED] Adjust the published entry clocks using the known walking
      // speeds. Batches that overlap at an entrance can separate by contact.
      const peakAt = batches.length ? routes[0].tiles.map((_tile, step) =>
        peakWaveArrivals(batches.flatMap(batch => batch.arrivals.map(start => start + step * batch.time)))) : null;
      for (const route of routes) {
        route.peak = peak;
        if (peakAt) route.peakAt = peakAt;
      }
    }
  }
  // Keep fallback paths for missing or incomplete previews. A fully known air-only
  // wave does not need a fictional ground route in the layout model.
  const airOnly = (ps?._botActualAirRoutes || actualAirRoutes) && ps?._botPlayerView && !boss && routesOut.length > 0
    && spawns.every(s => s.tag === 'part' || HOVER.has(s.enemyKey) || routes[s.routeIndex]?.motion === 'FLY');
  if (!airOnly && !routesOut.some((r) => !r.fly)) {
    for (const [k, arr] of Object.entries(gpaths)) {
      if (!Array.isArray(arr) || !arr.length) continue;
      const [sr, sc] = String(k).split('->')[0].split(',').map(Number);
      if (!(sr >= FIELD.r0 && sr <= FIELD.r1 && sc <= FIELD.c1)) continue;
      // stage ground paths are in normal-field coordinates: no boss mapping
      const own = arr.filter(([r, c]) => inRect(r, c)).map(([r, c]) => tileKey(r, c));
      if (own.length > 1) own.pop();
      if (own.length) routesOut.push({ n: 3, fly: false, tiles: own, tileTime: 2, hp: 3000, dwell: 0 });
    }
  }
  const index = new Map();
  const ground = new Map();
  routesOut.forEach((rt, ri) => {
    rt.tiles.forEach((k, i) => {
      if (!index.has(k)) index.set(k, []);
      index.get(k).push([ri, i]);
      if (!rt.fly) {
        const e = ground.get(k) || { flow: 0, prog: 0 };
        e.flow += rt.n;
        e.prog = Math.max(e.prog, rt.tiles.length > 1 ? i / (rt.tiles.length - 1) : 1);
        ground.set(k, e);
      }
    });
  });
  const flyTotal = routesOut.filter((r) => r.fly).reduce((s, r) => s + r.n, 0);
  const stealthTerrain = ps?._botModelStealthTerrain && !boss ? new Set([...ground.keys()].filter(key => {
    const [row, col] = parseKey(key);
    const tile = st?.tiles?.[st.rows?.[row]?.[col]];
    return tile?.tileKey === 'tile_duel_grassland' || tile?.tileKey === 'tile_smog';
  })) : null;
  let wsum = 0;
  for (const w of foes.values()) wsum += w;
  const armor = [...foes.entries()].map(([k, w]) => { const [def, res] = k.split('|').map(Number); return { def, res, w: w / wsum }; });
  cache[slot] = { key: cacheKey, routes: routesOut, index, ground, flyTotal, airflow: airflowOf(st, toBoard, boss && boss.side === 'R'), armor, dps: new Map(),
    ...(publicWave && { publicWave }),
    ...(stealthTerrain?.size && { stealthTerrain }),
    lead: leadTiles.size ? { tiles: leadTiles, strike: strikeTiles.size ? strikeTiles : null } : null, leaderArmor };
  return cache[slot];
}

/**
 * 气流 (act2 m01 blowers, sim content/devices.js): own-board tile → { dir, bb } for every tile a (data-)active blower
 * blows over, mapped like the routes (boss rounds: rows −7, the right side mirrored — RIGHT ↔ LEFT). An operator on
 * such a tile facing WITH the flow gets ATK × (1 + blower_s_character[equal].atk), against it [opposite], across it
 * [vertical] (DESIGN §3, research 09 §1.1): the planner scales its DPS accordingly when it picks a direction.
 */
function airflowOf(st, toBoard, mirrored) {
  const out = new Map();
  for (const d of (st && Array.isArray(st.devices) ? st.devices : [])) {
    if (!d || d.role !== 'blower' || d.active === false || d.hidden) continue;
    const bb = (d.skill && d.skill.bb) || {};
    const dir = mirrored ? mirrorDir(normDir(d.dir, 'UP')) : normDir(d.dir, 'UP');
    for (const p of Array.isArray(d.rangeTiles) ? d.rangeTiles : []) {
      if (!Array.isArray(p)) continue;
      const [r, c] = toBoard(p);
      if (inRect(r, c)) out.set(tileKey(r, c), { dir, bb });
    }
  }
  return out;
}

/** ATK factor of an operator standing on `key` facing `dir` in the model's airflow (1 off the flow). */
export function airflowAtkMul(model, key, dir) {
  const f = model && model.airflow instanceof Map ? model.airflow.get(key) : null;
  if (!f) return 1;
  const rel = dir === f.dir ? 'equal' : dir === oppositeDir(f.dir) ? 'opposite' : 'vertical';
  const v = Number(f.bb[`blower_s_character[${rel}].atk`]);
  return Number.isFinite(v) ? Math.max(0, 1 + v) : 1;
}

/** Direction candidates of the planner, in preference order (ties keep the earlier one: RIGHT = toward the gates). */
export const PLAN_DIRS = Object.freeze(['RIGHT', 'UP', 'DOWN', 'LEFT']);

/** Board tile keys covered by a record's range grid standing on (r, c) facing `dir` (grid rotated, DESIGN §3). */
export function rangeTiles(rec, r, c, dir = 'RIGHT') {
  const grid = rec && Array.isArray(rec.rangeGrid) && rec.rangeGrid.length ? rec.rangeGrid : DEFAULT_MELEE_RANGE;
  return grid.map(([dr, dc]) => { const [a, b] = rotateOffset(dr, dc, dir); return tileKey(r + a, c + b); });
}

/**
 * Enemies an attack strikes at once, as a factor on a dealer's DPS (the exposure model gives every unit's DPS to each
 * enemy on a covered tile, so a single-target dealer is overrated in a crowd): 阵法术师 / 轰击术师 strike every enemy in
 * range (sim professions.js rangeAoe, community report E3 after 0.1.0 — the 阵法术师's skill-off pause is the 0.4 of a
 * non-attacker), splash and chain branches a few [ASSUMED values, botbench A/B in BALANCE.md].
 */
const CROWD = Object.freeze({ phalanx: 2, blastcaster: 2, splashcaster: 1.3, aoesniper: 1.3, bombarder: 1.3, chain: 1.4 });
const crowdOf = (rec) => CROWD[rec && rec.subProfessionId] ?? 1;

/** Damage per second of a record (attack / attack interval; healers and non-attackers 0). */
function dpsOf(rec) {
  const st = rec && rec.stats;
  if (!st || isHealer(rec)) return 0;
  const interval = Math.max(0.2, (st.bat || 1) * 100 / Math.max(ASPD_MIN, st.aspd || 100));
  const d = ((st.atk || 0) / interval) * crowdOf(rec);
  return rec.attackKind === 'none' ? d * 0.4 : d;
}

/** Damage per second of a record against one enemy's DEF / RES (one hit mitigated like the sim, attack.js mitigate), at its ATK or `atk`. */
function dpsVs(rec, def, res, atk = rec?.stats?.atk || 0) {
  const st = rec && rec.stats;
  if (!st || isHealer(rec)) return 0;
  const interval = Math.max(0.2, (st.bat || 1) * 100 / Math.max(ASPD_MIN, st.aspd || 100));
  const d = (mitigate(atk, rec.dmgType === 'arts' ? 'arts' : 'phys', { def, res }) / interval) * crowdOf(rec);
  return rec.attackKind === 'none' ? d * 0.4 : d;
}

/**
 * The record a chess fights with for range purposes: its range grid replaced by the one it is deployed with under the
 * player's loadout — a passive 攻击范围扩大 skill, a module's range or 攻击距离 (shared/loadoutRecord.js attackRangeGrid:
 * what the server's summonRange, the deploy wheel and the card use since 0.1.1) — else the record itself. 信仰搅拌机 S3
 * is the exception: the planner uses that skill's own grid and does not grow it (§35.106). Cached per player and loadout.
 */
export function rangeRec(ps, rec) {
  if (!rec || !rec.chessId || typeof ps.loadoutFor !== 'function') return rec;
  const lo = ps.loadoutFor(rec);
  const key = `${rec.chessId}|${lo ? `${lo.skillIndex ?? lo.skill ?? ''}:${lo.moduleId ?? lo.module ?? ''}` : ''}`;
  const cache = ps._botRangeRecs || (ps._botRangeRecs = new Map());
  if (cache.has(key)) return cache.get(key);
  let out = rec;
  try {
    // 0.2.0 补位: a human's not-owned chess (AI 托管) is deployed as its stand-in — that body's range
    const body = typeof ps.fieldRecord === 'function' ? ps.fieldRecord(rec) || rec : rec;
    const resolved = loadoutRecord(body, resolveRecordLoadout(body, lo));
    let g = attackRangeGrid(resolved);
    // 信仰搅拌机 S3 退休前布道 (skchr_rmixer_3). The skill text is 「攻击范围扩大」 without 「被动效果：」, so attackRangeGrid
    // (the deploy overlay, the card and summonRange) keeps the base line. PRTS 备注: 此技能的攻击范围不受「攻击距离」属性影响
    // — SPT-Y's +1 does not grow it (the kit's targeting.noRangeExtend). [ASSUMED] The skill is ammo and is not up for
    // the whole fight; scoring and facing still use this grid for the deployment (#31).
    const sk = resolved && resolved.skill;
    if (sk && sk.skillId === 'skchr_rmixer_3' && Array.isArray(sk.rangeGrid) && sk.rangeGrid.length) g = sk.rangeGrid;
    if (Array.isArray(g) && g.length && JSON.stringify(g) !== JSON.stringify(rec.rangeGrid)) out = Object.freeze({ ...rec, rangeGrid: g });
  } catch { out = rec; }
  cache.set(key, out);
  return out;
}

function bossAttackSkill(ps, rec, explicitRangeChange = false) {
  if (!rec || isHealer(rec)) return null;
  const body = ps.fieldRecord?.(rec) || rec;
  const resolved = loadoutRecord(body, resolveRecordLoadout(body, ps.loadoutFor?.(rec)));
  const skill = resolved.skill;
  const rangeGrid = ps._botEquipmentByRole ? activeSkillRangeGrid(resolved) : skill?.rangeGrid;
  if (!rangeGrid?.length) return null;
  const rangeText = explicitRangeChange ? /攻击(?:范围|距离).{0,5}(?:扩大|增加|改变|变为)/
    : ps._botEquipmentByRole ? /攻击范围|攻击距离/ : /攻击范围/;
  if (!visibleSkillRoles(skill).damage && !rangeText.test(skill.desc || '')) return null;
  // [ASSUMED] Estimate the fraction of the round spent in a different
  // attack range. Instant damage skills contribute only briefly.
  const uptime = skill.duration > 0
    ? Math.min(0.85, skill.duration / (skill.duration + Math.max(1, skill.spCost || 0))) : 0.15;
  return { rangeGrid, uptime };
}

/**
 * DPS of a record against the round's enemies: dpsVs averaged over their DEF / RES weighted by HP (the field model's
 * `armor`; cached per round) — physical dealers lose most of their damage on 重甲 waves, arts dealers on high-RES ones.
 * Without a model (or enemies) the raw dpsOf.
 */
export function effDps(model, rec) {
  if (!rec) return 0;
  if (!model || !Array.isArray(model.armor) || !model.armor.length) return dpsOf(rec);
  // (a 自选 record — one DIY slot id, each player's own operator — is cached per operator and skill)
  const id = rec.diyFor ? `${rec.chessId}@${rec.charId}#${rec.skill?.index ?? ''}` : rec.chessId || rec.tokenId || rec.id || rec.name;
  const cache = model.dps instanceof Map ? model.dps : null;
  if (cache && cache.has(id)) return cache.get(id);
  let v = 0;
  for (const a of model.armor) v += a.w * dpsVs(rec, a.def, a.res);
  if (cache) cache.set(id, v);
  return v;
}

/** Share of a dealer's raw DPS that gets through the round's armour (1 for healers / no enemies). */
function armorFit(model, rec) {
  const raw = dpsOf(rec);
  return raw > 0 ? effDps(model, rec) / raw : 1;
}

/** Tunables of the exposure model (tuned offline against the real simulation, tools/matchrun.mjs sweeps). */
export const LAYOUT_PARAMS = Object.freeze({ hold: 4, kill: 1.5, secondHold: 0.5, healHold: 0.5, roadPenalty: 0.15, spread: 99 });

// [ASSUMED] A ranged recruit's normal attack needs a legal protected tile
// facing enough of the current wave. Keep shield and healer scores independent.
function coveredFiringValue(ps, rec, model, alternate = false) {
  if ((!alternate && !ps?._botCoveredFiringValue) || !model?.routes.length || basePositionClass(rec) !== 'ranged'
    || isHealer(rec) || rec.attackKind === 'none') return 0;
  const cache = model.coveredFiring ??= new Map();
  if (cache.has(rec)) return cache.get(rec);
  const ranged = rangeRec(ps, rec);
  const map = ps.deployMap();
  const tiles = legalTiles(map, placeClass(ps, rec));
  const high = tiles.filter(([r, c]) => map.get(tileKey(r, c)) === 'ranged');
  const safe = high.length ? high : tiles.filter(([r, c]) => !model.ground.has(tileKey(r, c)));
  const total = model.routes.reduce((sum, route) => sum + route.n * route.tileTime * Math.min(3, route.tiles.length), 0);
  let best = 0;
  for (const [row, col] of safe) for (const dir of PLAN_DIRS) {
    const area = new Set(rangeTiles(ranged, row, col, dir));
    const time = model.routes.reduce((sum, route) => {
      if (route.fly && !hitsFly(ranged)) return sum;
      const covered = route.tiles.filter(key => area.has(key)).length;
      return sum + route.n * route.tileTime * covered;
    }, 0);
    best = Math.max(best, time);
  }
  const value = 9 * (Math.min(1, best / Math.max(1, total)) - 0.5);
  cache.set(rec, value);
  return value;
}

// [ASSUMED] The announced boss template constrains both sides' firing positions even before seats are paired.
function campaignBossUptime(m, ps, gd, boss) {
  const templateId = gd.roundCfg(gd.bossRound)?.bossTemplates?.[boss.bossId];
  const template = templateId && gd.wave(templateId);
  const spawn = template?.spawns?.find(s => s.tag === 'boss' && (s.key ?? s.enemyKey) === boss.enemyKey);
  if (!spawn) return () => 1;
  const wave = { templateId, routes: template.routes, spawns: [{ ...spawn, enemyKey: boss.enemyKey }] };
  const profiles = ['L', 'R'].map(side => assaultProfile(m, ps, { side, wave })).filter(Boolean);
  return profiles.length ? rec => profiles.reduce((sum, profile) => sum + profile.uptimeOf(rec), 0) / profiles.length : () => 1;
}

// [ASSUMED] Shrunk correction to predicted boss damage by observable role, from the operator logs for seeds 585–840.
// The direction for each included role repeated on 1229–1484. No weights by operator name.
const BOSS_ROLE_PRIOR = Object.freeze({
  'RANGED|phys|ranged|elite': 1.20,
  'RANGED|phys|ranged|normal': 1.07,
  'MELEE|phys|melee|elite': 1.18,
  'MELEE|phys|melee|normal': 1.12,
  'RANGED|arts|ranged|elite': 0.93,
  'RANGED|arts|ranged|normal': 0.80,
  'MELEE|arts|melee|normal': 0.82,
});
// [ASSUMED] The two observed samples separate contact with a fixed body from damage while following a route.
// Entries store fixed-body and route multipliers, respectively, shrunk toward one.
const BOSS_CONTACT_PRIOR = Object.freeze({
  'RANGED|phys|ranged|elite': [1.10, 1.20],
  'RANGED|phys|ranged|normal': [1.03, 1.07],
  'MELEE|phys|melee|elite': [1.19, 1.07],
  'MELEE|phys|melee|normal': [1.04, 1.13],
  'RANGED|arts|ranged|elite': [0.95, 0.91],
  'RANGED|arts|ranged|normal': [0.83, 0.85],
  'MELEE|arts|melee|normal': [0.88, 0.85],
});

// [ASSUMED] A late-game dealer needs both damage through this leader's armour and a usable line of fire.
function leaderBlockProfile(enemy) {
  const traits = enemy.talents?.bb;
  const moving = traits?.['Huge.enemy_dyjsfg_high_damage_resistance.damage_resistance'];
  const stopped = traits?.['Huge.enemy_dyjsfg_low_damage_resistance.damage_resistance'];
  const shield = enemy.skills?.find(skill => skill.prefabKey === 'ShieldGen')?.bb?.damage_resistance;
  const movingReduction = moving ?? shield;
  const stoppedReduction = stopped ?? 0;
  if (!(movingReduction > stoppedReduction)) return null;
  return {
    capacity: Math.max(1, enemy.stats.blockCnt || 0, traits?.['Overload.block_volume'] || 0),
    movingTaken: 1 - movingReduction,
    heldTaken: 1 - stoppedReduction,
  };
}

function assaultProfile(m, ps, forecast = null, { respectSlots = false, rolePrior = false } = {}) {
  const group = forecast ?? bossWaveOf(m, ps);
  const spawn = group?.wave.spawns?.find(s => s.tag === 'boss');
  const leader = spawn && (ps.gd || m.gd).enemy(spawn.enemyKey);
  if (!leader?.stats) return null;
  const model = fieldModel(m, ps, true, forecast);
  const routes = model.routes.filter(route => route.lead);
  const contact = model.lead?.tiles ?? new Set(routes.flatMap(route =>
    route.hitTiles ? route.hitTiles.flatMap(tiles => [...tiles]) : route.tiles));
  if (!contact.size) return null;
  const air = routes.length > 0 && routes.every(route => route.fly);
  const leaderBlock = ps._botLeaderBlock && !model.lead && !air ? leaderBlockProfile(leader) : null;
  const tiles = forecast ? m.deployMapFor(ps, forecast.side === 'R' ? 'bossR' : 'bossL') : ps.deployMap();
  const bonuses = new Map();
  const uptimes = new Map();
  const shots = new Map();
  const uptimeOf = c => {
    if (uptimes.has(c.chessId)) return uptimes.get(c.chessId);
    const rec = rangeRec(ps, c);
    const skill = ps._botLeaderHitbox ? bossAttackSkill(ps, c) : null;
    let coverage = 0;
    const sites = [];
    if (!isHealer(rec) && (!air || hitsFly(rec))) {
      for (const [r, col] of legalTiles(tiles, placeClass(ps, c))) {
        let best = 0;
        for (const dir of PLAN_DIRS) {
          const normal = rangeTiles(rec, r, col, dir).filter(key => contact.has(key)).length;
          const active = skill ? rangeTiles(skill, r, col, dir).filter(key => contact.has(key)).length : normal;
          best = Math.max(best, skill ? normal * (1 - skill.uptime) + active * skill.uptime : normal);
        }
        if (respectSlots && best > 0) sites.push({ key: tileKey(r, col), hits: best });
        coverage = Math.max(coverage, best);
      }
    }
    const uptime = coverage === 0 ? 0 : model.lead
      ? (ps._botLeaderHitbox ? Math.min(1, coverage) : 1) : Math.min(1, 0.45 + 0.15 * coverage);
    uptimes.set(c.chessId, uptime);
    if (respectSlots) shots.set(c.chessId, sites.sort((a, b) => b.hits - a.hits).map(site => site.key));
    return uptime;
  };
  const unitBonus = c => {
    if (bonuses.has(c.chessId)) return bonuses.get(c.chessId);
    const rec = rangeRec(ps, c);
    const dps = dpsVs(rec, leader.stats.def || 0, leader.stats.res || 0) / crowdOf(rec);
    const role = rolePrior ? [c.position, c.dmgType, c.attackKind, c.isGolden ? 'elite' : 'normal'].join('|') : null;
    const fitted = !role ? 1 : rolePrior === 'contact'
      ? BOSS_CONTACT_PRIOR[role]?.[model.lead ? 0 : 1] ?? 1
      : BOSS_ROLE_PRIOR[role] ?? 1;
    const bonus = Math.min(45, dps * uptimeOf(c) * fitted * 0.04);
    bonuses.set(c.chessId, bonus);
    return bonus;
  };
  const assignShots = set => {
    const attackers = set.flatMap(p => {
      const c = chessRec(m, p.id, ps);
      const weight = c ? unitBonus(c) : 0;
      return weight > 0 ? [{ uid: p.uid, weight, sites: shots.get(c.chessId) }] : [];
    }).sort((a, b) => b.weight - a.weight || a.uid - b.uid);
    const held = new Map();
    const fit = (unit, visited) => {
      for (const key of unit.sites) {
        if (visited.has(key)) continue;
        visited.add(key);
        const occupant = held.get(key);
        if (!occupant || fit(occupant, visited)) {
          held.set(key, unit);
          return true;
        }
      }
      return false;
    };
    // [ASSUMED] Count the reachable damage bonus only once when dealers have to share too few firing tiles.
    const loss = attackers.reduce((sum, unit) => sum + (fit(unit, new Set()) ? 0 : unit.weight * 0.75), 0);
    return { held, loss };
  };
  return {
    walking: !model.lead && !air,
    uptimeOf,
    layout: { ...LAYOUT_PARAMS, body: FA_BODY_WEIGHT, strike: FA_STRIKE_PAIR, strikeSafe: FA_STRIKE_SAFE,
      leaderRouteWeight: 2, leaderHitbox: !!ps._botLeaderHitbox, fixedBossMelee: !!ps._botFixedBossMelee, leaderBlock },
    unitBonus,
    slotLoss: respectSlots ? set => assignShots(set).loss : null,
    firingSlots: respectSlots ? set => new Map([...assignShots(set).held].filter(([, unit]) => unit.sites.length <= 3)) : null,
    leaderContact: contact,
  };
}

/**
 * Exposure model of a layout: every enemy of route ρ spends tileTime on each tile of its route (plus the hold time
 * of blockers standing on it: hold × blockCnt, later blockers on the same route secondHold ×, healer-covered
 * blockers (1 + healHold) ×) and takes the DPS of every unit whose range covers that tile (flyers: anti-air only).
 * Value = Σρ n × (1 − e^(−exposure / (kill × hp))) — the expected enemies killed.
 */
class Layout {
  constructor(model, params) {
    this.model = model;
    this.p = params;
    this.units = []; // { rec, key, dps, air, ground, block, heal, cover: Set }
  }

  value() {
    const { routes } = this.model;
    const p = this.p;
    const cover = new Map(); // key → { g: dps on ground, a: dps on air }
    const healCover = new Map();
    for (const u of this.units) {
      for (const k of u.cover) {
        const e = cover.get(k) || { g: 0, a: 0 };
        if (u.ground) e.g += u.dps;
        if (u.air) e.a += u.dps;
        cover.set(k, e);
        if (u.heal) healCover.set(k, (healCover.get(k) || 0) + 1);
      }
    }
    const blockAt = new Map();
    for (const u of this.units) if (u.block > 0 && this.model.ground.has(u.key)) blockAt.set(u.key, (blockAt.get(u.key) || 0) + u.block);
    const contacts = p.frontline ? new Map(this.units.filter(u => u.frontline != null).map(u => [u.key, u.frontline])) : null;
    let total = 0;
    for (const rt of routes) {
      const leaderBlock = rt.lead && !rt.fly ? p.leaderBlock : null;
      let exp = 0;
      let lastBlock = -Infinity;
      let firstContact = true;
      let leaderHeld = false;
      for (let i = 0; i < rt.tiles.length; i++) {
        const k = rt.tiles[i];
        let t = rt.tileTime + (i < 2 && rt.dwell ? rt.dwell : 0);
        let taken = 1;
        let splashContact = null;
        if (leaderBlock) {
          // [ASSUMED] One coordinated hold on the walking route. Further
          // blocking points only contribute as ordinary backup coverage.
          const block = blockAt.get(k) || 0;
          const held = !leaderHeld && block >= leaderBlock.capacity;
          leaderHeld ||= held;
          if (held && p.leaderContactSplash) splashContact = parseKey(k);
          taken = held ? leaderBlock.heldTaken : leaderBlock.movingTaken;
          t = rt.tileTime + (held ? 3 * p.hold * (1 + p.healHold * Math.min(2, healCover.get(k) || 0)) : 0);
        }
        const role = !rt.fly && firstContact ? contacts?.get(k) : undefined;
        if (role != null) {
          firstContact = false;
          const depth = i / rt.tiles.length;
          const weight = p.rearContact ? 0.55 + 0.65 * depth : 1 - 0.35 * depth;
          total += rt.n * FRONTLINE_VALUE[role] * weight;
          if (role > 0 && p.frontlineCoverage?.size && !p.frontlineCoverage.has(k)) total -= rt.n * (p.uncoveredContact ?? 0.35);
        }
        if (!leaderBlock && !rt.fly && blockAt.has(k)
          && (!p.minimumEscort || (blockAt.get(k) || 0) >= (rt.minimumBlock || 1))) {
          // a blocker right behind another one mostly holds what slipped past; a separate line holds again
          const fresh = i - lastBlock >= p.spread;
          t += p.hold * blockAt.get(k) * (fresh ? 1 : p.secondHold) * (1 + p.healHold * Math.min(2, healCover.get(k) || 0));
          lastBlock = i;
        }
        const c = cover.get(k);
        if (rt.lead && p.leaderHitbox) {
          const targets = rt.hitTiles?.[i] ?? [k];
          for (const u of this.units) {
            if (rt.fly ? !u.air : !u.ground) continue;
            const reach = leaderRangeFraction(u.cover, u.leaderSkill, u.leaderSkillUptime, targets);
            let exposure = 1;
            if (reach > 0 && splashContact && u.key !== k) {
              const [row, col] = parseKey(u.key);
              const dr = row - splashContact[0], dc = col - splashContact[1];
              if (dr * dr + dc * dc <= p.leaderContactSplash ** 2) exposure = 0.4;
            }
            exp += t * taken * u.leaderDps * reach * exposure;
          }
        } else if (c) {
          // [ASSUMED] Innate stealth denies most ordinary attacks until
          // contact. Approximate a brief reveal afterward. The actual
          // rehearsal still resolves stealth, detection and skills.
          if (rt.stealth && (i - lastBlock) * rt.tileTime > 2) taken *= 1 - 0.85 * rt.stealth;
          // [ASSUMED] Prefer contact in or just after concealed terrain.
          // An unblocked ground enemy there normally cannot be targeted.
          if (!rt.fly && this.model.stealthTerrain?.has(k) && !blockAt.has(k)) taken *= 0.15;
          exp += t * taken * (rt.fly ? c.a : c.g);
        }
      }
      const remaining = Math.exp(-exp / (p.kill * rt.hp));
      total += rt.n * (1 - remaining) * (rt.lead ? (p.leaderRouteWeight ?? 1) : 1);
      if (p.laneRisk) total -= p.laneRisk * rt.n * remaining ** 2;
    }
    // §37.61 the body model: a self-bound leader takes the DPS of every dealer whose range touches its body (once each)
    const lead = this.model.lead;
    // §37.74 a hold plan's tiles (where a blinking leader is held, `holdTiles`) take the place of a body
    const bodyTiles = p.holdTiles instanceof Set ? p.holdTiles : lead ? lead.tiles : null;
    if (bodyTiles && p.body > 0) {
      for (const u of this.units) {
        if (!u.ground || !(u.dps > 0)) continue;
        if (p.leaderHitbox) {
          // [ASSUMED] A healer covering a dealer can extend its firing time.
          const support = p.bossHealing && healCover.has(u.key) ? 1.35 : 1;
          total += p.body * support * u.leaderDps * leaderRangeFraction(u.cover, u.leaderSkill, u.leaderSkillUptime, bodyTiles);
          if (p.leaderPartTiles && (!p.flyingArmor || u.air)) {
            const weight = p.flyingArmor ? 0.85 : 0.55;
            const dps = p.flyingArmor
              ? dpsVs(u.rec, p.flyingArmor.def || 0, p.flyingArmor.res || 0) * u.atkMul / crowdOf(u.rec) : u.leaderDps;
            total += p.body * weight * dps * leaderRangeFraction(u.cover, u.leaderSkill, u.leaderSkillUptime, p.leaderPartTiles);
          }
        } else {
          for (const k of u.cover) if (bodyTiles.has(k)) { total += p.body * u.dps; break; }
        }
      }
    }
    if (bodyTiles && p.bossReleaseAllies) {
      // [ASSUMED] A bind can appear on any ally. Reserve attack coverage from
      // other operators so an affected dealer can return to boss damage.
      for (const ally of this.units) {
        let best = 0;
        let backup = 0;
        for (const attacker of this.units) {
          if (attacker === ally || !attacker.ground || !(attacker.dps > 0)) continue;
          const reach = leaderRangeFraction(attacker.cover, attacker.leaderSkill, attacker.leaderSkillUptime, [ally.key]);
          const fire = attacker.dps * reach;
          if (fire > best) {
            backup = best;
            best = fire;
          } else backup = Math.max(backup, fire);
        }
        total += p.body * 0.15 * (best + 0.5 * backup);
      }
    }
    // §37.64 spaced against a plus-shaped strike (lead.strike: where it may pick its target)
    const strike = lead && lead.strike;
    if (strike && p.strike > 0) {
      const U = this.units;
      const dps = (u) => Math.max(u.dps, STRIKE_DPS_FLOOR);
      for (let i = 0; i < U.length; i++) {
        const [ri, ci] = parseKey(U[i].key);
        for (let j = i + 1; j < U.length; j++) {
          if (!strike.has(U[i].key) && !strike.has(U[j].key)) continue;
          const [rj, cj] = parseKey(U[j].key);
          if (Math.abs(ri - rj) + Math.abs(ci - cj) === 1) total -= p.strike * FA_BODY_WEIGHT * (dps(U[i]) + dps(U[j])) / 2;
        }
        if (p.strikeSafe > 0 && !U[i].block && strike.has(U[i].key)) total -= p.strikeSafe * FA_BODY_WEIGHT * dps(U[i]);
      }
    }
    if (p.bossShellTiles?.size) {
      // [ASSUMED] Avoid losing several damage dealers to a shell aimed at
      // the ally with the highest attack. The real preview ranks the plan.
      for (const u of this.units) {
        if (p.bossShellTiles.has(u.key)) total -= 0.3 * FA_BODY_WEIGHT * Math.max(u.dps, STRIKE_DPS_FLOOR);
      }
    }
    if (p.bossDroneTiles?.size) {
      for (const u of this.units) {
        if (!u.air || !(u.leaderDps > 0)) continue;
        const reach = [...p.bossDroneTiles].reduce((covered, key) => covered + leaderRangeFraction(
          u.cover, u.leaderSkill, u.leaderSkillUptime, [key]), 0);
        total += 0.65 * FA_BODY_WEIGHT * u.leaderDps * reach / p.bossDroneTiles.size;
      }
    }
    if (p.linkedBossParts?.length) {
      for (const unit of this.units) {
        if (!unit.ground || !unit.rec.stats) continue;
        let best = 0;
        for (const part of p.linkedBossParts) {
          const reach = leaderRangeFraction(unit.cover, unit.leaderSkill, unit.leaderSkillUptime, [part.key]);
          if (!(reach > 0)) continue;
          const stats = unit.rec.stats;
          let output = dpsVs(unit.rec, part.def, part.res) * unit.atkMul / crowdOf(unit.rec);
          // [ASSUMED] Favor arts against the counter shield and more hits
          // against the hit-count shield. Confirm the result in battle.
          if (part.shield === 'arts' && unit.rec.dmgType !== 'arts') output *= 0.15;
          if (part.shield === 'element') output *= 0.25;
          if (part.shield === 'hits') output += 75 * (stats.aspd || 100) / (100 * (stats.bat || 1));
          best = Math.max(best, reach * output);
        }
        total += FA_BODY_WEIGHT * best;
      }
    }
    if (p.bossChainSpacing) {
      const radius = Number.isFinite(p.bossChainSpacing) ? p.bossChainSpacing : 2.5;
      // [ASSUMED] Keep damage dealers out of short chain jumps where
      // they can still retain coverage on the boss.
      for (const [i, unit] of this.units.entries()) {
        const [row, col] = parseKey(unit.key);
        for (const other of this.units.slice(i + 1)) {
          const [r, c] = parseKey(other.key);
          if ((r - row) ** 2 + (c - col) ** 2 > radius ** 2) continue;
          total -= 0.12 * FA_BODY_WEIGHT * Math.max(unit.dps + other.dps, STRIKE_DPS_FLOOR);
        }
      }
    }
    const columnTiles = p.bossColumnTiles ?? bodyTiles;
    if (p.bossColumnSpread && columnTiles?.size) {
      // [ASSUMED] Spread the guns that can reach the leader across columns
      // while preserving their attack and healing coverage.
      const columns = new Map();
      for (const unit of this.units) {
        const col = parseKey(unit.key)[1];
        const reach = leaderRangeFraction(unit.cover, unit.leaderSkill, unit.leaderSkillUptime, columnTiles);
        const output = (unit.leaderDps || 0) * reach;
        if (output <= 0) continue;
        const other = columns.get(col) || 0;
        total -= 0.4 * p.body * Math.min(other, output);
        columns.set(col, Math.max(other, output));
      }
    }
    // ranged units standing on a road block and get hit: a small penalty per road tile they occupy
    for (const u of this.units) if (!u.block && this.model.ground.has(u.key)) total -= p.roadPenalty * this.model.ground.get(u.key).flow;
    return total;
  }
}

function unitOf(rec, key, r, c, dir = 'RIGHT', model = null) {
  const block = isBlocker(rec) ? Math.max(1, rec.stats?.blockCnt ?? 1) : 0;
  const atkMul = airflowAtkMul(model, key, dir);
  return {
    rec, key, dir, dps: effDps(model, rec) * atkMul, atkMul, air: hitsFly(rec), ground: rec.attackKind !== 'heal' && !isHealer(rec),
    block, heal: isHealer(rec), cover: new Set(rangeTiles(rec, r, c, dir)),
  };
}

function bossWeapon(ps, gd, piece, record, model) {
  const skill = piece.kind === 'chess' ? bossAttackSkill(ps, gd.chess(piece.id)) : null;
  const stats = model.leaderArmor;
  return { dps: stats ? dpsVs(record, stats.def || 0, stats.res || 0) : effDps(model, record), skill };
}

function addBossWeapon(unit, weapon, row, col) {
  unit.leaderDps = weapon.dps * unit.atkMul / crowdOf(unit.rec);
  unit.leaderSkill = weapon.skill ? new Set(rangeTiles(weapon.skill, row, col, unit.dir)) : null;
  unit.leaderSkillUptime = weapon.skill?.uptime || 0;
  return unit;
}

function aimAtFixedLeader(m, ps, pieces, plans, allAttacks = false) {
  const body = fieldModel(m, ps, true).lead?.tiles;
  if (!body) return;
  const gd = ps.gd || m.gd;
  for (const piece of pieces) {
    if (piece.kind !== 'chess') continue;
    const raw = gd.chess(piece.id);
    const record = rangeRec(ps, raw);
    if (!record || (!allAttacks && basePositionClass(record) !== 'melee') || isHealer(record)
      || record.attackKind === 'none' || !record.stats?.atk) continue;
    const skill = bossAttackSkill(ps, raw);
    for (const plan of plans) {
      const key = plan.get(piece.uid);
      if (!key) continue;
      const [row, col] = parseKey(key);
      const reach = dir => leaderRangeFraction(new Set(rangeTiles(record, row, col, dir)),
        skill ? new Set(rangeTiles(skill, row, col, dir)) : null, skill?.uptime || 0, body);
      const current = planDir(plan, piece.uid);
      const currentReach = reach(current);
      if (!allAttacks && currentReach > 0) continue;
      let best = current;
      let bestReach = currentReach;
      for (const dir of PLAN_DIRS) {
        const value = reach(dir);
        if (value <= bestReach) continue;
        bestReach = value;
        best = dir;
      }
      if (best !== current) plan.dirs.set(piece.uid, best);
    }
  }
}

// [ASSUMED] A mobile leader can be covered from the existing tiles by
// aiming at its published path and hitboxes along that path.
function aimAlongLeaderRoute(m, ps, pieces, plan) {
  const model = fieldModel(m, ps, true);
  if (model.lead) return;
  const routes = model.routes.filter(route => route.lead);
  if (!routes.length) return;
  const gd = ps.gd || m.gd;
  for (const piece of pieces) {
    const key = plan.get(piece.uid);
    const raw = gd.chess(piece.id);
    const record = rangeRec(ps, raw);
    if (!key || !record || isHealer(record) || record.attackKind === 'none' || !record.stats?.atk) continue;
    const [row, col] = parseKey(key);
    const skill = bossAttackSkill(ps, raw);
    const reach = dir => {
      const normal = new Set(rangeTiles(record, row, col, dir));
      const active = skill ? new Set(rangeTiles(skill, row, col, dir)) : null;
      return routes.reduce((total, route) => {
        if (route.fly && !hitsFly(record)) return total;
        const exposure = route.tiles.reduce((n, tile, i) => n + leaderRangeFraction(normal, active,
          skill?.uptime || 0, route.hitTiles?.[i] ?? [tile]), 0);
        return total + route.tileTime * exposure;
      }, 0);
    };
    let best = planDir(plan, piece.uid);
    let exposure = reach(best);
    for (const direction of PLAN_DIRS) {
      const candidate = reach(direction);
      if (candidate <= exposure) continue;
      best = direction;
      exposure = candidate;
    }
    plan.dirs.set(piece.uid, best);
  }
}

const FRONTLINE_VALUE = Object.freeze([-0.42, 0.10, 0.20, 0.32]);

export function frontlineBlockCount(piece, rec) {
  if (!rec || rec.flags?.noBlock || rec.flags?.noNewBlock) return 0;
  const base = Math.max(0, Number(rec.stats?.blockCnt) || 0);
  if (base || piece.kind !== 'token') return base;
  // Wolf shadows start on deployment and provide blocking even though
  // the token's base stats list zero. Use the guaranteed first shadow.
  const traits = [...(rec.talents || []), ...Object.values(rec.variants || {}).flatMap(variant => variant.talents || [])];
  const shadow = traits.find(trait => Number(trait.bb?.['vigil_wolf_t_1_enhance[trigger].block_cnt']) > 0);
  return Number(shadow?.bb['vigil_wolf_t_1_enhance[trigger].block_cnt']) || 0;
}

// [ASSUMED] Prioritize replaceable blockers, then defenders, then ground melee.
// Only an actual blocking unit on the enemy's route can serve as first contact.
export function frontlinePriority(piece, rec) {
  if (!frontlineBlockCount(piece, rec)) return 0;
  if (piece.kind === 'token') return 3;
  if (rec.profession === 'TANK') return 2;
  return basePositionClass(rec) === 'melee' && ['WARRIOR', 'SPECIAL', 'PIONEER'].includes(rec.profession) ? 1 : 0;
}

function screenedContact(model, units, key) {
  return (model.index.get(key) || []).every(([ri, index]) => {
    const route = model.routes[ri];
    return route.fly || route.tiles.slice(0, index).some(tile => units.some(unit => unit.key === tile && unit.frontline > 0));
  });
}

function frontlineLayoutProfile(m, ps, plan, byUid, blockingSummons = []) {
  const gd = ps.gd || m.gd;
  const deploy = ps.deployMap();
  const roles = new Map();
  let ranged = 0;
  let high = 0;
  for (const [uid, key] of plan) {
    const piece = byUid.get(uid);
    const rec = piece?.kind === 'token' ? gd.token(piece.id) : piece ? ps.fieldRecord(gd.chess(piece.id)) : null;
    if (piece?.kind === 'chess' && basePositionClass(rec) === 'ranged') {
      ranged++;
      if (deploy.get(key) === 'ranged') high++;
    }
    if (deploy.get(key) === 'melee' && piece && frontlineBlockCount(piece, rec)) {
      roles.set(key, frontlinePriority(piece, rec));
    }
  }
  for (const { key } of blockingSummons) roles.set(key, 3);
  const risk = fieldModel(m, ps).routes.reduce((sum, route) => {
    const first = !route.fly && route.tiles.find(key => roles.has(key));
    return sum + (first && roles.get(first) === 0 ? route.n : 0);
  }, 0);
  return { risk, ranged, high };
}

// [ASSUMED] Keep the number of protected ranged positions, but test whether
// giving a platform to a different damage dealer clears the public wave faster.
function rangedPlatformAlternatives(m, ps, chosen, base) {
  const model = fieldModel(m, ps);
  const deploy = ps.deployMap();
  const ranged = chosen.map(piece => ({ piece, key: base.get(piece.uid), rec: rangeRec(ps, ps.gd.chess(piece.id)) }))
    .filter(row => row.key && basePositionClass(row.rec) === 'ranged');
  const high = ranged.filter(row => deploy.get(row.key) === 'ranged');
  const low = ranged.filter(row => deploy.get(row.key) === 'melee' && !isHealer(row.rec))
    .sort((a, b) => (b.rec.tier || 0) - (a.rec.tier || 0) || (b.piece.items?.length || 0) - (a.piece.items?.length || 0) || a.piece.uid - b.piece.uid)
    .slice(0, 2);
  const estimate = (row, key, dir) => {
    const [r, c] = parseKey(key);
    const cover = rangeTiles(row.rec, r, c, dir);
    if (isHealer(row.rec)) return cover.filter(tile => [...base.values()].includes(tile)).length;
    return cover.reduce((sum, tile) => sum + (model.index.get(tile) || []).reduce((n, [i]) => {
      const route = model.routes[i];
      return n + (route.fly && !hitsFly(row.rec) ? 0 : Math.min(8, route.n) * route.tileTime);
    }, 0), 0) * Math.max(1, effDps(model, row.rec)) / 60;
  };
  const bestAt = (row, key) => PLAN_DIRS.map(dir => ({ dir, value: estimate(row, key, dir) }))
    .sort((a, b) => b.value - a.value)[0];
  const options = [];
  for (const source of low) for (const occupant of high) {
    if (ps._botLegalDeployments && (!ps._legal(source.piece, ...parseKey(occupant.key))
      || !ps._legal(occupant.piece, ...parseKey(source.key)))) continue;
    const moved = bestAt(source, occupant.key);
    const other = bestAt(occupant, source.key);
    if (moved.value <= 0 || other.value <= 0) continue;
    const plan = new LayoutPlan(base);
    for (const [uid, dir] of base.dirs) plan.dirs.set(uid, dir);
    plan.set(source.piece.uid, occupant.key);
    plan.set(occupant.piece.uid, source.key);
    plan.dirs.set(source.piece.uid, moved.dir);
    plan.dirs.set(occupant.piece.uid, other.dir);
    const gain = moved.value + other.value - estimate(source, source.key, planDir(base, source.piece.uid))
      - estimate(occupant, occupant.key, planDir(base, occupant.piece.uid));
    options.push({ plan, gain });
  }
  return options.sort((a, b) => b.gain - a.gain).slice(0, 2).map(row => row.plan);
}

function formationContacts(m, ps, chosen, base) {
  const gd = ps.gd || m.gd;
  const model = fieldModel(m, ps);
  const map = ps.deployMap();
  const occupied = new Map();
  for (const piece of chosen) {
    const key = base.get(piece.uid);
    const record = rangeRec(ps, gd.chess(piece.id));
    if (!key || !record) continue;
    const [r, c] = parseKey(key);
    const unit = unitOf(record, key, r, c, planDir(base, piece.uid), model);
    occupied.set(key, { piece, unit, role: frontlinePriority(piece, record) });
  }
  return { model, map, occupied };
}

function blockerStrength(rec, block) {
  const stats = rec?.stats || {};
  const armor = 1 + Math.max(0, stats.def || 0) / 1200 + Math.max(0, stats.res || 0) / 180;
  return Math.sqrt(Math.max(0, stats.maxHp || 0)) * armor + 14 * block;
}

function blockingRouteLoads(model, deploy, blocksAt) {
  const loads = new Map();
  for (const route of model.routes) {
    if (route.fly) continue;
    const key = route.tiles.find(tile => deploy.get(tile) === 'melee' && blocksAt(tile));
    if (key) loads.set(key, (loads.get(key) || 0) + route.n * route.hp);
  }
  return loads;
}

function reserveContactPlan(reference, lineup, outgoing, incoming, key, dir) {
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  plan.delete(outgoing.uid);
  plan.dirs.delete(outgoing.uid);
  plan.set(incoming.uid, key);
  plan.dirs.set(incoming.uid, dir);
  plan.lineup = new Set(lineup.map(piece => piece.uid));
  plan.swaps = [[outgoing.uid, incoming.uid]];
  plan.guardedContact = true;
  plan.confirmReserveSwap = true;
  return { plan, incoming };
}

// [ASSUMED] Keep both contact points and the backline fixed while testing a
// stronger blocker against the heavier route. The public rehearsal decides
// whether both lanes still hold and the lineup keeps its layers.
function pressureBlockerSwap(m, ps, chosen, base) {
  const typed = ps._botReviewTypedBlockers;
  const mixed = typed === 'mixed';
  const seat = typed ? Object.assign(Object.create(ps), {
    _botPath: null, _botPreciseVisibleWave: true, _botHoldAgainstMelee: true, _botArmorContact: true,
    ...(mixed && { _botWaveFormation: true, _botExpandedRangedThreat: true, _botTypedRangedContact: true }),
  }) : ps;
  const { model, map, occupied } = formationContacts(m, seat, chosen, base);
  const blocksAt = tile => {
    const holder = occupied.get(tile);
    return holder && frontlineBlockCount(holder.piece, holder.unit.rec) > 0;
  };
  const loads = blockingRouteLoads(model, map, blocksAt);
  const contacts = new Map([...loads].filter(([key]) => occupied.get(key).role));
  if (contacts.size < 2) return null;
  const strength = ({ piece, unit }) => blockerStrength(unit.rec, frontlineBlockCount(piece, unit.rec));
  const melee = new Map();
  if (typed) for (const route of model.routes) {
    if (route.fly || !route.meleeAttacks?.length) continue;
    const key = route.tiles.find(tile => map.get(tile) === 'melee' && blocksAt(tile));
    if (key) melee.set(key, [...(melee.get(key) || []), ...route.meleeAttacks]);
  }
  const ranged = new Map();
  if (mixed) for (const key of contacts.keys()) {
    const [r, c] = parseKey(key);
    const shots = model.routes.flatMap(route => {
      if (!route.shooters?.length) return [];
      const stop = route.fly ? -1 : route.tiles.findIndex(tile => map.get(tile) === 'melee' && blocksAt(tile));
      const approach = stop < 0 ? route.tiles : route.tiles.slice(0, stop + 1);
      return route.shooters.flatMap(shot => {
        const exposure = approach.reduce((sum, tile) => {
          const [row, col] = parseKey(tile);
          return sum + visibleShotReach(shot, row - r, col - c);
        }, 0) * route.tileTime;
        return exposure > 0 && shot.hit > 0 ? [{ ...shot, share: Math.min(1, exposure / 5) }] : [];
      });
    });
    if (shots.length) ranged.set(key, shots);
  }
  const contactRisk = ({ unit }, key) => {
    const stats = unit.rec.stats || {};
    const blocked = (melee.get(key) || []).reduce((sum, attack) => sum
      + attack.count * attack.speed * mitigate(attack.hit, attack.damageType, stats) / attack.intervalScale, 0);
    const shot = (ranged.get(key) || []).reduce((sum, attack) => sum
      + attack.count * attack.share * attack.damage * mitigate(attack.hit, attack.damageType, stats) / attack.hit, 0);
    return (blocked + shot) / Math.max(1, stats.maxHp || 0);
  };
  const burden = (front, back) => Math.max(front, back) + 0.35 * (front + back);
  let best = null;
  for (const [heavy, heavyWork] of contacts) {
    const front = occupied.get(heavy);
    for (const [light, lightWork] of contacts) {
      if (typed ? heavy >= light : heavyWork < 1.5 * lightWork) continue;
      const other = occupied.get(light);
      if (front.role !== other.role || !ps._legal(front.piece, ...parseKey(light))
        || !ps._legal(other.piece, ...parseKey(heavy))) continue;
      // [ASSUMED] Compare the published arts and physical pressure separately.
      // Keep the same blocking tiles and let the independent replay judge kills.
      const improvement = typed
        ? burden(contactRisk(front, heavy), contactRisk(other, light))
          - burden(contactRisk(other, heavy), contactRisk(front, light))
        : (heavyWork - lightWork) * (strength(other) - strength(front));
      if (improvement > (best?.improvement ?? (typed ? 0.05 : 0))) best = { heavy, light, front, other, improvement };
    }
  }
  if (!best) return null;
  const { heavy, light, front, other } = best;
  const plan = new LayoutPlan(base);
  plan.dirs = new Map(base.dirs);
  plan.set(front.piece.uid, light);
  plan.set(other.piece.uid, heavy);
  plan.dirs.set(front.piece.uid, planDir(base, other.piece.uid));
  plan.dirs.set(other.piece.uid, planDir(base, front.piece.uid));
  return plan;
}

// [ASSUMED] Replace an exposed first blocker with an already owned defender
// while retaining the same firing line, active tiers, and intended roster.
function lateReserveShield(m, ps, chosen, reference) {
  const { model, map, occupied } = formationContacts(m, ps, chosen, reference);
  const demand = blockingRouteLoads(model, map, tile => {
    const holder = occupied.get(tile);
    return holder && frontlineBlockCount(holder.piece, holder.unit.rec) > 0;
  });
  const [contact] = [...demand].sort((a, b) => b[1] - a[1]);
  const from = contact && occupied.get(contact[0]);
  if (!from || from.piece.kind !== 'chess' || from.role === 0) return null;
  const gd = ps.gd || m.gd;
  const present = new Set(chosen.map(piece => piece.uid));
  const initial = lineupBonds(m, ps, chosen);
  const startingBlock = frontlineBlockCount(from.piece, from.unit.rec);
  const startingStrength = blockerStrength(from.unit.rec, startingBlock);
  let best = null;
  for (const incoming of ps.allChess()) {
    if (present.has(incoming.uid)) continue;
    const rec = rangeRec(ps, gd.chess(incoming.id));
    const block = frontlineBlockCount(incoming, rec);
    if (rec?.profession !== 'TANK' || block < Math.max(3, startingBlock) || !ps._legal(incoming, ...parseKey(contact[0]))) continue;
    const strength = blockerStrength(rec, block);
    if (strength < 1.15 * startingStrength || strength <= (best?.strength || 0)) continue;
    const lineup = chosen.map(piece => piece === from.piece ? incoming : piece);
    const bonds = lineupBonds(m, ps, lineup);
    if (Object.entries(initial).some(([id, bond]) => bond.active && (bonds[id]?.tier || 0) < bond.tier)) continue;
    best = { incoming, lineup, strength };
  }
  return best ? reserveContactPlan(reference, best.lineup, from.piece, best.incoming,
    contact[0], planDir(reference, from.piece.uid)) : null;
}

// [ASSUMED] Try healing the first hold without moving the remaining damage
// dealers. Compare only already-owned units on the same legal high tile.
function lateReserveMedic(m, ps, chosen, reference, core = null, priorities = null) {
  const { model, map, occupied } = formationContacts(m, ps, chosen, reference);
  if ([...occupied.values()].some(({ unit }) => isHealer(unit.rec))) return null;
  const demand = priorities ?? blockingRouteLoads(model, map, tile => {
    const holder = occupied.get(tile);
    return holder && frontlineBlockCount(holder.piece, holder.unit.rec) > 0;
  });
  const contacts = [...demand].filter(([key]) => {
    const { piece, unit } = occupied.get(key);
    return piece.kind === 'chess' && !['unyield', 'musha', 'reaper'].includes(unit.rec.subProfessionId);
  });
  if (!contacts.length) return null;
  const gd = ps.gd || m.gd;
  const present = new Set(chosen.map(piece => piece.uid));
  const active = Object.entries(lineupBonds(m, ps, chosen)).filter(([, bond]) => bond.active);
  let best = null;
  for (const incoming of ps.allChess()) {
    if (present.has(incoming.uid)) continue;
    const rec = rangeRec(ps, gd.chess(incoming.id));
    if (!isHealer(rec) || !rec.stats) continue;
    for (const [key, from] of occupied) {
      if (map.get(key) !== 'ranged' || from.piece.kind !== 'chess') continue;
      const [row, col] = parseKey(key);
      if (!ps._legal(incoming, row, col)) continue;
      const lineup = chosen.map(piece => piece === from.piece ? incoming : piece);
      const bonds = lineupBonds(m, ps, lineup);
      if (active.some(([id, bond]) => (bonds[id]?.tier || 0) < (id === core ? 1 : bond.tier))) continue;
      for (const dir of PLAN_DIRS) {
        const range = new Set(rangeTiles(rec, row, col, dir));
        const load = contacts.reduce((sum, [tile, n]) => sum + (range.has(tile) ? n : 0), 0);
        if (!load) continue;
        const score = load * rec.stats.atk / Math.max(0.1, rec.stats.bat) / (1 + from.unit.dps);
        if (score > (best?.score || 0)) best = { key, from, incoming, lineup, dir, score };
      }
    }
  }
  return best ? reserveContactPlan(reference, best.lineup, best.from.piece, best.incoming, best.key, best.dir) : null;
}

// [ASSUMED] A common blocking tile lets both routes reach the same
// firing line. Leave a second legal step before the goal for a backup.
function sharedLaneContact(m, ps, chosen, reference) {
  const seat = ps._botLabelSharedLanePaths ? Object.assign(Object.create(ps), {
    _botCompactLines: true, _botPreciseVisibleWave: true, _botPath: null,
  }) : ps;
  const model = fieldModel(m, seat);
  const routes = model.routes.filter(route => !route.fly && route.gate && route.n > 0);
  const holders = chosen.flatMap(piece => {
    const rec = chessRec(m, piece.id, ps);
    const block = frontlineBlockCount(piece, rec);
    if (block < 2 || !rec?.stats || basePositionClass(rec) !== 'melee') return [];
    return [{ piece, block, durability: rec.stats.maxHp * (1 + rec.stats.def / 600) }];
  });
  if (!holders.length) return null;
  let best = null;
  for (const [key, role] of ps.deployMap()) {
    if (role !== 'melee' || ps.board.get(key)?.kind === 'token') continue;
    const attacks = routes.flatMap(route => {
      const i = route.tiles.indexOf(key);
      return i > 0 && i < route.tiles.length - 1 ? [{ route, i, load: route.n * route.hp }] : [];
    });
    if (!attacks.some(({ route }) => route.gate === 'upper') || !attacks.some(({ route }) => route.gate === 'lower')) continue;
    const main = attacks.reduce((heavier, route) => route.load > heavier.load ? route : heavier);
    const load = attacks.reduce((sum, entry) => sum + entry.load, 0);
    const remaining = Math.min(...attacks.map(entry => entry.route.tiles.length - entry.i));
    const [row, col] = parseKey(key);
    const [fromRow, fromCol] = parseKey(main.route.tiles[main.i - 1]);
    const dir = fromCol === col ? (fromRow < row ? 'UP' : 'DOWN') : (fromCol < col ? 'LEFT' : 'RIGHT');
    for (const holder of holders) {
      if (attacks.some(({ route }) => (route.minimumBlock || 1) > holder.block) || !ps._legal(holder.piece, row, col)) continue;
      const score = load * holder.durability * (1 + 0.06 * Math.min(6, remaining));
      if (score > (best?.score || 0)) best = { piece: holder.piece, key, dir, score };
    }
  }
  if (!best) return null;
  if (reference.get(best.piece.uid) === best.key && planDir(reference, best.piece.uid) === best.dir) return null;
  const plan = new LayoutPlan([[best.piece.uid, best.key]]);
  plan.dirs.set(best.piece.uid, best.dir);
  return plan;
}

// [ASSUMED] Try a contact point covered by the actual formation. For this
// candidate the ranged pieces keep their tiles and the blocker keeps its role.
function coveredContactAlternative(m, ps, chosen, base, includeSkills = false) {
  const { model, map, occupied } = formationContacts(m, ps, chosen, base);
  const gd = ps.gd || m.gd;
  const damage = new Map();
  for (const { piece, unit } of occupied.values()) {
    if (!unit.ground || isHealer(unit.rec) || basePositionClass(unit.rec) !== 'ranged') continue;
    const skill = includeSkills ? bossAttackSkill(ps, gd.chess(piece.id), true) : null;
    const active = skill ? new Set(rangeTiles(skill, ...parseKey(unit.key), planDir(base, piece.uid))) : null;
    const tiles = active ? new Set([...unit.cover, ...active]) : unit.cover;
    for (const tile of tiles) {
      const fire = active ? unit.dps * leaderRangeFraction(unit.cover, active, skill.uptime, [tile]) : unit.dps;
      damage.set(tile, (damage.get(tile) || 0) + fire);
    }
  }
  if (!damage.size) return null;
  const healers = includeSkills ? [...occupied.values()].filter(({ unit }) => isHealer(unit.rec)) : [];
  const routes = model.routes.filter(route => !route.fly);
  const isBlock = key => map.get(key) === 'melee' && occupied.get(key)?.unit.block > 0;
  const first = routes.map(route => route.tiles.find(isBlock));
  let best = null;
  let gain = 0;
  for (const source of new Set(first)) {
    const holder = occupied.get(source);
    if (!holder?.role) continue;
    for (const [key, contactDps] of damage) {
      if (map.get(key) !== 'melee' || occupied.has(key) || !model.ground.has(key)) continue;
      if (!ps._legal(holder.piece, ...parseKey(key))) continue;
      if (healers.some(({ unit }) => unit.cover.has(source)) && !healers.some(({ unit }) => unit.cover.has(key))) continue;
      const next = routes.map(route => route.tiles.find(tile => tile === key || (tile !== source && isBlock(tile))));
      if (next.some((tile, i) => first[i] === source && tile !== key)) continue;
      if (next.some((tile, i) => first[i] !== source && tile !== first[i])) continue;
      const improvement = routes.reduce((sum, route, i) =>
        sum + (first[i] === source ? route.n * (includeSkills ? route.hp : 1) * (contactDps - (damage.get(source) || 0)) : 0), 0);
      if (improvement > gain) { best = { holder, key }; gain = improvement; }
    }
  }
  if (!best) return null;
  const { piece, unit } = best.holder;
  const [r, c] = parseKey(best.key);
  const facing = PLAN_DIRS.map(dir => ({ dir, hits: rangeTiles(unit.rec, r, c, dir)
    .reduce((sum, tile) => sum + (model.ground.get(tile)?.n || 0), 0) })).sort((a, b) => b.hits - a.hits)[0];
  const plan = new LayoutPlan(base);
  for (const [uid, dir] of base.dirs) plan.dirs.set(uid, dir);
  plan.set(piece.uid, best.key);
  plan.dirs.set(piece.uid, facing.dir);
  return plan;
}

// [ASSUMED] An offensive melee unit can hit the held lane from a side tile.
// Keep the first blockers and all ranged units where they already stand.
function flankingMeleeAlternative(m, ps, chosen, reference) {
  const { model, map, occupied } = formationContacts(m, ps, chosen, reference);
  const contacts = blockingRouteLoads(model, map, tile => {
    const holder = occupied.get(tile);
    return holder && frontlineBlockCount(holder.piece, holder.unit.rec) > 0;
  });
  if (!contacts.size) return null;
  const contactTiles = [...contacts.keys()].map(parseKey);
  const sides = legalTiles(map, 'melee').filter(([r, c]) => {
    const key = tileKey(r, c);
    return !occupied.has(key) && !model.ground.has(key)
      && contactTiles.some(([tr, tc]) => Math.abs(r - tr) + Math.abs(c - tc) <= 2);
  });
  const gd = ps.gd || m.gd;
  let best = null;
  for (const [key, { piece, unit, role }] of occupied) {
    if (role !== 1 || contacts.has(key) || !unit.ground || isHealer(unit.rec)) continue;
    const raw = gd.chess(piece.id);
    if (!raw || basePositionClass(raw) !== 'melee' || positionTraitsOf(m, ps, raw, true).length) continue;
    const skill = bossAttackSkill(ps, raw, true);
    const coverage = (r, c, dir) => {
      const basic = new Set(rangeTiles(unit.rec, r, c, dir));
      const active = skill ? new Set(rangeTiles(skill, r, c, dir)) : null;
      const use = [...contacts].reduce((sum, [tile, load]) => sum
        + load * leaderRangeFraction(basic, active, skill?.uptime || 0, [tile]), 0);
      return use * airflowAtkMul(model, tileKey(r, c), dir);
    };
    const dps = effDps(model, unit.rec);
    const before = coverage(...parseKey(key), planDir(reference, piece.uid));
    for (const [r, c] of sides) {
      if (!ps._legal(piece, r, c)) continue;
      for (const dir of PLAN_DIRS) {
        const gain = dps * (coverage(r, c, dir) - before);
        if (gain > (best?.gain || 0)) best = { uid: piece.uid, key: tileKey(r, c), dir, gain };
      }
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  plan.set(best.uid, best.key);
  plan.dirs.set(best.uid, best.dir);
  return plan;
}

// [ASSUMED] If a placed blocker has no ranged fire, try redirecting one
// shooter from a covered route while keeping that shooter's protection.
function firingContactAlternative(m, ps, chosen, base) {
  const { model, map, occupied } = formationContacts(m, ps, chosen, base);
  const shooters = [...occupied.values()].map(({ piece, unit }) => ({ piece, ...unit }))
    .filter(unit => unit.ground && !isHealer(unit.rec) && basePositionClass(unit.rec) === 'ranged');
  if (!shooters.length) return null;
  const contacts = new Map();
  const isGroundBlocker = key => {
    const holder = occupied.get(key);
    return map.get(key) === 'melee' && holder && frontlineBlockCount(holder.piece, holder.unit.rec) > 0;
  };
  for (const route of model.routes) {
    if (route.fly) continue;
    const key = route.tiles.find(isGroundBlocker);
    if (occupied.get(key)?.role) contacts.set(key, (contacts.get(key) || 0) + route.n);
  }
  const missing = new Map([...contacts].filter(([key]) => !shooters.some(shooter => shooter.cover.has(key))));
  if (!missing.size) return null;
  const protectedTile = key => map.get(key) === 'ranged' || (model.index.get(key) || []).every(([ri, index]) => {
    const route = model.routes[ri];
    return route.fly || route.tiles.slice(0, index).some(tile => isGroundBlocker(tile) && occupied.get(tile).role > 0);
  });
  const uncovered = [...missing];
  let best = null;
  let bestGain = 0;
  for (const shooter of shooters) {
    const cls = map.get(shooter.key) === 'ranged' ? 'high' : 'ranged';
    const sole = [...contacts].filter(([key]) => shooter.cover.has(key)
      && !shooters.some(other => other !== shooter && other.cover.has(key)));
    for (const [r, c] of legalTiles(map, cls)) {
      const key = tileKey(r, c);
      if ((key !== shooter.key && occupied.has(key)) || !protectedTile(key) || !ps._legal(shooter.piece, r, c)) continue;
      for (const dir of PLAN_DIRS) {
        const cover = new Set(rangeTiles(shooter.rec, r, c, dir));
        const gained = uncovered.reduce((sum, [target, n]) => sum + (cover.has(target) ? n : 0), 0);
        if (!gained) continue;
        const lost = sole.reduce((sum, [target, n]) => sum + (cover.has(target) ? 0 : n), 0);
        const gain = shooter.dps * (gained - lost);
        if (gain > bestGain) { best = { uid: shooter.piece.uid, key, dir }; bestGain = gain; }
      }
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(base);
  for (const [uid, dir] of base.dirs) plan.dirs.set(uid, dir);
  plan.set(best.uid, best.key);
  plan.dirs.set(best.uid, best.dir);
  return plan;
}

// [ASSUMED] Let a deployed medic cover the actual blocking tiles before a heavy wave.
function contactHealingAlternative(m, ps, chosen, base, moveMedic = false, targets = null) {
  const { model, map, occupied } = formationContacts(m, ps, chosen, base);
  const healers = [...occupied.values()].filter(({ unit }) => isHealer(unit.rec)
    && unit.rec.subProfessionId !== 'incantationmedic' && map.get(unit.key) === 'ranged');
  if (!healers.length) return null;
  const bleeding = ps._botBleedContactHealing ? new Map() : null;
  if (bleeding) {
    const gd = ps.gd || m.gd;
    for (const row of m.nextEnemiesFor(ps)) {
      if (!row.fly && gd.enemy(row.enemyKey)?.talents?.bb?.['Bleeding.attack@bleeding_damage'] > 0) {
        bleeding.set(row.gate, (bleeding.get(row.gate) || 0) + row.count);
      }
    }
  }
  const contacts = targets || new Map();
  for (const route of targets ? [] : model.routes) {
    if (route.fly || (bleeding && !bleeding.has(route.gate))) continue;
    const key = route.tiles.find(tile => {
      const holder = occupied.get(tile);
      return map.get(tile) === 'melee' && holder
        && frontlineBlockCount(holder.piece, holder.unit.rec) > 0;
    });
    const holder = occupied.get(key);
    if (!holder?.role || ['unyield', 'musha', 'reaper'].includes(holder.unit.rec.subProfessionId)) continue;
    const pressure = bleeding ? Math.min(route.n, bleeding.get(route.gate))
      : ps._botLateContactTriage ? route.n * route.hp : route.n;
    contacts.set(key, (contacts.get(key) || 0) + pressure);
  }
  const uncovered = [...contacts].filter(([key]) => !healers.some(({ unit }) => unit.cover.has(key)));
  if (!uncovered.length) return null;
  const sparePlatforms = moveMedic ? [...map].filter(([key, cls]) =>
    cls === 'ranged' && !occupied.has(key)).map(([key]) => key) : [];
  let best = null;
  let bestGain = 0;
  for (const { piece, unit } of healers) {
    const covered = [...contacts.keys()].filter(tile => unit.cover.has(tile));
    for (const key of [unit.key, ...sparePlatforms]) {
      const [row, col] = parseKey(key);
      if (key !== unit.key && !ps._legal(piece, row, col)) continue;
      for (const dir of PLAN_DIRS) {
        if (key === unit.key && dir === planDir(base, piece.uid)) continue;
        const range = new Set(rangeTiles(unit.rec, row, col, dir));
        if (covered.some(tile => !range.has(tile))) continue;
        const gain = uncovered.reduce((sum, [tile, n]) => sum + (range.has(tile) ? n : 0), 0);
        if (gain > bestGain) { bestGain = gain; best = { uid: piece.uid, key, dir }; }
      }
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(base);
  for (const [uid, dir] of base.dirs) plan.dirs.set(uid, dir);
  plan.set(best.uid, best.key);
  plan.dirs.set(best.uid, best.dir);
  return plan;
}

// [ASSUMED] Compare a firing direction that uses the selected skill's visible
// range. The rehearsal evaluates actual timing and any allowed high-ground move.
function skillFacingAlternative(m, ps, chosen, base, {
  focusContact = false, actualRange = false, heavyGate = false, targetGate = null, paired = false, escortOnly = false,
  airPressure = false, airRelocate = false,
} = {}) {
  const gd = ps.gd || m.gd;
  const seat = heavyGate || targetGate ? Object.assign(Object.create(ps), { _botPath: null, _botCompactLines: true }) : ps;
  const model = fieldModel(m, seat);
  const contact = focusContact ? formationContacts(m, seat, chosen, base).occupied : null;
  const claimed = airRelocate ? new Set([...base.values(), ...(base.summonMoves ?? []).map(move => move.key)]) : null;
  const placement = claimed ? ps.deployMap() : null;
  const openPlatforms = placement ? [...placement].filter(([key, type]) =>
    type === 'ranged' && !claimed.has(key)).map(([key]) => key) : [];
  let primaryGate = targetGate;
  if (heavyGate && !primaryGate) {
    const load = new Map();
    for (const route of model.routes) if (!route.fly && route.gate) {
      load.set(route.gate, (load.get(route.gate) || 0) + route.n * route.hp);
    }
    const [first, second] = [...load].sort((a, b) => b[1] - a[1]);
    if (!second || first[1] < 1.5 * second[1]) return null;
    primaryGate = first[0];
  }
  const stops = contact ? model.routes.map(route => route.fly ? -1 : route.tiles.findIndex(key => {
    const slot = contact.get(key);
    return slot && frontlineBlockCount(slot.piece, slot.unit.rec) > 0;
  })) : null;
  const plan = new LayoutPlan(base);
  for (const [uid, dir] of base.dirs) plan.dirs.set(uid, dir);
  let changed = false;
  const turns = [];
  for (const piece of chosen) {
    const key = base.get(piece.uid);
    const raw = gd.chess(piece.id);
    const rec = rangeRec(ps, raw);
    if (!key || basePositionClass(rec) !== 'ranged' || isHealer(rec)) continue;
    if (actualRange && positionTraitsOf(m, ps, raw, true).length) continue;
    if (airPressure && !hitsFly(rec)) continue;
    const body = ps.fieldRecord(raw) || raw;
    const skill = actualRange ? null : loadoutRecord(body, resolveRecordLoadout(body, ps.loadoutFor(raw)))?.skill;
    const range = actualRange ? bossAttackSkill(ps, raw, true) : skill?.rangeGrid?.length && skill.duration > 0
      ? { rangeGrid: skill.rangeGrid, uptime: skill.duration / (skill.duration + (skill.spCost || 0)) } : null;
    if (!range && !primaryGate && !escortOnly && !airPressure) continue;
    const active = range ? { ...rec, rangeGrid: range.rangeGrid } : rec;
    const share = range ? Math.max(0.15, Math.min(0.65, range.uptime)) : 0;
    const coverValue = (record, at, dir, primaryOnly) => rangeTiles(record, ...at, dir).reduce((sum, tile) => sum
      + (model.index.get(tile) || []).reduce((count, [ri, distance]) => {
        const route = model.routes[ri];
        if (escortOnly && route.lead) return count;
        if (route.fly && !hitsFly(rec)) return count;
        if (primaryGate && (route.gate === primaryGate && !route.fly) !== primaryOnly) return count;
        if (airPressure && route.fly !== primaryOnly) return count;
        const stop = stops?.[ri] ?? -1;
        if (stop >= 0 && distance > stop) return count;
        // [ASSUMED] A blocked tile and its incoming neighbor retain more
        // enemies within a ranged operator's selected attack skill.
        return count + route.n * route.tileTime * (stop >= 0 && distance >= stop - 1 ? 2 : 1);
      }, 0), 0);
    const score = (at, dir, primaryOnly = true) => (1 - share) * coverValue(rec, at, dir, primaryOnly)
      + share * coverValue(active, at, dir, primaryOnly);
    const originalDirection = planDir(base, piece.uid);
    const origin = parseKey(key);
    const initial = score(origin, originalDirection);
    const secondary = primaryGate || airPressure ? score(origin, originalDirection, false) : 0;
    let direction = originalDirection;
    let target = key;
    let value = initial;
    const sites = placement?.get(key) === 'ranged' ? [key, ...openPlatforms] : [key];
    for (const at of sites) {
      const coords = at === key ? origin : parseKey(at);
      if (at !== key && !ps._legal(piece, ...coords)) continue;
      for (const dir of PLAN_DIRS) {
        const extra = score(coords, dir);
        if ((primaryGate || airPressure) && score(coords, dir, false) < secondary) continue;
        if (extra > value) { direction = dir; value = extra; target = at; }
      }
    }
    if (direction === originalDirection && target === key) continue;
    if (actualRange) {
      const gain = (value - initial) * effDps(model, rec);
      if (gain > 0) turns.push({ uid: piece.uid, direction, gain, target });
    } else {
      plan.dirs.set(piece.uid, direction);
      changed = true;
    }
  }
  if (paired && turns.length < 2) return null;
  turns.sort((a, b) => b.gain - a.gain);
  for (const { uid, direction, target } of turns.slice(0, paired ? 2 : 1)) {
    if (target !== base.get(uid)) plan.set(uid, target);
    plan.dirs.set(uid, direction);
  }
  return changed || turns.length ? plan : null;
}

// [ASSUMED] If a ranged unit would make first contact on the ground, look
// for an existing frontline unit that can legally screen it without a roster change.
function frontlineScreenAlternative(m, ps, chosen, base) {
  const { model, map, occupied } = formationContacts(m, ps, chosen, base);
  const byUid = new Map(chosen.map(piece => [piece.uid, piece]));
  const initial = frontlineLayoutProfile(m, ps, base, byUid);
  if (!initial.risk) return null;
  const firstTiles = new Set(model.routes.filter(route => !route.fly).map(route => route.tiles.find(key => {
    const slot = occupied.get(key);
    return map.get(key) === 'melee' && slot && frontlineBlockCount(slot.piece, slot.unit.rec) > 0;
  })));
  let screened = null;
  let score = -Infinity;
  for (const exposed of firstTiles) {
    const shooter = occupied.get(exposed);
    if (!shooter || shooter.role || basePositionClass(shooter.unit.rec) !== 'ranged') continue;
    const front = parseKey(exposed);
    for (const [key, guard] of occupied) {
      if (!guard.role || map.get(key) !== 'melee') continue;
      const rear = parseKey(key);
      if (!ps._legal(guard.piece, ...front) || !ps._legal(shooter.piece, ...rear)) continue;
      const routeCoverage = dir => rangeTiles(shooter.unit.rec, ...rear, dir).reduce((sum, tile) => {
        if (isHealer(shooter.unit.rec)) return sum + Number(tile !== key && occupied.has(tile));
        return sum + (model.index.get(tile) || []).reduce((n, [ri]) => {
          const route = model.routes[ri];
          return n + (route.fly && !hitsFly(shooter.unit.rec) ? 0 : route.n);
        }, 0);
      }, 0);
      const aim = PLAN_DIRS.map(dir => ({ dir, weight: routeCoverage(dir) })).sort((a, b) => b.weight - a.weight)[0];
      if (!aim.weight) continue;
      const plan = new LayoutPlan(base);
      for (const [uid, dir] of base.dirs) plan.dirs.set(uid, dir);
      plan.set(guard.piece.uid, exposed);
      plan.set(shooter.piece.uid, key);
      plan.dirs.set(guard.piece.uid, planDir(base, shooter.piece.uid));
      plan.dirs.set(shooter.piece.uid, aim.dir);
      const { risk } = frontlineLayoutProfile(m, ps, plan, byUid);
      const value = (initial.risk - risk) * 1000 + guard.role * 20 + aim.weight;
      if (risk < initial.risk && value > score) { screened = plan; score = value; }
    }
  }
  return screened;
}

// A frontline tile is only useful while the selected damage dealers can
// actually hit the enemies it holds. Use visible terrain and attack ranges.
function rangedContactCoverage(ps, pieces, positions, canSupport = null) {
  const covered = new Set();
  for (const piece of pieces) {
    if (piece.kind !== 'chess') continue;
    const record = rangeRec(ps, ps.gd.chess(piece.id));
    if (!record || basePositionClass(record) !== 'ranged' || isHealer(record) || record.attackKind === 'none') continue;
    for (const [row, col, dir] of positions(piece)) {
      const source = tileKey(row, col);
      for (const key of rangeTiles(record, row, col, dir)) {
        if (!canSupport || canSupport(source, key)) covered.add(key);
      }
    }
  }
  return covered;
}

/** A layout plan: Map uid → tile key, plus `dirs`: Map uid → direction (UP|RIGHT|DOWN|LEFT). */
export class LayoutPlan extends Map {
  constructor(entries) { super(entries); this.dirs = new Map(); }
  /** The planned direction of a piece (RIGHT when unplanned). */
  dirOf(uid) { return this.dirs.get(uid) ?? 'RIGHT'; }
}

/** Every incoming ground route needs one ally covering both this tile and its preceding blocking contact (#452).
 * Different routes may use different allies; healing never counts as damage support. */
function supportedContact(model, units, key, self = null) {
  return (model.index.get(key) || []).every(([ri, i]) => {
    const rt = model.routes[ri];
    return rt.fly || units.some((ally) => ally !== self && ally.ground && ally.dps > 0
      && ally.cover.has(key) && ally.cover.has(rt.tiles[Math.max(0, i - 1)]));
  });
}

/**
 * Plan tiles and directions for `pieces` (chess or token pieces with `id`): blockers first, then damage dealers by
 * DPS, then healers and the rest; each takes the legal free (tile, direction) with the best marginal layout value
 * (directions in PLAN_DIRS order, a direction whose rotated range equals an earlier one's is skipped; one rng draw per
 * tile breaks ties between tiles). Returns a LayoutPlan (Map uid → key, `.dirs` uid → dir).
 * @param {import('./Match.js').Match} m
 * @param {import('./PlayerState.js').PlayerState} ps
 */
export function planLayout(m, ps, pieces, params = LAYOUT_PARAMS, opts = {}) {
  return runSteps(planLayoutSteps(m, ps, pieces, params, opts));
}

/** planLayout as a step generator: yields after each placed piece (Match slices a bot's prep, see botPrepBeginSteps). */
export function* planLayoutSteps(m, ps, pieces, params = LAYOUT_PARAMS, { occupied = new Set(), recOf = null, measure = false, fixed = null } = {}) {
  const model = fieldModel(m, ps, params.body > 0, null, !!params.actualAirRoutes, !!params.fixedLeader);
  let map = ps.deployMap();
  if (ps._botLegalDeployments) {
    const chests = (ps.commandMarks || []).filter(mark => mark?.enemyId === 'enemy_9038_achest'
      && (mark.persistent || mark.round === m.round));
    if (chests.length) {
      // The visible chest occupies its tile until an enemy touches it.
      map = new Map(map);
      for (const mark of chests) map.delete(tileKey(mark.row, mark.col));
    }
  }
  const pgd = ps.gd || m.gd;
  const rec = recOf || ((p) => (p.kind === 'token' ? pgd.token(p.id) : rangeRec(ps, pgd.chess(p.id))));
  const frontline = !!ps._botFrontlinePriority && !!m.wave;
  const highGround = frontline && !!ps._botRangedHighGround;
  let frontlineCoverage = null;
  if (highGround && ps._botScreenedContacts) {
    if (pieces.every(piece => piece.kind === 'token')) {
      const positions = new Map([...ps.board].map(([key, piece]) => [piece.uid, [...parseKey(key), pieceDir(piece)]]));
      frontlineCoverage = rangedContactCoverage(ps, ps.board.values(), piece => [positions.get(piece.uid)]);
    } else if (fixed?.size) {
      const points = pieces.filter(piece => fixed.has(piece.uid));
      frontlineCoverage = rangedContactCoverage(ps, points, piece =>
        [[...parseKey(fixed.get(piece.uid)), planDir(fixed, piece.uid)]]);
    } else {
      const high = legalTiles(map, 'high').filter(([row, col]) => !occupied.has(tileKey(row, col)));
      if (params.groundContact || (ps._botGroundFireSupport && !high.length)) {
        // [ASSUMED] High tiles, off-road shooters and shooters behind the
        // blocker on its route can support the blocking point.
        const positions = legalTiles(map, 'ranged').filter(([row, col]) => !occupied.has(tileKey(row, col)))
          .flatMap(([row, col]) => PLAN_DIRS.map(dir => [row, col, dir]));
        const groundRoutes = new Map([...model.index].map(([key, entries]) =>
          [key, entries.filter(([ri]) => !model.routes[ri].fly)]));
        const support = (source, target) => {
          const targets = groundRoutes.get(target) || [];
          const sources = groundRoutes.get(source) || [];
          return targets.length && (map.get(source) === 'ranged' || !sources.length || targets.some(([ri, index]) =>
            sources.some(([other, behind]) => other === ri && behind > index)));
        };
        frontlineCoverage = rangedContactCoverage(ps, pieces, () => positions, support);
      } else {
        const positions = high.flatMap(([row, col]) => PLAN_DIRS.map(dir => [row, col, dir]));
        frontlineCoverage = rangedContactCoverage(ps, pieces, () => positions);
      }
    }
  }
  const layout = new Layout(model, frontline ? { ...params, frontline: true, frontlineCoverage } : params);
  const bossWeapons = params.leaderHitbox
    ? new Map(pieces.map(piece => [piece.uid, bossWeapon(ps, pgd, piece, rec(piece), model)])) : null;
  const priorities = frontline ? new Map(pieces.map(piece => [piece.uid, frontlinePriority(piece, rec(piece))])) : null;
  const blocks = frontline ? new Map(pieces.map(piece => [piece.uid, frontlineBlockCount(piece, rec(piece))])) : null;
  const rank = (p) => {
    const r = rec(p);
    if (!frontline) {
      if (params.leaderBlock && r?.profession === 'TANK' && isBlocker(r)) return -1;
      return isBlocker(r) ? 0 : isHealer(r) ? 2 : 1;
    }
    return isHealer(r) ? 4 : highGround && basePositionClass(r) === 'ranged' ? 3 : 3 - priorities.get(p.uid);
  };
  const makeUnit = (piece, record, key, row, col, direction) => {
    const unit = unitOf(record, key, row, col, direction, model);
    const weapon = bossWeapons?.get(piece.uid);
    if (weapon) addBossWeapon(unit, weapon, row, col);
    if (params.leaderBlock) unit.block = map.get(key) === 'melee' ? frontlineBlockCount(piece, record) : 0;
    if (frontline) {
      const block = blocks.get(piece.uid);
      const onRoute = map.get(key) === 'melee' && model.ground.has(key) && block > 0;
      if (onRoute) unit.frontline = priorities.get(piece.uid);
      unit.block = onRoute && unit.frontline > 0 ? block : 0;
    }
    return unit;
  };
  const placementPower = p => {
    const r = rec(p);
    const previous = params.placementRoleScores?.get(p.uid) || 0;
    if (frontline && params.durableFrontline && priorities.get(p.uid) > 0 && basePositionClass(r) === 'melee') {
      return blockerStrength(r, blocks.get(p.uid)) + dpsOf(r) / 16;
    }
    if (highGround && ps._botHighGroundCarry && p.kind === 'chess' && basePositionClass(r) === 'ranged' && !isHealer(r)) {
      // [ASSUMED] When platforms are scarce, protect the strongest invested
      // ranged unit before support operators with similar normal-attack DPS.
      return effDps(model, r) + 35 * (r?.tier || 0) + 18 * (p.items?.length || 0);
    }
    return isHealer(r) ? previous : dpsOf(r) * (1 + previous / 26);
  };
  // [ASSUMED] Boss rounds place wider healing ranges first (#315). The last arrangement still rehearses.
  const order = pieces.filter(piece => !fixed?.has(piece.uid)).sort((a, b) => rank(a) - rank(b) || placementPower(b) - placementPower(a)
    || (!m.wave && isHealer(rec(a)) ? (rec(b)?.rangeGrid?.length || 0) - (rec(a)?.rangeGrid?.length || 0) : 0) || a.uid - b.uid);
  const taken = new Set(occupied);
  const out = new LayoutPlan();
  if (fixed?.size) {
    for (const piece of pieces) {
      const key = fixed.get(piece.uid);
      if (!key) continue;
      const direction = planDir(fixed, piece.uid);
      const [row, col] = parseKey(key);
      taken.add(key);
      out.set(piece.uid, key);
      out.dirs.set(piece.uid, direction);
      layout.units.push(makeUnit(piece, rec(piece), key, row, col, direction));
    }
  }
  for (const p of order) {
    const r0 = rec(p);
    if (!r0) continue;
    let best = null;
    let bestV = -Infinity;
    // [ASSUMED] A melee damage dealer with a reachable stationary leader
    // should not be assigned an escort-only tile or facing.
    const reachMeleeBoss = params.fixedBossMelee && p.kind === 'chess' && basePositionClass(r0) === 'melee';
    const reachWithToken = params.fixedBossToken && p.kind === 'token';
    const requireLeaderReach = model.lead && (reachMeleeBoss || reachWithToken)
      && !isHealer(r0) && r0.attackKind !== 'none' && r0.stats?.atk > 0;
    let bestLeaderReach = null;
    let bestLeaderValue = -Infinity;
    // a "只能部署在召唤者攻击范围内" summon (伺夜's 狼群, 缪尔赛思's 流形): only the tiles of its owner's range
    const within = p.kind === 'token' && typeof ps.summonRange === 'function' ? ps.summonRange(p) : null;
    // and an outside-bound one (凯尔希·思衡托's 战术锚点): never a tile of its owner's range
    const without = p.kind === 'token' && typeof ps.summonExcluded === 'function' ? ps.summonExcluded(p) : null;
    // ground tiles for a MELEE blocker. placeClass 'all' on a MELEE record is a chess whose trait reads 「可以放置于远程位」
    // (歌蕾蒂娅, 崖心, 见行者, any module): it may stand on a 高台, and when one of those tiles covers the enemy road it is
    // planned there even with the ground free (owner 2026-10-04: the bot uses the 高台; 2026-10-05: every such chess).
    const cls = p.kind === 'token' ? positionClass(r0) : placeClass(ps, pgd.chess(p.id) || r0);
    const prefersGround = highGround && cls === 'all' && basePositionClass(r0) === 'melee';
    const preferHigh = !prefersGround && cls === 'all' && basePositionClass(r0) === 'melee';
    const rangedHigh = highGround && p.kind === 'chess' && basePositionClass(r0) === 'ranged';
    const protectOutput = rangedHigh || (frontline && priorities.get(p.uid) === 0 && r0.stats?.blockCnt > 0 && !isHealer(r0));
    let bestHigh = null;
    let bestHighV = -Infinity;
    // a blocker whose range is its own tile only (range 0-1: 角峰, 古米, 泡泡, 折桠, 菲莱, 蛇屠箱, 塞雷娅, 余) neither blocks nor
    // hits anything off the enemy road — the official range "0-1" (excel range_table) is the one grid (0,0) — so a free road tile
    // comes first (the kill estimate saturates in a full layout and then cannot tell the tiles apart)
    const preferRoad = isBlocker(r0) && r0.rangeGrid?.length === 1 && r0.rangeGrid[0].every((v) => v === 0);
    let bestRoad = null;
    let bestRoadV = -Infinity;
    // [ASSUMED] A blocking medic prefers off-road tiles, then supported road tiles, with a legal fallback (#577/#315).
    const needsSupport = isHealer(r0) && (r0.stats?.blockCnt ?? 1) > 0;
    let bestSafe = null;
    let bestSafety = 0;
    let bestSafeV = -Infinity;
    let safeFallback = null;
    let fallbackSafety = 0;
    let fallbackValue = -Infinity;
    let bestHealing = -Infinity;
    let bestNoise = -Infinity;
    const healed = new Set(layout.units.filter((u) => u.heal).flatMap((u) => [...u.cover]));
    for (const [r, c] of legalTiles(map, cls)) {
      const k = tileKey(r, c);
      if (taken.has(k) || (within && !within.has(k)) || (without && without.has(k))) continue;
      const noise = measure ? 0 : m.rngBots() * 1e-6;
      const offRoute = !model.ground.has(k) || (frontline && map.get(k) !== 'melee');
      const safety = rangedHigh && map.get(k) === 'ranged' ? 3
        : protectOutput ? (offRoute ? 2 : screenedContact(model, layout.units, k) ? 1 : 0)
          : prefersGround && map.get(k) === 'melee' ? 1
            : !needsSupport ? 0 : offRoute ? 2 : supportedContact(model, layout.units, k) ? 1 : 0;
      const seen = new Set();
      for (const dir of PLAN_DIRS) {
        const u = makeUnit(p, r0, k, r, c, dir);
        // (the same covered tiles under a different airflow ATK factor are a different candidate)
        const sig = `${u.atkMul}|${[...u.cover].sort().join(' ')}${u.leaderSkill ? '|' + [...u.leaderSkill].sort().join(' ') : ''}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        layout.units.push(u);
        const value = layout.value();
        const reserved = params.firingSlots?.get(k);
        const firing = reserved ? (reserved.uid !== p.uid ? -reserved.weight * 0.08
          : [...u.cover].some(tile => params.leaderContact.has(tile)) ? reserved.weight * 0.125 : 0) : 0;
        const v = value + noise + firing + planPlacementWeight(m, ps, p.id, r, c, dir);
        layout.units.pop();
        if (v > bestV) { bestV = v; best = [k, r, c, dir]; }
        if (requireLeaderReach && v > bestLeaderValue
          && leaderRangeFraction(u.cover, u.leaderSkill, u.leaderSkillUptime, model.lead.tiles) > 0) {
          bestLeaderValue = v;
          bestLeaderReach = [k, r, c, dir];
        }
        // [ASSUMED] On boss ties cover damage not already covered by a previously placed medic (#315).
        const healing = !m.wave ? layout.units.reduce((sum, ally) => sum
          + (u.cover.has(ally.key) && !healed.has(ally.key) ? ally.dps : 0), 0) : 0;
        const safeV = m.wave ? v : value;
        const useful = !protectOutput || (isHealer(r0) ? layout.units.some(ally => u.cover.has(ally.key))
          : [...u.cover].some(tile => model.index.has(tile)));
        if (ps._botSafeRangedFallback && rangedHigh && safety > 0
          && (safety > fallbackSafety || (safety === fallbackSafety && safeV > fallbackValue))) {
          fallbackSafety = safety;
          fallbackValue = safeV;
          safeFallback = [k, r, c, dir];
        }
        if (safety > 0 && useful
          && (safety > bestSafety || (safety === bestSafety && (safeV > bestSafeV
          || (safeV === bestSafeV && (healing > bestHealing || (healing === bestHealing && noise > bestNoise))))))) {
          bestSafety = safety; bestSafeV = safeV; bestHealing = healing; bestNoise = noise;
          bestSafe = [k, r, c, dir];
        }
        // (the best road tile by the same value)
        if (preferRoad && model.ground.has(k) && v > bestRoadV) { bestRoadV = v; bestRoad = [k, r, c, dir]; }
        if (preferHigh && map.get(k) === 'ranged' && [...u.cover].some((ck) => model.ground.has(ck)) && v > bestHighV) {
          bestHighV = v;
          bestHigh = [k, r, c, dir];
        }
      }
    }
    const pick = bestLeaderReach || bestSafe || safeFallback || bestHigh || bestRoad || best;
    if (!pick) continue;
    taken.add(pick[0]);
    layout.units.push(makeUnit(p, r0, pick[0], pick[1], pick[2], pick[3]));
    out.set(p.uid, pick[0]);
    out.dirs.set(p.uid, pick[3]);
    yield;
  }
  // [ASSUMED] Repair isolated self-range guards after the damage dealers have been placed. The route-wide kill
  // estimate can saturate even when the guard holds enemies out of range of all that downstream damage.
  // Product-policy tracking: https://github.com/sganggs/Stronghold-Protocol/issues/315
  for (const p of order) {
    const key = out.get(p.uid);
    const r0 = rec(p);
    if (p.kind === 'token' || !key || !isBlocker(r0) || r0.rangeGrid?.length !== 1
      || !r0.rangeGrid[0].every((v) => v === 0) || !model.ground.has(key)) continue;
    const index = layout.units.findIndex((u) => u.key === key);
    if (index < 0) continue;
    const unit = layout.units[index];
    if (params.fixedBossMelee && model.lead
      && leaderRangeFraction(unit.cover, unit.leaderSkill, unit.leaderSkillUptime, model.lead.tiles) > 0) continue;
    const support = (k) => supportedContact(model, layout.units, k, unit);
    if (support(key)) continue;
    let best = unit;
    let bestV = layout.value();
    for (const [r, c] of legalTiles(map, placeClass(ps, pgd.chess(p.id) || r0))) {
      const k = tileKey(r, c);
      if (taken.has(k) || !model.ground.has(k) || !support(k)) continue;
      const candidate = makeUnit(p, r0, k, r, c, unit.dir);
      layout.units[index] = candidate;
      const v = layout.value();
      layout.units[index] = unit;
      if (v >= bestV) { best = candidate; bestV = v; }
    }
    if (best !== unit) {
      taken.delete(key); taken.add(best.key);
      layout.units[index] = best;
      out.set(p.uid, best.key);
    }
    yield;
  }
  if (measure) out.expected = layout.value();
  return out;
}

/** A plan's direction for a piece (plans without directions ⇒ RIGHT). */
const planDir = (plan, uid) => (plan && plan.dirs instanceof Map ? plan.dirs.get(uid) : null) ?? 'RIGHT';

/**
 * [ASSUMED] #315: game seconds of a Final Assault / Hidden Core the layout rehearsal plays when the round has no
 * `levelMaxPlayTime`. The visible countdown is that value in real seconds times the combat clock (120 × 2 = 240 game
 * seconds). The battle has no time limit and overtime is past the countdown, so neither is rehearsed. A prefix that
 * ends before escorts leak ranks every layout as a clean hold and then keeps the one with the most early leader
 * damage, which is not the fight the countdown shows.
 */
export const FA_REHEARSAL_SECONDS = 240;

/** Ticks of the boss-round layout rehearsal: the visible countdown on the combat clock, else `FA_REHEARSAL_SECONDS`. */
export function faRehearsalTicks(m) {
  const real = m && m.gd && typeof m.gd.bossLevelTime === 'function' ? m.gd.bossLevelTime(m.round) : null;
  const scale = m && m.gd && m.gd.combatTimeScale > 0 ? m.gd.combatTimeScale : 2;
  const seconds = (real > 0 ? real : 120) * scale;
  return Math.round((seconds > 0 ? seconds : FA_REHEARSAL_SECONDS) * 30);
}

/**
 * [ASSUMED] #315: battle seed of a Final Assault rehearsal. It is not derived from the match seed, and it is not the
 * live fight's `deriveSeed(match.seed, fieldId:round)`. The same seed is used for every candidate of this seat.
 * @param {import('./Match.js').Match} m
 * @param {import('./PlayerState.js').PlayerState} ps
 */
export function faRehearsalSeed(m, ps) {
  return deriveSeed(0xA11CE, `fa:${m.round}:${ps.seat}`);
}

/** Detached board of one candidate (uid → tile). */
function plannedBoard(byUid, plan) {
  const board = new Map();
  for (const [uid, key] of plan) {
    const p = byUid.get(uid);
    if (p) board.set(key, { ...p, dir: planDir(plan, uid) });
  }
  return board;
}

// [ASSUMED] Rehearse the blocking summons the player already has from the
// planned owner's position. All proposed moves are checked again when applied.
function previewFrontTokens(m, ps, board, compact = ps._botCompactSummonContact) {
  const gd = ps.gd || m.gd;
  const owners = new Map([...board].map(([key, piece]) => [piece.uid, { key, piece, dir: pieceDir(piece) }]));
  const pieces = [...ps.board.values(), ...ps.hand, ...ps.temp].filter(piece => piece?.kind === 'token'
    && owners.has(piece.ownerUid) && frontlinePriority(piece, gd.token(piece.id)) === 3
    && !FRONT_SUPPORT_TOKENS.has(piece.id));
  if (!pieces.length) return [];
  const map = ps.deployMap();
  const model = fieldModel(m, ps);
  const positions = piece => [[...parseKey(owners.get(piece.uid).key), pieceDir(piece)]];
  const coverage = rangedContactCoverage(ps, board.values(), positions);
  const routeTiles = [...model.ground.keys()].filter(key => map.get(key) === 'melee');
  const contacts = compact ? model.routes.map(route => route.tiles.findIndex(key => {
    const piece = board.get(key);
    return !route.fly && map.get(key) === 'melee' && piece?.kind === 'chess'
      && frontlineBlockCount(piece, gd.chess(piece.id));
  })) : null;
  const moves = [];
  for (const token of pieces) {
    const owner = owners.get(token.ownerUid);
    for (let i = 0; i < (token.count || 1); i++) {
      let pick = null;
      let best = -Infinity;
      for (const key of routeTiles) {
        if (board.has(key) || (coverage.size && !coverage.has(key))) continue;
        const [row, col] = parseKey(key);
        if (!ps._legal(token, row, col, owner)) continue;
        const score = (model.index.get(key) || []).reduce((sum, [route, idx]) => {
          const r = model.routes[route];
          if (r.fly) return sum;
          const contact = contacts?.[route] ?? -1;
          if (contact < 0) return sum + r.n / (idx + 1);
          // [ASSUMED] Keep a replaceable summon just ahead of the held line;
          // distant summons and backup positions carry less contact value.
          const separation = contact - idx;
          return sum + r.n * (separation < 0 ? 0.12 / (1 - separation)
            : 1.5 / (1 + Math.max(0, separation - 1)));
        }, 0);
        if (score > best) { best = score; pick = key; }
      }
      if (!pick) break;
      const dir = pieceDir(token);
      moves.push({ id: token.id, ownerUid: token.ownerUid, key: pick, dir });
      board.set(pick, { ...token, uid: -moves.length, count: 1, dir });
    }
  }
  return moves;
}

// [ASSUMED] Compare one legal summon screen alongside the original layout.
// Keep the replaced operator's direction and preserve support at first contact.
function previewSummonScreen(m, ps, byUid, base) {
  const board = plannedBoard(byUid, base);
  const moves = previewFrontTokens(m, ps, board);
  if (!moves.length) return null;
  const model = fieldModel(m, ps);
  const ground = ps.deployMap();
  for (const move of moves) {
    const summon = board.get(move.key);
    const owner = [...board].find(([, piece]) => piece.uid === summon.ownerUid);
    if (!owner) continue;
    for (const key of summonScreenTargets(ps, board, move.key, summon, model, ground)) {
      const holder = board.get(key);
      // Avoid lifting another forecast summon by moving its owner.
      if (moves.some(other => other.ownerUid === holder.uid) || !ps._legal(holder, ...parseKey(move.key))
        || !ps._legal(summon, ...parseKey(key), { key: owner[0], piece: owner[1], dir: pieceDir(owner[1]) })) continue;
      const plan = new LayoutPlan(base);
      for (const [uid, dir] of base.dirs) plan.dirs.set(uid, dir);
      plan.set(holder.uid, move.key);
      plan.summonMoves = moves.map(row => row === move ? { ...row, key } : row);
      board.set(move.key, holder);
      board.set(key, summon);
      return { plan, board };
    }
  }
  return null;
}

/**
 * One Final Assault candidate. The wave is the one `startRound` already planned (`bossWaves`); this does not roll
 * `rngWaves`. The rehearsing seat fights on its planned board; a teammate fights on the board that is deployed now.
 * Preview dispatch only. A fresh pool per candidate, the visible sum of LP, and {@link faRehearsalSeed}.
 * `waveSpawns` is the field's wave before the bounties, the same copy the live boss start passes (GitHub #839).
 * @returns {object|null}
 */
function bossCandidateOpts(m, ps, byUid, plan) {
  const g = typeof m.bossGroupOf === 'function' ? m.bossGroupOf(ps) : null;
  const wave = g && g.wave;
  if (!wave || !m.dispatcher) return null;
  const players = g.players.map((id) => m.players.get(id)).filter(Boolean);
  const hidden = m.round === m.gd.hiddenRound && m.round !== m.gd.bossRound;
  const kind = hidden ? 'hidden' : 'boss';
  const bossId = hidden ? m.hiddenBossId : m.bossId;
  let spawns = (Array.isArray(wave.spawns) ? wave.spawns : []).map((s) => ({ ...s, mods: s.mods ? { ...s.mods } : undefined }));
  const waveSpawns = (Array.isArray(wave.spawns) ? wave.spawns : []).map((s) => ({ ...s, mods: s.mods ? { ...s.mods } : undefined }));
  players.forEach((p, j) => {
    for (const b of bountySpawns(m.gd, m.round, wave, p.bounties, p.playerId, { solo: !!m.isSolo, side: j === 0 ? 'L' : 'R' })) spawns.push(b);
  });
  let routes = wave.routes;
  const alive = typeof m.alivePlayers === 'function' ? m.alivePlayers() : players;
  const teamLp = alive.reduce((s, p) => s + Math.max(0, p.lp), 0);
  const inputs = [];
  for (let j = 0; j < players.length; j++) {
    const p = players[j];
    const board = p.playerId === ps.playerId ? plannedBoard(byUid, plan) : p.board;
    const view = previewPlayer(p, board);
    const input = view.battleInput({ side: j === 0 ? 'L' : 'R', colOffset: j === 0 ? 0 : 8 });
    input.lpForBoss = teamLp;
    const ev = {
      input, kind, round: m.round, spawns, waveSpawns, routes,
      side: players.length > 1 ? (j === 0 ? 'L' : 'R') : null,
      preview: true,
    };
    m.dispatcher.dispatch(view, 'onBattleStart', ev);
    if (ev.input && typeof ev.input === 'object') inputs.push(ev.input);
    else inputs.push(input);
    if (Array.isArray(ev.spawns)) spawns = ev.spawns;
    if (Array.isArray(ev.routes)) routes = ev.routes;
  }
  const hp = bossPoolHp(m.gd, bossId, alive.length);
  return {
    seed: faRehearsalSeed(m, ps),
    kind,
    modeId: m.modeId,
    round: m.round,
    stageId: m.stageId,
    rect: { ...GEO.BOSS_RECT },
    timeLimit: Infinity,
    players: inputs,
    spawns: m._sanitizeSpawns(spawns),
    routes,
    sharedBoss: new SharedBossPool(hp),
    // the spec the host's browser rebuilds the pool from (buildBattleSpec reads `boss`, not the live pool object)
    boss: { poolHp: hp, poolMax: hp },
    flags: { layerGainsEnabled: false, ...m.gd.dp, enemyScale: m.gd.enemyScale(m.round) },
    fieldId: `rb:${ps.playerId}`,
    enemyOverrides: wave.overrides,
    waveId: wave.templateId,
    bossId,
  };
}

/** Layout-model variants the rehearsal compares (the first one is the default plan). */
export const REHEARSAL_VARIANTS = Object.freeze([
  {},
  { spread: 3, secondHold: 0.2 },
  { hold: 2 },
  { hold: 8 },
  { kill: 3 },
]);

/** Distinct plans (same unit → tile assignment ⇒ one candidate), in order. */
function distinctPlans(plans) {
  const out = [];
  const seen = new Set();
  for (const plan of plans) {
    const sig = [...plan.entries()].sort((a, b) => a[0] - b[0]).map(([u, k]) => `${u}@${k}:${planDir(plan, u)}`).join(' ');
    if (!seen.has(sig)) { seen.add(sig); out.push(plan); }
  }
  return out;
}

/** One extra formation, chosen by the sword's trajectory and then judged by the public battle preview. */
function chenSwordPlacement(m, ps, chosen, plan, model, group, spawn, enemy) {
  const start = group?.wave.routes[spawn?.routeIndex]?.start;
  if (!model.lead || !start || !m.stage?.rows) return null;
  const gd = ps.gd || m.gd;
  const chen = chosen.find(piece => gd.chess(piece.id)?.charId === 'char_1050_chen3' && plan.has(piece.uid));
  if (!chen) return null;
  const rec = gd.chess(chen.id);
  const skill = rec.skill;
  if (skill?.skillId !== 'skchr_chen3_3' || !skill.rangeGrid?.length || !(skill.duration > 0)) return null;
  const grid = new Grid({ ...m.stage, legend: m.stage.tiles ?? m.stage.legend }, GEO.BOSS_RECT);
  const right = group.side === 'R';
  const field = right ? 'bossR' : 'bossL';
  const target = { x: start[1], y: start[0], hitArea: normHitArea(enemy?.hitArea) };
  const origin = plan.get(chen.uid);
  const [r0, c0] = parseKey(origin);
  const occupies = new Map(chosen.filter(piece => piece.uid !== chen.uid && plan.has(piece.uid))
    .map(piece => [plan.get(piece.uid), piece]));
  const heals = new Set();
  for (const [key, ally] of occupies) {
    const healer = rangeRec(ps, gd.chess(ally.id));
    if (!isHealer(healer)) continue;
    for (const tile of rangeTiles(healer, ...parseKey(key), planDir(plan, ally.uid))) heals.add(tile);
  }
  const evaluate = (r, c, dir) => {
    const tiles = rangeTiles(skill, r, c, dir);
    const triggersOnLeader = tiles.some(key => model.lead.tiles.has(key));
    if (!triggersOnLeader && !tiles.some(key => model.index.has(key))) return null;
    const [row, col] = fieldTile(field, r, c);
    return { ...chenSwordContact(grid, target, row, col, right ? mirrorDir(dir) : dir, skill.duration), triggersOnLeader };
  };
  const reference = evaluate(r0, c0, planDir(plan, chen.uid));
  let best = null;
  for (const [r, c] of legalTiles(ps.deployMap(), placeClass(ps, rec))) {
    if (!ps._legal(chen, r, c)) continue;
    const key = tileKey(r, c);
    const ally = occupies.get(key);
    if (ally && (gd.chess(ally.id)?.charId === rec.charId || !ps._legal(ally, r0, c0))) continue;
    for (const dir of PLAN_DIRS) {
      const contact = evaluate(r, c, dir);
      if (!contact || contact.hits < 2 || contact.hits <= (reference?.hits || 0)) continue;
      // Keep an off-road or supported candidate on near ties, and avoid moving a second operator.
      const value = contact.hits - 0.015 * contact.first + (heals.has(key) ? 0.2 : 0)
        - (model.ground.has(key) ? 0.25 : 0) - (ally ? 0.28 : 0) - (contact.triggersOnLeader ? 0 : 0.35);
      if (!best || value > best.value) best = { key, dir, ally, value };
    }
  }
  if (!best) return null;
  const next = new LayoutPlan(plan);
  next.dirs = new Map(plan.dirs);
  next.set(chen.uid, best.key);
  next.dirs.set(chen.uid, best.dir);
  if (best.ally) next.set(best.ally.uid, origin);
  return next;
}

// [ASSUMED] For a fixed leader the scope checks distance to the true
// center. The normal attack and selected skill still aim at its hitbox.
function fixedBossScopeTile(m, ps, chosen, reference, hitbox, center, direct = false) {
  const gd = ps.gd || m.gd;
  const platforms = ps.deployMap();
  const highTiles = legalTiles(platforms, 'ranged').filter(([r, c]) => platforms.get(tileKey(r, c)) === 'ranged');
  const occupied = direct ? new Set(reference.values()) : null;
  const [bossRow, bossCol] = center;
  let best = null;
  let gain = 0;
  for (const piece of chosen) {
    const scopeBuffs = (piece.items || []).flatMap(item => gd.item(item.id)?.buffs || [])
      .filter(buff => buff.bbStr?.key === DISTANCE_DAMAGE);
    const origin = reference.get(piece.uid);
    if (!scopeBuffs.length || !origin) continue;
    const chess = chessRec(m, piece.id, ps);
    if (!chess || isHealer(chess) || chess.attackKind === 'none'
      || (!direct && basePositionClass(chess) !== 'ranged')) continue;
    const normal = rangeRec(ps, chess);
    const skill = bossAttackSkill(ps, chess, true);
    const value = (r, c, dir) => {
      const distance = Math.hypot(r - bossRow, c - bossCol);
      const scale = scopeBuffs.reduce((v, buff) => distance >= buff.bb?.radius
        ? v * Math.max(1, numOr(buff.bb?.damage_scale)) : v, 1);
      const basic = new Set(rangeTiles(normal, r, c, dir));
      const active = skill ? new Set(rangeTiles(skill, r, c, dir)) : null;
      return scale * leaderRangeFraction(basic, active, skill?.uptime || 0, hitbox);
    };
    const current = value(...parseKey(origin), planDir(reference, piece.uid));
    const tiles = direct ? legalTiles(platforms, placeClass(ps, chess)).filter(([r, c]) => {
      const key = tileKey(r, c);
      return platforms.get(key) === platforms.get(origin) && (key === origin || !occupied.has(key));
    }) : highTiles;
    for (const [r, c] of tiles) {
      const distance = Math.hypot(r - bossRow, c - bossCol);
      if (!scopeBuffs.some(buff => distance >= buff.bb?.radius) || !ps._legal(piece, r, c)) continue;
      for (const dir of PLAN_DIRS) {
        const improvement = (value(r, c, dir) - current) * dpsOf(chess);
        if (improvement > gain) {
          gain = improvement;
          best = { uid: piece.uid, key: tileKey(r, c), dir };
        }
      }
    }
  }
  return best;
}

// [ASSUMED] Keep the formation, but give one out-of-range melee attacker
// a legal firing tile against the published stationary leader hitbox.
function fixedBossMeleeContact(m, ps, chosen, reference, model, {
  expandCoverage = false, reviewed = null, swapOnly = false, protectEscorts = false, turnOnly = false, moveOnly = false,
} = {}) {
  if (!model.lead) return null;
  const gd = ps.gd || m.gd;
  const deploy = ps.deployMap();
  const occupied = new Map(chosen.map(piece => [reference.get(piece.uid), piece]));
  const contacts = blockingRouteLoads(model, deploy, key => {
    const unit = occupied.get(key);
    return unit && frontlineBlockCount(unit, chessRec(m, unit.id, ps)) > 0;
  });
  const escortTiles = protectEscorts ? new Set(model.routes.filter(route => !route.lead && !route.fly)
    .flatMap(route => route.tiles)) : null;
  const weaponOf = piece => {
    const raw = chessRec(m, piece.id, ps);
    if (!raw || (!expandCoverage && basePositionClass(raw) !== 'melee') || raw.profession === 'TANK'
      || isHealer(raw) || raw.attackKind === 'none' || positionTraitsOf(m, ps, raw, true).length) return null;
    const normal = rangeRec(ps, raw);
    const { dps, skill } = bossWeapon(ps, gd, piece, normal, model);
    const reach = (row, col, dir) => leaderRangeFraction(new Set(rangeTiles(normal, row, col, dir)),
      skill ? new Set(rangeTiles(skill, row, col, dir)) : null, skill?.uptime || 0, model.lead.tiles);
    return dps > 0 ? { raw, dps, reach } : null;
  };
  let best = null;
  for (const piece of chosen) {
    if (reviewed?.has(piece.uid)) continue;
    const origin = reference.get(piece.uid);
    const weapon = origin && weaponOf(piece);
    if (!weapon) continue;
    const { raw, dps, reach } = weapon;
    const [fromRow, fromCol] = parseKey(origin);
    const currentReach = reach(fromRow, fromCol, planDir(reference, piece.uid));
    if (!expandCoverage && currentReach > 0) continue;
    for (const [row, col] of legalTiles(deploy, placeClass(ps, raw))) {
      const key = tileKey(row, col);
      if ((turnOnly && key !== origin) || (moveOnly && key === origin)) continue;
      if (deploy.get(key) !== deploy.get(origin) || (key !== origin && contacts.get(origin))
        || !ps._legal(piece, row, col)) continue;
      // [ASSUMED] A damage dealer may also cover a later blocking point.
      // Keep every existing ground contact while trying a better firing arc.
      if (key !== origin && (escortTiles?.has(origin) || escortTiles?.has(key))
        && frontlineBlockCount(piece, raw) > 0) continue;
      const holder = key !== origin ? occupied.get(key) : null;
      if (swapOnly ? !holder : holder) continue;
      let displaced = null;
      if (holder) {
        const other = weaponOf(holder);
        if (!other || contacts.get(key) || !ps._legal(holder, fromRow, fromCol)) continue;
        const before = other.reach(row, col, planDir(reference, holder.uid));
        displaced = { uid: holder.uid, dir: null, gain: -Infinity };
        for (const dir of PLAN_DIRS) {
          const gain = other.dps * (other.reach(fromRow, fromCol, dir) - before);
          if (gain > displaced.gain) displaced = { uid: holder.uid, dir, gain };
        }
      }
      for (const dir of PLAN_DIRS) {
        const coverage = reach(row, col, dir) - currentReach;
        if (!(coverage > 0)) continue;
        const distance = Math.abs(row - fromRow) + Math.abs(col - fromCol);
        const gain = dps * coverage + (displaced?.gain || 0);
        const score = gain / (1 + 0.08 * distance + (model.ground.has(key) && key !== origin ? 0.2 : 0));
        if (score > (best?.score || 0)) best = { piece, key, dir, score, displaced };
      }
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  plan.set(best.piece.uid, best.key);
  plan.dirs.set(best.piece.uid, best.dir);
  if (best.displaced) {
    plan.set(best.displaced.uid, reference.get(best.piece.uid));
    plan.dirs.set(best.displaced.uid, best.displaced.dir);
  }
  return { plan, uid: best.piece.uid };
}

// [ASSUMED] One facing change can help free a bound damage dealer without
// giving up the attack or skill coverage already reaching the leader.
function bossBindCoverFacing(m, ps, chosen, reference, hitbox) {
  const attackers = chosen.flatMap(piece => {
    const key = reference.get(piece.uid);
    const raw = chessRec(m, piece.id, ps);
    if (!key || !raw || isHealer(raw) || raw.attackKind === 'none' || !(dpsOf(raw) > 0)) return [];
    const [row, col] = parseKey(key);
    const normal = rangeRec(ps, raw);
    const skill = bossAttackSkill(ps, raw, true);
    const coverage = new Map(PLAN_DIRS.map(dir => [dir, [new Set(rangeTiles(normal, row, col, dir)),
      skill ? new Set(rangeTiles(skill, row, col, dir)) : null]]));
    const reach = (dir, tiles) => leaderRangeFraction(...coverage.get(dir), skill?.uptime || 0, tiles);
    const dir = planDir(reference, piece.uid);
    return [{ piece, key, raw, dir, reach, dps: dpsOf(raw), leader: reach(dir, hitbox) }];
  });
  const cover = new Map(attackers.map(target => [target.key, attackers.reduce((sum, source) =>
    sum + (source === target ? 0 : source.dps * source.reach(source.dir, [target.key])), 0)]));
  let best = null;
  let improvement = 0;
  for (const attacker of attackers) {
    if (positionTraitsOf(m, ps, attacker.raw, true).length) continue;
    for (const dir of PLAN_DIRS) {
      if (dir === attacker.dir || attacker.reach(dir, hitbox) < attacker.leader) continue;
      const gain = attackers.reduce((sum, target) => {
        if (attacker === target || !target.leader) return sum;
        const tiles = [target.key];
        const change = attacker.reach(dir, tiles) - attacker.reach(attacker.dir, tiles);
        return sum + change * attacker.dps * target.dps * target.leader / (350 + cover.get(target.key));
      }, 0);
      if (gain > improvement) {
        best = { uid: attacker.piece.uid, dir };
        improvement = gain;
      }
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  plan.dirs.set(best.uid, best.dir);
  return plan;
}

// [ASSUMED] Keep the rest of the field intact while moving the likely
// shell target away from nearby damage dealers and supports.
function isolatedShellTarget(m, ps, chosen, reference, model) {
  if (!model.lead?.tiles?.size) return null;
  const gd = ps.gd || m.gd;
  const deploy = ps.deployMap();
  const occupants = new Map();
  for (const piece of chosen) {
    const key = reference.get(piece.uid);
    const raw = chessRec(m, piece.id, ps);
    if (!key || !raw?.stats) continue;
    const normal = rangeRec(ps, raw);
    const { dps, skill } = bossWeapon(ps, gd, piece, normal, model);
    const gear = faSumMods((piece.items || []).map(item => faItemMods(gd.item(item.id))));
    occupants.set(key, { piece, raw, normal, skill, dps, attack: raw.stats.atk * (1 + gear.atk) });
  }
  const [origin, focus] = [...occupants].sort((a, b) => b[1].attack - a[1].attack || a[1].piece.uid - b[1].piece.uid)[0] || [];
  if (!focus || !(focus.dps > 0) || positionTraitsOf(m, ps, focus.raw, true).length) return null;
  const contacts = blockingRouteLoads(model, deploy, key => {
    const member = occupants.get(key);
    return member && frontlineBlockCount(member.piece, member.raw) > 0;
  });
  if (contacts.get(origin)) return null;
  const hitbox = model.lead.tiles;
  const reach = (row, col, dir) => leaderRangeFraction(new Set(rangeTiles(focus.normal, row, col, dir)),
    focus.skill ? new Set(rangeTiles(focus.skill, row, col, dir)) : null, focus.skill?.uptime || 0, hitbox);
  const [fromRow, fromCol] = parseKey(origin);
  const required = reach(fromRow, fromCol, planDir(reference, focus.piece.uid));
  const collateral = (row, col) => [...occupants].reduce((sum, [key, member]) => {
    if (key === origin) return sum;
    const [r, c] = parseKey(key);
    if (Math.max(Math.abs(row - r), Math.abs(col - c)) > 1) return sum;
    return sum + Math.max(member.dps, STRIKE_DPS_FLOOR);
  }, 0);
  const before = collateral(fromRow, fromCol);
  if (!(before > 0)) return null;
  const occupied = new Set(reference.values());
  let best = null;
  for (const [row, col] of legalTiles(deploy, placeClass(ps, focus.raw))) {
    const key = tileKey(row, col);
    if (occupied.has(key) || deploy.get(key) !== deploy.get(origin)
      || ps.board.get(key)?.kind === 'token' || !ps._legal(focus.piece, row, col)) continue;
    const gain = before - collateral(row, col);
    if (!(gain > 0)) continue;
    for (const dir of PLAN_DIRS) {
      const coverage = reach(row, col, dir);
      if (!(coverage > 0) || coverage < required) continue;
      const distance = Math.abs(row - fromRow) + Math.abs(col - fromCol);
      const score = gain / (1 + 0.1 * distance) + Math.max(0, coverage - required) * focus.dps;
      if (score > (best?.score || 0)) best = { key, dir, score };
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  plan.set(focus.piece.uid, best.key);
  plan.dirs.set(focus.piece.uid, best.dir);
  return plan;
}

// [ASSUMED] The visible blade abilities aim for the lowest-ATK ally.
// Hold that ally's position and test a layout that can hit the flying parts.
function bladeInterceptSetup(m, ps, chosen, reference) {
  const gd = ps.gd || m.gd;
  const group = bossWaveOf(m, ps);
  const boss = gd.boss(m.hiddenBossId);
  const blades = boss?.parts?.filter(id => gd.enemy(id)?.abilities?.some(({ text }) => /攻击力最低/.test(text)));
  if (!group || !blades?.length) return null;
  const records = chosen.flatMap(piece => {
    const key = reference.get(piece.uid);
    const rec = chessRec(m, piece.id, ps);
    if (!key || !rec?.stats) return [];
    const gear = faSumMods((piece.items || []).map(item => faItemMods(gd.item(item.id))));
    return [{ piece, key, rec, attack: rec.stats.atk * (1 + gear.atk) }];
  });
  if (!records.some(({ rec }) => hitsFly(rec) && !isHealer(rec) && dpsOf(rec) > 0)) return null;
  const target = records.sort((a, b) => a.attack - b.attack || a.piece.uid - b.piece.uid)[0];
  const template = gd.wave(group.wave.templateId);
  const side = group.side === 'R' ? 'bossR' : 'bossL';
  const starts = ['left_hand_blink', 'right_hand_blink'].flatMap(branch => {
    const spawn = template?.branches?.[branch]?.[0]?.[0];
    const start = template?.extraRoutes?.[spawn?.routeIndex]?.start;
    return start ? [boardTileOf(side, ...start)] : [];
  });
  if (!starts.length) return null;
  const end = parseKey(target.key);
  const tiles = new Set(starts.flatMap(start => traceLine([start, end]).map(point => tileKey(...point))));
  const fixed = new LayoutPlan([[target.piece.uid, target.key]]);
  fixed.dirs.set(target.piece.uid, planDir(reference, target.piece.uid));
  return { tiles, fixed };
}

// [ASSUMED] A documented ally healer, including an attack-triggered
// healer, can keep the solo field's contact alive for longer.
function soloBossSupportLineup(m, ps, chosen, reserves = ps.allChess()) {
  const gd = ps.gd || m.gd;
  const ctx = context(m, ps);
  const core = lineupBonds(m, ps, chosen)[ctx.lockedCore];
  const active = new Set(chosen.map(piece => piece.uid));
  let best = null;
  for (const reserve of reserves) {
    if (active.has(reserve.uid)) continue;
    const raw = chessRec(m, reserve.id, ps);
    if (!raw?.stats) continue;
    const record = loadoutRecord(raw, resolveRecordLoadout(raw, ps.loadoutFor?.(raw)));
    const description = [record.skill?.desc, ...(record.talents || []).map(talent => talent.desc)].join('\n');
    if (!isHealer(record) && !/(?:周围|身前|其他|友方).{0,20}(?:恢复|治疗).{0,24}生命/.test(description)) continue;
    for (const target of chosen) {
      if (ctx.keep.has(gd.baseIdOf(target.id)) && !chosen.some(other => other !== target && other.id === target.id)) continue;
      const lineup = chosen.map(piece => piece === target ? reserve : piece);
      if (!preservesDedicatedCore(m, ps, ctx.lockedCore, core, lineup)) continue;
      const score = lineupScore(m, ps, lineup, ctx);
      if (score > (best?.score ?? -Infinity)) best = { lineup, score };
    }
  }
  return best?.lineup ?? null;
}

// [ASSUMED] The alternative layout must improve the leader outcome on two
// independent public trials while keeping activated layers and escort control.
function* confirmBossFormation(m, ps, plans, byUid, ticks, mate, {
  protectTeamClock = false, leadReview = null, minimumLayerGain = 0, publicWindow = null, boards = null,
  layerDamageFloor = 0.97, keepSharedLife = false, minimumLeakSaving = 0, seats = null, minimumDamageGain = null,
  maximumRemainingFraction = null, requireBossClear = false, otherField = null, trialAudit = null, clearBuffer = 0,
  thinClearLife = null,
} = {}) {
  const trialTicks = publicWindow?.ticks ?? ticks;
  for (const sample of [1, 2]) {
    const inputs = plans.map((plan, index) => visibleBossBattleOptions(m, seats?.[index] ?? ps,
      boards?.[index] ?? plannedBoard(byUid, plan), trialTicks / 30, mate, plan?.swaps));
    if (inputs.some(input => !input)) return false;
    if (publicWindow) for (const input of inputs) {
      for (const player of input.players) player.lpForBoss = publicWindow.lp;
    }
    const ownLayers = input => activatedLayers(input.players.find(player => player.playerId === ps.playerId)?.bonds);
    if (ownLayers(inputs[1]) < ownLayers(inputs[0]) + minimumLayerGain) return false;
    const results = [];
    const run = new RehearsalRun(inputs.map((input, index) => () => {
      const battle = m.newBattle({
        ...input, seed: deriveSeed(input.seed, `boss-rescue:${sample}`),
      }, { preview: true });
      if (index === 1 && leadReview && battle) leadReview.lead = recordLeaderDamage(battle, ps.playerId);
      if (battle && otherField && publicWindow) {
        const remaining = m.newBattle({
          ...otherField, seed: deriveSeed(otherField.seed, `boss-rescue:${sample}`), sharedBoss: input.sharedBoss,
          players: structuredClone(otherField.players).map(player => ({ ...player, lpForBoss: publicWindow.lp })),
        }, { preview: true });
        const fields = sample === 1 ? [battle, remaining] : [remaining, battle];
        return limitVisibleBossTeamPreview(fields, input.sharedBoss, publicWindow.lp,
          time => m.gd.bossOvertimeDue(time, publicWindow.afterReal));
      }
      return publicWindow && battle ? limitVisibleBossPreview(battle, input.sharedBoss, publicWindow.lp,
        time => m.gd.bossOvertimeDue(time, publicWindow.afterReal)) : battle;
    }), ps.playerId, trialTicks + 1, {
      prune: false,
      onComplete(result, index) {
        const players = otherField ? [...inputs[index].players, ...otherField.players] : inputs[index].players;
        const seats = players.map(player => result?.perPlayer?.[player.playerId]);
        if (result?.errors || result?.synthetic || seats.some(seat => !seat)) return;
        const escaped = seats.flatMap(seat => seat.leaked.filter(leak => leak && leak.counted !== false));
        const leakCost = escaped.reduce((sum, leak) => sum + (leak.lpr ?? 1), 0);
        const pool = inputs[index].sharedBoss;
        results[index] = { leaks: escaped.length, leakCost, damage: pool.maxHp - pool.hp, clear: pool.hp === 0,
          time: result.time, remainingFraction: pool.hp / pool.maxHp, forecastLife: result.forecastLife };
      },
    });
    while (!run.run(() => run.spent >= 128)) yield;
    const [reference, rescue] = results;
    if (trialAudit) trialAudit.push([reference, rescue].map(result => result ? {
      remainingPct: Math.round(result.remainingFraction * 10000) / 100, leakCost: result.leakCost, cleared: result.clear,
      time: result.time, forecastLife: result.forecastLife,
    } : null));
    if (!reference || !rescue || rescue.leaks > reference.leaks) return false;
    if (requireBossClear && !rescue.clear) return false;
    if (clearBuffer > 0 && rescue.time + clearBuffer > trialTicks / 30) return false;
    if (maximumRemainingFraction != null) {
      if (reference.remainingFraction > maximumRemainingFraction) return false;
      if (reference.clear && !(thinClearLife != null && reference.forecastLife <= thinClearLife && rescue.clear
        && rescue.time + 2 <= reference.time && rescue.forecastLife >= reference.forecastLife)) return false;
    }
    if (keepSharedLife && publicWindow && !rescue.clear && rescue.leakCost >= publicWindow.lp) return false;
    if (minimumDamageGain != null && rescue.leakCost > reference.leakCost) return false;
    if (reference.clear) {
      if (!rescue.clear || rescue.time > reference.time) return false;
    } else if (!rescue.clear) {
      if (protectTeamClock) {
        if (reference.leakCost - rescue.leakCost < 3 || rescue.damage < 0.8 * reference.damage) return false;
      } else if (minimumLeakSaving > 0) {
        if (reference.leakCost - rescue.leakCost < minimumLeakSaving || rescue.damage < reference.damage) return false;
      } else if (minimumLayerGain > 0) {
        if (rescue.damage < layerDamageFloor * reference.damage || (layerDamageFloor >= 1 && rescue.leakCost > reference.leakCost)) return false;
      } else if (!(rescue.damage > (1 + (minimumDamageGain ?? 0.04)) * reference.damage)) return false;
    }
  }
  return true;
}

// [ASSUMED] The first contact with the chain attacker should be able to
// withstand arts hits without moving the rest of the firing line.
function strongerChainBlocker(ps, reference, byUid, route, capacity) {
  const deploy = ps.deployMap();
  const records = new Map();
  for (const [uid, key] of reference) {
    const piece = byUid.get(uid);
    if (piece?.kind !== 'chess' || deploy.get(key) !== 'melee') continue;
    const rec = rangeRec(ps, ps.gd.chess(piece.id));
    const block = frontlineBlockCount(piece, rec);
    if (!(block >= capacity) || !rec?.stats) continue;
    const res = Math.min(95, Math.max(0, rec.stats.res || 0));
    records.set(key, { uid, piece, rec, block, sustain: rec.stats.maxHp / (1 - res / 100) });
  }
  const contact = route.tiles.find(key => records.has(key));
  if (!contact) return null;
  const front = records.get(contact);
  const next = [...records].filter(([key, holder]) => key !== contact && holder.rec.profession === 'TANK'
    && holder.block >= front.block && holder.sustain > 1.15 * front.sustain
    && ps._legal(front.piece, ...parseKey(key)) && ps._legal(holder.piece, ...parseKey(contact)))
    .sort((a, b) => b[1].sustain - a[1].sustain || a[1].uid - b[1].uid)[0];
  if (!next) return null;
  const [other, back] = next;
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  plan.set(back.uid, contact);
  plan.set(front.uid, other);
  plan.dirs.set(back.uid, planDir(reference, front.uid));
  plan.dirs.set(front.uid, planDir(reference, back.uid));
  plan.lineup = reference.lineup;
  plan.swaps = reference.swaps;
  return plan;
}

// [ASSUMED] Move one durable blocker onto an escort path that already has
// supporting fire, without moving the operators shooting the leader.
function localBossEscortBlock(m, ps, chosen, reference, routes, crowd = false) {
  const gd = ps.gd || m.gd;
  const { map, occupied } = formationContacts(m, ps, chosen, reference);
  const reserved = new Set([...ps.board].filter(([, piece]) => piece.kind !== 'chess').map(([key]) => key));
  for (const move of reference.summonMoves || []) reserved.add(move.key);
  const block = new Map([...occupied].map(([key, { piece, unit }]) => {
    const bonus = (piece.items || []).reduce((sum, item) => sum + visibleEquipmentBlock(gd.item(item.id)), 0);
    return [key, frontlineBlockCount(piece, unit.rec) + bonus];
  }));
  const required = route => route.minimumBlock || 1;
  const crowdRoutes = crowd ? routes.filter(route => !route.fly && !route.lead && route.n >= 4) : [];
  const exposed = (crowd ? crowdRoutes : routes.filter(route => !route.fly && route.minimumBlock > 1))
    .filter(route => !route.tiles.some(tile => block.get(tile) >= required(route)));
  if (!exposed.length) return null;
  const allies = [...occupied.values()].map(({ unit }) => unit);
  let best = null;
  for (const [from, { piece, unit }] of occupied) {
    const capacity = block.get(from);
    if (capacity < 2 || unit.rec.profession !== 'TANK' || positionTraitsOf(m, ps, unit.rec, true).length) continue;
    if (routes.some(route => route.minimumBlock > 1 && route.minimumBlock <= capacity && route.tiles.includes(from)
      && !route.tiles.some(tile => tile !== from && block.get(tile) >= route.minimumBlock))) continue;
    for (const to of new Set(exposed.flatMap(route => route.tiles))) {
      if (map.get(to) !== 'melee' || occupied.has(to) || reserved.has(to) || !ps._legal(piece, ...parseKey(to))) continue;
      if (!allies.some(ally => ally !== unit && ally.ground && ally.dps > 0 && ally.cover.has(to))) continue;
      if (crowdRoutes.some(route => route.tiles.includes(from) && !route.tiles.includes(to) && capacity >= required(route)
        && !route.tiles.some(tile => tile !== from && block.get(tile) >= required(route)))) continue;
      const covered = exposed.reduce((sum, route) => {
        const index = route.tiles.indexOf(to);
        if (index < 0 || capacity < required(route)) return sum;
        const depth = index / route.tiles.length;
        return sum + route.n * (0.75 + 0.25 * depth);
      }, 0);
      const healed = allies.some(ally => ally.heal && ally.cover.has(to));
      const value = covered * (healed ? 1.2 : 1);
      if (value > (best?.value || 0)) best = { piece, to, value };
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  plan.summonMoves = reference.summonMoves;
  plan.set(best.piece.uid, best.to);
  return plan;
}

// [ASSUMED] Add a second holder from the existing reserve when the solo
// field cannot cover a dense escort route with its current blockers.
function soloBossReserveHolder(m, ps, chosen, reference, routes) {
  const { map, occupied } = formationContacts(m, ps, chosen, reference);
  const gd = ps.gd || m.gd;
  const ids = new Set(chosen.map(piece => piece.uid));
  const bonds = lineupBonds(m, ps, chosen);
  const active = Object.entries(bonds).filter(([, state]) => state.active);
  const locked = dedicatedCore(m, ps);
  const open = routes.filter(route => !route.fly && !route.lead && route.n >= 4).flatMap(route => {
    const capacity = route.tiles.reduce((sum, key) => sum + (occupied.get(key)?.unit.block || 0), 0);
    const missing = Math.min(5, Math.ceil(route.n / 3)) - capacity;
    return missing > 0 ? [{ route, missing }] : [];
  });
  if (!open.length) return null;
  const reserved = new Set((reference.summonMoves || []).map(move => move.key));
  for (const [key, piece] of ps.board) if (piece.kind !== 'chess') reserved.add(key);
  const sites = [...new Set(open.flatMap(({ route }) => route.tiles))].filter(key =>
    map.get(key) === 'melee' && !occupied.has(key) && !reserved.has(key));
  if (!sites.length) return null;
  const shooters = [...occupied.values()].filter(({ unit }) => unit.ground && unit.dps > 0);
  let best = null;
  for (const reserve of ps.allChess()) {
    if (ids.has(reserve.uid)) continue;
    const record = chessRec(m, reserve.id, ps);
    const block = frontlineBlockCount(reserve, record);
    if (record?.profession !== 'TANK' || block < 2) continue;
    for (const out of chosen) {
      const outgoing = occupied.get(reference.get(out.uid))?.unit;
      if (!outgoing || outgoing.heal || outgoing.block > 0 || out.items?.length
        || positionTraitsOf(m, ps, outgoing.rec, true).length) continue;
      const lineup = chosen.map(piece => piece === out ? reserve : piece);
      const next = lineupBonds(m, ps, lineup);
      if (!preservesDedicatedCore(m, ps, locked, bonds[locked], lineup)
        || active.some(([id, state]) => (next[id]?.tier ?? 0) < state.tier)) continue;
      for (const key of sites) {
        if (!ps._legal(reserve, ...parseKey(key)) || !shooters.some(({ piece, unit }) => piece !== out && unit.cover.has(key))) continue;
        const value = open.reduce((sum, { route, missing }) => sum + (route.tiles.includes(key)
          ? route.n * Math.min(block, missing) : 0), 0);
        if (value > (best?.value ?? 0)) best = { reserve, out, key, lineup, value };
      }
    }
  }
  if (!best) return null;
  const [alternate] = lineupDiffs(chosen, [best.lineup]);
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  plan.delete(best.out.uid);
  plan.dirs.delete(best.out.uid);
  plan.set(best.reserve.uid, best.key);
  plan.dirs.set(best.reserve.uid, planDir(reference, best.out.uid));
  plan.lineup = new Set(best.lineup.map(piece => piece.uid));
  plan.swaps = alternate.swaps;
  plan.summonMoves = reference.summonMoves;
  return { plan, alternate };
}

// [ASSUMED] A legal reserve swap on the same tile can activate stored
// layers near the public Hidden Core gate without rebuilding the field.
// Use the same bench and formation the player can scout during prep.
// Estimates omit private counters and the random part of strategy rewards.
function scoutedLayerGain(m, mate, seat, { estimateUnready = false } = {}) {
  if (!seat?.alive || (!seat.ready && !estimateUnready) || m.fields.length) return 0;
  const view = m.prepFieldMeta(mate);
  const gd = mate.gd || m.gd;
  const bonds = structuredClone(mate.bondsView());
  const current = activatedLayers(bonds);
  const player = {
    gd, bonds, board: new Map(), hand: [], temp: [], shop: { level: seat.shopLevel }, round: {},
    sellPriceOf: piece => gd.sellPrice(piece?.id),
  };
  const field = view.kind === 'boss' ? (view.side === 'R' ? 'bossR' : 'bossL') : 'normal';
  for (const unit of view.units) {
    if (unit.ownerId !== seat.playerId || unit.kind !== 'op') continue;
    const piece = { uid: unit.uid, id: unit.defId, kind: 'chess',
      dir: field === 'bossR' ? mirrorDir(unit.dir || 'RIGHT') : unit.dir,
      items: (unit.items || []).map(id => ({ id })),
    };
    if (unit.area === 'board') player.board.set(tileKey(...boardTileOf(field, unit.y, unit.x)), piece);
    else if (unit.area === 'hand' || unit.area === 'temp') player[unit.area].push(piece);
  }
  applyVisiblePrepLayers(player, m.rules, { includeBondGains: true, extrasRound: m.round, projectSellPrices: true });
  return Math.max(0, activatedLayers(player.bonds) - current);
}

function localHiddenGateSwap(m, ps, chosen, reference, shopRecruits = null, excluded = null, preparedSwap = false) {
  const ctx = context(m, ps);
  let target = hiddenCoreLayerTarget(m, ps);
  if (target == null) return null;
  const current = lineupBonds(m, ps, chosen);
  const layers = activatedLayers(current);
  const team = m.alivePlayers();
  const readyGate = ps._botReadyLocalHiddenGate;
  const pendingMates = readyGate && !shopRecruits && team.some(mate => mate !== ps && !mate.ready);
  if (pendingMates && !ps._botScoutedGateBeforeReady && !preparedSwap) return null;
  let teammateGain = 0;
  if (ps._botProjectScoutedHiddenGateLayers && target > layers && target - layers <= 250) {
    const publicSeats = new Map(m.publicView().players.map(seat => [seat.playerId, seat]));
    teammateGain = team.filter(mate => mate !== ps)
      .reduce((sum, mate) => sum + scoutedLayerGain(m, mate, publicSeats.get(mate.playerId), { estimateUnready: preparedSwap }), 0);
    target -= teammateGain;
  }
  let referenceLayers = layers;
  if (ps._botProjectOwnHiddenGateLayers) {
    // [ASSUMED] A lineup that reaches the public gate after its already
    // visible prep effects does not need a reserve conversion.
    const board = plannedBoard(new Map(chosen.map(piece => [piece.uid, piece])), reference);
    const player = previewPlayer(ps, board, ps._botGateBuildFromSelected || preparedSwap ? reference.swaps : undefined);
    applyVisiblePrepLayers(player, m.rules, { includeBondGains: true, extrasRound: m.round, projectSellPrices: true });
    referenceLayers = activatedLayers(player.bonds);
    if (teammateGain > 0 || (target - layers <= 150 && target - layers > 0)) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.projectedLocalHiddenGate = { current: layers, afterPrep: referenceLayers, target,
        ...(ps._botProjectScoutedHiddenGateLayers && { teammateGain }),
      };
      ps._botBudget = budget;
    }
  }
  const shortfall = target - referenceLayers;
  if (!(shortfall > 0) || shortfall > (shopRecruits ? 230 : 150)) return null;
  if (preparedSwap && shortfall > 48) return null;
  if (pendingMates && shortfall > 80) return null;
  const shopLayerFloor = ps._botReviewSmallGateRecruit && shortfall <= 24 ? shortfall : 24;
  const minimumLayerGain = shopRecruits ? Math.max(shopLayerFloor, Math.min(60, shortfall))
    : readyGate ? shortfall + (pendingMates ? 8 : 0) : Math.min(shortfall, Math.max(15, Math.ceil(shortfall / team.length)));
  const exchangeMinor = ps._botReviewLowLayerGateExchange && readyGate && !pendingMates && !shopRecruits
    && shortfall <= 24;
  const kept = ps._botKeepBondsAtHiddenGate ? Object.entries(current).filter(([id, bond]) => bond.active
      && !(exchangeMinor && !ps.gd.bond(id)?.isCore && bond.layers <= 8))
    .map(([id, bond]) => [id, ps._botAllowActiveMinorAtGate && !ps.gd.bond(id)?.isCore ? 1 : bond.tier]) : [];
  const deployed = new Set(chosen.map(piece => piece.uid));
  const protectedSwaps = ps._botGateBuildFromSelected || preparedSwap ? new Set((reference.swaps || []).flat()) : null;
  const deploy = ps.deployMap();
  const occupants = new Map(chosen.map(piece => [reference.get(piece.uid), piece]));
  const contacts = blockingRouteLoads(ctx.model, deploy, key => {
    const piece = occupants.get(key);
    return piece && frontlineBlockCount(piece, chessRec(m, piece.id, ps)) > 0;
  });
  const pairOptions = ps._botReviewGateReservePair && readyGate && !pendingMates && !shopRecruits && !preparedSwap && shortfall <= 72
    ? [] : null;
  const prepBoard = preparedSwap ? plannedBoard(new Map(chosen.map(piece => [piece.uid, piece])), reference) : null;
  let best = null;
  const consider = (changes, key) => {
    if (excluded?.has(key)) return;
    const roster = chosen.map(piece => changes.find(change => change.out === piece)?.reserve ?? piece);
    if (!preservesDedicatedCore(m, ps, ctx.lockedCore, current[ctx.lockedCore], roster)) return;
    const state = lineupBonds(m, ps, roster);
    if (kept.some(([id, tier]) => (state[id]?.tier ?? 0) < tier)) return;
    const rawGain = activatedLayers(state) - layers;
    let gain = rawGain;
    if (prepBoard) {
      const alternate = new Map(prepBoard);
      const [{ out, reserve, tile, dir }] = changes;
      alternate.set(tile, { ...reserve, dir });
      const seat = previewPlayer(ps, alternate, [...(reference.swaps || []), [out.uid, reserve.uid]]);
      applyVisiblePrepLayers(seat, m.rules, { includeBondGains: true, extrasRound: m.round, projectSellPrices: true });
      gain = activatedLayers(seat.bonds) - referenceLayers;
      if (gain <= rawGain) return;
    }
    if (gain < minimumLayerGain || ((preparedSwap || changes.length > 1) && gain > shortfall + 24)) return;
    const score = lineupScore(m, ps, roster, ctx) + 0.1 * Math.min(gain, shortfall);
    if (score > (best?.score ?? -Infinity)) {
      const exchangedMinor = exchangeMinor && Object.entries(current).some(([id, bond]) => bond.active && !state[id]?.active);
      best = { changes, roster, score, gain, key, exchangedMinor };
    }
  };
  for (const reserve of shopRecruits ?? ps.allChess()) {
    if (deployed.has(reserve.uid) || protectedSwaps?.has(reserve.uid)) continue;
    const incoming = chessRec(m, reserve.id, ps);
    if (!incoming?.stats) continue;
    for (const out of chosen) {
      const key = out.uid + '|' + reserve.uid;
      if (protectedSwaps?.has(out.uid) || (!pairOptions && excluded?.has(key))) continue;
      const tile = reference.get(out.uid);
      if (!tile || !ps._legal(reserve, ...parseKey(tile))) continue;
      const original = chessRec(m, out.id, ps);
      if ((isHealer(original) && !isHealer(incoming)) || (contacts.get(tile)
        && frontlineBlockCount(reserve, incoming) < frontlineBlockCount(out, original))) continue;
      if (preparedSwap) {
        for (const dir of PLAN_DIRS) consider([{ out, reserve, tile, dir }], key + '|' + dir);
      } else {
        const change = { out, reserve, tile, key };
        pairOptions?.push(change);
        consider([change], key);
      }
    }
  }
  if (!best && pairOptions) for (const first of pairOptions) for (const second of pairOptions) {
    if (first.out.uid >= second.out.uid || first.reserve === second.reserve) continue;
    consider([first, second], first.key + '+' + second.key);
  }
  if (!best) return null;
  const [alternate] = lineupDiffs(chosen, [best.roster]);
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs);
  for (const { out, reserve, tile, dir } of best.changes) {
    plan.delete(out.uid);
    plan.dirs.delete(out.uid);
    plan.set(reserve.uid, tile);
    plan.dirs.set(reserve.uid, dir ?? planDir(reference, out.uid));
  }
  plan.lineup = new Set(best.roster.map(piece => piece.uid));
  plan.swaps = alternate.swaps;
  return { plan, alternate, minimumLayerGain, gain: best.gain, key: best.key, pendingMates,
    exchangedMinor: best.exchangedMinor, preparedSwap };
}

// [ASSUMED] Near the gate, compare directional prep effects on the current
// roster. Only use effects that still trigger when this prep ends.
function finalGatePrepDirection(m, ps, byUid, reference) {
  const target = hiddenCoreLayerTarget(m, ps);
  if (target == null) return null;
  const board = plannedBoard(byUid, reference);
  const projected = units => {
    const player = previewPlayer(ps, units, reference.swaps);
    applyVisiblePrepLayers(player, m.rules, { includeBondGains: true, extrasRound: m.round, projectSellPrices: true });
    return activatedLayers(player.bonds);
  };
  const before = projected(board);
  if (target < before - 32 || target > before + 160) return null;
  const publicSeats = new Map(m.publicView().players.map(seat => [seat.playerId, seat]));
  const teammateGain = m.alivePlayers().filter(mate => mate !== ps).reduce((sum, mate) => sum
    + scoutedLayerGain(m, mate, publicSeats.get(mate.playerId), { estimateUnready: true }), 0);
  const shortfall = target - teammateGain - before;
  if (shortfall < -24 || shortfall > 40) return null;
  const minimumLayerGain = Math.max(1, shortfall);
  let best = null;
  for (const [key, piece] of board) {
    if (piece.kind !== 'chess' || !positionTraitsOf(m, ps, chessRec(m, piece.id, ps), true)
      .some(trait => trait.on === 'SERVER_PREP_FIN' && ['pos', 'posSale', 'copy'].includes(trait.kind))) continue;
    for (const dir of PLAN_DIRS) {
      if (dir === pieceDir(piece)) continue;
      const alternate = new Map(board);
      alternate.set(key, { ...piece, dir });
      const gain = projected(alternate) - before;
      if (gain >= minimumLayerGain && gain > (best?.gain ?? 0)) best = { uid: piece.uid, dir, gain };
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(reference);
  plan.dirs = new Map(reference.dirs).set(best.uid, best.dir);
  plan.lineup = reference.lineup;
  plan.swaps = reference.swaps;
  plan.summonMoves = reference.summonMoves;
  return { plan, ...best, shortfall, minimumLayerGain };
}

// [ASSUMED] The health visible across the team bounds the time left. A
// detached field includes its own costs, while other fields may end it sooner.
function visibleBossTeamWindow(m, useHiddenSharedLife = false) {
  const gd = m.gd;
  const afterReal = gd.bossOvertimeAfterReal;
  const drain = gd.bossOvertimeDrainReal;
  // The Hidden Core carries the displayed team total forward from R14.
  // Use that total directly when the preparation view reports it.
  const sharedLife = useHiddenSharedLife && m.round === gd.hiddenRound ? m.publicView().teamLp : null;
  const lp = sharedLife ?? m.alivePlayers().reduce((sum, player) => sum + Math.max(0, player.lp), 0);
  if (!(lp > 0 && drain > 0)) return null;
  const ticks = Math.ceil((afterReal + Math.ceil(lp / drain)) * gd.combatTimeScale * 30);
  return { ticks, afterReal, lp };
}

function* visibleBossPlacement(m, ps, chosen, base, layout, { alternates = [], layerPlan = null, layerTarget = null } = {}) {
  const hold = yield* planLayoutSteps(m, ps, chosen, { ...layout, hold: 8, spread: 3 }, { measure: true });
  const escorts = yield* planLayoutSteps(m, ps, chosen, { ...layout, body: (layout.body || 0) * 0.3,
    leaderRouteWeight: 0.65, spread: 3 }, { measure: true });
  let counter = null;
  let supported = null;
  let parts = null;
  let alternateHold = null;
  let shellSpacing = null;
  let diveSpacing = null;
  let droneCover = null;
  let chainSpacing = null;
  let chainContact = null;
  let chainReview = null;
  let splashHold = null;
  let defenseCare = null;
  let releaseAllies = null;
  let chenSword = null;
  let scopeFormation = null;
  let publicLeaderHold = null;
  let columnSpacing = null;
  const linkedParts = [];
  let reserveLayout = layout;
  if (ps._botVisibleLeaderCounter) {
    const model = fieldModel(m, ps, true, null, false, true);
    const group = bossWaveOf(m, ps);
    const spawn = group?.wave.spawns.find(entry => entry.tag === 'boss');
    const gd = ps.gd || m.gd;
    const enemy = spawn && gd.enemy(spawn.enemyKey);
    if (ps._botLinkedBossPartCoverage && group) {
      const template = gd.wave(group.wave.templateId);
      const side = group.side === 'R' ? 'bossR' : 'bossL';
      const shieldFor = {
        enemy_9018_actrpa: 'arts', enemy_9019_actrpb: 'element', enemy_9020_actrpc: 'hits',
      };
      const linkedBossParts = (template?.spawns || []).flatMap(part => {
        const id = part.key ?? part.enemyKey;
        const shield = shieldFor[id];
        const start = template.routes?.[part.routeIndex]?.start;
        const stats = gd.enemy(id)?.stats;
        return part.tag === 'part' && shield && start && stats ? [{
          key: tileKey(...boardTileOf(side, ...start)), shield, col: start[1], def: stats.def || 0, res: stats.res || 0,
        }] : [];
      });
      if (linkedBossParts.length) {
        const targets = [linkedBossParts];
        if (ps._botLinkedBossPartCoverage === 'local' && linkedBossParts.length > 1) {
          const first = [...linkedBossParts].sort((a, b) => side === 'bossR' ? b.col - a.col : a.col - b.col)[0];
          targets.push([first]);
        }
        for (const targetsForPlan of targets) {
          const plan = yield* planLayoutSteps(m, ps, chosen, {
            ...layout, body: (layout.body || 0) * 0.45, leaderRouteWeight: 0.65, leaderHitbox: true, linkedBossParts: targetsForPlan,
          }, { measure: true });
          if (plan.size === base.size && distinctPlans([...linkedParts, plan]).length > linkedParts.length) linkedParts.push(plan);
        }
      }
    }
    if (ps._botHiddenDroneCover && enemy?.skills?.some(skill => skill.bbStr?.branch_id === 'boss_summon_enemy'
      && Number(skill.bb?.hp_ratio) > 0) && chosen.some(piece => hitsFly(rangeRec(ps, gd.chess(piece.id))))) {
      // [ASSUMED] Shooting down the leader's linked drones deals damage to it.
      // Compare a formation that can reach their published flight path.
      const template = gd.wave(group.wave.templateId);
      const half = group.side === 'R' ? 'bossR' : 'bossL';
      const bossDroneTiles = new Set();
      for (const entry of template?.branches?.boss_summon_enemy?.[0] || []) {
        const route = template.extraRoutes?.[entry.routeIndex];
        if (route?.motion !== 'FLY' || !route.start || !route.end) continue;
        for (const point of traceLine([route.start, ...(route.checkpoints || []), route.end])) {
          bossDroneTiles.add(tileKey(...boardTileOf(half, ...point)));
        }
      }
      if (bossDroneTiles.size) {
        const cover = yield* planLayoutSteps(m, ps, chosen, { ...layout, bossDroneTiles }, { measure: true });
        if (cover.size === base.size) droneCover = cover;
      }
    }
    const shell = ps._botHiddenShellSpacing && /^enemy_9013_acstmk(?:_2)?$/.test(spawn?.enemyKey || '');
    const dive = ps._botHiddenDiveSpacing && gd.boss(m.hiddenBossId)?.parts?.some(id =>
      gd.enemy(id)?.abilities?.some(({ text }) => /攻击力最低/.test(text) && /周围8格/.test(text)));
    if (shell || dive) {
      const targets = chosen.filter(piece => base.has(piece.uid)).map(piece => {
        const rec = rangeRec(ps, gd.chess(piece.id));
        const gear = faSumMods((piece.items || []).map(item => faItemMods(gd.item(item.id))));
        return { uid: piece.uid, atk: numOr(rec?.stats?.atk) * (1 + gear.atk) };
      });
      const spreadFrom = function* (target) {
        if (!target) return null;
        const { uid } = target;
        const key = base.get(uid);
        const [row, col] = parseKey(key);
        const bossShellTiles = new Set();
        for (const r of [row - 1, row, row + 1]) {
          for (const c of [col - 1, col, col + 1]) {
            if (r !== row || c !== col) bossShellTiles.add(tileKey(r, c));
          }
        }
        const fixed = new LayoutPlan([[uid, key]]);
        fixed.dirs.set(uid, planDir(base, uid));
        const spaced = yield* planLayoutSteps(m, ps, chosen, { ...layout, bossShellTiles }, { measure: true, fixed });
        return spaced.size === base.size ? spaced : null;
      };
      if (shell) shellSpacing = yield* spreadFrom(targets.reduce((top, row) => row.atk > (top?.atk || 0) ? row : top, null));
      // [ASSUMED] The sword and hammer can strike a different center from the
      // shell. Try protecting the damage dealers around the lowest-ATK ally.
      if (dive) diveSpacing = yield* spreadFrom(targets.reduce((low, row) => row.atk < (low?.atk ?? Infinity) ? row : low, null));
    }
    const beast = ps._botPublishedBeastHold && publishedBeastBlock(m, spawn?.enemyKey);
    const bossOverride = group && (beast || ps._botPublicLeaderHold) && gd.wave(group.wave.templateId)?.overrides?.[spawn?.enemyKey];
    const blockingRecord = beast && bossOverride?.talents ? { ...enemy, talents: bossOverride.talents } : enemy;
    const blocking = blockingRecord && model.routes.some(route => route.lead && !route.fly) ? leaderBlockProfile(blockingRecord) : null;
    if (blocking && beast) blocking.capacity = beast.overload;
    if (model.lead) {
      const target = { ...layout, body: FA_BODY_WEIGHT * 1.4, fixedLeader: true, leaderHitbox: true, fixedBossMelee: true };
      reserveLayout = target;
      counter = yield* planLayoutSteps(m, ps, chosen, target, { measure: true });
      if (ps._botFixedBossScope) {
        const start = group.wave.routes[spawn.routeIndex]?.start;
        const center = start && boardTileOf(group.side === 'R' ? 'bossR' : 'bossL', ...start);
        const site = center && fixedBossScopeTile(m, ps, chosen, counter, model.lead.tiles, center);
        if (site) {
          const fixed = new LayoutPlan([[site.uid, site.key]]);
          fixed.dirs.set(site.uid, site.dir);
          const plan = yield* planLayoutSteps(m, ps, chosen, target, { measure: true, fixed });
          if (plan.size === base.size) scopeFormation = plan;
        }
      }
      if (ps._botChenSwordPlacement) {
        const formation = counter.size === base.size ? counter : base;
        chenSword = chenSwordPlacement(m, ps, chosen, formation, model, group, spawn, enemy);
      }
      if (ps._botHiddenChainSpacing && Number(enemy?.talents?.bb?.['Summon.attack@hit_times']) > 0) {
        const spaced = yield* planLayoutSteps(m, ps, chosen, { ...target, bossChainSpacing: true }, { measure: true });
        if (spaced.size === base.size) chainSpacing = spaced;
      }
      if (ps._botBossHealTrial && chosen.some(piece => isHealer(gd.chess(piece.id)))) {
        supported = yield* planLayoutSteps(m, ps, chosen, { ...target, bossHealing: true }, { measure: true });
      }
      if (ps._botBossDefenseCare && enemy?.abilities?.some(({ text }) => text === '同时攻击防御最高的两个单位')) {
        const reference = counter.size === base.size ? counter : base;
        const defense = piece => {
          const raw = rangeRec(ps, gd.chess(piece.id));
          const extra = (piece.items || []).flatMap(item => gd.item(item.id)?.buffs || []).reduce((sum, buff) =>
            sum + (buff.bbStr?.key === FA_STAT_BUFF ? numOr(buff.bb?.def) : 0), 0);
          return numOr(raw?.stats?.def) * (1 + extra);
        };
        const exposed = chosen.filter(piece => piece.kind === 'chess' && reference.has(piece.uid))
          .map(piece => [piece, defense(piece)]).sort((a, b) => b[1] - a[1] || a[0].uid - b[0].uid).slice(0, 2);
        const care = new Map(exposed.filter(([piece]) => !['unyield', 'musha', 'reaper'].includes(gd.chess(piece.id)?.subProfessionId))
          .map(([piece]) => [reference.get(piece.uid), 1]));
        // [ASSUMED] Try keeping these attack targets in one medic's range
        // while the current damage dealers keep their firing angles.
        if (care.size) defenseCare = contactHealingAlternative(m, ps, chosen, reference, true, care);
      }
      if (ps._botBossReleaseAllies && enemy?.abilities?.some(({ text }) => /所在地块召唤.*捆绑/.test(text))) {
        const trial = yield* planLayoutSteps(m, ps, chosen, { ...target, bossReleaseAllies: true }, { measure: true });
        if (trial.size === base.size) releaseAllies = trial;
      }
      if (ps._botVisibleBossColumnSpread
        && enemy?.abilities?.some(({ text }) => /整列.{0,6}我方单位/.test(text))) {
        const spaced = yield* planLayoutSteps(m, ps, chosen,
          { ...target, bossHealing: true, bossColumnSpread: true }, { measure: true });
        if (spaced.size === base.size) columnSpacing = spaced;
      }
      if ((ps._botBossPartTrial || ps._botReviewHiddenFlyingArmor)
        && enemy?.skills?.some(skill => skill.prefabKey === 'LaunchArmor')) {
        const start = group.wave.routes[spawn.routeIndex]?.start;
        if (start) {
          const [row, col] = start;
          // [ASSUMED] Cover each armor unit at its published flank and
          // the nearby outward tiles, before it can pass multiple operators.
          const field = group.side === 'R' ? 'bossR' : 'bossL';
          const leaderPartTiles = new Set([-3, -2, -1, 1, 2, 3].map(offset => tileKey(...boardTileOf(field, row, col + offset))));
          const flyingArmor = ps._botFlyingBossArmor || ps._botReviewHiddenFlyingArmor ? gd.enemy('enemy_9027_acfnca')?.stats : null;
          parts = yield* planLayoutSteps(m, ps, chosen, { ...target, leaderPartTiles, flyingArmor }, { measure: true });
        }
      }
    } else if (blocking) {
      counter = yield* planLayoutSteps(m, ps, chosen, { ...layout, leaderBlock: blocking }, { measure: true });
      if (ps._botPublicLeaderHold || beast) {
        const override = bossOverride;
        if (override?.talents?.bb) {
          const current = { ...enemy, stats: { ...enemy.stats, ...override.stats },
            talents: { bb: { ...enemy.talents?.bb, ...override.talents.bb } }, skills: override.skills ?? enemy.skills };
          const block = leaderBlockProfile(current);
          if (block && beast) block.capacity = beast.overload;
          else if (block && ps._botPublicLeaderHold === 'conservative') block.capacity = Math.max(block.capacity, 2);
          const radius = Number(current.talents.bb['Trample.range_radius']) || 0;
          if (block && radius > 0 && chosen.some(piece => frontlineBlockCount(piece, gd.chess(piece.id)) >= block.capacity)) {
            // [ASSUMED] Use the stage resistance and keep supporting fire
            // outside the boss splash while the blocker holds its route.
            const trial = yield* planLayoutSteps(m, ps, chosen, { ...layout, hold: 9, healHold: 2,
              leaderBlock: block, leaderHitbox: true, leaderContactSplash: radius }, { measure: true });
            if (trial.size === base.size) publicLeaderHold = trial;
          }
        }
      }
      const splash = ps._botBossContactSplash ? Math.max(Number(enemy.talents?.bb?.['Trample.range_radius']) || 0,
        Number(enemy.skills?.find(skill => skill.prefabKey === 'CombatAoe')?.bb?.range_radius) || 0) : 0;
      if (splash && chosen.some(piece => frontlineBlockCount(piece, gd.chess(piece.id)) >= blocking.capacity)) {
        // [ASSUMED] Hold the damage-reducing leader and keep its splash
        // away from the other operators firing into the same contact.
        const spaced = yield* planLayoutSteps(m, ps, chosen, { ...layout, leaderBlock: blocking,
          leaderHitbox: true, leaderContactSplash: splash }, { measure: true });
        if (spaced.size === base.size) splashHold = spaced;
      }
      const chain = enemy?.talents?.bb;
      const chainRadius = Number(chain?.['Passive.attack@projectile_range']);
      if (ps._botHiddenWalkingChain && chain?.['Charge.attack@chain.atk_scale'] > 0 && chainRadius > 0) {
        // [ASSUMED] Plan one supported hold to remove the walking shield,
        // with nearby damage dealers outside the public jump radius.
        const spaced = yield* planLayoutSteps(m, ps, chosen, { ...layout, leaderBlock: blocking,
          hold: 6, healHold: 2, leaderHitbox: true, bossChainSpacing: chainRadius }, { measure: true });
        if (spaced.size === base.size) chainSpacing = spaced;
      }
      const chainReady = !ps._botChainReviewAfterTeamReady || m.alivePlayers().every(mate => mate === ps || mate.ready);
      if (ps._botHiddenChainContact && chainReady && chain?.['Charge.attack@chain.atk_scale'] > 0 && chainRadius > 0) {
        const pulse = Number(enemy.skills?.find(skill => skill.prefabKey === 'Discharge')?.bb?.range_radius) || 0;
        // [ASSUMED] Keep the blocker in healing range with fire from outside
        // the first link. Use the published pulse radius when it is larger.
        const spaced = yield* planLayoutSteps(m, ps, chosen, { ...layout,
          leaderBlock: blocking, leaderHitbox: true, hold: 9, healHold: 2,
          leaderContactSplash: Math.max(chainRadius, pulse) }, { measure: true });
        if (spaced.size === base.size) {
          chainContact = spaced;
          if (ps._botHiddenStrongerChainHold) chainReview = {
            route: model.routes.find(candidate => candidate.lead && !candidate.fly), capacity: blocking.capacity,
          };
        }
      }
      if (ps._botHiddenAlternateHold) {
        const route = model.routes.find(candidate => candidate.lead && !candidate.fly);
        const holders = chosen.filter(piece => frontlineBlockCount(piece, gd.chess(piece.id)) >= blocking.capacity)
          .sort((a, b) => frontlinePriority(b, gd.chess(b.id)) - frontlinePriority(a, gd.chess(a.id)) || a.uid - b.uid);
        for (const piece of holders) {
          const sites = route.tiles.filter(key => model.ground.has(key) && key !== counter.get(piece.uid)
            && ps._legal(piece, ...parseKey(key)));
          if (!sites.length) continue;
          const key = sites[Math.floor(sites.length / 2)];
          const fixed = new LayoutPlan([[piece.uid, key]]);
          fixed.dirs.set(piece.uid, planDir(counter, piece.uid));
          // [ASSUMED] Try one other supported hold for a leader that takes
          // more damage while blocked. Replan the rest around that contact.
          const plan = yield* planLayoutSteps(m, ps, chosen, { ...layout, hold: 8, leaderBlock: blocking, leaderHitbox: true },
            { measure: true, fixed });
          if (plan.size === base.size) alternateHold = plan;
          break;
        }
      }
    }
  }
  const reserves = [];
  for (const alternate of alternates) {
    const reserve = yield* planLayoutSteps(m, ps, alternate.set, reserveLayout, { measure: true });
    if (reserve.size !== base.size) continue;
    reserve.lineup = new Set(alternate.set.map(piece => piece.uid));
    reserve.swaps = alternate.swaps;
    reserves.push(reserve);
    if (ps._botHiddenDirectReserve && alternate.swaps.length === 1) {
      const [[out, incoming]] = alternate.swaps;
      const tile = base.get(out);
      const piece = alternate.ins.find(member => member.uid === incoming);
      if (tile && piece && ps._legal(piece, ...parseKey(tile))) {
        // [ASSUMED] Compare the replacement on the same tile before
        // moving the rest of the firing and support line.
        const direct = new LayoutPlan(base);
        direct.dirs = new Map(base.dirs);
        direct.delete(out);
        direct.dirs.delete(out);
        direct.set(incoming, tile);
        direct.dirs.set(incoming, planDir(base, out));
        direct.lineup = reserve.lineup;
        direct.swaps = reserve.swaps;
        reserves.push(direct);
      }
    }
  }
  let aimed = null;
  if (ps._botHiddenExtraFacing) {
    aimed = new LayoutPlan(base);
    aimed.dirs = new Map(base.dirs);
    aimAtFixedLeader(m, ps, chosen, [aimed], true);
  }
  let aimedPath = null;
  if (ps._botHiddenRouteFacing) {
    const reference = counter || base;
    aimedPath = new LayoutPlan(reference);
    aimedPath.dirs = new Map(reference.dirs);
    aimAlongLeaderRoute(m, ps, chosen, aimedPath);
  }
  const rescueReview = ps._botConfirmBossRelease && releaseAllies;
  const plans = distinctPlans([base, hold, escorts, counter, chenSword, supported, defenseCare,
    rescueReview ? null : releaseAllies, ps._botReviewHiddenFlyingArmor ? null : parts, ...reserves,
    layerPlan, aimed, aimedPath, alternateHold, shellSpacing, diveSpacing, droneCover, chainSpacing, splashHold, scopeFormation,
    publicLeaderHold, columnSpacing].filter(Boolean));
  const needsGearDamage = !ps._botHiddenArtsGearOnly
    || ps.itemCards().some(item => bossGearMod(ps, (ps.gd || m.gd).item(item.id)));
  const leads = ps._botVisibleBossEquipment && needsGearDamage && faCountsLead(m, ps) ? [] : null;
  const armorIsolation = ps._botReviewVisibleArmorIsolation;
  const reviewSingleBossPlan = armorIsolation
    || (ps._botReviewCurrentShellLineup && (ps._botConfirmBladeIntercept || ps._botConfirmIsolatedShellTarget));
  if (plans.length < 2 && !leads && !chainContact && !linkedParts.length && !reviewSingleBossPlan
    && !ps._botHiddenSoloScreen && !ps._botConfirmedLocalHiddenGate && !ps._botReviewGearSummons
    && !ps._botReviewHiddenFixedCoverage && !ps._botReviewFinalFixedCoverage && !ps._botReviewBossColumnPath
    && !ps._botReviewBossBindRoute && !ps._botReviewBossHealthTargets && !ps._botReviewHiddenHitCount
    && !ps._botReviewFinalPrepFacing && !ps._botReviewFinalCarryHealing && !ps._botReviewHiddenTeamFixedCoverage) return base;
  const byUid = new Map([...chosen, ...alternates.flatMap(alternate => alternate.ins)].map(piece => [piece.uid, piece]));
  const alive = ps._botBossLastSeatClock || ps._botBossReadyPairClock ? m.alivePlayers() : [];
  const readyPair = ps._botBossReadyPairClock && alive.length === 2 ? visibleBossMateInput(m, ps, { onlyReady: true }) : null;
  // The board forecast has no reserves for the partner. Keep the existing
  // trial when the public bond can summon those reserves into this fight.
  const readyMate = readyPair && (readyPair.bonds?.kazimierzShip?.tier ?? 0) < 2
    ? alive.find(player => player.playerId === readyPair.playerId) : null;
  const clockLp = readyMate ? ps.lp + readyMate.lp : ps._botBossLastSeatClock && alive.length === 1 ? ps.lp : 0;
  const useClock = clockLp > 0;
  const hasTeam = (ps._botPreviewBossOvertime || useClock)
    && m.order.filter(player => !player.left).length > 1;
  const gd = ps.gd || m.gd;
  const overtime = hasTeam ? gd.bossOvertimeAfter : 0;
  const afterReal = hasTeam ? gd.bossOvertimeAfterReal : gd.bossLevelTime(m.round) || gd.bossOvertimeAfterReal;
  const drain = useClock ? gd.bossOvertimeDrainReal : 0;
  const windowTicks = drain > 0 ? Math.ceil((afterReal + Math.ceil(clockLp / drain)) * gd.combatTimeScale * 30) : 0;
  const ticks = Math.max(faRehearsalTicks(m), Math.round(overtime * 30), windowTicks);
  const mate = readyMate ? readyPair : ps._botVisibleBossPair ? visibleBossMateInput(m, ps)
    : ps._botReadyBossPair ? visibleBossMateInput(m, ps, { onlyReady: true }) : null;
  if (ps._botReadyBossPair && mate) {
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    budget.readyBossPair = mate.playerId;
    ps._botBudget = budget;
  }
  const gateTrials = layerTarget != null ? [] : null;
  const layersOfPlan = gateTrials ? [] : null;
  const poolOfPlan = useClock ? [] : null;
  const trials = plans.map((plan, index) => () => {
    const options = visibleBossBattleOptions(m, ps, plannedBoard(byUid, plan), ticks / 30, mate, plan.swaps);
    if (options && gateTrials) {
      const own = options.players.find(input => input.playerId === ps.playerId);
      layersOfPlan[index] = activatedLayers(own?.bonds);
    }
    if (options && useClock) for (const player of options.players) player.lpForBoss = clockLp;
    const battle = options ? m.newBattle(options, { preview: true }) : null;
    if (leads && battle) leads[index] = recordLeaderDamage(battle, ps.playerId);
    if (battle && useClock) {
      poolOfPlan[index] = options.sharedBoss;
      return limitVisibleBossPreview(battle, options.sharedBoss, clockLp, time => gd.bossOvertimeDue(time, afterReal));
    }
    return battle;
  });
  let choice = 0, best = -Infinity;
  const scorePair = mate ? (result, index) => {
    if (result?.errors || result?.synthetic) return;
    const seats = [result?.perPlayer?.[ps.playerId], result?.perPlayer?.[mate.playerId]];
    if (seats.some(seat => !seat)) return;
    const leaks = seats.reduce((sum, seat) => sum + seat.leaked.filter(leak => leak && leak.counted !== false).length, 0);
    const damage = seats.reduce((sum, seat) => sum + (seat.bossDamage || 0), 0);
    const score = damage * Math.max(0, 1 - leaks / FA_LEAK_SECONDS);
    if (score > best) { best = score; choice = index; }
  } : null;
  let clockChoice = null;
  const onComplete = gateTrials || useClock ? (result, index) => {
    scorePair?.(result, index);
    const seat = result?.perPlayer?.[ps.playerId];
    if (!seat || result.errors || result.synthetic) return;
    if (useClock) {
      const pool = poolOfPlan[index];
      if (pool && (!clockChoice || pool.hp < clockChoice.hp
        || (pool.hp === 0 && clockChoice.hp === 0 && result.time < clockChoice.time))) {
        clockChoice = { index, hp: pool.hp, time: result.time };
      }
    }
    if (!gateTrials) return;
    const ally = ps._botPartialGateCandidate && mate ? result.perPlayer?.[mate.playerId] : null;
    const seats = ally ? [seat, ally] : [seat];
    gateTrials[index] = { index, layers: layersOfPlan[index], cleared: result.reason === 'cleared',
      damage: seats.reduce((sum, member) => sum + (member.bossDamage || 0), 0),
      leaks: seats.reduce((sum, member) => sum + member.leaked.filter(leak => leak && leak.counted !== false).length, 0) };
  } : scorePair;
  const run = new RehearsalRun(trials, ps.playerId, ticks + 1, {
    prune: false, stage: useClock ? 0 : Math.min(8, plans.length), onComplete,
  });
  while (!run.run(() => run.spent >= 128)) yield;
  let index = clockChoice?.index ?? (mate ? choice : run.score.index);
  if (readyMate && clockChoice) {
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    budget.bossClockPair = { playerId: readyMate.playerId, changed: index !== choice };
    ps._botBudget = budget;
  }
  const reference = gateTrials?.[index];
  if (reference && reference.layers < layerTarget) {
    // [ASSUMED] A formation near the disclosed unlock threshold may
    // lock in more layers within a small damage budget and without extra leaks.
    const keepsClear = trial => !ps._botGateKeepPredictedClear || !reference.cleared || trial.cleared;
    const contender = gateTrials.filter(trial => trial.layers >= layerTarget && trial.leaks <= reference.leaks && keepsClear(trial)
      && trial.damage >= 0.97 * reference.damage).sort((a, b) => b.damage - a.damage || b.layers - a.layers)[0];
    if (contender) index = contender.index;
    else if (ps._botPartialGateCandidate) {
      // [ASSUMED] Allow one seat to contribute part of the public shortfall
      // only when the pair's rehearsed clear remains effectively as strong.
      const minGain = Math.min(5, layerTarget - reference.layers);
      const progress = gateTrials.filter(trial => trial.layers >= reference.layers + minGain && keepsClear(trial)
        && trial.leaks <= reference.leaks && trial.damage >= 0.997 * reference.damage)
        .sort((a, b) => b.layers - a.layers || b.damage - a.damage)[0];
      if (progress) index = progress.index;
    }
  }
  if (Number.isFinite(run.score.leaks) && leads?.[index]?.size) {
    ps._botFaLead = { round: m.round, lead: leads[index] };
  }
  if (rescueReview && !useClock && !leads && distinctPlans([...plans, releaseAllies]).length > plans.length
    && (yield* confirmBossFormation(m, ps, [plans[index], releaseAllies], byUid, ticks, mate))) return releaseAllies;
  let selected = plans[index];
  const selectedPartReview = ps._botReviewHiddenLinkedSelected && !selected.lineup && !selected.summonMoves?.length;
  if (linkedParts.length && ((!useClock && !leads) || selectedPartReview)) {
    const window = selectedPartReview ? visibleBossTeamWindow(m, true) : null;
    const partner = selectedPartReview ? visibleBossMateInput(m, ps, { onlyReady: true }) : mate;
    for (const plan of linkedParts) {
      if (distinctPlans([selected, plan]).length < 2 || (selectedPartReview && !window)) continue;
      const leadReview = selectedPartReview && leads ? {} : null;
      const accepted = yield* confirmBossFormation(m, ps, [selected, plan], byUid, ticks, partner,
        selectedPartReview ? { leadReview, publicWindow: window, keepSharedLife: true, minimumDamageGain: 0.02 } : undefined);
      if (!accepted && !selectedPartReview) continue;
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      if (selectedPartReview) (budget.hiddenSelectedLinkedReview ??= []).push({ accepted, paired: !!partner });
      if (accepted) budget.linkedBossPartsPicked = true;
      ps._botBudget = budget;
      if (!accepted) continue;
      if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
      selected = plan;
      if (selectedPartReview) break;
    }
  }
  if (chainContact && !useClock && !leads && distinctPlans([plans[index], chainContact]).length > 1
    && (yield* confirmBossFormation(m, ps, [plans[index], chainContact], byUid, ticks, mate))) selected = chainContact;
  if (chainReview?.route && !useClock && !leads) {
    const reinforced = strongerChainBlocker(ps, selected, byUid, chainReview.route, chainReview.capacity);
    if (reinforced && (yield* confirmBossFormation(m, ps, [selected, reinforced], byUid, ticks, mate))) return reinforced;
  }
  if (ps._botReviewHiddenChainSelected && chainReview?.route && !selected.summonMoves?.length) {
    const reinforced = strongerChainBlocker(ps, selected, byUid, chainReview.route, chainReview.capacity);
    const window = visibleBossTeamWindow(m, true);
    const partner = visibleBossMateInput(m, ps, { onlyReady: true });
    for (const [plan, kind] of [[reinforced, 'blocker'], [selected.lineup ? null : chainContact, 'spacing']]) {
      if (!plan || !window || distinctPlans([selected, plan]).length < 2) continue;
      const leadReview = leads ? {} : null;
      const accepted = yield* confirmBossFormation(m, ps, [selected, plan], byUid, ticks, partner,
        { leadReview, publicWindow: window, keepSharedLife: true, minimumDamageGain: 0.02 });
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      (budget.hiddenSelectedChainReview ??= []).push({ kind, accepted, paired: !!partner });
      ps._botBudget = budget;
      if (!accepted) continue;
      if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
      selected = plan;
      break;
    }
  }
  const scopeReview = ps._botFixedBossScopeReview && !selected.lineup && !useClock && !leads
    && chosen.some(piece => piece.items?.some(item => (ps.gd || m.gd).item(item.id)?.buffs
      ?.some(buff => buff.bbStr?.key === DISTANCE_DAMAGE)));
  if (scopeReview) {
    const model = fieldModel(m, ps, true, null, false, true);
    const group = bossWaveOf(m, ps);
    const spawn = group?.wave.spawns.find(entry => entry.tag === 'boss');
    const start = spawn && group.wave.routes[spawn.routeIndex]?.start;
    if (model.lead && start) {
      const center = boardTileOf(group.side === 'R' ? 'bossR' : 'bossL', ...start);
      const site = fixedBossScopeTile(m, ps, chosen, selected, model.lead.tiles, center, true);
      if (site) {
        // [ASSUMED] Preserve every other tile and carrier. Only keep the
        // new firing tile if the leader and escort rehearsal agrees twice.
        const sight = new LayoutPlan(selected);
        sight.dirs = new Map(selected.dirs);
        sight.set(site.uid, site.key);
        sight.dirs.set(site.uid, site.dir);
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.bossScopeReview = { uid: site.uid, accepted: false };
        ps._botBudget = budget;
        if (yield* confirmBossFormation(m, ps, [selected, sight], byUid, ticks, mate)) {
          budget.bossScopeReview.accepted = true;
          selected = sight;
        }
      }
    }
  }
  if (ps._botFixedBossMeleeContact && !selected.lineup && !useClock && !leads) {
    // The pair shares one leader. Use its published world position on both sides.
    const seat = Object.assign(Object.create(ps), { _botSharedLeaderRoute: true, _botPathFixedLeader: null });
    const model = fieldModel(m, seat, true, null, false, true);
    const site = fixedBossMeleeContact(m, ps, chosen, selected, model);
    if (site) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      const accepted = yield* confirmBossFormation(m, ps, [selected, site.plan], byUid, ticks, mate);
      budget.fixedBossMeleeContact = { uid: site.uid, accepted };
      ps._botBudget = budget;
      if (accepted) selected = site.plan;
    }
  }
  const ordinaryFixedReview = (ps._botReviewHiddenFixedCoverage && !useClock) || ps._botReviewFinalFixedCoverage;
  const nearHiddenReview = ps._botReviewHiddenTeamFixedCoverage && !selected.summonMoves?.length;
  const nearFinalReview = (ps._botReviewNearFinalClear || nearHiddenReview) && !selected.summonMoves?.length;
  const nearClearFraction = nearHiddenReview ? 0.15 : 0.04;
  if (ordinaryFixedReview || nearFinalReview) {
    const allowPending = nearFinalReview && ps._botAllowPendingFinalPosition && m.alivePlayers().length >= 3;
    const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
    const protectEscorts = !!ps._botKeepHiddenEscortPaths || (nearFinalReview && !ordinaryFixedReview);
    const seat = Object.assign(Object.create(ps), {
      _botSharedLeaderRoute: true, _botPathFixedLeader: null, _botExactBossEscortRoutes: protectEscorts,
    });
    const model = fieldModel(m, seat, true, null, false, true);
    const reviewed = new Set();
    const swaps = ps._botHiddenFixedCoverageSwap ? [false, true]
      : ps._botHiddenFixedCoverageFollowup ? [false, false, false]
        : ps._botHiddenSafeAimRetry ? [false, false] : [false];
    let acceptedFixed = false;
    for (const [attempt, swapOnly] of swaps.entries()) {
      const site = fixedBossMeleeContact(m, ps, roster, selected, model, {
        expandCoverage: true, reviewed, swapOnly, protectEscorts, turnOnly: !!ps._botFinalFixedTurnOnly || !ordinaryFixedReview,
      });
      if (!site) continue;
      if (ps._botHiddenFixedCoverageSwap || ps._botHiddenFinalClockWindow || ps._botReviewFinalFixedCoverage
        || ps._botKeepHiddenCoverageRoster || nearFinalReview) {
        site.plan.lineup = selected.lineup;
        site.plan.swaps = selected.swaps;
      }
      reviewed.add(site.uid);
      const partner = visibleBossMateInput(m, ps, { onlyReady: true });
      const leadReview = leads ? {} : null;
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      const publicWindow = (ps._botHiddenFinalClockWindow || ps._botReviewFinalFixedCoverage)
        && visibleBossTeamWindow(m, ps._botVisibleHiddenClockLp);
      let accepted = ordinaryFixedReview && (yield* confirmBossFormation(m, ps, [selected, site.plan], byUid, ticks, partner,
        { leadReview, publicWindow, keepSharedLife: !!ps._botVisibleHiddenClockLp }));
      const closeWindow = !accepted && (nearFinalReview || (ps._botHiddenNearWinAim && protectEscorts))
        ? visibleBossTeamWindow(m, true) : null;
      const closeMate = allowPending && closeWindow ? visibleBossMateInput(m, ps) : partner;
      const otherField = nearFinalReview && ps._botFinalPositionTeamForecast && closeWindow
        ? visibleReadyBossRemainder(m, ps, closeWindow.ticks / 30, closeMate, !!allowPending) : null;
      const trialAudit = otherField ? [] : null;
      const closeTrial = closeWindow && otherField !== undefined;
      if (closeTrial) {
        const forecast = otherField ? Object.assign(Object.create(ps), { _botBossPrepBondLayers: true, _botBossExactPrepDirection: true }) : ps;
        accepted = yield* confirmBossFormation(m, forecast, [selected, site.plan], byUid, ticks, closeMate,
          { leadReview, publicWindow: closeWindow, keepSharedLife: true, minimumDamageGain: 0.005,
            maximumRemainingFraction: nearFinalReview ? nearClearFraction : 0.08, requireBossClear: nearFinalReview, otherField, trialAudit,
            clearBuffer: otherField?.pendingSeats ? 8 : 0 });
      }
      const decision = { uid: site.uid, accepted, paired: !!(closeTrial ? closeMate : partner),
        ...(publicWindow && { previewTicks: publicWindow.ticks }),
        ...(publicWindow && ps._botVisibleHiddenClockLp && { previewSharedLife: publicWindow.lp }),
        ...(closeTrial && { closeReview: true }), ...(otherField && { bothFields: true, pendingSeats: otherField.pendingSeats, trialAudit }) };
      if (ps._botReviewFinalFixedCoverage) budget.finalFixedCoverage = decision;
      else if (nearFinalReview) budget.nearFinalClearReview = decision;
      else if (swapOnly) budget.hiddenFixedCoverageSwap = decision;
      else if (attempt === 0) budget.hiddenFixedCoverage = decision;
      else (budget.hiddenFixedCoverageFollowup ??= []).push(decision);
      ps._botBudget = budget;
      if (accepted) {
        acceptedFixed = true;
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        selected = site.plan;
        if (ps._botHiddenSafeAimRetry) break;
      }
    }
    if (nearFinalReview && ps._botReviewNearFinalRelocation && !acceptedFixed) {
      const site = fixedBossMeleeContact(m, ps, roster, selected, model, {
        expandCoverage: true, protectEscorts: true, moveOnly: true,
      });
      const window = visibleBossTeamWindow(m, nearHiddenReview);
      if (site && window) {
        site.plan.lineup = selected.lineup;
        site.plan.swaps = selected.swaps;
        const forecast = Object.assign(Object.create(ps), { _botBossPrepBondLayers: true, _botBossExactPrepDirection: true });
        const leadReview = leads ? {} : null;
        const partner = visibleBossMateInput(m, ps, { onlyReady: !allowPending });
        const otherField = ps._botFinalPositionTeamForecast
          ? visibleReadyBossRemainder(m, ps, window.ticks / 30, partner, !!allowPending) : null;
        if (otherField !== undefined) {
          const trialAudit = otherField ? [] : null;
          const accepted = yield* confirmBossFormation(m, forecast, [selected, site.plan], byUid, ticks, partner,
            { leadReview, publicWindow: window, keepSharedLife: true, minimumDamageGain: 0.005,
              maximumRemainingFraction: nearClearFraction, requireBossClear: true, otherField, trialAudit,
              clearBuffer: otherField?.pendingSeats ? 8 : 0 });
          const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
          budget.nearFinalRelocation = { uid: site.uid, accepted, paired: !!partner,
            ...(otherField && { bothFields: true, pendingSeats: otherField.pendingSeats, trialAudit }) };
          ps._botBudget = budget;
          if (accepted) {
            if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
            selected = site.plan;
          }
        }
      }
    }
  }
  if (ps._botReviewBossColumnPath) {
    const group = bossWaveOf(m, ps);
    const spawn = group?.wave.spawns.find(entry => entry.tag === 'boss');
    const enemy = spawn && gd.enemy(spawn.enemyKey);
    if (enemy?.abilities?.some(({ text }) => /整列.{0,6}我方单位/.test(text))) {
      const probe = Object.assign(Object.create(ps), {
        _botSharedLeaderRoute: true, _botPath: null, _botPathBody: null, _botPathFixedLeader: null,
      });
      const model = fieldModel(m, probe, true, null, false, true);
      const path = model.lead && ps._botReviewBossColumnHitbox ? model.lead.tiles
        : new Set(model.routes.filter(route => route.lead).flatMap(route => route.tiles));
      if ((!model.lead || ps._botReviewBossColumnHitbox) && path.size > 1) {
        const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
        const plan = yield* planLayoutSteps(m, probe, roster, {
          ...layout, bossColumnSpread: true, bossColumnTiles: path, leaderHitbox: true,
          bossHealing: true, leaderRouteWeight: 1.2, fixedLeader: true,
        }, { measure: true });
        if (plan.size === selected.size && distinctPlans([selected, plan]).length > 1) {
          plan.lineup = selected.lineup;
          plan.swaps = selected.swaps;
          const partner = visibleBossMateInput(m, ps, { onlyReady: !ps._botReviewBossColumnMate });
          const leadReview = leads ? {} : null;
          const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
          const accepted = yield* confirmBossFormation(m, ps, [selected, plan], byUid, ticks, partner,
            { leadReview, publicWindow: visibleBossTeamWindow(m) });
          budget.bossColumnPathReview = { accepted, paired: !!partner };
          ps._botBudget = budget;
          if (accepted) {
            if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
            selected = plan;
          }
        }
      }
    }
  }
  if (ps._botReviewHiddenMovingCoverage && !useClock) {
    const probe = Object.assign(Object.create(ps), {
      _botSharedLeaderRoute: true, _botLeaderBlock: true,
      _botPath: null, _botPathBody: null, _botPathFixedLeader: null,
    });
    const model = fieldModel(m, probe, true, null, false, true);
    if (!model.lead && model.routes.some(route => route.lead && route.tiles.length > 1)) {
      // [ASSUMED] Use a walking leader's actual public route as the
      // aiming area, with legal interception points for the blockers.
      const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
      const plan = yield* planLayoutSteps(m, probe, roster, {
        ...layout, fixedLeader: true, leaderHitbox: true, leaderRouteWeight: 1.25, fixedBossMelee: true,
      }, { measure: true });
      if (plan.size === selected.size && distinctPlans([selected, plan]).length > 1) {
        plan.lineup = selected.lineup;
        plan.swaps = selected.swaps;
        const partner = visibleBossMateInput(m, ps, { onlyReady: true });
        const leadReview = leads ? {} : null;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        const accepted = yield* confirmBossFormation(m, ps, [selected, plan], byUid, ticks, partner, { leadReview });
        budget.hiddenMovingCoverage = { accepted, paired: !!partner };
        ps._botBudget = budget;
        if (accepted) {
          if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
          selected = plan;
        }
      }
    }
  }
  if (ps._botConfirmSharedBossRoute && !useClock && !leads) {
    // [ASSUMED] Keep the normally chosen roster. Test its layout
    // against the shared leader's disclosed world position and path.
    const probe = Object.assign(Object.create(ps), {
      _botSharedLeaderRoute: true, _botPath: null, _botPathBody: null, _botPathFixedLeader: null,
    });
    const roster = selected.lineup ? [...selected.lineup].flatMap(uid => byUid.has(uid) ? [byUid.get(uid)] : []) : chosen;
    const params = { ...layout, fixedLeader: true, leaderHitbox: true, fixedBossMelee: true };
    const plan = yield* planLayoutSteps(m, probe, roster, params, { measure: true });
    if (plan.size === selected.size && distinctPlans([selected, plan]).length > 1) {
      plan.lineup = selected.lineup;
      plan.swaps = selected.swaps;
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      const accepted = yield* confirmBossFormation(m, ps, [selected, plan], byUid, ticks, mate);
      budget.sharedBossRouteReview = { accepted };
      ps._botBudget = budget;
      if (accepted) selected = plan;
    }
  }
  if (ps._botReviewGearSummons && !useClock) {
    // [ASSUMED] Protect the announced high-block targets from the opening
    // summons, or spread the guns without losing coverage on the leader.
    const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
    const blockers = roster.map(piece => [piece, frontlineBlockCount(piece, chessRec(m, piece.id, ps))]);
    const highest = Math.max(0, ...blockers.map(([, count]) => count));
    const exposed = new Map(blockers.filter(([piece, count]) => highest > 0 && count === highest && selected.has(piece.uid))
      .map(([piece]) => [selected.get(piece.uid), 1]));
    const medic = exposed.size ? contactHealingAlternative(m, ps, roster, selected, true, exposed) : null;
    const spread = yield* planLayoutSteps(m, ps, roster, {
      ...layout, bossChainSpacing: true, bossColumnSpread: true, bossHealing: true, healHold: 3,
    }, { measure: true });
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    budget.gearSummonReview = [];
    ps._botBudget = budget;
    for (const [type, plan] of [['healing', medic], ['spacing', spread]]) {
      if (plan?.size !== selected.size || distinctPlans([selected, plan]).length < 2) continue;
      plan.lineup = selected.lineup;
      plan.swaps = selected.swaps;
      const leadReview = leads ? {} : null;
      const accepted = yield* confirmBossFormation(m, ps, [selected, plan], byUid, ticks, mate, { leadReview });
      budget.gearSummonReview.push({ type, accepted });
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        selected = plan;
        break;
      }
    }
  }
  const reviewOrdinaryGate = !selected.lineup || ps._botGateBuildFromSelected;
  if (ps._botConfirmedLocalHiddenGate && (reviewOrdinaryGate || ps._botReviewGatePreparedReserve) && !useClock) {
    const existingSwaps = selected.lineup ? selected.swaps : null;
    const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
    const recruitNote = ps._botReadyGateRecruit?.round === m.round ? ps._botReadyGateRecruit : null;
    const held = recruitNote && ps.find(recruitNote.uid)?.piece;
    const reviewed = ps._botReviewMoreHiddenGateSwaps ? new Set() : null;
    for (let attempt = 0; attempt < (reviewed ? 3 : 1); attempt++) {
      const swap = (reviewOrdinaryGate ? localHiddenGateSwap(m, ps, roster, selected, held ? [held] : null, reviewed) : null)
        ?? (ps._botReviewGatePreparedReserve && !held ? localHiddenGateSwap(m, ps, roster, selected, null, reviewed, true) : null);
      if (!swap) break;
      reviewed?.add(swap.key);
      for (const piece of swap.alternate.ins) byUid.set(piece.uid, piece);
      if (existingSwaps?.length) {
        swap.plan.swaps = [...existingSwaps, ...swap.plan.swaps];
        swap.plan.summonMoves = selected.summonMoves;
      }
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      const leadReview = leads ? {} : null;
      const partner = held ? visibleBossMateInput(m, ps)
        : ps._botReadyLocalHiddenGate ? visibleBossMateInput(m, ps, { onlyReady: true }) : mate;
      const strict = ps._botHoldDamageAtHiddenGate;
      const forecastSeat = ps._botProjectOwnHiddenGateLayers
        ? Object.assign(Object.create(ps), { _botBossPrepBondLayers: true, ...(swap.preparedSwap && { _botBossExactPrepDirection: true }) }) : ps;
      const accepted = yield* confirmBossFormation(m, forecastSeat, [selected, swap.plan], byUid, ticks, partner,
        { minimumLayerGain: swap.minimumLayerGain, leadReview,
          ...(strict && { layerDamageFloor: 1, publicWindow: visibleBossTeamWindow(m),
            keepSharedLife: !!held || swap.pendingMates || swap.exchangedMinor || swap.preparedSwap || swap.alternate.swaps.length > 1 }) });
      const result = { accepted, gain: swap.gain, ...(swap.exchangedMinor && { exchangedMinor: true }),
        ...(swap.preparedSwap && { preparedSwap: true }) };
      if (reviewed) {
        const [outgoing, incoming] = swap.alternate.swaps[0];
        Object.assign(result, { from: byUid.get(outgoing)?.id, to: byUid.get(incoming)?.id,
          ...(swap.alternate.swaps.length > 1 && { swaps: swap.alternate.swaps.map(row => row.map(uid => byUid.get(uid)?.id)) }),
          ...(swap.pendingMates && { scouted: true }), ...(existingSwaps?.length && { afterLineupSwap: true }) });
      }
      if (attempt === 0) budget.localHiddenGate = result;
      else (budget.localHiddenGateAlternates ??= []).push(result);
      ps._botBudget = budget;
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        alternates.push(swap.alternate);
        selected = swap.plan;
        break;
      }
    }
  }
  if (ps._botReviewExactGateDirection) {
    const turn = finalGatePrepDirection(m, ps, byUid, selected);
    if (turn) {
      const seat = Object.assign(Object.create(ps), {
        _botBossPrepBondLayers: true, _botBossExactPrepDirection: true,
      });
      const leadReview = leads ? {} : null;
      const accepted = yield* confirmBossFormation(m, seat, [selected, turn.plan], byUid, ticks,
        visibleBossMateInput(m, ps, { onlyReady: true }), {
          leadReview, minimumLayerGain: turn.minimumLayerGain, layerDamageFloor: 1,
          publicWindow: visibleBossTeamWindow(m), keepSharedLife: true,
        });
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.finalGatePrepDirection = { accepted, id: byUid.get(turn.uid)?.id, gain: turn.gain, shortfall: turn.shortfall };
      ps._botBudget = budget;
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        selected = turn.plan;
      }
    }
  }
  if (ps._botHiddenSoloScreen) {
    const trace = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    trace.hiddenSoloContext = { hasMate: !!mate, useClock, countsLead: !!leads, rosterChanged: !!selected.lineup };
    ps._botBudget = trace;
  }
  const reviewSoloDefense = !mate && !useClock && (!leads || ps._botHiddenSoloLeadReview);
  if (ps._botReviewHiddenPrepFacing || ps._botReviewFinalPrepFacing) {
    const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
    const seat = Object.assign(Object.create(ps), {
      _botSharedLeaderRoute: true, _botPathBody: null, _botFixedBossAimRepair: true, _botBossPrepBondLayers: true,
    });
    const stackContext = { ...context(m, ps), stackCoverage: true, stackBoss: true, assault: { layout } };
    let shortfall = null;
    if (ps._botReviewFinalPrepFacing) {
      const target = hiddenCoreLayerTarget(m, ps);
      if (target != null) {
        const board = plannedBoard(byUid, selected);
        const projected = previewPlayer(seat, board, selected.swaps);
        applyVisiblePrepLayers(projected, m.rules, { includeBondGains: true });
        shortfall = target - activatedLayers(projected.bonds);
      }
    }
    const nearGate = shortfall > 0 && shortfall <= 48;
    const plan = ps._botReviewHiddenPrepFacing || nearGate
      ? yield* positionPlanSteps(m, seat, roster, selected, stackContext, { facingOnly: true }) : null;
    if (plan && distinctPlans([selected, plan]).length > 1) {
      plan.lineup = selected.lineup;
      plan.swaps = selected.swaps;
      plan.summonMoves = selected.summonMoves;
      const partner = visibleBossMateInput(m, ps, { onlyReady: true });
      const leadReview = leads ? {} : null;
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      // [ASSUMED] Keep the firing and blocking positions. Use the actual
      // visible prep effects to verify the proposed layers and boss damage.
      const accepted = yield* confirmBossFormation(m, seat, [selected, plan], byUid, ticks, partner,
        { leadReview, minimumLayerGain: 1, layerDamageFloor: 1, publicWindow: visibleBossTeamWindow(m, true), keepSharedLife: true });
      budget.hiddenPrepFacing = { accepted, ...(nearGate && { shortfall }) };
      ps._botBudget = budget;
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        selected = plan;
      }
    }
  }
  if (ps._botReviewHiddenEscortBlock && !selected.lineup) {
    const probe = Object.assign(Object.create(ps), {
      _botPath: null, _botPathBody: null, _botPathFixedLeader: null, _botModelBossEscortBlock: true,
    });
    const model = fieldModel(m, probe, true, null, false, true);
    if (model.routes.some(route => route.minimumBlock > 1)) {
      const hold = ps._botReviewLocalEscortBlock ? localBossEscortBlock(m, probe, chosen, selected, model.routes)
        : yield* planLayoutSteps(m, probe, chosen, { ...layout, minimumEscort: true, hold: 9, healHold: 3, fixedLeader: true },
          { measure: true });
      if (hold?.size === selected.size && distinctPlans([selected, hold]).length > 1) {
        const partner = visibleBossMateInput(m, ps);
        const leadReview = leads ? {} : null;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        // [ASSUMED] Keep leader damage while preventing the published
        // multi-block escorts from reaching the objective.
        const accepted = yield* confirmBossFormation(m, ps, [selected, hold], byUid, ticks, partner,
          { leadReview, publicWindow: visibleBossTeamWindow(m), keepSharedLife: true, minimumLeakSaving: 2 });
        budget.hiddenEscortBlock = { accepted, paired: !!partner };
        ps._botBudget = budget;
        if (accepted) {
          if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
          selected = hold;
        }
      }
    }
  }
  if (ps._botReviewHiddenFlyingArmor && parts && !selected.lineup && parts.size === selected.size
    && distinctPlans([selected, parts]).length > 1) {
    const partner = visibleBossMateInput(m, ps);
    const publicWindow = visibleBossTeamWindow(m);
    const leadReview = leads ? {} : null;
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    // [ASSUMED] Keep the same roster and compare flank coverage with and
    // without the scoutable partner, whose final choices may change.
    const accepted = (yield* confirmBossFormation(m, ps, [selected, parts], byUid, ticks, partner,
      { leadReview, publicWindow, keepSharedLife: true })) && (!partner
      || (yield* confirmBossFormation(m, ps, [selected, parts], byUid, ticks, null, { publicWindow, keepSharedLife: true })));
    budget.hiddenFlyingArmor = { accepted, paired: !!partner };
    ps._botBudget = budget;
    if (accepted) {
      if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
      selected = parts;
    }
  }
  if (ps._botReviewHiddenHitCount) {
    const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
    const model = fieldModel(m, ps, true, null, false, true);
    const cover = hitCountRouteFacing(m, ps, roster, selected, model, { armor: false, demand: 8 });
    if (cover) {
      cover.lineup = selected.lineup;
      cover.swaps = selected.swaps;
      const partner = visibleBossMateInput(m, ps);
      const leadReview = leads ? {} : null;
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      // [ASSUMED] Clear escorts that require repeated hits without spending
      // leader damage. The second trial rechecks the same visible routes.
      const accepted = yield* confirmBossFormation(m, ps, [selected, cover], byUid, ticks, partner,
        { leadReview, publicWindow: visibleBossTeamWindow(m), keepSharedLife: true, minimumLeakSaving: 2 });
      budget.hiddenHitCount = { accepted, paired: !!partner };
      ps._botBudget = budget;
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        selected = cover;
      }
    }
  }
  if (ps._botHiddenSoloScreen && reviewSoloDefense) {
    // [ASSUMED] A solo field can preserve the shared clock by holding its
    // escorts. Keep the selected roster and require the projected gain twice.
    const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
    const exactEscorts = ps._botHiddenSoloExactEscort;
    const seat = exactEscorts ? Object.assign(Object.create(ps), {
      _botExactBossEscortRoutes: true, _botPathBody: null, _botPathFixedLeader: null,
    }) : ps;
    const screen = yield* planLayoutSteps(m, seat, roster, {
      ...layout, hold: 12, kill: Math.max(3, layout.kill || 0), spread: 4, secondHold: 0.4,
      body: (layout.body || 0) * 0.45, leaderRouteWeight: 0.25,
    }, { measure: true });
    if (screen.size === selected.size && distinctPlans([selected, screen]).length > 1) {
      screen.lineup = selected.lineup;
      screen.swaps = selected.swaps;
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      const leadReview = leads ? {} : null;
      const accepted = yield* confirmBossFormation(m, ps, [selected, screen], byUid, ticks, mate, {
        protectTeamClock: true, leadReview,
        ...(exactEscorts && { publicWindow: visibleBossTeamWindow(m, true), keepSharedLife: true }),
      });
      budget.hiddenSoloScreen = { accepted };
      ps._botBudget = budget;
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        selected = screen;
      }
    }
  }
  if (ps._botHiddenSoloCrowdContact && reviewSoloDefense) {
    const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
    const seat = Object.assign(Object.create(ps), {
      _botExactBossEscortRoutes: true, _botPath: null, _botPathBody: null, _botPathFixedLeader: null,
    });
    const model = fieldModel(m, seat, true, null, false, true);
    const hold = localBossEscortBlock(m, seat, roster, selected, model.routes, true);
    if (hold) {
      hold.lineup = selected.lineup;
      hold.swaps = selected.swaps;
      const leadReview = leads ? {} : null;
      const accepted = yield* confirmBossFormation(m, ps, [selected, hold], byUid, ticks, null, {
        leadReview, publicWindow: visibleBossTeamWindow(m, true), keepSharedLife: true, minimumLeakSaving: 2,
      });
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.hiddenSoloCrowdContact = { accepted };
      ps._botBudget = budget;
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        selected = hold;
      }
    }
  }
  if (ps._botHiddenSoloReserveHolder && reviewSoloDefense && !selected.lineup) {
    const seat = Object.assign(Object.create(ps), {
      _botExactBossEscortRoutes: true, _botPath: null, _botPathBody: null, _botPathFixedLeader: null,
    });
    const model = fieldModel(m, seat, true, null, false, true);
    const holder = soloBossReserveHolder(m, seat, chosen, selected, model.routes);
    if (holder) {
      const [incoming] = holder.alternate.ins;
      byUid.set(incoming.uid, incoming);
      const leadReview = leads ? {} : null;
      const accepted = yield* confirmBossFormation(m, ps, [selected, holder.plan], byUid, ticks, null, {
        leadReview, publicWindow: visibleBossTeamWindow(m, true), keepSharedLife: true, minimumLeakSaving: 2,
      });
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.hiddenSoloReserveHolder = { accepted, id: incoming.id };
      ps._botBudget = budget;
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        alternates.push(holder.alternate);
        selected = holder.plan;
      }
    }
  }
  if (ps._botHiddenSoloEscortFacing && reviewSoloDefense) {
    const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
    const seat = Object.assign(Object.create(ps), {
      _botExactBossEscortRoutes: true, _botPath: null, _botPathBody: null, _botPathFixedLeader: null,
    });
    const facing = skillFacingAlternative(m, seat, roster, selected, { focusContact: true, actualRange: true, escortOnly: true });
    if (facing) {
      facing.lineup = selected.lineup;
      facing.swaps = selected.swaps;
      facing.summonMoves = selected.summonMoves;
      const leadReview = leads ? {} : null;
      const accepted = yield* confirmBossFormation(m, ps, [selected, facing], byUid, ticks, null, {
        leadReview, publicWindow: visibleBossTeamWindow(m, true), keepSharedLife: true, minimumLeakSaving: 2,
      });
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.hiddenSoloEscortFacing = { accepted };
      ps._botBudget = budget;
      if (accepted) {
        if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
        selected = facing;
      }
    }
  }
  if (ps._botHiddenSoloSupport && reviewSoloDefense && !selected.lineup) {
    const lineup = soloBossSupportLineup(m, ps, chosen);
    const [alternate] = lineup ? lineupDiffs(chosen, [lineup]) : [];
    if (alternate) {
      const screen = yield* planLayoutSteps(m, ps, alternate.set, {
        ...layout, hold: 10, healHold: 3, body: (layout.body || 0) * 0.65, bossHealing: true,
      }, { measure: true });
      if (screen.size === selected.size) {
        screen.lineup = new Set(alternate.set.map(piece => piece.uid));
        screen.swaps = alternate.swaps;
        for (const piece of alternate.ins) byUid.set(piece.uid, piece);
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        const leadReview = leads ? {} : null;
        const accepted = yield* confirmBossFormation(m, ps, [selected, screen], byUid, ticks, mate, { protectTeamClock: true, leadReview });
        budget.hiddenSoloSupport = { accepted, id: alternate.ins[0].id };
        ps._botBudget = budget;
        if (accepted) {
          if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
          alternates.push(alternate);
          selected = screen;
        }
      }
    }
  }
  const shellRoster = reviewSingleBossPlan && selected.lineup
    ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
  if (ps._botConfirmBladeIntercept && (!selected.lineup || reviewSingleBossPlan) && !useClock && !leads) {
    const intercept = bladeInterceptSetup(m, ps, shellRoster, selected);
    if (intercept) {
      const plan = yield* planLayoutSteps(m, ps, shellRoster, { ...layout, bossDroneTiles: intercept.tiles },
        { measure: true, fixed: intercept.fixed });
      if (plan.size === selected.size && distinctPlans([selected, plan]).length > 1) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        plan.lineup = selected.lineup;
        plan.swaps = selected.swaps;
        const accepted = yield* confirmBossFormation(m, ps, [selected, plan], byUid, ticks, mate);
        budget.bladeIntercept = { accepted };
        ps._botBudget = budget;
        if (accepted) selected = plan;
      }
    }
  }
  if (armorIsolation || (ps._botConfirmIsolatedShellTarget && (!selected.lineup || reviewSingleBossPlan) && !useClock && !leads)) {
    const gd = ps.gd || m.gd;
    const group = bossWaveOf(m, ps);
    const spawn = group?.wave.spawns.find(entry => entry.tag === 'boss');
    const enemy = spawn && gd.enemy(spawn.enemyKey);
    if (enemy?.abilities?.some(({ text }) => /攻击力最高/.test(text) && /周围8格/.test(text))) {
      const probe = Object.assign(Object.create(ps), {
        _botSharedLeaderRoute: true, _botPath: null, _botPathBody: null, _botPathFixedLeader: null,
      });
      const model = fieldModel(m, probe, true, null, false, true);
      const plan = isolatedShellTarget(m, ps, shellRoster, selected, model);
      if (plan) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        plan.lineup = selected.lineup;
        plan.swaps = selected.swaps;
        const reviewMate = armorIsolation && ps._botArmorIsolationConfirmMate;
        const partner = armorIsolation ? visibleBossMateInput(m, ps, { onlyReady: !reviewMate }) : mate;
        const leadReview = armorIsolation && leads ? {} : null;
        const publicWindow = armorIsolation ? visibleBossTeamWindow(m) : null;
        const soloField = m.bossGroupOf(ps)?.players.length === 1;
        const reference = [selected, plan];
        const keepSharedLife = !!ps._botArmorKeepSharedLife;
        let accepted = (!reviewMate || soloField || !!partner)
          && (yield* confirmBossFormation(m, ps, reference, byUid, ticks, partner, { publicWindow, leadReview, keepSharedLife }));
        if (accepted && reviewMate && partner) {
          // [ASSUMED] A target position must still be safe if the
          // partner changes the board shown during preparation.
          accepted = yield* confirmBossFormation(m, ps, reference, byUid, ticks, null, { publicWindow, keepSharedLife });
        }
        budget.isolatedShellTarget = { accepted, ...(reviewMate && { paired: !!partner }) };
        ps._botBudget = budget;
        if (accepted) {
          if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
          selected = plan;
        }
      }
    }
  }
  if (ps._botReviewBossHealthTargets) {
    const group = bossWaveOf(m, ps);
    const targetsHighestHealth = entry => gd.enemy(entry.enemyKey)?.abilities
      ?.some(({ text }) => /当前生命值最高.*我方单位/.test(text));
    const escortCare = ps._botReviewBossEscortHealthTargets
      && group?.wave.spawns.some(entry => entry.tag !== 'boss' && targetsHighestHealth(entry));
    if (escortCare || group?.wave.spawns.some(entry => entry.tag === 'boss' && targetsHighestHealth(entry))) {
      const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
      // [ASSUMED] Damage changes the victim list later. First support the
      // likely high-HP opening targets without moving the damage dealers.
      const targets = roster.flatMap(piece => {
        const key = selected.get(piece.uid);
        const record = chessRec(m, piece.id, ps);
        if (!key || !record?.stats || ['unyield', 'musha', 'reaper'].includes(record.subProfessionId)) return [];
        const hpBonus = (piece.items || []).flatMap(item => gd.item(item.id)?.buffs || [])
          .reduce((sum, buff) => sum + (buff.bbStr?.key === FA_STAT_BUFF ? numOr(buff.bb?.max_hp) : 0), 0);
        return [{ key, uid: piece.uid, hp: record.stats.maxHp * (1 + hpBonus) }];
      }).sort((a, b) => b.hp - a.hp || a.uid - b.uid).slice(0, 3);
      const care = new Map(targets.map(row => [row.key, 1]));
      const existing = care.size && contactHealingAlternative(m, ps, roster, selected, true, care);
      const backup = !existing && care.size && ps._botReviewBossReserveMedic && !selected.lineup
        ? lateReserveMedic(m, ps, roster, selected, null, care) : null;
      const plan = existing || backup?.plan;
      if (plan && distinctPlans([selected, plan]).length > 1) {
        if (backup) byUid.set(backup.incoming.uid, backup.incoming);
        else {
          plan.lineup = selected.lineup;
          plan.swaps = selected.swaps;
        }
        const partner = visibleBossMateInput(m, ps, { onlyReady: !!escortCare });
        const leadReview = leads ? {} : null;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        const accepted = yield* confirmBossFormation(m, ps, [selected, plan], byUid, ticks, partner,
          { leadReview, publicWindow: visibleBossTeamWindow(m, !!escortCare), keepSharedLife: true,
            ...(escortCare && { minimumDamageGain: 0.005 }) });
        budget.bossHealthTargetCare = { accepted, paired: !!partner, ...(escortCare && { escort: true }),
          ...(backup && { medic: backup.incoming.id }) };
        ps._botBudget = budget;
        if (accepted) {
          if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
          selected = plan;
        }
      }
    }
  }
  const bindRoute = ps._botReviewBossBindRoute;
  if (bindRoute || (ps._botBossBindFacing && !selected.lineup && !useClock && !leads)) {
    const gd = ps.gd || m.gd;
    const group = bossWaveOf(m, ps);
    const spawn = group?.wave.spawns.find(entry => entry.tag === 'boss');
    const enemy = spawn && gd.enemy(spawn.enemyKey);
    if (enemy?.abilities?.some(({ text }) => /所在地块召唤.*捆绑/.test(text))) {
      const probe = bindRoute ? Object.assign(Object.create(ps), {
        _botSharedLeaderRoute: true, _botPath: null, _botPathBody: null, _botPathFixedLeader: null,
      }) : ps;
      const model = fieldModel(m, probe, true, null, false, true);
      const targets = model.lead?.tiles ?? (bindRoute
        ? new Set(model.routes.filter(route => route.lead).flatMap(route => route.tiles)) : null);
      const roster = bindRoute && selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
      const cover = targets?.size && bossBindCoverFacing(m, ps, roster, selected, targets);
      if (cover) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.bossBindFacing = { accepted: false };
        ps._botBudget = budget;
        const partner = bindRoute ? visibleBossMateInput(m, ps, { onlyReady: true }) : mate;
        const leadReview = bindRoute && leads ? {} : null;
        if (bindRoute) {
          cover.lineup = selected.lineup;
          cover.swaps = selected.swaps;
        }
        const publicWindow = bindRoute ? visibleBossTeamWindow(m) : null;
        if (yield* confirmBossFormation(m, ps, [selected, cover], byUid, ticks, partner, { publicWindow, leadReview })) {
          budget.bossBindFacing.accepted = true;
          if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
          selected = cover;
        }
      }
    }
  }
  if (ps._botReviewFinalCarryHealing && !selected.summonMoves?.length) {
    const enemy = m.nextEnemiesFor(ps).find(row => row.boss);
    const ability = enemy && gd.enemy(enemy.enemyKey)?.abilities;
    const fieldDamage = ability?.some(({ text }) => /对所有我方单位造成/.test(text));
    const armorTargets = ability?.some(({ text }) => /攻击防御最高/.test(text));
    if (fieldDamage || armorTargets) {
      const roster = selected.lineup ? [...selected.lineup].map(uid => byUid.get(uid)).filter(Boolean) : chosen;
      const model = fieldModel(m, ps, true, null, false, true);
      const healable = roster.flatMap(piece => {
        const raw = chessRec(m, piece.id, ps);
        const key = selected.get(piece.uid);
        if (!key || !raw || isHealer(raw) || ['unyield', 'musha', 'reaper'].includes(raw.subProfessionId)) return [];
        const rec = rangeRec(ps, raw);
        return [{ key, output: effDps(model, rec), defense: numOr(rec.stats?.def) }];
      });
      const targets = new Map();
      // [ASSUMED] Under field-wide pressure the units delivering the most
      // damage need a healer's coverage, as do visible priority armor targets.
      if (fieldDamage) {
        const hitters = healable.slice().sort((a, b) => b.output - a.output).slice(0, 4);
        for (const { key } of hitters) targets.set(key, 1);
      }
      if (armorTargets) {
        const shields = healable.slice().sort((a, b) => b.defense - a.defense).slice(0, 2);
        for (const { key } of shields) targets.set(key, 2);
      }
      const care = targets.size && contactHealingAlternative(m, ps, roster, selected, false, targets);
      const window = care && visibleBossTeamWindow(m);
      if (window) {
        const partner = visibleBossMateInput(m, ps);
        const otherField = visibleReadyBossRemainder(m, ps, window.ticks / 30, partner, 1);
        if (otherField !== undefined) {
          care.lineup = selected.lineup;
          care.swaps = selected.swaps;
          const forecast = Object.assign(Object.create(ps), { _botBossPrepBondLayers: true, _botBossExactPrepDirection: true });
          const leadReview = leads ? {} : null;
          const trialAudit = otherField ? [] : null;
          const accepted = yield* confirmBossFormation(m, forecast, [selected, care], byUid, ticks, partner, {
            leadReview, publicWindow: window, keepSharedLife: true, minimumDamageGain: 0.005,
            maximumRemainingFraction: 0.04, requireBossClear: true, otherField, trialAudit,
            clearBuffer: otherField?.pendingSeats ? 8 : 0,
          });
          const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
          budget.finalCarryHealing = { accepted, pendingSeats: otherField?.pendingSeats, trialAudit };
          ps._botBudget = budget;
          if (accepted) {
            if (leadReview) ps._botFaLead = { round: m.round, lead: leadReview.lead ?? null };
            selected = care;
          }
        }
      }
    }
  }
  return selected;
}

/** Record own operator damage against the detached shared boss pool. */
function recordLeaderDamage(battle, playerId) {
  const lead = new Map();
  try {
    battle?.on?.('hpChanged', c => {
      const u = c && c.credit;
      if (!(c && c.delta < 0) || !c.target || !c.target.bossPool || c.target.side === 'ally' || !u || u.uid == null || u.ownerId !== playerId) return;
      lead.set(u.uid, (lead.get(u.uid) || 0) - c.delta);
    }, { priority: -2000, owner: 'bot-fa-items' });
  } catch { /* no counts: faItemTarget falls back to the DPS model */ }
  return lead;
}

/**
 * One candidate's battle options: the round's enemies against a detached copy of the plan's board.
 * `Match._normalOpts(..., { preview: true })` (DESIGN §32.14.5): the normal field seed, start effects, enemy
 * replacements and layer gains, on an isolated dispatcher. The live board, funds, layers and the room's script
 * budget are not touched. A delegated rehearsal turns the same object into a BattleSpec.
 * @returns {object}
 */
function candidateOpts(m, ps, byUid, plan) {
  return { ...m._normalOpts(ps, { preview: true, board: plannedBoard(byUid, plan) }), fieldId: `r:${ps.playerId}` };
}

// [ASSUMED] Replay the two best finished formations with the same two new
// seed draws, so a single lucky outcome does not decide a close round.
function sharedSeedComparison(m, ps, ticks, inputs, limits, originals, winner, summarize, defaultChoice = null) {
  const eligible = (index, result) => index !== limits.cleanOnly || (result.leaks === 0 && result.clean);
  const guarded = limits.requireFewerLeaks;
  const originalWinner = originals.get(winner);
  const confirmLayerRelay = limits.confirmLayerRelay && !guarded?.[winner] && originalWinner?.leaks >= 3;
  const confirmRelay = limits.relayLayerInputs && !guarded?.[winner]
    && (limits.confirmProjectedClean ? originalWinner?.clean && originalWinner.leaks === 0
      : originalWinner?.leaks > 0 && originalWinner.leaks <= 2);
  // [ASSUMED] If the own field cannot clear, prefer sending the helper
  // lighter enemies when the leak count, kills and useful layers hold.
  const reliefIndex = limits.relayWorkTie && !confirmRelay && !guarded?.[winner]
    && originalWinner?.leaks > 0 && originalWinner.work > 0
    ? [...originals].filter(([index, result]) => index !== winner && !guarded?.[index] && eligible(index, result)
      && result.leaks === originalWinner.leaks && result.kills >= originalWinner.kills
      && result.layers >= originalWinner.layers && result.work <= 0.75 * originalWinner.work)
      .sort((a, b) => a[1].work - b[1].work || a[0] - b[0])[0]?.[0] : null;
  if (reliefIndex == null && !confirmRelay && !limits.sharedSeedRehearsals
    && !limits.correctedSpawns && !limits.correctedLayerInputs
    && (!limits.bountyRelaySpawns || guarded?.[winner])) return null;
  const confirmBountyRelay = !!limits.bountyRelaySpawns && !guarded?.[winner]
    && !confirmRelay && reliefIndex == null;
  if (limits.guardedMinGain && !guarded?.[winner] && !confirmRelay && !confirmBountyRelay && !confirmLayerRelay
    && reliefIndex == null) return null;
  const correctedSpawns = confirmRelay ? limits.relaySpawns
    : confirmBountyRelay ? limits.bountyRelaySpawns : limits.correctedSpawns;
  const correctedLayers = confirmRelay ? limits.relayLayerInputs : limits.correctedLayerInputs;
  // [ASSUMED] An ordinary trial that looked clean can still be exposed
  // by the disclosed bounty timing. Require the same two clean alternates.
  const reviewCleanBounty = confirmBountyRelay && limits.reviewCleanBounty && originalWinner?.leaks === 0;
  if (!confirmRelay && !reviewCleanBounty && reliefIndex == null && (correctedSpawns || correctedLayers)
    && !(originalWinner?.leaks >= 3)) return null;
  if (correctedLayers && !correctedLayers[winner]) return null;
  const runnerUp = reliefIndex ?? defaultChoice ?? [...originals].filter(([index, result]) => index !== winner && eligible(index, result)
    && (!confirmBountyRelay || !guarded?.[index])
    && (!correctedSpawns || result.leaks <= originalWinner.leaks + 2)
    && (!correctedLayers || (correctedLayers[index] && result.leaks <= originalWinner.leaks + 1))
    && (!guarded?.[index] || (!guarded[winner] && originalWinner && result.leaks < originalWinner.leaks)))
    .sort((a, b) => a[1].leaks - b[1].leaks || b[1].kills - a[1].kills || a[0] - b[0])[0]?.[0];
  if (!originals.has(winner) || runnerUp == null) return null;
  const strictLayers = winner === limits.strictHazardLayerIndex ? limits.strictHazardLayerInputs : null;
  if (strictLayers && (!strictLayers[winner] || !strictLayers[runnerUp])) return { run: null, count: 0, pick: () => runnerUp };
  const finalists = [winner, runnerUp];
  const samples = new Map(finalists.map(index => [index, [originals.get(index)]]));
  const comparisonSpawns = correctedSpawns || (guarded?.[winner] && limits.correctedGuardSpawns);
  const trials = [1, 2].flatMap(sample => finalists.map(index => ({
    index, options: { ...(strictLayers?.[index] || correctedLayers?.[index] || inputs[index]),
      ...(comparisonSpawns && { spawns: comparisonSpawns }),
      seed: deriveSeed(inputs[index].seed, 'late-shared-seed:' + sample) },
  })));
  const run = new RehearsalRun(trials.map(trial => () => m.newBattle(trial.options, { preview: true })), ps.playerId, ticks, {
    prune: false,
    onComplete(result, index) {
      const trial = trials[index];
      const outcome = summarize(result, strictLayers || confirmLayerRelay ? trial.options : inputs[trial.index], confirmBountyRelay);
      if (outcome) samples.get(trials[index].index).push(outcome);
    },
  });
  return { run, count: trials.length, relayRelief: reliefIndex != null, bountyRelay: confirmBountyRelay, pick() {
    if (finalists.some(index => samples.get(index).length !== 3)) return guarded?.[winner] ? runnerUp : winner;
    if (reliefIndex != null) {
      const reference = samples.get(winner);
      return samples.get(reliefIndex).slice(1).every((result, index) => {
        const prior = reference[index + 1];
        return eligible(reliefIndex, result) && result.leaks <= prior.leaks && result.kills >= prior.kills
          && result.layers >= prior.layers && prior.work > 0 && result.work <= 0.75 * prior.work;
      }) ? reliefIndex : winner;
    }
    if (confirmRelay) {
      // [ASSUMED] Unlocking co-op defense is worth a late formation
      // change if it clears both reconstructed public trials.
      const reference = samples.get(winner).slice(1);
      const alternate = samples.get(runnerUp).slice(1);
      const fallsShort = result => result.leaks > 0 || !result.clean;
      const misses = limits.confirmProjectedClean ? reference.every(fallsShort) : reference.some(fallsShort);
      return misses && alternate.every(result => !fallsShort(result)) ? runnerUp : winner;
    }
    if (confirmBountyRelay) {
      const reference = samples.get(winner).slice(1);
      const alternate = samples.get(runnerUp).slice(1);
      // [ASSUMED] A different public batch timing justifies a change
      // only when both trials create a clean 联防 helper and keep layers.
      return !guarded?.[runnerUp] && alternate.every((result, sample) => reference[sample].leaks >= 2
        && result.clean && result.leaks === 0 && result.layers >= reference[sample].layers)
        ? runnerUp : winner;
    }
    if (confirmLayerRelay) {
      const reference = samples.get(winner).slice(1);
      const alternate = samples.get(runnerUp).slice(1);
      const accepted = !guarded?.[runnerUp] && alternate.every((result, sample) => reference[sample].leaks >= 2
        && result.clean && result.leaks === 0 && result.layers >= reference[sample].layers);
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.publicPrepLayerRelay = { accepted };
      ps._botBudget = budget;
      return accepted ? runnerUp : winner;
    }
    if (!strictLayers && (correctedSpawns || correctedLayers)) {
      // [ASSUMED] Keep the existing formation in marginal cases. The two
      // corrected public trials must both favor the same alternative.
      const reference = samples.get(winner).slice(1);
      const alternate = samples.get(runnerUp).slice(1);
      const gains = reference.map((result, index) => result.leaks - alternate[index].leaks);
      return alternate.every(result => eligible(runnerUp, result))
        && gains.every(gain => gain >= 1) && gains[0] + gains[1] >= 4 ? runnerUp : winner;
    }
    const stats = finalists.filter(index => samples.get(index).every(result => eligible(index, result))).map(index => {
      const outcomes = samples.get(index);
      return { index, leaks: outcomes.reduce((sum, result) => sum + result.leaks, 0),
        worst: Math.max(...outcomes.map(result => result.leaks)), kills: outcomes.reduce((sum, result) => sum + result.kills, 0),
        work: outcomes.reduce((sum, result) => sum + result.work, 0),
        layers: outcomes.reduce((sum, result) => sum + result.layers, 0) };
    });
    if (guarded?.[winner]) {
      const guard = stats.find(row => row.index === winner);
      const reference = stats.find(row => row.index === runnerUp);
      const requiredGain = limits.guardedMinGain ? 3 * limits.guardedMinGain : 1;
      if (!guard || !reference) return runnerUp;
      if (limits.guardOnlyForRelay && !samples.get(winner).every(row => row.clean && row.leaks === 0)) return runnerUp;
      const prevented = reference.leaks - guard.leaks;
      if (limits.repeatableGuard) {
        // [ASSUMED] Both follow-ups must improve the same public wave.
        const original = samples.get(runnerUp);
        if (samples.get(winner).slice(1).some((row, index) => original[index + 1].leaks - row.leaks < 2
          || row.work > original[index + 1].work)) return runnerUp;
      }
      if (strictLayers) {
        const references = samples.get(runnerUp).slice(1);
        if (samples.get(winner).slice(1).some((row, index) =>
          row.leaks >= references[index].leaks || row.layers + 1e-6 < references[index].layers)) return runnerUp;
      }
      if (winner === limits.contactSurvivalIndex && !samples.get(winner).every(row => row.clean && row.leaks === 0)) {
        // [ASSUMED] Accept a leaky early formation only if both trials keep
        // this seat alive even without a teammate clearing its escapes.
        const references = samples.get(runnerUp).slice(1);
        if (samples.get(winner).slice(1).some((row, index) => row.leaks >= ps.lp || references[index].leaks < ps.lp)) {
          return runnerUp;
        }
      }
      // [ASSUMED] Accept a small loss in projected layers when the
      // formation consistently stops more enemies before the relay.
      return prevented >= requiredGain && guard.worst <= reference.worst && guard.work <= reference.work
        && (!limits.preserveGuardedLayers || reference.layers - guard.layers <= prevented) ? winner : runnerUp;
    }
    return stats.sort((a, b) => a.leaks - b.leaks || a.worst - b.worst || b.kills - a.kills)[0]?.index ?? winner;
  } };
}

function previewBattleOutcome(result, playerId, enemyWork, measureLayers) {
  const player = result?.perPlayer?.[playerId];
  if (!player || result.synthetic || result.errors || result.reason === 'forced') return null;
  const leaks = (player.leaked || []).filter(leak => leak && leak.counted !== false);
  return { leaks: leaks.length, kills: player.killed || 0, clean: result.reason === 'cleared',
    work: enemyWork ? leaks.reduce((sum, leak) => sum + enemyWork(leak), 0) : 0,
    layers: measureLayers ? measureLayers(player.layerGains) : 0 };
}

// [ASSUMED] Estimate fire on the visible 联防 routes for either field role.
// The representative walkers and flyers come from this player's own drawer.
function uniteRouteFire(m, ps, candidates, byUid, model) {
  const gd = ps.gd || m.gd;
  const types = new Map();
  for (const row of m.nextEnemiesFor(ps)) {
    const enemy = gd.enemy(row.enemyKey);
    if (row.boss || !enemy || enemy.tokenOnly) continue;
    const type = isFlyKey(gd, row.enemyKey);
    const group = types.get(type) || { enemyKey: row.enemyKey, count: 0 };
    group.count += row.count;
    types.set(type, group);
  }
  if (!types.size || !m.stage?.rows) return null;
  const grid = new Grid({ ...m.stage, legend: m.stage.tiles ?? m.stage.legend }, GEO.UNITE_RECT);
  for (const device of m.stage.devices || []) {
    if (device.active && device.pos && ['crate', 'platform', 'mound'].includes(device.role)) {
      grid.setObstacle(...device.pos, true, device.role === 'crate' ? 'crate' : undefined);
    }
  }
  const routes = [];
  for (const [fly, group] of types) for (const helpers of [1, 2]) {
    const wave = buildUniteWave(gd, [{ enemyKey: group.enemyKey, sourcePlayerId: 'representative' }], helpers);
    const route = wave.routes[wave.spawns[0]?.routeIndex];
    if (!route) continue;
    const points = [route.start, ...(route.checkpoints || []), route.end];
    const legs = fly ? [traceLine(points)] : points.slice(1).map(([r, c], i) => grid.findPath(...points[i], r, c));
    if (legs.some(leg => !leg?.length)) continue;
    const path = legs.flat();
    for (const shift of helpers === 1 ? [0] : [0, 8]) {
      const tiles = [...new Set(path.map(([r, c]) => tileKey(r, c - shift)))];
      if (tiles.length) routes.push({ fly, tiles, weight: group.count / helpers });
    }
  }
  if (!routes.length) return null;
  return candidates.map(plan => Object.fromEntries([...plan].flatMap(([uid, key]) => {
    const piece = byUid.get(uid);
    const raw = piece?.kind === 'chess' && gd.chess(piece.id);
    if (!raw || isHealer(raw) || raw.attackKind === 'none') return [];
    const rec = rangeRec(ps, raw);
    const skill = bossAttackSkill(ps, raw, true);
    const [r, c] = parseKey(key);
    const dir = planDir(plan, uid);
    const basic = new Set(rangeTiles(rec, r, c, dir));
    const active = skill ? new Set(rangeTiles(skill, r, c, dir)) : null;
    const canFly = hitsFly(rec);
    const coverage = routes.reduce((sum, route) => sum + (route.fly && !canFly ? 0 : route.weight * route.tiles.reduce(
      (n, tile) => n + leaderRangeFraction(basic, active, skill?.uptime || 0, [tile]), 0)), 0);
    return [[uid, coverage * effDps(model, rec)]];
  })));
}

// [ASSUMED] Compare an extra stacking arrangement with the ordinary winner
// after selection. Both public trials must preserve a comfortable clear.
const CONTACT_REVIEW_BUDGET = {
  prior: { offered: 'priorContactOffered', rehearsed: 'priorContactRehearsed', accepted: 'confirmedPriorContact' },
  ranged: { offered: 'typedRangedContactOffered', rehearsed: 'typedRangedContactRehearsed', accepted: 'typedRangedContact' },
  relay: { offered: 'relayGateFacingOffered', rehearsed: 'relayGateFacingRehearsed', accepted: 'confirmedRelayGateFacing' },
  'ranged-relay': { offered: 'rangedRelayCoverOffered', rehearsed: 'rangedRelayCoverRehearsed', accepted: 'confirmedRangedRelayCover' },
  melee: { offered: 'meleeContactOffered', rehearsed: 'meleeContactRehearsed', accepted: 'confirmedMeleeContact' },
  reserve: { offered: 'minorReserveOffered', rehearsed: 'minorReserveRehearsed', accepted: 'confirmedMinorReserve' },
  core: { offered: 'coreReserveOffered', rehearsed: 'coreReserveRehearsed', accepted: 'confirmedCoreReserve' },
  'damage-reserve': { offered: 'damageReserveOffered', rehearsed: 'damageReserveRehearsed', accepted: 'confirmedDamageReserve' },
  promotion: { offered: 'priorPromotionLineupOffered', rehearsed: 'priorPromotionLineupRehearsed', accepted: 'confirmedPriorPromotionLineup' },
  bounty: { offered: 'bountyPressureOffered', rehearsed: 'bountyPressureRehearsed', accepted: 'confirmedBountyPressure' },
  'bounty-survival': { offered: 'bountySurvivalOffered', rehearsed: 'bountySurvivalRehearsed', accepted: 'confirmedBountySurvival' },
  'core-medic': { offered: 'coreMedicOffered', rehearsed: 'coreMedicRehearsed', accepted: 'confirmedCoreMedic' },
  'lane-load': { offered: 'laneLoadOffered', rehearsed: 'laneLoadRehearsed', accepted: 'confirmedLaneLoad' },
  'air-route': { offered: 'airRouteOffered', rehearsed: 'airRouteRehearsed', accepted: 'confirmedAirRoute' },
  'melee-flank': { offered: 'meleeFlankOffered', rehearsed: 'meleeFlankRehearsed', accepted: 'confirmedMeleeFlank' },
  'contact-medic': { offered: 'contactMedicOffered', rehearsed: 'contactMedicRehearsed', accepted: 'confirmedContactMedic' },
  'contact-armor': { offered: 'contactArmorOffered', rehearsed: 'contactArmorRehearsed', accepted: 'confirmedContactArmor' },
  'contact-reserve': { offered: 'contactReserveOffered', rehearsed: 'contactReserveRehearsed', accepted: 'confirmedContactReserve' },
  'covered-contact': { offered: 'coveredContactOffered', rehearsed: 'coveredContactRehearsed', accepted: 'confirmedCoveredContact' },
  'contact-skill': { offered: 'contactSkillOffered', rehearsed: 'contactSkillRehearsed', accepted: 'confirmedContactSkill' },
  'contact-damage-reserve': { offered: 'contactDamageReserveOffered', rehearsed: 'contactDamageReserveRehearsed', accepted: 'confirmedContactDamageReserve' },
  'layer-relay': { offered: 'layerRelayOffered', rehearsed: 'layerRelayRehearsed', accepted: 'confirmedLayerRelay' },
  'shared-contact': { offered: 'sharedContactOffered', rehearsed: 'sharedContactRehearsed', accepted: 'confirmedSharedContact' },
  'stun-coverage': { offered: 'stunCoverageOffered', rehearsed: 'stunCoverageRehearsed', accepted: 'confirmedStunCoverage' },
  'last-seat': { offered: 'lastSeatContactOffered', rehearsed: 'lastSeatContactRehearsed', accepted: 'confirmedLastSeatContact' },
  'layer-reserve': { offered: 'layerReserveOffered', rehearsed: 'layerReserveRehearsed', accepted: 'confirmedLayerReserve' },
};

function confirmFormationPair(m, ps, ticks, reference, candidate, contact = null, holdUid = null) {
  const pressure = contact === 'ranged' || contact === 'melee' || contact === 'core';
  const relay = contact === 'relay' || contact === 'ranged-relay';
  const seedLabel = pressure ? contact + '-cover'
    : contact === 'reserve' ? 'minor-reserve' : contact === 'relay' ? 'relay-gate-facing'
      : relay ? 'ranged-relay-formation' : contact === 'promotion' ? 'promotion-lineup' : 'gate-pair';
  const lastSeat = contact === 'last-seat';
  const bountySurvival = contact === 'bounty-survival';
  const samples = lastSeat || bountySurvival || (contact === 'bounty' && ps._botThirdBountyReview) ? [1, 2, 3] : [1, 2];
  const inputs = samples.flatMap(sample => [reference, candidate].map(options => ({
    ...options, seed: deriveSeed(options.seed, `${seedLabel}:${sample}`),
  })));
  const outcomes = Array(inputs.length).fill(null);
  const firstKnockout = holdUid == null ? null : Array(inputs.length).fill(Infinity);
  const battles = inputs.map((options, index) => () => {
    const battle = m.newBattle(options, { preview: true });
    if (firstKnockout) battle.on('death', ({ unit, reason }) => {
      if (unit.uid === holdUid && unit.ownerId === ps.playerId && reason === 'killed') {
        firstKnockout[index] = Math.min(firstKnockout[index], battle.time);
      }
    }, { owner: 'public-contact-forecast' });
    return battle;
  });
  const reduceLeakCost = ['air-route', 'melee-flank', 'contact-medic', 'contact-armor', 'contact-reserve',
    'covered-contact', 'contact-skill', 'contact-damage-reserve'].includes(contact);
  const relayClean = contact === 'damage-reserve' || contact === 'layer-relay';
  const stopOnFailure = lastSeat || bountySurvival || relayClean || reduceLeakCost
    || (contact === 'bounty' && ps._botStopBountyReviewOnFailure);
  const run = new RehearsalRun(battles, ps.playerId, ticks, {
    prune: false,
    onComplete(result, index) {
      const options = inputs[index];
      if (!contact && (result?.reason !== 'cleared' || !(result.time <= options.timeLimit - 12))) return;
      const measureLayers = gains => Object.entries(options.players[0].bonds).reduce((total, [id, bond]) =>
        bond.active ? total + bond.layers + layerGainRoom(bond.layers, Math.floor(gains?.[id] || 0)) : total, 0);
      const score = previewBattleOutcome(result, ps.playerId, null, measureLayers);
      if (score && (contact || score.leaks === 0)) {
        const measureLeakCost = lastSeat || bountySurvival || contact === 'core-medic' || reduceLeakCost;
        const escaped = measureLeakCost ? result.perPlayer[ps.playerId].leaked : null;
        const hpLoss = escaped?.filter(leak => leak && leak.counted !== false).reduce((sum, leak) => sum + (leak.lpr ?? 1), 0);
        outcomes[index] = { ...score, time: result.time, hpLoss, firstKnockout: firstKnockout?.[index] };
      }
      // One failed pair already rules out a formation that must pass every pair.
      if (stopOnFailure && index % 2 === 1 && !passesPair(index - 1)) battles.length = index + 1;
    },
  });
  const improved = (a, b) => {
    if (b.kills < a.kills || b.layers < a.layers) return false;
    if (firstKnockout && b.firstKnockout + 4 < Math.min(a.firstKnockout, b.time)) return false;
    if (contact === 'covered-contact' && ps._botRequireCoveredContactLpGain) {
      const cap = (ps.gd || m.gd).lpCapPerRound;
      if (Math.min(b.hpLoss, cap) >= Math.min(a.hpLoss, cap)) return false;
    }
    if (pressure) return a.leaks - b.leaks >= 4 && b.leaks < m.gd.lpCapPerRound;
    if (contact === 'core-medic') return a.hpLoss >= ps.lp && b.hpLoss <= ps.lp - 2 && a.leaks - b.leaks >= 2;
    if (lastSeat || bountySurvival) return a.hpLoss >= ps.lp && b.hpLoss < ps.lp && a.leaks - b.leaks >= 2;
    if (contact === 'layer-reserve') return a.clean && b.clean && b.layers >= a.layers + 20 && b.time <= a.time + 2;
    if (relayClean) return b.clean && b.leaks === 0 && a.leaks >= 2;
    if (reduceLeakCost) return a.leaks - b.leaks >= 2 && b.hpLoss < a.hpLoss;
    if (contact === 'promotion' || contact === 'bounty' || contact === 'lane-load'
      || contact === 'shared-contact' || contact === 'stun-coverage') {
      return a.leaks - b.leaks >= 2 && b.leaks <= 3;
    }
    if (contact) return a.leaks >= (contact === 'reserve' || relay ? 2 : 1) && b.clean && b.leaks === 0;
    return b.layers >= a.layers + 4 && b.time <= a.time + 4;
  };
  const passesPair = index => !!(outcomes[index] && outcomes[index + 1] && improved(outcomes[index], outcomes[index + 1]));
  return { run, improved: () => samples.every((_, index) => passesPair(index * 2)) };
}

/**
 * Rehearsal job: the candidate layouts of one prep, the best of them and the server's own run over them. `inputs`
 * are the candidates' preview battle options (candidateOpts). `prebuilt`, when given, is the Battle of each input
 * already constructed — the default path builds them in the generator, exactly when 0.3.0 did, so a rehearsal that
 * stays on the server spends its construction where it always did. A takeover passes none: the run builds each
 * Battle when its turn comes (server/sim/rehearsal.js), inside the same slice budget as its stepping, and a preview
 * that throws is discarded without a match error.
 * `run(budgetMs)` steps until every candidate is done (false: still running); `done` is only true then, and `best`
 * is the winner — the default plan (`plans[0]`) while no candidate beat it.
 */
export function createRehearsalJob(m, ps, chosen, plans, inputs, prebuilt = null, cap = null, limits = null) {
  const ticks = Number.isFinite(cap) ? cap : rehearsalCap(m.wave && m.wave.timeLimit);
  let run = null;
  let originalDone = false;
  let confirmation = null;
  let confirmedOrder = [];
  const comparePublicAlternatives = limits?.sharedSeedRehearsals || limits?.correctedSpawns
    || limits?.correctedLayerInputs || limits?.relayLayerInputs;
  const originals = comparePublicAlternatives || limits?.relayWorkTie || limits?.bountyRelaySpawns ? new Map() : null;
  const contactIndex = limits?.ordinaryContactFallback;
  const ordinaryContact = contactIndex >= 0 ? new RehearsalScore(ps.playerId, limits) : null;
  // [ASSUMED] Escapes re-enter co-op defense with a new health pool. A
  // lower enemy count can still leave more work for the clearing teammate.
  const enemyWork = limits?.guardUniteWork ? leak => {
    const stats = (ps.gd || m.gd).enemy(leak.enemyKey)?.stats;
    const hp = (stats?.maxHp || 1000) * (leak.mods?.hpMul || 1);
    if (!limits.resistUniteWork || !stats) return hp;
    // [ASSUMED] Use equal physical and arts contributions to estimate
    // the work of a mixed ally roster without predicting who will assist.
    const referenceHit = 1000;
    const damage = mitigate(referenceHit, 'phys', stats) + mitigate(referenceHit, 'arts', stats);
    return hp * (2 * referenceHit) / damage;
  } : null;
  const planned = limits?.preserveGuardedLayers && ps._botNaturalBonds?.round === m.round
    ? ps._botNaturalBonds.primary : null;
  const focus = planned?.id ?? ps._botFocusId;
  const summarize = (result, input, measureBountyLayers = false) => previewBattleOutcome(result, ps.playerId, enemyWork,
    (limits?.preserveGuardedLayers || measureBountyLayers) ? gains => Object.entries(input.players[0].bonds).reduce((sum, [id, bond]) => {
      if (!bond.active) return sum;
      const weight = id === focus ? 1 : planned?.boardBonds?.includes(id) ? 0.8 : 0.35;
      return sum + weight * (bond.layers + (gains?.[id] || 0));
    }, 0) : null);
  let comparison = null;
  let gateComparison = null;
  const held = prebuilt ? prebuilt.slice() : null;
  const built = held
    ? held.map((_, i) => () => { const battle = held[i]; held[i] = null; return battle; })
    : inputs.map((o) => () => m.newBattle(o, { preview: true }));
  // §37.67: a Final Assault rehearsal counts each own operator's leader damage (by piece uid) for the damage items
  const leads = [];
  const countLead = faCountsLead(m, ps);
  const factories = !countLead ? built : built.map((f, i) => () => {
    const battle = f();
    leads[i] = recordLeaderDamage(battle, ps.playerId);
    return battle;
  });
  const job = {
    chosen, plans, inputs, cap: ticks, limits, stats: null, best: plans[0], done: false, pending: false,
    run(budgetMs = Infinity, control = null) {
      if (job.done) return true;
      if (!run) run = new RehearsalRun(factories, ps.playerId, ticks, originals ? {
        ...limits, onComplete(result, index) {
          const outcome = summarize(result, inputs[index]);
          if (!outcome) return;
          originals.set(index, outcome);
          if (ordinaryContact && index !== contactIndex) {
            const { kind, timeLimit } = inputs[index];
            ordinaryContact.note({ kind, timeLimit, result: () => result }, index);
          }
        },
      } : limits || {});
      // A test replay (`control.replaying`) stops on the journalled step count, not the wall clock.
      const replaying = !!(control && control.replaying);
      const timed = !replaying && Number.isFinite(budgetMs);
      const t0 = timed ? performance.now() : 0;
      const over = () => (replaying ? control.stop() : performance.now() - t0 >= budgetMs);
      const deadline = timed || replaying ? over : null;
      if (!originalDone) originalDone = run.run(deadline, control);
      job.done = originalDone;
      const originalChoice = run.score.index;
      let choice = originalChoice;
      const defaultChoice = originalChoice === contactIndex && Number.isFinite(ordinaryContact?.leaks)
        ? ordinaryContact.index : null;
      const timeLimit = inputs[originalChoice]?.timeLimit;
      const closeClear = limits?.confirmCloseClear && Number.isFinite(timeLimit)
        && run.score.leaks === 0 && Number.isFinite(run.score.pace) && -run.score.pace >= 2 * (timeLimit - 12);
      const leaking = limits?.confirmLateWave && run.score.leaks >= 2;
      if (originalDone && originals && !confirmation) {
        comparison ||= sharedSeedComparison(m, ps, ticks, inputs, limits, originals, originalChoice, summarize, defaultChoice);
      }
      if (originalDone && comparison) {
        job.done = comparison.run?.run(deadline, control) ?? true;
        if (job.done) choice = comparison.pick();
      } else if (originalDone && comparePublicAlternatives) {
        if (originalChoice === limits.strictHazardLayerIndex
          || originalChoice === limits.contactSurvivalIndex
          || (limits.requireCleanConfirmation && originalChoice === limits.cleanOnly)) choice = defaultChoice ?? 0;
      } else if (originalDone && originalChoice && (closeClear || leaking)) {
        if (!confirmation) {
          // [ASSUMED] Recheck the winner against the reference with an
          // independent, equally public rehearsal seed.
          confirmedOrder = [originalChoice, 0];
          const retry = confirmedOrder.map(index => () => m.newBattle({
            ...inputs[index], seed: deriveSeed(inputs[index].seed, 'late-confirmation'),
          }, { preview: true }));
          confirmation = new RehearsalRun(retry, ps.playerId, ticks, {
            combatFirst: limits.combatFirst,
            cleanOnly: confirmedOrder.indexOf(limits.cleanOnly),
            contactRisks: limits.contactRisks && confirmedOrder.map(index => limits.contactRisks[index]),
          });
        }
        job.done = confirmation.run(deadline, control);
        if (job.done && Number.isFinite(confirmation.score.leaks)) choice = confirmedOrder[confirmation.score.index];
      }
      let confirmedPlan = null;
      const proposed = limits?.contactReviews?.get(plans[choice]);
      const reviewClear = limits?.reviewUncertainLayerClear && run.score.leaks === 0 && proposed?.type === 'layer-relay';
      const contactReview = run.score.leaks >= 2 || reviewClear ? proposed : null;
      const contact = contactReview?.type;
      const review = contactReview ?? limits?.gateReviews?.get(plans[choice]);
      const safeLayerClear = run.score.leaks === 0 && Number.isFinite(run.score.pace)
        && -run.score.pace <= 2 * (inputs[choice].timeLimit - 12);
      const afterOrdinary = contact && contact !== 'prior';
      if (job.done && review && (afterOrdinary || (!comparison && !confirmation)) && (contact || safeLayerClear)) {
        if (contact && !gateComparison) {
          const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
          budget[CONTACT_REVIEW_BUDGET[contact].rehearsed] = true;
          ps._botBudget = budget;
        }
        gateComparison ||= confirmFormationPair(m, ps, ticks, review.reference, review.candidate, contact, review.holdUid);
        job.done = gateComparison.run.run(deadline, control);
        if (job.done && gateComparison.improved()) {
          confirmedPlan = review.plan;
          if (!contact) (ps._botConfirmedGateStackRounds ??= new Set()).add(m.round);
        }
      }
      job.best = confirmedPlan || job.plans[choice] || job.best;
      if (job.done && comparison?.bountyRelay) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.confirmedBountyRelay = { changed: choice !== originalChoice };
        ps._botBudget = budget;
      }
      if (job.done && comparison?.relayRelief && choice !== originalChoice) {
        (ps._botRelayReliefRounds ??= new Set()).add(m.round);
      }
      if (countLead && job.done) ps._botFaLead = { round: m.round, lead: leads[choice] || null };
      const extra = comparison?.run || confirmation || gateComparison?.run;
      job.stats = { totalTicks: run.totalTicks + (extra?.totalTicks || 0),
        completed: run.completed + (extra?.completed || 0), considered: run.index + (extra?.index || 0),
        stopReason: extra?.stopReason || run.stopReason, choice,
        candidates: factories.length + (comparison?.count || confirmedOrder.length || (gateComparison ? 4 : 0)) };
      return job.done;
    },
  };
  return job;
}

/**
 * The same job with its candidates handed to the match's current host (DESIGN §14 rehearsal delegation): the browser
 * simulates the specs and only the winning index comes back (`accept`, which leaves `done` true and the pick in `best`
 * — the server is done with this rehearsal and simulates nothing), so `pending` is true until then — a takeover
 * (`takeOver`, `done` still false) runs the very same candidates here instead. A synchronous `run` (the one-shot
 * botPrep, tools, tests) takes a delegated job over at once: no browser can answer within one call.
 */
export function createDelegatedRehearsalJob(m, ps, chosen, plans, inputs, cap = null, limits = null) {
  const job = createRehearsalJob(m, ps, chosen, plans, inputs, null, cap, limits);
  const step = job.run;
  job.pending = true;
  /** The host's pick (MatchRehearsal checked the sender, the task and the index). */
  job.accept = (index) => { if (!job.pending) return; job.pending = false; job.done = true; job.best = job.plans[index]; };
  /** The server runs the same candidates (timeout, host gone, a failed or refused task). */
  job.takeOver = () => { job.pending = false; };
  job.run = (budgetMs, control) => { if (job.pending) job.takeOver(); return step(budgetMs, control); };
  return job;
}

/**
 * Rehearsal job: a player "tries out" candidate layouts — each distinct plan (up to m.botRehearsal) is simulated once
 * against the round's enemies with the real Battle and normal inputs, including start effects and layer gains.
 * [ASSUMED] Use the normal field seed (#315), with an independent meta RNG per candidate and no settlement.
 * The plan with the fewest counted leaks (then the most leader damage, then the most kills) wins (server/sim/rehearsal.js, on both sides of a
 * delegated rehearsal; a boss field ranks leader damage less a leak's cost first, §37.61). Every candidate's Battle is
 * built from a detached board (the live board is never modified).
 * The job can be stepped later: `job.run(budgetMs)` simulates until the wall-clock budget is used (checked every 4
 * ticks) and returns true once every candidate is done. A candidate whose counted leaks already exceed the best
 * finished one's stops early (it can no longer win) — not on a boss field.
 * @returns {null | ReturnType<typeof createRehearsalJob>} null when there is nothing to compare (no wave and no boss
 *   group, < 2 distinct plans, rehearsal off)
 */
export function createRehearsal(m, ps, chosen, plans) {
  return runSteps(createRehearsalSteps(m, ps, chosen, plans));
}

/**
 * createRehearsal as a step generator: yields after each candidate's preview input is taken (and, unless `delegate`,
 * after that candidate's Battle is built). Dropping the job between steps leaves all live state untouched, including
 * hand/temp, summons and dirty flags — the board the input was taken from is a copy.
 * `delegate` (the async bot-prep driver, Match.scheduleBotPrep): the candidates are offered to the current host's
 * browser (Match.delegateRehearsal — an AI teammate's prep only, and never a gameplay-plugin room). Nothing is built
 * here in that case; a synchronous caller leaves it off and simulates on the server.
 */
export function* createRehearsalSteps(m, ps, chosen, plans, { delegate = false, pooled = false, limits = null, candidateLimit = m.botRehearsal, maxCandidates = 8 } = {}) {
  const boss = !m.wave && bossWaveOf(m, ps);
  const distinct = distinctPlans(plans);
  if ((!m.wave && !boss) || distinct.length < 2 || !(m.botRehearsal > 0) || ps._botPlayerView) return null;
  // [ASSUMED] #315: a boss field has no time limit. Cap the rehearsal; do not use the live fight's seed.
  const cap = boss ? faRehearsalTicks(m) : null;
  const cands = distinct.slice(0, Math.min(maxCandidates, candidateLimit));
  const byUid = new Map(chosen.map((p) => [p.uid, p]));
  const inputs = [];
  const battles = [];
  // A rehearsal that may leave this thread — the host's browser (delegate) or the server's own pool (pooled) — builds
  // nothing here: those paths simulate the inputs and the takeover builds them later. Only a run that stays inline
  // builds each candidate Battle in this generator step, at the point 0.3.0 built it.
  const remote = delegate || pooled;
  for (const plan of cands) {
    try {
      const opts = boss ? bossCandidateOpts(m, ps, byUid, plan) : candidateOpts(m, ps, byUid, plan);
      if (!opts) break;
      inputs.push(opts);
      // The default path builds now, in this generator step, as 0.3.0 did. Delegation builds nothing: the host
      // simulates the specs, and a takeover builds these same inputs later.
      if (!remote && !limits) battles.push(m.newBattle(opts, { preview: true }));
    } catch {
      // A failed estimate cannot affect the match's error log or displace its default plan.
      break;
    }
    yield;
  }
  if (limits) cands.length = inputs.length;
  if (delegate && typeof m.delegateRehearsal === 'function') {
    const job = m.delegateRehearsal({ ps, chosen, plans: cands, inputs, cap, limits });
    if (job) return job;
  }
  // the server's own simulation pool (server/workers/roomPool.js), when the operator started one: the same candidates,
  // run on a thread instead of this one. A pool that is off, busy or broken returns null and the local run below takes
  // over — a refusal costs latency, never a different layout (MatchRehearsal.poolRehearsal). Only the asynchronous bot
  // prep driver asks for it (`pooled`): a synchronous caller cannot wait for a thread, so it keeps simulating inline.
  if (pooled && typeof m.poolRehearsal === 'function') {
    const job = m.poolRehearsal({ ps, chosen, plans: cands, inputs, cap, limits });
    if (job) return job;
  }
  return createRehearsalJob(m, ps, chosen, cands, inputs, remote || limits ? null : battles, cap, limits);
}

/**
 * Synchronous rehearsal (tools, tests): see createRehearsal. The board is restored exactly afterwards.
 * @returns {Map<number, string>} the chosen plan
 */
export function rehearse(m, ps, chosen, plans) {
  const job = createRehearsal(m, ps, chosen, plans);
  if (!job) return distinctPlans(plans)[0] || plans[0];
  job.run();
  return job.best;
}

// ---------------------------------------------------------------------------------------------------
// prep routine

function tryDo(fn) {
  try { const r = fn(); return !!(r && r.ok); } catch { return false; }
}

function canUseItem(m, ps, item) {
  const rec = m.gd.item(item.id);
  if (!rec) return false;
  if (rec.itemType === 'MAGIC') return m.registry.has('item:' + itemKey(item.id));
  const consume = typeof rec.kind === 'string' && rec.kind.startsWith('consume_on_equip');
  if (consume) return m.registry.has('item:' + itemKey(item.id));
  return true;
}

function context(m, ps, policy = null) {
  const owned = ownedBonds(m, ps);
  const model = fieldModel(m, ps);
  const plan = bondPlan(m, ps, owned);
  const copies = copyCounts(m, ps);
  let pairs = 0;
  for (const [b, k] of copies) if (k + 1 >= mergeNeed(m, b)) pairs++;
  const keep = keeperBases(m, ps, plan);
  if (policy) for (const p of ps.allChess()) if (policy.core(m, ps, p.id)) keep.add(m.gd.baseIdOf(p.id));
  const prior = ps._botPressureDamage ? m.lastResults.get(ps.playerId) : null;
  const leaks = (prior?.leaked || []).filter(leak => leak && leak.counted !== false).length;
  const coopDps = leaks >= 3 ? 2 : 0;
  return { ps, policy, owned, focus: plan.focus, second: plan.second, lockedCore: plan.lockedCore, keep, copies, pairs, roles: roles(m, ps), fly: model.flyTotal, model,
    mateBonds: teammateBonds(m, ps), coopDps };
}

/** Normal copies owned per base (board, hand, temp). */
function copyCounts(m, ps) {
  const out = new Map();
  for (const p of ps.allChess()) {
    if (m.gd.isGolden(p.id)) continue;
    const b = m.gd.baseIdOf(p.id);
    out.set(b, (out.get(b) || 0) + 1);
  }
  return out;
}

/**
 * Expected value of one shop refresh: Σ over the owned bases one copy short of an elite of P(the refresh shows a copy)
 * × MERGE_HIT, plus the keeper singles × PAIR_HIT. P = 1 − (1 − left / eligible copies)^chess slots — the shop's
 * copy-weighted roll over the shared pool's tiers ≤ shop level (PlayerState._rollChessSlot, pool.js roll).
 */
function refreshValue(m, ps, ctx, budget = null) {
  const L = ps.shop.level;
  const gd = ps.gd || m.gd;
  const affordable = (id, merge = false) => !budget || ps.priceOf({
    kind: 'chess', id, basePrice: gd.chessPrice(id),
  }) <= budget.afterRoll - (merge ? 0 : budget.reserve);
  const pool = planningPool(m, ps);
  let total = 0;
  for (const e of pool.entries.values()) if (e.left > 0 && e.tier <= L) total += e.left;
  if (!(total > 0)) return 0;
  const slots = m.gd.shopSlots(L).chess;
  let v = 0;
  for (const [b, k] of ctx.copies) {
    const e = pool.entries.get(b);
    if (!e || e.left <= 0 || e.tier > L) continue;
    const pShop = 1 - (1 - e.left / total) ** slots;
    // §37.37: the third copy of an engine pair doubles the engine's layers
    const engine = m.round < m.gd.bossRound && engineFor(m, m.gd.chess(b), ctx.focus);
    if (k + 1 >= mergeNeed(m, b)) {
      // [ASSUMED] An unaffordable completion can still be frozen for a later prep.
      const weight = affordable(b, true) ? 1 : 0.25;
      v += pShop * weight * (MERGE_HIT + (engine ? 2 * ENGINE_BONUS : 0));
    } else if (ctx.keep.has(b) && affordable(b)) v += pShop * PAIR_HIT;
  }
  // §35.63: a refresh may also show a missing member of the focus core bond on its way to the top threshold
  if (coreGap(m, ctx.focus, ctx.owned, ps)) {
    let miss = 1;
    let bondLeft = 0, missingLeft = 0;
    for (const [id, e] of pool.entries) {
      if (!(e.left > 0) || e.tier > L) continue;
      const c = m.gd.chess(id);
      if (!c || !(c.bonds || []).includes(ctx.focus)) continue;
      bondLeft += e.left;
      if (ctx.owned.bases.has(id) || !affordable(id)) continue;
      missingLeft += e.left;
      miss *= (1 - e.left / total) ** slots;
    }
    // §37.35: a member the opening strategy puts into this refresh is a missing one at the missing members' share
    const rigged = ctx.focus === bandMain(m, ps) ? bandRefreshGain(m, ps, ctx.focus) : 0;
    if (rigged > 0 && bondLeft > 0) miss *= (1 - missingLeft / bondLeft) ** rigged;
    v += (1 - miss) * CORE_HIT;
  }
  return v;
}

/**
 * Sell the weakest bench chess (temp and hand; the hand only with `handOnly`) that is not part of a merge pair (or
 * anything when keepPairs is false) and does not carry a 突变细胞 (its transformation after the battle is the point).
 * `keepFresh`: never a piece that came this prep (`boughtRound`: bought for the lineup, an elite just merged, a reward)
 * nor one gained since the bot's last prep ended (unseen, see rememberOwned: the operator a 突变细胞 transformation
 * gains joins the bench while its carrier's deployment is free — the placement step decides about it, not the shed's
 * piece value). After the Final Assault's hunt (§37.67) never a piece it keeps (faKeeps): the bench fights no more, but a
 * member of a bond that counts the hand still counts for the fight — a full hand then drops the temp piece instead.
 * Never the 杰西卡 seat's last copy of a 谢拉格 member (pagerKeeps, §37.69); `keepCarriers`: nor a piece carrying equipment.
 * §37.71: nor a piece the seat's plan protects (planProtected); a piece the plan sells goes first, weakest first.
 */
export function sellWeakestHand(m, ps, {
  keepPairs = true, below = Infinity, handOnly = false, keepFresh = false, keepCarriers = false, prepLayers = false,
} = {}) {
  const ctx = context(m, ps);
  let worst = null;
  let worstV = Infinity;
  let worstSold = false;
  let unadjusted = null;
  let unadjustedV = Infinity;
  let unadjustedSold = false;
  const projectedLayers = exclude => {
    const view = exclude ? Object.assign(Object.create(ps), { hand: ps.hand.map(piece => piece === exclude ? null : piece) }) : ps;
    const preview = previewPlayer(view);
    applyVisiblePrepLayers(preview, m.rules, { includeBondGains: true, extrasRound: m.round });
    return activatedLayers(preview.bonds);
  };
  const before = prepLayers ? projectedLayers(null) : 0;
  const faKept = ps._botFaHunt === m.round;
  for (const p of handOnly ? ps.hand : [...ps.temp, ...ps.hand]) {
    if (!p || p.kind !== 'chess' || (p.items || []).some((it) => isMutationCell(m.gd, it.id))) continue;
    if (faKept && faKeeps(m, ps, p)) continue;
    if (pagerKeeps(m, ps, p)) continue;
    if (keepCarriers && (p.items || []).length) continue;
    const base = m.gd.baseIdOf(p.id);
    if (keepPairs && !m.gd.isGolden(p.id) && (ctx.copies.get(base) || 0) >= 2) continue;
    if (keepFresh && (p.boughtRound === m.round || unseen(ps, p))) continue;
    if (planProtected(m, ps, p)) continue;
    const sold = planSells(m, ps, p.id);
    const value = pieceValue(m, ps, p, ctx);
    if (prepLayers && ((sold && !unadjustedSold) || (sold === unadjustedSold && value < unadjustedV))) {
      unadjusted = p;
      unadjustedV = value;
      unadjustedSold = sold;
    }
    // [ASSUMED] At the end of prep, value this round's deterministic
    // active-layer loss as part of the cost of freeing the slot.
    const v = prepLayers ? value + 4 * Math.max(0, before - projectedLayers(p)) : value;
    if ((sold && !worstSold) || (sold === worstSold && v < worstV)) { worstV = v; worst = p; worstSold = sold; }
  }
  if (!worst || (!worstSold && worstV >= below)) return false;
  if (!tryDo(() => ps.sell(worst.uid))) return false;
  if (prepLayers && unadjusted && worst !== unadjusted) {
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    budget.closingLayerSale = { sold: worst.id, kept: unadjusted.id };
    ps._botBudget = budget;
  }
  return true;
}

/**
 * The chess the bot owned when its last prep ended (`ps._botSeenUids`, written by botPrepEndSteps before Ready). A
 * piece outside it was gained after that prep — at SETTLE (a 突变细胞 transformation's operator, battle-result grants),
 * at the round start or in 机变 — and has not been through a placement step yet. No memory yet (a bot's first prep, a
 * seat just put under AI 托管): nothing counts as unseen.
 */
function rememberOwned(ps) {
  ps._botSeenUids = new Set(ps.allChess().map((p) => p.uid));
}
const unseen = (ps, p) => !!ps._botSeenUids && !ps._botSeenUids.has(p.uid);

/** Lineup gain of one copy of chess `id` (full board): best single swap into the current best lineup `cur`. */
function lineupGain(m, ps, id, ctx, cur) {
  const probe = { uid: -1, kind: 'chess', id, items: [] };
  let best = cur.score;
  for (let i = 0; i < cur.set.length; i++) {
    const trial = cur.set.slice();
    trial[i] = probe;
    // The purchase occupies a hand slot before arrangeSteps can withdraw the replaced operator.
    best = Math.max(best, lineupScore(m, ps, trial, ctx, Math.max(0, countFree(ps.hand) - 1)));
  }
  return best - cur.score;
}

// [ASSUMED] Under late-round pressure, compare two visible direct recruits
// with the same public-wave estimate used to pick a defensive lineup.
function* previewCombatPurchase(m, ps, ctx, reserve, minimumGain = 2, bridge = null, levelPrice = 0) {
  if (!ctx.model?.routes.length || ps.handSlot('chess') < 0) return null;
  const chosen = chooseLineup(m, ps, ctx).set;
  if (!chosen.length) return null;
  const gd = ps.gd || m.gd;
  const missing = bridge?.board.filter(base => !ctx.owned.bases.has(base));
  if (missing && missing.length !== 1) return null;
  const medicOnly = ps._botContactMedicOffersOnly;
  const offers = ps.shop.slots.flatMap((slot, index) => {
    if (!slot || slot.sold || slot.kind !== 'chess' || ps.priceOf(slot) > ps.funds - reserve
      || (levelPrice > 0 && ps.priceOf(slot) <= ps.funds - reserve - levelPrice)
      || ps.completesChessMerge(slot.id) || ctx.owned.bases.has(gd.baseIdOf(slot.id))) return [];
    if (missing && gd.baseIdOf(slot.id) !== missing[0]) return [];
    if (medicOnly && (ps.priceOf(slot) > 3 || !contactMedicRecord(gd.chess(slot.id)))) return [];
    return [{ index, slot, rating: buyScore(m, ps, slot.id, ctx) - ps.priceOf(slot) }];
  }).filter(offer => medicOnly || offer.rating > 0).sort((a, b) => b.rating - a.rating || a.index - b.index).slice(0, 2);
  if (!offers.length) return null;
  const heldGear = ps._botRelayOwnedGear && ps.itemCards().find(item => {
    const record = gd.item(item.id);
    return !record?.canGiveBond && !record?.requiresBondId && faItemMods(record)
      && !ps.completesItemMerge(item.id) && item.uid !== ps._botBankedCoin?.uid;
  });
  const lethalReview = !!ps._botLethalShopRecruit;
  const beforeDetail = lethalReview ? { observeHpLoss: true } : heldGear ? { heldGear } : null;
  const baseline = yield* previewPurchaseLeaks(m, ps, chosen, null, beforeDetail);
  if (beforeDetail?.carrier && Number.isFinite(baseline)) {
    ps._botRelayOwnedGearTrial = { item: heldGear.id, carrier: beforeDetail.carrier, leaks: baseline };
  }
  if (!Number.isFinite(baseline) || baseline < minimumGain) return null;
  if (lethalReview && !(beforeDetail.hpLoss >= ps.lp)) return null;
  let best = -1;
  let bestLeaks = baseline + 1 - minimumGain;
  let bestPositions = null;
  let bestSet = null;
  const preserveCore = (ps._botUpcomingCleanRecruit || ps._botTransitionRecruit || ps._botRelayCleanPurchase || lethalReview || levelPrice > 0 || medicOnly)
    && ctx.lockedCore;
  const core = preserveCore ? lineupBonds(m, ps, chosen)[preserveCore] : null;
  for (const { index, slot } of offers) {
    // Blocking summon previews allocate consecutive negative UIDs from -1.
    const trial = bridge ? bridgeFormation(gd, [...ps.allChess(), { uid: Number.MIN_SAFE_INTEGER, id: slot.id, kind: 'chess', items: [] }], bridge, chosen)
      : projectedRecruitLineup(m, ps, ctx, chosen, slot.id);
    if (!trial || (preserveCore && !preservesDedicatedCore(m, ps, preserveCore, core, trial))) continue;
    const positions = ps._botKeepRecruitForecast ? [] : null;
    const detail = lethalReview ? { observeHpLoss: true } : heldGear ? { heldGear } : null;
    const leaks = yield* previewPurchaseLeaks(m, ps, trial, positions, detail);
    if (lethalReview && (!(detail.hpLoss <= ps.lp - 2) || !(detail.layers >= beforeDetail.layers))) continue;
    if (leaks >= bestLeaks) continue;
    best = index;
    bestLeaks = leaks;
    bestPositions = positions;
    bestSet = trial;
  }
  if (best < 0) return null;
  const forecast = { index: best, before: baseline, after: bestLeaks, ...(bestPositions && { positions: bestPositions }) };
  const clean = bestLeaks === 0;
  if (!lethalReview && !(clean ? ps._botRepeatRelayClean : ps._botRepeatRelayFallback)) return forecast;
  if (!lethalReview && !clean && (bestLeaks >= gd.lpCapPerRound || baseline - bestLeaks < 4
    || ps.priceOf(ps.shop.slots[best]) > 3)) return null;
  // [ASSUMED] Any discretionary recruit must beat a stronger no-spend
  // formation before committing coins, under another public seed.
  const publicSeedSalt = lethalReview ? 'lethal-shop-recruit' : clean ? 'relay-clean-recruit' : 'relay-fallback';
  const referenceDetail = { publicSeedSalt, observeHpLoss: lethalReview };
  const afterDetail = { publicSeedSalt, observeHpLoss: lethalReview };
  const alternate = { ...LAYOUT_PARAMS, hold: 8, spread: 3 };
  const prior = yield* previewPurchaseLeaks(m, ps, chosen, null, referenceDetail, alternate);
  if (!Number.isFinite(prior) || prior < (clean ? 1 : 4)) return { ...forecast,
    repeated: { before: Number.isFinite(prior) ? prior : null, after: null, reject: 'reference' } };
  const after = yield* previewPurchaseLeaks(m, ps, bestSet, null, afterDetail);
  const reduction = prior - after;
  const layerLoss = referenceDetail.layers - afterDetail.layers;
  const adequate = lethalReview ? referenceDetail.hpLoss >= ps.lp && afterDetail.hpLoss <= ps.lp - 2
    : clean ? after === 0 : reduction >= 3 && after < gd.lpCapPerRound;
  const keepLayers = lethalReview ? layerLoss <= 0 : !(layerLoss > 2 * reduction);
  const reject = !adequate ? 'leaks' : !keepLayers ? 'layers' : null;
  forecast.repeated = { before: prior, after: Number.isFinite(after) ? after : null,
    ...(Number.isFinite(layerLoss) && { layerLoss }), ...(reject && { reject }) };
  return forecast;
}

function contactMedicRecord(rec) {
  return rec?.profession === 'MEDIC' && rec.subProfessionId !== 'incantationmedic';
}

// [ASSUMED] When no regular medic is owned, a visible low-cost recruit
// can keep the main contact alive. Compare it against the no-spend board.
function* reviewContactMedicPurchase(m, ps, ctx, reserve) {
  const gd = ps.gd || m.gd;
  if (ps._botContactMedicPurchaseRound === m.round || ps.allChess().some(piece => contactMedicRecord(gd.chess(piece.id)))) return false;
  if (!ps.shop.slots.some(slot => slot?.kind === 'chess' && !slot.sold && ps.priceOf(slot) <= Math.min(3, ps.funds - reserve)
    && contactMedicRecord(gd.chess(slot.id)))) return false;
  ps._botContactMedicPurchaseRound = m.round;
  const seat = Object.assign(Object.create(ps), {
    _botKeepRecruitForecast: true, _botRecruitPrepProjection: true, _botRecruitExactWave: true,
    _botContactMedicOffersOnly: true, _botRepeatRelayClean: true, _botRepeatRelayFallback: true,
  });
  const forecast = yield* previewCombatPurchase(m, seat, ctx, reserve, 4);
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  const id = forecast && ps.shop.slots[forecast.index]?.id;
  const reviewed = forecast?.repeated;
  const layerAllowance = ps._botContactMedicTinyLayerCost && reviewed?.before - reviewed?.after >= 4 ? 1 : 0;
  const accepted = !!id && reviewed && !reviewed.reject && Math.max(forecast.after, reviewed.after) <= 3
    && (reviewed.layerLoss ?? Infinity) <= layerAllowance && buyOffer(m, ps, forecast.index);
  budget.contactMedicRecruit = { accepted: !!accepted, ...(id && { id, before: forecast.before, after: forecast.after, repeated: reviewed }) };
  ps._botBudget = budget;
  if (accepted) {
    const base = gd.baseIdOf(id);
    const recruit = ps.allChess().find(piece => gd.baseIdOf(piece.id) === base);
    if (recruit && forecast.positions) {
      const positions = forecast.positions.map(([key, uid, dir]) =>
        [key, uid === Number.MIN_SAFE_INTEGER ? recruit.uid : uid, dir]);
      ps._botPreparedRecruit = { round: m.round, base, positions };
    }
  }
  return !!accepted;
}

function bridgeFormation(gd, pieces, bridge, fallback) {
  const byBase = new Map();
  for (const piece of pieces) {
    const id = gd.baseIdOf(piece.id);
    if (!byBase.has(id) || gd.isGolden(piece.id)) byBase.set(id, piece);
  }
  if (!bridge.board.every(id => byBase.has(id))) return null;
  return [...new Set([...bridge.board.map(id => byBase.get(id)), ...fallback])].slice(0, fallback.length);
}

function projectedRecruitLineup(m, ps, ctx, chosen, id) {
  const piece = { uid: Number.MIN_SAFE_INTEGER, kind: 'chess', id, items: [] };
  if (chosen.length < ps.deployCap) return [...chosen, piece];
  return chosen.map(out => chosen.map(op => op === out ? piece : op))
    .map(set => ({ set, value: lineupScore(m, ps, set, ctx) }))
    .sort((a, b) => b.value - a.value)[0].set;
}

// [ASSUMED] In a full lineup, two visible recruits are worth a joint trial
// if they can open a dormant two-member small bond without weakening the core.
function* previewRelayRecruitPair(m, ps, ctx, reserve, single, levelPrice = 0) {
  const gd = ps.gd || m.gd;
  const spare = countFree(ps.hand) - 2;
  if (spare < 0 || single?.after === 0) return null;
  const chosen = chooseLineup(m, ps, ctx).set;
  if (chosen.length < 2 || chosen.length !== ps.deployCap) return null;
  const original = lineupBonds(m, ps, chosen);
  const core = ctx.lockedCore && original[ctx.lockedCore];
  const available = ps.funds - reserve;
  const budget = Math.min(available, levelPrice > 0 ? 6 : 5);
  const offers = ps.shop.slots.flatMap((slot, index) => {
    if (slot?.kind !== 'chess' || slot.sold || gd.isGolden(slot.id)) return [];
    const base = gd.baseIdOf(slot.id);
    const price = ps.priceOf(slot);
    if (ctx.owned.bases.has(base) || price > budget) return [];
    const bonds = gd.chess(slot.id)?.bonds?.filter(id => {
      const bond = gd.bond(id);
      return bond && !bond.isCore && bond.thresholds?.[0] === 2 && !original[id]?.count;
    }) || [];
    return bonds.length ? [{ slot, index, base, price, bonds,
      piece: { uid: Number.MIN_SAFE_INTEGER + index, kind: 'chess', id: slot.id, items: [] } }] : [];
  });
  let best = null;
  for (const [i, first] of offers.entries()) for (const second of offers.slice(i + 1)) {
    const price = first.price + second.price;
    if (first.base === second.base || price > budget || (levelPrice > 0 && price <= available - levelPrice)) continue;
    const bond = first.bonds.find(id => second.bonds.includes(id));
    if (!bond) continue;
    for (let a = 0; a < chosen.length; a++) for (let b = a + 1; b < chosen.length; b++) {
      const set = chosen.slice();
      set[a] = first.piece;
      set[b] = second.piece;
      const bonds = lineupBonds(m, ps, set, spare);
      if (!bonds[bond]?.active || (core && (bonds[ctx.lockedCore]?.tier ?? -1) < core.tier)) continue;
      const value = lineupScore(m, ps, set, ctx, spare) - price;
      if (!best || value > best.value) best = { first, second, bond, set, value };
    }
  }
  if (!best) return null;
  // A cheaper single that already clears does not justify the two-card trade.
  const one = levelPrice > 0 ? yield* previewCombatPurchase(m, ps, ctx, reserve, 1) : single;
  if (one?.after === 0) return null;
  const alternate = { ...LAYOUT_PARAMS, hold: 8, spread: 3 };
  const before = one?.before ?? (yield* previewPurchaseLeaks(m, ps, chosen));
  if (!Number.isFinite(before) || before < 3) return null;
  const positions = [];
  if ((yield* previewPurchaseLeaks(m, ps, best.set, positions)) !== 0) return null;
  const secondSeed = { publicSeedSalt: 'relay-pair-recruit' };
  const reference = yield* previewPurchaseLeaks(m, ps, chosen, null, secondSeed, alternate);
  if (!Number.isFinite(reference) || reference < 2) return null;
  if ((yield* previewPurchaseLeaks(m, ps, best.set, null, { publicSeedSalt: 'relay-pair-recruit' })) !== 0) return null;
  return { offers: [best.first, best.second], positions, before, bond: best.bond };
}

function commitRelayRecruitPair(m, ps, pair, reserve, levelPrice = 0) {
  const gd = ps.gd || m.gd;
  const recruits = new Map();
  const bought = [];
  for (const { slot, index, piece, base } of pair.offers) {
    const offered = ps.shop.slots[index];
    if (offered !== slot || offered.sold || ps.priceOf(offered) > ps.funds - reserve
      || ps.allChess().some(chess => gd.baseIdOf(chess.id) === base) || !buyOffer(m, ps, index)) break;
    bought.push(slot.id);
    const recruit = ps.allChess().find(chess => gd.baseIdOf(chess.id) === base);
    if (recruit) recruits.set(piece.uid, recruit.uid);
  }
  if (!bought.length) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.relayRecruitPair = { bought, bond: pair.bond, before: pair.before, ...(levelPrice && { levelPrice }) };
  if (recruits.size === 2) {
    ps._botPreparedRecruit = { round: m.round, positions: pair.positions.map(
      ([key, uid, dir]) => [key, recruits.get(uid) ?? uid, dir]) };
  }
  ps._botBudget = budget;
  return true;
}

// [ASSUMED] A cheap card already in the shop can unlock stored layers on
// the final board. Keep the existing bonds and require a nonlethal trial
// with at least as much output as the owned roster.
function* previewHiddenGateRecruit(m, ps, ctx, reserve) {
  const gd = ps.gd || m.gd;
  if (ps.handSlot('chess') < 0 || keepsFunds(ps)) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  const reviews = budget.hiddenGateShopReview ?? [];
  if (reviews.length >= 2) return false;
  const layered = new Set(Object.entries(ps.bonds).filter(([id, state]) => {
    const bond = gd.bond(id);
    const benchLayers = ps._botHiddenBenchGateShop && bond?.countMode === 'BOARD_AND_DECK';
    const floor = benchLayers || ps._botReviewSmallGateRecruit ? 1 : 24;
    return !state.active && state.layers >= floor && bond && !bond.isCore
      && state.count + 1 === thresholdsOf(bond)[0];
  }).map(([id]) => id));
  if (!layered.size) return false;
  const offers = ps.shop.slots.flatMap((slot, index) => {
    if (slot?.kind !== 'chess' || slot.sold || ctx.owned.bases.has(gd.baseIdOf(slot.id))
      || reviews.some(review => review.id === slot.id)
      || !gd.chess(slot.id)?.bonds?.some(id => layered.has(id))) return [];
    const price = ps.priceOf(slot);
    if (price > Math.min(3, ps.funds - reserve)) return [];
    return [{ slot, index, piece: { uid: Number.MIN_SAFE_INTEGER + index, kind: 'chess', id: slot.id, items: [] } }];
  });
  if (!offers.length) return false;
  const chosen = chooseLineup(m, ps, ctx).set;
  if (chosen.length !== ps.deployCap) return false;
  const base = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, leaderHitbox: true, fixedLeader: true }, { measure: true });
  if (base.size !== chosen.length) return false;
  const probe = Object.assign(Object.create(ps), { _botBossPrepBondLayers: true });
  if (ps._botHiddenBenchGateShop
    && (yield* previewHiddenBenchGateShop(m, ps, probe, chosen, base, offers, budget, reviews))) return true;
  if (reviews.length >= 2) return false;
  const swap = localHiddenGateSwap(m, ps, chosen, base, offers.map(offer => offer.piece));
  if (!swap) return false;
  const incoming = swap.alternate.ins[0];
  const offer = offers.find(row => row.piece.uid === incoming.uid);
  if (!offer) return false;
  const parts = new Map([...chosen, incoming].map(piece => [piece.uid, piece]));
  const partner = visibleBossMateInput(m, ps);
  const reviewed = yield* confirmBossFormation(m, probe, [base, swap.plan], parts, faRehearsalTicks(m), partner,
    { minimumLayerGain: swap.minimumLayerGain, publicWindow: visibleBossTeamWindow(m), layerDamageFloor: 1, keepSharedLife: true });
  const committed = reviewed && ps.shop.slots[offer.index] === offer.slot && buyOffer(m, ps, offer.index);
  if (committed && ps._botAllowActiveMinorAtGate) {
    const piece = ps.allChess().find(member => gd.baseIdOf(member.id) === gd.baseIdOf(incoming.id));
    if (piece) ps._botReadyGateRecruit = { round: m.round, uid: piece.uid };
  }
  reviews.push({ id: incoming.id, gain: swap.gain, reviewed, committed });
  budget.hiddenGateShopReview = reviews;
  ps._botBudget = budget;
  return committed;
}

// [ASSUMED] A BOARD_AND_DECK alliance can cross the public layer gate
// with an unused reserve slot, without displacing a deployed operator.
function* previewHiddenBenchGateShop(m, ps, probe, chosen, base, offers, budget, reviews) {
  const gd = ps.gd || m.gd;
  const target = hiddenCoreLayerTarget(m, ps);
  const handSlot = freeSlot(ps.hand);
  if (target == null || handSlot < 0 || ps._botGateBenchRecruitRound === m.round) return false;
  const visible = offers.filter(offer => (!ps._botBenchGateTailOnly || ps.funds - ps.priceOf(offer.slot) <= 1)
    && gd.chess(offer.piece.id)?.bonds?.some(id => gd.bond(id)?.countMode === 'BOARD_AND_DECK' && !ps.bonds[id]?.active));
  if (!visible.length) return false;
  const board = plannedBoard(new Map(chosen.map(piece => [piece.uid, piece])), base);
  const projectedLayers = source => {
    const copy = previewPlayer(source, board);
    applyVisiblePrepLayers(copy, m.rules, { includeBondGains: true });
    return activatedLayers(copy.bonds);
  };
  const before = projectedLayers(probe);
  let scoutedGain = 0;
  let pendingGain = 0;
  if (ps._botBenchGateScoutedPrep && target > before && target - before <= 200) {
    const players = new Map(m.publicView().players.map(seat => [seat.playerId, seat]));
    for (const mate of m.alivePlayers()) {
      if (mate === ps) continue;
      const visible = players.get(mate.playerId);
      const gain = scoutedLayerGain(m, mate, visible, { estimateUnready: true });
      scoutedGain += gain;
      if (!visible?.ready) pendingGain += gain;
    }
    // [ASSUMED] Teammates can still change position. Treat their current
    // prep gain as a snapshot and verify the board itself independently.
    budget.hiddenBenchGateEstimate = { before, target, scoutedGain };
    ps._botBudget = budget;
  }
  const shortfall = target - before - scoutedGain;
  if (!(shortfall > 0 && shortfall <= 60)) return false;
  // [ASSUMED] A partial bench contribution can be worth considering when
  // substantial visible prep gains belong to boards that are still changing.
  const minimum = ps._botBenchGatePendingAllowance
    ? Math.min(shortfall, Math.max(12, shortfall - Math.min(32, Math.ceil(pendingGain / 2))))
    : Math.max(1, shortfall - 16);
  const benchOffers = visible.flatMap(offer => {
    const hand = ps.hand.slice();
    hand[handSlot] = offer.piece;
    const contender = Object.assign(Object.create(probe), { hand });
    const gain = projectedLayers(contender) - before;
    return gain >= minimum ? [{ offer, contender, gain }] : [];
  }).sort((a, b) => b.gain - a.gain || a.offer.index - b.offer.index);
  const best = benchOffers[0];
  if (!best) return false;
  const { offer, contender, gain } = best;
  const reviewed = yield* confirmBossFormation(m, probe, [null, null], null, faRehearsalTicks(m), visibleBossMateInput(m, ps),
    { boards: [board, board], seats: [probe, contender], minimumLayerGain: gain, publicWindow: visibleBossTeamWindow(m),
      layerDamageFloor: 1, keepSharedLife: true });
  const committed = reviewed && ps.shop.slots[offer.index] === offer.slot && buyOffer(m, ps, offer.index);
  if (committed) ps._botGateBenchRecruitRound = m.round;
  reviews.push({ id: offer.piece.id, gain, shortfall, reviewed, committed, bench: true });
  budget.hiddenGateShopReview = reviews;
  ps._botBudget = budget;
  return committed;
}

export function* previewTransitionLevelPair(m, ps) {
  if (ps.shop.level !== 3 || ps.shop.upgradePrice <= 0) return false;
  const price = ps.shop.upgradePrice;
  const reserve = fundsReserve(m, ps);
  if (ps.funds < price + reserve || ps.shop.slots.some(slot => slot?.kind === 'chess' && !slot.sold
    && ps.completesChessMerge(slot.id) && ps.priceOf(slot) <= ps.funds - reserve)) return false;
  const ctx = context(m, ps);
  const seat = Object.assign(Object.create(ps), { _botRecruitPrepProjection: true, _botRecruitExactWave: true });
  const pair = yield* previewRelayRecruitPair(m, seat, ctx, reserve, null, price);
  return !!pair && commitRelayRecruitPair(m, ps, pair, reserve, price);
}

// [ASSUMED] A visible recruit that prevents a leak can take priority over
// a paid second-round upgrade when the player cannot afford both.
export function* previewOpeningRecruit(m, ps) {
  const gd = ps.gd || m.gd;
  const price = Math.max(0, ps.shop.upgradePrice);
  if (!m.wave || ps.shop.level >= 2 || price === 0 || ps.funds < price || gd.maxShopLevel < 2) return false;
  const reserve = fundsReserve(m, ps);
  if (ps._botOpeningOnlyLevelTrade) {
    // Compare with an actual upgrade decision. A board that would recruit
    // or shop first can keep that existing plan.
    const { purchase, solid } = openingLevelPlan(m, ps, price, true);
    if (purchase || !solid || ps.allChess().length < Math.min(2, ps.deployCap) || ps.funds - price < reserve) return false;
  }
  const forecast = yield* previewCombatPurchase(m, ps, context(m, ps), reserve, 1);
  if (!forecast || (ps._botOpeningClearRecruit && forecast.after !== 0)) return false;
  const slot = ps.shop.slots[forecast.index];
  if (ps.funds >= price + ps.priceOf(slot) + reserve || !buyOffer(m, ps, forecast.index)) return false;
  ps._botBudget = { round: m.round, level: 'chess', purchase: slot.id,
    previewPurchase: { id: slot.id, before: forecast.before, after: forecast.after } };
  return true;
}

function* previewPurchaseLeaks(m, ps, pieces, positions = null, details = null, layout = LAYOUT_PARAMS) {
  const plan = yield* planLayoutSteps(m, ps, pieces, layout, { measure: true });
  if (plan.size !== pieces.length) return Infinity;
  if (positions) for (const [uid, key] of plan) positions.push([key, uid, planDir(plan, uid)]);
  const board = plannedBoard(new Map(pieces.map(p => [p.uid, p])), plan);
  const summons = ps._botPreviewFrontTokens ? previewFrontTokens(m, ps, board) : [];
  if (ps._botPreviewRecruitSummons) yield* previewExtraTokenMoves(m, ps, board, summons);
  if (details?.heldGear) {
    const view = previewPlayer(ps, board);
    const item = view.find(details.heldGear.uid);
    const target = (item?.area === 'hand' || item?.area === 'temp') && itemTarget(m, view, item.piece);
    if (target && view.find(target.uid)?.area === 'board' && slotFree(m, view, target, view.gd.item(item.piece.id))) {
      // [ASSUMED] Only forecast a worn passive with an empty slot.
      // The projected slot and item are detached from the actual player.
      view[item.area][item.idx] = null;
      target.items = [...(target.items || []), item.piece];
      details.carrier = target.id;
      return yield* publicBoardLeaks(m, view, view.board, null, true, details);
    }
  }
  return yield* publicBoardLeaks(m, ps, board, null, true, details);
}

// [ASSUMED] Attribute a rehearsal leak only when that enemy type has
// one disclosed ground entrance and is not also a known death spawn.
function rehearsalGateLosses(gd, options, playerResult) {
  const gatesByEnemy = new Map();
  const spawnedTypes = new Set();
  for (const spawn of options.spawns) {
    const enemy = gd.enemy(spawn.enemyKey);
    const child = enemy?.talents?.bbStr?.['DeadSpawn.enemy_key'];
    if (child) spawnedTypes.add(child);
    const route = options.routes[spawn.routeIndex];
    if (!route) continue;
    const gates = gatesByEnemy.get(spawn.enemyKey) || new Set();
    gates.add(route.motion === 'FLY' ? null : gateOf(route.start, false));
    gatesByEnemy.set(spawn.enemyKey, gates);
  }
  const losses = { upper: 0, lower: 0 };
  for (const leak of playerResult?.leaked || []) {
    if (!leak || leak.counted === false || spawnedTypes.has(leak.enemyKey)) continue;
    const gates = gatesByEnemy.get(leak.enemyKey);
    if (gates?.size !== 1) continue;
    const [gate] = gates;
    if (gate === 'upper' || gate === 'lower') losses[gate]++;
  }
  return losses;
}

function* publicBoardLeaks(m, ps, board, trialCommand = null, recruitTrial = false, details = null) {
  const input = visibleBattleOptions(m, ps, board, [], null, trialCommand, recruitTrial, !!details);
  if (!input) return Infinity;
  if (details?.publicSeedSalt) input.seed = deriveSeed(input.seed, details.publicSeedSalt);
  const onComplete = details?.observeGates || details?.observeHpLoss ? result => {
    if (result.synthetic || result.errors) return;
    const seat = result.perPlayer?.[ps.playerId];
    if (details.observeGates) details.gates = rehearsalGateLosses(ps.gd || m.gd, input, seat);
    if (details.observeHpLoss && seat) details.hpLoss = seat.leaked.filter(leak => leak && leak.counted !== false)
      .reduce((sum, leak) => sum + (leak.lpr ?? 1), 0);
  } : null;
  const run = new RehearsalRun([() => m.newBattle(input, { preview: true })], ps.playerId, rehearsalCap(input.timeLimit), { stage: 1, onComplete });
  for (;;) {
    let steps = 0;
    if (run.run(() => steps >= 48, { note: count => { steps += count; } })) {
      if (details) {
        details.layers = run.score.gain + (input.preparedLayerGain || 0);
        details.clearSeconds = -run.score.pace / 2;
        details.timeLimit = input.timeLimit;
      }
      return run.score.leaks;
    }
    yield;
  }
}

/**
 * Prep start: sell bench chess that neither make the lineup nor build toward something (a pair that can still
 * merge, the focus bond, an elite) — they only block merges; the refund buys more. Keeps a few spare bench units.
 */
export function sellJunk(m, ps, policy = null) {
  const ctx = context(m, ps, policy);
  const gainAsset = ps._botAcquireGainAsset ? bestGainAsset(m, ps, ctx)?.piece : null;
  const { bench } = chooseLineup(m, ps, ctx);
  const keep = [];
  const junk = [];
  const pool = planningPool(m, ps);
  for (const p of bench) {
    // §37.69: the 杰西卡 seat's last copy of a 谢拉格 member is neither sold nor counted in the bench budget; §37.71: nor
    // a piece the plan protects
    if (pagerKeeps(m, ps, p) || planProtected(m, ps, p)) continue;
    const c = chessRec(m, p.id, ps);
    if (!c) continue;
    const base = m.gd.baseIdOf(p.id);
    const copies = c.isGolden ? 0 : ctx.copies.get(base) || 0;
    // a pair whose third copy can still come (the merge's reward is worth it for any pair)
    const pairLive = copies + 1 >= mergeNeed(m, base) && (pool.left(base) > 0 || !pool.has(base));
    const coreReady = (c.bonds || []).some((b) => m.gd.bond(b)?.isCore && (ctx.owned.counts.get(b) || 0) >= CORE_KEEP_OWNED);
    // §37.71: a piece the plan sells is junk
    const sold = planSells(m, ps, p.id);
    const useful = !sold && (p === gainAsset || c.isGolden || pairLive || ctx.keep.has(base) || coreReady
      || survivalBenchGain(m, ps, c) > 0 || (copies >= 2 && m.round <= 6));
    (useful ? keep : junk).push({ p, v: pieceValue(m, ps, p, ctx) + (sold ? 0 : pairLive ? 150 : useful ? 100 : 0) });
  }
  // bench budget: at most BENCH_BUDGET spare units beyond the lineup (pairs first)
  const all = keep.concat(junk).sort((a, b) => b.v - a.v);
  const overflow = all.slice(m.isSolo ? BENCH_BUDGET : COOP_BENCH_BUDGET);
  const junkSales = junk.slice(0, 4);
  // Use one spare spot for an owned layer engine without bumping a combat reserve.
  const spareEngine = ps._botLateReserveFreeSlot && countFree(ps.hand) >= 2
    ? [...overflow, ...junkSales].find(({ p }) => !planSells(m, ps, p.id)
      && survivalBenchGain(m, ps, chessRec(m, p.id, ps), true) > 0)?.p : null;
  const layerCommand = ps._botLayerCommandOnPlannedSale && !policy
    && Object.values(ps.bonds).some(bond => bond.active)
    && commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_sell_char_bond_layer') ? commandView(ps) : null;
  const layerSale = layerCommand?.usable && layerCommand.currentCost === 0
    ? [...overflow, ...(m.round >= 5 ? junkSales : [])].map(({ p }) => p)
      .filter(piece => piece !== spareEngine && !piece.items?.length && ps.find(piece.uid)?.area === 'hand'
        && ps.gd.tierOf(piece.id) >= (ps._botLayerSaleMinTier || 1)
        && layerCommand.targets.some(target => target.uid === piece.uid))
      .sort((a, b) => ps.gd.tierOf(b.id) - ps.gd.tierOf(a.id))[0] : null;
  const sell = piece => {
    // [ASSUMED] Substitute the zero-cost command for exactly one of
    // the ordinary bench sales, leaving the disposition unchanged.
    if (piece === layerSale && ps.useCommand(layerCommand.effectId, { uid: piece.uid }).ok) {
      const audit = ps._botCommandAudit?.round === m.round ? ps._botCommandAudit : { round: m.round, picks: [], uses: [] };
      audit.uses.push(layerCommand.effectId);
      (audit.casts ??= []).push({ effectId: layerCommand.effectId, target: piece.id, plannedBenchSale: true });
      ps._botCommandAudit = audit;
      return;
    }
    tryDo(() => ps.sell(piece.uid));
  };
  for (const { p } of overflow) if (p !== spareEngine) sell(p);
  for (const { p } of junkSales) if (m.round >= 5 && p !== spareEngine && ps.find(p.uid)) sell(p);
}

function scoreRewardOffer(m, ps, offer, ctx, policy) {
  const gd = ps?.gd || m.gd;
  const reprise = ps._botRepriseRewardFit && ps.bandId === 'band_bonus'
    && offer.slots.some(slot => slot.kind === 'chess' && !slot.sold);
  const fit = reprise || (ps._botVisiblePromotionFit && offer.source === 'merge'
    && offer.slots.some(slot => slot.kind === 'chess' && !slot.sold));
  // Fit each displayed offer to the newly owned lineup, including any prior picks.
  const combatRewards = reprise && ps._botRepriseWaveRewards && (offer.source === 'merge' || offer.source === 'command');
  const lineupContext = combatRewards ? { ...ctx, currentWaveOnly: true, coopDps: 2.5 } : ctx;
  const lineup = fit ? chooseLineup(m, ps, lineupContext).set : null;
  const reference = lineup && lineupScore(m, ps, lineup, lineupContext);
  const projected = reprise ? new Map() : null;
  const choices = [];
  offer.slots.forEach((slot, index) => {
    if (slot.sold) return;
    let score = slot.kind === 'item' ? (canUseItem(m, ps, slot) ? 10 : 1) + gd.tierOf(slot.id) * 3 : buyScore(m, ps, slot.id, ctx);
    if (fit && slot.kind === 'chess' && !ps.completesChessMerge(slot.id)) {
      const next = projectedRecruitLineup(m, ps, lineupContext, lineup, slot.id);
      const improvement = Math.max(0, lineupScore(m, ps, next, lineupContext) - reference);
      projected?.set(slot.id, improvement);
      // [ASSUMED] A free recruit that improves this battle earns some
      // priority while a complete promotion retains its separate value.
      score += combatRewards ? Math.min(24, improvement * 0.8) : Math.min(18, improvement * 0.6);
    }
    // §37.69: the 杰西卡 seat takes a missing 谢拉格 member first (the highest tier).
    if (slot.kind === 'chess' && !policy) {
      const plan = pagerPlan(m, ps);
      if (plan && (chessRec(m, slot.id, ps)?.bonds || []).includes(plan.bond) && !plan.owned.bases.has(gd.baseIdOf(slot.id))) {
        score += 1000 + gd.tierOf(slot.id);
      }
    }
    if (score > -Infinity) choices.push({ index, id: slot.id, kind: slot.kind, score });
  });
  return { choices, reprise, combatRewards, projected };
}

/** Take the queued pick-one offers (merge rewards, special refreshes — free; they last until picked, the bot takes them at once). */
function takeOffers(m, ps, policy = null, preferred = null, maxPicks = 4) {
  const gd = ps?.gd || m.gd;
  for (let guard = 0; guard < maxPicks && ps.offers.length; guard++) {
    const offer = ps.offers[0];
    const ctx = context(m, ps, policy);
    const { choices, reprise, combatRewards, projected } = scoreRewardOffer(m, ps, offer, ctx, policy);
    const highest = choices.reduce((best, row) => !best || row.score > best.score ? row : best, null);
    const hinted = guard === 0 && preferred?.offer === offer ? offer.slots[preferred.index] : null;
    const preview = hinted?.id === preferred?.id && hinted?.kind === 'chess' && !hinted.sold ? preferred : null;
    const best = preview?.index ?? highest?.index ?? -1;
    if (best < 0) break;
    const picked = offer.slots[best];
    if (ps.handSlot(picked.kind) < 0) {
      if (ps.equipHand && picked.kind === 'item') equipItems(m, ps);
      else sellWeakestHand(m, ps, { keepPairs: false });
    }
    const before = picked.kind === 'chess' && sellOnArrival(m, ps, ctx, picked.id) ? new Set(ps.allChess().map((p) => p.uid)) : null;
    const existingElite = preview?.promotedId
      ? new Set(ps.allChess().filter(piece => piece.id === preview.promotedId).map(piece => piece.uid)) : null;
    const took = tryDo(() => ps.pickReward(best));
    if (reprise) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      (budget.repriseRewards ??= []).push({ source: offer.source, id: picked.id, claimed: took,
        lineupGain: projected.get(picked.id) ?? null, ...(combatRewards && { combatFit: true }) });
      ps._botBudget = budget;
    }
    if (!took) {
      // could not take it (sold out / no room): drop the offer
      ps.offers.shift();
      ps.dirty();
    } else if (before) {
      // §37.42: 缪尔赛思 outside 炎 is sold at once (her 变形同构体 stays)
      const fresh = ps.allChess().find((p) => !before.has(p.uid) && p.id === picked.id);
      if (fresh && !planProtected(m, ps, fresh) && !fightingMorphRoster(m, ps)?.has(fresh.uid)) {
        tryDo(() => ps.sell(fresh.uid));
      }
    }
    if (took && preview) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.rewardPreview = { id: picked.id, before: preview.before, after: preview.after,
        ...(preview.bossCarry && { bossCarry: true }) };
      if (ps._botReviewSecondReward) (budget.rewardPreviews ??= []).push({ source: offer.source, ...budget.rewardPreview });
      ps._botBudget = budget;
      const base = gd.baseIdOf(picked.id);
      const recruit = preview.positions && ps.allChess().find(piece => piece.id === (preview.promotedId || picked.id)
        && !existingElite?.has(piece.uid));
      const positions = recruit && preview.positions.map(([key, uid, dir]) =>
        [key, uid === Number.MIN_SAFE_INTEGER ? recruit.uid : uid, dir]);
      ps._botPreparedRecruit = { round: m.round, base, ...(positions && { positions }) };
    }
  }
}

// [ASSUMED] Spend on a revealed one-card core completion only when the
// exact public wave confirms a large immediate benefit on two preview seeds.
function* tryCoreFinishingPurchase(m, ps, ctx, chosen, reserve, afterUpgrade = null) {
  const gd = ps.gd || m.gd;
  const core = ctx.lockedCore || ctx.focus;
  if (!gd.bond(core)?.isCore || chosen.length !== ps.deployCap || ps.handSlot('chess') < 0) return false;
  const slots = ps.shop.slots;
  const affordable = slot => slot?.kind === 'chess' && !slot.sold && ps.priceOf(slot) <= ps.funds;
  if (slots.some(slot => affordable(slot) && ps.completesChessMerge(slot.id))) return false;
  const recruits = slots.flatMap((slot, index) => affordable(slot) && ps.priceOf(slot) <= ps.funds - reserve
    && (afterUpgrade === null || ps.priceOf(slot) > afterUpgrade)
    && !ctx.owned.bases.has(gd.baseIdOf(slot.id)) && (chessRec(m, slot.id, ps)?.bonds || []).includes(core)
    ? [{ uid: Number.MIN_SAFE_INTEGER + index, kind: 'chess', id: slot.id, items: [] }] : []);
  if (!recruits.length) return false;
  const upgrade = ownedCoreCompletion(m, ps, chosen, ctx, recruits);
  if (!upgrade) return false;

  ps._botCoreFinishPreviewRound = m.round;
  const incoming = upgrade.ins[0];
  const index = incoming.uid - Number.MIN_SAFE_INTEGER;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  const beforeUpgrade = afterUpgrade !== null;
  const minimum = beforeUpgrade ? 2 : 4;
  const review = { id: incoming.id, core, accepted: false, ...(beforeUpgrade && { beforeUpgrade: true }) };
  budget.coreFinishingPurchase = review;
  ps._botBudget = budget;
  const seat = Object.assign(Object.create(ps), {
    _botRecruitPrepProjection: true, _botRecruitExactWave: true,
  });
  const positions = [];
  const before = {};
  const after = {};
  review.before = yield* previewPurchaseLeaks(m, seat, chosen, null, before);
  if (!Number.isFinite(review.before) || review.before < minimum) return false;
  // [ASSUMED] An alternative to the clean-only review may preserve
  // a seat that would otherwise take the full penalty on both trials.
  const savesSevereLoss = (base, trial) => ps._botTierFiveNearClear
    && base >= gd.lpCapPerRound && trial <= 2 && base - trial >= 6;
  const improves = (base, trial, reference, candidate) => Number.isFinite(base)
    && (beforeUpgrade ? trial === 0 || savesSevereLoss(base, trial) : trial < gd.lpCapPerRound)
    && base - trial >= minimum && candidate.layers >= reference.layers;
  review.after = yield* previewPurchaseLeaks(m, seat, upgrade.set, positions, after);
  if (!improves(review.before, review.after, before, after)) return false;
  const secondBefore = { publicSeedSalt: 'core-finishing-purchase' };
  const secondAfter = { ...secondBefore };
  const repeatedBefore = yield* previewPurchaseLeaks(m, seat, chosen, null, secondBefore);
  const repeatedAfter = yield* previewPurchaseLeaks(m, seat, upgrade.set, null, secondAfter);
  review.repeated = { before: repeatedBefore, after: repeatedAfter };
  if (!improves(repeatedBefore, repeatedAfter, secondBefore, secondAfter)) return false;
  if (ps._botReviewConfirmedCoreRecruit) {
    const thirdBefore = { publicSeedSalt: 'core-finishing-purchase:3' };
    const thirdAfter = { ...thirdBefore };
    const projected = yield* previewPurchaseLeaks(m, seat, chosen, null, thirdBefore);
    if (!(projected >= minimum)) return false;
    const upgraded = yield* previewPurchaseLeaks(m, seat, upgrade.set, null, thirdAfter);
    review.third = { before: projected, after: upgraded };
    if (!improves(projected, upgraded, thirdBefore, thirdAfter)) return false;
  }
  if (!buyOffer(m, ps, index)) return false;
  review.accepted = true;
  const base = gd.baseIdOf(incoming.id);
  const bought = ps.allChess().find(piece => gd.baseIdOf(piece.id) === base);
  if (bought) {
    ps._botPreparedRecruit = {
      round: m.round,
      base,
      positions: positions.map(([key, uid, dir]) => [key, uid === incoming.uid ? bought.uid : uid, dir]),
    };
  }
  return true;
}

// [ASSUMED] A concrete clear can justify delaying the move to tier five
// when the full upgrade price would leave a visible core member unaffordable.
export function* reviewCoreBeforeTierFive(m, ps) {
  const price = ps.shop.upgradePrice;
  if (ps.shop.level !== 4 || price <= 0 || ps.funds < price
    || ps._botCoreFinishPreviewRound === m.round || ps.offers.length) return false;
  const ctx = context(m, ps);
  const chosen = chooseLineup(m, ps, ctx).set;
  const reserve = fundsReserve(m, ps);
  return yield* tryCoreFinishingPurchase(m, ps, ctx, chosen, reserve, ps.funds - price - reserve);
}

// [ASSUMED] An immediate damage upgrade can guide a free promotion choice.
function* previewSurvivalReward(m, ps) {
  const offer = ps.offers[0];
  let preferred = null;
  const saveFormation = ps._botKeepRewardFormation;
  const reviewSecond = ps._botReviewSecondReward;
  const reviewed = ps._botRewardPreviewRound === m.round ? ps._botRewardPreviewCount || 1 : 0;
  const eliteOffer = (!ps._botOnlyRepriseExtraReward && offer?.source === 'merge')
    || (reviewSecond && ps.bandId === 'band_bonus' && offer?.source === 'command');
  if ((ps._botCombatRewards || saveFormation) && m.wave && m.round >= 6 && eliteOffer
    && reviewed < (reviewSecond ? 2 : 1) && ps.handSlot('chess') >= 0) {
    const ctx = context(m, ps);
    const chosen = chooseLineup(m, ps, ctx).set;
    const shown = saveFormation ? scoreRewardOffer(m, ps, offer, ctx, null).choices
      : offer.slots.flatMap((slot, index) => slot?.kind === 'chess' && !slot.sold
      ? [{ index, id: slot.id, score: buyScore(m, ps, slot.id, ctx) }] : []);
    const canProject = row => (!row.kind || row.kind === 'chess') && !ps.completesChessMerge(row.id)
      && (!saveFormation || !ctx.owned.bases.has(ps.gd.baseIdOf(row.id)));
    const mixedReview = ps._botReviewMixedRepriseRewards;
    shown.sort((a, b) => b.score - a.score || a.index - b.index);
    const choices = mixedReview ? shown.filter(canProject) : shown;
    const eligible = mixedReview ? choices[0] === shown[0] && choices.length < shown.length : choices.every(canProject);
    if (chosen.length && choices.length >= 2 && eligible) {
      ps._botRewardPreviewRound = m.round;
      ps._botRewardPreviewCount = reviewed + 1;
      if (mixedReview) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        (budget.mixedRepriseReviews ??= []).push({ source: offer.source, normal: shown[0].id,
          rehearsed: choices.slice(0, 3).map(row => row.id) });
        ps._botBudget = budget;
      }
      const locked = saveFormation ? ctx.lockedCore : null;
      const core = locked ? lineupBonds(m, ps, chosen)[locked] : null;
      const leaks = function* (row, positions = null) {
        const lineup = projectedRecruitLineup(m, ps, ctx, chosen, row.id);
        if (positions && !preservesDedicatedCore(m, ps, locked, core, lineup)) return Infinity;
        return yield* previewPurchaseLeaks(m, ps, lineup, positions);
      };
      const before = yield* leaks(choices[0]);
      if (Number.isFinite(before) && before >= 2) {
        let best = before;
        for (const row of choices.slice(1, 3)) {
          const positions = saveFormation ? [] : null;
          const after = yield* leaks(row, positions);
          if (after <= before - 2 && after < best) {
            preferred = { offer, index: row.index, id: row.id, before, after, ...(positions && { positions }) };
            best = after;
          }
        }
      }
      if (preferred && saveFormation) {
        const exact = Object.assign(Object.create(ps), {
          _botRecruitPrepProjection: true, _botRecruitExactWave: true,
        });
        const reference = projectedRecruitLineup(m, ps, ctx, chosen, choices[0].id);
        const contender = projectedRecruitLineup(m, ps, ctx, chosen, preferred.id);
        const safeReward = ps._botGuardRewardLayers;
        const beforeDetail = safeReward ? {} : null;
        const afterDetail = safeReward ? {} : null;
        const exactBefore = yield* previewPurchaseLeaks(m, exact, reference, null, beforeDetail);
        const exactAfter = yield* previewPurchaseLeaks(m, exact, contender, null, afterDetail);
        const gain = exactBefore - exactAfter;
        // [ASSUMED] A smaller leak count above the full deduction cap may
        // still leave the same immediate loss. Protect the layer investment
        // when changing an irrevocable reward choice.
        const keepsProgress = !safeReward || (exactAfter <= ps.gd.lpCapPerRound
          && beforeDetail.layers - afterDetail.layers <= gain);
        const avoidsElimination = !ps._botRewardAvoidElimination || (exactBefore >= ps.lp && exactAfter < ps.lp);
        if (!Number.isFinite(exactBefore) || gain < 2 || !Number.isFinite(exactAfter) || (mixedReview && exactAfter !== 0)
          || !keepsProgress || !avoidsElimination) preferred = null;
        else if (safeReward) {
          preferred.before = exactBefore;
          preferred.after = exactAfter;
        }
        if (preferred && ps._botGuardRewardRetainedLineup) {
          // The ordinary reward can remain on the bench. Compare against
          // the current roster without assuming it must field that pick.
          const seed = { publicSeedSalt: 'retained-reward-lineup' };
          const retained = yield* previewPurchaseLeaks(m, exact, chosen, null, { ...seed });
          const alternate = Number.isFinite(retained) && retained >= ps.lp
            ? yield* previewPurchaseLeaks(m, exact, contender, null, { ...seed }) : Infinity;
          if (!Number.isFinite(retained) || retained < ps.lp || !Number.isFinite(alternate) || alternate >= ps.lp
            || retained - alternate < 2) {
            const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
            budget.retainedRewardReview = { id: preferred.id, retained: Number.isFinite(retained) ? retained : null,
              alternative: Number.isFinite(alternate) ? alternate : null };
            ps._botBudget = budget;
            preferred = null;
          }
        }
      }
    }
  }
  return preferred || (ps._botReviewRewardChain ? yield* previewRewardChainMerge(m, ps, offer) : null);
}

// [ASSUMED] A displayed free choice can complete a known pair or triple.
// Compare the elite itself, leaving the next reward to its actual draw.
function* previewRewardChainMerge(m, ps, offer) {
  if ((offer?.source !== 'merge' && !(offer?.source === 'command' && ps.bandId === 'band_bonus'))
    || ps.handSlot('chess') < 0) return null;
  const gd = ps.gd || m.gd;
  const ctx = context(m, ps);
  const { choices } = scoreRewardOffer(m, ps, offer, ctx, null);
  choices.sort((a, b) => b.score - a.score || a.index - b.index);
  const normal = choices[0];
  if (normal?.kind !== 'chess' || ps.completesChessMerge(normal.id)) return null;
  const chosen = chooseLineup(m, ps, ctx).set;
  if (!chosen.length) return null;
  const locked = ctx.lockedCore;
  const core = locked ? lineupBonds(m, ps, chosen)[locked] : null;
  const reference = projectedRecruitLineup(m, ps, ctx, chosen, normal.id);
  const exact = Object.assign(Object.create(ps), { _botRecruitPrepProjection: true, _botRecruitExactWave: true });
  for (const row of choices.slice(1, 3)) {
    if (row.kind !== 'chess' || !ps.completesChessMerge(row.id)) continue;
    const base = gd.baseIdOf(row.id);
    const copies = ps.allChess().filter(piece => piece.id === base);
    const positions = copies.map(piece => ps.find(piece.uid));
    const boardCopies = positions.filter(position => position?.area === 'board');
    if (copies.length !== gd.mergeCount(row.id) - 1 || boardCopies.length > 1
      || (!ps._botReviewBenchRewardMerge && boardCopies.length === 0)
      || copies.some(piece => piece.items?.length) || positions.some(position => !['board', 'hand'].includes(position?.area))) continue;
    const [deployed] = boardCopies;
    if (deployed && !chosen.includes(deployed.piece)) continue;
    const id = gd.goldenIdOf(row.id);
    const promoted = deployed && { ...deployed.piece, uid: Number.MIN_SAFE_INTEGER, id };
    const lineup = deployed ? chosen.map(piece => piece === deployed.piece ? promoted : piece)
      : projectedRecruitLineup(m, ps, ctx, chosen, id);
    const projection = previewPlayer(exact);
    for (const position of positions) if (position.area === 'hand') projection.hand[position.idx] = null;
    if (deployed) projection.board.set(deployed.key, promoted);
    projection.bonds = computeBonds(gd, projection);
    if (!preservesDedicatedCore(m, projection, locked, core, lineup)) continue;
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    const review = { id: row.id, source: offer.source, accepted: false };
    (budget.rewardChainReviews ??= []).push(review);
    ps._botBudget = budget;
    let before = Infinity;
    let after = Infinity;
    for (const sample of [1, 2]) {
      const publicSeedSalt = 'reward-chain:' + sample;
      const normalDetail = { publicSeedSalt };
      const mergeDetail = { publicSeedSalt };
      const formation = ps._botReviewBenchRewardMerge && sample === 2 ? [] : null;
      before = yield* previewPurchaseLeaks(m, exact, reference, null, normalDetail);
      if (!Number.isFinite(before) || before < 2) break;
      const retained = yield* previewPurchaseLeaks(m, exact, chosen, null, { publicSeedSalt });
      if (!Number.isFinite(retained) || retained < 2) break;
      after = yield* previewPurchaseLeaks(m, projection, lineup, formation, mergeDetail);
      if (after !== 0 || mergeDetail.layers < normalDetail.layers) break;
      if (sample === 2) {
        review.accepted = true;
        return { offer, index: row.index, id: row.id, before, after, ...(formation && { promotedId: id, positions: formation }) };
      }
    }
  }
  return null;
}

// [ASSUMED] One close free-reward choice can cover a future armored
// patrol leader, provided both choices still clear the displayed wave.
function* previewPatrolBossReward(m, ps) {
  const boss = ps._botPatrolRewardBoss;
  const offer = ps.offers[0];
  if (!boss || offer?.source !== 'merge' || ps._botPatrolRewardRound === m.round || ps.handSlot('chess') < 0) return null;
  const gd = ps.gd || m.gd;
  const ctx = context(m, ps);
  const { choices } = scoreRewardOffer(m, ps, offer, ctx, null);
  if (choices.length < 2 || choices.some(row => row.kind !== 'chess' || ps.completesChessMerge(row.id)
    || ctx.owned.bases.has(gd.baseIdOf(row.id)))) return null;
  choices.sort((a, b) => b.score - a.score || a.index - b.index);
  const [reference] = choices;
  const chosen = chooseLineup(m, ps, ctx).set;
  const current = lineupBonds(m, ps, chosen);
  const enemy = gd.enemy(boss.enemyKey);
  const uptime = ps._botBossForecast ??= campaignBossUptime(m, ps, gd, boss);
  const bossDamage = row => {
    const rec = chessRec(m, row.id, ps);
    return rec ? uptime(rec) * dpsVs(rec, enemy.stats.def, enemy.stats.res) / crowdOf(rec) : 0;
  };
  const baseline = bossDamage(reference);
  const candidate = choices.slice(1).filter(row => chessRec(m, row.id, ps)?.dmgType === 'arts'
    && reference.score - row.score <= 8 && bossDamage(row) >= Math.max(150, baseline * 1.5))
    .sort((a, b) => bossDamage(b) - bossDamage(a) || a.index - b.index)[0];
  if (!candidate) return null;
  const first = projectedRecruitLineup(m, ps, ctx, chosen, reference.id);
  const second = projectedRecruitLineup(m, ps, ctx, chosen, candidate.id);
  const next = lineupBonds(m, ps, second);
  if (Object.entries(current).some(([id, bond]) => bond.active && gd.bond(id)?.isCore && (next[id]?.tier ?? 0) < bond.tier)) return null;
  ps._botPatrolRewardRound = m.round;
  const seat = Object.assign(Object.create(ps), { _botRecruitPrepProjection: true, _botRecruitExactWave: true });
  const beforeDetail = {};
  const afterDetail = {};
  const before = yield* previewPurchaseLeaks(m, seat, first, null, beforeDetail);
  if (before !== 0) return null;
  const positions = [];
  const after = yield* previewPurchaseLeaks(m, seat, second, positions, afterDetail);
  if (after !== 0 || afterDetail.clearSeconds > beforeDetail.clearSeconds + 3 || afterDetail.layers < beforeDetail.layers) return null;
  return { offer, index: candidate.index, id: candidate.id, before, after, positions, bossCarry: true };
}

export function* takeSurvivalOffersSteps(m, ps) {
  if (ps._botBankedCoin?.round < m.round) {
    const item = ps.find(ps._botBankedCoin.uid)?.piece;
    if (!item || useTailFundsItem(m, ps, item)) ps._botBankedCoin = null;
  }
  if (ps._botReviewSecondReward) {
    // The second reward can depend on the first. Claim the shown reward
    // before evaluating a new one against the updated roster.
    for (let picks = 0; picks < 4 && ps.alive && !ps.ready && ps.offers.length; picks++) {
      const preferred = yield* previewSurvivalReward(m, ps);
      if (ps.alive && !ps.ready) takeOffers(m, ps, null, preferred, 1);
    }
    return;
  }
  let preferred = yield* previewSurvivalReward(m, ps);
  if (!preferred && ps._botPatrolRewardBoss) preferred = yield* previewPatrolBossReward(m, ps);
  if (ps.alive && !ps.ready) takeOffers(m, ps, null, preferred);
}

/**
 * Prep routine up to the final arrangement, whose default plan is already on the board. Returns the layout
 * rehearsal still to run (Match steps it in wall-clock-bounded slices, then calls botPrepEnd) or null.
 */
export function botPrepBegin(m, ps) {
  return runSteps(botPrepBeginSteps(m, ps));
}

/**
 * §37.69: the 杰西卡 seat's 寻呼模块 carrier — the owned 谢拉格 member whose offer (three distinct chess sharing a bond with
 * it as equipped, pieceBonds: copy-weighted, tier ≤ the shop level) most likely shows an unowned member: 1 − (1 − q)³,
 * q = the unowned members' copies over the copies of every chess sharing a bond with it. Null without a member (the item
 * waits).
 */
function pagerCarrier(m, ps, h) {
  const gd = ps.gd || m.gd;
  let best = null;
  let bestP = -1;
  for (const p of ps.allChess()) {
    const bonds = pieceBonds(gd, p, m.rules);
    if (!bonds.includes(h.bond)) continue;
    let all = 0;
    let miss = 0;
    for (const [id, e] of planningPool(m, ps).entries) {
      if (!(e.left > 0) || e.tier > ps.shop.level) continue;
      const cb = gd.chess(id)?.bonds || [];
      if (!cb.some((b) => bonds.includes(b))) continue;
      all += e.left;
      if (cb.includes(h.bond) && !h.owned.bases.has(id)) miss += e.left;
    }
    const P = all > 0 ? 1 - (1 - miss / all) ** 3 : 0;
    if (P > bestP + 1e-9) { bestP = P; best = p; }
  }
  return best;
}

/** §37.69: at the prep start the 杰西卡 seat equips a held 寻呼模块 at once and takes its offer. */
function pagerUse(m, ps) {
  const gd = ps.gd || m.gd;
  for (let guard = 0; guard < 4; guard++) {
    const h = pagerPlan(m, ps);
    if (!h) return;
    const item = ps.itemCards().find((q) => q && q.kind === 'item' && effectKey(gd.item(q.id)) === PAGER_ITEM);
    const carrier = item && pagerCarrier(m, ps, h);
    if (!carrier || !tryDo(() => ps.equip(item.uid, carrier.uid))) return;
    takeOffers(m, ps);
  }
}

function knownEquippedCopyCandidate(m, ps) {
  const gd = ps.gd || m.gd;
  const gear = ps.itemCards().flatMap(item => {
    const record = gd.item(item.id);
    return record?.kind?.startsWith('passive') && canUseItem(m, ps, item) ? [record] : [];
  });
  return ps.allChess().some(piece => gd.isGolden(piece.id) && gd.tierOf(piece.id) >= 2
    && (piece.items?.length === 1 || (!piece.items?.length && gear.some(item => slotFree(m, ps, piece, item)))));
}

/**
 * botPrepBegin as a step generator (the same actions in the same order, hence the same rng draws and decisions): it
 * yields between whole prep actions — never while the board holds a transient layout — so Match.scheduleBotPrep runs
 * it in wall-clock-bounded slices like the rehearsal (50–120 ms of planning in one callback late in a 4-bot match
 * otherwise). `delegate` (the async driver): offer the final rehearsal to the current host's browser; `pooled` (the
 * same driver): offer it to the server's own simulation pool instead of simulating it in this thread.
 * Returns the rehearsal job (or null).
 */
export function* botPrepBeginSteps(m, ps, options = {}, prep = LEGACY_PREP, planFor = null) {
  if (ps._botCommandPlan) pickVisibleCommands(m, ps);
  else ps.autoPickCommands();
  if (ps._botReviewOpeningLimited && ps.deployCount >= 2 && m.lastResults.get(ps.playerId)?.perfect === true) {
    const skill = commandSkill(ps);
    const limited = skill?.availType === 'ALL_LIMIT' && skill.buffs.some(buff =>
      buff.key === 'skill_upgrade_char' || buff.key === 'skill_copy_char_with_equip');
    const view = limited ? commandView(ps) : null;
    const gd = ps.gd || m.gd;
    const plainTargets = !ps._botWaitPlainCopyOnly || (view?.targets.length > 0 && view.targets.every(({ uid }) => {
      const piece = ps.find(uid)?.piece;
      return piece && gd.tierOf(piece.id) === 1 && !gd.isGolden(piece.id)
        && !piece.items?.length && !ps.completesChessMerge(piece.id);
    }));
    const noEliteOpportunity = !ps._botWaitForEliteCopy || (!knownEquippedCopyCandidate(m, ps)
      && (view?.targets || []).every(({ uid }) => {
        const piece = ps.find(uid)?.piece;
        return piece && (gd.isGolden(piece.id) || !ps.completesChessMerge(piece.id));
      }));
    if (view?.usable && plainTargets && noEliteOpportunity) {
      // [ASSUMED] The used formation can already fight this disclosed
      // opening wave. Keep the one-use command only through this prep.
      const seat = Object.assign(Object.create(ps), {
        _botRecruitPrepProjection: true, _botRecruitExactWave: true,
      });
      let canWait = true;
      for (const publicSeedSalt of ['opening-limited:1', 'opening-limited:2']) {
        const detail = { publicSeedSalt };
        const leaks = yield* publicBoardLeaks(m, seat, ps.board, null, true, detail);
        if (leaks !== 0 || !(detail.clearSeconds <= detail.timeLimit - 12)) {
          canWait = false;
          break;
        }
      }
      const audit = ps._botCommandAudit?.round === m.round ? ps._botCommandAudit : { round: m.round, picks: [], uses: [] };
      audit.openingLimitedReview = { saved: canWait };
      ps._botCommandAudit = audit;
      if (canWait) ps._botHoldOpeningLimitedRound = m.round;
    }
  }
  if (ps._botReviewOpeningEquippedCopy && ps._botHoldOpeningLimitedRound !== m.round
    && commandView(ps)?.usable && ps.handSlot('chess') >= 0) {
    if (knownEquippedCopyCandidate(m, ps)) {
      const audit = ps._botCommandAudit?.round === m.round ? ps._botCommandAudit : { round: m.round, picks: [], uses: [] };
      audit.openingEquippedCopy = { considered: true };
      ps._botCommandAudit = audit;
      // [ASSUMED] A known equipped elite can be a better copy target
      // once the shop, loadout and lineup can be evaluated together.
      ps._botTimeLimitedCommands = {
        copy: true, dualCopy: true, previewPair: true, copyFromRound: m.round,
        openingEquippedCopy: true, priorTiming: ps._botTimeLimitedCommands,
      };
    }
  }
  if (ps._botPreviewPromotionReserve && m.wave && m.round >= 2 && m.round <= 4
    && m.lastResults.get(ps.playerId)?.perfect === true) {
    const skill = commandSkill(ps);
    if (skill?.availType === 'ALL_LIMIT' && skill.buffs.some(buff => buff.key === 'skill_upgrade_char')) {
      const view = commandView(ps);
      if (view?.usable && view.targets.length && view.targets.every(t => ps.gd.tierOf(ps.find(t.uid)?.piece?.id) < 3)) {
        const lineup = chooseLineup(m, ps, context(m, ps)).set;
        const leaks = lineup.length ? yield* previewPurchaseLeaks(m, ps, lineup) : Infinity;
        ps._botPromotionForecast = { round: m.round, clean: leaks === 0 };
      }
    }
  }
  botUseCommand(m, ps, false);
  if (ps._botFundedTreasure) useFundedTreasure(m, ps);
  if (ps._botSiracusaEarlyRebate) refreshForEarlyRebate(m, ps);
  selfPlan(m, ps, planFor);
  pagerUse(m, ps);
  return yield* prep.prepBegin(m, ps, options);
}

// [ASSUMED] Select the best of the offered commands using its published effects and
// the current board. Direct coins, relevant recruits and promotions have the clearest payoff.
function pickVisibleCommands(m, ps) {
  const gd = ps.gd || m.gd;
  const early = m.round <= 5;
  const beforeBoss = m.round < gd.bossRound;
  const route = ps._botNaturalBonds?.primary?.id ?? bandMain(m, ps);
  const owned = ownedBonds(m, ps);
  const effects = new Map(skillRows(ps).map(row => [row.effectId, row]));
  const unavailable = ps._botFunctionalCommands ? publicBondUnavailable(m, ps)
    : id => botBondUnavailable(m, id, ps);
  for (let guard = 0; guard < 16; guard++) {
    const draft = commandDraftView(ps);
    if (!draft?.cards.length) break;
    const value = option => {
      const skill = effects.get(option.effectId);
      if (!skill) return -Infinity;
      const targets = commandTargets(ps, skill);
      const legal = targets.length > 0;
      const cost = Number(option.cost) || 0;
      let score = legal ? 0 : -6;
      if (ps._botActionableRandomCommands && cost > ps.funds) score -= 16;
      for (const buff of skill.buffs || []) {
        if (ps._botFollowDraftLegal
          && (buff.key === 'skill_gain_bond_char' || buff.key === 'skill_remove_gain_bond_char')) {
          const bond = paramsOf(buff).bond;
          if (bond && !Number.isFinite(publicBotRecruitMinimumTier(m, ps, bond))) return -50;
        }
        const bond = buff.bbStr?.bond;
        if (bond && unavailable(bond)) continue;
        if (/gain_gold/.test(buff.key)) score += 14;
        else if (buff.key === 'skill_upgrade_char') score += early ? 15 : 12;
        else if (buff.key === 'skill_copy_char_with_equip') score += early ? 10 : 14;
        else if (ps._botFunctionalCommands && buff.key === 'skill_transform_char_up_tier') score += 13;
        else if (ps._botFunctionalCommands && buff.key === 'skill_trigger_garr_event') {
          const target = ps._botActionableRandomCommands
            ? visibleGainTarget(m, ps, { targets }, paramsOf(buff).event, false) : legal;
          score += target ? 11 : 0;
        }
        else if (/^skill_(?:gain_bond_char|refresh_shop_bond_char)$/.test(buff.key)) {
          score += beforeBoss && bond === route ? 14 : bond && (owned.counts.get(bond) || 0) > 0 ? 6 : 1;
        } else if (/shop_(?:high_tier|board_char)/.test(buff.key) || buff.key === 'skill_gain_all_shop_char') score += beforeBoss ? 8 : 0;
        else if (/garr_event|layer_limit/.test(buff.key)) score += beforeBoss ? (m.round <= 10 ? 6 : 3) : 0;
        else if (buff.key === 'skill_mark_char_inst_tag' || buff.key === 'skill_mark_shop_equip_tag') score += early ? 4 : 9;
        else if (/drop_hp_to_low|sell_char_bond_layer/.test(buff.key)) score -= 12;
      }
      return score - cost * (early ? 2.5 : 1.5);
    };
    const ranked = draft.cards.map((card, index) => ({ card, index, score: value(card) }))
      .sort((a, b) => b.score - a.score || a.index - b.index);
    const best = ranked[0];
    if (!tryDo(() => ps.pickCommand(draft.id, best.index))) break;
    const audit = ps._botCommandAudit?.round === m.round ? ps._botCommandAudit : { round: m.round, picks: [], uses: [] };
    audit.picks.push(best.card.effectId);
    ps._botCommandAudit = audit;
  }
}

/** Prep routine, end: the rehearsed layout (when it beat the default plan), temp, a free hand slot, Ready. */
export function botPrepEnd(m, ps, job = null) {
  runSteps(botPrepEndSteps(m, ps, job));
}

/** botPrepEnd as a step generator (see botPrepBeginSteps). */
export function* botPrepEndSteps(m, ps, job = null) {
  return yield* LEGACY_PREP.prepEnd(m, ps, job);
}

/**
 * Free one hand slot: on a bot's own seat a kept bounty Art goes first (“神秘顾客” pays its fund and passes to a
 * teammate when destroyed, 教鞭 gives nothing — its chance of a perfect-battle payout is worth less than a slot for a
 * merge), else the weakest bench single is sold. A human's seat under AI 托管 never loses an item this way.
 */
export function freeHandSlot(m, ps) {
  if (!ps.equipHand && ps.isBot && !ps.autoplay) {
    const art = ps.hand.find((p) => p && p.kind === 'item' && isBountyArt(m.gd, p.id));
    if (art && tryDo(() => ps.destroy(art.uid))) return true;
  }
  const gd = ps.gd || m.gd;
  const prepLayers = ps._botKeepClosingPrepLayers && ps.tempEmpty && ps.hand.some(piece =>
    piece?.kind === 'chess' && gd.chess(piece.id)?.garrisonIds?.some(id => {
      const trait = gd.garrison(id);
      return trait?.eventType === 'SERVER_PREP_FIN' && trait.bbStr?.conditionkey !== 'character_target_inboard';
    }));
  return sellWeakestHand(m, ps, prepLayers ? { handOnly: true, prepLayers: true } : undefined);
}

/** The whole prep routine in one go (the rehearsal, if any, runs synchronously). */
export function botPrep(m, ps) {
  const job = botPrepBegin(m, ps);
  if (job) job.run();
  botPrepEnd(m, ps, job);
}

/**
 * Freeze the shop (free) when it shows a copy that would complete a held pair and the bot cannot afford it: the unsold
 * slots are kept at the next round start (PlayerState.startRound rollShop keepFrozen), the rest rerolled.
 */
export function maybeFreeze(m, ps, policy = null) {
  if (!ps.shop.frozen) {
    // §37.71: an explicit plan target (planBuyTarget) the seat cannot pay is kept like a merge copy
    if (ps.shop.slots.some((s) => s && !s.sold && s.kind === 'chess' && ps.priceOf(s) > ps.funds
      && (ps.completesChessMerge(s.id) || planBuyTarget(m, ps, s.id))
      && (!policy || policy.core(m, ps, s.id) || buyScoreOf(m, ps, s.id, policy) >= 60))) tryDo(() => ps.freeze());
    // §37.69: a missing 谢拉格 member the 杰西卡 seat could not pay stays for the next round
    else if (!policy && pagerShowsMissing(m, ps)) tryDo(() => ps.freeze());
    else if (!policy && ps._botFreezeSpentShopCore && ps.funds === 0 && ps.shop.freeRefreshes === 0
      && ps.shop.slots.some(slot => slot?.sold)) freezeCoreBreakpoint(m, ps, null);
  }
  if (ps._botFrozenTailFunds && ps.shop.frozen && ps.funds >= 1 && ps.funds <= 2 && !keepsFunds(ps)
    && !(ps._botBudget?.round === m.round && ps._botBudget.tailFunds)) buyTailFundsItem(m, ps);
}

/** §35.14: the plan's explicit buy targets bought this prep (planProtected) and the prep's first refresh count. */
function advisorPrepState(m, ps) {
  if (ps._advisorBought?.round !== m.round) ps._advisorBought = { round: m.round, uids: new Set(), refreshStart: ps.stats.refreshes };
  return ps._advisorBought;
}

function buyOffer(m, ps, index) {
  const slot = ps.shop.slots[index];
  const protect = slot?.kind === 'chess' && planBuyTarget(m, ps, slot.id);
  const before = protect ? new Set(ps.allChess().map(p => p.uid)) : null;
  if (!tryDo(() => ps.buy(index))) return false;
  if (protect) for (const p of ps.allChess()) {
    if (!before.has(p.uid) && ps.gd.baseIdOf(p.id) === ps.gd.baseIdOf(slot.id)) advisorPrepState(m, ps).uids.add(p.uid);
  }
  // [ASSUMED] Equip between purchases so several items cannot all claim the same free carrier slot.
  if (slot?.kind === 'item' && planItemWanted(m, ps, slot.id)) equipItems(m, ps);
  return true;
}

/** §35.14 [ASSUMED]: room for an item only the plan asks for (items.buy): an immediate carrier or 2 free hand slots. */
function planItemRoom(m, ps, slot) {
  const free = countFree(ps.equipHand ? ps.temp.slice(0, GEO.TEMP_SIZE) : ps.hand);
  if (!free) return false;
  const immediate = (ps.gd || m.gd).item(slot.id)?.itemType === 'EQUIP' && !!itemTarget(m, ps, slot);
  return immediate || free >= 2;
}

function canFreezeSearch(m, ps, eligible) {
  const plan = planOf(m, ps), gd = ps.gd || m.gd;
  if (!plan.economy?.freezeSearch || countFree(ps.hand) <= 1) return false;
  const state = advisorPrepState(m, ps), price = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
  if (ps.stats.refreshes - state.refreshStart >= (plan.economy.maxRefreshes ?? MAX_REFRESHES) || ps.funds < price) return false;
  return eligible.some(id => planBuyTarget(m, ps, id)
    && !ps.shop.slots.some(s => s && !s.sold && s.kind === 'chess' && gd.baseIdOf(s.id) === gd.baseIdOf(id))
    && ps.priceOf({ kind: 'chess', id, basePrice: gd.chessPrice(id) }) > ps.funds - price);
}

/**
 * §37.71 [ASSUMED]: a plan's level floor (economy.level), capped at BOT_MAX_LEVEL: §37.38 measured the bots' level 6 as a
 * loss (solo +6.94 ± 2.25 pool completion for the cap) and cycle-5 plans asked for level 6 in 80 of 85 R11–R14 preps.
 * Null without a floor.
 */
function planLevel(m, ps) {
  const level = planOf(m, ps).economy?.level;
  return level == null ? null : Math.min(level, BOT_MAX_LEVEL);
}

/** Whether level `lv` of the 调度中心 opens one of the player's slotted 自选 pieces with copies left (player/diy.js). */
export function diyOpensAt(ps, lv) {
  if (ps._botDiyDraft || ps._botPublicReinforcements) {
    const pool = planningPool(ps.m, ps);
    const opensAt = id => ps._botPublicReinforcements ? diySlot(id, ps.m.gd.raw)?.shopLevel : ps.gd.tierOf(id);
    return (ps.diyBring || []).some(id => opensAt(id) === lv && pool.left(id) > 0);
  }
  const st = ps.diyStock;
  if (!st || !st.entries || !st.entries.size) return false;
  for (const e of st.entries.values()) if (e.shopLevel === lv && e.left > 0) return true;
  return false;
}

/** The 调度中心 level-ups of a bot's prep (exported for tests). */
export function levelUp(m, ps, { spare = false, policy = null } = {}) {
  const gd = ps?.gd || m.gd;
  if (policy) {
    if (!policy.canLevel(m, ps) || ps.offers.length) return;
    if (ps.shop.slots.some(s => s && !s.sold && s.kind === 'chess' && ps.priceOf(s) <= ps.funds
      && ps.completesChessMerge(s.id) && policy.core(m, ps, s.id))) return;
    return tryDo(() => ps.levelUp());
  }
  for (let guard = 0; guard < 6; guard++) {
    if (ps.shop.level >= gd.maxShopLevel) return;
    const price = Math.max(0, ps.shop.upgradePrice);
    if (ps.funds < price) return;
    if (ps._botSurvivalStayFour && !spare && price > 0 && stayAtFourForCombat(m, ps, gd)) return;
    const advisorEconomy = planOf(m, ps).economy;
    if (advisorEconomy?.holdLevel && ps.shop.level >= advisorEconomy.level) return;
    const floor = planLevel(m, ps);
    if (floor != null && ps.shop.level < floor) {
      if (ps.funds - price < fundsReserve(m, ps) || !tryDo(() => ps.levelUp())) return;
      continue;
    }
    const r = m.round;
    // §37.38: never past BOT_MAX_LEVEL — except toward a human's own 自选 slots of the next level (AI 托管)
    if (ps.shop.level >= BOT_MAX_LEVEL && !diyOpensAt(ps, ps.shop.level + 1)) return;
    const target = LEVEL_TARGET[Math.min(LEVEL_TARGET.length - 1, r)];
    const nextTarget = LEVEL_TARGET[Math.min(LEVEL_TARGET.length - 1, r + 1)];
    // early levels only once the board is full (units first); later a 6-unit core is enough
    const owned = ps.allChess().length;
    const boardReady = owned >= (r <= 4 ? ps.deployCap : Math.min(ps.deployCap, 6));
    const safeEarlyLevel = ps._botEarlyLevelRecruitBudget && !boardReady && owned === ps.deployCap - 1
      && ps.shop.level < target && m.lastResults.get(ps.playerId)?.perfect === true
      && ps.funds >= price + fundsReserve(m, ps) + 2 + (ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice);
    let want = price === 0;
    if (!want && ps.shop.level < target && (boardReady || safeEarlyLevel || r >= 6)) want = true;
    // a human's 自选 slots of the next level (AI 托管): that step one round earlier (DIY_PIECE_BONUS)
    if (!want && boardReady && ps.shop.level < nextTarget && diyOpensAt(ps, ps.shop.level + 1)) want = true;
    if (!want && ps.shop.level < nextTarget && price <= 2 && boardReady) want = true;
    if (!want && spare && ps.funds >= price + 1 + fundsReserve(m, ps) && ps.shop.level < nextTarget + 1 && boardReady) want = true;
    if (!want && ps.funds >= price + 14) want = true;
    if (!want) return;
    const fundedTierFive = ps._botRequireAffordableTierFive;
    if (fundedTierFive && ps.shop.level === 4 && price >= 6 && lastPerfect(m, ps)
      && (fundedTierFive !== 'after-contact' || ps._botCoveredContactRound === m.round - 1)) {
      const remainder = ps.funds - price - fundsReserve(m, ps);
      const affordable = [...planningPool(m, ps).entries].some(([id, stock]) => stock.tier === 5 && stock.left > 0
        && ps.priceOf({ kind: 'chess', id, basePrice: gd.chessPrice(id) }) <= remainder);
      if (!affordable) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.deferredUnfundedTierFive = { price, remainder };
        ps._botBudget = budget;
        return;
      }
    }
    if (ps._botLevel4MergeFirst && price > 0 && r === 7 && ps.shop.level === 3
      && buyBeforeLateLevel(m, ps, price, { mergeOnly: true })) return;
    if (ps._botLateLevelTrade && price > 0 && r >= (ps._botMidgameLevelTrade ? 7 : 9) && r < gd.bossRound && ps.shop.level === 4
      && buyBeforeLateLevel(m, ps, price)) return;
    if (!tryDo(() => ps.levelUp())) return;
    if (safeEarlyLevel) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.earlyStaffedLevel = ps.shop.level;
      ps._botBudget = budget;
    }
  }
}

// [ASSUMED] Use the ordinary shopping pass to stabilize a leaking four-tier
// board before moving to tier five. A spare level remains available afterward.
function stayAtFourForCombat(m, ps, gd) {
  if (!m.wave || m.round < 7 || m.round > 9 || ps.shop.level !== 4 || m.round >= gd.bossRound) return false;
  const last = m.lastResults?.get(ps.playerId);
  const leaks = last?.leaked?.filter(l => l && l.counted !== false).length || 0;
  if (leaks < 2 && (ps._botCombatFirst || ps.lp > gd.lpCapPerRound)) {
    if (!ps._botSurvivalPairWindow || m.round > 8 || ps.shop.upgradePrice < 3) return false;
    // [ASSUMED] A staffed board can shop first when it has two different
    // deployed pairs still likely to merge at the current tier.
    const deployed = new Set([...ps.board.values()].filter(piece => piece?.kind === 'chess').map(piece => gd.baseIdOf(piece.id)));
    const copies = copyCounts(m, ps);
    const pool = planningPool(m, ps);
    let pairs = 0;
    for (const id of deployed) {
      const row = pool.entries.get(id);
      if (row?.tier <= ps.shop.level && row.left >= 2 && (copies.get(id) || 0) + 1 >= mergeNeed(m, id)) pairs++;
      if (pairs >= 2) return true;
    }
    return false;
  }
  const shop = bestVisiblePurchase(m, ps, { equipment: true, compareBoth: true });
  if (shop && shop.action !== 'pair' && shop.score >= 8) return true;
  // [ASSUMED] Once the current core is active and there is money for a
  // recruit after levelling, an unseen pair completion can wait.
  const coreReady = ps._botEstablishedCoreLevel && Object.entries(ps.bonds)
    .some(([id, bond]) => bond.active && gd.bond(id)?.isCore);
  if (coreReady && ps.deployCount >= Math.min(6, ps.deployCap) && ps.funds - ps.shop.upgradePrice >= 3) return false;
  const pool = planningPool(m, ps);
  for (const [id, copies] of copyCounts(m, ps)) {
    const row = pool.entries.get(id);
    if (row?.tier <= 4 && row.left > 0 && copies + 1 >= mergeNeed(m, id)) return true;
  }
  return false;
}

/**
 * Funds a band that keeps its leftover (gd.leftoverKeptBands: 坎诺特 利滚利 "每回合剩余的资金可以继承，剩余至少5资金时，
 * 每回合额外获得1资金") holds back from discretionary spending — refreshes, full-board purchases that complete nothing,
 * items, spare level-ups: the interest capital (coin_carry_over bb.capital, 5). 0 for every other band (their
 * leftover is lost at the prep end, so spending it all is free value).
 */
function fundsReserve(m, ps) {
  if (!keepsFunds(ps)) return 0;
  const band = commandSkill(ps) || m.gd.band(ps.bandId);
  const buff = band && Array.isArray(band.buffs) ? band.buffs.find((b) => b && b.key === 'coin_carry_over') : null;
  const policy = planOf(m, ps).economy;
  if (policy?.reserve != null) return policy.reserve;
  if (policy?.saveForInterest === false) return 0;
  const cap = Number(buff && buff.bb && buff.bb.capital);
  return Number.isFinite(cap) && cap > 0 ? cap : 5;
}

function weakSiracusaRebateShop(m, ps, gd) {
  const held = new Set(ps.allChess().map(chess => gd.baseIdOf(chess.id)));
  const shown = ps.shop.slots.filter(slot => slot?.kind === 'chess' && !slot.sold && ps.priceOf(slot) <= ps.funds)
    .map(slot => gd.chess(slot.id)).filter(Boolean);
  if (shown.some(rec => rec.bonds?.includes('siracusaShip') || held.has(gd.baseIdOf(rec.chessId)))) return false;
  const value = openingRecruitmentValue(m, ps);
  const visibleRoster = [...planningPool(m, ps).entries].flatMap(([id, entry]) => {
    if (!(entry.left > 0) || entry.tier > ps.shop.level
      || ps.priceOf({ kind: 'chess', id, basePrice: gd.chessPrice(id) }) > ps.funds) return [];
    const rec = gd.chess(id);
    return rec ? [value(rec)] : [];
  }).sort((a, b) => a - b);
  if (visibleRoster.length < 4) return false;
  const percentile = ps._botSiracusaMedianRebate ? 0.5 : 0.25;
  const threshold = visibleRoster[Math.floor((visibleRoster.length - 1) * percentile)];
  return shown.every(rec => value(rec) <= threshold);
}

function refreshForEarlyRebate(m, ps) {
  const gd = ps.gd || m.gd;
  if (ps.shop.frozen || ps.funds < gd.refreshPrice || ps.shop.freeRefreshes > 0 || ps.round.refreshes > 0) return;
  const rebate = commandSkill(ps)?.buffs.find(buff => buff.key === 'n_round_refresh_cnt_gain_coin');
  const grant = rebate && paramsOf(rebate);
  if (!grant || m.round % grant.round !== 0 || grant.refresh_count < 1 || grant.coin < gd.refreshPrice) return;
  if (ps._botSiracusaPublicRebate) {
    if (!weakSiracusaRebateShop(m, ps, gd)) return;
  } else {
    const recruit = bestVisiblePurchase(m, ps);
    if (recruit && (recruit.action === 'pair' || recruit.score >= 5)) return;
  }
  // [ASSUMED] The first rebated refresh only replaces a weak, unfrozen shop.
  if (tryDo(() => ps.refresh())) {
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    budget.firstRefreshRebate = true;
    ps._botBudget = budget;
  }
}

function useFundedTreasure(m, ps) {
  const mark = commandSkill(ps)?.buffs.find(buff => buff.key === 'skill_add_pos_effect_enemy');
  if (!mark || ps.commandMarks?.some(chest => chest.enemyId === paramsOf(mark).enemy_id)) return;
  const view = commandView(ps);
  if (!view?.usable || view.currentCost !== 1 || ps.funds < 2) return;
  const offer = bestVisiblePurchase(m, ps);
  const required = plannedLevelFunds(m, ps) + (offer && offer.score >= 5 ? offer.price : 0);
  // [ASSUMED] Start one persistent income source when the current funds
  // still cover the planned level and useful displayed recruit.
  if (ps.funds - view.currentCost >= required) botUseCommand(m, ps, true, { requireSafeTreasure: true });
}

function spendTailOnTreasure(m, ps) {
  if (ps.funds !== 1 || ps.shop.freeRefreshes > 0) return false;
  const view = commandView(ps);
  if (!view?.usable || view.currentCost !== 1 || view.targetType !== 'MAP_TILE') return false;
  const card = bestVisiblePurchase(m, ps, { equipment: true, compareBoth: true });
  if (card && card.score >= 5) return false;
  return botUseCommand(m, ps, true, { requireSafeTreasure: true });
}

/**
 * §35.63: funds left after the buy loop (it keeps 2 for a purchase after each refresh) expire at the prep end
 * (PlayerState.endPrep): spend them on refreshes that may show a copy completing a held pair, which maybeFreeze then
 * keeps for the next round. Never refreshes away such a copy or a frozen shop; banking bands keep their funds. [ASSUMED]
 * At most 4 refreshes. Measured: funds lost per prep 0.78 → 0.25 (终极 solo, seeds 1–100, with the other §35.63 rules).
 */
export function spendDown(m, ps) {
  if (keepsFunds(ps)) return;
  const gd = ps.gd || m.gd;
  let refreshed = false;
  for (let guard = 0; guard < 4; guard++) {
    // §37.69: the 杰西卡 seat buys a missing member these refreshes show; one it cannot pay stays (maybeFreeze)
    for (let i = 0; i < 6 && pagerBuy(m, ps); i++);
    // §37.71: so does a seat its plan's explicit targets
    for (let i = 0; i < 6 && planTargetBuy(m, ps); i++);
    if (pagerShowsMissing(m, ps)) return;
    if (ps._botTreasureTail && spendTailOnTreasure(m, ps)) return;
    if (ps._botTailRecruit && refreshed && !ps.shop.frozen && ps.funds > 0 && ps.funds <= 2
      && ps.shop.slots.some(slot => slot?.kind === 'chess' && !slot.sold && ps.priceOf(slot) <= ps.funds)) {
      const recruit = bestVisiblePurchase(m, ps, { skipPairs: true });
      const cost = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
      const refresh = cost <= ps.funds ? 2 + Math.min(8, 1.5 * refreshLayers(m, ps)) : 0;
      if (recruit && recruit.score >= Math.max(5, refresh) && buyOffer(m, ps, recruit.index)) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.tailRecruit = { id: recruit.id, action: recruit.action, price: recruit.price };
        ps._botBudget = budget;
        takeOffers(m, ps);
        continue;
      }
    }
    if (ps._botTailRefreshPromotion && refreshed && !ps.shop.frozen && ps.funds <= 2
      && ps.shop.slots.some(slot => slot?.kind === 'chess' && !slot.sold && ps.priceOf(slot) <= ps.funds
        && ps.completesChessMerge(slot.id))) {
      const merge = bestVisiblePurchase(m, ps, { mergeOnly: true });
      if (merge && buyOffer(m, ps, merge.index)) {
        takeOffers(m, ps);
        continue;
      }
    }
    // §37.71: nor is an explicit plan target refreshed away
    if (ps.shop.frozen || ps.shop.slots.some((s) => s && !s.sold && s.kind === 'chess'
      && (ps.completesChessMerge(s.id) || planBuyTarget(m, ps, s.id)))) return;
    const cost = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
    const freezeLimit = ps._botFreezeBreakpointLastCoin ? cost : 2;
    if (ps._botFreezeCoreBreakpoint && cost > 0 && ps.funds >= cost && ps.funds <= freezeLimit
      && freezeCoreBreakpoint(m, ps, cost)) return;
    if (ps._botTailShopChoice && cost > 0 && ps.funds >= cost && ps.funds <= 2 && ps.funds - cost < 2) {
      const visible = bestVisiblePurchase(m, ps, { equipment: true, compareBoth: true });
      const refresh = 2 + Math.min(8, 1.5 * refreshLayers(m, ps, 0));
      if (ps._botTailFreeze && visible?.action === 'item' && visible.score < 12
        && freezeBudgetTarget(m, ps, 12 + Math.max(0, refresh - 4))) return;
      if (visible && visible.action !== 'pair' && visible.score >= Math.max(3, refresh)
        && buyOffer(m, ps, visible.index)) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.tailPurchase = { id: visible.id, action: visible.action, price: visible.price };
        ps._botBudget = budget;
        takeOffers(m, ps);
        continue;
      }
    }
    if (ps._botTailFreeze && refreshed && ps.funds <= 2) {
      const refresh = cost > 0 && cost <= ps.funds
        ? 2 + Math.min(8, 1.5 * refreshLayers(m, ps, 0)) : 0;
      if (freezeBudgetTarget(m, ps, 10 + refresh)) return;
    }
    if (ps._botSpendOnGear && cost > 0 && ps.funds >= cost && ps.funds - cost < 2
      && ps.shop.slots.some(s => s?.kind === 'item' && !s.sold && ps.priceOf(s) <= ps.funds)) {
      // [ASSUMED] With fewer than two funds left after a paid refresh,
      // compare the displayed equipment with the displayed operators first.
      const visible = bestVisiblePurchase(m, ps, { equipment: true, compareBoth: true });
      if (visible?.action === 'item' && buyOffer(m, ps, visible.index)) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.sweepGear = visible.id;
        ps._botBudget = budget;
        takeOffers(m, ps);
        continue;
      }
    }
    if (ps._botTailFunds && ps.funds <= 2 && cost > 0 && ps.funds - cost < 2
      && refreshLayers(m, ps) < 2 && buyTailFundsItem(m, ps)) continue;
    if (ps.funds < cost || (cost === 0 && guard > 0) || !tryDo(() => ps.refresh())) return;
    refreshed = true;
    takeOffers(m, ps);
  }
}

function useTailFundsItem(m, ps, item) {
  const rec = (ps.gd || m.gd).item(item.id);
  if (!rec) return false;
  const target = itemTarget(m, ps, item);
  return !!target && slotFree(m, ps, target, rec) && tryDo(() => ps.equip(item.uid, target.uid));
}

// [ASSUMED] Convert otherwise expiring tail funds into a known next-round payoff.
function buyTailFundsItem(m, ps) {
  if (ps.funds < 1 || ps._botBankedCoin || ps.handSlot('item') < 0 || !ps.allChess().length) return false;
  const gd = ps.gd || m.gd;
  const options = ps.shop.slots.flatMap((slot, index) => {
    if (slot?.kind !== 'item' || slot.sold || ps.priceOf(slot) !== 1) return [];
    const rec = gd.item(slot.id);
    const key = effectKey(rec);
    const stored = key === 'equip_destory_gain_random_coin' && rec.params?.min === 1 && rec.params?.max === 1;
    const advance = key === 'use_equip_gain_coin_when_next_round_start' && rec.params?.count === 2;
    if (!stored && !advance) return [];
    const target = itemTarget(m, ps, slot);
    if (!target || !slotFree(m, ps, target, rec)) return [];
    return [{ index, rec, stored, payoff: stored ? 1 : 2 }];
  });
  const purchase = options.sort((a, b) => b.payoff - a.payoff || a.index - b.index)[0];
  if (!purchase) return false;
  const before = new Set(ps.itemCards().map(item => item.uid));
  if (!buyOffer(m, ps, purchase.index)) return false;
  const item = ps.itemCards().find(item => !before.has(item.uid) && gd.item(item.id)?.baseId === purchase.rec.baseId);
  if (!item) return true;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.tailFunds = { id: item.id, action: purchase.stored ? 'store' : 'schedule' };
  ps._botBudget = budget;
  if (purchase.stored) ps._botBankedCoin = { uid: item.uid, round: m.round };
  else useTailFundsItem(m, ps, item);
  takeOffers(m, ps);
  return true;
}

// [ASSUMED] Count the immediate wave and likely merge reward before sacrificing the
// remaining cash to a level or refresh. All candidates come from the current offer.
function bestVisiblePurchase(m, ps, { equipment = false, unaffordable = false, compareBoth = false, mergeOnly = false, skipPairs = false } = {}) {
  const gd = ps.gd || m.gd;
  const ctx = context(m, ps);
  const cur = chooseLineup(m, ps, ctx);
  let best = null;
  for (const [index, slot] of ps.shop.slots.entries()) {
    if (!slot || slot.sold) continue;
    const price = ps.priceOf(slot);
    if (unaffordable ? price <= ps.funds : price > ps.funds) continue;
    let score = 0;
    let action = slot.kind;
    if (slot.kind === 'chess') {
      if (freeSlot(ps.hand) < 0) continue;
      const rec = chessRec(m, slot.id, ps);
      if (!rec) continue;
      const base = gd.baseIdOf(slot.id);
      const same = ctx.copies.get(base) || 0;
      const merge = ps.completesChessMerge(slot.id);
      if (mergeOnly && !merge) continue;
      const full = cur.set.length >= ps.deployCap;
      const probe = { kind: 'chess', uid: -1, id: slot.id, items: [] };
      const gain = full ? lineupGain(m, ps, slot.id, ctx, cur) : lineupScore(m, ps, [...cur.set, probe], ctx) - cur.score;
      score = Math.max(0, gain);
      if (!same && m.round <= 3 && ((ctx.roles.blockers === 0 && isBlocker(rec)) || (ctx.fly > 0 && !ctx.roles.antiAir && hitsFly(rec)))) score += 6;
      if (merge) {
        const reward = gd.rewardOffer();
        const rewardTier = Math.min(reward.maxTier, (ps._botSurvivalPromotion ? ps.shop.level : rec.tier) + reward.tierOffset);
        score += 12 + rewardTier * 3;
        action = 'merge';
      } else if (!skipPairs && m.round < 9 && same === 1 && mergeNeed(m, base) === 3 && planningPool(m, ps).left(base) > 0) {
        if (cur.set.some(p => gd.baseIdOf(p.id) === base)) score += m.round <= 4 ? 9 : 5;
        action = 'pair';
      }
    } else if (equipment && slot.kind === 'item' && ps.handSlot('item') >= 0 && canUseItem(m, ps, slot)) {
      const item = gd.item(slot.id);
      if (!item || item.itemType !== 'EQUIP') continue;
      const target = itemTarget(m, ps, slot, ctx);
      const carrier = target && chessRec(m, target.id, ps);
      if (!carrier || !cur.set.includes(target)) continue;
      const mod = faItemMods(item);
      const damage = mod && !isHealer(carrier)
        ? Math.min(14, 24 * (mod.atk + mod.aspd / 100 + mod.resPen * 0.5 + Number(!!mod.weak) * 0.2)) : 0;
      const matching = item.giveBondId && pieceBonds(gd, target, m.rules).includes(item.giveBondId);
      const sustain = compareBoth && isBlocker(carrier) ? Math.min(10, (item.buffs || []).reduce((n, b) => {
        const bb = b.bb || {};
        return n + 12 * Math.max(0, numOr(bb.max_hp) + numOr(bb.def)) + 0.25 * Math.max(0, numOr(bb.magic_resist));
      }, 0)) : 0;
      score = damage + sustain + (matching ? 5 : 0) + (ps.completesItemMerge(slot.id) ? 12 : 0);
    } else continue;
    score -= price;
    if (score > (best?.score ?? 0)) best = { index, score, action, price, id: slot.id };
  }
  return best;
}

// [ASSUMED] Before paying for tier five, a leaking board can take a
// displayed promotion or a strong immediate upgrade that the level would preclude.
function buyBeforeLateLevel(m, ps, upgradePrice, { mergeOnly = false } = {}) {
  const previous = m.lastResults.get(ps.playerId);
  const leaks = previous?.leaked?.filter(row => row && row.counted !== false).length || 0;
  if (leaks < 2) return false;
  const offer = bestVisiblePurchase(m, ps, { equipment: !mergeOnly, mergeOnly, compareBoth: true });
  if (mergeOnly && offer) {
    const gd = ps.gd || m.gd;
    const target = gd.baseIdOf(offer.id);
    if (![...ps.board.values()].some(piece => piece.kind === 'chess' && gd.baseIdOf(piece.id) === target)) return false;
  }
  const reserve = fundsReserve(m, ps);
  if (!offer || offer.action === 'pair' || offer.score < 12 || ps.funds < offer.price + reserve
    || ps.funds - upgradePrice >= offer.price + reserve || !buyOffer(m, ps, offer.index)) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.levelTrade = { upgradePrice, purchase: offer.id, price: offer.price };
  ps._botBudget = budget;
  return true;
}

function openingLevelPlan(m, ps, price, beforeShopping) {
  const gd = ps.gd || m.gd;
  const visible = bestVisiblePurchase(m, ps);
  const prior = m.lastResults?.get(ps.playerId);
  const protectedLife = !!prior && prior.perfect !== false && (ps._botCombatFirst || ps.lp > gd.lpCapPerRound);
  const reserve = fundsReserve(m, ps);
  const slots = gd.shopSlots(ps.shop.level + 1).chess - gd.shopSlots(ps.shop.level).chess;
  const rolesNow = beforeShopping ? roles(m, ps) : null;
  const solid = protectedLife && rolesNow?.blockers && (rolesNow.antiAir || !fieldModel(m, ps).flyTotal);
  const levelValue = (beforeShopping && solid ? 19 : protectedLife ? 9 : 4) + 2 * Math.max(0, slots) - price;
  const purchase = visible && visible.score > levelValue && ps.funds - price < visible.price + reserve ? visible : null;
  return { purchase, solid, reserve };
}

export function chooseOpeningLevel(m, ps, options) {
  const gd = ps.gd || m.gd;
  if (m.round !== 2 || ps.shop.level >= 2 || ps.shop.level >= gd.maxShopLevel || !m.wave) return levelUp(m, ps, options);
  const price = Math.max(0, ps.shop.upgradePrice);
  if (price === 0) return levelUp(m, ps, options);
  if (ps.funds < price) return;
  const beforeShopping = options?.beforeShopping === true;
  const { purchase, solid, reserve } = openingLevelPlan(m, ps, price, beforeShopping);
  if (purchase && buyOffer(m, ps, purchase.index)) {
    ps._botBudget = { round: m.round, level: purchase.action, purchase: purchase.id, beforeShopping };
    return;
  }
  // If this early board has too few operators, preserve enough funds for recruiting.
  if (ps.allChess().length < Math.min(2, ps.deployCap) || ps.funds - price < reserve) return;
  if (beforeShopping && !solid) return;
  if (tryDo(() => ps.levelUp())) ps._botBudget = { round: m.round, level: 'upgrade', beforeShopping };
}

// [ASSUMED] A below-cap board with ample time in the public rehearsal
// can advance to the next shop tier before buying another low-tier copy.
export function* previewEarlyLevelOpportunity(m, ps) {
  const gd = ps.gd || m.gd;
  if (!m.wave || ps.shop.level !== 1 || gd.maxShopLevel < 2 || ps.offers.length
    || m.lastResults.get(ps.playerId)?.perfect !== true) return false;
  const price = Math.max(0, ps.shop.upgradePrice);
  const reserve = fundsReserve(m, ps);
  const owned = ps.allChess().length;
  if (!price || ps.funds < price + reserve || owned !== ps.deployCap - 1) return false;
  const visible = bestVisiblePurchase(m, ps, { equipment: true, compareBoth: true });
  if (visible?.action === 'merge' || visible?.score > 12
    || (visible && ps.funds - price >= visible.price + reserve)) return false;
  const { set } = chooseLineup(m, ps, context(m, ps));
  const observed = {};
  const leaks = yield* previewPurchaseLeaks(m, ps, set, null, observed);
  if (leaks !== 0 || !Number.isFinite(observed.clearSeconds)
    || observed.clearSeconds + 8 > observed.timeLimit || !tryDo(() => ps.levelUp())) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.earlyForecastLevel = { to: ps.shop.level, clearSeconds: observed.clearSeconds };
  ps._botBudget = budget;
  return true;
}

// [ASSUMED] Advance the shop early if the roster can clear the disclosed
// wave and the remaining funds can still buy one of the newly unlocked cards.
export function* previewShopTierOpportunity(m, ps, tier = 4) {
  const gd = ps.gd || m.gd;
  const round = tier === 4 ? (ps._botTierFourAfterSix ? 7 : 6) : 8;
  if (!m.wave || m.round !== round || ps.shop.level !== tier - 1 || gd.maxShopLevel < tier || ps.offers.length
    || ps.shop.frozen || m.lastResults.get(ps.playerId)?.perfect !== true || ps.allChess().length < ps.deployCap) return;
  if (tier === 5 && !Object.entries(ps.bonds).some(([id, bond]) => bond.active && bond.tier >= 2 && gd.bond(id)?.isCore)) return;
  const price = Math.max(0, ps.shop.upgradePrice);
  const refresh = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
  const budget = ps.funds - price - refresh - fundsReserve(m, ps);
  if (price <= 2 || budget < 2) return;
  const confirmed = ps._botConfirmTierFourForecast && tier === 4;
  const ctx = confirmed ? context(m, ps) : null;
  const bind = ctx?.lockedCore || ctx?.focus;
  const newlyAffordable = [...planningPool(m, ps).entries].some(([id, stock]) => stock.tier === tier && stock.left > 0
    && ps.priceOf({ kind: 'chess', id, basePrice: gd.chessPrice(id) }) <= budget
    && (!confirmed || (bind && !ctx.owned.bases.has(id) && gd.chess(id)?.bonds?.includes(bind))));
  const visible = bestVisiblePurchase(m, ps, { equipment: true, compareBoth: true });
  if (!newlyAffordable || visible?.action === 'merge' || visible?.score >= 12) return;
  const { set } = chooseLineup(m, ps, ctx ?? context(m, ps));
  const exact = Object.assign(Object.create(ps), { _botRecruitPrepProjection: true, _botRecruitExactWave: true });
  const forecast = {};
  const leaks = yield* previewPurchaseLeaks(m, exact, set, null, forecast);
  if (leaks !== 0 || forecast.clearSeconds + (tier === 4 ? 12 : 16) > forecast.timeLimit) return;
  if (confirmed) {
    const next = { publicSeedSalt: 'tier-four-forecast' };
    if ((yield* previewPurchaseLeaks(m, exact, set, null, next)) !== 0 || next.clearSeconds + 12 > next.timeLimit) return;
  }
  if (!tryDo(() => ps.levelUp())) return;
  const record = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  const metric = tier === 4 ? 'forecastTierFour' : 'forecastTierFive';
  record[metric] = { price, clearSeconds: forecast.clearSeconds };
  ps._botBudget = record;
}

// [ASSUMED] The first heavy wave can justify postponing a paid shop
// upgrade for a visible recruit that almost clears it in rehearsal.
export function* previewTransitionLevelRecruit(m, ps, tier = 4) {
  const early = tier === 4;
  if (!m.wave || m.round !== (early ? 7 : 8) || ps.shop.level !== tier - 1 || ps.offers.length
    || (!early && !lastPerfect(m, ps))) return false;
  const levelPrice = Math.max(0, ps.shop.upgradePrice);
  const reserve = fundsReserve(m, ps);
  if (!levelPrice || ps.funds < levelPrice + reserve) return false;
  const ctx = context(m, ps);
  const seat = early ? ps : Object.assign(Object.create(ps), {
    _botKeepRecruitForecast: true, _botRecruitPrepProjection: true, _botRecruitExactWave: true, _botRepeatRelayClean: true,
  });
  const forecast = yield* previewCombatPurchase(m, seat, ctx, reserve, early ? 3 : 4, null, levelPrice);
  if (!forecast || forecast.after > (early ? 1 : 0)) return false;
  if (!early && (!forecast.repeated || forecast.repeated.reject || forecast.repeated.after !== 0
    || forecast.repeated.before < 4 || !(forecast.repeated.layerLoss <= 1))) return false;
  if (early && ps._botTransitionConfirmLevelRecruit) {
    const precise = Object.assign(Object.create(ps), {
      _botPreciseVisibleWave: true, _botTemplateSpawnOrder: true, _botSurvivalBountyTiming: true,
    });
    const confirmation = yield* previewCombatPurchase(m, precise, ctx, reserve, 3, null, levelPrice);
    if (!confirmation || confirmation.index !== forecast.index || confirmation.after > 1) return false;
  }
  const slot = ps.shop.slots[forecast.index];
  const purchase = slot.id;
  const price = ps.priceOf(slot);
  if (!buyOffer(m, ps, forecast.index)) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  if (early) budget.transitionLevelRecruit = { purchase, price, levelPrice, before: forecast.before, after: forecast.after };
  else {
    budget.tierFiveVisibleRecruit = { purchase, price, levelPrice, before: forecast.before, repeated: forecast.repeated };
    const gd = ps.gd || m.gd;
    const base = gd.baseIdOf(purchase);
    const recruit = ps.allChess().find(piece => gd.baseIdOf(piece.id) === base);
    if (recruit && forecast.positions) {
      const positions = forecast.positions.map(([key, uid, dir]) => [key, uid === Number.MIN_SAFE_INTEGER ? recruit.uid : uid, dir]);
      ps._botPreparedRecruit = { round: m.round, base, positions };
    }
  }
  ps._botBudget = budget;
  return true;
}

// [ASSUMED] When only tail funds remain in the Hidden Core, keep a disclosed
// offensive item for the post-layout hunt. Ordinary recruiting and merges
// have already had their chance, and there is no future preparation.
function visibleHiddenDamageOffer(m, ps, reserve = fundsReserve(m, ps)) {
  if (keepsFunds(ps) || ps.handSlot('item') < 0 || ps.funds - reserve > 3) return null;
  const gd = ps.gd || m.gd;
  return ps.shop.slots.find(slot => {
    const item = slot?.kind === 'item' && !slot.sold && gd.item(slot.id);
    if (!item || item.canGiveBond || item.requiresBondId || ps.priceOf(slot) > ps.funds - reserve
      || ps.completesItemMerge(slot.id)) return false;
    const mod = faItemMods(item);
    return mod && (mod.atk >= 0.1 || mod.aspd >= 10 || mod.resPen >= 0.15
      || mod.stack * mod.cap >= 20 || mod.weak);
  });
}

export function spendRemainingBudget(m, ps, { compareBoth = false } = {}) {
  if (ps._botHiddenDamageTail && ps._botHiddenTailOfferRound === m.round
    && visibleHiddenDamageOffer(m, ps)) return;
  if (m.round >= m.gd.bossRound || keepsFunds(ps) || ps.funds === 0 || ps.funds > 2) return spendDown(m, ps);
  const gd = ps.gd || m.gd;
  const visible = bestVisiblePurchase(m, ps, { equipment: true, compareBoth });
  const cost = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
  const rolls = compareBoth
    ? Math.min(2, Number(cost === 0) + Math.floor(ps.funds / Math.max(1, gd.refreshPrice))) : 1;
  let refresh = 0;
  if (!ps.shop.frozen && cost <= ps.funds) {
    for (let i = 0; i < rolls; i++) refresh += 2 + Math.min(8, 1.5 * refreshLayers(m, ps, i));
  }
  if (ps._botPaidBattleCommand) {
    const command = paidBattleCommand(m, ps, Math.max(visible?.score || 0, refresh));
    if (command) commitPaidBattleCommand(m, ps, command);
  }
  if (ps.funds === 0) return;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  ps._botBudget = budget;
  if (ps._botTailFreeze && visible?.action === 'item' && visible.score < 12
    && freezeBudgetTarget(m, ps, 12 + Math.max(0, refresh - 4))) return;
  if (visible && visible.score >= Math.max(3, refresh) && buyOffer(m, ps, visible.index)) {
    budget.spend = visible.action;
    budget.spentOn = visible.id;
    takeOffers(m, ps);
    return spendDown(m, ps);
  }
  const freezeScore = ps._botTailRefreshVsFreeze ? Math.max(10, refresh) : 10;
  if (m.round >= 9 && freezeBudgetTarget(m, ps, freezeScore)) return;
  const before = ps.stats.refreshes;
  spendDown(m, ps);
  if (ps.stats.refreshes > before) {
    budget.spend = 'refresh';
    budget.refreshes = ps.stats.refreshes - before;
  }
}

// [ASSUMED] A temporary boost competes with visible recruits, equipment and
// refreshes for the last coins. Estimate it only for the chosen combat lineup.
function paidBattleCommand(m, ps, alternative) {
  const view = commandView(ps);
  if (!view?.usable || view.currentCost !== 1 || !view.targets.length) return null;
  const buffs = commandSkill(ps).buffs;
  const equipment = buffs.find(buff => buff.key === 'skill_mark_shop_equip_tag');
  const promotion = buffs.find(buff => buff.key === 'skill_mark_char_inst_tag'
    && paramsOf(buff).cond === 'gold');
  if (!equipment && !promotion) return null;
  m._observeBotCommand?.(ps, view, true, false);
  const gd = ps.gd || m.gd;
  const ctx = context(m, ps);
  const { set } = chooseLineup(m, ps, ctx);
  const score = target => {
    if (equipment) {
      const item = gd.item(ps.shop.slots[target.slot]?.id);
      const mod = faItemMods(item);
      if (!mod) return 0;
      const recipients = set.filter(piece => slotFree(m, ps, piece, item)
        && !isHealer(chessRec(m, piece.id, ps))).length;
      if (recipients < 2) return 0;
      return 24 * (mod.atk + mod.aspd / 100 + mod.resPen * 0.5 + Number(mod.weak) * 0.2) * recipients;
    }
    const piece = set.find(row => row.uid === target.uid);
    if (!piece || isHealer(chessRec(m, piece.id, ps))) return 0;
    const elite = gd.goldenIdOf(piece.id);
    return elite ? power(chessRec(m, elite, ps)) - power(chessRec(m, piece.id, ps)) : 0;
  };
  const best = view.targets.map(target => ({ target, score: score(target) }))
    .sort((a, b) => b.score - a.score)[0];
  if (!best || best.score < Math.max(8, alternative + 3)) return null;
  const mark = { id: -1, round: m.round, tag: paramsOf(equipment || promotion).tag,
    ...(equipment ? { itemId: ps.shop.slots[best.target.slot].id } : { uid: best.target.uid }) };
  return { effectId: view.effectId, target: best.target, set, mark };
}

function commitPaidBattleCommand(m, ps, { effectId, target }) {
  if (!ps.useCommand(effectId, target).ok) return false;
  const audit = ps._botCommandAudit?.round === m.round ? ps._botCommandAudit : { round: m.round, picks: [], uses: [] };
  audit.uses.push(effectId);
  ps._botCommandAudit = audit;
  return true;
}

// [ASSUMED] Keep the board when the known immediate promotion is worse
// in both public trials, leaving undisclosed rewards out of the forecast.
function* losesCurrentWaveAfterPromotion(m, ps, offer) {
  const gd = ps.gd || m.gd;
  const base = gd.baseIdOf(offer.id);
  const copies = ps.allChess().filter(piece => piece.id === base);
  const deployed = [...ps.board].filter(([, piece]) => piece.id === base);
  const [[key, piece] = []] = deployed;
  if (deployed.length !== 1 || copies.some(copy => copy !== piece && copy.items?.length)) return false;
  const promoted = gd.goldenIdOf(piece.id);
  if (!promoted || !chessRec(m, promoted, ps)?.stats) return false;
  const proposed = new Map(ps.board);
  proposed.set(key, { ...piece, id: promoted });
  const seat = Object.assign(Object.create(ps), { _botRecruitExactWave: true, _botRecruitPrepProjection: true });
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.paidLatePromotionReview = { id: offer.id, held: false };
  ps._botBudget = budget;
  for (const publicSeedSalt of ['paid-late-promotion:1', 'paid-late-promotion:2']) {
    const before = { publicSeedSalt };
    const after = { publicSeedSalt };
    const reference = yield* publicBoardLeaks(m, seat, ps.board, null, true, before);
    const upgraded = yield* publicBoardLeaks(m, seat, proposed, null, true, after);
    const losesLayers = upgraded >= reference && after.layers <= before.layers - 6
      && (reference !== 0 || after.clearSeconds >= before.clearSeconds - 2);
    if (!Number.isFinite(reference) || !Number.isFinite(upgraded)
      || (upgraded - reference < 2 && !losesLayers)) return false;
  }
  budget.paidLatePromotionReview.held = true;
  return true;
}

// [ASSUMED] Buy a one-wave effect only when it reduces leaks in a paired
// preview of the announced wave with the same formation and independent seed.
export function* previewLifeFundedPurchase(m, ps, allowRecruit = false) {
  const gd = ps.gd || m.gd;
  const effect = commandSkill(ps)?.buffs.find(buff => buff.key === 'skill_drop_hp_to_low_gain_coin');
  const view = commandView(ps);
  if (!effect || !view?.usable || view.currentCost !== 0 || ps.handSlot('chess') < 0) return;
  const recipient = () => m.alivePlayers().filter(ally => ally !== ps).sort((a, b) => a.lp - b.lp || a.seat - b.seat)[0];
  const ally = recipient();
  if (!ally || ally.lp < 3 || ps.lp <= ally.lp || ps.lp > gd.startLp(ally.bandId)) return;
  const donorLp = ps.lp;
  const allyLp = ally.lp;
  const gold = Math.min(donorLp - allyLp, paramsOf(effect).max_count);
  if (!(gold > 0)) return;
  const current = [...ps.board.values()].filter(piece => piece.kind === 'chess');
  if (current.length !== ps.deployCap) return;
  const ctx = allowRecruit ? context(m, ps) : null;
  const planned = ctx?.lockedCore || ctx?.focus;
  const prior = planned ? lineupBonds(m, ps, current)[planned] : null;
  const ordinaryScore = ctx ? lineupScore(m, ps, current, ctx) : 0;
  const offer = ps.shop.slots.flatMap((slot, index) => {
    if (!slot || slot.sold || slot.kind !== 'chess' || gd.tierOf(slot.id) < 3) return [];
    const price = ps.priceOf(slot);
    if (price <= ps.funds || price > ps.funds + gold) return [];
    const base = gd.baseIdOf(slot.id);
    const merge = ps.completesChessMerge(slot.id);
    if (!merge) {
      if (!ctx || ctx.owned.bases.has(base)) return [];
      const trial = projectedRecruitLineup(m, ps, ctx, current, slot.id);
      if (!preservesDedicatedCore(m, ps, planned, prior, trial) || lineupScore(m, ps, trial, ctx) < ordinaryScore + 4) return [];
      return [{ slot, index, base, merge, trial }];
    }
    const copies = ps.allChess().filter(piece => piece.id === base);
    const deployed = copies.filter(piece => current.includes(piece));
    if (deployed.length !== 1 || copies.some(piece => piece !== deployed[0] && piece.items?.length)) return [];
    const piece = deployed[0];
    const promoted = gd.goldenIdOf(piece.id);
    const trial = promoted ? current.map(member => member === piece ? { ...member, id: promoted } : member) : null;
    return trial ? [{ slot, index, base, merge, trial }] : [];
  }).sort((a, b) => Number(b.merge) - Number(a.merge) || gd.tierOf(b.slot.id) - gd.tierOf(a.slot.id) || a.index - b.index)[0];
  if (!offer) return;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  const metric = allowRecruit ? 'lifeFundedPurchase' : 'lifeFundedPromotion';
  budget[metric + 'Reviewed'] = offer.slot.id;
  ps._botBudget = budget;
  const exact = Object.assign(Object.create(ps), { _botRecruitExactWave: true, _botRecruitPrepProjection: true });
  // [ASSUMED] Only fund a disclosed upgrade which clears the wave in
  // both trials. The full transfer must fit under the ally's health cap.
  for (const sample of [1, 2]) {
    const publicSeedSalt = 'life-funded-promotion:' + sample;
    const before = { publicSeedSalt };
    const after = { publicSeedSalt };
    const leaked = yield* previewPurchaseLeaks(m, exact, current, null, before);
    if (!Number.isFinite(leaked) || leaked < 2) return;
    if ((yield* previewPurchaseLeaks(m, exact, offer.trial, null, after)) !== 0 || after.layers < before.layers) return;
  }
  const price = ps.priceOf(offer.slot);
  const relevant = offer.merge ? ps.completesChessMerge(offer.slot.id)
    : !ps.allChess().some(piece => gd.baseIdOf(piece.id) === offer.base);
  if (ps.lp !== donorLp || ally.lp !== allyLp || recipient() !== ally || ps.shop.slots[offer.index] !== offer.slot
    || offer.slot.sold || price > ps.funds + gold || ps.funds >= price || ps.handSlot('chess') < 0
    || current.some(piece => ps.find(piece.uid)?.piece !== piece) || !relevant
    || !botUseCommand(m, ps, false, { lifeFundedPurchase: true })) return;
  const bought = buyOffer(m, ps, offer.index);
  budget[metric] = { ally: ally.playerId, transferred: donorLp - allyLp, funds: gold, id: offer.slot.id, bought, merge: offer.merge };
  ps._botBudget = budget;
  if (bought) yield* takeSurvivalOffersSteps(m, ps);
  else spendRemainingBudget(m, ps, { compareBoth: true });
}

export function* previewPaidTailCommand(m, ps) {
  if (ps.funds < 1 || ps.funds > 2 || keepsFunds(ps) || ps.shop.frozen || !m.wave) return;
  const view = commandView(ps);
  if (!view?.usable || view.currentCost !== 1 || !['SHOP_SLOT', 'COMMON_CHESS'].includes(view.targetType)) return;
  const requireClean = ps._botTailEquipmentRequireClean;
  if (requireClean && !commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_mark_shop_equip_tag')) return;
  const cost = (ps.gd || m.gd).refreshPrice;
  const refreshes = Math.min(2, Number(ps.shop.freeRefreshes > 0) + Math.floor(ps.funds / Math.max(1, cost)));
  let refresh = 0;
  for (let i = 0; i < refreshes; i++) refresh += 2 + Math.min(8, 1.5 * refreshLayers(m, ps, i));
  const visible = bestVisiblePurchase(m, ps, { equipment: true, compareBoth: true });
  const command = paidBattleCommand(m, ps, Math.max(visible?.score || 0, refresh));
  if (!command) return;
  const plan = yield* planLayoutSteps(m, ps, command.set, LAYOUT_PARAMS, { measure: true });
  if (plan.size !== command.set.length) return;
  const board = plannedBoard(new Map(command.set.map(piece => [piece.uid, piece])), plan);
  if (ps._botPreviewFrontTokens) previewFrontTokens(m, ps, board);
  const seat = requireClean ? Object.assign(Object.create(ps), {
    _botRecruitPrepProjection: true, _botRecruitExactWave: true,
  }) : ps;
  const baseline = yield* publicBoardLeaks(m, seat, board, null, !!requireClean);
  if (!Number.isFinite(baseline) || baseline < (requireClean ? 2 : 1)) return;
  const after = yield* publicBoardLeaks(m, seat, board, command.mark, !!requireClean);
  if (requireClean ? after === 0 : after < baseline) {
    commitPaidBattleCommand(m, ps, command);
  }
}

// [ASSUMED] Near the end of ordinary rounds, sell only redundant pieces
// that can fund a concrete upgrade already displayed in this shop.
export function fundVisibleCombatUpgrade(m, ps, { early = false } = {}) {
  const gd = ps.gd || m.gd;
  if (!m.wave || m.round >= gd.bossRound) return false;
  if (early) {
    if (m.round < 7 || m.round > 9) return false;
    const leaks = m.lastResults.get(ps.playerId)?.leaked?.filter(l => l && l.counted !== false).length || 0;
    if (leaks < 2) return false;
  } else if (m.round < gd.bossRound - 3) return false;
  const offer = bestVisiblePurchase(m, ps, { equipment: true, unaffordable: true, compareBoth: true });
  if (!offer || offer.score < 12 || offer.action === 'pair') return false;
  const target = gd.baseIdOf(offer.id);
  const ctx = context(m, ps);
  const deployed = new Set(chooseLineup(m, ps, ctx).set.map(piece => piece.uid));
  const opening = early ? bandMain(m, ps) : null;
  // [ASSUMED] A shown swap-on-sale command can replace a displayed recruit
  // and pay zero coins. Do not budget ordinary sales as guaranteed proceeds.
  const swapsOnSale = ps._botSafeUpgradeSale && commandSkill(ps)?.buffs.some(buff => buff.key === 'sell_char_swap_shop_char')
    && ps.shop.slots.some(slot => slot?.kind === 'chess' && !slot.sold);
  const available = ps.hand.filter(piece => {
    if (!piece || piece.kind !== 'chess' || deployed.has(piece.uid) || piece.items?.length || planProtected(m, ps, piece)) return false;
    if (swapsOnSale && !gd.isGolden(piece.id)) return false;
    const base = gd.baseIdOf(piece.id);
    if (base === target || pagerKeeps(m, ps, piece)) return false;
    const held = pieceBonds(gd, piece, m.rules);
    if (early && ((ctx.copies.get(base) || 0) >= 2 || held.includes(opening))) return false;
    if (held.some(id => ps.bonds[id]?.active && gd.bond(id)?.countMode === 'BOARD_AND_DECK')) return false;
    return !ps.shop.slots.some(slot => slot?.kind === 'chess' && !slot.sold && gd.baseIdOf(slot.id) === base && ps.completesChessMerge(slot.id));
  }).map(piece => ({ piece, price: ps.sellPriceOf(piece), value: pieceValue(m, ps, piece, ctx) }))
    .filter(sale => sale.price > 0).sort((a, b) => a.value / a.price - b.value / b.price || a.piece.uid - b.piece.uid);
  const needed = offer.price + fundsReserve(m, ps) - ps.funds;
  const candidates = [];
  let proceeds = 0;
  for (const sale of available.slice(0, 2)) {
    candidates.push(sale.piece);
    proceeds += sale.price;
    if (proceeds >= needed) break;
  }
  if (proceeds < needed) return false;
  for (const piece of candidates) if (!tryDo(() => ps.sell(piece.uid))) return false;
  const slot = ps.shop.slots[offer.index];
  if (!slot || slot.id !== offer.id || slot.sold || !buyOffer(m, ps, offer.index)) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.fundedUpgrade = { bought: offer.id, sold: candidates.map(piece => piece.id) };
  ps._botBudget = budget;
  takeOffers(m, ps);
  return true;
}

// [ASSUMED] A late freeze is worth the replacement shop only for a credible deployment upgrade or a finished merge.
export function freezeBudgetTarget(m, ps, minimum = 10) {
  if (m.round < 9 || m.round >= m.gd.bossRound || ps.shop.frozen) return false;
  const next = bestVisiblePurchase(m, ps, { unaffordable: true });
  if (!next || next.score < minimum || (next.action !== 'chess' && next.action !== 'merge') || !tryDo(() => ps.freeze())) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.frozen = next.id;
  ps._botBudget = budget;
  return true;
}

// [ASSUMED] Keep a displayed card that can finish the next tier of the
// intended core when the remaining funds cannot buy it this round.
function freezeCoreBreakpoint(m, ps, refreshPrice) {
  const gd = ps.gd || m.gd;
  const ctx = context(m, ps);
  const core = ctx.lockedCore || ctx.focus;
  const bond = gd.bond(core);
  if (!bond?.isCore || freeSlot(ps.hand) < 0) return false;
  const offers = ps.shop.slots.filter(slot => slot?.kind === 'chess' && !slot.sold && ps.priceOf(slot) > ps.funds
    && !ctx.owned.bases.has(gd.baseIdOf(slot.id)) && gd.chess(slot.id)?.bonds?.includes(core));
  if (!offers.length) return false;
  const { set } = chooseLineup(m, ps, ctx);
  const tier = lineupBonds(m, ps, set)[core]?.tier || 0;
  const topTier = thresholdsOf(bond).length;
  if (tier >= topTier || (refreshPrice === null && (tier === 0 || tier !== topTier - 1))) return false;
  const next = offers.find(slot => {
    if (refreshPrice === null && ps.priceOf(slot) > gd.income(m.round + 1) - fundsReserve(m, ps)) return false;
    const trial = projectedRecruitLineup(m, ps, ctx, set, slot.id);
    return trial && (lineupBonds(m, ps, trial)[core]?.tier || 0) > tier;
  });
  if (!next) return false;
  if (refreshPrice !== null) {
    const roll = Math.min(8, 1.5 * refreshLayers(m, ps)) + refreshValue(m, ps, ctx,
      { afterRoll: ps.funds - refreshPrice, reserve: fundsReserve(m, ps) });
    const current = bestVisiblePurchase(m, ps, { equipment: true, compareBoth: true });
    if (Math.max(current?.score || 0, roll) >= 12 + 4 * tier) return false;
  }
  if (!tryDo(() => ps.freeze())) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.frozen = next.id;
  budget.frozenCore = core;
  ps._botBudget = budget;
  return true;
}

// [ASSUMED] Delay optional merges only for a concrete affordable upgrade.
function deferPolicyMerge(m, ps, purchasePrice = 0, policy = null) {
  if (!policy || ps.shop.level >= 4 || ps.lp <= 10 || ps.deployCount < ps.deployCap) return false;
  if (!policy.canLevel(m, ps) || ps.funds < Math.max(0, ps.shop.upgradePrice) + purchasePrice) return false;
  const previous = m.lastResults.get(ps.playerId);
  return !!previous && !(previous.leaked || []).some(l => l.counted !== false);
}

/** §37.69 [ASSUMED]: at most this many extra refreshes a prep, before the level-up, for a missing 谢拉格 member. */
const PAGER_REFRESHES = 4;
/** §37.69 [ASSUMED]: only while one refresh shows a missing member with at least this chance. */
const PAGER_REFRESH_CHANCE = 0.15;

/** §37.69: the 杰西卡 seat's hunt refreshes this prep. */
function pagerRefreshes(m, ps) {
  if (!ps._botPagerHunt || ps._botPagerHunt.round !== m.round) ps._botPagerHunt = { round: m.round, refreshes: 0 };
  return ps._botPagerHunt;
}

/**
 * §37.69: the funds of the round's planned level-ups — every step levelUp takes toward the round's LEVEL_TARGET (a free
 * one first, then the paid ones), 0 when none is planned.
 */
function plannedLevelFunds(m, ps) {
  const gd = ps.gd || m.gd;
  const target = Math.min(LEVEL_TARGET[Math.min(LEVEL_TARGET.length - 1, m.round)], BOT_MAX_LEVEL, gd.maxShopLevel);
  let funds = 0;
  for (let level = ps.shop.level; level < target; level++) {
    funds += Math.max(0, level === ps.shop.level ? ps.shop.upgradePrice : gd.upgradeBase(level) ?? 0);
  }
  return funds;
}

/**
 * §37.69: the 杰西卡 seat buys any unowned 谢拉格 member the shop shows (the highest tier first) that it can pay while keeping
 * the funds of the round's planned level-up; a full hand first sells its weakest single (a fresh one last, never a pair
 * or a member).
 */
function pagerBuy(m, ps) {
  const h = pagerPlan(m, ps);
  if (!h) return false;
  const gd = ps.gd || m.gd;
  let best = -1;
  let bestT = -1;
  const cap = ps.funds - plannedLevelFunds(m, ps);
  ps.shop.slots.forEach((s, i) => {
    if (!s || s.sold || s.kind !== 'chess' || ps.priceOf(s) > cap) return;
    const c = chessRec(m, s.id, ps);
    if (!c || !(c.bonds || []).includes(h.bond) || h.owned.bases.has(gd.baseIdOf(s.id))) return;
    if (c.tier > bestT) { bestT = c.tier; best = i; }
  });
  if (best < 0) return false;
  if (freeSlot(ps.hand) < 0) {
    // never a piece carrying equipment: its items return to the hand and fill the slot again (PlayerState.sell)
    if (!sellWeakestHand(m, ps, { handOnly: true, keepFresh: true, keepCarriers: true })) sellWeakestHand(m, ps, { handOnly: true, keepCarriers: true });
    if (freeSlot(ps.hand) < 0) return false;
  }
  // a sale returns 1 fund, never less: the slot stays affordable
  return buyOffer(m, ps, best);
}

/** §37.69: whether the shop shows an unowned 谢拉格 member the 杰西卡 seat still needs. */
function pagerShowsMissing(m, ps, h = pagerPlan(m, ps)) {
  if (!h) return false;
  const gd = ps.gd || m.gd;
  return ps.shop.slots.some((s) => s && !s.sold && s.kind === 'chess' && (chessRec(m, s.id, ps)?.bonds || []).includes(h.bond)
    && !h.owned.bases.has(gd.baseIdOf(s.id)));
}

/**
 * §37.69: one extra refresh in the 杰西卡 seat's fill-only pass (before the level-up) for a missing member — at most
 * PAGER_REFRESHES a prep, only while the shop shows none, one refresh shows one with a chance of PAGER_REFRESH_CHANCE or
 * more (the copy-weighted roll over the level's chess slots), and the funds after it still pay the planned level-up plus
 * the cheapest missing member (and 坎诺特's interest capital).
 */
function pagerRefresh(m, ps) {
  const h = pagerPlan(m, ps);
  if (!h) return false;
  const st = pagerRefreshes(m, ps);
  if (st.refreshes >= PAGER_REFRESHES || pagerShowsMissing(m, ps, h)) return false;
  const gd = ps.gd || m.gd;
  let minPrice = Infinity;
  let total = 0;
  let miss = 1;
  const slots = gd.shopSlots(ps.shop.level).chess;
  const pool = planningPool(m, ps);
  for (const [, e] of pool.entries) if (e.left > 0 && e.tier <= ps.shop.level) total += e.left;
  for (const [id, e] of pool.entries) {
    if (!(e.left > 0) || e.tier > ps.shop.level || h.owned.bases.has(id)) continue;
    if (!(gd.chess(id)?.bonds || []).includes(h.bond)) continue;
    minPrice = Math.min(minPrice, ps.priceOf({ kind: 'chess', id, basePrice: gd.chessPrice(id) }));
    if (total > 0) miss *= (1 - e.left / total) ** slots;
  }
  if (!Number.isFinite(minPrice) || 1 - miss < PAGER_REFRESH_CHANCE) return false;
  const cost = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
  if (ps.funds - cost < plannedLevelFunds(m, ps) + minPrice + fundsReserve(m, ps)) return false;
  if (!tryDo(() => ps.refresh())) return false;
  st.refreshes++;
  return true;
}

// [ASSUMED] Compare one visible healer with the planned solo field before
// spending the last round's funds on further refreshes.
function* previewSoloBossMedicPurchase(m, ps, ctx, fundsReserve) {
  if (ps.handSlot('chess') < 0 || ps.allChess().some(piece => isHealer(chessRec(m, piece.id, ps)))) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  const checked = budget.hiddenSoloMedicOffers ??= [];
  if (checked.length >= 3) return false;
  const gd = ps.gd || m.gd;
  const offer = ps.shop.slots.flatMap((slot, index) => {
    if (slot?.kind !== 'chess' || slot.sold || checked.some(entry => entry.id === slot.id)) return [];
    const record = chessRec(m, slot.id, ps);
    const price = ps.priceOf(slot);
    if (!record?.stats || !isHealer(record) || price > ps.funds - fundsReserve || ctx.owned.bases.has(gd.baseIdOf(slot.id))) return [];
    return [{ slot, index, price, tier: gd.tierOf(slot.id) }];
  }).sort((a, b) => b.tier - a.tier || a.price - b.price || a.index - b.index)[0];
  if (!offer) return false;
  const chosen = chooseLineup(m, ps, ctx).set;
  const candidate = { uid: -1, kind: 'chess', id: offer.slot.id, items: [] };
  const added = soloBossSupportLineup(m, ps, chosen, [candidate]);
  const record = { id: candidate.id, bought: false, canField: !!added };
  checked.push(record);
  ps._botBudget = budget;
  if (!added) return false;
  const params = { ...LAYOUT_PARAMS, hold: 10, healHold: 3, bossHealing: true };
  const ordinary = yield* planLayoutSteps(m, ps, chosen, params, { measure: true });
  const covered = yield* planLayoutSteps(m, ps, added, params, { measure: true });
  if (!covered.has(candidate.uid) || ordinary.size !== chosen.length || covered.size !== ordinary.size) return false;
  const pieces = new Map([...chosen, candidate].map(piece => [piece.uid, piece]));
  const ticks = faRehearsalTicks(m);
  if (!(yield* confirmBossFormation(m, ps, [ordinary, covered], pieces, ticks, null, { protectTeamClock: true }))
    || ps.shop.slots[offer.index] !== offer.slot) return false;
  record.bought = buyOffer(m, ps, offer.index);
  return record.bought;
}

/** Buying / rerolling toward the lineup; a step generator (yields after each purchase or reroll). */
export function* buyLoopSteps(m, ps, { fillOnly = false, maxRefreshes = 0, policy = null } = {}) {
  const gd = ps?.gd || m.gd;
  const plan = planOf(m, ps);
  const advisorEconomy = plan.economy;
  // the prep's first refresh count (freezeSearch's prep-wide cap) and the explicit targets bought (planProtected)
  if (advisorEconomy?.freezeSearch || plan.buy?.length) advisorPrepState(m, ps);
  // §37.71: caps the ordinary search below only (layerRefresh, bandRefresh and pagerRefresh keep their own rules)
  if (advisorEconomy?.maxRefreshes != null) maxRefreshes = Math.min(maxRefreshes, advisorEconomy.maxRefreshes);
  let refreshes = 0;
  const minPrice = 2;
  const reserve = fundsReserve(m, ps);
  const customPolicy = !!policy;
  // the best lineup is reused while the owned chess stay the same (a refresh changes only the shop)
  let memo = null;
  for (let guard = 0; guard < 40; guard++) {
    if (guard > 0) yield;
    if (ps._botTimeLimitedCommands?.bundle && !policy && !fillOnly
      && commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_gain_all_shop_char')
      && botUseCommand(m, ps, false)) { memo = null; continue; }
    // §37.69: the 杰西卡 seat's missing 谢拉格 members come first
    if (!policy && pagerBuy(m, ps)) { memo = null; continue; }
    if (!policy && !fillOnly && tradeOnce(m, ps, () => context(m, ps))) continue;
    if (!policy && !fillOnly && layerRefresh(m, ps)) { refreshes++; continue; }
    if (policy) takeOffers(m, ps, policy); // a merge reward can enable another merge before upgrading
    if (customPolicy && !fillOnly && policy.canLevel(m, ps)) {
      const oldLevel = ps.shop.level;
      levelUp(m, ps, { policy });
      if (ps.shop.level !== oldLevel) { memo = null; continue; }
    }
    // §35.14: complete merges first, then the plan's affordable level floor, before any fill-only single can spend it.
    const floorPending = (planLevel(m, ps) ?? 0) > ps.shop.level && ps.funds >= Math.max(0, ps.shop.upgradePrice);
    const ctx = context(m, ps, policy);
    const ownedN = ps.allChess().length;
    const ownKey = `${ps.allChess().map((p) => `${p.uid}:${p.id}:${(p.items || []).length}`).join()}|${ctx.focus}|${ctx.second}`;
    const boardFull = ownedN >= ps.deployCap;
    // the first pass fills the board, then completes the merges it can afford — before any level-up spends the funds
    const mergesOnly = fillOnly && (boardFull || floorPending);
    // keep room for merges: a crowded bench sheds its weakest single — never one that came this prep (the buy picks by
    // lineup gain, the shed by piece value: it used to sell the single just bought for 3–5 back for 1; QA of the 0.1.1
    // bots) nor one gained since the last prep (the operator a 突变细胞 transformation put on the bench, its deployment
    // freed: in 20 solo 绝境 昆图斯 matches the shed sold 44 of 222 before the placement step could deploy them). The
    // shed is pre-emptive (one slot is still free), so with only fresh singles it waits for the next prep.
    const used = ps.hand.filter(Boolean).length;
    // [ASSUMED] Do not underfill the deploy cap merely to reserve a hand slot.
    // Product-policy tracking: https://github.com/sganggs/Stronghold-Protocol/issues/315
    if (used >= gd.benchSize - 1 && ownedN > ps.deployCap) sellWeakestHand(m, ps, { keepFresh: true });
    // a full hand refuses every purchase, the third copy of a held pair too (PlayerState.buy, PRTS 卫戍协议/帮助 §手牌区):
    // an affordable one sheds the weakest hand single first (like the shed above, never one of this prep)
    if (freeSlot(ps.hand) < 0 && ps.shop.slots.some((s) => s && !s.sold && s.kind === 'chess' && ps.priceOf(s) <= ps.funds
      && (ps.completesChessMerge(s.id) || (!mergesOnly && planBuyTarget(m, ps, s.id))))) {
      sellWeakestHand(m, ps, { handOnly: true, keepFresh: true });
    }
    // Reserve for searching only when this loop can actually refresh and buy.
    const refreshCost = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
    const canRefresh = refreshes < maxRefreshes && ps.funds - refreshCost >= (advisorEconomy?.refreshAbove ?? 0) && ps.funds >= refreshCost + (refreshCost > 0 ? Math.max(minPrice, reserve) : minPrice);
    let best = -1;
    let bestS = 0;
    let bestPrice = Infinity;
    let bestMerges = false;
    const wantedSlots = new Set();
    let cur = null;
    ps.shop.slots.forEach((s, i) => {
      if (!s || s.sold) return;
      const price = ps.priceOf(s);
      if (price > ps.funds) return;
      let sc;
      if (s.kind === 'chess') {
        const merges = ps.completesChessMerge(s.id);
        const base = gd.baseIdOf(s.id);
        // §37.35: before the level-up, a new member of the opening strategy's core bond is bought like a merge
        const bandStep = fillOnly && !merges && !customPolicy && ctx.focus && ctx.focus === bandMain(m, ps)
          && !ctx.owned.bases.has(base) && countFree(ps.hand) >= 3 && (chessRec(m, s.id, ps)?.bonds || []).includes(ctx.focus)
          && !!coreGap(m, ctx.focus, ctx.owned, ps)
          // §37.69: the 杰西卡 seat's member before the level-up only with the level-up's funds kept
          && !(pagerPlan(m, ps, ctx.owned) && ps.funds - price < plannedLevelFunds(m, ps));
        if (freeSlot(ps.hand) < 0 || (mergesOnly && !merges && !bandStep)) return;
        const core = customPolicy && policy.core(m, ps, s.id);
        if (customPolicy) {
          if (fillOnly && !merges && policy.canLevel(m, ps)) return;
          const target = policy.target(m, ps, s.id);
          const hasElite = ps.allChess().some(p => gd.baseIdOf(p.id) === base && gd.isGolden(p.id));
          if (!gd.isGolden(s.id) && (hasElite || (target?.copies === 1 && ctx.owned.bases.has(base)))) return;
          // [ASSUMED] Delay a healthy optional merge only for a concrete, affordable upgrade.
          // A planned upgrade is performed above before the third copy is purchased.
          if (merges && !core && deferPolicyMerge(m, ps, price, policy)) return;
          if (fillOnly && !core && policy.canLevel(m, ps)
            && (!merges || ps.funds >= Math.max(0, ps.shop.upgradePrice) + price)) return;
        }
        if (boardFull && !merges && ps.funds - price < reserve) return; // banked (坎诺特)
        sc = buyScore(m, ps, s.id, ctx) - price;
        const gearGift = ps._botSurvivalGear && boardFull && !merges && !ctx.owned.bases.has(base)
          ? visibleAcquisitionGear(m, ps, chessRec(m, s.id, ps), ctx) : 0;
        sc += gearGift;
        let gainAsset = 0;
        if (ps._botAcquireGainAsset && !merges && price <= 3 && !ctx.owned.bases.has(base) && countFree(ps.hand) >= 3) {
          const owned = (ctx.gainAsset ??= bestGainAsset(m, ps, ctx) || { score: 0 });
          if (owned.effect) {
            const score = visibleGainTraitScore(gd, ps, ctx, s.id, owned.effect, true);
            if (score >= 5 && score > owned.score) gainAsset = Math.min(10, 2 * (score - owned.score));
          }
        }
        sc += gainAsset;
        // §35.63: a missing member of the focus core bond is bought even when one swap does not raise the lineup yet,
        // while the bench keeps room for it and the members a later swap withdraws (3 free hand slots)
        const coreStep = !ctx.owned.bases.has(base) && countFree(ps.hand) >= 3 && (chessRec(m, s.id, ps)?.bonds || []).includes(ctx.focus)
          && !!coreGap(m, ctx.focus, ctx.owned, ps);
        const completingRoster = countFree(ps.hand) >= 3 && naturalBondPurchase(m, ps, base, ctx);
        const benchEngine = !fillOnly && boardFull ? survivalBenchPurchaseGain(m, ps, s.id, price, ctx) : 0;
        const reserveValue = ps._botYanChenReserve && !fillOnly && boardFull && !ctx.owned.bases.has(base)
          && countFree(ps.hand) >= 2 && ctx.roles.blockers >= 2
          && (m.lastResults.get(ps.playerId)?.leaked || []).filter(leak => leak && leak.counted !== false).length <= 2
          ? yanChenBossValue(m, ps, chessRec(m, s.id, ps), ctx.assault) : 0;
        sc += benchEngine * 5 + reserveValue;
        if (boardFull && !merges && !planBuyTarget(m, ps, s.id) && !coreStep && !completingRoster && !benchEngine && !reserveValue
          && !gainAsset) {
          if (!ctx.copies.get(base)) {
            // with a full board a new operator must improve the lineup
            if (!cur) {
              if (!memo || memo.key !== ownKey) memo = { key: ownKey, cur: chooseLineup(m, ps, ctx) };
              cur = memo.cur;
            }
            const gain = lineupGain(m, ps, s.id, ctx, cur);
            if (gain <= 2 && gearGift < 4 && !core) return;
            sc += Math.min(15, gain * 0.5);
          } else if (gd.isGolden(s.id) || (!ctx.keep.has(base) && !(ctx.pairs < MAX_PAIRS && (chessRec(m, s.id, ps)?.tier ?? 6) <= 3 && countFree(ps.hand) >= 3))) {
            // a second copy of a non-keeper with no bench room for another pair is clutter, sold later at a loss
            return;
          }
        }
        if (!boardFull) sc += 8;
      } else {
        if (fillOnly) return;
        const requested = planItemWanted(m, ps, s.id);
        // §37.39 [ASSUMED]: shop equipment only when it completes an equipment merge (or an advisor asks for it). Bots used
        // to buy almost every item the shop showed once a carrier had room (8.4 on the board at R13, 2–4 funds a round from
        // R10); as refreshes those funds buy more — 5–6 → 6–8 refreshes a round in R11–R14, merges 4.6 → 5.4 a game, board
        // elites at R14 3.3 → 3.8 (职业队 forced), and more wins on every 终极 bench. Tier ≥ 4 items only was no better.
        // Equipment from 机变 cards, rewards and strategies is still taken and equipped; a custom policy (伊奥莱塔's
        // strategy bots) keeps its own equipment rule. §37.41: the elite items, the dolls and the bond item of a focus whose
        // top tier needs 缪尔赛思 are bought too (shopItemWanted).
        const wanted = !customPolicy && shopItemWanted(m, ps, s.id, ctx);
        if (!customPolicy && !requested && !wanted && !ps.completesItemMerge(s.id)) return;
        if (requested && !wanted && !ps.completesItemMerge(s.id) && !planItemRoom(m, ps, s)) return;
        if (customPolicy && (policy.canLevel(m, ps) || (canRefresh && freeSlot(ps.hand) >= 0
          && policy.searchTargets(m, ps).some(t => ps.funds >= refreshCost
            + ps.priceOf({ kind: 'chess', id: t.base, basePrice: gd.chessPrice(t.base) }))))) return;
        if (!canUseItem(m, ps, { id: s.id })) return;
        if (ps.handSlot('item') < 0) return;
        if (ps.funds - price < reserve && !ps.completesItemMerge(s.id)) return;
        const carriers = [...ps.board.values()].filter((p) => p.kind === 'chess' && slotFree(m, ps, p, gd.item(s.id))).length;
        if (!carriers && !requested) return;
        sc = 6 + (gd.tierOf(s.id) || 1) * 3 - price + (ps.completesItemMerge(s.id) ? 10 : 0) + (requested ? 24 : 0) + (wanted ? WANTED_ITEM : 0);
        if (wanted) wantedSlots.add(i);
      }
      const merges = s.kind === 'chess' && ps.completesChessMerge(s.id)
        && (!customPolicy || policy.core(m, ps, s.id));
      const mergeFirst = !!policy && merges !== bestMerges;
      const betterScore = sc > bestS + 1e-9 || (best >= 0 && Math.abs(sc - bestS) <= 1e-9 && price < bestPrice);
      if (mergeFirst ? merges : betterScore) { bestS = sc; best = i; bestMerges = merges; bestPrice = price; }
    });
    // leftover funds are lost at prep end: reroll while a purchase stays affordable (a band that keeps them: down to its
    // reserve — a free refresh is always taken)
    // a full board buys only what improves it (merge progress, a lineup upgrade), and only when it is worth more than
    // the refreshes its price would pay for (each may show the third copy of a held pair, refreshValue)
    let buy = best >= 0 && bestS >= (boardFull ? BUY_FULL_MIN : 3);
    if (buy && boardFull && canRefresh && !bestMerges && !wantedSlots.has(best)) {
      const price = Math.max(1, ps.priceOf(ps.shop.slots[best]));
      const budget = ps._botAffordableRefreshValue ? { afterRoll: ps.funds - refreshCost, reserve } : null;
      if (bestS < refreshValue(m, ps, ctx, budget) * price / Math.max(1, refreshCost)) buy = false;
    }
    if (!buy && !fillOnly && !customPolicy && boardFull && ps._botCoreFinishingPurchase
      && ps._botCoreFinishPreviewRound !== m.round) {
      const chosen = (cur || chooseLineup(m, ps, ctx)).set;
      if (yield* tryCoreFinishingPurchase(m, ps, ctx, chosen, reserve)) {
        memo = null;
        continue;
      }
    }
    const latePreview = ps._botSurvivalPurchasePreview && m.round >= 10 && ps.lp <= gd.lpCapPerRound * 2;
    const transitionRecruit = ps._botTransitionRecruit && !Object.entries(ps.bonds).some(([id, bond]) =>
      bond.active && gd.bond(id)?.isCore && bond.tier >= (gd.bond(id).thresholds?.length || 2));
    const eligibleRecruit = (ps._botMidgamePressureRecruit || ps._botUpcomingCleanRecruit || transitionRecruit
      || ps._botRelayCleanPurchase) && ps.shop.slots.some(slot =>
      slot?.kind === 'chess' && !slot.sold && ps.priceOf(slot) <= ps.funds - reserve
      && !ctx.owned.bases.has(gd.baseIdOf(slot.id)));
    const proactiveRecruit = (ps._botUpcomingCleanRecruit || transitionRecruit) && eligibleRecruit;
    const cleanRelay = ps._botRelayCleanPurchase && eligibleRecruit;
    const combatPreview = cleanRelay || proactiveRecruit || ((eligibleRecruit || (ps._botPreviewPressureRecruit && m.round >= 7 && m.round <= 9))
      && (m.lastResults.get(ps.playerId)?.leaked || []).filter(leak => leak && leak.counted !== false).length >= 3);
    const confirmedBridge = ps._botVisibleBridgePurchase === 'confirmed';
    const lethalRecruit = ps._botReviewLethalShopRecruit && !buy && ps.shop.slots.some(slot => slot?.kind === 'chess'
      && !slot.sold && !ctx.owned.bases.has(gd.baseIdOf(slot.id)) && ps.priceOf(slot) <= ps.funds - reserve);
    const bridgePreview = ps._botVisibleBridgePurchase && (!confirmedBridge || !buy)
      && m.round >= 5 && m.round <= 8 && !ps.bonds[ctx.focus]?.active
      && !ps.shop.slots.some(slot => slot?.kind === 'chess' && !slot.sold && ps.priceOf(slot) <= ps.funds && ps.completesChessMerge(slot.id));
    if ((latePreview || combatPreview || bridgePreview || lethalRecruit) && !fillOnly && !policy && boardFull
      && m.round < gd.bossRound && !bestMerges
      && ps._botPurchasePreviewRound !== m.round) {
      ps._botPurchasePreviewRound = m.round;
      if (lethalRecruit) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.lethalShopReviewed = true;
        ps._botBudget = budget;
      }
      if (ps._botRetryRelayFreeRefresh && ps._botRelayRetryRound === m.round) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.relayFreeRefreshAttempted = true;
        ps._botBudget = budget;
      }
      const bridge = bridgePreview ? visibleSurvivalBridge(m, ps, ctx.focus, ps.shop.slots.filter(slot => slot?.kind === 'chess' && !slot.sold)) : null;
      const cleanBridge = bridge && ps._botBridgeCleanPurchase;
      const minimumGain = cleanRelay ? 1 : proactiveRecruit ? 3 : cleanBridge ? 1 : 2;
      const seat = cleanRelay || (confirmedBridge && cleanBridge) || lethalRecruit ? Object.assign(Object.create(ps), {
        _botKeepRecruitForecast: true, _botRecruitPrepProjection: true, _botRecruitExactWave: true,
        _botRepeatRelayFallback: !!ps._botConfirmRelayFallback && !buy,
        _botRepeatRelayClean: !!ps._botConfirmRelayClean || !!(confirmedBridge && cleanBridge),
        _botLethalShopRecruit: !!lethalRecruit,
      }) : ps;
      const forecast = !bridgePreview || bridge ? yield* previewCombatPurchase(m, seat, ctx, reserve, minimumGain, bridge) : null;
      if (cleanRelay && seat._botRelayOwnedGearTrial) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.relayOwnedGear = seat._botRelayOwnedGearTrial;
        ps._botBudget = budget;
      }
      const needsClean = cleanRelay || cleanBridge || ps._botCleanForecastRecruit || (proactiveRecruit && !transitionRecruit);
      // [ASSUMED] A cheap known card can reduce pressure even when
      // this seat cannot join the relay. Only spend the tail budget.
      const fallbackRelayRecruit = ps._botRelayFallbackRecruit && !buy && cleanRelay && forecast?.after > 0
        && forecast.after < gd.lpCapPerRound && forecast.before - forecast.after >= 4
        && ps.priceOf(ps.shop.slots[forecast.index]) <= 3 && !forecast.repeated?.reject;
      if (forecast?.repeated?.reject) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        const key = forecast.after === 0 ? 'cleanRecruitReview' : 'relayFallbackReview';
        budget[key] = { id: ps.shop.slots[forecast.index].id, before: forecast.before,
          after: forecast.after, repeated: forecast.repeated };
        ps._botBudget = budget;
      }
      const currentBoard = ps._botCheckRelayCurrentBoard && forecast?.after === 0 && !forecast.repeated?.reject
        ? [...ps.board].flatMap(([key, piece]) => piece.kind === 'chess' ? [[key, piece.uid, pieceDir(piece)]] : []) : [];
      // [ASSUMED] Keep the prior formation as a candidate if the legal
      // board already clears this wave without the unplanned purchase.
      const keepBoard = currentBoard.length >= ps.deployCap
        && (yield* publicBoardLeaks(m, seat, ps.board, null, true)) === 0;
      if (keepBoard) {
        ps._botPreviousCleanLayout = { round: m.round, positions: currentBoard };
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.savedClearBoard = true;
        ps._botBudget = budget;
      } else if (forecast && !forecast.repeated?.reject && (!needsClean || forecast.after === 0 || fallbackRelayRecruit)) {
        const id = ps.shop.slots[forecast.index].id;
        if (!buyOffer(m, ps, forecast.index)) return;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.previewPurchase = { id, before: forecast.before, after: forecast.after,
          ...(bridge && { bridge: true }), ...(fallbackRelayRecruit && { relayFallback: true }),
          ...(lethalRecruit && { lethalShop: true }),
          ...(forecast.repeated && { repeated: forecast.repeated }) };
        if (combatPreview || bridge || lethalRecruit) {
          const base = gd.baseIdOf(id);
          const recruit = forecast.positions && ps.allChess().find(piece => gd.baseIdOf(piece.id) === base);
          const positions = recruit ? forecast.positions.map(([key, uid, dir]) =>
            [key, uid === Number.MIN_SAFE_INTEGER ? recruit.uid : uid, dir]) : null;
          ps._botPreparedRecruit = { round: m.round, base, ...(bridge && { bridge }), ...(positions && { positions }) };
        }
        ps._botBudget = budget;
        continue;
      }
      if (!buy && cleanRelay && ps._botRelayRecruitPair && !keepBoard) {
        const pair = yield* previewRelayRecruitPair(m, seat, ctx, reserve, forecast);
        if (pair && commitRelayRecruitPair(m, ps, pair, reserve)) continue;
      }
    }
    if (buy) {
      const bought = ps.shop.slots[best];
      if (bestMerges && boardFull && (ps._botSurvivalPromotion || ps._botMergeRewardOnPressure || ps._botEarlyTierFourMerge)) {
        levelBeforePromotion(m, ps, bought);
      }
      if (!buyOffer(m, ps, best)) return;
      // §37.41: a doll is destroyed at once (equipping consumes it), so it never holds a hand slot through the prep
      if (bought?.kind === 'item' && dollItem(m, ps, bought.id)) {
        const piece = ps.itemCards().find((p) => p && p.kind === 'item' && p.id === bought.id);
        const target = piece && itemTarget(m, ps, piece, context(m, ps));
        if (target) tryDo(() => ps.equip(piece.uid, target.uid));
      }
      continue;
    }
    if (!customPolicy && !fillOnly && boardFull && ps._botReviewContactMedicPurchase
      && (yield* reviewContactMedicPurchase(m, ps, ctx, reserve))) {
      memo = null;
      continue;
    }
    if (!customPolicy && !fillOnly && boardFull && ps._botHiddenGatePurchase
      && (yield* previewHiddenGateRecruit(m, ps, ctx, reserve))) {
      memo = null;
      continue;
    }
    if (!customPolicy && !fillOnly && ps._botHiddenSoloMedicPurchase
      && (yield* previewSoloBossMedicPurchase(m, ps, ctx, reserve))) continue;
    // §37.35 [ASSUMED] 职业队: the refreshes the opening strategy rigs toward its core bond (杜遥夜's first two, 佩佩's after a
    // 2 / 4 / 6 level-up) come before the level-up spends the funds, while a missing member can still come and be bought
    const bandRefresh = fillOnly && !customPolicy && ctx.focus && ctx.focus === bandMain(m, ps)
      && ps.funds >= refreshCost + minPrice && bandRefreshGain(m, ps, ctx.focus, { sure: true }) >= 1
      && !!coreGap(m, ctx.focus, ctx.owned, ps) && [...planningPool(m, ps).entries].some(([id, e]) => e.left > 0 && e.tier <= ps.shop.level
        && !ctx.owned.bases.has(id) && (m.gd.chess(id)?.bonds || []).includes(ctx.focus));
    if (bandRefresh) {
      if (!tryDo(() => ps.refresh())) return;
      continue;
    }
    // §37.69: the 杰西卡 seat's extra refreshes before the level-up; a missing member it could not buy is not refreshed
    // away (maybeFreeze keeps it for the next round)
    if (fillOnly && !customPolicy && pagerRefresh(m, ps)) continue;
    if (!customPolicy && pagerShowsMissing(m, ps)) return;
    if (ps._botDeferGainCommand && !customPolicy && !fillOnly
      && commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_trigger_garr_event')
      && botUseCommand(m, ps, false, { afterShopping: true })) continue;
    if (ps._botBudgetHighTierRefresh && !customPolicy && !fillOnly && !ps.shop.frozen && refreshCost > 0
      && commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_refresh_shop_high_tier')
      && botUseCommand(m, ps, false, { afterShopping: true })) continue;
    if (!fillOnly && !customPolicy && boardFull && ps._botHiddenDamageTail) {
      const gear = visibleHiddenDamageOffer(m, ps, reserve);
      if (gear) {
        ps._botHiddenTailOfferRound = m.round;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.hiddenTailGearOffer = { id: gear.id, price: ps.priceOf(gear) };
        ps._botBudget = budget;
        return;
      }
    }
    if (canRefresh) {
      // Manual g.refresh cancels freezing and replaces its cards. §37.71: save an unaffordable explicit plan target first.
      if (ps.shop.slots.some(s => s && !s.sold && s.kind === 'chess'
        && planBuyTarget(m, ps, s.id) && ps.priceOf(s) > ps.funds)) { maybeFreeze(m, ps); return; }
      if (!tryDo(() => ps.refresh())) return;
      if (ps._botRetryRelayFreeRefresh && refreshCost === 0 && ps._botPurchasePreviewRound === m.round
        && ps._botRelayRetryRound !== m.round && ps._botPreparedRecruit?.round !== m.round) {
        // [ASSUMED] Recheck the cards actually revealed by the free
        // refresh. The unchanged next action uses the same budget.
        ps._botRelayRetryRound = m.round;
        ps._botPurchasePreviewRound = null;
      }
      refreshes++;
      continue;
    }
    return;
  }
}

// [ASSUMED] When the board held last round and both actions fit this prep,
// level before a visible promotion to improve its reward without postponing it.
function levelBeforePromotion(m, ps, slot) {
  const level = ps.shop.level;
  // [ASSUMED] A shown merge can use tier four even when a speculative
  // refresh would be too expensive. Count the reward's actual tier change.
  const gd = ps.gd || m.gd;
  const earlyReward = ps._botEarlyTierFourMerge && m.round === 6 && level === 3 ? gd.rewardOffer() : null;
  const earlyTierFour = earlyReward && level + earlyReward.tierOffset < earlyReward.maxTier
    && m.lastResults.get(ps.playerId)?.perfect === true;
  const target = earlyTierFour ? 4 : LEVEL_TARGET[Math.min(m.round, LEVEL_TARGET.length - 1)];
  if (m.round < 3 || m.round > 10 || level < 2 || level >= target || level >= (ps.gd || m.gd).maxShopLevel) return;
  if (!m.wave || m.round >= m.gd.bossRound || ps.offers.length
    || (!ps._botCombatFirst && ps.lp <= (ps.gd || m.gd).lpCapPerRound)) return;
  const last = m.lastResults?.get(ps.playerId);
  if (!last) return;
  const clean = last.perfect !== false && !last.leaked?.some(l => l && l.counted !== false);
  if (!clean) {
    if (!ps._botMergeRewardOnPressure) return;
    const reward = gd.rewardOffer();
    if (level + reward.tierOffset >= reward.maxTier) return;
  }
  const remaining = ps.funds - Math.max(0, ps.shop.upgradePrice) - ps.priceOf(slot) - fundsReserve(m, ps);
  if (remaining < 0) return;
  if (ps._botKeepRecruitFundsForMerge) {
    const refresh = ps.shop.freeRefreshes > 0 ? 0 : (ps.gd || m.gd).refreshPrice;
    // [ASSUMED] Preserve a refresh and a regular low-tier recruit after
    // the paid level and proven merge so the rest of the roster can improve.
    if (remaining < refresh + 2) return;
  }
  if (!tryDo(() => ps.levelUp())) return;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.levelBeforePromotion = { from: level, to: ps.shop.level, id: slot.id };
  ps._botBudget = budget;
}

/**
 * §35.13–§35.14, §37.71 [ASSUMED]: before legacy's spendDown, the plan's own purchase requests with the funds left after
 * the buy loop — an item it asks for (items.buy, with room: planItemRoom), an explicit target (planBuyTarget) with a free
 * hand slot, both above fundsReserve; with economy.freezeSearch a refresh to look for an absent target it could not pay
 * after the refresh (canFreezeSearch, within the prep's maxRefreshes). Nothing else: a plan without these fields spends
 * nothing here, and the banks of §35.13 (spare operators bought for their sale value) are gone. 16 actions at most.
 * The ordinary buy/refresh primitives (same handlers as g.*), preserving shared pool accounting.
 */
/**
 * §37.71 [ASSUMED]: a hand slot for a piece the plan protects when no operator can go (a plan's items.keep fills the hand
 * with unequipped items): the cheapest hand item of price ≤ 2 the plan does not keep is destroyed — never a 突变细胞, and
 * on a bot's own seat only (a human's items under AI 托管 are theirs, like freeHandSlot). The §35.14 room step's last
 * resort, for plan seats alone.
 */
function planItemRoomFor(m, ps) {
  if (!ps.isBot || ps.autoplay || ps.equipHand) return false;
  const gd = ps.gd || m.gd;
  const kept = planOf(m, ps).items?.keep;
  const junk = ps.hand.filter((q) => q && q.kind === 'item' && !isMutationCell(gd, q.id) && !planContains(m, kept, q.id)
    && (gd.item(q.id)?.price ?? Infinity) <= 2)
    .sort((a, b) => gd.item(a.id).price - gd.item(b.id).price || a.uid - b.uid)[0];
  // (the freed slot may pull a temp piece in at once: callers recheck where their piece is)
  return !!junk && tryDo(() => ps.destroy(junk.uid));
}

/** §37.71: buy an explicit plan target (planBuyTarget) the shop shows, with a free hand slot, above fundsReserve. */
function planTargetBuy(m, ps) {
  if (freeSlot(ps.hand) < 0) return false;
  const reserve = fundsReserve(m, ps);
  const i = ps.shop.slots.findIndex(s => s && !s.sold && s.kind === 'chess' && planBuyTarget(m, ps, s.id) && ps.priceOf(s) <= ps.funds - reserve);
  if (i < 0 || !buyOffer(m, ps, i)) return false;
  takeOffers(m, ps);
  return true;
}

export function* planSpendSteps(m, ps) {
  const plan = planOf(m, ps);
  if (!plan.items?.buy?.length && !plan.buy?.length && !plan.economy?.freezeSearch) return;
  advisorPrepState(m, ps);
  const reserve = fundsReserve(m, ps);
  for (let guard = 0; guard < 16; guard++) {
    if (guard) yield;
    const item = ps.shop.slots.findIndex(s => s && !s.sold && s.kind === 'item' && planItemWanted(m, ps, s.id)
      && ps.priceOf(s) <= ps.funds - reserve && planItemRoom(m, ps, s));
    if (item >= 0) {
      if (!buyOffer(m, ps, item)) return;
      continue;
    }
    if (planTargetBuy(m, ps)) continue;
    // Official draws require remaining eligible stock. Use effective prices, including free/discounted operators.
    const eligible = [...planningPool(m, ps).entries].filter(([, e]) => e.left > 0 && e.tier <= ps.shop.level).map(([id]) => id);
    if (!ps._botPublicReinforcements) eligible.push(...(ps.diyRollEntries() || []).map(([id]) => id));
    if (!canFreezeSearch(m, ps, eligible) || !tryDo(() => ps.refresh())) return;
    takeOffers(m, ps);
  }
}

/**
 * §37.37 [ASSUMED] Final Assault lineups: a strong bench piece (tier 4+ or an elite) in place of the deployed piece whose loss
 * costs the least lineup score, at most FA_LINEUPS of them (the best swaps first). They join the boss rehearsal, which keeps
 * the one that deals the most leader damage — the default lineup unless one deals more.
 */
const FA_LINEUPS = 2;
function faLineups(m, ps, ctx, chosen) {
  if (m.wave || m.round !== m.gd.bossRound) return [];
  const gd = ps.gd || m.gd;
  const inSet = new Set(chosen.map((p) => p.uid));
  const bench = ps.allChess().filter((p) => !inSet.has(p.uid) && ps.find(p.uid)?.area !== 'board'
    && ((chessRec(m, p.id, ps)?.tier || 0) >= 4 || gd.isGolden(p.id)));
  const core = ctx.lockedCore ? lineupBonds(m, ps, chosen)[ctx.lockedCore] : null;
  return benchSwaps(m, ps, ctx, chosen, bench)
    .filter(({ set }) => preservesDedicatedCore(m, ps, ctx.lockedCore, core, set)).slice(0, FA_LINEUPS);
}

/**
 * Single swaps into `chosen`: each `bench` piece (one per `key`) in place of the deployed chess whose loss costs the
 * least lineup score, the best swaps first. `skipSame`: never in place of a deployed piece with the same key (a twin
 * copy: the same lineup again).
 */
function benchSwaps(m, ps, ctx, chosen, bench, key = (q) => q.id, skipSame = false) {
  const cands = [];
  const seenIn = new Set();
  for (const q of bench) {
    if (seenIn.has(key(q))) continue;
    seenIn.add(key(q));
    let best = null;
    for (let i = 0; i < chosen.length; i++) {
      if (chosen[i].kind !== 'chess' || (skipSame && key(chosen[i]) === key(q))) continue;
      const trial = chosen.slice();
      trial[i] = q;
      const sc = lineupScore(m, ps, trial, ctx);
      if (!best || sc > best.s) best = { s: sc, set: trial, outUid: chosen[i].uid, inPiece: q };
    }
    if (best) cands.push(best);
  }
  return cands.sort((a, b) => b.s - a.s || a.inPiece.uid - b.inPiece.uid);
}

/**
 * The lineups among `sets` that differ from `chosen` and from each other (by `sig`: the pieces, by default): the
 * lineup, the pieces it brings in, and (deployed uid, incoming uid) pairs (plan.swaps).
 * @returns {{ set: object[], ins: object[], swaps: [number, number][] }[]}
 */
function lineupDiffs(chosen, sets, sig = (set) => set.map((p) => p.uid).sort((a, b) => a - b).join(',')) {
  const inSet = new Set(chosen.map((p) => p.uid));
  const seen = new Set([sig(chosen)]);
  const out = [];
  for (const set of sets) {
    if (seen.has(sig(set))) continue;
    seen.add(sig(set));
    const inNew = new Set(set.map((p) => p.uid));
    const outs = chosen.filter((p) => !inNew.has(p.uid)), ins = set.filter((p) => !inSet.has(p.uid));
    out.push({ set, ins, swaps: outs.slice(0, ins.length).map((o, i) => [o.uid, ins[i].uid]) });
  }
  return out;
}

// [ASSUMED] A stronger attack skill against the disclosed wave can justify
// reviewing an owned reserve while every active alliance keeps its tier.
function damageReserveReplacement(m, ps, chosen, ctx, legalSwap = null, allowStackSupport = false) {
  const active = lineupBonds(m, ps, chosen);
  const deployed = new Map(chosen.map(piece => [piece.uid, piece]));
  const output = piece => {
    const rec = chessRec(m, piece.id, ps);
    if (!rec || isHealer(rec) || rec.profession === 'TANK') return null;
    if (rec.attackKind === 'none') return allowStackSupport ? 0 : null;
    return visibleOperatorDamageValue(ps, rec, ctx.model);
  };
  const reserve = ps.allChess().filter(piece => !deployed.has(piece.uid) && output(piece) > 0);
  const best = benchSwaps(m, ps, ctx, chosen, reserve, undefined, true).find(row => {
    if (legalSwap && !legalSwap(row)) return false;
    const score = output(deployed.get(row.outUid));
    if (score == null || !(output(row.inPiece) > score + 1)) return false;
    const bonds = lineupBonds(m, ps, row.set);
    return Object.entries(active).every(([id, bond]) => !bond.active || bonds[id]?.tier >= bond.tier)
      && preservesDedicatedCore(m, ps, ctx.lockedCore, active[ctx.lockedCore], row.set);
  });
  return best ? lineupDiffs(chosen, [best.set])[0] : null;
}

// [ASSUMED] A reserve can replace a ranged damage dealer on the same high
// ground without lowering the current core or requiring another layout.
function contactDamageReserve(m, ps, chosen, ctx, reference) {
  const map = ps.deployMap();
  const alternative = damageReserveReplacement(m, ps, chosen, ctx, row => {
    const key = reference.get(row.outUid);
    if (map.get(key) !== 'ranged' || !ps._legal(row.inPiece, ...parseKey(key))) return false;
    if (!ps._botLateDamageReserve) return true;
    if (reference.summonMoves?.some(move => move.ownerUid === row.outUid)) return false;
    const rec = rangeRec(ps, chessRec(m, row.inPiece.id, ps));
    const [r, c] = parseKey(key);
    return rangeTiles(rec, r, c, planDir(reference, row.outUid)).some(tile => (ctx.model.index.get(tile) || [])
      .some(([index]) => !ctx.model.routes[index].fly || hitsFly(rec)));
  }, ps._botLateDamageReserve);
  if (!alternative) return null;
  const [out, incoming] = alternative.swaps[0];
  const outgoing = chosen.find(piece => piece.uid === out);
  const recruit = alternative.ins.find(piece => piece.uid === incoming);
  return reserveContactPlan(reference, alternative.set, outgoing, recruit, reference.get(out), planDir(reference, out));
}

function lowerCoreTierAlternative(m, ps, chosen, ctx) {
  const core = ctx.lockedCore;
  const current = lineupBonds(m, ps, chosen);
  if (!(current[core]?.tier > 1)) return null;
  const gd = ps.gd || m.gd;
  const ids = new Set(chosen.map(piece => piece.uid));
  const reserves = ps.allChess().filter(piece => !ids.has(piece.uid) && !pieceBonds(gd, piece, m.rules).includes(core));
  const comparison = { ...ctx, tryLowerCoreTier: true };
  let best = null;
  let value = -Infinity;
  for (const outgoing of chosen) {
    if (!pieceBonds(gd, outgoing, m.rules).includes(core)) continue;
    for (const incoming of reserves) {
      const set = chosen.map(piece => piece === outgoing ? incoming : piece);
      const next = lineupBonds(m, ps, set);
      if (!next[core]?.active || next[core].tier >= current[core].tier) continue;
      const added = Object.entries(next).some(([id, bond]) => bond.active && !current[id]?.active
        && !gd.bond(id)?.isCore && !['miraShip', 'visiShip', 'investShip'].includes(id));
      if (!added) continue;
      const score = lineupScore(m, ps, set, comparison);
      if (score > value) { best = set; value = score; }
    }
  }
  return best && lineupDiffs(chosen, [best])[0];
}

// [ASSUMED] A nearly equivalent owned reserve can give the passive a
// useful additional tier. Keep every current alliance tier and let the
// public wave comparison decide if the swap is worth deploying.
function passiveTierLineup(m, ps, chosen, ctx, amount, guaranteed) {
  const gd = ps.gd || m.gd;
  const current = lineupBonds(m, ps, chosen);
  const relevant = id => gd.bond(id)?.isCore || id === ctx.focus
    || Object.keys(gd.bond(id)?.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key));
  const layers = (set, bonds) => {
    const gains = projectedTierBandLayers(set, amount, id => gd.tierOf(id),
      piece => pieceBonds(gd, piece, m.rules), guaranteed);
    let value = 0;
    for (const [id, gain] of gains) {
      if (bonds[id]?.active && relevant(id)) value += layerGainRoom(bonds[id].layers, Math.floor(gain));
    }
    return value;
  };
  const deployed = new Set(chosen.map(piece => piece.uid));
  const baseline = layers(chosen, current);
  const minimum = lineupScore(m, ps, chosen, ctx) - 8;
  let best = null;
  let bestValue = baseline;
  for (const incoming of ps.allChess()) {
    if (deployed.has(incoming.uid)) continue;
    for (const outgoing of chosen) {
      if (gd.tierOf(incoming.id) === gd.tierOf(outgoing.id)) continue;
      const set = chosen.map(piece => piece === outgoing ? incoming : piece);
      const bonds = lineupBonds(m, ps, set);
      if (Object.entries(current).some(([id, bond]) => bond.active && (bonds[id]?.tier ?? 0) < bond.tier)) continue;
      const value = layers(set, bonds);
      if (value <= bestValue || lineupScore(m, ps, set, ctx) < minimum) continue;
      best = set;
      bestValue = value;
    }
  }
  return best;
}

// [ASSUMED] Damage-per-second alone misses enemies whose rules count hits.
// Use direct preview enemies and one publicly documented death spawn.
function visibleHitDemand(gd, enemyKey, count) {
  const enemy = gd.enemy(enemyKey);
  const child = gd.enemy(enemy?.talents?.bbStr?.['DeadSpawn.enemy_key']);
  const childCount = (enemy?.talents?.bb?.['DeadSpawn.cnt_add'] || 0) < 0
    ? 1 : Math.max(0, enemy?.talents?.bb?.['DeadSpawn.cnt'] || 0);
  let hits = 0;
  let artsHits = 0;
  for (const [target, amount] of [[enemy, count], [child, count * childCount]]) {
    if (!(amount > 0)) continue;
    const need = target?.abilities?.map(row => row.text?.match(/需要(\d+)次(法术或真实)?伤害击倒/)).find(Boolean);
    if (!need) continue;
    const total = amount * Number(need[1]);
    hits += total;
    if (need[2]) artsHits += total;
  }
  return { hits, artsHits };
}

function visibleHitRate(ps, rec) {
  const boardRecord = ps.fieldRecord?.(rec) || rec;
  const skill = loadoutRecord(boardRecord, resolveRecordLoadout(boardRecord, ps.loadoutFor?.(rec))).skill;
  const multi = Number(skill?.desc?.match(/(\d+)连(?:击|射)/)?.[1]) || 1;
  const share = skill?.duration > 0 ? Math.min(0.6, skill.duration / (skill.duration + (skill.spCost || 0))) : 0;
  return faAttackRate(rec.stats || {}, 0, 0, 0, 1) * (1 + (multi - 1) * share);
}

function hitCountLineup(m, ps, chosen, ctx) {
  const owned = ps.allChess();
  if (owned.length <= chosen.length) return null;
  const gd = ps.gd || m.gd;
  let hits = 0;
  let artsHits = 0;
  for (const spawn of visibleWave(m, ps).spawns) {
    const demand = visibleHitDemand(gd, spawn.enemyKey, spawn.count);
    hits += demand.hits;
    artsHits += demand.artsHits;
  }
  if (hits < 20) return null;
  const current = lineupBonds(m, ps, chosen);
  const minimum = lineupScore(m, ps, chosen, ctx) - 8;
  const attackRate = piece => {
    const rec = chessRec(m, piece.id, ps);
    if (!rec || isHealer(rec) || rec.attackKind === 'none') return 0;
    const attacks = visibleHitRate(ps, rec);
    const properType = rec.dmgType === 'arts' || rec.dmgType === 'true';
    return attacks * (properType ? 1 : (hits - artsHits) / hits);
  };
  const rates = new Map(owned.map(piece => [piece.uid, attackRate(piece)]));
  let best = null;
  let gain = 0.15;
  for (const incoming of owned) {
    if (chosen.includes(incoming)) continue;
    for (const outgoing of chosen) {
      const edge = rates.get(incoming.uid) - rates.get(outgoing.uid);
      if (edge <= gain) continue;
      const set = chosen.map(piece => piece === outgoing ? incoming : piece);
      const bonds = lineupBonds(m, ps, set);
      if (Object.entries(current).some(([id, bond]) => bond.active && (bonds[id]?.tier ?? 0) < bond.tier)
        || lineupScore(m, ps, set, ctx) < minimum) continue;
      gain = edge;
      best = { set, incoming, outgoing, hits, artsHits };
    }
  }
  return best;
}

// [ASSUMED] In a hit-count wave, compare a turn that keeps the fast
// firing tile and the rest of the lineup. Child positions are estimates
// along the parent route and are only tested in the public rehearsal.
function hitCountRouteFacing(m, ps, chosen, reference, model, {
  armor = !!ps._botArmorHitFacing, demand = armor ? 3 : 20,
} = {}) {
  const pressured = model.routes.filter(route => (armor ? route.armorHits : route.hitDemand?.hits) >= demand);
  if (!pressured.length) return null;
  // [ASSUMED] Try taking down initial shields or armour at first contact,
  // so the blocked enemy takes more of the concentrated damage behind it.
  const stops = new Map();
  if (armor) {
    const { occupied } = formationContacts(m, ps, chosen, reference);
    for (const route of pressured) if (!route.fly) {
      stops.set(route, route.tiles.findIndex(tile => {
        const unit = occupied.get(tile);
        return unit && frontlineBlockCount(unit.piece, unit.unit.rec) > 0;
      }));
    }
  }
  let best = null;
  let gain = 0.5;
  for (const piece of chosen) {
    const raw = chessRec(m, piece.id, ps);
    const key = reference.get(piece.uid);
    if (!key || !raw || basePositionClass(raw) !== 'ranged' || isHealer(raw) || raw.attackKind === 'none'
      || (armor && raw.dmgType === 'true') || positionTraitsOf(m, ps, raw, true).length) continue;
    const rec = rangeRec(ps, raw);
    const skill = bossAttackSkill(ps, raw, true);
    const [row, col] = parseKey(key);
    const attackRate = visibleHitRate(ps, raw);
    const score = dir => {
      const basic = new Set(rangeTiles(rec, row, col, dir));
      const active = skill ? new Set(rangeTiles(skill, row, col, dir)) : null;
      const properType = rec.dmgType === 'arts' || rec.dmgType === 'true';
      const value = pressured.reduce((sum, route) => {
        if (route.fly && !hitsFly(rec)) return sum;
        const total = armor ? route.armorHits : route.hitDemand.hits - (properType ? 0 : route.hitDemand.artsHits);
        const stop = stops.get(route) ?? -1;
        const exposure = route.tiles.reduce((count, tile, index) => count + (stop >= 0 && index > stop ? 0
          : leaderRangeFraction(basic, active, skill?.uptime || 0, [tile])), 0);
        return sum + Math.min(3, total / demand) * route.tileTime * exposure;
      }, 0);
      return value * attackRate;
    };
    const baseValue = score(planDir(reference, piece.uid));
    for (const dir of PLAN_DIRS) {
      const improvement = score(dir) - baseValue;
      if (improvement > gain) { gain = improvement; best = { piece, dir }; }
    }
  }
  if (!best) return null;
  const plan = new LayoutPlan(reference);
  for (const [uid, dir] of reference.dirs) plan.dirs.set(uid, dir);
  plan.dirs.set(best.piece.uid, best.dir);
  return plan;
}

function restoreOwnedFormation(ps, chosen, positions) {
  if (positions?.length !== chosen.length) return null;
  const owned = new Map(ps.allChess().map(piece => [piece.uid, piece]));
  const plan = new LayoutPlan();
  const set = [];
  for (const [key, uid, dir] of positions) {
    const piece = owned.get(uid);
    const occupied = ps.board.get(key);
    if (!piece || (occupied && occupied.kind !== 'chess') || !ps._legal(piece, ...parseKey(key))) return null;
    plan.set(uid, key);
    plan.dirs.set(uid, dir);
    set.push(piece);
  }
  const changed = lineupDiffs(chosen, [set])[0];
  if (changed) {
    plan.lineup = new Set(set.map(piece => piece.uid));
    plan.swaps = changed.swaps;
  }
  return { plan, set, incoming: changed?.ins || [] };
}

function previousCleanFormation(m, ps, chosen) {
  const snapshot = ps._botPreviousCleanLayout;
  return snapshot?.round === m.round ? restoreOwnedFormation(ps, chosen, snapshot.positions) : null;
}

/**
 * §37.62 [ASSUMED] Final Assault lineups re-chosen for damage (round60): chooseLineup once per FA_DAMAGE_WEIGHTS weight
 * W, every unit valued + W × its DPS against the boss field's armour (effDps) / 100 and the lineup without the blocker
 * and solo healer composition terms. A Final Assault seldom leaks (0.4 a solo 终极 game); it is lost to the overtime
 * drain with the leader pool unfinished, while the default lineup keeps 2–5 healers, supports and 1-tier tanks for its
 * bonds and leaves 5- and 6-tier dealers on the bench. Each lineup that differs from the default one is rehearsed
 * (arrangeSteps), and the boss rehearsal keeps the one that deals the most leader damage (§37.61).
 * @returns {{ set: object[], ins: object[], swaps: [number, number][] }[]} the lineup, the pieces it brings in, and
 *   (deployed uid, incoming uid) pairs
 */
const FA_DAMAGE_WEIGHTS = Object.freeze([1, 3]);
export function faDamageLineups(m, ps, chosen, ctx = context(m, ps), allowHidden = false) {
  const bossRound = m.round === m.gd.bossRound || (allowHidden && m.round === m.gd.hiddenRound);
  if (m.wave || !bossRound || !bossWaveOf(m, ps) || !ctx.model) return [];
  const core = ctx.lockedCore ? lineupBonds(m, ps, chosen)[ctx.lockedCore] : null;
  return lineupDiffs(chosen, FA_DAMAGE_WEIGHTS.map((w) => chooseLineup(m, ps, { ...ctx, faDps: w }).set))
    .filter(({ set }) => preservesDedicatedCore(m, ps, ctx.lockedCore, core, set));
}

/**
 * §37.63 [ASSUMED] Co-op lineup alternatives for the normal rounds COOP_ALT_ROUNDS (round61). A seat that leaks nothing
 * lets 联防 clean its teammates' leaks: with the same own leaks (5–10, R7–R10, co-op 终极 1–320) a leaker lost 7.65 LP
 * without such a teammate, 3.27 with one and 0.26 with two — and dying teams had half as many of those seats in R7–R9
 * as surviving ones, with the same economy and boards. So in co-op a lineup that leaks less this round is worth more
 * than in solo (where §37.42's lineups by rehearsal lost), and the layouts of one lineup are saturated (§37.47).
 * chooseLineup runs again per COOP_ALT_WEIGHTS weight W, every unit valued + W × its DPS against the round's armour
 * (effDps) / 100 with the composition terms kept, and the COOP_ALT_SWAPS best single bench swaps (benchSwaps) join
 * them; each lineup that differs from the default one is rehearsed after the usual candidates (arrangeSteps), and the
 * rehearsal keeps the one that leaks least.
 */
const COOP_ALT_WEIGHTS = Object.freeze([1, 3]);
const COOP_ALT_SWAPS = 2;
const COOP_ALT_ROUNDS = Object.freeze([5, 13]);

// [ASSUMED] Try a late owned lineup for the strongest stacked but unlit
// board bond. The public rehearsal still decides whether the swap helps.
function dormantSurvivalLineup(m, ps, chosen, ctx, retainCore = false) {
  const gd = ps.gd || m.gd;
  const boardBonds = set => computeBonds(gd, {
    board: new Map(set.map((piece, i) => [String(i), piece])),
    hand: [], layers: ps.layers, bondCountBonus: ps.bondCountBonus, m: { rules: m.rules },
  });
  const original = retainCore ? boardBonds(chosen) : ps.bonds;
  const core = retainCore && gd.bond(ctx.focus)?.isCore && original[ctx.focus]?.active ? ctx.focus : null;
  if (retainCore && !core) return null;
  const kept = core ? chosen.filter(piece => pieceBonds(gd, piece, m.rules).some(id =>
    id === core || (original[core].harmony > 0 && gd.bond(id)?.activeType === 'MANI'))) : [];
  const unavailable = ps._botOffensiveDormant || retainCore
    ? publicBondUnavailable(m, ps) : id => botBondUnavailable(m, id, ps);
  const ranked = gd.bondIds.filter(id => {
    const b = gd.bond(id);
    return (ps.layers[id] || 0) >= (retainCore ? 1 : 30) && !original[id]?.active && b?.countMode === 'BOARD'
      && !b.countsGoldenOnly && !unavailable(id)
      && (!retainCore || (!b.isCore && Object.keys(b.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key))))
      && (!ps._botOffensiveDormant || b.isCore || Object.keys(b.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key)));
  }).sort((a, b) => ps.layers[b] - ps.layers[a]).slice(0, 3);
  if (!ranked.length) return null;
  const owned = ps.allChess();
  const eligible = new Set(chosen.map(p => p.uid));
  const weight = new Map(owned.map(p => [p.uid, unitBase(m, p, { ...ctx, coopDps: 1 })]));
  for (const id of ranked) {
    const required = Math.max(1, thresholdsOf(gd.bond(id))[0] - (ps.bondCountBonus?.[id] || 0));
    if (!required || required > chosen.length) continue;
    const seen = new Set();
    const members = [];
    const onBoardFirst = (a, b) => Number(eligible.has(b.uid)) - Number(eligible.has(a.uid));
    for (const p of owned.filter(p => pieceBonds(gd, p, m.rules).includes(id))
      .sort((a, b) => (retainCore ? onBoardFirst(a, b) : 0)
        || weight.get(b.uid) - weight.get(a.uid) || onBoardFirst(a, b) || a.uid - b.uid)) {
      const base = gd.baseIdOf(p.id);
      if (seen.has(base)) continue;
      members.push(p);
      seen.add(base);
      if (members.length === required) break;
    }
    if (members.length !== required) continue;
    const set = [...new Set([...members, ...kept, ...chosen])].slice(0, chosen.length);
    const bonds = boardBonds(set);
    if (bonds[id]?.active && (!core || bonds[core]?.tier >= original[core].tier)) return set;
  }
  return null;
}

export function coopAltLineups(m, ps, chosen, ctx = context(m, ps), swapLimit = COOP_ALT_SWAPS) {
  if (m.isSolo || !m.wave || m.round < COOP_ALT_ROUNDS[0] || m.round > COOP_ALT_ROUNDS[1] || !ctx.model) return [];
  const inSet = new Set(chosen.map((p) => p.uid));
  const bench = ps.allChess().filter((p) => !inSet.has(p.uid) && p.kind === 'chess');
  // a piece by its chess and items: a lineup that only trades copies of a pair is the default lineup again
  const kit = (q) => `${q.id}|${(q.items || []).map((it) => it.id).sort().join('+')}`;
  return lineupDiffs(chosen, [
    ...COOP_ALT_WEIGHTS.map((w) => chooseLineup(m, ps, { ...ctx, coopDps: w }).set),
    ...benchSwaps(m, ps, ctx, chosen, bench, kit, true).slice(0, swapLimit).map((c) => c.set),
  ], (set) => set.map(kit).sort().join(','));
}

// [ASSUMED] A normal wave can be easier with two owned side bonds
// activated together, even if either standalone swap scores poorly.
function projectedMinorCombatLineup(m, ps, chosen, ctx, activeCores = []) {
  const gd = ps.gd || m.gd;
  const before = lineupBonds(m, ps, chosen);
  const core = ctx.lockedCore || activeCores.find(([id]) => id === ctx.focus)?.[0] || activeCores[0]?.[0];
  const coreState = core ? before[core] : null;
  const target = coreState?.active ? thresholdsOf(gd.bond(core))[coreState.tier - 1] || 0 : 0;
  const minors = new Map();
  const unavailable = publicBondUnavailable(m, ps);
  for (const id of gd.bondIds) {
    const bond = gd.bond(id);
    if (!bond || bond.isCore || bond.countsGoldenOnly || bond.countMode !== 'BOARD'
      || unavailable(id)) continue;
    const thresholds = thresholdsOf(bond).filter(n => n > 0);
    if (!thresholds.length) continue;
    const offense = Object.keys(bond.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key));
    const max = bond.thresholdTemplate === 'count_threshold_downward' ? bond.maxCount : Infinity;
    const layers = ps.layers[id] || 0;
    minors.set(id, { thresholds, max, offense, value: (offense ? 8 : 5) + Math.min(12, layers / 10) });
  }
  const byBase = new Map();
  const powerCtx = { ...ctx, coopDps: 2, currentWaveOnly: true, ignoreRecurringTraits: true };
  for (const piece of ps.allChess()) {
    const rec = chessRec(m, piece.id, ps);
    if (!rec) continue;
    const base = gd.baseIdOf(piece.id);
    const value = unitBase(m, piece, powerCtx);
    const old = byBase.get(base);
    if (old && old.value >= value) continue;
    byBase.set(base, { base, piece, value, bonds: pieceBonds(gd, piece, m.rules),
      blocks: isBlocker(rec), heals: isHealer(rec) });
  }
  const projection = projectBondLineup([...byBase.values()], { core, target, cap: chosen.length, minors });
  if (!projection || projection.boardBonds.length < 2) return null;
  const set = projection.board.map(id => byBase.get(id).piece);
  if (!preservesDedicatedCore(m, ps, core, coreState, set)) return null;
  const after = lineupBonds(m, ps, set);
  if (activeCores.some(([id, state]) => (after[id]?.tier || 0) < state.tier)) return null;
  const active = projection.boardBonds.filter(id => after[id]?.active);
  return active.length >= 2 && active.some(id => minors.get(id).offense && !before[id]?.active) ? set : null;
}

// [ASSUMED] Use a single held recruit to open an offensive alliance. This
// keeps the current core count and all active core tiers during the transition.
function ownedMinorReplacement(m, ps, chosen, ctx, minimumLayerGain = 0) {
  const gd = ps.gd || m.gd;
  const before = lineupBonds(m, ps, chosen);
  const focus = ctx.lockedCore || ctx.focus;
  const core = gd.bond(focus);
  if (!minimumLayerGain && core?.isCore && before[focus]?.tier >= thresholdsOf(core).length) return null;
  const currentLayers = minimumLayerGain ? activatedLayers(before) : 0;
  const cores = Object.entries(before).filter(([id, state]) => state.active && gd.bond(id)?.isCore);
  const minor = id => {
    const record = gd.bond(id);
    return record && !record.isCore && !record.countsGoldenOnly && record.countMode === 'BOARD'
      && thresholdsOf(record).some(threshold => threshold >= 2);
  };
  const combat = { ...ctx, coopDps: 2, currentWaveOnly: true, ignoreRecurringTraits: true };
  let value = lineupScore(m, ps, chosen, combat) - 8;
  let best = null;
  for (const incoming of ps.allChess()) {
    if (chosen.includes(incoming)) continue;
    for (const outgoing of chosen) {
      const set = chosen.map(piece => piece === outgoing ? incoming : piece);
      const after = lineupBonds(m, ps, set);
      if (core?.isCore && (after[focus]?.count || 0) < (before[focus]?.count || 0)) continue;
      if (cores.some(([id, state]) => (after[id]?.tier || 0) < state.tier)) continue;
      const active = Object.keys(after).filter(id => after[id].active);
      if (ctx.lockedCore && active.some(id => id !== focus && gd.bond(id)?.isCore && !before[id]?.active)) continue;
      const minors = active.filter(minor);
      if (minors.length < 2 || !minors.some(id => !before[id]?.active
        && Object.keys(gd.bond(id).bb || {}).some(key => BOND_OFFENSE_KEYS.test(key)))) continue;
      const gain = minimumLayerGain ? activatedLayers(after) - currentLayers : 0;
      if (gain < minimumLayerGain) continue;
      const score = lineupScore(m, ps, set, combat) + 0.08 * gain;
      if (score > value) { best = set; value = score; }
    }
  }
  return best && lineupDiffs(chosen, [best])[0];
}

// [ASSUMED] A known reserve can complete the planned core without
// buying or selling, while a repeated wave review protects the transition.
function ownedCoreCompletion(m, ps, chosen, ctx, recruits = ps.allChess()) {
  const gd = ps.gd || m.gd;
  const core = ctx.lockedCore || ctx.focus;
  const record = gd.bond(core);
  if (!record?.isCore) return null;
  const tiers = thresholdsOf(record);
  const before = lineupBonds(m, ps, chosen);
  const state = before[core];
  if (!state?.active || tiers.length < 2 || state.count !== tiers.at(-1) - 1) return null;
  const kept = Object.entries(before).filter(([id, row]) => row.active && gd.bond(id)?.isCore);
  let value = lineupScore(m, ps, chosen, ctx) - 8;
  let best = null;
  for (const incoming of recruits) {
    if (chosen.includes(incoming) || !pieceBonds(gd, incoming, m.rules).includes(core)) continue;
    for (const outgoing of chosen) {
      const trial = chosen.map(piece => piece === outgoing ? incoming : piece);
      const bonds = lineupBonds(m, ps, trial);
      if (bonds[core]?.tier !== tiers.length
        || kept.some(([id, old]) => (bonds[id]?.tier || 0) < old.tier)) continue;
      const score = lineupScore(m, ps, trial, ctx);
      if (score > value) { best = trial; value = score; }
    }
  }
  return best && lineupDiffs(chosen, [best])[0];
}

function benchLayerCombatSwap(m, ps, chosen, ctx) {
  const gd = ps.gd || m.gd;
  const movable = chosen.filter(piece => survivalBenchGain(m, ps, chessRec(m, piece.id, ps) || {}, true) > 0);
  if (!movable.length) return null;
  const reserve = ps.hand.filter(piece => piece?.kind === 'chess' && !chosen.includes(piece));
  if (!reserve.length) return null;
  const cores = Object.entries(lineupBonds(m, ps, chosen)).filter(([id, bond]) => bond.active && gd.bond(id)?.isCore);
  const combat = { ...ctx, coopDps: 2, currentWaveOnly: true, ignoreRecurringTraits: true };
  let value = lineupScore(m, ps, chosen, combat);
  let best = null;
  for (const out of movable) for (const incoming of reserve) {
    const set = chosen.map(piece => piece === out ? incoming : piece);
    const actual = lineupBonds(m, ps, set);
    if (cores.some(([id, bond]) => (actual[id]?.tier || 0) < bond.tier)) continue;
    const score = lineupScore(m, ps, set, combat);
    if (score > value) { value = score; best = set; }
  }
  return best;
}

// [ASSUMED] Estimate alternatives on the current public enemy routes. Do not
// roll a battle or consume the tie-break RNG for candidates that may be discarded.
function* defenseAlternative(m, ps, chosen, ctx) {
  const options = coopAltLineups(m, ps, chosen, ctx).slice(0, 2);
  if (!options.length) return null;
  const baseline = yield* planLayoutSteps(m, ps, chosen, LAYOUT_PARAMS, { measure: true });
  const score = lineupScore(m, ps, chosen, ctx);
  let best = null;
  let threshold = Math.max(1.5, baseline.expected * 0.05);
  for (const alt of options) {
    if (lineupScore(m, ps, alt.set, ctx) < score - 9) continue;
    const plan = yield* planLayoutSteps(m, ps, alt.set, LAYOUT_PARAMS, { measure: true });
    if (plan.size < baseline.size) continue;
    const expectedGain = plan.expected - baseline.expected;
    if (expectedGain <= threshold) continue;
    threshold = expectedGain;
    best = { set: alt.set, plan, expectedGain };
  }
  return best;
}

/**
 * Choose the deployed set and put it on the best tiles for this round's enemies (planLayout). `final`: the last
 * arrangement of the prep — candidate plans are rehearsed (see createRehearsal) when the match allows it; with `defer`
 * the default plan is placed now and the rehearsal job is returned (the caller runs it and applies `job.best`), and with
 * `delegate` that job may be the current host's browser instead (Match.delegateRehearsal).
 * @returns {null | ReturnType<typeof createRehearsalSteps>}
 */
export function arrange(m, ps, opts = {}) {
  return runSteps(arrangeSteps(m, ps, opts));
}

// [ASSUMED] Near the hidden-core gate, allow one reserve swap that crosses
// the public layer target while retaining almost all projected boss strength.
function hiddenCoreLayerTarget(m, ps) {
  const gd = ps.gd || m.gd;
  const core = gd.hiddenCore;
  if (!gd.hiddenRound || !core.difficulties.includes(m.difficulty)) return null;
  // The teammate bond strip shows the same active tiers and layer counts.
  const teammates = m.alivePlayers().filter(mate => mate !== ps)
    .reduce((sum, mate) => sum + activatedLayers(mate.bondsView()), 0);
  return core.multi + 1 - teammates;
}

function hiddenCoreLayerSwap(m, ps, chosen, ctx, ownTarget = hiddenCoreLayerTarget(m, ps), maxShortfall = 80) {
  if (ownTarget == null) return chosen;
  const currentBonds = lineupBonds(m, ps, chosen);
  const shortfall = ownTarget - activatedLayers(currentBonds);
  if (shortfall <= 0 || shortfall > maxShortfall) return chosen;
  const minimum = lineupScore(m, ps, chosen, ctx) - 8;
  const deployed = new Set(chosen.map(piece => piece.uid));
  const reserve = ps.allChess().filter(piece => !deployed.has(piece.uid));
  let best = chosen;
  let bestScore = minimum;
  const consider = (set) => {
    if (ctx.lockedCore && !preservesDedicatedCore(m, ps, ctx.lockedCore, currentBonds[ctx.lockedCore], set)) return;
    if (activatedLayers(lineupBonds(m, ps, set)) < ownTarget) return;
    const score = lineupScore(m, ps, set, ctx);
    if (score < bestScore || (score === bestScore && best !== chosen)) return;
    best = set;
    bestScore = score;
  };
  for (const piece of reserve) {
    for (const out of chosen) consider(chosen.map(member => member === out ? piece : member));
  }
  if (ps._botPairedGateCandidate && best === chosen) {
    // [ASSUMED] Two complementary reserves can light an alliance that
    // one swap alone leaves inactive. Keep the normal dedicated-core check.
    for (let a = 0; a < reserve.length; a++) {
      for (let b = a + 1; b < reserve.length; b++) {
        for (let i = 0; i < chosen.length; i++) {
          for (let j = i + 1; j < chosen.length; j++) {
            const set = chosen.slice();
            set[i] = reserve[a];
            set[j] = reserve[b];
            consider(set);
          }
        }
      }
    }
  }
  return best;
}

/** arrange as a step generator (yields inside the layout planning, see planLayoutSteps). */
// [ASSUMED] Keep some weight on observed damage and healing while the present wave still drives fit and placement.
function previousRoleScores(m, ps) {
  const rows = (m.lastResults?.get(ps.playerId)?.unitStats || []).filter(r => r.kind === 'op' && r.uid != null);
  const damage = rows.reduce((max, r) => Math.max(max, r.dmg || 0), 1);
  const healing = rows.reduce((max, r) => Math.max(max, r.heal || 0), 1);
  return new Map(rows.map(r => [r.uid, 8 * (r.dmg || 0) / damage + 5 * (r.heal || 0) / healing]));
}

export function* arrangeSteps(m, ps, { final = false, defer = false, delegate = false, pooled = false, candidatePlans = null, adaptive = false, activeLayerTarget = 0, prioritizeLeader = false, growLayers = false, stackCoverage = false, stackPairs = false, respectLeaderSlots = false, leaderRolePrior = false, rememberRole = false, leaderBondValue = false, plannedStackPosition = false, defendVisibleWave = false, rehearseVisibleWave = false } = {}) {
  const ctx = context(m, ps);
  const roleScores = rememberRole && m.wave ? previousRoleScores(m, ps) : null;
  if (rememberRole === true && roleScores) ctx.previousRoleScores = roleScores;
  if (growLayers && m.wave) ctx.growLayers = true;
  if (stackCoverage && m.wave) {
    ctx.stackCoverage = stackCoverage;
    ctx.stackPairs = stackPairs;
    const plan = ps._botNaturalBonds;
    if (plannedStackPosition && plan?.round === m.round) {
      const early = m.round <= 8 ? plan.primary.opening?.boardBonds || [] : [];
      ctx.stackTargets = new Set([plan.primary.id, ...plan.primary.boardBonds, ...early].filter(Boolean));
      ctx.stackCarries = new Set(plan.primary.carries || []);
    }
  }
  if (activeLayerTarget > 0) ctx.activeLayerTarget = activeLayerTarget;
  const assault = prioritizeLeader ? assaultProfile(m, ps, null, { respectSlots: respectLeaderSlots, rolePrior: leaderRolePrior }) : null;
  if (assault) ctx.assault = assault;
  if (assault && ps._botBossStackCoverage) {
    ctx.stackCoverage = true;
    ctx.stackBoss = true;
  }
  if (assault && leaderBondValue) ctx.leaderBondValue = true;
  let chosen = chooseLineup(m, ps, ctx).set;
  if (assault && final && ps._botPublicHiddenLayerSwap && ps._botPlayerView && m.round === m.gd.bossRound) {
    chosen = hiddenCoreLayerSwap(m, ps, chosen, ctx);
  }
  const defense = defendVisibleWave && final && m.wave && ps._botPlayerView
    ? yield* defenseAlternative(m, ps, chosen, ctx) : null;
  if (defense) {
    chosen = defense.set;
    ps._botDefensePlan = { round: m.round, expectedGain: Math.round(defense.expectedGain * 100) / 100 };
  }
  const layout = assault?.firingSlots
    ? { ...assault.layout, firingSlots: assault.firingSlots(chosen), leaderContact: assault.leaderContact }
    : assault?.layout ?? (rememberRole === 'placement' && roleScores ? { ...LAYOUT_PARAMS, placementRoleScores: roleScores } : undefined);
  let chosenSet = new Set(chosen.map((p) => p.uid));
  // withdraw board chess that are not chosen (to free cap) when the hand has space
  for (const [key, p] of [...ps.board]) {
    if (p.kind !== 'chess' || chosenSet.has(p.uid)) continue;
    let idx = freeSlot(ps.hand);
    if (idx < 0 && ps._botPreserveReserveSwaps && (p.items?.length || ps.gd.isGolden(p.id)
      || (ps._botPreserveReserveSwaps !== 'elite' && ctx.keep.has(ps.gd.baseIdOf(p.id)))
      || planProtected(m, ps, p) || pagerKeeps(m, ps, p))) {
      const [row, col] = parseKey(key);
      const loc = { area: 'board', row, col };
      const incoming = chosen.filter(piece => ps.find(piece.uid)?.area === 'hand' && ps._legal(piece, row, col));
      if (incoming.some(piece => tryDo(() => ps.move(piece.uid, loc, pieceDir(p))))) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        (budget.reserveSwaps ??= []).push(p.id);
        ps._botBudget = budget;
        continue;
      }
    }
    // §37.69: the 杰西卡 seat's last copy of a member goes to the hand — a full hand first sells its weakest unchosen single;
    // §37.71: so does a piece the plan protects
    if (idx < 0 && (pagerKeeps(m, ps, p) || planProtected(m, ps, p))) {
      const gd = ps.gd || m.gd;
      const cand = ps.hand.filter((q) => q && q.kind === 'chess' && !chosenSet.has(q.uid) && !pagerKeeps(m, ps, q)
        && !planProtected(m, ps, q) && !gd.isGolden(q.id) && (ctx.copies.get(gd.baseIdOf(q.id)) || 0) < 2)
        .sort((a, b) => pieceValue(m, ps, a, ctx) - pieceValue(m, ps, b, ctx) || a.uid - b.uid)[0];
      if (cand && tryDo(() => ps.sell(cand.uid))) idx = freeSlot(ps.hand);
      else if (planProtected(m, ps, p) && planItemRoomFor(m, ps)) idx = freeSlot(ps.hand);
    }
    if (idx >= 0) tryDo(() => ps.move(p.uid, { area: 'hand', idx }));
    else tryDo(() => ps.sell(p.uid));
  }
  yield;
  if (m.botForecastEnabled !== false && rehearseVisibleWave && final && m.wave && ps._botPlayerView) {
    const base = yield* planLayoutSteps(m, ps, chosen, layout);
    const positioned = yield* positionPlanSteps(m, ps, chosen, base, ctx);
    const spread = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, ...REHEARSAL_VARIANTS[1] }, { measure: true });
    const hold = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, ...REHEARSAL_VARIANTS[2] }, { measure: true });
    const lineups = coopAltLineups(m, ps, chosen, ctx,
      ps._botPressureExtraLineups ? COOP_ALT_SWAPS + 2 : COOP_ALT_SWAPS);
    const single = lineups.find(a => a.swaps.length === 1);
    const alternatives = single ? [single] : [];
    if (ps._botReserveSustainTrial) {
      const heals = piece => isHealer(chessRec(m, piece.id, ps))
        || chessRec(m, piece.id, ps)?.subProfessionId === 'incantationmedic';
      if (!chosen.some(heals)) {
        const core = ctx.lockedCore ? lineupBonds(m, ps, chosen)[ctx.lockedCore] : null;
        const reserve = ps.allChess().filter(piece => !chosen.includes(piece) && heals(piece));
        const canHold = piece => isBlocker(chessRec(m, piece.id, ps));
        const replaceable = chosen.filter(piece => !canHold(piece));
        let best = null;
        let bestScore = -Infinity;
        if (chosen.some(canHold)) for (const incoming of reserve) {
          for (const outgoing of replaceable) {
            const set = chosen.map(piece => piece === outgoing ? incoming : piece);
            if (!preservesDedicatedCore(m, ps, ctx.lockedCore, core, set)) continue;
            const score = lineupScore(m, ps, set, ctx);
            if (score > bestScore) { best = set; bestScore = score; }
          }
        }
        const alternative = best && lineupDiffs(chosen, [best])[0];
        if (alternative && !alternatives.some(row => row.set.every(piece => best.includes(piece)))) {
          alternatives.push({ ...alternative, guardedContact: true });
        }
      }
    }
    const copyPair = equippedCopyPairLineup(m, ps, chosen, ctx);
    if (copyPair && !alternatives.some(row => row.set.every(piece => copyPair.includes(piece)))) {
      alternatives.push(...lineupDiffs(chosen, [copyPair]));
    }
    if (ps._botSearchLowerCoreSwap && ctx.lockedCore) {
      // [ASSUMED] A complete core can be worth a lower tier if one
      // replacement lights an offensive or defensive add-on this wave.
      const alternative = lowerCoreTierAlternative(m, ps, chosen, ctx);
      if (alternative) {
        alternatives.push({ ...alternative, lowerCoreTier: true });
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.lowerCoreTierProposed = true;
        ps._botBudget = budget;
      }
    } else if (ps._botTryLowerCoreTier && ctx.lockedCore) {
      const original = lineupBonds(m, ps, chosen);
      if (original[ctx.lockedCore]?.tier > 1) {
        const { set } = chooseLineup(m, ps, { ...ctx, tryLowerCoreTier: true });
        const next = lineupBonds(m, ps, set);
        // [ASSUMED] Rehearse a lower tier of the same core only if it
        // activates another combat bond with the operators already owned.
        const added = Object.entries(next).some(([id, bond]) => bond.active && !original[id]?.active
          && !ps.gd.bond(id)?.isCore && !['miraShip', 'visiShip', 'investShip'].includes(id));
        if (added && next[ctx.lockedCore]?.active && next[ctx.lockedCore].tier < original[ctx.lockedCore].tier) {
          const [alternative] = lineupDiffs(chosen, [set]);
          if (alternative) alternatives.push({ ...alternative, lowerCoreTier: true });
        }
      }
    }
    if (ps._botPreparedRecruit?.round === m.round && ps._botPreparedRecruit.base) {
      const gd = ps.gd || m.gd;
      const recruit = ps.allChess().filter(piece => gd.baseIdOf(piece.id) === ps._botPreparedRecruit.base)
        .sort((a, b) => Number(gd.isGolden(b.id)) - Number(gd.isGolden(a.id)) || a.uid - b.uid)[0];
      if (recruit && !chosen.some(piece => gd.baseIdOf(piece.id) === ps._botPreparedRecruit.base)) {
        const options = chosen.map(out => chosen.map(piece => piece === out ? recruit : piece))
          .map(set => ({ set, score: lineupScore(m, ps, set, ctx) })).sort((a, b) => b.score - a.score);
        const [alternate] = lineupDiffs(chosen, options.slice(0, 1).map(row => row.set));
        if (alternate && !alternatives.some(a => a.set.every(piece => alternate.set.includes(piece)))) {
          alternatives.unshift(alternate);
        }
      }
    }
    if ((ps._botSurvivalDormant || ps._botRetainCoreAddon) && m.round >= 8) {
      const set = dormantSurvivalLineup(m, ps, chosen, ctx, !!ps._botRetainCoreAddon);
      const alt = set && lineupDiffs(chosen, [set])[0];
      if (alt && !alternatives.some(a => a.set.every(p => set.includes(p)))) alternatives.push(alt);
    }
    const rosterPlan = ps._botNaturalBonds;
    const plannedBridge = rosterPlan?.round === m.round && !ps.bonds[rosterPlan.primary.id]?.active ? rosterPlan.bridge : null;
    // [ASSUMED] Compare a legal small-bond lineup with what is already
    // owned while the planned core is unlit. Keep purchases and the long-term focus.
    const preparedBridge = ps._botPreparedRecruit?.round === m.round && !ps.bonds[ctx.focus]?.active
      ? ps._botPreparedRecruit.bridge : null;
    const bridge = preparedBridge ?? plannedBridge ?? (ps._botOwnedBridge || ps._botLateMinorBridge
      ? visibleSurvivalBridge(m, ps, ctx.focus, [], !!ps._botLateMinorBridge) : null);
    if (bridge) {
      const gd = ps.gd || m.gd;
      const proposed = bridgeFormation(gd, ps.allChess(), bridge, chosen);
      const alternative = proposed ? lineupDiffs(chosen, [proposed])[0] : null;
      if (alternative && !alternatives.some(a => a.set.every(p => proposed.includes(p)))) alternatives.push(alternative);
    }
    if (ps._botCoveredFiringAlternative) {
      const set = chooseLineup(m, ps, { ...ctx, coveredFiring: true }).set;
      const [alternative] = lineupDiffs(chosen, [set]);
      if (alternative && !alternatives.some(a => a.set.every(p => set.includes(p)))) alternatives.push(alternative);
    }
    if (ps._botAirLineup && ctx.fly >= 6 && ctx.fly * 3 >= ctx.model.routes.reduce((sum, route) => sum + route.n, 0)) {
      // [ASSUMED] A substantial flying wave warrants a legal air-capable reserve candidate.
      const set = chooseLineup(m, ps, { ...ctx, airPriority: true }).set;
      const [alternative] = lineupDiffs(chosen, [set]);
      if (alternative && !alternatives.some(other => other.set.every(piece => set.includes(piece)))) alternatives.push(alternative);
    }
    if (ps._botSummonSupportLineup && m.nextEnemiesFor(ps).some(enemy => !enemy.fly && !HOVER.has(enemy.enemyKey))) {
      const gd = ps.gd || m.gd;
      const tokens = [...ps.board.values(), ...ps.hand, ...ps.temp].filter(piece =>
        piece?.kind === 'token' && !FRONT_SUPPORT_TOKENS.has(piece.id) && frontlinePriority(piece, gd.token(piece.id)) === 3);
      if (tokens.length) {
        const summonBlockerOwners = new Set(tokens.map(piece => piece.ownerUid));
        const set = chooseLineup(m, ps, { ...ctx, summonBlockerOwners }).set;
        const [alternative] = lineupDiffs(chosen, [set]);
        if (alternative && set.some(piece => isBlocker(chessRec(m, piece.id, ps)))
          && !alternatives.some(other => other.set.every(piece => set.includes(piece)))) alternatives.push(alternative);
      }
    }
    if (ps._botLaneArmorLineup || ps._botLateLaneArmor) {
      const lanes = ['upper', 'lower'].map(gate => {
        const routes = ctx.model.routes.filter(route => route.gate === gate && !route.fly && route.defense?.length);
        return { defenses: routes.flatMap(route => route.defense),
          load: routes.reduce((sum, route) => sum + route.n * route.hp * (1 + 0.25 / route.tileTime), 0) };
      });
      if (lanes.every(lane => lane.load > 0)) {
        // [ASSUMED] Test one extra roster against the tougher lane's armour
        // while still allowing the rest of the visible wave to shape it.
        const tougher = lanes[0].load > lanes[1].load ? lanes[0] : lanes[1];
        const hp = tougher.defenses.reduce((sum, defense) => sum + defense.hp, 0);
        const armor = [...ctx.model.armor.map(defense => ({ ...defense, w: 0.4 * defense.w })),
          ...tougher.defenses.map(({ def, res, hp: groupHp }) => ({ def, res, w: 0.6 * groupHp / hp }))];
        const model = { ...ctx.model, armor, dps: new Map() };
        const waveFit = ps._botLateLaneArmor ? { currentWaveOnly: true, ignoreRecurringTraits: true } : null;
        const set = chooseLineup(m, ps, { ...ctx, ...waveFit, model, coopDps: 2 }).set;
        const [alternative] = lineupDiffs(chosen, [set]);
        const guardedArmor = ps._botTransitionLaneArmor || ps._botLateLaneArmor;
        const focus = guardedArmor ? ctx.lockedCore || ctx.focus : null;
        const core = focus ? lineupBonds(m, ps, chosen)[focus] : null;
        if (alternative && preservesDedicatedCore(m, ps, focus, core, set)
          && !alternatives.some(existing => existing.set.every(piece => set.includes(piece)))) {
          alternatives.push(guardedArmor ? { ...alternative, guardedContact: true } : alternative);
        }
      }
    }
    if (ps._botCurrentWaveLineup || ps._botMiddleWaveLineup || ps._botTransitionReserveDamage) {
      // [ASSUMED] Compare an owned lineup weighted toward actual kills.
      // The rehearsal still counts any layers generated during this wave.
      const transition = ps._botTransitionReserveDamage;
      const set = chooseLineup(m, ps, { ...ctx, currentWaveOnly: true, coopDps: 2,
        ignoreRecurringTraits: ps._botMiddleWaveLineup || transition }).set;
      const [alternative] = lineupDiffs(chosen, [set]);
      const focus = transition ? ctx.lockedCore || ctx.focus : null;
      const core = focus ? lineupBonds(m, ps, chosen)[focus] : null;
      if (alternative && preservesDedicatedCore(m, ps, focus, core, set)
        && !alternatives.some(a => a.set.every(p => set.includes(p)))) {
        alternatives.push(transition ? { ...alternative, guardedContact: true } : alternative);
      }
    }
    const gd = ps.gd || m.gd;
    const activeCores = ps._botTransitionMinorBridge || ps._botTransitionLitMinorBridge
      ? Object.entries(lineupBonds(m, ps, chosen)).filter(([id, bond]) => bond.active && gd.bond(id)?.isCore) : [];
    const transitionMinorBridge = ps._botTransitionMinorBridge && !activeCores.length;
    const litMinorBridge = ps._botTransitionLitMinorBridge && activeCores.some(([id, bond]) => {
      const tiers = thresholdsOf(gd.bond(id));
      return tiers.length > 1 && bond.tier === (ps._botTransitionLitMinorBridge === 'formed' ? tiers.length : 1);
    });
    if (ps._botOwnMinorCombatLineup || transitionMinorBridge || litMinorBridge) {
      const set = projectedMinorCombatLineup(m, ps, chosen, ctx, litMinorBridge ? activeCores : []);
      const alternative = set && lineupDiffs(chosen, [set])[0];
      if (alternative && !alternatives.some(other => other.set.every(piece => set.includes(piece)))) {
        alternatives.push(transitionMinorBridge || litMinorBridge ? { ...alternative, guardedContact: true,
          confirmMinorBridge: litMinorBridge && ps._botConfirmLitMinorBridge } : alternative);
      }
    }
    if (ps._botBenchLayerCombatSwap) {
      const set = benchLayerCombatSwap(m, ps, chosen, ctx);
      const alternative = set && lineupDiffs(chosen, [set])[0];
      if (alternative && !alternatives.some(other => other.set.every(piece => set.includes(piece)))) {
        alternatives.push({ ...alternative, guardedContact: true, confirmReserveSwap: true });
      }
    }
    const passive = ps._botPassiveTierLineup && commandSkill(ps)?.buffs
      ?.find(buff => buff.key === 'prep_finish_char_bond_add_layer');
    const tierAmount = Number(passive?.bb?.layer) || 0;
    let passiveTierForecast = null;
    if (tierAmount > 0) {
      const guaranteed = ps._botPassiveTierLineup === 'guaranteed';
      const set = passiveTierLineup(m, ps, chosen, ctx, tierAmount, guaranteed);
      const alternative = set && lineupDiffs(chosen, [set])[0];
      if (alternative && !alternatives.some(other => other.set.every(piece => set.includes(piece)))) {
        alternatives.push({ ...alternative, guardedContact: true, confirmReserveSwap: true });
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.passiveTierTrial = true;
        ps._botBudget = budget;
        if (guaranteed) passiveTierForecast = Object.assign(Object.create(ps), {
          _botSurvivalPrepLayers: true, _botExpectedPrepBandLayers: 'guaranteed',
        });
      }
    }
    if (ps._botHitCountLineup) {
      const trial = hitCountLineup(m, ps, chosen, ctx);
      const [alternate] = trial ? lineupDiffs(chosen, [trial.set]) : [];
      if (alternate && !alternatives.some(other => other.set.every(piece => trial.set.includes(piece)))) {
        alternatives.push({ ...alternate, guardedContact: true, confirmReserveSwap: true });
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.hitCountTrial = { hits: trial.hits, artsHits: trial.artsHits, from: trial.outgoing.id, to: trial.incoming.id };
        ps._botBudget = budget;
      }
    }
    if (ps._botVisibleOperatorLineup) {
      // [ASSUMED] Keep the ordinary roster and purchases. Consider a
      // stronger already owned lineup only after the public battle agrees.
      const seat = Object.assign(Object.create(ps), { _botVisibleOperatorDamage: true });
      const set = chooseLineup(m, ps, { ...ctx, ps: seat }).set;
      const [alternate] = lineupDiffs(chosen, [set]);
      const core = ctx.lockedCore || ctx.focus;
      if (alternate && preservesDedicatedCore(m, ps, core, lineupBonds(m, ps, chosen)[core], set)
        && !alternatives.some(other => other.set.every(piece => set.includes(piece)))) {
        alternatives.push({ ...alternate, guardedContact: true, confirmReserveSwap: true });
      }
    }
    if (ps._botSurvivalLineups) {
      const damageLineup = lineups.find(a => a.swaps.length > 1);
      const secondSingle = lineups.find(a => a !== single && a.swaps.length === 1);
      if (damageLineup) alternatives.push(damageLineup);
      if (secondSingle) alternatives.push(secondSingle);
    }
    if (ps._botPressureExtraLineups) {
      const extras = lineups.filter(alt => !alternatives.some(existing => existing.set.every(piece => alt.set.includes(piece))));
      alternatives.push(...extras.slice(0, 2));
    }
    let candidates = distinctPlans(ps._botSurvivalStackOption || ps._botFrontlinePriority
      ? [base, positioned, spread, hold].filter(Boolean) : [positioned || base, spread, hold]);
    if ((ps._botWaveFormation || ps._botEarlyGuardedContact) && m.round >= 4) {
      const starts = ps._botCompactStarts || ps._botTransitionCompactStarts ? [spread, hold].filter(Boolean) : [];
      const coordinated = yield* visibleWaveFormationSteps(m, ps, chosen, positioned || base, ctx, starts);
      candidates = distinctPlans([...candidates, ...coordinated]);
    }
    let earlySplit = null;
    if (ps._botEarlySplitContact) {
      const probe = Object.assign(Object.create(ps), {
        _botPath: null, _botCompactLines: true, _botWaveFormation: true,
        _botArrivalPressure: true, _botSharedPathArrivals: true, _botSharedContactPressure: true,
      });
      [earlySplit] = yield* visibleWaveFormationSteps(m, probe, chosen, positioned || base, ctx, [], true);
      if (earlySplit) candidates = distinctPlans([...candidates, earlySplit]);
    }
    const hitFacing = ps._botHitCountFacing || ps._botArmorHitFacing
      ? hitCountRouteFacing(m, ps, chosen, positioned || base, ctx.model) : null;
    if (hitFacing) candidates = distinctPlans([...candidates, hitFacing]);
    const blockerSwap = ps._botPressureBlockerSwap
      ? pressureBlockerSwap(m, ps, chosen, positioned || base) : null;
    if (blockerSwap) {
      candidates = distinctPlans([...candidates, blockerSwap]);
      if (ps._botReviewTypedBlockers && candidates.includes(blockerSwap)) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.typedBlockersOffered = true;
        ps._botBudget = budget;
      }
    }
    let heavyGateFacing = ps._botHeavyGateFacing
      ? skillFacingAlternative(m, ps, chosen, positioned || base, {
        focusContact: true, actualRange: true, heavyGate: true, paired: ps._botHeavyGateFacing === 'paired',
      })
      : null;
    if (!heavyGateFacing && ps._botRehearsalLeakFacing) {
      const reference = positioned || base;
      const board = plannedBoard(new Map(chosen.map(piece => [piece.uid, piece])), reference);
      const seat = Object.assign(Object.create(ps), { _botRecruitPrepProjection: true, _botRecruitExactWave: true });
      const details = { observeGates: true };
      const leaks = yield* publicBoardLeaks(m, seat, board, null, true, details);
      const { upper = 0, lower = 0 } = details.gates || {};
      const targetGate = lower >= Math.max(4, 2 * upper, leaks / 2) ? 'lower'
        : upper >= Math.max(4, 2 * lower, leaks / 2) ? 'upper' : null;
      if (targetGate) heavyGateFacing = skillFacingAlternative(m, ps, chosen, reference,
        { focusContact: true, actualRange: true, targetGate });
      if (heavyGateFacing) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.rehearsalLeakFacing = { targetGate, upper, lower };
        ps._botBudget = budget;
      }
    }
    if (heavyGateFacing) candidates = distinctPlans([...candidates, heavyGateFacing]);
    let stealthContact = null;
    if (ps._botStealthContact || ps._botStealthTerrainContact) {
      const seat = Object.assign(Object.create(ps), {
        _botPath: null, _botModelStealth: !!ps._botStealthContact, _botModelStealthTerrain: !!ps._botStealthTerrainContact,
      });
      const model = fieldModel(m, seat);
      if (model.stealthTerrain?.size || model.routes.some(route => !route.fly && route.stealth >= 0.3 && route.n >= 2)) {
        stealthContact = yield* planLayoutSteps(m, seat, chosen, LAYOUT_PARAMS, { measure: true });
        if (stealthContact.size === base.size) candidates = distinctPlans([...candidates, stealthContact]);
      }
    }
    let hazardContact = null;
    let pressureContactReview = null;
    if (ps._botRelayGateFacing) {
      const reference = positioned || base;
      const board = plannedBoard(new Map(chosen.map(piece => [piece.uid, piece])), reference);
      const seat = Object.assign(Object.create(ps), {
        _botRecruitPrepProjection: true, _botRecruitExactWave: true,
      });
      if (ps._botPreviewFrontTokens) previewFrontTokens(m, ps, board);
      const details = { observeGates: true };
      const leaks = yield* publicBoardLeaks(m, seat, board, null, true, details);
      const { upper = 0, lower = 0 } = details.gates || {};
      // [ASSUMED] One protected facing change can turn a small cluster
      // of leaks from a known entrance into an extra 联防 helper.
      if (leaks >= 2 && leaks <= 6) {
        const lead = Math.max(2, Math.ceil(leaks / 2));
        const targetGate = lower >= Math.max(lead, upper + 2) ? 'lower'
          : upper >= Math.max(lead, lower + 2) ? 'upper' : null;
        const plan = targetGate && skillFacingAlternative(m, ps, chosen, reference,
          { focusContact: true, actualRange: true, targetGate });
        if (plan) pressureContactReview = { plan, type: 'relay' };
      }
    }
    let skillSupportedContact = false;
    const infectionContact = ps._botInfectionContact && m.stage?.special?.infection?.bb?.damage > 0;
    const grassContact = ps._botGrassContact && m.stage?.special?.duelGrass?.rule === 'groundUnitsGainStealth';
    const transitionContact = ps._botTransitionContactOption && !ps._botEarlyGuardedContact;
    const enemyHazard = (ps._botAxisContact || ps._botDeathSplashContact || ps._botMinimumBlockContact)
      && m.nextEnemiesFor(ps).some(row => {
        const foe = (ps.gd || m.gd).enemy(row.enemyKey);
        return ps._botAxisContact && visibleAxisThreat(foe) || ps._botDeathSplashContact && visibleDeathSplash(foe)
          || ps._botMinimumBlockContact && !row.fly && visibleMinimumBlock(foe) > 1;
      });
    const typedRangedContact = ps._botTypedRangedContact;
    if (infectionContact || grassContact || transitionContact || enemyHazard || typedRangedContact) {
      const seat = Object.assign(Object.create(ps), {
        _botPath: null, _botVisibleAxisThreat: !!ps._botAxisContact, _botVisibleDeathSplash: !!ps._botDeathSplashContact,
        _botVisibleInfection: infectionContact,
        _botVisibleGrass: grassContact, _botModelStealthTerrain: grassContact,
        _botTransitionContactOption: transitionContact,
        _botVisibleMinimumBlock: !!ps._botMinimumBlockContact,
        _botExpandedRangedThreat: true, _botWaveFormation: false,
        _botEarlyGuardedContact: true, _botCompactBackupContact: true, _botHoldAgainstRanged: true,
        _botRangedAggroGuard: true, _botTransitionCompactStarts: false,
        _botTypedRangedContact: typedRangedContact,
      });
      [hazardContact] = yield* visibleWaveFormationSteps(m, seat, chosen, positioned || base, ctx, []);
      if (ps._botTypedRangedReview) {
        if (hazardContact) pressureContactReview = { plan: hazardContact, type: 'ranged' };
        hazardContact = null;
      }
      if (hazardContact) {
        candidates = distinctPlans([...candidates, hazardContact]);
        if (typedRangedContact && candidates.includes(hazardContact)) {
          hazardContact.contactReviewType = 'ranged';
          const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
          budget.typedRangedContactOffered = true;
          ps._botBudget = budget;
        }
      }
    }
    if (ps._botRangedRelayContact) {
      // [ASSUMED] Keep the ordinary contact candidate. Offer an extra
      // covered line only as a possible clean helper against visible ranged pressure.
      const seat = Object.assign(Object.create(ps), {
        _botPath: null, _botWaveFormation: false, _botEarlyGuardedContact: true,
        _botCompactBackupContact: true, _botHoldAgainstRanged: true, _botExpandedRangedThreat: true,
        _botRangedAggroGuard: true, _botTypedRangedContact: true,
      });
      const [plan] = yield* visibleWaveFormationSteps(m, seat, chosen, positioned || base, ctx, []);
      if (plan) pressureContactReview = { plan, type: 'ranged-relay' };
    }
    if (ps._botMeleeContactReview) {
      const seat = Object.assign(Object.create(ps), {
        _botPath: null, _botWaveFormation: false, _botEarlyGuardedContact: true,
        _botCompactBackupContact: true, _botHoldAgainstRanged: true, _botHoldAgainstMelee: true,
        _botExpandedRangedThreat: true, _botRangedAggroGuard: true, _botArmorContact: true,
        _botTransitionDefenseProfile: true, _botTransitionGatePressure: true,
        _botArrivalPressure: true, _botSharedPathArrivals: true,
      });
      const [plan] = yield* visibleWaveFormationSteps(m, seat, chosen, positioned || base, ctx, []);
      if (plan) pressureContactReview = { plan, type: 'melee' };
    }
    if ((ps._botReviewBountyPressure || ps._botReviewBountySurvival) && !pressureContactReview) {
      // [ASSUMED] Rebuild overlapping arrivals with the player's selected
      // bounties before proposing an alternate line for independent review.
      const seat = Object.assign(Object.create(ps), {
        _botPath: null, _botTimedBountyPressure: true, _botBountyFieldModel: true,
        _botArrivalPressure: true, _botSharedPathArrivals: true, _botSharedContactPressure: true,
        _botEarlyGuardedContact: true, _botCompactBackupContact: true, _botTransitionContactOption: true,
        _botTransitionGatePressure: true, _botHoldAgainstRanged: true, _botHoldAgainstMelee: true,
      });
      const [plan] = yield* visibleWaveFormationSteps(m, seat, chosen, positioned || base, ctx, []);
      if (plan) pressureContactReview = { plan, type: ps._botReviewBountySurvival ? 'bounty-survival' : 'bounty' };
    }
    if (ps._botReviewLastSeatContact && !pressureContactReview) {
      // [ASSUMED] Compare a stronger blocking line only when the disclosed
      // wave would finish the last seat and the alternate can save it.
      const seat = Object.assign(Object.create(ps), {
        _botPath: null, _botWaveFormation: false, _botEarlyGuardedContact: true,
        _botArrivalPressure: true, _botSharedPathArrivals: true, _botSharedContactPressure: true,
        _botCompactBackupContact: true, _botTransitionContactOption: true,
        _botHoldAgainstRanged: true, _botHoldAgainstMelee: true,
        _botExpandedRangedThreat: true, _botRangedAggroGuard: true, _botArmorContact: true,
        _botTransitionDefenseProfile: true, _botTransitionGatePressure: true,
      });
      const [plan] = yield* visibleWaveFormationSteps(m, seat, chosen, positioned || base, ctx, []);
      if (plan) pressureContactReview = { plan, type: 'last-seat' };
    }
    if (ps._botReviewStunCoverage && !pressureContactReview) {
      // [ASSUMED] Use control coverage only to suggest a second formation.
      // The published wave must confirm that the formation saves leaks.
      const seat = Object.assign(Object.create(ps), {
        _botPath: null, _botRecognizeDisables: 'stun', _botKeepControlSkillDamage: true,
        _botEarlyGuardedContact: true, _botCompactBackupContact: true, _botTransitionContactOption: true,
        _botHoldAgainstRanged: true, _botHoldAgainstMelee: true,
      });
      const [plan] = yield* visibleWaveFormationSteps(m, seat, chosen, positioned || base, ctx, []);
      if (plan) pressureContactReview = { plan, type: 'stun-coverage' };
    }
    if (ps._botReviewSharedLaneContact && !pressureContactReview) {
      const fixed = sharedLaneContact(m, ps, chosen, positioned || base);
      if (fixed && ps._botLabelSharedLanePaths) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.sharedPathSite = [...fixed.values()][0];
        ps._botBudget = budget;
      }
      if (fixed) {
        const plan = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, hold: 8, spread: 3, healHold: 2 },
          { measure: true, fixed });
        if (plan.size === base.size) pressureContactReview = { plan, type: 'shared-contact' };
      }
    }
    if (ps._botReviewLaneLoad && !pressureContactReview) {
      // [ASSUMED] Offer a compact line that concentrates on the visibly
      // heavier entrance. The usual layout still wins an uncertain review.
      const seat = Object.assign(Object.create(ps), {
        _botPath: null, _botCompactLines: true, _botVisibleLaneWeights: true, _botLaneWeightStrength: 0.65,
        _botEarlyGuardedContact: true, _botCompactBackupContact: true, _botTransitionContactOption: true,
        _botHoldAgainstRanged: true, _botHoldAgainstMelee: true,
      });
      const [plan] = yield* visibleWaveFormationSteps(m, seat, chosen, positioned || base, ctx, []);
      if (plan) pressureContactReview = { plan, type: 'lane-load' };
    }
    if (ps._botReviewAirRoute && !pressureContactReview) {
      const enemies = m.nextEnemiesFor(ps);
      if (enemies.length && enemies.every(enemy => enemy.fly || HOVER.has(enemy.enemyKey))) {
        // [ASSUMED] A dedicated anti-air layout has value when its overlap
        // reduces escaped enemies in both reviews of the published wave.
        const plan = yield* planLayoutSteps(m, ps, chosen, {
          ...LAYOUT_PARAMS, actualAirRoutes: true, healHold: 2, spread: 4,
        }, { measure: true });
        if (plan.size === base.size) pressureContactReview = { plan, type: 'air-route' };
      }
    }
    if (ps._botReviewMeleeFlank && !pressureContactReview) {
      const plan = flankingMeleeAlternative(m, ps, chosen, positioned || base);
      if (plan) pressureContactReview = { plan, type: 'melee-flank' };
    }
    const layerReserve = ps._botMinorReserveLayerReview && !pressureContactReview;
    const damageReserve = ps._botReviewDamageReserve && !pressureContactReview;
    if ((ps._botMinorReserveReview || ps._botCoreReserveReview || layerReserve || damageReserve) && chosen.length === ps.deployCap) {
      const type = damageReserve ? 'damage-reserve' : layerReserve ? 'layer-reserve' : ps._botCoreReserveReview ? 'core' : 'reserve';
      const replacement = damageReserve ? damageReserveReplacement(m, ps, chosen, ctx)
        : type === 'core' ? ownedCoreCompletion(m, ps, chosen, ctx)
          : ownedMinorReplacement(m, ps, chosen, ctx, layerReserve ? 25 : 0);
      if (replacement) {
        const plan = yield* planLayoutSteps(m, ps, replacement.set, LAYOUT_PARAMS, { measure: true });
        if (plan.size === base.size) {
          plan.lineup = new Set(replacement.set.map(piece => piece.uid));
          plan.swaps = replacement.swaps;
          plan.contactIncoming = replacement.ins.map(piece => piece.uid);
          pressureContactReview = { plan, type, incoming: replacement.ins };
        }
      }
    }
    if (ps._botCoreMedicReview && !pressureContactReview && ctx.lockedCore) {
      // [ASSUMED] On a lethal wave use the already-owned medic only if
      // both trials preserve the dedicated core and save this seat.
      const reserve = lateReserveMedic(m, ps, chosen, positioned || base, ctx.lockedCore);
      if (reserve) {
        reserve.plan.contactIncoming = [reserve.incoming.uid];
        pressureContactReview = { plan: reserve.plan, type: 'core-medic', incoming: [reserve.incoming] };
      }
    }
    const testSkillContact = ps._botTransitionSkillSupportedHold === 'alternate';
    if (ps._botTransitionSkillSupportedHold && transitionContact
      && (testSkillContact || !candidates.includes(hazardContact))) {
      const supported = coveredContactAlternative(m, ps, chosen, positioned || base, true);
      if (supported && distinctPlans([...candidates, supported]).length > candidates.length) {
        if (testSkillContact) candidates = candidates.filter(plan => plan !== hazardContact);
        hazardContact = supported;
        candidates.push(supported);
        skillSupportedContact = true;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.skillSupportedHoldOffered = true;
        ps._botBudget = budget;
      }
    }
    if (ps._botAirOnlyFormation && ctx.fly > 0) {
      const enemies = m.nextEnemiesFor(ps);
      if (enemies.length && enemies.every(enemy => enemy.fly || HOVER.has(enemy.enemyKey))) {
        // [ASSUMED] Offer a separate formation for the announced flight-only wave.
        const airOnly = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, actualAirRoutes: true }, { measure: true });
        if (airOnly.size === base.size) candidates = distinctPlans([...candidates, airOnly]);
      }
    }
    const gateStack = ps._botGateStackRound > 0 && ps._botGateStackRound === m.round;
    if (ps._botProtectedStackCandidate || gateStack) {
      // Keep the ordinary layouts and rehearse one directional pairing
      // that retains the base formation's lane and healing coverage.
      const paired = yield* positionPlanSteps(m, ps, chosen, base, { ...ctx, stackCoverage: 'routes' });
      if (paired) candidates = distinctPlans([...candidates, paired]);
    }
    if (ps._botPlatformAlternatives && m.round >= 8) {
      candidates = distinctPlans([...candidates, ...rangedPlatformAlternatives(m, ps, chosen, base)]);
    }
    if (ps._botActualContact && m.round >= 5) {
      const contact = coveredContactAlternative(m, ps, chosen, base);
      if (contact) candidates = distinctPlans([...candidates, contact]);
    }
    if (ps._botGroundContactCandidate && m.round >= 8 && ctx.model.ground.size
      && legalTiles(ps.deployMap(), 'high').length <= 1) {
      // [ASSUMED] Where platforms are scarce, rehearse a frontline supported
      // by the protected ground backline without changing the owned lineup.
      const contact = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, groundContact: true }, { measure: true });
      if (contact.size === base.size) candidates = distinctPlans([...candidates, contact]);
    }
    if (ps._botFocusUncoveredContact && m.round >= 5) {
      const contact = firingContactAlternative(m, ps, chosen, base);
      if (contact) candidates = distinctPlans([...candidates, contact]);
    }
    if ((ps._botSkillFacing || ps._botTransitionSkillContact || ps._botActualSkillFacing) && m.round >= 7) {
      const skillFacing = skillFacingAlternative(m, ps, chosen, base, {
        focusContact: ps._botTransitionSkillContact || ps._botActualSkillFacing, actualRange: ps._botActualSkillFacing,
      });
      if (skillFacing) {
        if (ps._botTransitionSkillContact) skillFacing.guardedContact = true;
        candidates = distinctPlans([...candidates, skillFacing]);
      }
    }
    if (ps._botDurableContact && m.round >= 7) {
      // [ASSUMED] Also test putting the sturdier unit first within each role
      // so sustained ranged fire can clear enemies at that contact point.
      const durable = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, durableFrontline: true }, { measure: true });
      if (durable.size === base.size) candidates = distinctPlans([...candidates, durable]);
    }
    if (ps._botFrontlineSwitch) {
      const screened = frontlineScreenAlternative(m, ps, chosen, base);
      if (screened) candidates = distinctPlans([...candidates, screened]);
    }
    if (ps._botFixedRangedContact && m.round >= 7) {
      // [ASSUMED] Keep the rear's tiles and aim, then plan contacts for the
      // entire frontline under its actual fire instead of moving one piece.
      const gd = ps.gd || m.gd;
      const fixed = new LayoutPlan();
      for (const piece of chosen) {
        const rec = rangeRec(ps, gd.chess(piece.id));
        if (!base.has(piece.uid) || basePositionClass(rec) !== 'ranged' || isHealer(rec)) continue;
        fixed.set(piece.uid, base.get(piece.uid));
        fixed.dirs.set(piece.uid, planDir(base, piece.uid));
      }
      if (fixed.size && fixed.size < chosen.length) {
        const focus = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, uncoveredContact: 1.1 }, { measure: true, fixed });
        if (focus.size === base.size) candidates = distinctPlans([...candidates, focus]);
      }
    }
    let cleanRear = null;
    if (ps._botRearContact && new Set(ctx.model.routes.filter(route => !route.fly).map(route => route.tiles.join('|'))).size > 1) {
      // [ASSUMED] Also rehearse a deeper blocking point where paths can
      // converge within the same protected ranged coverage.
      const rear = yield* planLayoutSteps(m, ps, chosen,
        { ...LAYOUT_PARAMS, rearContact: true, uncoveredContact: 0.8 }, { measure: true });
      if (rear.size === base.size) {
        if (ps._botRearOnlyClean) cleanRear = rear;
        else candidates = distinctPlans([...candidates, rear]);
      }
    }
    const pieces = [...chosen];
    const known = new Set(pieces.map(p => p.uid));
    const previous = previousCleanFormation(m, ps, chosen);
    const forecast = ps._botPreparedRecruit;
    const purchased = forecast?.round === m.round ? restoreOwnedFormation(ps, chosen, forecast.positions) : null;
    const core = purchased && ctx.lockedCore ? lineupBonds(m, ps, chosen)[ctx.lockedCore] : null;
    // [ASSUMED] Offer the exact legal formation that justified a purchase.
    // A later sale or shop action may have made the rehearsal unusable.
    for (const saved of [previous, purchased].filter(Boolean)) {
      if (saved === purchased && !preservesDedicatedCore(m, ps, ctx.lockedCore, core, saved.set)) continue;
      if (distinctPlans([...candidates, saved.plan]).length <= candidates.length) continue;
      candidates.push(saved.plan);
      for (const piece of saved.incoming) {
        if (known.has(piece.uid)) continue;
        known.add(piece.uid);
        pieces.push(piece);
      }
    }
    let stage = candidates.length;
    for (const alternative of alternatives) {
      const plan = yield* planLayoutSteps(m, ps, alternative.set, LAYOUT_PARAMS, { measure: true });
      if (plan.size === base.size) {
        plan.lineup = new Set(alternative.set.map(p => p.uid));
        plan.swaps = alternative.swaps;
        if (alternative.lowerCoreTier) plan.lowerCoreTier = true;
        if (alternative.guardedContact) plan.guardedContact = true;
        if (alternative.confirmMinorBridge) plan.confirmMinorBridge = true;
        if (alternative.confirmReserveSwap) plan.confirmReserveSwap = true;
        candidates.push(plan);
        if (alternative === single) stage++;
        for (const p of alternative.ins) if (!known.has(p.uid)) {
          known.add(p.uid);
          pieces.push(p);
        }
      }
      if (ps._botCompactReserve && plan.size === base.size && alternative === single) {
        // [ASSUMED] Recalculate both lane contacts for the owned one-piece alternative
        // so a side-grade is not evaluated solely in the default layout.
        const coordinated = yield* visibleWaveFormationSteps(m, ps, alternative.set, plan, ctx, []);
        for (const other of coordinated) {
          other.lineup = plan.lineup;
          other.swaps = plan.swaps;
        }
        candidates = distinctPlans([...candidates, ...coordinated]);
      }
      if (ps._botStableSubstitution && m.round >= 10 && alternative === single && alternative.swaps.length === 1) {
        // [ASSUMED] Hold the existing protection and firing angles while
        // checking a direct substitute. A full rearrangement is a separate option.
        const [[out, incoming]] = alternative.swaps;
        const piece = alternative.ins.find(p => p.uid === incoming);
        const key = base.get(out);
        if (key && piece && ps._legal(piece, ...parseKey(key))) {
          const direct = new LayoutPlan(base);
          for (const [uid, dir] of base.dirs) direct.dirs.set(uid, dir);
          direct.delete(out);
          direct.dirs.delete(out);
          direct.set(incoming, key);
          direct.dirs.set(incoming, planDir(base, out));
          direct.lineup = new Set(alternative.set.map(p => p.uid));
          direct.swaps = alternative.swaps;
          if (distinctPlans([...candidates, direct]).length > candidates.length) candidates.push(direct);
          if (!known.has(piece.uid)) {
            known.add(piece.uid);
            pieces.push(piece);
          }
        }
      }
    }
    if (ps._botSurvivalLineups && positioned && !ps._botSurvivalStackOption && !ps._botFrontlinePriority) {
      if (distinctPlans([...candidates, base]).length > candidates.length) candidates.push(base);
    }
    if (ps._botSurvivalContact && m.round >= 5 && m.round <= 10) {
      const refined = yield* contactCandidatePlansSteps(m, ps, chosen, [positioned || base], { budget: 2 });
      if (refined.length > 1 && distinctPlans([...candidates, refined[1]]).length > candidates.length) candidates.push(refined[1]);
    }
    // [ASSUMED] Offer a layout tuned to reduce severe leakage on any one visible route.
    if (ps._botSurvivalLanes && m.round >= 6 && new Set(ctx.model.routes.map(route => route.tiles.join('|'))).size > 1) {
      const balanced = yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, laneRisk: 1.5 }, { measure: true });
      if (balanced.size === base.size && distinctPlans([...candidates, balanced]).length > candidates.length) candidates.push(balanced);
    }
    if (ps._botSurvivalLayerFit && m.round >= 8 && ctx.model.routes.length) {
      // [ASSUMED] Weight an active offensive bond by the current wave's
      // targets and the damage dealers that could actually receive its effect.
      const assisted = { unitBonus: rec => Math.min(12, effDps(ctx.model, rangeRec(ps, rec)) / 35) };
      const lineup = chooseLineup(m, ps, { ...ctx, coopDps: 1.5, ordinaryBondValue: assisted }).set;
      const [alt] = lineupDiffs(chosen, [lineup]);
      if (alt && !alternatives.some(a => a.set.every(p => lineup.includes(p)))) {
        const plan = yield* planLayoutSteps(m, ps, alt.set, LAYOUT_PARAMS, { measure: true });
        if (plan.size === base.size) {
          plan.lineup = new Set(alt.set.map(p => p.uid));
          plan.swaps = alt.swaps;
          candidates.push(plan);
          for (const p of alt.ins) if (!known.has(p.uid)) {
            known.add(p.uid);
            pieces.push(p);
          }
        }
      }
    }
    // [ASSUMED] Test a protected ranged tile covering an exposed blocker
    // as an extra candidate. It must cleanly clear to qualify for 联防.
    if (!cleanRear && (ps._botRelayCoveredFire || ps._botEmergencyRelay)) {
      cleanRear = firingContactAlternative(m, ps, chosen, positioned || base);
    }
    if (cleanRear && distinctPlans([...candidates, cleanRear]).length > candidates.length) candidates.push(cleanRear);
    const contactHealing = ps._botContactHealing
      ? contactHealingAlternative(m, ps, chosen, positioned || base, ps._botContactHealingPlatform) : null;
    if (contactHealing && distinctPlans([...candidates, contactHealing]).length > candidates.length) {
      candidates.push(contactHealing);
    }
    const flankContact = ps._botFlankingMeleeContact ? flankingMeleeAlternative(m, ps, chosen, positioned || base) : null;
    if (flankContact) candidates = distinctPlans([...candidates, flankContact]);
    const reserveDefense = ps._botLateReserveShield ? lateReserveShield(m, ps, chosen, positioned || base)
      : ps._botLateReserveMedic ? lateReserveMedic(m, ps, chosen, positioned || base) : null;
    if (reserveDefense && distinctPlans([...candidates, reserveDefense.plan]).length > candidates.length) {
      candidates.push(reserveDefense.plan);
      if (!known.has(reserveDefense.incoming.uid)) pieces.push(reserveDefense.incoming);
      if (ps._botLateReserveMedic) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.reserveMedicOffered = reserveDefense.incoming.id;
        ps._botBudget = budget;
      }
    }
    const byUid = new Map(pieces.map(p => [p.uid, p]));
    if (ctx.lockedCore) {
      const core = lineupBonds(m, ps, chosen)[ctx.lockedCore];
      candidates = candidates.filter(plan => !plan.lineup || preservesDedicatedCore(m, ps, ctx.lockedCore, core,
        [...plan.lineup].map(uid => byUid.get(uid)), plan.lowerCoreTier));
    }
    if (transitionContact && ps._botKeepBestOrdinaryContact && candidates.includes(hazardContact)) {
      // Let the original layouts finish before the guarded candidate can
      // prune one of them or stop the adaptive run with a clean clear.
      candidates = [...candidates.filter(plan => plan !== hazardContact), hazardContact];
    }
    let contactRisks = null;
    const guarded = ps._botForecastSummonSwap && m.round >= 8 && ps._botPreviewFrontTokens;
    const screened = guarded ? previewSummonScreen(m, ps, byUid, base) : null;
    if (screened && distinctPlans([...candidates, screened.plan]).length > candidates.length) {
      candidates.push(screened.plan);
    }
    const withSummonScreen = (ps._botSummonScreen || guarded) && ps._botPreviewFrontTokens;
    const preparedBoards = withSummonScreen ? new Map(candidates.map(plan => {
      if (plan === screened?.plan) return [plan, screened.board];
      const board = plannedBoard(byUid, plan);
      // A legal, already held summon can cover a ranged operator on the route.
      plan.summonMoves = previewFrontTokens(m, ps, board);
      return [plan, board];
    })) : null;
    if (ps._botFrontlinePriority) {
      const reference = frontlineLayoutProfile(m, ps, base, byUid, withSummonScreen ? base.summonMoves : undefined);
      const risks = ps._botRequireScreen || ps._botSafetyTie ? new Map() : null;
      candidates = candidates.filter(plan => {
        const profile = frontlineLayoutProfile(m, ps, plan, byUid, withSummonScreen ? plan.summonMoves : undefined);
        risks?.set(plan, profile.risk);
        return profile.risk <= reference.risk && (!ps._botRangedHighGround || profile.high >= Math.min(reference.high, profile.ranged));
      });
      if (risks && ps._botRequireScreen) {
        // [ASSUMED] Compare only candidates with the fewest exposed first
        // contacts among the formations that retain their high platforms.
        const conditional = plan => plan === cleanRear || plan === contactHealing || plan === hazardContact || plan === flankContact
          || plan === reserveDefense?.plan
          || (ps._botGuardedLaneMustImprove && plan.guardedContact);
        const safest = Math.min(...candidates.filter(plan => !conditional(plan)).map(plan => risks.get(plan)));
        candidates = candidates.filter(plan => conditional(plan) ? risks.get(plan) <= safest : risks.get(plan) === safest);
      }
      if (risks && ps._botSafetyTie) contactRisks = candidates.map(plan => risks.get(plan) || 0);
    }
    if (candidates.some(plan => plan.lowerCoreTier)) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.lowerCoreTierOffered = true;
      ps._botBudget = budget;
    }
    const inputs = [];
    const confirmNearRelay = ps._botConfirmBountyRelay && ps.bounties?.length > 0
      ? (ps._botConfirmBountyRelay === 'near-clear' ? true : 'projected-clean') : ps._botConfirmNearRelay;
    const preserveContact = (ps._botInfectionPreserveLayers && infectionContact)
      || (ps._botTransitionContactPreserveLayers && transitionContact) || skillSupportedContact
      || (typedRangedContact && !ps._botTypedRangedReview);
    const triage = ps._botLateContactTriage && candidates.includes(contactHealing);
    const strictContact = preserveContact ? hazardContact : flankContact || reserveDefense?.plan || (triage ? contactHealing : null);
    const strictHazardLayers = !!strictContact && candidates.includes(strictContact);
    const comparesLayers = ps._botConfirmPublicPrepLayers || confirmNearRelay || strictHazardLayers;
    const layerInputs = comparesLayers || ps._botIndependentLayerRelay ? new Map() : null;
    const layerSeat = layerInputs ? Object.assign(Object.create(ps), {
      _botSurvivalPrepLayers: true, _botVisiblePrepBondLayers: true,
    }) : null;
    for (const plan of candidates) {
      const board = preparedBoards?.get(plan) ?? plannedBoard(byUid, plan);
      if (ps._botPreviewFrontTokens && !withSummonScreen) plan.summonMoves = previewFrontTokens(m, ps, board);
      if (ps._botPreviewAllTokens) {
        plan.summonMoves = yield* previewExtraTokenMoves(m, ps, board, plan.summonMoves || []);
      }
      const swaps = ps._botPreviewBenchSwaps || plan.confirmReserveSwap ? plan.swaps : undefined;
      inputs.push(visibleBattleOptions(m, passiveTierForecast || ps, board, swaps));
      if (layerSeat) layerInputs.set(plan, visibleBattleOptions(m, layerSeat, board, swaps));
    }
    if (ps._botSummonContactCandidate && ps._botPreviewFrontTokens && inputs[0]) {
      const reference = candidates[0];
      const board = plannedBoard(byUid, reference);
      const moves = previewFrontTokens(m, ps, board, true);
      const previous = reference.summonMoves || [];
      // [ASSUMED] Compare closer summons with the same operator positions.
      if (moves.length && (moves.length !== previous.length || moves.some((move, index) => move.key !== previous[index].key))) {
        const input = visibleBattleOptions(m, ps, board, ps._botPreviewBenchSwaps ? reference.swaps : undefined);
        if (input) {
          const trial = new LayoutPlan(reference);
          for (const [uid, dir] of reference.dirs) trial.dirs.set(uid, dir);
          trial.lineup = reference.lineup;
          trial.swaps = reference.swaps;
          trial.summonMoves = moves;
          candidates.push(trial);
          inputs.push(input);
          contactRisks?.push(contactRisks[0] || 0);
        }
      }
    }
    if ((ps._botHybridSummonPreview || ps._botRound7ExtraTokenPreview) && inputs[0]) {
      const reference = candidates[0];
      const board = plannedBoard(byUid, reference);
      const original = previewFrontTokens(m, ps, board);
      const moves = yield* previewExtraTokenMoves(m, ps, board, original);
      if (moves.length > original.length) {
        const input = visibleBattleOptions(m, ps, board, ps._botPreviewBenchSwaps ? reference.swaps : undefined);
        if (input) {
          const trial = new LayoutPlan(reference);
          trial.dirs = new Map(reference.dirs);
          trial.lineup = reference.lineup;
          trial.swaps = reference.swaps;
          trial.summonMoves = moves;
          trial.keepSummonPlan = true;
          candidates.splice(1, 0, trial);
          inputs.splice(1, 0, input);
          contactRisks?.splice(1, 0, contactRisks[0] || 0);
          stage++;
        }
      }
    }
    if (inputs.length < 2 || !inputs.every(Boolean)) {
      yield* applyPlanSteps(m, ps, chosen, candidates[0]);
      return null;
    }
    const confirmMinorBridge = candidates.some(plan => plan.confirmMinorBridge);
    if (confirmMinorBridge && ps._botTransitionLitMinorBridge === 'formed') {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.formedCoreMinorOffered = true;
      ps._botBudget = budget;
    }
    const confirmReserveSwap = candidates.some(plan => plan.confirmReserveSwap);
    const confirmEarlySplit = !!earlySplit && candidates.includes(earlySplit);
    const confirmBlockerSwap = !!blockerSwap && candidates.includes(blockerSwap);
    const confirmHeavyGateFacing = !!heavyGateFacing && candidates.includes(heavyGateFacing);
    if (confirmHeavyGateFacing && ps._botHeavyGateFacing === 'paired') {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.pairedGateFacingOffered = true;
      ps._botBudget = budget;
    }
    const confirmHitFacing = !!hitFacing && candidates.includes(hitFacing);
    const confirmStealthContact = !!stealthContact && candidates.includes(stealthContact);
    const confirmHazardContact = !!hazardContact && candidates.includes(hazardContact);
    const confirmHealing = triage || (ps._botBleedContactHealing && !!contactHealing && candidates.includes(contactHealing));
    const confirmFlankContact = !!flankContact && candidates.includes(flankContact);
    const confirmFormation = confirmMinorBridge || confirmEarlySplit || confirmReserveSwap || confirmBlockerSwap
      || confirmHeavyGateFacing || confirmStealthContact || confirmHazardContact || confirmHitFacing || confirmHealing || confirmFlankContact;
    const preciseFormation = (confirmMinorBridge && ps._botPreciseMinorBridge) || confirmEarlySplit || confirmReserveSwap
      || confirmBlockerSwap || confirmHeavyGateFacing || confirmStealthContact || confirmHazardContact || confirmHitFacing
      || confirmHealing || confirmFlankContact;
    const correctPublicBatches = ps._botCorrectLateBatches || ps._botCorrectBountyBatches;
    let correctedSpawns = null;
    if (ps._botConfirmVisibleTiming || ps._botPreciseUniteGuard || preciseFormation || confirmNearRelay
      || correctPublicBatches || ps._botConfirmCorrectedBountyRelay) {
      const exact = Object.assign(Object.create(ps), {
        _botPreciseVisibleWave: true, _botTemplateSpawnOrder: true, _botSurvivalBountyTiming: true,
      });
      const preview = visibleBattleOptions(m, exact, preparedBoards?.get(candidates[0])
        ?? plannedBoard(byUid, candidates[0]));
      const batches = (spawns, preserveOrder) => {
        const signature = spawns.map(spawn => [spawn.enemyKey, spawn.routeIndex, spawn.count,
          Math.round(1e6 * spawn.time), Math.round(1e6 * spawn.interval)].join('|'));
        // The published template order determines ties when batches cross
        // on the same tick, even when all individual batches match.
        return (preserveOrder ? signature : signature.sort()).join(';');
      };
      const preserveOrder = ps._botCheckVisibleSpawnOrder || preciseFormation || confirmNearRelay;
      if (preview && batches(inputs[0].spawns, preserveOrder) !== batches(preview.spawns, preserveOrder)) {
        correctedSpawns = preview.spawns;
      }
      if (correctedSpawns && correctPublicBatches
        && batches(inputs[0].spawns, false) !== batches(correctedSpawns, false)) {
        // [ASSUMED] Use corrected public batches in the initial comparison
        // only when they change route or arrival, not for an order-only tie.
        for (const input of inputs) input.spawns = correctedSpawns;
        for (const input of layerInputs?.values() || []) if (input) input.spawns = correctedSpawns;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        if (ps._botCorrectBountyBatches) budget.correctedBountyBatches = true;
        else budget.correctedLateBatches = true;
        ps._botBudget = budget;
      }
    }
    const cap = rehearsalCap(inputs[0].timeLimit);
    // [ASSUMED] After a clear with ample time left, compare layers before
    // shaving off more seconds. Leaks and kills keep their priority.
    const limit = inputs[0].timeLimit;
    const timeMargin = ps._botEarlyLayerMargin ? Math.max(12, limit / 4) : 12;
    const goodClearTime = (ps._botSafeLayerTime || ps._botEarlyLayerMargin || gateStack) && Number.isFinite(limit)
      ? Math.max(0, limit - timeMargin) : 0;
    const assistReady = (ps._botAssistReady || ps._botEmergencyRelay || ps._botHealthyRelay) && m.alivePlayers().length > 1
      ? (ps._botHealthyRelay ? 'healthy-damage' : ps._botAssistDamage || ps._botEmergencyRelay ? 'damage' : true) : false;
    const assistRouteWeights = ps._botUniteRouteCoverage ? uniteRouteFire(m, ps, candidates, byUid, ctx.model) : null;
    const contactSurvivalIndex = transitionContact && ps._botTransitionSurvivalContact
      ? candidates.indexOf(hazardContact) : -1;
    const cleanPlan = contactSurvivalIndex < 0 && transitionContact && ps._botTransitionContactClean && candidates.includes(hazardContact)
      ? hazardContact : cleanRear;
    const cleanOnly = cleanPlan ? candidates.indexOf(cleanPlan) : -1;
    const relayWorkTie = !!ps._botRelayWorkTie && !confirmFormation && !ps._botSharedSeedRehearsals
      && !ps._botConfirmVisibleTiming && !ps._botConfirmPublicPrepLayers && !confirmNearRelay
      && !ps._botGuardedLaneMustImprove && !ps._botConfirmLateWave && !ps._botConfirmCloseClear;
    // RehearsalRun accepts at most eight candidates in the initial stage.
    stage = Math.min(stage, 8);
    let limits = candidates.length > stage || ps._botCombatFirst || ps._botHealthyRelay || assistRouteWeights || comparesLayers
      ? { stage: candidates.length > stage ? stage : 0, combatFirst: !!ps._botCombatFirst,
        goodClearTime, clearTimeBand: gateStack ? ps._botGateClearBand || 0 : 0, contactRisks, assistReady,
        assistRouteWeights, cleanOnly, requireCleanConfirmation: cleanPlan !== cleanRear,
        contactSurvivalIndex,
        confirmLateWave: !!ps._botConfirmLateWave,
        confirmCloseClear: !!ps._botConfirmCloseClear, leakDamageTie: !!ps._botLeakDamageTie,
        requireFewerLeaks: ps._botGuardedLaneMustImprove || contactHealing || confirmFormation ? candidates.map(plan =>
          plan === contactHealing || plan === earlySplit || plan === blockerSwap || plan === heavyGateFacing
          || plan === stealthContact || plan === hazardContact || plan === hitFacing || plan === flankContact
          || !!plan.confirmMinorBridge || !!plan.confirmReserveSwap
          || (ps._botGuardedLaneMustImprove && !!plan.guardedContact)) : null,
        guardedMinGain: ps._botGuardedMinGain || Number(confirmFormation),
        guardUniteWork: !!(ps._botGuardUniteWork || confirmFormation || relayWorkTie) && m.alivePlayers().length > 1,
        preserveGuardedLayers: !!ps._botPreserveGuardedLayers || confirmReserveSwap || confirmBlockerSwap
          || confirmHeavyGateFacing || confirmStealthContact || confirmHazardContact || confirmHitFacing || confirmHealing
          || confirmFlankContact || relayWorkTie,
        relayWorkTie,
        repeatableGuard: !!ps._botRepeatableGuard,
        guardOnlyForRelay: !!ps._botGuardOnlyForRelay,
        resistUniteWork: !!ps._botResistUniteWork,
        prepLayerGains: ps._botPreparedLayerTie || gateStack || ps._botPrepSellPriceTie
          ? inputs.map(input => input.preparedLayerGain || 0) : null,
        sharedSeedRehearsals: !!ps._botSharedSeedRehearsals || confirmFormation,
        correctedSpawns: ps._botConfirmVisibleTiming ? correctedSpawns : null,
        bountyRelaySpawns: ps._botConfirmCorrectedBountyRelay ? correctedSpawns : null,
        reviewCleanBounty: !!ps._botReviewCleanBounty,
        correctedLayerInputs: ps._botConfirmPublicPrepLayers ? candidates.map(plan => layerInputs.get(plan)) : null,
        confirmLayerRelay: !!ps._botConfirmLayerRelay,
        strictHazardLayerIndex: strictHazardLayers ? candidates.indexOf(strictContact) : -1,
        strictHazardLayerInputs: strictHazardLayers ? candidates.map(plan => layerInputs.get(plan)) : null,
        correctedGuardSpawns: ps._botPreciseUniteGuard || preciseFormation ? correctedSpawns : null,
        relayLayerInputs: confirmNearRelay ? candidates.map(plan => layerInputs.get(plan)) : null,
        relaySpawns: confirmNearRelay ? correctedSpawns : null,
        confirmProjectedClean: confirmNearRelay === 'projected-clean' } : null;
    if (limits && ps._botKeepBestOrdinaryContact && cleanPlan === hazardContact && cleanOnly >= 0
      && limits.requireFewerLeaks?.filter(Boolean).length === 1) {
      limits.ordinaryContactFallback = cleanOnly;
    }
    if (limits && ps._botConfirmedGateStackRound === m.round) {
      const gateSeat = Object.assign(Object.create(ps), {
        _botPreciseVisibleWave: true, _botTemplateSpawnOrder: true, _botSurvivalBountyTiming: true,
        _botSurvivalPrepLayers: true, _botVisiblePrepBondLayers: true,
      });
      const canRelocate = ps._botConfirmedGateRelocation === true;
      limits.gateReviews = new Map();
      for (const reference of candidates.slice(0, stage)) {
        if (reference.lineup || reference.summonMoves?.length) continue;
        const plan = yield* positionPlanSteps(m, ps, chosen, reference, { ...ctx, stackCoverage: 'routes' },
          canRelocate ? { maxMoved: 2 } : { facingOnly: true });
        if (!plan) continue;
        if (canRelocate) {
          const before = frontlineLayoutProfile(m, ps, reference, byUid);
          const after = frontlineLayoutProfile(m, ps, plan, byUid);
          if (after.risk > before.risk || after.high < before.high) continue;
        }
        const initial = visibleBattleOptions(m, gateSeat, plannedBoard(byUid, reference));
        const candidate = visibleBattleOptions(m, gateSeat, plannedBoard(byUid, plan));
        if (initial && candidate) limits.gateReviews.set(reference, { plan, reference: initial, candidate });
      }
    }
    if (ps._botLatePromotionFormation?.round === m.round) {
      const saved = restoreOwnedFormation(ps, chosen, ps._botLatePromotionFormation.positions);
      const core = ctx.lockedCore ? lineupBonds(m, ps, chosen)[ctx.lockedCore] : null;
      const keepsCore = saved && (preservesDedicatedCore(m, ps, ctx.lockedCore, core, saved.set)
        || (ps._botKeepPromotedFormation && lineupBonds(m, ps, saved.set)[ctx.lockedCore]?.active));
      if (keepsCore) {
        saved.plan.contactIncoming = saved.incoming.map(piece => piece.uid);
        pressureContactReview = { plan: saved.plan, type: 'promotion', incoming: saved.incoming };
      }
    }
    const winningContactType = [
      [ps._botReviewContactReserveOnWinner, 'contact-reserve'],
      [ps._botReviewContactMedicOnWinner, 'contact-medic'],
      [ps._botReviewContactArmorOnWinner, 'contact-armor'],
      [ps._botReviewAirAimOnWinner && !ps._botKeepCoveredContactBeforeAirAim, 'air-route'],
      [ps._botReviewCoveredContactOnWinner, 'covered-contact'],
      [ps._botReviewAirAimOnWinner, 'air-route'],
      [ps._botReviewContactSkillOnWinner, 'contact-skill'],
      [ps._botReviewDamageReserveOnWinner, 'contact-damage-reserve'],
      [ps._botReviewMeleeFlankOnWinner, 'melee-flank'],
    ].find(([enabled]) => enabled)?.[1];
    if (ps._botPriorContact?.round === m.round || pressureContactReview) {
      const previous = ps._botPriorContact?.round === m.round
        ? restoreOwnedFormation(ps, chosen, ps._botPriorContact.positions) : null;
      const plan = pressureContactReview?.plan ?? (previous && !previous.incoming.length ? previous.plan : null);
      const type = pressureContactReview?.type ?? 'prior';
      if (plan && (type === 'promotion' || distinctPlans([...candidates, plan]).length > candidates.length)) {
        const seat = Object.assign(Object.create(ps), {
          _botPreciseVisibleWave: true, _botTemplateSpawnOrder: true, _botSurvivalBountyTiming: true,
          _botSurvivalPrepLayers: true, _botVisiblePrepBondLayers: true,
        });
        const incoming = pressureContactReview?.incoming;
        const reviewPieces = incoming?.length ? new Map([...byUid, ...incoming.map(piece => [piece.uid, piece])]) : byUid;
        const board = plannedBoard(reviewPieces, plan);
        plan.summonMoves = ps._botPreviewFrontTokens ? previewFrontTokens(m, ps, board) : [];
        if (ps._botPreviewAllTokens) plan.summonMoves = yield* previewExtraTokenMoves(m, ps, board, plan.summonMoves);
        const prior = frontlineLayoutProfile(m, ps, plan, reviewPieces, plan.summonMoves);
        const alternate = visibleBattleOptions(m, seat, board, plan.swaps);
        const reviews = new Map();
        const references = type === 'promotion' ? candidates : candidates.slice(0, stage);
        for (const reference of references) {
          if (!alternate || (reference.lineup && type !== 'promotion')) continue;
          if (type === 'promotion' && distinctPlans([reference, plan]).length < 2) continue;
          const safety = frontlineLayoutProfile(m, ps, reference, byUid, reference.summonMoves);
          if (prior.risk > safety.risk || prior.high < safety.high) continue;
          const initial = visibleBattleOptions(m, seat, preparedBoards?.get(reference) ?? plannedBoard(byUid, reference),
            type === 'promotion' ? reference.swaps : undefined);
          if (initial) reviews.set(reference, { type, plan, reference: initial, candidate: alternate });
        }
        if (reviews.size) {
          plan.contactReviewType = type;
          (limits ??= {}).contactReviews = reviews;
          const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
          budget[CONTACT_REVIEW_BUDGET[type].offered] = true;
          ps._botBudget = budget;
        }
      }
    } else if (winningContactType) {
      const type = winningContactType;
      const airFallback = type === 'covered-contact' && ps._botReviewAirAimOnWinner && ps._botKeepCoveredContactBeforeAirAim;
      const reserveReview = type === 'contact-reserve' || type === 'contact-damage-reserve';
      const seat = Object.assign(Object.create(ps), {
        _botPreciseVisibleWave: true, _botTemplateSpawnOrder: true, _botSurvivalBountyTiming: true,
        _botSurvivalPrepLayers: true, _botVisiblePrepBondLayers: true,
      });
      if (type === 'contact-armor') seat._botReviewTypedBlockers = 'mixed';
      const coverWithSummons = type === 'covered-contact' && ps._botReviewCoveredContactWithSummons;
      const keepSummons = type === 'contact-skill' || type === 'air-route' || coverWithSummons
        || (type === 'contact-damage-reserve' && ps._botLateDamageReserve)
        || (type === 'contact-medic' && ps._botReviewContactMedicWithSummons);
      const reviews = new Map();
      const allStages = keepSummons || reserveReview || type === 'covered-contact';
      const aimAtFlight = reference => skillFacingAlternative(m, seat, chosen, reference, {
        focusContact: true, actualRange: true, airPressure: true, airRelocate: ps._botReviewAirRelocate,
      });
      for (const reference of allStages ? candidates : candidates.slice(0, stage)) {
        if (reference.lineup || (!keepSummons && reference.summonMoves?.length)) continue;
        const reserve = type === 'contact-reserve' ? lateReserveShield(m, seat, chosen, reference)
          : type === 'contact-damage-reserve' ? contactDamageReserve(m, seat, chosen, ctx, reference) : null;
        let plan;
        switch (type) {
          case 'contact-reserve':
          case 'contact-damage-reserve': plan = reserve?.plan; break;
          case 'contact-medic': plan = contactHealingAlternative(m, seat, chosen, reference, true); break;
          case 'contact-armor': plan = pressureBlockerSwap(m, seat, chosen, reference); break;
          case 'covered-contact': plan = coveredContactAlternative(m, seat, chosen, reference, true); break;
          case 'air-route': plan = aimAtFlight(reference); break;
          case 'contact-skill': plan = skillFacingAlternative(m, seat, chosen, reference, { focusContact: true, actualRange: true }); break;
          default: plan = flankingMeleeAlternative(m, ps, chosen, reference);
        }
        let reviewType = type;
        if (!plan && airFallback) {
          plan = aimAtFlight(reference);
          reviewType = 'air-route';
        }
        if (!plan) continue;
        const incoming = reserve?.incoming;
        const trialPieces = incoming ? new Map(byUid).set(incoming.uid, incoming) : byUid;
        const before = frontlineLayoutProfile(m, ps, reference, byUid);
        const after = frontlineLayoutProfile(m, ps, plan, trialPieces);
        if (after.risk > before.risk || after.high < before.high) continue;
        const initialBoard = plannedBoard(byUid, reference);
        const candidateBoard = plannedBoard(trialPieces, plan);
        let summonMoves = reference.summonMoves || [];
        if (coverWithSummons && reviewType === 'covered-contact' && !summonMoves.length) {
          const withSummons = new Map(initialBoard);
          summonMoves = yield* previewExtraTokenMoves(m, ps, withSummons, []);
        }
        if (keepSummons && summonMoves.length) {
          const available = [...ps.board.values(), ...ps.hand, ...ps.temp];
          const moves = summonMoves.map((move, i) => {
            const token = available.find(piece => piece?.kind === 'token' && piece.id === move.id && piece.ownerUid === move.ownerUid);
            return token && !candidateBoard.has(move.key)
              ? [move.key, { ...token, uid: -1 - i, count: 1, dir: move.dir }]
              : null;
          });
          if (moves.some(move => !move)) continue;
          for (const [key, token] of moves) {
            initialBoard.set(key, token);
            candidateBoard.set(key, token);
          }
          plan.summonMoves = summonMoves;
          plan.keepSummonPlan = reference.keepSummonPlan || (coverWithSummons && reviewType === 'covered-contact');
        }
        const initial = visibleBattleOptions(m, seat, initialBoard);
        const candidate = visibleBattleOptions(m, seat, candidateBoard, reserve?.plan.swaps);
        if (!initial || !candidate) continue;
        if (incoming) plan.contactIncoming = [incoming.uid];
        plan.contactReviewType = reviewType;
        const protectMovedUnit = (reviewType === 'covered-contact' && ps._botKeepCoveredBlockerAlive)
          || (reviewType === 'air-route' && ps._botReviewAirRelocate);
        const holdUid = protectMovedUnit ? [...plan.keys()].find(uid => plan.get(uid) !== reference.get(uid)) : null;
        reviews.set(reference, { type: reviewType, plan, reference: initial, candidate, holdUid });
      }
      if (reviews.size) {
        (limits ??= {}).contactReviews = reviews;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        for (const { type: offeredType } of reviews.values()) budget[CONTACT_REVIEW_BUDGET[offeredType].offered] = true;
        ps._botBudget = budget;
      }
    } else if (ps._botIndependentLayerRelay && layerInputs) {
      // [ASSUMED] Give the usual winner one independent clean-clear check.
      // The alternate must be a normal formation with useful prep gains.
      const ordinary = candidates.slice(0, stage).filter(plan => !plan.lineup && !plan.guardedContact);
      const hasInput = ordinary.filter(plan => layerInputs.get(plan)?.players[0]);
      const layersOf = plan => activatedLayers(layerInputs.get(plan).players[0].bonds);
      const ranked = hasInput.slice().sort((a, b) => layersOf(b) - layersOf(a));
      const reviews = new Map();
      const reviewClean = !!ps._botIndependentLayerRelayClean;
      for (const reference of hasInput) {
        const projected = layersOf(reference);
        const current = activatedLayers(inputs[candidates.indexOf(reference)].players[0].bonds);
        if (reviewClean && projected < current + 4) continue;
        const alternate = ranked.find(plan => plan !== reference && layersOf(plan) >= projected + (reviewClean ? 0 : 4));
        if (!alternate) continue;
        const plan = new LayoutPlan(alternate);
        plan.dirs = new Map(alternate.dirs);
        plan.summonMoves = alternate.summonMoves;
        plan.contactReviewType = 'layer-relay';
        reviews.set(reference, { type: 'layer-relay', plan, reference: layerInputs.get(reference), candidate: layerInputs.get(alternate) });
      }
      if (reviews.size) {
        (limits ??= {}).contactReviews = reviews;
        limits.reviewUncertainLayerClear = reviewClean;
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.layerRelayOffered = true;
        ps._botBudget = budget;
      }
    }
    const job = createRehearsalJob(m, ps, pieces, candidates, inputs, null, cap, limits);
    if (!defer) job.run();
    yield* applyPlanSteps(m, ps, defer ? chosen : pieces, defer ? candidates[0] : job.best);
    return job;
  }
  if (final && assault && ps._botVisibleBossPlacement && ps._botPlayerView) {
    const base = yield* planLayoutSteps(m, ps, chosen, layout);
    let alternate = ps._botVisibleBossReserve
      ? faDamageLineups(m, ps, chosen, ctx, true).find(row => row.swaps.length === 1) : null;
    let layerPlan = null;
    let layerTarget = null;
    let partialSwap = null;
    if (ps._botVisibleGateCandidate && m.round === m.gd.bossRound) {
      const target = hiddenCoreLayerTarget(m, ps);
      const active = target == null ? 0 : activatedLayers(lineupBonds(m, ps, chosen));
      const shortfall = target == null ? 0 : target - active;
      const margin = ps._botHiddenLayerMargin || 100;
      if (shortfall > 0 && shortfall <= margin) {
        layerTarget = target;
        layerPlan = yield* positionPlanSteps(m, ps, chosen, base, { ...ctx, stackCoverage: true, stackBoss: true });
        const [swap] = lineupDiffs(chosen, [hiddenCoreLayerSwap(m, ps, chosen, ctx, target, ps._botHiddenLayerMargin || 80)]);
        if (swap) alternate = swap;
        else if (ps._botPartialGateCandidate && shortfall > 5) {
          const sharedTarget = active + Math.max(5, Math.ceil(shortfall * 0.4));
          [partialSwap] = lineupDiffs(chosen, [hiddenCoreLayerSwap(m, ps, chosen, ctx, sharedTarget, margin)]);
        }
      }
    }
    let alternates = [alternate, partialSwap].filter(Boolean);
    if ((ps._botHiddenBenchChoices && m.round === m.gd.hiddenRound)
      || (ps._botFinalBenchChoices && m.round === m.gd.bossRound)) {
      const deployed = new Set(chosen.map(piece => piece.uid));
      const bench = ps.allChess().filter(piece => !deployed.has(piece.uid));
      const core = ctx.lockedCore ? lineupBonds(m, ps, chosen)[ctx.lockedCore] : null;
      // [ASSUMED] Compare a few actual reserve operators against the
      // announced boss, keeping the dedicated alliance intact.
      const extras = benchSwaps(m, ps, { ...ctx, faDps: 3 }, chosen, bench, undefined, true)
        .filter(row => preservesDedicatedCore(m, ps, ctx.lockedCore, core, row.set))
        .slice(0, 3);
      alternates = lineupDiffs(chosen, [...alternates.map(row => row.set), ...extras.map(row => row.set)]);
    }
    const copyPair = equippedCopyPairLineup(m, ps, chosen, ctx);
    if (copyPair) alternates = lineupDiffs(chosen, [...alternates.map(row => row.set), copyPair]);
    const plan = yield* visibleBossPlacement(m, ps, chosen, base, layout, { alternates, layerPlan, layerTarget });
    const pieces = plan.lineup ? [...new Set([...chosen, ...alternates.flatMap(row => row.ins)])] : chosen;
    yield* applyPlanSteps(m, ps, pieces, plan);
    if (ps._botBossTokenMovePreview) yield* previewBossTokenMove(m, ps);
    return null;
  }
  let plans = [];
  // A boss round has no `m.wave`. The already-planned boss group is rehearsed the same way, on its own seed.
  if (final && (m.wave || bossWaveOf(m, ps)) && m.botRehearsal > 0) {
    for (const v of REHEARSAL_VARIANTS) plans.push(yield* planLayoutSteps(m, ps, chosen, { ...(layout ?? LAYOUT_PARAMS), ...v }));
    // §37.33 the leader chain goes right after the default plan, inside the rehearsal budget (Final Assault only)
    const chain = leaderChainPlan(m, ps, chosen, plans[0]);
    if (chain) plans.splice(1, 0, chain);
    // §37.61 a self-bound leader's body plans go in right after the default plan (Final Assault and Hidden Core)
    if (!m.wave && fieldModel(m, ps, true).lead) {
      const body = [];
      for (let i = 0; i < FA_BODY_PLANS; i++) body.push(yield* planLayoutSteps(m, ps, chosen, { ...LAYOUT_PARAMS, ...REHEARSAL_VARIANTS[i % REHEARSAL_VARIANTS.length], body: FA_BODY_WEIGHT }));
      plans.splice(1, 0, ...body);
    }
  } else if (defense) {
    plans.push(defense.plan);
  } else {
    plans.push(yield* planLayoutSteps(m, ps, chosen, layout));
  }
  let rehChosen = chosen;
  let extra = 0;
  if (final && !m.wave && bossWaveOf(m, ps) && m.botRehearsal > 0) {
    const alts = faLineups(m, ps, ctx, chosen);
    if (alts.length) {
      const base = new Set(chosen.map((p) => p.uid));
      for (const pl of plans) pl.lineup = base;
      const altPlans = [];
      for (const a of alts) {
        const pl = yield* planLayoutSteps(m, ps, a.set, { ...LAYOUT_PARAMS, ...REHEARSAL_VARIANTS[0] });
        pl.lineup = new Set(a.set.map((p) => p.uid));
        pl.swaps = [[a.outUid, a.inPiece.uid]];
        altPlans.push(pl);
      }
      plans.splice(1, 0, ...altPlans);
      rehChosen = [...chosen, ...alts.map((a) => a.inPiece)];
      extra = altPlans.length;
    }
  }
  if (candidatePlans && final && m.wave && m.botRehearsal > 1) {
    plans = yield* candidatePlans(m, ps, chosen, plans);
  }
  // §37.37 the positional traits' arrangement goes first (the rehearsal still prefers one that leaks less or kills more)
  if (final && plans.length && (!assault || m.botRehearsal > 0 || ctx.stackBoss)) {
    const pos = yield* positionPlanSteps(m, ps, chosen, plans[0], ctx);
    if (pos) {
      if (plans[0].lineup) pos.lineup = plans[0].lineup;
      plans.splice(assault && m.botRehearsal > 0 ? 1 : 0, 0, pos);
    }
  }
  // §37.62 the damage lineups: their default plan and, for a self-bound leader, the body plan, for a walking one the
  // leader chain; §37.63 the co-op alternatives of a normal round: their default plan — after the candidates the
  // rehearsal takes anyway, which keep their places
  let more = 0;
  const boss = !m.wave && !!bossWaveOf(m, ps);
  if (final && (m.wave || boss) && m.botRehearsal > 0 && plans.length) {
    const lineups = boss ? faDamageLineups(m, ps, chosen, ctx) : coopAltLineups(m, ps, chosen, ctx);
    if (lineups.length) {
      const own = new Set(chosen.map((p) => p.uid));
      for (const pl of plans) if (!pl.lineup) pl.lineup = own;
      const bodyLead = boss && !!fieldModel(m, ps, true).lead;
      const known = new Set(rehChosen.map((p) => p.uid));
      const add = [];
      for (const d of lineups) {
        const lineup = new Set(d.set.map((p) => p.uid));
        const first = yield* planLayoutSteps(m, ps, d.set);
        const second = !boss ? null : bodyLead ? yield* planLayoutSteps(m, ps, d.set, { ...LAYOUT_PARAMS, body: FA_BODY_WEIGHT })
          : leaderChainPlan(m, ps, d.set, first);
        for (const pl of [first, second]) if (pl) { pl.lineup = lineup; pl.swaps = d.swaps; add.push(pl); }
        for (const q of d.ins) if (!known.has(q.uid)) { known.add(q.uid); rehChosen = [...rehChosen, q]; }
      }
      const base = distinctPlans(plans).slice(0, Math.min(8, (adaptive ? 8 : m.botRehearsal) + extra));
      const fresh = distinctPlans([...base, ...add]).slice(base.length);
      plans = [...base, ...fresh];
      more = fresh.length;
    }
  }
  // §37.64 against a plus-shaped strike: the body plan of the default lineup and of each damage lineup once more, spaced —
  // after every other candidate, which keep their places
  const strike = final && !m.wave && bossWaveOf(m, ps) && m.botRehearsal > 0 && plans.length ? fieldModel(m, ps, true).lead?.strike : null;
  if (strike) {
    const own = new Set(chosen.map((p) => p.uid));
    for (const pl of plans) if (!pl.lineup) pl.lineup = own;
    const known = new Set(rehChosen.map((p) => p.uid));
    const spaced = { ...LAYOUT_PARAMS, body: FA_BODY_WEIGHT, strike: FA_STRIKE_PAIR, strikeSafe: FA_STRIKE_SAFE };
    const add = [];
    const first = yield* planLayoutSteps(m, ps, chosen, spaced);
    if (first) { first.lineup = own; add.push(first); }
    for (const d of faDamageLineups(m, ps, chosen, ctx)) {
      const pl = yield* planLayoutSteps(m, ps, d.set, spaced);
      if (pl) { pl.lineup = new Set(d.set.map((p) => p.uid)); pl.swaps = d.swaps; add.push(pl); }
      for (const q of d.ins) if (!known.has(q.uid)) { known.add(q.uid); rehChosen = [...rehChosen, q]; }
    }
    const base = distinctPlans(plans).slice(0, Math.min(8, (adaptive ? 8 : m.botRehearsal) + extra) + more);
    const fresh = distinctPlans([...base, ...add]).slice(base.length);
    plans = [...base, ...fresh];
    more += fresh.length;
  }
  // §37.74 against a leader that blinks past its blocker: the hold plans of the default lineup and of each damage lineup,
  // after every other candidate, which keep their places
  if (final && boss && m.botRehearsal > 0 && plans.length && leaderBlinks(m, ps)) {
    const own = new Set(chosen.map((p) => p.uid));
    for (const pl of plans) if (!pl.lineup) pl.lineup = own;
    const known = new Set(rehChosen.map((p) => p.uid));
    const add = [];
    for (const pl of yield* leaderHoldPlansSteps(m, ps, chosen)) { pl.lineup = own; add.push(pl); }
    for (const d of faDamageLineups(m, ps, chosen, ctx)) {
      for (const pl of yield* leaderHoldPlansSteps(m, ps, d.set)) { pl.lineup = new Set(d.set.map((p) => p.uid)); pl.swaps = d.swaps; add.push(pl); }
      for (const q of d.ins) if (!known.has(q.uid)) { known.add(q.uid); rehChosen = [...rehChosen, q]; }
    }
    const base = distinctPlans(plans).slice(0, Math.min(8, (adaptive ? 8 : m.botRehearsal) + extra) + more);
    const fresh = distinctPlans([...base, ...add]).slice(base.length);
    plans = [...base, ...fresh];
    more += fresh.length;
  }
  // §37.70 a normal round's candidate that feeds the 阿戈尔 devour a piece it knocks out also goes in devour-safe, after every
  // other candidate, which keep their places: the rehearsal takes the twin when it leaks less, else the original's layers;
  // §37.77 the Final Assault's feeding candidates, likewise after every other candidate: the most leader damage wins
  if (final && (m.wave || boss) && m.botRehearsal > 0 && plans.length) {
    const base = distinctPlans(plans).slice(0, Math.min(8, (adaptive ? 8 : m.botRehearsal) + extra) + more);
    const variants = yield* (m.wave ? devourTwinsSteps : devourFeedSteps)(m, ps, rehChosen, base, ctx);
    if (variants.length) {
      const fresh = distinctPlans([...base, ...variants]).slice(base.length);
      plans = [...base, ...fresh];
      more += fresh.length;
    }
  }
  if (final && boss && ps._botFixedBossAimRepair) aimAtFixedLeader(m, ps, rehChosen, plans);
  if ((defer || adaptive) && plans.length > 1) {
    const limits = adaptive ? { stage: 3, tickBudget: 6 * (!m.wave && bossWaveOf(m, ps) ? faRehearsalTicks(m) : rehearsalCap(m.wave?.timeLimit)) } : null;
    const job = yield* createRehearsalSteps(m, ps, rehChosen, plans,
      { delegate, pooled, limits, candidateLimit: (adaptive ? 8 : m.botRehearsal) + extra + more, maxCandidates: Math.min(REHEARSAL_MAX_CANDIDATES, 8 + more) });
    if (!defer && job) job.run();
    yield* applyPlanSteps(m, ps, !defer && job ? rehChosen : chosen, !defer && job ? job.best : plans[0]);
    return job;
  }
  yield* applyPlanSteps(m, ps, rehChosen, plans.length > 1 ? rehearse(m, ps, rehChosen, plans) : plans[0]);
  return null;
}

// ---------------------------------------------------------------------------------------------------
// §37.37 positional traits

/** [ASSUMED] §37.37: a free operator each prep (歌蕾蒂娅 / 余 with 3 in their row), in layers of the focus bond. */
const GIFT_VALUE = 12;
/** [ASSUMED] §37.37: the share of the default plan's layout value a positional placement may give up. */
const POSITION_TOLERANCE = 0.03;

const numOr = (v, d = 0) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d);

/**
 * §37.37 The 特质 of a chess whose gain depends on where it stands, from the garrison data (cached per chess id):
 *   pos      SERVER_ADD_BOND_POSITION — the active bonds of the piece in front (空弦, 引星棘刺) or behind (断崖, 见行者) +n
 *   row      SERVER_ADD_BOND_METHOD same_row (蛇屠箱) — the bond + n per chess in the row
 *   row3     conditionkey character_same_row (歌蕾蒂娅, 余, 蕾缪安) — needs `need` chess in the row, itself included
 *   rowSkill bond_add_type by_charcount_samerow (塑心) — each skill start, + n per chess in the row (capped per battle)
 *   grant    a granted IN_BATTLE layer trait (give_garrison_id; 寒芒克洛丝, 华法琳, 凛御银灰) — the piece in front carries it
 *   mostRight the same, 「同一行最右边」 (远牙) — the rightmost chess of the row carries it
 *   extra    act1autochess_gar_event_addition_cnt (魔王) — the trait gains of the piece in front + n
 *   trigger  SERVER_TRIGGER_ANOTHER scope front (铃兰) — the 获得时 layers of the piece in front again
 *   copy     SERVER_FRONT_SAME_EFFECT_PREP_START / _FIN (白面鸮 / 塞雷娅) — the prep trait of the piece in front again
 * "身前一格" is one tile along the piece's facing, "身后" one tile against it (server/sim/content/support/meta.js
 * frontPiece); 同一行 counts the chess of the board row.
 */
export function positionTraitsOf(m, ps, c, advanced = false) {
  if (!c) return [];
  const cache = m._botPosTraits || (m._botPosTraits = new Map());
  const cacheKey = advanced ? c.chessId + '|directional' : c.chessId;
  if (cache.has(cacheKey)) return cache.get(cacheKey);
  const gd = ps?.gd || m.gd;
  const out = [];
  for (const gid of c.garrisonIds || []) {
    const g = gd.garrison(gid);
    if (!g) continue;
    const bb = g.bb || {}, bs = g.bbStr || {};
    const before = out.length;
    if (g.effectKey === 'SERVER_ADD_BOND_POSITION') out.push({ kind: 'pos', off: bs.dir === 'behind' ? -1 : 1, n: numOr(bb.count) });
    else if (advanced && g.effectKey === 'SERVER_ADD_BOND_POSITION_COUNT_SELL_PRICE') {
      out.push({ kind: 'posSale', off: bs.dir === 'behind' ? -1 : 1, n: numOr(bb.multi, 1) });
    }
    else if (g.effectKey === 'SERVER_ADD_BOND_METHOD' && bs.add_method === 'same_row') out.push({ kind: 'row', bonds: bondList(bs.bond), n: numOr(bb.multi, 1) });
    else if (bs.conditionkey === 'character_same_row') out.push({ kind: 'row3', need: numOr(bb.check_count, 3), g });
    else if (bs.bond_add_type === 'by_charcount_samerow') out.push({ kind: 'rowSkill', cap: numOr(bb.max_add_count_per_battle, 10), n: numOr(bb.bond_add_count_multi, numOr(bb.bond_add_count, 1)) });
    else if ((bs.give_garrison_id ?? bs.give_garrion_id) && g.eventType === 'IN_BATTLE') {
      // a granted trait, targets read from the text as garrisons/battle.js grantTargets does; only one that adds layers
      const g2 = gd.garrison(bs.give_garrison_id ?? bs.give_garrion_id);
      const desc = String(g.desc || '');
      if (g2 && /层数\+/.test(String(g2.desc || '')) && !desc.includes('所有')) {
        out.push(desc.includes('同一行最右边') ? { kind: 'mostRight', g2 } : { kind: 'grant', g2, need: bs.check_bond_id || null });
      }
    } else if (g.effectKey === 'act1autochess_gar_event_addition_cnt') out.push({ kind: 'extra', n: numOr(bb.extra_cnt, 1) });
    else if (g.effectKey === 'SERVER_TRIGGER_ANOTHER' && bs.scope === 'front' && bs.event === 'SERVER_GAIN') out.push({ kind: 'trigger' });
    else if (advanced && g.effectKey === 'SERVER_TRIGGER_FRONT_COUNT' && (bs.event || 'SERVER_GAIN') === 'SERVER_GAIN') {
      out.push({ kind: 'trigger', reach: Math.max(1, Math.min(8, Math.floor(numOr(bb.count, 1)))) });
    }
    else if (g.effectKey === 'SERVER_FRONT_SAME_EFFECT_PREP_START') out.push({ kind: 'copy', event: 'SERVER_PREP_START' });
    else if (g.effectKey === 'SERVER_FRONT_SAME_EFFECT_PREP_FIN') out.push({ kind: 'copy', event: 'SERVER_PREP_FIN' });
    for (let i = before; i < out.length; i++) out[i].on = g.eventType;
  }
  cache.set(cacheKey, out);
  return out;
}

// [ASSUMED] Give a small lineup bonus to a directional pair that can grow the already-active main core.
function stackPairBonus(m, ps, set, focus) {
  const gd = ps.gd || m.gd;
  const entries = set.map(p => ({ uid: p.uid, rec: chessRec(m, p.id, ps) })).filter(p => p.rec);
  let bonus = 0;
  for (const donor of entries) {
    for (const t of positionTraitsOf(m, ps, donor.rec, true)) {
      if (t.kind !== 'pos' && t.kind !== 'copy' && t.kind !== 'trigger') continue;
      for (const partner of entries) {
        if (partner.uid === donor.uid) continue;
        if (t.kind === 'pos' && partner.rec.bonds?.includes(focus)) {
          bonus = Math.max(bonus, t.n);
        } else if (t.kind === 'copy' && engineFor(m, partner.rec, focus)
          && partner.rec.garrisonIds?.some(id => gd.garrison(id)?.eventType === t.event)) {
          bonus = Math.max(bonus, 4);
        } else if (t.kind === 'trigger') {
          bonus = Math.max(bonus, acquireLayers(m, ps, partner.rec).get(focus) || 0);
        }
      }
    }
  }
  return Math.min(8, bonus);
}

/** §37.37 A plan as a board: piece per tile key, tile and facing per uid. */
function planView(plan, pieces) {
  const at = new Map(), keyOf = new Map(), dirOf = new Map(), byUid = new Map(pieces.map((p) => [p.uid, p]));
  for (const [uid, key] of plan) {
    const p = byUid.get(uid);
    if (!p) continue;
    at.set(key, p); keyOf.set(uid, key); dirOf.set(uid, planDir(plan, uid));
  }
  return { at, keyOf, dirOf, byUid };
}

/** The chess `k` tiles in front of a tile along `dir` (negative k: behind), or null. */
function chessAhead(view, key, dir, k = 1) {
  const [r, c] = parseKey(key);
  const [dr, dc] = rotateOffset(0, k, dir);
  const q = view.at.get(tileKey(r + dr, c + dc));
  return q && q.kind === 'chess' ? q : null;
}

function stackPartnerBonds(m, ps, piece) {
  return ps._botGrantedStackPartners && piece.items?.length > 1
    ? pieceBonds(ps.gd || m.gd, piece, m.rules) : chessRec(m, piece.id, ps)?.bonds || [];
}

const rowChess = (view, key) => { const r = parseKey(key)[0]; let n = 0; for (const [k, q] of view.at) if (q.kind === 'chess' && parseKey(k)[0] === r) n++; return n; };

/**
 * §37.37 [ASSUMED] Layers per prep, in focus-bond equivalents, that a prep trait `g` run by `self` (standing on `key`
 * facing `dir`) adds — the value of a 白面鸮 / 塞雷娅 copy. Numbers the text leaves open are estimates: 3 operators
 * gained and 3 refreshes a round, 15 funds spent.
 */
function prepTraitValue(m, ps, view, W, self, key, dir, g, copied = false) {
  const bb = g.bb || {}, bs = g.bbStr || {};
  const sum = (bonds, n) => bonds.reduce((s, b) => s + n * W(b), 0);
  const own = chessRec(m, self.id, ps)?.bonds || [];
  const hand = ps.hand.filter((p) => p && p.kind === 'chess').length;
  switch (g.effectKey) {
    case 'SERVER_ADD_BOND_CHESS_ALL': return sum(own, numOr(bb.count));
    case 'SERVER_ADD_BOND': return sum(bondList(bs.bond), numOr(bb.count));
    case 'SERVER_ADD_MULTIPLE_BOND': { const counts = bondList(bs.count).map(Number); return bondList(bs.bond).reduce((s, b, i) => s + (counts[i] ?? counts[counts.length - 1] ?? 0) * W(b), 0); }
    case 'SERVER_ADD_BOND_METHOD': {
      const per = { shoplv: ps.shop.level, round_gain_char: 3, hand_count: hand, same_row: rowChess(view, key), same_bond_diff_lv: 3 }[bs.add_method] ?? 0;
      return sum(bondList(bs.bond), per * numOr(bb.multi, 1));
    }
    case 'SERVER_ADD_BOND_POSITION': {
      const other = chessAhead(view, key, dir, bs.dir === 'behind' ? -1 : 1);
      const amount = numOr(bb.count);
      return sum(stackPartnerBonds(m, ps, self), amount) + (other ? sum(stackPartnerBonds(m, ps, other), amount) : 0);
    }
    case 'SERVER_ADD_BOND_POSITION_COUNT_SELL_PRICE': {
      if (!ps._botSurvivalStack) return 0;
      const other = chessAhead(view, key, dir, bs.dir === 'behind' ? -1 : 1);
      const multi = numOr(bb.multi, 1);
      return sum(pieceBonds(ps.gd || m.gd, self, m.rules), ps.sellPriceOf(self) * multi)
        + (other ? sum(pieceBonds(ps.gd || m.gd, other, m.rules), ps.sellPriceOf(other) * multi) : 0);
    }
    case 'SERVER_ADD_BOND_ACTIVATED_MOST_LAYER': return numOr(bb.count);
    case 'SERVER_ADD_ACT_BOND_DIFF_LV_MOST_LAYER': return 3 * numOr(bb.multi, 1);
    case 'SERVER_ADD_REFRESH_CNT_MULTIPLIER_BOND_LAYER': return sum(bondList(bs.bond), Math.min(numOr(bb.max_layer, Infinity), 3 * numOr(bb.multiplier)));
    case 'SERVER_ADD_BOND_IN_HAND': return hand * numOr(bb.count) * 0.5;
    case 'SERVER_ADD_BOND_ROUND_COIN_COST': return sum(bondList(bs.bond), Math.floor(15 / Math.max(1, numOr(bb.count, 1))) * numOr(bb.layer));
    // a 白面鸮 copy of 歌蕾蒂娅 / 余 skips the row gate (garrisons/meta.js rowCondition, #473)
    case 'SERVER_POOL_CHAR': case 'SERVER_MOST_BOND': return copied || bs.conditionkey !== 'character_same_row' || rowChess(view, key) >= numOr(bb.check_count, 3) ? GIFT_VALUE : 0;
    case 'SERVER_TRIGGER_ANOTHER': { const q = chessAhead(view, key, dir); return q ? [...acquireLayers(m, ps, chessRec(m, q.id, ps)).entries()].reduce((s, [b, n]) => s + n * W(b), 0) : 0; }
    case 'SERVER_GAIN_RANDOM_EQUIP_CHESS_IN_POOL': case 'SERVER_POOL_EQUIP': return 4;
    case 'SERVER_GAIN_FREE_REFRESH_COUNT': case 'SERVER_ONCE_GOLD_WITH_BOND_CONDITION': return 2;
    default: return 0;
  }
}

/** §37.37 [ASSUMED] Layers a position-dependent trait of `p` (on `key`, facing `dir`) adds per round, in focus-bond equivalents. */
function positionTraitValue(m, ps, view, W, p, key, dir, t, final, advanced) {
  // the Final Assault gains no battle layers (finalAssault.js layerGainsEnabled false) and has no prep after it
  if (final && (t.on === 'IN_BATTLE' || t.on === 'SERVER_PREP_START')) return 0;
  const front = () => chessAhead(view, key, dir, 1);
  const bondsOf = (q) => chessRec(m, q.id, ps)?.bonds || [];
  const sum = (bonds, n) => bonds.reduce((s, b) => s + n * W(b), 0);
  switch (t.kind) {
    case 'pos': { const q = chessAhead(view, key, dir, t.off); return q ? sum(stackPartnerBonds(m, ps, q), t.n) : 0; }
    case 'posSale': {
      const q = chessAhead(view, key, dir, t.off);
      return q ? sum(pieceBonds(ps.gd || m.gd, q, m.rules), ps.sellPriceOf(q) * t.n) : 0;
    }
    case 'row': return sum(t.bonds, t.n * rowChess(view, key));
    case 'row3': {
      if (rowChess(view, key) < t.need) return 0;
      if (t.g.eventType === 'SERVER_PREP_START') return final ? 0 : GIFT_VALUE;
      const bs = t.g.bbStr || {};
      return sum(bondList(bs.bond_id), 3 * numOr(t.g.bb?.bond_add_count, 1));
    }
    case 'rowSkill': return Math.min(t.cap, 2 * t.n * rowChess(view, key));
    case 'grant': {
      const q = front();
      if (!q || (t.need && !bondsOf(q).includes(t.need))) return 0;
      const bb = t.g2.bb || {}, bs = t.g2.bbStr || {};
      const n = bs.key === 'act1autochess_gar_event_useskill' ? 0.5 * numOr(bb.max_add_count_per_battle, 10) : 4;
      return sum(bs.bond_type === 'bond_self' ? bondsOf(q) : bondList(bs.bond_id), n);
    }
    case 'mostRight': {
      // the rightmost chess of the row carries it on every deployment: a piece that falls and redeploys (砾, 幽灵鲨, 瑕光 …) gains it again
      const r = parseKey(key)[0];
      let q = null, qc = -Infinity;
      for (const [k, x] of view.at) { const [rr, cc] = parseKey(k); if (x.kind === 'chess' && rr === r && cc > qc) { q = x; qc = cc; } }
      if (!q) return 0;
      const gd = ps.gd || m.gd;
      const stacker = (chessRec(m, q.id, ps)?.garrisonIds || []).some((gid) => /gar_event_(selfdead|onstart)$/.test(gd.garrison(gid)?.bbStr?.key || ''));
      const bb = t.g2.bb || {};
      return sum(bondList(t.g2.bbStr?.bond_id), Math.min(numOr(bb.max_add_count_per_battle, 24), numOr(bb.bond_add_count, 4) * (stacker ? 4 : 1)));
    }
    case 'extra': { const q = front(); return q ? bondsOf(q).filter((b) => engineFor(m, chessRec(m, q.id, ps), b)).reduce((s, b) => s + 4 * t.n * W(b), 0) : 0; }
    case 'trigger': {
      let value = 0;
      for (let k = 1; k <= (t.reach || 1); k++) {
        const q = chessAhead(view, key, dir, k);
        const rec = q && chessRec(m, q.id, ps);
        if (rec) for (const [b, n] of acquireLayers(m, ps, rec)) value += n * W(b);
      }
      return value;
    }
    case 'copy': {
      // 进入休整期时 pays at the next prep: nothing after the Final Assault prep
      if (final && t.event === 'SERVER_PREP_START') return 0;
      let q = front();
      const gd = ps.gd || m.gd;
      for (let hop = 0; hop < 8 && q && q.uid !== p.uid; hop++) {
        const events = (chessRec(m, q.id, ps)?.garrisonIds || []).map(gid => gd.garrison(gid)).filter(g => g?.eventType === t.event);
        if (!events.length) return 0;
        const copyKey = t.event === 'SERVER_PREP_START' ? 'SERVER_FRONT_SAME_EFFECT_PREP_START' : 'SERVER_FRONT_SAME_EFFECT_PREP_FIN';
        if (!advanced || !events.every(g => g.effectKey === copyKey)) {
          return events.filter(g => !String(g.effectKey).startsWith('SERVER_FRONT_SAME_EFFECT'))
            .reduce((n, g) => n + prepTraitValue(m, ps, view, W, p, key, dir, g, true), 0);
        }
        q = chessAhead(view, view.keyOf.get(q.uid), view.dirOf.get(q.uid));
      }
      return 0;
    }
    default: return 0;
  }
}

/** 第一期's 海沟实验体 (sim bonds/core.js devour): an 阿戈尔 holding it devours its four neighbours instead of the tile in front. */
const TRENCH_BUFF = 'act1autochess_equip_acarm078_global_buff';
const N4 = Object.freeze([[1, 0], [-1, 0], [0, 1], [0, -1]]);

/**
 * §37.70 [ASSUMED] What the battle-start devour does to each piece of a lineup with an active 阿戈尔 (null without):
 * a mark's 物理流失 (bonds.json damage_value) less the piece's DEF, against its HP — the record's stats × its 练度
 * (shared/potential.js cultivateMul), a member's HP × (1 + base_max_hp + max_hp_per_stack · L) as the bond gives it before
 * the devour (items and other bonds' HP not counted) — and the 5-member tier's revives (max_free_respawn_cnt).
 */
function devourModel(m, ps, chess, bonds) {
  if (!bonds.egirShip?.active) return null;
  const gd = ps.gd || m.gd;
  const bond = gd.bond('egirShip');
  const bb = bond?.bb || {};
  const hit = numOr(bb.damage_value);
  const memberHp = 1 + numOr(bb.base_max_hp) + numOr(bb.max_hp_per_stack) * (ps.layers?.egirShip || 0);
  const units = new Map();
  for (const p of chess) {
    const rec = chessRec(m, p.id, ps);
    const member = (rec?.bonds || []).includes('egirShip');
    const cv = typeof ps.cultivationFor === 'function' ? ps.cultivationFor(rec) : null;
    const mul = cv ? cultivateMul((id) => gd.effect(id), cv.cultivate) : null;
    const hp = (rec?.stats?.maxHp || 0) * (mul?.hp ?? 1) * (member ? memberHp : 1);
    const loss = mitigate(hit, 'phys', { def: (rec?.stats?.def || 0) * (mul?.def ?? 1) });
    const trench = (p.items || []).some((it) => (gd.item(it.id)?.buffs || []).some((b) => b?.bbStr?.key === TRENCH_BUFF));
    units.set(p.uid, { member, tier: rec?.tier || 1, hp, loss, trench, atk: rec?.stats?.atk || 0, atkMul: mul?.atk ?? 1 });
  }
  // the 5-member tier as the sim reads it (bonds/core.js reached): the count, or the tier index of that threshold
  const need = numOr(bb.power_bond_char_cnt);
  const at = (bond?.thresholds || []).indexOf(need);
  const five = need > 0 && ((bonds.egirShip.count || 0) >= need || (at >= 0 && bonds.egirShip.tier >= at + 1));
  return { units, revives: five ? Math.max(0, Math.floor(numOr(bb.max_free_respawn_cnt))) : 0, rowFirst: !!gd.config?.version };
}

/**
 * §37.37 [ASSUMED] 阿戈尔's battle-start devour (server/sim/content/bonds/core.js devour) in a normal round: every member, in
 * the sim's order, marks the operator in front of it (海沟实验体: its four neighbours) and, through marked members, theirs,
 * but never one that marked it; each devoured operator adds its tier once (an IN_BATTLE gain).
 * §37.70 [ASSUMED] (round 64: a non-member knocked out at t = 0 in 23 of 42 five-阿戈尔 battles, its tier counted like any
 * other): every mark on a piece is one 物理流失 (devourModel); a piece the marks knock out that stays down — a non-member,
 * or a member past the revives, which go by the sim's scan — counts its tier against the plan instead of for it.
 */
function devourValue(view, dm, w) {
  if (!dm || !w) return 0;
  const { marks, down } = devourMarks(view, dm);
  let v = 0;
  for (const uid of marks.keys()) v += (down.has(uid) ? -1 : 1) * dm.units.get(uid).tier;
  return v * w;
}

/** §37.70 The devour of a plan: marks per devoured piece (uid → n), the pieces that stay down (devourValue) and §37.77 what each member marked. */
function devourMarks(view, dm) {
  // the positional plan's search calls this once per move it tries: the sorts below would parse the same keys over and over
  const tiles = new Map();
  const tile = (uid) => {
    let t = tiles.get(uid);
    if (!t) tiles.set(uid, t = parseKey(view.keyOf.get(uid)));
    return t;
  };
  const members = [...view.keyOf.keys()].filter((uid) => dm.units.get(uid)?.member);
  // the marking order: version data the bottom row first, then from the left; otherwise from the left, the top first
  members.sort((a, b) => {
    const [ra, ca] = tile(a), [rb, cb] = tile(b);
    return dm.rowFirst ? ra - rb || ca - cb || a - b : ca - cb || rb - ra || a - b;
  });
  const targets = (uid) => {
    const [r, c] = tile(uid);
    if (dm.units.get(uid).trench) return N4.map(([dr, dc]) => view.at.get(tileKey(r + dr, c + dc)));
    const [dr, dc] = rotateOffset(0, 1, view.dirOf.get(uid));
    return [view.at.get(tileKey(r + dr, c + dc))];
  };
  const marks = new Map(); // uid → marks on it
  const markedBy = new Map(); // marker uid → the uids it marked
  for (const uid of members) {
    const mine = new Set();
    const seen = new Set([uid]);
    const queue = [uid];
    for (let guard = 0; queue.length && guard < 64; guard++) {
      for (const q of targets(queue.shift())) {
        if (!q || !dm.units.has(q.uid) || seen.has(q.uid) || markedBy.get(q.uid)?.has(uid)) continue;
        seen.add(q.uid);
        mine.add(q.uid);
        marks.set(q.uid, (marks.get(q.uid) || 0) + 1);
        if (dm.units.get(q.uid).member) queue.push(q.uid);
      }
    }
    markedBy.set(uid, mine);
  }
  const down = new Set();
  const fallen = [];
  for (const [uid, n] of marks) {
    const u = dm.units.get(uid);
    if (n * u.loss < u.hp) continue;
    if (u.member) fallen.push(uid); else down.add(uid);
  }
  // the 5-member tier's revives: by board position, the columns from the left, bottom first inside a column (egirReviveScan)
  fallen.sort((a, b) => { const [ra, ca] = tile(a), [rb, cb] = tile(b); return ca - cb || ra - rb || a - b; });
  for (const uid of fallen.slice(dm.revives)) down.add(uid);
  return { marks, down, markedBy };
}

/**
 * §37.70 [ASSUMED] The devour-safe twins of a normal round's rehearsal candidates (arrangeSteps): each candidate that feeds
 * the 阿戈尔 devour a piece that stays down, rearranged by the positional plan's moves for the devour alone within
 * POSITION_TOLERANCE of its own layout value (positionPlanSteps devourOnly), with the candidate's lineup and swaps. The
 * rehearsal breaks a leak tie by the layers the battle gained, a knocked-out piece's tier included, so the originals stay.
 */
export function* devourTwinsSteps(m, ps, pieces, plans, ctx) {
  const out = [];
  for (const plan of plans) {
    const twin = yield* positionPlanSteps(m, ps, pieces, plan, ctx, { devourOnly: true });
    if (!twin) continue;
    // the candidate's own tags (lineup, swaps …), not its facings
    for (const k of Object.keys(plan)) if (k !== 'dirs') twin[k] = plan[k];
    out.push(twin);
  }
  return out;
}

/**
 * §37.77 [ASSUMED] The share of the Final Assault a piece covering these tiles has the leader in range: a self-bound
 * leader's body, whole on any touch; a walking leader, its route's time on the covered tiles (fieldModel's dwell on the
 * first two included). Without a leader on the field every piece counts whole.
 */
function leaderShareOf(m, ps) {
  const lead = fieldModel(m, ps, true).lead;
  if (lead) return (cover) => { for (const k of cover) if (lead.tiles.has(k)) return 1; return 0; };
  const rt = fieldModel(m, ps).routes.find((x) => !x.fly && x.dwell > 0);
  if (!rt) return () => 1;
  const time = new Map();
  let total = 0;
  rt.tiles.forEach((k, i) => { const t = rt.tileTime + (i < 2 ? rt.dwell : 0); time.set(k, (time.get(k) || 0) + t); total += t; });
  return (cover) => { let t = 0; for (const k of cover) t += time.get(k) || 0; return Math.min(1, t / total); };
}

/**
 * §37.77 [ASSUMED] A plan's damage per second on the Final Assault leader with the 阿戈尔 devour: each dealer's hits against
 * the field's armour at (its ATK × airflow + the base ATK of all it marks, 最终加算) × 练度 (fedAtk), × its share of the fight
 * with the leader in range (leaderShareOf); a piece the marks knock out that stays down misses its redeploy time (data
 * respawnTime) of the fight. The devour's ATK lasts the whole fight (a match-long buff), the victim comes back. A 鼓舞 skill
 * (TIDE_SKILL) counts from the skill's numbers, for the part of the fight it runs (duration against its SP cost): the
 * dealers in its range at + atk × its holder's ATK, the leader in range taking atk_scale × that ATK a second, true.
 */
const TIDE_SKILL = 'skchr_skadi2_3';
/** The sim's order (units.js _recalc): a blower's percentage on the holder's own ATK, then the 最终加算 it marked, then 练度. */
export const fedAtk = (atk, marked, cultivate, airflow) => (atk * airflow + marked) * cultivate;
function feedDps(plan, chess, dm, { recs, unit, share, armor, T }) {
  const { markedBy, down } = devourMarks(planView(plan, chess), dm);
  const dps = (rec, atk) => { let v = 0; for (const a of armor) v += a.w * dpsVs(rec, a.def, a.res, atk); return v; };
  const up = (p, rec) => (down.has(p.uid) ? Math.max(0, 1 - numOr(rec.stats?.respawnTime) / T) : 1);
  const atkOf = (p, u) => {
    const d = dm.units.get(p.uid);
    let F = 0;
    for (const t of markedBy.get(p.uid) || []) F += dm.units.get(t)?.atk || 0;
    return fedAtk(d.atk, F, d.atkMul, u.atkMul);
  };
  const dealers = [];
  let v = 0;
  for (const p of chess) {
    const rec = recs.get(p.uid);
    if (!rec || !dm.units.has(p.uid)) continue;
    const u = unit(p.uid, plan.get(p.uid), planDir(plan, p.uid));
    if (!u.ground) continue;
    const hit = share(u.cover);
    if (!(hit > 0)) continue;
    const e = { rec, key: u.key, atk: atkOf(p, u), hit: hit * up(p, rec) };
    dealers.push(e);
    v += dps(rec, e.atk) * e.hit;
  }
  for (const p of chess) {
    const rec = recs.get(p.uid), sk = rec?.skill;
    if (sk?.skillId !== TIDE_SKILL || !dm.units.has(p.uid)) continue;
    const u = unit(p.uid, plan.get(p.uid), planDir(plan, p.uid));
    const atk = atkOf(p, u);
    const duty = up(p, rec) * numOr(sk.duration) / Math.max(1, numOr(sk.duration) + numOr(sk.spCost));
    for (const e of dealers) if (u.cover.has(e.key)) v += duty * e.hit * (dps(e.rec, e.atk + numOr(sk.bb?.atk) * atk) - dps(e.rec, e.atk));
    v += duty * numOr(sk.bb?.atk_scale) * atk * share(u.cover);
  }
  return v;
}

/**
 * §37.77 [ASSUMED] The Final Assault's feeding candidates (arrangeSteps): the candidates feedDps rates highest as they stand,
 * rearranged by the positional plan's moves for feedDps alone (positionPlanSteps feed), each with its lineup and swaps, at
 * most FA_FEED_PLANS distinct ones. The boss rehearsal judges them by the leader damage they deal. The hidden core was not
 * measured.
 */
const FA_FEED_PLANS = 2;
export function* devourFeedSteps(m, ps, pieces, plans, ctx) {
  if (m.wave || m.round !== m.gd.bossRound) return [];
  const rated = [];
  for (const plan of plans) {
    const rate = yield* positionPlanSteps(m, ps, pieces, plan, ctx, { feed: true, rate: true });
    if (rate != null) rated.push({ plan, rate });
  }
  rated.sort((a, b) => b.rate - a.rate);
  let out = [];
  for (const { plan } of rated) {
    if (out.length >= FA_FEED_PLANS) break;
    const fed = yield* positionPlanSteps(m, ps, pieces, plan, ctx, { feed: true });
    if (!fed) continue;
    for (const k of Object.keys(plan)) if (k !== 'dirs') fed[k] = plan[k];
    out = distinctPlans([...out, fed]);
  }
  return out;
}

/** §37.37 Σ positional trait value of a plan (`dm`: devourModel). */
function positionValue(m, ps, view, W, final, dm = null, advanced = false) {
  let v = devourValue(view, dm, W('egirShip'));
  for (const [uid, key] of view.keyOf) {
    const p = view.byUid.get(uid);
    if (p.kind !== 'chess') continue;
    for (const t of positionTraitsOf(m, ps, chessRec(m, p.id, ps), advanced)) {
      v += positionTraitValue(m, ps, view, W, p, key, view.dirOf.get(uid), t, final, advanced);
    }
  }
  return v;
}

// [ASSUMED] Preserve each affected operator's role as well as the layout's total exposure.
function stackCoverageGuard(model, chess, unit, base, skillGrids, protectRoutes, protectDamage = new Set(), boss = false,
  { buffs = null, debuffs = null } = {}) {
  const ground = new Map();
  const air = new Map();
  for (const route of model.routes) {
    const tiles = route.fly ? air : ground;
    for (const key of route.tiles) tiles.set(key, (tiles.get(key) || 0) + route.n * route.tileTime);
  }
  const operator = (plan, p) => unit(p.uid, plan.get(p.uid), planDir(plan, p.uid));
  const bossRoutes = boss ? model.routes.filter(route => route.lead) : [];
  const routeWeight = (u, key) => (u.ground ? ground.get(key) || 0 : 0) + (u.air ? air.get(key) || 0 : 0);
  const attack = u => {
    if (!(u.dps > 0)) return 0;
    if (boss) {
      const hit = tiles => leaderRangeFraction(u.cover, u.leaderSkill, u.leaderSkillUptime, tiles);
      if (model.lead) return u.ground ? hit(model.lead.tiles) * u.atkMul : 0;
      return u.atkMul * bossRoutes.reduce((sum, route) => sum + ((route.fly ? u.air : u.ground)
        ? route.tiles.reduce((value, key, index) => value + route.tileTime * hit(route.hitTiles?.[index] ?? [key]), 0) : 0), 0);
    }
    let score = 0;
    for (const key of u.cover) score += routeWeight(u, key);
    if (u.stackSkillTiles) {
      let active = 0;
      for (const key of u.stackSkillTiles) active += routeWeight(u, key);
      score += u.stackSkillUptime * (active - score);
    }
    return score * u.atkMul;
  };
  const healing = (u, plan, grid) => {
    const cover = new Set(u.heal ? u.cover : []);
    if (grid) {
      const [r, c] = parseKey(u.key);
      for (const key of rangeTiles({ rangeGrid: grid }, r, c, u.dir)) cover.add(key);
    }
    return chess.reduce((n, p) => {
      const target = plan.get(p.uid);
      return n + Number(target !== u.key && cover.has(target) && (boss || model.ground.has(target)));
    }, 0);
  };
  const allyBuff = (u, plan, grid) => {
    const [r, c] = parseKey(u.key);
    const tiles = new Set(rangeTiles({ rangeGrid: grid }, r, c, u.dir));
    return chess.reduce((score, p) => {
      const target = plan.get(p.uid);
      if (target === u.key || !tiles.has(target)) return score;
      const recipient = operator(plan, p);
      const damage = attack(recipient) > 0 ? Math.min(2, recipient.dps / 1000) : 0;
      return score + damage + Number(recipient.block > 0 && model.ground.has(target)) * 0.6;
    }, 0);
  };
  const enemyDebuff = (u, grid) => {
    const [r, c] = parseKey(u.key);
    let covered = 0;
    for (const key of rangeTiles({ rangeGrid: grid }, r, c, u.dir)) covered += routeWeight(u, key);
    return covered;
  };
  // [ASSUMED] A gain on one route cannot compensate for losing most of another route's damage.
  const routePressure = (plan, route) => chess.reduce((total, p) => {
    const u = operator(plan, p);
    if (!(u.dps > 0) || !(route.fly ? u.air : u.ground)) return total;
    const contact = route.tiles.reduce((n, key) => {
      const regular = Number(u.cover.has(key));
      return n + (u.stackSkillTiles
        ? regular + u.stackSkillUptime * (Number(u.stackSkillTiles.has(key)) - regular) : regular);
    }, 0);
    return total + contact * u.dps;
  }, 0);
  const routeFloors = protectRoutes ? model.routes
    .map(route => [route, 0.9 * routePressure(base, route)])
    .filter(([, floor]) => floor > 0) : [];
  const protectedRoles = chess.map(p => {
    const u = operator(base, p);
    const grid = skillGrids.get(p.uid);
    const buffGrid = buffs?.get(p.uid);
    const debuffGrid = debuffs?.get(p.uid);
    return { p, key: u.key, dir: u.dir, attack: attack(u), grid, healing: u.heal || grid ? healing(u, base, grid) : 0,
      blocks: u.block > 0 && model.ground.has(u.key), buffGrid, buff: buffGrid ? allyBuff(u, base, buffGrid) : 0,
      debuffGrid, debuff: debuffGrid ? enemyDebuff(u, debuffGrid) : 0 };
  });
  return plan => protectedRoles.every(role => {
    const u = operator(plan, role.p);
    if (role.healing > 0 && healing(u, plan, role.grid) < role.healing) return false;
    if (role.buff > 0 && allyBuff(u, plan, role.buffGrid) + 1e-6 < role.buff) return false;
    if (u.key === role.key && u.dir === role.dir) return true;
    if (role.debuff > 0 && enemyDebuff(u, role.debuffGrid) + 1e-6 < role.debuff) return false;
    const minimum = boss || protectDamage.has(role.p.uid) ? 1 : 0.8;
    return (!role.blocks || model.ground.has(u.key)) && attack(u) >= minimum * role.attack;
  }) && routeFloors.every(([route, floor]) => routePressure(plan, route) >= floor);
}

// [ASSUMED] Use the skill's own range when it modifies allies or enemies.
function stackSupportGrids(ps, chess, gd, role = 'heal') {
  const grids = new Map();
  for (const piece of chess) {
    const rec = gd.chess(piece.id);
    if (!rec) continue;
    const body = ps.fieldRecord?.(rec) || rec;
    const record = loadoutRecord(body, resolveRecordLoadout(body, ps.loadoutFor?.(rec)));
    const skill = record.skill;
    if (role !== 'heal') {
      const grid = visibleSkillRoles(skill, ps._botRecognizeDisables)[role] ? activeSkillRangeGrid(record) : null;
      if (grid?.length) grids.set(piece.uid, grid);
      continue;
    }
    const bb = skill?.bb;
    const text = String(skill?.desc || '');
    if (skill?.rangeGrid?.length && (Number(bb?.heal_scale) > 0 || Number(bb?.['attack@heal_scale']) > 0)
      && /友方|友军|我方/.test(text) && /治疗|恢复|回复/.test(text)) grids.set(piece.uid, skill.rangeGrid);
  }
  return grids;
}

/**
 * §37.37 [ASSUMED] The default plan rearranged for the positional traits: moves of a trait piece (any legal tile and
 * facing, swapping with the occupant) and of a partner onto the tile a trait looks at, kept while the positional value
 * grows and the layout value stays within POSITION_TOLERANCE of the default plan's. It goes first in the rehearsal: a
 * candidate that leaks less or kills more still beats it. Null when nothing improves.
 * `devourOnly`: §37.70's devour-safe twin. `feed`: §37.77's feeding candidate, with `rate` only its rating of `base`.
 */
export function* positionPlanSteps(m, ps, chosen, base, ctx, { devourOnly = false, feed = false, rate = false,
  facingOnly = false, maxMoved = Infinity } = {}) {
  const pgd = ps.gd || m.gd;
  const chess = chosen.filter((p) => p.kind === 'chess' && base.has(p.uid));
  const final = !m.wave && (m.round === m.gd.bossRound || ctx.stackBoss);
  // the lineup's bonds (as lineupScore reads them): a layer counts on an active bond, the focus most
  const board = new Map(chess.map((p, i) => [`x${i}`, p]));
  const inSet = new Set(chess.map((p) => p.uid));
  const bonds = computeBonds(pgd, { board, hand: ps.hand.filter((p) => p && !inSet.has(p.uid)), layers: ps.layers, bondCountBonus: ps.bondCountBonus });
  const W = (b) => (!bonds[b]?.active ? 0 : b === ctx.focus ? 1 : ctx.stackTargets?.has(b) ? 0.8 : pgd.bond(b)?.isCore ? 0.5 : 0.3);
  // the devour where it brings layers (a normal round): a boss field gains none, but its devour hands the members the base
  // ATK and block of what they devour, which the rehearsal measures (§37.70: its devour-safe candidates dealt less leader
  // damage) and §37.77's feeding candidates go for
  const dm = (m.wave || feed) && W('egirShip') > 0 ? devourModel(m, ps, chess, bonds) : null;
  // §37.70 a twin (devourTwinsSteps): only of a candidate that feeds a piece that stays down, and only for the devour
  if (devourOnly && (!dm || !devourMarks(planView(base, chess), dm).down.size)) return null;
  if (feed && !dm) return null;
  const advanced = !!ctx.stackCoverage;
  const traitUids = chess.filter((p) => (!devourOnly && !feed && positionTraitsOf(m, ps, chessRec(m, p.id, ps), advanced).length)
    || (dm && dm.units.get(p.uid)?.member)).map((p) => p.uid);
  if (!traitUids.length) return null;
  const model = fieldModel(m, ps, !!ctx.stackBoss);
  const deployMap = ps.deployMap();
  const recs = new Map(chess.map((p) => [p.uid, rangeRec(ps, pgd.chess(p.id))]));
  const weapons = ctx.stackBoss ? new Map(chess.map(p => [p.uid, bossWeapon(ps, pgd, p, recs.get(p.uid), model)])) : null;
  const attackSkills = ps._botStackSkillCoverage && m.wave && ctx.stackCoverage
    ? new Map(chess.map(p => [p.uid, bossAttackSkill(ps, pgd.chess(p.id), true)])) : null;
  const legal = new Map(chess.map((p) => [p.uid, new Set(legalTiles(deployMap, placeClass(ps, pgd.chess(p.id))).map(([r, c]) => tileKey(r, c)))]));
  const units = new Map();
  const unit = (uid, key, dir) => {
    const k = `${uid}|${key}|${dir}`;
    if (!units.has(k)) {
      const [r, c] = parseKey(key);
      const placed = unitOf(recs.get(uid), key, r, c, dir, model);
      const weapon = weapons?.get(uid);
      const skill = attackSkills?.get(uid);
      if (skill) {
        placed.stackSkillTiles = new Set(rangeTiles(skill, r, c, dir));
        placed.stackSkillUptime = skill.uptime;
      }
      units.set(k, weapon ? addBossWeapon(placed, weapon, r, c) : placed);
    }
    return units.get(k);
  };
  const layoutValue = (plan) => {
    const layout = new Layout(model, ctx.stackBoss ? ctx.assault.layout : LAYOUT_PARAMS);
    for (const p of chess) if (recs.get(p.uid)) layout.units.push(unit(p.uid, plan.get(p.uid), planDir(plan, p.uid)));
    return layout.value();
  };
  // §37.77 a feeding candidate (devourFeedSteps): leader damage alone, no layout floor: the boss rehearsal judges it
  const feedCtx = feed ? { recs, unit, share: leaderShareOf(m, ps), armor: model.armor, T: faFightSeconds(m) } : null;
  const score = feed ? (plan) => feedDps(plan, chess, dm, feedCtx)
    : devourOnly ? (plan) => devourValue(planView(plan, chess), dm, W('egirShip'))
      : (plan) => positionValue(m, ps, planView(plan, chess), W, final, dm, advanced);
  if (rate) return score(base);
  const tolerance = ctx.growLayers ? 0.06 : POSITION_TOLERANCE;
  const floor = feed ? -Infinity : (() => { const v = layoutValue(base); return v - tolerance * Math.abs(v); })();
  const carryUids = ctx.stackCarries ? new Set(chess.filter(p => ctx.stackCarries.has(pgd.baseIdOf(p.id))).map(p => p.uid)) : undefined;
  const retainsCoverage = ctx.stackCoverage
    ? stackCoverageGuard(model, chess.filter(p => recs.get(p.uid)), unit, base, stackSupportGrids(ps, chess, pgd),
      ctx.stackCoverage === 'routes', carryUids, ctx.stackBoss,
      { buffs: ps._botStackBuffCoverage && m.wave ? stackSupportGrids(ps, chess, pgd, 'buff') : null,
        debuffs: ps._botStackDebuffCoverage && m.wave ? stackSupportGrids(ps, chess, pgd, 'debuff') : null }) : null;
  let cur = new LayoutPlan(base);
  for (const [u, d] of base.dirs) cur.dirs.set(u, d);
  let curT = score(cur);
  const t0 = curT;
  const tryPlan = (plan, best) => {
    const T = score(plan);
    if (T <= curT + 0.5 || (best && T < best.T)) return best;
    if (Number.isFinite(maxMoved) && chess.filter(piece => plan.get(piece.uid) !== base.get(piece.uid)).length > maxMoved) return best;
    const L = layoutValue(plan);
    if (L < floor || (best && T === best.T && L <= best.L)) return best;
    if (retainsCoverage && !retainsCoverage(plan)) return best;
    return { plan, T, L };
  };
  // move `uid` to `key` facing `dir`; the occupant (if any) takes the vacated tile when it may stand there
  const moved = (plan, uid, key, dir) => {
    const from = plan.get(uid);
    const occ = [...plan.entries()].find(([u, k]) => k === key && u !== uid)?.[0];
    if (occ != null && !legal.get(occ)?.has(from)) return null;
    const next = new LayoutPlan(plan);
    for (const [u, d] of plan.dirs) next.dirs.set(u, d);
    next.set(uid, key); next.dirs.set(uid, dir);
    if (occ != null) next.set(occ, from);
    return next;
  };

  // [ASSUMED] Some directional traits need both operators relocated before any gain is possible.
  const together = function* (plan) {
    const view = planView(plan, chess);
    let best = null;
    for (const uid of traitUids) {
      const donor = view.byUid.get(uid);
      const traits = positionTraitsOf(m, ps, chessRec(m, donor.id, ps), advanced);
      const availableToPair = (key, partner) => {
        const occupant = view.at.get(key);
        return !occupant || occupant.uid === uid || occupant.uid === partner.uid;
      };
      for (const partner of chess) {
        if (partner.uid === uid) continue;
        const rec = chessRec(m, partner.id, ps);
        const events = (rec?.garrisonIds || []).map(id => pgd.garrison(id));
        const partnerBonds = ps._botGrantedPairSearch ? stackPartnerBonds(m, ps, partner) : rec?.bonds || [];
        const offsets = new Set(traits.flatMap(t => {
          if (t.kind === 'pos' && partnerBonds.some(b => W(b) > 0)) return [t.off];
          if (t.kind === 'posSale' && pieceBonds(pgd, partner, m.rules).some(b => W(b) > 0)) return [t.off];
          if (t.kind === 'copy' && events.some(g => g?.eventType === t.event)) return [1];
          if (t.kind === 'trigger' && rec && [...acquireLayers(m, ps, rec)].some(([id, n]) => n * W(id) > 0)) {
            return Array.from({ length: t.reach || 1 }, (_, i) => i + 1);
          }
          return [];
        }));
        if (!offsets.size) continue;
        for (const key of legal.get(uid)) {
          if (key === plan.get(uid) || !availableToPair(key, partner)) continue;
          const [r, c] = parseKey(key);
          for (const dir of PLAN_DIRS) for (const off of offsets) {
            const [dr, dc] = rotateOffset(0, off, dir);
            const neighbor = tileKey(r + dr, c + dc);
            if (!legal.get(partner.uid)?.has(neighbor) || neighbor === plan.get(partner.uid)
              || !availableToPair(neighbor, partner)) continue;
            const next = new LayoutPlan(plan);
            for (const [u, d] of plan.dirs) next.dirs.set(u, d);
            next.set(uid, key);
            next.dirs.set(uid, dir);
            next.set(partner.uid, neighbor);
            best = tryPlan(next, best);
          }
        }
        yield;
      }
    }
    return best;
  };
  for (let iter = 0; iter < 4; iter++) {
    let best = null;
    for (const uid of traitUids) {
      for (const key of facingOnly ? [cur.get(uid)] : legal.get(uid)) {
        for (const dir of PLAN_DIRS) {
          const next = moved(cur, uid, key, dir);
          if (next) best = tryPlan(next, best);
        }
      }
      if (facingOnly) { yield; continue; }
      // a partner onto the tiles this piece's traits look at (front, behind, its row)
      const key = cur.get(uid), dir = planDir(cur, uid);
      const [r] = parseKey(key);
      const spots = new Set();
      const offsets = [1, -1];
      if (advanced) {
        const traits = positionTraitsOf(m, ps, recs.get(uid), advanced);
        const reach = Math.max(1, ...traits.map(t => t.reach || 1));
        for (let k = 2; k <= reach; k++) offsets.push(k);
      }
      for (const k of offsets) { const [pr, pc] = parseKey(key); const [dr, dc] = rotateOffset(0, k, dir); spots.add(tileKey(pr + dr, pc + dc)); }
      for (const [rr, cc] of legalTiles(deployMap, 'all')) if (rr === r) spots.add(tileKey(rr, cc));
      for (const q of chess) {
        if (q.uid === uid) continue;
        for (const spot of spots) {
          if (!legal.get(q.uid)?.has(spot) || cur.get(q.uid) === spot) continue;
          for (const qd of PLAN_DIRS) { const next = moved(cur, q.uid, spot, qd); if (next) best = tryPlan(next, best); }
        }
      }
      yield;
    }
    if (!best && retainsCoverage && !feed && !devourOnly && !facingOnly) best = yield* together(cur);
    if (!best) break;
    cur = best.plan; curT = best.T;
  }
  return curT > t0 + 0.5 ? cur : null;
}

/** §37.74 The Final Assault leader of the seat's boss field has a blink skill in its data (卢西恩). */
function leaderBlinks(m, ps) {
  const g = bossWaveOf(m, ps);
  const sp = g && Array.isArray(g.wave.spawns) ? g.wave.spawns.find((s) => s && s.tag === 'boss') : null;
  const er = sp ? (ps.gd || m.gd).enemy(sp.enemyKey) : null;
  return !!er && Array.isArray(er.skills) && er.skills.some((s) => s && s.prefabKey === 'blink');
}

/**
 * §37.74 [ASSUMED] Hold candidates against a walking leader that blinks past its blocker (卢西恩, 「被阻挡时可以快速移动至
 * 其身后并在原地留下一个<不祥幻影>」: a blink skill in its data — 15 s cooldown, 1.5 tiles along its route, content/bosses.js
 * kitLucien, enemies/archetypes.js blinkForward). He takes most of his damage while held (round 65 traces: blocked 45 %
 * of the fight, 77 % of the damage then), and his loop turns back at a patrol checkpoint: a dead end (a path tile whose
 * neighbours on the path are the same tile), where a blink is cut short at the checkpoint and blockers that follow each
 * other catch him again and again. Each candidate puts the lineup's blockers (the highest block count first) on the
 * melee path tiles nearest the dead end — packed (the nearest tiles) or spaced (every other path tile) — facing the way
 * he comes, and plans the other units with the §37.61 body term on those tiles and the path tiles beside them (he is
 * caught ~0.7 tiles short), without the road penalty (a walking leader attacks only its blocker). Only candidates: the
 * boss rehearsal keeps whichever deals the most.
 */
export function* leaderHoldPlansSteps(m, ps, chosen) {
  if (m.wave || m.round !== m.gd.bossRound || !leaderBlinks(m, ps)) return [];
  const pgd = ps.gd || m.gd;
  const model = fieldModel(m, ps);
  const lead = model.routes.find((rt) => !rt.fly && rt.lead);
  if (!lead || lead.tiles.length < 3) return [];
  const T = lead.tiles;
  const ends = [];
  for (let i = 1; i + 1 < T.length; i++) if (T[i - 1] === T[i + 1] && !ends.includes(T[i])) ends.push(T[i]);
  if (!ends.length) return [];
  const deployMap = ps.deployMap();
  const melee = new Set(legalTiles(deployMap, 'melee').map(([r, c]) => tileKey(r, c)));
  const recs = new Map(chosen.map((p) => [p.uid, p.kind === 'chess' ? rangeRec(ps, pgd.chess(p.id)) : (p.kind === 'token' ? pgd.token(p.id) : null)]));
  const classOf = (p) => (p.kind === 'chess' ? placeClass(ps, pgd.chess(p.id)) : positionClass(recs.get(p.uid)));
  const blockCnt = (p) => recs.get(p.uid)?.stats?.blockCnt ?? 1;
  const blockers = chosen.filter((p) => p.kind === 'chess' && isBlocker(recs.get(p.uid)) && classOf(p) !== 'ranged')
    .sort((a, b) => blockCnt(b) - blockCnt(a) || a.uid - b.uid);
  if (!blockers.length) return [];
  // the path as a graph (consecutive route tiles), path distance from the first dead end
  const adj = new Map();
  for (let i = 0; i + 1 < T.length; i++) {
    if (T[i] === T[i + 1]) continue;
    if (!adj.has(T[i])) adj.set(T[i], new Set());
    if (!adj.has(T[i + 1])) adj.set(T[i + 1], new Set());
    adj.get(T[i]).add(T[i + 1]); adj.get(T[i + 1]).add(T[i]);
  }
  const dist = new Map([[ends[0], 0]]);
  const queue = [ends[0]];
  while (queue.length) { // loop-cap: the path's tiles
    const k = queue.shift();
    for (const n of adj.get(k) || []) if (!dist.has(n)) { dist.set(n, dist.get(k) + 1); queue.push(n); }
  }
  const near = [...dist.keys()].filter((k) => melee.has(k)).sort((a, b) => dist.get(a) - dist.get(b) || T.indexOf(a) - T.indexOf(b));
  const facing = (key) => {
    const i = T.indexOf(key), prev = T[Math.max(0, i - 1)];
    const [r, c] = parseKey(key), [pr, pc] = parseKey(prev);
    return pr > r ? 'UP' : pr < r ? 'DOWN' : pc < c ? 'LEFT' : 'RIGHT';
  };
  const out = [];
  for (const spaced of [false, true]) {
    const chain = (spaced ? near.filter((k) => dist.get(k) % 2 === 0) : near).slice(0, blockers.length);
    if (!chain.length) continue;
    const plan = new LayoutPlan();
    blockers.slice(0, chain.length).forEach((p, i) => { plan.set(p.uid, chain[i]); plan.dirs.set(p.uid, facing(chain[i])); });
    const hold = new Set(chain);
    for (const k of chain) for (const n of adj.get(k) || []) hold.add(n);
    const sub = yield* planLayoutSteps(m, ps, chosen.filter((p) => !plan.has(p.uid)), { ...LAYOUT_PARAMS, roadPenalty: 0, body: FA_BODY_WEIGHT, holdTiles: hold },
      { occupied: new Set(chain) });
    for (const [uid, key] of sub) { plan.set(uid, key); plan.dirs.set(uid, planDir(sub, uid)); }
    out.push(plan);
  }
  return out;
}

/**
 * §37.33 [ASSUMED] One more boss-round candidate (round-54 Opus solo game, seed 1): the blockers on consecutive tiles
 * of the leader's route where it passes most (its loop), facing the way it comes, and every other unit re-aimed at
 * those tiles. A blocked 卢西恩 does not evade and every leader is held where the damage is. Only a candidate: the boss
 * rehearsal keeps it when it leaks no more and deals more leader damage than the default plan (botbench: solo HARD
 * 36 → 42 wins on 80 seeds, co-op HARD 27 → 28 on 40, leader pool completion up on every configuration).
 */
export function leaderChainPlan(m, ps, chosen, base) {
  // the Final Assault only: the hidden core was not measured (a boosted golden lost its 隐秘核心 clear with it)
  if (m.wave || m.round !== m.gd.bossRound || !bossWaveOf(m, ps) || !base) return null;
  const model = fieldModel(m, ps);
  const lead = model.routes.find((rt) => !rt.fly && rt.dwell > 0);
  if (!lead || lead.tiles.length < 2) return null;
  const pgd = ps.gd || m.gd, deployMap = ps.deployMap();
  const recs = new Map(chosen.map((p) => [p.uid, p.kind === 'chess' ? rangeRec(ps, pgd.chess(p.id)) : (p.kind === 'token' ? pgd.token(p.id) : null)]));
  const classOf = (p) => (p.kind === 'chess' ? placeClass(ps, pgd.chess(p.id)) : positionClass(recs.get(p.uid)));
  const melee = new Set(legalTiles(deployMap, 'melee').map(([r, c]) => tileKey(r, c)));
  const visits = new Map();
  for (const k of lead.tiles) visits.set(k, (visits.get(k) || 0) + 1);
  const order = [];
  for (const k of lead.tiles) if (melee.has(k) && !order.includes(k)) order.push(k);
  const blockers = chosen.filter((p) => p.kind === 'chess' && isBlocker(recs.get(p.uid)) && classOf(p) !== 'ranged');
  const n = Math.min(blockers.length, order.length);
  if (!n) return null;
  let bestAt = 0, best = -1;
  for (let i = 0; i + n <= order.length; i++) {
    const v = order.slice(i, i + n).reduce((s, k) => s + visits.get(k), 0);
    if (v > best) { best = v; bestAt = i; }
  }
  const chain = order.slice(bestAt, bestAt + n);
  const facing = (key) => {
    const i = lead.tiles.indexOf(key), prev = lead.tiles[Math.max(0, i - 1)];
    const [r, c] = parseKey(key), [pr, pc] = parseKey(prev);
    return pr > r ? 'UP' : pr < r ? 'DOWN' : pc < c ? 'LEFT' : 'RIGHT';
  };
  const plan = new LayoutPlan(), taken = new Set();
  const put = (p, key, dir) => { plan.set(p.uid, key); plan.dirs.set(p.uid, dir); taken.add(key); };
  blockers.slice(0, n).forEach((p, i) => put(p, chain[i], facing(chain[i])));
  const want = new Set(chain);
  for (const p of chosen) {
    if (plan.has(p.uid)) continue;
    const rec = recs.get(p.uid);
    let pick = null, score = -1;
    if (rec) for (const [r, c] of legalTiles(deployMap, classOf(p))) {
      const key = tileKey(r, c);
      if (taken.has(key)) continue;
      for (const dir of PLAN_DIRS) {
        const u = unitOf(rec, key, r, c, dir, model);
        const hit = [...u.cover].filter((k) => want.has(k)).length;
        // ties keep the default layout's tile and facing
        const v = hit * 2 + (base.get(p.uid) === key && planDir(base, p.uid) === dir ? 1 : 0);
        if (v > score) { score = v; pick = [key, dir]; }
      }
    }
    if (!pick) {
      const key = base.get(p.uid);
      if (!key || taken.has(key)) return null;
      pick = [key, planDir(base, p.uid)];
    }
    put(p, pick[0], pick[1]);
  }
  return plan;
}

/**
 * [ASSUMED] Opt-in, map-independent contact candidate. Preserve the default and the earlier variants, allocating
 * the last available rehearsal slot to a distinct repair. This keeps the existing configured budget (at most 8).
 * With the default budget of 3, merely appending to all 5 legacy plans would never rehearse the extra candidate.
 */
export function* contactCandidatePlansSteps(m, ps, chosen, plans, { budget = Math.min(8, Math.floor(m.botRehearsal)) } = {}) {
  if (!(budget > 1) || !m.wave || !Number.isInteger(m.round) || m.round < 1
    || m.round === m.gd.bossRound || m.round === m.gd.hiddenRound || !plans.length) return plans;
  const model = fieldModel(m, ps);
  if (!model.routes.length) return plans;
  const base = plans[0], pgd = ps.gd || m.gd, deployMap = ps.deployMap();
  const units = [];
  for (const piece of chosen) {
    const key = base.get(piece.uid), rec = rangeRec(ps, pgd.chess(piece.id));
    if (piece.kind !== 'chess' || !key || !rec) return plans;
    const [r, c] = parseKey(key);
    units.push({ ...unitOf(rec, key, r, c, planDir(base, piece.uid), model), uid: piece.uid, kind: piece.kind,
      placementClass: placeClass(ps, pgd.chess(piece.id)) });
  }
  const repaired = yield* refineFormationSteps(model, units, function* (unit) {
    for (const [r, c] of legalTiles(deployMap, unit.placementClass)) {
      const key = tileKey(r, c);
      for (const dir of PLAN_DIRS) yield { ...unit, ...unitOf(unit.rec, key, r, c, dir, model) };
    }
  });
  if (repaired === units) return plans;
  const candidate = new LayoutPlan(base);
  for (const unit of repaired) { candidate.set(unit.uid, unit.key); candidate.dirs.set(unit.uid, unit.dir); }
  const distinct = distinctPlans(plans);
  if (distinctPlans([...distinct, candidate]).length === distinct.length) return plans;
  return [...distinct.slice(0, budget - 1), candidate];
}


// [ASSUMED] Refine one legal candidate on the current player-visible wave. No shop, hidden spawns or RNG are read.
// [ASSUMED] A screened operator still takes part of the pressure because
// some attacks splash, have special targeting, or outlast the guard.
function rangedScreenModel(shooters, path, typed = false) {
  const memo = new Map();
  const pressure = (shot, unit) => {
    const stats = unit?.rangedDefense;
    if (!typed || !stats || !shot.hit) return Math.min(2, shot.damage / 350);
    return Math.min(2, shot.damage * mitigate(shot.hit, shot.damageType, stats) / (350 * shot.hit))
      * Math.sqrt(2200 / Math.max(750, stats.maxHp || 2200));
  };
  return (target, guard, end) => {
    const key = typed ? [target.uid, target.key, guard?.uid, guard?.key].join('|') : target.key + '|' + guard.key;
    let profile = memo.get(key);
    if (!profile) {
      let peak = 0;
      profile = path.map(([r, c]) => {
        const dr = target.row - r, dc = target.col - c;
        const gr = guard ? guard.row - r : 0, gc = guard ? guard.col - c : 0;
        let exposure = 0;
        for (const shot of shooters) {
          const reach = visibleShotReach(shot, dr, dc);
          if (!reach) continue;
          const guardReach = guard ? visibleShotReach(shot, gr, gc) : 0;
          const screens = shot.axis ? guardReach > reach && (gr === 0 && gc === 0
            || Math.sign(dr) === Math.sign(gr) && Math.sign(dc) === Math.sign(gc)) : guardReach > 0;
          // [ASSUMED] An attacker in reach of the later blocker is less
          // dangerous to the protected shooter while the blocker holds.
          const screen = !screens ? 1 : typed ? 0.35 + Math.min(0.55, pressure(shot, guard) * 0.27) : 0.35;
          exposure += reach * Math.min(shot.count, 8) * pressure(shot, target) * screen;
        }
        peak = Math.max(peak, exposure);
        return peak;
      });
      memo.set(key, profile);
    }
    return profile[end] || 0;
  };
}

function* visibleWaveFormationSteps(m, ps, chosen, base, ctx, starts, splitOnly = false) {
  const model = fieldModel(m, ps);
  if (!model.routes.length || base.size !== chosen.length) return [];
  const transitionDefense = ps._botTransitionDefenseProfile && ps._botEarlyGuardedContact;
  const testRouteDefense = (transitionDefense || (ps._botRouteDefense && m.round >= 8))
    && model.routes.some(route => route.defense);
  const holdAgainstRanged = ps._botHoldAgainstRanged && model.routes.some(route => !route.fly && route.shooters?.length);
  const holdAgainstMelee = ps._botHoldAgainstMelee && model.routes.some(route => !route.fly && route.meleeDps > 0);
  const guardedOnly = ps._botEarlyGuardedContact && !ps._botWaveFormation;
  if (guardedOnly && !holdAgainstRanged && !holdAgainstMelee && !ps._botVisibleInfection && !ps._botVisibleGrass
    && !ps._botTransitionContactOption && !model.routes.some(route => route.deathSplash > 0 || route.minimumBlock > 1)) return [];
  const deploy = ps.deployMap();
  const compact = ps._botCompactLines && model.routes.some(route => route.gate === 'upper')
    && model.routes.some(route => route.gate === 'lower');
  const waveHp = compact ? model.routes.reduce((sum, route) => sum + route.n * route.hp, 0)
    / model.routes.reduce((sum, route) => sum + route.n, 0) : 0;
  const gatePressure = guardedOnly && ps._botTransitionGatePressure;
  const laneWeights = (compact && ps._botVisibleLaneWeights) || gatePressure
    ? visibleLaneWeights(model.routes, ps._botLaneWeightStrength) : null;
  const routes = model.routes.map(source => {
    // [ASSUMED] Favor lanes with larger health pools, with a small lower-gate preference on similar waves.
    const pressure = compact ? 0.82 + 0.18 * Math.min(2, source.hp / waveHp) : 0;
    const route = compact ? { ...source, pressure: laneWeights
      ? pressure * (laneWeights[source.gate] ?? 1)
      : pressure + (source.gate === 'lower' ? 0.05 : 0) }
      : gatePressure ? { ...source, pressure: laneWeights[source.gate] ?? 1 } : source;
    if (!route.shooters?.length) return route;
    const threat = new Map();
    const contactThreat = ps._botScreenedRangedContact && !route.fly ? new Map() : null;
    const path = route.tiles.map(parseKey);
    for (const key of deploy.keys()) {
      const [r, c] = parseKey(key);
      let peak = 0;
      const atContact = contactThreat ? [] : null;
      threat.set(key, path.map(([er, ec]) => {
        const power = route.shooters.reduce((sum, shot) => sum + visibleShotReach(shot, er - r, ec - c)
          * Math.min(shot.count, 8) * Math.min(2, shot.damage / 350), 0);
        peak = Math.max(peak, power);
        // [ASSUMED] At the blocking tile, standard shots favor the blocker.
        // Retain half the exposure to allow for attacks that can still reach past it.
        atContact?.push(0.5 * power);
        return peak;
      }));
      if (atContact) contactThreat.set(key, atContact);
    }
    const typed = !!ps._botTypedRangedContact;
    const aggroScreen = ps._botRangedAggroGuard ? rangedScreenModel(route.shooters, path, typed) : null;
    return { ...route, threat, contactThreat, aggroScreen, ...(typed && { effectiveRangedThreat: aggroScreen }) };
  });
  const gd = ps.gd || m.gd;
  const healingGrids = stackSupportGrids(ps, chosen, gd);
  const opts = new Map();
  const original = [];
  for (const piece of chosen) {
    const raw = gd.chess(piece.id);
    const rec = rangeRec(ps, raw);
    if (!rec) return [];
    const body = ps.fieldRecord(raw) || raw;
    const equipped = loadoutRecord(body, resolveRecordLoadout(body, ps.loadoutFor(raw)));
    const skill = equipped?.skill;
    const skillGrid = ps._botFormationActiveSkillRange ? activeSkillRangeGrid(equipped) : skill?.rangeGrid;
    const roles = visibleSkillRoles(skill, ps._botRecognizeDisables);
    // A disabling attack can also contribute its full attack coverage.
    const attackRoles = ps._botKeepControlSkillDamage ? visibleSkillRoles(skill) : roles;
    const activeAttack = attackRoles.damage || (skillGrid?.length && !attackRoles.heal && !attackRoles.buff && !attackRoles.debuff);
    const pullsToSelf = ps._botPullTeamCoverage && /地面可达目标传送至自身位置/.test(skill?.desc || '')
      && skillGrid?.length;
    const healOnHit = rec.subProfessionId === 'incantationmedic';
    const chainHeal = ps._botChainHealFormation && rec.subProfessionId === 'chainhealer';
    const cannotReceiveHealing = ['unyield', 'musha', 'reaper'].includes(rec.subProfessionId);
    const blocksHealing = ps._botChainHealFormation && cannotReceiveHealing;
    const stats = rec.stats || {};
    const block = frontlineBlockCount(piece, rec);
    const blockBonus = ps._botVisibleBlockEquipment && ps._botVisibleMinimumBlock
      && !rec.flags?.noBlock && !rec.flags?.noNewBlock
      ? (piece.items || []).reduce((sum, item) => sum + visibleEquipmentBlock(gd.item(item.id)), 0) : 0;
    const hpDurability = holdAgainstRanged || holdAgainstMelee ? Math.sqrt(Math.max(1, stats.maxHp || 0) / 2200) : 1;
    const durability = holdAgainstRanged || holdAgainstMelee
      ? hpDurability * (1 + (stats.def || 0) / 900 + (stats.res || 0) / 180) : 1;
    // [ASSUMED] Use disclosed basic attack types and stats per route. Skill,
    // status and equipment effects remain the full rehearsal's job.
    const receivedMelee = ps._botArmorContact || transitionDefense ? routes.map(route => {
      if (!route.meleeAttacks?.length) return null;
      return route.meleeAttacks.reduce((dps, attack) => dps + attack.count
        * (mitigate(attack.hit, attack.damageType, stats) * attack.speed / attack.intervalScale), 0) / route.n;
    }) : null;
    const share = !skill ? 0 : skill.duration > 0
      ? Math.min(0.65, skill.duration / (skill.duration + Math.max(1, skill.spCost || 0))) : 0.2;
    // [ASSUMED] Active attack coverage can deliver more damage per second
    // than ordinary shots. Use only explicit multipliers on the chosen skill.
    const skillScale = ps._botActiveSkillFire && skill?.duration > 0
      ? Math.min(2.5, Math.max(1 + numOr(skill.bb?.atk), numOr(skill.bb?.atk_scale),
        numOr(skill.bb?.['attack@atk_scale']), 1))
      : 1;
    const ranged = basePositionClass(rec) === 'ranged';
    const role = frontlinePriority(piece, rec);
    const current = base.get(piece.uid);
    const worn = ps._botFormationEquippedDps && rec.dmgType !== 'true'
      ? (piece.items || []).map(item => faItemMods(gd.item(item.id))).filter(Boolean) : [];
    const gear = worn.length ? faSumMods(worn) : null;
    // [ASSUMED] Use the initial attack window for ramping equipment. The
    // actual preview still evaluates the whole battle and chosen skill.
    const seconds = gear ? Math.min(24, gd.combatTimeLimit(m.round) || 24) : 0;
    const attackDps = gear ? faModDps(rec, model, gear, seconds) : effDps(model, rec);
    const againstRoute = testRouteDefense ? routes.map(route => {
      if (rec.dmgType === 'true') return dpsOf(rec);
      if (!route.defense?.length) return attackDps;
      const hp = Math.max(1, route.defense.reduce((sum, group) => sum + group.hp, 0));
      if (gear) {
        const armor = route.defense.map(({ def, res, hp: groupHp }) => ({ def, res, w: groupHp / hp }));
        return faModDps(rec, { armor }, gear, seconds);
      }
      return route.defense.reduce((sum, group) => sum + group.hp * dpsVs(rec, group.def, group.res), 0) / hp;
    }) : null;
    const make = (row, col, dir) => {
      const key = tileKey(row, col);
      const unit = unitOf(rec, key, row, col, dir, model);
      const skillRange = skillGrid?.length ? rangeTiles({ rangeGrid: skillGrid }, row, col, dir) : unit.cover;
      const attack = new Map(), healing = new Map(), buff = new Map(), debuff = new Map();
      if (unit.heal) {
        for (const tile of unit.cover) healing.set(tile, roles.heal ? 1 - share : 1);
        if (roles.heal) for (const tile of skillRange) healing.set(tile, (healing.get(tile) || 0) + share);
      } else {
        for (const tile of unit.cover) attack.set(tile, activeAttack ? 1 - share : 1);
        if (activeAttack) for (const tile of skillRange) attack.set(tile, (attack.get(tile) || 0) + share * skillScale);
        const extraHeal = healingGrids.get(piece.uid);
        if (roles.heal || extraHeal) for (const tile of skillRange) healing.set(tile, share);
        if (healOnHit) for (const tile of unit.cover) healing.set(tile, Math.max(0.45, healing.get(tile) || 0));
      }
      if (roles.buff) for (const tile of skillRange) buff.set(tile, share);
      if (roles.debuff) for (const tile of skillRange) debuff.set(tile, share);
      const terrain = (ps._botVisibleInfection || ps._botVisibleGrass) && m.stage.tiles?.[m.stage.rows?.[row]?.[col]];
      const infection = ps._botVisibleInfection && terrain?.tileKey === 'tile_infection' ? m.stage.special.infection.bb : null;
      return { uid: piece.uid, key, row, col, dir, dps: attackDps * unit.atkMul, routeDps: againstRoute?.map(dps => dps * unit.atkMul),
        air: unit.air, ground: unit.ground, attack, healing, buff, debuff, healOnHit, chainHeal, blocksHealing, role, ranged,
        ...(infection && { infection, maxHp: Math.max(1, Number(stats.maxHp) || 0) }),
        ...(ps._botVisibleGrass && terrain?.tileKey === 'tile_duel_grassland' && { concealed: true }),
        singleTarget: crowdOf(rec) === 1,
        cannotReceiveHealing, durability, hpDurability, receivedMelee, taunt: stats.tauntLevel || 0,
        ...(ps._botTypedRangedContact && { rangedDefense: stats }),
        pullArea: pullsToSelf ? new Set(skillRange) : null,
        high: deploy.get(key) === 'ranged',
        block: deploy.get(key) === 'melee' ? block + blockBonus : 0 };
    };
    original.push(make(...parseKey(current), planDir(base, piece.uid)));
    const positions = legalTiles(deploy, placeClass(ps, raw)).filter(([row, col]) => {
      const key = tileKey(row, col);
      // Keep every existing high platform for a ranged unit and reserve occupied command tiles.
      return (!ranged || (deploy.get(key) === 'ranged') === (deploy.get(current) === 'ranged'))
        && !ps.commandMarks?.some(mark => mark.enemyId === 'enemy_9038_achest'
          && (mark.persistent || mark.round === m.round) && mark.row === row && mark.col === col)
        && ps._legal(piece, row, col);
    });
    opts.set(piece.uid, positions.flatMap(([row, col]) => PLAN_DIRS.map(dir => make(row, col, dir))));
  }
  const bonds = computeBonds(gd, { board: plannedBoard(new Map(chosen.map(p => [p.uid, p])), base),
    hand: ps.hand.filter(p => p && !base.has(p.uid)), layers: ps.layers, bondCountBonus: ps.bondCountBonus });
  const weight = id => !bonds[id]?.active ? 0 : id === ctx.focus ? 1 : ctx.stackTargets?.has(id) ? 0.8 : 0.4;
  const toPlan = units => {
    const plan = new LayoutPlan(units.map(unit => [unit.uid, unit.key]));
    for (const unit of units) plan.dirs.set(unit.uid, unit.dir);
    return plan;
  };
  const hasTraits = chosen.some(piece => positionTraitsOf(m, ps, chessRec(m, piece.id, ps), true).length);
  const contactCache = ps._botSharedContactPressure ? new Map() : null;
  const evaluate = (units, options) => scoreWaveFormation(routes, units, hasTraits
    ? positionValue(m, ps, planView(toPlan(units), chosen), weight, true, null, true) : 0,
  contactCache || ps._botPullTeamCoverage ? { ...options, contactCache, pullCoverage: !!ps._botPullTeamCoverage } : options);
  const advance = compact ? Math.sign(routes.reduce((sum, route) => sum + route.n * (route.advance || 0), 0)) : 0;
  const splitGatePlan = function* () {
    if (!compact || !contactCache) return null;
    const main = new Map();
    for (const route of routes) {
      if (route.fly || !route.gate) continue;
      const other = main.get(route.gate);
      if (!other || route.n * route.hp > other.n * other.hp) main.set(route.gate, route);
    }
    const upper = main.get('upper'), lower = main.get('lower');
    if (!upper || !lower || upper.tiles.filter(tile => lower.tiles.includes(tile)).length > 2) return null;
    const col = original.reduce((sum, unit) => sum + unit.col, 0) / original.length;
    const split = yield* refineWaveFormation(original, opts, units => evaluate(units, {
      routeFit: true, line: { col, advance }, alignLanes: true, sharedFire: true, splitGateContacts: true,
    }), 1);
    return split.some((unit, index) => unit !== original[index]) ? toPlan(split) : null;
  };
  if (splitOnly) {
    const split = yield* splitGatePlan();
    return split ? [split] : [];
  }
  const alternateStarts = () => starts.flatMap(start => {
    if (start.size !== original.length) return [];
    const units = original.map(({ uid }) => opts.get(uid).find(unit =>
      unit.key === start.get(uid) && unit.dir === planDir(start, uid)));
    return units.every(Boolean) ? [units] : [];
  });
  if (guardedOnly) {
    // [ASSUMED] A compact contact may require moving a group rather than
    // changing one tile from the current frontline at a time.
    const score = units => evaluate(units, { routeFit: true, holdAgainstRanged, holdAgainstMelee,
      compactBackup: !!ps._botCompactBackupContact, armorContact: !!transitionDefense,
      simultaneousLanes: !!transitionDefense, lanePressure: !!gatePressure,
      terrainInfection: !!ps._botVisibleInfection && !ps._botInfectionAblation,
      concealedGround: ps._botVisibleGrass ? model.stealthTerrain : null });
    const seeds = ps._botTransitionCompactStarts ? [original, ...alternateStarts()] : [original];
    const plans = [];
    for (const seed of seeds) {
      const guarded = yield* refineWaveFormation(seed, opts, score, 1);
      if (!guarded.some((unit, i) => unit !== original[i])) continue;
      const plan = toPlan(guarded);
      if (ps._botGuardedLaneMustImprove) plan.guardedContact = true;
      plans.push(plan);
    }
    return distinctPlans(plans);
  }
  let facingOnly = null;
  if (ps._botFixedTileFacing) {
    // [ASSUMED] Compare new facing directions with the same frontline and
    // support tiles. The score still accounts for healing and stack partners.
    const directions = new Map(original.map(unit => [unit.uid, opts.get(unit.uid).filter(choice => choice.key === unit.key)]));
    const aimed = yield* refineWaveFormation(original, directions, units => evaluate(units, { routeFit: testRouteDefense }), 1);
    if (aimed.some((unit, index) => unit.dir !== original[index].dir)) facingOnly = toPlan(aimed);
  }
  let mixedAir = null;
  if (ps._botMixedAirPressure && routes.some(route => route.fly) && routes.some(route => !route.fly)) {
    const supported = yield* refineWaveFormation(original, opts, units =>
      evaluate(units, { routeFit: true, mixedAirPressure: true }), 1);
    if (supported.some((unit, index) => unit !== original[index])) mixedAir = toPlan(supported);
  }
  if (compact) {
    const cols = [...new Set([...opts.values()].flatMap(choices => choices.map(unit => unit.col)))].sort((a, b) => a - b);
    if (cols.length > 1) {
      const rear = cols[Math.floor((cols.length - 1) / 3)];
      const front = cols[Math.ceil((cols.length - 1) * 2 / 3)];
      // Start each line from the strongest legal whole-board placement so
      // coordinated moves across both lanes need not win one tile at a time.
      const seeds = [original, ...alternateStarts()];
      const plans = [];
      let sheltered = null;
      for (const col of [rear, front]) {
        const options = {
          routeFit: testRouteDefense, line: { col, advance }, sharedFire: !!ps._botSharedFireSupport,
          alignLanes: !!ps._botAlignedLaneContacts,
        };
        const score = units => evaluate(units, options);
        let start = original;
        let value = score(start);
        for (const seed of seeds.slice(1)) {
          const other = score(seed);
          if (other > value) { start = seed; value = other; }
        }
        const refined = yield* refineWaveFormation(start, opts, score, 1);
        if (refined.some((unit, i) => unit.key !== original[i].key || unit.dir !== original[i].dir)) plans.push(toPlan(refined));
        if (holdAgainstRanged || holdAgainstMelee) {
          const compactBackup = !!ps._botCompactBackupContact;
          const guardedOptions = { ...options, routeFit: options.routeFit || compactBackup,
            holdAgainstRanged, holdAgainstMelee, compactBackup, armorContact: !!ps._botArmorContact,
            simultaneousLanes: !!ps._botSimultaneousLanes };
          const guardedScore = units => evaluate(units, guardedOptions);
          const guarded = yield* refineWaveFormation(refined, opts, guardedScore, 1);
          const guardedValue = guardedScore(guarded);
          if (!sheltered || guardedValue > sheltered.value) sheltered = { units: guarded, value: guardedValue };
        }
        if (ps._botPressureFormationSweep) {
          // [ASSUMED] Another sweep can move a supporting tile after its
          // frontline contact has changed. Rehearse both refinements.
          const again = yield* refineWaveFormation(refined, opts, score, 1);
          if (again.some((unit, i) => unit !== refined[i])) plans.push(toPlan(again));
        }
      }
      if (facingOnly) plans.push(facingOnly);
      if (sheltered?.units.some((unit, i) => unit.key !== original[i].key || unit.dir !== original[i].dir)) {
        const plan = toPlan(sheltered.units);
        if (ps._botGuardedLaneMustImprove) plan.guardedContact = true;
        plans.push(plan);
      }
      if (mixedAir) plans.push(mixedAir);
      if (ps._botKeepContactDepth) {
        // [ASSUMED] Move both contacts together to compare another depth
        // without losing cross-lane support during a one-unit search.
        const blockers = new Map(original.filter(unit => unit.block && unit.role > 0).map(unit => [unit.key, unit]));
        const contacts = new Set(routes.filter(route => !route.fly).map(route =>
          blockers.get(route.tiles.find(key => blockers.has(key)))).filter(Boolean));
        if (contacts.size > 1) {
          const score = units => evaluate(units, { routeFit: true, holdAgainstRanged, holdAgainstMelee, compactBackup: true });
          let coordinated = original;
          let value = score(original);
          for (const offset of [-1, 1]) {
            const shifted = original.map(unit => contacts.has(unit) ? opts.get(unit.uid)
              .find(option => option.row === unit.row && option.col === unit.col + offset && option.dir === unit.dir) : unit);
            if (!shifted.every(Boolean) || new Set(shifted.map(unit => unit.key)).size !== original.length) continue;
            const alternative = yield* refineWaveFormation(shifted, opts, score, 1);
            const candidate = score(alternative);
            if (candidate > value) { coordinated = alternative; value = candidate; }
          }
          if (coordinated !== original) plans.push(toPlan(coordinated));
        }
      }
      if (ps._botSplitGateContacts) {
        const split = yield* splitGatePlan();
        if (split) plans.push(split);
      }
      return plans;
    }
  }
  const refined = yield* refineWaveFormation(original, opts, evaluate);
  const plans = refined.some((unit, i) => unit !== original[i]) ? [toPlan(refined)] : [];
  if (facingOnly) plans.push(facingOnly);
  if (testRouteDefense) {
    const fitted = yield* refineWaveFormation(refined, opts, units => evaluate(units, { routeFit: true }), 1);
    if (fitted.some((unit, i) => unit !== refined[i])) plans.push(toPlan(fitted));
  }
  if (mixedAir) plans.push(mixedAir);
  return plans;
}

/** [ASSUMED] Fixed-three prefix, remaining legacy variants, then contact repairs of those variants; max eight.
 * Reuses map-independent planners, without RNG draws or mutations of Match configuration. */
export function* adaptiveCandidatePlansSteps(m, ps, chosen, plans) {
  const fixed = (yield* contactCandidatePlansSteps(m, ps, chosen, plans, { budget: 3 })).slice(0, 3);
  let pool = distinctPlans([...fixed, ...plans]);
  for (const base of plans.slice(1)) {
    if (pool.length >= 8) break;
    const repaired = yield* contactCandidatePlansSteps(m, ps, chosen, [base], { budget: 2 });
    pool = distinctPlans([...pool, ...repaired]);
  }
  return pool.slice(0, 8);
}

/** Trusted strategy hook pair; selecting it is explicit and leaves the legacy adapter untouched. */
export function createContactPrepSteps() {
  return createBotPrepSteps({
    arrangeSteps: (m, ps, options = {}) => arrangeSteps(m, ps, { ...options, candidatePlans: contactCandidatePlansSteps }),
  });
}

/**
 * Put the chosen pieces on their planned tiles, fill what is still off the board, then place summons. Placed summons go
 * back to their stacks first: they would sit on the plan's tiles (an operator moved onto one swaps it elsewhere), and a
 * 凯瑟琳 device left beside a tile its operator moved away from would face nothing (QA, playtest #6).
 */
function* applyPlanSteps(m, ps, chosen, target) {
  if (target?.contactReviewType) {
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    budget[CONTACT_REVIEW_BUDGET[target.contactReviewType].accepted] = true;
    ps._botBudget = budget;
    if (target.contactReviewType === 'covered-contact') ps._botCoveredContactRound = m.round;
  }
  for (const uid of target?.contactIncoming || []) {
    if (chosen.some(piece => piece.uid === uid)) continue;
    const incoming = ps.find(uid)?.piece;
    if (incoming) chosen = [...chosen, incoming];
  }
  if (target?.lowerCoreTier) {
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    budget.lowerCoreTier = true;
    ps._botBudget = budget;
  }
  if (target && target.lineup) {
    // another lineup (§37.37, §37.62, §37.63): each incoming piece takes the tile of the one it replaces first
    for (const [o, i] of target.swaps || []) {
      const out = ps.find(o), inn = ps.find(i);
      if (out && inn && out.area === 'board' && inn.area !== 'board') {
        const [r, c] = parseKey(out.key);
        tryDo(() => ps.move(i, { area: 'board', row: r, col: c }, pieceDir(out.piece)));
      }
    }
    chosen = chosen.filter((p) => target.lineup.has(p.uid));
  }
  liftTokens(ps);
  // move pieces onto their targets (board → board moves swap; hand → board may swap an occupant back to the hand)
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const p of chosen) {
      const k = target.get(p.uid);
      if (!k) continue;
      const loc = ps.find(p.uid);
      const dir = planDir(target, p.uid);
      if (!loc || (loc.area === 'board' && loc.key === k && pieceDir(loc.piece) === dir)) continue;
      const [r, c] = parseKey(k);
      // onto its own tile: an in-place re-orientation (not a move)
      if (tryDo(() => ps.move(p.uid, { area: 'board', row: r, col: c }, dir)) && loc.key !== k) moved = true;
    }
    if (!moved) break;
  }
  // a swap the replaced piece's tile refused (a melee piece in for one on a 高台 tile) leaves that piece deployed and the
  // board full: it steps onto the incoming piece's planned tile (or into the hand), which the incoming piece then takes
  if (target && target.lineup) {
    for (const [o, i] of target.swaps || []) {
      const out = ps.find(o), inn = ps.find(i), k = target.get(i);
      if (!out || !inn || out.area !== 'board' || inn.area === 'board' || !k) continue;
      const [r, c] = parseKey(k);
      if (out.key !== k && !tryDo(() => ps.move(o, { area: 'board', row: r, col: c }, pieceDir(out.piece)))) {
        const idx = freeSlot(ps.hand);
        if (idx < 0 || !tryDo(() => ps.move(o, { area: 'hand', idx }))) continue;
      }
      tryDo(() => ps.move(i, { area: 'board', row: r, col: c }, planDir(target, i)));
    }
  }
  // anything chosen still off the board: the best remaining free tile
  // (the server's g.move decides legality: a refused tile is excluded on the second pass)
  const refused = new Set();
  for (let pass = 0; pass < 2; pass++) {
    const off = chosen.filter((p) => { const loc = ps.find(p.uid); return loc && loc.area !== 'board'; });
    if (!off.length || ps.deployCount >= ps.deployCap) break;
    yield;
    const again = yield* planLayoutSteps(m, ps, off, LAYOUT_PARAMS, { occupied: new Set([...ps.board.keys(), ...refused]) });
    for (const p of off) {
      const k = again.get(p.uid);
      if (!k || ps.deployCount >= ps.deployCap) continue;
      const [r, c] = parseKey(k);
      if (!tryDo(() => ps.move(p.uid, { area: 'board', row: r, col: c }, planDir(again, p.uid)))) refused.add(k);
    }
    if (!refused.size) break;
  }
  for (const move of target?.summonMoves || []) {
    if (ps.board.has(move.key)) continue;
    const token = [...ps.hand, ...ps.temp].find(p => p?.kind === 'token' && p.id === move.id && p.ownerUid === move.ownerUid);
    if (!token) continue;
    const [row, col] = parseKey(move.key);
    if (tryDo(() => ps.move(token.uid, { area: 'board', row, col }, move.dir))) yield;
  }
  // The rehearsal already included its planned summons. Extra summons can
  // still take free tiles, but cannot push a rehearsed operator off its tile.
  yield* placeTokensSteps(m, ps, !target?.keepSummonPlan && (!ps._botKeepForecastTiles || !target?.summonMoves));
}

/** Board summons back to their hand stacks (or a free hand slot). */
function liftTokens(ps) {
  for (const p of [...ps.board.values()]) {
    if (p.kind !== 'token') continue;
    const stack = ps.hand.findIndex((x) => x && x.kind === 'token' && x.ownerUid === p.ownerUid && x.id === p.id);
    const idx = stack >= 0 ? stack : freeSlot(ps.hand);
    if (idx >= 0) tryDo(() => ps.move(p.uid, { area: 'hand', idx }));
  }
}

/**
 * Summons that help the operator on the tile they face (range 1-1: their own tile + the one in front) instead of
 * covering the enemy path: 凯瑟琳's 爬行号·防护单元 (a hand piece since user playtest #6).
 */
const FRONT_SUPPORT_TOKENS = new Set(['token_10041_cathy_catsld']);
/** Device tile offsets around an operator (behind it — enemies come from the gates on the right —, above, below, in front) and the facing that points back at it. */
const SUPPORT_SPOTS = Object.freeze([[0, -1, 'RIGHT'], [1, 0, 'DOWN'], [-1, 0, 'UP'], [0, 1, 'LEFT']]);

/**
 * A tile + direction for a front-support device: next to the most valuable operator no device faces yet (blockers
 * first — they take the hits —, then DPS), pointing at it; null when none is free.
 */
function supportSpot(m, ps, p) {
  const rec = (ps.gd || m.gd).token(p.id);
  if (!rec) return null;
  const map = ps.deployMap();
  const pos = positionClass(rec);
  const faced = new Set();
  for (const [k, q] of ps.board) {
    if (q.kind !== 'token' || !FRONT_SUPPORT_TOKENS.has(q.id)) continue;
    const [r, c] = parseKey(k);
    const [dr, dc] = rotateOffset(0, 1, pieceDir(q));
    faced.add(tileKey(r + dr, c + dc));
  }
  const ops = [...ps.board.entries()].filter(([k, q]) => q.kind === 'chess' && !faced.has(k)).map(([k, q]) => [k, (ps.gd || m.gd).chess(q.id)]).filter(([, c]) => c)
    .sort((a, b) => Number(isBlocker(b[1])) - Number(isBlocker(a[1])) || dpsOf(b[1]) - dpsOf(a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  for (const [k] of ops) {
    const [r, c] = parseKey(k);
    for (const [dr, dc, dir] of SUPPORT_SPOTS) {
      const t = tileKey(r + dr, c + dc);
      if (!ps.board.has(t) && canPlace(map, pos, r + dr, c + dc)) return [r + dr, c + dc, dir];
    }
  }
  return null;
}

/** Tiles a summon placement tries before giving up (a refused tile is skipped and the next best one taken). */
const SUMMON_TRIES = 4;

/**
 * Placeable summons from the hand / temp onto the best free tiles (one per stack count). The server's g.move decides
 * legality: a refused tile is excluded and the next best one tried (SUMMON_TRIES).
 */
function* placeTokensSteps(m, ps, screen = true) {
  const gd = ps.gd || m.gd;
  const tokens = [...ps.hand, ...ps.temp].filter(piece => piece?.kind === 'token');
  const frontline = ps._botFrontlinePriority && m.wave;
  if (frontline) {
    tokens.sort((a, b) => frontlinePriority(b, gd.token(b.id)) - frontlinePriority(a, gd.token(a.id)));
  }
  for (const p of tokens) {
    for (let n = p.count || 1; n > 0; n--) {
      yield;
      if (FRONT_SUPPORT_TOKENS.has(p.id)) {
        const spot = supportSpot(m, ps, p);
        if (!spot || !tryDo(() => ps.move(p.uid, { area: 'board', row: spot[0], col: spot[1] }, spot[2]))) break;
        continue;
      }
      const refused = new Set();
      let placed = false;
      const rec = ps._botBossTokenFire && !m.wave ? gd.token(p.id) : null;
      const firing = rec && rec.attackKind !== 'none' && dpsOf(rec) > 0 && frontlineBlockCount(p, rec) === 0;
      const layout = firing ? { ...LAYOUT_PARAMS, body: FA_BODY_WEIGHT, fixedLeader: true, leaderHitbox: true, fixedBossToken: true, leaderRouteWeight: 2 }
        : LAYOUT_PARAMS;
      for (let t = 0; t < SUMMON_TRIES && !placed; t++) {
        const plan = yield* planLayoutSteps(m, ps, [p], layout, { occupied: new Set([...ps.board.keys(), ...refused]) });
        const k = plan.get(p.uid);
        if (!k) break;
        const [r, c] = parseKey(k);
        if (tryDo(() => ps.move(p.uid, { area: 'board', row: r, col: c }, planDir(plan, p.uid)))) placed = true;
        else refused.add(k);
      }
      if (!placed) break;
    }
  }
  if (frontline && screen) yield* screenWithSummons(m, ps);
}

/** Compare one non-blocking summon on its current tile and a legal boss firing tile. */
function* previewBossTokenMove(m, ps) {
  const gd = ps.gd || m.gd;
  const model = fieldModel(m, ps, true, null, false, true);
  if (!model.lead) return;
  const layout = { ...LAYOUT_PARAMS, body: FA_BODY_WEIGHT, fixedLeader: true, leaderHitbox: true, fixedBossToken: true };
  const mate = ps._botVisibleBossPair ? visibleBossMateInput(m, ps) : null;
  const seconds = faFightSeconds(m);
  for (const [origin, piece] of ps.board) {
    if (piece.kind !== 'token' || FRONT_SUPPORT_TOKENS.has(piece.id)) continue;
    const rec = gd.token(piece.id);
    if (!rec || rec.attackKind === 'none' || dpsOf(rec) <= 0 || frontlineBlockCount(piece, rec) > 0) continue;
    const hitsLeader = (key, dir) => rangeTiles(rec, ...parseKey(key), dir).some(tile => model.lead.tiles.has(tile));
    if (hitsLeader(origin, pieceDir(piece))) continue;
    const occupied = new Set([...ps.board.keys()].filter(key => key !== origin));
    const plan = yield* planLayoutSteps(m, ps, [piece], layout, { occupied, measure: true });
    const key = plan.get(piece.uid);
    const dir = planDir(plan, piece.uid);
    if (!key || !hitsLeader(key, dir) || !ps._legal(piece, ...parseKey(key))) continue;
    const baseline = new Map(ps.board);
    const proposal = new Map(baseline);
    proposal.delete(origin);
    proposal.set(key, { ...piece, dir });
    const args = [baseline, proposal].map(board => visibleBossBattleOptions(m, ps, board, seconds, mate));
    if (args.some(input => !input)) return;
    const results = [];
    const run = new RehearsalRun(args.map(input => () => m.newBattle(input, { preview: true })), ps.playerId,
      Math.round(seconds * 30) + 1, { prune: false, stage: 2, onComplete(result, i) {
        if (result.errors || result.synthetic) return;
        const perPlayer = Object.values(result.perPlayer);
        results[i] = {
          damage: perPlayer.reduce((sum, row) => sum + (row.bossDamage || 0), 0),
          leaks: perPlayer.reduce((sum, row) => sum + row.leaked.filter(leak => leak && leak.counted !== false).length, 0),
        };
      } });
    while (!run.run(() => run.spent >= 128)) yield;
    const [before, after] = results;
    // [ASSUMED] Require a material damage gain at the same or lower leak count.
    if (before && after && after.leaks <= before.leaks
      && after.damage - before.damage >= Math.max(10000, 0.005 * before.damage)) {
      const [row, col] = parseKey(key);
      tryDo(() => ps.move(piece.uid, { area: 'board', row, col }, dir));
    }
    return;
  }
}

// Use the same free-tile planner without moving cards on the live board. The
// resulting intentions are applied through the server's ordinary move rules.
export function* previewExtraTokenMoves(m, ps, board, planned) {
  const moves = [...planned];
  const gd = ps.gd || m.gd;
  const owners = new Set([...board.values()].filter(piece => piece.kind === 'chess').map(piece => piece.uid));
  const tokens = [...ps.hand, ...ps.temp, ...ps.board.values()]
    .filter(piece => piece?.kind === 'token' && (piece.ownerUid == null || owners.has(piece.ownerUid)))
    .sort((a, b) => frontlinePriority(b, gd.token(b.id)) - frontlinePriority(a, gd.token(a.id)));
  if (!tokens.length) return moves;
  const map = ps.deployMap();
  const view = Object.assign(Object.create(ps), { board, deployMap: () => map });
  const keyOf = piece => piece.id + '|' + (piece.ownerUid ?? '');
  const used = new Map();
  for (const move of planned) used.set(keyOf(move), (used.get(keyOf(move)) || 0) + 1);
  const reserve = (piece, key, dir) => {
    moves.push({ id: piece.id, ownerUid: piece.ownerUid, key, dir });
    board.set(key, { ...piece, uid: -moves.length, count: 1, dir });
  };
  for (const piece of tokens) {
    const id = keyOf(piece);
    const count = piece.count || 1;
    const already = Math.min(count, used.get(id) || 0);
    used.set(id, (used.get(id) || 0) - already);
    for (let n = already; n < count; n++) {
      if (FRONT_SUPPORT_TOKENS.has(piece.id)) {
        const spot = supportSpot(m, view, piece);
        if (!spot || !view._legal(piece, spot[0], spot[1])) break;
        reserve(piece, tileKey(spot[0], spot[1]), spot[2]);
        continue;
      }
      const occupied = new Set(board.keys());
      let placed = false;
      for (let attempt = 0; attempt < SUMMON_TRIES && !placed; attempt++) {
        const plan = yield* planLayoutSteps(m, view, [piece], LAYOUT_PARAMS, { occupied, measure: true });
        const key = plan.get(piece.uid);
        if (!key) break;
        if (!view._legal(piece, ...parseKey(key))) {
          occupied.add(key);
          continue;
        }
        reserve(piece, key, planDir(plan, piece.uid));
        placed = true;
      }
      if (!placed) break;
    }
  }
  return moves;
}

// [ASSUMED] Back a legal blocking summon with the operator it replaces at
// first contact, provided the swap preserves a useful attack or healing range.
function* summonScreenTargets(ps, board, source, summon, model, ground) {
  const gd = ps.gd || ps.m.gd;
  const [sr, sc] = parseKey(source);
  for (const route of model.routes) {
    if (route.fly || !route.tiles.includes(source)) continue;
    const next = route.tiles.slice(0, route.tiles.indexOf(source)).find(key => {
      const p = board.get(key);
      const record = p?.kind === 'token' ? gd.token(p.id) : p ? gd.chess(p.id) : null;
      return ground.get(key) === 'melee' && p && frontlineBlockCount(p, record) > 0;
    });
    const holder = board.get(next);
    if (holder?.kind !== 'chess' || holder.uid === summon.ownerUid) continue;
    const record = rangeRec(ps, gd.chess(holder.id));
    if (!record || !canPlace(ground, placeClass(ps, gd.chess(holder.id)), sr, sc)) continue;
    const range = rangeTiles(record, sr, sc, pieceDir(holder));
    const useful = isHealer(record) ? range.some(key => board.get(key)?.kind === 'chess')
      : range.some(key => model.index.has(key));
    if (!useful) continue;
    if (ps._botScreenedContacts) {
      const positions = new Map([...board].map(([key, piece]) =>
        [piece.uid, [...parseKey(piece === holder ? source : key), pieceDir(piece)]]));
      const support = rangedContactCoverage(ps, board.values(), piece => [positions.get(piece.uid)]);
      if (support.size && !support.has(next)) continue;
    }
    yield next;
  }
}

function* screenWithSummons(m, ps) {
  const gd = ps.gd || m.gd;
  const model = fieldModel(m, ps);
  const ground = ps.deployMap();
  for (const [source, summon] of [...ps.board]) {
    if (ps.board.get(source) !== summon || summon.kind !== 'token' || FRONT_SUPPORT_TOKENS.has(summon.id)
      || !frontlinePriority(summon, gd.token(summon.id))) continue;
    for (const next of summonScreenTargets(ps, ps.board, source, summon, model, ground)) {
      const [r, c] = parseKey(next);
      if (tryDo(() => ps.move(summon.uid, { area: 'board', row: r, col: c }, pieceDir(summon)))) {
        yield;
        break;
      }
    }
  }
}

/** Free equip slots under the room's morph policy and the carrier's official per-form capacity. */
function slotFree(m, ps, p, incoming = null) {
  const gd = ps?.gd || m.gd;
  const policy = morphSlotPolicy(ruleOption(m?.rules, 'morphPairing'), (it) => !!gd.item(it?.id)?.canGiveBond);
  const items = p?.items || [];
  return policy.accepts(items, incoming) && (!policy.occupies(incoming) || policy.slotsUsed(items) < policy.slotCap(gd.equipSlots(p?.id)));
}

/** What an item does: the key of its first buff (data/items.json `buffs`, e.g. use_equip_reward_char_chess). */
const itemEffect = (rec) => (rec && Array.isArray(rec.buffs) && rec.buffs[0] && typeof rec.buffs[0].key === 'string' ? rec.buffs[0].key : '');

/**
 * 规程 renamed the 盟约 consume keys (builtinMeta.js). Those new keys do not occur on older items, so the map never
 * changes a 盟约 / 第一期 decision. [ASSUMED] 拟态物质 is bought and worn like the 盟约 one whenever a normal pair of
 * tier ≥ 4 is owned — its effect grants that operator even when the pool is empty, otherwise a random same-tier
 * operator. 简易通讯机, 寻呼模块 and 人事部记录 read the carrier's first bond, so that bond is what the carrier score
 * counts. 卫戍推荐信 stays equipped and waits for a free slot instead of replacing a worn item.
 */
const EFFECT_ALIAS = Object.freeze({
  use_equip_spe_goods_first_bond: 'use_equip_reward_special_goods_char_chess',
  use_equip_reward_same_tier: 'use_equip_reward_char_chess',
  use_equip_next_gold: 'use_equip_gain_coin_when_next_round_start',
  equip_tier_recr_gift: 'use_equip_recruit_new_char_and_give_char_to_player_most_bond',
  use_equip_bond_layer: 'use_equip_reward_char_chess_bond_layer',
  equip_destory_first_bond_char: 'use_equip_reward_char_chess_with_same_bond',
  equip_use_main_bond: 'use_equip_reward_char_chess_with_same_bond',
  prep_end_act_bond: 'use_equip_reward_char_chess_bond_layer',
});
const FIRST_BOND_KEYS = new Set(['equip_destory_first_bond_char', 'use_equip_spe_goods_first_bond', 'equip_use_main_bond']);
const effectKey = (rec) => EFFECT_ALIAS[itemEffect(rec)] || itemEffect(rec);

/** 突变细胞 (buff char_chess_transformation_equip). */
const isMutationCell = (gd, itemId) => itemEffect(gd.item(itemId)) === 'char_chess_transformation_equip';

/**
 * §37.41 [ASSUMED]: the shop items that make an elite are bought despite §37.39 — ahead of the refreshes (ELITE_ITEM added
 * to the buy score, no refresh comparison): 博士投影 (5 funds, the wearer turns elite at the next round start: itemTarget's
 * strongest normal deployed operator) while a deployed normal operator of tier ≥ ELITE_ITEM_TIER can wear it before the
 * Final Assault prep, and 拟态物质 (4 funds, the third copy of a held pair) while a normal pair of tier ≥ ELITE_ITEM_TIER
 * still has copies in the pool. The community's 「拟态物质在差一只合成时买」 (handoff/round55 community research 装6).
 * Paired 终极 results in docs/history/0.4.0.md §37.41.
 */
const WANTED_ITEM = 40;
const ELITE_ITEM_TIER = 4;
function eliteItem(m, ps, id) {
  const gd = ps.gd || m.gd;
  const rec = gd.item(id);
  switch (effectKey(rec)) {
    case 'equip_round_start_upgrade_char':
      return m.round < gd.bossRound && [...ps.board.values()].some((p) => p.kind === 'chess' && !gd.isGolden(p.id)
        && gd.tierOf(p.id) >= ELITE_ITEM_TIER && slotFree(m, ps, p, rec));
    case 'use_equip_reward_char_chess':
      // [ASSUMED] 规程 拟态物质 still pays out when the pool is empty (requirePool false).
      for (const [base, k] of copyCounts(m, ps)) {
        if (k + 1 < mergeNeed(m, base) || gd.tierOf(base) < ELITE_ITEM_TIER) continue;
        if (itemEffect(rec) === 'use_equip_reward_same_tier') return true;
        const supply = ps._botPlayerView || typeof ps.poolOf !== 'function' ? planningPool(m, ps) : ps.poolOf(base);
        if (supply.left(base) > 0) return true;
      }
      return false;
    default:
      return false;
  }
}

/**
 * §37.41 [ASSUMED] (the maintainer, 2026-10-29: 「前期精打细算玩偶以及全时期的见钱眼开玩偶也都是非常不错的道具」): in solo,
 * 精打细算玩偶 (3 funds, +1 fund every later round start) while DOLL_ROUNDS_LEFT rounds remain before the Final Assault and
 * 见钱眼开玩偶 (1 fund, +2 next round) before the Final Assault prep. Bought like the elite items and destroyed at once. Not
 * in co-op: there the mid-game enemies carry 2–2.5× the solo HP and the funds held back cost seats (history §37.41).
 */
const DOLL_ROUNDS_LEFT = 5;
function dollItem(m, ps, id) {
  if (!m.isSolo) return false;
  const key = effectKey((ps.gd || m.gd).item(id));
  if (key === 'gain_coin_when_round_start') return m.gd.bossRound - m.round >= DOLL_ROUNDS_LEFT;
  if (key === 'use_equip_gain_coin_when_next_round_start') return m.round < m.gd.bossRound;
  return false;
}

/** A loose piece: a bond item (giveBondId, not a 变形同构体) / a 变形同构体 (canGiveBond). */
const isBondItem = (gd, p) => !!p && p.kind === 'item' && !!gd.item(p.id)?.giveBondId && !gd.item(p.id)?.canGiveBond;
const isMorph = (gd, p) => !!p && p.kind === 'item' && !!gd.item(p.id)?.canGiveBond;
/** The bond's top threshold exceeds the deploy cap (炎 9 > 8): only 调和 plus a conversion reaches it. */
const topAboveCap = (m, ps, bond) => { const th = bond ? (ps.gd || m.gd).bond(bond)?.thresholds : null; return Array.isArray(th) && th.length > 0 && th[th.length - 1] > ps.deployCap; };
/** A held (loose) bond item of `bond`. */
const holdsBondItem = (m, ps, bond) => ps.itemCards().some((p) => isBondItem(ps.gd || m.gd, p) && (ps.gd || m.gd).item(p.id).giveBondId === bond);

/**
 * §37.41 [ASSUMED] 9 炎 (the maintainer: 「大炎盟约缪尔赛斯转炎可以做到8人口9大炎」, 「一般只买自己准备玩的阵容可能需要的转职装备，
 * 方便后面出缪尔赛斯的时候用转职球引入强力外援」): for a focus whose top tier exceeds the deploy cap, one of its bond items is
 * bought from NINE_FROM and held; 缪尔赛思 then counts as two of its members (bondValue: 调和 + her conversion) and the
 * 变形同构体 she brings goes on her with it (morphPlan). Every other bond item goes on as before.
 */
const NINE_FROM = 6;
function nineItem(m, ps, id, ctx) {
  const gd = ps.gd || m.gd, rec = gd.item(id);
  if (!rec || rec.canGiveBond || !ctx.focus || rec.giveBondId !== ctx.focus || !topAboveCap(m, ps, ctx.focus)) return false;
  return m.round >= NINE_FROM && m.round < gd.bossRound && countFree(ps.hand) >= 2 && !holdsBondItem(m, ps, ctx.focus);
}

/** §37.41: the shop items bought despite §37.39 (ahead of the refreshes, WANTED_ITEM). */
const shopItemWanted = (m, ps, id, ctx) => eliteItem(m, ps, id) || dollItem(m, ps, id) || nineItem(m, ps, id, ctx)
  || lendItem(m, ps, id, ctx) || routeConversionItem(m, ps, id) || visibleConversionPartner(m, ps, id, ctx);

// [ASSUMED] A visible item can earn its price when a held morph turns it
// into an actual alliance breakpoint for a legal carrier.
function visibleConversionPartner(m, ps, id, ctx) {
  if (!ps._botVisibleConversionPurchase || m.round < 10) return false;
  const gd = ps.gd || m.gd;
  const offer = { kind: 'item', id };
  if (!isBondItem(gd, offer) || gd.tierOf(id) < 4 || ps.completesItemMerge(id)) return false;
  const bond = gd.item(id).giveBondId;
  if (botBondUnavailable(m, bond, ps) || holdsBondItem(m, ps, bond)) return false;
  const morph = ps.itemCards().find(piece => isMorph(gd, piece));
  if (!morph) return false;
  const plan = morphPlan(m, ps, morph, ctx, offer);
  return plan?.X === offer && plan.gain >= 8;
}

// [ASSUMED] Protect the equipment budget for a conversion with a concrete recipient and a threshold to open.
function routeGear(m, ps) {
  const plan = ps._botNaturalBonds;
  return plan?.gear && plan.round === m.round ? plan : null;
}

function routeGearTargets(plan) {
  const { primary } = plan;
  return new Set([primary.id, ...primary.boardBonds, ...primary.handBonds].filter(Boolean));
}

function routeConversionItem(m, ps, id) {
  const plan = routeGear(m, ps);
  if (!plan || (plan.pressure && m.round < m.gd.bossRound)) return false;
  const gd = ps.gd || m.gd;
  const item = gd.item(id);
  const bond = item?.giveBondId;
  if (!bond || item.canGiveBond || botBondUnavailable(m, bond, ps) || !routeGearTargets(plan).has(bond)) return false;
  if (holdsBondItem(m, ps, bond)) return false;
  const actual = ps.bonds[bond]?.count || 0;
  const threshold = (gd.bond(bond)?.thresholds || []).find(n => n > actual);
  if (m.round >= 6 && bond === plan.primary.id && threshold === actual + 1 && !plan.pressure
    && (gd.bond(bond)?.buffs || []).some(b => b.key === 'bond_layer_added_reward_equip')
    && [...ps.board.values()].some(p => p.kind === 'chess' && pieceBonds(gd, p, m.rules).includes(bond)
      && slotFree(m, ps, p, item))) return true;
  if (threshold !== actual + 1) return false;
  const morph = ps.itemCards().find(p => isMorph(gd, p));
  if (!morph) return false;
  const morphItem = gd.item(morph.id);
  const policy = morphSlotPolicy(ruleOption(m.rules, 'morphPairing'), it => !!gd.item(it?.id)?.canGiveBond);
  return [...ps.board.values()].some(p => {
    if (p.kind !== 'chess' || pieceBonds(gd, p, m.rules).includes(bond)) return false;
    const items = p.items || [];
    return policy.accepts(items, morphItem) && policy.accepts(items, item)
      && policy.slotCap(gd.equipPerChess) - policy.slotsUsed(items)
      >= Number(policy.occupies(item)) + Number(policy.occupies(morphItem));
  });
}

/**
 * §37.44: the item tier up to which the strategy turns the focus bond's top tier into lending a skill-starting member's
 * equipment to its 8 neighbours (娜仁图亚's 6 萨尔贡: a bond buff with `valid_in_band` and `filter_item_level`), else 0.
 */
function lendsEquipment(m, ps, bond) {
  const rec = bond ? (ps.gd || m.gd).bond(bond) : null;
  const b = (rec?.buffs || []).find((x) => x?.bbStr?.valid_in_band === ps.bandId && Number(x.bb?.filter_item_level) > 0);
  return b ? Number(b.bb.filter_item_level) : 0;
}
/**
 * §37.44 [ASSUMED]: with such a strategy and LEND_MEMBERS owned members of the focus, a combat item of tier ≥ LEND_TIER up to
 * the lent tier is bought for a deployed member with a free slot (§37.39 left that top tier without equipment to lend).
 */
const LEND_MEMBERS = 4;
const LEND_TIER = 3;
function lendItem(m, ps, id, ctx) {
  const lent = lendsEquipment(m, ps, ctx.focus);
  if (!lent || (ctx.owned.counts.get(ctx.focus) || 0) < LEND_MEMBERS) return false;
  const gd = ps.gd || m.gd, rec = gd.item(id);
  if (!rec || rec.itemType !== 'EQUIP' || rec.tier < LEND_TIER || rec.tier > lent || rec.giveBondId || rec.canGiveBond) return false;
  const key = itemEffect(rec);
  if ((typeof rec.kind === 'string' && rec.kind.startsWith('consume')) || !key || key.startsWith('use_') || key.includes('coin')) return false;
  return [...ps.board.values()].some((p) => p.kind === 'chess' && (chessRec(m, p.id, ps)?.bonds || []).includes(ctx.focus) && slotFree(m, ps, p, rec));
}

/**
 * §37.42 [ASSUMED] (the maintainer, 2026-10-29: 「缪尔赛思除了炎盟约我基本都是到手就卖不留着，这样能提高再次拿到的概率」): a
 * normal chess whose gain brings a 变形同构体 (缪尔赛思, garrison SERVER_GAIN_EQUIP) is sold as soon as it arrives — the
 * 变形同构体 stays, the copy goes back to the pool — unless the focus's top tier exceeds the deploy cap (炎: 调和 and her
 * conversion make 9, §37.41). An advisor's protected piece stays. Paired 终极 results in docs/history/0.4.0.md §37.42.
 */
function bringsMorph(m, ps, id) {
  const gd = ps?.gd || m.gd;
  return (chessRec(m, id, ps)?.garrisonIds || []).some((gid) => {
    const g = gd.garrison(gid);
    return g?.effectType === 'SERVER_GAIN_EQUIP' && !!gd.item(g.bbStr?.chess)?.canGiveBond;
  });
}
function routeKeepsHarmony(m, ps, ctx, id) {
  const plan = routeGear(m, ps);
  const gd = ps.gd || m.gd;
  const core = plan?.primary.id;
  if (!core || m.round < 7 || !gd.chess(id)?.bonds?.some(b => gd.bond(b)?.activeType === 'MANI')) return false;
  if (ps.allChess().filter(p => bringsMorph(m, ps, p.id)).length > 1) return false;
  const n = ctx.owned.counts.get(core) || 0;
  const target = plan.primary.target;
  const conversion = n + 2 === target && m.round >= 9 && holdsBondItem(m, ps, core);
  return n > 0 && (n + 1 === target || conversion) && n < ps.deployCap;
}

const sellOnArrival = (m, ps, ctx, id) => !(ps.gd || m.gd).isGolden(id) && bringsMorph(m, ps, id)
  && !(ctx.focus && topAboveCap(m, ps, ctx.focus)) && !routeKeepsHarmony(m, ps, ctx, id);

function fightingMorphRoster(m, ps, ctx = null) {
  return ps._botKeepFightingMorph
    ? new Set(chooseLineup(m, ps, ctx || context(m, ps)).set.map(piece => piece.uid)) : null;
}

function sellMorphBringers(m, ps) {
  if (!ps.allChess().some((p) => bringsMorph(m, ps, p.id))) return;
  const ctx = context(m, ps);
  const lineup = fightingMorphRoster(m, ps, ctx);
  // [ASSUMED] Keep a morph source while it is part of the current combat lineup.
  for (const p of ps.allChess()) {
    if (!lineup?.has(p.uid) && sellOnArrival(m, ps, ctx, p.id) && !planProtected(m, ps, p)) tryDo(() => ps.sell(p.uid));
  }
}

/**
 * §37.41 [ASSUMED]: where a 变形同构体 goes (it grants the bond of a bond item worn with it) — the operator of chooseLineup's set
 * whose granted bond (a worn bond item, or a held one equipped with it) raises lineupScore most beyond the items' own
 * value; null: none gains (the morph then waits for a focus whose top tier needs it, else takes the usual target).
 */
function morphPlan(m, ps, morph, ctx, visiblePartner = null) {
  const gd = ps.gd || m.gd;
  const policy = morphSlotPolicy(ruleOption(m?.rules, 'morphPairing'), (it) => !!gd.item(it?.id)?.canGiveBond);
  const cur = chooseLineup(m, ps, ctx);
  const base = lineupScore(m, ps, cur.set, ctx);
  const loose = ps.itemCards().filter((p) => isBondItem(gd, p));
  const morphRec = gd.item(morph.id);
  if (visiblePartner) loose.push(visiblePartner);
  const currentTiers = visiblePartner ? lineupBonds(m, ps, cur.set) : null;
  let best = null;
  for (const P of cur.set) {
    const saved = P.items;
    const items = saved || [];
    if (items.some((it) => gd.item(it.id)?.canGiveBond) || !policy.accepts(items, morphRec)) continue;
    const free = policy.slotCap(gd.equipPerChess) - policy.slotsUsed(items) - (policy.occupies(morphRec) ? 1 : 0);
    const options = [];
    if (free >= 0 && items.some((it) => gd.item(it.id)?.giveBondId)) options.push(null);
    if (free >= 1) for (const X of loose) options.push(X);
    for (const X of options) {
      if (X === visiblePartner && X && !policy.accepts(items, gd.item(X.id))) continue;
      P.items = [...items, { id: morph.id, uid: -1 }, ...(X ? [{ id: X.id, uid: -2 }] : [])];
      try {
        if (X && X === visiblePartner) {
          const tiers = lineupBonds(m, ps, cur.set);
          if (ctx.lockedCore && !preservesDedicatedCore(m, ps, ctx.lockedCore, currentTiers[ctx.lockedCore], cur.set)) continue;
          if (!Object.entries(tiers).some(([id, state]) => state.tier > (currentTiers[id]?.tier || 0))) continue;
        }
        const gain = lineupScore(m, ps, cur.set, ctx) - base - 5 * (X ? 2 : 1); // unitBase counts 5 per worn item
        if (gain > (best ? best.gain : 0.5)) best = { P, X, gain };
      } finally {
        P.items = saved;
      }
    }
  }
  if (ps._botReserveConversionPair && gd.config.version?.rules?.benchEquip !== false) {
    const currentBonds = lineupBonds(m, ps, cur.set);
    const core = ctx.lockedCore ? currentBonds[ctx.lockedCore] : null;
    // [ASSUMED] Compare a well-equipped reserve with a conversion when
    // it can add a tier without weakening the selected dedicated core.
    for (const piece of ps.allChess()) {
      if (cur.set.includes(piece) || !slotFree(m, ps, piece, morphRec)) continue;
      const items = piece.items || [];
      if (items.some(item => gd.item(item.id)?.canGiveBond)) continue;
      const free = policy.slotCap(gd.equipPerChess) - policy.slotsUsed(items) - Number(policy.occupies(morphRec));
      const choices = loose.filter(card => {
        const record = gd.item(card.id);
        return free >= Number(policy.occupies(record)) && policy.accepts(items, record);
      });
      if (items.some(item => gd.item(item.id)?.giveBondId)) choices.unshift(null);
      for (const partner of choices) {
        const projected = { ...piece, items: [...items, { id: morph.id, uid: -1 },
          ...(partner ? [{ id: partner.id, uid: -2 }] : [])] };
        for (const out of cur.set) {
          const trial = cur.set.map(member => member === out ? projected : member);
          if (!preservesDedicatedCore(m, ps, ctx.lockedCore, core, trial)) continue;
          const bonds = lineupBonds(m, ps, trial);
          if (!Object.entries(bonds).some(([id, state]) => state.tier > (currentBonds[id]?.tier || 0))) continue;
          const gain = lineupScore(m, ps, trial, ctx) - base - (partner ? 10 : 5);
          if (gain > (best?.gain ?? 0.5)) best = { P: piece, X: partner, gain };
        }
      }
    }
  }
  if (best || !ps._botReserveMorph || !ctx.lockedCore) return best;

  // [ASSUMED] A reserve already wearing the matching item may complete
  // the locked core even when the current deployment has no useful carrier.
  const currentTier = lineupBonds(m, ps, cur.set)[ctx.lockedCore]?.tier || 0;
  const deployed = new Set(cur.set.map(piece => piece.uid));
  for (const piece of ps.allChess()) {
    const saved = piece.items || [];
    if (deployed.has(piece.uid) || !saved.some(it => gd.item(it.id)?.giveBondId === ctx.lockedCore)
      || !slotFree(m, ps, piece, morphRec)) continue;
    piece.items = [...saved, { id: morph.id, uid: -1 }];
    try {
      const projection = chooseLineup(m, ps, ctx);
      const tier = lineupBonds(m, ps, projection.set)[ctx.lockedCore]?.tier || 0;
      if (tier <= currentTier || !projection.set.includes(piece)) continue;
      const gain = projection.score - base - 5;
      if (!best || gain > best.gain) best = { P: piece, X: null, gain };
    } finally {
      piece.items = saved;
    }
  }
  return best;
}

/**
 * Whom the bot injects with 突变细胞 (after the battle its carrier — deployed or on the bench: every owned carrier's item
 * hooks run — is destroyed and a random operator one tier higher joins the bench, PlayerState.transformChess; the next
 * prep's lineup step deploys it like any owned unit, so a deployed carrier only costs a re-placement): a normal operator
 * below 6阶 with a free equip slot — never an elite, never one of a merge pair (the merge progress would be lost), nobody
 * already carrying a cell. §37.45 [ASSUMED]: the highest tier first (TIER_POWER grows with the tier, so a 5阶 that becomes
 * a random 6阶 gains more than a 1阶 that becomes a 2阶; the cell comes back every round, 1 → 6 in five battles), a
 * member of the focus bond last (its count would drop), then the least valuable. null: the cell waits in the hand.
 */
export function cellTarget(m, ps, ctx = context(m, ps)) {
  const gd = ps?.gd || m.gd;
  let best = null;
  let bestV = Infinity;
  for (const p of ps.allChess()) {
    if (gd.isGolden(p.id) || gd.tierOf(p.id) >= 6 || !slotFree(m, ps, p)) continue;
    if ((p.items || []).some((it) => isMutationCell(gd, it.id)) || (ctx.copies.get(gd.baseIdOf(p.id)) || 0) >= 2) continue;
    const member = !!ctx.focus && (chessRec(m, p.id, ps)?.bonds || []).includes(ctx.focus);
    const v = (member ? 1000 : 0) - 100 * gd.tierOf(p.id) + pieceValue(m, ps, p, ctx) * 0.01;
    if (v < bestV || (v === bestV && p.uid < best.uid)) { bestV = v; best = p; }
  }
  return best;
}

/** Whether the bot's own last battle was perfect (no counted leak). */
function lastPerfect(m, ps) {
  const r = m.lastResults && m.lastResults.get(ps.playerId);
  return !!r && r.perfect !== false && !(r.leaked || []).some((l) => l && l.counted !== false);
}

/**
 * The carrier of an item (null = keep it), by what the item does (itemEffect):
 *   信标 (destroys its carrier for a pick of two chess of the same tier): the highest-tier bench single, else the
 *     weakest normal deployed operator;
 *   拟态物质 (a third copy of a pair, else a member of a bond): a pair (highest tier), else a focus member — never one
 *     of 2 copies whose pool is out (the item gives nothing then);
 *   博士投影 (promotes to elite; the normal one at the next round start, the golden one at once): the strongest normal
 *     deployed operator;
 *   突变细胞 (the carrier becomes a random tier + 1 operator after the battle): cellTarget;
 *   随身身份牌 / 简易通讯机 / 寻呼模块 (act on the carrier's bonds): the operator whose bonds matter most (focus first;
 *     规程's first-bond items score the carrier's first bond);
 *   funds, 紧急调度券, 人事部文档 …: anyone, one with a free slot first (on a full carrier the item replaces one of its
 *     items, GitHub #263); a bond signature item (requiresBondId): a member of that bond;
 *   other equipment: the strongest deployed damage dealers with a free slot (SURVIVAL items blockers first).
 */
// [ASSUMED] Initial SP is valuable in proportion to how much sooner an
// actual combat skill or layer-producing cast can start this round.
function rationCarrier(m, ps, ctx, eligible, deployed, each, layersFor) {
  const gd = ps.gd || m.gd;
  const bonds = new Map(deployed.map(piece => [piece, pieceBonds(gd, piece, m.rules)]));
  let best = null;
  let value = 0;
  for (const piece of eligible) {
    const record = chessRec(m, piece.id, ps);
    if (!record) continue;
    const body = ps.fieldRecord?.(record) || record;
    const resolved = loadoutRecord(body, resolveRecordLoadout(body, ps.loadoutFor?.(record)));
    const skill = resolved?.skill;
    if (!(skill?.spCost > 0) || skill.skillType === 'PASSIVE') continue;
    const missing = Math.max(0, skill.spCost - (skill.initSp || 0));
    const shared = deployed.filter(other => other !== piece && bonds.get(other).some(id => bonds.get(piece).includes(id))).length;
    const gained = Math.min(missing, each * (1 + shared));
    const roles = visibleSkillRoles(skill);
    let combat = roles.heal || roles.buff ? 3 : 0;
    if (!isHealer(record) && (roles.damage || /攻击力|攻击速度|攻击范围|攻击距离/.test(skill.desc || ''))) {
      const [r, c] = parseKey(ps.find(piece.uid).key);
      const coverage = new Set(rangeTiles({ rangeGrid: activeSkillRangeGrid(resolved) ?? attackRangeGrid(resolved) },
        r, c, pieceDir(piece)));
      if (ctx.model?.routes.some(route => (!route.fly || hitsFly(record)) && route.tiles.some(tile => coverage.has(tile)))) {
        combat += Math.min(8, effDps(ctx.model, record) / 120);
      }
    }
    const immediate = ps._botRationEarlySkill && gained > 0 && gained >= missing ? 1.8 : 1;
    const score = immediate * gained / skill.spCost * (2 * layersFor(piece) + combat);
    if (score > value) { best = piece; value = score; }
  }
  return best;
}

function skillCycleEffect(item) {
  const buffs = item?.buffs || [];
  const recovery = buffs.find(buff => buff.bbStr?.key === 'act1autochess_equip_acarm050_global_buff');
  const watch = buffs.find(buff => buff.bbStr?.key === 'act3autochess_equip_acarm137_global_buff');
  const rate = numOr(recovery?.bb?.sp_recovery_per_sec);
  const scale = Number(watch?.bb?.sp_cost_scale) || 1;
  if (!(rate > 0 || scale < 1)) return null;
  return { rate, scale, minCost: numOr(watch?.bb?.sp_cost_min), slow: Math.max(0, -numOr(watch?.bb?.attack_speed)) };
}

function skillWindow(seconds, duration, cost, rate, initial) {
  const first = Math.max(0, cost - initial) / rate;
  if (first >= seconds) return { first: seconds, starts: 0, active: 0 };
  const interval = duration + cost / rate;
  const starts = Math.ceil((seconds - first) / interval);
  const active = (starts - 1) * duration + Math.min(duration, seconds - first - (starts - 1) * interval);
  return { first, starts, active };
}

/** [ASSUMED] Natural-SP gear pays off when a covered carry or stacker spends those extra casts. */
function skillCycleCarrier(m, ps, ctx, eligible, gear, layersFor) {
  const gd = ps.gd || m.gd;
  const model = !m.wave ? fieldModel(m, ps, true, null, false, true) : ctx.model;
  if (!model) return null;
  const seconds = m.wave ? Math.min(65, gd.combatTimeLimit(m.round) || 65) : Math.min(120, faFightSeconds(m));
  const allies = [...ps.board].filter(([, piece]) => piece.kind === 'chess');
  let best = null;
  let bestValue = 0;
  for (const piece of eligible) {
    const raw = chessRec(m, piece.id, ps);
    if (!raw) continue;
    const body = ps.fieldRecord?.(raw) || raw;
    const rec = loadoutRecord(body, resolveRecordLoadout(body, ps.loadoutFor(raw)));
    const s = rec.skill;
    if (s?.spType !== 'INCREASE_WITH_TIME' || !(s.spCost > 0) || s.skillType === 'PASSIVE') continue;
    const [r, c] = parseKey(ps.find(piece.uid).key);
    const coverage = new Set(rangeTiles({ rangeGrid: activeSkillRangeGrid(rec) ?? attackRangeGrid(rec) }, r, c, pieceDir(piece)));
    const leader = !!model.lead && [...model.lead.tiles].some(key => coverage.has(key));
    const damageTarget = leader || model.routes?.some(route => (!route.fly || hitsFly(rec))
      && route.tiles.some(key => coverage.has(key)));
    const allyTarget = allies.some(([key, other]) => other !== piece && coverage.has(key));
    const roles = visibleSkillRoles(s);
    const damage = damageTarget && !isHealer(rec)
      && (roles.damage || /攻击力|攻击速度|攻击范围|攻击距离/.test(s.desc || ''))
      ? Math.min(9, effDps(model, rec) / 110) : 0;
    const sword = leader && s.skillId === 'skchr_chen3_3' ? 75 * numOr(s.bb?.hp_ratio) : 0;
    const canLayer = damageTarget || allyTarget;
    const support = allyTarget && (roles.heal || roles.buff) ? 4 : 0;
    const duration = Math.max(0, s.duration || 0);
    const worn = (piece.items || []).map(item => skillCycleEffect(gd.item(item.id))).filter(Boolean);
    const baseRate = Math.max(0.01, Number(rec.stats?.spRecovery) || 1) + worn.reduce((sum, x) => sum + x.rate, 0);
    const scale = worn.reduce((mul, x) => mul * x.scale, 1);
    const floor = Math.max(1, ...worn.map(x => x.minCost));
    const before = skillWindow(seconds, duration, Math.max(floor, Math.floor(s.spCost * scale)), baseRate, s.initSp || 0);
    const after = skillWindow(seconds, duration, Math.max(floor, gear.minCost, Math.floor(s.spCost * scale * gear.scale)),
      baseRate + gear.rate, s.initSp || 0);
    const cycles = after.starts - before.starts;
    const earlier = (before.first - after.first) / Math.max(15, before.first);
    const active = duration > 0 ? (after.active - before.active) / duration : cycles;
    const extraLayers = !canLayer ? 0 : ps._botSkillCycleLayerCap
      ? layersFor(piece, after.starts) - layersFor(piece, before.starts) + 0.35 * earlier * layersFor(piece, 1)
      : layersFor(piece) * (cycles + 0.35 * earlier);
    const value = (damage + support) * (active + 0.35 * earlier)
      + extraLayers + sword * (cycles + 0.35 * earlier) - gear.slow * damage * after.active / seconds;
    if (value > bestValue) { bestValue = value; best = piece; }
  }
  return best;
}

export function itemTarget(m, ps, item, ctx = context(m, ps), usePlan = true) {
  const gd = ps?.gd || m.gd;
  const rec = gd.item(item.id);
  if (!rec) return null;
  const planned = usePlan ? advisorPlan(m, ps)?.items : null;
  if (planContains(m, planned?.keep, item.id)) return null;
  const equip = planned?.equip?.find(e => e.id === item.id);
  const forbidsDiy = itemForbidsDiy(rec);
  const diyCarrier = (p) => chessIsDiy(chessRec(m, p.id, ps));
  const preferred = equip && ps.allChess().find(p => gd.baseIdOf(equip.target) === gd.baseIdOf(p.id) && slotFree(m, ps, p, rec));
  // a plan that names a 自选 carrier for 信标 (or any item the text forbids) falls through to someone else
  if (preferred && !(forbidsDiy && diyCarrier(preferred))) return preferred;
  const raw = itemEffect(rec);
  const key = EFFECT_ALIAS[raw] || raw;
  const value = new Map();
  const val = (p) => { if (!value.has(p.uid)) value.set(p.uid, pieceValue(m, ps, p, ctx)); return value.get(p.uid); };
  const deployed = [...ps.board.values()].filter((p) => p.kind === 'chess' && !(forbidsDiy && diyCarrier(p)));
  const owned = forbidsDiy ? ps.allChess().filter((p) => !diyCarrier(p)) : ps.allChess();
  const normal = (p) => !gd.isGolden(p.id);
  const byVal = (list, dir = -1) => list.slice().sort((a, b) => dir * (val(a) - val(b)) || a.uid - b.uid);
  // [ASSUMED] a 规程 effect that reads bonds[0] scores that bond, not every bond the carrier has.
  const rel = (p) => {
    const bonds = chessRec(m, p.id, ps)?.bonds || [];
    if (FIRST_BOND_KEYS.has(raw)) {
      const b = bonds[0];
      return b === ctx.focus ? 5 : b === ctx.second ? 3 : b && ps.bonds[b]?.active ? 1 : 0;
    }
    let r = 0;
    for (const b of bonds) r += b === ctx.focus ? 3 : b === ctx.second ? 2 : ps.bonds[b] && ps.bonds[b].active ? 1 : 0;
    return r;
  };
  const byBond = () => owned.slice().sort((a, b) => rel(b) - rel(a) || val(b) - val(a) || a.uid - b.uid);
  switch (key) {
    case 'use_equip_recruit_new_char_and_give_char_to_player_most_bond': {
      // a bench single of the highest tier (a pick of two of its tier), else the weakest deployed normal operator
      const counts = copyCounts(m, ps);
      const bench = owned.filter((p) => normal(p) && ps.find(p.uid)?.area !== 'board' && (counts.get(gd.baseIdOf(p.id)) || 0) < 2)
        .sort((a, b) => (chessRec(m, b.id, ps)?.tier || 0) - (chessRec(m, a.id, ps)?.tier || 0) || val(a) - val(b) || a.uid - b.uid);
      return bench[0] || byVal(deployed.filter(normal), 1)[0] || null;
    }
    case 'use_equip_reward_char_chess': {
      // with 2 copies owned and none left in the pool the 盟约 item gives nothing (GitHub #207): such a pair is no carrier.
      // [ASSUMED] 规程 拟态物质 still grants that operator, so the empty pool does not disqualify the pair.
      const counts = copyCounts(m, ps);
      const sameTier = raw === 'use_equip_reward_same_tier';
      const live = (base) => {
        const pool = ps._botPlayerView || typeof ps.poolOf !== 'function' ? planningPool(m, ps) : ps.poolOf(base);
        return pool.left(base) > 0 || !pool.has(base);
      };
      const dead = (p) => !sameTier && (counts.get(gd.baseIdOf(p.id)) || 0) >= 2 && !live(gd.baseIdOf(p.id));
      const pair = owned.filter((p) => normal(p) && !dead(p) && (counts.get(gd.baseIdOf(p.id)) || 0) + 1 >= mergeNeed(m, gd.baseIdOf(p.id)))
        .sort((a, b) => (chessRec(m, b.id, ps)?.tier || 0) - (chessRec(m, a.id, ps)?.tier || 0) || a.uid - b.uid);
      return pair[0] || owned.filter((p) => !dead(p)).sort((a, b) => rel(b) - rel(a) || val(b) - val(a) || a.uid - b.uid)[0] || null;
    }
    // 博士投影: the normal one promotes at the next round start, the golden one (缪尔赛思's R1 item, item merges) at once;
    // both refuse an elite (builtinMeta: BAD_TARGET 'already elite')
    case 'equip_round_start_upgrade_char':
    case 'use_equip_upgrade_char':
      return byVal(deployed.filter(normal))[0] || byVal(owned.filter(normal))[0] || null;
    case 'char_chess_transformation_equip':
      return cellTarget(m, ps, ctx);
    case 'use_equip_reward_special_goods_char_chess': {
      // §37.69: the 杰西卡 seat's 寻呼模块 goes on the member most likely to bring a missing one (none owned: it waits)
      const h = pagerPlan(m, ps);
      if (h) return pagerCarrier(m, ps, h);
      if (ps._botFunctionalCommands && ctx.focus) {
        const carrier = pagerCarrier(m, ps, { bond: ctx.focus, owned: ctx.owned });
        if (carrier) return carrier;
      }
    }
    // falls through
    case 'use_equip_reward_char_chess_bond_layer':
    case 'use_equip_reward_char_chess_with_same_bond':
      // 卫戍推荐信 stays on the carrier: a full one would lose a worn item to it.
      if (raw === 'prep_end_act_bond') return byBond().find((p) => slotFree(m, ps, p, rec)) || null;
      return byBond()[0] || null;
    default:
      break;
  }
  const consume = typeof rec.kind === 'string' && rec.kind.startsWith('consume_on_equip');
  const list = byVal(deployed);
  const free = (p) => slotFree(m, ps, p, rec);
  // a consumable on a full carrier destroys one of its items (the replace rule, GitHub #263): a carrier with a free slot
  // first — the effect is the same on anyone
  if (consume) return list.find(free) || owned.find(free) || list[0] || owned[0] || null;
  if (rec.requiresBondId) {
    const member = list.find((p) => free(p) && (chessRec(m, p.id, ps)?.bonds || []).includes(rec.requiresBondId));
    if (member) return member;
  }
  // §37.37 [ASSUMED] skill points first on a piece whose skill start adds layers to an active bond (菲莱, 百炼嘉维尔, 莎草 …):
  // the per-cast layers, doubled on the focus, halved when one cast already reaches the per-battle cap
  const cycleGear = ps._botSkillCycleEquipment ? skillCycleEffect(rec) : null;
  if (rec.category === 'SP' || cycleGear) {
    const castValue = (p, casts = null) => {
      let v = 0;
      for (const gid of chessRec(m, p.id, ps)?.garrisonIds || []) {
        const g = gd.garrison(gid);
        if (g?.eventType !== 'IN_BATTLE' || g.bbStr?.key !== 'act1autochess_gar_event_useskill') continue;
        const add = Number(g.bb?.bond_add_count) || Number(g.bb?.bond_add_count_multi) || 1;
        const cap = Number(g.bb?.max_add_count_per_battle) || Infinity;
        const type = g.bbStr.bond_type;
        const bonds = type === 'bond_by_id' ? bondList(g.bbStr.bond_id)
          : casts != null && type === 'bond_self' ? pieceBonds(gd, p, m.rules) : [ctx.focus];
        const amount = casts == null ? add * (cap <= add ? 0.5 : 1) : Math.min(cap, add * casts);
        for (const b of bonds) if (b && ps.bonds[b]?.active) v += amount * (b === ctx.focus ? 2 : 1);
      }
      return v;
    };
    const eligible = list.filter(free);
    if (cycleGear) {
      const carrier = skillCycleCarrier(m, ps, ctx, eligible, cycleGear, castValue);
      if (carrier) return carrier;
    }
    const portions = ps._botEquipmentByRole
      ? rec.buffs?.find(buff => buff.bbStr?.key === 'act1autochess_equip_acarm051_global_buff')?.bb?.sp_each_person : 0;
    if (portions > 0) {
      const carrier = rationCarrier(m, ps, ctx, eligible, deployed, portions, castValue);
      if (carrier) return carrier;
    }
    const caster = eligible.map((p) => [p, castValue(p)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || a[0].uid - b[0].uid)[0];
    if (caster) return caster[0];
  }
  // damage dealers carry equipment first (healers / non-attackers last); survival items on blockers first
  const dealer = (p) => { const c = chessRec(m, p.id, ps); return c && !isHealer(c) && c.attackKind !== 'none'; };
  if (ps._botDistanceEquipment && ctx.model?.routes.length
    && !(ctx.focus === 'victoriaShip' && ps.bonds.victoriaShip?.active) && !lendsEquipment(m, ps, ctx.focus)) {
    const buff = rec.buffs?.find(b => b.bbStr?.key === DISTANCE_DAMAGE);
    if (buff && numOr(buff.bb?.radius) > 0 && numOr(buff.bb?.damage_scale) > 1) {
      const deploy = ps.deployMap();
      const routes = ctx.model.routes.map(route => {
        const contact = route.fly ? -1 : route.tiles.findIndex(key => {
          const piece = ps.board.get(key);
          return deploy.get(key) === 'melee' && piece
            && frontlineBlockCount(piece, piece.kind === 'token' ? gd.token(piece.id) : gd.chess(piece.id)) > 0;
        });
        const tiles = contact < 0 ? route.tiles : route.tiles.slice(0, contact + 1);
        return { ...route, tiles, contact: contact < 0 ? null : route.tiles[contact] };
      });
      let best = null;
      let value = 0;
      for (const piece of list.filter(p => free(p) && dealer(p))) {
        const [row, col] = parseKey(ps.find(piece.uid).key);
        const record = rangeRec(ps, chessRec(m, piece.id, ps));
        const cover = new Set(rangeTiles(record, row, col, pieceDir(piece)));
        const skill = bossAttackSkill(ps, chessRec(m, piece.id, ps));
        const skillCover = skill ? new Set(rangeTiles(skill, row, col, pieceDir(piece))) : null;
        let exposure = 0;
        for (const route of routes) {
          if (route.fly && !hitsFly(record)) continue;
          for (const key of route.tiles) {
            const reach = Number(cover.has(key)) * (1 - (skill?.uptime || 0))
              + (skillCover?.has(key) ? skill.uptime : 0);
            if (!reach) continue;
            const [r, c] = parseKey(key);
            if (Math.hypot(row - r, col - c) >= buff.bb.radius) exposure += reach * route.n * (key === route.contact ? 2 : 1);
          }
        }
        const worn = (piece.items || []).flatMap(it => gd.item(it.id)?.buffs || []);
        const multiplier = worn.filter(b => b.bbStr?.key === DISTANCE_DAMAGE && b.bb?.radius === buff.bb.radius)
          .reduce((scale, b) => scale * Math.max(1, numOr(b.bb?.damage_scale)), 1);
        const score = exposure * multiplier * effDps(ctx.model, record);
        if (score > value) { best = piece; value = score; }
      }
      if (best) return best;
      if (ps._botRequireDistanceExposure) return null;
    }
  }
  const victoria = ps.bonds.victoriaShip;
  const victoriaFocus = ctx.focus === 'victoriaShip' && victoria?.active;
  const victoriaParams = ps._botVictoriaFirstGear && victoriaFocus && rec.kind?.startsWith('passive')
    && gd.tierOf(rec.id) <= 3 && !gd.isGolden(rec.id) && !rec.canGiveBond && !rec.requiresBondId
    && !rec.buffs?.some(buff => buff.bbStr?.key === DISTANCE_DAMAGE)
    ? gd.bond('victoriaShip')?.bb : null;
  const directGearGain = victoriaParams && ps._botVictoriaGearCoverage ? new Map() : null;
  const keepRangedCarrier = victoriaParams && ps._botVictoriaKeepRangedGear;
  let victoriaGearTarget = null;
  if ((ps._botWaveEquipment || victoriaParams) && ctx.model?.routes.length && rec.category !== 'SURVIVAL'
    && rec.category !== 'SP' && (!victoriaFocus || victoriaParams) && !lendsEquipment(m, ps, ctx.focus)) {
    const mod = faItemMods(rec);
    if (mod) {
      let best = null;
      let gain = 0;
      let uncovered = null;
      let uncoveredGain = 0;
      const equipLayers = ps._botWaveEquipLayers && rec.kind?.startsWith('passive')
        && gd.tierOf(rec.id) <= 3 && !gd.isGolden(rec.id) && !rec.canGiveBond && !rec.requiresBondId
        && !rec.buffs?.some(buff => buff.bbStr?.key === DISTANCE_DAMAGE)
        && deployed.some(piece => (chessRec(m, piece.id, ps)?.garrisonIds || []).some(id => {
          const trait = gd.garrison(id);
          return trait?.eventType === 'SERVER_PREP_FIN' && trait.effectKey === 'SERVER_ADD_BOND_BOARD_EQUIP_CHAR'
            && numOr(trait.bb?.count) > 0 && bondList(trait.bbStr?.bond).some(bond => ps.bonds[bond]?.active);
        }));
      const deploy = ps._botContactEquipment ? ps.deployMap() : null;
      const contacts = deploy ? new Map(ctx.model.routes.filter(route => !route.fly).map(route => [
        route, route.tiles.find(key => {
          if (deploy.get(key) !== 'melee') return false;
          const piece = ps.board.get(key);
          const body = piece?.kind === 'token' ? gd.token(piece.id) : piece ? chessRec(m, piece.id, ps) : null;
          return piece && frontlineBlockCount(piece, body) > 0;
        }),
      ])) : null;
      for (const piece of list.filter(p => free(p) && dealer(p))) {
        const raw = chessRec(m, piece.id, ps);
        const record = rangeRec(ps, raw);
        const cell = ps.find(piece.uid);
        const origin = parseKey(cell.key);
        const direction = pieceDir(piece);
        const cover = new Set(rangeTiles(record, ...origin, direction));
        const skill = ps._botSkillZoneEquipment ? bossAttackSkill(ps, raw) : null;
        const skillCover = skill ? new Set(rangeTiles(skill, ...origin, direction)) : null;
        const exposure = ctx.model.routes.reduce((sum, route) => {
          if (route.fly && !hitsFly(record)) return sum;
          const contact = contacts?.get(route);
          // [ASSUMED] Prefer an operator already covering the blocking tile
          // while retaining some value for intercepting before it or catching leaks.
          const reach = area => Math.min(3, route.tiles.filter(tile => area.has(tile)).length)
            + (area.has(contact) ? 1.5 : 0);
          const normal = reach(cover);
          const blended = skill ? normal * (1 - skill.uptime) + reach(skillCover) * skill.uptime : normal;
          return sum + route.n * blended;
        }, 0);
        if (!exposure) continue;
        const worn = (piece.items || []).map(item => faItemMods(gd.item(item.id)));
        const before = faModDps(record, ctx.model, faSumMods(worn), 30);
        const after = faModDps(record, ctx.model, faSumMods([...worn, mod]), 30);
        const member = victoriaParams && raw.bonds?.includes('victoriaShip');
        // The first item activates the published damage multiplier on top of the item's own stats.
        const multiplier = member ? numOr(victoriaParams.base_damage_scale, 1)
          + numOr(victoriaParams.damage_scale_per_stack) * victoria.layers : 1;
        const increase = after * multiplier - before * (piece.items?.length ? multiplier : 1);
        const value = increase * exposure;
        directGearGain?.set(piece.uid, (after - before) * exposure);
        if (value > gain) { best = piece; gain = value; }
        if (equipLayers && !piece.items?.length && value > uncoveredGain) {
          uncovered = piece;
          uncoveredGain = value;
        }
      }
      // [ASSUMED] Count another equipped operator only when its damage
      // contribution is close to the best carrier on the visible routes.
      if (best?.items?.length && uncovered && uncoveredGain >= 0.9 * gain) return uncovered;
      if (directGearGain || keepRangedCarrier) victoriaGearTarget = best;
      else if (best) return best;
    }
  }
  const blocker = (p) => isBlocker(chessRec(m, p.id, ps));
  let order = rec.category === 'SURVIVAL'
    ? [...list.filter(blocker), ...list.filter((p) => !blocker(p) && dealer(p)), ...list.filter((p) => !blocker(p) && !dealer(p))]
    : [...list.filter(dealer), ...list.filter((p) => !dealer(p))];
  // §37.44: a strategy that lends the focus members' equipment (娜仁图亚) — they carry first
  if (lendsEquipment(m, ps, ctx.focus)) {
    const mem = (p) => (chessRec(m, p.id, ps)?.bonds || []).includes(ctx.focus);
    order = [...order.filter(mem), ...order.filter((p) => !mem(p))];
  }
  // §37.37 [ASSUMED] 维多利亚 raises the damage of its members that carry equipment ("携带装备的【维多利亚】干员造成的伤害提升"):
  // with it the active focus, they come first for everything but survival items
  if (ctx.focus === 'victoriaShip' && ps.bonds.victoriaShip?.active && rec.category !== 'SURVIVAL') {
    const vic = (p) => (chessRec(m, p.id, ps)?.bonds || []).includes('victoriaShip');
    order = [...order.filter(vic), ...order.filter((p) => !vic(p))];
  }
  const target = order.find(free) || null;
  // [ASSUMED] Keep the established carrier when the proposed carrier's direct
  // value on the disclosed routes needs the first-item multiplier to catch up.
  if (victoriaGearTarget) {
    const hasDirectGain = !directGearGain || (directGearGain.get(victoriaGearTarget.uid) || 0)
      >= (directGearGain.get(target?.uid) || 0);
    // [ASSUMED] Retain the equipped ranged carry when the untested alternative
    // would put the damage gear on a melee operator solely to start its bonus.
    const removesRangedGear = keepRangedCarrier && target?.items?.length && !victoriaGearTarget.items?.length
      && basePositionClass(chessRec(m, target.id, ps)) === 'ranged'
      && basePositionClass(chessRec(m, victoriaGearTarget.id, ps)) !== 'ranged';
    if (hasDirectGain && !removesRangedGear) return victoriaGearTarget;
  }
  if (ps._botEquipLayerSpread && target?.items?.length && rec.kind?.startsWith('passive')
    && gd.tierOf(rec.id) <= 3 && !gd.isGolden(rec.id) && !rec.canGiveBond && !rec.requiresBondId
    && !rec.buffs?.some(b => b.bbStr?.key === DISTANCE_DAMAGE)
    && !lendsEquipment(m, ps, ctx.focus)) {
    const extraCarrierLayers = deployed.some(piece => (chessRec(m, piece.id, ps)?.garrisonIds || []).some(id => {
      const trait = gd.garrison(id);
      return trait?.eventType === 'SERVER_PREP_FIN' && trait.effectKey === 'SERVER_ADD_BOND_BOARD_EQUIP_CHAR'
        && numOr(trait.bb?.count) > 0 && bondList(trait.bbStr?.bond).some(bond => ps.bonds[bond]?.active);
    }));
    if (extraCarrierLayers) {
      // [ASSUMED] A similar carrier can gain combat power and count as
      // one more equipped operator for the actual active end-of-prep trait.
      const sameRole = rec.category === 'SURVIVAL'
        ? piece => blocker(piece) === blocker(target) : piece => dealer(piece) === dealer(target);
      const victoria = ctx.focus === 'victoriaShip' && ps.bonds.victoriaShip?.active && rec.category !== 'SURVIVAL';
      const isVictoria = piece => chessRec(m, piece.id, ps)?.bonds?.includes('victoriaShip');
      const empty = order.find(piece => !piece.items?.length && free(piece) && sameRole(piece)
        && (!victoria || !isVictoria(target) || isVictoria(piece)) && val(piece) >= val(target) - 8);
      if (empty) return empty;
    }
  }
  return target;
}

/** 教鞭 / “神秘顾客”: an Art that adds a bounty to the own next battle (trap_create_self_choice). */
const isBountyArt = (gd, itemId) => { const rec = gd.item(itemId); return !!rec && Array.isArray(rec.buffs) && rec.buffs.some((b) => b && b.key === 'trap_create_self_choice'); };

/**
 * Use an Art: 画卷 copies the operator on its tile (its range is the tile + the one in front) — the most valuable
 * deployed operator, with a free hand slot for the copy; 教鞭 offers a scored personal bounty choice, “神秘顾客” adds a
 * random bounty — only after a perfect battle with LP to spare, else the Art stays in the hand for a later round
 * (destroying 教鞭 gives nothing; a full hand at the prep end: freeHandSlot).
 */
function useArt(m, ps, item, ctx) {
  const rec = m.gd.item(item.id);
  const keys = (rec && Array.isArray(rec.buffs) ? rec.buffs : []).map((b) => b && b.key);
  if (keys.includes('trap_copy_front_char')) {
    if (freeSlot(ps.hand) < 0) return;
    const best = [...ps.board.entries()].filter(([, p]) => p.kind === 'chess').sort((a, b) => pieceValue(m, ps, b[1], ctx) - pieceValue(m, ps, a[1], ctx) || a[1].uid - b[1].uid)[0];
    if (!best) return;
    const [r, c] = parseKey(best[0]);
    tryDo(() => ps.useArt(item.uid, r, c));
    return;
  }
  if (keys.includes('trap_create_self_choice')) {
    if (!lastPerfect(m, ps) || (!ps._botCombatFirst && ps.lp < 10)) return; // kept
    const [key] = [...ps.board.keys()];
    if (key) {
      const [r, c] = parseKey(key);
      if (tryDo(() => ps.useArt(item.uid, r, c))) m.autoPickPersonalChoice(ps, 'bot');
    }
    return;
  }
  const [key] = [...ps.board.keys()];
  if (key) { const [r, c] = parseKey(key); tryDo(() => ps.useArt(item.uid, r, c)); }
}

// [ASSUMED] Compare competing carriers on the same disclosed wave and layout
// so that neither immediate damage nor a triggered bond is counted twice.
export function* previewWaveGear(m, ps) {
  const gd = ps.gd || m.gd;
  const ctx = context(m, ps);
  const victoria = ctx.focus === 'victoriaShip' && ps.bonds.victoriaShip?.active;
  const contactGear = ps._botPreviewContactGear && ps.itemCards().find(piece => {
    if (piece?.kind !== 'item' || !canUseItem(m, ps, piece)) return false;
    const gear = gd.item(piece.id);
    return gear?.kind?.startsWith('passive') && gear.buffs?.some(({ bb }) =>
      bb?.undeadable_duration > 0 || bb?.max_respawn_cnt > 0 || bb?.max_hp > 0 || bb?.init_max_hp > 0);
  });
  const scope = ps._botPreviewReachableScope && ps.itemCards().find(piece => piece?.kind === 'item' && canUseItem(m, ps, piece)
    && gd.item(piece.id)?.buffs?.some(buff => buff.bbStr?.key === DISTANCE_DAMAGE)
    && !(ps._botCorrectHeldScopeMerge ? heldItemWillMerge(ps, piece, gd.item(piece.id)) : ps.completesItemMerge(piece.id)));
  if (!contactGear && !scope && !victoria && !ps._botPreviewWaveGear) return;
  const item = contactGear || scope || ps.itemCards().find(piece => piece?.kind === 'item' && canUseItem(m, ps, piece));
  const rec = item && gd.item(item.id);
  const tierLimit = ps._botPreviewMidgameGear ? 4 : 3;
  const ration = ps._botForecastRations && rec?.category === 'SP'
    && rec.buffs?.some(buff => buff.bbStr?.key === 'act1autochess_equip_acarm051_global_buff');
  const reachScope = item && item === scope;
  if (!rec || !rec.kind?.startsWith('passive') || (!contactGear && !reachScope && (gd.tierOf(rec.id) > tierLimit || gd.isGolden(rec.id)))
    || rec.canGiveBond || rec.requiresBondId || (!contactGear && !reachScope && !ration && !faItemMods(rec))) return;
  const reference = itemTarget(m, ps, item, ctx);
  if (!reference || !slotFree(m, ps, reference, rec)) return;
  const gearWeights = ration ? { _botRationEarlySkill: true } : victoria ? { _botVictoriaFirstGear: true }
    : ps._botForecastRoleGear ? { _botWaveEquipment: false, _botEquipLayerSpread: true }
      : { _botWaveEquipment: true, _botContactEquipment: true, _botSkillZoneEquipment: true };
  const alternative = Object.assign(Object.create(ps), gearWeights);
  const strictScope = reachScope && ps._botPreviewReachableScope === 'exposure';
  const contender = reachScope ? reachableScopeCarrier(m, ps, ctx, item, rec, reference, strictScope)
    : contactGear ? contactGearCarrier(m, ps, ctx, rec) : itemTarget(m, alternative, item, ctx);
  if (!contender || reference.uid === contender.uid
    || [reference, contender].some(piece => (piece.items || []).some(worn => gd.item(worn.id)?.baseId === rec.baseId))) return;
  const preview = carrier => new Map([...ps.board].map(([key, piece]) => [key,
    piece.uid === carrier.uid ? { ...piece, items: [...(piece.items || []), item] } : piece]));
  const beforeDetail = ration ? {} : null;
  const afterDetail = ration ? {} : null;
  const seat = (contactGear || reachScope) ? Object.assign(Object.create(ps), {
    _botRecruitPrepProjection: true, _botRecruitExactWave: true,
  }) : ps;
  if (strictScope) {
    // [ASSUMED] A real target at activation distance is a useful signal.
    // Confirm the locked assignment twice, including forecast layers.
    const review = { round: m.round, item: item.uid, from: reference.uid, to: contender.uid,
      victoria, scope: true };
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    budget.scopeExposureReview = { from: reference.id, to: contender.id, accepted: false };
    ps._botBudget = budget;
    for (const publicSeedSalt of [null, 'scope-exposure']) {
      const initial = { publicSeedSalt };
      const changed = { publicSeedSalt };
      const before = yield* publicBoardLeaks(m, seat, preview(reference), null, true, initial);
      const after = yield* publicBoardLeaks(m, seat, preview(contender), null, true, changed);
      const faster = before === 0 && after === 0 && changed.clearSeconds <= initial.clearSeconds - 3;
      if (!Number.isFinite(before) || !Number.isFinite(after) || !(changed.layers >= initial.layers)
        || (!faster && before - after < 2)) return;
      if (publicSeedSalt == null) Object.assign(review, { before, after });
    }
    budget.scopeExposureReview.accepted = true;
    ps._botWaveGearTrial = review;
    return;
  }
  const before = yield* publicBoardLeaks(m, seat, preview(reference), null, true, beforeDetail);
  if (!Number.isFinite(before) || (before < (reachScope ? 1 : 2) && (!ration || before !== 0))) return;
  const after = yield* publicBoardLeaks(m, seat, preview(contender), null, true, afterDetail);
  const layerLead = ration && before === 0 && after === 0 && afterDetail.layers >= beforeDetail.layers + 3
    && afterDetail.clearSeconds <= beforeDetail.clearSeconds + 2;
  if (reachScope ? after !== 0 : before - after < 2 && !layerLead) return;
  ps._botWaveGearTrial = { round: m.round, item: item.uid, from: reference.uid, to: contender.uid, before, after,
    victoria, ...(contactGear && { contact: true }), ...(reachScope && { scope: true }) };
}

// [ASSUMED] Compare the ordinary assignment for an unequipped offensive
// item with a carrier who can hit the stationary leader from a legal tile.
export function* previewHiddenGearCarrier(m, ps) {
  const gd = ps.gd || m.gd;
  const probe = Object.assign(Object.create(ps), {
    _botSharedLeaderRoute: true, _botPathFixedLeader: null,
  });
  const model = fieldModel(m, probe, true, null, false, true);
  if (!model.lead) return;
  const ctx = context(m, ps);
  const window = visibleBossTeamWindow(m);
  const ticks = window?.ticks ?? faRehearsalTicks(m);
  const armor = model.leaderArmor ? { armor: [{ ...model.leaderArmor, w: 1 }] } : model;
  const readyMate = visibleBossMateInput(m, ps, { onlyReady: true });
  const pieces = [...ps.board].filter(([, piece]) => piece.kind === 'chess');
  let previewLead = null;
  for (const item of ps.itemCards()) {
    const rec = gd.item(item.id);
    if (ps._botFinalHuntCarrier && !bossGearMod(ps, rec)) continue;
    const mod = faItemMods(rec);
    if (!mod || rec.canGiveBond || rec.requiresBondId || heldItemWillMerge(ps, item, rec)
      || planEquips(m, ps, item.id) || !canUseItem(m, ps, item)) continue;
    const target = ps._botFinalHuntCarrier ? faItemTarget(m, ps, rec, ctx) : itemTarget(m, ps, item, ctx);
    if (!target || !pieces.some(([, piece]) => piece === target) || !slotFree(m, ps, target, rec)) continue;
    if (ps._botMeasureHiddenGearOpener && previewLead == null) {
      const input = visibleBossBattleOptions(m, ps, ps.board, ticks / 30, readyMate);
      if (!input) return;
      input.seed = deriveSeed(input.seed, 'boss-gear-ranking');
      if (window) for (const player of input.players) player.lpForBoss = window.lp;
      const battle = m.newBattle(input, { preview: true });
      previewLead = recordLeaderDamage(battle, ps.playerId);
      const run = new RehearsalRun([() => {
        return window && battle ? limitVisibleBossPreview(battle, input.sharedBoss, window.lp,
          time => gd.bossOvertimeDue(time, window.afterReal)) : battle;
      }], ps.playerId, ticks + 1, { prune: false });
      while (!run.run(() => run.spent >= 128)) yield;
      if (!previewLead.size) return;
    }
    const estimate = ([key, piece]) => {
      const raw = chessRec(m, piece.id, ps);
      if (!raw || isHealer(raw) || raw.attackKind === 'none' || !slotFree(m, ps, piece, rec)
        || (piece.items || []).some(worn => gd.item(worn.id)?.baseId === rec.baseId)) return 0;
      const normal = rangeRec(ps, raw);
      const skill = bossAttackSkill(ps, raw, true);
      const [row, col] = parseKey(key);
      const dir = pieceDir(piece);
      const coverage = leaderRangeFraction(new Set(rangeTiles(normal, row, col, dir)),
        skill ? new Set(rangeTiles(skill, row, col, dir)) : null, skill?.uptime || 0, model.lead.tiles);
      if (!previewLead && !(coverage > 0)) return 0;
      const current = (piece.items || []).map(worn => faItemMods(gd.item(worn.id)));
      const after = faModDps(normal, armor, faSumMods([...current, mod]), ticks / 30);
      const before = faModDps(normal, armor, faSumMods(current), ticks / 30);
      return previewLead ? (previewLead.get(piece.uid) || 0) * (after - before) / Math.max(1, before)
        : coverage * (after - before);
    };
    const original = estimate(pieces.find(([, piece]) => piece === target));
    const candidateCount = ps._botReviewAdditionalHiddenGearCarriers ? 3 : 1;
    const minimumCarrierGain = ps._botFinalCarrierReview ? 0.05 : 0.3;
    const shortlist = pieces.filter(([, piece]) => target !== piece).map(row => ({ piece: row[1], score: estimate(row) }))
      .filter(candidate => candidate.score > (1 + minimumCarrierGain) * original)
      .sort((a, b) => b.score - a.score || a.piece.uid - b.piece.uid).slice(0, candidateCount);
    if (!shortlist.length) continue;
    const equipped = carrier => new Map([...ps.board].map(([key, piece]) => [key, piece === carrier
      ? { ...piece, items: [...(piece.items || []), item] } : piece]));
    const reference = equipped(target);
    const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
    ps._botBudget = budget;
    for (const [rank, { piece }] of shortlist.entries()) {
      const boards = [reference, equipped(piece)];
      const accepted = yield* confirmBossFormation(m, ps, [null, null], null, faRehearsalTicks(m), readyMate,
        { publicWindow: window, boards, ...(ps._botFinalCarrierReview && { keepSharedLife: true, minimumDamageGain: 0.005 }) });
      const review = { item: item.id, from: target.id, to: piece.id, accepted };
      if (rank === 0) budget.hiddenGearCarrier = review;
      else (budget.hiddenGearCarrierAlternatives ??= []).push(review);
      if (accepted) {
        ps._botWaveGearTrial = { round: m.round, item: item.uid, from: target.uid, to: piece.uid, hidden: true };
        return;
      }
    }
    return;
  }
}

function contactGearCarrier(m, ps, ctx, item) {
  const records = new Map([...ps.board].map(([key, piece]) => [key,
    piece.kind === 'token' ? ps.gd.token(piece.id) : chessRec(m, piece.id, ps)]));
  const loads = blockingRouteLoads(ctx.model, ps.deployMap(), key => {
    const piece = ps.board.get(key);
    return piece && frontlineBlockCount(piece, records.get(key)) > 0;
  });
  const contacts = [...loads].sort((a, b) => b[1] - a[1]);
  for (const [key] of contacts) {
    const piece = ps.board.get(key);
    if (piece.kind === 'chess' && frontlinePriority(piece, records.get(key)) > 0 && slotFree(m, ps, piece, item)) return piece;
  }
  return null;
}

// [ASSUMED] Redirect a new scope only when the original carrier has
// no disclosed attack tile that reaches its activation distance.
function reachableScopeCarrier(m, ps, ctx, item, record, target, requireExposure = false) {
  const buff = record.buffs?.find(row => row.bbStr?.key === DISTANCE_DAMAGE);
  const radius = numOr(buff?.bb?.radius);
  if (!(radius > 0) || !(numOr(buff?.bb?.damage_scale) > 1) || planEquips(m, ps, item.id)) return null;
  if ((ctx.focus === 'victoriaShip' && ps.bonds.victoriaShip?.active) || lendsEquipment(m, ps, ctx.focus)) return null;
  if (scopeCanReach(m, ps, target, radius, requireExposure) || (requireExposure && !ctx.model?.routes.length)) return null;
  const seat = Object.assign(Object.create(ps), {
    _botDistanceEquipment: true, _botRequireDistanceExposure: requireExposure,
  });
  const candidate = itemTarget(m, seat, item, ctx);
  return candidate?.uid !== target.uid ? candidate : null;
}

function scopeCanReach(m, ps, target, radius, includeUnknown = false) {
  const chess = chessRec(m, target.id, ps);
  const skill = bossAttackSkill(ps, chess, true);
  const basic = rangeRec(ps, chess);
  // A moving enemy can stand at the edge of a covered tile.
  const extendsFar = grid => grid?.some(([r, c]) => Math.hypot(r, c) + Math.SQRT1_2 >= radius);
  if (extendsFar(basic?.rangeGrid) || extendsFar(skill?.rangeGrid)) return true;
  if (!includeUnknown) return false;
  const body = ps.fieldRecord?.(chess) || chess;
  if (!body?.stats || body.tokens?.length) return true;
  const resolved = loadoutRecord(body, resolveRecordLoadout(body, ps.loadoutFor?.(chess)));
  return !!extendsFar(activeSkillRangeGrid(resolved));
}

// The shop's merge check assumes one more copy is incoming. A scope
// already owned occupies one of the copies required for promotion.
function heldItemWillMerge(ps, item, record) {
  if (!record?.mergeable || record.isGolden || record.itemType !== 'EQUIP') return false;
  const count = Number.isInteger(record.upgradeNum) ? record.upgradeNum : ps.gd.itemMergeCount;
  if (!(count > 1 && count < 100)) return false;
  const copies = ps.itemCards().filter(piece => piece.id === item.id).length
    + ps.allChess().reduce((total, holder) => total + (holder.items || []).filter(worn => worn.id === item.id).length, 0);
  return copies >= count;
}

// [ASSUMED] Keep a pure distance item in a free hand when the currently
// selected carrier cannot activate it and no visible route has a better carrier.
function holdUnusableScope(m, ps, ctx, item, rec, target) {
  const buff = rec.buffs?.length === 1 && rec.buffs[0];
  if (buff?.bbStr?.key !== DISTANCE_DAMAGE || !(buff.bb?.radius > 0) || !(buff.bb.damage_scale > 1)
    || rec.canGiveBond || rec.requiresBondId || planEquips(m, ps, item.id)
    || (ps._botCorrectHeldScopeMerge ? heldItemWillMerge(ps, item, rec) : ps.completesItemMerge(item.id))
    || ps.handSlot('item') < 0 || ps.find(item.uid)?.area !== 'hand' || !ctx.model?.routes.length
    || (ctx.focus === 'victoriaShip' && ps.bonds.victoriaShip?.active) || lendsEquipment(m, ps, ctx.focus)) return false;
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  if ((budget.heldScope && budget.heldScope.uid !== item.uid) || scopeCanReach(m, ps, target, buff.bb.radius, true)
    || reachableScopeCarrier(m, ps, ctx, item, rec, target, true)) return false;
  budget.heldScope = { uid: item.uid, id: item.id, carrier: target.id };
  ps._botBudget = budget;
  return true;
}

// [ASSUMED] A same-tier reserve can keep the sender's replacement offer
// while giving a teammate a publicly visible alliance breakpoint.
function teammateBeaconCarrier(m, ps, ctx, target, rec) {
  const gd = ps.gd || m.gd;
  if (ps.find(target.uid)?.area !== 'hand' || target.items?.length || !m._prepBoardUnits) return null;
  const mates = m.alivePlayers().filter(mate => mate.playerId !== ps.playerId).map(mate => ({
    playerId: mate.playerId,
    bonds: mate.bondsView(),
    bases: new Set(m._prepBoardUnits(mate).filter(unit => unit.kind === 'op').map(unit => gd.baseIdOf(unit.defId))),
  }));
  if (!mates.length) return null;
  const reaches = piece => {
    const base = gd.baseIdOf(piece.id);
    const bonds = pieceBonds(gd, piece, m.rules);
    const ranked = mates.map(mate => ({
      mate, count: bonds.reduce((sum, id) => sum + (mate.bonds[id]?.count ?? 0), 0),
    })).sort((a, b) => b.count - a.count);
    const [first, second] = ranked;
    if (first.count <= 0 || first.count === second?.count || first.mate.bases.has(base)) return null;
    const value = bonds.reduce((sum, id) => {
      const meta = gd.bond(id);
      const count = first.mate.bonds[id]?.count ?? 0;
      return sum + (meta?.thresholds?.includes(count + 1) && count > 0 ? (meta.isCore ? 3 : 1) : 0);
    }, 0);
    return { piece, playerId: first.mate.playerId, value };
  };
  const current = reaches(target)?.value || 0;
  return ps.hand.filter(piece => piece?.kind === 'chess' && piece !== target && !piece.items?.length
    && !gd.isGolden(piece.id) && !chessIsDiy(gd.chess(piece.id)) && gd.tierOf(piece.id) === gd.tierOf(target.id)
    && !planProtected(m, ps, piece) && !ctx.keep.has(gd.baseIdOf(piece.id))
    && (ctx.copies.get(gd.baseIdOf(piece.id)) || 0) <= 1 && slotFree(m, ps, piece, rec))
    .map(reaches).filter(fit => fit && fit.value > current).sort((a, b) => b.value - a.value
      || pieceValue(m, ps, a.piece, ctx) - pieceValue(m, ps, b.piece, ctx) || a.piece.uid - b.piece.uid)[0] ?? null;
}

function beaconBreaksCore(m, ps, target) {
  const gd = ps.gd || m.gd;
  const cores = pieceBonds(gd, target, m.rules).filter(id => gd.bond(id)?.isCore && ps.bonds[id]?.active);
  if (!cores.length) return false;
  const view = previewPlayer(ps);
  const held = view.find(target.uid);
  if (!held) return false;
  if (held.area === 'board') view.board.delete(tileKey(held.row, held.col));
  else view[held.area][held.idx] = null;
  const remaining = computeBonds(gd, view);
  return cores.some(id => (remaining[id]?.tier ?? 0) < ps.bonds[id].tier);
}

function noteBeaconUse(m, ps, use) {
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  (budget.beaconUses ??= []).push(use);
  ps._botBudget = budget;
}

export function equipItems(m, ps) {
  const gd = ps?.gd || m.gd;
  // §37.42: one that arrived another way (a transformation, a copy, a purchase) is sold here
  sellMorphBringers(m, ps);
  const tried = new Set();
  // §37.41: a 变形同构体 goes where its granted bond gains most (morphPlan, with the bond item the plan names); without such a
  // carrier it waits for a focus whose top tier needs it (topAboveCap), else the usual target below takes it
  for (const morph of ps.itemCards().filter((p) => isMorph(gd, p))) {
    const mctx = context(m, ps);
    // §37.43 [ASSUMED]: with such a focus 缪尔赛思 takes its bond item and the 变形同构体 wherever she stands (one slot, two
    // members of the focus) — morphPlan only looks at the current lineup, which she is rarely in before her conversion
    if (mctx.focus && topAboveCap(m, ps, mctx.focus)) {
      const her = ps.allChess().find((p) => (chessRec(m, p.id, ps)?.bonds || []).some((b) => gd.bond(b)?.activeType === 'MANI')
        && !(p.items || []).some((it) => gd.item(it.id)?.canGiveBond));
      const X = ps.itemCards().find((p) => isBondItem(gd, p) && gd.item(p.id).giveBondId === mctx.focus);
      if (her && X && slotFree(m, ps, her, gd.item(X.id)) && tryDo(() => ps.equip(X.uid, her.uid))) {
        tried.add(morph.uid);
        tryDo(() => ps.equip(morph.uid, her.uid));
        continue;
      }
    }
    const plan = morphPlan(m, ps, morph, mctx);
    if (!plan && !(m.round < gd.bossRound && topAboveCap(m, ps, mctx.focus))) continue;
    tried.add(morph.uid);
    if (!plan || (plan.X && !tryDo(() => ps.equip(plan.X.uid, plan.P.uid)))) continue;
    tryDo(() => ps.equip(morph.uid, plan.P.uid));
  }
  let heldNine = false;
  for (let guard = 0; guard < 12; guard++) {
    const item = ps.itemCards().find((p) => p && p.kind === 'item' && canUseItem(m, ps, p) && !tried.has(p.uid));
    if (!item) break;
    tried.add(item.uid);
    if (planContains(m, advisorPlan(m, ps)?.items?.keep, item.id)) continue;
    if (ps._botBankedCoin?.uid === item.uid) continue;
    const ctx = context(m, ps);
    const rec = gd.item(item.id);
    if (rec && rec.itemType === 'MAGIC') { useArt(m, ps, item, ctx); continue; }
    // §37.42 [ASSUMED]: the 博士投影 that promotes at once (缪尔赛思's strategy item from round 1, an item merge) waits for a
    // deployed normal operator of tier ≥ ELITE_ITEM_TIER, at the latest until the Final Assault prep — used on round 1 it
    // promoted a tier-1 piece. §37.71: not when the plan's items.equip names it.
    if (itemEffect(rec) === 'use_equip_upgrade_char' && m.round < gd.bossRound && !planEquips(m, ps, item.id)
      && ![...ps.board.values()].some((p) => p.kind === 'chess' && !gd.isGolden(p.id) && gd.tierOf(p.id) >= ELITE_ITEM_TIER)) continue;
    // §37.41: one bond item of a focus whose top tier needs 缪尔赛思 waits for her 变形同构体 until the Final Assault prep
    if (!heldNine && isBondItem(gd, item) && rec.giveBondId === ctx.focus && m.round < gd.bossRound && topAboveCap(m, ps, ctx.focus)) {
      heldNine = true;
      continue;
    }
    // §37.67: at the Final Assault prep a damage item waits for the rehearsed layout (faItemHunt equips it)
    if (faHuntDefers(m, ps) && bossGearMod(ps, rec)) continue;
    const target = itemTarget(m, ps, item, ctx);
    if (!target) continue;
    const gift = ps._botTeammateBeacon
      && (EFFECT_ALIAS[itemEffect(rec)] || itemEffect(rec)) === 'use_equip_recruit_new_char_and_give_char_to_player_most_bond';
    const beacon = gift
      ? teammateBeaconCarrier(m, ps, ctx, target, rec) : null;
    if (beacon && (!ps._botGuardExistingBeacon || !beaconBreaksCore(m, ps, beacon.piece))
      && tryDo(() => ps.equip(item.uid, beacon.piece.uid))) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      budget.teammateBeacon = { from: target.id, to: beacon.piece.id, predictedRecipient: beacon.playerId };
      ps._botBudget = budget;
      continue;
    }
    const beaconUse = gift && ps._botGuardExistingBeacon
      ? { id: target.id, area: ps.find(target.uid)?.area, held: beaconBreaksCore(m, ps, target) } : null;
    if (beaconUse?.held) {
      noteBeaconUse(m, ps, beaconUse);
      continue;
    }
    const trial = ps._botWaveGearTrial;
    if (trial?.round === m.round && trial.item === item.uid && trial.from === target.uid) {
      const chosen = ps.find(trial.to);
      if (chosen?.area === 'board' && slotFree(m, ps, chosen.piece, rec)
        && tryDo(() => ps.equip(item.uid, chosen.piece.uid))) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        const trace = trial.hidden ? 'confirmedHiddenGearCarrier' : trial.victoria ? 'victoriaGearForecast' : 'waveGearForecast';
        budget[trace] = trial;
        ps._botBudget = budget;
        continue;
      }
    }
    const scope = ps._botReachableScopeCarrier && reachableScopeCarrier(m, ps, ctx, item, rec, target);
    if (scope && tryDo(() => ps.equip(item.uid, scope.uid))) {
      const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
      (budget.reachableScope ??= []).push({ from: target.id, to: scope.id, item: item.id });
      ps._botBudget = budget;
      continue;
    }
    if (ps._botHoldUnusableScope && holdUnusableScope(m, ps, ctx, item, rec, target)) continue;
    const equipped = tryDo(() => ps.equip(item.uid, target.uid));
    if (equipped && beaconUse) noteBeaconUse(m, ps, beaconUse);
    if (!equipped && advisorPlan(m, ps)?.items?.equip?.length) {
      const fallback = itemTarget(m, ps, item, ctx, false);
      if (fallback && fallback.uid !== target.uid) tryDo(() => ps.equip(item.uid, fallback.uid));
    }
  }
}

/**
 * Free a hand slot for an item worth keeping (突变细胞): sell the weakest single hand chess, else (on a bot's own seat
 * only — a human's items under AI 托管 are never destroyed to make room, like freeHandSlot) destroy the cheapest other
 * hand item, else sell the weakest hand chess even of a pair. `piece` (in temp): done once the freed slot pulled it in
 * (PlayerState._fillHandFromTemp — resolveTemp asks for the rightmost temp piece, the next one a slot pulls in). false:
 * the hand stays full (summon cards only).
 */
function makeHandRoom(m, ps, piece = null) {
  if (ps.equipHand && piece?.kind === 'item') {
    const room = () => ps.handSlot('item') >= 0 || !ps.tempPieces().includes(piece);
    if (room()) return true;
    // equipping a card of the row frees its slot for the stashed one (a seat under AI 托管 too: nothing is lost)
    equipItems(m, ps);
    if (room()) return true;
    if (!ps.isBot || ps.autoplay) return false;
    const gd = ps.gd || m.gd;
    const junk = ps.itemCards().filter((p) => p !== piece && !ps.tempPieces().includes(p) && !isMutationCell(gd, p.id))
      .sort((a, b) => (gd.item(a.id)?.price || 0) - (gd.item(b.id)?.price || 0) || a.uid - b.uid)[0];
    return !!junk && tryDo(() => ps.destroy(junk.uid)) && room();
  }
  const room = () => freeSlot(ps.hand) >= 0 || (piece != null && !ps.temp.includes(piece));
  if (room()) return true;
  if (sellWeakestHand(m, ps, { handOnly: true }) && room()) return true;
  const gd = ps?.gd || m.gd;
  const junk = ps.isBot && !ps.autoplay ? ps.hand.filter((p) => p && p.kind === 'item' && !isMutationCell(gd, p.id))
    .sort((a, b) => ((gd.item(a.id) || {}).price || 0) - ((gd.item(b.id) || {}).price || 0) || a.uid - b.uid)[0] : null;
  if (junk && tryDo(() => ps.destroy(junk.uid)) && room()) return true;
  return sellWeakestHand(m, ps, { handOnly: true, keepPairs: false }) && room();
}

/**
 * Empty the temp row before Ready. A freed hand slot pulls the temp pieces in by itself, rightmost first
 * (PlayerState._fillHandFromTemp), so the pieces are decided right → left: the one at hand is always the next a freed
 * slot takes. A chess: the weakest bench single is sold to make room (it may be the temp chess itself), else the temp
 * chess is sold; an item: see below, else destroyed.
 */
export function resolveTemp(m, ps) {
  // §37.67: prepEnd runs this after the rehearsed layout is on the board
  if (faHunts(m, ps)) faItemHunt(m, ps);
  // Track pieces, not indices: draining an extended queue refills and compacts its visible window.
  for (const p of ps.tempPieces()) {
    if (!(ps.equipHand ? ps.tempPieces() : ps.temp).includes(p)) continue;
    const idx = ps.handSlot(p.kind); // (a recompute pulls it in; a state set up without one)
    const area = ps.equipHand && p.kind === 'item' ? 'temp' : 'hand';
    if (idx >= 0 && tryDo(() => ps.move(p.uid, { area, idx }))) continue;
    if (p.kind === 'chess') {
      // §37.71: a piece the plan protects goes to the hand before any sale: an unprotected single, else the cheapest
      // hand item (planItemRoomFor), makes room
      if (planProtected(m, ps, p) && (sellWeakestHand(m, ps, { handOnly: true }) || planItemRoomFor(m, ps))) {
        if (!(ps.equipHand ? ps.tempPieces() : ps.temp).includes(p)) continue;
        const j = freeSlot(ps.hand);
        if (j >= 0 && tryDo(() => ps.move(p.uid, { area: 'hand', idx: j }))) continue;
      }
      // §37.69: the 杰西卡 seat's last copy of a member goes before a copy of a pair only when nothing else can go
      if (!sellWeakestHand(m, ps) && !(pagerKeeps(m, ps, p) && sellWeakestHand(m, ps, { keepPairs: false }))) tryDo(() => ps.sell(p.uid));
    } else if (p.kind === 'item') {
      // 突变细胞 comes back after every transformation (昆图斯's strategy item), and a human's item under AI 托管 is theirs:
      // make room in the hand (sell a bench operator) rather than lose it — only a hand of nothing but items still drops it
      if ((isMutationCell(m.gd, p.id) || ps.autoplay) && makeHandRoom(m, ps, p)) {
        if (!(ps.equipHand ? ps.tempPieces() : ps.temp).includes(p)) continue;
        const j = ps.handSlot(p.kind);
        if (j >= 0 && tryDo(() => ps.move(p.uid, { area, idx: j }))) continue;
      }
      tryDo(() => ps.destroy(p.uid));
    }
  }
  // anything left (e.g. sells failed): final sweep — tokens cannot be sold, they are dropped with the temp slot (and
  // come back at the next round start, PlayerState.startRound)
  for (const p of ps.equipHand ? ps.tempPieces() : [...ps.temp]) {
    if (!p || !(ps.equipHand ? ps.tempPieces() : ps.temp).includes(p)) continue;
    if (p.kind === 'chess') tryDo(() => ps.sell(p.uid));
    else if (p.kind === 'item') tryDo(() => ps.destroy(p.uid));
  }
  if (!ps.tempEmpty) ps.resolveTemp();
}

// ---------------------------------------------------------------------------------------------------
// §37.67 the Final Assault's damage items

/**
 * §37.67 [ASSUMED] What an equipment item does to its carrier's hits, read from its buffs' blackboards by the keys the
 * battle reads them by (server/sim/content/items/battle.js; the same in all four versions, which reuse item ids for
 * other items): ATK % (`atk`) and ASPD (`attack_speed`) of the plain stat buff, ASPD stacked per attack (`attack_speed`
 * up to `max_buff_cnt` stacks, 有限加速器), RES ignored (`magic_resist_penetrate`) and 弱点伤害 (双模机械臂: each hit
 * as the type the target resists less). Nothing else counts — a condition the bot does not model (a bond carrier, a set
 * partner, a distance, skill starts) or an effect that is not damage. null: no damage, not a passive, or a drain on its
 * own carrier (源石溶剂's periodic_damage: a back-line carrier is dead in HP / 60 s, long before the fight ends).
 */
const FA_STAT_BUFF = 'attr_common_global_buff';
const DISTANCE_DAMAGE = 'act1autochess_equip_acarm063_global_buff';
const FA_RES_PEN_BUFF = 'magic_penetrate_global_buff';
const FA_WEAK_BUFF = 'act1autochess_equip_acarm067_global_buff';
const FA_DRAIN_BUFF = 'periodic_damage';
const FA_MODS = new WeakMap();
export function faItemMods(rec) {
  if (!rec || rec.itemType !== 'EQUIP' || typeof rec.kind !== 'string' || !rec.kind.startsWith('passive')) return null;
  if (FA_MODS.has(rec)) return FA_MODS.get(rec);
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const mod = { atk: 0, aspd: 0, stack: 0, cap: 0, resPen: 0, weak: false };
  let drain = false;
  for (const b of Array.isArray(rec.buffs) ? rec.buffs : []) {
    const bb = (b && b.bb) || {};
    const key = b && b.bbStr ? b.bbStr.key : null;
    if (key === FA_DRAIN_BUFF) drain = true;
    else if (key === FA_STAT_BUFF) { mod.atk += n(bb.atk); mod.aspd += n(bb.attack_speed); }
    else if (key === FA_RES_PEN_BUFF) mod.resPen += n(bb.magic_resist_penetrate);
    else if (key === FA_WEAK_BUFF) mod.weak = true;
    else if (b && b.countType === 'COUNTING' && n(bb.attack_speed) > 0 && n(bb.max_buff_cnt) > 0) { mod.stack += n(bb.attack_speed); mod.cap = Math.max(mod.cap, Math.floor(n(bb.max_buff_cnt))); }
  }
  const out = !drain && (mod.atk > 0 || mod.aspd > 0 || mod.stack > 0 || mod.resPen > 0 || mod.weak) ? Object.freeze(mod) : null;
  FA_MODS.set(rec, out);
  return out;
}

/** Item mods added up (a carrier's items: ATK % and ASPD add like the battle's 直接乘算, so do the stacks). */
function faSumMods(list) {
  const out = { atk: 0, aspd: 0, stack: 0, cap: 0, resPen: 0, weak: false };
  for (const x of list) {
    if (!x) continue;
    out.atk += x.atk; out.aspd += x.aspd; out.resPen += x.resPen; out.weak = out.weak || x.weak;
    if (x.stack > 0) { out.stack += x.stack; out.cap = Math.max(out.cap, x.cap); }
  }
  return out;
}

/** Attacks per second over a fight of `T` s with an ASPD bonus and `stack` ASPD more after each attack (≤ `cap` stacks). */
function faAttackRate(st, aspd, stack, cap, T) {
  const iv = (a) => Math.max(0.2, (st.bat || 1) * 100 / Math.max(ASPD_MIN, (st.aspd || 100) + a));
  if (!(stack > 0 && cap > 0 && T > 0)) return 1 / iv(aspd);
  let t = 0;
  for (let k = 0; k < cap; k++) {
    const d = iv(aspd + stack * k);
    if (t + d > T) return (k + (T - t) / d) / T;
    t += d;
  }
  return (cap + (T - t) / iv(aspd + stack * cap)) / T;
}

/** DPS of a record against the field model's armour with summed item mods over a fight of `T` s (dpsVs's arithmetic). */
function faModDps(rec, model, mod, T) {
  const st = rec && rec.stats;
  if (!st || isHealer(rec)) return 0;
  const atk = (st.atk || 0) * (1 + mod.atk);
  const type = rec.dmgType === 'arts' ? 'arts' : 'phys';
  const ign = { resIgnorePct: Math.min(1, mod.resPen) };
  const armor = model && Array.isArray(model.armor) && model.armor.length ? model.armor : [{ w: 1, def: 0, res: 0 }];
  let hit = 0;
  for (const a of armor) {
    const t = { def: a.def, res: a.res };
    hit += a.w * (mod.weak ? Math.max(mitigate(atk, 'phys', t, ign), mitigate(atk, 'arts', t, ign)) : mitigate(atk, type, t, ign));
  }
  const d = hit * faAttackRate(st, mod.aspd, mod.stack, mod.cap, T) * crowdOf(rec);
  return rec.attackKind === 'none' ? d * 0.4 : d;
}

/**
 * Whether this seat hunts damage items at this prep (faItemHunt): a bot's own seat at the Final Assault or opt-in Hidden Core. §37.71: an
 * advisor plan's seat too — the hunt keeps the pieces the plan protects and the items it keeps.
 */
function faHunts(m, ps) {
  const gd = ps?.gd || m.gd;
  const final = m.round === gd.bossRound || (ps?._botHiddenBossEquipment && m.round === gd.hiddenRound);
  return final && !!ps?.isBot && !ps.autoplay;
}
/** A damage item obtained before the hunt waits for it. */
const faHuntDefers = (m, ps) => faHunts(m, ps) && ps._botFaHunt !== m.round;
/** The boss rehearsal of a hunting seat counts its operators' leader damage. */
const faCountsLead = (m, ps) => !m.wave && faHunts(m, ps) && !!bossWaveOf(m, ps);
/** The fight the stacks build over: the boss rehearsal's length (the visible countdown). */
const faFightSeconds = (m) => faRehearsalTicks(m) * TICK;

/** This prep's rehearsed leader damage per piece uid of the applied layout, or null (no rehearsal, delegated, none hit). */
function faLead(m, ps) {
  const l = ps._botFaLead;
  return l && l.round === m.round && l.lead instanceof Map && l.lead.size ? l.lead : null;
}

/**
 * §37.67 [ASSUMED] The deployed carrier of a damage item: the operator whose rehearsed leader damage it raises most —
 * leader damage × the item's relative DPS gain on it against the boss field's armour (faModDps, with the items it
 * already carries; the same item twice merges, so not on a carrier of its copy) — else, without counts, the most DPS
 * gained. Like itemTarget, a 维多利亚 focus (§37.37) and a lending strategy (§37.44) put their members first. null:
 * nobody gains.
 */
function bossGearMod(ps, rec) {
  if (ps._botHiddenArtsGearOnly && !/造成法术伤害时[^。；]*损伤/.test(rec?.desc || '')) return null;
  return faItemMods(rec);
}

function faItemTarget(m, ps, rec, ctx, T = faFightSeconds(m)) {
  const gd = ps.gd || m.gd;
  const mod = bossGearMod(ps, rec);
  if (!mod) return null;
  const pref = ctx.focus === 'victoriaShip' && ps.bonds.victoriaShip?.active ? 'victoriaShip'
    : lendsEquipment(m, ps, ctx.focus) ? ctx.focus : null;
  const pick = (lead, members) => {
    let best = null;
    let bestV = 0;
    for (const p of ps.board.values()) {
      if (p.kind !== 'chess' || !slotFree(m, ps, p, rec) || (p.items || []).some((it) => gd.item(it.id)?.baseId === rec.baseId)) continue;
      const c = chessRec(m, p.id, ps);
      if (!c || isHealer(c) || c.attackKind === 'none' || (members && !(c.bonds || []).includes(members))) continue;
      const r = rangeRec(ps, c);
      if (ps._botHiddenArtsGearOnly && r.dmgType !== 'arts') continue;
      const own = faSumMods((p.items || []).map((it) => faItemMods(gd.item(it.id))));
      const base = faModDps(r, ctx.model, own, T);
      const gain = base > 0 ? faModDps(r, ctx.model, faSumMods([own, mod]), T) / base - 1 : 0;
      if (!(gain > 0)) continue;
      const v = lead ? (lead.get(p.uid) || 0) * gain : base * gain;
      if (v > bestV + 1e-9 || (best && Math.abs(v - bestV) <= 1e-9 && p.uid < best.uid)) { bestV = v; best = p; }
    }
    return best;
  };
  const lead = faLead(m, ps);
  for (const members of pref ? [pref, null] : [null]) {
    const t = (lead && pick(lead, members)) || (!ps._botHiddenVisibleOnlyGear && pick(null, members));
    if (t) return t;
  }
  return null;
}

/** §37.67: the damage items in the hand and temp row onto their faItemTarget (each once). */
function faEquipHeld(m, ps, ctx) {
  const gd = ps.gd || m.gd;
  const tried = new Set();
  for (let guard = 0; guard < 12; guard++) {
    const item = ps.itemCards().find((p) => p && p.kind === 'item' && !tried.has(p.uid) && bossGearMod(ps, gd.item(p.id))
      && !planContains(m, planOf(m, ps).items?.keep, p.id));
    if (!item) return;
    tried.add(item.uid);
    const t = faItemTarget(m, ps, gd.item(item.id), ctx) || (ps._botHiddenArtsGearOnly && itemTarget(m, ps, item, ctx));
    const trial = ps._botFinalHuntCarrier ? ps._botWaveGearTrial : null;
    if (trial?.round === m.round && trial.item === item.uid && t?.uid === trial.from) {
      const reviewed = ps.find(trial.to);
      if (reviewed?.area === 'board' && slotFree(m, ps, reviewed.piece, gd.item(item.id))
        && tryDo(() => ps.equip(item.uid, trial.to))) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.confirmedFinalGearCarrier = trial;
        ps._botBudget = budget;
        continue;
      }
    }
    if (t) tryDo(() => ps.equip(item.uid, t.uid));
  }
}

function hiddenScopeCarrier(m, ps, item, excluded) {
  const buff = item.buffs?.find(row => row.bbStr?.key === DISTANCE_DAMAGE);
  const radius = numOr(buff?.bb?.radius);
  if (!(radius > 0) || !(numOr(buff?.bb?.damage_scale) > 1)) return null;
  const gd = ps.gd || m.gd;
  const seat = Object.assign(Object.create(ps), {
    _botSharedLeaderRoute: true, _botPathFixedLeader: null,
  });
  const model = fieldModel(m, seat, true, null, false, true);
  const tiles = model.lead ? [...model.lead.tiles] : model.routes.filter(route => route.lead).flatMap(route => route.tiles);
  if (!tiles.length) return null;
  const points = [...new Set(tiles)].map(key => [key, parseKey(key)]);
  const eligible = [...ps.board].flatMap(([key, piece]) => {
    if (piece === excluded || piece.kind !== 'chess' || !slotFree(m, ps, piece, item)
      || piece.items?.some(worn => gd.item(worn.id)?.baseId === item.baseId)) return [];
    const raw = chessRec(m, piece.id, ps);
    if (!raw || isHealer(raw) || raw.attackKind === 'none') return [];
    const [row, col] = parseKey(key);
    const far = points.filter(([, [r, c]]) => Math.hypot(r - row, c - col) + Math.SQRT1_2 >= radius).map(([tile]) => tile);
    if (!far.length) return [];
    const normal = rangeRec(ps, raw);
    const skill = bossAttackSkill(ps, raw, true);
    const dir = pieceDir(piece);
    const fraction = leaderRangeFraction(new Set(rangeTiles(normal, row, col, dir)),
      skill ? new Set(rangeTiles(skill, row, col, dir)) : null, skill?.uptime || 0, far);
    const score = fraction * effDps(model, normal) * far.length / points.length;
    return score > 0 ? [{ piece, score }] : [];
  });
  return eligible.sort((a, b) => b.score - a.score || a.piece.uid - b.piece.uid)[0]?.piece ?? null;
}

// [ASSUMED] Compare a shown item with the fixed boss lineup. At the
// Hidden Core, refresh normally when spare funds have no future use.
function* previewBossTailPurchase(m, ps, nearFinal = false) {
  const gd = ps.gd || m.gd;
  const reserve = ps._botHiddenTailRefreshLast ? 0 : fundsReserve(m, ps);
  if (ps.funds <= reserve || (nearFinal && ps.funds - reserve > 1) || ps.handSlot('item') < 0) return;
  if (nearFinal && !ps.shop.slots.some(slot => {
    if (slot?.kind !== 'item' || slot.sold || ps.priceOf(slot) > ps.funds - reserve) return false;
    const item = gd.item(slot.id);
    return item?.itemType === 'EQUIP' && item.kind?.startsWith('passive');
  })) return;
  const window = visibleBossTeamWindow(m, !nearFinal);
  if (!window) return;
  const pendingLimit = nearFinal && m.alivePlayers().length >= 3 ? Number(ps._botAllowPendingFinalScout) || 0 : 0;
  const partner = visibleBossMateInput(m, ps, { onlyReady: !pendingLimit });
  const otherField = nearFinal && ps._botFinalTeamForecast
    ? visibleReadyBossRemainder(m, ps, window.ticks / 30, partner, pendingLimit) : null;
  if (otherField === undefined) return;
  const held = new Set(ps.itemCards().map(item => gd.item(item.id)?.baseId ?? item.id));
  const seat = Object.assign(Object.create(ps), { _botHiddenArtsGearOnly: false, _botHiddenVisibleOnlyGear: false });
  const ctx = context(m, ps);
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  const budgetKey = nearFinal ? 'finalTailClearPurchase' : 'hiddenTailPurchase';
  const reviews = [];
  let refreshed = 0;
  for (;;) {
    for (const [index, slot] of ps.shop.slots.entries()) {
      if (slot?.kind !== 'item' || slot.sold || ps.priceOf(slot) > ps.funds - reserve) continue;
      const item = gd.item(slot.id);
      if (!item || item.canGiveBond || item.requiresBondId || held.has(item.baseId ?? slot.id)) continue;
      const preview = { uid: Number.MIN_SAFE_INTEGER + index, id: slot.id, kind: 'item' };
      // [ASSUMED] Survival, skill charge and support gear can improve
      // damage through uptime despite having no direct attack modifier.
      const passive = (nearFinal || ps._botHiddenTailRoleGear) && item.itemType === 'EQUIP' && item.kind?.startsWith('passive');
      if (nearFinal && (!passive || ps.completesItemMerge(item.id))) continue;
      const normal = faItemTarget(m, seat, item, ctx, window.ticks / 30)
        || (passive && itemTarget(m, ps, preview, ctx));
      const aim = ps._botHiddenTailScopeCarrier && hiddenScopeCarrier(m, ps, item, normal);
      for (const target of [normal, aim]) {
        if (!target || ps.find(target.uid)?.area !== 'board') continue;
        const board = new Map([...ps.board].map(([key, piece]) => [key, piece === target
          ? { ...piece, items: [...(piece.items || []), preview] } : piece]));
        const trialAudit = otherField ? [] : null;
        const accepted = yield* confirmBossFormation(m, ps, [null, null], null, window.ticks, partner, {
          boards: [ps.board, board], publicWindow: window, keepSharedLife: true, minimumDamageGain: 0.005,
          ...(nearFinal && { maximumRemainingFraction: 0.05, requireBossClear: true, otherField, trialAudit,
            clearBuffer: (otherField?.pendingSeats || 0) * 8,
            thinClearLife: otherField && ps._botReviewFinalThinClear ? 4 : null }),
        });
        const review = { item: slot.id, to: target.id, accepted, equipped: false,
          ...(otherField && { bothFields: true, pendingSeats: otherField.pendingSeats, trialAudit }) };
        reviews.push(review);
        if (!accepted || ps.shop.slots[index] !== slot || !tryDo(() => ps.buy(index))) continue;
        const bought = ps.itemCards().find(piece => piece.id === slot.id);
        if (bought) review.equipped = tryDo(() => ps.equip(bought.uid, target.uid));
        budget[budgetKey] = { refreshed, reviews };
        ps._botBudget = budget;
        return;
      }
    }
    if (nearFinal) break;
    const price = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
    if (ps._botHiddenTailRefreshLast && m.alivePlayers().some(player => player !== ps && !player.ready)) break;
    if (refreshed >= 3 || ps.funds - reserve <= price || !tryDo(() => ps.refresh())) break;
    refreshed++;
  }
  if (!refreshed && !reviews.length) return;
  budget[budgetKey] = { refreshed, reviews };
  ps._botBudget = budget;
}

/** §37.67: a bench piece the hunt keeps — a member of a bond that counts the hand (远见 / 奇迹 / 投资人), one with items,
 * a recurring 特质 — and that the rest of that prep never sells (sellWeakestHand). */
function faKeeps(m, ps, p) {
  if ((p.items || []).length) return true;
  const gd = ps.gd || m.gd;
  const c = chessRec(m, p.id, ps);
  return !c || (c.bonds || []).some((b) => gd.bond(b)?.countMode === 'BOARD_AND_DECK') || traitsOf(m, c).recurring > 0;
}

/**
 * §37.67 [ASSUMED] The Final Assault prep is the last one before the result: once its rehearsed layout is on the board
 * the bench fights no more, and the funds left at the prep end are lost (PlayerState.endPrep). So the bench is sold —
 * kept: a member of a bond that counts the hand (远见 / 奇迹 / 投资人), a piece with items, a recurring 特质 — and the
 * funds refresh the shop for damage items (faItemMods), each bought when its faItemTarget gains and equipped at once;
 * the ones held already go first. Once per prep. A strategy that keeps its leftover funds (坎诺特) keeps its interest
 * capital (fundsReserve), and a full hand neither buys nor refreshes. (A won Final Assault may open the 隐秘核心 with that
 * bench gone; its lineup seldom takes one.) Paired 终极 results in docs/history/0.4.0.md §37.67.
 */
function faItemHunt(m, ps) {
  if (ps._botFaHunt === m.round) return;
  ps._botFaHunt = m.round;
  const gd = ps.gd || m.gd;
  if (!(ps._botHiddenBossEquipment && m.round === gd.hiddenRound)) {
    for (const p of [...ps.hand]) {
      if (!p || p.kind !== 'chess' || faKeeps(m, ps, p) || planProtected(m, ps, p)) continue;
      tryDo(() => ps.sell(p.uid));
    }
  }
  const ctx = context(m, ps);
  const T = faFightSeconds(m);
  const reserve = fundsReserve(m, ps);
  faEquipHeld(m, ps, ctx);
  if (ps._botHiddenArtsGearOnly) return;
  for (let guard = 0; guard < 40; guard++) {
    if (ps.handSlot('item') < 0) break; // no room for the equipment this pass buys
    const i = ps.shop.slots.findIndex((s) => s && !s.sold && s.kind === 'item'
      && ps.priceOf(s) <= ps.funds - reserve && !!faItemTarget(m, ps, gd.item(s.id), ctx, T));
    if (i >= 0) {
      const gear = ps._botHiddenDamageTail && ps.shop.slots[i].id;
      if (!tryDo(() => ps.buy(i))) break;
      if (gear) {
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        (budget.hiddenTailGearBought ??= []).push(gear);
        ps._botBudget = budget;
      }
      faEquipHeld(m, ps, ctx);
      continue;
    }
    if (ps._botHiddenVisibleOnlyGear) break;
    // a refresh needs a fund left to buy with
    const cost = ps.shop.freeRefreshes > 0 ? 0 : gd.refreshPrice;
    if (ps.funds < cost + 1 + reserve || !tryDo(() => ps.refresh())) break;
  }
}

// Explicit operation references keep the default policy and RNG consumption unchanged.
const LEGACY_PREP_ACTIONS = Object.freeze({
  takeOffers, sellJunk, buyLoopSteps, levelUp, planSpendSteps, spendDown, maybeFreeze, arrangeSteps,
  *beforeEquipmentSteps(m, ps) {
    if (ps._botBossGearBeforeEquip) yield* previewHiddenGearCarrier(m, ps);
  },
  equipItems(m, ps) {
    if (ps._botHiddenTierTransformRetry && commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_transform_char_up_tier')) {
      botUseCommand(m, ps, false, { afterShopping: true });
    }
    equipItems(m, ps);
    if (!ps.command) return;
    if (ps._botTimeLimitedCommands && !deferCopyForPreview(m, ps) && !deferPromotionTarget(m, ps)
      && botUseCommand(m, ps, false, { afterEquipment: true })) equipItems(m, ps);
    if (ps._botLateFreeShopCommand) useLateFreeShopCommand(m, ps);
    botUseCommand(m, ps, true);
    takeOffers(m, ps);
  },
  *afterEquipmentSteps(m, ps) {
    yield* previewEarlyCommandPromotion(m, ps);
    yield* previewPromotionTargets(m, ps);
    if (ps._botReviewRecurringLayerPromotion) yield* previewRecurringLayerPromotion(m, ps);
    yield* previewEquippedCopyPair(m, ps);
    const timing = ps._botTimeLimitedCommands;
    if (timing?.openingEquippedCopy) {
      ps._botTimeLimitedCommands = timing.priorTiming;
      if (botUseCommand(m, ps, false)) equipItems(m, ps);
    }
    // [ASSUMED] Immediate income after the shopping pass can pay
    // for a shown promotion before the final formation is rehearsed.
    const oldFunds = ps._botFundsBeforeEquipment;
    const lateFunds = ps.funds > oldFunds;
    const newRoom = ps._botLatePromotionHandRoom && ps._botFullHandBeforeEquipment && ps.handSlot('chess') >= 0;
    if (ps._botLateFundedVisiblePromotion && (lateFunds || newRoom) && !keepsFunds(ps)) {
      const offer = bestVisiblePurchase(m, ps, { mergeOnly: true });
      if (offer?.price > oldFunds && ps._botDeferSafeLatePromotion && ps.shop.frozen && m.round >= 8) {
        // [ASSUMED] The copy can survive to the next prep in the frozen
        // shop. Defer only if the disclosed current fight is already safe.
        const seat = Object.assign(Object.create(ps), {
          _botRecruitPrepProjection: true, _botRecruitExactWave: true,
        });
        let safe = true;
        for (const publicSeedSalt of ['safe-late-promotion:1', 'safe-late-promotion:2']) {
          const detail = { publicSeedSalt };
          const leaks = yield* publicBoardLeaks(m, seat, ps.board, null, true, detail);
          if (leaks > 1 || !(detail.clearSeconds <= detail.timeLimit - 12)) {
            safe = false;
            break;
          }
        }
        if (safe) {
          const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
          budget.deferredSafePromotion = { id: offer.id, price: offer.price };
          ps._botBudget = budget;
          return;
        }
      }
      if (offer?.price > oldFunds && ps._botGuardPaidLatePromotion
        && (yield* losesCurrentWaveAfterPromotion(m, ps, offer))) return;
      const positions = offer && ps._botKeepLatePromotionFormation
        ? [...ps.board].flatMap(([key, piece]) =>
          piece.kind === 'chess' ? [[key, piece.uid, pieceDir(piece), piece.id]] : []) : null;
      const known = positions && ps._botKeepPromotedFormation ? new Set(ps.allChess().map(piece => piece.uid)) : null;
      if (offer && (offer.price > oldFunds || newRoom) && buyOffer(m, ps, offer.index)) {
        let substituted = false;
        if (positions?.length === ps.deployCap) {
          if (known) {
            const gd = ps.gd || m.gd;
            const base = gd.baseIdOf(offer.id);
            const promoted = ps.allChess().find(piece => !known.has(piece.uid) && gd.isGolden(piece.id)
              && gd.baseIdOf(piece.id) === base);
            const replaced = positions.filter(([, uid, , id]) => gd.baseIdOf(id) === base && !ps.find(uid));
            if (promoted && replaced.length === 1) {
              // [ASSUMED] The same promoted operator can keep the legal
              // spot of its one consumed on-field copy.
              replaced[0][1] = promoted.uid;
              substituted = true;
            }
          }
          ps._botLatePromotionFormation = { round: m.round, positions };
        }
        const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
        budget.lateFundedPromotion = { id: offer.id, price: offer.price, beforeEquipment: oldFunds,
          ...(offer.price <= oldFunds && newRoom && { freedHandSlot: true }),
          ...(substituted && { promotedOldSlot: true }) };
        ps._botBudget = budget;
        yield* takeSurvivalOffersSteps(m, ps);
        equipItems(m, ps);
      } else if (ps._botLateFundedLayerRefresh && lateFunds && !ps.shop.frozen && ps.funds <= 2) {
        const cost = ps.shop.freeRefreshes > 0 ? 0 : (ps.gd || m.gd).refreshPrice;
        const layers = refreshLayers(m, ps);
        const keep = ps.shop.slots.some(slot => slot?.kind === 'chess' && !slot.sold
          && (ps.completesChessMerge(slot.id) || planBuyTarget(m, ps, slot.id)));
        // [ASSUMED] Spend newly received funds only where a known refresh
        // trait gives useful layers and the displayed cards can be released.
        if (!keep && cost <= ps.funds - oldFunds && layers >= 2 * Math.max(1, cost)
          && tryDo(() => ps.refresh())) {
          const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
          budget.lateLayerRefresh = { cost, layers };
          ps._botBudget = budget;
          maybeFreeze(m, ps);
        }
      }
    }
  },
  *beforeResolveTempSteps(m, ps) {
    if (ps._botFinalHuntCarrier) yield* previewHiddenGearCarrier(m, ps);
    if (ps._botReviewHiddenTailPurchase) yield* previewBossTailPurchase(m, ps);
    if (ps._botReviewFinalTailClear) yield* previewBossTailPurchase(m, ps, true);
  },
  applyPlanSteps, resolveTemp, freeHandSlot, rememberOwned,
  hasHandRoom: (ps) => freeSlot(ps.hand) >= 0,
  ready: (ps) => tryDo(() => ps.setReady(true)),
});

/** Reuse prep scheduling with explicit operation overrides; definitions hold no per-seat state. */
export function createBotPrepSteps(actions = {}, policy = null) {
  const economic = policy ? {
    // [ASSUMED] Ioleta owns its refresh budget; legacy/adaptive retain the expiring-fund sweep.
    spendDown: () => {},
    takeOffers: (m, ps) => takeOffers(m, ps, policy),
    sellJunk: (m, ps) => sellJunk(m, ps, policy),
    buyLoopSteps: (m, ps, opts) => buyLoopSteps(m, ps, { ...opts, policy }),
    levelUp: (m, ps, opts) => levelUp(m, ps, { ...opts, policy }),
    maybeFreeze: (m, ps) => maybeFreeze(m, ps, policy),
  } : {};
  return createPrepSteps({ ...LEGACY_PREP_ACTIONS, ...economic, ...actions },
    { maxRefreshes: MAX_REFRESHES, arrangeBeforeLevel: !!policy });
}

const LEGACY_PREP = createBotPrepSteps();

// [ASSUMED] Hold enemies briefly where the owned deployment can already hit them.
function fearMarkTargets(m, ps, view) {
  const gd = ps.gd || m.gd;
  const model = fieldModel(m, ps, false, null, true);
  const deploy = ps.deployMap();
  const blockers = new Set();
  const attackers = [];
  for (const [key, piece] of ps.board) {
    const rec = piece.kind === 'token' ? gd.token(piece.id) : rangeRec(ps, gd.chess(piece.id));
    if (!rec) continue;
    if (deploy.get(key) === 'melee' && frontlineBlockCount(piece, rec)) blockers.add(key);
    const unit = unitOf(rec, key, ...parseKey(key), pieceDir(piece), model);
    if (unit.dps > 0 && !unit.heal) attackers.push(unit);
  }
  const contact = model.routes.map(route => route.fly ? -1 : route.tiles.findIndex(key => blockers.has(key)));
  return view.targets.map(target => {
    const key = tileKey(target.row, target.col);
    let score = 0;
    for (const [ri, step] of model.index.get(key) || []) {
      const route = model.routes[ri];
      const first = contact[ri];
      if (first >= 0 && step >= first) continue;
      const damage = attackers.reduce((total, unit) => total
        + ((route.fly ? unit.air : unit.ground) && unit.cover.has(key) ? unit.dps : 0), 0);
      const delayValue = ps._botRequireFearFire ? 0 : 0.08;
      score += Math.min(4, route.n) * (delayValue + Math.min(2, damage / route.hp));
    }
    return { target, score };
  }).filter(row => row.score > 0).sort((a, b) => b.score - a.score).map(row => row.target);
}

// Offer the two actually owned elites together if the formation chosen
// after equipping kept only one. The public rehearsal still picks the layout.
function equippedCopyPairLineup(m, ps, chosen, ctx) {
  const pair = ps._botEquippedCopyPair;
  if (pair?.round !== m.round) return null;
  const source = ps.find(pair.source)?.piece;
  const copy = ps.find(pair.copy)?.piece;
  if (!source || !copy || chosen.includes(source) === chosen.includes(copy)) return null;
  const missing = chosen.includes(source) ? copy : source;
  const core = ctx.lockedCore ? lineupBonds(m, ps, chosen)[ctx.lockedCore] : null;
  let best = null;
  let bestScore = -Infinity;
  for (const out of chosen) {
    if (out === source || out === copy) continue;
    const trial = chosen.map(piece => piece === out ? missing : piece);
    if (!preservesDedicatedCore(m, ps, ctx.lockedCore, core, trial)) continue;
    const score = lineupScore(m, ps, trial, ctx);
    if (score > bestScore) { best = trial; bestScore = score; }
  }
  return best;
}

// [ASSUMED] Spend a match-limited promotion or copy on an operator whose
// resulting formation can use it. Evaluate equipment already assigned.
function timedCommandTarget(m, ps, view, promotion, earlyPromotion = false, forecast = null) {
  const gd = ps.gd || m.gd;
  const boss = m.round >= gd.bossRound;
  const earlyCopyRound = ps._botTimeLimitedCommands.earlyCopyMergeOnly ? 4 : 2;
  const urgentCopy = !promotion && ps._botTimeLimitedCommands.urgentCopy && m.round >= earlyCopyRound && m.round < 6;
  const lateFallbackCopy = !promotion && forecast?.allowFallback === true;
  const dualCopy = !promotion && !urgentCopy && !lateFallbackCopy && ps._botTimeLimitedCommands.dualCopy;
  if ((!boss && !earlyPromotion && !urgentCopy && m.round < (promotion ? 5 : ps._botTimeLimitedCommands.copyFromRound ?? 6))
    || (!promotion && ps.handSlot('chess') < 0)) return null;
  const ctx = context(m, ps);
  const current = [...ps.board.values()].filter(piece => piece.kind === 'chess');
  if (!current.length) return null;
  const score = lineupScore(m, ps, current, ctx);
  const core = ctx.lockedCore ? lineupBonds(m, ps, current)[ctx.lockedCore] : null;
  const pressured = (m.lastResults.get(ps.playerId)?.leaked || []).filter(leak => leak && leak.counted !== false).length >= 3;
  let best = null;
  let value = 0;
  for (const target of view.targets) {
    const piece = ps.find(target.uid)?.piece;
    if (!piece || !current.includes(piece)) continue;
    if (dualCopy && (!gd.isGolden(piece.id) || piece.items?.length !== 1
      || ps.allChess().some(other => other !== piece && other.id === piece.id))) continue;
    const tier = gd.tierOf(piece.id);
    const merge = !promotion && !gd.isGolden(piece.id) && ps.completesChessMerge(piece.id);
    if (lateFallbackCopy) {
      if (!merge && (!gd.isGolden(piece.id) || ps.allChess().some(other => other !== piece && other.id === piece.id))) continue;
      if (merge && current.some(other => other !== piece && gd.baseIdOf(other.id) === gd.baseIdOf(piece.id))) continue;
    }
    if (urgentCopy) {
      if (ps._botTimeLimitedCommands.earlyCopyMergeOnly && !merge) continue;
      if (tier < 2 || (!merge && current.length >= ps.deployCap) || piece.items?.length) continue;
      // An actual promotion can consume a second copy on the field. Keep
      // the emergency projection to clean reserves or an open deploy slot.
      if (merge && current.some(other => other !== piece && gd.baseIdOf(other.id) === gd.baseIdOf(piece.id))) continue;
    }
    const upgrades = promotion || merge;
    const id = upgrades ? gd.goldenIdOf(piece.id) : piece.id;
    if (!id || (upgrades && id === piece.id)) continue;
    const gear = (piece.items || []).reduce((sum, item) => sum
      + (gd.isGolden(item.id) ? 2 : Number(gd.tierOf(item.id) >= 4)), 0);
    const native = gd.chess(piece.id)?.bonds || [];
    const converted = pieceBonds(gd, piece, m.rules).some(bond => !native.includes(bond)
      && (ps.bonds[bond]?.active || bond === ctx.focus));
    if (earlyPromotion && tier < 2) continue;
    if (!boss && promotion && !earlyPromotion && (tier < (pressured ? 3 : 4)
      || (!pressured && m.round < 8 && tier < 5 && !gear && !converted))) continue;
    if (!boss && !dualCopy && !urgentCopy && !lateFallbackCopy && !promotion && !merge && (!gd.isGolden(piece.id)
      || (!gear && !converted && (tier < 5 || m.round < 9)))) continue;
    if (!boss && ps._botTimeLimitedCommands.copyGear && merge && tier < 4 && !gear && !converted && !pressured) continue;
    const projected = { ...piece, id, uid: upgrades ? piece.uid : Number.MIN_SAFE_INTEGER };
    let sourceLineup = current;
    if (dualCopy && ps.completesItemMerge(piece.items[0].id)) {
      // The two identical normal items can merge. Score one upgraded
      // piece of equipment before committing the only use.
      const item = piece.items[0];
      const record = gd.item(item.id);
      const equipped = { ...piece, items: [{ ...item, id: record.upgradeChessId || record.goldenId }] };
      sourceLineup = current.map(member => member === piece ? equipped : member);
      projected.items = [];
    }
    const lineups = upgrades ? [current.map(member => member === piece ? projected : member)]
      : current.length < ps.deployCap ? [[...sourceLineup, projected]]
        : current.filter(out => !dualCopy || out !== piece)
          .map(out => sourceLineup.map(member => member.uid === out.uid ? projected : member));
    let bestLineup = null;
    let gain = -Infinity;
    for (const set of lineups) {
      if (!preservesDedicatedCore(m, ps, ctx.lockedCore, core, set)) continue;
      const improvement = lineupScore(m, ps, set, ctx) - score;
      if (improvement > gain) { bestLineup = set; gain = improvement; }
    }
    if (gain <= 0 || (!boss && gain < (pressured ? 2 : 5))) continue;
    const priority = gain + tier + 3 * gear + (converted ? 4 : 0) + (merge ? 3 : 0);
    if (forecast?.candidates && priority > 0) forecast.candidates.push({ target, lineup: bestLineup, priority });
    if (priority <= value) continue;
    best = target;
    value = priority;
    if (forecast) forecast.lineup = bestLineup;
  }
  return best;
}

function* previewEarlyCommandPromotion(m, ps) {
  const timing = ps._botTimeLimitedCommands;
  if (!timing?.earlyPromotion || !m.wave || m.round < (timing.earlyPromotionRound ?? 2) || m.round >= 5) return;
  const skill = commandSkill(ps);
  if (skill?.availType !== 'ALL_LIMIT' || !skill.buffs.some(buff => buff.key === 'skill_upgrade_char')) return;
  const view = commandView(ps);
  if (!view?.usable) return;
  const target = timedCommandTarget(m, ps, view, true, true);
  if (!target) return;
  const piece = ps.find(target.uid)?.piece;
  const chosen = [...ps.board.values()].filter(unit => unit.kind === 'chess');
  // [ASSUMED] Save the promotion unless this revealed wave leaks
  // several enemies with the bought lineup and the elite stops most of them.
  const before = yield* previewPurchaseLeaks(m, ps, chosen);
  if (!Number.isFinite(before) || before < 3) return;
  const gd = ps.gd || m.gd;
  const upgraded = chosen.map(unit => unit === piece ? { ...piece, id: gd.goldenIdOf(piece.id) } : unit);
  const after = yield* previewPurchaseLeaks(m, ps, upgraded);
  if (after > 1 || before - after < 3) return;
  if (timing.confirmPromotionBenefit) {
    const publicSeedSalt = 'early-promotion-review:2';
    const reference = yield* previewPurchaseLeaks(m, ps, chosen, null, { publicSeedSalt });
    if (!Number.isFinite(reference) || reference < 3) return;
    const review = yield* previewPurchaseLeaks(m, ps, upgraded, null, { publicSeedSalt });
    if (review > 1 || reference - review < 3) return;
  }
  if (botUseCommand(m, ps, false, { afterEquipment: true, previewedPromotion: target })) equipItems(m, ps);
}

function deferPromotionTarget(m, ps) {
  const timing = ps._botTimeLimitedCommands;
  const lastRound = timing?.confirmPromotionBenefit ? (ps.gd || m.gd).bossRound - 1 : 9;
  return !!timing?.previewPromotionTarget && !!m.wave && m.round >= 5 && m.round <= lastRound
    && commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_upgrade_char');
}

function* previewPromotionTargets(m, ps) {
  if (!deferPromotionTarget(m, ps)) return;
  const view = commandView(ps);
  if (!view?.usable || view.availType !== 'ALL_LIMIT') return;
  const forecast = { candidates: [] };
  let target = timedCommandTarget(m, ps, view, true, false, forecast);
  if (!target) return;
  const [first, other] = forecast.candidates.sort((a, b) => b.priority - a.priority);
  if (other) {
    // [ASSUMED] Prefer the eligible runner-up only when the same public
    // wave exposes a meaningful improvement after promoting it.
    const keepLayers = ps._botTimeLimitedCommands.keepPromotionLayers;
    const original = keepLayers ? {} : null;
    const changed = keepLayers ? {} : null;
    const reference = yield* previewPurchaseLeaks(m, ps, first.lineup, null, original);
    const alternate = yield* previewPurchaseLeaks(m, ps, other.lineup, null, changed);
    if (Number.isFinite(reference) && reference - alternate >= 2
      && (!keepLayers || changed.layers >= original.layers)) target = other.target;
  }
  if (ps._botTimeLimitedCommands.confirmPromotionBenefit) {
    const current = [...ps.board.values()].filter(piece => piece.kind === 'chess');
    const proposed = target === first.target ? first.lineup : other.lineup;
    for (const publicSeedSalt of ['promotion-review:1', 'promotion-review:2']) {
      const before = yield* previewPurchaseLeaks(m, ps, current, null, { publicSeedSalt });
      if (!Number.isFinite(before) || before < 2) return;
      const after = yield* previewPurchaseLeaks(m, ps, proposed, null, { publicSeedSalt });
      if (before - after < 2) return;
    }
  }
  if (botUseCommand(m, ps, false, { afterEquipment: true, previewedPromotion: target })) {
    equipItems(m, ps);
    takeOffers(m, ps);
  }
}

function* previewRecurringLayerPromotion(m, ps) {
  const view = commandView(ps);
  if (!view?.usable || view.currentCost !== 0 || view.availType !== 'ALL_LIMIT'
    || !commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_upgrade_char')) return;
  const gd = ps.gd || m.gd;
  const core = dedicatedCore(m, ps);
  const useful = Object.keys(ps.bonds).filter(id => {
    const bond = gd.bond(id);
    return ps.bonds[id].active && (id === core || bond?.isCore
      || Object.keys(bond?.bb || {}).some(key => BOND_OFFENSE_KEYS.test(key)));
  });
  if (!useful.length) return;
  let best = null;
  for (const target of view.targets) {
    const found = ps.find(target.uid);
    if (found?.area !== 'board' || found.piece.kind !== 'chess' || ps.completesChessMerge(found.piece.id)) continue;
    const raw = gd.chess(found.piece.id);
    const upgraded = gd.chess(gd.goldenIdOf(found.piece.id));
    if (!raw || !upgraded || raw === upgraded || raw.tier < 3) continue;
    const before = plannedStackRates(m, raw, true);
    const after = plannedStackRates(m, upgraded, true);
    const gain = useful.reduce((sum, id) => sum + (after.get(id) || 0) - (before.get(id) || 0), 0);
    if (gain >= 2 && gain > (best?.gain ?? 0)) best = { target, piece: found.piece, upgraded, gain };
  }
  if (!best) return;
  const seat = Object.assign(Object.create(ps), {
    _botPreciseVisibleWave: true, _botTemplateSpawnOrder: true, _botSurvivalBountyTiming: true,
    _botRecruitExactWave: true, _botRecruitPrepProjection: true,
  });
  const board = new Map([...ps.board].map(([key, piece]) => [key, piece === best.piece
    ? { ...piece, id: best.upgraded.chessId } : piece]));
  const review = { operator: best.piece.id, recurringGain: best.gain, trials: [], accepted: false };
  const budget = ps._botBudget?.round === m.round ? ps._botBudget : { round: m.round };
  budget.recurringLayerPromotion = review;
  ps._botBudget = budget;
  // [ASSUMED] A permanent source can justify the only cast if two public
  // tests show extra layers and the same or better clear on the current field.
  for (const publicSeedSalt of ['layer-promotion:1', 'layer-promotion:2']) {
    const initial = { publicSeedSalt };
    const candidate = { publicSeedSalt };
    const before = yield* publicBoardLeaks(m, seat, ps.board, null, true, initial);
    const after = yield* publicBoardLeaks(m, seat, board, null, true, candidate);
    review.trials.push({ before, after, layers: candidate.layers - initial.layers });
    if (before > 3 || after > before || !(candidate.layers >= initial.layers + 4)) return;
  }
  if (botUseCommand(m, ps, false, { afterEquipment: true, previewedPromotion: best.target })) {
    review.accepted = true;
    equipItems(m, ps);
    takeOffers(m, ps);
  }
}

function deferCopyForPreview(m, ps) {
  const timing = ps._botTimeLimitedCommands;
  const firstRound = timing?.copyFromRound ?? (timing?.urgentCopy ? (timing.earlyCopyMergeOnly ? 4 : 2) : 6);
  return !!timing?.previewPair && !!m.wave && m.round >= firstRound
    && m.round < (timing.lateCopyFallback ? (ps.gd || m.gd).bossRound : 11)
    && commandSkill(ps)?.buffs.some(buff => buff.key === 'skill_copy_char_with_equip');
}

function useLateFreeShopCommand(m, ps) {
  const recruit = commandSkill(ps)?.buffs.find(buff => buff.key === 'skill_take_shop_char');
  if (!recruit) return;
  const view = commandView(ps);
  if (!view?.usable || view.currentCost !== 0) return;
  const visible = ps.shop.slots.filter(slot => slot?.kind === 'chess' && !slot.sold);
  const count = Math.min(visible.length, paramsOf(recruit).count || 0);
  if (!count || count > countFree(ps.hand)) return;
  if (ps._botUsefulLateRecruit) {
    const ctx = context(m, ps);
    const lineup = chooseLineup(m, ps, ctx);
    const useful = visible.filter(slot => {
      const id = (ps.gd || m.gd).baseIdOf(slot.id);
      return ps.completesChessMerge(slot.id) || (!ctx.owned.bases.has(id)
        && (lineup.set.length < ps.deployCap || lineupGain(m, ps, slot.id, ctx, lineup) >= 3
          || naturalBondPurchase(m, ps, id, ctx)));
    }).length;
    // [ASSUMED] After shopping, use the unlocked cast while the public
    // slots give at least an even chance of a promotion or actual upgrade.
    let miss = 1;
    for (let i = 0; i < count; i++) {
      miss *= Math.max(0, visible.length - useful - i) / (visible.length - i);
    }
    if (miss > 0.5) return;
  }
  botUseCommand(m, ps, false);
}

function* previewEquippedCopyPair(m, ps) {
  if (!deferCopyForPreview(m, ps)) return;
  const view = commandView(ps);
  if (!view?.usable) return;
  const forecast = {};
  let target = timedCommandTarget(m, ps, view, false, false, forecast);
  if (!target && ps._botTimeLimitedCommands.lateCopyFallback
    && m.round >= (ps._botTimeLimitedCommands.copyFallbackRound ?? 11)) {
    // [ASSUMED] Late in a run, a legal merge or a second elite can still
    // rescue the upcoming wave if the ideal equipped pair is unavailable.
    forecast.allowFallback = true;
    target = timedCommandTarget(m, ps, view, false, false, forecast);
  }
  if (!target || !forecast.lineup) return;
  const current = [...ps.board.values()].filter(piece => piece.kind === 'chess');
  if (ps._botTimeLimitedCommands.openingEquippedCopy) {
    const seat = Object.assign(Object.create(ps), { _botRecruitPrepProjection: true, _botRecruitExactWave: true });
    for (const publicSeedSalt of ['opening-equipped-copy:1', 'opening-equipped-copy:2']) {
      const reference = { publicSeedSalt };
      const proposed = { publicSeedSalt };
      const before = yield* previewPurchaseLeaks(m, seat, current, null, reference);
      const after = yield* previewPurchaseLeaks(m, seat, forecast.lineup, null, proposed);
      if (!Number.isFinite(before) || !Number.isFinite(after) || after > before || proposed.layers < reference.layers
        || (before === 0 && proposed.clearSeconds > reference.clearSeconds + 4)) return;
    }
    if (botUseCommand(m, ps, false, { afterEquipment: true, previewedCopy: target })) equipItems(m, ps);
    return;
  }
  // [ASSUMED] On ordinary waves, use the scarce copy only when the
  // two equipped elites substantially improve the revealed enemy result.
  const before = yield* previewPurchaseLeaks(m, ps, current);
  if (!Number.isFinite(before) || before < 2) return;
  const after = yield* previewPurchaseLeaks(m, ps, forecast.lineup);
  const savesWave = m.round < 6 ? before - after >= 3 && after <= 1 : before - after >= 2;
  if (!savesWave) return;
  if (ps._botTimeLimitedCommands.confirmCopyBenefit) {
    const details = { publicSeedSalt: 'copy-review:2' };
    const reference = yield* previewPurchaseLeaks(m, ps, current, null, details);
    const trial = yield* previewPurchaseLeaks(m, ps, forecast.lineup, null, { publicSeedSalt: details.publicSeedSalt });
    if (!Number.isFinite(reference) || reference - trial < (m.round < 6 ? 3 : 2)
      || (m.round < 6 && trial > 1)) return;
  }
  if (botUseCommand(m, ps, false, { afterEquipment: true, previewedCopy: target })) equipItems(m, ps);
}

// [ASSUMED] A free trigger can wait if the current targets only add layers.
// Re-evaluate the legal targets after the ordinary shop has supplied recruits.
function visibleGainTraitScore(gd, ps, ctx, chessId, event, afterShopping) {
  let score = 0;
  for (const id of gd.chess(chessId)?.garrisonIds || []) {
    const trait = gd.garrison(id);
    if (!trait?.effectKey || trait.eventType !== event) continue;
    const count = numOr(trait.bb?.count, 1);
    if (trait.effectKey === 'SERVER_GAIN_EQUIP' || trait.effectKey === 'SERVER_POOL_EQUIP') {
      score += 7 * count;
    } else if (trait.effectKey.startsWith('SERVER_GAIN_FREE_REFRESH') || trait.effectKey === 'SERVER_GAIN_SPECIAL_REFRESH_BOND_CHAR') {
      if (ps.funds < 2 && !afterShopping) continue;
      score += (ps.funds >= 2 ? 6 : 2) * count;
      if (trait.bbStr?.bond === ctx.focus) score += 2;
    } else if (afterShopping && trait.effectKey.startsWith('SERVER_ADD_BOND')) {
      score += bondList(trait.bbStr?.bond).reduce((gain, bond) => gain
        + count * (ps.bonds[bond]?.active ? 1.5 : bond === ctx.focus ? 0.75 : 0), 0);
    }
  }
  return score;
}

function visibleGainTarget(m, ps, view, event, afterShopping) {
  const gd = ps.gd || m.gd;
  const ctx = context(m, ps);
  let best = null;
  let value = 0;
  for (const candidate of view.targets) {
    const piece = ps.find(candidate.uid)?.piece;
    if (!piece) continue;
    const score = visibleGainTraitScore(gd, ps, ctx, piece.id, event, afterShopping);
    if (score > value) {
      best = candidate;
      value = score;
    }
  }
  return best;
}

function bestGainAsset(m, ps, ctx) {
  const skill = commandSkill(ps);
  const trigger = skill?.buffs.find(buff => buff.key === 'skill_trigger_garr_event');
  if (!trigger || skill.cost !== 0 || skill.availType !== 'ROUND_RESET') return null;
  const event = paramsOf(trigger).event;
  const gd = ps.gd || m.gd;
  let best = { effect: event, score: 0, piece: null };
  for (const piece of [...ps.board.values(), ...ps.hand]) {
    if (piece?.kind !== 'chess') continue;
    const score = visibleGainTraitScore(gd, ps, ctx, piece.id, event, true);
    if (score >= 5 && score > best.score) best = { effect: event, score, piece };
  }
  return best;
}

/** Bounded command decisions: economy before shopping, battle marks after the lineup. No default-season RNG draws. */
export function botUseCommand(m, ps, battleMarks = false,
  { retryGain = false, afterEquipment = false, previewedPromotion = null, previewedCopy = null, requireSafeTreasure = false,
    afterShopping = false, lifeFundedPurchase = false } = {}) {
  const skill = commandSkill(ps);
  let view = commandView(ps);
  m._observeBotCommand?.(ps, view, battleMarks, retryGain);
  if (ps._botHoldOpeningLimitedRound === m.round && skill?.availType === 'ALL_LIMIT'
    && skill.buffs.some(buff => buff.key === 'skill_upgrade_char' || buff.key === 'skill_copy_char_with_equip')) return false;
  if (!view?.usable || !view.targets.length) return false;
  const keys = new Set(skill.buffs.map(b => b.key));
  if (ps._botBudgetHighTierRefresh && keys.has('skill_refresh_shop_high_tier')) {
    // [ASSUMED] Keep the visible shop until its worthwhile purchases are
    // exhausted. Budget for a higher-tier card before paying for the roll.
    if (!afterShopping && !ps._botKeepFirstHighTierRefresh) return false;
    if (afterShopping) {
      const gd = ps.gd || m.gd;
      const effect = skill.buffs.find(buff => buff.key === 'skill_refresh_shop_high_tier');
      const targetTier = Math.min(6, ps.shop.level + (paramsOf(effect).lv_up || 1));
      const budget = ps.funds - view.currentCost - fundsReserve(m, ps);
      const ctx = context(m, ps);
      const affordable = [...planningPool(m, ps).entries].some(([id, stock]) => stock.tier === targetTier && stock.left > 0
        && ps.priceOf({ kind: 'chess', id, basePrice: gd.chessPrice(id) }) <= budget && !sellOnArrival(m, ps, ctx, id));
      if (!affordable) return false;
    }
  }
  if (ps._botPublicRecruitCommand) {
    const recruit = skill.buffs.find(buff => buff.key === 'skill_gain_bond_char' || buff.key === 'skill_remove_gain_bond_char');
    const params = recruit && paramsOf(recruit);
    if (params?.bond) {
      const minimum = publicBotRecruitMinimumTier(m, ps, params.bond);
      if (!Number.isFinite(minimum)) return false;
      if (recruit.key === 'skill_gain_bond_char') {
        if (minimum > ps.shop.level) return false;
      } else {
        const gd = ps.gd || m.gd;
        const targets = view.targets.filter(target => {
          const id = params.in_shop ? ps.shop.slots[target.slot]?.id : ps.find(target.uid)?.piece?.id;
          return id && gd.tierOf(id) >= minimum;
        });
        if (!targets.length) return false;
        view = { ...view, targets };
      }
    }
  }
  const promotion = keys.has('skill_upgrade_char');
  const copy = keys.has('skill_copy_char_with_equip');
  const timing = ps._botTimeLimitedCommands;
  const openingTarget = promotion && ps._botPreserveOpeningPromotionPair && m.round === 2
    && ps.find(view.targets[0]?.uid)?.piece;
  const openingPair = openingTarget && ps.allChess().some(piece => piece !== openingTarget && piece.id === openingTarget.id);
  // [ASSUMED] A double starting unit needs the early guaranteed elite
  // while the first shop builds a second combat role around it.
  const timeLimited = !openingPair && view.availType === 'ALL_LIMIT'
    && ((promotion && timing?.promotion) || (copy && timing?.copy));
  if (afterEquipment && !timeLimited) return false;
  if (timeLimited && !afterEquipment) return false;
  if (retryGain && (view.currentCost !== 0 || !keys.has('skill_trigger_garr_event')
    || (ps._botCommandAudit?.round === m.round && ps._botCommandAudit.uses.includes(view.effectId)))) return false;
  const mark = ['skill_mark_char_inst_tag', 'skill_mark_pos_grow_use_cnt', 'skill_add_pos_effect_enemy',
    'skill_mark_shop_equip_tag', 'skill_layer_limit_grow_round', 'skill_garr_event_extra_exec'].some(k => keys.has(k));
  if (mark !== battleMarks) return false;
  // [ASSUMED] A life transfer requires a confirmed purchase.
  if (keys.has('skill_drop_hp_to_low_gain_coin') && !lifeFundedPurchase) return false;
  const sellForLayers = keys.has('skill_sell_char_bond_layer');
  if (sellForLayers && (!ps._botBenchLayerCommand || view.currentCost > 0
    || !Object.values(ps.bonds).some(bond => bond.active))) return false;
  if (keys.has('skill_next_equip_buy_discount') && ps.funds < view.currentCost + 1) return false;
  // [ASSUMED] A board-based special refresh needs a deployed recruit to
  // copy and enough coins left to buy a result. Save its limited use until then.
  if (ps._botBoardRefreshCommand && keys.has('skill_refresh_shop_board_char')) {
    const gd = ps.gd || m.gd;
    const budget = ps.funds - view.currentCost - fundsReserve(m, ps);
    const viable = [...ps.board.values()].some(piece => {
      if (piece.kind !== 'chess' || gd.isGolden(piece.id)) return false;
      const id = gd.baseIdOf(piece.id);
      return gd.tierOf(id) <= ps.shop.level
        && ps.priceOf({ kind: 'chess', id, basePrice: gd.chessPrice(id) }) <= budget;
    });
    if (!viable) return false;
  }
  if (ps._botFunctionalCommands && keys.has('skill_gain_all_shop_char')) {
    const offers = ps.shop.slots.filter(slot => slot?.kind === 'chess' && !slot.sold);
    if (offers.length > countFree(ps.hand)) return false;
    const ctx = context(m, ps);
    let useful = offers.filter(slot => ps.completesChessMerge(slot.id)
      || (!ctx.owned.bases.has(ps.gd.baseIdOf(slot.id)) && buyScore(m, ps, slot.id, ctx) > ps.priceOf(slot)));
    if (timing?.bundleFit) {
      const gd = ps.gd || m.gd;
      const current = chooseLineup(m, ps, ctx);
      const count = ps.bonds[ctx.focus]?.count || 0;
      const nextTier = gd.bond(ctx.focus)?.thresholds?.find(threshold => threshold > count);
      useful = useful.filter(slot => {
        if (ps.completesChessMerge(slot.id)) return true;
        if (current.set.length < ps.deployCap || lineupGain(m, ps, slot.id, ctx, current) >= 4) return true;
        return nextTier === count + 1 && gd.chess(slot.id)?.bonds?.includes(ctx.focus)
          && naturalBondPurchase(m, ps, gd.baseIdOf(slot.id), ctx);
      });
      if (useful.reduce((sum, slot) => sum + ps.priceOf(slot), 0) <= view.currentCost) return false;
    }
    const value = useful.reduce((sum, slot) => sum + ps.priceOf(slot) + (ps.completesChessMerge(slot.id) ? 3 : 0), 0);
    if (!useful.length || value < view.currentCost) return false;
    if (timing?.bundle) {
      const lastShop = m.round >= ps.gd.bossRound && view.currentCost === 0;
      const levelFunds = plannedLevelFunds(m, ps);
      const delaysLevel = levelFunds > 0 && ps.funds >= levelFunds && ps.funds - view.currentCost < levelFunds;
      if (delaysLevel && !useful.some(slot => ps.completesChessMerge(slot.id))) return false;
      const bundle = useful.length >= 2 && value > view.currentCost;
      const discount = useful.some(slot => ps.priceOf(slot) > view.currentCost);
      if (timing.fullPriceBundle && view.currentCost === view.baseCost && useful.length < 3) return false;
      if (!lastShop && !bundle && !discount) return false;
    }
  }
  if (ps._botDiscountRecruitCommand && m.round <= 6
    && (keys.has('skill_cost_round_grow_reset_on_use') || keys.has('skill_cost_reduce_on_buy_bond'))) {
    const recruit = skill.buffs.find(buff => buff.key === 'skill_gain_bond_char');
    const count = recruit && (paramsOf(recruit).count ?? 1);
    if (count && view.currentCost > count * ps.shop.level) {
      // [ASSUMED] Let a recruit command become cheaper if paying for it now
      // would displace an affordable, useful card already in the shop.
      const offer = bestVisiblePurchase(m, ps);
      const budget = ps.funds - view.currentCost - fundsReserve(m, ps);
      if (offer?.score >= 8 && offer.price < view.currentCost && offer.price > budget) return false;
    }
  }
  if (ps._botCommandPlan && view.currentCost > 0) {
    // [ASSUMED] Guaranteed merges and the R2 level decision get first use of the funds,
    // unless this command itself supplies funds or upgrades a deployed operator.
    const immediateGain = keys.has('skill_gain_gold_cd_by_gold') || keys.has('skill_upgrade_char');
    const after = ps.funds - view.currentCost;
    const merge = ps.shop.slots.some(s => s?.kind === 'chess' && !s.sold && ps.completesChessMerge(s.id)
      && ps.priceOf(s) <= ps.funds && ps.priceOf(s) > after);
    const level = !battleMarks && m.round === 2 && m.wave && ps.shop.level < 2 && ps.allChess().length >= 2
      && ps.shop.upgradePrice <= ps.funds && ps.shop.upgradePrice > after;
    if (!immediateGain && (merge || level)) return false;
  }
  let target = view.targets[0];
  if (timeLimited) {
    target = (promotion && (timing.earlyPromotion || timing.previewPromotionTarget) && previewedPromotion)
      || (copy && timing.previewPair && previewedCopy)
      || timedCommandTarget(m, ps, view, promotion);
    if (!target) return false;
  } else if (sellForLayers) {
    const gd = ps.gd || m.gd;
    const ctx = context(m, ps);
    const deployed = new Set(chooseLineup(m, ps, ctx).set.map(piece => piece.uid));
    const candidates = view.targets.map(t => ps.find(t.uid)).filter(loc => {
      if (loc?.area !== 'hand') return false;
      const piece = loc.piece;
      const base = gd.baseIdOf(piece.id);
      if (gd.isGolden(piece.id) || deployed.has(piece.uid) || ctx.keep.has(base) || (ctx.copies.get(base) || 0) > 1
        || piece.items?.length || planProtected(m, ps, piece) || pagerKeeps(m, ps, piece)) return false;
      return !pieceBonds(gd, piece, m.rules).some(id => gd.bond(id)?.countMode === 'BOARD_AND_DECK');
    });
    const best = candidates.sort((a, b) => gd.tierOf(b.piece.id) - gd.tierOf(a.piece.id)
      || a.piece.uid - b.piece.uid)[0];
    if (!best) return false;
    target = { uid: best.piece.uid };
  } else if (ps._botDeferGainCommand && keys.has('skill_trigger_garr_event')
    && (afterShopping || !ps._botKeepInitialGainCommand)) {
    const effect = skill.buffs.find(buff => buff.key === 'skill_trigger_garr_event');
    target = visibleGainTarget(m, ps, view, paramsOf(effect).event, afterShopping);
    if (!target) return false;
  } else if (view.targetType === 'COMMON_CHESS') {
    const activeLayers = ps._botAuditedCommandTargets && keys.has('skill_act_bond_grow_garr_cnt');
    const activeCount = t => {
      const piece = ps.find(t.uid)?.piece;
      return piece ? pieceBonds(ps.gd, piece, m.rules).filter(id => ps.bonds[id]?.active).length : 0;
    };
    const candidates = activeLayers ? view.targets.filter(t => activeCount(t) > 0) : view.targets;
    if (!candidates.length) return false;
    const transform = keys.has('skill_transform_char_up_tier') || keys.has('skill_remove_gain_bond_char');
    const score = t => {
      const p = ps.find(t.uid)?.piece;
      return p ? (activeLayers ? activeCount(t) * 1000 : 0)
        + ps.gd.tierOf(p.id) * 10 + (p.items?.length || 0) + ([...ps.board.values()].includes(p) ? 100 : 0) : 0;
    };
    target = [...candidates].sort((a, b) => transform ? score(a) - score(b) : score(b) - score(a))[0];
    const traitCommand = ps._botFunctionalCommands && skill.buffs.find(row => row.key === 'skill_trigger_garr_event'
      || (ps._botCommandTraitValue && row.key === 'skill_garr_event_extra_exec'));
    if (traitCommand) {
      const event = paramsOf(traitCommand).event;
      const gd = ps.gd || m.gd;
      const value = candidate => {
        const piece = ps.find(candidate.uid)?.piece;
        const rec = gd.chess(piece?.id);
        return (rec?.garrisonIds || []).map(id => gd.garrison(id))
          .filter(garrison => garrison?.eventType === event)
          .reduce((sum, garrison) => {
            if (ps._botCommandTraitValue) {
              // Published prep trait keys use uppercase names. Distinguish
              // new equipment or refreshes from gains triggered by refreshing.
              if (/^SERVER_(?:GAIN_(?:EQUIP|FREE_REFRESH|SPECIAL_REFRESH)|POOL_(?:EQUIP|CHAR)|(?:ONCE_)?GOLD)/.test(garrison.effectKey)) return sum + 10;
              if (/^SERVER_(?:ADD_.*BOND|GAIN_BOND_LAYER)/.test(garrison.effectKey)) return sum + 5;
              return sum + 1;
            }
            if (/coin|gold|refresh|gain.*(?:chess|char|item)/.test(garrison.effectKey)) return sum + 10;
            if (/layer/.test(garrison.effectKey)) return sum + 5;
            return sum + 1;
          }, 0);
      };
      target = view.targets.map(candidate => ({ candidate, value: value(candidate) }))
        .sort((a, b) => b.value - a.value || a.candidate.uid - b.candidate.uid)[0].candidate;
    }
    if (ps._botFunctionalCommands && keys.has('skill_transform_char_up_tier')) {
      const ctx = context(m, ps);
      const lineup = new Set(chooseLineup(m, ps, ctx).set.map(piece => piece.uid));
      const needsFill = ps.allChess().length <= ps.deployCap;
      const spareMaterial = ps._botSafeTierTransform === 'spare';
      const candidates = view.targets.map(candidate => ps.find(candidate.uid)?.piece)
        .filter(piece => piece && (!lineup.has(piece.uid) || needsFill)
          && !piece.items?.length && !ps.gd.isGolden(piece.id) && ps.gd.tierOf(piece.id) < 6
          && (!ps._botSafeTierTransform || spareMaterial || safeTierTransformMaterial(m, ps, piece, ctx)));
      candidates.sort((a, b) => ps.gd.tierOf(b.id) - ps.gd.tierOf(a.id)
        || pieceValue(m, ps, a, ctx) - pieceValue(m, ps, b, ctx) || a.uid - b.uid);
      if (!candidates.length) return false;
      let material = candidates[0];
      if (spareMaterial && !safeTierTransformMaterial(m, ps, material, ctx)) {
        const minimum = ps.gd.tierOf(material.id) - 1;
        const spare = candidates.find(piece => ps.gd.tierOf(piece.id) >= minimum && safeTierTransformMaterial(m, ps, piece, ctx));
        if (spare) material = spare;
        else if (!afterShopping || !safeTierTransformMaterial(m, ps, material, ctx, true)) return false;
      }
      // [ASSUMED] Give visible higher-tier legal recruits their ordinary
      // shopping opportunity before transforming a weaker piece.
      if ((ps._botSafeTierTransform || ps._botHiddenTierTransformRetry) && !afterShopping && ps.shop.slots.some(slot =>
        slot?.kind === 'chess' && !slot.sold && !ps.gd.isGolden(slot.id)
        && ps.gd.tierOf(slot.id) > ps.gd.tierOf(material.id) && ps.gd.tierOf(slot.id) < 6
        && ps.priceOf(slot) <= ps.funds - fundsReserve(m, ps)
        && !ctx.owned.bases.has(ps.gd.baseIdOf(slot.id)) && buyScore(m, ps, slot.id, ctx) > ps.priceOf(slot))) return false;
      target = { uid: material.uid };
    }
  }
  if (ps._botReservePromotion && m.round <= 4 && view.availType === 'ALL_LIMIT' && keys.has('skill_upgrade_char')) {
    const piece = ps.find(target.uid)?.piece;
    const previous = m.lastResults.get(ps.playerId);
    const clean = !ps._botPreviewPromotionReserve || (ps._botPromotionForecast?.round === m.round && ps._botPromotionForecast.clean);
    // [ASSUMED] A clean opening field can wait for a stronger recipient
    // before using this once-per-match promotion.
    if (piece && ps.gd.tierOf(piece.id) < 3 && previous?.perfect === true && clean) return false;
  }
  if (keys.has('skill_add_pos_effect_enemy') && view.targetType === 'MAP_TILE') {
    // [ASSUMED] First legal tile in the existing scan order that is off this round's enemy routes
    // (ground and fly). Every tile on a route, or no route model: keep the first target.
    let path = null;
    try {
      path = new Set();
      for (const route of fieldModel(m, ps).routes || []) for (const k of route.tiles || []) path.add(k);
    } catch { path = null; }
    if (path && path.size) {
      const off = view.targets.find((t) => Number.isInteger(t.row) && Number.isInteger(t.col) && !path.has(tileKey(t.row, t.col)));
      if (off) target = off;
      else if (requireSafeTreasure) return false;
    } else if (requireSafeTreasure) return false;
  }
  const useCoveredTiles = ps._botCoveredFearTiles && m.wave && view.currentCost === 0 && view.targetType === 'MAP_TILE'
    && keys.has('skill_mark_pos_grow_use_cnt') && m.nextEnemiesFor(ps).length;
  const targets = useCoveredTiles ? fearMarkTargets(m, ps, view).slice(0, view.usesLeft ?? 1) : [target];
  let used = false;
  for (const choice of targets) {
    const traceGain = ps._botDeferGainCommand && keys.has('skill_trigger_garr_event');
    const traceTransform = ps._botSafeTierTransform && keys.has('skill_transform_char_up_tier');
    const piece = timeLimited || traceGain || traceTransform ? ps.find(choice.uid)?.piece : null;
    const copyingPair = !!piece && copy && timing?.dualCopy && m.round >= 6;
    const beforeCopy = copyingPair ? new Set(ps.allChess().map(card => card.uid)) : null;
    const cast = (piece || (timing?.bundle && keys.has('skill_gain_all_shop_char'))) ? {
      effectId: view.effectId, cost: view.currentCost,
      ...(piece ? { target: piece.id, items: (piece.items || []).map(item => item.id) }
        : { shop: ps.shop.slots.filter(slot => slot?.kind === 'chess' && !slot.sold).map(slot => slot.id) }),
      ...(traceGain && { afterShopping }),
      ...(traceTransform && piece && { afterShopping, targetTier: ps.gd.tierOf(piece.id) }),
    } : null;
    if (!ps.useCommand(view.effectId, choice).ok) continue;
    used = true;
    if (copyingPair) {
      const clone = ps.allChess().find(card => card.id === piece.id && !beforeCopy.has(card.uid));
      if (clone) {
        ps._botEquippedCopyPair = { round: m.round, source: piece.uid, copy: clone.uid };
        if (cast) cast.pair = [piece.uid, clone.uid];
      }
    }
    if (ps._botCommandPlan) {
      const audit = ps._botCommandAudit?.round === m.round ? ps._botCommandAudit : { round: m.round, picks: [], uses: [] };
      audit.uses.push(view.effectId);
      if (cast) (audit.casts ||= []).push(cast);
      ps._botCommandAudit = audit;
    }
  }
  return used;
}

function safeTierTransformMaterial(m, ps, piece, ctx, lateFallback = false) {
  const base = ps.gd.baseIdOf(piece.id);
  if (planProtected(m, ps, piece)) return false;
  if ((ctx.copies.get(base) || 0) >= 2 && (!lateFallback || ps.shop.slots.some(slot =>
    slot?.kind === 'chess' && !slot.sold && ps.gd.baseIdOf(slot.id) === base
    && ps.completesChessMerge(slot.id)
    && (ps.shop.frozen || ps.priceOf(slot) <= ps.funds - fundsReserve(m, ps))))) return false;
  return !pieceBonds(ps.gd, piece, m.rules).some(id => {
    if (id === ctx.lockedCore && !lateFallback) return true;
    const current = ps.bonds[id];
    if (!current?.active) return false;
    const threshold = ps.gd.bond(id)?.thresholds?.[current.tier - 1];
    return current.count <= threshold
      && (ps.find(piece.uid)?.area === 'board' || ps.gd.bond(id)?.countMode === 'BOARD_AND_DECK');
  });
}
