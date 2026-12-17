import assert from "node:assert/strict";
import test from "node:test";
import { settleLayout } from "./spatialLayout.ts";
import type { Board, Edge, Item } from "./model.ts";

const MARGIN = 16;

const item = (id: string, x: number, y: number, w = 220, h = 96, extra: Partial<Item> = {}): Item => ({
  id,
  text: `Node ${id}`,
  x,
  y,
  w,
  h,
  color: "#dbeafe",
  kind: "action",
  status: "accepted",
  ...extra,
});

const board = (items: Item[], edges: Edge[] = []): Board => ({ items, edges });

test("a new screen flow leaves space for labels and routes shortcuts around skipped screens", () => {
  const row = board(["a", "b", "c"].map((id, i) => item(id, i * 250, 0, 220, 120, { visual: { shape: "screen" } })), [
    { id: "first", from: "a", to: "b", label: "Start checkout" },
    { id: "skip", from: "a", to: "c", label: "Already signed in" },
  ]);
  const result = settleLayout(board([]), row);
  assert.ok(result.items[1].x - result.items[0].w >= 140);
  assert.equal(result.edges[1].startPort, "top");
  assert.equal(result.edges[1].endPort, "top");
  assert.deepEqual(settleLayout(row, row), row);
  assert.equal(row.items[1].x, 250);
});

const collides = (a: Item, b: Item): boolean =>
  a.x < b.x + b.w + MARGIN && b.x < a.x + a.w + MARGIN && a.y < b.y + b.h + MARGIN && b.y < a.y + a.h + MARGIN;

const assertClear = (result: Board, involved: Set<string>): void => {
  for (let i = 0; i < result.items.length; i++) {
    for (let j = i + 1; j < result.items.length; j++) {
      const a = result.items[i];
      const b = result.items[j];
      if (!involved.has(a.id) && !involved.has(b.id)) continue;
      assert.equal(collides(a, b), false, `${a.id} collides with ${b.id}`);
    }
  }
};

const snapshot = (items: Item[]): Item[] => items.map((entry) => ({ ...entry }));

const freshIds = (before: Board, after: Board): Set<string> => {
  const prior = new Set(before.items.map((entry) => entry.id));
  return new Set(after.items.filter((entry) => !prior.has(entry.id)).map((entry) => entry.id));
};

test("returns the same board when there are no new items", () => {
  const before = board([item("a", 0, 0), item("b", 400, 0)]);
  const after = board([item("a", 0, 0), item("b", 400, 0)]);
  assert.equal(settleLayout(before, after), after);
});

test("returns the same board when new items are already clear", () => {
  const before = board([item("a", 0, 0)]);
  const after = board([item("a", 0, 0), item("n1", 400, 0), item("n2", 400, 200)]);
  assert.equal(settleLayout(before, after), after);
});

test("relocates a new item that overlaps an existing item and leaves the existing item alone", () => {
  const existing = item("a", 100, 100, 240, 120, { visual: { shape: "screen", lines: ["Email"] }, imageId: "img-1" });
  const before = board([existing]);
  const after = board([item("a", 100, 100, 240, 120, { visual: { shape: "screen", lines: ["Email"] }, imageId: "img-1" }), item("n1", 140, 120)]);
  const frozen = snapshot(after.items.filter((entry) => entry.id === "a"));
  const result = settleLayout(before, after);
  assert.notEqual(result, after);
  const placed = result.items.find((entry) => entry.id === "n1");
  const kept = result.items.find((entry) => entry.id === "a");
  assert.ok(placed && kept);
  assert.deepEqual(snapshot([kept]), frozen);
  assert.equal(collides(placed, kept), false);
  assert.ok(Math.abs(placed.x) <= 20000 && Math.abs(placed.y) <= 20000);
  assertClear(result, new Set(["n1"]));
});

test("never moves existing items that overlap each other", () => {
  const messy = [item("a", 0, 0, 220, 96), item("b", 40, 20, 220, 96), item("c", 80, 40, 220, 96)];
  const before = board(messy);
  const after = board([...messy.map((entry) => ({ ...entry })), item("n1", 60, 30)]);
  const frozen = snapshot(after.items.filter((entry) => entry.id !== "n1"));
  const result = settleLayout(before, after);
  assert.deepEqual(snapshot(result.items.filter((entry) => entry.id !== "n1")), frozen);
  assertClear(result, new Set(["n1"]));
});

test("keeps the first of two overlapping new items and moves only the later one", () => {
  const before = board([item("a", 0, 0)]);
  const after = board([item("a", 0, 0), item("n1", 500, 0), item("n2", 520, 10), item("n3", 540, 20)]);
  const result = settleLayout(before, after);
  const n1 = result.items.find((entry) => entry.id === "n1");
  const n2 = result.items.find((entry) => entry.id === "n2");
  const n3 = result.items.find((entry) => entry.id === "n3");
  assert.ok(n1 && n2 && n3);
  assert.equal(n1.x, 500);
  assert.equal(n1.y, 0);
  assert.equal(n1, after.items[1]);
  assertClear(result, new Set(["n1", "n2", "n3"]));
  assert.deepEqual(snapshot(result.items.filter((entry) => entry.id === "a")), snapshot([item("a", 0, 0)]));
});

test("moving a conflicting new item does not disturb a valid new item near the target area", () => {
  const before = board([item("a", 0, 0, 220, 96)]);
  const valid = item("n1", 400, 0, 220, 96);
  const after = board([item("a", 0, 0, 220, 96), valid, item("n2", 100, 10, 220, 96)]);
  const result = settleLayout(before, after);
  assert.equal(result.items[1], valid);
  assertClear(result, freshIds(before, result));
});

