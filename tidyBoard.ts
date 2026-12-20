import type { Board, Item } from './model.ts';

export function wantsCleanup(text: string) {
  return /^(?:(?:please|just|(?:can|could|would) you) )*(?:clean up|tidy up|organize|reorganize|arrange|straighten out|neaten up) (?:everything|(?:the |this |my |our )?(?:board|canvas|layout))(?: (?:for me|please))*$/i.test(text);
}

const GAP_X = 160;
const GAP_Y = 72;
const INNER_X = 32;
const INNER_Y = 24;
const FIXED_KINDS = new Set(['ink', 'arrow', 'text']);
const STOP = new Set([
  'a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'with', 'on', 'in', 'at', 'by', 'from',
  'is', 'are', 'am', 'be', 'been', 'being', 'was', 'were', 'it', 'its', 'this', 'that', 'these', 'those',
  'as', 'but', 'if', 'then', 'so', 'than', 'too', 'very', 'can', 'could', 'should', 'would', 'will',
  'do', 'does', 'did', 'has', 'have', 'had', 'not', 'no', 'yes', 'we', 'you', 'our', 'your', 'my',
  'us', 'me', 'i', 'they', 'them', 'their', 'he', 'she', 'his', 'her', 'about', 'into', 'over', 'under',
  'up', 'down', 'out', 'off', 'per', 'via', 'how', 'what', 'why', 'when', 'where', 'who', 'which',
  'add', 'make', 'new', 'use', 'using', 'need', 'needs', 'want', 'wants', 'get', 'also', 'more',
]);
const STATUS_RANK: Record<string, number> = {
  open: 0, proposed: 1, accepted: 2, deferred: 3, rejected: 4, superseded: 5,
};

type Rect = { x: number; y: number; w: number; h: number };
type Offset = { x: number; y: number };
type Unit = { items: Item[]; offsets: Offset[]; w: number; h: number; order: number };
type Block = { items: Item[]; offsets: Offset[]; w: number; h: number; rank: number; key: string; tie: string };

function isFixed(item: Item) {
  return Boolean(item.binding) || FIXED_KINDS.has(item.kind);
}

function statusRank(status: string) {
  return STATUS_RANK[status] ?? 2;
}

function normalizeText(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function stem(token: string) {
  return token.length > 3 && token.endsWith('s') && !token.endsWith('ss') ? token.slice(0, -1) : token;
}

function tokenize(text: string) {
  const raw = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const tokens: string[] = [];
  for (const word of raw) {
    if (word.length < 2 || STOP.has(word)) continue;
    const token = stem(word);
    if (token.length < 2 || STOP.has(token)) continue;
    tokens.push(token);
  }
  return tokens;
}

function overlaps(a: Rect, b: Rect) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

class DisjointSet {
  parent: number[];
  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
  }
  find(i: number): number {
    let root = i;
    while (this.parent[root] !== root) root = this.parent[root];
    while (this.parent[i] !== root) {
      const next = this.parent[i];
      this.parent[i] = root;
      i = next;
    }
    return root;
  }
  union(a: number, b: number) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent[Math.max(ra, rb)] = Math.min(ra, rb);
  }
}

function gridOffsets(items: Item[], columns: number): { offsets: Offset[]; w: number; h: number } {
  const rows = Math.ceil(items.length / columns);
  const colWidths = Array<number>(columns).fill(0);
  const rowHeights = Array<number>(rows).fill(0);
  items.forEach((item, i) => {
    const col = i % columns, row = Math.floor(i / columns);
    colWidths[col] = Math.max(colWidths[col], item.w);
    rowHeights[row] = Math.max(rowHeights[row], item.h);
  });
  const colX: number[] = [];
  let x = 0;
  for (let c = 0; c < columns; c++) {
    colX.push(x);
    x += colWidths[c] + INNER_X;
  }
  const rowY: number[] = [];
  let y = 0;
  for (let r = 0; r < rows; r++) {
    rowY.push(y);
    y += rowHeights[r] + INNER_Y;
  }
  const offsets = items.map((_, i) => ({ x: colX[i % columns], y: rowY[Math.floor(i / columns)] }));
  return {
    offsets,
    w: colWidths.reduce((a, b) => a + b, 0) + INNER_X * Math.max(0, columns - 1),
    h: rowHeights.reduce((a, b) => a + b, 0) + INNER_Y * Math.max(0, rows - 1),
  };
}

