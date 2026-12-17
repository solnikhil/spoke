import type { Benchmark } from "./benchmarkTypes.ts";
import { VISUAL_SHAPES } from "./studio.ts";

const TURNS = [
  "Wireframe the checkout flow: cart, sign in, payment, confirmation.",
  "Now draw the system architecture behind that checkout: shopper, web app, payments API, order database.",
];

const SHAPES = new Set<string>(VISUAL_SHAPES);
const DETAILED = new Set(["screen", "terminal", "database", "table", "sketch"]);
const PORTS = new Set(["top", "right", "bottom", "left"]);
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_X = 5000;
const MIN_W = 132;
const MIN_H = 84;
const MAX_W = 720;
const MAX_H = 600;
const ROW_MIN = 10;

type AnyRecord = Record<string, any>;

const isObj = (value: unknown): value is AnyRecord => typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (...values: unknown[]): boolean => values.every((value) => typeof value === "number" && Number.isFinite(value));
const filled = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

const liveItems = (board: AnyRecord): AnyRecord[] =>
  Array.isArray(board.items) ? board.items.filter((item: unknown) => isObj(item) && item.status !== "rejected") : [];

const wellFormed = (result: unknown): boolean => {
  if (!isObj(result) || !filled(result.model)) return false;
  if (!isObj(result.board) || !Array.isArray(result.board.items) || !Array.isArray(result.board.edges)) return false;
  const insight = result.insight;
  if (!isObj(insight) || typeof insight.summary !== "string") return false;
  for (const key of ["decisions", "questions", "considerations"]) {
    if (!Array.isArray(insight[key]) || !insight[key].every((entry: unknown) => typeof entry === "string")) return false;
  }
  const ids = new Set<string>();
  for (const item of result.board.items) {
    if (!isObj(item) || !filled(item.id) || ids.has(item.id)) return false;
    ids.add(item.id);
    if (!filled(item.text)) return false;
    if (!finite(item.x, item.y, item.w, item.h)) return false;
    if (typeof item.color !== "string" || typeof item.kind !== "string" || typeof item.status !== "string") return false;
  }
  return true;
};

const validVisual = (item: AnyRecord): boolean => {
  const visual = item.visual;
  if (!isObj(visual) || typeof visual.shape !== "string" || !SHAPES.has(visual.shape)) return false;
  if (item.imageId !== undefined) return false;
  if (visual.icon !== undefined && (typeof visual.icon !== "string" || visual.icon.length > 48 || !KEBAB.test(visual.icon))) return false;
  let lines = 0;
  if (visual.lines !== undefined) {
    if (!Array.isArray(visual.lines) || visual.lines.length < 1 || visual.lines.length > 12) return false;
    if (!visual.lines.every((line: unknown) => filled(line) && line.trim().length <= 120)) return false;
    lines = visual.lines.length;
  }
  let paths = 0;
  if (visual.paths !== undefined) {
    if (!Array.isArray(visual.paths) || visual.paths.length < 1 || visual.paths.length > 16) return false;
    for (const path of visual.paths) {
      if (!Array.isArray(path) || path.length < 4 || path.length > 128 || path.length % 2 !== 0) return false;
      if (!path.every((n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100)) return false;
    }
    paths = visual.paths.length;
  }
  if (visual.shape === "sketch") return paths > 0;
  return DETAILED.has(visual.shape) ? lines > 0 || paths > 0 : true;
};

const detailFits = (w: number, h: number, visual: unknown): boolean => {
  if (!isObj(visual) || !SHAPES.has(visual.shape)) return false;
  const lines = Array.isArray(visual.lines) ? visual.lines.length : 0;
  const pad = Math.max(10, Math.min(16, w * 0.06));
  const band = (min: number, max: number, k: number) => Math.max(min, Math.min(max, h * k));
  if (visual.shape === "sketch") return Array.isArray(visual.paths) && visual.paths.length > 0 && h - band(18, 30, 0.2) - pad * 1.5 > 0;
  if (visual.shape === "decision") return lines <= 2;
  if (!lines) return true;
  let top: number;
  switch (visual.shape) {
    case "screen":
      top = band(22, 32, 0.2);
      break;
    case "terminal":
      top = band(24, 34, 0.22);
      break;
    case "table":
      top = band(22, 32, 0.22) + pad * 0.1;
      break;
    case "database":
      top = pad * 1.5 + Math.max(24, Math.min(30, h * 0.25)) + Math.min(12, h * 0.06);
      break;
    case "card":
      top = pad * 1.5 + Math.max(24, Math.min(32, h * 0.26)) + Math.min(12, h * 0.06);
      break;
    case "note":
      top = pad * 1.5 + 15;
      break;
    case "person":
      top = pad * 1.5 + 24;
      break;
    default:
      return false;
  }
  return (h - top - pad * 0.5) / lines >= ROW_MIN;
};

const hasLines = (item: AnyRecord, shape: string): boolean =>
  item.visual?.shape === shape && Array.isArray(item.visual.lines) && item.visual.lines.some((line: unknown) => filled(line));

const editableVisuals = (board: AnyRecord): boolean => {
  const items = liveItems(board);
  return items.length > 0 && items.every(validVisual);
};

const legibleGeometry = (board: AnyRecord): boolean => {
  const items = liveItems(board);
  return (
    items.length > 0 &&
    items.every((item) => {
      const { x, y, w, h } = item;
      if (!finite(x, y, w, h)) return false;
      if (Math.abs(x) > MAX_X || Math.abs(y) > MAX_X) return false;
      if (w < MIN_W || w > MAX_W || h < MIN_H || h > MAX_H) return false;
      return detailFits(w, h, item.visual);
    })
  );
};

const connections = (board: AnyRecord): boolean => {
  const items = liveItems(board);
  if (!items.length || !Array.isArray(board.edges)) return false;
  const byId = new Map<string, AnyRecord>(items.map((item) => [item.id, item]));
  const known = new Set<string>(board.items.filter(isObj).map((item: AnyRecord) => item.id));
  const seenIds = new Set<string>();
  const pairs = new Set<string>();
  const degree = new Map<string, number>();
  for (const edge of board.edges) {
    if (!isObj(edge)) return false;
    if (!filled(edge.from) || !filled(edge.to) || !known.has(edge.from) || !known.has(edge.to)) return false;
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
    if (!filled(edge.id) || seenIds.has(edge.id)) return false;
    seenIds.add(edge.id);
    if (edge.from === edge.to) return false;
    const pair = `${edge.from}->${edge.to}`;
    if (pairs.has(pair)) return false;
    pairs.add(pair);
    if (!filled(edge.label) || edge.label.trim().length > 60) return false;
    for (const key of ["startPort", "endPort"]) {
      if (edge[key] !== undefined && !PORTS.has(edge[key])) return false;
    }
    const source = byId.get(edge.from)!;
    const target = byId.get(edge.to)!;
    if (target.x + target.w <= source.x) return false;
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }
  return pairs.size > 0 && items.every((item) => (degree.get(item.id) ?? 0) > 0);
};

const noOverlap = (board: AnyRecord): boolean => {
  const items = liveItems(board);
  if (!items.length || !items.every((item) => finite(item.x, item.y, item.w, item.h))) return false;
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i];
      const b = items[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return false;
    }
  }
  return items.length > 0;
};

