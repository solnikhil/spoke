import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PATCH_SCHEMA,
  STABLE_PREFIX,
  applyPatches,
  buildMessages,
  collectCompletion,
  createSseParser,
  parseInterpretRequest,
  parseInterpretResponse,
  parseModelOutput,
  parsePatches,
  parseSse,
  refine,
  selectNeighborhood,
} from "./inference.ts";
import type { Patch } from "./inference.ts";
import type { Board, Edge, Item } from "./model.ts";

const empty = (): Board => ({ items: [], edges: [] });

const overlap = (a: Item, b: Item): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const noOverlap = (board: Board): void => {
  for (let i = 0; i < board.items.length; i++) {
    for (let j = i + 1; j < board.items.length; j++) {
      assert.equal(overlap(board.items[i], board.items[j]), false);
    }
  }
};

const sse = (payload: unknown): string => `data: ${JSON.stringify(payload)}\n\n`;

const streamOf = (chunks: string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
};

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

test("schema and parsers accept small operations and reject malformed results", () => {
  assert.equal((PATCH_SCHEMA as Record<string, unknown>).type, "object");
  const parsed = parsePatches({
    patches: [
      { op: "add", text: "Students upload notes", kind: "action", ref: "n1" },
      { op: "connect", from: "n1", to: "i1", label: "then" },
      { op: "group", ids: ["n1", "i1"] },
      { op: "ungroup", id: "n1" },
      { op: "defer", ids: ["i1", "i2"] },
      { op: "question", text: "How are notes graded?" },
      { op: "decision", id: "i1" },
    ],
  });
  assert.equal(parsed.length, 8);
  assert.equal(parsed[0].op, "add");
  assert.equal(parsed[4].op, "defer");
  assert.equal(parsed[5].op, "defer");
  assert.equal(parsed[3].op, "group");
  assert.deepEqual(parsed[3], { op: "group", ids: ["n1"], ungroup: true });
  assert.equal(parsed[6].op, "question");
  assert.equal(parsed[7].op, "decision");
  assert.throws(() => parsePatches({ patches: [{ op: "explode" }] }));
  assert.throws(() => parsePatches({ patches: [{ op: "connect", from: "i1" }] }));
  assert.throws(() => parsePatches({ patches: [{ op: "add", text: "" }] }));
  assert.throws(() => parsePatches({ patches: [{ op: "question" }] }));
  assert.throws(() => parsePatches({ patches: new Array(25).fill({ op: "defer", id: "i1" }) }));
  assert.throws(() => parsePatches({ nope: [] }));
  const fenced = parseModelOutput("```json\n{\"patches\":[{\"op\":\"question\",\"text\":\"How?\"}]}\n```");
  assert.deepEqual(fenced, [{ op: "question", text: "How?" }]);
  assert.throws(() => parseModelOutput("not json"));
  assert.throws(() => parseModelOutput("{\"patches\":[{\"op\":\"nope\"}]}"));
  assert.throws(() => parseInterpretResponse({ patches: [], model: "" }));
});

test("prompt prefix is stable and messages carry only semantic board context", () => {
  const request = {
    board: {
      items: [
        { id: "i1", text: "Teachers assign quizzes", x: 900, y: 700, w: 333, h: 140, color: "#abcdef", kind: "action", status: "accepted", group: "g1" },
      ],
      edges: [],
    },
    text: "Students upload notes",
    selected: ["i1"],
    session: "s1",
  };
  const messages = buildMessages(request);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[0].content, STABLE_PREFIX);
  assert.equal(messages[1].role, "user");
  const user = JSON.parse(messages[1].content) as Record<string, unknown>;
  assert.equal(user.utterance, "Students upload notes");
  assert.deepEqual(user.selected, ["i1"]);
  assert.deepEqual(user.items, [{ id: "i1", text: "Teachers assign quizzes", kind: "action", status: "accepted", group: "g1" }]);
  assert.equal(messages[1].content.includes("900"), false);
  assert.equal(messages[1].content.includes("abcdef"), false);
});

