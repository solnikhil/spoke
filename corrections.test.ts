import assert from "node:assert/strict";
import test from "node:test";
import { reconcileCorrections } from "./corrections.ts";
import { applyStudioPlan, emptyInsight } from "./studio.ts";
import type { Placement, StudioBoard, StudioItem, StudioPlan, StudioRequest } from "./studio.ts";
import type { Patch } from "./inference.ts";
import type { Edge } from "./model.ts";

const item = (id: string, text: string, extra: Partial<StudioItem> = {}): StudioItem => ({
  id,
  text,
  x: 0,
  y: 0,
  w: 220,
  h: 96,
  color: "#dbeafe",
  kind: "action",
  status: "accepted",
  ...extra,
});

const baseBoard = (): StudioBoard => ({
  items: [
    item("i1", "Teachers assign quizzes", {
      x: 40,
      y: 60,
      w: 220,
      h: 96,
      color: "#dbeafe",
      binding: { id: "i2", port: "right", end: "start" },
      labelPosition: { x: 4, y: 8 },
      imageId: "img-1",
    }),
    item("i2", "Students get grades", { x: 340, y: 60 }),
    item("i3", "Admin reviews reports", { x: 340, y: 200, kind: "feature", color: "#ffedd5" }),
  ],
  edges: [
    { id: "e1", from: "i1", to: "i2", label: "then", startPort: "right", endPort: "left" },
    { id: "e2", from: "i3", to: "i1", label: "supports" },
  ],
});

const requestOf = (
  text: string,
  selected: string[] = ["i1"],
  board: StudioBoard = baseBoard(),
  preview = false,
): StudioRequest => ({ board, selected, text, context: [], engine: "nexus", preview });

const planOf = (patches: Patch[] = [], layout: Placement[] = []): StudioPlan => ({
  patches,
  layout,
  insight: { ...emptyInsight(), summary: "A quiz flow for teachers." },
  confidence: 0.9,
});

const REPLACE = "replace this with teachers upload notes";

const replacementAdd = (extra: Partial<Extract<Patch, { op: "add" }>> = {}): Extract<Patch, { op: "add" }> => ({
  op: "add",
  text: "Teachers upload notes",
  ref: "n1",
  ...extra,
});

test("rewrites a replacement add into an in-place edit of the single selected item", () => {
  const board = baseBoard();
  const request = requestOf(REPLACE, ["i1"], board);
  const plan = planOf(
    [replacementAdd({ kind: "action" })],
    [{ id: "n1", x: 40, y: 360, w: 240, h: 100, color: "#dbeafe" }],
  );
  const out = reconcileCorrections(request, plan);
  assert.deepEqual(out.patches, [{ op: "edit", id: "i1", text: "Teachers upload notes", kind: "action" }]);
  assert.deepEqual(out.layout, [{ id: "i1", x: 40, y: 360, w: 240, h: 100, color: "#dbeafe" }]);
  assert.equal(out.insight, plan.insight);
  assert.equal(out.confidence, plan.confidence);

  const applied = applyStudioPlan(board, out);
  assert.equal(applied.board.items.length, 3);
  assert.equal(applied.board.items.some((entry) => entry.status === "rejected"), false);
  const edited = applied.board.items.find((entry) => entry.id === "i1");
  assert.ok(edited);
  assert.equal(edited.text, "Teachers upload notes");
  assert.equal(edited.x, 40);
  assert.equal(edited.y, 360);
  assert.equal(edited.w, 240);
  assert.equal(edited.h, 100);
  assert.equal(edited.kind, "action");
  assert.equal(edited.status, "accepted");
  assert.deepEqual(edited.binding, { id: "i2", port: "right", end: "start" });
  assert.deepEqual(edited.labelPosition, { x: 4, y: 8 });
  assert.equal(edited.imageId, "img-1");
  assert.deepEqual(applied.board.edges, board.edges);
  assert.equal(applied.insight.summary, "A quiz flow for teachers.");
});

