import type { Item } from './model.ts';

export type Guide = { axis: 'x' | 'y'; at: number; from: number; to: number };
export type Spacing = { axis: 'x' | 'y'; from: number; to: number; at: number };
export type SnapResult = { dx: number; dy: number; guides: Guide[]; spacings: Spacing[] };

type Box = { x0: number; y0: number; x1: number; y1: number };

export const SNAP_THRESHOLD_PX = 6;

const box = (it: Item): Box => ({ x0: it.x, y0: it.y, x1: it.x + it.w, y1: it.y + it.h });

export function unionBox(items: Item[]): Box | null {
  if (!items.length) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const it of items) {
    if (it.x < x0) x0 = it.x;
    if (it.y < y0) y0 = it.y;
    if (it.x + it.w > x1) x1 = it.x + it.w;
    if (it.y + it.h > y1) y1 = it.y + it.h;
  }
  return { x0, y0, x1, y1 };
}

const linesX = (r: Box): [number, number, number] => [r.x0, (r.x0 + r.x1) / 2, r.x1];
const linesY = (r: Box): [number, number, number] => [r.y0, (r.y0 + r.y1) / 2, r.y1];

export function snapMove(moving: Item[], others: Item[], dx: number, dy: number, zoom = 1, threshold = SNAP_THRESHOLD_PX): SnapResult {
  const m = unionBox(moving);
  if (!m) return { dx, dy, guides: [], spacings: [] };
  const ids = new Set(moving.map(it => it.id));
  const rects = others.filter(o => !ids.has(o.id)).map(box);
  if (!rects.length) return { dx, dy, guides: [], spacings: [] };
  const tol = threshold / Math.max(0.05, zoom);
  const guides: Guide[] = [];
  const spacings: Spacing[] = [];
  const cur: Box = { x0: m.x0 + dx, y0: m.y0 + dy, x1: m.x1 + dx, y1: m.y1 + dy };

  const align = (dir: 'x' | 'y'): number => {
    const lines = dir === 'x' ? linesX(cur) : linesY(cur);
    let best: { diff: number; at: number } | null = null;
    for (const line of lines) {
      for (const r of rects) {
        for (const v of dir === 'x' ? linesX(r) : linesY(r)) {
          const diff = v - line;
          if (Math.abs(diff) > tol) continue;
          if (!best || Math.abs(diff) < Math.abs(best.diff)) best = { diff, at: v };
        }
      }
    }
    if (!best) return 0;
    if (dir === 'x') {
      cur.x0 += best.diff;
      cur.x1 += best.diff;
    } else {
      cur.y0 += best.diff;
      cur.y1 += best.diff;
    }
    const matched = dir === 'x' ? linesX(cur) : linesY(cur);
    const seen = new Set<number>();
    for (const r of rects) {
      for (const v of dir === 'x' ? linesX(r) : linesY(r)) {
        if (!matched.some(x => Math.abs(x - v) < 0.01)) continue;
        const key = Math.round(v * 100);
        if (seen.has(key)) continue;
        seen.add(key);
        const from = dir === 'x' ? Math.min(cur.y0, r.y0) : Math.min(cur.x0, r.x0);
        const to = dir === 'x' ? Math.max(cur.y1, r.y1) : Math.max(cur.x1, r.x1);
        guides.push({ axis: dir, at: v, from, to });
      }
    }
    return best.diff;
  };

  const spaceX = (): number => {
    const w = cur.x1 - cur.x0;
    let left: Box | null = null;
    let right: Box | null = null;
    for (const r of rects) {
      if (!(r.y0 < cur.y1 && r.y1 > cur.y0)) continue;
      if (r.x1 <= cur.x0 + 0.01 && (!left || r.x1 > left.x1)) left = r;
      if (r.x0 >= cur.x1 - 0.01 && (!right || r.x0 < right.x0)) right = r;
    }
    if (!left || !right) return 0;
    const span = right.x0 - left.x1;
    const gap = (span - w) / 2;
    if (gap < 0) return 0;
    const target = left.x1 + gap;
    const shift = target - cur.x0;
    if (Math.abs(shift) > tol) return 0;
    cur.x0 += shift;
    cur.x1 += shift;
    spacings.push(
      { axis: 'x', from: left.x1, to: cur.x0, at: (Math.max(left.y0, cur.y0) + Math.min(left.y1, cur.y1)) / 2 },
      { axis: 'x', from: cur.x1, to: right.x0, at: (Math.max(right.y0, cur.y0) + Math.min(right.y1, cur.y1)) / 2 },
    );
    return shift;
  };

  const spaceY = (): number => {
    const h = cur.y1 - cur.y0;
    let above: Box | null = null;
    let below: Box | null = null;
    for (const r of rects) {
      if (!(r.x0 < cur.x1 && r.x1 > cur.x0)) continue;
      if (r.y1 <= cur.y0 + 0.01 && (!above || r.y1 > above.y1)) above = r;
      if (r.y0 >= cur.y1 - 0.01 && (!below || r.y0 < below.y0)) below = r;
    }
    if (!above || !below) return 0;
    const span = below.y0 - above.y1;
    const gap = (span - h) / 2;
    if (gap < 0) return 0;
    const target = above.y1 + gap;
    const shift = target - cur.y0;
    if (Math.abs(shift) > tol) return 0;
    cur.y0 += shift;
    cur.y1 += shift;
    spacings.push(
      { axis: 'y', from: above.y1, to: cur.y0, at: (Math.max(above.x0, cur.x0) + Math.min(above.x1, cur.x1)) / 2 },
      { axis: 'y', from: cur.y1, to: below.y0, at: (Math.max(below.x0, cur.x0) + Math.min(below.x1, cur.x1)) / 2 },
    );
    return shift;
  };

  align('y');
  align('x');
  if (!guides.some(g => g.axis === 'y')) spaceY();
  if (!guides.some(g => g.axis === 'x')) spaceX();
  return { dx: cur.x0 - m.x0, dy: cur.y0 - m.y0, guides, spacings };
}
