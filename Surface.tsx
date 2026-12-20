import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as RMouseEvent, PointerEvent as RPointerEvent, RefObject } from "react";
import { placeHelperBar, watchHelperBar } from "./helperBar.ts";
import { arrowHead, bounds, drawingBounds, paint, paintGhost, portPoint, routeEdge, traceRoute } from "./scene.ts";
import { boardRoutes, routeHit, type Route } from "./routing.ts";
import { snapMove, type Guide, type Spacing } from "./snapping.ts";
import { edgePan, minimapCam, minimapHit, minimapLayout, minimapPoint, mixCam, type Cam as CamState, type Minimap } from "./camera.ts";
import type { EditorPrefs } from "./EditorSettings.tsx";
import { drawItem, inkPath, labelLayout } from "./art.ts";
import { INK, titleBox, titleHeight } from "./visual.ts";
import { expandSelection, toggleSelection } from "./model.ts";
import type { Board, Item, Port } from "./model.ts";

export { exportPNG } from "./scene.ts";

export type CanvasHandle = {
  fit(): void;
  resume(): void;
  fitItems(items: Item[]): void;
  zoomBy(factor: number): void;
  focus(id: string): void;
  edit(id: string): void;
  center(): { x: number; y: number };
  point(x: number, y: number): Pt;
};
export type Props = {
  helperRef: RefObject<HTMLDivElement | null>;
  board: Board;
  selected: string[];
  select: (ids: string[]) => void;
  change: (b: Board) => void;
  tool: string;
  setTool: (s: string) => void;
  onZoom: (scale: number) => void;
  settings: EditorPrefs;
  preview?: Board;
};

type Cam = { x: number; y: number; k: number };
type Pt = { x: number; y: number };
type Editor = { id: string; text: string; fresh?: Item };
type Patch = Partial<Pick<Item, 'x' | 'y' | 'w' | 'h' | 'labelPosition'>>;
const simpleLabel = (item: Item) => !!item.presentation || (!item.visual && ["note", "card", "ellipse", "decision", "text"].includes(item.kind))
  || (item.visual?.shape === "note" && !item.visual.lines?.length);
const grow = (c: CanvasRenderingContext2D, item: Item) => {
  if (!item.text) return item;
  const h = Math.max(item.h, simpleLabel(item) ? labelLayout(c, item).minHeight : titleHeight(c, item));
  return { ...item, h };
};
type Drag =
  | { t: "label"; id: string; start: Pt; layout: ReturnType<typeof labelLayout> }
  | { t: "erase"; ids: Set<string>; last: Pt; time: number }
  | { t: "draw"; kind: string; start: Pt; end: Pt }
  | { t: "ink"; points: Pt[] }
  | { t: "pan"; sx: number; sy: number; cam: Cam }
  | { t: "move"; wx: number; wy: number; pos: Record<string, Pt> }
  | { t: "resize"; id: string; h: string; it: Item }
  | { t: "marquee"; sx: number; sy: number; ex: number; ey: number; base: string[]; key: string }
  | { t: "arrow"; from: string; wx: number; wy: number; tx: number; ty: number; target: string | null; startPort?: Port; endPort?: Port; reconnect?: string; reverse?: boolean }
  | { t: "minimap" };

const ports: Port[] = ["top", "right", "bottom", "left"];
const connectable = (item: Item) => !["ink", "arrow", "text"].includes(item.kind);
function nearPort(item: Item, w: Pt, k: number, radius: number) {
  if (!connectable(item)) return;
  return ports.find(port => {
    const p = portPoint(item, port);
    return Math.hypot(p.x - w.x, p.y - w.y) * k <= radius;
  });
}

const MIN_K = 0.1;
const MAX_K = 5;
const clampK = (k: number) => Math.max(MIN_K, Math.min(MAX_K, k));
const uid = (p: string) => p + Math.random().toString(36).slice(2, 9);
const margins = (w: number) => (w > 760 ? { l: 48, t: 128, r: 48, b: 105 } : { l: 18, r: 18, t: 120, b: 132 });
const cursorFor = (t: string) => (t === "hand" ? "grab" : t === "select" ? "default" : t === "text" ? "text" : "crosshair");
const UI_FONT = '"DM Sans Variable", "DM Sans", system-ui, sans-serif';
const ACCENT = "#1273ee";
const GRID = 24;
const SPRING_MS = 300;

const SPRING_W0 = Math.sqrt(170);
const SPRING_ZETA = 16 / (2 * Math.sqrt(170));
const SPRING_WD = SPRING_W0 * Math.sqrt(1 - SPRING_ZETA * SPRING_ZETA);
const springAt = (t: number) =>
  1 - Math.exp(-SPRING_ZETA * SPRING_W0 * t) * (Math.cos(SPRING_WD * t) + ((SPRING_ZETA * SPRING_W0) / SPRING_WD) * Math.sin(SPRING_WD * t));
const FLY_END = springAt(0.3);
const edgeCurve = (b: Board) => Array.from(boardRoutes(b), ([id, route]) => ({ id, ...route }));

function shape(kind: string, start: Pt, end: Pt, preview = false): Item {
  const click = !preview && start.x === end.x && start.y === end.y;
  const w = click ? (kind === "text" ? 216 : 168) : Math.max(preview ? 1 : 12, Math.abs(end.x - start.x));
  const h = click ? (kind === "text" ? 52 : kind === "card" ? 96 : 168) : Math.max(preview ? 1 : 12, Math.abs(end.y - start.y));
  return {
    id: "", kind, status: "accepted", text: "", w, h,
    x: click ? start.x - w / 2 : Math.min(start.x, end.x),
    y: click ? start.y - h / 2 : Math.min(start.y, end.y),
    color: kind === "note" ? "#fff0a4" : "#ffffff",
  };
}

function strokeItem(points: Pt[], kind: "ink" | "arrow"): Item {
  const step = Math.max(1, Math.ceil(points.length / 960));
  const samples = points.filter((_, index) => index % step === 0 || index === points.length - 1);
  const xs = samples.map(p => p.x), ys = samples.map(p => p.y);
  const x = Math.min(...xs) - 4, y = Math.min(...ys) - 4;
  const w = Math.max(...xs) - x + 4, h = Math.max(...ys) - y + 4;
  const paths: number[][] = [];
  for (let i = 0; i < samples.length - 1; i += 63) {
    paths.push(samples.slice(i, i + 64).flatMap(p => [100 * (p.x - x) / w, 100 * (p.y - y) / h]));
  }
  return { id: "", text: kind === "ink" ? "Drawing" : "Arrow", x, y, w, h, kind,
    color: "#25262b", status: "accepted", visual: { shape: "sketch", paths } };
}

function endpoint(item: Item, point: Pt, port?: Port) {
  const dx = (point.x - item.x) / item.w - .5;
  const dy = (point.y - item.y) / item.h - .5;
  const side = port ?? (Math.abs(dx) > Math.abs(dy) ? dx > 0 ? "right" : "left" : dy > 0 ? "bottom" : "top");
  return { ...portPoint(item, side, 3), port: side };
}

export function followArrows(items: Item[]) {
  if (!items.some(item => item.binding)) return items;
  const byId = new Map(items.map(item => [item.id, item]));
  return items.map(item => {
    const link = item.binding;
    const path = item.visual?.paths?.[0];
    if (!link || !path || path.length !== 4 || item.kind !== "arrow") return item;
    const target = byId.get(link.id);
    if (!target) return { ...item, binding: undefined };
    const index = link.end === "start" ? 2 : 0;
    const free = { x: item.x + path[index] * item.w / 100, y: item.y + path[index + 1] * item.h / 100 };
    const anchor = endpoint(target, free, link.port);
    const geometry = strokeItem(index ? [anchor, free] : [free, anchor], "arrow");
    return { ...item, x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h, visual: geometry.visual };
  });
}

function captureArea(canvas: HTMLCanvasElement, w: number, h: number) {
  const m = margins(w);
  let top = Math.min(m.t, h * .32), bottom = h - Math.min(m.b, h * .32);
  const chat = document.getElementById("board-chat");
  if (chat && !chat.hidden) {
    const rect = chat.getBoundingClientRect();
    const offset = canvas.getBoundingClientRect().top;
    const above = rect.top - offset - 14, below = rect.bottom - offset + 14;
    if (above - top >= bottom - below) bottom = Math.min(bottom, above);
    else top = Math.max(top, below);
  }
  return { ...m, top, bottom };
}

