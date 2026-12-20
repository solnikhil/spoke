import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
import {
  BRIEF_ENDPOINT,
  BRIEF_SYSTEM,
  DEFAULT_GEMINI_MODEL,
  ENGINES_ENDPOINT,
  GEMINI_STUDIO_SCHEMA,
  LOW_CONFIDENCE,
  MAX_BRIEF_EDGES,
  MAX_BRIEF_ITEMS,
  MAX_BRIEF_INTENT_CHARS,
  MAX_BRIEF_LABEL_CHARS,
  MAX_BRIEF_TEXT_CHARS,
  MAX_BRIEF_TITLE_CHARS,
  MAX_CONTEXT_CHARS,
  MAX_CONTEXT_ENTRIES,
  MAX_PROMPT_ITEMS,
  NEXUS_URL,
  STUDIO_ENDPOINT,
  STUDIO_SCHEMA,
  STUDIO_SYSTEM,
  applyStudioPlan,
  buildBriefMessages,
  buildGeminiStudioBody,
  buildNexusStudioBody,
  buildStudioMessages,
  collectGeminiCompletion,
  emptyInsight,
  geminiModelUrl,
  parseBriefRequest,
  parseStudioPlan,
  parseStudioRequest,
  resolveGeminiModel,
  think,
  writeBrief,
} from "./studio.ts";
import type { BriefRequest, Insight, StudioBoard, StudioItem, StudioPlan, StudioRequest } from "./studio.ts";
import { studioPlugin } from "./studioServer.ts";
import { readStudioStream } from "./studioStream.ts";
import type { Board, Edge, Item } from "./model.ts";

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

const boardOf = (items: StudioItem[], edges: Edge[] = [], insight?: Insight): StudioBoard => {
  const board: StudioBoard = { items, edges };
  if (insight) board.insight = insight;
  return board;
};

const overlaps = (a: Item, b: Item): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const assertNoOverlap = (board: Board): void => {
  for (let i = 0; i < board.items.length; i++) {
    for (let j = i + 1; j < board.items.length; j++) {
      assert.equal(overlaps(board.items[i], board.items[j]), false, `${board.items[i].id} overlaps ${board.items[j].id}`);
    }
  }
};

const plan = (partial: Partial<StudioPlan> = {}): StudioPlan => ({
  patches: [],
  layout: [],
  insight: emptyInsight(),
  confidence: 0.9,
  ...partial,
});

const encoder = new TextEncoder();

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function withFetch<T>(
  handler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  run: () => Promise<T>,
): Promise<T> {
  const target = globalThis as unknown as { fetch: typeof fetch };
  const original = target.fetch;
  target.fetch = handler as typeof fetch;
  try {
    return await run();
  } finally {
    target.fetch = original;
  }
}

test("parseStudioPlan validates patches, visuals, insight and confidence", () => {
  const content =
    "```json\n" +
    JSON.stringify({
      patches: [{ op: "add", text: "Students upload notes", kind: "action", ref: "n1" }],
      layout: [
        {
          id: "n1",
          x: 340.4,
          y: 12.6,
          w: 260,
          h: 180,
          color: "#DBEAFE",
          visual: { shape: "screen", icon: "File-Text", lines: ["Upload notes", "   "], paths: [[10, 20, 130, -5, 50, 60, 40, 40, 20, 20]] },
        },
        { id: "i1", x: 10, color: "red; background:url(x)", visual: { shape: "diagram", icon: "x" } },
        { id: "ghost", visual: { shape: "sketch", icon: "pen tool", lines: ["Sketch"], paths: [[-20, 50, 140, 60, 80], [10, 20, 30, 40, 50, 60]] } },
        { bad: true },
      ],
      insight: {
        summary: "  A  classroom  notes app. ",
        decisions: ["Teachers assign quizzes", 5, "  "],
        questions: ["How are notes graded?"],
        considerations: [],
        answer: "  Because feedback loops matter. ",
      },
      confidence: 0.86,
    }) +
    "\n```";
  const parsed = parseStudioPlan(content);
  assert.equal(parsed.confidence, 0.86);
  assert.deepEqual(parsed.patches, [{ op: "add", text: "Students upload notes", kind: "action", ref: "n1" }]);
  assert.equal(parsed.layout.length, 3);
  const first = parsed.layout[0];
  assert.equal(first.x, 340);
  assert.equal(first.y, 13);
  assert.equal(first.color, "#dbeafe");
  assert.deepEqual(first.visual, {
    shape: "screen",
    icon: "file-text",
    lines: ["Upload notes"],
    paths: [[10, 20, 100, 0, 50, 60, 40, 40, 20, 20]],
  });
  assert.equal(parsed.layout[1].color, undefined);
  assert.equal(parsed.layout[1].visual, undefined);
  assert.deepEqual(parsed.layout[2].visual, { shape: "sketch", lines: ["Sketch"], paths: [[10, 20, 30, 40, 50, 60]] });
  assert.deepEqual(parsed.insight, {
    summary: "A classroom notes app.",
    decisions: ["Teachers assign quizzes"],
    questions: ["How are notes graded?"],
    considerations: [],
    answer: "Because feedback loops matter.",
  });
});

test("parseStudioPlan treats low confidence as a no-op and rejects malformed patches", () => {
  const low = parseStudioPlan(
    JSON.stringify({
      patches: [{ op: "add", text: "Hallucinated feature" }],
      layout: [{ id: "i1", x: 999 }],
      insight: { summary: "Still useful.", decisions: [], questions: [], considerations: [] },
      confidence: LOW_CONFIDENCE - 0.05,
    }),
  );
  assert.deepEqual(low.patches, []);
  assert.deepEqual(low.layout, []);
  assert.equal(low.insight.summary, "Still useful.");
  const noop = parseStudioPlan('Sure: {"patches":[],"layout":[],"insight":{"summary":"s","decisions":[],"questions":[],"considerations":[]}} done');
  assert.deepEqual(noop.patches, []);
  assert.equal(noop.confidence, 1);
  assert.throws(() => parseStudioPlan("not json at all"), /invalid_model_output/);
  assert.throws(() => parseStudioPlan('{"patches":[{"op":"explode"}]}'), /invalid_model_output/);
  assert.throws(() => parseStudioPlan(""), /invalid_model_output/);
});

test("new dashboard branches get connector space without moving the existing board", () => {
  const dashboard = item("home", "Dashboard");
  const board = boardOf([dashboard]);
  const { board: next } = applyStudioPlan(board, plan({
    patches: [
      { op: "add", ref: "n1", text: "Total balance" },
      { op: "add", ref: "n2", text: "Upcoming bills" },
      { op: "connect", from: "home", to: "n1", label: "shows" },
      { op: "connect", from: "home", to: "n2", label: "shows" },
    ],
    layout: [{ id: "n1", x: 276, y: 0, h: 96 }, { id: "n2", x: 276, y: 120, h: 96 }],
  }));
  const [home, first, second] = next.items;
  assert.deepEqual(home, dashboard);
  assert.ok(first.x - (home.x + home.w) >= 120);
  assert.equal(first.x, second.x);
  assert.ok(second.y - (first.y + first.h) >= 48);
  assertNoOverlap(next);
});

test("successive dashboard turns add branches on both sides without shifting prior cards", () => {
  let board: Board = boardOf([item("home", "Dashboard")]);
  for (const text of ["Balance", "Transactions", "Alerts", "Subscriptions"]) {
    const turn = plan({
      patches: [{ op: "add", ref: "field", text }, { op: "connect", from: "home", to: "field", label: "contains" }],
      layout: [{ id: "field", x: 275, y: 0, w: 200, h: 96 }],
    });
    const previous = structuredClone(board);
    const preview = applyStudioPlan(board, turn, { preview: true }).board;
    board = applyStudioPlan(board, turn).board;
    assert.deepEqual(board.items.slice(0, -1), previous.items);
    assert.equal(board.items.at(-1)!.y, preview.items.at(-1)!.y);
    assertNoOverlap(board);
  }
  const branches = board.items.slice(1);
  assert.equal(new Set(branches.map(n => n.x)).size, 1);
  assert.ok(branches.some(n => n.y < 0) && branches.some(n => n.y > 0));
});

test("applyStudioPlan maps refs to new nodes, directs visuals and avoids collisions", () => {
  const board = boardOf([item("i1", "Teachers assign quizzes", { x: 0, y: 0 })]);
  const result = applyStudioPlan(
    board,
    plan({
      patches: [
        { op: "add", text: "Students upload notes", kind: "action", ref: "n1" },
        { op: "add", text: "Teacher dashboard", kind: "feature", ref: "n2" },
        { op: "connect", from: "i1", to: "n1", label: "then" },
      ],
      layout: [
        {
          id: "n1",
          x: 300,
          y: 0,
          w: 260,
          h: 160,
          color: "#ffedd5",
          visual: { shape: "screen", icon: "file-text", lines: ["Upload notes", "Drag and drop"] },
        },
        { id: "n2", x: 0, y: 0, w: 240, h: 120, visual: { shape: "database", icon: "database" } },
        { id: "missing", x: 9000 },
      ],
      insight: { summary: "Uploads feed the dashboard.", decisions: [], questions: [], considerations: [] },
    }),
  );
  assert.equal(board.items.length, 1);
  assert.equal((board.items[0] as StudioItem).visual, undefined);
  const items = result.board.items as StudioItem[];
  assert.equal(items.length, 3);
  const upload = items.find((entry) => entry.text === "Students upload notes");
  const dashboard = items.find((entry) => entry.text === "Teacher dashboard");
  assert.ok(upload && dashboard);
  assert.notEqual(upload.id, "n1");
  assert.deepEqual(
    { x: upload.x, y: upload.y, w: upload.w, h: upload.h, color: upload.color },
    { x: 300, y: 0, w: 260, h: 160, color: "#ffedd5" },
  );
  assert.deepEqual(upload.visual, { shape: "screen", icon: "file-text", lines: ["Upload notes", "Drag and drop"] });
  assert.equal(dashboard.x, 0);
  assert.ok(dashboard.y > 0);
  assert.deepEqual(dashboard.visual, { shape: "database", icon: "database" });
  assert.equal(result.board.edges.length, 1);
  assert.deepEqual(result.board.edges[0], { id: result.board.edges[0].id, from: "i1", to: upload.id, label: "then" });
  assertNoOverlap(result.board);
  assert.deepEqual((result.board as StudioBoard).insight, result.insight);
  assert.equal(result.insight.summary, "Uploads feed the dashboard.");
});

