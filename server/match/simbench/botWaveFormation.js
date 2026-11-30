// @ts-nocheck
// Strategy snapshot from SimBench R931 (65ba177).
import { normalizeEnemy } from '../../sim/simdata.js';

// [ASSUMED] Estimate regular ranged attacks using the public enemy record.
export function visibleRangedThreat(id, enemy, mods, typed = false) {
  if (!enemy) return null;
  const def = normalizeEnemy(id, enemy);
  if (def.applyWay === 'MELEE' || def.dmgType === 'heal' || def.dmgType === 'none' || !def.rangeRadius || !def.atk) return null;
  const hit = def.atk * (mods?.atkMul || 1);
  return { radius: def.rangeRadius + 0.25, damage: hit * def.aspd / (100 * def.bat),
    ...(typed && { hit, damageType: def.dmgType }) };
}

export function visibleAxisThreat(enemy, mods) {
  const aligned = enemy?.abilities?.some(({ text }) => /同一直线|同行列/.test(text) && /直击/.test(text));
  const atk = enemy?.stats?.atk;
  if (!aligned || !(atk > 0)) return null;
  return { axis: true, damage: atk * (mods?.atkMul || 1) };
}

export function visibleShotReach(shot, rowGap, colGap) {
  if (!shot.axis) return Number(rowGap ** 2 + colGap ** 2 <= shot.radius ** 2);
  // [ASSUMED] The preview states straight-line targeting without a reach.
  // Weight closer alignments higher without assuming an exact cutoff.
  return rowGap && colGap ? 0 : 1 / (1 + 0.25 * (Math.abs(rowGap) + Math.abs(colGap)));
}

export function visibleDeathSplash(enemy) {
  const descriptions = [enemy?.desc, ...(enemy?.abilities || []).map(row => row.text)];
  return descriptions.some(text => {
    const effect = String(text || '').match(/(?:被击倒|死亡)[后时]([^。；]*)/)?.[1];
    if (!effect || /向击倒自身的目标/.test(effect)) return false;
    return /周围/.test(effect) && /伤害|损失生命|施加寒冷/.test(effect) || /造成范围.{0,8}伤害/.test(effect);
  });
}

export function visibleMinimumBlock(enemy) {
  const descriptions = [enemy?.desc, ...(enemy?.abilities || []).map(row => row.text)];
  for (const text of descriptions) {
    const count = String(text || '').match(/只能被阻挡数大于等于(\d+)的单位阻挡/)?.[1];
    if (count) return Math.max(1, Number(count));
  }
  return 1;
}

export function visibleEquipmentBlock(item) {
  if (item?.itemType !== 'EQUIP') return 0;
  const count = String(item.desc || '').match(/(?:^|[，、。；])阻挡数\+(\d+)(?=[，、。；]|$)/)?.[1];
  return Number(count) || 0;
}

export function visibleMeleeAttack(id, enemy, mods) {
  if (!enemy) return null;
  const def = normalizeEnemy(id, enemy);
  if (def.applyWay !== 'MELEE' || def.dmgType === 'heal' || def.dmgType === 'none') return null;
  return { hit: def.atk * (mods?.atkMul || 1), speed: def.aspd, intervalScale: 100 * def.bat, damageType: def.dmgType };
}

export function visibleMeleeThreat(id, enemy, mods) {
  const attack = visibleMeleeAttack(id, enemy, mods);
  return attack ? attack.hit * attack.speed / attack.intervalScale : 0;
}

// [ASSUMED] Approximate an accelerating walker's average speed before
// mid-route contact. Exact previews still apply discrete stacks and stops.
export function visibleChargeSpeed(enemy, speed, pathTiles) {
  const traits = enemy?.talents?.bb;
  const bonus = traits?.['rush.dlancer_t[trigger].move_speed'];
  const interval = traits?.['rush.dlancer_t[trigger].interval'];
  const count = traits?.['rush.dlancer_t[trigger].trig_cnt'];
  if (!(speed > 0 && pathTiles > 0 && bonus > 0 && interval > 0 && count > 0)) return speed;
  const base = speed * 0.5;
  const distance = pathTiles * 0.5;
  const atContact = Math.min(base * (1 + bonus * count),
    Math.sqrt(base * base + 2 * base * bonus / interval * distance));
  return base + atContact;
}

export function visibleFlightRebirth(enemy) {
  return Boolean(enemy?.talents?.bb?.['stone.duration'] > 0
    && enemy.abilities?.some(ability => String(ability.text).includes('重生为空中单位')));
}

