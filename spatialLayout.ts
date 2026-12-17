import type { Board, Item } from "./model.ts";

const MARGIN = 16;
const GAP_X = 64;
const GAP_Y = 32;
const COORD_LIMIT = 20000;
const CELL = 512;
const FALLBACK_STEPS = 4096;

type Rect = { x: number; y: number; w: number; h: number };

function hits(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function inflate(rect: Rect): Rect {
  return { x: rect.x - MARGIN, y: rect.y - MARGIN, w: rect.w + MARGIN * 2, h: rect.h + MARGIN * 2 };
}

function cellSpan(rect: Rect): [number, number, number, number] {
  const cell = (value: number) => Math.floor(Math.max(-COORD_LIMIT, Math.min(COORD_LIMIT, value)) / CELL);
  return [
    cell(rect.x),
    cell(rect.y),
    cell(rect.x + rect.w),
    cell(rect.y + rect.h),
  ];
}

class Grid {
  private cells = new Map<string, number[]>();
  private boxes: (Rect | undefined)[] = [];

  add(index: number, rect: Rect): void {
    const box = inflate(rect);
    this.boxes[index] = box;
    const [x0, y0, x1, y1] = cellSpan(box);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = `${cx}:${cy}`;
        const bucket = this.cells.get(key);
        if (bucket) bucket.push(index);
        else this.cells.set(key, [index]);
      }
    }
  }

  remove(index: number): void {
    const box = this.boxes[index];
    if (!box) return;
    const [x0, y0, x1, y1] = cellSpan(box);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const key = `${cx}:${cy}`;
        const bucket = this.cells.get(key);
        if (!bucket) continue;
        const at = bucket.indexOf(index);
        if (at >= 0) bucket.splice(at, 1);
        if (!bucket.length) this.cells.delete(key);
      }
    }
    this.boxes[index] = undefined;
  }

  collisions(rect: Rect, skip: number): number[] {
    const found: number[] = [];
    const [x0, y0, x1, y1] = cellSpan(rect);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const bucket = this.cells.get(`${cx}:${cy}`);
        if (!bucket) continue;
        for (const index of bucket) {
          if (index === skip || found.includes(index)) continue;
          const box = this.boxes[index];
          if (box && hits(rect, box)) found.push(index);
        }
      }
    }
    return found;
  }
}

function candidates(origin: Item, obstacles: Rect[]): Rect[] {
  const seen = new Set<string>();
  const scored: { rect: Rect; distance: number }[] = [];
  const push = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (Math.abs(x) > COORD_LIMIT || Math.abs(y) > COORD_LIMIT) return;
    const key = `${x}:${y}`;
    if (seen.has(key)) return;
    seen.add(key);
    const dx = x - origin.x;
    const dy = y - origin.y;
    scored.push({ rect: { x, y, w: origin.w, h: origin.h }, distance: dx * dx + dy * dy });
  };
  for (const o of obstacles) {
    const right = o.x + o.w + GAP_X;
    const left = o.x - origin.w - GAP_X;
    const below = o.y + o.h + GAP_Y;
    const above = o.y - origin.h - GAP_Y;
    push(right, origin.y);
    push(left, origin.y);
    push(origin.x, below);
    push(origin.x, above);
    push(right, o.y);
    push(left, o.y);
    push(o.x, below);
    push(o.x, above);
  }
  scored.sort((a, b) => a.distance - b.distance || a.rect.y - b.rect.y || a.rect.x - b.rect.x);
  return scored.map((entry) => entry.rect);
}

