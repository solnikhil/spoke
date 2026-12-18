import type { Board, Edge, Item } from "./model.ts";

export type TopicLink = {
  edgeId: string;
  fromItemId: string;
  toItemId: string;
  fromText: string;
  toText: string;
  label?: string;
  otherTopicId: string;
  otherTitle: string;
  direction: "out" | "in";
};

export type Topic = {
  id: string;
  title: string;
  keywords: string[];
  itemIds: string[];
  acceptedIds: string[];
  openIds: string[];
  proposedIds: string[];
  deferredIds: string[];
  links: TopicLink[];
};

export type Decision = {
  id: string;
  text: string;
  source: "item" | "insight";
  itemId?: string;
  topicId?: string;
};

export type Question = {
  id: string;
  text: string;
  source: "item" | "insight";
  itemId?: string;
  topicId?: string;
  resolved: boolean;
  resolvedBy?: string;
  resolvedById?: string;
};

export type SummarySection = {
  heading: string;
  items: string[];
};

export type ProductSummary = {
  sections: SummarySection[];
  text: string;
  counts: {
    accepted: number;
    open: number;
    proposed: number;
    deferred: number;
    rejected: number;
    superseded: number;
    topics: number;
  };
};

export type HandoffSection = {
  topicId: string;
  title: string;
  items: { id: string; text: string }[];
};

export type HandoffConnection = {
  edgeId: string;
  from: string;
  to: string;
  label?: string;
};

export type HandoffPrep = {
  ready: boolean;
  accepted: { id: string; text: string }[];
  sections: HandoffSection[];
  connections: HandoffConnection[];
  decisions: { id: string; text: string }[];
  openQuestions: { id: string; text: string; itemId?: string }[];
  excluded: {
    open: number;
    proposed: number;
    deferred: number;
    rejected: number;
    superseded: number;
  };
  lines: string[];
  text: string;
};

export type BoardAnalysis = {
  topics: Topic[];
  decisions: Decision[];
  questions: Question[];
  summary: ProductSummary;
  handoff: HandoffPrep;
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
  "let", "lets", "want", "wants", "wanted", "need", "needs", "needed", "make", "makes",
  "made", "get", "gets", "got", "use", "uses", "using", "used", "via", "per", "each", "every",
  "one", "two", "three", "new", "well", "maybe", "perhaps", "thing", "things", "something",
  "anything", "everything", "stuff", "way", "ways", "support", "supports", "allow", "allows",
  "enable", "enables", "add", "adds", "feature", "features", "system", "systems", "there",
  "here", "still", "even", "much", "many", "most", "other", "another", "same", "such", "too",
]);

const RETIRED = new Set(["rejected", "superseded"]);

const DECISION_RE = /^(?:(?:ok(?:ay)?|so|and|then|well)[\s,]+)?(?:(?:we|i)(?:'ve|'d|'ll|\s+have|\s+had|\s+will|\s+would|\s+should|\s+can)?\s+(?:decided|decide|agreed|agree|chose|choose|chosen|picked|pick|settled\s+on|locked\s+in|lock\s+in|going\s+with|go\s+with|went\s+with|will\s+use|are\s+using|use)\b|(?:let'?s|let\s+us)\b|decided?\b|decision\b|go(?:ing)?\s+with\b|lock(?:ed|ing)?\s+in\b|final\s+(?:answer|decision)\b|approved\b)/i;

const DECISION_ANY_RE = /\b(?:we|i)\s+(?:decided|agreed|chose|picked|settled\s+on|locked\s+in|went\s+with|will\s+use|are\s+going\s+with)\b/i;

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function rawWords(text: string): string[] {
  return text.replace(/['\u2019]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function singular(word: string): string {
  if (word.length > 3 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 3 && word.endsWith("ses")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us") && !word.endsWith("is")) {
    return word.slice(0, -1);
  }
  return word;
}

function contentTokens(text: string): string[] {
  const out: string[] = [];
  for (const raw of rawWords(text)) {
    if (raw.length < 2 || /^\d+$/.test(raw) || STOP.has(raw)) continue;
    const token = singular(raw);
    if (STOP.has(token) || /^\d+$/.test(token)) continue;
    out.push(token);
  }
  return out;
}

function tokenSet(text: string): Set<string> {
  return new Set(contentTokens(text));
}

function surfaceMap(items: Item[]): Map<string, string> {
  const surfaces = new Map<string, string>();
  for (const item of items) {
    for (const raw of rawWords(item.text)) {
      if (raw.length < 2 || /^\d+$/.test(raw)) continue;
      const token = singular(raw);
      if (!surfaces.has(token)) surfaces.set(token, raw);
    }
  }
  return surfaces;
}

function titleCase(word: string): string {
  return word ? word[0].toUpperCase() + word.slice(1) : word;
}

function truncate(text: string, limit = 48): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return (space > limit * 0.55 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, "") + "\u2026";
}

function sentence(text: string): string {
  const clean = text.trim();
  if (!clean) return "";
  return /[.!?]$/.test(clean) ? clean : clean + ".";
}

function liveItems(board: Board): Item[] {
  return board.items.filter(item => !RETIRED.has(item.status));
}

function unionFind(ids: string[]) {
  const parent = new Map<string, string>();
  for (const id of ids) parent.set(id, id);
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let current = id;
    while (parent.get(current) !== root) {
      const next = parent.get(current)!;
      parent.set(current, root);
      current = next;
    }
    return root;
  };
  const union = (a: string, b: string) => {
    if (!parent.has(a) || !parent.has(b)) return;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };
  return { find, union };
}

