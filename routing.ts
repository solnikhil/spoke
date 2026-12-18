import type { Edge, Item, Port } from './model.ts';

export type Pt = { x: number; y: number };
export type Route = {
  sx: number;
  sy: number;
  cx: number;
  cy: number;
  tx: number;
  ty: number;
  ex: number;
  ey: number;
  pts?: Pt[];
};

const PORTS: Port[] = ['top', 'right', 'bottom', 'left'];
const NORMAL: Record<Port, Pt> = {
  top: { x: 0, y: -1 },
  right: { x: 1, y: 0 },
  bottom: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
};
const START_GAP = 3;
const END_GAP = 5;
const CLEAR = 12;
const STUB = 22;
const DETOUR = 14;
const CORRIDOR = 96;
const BEND_COST = 36;
const FACING_COST = 500;
const BLOCK_COST = 100000;
const EPS = 0.01;

type Rect = { x0: number; y0: number; x1: number; y1: number };

export function portPoint(item: Item, port: Port, gap = 0) {
  const dx = Number(port === 'right') - Number(port === 'left');
  const dy = Number(port === 'bottom') - Number(port === 'top');
  return { x: item.x + item.w / 2 + dx * (item.w / 2 + gap), y: item.y + item.h / 2 + dy * (item.h / 2 + gap), dx, dy };
}

function box(item: Item, pad: number): Rect {
  return { x0: item.x - pad, y0: item.y - pad, x1: item.x + item.w + pad, y1: item.y + item.h + pad };
}

function segHits(ax: number, ay: number, bx: number, by: number, r: Rect): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, ax - r.x0) && clip(dx, r.x1 - ax) && clip(-dy, ay - r.y0) && clip(dy, r.y1 - ay);
}

function clean(raw: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of raw) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < EPS && Math.abs(last.y - p.y) < EPS) continue;
    out.push({ x: p.x, y: p.y });
  }
  for (let i = out.length - 2; i >= 1; i--) {
    const a = out[i - 1]!;
    const b = out[i]!;
    const c = out[i + 1]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    const forward = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y) > 0;
    if (Math.abs(cross) < EPS && forward) out.splice(i, 1);
  }
  return out;
}

function valid(pts: Pt[], d1: Pt, d2: Pt): boolean {
  if (pts.length < 2) return false;
  const a = pts[0]!;
  const b = pts[1]!;
  if ((b.x - a.x) * d1.x + (b.y - a.y) * d1.y <= EPS) return false;
  const z = pts[pts.length - 1]!;
  const y = pts[pts.length - 2]!;
  if ((z.x - y.x) * -d2.x + (z.y - y.y) * -d2.y <= EPS) return false;
  return true;
}

function pathCost(pts: Pt[], rects: Rect[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    total += Math.abs(b.x - a.x) + Math.abs(b.y - a.y) + (i > 1 ? BEND_COST : 0);
    for (const r of rects) if (segHits(a.x, a.y, b.x, b.y, r)) total += BLOCK_COST;
  }
  return total;
}

function candidates(s: Pt, d1: Pt, e: Pt, d2: Pt, rects: Rect[]): Pt[][] {
  const out: Pt[][] = [];
  const s1 = { x: s.x + d1.x * STUB, y: s.y + d1.y * STUB };
  const e1 = { x: e.x + d2.x * STUB, y: e.y + d2.y * STUB };
  out.push([s, { x: e.x, y: s.y }, e]);
  out.push([s, { x: s.x, y: e.y }, e]);
  out.push([s, s1, { x: e1.x, y: s1.y }, e1, e]);
  out.push([s, s1, { x: s1.x, y: e1.y }, e1, e]);
  if (d1.x !== 0 && d2.x !== 0) {
    const mid = (s.x + e.x) / 2;
    for (const m of [mid, s.x + d1.x * STUB, e.x + d2.x * STUB, Math.min(s.x, e.x) - STUB, Math.max(s.x, e.x) + STUB]) {
      out.push([s, { x: m, y: s.y }, { x: m, y: e.y }, e]);
    }
  }
  if (d1.y !== 0 && d2.y !== 0) {
    const mid = (s.y + e.y) / 2;
    for (const m of [mid, s.y + d1.y * STUB, e.y + d2.y * STUB, Math.min(s.y, e.y) - STUB, Math.max(s.y, e.y) + STUB]) {
      out.push([s, { x: s.x, y: m }, { x: e.x, y: m }, e]);
    }
  }
  const ys = new Set<number>();
  const xs = new Set<number>();
  for (const r of rects.slice(2)) {
    ys.add(r.y0 - DETOUR);
    ys.add(r.y1 + DETOUR);
    xs.add(r.x0 - DETOUR);
    xs.add(r.x1 + DETOUR);
  }
  for (const y of ys) out.push([s, s1, { x: s1.x, y }, { x: e1.x, y }, e1, e]);
  for (const x of xs) out.push([s, s1, { x, y: s1.y }, { x, y: e1.y }, e1, e]);
  return out;
}

