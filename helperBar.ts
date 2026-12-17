import type { Board } from './model.ts';
import { bounds, routeEdge } from './scene.ts';

type Rect = { x: number; y: number; w: number; h: number };
type Camera = { x: number; y: number; k: number };
const controls = '.drawing-dock, .composer-wrap:not([hidden]), .brand-cluster, .top-actions, .pill-group:first-child, .zoom-cluster, .help-fab, .toast';
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

function overlap(a: Rect, b: Rect, gap = 0) {
  const w = Math.min(a.x + a.w, b.x + b.w + gap) - Math.max(a.x, b.x - gap);
  const h = Math.min(a.y + a.h, b.y + b.h + gap) - Math.max(a.y, b.y - gap);
  return Math.max(0, w) * Math.max(0, h);
}

export function watchHelperBar(bar: HTMLElement, schedule: () => void) {
  const layer = bar.parentElement!;
  const resize = new ResizeObserver(schedule);
  const observe = () => {
    resize.disconnect();
    resize.observe(bar);
    layer.querySelectorAll(controls).forEach(node => resize.observe(node));
    schedule();
  };
  const updates = new MutationObserver(observe);
  updates.observe(layer, { childList: true });
  const dock = layer.querySelector('.drawing-dock');
  if (dock) updates.observe(dock, { attributes: true, attributeFilter: ['style', 'hidden', 'class'], subtree: true });
  observe();
  return () => { resize.disconnect(); updates.disconnect(); };
}

export function placeHelperBar(bar: HTMLElement, canvas: HTMLCanvasElement, board: Board, ids: string[], cam: Camera, dragging: boolean) {
  if (dragging) {
    bar.dataset.tucked = 'true';
    return;
  }
  const selected = new Set(ids);
  const items = board.items.filter(item => selected.has(item.id));
  let target = bounds(items);
  if (!items.length) {
    const edge = board.edges.find(edge => selected.has(edge.id));
    const a = board.items.find(item => item.id === edge?.from);
    const b = board.items.find(item => item.id === edge?.to);
    if (!a || !b) return;
    const { sx, sy, cx, cy, tx, ty, ex, ey } = routeEdge(a, b, edge);
    target = { x: (sx + ex + 3 * (cx + tx)) / 8, y: (sy + ey + 3 * (cy + ty)) / 8, w: 0, h: 0 };
  }

  const stage = canvas.getBoundingClientRect();
  const screen = (rect: Rect) => ({
    x: stage.x + (rect.x - cam.x) * cam.k, y: stage.y + (rect.y - cam.y) * cam.k,
    w: rect.w * cam.k, h: rect.h * cam.k,
  });
  const anchor = screen(target);
  const w = bar.offsetWidth, h = bar.offsetHeight;
  const cx = anchor.x + anchor.w / 2, cy = anchor.y + anchor.h / 2;
  const left = stage.left + 8, right = stage.right - 8 - w;
  const top = stage.top + 8, bottom = stage.bottom - 8 - h;
  const obstacles = Array.from(bar.parentElement!.querySelectorAll(controls), node => {
    const r = node.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }).filter(r => r.w && r.h);
  const neighbors = board.items.filter(item => !selected.has(item.id)).map(screen)
    .filter(r => r.x < stage.right && r.x + r.w > stage.left && r.y < stage.bottom && r.y + r.h > stage.top);
  let best = { x: left, y: top, score: Infinity };
  const consider = (x: number, y: number, preference: number) => {
    const rect = { x: clamp(x, left, right), y: clamp(y, top, bottom), w, h };
    const distance = Math.hypot(rect.x + w / 2 - cx, rect.y + h / 2 - cy);
    let score = distance + preference + overlap(rect, anchor, 13) * 10;
    for (const obstacle of obstacles) score += overlap(rect, obstacle, 8) * 100;
    if (score >= best.score) return;
    for (const neighbor of neighbors) score += overlap(rect, neighbor) * .012;
    if (score < best.score) best = { x: rect.x, y: rect.y, score };
  };
  const x = cx - w / 2, y = cy - h / 2;
  consider(x, anchor.y - h - 22, 0);
  consider(x, anchor.y + anchor.h + 22, 32);
  consider(anchor.x - w - 22, y, 75);
  consider(anchor.x + anchor.w + 22, y, 75);
  for (const rect of [...obstacles, ...neighbors.slice(0, 40)]) {
    consider(x, rect.y - h - 10, 70);
    consider(x, rect.y + rect.h + 10, 70);
  }
  consider(x, top, 90);
  consider(x, bottom, 90);

  const px = Math.round(best.x), py = Math.round(best.y);
  const side = py + h <= cy ? 'above' : py >= cy ? 'below' : px < cx ? 'left' : 'right';
  const changed = bar.style.left !== `${px}px` || bar.style.top !== `${py}px`;
  if (changed) {
    bar.style.left = `${px}px`;
    bar.style.top = `${py}px`;
    bar.style.transformOrigin = `${clamp(cx - px, 16, w - 16)}px ${clamp(cy - py, 0, h)}px`;
    bar.dataset.side = side;
    bar.dispatchEvent(new Event('helperposition'));
  }
  if (bar.dataset.tucked) delete bar.dataset.tucked;
}
