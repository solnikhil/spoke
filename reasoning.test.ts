import assert from "node:assert/strict";
import test from "node:test";
import { interpret } from "./model.ts";
import type { Board, Edge, Item } from "./model.ts";
import { decisionSources, linkDecision, readMemory, recallContext } from "./projectMemory.ts";
import {
  LOW_CONFIDENCE,
  LOW_CONFIDENCE_CLARIFICATION,
  STUDIO_SYSTEM,
  applyStudioPlan,
  emptyInsight,
  parseStudioPlan,
} from "./studio.ts";
import type { Insight, StudioBoard, StudioItem, StudioPlan } from "./studio.ts";

const empty: Board = { items: [], edges: [] };

const say = (board: Board, speech: string, selected: string[] = []): Board => interpret(board, speech, selected);

const studioItem = (id: string, text: string, extra: Partial<StudioItem> = {}): StudioItem => ({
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

const studioBoard = (items: StudioItem[], edges: Edge[] = [], insight?: Insight): StudioBoard => {
  const board: StudioBoard = { items, edges };
  if (insight) board.insight = insight;
  return board;
};

const plan = (partial: Partial<StudioPlan> = {}): StudioPlan => ({
  patches: [],
  layout: [],
  insight: emptyInsight(),
  confidence: 0.9,
  ...partial,
});

const card = (id: string, text: string, extra: Partial<Item> = {}): Item => ({
  id,
  kind: "decision",
  status: "accepted",
  text,
  color: "#fff",
  x: 0,
  y: 0,
  w: 200,
  h: 80,
  ...extra,
});

type Turn = { id: string; text: string; changed: boolean; pending?: boolean };
const turn = (id: string, text: string, extra: Partial<Turn> = {}): Turn => ({ id, text, changed: true, ...extra });

test("local interpreter collapses a reordered restatement instead of adding a duplicate", () => {
  const board = say(empty, "Students upload notes.");
  assert.equal(say(board, "Notes are uploaded by students."), board);
  const quiz = say(empty, "Teachers assign quizzes.");
  assert.equal(say(quiz, "Quizzes are assigned by teachers."), quiz);
  assert.equal(say(quiz, "Teachers assign quizzes."), quiz);
});

test("local interpreter resolves a contradiction in place so the newest statement wins", () => {
  const board = say(empty, "Notes are public.");
  assert.equal(board.items.length, 1);
  assert.equal(board.items[0].kind, "note");
  const next = say(board, "Notes must not be public.");
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].id, board.items[0].id);
  assert.equal(next.items[0].text, "Notes must not be public");
  assert.equal(next.items[0].kind, "constraint");
  assert.equal(next.items[0].status, "accepted");
  assert.equal(next.items[0].color, "#fee2e2");

  const constraint = say(empty, "We must not store raw audio.");
  assert.equal(constraint.items[0].kind, "constraint");
  const reversed = say(constraint, "We must store raw audio.");
  assert.equal(reversed.items.length, 1);
  assert.equal(reversed.items[0].text, "We must store raw audio");
  assert.equal(reversed.items[0].status, "accepted");
  assert.equal(say(reversed, "We must not store raw audio.").items[0].text, "We must not store raw audio");
});

test("a tentative restatement never downgrades an approved thought", () => {
  const board = say(empty, "Students upload notes.");
  const tentative = say(board, "Students might upload notes.");
  assert.equal(tentative, board);
  assert.equal(board.items.length, 1);
  assert.equal(board.items[0].status, "accepted");
  const detailed = say(board, "Students might upload notes as PDF files.");
  assert.equal(detailed, board);
});

test("an affirmative restatement promotes a proposed thought without duplicating it", () => {
  const board = say(empty, "We could add a leaderboard.");
  assert.equal(board.items[0].status, "proposed");
  assert.equal(board.items[0].kind, "feature");
  const next = say(board, "Add a leaderboard.");
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].id, board.items[0].id);
  assert.equal(next.items[0].text, "Add a leaderboard");
  assert.equal(next.items[0].status, "accepted");
  assert.equal(next.items[0].kind, "feature");
});

test("incremental detail refines the existing thought in place across turns", () => {
  const first = say(empty, "Students upload notes.");
  const id = first.items[0].id;
  const second = say(first, "Students upload notes as PDF files.");
  assert.equal(second.items.length, 1);
  assert.equal(second.items[0].id, id);
  assert.equal(second.items[0].text, "Students upload notes as PDF files");
  assert.equal(second.items[0].status, "accepted");
  const third = say(second, "Students upload notes as PDF files up to 10 MB.");
  assert.equal(third.items.length, 1);
  assert.equal(third.items[0].id, id);
  assert.equal(third.items[0].text, "Students upload notes as PDF files up to 10 MB");
});

