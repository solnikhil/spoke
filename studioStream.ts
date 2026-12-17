import { emptyInsight, parseStudioResponse } from "./studio.ts";
import type { StudioResult } from "./studio.ts";
import type { Board } from "./model.ts";

const MAX_LINE_BYTES = 1024 * 1024;
const PREVIEW_MODEL = "preview";
const SAFE_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const LOCAL_CODES = new Set(["aborted", "invalid_response", "line_too_large", "studio_failed"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function join(parts: Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

export async function readStudioStream(
  response: Response,
  signal: AbortSignal,
  onPreview: (board: Board) => void,
): Promise<StudioResult> {
  if (signal.aborted) throw new Error("aborted");
  if (!response.ok) throw new Error("studio_failed");
  const type = (response.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/x-ndjson") throw new Error("invalid_response");
  if (!response.body) throw new Error("invalid_response");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let final: StudioResult | null = null;
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const abort = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });

  const line = (bytes: Uint8Array): void => {
    const text = decoder.decode(bytes).trim();
    if (!text) return;
    if (final) throw new Error("invalid_response");
    let event: unknown;
    try {
      event = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(event)) return;
    if (event.type === "preview") {
      let preview: StudioResult;
      try {
        preview = parseStudioResponse({ board: event.board, insight: emptyInsight(), model: PREVIEW_MODEL });
      } catch {
        return;
      }
      onPreview(preview.board);
      return;
    }
    if (event.type === "result") {
      final = parseStudioResponse(event);
      return;
    }
    if (event.type === "error") {
      throw new Error(typeof event.code === "string" && SAFE_CODE.test(event.code) ? event.code : "studio_failed");
    }
  };

  try {
    for (;;) {
      if (signal.aborted) throw new Error("aborted");
      const { done, value } = await reader.read();
      if (signal.aborted) throw new Error("aborted");
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      let offset = 0;
      while (offset < value.byteLength) {
        const newline = value.indexOf(10, offset);
        const end = newline === -1 ? value.byteLength : newline;
        const size = end - offset;
        if (pendingBytes + size > MAX_LINE_BYTES) throw new Error("line_too_large");
        if (size > 0) {
          pending.push(value.subarray(offset, end));
          pendingBytes += size;
        }
        if (newline === -1) break;
        const complete = join(pending, pendingBytes);
        pending = [];
        pendingBytes = 0;
        line(complete);
        if (signal.aborted) throw new Error("aborted");
        offset = newline + 1;
      }
    }
    if (pendingBytes > 0) {
      if (signal.aborted) throw new Error("aborted");
      line(join(pending, pendingBytes));
    }
    if (signal.aborted) throw new Error("aborted");
    if (!final) throw new Error("invalid_response");
    return final;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (signal.aborted) throw new Error("aborted");
    const code = error instanceof Error ? error.message : "";
    if (LOCAL_CODES.has(code) || SAFE_CODE.test(code)) throw new Error(code);
    throw new Error("invalid_response");
  } finally {
    signal.removeEventListener("abort", abort);
    try {
      reader.releaseLock();
    } catch {
      void 0;
    }
  }
}