function clusterItems(live: Item[]): { clusters: Item[][]; cutoff: number } {
  const { find, union } = unionFind(live.map(item => item.id));
  const tokensByItem = new Map<string, Set<string>>();
  const docFreq = new Map<string, number>();
  for (const item of live) {
    const tokens = tokenSet(item.text);
    tokensByItem.set(item.id, tokens);
    for (const token of tokens) docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
  }
  const cutoff = live.length >= 5 ? Math.ceil(live.length * 0.6) : Infinity;
  const shared = [...docFreq.values()].filter(count => count >= 2);
  const hasSpecific = shared.some(count => count <= cutoff);
  const effectiveCutoff = hasSpecific ? cutoff : Infinity;
  const byToken = new Map<string, string[]>();
  for (const item of live) {
    for (const token of tokensByItem.get(item.id)!) {
      if ((docFreq.get(token) ?? 0) > effectiveCutoff) continue;
      const list = byToken.get(token) ?? [];
      list.push(item.id);
      byToken.set(token, list);
    }
  }
  for (const ids of byToken.values()) {
    for (let i = 1; i < ids.length; i++) union(ids[0], ids[i]);
  }
  const byGroup = new Map<string, string[]>();
  for (const item of live) {
    if (!item.group) continue;
    const list = byGroup.get(item.group) ?? [];
    list.push(item.id);
    byGroup.set(item.group, list);
  }
  for (const ids of byGroup.values()) {
    for (let i = 1; i < ids.length; i++) union(ids[0], ids[i]);
  }
  const groups = new Map<string, Item[]>();
  for (const item of live) {
    const root = find(item.id);
    const list = groups.get(root) ?? [];
    list.push(item);
    groups.set(root, list);
  }
  return { clusters: [...groups.values()], cutoff: effectiveCutoff };
}

function rankKeywords(cluster: Item[], docFreq: Map<string, number>, surfaces: Map<string, string>, liveCount: number, cutoff: number): string[] {
  const within = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let order = 0;
  for (const item of cluster) {
    for (const token of tokenSet(item.text)) {
      within.set(token, (within.get(token) ?? 0) + 1);
      if (!firstSeen.has(token)) firstSeen.set(token, order++);
    }
  }
  const scored = [...within.entries()].map(([token, count]) => {
    const df = docFreq.get(token) ?? count;
    const base = count * (1 + Math.log((liveCount + 1) / (df + 0.5)));
    const score = df > cutoff ? base * 0.25 : base;
    return { token, count, df, score };
  });
  scored.sort((a, b) => b.score - a.score || b.count - a.count || a.df - b.df ||
    (firstSeen.get(a.token) ?? 0) - (firstSeen.get(b.token) ?? 0) || a.token.localeCompare(b.token));
  return scored.slice(0, 6).map(entry => surfaces.get(entry.token) ?? entry.token);
}