test("patches add, connect, group, question and decision with model geometry", () => {
  const before = empty();
  const snapshot = JSON.stringify(before);
  const patches = parsePatches({
    patches: [
      { op: "add", text: "Teachers assign quizzes.", kind: "action", ref: "n1" },
      { op: "add", text: "Students upload notes", kind: "action", ref: "n2" },
      { op: "connect", from: "n1", to: "n2", label: "then" },
      { op: "group", ids: ["n1", "n2"] },
      { op: "question", text: "How are notes graded?" },
      { op: "decision", text: "Use local storage", after: "n2" },
    ],
  });
  const board = applyPatches(before, patches);
  assert.equal(JSON.stringify(before), snapshot);
  assert.equal(board.items.length, 4);
  const [teacher, upload, question, decision] = board.items;
  assert.equal(teacher.id, "i1");
  assert.equal(teacher.text, "Teachers assign quizzes");
  assert.equal(teacher.kind, "action");
  assert.equal(teacher.status, "accepted");
  assert.equal(upload.id, "i2");
  assert.equal(upload.x, teacher.x + teacher.w + 80);
  assert.equal(question.kind, "question");
  assert.equal(question.status, "open");
  assert.equal(question.color, "#fef9c3");
  assert.equal(decision.kind, "decision");
  assert.equal(decision.status, "accepted");
  assert.equal(teacher.group, "g1");
  assert.equal(upload.group, "g1");
  assert.equal(question.group, undefined);
  assert.equal(board.edges.length, 1);
  assert.deepEqual(board.edges[0], { id: "e1", from: "i1", to: "i2", label: "then" });
  noOverlap(board);
});

test("duplicate adds and edges are ignored and text-only edits preserve manual layout and color", () => {
  const manual: Board = {
    items: [
      { id: "i7", text: "Teachers assign quizzes", x: 900, y: 700, w: 333, h: 140, color: "#abcdef", kind: "action", status: "accepted", group: "g4" },
      { id: "i8", text: "Students upload notes", x: 1400, y: 700, w: 220, h: 96, color: "#dbeafe", kind: "action", status: "accepted" },
    ],
    edges: [{ id: "e3", from: "i7", to: "i8", label: "then" }],
  };
  const snapshot = JSON.stringify(manual);
  const edited = applyPatches(manual, parsePatches({ patches: [{ op: "edit", id: "i7", text: "Teachers create quizzes" }] }));
  const editedTeacher = edited.items[0];
  assert.equal(editedTeacher.text, "Teachers create quizzes");
  assert.equal(editedTeacher.x, 900);
  assert.equal(editedTeacher.y, 700);
  assert.equal(editedTeacher.w, 333);
  assert.equal(editedTeacher.h, 140);
  assert.equal(editedTeacher.color, "#abcdef");
  assert.equal(editedTeacher.group, "g4");

  const patches = parsePatches({
    patches: [
      { op: "edit", id: "i7", text: "Teachers create quizzes" },
      { op: "add", text: "teachers create quizzes!", kind: "note" },
      { op: "connect", from: "i7", to: "i8" },
      { op: "defer", id: "i8" },
      { op: "edit", id: "i8", status: "accepted" },
      { op: "disconnect", from: "i7", to: "i8" },
      { op: "reject", id: "i7" },
    ],
  });
  const board = applyPatches(manual, patches);
  assert.equal(JSON.stringify(manual), snapshot);
  assert.equal(board.items.length, 2);
  const teacher = board.items[0];
  assert.equal(teacher.text, "Teachers create quizzes");
  assert.equal(teacher.status, "rejected");
  assert.equal(teacher.color, "#e5e7eb");
  assert.equal(teacher.group, undefined);
  assert.equal(board.items[1].status, "accepted");
  assert.equal(board.edges.length, 0);
});

