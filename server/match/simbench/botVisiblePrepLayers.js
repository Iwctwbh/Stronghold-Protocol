// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { layerGainRoom } from '../../../shared/constants.js';
import { HANDLERS } from '../../sim/content/garrisons/meta.js';
import { boardOrder, pieceDir } from '../board.js';
import { pieceBonds } from '../bondsMeta.js';

// Project deterministic layer effects and a modeled change to an owned
// card's sale price. These handlers have no live dispatcher or match RNG.
const LAYER_EFFECTS = new Set([
  'SERVER_ADD_BOND',
  'SERVER_ADD_BOND_CHESS_ALL',
  'SERVER_ADD_BOND_METHOD',
  'SERVER_ADD_MULTIPLE_BOND',
  'SERVER_ADD_BOND_ACTIVATED_MOST_LAYER',
  'SERVER_ADD_ACT_BOND_DIFF_LV_MOST_LAYER',
  'SERVER_ADD_BOND_IN_HAND',
  'SERVER_ADD_BOND_POSITION',
  'SERVER_ADD_BOND_FRONT_ALL_LAYER',
  'SERVER_ADD_BOND_BOARD_SELL_PRICE',
  'SERVER_ADD_BOND_POSITION_COUNT_SELL_PRICE',
  'SERVER_ADD_BOND_BOARD_EQUIP_CHAR',
  'SERVER_ADD_BOND_ROUND_COIN_COST',
  'SERVER_ADD_REFRESH_CNT_MULTIPLIER_BOND_LAYER',
  'SERVER_FRONT_SAME_EFFECT_PREP_FIN',
]);

function layerLetter(gd, item) {
  const record = gd.item(item.id);
  if (record?.buffs?.[0]?.key !== 'prep_end_act_bond') return 0;
  const count = record.params?.count;
  return Number.isFinite(count) ? Math.max(1, Math.trunc(count)) : 1;
}

function prepLayerMarks(player, round) {
  return (player.commandMarks || []).filter(mark =>
    mark.round === round && !mark.prepApplied && mark.count > 0
    && (mark.event === 'SERVER_PREP_FIN' || mark.event === 'SERVER_PREP_START'));
}

export function hasVisiblePrepExtras(player, round) {
  return prepLayerMarks(player, round).length > 0
    || [...player.board.values(), ...player.hand, ...player.temp].some(piece =>
      piece?.kind === 'chess' && piece.items?.some(item => layerLetter(player.gd, item)));
}

export function projectedTierBandLayers(board, amount, tierOf, bondsOf, guaranteed = false) {
  const tiers = new Map();
  for (const piece of board) {
    if (piece.kind !== 'chess') continue;
    const tier = tierOf(piece.id);
    const members = tiers.get(tier) ?? [];
    members.push(piece);
    tiers.set(tier, members);
  }
  const projected = new Map();
  for (const members of tiers.values()) {
    if (guaranteed) {
      // A bond shared by every card in this tier is gained for any draw.
      const common = new Set(bondsOf(members[0]));
      for (const piece of members.slice(1)) {
        const bonds = bondsOf(piece);
        for (const id of common) if (!bonds.includes(id)) common.delete(id);
      }
      for (const id of common) projected.set(id, (projected.get(id) || 0) + amount);
    } else {
      const share = amount / members.length;
      for (const piece of members) for (const id of bondsOf(piece)) {
        projected.set(id, (projected.get(id) || 0) + share);
      }
    }
  }
  return projected;
}