function buildTopics(board: Board): { topics: Topic[]; live: Item[] } {
  const live = liveItems(board);
  if (!live.length) return { topics: [], live };
  const docFreq = new Map<string, number>();
  for (const item of live) for (const token of tokenSet(item.text)) docFreq.set(token, (docFreq.get(token) ?? 0) + 1);
  const surfaces = surfaceMap(board.items);
  const { clusters, cutoff } = clusterItems(live);
  const indexOf = new Map(live.map((item, index) => [item.id, index]));
  const raw = clusters.map(cluster => {
    cluster.sort((a, b) => (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0));
    const accepted = cluster.filter(item => item.status === "accepted").length;
    const first = indexOf.get(cluster[0].id) ?? 0;
    const keywords = rankKeywords(cluster, docFreq, surfaces, live.length, cutoff);
    const title = keywords.length ? titleCase(keywords[0]) : truncate(cluster[0].text);
    return { cluster, accepted, first, keywords, title };
  });
  raw.sort((a, b) => b.accepted - a.accepted || b.cluster.length - a.cluster.length || a.first - b.first);
  const itemTopic = new Map<string, string>();
  const itemById = new Map(live.map(item => [item.id, item]));
  const draft = raw.map((entry, index) => {
    const id = `topic-${index + 1}`;
    for (const item of entry.cluster) itemTopic.set(item.id, id);
    return { ...entry, id };
  });
  const titleById = new Map(draft.map(entry => [entry.id, entry.title]));
  const topics: Topic[] = draft.map(entry => {
    const ids = entry.cluster.map(item => item.id);
    const own = new Set(ids);
    const links: TopicLink[] = [];
    for (const edge of board.edges) {
      const fromIn = own.has(edge.from);
      const toIn = own.has(edge.to);
      if (fromIn === toIn) continue;
      const fromItem = itemById.get(edge.from);
      const toItem = itemById.get(edge.to);
      if (!fromItem || !toItem) continue;
      const otherId = fromIn ? toItem.id : fromItem.id;
      const otherTopicId = itemTopic.get(otherId);
      if (!otherTopicId || otherTopicId === entry.id) continue;
      const link: TopicLink = {
        edgeId: edge.id,
        fromItemId: fromItem.id,
        toItemId: toItem.id,
        fromText: fromItem.text,
        toText: toItem.text,
        otherTopicId,
        otherTitle: titleById.get(otherTopicId) ?? otherTopicId,
        direction: fromIn ? "out" : "in",
      };
      if (edge.label) link.label = edge.label;
      links.push(link);
    }
    return {
      id: entry.id,
      title: entry.title,
      keywords: entry.keywords,
      itemIds: ids,
      acceptedIds: entry.cluster.filter(item => item.status === "accepted").map(item => item.id),
      openIds: entry.cluster.filter(item => item.status === "open").map(item => item.id),
      proposedIds: entry.cluster.filter(item => item.status === "proposed").map(item => item.id),
      deferredIds: entry.cluster.filter(item => item.status === "deferred").map(item => item.id),
      links,
    };
  });
  return { topics, live };
}

export function recognizeTopics(board: Board): Topic[] {
  return buildTopics(board).topics;
}

function isDecisionItem(item: Item): boolean {
  if (item.status !== "accepted") return false;
  if (item.kind === "decision") return true;
  const text = item.text.trim();
  return DECISION_RE.test(text) || DECISION_ANY_RE.test(text);
}

function trackDecisions(board: Board, topics: Topic[]): Decision[] {
  const topicOf = new Map<string, string>();
  for (const topic of topics) for (const id of topic.itemIds) topicOf.set(id, topic.id);
  const accepted = board.items.filter(item => item.status === "accepted");
  const seen = new Set<string>();
  const decisions: Decision[] = [];
  for (const item of accepted) {
    if (!isDecisionItem(item)) continue;
    const key = normalize(item.text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const decision: Decision = { id: `d-${item.id}`, text: item.text, source: "item", itemId: item.id };
    const topicId = topicOf.get(item.id);
    if (topicId) decision.topicId = topicId;
    decisions.push(decision);
  }
  const insightDecisions = Array.isArray(board.insight?.decisions) ? board.insight!.decisions : [];
  for (let index = 0; index < insightDecisions.length; index++) {
    const raw = insightDecisions[index];
    if (typeof raw !== "string") continue;
    const text = raw.trim();
    const key = normalize(text);
    if (!text || !key || seen.has(key)) continue;
    seen.add(key);
    const tokens = tokenSet(text);
    let bestTopic: string | undefined;
    let bestOverlap = 0;
    for (const topic of topics) {
      let overlap = 0;
      for (const id of topic.acceptedIds) {
        const item = accepted.find(entry => entry.id === id);
        if (!item) continue;
        for (const token of tokenSet(item.text)) if (tokens.has(token)) overlap++;
      }
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestTopic = topic.id;
      }
    }
    const decision: Decision = { id: `d-insight-${index}`, text, source: "insight" };
    if (bestTopic) decision.topicId = bestTopic;
    decisions.push(decision);
  }
  return decisions;
}

