import type { Board, Edge, Item, Port } from './model.ts';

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
  if (ax === bx) return ax >= r.x0 && ax <= r.x1 && Math.min(ay, by) <= r.y1 && Math.max(ay, by) >= r.y0;
  if (ay === by) return ay >= r.y0 && ay <= r.y1 && Math.min(ax, bx) <= r.x1 && Math.max(ax, bx) >= r.x0;
  if (Math.max(ax, bx) < r.x0 || Math.min(ax, bx) > r.x1 || Math.max(ay, by) < r.y0 || Math.min(ay, by) > r.y1) return false;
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

function pathCost(pts: Pt[], rects: Rect[], limit = Infinity): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    total += Math.abs(b.x - a.x) + Math.abs(b.y - a.y) + (i > 1 ? BEND_COST : 0);
    if (total >= limit) return total;
    for (const r of rects) {
      if (segHits(a.x, a.y, b.x, b.y, r)) {
        total += BLOCK_COST;
        if (total >= limit) return total;
      }
    }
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
  ys.add(Math.min(s.y, e.y) - STUB);
  ys.add(Math.max(s.y, e.y) + STUB);
  xs.add(Math.min(s.x, e.x) - STUB);
  xs.add(Math.max(s.x, e.x) + STUB);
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

function escapePath(s: Pt, d1: Pt, e: Pt, d2: Pt, rects: Rect[]) {
  const start = { x: s.x + d1.x * 14, y: s.y + d1.y * 14 };
  const end = { x: e.x + d2.x * 14, y: e.y + d2.y * 14 };
  const xs = new Set([start.x, end.x]), ys = new Set([start.y, end.y]);
  for (const r of rects) {
    xs.add(r.x0 - 8);
    xs.add(r.x1 + 8);
    ys.add(r.y0 - 8);
    ys.add(r.y1 + 8);
  }
  const cols = [...xs].sort((a, b) => a - b), rows = [...ys].sort((a, b) => a - b);
  if (cols.length * rows.length > 20000) return;
  const index = (p: Pt) => rows.indexOf(p.y) * cols.length + cols.indexOf(p.x);
  const point = (i: number) => ({ x: cols[i % cols.length], y: rows[Math.floor(i / cols.length)] });
  const first = index(start), last = index(end);
  const prev = new Map([[first, -1]]);
  const queue = [first];
  for (let i = 0; i < queue.length && !prev.has(last); i++) {
    const id = queue[i]!;
    const p = point(id);
    for (const step of [-1, 1, -cols.length, cols.length]) {
      for (let n = id + step; n >= 0 && n < rows.length * cols.length; n += step) {
        const q = point(n);
        if (p.x !== q.x && p.y !== q.y) break;
        if (prev.has(n)) continue;
        if (rects.some(r => segHits(p.x, p.y, q.x, q.y, r))) break;
        prev.set(n, id);
        queue.push(n);
        if (n === last) break;
      }
      if (prev.has(last)) break;
    }
  }
  if (!prev.has(last)) return;
  const path = [e];
  for (let n = last; n !== -1; n = prev.get(n)!) path.push(point(n));
  return clean([...path, s].reverse());
}