// A range that reaches several squares of one leader still hits one target.
export function leaderRangeFraction(normal, skill, skillUptime, targetTiles) {
  let normalHit = false, skillHit = false;
  for (const tile of targetTiles) {
    normalHit ||= normal.has(tile);
    skillHit ||= skill?.has(tile) || false;
  }
  if (!skill?.size) return Number(normalHit);
  return Number(normalHit) * (1 - skillUptime) + Number(skillHit) * skillUptime;
}

// [ASSUMED] Visible-wave formation estimate. The actual preview battle still picks between this and existing plans.
export function visibleSkillRoles(skill, recognizeDisables = false) {
  const description = String(skill?.desc || '').replace(/<[^>]*>/g, '');
  const ally = /友方|友军|我方|队友|其他干员|其他单位/.test(description);
  const heal = ally && /治疗|恢复.{0,16}生命|回复.{0,16}生命/.test(description);
  const buff = ally && /提升|增加|获得|加成|[+＋]|庇护|护盾|鼓舞|屏障/.test(description);
  const debuff = /寒冷|冻结|停顿|束缚|眩晕|沉睡|缴械|脆弱|易伤|减速|失衡|战栗|恐惧|沉默|降低.{0,12}(?:防御|法术抗性)|(?:防御力|法术抗性)[-−]/.test(description);
  const damage = /造成.{0,40}伤害|攻击.{0,22}敌人|对.{0,16}敌人.{0,25}攻击/.test(description);
  const disables = recognizeDisables === 'stun' ? /使(?!自身|自己|友方|友军|我方).{0,22}晕眩/.test(description)
    : recognizeDisables && /使(?!自身|自己|友方|友军|我方).{0,22}(?:浮空|晕眩)/.test(description);
  return { heal, buff, debuff: debuff || disables, damage };
}

// [ASSUMED] Faster batches leave less time to deal with the visible health pool.
export function visibleLaneWeights(routes, strength = 0.3) {
  let upper = 0, lower = 0;
  for (const route of routes) {
    if (!route.gate) continue;
    const load = route.n * route.hp * (1 + 0.35 / route.tileTime);
    if (route.gate === 'lower') lower += load;
    else upper += load;
  }
  const balance = strength * (lower - upper) / Math.max(1, lower + upper);
  return { upper: 1 - balance, lower: 1.08 + balance };
}

// [ASSUMED] Estimate a short arrival burst from the public batch clock.
export function peakWaveArrivals(times, window = 6) {
  const sorted = [...times].sort((a, b) => a - b);
  let peak = 0;
  for (let end = 0, start = 0; end < sorted.length; end++) {
    while (sorted[end] - sorted[start] > window) start++;
    peak = Math.max(peak, end - start + 1);
  }
  return peak;
}

// [ASSUMED] A blocker at the convergence of two paths sees both streams.
function sharedContactPeaks(lanes, cache) {
  const groups = new Map();
  for (const [i, { route, first }] of lanes.entries()) {
    if (first < 0 || !route.contactArrivals?.length) continue;
    const key = route.tiles[first];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  }
  const peaks = new Map();
  for (const [key, indices] of groups) {
    if (indices.length < 2 || new Set(indices.map(i => lanes[i].route.pathKey)).size < 2) continue;
    const cacheKey = key + '|' + indices.join(',');
    if (!cache.has(cacheKey)) {
      const clocks = indices.flatMap(i => {
        const { route, first } = lanes[i];
        return route.contactArrivals.map(start => start + first * route.tileTime);
      });
      cache.set(cacheKey, peakWaveArrivals(clocks));
    }
    peaks.set(key, cache.get(cacheKey));
  }
  return peaks;
}

// [ASSUMED] A bounce can extend direct healing to a nearby ally, but the
// actual next target depends on casualties and health during combat.
function chainHealingCoverage(units) {
  const healers = units.filter(unit => unit.chainHeal);
  if (!healers.length) return null;
  const byHealer = new Map();
  for (const healer of healers) {
    const targets = units.filter(unit => unit !== healer && !unit.blocksHealing);
    const coverage = new Map(targets.flatMap(unit => {
      const direct = healer.healing.get(unit.key) || 0;
      return direct ? [[unit, direct]] : [];
    }));
    for (let jump = 0; jump < 2; jump++) {
      const before = [...coverage];
      for (const target of targets) {
        for (const [from, strength] of before) {
          if (target === from || Math.abs(target.row - from.row) > 1 || Math.abs(target.col - from.col) > 1) continue;
          const bounced = strength * 0.45;
          if (bounced > (coverage.get(target) || 0)) coverage.set(target, bounced);
        }
      }
    }
    byHealer.set(healer, coverage);
  }
  return byHealer;
}

