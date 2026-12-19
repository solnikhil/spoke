import assert from "node:assert/strict";
import test from "node:test";
import { boardRoutes, labelPlacer, portPoint, routeEdge, routeExtent, routeHit, routeLabel, type Route } from "./routing.ts";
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

test("four dashboard branches stay ordered in a narrow gutter and accept labels when spaced", () => {
  const dashboard = item("dashboard", 0, 85, 230, 180);
  for (const gap of [56, 144]) {
    const children = [0, 1, 2, 3].map(i => item(String(i), 230 + gap, 30 + i * 129, 171, 79));
    const items = [dashboard, ...children];
    const edges = children.map(n => ({ id: n.id, from: dashboard.id, to: n.id }));
    const routes = boardRoutes({ items, edges: [...edges].reverse() });
    const place = labelPlacer(items, [...routes.values()]);
    let previous = -Infinity;
    for (const child of children) {
      const route = routes.get(child.id)!;
      assert.ok(route.sy > previous);
      previous = route.sy;
      for (let i = 0; i <= 40; i++) {
        const p = routeLabel(route, i / 40);
        assert.ok(p.x >= dashboard.w && p.x <= child.x);
        assert.ok(routeHit(route, p.x, p.y, 2));
      }
      if (gap === 144) assert.ok(place(route, child.id === "3" ? 79 : 48, 21));
    }
  }
});

test("a long audience link leaves the crowded subscription row clear", () => {
  const items = [
    item("accounts", 30, 550, 225, 100), item("subscriptions", 332, 550, 225, 100),
    item("product", 620, 550, 225, 100), item("audience", 30, 750, 225, 100),
    item("detect", 332, 720, 225, 100), item("constraint", 620, 720, 225, 100),
  ];
  const edges = [["accounts", "subscriptions"], ["subscriptions", "product"], ["audience", "product"],
    ["subscriptions", "detect"], ["detect", "product"]].map(([from, to]) => ({ id: from + to, from, to }));
  const routes = boardRoutes({ items, edges });
  const audience = routes.get("audienceproduct")!;
  assert.ok(!hitsRect(audience, 332, 550, 225, 100));
  assert.ok(!hitsRect(audience, 332, 650, 225, 70));
  assert.ok(routeExtent(audience).y0 < 550);
  const manual = boardRoutes({ items, edges: edges.map(e => ({ ...e, startPort: "right", endPort: "left" })) });
  assert.equal(manual.get("audienceproduct")!.ex, 615);
  assert.equal(manual.get("audienceproduct")!.ey, 600);
});

test("automatic replies reserve separate endpoints from pinned requests in either insertion order", () => {
  const items = [item("client", 0, 60), item("server", 400, 0)];
  const request = { id: "ask", from: "client", to: "server", startPort: "right", endPort: "left" } as const;
  const reply = { id: "answer", from: "server", to: "client" };
  const routes = boardRoutes({ items, edges: [request, reply] });
  assert.deepEqual(boardRoutes({ items, edges: [reply, request] }), routes);
  const ask = routes.get("ask")!, answer = routes.get("answer")!;
  assert.equal(ask.sy, 100);
  assert.equal(ask.ey, 40);
  assert.ok(answer.sy < ask.ey && answer.ey < ask.sy);
  for (let i = 0; i <= 100; i++) {
    const p = routeLabel(answer, i / 100);
    assert.ok(!routeHit(ask, p.x, p.y, 4));
  }
});

test("vertical split and join keep the outer branches on the facing sides", () => {
  const items = [item("split", -110, -60, 220, 120), item("join", -110, 740, 220, 120)];
  const edges = [];
  for (let i = -3; i <= 3; i++) {
    const id = `step${i}`;
    items.push(item(id, 340 * i - 90, 330, 180, 90 + i * 12));
    edges.push({ id: `in${i}`, from: "split", to: id }, { id: `out${i}`, from: id, to: "join" });
  }
  const routes = boardRoutes({ items, edges });
  for (let i = -3; i <= 3; i++) {
    assert.equal(routes.get(`in${i}`)!.sy, 63);
    assert.equal(routes.get(`out${i}`)!.ey, 735);
    if (i > -3) assert.ok(routes.get(`in${i}`)!.sx > routes.get(`in${i - 1}`)!.sx);
  }
});

test("a crossing displaces the label rather than drawing a line through it", () => {
  const items = [item("a", 0, 160), item("b", 500, 160), item("c", 250, 0), item("d", 250, 320)];
  const routes = boardRoutes({ items, edges: [{ id: "h", from: "a", to: "b" }, { id: "v", from: "c", to: "d" }] });
  const place = labelPlacer(items, [...routes.values()]);
  const h = place(routes.get("h")!, 100, 20);
  const v = place(routes.get("v")!, 60, 20);
  assert.ok(h && Math.abs(h.x - 330) > 50);
  assert.ok(v && Math.abs(v.y - 200) > 10);
});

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

test("opposing manual handles in a crowded column never double back through their cards", () => {
  const a = item("from", 928, 18, 197, 95);
  const b = item("to", 942, 548, 200, 96);
  const items = [a, b, item("wall", 900, 184, 280, 120), item("next", 860, 375, 340, 100)];
  const r = routeEdge(a, b, { startPort: "right", endPort: "left" }, items);
  isOrtho(r);
  assert.equal(r.sx, a.x + a.w + 3);
  assert.equal(r.ex, b.x - 5);
  for (const n of items) assert.equal(hitsRect(r, n.x, n.y, n.w, n.h), false, n.id);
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
