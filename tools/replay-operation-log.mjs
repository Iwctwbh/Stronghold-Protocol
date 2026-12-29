#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { getVersionData, setData } from '../server/data.js';
import { TICK } from '../server/sim/constants.js';
import { APP_VERSION } from '../shared/constants.js';

const [source, roundText, fieldId, destination] = process.argv.slice(2);
if (!source || !roundText || !fieldId || !destination) {
  console.error('Usage: node tools/replay-operation-log.mjs LOG.json ROUND FIELD OUTPUT.html');
  process.exit(2);
}
const log = JSON.parse(readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
if (log.replay?.schema !== 1) throw new Error('This log has no battle replay data.');
if (log.serverVersion && log.serverVersion !== APP_VERSION) {
  throw new Error('Use the game version that wrote this log: ' + log.serverVersion);
}
const spec = log.replay.battles.find(field => field.round === Number(roundText) && field.fieldId === fieldId);
if (!spec) {
  const available = log.replay.battles.map(field => 'R' + field.round + ' ' + field.fieldId).join(', ');
  throw new Error('Field not found. Available fields: ' + available);
}
const data = getVersionData(spec.version ?? log.version);
setData(data);
const { setGameData } = await import('../server/sim/content/support/index.js');
setGameData(data);
const { createBattleFromSpec } = await import('../server/sim/spec.js');
const battle = createBattleFromSpec(spec, data, { quiet: true, recordEvents: false });
battle.start();

const combat = (log.rounds.find(row => row.round === spec.round)?.events ?? []).filter(event =>
  event.kind === 'combat' && (event.fieldId === fieldId || (spec.kind === 'unite' && event.fieldId === 'unite')));
const expectedKills = combat.length ? combat.reduce((sum, event) => sum + event.kills, 0) : null;
// A lone field owns all damage. Its server clock can lead the client's simulation,
// so applying its own acknowledgements as remote damage can end a replay early.
const pool = (log.replay.bossPool ?? []).filter(sample => sample.round === spec.round
  && Number.isFinite(sample.elapsed?.[fieldId])
  && (Object.keys(sample.elapsed).length > 1 || Object.keys(sample.acked ?? {}).length > 1))
  .sort((a, b) => a.elapsed[fieldId] - b.elapsed[fieldId]);
const recordedTime = Number.isFinite(combat[0]?.seconds) ? combat[0].seconds : null;
// Results store milliseconds while the engine advances in 1/30 s ticks.
const limit = recordedTime == null ? spec.timeLimit ?? 120 : Math.round(recordedTime / TICK) * TICK;
const bounds = battle.rect;
const frames = [];
function sample() {
  frames.push({ t: Math.round(battle.time * 100) / 100, killed: battle.killed, total: battle.total,
    units: battle.units.filter(unit => unit.alive && unit.deployed !== false).map(unit => ({
      x: unit.x, y: unit.y, dir: unit.dir, ally: unit.side === 'ally', name: unit.name || unit.defId,
      hp: Math.max(0, Math.min(1, unit.hp / Math.max(1, unit.s.maxHp))),
    })) });
}
sample();
let next = 0;
for (let tick = 1; tick <= 111000 && !battle.finished && battle.time < limit - 1e-7; tick++) {
  while (next < pool.length && pool[next].elapsed[fieldId] <= battle.time + 1e-7) {
    const frame = pool[next++];
    battle.sharedBoss?.sync?.(frame.hp, frame.acked?.[fieldId]);
  }
  battle.step();
  if (tick % 6 === 0) sample();
}
if (frames.at(-1).t !== Math.round(battle.time * 100) / 100) sample();
const stage = data.stages[spec.stageId];
const cells = Array.from({ length: bounds.r1 - bounds.r0 + 1 }, (_, i) =>
  Array.from({ length: bounds.c1 - bounds.c0 + 1 }, (_, j) => {
    const tile = stage?.tiles?.[stage.rows?.[bounds.r1 - i]?.[bounds.c0 + j]];
    return [tile?.heightType ?? tile?.height, tile?.tileKey];
  }));
const payload = JSON.stringify({
  label: 'R' + spec.round + ' · ' + fieldId + ' · ' + (stage?.name ?? spec.stageId),
  bounds, cells, frames,
}).replace(/</g, '\\u003c');

const template = [
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">',
  '<title>战斗回放</title><style>',
  'body{background:#121c26;color:#deecf4;font:16px system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem}',
  'canvas{display:block;width:100%;height:auto;background:#192635;margin:1rem 0}button,input{font:inherit}input{width:56%;vertical-align:middle}',
  '</style><h1 id="title">战斗回放</h1><canvas aria-label="战场与单位位置"></canvas>',
  '<button id="play">播放</button> <input id="seek" aria-label="战斗时间" type="range" min="0" value="0"> <output></output>',
  '<script id="record" type="application/json">__REPLAY_DATA__</script>',
  '<script>',
  'const {label,bounds,cells,frames}=JSON.parse(document.querySelector("#record").textContent);',
  'const canvas=document.querySelector("canvas"), ctx=canvas.getContext("2d"), seek=document.querySelector("input"), play=document.querySelector("button");',
  'const tile=78, pad=8, {r1,c0}=bounds; canvas.width=cells[0].length*tile+pad*2;canvas.height=cells.length*tile+pad*2;',
  'document.querySelector("h1").textContent=label;seek.max=frames.length-1;',
  'const dirs={RIGHT:"→",LEFT:"←",UP:"↑",DOWN:"↓"};',
  'function draw(){const f=frames[+seek.value];ctx.clearRect(0,0,canvas.width,canvas.height);',
  'cells.forEach((row,i)=>row.forEach(([height,key],j)=>{ctx.fillStyle=key==="tile_infection"?"#6f5230":key==="tile_start"?"#694042":key==="tile_end"?"#2f5674":height==="HIGH"?"#3d5065":"#25394a";ctx.fillRect(pad+j*tile,pad+i*tile,tile-1,tile-1)}));',
  'for(const u of f.units){const x=pad+(u.x-c0+0.5)*tile,y=pad+(r1-u.y+0.5)*tile;ctx.fillStyle=u.ally?"#64d6bc":"#f09180";',
  'ctx.beginPath();ctx.arc(x,y,12,0,Math.PI*2);ctx.fill();ctx.fillStyle="#101820";ctx.font="bold 16px sans-serif";ctx.textAlign="center";ctx.fillText(dirs[u.dir]||"",x,y+6);',
  'ctx.fillStyle="#e6f0fa";ctx.font="13px sans-serif";ctx.fillText(u.name,x,y+29,tile);ctx.fillStyle="#bce983";ctx.fillRect(x-15,y-19,30*u.hp,4)}',
  'document.querySelector("output").value=f.t.toFixed(2)+" s";}',
  'let timer;function stop(){clearInterval(timer);timer=null;play.textContent="播放"}',
  'play.onclick=()=>{if(timer){stop();return}if(+seek.value===frames.length-1)seek.value=0;play.textContent="暂停";',
  'timer=setInterval(()=>{if(+seek.value>=frames.length-1){stop();return}seek.value=+seek.value+1;draw()},200)};',
  'seek.oninput=draw;draw();',
  '</script></html>',
].join('\n');
writeFileSync(destination, template.replace('__REPLAY_DATA__', () => payload), { flag: 'wx' });
console.log(JSON.stringify({ fieldId, round: spec.round, map: spec.stageId, frames: frames.length,
  seconds: battle.time, killed: battle.result()?.killed, expectedSeconds: recordedTime, expectedKills }));
