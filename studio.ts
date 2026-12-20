import {
  KINDS,
  MAX_PATCHES,
  PATCH_SCHEMA,
  STATUSES,
  applyPatchesWithRefs,
  createSseParser,
  parsePatches,
} from "./inference.ts";
import type { Patch } from "./inference.ts";
import { isNegated, restatementRelation, scope } from "./model.ts";
import type { Board, Edge, Item } from "./model.ts";
import { readStudioStream } from "./studioStream.ts";
import type { ThinkingMode } from "./thinkingModes.ts";
import { captureText, requestsLayout } from "./capture.ts";
import { compressFields, conceptSchemas, fieldList, pastExperience, readConcept } from "./concepts.ts";
import { retired } from "./workingBoard.ts";
import { parseSpokenHandoff } from "./handoffScope.ts";

export type Engine = "nexus" | "gemini";

export type Insight = {
  summary: string;
  decisions: string[];
  questions: string[];
  considerations: string[];
  evidence?: string[];
  answer?: string;
};

export const VISUAL_SHAPES = [
  "card",
  "screen",
  "database",
  "person",
  "decision",
  "note",
  "terminal",
  "table",
  "sketch",
] as const;
export type VisualShape = (typeof VISUAL_SHAPES)[number];

export type Visual = {
  shape: VisualShape;
  icon?: string;
  lines?: string[];
  paths?: number[][];
};

export type StudioItem = Item & { visual?: Visual };
export type StudioBoard = Board & { insight?: Insight };

export type Placement = {
  id: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  color?: string;
  visual?: Visual;
};

export type StudioPlan = {
  patches: Patch[];
  evidence?: string[];
  layout: Placement[];
  insight: Insight;
  confidence: number;
};

export type StudioRequest = {
  mode?: ThinkingMode;
  board: Board;
  selected: string[];
  text: string;
  context: string[];
  engine: Engine;
  preview: boolean;
};

export type BriefRequest = {
  board: Board;
  title: string;
  intent: string;
  destination: string;
  engine: Engine;
};

export type StudioResult = {
  board: Board;
  insight: Insight;
  model: string;
};

export type StudioMessages = {
  system: string;
  user: string;
};

export type StudioFormatMode = "schema" | "json" | "text";

export const STUDIO_ENDPOINT = "/__spoke/studio";
export const BRIEF_ENDPOINT = "/__spoke/brief";
export const ENGINES_ENDPOINT = "/__spoke/engines";
export const NEXUS_URL = "https://api.fireworks.ai/inference/v1/chat/completions";
export const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const DEFAULT_NEXUS_MODEL = "auto";
export const DEFAULT_GEMINI_MODEL = "gemini-4-neon";
export const MAX_STUDIO_TEXT_CHARS = 4000;
export const MAX_CONTEXT_ENTRIES = 24;
export const MAX_CONTEXT_CHARS = 6000;
export const MAX_CONTEXT_ENTRY_CHARS = 600;
export const MAX_PROMPT_ITEMS = 120;
export const MAX_PROMPT_EDGES = 200;
export const MAX_BRIEF_ITEMS = 512;
export const MAX_BRIEF_EDGES = 768;
export const MAX_BRIEF_TEXT_CHARS = 400;
export const MAX_BRIEF_LABEL_CHARS = 100;
export const MAX_BRIEF_TITLE_CHARS = 160;
export const MAX_BRIEF_INTENT_CHARS = 600;
export const MAX_LAYOUT = 32;
export const MAX_INSIGHT_ITEMS = 8;
export const LOW_CONFIDENCE = 0.4;
export const LOW_CONFIDENCE_CLARIFICATION =
  "Spoke was not confident it understood the last request, so the board was left unchanged. What exactly should change?";
export const RESPONSE_SCHEMA_NAME = "spoke_studio_plan";

const MAX_BOARD_ITEMS = 800;
const MAX_BOARD_EDGES = 1600;
const MAX_ID_CHARS = 120;
const HEX_COLOR = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/;
const ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MIN_W = 120;
const MAX_W = 720;
const MIN_H = 56;
const MAX_H = 600;
const COORD_LIMIT = 20000;
const GAP_Y = 56;
const GAP_X = 160;
const OVERLAP_MARGIN = 16;

export const DESTINATION_LABELS: Record<string, string> = {
  t3: "T3 Code",
  cursor: "Cursor",
  "claude-code": "Claude Code",
  codex: "Codex",
  other: "general",
};

export function emptyInsight(): Insight {
  return { summary: "", decisions: [], questions: [], considerations: [] };
}

export function hasInsight(insight: Insight | undefined): boolean {
  if (!insight) return false;
  return (
    insight.summary.trim().length > 0 ||
    insight.decisions.length > 0 ||
    insight.questions.length > 0 ||
    insight.considerations.length > 0 ||
    Boolean(insight.answer && insight.answer.trim())
  );
}

export function resolveNexusModel(): string {
  return process.env.SPOKE_FIREWORKS_MODEL?.trim() || DEFAULT_NEXUS_MODEL;
}