function buildUnit(items: Item[], order: number): Unit {
  const minX = Math.min(...items.map(item => item.x));
  const minY = Math.min(...items.map(item => item.y));
  const raw = items.map(item => ({ x: item.x - minX, y: item.y - minY }));
  const rects = items.map((item, i) => ({ x: raw[i].x, y: raw[i].y, w: item.w, h: item.h }));
  let conflict = false;
  for (let i = 0; i < rects.length && !conflict; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      if (overlaps(rects[i], rects[j])) {
        conflict = true;
        break;
      }
    }
  }
  if (conflict) {
    const columns = Math.max(1, Math.ceil(Math.sqrt(items.length)));
    const laid = gridOffsets(items, columns);
    return { items, offsets: laid.offsets, w: laid.w, h: laid.h, order };
  }
  let w = 0, h = 0;
  items.forEach((item, i) => {
    w = Math.max(w, raw[i].x + item.w);
    h = Math.max(h, raw[i].y + item.h);
  });
  return { items, offsets: raw, w, h, order };
}

function orderComponent(component: number[], adjacency: Map<number, Set<number>>) {
  const members = new Set(component);
  const indegree = new Map<number, number>();
  for (const unit of component) indegree.set(unit, 0);
  for (const unit of component) {
    for (const target of adjacency.get(unit) ?? []) if (members.has(target)) indegree.set(target, (indegree.get(target) ?? 0) + 1);
  }
  const remaining = new Set(component);
  const ordered: number[] = [];
  while (remaining.size) {
    let pick = -1;
    let bestReady = Infinity;
    let bestAny = Infinity;
    for (const unit of remaining) {
      if (unit < bestAny) bestAny = unit;
      if ((indegree.get(unit) ?? 0) === 0 && unit < bestReady) {
        bestReady = unit;
        pick = unit;
      }
    }
    if (pick < 0) pick = bestAny;
    remaining.delete(pick);
    ordered.push(pick);
    for (const target of adjacency.get(pick) ?? []) {
      if (remaining.has(target)) indegree.set(target, (indegree.get(target) ?? 0) - 1);
    }
  }
  return ordered;
}

function layoutHierarchy(component: number[], units: Unit[], adjacency: Map<number, Set<number>>): Block {
  const ordered = orderComponent(component, adjacency);
  const position = new Map<number, number>();
  ordered.forEach((unit, i) => position.set(unit, i));
  const level = new Map<number, number>();
  for (const unit of ordered) level.set(unit, 0);
  for (const unit of ordered) {
    const current = level.get(unit)!;
    for (const target of adjacency.get(unit) ?? []) {
      const targetPos = position.get(target);
      if (targetPos === undefined || targetPos <= position.get(unit)!) continue;
      if ((level.get(target) ?? 0) < current + 1) level.set(target, current + 1);
    }
  }
  const columns = new Map<number, number[]>();
  for (const unit of ordered) {
    const l = level.get(unit)!;
    const column = columns.get(l) ?? [];
    column.push(unit);
    columns.set(l, column);
  }
  const levels = [...columns.keys()].sort((a, b) => a - b);
  const items: Item[] = [];
  const offsets: Offset[] = [];
  const parents = new Map<number, number[]>();
  for (const from of ordered) {
    for (const to of adjacency.get(from) ?? []) {
      if (level.get(to)! <= level.get(from)!) continue;
      const list = parents.get(to) ?? [];
      list.push(from);
      parents.set(to, list);
    }
  }
  const heights = levels.map(l => columns.get(l)!.reduce((h, id) => h + units[id].h + GAP_Y, -GAP_Y));
  const maxH = Math.max(...heights);
  const centers = new Map<number, number>();
  let x = 0;
  for (const l of levels) {
    const column = columns.get(l)!;
    const targets = new Map<number, number>();
    for (const id of column) {
      const list = parents.get(id);
      if (list) targets.set(id, list.reduce((sum, p) => sum + centers.get(p)!, 0) / list.length);
    }
    column.sort((a, b) => (targets.get(a) ?? 0) - (targets.get(b) ?? 0) || units[a].order - units[b].order);
    const width = Math.max(...column.map(unit => units[unit].w));
    let y = (maxH - heights[l]) / 2;
    for (const unitId of column) {
      const unit = units[unitId];
      centers.set(unitId, y + unit.h / 2);
      unit.items.forEach((item, i) => {
        items.push(item);
        offsets.push({ x: x + unit.offsets[i].x, y: y + unit.offsets[i].y });
      });
      y += unit.h + GAP_Y;
    }
    x += width + GAP_X;
  }
  let rank = Infinity;
  let key = '';
  let tie = '';
  for (const item of items) {
    rank = Math.min(rank, statusRank(item.status));
    const text = normalizeText(item.text);
    if (!key || text < key) key = text;
    if (!tie || item.id < tie) tie = item.id;
  }
  return { items, offsets, w: Math.max(0, x - GAP_X), h: Math.max(0, maxH), rank, key, tie };
}