test("layout refs follow created items without moving a duplicate's existing target", () => {
  const original = item("i1", "Existing");
  const { board } = applyStudioPlan(boardOf([original]), plan({
    patches: [
      { op: "add", text: "Existing", ref: "same" },
      { op: "question", text: "What changed?", ref: "why" },
      { op: "connect", from: "same", to: "why" },
    ],
    layout: [{ id: "same", x: 5000 }, { id: "why", x: 1200 }],
  }));
  assert.deepEqual(board.items[0], original);
  assert.equal(board.items[1].x, 1200);
  assert.equal(board.edges[0].to, board.items[1].id);
});

test("applyStudioPlan preserves manual edits and reverts impossible moves", () => {
  const board = boardOf([
    item("i1", "Teachers assign quizzes", { x: 0, y: 0, color: "#123456", visual: { shape: "note", icon: "star" } }),
    item("i2", "Parents get a weekly digest", { x: 0, y: 400, kind: "actor", color: "#dcfce7" }),
  ]);
  const restyle = applyStudioPlan(
    board,
    plan({ layout: [{ id: "i1", visual: { shape: "note", lines: ["Reworded inside"] } }, { id: "i2", x: 999999, w: 10 }] }),
  );
  const [first, second] = restyle.board.items as StudioItem[];
  assert.deepEqual({ x: first.x, y: first.y, color: first.color }, { x: 0, y: 0, color: "#123456" });
  assert.deepEqual(first.visual, { shape: "note", lines: ["Reworded inside"] });
  assert.equal(second.x, 20000);
  assert.equal(second.w, 120);
  assert.equal(second.color, "#dcfce7");

  const packed = boardOf([
    item("i1", "Occupies the corner", { x: 19900, y: 19900 }),
    item("i2", "Wants that spot", { x: 0, y: 19900 }),
  ]);
  const blocked = applyStudioPlan(packed, plan({ layout: [{ id: "i2", x: 19900, y: 19900 }] }));
  const moved = blocked.board.items.find((entry) => entry.id === "i2");
  assert.ok(moved);
  assert.deepEqual({ x: moved.x, y: moved.y }, { x: 0, y: 19900 });
});

test("applyStudioPlan keeps previews silent, honours board-only mode and previous insight", () => {
  const previous: Insight = { summary: "Earlier read.", decisions: ["d"], questions: [], considerations: [] };
  const board = boardOf([item("i1", "Teachers assign quizzes")], [], previous);
  const loud = plan({
    patches: [{ op: "add", text: "Parents review notes", kind: "action", ref: "n1" }],
    layout: [{ id: "n1", x: 400, y: 0 }],
    insight: { summary: "New read.", decisions: [], questions: ["q"], considerations: [] },
  });

  const preview = applyStudioPlan(board, loud, { preview: true });
  assert.deepEqual(preview.insight, emptyInsight());
  assert.equal(preview.board.items.length, 2);
  assert.deepEqual((preview.board as StudioBoard).insight, previous);

  const boardOnly = applyStudioPlan(board, loud, { allowEdits: false });
  assert.equal(boardOnly.board.items.length, 1);
  assert.equal(boardOnly.insight.summary, "New read.");
  assert.equal((boardOnly.board as StudioBoard).insight?.summary, "New read.");

  const quiet = applyStudioPlan(board, plan({ patches: [{ op: "edit", id: "i1", text: "Teachers assign weekly quizzes" }] }));
  assert.equal(quiet.board.items[0].text, "Teachers assign weekly quizzes");
  assert.deepEqual(quiet.insight, emptyInsight());
  assert.equal(quiet.board.insight, undefined);

  const fresh = applyStudioPlan(boardOf([item("i1", "Teachers assign quizzes")]), loud);
  assert.equal(fresh.insight.summary, "New read.");
  assert.equal((fresh.board as StudioBoard).insight?.summary, "New read.");
});

test("request parsers bound input and keep valid visuals", () => {
  const board = boardOf([
    item("i1", "Teachers assign quizzes", { visual: { shape: "screen", icon: "layout", lines: ["Quizzes"], paths: [[1, 2, 3, 4]] } }),
    item("i2", "Parents review notes", { x: 400, visual: { shape: "hologram" } as never }),
  ]);
  const parsed = parseStudioRequest({ board, selected: ["i1", "ghost", "i1"], text: "", context: [], engine: "gemini" });
  assert.equal(parsed.preview, false);
  assert.deepEqual(parsed.selected, ["i1"]);
  assert.deepEqual(parsed.context, []);
  assert.equal((parsed.board.items[0] as StudioItem).visual?.shape, "screen");
  assert.equal((parsed.board.items[1] as StudioItem).visual, undefined);
  assert.throws(() => parseStudioRequest({ board, text: "hi", engine: "other" }), /invalid_request/);
  assert.throws(() => parseStudioRequest({ board, text: 5, engine: "nexus" }), /invalid_request/);
  assert.throws(() => parseStudioRequest({ board, text: "hi", engine: "nexus", preview: "yes" }), /invalid_request/);

  const noisy = Array.from({ length: 60 }, (_, index) => `line ${index} ` + "x".repeat(700));
  const bounded = parseStudioRequest({ board, text: "go on", context: noisy, engine: "nexus", preview: true });
  assert.ok(bounded.context.length <= MAX_CONTEXT_ENTRIES);
  assert.ok(bounded.context.reduce((sum, line) => sum + line.length, 0) <= MAX_CONTEXT_CHARS);
  assert.ok(bounded.context.length >= 2);
  assert.equal(bounded.context[bounded.context.length - 1].startsWith("line 59 "), true);
  assert.equal(bounded.preview, true);

  const brief = parseBriefRequest({ board, title: "  Classroom   notes ", intent: "plan", destination: "Cursor", engine: "nexus" });
  assert.deepEqual(brief, { board: brief.board, title: "Classroom notes", intent: "plan", destination: "cursor", engine: "nexus" });
  const fallback = parseBriefRequest({ board, destination: "mars", engine: "gemini" });
  assert.equal(fallback.title, "");
  assert.equal(fallback.destination, "other");
  assert.equal(fallback.intent, "");
  assert.throws(() => parseBriefRequest({ board, title: "x".repeat(MAX_BRIEF_TITLE_CHARS + 1), engine: "gemini" }), /invalid_request/);
  assert.throws(() => parseBriefRequest({ board, intent: "y".repeat(MAX_BRIEF_INTENT_CHARS + 1), engine: "gemini" }), /invalid_request/);
  assert.throws(() => parseBriefRequest({ board, engine: "nope" }), /invalid_request/);
});

test("studio prompt limits context, carries previous insight and marks board-only turns", () => {
  const items: StudioItem[] = [];
  for (let index = 0; index < 150; index++) items.push(item(`i${index + 1}`, `Thought number ${index + 1}`, { x: index * 10 }));
  for (let index = 0; index < 20; index++) items.push(item(`r${index + 1}`, `Retired ${index + 1}`, { status: "rejected" }));
  const previous: Insight = { summary: "Earlier read.", decisions: ["Teachers assign quizzes"], questions: ["How are notes graded?"], considerations: [], answer: "Because." };
  const board = boardOf(items, [{ id: "e1", from: "i1", to: "i2", label: "then" }], previous);
  const request: StudioRequest = { board, selected: ["r1"], text: "", context: [], engine: "nexus", preview: false };
  const messages = buildStudioMessages(request);
  assert.equal(messages.system, STUDIO_SYSTEM);
  const payload = JSON.parse(messages.user) as Record<string, any>;
  assert.equal(payload.items.length, MAX_PROMPT_ITEMS);
  assert.equal(payload.omittedItems, board.items.length - MAX_PROMPT_ITEMS);
  assert.equal(payload.items.some((entry: any) => entry.id === "r1"), true);
  assert.equal(payload.mode, "summarize_board_only");
  assert.equal(payload.previousInsight.summary, "Earlier read.");
  assert.deepEqual(payload.previousInsight.answer, "Because.");
  assert.deepEqual(payload.edges, []);
  assert.equal(messages.user.includes("Retired 2"), false);
  for (const rule of ["Never hallucinate", "previousInsight", "preview", "confidence", "Visual-only", "No-op"]) {
    assert.equal(STUDIO_SYSTEM.includes(rule), true, rule);
  }
});

test("Nexus recall uses bounded retired context without exposing editable references or changing the brief", () => {
  const board = boardOf([
    item("live", "Mobile tickets"),
    item("archive", "Paper tickets", { status: "superseded" }),
    ...Array.from({ length: 10 }, (_, index) => item(`past${index}`, `Retired design ${index}`, { status: "rejected" })),
  ]);
  const request: StudioRequest = { board, selected: [], text: "Why did we rule out paper tickets?", engine: "nexus", context: [], preview: false };
  const recall = JSON.parse(buildStudioMessages(request).user);
  assert.equal(recall.pastIdeas.length, 8);
  assert.deepEqual(recall.pastIdeas[0], { text: "Paper tickets", status: "superseded" });
  assert.deepEqual(recall.items.map((row: Item) => row.id), ["live"]);
  assert.doesNotMatch(buildStudioMessages({ ...request, text: "Add ticket reminders" }).user, /Paper tickets/);
  assert.doesNotMatch(buildBriefMessages({ board, title: "Trip", intent: "Build", engine: "nexus", destination: "other" }).user, /Paper tickets/);
});

test("studio prompt separates drawing new content from restyling existing nodes", () => {
  for (const phrase of [
    "Creating by drawing",
    "sketch an app",
    "draw the database",
    "map a new flow",
    "not a restyle",
    "blank canvas",
    "very first utterance",
    "unique ref",
    "layout entry keyed by its ref",
    "style-only",
  ]) {
    assert.equal(STUDIO_SYSTEM.includes(phrase), true, phrase);
  }
  assert.equal(STUDIO_SYSTEM.includes('Visual-only requests ("draw", "sketch"'), false);
  assert.equal(STUDIO_SYSTEM.includes("use layout only; keep patches empty and semantics unchanged"), false);
  assert.equal(STUDIO_SYSTEM.includes("keep patches empty and semantics unchanged. They are style-only"), true);
});

