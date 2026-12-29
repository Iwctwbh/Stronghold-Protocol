// Client strategies extend only co-op rooms. Keep the directory input mounted independently
// of the visible button so changing seats or rotating the device cannot close an open chooser.
import { useLayoutEffect, useRef, useState } from '../../vendor/hooks.module.js';
import { t } from '../../../shared/i18n.js';
import { ROOM_BOTS } from '../../../shared/roomAi.js';
import { botLabel, hasBrowserBot, readBrowserBot } from '../browserBots.js';
import { roomVersion } from '../versions.js';
import { Button, Icon, html } from './components.js';
import { SHORT_SCREEN_QUERY, useMediaQuery } from './device.js';
import { toast } from './toasts.js';

export function useRoomBotImport(room, myId, busy, request) {
  const input = useRef(null);
  const [reading, setReading] = useState(null);
  const short = useMediaQuery(SHORT_SCREEN_QUERY);
  const layout = useImportLayout(room, short);
  if (room?.mode !== 'coop' || !room.ai || room.test || room.inMatch) return {};
  const version = roomVersion(room);
  const key = [room.code, version, myId].join(':');
  const installed = room.ai.packages.filter(p => p.playerId === myId && hasBrowserBot(p.build));
  const title = [t('导入客户端 AI 文件夹'), ...installed.map(botLabel)].join('\n');

  async function pick(event) {
    const element = event.currentTarget;
    const files = Array.from(element.files);
    element.value = ''; // allow reselecting the same folder after a correction
    if (!files.length) return;
    setReading(element);
    try {
      const manifest = await readBrowserBot(files, version);
      // Room, version or identity changes replace the keyed input during validation.
      if (input.current !== element) return;
      if (await request('room.aiRegister', manifest) && input.current === element) {
        toast(`${t('客户端 AI 已导入')} · ${botLabel(manifest)}`, 'success');
      }
    } catch {
      if (input.current === element) toast(t('客户端 AI 导入失败'), 'error');
    } finally {
      if (input.current) setReading(active => active === element ? null : active);
    }
  }

  const trigger = html`<${ImportButton} anchor=${layout.action} short=${short} busy=${busy} reading=${!!reading && reading === input.current}
    title=${title} onClick=${() => input.current?.click()} />`;
  return {
    bar: layout.bar, compact: layout.compact,
    picker: html`<span hidden key=${key} class="rs-bot-import">
      <input ref=${input} type="file" webkitdirectory hidden onChange=${pick} />
    </span>`,
    clock: short ? trigger : null,
    strip: short ? null : trigger,
  };
}

// Only the new button is positioned. On phones the tools can wrap inside the left group;
// measure the controls themselves so the button never pushes the native toolbar onto a new line.
function positionInHeader(node, header) {
  const box = header.getBoundingClientRect();
  const left = [...header.querySelectorAll('.rs-top__left > :not(.modal)')].filter(el => el.offsetWidth);
  const start = Math.max(...left.map(el => el.getBoundingClientRect().right));
  const right = header.querySelector('.rs-top__right').getBoundingClientRect();
  const gap = right.left - start;
  // At the largest text size the left group can be two rows high, leaving room below the key.
  const below = gap < 32 && box.bottom - right.bottom >= 20;
  node.style.top = below ? `${right.bottom - box.top + 1}px` : '';
  node.style.left = `${right.left + (below ? 24 : -gap / 2) - box.left}px`;
  node.classList.toggle('sp-ai-room-mini', gap < 48);
}

// A long translated label and three long names can fill the strip before the usual fourth
// spectator. Use the original roster button in that case. Reconsider it after a resize, a
// language/scale change or a membership change, not just because the roster freed some space.
function useImportLayout(room, short) {
  const bar = useRef(null);
  const action = useRef(null);
  const [folded, fold] = useState(null);
  useLayoutEffect(() => {
    const node = action.current, row = bar.current;
    if (!node || !row) return undefined;
    const header = short && node.closest('.rs-top');
    const fit = () => {
      if (header) positionInHeader(node, header);
      const box = row.getBoundingClientRect();
      const label = row.firstElementChild;
      const signature = [room.code, room.hostId, room.spectators?.length, short, box.width, getComputedStyle(row).fontSize,
        document.documentElement.lang].join(':');
      if (folded && folded !== signature) { fold(null); return; }
      if (!box.width || getComputedStyle(node).position !== 'absolute') return;
      const controls = [...row.children].filter(el => el !== node && el.offsetWidth && !el.matches('.modal'));
      const rects = controls.map(el => el.getBoundingClientRect());
      const edge = Math.max(...rects.map(r => r.right));
      if (!short) node.classList.toggle('sp-ai-room-small', box.right - edge < 320 + box.width * .03);
      if (folded || !row.querySelector('.specbar__who')) return;
      const baseline = label.getBoundingClientRect().bottom;
      const wrapped = rects.some(r => r.top >= baseline);
      if (wrapped || (!short && node.firstElementChild.getBoundingClientRect().left < edge + 6)) fold(signature);
    };
    fit();
    if (typeof ResizeObserver !== 'function') return undefined;
    // Folding the row can resize it. Do that in the next frame, outside resize delivery.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; fit(); });
    });
    const tools = header ? [header, ...header.children, ...header.querySelectorAll('.rs-top__left > *')] : [];
    for (const el of [row, ...row.children, ...tools]) {
      if (el && el !== node) observer.observe(el);
    }
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [room, short, folded]);
  return { bar, action, compact: !!folded };
}

