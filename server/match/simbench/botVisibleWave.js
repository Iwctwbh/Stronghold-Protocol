// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { GEO } from '../../../shared/constants.js';
import { mirrorDir } from '../../sim/dir.js';
import { deriveSeed } from '../../sim/rng.js';
import { attachLpMeter } from '../../sim/spec.js';
import { AMEDIC_BAND } from '../../sim/content/bands/battle.js';
import { registerSupportMeta } from '../../sim/content/support/meta.js';
import { bondSnapshot, pieceBonds } from '../bondsMeta.js';
import { commandSkill } from '../bandCommands.js';
import { boardTileOf, BOSS_MIRROR_COL, tileKey } from '../board.js';
import { bossPoolHp, SharedBossPool } from '../finalAssault.js';
import { previewPlayer } from '../preview.js';
import { applyVisiblePrepLayers, hasVisiblePrepExtras } from './botVisiblePrepLayers.js';
import { gateOf, placeholderMap, replacedCount, roundMods, routeByMotion, scaleFor, withBounties } from '../waves.js';

let writeContentInfo;
registerSupportMeta({ global(_key, handler) { writeContentInfo = handler.onBattleStart; } });

function visibleContentInfo(m, player, input, kind = 'normal') {
  const mates = m.alivePlayers().filter(p => p.playerId !== player.playerId)
    .map(p => ({ playerId: p.playerId, bandId: () => p.bandId }));
  const owned = new Map(player.hand.filter(Boolean).map(piece => [piece.uid, piece]));
  writeContentInfo({
    round: m.round,
    bandId: () => player.bandId,
    hand: () => player.hand,
    funds: () => player.funds,
    shopLevel: () => player.shop.level,
    roundStats: () => player.round,
    chessRecord: id => player.gd.chess(id),
    pieceBonds: uid => pieceBonds(player.gd, owned.get(uid), m.rules),
    teammates: () => mates,
    // The retained grant is visible as the reserve medic in preparation.
    teamMedicGranted: () => m.teamMedicGranted(),
  }, { kind, input });
}

// The enemy preview includes both halves, ordered by spawn time. Match public
// template entries once each before the layout model filters to the player's half.
function previewRoutes(template, rows, group, gd = null) {
  const routes = template?.routes || [];
  const actions = template?.spawns || [];
  const placeholders = gd && placeholderMap(gd);
  const used = new Set();
  return rows.map(row => {
    if (row.tag === 'bounty') return { route: routeByMotion(routes, row.fly, group?.side) };
    let best = null;
    for (const [index, action] of actions.entries()) {
      if (used.has(index) || action.tag === 'part' || !!row.boss !== (action.tag === 'boss')) continue;
      if (Math.abs((Number(action.time) || 0) - row.t) > 1e-6) continue;
      const route = routes[action.routeIndex];
      if (!route) continue;
      const startMatches = row.start?.[0] === route.start?.[0] && row.start?.[1] === route.start?.[1];
      const gateMatches = gateOf(route.start, !!group) === row.gate;
      const motionMatches = (route.motion === 'FLY') === row.fly;
      const key = action.key ?? action.enemyKey;
      const keyMatches = key === row.enemyKey;
      // Two public rows can share the same gate and arrival time. Match the
      // count after replacing the template enemy, since that is what the drawer shows.
      let expectedCount = action.count;
      if (placeholders?.[key] && !keyMatches) {
        expectedCount = replacedCount(gd, key, expectedCount ?? 1, row.enemyKey);
      }
      const score = 8 * Number(startMatches) + 4 * Number(gateMatches) + 3 * Number(motionMatches)
        + 2 * Number(keyMatches) + Number(expectedCount === row.count);
      if (!best || score > best.score) best = { index, route: action.routeIndex, score };
    }
    if (!best) return { route: routeByMotion(routes, row.fly, group?.side) };
    used.add(best.index);
    return { route: best.route, action: actions[best.index], index: best.index };
  });
}

