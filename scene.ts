import type { Board, Edge, Item, Port } from './model.ts'
import { drawItem } from './art.ts'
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

export function portPoint(item: Item, port: Port, gap = 0) {
  const dx = Number(port === 'right') - Number(port === 'left')
  const dy = Number(port === 'bottom') - Number(port === 'top')
  return { x: item.x + item.w/2 + dx*(item.w/2 + gap), y: item.y + item.h/2 + dy*(item.h/2 + gap), dx, dy }
}

export function routeEdge(a: Item, b: Item, edge: Pick<Edge, 'startPort' | 'endPort'> = {}) {
  const ax = a.x + a.w / 2, ay = a.y + a.h / 2
  const bx = b.x + b.w / 2, by = b.y + b.h / 2
  const dx = bx - ax, dy = by - ay
  const horizontal = Math.abs(dx) - (a.w + b.w) / 2 >= Math.abs(dy) - (a.h + b.h) / 2
  if (edge.startPort || edge.endPort) {
    const start = portPoint(a, edge.startPort ?? (horizontal ? dx > 0 ? 'right' : 'left' : dy > 0 ? 'bottom' : 'top'), 3)
    const end = portPoint(b, edge.endPort ?? (horizontal ? dx > 0 ? 'left' : 'right' : dy > 0 ? 'top' : 'bottom'), 5)
    const length = Math.min(180, Math.hypot(start.x - end.x, start.y - end.y) * .44)
    return { sx: start.x, sy: start.y, ex: end.x, ey: end.y,
      cx: start.x + start.dx * length, cy: start.y + start.dy * length,
      tx: end.x + end.dx * length, ty: end.y + end.dy * length }
  }
  const x = horizontal ? Math.sign(dx) : 0
  const y = horizontal ? 0 : Math.sign(dy)
  const sx = ax + x * (a.w / 2 + 3), sy = ay + y * (a.h / 2 + 3)
  const ex = bx - x * (b.w / 2 + 5), ey = by - y * (b.h / 2 + 5)
  const mx = (sx + ex) / 2, my = (sy + ey) / 2
  return { sx, sy, ex, ey, cx: horizontal ? mx : sx, cy: horizontal ? sy : my,
    tx: horizontal ? mx : ex, ty: horizontal ? ey : my }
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

function edgeLabel(c: CanvasRenderingContext2D, text: string, mx: number, my: number, px: number, base: number): void {
  const fs = base / px
  const label = ellipsize(c, text, 140 * fs / 12, fs, 600)
  if (!label) return
  const tw = c.measureText(label).width
  const pw = tw + fs * 1.5
  const ph = fs * 1.72
  rrPath(c, mx - pw / 2, my - ph / 2, pw, ph, ph / 2)
  c.fillStyle = '#FFFFFF'
  c.fill()
  c.save()
  c.fillStyle = MUTED
  c.textAlign = 'center'
  c.textBaseline = 'middle'
  c.fillText(label, mx, my + fs * 0.05)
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

export function paint(c: CanvasRenderingContext2D, board: Board, fading?: Set<string>, editingId?: string): void {
  paintBoard(c, board, false, false, undefined, fading, editingId)
}

export function paintGhost(c: CanvasRenderingContext2D, board: Board, context?: Board): void {
  c.save()
  c.globalAlpha *= 0.94
  paintBoard(c, board, true, true, context)
  c.restore()
}

function paintBoard(c: CanvasRenderingContext2D, board: Board, full: boolean, ghost: boolean, resolve?: Board, fading?: Set<string>, editingId?: string): void {
  const view = viewRect(c, VIEW_BUFFER)
  const m = c.getTransform()
  const px = Math.abs(Math.hypot(m.a, m.b)) || 1
  const lod = !full && !ghost && board.items.length > LOD_MIN_ITEMS && px < LOD_MAX_PX
  if (!ghost && !lod && px >= 0.45 && px <= 4) groupHeadings(c, board, px, full ? 10.5 * px : 10.5)
  const byId = new Map<string, Item>()
  for (const n of (resolve ?? board).items) byId.set(n.id, n)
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
    const a = byId.get(e.from), b = byId.get(e.to)
    if (!a || !b || a === b) continue
    if (fading?.size) c.globalAlpha = fading.has(e.id) || fading.has(e.from) || fading.has(e.to) ? .25 : 1
    const { sx, sy, cx, cy, tx, ty, ex, ey } = routeEdge(a, b, e)
    if (view && !overlaps(
      view,
      Math.min(sx, ex, cx, tx) - ARROW_BUFFER,
      Math.min(sy, ey, cy, ty) - ARROW_BUFFER,
      Math.max(sx, ex, cx, tx) + ARROW_BUFFER,
      Math.max(sy, ey, cy, ty) + ARROW_BUFFER,
    )) continue
    c.beginPath()
    c.moveTo(sx, sy)
    c.bezierCurveTo(cx, cy, tx, ty, ex, ey)
    c.stroke()
    arrowHead(c, ex, ey, tx, ty)
    if (!ghost && !lod && e.label && px >= 0.5) {
      edgeLabel(c, e.label, (sx + ex + 3*(cx+tx)) / 8, (sy + ey + 3*(cy+ty)) / 8, px, full ? 12 * px : 12)
    }
  }
  c.restore()
  for (const n of board.items) {
    if (view && !overlaps(view, n.x, n.y, n.x + n.w, n.y + n.h)) continue
    if (n.id === editingId) drawItem(c, n, false, true)
    else if (fading?.has(n.id)) {
      c.save()
      c.globalAlpha = .42
      c.filter = 'grayscale(1)'
      drawItem(c, n)
      c.restore()
    } else if (lod && !['image', 'ink', 'arrow', 'text', 'ellipse', 'decision', 'note', 'card'].includes(n.kind)) drawLodItem(c, n, px)
    else drawItem(c, n, ghost)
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

export async function exportPNG(board: Board): Promise<Blob> {
  await Promise.all(board.items.map(item => item.imageId && loadImage(item.imageId)))
  await fontsReady()
  const b = bounds(board.items)
  const byId = new Map(board.items.map(item => [item.id, item]))
  for (const edge of board.edges) {
    if (!edge.startPort && !edge.endPort) continue
    const from = byId.get(edge.from), to = byId.get(edge.to)
    if (!from || !to) continue
    const { cx, cy, tx, ty } = routeEdge(from, to, edge)
    const x = Math.min(b.x, cx, tx), y = Math.min(b.y, cy, ty)
    b.w = Math.max(b.x + b.w, cx, tx) - x
    b.h = Math.max(b.y + b.h, cy, ty) - y
    b.x = x
    b.y = y
  }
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
