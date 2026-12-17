import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
import { fireworksPlugin } from "./fireworks.ts";
import { INTERPRET_ENDPOINT } from "./inference.ts";

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const FIREWORKS_URL = "https://api.fireworks.ai/inference/v1/chat/completions";
const FAKE_KEY = "fw-fake-test-key-0000000000000000";
const TIMEOUT_MS = 150;
const LOOPBACK_URL = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//;

const realFetch = globalThis.fetch.bind(globalThis);
const encoder = new TextEncoder();

type UpstreamCall = {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
};

type UpstreamHandler = (call: UpstreamCall, init: RequestInit) => Promise<Response>;

let upstreamCalls: UpstreamCall[] = [];
let upstreamHandler: UpstreamHandler = async () => {
  throw new Error("unexpected upstream call");
};

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url === FIREWORKS_URL || url.startsWith("https://api.fireworks.ai/")) {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const rawBody = typeof init?.body === "string" ? init.body : "";
    const call: UpstreamCall = { url, headers, body: JSON.parse(rawBody) as Record<string, unknown> };
    upstreamCalls.push(call);
    return upstreamHandler(call, init ?? {});
  }
  if (LOOPBACK_URL.test(url)) return realFetch(input as RequestInfo, init);
  throw new Error("blocked non-local fetch");
}) as typeof fetch;

