import { Buffer } from "node:buffer";
import { performance } from "node:perf_hooks";
import { restoreSnapshot, serializeWorkspace } from "./workspaceHistory.ts";
import { pathToFileURL } from "node:url";
import { KINDS, STATUSES } from "./inference.ts";
import { localDraft } from "./localDraft.ts";
import { reconcileCorrections } from "./corrections.ts";
import { brief, interpret, scope } from "./model.ts";
import type { Board, Item } from "./model.ts";
import { appendTurn, linkDecision, readMemory, recallContext } from "./projectMemory.ts";
import type { MemoryLink } from "./projectMemory.ts";
import {
  MAX_BRIEF_EDGES,
  MAX_BRIEF_ITEMS,
  MAX_CONTEXT_ENTRIES,
  MAX_PROMPT_EDGES,
  MAX_PROMPT_ITEMS,
  applyStudioPlan,
  buildBriefMessages,
  buildStudioMessages,
  hasInsight,
  parseStudioPlan,
} from "./studio.ts";
import type { StudioRequest } from "./studio.ts";

export const MAX_HISTORY = 50;
export const MAX_MEMORY = 64;
export const VAULT_LIMIT_BYTES = 8 * 1024 * 1024;

export type SoakOptions = {
  turns: number;
  cap: number;
  seed: number;
  briefEvery: number;
  historyEvery: number;
  maxWallMs: number;
};

export const DEFAULT_SOAK: SoakOptions = {
  turns: 640,
  cap: 48,
  seed: 20261217,
  briefEvery: 25,
  historyEvery: 50,
  maxWallMs: 60000,
};

export type LatencySummary = {
  count: number;
  totalMs: number;
  meanMs: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
};

export type SoakOps = {
  turns: number;
  adds: number;
  draftAdds: number;
  fallbackAdds: number;
  edits: number;
  corrections: number;
  links: number;
  linkUnchanged: number;
  rejects: number;
  defers: number;
  accepts: number;
  memoryAdds: number;
  memoryLinks: number;
  recallHits: number;
  undoRedos: number;
  pruned: number;
  prunedRetired: number;
  prunedLive: number;
  unchanged: number;
  briefs: number;
  promptChecks: number;
  maxItems: number;
  peakItemsBeforePrune: number;
  maxEdges: number;
  maxLiveItems: number;
  finalItems: number;
  finalEdges: number;
  finalLiveItems: number;
  finalPast: number;
  finalFuture: number;
  finalTranscript: number;
  finalMemoryLinks: number;
  invariantViolations: number;
  immutabilityViolations: number;
  expectationViolations: number;
  promptViolations: number;
  briefViolations: number;
  historyViolations: number;
};

export type SoakStorage = {
  peakSnapshotBytes: number;
  finalSnapshotBytes: number;
  finalSnapshotChars: number;
  boardBytes: number;
  pastBytes: number;
  futureBytes: number;
  historyBytes: number;
  transcriptBytes: number;
  memoryBytes: number;
  historyShare: number;
  amplification: number;
  transcriptBytesPerTurn: number;
  pastSnapshots: number;
  transcriptEntries: number;
  vaultLimitBytes: number;
  overVaultLimitTurns: number;
  exceedsVaultLimit: boolean;
};

export type SoakLatency = {
  turn: LatencySummary;
  prompt: LatencySummary;
  draft: LatencySummary;
  plan: LatencySummary;
  persist: LatencySummary;
  brief: LatencySummary;
  history: LatencySummary;
  check: LatencySummary;
  maintenance: LatencySummary;
};

export type SoakReport = {
  id: string;
  seed: number;
  turns: number;
  cap: number;
  wallMs: number;
  ops: SoakOps;
  checks: Record<string, boolean>;
  latency: SoakLatency;
  storage: SoakStorage;
  failures: string[];
};

type TranscriptEntry = { id: string; at: number; source: "typed"; text: string; changed: boolean; detail?: string };
type Snapshot = { label: string; at: number; board: Board };
type BoardDoc = {
  id: string;
  title: string;
  board: Board;
  transcript: TranscriptEntry[];
  memory: MemoryLink[];
  past: Snapshot[];
  future: Snapshot[];
  createdAt: number;
  updatedAt: number;
};

type Expectation =
  | { kind: "add"; phrase: string }
  | { kind: "edit"; targetId: string; before: string; expectedText: string; summary: string }
  | { kind: "correction"; targetId: string; expectedText: string }
  | { kind: "link"; from: string; to: string }
  | { kind: "defer"; targetId: string }
  | { kind: "accept"; targetId: string }
  | { kind: "reject"; targetId: string }
  | { kind: "memory"; expectedText: string; summary: string };

const CYCLE = [
  "add",
  "add",
  "edit",
  "add",
  "correction",
  "link",
  "add",
  "edit",
  "status",
  "add",
  "memory",
  "correction",
  "add",
  "reject",
  "link",
  "edit",
] as const;