function firstView(canvas: HTMLCanvasElement, items: Item[], w: number, h: number, zoom: number): Cam | null {
  const m = captureArea(canvas, w, h);
  const { top, bottom } = m;
  if (bottom - top < 60 || w <= m.l + m.r) return null;
  const box = bounds(items);
  const k = clampK(Math.min(zoom, (w - m.l - m.r) / Math.max(1, box.w), (bottom - top) / Math.max(1, box.h)));
  return { x: box.x + box.w / 2 - w / (2 * k), y: box.y + box.h / 2 - (top + bottom) / (2 * k), k };
}

function wrapDraft(draft: Board, width: number): Board {
  const { items, edges } = draft;
  if (width > 600 || items.length < 3 || items.length > 6 || edges.length !== items.length - 1) return draft;
  if (!items.every(item => item.y === items[0].y && item.w === items[0].w && item.h === items[0].h)) return draft;
  if (!edges.every((edge, i) => edge.from === items[i].id && edge.to === items[i + 1].id)) return draft;
  const wrapped = items.map((item, i) => {
    const row = Math.floor(i / 2);
    const column = row % 2 ? 1 - i % 2 : i % 2;
    return { ...item, x: column * (item.w + 44), y: row * (item.h + 40) };
  });
  return { items: wrapped, edges: edges.map(({ id, from, to }) => ({ id, from, to })) };
}

function previewChanges(board: Board, preview: Board): Board {
  const currentItems = new Map(board.items.map(item => [item.id, item]));
  const currentEdges = new Map(board.edges.map(edge => [edge.id, edge]));
  const items = preview.items.filter(item => {
    const old = currentItems.get(item.id);
    return !old || old.x !== item.x || old.y !== item.y || old.w !== item.w || old.h !== item.h ||
      old.text !== item.text || old.status !== item.status || old.kind !== item.kind || old.group !== item.group ||
      old.presentation !== item.presentation || old.emphasis !== item.emphasis ||
      old.color !== item.color || JSON.stringify(old.visual) !== JSON.stringify(item.visual);
  });
  const changed = new Set(items.map(item => item.id));
  const edges = preview.edges.filter(edge => {
    const old = currentEdges.get(edge.id);
    return !old || changed.has(edge.from) || changed.has(edge.to) ||
      edge.from !== old.from || edge.to !== old.to || edge.label !== old.label;
  });
  return { items, edges };
}