test("drops retire patches aimed at the selected item and keeps it live with its links", () => {
  for (const retire of [{ op: "reject", id: "i1" }, { op: "defer", id: "i1" }] as Patch[]) {
    const board = baseBoard();
    const plan = planOf([retire, replacementAdd()]);
    const out = reconcileCorrections(requestOf(REPLACE, ["i1"], board), plan);
    assert.deepEqual(out.patches, [{ op: "edit", id: "i1", text: "Teachers upload notes" }]);
    const applied = applyStudioPlan(board, out);
    const edited = applied.board.items.find((entry) => entry.id === "i1");
    assert.equal(edited?.status, "accepted");
    assert.equal(edited?.text, "Teachers upload notes");
    assert.deepEqual(applied.board.edges, board.edges);
    assert.equal(applied.board.items.length, 3);
  }
});

test("rewrites replacement adds placed after a retire patch and keeps non-destructive kind and status", () => {
  const out = reconcileCorrections(
    requestOf(REPLACE),
    planOf([{ op: "reject", id: "i1" }, replacementAdd({ kind: "feature", status: "proposed" })]),
  );
  assert.deepEqual(out.patches, [{ op: "edit", id: "i1", text: "Teachers upload notes", kind: "feature", status: "proposed" }]);
});

test("remaps ref-based connections to the selected id and never turns ref disconnects into link deletion", () => {
  const board = baseBoard();
  board.items.push(item("i4", "Parents view progress", { x: 640, y: 60 }));
  const plan = planOf([
    replacementAdd(),
    { op: "connect", from: "n1", to: "i4", label: "notifies" },
    { op: "connect", from: "n1", to: "i1" },
    { op: "disconnect", from: "n1" },
    { op: "disconnect", from: "i2", to: "i3" },
  ]);
  const out = reconcileCorrections(requestOf(REPLACE, ["i1"], board), plan);
  assert.deepEqual(out.patches, [
    { op: "edit", id: "i1", text: "Teachers upload notes" },
    { op: "connect", from: "i1", to: "i4", label: "notifies" },
    { op: "disconnect", from: "i2", to: "i3" },
  ]);
  const applied = applyStudioPlan(board, out);
  const ids = applied.board.edges.map((edge) => `${edge.from}->${edge.to}`);
  assert.ok(ids.includes("i1->i2"));
  assert.ok(ids.includes("i3->i1"));
  assert.ok(ids.includes("i1->i4"));
  assert.equal(applied.board.edges.length, 3);
  assert.equal(ids.includes("i1->i1"), false);
});

test("keeps a direct disconnect of the selected item and keeps questions about other existing items", () => {
  const board = baseBoard();
  const plan = planOf([
    replacementAdd(),
    { op: "disconnect", from: "i1", to: "i2" },
    { op: "question", id: "i2", text: "How are grades stored?" },
  ]);
  const out = reconcileCorrections(requestOf(REPLACE, ["i1"], board), plan);
  assert.deepEqual(out.patches, [
    { op: "edit", id: "i1", text: "Teachers upload notes" },
    { op: "disconnect", from: "i1", to: "i2" },
    { op: "question", id: "i2", text: "How are grades stored?" },
  ]);
});

test("remaps layout references to the selected id and merges them deterministically", () => {
  const plan = planOf(
    [replacementAdd()],
    [
      { id: "i2", color: "#dcfce7" },
      { id: "n1", x: 40, y: 360 },
      { id: "i1", w: 240, color: "#ffedd5" },
      { id: "n1", h: 120 },
    ],
  );
  const out = reconcileCorrections(requestOf(REPLACE), plan);
  assert.deepEqual(out.layout, [
    { id: "i2", color: "#dcfce7" },
    { id: "i1", x: 40, y: 360, w: 240, color: "#ffedd5", h: 120 },
  ]);
  const again = reconcileCorrections(requestOf(REPLACE), plan);
  assert.deepEqual(again, out);
  assert.notEqual(out.layout[1], plan.layout[1]);
});

test("does not remap layout or connects when the add ref collides with an existing id", () => {
  const board = baseBoard();
  const plan = planOf(
    [replacementAdd({ ref: "i2" }), { op: "connect", from: "i2", to: "i3" }],
    [{ id: "i2", color: "#dcfce7" }],
  );
  const out = reconcileCorrections(requestOf(REPLACE, ["i1"], board), plan);
  assert.deepEqual(out.patches, [
    { op: "edit", id: "i1", text: "Teachers upload notes" },
    { op: "connect", from: "i2", to: "i3" },
  ]);
  assert.deepEqual(out.layout, [{ id: "i2", color: "#dcfce7" }]);
});