const MODIFIERS = [
  "smart",
  "quick",
  "team",
  "shared",
  "weekly",
  "mobile",
  "offline",
  "bulk",
  "custom",
  "secure",
  "instant",
  "unified",
  "guided",
  "live",
  "deep",
  "auto",
  "calm",
  "bold",
  "bright",
  "quiet",
];

const TOPICS = [
  "signup form",
  "welcome email",
  "first login",
  "password reset",
  "billing dashboard",
  "offline sync",
  "team inbox",
  "search filter",
  "export report",
  "audit trail",
  "role permissions",
  "email digest",
  "slack alerts",
  "custom themes",
  "mobile upload",
  "voice notes",
  "smart reminders",
  "shared calendar",
  "quick capture",
  "bulk import",
  "tag manager",
  "usage limits",
  "backup restore",
  "sso login",
  "payment retry",
  "invoice history",
  "data export",
  "api tokens",
  "webhook logs",
  "onboarding checklist",
  "feedback widget",
  "crash reports",
  "release notes",
  "status page",
  "dark mode",
  "keyboard shortcuts",
  "command palette",
  "template gallery",
  "comment threads",
  "mention alerts",
  "pinned boards",
  "archive search",
  "draft autosave",
  "conflict merge",
  "smart folders",
  "weekly summary",
  "meeting notes",
  "task estimates",
  "sprint board",
  "time tracking",
  "expense claims",
  "travel booking",
  "vendor portal",
  "contract renewals",
  "seat invites",
  "guest access",
];

const EXTRAS = ["sso", "audit", "retries", "badges", "analytics", "templates", "webhooks", "shortcuts"];

const REASONS = [
  "it cuts onboarding friction",
  "it keeps the rollout reversible",
  "it shortens the weekly review",
  "it avoids a second vendor",
  "it protects customer data",
  "it fits the current team size",
];

const TITLE = "Session soak";
const INTENT = "Keep the board bounded and consistent over a long session";

const round = (value: number): number => Math.round(value * 1000) / 1000;

const cap = (text: string): string => (text ? text[0].toUpperCase() + text.slice(1) : text);

