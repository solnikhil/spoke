import type { Board, Edge, Item } from "./model.ts";

export const INTERPRET_ENDPOINT = "/__spoke/interpret";
export const MAX_TEXT_CHARS = 4000;
export const MAX_SESSION_CHARS = 128;
export const MAX_SELECTED = 100;
export const MAX_PATCHES = 24;
export const MAX_NEIGHBORHOOD_ITEMS = 48;
export const MAX_NEIGHBORHOOD_EDGES = 96;
export const RESPONSE_SCHEMA_NAME = "spoke_semantic_patches";

export const KINDS = ["actor", "action", "feature", "constraint", "question", "goal", "note", "decision"] as const;
export type Kind = (typeof KINDS)[number];

export const STATUSES = ["accepted", "deferred", "open", "proposed", "rejected"] as const;
export type Status = (typeof STATUSES)[number];

export type Patch =
  | { op: "add"; text: string; kind?: Kind; status?: Status; after?: string; group?: string; ref?: string }
  | { op: "edit"; id: string; text?: string; kind?: Kind; status?: Status }
  | { op: "connect"; from: string; to: string; label?: string }
  | { op: "disconnect"; from: string; to?: string }
  | { op: "defer"; id: string }
  | { op: "reject"; id: string }
  | { op: "supersede"; id: string; text: string; kind?: Kind; status?: Status }
  | { op: "group"; ids: string[]; ungroup?: boolean; name?: string }
  | { op: "question"; id?: string; text?: string; after?: string; ref?: string }
  | { op: "decision"; id?: string; text?: string; after?: string; ref?: string };

export type InterpretRequest = {
  board: Board;
  text: string;
  selected: string[];
  session: string;
};

export type InterpretResponse = {
  patches: Patch[];
  model: string;
};

export type ChatMessage = {
  role: "system" | "user";
  content: string;
};

function opSchema(
  op: string,
  properties: Record<string, unknown>,
  required: string[],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["op", ...required],
    properties: { op: { enum: [op] }, ...properties },
    ...extra,
  };
}

const ID_SCHEMA = { type: "string", minLength: 1, maxLength: 120 };
const TEXT_SCHEMA = { type: "string", minLength: 1, maxLength: 600 };
const KIND_SCHEMA = { type: "string", enum: [...KINDS] };
const STATUS_SCHEMA = { type: "string", enum: [...STATUSES] };

export const PATCH_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["patches"],
  properties: {
    patches: {
      type: "array",
      maxItems: MAX_PATCHES,
      items: {
        anyOf: [
          opSchema(
            "add",
            {
              text: TEXT_SCHEMA,
              kind: KIND_SCHEMA,
              status: STATUS_SCHEMA,
              after: ID_SCHEMA,
              group: ID_SCHEMA,
              ref: { type: "string", minLength: 1, maxLength: 64 },
            },
            ["text"],
          ),
          opSchema("edit", { id: ID_SCHEMA, text: TEXT_SCHEMA, kind: KIND_SCHEMA, status: STATUS_SCHEMA }, ["id"]),
          opSchema("connect", { from: ID_SCHEMA, to: ID_SCHEMA, label: { type: "string", maxLength: 100 } }, ["from", "to"]),
          opSchema("disconnect", { from: ID_SCHEMA, to: ID_SCHEMA }, ["from"]),
          opSchema("defer", { id: ID_SCHEMA }, ["id"]),
          opSchema("reject", { id: ID_SCHEMA }, ["id"]),
          opSchema("supersede", { id: ID_SCHEMA, text: TEXT_SCHEMA, kind: KIND_SCHEMA, status: STATUS_SCHEMA }, ["id", "text"]),
          opSchema("group", { ids: { type: "array", minItems: 1, maxItems: 50, items: ID_SCHEMA }, ungroup: { type: "boolean" }, name: { type: "string", maxLength: 40 } }, ["ids"]),
          opSchema(
            "question",
            { id: ID_SCHEMA, text: TEXT_SCHEMA, after: ID_SCHEMA, ref: { type: "string", minLength: 1, maxLength: 64 } },
            [],
            { anyOf: [{ required: ["id"] }, { required: ["text"] }] },
          ),
          opSchema(
            "decision",
            { id: ID_SCHEMA, text: TEXT_SCHEMA, after: ID_SCHEMA, ref: { type: "string", minLength: 1, maxLength: 64 } },
            [],
            { anyOf: [{ required: ["id"] }, { required: ["text"] }] },
          ),
        ],
      },
    },
  },
};