function ImportButton({ short, anchor, title, busy, reading, onClick }) {
  return html`<span ref=${anchor} class=${short ? 'sp-ai-room-clock' : 'sp-ai-room-strip'}>
    <${Button} size="sm" variant="secondary" data-testid="room-bot-import" disabled=${!!busy} loading=${reading}
      title=${title} aria-label=${t('导入客户端 AI 文件夹')} onClick=${onClick}>
      ${short ? null : html`<span class="sp-ai-room-full">${t('导入客户端 AI 文件夹')}</span>`}
      <span class="sp-ai-room-short" aria-hidden="true"><span class="sp-ai-room-arrow">↑ </span>AI</span>
    <//>
  </span>`;
}

function packageKey(p) {
  return `${p.playerId}:${p.build}`;
}

export function botSeatOptions(room, index, myId) {
  const { strategies, assignments, packages } = room.ai;
  const assignment = assignments[index];
  const selected = assignment ? packageKey(assignment) : strategies[index] ?? 'default';
  const local = !!assignment && assignment.playerId === myId;
  const missing = local && !hasBrowserBot(assignment.build);
  const pending = assignment && !assignment.accepted;
  // Absent human seats can use built-in defaults, but never delegate their private data.
  const reserved = !!room.seats[index]?.recoveryPlaceholder;
  const available = reserved ? [] : packages.filter(p =>
    p.playerId !== myId || hasBrowserBot(p.build) || packageKey(p) === selected);
  // Different builds may have identical names, versions and owners.
  const frequency = new Map();
  const labels = available.map(p => {
    const label = `${botLabel(p)} · ${p.operator}`;
    frequency.set(label, (frequency.get(label) ?? 0) + 1);
    return label;
  });
  const builds = available.map((p, i) => ({
    key: packageKey(p), playerId: p.playerId, build: p.build,
    label: frequency.get(labels[i]) === 1 ? labels[i] : `${labels[i]} · ${p.build.slice(0, 8)}`,
  }));
  return { selected, missing, pending, local, builds, reserved };
}

export function showBotSeatStrategy(room, index, host) {
  const ai = room.ai;
  return room.mode === 'coop' && !room.test && !!ai && (host || !!ai.assignments[index] || (ai.strategies[index] ?? 'default') !== 'default');
}

// A card can lose space to long names or a second line of controls. Observe only this
// bot's available picture area. Restricted to our own attributes for older browsers.
function useCardSize() {
  const panel = useRef(null);
  useLayoutEffect(() => {
    const card = panel.current.closest('.sp-ai-room-card');
    const fit = () => {
      const css = getComputedStyle(card);
      const height = card.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      card.dataset.aiSize = height < 70 ? 'mini' : height < 97 ? 'short' : height < 126 ? 'low'
        : height > 5.8 * rem ? 'tall' : 'normal';
    };
    fit();
    if (typeof ResizeObserver !== 'function') return undefined;
    // A size change can hide a row and resize the card again. Wait until resize delivery is over.
    let frame = null;
    const observer = new ResizeObserver(() => {
      if (frame === null) frame = requestAnimationFrame(() => { frame = null; fit(); });
    });
    observer.observe(card);
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);
  return panel;
}

export function BotSeatStrategy({ room, index, myId, host, busy, request }) {
  const panel = useCardSize();
  const { selected, missing, pending, local, builds, reserved } = botSeatOptions(room, index, myId);
  const title = builds.find(p => p.key === selected)?.label || (selected === 'default' ? t('服务器默认') : selected);
  const change = async event => {
    const select = event.currentTarget;
    const value = select.value;
    // Wait for the server's new room.state. A rejected request must leave the original selection intact.
    select.value = selected;
    const delegated = builds.find(p => p.key === value);
    if (delegated) await request('room.aiAssign', { seat: index, playerId: delegated.playerId, build: delegated.build });
    else await request('room.setBotStrategy', { seat: index, strategy: value });
  };
  const accept = () => request('room.aiAccept', { seat: index, build: room.ai.assignments[index].build });
  return html`<div ref=${panel} data-prompt=${missing || pending ? 'true' : undefined} class="sp-ai-room-seat rseat-ai has-ai-strategy">
    <label class="sp-ai-room-label">
      <span>${reserved ? t('等待博士加入') : t('AI 策略')}</span>
      <select aria-label=${t('AI 策略')} title=${reserved ? t('续玩时不可更改') : title} value=${selected}
        onChange=${change} disabled=${!host || reserved || !!busy}>
        ${ROOM_BOTS.map(id => html`<option key=${id} value=${id}>${id === 'default' ? t('服务器默认') : id}</option>`)}
        ${builds.map(p => html`<option key=${p.key} value=${p.key}>${p.label}</option>`)}
      </select>
    </label>
    ${missing ? html`<small role="status">${t('请重新导入客户端 AI')}</small>`
      : !pending ? null : local
        ? html`<button type="button" disabled=${!!busy} onClick=${accept}>${t('接管此 AI')}</button>`
        : html`<small>${t('等待客户端接管')}</small>`}
  </div>`;
}

export function BotRoomSettings({ room, host, busy, request }) {
  if (!room.ai || room.test || room.mode !== 'coop') return null;
  const on = room.ai.forecast;
  return html`<div class="ailast rs-bot-settings">
    <button type="button" role="checkbox" aria-checked=${on ? 'true' : 'false'} data-testid="room-bot-forecast"
      class=${`dpick__opt ailast__opt${on ? ' is-active' : ''}`} disabled=${!host || !!busy}
      onClick=${() => request('room.setBotForecast', { on: !on })}>
      <${Icon} name="check" class=${on ? 'is-on' : ''} />${t('AI 战前预演')}
    </button>
    ${host ? null : html`<span class="t-dim">${t('由创建者设置')}</span>`}
  </div>`;
}