export function applyVisiblePrepLayers(player, rules, {
  tierBandLayers = 0, includeBondGains = false, guaranteedTierBandLayers = false, extrasRound = null,
  projectSellPrices = false,
} = {}) {
  const gd = player.gd;
  const board = boardOrder(player.board).map(({ r, c, piece }) => ({
    ...piece, row: r, col: c, dir: pieceDir(piece), area: 'board',
  }));
  const hand = player.hand.filter(Boolean).map(piece => ({ ...piece, area: 'hand' }));
  const temp = extrasRound == null ? [] : player.temp.filter(piece => piece?.kind === 'chess')
    .map(piece => ({ ...piece, area: 'temp' }));
  const owned = new Map([...board, ...hand].map(piece => [piece.uid, piece]));
  for (const piece of temp) owned.set(piece.uid, piece);
  const ctx = {
    gd,
    data: gd.raw,
    board: () => board,
    hand: () => hand,
    piece: uid => owned.get(uid) || null,
    chessRecord: id => gd.chess(id),
    pieceBonds: (uid, fallback) => pieceBonds(gd, owned.get(uid) || fallback, rules),
    sellPrice: uid => player.sellPriceOf(owned.get(uid)),
    shopLevel: () => player.shop.level,
    roundStats: () => ({ ...player.round }),
    layers: id => player.bonds[id]?.layers || 0,
    bondActive: id => Boolean(player.bonds[id]?.active),
    addLayers(id, amount, { requireActive = false } = {}) {
      const bond = player.bonds[id];
      if (!bond || (requireActive && !bond.active)) return 0;
      const added = layerGainRoom(bond.layers, Math.floor(amount));
      bond.layers += added;
      return added;
    },
  };

  if (tierBandLayers > 0) {
    // The public effect draws one board operator per tier with equal odds.
    // Forecast only its expected layers, with no access to the battle draw.
    const expected = projectedTierBandLayers(board, tierBandLayers, id => gd.tierOf(id),
      piece => ctx.pieceBonds(piece.uid, piece), guaranteedTierBandLayers);
    for (const [id, amount] of expected) ctx.addLayers(id, amount, { requireActive: true });
  }

  if (extrasRound != null) {
    for (const mark of prepLayerMarks(player, extrasRound)) {
      const piece = owned.get(mark.uid);
      for (let i = 0; i < mark.count; i++) run(piece, piece, 0, mark.event);
    }
  }

  if (includeBondGains && player.bonds.deputShip?.active) {
    const buff = gd.bond('deputShip')?.buffs?.find(row => row.key === 'bond_activated_add_layer');
    const normal = Number(buff?.bb?.layer) || 0;
    const extra = Number(buff?.bb?.more_layer);
    const amount = player.bonds.deputShip.tier >= 2 && Number.isFinite(extra) ? extra : normal;
    if (amount > 0) {
      for (const id of Object.keys(player.bonds)) ctx.addLayers(id, amount, { requireActive: true });
    }
  }

  function run(piece, source, depth, event = 'SERVER_PREP_FIN') {
    if (piece?.kind !== 'chess' || source?.kind !== 'chess' || depth >= 8) return 0;
    let count = 0;
    for (const gid of gd.chess(piece.id)?.garrisonIds || []) {
      const garrison = gd.garrison(gid);
      if (garrison?.eventType !== event) continue;
      const updatesPrice = projectSellPrices && garrison.effectKey === 'SERVER_SELF_SELL_PRICE_DELTA';
      if (!updatesPrice && !LAYER_EFFECTS.has(garrison.effectKey)) continue;
      if (source.area !== 'board' && garrison.bbStr?.conditionkey === 'character_target_inboard') continue;
      if (updatesPrice) source.meta = { ...source.meta };
      HANDLERS[garrison.effectKey].run({
        ...ctx,
        source: { piece: source, where: source.area, garrison, garrisonId: gid, bb: garrison.bb || {}, bbStr: garrison.bbStr || {} },
        triggerGarrisons: (uid, event, { asUid } = {}) => event === 'SERVER_PREP_FIN'
          ? run(owned.get(uid), owned.get(asUid ?? uid), depth + 1) : 0,
      });
      count++;
    }
    return count;
  }

  for (const piece of [...board, ...hand]) run(piece, piece, 0);
  if (extrasRound == null) return;
  for (const holder of [...board, ...hand, ...temp]) {
    if (holder.kind !== 'chess') continue;
    for (const item of holder.items || []) {
      const amount = layerLetter(gd, item);
      if (amount > 0) for (const id of ctx.pieceBonds(holder.uid)) ctx.addLayers(id, amount, { requireActive: true });
    }
  }
}