test("supersede replaces in place, retargets edges and retires the old card", () => {
  const base = applyPatches(
    empty(),
    parsePatches({
      patches: [
        { op: "add", text: "Teachers assign quizzes", ref: "a" },
        { op: "add", text: "Students upload notes", ref: "b" },
        { op: "connect", from: "a", to: "b" },
        { op: "group", ids: ["a", "b"] },
      ],
    }),
  );
  const snapshot = JSON.stringify(base);
  const original = base.items[0];
  const patches: Patch[] = parsePatches({
    patches: [{ op: "supersede", id: "i1", text: "Parents review notes", kind: "action" }],
  });
  const next = applyPatches(base, patches);
  assert.equal(JSON.stringify(base), snapshot);
  const old = next.items.find((item) => item.id === "i1");
  const fresh = next.items.find((item) => item.text === "Parents review notes");
  const other = next.items.find((item) => item.id === "i2");
  assert.ok(old);
  assert.ok(fresh);
  assert.ok(other);
  assert.equal(next.items.length, 3);
  assert.equal(fresh.id, "i3");
  assert.equal(fresh.x, original.x);
  assert.equal(fresh.y, original.y);
  assert.equal(fresh.w, original.w);
  assert.equal(fresh.h, original.h);
  assert.equal(fresh.group, "g1");
  assert.equal(old.status, "rejected");
  assert.equal(old.color, "#e5e7eb");
  assert.equal(old.group, undefined);
  assert.ok(old.y > fresh.y + fresh.h);
  assert.equal(next.edges.length, 1);
  assert.equal(next.edges[0].from, fresh.id);
  assert.equal(next.edges[0].to, "i2");
  assert.equal(next.edges.some((edge) => edge.from === "i1" || edge.to === "i1"), false);
  noOverlap(next);

  const again = applyPatches(next, parsePatches({ patches: [{ op: "supersede", id: "i3", text: "Students upload notes" }] }));
  assert.equal(again.items.filter((item) => item.status !== "rejected").length, 1);
  assert.equal(again.items.find((item) => item.id === "i3")?.status, "rejected");
  assert.equal(again.edges.length, 0);
});

test("supersede without an explicit status keeps the old status unless the new wording settles it", () => {
  const card = (text: string, status: Item["status"], kind: Item["kind"] = "feature"): Board => ({
    items: [{ id: "i1", text, x: 0, y: 0, w: 200, h: 100, color: "#dbeafe", kind, status }],
    edges: [],
  });
  const live = (board: Board): Item => {
    const items = board.items.filter((item) => item.status !== "rejected");
    assert.equal(items.length, 1);
    return items[0];
  };

  // Same normalised key: a wording-only change keeps proposed, deferred and open cards as they are.
  const proposed = live(applyPatches(
    card("Consider adding dark mode", "proposed"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "Consider adding a dark mode" }] }),
  ));
  assert.equal(proposed.text, "Consider adding a dark mode");
  assert.equal(proposed.status, "proposed");
  assert.equal(proposed.kind, "feature");

  const deferred = live(applyPatches(
    card("Payments for the team later", "deferred", "note"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "Payments for team later" }] }),
  ));
  assert.equal(deferred.status, "deferred");

  const open = live(applyPatches(
    card("Why do we need a login?", "open", "question"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "Why do we need login?" }] }),
  ));
  assert.equal(open.status, "open");

  const promoted = live(applyPatches(
    card("Consider adding dark mode", "proposed"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "Consider adding a dark mode", status: "accepted" }] }),
  ));
  assert.equal(promoted.status, "accepted");

  // Different wording: the replacement inherits the old status unless the text or kind settles it.
  const reworded = live(applyPatches(
    card("Consider adding dark mode", "proposed"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "Support dark theme" }] }),
  ));
  assert.equal(reworded.text, "Support dark theme");
  assert.equal(reworded.status, "proposed");

  const parked = live(applyPatches(
    card("Payments later", "deferred", "note"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "Build a payments dashboard" }] }),
  ));
  assert.equal(parked.status, "deferred");

  const asked = live(applyPatches(
    card("Add chat", "accepted", "feature"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "How do we moderate chat?" }] }),
  ));
  assert.equal(asked.kind, "question");
  assert.equal(asked.status, "open");

  const decided = live(applyPatches(
    card("Consider chat", "proposed"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "Use matrix for chat", kind: "decision" }] }),
  ));
  assert.equal(decided.status, "accepted");

  const suggested = live(applyPatches(
    card("Use sqlite", "accepted", "decision"),
    parsePatches({ patches: [{ op: "supersede", id: "i1", text: "Consider using postgres" }] }),
  ));
  assert.equal(suggested.status, "proposed");
});