export const STABLE_PREFIX = [
  "You are Spoke's semantic interpreter. Convert the user's latest utterance into a minimal list of patch operations on an existing thinking-board snapshot.",
  "The snapshot is the board BEFORE any local interpretation of the utterance, so the utterance has not been applied yet. Return only operations directly supported by the utterance and the board.",
  "Output JSON only: one object shaped exactly like {\"patches\":[...]}. Never output prose, markdown, or code fences.",
  "",
  "Patch operations:",
  "- add: create a thought. Fields: text, optional kind, optional status, optional after (anchor id or ref), optional group, optional ref (a short alias for later operations in this batch).",
  "- edit: reword the same thought or change its kind/status. Fields: id, optional text, optional kind, optional status. Omit text to change only kind or status; use status accepted to accept a proposal.",
  "- connect: add a directed edge. Fields: from, to, optional label. from and to are existing item ids or refs defined earlier in the batch.",
  "- disconnect: remove an edge. Fields: from, optional to. With to, remove only that pair; without to, remove every edge touching from.",
  "- defer: park an existing thought for later. Fields: id.",
  "- reject: retire an existing thought and its edges. Fields: id.",
  "- supersede: replace an existing thought with a corrected or different one. Fields: id, text, optional kind, optional status. The old thought is rejected and the new one inherits its position and edges.",
  "- group: group two or more existing thoughts. Fields: ids, optional ungroup boolean. With ungroup true, remove those thoughts from their groups.",
  "- question: add a new open question with text (optional after, ref), or convert an existing thought with id (optional replacement text).",
  "- decision: add a new accepted decision with text (optional after, ref), or convert an existing thought with id (optional replacement text).",
  "",
  "Kinds: actor, action, feature, constraint, question, goal, note, decision.",
  "Statuses: accepted (default for decisions, actions, actors, constraints, goals), proposed (could, might, consider, suggestion), open (questions), deferred (later, someday, not now), rejected (explicitly excluded or removed).",
  "Add kind defaults from the wording: constraint for must/never/only rules, feature for capabilities, action for things people do, actor for people or systems, question for questions, note otherwise. Add status defaults from the wording unless status is given.",
  "",
  "Rules:",
  "- Use existing ids exactly as given. Never invent an id for an existing thought. Give every new thought that a later operation references a unique ref such as n1, and use that ref in later operations.",
  "- Never duplicate a live thought or an edge. If the utterance restates something already present, edit or supersede the existing thought instead of adding it. Edges are unique regardless of direction.",
  "- Treat wait/actually/sorry/instead/no corrections as edits, supersedes, rejections, or deferrals of the relevant existing thoughts.",
  "- Use supersede when the subject changes or the old thought is replaced; use edit when only the wording or metadata changes.",
  "- Questions become question/open. Choices or commitments become decision/accepted. Suggestions become proposed unless deferred. Exclusions become reject. Later/someday become defer.",
  "- Use disconnect for unlink/detach/no longer connected requests. Use group for grouping requests. Ungroup removes group membership.",
  "- Return an empty patches list for noise, filler, undo/redo, zoom/focus, selection commands, handoff requests, or anything with no board-level semantic change.",
  "- Do not answer questions, do not execute board commands, and do not invent facts.",
  "- Keep each text short, sentence case, in the user's language, with no trailing punctuation. Keep the list small: the fewest operations needed, at most 24.",
].join("\n");

export function buildMessages(request: InterpretRequest): ChatMessage[] {
  const items = request.board.items.map((item) => {
    const row: Record<string, unknown> = { id: item.id, text: item.text, kind: item.kind, status: item.status };
    if (item.group) row.group = item.group;
    return row;
  });
  const edges = request.board.edges.map((edge) => {
    const row: Record<string, unknown> = { from: edge.from, to: edge.to };
    if (edge.label) row.label = edge.label;
    return row;
  });
  const context = JSON.stringify({ utterance: request.text, selected: request.selected, items, edges }) ?? "";
  return [
    { role: "system", content: STABLE_PREFIX },
    { role: "user", content: context },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstPresent(raw: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const value = raw[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function readId(value: unknown): string {
  if (typeof value !== "string") throw new Error("invalid_patch");
  const text = value.trim();
  if (!text || text.length > 120) throw new Error("invalid_patch");
  return text;
}

function readOptionalId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  return readId(value);
}

function readText(value: unknown, max: number): string {
  if (typeof value !== "string") throw new Error("invalid_patch");
  const text = value.trim();
  if (!text || text.length > max) throw new Error("invalid_patch");
  return text;
}

function readOptionalText(value: unknown, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  return readText(value, max);
}

function readOptionalLabel(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error("invalid_patch");
  const text = value.trim();
  if (!text) return undefined;
  if (text.length > 100) throw new Error("invalid_patch");
  return text;
}

function readEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error("invalid_patch");
  const text = value.trim().toLowerCase() as T;
  if (!allowed.includes(text)) throw new Error("invalid_patch");
  return text;
}

function parseIdList(raw: Record<string, unknown>, keys: string[]): string[] {
  const ids: string[] = [];
  for (const key of keys) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value === "string") {
      ids.push(readId(value));
      continue;
    }
    if (!Array.isArray(value)) throw new Error("invalid_patch");
    for (const entry of value) ids.push(readId(entry));
  }
  if (ids.length === 0 || ids.length > 50) throw new Error("invalid_patch");
  return ids;
}