function fallback(rect: Rect, obstacles: Rect[], grid: Grid, index: number): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const o of obstacles) {
    if (o.x < minX) minX = o.x;
    if (o.y < minY) minY = o.y;
    if (o.x + o.w > maxRight) maxRight = o.x + o.w;
    if (o.y + o.h > maxBottom) maxBottom = o.y + o.h;
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxRight = 0;
    maxBottom = 0;
  }
  for (let step = 0; step < FALLBACK_STEPS; step++) {
    const below = { x: minX, y: maxBottom + GAP_Y + step * (rect.h + GAP_Y), w: rect.w, h: rect.h };
    if (Math.abs(below.y) <= COORD_LIMIT && !grid.collisions(below, index).length) return below;
    const right = { x: maxRight + GAP_X + step * (rect.w + GAP_X), y: minY, w: rect.w, h: rect.h };
    if (Math.abs(right.x) <= COORD_LIMIT && !grid.collisions(right, index).length) return right;
  }
  const clamp = (value: number): number => Math.max(-COORD_LIMIT, Math.min(COORD_LIMIT, value));
  return { x: clamp(maxRight + GAP_X), y: clamp(maxBottom + GAP_Y), w: rect.w, h: rect.h };
}

function spaceScreenFlow(board: Board): Board {
  if (board.items.length < 2 || !board.items.some(item => item.visual?.shape === "screen")) return board;
  const row = [...board.items].sort((a, b) => a.x - b.x);
  const center = row[0].y + row[0].h / 2;
  if (!row.every(item => Math.abs(item.y + item.h / 2 - center) <= 20)) return board;
  const positions = new Map(row.map((item, index) => [item.id, index]));
  const gaps = new Map<number, number>();
  const edges = board.edges.map(edge => {
    const a = positions.get(edge.from), b = positions.get(edge.to);
    if (a === undefined || b === undefined || edge.startPort || edge.endPort) return edge;
    if (Math.abs(a - b) > 1) return { ...edge, startPort: "top" as const, endPort: "top" as const };
    if (edge.label) gaps.set(Math.min(a, b), Math.min(188, 48 + edge.label.length * 7));
    return edge;
  });
  const shifted = new Map<string, Item>();
  let offset = 0;
  for (let i = 1; i < row.length; i++) {
    const prev = row[i - 1], item = row[i];
    offset += Math.max(0, prev.x + prev.w + (gaps.get(i - 1) ?? MARGIN) - item.x);
    if (item.x + offset > COORD_LIMIT) return board;
    if (offset) shifted.set(item.id, { ...item, x: item.x + offset });
  }
  return { items: board.items.map(item => shifted.get(item.id) ?? item), edges };
}

export function settleLayout(before: Board, after: Board): Board {
  if (!before.items.length) after = spaceScreenFlow(after);
  const prior = new Set(before.items.map((item) => item.id));
  const fresh: number[] = [];
  for (let index = 0; index < after.items.length; index++) {
    if (!prior.has(after.items[index].id)) fresh.push(index);
  }
  if (!fresh.length) return after;

  const freshSet = new Set(fresh);
  const grid = new Grid();
  const rects: Rect[] = after.items.map((item, index) => {
    const rect = { x: item.x, y: item.y, w: item.w, h: item.h };
    grid.add(index, rect);
    return rect;
  });
  const fixed = new Set<number>();
  for (let index = 0; index < after.items.length; index++) {
    if (!freshSet.has(index)) fixed.add(index);
  }
  const moved = new Map<number, { x: number; y: number }>();

  for (const index of fresh) {
    const rect = rects[index];
    const blocking = grid.collisions(rect, index).some((other) => fixed.has(other));
    if (!blocking) {
      fixed.add(index);
      continue;
    }
    const obstacles: Rect[] = [];
    for (let other = 0; other < rects.length; other++) {
      if (other !== index) obstacles.push(rects[other]);
    }
    let chosen: Rect | undefined;
    for (const option of candidates(after.items[index], obstacles)) {
      if (!grid.collisions(option, index).length) {
        chosen = option;
        break;
      }
    }
    if (!chosen) chosen = fallback(rect, obstacles, grid, index);
    grid.remove(index);
    rects[index] = chosen;
    grid.add(index, chosen);
    moved.set(index, { x: chosen.x, y: chosen.y });
    fixed.add(index);
  }

  if (!moved.size) return after;
  return {
    ...after,
    items: after.items.map((item, index) => {
      const position = moved.get(index);
      return position ? { ...item, x: position.x, y: position.y } : item;
    }),
  };
}