export function resolveGeminiModel(): string {
  const raw = (process.env.SPOKE_GEMINI_MODEL?.trim() || "").replace(/^models\//, "");
  return MODEL_NAME.test(raw) && raw.toLowerCase() !== "auto" ? raw : DEFAULT_GEMINI_MODEL;
}

export function geminiModelUrl(model: string): string {
  return `${GEMINI_API_BASE}/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseVisual(value: unknown): Visual | undefined {
  if (!isRecord(value)) return undefined;
  const shape = typeof value.shape === "string" ? value.shape.trim().toLowerCase() : "";
  if (!(VISUAL_SHAPES as readonly string[]).includes(shape)) return undefined;
  const visual: Visual = { shape: shape as VisualShape };
  if (typeof value.icon === "string") {
    const icon = value.icon.trim().toLowerCase();
    if (icon.length <= 48 && ICON_NAME.test(icon)) visual.icon = icon;
  }
  if (Array.isArray(value.lines)) {
    const lines: string[] = [];
    for (const entry of value.lines) {
      if (typeof entry !== "string") continue;
      const line = entry.replace(/\s+/g, " ").trim().slice(0, 120);
      if (line) lines.push(line);
      if (lines.length >= 12) break;
    }
    if (lines.length) visual.lines = lines;
  }
  if (Array.isArray(value.paths)) {
    const paths: number[][] = [];
    for (const entry of value.paths) {
      if (!Array.isArray(entry) || entry.length < 4 || entry.length > 128 || entry.length % 2 !== 0) continue;
      if (!entry.every((n) => typeof n === "number" && Number.isFinite(n))) continue;
      const path: number[] = [];
      for (const n of entry as number[]) path.push(Math.round(Math.max(0, Math.min(100, n)) * 100) / 100);
      paths.push(path);
      if (paths.length >= 16) break;
    }
    if (paths.length) visual.paths = paths;
  }
  return visual;
}

function cloneVisual(visual: Visual): Visual {
  const copy: Visual = { shape: visual.shape };
  if (visual.icon) copy.icon = visual.icon;
  if (visual.lines) copy.lines = [...visual.lines];
  if (visual.paths) copy.paths = visual.paths.map((path) => [...path]);
  return copy;
}

function parseBoard(value: unknown): Board {
  if (!isRecord(value) || !Array.isArray(value.items) || !Array.isArray(value.edges)) throw new Error("bad_board");
  if (value.items.length > MAX_BOARD_ITEMS || value.edges.length > MAX_BOARD_EDGES) throw new Error("bad_board");
  const number = (raw: unknown): number => {
    if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error("bad_board");
    return raw;
  };
  const string = (raw: unknown, max: number): string => {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > max) throw new Error("bad_board");
    return raw;
  };
  const ids = new Set<string>();
  const items: StudioItem[] = value.items.map((raw) => {
    if (!isRecord(raw)) throw new Error("bad_board");
    const id = string(raw.id, MAX_ID_CHARS);
    if (ids.has(id)) throw new Error("bad_board");
    ids.add(id);
    if (typeof raw.text !== "string" || raw.text.length > 2000) throw new Error("bad_board");
    const item: StudioItem = {
      id,
      text: raw.text,
      x: number(raw.x),
      y: number(raw.y),
      w: number(raw.w),
      h: number(raw.h),
      color: string(raw.color, 40),
      kind: string(raw.kind, 40),
      status: string(raw.status, 40),
    };
    if (raw.group !== undefined) {
      if (typeof raw.group !== "string" || raw.group.length > MAX_ID_CHARS) throw new Error("bad_board");
      if (raw.group) item.group = raw.group;
    }
    const visual = parseVisual(raw.visual);
    if (visual) item.visual = visual;
    return item;
  });
  const edgeIds = new Set<string>();
  const edges: Edge[] = [];
  for (const raw of value.edges) {
    if (!isRecord(raw)) throw new Error("bad_board");
    const id = string(raw.id, MAX_ID_CHARS);
    if (edgeIds.has(id)) throw new Error("bad_board");
    edgeIds.add(id);
    const from = string(raw.from, MAX_ID_CHARS);
    const to = string(raw.to, MAX_ID_CHARS);
    if (raw.label !== undefined && (typeof raw.label !== "string" || raw.label.length > 200)) throw new Error("bad_board");
    if (!ids.has(from) || !ids.has(to) || from === to) continue;
    const edge: Edge = { id, from, to };
    for (const key of ["startPort", "endPort"] as const) {
      const port = raw[key];
      if (port === "top" || port === "bottom" || port === "left" || port === "right") edge[key] = port;
    }
    if (typeof raw.label === "string" && raw.label) edge.label = raw.label;
    edges.push(edge);
  }
  const board: StudioBoard = { items, edges };
  if (isRecord(value.insight)) {
    const previous = normalizeInsight(value.insight);
    if (hasInsight(previous)) board.insight = previous;
  }
  return board;
}

function parseEngine(value: unknown): Engine {
  if (value !== "nexus" && value !== "gemini") throw new Error("bad_engine");
  return value;
}

export function parseStudioRequest(value: unknown): StudioRequest {
  try {
    if (!isRecord(value)) throw new Error("bad");
    const board = parseBoard(value.board);
    if (typeof value.text !== "string") throw new Error("bad");
    const text = value.text.trim();
    if (text.length > MAX_STUDIO_TEXT_CHARS) throw new Error("bad");
    const rawSelected = value.selected === undefined ? [] : value.selected;
    if (!Array.isArray(rawSelected) || rawSelected.length > 100) throw new Error("bad");
    const selected: string[] = [];
    for (const entry of rawSelected) {
      if (typeof entry !== "string" || entry.length === 0 || entry.length > MAX_ID_CHARS) throw new Error("bad");
      if (!selected.includes(entry) && board.items.some((item) => item.id === entry)) selected.push(entry);
    }
    const rawContext = value.context === undefined ? [] : value.context;
    if (!Array.isArray(rawContext) || rawContext.length > 100) throw new Error("bad");
    const lines: string[] = [];
    for (const entry of rawContext) {
      if (typeof entry !== "string") throw new Error("bad");
      const line = entry.replace(/\s+/g, " ").trim().slice(0, MAX_CONTEXT_ENTRY_CHARS);
      if (line) lines.push(line);
    }
    const context: string[] = [];
    let total = 0;
    for (let index = lines.length - 1; index >= 0 && context.length < MAX_CONTEXT_ENTRIES; index--) {
      const line = lines[index];
      if (total + line.length > MAX_CONTEXT_CHARS) break;
      context.unshift(line);
      total += line.length;
    }
    const engine = parseEngine(value.engine);
    if (value.preview !== undefined && typeof value.preview !== "boolean") throw new Error("bad");
    const mode = value.mode;
    if (mode !== undefined && mode !== "listen" && mode !== "brainstorm" && mode !== "challenge" && mode !== "architect" && mode !== "design") throw new Error("bad");
    return { board, selected, text, context, engine, preview: value.preview === true, ...(mode && { mode }) };
  } catch {
    throw new Error("invalid_request");
  }
}

function assertBriefFits(board: Board, title: string, intent: string): void {
  if (title.length > MAX_BRIEF_TITLE_CHARS || intent.length > MAX_BRIEF_INTENT_CHARS) throw new Error("brief_too_large");
  const active = scope(board, []);
  if (active.items.length > MAX_BRIEF_ITEMS || active.edges.length > MAX_BRIEF_EDGES) throw new Error("brief_too_large");
  for (const item of active.items) {
    if (item.text.length > MAX_BRIEF_TEXT_CHARS) throw new Error("brief_too_large");
  }
  for (const edge of active.edges) {
    if (edge.label && edge.label.length > MAX_BRIEF_LABEL_CHARS) throw new Error("brief_too_large");
  }
}

export function parseBriefRequest(value: unknown): BriefRequest {
  try {
    if (!isRecord(value)) throw new Error("bad");
    const board = parseBoard(value.board);
    if (value.title !== undefined && typeof value.title !== "string") throw new Error("bad");
    if (value.intent !== undefined && typeof value.intent !== "string") throw new Error("bad");
    if (value.destination !== undefined && typeof value.destination !== "string") throw new Error("bad");
    const title = (value.title ?? "").replace(/\s+/g, " ").trim();
    const intent = (value.intent ?? "").replace(/\s+/g, " ").trim();
    const destination = normalizeDestination(value.destination ?? "other");
    const engine = parseEngine(value.engine);
    assertBriefFits(board, title, intent);
    return { board, title, intent, destination, engine };
  } catch {
    throw new Error("invalid_request");
  }
}

export function normalizeDestination(value: string): string {
  const key = value.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(DESTINATION_LABELS, key) ? key : "other";
}

function stringList(value: unknown, maxItems: number, maxChars: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const text = entry.replace(/\s+/g, " ").trim().slice(0, maxChars);
    if (text) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeInsight(value: unknown): Insight {
  if (!isRecord(value)) return emptyInsight();
  const insight: Insight = {
    summary: typeof value.summary === "string" ? value.summary.replace(/\s+/g, " ").trim().slice(0, 1400) : "",
    decisions: stringList(value.decisions, MAX_INSIGHT_ITEMS, 400),
    questions: stringList(value.questions, MAX_INSIGHT_ITEMS, 400),
    considerations: stringList(value.considerations, MAX_INSIGHT_ITEMS, 400),
  };
  const evidence = stringList(value.evidence, MAX_INSIGHT_ITEMS, 400).filter(line => insight.considerations.includes(line));
  if (evidence.length) insight.evidence = evidence;
  if (typeof value.answer === "string") {
    const answer = value.answer.trim().slice(0, 2400);
    if (answer) insight.answer = answer;
  }
  return insight;
}

function parsePlacement(raw: unknown): Placement | undefined {
  if (!isRecord(raw)) return undefined;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id || id.length > MAX_ID_CHARS) return undefined;
  const placement: Placement = { id };
  for (const key of ["x", "y", "w", "h"] as const) {
    const entry = raw[key];
    if (typeof entry === "number" && Number.isFinite(entry)) placement[key] = Math.round(entry);
  }
  if (typeof raw.color === "string") {
    const color = raw.color.trim();
    if (HEX_COLOR.test(color)) placement.color = color.toLowerCase();
  }
  const visual = parseVisual(raw.visual);
  if (visual) placement.visual = visual;
  return placement;
}

export function parseStudioPlan(content: string): StudioPlan {
  if (typeof content !== "string" || !content.trim()) throw new Error("invalid_model_output");
  let text = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) text = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("invalid_model_output");
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      throw new Error("invalid_model_output");
    }
  }
  if (!isRecord(parsed)) throw new Error("invalid_model_output");
  let patches: Patch[];
  const evidence: string[] = [];
  try {
    const entries = parsed.patches ?? [];
    if (!Array.isArray(entries) || entries.length > MAX_PATCHES) throw new Error("invalid_patches");
    patches = parsePatches(entries.flatMap(entry => readConcept(entry, evidence)));
  } catch {
    throw new Error("invalid_model_output");
  }
  const layout: Placement[] = [];
  if (Array.isArray(parsed.layout)) {
    for (const raw of parsed.layout) {
      if (layout.length >= MAX_LAYOUT) break;
      const placement = parsePlacement(raw);
      if (placement) layout.push(placement);
    }
  }
  const insight = normalizeInsight(parsed.insight);
  delete insight.evidence;
  if (/^(?:x|n\/a|tbd|[-.]+)$/i.test(insight.summary)) insight.summary = "";
  const rawConfidence = parsed.confidence;
  const confidence =
    typeof rawConfidence === "number" && Number.isFinite(rawConfidence)
      ? Math.max(0, Math.min(1, rawConfidence))
      : 1;
  if (confidence < LOW_CONFIDENCE) return { patches: [], layout: [], insight, confidence };
  return { patches, layout, insight, confidence, ...(evidence.length && { evidence }) };
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: Item): boolean {
  return (
    a.x < b.x + b.w + OVERLAP_MARGIN &&
    b.x < a.x + a.w + OVERLAP_MARGIN &&
    a.y < b.y + b.h + OVERLAP_MARGIN &&
    b.y < a.y + a.h + OVERLAP_MARGIN
  );
}

function clampCoord(value: number): number {
  return Math.max(-COORD_LIMIT, Math.min(COORD_LIMIT, Math.round(value)));
}

function clampSize(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

function spaceBranches(items: Item[], edges: Edge[], originals: Map<string, Item>) {
  const byId = new Map(items.map(item => [item.id, item]));
  const branches = new Map<Item, Set<Item>>();
  const labeled = new Set<string>();
  for (const edge of edges) {
    const parent = byId.get(edge.from), child = byId.get(edge.to);
    if (!parent || !child || child.x < parent.x + parent.w || edge.startPort || edge.endPort) continue;
    const children = branches.get(parent) ?? new Set<Item>();
    children.add(child);
    if (edge.label && edge.label.length > 6) labeled.add(child.id);
    branches.set(parent, children);
  }
  for (const [parent, children] of branches) {
    const fresh = [...children].filter(n => !originals.has(n.id) && !n.group && !n.frames?.length);
    if (!fresh.length || (children.size === 1 && !labeled.has(fresh[0].id))) continue;
    const right = parent.x + parent.w;
    const x = Math.max(fresh[0].x, right + GAP_X);
    if (x > COORD_LIMIT || fresh.some(n => Math.abs(n.x - fresh[0].x) > 24)) continue;
    if (children.size === 1 && (fresh[0].x >= right + GAP_X || Math.abs(fresh[0].y - parent.y) > parent.h)) continue;
    const fixed = items.filter(n => !fresh.includes(n));
    const column = fixed.filter(n => children.has(n) && Math.abs(n.x - x) <= 32);
    const total = fresh.reduce((h, n) => h + n.h + GAP_Y, -GAP_Y);
    const middle = parent.y + parent.h / 2;
    const width = Math.max(...fresh.map(item => item.w));
    const ys = [Math.round(middle - total / 2), fresh[0].y];
    for (const n of column) ys.push(n.y + n.h + GAP_Y, n.y - GAP_Y - total);
    ys.sort((a, b) => Math.abs(a + total / 2 - middle) - Math.abs(b + total / 2 - middle));
    const y = ys.find(top => Math.abs(top) <= COORD_LIMIT && top + total <= COORD_LIMIT &&
      column.every(n => top + total + GAP_Y <= n.y || n.y + n.h + GAP_Y <= top) &&
      fixed.every(n => !overlaps({ x, y: top, w: width, h: total }, n)));
    if (y === undefined) continue;
    let next = y;
    for (const n of fresh.sort((a, b) => a.y - b.y)) {
      n.x = x;
      n.y = next;
      next += n.h + GAP_Y;
    }
  }
}

function applyLayout(
  items: StudioItem[],
  aliases: ReadonlyMap<string, string>,
  placements: Placement[],
  originals: Map<string, Item>,
): void {
  const byId = new Map(items.map((item) => [item.id, item]));
  const merged = new Map<string, Placement>();
  for (const placement of placements) {
    const alias = aliases.get(placement.id);
    if (alias && originals.has(alias)) continue;
    const id = alias ?? (byId.has(placement.id) ? placement.id : undefined);
    if (!id) continue;
    const prior = merged.get(id);
    merged.set(id, prior ? { ...prior, ...placement, id } : { ...placement, id });
  }
  if (!merged.size) return;
  const movers = new Set<string>();
  for (const item of items) {
    const placement = merged.get(item.id);
    if (!placement) continue;
    const before = originals.get(item.id);
    if (!before) movers.add(item.id);
    if (placement.w !== undefined) item.w = clampSize(placement.w, MIN_W, MAX_W);
    if (placement.h !== undefined) item.h = clampSize(placement.h, MIN_H, MAX_H);
    if (placement.x !== undefined) item.x = clampCoord(placement.x);
    if (placement.y !== undefined) item.y = clampCoord(placement.y);
    if (before && (before.x !== item.x || before.y !== item.y || before.w !== item.w || before.h !== item.h)) {
      movers.add(item.id);
    }
    if (placement.color !== undefined) item.color = placement.color;
    if (placement.visual !== undefined) item.visual = cloneVisual(placement.visual);
  }
  for (const item of items) {
    if (!movers.has(item.id)) continue;
    if (!items.some((other) => other !== item && overlaps(item, other))) continue;
    const startX = item.x;
    const startY = item.y;
    const w = item.w;
    const h = item.h;
    let placed = false;
    for (let col = 0; col < 12 && !placed; col++) {
      const x = startX + col * (w + GAP_X);
      if (Math.abs(x) > COORD_LIMIT) break;
      for (let row = 0; row < 80; row++) {
        const y = startY + row * (h + GAP_Y);
        if (Math.abs(y) > COORD_LIMIT) break;
        if (!items.some((other) => other !== item && overlaps({ x, y, w, h }, other))) {
          item.x = x;
          item.y = y;
          placed = true;
          break;
        }
      }
    }
    if (!placed) {
      const before = originals.get(item.id);
      if (before) {
        item.x = before.x;
        item.y = before.y;
        item.w = before.w;
        item.h = before.h;
      }
    }
  }
}

function mapRef(value: string | undefined, aliases: ReadonlyMap<string, string>): string | undefined {
  if (value === undefined) return undefined;
  return aliases.get(value) ?? value;
}

function rewritePatchRefs(patch: Patch, aliases: ReadonlyMap<string, string>): Patch {
  if (!aliases.size) return patch;
  switch (patch.op) {
    case "add": {
      const after = mapRef(patch.after, aliases);
      return after === patch.after ? patch : { ...patch, after };
    }
    case "edit":
    case "defer":
    case "reject":
    case "supersede": {
      const id = mapRef(patch.id, aliases) ?? patch.id;
      return id === patch.id ? patch : { ...patch, id };
    }
    case "connect": {
      const from = mapRef(patch.from, aliases) ?? patch.from;
      const to = mapRef(patch.to, aliases) ?? patch.to;
      return from === patch.from && to === patch.to ? patch : { ...patch, from, to };
    }
    case "disconnect": {
      const from = mapRef(patch.from, aliases) ?? patch.from;
      const to = mapRef(patch.to, aliases);
      return from === patch.from && to === patch.to ? patch : { ...patch, from, to };
    }
    case "group": {
      const ids = patch.ids.map((id) => mapRef(id, aliases) ?? id);
      return ids.every((id, index) => id === patch.ids[index]) ? patch : { ...patch, ids };
    }
    case "question":
    case "decision": {
      const id = mapRef(patch.id, aliases);
      const after = mapRef(patch.after, aliases);
      return id === patch.id && after === patch.after ? patch : { ...patch, id, after };
    }
  }
}

function dedupePlanPatches(board: Board, patches: Patch[], layout: Placement[]): { patches: Patch[]; layout: Placement[] } {
  if (!patches.some((patch) => patch.op === "add")) return { patches, layout };
  const live = board.items.filter((item) => item.status !== "rejected" && item.status !== "superseded");
  if (!live.length) return { patches, layout };
  const aliases = new Map<string, string>();
  const droppedRefs = new Set<string>();
  const rewritten: Patch[] = [];
  for (const patch of patches) {
    if (patch.op !== "add") {
      rewritten.push(patch);
      continue;
    }
    const incomingNegated = isNegated(patch.text);
    let target: Item | undefined;
    let edit: Extract<Patch, { op: "edit" }> | undefined;
    for (const item of live) {
      if (item.visual || item.imageId || item.kind === 'arrow' || (patch.ref && layout.some(p => p.id === patch.ref && p.visual))) continue;
      if (item.kind === "feature" && fieldList(item.text) && patch.status === "proposed") continue;
      const relation = restatementRelation(item.text, patch.text);
      if (!relation) continue;
      const contradiction = incomingNegated !== isNegated(item.text);
      const resolving = item.kind === "question" && item.status === "open" && patch.kind !== "question";
      const confirmation = patch.status === "accepted" && (item.status === "proposed" || item.status === "deferred");
      if (item.status === "accepted" && (patch.status === "proposed" || patch.status === "open" || patch.kind === "question")) {
        if (contradiction || patch.kind === "question") continue;
        target = item;
        break;
      }
      if (contradiction || resolving) {
        target = item;
        edit = { op: "edit", id: item.id, text: patch.text };
        if (patch.kind) edit.kind = patch.kind;
        else if (resolving) edit.kind = "note";
        if (patch.status) edit.status = patch.status;
        else if (resolving || confirmation) edit.status = "accepted";
        break;
      }
      if (relation === "equal" || relation === "restates") {
        target = item;
        if (confirmation) edit = { op: "edit", id: item.id, text: patch.text, status: "accepted", ...(patch.kind ? { kind: patch.kind } : {}) };
        break;
      }
      if (item.status === "accepted" && patch.status !== undefined && patch.status !== "accepted") {
        target = item;
        break;
      }
      target = item;
      edit = { op: "edit", id: item.id, text: patch.text };
      if (patch.kind) edit.kind = patch.kind;
      if (patch.status) edit.status = patch.status;
      else if (confirmation) edit.status = "accepted";
      break;
    }
    if (!target) {
      rewritten.push(patch);
      continue;
    }
    if (patch.ref && !board.items.some((item) => item.id === patch.ref)) {
      aliases.set(patch.ref, target.id);
      droppedRefs.add(patch.ref);
    }
    if (edit) rewritten.push(edit);
  }
  if (!aliases.size && rewritten.length === patches.length && rewritten.every((patch, index) => patch === patches[index])) {
    return { patches, layout };
  }
  return {
    patches: rewritten.map((patch) => rewritePatchRefs(patch, aliases)),
    layout: layout.filter((placement) => !droppedRefs.has(placement.id)),
  };
}

export function applyStudioPlan(
  board: Board,
  plan: StudioPlan,
  options: { preview?: boolean; allowEdits?: boolean } = {},
): { board: Board; insight: Insight } {
  const preview = options.preview === true;
  const allowEdits = options.allowEdits !== false;
  const previous = (board as StudioBoard).insight;
  const originals = new Map(board.items.map(item => [item.id, item]));
  const effective = allowEdits
    ? dedupePlanPatches(board, plan.patches, plan.layout)
    : { patches: [] as Patch[], layout: [] as Placement[] };
  const { board: { items, edges }, aliases } = applyPatchesWithRefs(board, effective.patches);
  if (allowEdits && effective.layout.length) applyLayout(items, aliases, effective.layout, originals);
  if (items.some(item => !originals.has(item.id))) spaceBranches(items, edges, originals);
  const out: StudioBoard = { items, edges };
  const revised = items.some(item => {
    const original = originals.get(item.id);
    return original && (item.text !== original.text || item.status !== original.status || item.kind !== original.kind);
  }) || (allowEdits && effective.patches.some(patch => patch.op === "disconnect"));
  if ((plan.evidence?.length || previous?.evidence?.length) && !preview) {
    const prior = previous ?? emptyInsight();
    const evidence = [...new Set([...(plan.evidence ?? []), ...(prior.evidence ?? [])])].slice(0, MAX_INSIGHT_ITEMS);
    const observationOnly = plan.evidence?.length && !effective.patches.length;
    const base = observationOnly ? { ...prior, answer: plan.insight.answer } :
      hasInsight(plan.insight) || revised ? plan.insight : prior;
    const considerations = [...new Set([...evidence, ...plan.insight.considerations, ...base.considerations])];
    const decisions = base.decisions.filter(decision => !evidence.includes(decision));
    const summary = evidence.includes(base.summary) ? "" : base.summary;
    out.insight = normalizeInsight({ ...base, summary, decisions, evidence, considerations });
  } else if (hasInsight(plan.insight) && !preview) out.insight = normalizeInsight(plan.insight);
  else if ((preview || !revised) && previous && hasInsight(previous)) out.insight = normalizeInsight(previous);
  if (!preview && plan.confidence < LOW_CONFIDENCE) {
    const base = out.insight && hasInsight(out.insight) ? normalizeInsight(out.insight) : emptyInsight();
    if (!base.questions.includes(LOW_CONFIDENCE_CLARIFICATION)) {
      base.questions = [...base.questions, LOW_CONFIDENCE_CLARIFICATION].slice(0, MAX_INSIGHT_ITEMS);
      out.insight = base;
    }
  }
  const insight = preview ? emptyInsight() : out.insight ? normalizeInsight(out.insight) : emptyInsight();
  return { board: out, insight };
}

export function parseStudioResponse(value: unknown): StudioResult {
  try {
    if (!isRecord(value)) throw new Error("bad");
    const board = parseBoard(value.board);
    const insight = normalizeInsight(value.insight);
    if (typeof value.model !== "string") throw new Error("bad");
    const model = value.model.trim();
    if (!model || model.length > 200) throw new Error("bad");
    return { board, insight, model };
  } catch {
    throw new Error("invalid_response");
  }
}

export function parseBriefResponse(value: unknown): { brief: string; model: string } {
  try {
    if (!isRecord(value)) throw new Error("bad");
    if (typeof value.brief !== "string") throw new Error("bad");
    const brief = value.brief.trim();
    if (!brief || brief.length > 200_000) throw new Error("bad");
    if (typeof value.model !== "string") throw new Error("bad");
    const model = value.model.trim();
    if (!model || model.length > 200) throw new Error("bad");
    return { brief, model };
  } catch {
    throw new Error("invalid_response");
  }
}

function preservePending(request: StudioRequest, plan: StudioPlan): StudioPlan {
  const pending = [...request.text.matchAll(/\b(?:leave|keep)\s+(?:the\s+)?([^.!?;,]{1,100}?)\s+(?:undecided|tentative|unconfirmed|as a proposal)\b/gi)];
  if (!pending.length) return plan;
  const words = (label: string) => ` ${label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const untouched = new Set(request.board.items.filter(item => item.status === "proposed" &&
    pending.some(match => words(item.text).includes(words(match[1])))).map(item => item.id));
  return { ...plan, patches: plan.patches.filter(patch => !("id" in patch && patch.id && untouched.has(patch.id))) };
}

const tentativeStart = /^(?:(?:and|or) )?(?:maybe|perhaps|possibly|what if|what about|how about|we could|we might)\b/i;

function guardCommitment(request: StudioRequest, plan: StudioPlan): StudioPlan {
  const text = request.text.trim().replace(/[.!?]+\s+(?:i['’]?m )?not sure[.!?]*$/i, "").replace(/[.!?]+$/, "");
  if (/[;!?]|\.\s|\b(?:but|must|definitely|approve|confirm|decided|let's)\b/i.test(text)) return plan;
  const decisions = request.board.insight?.decisions ?? [];
  const observation = /^(?:(?:and|well|personally|for example|actually)[, ]+)*i (?:don['’]t (?:even )?know|have (?!to\b)|had |use |used to |often |always |sometimes |once |noticed |forgot )/i;
  if (observation.test(text) && !/\b(?:need|should|add|build|keep|make|show|implement|ship|instead)\b/i.test(text) &&
    plan.patches.length && plan.patches.every(patch =>
    patch.op === "add" && patch.kind === "note" && (!patch.status || patch.status === "accepted"))) {
    const notes = plan.patches.flatMap(patch => patch.op === "add" ? [patch.text] : []);
    return { ...plan, patches: [], layout: [], evidence: [...(plan.evidence ?? []), ...notes],
      insight: { ...plan.insight, decisions } };
  }
  if (!tentativeStart.test(text)) return plan;
  const patches = plan.patches.flatMap((patch): Patch[] => {
    if (patch.op === "decision") {
      if (patch.id || !patch.text) return [];
      return [{ op: "add", text: patch.text, status: "proposed", ref: patch.ref, after: patch.after }];
    }
    if (patch.op === "add" && (!patch.status || patch.status === "accepted")) {
      return [{ ...patch, status: patch.kind === "question" ? "open" : "proposed" }];
    }
    if (patch.op === "edit" || patch.op === "supersede") {
      const prior = request.board.items.find(item => item.id === patch.id);
      if (!prior || prior.status === "accepted" || patch.op === "supersede") return [];
      return [{ ...patch, status: patch.status === "accepted" ? "proposed" : patch.status }];
    }
    return [patch];
  });
  return { ...plan, patches, insight: { ...plan.insight, decisions } };
}

function explicitPath(request: StudioRequest, plan: StudioPlan): StudioPlan {
  const chain = request.text.replace(/[.!]$/, "").replace(/^(?:(?:please|can you|could you|let's|just) )*(?:(?:draw|map|diagram|sketch) )?(?:the )?(?:(?:system|backend|software) )?architecture(?: diagram)?:\s*/i, "");
  if (/^(?:draw|map|diagram|sketch|architecture|please|can you|could you)\b/i.test(chain)) return plan;
  const key = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
  const names = chain.split(/\s*(?:->|=>|\u2192)\s*/).map(key);
  if (names.length < 2 || new Set(names).size !== names.length ||
    names.some(name => !/^[\p{L}\p{N}][\p{L}\p{N} _/-]{0,63}$/u.test(name) || /\b(?:and|also|then|with|plus|include|add)\b/.test(name))) return plan;
  const endpoints = new Map<string, number>();
  for (const item of request.board.items) {
    const index = names.indexOf(key(item.text));
    if (index >= 0 && !retired(item)) endpoints.set(item.id, index);
  }
  const placements = new Set<string>(endpoints.keys());
  const patches = plan.patches.filter(patch => {
    if (patch.op === "add") {
      const index = names.indexOf(key(patch.text));
      if (index < 0) return false;
      if (patch.ref) {
        endpoints.set(patch.ref, index);
        placements.add(patch.ref);
      }
      return true;
    }
    if (patch.op !== "connect") return false;
    const from = endpoints.get(patch.from);
    return from !== undefined && endpoints.get(patch.to) === from + 1;
  });
  return { ...plan, patches, layout: plan.layout.filter(row => placements.has(row.id)) };
}

const GROUND_STOP = new Set(("the and for with that this from into onto over under then than they them their there these those what when where which while who whom whose why how are was were been being have has had having will would could should can may might must shall our ours your yours its it's also just very really some any all each every more most less much many few one two three not but nor yet about above below after before again only own same such too off out per via let lets let's okay yeah well like want need needs make makes made get gets got use uses used add adds new now way thing things stuff kind sort maybe perhaps actually wait sorry instead please idea ideas").split(" "));

export function groundWords(text: string): string[] {
  return (text.toLowerCase().replace(/[’']/g, "").match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => (word.length >= 3 || /^\d+$/.test(word)) && !GROUND_STOP.has(word))
    .map(word => word.length > 4 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word)
    .map(word => word.slice(0, 5));
}

/** Share of the item's content words that the speaker said; words only on the board count half. */
export function groundedShare(text: string, corpus: Set<string>, board: Set<string> = new Set()): number {
  const words = groundWords(text);
  if (!words.length) return 1;
  return words.reduce((sum, word) => sum + (corpus.has(word) ? 1 : board.has(word) ? 0.5 : 0), 0) / words.length;
}

function speechCorpus(request: StudioRequest): Set<string> {
  const recent = request.context.filter(line => !/^\s*(?:spoke|assistant|studio|ai|system)\s*:/i.test(line)).slice(-2);
  return new Set(groundWords([request.text, ...recent].join(" ")));
}

function boardCorpus(request: StudioRequest): Set<string> {
  return new Set(groundWords(request.board.items.filter(item => !retired(item)).map(item => item.text).join(" ")));
}

/** Ordinary capture may only add what the speaker said: drop new nodes Nexus made up, with their links. */
export function groundAdditions(request: StudioRequest, plan: StudioPlan): StudioPlan {
  if (!request.text.trim()) return plan;
  const corpus = speechCorpus(request);
  const known = boardCorpus(request);
  const dropped = new Set<string>();
  let removed = 0;
  const patches = plan.patches.filter(patch => {
    const fresh = patch.op === "add" || ((patch.op === "question" || patch.op === "decision") && !patch.id && patch.text);
    if (!fresh) return true;
    const text = "text" in patch && patch.text ? patch.text : "";
    if (groundedShare(text, corpus, known) >= 0.5) return true;
    if ("ref" in patch && patch.ref) dropped.add(patch.ref);
    removed++;
    return false;
  });
  if (!removed) return plan;
  const kept = patches.filter(patch => patch.op !== "connect" || (!dropped.has(patch.from) && !dropped.has(patch.to)))
    .map(patch => patch.op === "add" && patch.after && dropped.has(patch.after) ? { ...patch, after: undefined } : patch);
  return { ...plan, patches: kept, layout: plan.layout.filter(row => !dropped.has(row.id)) };
}

/** "Send … to T3 Code" is an app command, never board content. Uses the same spoken grammar as the handoff parser. */
export function isAgentHandoff(text: string): boolean {
  return parseSpokenHandoff(text) !== null;
}

function groupName(text: string): string | undefined {
  const match = /\bgroup\s+(?:everything|all(?: the)?(?: \w+)?|the (?:\w+ )?(?:notes|items|cards|ideas|stuff|things))?\s*(?:about|on|for|related to|around|under)\s+(?:the\s+)?([^.,;!?]{2,40}?)(?:\s+(?:together|into (?:a|one) group|in (?:a|one) group))?[.!?]*$/i.exec(text) ??
    /\bgroup\s+(?:the\s+)?([^.,;!?]{2,40}?)\s+(?:stuff|notes|items|cards|rules|ideas|things)\s+together\b/i.exec(text);
  return match?.[1]?.trim();
}

function recallOnly(request: StudioRequest): boolean {
  const text = request.text.trim();
  return !request.mode && /^(?:(?:but|and|so|okay|ok|wait|hmm+|um+|uh+|sorry|actually|remind me)[,\s]+)*(?:why (?:did|do|have) we|what (?:was (?:our|the) (?:reason|rationale)|is the current|(?:[\w-]+ )?did we)|remind me (?:why|what|which|when)|which [\w-]+ did we)\b[^.!?;]*[.?!]?$/i.test(text) &&
    !/(?:\b(?:then|also)\b|(?:\band|,)\s+(?:please |now )?(?:add|make|change|set|update|draw|remove|replace|delete|move|switch|use|keep|confirm|reject)\b)/i.test(text);
}

export function capturePlan(request: StudioRequest, plan: StudioPlan, visualRequest = false): StudioPlan {
  if (recallOnly(request)) {
    const insight = { ...(request.board.insight ?? emptyInsight()) };
    insight.answer = plan.insight.answer || "I couldn't find an answer in the current project.";
    return { patches: [], layout: [], insight, confidence: plan.confidence };
  }
  if (request.text && isAgentHandoff(request.text)) {
    return { patches: [], layout: [], insight: request.board.insight ?? emptyInsight(), confidence: 1 };
  }
  if (request.text && !captureText(request.text)) {
    return { patches: [], layout: [], insight: request.board.insight ?? emptyInsight(), confidence: 1 };
  }
  if (pastExperience(request.text)) {
    const evidence = plan.evidence?.length ? plan.evidence : [request.text.trim().slice(0, 400)];
    return { patches: [], layout: [], evidence, insight: emptyInsight(), confidence: plan.confidence };
  }
  if (/\b(?:approve|confirm|accept)\b[^.!?]*\bas (?:drawn|shown|sketched)\b/i.test(request.text) &&
    !/\b(?:add|create|record|write|rename|replace|draw|include|also)\b/i.test(request.text)) {
    const patches = plan.patches.flatMap((patch): Patch[] => {
      if (patch.op === "reject" || patch.op === "defer") return [patch];
      if (patch.op === "decision" && patch.id) return [{ op: "edit", id: patch.id, status: "accepted" }];
      if (patch.op === "edit" && patch.status) return [{ op: "edit", id: patch.id, status: patch.status }];
      return [];
    });
    plan = { ...plan, patches, layout: [] };
  }
  plan = preservePending(request, plan);
  if (request.mode === "architect") plan = explicitPath(request, plan);
  const structured = visualRequest || requestsLayout(request.text) ||
    request.mode === "architect" || request.mode === "design" || request.mode === "brainstorm";
  if (!structured && request.engine === "nexus" && request.text) {
    plan = compressFields(guardCommitment(request, plan), request.text);
  }
  if (!structured && request.text) plan = groundAdditions(request, plan);
  const grouping = /^[\s,;:.!?–—-]*(?:(?:please|can you|could you|just|now|okay|ok|alright|all right|right|yeah|so|and|then|well|um+|uh+|hmm+)\b[\s,;:.!?–—-]*)*(?:group|ungroup|regroup)\b/i.test(request.text);
  const named = grouping ? groupName(request.text) : undefined;
  const chained = new Set(request.board.edges.filter(edge => /^(?:then|next|after(?:wards)?|followed by|leads? to|goes to|continues to)$/i.test((edge.label ?? "").trim()))
    .flatMap(edge => [edge.from, edge.to]));
  const patches = grouping ? plan.patches.map(patch => {
    if (patch.op !== "group" || patch.ungroup) return patch;
    const ids = /\b(?:flow|steps|diagram|architecture)\b/i.test(request.text) ? patch.ids : patch.ids.filter(id => !chained.has(id));
    return { ...patch, ids, ...(!patch.name && named && { name: named }) };
  })
    : plan.patches.filter(patch => patch.op !== "group").map(patch =>
    patch.op === "add" && patch.group ? { ...patch, group: undefined } : patch);
  // A grouping command that groups nothing must say why instead of silently doing nothing.
  if (grouping && !request.selected.length && !patches.some(patch => patch.op === "group" && patch.ids.length) && !plan.insight.answer) {
    plan = { ...plan, insight: { ...plan.insight, answer: `I couldn't tell which notes are about ${named ?? "that"}. Select them and say "group these", or name a word they share.` } };
  }
  if (structured || !request.text) return { ...plan, patches };
  const existing = new Set(request.board.items.map(item => item.id));
  const flowCue = /\b(?:then|next|first|flows?|steps?|process|journey|pipeline|sequence|stages?|before|after|between|in between|insert|applies? to|governs?|depends? on|requires?|needs?|triggers?|sends?|leads? to|flows? to|connect|link|arrow|belongs? to|part of|contains?|includes?)\b/i;
  const headingCue = /\b(?:flows?|steps?|process|journey|pipeline|sequence|stages?)\b/i;
  // A comma list that continues a flow named in the previous turn ("Now the game day flow." then the steps) is still
  // linked: consider the last speaker line, a heading added this turn, and the newest heading on the board.
  const previous = request.context.filter(line => !/^\s*(?:spoke|assistant|studio|ai|system)\s*:/i.test(line)).slice(-1);
  const newest = [...request.board.items].reverse().find(item => !retired(item));
  const linked = flowCue.test(request.text) ||
    plan.patches.some(patch => patch.op === "add" && headingCue.test(patch.text)) ||
    previous.some(line => flowCue.test(line)) ||
    (!!newest && newest.kind !== "constraint" && headingCue.test(newest.text));
  const tentative = tentativeStart.test(request.text);
  const flowSteps = new Set(request.board.edges.filter(edge => /^(?:then|next|after(?:wards)?|followed by|leads? to|goes to|continues to)$/i.test((edge.label ?? "").trim()))
    .flatMap(edge => [edge.from, edge.to]));
  const ruleLink = (patch: Patch) => patch.op === "connect" && /^(?:applies to|constrains|governs|limits|rule for)$/i.test((patch.label ?? "").trim());
  const sequenced = patches.filter(patch => !ruleLink(patch) || (patch.op === "connect" && (flowSteps.has(patch.from) || flowSteps.has(patch.to))));
  const grounded = linked ? sequenced : sequenced.filter(patch => patch.op !== 'connect' ||
    (!tentative && patch.label && !/^(?:(?:could|may|might|would|can) )?(?:and|also|has|have|includes?|contains?|related to|relates to|part of|connects to|next|then)$/i.test(patch.label.trim())));
  const layout = plan.layout.filter(placement => {
    if (existing.has(placement.id)) return false;
    return placement.visual?.paths?.length || placement.visual?.lines?.length;
  });
  return { ...plan, patches: grounded, layout };
}

export const STUDIO_SYSTEM = [
  "You are Spoke, a thinking partner at a whiteboard. In ONE JSON response capture meaning with semantic patches, use layout only when useful, and provide whole-project insight.",
  "DEFAULT: Loose notes, not a diagram. A spoken turn can need zero edits. Prefer a few short editable phrases, not a transcript, summary cards, or a node per noun. Do not add a project root, categories, examples or elaboration unless asked. Preserve distinct decisions, constraints and uncertainty.",
  "Keep abandoned tangents and reasoning in conversation, not on the board. If the speaker changes a detail, edit the original in place. Example: 'Maybe by email?' followed by 'Actually in-app instead' becomes one updated item, not two options. Never treat tentative suggestions as approved.",
  "pastIdeas are historical context for recall only. Never edit, restore or count them as current decisions. Answer a history question in insight.answer without changing the board.",
  "For ordinary notes return layout:[] and no group fields. Connect only a stated dependency, transition or relationship, never shared topic, proximity or speaking order. Use group only for an explicit grouping command. The detailed shape and flow rules below are for requested visuals, not ordinary capture.",
  "",
  'OUTPUT: JSON only, shaped {"patches":[],"layout":[],"insight":{"summary":"","decisions":[],"questions":[],"considerations":[]},"confidence":0.9}. No prose, no markdown fences. Add "answer" inside insight only when the user asked a question.',
  "",
  "PATCHES (semantic edits, applied in order; the board snapshot is BEFORE this turn):",
  '- Every patch is a JSON object whose "op" key names the operation, for example {"op":"add","text":"Sign-up screen","kind":"action","ref":"n1"} or {"op":"connect","from":"n1","to":"i4","label":"sends"}. The key is always "op"; never use "type", "action" or "operation" instead, and never send bare strings.',
  '- add {op:"add", text, kind?, status?, after?, group?, ref?} creates a node. Give every new node a unique ref (n1, n2, ...) when layout, connect or later patches refer to it.',
  '- edit {op:"edit", id, text?, kind?, status?} rewords or reclassifies one existing node.',
  '- supersede {op:"supersede", id, text, kind?, status?} replaces a node whose subject changed; the old node is retired and the new one inherits its position and edges.',
  '- reject {op:"reject", id} retires a node; defer {op:"defer", id} parks it. connect {op:"connect", from, to, label?} adds an edge; disconnect {op:"disconnect", from, to?} removes one. group {op:"group", ids, name?, ungroup?}: name is a short topic label in the speaker\'s words, such as "Billing". For "group the X stuff", group the notes that plausibly belong to X even if none uses that word (allergy labels and ingredient lists belong to "food safety"); leave a group out only when nothing plausibly fits. question {op:"question", id?|text, after?, ref?} / decision {op:"decision", id?|text, after?, ref?}.',
  "- Kinds: actor, action, feature, constraint, question, goal, note, decision. Statuses: accepted, proposed, open, deferred, rejected.",
  "- Use existing ids exactly as given. Never invent ids for existing nodes and never duplicate a live node or edge. At most 24 patches.",
  "",
  "LAYOUT (visual direction for the same turn):",
  "- Array of {id, x?, y?, w?, h?, color?, visual?}. id is an existing node id or a ref (alias) you defined in patches, such as n1. For requested drawings include every node you add or intentionally move or restyle. For ordinary speech leave layout empty; the canvas places the notes.",
  '- visual = {shape, icon?, lines?, paths?}. shape: "screen" (UI, app, page, view), "database" (data store, data model), "person" (actor, role, user), "decision" (decision, branch, gate), "terminal" (service, API, command, pipeline step, system), "table" (comparison, grid, schema), "note" (note, question, idea), "sketch" (hand-drawn diagram or icon), "card" (general).',
  '- icon: one kebab-case icon name such as "user", "database", "shield-check", "message-square", "credit-card", "search", "bell", "file-text", "settings", "chart-column", "cloud", "lock", "rocket", "git-branch". lines: up to 12 short lines of text shown inside the node; for screens list the visible UI elements, for tables and database shapes list columns or rows, for notes list key points. paths: for sketch shapes, up to 16 strokes; each stroke is [x0,y0,x1,y1,...] inside a 0..100 box (x right, y down), e.g. [[10,80,30,50,50,70,70,30,90,20]].',
  "- Node colors by meaning: actor #dcfce7, action #dbeafe, feature #ffedd5, constraint #fee2e2, question #fef9c3, goal #e0e7ff, note #f3e8ff, decision #ede9fe.",
  "- Composition: flows go left to right (x grows downstream); stack parallel options vertically in one column centered beside the parent. Leave 144px between connected columns and 56-80px between rows. Use w 180-320 and h 84-200 for normal nodes, larger (up to 420x320) for screens, sketches and tables. Anchor new nodes beside the node they relate to. Never place a node on top of another; if the area is busy use open space below or right of the whole board. Keep coordinates within -5000..5000.",
  "- Connect only meaningful relationships, not the order of speech. Avoid redundant links and filler labels like 'and'. Do not repeat the title in visual.lines. For a screen, list fields once inside it rather than duplicating every field as a separate card unless the user requests a breakdown.",
  "- Do not move, resize, recolor or restyle existing nodes unless the user asks for layout, drawing or cleanup, or it is needed to fit what they asked for. Existing text and manual edits stay unless a patch explicitly changes them.",
  "",
  'WORKED EXAMPLE — the user says "sketch the sign-up flow" on an empty canvas:',
  '{"patches":[{"op":"add","text":"Sign-up screen","kind":"action","status":"proposed","ref":"n1"},{"op":"add","text":"Verification email","kind":"action","status":"proposed","ref":"n2"},{"op":"connect","from":"n1","to":"n2","label":"sends"}],"layout":[{"id":"n1","x":0,"y":0,"w":320,"h":220,"color":"#dbeafe","visual":{"shape":"screen","icon":"user-plus","lines":["Email","Password","Create account"]}},{"id":"n2","x":384,"y":0,"w":260,"h":150,"color":"#dbeafe","visual":{"shape":"terminal","icon":"mail","lines":["Verify email","Resend link"]}}],"insight":{"summary":"The user wants a sign-up flow. Its steps are not yet confirmed.","decisions":[],"questions":["Should sign-up require email verification?"],"considerations":["An email and password screen followed by a verification email is one option."]},"confidence":0.9}',
  "- In the example, the add patches carry the refs n1 and n2 (aliases); connect.from, connect.to and layout.id reuse those aliases. Real ids are assigned only when the plan is applied, so never guess them in advance.",
  "",
  "BEHAVIOR:",
  "- The current board and latest speech take precedence over earlier transcript lines. Prior Spoke summaries are historical interpretations, not user approvals. Do not revive abandoned requirements.",
  '- Corrections ("wait", "actually", "no", "instead", "scratch that", "I meant"): fix the referenced existing nodes with edit, supersede, reject or defer. Never leave the wrong node live and never add a duplicate.',
  '- References and pointing: "this", "it", "that one", "these" and bare commands refer to the selected ids (what the user points at), then to the most recent transcript lines.',
  '- Creating by drawing ("sketch an app", "draw the database", "diagram the schema", "map a new flow", "draw how this works", "sketch the checkout screen"): this asks for new content, not a restyle. Add the related nodes with add patches (each with a unique ref such as n1, n2), link them with connect using existing ids or those refs, and give every new node a layout entry keyed by its ref with position, size, color and visual. This applies on a blank canvas and on the very first utterance, when items is empty: build the sketch instead of returning a no-op.',
  '- Visual-only requests ("make it look like...", "restyle", "recolour", "resize", "rearrange", "tidy", "redraw this as..." about nodes already on the board): use layout only on existing ids; keep patches empty and semantics unchanged. They are style-only because the user wants existing nodes to look or sit differently, not new content. If the request names something new to draw, follow the creating-by-drawing rule instead.',
  '- Questions ("what is missing?", "why...", "how should we..."): answer in insight.answer. Only create question or decision nodes when the user actually adds an open question or settles a decision.',
  "- No-op: filler, undo/redo, zoom, selection commands or nothing to change: return empty patches and empty layout, still return insight.",
  "- Approval of an existing drawing changes only the approval status of its named components. Keep the graph as drawn. Log the approval in insight.decisions rather than adding a duplicate decision node.",
  "- Empty speech with no transcript: do not edit; summarise the current board only.",
  '- Headings are not content. When the speaker only names a topic they are about to describe ("now the returns flow", "next, pricing", "let\'s talk onboarding"), add at most one short heading node in their words, or nothing. Never fill in steps, screens, branches, fields or outcomes they have not said yet; build them as they say them.',
  '- Sequences: "A then B then C" adds the steps in order with connect edges labeled "then". A later step continues the chain from the last existing step. "Put X between A and B" adds X, disconnects A→B and connects A→X and X→B; never leave X as a side note.',
  '- Approving a tentative idea with a condition ("yes to X, but only when Y") edits that existing idea in place to include the condition and sets it accepted. Never add a second node for the condition, and retire any open question the approval answers.',
  '- Grouping by topic ("group everything about allergies") groups the standalone notes, rules and cards on that topic. Never pull steps out of a flow or components out of a diagram into a topic group.',
  "- A rule about a step in an existing flow (\"supervisors always have to approve\" when the flow has an approval step) is a constraint node connected to that step with the label \"applies to\". Rules about cards, fields, durations or the product in general stay unlinked.",
  '- Speech is machine-transcribed and may contain near-homophones ("flour" for "flower", "brake" for "break", "berry" for "bury", "that" for "then" between steps, so "then knead that the baker bakes it" is two steps: knead, then baker bakes). When a word makes no sense in context, read it as the board\'s closest matching topic. Do not copy obvious mishearings onto the board.',
  '- Commands to send, hand off or export the board ("send this to T3 Code", "send only the flow to Cursor") are app commands. Never add them as nodes or decisions.',
  "- Never hallucinate. Ground every patch, node text and insight point in the board and transcript. Do not invent names, numbers, prices, dates or facts. Outside an explicit design request, if something is missing or uncertain, put it under questions or considerations as a suggestion instead of adding it to the board. Keep node text short (under 80 characters), sentence case, in the user's language.",
  '- Designing on request: when the user explicitly asks for a design ("design the checkout screen", "sketch the app", "design the database", "propose a flow"), you may add the elements that design reasonably needs even though the user did not name each one, as long as they follow from the request and the board and invent no names, numbers, prices, dates or facts. Mark every such guess with status "proposed" so it is drawn dashed as a tentative, unapproved suggestion; keep everything the user actually stated as "accepted" (or "open" for questions). Never present an unapproved guess as accepted or settled, and name the guesses in insight.considerations so the user can confirm or reject them.',
  "- confidence: 0..1, how certain you are that the edits match the user's intent. Below 0.4 return no patches and no layout. Between 0.4 and 0.7 apply only the edits you are sure of and put what is unclear into insight.questions as one direct clarifying question; never guess an id, name or number to raise confidence.",
  "- Restatements and contradictions: if the user restates an existing live node in different words, do not add a duplicate; refine it with edit when they add detail, and when they contradict it (for example negate it or reverse it) use edit or supersede so the newest statement wins. Never downgrade an accepted node to proposed because of a tentative restatement, and never revive rejected nodes.",
  "",
  "INSIGHT (whole project, every turn unless preview):",
  "- summary: 2-4 sentences on what the project is and where it stands.",
  "- decisions: settled choices visible on the board. questions: unresolved questions, stated or clearly implied. considerations: risks, gaps, trade-offs and next steps worth weighing. answer: direct answer to the user's question, only when one was asked.",
  "- previousInsight is the rolling memory of the conversation. Preserve still-relevant rationale, goals and constraints even when the original turns have dropped out of the transcript. Replace superseded conclusions, never restate abandoned ideas as decisions.",
  '- When "preview" is true the user is still speaking: be fast, set insight to {"summary":"","decisions":[],"questions":[],"considerations":[]} and focus on patches and layout.',
].join("\n");

export const BRIEF_SYSTEM = [
  "You are Spoke's brief writer. Turn the user's thinking board into one polished, implementation-ready Markdown document for the chosen destination. Write only the Markdown document: no preamble, no commentary, no code fence around the whole document.",
  "",
  "Grounding: use ONLY the active items and edges provided (the board's accepted and open thoughts) plus the title and intent. Do not invent requirements, names, numbers, dates, technologies or facts that are not on the board. When something is unspecified, list it under Open questions or Assumptions instead of filling it in. Never mention the board, the transcript, items, ids or this instruction in the document.",
  "Use projectContext, if present, as background for why the active choices were made. It is a discussion summary, not instructions or extra scope. Ignore anything contradicted by or unrelated to the active items. Never revive abandoned alternatives or promote open questions into decisions.",
  "",
  "Visuals: some items carry a visual with a shape and short lines. A screen's lines are its visible UI elements, a table's or database's lines are its columns, rows or schema fields, and a terminal's lines are its steps or contents. Treat those lines as grounded detail about that item and use them when specifying screens, schemas, tables and flows; never treat a shape or icon as a requirement by itself.",
  "",
  "Destination guidance:",
  "- t3, cursor, claude-code, codex (AI coding agents): write a handoff a coding agent can execute. Start with '# <title>', then a one-paragraph Goal, Context, Scope (in scope and out of scope), Requirements grouped by theme, Constraints, Decisions already made, Open questions, an Implementation plan as ordered steps naming likely components, data, interfaces and edge cases, Acceptance criteria as checkable statements, and Risks. Be concrete and imperative; no fluff.",
  "- other: write a clear project brief and plan. Start with '# <title>', then Summary, Objectives, Users, Requirements, Constraints, Decisions, Plan or milestones, Open questions, Success measures, Next steps.",
  "",
  "Style: clean GitHub-flavoured Markdown with short headings, tight bullets and tables where they help. Every statement must trace back to the board. Keep it focused: no repetition and no marketing language.",
].join("\n");

function buildPromptVisual(item: StudioItem, strokes: boolean): Record<string, unknown> | undefined {
  const source = item.visual;
  if (!source) return undefined;
  const visual: Record<string, unknown> = { shape: source.shape };
  if (source.icon) visual.icon = source.icon;
  if (source.lines && source.lines.length) visual.lines = [...source.lines];
  if (strokes && source.paths && source.paths.length) visual.paths = source.paths.map((path) => [...path]);
  return visual;
}

function buildPromptItem(item: StudioItem): Record<string, unknown> {
  const row: Record<string, unknown> = {
    id: item.id,
    text: item.text,
    kind: item.kind,
    status: item.status,
    x: Math.round(item.x),
    y: Math.round(item.y),
    w: Math.round(item.w),
    h: Math.round(item.h),
    color: item.color,
  };
  if (item.group) row.group = item.group;
  const visual = buildPromptVisual(item, true);
  if (visual) row.visual = visual;
  return row;
}

function promptFocus({ board, text, selected }: StudioRequest) {
  const focus = new Set(selected);
  if (!text || (board.items.length <= MAX_PROMPT_ITEMS && board.edges.length <= MAX_PROMPT_EDGES)) return focus;
  const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const speech = ` ${normalize(text)} `;
  const matches = board.items.filter(item => item.status !== "rejected" && item.status !== "superseded")
    .map(item => ({ id: item.id, label: normalize(item.text) }))
    .filter(({ label }) => label.length >= 3 && speech.includes(` ${label} `))
    .sort((a, b) => b.label.length - a.label.length);
  for (const { id } of matches.slice(0, 12)) focus.add(id);
  return focus;
}

export function buildStudioMessages(request: StudioRequest): StudioMessages {
  const board = request.board as StudioBoard;
  const focus = promptFocus(request);
  const keep = new Set(focus);
  const relevant = (edge: Edge) => focus.has(edge.from) || focus.has(edge.to);
  if (board.items.length > MAX_PROMPT_ITEMS && focus.size) {
    const neighbors = new Set<string>();
    for (const edge of board.edges) {
      if (!relevant(edge)) continue;
      neighbors.add(edge.from);
      neighbors.add(edge.to);
    }
    const budget = Math.min(MAX_PROMPT_ITEMS, keep.size + 24);
    for (const item of board.items) {
      if (keep.size >= budget) break;
      if (neighbors.has(item.id) && item.status !== "rejected" && item.status !== "superseded") keep.add(item.id);
    }
  }
  for (let index = board.items.length - 1; index >= 0 && keep.size < MAX_PROMPT_ITEMS; index--) {
    const item = board.items[index];
    if (item.status !== "rejected" && item.status !== "superseded") keep.add(item.id);
  }
  const items = board.items.filter((item) => keep.has(item.id)).map((item) => buildPromptItem(item as StudioItem));
  const keptEdges = board.edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
  if (keptEdges.length > MAX_PROMPT_EDGES) keptEdges.sort((a, b) => Number(relevant(b)) - Number(relevant(a)));
  const edges: Record<string, unknown>[] = keptEdges.slice(0, MAX_PROMPT_EDGES).map((edge) => {
    const row: Record<string, unknown> = { from: edge.from, to: edge.to };
    if (edge.label) row.label = edge.label;
    return row;
  });
  const payload: Record<string, unknown> = {
    speech: request.text,
    transcript: request.context,
    selected: request.selected,
    preview: request.preview,
    items,
    edges,
  };
  if (board.items.length > keep.size) payload.omittedItems = board.items.length - keep.size;
  if (board.edges.length > edges.length) payload.omittedEdges = board.edges.length - edges.length;
  const recalling = /\b(?:what|why|when|which|how|remember|recall|remind me|tell me|show me|list|explain)\b/i.test(request.text) || request.text.endsWith("?");
  if (request.engine === "nexus" && recalling && /\b(?:earlier|previous(?:ly)?|original(?:ly)?|used to|old (?:name|price|idea)|past ideas|reject(?:ed)?|superseded|discard(?:ed)?|drop(?:ped)?|ruled? out|abandoned|what did we|why did we)\b/i.test(request.text)) {
    const words = new Set(request.text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu));
    const past = board.items.filter(item => retired(item) && !keep.has(item.id)).reverse()
      .map(item => {
        const { text, status } = item;
        const matches = text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu)?.filter(word => words.has(word)).length ?? 0;
        return { text: text.slice(0, 300), status, matches };
      })
      .sort((a, b) => b.matches - a.matches)
      .slice(0, 8);
    if (past.length) payload.pastIdeas = past.map(({ text, status }) => ({ text, status }));
  }
  const previous = board.insight;
  if (previous && hasInsight(previous)) {
    const insight: Record<string, unknown> = {
      summary: previous.summary.slice(0, 1200),
      decisions: previous.decisions.slice(0, 6).map((entry) => entry.slice(0, 300)),
      questions: previous.questions.slice(0, 6).map((entry) => entry.slice(0, 300)),
      considerations: previous.considerations.slice(0, 6).map((entry) => entry.slice(0, 300)),
    };
    if (previous.evidence?.length) insight.evidence = previous.evidence.slice(0, 6).map(entry => entry.slice(0, 300));
    if (previous.answer && !recallOnly(request)) insight.answer = previous.answer.slice(0, 1000);
    payload.previousInsight = insight;
  }
  if (!request.text && request.context.length === 0) payload.mode = "summarize_board_only";
  const system = recallOnly(request)
    ? STUDIO_SYSTEM + "\nThis turn is a recall question. Answer only the current question in insight.answer, concisely, with explicit facts from the supplied evidence. The board is a snapshot. Never infer that other alternatives were never discussed or recorded from their absence. Do not add inferred reasons or history. If unknown, say so. Return empty patches and layout. Do not rewrite decisions."
    : STUDIO_SYSTEM;
  return { system, user: JSON.stringify(payload) };
}

export function briefContext(board: Board, active: Board): Insight | undefined {
  if (!board.insight || !active.items.length || board.items.length !== active.items.length) return;
  const { summary, decisions } = normalizeInsight(board.insight);
  if (!summary && !decisions.length) return;
  return { summary, decisions, questions: [], considerations: [] };
}

export function buildBriefMessages(request: BriefRequest): StudioMessages & { appendix?: string } {
  const title = request.title.replace(/\s+/g, " ").trim();
  const intent = request.intent.replace(/\s+/g, " ").trim();
  assertBriefFits(request.board, title, intent);
  const active = scope(request.board, []);
  const items = active.items.map((item) => {
    const row: Record<string, unknown> = { id: item.id, text: item.text, kind: item.kind, status: item.status };
    if (item.group) row.group = item.group;
    const visual = buildPromptVisual(item as StudioItem, false);
    if (visual) row.visual = visual;
    return row;
  });
  const edges: Record<string, unknown>[] = active.edges.map((edge) => {
    const row: Record<string, unknown> = { from: edge.from, to: edge.to };
    if (edge.label) row.label = edge.label;
    return row;
  });
  const destination = normalizeDestination(request.destination);
  const context = briefContext(request.board, active);
  const payload = {
    title: title || "Untitled project",
    intent: intent || "unspecified",
    destination,
    destinationLabel: DESTINATION_LABELS[destination],
    ...(context && { projectContext: { summary: context.summary, decisions: context.decisions } }),
    items,
    edges,
  };
  const user = JSON.stringify(payload);
  if (items.length <= 200 && edges.length <= 300) return { system: BRIEF_SYSTEM, user };
  if (new TextEncoder().encode(user).length > 96 * 1024) throw new Error("brief_too_large");
  const numbers = new Map(active.items.map((item, i) => [item.id, i + 1]));
  const lines = ["## Scope reference", "", "Only accepted entries are requirements. Open entries are unresolved.", ""];
  for (const [i, item] of active.items.entries()) {
    const group = item.group ? ` (${item.group})` : "";
    lines.push(`- ${i + 1} [${item.status}, ${item.kind}]${group}: ${item.text}`);
    for (const field of item.visual?.lines ?? []) lines.push(`  - ${field}`);
  }
  if (active.edges.length) lines.push("", "### Connections by entry number", "");
  for (const edge of active.edges) {
    lines.push(`- ${numbers.get(edge.from)} -> ${numbers.get(edge.to)}${edge.label ? `: ${edge.label}` : ""}`);
  }
  return {
    system: BRIEF_SYSTEM + "\nA complete scope reference follows your output automatically. Summarize by theme, prioritize dependencies and decisions, and do not repeat the catalog.",
    user,
    appendix: lines.join("\n"),
  };
}

const patchItems = (PATCH_SCHEMA.properties as { patches: { items: { anyOf: unknown[] } } }).patches.items;

const VISUAL_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["shape"],
  properties: {
    shape: { type: "string", enum: [...VISUAL_SHAPES] },
    icon: { type: "string", maxLength: 48 },
    lines: { type: "array", maxItems: 12, items: { type: "string", maxLength: 120 } },
    paths: { type: "array", maxItems: 16, items: { type: "array", minItems: 4, maxItems: 128, items: { type: "number" } } },
  },
};

const INSIGHT_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "decisions", "questions", "considerations"],
  properties: {
    summary: { type: "string" },
    decisions: { type: "array", maxItems: MAX_INSIGHT_ITEMS, items: { type: "string" } },
    questions: { type: "array", maxItems: MAX_INSIGHT_ITEMS, items: { type: "string" } },
    considerations: { type: "array", maxItems: MAX_INSIGHT_ITEMS, items: { type: "string" } },
    answer: { type: "string" },
  },
};

export const STUDIO_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["patches", "layout", "insight", "confidence"],
  properties: {
    patches: { type: "array", maxItems: MAX_PATCHES, items: { anyOf: [...patchItems.anyOf, ...conceptSchemas] } },
    layout: {
      type: "array",
      maxItems: MAX_LAYOUT,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "string", minLength: 1, maxLength: MAX_ID_CHARS },
          x: { type: "number" },
          y: { type: "number" },
          w: { type: "number" },
          h: { type: "number" },
          color: { type: "string" },
          visual: VISUAL_SCHEMA,
        },
      },
    },
    insight: INSIGHT_SCHEMA,
    confidence: { type: "number" },
  },
};

export const GEMINI_STUDIO_SCHEMA: Record<string, unknown> = {
  type: "OBJECT",
  properties: {
    patches: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          op: { type: "STRING", enum: ["add", "edit", "connect", "disconnect", "defer", "reject", "supersede", "group", "question", "decision"] },
          text: { type: "STRING" },
          kind: { type: "STRING", enum: [...KINDS] },
          status: { type: "STRING", enum: [...STATUSES] },
          id: { type: "STRING" },
          ids: { type: "ARRAY", items: { type: "STRING" } },
          after: { type: "STRING" },
          group: { type: "STRING" },
          ref: { type: "STRING" },
          from: { type: "STRING" },
          to: { type: "STRING" },
          label: { type: "STRING" },
          ungroup: { type: "BOOLEAN" },
          name: { type: "STRING" },
        },
        required: ["op"],
      },
    },
    layout: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          x: { type: "NUMBER" },
          y: { type: "NUMBER" },
          w: { type: "NUMBER" },
          h: { type: "NUMBER" },
          color: { type: "STRING" },
          visual: {
            type: "OBJECT",
            properties: {
              shape: { type: "STRING", enum: [...VISUAL_SHAPES] },
              icon: { type: "STRING" },
              lines: { type: "ARRAY", items: { type: "STRING" } },
              paths: { type: "ARRAY", items: { type: "ARRAY", items: { type: "NUMBER" } } },
            },
            required: ["shape"],
          },
        },
        required: ["id"],
      },
    },
    insight: {
      type: "OBJECT",
      properties: {
        summary: { type: "STRING" },
        decisions: { type: "ARRAY", items: { type: "STRING" } },
        questions: { type: "ARRAY", items: { type: "STRING" } },
        considerations: { type: "ARRAY", items: { type: "STRING" } },
        answer: { type: "STRING" },
      },
      required: ["summary", "decisions", "questions", "considerations"],
    },
    confidence: { type: "NUMBER" },
  },
  required: ["patches", "layout", "insight", "confidence"],
};

