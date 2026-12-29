import { useState, useEffect, useLayoutEffect, useRef } from '../../vendor/hooks.module.js';
import { t } from '../../../shared/i18n.js';
import { DEFAULT_VERSION, versionById } from '../../../shared/versions.js';
import { html } from '../ui/components.js';
import { downloadJournal, eventLabel } from '../ui/operationJournal.js';
import { listArchives, loadArchive, deleteArchive } from '../localArchive.js';
import { recoveryReceipt, resumeRoom } from '../recoveryBackup.js';
import { net } from '../net.js';
import { store, useStore } from '../store.js';
import { data, useData } from '../data.js';
import { contentSet, simContent } from '../content.js';
import { versionContentStatus, shownVersion, versionLabel } from '../versions.js';
import { toast } from '../ui/toasts.js';

function archiveStatus(row) {
  if (row.reason) return row.reason;
  if (row.recoveryOnly) return t('仅有恢复包');
  return row.partial ? t('未结算') : t('已结算');
}

function BattleView({ spec, log, playing, speed, onEnd }) {
  const host = useRef(null);
  const control = useRef(null);
  control.current = { playing, speed, onEnd };
  const [failed, setFailed] = useState(false);
  const ready = useData('assets', 'stages', 'chess', 'enemies', 'backups');
  const version = log.version || DEFAULT_VERSION;
  const shown = useStore(shownVersion);
  const loaded = useStore(c => version === DEFAULT_VERSION ? c.kind !== 'version'
    : versionContentStatus(c, version) === 'ready', Object.is, contentSet);
  useEffect(() => {
    if (!ready || shown !== version || !loaded) return;
    let active = true, view, worker, raf, timer, clock = 0, busy = true, last = 0, carry = 0;
    const fail = () => {
      if (active) setFailed(true);
      worker?.terminate();
      cancelAnimationFrame(raf);
      clearTimeout(timer);
    };
    (async () => {
      const [{ createFieldView }, { createAssets }] = await Promise.all([import('../render/app.js'), import('../assets.js')]);
      if (!active) return;
      const stage = data.lookup('stages', spec.stageId);
      const content = simContent();
      if (!stage || (version !== DEFAULT_VERSION && (!content || content.version !== version)) || content?.scripts?.length) return fail();
      const assets = createAssets();
      assets.seed(data.getRaw('assets'));
      view = await createFieldView(host.current, { data, assets, playbackTime: () => clock,
        settings: { quality: 'high', damageNumbers: true, officialFx: 'lite' } });
      if (!active) { view.destroy(); return; }
      await view.setBoardMode('3d');
      if (!active) return;
      view.setStage(stage);
      worker = new Worker(new URL('../battle/archiveWorker.js', import.meta.url), { type: 'module' });
      const post = msg => {
        busy = true;
        timer = setTimeout(fail, 20000);
        worker.postMessage(msg);
      };
      const tick = now => {
        if (!active) return;
        if (control.current.playing) carry += Math.min(0.15, (now - last) / 1000) * 30 * control.current.speed;
        last = now;
        if (!busy && carry >= 1 && control.current.playing) {
          const steps = Math.min(24, Math.floor(carry));
          carry -= steps;
          post({ steps });
        }
        raf = requestAnimationFrame(tick);
      };
      worker.onerror = fail;
      worker.onmessage = ({ data: f }) => {
        if (!active) return;
        clearTimeout(timer);
        if (f.failed) return fail();
        try {
          const { fieldId, kind } = spec;
          if (f.meta) {
            view.enterBattle({ ...f.meta, fieldId, kind, stageId: spec.stageId, rect: f.meta.rect ?? spec.rect });
            view.setCamera(kind, { rect: f.meta.rect ?? spec.rect, instant: true });
            view.setLocalFeed({ on: true, speed: 1 });
            view.debug.interp.update = () => view.debug.interp.snapToNewest();
            last = performance.now();
            raf = requestAnimationFrame(tick);
          }
          clock = f.snap.t;
          view.pushEvents({ t: 'b.ev', fieldId, gt: clock, ev: f.ev });
          view.pushSnapshot({ ...f.snap, t: 'b.snap', fieldId, gt: clock });
          busy = false;
          if (f.done) { cancelAnimationFrame(raf); worker.terminate(); control.current.onEnd(); }
        } catch { fail(); }
      };
      const seconds = log.rounds.find(r => r.round === spec.round)?.events.find(e =>
        e.kind === 'combat' && (e.fieldId === spec.fieldId || (spec.kind === 'unite' && e.fieldId === 'unite')))?.seconds;
      post({ spec, seconds, samples: log.replay.bossPool || [], content });
    })().catch(fail);
    return () => { active = false; fail(); view?.destroy(); };
  }, [ready, shown, loaded, spec, log, version]);
  return html`<div class="archive-stage" ref=${host}>${failed || !loaded || shown !== version
    ? html`<span>${t('请确认游戏版本和战场资源可用')}</span>` : null}</div>`;
}