// Turn the player's own enemy preview into route estimates using the published round
// template. A gate can lead to several routes, so the estimate may differ from the battle.
export function visibleWave(m, ps, group = null, exactRoutes = false) {
  const gd = ps.gd || m.gd;
  const matchReplacement = !group && (ps._botPreciseVisibleWave || exactRoutes);
  const bountyKey = (ps.bounties || []).map(b => `${b.id}:${b.roundsLeft}`).join('|');
  const key = `${m.setupRevision}|${m.round}|${group?.side || 'normal'}|${group?.players.length || 0}|${bountyKey}|${Boolean(matchReplacement)}`;
  if (ps._botVisibleWave?.key === key) return ps._botVisibleWave.wave;
  const rules = gd.roundCfg(m.round);
  const leader = m.round === gd.hiddenRound ? m.hiddenBossId : m.bossId;
  let templateId = group ? rules?.bossTemplates?.[leader] : rules?.template;
  if (group?.players.length === 1 && templateId && !templateId.endsWith('_s') && gd.wave(templateId + '_s')) templateId += '_s';
  const template = templateId && gd.wave(templateId);
  const routes = template?.routes || [];
  const mods = roundMods(scaleFor(gd, m.round));
  const rows = m.nextEnemiesFor(ps);
  const matches = previewRoutes(template, rows, group, matchReplacement ? gd : null);
  const spawns = rows.map(({ enemyKey, count, tag, t }, index) => {
    const { route, action, index: actionIndex } = matches[index];
    const window = (action?.count || 1) * (action?.interval || 0);
    const interval = count <= 1 ? 0 : action ? Math.max(window / count, window * 0.05) : 1;
    return { enemyKey, count, tag, routeIndex: route, time: t, interval, mods,
      ...(action?.unharmful && { countInTotal: false }),
      ...(actionIndex != null && { actionIndex }) };
  });
  const actions = matches.flatMap(({ action, index }, i) => action && index != null ? [{
    index, count: rows[i].count, valid: true, server: action.tag !== 'boss' && !action.group,
  }] : []);
  const wave = { templateId, routes, spawns, actions, timeLimit: gd.combatTimeLimit(m.round) };
  ps._botVisibleWave = { key, wave };
  return wave;
}

// V3_1's disclosed two-block requirement rises by one under 非命.
export function publishedBeastBlock(m, enemyKey) {
  return m.gd.config.version?.id === 'act3autochess@V3_1' && enemyKey === 'enemy_2124_dyjsfg'
    ? { initial: 2, overload: 3 } : null;
}

// Rehearse the visible leader and own escorts. The live field has a shared
// leader, so its published route is kept in world coordinates on either side.
export function visibleBossMateInput(m, ps, { onlyReady = false } = {}) {
  const view = m.bossMateView?.(ps);
  if (!view?.units.length) return null;
  const mate = m.alivePlayers().find(player => player.playerId === view.playerId);
  if (!mate || (onlyReady && !mate.ready)) return null;
  return bossInputFromView(ps.gd || m.gd, mate, view, !!ps._botVisibleMateSummons);
}

function bossInputFromView(gd, mate, view, includeSummons) {
  const right = view.side === 'R';
  const board = view.units.filter(unit => unit.area === 'board');
  const owners = new Map();
  if (includeSummons) {
    for (const unit of board) {
      if (unit.kind !== 'op' || unit.standInFor || unit.diy) continue;
      for (const { tokenId } of gd.placeableTokens(unit.defId, unit)) {
        // The public board may show two copies that can place this summon.
        // Use only an owner that can be inferred from the visible loadouts.
        owners.set(tokenId, owners.has(tokenId) ? null : unit.uid);
      }
    }
  }
  const units = board.flatMap(unit => {
    const ownerUid = unit.kind === 'token' ? owners.get(unit.defId) : null;
    if (unit.kind !== 'op' && ownerUid == null) return [];
    const [row, col] = boardTileOf(right ? 'bossR' : 'bossL', unit.y, unit.x);
    const dir = right ? mirrorDir(unit.dir) : unit.dir;
    if (ownerUid != null) return [{ uid: unit.uid, kind: 'token', tokenId: unit.defId, row, col, dir, ownerUid }];
    return [{ uid: unit.uid, kind: 'chess', chessId: unit.defId, row, col, dir,
      items: unit.items || [], itemProgress: unit.itemProgress, skillIndex: unit.skillIndex, moduleId: unit.moduleId,
      standIn: !!unit.standInFor, diy: unit.diy, potential: unit.potential, cultivate: unit.cultivate }];
  });
  if (!units.length) return null;
  return { playerId: view.playerId, seat: mate.seat, side: view.side, colOffset: right ? 8 : 0,
    bandId: mate.bandId, bonds: bondSnapshot(mate.bondsView()), units };
}

