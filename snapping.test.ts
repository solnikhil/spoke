import assert from "node:assert/strict";
import test from "node:test";
import { snapMove } from "./snapping.ts";
import type { Item } from "./model.ts";

const item = (id: string, x: number, y: number, w = 100, h = 60): Item => ({
  id, text: id, x, y, w, h, color: "#ffffff", kind: "card", status: "accepted",
});

test("left edges snap together within the threshold and report a vertical guide", () => {
  const a = item("a", 0, 0);
  const b = item("b", 300, 200);
  const r = snapMove([b], [a, b], -297, 0, 1);
  assert.equal(r.dx, -300);
  assert.equal(r.dy, 0);
  const guide = r.guides.find(g => g.axis === "x" && g.at === 0);
  assert.ok(guide);
  assert.equal(guide.from, 0);
  assert.equal(guide.to, 260);
});

test("centres snap to each other", () => {
  const a = item("a", 0, 0);
  const b = item("b", 250, 300);
  const r = snapMove([b], [a, b], -203, 0, 1);
  assert.equal(r.dx, -200);
  assert.ok(r.guides.some(g => g.axis === "x" && g.at === 50));
});

test("moves beyond the threshold are left untouched", () => {
  const a = item("a", 0, 0);
  const b = item("b", 300, 200);
  const r = snapMove([b], [a, b], -280, 40, 1);
  assert.equal(r.dx, -280);
  assert.equal(r.dy, 40);
  assert.equal(r.guides.length, 0);
});

test("the threshold is measured in screen pixels and widens when zoomed out", () => {
  const a = item("a", 0, 0);
  const b = item("b", 300, 200);
  const near = snapMove([b], [a, b], -291, 0, 0.5);
  assert.equal(near.dx, -300);
  const far = snapMove([b], [a, b], -291, 0, 2);
  assert.equal(far.dx, -291);
});

test("flanking neighbours snap the moved card to equal horizontal gaps", () => {
  const left = item("left", 0, 0, 100, 60);
  const right = item("right", 400, 0, 100, 60);
  const mid = item("mid", 0, 300, 100, 60);
  const r = snapMove([mid], [left, right, mid], 204, -300, 1);
  assert.equal(r.dx, 200);
  assert.equal(r.guides.some(g => g.axis === "x"), false);
  assert.equal(r.spacings.length, 2);
  assert.deepEqual(r.spacings.map(s => [s.axis, s.from, s.to]), [["x", 100, 200], ["x", 300, 400]]);
  assert.equal(r.spacings[0].at, 30);
});

test("flanking neighbours snap to equal vertical gaps", () => {
  const top = item("top", 0, 0, 100, 60);
  const bottom = item("bottom", 0, 400, 100, 60);
  const mid = item("mid", 300, 0, 100, 60);
  const r = snapMove([mid], [top, bottom, mid], -300, 203, 1);
  assert.equal(r.dy, 200);
  assert.equal(r.spacings.length, 2);
  assert.deepEqual(r.spacings.map(s => [s.axis, s.from, s.to]), [["y", 60, 200], ["y", 260, 400]]);
  assert.equal(r.spacings[0].at, 50);
});

test("a multi selection moves by its combined bounds and ignores its own members", () => {
  const a = item("a", 0, 0);
  const b = item("b", 160, 0);
  const c = item("c", 0, 400);
  const r = snapMove([a, b], [a, b, c], 103, 0, 1);
  assert.equal(r.dx, 100);
  assert.equal(r.dy, 0);
  assert.ok(r.guides.some(g => g.axis === "x" && g.at === 100));
  assert.equal(r.guides.some(g => g.axis === "y"), false);
});

test("edge snapping takes priority over equal spacing on the same axis", () => {
  const left = item("left", 0, 0, 100, 60);
  const right = item("right", 400, 0, 100, 60);
  const mid = item("mid", 0, 300, 100, 60);
  const r = snapMove([mid], [left, right, mid], 4, -300, 1);
  assert.equal(r.dx, 0);
  assert.ok(r.guides.some(g => g.axis === "x" && g.at === 0));
  assert.equal(r.spacings.length, 0);
});
