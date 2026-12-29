// The match asks for a fresh export. The result carries its own copy, even after leaving the room.
import { useLayoutEffect, useMemo, useState } from '../../vendor/hooks.module.js';
import { N_, t } from '../../../shared/i18n.js';
import { botLabel } from '../browserBots.js';
import { data } from '../data.js';
import { net } from '../net.js';
import { html, Icon } from './components.js';
import { useLang } from './lang.js';
import { useExportAnchor, useJournalWindow } from './journalLayout.js';
import { ensureStyle } from './aiStyle.js';

// The native corner's width determines camera and shop layout. Never insert an unstyled
// control into the row, even if the stylesheet is slow or there is no room connection.
function useJournalStyle() {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const link = ensureStyle('/css/ai-match.css');
    if (!link) return undefined;
    const show = () => setReady(true);
    if (link.sheet) show();
    else link.addEventListener('load', show);
    return () => link.removeEventListener('load', show);
  }, []);
  return ready;
}

export function journalDownload(log, now = new Date()) {
  const exportedAt = now.toISOString();
  const code = log.roomCode;
  const room = typeof code === 'string' && /^[A-Z0-9]+$/i.test(code) ? code.toUpperCase() : 'LOCAL';
  const match = Number.isSafeInteger(log.matchNo) && log.matchNo > 0 ? log.matchNo : 1;
  const version = /^\d[\w.-]*$/.test(log.serverVersion ?? '') ? '-v' + log.serverVersion : '';
  const stamp = exportedAt.replaceAll(':', '-');
  const filename = `stronghold-operations-${room}-match-${match}${version}-${stamp}${log.partial ? '-partial' : ''}.json`;
  return { filename, snapshot: { ...log, exportedAt } };
}

