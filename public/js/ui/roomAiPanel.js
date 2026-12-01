import { Button, html } from './components.js';
import { useRef, useState } from '../../vendor/hooks.module.js';
import { t } from '../../../shared/i18n.js';
import { ROOM_BOTS, LOG_INTERVALS } from '../../../shared/roomAi.js';
import { hasBrowserBot, readBrowserBot } from '../browserBots.js';

const optionKey = (playerId, build) => playerId + ':' + build;

export function BotSeatStrategy({ room, index, myId, host, busy, request }) {
  const ai = room.ai;
  if (!ai) return null;
  const assigned = ai.assignments[index];
  const value = assigned ? optionKey(assigned.playerId, assigned.build) : ai.strategies[index] ?? 'default';
  const builds = ai.packages.filter(p => p.playerId !== myId || hasBrowserBot(p.build) || optionKey(p.playerId, p.build) === value);
  const select = e => {
    const strategy = e.currentTarget.value;
    const pack = builds.find(p => optionKey(p.playerId, p.build) === strategy);
    if (pack) return request('room.aiAssign', { seat: index, playerId: pack.playerId, build: pack.build });
    return request('room.setBotStrategy', { seat: index, strategy });
  };
  return html`<div class="rseat-ai">
    <label><span>${t('AI 策略')}</span>
      <select value=${value} disabled=${!host || busy || !!room.test} onChange=${select}>
        ${ROOM_BOTS.map(id => html`<option key=${id} value=${id}>${id === 'default' ? t('服务器默认') : id}</option>`)}
        ${builds.map(p => html`<option key=${optionKey(p.playerId, p.build)} value=${optionKey(p.playerId, p.build)}>${p.name} ${p.version} · ${p.operator}</option>`)}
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
    <div class="rs-opts__row"><label>${t('AI 操作与日志间隔')} <select value=${ai.interval} disabled=${!host || busy}
      onChange=${e => request('room.setBotOpInterval', { ms: Number(e.currentTarget.value) })}>
      ${LOG_INTERVALS.map(ms => html`<option key=${ms} value=${ms}>${ms} ms</option>`)}
    </select></label></div>
  </div>`;
}

export function BotFolderImport({ room, myId, busy, gameVersion, request }) {
  const input = useRef(null);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const ai = room.ai;
  if (!ai || room.test) return null;
  async function importBot(e) {
    const files = Array.from(e.currentTarget.files ?? []);
    e.currentTarget.value = '';
    if (!files.length) return;
    setLoading(true);
    try {
      const manifest = await readBrowserBot(files, gameVersion);
      setStatus(await request('room.aiRegister', manifest) ? t('客户端 AI 已导入') : t('客户端 AI 导入失败'));
    } catch {
      setStatus(t('客户端 AI 导入失败'));
    } finally { setLoading(false); }
  }
  return html`<div class="rs-bot-import">
    <input ref=${input} type="file" webkitdirectory=${true} hidden onChange=${importBot} />
    <${Button} size="sm" variant="secondary" data-testid="room-bot-import" loading=${loading} disabled=${busy || loading}
      onClick=${() => input.current?.click()}>${t('导入客户端 AI 文件夹')}<//>
    <div role="status">${status}</div>
    ${ai.packages.filter(p => p.playerId === myId && hasBrowserBot(p.build)).map(p => html`<small key=${p.build}>${p.name} ${p.version}</small>`)}
  </div>`;
}
