import { useEffect, useLayoutEffect, useRef, useState } from '../../vendor/hooks.module.js';
import { html, Icon } from './components.js';
import { t, N_ } from '../../../shared/i18n.js';
import { data } from '../data.js';
import { net } from '../net.js';
import { botLabel } from '../browserBots.js';

/** AI seats a spectator may inspect, in roster order. */
export function journalBotOptions(bots) {
  return (Array.isArray(bots) ? bots : []).filter((p) => p?.isBot && typeof p.playerId === 'string'
    && p.playerId && p.alive !== false && p.status !== 'left');
}

export function journalDownload(log, now = new Date()) {
  const exportedAt = now.toISOString();
  const stamp = exportedAt.replace(/:/g, '-');
  const room = /^[A-Z0-9]+$/i.test(log.roomCode) ? log.roomCode.toUpperCase() : 'LOCAL';
  const matchNo = Number.isSafeInteger(log.matchNo) && log.matchNo > 0 ? log.matchNo : 1;
  const version = /^\d[\w.-]*$/.test(log.serverVersion ?? '') ? '-v' + log.serverVersion : '';
  const partial = log.partial ? '-partial' : '';
  const filename = 'stronghold-operations-' + room + '-match-' + matchNo + version + '-' + stamp + partial + '.json';
  return { filename, snapshot: { ...log, exportedAt } };
}

