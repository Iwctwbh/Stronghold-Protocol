import { Button, html } from './components.js';
import { toast } from './toasts.js';
import { useRef, useState } from '../../vendor/hooks.module.js';
import { t } from '../../../shared/i18n.js';
import { ROOM_BOTS } from '../../../shared/roomAi.js';
import { botLabel, hasBrowserBot, readBrowserBot } from '../browserBots.js';

const optionKey = (playerId, build) => playerId + ':' + build;

export function BotSeatStrategy({ room, index, myId, host, busy, request }) {
  const ai = room.ai;
  if (!ai) return null;
  const assigned = ai.assignments[index];
  const value = assigned ? optionKey(assigned.playerId, assigned.build) : ai.strategies[index] ?? 'default';
  // Keep the original card for teammates when there is no custom choice to display.
  if (!host && value === 'default') return null;
  const builds = ai.packages.filter(p => p.playerId !== myId || hasBrowserBot(p.build) || optionKey(p.playerId, p.build) === value);
  const select = e => {
    const strategy = e.currentTarget.value;
    const pack = builds.find(p => optionKey(p.playerId, p.build) === strategy);
    if (pack) return request('room.aiAssign', { seat: index, playerId: pack.playerId, build: pack.build });
    return request('room.setBotStrategy', { seat: index, strategy });
  };
  return html`<div class="rseat-ai">
    <label><span>${t('AI 策略')}</span>
      <select aria-label=${t('AI 策略')} value=${value} disabled=${!host || busy || !!room.test} onChange=${select}>
        ${ROOM_BOTS.map(id => html`<option key=${id} value=${id}>${id === 'default' ? t('服务器默认') : id}</option>`)}
        ${builds.map(p => html`<option key=${optionKey(p.playerId, p.build)} value=${optionKey(p.playerId, p.build)}>${botLabel(p)} · ${p.operator}</option>`)}
      </select>
    </label>
    ${assigned && !assigned.accepted ? html`<small>${t('等待客户端接管')}</small>` : null}
    ${assigned?.playerId === myId && !assigned.accepted && hasBrowserBot(assigned.build) ? html`<button type="button" disabled=${busy} onClick=${() => request('room.aiAccept', { seat: index, build: assigned.build })}>${t('接管此 AI')}</button>` : null}
  </div>`;
}

export function BotRoomSettings({ room, host, busy, request }) {
  const ai = room.ai;
  if (!ai || room.test) return null;
  return html`<div class="rs-bot-settings">
    <div class="rs-opts__row"><label><input type="checkbox" checked=${ai.forecast} disabled=${!host || busy}
      onChange=${e => request('room.setBotForecast', { on: e.currentTarget.checked })} /> ${t('AI 战前预演')}</label></div>
  </div>`;
}

export function BotFolderImport({ room, myId, busy, gameVersion, request, compact = false }) {
  const input = useRef(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const ai = room.ai;
  if (!ai || room.test) return null;
  const installed = ai.packages.filter(p => p.playerId === myId && hasBrowserBot(p.build))
    .map(botLabel).join(' · ');
  async function importBot(e) {
    const files = Array.from(e.currentTarget.files ?? []);
    e.currentTarget.value = '';
    if (!files.length) return;
    setLoading(true);
    let ok = false;
    try {
      const manifest = await readBrowserBot(files, gameVersion);
      ok = await request('room.aiRegister', manifest);
    } catch { /* Invalid folder or manifest. */ }
    setLoading(false);
    const message = ok ? t('客户端 AI 已导入') : t('客户端 AI 导入失败');
    if (compact) toast(message, ok ? 'success' : 'error');
    else setStatus(message);
  }
  return html`<div class="rs-bot-import">
    <input ref=${input} type="file" webkitdirectory=${true} hidden onChange=${importBot} />
    <${Button} size="sm" variant="secondary" data-testid="room-bot-import" loading=${loading} disabled=${busy || loading}
      title=${t('导入客户端 AI 文件夹')} aria-label=${t('导入客户端 AI 文件夹')}
      onClick=${() => input.current?.click()}>${compact ? '↑ AI' : t('导入客户端 AI 文件夹')}<//>
    ${compact ? null : html`<div role="status" title=${installed || undefined}>${[status, installed].filter(Boolean).join(' · ')}</div>`}
  </div>`;
}
