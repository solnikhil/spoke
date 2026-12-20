import type { Board, Item } from './model.ts'
import { drawItem } from './art.ts'
import { boardRoutes, labelPlacer, routeExtent, type Route } from './routing.ts'

export { routeEdge, portPoint } from './routing.ts'
import { loadImage } from './boardImages.ts'
import { APRICOT, INK, MUTED, TENTATIVE, ULTRAMARINE, ellipsize, mixHex, rrPath, uiFont, withAlpha } from './visual.ts'

const EDGE = '#44474e'
const LABEL_MIN_PX = 11
const LABEL_MIN_RENDERED_PX = 5
const VIEW_BUFFER = 28
const ARROW_BUFFER = 20
const EXPORT_PAD = 48
const EXPORT_MAX_SIDE = 2800
const EXPORT_MAX_UPSCALE = 2

const LOD_MIN_ITEMS = 80
const LOD_MAX_PX = 0.6
const LOD_DEFAULT_FILL: Record<string, string> = {
  question: '#FFF6E9',
  constraint: '#FFECE8',
}
const CARD = '#FFFFFF'

type Rect = { x0: number, y0: number, x1: number, y1: number }

export function bounds(items: Item[]): { x: number, y: number, w: number, h: number } {
  if (items.length === 0) return { x: 0, y: 0, w: 0, h: 0 }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const n of items) {
    if (n.x < x0) x0 = n.x
    if (n.y < y0) y0 = n.y
    if (n.x + n.w > x1) x1 = n.x + n.w
    if (n.y + n.h > y1) y1 = n.y + n.h
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

function viewRect(c: CanvasRenderingContext2D, buffer: number): Rect | null {
  const m = c.getTransform()
  const det = m.a * m.d - m.b * m.c
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const cv = c.canvas
  const corners: [number, number][] = [
    [0, 0],
    [cv.width, 0],
    [0, cv.height],
    [cv.width, cv.height],
  ]
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [px, py] of corners) {
    const dx = px - m.e
    const dy = py - m.f
    const wx = (m.d * dx - m.c * dy) / det
    const wy = (-m.b * dx + m.a * dy) / det
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return null
    if (wx < x0) x0 = wx
    if (wy < y0) y0 = wy
    if (wx > x1) x1 = wx
    if (wy > y1) y1 = wy
  }
  return { x0: x0 - buffer, y0: y0 - buffer, x1: x1 + buffer, y1: y1 + buffer }
}

function overlaps(view: Rect, x0: number, y0: number, x1: number, y1: number): boolean {
  return x1 >= view.x0 && x0 <= view.x1 && y1 >= view.y0 && y0 <= view.y1
}

export function traceRoute(c: CanvasRenderingContext2D, r: Route): void {
  const pts = r.pts
  if (!pts || pts.length < 2) {
    c.beginPath()
    c.moveTo(r.sx, r.sy)
    c.bezierCurveTo(r.cx, r.cy, r.tx, r.ty, r.ex, r.ey)
    return
  }
  c.beginPath()
  c.moveTo(pts[0].x, pts[0].y)
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1]!
    const v = pts[i]!
    const n = pts[i + 1]!
    const rad = Math.min(8, Math.hypot(v.x - p.x, v.y - p.y) / 2, Math.hypot(n.x - v.x, n.y - v.y) / 2)
    if (rad < .5) {
      c.lineTo(v.x, v.y)
      continue
    }
    c.arcTo(v.x, v.y, n.x, n.y, rad)
  }
  c.lineTo(pts[pts.length - 1]!.x, pts[pts.length - 1]!.y)
}

function routeTail(r: Route): { x: number, y: number } {
  if (r.pts && r.pts.length >= 2) return r.pts[r.pts.length - 2]!
  return { x: r.tx, y: r.ty }
}

export function arrowHead(c: CanvasRenderingContext2D, ex: number, ey: number, cx: number, cy: number): void {
  const ang = Math.atan2(ey - cy, ex - cx)
  const hl = 10
  c.save()
  c.setLineDash([])
  c.beginPath()
  c.moveTo(ex - hl * Math.cos(ang - .54), ey - hl * Math.sin(ang - .54))
  c.lineTo(ex, ey)
  c.lineTo(ex - hl * Math.cos(ang + .54), ey - hl * Math.sin(ang + .54))
  c.stroke()
  c.restore()
}