function sseLine(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function splitChunks(text: string, size: number): string[] {
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) chunks.push(text.slice(index, index + size));
  return chunks;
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

function interpretBody(text = "Parents review notes"): Record<string, unknown> {
  return {
    board: {
      items: [
        {
          id: "i1",
          text: "Teachers assign quizzes",
          x: 0,
          y: 0,
          w: 220,
          h: 96,
          color: "#dbeafe",
          kind: "action",
          status: "accepted",
        },
      ],
      edges: [],
    },
    text,
    selected: ["i1"],
    session: "session-1",
  };
}

let server: ViteDevServer;
let fixtureDir = "";
let base = "";
let previousKey: string | undefined;

async function postInterpret(body: unknown): Promise<{ status: number; text: string; json: any; elapsedMs: number }> {
  const started = Date.now();
  const response = await realFetch(`${base}${INTERPRET_ENDPOINT}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: base,
      "x-spoke-handoff": "1",
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, text, json: JSON.parse(text), elapsedMs: Date.now() - started };
}

before(async () => {
  previousKey = process.env.FIREWORKS_API_KEY;
  process.env.FIREWORKS_API_KEY = FAKE_KEY;
  fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "spoke-fireworks-it-"));
  server = await createServer({
    configFile: false,
    root: PROJECT_ROOT,
    cacheDir: path.join(fixtureDir, "vite-cache"),
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: "silent",
    plugins: [fireworksPlugin({ timeoutMs: TIMEOUT_MS })],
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
  if (previousKey === undefined) delete process.env.FIREWORKS_API_KEY;
  else process.env.FIREWORKS_API_KEY = previousKey;
  if (fixtureDir) await fs.rm(fixtureDir, { recursive: true, force: true });
});

test("interpret returns validated patches from a bursty split-chunk SSE completion", async () => {
  upstreamCalls = [];
  const content = JSON.stringify({
    patches: [
      { op: "add", text: "Parents review notes", kind: "action", ref: "n1" },
      { op: "connect", from: "n1", to: "i1" },
    ],
  });
  const pieces = [content.slice(0, 9), content.slice(9, 31), content.slice(31, 58), content.slice(58)];
  const wire = [
    ": keepalive\n\n",
    ...pieces.map((piece, index) =>
      sseLine({ model: index === 0 ? "fw/fake-model" : undefined, choices: [{ delta: { content: piece } }] }),
    ),
    "data: [DONE]\n\n",
  ].join("");
  upstreamHandler = async () => sseResponse(splitChunks(wire, 17));

  const result = await postInterpret(interpretBody());
  assert.equal(result.status, 200);
  assert.deepEqual(result.json, {
    patches: [
      { op: "add", text: "Parents review notes", kind: "action", ref: "n1" },
      { op: "connect", from: "n1", to: "i1" },
    ],
    model: "fw/fake-model",
  });
  assert.equal(result.text.includes(FAKE_KEY), false);
  assert.equal(upstreamCalls.length, 1);
  const call = upstreamCalls[0];
  assert.equal(call.url, FIREWORKS_URL);
  assert.equal(call.headers.get("authorization"), `Bearer ${FAKE_KEY}`);
  assert.equal(call.headers.get("content-type"), "application/json");
  assert.equal(call.body.stream, true);
  assert.equal(call.body.model, "auto");
  assert.equal((call.body.response_format as { type?: string }).type, "json_schema");
});

test("interpret falls back to json_object when Fireworks rejects json_schema with 400", async () => {
  upstreamCalls = [];
  const modes: string[] = [];
  upstreamHandler = async (call) => {
    const mode = (call.body.response_format as { type?: string } | undefined)?.type ?? "";
    modes.push(mode);
    if (mode === "json_schema") {
      return new Response(
        JSON.stringify({ error: { message: "response_format json_schema is not supported for this model", code: "invalid_request" } }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    const wire = [
      sseLine({ model: "fw/fake-fallback", choices: [{ delta: { content: "{\"patches\":[{\"op\":\"question\"," } }] }),
      sseLine({ choices: [{ delta: { content: "\"text\":\"How are notes graded?\"}]}" } }] }),
      "data: [DONE]\n\n",
    ].join("");
    return sseResponse(splitChunks(wire, 11));
  };

  const result = await postInterpret(interpretBody("How are notes graded?"));
  assert.equal(result.status, 200);
  assert.deepEqual(modes, ["json_schema", "json_object"]);
  assert.deepEqual(result.json, {
    patches: [{ op: "question", text: "How are notes graded?" }],
    model: "fw/fake-fallback",
  });
  assert.equal(result.text.includes("json_schema is not supported"), false);
  assert.equal(result.text.includes(FAKE_KEY), false);
});

test("interpret returns a bounded safe timeout error when Fireworks stalls", async () => {
  upstreamCalls = [];
  upstreamHandler = (_call, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init.signal;
      const abort = () => reject(new DOMException("upstream stalled with secret detail", "AbortError"));
      if (signal?.aborted) abort();
      else signal?.addEventListener("abort", abort, { once: true });
    });

  const result = await postInterpret(interpretBody());
  assert.equal(result.status, 504);
  assert.deepEqual(result.json, {
    ok: false,
    error: { code: "timeout", message: "The interpretation timed out." },
  });
  assert.equal(result.text.includes("secret detail"), false);
  assert.equal(result.text.includes(FAKE_KEY), false);
  assert.equal(upstreamCalls.length, 1);
  assert.ok(result.elapsedMs >= TIMEOUT_MS - 25, `elapsed ${result.elapsedMs}ms`);
  assert.ok(result.elapsedMs < 5000, `elapsed ${result.elapsedMs}ms`);
});

test("interpret hides upstream denial and stream error details behind safe local errors", async () => {
  const canary = "SECRET_UPSTREAM_CANARY_7f3a9c";
  upstreamCalls = [];
  upstreamHandler = async () =>
    new Response(JSON.stringify({ error: { message: `invalid api key ${canary}`, code: "permission_denied" } }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });

  const denied = await postInterpret(interpretBody());
  assert.equal(denied.status, 502);
  assert.deepEqual(denied.json, {
    ok: false,
    error: { code: "provider_error", message: "The interpretation service could not complete the request." },
  });
  assert.equal(denied.text.includes(canary), false);
  assert.equal(denied.text.includes(FAKE_KEY), false);
  assert.equal(upstreamCalls.length, 1);

  upstreamCalls = [];
  upstreamHandler = async () => sseResponse([sseLine({ error: { message: `upstream stream failure ${canary}` } })]);

  const broken = await postInterpret(interpretBody());
  assert.equal(broken.status, 502);
  assert.deepEqual(broken.json, {
    ok: false,
    error: { code: "provider_error", message: "The interpretation service could not complete the request." },
  });
  assert.equal(broken.text.includes(canary), false);
  assert.equal(broken.text.includes(FAKE_KEY), false);
  assert.equal(upstreamCalls.length, 1);
});