function pickPath(s: Pt, d1: Pt, e: Pt, d2: Pt, rects: Rect[]): { pts: Pt[]; cost: number } {
  let best: Pt[] | null = null;
  let bestCost = Infinity;
  for (const raw of candidates(s, d1, e, d2, rects)) {
    const pts = clean(raw);
    if (!valid(pts, d1, d2)) continue;
    const c = pathCost(pts, rects, bestCost);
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

type Slot = { port: Port; shift: number; rail?: number };

function anchor(item: Item, port: Port, gap: number, slot?: Slot) {
  const p = portPoint(item, port, gap);
  if (slot?.port === port) {
    if (p.dx) p.y += slot.shift;
    else p.x += slot.shift;
  }
  return p;
}

export function boardRoutes(board: Board): Map<string, Route> {
  const nodes = new Map(board.items.map(n => [n.id, n]));
  const groups = new Map<string, { slot: Slot; order: number; span: number; fixed: boolean; outgoing: boolean }[]>();
  const fans = new Map<Item, Set<Item>>();
  function neighbor(a: Item, b: Item) {
    const list = fans.get(a) ?? new Set<Item>();
    list.add(b);
    fans.set(a, list);
  }
  for (const e of board.edges) {
    const a = nodes.get(e.from), b = nodes.get(e.to);
    if (!a || !b || a === b) continue;
    neighbor(a, b);
    neighbor(b, a);
  }
  const aligned = new Map<Item, { axis: 'x' | 'y'; rail?: number }>();
  for (const [hub, list] of fans) {
    if (list.size < 3) continue;
    const neighbors = [...list];
    for (const axis of ['x', 'y'] as const) {
      const size = axis === 'x' ? 'w' : 'h';
      const left = Math.max(...neighbors.map(n => n[axis]));
      const right = Math.min(...neighbors.map(n => n[axis] + n[size]));
      if (left >= right) continue;
      const near = Math.min(...neighbors.map(n => n[axis]));
      const far = Math.max(...neighbors.map(n => n[axis] + n[size]));
      if (near > hub[axis] + hub[size]) {
        aligned.set(hub, { axis, rail: near === left ? undefined : (near + hub[axis] + hub[size]) / 2 });
      } else if (far < hub[axis]) {
        aligned.set(hub, { axis, rail: far === right ? undefined : (far + hub[axis]) / 2 });
      }
    }
  }
  function register(n: Item, other: Item, port: Port, outgoing: boolean, fixed?: Port) {
    const slot: Slot = { port, shift: 0, rail: aligned.get(n)?.rail };
    if (n.visual?.shape === 'decision') return slot;
    const key = `${n.id}:${port}`;
    const group = groups.get(key) ?? [];
    const side = NORMAL[port].x !== 0;
    const delta = side ? other.y + other.h / 2 - n.y - n.h / 2 : other.x + other.w / 2 - n.x - n.w / 2;
    group.push({ slot, order: delta, span: side ? n.h : n.w, fixed: !!fixed, outgoing });
    groups.set(key, group);
    return slot;
  }
  const plans = [];
  for (const edge of board.edges) {
    const a = nodes.get(edge.from), b = nodes.get(edge.to);
    if (!a || !b || a === b) continue;
    const ranked = portRanks(a, b, edge.startPort, edge.endPort);
    const axis = (aligned.get(a) ?? aligned.get(b))?.axis;
    if (axis) {
      const forward = b[axis] > a[axis];
      const sp = axis === 'x' ? forward ? 'right' : 'left' : forward ? 'bottom' : 'top';
      const ep = axis === 'x' ? forward ? 'left' : 'right' : forward ? 'top' : 'bottom';
      const i = ranked.findIndex(pair => pair.sp === sp && pair.ep === ep);
      if (i > 0) ranked.unshift(...ranked.splice(i, 1));
    }
    const { sp, ep } = ranked[0]!;
    plans.push({ edge, a, b, ranked, start: register(a, b, sp, true, edge.startPort), end: register(b, a, ep, false, edge.endPort) });
  }
  for (const group of groups.values()) {
    group.sort((a, b) => a.order - b.order);
    const pinned = group.findIndex(p => p.fixed);
    const free = pinned < 0 ? group : group.filter(p => !p.fixed);
    if (pinned >= 0 && group.length === 2 && free.length === 1 && group[pinned].order === free[0].order) {
      const pin = group[pinned];
      const direction = Math.sign(pin.outgoing ? pin.order : -pin.order) || 1;
      free[0].slot.shift = direction * pin.span / 4;
      continue;
    }
    free.forEach(({ slot, span }, i) => {
      if (pinned < 0) slot.shift = span * ((i + 1) / (free.length + 1) - 0.5);
      else if (i < pinned) slot.shift = -span / 2 * (pinned - i) / (pinned + 1);
      else slot.shift = span / 2 * (i - pinned + 1) / (free.length - pinned + 1);
    });
  }
  const routes = new Map<string, Route>();
  for (const { edge, a, b, ranked, start, end } of plans) {
    routes.set(edge.id, computeRoute(a, b, edge, board.items, ranked, start, end));
  }
  const paths = new Map<Route, Pt[]>();
  for (const { edge, a, b } of plans) {
    const route = routes.get(edge.id)!;
    if (!route.pts || edge.startPort || edge.endPort) continue;
    const corridor = {
      x0: Math.min(a.x, b.x) - CORRIDOR, x1: Math.max(a.x + a.w, b.x + b.w) + CORRIDOR,
      y0: Math.min(a.y, b.y) - CORRIDOR, y1: Math.max(a.y + a.h, b.y + b.h) + CORRIDOR,
    };
    const nearby: Pt[][] = [];
    for (const other of routes.values()) {
      if (other === route || !intersects(routeExtent(other), corridor)) continue;
      const points = paths.get(other) ?? samples(other);
      paths.set(other, points);
      nearby.push(points);
      if (nearby.length === 32) break;
    }
    if (!nearby.length) continue;
    const score = (pts: Pt[]) => {
      let cost = pathCost(pts, []);
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1]!, q = pts[i]!;
        const strip = { x0: Math.min(p.x, q.x) - 5, x1: Math.max(p.x, q.x) + 5,
          y0: Math.min(p.y, q.y) - 5, y1: Math.max(p.y, q.y) + 5 };
        for (const path of nearby) if (touches(path, strip)) cost += 240;
      }
      return cost;
    };
    let best = score(route.pts);
    if (best === pathCost(route.pts, [])) continue;
    const consider = (pts: Pt[]) => {
      if (board.items.some(n => touches(pts, box(n, n === a || n === b ? 0 : CLEAR)))) return;
      const cost = score(pts);
      if (cost < best) {
        routes.set(edge.id, ortho(pts));
        best = cost;
      }
    };
    const [first, elbow] = route.pts;
    for (const side of PORTS) {
      const start = portPoint(a, side, START_GAP), end = portPoint(b, side, END_GAP);
      const axis = start.dx ? 'x' : 'y';
      const sign = start.dx || start.dy;
      const lane = sign * (Math.max(sign * start[axis], sign * end[axis]) + 32);
      const lastBend = { ...end, [axis]: lane };
      const across = axis === 'x' ? 'y' : 'x';
      if (start[across] !== end[across]) {
        consider([start, { ...start, [axis]: lane }, lastBend, end]);
      }
      if (elbow[axis] === first[axis] && elbow[across] !== end[across]) {
        consider([first, elbow, { ...elbow, [axis]: lane }, lastBend, end]);
      }
    }
  }
  return routes;
}