function edgeLabel(c: CanvasRenderingContext2D, text: string, route: Route, place: ReturnType<typeof labelPlacer>, fs: number): void {
  const label = ellipsize(c, text, 140 * fs / 12, fs, 600)
  if (!label) return
  const tw = c.measureText(label).width
  let pw = tw + fs
  const ph = fs * 1.72
  let center = place(route, pw, ph)
  let rows = [label]
  if (!center && label.includes(' ')) {
    const words = label.split(' ')
    let best = tw
    for (let i = 1; i < words.length; i++) {
      const pair = [words.slice(0, i).join(' '), words.slice(i).join(' ')]
      const width = Math.max(...pair.map(row => c.measureText(row).width))
      if (width < best) {
        rows = pair
        best = width
      }
    }
    pw = best + fs
    center = place(route, pw, ph + fs)
  }
  if (!center) return
  const { x: mx, y: my } = center
  const height = ph + (rows.length - 1) * fs
  rrPath(c, mx - pw / 2, my - height / 2, pw, height, fs / 2)
  c.fillStyle = '#FFFFFF'
  c.fill()
  c.save()
  c.fillStyle = MUTED
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  rows.forEach((row, i) => c.fillText(row, mx, my + fs * (0.05 + i - (rows.length - 1) / 2)))
  c.restore()
}

function spaced(c: CanvasRenderingContext2D, value: string): void {
  (c as unknown as { letterSpacing?: string }).letterSpacing = value
}

function groupHeadings(c: CanvasRenderingContext2D, board: Board, px: number, base: number): void {
  const groups = new Map<string, { x0: number, y0: number, count: number }>()
  for (const n of board.items) {
    if (!n.group) continue
    const g = groups.get(n.group)
    if (!g) {
      groups.set(n.group, { x0: n.x, y0: n.y, count: 1 })
      continue
    }
    if (n.x < g.x0) g.x0 = n.x
    if (n.y < g.y0) g.y0 = n.y
    g.count++
  }
  if (!groups.size) return
  const fs = base / px
  c.save()
  c.font = uiFont(fs, 700)
  spaced(c, `${Math.max(0.5, 1.3 / px).toFixed(3)}px`)
  c.textAlign = 'left'
  c.textBaseline = 'alphabetic'
  for (const [name, g] of groups) {
    if (g.count < 2) continue
    let label = name.replace(/[-_]+/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase()).toUpperCase()
    if (label.length > 26) label = label.slice(0, 25).trimEnd() + '…'
    const hy = g.y0 - 15 / px
    c.fillStyle = MUTED
    c.fillText(label, g.x0, hy)
    const tw = c.measureText(label).width
    c.fillStyle = withAlpha(ULTRAMARINE, 0.5)
    c.fillRect(g.x0, hy + 5.5 / px, Math.max(tw, 16 / px), 2 / px)
  }
  spaced(c, '0px')
  c.restore()
}

export function paint(c: CanvasRenderingContext2D, board: Board, fading?: Set<string>, editingId?: string, context?: Board, beginMotion?: (item: Item) => boolean): void {
  paintBoard(c, board, false, false, context, fading, editingId, beginMotion)
}

export function paintGhost(c: CanvasRenderingContext2D, board: Board, context?: Board): void {
  c.save()
  c.globalAlpha *= 0.94
  paintBoard(c, board, true, true, context)
  c.restore()
}

const routed = new WeakMap<Board, Map<string, Route>>()

function routesFor(board: Board) {
  const previous = routed.get(board)
  if (previous) return previous
  const routes = boardRoutes(board)
  routed.set(board, routes)
  return routes
}