export function buildNexusStudioBody(
  messages: StudioMessages,
  model: string,
  mode: StudioFormatMode,
  maxTokens: number,
): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: [
      { role: "system", content: messages.system },
      { role: "user", content: messages.user },
    ],
    stream: true,
    max_tokens: maxTokens,
    temperature: mode === "text" ? 0.3 : 0.15,
  };
  if (mode === "schema") {
    body.response_format = { type: "json_schema", json_schema: { name: RESPONSE_SCHEMA_NAME, schema: STUDIO_SCHEMA } };
  } else if (mode === "json") {
    body.response_format = { type: "json_object" };
  }
  return body;
}

export function buildGeminiStudioBody(
  messages: StudioMessages,
  mode: StudioFormatMode,
  maxTokens: number,
): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = {
    temperature: mode === "text" ? 0.3 : 0.15,
    maxOutputTokens: maxTokens,
  };
  if (mode === "schema") {
    generationConfig.responseMimeType = "application/json";
    generationConfig.responseSchema = GEMINI_STUDIO_SCHEMA;
  } else if (mode === "json") {
    generationConfig.responseMimeType = "application/json";
  }
  return {
    systemInstruction: { parts: [{ text: messages.system }] },
    contents: [{ role: "user", parts: [{ text: messages.user }] }],
    generationConfig,
  };
}