test("studio prompt explains the op key and carries a worked example with alias layout", () => {
  assert.equal(STUDIO_SYSTEM.includes('Every patch is a JSON object whose "op" key names the operation'), true);
  assert.equal(STUDIO_SYSTEM.includes('never use "type", "action" or "operation"'), true);
  const marker = '{"patches":[{"op":"add","text":"Sign-up screen"';
  const example = STUDIO_SYSTEM.split("\n").find((line) => line.startsWith(marker));
  assert.ok(example, "worked example present");
  assert.equal(example.includes('"ref":"n1"'), true);
  assert.equal(example.includes('"from":"n1","to":"n2"'), true);
  assert.equal(example.includes('"id":"n1"'), true);
  assert.equal(example.includes('"id":"n2"'), true);
  const parsed = parseStudioPlan(example);
  assert.equal(parsed.patches.length, 3);
  assert.equal(parsed.layout.length, 2);
  const applied = applyStudioPlan(boardOf([]), parsed);
  const items = applied.board.items as StudioItem[];
  assert.equal(items.length, 2);
  assert.equal(applied.board.edges.length, 1);
  const [first, second] = items;
  assert.equal(first.text, "Sign-up screen");
  assert.deepEqual(items.map(item => item.status), ["proposed", "proposed"]);
  assert.notEqual(first.id, "n1");
  assert.deepEqual({ x: first.x, y: first.y, w: first.w, h: first.h }, { x: 0, y: 0, w: 320, h: 220 });
  assert.deepEqual(first.visual, { shape: "screen", icon: "user-plus", lines: ["Email", "Password", "Create account"] });
  assert.deepEqual({ x: second.x, y: second.y, w: second.w, h: second.h }, { x: 384, y: 0, w: 260, h: 150 });
  assert.deepEqual(second.visual, { shape: "terminal", icon: "mail", lines: ["Verify email", "Resend link"] });
  assert.deepEqual(applied.board.edges[0], { id: applied.board.edges[0].id, from: first.id, to: second.id, label: "sends" });
  assertNoOverlap(applied.board);
});

test("studio prompt allows grounded design guesses only as visibly proposed status", () => {
  for (const phrase of [
    "Designing on request",
    "explicitly asks for a design",
    "design the checkout screen",
    'status "proposed"',
    "drawn dashed",
    "unapproved suggestion",
    "Never present an unapproved guess as accepted",
    "invent no names, numbers, prices, dates or facts",
  ]) {
    assert.equal(STUDIO_SYSTEM.includes(phrase), true, phrase);
  }
  const guessed = applyStudioPlan(
    boardOf([item("i1", "Sell event tickets", { kind: "goal" })]),
    plan({
      patches: [
        { op: "add", text: "Checkout screen", kind: "feature", status: "proposed", ref: "n1" },
        { op: "add", text: "Card payment", kind: "feature", status: "accepted", ref: "n2" },
        { op: "connect", from: "i1", to: "n1", label: "opens" },
      ],
      layout: [
        { id: "n1", x: 320, y: 0, w: 320, h: 200, visual: { shape: "screen", lines: ["Order summary", "Pay now"] } },
        { id: "n2", x: 320, y: 260, w: 260, h: 120, visual: { shape: "table", lines: ["Card number", "Expiry", "CVC"] } },
      ],
    }),
  );
  const items = guessed.board.items as StudioItem[];
  const checkout = items.find((entry) => entry.text === "Checkout screen");
  const payment = items.find((entry) => entry.text === "Card payment");
  assert.ok(checkout && payment);
  assert.equal(checkout.status, "proposed");
  assert.equal(payment.status, "accepted");
  assert.deepEqual(checkout.visual, { shape: "screen", lines: ["Order summary", "Pay now"] });
  assert.deepEqual(payment.visual, { shape: "table", lines: ["Card number", "Expiry", "CVC"] });
  assertNoOverlap(guessed.board);
  const brief = buildBriefMessages({ board: guessed.board, title: "Tickets", intent: "", destination: "other", engine: "nexus" });
  const sent = JSON.parse(brief.user) as Record<string, any>;
  assert.deepEqual(sent.items.map((entry: any) => entry.id), ["i1", payment.id]);
  assert.equal(sent.items.some((entry: any) => entry.id === checkout.id), false);
  assert.equal(brief.user.includes("Checkout screen"), false);
});

test("a correction without a new summary cannot carry a retired decision into a brief", () => {
  const board = boardOf([item("i1", "Students upload notes")], [], {
    summary: "Students upload notes.", decisions: ["Students own uploads"], questions: [], considerations: [],
  });
  const result = applyStudioPlan(board, plan({ patches: [{ op: "supersede", id: "i1", text: "Teachers upload notes" }] }));
  assert.equal(result.board.insight, undefined);
  const messages = buildBriefMessages({ board: result.board, title: "Notes", intent: "Plan", destination: "codex", engine: "nexus" });
  assert.match(messages.user, /Teachers upload notes/);
  assert.doesNotMatch(messages.user, /Students/);
});

test("brief prompt scopes to active items and edges for the destination", () => {
  const board = boardOf(
    [
      item("i1", "Teachers assign quizzes", { kind: "action" }),
      item("i2", "How are notes graded?", { kind: "question", status: "open" }),
      item("i3", "Maybe add a leaderboard", { kind: "feature", status: "proposed" }),
      item("i4", "Parent portal later", { kind: "feature", status: "deferred" }),
      item("i5", "No public chat", { kind: "constraint", status: "rejected" }),
    ],
    [
      { id: "e1", from: "i1", to: "i2", label: "raises" },
      { id: "e2", from: "i1", to: "i4", label: "later" },
      { id: "e3", from: "i2", to: "i3", label: "maybe" },
    ],
  );
  const messages = buildBriefMessages({ board, title: "Classroom Notes", intent: "Ship an MVP", destination: "claude-code", engine: "nexus" });
  assert.equal(messages.system, BRIEF_SYSTEM);
  const payload = JSON.parse(messages.user) as Record<string, any>;
  assert.deepEqual(payload.items.map((entry: any) => entry.id), ["i1", "i2"]);
  assert.deepEqual(payload.edges, [{ from: "i1", to: "i2", label: "raises" }]);
  assert.equal(payload.destination, "claude-code");
  assert.equal(payload.destinationLabel, "Claude Code");
  assert.equal(payload.title, "Classroom Notes");
  assert.equal(payload.intent, "Ship an MVP");
  assert.equal("transcript" in payload, false);
  assert.equal(messages.user.includes("Parent portal"), false);
  assert.equal(messages.user.includes("leaderboard"), false);
  assert.equal(messages.user.includes("public chat"), false);
  for (const phrase of ["Markdown", "claude-code", "Grounding", "Acceptance criteria"]) {
    assert.equal(BRIEF_SYSTEM.includes(phrase), true, phrase);
  }
  const other = JSON.parse(buildBriefMessages({ board, title: "", intent: "", destination: "mars", engine: "gemini" }).user) as Record<string, any>;
  assert.equal(other.destination, "other");
  assert.equal(other.destinationLabel, "general");
  assert.equal(other.title, "Untitled project");
});

test("whole-board briefs carry conversation rationale without answers, speculation or excluded branches", () => {
  const board = boardOf([item("a", "Teacher uploads")], [], {
    summary: "Teachers distribute notes because students share devices.",
    decisions: ["Teachers own uploads"],
    questions: ["Private question"],
    considerations: ["Speculative feature"],
    answer: "Previous answer",
  });
  const request: BriefRequest = { board, title: "Classroom", intent: "Plan", destination: "codex", engine: "nexus" };
  const sent = JSON.parse(buildBriefMessages(request).user);
  assert.deepEqual(sent.projectContext, { summary: board.insight?.summary, decisions: ["Teachers own uploads"] });
  board.items.push(item("b", "Student uploads", { status: "rejected" }));
  const restricted = JSON.parse(buildBriefMessages(request).user);
  assert.equal("projectContext" in restricted, false);
  assert.deepEqual(restricted.items.map((row: Item) => row.id), ["a"]);
});

test("studio and brief prompts carry visual lines and fields for screens, schemas and tables", () => {
  const screen: StudioItem = item("i1", "Checkout screen", {
    kind: "feature",
    visual: { shape: "screen", icon: "credit-card", lines: ["Order summary", "Pay now"], paths: [[10, 20, 30, 40]] },
  });
  const schema: StudioItem = item("i2", "Orders table", {
    x: 320,
    kind: "feature",
    visual: { shape: "database", icon: "database", lines: ["id", "user_id", "total_cents"] },
  });
  const table: StudioItem = item("i3", "Plan comparison", {
    x: 640,
    kind: "feature",
    visual: { shape: "table", lines: ["Free | Pro", "Seats | 1 | 10"] },
  });
  const board = boardOf([screen, schema, table], [{ id: "e1", from: "i1", to: "i2", label: "writes to" }]);
  const studio = JSON.parse(buildStudioMessages({ board, selected: ["i1"], text: "sketch it", context: [], engine: "gemini", preview: false }).user) as Record<string, any>;
  assert.deepEqual(studio.items[0].visual, {
    shape: "screen",
    icon: "credit-card",
    lines: ["Order summary", "Pay now"],
    paths: [[10, 20, 30, 40]],
  });
  assert.deepEqual(studio.items[1].visual, { shape: "database", icon: "database", lines: ["id", "user_id", "total_cents"] });
  assert.deepEqual(studio.items[2].visual, { shape: "table", lines: ["Free | Pro", "Seats | 1 | 10"] });
  assert.deepEqual(studio.edges, [{ from: "i1", to: "i2", label: "writes to" }]);
  assert.equal("omittedEdges" in studio, false);

  const brief = JSON.parse(buildBriefMessages({ board, title: "Shop", intent: "MVP", destination: "cursor", engine: "gemini" }).user) as Record<string, any>;
  assert.deepEqual(brief.items[0].visual, { shape: "screen", icon: "credit-card", lines: ["Order summary", "Pay now"] });
  assert.deepEqual(brief.items[1].visual, { shape: "database", icon: "database", lines: ["id", "user_id", "total_cents"] });
  assert.deepEqual(brief.items[2].visual, { shape: "table", lines: ["Free | Pro", "Seats | 1 | 10"] });
  assert.equal("paths" in brief.items[0].visual, false);
  for (const phrase of ["Visuals:", "visible UI elements", "columns, rows or schema fields", "grounded detail"]) {
    assert.equal(BRIEF_SYSTEM.includes(phrase), true, phrase);
  }
  for (const phrase of ["up to 12 short lines", "columns or rows", "up to 16 strokes"]) {
    assert.equal(STUDIO_SYSTEM.includes(phrase), true, phrase);
  }
});

