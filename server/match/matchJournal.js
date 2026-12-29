// A bounded log for review and local recovery. The live projection is AI-only.
// Private-seat ownership is recorded at event time, including after a human takes over.
import { buildBattleSpec } from '../sim/spec.js';
import { APP_VERSION } from '../../shared/constants.js';
import { C2S } from '../../shared/protocol.js';
import { DEFAULT_VERSION } from '../../shared/versions.js';

const recorded = new Set('g.bondGroup g.aiLoadout g.infoReady g.rerollVote g.band g.bandSkip g.diyBring g.buy g.sell g.move g.refresh g.freeze g.levelUp g.equip g.unequip g.art g.destroy g.reward g.choice g.command g.commandChoice g.offer g.offerRefresh g.ready g.autoplay g.pause g.spectatorReady'.split(' '));
const maxEvents = 512;
const maxRounds = 64;
const maxReplayBytes = 2 * 1024 * 1024;
const maxReplayFields = 160;
const humanSeatEvents = new WeakSet();
const exportOnly = new Set(['g.aiLoadout', 'placementDecision', 'rejectedMove']);
const privateMarket = new Set('g.buy g.refresh g.freeze g.levelUp g.reward g.offer g.offerRefresh g.commandChoice buy shop refresh commandRefresh freeze level commandPick'.split(' '));

function isPrivateMarket(event) {
  return privateMarket.has(event.kind) || (event.kind === 'g.choice' && event.action?.choiceId != null)
    || (event.kind === 'reward' && event.source !== 'draft');
}

function omitPrivateEconomy(entry) {
  const { funds, slots, price, gain, action, commandTarget, ...event } = entry;
  void funds;
  void slots;
  void price;
  void gain;
  if (isPrivateMarket(entry)) {
    const { n, seat, playerId, phase, round, at, actor, kind } = event;
    return { n, seat, playerId, phase, round, at, actor, kind };
  }
  const safeAction = action?.target?.slot != null ? { t: action.t, effectId: action.effectId } : action;
  return { ...event, ...(safeAction && { action: safeAction }),
    ...(commandTarget && commandTarget.kind !== 'shop' && { commandTarget }) };
}

function exportEvent(event) {
  if (!humanSeatEvents.has(event)) return event;
  const { effects, ...details } = event;
  return { ...omitPrivateEconomy(details), ...(effects && !isPrivateMarket(event) && { effects: effects.map(omitPrivateEconomy) }) };
}

function input(msg) {
  const action = { t: msg.t };
  for (const key of Object.keys(C2S[msg.t])) {
    if (key === '$optional' || !Object.hasOwn(msg, key)) continue;
    const val = msg[key];
    if (key === 'to') {
      if (val && typeof val === 'object') action.to = val.area === 'board' ? { area: val.area, row: val.row, col: val.col, ...(val.dir && { dir: val.dir }) } : { area: val.area, idx: val.idx };
    } else if (key === 'target') {
      action.target = Object.fromEntries(['uid', 'slot', 'row', 'col'].filter(k => Number.isInteger(val?.[k])).map(k => [k, val[k]]));
    } else action[key] = Array.isArray(val) ? [...val] : val;
  }
  return action;
}

export class MatchJournal {
  constructor(match) {
    this.match = match;
    this.startedAt = new Date(match.startedAt).toISOString();
    this.endedAt = null;
    this.interval = 0;
    this.seq = 0;
    this.dropped = 0;
    this.active = null;
    this.rounds = new Map();
    this.previews = new Map();
    this.replayFields = new Map();
    this.replayBytes = 0;
    this.droppedReplayFields = 0;
    this.replayBossPool = [];
    this.droppedPoolSamples = 0;
  }