function paintBoard(c: CanvasRenderingContext2D, board: Board, full: boolean, ghost: boolean, resolve?: Board, fading?: Set<string>, editingId?: string, beginMotion?: (item: Item) => boolean): void {
  const view = viewRect(c, VIEW_BUFFER)
  const m = c.getTransform()
  const px = Math.abs(Math.hypot(m.a, m.b)) || 1
  const lod = !full && !ghost && board.items.length > LOD_MIN_ITEMS && px < LOD_MAX_PX
  const rings = new Map<string, Item[]>()
  for (const item of board.items) {
    if (!item.enclosure) continue
    if (!rings.has(item.enclosure)) rings.set(item.enclosure, [])
    rings.get(item.enclosure)!.push(item)
  }
  if (rings.size) {
    c.save()
    c.strokeStyle = ULTRAMARINE
    c.lineWidth = 2.4
    for (const members of rings.values()) {
      const { x, y, w, h } = bounds(members)
      rrPath(c, x - 9, y - 9, w + 18, h + 18, Math.min(44, w / 3, h / 3))
      c.stroke()
    }
    c.restore()
  }
  if (!ghost) {
    const frames = new Map<string, { name: string, items: Item[], level: number }>()
    for (const item of board.items) {
      item.frames?.forEach(({ id, name }, level) => {
        if (!frames.has(id)) frames.set(id, { name, items: [], level })
        frames.get(id)!.items.push(item)
      })
    }
    if (frames.size) {
      const k = full ? 1 : 1 / px
      c.save()
      c.lineWidth = 1 / px
      c.strokeStyle = '#bdc8d9'
      c.fillStyle = '#455875'
      c.font = `600 ${12 * k}px "DM Sans", sans-serif`
      for (const frame of frames.values()) {
        const rect = bounds(frame.items)
        const pad = (16 + frame.level * 14) * k
        const top = rect.y - (48 + frame.level * 32) * k
        c.strokeRect(rect.x - pad, top, rect.w + 2 * pad, rect.y + rect.h + pad - top)
        if (!lod) c.fillText(frame.name, rect.x - pad + 8 * k, top + 17 * k, rect.w + 2 * pad - 16 * k)
      }
      c.restore()
    }
  }
  if (!ghost && !lod && px >= 0.45 && px <= 4) groupHeadings(c, board, px, full ? 10.5 * px : 10.5)
  const items = resolve?.items ?? board.items
  const routes = routesFor(resolve ?? board)
  const labels = []
  c.save()
  c.lineCap = 'round'
  c.lineJoin = 'round'
  if (ghost) {
    c.strokeStyle = ULTRAMARINE
    c.lineWidth = 1.6
    c.setLineDash([8, 6])
  } else {
    c.strokeStyle = EDGE
    c.lineWidth = 1.65
  }
  for (let k = 0; k < board.edges.length; k++) {
    const e = board.edges[k]
    if (!e) continue
    const route = routes.get(e.id)
    if (!route) continue
    if (fading?.size) c.globalAlpha = fading.has(e.id) || fading.has(e.from) || fading.has(e.to) ? .25 : 1
    const ext = routeExtent(route)
    if (view && !overlaps(
      view,
      ext.x0 - ARROW_BUFFER,
      ext.y0 - ARROW_BUFFER,
      ext.x1 + ARROW_BUFFER,
      ext.y1 + ARROW_BUFFER,
    )) continue
    traceRoute(c, route)
    if (!ghost && !lod && routes.size > 1) {
      c.save()
      c.strokeStyle = '#ffffff'
      c.lineWidth = 5
      c.stroke()
      c.restore()
    }
    c.stroke()
    const tail = routeTail(route)
    arrowHead(c, route.ex, route.ey, tail.x, tail.y)
    if (!ghost && !lod && e.label && (full || px >= 0.5)) {
      labels.push({ route, text: e.label, alpha: c.globalAlpha })
    }
  }
  if (labels.length) {
    const place = labelPlacer(items, [...routes.values()])
    for (const { route, text, alpha } of labels) {
      c.globalAlpha = alpha
      edgeLabel(c, text, route, place, full ? 12 : 12 / px)
    }
  }
  c.restore()
  for (const n of board.items) {
    if (view && !overlaps(view, n.x, n.y, n.x + n.w, n.y + n.h)) continue
    const transformed = n.id !== editingId && beginMotion?.(n)
    if (n.id === editingId) drawItem(c, n, false, true)
    else if (fading?.has(n.id)) {
      c.save()
      c.globalAlpha = .42
      c.filter = 'grayscale(1)'
      drawItem(c, n)
      c.restore()
    } else if (lod && !n.presentation && !n.emphasis && !['image', 'ink', 'arrow', 'text', 'ellipse', 'decision', 'note', 'card'].includes(n.kind)) drawLodItem(c, n, px)
    else drawItem(c, n, ghost)
    if (transformed) c.restore()
  }
}