function Reader({ entry, back, close }) {
  const { log, receipts } = entry;
  useData('chess', 'items');
  const [index, at] = useState(Math.max(0, log.rounds.length - 1));
  const [field, choose] = useState(0);
  const [playing, play] = useState(false);
  const [ended, end] = useState(false);
  const [reset, restart] = useState(0);
  const [speed, rate] = useState(1);
  const [code, setCode] = useState('');
  const [busy, wait] = useState(false);
  const row = log.rounds[index];
  const fields = (log.replay?.battles ?? []).filter(b => b.round === row.round);
  const spec = fields[field];
  const open = receipts[row.round + 'open'], ready = receipts[row.round + 'ready'];
  const resetView = () => { play(false); end(false); restart(reset + 1); };
  const go = i => { at(i); choose(0); resetView(); };
  async function resume(receipt, join) {
    wait(true);
    try {
      await resumeRoom(net, receipt, join ? code : null);
      close();
    } catch { toast(t('无法恢复，请检查原局是否已结束、存档是否有效及房间码'), 'error'); }
    finally { wait(false); }
  }
  return html`<section class="archive">
    <div class="archive-bar"><button onClick=${back}>${t('返回')}</button><strong>${String(log.roomCode)} · ${versionLabel(log.version)} · v${String(log.serverVersion || "—")} · R${row.round}</strong>
      <button disabled=${!index} onClick=${() => go(index - 1)}>${t('上一回合')}</button>
      <button disabled=${index + 1 >= log.rounds.length} onClick=${() => go(index + 1)}>${t('下一回合')}</button>
      <button onClick=${() => downloadJournal(log)}>${t('导出操作日志')}</button>
      ${Object.keys(receipts).length ? html`<button onClick=${() => {
        if (globalThis.confirm(t('包含四席手牌、商店和随机状态，仅限可信成员使用。继续导出？'))) downloadJournal(log, receipts);
      }}>${t('导出私人存档')}</button>` : null}</div>
    ${open || ready ? html`<div class="archive-bar">
      <button disabled=${busy || !open} onClick=${() => resume(open, false)}>${t('从整备开始续玩')}</button>
      <button disabled=${busy || !ready} onClick=${() => resume(ready, false)}>${t('从开战前续玩')}</button>
      <input maxlength="4" placeholder=${t('同盟密钥')} value=${code} onInput=${e => setCode(e.target.value.toUpperCase())} />
      <button disabled=${busy || code.length !== 4} onClick=${() => resume(ready || open, true)}>${t('加入恢复房间')}</button>
    </div>` : null}
    ${spec ? html`<div class="archive-bar">${fields.map((b, i) => html`<button class=${i === field ? 'selected' : ''}
        onClick=${() => { choose(i); resetView(); }}>${b.players.map(p => log.seats?.find(s => s.playerId === p.playerId)?.name || p.playerId).join(' + ') || b.fieldId}</button>`)}
      <button onClick=${() => { if (ended) resetView(); play(!playing); }}>${playing ? t('暂停') : t('播放')}</button>
      <button onClick=${resetView}>${t('重放')}</button>
      <button onClick=${() => rate(speed >= 4 ? 0.5 : speed * 2)}>${speed}×</button></div>` : null}
    <div class="archive-split">${spec ? html`<div><${BattleView} key=${reset} spec=${spec} log=${log} playing=${playing} speed=${speed}
      onEnd=${() => { end(true); play(false); }} />
      ${spec.players.map(p => html`<p>${(p.units || []).map(u => data.lookup('chess', u.chessId ?? u.id)?.name || u.chessId || u.id || u.defId).join(' · ')}</p>`)}</div>`
      : html`<p>${t('本回合没有战斗数据')}</p>`}
      <div class="archive-events">${row.events.map(e => html`<details><summary>P${e.seat + 1} · ${e.kind === 'combat' ? t('战斗统计') : eventLabel(e)} ${data.lookup('chess', e.id)?.name || data.lookup('items', e.id)?.name || String(e.id || '')}</summary>
        <pre>${JSON.stringify(e, null, 2)}</pre></details>`)}</div></div>
  </section>`;
}

