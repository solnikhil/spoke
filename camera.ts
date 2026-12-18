export type Cam = { x: number; y: number; k: number };
export type Size = { w: number; h: number };
export type WorldRect = { x: number; y: number; w: number; h: number };
export type Minimap = { x: number; y: number; w: number; h: number; scale: number; world: WorldRect };

export const PAN_BAND = 30;
export const PAN_SPEED = 760;
export const MINIMAP_W = 168;
export const MINIMAP_H = 112;
export const MINIMAP_MARGIN = 16;
export const MINIMAP_BOTTOM = 76;

export function visibleWorld(cam: Cam, size: Size): WorldRect {
  return { x: cam.x, y: cam.y, w: size.w / cam.k, h: size.h / cam.k };
}

export function edgePan(cam: Cam, size: Size, pointer: { x: number; y: number }, dtMs: number, band = PAN_BAND): { x: number; y: number } | null {
  const dt = Math.max(0, Math.min(48, dtMs)) / 1000;
  if (dt <= 0 || size.w < band * 2 || size.h < band * 2 || cam.k <= 0) return null;
  const pull = (pos: number, extent: number): number => {
    if (pos < band) return -Math.pow(Math.min(1, (band - pos) / band), 1.6);
    if (pos > extent - band) return Math.pow(Math.min(1, (pos - (extent - band)) / band), 1.6);
    return 0;
  };
  const vx = pull(pointer.x, size.w);
  const vy = pull(pointer.y, size.h);
  if (!vx && !vy) return null;
  return { x: (vx * PAN_SPEED * dt) / cam.k, y: (vy * PAN_SPEED * dt) / cam.k };
}

export function mixCam(a: Cam, b: Cam, t: number): Cam {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, k: a.k + (b.k - a.k) * t };
}

export function minimapLayout(size: Size, cam: Cam, world: WorldRect, margin = MINIMAP_MARGIN, bottom = MINIMAP_BOTTOM): Minimap | null {
  if (size.w < 260 || size.h < 220 || world.w <= 0 || world.h <= 0 || cam.k <= 0) return null;
  const view = visibleWorld(cam, size);
  const slack = 16 / cam.k;
  if (world.w <= view.w + slack && world.h <= view.h + slack) return null;
  const scale = Math.min((MINIMAP_W - 12) / world.w, (MINIMAP_H - 12) / world.h);
  const w = Math.max(56, world.w * scale + 12);
  const h = Math.max(40, world.h * scale + 12);
  return { x: margin, y: size.h - bottom - h, w, h, scale, world };
}

function minimapOrigin(m: Minimap): { x: number; y: number } {
  return { x: m.x + (m.w - m.world.w * m.scale) / 2, y: m.y + (m.h - m.world.h * m.scale) / 2 };
}

export function minimapPoint(m: Minimap, wx: number, wy: number): { x: number; y: number } {
  const o = minimapOrigin(m);
  return { x: o.x + (wx - m.world.x) * m.scale, y: o.y + (wy - m.world.y) * m.scale };
}

export function minimapWorld(m: Minimap, sx: number, sy: number): { x: number; y: number } {
  const o = minimapOrigin(m);
  return { x: m.world.x + (sx - o.x) / m.scale, y: m.world.y + (sy - o.y) / m.scale };
}

export function minimapHit(m: Minimap | null, p: { x: number; y: number }): boolean {
  return !!m && p.x >= m.x && p.x <= m.x + m.w && p.y >= m.y && p.y <= m.y + m.h;
}

export function minimapCam(m: Minimap, size: Size, sx: number, sy: number, k: number): Cam {
  const x = Math.max(m.x, Math.min(m.x + m.w, sx));
  const y = Math.max(m.y, Math.min(m.y + m.h, sy));
  const w = minimapWorld(m, x, y);
  return { x: w.x - size.w / (2 * k), y: w.y - size.h / (2 * k), k };
}
