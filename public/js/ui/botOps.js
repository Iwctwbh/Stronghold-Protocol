import { useEffect, useMemo, useState } from '../../vendor/hooks.module.js';
import { t } from '../../../shared/i18n.js';
import { Button, html } from './components.js';

function actionLabel(kind) {
  switch (kind) {
    case 'shop': return t('商店开张');
    case 'refresh': return t('刷新');
    case 'buy': return t('购买商品');
    case 'level': return t('升级调度中心');
    case 'band': return t('选择开局策略');
    case 'command': return t('使用策略主动技能');
    case 'commandPick': return t('选择策略主动技能');
    default: return kind;
  }
}

export function BotOps({ log, gd, players }) {
  const [open, setOpen] = useState(true);
  const [seat, setSeat] = useState(0);
  const [played, setPlayed] = useState(0);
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
  const visible = events.filter(event => event.seat === seat && (interval === 0 || event.n <= played));
  const shop = visible.findLast(event => event.slots);
  const bought = new Set(visible.filter(event => event.kind === 'buy' && event.n > (shop?.n ?? 0)).map(event => event.slot));
  const player = players.find(p => p.seat === seat);
  const band = player?.bandId ? gd.band(player.bandId)?.name : null;
  return html`
    <aside class="gm__bot-ops" aria-label=${t('AI 操作日志')} data-testid="bot-ops">
      <header class="gm__bot-ops-head">
        <${Button} size="sm" variant="secondary" onClick=${() => setOpen(!open)} aria-expanded=${open}>${t('AI 操作日志')}<//>
        ${open ? html`<select aria-label=${t('AI 席位')} value=${seat} onChange=${e => setSeat(Number(e.currentTarget.value))}>
          ${players.map(p => html`<option key=${p.seat} value=${p.seat}>${p.name}</option>`)}
        </select>` : null}
      </header>
      ${open ? html`<div class="gm__bot-ops-body">
        ${band ? html`<p>${t('策略')} · ${band}</p>` : null}
        ${shop ? html`<div class="gm__bot-ops-shop" data-testid="bot-ops-shop">
          <p>${t('商店阶级')} ${shop.level}</p>
          <ol>${shop.slots.map((offer, index) => html`<li key=${index} class=${bought.has(index) ? 'is-sold' : ''}>${name(offer) || '—'}</li>`)}</ol>
        </div>` : null}
        <ol class="gm__bot-ops-log" data-testid="bot-ops-log">
          ${visible.slice(-16).reverse().map(event => html`<li key=${event.n}>
            <strong>${actionLabel(event.kind)}</strong>
            <span>${event.kind === 'buy' ? name(event) : event.effectId ? commands.get(event.effectId) || event.effectId
              : event.kind === 'band' ? gd.band(event.id)?.name || event.id : event.level ? 'Lv.' + event.level : ''}</span>
            ${Number.isFinite(event.price) && event.kind !== 'shop' ? html`<span class="num">${event.price} ${t('资金')}</span>` : null}
          </li>`)}
        </ol>
        ${next != null ? html`<${Button} size="sm" variant="secondary" onClick=${() => setPlayed(last)}>${t('跳到最新操作')}<//>` : null}
      </div>` : null}
    </aside>`;
}
