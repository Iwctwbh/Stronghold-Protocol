import { useEffect, useLayoutEffect, useMemo, useRef, useState } from '../../vendor/hooks.module.js';
import { t } from '../../../shared/i18n.js';
import { Button, Icon, html } from './components.js';

function actionLabel(kind) {
  switch (kind) {
    case 'shop': return t('商店开张');
    case 'refresh': return t('刷新');
    case 'commandRefresh': return t('策略刷新商店');
    case 'buy': return t('购买商品');
    case 'level': return t('升级调度中心');
    case 'band': return t('选择开局策略');
    case 'command': return t('使用策略主动技能');
    case 'commandPick': return t('选择策略主动技能');
    default: return kind;
  }
}

/** Attach purchases to the last shop snapshot for this player. */
export function botOpRows(events, seat, through) {
  const rows = [];
  let shop = null;
  for (const event of events) {
    if (event.n > through || event.seat !== seat) continue;
    const row = { event, sold: null };
    if (event.slots) {
      row.sold = new Set();
      shop = row;
    }
    if (event.kind === 'buy') shop?.sold.add(event.slot);
    rows.push(row);
  }
  return rows;
}

/** A replayable, explicitly partial snapshot of the public sanitized operation log. */
export function botOpsExportSnapshot(log, { exportedAt = new Date(), roomCode = null, version = null } = {}) {
  const history = Array.isArray(log?.history) ? log.history : [];
  const round = Number.isSafeInteger(log?.round) && log.round > 0 ? log.round : 1;
  const events = Array.isArray(log?.events) ? log.events : [];
  return {
    schema: 'stronghold-ai-operations-v1',
    partial: true,
    exportedAt: exportedAt instanceof Date ? exportedAt.toISOString() : new Date(exportedAt).toISOString(),
    roomCode: roomCode || null,
    version: version || null,
    rounds: [...history, { round, events }],
  };
}

export function downloadBotOps(log, meta = {}) {
  const snapshot = botOpsExportSnapshot(log, meta);
  const room = /^[A-Z0-9]+$/i.test(snapshot.roomCode || '') ? snapshot.roomCode.toUpperCase() : 'LOCAL';
  const stamp = snapshot.exportedAt.replace(/[:.]/g, '-');
  const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `stronghold-ai-operations-${room}-${stamp}-partial.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function BotOpsExport({ log, roomCode = null, version = null }) {
  if (!log) return null;
  const label = t('导出 AI 操作日志');
  return html`<button type="button" class="gm__gear gm__journal-export" data-testid="journal-export"
    aria-label=${label} title=${label} onClick=${() => downloadBotOps(log, { roomCode, version })}>
    <${Icon} name="download" /><span>${label}</span>
  </button>`;
}

export function BotOps({ log, gd, player }) {
  const [open, setOpen] = useState(true);
  const [played, setPlayed] = useState(0);
  const [selected, setSelected] = useState(null);
  const body = useRef(null);
  const followTail = useRef(true);
  const { events, interval } = log;
  const last = events.at(-1)?.n ?? 0;
  const next = interval > 0 ? events.find(e => e.n > played)?.n : null;
  useEffect(() => {
    if (next == null) return undefined;
    const timer = setTimeout(() => setPlayed(next), interval);
    return () => clearTimeout(timer);
  }, [next, interval]);

  const commands = useMemo(() => new Map(gd.list('bands').flatMap(band =>
    (band.skills || []).map(skill => [skill.effectId, skill.desc?.split('\n')[0] || band.name]))), [gd]);
  const name = offer => offer && ((offer.item ? gd.item(offer.id) : gd.chess(offer.id))?.name || offer.id);
  const history = log.history ?? (log.previous ? [log.previous] : []);
  const rounds = [...history.map(entry => entry.round), log.round];
  const archived = selected?.playerId === player.playerId ? history.find(entry => entry.round === selected.round) : null;
  const round = archived?.round ?? log.round;
  const index = rounds.indexOf(round);
  const historical = !!archived;
  const select = (target) => setSelected(target === log.round ? null : { playerId: player.playerId, round: target });
  useEffect(() => setSelected(null), [player.playerId]);
  const rows = archived ? botOpRows(archived.events, player.seat, Infinity)
    : botOpRows(events, player.seat, interval === 0 ? Infinity : played);
  const newest = rows.at(-1)?.event.n;
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    followTail.current = !body.current || body.current.scrollHeight <= body.current.clientHeight + 4;
  }, [player.playerId, round, open]);
  useLayoutEffect(() => {
    if (followTail.current && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [newest]);
  const band = player.bandId ? gd.band(player.bandId)?.name : null;
  return html`
    <aside class="gm__bot-ops" aria-label=${t('AI 操作日志')} data-testid="bot-ops" data-seat=${player.seat}>
      <header class="gm__bot-ops-head">
        <${Button} size="sm" variant="secondary" onClick=${() => setOpen(!open)} aria-expanded=${open}>${t('AI 操作日志')}<//>
        ${open ? html`<span>${player.name}</span>` : null}
      </header>
      ${open ? html`<div class="gm__bot-ops-head gm__bot-ops-rounds">
        <button type="button" disabled=${index <= 0} onClick=${() => select(rounds[index - 1])}>${t('上一回合')}</button>
        <span class="num">R${round} / R${log.round}</span>
        <button type="button" disabled=${!historical} onClick=${() => select(rounds[index + 1])}>${t('下一回合')}</button>
        <button type="button" disabled=${!historical} onClick=${() => setSelected(null)}>${t('当前回合')}</button>
      </div>` : null}
      ${open ? html`<div class="gm__bot-ops-body" ref=${body} onScroll=${e => {
        const el = e.currentTarget;
        followTail.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
      }}>
        ${band ? html`<p>${t('策略')} · ${band}</p>` : null}
        <ol class="gm__bot-ops-log" data-testid="bot-ops-log">
          ${rows.map(({ event, sold }) => html`<li key=${event.n} data-event=${event.kind}>
            <div class="gm__bot-ops-action">
              <strong>${actionLabel(event.kind)}</strong>
              <span>${event.kind === 'buy' ? name(event) : event.effectId ? commands.get(event.effectId) || event.effectId
                : event.kind === 'band' ? gd.band(event.id)?.name || event.id : event.level ? 'Lv.' + event.level : ''}</span>
              ${Number.isFinite(event.price) && event.kind !== 'shop' && event.kind !== 'commandRefresh' ? html`<span class="num">${event.price} ${t('资金')}</span>` : null}
            </div>
            ${event.slots ? html`<ol class="gm__bot-ops-shop" data-testid="bot-ops-shop">
              ${event.slots.map((offer, index) => html`<li key=${index} class=${sold.has(index) ? 'is-sold' : ''}>${name(offer) || '—'}</li>`)}
            </ol>` : null}
          </li>`)}
        </ol>
      </div>` : null}
      ${open && !historical && next != null ? html`<footer class="gm__bot-ops-head">
        <${Button} size="sm" variant="secondary" onClick=${() => { followTail.current = true; setPlayed(last); }}>${t('跳到最新操作')}<//>
      </footer>` : null}
    </aside>`;
}