function pickPath(s: Pt, d1: Pt, e: Pt, d2: Pt, rects: Rect[]): { pts: Pt[]; cost: number } {
  let best: Pt[] | null = null;
  let bestCost = Infinity;
  for (const raw of candidates(s, d1, e, d2, rects)) {
    const pts = clean(raw);
    if (!valid(pts, d1, d2)) continue;
    const c = pathCost(pts, rects);
    if (c < bestCost) {
      bestCost = c;
      best = pts;
    }
  }
  if (best) return { pts: best, cost: bestCost };
  const s1 = { x: s.x + d1.x * STUB, y: s.y + d1.y * STUB };
  const e1 = { x: e.x + d2.x * STUB, y: e.y + d2.y * STUB };
  const pts = clean([s, s1, { x: e1.x, y: s1.y }, e1, e]);
  return { pts, cost: pathCost(pts, rects) };
}

function portRanks(a: Item, b: Item, fixedStart?: Port, fixedEnd?: Port) {
  const starts = fixedStart ? [fixedStart] : PORTS;
  const ends = fixedEnd ? [fixedEnd] : PORTS;
  const ranked: { sp: Port; ep: Port; cost: number }[] = [];
  for (const sp of starts) {
    for (const ep of ends) {
      const s = portPoint(a, sp, START_GAP);
      const e = portPoint(b, ep, END_GAP);
      const d1 = NORMAL[sp];
      const d2 = NORMAL[ep];
      const gx = e.x - s.x;
      const gy = e.y - s.y;
      let cost = Math.abs(gx) + Math.abs(gy);
      if (gx * d1.x + gy * d1.y <= 0) cost += FACING_COST;
      if (-gx * d2.x - gy * d2.y <= 0) cost += FACING_COST;
      ranked.push({ sp, ep, cost });
    }
  }
  ranked.sort((x, y) => x.cost - y.cost);
  return ranked;
}

function ortho(pts: Pt[]): Route {
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  const c = pts[1] ?? first;
  const t = pts[pts.length - 2] ?? last;
  return { sx: first.x, sy: first.y, ex: last.x, ey: last.y, cx: c.x, cy: c.y, tx: t.x, ty: t.y, pts };
}