test("leaves layouts alone when the replacement add has no ref", () => {
  const plan = planOf([{ op: "add", text: "Teachers upload notes" }], [{ id: "i2", x: 500 }]);
  const out = reconcileCorrections(requestOf(REPLACE), plan);
  assert.deepEqual(out.patches, [{ op: "edit", id: "i1", text: "Teachers upload notes" }]);
  assert.deepEqual(out.layout, [{ id: "i2", x: 500 }]);
});

test("accepts clear single-object correction phrasings", () => {
  const accepted = [
    "replace this with teachers upload notes",
    "Replace this with “Teachers upload notes.”",
    "no, wait — replace this with teachers upload notes instead",
    "actually, change this to teachers upload notes",
    "change this to say teachers upload notes",
    "change this to read teachers upload notes",
    "rename it to teachers upload notes",
    "reword this as teachers upload notes",
    "rewrite this card as teachers upload notes",
    "make this say teachers upload notes",
    "have this say teachers upload notes",
    "turn this into teachers upload notes",
    "make this into teachers upload notes",
    "swap this for teachers upload notes",
    "swap that with teachers upload notes",
    "this should say teachers upload notes",
    "this card should read teachers upload notes",
    "could you please replace the selected item with teachers upload notes",
    "oops, edit this to teachers upload notes",
    "sorry, I meant replace the one I selected with teachers upload notes",
    "no, update that node to teachers upload notes",
  ];
  for (const text of accepted) {
    const out = reconcileCorrections(requestOf(text), planOf([replacementAdd()]));
    assert.deepEqual(
      out.patches,
      [{ op: "edit", id: "i1", text: "Teachers upload notes" }],
      `expected a rewrite for: ${text}`,
    );
  }
});

test("requires the added text to match the full replacement phrase, including any conjunction", () => {
  const text = "replace this with teachers upload notes and grade them";
  const full = planOf([replacementAdd({ text: "Teachers upload notes and grade them" })]);
  assert.deepEqual(reconcileCorrections(requestOf(text), full).patches, [
    { op: "edit", id: "i1", text: "Teachers upload notes and grade them" },
  ]);
  const partial = planOf([replacementAdd()]);
  assert.equal(reconcileCorrections(requestOf(text), partial), partial);
});

test("accepts an explicit object name only when it uniquely names the selected item", () => {
  const named = reconcileCorrections(
    requestOf("replace teachers assign quizzes with teachers upload notes"),
    planOf([replacementAdd()]),
  );
  assert.deepEqual(named.patches, [{ op: "edit", id: "i1", text: "Teachers upload notes" }]);

  const otherName = reconcileCorrections(
    requestOf("replace the admin reviews reports card with teachers upload notes"),
    planOf([replacementAdd()]),
  );
  assert.equal(otherName.patches[0].op, "add");

  const duplicateBoard: StudioBoard = {
    items: [...baseBoard().items, item("i4", "Teachers assign quizzes", { x: 40, y: 300 })],
    edges: baseBoard().edges,
  };
  const duplicated = reconcileCorrections(
    requestOf("replace teachers assign quizzes with teachers upload notes", ["i1"], duplicateBoard),
    planOf([replacementAdd()]),
  );
  assert.equal(duplicated.patches[0].op, "add");

  const demonstrative = reconcileCorrections(
    requestOf(REPLACE, ["i1"], duplicateBoard),
    planOf([replacementAdd()]),
  );
  assert.deepEqual(demonstrative.patches, [{ op: "edit", id: "i1", text: "Teachers upload notes" }]);
});