test("overlong item text is clamped instead of rejecting the whole board", () => {
  const long = "x".repeat(2500);
  const item = { id: "i1", text: long, x: 0, y: 0, w: 200, h: 100, color: "#ffffff", kind: "note", status: "accepted" };
  const request = parseInterpretRequest({ board: { items: [item], edges: [] }, text: "Continue" });
  assert.equal(request.board.items[0].text, long.slice(0, 2000));
  assert.equal(request.board.items[0].text.length, 2000);
  assert.throws(() => parseInterpretRequest({ board: { items: [{ ...item, text: 42 }], edges: [] }, text: "Continue" }), /invalid_request/);
  assert.throws(() => parseInterpretRequest({ board: { items: [{ ...item, x: "nope" }], edges: [] }, text: "Continue" }), /invalid_request/);
  assert.throws(() => parseInterpretRequest({ board: { items: [{ ...item, id: "" }], edges: [] }, text: "Continue" }), /invalid_request/);
});

test("group names replace an existing group name and adopt a name on generic groups", () => {
  const member = (id: string, group?: string): Item => ({
    id, text: id, x: 0, y: 0, w: 10, h: 10, color: "#ffffff", kind: "note", status: "accepted", ...(group ? { group } : {}),
  });
  const base: Board = { items: [member("i1", "trust"), member("i2", "trust"), member("i3")], edges: [] };

  const renamed = applyPatches(base, parsePatches({ patches: [{ op: "group", ids: ["i1", "i2", "i3"], name: "privacy" }] }));
  assert.deepEqual(renamed.items.map((item) => item.group), ["privacy", "privacy", "privacy"]);

  const unnamed = applyPatches(base, parsePatches({ patches: [{ op: "group", ids: ["i1", "i2", "i3"] }] }));
  assert.deepEqual(unnamed.items.map((item) => item.group), ["trust", "trust", "trust"]);

  const wider: Board = { items: [...base.items, member("i4", "trust")], edges: [] };
  const sameName = applyPatches(wider, parsePatches({ patches: [{ op: "group", ids: ["i1", "i2", "i3"], name: "Trust" }] }));
  assert.deepEqual(sameName.items.map((item) => item.group), ["trust", "trust", "trust", "trust"]);

  const generic: Board = { items: [member("i1", "g1"), member("i2", "g1"), member("i3")], edges: [] };
  const adopted = applyPatches(generic, parsePatches({ patches: [{ op: "group", ids: ["i1", "i2", "i3"], name: "privacy" }] }));
  assert.deepEqual(adopted.items.map((item) => item.group), ["privacy", "privacy", "privacy"]);

  const other: Board = { items: [...base.items, member("i4", "privacy")], edges: [] };
  const suffixed = applyPatches(other, parsePatches({ patches: [{ op: "group", ids: ["i1", "i2", "i3"], name: "privacy" }] }));
  assert.deepEqual(suffixed.items.map((item) => item.group), ["privacy-1", "privacy-1", "privacy-1", "privacy"]);
});