  observe(ps, meta, msg, handler) {
    if (!meta || !recorded.has(msg.t)) return handler();
    const operation = { ps, meta, action: input(msg), phase: this.match.phase, round: this.match.round,
      time: this.match.sched.now(), effects: [] };
    const previous = this.active;
    this.active = operation;
    let result;
    try { result = handler(); } finally { this.active = previous; }
    if (!result?.error) {
      const [first, ...extra] = operation.effects;
      const human = meta.actor === 'human';
      const details = human ? { kind: msg.t, ...(operation.effects.length && { effects: operation.effects }) } : { kind: msg.t, ...first };
      const main = this.record(ps, { ...details, ...meta, action: operation.action }, operation);
      if (!human) for (const effect of extra) this.record(ps, { ...effect, ...meta, derivedFrom: main.n }, operation);
    }
    return result;
  }

  effect(ps, details, fallbackActor = null) {
    if (!ps.isBot || ps.privateSeat) {
      const { slots, ...allowed } = details;
      void slots;
      details = allowed;
    }
    if (this.active?.ps === ps) {
      this.active.effects.push(details);
      return details;
    }
    const actor = ps.botControlled ? 'builtin-ai' : fallbackActor;
    return actor ? this.record(ps, { ...details, actor }) : undefined;
  }

  record(ps, details, at = this.match) {
    const round = Math.max(1, at.round);
    const events = this.rounds.get(round) ?? [];
    const event = { n: ++this.seq, seat: ps.seat ?? null, playerId: ps.playerId,
      phase: at.phase, round: at.round, at: new Date(at.time ?? this.match.sched.now()).toISOString(), ...details };
    if (!ps.isBot || ps.privateSeat) humanSeatEvents.add(event);
    events.push(event);
    this.rounds.set(round, events);
    if (events.length > maxEvents) { events.shift(); this.dropped += 1; }
    if (this.rounds.size > maxRounds + 1) {
      const oldest = this.rounds.keys().next().value;
      this.dropped += this.rounds.get(oldest).length;
      this.rounds.delete(oldest);
    }
    if (ps.isBot && details.actor !== 'human' && details.kind !== 'combat' && !exportOnly.has(details.kind)) this.match.markPublic();
    return event;
  }

  shop(ps, kind, price = 0) {
    if (!ps.botControlled && this.active?.ps !== ps) return;
    const slots = ps.isBot && !ps.privateSeat && ps.shop.slots.map(s => s && !s.sold
      ? { id: s.id, item: s.kind === 'item', price: ps.priceOf(s) } : null);
    this.effect(ps, { kind, level: ps.shop.level, price, funds: ps.funds, ...(slots && { slots }) });
  }

  card(ps, card, source, draft = {}) {
    this.effect(ps, { kind: 'reward', id: card.id, name: card.name ?? null, item: card.kind === 'item',
      source, cardKind: card.kind, ...draft,
      ...(card.kind === 'bounty' ? { coin: card.coin } : { level: ps.shop.level }),
      ...(card.enemyKey && { enemyKey: card.enemyKey, count: card.count ?? 1 }) }, 'system');
  }

  // Resolve names before a command or an equipment effect can replace its target.
  command(ps, skill, target, price) {
    let commandTarget;
    if (target.uid != null) {
      const piece = ps.find(target.uid)?.piece;
      if (piece) commandTarget = { kind: piece.kind, uid: piece.uid, id: piece.id, name: ps.gd.chess(piece.id)?.name };
    } else if (target.slot != null && ps.isBot && !ps.privateSeat) {
      const offer = ps.shop.slots[target.slot];
      const rec = offer?.kind === 'item' ? ps.gd.item(offer.id) : offer && ps.gd.chess(offer.id);
      commandTarget = { kind: 'shop', slot: target.slot, id: offer?.id, offerKind: offer?.kind, name: rec?.name };
    } else if (target.row != null) {
      commandTarget = { kind: 'tile', row: target.row, col: target.col };
    }
    return this.effect(ps, { kind: 'command', id: skill.effectId, price,
      ...(skill.name && { name: skill.name }), ...(commandTarget && { commandTarget }) });
  }

  equipment(ps, item, target, rec) {
    const targetRecord = ps.fieldRecord(ps.gd.chess(target.id));
    const details = { kind: 'equip', id: item.id, item: true, itemUid: item.uid, name: rec.name ?? null,
      targetId: target.id, targetUid: target.uid, targetName: targetRecord?.name ?? null };
    return outcome => this.effect(ps, { ...details, outcome });
  }

