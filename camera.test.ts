import assert from "node:assert/strict";
import test from "node:test";
import { edgePan, minimapCam, minimapHit, minimapLayout, minimapPoint, minimapWorld, mixCam, PAN_BAND } from "./camera.ts";
import type { Cam } from "./camera.ts";

const size = { w: 1200, h: 800 };
const cam: Cam = { x: 0, y: 0, k: 1 };

test("edge panning is idle away from the viewport edges", () => {
  assert.equal(edgePan(cam, size, { x: 600, y: 400 }, 16), null);
  assert.equal(edgePan(cam, size, { x: PAN_BAND + 1, y: 400 }, 16), null);
});

test("edge panning pushes away from the nearest edge and speeds up closer to it", () => {
  const far = edgePan(cam, size, { x: PAN_BAND - 2, y: 400 }, 16)!;
  const near = edgePan(cam, size, { x: 2, y: 400 }, 16)!;
  assert.ok(far.x < 0);
  assert.equal(far.y, 0);
  assert.ok(near.x < far.x);
  const right = edgePan(cam, size, { x: size.w - 1, y: 400 }, 16)!;
  assert.ok(right.x > 0);
  const bottom = edgePan(cam, size, { x: 600, y: size.h - 1 }, 16)!;
  assert.ok(bottom.y > 0);
  assert.equal(bottom.x, 0);
});

test("edge pan speed is capped per tick and scaled by zoom", () => {
  const slow = edgePan(cam, size, { x: 0, y: 400 }, 400)!;
  const fast = edgePan(cam, size, { x: 0, y: 400 }, 16)!;
  assert.ok(Math.abs(slow.x) < Math.abs(fast.x) * 4);
  const zoomed = edgePan({ ...cam, k: 2 }, size, { x: 0, y: 400 }, 16)!;
  assert.equal(zoomed.x, fast.x / 2);
  assert.equal(edgePan(cam, size, { x: 0, y: 400 }, 0), null);
});

test("the minimap appears only when the board does not fit the view", () => {
  assert.equal(minimapLayout(size, cam, { x: 0, y: 0, w: 600, h: 400 }), null);
  const mm = minimapLayout(size, cam, { x: 0, y: 0, w: 4000, h: 2500 });
  assert.ok(mm);
  assert.ok(mm.x >= 0 && mm.y >= 0 && mm.x + mm.w <= size.w && mm.y + mm.h <= size.h);
  assert.ok(mm.w <= 168 && mm.h <= 112);
});

test("minimap coordinates round trip between screen and world", () => {
  const world = { x: -500, y: 200, w: 4000, h: 2500 };
  const mm = minimapLayout(size, cam, world)!;
  const p = minimapPoint(mm, 1500, 1200);
  assert.ok(minimapHit(mm, p));
  const w = minimapWorld(mm, p.x, p.y);
  assert.ok(Math.abs(w.x - 1500) < 0.01);
  assert.ok(Math.abs(w.y - 1200) < 0.01);
  assert.equal(minimapHit(mm, { x: mm.x - 1, y: mm.y }), false);
});

test("clicking the minimap recentres the camera on that world point and clamps outside clicks", () => {
  const world = { x: 0, y: 0, w: 4000, h: 2500 };
  const mm = minimapLayout(size, cam, world)!;
  const target = minimapPoint(mm, 2000, 1250);
  const next = minimapCam(mm, size, target.x, target.y, 0.5);
  assert.ok(Math.abs(next.x + size.w / (2 * 0.5) - 2000) < 0.5);
  assert.ok(Math.abs(next.y + size.h / (2 * 0.5) - 1250) < 0.5);
  assert.equal(next.k, 0.5);
  const clamped = minimapCam(mm, size, mm.x - 500, mm.y - 500, 1);
  assert.ok(clamped.x < 0 && clamped.y < 0);
});

test("camera mixing interpolates position and zoom", () => {
  const a = { x: 0, y: 10, k: 1 };
  const b = { x: 100, y: 30, k: 2 };
  assert.deepEqual(mixCam(a, b, 0), a);
  assert.deepEqual(mixCam(a, b, 1), b);
  assert.deepEqual(mixCam(a, b, 0.5), { x: 50, y: 20, k: 1.5 });
});