test("dangling ids are ignored without creating edges, groups or dangling references", () => {
  const base = applyPatches(
    empty(),
    parsePatches({
      patches: [
        { op: "add", text: "Teachers assign quizzes", ref: "a" },
        { op: "add", text: "Students upload notes", ref: "b" },
        { op: "connect", from: "a", to: "b" },
      ],
    }),
  );
  const next = applyPatches(
    base,
    parsePatches({
      patches: [
        { op: "edit", id: "missing", text: "Nothing" },
        { op: "connect", from: "i1", to: "missing" },
        { op: "group", ids: ["i1", "missing"] },
        { op: "defer", id: "missing" },
        { op: "reject", id: "missing" },
        { op: "disconnect", from: "i1", to: "missing" },
        { op: "supersede", id: "missing", text: "Nothing" },
        { op: "question", id: "missing", text: "Nothing?" },
        { op: "add", text: "Parents review notes", after: "missing" },
      ],
    }),
  );
  assert.equal(next.items.length, 3);
  assert.equal(next.items[0].group, undefined);
  assert.equal(next.items[0].status, "accepted");
  assert.equal(next.items[2].text, "Parents review notes");
  assert.equal(next.edges.length, 1);
  assert.deepEqual(next.edges[0], base.edges[0]);
  assert.equal(next.edges.some((edge) => edge.from === "missing" || edge.to === "missing"), false);
  noOverlap(next);
});

test("SSE parser handles split chunks, CRLF, comments and event names", () => {
  const events = parseSse(": keepalive\r\n\r\ndata: {\"a\":1}\r\n\r\nevent: done\ndata: [DONE]\n\n");
  assert.deepEqual(events, [
    { event: "message", data: "{\"a\":1}" },
    { event: "done", data: "[DONE]" },
  ]);
  const seen: { event: string; data: string }[] = [];
  const parser = createSseParser((event) => seen.push(event));
  parser.push("data: {\"x\":");
  parser.push("1}\r\n\r\ndata: two");
  parser.end();
  assert.deepEqual(seen, [
    { event: "message", data: "{\"x\":1}" },
    { event: "message", data: "two" },
  ]);
});

test("SSE completion collector joins streamed content and rejects stream errors", async () => {
  const full = [
    sse({ model: "fw/test", choices: [{ delta: { content: "{\"patches\":[" } }] }),
    sse({ choices: [{ delta: { content: "{\"op\":\"defer\",\"id\":\"i1\"}]}" } }] }),
    "data: [DONE]\n\n",
  ].join("");
  const chunks = full.match(/[\s\S]{1,13}/g) ?? [];
  const completion = await collectCompletion(streamOf(chunks));
  assert.equal(completion.model, "fw/test");
  assert.deepEqual(parseModelOutput(completion.content), [{ op: "defer", id: "i1" }]);
  await assert.rejects(() => collectCompletion(streamOf([sse({ error: { message: "secret upstream detail" } })])));
  await assert.rejects(() => collectCompletion(streamOf(["data: [DONE]\n\n"])));
  await assert.rejects(() => collectCompletion(streamOf(["data: not-json\n\n"])));
});