test("studio prompt uses neutral examples instead of wording from benchmark sessions", () => {
  const prompt = STUDIO_SYSTEM + "\n" + BRIEF_SYSTEM;
  for (const leaked of [
    /claim checks/i,
    /blurred photos/i,
    /\bprivacy\b/i,
    /"rest" for "trust"/i,
    /"letter" for "ladder"/i,
    /"shed" for "sheet"/i,
    /now the borrowing flow/i,
    /group everything about trust/i,
    /owners always have to approve/i,
    /\bcourier\b/i,
    /\bladder\b/i,
    /\bshed\b/i,
  ]) assert.doesNotMatch(prompt, leaked);
  assert.equal(STUDIO_SYSTEM.includes("allergy labels and ingredient lists"), true);
  assert.equal(STUDIO_SYSTEM.includes('such as "Billing"'), true);
  assert.equal(STUDIO_SYSTEM.includes('"flour" for "flower"'), true);
});

test("a correction can reach an older named item and its connections beyond the context caps", () => {
  const items = [item("goal", "Restaurant discovery"), item("constraint", "Walking distance only")];
  for (let i = 0; i < 150; i++) items.push(item(`n${i}`, `Screen ${i}`));
  const edges: Edge[] = [];
  for (let i = 100; i < 125; i++) {
    for (let j = i + 1; j < 125; j++) edges.push({ id: `e${i}-${j}`, from: `n${i}`, to: `n${j}` });
  }
  edges.push({ id: "important", from: "goal", to: "constraint" });
  const result = buildStudioMessages({
    board: boardOf(items, edges), selected: [], context: [], preview: false, engine: "nexus",
    text: "Actually, change restaurant discovery to a neighborhood guide.",
  });
  const payload = JSON.parse(result.user);
  assert.equal(payload.items.length, MAX_PROMPT_ITEMS);
  assert.deepEqual(payload.edges[0], { from: "goal", to: "constraint" });
  assert.deepEqual(payload.selected, []);
});

test("studio prompt keeps selected edges ahead of the cap and reports omitted edges", () => {
  const items: StudioItem[] = [];
  for (let index = 1; index <= 150; index++) items.push(item(`i${index}`, `Thought number ${index}`, { x: index * 10 }));
  const edges: Edge[] = [];
  for (let from = 1; from <= 25; from++) {
    for (let to = from + 1; to <= 25; to++) edges.push({ id: `e${edges.length + 1}`, from: `i${from}`, to: `i${to}` });
  }
  const longLabel = "L".repeat(200);
  edges.push({ id: "e-selected", from: "i149", to: "i150", label: longLabel });
  const board = boardOf(items, edges);
  const payload = JSON.parse(buildStudioMessages({ board, selected: ["i150"], text: "continue", context: [], engine: "nexus", preview: false }).user) as Record<string, any>;
  assert.equal(payload.items.length, MAX_PROMPT_ITEMS);
  assert.equal(payload.items.some((entry: any) => entry.id === "i150"), true);
  assert.deepEqual(payload.edges, [{ from: "i149", to: "i150", label: longLabel }]);
  assert.equal(payload.omittedEdges, board.edges.length - 1);
  assert.equal(payload.items.some((entry: any) => entry.id === "i150" && entry.text === "Thought number 150"), true);
});

test("brief rejects oversize active items, edges and text instead of truncating", () => {
  const many = Array.from({ length: MAX_BRIEF_ITEMS + 1 }, (_, index) => item(`i${index + 1}`, `Thought ${index + 1}`));
  assert.throws(() => parseBriefRequest({ board: boardOf(many), engine: "nexus" }), /invalid_request/);
  assert.throws(() => buildBriefMessages({ board: boardOf(many), title: "", intent: "", destination: "other", engine: "nexus" }), /brief_too_large/);

  const inactive = Array.from({ length: 30 }, (_, index) => item(`p${index + 1}`, `Suggestion ${index + 1}`, { status: "proposed" }));
  const atLimit = Array.from({ length: MAX_BRIEF_ITEMS }, (_, index) => item(`i${index + 1}`, `Thought ${index + 1}`));
  assert.doesNotThrow(() => parseBriefRequest({ board: boardOf([...atLimit, ...inactive]), engine: "nexus" }));

  const edgeBase = Array.from({ length: 40 }, (_, index) => item(`i${index + 1}`, `Thought ${index + 1}`));
  const dense: Edge[] = [];
  for (let from = 1; from <= 40 && dense.length < MAX_BRIEF_EDGES + 1; from++) {
    for (let to = from + 1; to <= 40 && dense.length < MAX_BRIEF_EDGES + 1; to++) dense.push({ id: `e${dense.length + 1}`, from: `i${from}`, to: `i${to}` });
  }
  assert.equal(dense.length, MAX_BRIEF_EDGES + 1);
  assert.throws(() => parseBriefRequest({ board: boardOf(edgeBase, dense), engine: "nexus" }), /invalid_request/);
  assert.throws(() => buildBriefMessages({ board: boardOf(edgeBase, dense), title: "", intent: "", destination: "other", engine: "nexus" }), /brief_too_large/);
  assert.doesNotThrow(() => parseBriefRequest({ board: boardOf(edgeBase, dense.slice(0, MAX_BRIEF_EDGES)), engine: "nexus" }));

  const longText = "T".repeat(MAX_BRIEF_TEXT_CHARS + 1);
  const exactText = "E".repeat(MAX_BRIEF_TEXT_CHARS);
  assert.throws(() => parseBriefRequest({ board: boardOf([item("i1", longText)]), engine: "nexus" }), /invalid_request/);
  assert.throws(() => buildBriefMessages({ board: boardOf([item("i1", longText)]), title: "", intent: "", destination: "other", engine: "nexus" }), /brief_too_large/);
  const inactiveLong = boardOf([item("i1", "Short thought"), item("i2", longText, { status: "proposed" }), item("i3", longText, { status: "deferred" }), item("i4", longText, { status: "rejected" })]);
  assert.doesNotThrow(() => parseBriefRequest({ board: inactiveLong, engine: "nexus" }));
  const kept = buildBriefMessages({ board: boardOf([item("i1", exactText)]), title: "Brief", intent: "", destination: "other", engine: "nexus" });
  assert.equal((JSON.parse(kept.user) as Record<string, any>).items[0].text, exactText);

  const longLabel = "L".repeat(MAX_BRIEF_LABEL_CHARS + 1);
  const exactLabel = "M".repeat(MAX_BRIEF_LABEL_CHARS);
  const labeled = boardOf([item("i1", "A"), item("i2", "B", { x: 300 })], [{ id: "e1", from: "i1", to: "i2", label: longLabel }]);
  assert.throws(() => parseBriefRequest({ board: labeled, engine: "nexus" }), /invalid_request/);
  assert.throws(() => buildBriefMessages({ board: labeled, title: "", intent: "", destination: "other", engine: "nexus" }), /brief_too_large/);
  const okLabel = boardOf([item("i1", "A"), item("i2", "B", { x: 300 })], [{ id: "e1", from: "i1", to: "i2", label: exactLabel }]);
  const brief = buildBriefMessages({ board: okLabel, title: "T".repeat(MAX_BRIEF_TITLE_CHARS), intent: "I".repeat(MAX_BRIEF_INTENT_CHARS), destination: "other", engine: "nexus" });
  const payload = JSON.parse(brief.user) as Record<string, any>;
  assert.equal(payload.edges[0].label, exactLabel);
  assert.equal(payload.title.length, MAX_BRIEF_TITLE_CHARS);
  assert.equal(payload.intent.length, MAX_BRIEF_INTENT_CHARS);
  assert.throws(
    () => buildBriefMessages({ board: okLabel, title: "T".repeat(MAX_BRIEF_TITLE_CHARS + 1), intent: "", destination: "other", engine: "nexus" }),
    /brief_too_large/,
  );
  assert.throws(
    () => buildBriefMessages({ board: okLabel, title: "", intent: "I".repeat(MAX_BRIEF_INTENT_CHARS + 1), destination: "other", engine: "nexus" }),
    /brief_too_large/,
  );
});

test("provider bodies request JSON schema first and plain text for briefs", () => {
  const messages = { system: "S", user: "U" };
  const nexusSchema = buildNexusStudioBody(messages, "auto", "schema", 2800);
  assert.equal(nexusSchema.model, "auto");
  assert.equal(nexusSchema.stream, true);
  assert.equal(nexusSchema.max_tokens, 2800);
  assert.deepEqual(nexusSchema.response_format, { type: "json_schema", json_schema: { name: "spoke_studio_plan", schema: STUDIO_SCHEMA } });
  assert.deepEqual(nexusSchema.messages, [{ role: "system", content: "S" }, { role: "user", content: "U" }]);
  assert.deepEqual(buildNexusStudioBody(messages, "auto", "json", 900).response_format, { type: "json_object" });
  assert.equal("response_format" in buildNexusStudioBody(messages, "auto", "text", 3200), false);

  const geminiSchema = buildGeminiStudioBody(messages, "schema", 2800) as Record<string, any>;
  assert.deepEqual(geminiSchema.systemInstruction, { parts: [{ text: "S" }] });
  assert.deepEqual(geminiSchema.contents, [{ role: "user", parts: [{ text: "U" }] }]);
  assert.equal(geminiSchema.generationConfig.responseMimeType, "application/json");
  assert.equal(geminiSchema.generationConfig.responseSchema, GEMINI_STUDIO_SCHEMA);
  assert.equal(geminiSchema.generationConfig.maxOutputTokens, 2800);
  const geminiJson = buildGeminiStudioBody(messages, "json", 900) as Record<string, any>;
  assert.equal(geminiJson.generationConfig.responseMimeType, "application/json");
  assert.equal("responseSchema" in geminiJson.generationConfig, false);
  const geminiText = buildGeminiStudioBody(messages, "text", 3200) as Record<string, any>;
  assert.equal("responseMimeType" in geminiText.generationConfig, false);
  const geminiSchemaText = JSON.stringify(GEMINI_STUDIO_SCHEMA);
  assert.equal(geminiSchemaText.includes("additionalProperties"), false);
  assert.equal(geminiSchemaText.includes("anyOf"), false);
  assert.equal(geminiSchemaText.includes("minLength"), false);
  assert.equal(DEFAULT_GEMINI_MODEL, "gemini-4-neon");
  assert.equal(geminiModelUrl("gemini-4-neon"), "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse");
});