function parseOp(raw: unknown): Patch[] {
  if (!isRecord(raw)) throw new Error("invalid_patch");
  const op = typeof raw.op === "string" ? raw.op.trim().toLowerCase() : "";
  switch (op) {
    case "add": {
      const text = readText(raw.text, 600);
      const kind = readEnum(raw.kind, KINDS);
      const status = readEnum(raw.status, STATUSES);
      const after = readOptionalId(firstPresent(raw, ["after", "afterId", "anchor", "anchorId"]));
      const group = readOptionalId(firstPresent(raw, ["group", "groupId"]));
      const ref = readOptionalId(firstPresent(raw, ["ref", "tempId", "localId", "id"]));
      const patch: Extract<Patch, { op: "add" }> = { op: "add", text };
      if (kind) patch.kind = kind;
      if (status) patch.status = status;
      if (after) patch.after = after;
      if (group) patch.group = group;
      if (ref) patch.ref = ref;
      return [patch];
    }
    case "edit": {
      const id = readId(firstPresent(raw, ["id", "itemId", "targetId", "target"]));
      const text = readOptionalText(firstPresent(raw, ["text", "newText"]), 600);
      const kind = readEnum(raw.kind, KINDS);
      const status = readEnum(raw.status, STATUSES);
      if (!text && !kind && !status) throw new Error("invalid_patch");
      const patch: Extract<Patch, { op: "edit" }> = { op: "edit", id };
      if (text) patch.text = text;
      if (kind) patch.kind = kind;
      if (status) patch.status = status;
      return [patch];
    }
    case "connect": {
      const from = readId(firstPresent(raw, ["from", "fromId", "from_id", "source", "sourceId"]));
      const to = readId(firstPresent(raw, ["to", "toId", "to_id", "target", "targetId"]));
      const label = readOptionalLabel(raw.label);
      const patch: Extract<Patch, { op: "connect" }> = { op: "connect", from, to };
      if (label) patch.label = label;
      return [patch];
    }
    case "disconnect": {
      const from = readId(firstPresent(raw, ["from", "fromId", "from_id", "source", "sourceId", "id"]));
      const to = readOptionalId(firstPresent(raw, ["to", "toId", "to_id", "target", "targetId"]));
      const patch: Extract<Patch, { op: "disconnect" }> = { op: "disconnect", from };
      if (to) patch.to = to;
      return [patch];
    }
    case "defer":
    case "reject": {
      const ids = parseIdList(raw, ["id", "ids"]);
      return ids.map((id): Patch => (op === "defer" ? { op: "defer", id } : { op: "reject", id }));
    }
    case "supersede": {
      const id = readId(firstPresent(raw, ["id", "itemId", "targetId", "oldId", "target"]));
      const text = readText(firstPresent(raw, ["text", "newText", "replacement", "with"]), 600);
      const kind = readEnum(raw.kind, KINDS);
      const status = readEnum(raw.status, STATUSES);
      const patch: Extract<Patch, { op: "supersede" }> = { op: "supersede", id, text };
      if (kind) patch.kind = kind;
      if (status) patch.status = status;
      return [patch];
    }
    case "group":
    case "ungroup": {
      const ids = parseIdList(raw, ["ids", "members", "itemIds", "id"]);
      if (raw.ungroup !== undefined && typeof raw.ungroup !== "boolean") throw new Error("invalid_patch");
      const ungroup = op === "ungroup" || raw.ungroup === true;
      const patch: Extract<Patch, { op: "group" }> = { op: "group", ids };
      if (ungroup) patch.ungroup = true;
      const name = readOptionalText(firstPresent(raw, ["name", "label", "title"]), 40);
      if (name && !ungroup) patch.name = name;
      return [patch];
    }
    case "question":
    case "decision": {
      const id = readOptionalId(firstPresent(raw, ["id", "itemId", "targetId"]));
      const text = readOptionalText(firstPresent(raw, ["text", "newText"]), 600);
      const after = readOptionalId(firstPresent(raw, ["after", "afterId", "anchor", "anchorId"]));
      const ref = readOptionalId(firstPresent(raw, ["ref", "tempId", "localId"]));
      if (!id && !text) throw new Error("invalid_patch");
      const patch: Extract<Patch, { op: "question" } | { op: "decision" }> = op === "question" ? { op: "question" } : { op: "decision" };
      if (id) patch.id = id;
      if (text) patch.text = text;
      if (after) patch.after = after;
      if (ref) patch.ref = ref;
      return [patch];
    }
    default:
      throw new Error("invalid_patch");
  }
}

export function parsePatches(value: unknown): Patch[] {
  const raw = Array.isArray(value) ? value : isRecord(value) && Array.isArray(value.patches) ? value.patches : null;
  if (!raw || raw.length > MAX_PATCHES) throw new Error("invalid_patches");
  const patches: Patch[] = [];
  for (const entry of raw) {
    for (const patch of parseOp(entry)) {
      patches.push(patch);
      if (patches.length > MAX_PATCHES) throw new Error("invalid_patches");
    }
  }
  return patches;
}

export function parseModelOutput(content: string): Patch[] {
  if (typeof content !== "string" || !content.trim()) throw new Error("invalid_model_output");
  let text = content.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
  if (fenced) text = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("invalid_model_output");
    try {
      parsed = JSON.parse(text.slice(start, end + 1));
    } catch {
      throw new Error("invalid_model_output");
    }
  }
  try {
    return parsePatches(parsed);
  } catch {
    throw new Error("invalid_model_output");
  }
}

function parseBoard(value: unknown): Board {
  if (!isRecord(value) || !Array.isArray(value.items) || !Array.isArray(value.edges)) throw new Error("bad_board");
  const rawItems: unknown[] = value.items;
  const rawEdges: unknown[] = value.edges;
  if (rawItems.length > 800 || rawEdges.length > 1600) throw new Error("bad_board");
  const number = (raw: unknown): number => {
    if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error("bad_board");
    return raw;
  };
  const string = (raw: unknown, max: number): string => {
    if (typeof raw !== "string" || raw.length === 0 || raw.length > max) throw new Error("bad_board");
    return raw;
  };
  const ids = new Set<string>();
  const items: Item[] = rawItems.map((raw) => {
    if (!isRecord(raw)) throw new Error("bad_board");
    const id = readId(raw.id);
    if (ids.has(id)) throw new Error("bad_board");
    ids.add(id);
    if (typeof raw.text !== "string") throw new Error("bad_board");
    const item: Item = {
      id,
      text: raw.text.slice(0, 2000),
      x: number(raw.x),
      y: number(raw.y),
      w: number(raw.w),
      h: number(raw.h),
      color: string(raw.color, 40),
      kind: string(raw.kind, 40),
      status: string(raw.status, 40),
    };
    if (raw.group !== undefined) {
      if (typeof raw.group !== "string" || raw.group.length > 120) throw new Error("bad_board");
      if (raw.group) item.group = raw.group;
    }
    return item;
  });
  const edgeIds = new Set<string>();
  const edges: Edge[] = [];
  for (const raw of rawEdges) {
    if (!isRecord(raw)) throw new Error("bad_board");
    const id = readId(raw.id);
    if (edgeIds.has(id)) throw new Error("bad_board");
    edgeIds.add(id);
    const from = readId(raw.from);
    const to = readId(raw.to);
    if (raw.label !== undefined && (typeof raw.label !== "string" || raw.label.length > 200)) throw new Error("bad_board");
    if (!ids.has(from) || !ids.has(to) || from === to) continue;
    const edge: Edge = { id, from, to };
    if (typeof raw.label === "string" && raw.label) edge.label = raw.label;
    edges.push(edge);
  }
  return { items, edges };
}

