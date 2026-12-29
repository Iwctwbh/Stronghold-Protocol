// Read native HUD geometry. Only the two floating journal elements ever receive style changes.
import { useLayoutEffect, useRef, useState } from '../../vendor/hooks.module.js';

function watchLayout(el, selector, place) {
  const game = el.closest('.gm');
  if (!game) return undefined;
  const hud = game.querySelector('.gm__hud');
  const corner = hud.querySelector('.gm__corner');
  const team = hud.querySelector('.team');
  let frame;
  const schedule = () => { frame ??= requestAnimationFrame(() => { frame = null; place(game); }); };
  const sizes = new ResizeObserver(schedule);
  const measure = () => {
    sizes.disconnect();
    sizes.observe(el);
    sizes.observe(hud);
    if (corner) sizes.observe(corner);
    for (const node of game.querySelectorAll(selector)) sizes.observe(node);
    place(game);
  };
  const changes = new MutationObserver(measure);
  changes.observe(game, { attributes: true, attributeFilter: ['class'] });
  changes.observe(hud, { childList: true });
  if (corner) changes.observe(corner, { childList: true });
  if (team) changes.observe(team, { attributes: true, attributeFilter: ['class'] });
  measure();
  window.addEventListener('resize', schedule);
  return () => {
    changes.disconnect();
    sizes.disconnect();
    window.removeEventListener('resize', schedule);
    if (frame != null) cancelAnimationFrame(frame);
  };
}

const obstacles = '.gm__corner > button, .ewheel__btn, .gtop__exit, .team__row, .team__fly-bg, '
  + '.shopbar__row, .shopbar-tab, .gm__watching, .chud__bottom, .dpanel';
export function useExportAnchor(active, detail) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return undefined;
    return watchLayout(el, obstacles, (game) => {
      const corner = el.parentElement.getBoundingClientRect();
      const { width, height } = el.getBoundingClientRect();
      if (!width || !height) return;
      const blocked = [...game.querySelectorAll(obstacles)].map((node) => node.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0);
      const available = ([x, y]) => y >= 0 && x >= 0 && x + width <= innerWidth && y + height <= innerHeight
        && !blocked.some((r) => x < r.right && x + width > r.left && y < r.bottom && y + height > r.top);
      const gap = parseFloat(getComputedStyle(el.parentElement).columnGap) || 4;
      const above = corner.top - height - gap;
      const xs = [corner.left, corner.left + (corner.width - width) / 2, corner.right - width];
      const beside = [corner.right + gap, corner.bottom - height];
      const exit = game.querySelector('.gtop__exit')?.getBoundingClientRect();
      // Keep the control at the bottom left. Try spare toolbar slots before using the gap below Exit.
      const options = xs.flatMap((x) => [[x, above], [x, above + gap / 2], [x, corner.top]]);
      if (game.matches('.is-collapsed, .gm--combat, .gm--settle')) options.unshift(beside);
      else options.push(beside);
      if (exit) options.push([corner.left, exit.bottom + gap]);
      for (const x of xs) options.push([x, above - height - gap]);
      const [x, y] = options.find(available) ?? options[0];
      el.style.left = x - corner.left + 'px';
      el.style.top = y - corner.top + 'px';
    });
  }, [active, detail]);
  return ref;
}

const clamp = (n, min, max) => Math.max(min, Math.min(n, max));
const clearance = '.gtop__right, .pfclock, .readywrap, .gm__bonds, .gm__effects, .ldmg, .dpbox, .chud__bottom, .gm__watching';

// Floor and ceiling track theme changes, the live Ready counter and the return-to-board strip.
function measureWindow(game) {
  const hud = game.querySelector('.gm__hud').getBoundingClientRect();
  let top = hud.top + 4;
  let bottom = hud.bottom - 6;
  let right = hud.right - 12;
  for (const node of game.querySelectorAll(clearance)) {
    const box = node.getBoundingClientRect();
    if (!(box.width && box.height)) continue;
    // Some official themes draw their frame outside the strategy button.
    if (node.matches('.dpbox, .gm__effects')) right = Math.min(right, box.left - 16);
    else if (node.matches('.chud__bottom, .gm__watching')) bottom = Math.min(bottom, box.top - 6);
    else top = Math.max(top, box.bottom + 6);
  }
  return { left: hud.left + 4, top: Math.ceil(top), right: Math.floor(right), bottom: Math.floor(bottom) };
}

function adjust(bounds, limits, dx, dy, resizing) {
  const { left, top, right, bottom } = limits;
  const width = resizing ? clamp(bounds.width - dx, Math.min(224, bounds.right - left), bounds.right - left) : bounds.width;
  const height = resizing ? clamp(bounds.height + dy, Math.min(160, bottom - bounds.top), bottom - bounds.top) : bounds.height;
  return {
    width, height,
    left: clamp(resizing ? bounds.right - width : bounds.left + dx, left, right - width),
    top: clamp(resizing ? bounds.top : bounds.top + dy, top, bottom - height),
  };
}

export function useJournalWindow(visible, phase, folded) {
  const ref = useRef(null);
  const grab = useRef(null);
  const limits = useRef(null);
  const [position, setPosition] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!visible || !el) return undefined;
    return watchLayout(el, clearance, (game) => {
      const box = measureWindow(game);
      limits.current = box;
      el.style.setProperty('--journal-top', box.top + 'px');
      el.style.setProperty('--journal-end', innerWidth - box.right + 'px');
      el.style.setProperty('--journal-space', Math.max(0, box.bottom - box.top) + 'px');
      setPosition((p) => p && (p.left < box.left || p.left + p.width > box.right || p.top < box.top
        || p.top + p.height > box.bottom) ? null : p);
    });
  }, [visible, phase]);

  function start(e, resizing) {
    if (e.button !== 0 || e.target.closest('select') || grab.current) return;
    const bounds = ref.current.getBoundingClientRect();
    grab.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, bounds, resizing };
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function move(e) {
    const g = grab.current;
    if (g?.pointer !== e.pointerId) return;
    setPosition(adjust(g.bounds, limits.current, e.clientX - g.x, e.clientY - g.y, g.resizing));
  }
  function release(e) {
    if (grab.current?.pointer === e.pointerId) grab.current = null;
  }
  function resize(e) {
    const step = e.shiftKey ? 32 : 8;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    e.stopPropagation();
    setPosition(adjust(ref.current.getBoundingClientRect(), limits.current, dx, dy, true));
  }
  return { ref, style: folded ? null : position, start, move, release, resize };
}
