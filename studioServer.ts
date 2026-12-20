import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import { collectCompletion } from "./inference.ts";
import { providerKey } from "./providerKey.ts";
import { brainstormGuidance, proposalPlan } from "./brainstormGuidance.ts";
import { reconcileCorrections } from "./corrections.ts";
import { settleLayout } from "./spatialLayout.ts";
import { turnGuidance } from "./turnContext.ts";
import { visualGuidance } from "./visualPlanning.ts";
import { partialPlan } from "./partialPlan.ts";
import { modeGuidance } from "./thinkingModes.ts";
import { captureText, requestsLayout } from "./capture.ts";
import { conceptGuidance } from "./concepts.ts";
import {
  BRIEF_ENDPOINT,
  ENGINES_ENDPOINT,
  NEXUS_URL,
  STUDIO_ENDPOINT,
  applyStudioPlan,
  buildBriefMessages,
  buildGeminiStudioBody,
  buildNexusStudioBody,
  buildStudioMessages,
  capturePlan,
  collectGeminiCompletion,
  geminiModelUrl,
  parseBriefRequest,
  parseStudioPlan,
  parseStudioRequest,
  resolveGeminiModel,
  resolveNexusModel,
} from "./studio.ts";
import type { BriefRequest, Engine, Insight, StudioFormatMode, StudioMessages, StudioPlan, StudioRequest } from "./studio.ts";
import type { Board } from "./model.ts";

const MAX_BODY_BYTES = 512 * 1024;
const UPSTREAM_TIMEOUT_MS = 60_000;
const MAX_UPSTREAM_TIMEOUT_MS = 120_000;
const PREVIEW_MAX_TOKENS = 900;
const STUDIO_MAX_TOKENS = 2800;
const NEXUS_PLAN_MAX_TOKENS = 8192;
const BRIEF_MAX_TOKENS = 3200;
const MAX_BRIEF_OUTPUT_CHARS = 200_000;
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const FORMAT_ERROR_RE =
  /(response[_ ]?format|response[_ ]?schema|response[_ ]?mime[_ ]?type|json[_ ]?schema|structured\s*output|json[_ ]?object|guided_json|grammar|unsupported.{0,40}format|format.{0,40}unsupported|format.{0,40}not supported|schema)/i;
const PROVIDER_ERROR_MESSAGE = "The studio service could not complete the request.";
export const NEXUS_FORMAT_TTL_MS = 10 * 60_000;
export const NEXUS_FORMAT_MAX_MODELS = 16;

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
type Completion = { content: string; model?: string };
type ResolvedCompletion = { content: string; model: string; commit?: () => void };
type KeyProvider = "fireworks" | "gemini";
type NexusFormatEntry = { mode: StudioFormatMode; expiresAt: number };

const nexusFormatCache = new Map<string, NexusFormatEntry>();

function preferredNexusFormat(model: string): StudioFormatMode | undefined {
  const entry = nexusFormatCache.get(model);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    nexusFormatCache.delete(model);
    return undefined;
  }
  return entry.mode;
}

function rememberNexusFormat(model: string, mode: StudioFormatMode): void {
  const now = Date.now();
  for (const [key, entry] of nexusFormatCache) {
    if (entry.expiresAt <= now) nexusFormatCache.delete(key);
  }
  nexusFormatCache.delete(model);
  while (nexusFormatCache.size >= NEXUS_FORMAT_MAX_MODELS) {
    const oldest = nexusFormatCache.keys().next();
    if (oldest.done) break;
    nexusFormatCache.delete(oldest.value);
  }
  nexusFormatCache.set(model, { mode, expiresAt: now + NEXUS_FORMAT_TTL_MS });
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

class UpstreamStatusError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super("upstream_status");
    this.name = "UpstreamStatusError";
    this.status = status;
    this.detail = detail;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.end(payload);
}