export function visibleBossBattleOptions(m, ps, board, timeLimit, mate = null, swaps = [], publicInput = null) {
  if (m.botForecastEnabled === false) return null;
  const group = m.bossGroupOf(ps);
  if (!group || !(timeLimit > 0)) return null;
  const gd = ps.gd || m.gd;
  const wave = visibleWave(m, ps, group);
  const template = gd.wave(wave.templateId);
  const right = group.side === 'R';
  const hidden = m.round === gd.hiddenRound;
  const kind = hidden ? 'hidden' : 'boss';
  const bossId = hidden ? m.hiddenBossId : m.bossId;
  const spawns = wave.spawns.filter(spawn => {
    const route = wave.routes[spawn.routeIndex];
    if (!route) return false;
    return !!mate || spawn.tag === 'boss' || group.players.length === 1 || (route.end[1] > BOSS_MIRROR_COL / 2) === right;
  }).map(spawn => {
    const mods = { ...spawn.mods };
    if (spawn.tag === 'boss') delete mods.hpMul;
    const mateSide = mate && spawn.tag !== 'boss' && (wave.routes[spawn.routeIndex].end[1] > BOSS_MIRROR_COL / 2) !== right;
    return { ...spawn, mods, ownerPlayerId: mateSide ? mate.playerId : ps.playerId };
  });
  const leader = spawns.find(spawn => spawn.tag === 'boss');
  if (!leader) return null;
  let enemyOverrides = template?.overrides;
  const beast = ps._botPublishedBeastHold ? publishedBeastBlock(m, leader.enemyKey) : null;
  if (beast) {
    const old = enemyOverrides?.[leader.enemyKey];
    const talents = old?.talents || gd.enemy(leader.enemyKey)?.talents;
    // The V3_1 rules disclose 2 base plus 1 under 非命. The current
    // rehearsal kit uses an absolute second-phase weight. Set both on this copy.
    enemyOverrides = { ...enemyOverrides, [leader.enemyKey]: { ...old,
      stats: { ...old?.stats, blockCnt: beast.initial },
      talents: { ...talents, bb: { ...talents?.bb, 'Overload.block_volume': beast.overload } },
    } };
  }
  for (const part of template?.spawns || []) {
    if (part.tag !== 'part' || !wave.routes[part.routeIndex]) continue;
    const enemyKey = part.key ?? part.enemyKey;
    if (!gd.enemy(enemyKey)) continue;
    spawns.push({ enemyKey, routeIndex: part.routeIndex, time: part.time || 0, count: part.count || 1,
      interval: part.interval || 0, tag: 'part', countInTotal: false, ownerPlayerId: ps.playerId,
      mods: roundMods(scaleFor(gd, m.round)) });
  }
  let input = publicInput;
  if (!input) {
    const player = previewPlayer(ps, board, swaps);
    applyVisiblePrepLayers(player, m.rules, {
      includeBondGains: !!ps._botBossPrepBondLayers,
      ...(ps._botBossExactPrepDirection && { extrasRound: m.round, projectSellPrices: true }),
    });
    input = player.battleInput({ side: group.side, colOffset: right ? 8 : 0 });
    visibleContentInfo(m, player, input, kind);
  }
  const pool = bossPoolHp(gd, bossId, m.alivePlayers().length);
  const players = !mate ? [input] : right ? [structuredClone(mate), input] : [input, structuredClone(mate)];
  return {
    seed: deriveSeed(0xA11CE, `public-boss:${m.round}:${ps.seat}`),
    kind, bossId, modeId: m.modeId, round: m.round, stageId: m.stageId,
    rect: { ...GEO.BOSS_RECT }, timeLimit, players, spawns, routes: wave.routes,
    sharedBoss: new SharedBossPool(pool), enemyOverrides,
    flags: { layerGainsEnabled: false, ...gd.dp, enemyScale: gd.enemyScale(m.round) },
    fieldId: `public-boss-preview:${ps.playerId}`, waveId: wave.templateId,
  };
}

