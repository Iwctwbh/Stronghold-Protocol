import { useEffect, useLayoutEffect, useMemo, useRef, useState } from '../../vendor/hooks.module.js';
import { t } from '../../../shared/i18n.js';
import { Button, html } from './components.js';

function actionLabel(kind) {
  switch (kind) {
    case 'shop': return t('商店开张');
    case 'refresh': return t('刷新');
    case 'commandRefresh': return t('策略刷新商店');
    case 'buy': return t('购买商品');
    case 'level': return t('升级调度中心');
    case 'band': return t('选择开局策略');
    case 'command': return t('使用策略主动技能');
    case 'clientFallback': return t('切回内置 AI');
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

const botName = player => player.clientBot ? `${player.clientBot.name} v${player.clientBot.version}`
  : player.botStrategy === 'adaptive' ? 'Adaptive'
  : player.botStrategy === 'ioleta' ? 'Ioleta'
  : player.botStrategy === 'ioleta-adaptive' ? t('Ioleta 自适应')
  : player.botStrategy && player.botStrategy !== 'legacy' ? player.botStrategy : t('原版 AI');

export function BotOps({ log, gd, players, watchedId, autoOpen }) {
  const [open, setOpen] = useState(autoOpen);
  const [selectedSeat, setSelectedSeat] = useState(null);
  const [played, setPlayed] = useState(0);
  const [selected, setSelected] = useState(null);
  const body = useRef(null);
  const followTail = useRef(true);
  const { events, interval } = log;
  const history = log.history ?? (log.previous ? [log.previous] : []);
  const seatsWithEvents = new Set([...history.flatMap(entry => entry.events), ...events].map(event => event.seat));
  const botSeats = players.filter(p => p.isBot || p.botStrategy || seatsWithEvents.has(p.seat));
  const player = botSeats.find(p => p.seat === selectedSeat) ?? botSeats.find(p => p.playerId === watchedId)
    ?? botSeats.find(p => p.alive) ?? botSeats[0];
  const playerId = player?.playerId;
  useEffect(() => setSelectedSeat(null), [watchedId]);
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
  const rounds = [...history.map(entry => entry.round), log.round];
  const archived = selected && selected.playerId === playerId ? history.find(entry => entry.round === selected.round) : null;
  const round = archived?.round ?? log.round;
  const index = rounds.indexOf(round);
  const historical = !!archived;
  const select = (target) => setSelected(target === log.round ? null : { playerId, round: target });
  useEffect(() => setSelected(null), [playerId]);
  const rows = player ? (archived ? botOpRows(archived.events, player.seat, Infinity)
    : botOpRows(events, player.seat, interval === 0 ? Infinity : played)) : [];
  const newest = rows.at(-1)?.event.n;
  useLayoutEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    followTail.current = !body.current || body.current.scrollHeight <= body.current.clientHeight + 4;
  }, [playerId, round, open]);
  useLayoutEffect(() => {
    if (followTail.current && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [newest]);
  const band = player?.bandId ? gd.band(player.bandId)?.name : null;
  return html`
    <aside class="gm__bot-ops" aria-label=${t('AI 操作日志')} data-testid="bot-ops" data-seat=${player?.seat}>
      <header class="gm__bot-ops-head">
        <${Button} size="sm" variant="secondary" onClick=${() => setOpen(!open)} aria-expanded=${open}>${t('AI 操作日志')}<//>
        ${open && player ? html`<select aria-label=${t('AI 策略')} value=${String(player.seat)}
          onChange=${e => setSelectedSeat(Number(e.currentTarget.value))}>
          ${botSeats.map(p => html`<option key=${p.seat} value=${p.seat}>${p.name} · ${botName(p)}</option>`)}
        </select>` : null}
        ${!open && player ? html`<span>${botName(player)}</span>` : null}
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