function guardRequest(req: IncomingMessage, mutate: boolean): string | null {
  const host = req.headers.host;
  if (typeof host !== "string" || !LOOPBACK_HOST.test(host)) {
    return "Requests are only accepted from a loopback host.";
  }
  const fetchSite = req.headers["sec-fetch-site"];
  if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none") {
    return "Cross-site requests are not accepted.";
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return "Invalid Origin header.";
    }
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.host.toLowerCase() !== host.toLowerCase()) {
      return "Origin does not match the local service.";
    }
  }
  if (mutate) {
    if (!origin) return "An Origin header is required for changes.";
    if (req.headers["x-spoke-handoff"] !== "1") return "Missing local service request header.";
    const contentType = req.headers["content-type"];
    if (typeof contentType !== "string" || !contentType.toLowerCase().startsWith("application/json")) {
      return "Content-Type must be application/json.";
    }
  }
  return null;
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(new HttpError(413, "payload_too_large", "Request body is too large."));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        req.resume();
        fail(new HttpError(413, "payload_too_large", "Request body is too large."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", () => fail(new HttpError(400, "bad_request", "Could not read the request body.")));
    req.on("aborted", () => fail(new HttpError(400, "bad_request", "The request was aborted.")));
  });
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

async function readErrorDetail(response: Response): Promise<string> {
  try {
    if (typeof response.text === "function") {
      const text = await response.text();
      if (text) return text.slice(0, 4000);
    }
  } catch {
    return "";
  }
  try {
    if (typeof response.json === "function") return (JSON.stringify(await response.json()) ?? "").slice(0, 4000);
  } catch {
    return "";
  }
  return "";
}

