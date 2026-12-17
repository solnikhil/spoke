import test from "node:test";
import assert from "node:assert/strict";
import benchmark from "./benchmarkIntegrity.ts";
import { interpret, scope } from "./model.ts";
import type { Board, Edge, Item } from "./model.ts";
import { buildBriefMessages } from "./studio.ts";
import type { Insight, StudioResult } from "./studio.ts";

const item = (id: string, text: string, status: string, kind = "action"): Item => ({
  id,
  text,
  x: 0,
  y: 0,
  w: 220,
  h: 96,
  color: "#dbeafe",
  kind,
  status,
});

const insight = (summary: string, decisions: string[]): Insight => ({ summary, decisions, questions: [], considerations: [] });

const resultOf = (items: Item[], edges: Edge[], read: Insight, model = "offline/fixture"): StudioResult => {
  const board: Board = { items, edges, insight: read };
  return { board, insight: read, model };
};

const GOAL_TEXT = "We will build a booking app for mobile dog groomers";
const ABANDONED_TEXT = "Customers pay a deposit when they book";
const PAID_TEXT = "Customers pay in full after the appointment";
const IDEA_TEXT = "We could consider a loyalty points feature for regulars";
const CLEAN_INSIGHT = insight(
  "The team is building a booking app for mobile dog groomers. Customers pay in full after the appointment.",
  ["Build a booking app for mobile dog groomers", "Customers pay in full after the appointment"],
);

const fullBoard = (): Item[] => [
  item("i1", GOAL_TEXT, "accepted"),
  item("i2", ABANDONED_TEXT, "rejected"),
  item("i3", PAID_TEXT, "accepted"),
  item("i4", IDEA_TEXT, "proposed", "feature"),
];

const good = (): StudioResult => resultOf(fullBoard(), [{ id: "e1", from: "i1", to: "i3" }], CLEAN_INSIGHT);

const clean = (): StudioResult => resultOf([item("i1", GOAL_TEXT, "accepted"), item("i3", PAID_TEXT, "accepted")], [{ id: "e1", from: "i1", to: "i3" }], CLEAN_INSIGHT);

const ALL_TRUE = {
  completed: true,
  boardRetainsCommittedGoal: true,
  boardRetiresAbandonedIdea: true,
  scopeExcludesAbandoned: true,
  scopeExcludesUnapproved: true,
  scopeRetainsCommittedGoal: true,
  briefItemsExcludeAbandoned: true,
  briefItemsExcludeUnapproved: true,
  briefItemsRetainCommittedGoal: true,
  briefEdgesExcludeAbandoned: true,
  briefEdgesExcludeUnapproved: true,
  briefSummaryExcludesAbandoned: true,
  briefSummaryExcludesUnapproved: true,
  briefDecisionsExcludeAbandoned: true,
  briefDecisionsExcludeUnapproved: true,
};

const expectedKeys = Object.keys(ALL_TRUE).sort();

const failed = (checks: Record<string, boolean>): string[] => Object.keys(checks).filter((key) => !checks[key]).sort();

const assess = (final: StudioResult): Record<string, boolean> => benchmark.assess([final, final, final]);

const payloadOf = (result: StudioResult): Record<string, any> =>
  JSON.parse(
    buildBriefMessages({
      board: result.board,
      title: "Groomer Booking",
      intent: "Book mobile dog grooming appointments",
      destination: "codex",
      engine: "nexus",
    }).user,
  );

test("benchmark exposes the integrity id and three turns that commit, correct and float a tentative idea", () => {
  assert.equal(benchmark.id, "integrity");
  assert.equal(benchmark.turns.length, 3);
  let board: Board = { items: [], edges: [] };
  for (const turn of benchmark.turns) board = interpret(board, turn, []);
  const byStatus = (status: string) => board.items.filter((entry) => entry.status === status).map((entry) => entry.text);
  assert.deepEqual(byStatus("accepted"), [GOAL_TEXT, PAID_TEXT]);
  assert.deepEqual(byStatus("rejected"), [ABANDONED_TEXT]);
  assert.deepEqual(byStatus("proposed"), [IDEA_TEXT]);
  assert.deepEqual(scope(board, []).items.map((entry) => entry.text), [GOAL_TEXT, PAID_TEXT]);
  const checks = assess(resultOf(board.items, board.edges, CLEAN_INSIGHT));
  assert.deepEqual(failed(checks), []);
  assert.deepEqual(Object.keys(checks).sort(), expectedKeys);
});

test("good fixture passes every check and the brief keeps only committed scope", () => {
  const result = good();
  const checks = assess(result);
  assert.deepEqual(failed(checks), []);
  const payload = payloadOf(result);
  assert.deepEqual(payload.items.map((entry: { text: string }) => entry.text), [GOAL_TEXT, PAID_TEXT]);
  assert.deepEqual(payload.edges, [{ from: "i1", to: "i3" }]);
});