function similar(a: { tokens: Set<string>; key: string }, b: { tokens: Set<string>; key: string }) {
  if (a.key && a.key === b.key) return true;
  if (!a.tokens.size || !b.tokens.size) return false;
  let shared = 0;
  for (const token of a.tokens) if (b.tokens.has(token)) shared++;
  if (!shared) return false;
  const union = a.tokens.size + b.tokens.size - shared;
  const jaccard = shared / union;
  const contain = shared / Math.min(a.tokens.size, b.tokens.size);
  return jaccard >= 0.5 || (shared >= 2 && jaccard >= 0.34) || (contain >= 0.5 && jaccard >= 0.25);
}

function clusterBlocks(singletons: Unit[]): Block[] {
  const signatures = singletons.map(unit => {
    const tokens = tokenize(unit.items[0].text);
    const key = tokens.length
      ? [...tokens].sort().join(' ')
      : normalizeText(unit.items[0].text);
    return { tokens: new Set(tokens), key };
  });
  const sets = new DisjointSet(singletons.length);
  const exact = new Map<string, number>();
  const buckets = new Map<string, number[]>();
  signatures.forEach((signature, i) => {
    if (signature.key) {
      const prior = exact.get(signature.key);
      if (prior === undefined) exact.set(signature.key, i);
      else sets.union(prior, i);
    }
    const candidates = new Set<number>();
    for (const token of signature.tokens) {
      const bucket = buckets.get(token);
      if (bucket) for (const other of bucket) candidates.add(other);
      if (bucket) bucket.push(i);
      else buckets.set(token, [i]);
    }
    for (const other of candidates) {
      if (sets.find(other) === sets.find(i)) continue;
      if (similar(signatures[i], signatures[other])) sets.union(other, i);
    }
  });
  const clusters = new Map<number, number[]>();
  singletons.forEach((_, i) => {
    const root = sets.find(i);
    const cluster = clusters.get(root) ?? [];
    cluster.push(i);
    clusters.set(root, cluster);
  });
  const blocks: Block[] = [];
  for (const indices of clusters.values()) {
    const items = indices
      .map(i => singletons[i].items[0])
      .sort((a, b) => statusRank(a.status) - statusRank(b.status) || normalizeText(a.text).localeCompare(normalizeText(b.text)) || a.id.localeCompare(b.id));
    const columns = items.length <= 6 ? items.length : Math.ceil(Math.sqrt(items.length));
    const laid = gridOffsets(items, Math.max(1, columns));
    let rank = Infinity;
    let key = '';
    let tie = '';
    for (const item of items) {
      rank = Math.min(rank, statusRank(item.status));
      const text = normalizeText(item.text);
      if (!key || text < key) key = text;
      if (!tie || item.id < tie) tie = item.id;
    }
    blocks.push({ items, offsets: laid.offsets, w: laid.w, h: laid.h, rank, key, tie });
  }
  return blocks;
}