test("resolveGeminiModel defaults to gemini-4-neon and honors SPOKE_GEMINI_MODEL safely", () => {
  const saved = process.env.SPOKE_GEMINI_MODEL;
  try {
    delete process.env.SPOKE_GEMINI_MODEL;
    assert.equal(DEFAULT_GEMINI_MODEL, "gemini-4-neon");
    assert.equal(resolveGeminiModel(), "gemini-4-neon");
    process.env.SPOKE_GEMINI_MODEL = "gemini-4-neon";
    assert.equal(resolveGeminiModel(), "gemini-4-neon");
    process.env.SPOKE_GEMINI_MODEL = "gemini-test-model";
    assert.equal(resolveGeminiModel(), "gemini-test-model");
    process.env.SPOKE_GEMINI_MODEL = "models/gemini-4-neon";
    assert.equal(resolveGeminiModel(), "gemini-4-neon");
    for (const bad of ["auto", "../evil", "gemini flash", "", "a/b"]) {
      process.env.SPOKE_GEMINI_MODEL = bad;
      assert.equal(resolveGeminiModel(), DEFAULT_GEMINI_MODEL, bad);
    }
  } finally {
    if (saved === undefined) delete process.env.SPOKE_GEMINI_MODEL;
    else process.env.SPOKE_GEMINI_MODEL = saved;
  }
});

test("collectGeminiCompletion joins split chunks and rejects error or empty streams", async () => {
  const line = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;
  const wire = [
    ": keepalive\n\n",
    line({ modelVersion: "gemini-fake-001", candidates: [{ content: { role: "model", parts: [{ text: '{"patches":[' }] } }] }),
    line({ candidates: [{ content: { role: "model", parts: [{ text: "thinking", thought: true }, { text: '"x"]' }] } }] }),
    line({ candidates: [{ content: { role: "model", parts: [{ text: "}" }] }, finishReason: "STOP" }] }),
  ].join("");
  const chunks: string[] = [];
  for (let index = 0; index < wire.length; index += 13) chunks.push(wire.slice(index, index + 13));
  const ok = await collectGeminiCompletion(streamOf(chunks));
  assert.deepEqual(ok, { content: '{"patches":["x"]}', model: "gemini-fake-001" });

  await assert.rejects(() => collectGeminiCompletion(streamOf([line({ error: { message: "SECRET_STREAM_CANARY" } })])), /upstream_stream_error/);
  await assert.rejects(() => collectGeminiCompletion(streamOf([line({ promptFeedback: { blockReason: "SAFETY" } })])), /blocked_completion/);
  await assert.rejects(() => collectGeminiCompletion(streamOf([line({ candidates: [{ content: { parts: [{ text: "  " }] } }] })])), /empty_completion/);
  await assert.rejects(() => collectGeminiCompletion(streamOf([
    line({ candidates: [{ content: { role: "model", parts: [{ text: '{"patches":[' }] }, finishReason: "MAX_TOKENS" }] }),
  ])), /completion_truncated/);
  await assert.rejects(() => collectGeminiCompletion(streamOf(["data: {broken\n\n"])), /invalid_stream_event/);
});

test("think and writeBrief call the local studio endpoints and surface safe errors", async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const board = boardOf([item("i1", "Teachers assign quizzes")]);
  const insight: Insight = { summary: "Read.", decisions: [], questions: [], considerations: [] };
  const updated = boardOf([item("i1", "Teachers assign quizzes"), item("i2", "Parents review notes", { x: 300 })]);
  await withFetch(
    async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      calls.push({ url, init });
      if (url === STUDIO_ENDPOINT) return new Response(JSON.stringify({ board: updated, insight, model: "fw/fake" }), { status: 200 });
      if (url === BRIEF_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        if (body.destination === "boom") return new Response(JSON.stringify({ ok: false, error: { code: "provider_error", message: "no" } }), { status: 502 });
        if (body.destination === "garbled") return new Response("not json", { status: 200 });
        return new Response(JSON.stringify({ brief: "# Brief\n\n- Grounded", model: "fw/fake" }), { status: 200 });
      }
      throw new Error("unexpected url");
    },
    async () => {
      const result = await think({ board, selected: ["i1"], text: "Parents review notes", context: ["notes app"], engine: "gemini", preview: true }, new AbortController().signal);
      assert.deepEqual(result, { board: updated, insight, model: "fw/fake" });
      assert.equal(calls[0].url, STUDIO_ENDPOINT);
      const headers = new Headers(calls[0].init?.headers);
      assert.equal(headers.get("x-spoke-handoff"), "1");
      assert.equal(headers.get("content-type"), "application/json");
      const sent = JSON.parse(String(calls[0].init?.body)) as Record<string, unknown>;
      assert.equal(sent.engine, "gemini");
      assert.equal(sent.preview, true);
      assert.equal(sent.text, "Parents review notes");

      const brief = await writeBrief({ board, title: "Notes", intent: "Plan", destination: "codex", engine: "nexus" }, new AbortController().signal);
      assert.equal(brief, "# Brief\n\n- Grounded");
      assert.equal(calls[1].url, BRIEF_ENDPOINT);
      assert.equal(JSON.parse(String(calls[1].init?.body)).destination, "codex");

      await assert.rejects(() => writeBrief({ board, title: "Notes", intent: "Plan", destination: "boom", engine: "nexus" }, new AbortController().signal), /brief_failed/);
      await assert.rejects(() => writeBrief({ board, title: "Notes", intent: "Plan", destination: "garbled", engine: "nexus" }, new AbortController().signal), /invalid_response/);
      await assert.rejects(() => think({ board, selected: [], text: "", context: [], engine: "other" as never }, new AbortController().signal), /invalid_request/);
      const aborted = new AbortController();
      aborted.abort();
      await assert.rejects(() => think({ board, selected: [], text: "hi", context: [], engine: "nexus" }, aborted.signal), /aborted/);
    },
  );
});

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const FAKE_NEXUS_KEY = "fw-fake-studio-key-0000000000000000";
const FAKE_GEMINI_KEY = "gm-fake-studio-key-0000000000000000";
const TIMEOUT_MS = 400;
const LOOPBACK_URL = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//;
const realFetch = globalThis.fetch.bind(globalThis);

type UpstreamCall = { url: string; headers: Headers; body: Record<string, any> };
type UpstreamHandler = (call: UpstreamCall, init: RequestInit) => Promise<Response>;

let upstreamCalls: UpstreamCall[] = [];
let upstreamHandler: UpstreamHandler = async () => {
  throw new Error("unexpected upstream call");
};

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url === NEXUS_URL || url.startsWith("https://generativelanguage.googleapis.com/")) {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const rawBody = typeof init?.body === "string" ? init.body : "";
    const call: UpstreamCall = { url, headers, body: JSON.parse(rawBody) as Record<string, any> };
    upstreamCalls.push(call);
    return upstreamHandler(call, init ?? {});
  }
  if (LOOPBACK_URL.test(url)) return realFetch(input as RequestInfo, init);
  throw new Error("blocked non-local fetch");
}) as typeof fetch;

function sseLine(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sseResponse(chunks: string[]): Response {
  return new Response(streamOf(chunks), { status: 200, headers: { "content-type": "text/event-stream" } });
}

function nexusStream(content: string, model = "fw/nexus-fake", size = 19): Response {
  const chunks: string[] = [];
  for (let index = 0; index < content.length; index += size) chunks.push(content.slice(index, index + size));
  const wire = [
    ": keepalive\n\n",
    ...chunks.map((piece, index) => sseLine({ model: index === 0 ? model : undefined, choices: [{ delta: { content: piece } }] })),
    "data: [DONE]\n\n",
  ].join("");
  const pieces: string[] = [];
  for (let index = 0; index < wire.length; index += 23) pieces.push(wire.slice(index, index + 23));
  return sseResponse(pieces);
}

function geminiStream(content: string, model = "gemini-fake-001", size = 17): Response {
  const wire: string[] = [];
  for (let index = 0; index < content.length; index += size) {
    const piece = content.slice(index, index + size);
    wire.push(sseLine({ modelVersion: index === 0 ? model : undefined, candidates: [{ content: { role: "model", parts: [{ text: piece }] } }] }));
  }
  return sseResponse(wire);
}

function studioPlanJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    patches: [{ op: "add", text: "Parents review notes", kind: "action", ref: "n1" }],
    layout: [{ id: "n1", x: 340, y: 0, w: 260, h: 170, color: "#dbeafe", visual: { shape: "screen", icon: "message-square", lines: ["Weekly digest"] } }],
    insight: {
      summary: "A classroom notes app moving toward a parent digest.",
      decisions: ["Teachers assign quizzes"],
      questions: ["How are notes graded?"],
      considerations: ["Parent access needs privacy rules."],
    },
    confidence: 0.88,
    ...overrides,
  });
}

let server: ViteDevServer;
let fixtureDir = "";
let base = "";
const savedEnv: Record<string, string | undefined> = {};