test("settles a set of new items on an empty board", () => {
  const before = board([]);
  const after = board([item("n1", 0, 0), item("n2", 0, 0), item("n3", 0, 0), item("n4", 10, 5)]);
  const result = settleLayout(before, after);
  assert.equal(result.items[0].x, 0);
  assert.equal(result.items[0].y, 0);
  assertClear(result, new Set(["n1", "n2", "n3", "n4"]));
});

test("preserves every non-position field on moved items and board metadata", () => {
  const before = board([item("a", 0, 0)]);
  const edge: Edge = { id: "e1", from: "a", to: "n1", label: "feeds" };
  const rich = item("n1", 20, 20, 300, 180, {
    text: "Checkout screen",
    color: "#ffedd5",
    kind: "feature",
    status: "proposed",
    group: "g1",
    imageId: "img-9",
    labelPosition: { x: 12, y: 8 },
    visual: { shape: "screen", icon: "credit-card", lines: ["Cart", "Pay"], paths: [[0, 0, 50, 50]] },
  });
  const after: Board = { items: [item("a", 0, 0), rich], edges: [edge], insight: { summary: "s", decisions: ["d"], questions: [], considerations: ["c"] } };
  const result = settleLayout(before, after);
  const moved = result.items[1];
  assert.notEqual(moved, rich);
  assert.deepEqual({ ...moved, x: rich.x, y: rich.y }, rich);
  assert.ok(moved.x !== rich.x || moved.y !== rich.y);
  assert.equal(result.edges, after.edges);
  assert.deepEqual(result.insight, after.insight);
});

test("does not mutate either input board", () => {
  const before = board([item("a", 0, 0)]);
  const after = board([item("a", 0, 0), item("n1", 10, 10), item("n2", 15, 15)]);
  const beforeCopy = JSON.stringify(before);
  const afterCopy = JSON.stringify(after);
  settleLayout(before, after);
  assert.equal(JSON.stringify(before), beforeCopy);
  assert.equal(JSON.stringify(after), afterCopy);
});

test("is deterministic and idempotent", () => {
  const before = board([item("a", 0, 0), item("b", 300, 0), item("c", 0, 140)]);
  const build = (): Board => board([item("a", 0, 0), item("b", 300, 0), item("c", 0, 140), item("n1", 20, 20), item("n2", 30, 30), item("n3", 320, 10)]);
  const first = settleLayout(before, build());
  const second = settleLayout(before, build());
  assert.deepEqual(first, second);
  assert.equal(settleLayout(before, first), first);
  assert.equal(settleLayout(first, first), first);
});

test("places new items into a fully packed dense board without touching existing items", () => {
  const cols = 40;
  const rows = 20;
  const w = 220;
  const h = 96;
  const stepX = w + MARGIN;
  const stepY = h + MARGIN;
  const existing: Item[] = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) existing.push(item(`e${row}-${col}`, col * stepX, row * stepY, w, h));
  }
  assert.equal(existing.length, 800);
  const before = board(existing.map((entry) => ({ ...entry })));
  const fresh: Item[] = [];
  for (let index = 0; index < 32; index++) fresh.push(item(`n${index}`, 10 * stepX + 5, 10 * stepY + 5, 180 + (index % 4) * 20, 90));
  const after = board([...existing.map((entry) => ({ ...entry })), ...fresh]);
  const frozen = snapshot(existing);
  const started = performance.now();
  const result = settleLayout(before, after);
  const elapsed = performance.now() - started;
  assert.deepEqual(snapshot(result.items.slice(0, 800)), frozen);
  assertClear(result, freshIds(before, result));
  for (const entry of result.items.slice(800)) {
    assert.ok(Number.isFinite(entry.x) && Number.isFinite(entry.y));
    assert.ok(Math.abs(entry.x) <= 20000 && Math.abs(entry.y) <= 20000);
  }
  assert.ok(elapsed < 4000, `settling dense board took ${elapsed}ms`);
  assert.deepEqual(settleLayout(before, after), result);
});

test("handles new items far outside the existing bounds and negative coordinates", () => {
  const before = board([item("a", -4000, -3000), item("b", -3700, -3000)]);
  const after = board([item("a", -4000, -3000), item("b", -3700, -3000), item("n1", -3990, -2990), item("n2", -3980, -2980, 420, 300)]);
  const result = settleLayout(before, after);
  assert.deepEqual(snapshot(result.items.slice(0, 2)), snapshot(after.items.slice(0, 2)));
  assertClear(result, freshIds(before, result));
  for (const entry of result.items.slice(2)) {
    assert.ok(Math.abs(entry.x) <= 20000 && Math.abs(entry.y) <= 20000);
  }
});

test("settles a new item dropped into the middle of a dense cluster of tall and wide nodes", () => {
  const existing: Item[] = [];
  let id = 0;
  for (let col = 0; col < 6; col++) {
    for (let row = 0; row < 6; row++) {
      const w = col % 2 === 0 ? 420 : 180;
      const h = row % 2 === 0 ? 300 : 110;
      existing.push(item(`e${id++}`, col * 440, row * 320, w, h));
    }
  }
  const before = board(existing.map((entry) => ({ ...entry })));
  const after = board([...existing.map((entry) => ({ ...entry })), item("n1", 880, 640, 320, 200), item("n2", 900, 660, 260, 150)]);
  const result = settleLayout(before, after);
  assert.deepEqual(snapshot(result.items.slice(0, existing.length)), snapshot(existing));
  assertClear(result, freshIds(before, result));
});
