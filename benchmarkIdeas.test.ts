import assert from "node:assert/strict";
import test from "node:test";
import benchmark from "./benchmarkIdeas.ts";
import type { Edge, Item } from "./model.ts";
import type { StudioResult } from "./studio.ts";

const insight = { summary: "", decisions: [], questions: [], considerations: [] };
const item = (id: string, text: string, status = "proposed", extra: Partial<Item> = {}): Item => ({
  id, text, x: 0, y: 0, w: 220, h: 96, color: "#dbeafe", kind: "feature", status, ...extra,
});
const result = (items: Item[], edges: Edge[] = []): StudioResult => ({ board: { items, edges }, insight, model: "test" });

const goal = item("i1", "Keep volunteer signups for a small food bank organised", "accepted", { kind: "goal", color: "#e0e7ff" });
const problemA = item("p1", "Volunteers sign up through a noisy group chat", "accepted", { kind: "note" });
const problemB = item("p2", "Shifts get double-booked every week", "accepted", { kind: "note" });
const problemEdge: Edge = { id: "e1", from: "p1", to: "p2", label: "causes" };

const firstTurn = result([goal, problemA, problemB], [problemEdge]);

const goodApproaches = (status = "proposed"): { items: Item[]; edges: Edge[] } => ({
  items: [
    item("a1", "Shared signup sheet with shift slots", status, { group: "sheet" }),
    item("a2", "Coordinator locks each slot once filled", status, { group: "sheet" }),
    item("b1", "Automated SMS reminder bot for confirmed shifts", status),
    item("b2", "Volunteers text back to swap shifts", status),
    item("c1", "Printed roster pinned inside the pantry", status),
    item("c2", "Volunteers cross off shifts in person", status),
  ],
  edges: [
    { id: "ea", from: "a1", to: "a2", label: "then" },
    { id: "eb", from: "b1", to: "b2", label: "enables" },
    { id: "ec", from: "c1", to: "c2", label: "then" },
  ],
});
const good = (status = "proposed") => {
  const { items, edges } = goodApproaches(status);
  return result([goal, problemA, problemB, ...items], [problemEdge, ...edges]);
};

test("benchmark is the ideas benchmark with two turns", () => {
  assert.equal(benchmark.id, "ideas");
  assert.equal(benchmark.turns.length, 2);
  assert.match(benchmark.turns[0], /group chat|signups/i);
  assert.match(benchmark.turns[1], /three different ways/i);
  assert.ok(benchmark.initial?.items.length);
});

test("good fixture passes every heuristic check", () => {
  const report = benchmark.assess([firstTurn, good()]);
  assert.deepEqual(report, { proposalsAdded: true, proposalOnly: true, meaningfulDiversity: true, preservation: true });
});

test("grouped proposals without edges still count as three approaches", () => {
  const items = [
    item("a1", "Shared signup sheet with shift slots", "proposed", { group: "sheet" }),
    item("b1", "Automated SMS reminder bot for confirmed shifts", "proposed", { group: "sms" }),
    item("c1", "Printed roster pinned inside the pantry", "proposed", { group: "print" }),
  ];
  const report = benchmark.assess([firstTurn, result([goal, problemA, problemB, ...items], [problemEdge])]);
  assert.equal(report.meaningfulDiversity, true);
  assert.equal(report.proposalOnly, true);
  assert.equal(report.preservation, true);
});

test("accepted guesses fail the proposal-only check", () => {
  const report = benchmark.assess([firstTurn, good("accepted")]);
  assert.equal(report.proposalOnly, false);
  assert.equal(report.meaningfulDiversity, true);
  assert.equal(report.preservation, true);
});

test("one accepted guess among proposals fails proposal-only", () => {
  const { items, edges } = goodApproaches();
  items[2] = { ...items[2], status: "accepted" };
  const report = benchmark.assess([firstTurn, result([goal, problemA, problemB, ...items], [problemEdge, ...edges])]);
  assert.equal(report.proposalOnly, false);
});