async function completeNexus(body: Record<string, unknown>, key: string, signal: AbortSignal, onContent?: (content: string) => void): Promise<Completion> {
  const response = await fetch(NEXUS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new UpstreamStatusError(response.status, await readErrorDetail(response));
  if (!response.body) throw new Error("missing_body");
  return collectCompletion(response.body, onContent);
}

async function completeGemini(model: string, body: Record<string, unknown>, key: string, signal: AbortSignal): Promise<Completion> {
  const response = await fetch(geminiModelUrl(model), {
    method: "POST",
    headers: {
      "x-goog-api-key": key,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new UpstreamStatusError(response.status, await readErrorDetail(response));
  if (!response.body) throw new Error("missing_body");
  return collectGeminiCompletion(response.body);
}

function isUnsupportedFormat(error: unknown): boolean {
  return (
    error instanceof UpstreamStatusError &&
    (error.status === 400 || error.status === 404 || error.status === 422) &&
    FORMAT_ERROR_RE.test(error.detail)
  );
}

async function completeStructured(
  engine: Engine,
  key: string,
  messages: StudioMessages,
  maxTokens: number,
  signal: AbortSignal,
  onContent?: (content: string) => void,
): Promise<ResolvedCompletion> {
  if (engine === "gemini") {
    const model = resolveGeminiModel();
    const attempt = (mode: StudioFormatMode) => completeGemini(model, buildGeminiStudioBody(messages, mode, maxTokens), key, signal);
    let completion: Completion;
    try {
      completion = await attempt("schema");
    } catch (error) {
      if (!isUnsupportedFormat(error)) throw error;
      completion = await attempt("json");
    }
    return { content: completion.content, model: completion.model ?? model };
  }
  const model = resolveNexusModel();
  const attempt = (mode: StudioFormatMode) => completeNexus(buildNexusStudioBody(messages, model, mode, maxTokens), key, signal, onContent);
  let completion: Completion;
  let commit: (() => void) | undefined;
  if (preferredNexusFormat(model) === "json") {
    try {
      completion = await attempt("json");
    } catch (error) {
      if (isUnsupportedFormat(error)) nexusFormatCache.delete(model);
      throw error;
    }
  } else {
    try {
      completion = await attempt("schema");
    } catch (error) {
      if (!isUnsupportedFormat(error) || signal.aborted) throw error;
      completion = await attempt("json");
      commit = () => {
        if (!signal.aborted) rememberNexusFormat(model, "json");
      };
    }
  }
  const resolved: ResolvedCompletion = { content: completion.content, model: completion.model ?? model };
  if (commit) resolved.commit = commit;
  return resolved;
}

async function completeText(
  engine: Engine,
  key: string,
  messages: StudioMessages,
  maxTokens: number,
  signal: AbortSignal,
): Promise<ResolvedCompletion> {
  if (engine === "gemini") {
    const model = resolveGeminiModel();
    const completion = await completeGemini(model, buildGeminiStudioBody(messages, "text", maxTokens), key, signal);
    return { content: completion.content, model: completion.model ?? model };
  }
  const model = resolveNexusModel();
  const completion = await completeNexus(buildNexusStudioBody(messages, model, "text", maxTokens), key, signal);
  return { content: completion.content, model: completion.model ?? model };
}

async function runStudio(
  request: StudioRequest,
  key: string,
  signal: AbortSignal,
  preview?: (board: Board) => void,
): Promise<{ board: Board; insight: Insight; model: string }> {
  const cleaned = captureText(request.text);
  if (cleaned && cleaned !== request.text) request = { ...request, text: cleaned };
  const messages = buildStudioMessages(request);
  const visual = visualGuidance(request);
  const brainstorm = request.mode === "brainstorm" || (request.engine === "nexus" && !request.mode && brainstormGuidance(request));
  if (request.mode) messages.system += "\n\n" + modeGuidance(request.mode);
  if (request.engine === "nexus" && request.text) {
    const guidance = typeof brainstorm === "string" && brainstorm || turnGuidance(request);
    const capture = !visual && !brainstorm && !request.mode && !requestsLayout(request.text) ? conceptGuidance : "";
    messages.system = [messages.system, guidance, visual, capture].filter(Boolean).join("\n\n");
  }
  const apply = (plan: StudioPlan, speculative: boolean) => {
    if (brainstorm) plan = proposalPlan(request, plan);
    else if (request.engine === "nexus") plan = reconcileCorrections(request, plan);
    const result = applyStudioPlan(request.board, capturePlan(request, plan, Boolean(visual || brainstorm)), {
      preview: speculative, allowEdits: request.mode !== "challenge" && (!!request.text || request.context.length > 0),
    });
    if (brainstorm) {
      const original = new Set(request.board.items.map(item => item.id));
      const added = result.board.edges.filter(edge => !original.has(edge.from) || !original.has(edge.to));
      result.board.edges = [...request.board.edges, ...added];
    }
    return result;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = "";
  let lastSize = 0;
  let frames = 0;
  const flush = () => {
    timer = undefined;
    if (!pending || !preview || signal.aborted || frames >= 10) return;
    const content = pending;
    pending = "";
    try {
      const plan = partialPlan(content);
      if (!plan || plan.patches.length + plan.layout.length <= lastSize) return;
      lastSize = plan.patches.length + plan.layout.length;
      preview(settleLayout(request.board, apply(plan, true).board));
      frames++;
      timer = setTimeout(flush, 120);
    } catch {
      return;
    }
  };
  const onContent = preview && ((content: string) => {
    if (frames >= 10 || signal.aborted) return;
    pending = content;
    if (!timer) flush();
  });
  let completion: ResolvedCompletion;
  try {
    completion = await completeStructured(
      request.engine,
      key,
      messages,
      request.preview ? PREVIEW_MAX_TOKENS : request.engine === "nexus" ? NEXUS_PLAN_MAX_TOKENS : STUDIO_MAX_TOKENS,
      signal,
      onContent,
    );
  } finally {
    clearTimeout(timer);
  }
  const applied = apply(parseStudioPlan(completion.content), request.preview);
  const board = settleLayout(request.board, applied.board);
  completion.commit?.();
  return { board, insight: applied.insight, model: completion.model };
}

async function runBrief(request: BriefRequest, key: string, signal: AbortSignal): Promise<{ brief: string; model: string }> {
  const messages = buildBriefMessages(request);
  const completion = await completeText(request.engine, key, messages, BRIEF_MAX_TOKENS, signal);
  const summary = completion.content.trim();
  const brief = messages.appendix ? `${summary}\n\n${messages.appendix}` : summary;
  if (!summary || brief.length > MAX_BRIEF_OUTPUT_CHARS) throw new Error("invalid_model_output");
  return { brief, model: completion.model };
}

async function withUpstreamTimeout<T>(
  clientSignal: AbortSignal,
  timeoutMs: number,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (clientSignal.aborted) controller.abort();
  else clientSignal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await task(controller.signal);
  } catch (error) {
    if (timedOut) throw new HttpError(504, "timeout", "The studio request timed out.");
    if (clientSignal.aborted) throw new HttpError(408, "aborted", "The studio request was cancelled.");
    throw error;
  } finally {
    clearTimeout(timer);
    clientSignal.removeEventListener("abort", onAbort);
  }
}

function mapFailure(error: unknown): Error | null {
  if (error instanceof HttpError) {
    if (error.code === "aborted") return null;
    return error;
  }
  if (error instanceof UpstreamStatusError) return new HttpError(502, "provider_error", PROVIDER_ERROR_MESSAGE);
  if (error instanceof Error) {
    if (error.message === "brief_too_large") return new HttpError(413, "brief_too_large", "Reduce the scope or use the local brief.");
    if (error.message === "completion_truncated") {
      return new HttpError(502, "completion_truncated", "The provider reached its output limit. Try a smaller request.");
    }
    if (
      error.message === "invalid_model_output" ||
      error.message === "empty_completion" ||
      error.message === "blocked_completion" ||
      error.message === "invalid_stream_event"
    ) {
      return new HttpError(502, "invalid_model_output", "The studio service returned an unusable result.");
    }
  }
  return new HttpError(502, "provider_error", PROVIDER_ERROR_MESSAGE);
}

function providerName(engine: Engine): string {
  return engine === "gemini" ? "Gemini" : "Fireworks";
}

async function handleStudio(req: IncomingMessage, res: ServerResponse, timeoutMs: number): Promise<void> {
  const body = await readBody(req, MAX_BODY_BYTES);
  let request: StudioRequest;
  try {
    request = parseStudioRequest(parseJson(body));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "invalid_request", "Request body is not a valid studio request.");
  }
  const client = new AbortController();
  const onAborted = () => client.abort();
  const onReqClose = () => {
    if (!req.complete && !res.writableEnded) client.abort();
  };
  const onClose = () => {
    if (!res.writableEnded) client.abort();
  };
  req.on("aborted", onAborted);
  req.on("close", onReqClose);
  res.on("close", onClose);
  try {
    const key = await providerKey(request.engine === "nexus" ? "fireworks" : "gemini");
    if (!key) throw new HttpError(503, "provider_unavailable", `${providerName(request.engine)} is not configured on this machine.`);
    if (client.signal.aborted) return;
    const stream = request.engine === "nexus" && !request.preview && request.text && req.headers.accept?.includes("application/x-ndjson");
    const preview = stream ? (board: Board) => {
      if (res.destroyed || res.writableNeedDrain || client.signal.aborted) return;
      if (!res.headersSent) res.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store, no-transform",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin",
      });
      res.write(JSON.stringify({ type: "preview", board }) + "\n");
    } : undefined;
    const result = await withUpstreamTimeout(client.signal, timeoutMs, (signal) => runStudio(request, key, signal, preview));
    if (res.headersSent) res.end(JSON.stringify({ type: "result", ...result }) + "\n");
    else sendJson(res, 200, result);
  } catch (error) {
    const mapped = mapFailure(error);
    if (res.headersSent && mapped instanceof HttpError && !res.destroyed) {
      res.end(JSON.stringify({ type: "error", code: mapped.code }) + "\n");
      return;
    }
    if (mapped) throw mapped;
  } finally {
    req.off("aborted", onAborted);
    req.off("close", onReqClose);
    res.off("close", onClose);
  }
}

async function handleBrief(req: IncomingMessage, res: ServerResponse, timeoutMs: number): Promise<void> {
  const body = await readBody(req, MAX_BODY_BYTES);
  let request: BriefRequest;
  try {
    request = parseBriefRequest(parseJson(body));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "invalid_request", "Request body is not a valid brief request.");
  }
  const client = new AbortController();
  const onAborted = () => client.abort();
  const onReqClose = () => {
    if (!req.complete && !res.writableEnded) client.abort();
  };
  const onClose = () => {
    if (!res.writableEnded) client.abort();
  };
  req.on("aborted", onAborted);
  req.on("close", onReqClose);
  res.on("close", onClose);
  try {
    const key = await providerKey(request.engine === "nexus" ? "fireworks" : "gemini");
    if (!key) throw new HttpError(503, "provider_unavailable", `${providerName(request.engine)} is not configured on this machine.`);
    if (client.signal.aborted) return;
    const result = await withUpstreamTimeout(client.signal, timeoutMs, (signal) => runBrief(request, key, signal));
    sendJson(res, 200, result);
  } catch (error) {
    const mapped = mapFailure(error);
    if (mapped) throw mapped;
  } finally {
    req.off("aborted", onAborted);
    req.off("close", onReqClose);
    res.off("close", onClose);
  }
}

