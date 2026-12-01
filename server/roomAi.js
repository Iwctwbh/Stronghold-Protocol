import { ERR } from '../shared/constants.js';
import { AI_BUILD_LIMIT, ROOM_BOTS, LOG_INTERVALS, DEFAULT_LOG_INTERVAL } from '../shared/roomAi.js';

const ok = Object.freeze({ ok: true });
const fail = error => ({ error });

export function newRoomAiConfig() {
  return { strategies: {}, packages: new Map(), assignments: new Map(), forecast: true, interval: DEFAULT_LOG_INTERVAL };
}

function member(room, playerId) {
  const seat = room.seatOf(playerId) || room.spectatorOf(playerId);
  return seat?.connected && !seat.isBot && !seat.left ? seat : null;
}

export function roomAiView(room) {
  const { strategies, packages, assignments, forecast, interval } = room.botConfig;
  const available = Array.from(packages).flatMap(([playerId, builds]) => {
    const owner = member(room, playerId);
    return owner ? Array.from(builds.values(), bundle => ({ ...bundle, playerId, operator: owner.name })) : [];
  }).filter(bundle => bundle.gameVersion === room.version);
  const current = [...assignments].filter(([, assignment]) => available.some(bundle => bundle.playerId === assignment.playerId && bundle.build === assignment.build));
  return { strategies, forecast, interval, assignments: Object.fromEntries(current), packages: available };
}

export function matchAiOptions(room) {
  if (room.mode !== 'coop') return {};
  const cfg = room.botConfig;
  const assigned = [];
  for (const [seat, assignment] of cfg.assignments) {
    const bundle = cfg.packages.get(assignment.playerId)?.get(assignment.build);
    if (assignment.accepted && room.seats[seat]?.isBot && member(room, assignment.playerId) && bundle?.gameVersion === room.version) {
      assigned.push({ ...assignment, seat, bundle });
    }
  }
  const controllers = room.onlyBots()
    ? [room.hostId, ...room.spectators.filter(s => s.connected && s.playerId !== room.hostId).map(s => s.playerId)].slice(0, 2)
    : null;
  return { ...(assigned.length && { browserBots: assigned }), ...(controllers && { roundControllers: controllers }),
    ...(Object.keys(cfg.strategies).length && { botStrategySeats: cfg.strategies }),
    botForecast: cfg.forecast, botLogInterval: cfg.interval };
}

export function roomAiRequest(room, playerId, request) {
  if (!room) return fail(ERR.NOT_IN_ROOM);
  if (room.mode !== 'coop' || room.test) return fail(ERR.BAD_TARGET);
  if (room.match) return fail(ERR.ROOM_STARTED);
  const cfg = room.botConfig;
  const { t, seat, build } = request;
  if (t === 'room.aiRegister') {
    if (!member(room, playerId) || request.gameVersion !== room.version) return fail(ERR.BAD_TARGET);
    const builds = cfg.packages.get(playerId) ?? new Map();
    if (!builds.has(build) && builds.size >= AI_BUILD_LIMIT) return fail(ERR.RATE);
    const { id, name, version, gameVersion } = request;
    builds.set(build, { id, name, version, gameVersion, build });
    cfg.packages.set(playerId, builds);
    return ok;
  }
  if (t === 'room.aiAccept') {
    const pending = cfg.assignments.get(seat);
    if (pending?.playerId !== playerId || pending.build !== build || !member(room, playerId)
      || !room.seats[seat]?.isBot || cfg.packages.get(playerId)?.get(build)?.gameVersion !== room.version) return fail(ERR.BAD_TARGET);
    pending.accepted = true;
    return ok;
  }
  if (room.hostId !== playerId) return fail(ERR.NOT_HOST);
  if (t === 'room.setBotForecast') { cfg.forecast = request.on; return ok; }
  if (t === 'room.setBotOpInterval') {
    if (!LOG_INTERVALS.includes(request.ms)) return fail(ERR.BAD_TARGET);
    cfg.interval = request.ms;
    return ok;
  }
  if (!room.seats[seat]?.isBot) return fail(ERR.BAD_TARGET);
  if (t === 'room.setBotStrategy') {
    if (!ROOM_BOTS.includes(request.strategy)) return fail(ERR.BAD_TARGET);
    cfg.assignments.delete(seat);
    if (request.strategy === 'default') delete cfg.strategies[seat];
    else cfg.strategies[seat] = request.strategy;
  } else if (t === 'room.aiAssign') {
    const delegate = request.playerId;
    if (delegate === null) cfg.assignments.delete(seat);
    else {
      if (!member(room, delegate) || cfg.packages.get(delegate)?.get(build)?.gameVersion !== room.version) return fail(ERR.BAD_TARGET);
      cfg.assignments.set(seat, { playerId: delegate, build, accepted: delegate === playerId });
    }
  }
  return ok;
}