export function Archives({ close }) {
  const [rows, set] = useState([]);
  const [entry, select] = useState(null);
  const active = useRef(true);
  const generation = useRef(0);
  const refresh = () => listArchives().then(rows => {
    if (active.current) set(rows);
  }).catch(() => { if (active.current) toast(t('本地存档读取失败'), 'error'); });
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; store.set({ replayVersion: null }); };
  }, []);
  useEffect(() => { refresh(); }, []);
  function show(value) {
    const log = value.log;
    if (!log?.rounds?.length || !Array.isArray(log.rounds) || !log.rounds.every(r => Array.isArray(r?.events) && r.events.every(e => typeof e?.kind === 'string' && (e.id == null || typeof e.id === 'string' || typeof e.id === 'number')))
      || log.rounds.length > 128 || log.rounds.some(r => !Number.isInteger(r.round) || r.events.length > 2048)
      || !Array.isArray(log.seats) || !log.seats.every(s => typeof s?.name === 'string')
      || (log.version && !versionById(log.version)) || (log.replay && (!Array.isArray(log.replay.battles) || log.replay.battles.length > 160
        || !log.replay.battles.every(b => typeof b?.stageId === 'string' && typeof b.fieldId === 'string' && Array.isArray(b.players) && b.players.length <= 4
          && b.players.every(p => p && Array.isArray(p.units) && p.units.length < 512 && p.units.every(Boolean)))))) throw Error('log');
    store.set({ replayVersion: log.version || DEFAULT_VERSION });
    select(value);
  }
  async function read(action) {
    // A file or IndexedDB read may finish after the viewer closed or a later selection opened.
    const request = ++generation.current;
    try {
      const value = await action();
      if (active.current && request === generation.current) show(value);
    } catch {
      if (active.current && request === generation.current) toast(t('本地存档读取失败'), 'error');
    }
  }
  if (entry) return html`<${Reader} entry=${entry} close=${close} back=${() => { select(null); store.set({ replayVersion: null }); }} />`;
  return html`<section class="archive">
    <div class="archive-bar"><label>${t('导入操作日志')} <input type="file" accept=".json" onChange=${e => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) read(async () => {
        if (file.size > 64 * 1024 * 1024) throw Error('size');
        const { privateRecovery, ...log } = JSON.parse(await file.text());
        const receipts = {};
        if (privateRecovery) {
          for (const [key, receipt] of Object.entries(privateRecovery.receipts || {})) {
            if (!/^\d{1,3}(open|ready)$/.test(key)) continue;
            const parsed = recoveryReceipt(typeof receipt === 'string' && privateRecovery.backups?.[key]
              ? { ticket: receipt, backup: privateRecovery.backups[key] } : receipt);
            if (parsed && (privateRecovery.server === location.origin || parsed.backup?.format === 'sp-recovery-backup/3')) receipts[key] = parsed.backup ? parsed : parsed.ticket;
          }
        }
        return { log, receipts };
      });
    }} /></label></div>
    <p>${t('本机保留最近 10 局。新版私人存档可在同版本新服续玩，队友用房间码加入。操作日志仅供回放。')}</p>
    ${rows.map(r => html`<div class="archive-bar"><strong>${r.code} · R${r.round}</strong> ${new Date(r.time).toLocaleString()} · ${versionLabel(r.version)}
      ${archiveStatus(r)} · ${r.seats.map(s => s.name).join(' / ')}
      <button onClick=${() => read(() => loadArchive(r.id))}>${t('查看')}</button>
      <button onClick=${async () => { if (globalThis.confirm(t('删除此存档？'))) { await deleteArchive(r.id); refresh(); } }}>${t('删除')}</button>
    </div>`)}
  </section>`;
}