export function routeEdge(a: Item, b: Item, edge: Pick<Edge, 'startPort' | 'endPort'> = {}, obstacles: Item[] = []): Route {
  const loX = Math.min(a.x, b.x) - CORRIDOR;
  const hiX = Math.max(a.x + a.w, b.x + b.w) + CORRIDOR;
  const loY = Math.min(a.y, b.y) - CORRIDOR;
  const hiY = Math.max(a.y + a.h, b.y + b.h) + CORRIDOR;
  const rects: Rect[] = [box(a, 0), box(b, 0)];
  for (const o of obstacles) {
    if (o.id === a.id || o.id === b.id) continue;
    if (o.x + o.w < loX || o.x > hiX || o.y + o.h < loY || o.y > hiY) continue;
    rects.push(box(o, CLEAR));
  }
  const ranked = portRanks(a, b, edge.startPort, edge.endPort);
  const explicit = !!(edge.startPort || edge.endPort);
  if (explicit) {
    const { sp, ep } = ranked[0]!;
    const s = portPoint(a, sp, START_GAP);
    const e = portPoint(b, ep, END_GAP);
    return ortho(pickPath(s, NORMAL[sp], e, NORMAL[ep], rects).pts);
  }
  let clear: { sp: Port; ep: Port; s: Pt; e: Pt } | null = null;
  for (const cand of ranked) {
    const s = portPoint(a, cand.sp, START_GAP);
    const e = portPoint(b, cand.ep, END_GAP);
    if (!rects.slice(2).some(r => segHits(s.x, s.y, e.x, e.y, r))) {
      clear = { sp: cand.sp, ep: cand.ep, s, e };
      break;
    }
  }
  if (clear) {
    const d1 = NORMAL[clear.sp];
    const d2 = NORMAL[clear.ep];
    const length = Math.max(28, Math.min(180, Math.hypot(clear.e.x - clear.s.x, clear.e.y - clear.s.y) * 0.44));
    return {
      sx: clear.s.x, sy: clear.s.y, ex: clear.e.x, ey: clear.e.y,
      cx: clear.s.x + d1.x * length, cy: clear.s.y + d1.y * length,
      tx: clear.e.x + d2.x * length, ty: clear.e.y + d2.y * length,
    };
  }
  let best: { pts: Pt[]; cost: number } | null = null;
  for (const cand of ranked.slice(0, 4)) {
    const s = portPoint(a, cand.sp, START_GAP);
    const e = portPoint(b, cand.ep, END_GAP);
    const path = pickPath(s, NORMAL[cand.sp], e, NORMAL[cand.ep], rects);
    const total = path.cost + cand.cost;
    if (!best || total < best.cost) best = { pts: path.pts, cost: total };
  }
  return ortho(best!.pts);
}

function nearSegment(ax: number, ay: number, bx: number, by: number, x: number, y: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

export function routeHit(r: Route, x: number, y: number, tol: number): boolean {
  const pts = r.pts;
  if (pts && pts.length >= 2) {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      if (nearSegment(a.x, a.y, b.x, b.y, x, y) <= tol) return true;
    }
    return false;
  }
  let px = r.sx;
  let py = r.sy;
  for (let i = 1; i <= 16; i++) {
    const t = i / 16;
    const u = 1 - t;
    const qx = u ** 3 * r.sx + 3 * u * u * t * r.cx + 3 * u * t * t * r.tx + t ** 3 * r.ex;
    const qy = u ** 3 * r.sy + 3 * u * u * t * r.cy + 3 * u * t * t * r.ty + t ** 3 * r.ey;
    if (nearSegment(px, py, qx, qy, x, y) <= tol) return true;
    px = qx;
    py = qy;
  }
  return false;
}

export function routeLabel(r: Route): Pt {
  const pts = r.pts;
  if (!pts || pts.length < 2) {
    return { x: (r.sx + r.ex + 3 * (r.cx + r.tx)) / 8, y: (r.sy + r.ey + 3 * (r.cy + r.ty)) / 8 };
  }
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  let left = total / 2;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (left <= len && len > 0) {
      const t = left / len;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    left -= len;
  }
  const last = pts[pts.length - 1]!;
  return { x: last.x, y: last.y };
}

export function routeExtent(r: Route): { x0: number; y0: number; x1: number; y1: number } {
  if (r.pts && r.pts.length) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of r.pts) {
      if (p.x < x0) x0 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.x > x1) x1 = p.x;
      if (p.y > y1) y1 = p.y;
    }
    return { x0, y0, x1, y1 };
  }
  return {
    x0: Math.min(r.sx, r.ex, r.cx, r.tx),
    y0: Math.min(r.sy, r.ey, r.cy, r.ty),
    x1: Math.max(r.sx, r.ex, r.cx, r.tx),
    y1: Math.max(r.sy, r.ey, r.cy, r.ty),
  };
}
