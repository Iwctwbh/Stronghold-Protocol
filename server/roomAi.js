// Per-room package metadata and delegation. Strategy source stays with its browser.
import { AI_BUILD_LIMIT, ROOM_BOTS } from '../shared/roomAi.js';
import { ERR } from '../shared/constants.js';

const ok = Object.freeze({ ok: true });
const invalid = Object.freeze({ error: ERR.BAD_TARGET });

function onlineMember(room, playerId) {
  const member = room.seatOf(playerId) || room.spectatorOf(playerId);
  return member?.connected && !member.left && !member.isBot ? member : null;
}

export class RoomAi {
  strategies = {};
  packages = new Map();
  assignments = new Map();
  forecast = true;

  clearSeat(seat) {
    delete this.strategies[seat];
    this.assignments.delete(seat);
  }

  removeMember(playerId) {
    this.packages.delete(playerId);
    for (const [seat, owner] of this.assignments) {
      if (owner.playerId === playerId) this.assignments.delete(seat);
    }
  }

  // Both the public selection and the match snapshot resolve against the live roster and version.
  bundle(room, playerId, build) {
    const bundle = this.packages.get(playerId)?.get(build);
    return bundle?.gameVersion === room.version && onlineMember(room, playerId) ? bundle : null;
  }

  view(room) {
    const packages = [];
    for (const [playerId, builds] of this.packages) {
      const owner = onlineMember(room, playerId);
      if (!owner) continue;
      for (const bundle of builds.values()) {
        if (bundle.gameVersion === room.version) packages.push({ ...bundle, playerId, operator: owner.name });
      }
    }
    const assignments = {};
    for (const [seat, owner] of this.assignments) {
      if (room.seats[seat]?.isBot && this.bundle(room, owner.playerId, owner.build)) assignments[seat] = { ...owner };
    }
    return { strategies: { ...this.strategies }, forecast: this.forecast, packages, assignments };
  }

  matchOptions(room) {
    if (room.mode !== 'coop') return {};
    const opts = {};
    if (room.onlyBots()) {
      const second = room.spectators.find(s => s.connected && s.playerId !== room.hostId);
      opts.roundControllers = second ? [room.hostId, second.playerId] : [room.hostId];
    }
    if (room.test) return opts;
    const browserBots = [];
    for (const [seat, owner] of this.assignments) {
      if (!owner.accepted || !room.seats[seat]?.isBot) continue;
      const bundle = this.bundle(room, owner.playerId, owner.build);
      if (bundle) browserBots.push({ seat, ...owner, bundle });
    }
    if (browserBots.length) opts.browserBots = browserBots;
    if (Object.keys(this.strategies).length) opts.botStrategySeats = { ...this.strategies };
    if (!this.forecast) opts.botForecast = false;
    return opts;
  }

  request(room, actor, request) {
    if (room.mode !== 'coop' || room.test || !onlineMember(room, actor)) return invalid;
    if (room.match) return { error: ERR.ROOM_STARTED };
    const { t, seat, build, playerId } = request;
    if (t === 'room.aiRegister') {
      const { id, name, version, gameVersion } = request;
      if (gameVersion !== room.version) return invalid;
      const builds = this.packages.get(actor) ?? new Map();
      const existing = builds.get(build);
      if (existing) {
        return existing.id === id && existing.name === name && existing.version === version
          && existing.gameVersion === gameVersion ? ok : invalid;
      }
      if (builds.size >= AI_BUILD_LIMIT) return { error: ERR.RATE };
      builds.set(build, Object.freeze({ id, name, version, gameVersion, build }));
      this.packages.set(actor, builds);
      return ok;
    }
    if (t === 'room.aiAccept') {
      const assignment = this.assignments.get(seat);
      if (assignment?.playerId !== actor || assignment.build !== build || !room.seats[seat]?.isBot
        || !this.bundle(room, actor, build)) return invalid;
      assignment.accepted = true;
      return ok;
    }
    if (room.hostId !== actor) return { error: ERR.NOT_HOST };
    if (t === 'room.setBotForecast') {
      this.forecast = request.on;
      return ok;
    }
    // A restored human's temporary stand-in holds private state and must remain server-controlled.
    if (!room.seats[seat]?.isBot || room.recovery?.seats.some(s => !s.isBot && s.seat === seat)) return invalid;
    if (t === 'room.setBotStrategy' && ROOM_BOTS.includes(request.strategy)) {
      this.clearSeat(seat);
      if (request.strategy !== 'default') this.strategies[seat] = request.strategy;
      return ok;
    }
    if (t !== 'room.aiAssign') return invalid;
    if (playerId === null) this.assignments.delete(seat);
    else {
      if (!this.bundle(room, playerId, build)) return invalid;
      this.assignments.set(seat, { playerId, build, accepted: playerId === actor });
    }
    return ok;
  }
}

export function configureRoomAi(lobby, session, msg) {
  const room = lobby.roomOf(session);
  if (!room) return { error: ERR.NOT_IN_ROOM };
  const answer = room.botConfig.request(room, session.playerId, msg);
  if (answer.ok) {
    lobby.dropReplay(room, session.playerId);
    lobby.broadcastState(room);
  }
  return answer;
}