export function tidyBoard(board: Board): Board {
  const movable = board.items.filter(item => !isFixed(item));
  if (movable.length < 2) return board;

  const keysOf = (item: Item): string[] => {
    const keys: string[] = [];
    if (item.group) keys.push(`group:${item.group}`);
    if (item.enclosure) keys.push(`enclosure:${item.enclosure}`);
    for (const frame of item.frames ?? []) keys.push(`frame:${frame.id}`);
    return keys;
  };
  const fixedKeys = new Set<string>();
  for (const item of board.items) {
    if (isFixed(item)) for (const key of keysOf(item)) fixedKeys.add(key);
  }

  const groups = new DisjointSet(movable.length);
  const byKey = new Map<string, number>();
  movable.forEach((item, i) => {
    for (const key of keysOf(item)) {
      const prior = byKey.get(key);
      if (prior === undefined) byKey.set(key, i);
      else groups.union(prior, i);
    }
  });

  const unitMap = new Map<number, number[]>();
  movable.forEach((_, i) => {
    const root = groups.find(i);
    const members = unitMap.get(root) ?? [];
    members.push(i);
    unitMap.set(root, members);
  });

  const units: Unit[] = [];
  const itemToUnit = new Map<string, number>();
  const pinned = new Set<string>();
  for (const members of unitMap.values()) {
    members.sort((a, b) => a - b);
    const unitItems = members.map(i => movable[i]);
    if (unitItems.some(item => keysOf(item).some(key => fixedKeys.has(key)))) {
      for (const item of unitItems) pinned.add(item.id);
      continue;
    }
    const unitIndex = units.length;
    const unit = buildUnit(unitItems, Math.min(...members));
    units.push(unit);
    for (const item of unitItems) itemToUnit.set(item.id, unitIndex);
  }

  const adjacency = new Map<number, Set<number>>();
  const undirected = new Map<number, Set<number>>();
  for (const edge of board.edges) {
    const from = itemToUnit.get(edge.from);
    const to = itemToUnit.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const out = adjacency.get(from) ?? new Set<number>();
    out.add(to);
    adjacency.set(from, out);
    const a = undirected.get(from) ?? new Set<number>();
    a.add(to);
    undirected.set(from, a);
    const b = undirected.get(to) ?? new Set<number>();
    b.add(from);
    undirected.set(to, b);
  }

  const visited = new Set<number>();
  const blocks: Block[] = [];
  const singletons: Unit[] = [];
  for (let start = 0; start < units.length; start++) {
    if (visited.has(start)) continue;
    const component: number[] = [];
    const stack = [start];
    visited.add(start);
    while (stack.length) {
      const unit = stack.pop()!;
      component.push(unit);
      for (const next of undirected.get(unit) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          stack.push(next);
        }
      }
    }
    const unit = units[start];
    if (component.length === 1 && unit.items.length === 1 && !unit.items[0].group) {
      singletons.push(unit);
    } else {
      blocks.push(layoutHierarchy(component, units, adjacency));
    }
  }
  blocks.push(...clusterBlocks(singletons));
  blocks.sort((a, b) => a.rank - b.rank || a.key.localeCompare(b.key) || a.tie.localeCompare(b.tie));

  const fixed = board.items.filter(item => isFixed(item) || pinned.has(item.id));
  const originX = fixed.length ? Math.max(...fixed.map(item => item.x + item.w)) + GAP_X : 0;
  const originY = 0;
  const totalArea = blocks.reduce((sum, block) => sum + (block.w + GAP_X) * (block.h + GAP_Y), 0);
  const maxWidth = blocks.reduce((max, block) => Math.max(max, block.w), 0);
  const target = Math.max(maxWidth, Math.ceil(Math.sqrt(totalArea * 2.5)) + GAP_X);

  const positioned = new Map<string, Offset>();
  let x = originX, y = originY, rowHeight = 0;
  for (const block of blocks) {
    if (x > originX && x + block.w > originX + target) {
      x = originX;
      y += rowHeight + GAP_Y;
      rowHeight = 0;
    }
    block.items.forEach((item, i) => positioned.set(item.id, { x: x + block.offsets[i].x, y: y + block.offsets[i].y }));
    x += block.w + GAP_X;
    rowHeight = Math.max(rowHeight, block.h);
  }

  const items = board.items.map(item => {
    const spot = positioned.get(item.id);
    return spot && (spot.x !== item.x || spot.y !== item.y) ? { ...item, x: spot.x, y: spot.y } : item;
  });
  return items.some((item, i) => item !== board.items[i]) ? { ...board, items } : board;
}