test("a declarative answer resolves an open question on the board", () => {
  const board = say(empty, "Should sharing be optional?");
  assert.equal(board.items[0].kind, "question");
  assert.equal(board.items[0].status, "open");
  const next = say(board, "Sharing is optional.");
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].id, board.items[0].id);
  assert.equal(next.items[0].text, "Sharing is optional");
  assert.equal(next.items[0].status, "accepted");
  assert.equal(next.items[0].kind, "note");
});

test("a question about an existing thought stays a separate open question", () => {
  const board = say(empty, "Students upload notes.");
  const next = say(board, "Do students upload notes?");
  assert.equal(next.items.length, 2);
  assert.equal(next.items[1].kind, "question");
  assert.equal(next.items[1].status, "open");
  assert.equal(next.items[0].status, "accepted");
});

test("rejected thoughts are not revived by a later restatement", () => {
  const board = say(empty, "Students upload notes. No students.");
  const live = board.items.filter((item) => item.status !== "rejected");
  assert.equal(live.length, 0);
  const next = say(board, "Students upload notes.");
  assert.equal(next.items.filter((item) => item.status !== "rejected").length, 1);
  assert.notEqual(next.items[next.items.length - 1].id, board.items[0].id);
});

test("studio plans merge a restated add into the existing node and keep its refs pointing at it", () => {
  const board = studioBoard([
    studioItem("i1", "Students upload notes", { x: 40, y: 60 }),
    studioItem("i2", "Teachers review notes", { x: 340, y: 60 }),
  ]);
  const result = applyStudioPlan(
    board,
    plan({
      patches: [
        { op: "add", text: "Notes are uploaded by students", ref: "n1" },
        { op: "connect", from: "n1", to: "i2", label: "then" },
      ],
      layout: [{ id: "n1", x: 900, y: 900 }],
    }),
  );
  assert.equal(result.board.items.length, 2);
  assert.deepEqual(result.board.items[0], board.items[0]);
  assert.equal(result.board.edges.length, 1);
  assert.equal(result.board.edges[0].from, "i1");
  assert.equal(result.board.edges[0].to, "i2");
  assert.equal(result.board.edges[0].label, "then");
});

test("a contradicting studio add rewrites the existing node so the newest statement wins", () => {
  const board = studioBoard([studioItem("i1", "Notes are public", { kind: "note", status: "accepted" })]);
  const result = applyStudioPlan(
    board,
    plan({ patches: [{ op: "add", text: "Notes must not be public", kind: "constraint", ref: "n1" }] }),
  );
  assert.equal(result.board.items.length, 1);
  assert.equal(result.board.items[0].id, "i1");
  assert.equal(result.board.items[0].text, "Notes must not be public");
  assert.equal(result.board.items[0].kind, "constraint");
  assert.equal(result.board.items[0].status, "accepted");
  assert.equal(result.board.items[0].color, "#fee2e2");
});

test("a more detailed studio add edits the existing node instead of duplicating it", () => {
  const board = studioBoard([studioItem("i1", "Students upload notes")]);
  const result = applyStudioPlan(
    board,
    plan({ patches: [{ op: "add", text: "Students upload notes as PDF files", kind: "action", ref: "n1" }] }),
  );
  assert.equal(result.board.items.length, 1);
  assert.equal(result.board.items[0].id, "i1");
  assert.equal(result.board.items[0].text, "Students upload notes as PDF files");
  assert.equal(result.board.items[0].status, "accepted");
});

test("a proposed studio restatement keeps an accepted node approved", () => {
  const board = studioBoard([studioItem("i1", "Students upload notes", { kind: "action", status: "accepted" })]);
  const result = applyStudioPlan(
    board,
    plan({ patches: [{ op: "add", text: "Students might upload notes", status: "proposed", ref: "n1" }] }),
  );
  assert.equal(result.board.items.length, 1);
  assert.equal(result.board.items[0].text, "Students upload notes");
  assert.equal(result.board.items[0].status, "accepted");
});

test("an affirmative studio add promotes a proposed node without duplicating it", () => {
  const board = studioBoard([studioItem("i1", "We could add a leaderboard", { kind: "feature", status: "proposed", color: "#ffedd5" })]);
  const result = applyStudioPlan(
    board,
    plan({ patches: [{ op: "add", text: "Add a leaderboard", kind: "feature", status: "accepted", ref: "n1" }] }),
  );
  assert.equal(result.board.items.length, 1);
  assert.equal(result.board.items[0].id, "i1");
  assert.equal(result.board.items[0].text, "Add a leaderboard");
  assert.equal(result.board.items[0].status, "accepted");
});