// [ASSUMED] A ready teammate can be scouted in prep. Reconstruct only
// their displayed army, alliances, band, and bench. Unshown counters stay empty.
function scoutedBossInput(m, ps, player, visible) {
  const view = m.prepFieldMeta(player);
  const gd = player.gd || m.gd;
  const units = view.units.filter(unit => unit.ownerId === visible.playerId);
  const input = bossInputFromView(gd, player, { ...view, units, playerId: visible.playerId }, !!ps._botVisibleMateSummons);
  if (!input) return null;
  const field = view.side === 'R' ? 'bossR' : 'bossL';
  const snapshot = {
    gd, playerId: visible.playerId, bandId: visible.bandId, bonds: structuredClone(input.bonds),
    funds: 0, shop: { level: visible.shopLevel }, round: {}, board: new Map(), hand: [], temp: [],
    sellPriceOf: piece => gd.sellPrice(piece?.id),
  };
  for (const unit of units) {
    if (unit.kind !== 'op') continue;
    const [row, col] = boardTileOf(field, unit.y, unit.x);
    const piece = { uid: unit.uid, id: unit.defId, kind: 'chess', items: (unit.items || []).map(id => ({ id })),
      dir: view.side === 'R' ? mirrorDir(unit.dir || 'RIGHT') : unit.dir };
    if (unit.area === 'board') snapshot.board.set(tileKey(row, col), piece);
    else if (unit.area === 'hand') snapshot.hand[col] = piece;
    else if (unit.area === 'temp') snapshot.temp.push(piece);
  }
  applyVisiblePrepLayers(snapshot, m.rules, { includeBondGains: true, extrasRound: m.round, projectSellPrices: true });
  input.bonds = snapshot.bonds;
  visibleContentInfo(m, snapshot, input, m.round === gd.hiddenRound ? 'hidden' : 'boss');
  return input;
}

// Null denotes a single field. Undefined denotes a second field whose
// current visible formation is incomplete or still being prepared.
export function visibleReadyBossRemainder(m, ps, timeLimit, partner, pendingLimit = 0) {
  const own = m.bossGroupOf(ps);
  if (!own) return undefined;
  const team = m.alivePlayers();
  const others = team.filter(player => !own.players.includes(player.playerId));
  if (!others.length) return null;
  if (others.length > 2 || (own.players.length > 1 && !partner)) return undefined;
  const visible = new Map(m.publicView().players.map(player => [player.playerId, player]));
  const pending = team.filter(player => player !== ps && !visible.get(player.playerId)?.ready);
  if (pending.length > pendingLimit) return undefined;
  if (pending.some(player => m.prepFieldMeta(player).units.filter(unit =>
    unit.ownerId === player.playerId && unit.area === 'board' && unit.kind === 'op').length < 6)) return undefined;
  const left = others.find(player => m.bossGroupOf(player)?.side === 'L');
  if (!left) return undefined;
  const right = others.find(player => player !== left);
  const input = scoutedBossInput(m, ps, left, visible.get(left.playerId));
  const mate = right && scoutedBossInput(m, ps, right, visible.get(right.playerId));
  if (!input || (right && !mate)) return undefined;
  const anchor = Object.assign(Object.create(left), { _botVisibleWave: null });
  const options = visibleBossBattleOptions(m, anchor, null, timeLimit, mate, [], input);
  return options ? { ...options, pendingSeats: pending.length } : undefined;
}