const Surface = forwardRef<CanvasHandle, Props>(function Surface({ board, selected, select, change, tool, setTool, onZoom, preview, settings, helperRef }, ref) {
  const changes = useMemo(() => preview && previewChanges(board, preview), [board, preview]);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const camRef = useRef<Cam>({ x: 0, y: 0, k: 1 });
  const sizeRef = useRef({ w: 0, h: 0, d: 1 });
  const boardRef = useRef(board);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const snap = (v: number) => settings.snap ? Math.round(v / GRID) * GRID : v;
  const selRef = useRef(selected);
  const changeRef = useRef(change);
  const zoomRef = useRef(onZoom);
  const previewBoardRef = useRef(changes);
  const firstDraft = useRef<Cam | null>(null);
  const setToolRef = useRef(setTool);
  const dragRef = useRef<Drag | null>(null);
  const previewRef = useRef<Record<string, Patch> | null>(null);
  const animRef = useRef(new Map<string, { start: number; fresh: boolean }>());
  const rafRef = useRef(0);
  const ptrs = useRef(new Map<number, Pt>());
  const spaceHeld = useRef(false);
  const pinchRef = useRef<{ d: number; mx: number; my: number } | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const fading = useRef<{ board: Board; until: number }[]>([]);
  const trail = useRef<(Pt & { time: number })[]>([]);
  const hovered = useRef<string | undefined>(undefined);
  const zoomFrame = useRef(0);
  const zoomTarget = useRef(1);
  const previousItems = useRef(new Map<string, Item>());
  const seenRef = useRef<Set<string> | null>(null);
  const imeRef = useRef(0);
  const guidesRef = useRef<{ guides: Guide[]; spacings: Spacing[] }>({ guides: [], spacings: [] });
  const minimapRef = useRef<Minimap | null>(null);
  const panRef = useRef({ raf: 0, ptr: null as Pt | null, time: 0 });
  const camAnim = useRef(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const reduced = !settings.motion || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  boardRef.current = board;
  selRef.current = selected;
  changeRef.current = change;
  zoomRef.current = onZoom;
  previewBoardRef.current = changes;
  setToolRef.current = setTool;

  const draw = useCallback(() => {
    rafRef.current = 0;
    const cv = canvasRef.current;
    if (!cv) return;
    const { w, h, d: dpr } = sizeRef.current;
    if (w < 1 || h < 1) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const cam = camRef.current;
    const motion = animRef.current;
    const now = performance.now();
    for (const [id, entry] of motion) {
      if (now - entry.start >= SPRING_MS) motion.delete(id);
    }
    const pv = previewRef.current;
    const base = boardRef.current;
    const b =
      pv
        ? {
            ...base,
            items: followArrows(base.items.map((it) => {
              let o = it;
              const p = pv?.[it.id];
              if (p) o = { ...o, ...p };
              return o;
            })),
          }
        : base;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const grid = settingsRef.current.grid;
    let pitch = GRID * cam.k;
    while (pitch < 13) pitch *= 2;
    const ox = (-cam.x * cam.k) % pitch, oy = (-cam.y * cam.k) % pitch;
    if (grid === "dots") {
      ctx.fillStyle = "#e2e3e6";
      for (let x = ox; x < w; x += pitch) for (let y = oy; y < h; y += pitch) ctx.fillRect(x - .8, y - .8, 1.6, 1.6);
    } else if (grid === "lines") {
      ctx.fillStyle = "#eeeff1";
      for (let x = ox; x < w; x += pitch) ctx.fillRect(x, 0, 1, h);
      for (let y = oy; y < h; y += pitch) ctx.fillRect(0, y, w, 1);
    }
    const editing = editorRef.current;
    const pvBoard = editing ? undefined : previewBoardRef.current;
    const ghost = pvBoard && (pvBoard.items.length || pvBoard.edges.length)
      ? b.items.length ? pvBoard : wrapDraft(pvBoard, w)
      : null;
    let painted = b;
    let ghostContext: Board | null = null;
    if (ghost) {
      const overItems = new Set(ghost.items.map((i) => i.id));
      const overEdges = new Set(ghost.edges.map((e) => e.id));
      painted = { items: b.items.filter((i) => !overItems.has(i.id)), edges: b.edges.filter((e) => !overEdges.has(e.id)) };
      ghostContext = { items: [...painted.items, ...ghost.items], edges: [...painted.edges, ...ghost.edges] };
    }
    ctx.save();
    ctx.translate(-cam.x * cam.k, -cam.y * cam.k);
    ctx.scale(cam.k, cam.k);
    const dg = dragRef.current;
    if (helperRef.current) {
      placeHelperBar(helperRef.current, cv, base, selRef.current, cam,
        !!pv || dg?.t === "marquee" || dg?.t === "arrow" || dg?.t === "pan" || !!pinchRef.current);
    }
    if (dg?.t === "arrow" && dg.reconnect) {
      painted = { ...painted, edges: painted.edges.filter(edge => edge.id !== dg.reconnect) };
    }
    if (editing) {
      painted = { ...painted, items: painted.items.map(item => {
        if (item.id !== editing.id) return item;
        return grow(ctx, { ...item, text: editing.text });
      }) };
    }
    fading.current = fading.current.filter(fade => fade.until > now && !fade.board.items.some(old => b.items.some(item => item.id === old.id)));
    for (const fade of fading.current) {
      ctx.save();
      ctx.filter = "grayscale(1)";
      ctx.globalAlpha = Math.min(1, (fade.until - now) / 155);
      paintGhost(ctx, fade.board, { items: [...b.items, ...fade.board.items], edges: fade.board.edges });
      ctx.restore();
    }
    paint(ctx, painted, dg?.t === "erase" ? dg.ids : undefined, editing?.id, ghostContext ?? undefined, motion.size ? (item) => {
      const entry = motion.get(item.id);
      if (!entry) return false;
      // Transform the painted card without changing text wrapping or hit targets.
      const t = Math.max(0, (now - entry.start) / SPRING_MS);
      const remaining = (1 - t) ** 3;
      const scale = entry.fresh ? 1 - .055 * remaining : 1 + .023 * Math.sin(Math.PI * t);
      const cx = item.x + item.w / 2, cy = item.y + item.h / 2;
      ctx.save();
      ctx.globalAlpha *= 1 - (entry.fresh ? .65 : .24) * remaining;
      ctx.translate(cx, cy + (entry.fresh ? 9 * remaining / cam.k : 0));
      ctx.scale(scale, scale);
      ctx.translate(-cx, -cy);
      return true;
    } : undefined);
    firstDraft.current = null;
    if (ghost && ghostContext) {
      ctx.save();
      if (!b.items.length && ghost.items.length) {
        const view = firstView(cv, ghost.items, w, h, cam.k);
        if (view) {
          firstDraft.current = view;
          const scale = dpr * view.k;
          ctx.setTransform(scale, 0, 0, scale, -view.x * scale, -view.y * scale);
        }
      }
      paintGhost(ctx, ghost, ghostContext);
      ctx.restore();
    }
    if (dg?.t === "draw" && (dg.start.x !== dg.end.x || dg.start.y !== dg.end.y)) drawItem(ctx, shape(dg.kind, dg.start, dg.end, true));
    if (dg?.t === "ink" && dg.points.length > 1) drawItem(ctx, strokeItem(dg.points, "ink"));
    ctx.restore();
    const S = (x: number, y: number): Pt => ({ x: (x - cam.x) * cam.k, y: (y - cam.y) * cam.k });
    const traceScreen = (route: Route) => {
      ctx.save();
      ctx.scale(cam.k, cam.k);
      ctx.translate(-cam.x, -cam.y);
      traceRoute(ctx, route);
      ctx.restore();
    };
    const sel = editing ? [] : selRef.current;
    ctx.lineCap = "round";
    const selEdges = sel.filter((id) => b.edges.some((e) => e.id === id));
    if (selEdges.length && dg?.t !== "arrow") {
      ctx.strokeStyle = "rgba(43,76,224,.26)";
      ctx.lineWidth = 7;
      for (const c of edgeCurve(b)) {
        if (!selEdges.includes(c.id)) continue;
        const p = S(c.sx, c.sy);
        const z = S(c.ex, c.ey);
        traceScreen(c);
        ctx.stroke();
        if (sel.length === 1) {
          ctx.fillStyle = "#fff";
          ctx.strokeStyle = ACCENT;
          ctx.lineWidth = 1.6;
          for (const point of [p, z]) {
            ctx.beginPath();
            ctx.arc(point.x, point.y, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
      }
    }
    const single = sel.length === 1 ? b.items.find((i) => i.id === sel[0]) : undefined;
    ctx.strokeStyle = ACCENT;
    ctx.lineWidth = 1.5;
    for (const id of sel) {
      const it = b.items.find((i) => i.id === id);
      if (!it) continue;
      const p = S(it.x, it.y);
      ctx.strokeRect(p.x - 3, p.y - 3, it.w * cam.k + 6, it.h * cam.k + 6);
    }
    if (single) {
      for (const [x, y] of [[single.x, single.y], [single.x + single.w, single.y], [single.x + single.w, single.y + single.h], [single.x, single.y + single.h]]) {
        const p = S(x, y);
        ctx.fillStyle = "#fff";
        ctx.fillRect(p.x - 4, p.y - 4, 8, 8);
        ctx.strokeRect(p.x - 4, p.y - 4, 8, 8);
      }
    }
    const anchored = dg?.t === "arrow" ? dg.target : hovered.current;
    const anchor = b.items.find(i => i.id === anchored) ?? single;
    if (anchor && connectable(anchor) && !editing) {
      for (const port of ports) {
        const pt = portPoint(anchor, port);
        const p = S(pt.x, pt.y);
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = dg?.t === "arrow" && dg.endPort === port ? ACCENT : "#fff";
        ctx.fill();
        ctx.stroke();
      }
    }
    if (dg?.t === "arrow") {
      const ti = dg.target ? b.items.find((i) => i.id === dg.target) : undefined;
      if (ti) {
        const p = S(ti.x, ti.y);
        ctx.strokeStyle = ACCENT;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(p.x - 3, p.y - 3, ti.w * cam.k + 6, ti.h * cam.k + 6);
      }
      const p = S(dg.wx, dg.wy);
      const q = S(dg.tx, dg.ty);
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      const source = b.items.find(item => item.id === dg.from);
      if (source && ti) {
        const curve = routeEdge(source, ti, dg, b.items);
        const start = S(curve.sx, curve.sy), end = S(curve.ex, curve.ey);
        traceScreen(curve);
        ctx.stroke();
        const tail = curve.pts && curve.pts.length >= 2 ? S(curve.pts[curve.pts.length - 2].x, curve.pts[curve.pts.length - 2].y) : S(curve.tx, curve.ty);
        if (dg.reverse) arrowHead(ctx, start.x, start.y, tail.x, tail.y);
        else arrowHead(ctx, end.x, end.y, tail.x, tail.y);
      } else {
        const start = source && endpoint(source, { x: dg.tx, y: dg.ty }, dg.startPort);
        const end = ti && endpoint(ti, { x: dg.wx, y: dg.wy }, dg.endPort);
        if (start) Object.assign(p, S(start.x, start.y));
        if (end) Object.assign(q, S(end.x, end.y));
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.stroke();
        if (dg.reverse) arrowHead(ctx, p.x, p.y, q.x, q.y);
        else arrowHead(ctx, q.x, q.y, p.x, p.y);
      }
    } else if (dg?.t === "marquee") {
      const x = Math.min(dg.sx, dg.ex);
      const y = Math.min(dg.sy, dg.ey);
      const mw = Math.abs(dg.ex - dg.sx);
      const mh = Math.abs(dg.ey - dg.sy);
      ctx.fillStyle = "rgba(43,76,224,.07)";
      ctx.fillRect(x, y, mw, mh);
      ctx.strokeStyle = "rgba(43,76,224,.5)";
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(x + 0.5, y + 0.5, mw, mh);
      ctx.setLineDash([]);
    }
    if (trail.current.length) {
      const now = performance.now();
      const points = trail.current = trail.current.filter(point => now - point.time < 175);
      ctx.save();
      ctx.strokeStyle = "#697189";
      for (let i = 1; i < points.length; i++) {
        const life = 1 - (now - points[i].time) / 175;
        ctx.globalAlpha = life * .4;
        ctx.lineWidth = 13 * life;
        ctx.beginPath();
        ctx.moveTo(points[i-1].x, points[i-1].y);
        ctx.lineTo(points[i].x, points[i].y);
        ctx.stroke();
      }
      ctx.restore();
    }
    const snapMarks = guidesRef.current;
    if (snapMarks.guides.length || snapMarks.spacings.length) {
      ctx.save();
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      for (const g of snapMarks.guides) {
        ctx.beginPath();
        if (g.axis === "x") {
          const x = Math.round(S(g.at, 0).x) + .5;
          ctx.moveTo(x, S(0, g.from).y - 8);
          ctx.lineTo(x, S(0, g.to).y + 8);
        } else {
          const y = Math.round(S(0, g.at).y) + .5;
          ctx.moveTo(S(g.from, 0).x - 8, y);
          ctx.lineTo(S(g.to, 0).x + 8, y);
        }
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.lineWidth = 1.5;
      for (const s of snapMarks.spacings) {
        ctx.beginPath();
        if (s.axis === "x") {
          const y = Math.round(S(0, s.at).y) + .5;
          const x0 = S(s.from, 0).x, x1 = S(s.to, 0).x;
          ctx.moveTo(x0, y - 4);
          ctx.lineTo(x0, y + 4);
          ctx.moveTo(x1, y - 4);
          ctx.lineTo(x1, y + 4);
          ctx.moveTo(x0, y);
          ctx.lineTo(x1, y);
        } else {
          const x = Math.round(S(s.at, 0).x) + .5;
          const y0 = S(0, s.from).y, y1 = S(0, s.to).y;
          ctx.moveTo(x - 4, y0);
          ctx.lineTo(x + 4, y0);
          ctx.moveTo(x - 4, y1);
          ctx.lineTo(x + 4, y1);
          ctx.moveTo(x, y0);
          ctx.lineTo(x, y1);
        }
        ctx.stroke();
      }
      ctx.restore();
    }
    const mm = w >= 480 ? minimapLayout({ w, h }, cam, bounds(b.items)) : null;
    minimapRef.current = mm;
    if (mm) {
      const ox = mm.x + (mm.w - mm.world.w * mm.scale) / 2;
      const oy = mm.y + (mm.h - mm.world.h * mm.scale) / 2;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(mm.x + .5, mm.y + .5, mm.w - 1, mm.h - 1, 10);
      ctx.fillStyle = "rgba(255,255,255,.93)";
      ctx.fill();
      ctx.strokeStyle = "#d5d9e0";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.beginPath();
      ctx.roundRect(mm.x + 1, mm.y + 1, mm.w - 2, mm.h - 2, 9);
      ctx.clip();
      const selectedSet = new Set(editing ? [] : selRef.current);
      const mapItems = new Map<string, Item>();
      for (const it of b.items) mapItems.set(it.id, it);
      ctx.strokeStyle = "#d9dde4";
      ctx.lineWidth = 1;
      for (const e of b.edges) {
        const from = mapItems.get(e.from);
        const to = mapItems.get(e.to);
        if (!from || !to) continue;
        const p0 = minimapPoint(mm, from.x + from.w / 2, from.y + from.h / 2);
        const p1 = minimapPoint(mm, to.x + to.w / 2, to.y + to.h / 2);
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
        ctx.stroke();
      }
      for (const it of b.items) {
        const q = minimapPoint(mm, it.x, it.y);
        const sw = Math.max(1.5, it.w * mm.scale);
        const sh = Math.max(1.5, it.h * mm.scale);
        ctx.fillStyle = selectedSet.has(it.id) ? ACCENT : it.kind === "ink" || it.kind === "arrow" ? "#c3c9d3" : "#a9b8ce";
        ctx.fillRect(q.x, q.y, sw, sh);
      }
      const vx = ox + (cam.x - mm.world.x) * mm.scale;
      const vy = oy + (cam.y - mm.world.y) * mm.scale;
      const vw = (w / cam.k) * mm.scale;
      const vh = (h / cam.k) * mm.scale;
      ctx.fillStyle = "rgba(18,115,238,.08)";
      ctx.fillRect(vx, vy, vw, vh);
      ctx.strokeStyle = ACCENT;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(vx + .75, vy + .75, Math.max(0, vw - 1.5), Math.max(0, vh - 1.5));
      ctx.restore();
    }
    if (motion.size || trail.current.length || fading.current.length) rafRef.current = requestAnimationFrame(draw);
  }, []);

  const schedule = useCallback(() => {
    if (!rafRef.current) rafRef.current = requestAnimationFrame(draw);
  }, [draw]);
  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const toWorld = (sx: number, sy: number): Pt => {
    const c = camRef.current;
    return { x: c.x + sx / c.k, y: c.y + sy / c.k };
  };

  const flyTo = useCallback((target: CamState) => {
    cancelAnimationFrame(camAnim.current);
    camAnim.current = 0;
    if (reduced) {
      camRef.current = target;
      zoomRef.current(target.k);
      schedule();
      return;
    }
    const from = { ...camRef.current };
    const start = performance.now();
    const step = () => {
      const t = (performance.now() - start) / 300;
      if (t >= 1) {
        camAnim.current = 0;
        camRef.current = target;
        zoomRef.current(target.k);
        schedule();
        return;
      }
      const next = mixCam(from, target, springAt(t * 0.3) / FLY_END);
      camRef.current = next;
      zoomRef.current(next.k);
      schedule();
      camAnim.current = requestAnimationFrame(step);
    };
    camAnim.current = requestAnimationFrame(step);
  }, [schedule, reduced]);

  const fit = useCallback((items = boardRef.current.items) => {
    cancelAnimationFrame(camAnim.current);
    camAnim.current = 0;
    cancelAnimationFrame(zoomFrame.current);
    zoomFrame.current = 0;
    const { w, h } = sizeRef.current;
    if (w < 1 || h < 1) return;
    if (!items.length) {
      camRef.current = { x: -w / 2, y: -h / 2, k: 1 };
      zoomRef.current(1);
      schedule();
      return;
    }
    const m = margins(w);
    const bb = drawingBounds(boardRef.current, items);
    const aw = Math.max(40, w - m.l - m.r);
    const ah = Math.max(40, h - m.t - m.b);
    const cap = items.length === 1 ? 1.35 : 3;
    const k = Math.max(MIN_K, Math.min(cap, aw / Math.max(bb.w, 1), ah / Math.max(bb.h, 1)));
    camRef.current = { x: bb.x + bb.w / 2 - (m.l + aw / 2) / k, y: bb.y + bb.h / 2 - (m.t + ah / 2) / k, k };
    zoomRef.current(k);
    schedule();
  }, [schedule]);

  const resume = useCallback(() => {
    const { items } = boardRef.current;
    const { w, h } = sizeRef.current;
    const last = items.at(-1);
    if (!last?.presentation || items.length === 1 || !canvasRef.current) return fit();
    const area = captureArea(canvasRef.current, w, h);
    const limit = w < 480 && last.presentation === "loose" ? .7 : .75;
    let start = items.length - 1;
    let cluster = last;
    for (let i = items.length - 2; i >= 0; i--) {
      const item = items[i];
      const box = bounds([cluster, item]);
      if (box.w * limit > w - area.l - area.r || box.h * limit > area.bottom - area.top) break;
      cluster = { ...cluster, ...box };
      start = i;
    }
    if (!start) return fit();
    const box = drawingBounds(boardRef.current, items.slice(start));
    const padding = w < 480 ? 26 : 16;
    const focus = { ...cluster, ...box, x: box.x - padding, w: box.w + padding * 2 };
    const camera = firstView(canvasRef.current, [focus], w, h, 1);
    if (!camera) return fit();
    cancelAnimationFrame(camAnim.current);
    cancelAnimationFrame(zoomFrame.current);
    camAnim.current = zoomFrame.current = 0;
    camRef.current = camera;
    zoomRef.current(camera.k);
    schedule();
  }, [fit, schedule]);

  const zoomAt = useCallback((sx: number, sy: number, f: number) => {
    cancelAnimationFrame(camAnim.current);
    camAnim.current = 0;
    const target = clampK((zoomFrame.current ? zoomTarget.current : camRef.current.k) * f);
    zoomTarget.current = target;
    cancelAnimationFrame(zoomFrame.current);
    const animate = () => {
      const c = camRef.current;
      const done = reduced || Math.abs(target - c.k) < .001;
      const k = done ? target : c.k + (target - c.k) * .32;
      const shift = 1 / c.k - 1 / k;
      camRef.current = { x: c.x + sx * shift, y: c.y + sy * shift, k };
      zoomRef.current(k);
      schedule();
      zoomFrame.current = done ? 0 : requestAnimationFrame(animate);
    };
    animate();
  }, [schedule, reduced]);

  const zoomBy = useCallback((factor: number) => {
    const { w, h } = sizeRef.current;
    zoomAt(w / 2, h / 2, factor);
  }, [zoomAt]);

  const focus = useCallback((id: string) => {
    const board = boardRef.current;
    const it = board.items.find((i) => i.id === id);
    if (!it) {
      const edge = board.edges.find(e => e.id === id);
      if (edge) fit(board.items.filter(i => i.id === edge.from || i.id === edge.to));
      return;
    }
    const { w, h } = sizeRef.current;
    if (!it || w < 1 || h < 1) return;
    const m = margins(w);
    const aw = Math.max(40, w - m.l - m.r);
    const ah = Math.max(40, h - m.t - m.b);
    const k = Math.max(0.5, Math.min(1.5, aw / (it.w * 3), ah / (it.h * 3)));
    flyTo({ x: it.x + it.w / 2 - (m.l + aw / 2) / k, y: it.y + it.h / 2 - (m.t + ah / 2) / k, k });
  }, [fit, flyTo]);

  const reveal = useCallback((items: Item[]) => {
    const { w, h } = sizeRef.current;
    const canvas = canvasRef.current;
    if (w < 1 || h < 1 || !items.length || !canvas) return;
    const c = camRef.current;
    const a = captureArea(canvas, w, h);
    const l = c.x + a.l / c.k;
    const t = c.y + a.top / c.k;
    const r = c.x + (w - a.r) / c.k;
    const bt = c.y + a.bottom / c.k;
    const bb = bounds(items);
    if (bb.x >= l && bb.y >= t && bb.x + bb.w <= r && bb.y + bb.h <= bt) return;
    const pad = 16 / c.k;
    if (bb.w > r - l || bb.h > bt - t) {
      const view = firstView(canvas, items, w, h, c.k);
      if (view) flyTo(view);
      return;
    }
    const padX = Math.min(pad, (r - l - bb.w) / 2);
    const notes = items.every(item => item.presentation === 'loose' || item.presentation === 'outline');
    const padY = Math.min(notes ? (bt - t) / 3 : pad, (bt - t - bb.h) / 2);
    const dx = Math.min(0, bb.x - l - padX) + Math.max(0, bb.x + bb.w - r + padX);
    const dy = Math.min(0, bb.y - t - padY) + Math.max(0, bb.y + bb.h - bt + padY);
    flyTo({ x: c.x + dx, y: c.y + dy, k: c.k });
  }, [flyTo]);

  const center = useCallback((): Pt => {
    const { w, h } = sizeRef.current;
    const c = camRef.current;
    return { x: c.x + w / (2 * c.k), y: c.y + h / (2 * c.k) };
  }, []);

  const commit = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;
    editorRef.current = null;
    imeRef.current = 0;
    setEditor(null);
    const b = boardRef.current;
    const it = b.items.find((i) => i.id === ed.id);
    const context = canvasRef.current!.getContext("2d")!;
    if (ed.fresh && ed.text.trim()) {
      const nb = { ...b, items: [...b.items, grow(context, { ...ed.fresh, text: ed.text })] };
      seenRef.current?.add(ed.id);
      boardRef.current = nb;
      changeRef.current(nb);
      select([ed.id]);
    } else if (it && it.text !== ed.text) {
      const nb = { ...b, items: followArrows(b.items.map((i) => (i.id === ed.id ? grow(context, { ...i, text: ed.text }) : i))) };
      boardRef.current = nb;
      changeRef.current(nb);
    }
    schedule();
  }, [schedule, select]);

  const openEditor = useCallback((id: string) => {
    const it = boardRef.current.items.find((i) => i.id === id);
    if (!it || ["ink", "arrow", "image"].includes(it.kind)) return;
    const ed = { id, text: it.text };
    editorRef.current = ed;
    imeRef.current = 0;
    setEditor(ed);
    schedule();
  }, [schedule]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    const cv = canvasRef.current;
    if (!host || !cv) return;
    const apply = () => {
      const r = host.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width));
      const h = Math.max(1, Math.round(r.height));
      const previous = sizeRef.current;
      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      sizeRef.current = { w, h, d: dpr };
      if (!previous.w || !previous.h) {
        resume();
      } else {
        const cam = camRef.current;
        cam.x += (previous.w - w) / (2 * cam.k);
        cam.y += (previous.h - h) / (2 * cam.k);
        schedule();
      }
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(host);
    let alive = true;
    document.fonts?.ready.then(() => alive && schedule());
    return () => {
      alive = false;
      ro.disconnect();
    };
  }, [resume, schedule]);

  useLayoutEffect(() => {
    boardRef.current = board;
    const seen = seenRef.current;
    seenRef.current = new Set(board.items.map((i) => i.id));
    const fresh = seen ? board.items.filter((i) => !seen.has(i.id)) : [];
    const previous = previousItems.current;
    previousItems.current = new Map(board.items.map(item => [item.id, item]));
    if (reduced) animRef.current.clear();
    else if (seen) {
      const start = performance.now();
      let order = 0;
      for (const item of board.items) {
        const old = previous.get(item.id);
        if (!seen.has(item.id)) {
          animRef.current.set(item.id, { start: start + Math.min(order++, 5) * 22, fresh: true });
        } else if (old && (item.text !== old.text || item.status !== old.status ||
          item.color !== old.color || item.kind !== old.kind || item.emphasis !== old.emphasis)) {
          animRef.current.set(item.id, { start, fresh: false });
        }
      }
    }
    if (fresh.length) {
      if (!seen?.size && canvasRef.current && (firstDraft.current || fresh.some(item => item.presentation))) {
        const { w, h } = sizeRef.current;
        const view = firstView(canvasRef.current, fresh, w, h, camRef.current.k);
        firstDraft.current = null;
        if (view) {
          camRef.current = view;
          zoomRef.current(view.k);
          cancelAnimationFrame(rafRef.current);
          draw();
          return;
        }
      }
      reveal(fresh);
    }
    schedule();
  }, [board, reveal, schedule, reduced, draw]);
  useEffect(() => {
    selRef.current = selected;
    schedule();
    if (helperRef.current) return watchHelperBar(helperRef.current, schedule);
  }, [selected, schedule, helperRef]);
  useLayoutEffect(() => {
    schedule();
  }, [changes, settings.grid, schedule]);
  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current);
    cancelAnimationFrame(zoomFrame.current);
    cancelAnimationFrame(camAnim.current);
    cancelAnimationFrame(panRef.current.raf);
    rafRef.current = 0;
    camAnim.current = 0;
    panRef.current.raf = 0;
  }, []);
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      if (editorRef.current || dragRef.current) return;
      cancelAnimationFrame(camAnim.current);
      camAnim.current = 0;
      if (e.ctrlKey || e.metaKey || settingsRef.current.wheel === "zoom") {
        const delta = e.deltaY * (e.deltaMode ? 32 : 1);
        const speed = e.ctrlKey && Math.abs(delta) < 30 ? .007 : .00165;
        zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(Math.max(-.25, Math.min(.25, -delta * speed))));
        return;
      }
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
      const c = camRef.current;
      camRef.current = { x: c.x + (e.deltaX * unit) / c.k, y: c.y + (e.deltaY * unit) / c.k, k: c.k };
      schedule();
    };
    cv.addEventListener("wheel", onWheel, { passive: false });
    return () => cv.removeEventListener("wheel", onWheel);
  }, [zoomAt, schedule]);
  useEffect(() => {
    const space = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof HTMLElement && event.target.closest('textarea, input, select, button, [role="dialog"], [contenteditable]')) return;
      event.preventDefault();
      spaceHeld.current = true;
      if (canvasRef.current) canvasRef.current.style.cursor = "grab";
    };
    const release = (event: KeyboardEvent | Event) => {
      if (!spaceHeld.current || (event instanceof KeyboardEvent && event.code !== "Space")) return;
      spaceHeld.current = false;
      if (canvasRef.current) canvasRef.current.style.cursor = cursorFor(tool);
    };
    window.addEventListener("keydown", space);
    window.addEventListener("keyup", release);
    window.addEventListener("blur", release);
    return () => {
      spaceHeld.current = false;
      window.removeEventListener("keydown", space);
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", release);
    };
  }, [tool]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !dragRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      dragRef.current = null;
      previewRef.current = null;
      stopPan();
      clearGuides();
      const cv = canvasRef.current;
      if (cv && ptrs.current.size === 0) cv.style.cursor = cursorFor(tool);
      schedule();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [tool, schedule]);
  const editingId = editor?.id;
  useEffect(() => {
    hovered.current = undefined;
    schedule();
  }, [tool, schedule]);
  useLayoutEffect(() => {
    schedule();
    const input = taRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight + 2}px`;
  }, [editor, schedule]);
  useEffect(() => {
    if (!editingId) return;
    taRef.current?.focus();
    taRef.current?.select();
  }, [editingId]);

  useEffect(() => {
    window.addEventListener('spoke:image', schedule);
    return () => window.removeEventListener('spoke:image', schedule);
  }, [schedule]);
  useImperativeHandle(ref, () => ({ fit, resume, fitItems: fit, zoomBy, focus, edit: openEditor, center, point(clientX, clientY) {
    const p = local({ clientX, clientY });
    return toWorld(p.x, p.y);
  } }), [fit, resume, zoomBy, focus, openEditor, center]);

  const hitItem = (w: Pt): Item | undefined => {
    const items = boardRef.current.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]!;
      if (w.x < it.x || w.x > it.x + it.w || w.y < it.y || w.y > it.y + it.h) continue;
      const dx = Math.abs(2 * (w.x - it.x) / it.w - 1), dy = Math.abs(2 * (w.y - it.y) / it.h - 1);
      if (it.kind === "ellipse" && dx * dx + dy * dy > 1) continue;
      if (it.kind === "decision" && dx + dy > 1) continue;
      if (it.kind === "ink" || it.kind === "arrow") {
        const ctx = canvasRef.current?.getContext("2d");
        if (!ctx) continue;
        ctx.save();
        ctx.resetTransform();
        ctx.lineWidth = 14 / camRef.current.k;
        const hit = ctx.isPointInStroke(inkPath(it), w.x, w.y);
        ctx.restore();
        if (!hit) continue;
      }
      return it;
    }
    return undefined;
  };
  const connectionHit = (w: Pt, radius = 11) => {
    const items = boardRef.current.items;
    for (let i = items.length - 1; i >= 0; i--) {
      const port = nearPort(items[i], w, camRef.current.k, radius);
      if (port) return { item: items[i], port };
    }
    const hit = hitItem(w);
    return { item: hit && connectable(hit) ? hit : undefined, port: undefined };
  };
  const hitEdge = (w: Pt): string | undefined => {
    const tol = 12 / camRef.current.k;
    const curves = edgeCurve(boardRef.current);
    for (let i = curves.length - 1; i >= 0; i--) {
      const c = curves[i]!;
      if (routeHit(c, w.x, w.y, tol)) return c.id;
    }
    return undefined;
  };
  const hitHandle = (it: Item, sx: number, sy: number, touch = false): string | null => {
    const c = camRef.current;
    const radius = touch ? Math.min(22, Math.min(it.w, it.h) * c.k * .4) : 11;
    const pts: [string, number, number][] = [["nw", it.x, it.y], ["ne", it.x + it.w, it.y], ["se", it.x + it.w, it.y + it.h], ["sw", it.x, it.y + it.h]];
    for (const [h, x, y] of pts) if (Math.hypot((x - c.x) * c.k - sx, (y - c.y) * c.k - sy) <= radius) return h;
    return null;
  };

  const create = (it: Item) => {
    it.id = uid("i");
    const repeat = settings.stickyTools || it.kind === "ink";
    if (!repeat) setToolRef.current("select");
    if (it.kind === "text") {
      const ed = { id: it.id, text: "", fresh: it };
      editorRef.current = ed;
      setEditor(ed);
      return;
    }
    const nb = { ...boardRef.current, items: [...boardRef.current.items, it] };
    seenRef.current?.add(it.id);
    boardRef.current = nb;
    changeRef.current(nb);
    select(repeat ? [] : [it.id]);
    if (it.kind === "note" && !repeat) openEditor(it.id);
    schedule();
  };

  const clearGuides = () => {
    if (guidesRef.current.guides.length || guidesRef.current.spacings.length) {
      guidesRef.current = { guides: [], spacings: [] };
    }
  };

  const applyMove = (dg: Extract<Drag, { t: "move" }>, w: Pt) => {
    const first = Object.values(dg.pos)[0];
    if (!first) return;
    const ids = new Set(Object.keys(dg.pos));
    const all = boardRef.current.items;
    const moving = all.filter((it) => ids.has(it.id));
    const others = all.filter((it) => !ids.has(it.id) && it.kind !== "ink" && it.kind !== "arrow");
    const rawDx = w.x - dg.wx;
    const rawDy = w.y - dg.wy;
    const result = snapMove(moving, others, rawDx, rawDy, camRef.current.k);
    const alignX = result.guides.some((g) => g.axis === "x") || result.spacings.some((g) => g.axis === "x");
    const alignY = result.guides.some((g) => g.axis === "y") || result.spacings.some((g) => g.axis === "y");
    const dx = alignX || !settingsRef.current.snap ? result.dx : Math.round((first.x + rawDx) / GRID) * GRID - first.x;
    const dy = alignY || !settingsRef.current.snap ? result.dy : Math.round((first.y + rawDy) / GRID) * GRID - first.y;
    guidesRef.current = { guides: result.guides, spacings: result.spacings };
    if (dx === 0 && dy === 0) {
      previewRef.current = null;
      schedule();
      return;
    }
    const pv: Record<string, Patch> = {};
    for (const id of Object.keys(dg.pos)) {
      const o = dg.pos[id]!;
      pv[id] = { x: o.x + dx, y: o.y + dy };
    }
    previewRef.current = pv;
    schedule();
  };

  const applyResize = (dg: Extract<Drag, { t: "resize" }>, w: Pt) => {
    const o = dg.it;
    let x = o.x;
    let y = o.y;
    let r = o.x + o.w;
    let bt = o.y + o.h;
    if (dg.h.includes("w")) x = Math.min(snap(w.x), r - 12);
    if (dg.h.includes("e")) r = Math.max(snap(w.x), x + 12);
    if (dg.h.includes("n")) y = Math.min(snap(w.y), bt - 12);
    if (dg.h.includes("s")) bt = Math.max(snap(w.y), y + 12);
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) return;
    const sized = grow(ctx, { ...o, w: r - x, h: bt - y });
    const geo = { x, y: dg.h.includes("n") ? bt - sized.h : y, w: sized.w, h: sized.h };
    if (geo.x === o.x && geo.y === o.y && geo.w === o.w && geo.h === o.h) return;
    previewRef.current = { [dg.id]: geo };
    schedule();
  };

  const stopPan = () => {
    if (panRef.current.raf) cancelAnimationFrame(panRef.current.raf);
    panRef.current.raf = 0;
    panRef.current.ptr = null;
  };

  const panTick = () => {
    panRef.current.raf = 0;
    const dg = dragRef.current;
    const ptr = panRef.current.ptr;
    if (!dg || !ptr || (dg.t !== "move" && dg.t !== "resize")) return;
    const now = performance.now();
    const d = edgePan(camRef.current, sizeRef.current, ptr, now - panRef.current.time);
    panRef.current.time = now;
    if (!d) return;
    camRef.current = { ...camRef.current, x: camRef.current.x + d.x, y: camRef.current.y + d.y };
    const w = toWorld(ptr.x, ptr.y);
    if (dg.t === "move") applyMove(dg, w);
    else applyResize(dg, w);
    schedule();
    panRef.current.raf = requestAnimationFrame(panTick);
  };

  const feedPan = (p: Pt) => {
    panRef.current.ptr = p;
    if (panRef.current.raf) return;
    if (!edgePan(camRef.current, sizeRef.current, p, 1)) return;
    panRef.current.time = performance.now();
    panRef.current.raf = requestAnimationFrame(panTick);
  };

  const onPointerDown = (e: RPointerEvent<HTMLCanvasElement>) => {
    cancelAnimationFrame(zoomFrame.current);
    zoomFrame.current = 0;
    cancelAnimationFrame(camAnim.current);
    camAnim.current = 0;
    stopPan();
    if (editorRef.current) commit();
    const cv = e.currentTarget;
    const p = local(e);
    ptrs.current.set(e.pointerId, p);
    cv.setPointerCapture(e.pointerId);
    if (ptrs.current.size === 2) {
      dragRef.current = null;
      previewRef.current = null;
      const [a, z] = [...ptrs.current.values()] as [Pt, Pt];
      pinchRef.current = { d: Math.max(1, Math.hypot(a.x - z.x, a.y - z.y)), mx: (a.x + z.x) / 2, my: (a.y + z.y) / 2 };
      cv.style.cursor = "grabbing";
      schedule();
      return;
    }
    if (ptrs.current.size > 2 || (e.button !== 0 && e.button !== 1)) return;
    if (e.button === 0 && minimapHit(minimapRef.current, p)) {
      const mm = minimapRef.current!;
      dragRef.current = { t: "minimap" };
      camRef.current = minimapCam(mm, sizeRef.current, p.x, p.y, camRef.current.k);
      schedule();
      return;
    }
    if (e.button === 1 || tool === "hand" || spaceHeld.current) {
      dragRef.current = { t: "pan", sx: p.x, sy: p.y, cam: { ...camRef.current } };
      cv.style.cursor = "grabbing";
      return;
    }
    const w = toWorld(p.x, p.y);
    if (tool === "text") {
      e.preventDefault();
      const hit = hitItem(w);
      if (hit && !["image", "ink", "arrow"].includes(hit.kind)) {
        select([hit.id]);
        openEditor(hit.id);
        if (!settings.stickyTools) setToolRef.current("select");
      } else create(shape("text", w, w));
      return;
    }
    if (tool === "pen") {
      dragRef.current = { t: "ink", points: [w] };
      return;
    }
    if (tool === "eraser") {
      const id = hitItem(w)?.id ?? hitEdge(w);
      dragRef.current = { t: "erase", last: w, ids: new Set(id ? [id] : []), time: performance.now() };
      schedule();
      return;
    }
    if (["card", "ellipse", "note", "decision"].includes(tool)) {
      const start = { x: snap(w.x), y: snap(w.y) };
      dragRef.current = { t: "draw", kind: tool, start, end: start };
      return;
    }
    if (tool === "select" && selRef.current.length === 1) {
      const edge = boardRef.current.edges.find(edge => edge.id === selRef.current[0]);
      if (edge) {
        const curve = edgeCurve(boardRef.current).find(c => c.id === edge.id);
        if (curve) {
          const radius = 12 / camRef.current.k;
          const reverse = Math.hypot(curve.sx - w.x, curve.sy - w.y) <= radius;
          if (reverse || Math.hypot(curve.ex - w.x, curve.ey - w.y) <= radius) {
            dragRef.current = { t: "arrow", reconnect: edge.id, reverse,
              from: reverse ? edge.to : edge.from, startPort: reverse ? edge.endPort : edge.startPort,
              wx: reverse ? curve.ex : curve.sx, wy: reverse ? curve.ey : curve.sy, tx: w.x, ty: w.y, target: null };
            return;
          }
        }
      }
    }
    const touch = e.pointerType === "touch";
    const { item: it, port } = connectionHit(w, touch ? 22 : 11);
    if (tool === "arrow" || (!touch && it && port && selRef.current.length === 1 && selRef.current[0] === it.id && !hitHandle(it, p.x, p.y))) {
      const start = it && port ? portPoint(it, port) : w;
      dragRef.current = { t: "arrow", from: it?.id ?? "", startPort: port, wx: start.x, wy: start.y, tx: w.x, ty: w.y, target: null };
      schedule();
      return;
    }
    const sel = selRef.current;
    if (sel.length === 1) {
      const it = boardRef.current.items.find((i) => i.id === sel[0]);
      const h = it ? hitHandle(it, p.x, p.y, touch) : null;
      if (it && h) {
        dragRef.current = { t: "resize", id: it.id, h, it: { ...it } };
        return;
      }
    }
    const hit = hitItem(w) ?? (touch && port && it && sel.includes(it.id) ? it : undefined);
    if (hit) {
      if (sel.length === 1 && sel[0] === hit.id && !e.shiftKey && hit.text && simpleLabel(hit) && hit.kind !== "text" && hit.presentation !== "outline" && hit.presentation !== "loose") {
        const layout = labelLayout(cv.getContext("2d")!, hit);
        if (Math.abs(w.x - hit.x - hit.w / 2 - layout.dx) <= layout.content / 2 + 3 &&
            Math.abs(w.y - hit.y - hit.h / 2 - layout.dy) <= layout.height / 2 + 2) {
          dragRef.current = { t: "label", id: hit.id, start: w, layout };
          return;
        }
      }
      const items = boardRef.current.items;
      let ids: string[];
      if (e.shiftKey) {
        ids = toggleSelection(items, sel, hit.id);
        select(ids);
        if (!ids.includes(hit.id)) {
          schedule();
          return;
        }
      } else {
        ids = sel.includes(hit.id) ? sel : [hit.id];
      }
      const all = new Set(expandSelection(items, ids));
      const pos: Record<string, Pt> = {};
      for (const it of items) {
        if (all.has(it.id)) {
          pos[it.id] = { x: it.x, y: it.y };
        }
      }
      if (!e.shiftKey) {
        const same = all.size === sel.length && [...all].every((id) => sel.includes(id));
        if (!same) select([...all]);
      }
      dragRef.current = { t: "move", wx: w.x, wy: w.y, pos };
      return;
    }
    const ed = hitEdge(w);
    if (ed) {
      select(e.shiftKey ? toggleSelection(boardRef.current.items, sel, ed) : [ed]);
      schedule();
      return;
    }
    const base = e.shiftKey ? sel : [];
    dragRef.current = { t: "marquee", sx: p.x, sy: p.y, ex: p.x, ey: p.y, base, key: base.join("|") };
    if (!e.shiftKey && sel.length) select([]);
    schedule();
  };

  const onPointerMove = (e: RPointerEvent<HTMLCanvasElement>) => {
    const p = local(e);
    if (tool === "eraser" && !reduced) {
      trail.current.push({ ...p, time: performance.now() });
      schedule();
    }
    if (!dragRef.current && tool === "arrow") {
      hovered.current = connectionHit(toWorld(p.x, p.y)).item?.id;
      schedule();
    }
    const stored = ptrs.current.get(e.pointerId);
    if (stored) {
      stored.x = p.x;
      stored.y = p.y;
    }
    if (ptrs.current.size >= 2 && pinchRef.current) {
      const [a, z] = [...ptrs.current.values()] as [Pt, Pt];
      const d = Math.max(1, Math.hypot(a.x - z.x, a.y - z.y));
      const mx = (a.x + z.x) / 2;
      const my = (a.y + z.y) / 2;
      const prev = pinchRef.current;
      const c = camRef.current;
      const k = clampK(c.k * (d / prev.d));
      const wx = c.x + prev.mx / c.k;
      const wy = c.y + prev.my / c.k;
      camRef.current = { x: wx - mx / k, y: wy - my / k, k };
      pinchRef.current = { d, mx, my };
      zoomRef.current(k);
      schedule();
      return;
    }
    const dg = dragRef.current;
    if (!dg) return;
    if (dg.t === "minimap") {
      const mm = minimapRef.current;
      if (mm) {
        camRef.current = minimapCam(mm, sizeRef.current, p.x, p.y, camRef.current.k);
        schedule();
      }
      return;
    }
    const w = toWorld(p.x, p.y);
    if (dg.t === "erase") {
      const dx = w.x - dg.last.x, dy = w.y - dg.last.y;
      const steps = Math.ceil(Math.hypot(dx, dy) * camRef.current.k / 6);
      for (let i = 1; i <= steps; i++) {
        const point = { x: dg.last.x + dx * i / steps, y: dg.last.y + dy * i / steps };
        const id = hitItem(point)?.id ?? hitEdge(point);
        if (id) dg.ids.add(id);
      }
      dg.last = w;
      schedule();
    } else if (dg.t === "ink") {
      const last = dg.points[dg.points.length - 1];
      if (Math.hypot(w.x - last.x, w.y - last.y) * camRef.current.k > 1.5) dg.points.push(w);
      schedule();
    } else if (dg.t === "draw") {
      dg.end = { x: snap(w.x), y: snap(w.y) };
      if (e.shiftKey) {
        const dx = dg.end.x - dg.start.x, dy = dg.end.y - dg.start.y;
        const side = Math.max(Math.abs(dx), Math.abs(dy));
        dg.end = { x: dg.start.x + Math.sign(dx || 1) * side, y: dg.start.y + Math.sign(dy || 1) * side };
      }
      schedule();
    } else if (dg.t === "pan") {
      camRef.current = { x: dg.cam.x - (p.x - dg.sx) / dg.cam.k, y: dg.cam.y - (p.y - dg.sy) / dg.cam.k, k: dg.cam.k };
      schedule();
    } else if (dg.t === "label") {
      const { dx, dy, rangeX, rangeY } = dg.layout;
      const fraction = (distance: number, range: number) =>
        !range || Math.abs(distance) * camRef.current.k < 4 ? 0 : Math.max(-1, Math.min(1, distance / range));
      previewRef.current = { [dg.id]: { labelPosition: {
        x: fraction(dx + w.x - dg.start.x, rangeX),
        y: fraction(dy + w.y - dg.start.y, rangeY),
      } } };
      schedule();
    } else if (dg.t === "move") {
      applyMove(dg, w);
      feedPan(p);
    } else if (dg.t === "resize") {
      applyResize(dg, w);
      feedPan(p);
    } else if (dg.t === "marquee") {
      dg.ex = p.x;
      dg.ey = p.y;
      const a = toWorld(Math.min(dg.sx, p.x), Math.min(dg.sy, p.y));
      const z = toWorld(Math.max(dg.sx, p.x), Math.max(dg.sy, p.y));
      const hits = boardRef.current.items.filter((it) => it.x < z.x && it.x + it.w > a.x && it.y < z.y && it.y + it.h > a.y).map((it) => it.id);
      const ids = [...new Set([...dg.base, ...hits])];
      const key = ids.join("|");
      if (key !== dg.key) {
        dg.key = key;
        select(ids);
      }
      schedule();
    } else {
      const { item: hit, port } = connectionHit(w, e.pointerType === "touch" ? 22 : 11);
      const target = hit && hit.id !== dg.from ? hit : undefined;
      dg.endPort = port;
      dg.tx = target ? target.x + target.w / 2 : w.x;
      dg.ty = target ? target.y + target.h / 2 : w.y;
      dg.target = target ? target.id : null;
      schedule();
    }
  };

  const endPointer = (e: RPointerEvent<HTMLCanvasElement>, cancel: boolean) => {
    ptrs.current.delete(e.pointerId);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (ptrs.current.size < 2) pinchRef.current = null;
    if (ptrs.current.size === 0) e.currentTarget.style.cursor = spaceHeld.current ? "grab" : cursorFor(tool);
    stopPan();
    clearGuides();
    const dg = dragRef.current;
    const pv = previewRef.current;
    previewRef.current = null;
    if (!dg) {
      schedule();
      return;
    }
    dragRef.current = null;
    if (!cancel && dg.t === "erase" && dg.ids.size) {
      const b = boardRef.current;
      const gone = (id: string) => dg.ids.has(id);
      const removed = (edge: Board["edges"][number]) => gone(edge.id) || gone(edge.from) || gone(edge.to);
      const next = { ...b, items: b.items.filter(i => !gone(i.id)), edges: b.edges.filter(e => !removed(e)) };
      if (!reduced) fading.current.push({ until: performance.now() + 155,
        board: { items: b.items.filter(i => gone(i.id)), edges: b.edges.filter(removed) } });
      boardRef.current = next;
      changeRef.current(next);
      schedule();
    }
    if (pv && !cancel && (dg.t === "move" || dg.t === "resize" || dg.t === "label")) {
      const b = boardRef.current;
      let changed = false;
      const items = b.items.map((it) => {
        const p = pv[it.id];
        if (!p) return it;
        if (p.x !== it.x || p.y !== it.y || (p.w !== undefined && p.w !== it.w) || (p.h !== undefined && p.h !== it.h)) {
          changed = true;
          return { ...it, ...p };
        }
        return it;
      });
      if (changed) {
        const nb = { ...b, items: followArrows(items) };
        boardRef.current = nb;
        changeRef.current(nb);
      }
    }
    if (!cancel && dg.t === "draw") {
      const it = shape(dg.kind, dg.start, dg.end);
      create({ ...it, x: snap(it.x), y: snap(it.y) });
    }
    if (!cancel && dg.t === "ink" && dg.points.length > 1) create(strokeItem(dg.points, "ink"));
    if (!cancel && dg.t === "arrow") {
      const p = local(e);
      const { item: hit, port } = connectionHit(toWorld(p.x, p.y), e.pointerType === "touch" ? 22 : 11);
      hovered.current = undefined;
      const to = hit && hit.id !== dg.from ? hit.id : null;
      if (dg.reconnect) {
        if (to) {
          const edges = boardRef.current.edges.map(edge => edge.id !== dg.reconnect ? edge :
            dg.reverse ? { ...edge, from: to, startPort: port } : { ...edge, to, endPort: port });
          boardRef.current = { ...boardRef.current, edges };
          changeRef.current(boardRef.current);
        }
      } else if (to && dg.from) {
        const ed = { id: uid("e"), from: dg.from, to, startPort: dg.startPort, endPort: port };
        const nb = { ...boardRef.current, edges: [...boardRef.current.edges, ed] };
        boardRef.current = nb;
        changeRef.current(nb);
        select(settings.stickyTools ? [] : [ed.id]);
        if (!settings.stickyTools) setToolRef.current("select");
      } else if (!hit || !dg.from) {
        const start = { x: dg.wx, y: dg.wy }, end = toWorld(p.x, p.y);
        if (Math.hypot(end.x - dg.wx, end.y - dg.wy) > 6) {
          const node = hit ?? boardRef.current.items.find(item => item.id === dg.from);
          if (!node) create(strokeItem([start, end], "arrow"));
          else {
            const anchor = endpoint(node, hit ? start : end, hit ? port : dg.startPort);
            create({ ...strokeItem(hit ? [start, anchor] : [anchor, end], "arrow"),
              binding: { id: node.id, port: anchor.port, end: hit ? "end" : "start" } });
          }
        }
      }
    }
    schedule();
  };

  const onDoubleClick = (e: RMouseEvent<HTMLCanvasElement>) => {
    if (tool !== "select" || spaceHeld.current) return;
    const p = local(e);
    const point = toWorld(p.x, p.y);
    const it = hitItem(point);
    if (it) openEditor(it.id);
    else if (!hitEdge(point)) create(shape("text", point, point));
  };

  const cam = camRef.current;
  const original = editor?.fresh ?? (editor ? board.items.find((i) => i.id === editor.id) : undefined);
  const context = canvasRef.current?.getContext("2d");
  const edItem = original && editor && context ? grow(context, { ...original, text: editor.text }) : undefined;
  const layout = edItem && context ? labelLayout(context, edItem) : undefined;
  const title = edItem && context && !edItem.presentation ? titleBox(context, edItem) : undefined;
  const fieldStyle = edItem && layout
    ? {
        position: "absolute" as const,
        zIndex: 2,
        boxSizing: "border-box" as const,
        left: (edItem.x + (title?.left ?? edItem.w / 2 + layout.dx) - cam.x) * cam.k,
        top: (edItem.y + (title?.top ?? edItem.h / 2 + layout.dy) - cam.y) * cam.k,
        width: Math.max(12, title?.width ?? layout.width + 2),
        transformOrigin: title ? "top left" : "center",
        transform: title ? `scale(${cam.k})` : `translate(-50%, -50%) scale(${cam.k})`,
        overflow: "hidden",
        overflowWrap: "anywhere" as const,
        margin: 0,
        padding: 0,
        border: "none",
        borderRadius: 3,
        outline: "none",
        resize: "none" as const,
        background: "transparent",
        caretColor: ACCENT,
        color: !edItem.presentation && edItem.visual?.shape === "terminal" ? "#dce8ff" : INK,
        textAlign: edItem.presentation === "outline" || edItem.presentation === "loose" ? "left" as const : title?.align ?? "center" as const,
        font: title ? `${title.weight} ${title.px}px/${title.lh} ${UI_FONT}` : `${layout.weight} ${layout.px}px/1.24 ${UI_FONT}`,
      }
    : undefined;

  return (
    <div ref={hostRef} style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <canvas
        ref={canvasRef}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block", touchAction: "none", cursor: cursorFor(tool) }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endPointer(e, false)}
        onPointerCancel={(e) => endPointer(e, true)}
        onDoubleClick={onDoubleClick}
      />
      {editor && edItem && (
        <textarea
          ref={taRef}
          rows={1}
          autoFocus
          placeholder="Type here"
          value={editor.text}
          spellCheck={false}
          aria-label="Edit item text"
          onChange={(e) => {
            const ed = { ...editor, text: e.target.value };
            editorRef.current = ed;
            setEditor(ed);
          }}
          onBlur={commit}
          onCompositionStart={() => {
            imeRef.current = -1;
          }}
          onCompositionEnd={() => {
            imeRef.current = performance.now();
          }}
          onKeyDown={(e) => {
            e.stopPropagation();
            const ime = imeRef.current;
            if (e.nativeEvent.isComposing || ime === -1 || (ime > 0 && performance.now() - ime < 60) || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Escape") {
              e.preventDefault();
              editorRef.current = null;
              imeRef.current = 0;
              setEditor(null);
            } else if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              commit();
            }
          }}
          style={fieldStyle}
        />
      )}
    </div>
  );
});

export default Surface;