async function providerAvailable(provider: KeyProvider): Promise<boolean> {
  try {
    return Boolean(await providerKey(provider));
  } catch {
    return false;
  }
}

function createMiddleware(timeoutMs: number): Middleware {
  return (req, res, next) => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: { code: "bad_request", message: "Malformed request URL." } });
      return;
    }
    if (pathname !== STUDIO_ENDPOINT && pathname !== BRIEF_ENDPOINT && pathname !== ENGINES_ENDPOINT) {
      next();
      return;
    }
    void (async () => {
      try {
        const method = req.method ?? "GET";
        if (pathname === ENGINES_ENDPOINT) {
          const guardError = guardRequest(req, false);
          if (guardError) throw new HttpError(403, "forbidden", guardError);
          if (method !== "GET") {
            res.setHeader("Allow", "GET");
            throw new HttpError(405, "method_not_allowed", "Method not allowed.");
          }
          const [nexus, gemini] = await Promise.all([providerAvailable("fireworks"), providerAvailable("gemini")]);
          sendJson(res, 200, { nexus, gemini });
          return;
        }
        const guardError = guardRequest(req, method === "POST");
        if (guardError) throw new HttpError(403, "forbidden", guardError);
        if (method !== "POST") {
          res.setHeader("Allow", "POST");
          throw new HttpError(405, "method_not_allowed", "Method not allowed.");
        }
        if (pathname === STUDIO_ENDPOINT) await handleStudio(req, res, timeoutMs);
        else await handleBrief(req, res, timeoutMs);
      } catch (error) {
        if (res.headersSent) {
          if (!res.writableEnded) res.end();
          return;
        }
        if (res.writableEnded || res.destroyed) return;
        if (error instanceof HttpError) {
          sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } });
          return;
        }
        sendJson(res, 500, {
          ok: false,
          error: { code: "internal_error", message: PROVIDER_ERROR_MESSAGE },
        });
      }
    })();
  };
}

export type StudioPluginOptions = {
  timeoutMs?: number;
};

export function studioPlugin(options: StudioPluginOptions = {}): Plugin {
  const requested = options.timeoutMs;
  const timeoutMs =
    typeof requested === "number" && Number.isFinite(requested) && requested > 0
      ? Math.max(1, Math.min(Math.floor(requested), MAX_UPSTREAM_TIMEOUT_MS))
      : UPSTREAM_TIMEOUT_MS;
  const middleware = createMiddleware(timeoutMs);
  return {
    name: "spoke-studio-ai",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