test("three reworded copies of one idea fail meaningful diversity", () => {
  const copies = [
    item("a1", "Shared signup sheet for shifts"),
    item("a2", "A shared signup sheet for shifts"),
    item("a3", "Shared signup sheet for the shifts"),
  ];
  const report = benchmark.assess([firstTurn, result([goal, problemA, problemB, ...copies], [problemEdge])]);
  assert.equal(report.proposalOnly, true);
  assert.equal(report.meaningfulDiversity, false);
  assert.equal(report.preservation, true);
});

test("placeholder labels fail meaningful diversity", () => {
  const labels = [item("a1", "Option A"), item("a2", "Option B"), item("a3", "Option C")];
  const report = benchmark.assess([firstTurn, result([goal, problemA, problemB, ...labels], [problemEdge])]);
  assert.equal(report.meaningfulDiversity, false);
});

test("only two approaches fail meaningful diversity", () => {
  const { items, edges } = goodApproaches();
  const report = benchmark.assess([firstTurn, result([goal, problemA, problemB, ...items.slice(0, 4)], [problemEdge, ...edges.slice(0, 2)])]);
  assert.equal(report.proposalOnly, true);
  assert.equal(report.meaningfulDiversity, false);
});

test("three nodes linked into one approach count as one cluster", () => {
  const items = [
    item("a1", "Shared signup sheet with shift slots"),
    item("a2", "Coordinator locks each slot once filled"),
    item("a3", "Volunteers swap slots by text message"),
  ];
  const edges = [
    { id: "x1", from: "a1", to: "a2" },
    { id: "x2", from: "a2", to: "a3" },
  ];
  const report = benchmark.assess([firstTurn, result([goal, problemA, problemB, ...items], [problemEdge, ...edges])]);
  assert.equal(report.meaningfulDiversity, false);
});

test("rejecting or retiring an existing item fails preservation", () => {
  const { items, edges } = goodApproaches();
  const retired = [{ ...goal, status: "rejected" }, problemA, problemB, ...items];
  assert.equal(benchmark.assess([firstTurn, result(retired, [problemEdge, ...edges])]).preservation, false);
  const rejectedProblem = [goal, { ...problemA, status: "rejected" }, problemB, ...items];
  assert.equal(benchmark.assess([firstTurn, result(rejectedProblem, [problemEdge, ...edges])]).preservation, false);
  const missingGoal = [problemA, problemB, ...items];
  assert.equal(benchmark.assess([firstTurn, result(missingGoal, [problemEdge, ...edges])]).preservation, false);
});

test("rewording an existing item or dropping its edge fails preservation", () => {
  const { items, edges } = goodApproaches();
  const reworded = [goal, problemA, { ...problemB, text: "Shifts are double-booked" }, ...items];
  assert.equal(benchmark.assess([firstTurn, result(reworded, [problemEdge, ...edges])]).preservation, false);
  const unlinked = [goal, problemA, problemB, ...items];
  assert.equal(benchmark.assess([firstTurn, result(unlinked, edges)]).preservation, false);
});

test("a no-op final turn fails the proposal checks", () => {
  const report = benchmark.assess([firstTurn, firstTurn]);
  assert.deepEqual(report, { proposalsAdded: false, proposalOnly: false, meaningfulDiversity: false, preservation: true });
});

test("rejected proposals are ignored when judging the final board", () => {
  const { items, edges } = goodApproaches();
  const withRejected = [...items, item("z1", "Abandoned lottery draw for shift picks", "rejected")];
  const report = benchmark.assess([firstTurn, result([goal, problemA, problemB, ...withRejected], [problemEdge, ...edges])]);
  assert.equal(report.proposalOnly, true);
  assert.equal(report.meaningfulDiversity, true);
});

test("empty results fail every check", () => {
  assert.deepEqual(benchmark.assess([]), { proposalsAdded: false, proposalOnly: false, meaningfulDiversity: false, preservation: false });
});