async function post(pathname: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; text: string; json: any }> {
  const response = await realFetch(`${base}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base, "x-spoke-handoff": "1", ...headers },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, text, json };
}

async function get(pathname: string, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  const response = await realFetch(`${base}${pathname}`, { headers });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

function studioBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    board: { items: [item("i1", "Teachers assign quizzes", { x: 0, y: 0 })], edges: [] },
    selected: ["i1"],
    text: "Students upload notes after that, then parents review notes",
    context: ["we are building a classroom notes app"],
    engine: "nexus",
    preview: false,
    ...overrides,
  };
}

before(async () => {
  for (const name of ["FIREWORKS_API_KEY", "GEMINI_API_KEY", "LOCALAPPDATA", "SPOKE_GEMINI_MODEL", "SPOKE_FIREWORKS_MODEL"]) savedEnv[name] = process.env[name];
  fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "spoke-studio-it-"));
  const emptyLocal = path.join(fixtureDir, "localappdata");
  await fs.mkdir(emptyLocal, { recursive: true });
  process.env.FIREWORKS_API_KEY = FAKE_NEXUS_KEY;
  process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  process.env.LOCALAPPDATA = emptyLocal;
  delete process.env.SPOKE_GEMINI_MODEL;
  delete process.env.SPOKE_FIREWORKS_MODEL;
  server = await createServer({
    configFile: false,
    root: PROJECT_ROOT,
    cacheDir: path.join(fixtureDir, "vite-cache"),
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: "silent",
    plugins: [studioPlugin({ timeoutMs: TIMEOUT_MS })],
    server: { host: "127.0.0.1", port: 0, strictPort: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address === "object" && address.port > 0);
  base = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await server?.close().catch(() => undefined);
  globalThis.fetch = realFetch;
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  if (fixtureDir) await fs.rm(fixtureDir, { recursive: true, force: true });
});

test("engines reports configured providers and guards the endpoint", async () => {
  const both = await get(ENGINES_ENDPOINT);
  assert.equal(both.status, 200);
  assert.deepEqual(both.json, { nexus: true, gemini: true });

  const crossOrigin = await get(ENGINES_ENDPOINT, { origin: "http://evil.example" });
  assert.equal(crossOrigin.status, 403);
  assert.equal(crossOrigin.json.ok, false);
  const postEngines = await post(ENGINES_ENDPOINT, {});
  assert.equal(postEngines.status, 405);

  delete process.env.FIREWORKS_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const none = await get(ENGINES_ENDPOINT);
    assert.deepEqual(none.json, { nexus: false, gemini: false });
  } finally {
    process.env.FIREWORKS_API_KEY = FAKE_NEXUS_KEY;
    process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  }
});

test("studio guards requests before touching any provider", async () => {
  upstreamCalls = [];
  const noHeader = await post(STUDIO_ENDPOINT, studioBody(), { "x-spoke-handoff": "" });
  assert.equal(noHeader.status, 403);
  const wrongOrigin = await post(STUDIO_ENDPOINT, studioBody(), { origin: "http://evil.example" });
  assert.equal(wrongOrigin.status, 403);
  const crossSite = await post(STUDIO_ENDPOINT, studioBody(), { "sec-fetch-site": "cross-site" });
  assert.equal(crossSite.status, 403);
  const wrongType = await post(STUDIO_ENDPOINT, studioBody(), { "content-type": "text/plain" });
  assert.equal(wrongType.status, 403);
  const getStudio = await get(STUDIO_ENDPOINT);
  assert.equal(getStudio.status, 405);
  const badEngine = await post(STUDIO_ENDPOINT, studioBody({ engine: "other" }));
  assert.equal(badEngine.status, 400);
  assert.equal(badEngine.json.error.code, "invalid_request");
  const badJson = await realFetch(`${base}${STUDIO_ENDPOINT}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base, "x-spoke-handoff": "1" },
    body: "{nope",
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error.code, "invalid_json");
  assert.equal(upstreamCalls.length, 0);
});

test("studio streams a Nexus plan into patches, layout and insight", async () => {
  upstreamCalls = [];
  upstreamHandler = async () => nexusStream(studioPlanJson());
  const result = await post(STUDIO_ENDPOINT, studioBody());
  assert.equal(result.status, 200);
  assert.equal(result.json.model, "fw/nexus-fake");
  assert.equal(result.json.board.items.length, 2);
  const added = result.json.board.items.find((entry: any) => entry.text === "Parents review notes");
  assert.ok(added);
  assert.deepEqual({ x: added.x, y: added.y, w: added.w, h: added.h, color: added.color, kind: added.kind, status: added.status }, { x: 340, y: 0, w: 260, h: 170, color: "#dbeafe", kind: "action", status: "accepted" });
  assert.deepEqual(added.visual, { shape: "screen", icon: "message-square", lines: ["Weekly digest"] });
  assert.equal(result.json.insight.summary, "A classroom notes app moving toward a parent digest.");
  assert.deepEqual(result.json.insight.considerations, ["Parent access needs privacy rules."]);
  assert.deepEqual(result.json.board.insight, result.json.insight);
  assert.equal(result.text.includes(FAKE_NEXUS_KEY), false);

  assert.equal(upstreamCalls.length, 1);
  const call = upstreamCalls[0];
  assert.equal(call.url, NEXUS_URL);
  assert.equal(call.headers.get("authorization"), `Bearer ${FAKE_NEXUS_KEY}`);
  assert.equal(call.body.model, "auto");
  assert.equal(call.body.stream, true);
  assert.equal(call.body.response_format.type, "json_schema");
  assert.equal(call.body.response_format.json_schema.name, "spoke_studio_plan");
  assert.equal(call.body.messages[0].role, "system");
  const sent = JSON.parse(call.body.messages[1].content);
  assert.equal(sent.speech, "Students upload notes after that, then parents review notes");
  assert.deepEqual(sent.selected, ["i1"]);
  assert.equal(sent.items[0].id, "i1");
  assert.equal(sent.preview, false);
});

test("Studio sends only the surviving request after a same-turn retraction", async () => {
  upstreamCalls = [];
  upstreamHandler = async () => nexusStream(studioPlanJson({ patches: [], layout: [] }));
  const result = await post(STUDIO_ENDPOINT, studioBody({ text: "What about medals? Nah, skip medals for now. Never send rankings." }));
  assert.equal(result.status, 200);
  assert.equal(JSON.parse(upstreamCalls[0].body.messages[1].content).speech, "Never send rankings.");
});

test("Nexus fields use one editable feature and keep evidence and tentative fields out of scope", async () => {
  upstreamCalls = [];
  const fields = { op: "fields", subject: "Trip overview", fields: ["Destination", "Departure", "Platform"], status: "accepted", ref: "trip" };
  const text = "The trip overview shows destination, departure and platform. Maybe also show the fare. I missed a connection.";
  const evidence = "Traveler missed a connection";
  const insight = { summary: "Trip planner", decisions: ["Show the trip overview"], questions: [], considerations: [] };
  const patches = [fields, { op: "add", text: "Show fare", status: "proposed", kind: "feature" }, { op: "evidence", text: evidence }];
  upstreamHandler = async () => nexusStream(studioPlanJson({ patches, layout: [], insight }));
  const result = await post(STUDIO_ENDPOINT, studioBody({ text, board: { items: [], edges: [] }, selected: [] }));
  assert.equal(result.status, 200);
  const call = upstreamCalls[0].body;
  assert.equal(call.model, "auto");
  assert.match(call.messages[0].content, /"op":"fields"/);
  assert.match(JSON.stringify(call.response_format.json_schema.schema), /"evidence"/);
  const board = result.json.board;
  assert.equal(board.items.length, 2);
  assert.equal(board.items[0].text, "Trip overview: Destination; Departure; Platform");
  assert.deepEqual(board.insight.considerations, [evidence]);
  const id = board.items[0].id;
  upstreamHandler = async () => nexusStream(studioPlanJson({ patches: [
    { op: "fields", id, subject: fields.subject, fields: ["Destination", "Arrival", "Platform"] },
  ], layout: [], insight }));
  const edited = await post(STUDIO_ENDPOINT, studioBody({ board, selected: [id], text: "Actually arrival instead of departure" }));
  const next = edited.json.board;
  assert.equal(next.items.length, 2);
  assert.equal(next.items[0].id, id);
  assert.equal(next.items[0].status, "accepted");
  assert.deepEqual(next.insight.considerations, [evidence]);
  const prompt = buildBriefMessages({ board: next, title: "Trips", intent: "Build", destination: "other", engine: "nexus" });
  assert.match(prompt.user, /Trip overview: Destination; Arrival; Platform/);
  assert.doesNotMatch(prompt.user, /missed a connection|fare|Departure/i);
});

test("Nexus corrects an accidental duplicate then keeps brainstorm alternatives out of the brief", async () => {
  upstreamCalls = [];
  const board = boardOf([item("i1", "Food delivery", { kind: "goal" })]);
  upstreamHandler = async () => nexusStream(studioPlanJson({
    patches: [{ op: "add", text: "Restaurant discovery", ref: "replacement", kind: "goal" }],
    layout: [], insight: { summary: "Explore restaurants nearby." },
  }));
  const pivot = await post(STUDIO_ENDPOINT, studioBody({
    board, text: "Replace this with restaurant discovery", context: ["User: Food delivery"],
  }));
  assert.equal(pivot.status, 200);
  assert.deepEqual(pivot.json.board.items.map((i: Item) => [i.id, i.text]), [["i1", "Restaurant discovery"]]);
  const options = ["Swipe through places", "Browse a map", "Follow neighborhood lists"];
  upstreamHandler = async () => nexusStream(studioPlanJson({
    patches: [
      ...options.map((text, i) => ({ op: "add", ref: `a${i}`, text, status: "accepted" })),
      { op: "decision", id: "a0" }, { op: "reject", id: "i1" },
      { op: "connect", from: "i1", to: "a0" },
    ],
    layout: [{ id: "i1", x: 500 }, ...options.map((_, i) => ({ id: `a${i}`, x: 0, y: 0 }))],
    insight: { summary: "Three options to explore." },
  }));
  const result = await post(STUDIO_ENDPOINT, studioBody({
    board: pivot.json.board, text: "Let's explore three different ways of doing that.",
    context: ["User: Replace this with restaurant discovery"],
  }));
  assert.equal(result.status, 200);
  assert.match(upstreamCalls[1].body.messages[0].content, /BRAINSTORMING/);
  const next: Board = result.json.board;
  assert.deepEqual(next.items[0], pivot.json.board.items[0]);
  assert.deepEqual(next.items.slice(1).map(i => i.status), ["proposed", "proposed", "proposed"]);
  assert.equal(next.edges.length, 1);
  assertNoOverlap(next);
  const brief = buildBriefMessages({ board: next, title: "Explore", intent: "", engine: "nexus", destination: "t3" });
  assert.match(brief.user, /Restaurant discovery/);
  for (const text of ["Food delivery", ...options]) assert.equal(brief.user.includes(text), false);
});