export function selectNeighborhood(
  board: Board,
  selected: string[],
  itemLimit = MAX_NEIGHBORHOOD_ITEMS,
  edgeLimit = MAX_NEIGHBORHOOD_EDGES,
): { board: Board; selected: string[] } {
  const limit = Math.max(1, Math.min(itemLimit, MAX_NEIGHBORHOOD_ITEMS));
  const edgeCap = Math.max(0, Math.min(edgeLimit, MAX_NEIGHBORHOOD_EDGES));
  const byId = new Map<string, Item>();
  for (const item of board.items) if (!byId.has(item.id)) byId.set(item.id, item);
  const wanted: string[] = [];
  for (const id of selected) {
    if (byId.has(id) && !wanted.includes(id)) wanted.push(id);
    if (wanted.length >= limit) break;
  }
  const include = new Set<string>();
  const add = (id: string): boolean => {
    if (include.size >= limit || !byId.has(id) || include.has(id)) return false;
    include.add(id);
    return true;
  };
  for (const id of wanted) add(id);
  if (wanted.length > 0) {
    const adjacent = new Map<string, Set<string>>();
    const link = (a: string, b: string) => {
      if (!adjacent.has(a)) adjacent.set(a, new Set());
      adjacent.get(a)?.add(b);
    };
    for (const edge of board.edges) {
      if (!byId.has(edge.from) || !byId.has(edge.to) || edge.from === edge.to) continue;
      link(edge.from, edge.to);
      link(edge.to, edge.from);
    }
    const groups = new Map<string, string[]>();
    for (const item of board.items) {
      if (!item.group) continue;
      if (!groups.has(item.group)) groups.set(item.group, []);
      groups.get(item.group)?.push(item.id);
    }
    let frontier = [...wanted];
    for (let depth = 0; depth < 2 && frontier.length > 0 && include.size < limit; depth++) {
      const next: string[] = [];
      for (const id of frontier) {
        const item = byId.get(id);
        const neighbors = new Set<string>(adjacent.get(id) ?? []);
        if (item?.group) for (const member of groups.get(item.group) ?? []) neighbors.add(member);
        for (const neighbor of neighbors) {
          if (add(neighbor)) next.push(neighbor);
          if (include.size >= limit) break;
        }
        if (include.size >= limit) break;
      }
      frontier = next;
    }
  }
  for (const rejected of [false, true]) {
    for (let index = board.items.length - 1; index >= 0 && include.size < limit; index--) {
      const item = board.items[index];
      if ((item.status === "rejected") !== rejected) continue;
      add(item.id);
    }
  }
  const items = board.items.filter((item) => include.has(item.id)).map((item) => ({ ...item }));
  const edges = board.edges
    .filter((edge) => include.has(edge.from) && include.has(edge.to) && edge.from !== edge.to)
    .slice(0, edgeCap)
    .map((edge) => ({ ...edge }));
  return { board: { items, edges }, selected: wanted.filter((id) => include.has(id)) };
}

export function parseInterpretRequest(value: unknown): InterpretRequest {
  try {
    if (!isRecord(value)) throw new Error("bad_request");
    const board = parseBoard(value.board);
    const rawText = firstPresent(value, ["text", "utterance"]);
    if (typeof rawText !== "string") throw new Error("bad_request");
    const text = rawText.trim();
    if (!text || text.length > MAX_TEXT_CHARS) throw new Error("bad_request");
    const rawSelected = value.selected === undefined ? [] : value.selected;
    if (!Array.isArray(rawSelected) || rawSelected.length > MAX_SELECTED) throw new Error("bad_request");
    const selected: string[] = [];
    for (const entry of rawSelected) {
      const id = readId(entry);
      if (!selected.includes(id)) selected.push(id);
    }
    const rawSession = value.session === undefined ? "" : value.session;
    if (typeof rawSession !== "string" || rawSession.length > MAX_SESSION_CHARS) throw new Error("bad_request");
    const scoped = selectNeighborhood(board, selected);
    return { board: scoped.board, text, selected: scoped.selected, session: rawSession.trim() };
  } catch {
    throw new Error("invalid_request");
  }
}

export function parseInterpretResponse(value: unknown): InterpretResponse {
  if (!isRecord(value)) throw new Error("invalid_response");
  const patches = parsePatches(value.patches);
  if (typeof value.model !== "string") throw new Error("invalid_response");
  const model = value.model.trim();
  if (!model || model.length > 200) throw new Error("invalid_response");
  return { patches, model };
}

export type SseEvent = {
  event: string;
  data: string;
};

export function createSseParser(onEvent: (event: SseEvent) => void): { push(chunk: string): void; end(): void } {
  let buffer = "";
  let eventName = "message";
  let dataLines: string[] = [];
  const emit = () => {
    if (dataLines.length > 0) onEvent({ event: eventName, data: dataLines.join("\n") });
    eventName = "message";
    dataLines = [];
  };
  const line = (raw: string) => {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (text === "") {
      emit();
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon < 0 ? text : text.slice(0, colon);
    let value = colon < 0 ? "" : text.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") dataLines.push(value);
    else if (field === "event") eventName = value;
  };
  return {
    push(chunk: string) {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        line(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf("\n");
      }
    },
    end() {
      if (buffer.length > 0) line(buffer);
      buffer = "";
      emit();
    },
  };
}

export function parseSse(text: string): SseEvent[] {
  const events: SseEvent[] = [];
  const parser = createSseParser((event) => events.push(event));
  parser.push(text);
  parser.end();
  return events;
}

function contentText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    let out = "";
    for (const part of value) {
      if (isRecord(part) && typeof part.text === "string") out += part.text;
    }
    return out || undefined;
  }
  return undefined;
}