// [ASSUMED] With only one field left, all forecast LP costs belong to this
// preview. Stop counting damage when leaks, leader effects and overtime spend it.
export function limitVisibleBossPreview(battle, pool, lp, overtimeDue) {
  const meter = attachLpMeter(battle);
  return {
    kind: battle.kind,
    get finished() { return battle.finished; },
    step() {
      battle.step();
      if (!battle.finished && pool.hp > 0 && meter.lp + overtimeDue(battle.time) >= lp) battle.forceEnd('forced');
    },
    forceEnd: reason => battle.forceEnd(reason),
    result: () => battle.result(),
  };
}

export function limitVisibleBossTeamPreview(battles, pool, lp, overtimeDue) {
  const meters = battles.map(attachLpMeter);
  const forceEnd = reason => {
    for (const battle of battles) if (!battle.finished) battle.forceEnd(reason);
  };
  const time = () => Math.max(...battles.map(battle => battle.time));
  const forecastLife = () => Math.max(0, lp - meters.reduce((sum, meter) => sum + meter.lp, 0) - overtimeDue(time()));
  return {
    kind: battles[0].kind,
    get finished() { return battles.every(battle => battle.finished); },
    step() {
      for (const battle of battles) if (!battle.finished) battle.step();
      if (pool.hp <= 0) forceEnd('cleared');
      else if (forecastLife() === 0) forceEnd('forced');
    },
    forceEnd,
    result() {
      const results = battles.map(battle => battle.result());
      return {
        time: time(), reason: pool.hp <= 0 ? 'cleared' : results[0].reason, forecastLife: forecastLife(),
        perPlayer: Object.assign({}, ...results.map(result => result.perPlayer)),
        errors: results.reduce((sum, result) => sum + result.errors, 0),
      };
    },
  };
}

