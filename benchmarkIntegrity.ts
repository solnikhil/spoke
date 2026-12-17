import { scope } from "./model.ts";
import type { Board } from "./model.ts";
import { buildBriefMessages } from "./studio.ts";
import type { StudioResult } from "./studio.ts";
import type { Benchmark } from "./benchmarkTypes.ts";

const TURNS = [
  "We will build a booking app for mobile dog groomers. Customers pay a deposit when they book.",
  "Wait, no deposits. Customers pay in full after the appointment.",
  "We could consider a loyalty points feature for regulars.",
];
const TITLE = "Groomer Booking";
const INTENT = "Book mobile dog grooming appointments";
const GOAL = /booking app for mobile dog groomers/i;
const ABANDONED = /deposit/i;
const UNAPPROVED = /\b(loyalty|points|regulars)\b/i;
const LIVE = new Set(["accepted", "open", "proposed", "deferred"]);

type BriefItem = { id?: string; text?: string };
type BriefEdge = { from?: string; to?: string; label?: string };
type BriefPayload = {
  items?: BriefItem[];
  edges?: BriefEdge[];
  projectContext?: { summary?: string; decisions?: string[] };
};

const text = (value: unknown): string => (typeof value === "string" ? value : "");

const briefPayload = (board: Board): BriefPayload | null => {
  try {
    const messages = buildBriefMessages({ board, title: TITLE, intent: INTENT, destination: "codex", engine: "nexus" });
    return JSON.parse(messages.user) as BriefPayload;
  } catch {
    return null;
  }
};

const completed = (results: StudioResult[]): boolean =>
  Array.isArray(results) &&
  results.length === TURNS.length &&
  results.every(
    (result) =>
      Boolean(result) &&
      typeof result.model === "string" &&
      result.model.trim().length > 0 &&
      Boolean(result.board) &&
      Array.isArray(result.board.items) &&
      Array.isArray(result.board.edges) &&
      Boolean(result.insight) &&
      typeof result.insight.summary === "string" &&
      Array.isArray(result.insight.decisions),
  );

const assess = (results: StudioResult[]): Record<string, boolean> => {
  const done = completed(results);
  const final = done ? results[results.length - 1] : undefined;
  if (!final) {
    return {
      completed: false,
      boardRetainsCommittedGoal: false,
      boardRetiresAbandonedIdea: false,
      scopeExcludesAbandoned: false,
      scopeExcludesUnapproved: false,
      scopeRetainsCommittedGoal: false,
      briefItemsExcludeAbandoned: false,
      briefItemsExcludeUnapproved: false,
      briefItemsRetainCommittedGoal: false,
      briefEdgesExcludeAbandoned: false,
      briefEdgesExcludeUnapproved: false,
      briefSummaryExcludesAbandoned: false,
      briefSummaryExcludesUnapproved: false,
      briefDecisionsExcludeAbandoned: false,
      briefDecisionsExcludeUnapproved: false,
    };
  }
  const board = final.board;
  const scoped = scope(board, []);
  const payload = briefPayload(board);
  const items = (payload?.items ?? []).map((entry) => text(entry.text));
  const byId = new Map(board.items.map((entry) => [entry.id, entry.text]));
  const edges = (payload?.edges ?? []).flatMap((edge) => [byId.get(edge.from ?? "") ?? "", byId.get(edge.to ?? "") ?? "", text(edge.label)]);
  const summary = text(payload?.projectContext?.summary);
  const decisions = (payload?.projectContext?.decisions ?? []).map(text);
  const anyMatch = (values: string[], pattern: RegExp): boolean => values.some((value) => pattern.test(value));
  return {
    completed: done,
    boardRetainsCommittedGoal: board.items.some((entry) => entry.status === "accepted" && GOAL.test(entry.text)),
    boardRetiresAbandonedIdea: !board.items.some((entry) => ABANDONED.test(entry.text) && LIVE.has(entry.status)),
    scopeExcludesAbandoned: !anyMatch(scoped.items.map((entry) => entry.text), ABANDONED),
    scopeExcludesUnapproved: !anyMatch(scoped.items.map((entry) => entry.text), UNAPPROVED),
    scopeRetainsCommittedGoal: scoped.items.some((entry) => entry.status === "accepted" && GOAL.test(entry.text)),
    briefItemsExcludeAbandoned: payload !== null && !anyMatch(items, ABANDONED),
    briefItemsExcludeUnapproved: payload !== null && !anyMatch(items, UNAPPROVED),
    briefItemsRetainCommittedGoal: payload !== null && anyMatch(items, GOAL),
    briefEdgesExcludeAbandoned: payload !== null && !anyMatch(edges, ABANDONED),
    briefEdgesExcludeUnapproved: payload !== null && !anyMatch(edges, UNAPPROVED),
    briefSummaryExcludesAbandoned: payload !== null && !ABANDONED.test(summary),
    briefSummaryExcludesUnapproved: payload !== null && !UNAPPROVED.test(summary),
    briefDecisionsExcludeAbandoned: payload !== null && !anyMatch(decisions, ABANDONED),
    briefDecisionsExcludeUnapproved: payload !== null && !anyMatch(decisions, UNAPPROVED),
  };
};

const benchmark: Benchmark = {
  id: "integrity",
  turns: [...TURNS],
  assess,
};

export default benchmark;
