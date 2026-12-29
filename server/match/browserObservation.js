import { C2S, DIRS, validateC2S } from '../../shared/protocol.js';
import { AI_API } from '../../shared/roomAi.js';
import { DEFAULT_VERSION } from '../../shared/versions.js';
import { bountyCard } from './choices.js';

export const verbs = {
  briefing: ['g.bondGroup'],
  loadout: ['g.aiLoadout'],
  recruit: ['g.diyBring'],
  band: ['g.band', 'g.bandSkip', 'g.bandFocus'],
  card: ['g.choice'],
  offer: ['g.offer', 'g.offerRefresh'],
  prep: ['g.buy', 'g.sell', 'g.move', 'g.refresh', 'g.freeze', 'g.levelUp', 'g.equip', 'g.unequip', 'g.art',
    'g.destroy', 'g.reward', 'g.choice', 'g.command', 'g.commandChoice', 'g.ready'],
};
// Explicit allowlists keep new engine fields private until reviewed for the bot contract.
const publicFields = 'phase round modeId difficulty stageId factions disabledBonds drawnDisabledBonds bannedChess bondDraw bossId bossRound hiddenRound bossPairs players draft sp teamLp uniteResult setupRevision bondChoice diyCheck lastRound'.split(' ');
const seatFields = 'playerId seat lp ready funds bandId command commandDraft canReady personalChoice shop hand temp stashCount board prepMapChars deployCap deployCount bonds effects nextEnemies loadout ops standIns diy diyBanned diyBring bossMate stats'.split(' ');
const pick = (value, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));

export function observation(m, window, feedback, battle) {
  const { bot, decision, request, id, until, remaining, bundle } = window;
  const kind = decision.kind;
  const pub = m.publicView({ includeJournal: false });
  const own = pick(bot.privateView(), seatFields);
  const state = pick(pub, publicFields);
  if (pub.hiddenRound != null && pub.round >= pub.hiddenRound && pub.hiddenBossId) state.hiddenBossId = pub.hiddenBossId;
  if (Array.isArray(pub.offers)) state.offers = pub.offers.map(offer => ({
    ...offer, seats: offer.seats.filter(s => s.playerId === bot.playerId),
  }));
  const context = { kind, window: id, match: m.roomCode + ':' + (m.opts.matchNo ?? 1), gameVersion: m.gd.config.version?.id ?? DEFAULT_VERSION, actions: verbs[kind],
    // Infinity would become null on the wire. Older strategies expect a numeric budget.
    ...(until === Infinity ? { untimed: true, budgetMs: 0x7fffffff } : { budgetMs: Math.max(0, until - m.sched.now()) }),
    remaining, forecastEnabled: m.opts.botForecast !== false, operationIntervalMs: 0 };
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

export function commandAllowed(decision, action) {
  const { kind } = decision;
  const allowed = action && verbs[kind]?.includes(action.t) && validateC2S(action) === null
    && Object.keys(action).every(key => key === 't' || (key !== '$optional' && Object.hasOwn(C2S[action.t], key)))
    && (action.t !== 'g.ready' || action.ready === true);
  if (!allowed) return false;
  if (kind === 'offer') return decision.key === 'offer:' + action.seq;
  if (action.t !== 'g.move') return true;
  const to = action.to;
  const keys = to.area === 'board' ? ['area', 'row', 'col', 'dir'] : ['area', 'idx'];
  return Object.keys(to).every(key => keys.includes(key)) && (!Object.hasOwn(to, 'dir') || DIRS.includes(to.dir));
}

export function battleReport(round, event) {
  const r = event.result;
  return {
    round, killed: r.killed, total: r.total, lpLoss: event.lpLoss, perfect: r.perfect,
    ...(event.battle && { cleared: event.battle.reason === 'cleared', time: event.battle.time }),
    leaked: (r.leaked ?? []).map(e => pick(e, ['enemyKey', 'counted', 'fly', 'lpr'])),
    units: (r.unitStats ?? []).filter(u => u.kind === 'op').map(u => ({
      id: u.defId, ...pick(u, ['uid', 'dmg', 'heal', 'taken', 'kills']),
    })),
  };
}