export function downloadJournal(log, receipts = null) {
  const { snapshot, filename } = journalDownload(log);
  if (receipts) snapshot.privateRecovery = { server: location.origin, receipts };
  const link = document.createElement('a');
  const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
  link.href = url;
  link.download = receipts ? 'PRIVATE-' + filename : filename;
  try { link.click(); } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

export function JournalControls({ location = 'corner', log = null, detail = false }) {
  const [status, setStatus] = useState(null);
  const styled = useJournalStyle();
  const anchor = useExportAnchor(styled && location === 'corner', detail);
  if (!styled) return null;
  const label = t('导出操作日志');
  const text = location === 'settlement';
  async function save() {
    if (status === 'saving') return;
    setStatus('saving');
    try {
      if (log) downloadJournal(log);
      else await net.request('g.botOpsExport', {});
      setStatus(null);
    } catch { setStatus('error'); }
  }
  // fieldHost measures .gm__gear for the camera. This separate icon never enters that measurement.
  return html`<div ref=${anchor} class=${'gm-journal-control gm-journal-control--' + location}>
    <button type="button" class=${text ? 'gm-journal-control__action' : 'gm-journal-control__icon'}
      data-testid="journal-export" onClick=${save} disabled=${status === 'saving'} title=${label} aria-label=${label}>
      <svg class="icon" aria-hidden="true" viewBox="0 0 24 24" width="1em" height="1em" focusable="false">
        <path d="M11 3h2v9l3.5-3.5 1.4 1.4-5.9 5.9-5.9-5.9 1.4-1.4L11 12V3zM4 16h2v3h12v-3h2v5H4v-5z" />
      </svg>
      ${text ? html`<span>${label}</span>` : null}
    </button>
    ${status === 'error' ? html`<small role="status">${t('操作失败')}</small>` : null}
  </div>`;
}

export function journalBotOptions(players) {
  return (Array.isArray(players) ? players : []).filter((p) => p?.isBot && typeof p.playerId === 'string' && p.playerId
    && p.alive !== false && p.status !== 'left');
}

const kinds = {
  'g.infoReady': N_('确认本局信息'), 'g.bandSkip': N_('跳过选择'), 'g.diyBring': N_('选择自编'),
  'g.aiLoadout': N_('干员调配'), 'g.destroy': N_('销毁道具'), 'g.reward': N_('选择奖励'), 'g.choice': N_('确认选择'),
  'g.offer': N_('插件选择'), 'g.offerRefresh': N_('刷新'), 'g.spectatorReady': N_('已就绪'),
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
  if (event.kind === 'g.rerollVote') return event.action?.agree ? t('同意重刷') : t('拒绝重刷');
  if (event.kind === 'g.pause') return event.action?.on ? t('暂停') : t('继续作战');
  if (event.kind === 'g.autoplay') return event.action?.on ? t('暂离（AI 托管）') : t('返回战场');
  if (event.kind === 'freeze' && event.frozen === false) return t('解冻');
  if ((event.kind === 'g.ready' && event.action?.ready === false)
    || (event.kind === 'g.spectatorReady' && event.action?.on === false)) return t('取消准备');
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
  if (!id) return entry?.name || '';
  const table = entry?.item || entry?.kind === 'item' ? 'items' : 'chess';
  return data.lookup(table, id)?.name || data.lookup('bands', id)?.name || data.lookup('effects', id)?.name || entry?.name || id;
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

function eventText(e) {
  const text = [eventLabel(e)];
  text.push(e.kind === 'clientFallback' && Object.hasOwn(fallbackReason, e.reason) ? t(fallbackReason[e.reason]) : entryName(e));
  if (e.commandTarget) text.push('→', commandTargetLabel(e.commandTarget));
  if (e.targetId && e.outcome !== 'merged') text.push('→', e.targetName || data.lookup('chess', e.targetId)?.name || e.targetId);
  if (e.level) text.push('Lv.' + e.level);
  if (e.price != null && !(e.kind === 'shop' && e.funds != null)) text.push(e.price, t('资金'));
  if (e.to?.area === 'board') text.push(`(${e.to.row}, ${e.to.col})`, e.dir || e.to.dir);
  if (e.detail) text.push('·', e.detail);
  if (e.coin != null) text.push('·', t('赏金 {coin}', { coin: e.coin }));
  if (e.gain != null) text.push('+' + e.gain, t('资金'));
  if (e.funds != null) text.push('·', e.kind === 'shop' ? t('目前资金') : t('剩余资金'), e.funds);
  return text.filter((v) => v || v === 0).join(' ');
}

function JournalEvent({ entry }) {
  return html`<li>
    <span>${eventText(entry)}</span>
    ${entry.enemyKey ? html`<small class="gm-journal-enemies">${enemyName(entry.enemyKey)} ×${entry.count ?? 1}</small>` : null}
    ${entry.enemies?.length ? html`<div class="gm-journal-enemies">
      ${enemyGroups(entry.enemies).map((enemy) => html`<span key=${enemy.key}>
        ${enemyName(enemy.enemyKey)} ×${enemy.count} · ${enemy.gate === 'upper' ? t('上路') : t('下路')}
      </span>`)}
    </div>` : null}
    ${entry.slots?.length ? html`<ul class="gm-journal-shop">${entry.slots.map((slot, i) => {
      const name = entryName(slot) || '—';
      const label = slot?.price == null ? name : `${name} · ${slot.price} ${t('资金')}`;
      return html`<li key=${i} title=${label} aria-label=${label}>${slot?.price != null ? html`<b>${slot.price}</b> ` : null}${name}</li>`;
    })}</ul>` : null}
  </li>`;
}

function JournalRounds({ journal, id }) {
  const [selected, select] = useState(null);
  const history = journal.history ?? [];
  // The server keeps the last few rounds. If a selected one expires, resume following the live round.
  const index = history.findIndex((round) => round.round === selected);
  const page = history[index] ?? journal;
  const previous = history[(index < 0 ? history.length : index) - 1];
  const next = history[index + 1];
  const lang = useLang();
  // Dragging the panel must not rebuild hundreds of shop and equipment descriptions on every pointermove.
  const events = useMemo(() => (page.events ?? []).filter((e) => e.playerId === id)
    .map((entry) => html`<${JournalEvent} key=${entry.n} entry=${entry} />`), [page.events, id, lang]);
  return html`<nav aria-label=${t('回合')}>
    <button type="button" class="gm-journal-step" title=${t('上一回合')} aria-label=${t('上一回合')}
      disabled=${!previous} onClick=${() => select(previous.round)}>
      <${Icon} name="chevronLeft" /><span>${t('上一回合')}</span>
    </button>
    <b>R${page.round}</b>
    <button type="button" class="gm-journal-step" title=${t('下一回合')} aria-label=${t('下一回合')}
      disabled=${index < 0} onClick=${() => select(next?.round ?? null)}>
      <${Icon} name="chevronRight" /><span>${t('下一回合')}</span>
    </button>
    ${index < 0 ? null : html`<button type="button" class="gm-journal-current" onClick=${() => select(null)}>${t('当前回合')}</button>`}
  </nav>
  <ol key=${page.round}>${events}</ol>`;
}

export function AiJournalPanel({ bot, bots, journal, onSelect, phase }) {
  const [folded, setFolded] = useState(false);
  const visible = useJournalStyle() && !!(bot && journal);
  const { ref, style, start, move, release, resize } = useJournalWindow(visible, phase, folded);
  if (!visible) return null;
  const options = journalBotOptions(bots);
  const label = t('AI 操作日志');
  const toggle = folded ? t('展开') : t('收起');
  const strategy = bot.clientStrategy?.name ? botLabel(bot.clientStrategy) : bot.botStrategy;
  const choose = (e) => {
    const target = options.find((p) => p.playerId === e.currentTarget.value);
    // An unavailable board is refused by the native watch action. Keep showing the actual camera owner.
    e.currentTarget.value = bot.playerId;
    if (target && target.playerId !== bot.playerId) onSelect(target);
  };
  return html`<aside ref=${ref} class=${folded ? 'gm-ai-journal is-folded' : 'gm-ai-journal'} style=${style}
      aria-label=${label} onPointerMove=${move} onLostPointerCapture=${release}>
    <button type="button" class="gm-journal-fold" aria-label=${label + ' · ' + toggle} title=${toggle}
      aria-expanded=${!folded} onClick=${() => setFolded(!folded)}>
      ${folded ? label : null}<${Icon} name=${folded ? 'chevronLeft' : 'chevronRight'} />
    </button>
    <header onPointerDown=${(e) => start(e, false)}>
      <span class="gm-journal-title">${label}</span>
      ${options.length > 1 ? html`<select aria-label=${t('选择观战 AI')} value=${bot.playerId} onChange=${choose}>
        ${options.map((p) => html`<option key=${p.playerId} value=${p.playerId}>${p.name || t('AI 队友')}</option>`)}
      </select>` : html`<strong>${bot.name}</strong>`}
      ${strategy ? html`<span class="gm-journal-strategy" title=${strategy}>${strategy}</span>` : null}
    </header>
    <${JournalRounds} key=${bot.playerId} journal=${journal} id=${bot.playerId} />
    <button type="button" class="gm-journal-resize" aria-label=${t('调整日志窗口大小')} title=${t('调整日志窗口大小')}
      onPointerDown=${(e) => start(e, true)} onKeyDown=${resize}><span aria-hidden="true">↙</span></button>
  </aside>`;
}
