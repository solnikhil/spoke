import assert from "node:assert/strict";
import test from "node:test";
import { portPoint, routeEdge, routeExtent, routeHit, routeLabel, type Route } from "./routing.ts";
import type { Item } from "./model.ts";

const item = (id: string, x: number, y: number, w = 160, h = 80): Item => ({
  id, text: id, x, y, w, h, color: "#ffffff", kind: "card", status: "accepted",
});

const isOrtho = (r: Route): boolean => {
  assert.ok(r.pts && r.pts.length >= 2, "expected polyline");
  for (let i = 1; i < r.pts.length; i++) {
    const a = r.pts[i - 1];
    const b = r.pts[i];
    assert.ok(Math.abs(a.x - b.x) < 1e-6 || Math.abs(a.y - b.y) < 1e-6, `diagonal segment ${JSON.stringify([a, b])}`);
  }
  return true;
};

const hitsRect = (r: Route, x: number, y: number, w: number, h: number): boolean => {
  const pts = r.pts ?? [{ x: r.sx, y: r.sy }, { x: r.ex, y: r.ey }];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    for (let s = 0; s <= 40; s++) {
      const px = a.x + (b.x - a.x) * s / 40;
      const py = a.y + (b.y - a.y) * s / 40;
      if (px > x && px < x + w && py > y && py < y + h) return true;
    }
  }
  return false;
};

test("an unobstructed auto connector stays a smooth curve through facing ports", () => {
  const a = item("a", 0, 0);
  const b = item("b", 400, 0);
  const r = routeEdge(a, b);
  assert.equal(r.pts, undefined);
  assert.equal(r.sx, a.x + a.w + 3);
  assert.equal(r.sy, a.y + a.h / 2);
  assert.equal(r.ex, b.x - 5);
  assert.equal(r.ey, b.y + b.h / 2);
  assert.ok(r.cx > r.sx);
  assert.ok(r.tx < r.ex);
});

test("vertical neighbours connect through top and bottom ports", () => {
  const a = item("a", 0, 0);
  const b = item("b", 0, 300);
  const r = routeEdge(a, b);
  assert.equal(r.pts, undefined);
  assert.equal(r.sy, a.y + a.h + 3);
  assert.equal(r.ey, b.y - 5);
  assert.equal(r.sx, a.x + a.w / 2);
});

test("explicit ports route as an orthogonal elbow that leaves and enters along the port normal", () => {
  const a = item("a", 0, 0);
  const b = item("b", 380, 220);
  const r = routeEdge(a, b, { startPort: "right", endPort: "top" });
  isOrtho(r);
  const s = portPoint(a, "right", 3);
  const e = portPoint(b, "top", 5);
  const pts = r.pts!;
  assert.equal(pts[0].x, s.x);
  assert.equal(pts[0].y, s.y);
  assert.equal(pts[pts.length - 1].x, e.x);
  assert.equal(pts[pts.length - 1].y, e.y);
  assert.ok(pts[1].x > pts[0].x);
  assert.ok(pts[pts.length - 2].y < e.y);
  assert.equal(r.ex, e.x);
  assert.equal(r.ey, e.y);
});

test("an obstacle between two cards bends the connector around it", () => {
  const a = item("a", 0, 0, 120, 80);
  const b = item("b", 560, 0, 120, 80);
  const wall = item("wall", 280, -30, 90, 140);
  const r = routeEdge(a, b, {}, [a, b, wall]);
  isOrtho(r);
  assert.equal(hitsRect(r, wall.x - 6, wall.y - 6, wall.w + 12, wall.h + 12), false);
  assert.equal(r.sx, a.x + a.w + 3);
  assert.equal(r.ex, b.x - 5);
  assert.equal(hitsRect(r, a.x + 1, a.y + 1, a.w - 2, a.h - 2), false);
  assert.equal(hitsRect(r, b.x + 1, b.y + 1, b.w - 2, b.h - 2), false);
});

test("an unrelated far away card does not change the route", () => {
  const a = item("a", 0, 0);
  const b = item("b", 400, 0);
  const far = item("far", 4000, 4000);
  assert.deepEqual(routeEdge(a, b, {}, [a, b, far]), routeEdge(a, b));
});

test("route hit testing and label placement follow the polyline", () => {
  const a = item("a", 0, 0);
  const b = item("b", 380, 220);
  const r = routeEdge(a, b, { startPort: "right", endPort: "top" });
  const pts = r.pts!;
  const mid = routeLabel(r);
  assert.equal(routeHit(r, pts[0].x + 0.5, pts[0].y, 2), true);
  assert.equal(routeHit(r, mid.x, mid.y, 2), true);
  assert.equal(routeHit(r, mid.x + 500, mid.y + 500, 2), false);
  const ext = routeExtent(r);
  for (const p of pts) {
    assert.ok(p.x >= ext.x0 && p.x <= ext.x1 && p.y >= ext.y0 && p.y <= ext.y1);
  }
});

test("route hit testing follows a curved connector", () => {
  const a = item("a", 0, 0);
  const b = item("b", 400, 0);
  const r = routeEdge(a, b);
  assert.equal(routeHit(r, r.sx, r.sy, 2), true);
  assert.equal(routeHit(r, r.ex, r.ey, 2), true);
  assert.equal(routeHit(r, (r.sx + r.ex) / 2, r.sy + 200, 2), false);
});