test("a burst of patches delivers its latest preview before the next upstream chunk", async () => {
  let writer!: ReadableStreamDefaultController<Uint8Array>;
  const chunk = (content: string) => encoder.encode(sseLine({ choices: [{ delta: { content } }] }));
  upstreamHandler = async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      writer = controller;
      controller.enqueue(chunk('{"patches":[{"op":"add","text":"First"},'));
      controller.enqueue(chunk('{"op":"add","text":"Second"},'));
      controller.enqueue(chunk('{"op":"add","text":"Third"}],"layout":[],'));
    },
  }));
  const response = await realFetch(base + STUDIO_ENDPOINT, {
    method: "POST",
    headers: { origin: base, "x-spoke-handoff": "1", "content-type": "application/json", accept: "application/x-ndjson" },
    body: JSON.stringify(studioBody({ text: "First, second, third" })), signal: AbortSignal.timeout(3000),
  });
  const sizes: number[] = [];
  const result = await readStudioStream(response, new AbortController().signal, board => {
    sizes.push(board.items.length);
    if (board.items.length === 4) {
      writer.enqueue(chunk('"insight":{"summary":"Three additions"},"confidence":1}'));
      writer.close();
    }
  });
  assert.deepEqual(sizes, [2, 4]);
  assert.equal(result.insight.summary, "Three additions");
});

test("a streamed Nexus board appears before the final insight and cannot commit on truncation", async () => {
  const json = studioPlanJson();
  const split = json.indexOf('"insight"');
  for (const truncated of [false, true]) {
    let writer!: ReadableStreamDefaultController<Uint8Array>;
    upstreamHandler = async () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        writer = controller;
        controller.enqueue(encoder.encode(sseLine({ choices: [{ delta: { content: json.slice(0, split) } }] })));
      },
    }), { headers: { "content-type": "text/event-stream" } });
    const response = await realFetch(base + STUDIO_ENDPOINT, {
      method: "POST",
      headers: { origin: base, "x-spoke-handoff": "1", "content-type": "application/json", accept: "application/x-ndjson" },
      body: JSON.stringify(studioBody()),
      signal: AbortSignal.timeout(3000),
    });
    let previews = 0;
    const result = readStudioStream(response, new AbortController().signal, board => {
      previews++;
      assert.ok(board.items.some(i => i.text === "Parents review notes"));
      assert.equal(board.insight, undefined);
      const choice = truncated ? { delta: {}, finish_reason: "length" } : { delta: { content: json.slice(split) } };
      writer.enqueue(encoder.encode(sseLine({ choices: [choice] }) + "data: [DONE]\n\n"));
      writer.close();
    });
    if (truncated) await assert.rejects(result, /completion_truncated/);
    else assert.match((await result).insight.summary, /classroom notes/);
    assert.equal(previews, 1);
  }
});

test("Nexus reports token exhaustion without applying a partial plan or leaking its contents", async () => {
  upstreamCalls = [];
  upstreamHandler = async () => sseResponse([
    sseLine({ choices: [{ delta: { content: '{"patches":[{"op":"add","text":"partial-canary"},' } }] }),
    sseLine({ choices: [{ delta: {}, finish_reason: "length" }] }),
    "data: [DONE]\n\n",
  ]);
  const result = await post(STUDIO_ENDPOINT, studioBody());
  assert.equal(result.status, 502);
  assert.equal(result.json.error.code, "completion_truncated");
  assert.equal(result.json.board, undefined);
  assert.equal(result.text.includes("partial-canary"), false);
  assert.equal(upstreamCalls.length, 1);
  assert.ok(upstreamCalls[0].body.max_tokens > 2800);
});

test("studio falls back to json_object when Nexus rejects the schema", async () => {
  const canary = "SCHEMA_REJECTED_CANARY_91bd";
  upstreamCalls = [];
  const modes: string[] = [];
  upstreamHandler = async (call) => {
    const mode = call.body.response_format?.type ?? "";
    modes.push(mode);
    if (mode === "json_schema") {
      return new Response(JSON.stringify({ error: { message: `response_format json_schema is not supported ${canary}` } }), { status: 400 });
    }
    return nexusStream(studioPlanJson({ layout: [], patches: [{ op: "question", text: "How are notes graded?" }], insight: { summary: "Open question added.", decisions: [], questions: ["How are notes graded?"], considerations: [] } }), "fw/nexus-fallback");
  };
  const result = await post(STUDIO_ENDPOINT, studioBody({ text: "How are notes graded?" }));
  assert.equal(result.status, 200);
  assert.deepEqual(modes, ["json_schema", "json_object"]);
  assert.equal(result.json.model, "fw/nexus-fallback");
  assert.equal(result.json.board.items.some((entry: any) => entry.text === "How are notes graded" && entry.kind === "question" && entry.status === "open"), true);
  assert.equal(result.text.includes(canary), false);
  assert.equal(result.text.includes(FAKE_NEXUS_KEY), false);
});

test("studio uses Gemini with schema, configurable model and safe fallback", async () => {
  process.env.SPOKE_GEMINI_MODEL = "gemini-test-model";
  try {
    upstreamCalls = [];
    upstreamHandler = async () => geminiStream(studioPlanJson(), "gemini-test-model-001");
    const result = await post(STUDIO_ENDPOINT, studioBody({ engine: "gemini" }));
    assert.equal(result.status, 200);
    assert.equal(result.json.model, "gemini-test-model-001");
    assert.equal(result.json.board.items.length, 2);
    assert.equal(result.json.board.items[1].visual.shape, "screen");
    assert.equal(result.json.insight.questions[0], "How are notes graded?");
    assert.equal(result.text.includes(FAKE_GEMINI_KEY), false);
    const call = upstreamCalls[0];
    assert.equal(call.url, geminiModelUrl("gemini-test-model"));
    assert.equal(call.url.includes(FAKE_GEMINI_KEY), false);
    assert.equal(call.headers.get("x-goog-api-key"), FAKE_GEMINI_KEY);
    assert.equal(call.body.generationConfig.responseMimeType, "application/json");
    assert.deepEqual(call.body.generationConfig.responseSchema, GEMINI_STUDIO_SCHEMA);
    assert.equal(call.body.systemInstruction.parts[0].text, STUDIO_SYSTEM);
    assert.equal(JSON.parse(call.body.contents[0].parts[0].text).speech, "Students upload notes after that, then parents review notes");

    upstreamCalls = [];
    const seen: string[] = [];
    upstreamHandler = async (call) => {
      const schema = call.body.generationConfig.responseSchema !== undefined;
      seen.push(schema ? "schema" : "json");
      if (schema) return new Response(JSON.stringify({ error: { message: "Invalid JSON payload received. Unknown name responseSchema" } }), { status: 400 });
      return geminiStream(studioPlanJson(), "gemini-test-model-002");
    };
    const fallback = await post(STUDIO_ENDPOINT, studioBody({ engine: "gemini" }));
    assert.equal(fallback.status, 200);
    assert.deepEqual(seen, ["schema", "json"]);
    assert.equal(upstreamCalls[1].body.generationConfig.responseMimeType, "application/json");
    assert.equal(fallback.json.model, "gemini-test-model-002");
  } finally {
    delete process.env.SPOKE_GEMINI_MODEL;
  }
});

test("studio summarises the board without edits when there is no speech", async () => {
  upstreamCalls = [];
  upstreamHandler = async () =>
    nexusStream(
      studioPlanJson({
        insight: { summary: "The board holds one accepted action for assigning quizzes.", decisions: ["Teachers assign quizzes"], questions: [], considerations: ["Nothing yet about grading."] },
      }),
    );
  const result = await post(STUDIO_ENDPOINT, studioBody({ text: "   ", context: [], selected: [] }));
  assert.equal(result.status, 200);
  assert.equal(result.json.board.items.length, 1);
  assert.equal(result.json.board.items[0].id, "i1");
  assert.equal(result.json.insight.summary, "The board holds one accepted action for assigning quizzes.");
  const sent = JSON.parse(upstreamCalls[0].body.messages[1].content);
  assert.equal(sent.mode, "summarize_board_only");
  assert.equal(sent.speech, "");
  assert.deepEqual(sent.transcript, []);
});

test("studio preview skips insight, keeps previous insight and asks for fewer tokens", async () => {
  const previous: Insight = { summary: "Earlier read.", decisions: ["Teachers assign quizzes"], questions: [], considerations: [] };
  upstreamCalls = [];
  upstreamHandler = async () => nexusStream(studioPlanJson());
  const body = studioBody({ preview: true, board: { items: [item("i1", "Teachers assign quizzes")], edges: [], insight: previous } });
  const result = await post(STUDIO_ENDPOINT, body);
  assert.equal(result.status, 200);
  assert.deepEqual(result.json.insight, emptyInsight());
  assert.deepEqual(result.json.board.insight, previous);
  assert.equal(result.json.board.items.length, 2);
  assert.ok(upstreamCalls[0].body.max_tokens <= 1000);
  const sent = JSON.parse(upstreamCalls[0].body.messages[1].content);
  assert.equal(sent.preview, true);
  assert.equal(sent.previousInsight.summary, "Earlier read.");
  assert.equal(upstreamCalls[0].body.messages[0].content.includes("previousInsight"), true);
});

test("studio keeps previous insight when the model returns none", async () => {
  const previous: Insight = { summary: "Earlier read.", decisions: ["Teachers assign quizzes"], questions: [], considerations: [] };
  upstreamHandler = async () => nexusStream(studioPlanJson({ insight: { summary: "", decisions: [], questions: [], considerations: [] } }));
  const result = await post(STUDIO_ENDPOINT, studioBody({ board: { items: [item("i1", "Teachers assign quizzes")], edges: [], insight: previous } }));
  assert.equal(result.status, 200);
  assert.deepEqual(result.json.insight, previous);
  assert.deepEqual(result.json.board.insight, previous);
  assert.equal(result.json.board.items.length, 2);
});