  preview(ps) {
    const m = this.match;
    const enemies = m.nextEnemiesFor(ps);
    if (!enemies.length) return;
    const stageId = m.stageId;
    const field = m.deployFieldOf(ps);
    const signature = JSON.stringify([m.round, stageId, field, enemies]);
    if (this.previews.get(ps.seat) === signature) return;
    this.previews.set(ps.seat, signature);
    this.record(ps, { actor: 'system', kind: 'enemyPreview', stageId, field, enemies });
  }

  placement(ps, meta, diagnostic, at) {
    this.record(ps, { ...meta, kind: 'placementDecision', stageId: at.stageId, field: at.field,
      forecastEnabled: this.match.opts.botForecast !== false, diagnostic }, at);
  }

  rejectedMove(ps, meta, action, error) {
    this.record(ps, { ...meta, kind: 'rejectedMove', action: input(action), error });
  }

  // The server combat path has no b.start. Build the same spec at field creation.
  serverBattle(opts) {
    const m = this.match;
    const boss = opts.sharedBoss && { poolHp: opts.sharedBoss.hp, poolMax: opts.sharedBoss.maxHp };
    try {
      this.battle(buildBattleSpec({ ...opts, boss, cs: m.cs, vs: m.vs, version: m.data.config?.version?.id }));
    } catch (error) { m.reportError('journal replay field', error); }
  }

  serverBossPool() {
    const { bossPool, fields, teamLp } = this.match;
    if (!bossPool) return;
    const acked = Object.fromEntries(fields.map(field => [field.fieldId,
      field.players.reduce((total, id) => total + (bossPool.byPlayer.get(id) ?? 0), 0)]));
    this.bossPool({ hp: bossPool.hp, teamLp, acked }, fields);
  }

  battle(spec) {
    if (!spec?.stageId || !spec?.fieldId) return;
    // This is exactly the spec available to viewers once the field starts.
    const view = this.match._spectatorSpec({ spec });
    const key = view.round + ':' + view.fieldId;
    if (this.replayFields.has(key)) return;
    const bytes = Buffer.byteLength(JSON.stringify(view));
    if (this.replayFields.size >= maxReplayFields || this.replayBytes + bytes > maxReplayBytes) {
      this.droppedReplayFields++;
      return;
    }
    this.replayBytes += bytes;
    this.replayFields.set(key, view);
  }

  bossPool(msg, fields) {
    if (this.replayBossPool.length >= 2048) { this.droppedPoolSamples++; return; }
    const elapsed = Object.fromEntries(fields.map(f => [f.fieldId, f.cc ? this.match._fieldElapsed(f) : f.battle?.time])
      .filter(([, time]) => Number.isFinite(time)));
    this.replayBossPool.push({ round: this.match.round, hp: msg.hp, teamLp: msg.teamLp, acked: msg.acked, elapsed });
  }

  combat(ps, field, result, own) {
    if (!result || !own) return;
    const seconds = Number.isFinite(result.time) ? result.time : 0;
    const units = (own.unitStats ?? []).slice(0, 160).map(u => {
      const { uid, defId, kind, dmg = 0, heal = 0, kills = 0, taken = 0 } = u;
      return { uid: uid ?? null, id: defId ?? '', kind: kind ?? 'op', damage: dmg, healing: heal, kills, damageTaken: taken,
        ...(seconds > 0 && { dps: dmg / seconds, hps: heal / seconds }) };
    });
    this.record(ps, { actor: 'system', kind: 'combat', fieldId: field, seconds, outcome: result.reason,
      synthetic: !!result.synthetic, total: own.total ?? 0, deaths: own.deaths ?? 0,
      leaked: (own.leaked ?? []).map(row => ({ enemyKey: row.enemyKey, counted: row.counted !== false, lp: row.lpr ?? 1 })),
      damage: own.damageDealt ?? 0, healing: own.healingDone ?? 0, kills: own.killed ?? 0, units });
  }