function drawLodItem(c: CanvasRenderingContext2D, n: Item, px: number): void {
  const kind = n.kind || 'card'
  const status = n.status || 'accepted'
  const dim = status === 'deferred' || status === 'rejected' || status === 'superseded'
  const dashed = status === 'proposed' || status === 'draft' || status === 'unclear' || status === 'deferred' || status === 'superseded'
  const cut = status === 'rejected' || status === 'superseded'
  const line = (n.text || '').split('\n')[0]
  const r = kind === 'actor' ? Math.min(n.h / 2, 20) : Math.min(14, n.h * 0.2)
  const lw = 1.3 / px
  const fill = kind === 'note'
    ? mixHex(CARD, n.color || '#FFFFFF', 0.16)
    : (n.color || LOD_DEFAULT_FILL[kind] || CARD)
  c.save()
  if (dim) c.globalAlpha *= 0.55
  c.fillStyle = fill
  c.strokeStyle = dashed ? TENTATIVE : '#C4D2E4'
  c.lineWidth = lw
  c.lineJoin = 'round'
  if (dashed) c.setLineDash([6 / px, 5 / px])
  rrPath(c, n.x, n.y, n.w, n.h, r)
  c.fill()
  c.stroke()
  if (dashed) c.setLineDash([])
  if (status === 'open' && kind !== 'note' && kind !== 'question') {
    const ox = n.x + n.w - 6 / px
    const oy = n.y + 6 / px
    c.beginPath()
    c.arc(ox, oy, 6 / px, 0, 6.2832)
    c.fillStyle = '#FFFFFF'
    c.fill()
    c.beginPath()
    c.arc(ox, oy, 3.7 / px, 0, 6.2832)
    c.fillStyle = APRICOT
    c.fill()
  }
  const fpx = Math.min(32, n.h * 0.5)
  if (fpx * px >= 4.5 && line) {
    const padX = Math.min(14, n.w * 0.08)
    c.save()
    rrPath(c, n.x + padX, n.y, Math.max(1, n.w - padX * 2), n.h, 0)
    c.clip()
    c.font = uiFont(fpx, 600)
    c.textAlign = 'center'
    c.textBaseline = 'middle'
    const col = dim ? MUTED : INK
    c.fillStyle = col
    const cx = n.x + n.w / 2, cy = n.y + n.h / 2 + fpx * 0.04
    c.fillText(line, cx, cy)
    if (cut) {
      const tw = c.measureText(line).width
      c.strokeStyle = col
      c.lineWidth = Math.max(1.2 / px, fpx * 0.07)
      c.lineCap = 'round'
      c.beginPath()
      c.moveTo(cx - tw / 2 - 3, cy + 1.5)
      c.lineTo(cx + tw / 2 + 3, cy - 1)
      c.stroke()
    }
    c.restore()
  }
  c.restore()
}

async function fontsReady(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return
  const specs = [
    '400 16px "DM Sans Variable"',
    '500 16px "DM Sans Variable"',
    '600 16px "DM Sans Variable"',
    '700 16px "DM Sans Variable"',
    '800 16px "DM Sans Variable"',
  ]
  const loading = Promise.all(
    specs.map(spec => document.fonts.load(spec).catch(() => [] as FontFace[])),
  ).then(() => document.fonts.ready)
  const timeout = new Promise<void>(resolve => {
    setTimeout(resolve, 3000)
  })
  try {
    await Promise.race([loading, timeout])
  } catch {
    void 0
  }
}

export function drawingBounds(board: Board, items = board.items) {
  const b = bounds(items)
  const ids = items === board.items ? null : new Set(items.map(item => item.id))
  const routes = routesFor(board)
  for (const edge of board.edges) {
    if (ids && (!ids.has(edge.from) || !ids.has(edge.to))) continue
    const route = routes.get(edge.id)
    if (!route) continue
    const ext = routeExtent(route)
    const x = Math.min(b.x, ext.x0), y = Math.min(b.y, ext.y0)
    b.w = Math.max(b.x + b.w, ext.x1) - x
    b.h = Math.max(b.y + b.h, ext.y1) - y
    b.x = x
    b.y = y
  }
  return b
}

export async function exportPNG(board: Board): Promise<Blob> {
  await Promise.all(board.items.map(item => item.imageId && loadImage(item.imageId).catch(() => undefined)))
  await fontsReady()
  const b = drawingBounds(board)
  const worldW = Math.max(1, b.w + EXPORT_PAD * 2)
  const worldH = Math.max(1, b.h + EXPORT_PAD * 2)
  const longest = Math.max(worldW, worldH)
  const scale = Math.min(EXPORT_MAX_UPSCALE, EXPORT_MAX_SIDE / longest)
  if (LABEL_MIN_PX * scale < LABEL_MIN_RENDERED_PX) {
    throw new Error(
      `Board is too large to export legibly (${Math.round(worldW)} × ${Math.round(worldH)} units); labels would render under ${LABEL_MIN_RENDERED_PX}px. Split it into smaller boards or narrow the view first`,
    )
  }
  const w = Math.max(1, Math.min(EXPORT_MAX_SIDE, Math.round(worldW * scale)))
  const h = Math.max(1, Math.min(EXPORT_MAX_SIDE, Math.round(worldH * scale)))
  const cv = document.createElement('canvas')
  cv.width = w
  cv.height = h
  const c = cv.getContext('2d')
  if (!c) throw new Error('2d context unavailable')
  c.fillStyle = '#ffffff'
  c.fillRect(0, 0, w, h)
  c.scale(scale, scale)
  c.translate(EXPORT_PAD - b.x, EXPORT_PAD - b.y)
  paintBoard(c, board, true, false)
  return new Promise<Blob>((res, rej) => {
    cv.toBlob(blob => blob ? res(blob) : rej(new Error('PNG export failed')), 'image/png')
  })
}
