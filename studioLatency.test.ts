import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
import { STUDIO_ENDPOINT } from "./studio.ts";
import type { StudioItem } from "./studio.ts";
import { NEXUS_FORMAT_MAX_MODELS, NEXUS_FORMAT_TTL_MS, studioPlugin } from "./studioServer.ts";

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

const encoder = new TextEncoder();
const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const FAKE_NEXUS_KEY = "fw-fake-latency-key-0000000000000000";
const ROTATED_NEXUS_KEY = "fw-fake-latency-key-rotated-1111111111";
const FAKE_GEMINI_KEY = "gm-fake-latency-key-0000000000000000";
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
  if (url === "https://api.fireworks.ai/inference/v1/chat/completions" || url.startsWith("https://generativelanguage.googleapis.com/")) {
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
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function nexusStream(content: string, model = "fw/nexus-fake"): Response {
  const chunks: string[] = [];
  for (let index = 0; index < content.length; index += 19) chunks.push(content.slice(index, index + 19));
  const wire = [
    ": keepalive\n\n",
    ...chunks.map((piece, index) => sseLine({ model: index === 0 ? model : undefined, choices: [{ delta: { content: piece } }] })),
    "data: [DONE]\n\n",
  ].join("");
  return sseResponse([wire]);
}

function geminiStream(content: string, model = "gemini-fake-001"): Response {
  const wire: string[] = [];
  for (let index = 0; index < content.length; index += 17) {
    wire.push(sseLine({ modelVersion: index === 0 ? model : undefined, candidates: [{ content: { role: "model", parts: [{ text: content.slice(index, index + 17) }] } }] }));
  }
  return sseResponse(wire);
}

function studioPlanJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    patches: [{ op: "add", text: "Parents review notes", kind: "action", ref: "n1" }],
    layout: [{ id: "n1", x: 340, y: 0, w: 260, h: 170, color: "#dbeafe" }],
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

function formatRejected(canary: string): Response {
  return new Response(JSON.stringify({ error: { message: `response_format json_schema is not supported ${canary}` } }), { status: 400 });
}

let server: ViteDevServer;
let fixtureDir = "";
let base = "";
const savedEnv: Record<string, string | undefined> = {};

async function post(pathname: string, body: unknown): Promise<{ status: number; text: string; json: any }> {
  const response = await realFetch(`${base}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base, "x-spoke-handoff": "1" },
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

async function withNexusModel<T>(model: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env.SPOKE_FIREWORKS_MODEL;
  process.env.SPOKE_FIREWORKS_MODEL = model;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.SPOKE_FIREWORKS_MODEL;
    else process.env.SPOKE_FIREWORKS_MODEL = previous;
  }
}

function nexusModes(): string[] {
  return upstreamCalls.map((call) => String(call.body.response_format?.type ?? ""));
}

before(async () => {
  for (const name of ["FIREWORKS_API_KEY", "GEMINI_API_KEY", "LOCALAPPDATA", "SPOKE_GEMINI_MODEL", "SPOKE_FIREWORKS_MODEL"]) savedEnv[name] = process.env[name];
  fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "spoke-studio-latency-"));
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

test("Nexus skips repeat format negotiation for a model, uses the current key, and stores no credential", async () => {
  const model = "fw/latency-cached";
  const canary = "LATENCY_SCHEMA_CANARY_11a0";
  await withNexusModel(model, async () => {
    upstreamCalls = [];
    upstreamHandler = async (call) =>
      call.body.response_format?.type === "json_schema"
        ? formatRejected(canary)
        : nexusStream(studioPlanJson(), "fw/nexus-json-1");

    const first = await post(STUDIO_ENDPOINT, studioBody());
    assert.equal(first.status, 200);
    assert.deepEqual(nexusModes(), ["json_schema", "json_object"]);
    assert.equal(first.json.model, "fw/nexus-json-1");
    assert.equal(first.json.board.items.length, 2);
    assert.equal(first.text.includes(canary), false);
    assert.equal(first.text.includes(FAKE_NEXUS_KEY), false);

    upstreamCalls = [];
    process.env.FIREWORKS_API_KEY = ROTATED_NEXUS_KEY;
    try {
      const second = await post(STUDIO_ENDPOINT, studioBody({ text: "Parents get a weekly digest", preview: true }));
      assert.equal(second.status, 200);
      assert.deepEqual(nexusModes(), ["json_object"]);
      assert.equal(upstreamCalls.length, 1);
      assert.equal(upstreamCalls[0].body.model, model);
      assert.equal(upstreamCalls[0].body.response_format.type, "json_object");
      assert.equal(upstreamCalls[0].headers.get("authorization"), `Bearer ${ROTATED_NEXUS_KEY}`);
      assert.equal(second.json.model, "fw/nexus-json-1");
      assert.equal(second.json.board.items.length, 2);
      assert.equal(second.text.includes(ROTATED_NEXUS_KEY), false);
      assert.equal(second.text.includes(FAKE_NEXUS_KEY), false);
    } finally {
      process.env.FIREWORKS_API_KEY = FAKE_NEXUS_KEY;
    }
  });
});

test("Nexus format memory is isolated per model and expires after its TTL", async () => {
  const modelA = "fw/latency-ttl-a";
  const modelB = "fw/latency-ttl-b";
  upstreamHandler = async (call) =>
    call.body.response_format?.type === "json_schema" ? formatRejected("TTL_CANARY") : nexusStream(studioPlanJson(), "fw/nexus-ttl");

  await withNexusModel(modelA, async () => {
    upstreamCalls = [];
    assert.equal((await post(STUDIO_ENDPOINT, studioBody())).status, 200);
    assert.deepEqual(nexusModes(), ["json_schema", "json_object"]);
  });

  await withNexusModel(modelB, async () => {
    upstreamCalls = [];
    assert.equal((await post(STUDIO_ENDPOINT, studioBody())).status, 200);
    assert.deepEqual(nexusModes(), ["json_schema", "json_object"]);
  });

  await withNexusModel(modelA, async () => {
    upstreamCalls = [];
    assert.equal((await post(STUDIO_ENDPOINT, studioBody())).status, 200);
    assert.deepEqual(nexusModes(), ["json_object"]);

    const realNow = Date.now;
    Date.now = () => realNow() + NEXUS_FORMAT_TTL_MS + 1;
    try {
      upstreamCalls = [];
      assert.equal((await post(STUDIO_ENDPOINT, studioBody())).status, 200);
      assert.deepEqual(nexusModes(), ["json_schema", "json_object"]);
    } finally {
      Date.now = realNow;
    }
  });
});

test("Nexus format memory is bounded to a fixed number of models", async () => {
  const models = Array.from({ length: NEXUS_FORMAT_MAX_MODELS + 1 }, (_, index) => `fw/latency-cap-${index}`);
  upstreamHandler = async (call) =>
    call.body.response_format?.type === "json_schema" ? formatRejected("CAP_CANARY") : nexusStream(studioPlanJson(), "fw/nexus-cap");

  for (const model of models) {
    await withNexusModel(model, async () => {
      upstreamCalls = [];
      assert.equal((await post(STUDIO_ENDPOINT, studioBody())).status, 200);
      assert.deepEqual(nexusModes(), ["json_schema", "json_object"]);
    });
  }

  await withNexusModel(models[0], async () => {
    upstreamCalls = [];
    assert.equal((await post(STUDIO_ENDPOINT, studioBody())).status, 200);
    assert.deepEqual(nexusModes(), ["json_schema", "json_object"], "oldest model should have been evicted");
  });

  await withNexusModel(models[models.length - 1], async () => {
    upstreamCalls = [];
    assert.equal((await post(STUDIO_ENDPOINT, studioBody())).status, 200);
    assert.deepEqual(nexusModes(), ["json_object"], "newest model should still be remembered");
  });
});

test("Nexus does not retry or remember non-format failures", async () => {
  const model = "fw/latency-non-format";
  await withNexusModel(model, async () => {
    const failures: Array<() => Response> = [
      () => new Response(JSON.stringify({ error: { message: "internal error" } }), { status: 500 }),
      () => new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 }),
      () => new Response(JSON.stringify({ error: { message: "invalid model parameter" } }), { status: 400 }),
      () => new Response(JSON.stringify({ error: { message: "response_format unsupported but unauthorized" } }), { status: 401 }),
      () => new Response(JSON.stringify({ error: { message: "schema validation failed on server" } }), { status: 503 }),
    ];
    for (const failure of failures) {
      upstreamCalls = [];
      upstreamHandler = async () => failure();
      const result = await post(STUDIO_ENDPOINT, studioBody());
      assert.equal(result.status, 502);
      assert.deepEqual(result.json, { ok: false, error: { code: "provider_error", message: "The studio service could not complete the request." } });
      assert.deepEqual(nexusModes(), ["json_schema"], "non-format failure must not be retried with another format");
    }

    upstreamCalls = [];
    upstreamHandler = async (_call, init) =>
      new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException("stalled", "AbortError"));
        if (init.signal?.aborted) abort();
        else init.signal?.addEventListener("abort", abort, { once: true });
      });
    const timedOut = await post(STUDIO_ENDPOINT, studioBody());
    assert.equal(timedOut.status, 504);
    assert.deepEqual(nexusModes(), ["json_schema"], "timeout must not be retried with another format");

    upstreamCalls = [];
    upstreamHandler = async () => nexusStream(studioPlanJson(), "fw/nexus-after-failures");
    const recovered = await post(STUDIO_ENDPOINT, studioBody());
    assert.equal(recovered.status, 200);
    assert.deepEqual(nexusModes(), ["json_schema"], "no failed request may poison the format memory");
    assert.equal(recovered.json.model, "fw/nexus-after-failures");
  });
});

test("Nexus remembers the fallback only after a validated plan is applied", async () => {
  const model = "fw/latency-atomic";
  await withNexusModel(model, async () => {
    upstreamCalls = [];
    upstreamHandler = async (call) =>
      call.body.response_format?.type === "json_schema" ? formatRejected("ATOMIC_CANARY") : nexusStream("I think we should add a leaderboard!");
    const invalid = await post(STUDIO_ENDPOINT, studioBody());
    assert.equal(invalid.status, 502);
    assert.deepEqual(invalid.json, { ok: false, error: { code: "invalid_model_output", message: "The studio service returned an unusable result." } });
    assert.equal("board" in invalid.json, false);
    assert.deepEqual(nexusModes(), ["json_schema", "json_object"]);

    upstreamCalls = [];
    upstreamHandler = async (call) =>
      call.body.response_format?.type === "json_schema" ? formatRejected("ATOMIC_CANARY") : nexusStream(studioPlanJson(), "fw/nexus-atomic");
    const valid = await post(STUDIO_ENDPOINT, studioBody());
    assert.equal(valid.status, 200);
    assert.deepEqual(nexusModes(), ["json_schema", "json_object"], "unvalidated fallback must not be remembered");
    assert.equal(valid.json.board.items.length, 2);
    assert.equal(valid.json.board.items[0].id, "i1");
    assert.equal(valid.json.board.items[1].text, "Parents review notes");
    assert.equal(valid.json.insight.summary, "A classroom notes app moving toward a parent digest.");
    assert.equal(valid.text.includes("leaderboard"), false);
    assert.equal(valid.text.includes("ATOMIC_CANARY"), false);

    upstreamCalls = [];
    const cached = await post(STUDIO_ENDPOINT, studioBody({ preview: true }));
    assert.equal(cached.status, 200);
    assert.deepEqual(nexusModes(), ["json_object"]);
    assert.equal(cached.json.board.items.length, 2);
  });
});

test("Nexus respects client abort during format fallback and does not remember it", async () => {
  const model = "fw/latency-abort";
  await withNexusModel(model, async () => {
    upstreamCalls = [];
    let fallbackStarted = false;
    let upstreamAborted = false;
    upstreamHandler = async (call, init) => {
      if (call.body.response_format?.type === "json_schema") return formatRejected("ABORT_CANARY");
      fallbackStarted = true;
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
    for (let wait = 0; wait < 200 && !fallbackStarted; wait++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(fallbackStarted, true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    client.abort();
    for (let wait = 0; wait < 200 && !upstreamAborted; wait++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(upstreamAborted, true);
    assert.deepEqual(nexusModes(), ["json_schema", "json_object"]);

    upstreamCalls = [];
    upstreamHandler = async (call) =>
      call.body.response_format?.type === "json_schema" ? formatRejected("ABORT_CANARY") : nexusStream(studioPlanJson(), "fw/nexus-after-abort");
    const recovered = await post(STUDIO_ENDPOINT, studioBody());
    assert.equal(recovered.status, 200);
    assert.deepEqual(nexusModes(), ["json_schema", "json_object"], "aborted fallback must not be remembered");
    assert.equal(recovered.json.model, "fw/nexus-after-abort");
  });
});

test("mode requests constrain cloud patches and reject unrecognized instructions", async () => {
  upstreamCalls = [];
  upstreamHandler = async () => nexusStream(studioPlanJson({
    patches: [{ op: "reject", id: "i1" }, { op: "add", text: "New approach", kind: "feature", ref: "n1" }],
  }));
  const invalid = await post(STUDIO_ENDPOINT, studioBody({ mode: "other" }));
  assert.equal(invalid.status, 400);
  assert.equal(upstreamCalls.length, 0);
  const review = await post(STUDIO_ENDPOINT, studioBody({ mode: "challenge" }));
  assert.equal(review.status, 200);
  assert.deepEqual(review.json.board.items, [item("i1", "Teachers assign quizzes")]);
  assert.deepEqual(review.json.insight.questions, ["How are notes graded?"]);
  const ideas = await post(STUDIO_ENDPOINT, studioBody({ mode: "brainstorm" }));
  assert.equal(ideas.status, 200);
  assert.deepEqual(ideas.json.board.items.map((i: Item) => i.status), ["accepted", "proposed"]);
  assert.match(upstreamCalls[0].body.messages[0].content, /challenge mode/);
  assert.match(upstreamCalls[1].body.messages[0].content, /brainstorm mode/);
});

test("brainstorm mode keeps new connects between existing nodes and existing edges", async () => {
  upstreamCalls = [];
  const board = {
    items: [item("i1", "Teachers assign quizzes", { x: 0 }), item("i2", "Parents review notes", { x: 300 }), item("i3", "Weekly digest", { x: 600 })],
    edges: [{ id: "e1", from: "i1", to: "i2", label: "then" }],
  };
  upstreamHandler = async () => nexusStream(studioPlanJson({
    patches: [{ op: "connect", from: "i2", to: "i3", label: "leads to" }],
    layout: [],
  }));
  const result = await post(STUDIO_ENDPOINT, studioBody({ board, selected: [], mode: "brainstorm" }));
  assert.equal(result.status, 200);
  assert.deepEqual(result.json.board.edges.map((edge: { from: string; to: string; label?: string }) => [edge.from, edge.to, edge.label]),
    [["i1", "i2", "then"], ["i2", "i3", "leads to"]]);
});

test("Gemini keeps schema-first fallback on every turn without sharing the Nexus format memory", async () => {
  const seen: string[] = [];
  upstreamCalls = [];
  upstreamHandler = async (call) => {
    const schema = call.body.generationConfig.responseSchema !== undefined;
    seen.push(schema ? "schema" : "json");
    if (schema) return new Response(JSON.stringify({ error: { message: "Invalid JSON payload received. Unknown name responseSchema" } }), { status: 400 });
    return geminiStream(studioPlanJson(), "gemini-latency-001");
  };

  for (let turn = 0; turn < 2; turn++) {
    const result = await post(STUDIO_ENDPOINT, studioBody({ engine: "gemini" }));
    assert.equal(result.status, 200);
    assert.equal(result.json.model, "gemini-latency-001");
    assert.equal(result.json.board.items.length, 2);
    assert.equal(result.text.includes(FAKE_GEMINI_KEY), false);
  }
  assert.deepEqual(seen, ["schema", "json", "schema", "json"]);
  assert.equal(upstreamCalls.length, 4);
  assert.equal(upstreamCalls[1].body.generationConfig.responseMimeType, "application/json");
  assert.equal("responseSchema" in upstreamCalls[1].body.generationConfig, false);

  upstreamCalls = [];
  seen.length = 0;
  upstreamHandler = async (call) => {
    seen.push(call.body.generationConfig.responseSchema !== undefined ? "schema" : "json");
    return new Response(JSON.stringify({ error: { message: "server overloaded" } }), { status: 503 });
  };
  const failed = await post(STUDIO_ENDPOINT, studioBody({ engine: "gemini" }));
  assert.equal(failed.status, 502);
  assert.deepEqual(seen, ["schema"], "Gemini non-format failure must not be retried");

  upstreamCalls = [];
  upstreamHandler = async () => geminiStream(studioPlanJson(), "gemini-latency-002");
  const schemaOk = await post(STUDIO_ENDPOINT, studioBody({ engine: "gemini" }));
  assert.equal(schemaOk.status, 200);
  assert.equal(upstreamCalls.length, 1);
  assert.deepEqual(upstreamCalls[0].body.generationConfig.responseSchema !== undefined, true);
  assert.equal(schemaOk.json.insight.summary, "A classroom notes app moving toward a parent digest.");
  assert.deepEqual(schemaOk.json.insight.considerations, ["Parent access needs privacy rules."]);
});