  archive(to = null) {
    const m = this.match;
    if (!m.opts.saveRound || m.ended) return;
    const seq = to ? 0 : this.sentSeq ?? 0;
    const fields = to ? 0 : this.sentFields ?? 0;
    const samples = to ? 0 : this.sentSamples ?? 0;
    if (!to && this.sentSeq === this.seq && fields === this.replayFields.size
      && samples === this.replayBossPool.length && this.sentRound === m.round) return;
    const log = this.snapshot(false, seq);
    if (seq) log.rounds = log.rounds.filter(r => r.events.length || r.round === Math.max(m.round, 1));
    // Only the viewer projection of fields already started. Never include a master seed or private view.
    log.replay = { schema: 1, battles: [...this.replayFields.values()].slice(fields), bossPool: this.replayBossPool.slice(samples) };
    const msg = { t: 'm.archive', log };
    if (to) { m.sendTo(to, msg); return; }
    this.sentSeq = this.seq;
    this.sentFields = this.replayFields.size;
    this.sentSamples = this.replayBossPool.length;
    this.sentRound = m.round;
    m.broadcast(msg);
  }

  snapshot(live = false, since = 0) {
    const m = this.match;
    const round = Math.max(1, m.round);
    if (live && this.liveAt === this.seq && this.liveView?.round === round) return this.liveView;
    const rounds = Array.from(this.rounds, ([r, events]) => ({ round: r, events })).sort((a, b) => a.round - b.round);
    const current = this.rounds.get(round) ?? [];
    if (live) {
      const publicEvents = events => events.filter(e => !humanSeatEvents.has(e) && e.actor !== 'human' && e.kind !== 'combat' && !exportOnly.has(e.kind)).map(({ action, at, ...event }) => {
        void at;
        return action?.t === 'g.move' && action.to ? { ...event, to: action.to, ...(action.dir && { dir: action.dir }) } : event;
      });
      this.liveAt = this.seq;
      this.liveView = { round, interval: this.interval, events: publicEvents(current),
        history: rounds.filter(r => r.round < round).slice(-3).map(r => ({ round: r.round, events: publicEvents(r.events) })) };
      return this.liveView;
    }
    const snapshotAt = new Date(m.sched.now()).toISOString();
    return { schema: 'stronghold-match-operations-v2', roomCode: m.roomCode, matchNo: m.opts.matchNo ?? 1,
      ...(m.opts.resumeBytes && { restored: true }),
      modeId: m.modeId, difficulty: m.difficulty, version: m.gd.config.version?.id ?? DEFAULT_VERSION,
      serverVersion: APP_VERSION, ...(m.opts.cs && { contentId: m.opts.cs }),
      playerDecisionTimeScale: m.playerDecisionTimeScale,
      startedAt: this.startedAt, snapshotAt, ...(m.ended ? { endedAt: this.endedAt ?? snapshotAt, outcome: m.outcome ?? null } : { partial: true }),
      ...(this.dropped && { droppedEvents: this.dropped }),
      ...(m.ended && this.replayFields.size > 0 && { replay: { schema: 1, battles: [...this.replayFields.values()],
        ...(this.replayBossPool.length && { bossPool: [...this.replayBossPool] }),
        ...(this.droppedReplayFields && { droppedFields: this.droppedReplayFields }),
        ...(this.droppedPoolSamples && { droppedPoolSamples: this.droppedPoolSamples }) } }),
      seats: m.order.map(ps => ({ seat: ps.seat, name: ps.name, playerId: ps.playerId, isBot: ps.isBot,
        strategy: m.botFor(ps).id, ...(m.browserBots?.bySeat.has(ps.seat) && { clientStrategy: m.browserBots.bySeat.get(ps.seat).bundle }) })),
      rounds: [...rounds.map(row => ({ round: row.round, events: row.events.filter(e => e.n > since).map(exportEvent) })),
        ...(this.rounds.has(round) ? [] : [{ round, events: [] }])],
    };
  }
}