function samples(r: Route): Pt[] {
  if (r.pts) return r.pts;
  return Array.from({ length: 17 }, (_, i) => routeLabel(r, i / 16));
}

function touches(points: Pt[], rect: Rect) {
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!, q = points[i]!;
    if (segHits(p.x, p.y, q.x, q.y, rect)) return true;
  }
  return false;
}

function intersects(a: Rect, b: Rect) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

export function labelPlacer(items: Item[], routes: Route[]) {
  const occupied = items.map(n => box(n, 3));
  const paths = routes.map(route => ({ route, extent: routeExtent(route), points: samples(route) }));
  return (route: Route, w: number, h: number) => {
    const bounds = routeExtent(route);
    const corridor = { x0: bounds.x0 - w, x1: bounds.x1 + w, y0: bounds.y0 - h, y1: bounds.y1 + h };
    const blocks = occupied.filter(b => intersects(b, corridor));
    const others = paths.filter(p => p.route !== route && intersects(p.extent, corridor));
    const fits = (x: number, y: number) => {
      const rect = { x0: x - w / 2, x1: x + w / 2, y0: y - h / 2, y1: y + h / 2 };
      if (blocks.some(b => intersects(b, rect))) return false;
      if (Math.abs(route.ex - x) < w / 2 + 9 && Math.abs(route.ey - y) < h / 2 + 9) return false;
      if (others.some(p => intersects(p.extent, rect) && touches(p.points, rect))) return false;
      occupied.push(rect);
      return true;
    };
    const points = [];
    for (const t of [0.5, 0.625, 0.375, 0.75, 0.25, 0.875, 0.125, 0.5625, 0.4375, 0.6875, 0.3125, 0.8125, 0.1875, 0.9375, 0.0625]) {
      const p = routeLabel(route, t);
      if (fits(p.x, p.y)) return p;
      points.push(p);
    }
    for (const p of points) {
      for (const shift of [-1, 1]) {
        const x = p.x + shift * w * 0.25;
        if (fits(x, p.y)) return { x, y: p.y };
        const y = p.y + shift * h * 0.32;
        if (fits(p.x, y)) return { x: p.x, y };
      }
    }
  };
}

