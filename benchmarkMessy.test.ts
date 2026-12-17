import assert from "node:assert/strict";
import test from "node:test";
import messy from "./benchmarkMessy.ts";
import type { StudioResult } from "./studio.ts";

const turn = (texts: string[], insight: Partial<StudioResult["insight"]> = {}): StudioResult => ({
  board: { items: texts.map((text, i) => ({ id: `i${i}`, text, x: 0, y: 0, w: 220, h: 96, color: "#fff", kind: "note", status: "accepted" })), edges: [] },
  insight: { summary: "", decisions: [], questions: [], considerations: [], ...insight },
  model: "offline",
});

const good: StudioResult[] = [
  turn(["Restaurant delivery app", "Customers order food", "Courier tracking map"], { summary: "A restaurant delivery app with courier tracking." }),
  turn(["Ordering layer", "Restaurants run their own delivery", "Diners can pick up"], { summary: "Ordering layer only; no in-house couriers." }),
  turn(["Discover great local restaurants", "Ordering comes later"], { summary: "Start with discovering local restaurants.", decisions: ["Lead with restaurant discovery and defer ordering."], questions: ["When should ordering return?"] }),
];
good[2].board.items[1].status = "deferred";
const bad: StudioResult[] = [
  turn(["Um, restaurant delivery app", "Our own couriers", "You know, a tracking map"], { summary: "Um, delivery with our own fleet." }),
  turn(["Our own couriers", "Tracking map"], { summary: "Courier fleet, you know." }),
  turn(["Restaurant delivery", "Our own drivers", "Tracking"], { summary: "Delivery with our own drivers." }),
];

test("messy benchmark declares three synthetic turns with filler, correction and pivot", () => {
  assert.equal(messy.id, "messy");
  assert.equal(messy.turns.length, 3);
  assert.match(messy.turns[0], /\bum\b|\buh\b/i);
  assert.match(messy.turns[1], /scratch that|no, wait/i);
  assert.match(messy.turns[2], /pivot|discover/i);
});

test("good offline fixture passes every heuristic check", () => {
  const verdict = messy.assess(good);
  assert.equal(Object.keys(verdict).length, 7);
  for (const [name, ok] of Object.entries(verdict)) assert.equal(ok, true, name);
});

test("bad offline fixture fails the checks it should", () => {
  const verdict = messy.assess(bad);
  assert.equal(verdict.threeTurnsCompleted, true);
  assert.equal(verdict.fillerStripped, false);
  assert.equal(verdict.discoveryPivotCaptured, false);
  assert.equal(verdict.ownCourierModelDropped, false);
  assert.equal(verdict.pivotDecisionLogged, false);
  assert.equal(verdict.openQuestionsRetained, false);
});

test("a summary cannot mask active ordering or a retired discovery goal", () => {
  const final = turn(["Order food", "Discover restaurants"], good[2].insight);
  final.board.items[1].status = "rejected";
  const checks = messy.assess([good[0], good[1], final]);
  assert.equal(checks.discoveryPivotCaptured, false);
  assert.equal(checks.orderingDeferred, false);
});

test("negative constraints and future decisions do not hide active requirements", () => {
  const final = turn(["No own courier fleet", "Discovery first: ordering comes later", "Order food"]);
  final.board.items[2].status = "deferred";
  const assess = () => messy.assess([good[0], good[1], final]);
  assert.equal(assess().ownCourierModelDropped, true);
  assert.equal(assess().orderingDeferred, true);
  final.board.items[0].text += ", but hire dedicated drivers";
  final.board.items[1].text += ", build checkout now";
  assert.equal(assess().ownCourierModelDropped, false);
  assert.equal(assess().orderingDeferred, false);
});

test("incomplete runs fail completion and pivot checks", () => {
  const verdict = messy.assess(good.slice(0, 1));
  assert.equal(verdict.threeTurnsCompleted, false);
  assert.equal(verdict.discoveryPivotCaptured, false);
  assert.equal(verdict.fillerStripped, true);
});