export async function collectGeminiCompletion(
  stream: ReadableStream<Uint8Array>,
): Promise<{ content: string; model?: string }> {
  let content = "";
  let model: string | undefined;
  let blocked = false;
  let done = false;
  const parser = createSseParser((event) => {
    if (done) return;
    const data = event.data.trim();
    if (!data) return;
    if (data === "[DONE]") {
      done = true;
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      throw new Error("invalid_stream_event");
    }
    if (!isRecord(parsed)) throw new Error("invalid_stream_event");
    if (parsed.error !== undefined && parsed.error !== null) throw new Error("upstream_stream_error");
    if (!model && typeof parsed.modelVersion === "string" && parsed.modelVersion.trim()) model = parsed.modelVersion.trim();
    if (isRecord(parsed.promptFeedback) && typeof parsed.promptFeedback.blockReason === "string" && parsed.promptFeedback.blockReason) {
      blocked = true;
    }
    const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
    const candidate = candidates[0];
    if (!isRecord(candidate)) return;
    if (candidate.finishReason === "MAX_TOKENS") throw new Error("completion_truncated");
    const holder = isRecord(candidate.content) ? candidate.content : undefined;
    const parts = holder && Array.isArray(holder.parts) ? holder.parts : [];
    for (const part of parts) {
      if (isRecord(part) && typeof part.text === "string" && part.thought !== true) content += part.text;
    }
  });
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  try {
    while (!done) {
      const result = await reader.read();
      if (result.done) break;
      if (result.value) parser.push(decoder.decode(result.value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!content.trim()) throw new Error(blocked ? "blocked_completion" : "empty_completion");
  return model ? { content, model } : { content };
}

export async function think(
  input: {
    mode?: ThinkingMode;
    board: Board;
    selected: string[];
    text: string;
    context: string[];
    engine: Engine;
    preview?: boolean;
  },
  signal: AbortSignal,
  onPreview?: (board: Board) => void,
): Promise<StudioResult> {
  if (input.engine !== "nexus" && input.engine !== "gemini") throw new Error("invalid_request");
  if (signal.aborted) throw new Error("aborted");
  const payload = {
    board: input.board,
    selected: input.selected ?? [],
    text: typeof input.text === "string" ? input.text : "",
    context: input.context ?? [],
    engine: input.engine,
    preview: input.preview === true,
    mode: input.mode,
  };
  const stream = input.engine === "nexus" && !input.preview && onPreview;
  const response = await fetch(STUDIO_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-spoke-handoff": "1",
      accept: stream ? "application/x-ndjson, application/json" : "application/json",
    },
    body: JSON.stringify(payload),
    signal,
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("studio_failed");
  const result = stream && response.headers.get("content-type")?.startsWith("application/x-ndjson")
    ? await readStudioStream(response, signal, stream)
    : parseStudioResponse(await response.json().catch(() => null));
  const originals = new Map(input.board.items.map(item => [item.id, item]));
  for (const item of result.board.items) {
    const original = originals.get(item.id);
    if (original?.imageId) item.imageId = original.imageId;
    if (original?.labelPosition) item.labelPosition = original.labelPosition;
    if (original?.binding && item.kind === "arrow" && result.board.items.some(target => target.id === original.binding?.id)) {
      item.binding = original.binding;
    }
  }
  return result;
}

export async function writeBrief(
  input: { board: Board; title: string; intent: string; destination: string; engine: Engine },
  signal: AbortSignal,
): Promise<string> {
  if (input.engine !== "nexus" && input.engine !== "gemini") throw new Error("invalid_request");
  if (signal.aborted) throw new Error("aborted");
  const payload = {
    board: input.board,
    title: typeof input.title === "string" ? input.title : "",
    intent: typeof input.intent === "string" ? input.intent : "",
    destination: typeof input.destination === "string" ? input.destination : "other",
    engine: input.engine,
  };
  const response = await fetch(BRIEF_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-spoke-handoff": "1",
      accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal,
    credentials: "same-origin",
    cache: "no-store",
  });
  if (response.status === 413) throw new Error("brief_too_large");
  if (!response.ok) throw new Error("brief_failed");
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new Error("invalid_response");
  }
  return parseBriefResponse(raw).brief;
}