// [ASSUMED] A single-target attacker cannot spend the same attack interval
// on both lanes. Only model strong routes with concurrent arrival windows.
function crossLanePressure(lanes) {
  const busiest = new Map();
  for (const { route, end } of lanes) {
    if (route.fly || !route.gate || !route.contactArrivals?.length) continue;
    if (route.n <= (busiest.get(route.gate)?.n || 0)) continue;
    const move = end * route.tileTime;
    busiest.set(route.gate, { key: route.tiles[end], n: route.n,
      from: Math.min(...route.contactArrivals) + move, until: Math.max(...route.contactArrivals) + move + 6 });
  }
  const upper = busiest.get('upper'), lower = busiest.get('lower');
  if (!upper || !lower || upper.key === lower.key) return null;
  const overlap = Math.min(upper.until, lower.until) - Math.max(upper.from, lower.from);
  if (!(overlap > 0)) return null;
  const intensity = 0.8 * overlap / Math.min(upper.until - upper.from, lower.until - lower.from);
  const total = upper.n + lower.n;
  return {
    upper: { other: lower.key, reduction: intensity * lower.n / total },
    lower: { other: upper.key, reduction: intensity * upper.n / total },
  };
}

export function scoreWaveFormation(routes, units, traitValue = 0, {
  routeFit = false, line = null, sharedFire = false, contactCache = null, alignLanes = false,
  holdAgainstRanged = false, holdAgainstMelee = false, pullCoverage = false, compactBackup = false, armorContact = false,
  simultaneousLanes = false, lanePressure = false, mixedAirPressure = false, splitGateContacts = false,
  terrainInfection = false, concealedGround = null,
} = {}) {
  let score = 0;
  const lanes = routes.map(route => {
    const minimumBlock = route.minimumBlock ?? 1;
    const first = route.fly ? -1 : route.tiles.findIndex(key => units.some(unit => unit.key === key && unit.block >= minimumBlock));
    return { route, first, end: first < 0 ? route.tiles.length - 1 : first };
  });
  const contactPeaks = contactCache ? sharedContactPeaks(lanes, contactCache) : null;
  const gatesAt = splitGateContacts ? new Map() : null;
  if (gatesAt) {
    for (const { route, first } of lanes) {
      if (first < 0 || !route.gate) continue;
      const key = route.tiles[first];
      const gate = gatesAt.get(key);
      gatesAt.set(key, gate && gate !== route.gate ? 'shared' : route.gate);
    }
  }
  const crossLane = simultaneousLanes ? crossLanePressure(lanes) : null;
  const airArrivals = mixedAirPressure ? routes.filter(route => route.fly && route.mixedArrivals?.length).map(route => ({
    route, first: Math.min(...route.mixedArrivals), last: Math.max(...route.mixedArrivals),
  })) : [];
  const working = new Set(units.filter(unit => unit.dps > 0 && lanes.some(({ route, end }) => (route.fly ? unit.air : unit.ground)
    && route.tiles.some((key, i) => i <= end && unit.attack.has(key)))));
  const chains = chainHealingCoverage(units);
  const supportAt = (unit, effect) => units.reduce((n, support) => {
    if (support === unit || (effect === 'healing' && support.healOnHit && !working.has(support))) return n;
    if (effect === 'healing' && support.chainHeal) return n + (chains.get(support).get(unit) || 0);
    return n + (support[effect]?.get(unit.key) || 0);
  }, 0);
  const fireScale = sharedFire ? new Map(units.map(unit => [unit, 1 + 0.22 * Math.min(1.25, supportAt(unit, 'buff'))])) : null;
  const infectionRisk = terrainInfection ? new Map() : null;
  if (infectionRisk) for (const unit of units) {
    if (!unit.infection) continue;
    // [ASSUMED] Compare sustained fire over the first 40 game seconds.
    // The exact forecast still applies the tile, heals and enemy damage.
    const cover = unit.cannotReceiveHealing ? 0 : supportAt(unit, 'healing');
    const uptime = Math.min(1, unit.maxHp / (40 * unit.infection.damage) + 0.65 * cover);
    const amp = (1 + (Number(unit.infection.atk) || 0)) * (1 + (Number(unit.infection.attack_speed) || 0) / 100);
    infectionRisk.set(unit, { uptime, fire: uptime * amp });
  }
  let lineCost = 0;
  const contacts = line && alignLanes ? new Map() : null;
  for (const [index, { route, first, end }] of lanes.entries()) {
    const { tiles, fly, hp, tileTime } = route;
    const n = route.n * (line || lanePressure ? route.pressure ?? 1 : 1);
    const blocker = first < 0 ? null : units.find(unit => unit.key === tiles[first] && unit.block);
    const otherLane = crossLane?.[route.gate];
    const splitFire = airArrivals.length && blocker && route.mixedArrivals?.length ? new Map() : null;
    if (splitFire) {
      // [ASSUMED] A single-target operator cannot fire at aircraft and held
      // ground enemies during the same attack interval.
      const start = Math.min(...route.mixedArrivals) + first * tileTime;
      const stop = Math.max(...route.mixedArrivals) + first * tileTime + 6;
      for (const unit of units) {
        if (!unit.singleTarget || !unit.air || !unit.ground || !unit.attack.get(tiles[first])) continue;
        const competing = airArrivals.reduce((sum, { route: air, first: takeoff, last }) => {
          const simultaneous = air.tiles.some((key, i) => (unit.attack.get(key) || 0) >= 0.3
            && takeoff + i * air.tileTime <= stop && last + (i + 1) * air.tileTime >= start);
          return sum + (simultaneous ? air.n * air.hp : 0);
        }, 0);
        if (competing) splitFire.set(unit, 1 - 0.6 * competing / (competing + route.n * hp));
      }
    }
    const fire = (key, omit = null) => {
      let damage = 0, debuff = 0;
      for (const unit of units) {
        if (unit === omit || !(fly ? unit.air : unit.ground)) continue;
        const dps = routeFit ? unit.routeDps?.[index] ?? unit.dps : unit.dps;
        const shared = otherLane && !fly && unit.singleTarget && unit.attack.get(otherLane.other) > 0.3
          ? 1 - otherLane.reduction : 1;
        const contactFire = splitFire && (key === tiles[first] || key === tiles[first - 1]) ? splitFire.get(unit) ?? 1 : 1;
        const terrainFire = infectionRisk?.get(unit)?.fire ?? 1;
        damage += (unit.attack.get(key) || 0) * dps * (fireScale?.get(unit) ?? 1) * shared * contactFire * terrainFire;
        debuff += unit.debuff?.get(key) || 0;
      }
      return damage * (1 + Math.min(0.25, debuff * 0.2));
    };
    // [ASSUMED] Regenerating enemies heal between intermittent attacks. The
    // public route model averages recovery over the batch.
    const recovery = 0.75 * (route.recovery || 0);
    let damage = 0;
    for (let i = 0; i <= end; i++) {
      // [ASSUMED] Moving enemies in the grass mostly evade targeted fire.
      // Splash may still reach them, and blocking reveals them.
      const visibility = !fly && i !== first && concealedGround?.has(tiles[i]) ? 0.2 : 1;
      damage = Math.max(0, damage + (visibility * fire(tiles[i]) - recovery) * tileTime);
    }
    let contactRetention = 1;
    if (blocker) {
      // A held enemy straddles the incoming tile and the blocking tile.
      const tile = tiles[first];
      const incoming = tiles[Math.max(0, first - 1)];
      const contactFire = (fire(tile) + fire(incoming)) / 2;
      if (route.deathSplash > 0) {
        // [ASSUMED] Some enemies die near contact. Preserve the blocker and
        // fire into it, while limiting how much of the backline shares the hit.
        const [row, col] = incoming.split(',').map(Number);
        const bursts = Math.min(8, route.deathSplash);
        for (const unit of units) {
          if (!unit.ranged || unit === blocker) continue;
          const distance = Math.hypot(unit.row - row, unit.col - col);
          const shelter = unit.cannotReceiveHealing ? 0 : supportAt(unit, 'healing');
          score -= (0.18 + Math.min(0.16, unit.dps / 2000)) * bursts / ((1 + distance ** 2) * (1 + shelter));
        }
      }
      if (line) lineCost += 0.045 * n * Math.max(0, Math.abs(blocker.col - line.col) - 1);
      if (contacts && route.gate) {
        const lane = contacts.get(route.gate) || { weight: 0, depth: 0 };
        lane.weight += n;
        lane.depth += n * blocker.col;
        contacts.set(route.gate, lane);
      }
      const cover = supportAt(blocker, 'healing');
      const buff = Math.min(1, supportAt(blocker, 'buff'));
      // A tight wave can run past a blocker faster than its full capacity clears.
      const localPeak = route.peakAt?.[first] ?? route.peak;
      const peak = Math.max(localPeak || 0, contactPeaks?.get(tile) || 0);
      const capacity = blocker.block + 1;
      // [ASSUMED] A late contact shared by both gates can overflow before
      // reaching a second blocker, even if each stream fits separately.
      const hold = peak > capacity
        ? (gatesAt?.get(tile) === 'shared' ? capacity / peak : 0.55 + 0.45 * capacity / peak) : 1;
      const exposure = holdAgainstRanged
        ? route.effectiveRangedThreat?.(blocker, null, first) ?? route.threat?.get(tile)?.[first] ?? 0 : 0;
      // [ASSUMED] Only enemies currently at the contact can hit the blocker
      // in melee. Use the lane's disclosed peak and the blocker's capacity.
      const receivedMelee = armorContact ? blocker.receivedMelee?.[index] : null;
      const meleePressure = holdAgainstMelee
        ? (receivedMelee ?? route.meleeDps ?? 0) * Math.min(blocker.block, Math.max(1, peak)) / 350 : 0;
      const usableCover = (holdAgainstRanged || holdAgainstMelee) && blocker.cannotReceiveHealing ? 0 : cover;
      // [ASSUMED] A defender under fire holds for less time. Armor and actual
      // healing coverage let nearby damage dealers attack that contact longer.
      const shelter = ((receivedMelee == null ? blocker.durability : blocker.hpDurability) || 1)
        + 0.9 * Math.min(1.4, usableCover);
      const coveredHold = 1 / (1 + Math.min(12, exposure + meleePressure) / (4 * shelter));
      contactRetention = hold * coveredHold * (infectionRisk?.get(blocker)?.uptime ?? 1);
      damage += contactRetention * Math.max(0, contactFire - recovery)
        * Math.min(12, (2.1 + Math.min(1.4, usableCover)) * blocker.block);
      score += n * (blocker.role ? 0.10 + 0.035 * blocker.role : -0.16);
      score += n * Math.min(0.20, contactFire / hp) * (0.65 + 0.35 * first / Math.max(1, tiles.length - 1));
      score += n * 0.04 * Math.min(1.5, usableCover + buff * 0.5);
    }
    const toughness = Math.max(1, hp * 1.35);
    let survivors = Math.exp(-damage / toughness);
    if (routeFit && blocker && survivors > 0.15) {
      // [ASSUMED] Only the residual wave can reach a supported second contact.
      const rear = tiles.findIndex((key, i) => i > first
        && units.some(unit => unit.key === key && unit.block >= (route.minimumBlock ?? 1) && unit.role));
      if (rear >= 0) {
        let rearDamage = 0;
        for (let i = first + 1; i <= rear; i++) rearDamage = Math.max(0, rearDamage + (fire(tiles[i]) - recovery) * tileTime);
        rearDamage += Math.max(0, fire(tiles[rear - 1]) + fire(tiles[rear]) - 2 * recovery) * 0.8;
        let backupWeight = 0.55;
        if (compactBackup && rear - first <= 3) {
          // [ASSUMED] A nearby second blocker can catch enemies that run past
          // or defeat the first. Credit fire at the supported contact, within
          // the same compact line, in proportion to pressure on the first.
          const guard = units.find(unit => unit.key === tiles[rear] && unit.block && unit.role);
          const healing = guard.cannotReceiveHealing ? 0 : supportAt(guard, 'healing');
          const spareHold = Math.min(1, 0.25 * guard.block + 0.20 * (guard.durability || 1) + 0.30 * healing);
          const contactFire = Math.max(0, (fire(tiles[rear - 1]) + fire(tiles[rear])) / 2 - recovery);
          rearDamage += 3 * spareHold * (1 - contactRetention) * contactFire;
          backupWeight += 0.35 * spareHold * (1 - contactRetention);
        }
        survivors *= Math.exp(-backupWeight * rearDamage / toughness);
      }
    }
    score += n * (1 - survivors - (routeFit ? 0.45 : 0.27) * survivors ** 2);
    if (pullCoverage && !fly) {
      // [ASSUMED] Pulls help when they move arrivals into another operator's
      // fire. Cap the bonus because the skill may be recharging at contact.
      let pullSupport = 0;
      for (const unit of units) {
        if (!unit.block || !unit.pullArea) continue;
        if (!tiles.some((key, step) => step <= end && unit.pullArea.has(key))) continue;
        const supported = fire(unit.key, unit);
        const atContact = tiles[Math.max(0, end)];
        const existing = fire(atContact, unit);
        pullSupport = Math.max(pullSupport, Math.max(0, supported - 0.5 * existing) / Math.max(1, hp));
      }
      score += n * Math.min(0.16, pullSupport);
    }
    for (const unit of units) {
      if (!unit.ranged || !route.threat) continue;
      const threat = route.threat.get(unit.key);
      const atContact = blocker?.role && route.contactThreat?.get(unit.key)?.[end];
      let reached = atContact ? Math.max(threat?.[end - 1] || 0, atContact) : threat?.[end] || 0;
      if (holdAgainstRanged && route.aggroScreen && threat?.[end]) {
        reached = route.effectiveRangedThreat?.(unit, null, end) ?? threat[end];
        for (const guard of units) {
          if (guard === unit || !guard.block || guard.role < 1 || guard.ranged) continue;
          // Enemy targeting uses taunt, then the later initial deployment.
          // Normal fields deploy left columns first, top to bottom.
          const later = guard.col > unit.col || (guard.col === unit.col && guard.row < unit.row);
          if (guard.taunt < unit.taunt || (guard.taunt === unit.taunt && !later)) continue;
          if (guard.role < 2 && supportAt(guard, 'healing') < 0.25) continue;
          reached = Math.min(reached, route.aggroScreen(unit, guard, end));
        }
      }
      if (unit.concealed && unit !== blocker) reached *= 0.25;
      if (reached) score -= (0.16 + Math.min(0.16, unit.dps / 2200)) * reached / (1 + supportAt(unit, 'healing'));
    }
  }
  // Adjacent units only gain value where healing can actually reach them or they already share fire on a route.
  for (const unit of units) {
    if (!working.has(unit)) continue;
    score += 0.035 * Math.min(2, supportAt(unit, 'healing')) + 0.055 * Math.min(1.5, supportAt(unit, 'buff'));
  }
  if (line) {
    // Keep operators near one depth across both lanes. Allow ranged units a wider strip.
    for (const unit of units) {
      const offset = unit.col - line.col;
      const distance = Math.abs(offset) - (unit.ranged ? 2 : 1);
      if (distance <= 0) continue;
      // A high-tile shooter can advance if it fires before contact and no visible
      // ranged wave can reach it, even if enemies pass the first blocker.
      const safeAdvance = unit.ranged && unit.high && offset * line.advance > 0 && working.has(unit)
        && !routes.some(route => (route.threat?.get(unit.key)?.at(-1) || 0) > 0);
      if (!safeAdvance) lineCost += 0.38 * distance;
    }
  }
  const upper = contacts?.get('upper'), lower = contacts?.get('lower');
  if (upper?.weight && lower?.weight) {
    // [ASSUMED] Disparate depths make it harder for the same line to
    // cover both routes. Use the lighter lane to temper the pressure.
    const spread = Math.abs(upper.depth / upper.weight - lower.depth / lower.weight);
    lineCost += 0.08 * Math.min(upper.weight, lower.weight) * Math.max(0, spread - 1);
  }
  return score + 0.35 * Math.min(3, traitValue) - lineCost;
}

export function* refineWaveFormation(units, options, evaluate, passes = 2) {
  const current = [...units];
  let score = evaluate(current);
  for (let pass = 0; pass < passes; pass++) {
    let changed = false;
    for (let i = 0; i < current.length; i++) {
      const unit = current[i];
      const occupied = new Map(current.map((u, j) => [u.key, j]));
      let best;
      let tried = 0;
      for (const option of options.get(unit.uid)) {
        const j = occupied.get(option.key);
        const other = j != null && j !== i ? current[j] : null;
        const swaps = other ? options.get(other.uid).filter(u => u.key === unit.key) : [null];
        for (const swap of swaps) {
          current[i] = option;
          if (swap) current[j] = swap;
          const value = evaluate(current);
          if (value > score + 1e-6) { score = value; best = { option, j, swap }; }
          current[i] = unit;
          if (swap) current[j] = other;
          if (++tried % 16 === 0) yield;
        }
      }
      if (best) {
        current[i] = best.option;
        if (best.swap) current[best.j] = best.swap;
        changed = true;
      }
      yield;
    }
    if (!changed) break;
  }
  return current;
}
