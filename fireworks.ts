import type { IncomingMessage, ServerResponse } from "node:http";
import type { Plugin } from "vite";
import {
  PATCH_SCHEMA,
  RESPONSE_SCHEMA_NAME,
  buildMessages,
  collectCompletion,
  parseInterpretRequest,
  parseModelOutput,
} from "./inference.ts";
import type { InterpretRequest, Patch } from "./inference.ts";
import { providerKey } from "./providerKey.ts";

const PROVIDERS_PATH = "/__spoke/providers";
const INTERPRET_PATH = "/__spoke/interpret";
const FIREWORKS_URL = "https://api.fireworks.ai/inference/v1/chat/completions";
const MAX_BODY_BYTES = 512 * 1024;
const UPSTREAM_TIMEOUT_MS = 25_000;
const MAX_UPSTREAM_TIMEOUT_MS = 120_000;
const DEFAULT_MODEL = "auto";
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const FORMAT_ERROR_RE = /(response[_ ]?format|json[_ ]?schema|structured\s*output|json[_ ]?object|guided_json|grammar|unsupported.{0,40}format|format.{0,40}unsupported|format.{0,40}not supported)/i;

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
type ResponseFormatMode = "schema" | "json";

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

function guardRequest(req: IncomingMessage, mutating: boolean): string | null {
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
  if (mutating) {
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

export function promptCacheKey(session: string): string {
  let hash = 2166136261;
  for (let index = 0; index < session.length; index++) {
    hash ^= session.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return "spoke-interpret-v1-" + (hash >>> 0).toString(36);
}

export function resolveFireworksModel(): string {
  return process.env.SPOKE_FIREWORKS_MODEL?.trim() || DEFAULT_MODEL;
}

export function buildFireworksBody(
  request: InterpretRequest,
  model: string,
  mode: ResponseFormatMode,
): Record<string, unknown> {
  const responseFormat =
    mode === "schema"
      ? {
          type: "json_schema",
          json_schema: {
            name: RESPONSE_SCHEMA_NAME,
            schema: PATCH_SCHEMA,
          },
        }
      : { type: "json_object" };
  return {
    model,
    messages: buildMessages(request),
    stream: true,
    max_tokens: 1500,
    prompt_cache_key: promptCacheKey(request.session),
    response_format: responseFormat,
  };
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

async function postChat(
  body: Record<string, unknown>,
  key: string,
  signal: AbortSignal,
): Promise<{ content: string; model?: string }> {
  const response = await fetch(FIREWORKS_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    const detail = await readErrorDetail(response);
    throw new UpstreamStatusError(response.status, detail);
  }
  if (!response.body) throw new Error("missing_body");
  return collectCompletion(response.body);
}

function isUnsupportedFormat(error: unknown): boolean {
  return (
    error instanceof UpstreamStatusError &&
    (error.status === 400 || error.status === 404 || error.status === 422) &&
    FORMAT_ERROR_RE.test(error.detail)
  );
}

async function runFireworks(
  request: InterpretRequest,
  key: string,
  signal: AbortSignal,
): Promise<{ patches: Patch[]; model: string }> {
  const model = resolveFireworksModel();
  const attempt = (mode: ResponseFormatMode) => postChat(buildFireworksBody(request, model, mode), key, signal);
  let completion: { content: string; model?: string };
  try {
    completion = await attempt("schema");
  } catch (error) {
    if (!isUnsupportedFormat(error)) throw error;
    completion = await attempt("json");
  }
  const patches = parseModelOutput(completion.content);
  return { patches, model: completion.model ?? model };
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
    if (timedOut) throw new HttpError(504, "timeout", "The interpretation timed out.");
    if (clientSignal.aborted) throw new HttpError(408, "aborted", "The interpretation was cancelled.");
    throw error;
  } finally {
    clearTimeout(timer);
    clientSignal.removeEventListener("abort", onAbort);
  }
}

async function handleInterpret(req: IncomingMessage, res: ServerResponse, timeoutMs: number): Promise<void> {
  const body = await readBody(req, MAX_BODY_BYTES);
  let request: InterpretRequest;
  try {
    request = parseInterpretRequest(parseJson(body));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "invalid_request", "Request body is not a valid interpretation request.");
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
    const key = await providerKey("fireworks");
    if (!key) throw new HttpError(503, "provider_unavailable", "Fireworks is not configured on this machine.");
    if (client.signal.aborted) return;
    const result = await withUpstreamTimeout(client.signal, timeoutMs, (signal) => runFireworks(request, key, signal));
    sendJson(res, 200, { patches: result.patches, model: result.model });
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.code === "aborted") return;
      throw error;
    }
    if (error instanceof UpstreamStatusError) {
      throw new HttpError(502, "provider_error", "The interpretation service could not complete the request.");
    }
    if (error instanceof Error && error.message === "invalid_model_output") {
      throw new HttpError(502, "invalid_model_output", "The interpretation service returned an unusable result.");
    }
    throw new HttpError(502, "provider_error", "The interpretation service could not complete the request.");
  } finally {
    req.off("aborted", onAborted);
    req.off("close", onReqClose);
    res.off("close", onClose);
  }
}

async function providerAvailable(provider: "fireworks" | "deepgram"): Promise<boolean> {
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
    if (pathname !== PROVIDERS_PATH && pathname !== INTERPRET_PATH) {
      next();
      return;
    }
    void (async () => {
      try {
        const method = req.method ?? "GET";
        if (pathname === PROVIDERS_PATH) {
          const guardError = guardRequest(req, false);
          if (guardError) throw new HttpError(403, "forbidden", guardError);
          if (method !== "GET") {
            res.setHeader("Allow", "GET");
            throw new HttpError(405, "method_not_allowed", "Method not allowed.");
          }
          const [fireworks, deepgram] = await Promise.all([providerAvailable("fireworks"), providerAvailable("deepgram")]);
          sendJson(res, 200, { fireworks, deepgram });
          return;
        }
        const guardError = guardRequest(req, method === "POST");
        if (guardError) throw new HttpError(403, "forbidden", guardError);
        if (method !== "POST") {
          res.setHeader("Allow", "POST");
          throw new HttpError(405, "method_not_allowed", "Method not allowed.");
        }
        await handleInterpret(req, res, timeoutMs);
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
          error: { code: "internal_error", message: "The interpretation service could not complete the request." },
        });
      }
    })();
  };
}

export type FireworksPluginOptions = {
  timeoutMs?: number;
};

export function fireworksPlugin(options: FireworksPluginOptions = {}): Plugin {
  const requested = options.timeoutMs;
  const timeoutMs =
    typeof requested === "number" && Number.isFinite(requested) && requested > 0
      ? Math.max(1, Math.min(Math.floor(requested), MAX_UPSTREAM_TIMEOUT_MS))
      : UPSTREAM_TIMEOUT_MS;
  const middleware = createMiddleware(timeoutMs);
  return {
    name: "spoke-fireworks-interpret",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}