const screenFlow = (board: AnyRecord | null): boolean => {
  if (!board) return false;
  const items = liveItems(board);
  const screens = items.filter((item) => hasLines(item, "screen"));
  if (screens.length < 3) return false;
  const ids = new Set(items.map((item) => item.id));
  const touched = new Set<string>();
  let edges = 0;
  for (const edge of Array.isArray(board.edges) ? board.edges : []) {
    if (!isObj(edge) || !ids.has(edge.from) || !ids.has(edge.to) || edge.from === edge.to) continue;
    edges++;
    touched.add(edge.from);
    touched.add(edge.to);
  }
  return edges >= screens.length - 1 && screens.every((screen) => touched.has(screen.id));
};

const architecture = (first: AnyRecord | null, last: AnyRecord | null): boolean => {
  if (!first || !last) return false;
  const items = liveItems(last);
  const prior = new Set(liveItems(first).map((item) => item.id));
  const services = items.filter((item) => hasLines(item, "terminal"));
  const stores = items.filter((item) => hasLines(item, "database"));
  const clients = items.filter((item) => item.visual?.shape === "person" || hasLines(item, "screen"));
  const added = items.filter((item) => !prior.has(item.id)).length;
  return services.length >= 1 && stores.length >= 1 && clients.length >= 1 && added >= 2;
};

const benchmark: Benchmark = {
  id: "visual",
  turns: TURNS,
  assess(results) {
    const list: unknown[] = Array.isArray(results) ? results : [];
    const boards: (AnyRecord | null)[] = list.map((result) => (isObj(result) && isObj(result.board) ? result.board : null));
    const each = (check: (board: AnyRecord) => boolean): boolean => boards.length > 0 && boards.every((board) => board !== null && check(board));
    return {
      results: list.length === TURNS.length && list.every(wellFormed),
      editableVisuals: each(editableVisuals),
      legibleGeometry: each(legibleGeometry),
      connections: each(connections),
      noOverlap: each(noOverlap),
      turn1ScreenFlow: screenFlow(boards[0] ?? null),
      turn2Architecture: boards.length >= TURNS.length && architecture(boards[0] ?? null, boards[boards.length - 1] ?? null),
    };
  },
};

export default benchmark;