test("ignores additive, negated, ambiguous, unrelated and question-like requests", () => {
  const rejected = [
    "add a new card teachers upload notes",
    "add teachers upload notes",
    "also replace this with teachers upload notes",
    "and also replace this with teachers upload notes",
    "replace this with teachers upload notes as well",
    "replace this with teachers upload notes too",
    "replace this with teachers upload notes also",
    "replace this with teachers upload notes and add another card",
    "replace this with teachers upload notes and create a follow-up",
    "replace this with teachers upload notes and remove the old card",
    "replace this with teachers upload notes and keep the old one",
    "replace this with teachers upload notes, not teachers assign quizzes",
    "replace this with teachers upload notes without changing the links",
    "replace this with another card that says teachers upload notes",
    "don't replace this with teachers upload notes",
    "do not change this to teachers upload notes",
    "never replace this with teachers upload notes",
    "no, don't change this",
    "leave this alone",
    "maybe replace this with teachers upload notes",
    "perhaps rename this to teachers upload notes",
    "what if we replace this with teachers upload notes",
    "should I replace this with teachers upload notes?",
    "consider replacing this with teachers upload notes",
    "replace these with teachers upload notes",
    "replace them with teachers upload notes",
    "replace those with teachers upload notes",
    "replace both with teachers upload notes",
    "replace this and that with teachers upload notes",
    "replace all of them with teachers upload notes",
    "rename the cards to teachers upload notes",
    "teachers upload notes",
    "",
    "   ",
    "replace this with it",
    "replace this with that one",
    "replace this with teachers upload notes?",
  ];
  for (const text of rejected) {
    const plan = planOf([replacementAdd()]);
    const out = reconcileCorrections(requestOf(text), plan);
    assert.equal(out, plan, `expected no rewrite for: ${text}`);
  }
});

test("requires exactly one explicitly selected live item", () => {
  const plan = planOf([replacementAdd()]);
  assert.equal(reconcileCorrections(requestOf(REPLACE, []), plan), plan);
  assert.equal(reconcileCorrections(requestOf(REPLACE, ["i1", "i2"]), plan), plan);
  assert.equal(reconcileCorrections(requestOf(REPLACE, ["i1", "missing"]), plan), plan);
  assert.equal(reconcileCorrections(requestOf(REPLACE, ["missing"]), plan), plan);

  const withRejected: StudioBoard = {
    items: [...baseBoard().items, item("i4", "Old draft", { status: "rejected", color: "#e5e7eb" })],
    edges: baseBoard().edges,
  };
  assert.equal(reconcileCorrections(requestOf(REPLACE, ["i4"], withRejected), plan), plan);
});

test("preserves the group of the selected item when it belongs to one", () => {
  const board: StudioBoard = {
    items: [
      item("i1", "Teachers assign quizzes", { group: "g1" }),
      item("i2", "Students get grades", { x: 340, group: "g1" }),
    ],
    edges: [{ id: "e1", from: "i1", to: "i2" }],
  };
  const out = reconcileCorrections(requestOf(REPLACE, ["i1"], board), planOf([replacementAdd({ group: "g2" })]));
  assert.deepEqual(out.patches, [{ op: "edit", id: "i1", text: "Teachers upload notes" }]);
  const applied = applyStudioPlan(board, out);
  assert.equal(applied.board.items.find((entry) => entry.id === "i1")?.group, "g1");
  assert.equal(applied.board.items.length, 2);
  assert.deepEqual(applied.board.edges, board.edges);
});

test("leaves plans that already edit, supersede or omit the replacement untouched", () => {
  const request = requestOf(REPLACE);
  const editPlan = planOf([{ op: "edit", id: "i1", text: "Teachers upload notes" }]);
  assert.equal(reconcileCorrections(request, editPlan), editPlan);
  const supersedePlan = planOf([{ op: "supersede", id: "i1", text: "Teachers upload notes" }]);
  assert.equal(reconcileCorrections(request, supersedePlan), supersedePlan);
  const empty = planOf([]);
  assert.equal(reconcileCorrections(request, empty), empty);
  const both = planOf([
    { op: "edit", id: "i1", text: "Teachers upload notes" },
    replacementAdd(),
  ]);
  assert.equal(reconcileCorrections(request, both), both);
  const kindOnly = planOf([{ op: "edit", id: "i1", kind: "feature" }, replacementAdd()]);
  assert.equal(reconcileCorrections(request, kindOnly), kindOnly);
});

test("leaves plans whose added text does not match the requested replacement untouched", () => {
  const mismatch = planOf([replacementAdd({ text: "Teachers assign homework" })]);
  assert.equal(reconcileCorrections(requestOf(REPLACE), mismatch), mismatch);
  const twoAdds = planOf([replacementAdd(), { op: "add", text: "Admin reviews reports", ref: "n2" }]);
  assert.equal(reconcileCorrections(requestOf(REPLACE), twoAdds), twoAdds);
  const extraQuestion = planOf([replacementAdd(), { op: "question", text: "Who grades?" }]);
  assert.equal(reconcileCorrections(requestOf(REPLACE), extraQuestion), extraQuestion);
  const special = planOf([replacementAdd(), { op: "decision", ref: "n1", text: "Ship it" }]);
  assert.equal(reconcileCorrections(requestOf(REPLACE), special), special);
  const targetSelected = planOf([replacementAdd(), { op: "decision", id: "i1" }]);
  assert.equal(reconcileCorrections(requestOf(REPLACE), targetSelected), targetSelected);
});

