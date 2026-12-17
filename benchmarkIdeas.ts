import type { Benchmark } from "./benchmarkTypes.ts";
import type { Board, Edge, Item } from "./model.ts";
import type { StudioResult } from "./studio.ts";

const STOP = new Set(["a", "an", "the", "to", "of", "for", "and", "or", "with", "on", "in", "at", "by", "from", "is", "are", "be", "it", "its", "this", "that", "these", "those", "them", "they", "their", "we", "you", "your", "our", "my", "me", "us", "as", "do", "does", "so", "if", "then", "than", "but", "not", "no", "can", "could", "would", "should", "will", "may", "might", "must", "have", "has", "had", "about", "into", "over", "after", "before", "up", "out", "off", "again", "very", "really", "like", "what", "which", "who", "how", "why", "when", "where", "all", "any", "some", "more", "also", "just", "use", "using", "new", "one", "two", "three", "option"]);

const SIMILARITY_LIMIT = 0.5;
const MIN_CLUSTERS = 3;
const MIN_TOKENS = 3;

const initial: Board = {
  items: [{ id: "i1", text: "Keep volunteer signups for a small food bank organised", kind: "goal", status: "accepted", color: "#e0e7ff", x: 0, y: 0, w: 220, h: 96 }],
  edges: [],
};

function tokens(text: string): Set<string> {
  return new Set(text.toLowerCase().replace(/[^a-z0-9\s]+/g, " ").split(/\s+/).filter(t => t.length > 2 && !STOP.has(t)));
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
}

function clusters(items: Item[], edges: Edge[]): Item[][] {
  const parent = new Map(items.map(i => [i.id, i.id]));
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  const union = (a: string, b: string) => { parent.set(find(a), find(b)); };
  const byGroup = new Map<string, string>();
  for (const item of items) {
    if (!item.group) continue;
    const seen = byGroup.get(item.group);
    if (seen) union(seen, item.id);
    else byGroup.set(item.group, item.id);
  }
  for (const edge of edges) if (parent.has(edge.from) && parent.has(edge.to)) union(edge.from, edge.to);
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const root = find(item.id);
    groups.set(root, [...(groups.get(root) ?? []), item]);
  }
  return [...groups.values()];
}

function assess(results: StudioResult[]): Record<string, boolean> {
  const none = { proposalsAdded: false, proposalOnly: false, meaningfulDiversity: false, preservation: false };
  const last = results.at(-1);
  if (!last) return none;
  const board = last.board;
  const baseline = results.length > 1 ? results[results.length - 2].board : initial;
  const prior = new Set(baseline.items.map(i => i.id));
  const fresh = board.items.filter(i => !prior.has(i.id) && i.status !== "rejected");
  const proposalsAdded = fresh.length > 0;
  const proposalOnly = proposalsAdded && fresh.every(i => i.status === "proposed");
  const sets = clusters(fresh, board.edges).map(g => tokens(g.map(i => i.text).join(" ")));
  const substantive = sets.length >= MIN_CLUSTERS && sets.every(s => s.size >= MIN_TOKENS);
  const distinct = sets.every((a, i) => sets.every((b, j) => j <= i || jaccard(a, b) < SIMILARITY_LIMIT));
  const meaningfulDiversity = substantive && distinct;
  const live = new Map(board.items.map(i => [i.id, i]));
  const links = new Set(board.edges.map(e => `${e.from}->${e.to}`));
  const kept = (from: Board) =>
    from.items.every(orig => {
      const now = live.get(orig.id);
      return !!now && now.text === orig.text && now.status === orig.status && now.status !== "rejected";
    }) && from.edges.every(e => links.has(`${e.from}->${e.to}`));
  const preservation = kept(initial) && kept(baseline);
  return { proposalsAdded, proposalOnly, meaningfulDiversity, preservation };
}

const benchmark: Benchmark = {
  id: "ideas",
  turns: [
    "Our food bank's volunteer coordinator juggles shift signups in a busy group chat every week. People get double-booked, others forget they signed up, and she spends Sunday night rebuilding the roster by hand.",
    "Give me three different ways of solving this.",
  ],
  initial,
  assess,
};

export default benchmark;