export function summarizeLatency(samples: number[]): LatencySummary {
  const count = samples.length;
  if (count === 0) return { count: 0, totalMs: 0, meanMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  const mid = Math.floor(count / 2);
  const median = count % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const p95 = sorted[Math.min(count - 1, Math.max(0, Math.ceil(0.95 * count) - 1))];
  return {
    count,
    totalMs: round(total),
    meanMs: round(total / count),
    medianMs: round(median),
    p95Ms: round(p95),
    maxMs: round(sorted[count - 1]),
  };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createAllocator(rand: () => number): () => string {
  const used = new Set<string>();
  return () => {
    for (let attempt = 0; attempt < 20000; attempt += 1) {
      const modifier = MODIFIERS[Math.floor(rand() * MODIFIERS.length) % MODIFIERS.length];
      const topic = TOPICS[Math.floor(rand() * TOPICS.length) % TOPICS.length];
      const phrase = modifier + " " + topic;
      if (!used.has(phrase)) {
        used.add(phrase);
        return phrase;
      }
    }
    throw new Error("session soak phrase pool exhausted");
  };
}

export function checkBoardInvariants(board: Board, itemCap: number): string[] {
  const problems: string[] = [];
  if (!board || !Array.isArray(board.items) || !Array.isArray(board.edges)) return ["board shape is invalid"];
  if (board.items.length > itemCap) problems.push("items " + board.items.length + " exceed cap " + itemCap);
  if (board.edges.length > itemCap * 3) problems.push("edges " + board.edges.length + " exceed bound " + itemCap * 3);
  const ids = new Set<string>();
  const live = new Set<string>();
  for (const item of board.items) {
    if (typeof item.id !== "string" || !item.id) problems.push("item id is missing");
    else if (ids.has(item.id)) problems.push("duplicate item id " + item.id);
    else ids.add(item.id);
    if (typeof item.text !== "string" || !item.text.trim()) problems.push("empty text on " + item.id);
    if (!(STATUSES as readonly string[]).includes(item.status)) problems.push("bad status on " + item.id + ": " + String(item.status));
    if (!(KINDS as readonly string[]).includes(item.kind)) problems.push("bad kind on " + item.id + ": " + String(item.kind));
    if (![item.x, item.y, item.w, item.h].every((value) => typeof value === "number" && Number.isFinite(value))) {
      problems.push("non-finite geometry on " + item.id);
    }
    if (!(item.w > 0) || !(item.h > 0)) problems.push("non-positive size on " + item.id);
    if (typeof item.color !== "string" || !item.color) problems.push("missing color on " + item.id);
    const retired = item.status === "rejected" || item.status === "superseded";
    if (retired && item.group) problems.push("retired item still grouped " + item.id);
    if (!retired) live.add(item.id);
  }
  const edgeIds = new Set<string>();
  const pairs = new Set<string>();
  for (const edge of board.edges) {
    if (typeof edge.id !== "string" || !edge.id) problems.push("edge id is missing");
    else if (edgeIds.has(edge.id)) problems.push("duplicate edge id " + edge.id);
    else edgeIds.add(edge.id);
    if (!ids.has(edge.from) || !ids.has(edge.to)) problems.push("dangling edge " + edge.id);
    if (edge.from === edge.to) problems.push("self loop on " + edge.id);
    if (!live.has(edge.from) || !live.has(edge.to)) problems.push("edge touches retired item " + edge.id);
    const key = edge.from < edge.to ? edge.from + "|" + edge.to : edge.to + "|" + edge.from;
    if (pairs.has(key)) problems.push("duplicate pair " + key);
    else pairs.add(key);
    if (edge.label !== undefined && (typeof edge.label !== "string" || !edge.label)) problems.push("bad label on " + edge.id);
  }
  return problems;
}

export function pruneBoard(board: Board, itemCap: number): { board: Board; removed: number; retired: number; live: number } {
  if (board.items.length <= itemCap) return { board, removed: 0, retired: 0, live: 0 };
  const excess = board.items.length - itemCap;
  const drop = new Set<string>();
  for (const item of board.items) {
    if (drop.size >= excess) break;
    if (item.status === "rejected" || item.status === "superseded") drop.add(item.id);
  }
  const retired = drop.size;
  for (const item of board.items) {
    if (drop.size >= excess) break;
    if (!drop.has(item.id)) drop.add(item.id);
  }
  const items = board.items.filter((item) => !drop.has(item.id));
  const kept = new Set(items.map((item) => item.id));
  const edges = board.edges.filter((edge) => kept.has(edge.from) && kept.has(edge.to));
  const next: Board = { items, edges };
  if (board.insight) next.insight = board.insight;
  return { board: next, removed: drop.size, retired, live: drop.size - retired };
}

const isLive = (item: Item): boolean => item.status === "accepted" || item.status === "open";
const isAccepted = (item: Item): boolean => item.status === "accepted";
const isPlain = (item: Item): boolean => !/\b(?:with|to|into|and)\b/i.test(item.text);
const hasEdgeBetween = (board: Board, from: string, to: string): boolean =>
  board.edges.some((edge) => (edge.from === from && edge.to === to) || (edge.from === to && edge.to === from));
const boardJson = (board: Board): string => JSON.stringify([board.items, board.edges, board.insight ?? null]);

export function runSessionSoak(options: Partial<SoakOptions> = {}): SoakReport {
  const turns = Math.max(1, Math.floor(options.turns ?? DEFAULT_SOAK.turns));
  const itemCap = Math.max(8, Math.floor(options.cap ?? DEFAULT_SOAK.cap));
  const seed = Math.floor(options.seed ?? DEFAULT_SOAK.seed);
  const briefEvery = Math.max(1, Math.floor(options.briefEvery ?? DEFAULT_SOAK.briefEvery));
  const historyEvery = Math.max(2, Math.floor(options.historyEvery ?? DEFAULT_SOAK.historyEvery));
  const maxWallMs = options.maxWallMs ?? DEFAULT_SOAK.maxWallMs;
  const rand = mulberry32(seed);
  const nextPhrase = createAllocator(rand);
  const pick = <T>(list: T[]): T | undefined => (list.length ? list[Math.floor(rand() * list.length) % list.length] : undefined);

  const createdAt = 1800000000000;
  let doc: BoardDoc = {
    id: "board-soak",
    title: TITLE,
    board: { items: [], edges: [] },
    transcript: [],
    memory: [],
    past: [],
    future: [],
    createdAt,
    updatedAt: createdAt,
  };
  let recent: string[] = [];
  let lastMemoryPhrase: string | null = null;
  let statusCount = 0;
  let completed = 0;

  const ops: SoakOps = {
    turns,
    adds: 0,
    draftAdds: 0,
    fallbackAdds: 0,
    edits: 0,
    corrections: 0,
    links: 0,
    linkUnchanged: 0,
    rejects: 0,
    defers: 0,
    accepts: 0,
    memoryAdds: 0,
    memoryLinks: 0,
    recallHits: 0,
    undoRedos: 0,
    pruned: 0,
    prunedRetired: 0,
    prunedLive: 0,
    unchanged: 0,
    briefs: 0,
    promptChecks: 0,
    maxItems: 0,
    peakItemsBeforePrune: 0,
    maxEdges: 0,
    maxLiveItems: 0,
    finalItems: 0,
    finalEdges: 0,
    finalLiveItems: 0,
    finalPast: 0,
    finalFuture: 0,
    finalTranscript: 0,
    finalMemoryLinks: 0,
    invariantViolations: 0,
    immutabilityViolations: 0,
    expectationViolations: 0,
    promptViolations: 0,
    briefViolations: 0,
    historyViolations: 0,
  };
  const failures: string[] = [];
  const fail = (message: string): void => {
    if (failures.length < 40) failures.push(message);
  };
  const expect = (condition: boolean, message: string): void => {
    if (condition) return;
    ops.expectationViolations += 1;
    fail(message);
  };

  const turnSamples: number[] = [];
  const promptSamples: number[] = [];
  const draftSamples: number[] = [];
  const planSamples: number[] = [];
  const persistSamples: number[] = [];
  const briefSamples: number[] = [];
  const historySamples: number[] = [];
  const checkSamples: number[] = [];
  const maintenanceSamples: number[] = [];

  let peakSnapshotBytes = 0;
  let overVaultLimitTurns = 0;
  const wallStart = performance.now();

  for (let t = 0; t < turns; t += 1) {
    const board = doc.board;
    const at = createdAt + t * 3500;
    const beforeJson = boardJson(board);
    let slot: string = CYCLE[t % CYCLE.length];
    let selected: string[] = [];
    let text = "";
    let expectation: Expectation | null = null;
    const fallbackAdd = (): Expectation => {
      const phrase = nextPhrase();
      selected = [];
      text = "Add a card for the " + phrase;
      return { kind: "add", phrase };
    };

    if (slot === "add") {
      expectation = fallbackAdd();
    } else if (slot === "edit") {
      const target = pick(board.items.filter(isAccepted));
      if (!target) {
        slot = "add";
        expectation = fallbackAdd();
      } else {
        const phrase = nextPhrase();
        const expectedText = cap(phrase);
        const summary = "Renamed " + target.text + " to " + expectedText;
        selected = [target.id];
        text = "change the " + target.text.toLowerCase() + " to the " + phrase;
        expectation = { kind: "edit", targetId: target.id, before: target.text, expectedText, summary };
      }
    } else if (slot === "correction") {
      const target = pick(board.items.filter((item) => isAccepted(item) && item.text.length <= 36));
      const extra = pick(EXTRAS);
      if (!target || !extra) {
        slot = "add";
        expectation = fallbackAdd();
      } else {
        const lower = target.text.toLowerCase();
        const expectedText = cap(lower + " with " + extra);
        selected = [target.id];
        text = "wait, actually " + lower + " with " + extra;
        expectation = { kind: "correction", targetId: target.id, expectedText };
      }
    } else if (slot === "link") {
      const candidates = board.items.filter((item) => isAccepted(item) && isPlain(item));
      let pair: [Item, Item] | null = null;
      for (let attempt = 0; attempt < 24 && candidates.length >= 2; attempt += 1) {
        const a = pick(candidates);
        const b = pick(candidates);
        if (a && b && a.id !== b.id && !hasEdgeBetween(board, a.id, b.id)) {
          pair = [a, b];
          break;
        }
      }
      if (!pair) {
        slot = "add";
        expectation = fallbackAdd();
      } else {
        text = "connect the " + pair[0].text.toLowerCase() + " to the " + pair[1].text.toLowerCase();
        expectation = { kind: "link", from: pair[0].id, to: pair[1].id };
      }
    } else if (slot === "status") {
      const deferred = board.items.filter((item) => item.status === "deferred");
      const wantAccept = statusCount % 2 === 1 && deferred.length > 0;
      statusCount += 1;
      if (wantAccept) {
        const target = pick(deferred);
        if (!target) {
          slot = "add";
          expectation = fallbackAdd();
        } else {
          text = "accept the " + target.text.toLowerCase();
          expectation = { kind: "accept", targetId: target.id };
        }
      } else {
        const target = pick(board.items.filter((item) => isAccepted(item) && isPlain(item)));
        if (!target) {
          slot = "add";
          expectation = fallbackAdd();
        } else {
          text = "defer the " + target.text.toLowerCase();
          expectation = { kind: "defer", targetId: target.id };
        }
      }
    } else if (slot === "reject") {
      const target = pick(board.items.filter((item) => isAccepted(item) && isPlain(item)));
      if (!target) {
        slot = "add";
        expectation = fallbackAdd();
      } else {
        text = "reject the " + target.text.toLowerCase();
        expectation = { kind: "reject", targetId: target.id };
      }
    } else if (slot === "memory") {
      const phrase = nextPhrase();
      const reason = pick(REASONS) ?? REASONS[0];
      const expectedText = cap(phrase);
      const summary = "We chose the " + phrase + " because " + reason + ".";
      text = lastMemoryPhrase
        ? "why did we choose the " + lastMemoryPhrase + " before the " + phrase + " because " + reason
        : "why did we choose the " + phrase + " because " + reason;
      lastMemoryPhrase = phrase;
      expectation = { kind: "memory", expectedText, summary };
    }

    const plan = expectation;
    const turnStart = performance.now();

    const promptStart = performance.now();
    const context = recallContext(doc, text, selected, recent);
    if (context.some((line) => line.startsWith("Historical user context"))) ops.recallHits += 1;
    const messages = buildStudioMessages({ engine: "nexus", text, board, context, selected, preview: false });
    const promptMs = performance.now() - promptStart;
    promptSamples.push(promptMs);

    const payload = JSON.parse(messages.user) as { items?: unknown[]; edges?: unknown[]; omittedItems?: number; omittedEdges?: number };
    ops.promptChecks += 1;
    const promptItems = payload.items?.length ?? 0;
    const promptEdges = payload.edges?.length ?? 0;
    if (promptItems > MAX_PROMPT_ITEMS || promptEdges > MAX_PROMPT_EDGES || promptItems + (payload.omittedItems ?? 0) !== board.items.length || promptEdges + (payload.omittedEdges ?? 0) !== board.edges.length || context.length > MAX_CONTEXT_ENTRIES) {
      ops.promptViolations += 1;
      fail("turn " + (t + 1) + ": prompt budget mismatch items=" + promptItems + " edges=" + promptEdges + " context=" + context.length);
    }

    const draftStart = performance.now();
    const draft = localDraft(board, text, selected);
    const draftMs = performance.now() - draftStart;
    draftSamples.push(draftMs);

    let candidate: Board = board;
    let changed = false;

    if (plan && plan.kind === "add") {
      expect(draft !== null, "turn " + (t + 1) + ": localDraft returned null for add '" + text + "'");
      if (draft !== null) {
        candidate = draft;
        ops.draftAdds += 1;
      } else {
        candidate = interpret(board, text, selected);
        ops.fallbackAdds += 1;
      }
      changed = candidate !== board;
      ops.adds += 1;
      expect(candidate.items.length === board.items.length + 1, "turn " + (t + 1) + ": add changed item count to " + candidate.items.length);
      const added = candidate.items[candidate.items.length - 1];
      if (added) {
        expect(added.status === "accepted", "turn " + (t + 1) + ": added item status " + added.status);
        if (draft !== null) expect(added.text === cap(plan.phrase), "turn " + (t + 1) + ": added text '" + added.text + "' expected '" + cap(plan.phrase) + "'");
      }
    } else if (plan && plan.kind === "edit") {
      expect(draft === null, "turn " + (t + 1) + ": localDraft unexpectedly drafted an edit");
      const planStart = performance.now();
      const raw = JSON.stringify({
        patches: [{ op: "add", text: plan.expectedText, kind: "feature", status: "accepted", ref: "n1" }],
        layout: [{ id: "n1", x: 400, y: 200 }],
        insight: { summary: plan.summary, decisions: ["Rename " + plan.before + " to " + plan.expectedText], questions: [], considerations: [] },
        confidence: 0.9,
      });
      const parsed = parseStudioPlan(raw);
      const request: StudioRequest = { engine: "nexus", text, board, context, selected, preview: false };
      const reconciled = reconcileCorrections(request, parsed);
      const applied = applyStudioPlan(board, reconciled);
      const planMs = performance.now() - planStart;
      planSamples.push(planMs);
      candidate = applied.board;
      changed = true;
      ops.edits += 1;
      const patch = reconciled.patches[0];
      expect(reconciled.patches.length === 1 && patch !== undefined && patch.op === "edit" && patch.id === plan.targetId, "turn " + (t + 1) + ": correction was not rewritten into an edit for " + plan.targetId);
      expect(candidate.items.length === board.items.length, "turn " + (t + 1) + ": edit changed item count");
      const edited = candidate.items.find((item) => item.id === plan.targetId);
      expect(!!edited && edited.text === plan.expectedText, "turn " + (t + 1) + ": edited text '" + (edited?.text ?? "missing") + "' expected '" + plan.expectedText + "'");
      expect(!!edited && edited.kind === "feature" && edited.status === "accepted", "turn " + (t + 1) + ": edit did not apply plan kind/status");
      expect(JSON.stringify(candidate.edges) === JSON.stringify(board.edges), "turn " + (t + 1) + ": edit changed edges");
      expect(!candidate.items.some((item) => item.text === plan.before), "turn " + (t + 1) + ": stale text survived edit");
      expect(applied.insight.summary === plan.summary, "turn " + (t + 1) + ": edit insight summary mismatch");
    } else if (plan && plan.kind === "correction") {
      expect(draft === null, "turn " + (t + 1) + ": localDraft unexpectedly drafted a correction");
      candidate = interpret(board, text, selected);
      changed = candidate !== board;
      ops.corrections += 1;
      expect(candidate.items.length === board.items.length, "turn " + (t + 1) + ": correction changed item count to " + candidate.items.length);
      const edited = candidate.items.find((item) => item.id === plan.targetId);
      expect(!!edited && edited.text === plan.expectedText, "turn " + (t + 1) + ": corrected text '" + (edited?.text ?? "missing") + "' expected '" + plan.expectedText + "'");
      expect(!!edited && edited.status === "accepted", "turn " + (t + 1) + ": corrected item status " + (edited?.status ?? "missing"));
      expect(JSON.stringify(candidate.edges) === JSON.stringify(board.edges), "turn " + (t + 1) + ": correction changed edges");
    } else if (plan && plan.kind === "link") {
      expect(draft === null, "turn " + (t + 1) + ": localDraft unexpectedly drafted a link");
      candidate = interpret(board, text, selected);
      changed = candidate !== board;
      expect(hasEdgeBetween(candidate, plan.from, plan.to), "turn " + (t + 1) + ": link missing between " + plan.from + " and " + plan.to);
      if (changed) {
        ops.links += 1;
      } else {
        ops.linkUnchanged += 1;
      }
    } else if (plan && (plan.kind === "defer" || plan.kind === "accept" || plan.kind === "reject")) {
      expect(draft === null, "turn " + (t + 1) + ": localDraft unexpectedly drafted a " + plan.kind);
      candidate = interpret(board, text, selected);
      changed = candidate !== board;
      const target = candidate.items.find((item) => item.id === plan.targetId);
      const wanted = plan.kind === "defer" ? "deferred" : plan.kind === "accept" ? "accepted" : "rejected";
      expect(!!target && target.status === wanted, "turn " + (t + 1) + ": " + plan.kind + " left status " + (target?.status ?? "missing"));
      expect(candidate.items.length === board.items.length, "turn " + (t + 1) + ": " + plan.kind + " changed item count");
      if (plan.kind === "defer") ops.defers += 1;
      else if (plan.kind === "accept") ops.accepts += 1;
      else {
        ops.rejects += 1;
        expect(!candidate.edges.some((edge) => edge.from === plan.targetId || edge.to === plan.targetId), "turn " + (t + 1) + ": rejected item kept edges");
      }
      if (!changed) ops.unchanged += 1;
    } else if (plan && plan.kind === "memory") {
      expect(draft === null, "turn " + (t + 1) + ": localDraft unexpectedly drafted a memory question");
      const planStart = performance.now();
      let nextX = 0;
      let nextY = 0;
      if (board.items.length) {
        nextX = board.items.reduce((max, item) => Math.max(max, item.x + item.w), -Infinity) + 160;
        nextY = board.items.reduce((min, item) => Math.min(min, item.y), Infinity);
      }
      const raw = JSON.stringify({
        patches: [{ op: "add", text: plan.expectedText, kind: "decision", status: "accepted", ref: "d1" }],
        layout: [{ id: "d1", x: nextX, y: nextY }],
        insight: { summary: plan.summary, decisions: ["Choose the " + plan.expectedText], questions: [], considerations: ["Recalled earlier rationale from project memory"] },
        confidence: 0.92,
      });
      const parsed = parseStudioPlan(raw);
      const request: StudioRequest = { engine: "nexus", text, board, context, selected: [], preview: false };
      const reconciled = reconcileCorrections(request, parsed);
      const applied = applyStudioPlan(board, reconciled);
      const planMs = performance.now() - planStart;
      planSamples.push(planMs);
      candidate = applied.board;
      changed = true;
      ops.memoryAdds += 1;
      ops.adds += 1;
      expect(candidate.items.length === board.items.length + 1, "turn " + (t + 1) + ": memory add changed item count to " + candidate.items.length);
      const added = candidate.items[candidate.items.length - 1];
      expect(!!added && added.kind === "decision" && added.status === "accepted", "turn " + (t + 1) + ": memory item kind/status " + (added?.kind ?? "missing") + "/" + (added?.status ?? "missing"));
      expect(!!added && added.text === plan.expectedText, "turn " + (t + 1) + ": memory text '" + (added?.text ?? "missing") + "' expected '" + plan.expectedText + "'");
      expect(applied.insight.summary === plan.summary, "turn " + (t + 1) + ": memory insight summary mismatch");
      expect(hasInsight(candidate.insight), "turn " + (t + 1) + ": memory board has no insight");
    } else {
      throw new Error("unhandled soak turn");
    }

    const entry: TranscriptEntry = { id: "t" + (t + 1), at, source: "typed", text, changed };
    let nextDoc: BoardDoc;
    if (changed) {
      const label = "Typed “" + text.slice(0, 48) + "”";
      const past = [...doc.past, { label, at, board: doc.board }].slice(-MAX_HISTORY);
      let memory = doc.memory;
      if (plan && plan.kind === "memory") {
        memory = linkDecision(doc, candidate, entry).slice(-MAX_MEMORY);
        expect(memory.length === doc.memory.length + 1, "turn " + (t + 1) + ": memory link was not recorded");
      }
      nextDoc = { ...doc, board: candidate, past, future: [], transcript: [...doc.transcript, entry], memory, updatedAt: at };
    } else {
      nextDoc = { ...doc, transcript: [...doc.transcript, entry], updatedAt: at };
    }
    const summary = typeof candidate.insight?.summary === "string" ? candidate.insight.summary.trim() : "";
    recent = appendTurn(hasInsight(candidate.insight) ? recent : [], text, summary);
    const turnMs = performance.now() - turnStart;
    turnSamples.push(turnMs);

    const maintenanceStart = performance.now();
    ops.peakItemsBeforePrune = Math.max(ops.peakItemsBeforePrune, nextDoc.board.items.length);
    const pruned = pruneBoard(nextDoc.board, itemCap);
    if (pruned.removed > 0) {
      nextDoc = { ...nextDoc, board: pruned.board };
      ops.pruned += pruned.removed;
      ops.prunedRetired += pruned.retired;
      ops.prunedLive += pruned.live;
    }
    maintenanceSamples.push(performance.now() - maintenanceStart);
    doc = nextDoc;

    const checkStart = performance.now();
    if (boardJson(board) !== beforeJson) {
      ops.immutabilityViolations += 1;
      fail("turn " + (t + 1) + ": previous board was mutated by " + slot);
    }
    const problems = checkBoardInvariants(doc.board, itemCap);
    if (problems.length) {
      ops.invariantViolations += problems.length;
      fail("turn " + (t + 1) + ": " + problems.slice(0, 3).join("; "));
    }
    ops.maxItems = Math.max(ops.maxItems, doc.board.items.length);
    ops.maxEdges = Math.max(ops.maxEdges, doc.board.edges.length);
    ops.maxLiveItems = Math.max(ops.maxLiveItems, doc.board.items.filter(isLive).length);
    checkSamples.push(performance.now() - checkStart);

    if (t % briefEvery === briefEvery - 1) {
      const briefStart = performance.now();
      try {
        const built = JSON.parse(buildBriefMessages({ board: doc.board, title: TITLE, intent: INTENT, destination: "codex", engine: "nexus" }).user) as { items?: unknown[]; edges?: unknown[] };
        const scoped = scope(doc.board, []);
        const markdown = brief(doc.board, TITLE, INTENT, []);
        const briefItems = built.items?.length ?? 0;
        const briefEdges = built.edges?.length ?? 0;
        if (briefItems > MAX_BRIEF_ITEMS || briefEdges > MAX_BRIEF_EDGES || briefItems !== scoped.items.length || briefEdges !== scoped.edges.length || !markdown.startsWith("# " + TITLE)) {
          ops.briefViolations += 1;
          fail("turn " + (t + 1) + ": brief mismatch items=" + briefItems + " scoped=" + scoped.items.length);
        }
      } catch (error) {
        ops.briefViolations += 1;
        fail("turn " + (t + 1) + ": brief failed " + (error instanceof Error ? error.message : "unknown"));
      }
      ops.briefs += 1;
      briefSamples.push(performance.now() - briefStart);
    }

    if (t % historyEvery === historyEvery - 1 && doc.past.length > 0) {
      const historyStart = performance.now();
      const restoredJson = boardJson(doc.board);
      const last = doc.past[doc.past.length - 1];
      const undoneJson = boardJson(last.board);
      const future = [{ label: last.label, at, board: doc.board }, ...doc.future].slice(0, MAX_HISTORY);
      const undone: BoardDoc = {
        ...doc,
        board: last.board,
        past: doc.past.slice(0, -1),
        future,
        transcript: [...doc.transcript, { id: "u" + (t + 1) + "a", at, source: "typed", text: "undo", changed: false }],
        updatedAt: at,
      };
      if (boardJson(undone.board) !== undoneJson) {
        ops.historyViolations += 1;
        fail("turn " + (t + 1) + ": undo did not restore previous board");
      }
      const first = undone.future[0];
      const past = [...undone.past, { label: first.label, at, board: undone.board }].slice(-MAX_HISTORY);
      const redone: BoardDoc = {
        ...undone,
        board: first.board,
        past,
        future: undone.future.slice(1),
        transcript: [...undone.transcript, { id: "u" + (t + 1) + "b", at, source: "typed", text: "redo", changed: false }],
        updatedAt: at,
      };
      if (boardJson(redone.board) !== restoredJson) {
        ops.historyViolations += 1;
        fail("turn " + (t + 1) + ": redo did not restore current board");
      }
      doc = redone;
      ops.undoRedos += 1;
      historySamples.push(performance.now() - historyStart);
    }

    const persistStart = performance.now();
    const serialized = serializeWorkspace({ boards: [doc], activeId: doc.id });
    const persistMs = performance.now() - persistStart;
    persistSamples.push(persistMs);
    const bytes = Buffer.byteLength(serialized, "utf8");
    peakSnapshotBytes = Math.max(peakSnapshotBytes, bytes);
    if (bytes > VAULT_LIMIT_BYTES) overVaultLimitTurns += 1;

    completed += 1;
  }

  const wallMs = round(performance.now() - wallStart);
  const finalSnapshot = serializeWorkspace({ boards: [doc], activeId: doc.id });
  const finalSnapshotBytes = Buffer.byteLength(finalSnapshot, "utf8");
  const boardBytes = Buffer.byteLength(JSON.stringify(doc.board), "utf8");
  const stored = JSON.parse(finalSnapshot).boards[0];
  const pastBytes = Buffer.byteLength(JSON.stringify(stored.past), "utf8");
  const futureBytes = Buffer.byteLength(JSON.stringify(stored.future), "utf8");
  const transcriptBytes = Buffer.byteLength(JSON.stringify(doc.transcript), "utf8");
  const memoryBytes = Buffer.byteLength(JSON.stringify(doc.memory), "utf8");
  const historyBytes = pastBytes + futureBytes + (stored.historyObjects ? Buffer.byteLength(JSON.stringify(stored.historyObjects)) : 0);

  let persistedValid = false;
  try {
    const saved = stored;
    persistedValid =
      !!saved &&
      Array.isArray(saved.past) &&
      doc.past.every((step, i) => JSON.stringify(restoreSnapshot(saved.past[i]?.board, saved.historyObjects)) === JSON.stringify(step.board)) &&
      saved.past.length <= MAX_HISTORY &&
      Array.isArray(saved.future) &&
      saved.future.length <= MAX_HISTORY &&
      Array.isArray(saved.transcript) &&
      saved.transcript.length === doc.transcript.length &&
      Array.isArray(saved.board?.items) &&
      saved.board.items.length === doc.board.items.length &&
      readMemory(saved.memory).length === doc.memory.length;
  } catch {
    persistedValid = false;
  }

  ops.finalItems = doc.board.items.length;
  ops.finalEdges = doc.board.edges.length;
  ops.finalLiveItems = doc.board.items.filter(isLive).length;
  ops.finalPast = doc.past.length;
  ops.finalFuture = doc.future.length;
  ops.finalTranscript = doc.transcript.length;
  ops.finalMemoryLinks = doc.memory.length;
  ops.memoryLinks = doc.memory.length;

  const checks: Record<string, boolean> = {
    allTurnsCompleted: completed === turns,
    noInvariantViolations: ops.invariantViolations === 0,
    inputsNotMutated: ops.immutabilityViolations === 0,
    operationsMatchedExpectations: ops.expectationViolations === 0,
    promptWithinBudget: ops.promptViolations === 0 && ops.promptChecks === turns,
    briefWithinBudget: ops.briefViolations === 0 && ops.briefs >= Math.floor(turns / briefEvery),
    historyUndoRedoRoundTrips: ops.historyViolations === 0 && (turns < historyEvery || ops.undoRedos > 0),
    persistedSnapshotValid: persistedValid,
    boundedBoard: ops.maxItems <= itemCap && ops.maxEdges <= itemCap * 3,
    addsExercised: ops.adds >= Math.floor(turns * 0.25),
    draftPathExercised: ops.draftAdds === ops.adds - ops.memoryAdds && ops.fallbackAdds === 0 && ops.draftAdds > 0,
    editsExercised: ops.edits >= Math.floor(turns * 0.1),
    correctionsExercised: ops.corrections >= Math.floor(turns * 0.1),
    linksExercised: ops.links >= Math.floor(turns * 0.05),
    rejectsExercised: ops.rejects >= Math.floor(turns * 0.04),
    statusExercised: ops.defers + ops.accepts >= Math.floor(turns * 0.04),
    memoryExercised: ops.memoryLinks >= Math.floor(turns / 32) && (turns < 64 || ops.recallHits > 0),
    withinTimeBudget: wallMs <= maxWallMs,
  };

  return {
    id: "session-soak",
    seed,
    turns,
    cap: itemCap,
    wallMs,
    ops,
    checks,
    latency: {
      turn: summarizeLatency(turnSamples),
      prompt: summarizeLatency(promptSamples),
      draft: summarizeLatency(draftSamples),
      plan: summarizeLatency(planSamples),
      persist: summarizeLatency(persistSamples),
      brief: summarizeLatency(briefSamples),
      history: summarizeLatency(historySamples),
      check: summarizeLatency(checkSamples),
      maintenance: summarizeLatency(maintenanceSamples),
    },
    storage: {
      peakSnapshotBytes,
      finalSnapshotBytes,
      finalSnapshotChars: finalSnapshot.length,
      boardBytes,
      pastBytes,
      futureBytes,
      historyBytes,
      transcriptBytes,
      memoryBytes,
      historyShare: round(historyBytes / Math.max(1, finalSnapshotBytes)),
      amplification: round(finalSnapshotBytes / Math.max(1, boardBytes)),
      transcriptBytesPerTurn: round(transcriptBytes / Math.max(1, turns)),
      pastSnapshots: doc.past.length,
      transcriptEntries: doc.transcript.length,
      vaultLimitBytes: VAULT_LIMIT_BYTES,
      overVaultLimitTurns,
      exceedsVaultLimit: peakSnapshotBytes > VAULT_LIMIT_BYTES,
    },
    failures,
  };
}

export function parseSoakArgs(args: string[]): Partial<SoakOptions> {
  const options: Partial<SoakOptions> = {};
  for (const arg of args) {
    if (!arg.startsWith("--")) throw new Error("Unknown soak argument: " + arg);
    const [key, raw] = arg.slice(2).split("=");
    if (raw === undefined) throw new Error("Missing value for --" + key);
    const value = Number(raw);
    if (!Number.isFinite(value)) throw new Error("Non-numeric value for --" + key);
    if (key === "turns") options.turns = value;
    else if (key === "cap") options.cap = value;
    else if (key === "seed") options.seed = value;
    else if (key === "brief-every") options.briefEvery = value;
    else if (key === "history-every") options.historyEvery = value;
    else if (key === "budget") options.maxWallMs = value;
    else throw new Error("Unknown soak flag: --" + key);
  }
  return options;
}

const invokedDirectly = typeof process !== "undefined" && !!process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const report = runSessionSoak(parseSoakArgs(process.argv.slice(2)));
  console.log(JSON.stringify(report, null, 2));
  if (!Object.values(report.checks).every(Boolean)) process.exitCode = 1;
}