export function downloadJournal(log, receipts = null) {
  const { filename, snapshot } = journalDownload(log);
  if (receipts) {
    snapshot.privateRecovery = { server: location.origin, receipts };
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = receipts ? 'PRIVATE-' + filename : filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function JournalControls({ log = null, location = 'corner' }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function exportLog() {
    setBusy(true);
    setError(false);
    try { await net.request('g.botOpsExport', {}); } catch { setError(true); }
    finally { setBusy(false); }
  }
  const compact = location === 'corner' || location === 'setup';
  // The board camera measures .gm__gear as part of the native toolbar (fieldHost.js).
  const buttonClass = location === 'corner' ? 'gm-journal-control__icon tapx' : compact ? 'gm__gear' : 'gm-journal-control__action';
  const label = t('导出操作日志');
  return html`<div class=${'gm-journal-control gm-journal-control--' + location}>
    <button type="button" data-testid="journal-export" class=${buttonClass} disabled=${busy}
      aria-label=${label} title=${label} onClick=${() => log ? downloadJournal(log) : exportLog()}>
      <svg class="icon" viewBox="0 0 24 24" width="1em" height="1em" aria-hidden="true" focusable="false">
        <path d="M11 3h2v9l3.5-3.5 1.4 1.4-5.9 5.9-5.9-5.9 1.4-1.4L11 12V3zM4 16h2v3h12v-3h2v5H4v-5z" />
      </svg>${compact ? null : html`<span>${label}</span>`}
    </button>
    ${error ? html`<small role="status">${t('操作失败')}</small>` : null}
  </div>`;
}

const kinds = {
  'g.infoReady': N_('确认本局信息'), 'g.bandSkip': N_('跳过选择'), 'g.diyBring': N_('选择自编'),
  'g.buy': N_('购买商品'), 'g.sell': N_('出售干员'), 'g.refresh': N_('刷新商店'),
  'g.freeze': N_('冻结商店'), 'g.levelUp': N_('升级商店'), 'g.command': N_('使用策略主动技能'),
  'g.commandChoice': N_('选择策略奖励'), 'g.band': N_('选择策略'), 'g.move': N_('移动干员'), 'g.art': N_('施放术法装置'),
  'g.ready': N_('已就绪'), clientFallback: N_('使用服务器后备策略'), 'g.equip': N_('装备道具'), 'g.unequip': N_('卸下道具'),
  freeze: N_('冻结商店'), sell: N_('出售干员'), commandRefresh: N_('刷新商店'), shop: N_('商店开张'), refresh: N_('刷新商店'), buy: N_('购买商品'), level: N_('升级商店'), band: N_('选择策略'),
  command: N_('使用策略主动技能'), commandPick: N_('选择策略奖励'), reward: N_('选中奖励'), enemyPreview: N_('敌情预览'),
};

const fallbackReason = {
  yield: N_('客户端交回操作'), timeout: N_('客户端超时'), disconnect: N_('客户端掉线'), limit: N_('本次动作达到上限'),
  error: N_('客户端策略异常'),
};
const enemyName = id => data.lookup('enemies', id)?.name || id;

function enemyGroups(enemies) {
  const groups = new Map();
  for (const enemy of enemies) {
    const key = enemy.enemyKey + ':' + enemy.gate;
    const previous = groups.get(key);
    if (previous) previous.count += enemy.count;
    else groups.set(key, { ...enemy, key });
  }
  return [...groups.values()];
}

export function eventLabel(event) {
  if (event.kind === 'equip') return event.outcome === 'merged' ? t('合成道具') : event.outcome === 'consumed' ? t('使用道具') : t('装备道具');
  if (event.kind === 'reward') {
    if (event.enemyKey) return t('选择悬赏敌人');
    if (event.source === 'draft' && event.item) return t('选择机变道具');
    if (event.source === 'draft' && event.cardKind === 'tactic') return t('选择机变战术');
    if (event.source === 'merge') return t('晋升奖励');
  }
  return Object.hasOwn(kinds, event.kind) ? t(kinds[event.kind]) : event.kind;
}

function entryName(entry) {
  const id = entry?.id ?? entry?.chessId ?? entry?.itemId;
  return [entry?.item || entry?.kind === 'item' ? 'items' : 'chess', 'bands', 'effects'].map(key => data.lookup(key, id)?.name).find(Boolean) || entry?.name || id || '';
}

function commandTargetLabel(target) {
  if (target.kind === 'tile') return '(' + target.row + ', ' + target.col + ')';
  if (target.kind === 'shop') {
    const slot = t('商店') + ' #' + (target.slot + 1);
    const name = entryName({ ...target, kind: target.offerKind });
    return name ? slot + ' · ' + name : slot;
  }
  return entryName(target) || t('干员') + ' #' + target.uid;
}

// Measure the actual HUD, including themed counters and the return-to-battle switch.
// Neither the board camera nor the normal player's layout depend on the journal.
function useJournalGutter(visible, phase) {
  const panel = useRef(null);
  useLayoutEffect(() => {
    const el = panel.current;
    if (!visible || !el) return undefined;
    const game = el.closest('.gm');
    const controls = game.querySelectorAll('.gm__effects, .dpbox, .chud__bottom, .gm__watching');
    const place = () => {
      let right = 0;
      let bottom = 0;
      for (const control of controls) {
        const box = control.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        if (control.matches('.chud__bottom, .gm__watching')) bottom = Math.max(bottom, Math.ceil(innerHeight - box.top) + 5);
        else right = Math.max(right, Math.ceil(innerWidth - box.left) + 6);
      }
      el.style.setProperty('--journal-right', right + 'px');
      el.style.setProperty('--journal-clearance', bottom + 'px');
    };
    // The open team panel observes the journal itself. Defer changes to the next
    // frame so a resize of the HUD cannot resize a sibling in the same observer pass.
    let frame = null;
    const observer = new ResizeObserver(() => {
      if (frame == null) frame = requestAnimationFrame(() => { frame = null; place(); });
    });
    for (const control of controls) observer.observe(control, { box: 'border-box' });
    observer.observe(game);
    place();
    return () => {
      observer.disconnect();
      if (frame != null) cancelAnimationFrame(frame);
    };
  }, [visible, phase]);
  return panel;
}

export function AiJournalPanel({ bot, bots = null, journal, onSelect = null, clockStyle = null, phase = null }) {
  const [selected, setRound] = useState(null);
  const [position, setPosition] = useState(null);
  const [folded, setFolded] = useState(false);
  const drag = useRef(null);
  const resize = useRef(null);
  const id = bot?.playerId;
  const options = journalBotOptions(bots);
  useEffect(() => setRound(null), [id]);
  // Re-dock in either direction when the phone layout changes. Its saved coordinates
  // could otherwise put the header under the full-size desktop bonds.
  useEffect(() => {
    if (!id) return undefined;
    let compact = innerHeight <= 500;
    const fit = () => {
      const changed = compact !== (innerHeight <= 500);
      compact = innerHeight <= 500;
      setPosition(p => !changed && p && p.left + (p.width ?? 300) <= innerWidth
        && p.top + (p.height ?? 192) <= innerHeight ? p : null);
    };
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [id]);
  const all = [...(journal?.history ?? []), ...(journal ? [{ round: journal.round, events: journal.events }] : [])];
  const index = Math.max(0, selected === null ? all.length - 1 : all.findIndex(x => x.round === selected));
  const page = all[index];
  const entries = folded ? [] : page?.events?.filter(e => e.playerId === id) ?? [];
  const panel = useJournalGutter(!!(bot && journal && page), phase);
  if (!bot || !journal || !page) return null;
  const strategy = bot.clientStrategy ? botLabel(bot.clientStrategy) : bot.botStrategy;
  const floor = () => innerHeight - (parseFloat(panel.current?.style.getPropertyValue('--journal-clearance')) || 0);
  function start(e) {
    if (e.button !== 0) return;
    const r = e.currentTarget.parentElement.getBoundingClientRect();
    drag.current = { id: e.pointerId, x: e.clientX - r.left, y: e.clientY - r.top, width: r.width, height: r.height };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e) {
    const active = drag.current;
    if (active?.id !== e.pointerId) return;
    const left = Math.min(Math.max(0, innerWidth - active.width), Math.max(0, e.clientX - active.x));
    const top = Math.min(Math.max(0, floor() - active.height), Math.max(0, e.clientY - active.y));
    setPosition(previous => ({ ...previous, left, top, right: 'auto' }));
  }
  function resizeTo(bounds, dx, dy) {
    const right = Math.min(innerWidth, Math.max(0, bounds.right));
    const top = Math.min(Math.max(0, innerHeight - 1), Math.max(0, bounds.top));
    const roomHeight = Math.max(0, floor() - top);
    const width = Math.min(right, Math.max(235, bounds.width + dx));
    const height = Math.min(roomHeight, Math.max(innerHeight <= 500 ? 164 : 192, bounds.height + dy));
    setPosition({ left: right - width, top, right: 'auto', width, height });
  }
  function startResize(e) {
    if (e.button !== 0) return;
    const bounds = e.currentTarget.parentElement.getBoundingClientRect();
    resize.current = { id: e.pointerId, x: e.clientX, y: e.clientY, bounds };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function moveResize(e) {
    const active = resize.current;
    if (active?.id === e.pointerId) resizeTo(active.bounds, active.x - e.clientX, e.clientY - active.y);
  }
  function keyResize(e) {
    const step = e.shiftKey ? 32 : 8;
    const dx = e.key === 'ArrowLeft' ? step : e.key === 'ArrowRight' ? -step : 0;
    const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    e.stopPropagation();
    resizeTo(e.currentTarget.parentElement.getBoundingClientRect(), dx, dy);
  }
  function choose(e) {
    const next = options.find((p) => p.playerId === e.currentTarget.value);
    if (!next || next.playerId === id) return;
    setRound(null);
    onSelect?.(next);
  }
  const style = position && !folded ? { ...position, '--journal-top': position.top + 'px' } : clockStyle;
  const label = t('AI 操作日志');
  const toggle = folded ? t('展开') : t('收起');
  const panelClass = folded ? 'gm-ai-journal is-folded' : position?.height ? 'gm-ai-journal is-resized' : 'gm-ai-journal';
  return html`<aside ref=${panel} class=${panelClass} style=${style} aria-label=${label}>
    <button type="button" class="gm-journal-fold" aria-label=${label + ' · ' + toggle} title=${toggle}
      aria-expanded=${!folded} onClick=${() => setFolded(v => !v)}>
      ${folded ? label : null}<${Icon} name=${folded ? 'chevronLeft' : 'chevronRight'} />
    </button>
    <header onPointerDown=${start} onPointerMove=${move} onLostPointerCapture=${() => { drag.current = null; }}>
      <span class="gm-journal-title">${label}</span>
      ${options.length > 1 ? html`<select aria-label=${t('选择观战 AI')} value=${id} onPointerDown=${(e) => e.stopPropagation()} onChange=${choose}>
        ${options.map((p) => html`<option key=${p.playerId} value=${p.playerId}>${p.name || t('AI 队友')}</option>`)}
      </select>` : html`<strong>${bot.name}</strong>`}
      ${strategy ? html`<span class="gm-journal-strategy" title=${strategy}>${strategy}</span>` : null}</header>
    <nav aria-label=${t('回合')}>
      <button type="button" class="gm-journal-step" aria-label=${t('上一回合')} title=${t('上一回合')}
        disabled=${index === 0} onClick=${() => setRound(all[index - 1].round)}>
        <${Icon} name="chevronLeft" /><span>${t('上一回合')}</span></button>
      <b>R${page.round}</b>
      <button type="button" class="gm-journal-step" aria-label=${t('下一回合')} title=${t('下一回合')}
        disabled=${index >= all.length - 1} onClick=${() => setRound(index + 1 === all.length - 1 ? null : all[index + 1].round)}>
        <${Icon} name="chevronRight" /><span>${t('下一回合')}</span></button>
      ${selected === null ? null : html`<button type="button" class="gm-journal-current" onClick=${() => setRound(null)}>${t('当前回合')}</button>`}</nav>
    <ol>${entries.map(e => html`<li key=${e.n}>
      <span>${eventLabel(e)} ${e.kind === 'clientFallback' && fallbackReason[e.reason] ? t(fallbackReason[e.reason]) : entryName(e)}${e.commandTarget ? ' → ' + commandTargetLabel(e.commandTarget) : ''}${e.targetId && e.outcome !== 'merged' ? ' → ' + (e.targetName || data.lookup('chess', e.targetId)?.name || e.targetId) : ''} ${e.level ? 'Lv.' + e.level : ''} ${e.price != null && !(e.kind === 'shop' && e.funds != null) ? e.price + ' ' + t('资金') : ''} ${e.to?.area === 'board' ? '(' + e.to.row + ', ' + e.to.col + ') ' + (e.dir || e.to.dir || '') : ''}${e.detail ? ' · ' + e.detail : ''}</span>
      ${e.coin != null ? html`<span> · ${t('赏金 {coin}', { coin: e.coin })}</span>` : null}
      ${e.gain != null ? html`<span> +${e.gain} ${t('资金')}</span>` : null}
      ${e.funds != null ? html`<span> · ${e.kind === 'shop' ? t('目前资金') : t('剩余资金')} ${e.funds}</span>` : null}
      ${e.enemyKey ? html`<small class="gm-journal-enemies">${enemyName(e.enemyKey)} ×${e.count ?? 1}</small>` : null}
      ${e.enemies?.length ? html`<div class="gm-journal-enemies">${enemyGroups(e.enemies).map(enemy => html`<span key=${enemy.key}>${enemyName(enemy.enemyKey)} ×${enemy.count} · ${enemy.gate === 'upper' ? t('上路') : t('下路')}</span>`)}</div>` : null}
      ${e.slots?.length ? html`<ul class="gm-journal-shop">${e.slots.map((slot, i) => {
        const name = entryName(slot) || '—';
        const label = slot?.price == null ? name : name + ' · ' + slot.price + ' ' + t('资金');
        return html`<li key=${i} title=${label}>${slot?.price != null ? html`<b>${slot.price}</b> ` : null}${name}</li>`;
      })}</ul>` : null}
    </li>`)}</ol>
    <button type="button" class="gm-journal-resize" aria-label=${t('调整日志窗口大小')} title=${t('调整日志窗口大小')}
      onPointerDown=${startResize} onPointerMove=${moveResize} onLostPointerCapture=${() => { resize.current = null; }}
      onKeyDown=${keyResize}><span aria-hidden="true">↙</span></button>
  </aside>`;
}