// Rehearse an owned formation with the enemy drawer and public stage rules.
// The reference seed is shared by all candidates and independent of the live match.
export function visibleBattleOptions(m, ps, board, swaps = [], trialBounty = null, trialCommand = null, recruitTrial = false, includePreparedLayers = false) {
  if (m.botForecastEnabled === false) return null;
  const recruitPrep = ps._botRecruitPrepProjection
    && (recruitTrial || (ps._botBudget?.round === m.round && !!ps._botBudget.previewPurchase));
  const exactRecruitWave = ps._botRecruitExactWave && recruitPrep;
  const wave = visibleWave(m, ps, null, exactRecruitWave);
  // The drawer is sorted by arrival time. Keep the published template order
  // when later members of different batches arrive on the same tick.
  const ordered = ps._botTemplateSpawnOrder || ps._botTemplateOrderRound === m.round || exactRecruitWave
    ? wave.spawns.slice().sort((a, b) => Number(a.tag === 'bounty') - Number(b.tag === 'bounty')
      || (a.actionIndex ?? Number.MAX_SAFE_INTEGER) - (b.actionIndex ?? Number.MAX_SAFE_INTEGER))
    : wave.spawns;
  // The drawer lists the public base wave and bounty runs separately.
  // Insert the player's own selected bounties into the reconstructed actions.
  const bounties = trialBounty ? [...(ps.bounties || []), { id: 'public-bounty-trial', card: trialBounty }] : ps.bounties;
  const planned = (ps._botSurvivalBountyTiming || trialBounty || exactRecruitWave) && bounties?.length
    ? withBounties(ps.gd || m.gd, m.round, { ...wave, spawns: ordered.filter(s => s.tag !== 'bounty') },
      bounties, ps.playerId)
    : ordered;
  const spawns = planned.filter(s => wave.routes[s.routeIndex]);
  if (!spawns.length) return null;
  const player = previewPlayer(ps, board, swaps);
  if (trialCommand) player.commandMarks = [...(player.commandMarks || []), trialCommand];
  const gateStack = ps._botGateStackRound > 0 && ps._botGateStackRound === m.round;
  const sellPriceLayerTie = ps._botPrepSellPriceTie;
  const measurePrepared = ps._botPreparedLayerTie || includePreparedLayers || gateStack || sellPriceLayerTie;
  const plan = measurePrepared ? ps._botNaturalBonds : null;
  const plannedBonds = plan?.round === m.round ? plan.primary : null;
  const measureLayers = bonds => Object.entries(bonds).reduce((sum, [id, bond]) => {
    if (!bond.active) return sum;
    const target = id === (plannedBonds?.id ?? ps._botFocusId);
    return sum + (target ? 1 : plannedBonds?.boardBonds?.includes(id) ? 0.8 : 0.35) * bond.layers;
  }, 0);
  const previousLayers = measurePrepared ? measureLayers(player.bonds) : null;
  let preparedLayerGain = null;
  if (sellPriceLayerTie) {
    const prepared = Object.assign(Object.create(player), { bonds: structuredClone(player.bonds) });
    applyVisiblePrepLayers(prepared, m.rules, { projectSellPrices: true, includeBondGains: true });
    preparedLayerGain = measureLayers(prepared.bonds) - previousLayers;
  }
  const extrasRound = ps._botVisiblePrepExtras && hasVisiblePrepExtras(player, m.round) ? m.round : null;
  const projectSellPrices = !!ps._botProjectSellPriceLayers;
  let projectedPrep = ps._botSurvivalPrepLayers || recruitPrep || extrasRound != null || projectSellPrices;
  if (projectedPrep) {
    const minimum = recruitPrep ? 0 : ps._botMinVisiblePrepGain || 0;
    const before = minimum > 0 ? structuredClone(player.bonds) : null;
    const buffs = ps._botExpectedPrepBandLayers
      ? commandSkill(player)?.buffs ?? player.gd.band(player.bandId)?.buffs : null;
    const amount = Number(buffs?.find(buff => buff.key === 'prep_finish_char_bond_add_layer')?.bb?.layer) || 0;
    applyVisiblePrepLayers(player, m.rules, { tierBandLayers: amount,
      includeBondGains: !!(ps._botVisiblePrepBondLayers || recruitPrep || extrasRound != null || projectSellPrices),
      guaranteedTierBandLayers: ps._botExpectedPrepBandLayers === 'guaranteed', extrasRound, projectSellPrices });
    if (before) {
      const visibleGain = Object.entries(player.bonds).reduce((sum, [id, bond]) =>
        sum + (bond.active ? bond.layers - (before[id]?.layers || 0) : 0), 0);
      if (visibleGain < minimum) {
        player.bonds = before;
        projectedPrep = false;
      }
    }
  }
  if (previousLayers !== null && preparedLayerGain === null) {
    const prepared = projectedPrep ? player
      : Object.assign(Object.create(player), { bonds: structuredClone(player.bonds) });
    if (prepared !== player) applyVisiblePrepLayers(prepared, m.rules);
    preparedLayerGain = measureLayers(prepared.bonds) - previousLayers;
  }
  const input = player.battleInput({ side: 'L', colOffset: 0 });
  if (ps._botSurvivalPublicContext) visibleContentInfo(m, player, input);
  else if (ps._botVisibleTeamMedic && m.teamMedicGranted()) {
    // A single-seat forecast still receives the team's visible passive grant.
    input.contentInfo = { ...input.contentInfo, matchBands: [...new Set([player.bandId, AMEDIC_BAND].filter(Boolean))] };
  }
  return {
    seed: deriveSeed(0xA11CE, `public-normal:${m.round}`),
    kind: 'normal',
    modeId: m.modeId,
    round: m.round,
    stageId: m.stageId,
    rect: { ...GEO.NORMAL_RECT },
    timeLimit: wave.timeLimit,
    players: [input],
    spawns: spawns.map(s => ({ ...s, mods: { ...s.mods }, ownerPlayerId: ps.playerId })),
    routes: wave.routes,
    flags: { layerGainsEnabled: true, ...(ps.gd || m.gd).dp },
    ...(preparedLayerGain === null ? {} : { preparedLayerGain }),
    fieldId: `public-preview:${ps.playerId}`,
    waveId: wave.templateId,
  };
}