export async function collectCompletion(stream: ReadableStream<Uint8Array>, onContent?: (content: string) => void): Promise<{ content: string; model?: string }> {
  let content = "";
  let model: string | undefined;
  let done = false;
  const parser = createSseParser((event) => {
    if (done) return;
    if (event.event === "error") throw new Error("upstream_stream_error");
    const data = event.data.trim();
    if (!data) return;
    if (data === "[DONE]") {
      done = true;
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      throw new Error("invalid_stream_event");
    }
    if (!isRecord(parsed)) throw new Error("invalid_stream_event");
    if (parsed.error !== undefined && parsed.error !== null) throw new Error("upstream_stream_error");
    if (!model && typeof parsed.model === "string" && parsed.model.trim()) model = parsed.model.trim();
    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : undefined;
    if (!isRecord(choice)) return;
    if (choice.finish_reason === "length") throw new Error("completion_truncated");
    const delta = isRecord(choice.delta) ? contentText(choice.delta.content) : undefined;
    const message = isRecord(choice.message) ? contentText(choice.message.content) : undefined;
    const legacy = typeof choice.text === "string" ? choice.text : undefined;
    const piece = delta ?? message ?? legacy;
    if (piece) {
      content += piece;
      if (piece.includes("}")) onContent?.(content);
    }
  });
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  try {
    while (!done) {
      const result = await reader.read();
      if (result.done) break;
      if (result.value) parser.push(decoder.decode(result.value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  if (!content.trim()) throw new Error("empty_completion");
  return model ? { content, model } : { content };
}

export async function refine(
  board: Board,
  text: string,
  selected: string[],
  session: string,
  signal: AbortSignal,
): Promise<{ board: Board; model: string }> {
  const utterance = typeof text === "string" ? text.trim() : "";
  if (!utterance) throw new Error("empty_text");
  if (utterance.length > MAX_TEXT_CHARS) throw new Error("text_too_long");
  if (signal.aborted) throw new Error("aborted");
  const scoped = selectNeighborhood(board, selected ?? []);
  const payload: InterpretRequest = {
    board: scoped.board,
    text: utterance,
    selected: scoped.selected,
    session: (session ?? "").trim().slice(0, MAX_SESSION_CHARS),
  };
  const response = await fetch(INTERPRET_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-spoke-handoff": "1",
      accept: "application/json",
    },
    body: JSON.stringify(payload),
    signal,
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("interpret_failed");
  let raw: unknown;
  try {
    raw = await response.json();
  } catch {
    throw new Error("invalid_response");
  }
  const parsed = parseInterpretResponse(raw);
  return { board: applyPatches(board, parsed.patches), model: parsed.model };
}

const W = 220;
const H = 96;
const GAP_X = 80;
const GAP_Y = 32;
const OVERLAP_MARGIN = 16;
const REJECTED_COLOR = "#e5e7eb";

const COLORS: Record<string, string> = {
  actor: "#dcfce7",
  action: "#dbeafe",
  feature: "#ffedd5",
  constraint: "#fee2e2",
  question: "#fef9c3",
  goal: "#e0e7ff",
  note: "#f3e8ff",
  decision: "#ede9fe",
};

const STOP = new Set([
  "a", "an", "the", "to", "of", "for", "and", "or", "with", "on", "in", "at", "by", "from",
  "is", "are", "am", "be", "been", "being", "was", "were", "it", "its", "this", "that",
  "these", "those", "them", "they", "their", "there", "we", "i", "you", "your", "our", "my",
  "me", "us", "he", "she", "his", "her", "own", "should", "must", "will", "would", "can",
  "could", "may", "might", "shall", "do", "does", "did", "done", "as", "only", "also", "just",
  "please", "now", "so", "if", "then", "than", "but", "not", "no", "have", "has", "had",
  "about", "into", "over", "after", "before", "up", "out", "off", "again", "very", "really",
  "like", "what", "which", "who", "how", "why", "when", "where", "all", "any", "some", "more",
]);

const QUESTION_START = /^(what|how|why|who|whom|whose|when|where|which|do|does|did|should|can|is|are|will|would|have|has)\b/i;
const PROPOSED_RE = /\b(could|might|consider|considering|suggest|suggestion|proposal|propose|option|alternative|alternatively|perhaps|possibly|idea)\b/i;
const CONSTRAINT_RE = /\b(must|must not|should not|shouldn't|mustn't|never|cannot|can't|only|at most|at least|no more than|no less than|required|has to|have to|need to be|needs to be|limited to|maximum|minimum)\b/i;
const FEATURE_RE = /\b(feature|support|supports|allow|allows|enable|enables|let|lets|add|adds)\b/i;
const ACTOR_RE = /\b(teachers?|students?|admins?|administrators?|users?|builders?|managers?|mentors?|coaches?|team|teams|customers?|clients?|sellers?|buyers?|doctors?|patients?|parents?|agents?|system|systems|ai|assistant|bots?|guests?|members?|owners?|operators?|moderators?|reviewers?|authors?|editors?|developers?|designers?|researchers?|analysts?|staff|employees?|employers?|vendors?|suppliers?|partners?)\b/i;
const ACTION_RE = /\b(assign|assigns|upload|uploads|create|creates|share|shares|send|sends|review|reviews|approve|approves|plan|plans|build|builds|edit|edits|connect|connects|notify|notifies|track|tracks|export|exports|import|imports|pay|pays|login|log in|sign up|sign in|search|searches|filter|filters|comment|comments|invite|invites|delete|deletes|view|views|manage|manages|join|joins|post|posts|schedule|schedules|submit|submits|grade|grades|download|downloads|retrieve|retrieves|generate|generates|summari[sz]e|summari[sz]es|publish|publishes|book|books|buy|buys|sell|sells|order|orders|message|messages|chat|chats|call|calls|email|emails|record|records|store|stores|save|saves|sync|syncs|update|updates|verify|verifies|register|registers|enroll|enrolls|teach|teaches|learn|learns|study|studies|take|takes|complete|completes|answer|answers|ask|asks|browse|browses|select|selects|choose|chooses|compare|compares|rate|rates|report|reports|flag|flags|archive|archives|attach|attaches|merge|merges|move|moves|render|renders|draw|draws|annotate|annotates|remind|reminds|collect|collects|gather|gathers|organi[sz]e|organi[sz]es|sort|sorts|prioriti[sz]e|prioriti[sz]es|calculate|calculates|monitor|monitors|detect|detects|alert|alerts|escalate|escalates|deliver|delivers|ship|ships|refund|refunds|cancel|cancels|renew|renews|subscribe|subscribes|follow|follows|display|displays|list|lists|open|opens|close|closes|start|starts|finish|finishes|launch|launches|onboard|onboards|train|trains|coach|coaches|mentor|mentors|match|matches|rank|ranks|score|scores|evaluate|evaluates|assess|assesses|test|tests|deploy|deploys|integrate|integrates|migrate|migrates|backup|back up|restore|restores|encrypt|encrypts|log|logs|audit|audits|write|writes|read|reads|show|shows|hide|hides|add|adds|give|gives|get|gets|make|makes|put|puts|keep|keeps|find|finds|need|needs)\b/i;

type ApplyCtx = {
  items: Item[];
  edges: Edge[];
  aliases: Map<string, string>;
  groupAliases: Map<string, string>;
  nextItem: number;
  nextEdge: number;
  nextGroup: number;
  changed: boolean;
};

function isKind(value: string): value is Kind {
  return (KINDS as readonly string[]).includes(value);
}

function isStatus(value: string): value is Status {
  return (STATUSES as readonly string[]).includes(value);
}

function maxSuffix(ids: string[], prefix: string): number {
  let max = 0;
  const pattern = new RegExp("^" + prefix + "(\\d+)$");
  for (const id of ids) {
    const match = pattern.exec(id);
    if (match) max = Math.max(max, Number(match[1]));
  }
  return max;
}

function cleanText(raw: string): string {
  let text = raw.replace(/\s+/g, " ").trim();
  for (;;) {
    const next = text.replace(/^(please|and|so|also|then|um|uh|ok|okay|right)\b[\s,]*/i, "").trim();
    if (next === text) break;
    text = next;
  }
  text = text.replace(/[.!?;:,]+$/g, "").trim();
  for (;;) {
    const next = text.replace(/^(the|a|an)\b[\s,]*/i, "").trim();
    if (next === text) break;
    text = next;
  }
  text = text.replace(/[.!?;:,]+$/g, "").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : "";
}

function normKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => (token.length > 3 && token.endsWith("s") && !token.endsWith("ss") && !token.endsWith("us") ? token.slice(0, -1) : token))
    .filter((token) => !STOP.has(token))
    .join(" ");
}

function colorFor(kind: string, status: string): string {
  if (status === "rejected") return REJECTED_COLOR;
  return COLORS[kind] ?? COLORS.note;
}

function inferKind(text: string, isQuestion: boolean): Kind {
  if (isQuestion || QUESTION_START.test(text)) return "question";
  if (CONSTRAINT_RE.test(text)) return "constraint";
  if (FEATURE_RE.test(text)) return "feature";
  if (ACTION_RE.test(text)) return "action";
  if (ACTOR_RE.test(text)) return "actor";
  return "note";
}

function statusFromText(text: string, isQuestion: boolean): Status {
  if (isQuestion || QUESTION_START.test(text)) return "open";
  if (PROPOSED_RE.test(text)) return "proposed";
  return "accepted";
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: Item): boolean {
  return a.x < b.x + b.w + OVERLAP_MARGIN && b.x < a.x + a.w + OVERLAP_MARGIN && a.y < b.y + b.h + OVERLAP_MARGIN && b.y < a.y + a.h + OVERLAP_MARGIN;
}

function place(ctx: ApplyCtx, w: number, h: number, anchor: Item | null, side: "after" | "before" | "deferred"): { x: number; y: number } {
  let x = 0;
  let y = 0;
  if (side === "deferred") {
    const deferred = ctx.items.filter((item) => item.status === "deferred");
    if (deferred.length > 0) {
      x = Math.min(...deferred.map((item) => item.x));
      y = Math.max(...deferred.map((item) => item.y + item.h)) + GAP_Y;
    } else {
      const maxRight = ctx.items.reduce((max, item) => Math.max(max, item.x + item.w), -Infinity);
      x = Number.isFinite(maxRight) ? maxRight + 160 : 0;
      y = anchor ? anchor.y : ctx.items.reduce((min, item) => Math.min(min, item.y), 0);
    }
  } else if (anchor) {
    x = side === "after" ? anchor.x + anchor.w + GAP_X : anchor.x - w - GAP_X;
    y = anchor.y;
  }
  let guard = 0;
  while (ctx.items.some((item) => overlaps({ x, y, w, h }, item)) && guard++ < 500) y += h + GAP_Y;
  return { x, y };
}

function resolveRef(ctx: ApplyCtx, ref: string): string | undefined {
  const alias = ctx.aliases.get(ref);
  if (alias && ctx.items.some((item) => item.id === alias)) return alias;
  if (ctx.items.some((item) => item.id === ref)) return ref;
  return undefined;
}

function findItem(ctx: ApplyCtx, id: string): Item | undefined {
  return ctx.items.find((item) => item.id === id);
}

function findLiveByKey(ctx: ApplyCtx, key: string, exceptId?: string): Item | undefined {
  if (!key) return undefined;
  return ctx.items.find((item) => item.id !== exceptId && item.status !== "rejected" && normKey(item.text) === key);
}

function setAlias(ctx: ApplyCtx, ref: string | undefined, id: string): void {
  if (!ref || ctx.aliases.has(ref)) return;
  if (ctx.items.some((item) => item.id === ref)) return;
  ctx.aliases.set(ref, id);
}

function groupForAdd(ctx: ApplyCtx, requested: string | undefined): string | undefined {
  if (!requested) return undefined;
  if (ctx.items.some((item) => item.group === requested)) return requested;
  const mapped = ctx.groupAliases.get(requested);
  if (mapped) return mapped;
  const created = "g" + ctx.nextGroup++;
  ctx.groupAliases.set(requested, created);
  return created;
}

type AddOptions = {
  kind?: Kind;
  status?: Status;
  after?: string;
  group?: string;
  ref?: string;
  pos?: { x: number; y: number; w: number; h: number; group?: string };
};

function addItem(ctx: ApplyCtx, rawText: string, options: AddOptions = {}): Item | undefined {
  const text = cleanText(rawText);
  if (!text) return undefined;
  const duplicate = findLiveByKey(ctx, normKey(text));
  if (duplicate) {
    setAlias(ctx, options.ref, duplicate.id);
    return undefined;
  }
  const kind: Kind = options.kind ?? inferKind(text, false);
  const status: Status =
    options.status ?? (kind === "question" ? "open" : kind === "decision" ? "accepted" : statusFromText(text, false));
  const group = options.pos ? undefined : groupForAdd(ctx, options.group);
  let pos = options.pos;
  if (!pos) {
    let anchor: Item | null = null;
    if (options.after) {
      const id = resolveRef(ctx, options.after);
      anchor = id ? findItem(ctx, id) ?? null : null;
    }
    if (!anchor && group) {
      for (let index = ctx.items.length - 1; index >= 0; index--) {
        if (ctx.items[index].group === group) {
          anchor = ctx.items[index];
          break;
        }
      }
    }
    if (!anchor) {
      for (let index = ctx.items.length - 1; index >= 0; index--) {
        if (ctx.items[index].status !== "rejected") {
          anchor = ctx.items[index];
          break;
        }
      }
      if (!anchor && ctx.items.length > 0) anchor = ctx.items[ctx.items.length - 1];
    }
    const side = status === "deferred" ? "deferred" : "after";
    const point = place(ctx, W, H, anchor, side);
    pos = { x: point.x, y: point.y, w: W, h: H };
  }
  const item: Item = {
    id: "i" + ctx.nextItem++,
    text,
    x: pos.x,
    y: pos.y,
    w: pos.w,
    h: pos.h,
    color: colorFor(kind, status),
    kind,
    status,
  };
  const finalGroup = pos.group ?? group;
  if (finalGroup && status !== "rejected") item.group = finalGroup;
  ctx.items.push(item);
  ctx.changed = true;
  setAlias(ctx, options.ref, item.id);
  return item;
}

function dropEdgesOf(ctx: ApplyCtx, id: string): void {
  const next = ctx.edges.filter((edge) => edge.from !== id && edge.to !== id);
  if (next.length !== ctx.edges.length) {
    ctx.edges = next;
    ctx.changed = true;
  }
}

function setItemStatus(ctx: ApplyCtx, item: Item, status: Status): void {
  if (item.status === status) return;
  item.status = status;
  item.color = colorFor(item.kind, status);
  ctx.changed = true;
  if (status === "rejected") {
    delete item.group;
    dropEdgesOf(ctx, item.id);
  }
}

function retarget(ctx: ApplyCtx, oldId: string, newId: string): void {
  const seen = new Set<string>();
  const out: Edge[] = [];
  let altered = false;
  for (const edge of ctx.edges) {
    const from = edge.from === oldId ? newId : edge.from;
    const to = edge.to === oldId ? newId : edge.to;
    if (from === to) {
      altered = true;
      continue;
    }
    const key = from < to ? from + "|" + to : to + "|" + from;
    if (seen.has(key)) {
      altered = true;
      continue;
    }
    seen.add(key);
    if (from !== edge.from || to !== edge.to) {
      out.push({ ...edge, from, to });
      altered = true;
    } else {
      out.push(edge);
    }
  }
  if (altered) {
    ctx.edges = out;
    ctx.changed = true;
  }
}

function applyEdit(ctx: ApplyCtx, patch: Extract<Patch, { op: "edit" }>): void {
  const id = resolveRef(ctx, patch.id);
  if (!id) return;
  const item = findItem(ctx, id);
  if (!item) return;
  if (patch.text !== undefined) {
    const text = cleanText(patch.text);
    if (!text) return;
    if (findLiveByKey(ctx, normKey(text), item.id)) return;
    if (item.text !== text) {
      item.text = text;
      ctx.changed = true;
    }
  }
  const kindChanged = patch.kind !== undefined && patch.kind !== item.kind;
  const statusChanged = patch.status !== undefined && patch.status !== item.status;
  if (kindChanged) item.kind = patch.kind as Kind;
  if (statusChanged) item.status = patch.status as Status;
  if (kindChanged || statusChanged) {
    item.color = colorFor(item.kind, item.status);
    ctx.changed = true;
  }
  if (statusChanged && item.status === "rejected") {
    delete item.group;
    dropEdgesOf(ctx, item.id);
  }
}

function applySupersede(ctx: ApplyCtx, patch: Extract<Patch, { op: "supersede" }>): void {
  const oldId = resolveRef(ctx, patch.id);
  if (!oldId) return;
  const old = findItem(ctx, oldId);
  if (!old || old.status === "rejected") return;
  const text = cleanText(patch.text);
  if (!text) return;
  if (normKey(old.text) === normKey(text)) {
    const before = old.text;
    old.text = text;
    const nextKind = patch.kind ?? (isKind(old.kind) ? old.kind : inferKind(text, false));
    const nextStatus = patch.status ?? (isStatus(old.status) ? old.status : "accepted");
    const kindChanged = nextKind !== old.kind;
    old.kind = nextKind;
    if (nextStatus !== old.status) setItemStatus(ctx, old, nextStatus);
    else if (kindChanged) old.color = colorFor(nextKind, old.status);
    if (before !== text || kindChanged || nextStatus !== old.status) ctx.changed = true;
    return;
  }
  const duplicate = findLiveByKey(ctx, normKey(text), old.id);
  if (duplicate) {
    retarget(ctx, old.id, duplicate.id);
    old.status = "rejected";
    old.color = REJECTED_COLOR;
    delete old.group;
    const maxBottom = ctx.items.reduce((max, item) => Math.max(max, item.y + item.h), -Infinity);
    if (Number.isFinite(maxBottom)) old.y = maxBottom + GAP_Y;
    ctx.changed = true;
    return;
  }
  const kind = patch.kind ?? inferKind(text, false);
  const status =
    patch.status ??
    (kind === "question" ? "open" : kind === "decision" ? "accepted" : PROPOSED_RE.test(text) ? "proposed" : isStatus(old.status) ? old.status : "accepted");
  const created = addItem(ctx, text, {
    kind,
    status,
    pos: { x: old.x, y: old.y, w: old.w, h: old.h, ...(old.group ? { group: old.group } : {}) },
  });
  if (!created) return;
  retarget(ctx, old.id, created.id);
  old.status = "rejected";
  old.color = REJECTED_COLOR;
  delete old.group;
  const maxBottom = ctx.items.reduce((max, item) => Math.max(max, item.y + item.h), -Infinity);
  if (Number.isFinite(maxBottom)) old.y = maxBottom + GAP_Y;
  ctx.changed = true;
}

function applySpecial(ctx: ApplyCtx, patch: Extract<Patch, { op: "question" } | { op: "decision" }>): void {
  const kind: Kind = patch.op === "question" ? "question" : "decision";
  const status: Status = patch.op === "question" ? "open" : "accepted";
  if (patch.id !== undefined) {
    const id = resolveRef(ctx, patch.id);
    if (!id) return;
    const item = findItem(ctx, id);
    if (!item) return;
    if (patch.text) {
      const text = cleanText(patch.text);
      if (text && !findLiveByKey(ctx, normKey(text), item.id) && item.text !== text) {
        item.text = text;
        ctx.changed = true;
      }
    }
    let touched = false;
    if (item.kind !== kind) {
      item.kind = kind;
      touched = true;
    }
    if (item.status !== status) {
      item.status = status;
      touched = true;
    }
    if (touched) {
      item.color = colorFor(item.kind, item.status);
      ctx.changed = true;
    }
    setAlias(ctx, patch.ref, item.id);
    return;
  }
  if (patch.text) addItem(ctx, patch.text, { kind, status, after: patch.after, ref: patch.ref });
}

function applyGroup(ctx: ApplyCtx, patch: Extract<Patch, { op: "group" }>): void {
  const ids: string[] = [];
  for (const ref of patch.ids) {
    const id = resolveRef(ctx, ref);
    if (id && !ids.includes(id)) ids.push(id);
  }
  const members = ids
    .map((id) => findItem(ctx, id))
    .filter((item): item is Item => item !== undefined && item.status !== "rejected");
  if (patch.ungroup) {
    for (const member of members) {
      if (member.group !== undefined) {
        delete member.group;
        ctx.changed = true;
      }
    }
    return;
  }
  if (members.length < 2) return;
  const existing = members.find((member) => member.group)?.group;
  const slug = patch.name?.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 32);
  const taken = (id: string) => ctx.items.some((item) => item.group === id && !members.includes(item));
  const named = slug && !/^g\d+$/.test(slug) ? (taken(slug) ? `${slug}-${ctx.nextGroup++}` : slug) : undefined;
  const groupId =
    existing === undefined
      ? named ?? "g" + ctx.nextGroup++
      : named && slug !== existing
        ? named
        : existing;
  for (const member of members) {
    if (member.group !== groupId) {
      member.group = groupId;
      ctx.changed = true;
    }
  }
}

function applyConnect(ctx: ApplyCtx, patch: Extract<Patch, { op: "connect" }>): void {
  const fromId = resolveRef(ctx, patch.from);
  const toId = resolveRef(ctx, patch.to);
  if (!fromId || !toId || fromId === toId) return;
  const from = findItem(ctx, fromId);
  const to = findItem(ctx, toId);
  if (!from || !to || from.status === "rejected" || to.status === "rejected") return;
  const exists = ctx.edges.some(
    (edge) => (edge.from === fromId && edge.to === toId) || (edge.from === toId && edge.to === fromId),
  );
  if (exists) return;
  const edge: Edge = { id: "e" + ctx.nextEdge++, from: fromId, to: toId };
  if (patch.label) edge.label = patch.label;
  ctx.edges.push(edge);
  ctx.changed = true;
}

function applyDisconnect(ctx: ApplyCtx, patch: Extract<Patch, { op: "disconnect" }>): void {
  const fromId = resolveRef(ctx, patch.from);
  if (!fromId) return;
  let toId: string | undefined;
  if (patch.to !== undefined) {
    toId = resolveRef(ctx, patch.to);
    if (!toId) return;
  }
  const before = ctx.edges.length;
  if (toId) {
    ctx.edges = ctx.edges.filter(
      (edge) => !((edge.from === fromId && edge.to === toId) || (edge.from === toId && edge.to === fromId)),
    );
  } else {
    ctx.edges = ctx.edges.filter((edge) => edge.from !== fromId && edge.to !== fromId);
  }
  if (ctx.edges.length !== before) ctx.changed = true;
}

export function applyPatches(board: Board, patches: Patch[]): Board {
  return applyPatchesWithRefs(board, patches).board;
}

export function applyPatchesWithRefs(board: Board, patches: Patch[]) {
  const ctx: ApplyCtx = {
    items: board.items.map((item) => ({ ...item })),
    edges: board.edges.map((edge) => ({ ...edge })),
    aliases: new Map(),
    groupAliases: new Map(),
    nextItem: maxSuffix(board.items.map((item) => item.id), "i") + 1,
    nextEdge: maxSuffix(board.edges.map((edge) => edge.id), "e") + 1,
    nextGroup: maxSuffix(board.items.map((item) => item.group ?? ""), "g") + 1,
    changed: false,
  };
  for (const patch of patches) {
    switch (patch.op) {
      case "add":
        addItem(ctx, patch.text, {
          kind: patch.kind,
          status: patch.status,
          after: patch.after,
          group: patch.group,
          ref: patch.ref,
        });
        break;
      case "edit":
        applyEdit(ctx, patch);
        break;
      case "connect":
        applyConnect(ctx, patch);
        break;
      case "disconnect":
        applyDisconnect(ctx, patch);
        break;
      case "defer": {
        const id = resolveRef(ctx, patch.id);
        const item = id ? findItem(ctx, id) : undefined;
        if (item && item.status !== "rejected") setItemStatus(ctx, item, "deferred");
        break;
      }
      case "reject": {
        const id = resolveRef(ctx, patch.id);
        const item = id ? findItem(ctx, id) : undefined;
        if (item) setItemStatus(ctx, item, "rejected");
        break;
      }
      case "supersede":
        applySupersede(ctx, patch);
        break;
      case "group":
        applyGroup(ctx, patch);
        break;
      case "question":
      case "decision":
        applySpecial(ctx, patch);
        break;
    }
  }
  return { board: { items: ctx.items, edges: ctx.edges }, aliases: ctx.aliases };
}