test("a low-confidence plan leaves the board alone and asks a clarifying question", () => {
  const board = studioBoard([studioItem("i1", "Teachers assign quizzes")]);
  const parsed = parseStudioPlan(
    JSON.stringify({
      patches: [{ op: "add", text: "Hallucinated feature", ref: "n1" }],
      layout: [{ id: "n1", x: 400 }],
      insight: { summary: "Still useful.", decisions: [], questions: ["How are notes graded?"], considerations: [] },
      confidence: LOW_CONFIDENCE - 0.05,
    }),
  );
  const result = applyStudioPlan(board, parsed);
  assert.equal(result.board.items.length, 1);
  assert.equal(result.insight.summary, "Still useful.");
  assert.deepEqual(result.insight.questions, ["How are notes graded?", LOW_CONFIDENCE_CLARIFICATION]);
  const preview = applyStudioPlan(board, parsed, { preview: true });
  assert.deepEqual(preview.insight, emptyInsight());

  const bare = applyStudioPlan(board, plan({ confidence: LOW_CONFIDENCE - 0.1 }));
  assert.deepEqual(bare.insight.questions, [LOW_CONFIDENCE_CLARIFICATION]);
  assert.equal(bare.board.items.length, 1);

  const previous: Insight = { summary: "Earlier read.", decisions: ["Teachers assign quizzes"], questions: [], considerations: [] };
  const kept = applyStudioPlan(studioBoard([studioItem("i1", "Teachers assign quizzes")], [], previous), parsed);
  assert.equal(kept.insight.summary, "Still useful.");
  assert.deepEqual(kept.insight.questions, ["How are notes graded?", LOW_CONFIDENCE_CLARIFICATION]);
});

test("studio prompt asks for clarification at medium confidence and forbids duplicate restatements", () => {
  assert.equal(STUDIO_SYSTEM.includes("Between 0.4 and 0.7"), true);
  assert.equal(STUDIO_SYSTEM.includes("clarifying question"), true);
  assert.equal(STUDIO_SYSTEM.includes("do not add a duplicate"), true);
  assert.equal(STUDIO_SYSTEM.includes("Never downgrade an accepted node to proposed"), true);
});

test("rationale follows an incremental refinement of its decision across a reload", () => {
  const base = card("a", "Offline mode", { kind: "constraint" });
  const entry = turn("1", "Offline mode because tunnels block reception.");
  const memory = linkDecision({ board: empty, transcript: [] }, { items: [base], edges: [] }, entry);
  const refined = { ...base, text: "Offline mode for field crews" };
  const doc = {
    board: { items: [refined], edges: [] },
    transcript: [entry],
    memory: readMemory(JSON.parse(JSON.stringify(memory))),
  };
  assert.match(recallContext(doc, "Why offline?", [], []).join(), /tunnels/);
  assert.equal(decisionSources(doc).get("a")?.text, entry.text);
});

test("linkDecision refreshes labels for refinements and never duplicates a turn's link", () => {
  const base = card("a", "Offline mode", { kind: "note" });
  const first = turn("1", "Offline mode because tunnels block reception.");
  const memory = linkDecision({ board: empty, transcript: [] }, { items: [base], edges: [] }, first);
  const prior = { board: { items: [base], edges: [] }, transcript: [first], memory };
  const refined = { ...base, text: "Offline mode for field crews" };
  const refreshed = linkDecision(prior, { items: [refined], edges: [] }, turn("2", "Offline mode for field crews."));
  assert.deepEqual(refreshed, [{ itemId: "a", label: "Offline mode for field crews", entryId: "1" }]);

  const repeated = linkDecision(prior, { items: [base], edges: [] }, turn("5", "Offline mode because tunnels block reception."));
  assert.deepEqual(repeated, [{ itemId: "a", label: "Offline mode", entryId: "1" }]);
  const sameTurn = linkDecision({ ...prior, transcript: [] }, { items: [base], edges: [] }, first);
  assert.equal(sameTurn.length, 1);

  const reversed = { ...base, text: "Online only" };
  const afterReverse = linkDecision(prior, { items: [reversed], edges: [] }, turn("3", "Actually online only."));
  assert.equal(decisionSources({ board: { items: [reversed], edges: [] }, transcript: [first], memory: afterReverse }).size, 0);
  const retired = linkDecision(prior, { items: [{ ...base, status: "rejected" }], edges: [] }, turn("4", "Drop offline mode."));
  assert.equal(decisionSources({ board: { items: [{ ...base, status: "rejected" }], edges: [] }, transcript: [first], memory: retired }).size, 0);
});

test("a stored rationale still attaches after an incremental edit that bypassed linkDecision", () => {
  const entry = turn("1", "Offline mode because tunnels block reception.");
  const refined = card("a", "Offline mode for field crews", { kind: "constraint" });
  const doc = {
    board: { items: [refined], edges: [] },
    transcript: [entry],
    memory: [{ itemId: "a", label: "Offline mode", entryId: "1" }],
  };
  assert.match(recallContext(doc, "Why offline?", [], []).join(), /tunnels/);
  const reversed = { ...refined, text: "Online only" };
  assert.deepEqual(recallContext({ ...doc, board: { items: [reversed], edges: [] } }, "Why offline?", [], []), []);
  const negated = { ...refined, text: "Offline mode is not required for field crews" };
  assert.deepEqual(recallContext({ ...doc, board: { items: [negated], edges: [] } }, "Why offline?", [], []), []);
});