export function routeEdge(a: Item, b: Item, edge: Pick<Edge, 'startPort' | 'endPort'> = {}, obstacles: Item[] = []): Route {
  return computeRoute(a, b, edge, obstacles, portRanks(a, b, edge.startPort, edge.endPort));
}

function computeRoute(a: Item, b: Item, edge: Pick<Edge, 'startPort' | 'endPort'>, obstacles: Item[],
  ranked: ReturnType<typeof portRanks>, start?: Slot, end?: Slot): Route {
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
  const explicit = !!(edge.startPort || edge.endPort);
  for (const { sp, ep } of explicit ? [] : ranked.slice(0, 4)) {
    const s = anchor(a, sp, START_GAP, start);
    const e = anchor(b, ep, END_GAP, end);
    const dx = e.x - s.x, dy = e.y - s.y;
    const out = dx * s.dx + dy * s.dy, into = -dx * e.dx - dy * e.dy;
    if (out <= 0 || into <= 0) continue;
    const length = Math.min(180, Math.hypot(dx, dy) * 0.44, out * 0.48, into * 0.48);
    const curve = {
      sx: s.x, sy: s.y, ex: e.x, ey: e.y,
      cx: s.x + s.dx * length, cy: s.y + s.dy * length,
      tx: e.x + e.dx * length, ty: e.y + e.dy * length,
    };
    const rail = start?.rail ?? end?.rail;
    if (rail !== undefined && sp === start?.port && ep === end?.port) {
      if (s.dx && e.dx && (rail - s.x) * s.dx > 0 && (rail - e.x) * e.dx > 0) curve.cx = curve.tx = rail;
      if (s.dy && e.dy && (rail - s.y) * s.dy > 0 && (rail - e.y) * e.dy > 0) curve.cy = curve.ty = rail;
    }
    if (rects.length === 2) return curve;
    const points = samples(curve);
    if (!rects.slice(2).some(r => touches(points, r))) return curve;
  }
  let best: { pts: Pt[]; cost: number; sp: Port; ep: Port } | null = null;
  for (const cand of ranked.slice(0, 4)) {
    if (best && cand.cost >= best.cost) break;
    const s = anchor(a, cand.sp, START_GAP, start);
    const e = anchor(b, cand.ep, END_GAP, end);
    const reverse = edge.endPort && end?.rail !== undefined && !edge.startPort;
    const path = reverse
      ? pickPath(e, NORMAL[cand.ep], s, NORMAL[cand.sp], rects)
      : pickPath(s, NORMAL[cand.sp], e, NORMAL[cand.ep], rects);
    if (reverse) path.pts.reverse();
    if (explicit && cand === ranked[0] && (start?.rail !== undefined || end?.rail !== undefined) &&
        path.cost < BLOCK_COST) return ortho(path.pts);
    const total = path.cost + cand.cost;
    if (!best || total < best.cost) best = { ...cand, pts: path.pts, cost: total };
  }
  if (best && best.cost >= BLOCK_COST && pathCost(best.pts, rects) >= BLOCK_COST) {
    const { sp, ep, pts } = best;
    const escape = escapePath(pts[0], NORMAL[sp], pts[pts.length - 1], NORMAL[ep], rects);
    if (escape && valid(escape, NORMAL[sp], NORMAL[ep]) && pathCost(escape, rects) < BLOCK_COST) return ortho(escape);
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
    const { x: qx, y: qy } = routeLabel(r, t);
    if (nearSegment(px, py, qx, qy, x, y) <= tol) return true;
    px = qx;
    py = qy;
  }
  return false;
}

export function routeLabel(r: Route, fraction = 0.5): Pt {
  const pts = r.pts;
  if (!pts || pts.length < 2) {
    const t = fraction, u = 1 - t;
    return {
      x: u ** 3 * r.sx + 3 * u * u * t * r.cx + 3 * u * t * t * r.tx + t ** 3 * r.ex,
      y: u ** 3 * r.sy + 3 * u * u * t * r.cy + 3 * u * t * t * r.ty + t ** 3 * r.ey,
    };
  }
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.y - pts[i - 1]!.y);
  let left = total * fraction;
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