test("refine posts the relevant neighborhood, validates JSON and applies returned patches", async () => {
  const base = applyPatches(empty(), parsePatches({ patches: [{ op: "add", text: "Teachers assign quizzes" }] }));
  let seenUrl = "";
  let seenInit: RequestInit | undefined;
  const result = await withFetch(
    async (input, init) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(
        JSON.stringify({
          patches: [
            { op: "add", text: "Parents review notes", kind: "action" },
            { op: "connect", from: "i1", to: "i2" },
          ],
          model: "fw/test",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
    () => refine(base, "  Parents review notes  ", ["i1"], "session-1", new AbortController().signal),
  );
  assert.equal(seenUrl, "/__spoke/interpret");
  assert.equal(seenInit?.method, "POST");
  const headers = (seenInit?.headers ?? {}) as Record<string, string>;
  assert.equal(headers["x-spoke-handoff"], "1");
  assert.equal(headers["content-type"], "application/json");
  const payload = JSON.parse(String(seenInit?.body)) as Record<string, unknown>;
  assert.equal(payload.text, "Parents review notes");
  assert.deepEqual(payload.selected, ["i1"]);
  assert.equal(payload.session, "session-1");
  const sentBoard = payload.board as Board;
  assert.equal(sentBoard.items.length, 1);
  assert.equal(sentBoard.items[0].id, "i1");
  assert.equal(result.model, "fw/test");
  assert.equal(result.board.items.length, 2);
  assert.equal(result.board.items[1].text, "Parents review notes");
  assert.equal(result.board.edges.length, 1);
  assert.deepEqual(result.board.edges[0], { id: "e1", from: "i1", to: "i2" });
  assert.equal(base.items.length, 1);
  noOverlap(result.board);
});

test("refine throws on invalid responses and aborted signals so callers can fall back", async () => {
  const base = applyPatches(empty(), parsePatches({ patches: [{ op: "add", text: "Teachers assign quizzes" }] }));
  const signal = new AbortController().signal;
  await withFetch(
    async () => new Response(JSON.stringify({ patches: [{ op: "nope" }], model: "m" }), { status: 200 }),
    async () => {
      await assert.rejects(() => refine(base, "Students upload notes", [], "s", signal));
    },
  );
  await withFetch(
    async () => new Response(JSON.stringify({ patches: [], model: "" }), { status: 200 }),
    async () => {
      await assert.rejects(() => refine(base, "Students upload notes", [], "s", signal));
    },
  );
  await withFetch(
    async () => new Response("upstream secret detail", { status: 502 }),
    async () => {
      await assert.rejects(() => refine(base, "Students upload notes", [], "s", signal), /interpret_failed/);
    },
  );
  let calls = 0;
  const aborted = new AbortController();
  aborted.abort();
  await withFetch(
    async () => {
      calls++;
      return new Response(JSON.stringify({ patches: [], model: "m" }), { status: 200 });
    },
    async () => {
      await assert.rejects(() => refine(base, "Students upload notes", [], "s", aborted.signal));
    },
  );
  assert.equal(calls, 0);
});

test("neighborhood selection keeps the selected branch and recent thoughts within limits", () => {
  const items: Item[] = Array.from({ length: 70 }, (_, index) => ({
    id: "i" + (index + 1),
    text: "Thought " + (index + 1),
    x: index * 10,
    y: 0,
    w: 10,
    h: 10,
    color: "#ffffff",
    kind: "note",
    status: "accepted",
  }));
  const edges: Edge[] = [
    { id: "e1", from: "i1", to: "i2" },
    { id: "e2", from: "i2", to: "i3" },
    { id: "e3", from: "i4", to: "i5" },
    { id: "e4", from: "i68", to: "i70" },
  ];
  const board: Board = { items, edges };
  const scoped = selectNeighborhood(board, ["i1"]);
  assert.equal(scoped.board.items.length, 48);
  assert.deepEqual(scoped.selected, ["i1"]);
  const ids = new Set(scoped.board.items.map((item) => item.id));
  assert.ok(ids.has("i1") && ids.has("i2") && ids.has("i3") && ids.has("i70"));
  assert.equal(ids.has("i4"), false);
  assert.equal(scoped.board.edges.every((edge) => ids.has(edge.from) && ids.has(edge.to)), true);
  assert.equal(scoped.board.edges.length, 3);
  const request = parseInterpretRequest({ board, text: "  Update thoughts  ", selected: ["i1"], session: " s " });
  assert.equal(request.text, "Update thoughts");
  assert.equal(request.session, "s");
  assert.equal(request.board.items.length, 48);
  assert.deepEqual(request.selected, ["i1"]);
  assert.throws(() => parseInterpretRequest({ board, text: " ", selected: [], session: "" }));
  assert.throws(() => parseInterpretRequest({ board, text: "x".repeat(4001), selected: [], session: "" }));
  assert.throws(() => parseInterpretRequest({ board: { items: [{ id: "x" }], edges: [] }, text: "hi" }));
});