function bestAcceptedMatch(questionTokens: Set<string>, accepted: Item[], excludeId?: string): Item | undefined {
  if (!questionTokens.size) return undefined;
  let best: Item | undefined;
  let bestShared = 0;
  for (const item of accepted) {
    if (item.id === excludeId) continue;
    const tokens = tokenSet(item.text);
    let shared = 0;
    for (const token of questionTokens) if (tokens.has(token)) shared++;
    if (shared > bestShared) {
      bestShared = shared;
      best = item;
    }
  }
  if (!best) return undefined;
  const resolved = (bestShared >= 2 && bestShared / questionTokens.size >= 0.5) ||
    (questionTokens.size === 1 && bestShared === 1);
  return resolved ? best : undefined;
}

function trackQuestions(board: Board, topics: Topic[]): Question[] {
  const topicOf = new Map<string, string>();
  for (const topic of topics) for (const id of topic.itemIds) topicOf.set(id, topic.id);
  const accepted = board.items.filter(item => item.status === "accepted");
  const live = liveItems(board);
  const candidates = live.filter(item => item.status === "open" || item.kind === "question");
  const seen = new Set<string>();
  const questions: Question[] = [];
  for (const item of candidates) {
    const key = normalize(item.text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const resolvedItem = item.status === "accepted" ? item : bestAcceptedMatch(tokenSet(item.text), accepted, item.id);
    const question: Question = {
      id: `q-${item.id}`,
      text: item.text,
      source: "item",
      itemId: item.id,
      resolved: Boolean(resolvedItem),
    };
    const topicId = topicOf.get(item.id);
    if (topicId) question.topicId = topicId;
    if (resolvedItem) {
      question.resolvedBy = resolvedItem.text;
      question.resolvedById = resolvedItem.id;
    }
    questions.push(question);
  }
  const insightQuestions = Array.isArray(board.insight?.questions) ? board.insight!.questions : [];
  for (let index = 0; index < insightQuestions.length; index++) {
    const raw = insightQuestions[index];
    if (typeof raw !== "string") continue;
    const text = raw.trim();
    const key = normalize(text);
    if (!text || !key || seen.has(key)) continue;
    seen.add(key);
    const tokens = tokenSet(text);
    const resolvedItem = bestAcceptedMatch(tokens, accepted);
    const question: Question = {
      id: `q-insight-${index}`,
      text,
      source: "insight",
      resolved: Boolean(resolvedItem),
    };
    let bestTopic: string | undefined;
    let bestOverlap = 0;
    for (const topic of topics) {
      let overlap = 0;
      for (const id of topic.itemIds) {
        const item = live.find(entry => entry.id === id);
        if (!item) continue;
        for (const token of tokenSet(item.text)) if (tokens.has(token)) overlap++;
      }
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestTopic = topic.id;
      }
    }
    if (bestTopic) question.topicId = bestTopic;
    if (resolvedItem) {
      question.resolvedBy = resolvedItem.text;
      question.resolvedById = resolvedItem.id;
    }
    questions.push(question);
  }
  questions.sort((a, b) => Number(a.resolved) - Number(b.resolved));
  return questions;
}

const SUMMARY_ORDER: { heading: string; match: (item: Item, decision: boolean) => boolean }[] = [
  { heading: "Who it's for", match: (item, decision) => !decision && item.kind === "actor" },
  { heading: "What it does", match: (item, decision) => !decision && (item.kind === "action" || item.kind === "feature") },
  { heading: "Goals", match: (item, decision) => !decision && item.kind === "goal" },
  { heading: "Constraints", match: (item, decision) => !decision && item.kind === "constraint" },
  { heading: "Decisions", match: (_item, decision) => decision },
  { heading: "Notes", match: () => true },
];

export function summarize(board: Board, topics: Topic[] = recognizeTopics(board)): ProductSummary {
  const accepted = board.items.filter(item => item.status === "accepted");
  const buckets = new Map<string, string[]>();
  for (const item of accepted) {
    const decision = isDecisionItem(item);
    const group = SUMMARY_ORDER.find(entry => entry.match(item, decision))!;
    const list = buckets.get(group.heading) ?? [];
    list.push(item.text.trim());
    buckets.set(group.heading, list);
  }
  const sections: SummarySection[] = [];
  for (const { heading } of SUMMARY_ORDER) {
    const items = (buckets.get(heading) ?? []).filter(Boolean);
    if (items.length) sections.push({ heading, items });
  }
  const text = sections.flatMap(section => section.items).map(sentence).join(" ");
  const counts = {
    accepted: accepted.length,
    open: board.items.filter(item => item.status === "open").length,
    proposed: board.items.filter(item => item.status === "proposed").length,
    deferred: board.items.filter(item => item.status === "deferred").length,
    rejected: board.items.filter(item => item.status === "rejected").length,
    superseded: board.items.filter(item => item.status === "superseded").length,
    topics: topics.length,
  };
  return { sections, text, counts };
}