test("leaves plans with destructive, structural or unrelated companions untouched", () => {
  const cases: Patch[][] = [
    [replacementAdd(), { op: "reject", id: "i2" }],
    [replacementAdd(), { op: "defer", id: "i2" }],
    [replacementAdd(), { op: "edit", id: "i2", text: "Students see grades" }],
    [replacementAdd(), { op: "supersede", id: "i2", text: "Students view grades" }],
    [replacementAdd(), { op: "group", ids: ["n1", "i2"] }],
    [replacementAdd(), { op: "group", ids: ["i1", "i2"] }],
    [replacementAdd({ status: "rejected" })],
    [replacementAdd({ status: "deferred" })],
    [{ op: "reject", id: "i2" }],
    [{ op: "explode" } as unknown as Patch, replacementAdd()],
  ];
  for (const patches of cases) {
    const plan = planOf(patches);
    assert.equal(
      reconcileCorrections(requestOf(REPLACE), plan),
      plan,
      `expected no rewrite for: ${JSON.stringify(patches)}`,
    );
  }
});

test("keeps the selected item live when the replacement repeats its current text", () => {
  const board = baseBoard();
  const plan = planOf([{ op: "reject", id: "i1" }, replacementAdd({ text: "Teachers assign quizzes" })]);
  const out = reconcileCorrections(requestOf("replace this with teachers assign quizzes", ["i1"], board), plan);
  assert.deepEqual(out.patches, [{ op: "edit", id: "i1", text: "Teachers assign quizzes" }]);
  const applied = applyStudioPlan(board, out);
  assert.equal(applied.board.items.find((entry) => entry.id === "i1")?.status, "accepted");
  assert.equal(applied.board.items.some((entry) => entry.status === "rejected"), false);
  assert.deepEqual(applied.board.edges, board.edges);
});

test("is pure, deterministic and idempotent", () => {
  const board = baseBoard();
  const request = requestOf(REPLACE, ["i1"], board);
  const plan = planOf(
    [
      replacementAdd({ kind: "feature" }),
      { op: "reject", id: "i1" },
      { op: "connect", from: "n1", to: "i3", label: "notifies" },
    ],
    [
      { id: "n1", x: 40, y: 360, w: 240, h: 100, visual: { shape: "card", lines: ["Upload notes"] } },
      { id: "i1", color: "#ffedd5" },
    ],
  );
  const snapshot = JSON.stringify({ request, plan });
  const first = reconcileCorrections(request, plan);
  const second = reconcileCorrections(request, plan);
  assert.deepEqual(first, second);
  assert.notEqual(first, plan);
  assert.notEqual(first.patches, plan.patches);
  assert.notEqual(first.layout, plan.layout);
  assert.equal(JSON.stringify({ request, plan }), snapshot);
  const third = reconcileCorrections(request, first);
  assert.equal(third, first);
  assert.deepEqual(first.patches, [
    { op: "edit", id: "i1", text: "Teachers upload notes", kind: "feature" },
    { op: "connect", from: "i1", to: "i3", label: "notifies" },
  ]);
  assert.deepEqual(first.layout, [
    { id: "i1", x: 40, y: 360, w: 240, h: 100, color: "#ffedd5", visual: { shape: "card", lines: ["Upload notes"] } },
  ]);
});

test("handles an edge-less board and preview requests", () => {
  const board: StudioBoard = { items: [item("i1", "Teachers assign quizzes")], edges: [] as Edge[] };
  const out = reconcileCorrections(requestOf(REPLACE, ["i1"], board, true), planOf([replacementAdd()]));
  assert.deepEqual(out.patches, [{ op: "edit", id: "i1", text: "Teachers upload notes" }]);
  const applied = applyStudioPlan(board, out, { preview: true });
  assert.equal(applied.board.items.length, 1);
  assert.equal(applied.board.items[0].text, "Teachers upload notes");
});