test("studio hides upstream details and reports unusable output or missing keys safely", async () => {
  const canary = "SECRET_STUDIO_CANARY_5c1e";
  upstreamCalls = [];
  upstreamHandler = async () => new Response(JSON.stringify({ error: { message: `invalid api key ${canary}`, code: "permission_denied" } }), { status: 401 });
  const denied = await post(STUDIO_ENDPOINT, studioBody());
  assert.equal(denied.status, 502);
  assert.deepEqual(denied.json, { ok: false, error: { code: "provider_error", message: "The studio service could not complete the request." } });
  assert.equal(denied.text.includes(canary), false);
  assert.equal(denied.text.includes(FAKE_NEXUS_KEY), false);

  const geminiDenied = await post(STUDIO_ENDPOINT, studioBody({ engine: "gemini" }));
  assert.equal(geminiDenied.status, 502);
  assert.equal(geminiDenied.text.includes(canary), false);

  upstreamHandler = async () => nexusStream("I think we should add a leaderboard!");
  const garbled = await post(STUDIO_ENDPOINT, studioBody());
  assert.equal(garbled.status, 502);
  assert.deepEqual(garbled.json, { ok: false, error: { code: "invalid_model_output", message: "The studio service returned an unusable result." } });
  assert.equal(garbled.text.includes("leaderboard"), false);

  delete process.env.FIREWORKS_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const noNexus = await post(STUDIO_ENDPOINT, studioBody());
    assert.equal(noNexus.status, 503);
    assert.deepEqual(noNexus.json, { ok: false, error: { code: "provider_unavailable", message: "Fireworks is not configured on this machine." } });
    const noGemini = await post(STUDIO_ENDPOINT, studioBody({ engine: "gemini" }));
    assert.equal(noGemini.status, 503);
    assert.deepEqual(noGemini.json, { ok: false, error: { code: "provider_unavailable", message: "Gemini is not configured on this machine." } });
  } finally {
    process.env.FIREWORKS_API_KEY = FAKE_NEXUS_KEY;
    process.env.GEMINI_API_KEY = FAKE_GEMINI_KEY;
  }
});

test("studio times out a stalled provider and aborts upstream on disconnect", async () => {
  upstreamCalls = [];
  upstreamHandler = (_call, init) =>
    new Promise<Response>((_resolve, reject) => {
      const abort = () => reject(new DOMException("stalled with secret detail", "AbortError"));
      if (init.signal?.aborted) abort();
      else init.signal?.addEventListener("abort", abort, { once: true });
    });
  const started = Date.now();
  const stalled = await post(STUDIO_ENDPOINT, studioBody());
  const elapsed = Date.now() - started;
  assert.equal(stalled.status, 504);
  assert.deepEqual(stalled.json, { ok: false, error: { code: "timeout", message: "The studio request timed out." } });
  assert.equal(stalled.text.includes("secret detail"), false);
  assert.equal(stalled.text.includes(FAKE_NEXUS_KEY), false);
  assert.ok(elapsed >= TIMEOUT_MS - 30, `elapsed ${elapsed}ms`);
  assert.ok(elapsed < 5000, `elapsed ${elapsed}ms`);

  let upstreamAborted = false;
  let sawRequest = false;
  upstreamHandler = async (_call, init) => {
    sawRequest = true;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(sseLine({ model: "fw/slow", choices: [{ delta: { content: '{"patches":[' } }] })));
        init.signal?.addEventListener("abort", () => {
          upstreamAborted = true;
          controller.error(new DOMException("aborted", "AbortError"));
        });
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  const client = new AbortController();
  const pending = realFetch(`${base}${STUDIO_ENDPOINT}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base, "x-spoke-handoff": "1" },
    body: JSON.stringify(studioBody()),
    signal: client.signal,
  });
  pending.catch(() => undefined);
  for (let wait = 0; wait < 100 && !sawRequest; wait++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(sawRequest, true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  client.abort();
  for (let wait = 0; wait < 100 && !upstreamAborted; wait++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(upstreamAborted, true);
});

test("large briefs retain exact scope, open questions and dependencies with a single summary request", async () => {
  const items = Array.from({ length: 256 }, (_, i) => item(`i${i}`, `Step ${i}`));
  items[255] = item("i255", "What about mobile?", { status: "open", visual: { shape: "screen", lines: ["Name", "Continue"] } });
  items.push(item("old", "Obsolete feature", { status: "rejected" }));
  const board = boardOf(items, [
    { id: "e1", from: "i0", to: "i255", label: "depends on" },
    { id: "e2", from: "old", to: "i0", label: "discarded link" },
  ]);
  upstreamCalls = [];
  upstreamHandler = async () => nexusStream("# Overview", "fw/summary");
  const result = await post(BRIEF_ENDPOINT, { board, engine: "nexus" });
  assert.equal(result.status, 200);
  assert.equal(upstreamCalls.length, 1);
  assert.equal(JSON.parse(upstreamCalls[0].body.messages[1].content).items.length, 256);
  assert.match(result.json.brief, /^# Overview\n\n## Scope reference/);
  assert.match(result.json.brief, /256 \[open, action\]: What about mobile\?\n  - Name\n  - Continue/);
  assert.match(result.json.brief, /1 -> 256: depends on/);
  assert.doesNotMatch(result.json.brief, /Obsolete|discarded/);
  const oversized = boardOf(items.map(i => ({ ...i, text: "x".repeat(400) })));
  assert.equal((await post(BRIEF_ENDPOINT, { board: oversized, engine: "nexus" })).status, 413);
  assert.equal(upstreamCalls.length, 1);
});

test("brief streams grounded markdown from active items only for Nexus and Gemini", async () => {
  const board = {
    items: [
      item("i1", "Teachers assign quizzes", { kind: "action" }),
      item("i2", "How are notes graded?", { kind: "question", status: "open" }),
      item("i3", "Maybe add a leaderboard", { kind: "feature", status: "proposed" }),
      item("i4", "Parent portal later", { kind: "feature", status: "deferred" }),
      item("i5", "No public chat", { kind: "constraint", status: "rejected" }),
    ],
    edges: [
      { id: "e1", from: "i1", to: "i2", label: "raises" },
      { id: "e2", from: "i1", to: "i4", label: "later" },
    ],
  };
  const markdown = "# Classroom Notes\n\n## Goal\n\nGive teachers a fast way to assign and review quizzes.\n\n## Open questions\n\n- How are notes graded?\n";
  upstreamCalls = [];
  upstreamHandler = async () => nexusStream(markdown, "fw/nexus-brief");
  const brief = await post(BRIEF_ENDPOINT, { board, title: "Classroom Notes", intent: "Ship an MVP", destination: "cursor", engine: "nexus" });
  assert.equal(brief.status, 200);
  assert.deepEqual(brief.json, { brief: markdown.trim(), model: "fw/nexus-brief" });
  assert.equal(brief.text.includes(FAKE_NEXUS_KEY), false);
  const call = upstreamCalls[0];
  assert.equal(call.url, NEXUS_URL);
  assert.equal(call.body.stream, true);
  assert.equal("response_format" in call.body, false);
  assert.equal(call.body.messages[0].content, BRIEF_SYSTEM);
  const sent = JSON.parse(call.body.messages[1].content);
  assert.deepEqual(sent.items.map((entry: any) => entry.id), ["i1", "i2"]);
  assert.deepEqual(sent.edges, [{ from: "i1", to: "i2", label: "raises" }]);
  assert.equal(sent.title, "Classroom Notes");
  assert.equal(sent.intent, "Ship an MVP");
  assert.equal(sent.destination, "cursor");
  assert.equal(sent.destinationLabel, "Cursor");
  assert.equal("transcript" in sent, false);

  upstreamCalls = [];
  upstreamHandler = async () => geminiStream("# Classroom Notes\n\n## Summary\n\nTeachers assign quizzes and grading is still open.", "gemini-brief-001");
  const gemini = await post(BRIEF_ENDPOINT, { board, title: "Classroom Notes", intent: "Ship an MVP", destination: "t3", engine: "gemini" });
  assert.equal(gemini.status, 200);
  assert.deepEqual(gemini.json, { brief: "# Classroom Notes\n\n## Summary\n\nTeachers assign quizzes and grading is still open.", model: "gemini-brief-001" });
  const gcall = upstreamCalls[0];
  assert.equal(gcall.url, geminiModelUrl(DEFAULT_GEMINI_MODEL));
  assert.equal(gcall.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse");
  assert.equal(gcall.headers.get("x-goog-api-key"), FAKE_GEMINI_KEY);
  assert.equal("responseMimeType" in gcall.body.generationConfig, false);
  assert.equal("responseSchema" in gcall.body.generationConfig, false);
  const gsent = JSON.parse(gcall.body.contents[0].parts[0].text);
  assert.deepEqual(gsent.items.map((entry: any) => entry.id), ["i1", "i2"]);
  assert.equal(gsent.destinationLabel, "T3 Code");
  assert.equal(gemini.text.includes(FAKE_GEMINI_KEY), false);

  upstreamHandler = async () => sseResponse([sseLine({ model: "fw/empty", choices: [{ delta: { content: "   " } }] }), "data: [DONE]\n\n"]);
  const empty = await post(BRIEF_ENDPOINT, { board, title: "Classroom Notes", intent: "", destination: "other", engine: "nexus" });
  assert.equal(empty.status, 502);
  assert.equal(empty.json.error.code, "invalid_model_output");

  const forbidden = await post(BRIEF_ENDPOINT, { board, title: "x", engine: "nexus" }, { "x-spoke-handoff": "" });
  assert.equal(forbidden.status, 403);
  const bad = await post(BRIEF_ENDPOINT, { board, title: "x", engine: "nope" });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, "invalid_request");

  const callsBefore = upstreamCalls.length;
  const oversizeText = await post(BRIEF_ENDPOINT, {
    board: { items: [item("i1", "x".repeat(MAX_BRIEF_TEXT_CHARS + 1))], edges: [] },
    title: "Notes",
    intent: "",
    destination: "other",
    engine: "nexus",
  });
  assert.equal(oversizeText.status, 400);
  assert.deepEqual(oversizeText.json, { ok: false, error: { code: "invalid_request", message: "Request body is not a valid brief request." } });
  const oversizeCount = await post(BRIEF_ENDPOINT, {
    board: { items: Array.from({ length: MAX_BRIEF_ITEMS + 1 }, (_, index) => item(`i${index + 1}`, `Thought ${index + 1}`)), edges: [] },
    title: "Notes",
    intent: "",
    destination: "other",
    engine: "nexus",
  });
  assert.equal(oversizeCount.status, 400);
  assert.equal(oversizeCount.json.error.code, "invalid_request");
  assert.equal(upstreamCalls.length, callsBefore);
});