export function prepareHandoff(
  board: Board,
  topics: Topic[] = recognizeTopics(board),
  decisions: Decision[] = trackDecisions(board, topics),
  questions: Question[] = trackQuestions(board, topics),
): HandoffPrep {
  const acceptedItems = board.items.filter(item => item.status === "accepted");
  const accepted = acceptedItems.map(item => ({ id: item.id, text: item.text }));
  const acceptedIds = new Set(accepted.map(item => item.id));
  const sections: HandoffSection[] = [];
  for (const topic of topics) {
    const items = topic.itemIds
      .filter(id => acceptedIds.has(id))
      .map(id => accepted.find(entry => entry.id === id)!)
      .filter(Boolean);
    if (items.length) sections.push({ topicId: topic.id, title: topic.title, items });
  }
  const placed = new Set(sections.flatMap(section => section.items.map(item => item.id)));
  const leftovers = accepted.filter(item => !placed.has(item.id));
  if (leftovers.length) sections.push({ topicId: "other", title: "Other accepted items", items: leftovers });
  const byId = new Map(board.items.map(item => [item.id, item]));
  const connections: HandoffConnection[] = [];
  for (const edge of board.edges) {
    if (!acceptedIds.has(edge.from) || !acceptedIds.has(edge.to)) continue;
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;
    const connection: HandoffConnection = { edgeId: edge.id, from: from.text, to: to.text };
    if (edge.label) connection.label = edge.label;
    connections.push(connection);
  }
  const acceptedDecisions = decisions;
  const openQuestions = questions.filter(question => !question.resolved).map(question => {
    const entry: { id: string; text: string; itemId?: string } = { id: question.id, text: question.text };
    if (question.itemId) entry.itemId = question.itemId;
    return entry;
  });
  const lines: string[] = [];
  lines.push(`Accepted items: ${accepted.length}`);
  for (const section of sections) {
    lines.push("", `## ${section.title}`);
    for (const item of section.items) lines.push(`- ${item.text}`);
  }
  if (connections.length) {
    lines.push("", "## Connections");
    for (const connection of connections) {
      lines.push(`- ${connection.from} -> ${connection.to}${connection.label ? ` [${connection.label}]` : ""}`);
    }
  }
  if (!accepted.length) lines.push("", "No accepted items yet.");
  const excluded = {
    open: board.items.filter(item => item.status === "open").length,
    proposed: board.items.filter(item => item.status === "proposed").length,
    deferred: board.items.filter(item => item.status === "deferred").length,
    rejected: board.items.filter(item => item.status === "rejected").length,
    superseded: board.items.filter(item => item.status === "superseded").length,
  };
  return {
    ready: accepted.length > 0,
    accepted,
    sections,
    connections,
    decisions: acceptedDecisions.map(decision => ({ id: decision.id, text: decision.text })),
    openQuestions,
    excluded,
    lines,
    text: lines.join("\n"),
  };
}

export function analyzeBoard(board: Board): BoardAnalysis {
  const { topics } = buildTopics(board);
  const decisions = trackDecisions(board, topics);
  const questions = trackQuestions(board, topics);
  const summary = summarize(board, topics);
  const handoff = prepareHandoff(board, topics, decisions, questions);
  return { topics, decisions, questions, summary, handoff };
}

export function topicForItem(topics: Topic[], itemId: string): Topic | undefined {
  return topics.find(topic => topic.itemIds.includes(itemId));
}

export function edgesBetweenTopics(board: Board, topics: Topic[]): { from: string; to: string; edge: Edge }[] {
  const topicOf = new Map<string, string>();
  for (const topic of topics) for (const id of topic.itemIds) topicOf.set(id, topic.id);
  const out: { from: string; to: string; edge: Edge }[] = [];
  for (const edge of board.edges) {
    const from = topicOf.get(edge.from);
    const to = topicOf.get(edge.to);
    if (from && to && from !== to) out.push({ from, to, edge });
  }
  return out;
}
