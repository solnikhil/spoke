import assert from "node:assert/strict";
import test from "node:test";
import { emptyInsight } from "./studio.ts";
import type { StudioResult } from "./studio.ts";
import { readStudioStream } from "./studioStream.ts";
import type { Board } from "./model.ts";

const board = (text = "Alpha"): Board => ({
  items: [{ id: "a", text, x: 0, y: 0, w: 220, h: 96, color: "#dbeafe", kind: "action", status: "accepted" }],
  edges: [],
});

const result = (text = "Final"): StudioResult => ({
  board: board(text),
  insight: { summary: "Kept", decisions: [], questions: [], considerations: [] },
  model: "test-model",
});

const resultEvent = (text = "Final") => ({ type: "result", ...result(text) });

const response = (body: BodyInit | null, headers: Record<string, string> = { "content-type": "application/x-ndjson" }, status = 200): Response =>
  new Response(body, { status, headers });

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);

const streamOf = (chunks: Uint8Array[], options: { close?: boolean; cancel?: () => void } = {}): Response =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        if (options.close !== false) controller.close();
      },
      cancel() {
        options.cancel?.();
      },
    }),
    { headers: { "content-type": "application/x-ndjson" } },
  );

const rejection = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof Error);
    return error.message;
  }
  assert.fail("expected rejection");
  return "";
};

test("reads validated previews and the final result", async () => {
  const seen: Board[] = [];
  const raw = [
    JSON.stringify({ type: "preview", board: board("Draft 🚀") }),
    "",
    JSON.stringify({
      type: "result",
      board: board("Final"),
      insight: { summary: "Summary", decisions: ["Ship"], questions: [], considerations: [] },
      model: "test-model",
    }),
  ].join("\r\n") + "\r\n";
  const out = await readStudioStream(
    response(raw, { "content-type": "Application/X-NDJSON; charset=utf-8" }),
    new AbortController().signal,
    (next) => seen.push(next),
  );
  assert.equal(seen.length, 1);
  assert.equal(seen[0].items[0].text, "Draft 🚀");
  assert.equal(out.board.items[0].text, "Final");
  assert.equal(out.insight.summary, "Summary");
  assert.deepEqual(out.insight.decisions, ["Ship"]);
  assert.equal(out.model, "test-model");
});

test("ignores malformed speculative previews and keeps reading", async () => {
  const seen: Board[] = [];
  const raw = [
    JSON.stringify({ type: "preview", board: { items: [], edges: "nope" } }),
    '{"type":"preview","board":',
    JSON.stringify({ type: "preview", board: { items: [{ id: "a" }], edges: [] } }),
    JSON.stringify({ type: "preview", board: null }),
    JSON.stringify({ type: "preview", board: board("Good") }),
    JSON.stringify(resultEvent()),
  ].join("\n");
  const out = await readStudioStream(response(raw), new AbortController().signal, (next) => seen.push(next));
  assert.deepEqual(seen.map((next) => next.items[0].text), ["Good"]);
  assert.equal(out.board.items[0].text, "Final");
});

test("rejects bad or missing final results", async () => {
  const signal = new AbortController().signal;
  const preview = JSON.stringify({ type: "preview", board: board() });
  const cases = [
    response(preview + "\n"),
    response(""),
    response(JSON.stringify({ type: "result", board: { items: [], edges: "bad" }, insight: emptyInsight(), model: "m" }) + "\n"),
    response(JSON.stringify({ type: "result", board: board(), insight: emptyInsight(), model: "   " }) + "\n"),
    response(JSON.stringify(resultEvent()) + "\nnot json\n"),
  ];
  for (const res of cases) {
    assert.equal(await rejection(readStudioStream(res, signal, () => {})), "invalid_response");
  }
});

test("surfaces only safe server error codes and never raw messages", async () => {
  const signal = new AbortController().signal;
  const secret = "raw upstream detail token=sk-secret";
  const errorLine = (event: unknown): Response => response(JSON.stringify({ type: "preview", board: board() }) + "\n" + JSON.stringify(event) + "\n");
  assert.equal(
    await rejection(readStudioStream(errorLine({ type: "error", code: "provider_unavailable", message: secret, detail: secret }), signal, () => {})),
    "provider_unavailable",
  );
  assert.equal(
    await rejection(readStudioStream(errorLine({ type: "error", code: `bad code ${secret}`, message: secret }), signal, () => {})),
    "studio_failed",
  );
  assert.equal(
    await rejection(readStudioStream(errorLine({ type: "error", message: secret }), signal, () => {})),
    "studio_failed",
  );
  assert.equal(
    await rejection(readStudioStream(errorLine({ type: "error", code: "provider_error", message: secret }), signal, () => {})),
    "provider_error",
  );
});

test("rejects non-ok and non-ndjson responses with fixed codes", async () => {
  const signal = new AbortController().signal;
  assert.equal(
    await rejection(readStudioStream(new Response('{"secret":"raw"}', { status: 502, headers: { "content-type": "application/json" } }), signal, () => {})),
    "studio_failed",
  );
  assert.equal(
    await rejection(readStudioStream(response(JSON.stringify(resultEvent()), { "content-type": "application/json" }), signal, () => {})),
    "invalid_response",
  );
});

test("aborts before reading and between lines, cancelling the stream", async () => {
  let calls = 0;
  const pre = new AbortController();
  pre.abort();
  const raw = JSON.stringify({ type: "preview", board: board() }) + "\n" + JSON.stringify(resultEvent()) + "\n";
  assert.equal(await rejection(readStudioStream(response(raw), pre.signal, () => { calls += 1; })), "aborted");
  assert.equal(calls, 0);

  let cancelled = false;
  const controller = new AbortController();
  const chunk = bytes(
    JSON.stringify({ type: "preview", board: board("One") }) + "\n" +
    JSON.stringify({ type: "preview", board: board("Two") }) + "\n" +
    JSON.stringify(resultEvent()) + "\n",
  );
  const res = streamOf([chunk], { close: false, cancel: () => { cancelled = true; } });
  assert.equal(
    await rejection(readStudioStream(res, controller.signal, () => {
      calls += 1;
      controller.abort();
    })),
    "aborted",
  );
  assert.equal(calls, 1);
  assert.equal(cancelled, true);
});

test("rejects oversized lines without waiting for a newline", async () => {
  let cancelled = false;
  const chunk = bytes("x".repeat(600_000));
  const res = streamOf([chunk, chunk], { close: false, cancel: () => { cancelled = true; } });
  assert.equal(await rejection(readStudioStream(res, new AbortController().signal, () => {})), "line_too_large");
  assert.equal(cancelled, true);
});

test("decodes unicode split across arbitrary byte chunks", async () => {
  const seen: Board[] = [];
  const text = "Café 🚀 日本";
  const payload = bytes(
    JSON.stringify({ type: "preview", board: board(`Draft ${text}`) }) + "\n" +
    JSON.stringify({
      type: "result",
      board: board(`Final ${text}`),
      insight: { summary: `${text} ✓`, decisions: [], questions: [], considerations: [] },
      model: "modèle-🚀",
    }) + "\n",
  );
  const chunks: Uint8Array[] = [];
  for (let i = 0; i < payload.byteLength; i += 5) chunks.push(payload.subarray(i, i + 5));
  const out = await readStudioStream(streamOf(chunks), new AbortController().signal, (next) => seen.push(next));
  assert.equal(seen[0].items[0].text, `Draft ${text}`);
  assert.equal(out.board.items[0].text, `Final ${text}`);
  assert.equal(out.insight.summary, `${text} ✓`);
  assert.equal(out.model, "modèle-🚀");
});