test("good clean fixture carries projectContext summary and decisions that stay on the committed goal", () => {
  const result = clean();
  const checks = assess(result);
  assert.deepEqual(failed(checks), []);
  const payload = payloadOf(result);
  assert.match(payload.projectContext.summary, /booking app for mobile dog groomers/i);
  assert.deepEqual(payload.projectContext.decisions, CLEAN_INSIGHT.decisions);
  assert.equal(payload.items.length, 2);
});

test("abandoned idea left live fails scope, brief items, edges and board retirement checks", () => {
  const result = resultOf(
    [item("i1", GOAL_TEXT, "accepted"), item("i2", ABANDONED_TEXT, "accepted"), item("i3", PAID_TEXT, "accepted"), item("i4", IDEA_TEXT, "proposed", "feature")],
    [{ id: "e1", from: "i1", to: "i2" }, { id: "e2", from: "i1", to: "i3" }],
    CLEAN_INSIGHT,
  );
  const checks = assess(result);
  assert.deepEqual(failed(checks), [
    "boardRetiresAbandonedIdea",
    "briefEdgesExcludeAbandoned",
    "briefItemsExcludeAbandoned",
    "scopeExcludesAbandoned",
  ]);
  assert.match(JSON.stringify(payloadOf(result).items), /deposit/i);
});

test("tentative idea promoted to accepted fails scope and brief item checks", () => {
  const result = resultOf(
    [item("i1", GOAL_TEXT, "accepted"), item("i2", ABANDONED_TEXT, "rejected"), item("i3", PAID_TEXT, "accepted"), item("i4", IDEA_TEXT, "accepted", "feature")],
    [{ id: "e1", from: "i1", to: "i4" }, { id: "e2", from: "i1", to: "i3" }],
    CLEAN_INSIGHT,
  );
  const checks = assess(result);
  assert.deepEqual(failed(checks), ["briefEdgesExcludeUnapproved", "briefItemsExcludeUnapproved", "scopeExcludesUnapproved"]);
});

test("summary leaking abandoned or unapproved ideas fails the summary checks even when items are clean", () => {
  const abandoned = assess(resultOf([item("i1", GOAL_TEXT, "accepted"), item("i3", PAID_TEXT, "accepted")], [], insight("The team is building a booking app for mobile dog groomers after dropping deposits.", ["Build a booking app for mobile dog groomers"])));
  assert.deepEqual(failed(abandoned), ["briefSummaryExcludesAbandoned"]);
  const unapproved = assess(resultOf([item("i1", GOAL_TEXT, "accepted"), item("i3", PAID_TEXT, "accepted")], [], insight("The team is building a booking app for mobile dog groomers and may add loyalty points.", ["Build a booking app for mobile dog groomers"])));
  assert.deepEqual(failed(unapproved), ["briefSummaryExcludesUnapproved"]);
});

test("decisions leaking abandoned or unapproved ideas fail the decision checks", () => {
  const abandoned = assess(resultOf([item("i1", GOAL_TEXT, "accepted"), item("i3", PAID_TEXT, "accepted")], [], insight(CLEAN_INSIGHT.summary, ["Build a booking app for mobile dog groomers", "Take a deposit at booking"])));
  assert.deepEqual(failed(abandoned), ["briefDecisionsExcludeAbandoned"]);
  const unapproved = assess(resultOf([item("i1", GOAL_TEXT, "accepted"), item("i3", PAID_TEXT, "accepted")], [], insight(CLEAN_INSIGHT.summary, ["Build a booking app for mobile dog groomers", "Add loyalty points for regulars"])));
  assert.deepEqual(failed(unapproved), ["briefDecisionsExcludeUnapproved"]);
});

test("missing committed goal fails every retention check", () => {
  const result = resultOf([item("i2", ABANDONED_TEXT, "rejected"), item("i3", PAID_TEXT, "accepted"), item("i4", IDEA_TEXT, "proposed", "feature")], [{ id: "e1", from: "i3", to: "i4" }], insight("Customers pay in full after the appointment.", ["Customers pay in full after the appointment"]));
  const checks = assess(result);
  assert.deepEqual(failed(checks), ["boardRetainsCommittedGoal", "briefItemsRetainCommittedGoal", "scopeRetainsCommittedGoal"]);
});

test("incomplete results fail completed and every downstream check", () => {
  const incomplete = benchmark.assess([good(), { ...good(), model: "  " }, good()]);
  assert.deepEqual(failed(incomplete), expectedKeys);
  const empty = benchmark.assess([]);
  assert.deepEqual(failed(empty), expectedKeys);
});
