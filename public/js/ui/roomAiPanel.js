import { Button, Icon, html } from './components.js';
import { toast } from './toasts.js';
import { SHORT_SCREEN_QUERY, useMediaQuery } from './device.js';
import { useEffect, useRef, useState } from '../../vendor/hooks.module.js';
import { t } from '../../../shared/i18n.js';
import { ROOM_BOTS } from '../../../shared/roomAi.js';
import { botLabel, hasBrowserBot, readBrowserBot } from '../browserBots.js';

const optionKey = (playerId, build) => playerId + ':' + build;

// A guest viewing a default server bot gets the original card and its original styles.
export function showBotSeatStrategy(ai, index, host) {
  return !!ai && (host || !!ai.assignments[index] || (ai.strategies[index] ?? 'default') !== 'default');
}

export function BotSeatStrategy({ room, index, myId, host, busy, request }) {
  const ai = room.ai;
  const assigned = ai.assignments[index];
  const value = assigned ? optionKey(assigned.playerId, assigned.build) : ai.strategies[index] ?? 'default';
  // The server remembers the assignment across a reload. Only the operator can tell
  // if the package is still available in this page's in-memory folder cache.
  const local = assigned && assigned.playerId === myId;
  const missing = local && !hasBrowserBot(assigned.build);
  // In a resumed game an absent human's stand-in only supports server strategies.
  const builds = room.seats[index]?.recoveryPlaceholder ? []
    : ai.packages.filter(p => p.playerId !== myId || hasBrowserBot(p.build) || optionKey(p.playerId, p.build) === value);
  const select = e => {
    const strategy = e.currentTarget.value;
    const pack = builds.find(p => optionKey(p.playerId, p.build) === strategy);
    if (pack) return request('room.aiAssign', { seat: index, playerId: pack.playerId, build: pack.build });
    return request('room.setBotStrategy', { seat: index, strategy });
  };
  const pending = assigned && !assigned.accepted;
  return html`<div class=${missing || pending ? 'rseat-ai has-prompt' : 'rseat-ai'}>
    <label><span>${t('AI 策略')}</span>
      <select aria-label=${t('AI 策略')} value=${value} disabled=${!host || busy || !!room.test} onChange=${select}>
        ${ROOM_BOTS.map(id => html`<option key=${id} value=${id}>${id === 'default' ? t('服务器默认') : id}</option>`)}
        ${builds.map(p => html`<option key=${optionKey(p.playerId, p.build)} value=${optionKey(p.playerId, p.build)}>${botLabel(p)} · ${p.operator}</option>`)}
      </select>
    </label>
    ${missing ? html`<small role="status" class="t-orange">${t('请重新导入客户端 AI')}</small>`
      : pending && !local ? html`<small>${t('等待客户端接管')}</small>` : null}
    ${local && !missing && pending ? html`<button type="button" disabled=${busy} onClick=${() => request('room.aiAccept', { seat: index, build: assigned.build })}>${t('接管此 AI')}</button>` : null}
  </div>`;
}

export function BotRoomSettings({ room, host, busy, request }) {
  const ai = room.ai;
  if (!ai || room.test) return null;
  return html`<div class="ailast rs-bot-settings">
    <button type="button" role="checkbox" aria-checked=${ai.forecast ? 'true' : 'false'}
        class=${`dpick__opt ailast__opt${ai.forecast ? ' is-active' : ''}`} disabled=${!host || busy}
        onClick=${() => request('room.setBotForecast', { on: !ai.forecast })}>
      <${Icon} name="check" class=${ai.forecast ? 'is-on' : ''} />${t('AI 战前预演')}
    </button>
    ${host ? null : html`<span class="t-dim">${t('由创建者设置')}</span>`}
  </div>`;
}

// The visible trigger changes rows when the window is resized. The directory picker must
// stay attached to receive the OS dialog's change event, even across that breakpoint.
export function useBotFolderImport({ room, myId, busy, gameVersion, request }) {
  const input = useRef(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const compact = useMediaQuery(SHORT_SCREEN_QUERY);
  const narrow = useMediaQuery('(max-width: 1000px)');
  const inlineStatus = useRef(false);
  inlineStatus.current = !compact && !narrow;
  useEffect(() => { setLoading(false); setStatus(''); }, [room?.code, gameVersion]);
  const ai = room?.ai;
  if (!ai || room.test || room.mode !== 'coop') return {};
  const installed = ai.packages.filter(p => p.playerId === myId && hasBrowserBot(p.build))
    .map(botLabel).join(' · ');
  async function importBot(e) {
    const picker = e.currentTarget;
    const files = Array.from(picker.files ?? []);
    picker.value = '';
    if (!files.length) return;
    setLoading(true);
    let ok = false;
    try {
      const manifest = await readBrowserBot(files, gameVersion);
      if (input.current !== picker) return; // left this room or changed versions during validation
      ok = await request('room.aiRegister', manifest);
    } catch { /* Invalid folder or manifest. */ }
    if (input.current !== picker) return;
    setLoading(false);
    const message = ok ? t('客户端 AI 已导入') : t('客户端 AI 导入失败');
    setStatus(message);
    if (!inlineStatus.current) toast(message, ok ? 'success' : 'error');
  }
  const button = html`<${Button} size="sm" variant="secondary" data-testid="room-bot-import" loading=${loading} disabled=${busy || loading}
      title=${t('导入客户端 AI 文件夹')} aria-label=${t('导入客户端 AI 文件夹')}
      onClick=${() => input.current?.click()}>${compact ? '↑ AI' : t('导入客户端 AI 文件夹')}<//>`;
  return {
    top: compact ? html`<div class="rs-bot-import">${button}</div>` : null,
    strip: html`<div class="rs-bot-import" key=${room.code + gameVersion} style=${compact ? 'display:none' : undefined}>
      <input ref=${input} type="file" webkitdirectory=${true} hidden onChange=${importBot} />
      ${compact ? null : button}
      ${inlineStatus.current ? html`<div role="status" title=${installed || undefined}>${[status, installed].filter(Boolean).join(' · ')}</div>` : null}
    </div>`,
  };
}
