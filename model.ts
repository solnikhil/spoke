import { conceptText, fieldList, pastExperience, spokenFields, unresolvedChoice } from "./concepts.ts";

export type Item = {
  presentation?: "loose" | "outline" | "diagram";
  emphasis?: "circle" | "underline";
  enclosure?: string;
  binding?: { id: string; port: Port; end: 'start' | 'end' };
  labelPosition?: { x: number; y: number };
  imageId?: string;
  id: string;
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  kind: string;
  status: string;
  group?: string;
  frames?: { id: string; name: string }[];
  visual?: {
    shape: "card" | "screen" | "database" | "person" | "decision" | "note" | "terminal" | "table" | "sketch";
    icon?: string;
    lines?: string[];
    paths?: number[][];
  };
};

export type Port = 'top' | 'bottom' | 'left' | 'right';
export function expandSelection(items: Item[], ids: string[]) {
  const result = new Set(ids);
  const groups = new Set(items.filter(item => result.has(item.id) && item.group).map(item => item.group));
  for (const item of items) if (item.group && groups.has(item.group)) result.add(item.id);
  return [...result];
}

export function toggleSelection(items: Item[], ids: string[], id: string) {
  const remove = new Set(expandSelection(items, [id]));
  return ids.includes(id) ? ids.filter(key => !remove.has(key)) : expandSelection(items, [...ids, id]);
}
export type Edge = {
  startPort?: Port;
  endPort?: Port;
  id: string;
  from: string;
  to: string;
  label?: string;
};

export type Board = {
  items: Item[];
  edges: Edge[];
  insight?: {
    summary: string;
    decisions: string[];
    questions: string[];
    considerations: string[];
    evidence?: string[];
    answer?: string;
  };
};

const W = 220;
const H = 96;
const GAP_X = 80;
const GAP_Y = 32;
const REJECTED_COLOR = "#e5e7eb";

const COLORS: Record<string, string> = {
  actor: "#dcfce7",
  action: "#dbeafe",
  feature: "#ffedd5",
  constraint: "#fee2e2",
  question: "#fef9c3",
  goal: "#e0e7ff",
  note: "#f3e8ff",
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

const DEMON = /^(it|this|that|these|those|them|they|selection|selected|the selection|the selected|selected items|the selected items|that one|this one|the one|the card|the cards|those cards|these cards|everything|all of them|all of these)$/i;

const CUE_WORD = /^(wait|actually|sorry|no|instead|rather|hold on|scratch that|i mean|correction)$/;
const ATTACH = /^(and|or|but|then|so|which|that|who|with|without|to|of|for|in|on|at|by|from|as|than|mostly|especially|not like)\b/i;

const HANDOFF_RE = /^(please\s+)?(ask|request|send|give me|tell)\b.*\b(plan|research|critique|review|proposal|implementation|implement|build)\b/i;
const NOOP_RE = /^(undo|redo|stop|pause|focus on|focus|zoom|fit board|fit|pan|select all|deselect|select|highlight|cancel|never ?mind|clear selection|delete)\b/i;

const QUESTION_START = /^(what|how|why|who|whom|whose|when|where|which|do|does|did|should|can|is|are|will|would|have|has)\b/i;
const PROPOSED_RE = /\b(could|might|consider|considering|suggest|suggestion|proposal|propose|option|alternative|alternatively|perhaps|possibly|probably|maybe|may be|idea|i['’]m thinking|i am thinking)\b/i;
const HESITATION = /^(?:um+|uh+|hmm+|okay|ok|well|so|basically|anyways?|you know|let me think|thinking out loud|i['’]m just thinking|i['’]ve been thinking about (?:this|that|it)(?: for a while)?(?: now)?|(?:maybe )?(?:we|i|you) (?:can|could|should|might|need to|want to)(?: also| just)?)$/i;

const CONSTRAINT_RE = /\b(must|must not|should not|shouldn't|mustn't|never|cannot|can't|only|at most|at least|no more than|no less than|required|has to|have to|need to be|needs to be|limited to|maximum|minimum)\b/i;
const FEATURE_RE = /\b(feature|support|supports|allow|allows|enable|enables|let|lets|add|adds)\b/i;
const ACTOR_RE = /\b(teachers?|students?|admins?|administrators?|users?|builders?|managers?|mentors?|coaches?|team|teams|customers?|clients?|sellers?|buyers?|doctors?|patients?|parents?|agents?|system|systems|ai|assistant|bots?|guests?|members?|owners?|operators?|moderators?|reviewers?|authors?|editors?|developers?|designers?|researchers?|analysts?|staff|employees?|employers?|vendors?|suppliers?|partners?)\b/i;
const ACTION_RE = /\b(assign|assigns|upload|uploads|create|creates|share|shares|send|sends|review|reviews|approve|approves|plan|plans|build|builds|edit|edits|connect|connects|notify|notifies|track|tracks|export|exports|import|imports|pay|pays|login|log in|sign up|sign in|search|searches|filter|filters|comment|comments|invite|invites|delete|deletes|view|views|manage|manages|join|joins|post|posts|schedule|schedules|submit|submits|grade|grades|download|downloads|retrieve|retrieves|generate|generates|summari[sz]e|summari[sz]es|publish|publishes|book|books|buy|buys|sell|sells|order|orders|message|messages|chat|chats|call|calls|email|emails|record|records|store|stores|save|saves|sync|syncs|update|updates|verify|verifies|register|registers|enroll|enrolls|teach|teaches|learn|learns|study|studies|take|takes|complete|completes|answer|answers|ask|asks|browse|browses|select|selects|choose|chooses|compare|compares|rate|rates|report|reports|flag|flags|archive|archives|attach|attaches|merge|merges|move|moves|render|renders|draw|draws|annotate|annotates|remind|reminds|collect|collects|gather|gathers|organi[sz]e|organi[sz]es|sort|sorts|prioriti[sz]e|prioriti[sz]es|calculate|calculates|monitor|monitors|detect|detects|alert|alerts|escalate|escalates|deliver|delivers|ship|ships|refund|refunds|cancel|cancels|renew|renews|subscribe|subscribes|follow|follows|display|displays|list|lists|open|opens|close|closes|start|starts|finish|finishes|launch|launches|onboard|onboards|train|trains|coach|coaches|mentor|mentors|match|matches|rank|ranks|score|scores|evaluate|evaluates|assess|assesses|test|tests|deploy|deploys|integrate|integrates|migrate|migrates|backup|back up|restore|restores|encrypt|encrypts|log|logs|audit|audits|write|writes|read|reads|show|shows|hide|hides|add|adds|give|gives|get|gets|make|makes|put|puts|keep|keeps|find|finds|need|needs)\b/i;

const REJECT_RE = /^(no|not|without|drop|remove|reject|scrap|forget|cut|kill|eliminate|exclude|ditch|ban)\b[\s,]*/i;
const ACCEPT_RE = /^(accept|approve|confirm|keep|include|lock in|go with|yes|yeah|yep)\b[\s,]*/i;
const DEFER_CMD_RE = /^(defer|postpone|park|delay|shelve|backlog|hold off on|hold)\b[\s,]*/i;
const DEFER_START_RE = /^(later|eventually|someday|some day|not now|for later|for now|in the future|next version|down the line)\b[\s,]*/i;
const DEFER_START_STRIP = /^(maybe|perhaps|possibly|later|eventually|someday|some day|not now|for later|for now|in the future|next version|down the line|we should|we could|we might|we must|we can|we need to|we have to|we want to|i should|i could|i want to|you should|you could)\b[\s,]*/i;
const DEFER_END_STRIP = /\b(later|eventually|someday|some day|for now|not now|for later|in the future|next version|down the line|after launch|after the mvp|at some point)\b[\s,]*$/i;
const DEFER_END_RE = /\b(later|eventually|someday|some day|for now|not now|for later|in the future|next version|down the line|after launch|after the mvp|at some point)[\s.!?;]*$/i;

const GROUP_RE = /^(group|ungroup|regroup)\b[\s,]*/i;
const DISCONNECT_RE = /^(disconnect|unlink|detach)\b[\s,]*/i;
const CONNECT_CMD_RE = /^(connect|link|join|wire|relate|add a link between|add an edge between|draw an arrow from)\b[\s,]*/i;
const CONNECT_SPLIT_RE = /\s+(?:to|with|into|and)\s+/i;
const CONNECT_VERB_RE = /^(.+?)\s+(connects to|links to|leads to|feeds into|flows to|depends on|requires|produces|constrains|resolves|supersedes|blocks|triggers|notifies|needs(?!\s+to)|enables)\s+(.+)$/i;
const ARROW_RE = /^(.+?)\s*(?:->|=>)\s*(.+)$/;

type Ctx = {
  items: Item[];
  edges: Edge[];
  selected: string[];
  lastTouched: string | null;
  nextItem: number;
  nextEdge: number;
  nextGroup: number;
  changed: boolean;
};

function stripPunct(s: string): string {
  return s.replace(/[.!?;:,]+/g, " ").replace(/\s+/g, " ").trim();
}

function singular(tok: string): string {
  if (tok.length > 3 && tok.endsWith("s") && !tok.endsWith("ss") && !tok.endsWith("us")) return tok.slice(0, -1);
  return tok;
}

function tokens(s: string): string[] {
  return stripPunct(s.toLowerCase()).split(" ").filter(Boolean).map(singular);
}

function contentTokens(s: string): string[] {
  return tokens(s).filter((t) => !STOP.has(t));
}

function norm(s: string): string {
  return tokens(s).join(" ");
}

function cap(s: string): string {
  const t = s.trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}

function maxSuffix(ids: string[], prefix: string): number {
  let m = 0;
  const re = new RegExp("^" + prefix + "(\\d+)$");
  for (const id of ids) {
    const r = re.exec(id);
    if (r) m = Math.max(m, Number(r[1]));
  }
  return m;
}

function includedStatus(status: string): boolean {
  return status === "accepted" || status === "open";
}

function retiredStatus(status: string): boolean {
  return status === "rejected" || status === "superseded";
}

function colorFor(kind: string, status: string): string {
  if (status === "rejected") return REJECTED_COLOR;
  return COLORS[kind] ?? COLORS.note;
}

const ABBREV_PERIOD = "\u0001";

function protectAbbreviations(speech: string): string {
  return speech
    .replace(/\b(?:e\.g\.|i\.e\.|etc\.|vs\.|U\.S\.|U\.K\.|Dr\.|Mr\.|Mrs\.|Ms\.|Prof\.|St\.|Jr\.|Sr\.)/gi, (m) => m.replace(/\./g, ABBREV_PERIOD))
    .replace(/\b[A-Z]\./g, (m) => m.replace(/\./g, ABBREV_PERIOD));
}

function splitClauses(speech: string): string[] {
  const out: string[] = [];
  const sentences = protectAbbreviations(speech.replace(/\r/g, "\n")
    .replace(/\b(go back to the [\w -]{1,64})[.]\s+(?=(?:replace|swap)\b)/gi, "$1 "))
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((sentence) => sentence.replace(new RegExp(ABBREV_PERIOD, "g"), "."));
  for (const [index, rawSentence] of sentences.entries()) {
    const sentence = rawSentence.trim().replace(/^(?:yeah|yes|yep),?\s+(?:actually|um+|uh+)[.!?]*$/i, "");
    if (!sentence || unresolvedChoice(sentence) || pastExperience(sentence)) continue;
    if (/^(?:different topic|changing the subject|switching gears|back to [\w-]+)[.!]$/i.test(sentence) && sentences[index + 1]?.trim()) continue;
    if (/^just one (?:label|note|item|card|feature|entry)[.!]?$/i.test(sentence) && fieldList(out.at(-1) ?? "")) continue;
    const fields = spokenFields(sentence.replace(/^(?:(?:um+|uh+|okay|well),?\s+)+/i, ""));
    if (fields) {
      out.push(fields);
      continue;
    }
    const tentative = /^(?:maybe|perhaps|possibly)\b.+\?$/i.test(sentence) && unresolvedChoice(sentences[index + 1] ?? "");
    const marked = (tentative ? sentence.slice(0, -1) : sentence).replace(/\s+(wait|sorry|hold on|scratch that)\b/gi, " | $1");
    for (const seg of marked.split("|")) {
      const parts = seg.split(/\s*,\s*/).map((s) => s.trim()).filter(Boolean);
      const clauses: string[] = [];
      let pending = "";
      for (const part of parts) {
        const bare = part.toLowerCase().replace(/[.!?;]+$/g, "").trim();
        if (CUE_WORD.test(bare)) {
          pending += bare + ", ";
          continue;
        }
        const text = (pending + part).trim();
        const list = /^(?:i want to see|show me|include these|the .+ should show)\b/i.test(clauses.at(-1) ?? "");
        if (clauses.length && !pending && (ATTACH.test(part) || /^(?:maybe|perhaps|possibly)$/.test(bare) ||
          (list && part.split(/\s+/).length <= 5 && !/[?]/.test(part) && !PROPOSED_RE.test(part) &&
            !/^(?:add|remove|reject|defer|accept|never|change|no|not|we|i|actually|sorry|instead|then|don't|must|can|should)\b/i.test(part)))) {
          clauses[clauses.length - 1] += ", " + part;
          continue;
        }
        pending = "";
        clauses.push(text);
      }
      for (const c of clauses) {
        const t = c.trim();
        const cleaned = cleanStatement(t.replace(/[.!?;]+$/, ""));
        if (cleaned && !HESITATION.test(cleaned)) out.push(t);
      }
    }
  }
  return out;
}

function findItems(items: Item[], name: string, includeRejected = false): Item[] {
  const phrase = norm(name);
  if (!phrase) return [];
  const nameToks = contentTokens(name);
  const pool = items.filter((i) => includeRejected || !retiredStatus(i.status));
  const scored: { item: Item; score: number }[] = [];
  for (const item of pool) {
    const itemPhrase = norm(item.text);
    if (!itemPhrase) continue;
    if (itemPhrase === phrase) {
      scored.push({ item, score: 3 });
      continue;
    }
    if (itemPhrase.includes(phrase) || phrase.includes(itemPhrase)) {
      scored.push({ item, score: 2 });
      continue;
    }
    if (nameToks.length) {
      const itemToks = new Set(contentTokens(item.text));
      const hit = nameToks.filter((t) => itemToks.has(t)).length / nameToks.length;
      if (hit >= 0.5) scored.push({ item, score: hit });
    }
  }
  if (!scored.length) return [];
  const max = Math.max(...scored.map((s) => s.score));
  const top = scored.filter((s) => s.score === max).map((s) => s.item);
  if (top.length === 1) return top;
  if (max >= 2) return top;
  return [];
}

function selectedItems(ctx: Ctx): Item[] {
  const out: Item[] = [];
  for (const id of ctx.selected) {
    const item = ctx.items.find((i) => i.id === id);
    if (item && !retiredStatus(item.status) && !out.includes(item)) out.push(item);
  }
  return out;
}

function focusItem(ctx: Ctx): Item | null {
  const sel = selectedItems(ctx);
  if (sel.length) return sel[sel.length - 1];
  if (ctx.lastTouched) {
    const t = ctx.items.find((i) => i.id === ctx.lastTouched && !retiredStatus(i.status));
    if (t) return t;
  }
  for (let i = ctx.items.length - 1; i >= 0; i--) {
    if (!retiredStatus(ctx.items[i].status)) return ctx.items[i];
  }
  return null;
}

function targetItems(ctx: Ctx): Item[] {
  const sel = selectedItems(ctx);
  if (sel.length) return sel;
  const f = focusItem(ctx);
  return f ? [f] : [];
}

function overlaps(a: { x: number; y: number; w: number; h: number }, b: Item): boolean {
  return a.x < b.x + b.w + 16 && b.x < a.x + a.w + 16 && a.y < b.y + b.h + 16 && b.y < a.y + a.h + 16;
}

function place(ctx: Ctx, w: number, h: number, anchor: Item | null, side: "after" | "before" | "deferred"): { x: number; y: number } {
  let x = 0;
  let y = 0;
  if (side === "deferred") {
    const deferred = ctx.items.filter((i) => i.status === "deferred");
    if (deferred.length) {
      x = Math.min(...deferred.map((i) => i.x));
      y = Math.max(...deferred.map((i) => i.y + i.h)) + GAP_Y;
    } else {
      const maxRight = ctx.items.reduce((m, i) => Math.max(m, i.x + i.w), -Infinity);
      x = Number.isFinite(maxRight) ? maxRight + 160 : 0;
      y = anchor ? anchor.y : ctx.items.reduce((m, i) => Math.min(m, i.y), 0);
    }
  } else if (anchor) {
    x = side === "after" ? anchor.x + anchor.w + GAP_X : anchor.x - w - GAP_X;
    y = anchor.y;
  }
  let guard = 0;
  while (ctx.items.some((i) => overlaps({ x, y, w, h }, i)) && guard++ < 500) {
    y += h + GAP_Y;
  }
  return { x, y };
}

function statusFromText(text: string, isQuestion: boolean): string {
  if (isQuestion || QUESTION_START.test(text)) return "open";
  if (PROPOSED_RE.test(text)) return "proposed";
  return "accepted";
}

function inferKind(text: string, isQuestion: boolean): string {
  if (isQuestion || QUESTION_START.test(text)) return "question";
  if (/^(?:the |our )?(?:main |primary |whole )?(?:goal|objective|point) is\b/i.test(text)) return "goal";
  if (fieldList(text)) return "feature";
  if (CONSTRAINT_RE.test(text)) return "constraint";
  if (FEATURE_RE.test(text)) return "feature";
  if (ACTION_RE.test(text)) return "action";
  if (ACTOR_RE.test(text)) return "actor";
  return "note";
}

function cleanStatement(text: string): string {
  let t = text.trim();
  for (;;) {
    const next = t.replace(/^(please|and|so|also|then|um|uh|ok|okay|right)\b[\s,]*/i, "").trim();
    if (next === t) break;
    t = next;
  }
  return t;
}

function cleanName(text: string): string {
  let t = text.trim().replace(/[.!?;:,]+$/g, "").trim();
  for (;;) {
    const next = t.replace(/^(the|a|an)\b[\s,]*/i, "").trim();
    if (next === t) break;
    t = next;
  }
  return t;
}

function addItem(ctx: Ctx, text: string, status: string, opts: { kind?: string; anchor?: Item | null; side?: "after" | "before" | "deferred"; pos?: { x: number; y: number; w: number; h: number; group?: string } } = {}): Item {
  const cleaned = cleanName(text);
  const kind = opts.kind ?? inferKind(cleaned, false);
  const pos = opts.pos ?? (() => {
    const p = place(ctx, W, H, opts.anchor ?? null, opts.side ?? "after");
    return { x: p.x, y: p.y, w: W, h: H };
  })();
  const item: Item = {
    id: "i" + ctx.nextItem++,
    text: cap(cleaned),
    x: pos.x,
    y: pos.y,
    w: pos.w,
    h: pos.h,
    color: colorFor(kind, status),
    kind,
    status,
  };
  if (opts.pos?.group) item.group = opts.pos.group;
  ctx.items.push(item);
  ctx.changed = true;
  if (status !== "rejected") ctx.lastTouched = item.id;
  return item;
}

function dropEdgesOf(ctx: Ctx, id: string): void {
  ctx.edges = ctx.edges.filter((e) => e.from !== id && e.to !== id);
}

function setStatus(ctx: Ctx, targets: Item[], status: string): void {
  for (const t of targets) {
    if (t.status === status) continue;
    if (t.status === "proposed" && status === "accepted") {
      const text = t.text.replace(/^(?:(?:or|and) )?(?:maybe|possibly|perhaps|we could|we might) /i, "").replace(/, (?:maybe|possibly|perhaps)$/i, "");
      if (text && text !== t.text) t.text = cap(text);
    }
    t.status = status;
    t.color = colorFor(t.kind, status);
    if (retiredStatus(status)) {
      delete t.group;
      dropEdgesOf(ctx, t.id);
    }
    ctx.changed = true;
    ctx.lastTouched = t.id;
  }
}

function rejectTargets(ctx: Ctx, targets: Item[]): void {
  setStatus(ctx, targets, "rejected");
}

function addEdge(ctx: Ctx, from: Item, to: Item, label?: string): void {
  if (from.id === to.id) return;
  const existing = ctx.edges.find((e) => (e.from === from.id && e.to === to.id) || (e.from === to.id && e.to === from.id));
  if (existing) return;
  const edge: Edge = { id: "e" + ctx.nextEdge++, from: from.id, to: to.id };
  if (label) edge.label = label;
  ctx.edges.push(edge);
  ctx.changed = true;
  ctx.lastTouched = to.id;
}

function retarget(ctx: Ctx, oldId: string, newId: string): void {
  const seen = new Set<string>();
  const out: Edge[] = [];
  for (const e of ctx.edges) {
    const from = e.from === oldId ? newId : e.from;
    const to = e.to === oldId ? newId : e.to;
    if (from === to) continue;
    const key = from < to ? from + "|" + to : to + "|" + from;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...e, from, to });
  }
  ctx.edges = out;
}

function resolveSingle(ctx: Ctx, name: string, includeRejected = false): Item | null {
  const m = findItems(ctx.items, name, includeRejected);
  return m.length === 1 ? m[0] : null;
}

function lookup(ctx: Ctx, name: string): Item | null | "new" {
  const n = cleanName(name);
  if (!n) return null;
  if (DEMON.test(n)) return focusItem(ctx);
  const m = findItems(ctx.items, n);
  if (m.length === 1) return m[0];
  if (m.length > 1) return null;
  return contentTokens(n).length ? "new" : null;
}

function handleReject(ctx: Ctx, rest: string): boolean {
  let obj = rest.trim();
  for (;;) {
    const next = obj.replace(/^(more|longer|longer|any|all|ever)\b[\s,]*/i, "").replace(/^(the|a|an)\b[\s,]*/i, "").trim();
    if (next === obj) break;
    obj = next;
  }
  if (!obj || DEMON.test(obj)) {
    const t = targetItems(ctx);
    if (!t.length) return false;
    rejectTargets(ctx, t);
    return true;
  }
  const live = findItems(ctx.items, obj);
  if (live.length) {
    rejectTargets(ctx, live);
    return true;
  }
  const dead = findItems(ctx.items, obj, true);
  if (dead.length) return true;
  addItem(ctx, "No " + obj, "rejected", { kind: "constraint", side: "deferred" });
  return true;
}

function handleAccept(ctx: Ctx, rest: string): boolean {
  const obj = cleanName(rest);
  if (/^(?:all )?(?:\d+|two|three|four|five|six) (?:components|nodes|items|cards|shapes|connections)\b/i.test(obj)) return false;
  if (!obj || DEMON.test(obj) || contentTokens(obj).length === 0) {
    const t = targetItems(ctx);
    if (!t.length) return false;
    setStatus(ctx, t, "accepted");
    return true;
  }
  const live = findItems(ctx.items, obj);
  if (live.length) {
    setStatus(ctx, live, "accepted");
    return true;
  }
  addItem(ctx, obj, "accepted", { anchor: focusItem(ctx), side: "after" });
  return true;
}

function deferClean(text: string): string {
  let t = text.trim();
  for (;;) {
    const next = t.replace(DEFER_START_STRIP, "").trim();
    if (next === t) break;
    t = next;
  }
  for (;;) {
    const next = t.replace(DEFER_END_STRIP, "").replace(/[\s,]+$/g, "").trim();
    if (next === t) break;
    t = next;
  }
  return t.replace(/[\s,]+$/g, "").trim();
}

function handleDefer(ctx: Ctx, rest: string, fromCommand: boolean): boolean {
  const text = deferClean(fromCommand ? cleanName(rest) : rest);
  if (!text || DEMON.test(text) || contentTokens(text).length === 0) {
    const t = targetItems(ctx);
    if (!t.length) return false;
    setStatus(ctx, t, "deferred");
    return true;
  }
  const live = findItems(ctx.items, text);
  if (live.length) {
    setStatus(ctx, live, "deferred");
    return true;
  }
  addItem(ctx, text, "deferred", { anchor: focusItem(ctx), side: "deferred" });
  return true;
}

function resolveMembers(ctx: Ctx, rest: string): Item[] {
  const r = rest.trim();
  if (!r || DEMON.test(r) || /^(these|those|them|selected)\b/i.test(r)) return selectedItems(ctx);
  const parts = r.split(/\s+(?:and|with|plus|&)\s+/i).map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return [];
  const members: Item[] = [];
  for (const p of parts) {
    const m = resolveSingle(ctx, p, true);
    if (m && !members.includes(m)) members.push(m);
  }
  return members.length >= 2 ? members : [];
}

function handleGroup(ctx: Ctx, rest: string, ungroup: boolean): boolean {
  const resolved = resolveMembers(ctx, rest);
  const members = ungroup ? resolved : resolved.filter((m) => !retiredStatus(m.status));
  if (members.length < 2) return false;
  if (ungroup) {
    let any = false;
    for (const m of members) {
      if (m.group) {
        delete m.group;
        any = true;
      }
    }
    if (any) ctx.changed = true;
    return any;
  }
  const existing = members.find((m) => m.group)?.group;
  const gid = existing ?? "g" + ctx.nextGroup++;
  for (const m of members) {
    if (m.group !== gid) {
      m.group = gid;
      ctx.changed = true;
    }
  }
  if (ctx.changed) ctx.lastTouched = members[members.length - 1].id;
  return true;
}

function handleDisconnect(ctx: Ctx, rest: string): boolean {
  const r = rest.trim();
  if (!r || DEMON.test(r)) {
    const sel = selectedItems(ctx);
    if (sel.length < 2) return false;
    const ids = new Set(sel.map((s) => s.id));
    const before = ctx.edges.length;
    ctx.edges = ctx.edges.filter((e) => !(ids.has(e.from) && ids.has(e.to)));
    if (ctx.edges.length !== before) ctx.changed = true;
    return ctx.edges.length !== before;
  }
  const parts = r.split(/\s+(?:from|and|to|with)\s+/i).map((s) => s.trim()).filter(Boolean);
  const before = ctx.edges.length;
  if (parts.length >= 2) {
    const a = lookup(ctx, parts[0]);
    const b = lookup(ctx, parts[1]);
    if (!a || !b || a === "new" || b === "new") return false;
    ctx.edges = ctx.edges.filter((e) => !((e.from === a.id && e.to === b.id) || (e.from === b.id && e.to === a.id)));
  } else {
    const a = lookup(ctx, parts[0]);
    if (!a || a === "new") return false;
    ctx.edges = ctx.edges.filter((e) => e.from !== a.id && e.to !== a.id);
  }
  if (ctx.edges.length !== before) {
    ctx.changed = true;
    return true;
  }
  return false;
}

function handleConnect(ctx: Ctx, fromName: string, toName: string, label?: string): boolean {
  const a = lookup(ctx, fromName);
  const b = lookup(ctx, toName);
  if (a === null || b === null) return false;
  if (a === "new" && b === "new" && norm(fromName) === norm(toName)) return false;
  let from: Item;
  if (a === "new") {
    from = addItem(ctx, fromName, "accepted");
  } else {
    from = a;
  }
  let to: Item;
  if (b === "new") {
    to = addItem(ctx, toName, "accepted", { anchor: from, side: "after" });
  } else {
    to = b;
  }
  if (from.id === to.id) return false;
  addEdge(ctx, from, to, label);
  return true;
}

function handleChain(ctx: Ctx, label: string): boolean {
  const sel = selectedItems(ctx);
  if (sel.length < 2) return false;
  for (let i = 0; i + 1 < sel.length; i++) addEdge(ctx, sel[i], sel[i + 1], label);
  return true;
}

function sameSubject(a: string, b: string): boolean {
  const ta = contentTokens(a);
  const tb = contentTokens(b);
  if (!ta.length || !tb.length) return false;
  return ta[0] === tb[0];
}

const NEGATION_RE = /\b(?:not|never|no|cannot|nor|without)\b|\b[a-z]+n't\b/i;

export function isNegated(text: string): boolean {
  return NEGATION_RE.test(text);
}

export function semanticTokens(text: string): string[] {
  return contentTokens(text);
}

export type Restatement = "equal" | "restates" | "refines";

function covers(small: string[], large: Set<string>): boolean {
  for (const token of small) if (!large.has(token)) return false;
  return true;
}

function stem(token: string): string {
  if (token.length > 4 && token.endsWith("ing")) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith("ed")) return token.slice(0, -2);
  return token;
}

function restatementTokens(text: string): string[] {
  return contentTokens(text).map(stem);
}

export function restatementRelation(existingText: string, incomingText: string): Restatement | null {
  const existing = restatementTokens(existingText);
  const incoming = restatementTokens(incomingText);
  if (!existing.length || !incoming.length) return null;
  const existingSet = new Set(existing);
  const incomingSet = new Set(incoming);
  if (covers(existing, incomingSet) && covers(incoming, existingSet)) return "equal";
  if (incomingSet.size >= 2 && incoming.length < existing.length && existing.length <= incoming.length + 2 && covers(incoming, existingSet) && sameSubject(existingText, incomingText)) return "restates";
  if (existing.length >= 2 && existing.length < incoming.length && incoming.length <= existing.length + 2 && covers(existing, incomingSet) && sameSubject(existingText, incomingText)) return "refines";
  return null;
}

function resolveRestatement(ctx: Ctx, text: string, status: string, kind: string): boolean {
  const incomingNegated = isNegated(text);
  let best: { item: Item; relation: Restatement } | null = null;
  for (const item of ctx.items) {
    if (retiredStatus(item.status)) continue;
    const relation = restatementRelation(item.text, text);
    if (!relation) continue;
    if (!best || relation === "equal" || (relation === "refines" && best.relation === "restates")) best = { item, relation };
  }
  if (!best) return false;
  const { item, relation } = best;
  const contradiction = incomingNegated !== isNegated(item.text);
  const resolving = item.kind === "question" && item.status === "open";
  const promotion = status === "accepted" && (item.status === "proposed" || item.status === "deferred");
  if (!resolving && item.status === "accepted" && status === "proposed") return !contradiction;
  if (!contradiction && !resolving && !promotion && (relation === "equal" || relation === "restates")) return true;
  const nextKind = item.kind === "decision" ? "decision" : kind;
  const nextStatus = status === "open" ? item.status : status;
  const nextText = cap(text);
  if (item.text === nextText && item.status === nextStatus && item.kind === nextKind) return true;
  item.text = nextText;
  item.status = nextStatus;
  item.kind = nextKind;
  item.color = colorFor(nextKind, nextStatus);
  ctx.changed = true;
  ctx.lastTouched = item.id;
  return true;
}

function reviseField(ctx: Ctx, rest: string): boolean {
  const change = /^(?:(?:on (?:that|this|the)|go back to the) ([\w -]{1,64}?) (?:and )?)?(?:swap|replace) ([\w -]{1,64}?) (?:for|with) ([\w -]{1,64})$/i.exec(rest);
  if (!change) return false;
  const subject = contentTokens(change[1] ?? "").filter(word => !["earlier", "detail", "field"].includes(word));
  const candidates = subject.length ? ctx.items : ctx.selected.length ? selectedItems(ctx) : ctx.items;
  const matches = candidates.flatMap(item => {
    const list = fieldList(item.text);
    if (!list || retiredStatus(item.status)) return [];
    const index = list.fields.findIndex(field => norm(field) === norm(change[2]));
    if (index < 0) return [];
    if (!subject.every(word => tokens(list.subject).includes(word))) return [];
    return [{ item, list, index }];
  });
  if (!matches.length && !change[1] && !candidates.some(item => fieldList(item.text))) return false;
  if (matches.length !== 1 || PROPOSED_RE.test(rest) || /\b(?:and|or|not|without|unless)\b/i.test(change[3])) return true;
  const { item, list, index } = matches[0];
  list.fields[index] = change[3];
  const text = conceptText(list.subject, list.fields);
  if (text.length > 400 || item.text === text) return true;
  item.text = text;
  ctx.lastTouched = item.id;
  ctx.changed = true;
  return true;
}

function reviseDuration(ctx: Ctx, rest: string): boolean {
  const change = /^(?:make (?:it|that|this)|change (?:the )?([\w -]{1,48}?) (?:duration|period|window|interval)(?: again)?,? to) (\d+ (?:hours?|days?|weeks?|minutes?))(?: instead)?$/i.exec(rest);
  if (!change) return false;
  const subject = contentTokens(change[1] ?? "");
  const candidates = change[1] ? (ctx.selected.length ? selectedItems(ctx) : ctx.items) : [focusItem(ctx)];
  const matches = candidates.flatMap(item => {
    if (!item || retiredStatus(item.status) || (change[1] && !subject.length)) return [];
    const words = contentTokens(item.text);
    if (!subject.every(word => words.includes(word))) return [];
    if (/\d\s*(?:-|to|or)\s*\d/i.test(item.text)) return [];
    const times = item.text.match(/(?<![\d.-])\b\d+ (?:hours?|days?|weeks?|minutes?)\b/gi);
    return times?.length === 1 ? [{ item, time: times[0] }] : [];
  });
  if (matches.length !== 1) return true;
  const { item, time } = matches[0];
  if (time !== change[2]) {
    item.text = item.text.replace(time, change[2]);
    ctx.changed = true;
    ctx.lastTouched = item.id;
  }
  return true;
}

function processClause(ctx: Ctx, clauseRaw: string): void {
  const clause = clauseRaw.trim();
  if (!clause) return;
  const isQuestion = /\?\s*$/.test(clause);
  const bare = clause.replace(/[.!?;]+$/g, "").trim();
  if (!bare) return;
  if (HANDOFF_RE.test(bare)) return;
  if (NOOP_RE.test(bare)) return;
  let rest = bare;
  let corrected = false;
  for (;;) {
    const m = /^(wait|actually|sorry|instead|rather|hold on|scratch that|i mean|correction)\b[\s,]*/i.exec(rest);
    if (m) {
      rest = rest.slice(m[0].length).trim();
      corrected = true;
      continue;
    }
    const n = /^no,\s*/i.exec(rest);
    if (n) {
      rest = rest.slice(n[0].length).trim();
      corrected = true;
      continue;
    }
    break;
  }
  if (!rest) return;

  if (/^(?:leave|keep) .+ (?:undecided|unconfirmed|tentative|as (?:an? )?(?:option|proposal))$/i.test(rest)) return;
  if (/^(?:keep (?:the )?(?:rest|other fields|other details)(?: unchanged)?|leave (?:the )?(?:rest|other fields|other details) alone)$/i.test(rest)) return;
  if (!isQuestion && (reviseField(ctx, rest) || reviseDuration(ctx, rest))) return;

  if (/^(?:don['’]?t|do not) do (?:this|that|it)$/i.test(rest)) {
    const last = ctx.items.find(item => item.id === ctx.lastTouched);
    if (last) rejectTargets(ctx, [last]);
    else if (ctx.selected.length === 1) rejectTargets(ctx, selectedItems(ctx));
    return;
  }

  const decision = /^(?:let['’]?s |we(?:['’]ll| will) )?stick with (.+?)(?: for now)?$/i.exec(rest);
  if (decision && !isQuestion) {
    const name = norm(decision[1]);
    const choices = ctx.items.filter(item => !retiredStatus(item.status) &&
      norm(item.text.replace(/^(?:let['’]?s )?(?:call|name) (?:it|this|that) /i, "")) === name);
    if (choices.length === 1) {
      setStatus(ctx, choices, "accepted");
    }
    return;
  }

  const replacement = /^(?:use|make (?:it|this)|switch to) (.+?) instead of (.+)$/i.exec(rest);
  if (replacement) {
    const old = norm(replacement[2]);
    const matches = ctx.items.filter(item => !retiredStatus(item.status) &&
      norm(item.text.replace(/^(?:maybe|perhaps|possibly)\s+(?:by |via )?/i, "")) === old);
    if (matches.length === 1) {
      const target = matches[0];
      const text = cap(replacement[1]);
      if (target.text !== text) {
        target.text = text;
        if (target.kind !== "decision") target.kind = inferKind(text, isQuestion);
        // A decisive "use X instead" settles a tentative option, but never downgrades a settled one.
        if (target.status === "open" || target.status === "proposed") target.status = statusFromText(text, isQuestion);
        target.color = colorFor(target.kind, target.status);
        ctx.lastTouched = target.id;
        ctx.changed = true;
      }
      return;
    }
  }

  if (DEFER_CMD_RE.test(rest)) {
    const m = DEFER_CMD_RE.exec(rest);
    handleDefer(ctx, rest.slice(m ? m[0].length : 0), true);
    return;
  }

  if (!isQuestion && (DEFER_START_RE.test(rest) || DEFER_END_RE.test(rest))) {
    handleDefer(ctx, rest, false);
    return;
  }

  if (REJECT_RE.test(rest)) {
    const m = REJECT_RE.exec(rest);
    handleReject(ctx, rest.slice(m ? m[0].length : 0));
    return;
  }

  if (ACCEPT_RE.test(rest)) {
    const m = ACCEPT_RE.exec(rest);
    handleAccept(ctx, rest.slice(m ? m[0].length : 0));
    return;
  }

  if (GROUP_RE.test(rest)) {
    const m = GROUP_RE.exec(rest);
    const ungroup = /^ungroup$/i.test(m ? m[1] : "");
    handleGroup(ctx, rest.slice(m ? m[0].length : 0), ungroup);
    return;
  }

  if (DISCONNECT_RE.test(rest)) {
    const m = DISCONNECT_RE.exec(rest);
    handleDisconnect(ctx, rest.slice(m ? m[0].length : 0));
    return;
  }

  const arrow = ARROW_RE.exec(rest);
  if (arrow) {
    handleConnect(ctx, arrow[1], arrow[2]);
    return;
  }

  if (CONNECT_CMD_RE.test(rest)) {
    const m = CONNECT_CMD_RE.exec(rest);
    const after = rest.slice(m ? m[0].length : 0).trim();
    if (!after || DEMON.test(after)) {
      handleChain(ctx, "connects to");
      return;
    }
    const selTo = /^(?:selected|these|those|them|it|this|that)\s+(?:to|with|into|and)\s+(.+)$/i.exec(after);
    if (selTo) {
      const from = focusItem(ctx);
      if (!from) return;
      const target = lookup(ctx, selTo[1]);
      if (target === null) return;
      const to = target === "new" ? addItem(ctx, selTo[1], "accepted", { anchor: from, side: "after" }) : target;
      if (to.id !== from.id) addEdge(ctx, from, to, "connects to");
      return;
    }
    const parts = after.split(CONNECT_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
    if (parts.length < 2) return;
    handleConnect(ctx, parts[0], parts.slice(1).join(" "), "connects to");
    return;
  }

  const verb = CONNECT_VERB_RE.exec(rest);
  if (verb) {
    const label = verb[2].toLowerCase().replace(/^connects to$/, "connects to");
    handleConnect(ctx, verb[1], verb[3], label);
    return;
  }

  const status = statusFromText(rest, isQuestion);
  const kind = inferKind(rest, isQuestion);
  const nextStep = /^then\b/i.test(rest);
  const text = cleanStatement(rest);

  if (corrected) {
    const target = focusItem(ctx);
    if (target) {
      if (sameSubject(target.text, rest)) {
        target.text = cap(text);
        target.kind = kind;
        target.status = status;
        target.color = colorFor(target.kind, status);
        ctx.changed = true;
        ctx.lastTouched = target.id;
        return;
      }
      const created = addItem(ctx, text, status, {
        kind,
        pos: { x: target.x, y: target.y, w: target.w, h: target.h, group: target.group },
      });
      const maxBottom = ctx.items.reduce((m, i) => Math.max(m, i.y + i.h), -Infinity);
      target.status = "rejected";
      target.color = REJECTED_COLOR;
      delete target.group;
      if (Number.isFinite(maxBottom)) target.y = maxBottom + GAP_Y;
      retarget(ctx, target.id, created.id);
      return;
    }
  }

  if (status !== "open" && resolveRestatement(ctx, text, status, kind)) return;

  const phrase = norm(text);
  if (phrase && ctx.items.some((i) => !retiredStatus(i.status) && norm(i.text) === phrase)) return;

  const prior = focusItem(ctx);
  const created = addItem(ctx, text, status, { kind, anchor: prior, side: "after" });
  if (nextStep && prior) addEdge(ctx, prior, created, "then");
}

export function interpret(board: Board, speech: string, selectedIds: string[]): Board {
  const clauses = splitClauses(speech ?? "");
  if (!clauses.length) return board;
  const work: Board = {
    items: board.items.map((i) => ({ ...i })),
    edges: board.edges.map((e) => ({ ...e })),
  };
  const ctx: Ctx = {
    items: work.items,
    edges: work.edges,
    selected: (selectedIds ?? []).filter((id) => work.items.some((i) => i.id === id)),
    lastTouched: null,
    nextItem: maxSuffix(work.items.map((i) => i.id), "i") + 1,
    nextEdge: maxSuffix(work.edges.map((e) => e.id), "e") + 1,
    nextGroup: maxSuffix(work.items.map((i) => i.group ?? ""), "g") + 1,
    changed: false,
  };
  for (const c of clauses) processClause(ctx, c);
  if (!ctx.changed) return board;
  work.edges = ctx.edges;
  return work;
}

export function scope(board: Board, selectedIds: string[]): Board {
  const sel = (selectedIds ?? []).filter((id) => board.items.some((i) => i.id === id));
  const ids = new Set<string>();
  if (!sel.length) {
    for (const i of board.items) ids.add(i.id);
  } else {
    for (const id of sel) ids.add(id);
    const groups = new Set<string>();
    for (const i of board.items) {
      if (ids.has(i.id) && i.group && includedStatus(i.status)) groups.add(i.group);
    }
    let grew = true;
    while (grew) {
      grew = false;
      for (const i of board.items) {
        if (i.group && groups.has(i.group) && !ids.has(i.id)) {
          ids.add(i.id);
          grew = true;
        }
      }
    }
  }
  const items = board.items.filter((i) => ids.has(i.id) && includedStatus(i.status)).map((i) => ({ ...i }));
  const kept = new Set(items.map((i) => i.id));
  const edges = board.edges.filter((e) => kept.has(e.from) && kept.has(e.to)).map((e) => ({ ...e }));
  return { items, edges };
}

export function brief(board: Board, title: string, intent: string, selectedIds: string[]): string {
  const sel = (selectedIds ?? []).filter((id) => board.items.some((i) => i.id === id));
  const sc = scope(board, selectedIds);
  const inIds = new Set(sc.items.map((i) => i.id));
  const byId = new Map(board.items.map((i) => [i.id, i]));
  const lines: string[] = [];
  lines.push("# " + (title.trim() || "Untitled brief"));
  lines.push("");
  lines.push("Intent: " + (intent.trim() || "unspecified"));
  lines.push(sel.length ? "Scope: selected branch (" + sc.items.length + " included)" : "Scope: whole board (" + sc.items.length + " included)");

  const accepted = sc.items.filter((i) => i.status === "accepted");
  const open = sc.items.filter((i) => i.status === "open");
  const actors = accepted.filter((i) => i.kind === "actor");
  const flow = accepted.filter((i) => i.kind === "action");
  const reqs = accepted.filter((i) => i.kind === "constraint" || i.kind === "feature" || i.kind === "goal");
  const notes = accepted.filter((i) => !actors.includes(i) && !flow.includes(i) && !reqs.includes(i));

  const section = (heading: string, items: Item[]) => {
    if (!items.length) return;
    lines.push("", "## " + heading);
    for (const i of items) lines.push("- " + i.text);
  };

  if (!sc.items.length) {
    lines.push("", "No accepted or open thoughts in scope.");
  }
  section("Actors", actors);
  section("Flow", flow);
  section("Requirements and constraints", reqs);
  section("Notes", notes);
  section("Open questions", open);

  if (sc.edges.length) {
    lines.push("", "## Connections");
    for (const e of sc.edges) {
      const a = byId.get(e.from);
      const b = byId.get(e.to);
      if (!a || !b) continue;
      lines.push("- " + a.text + " -> " + b.text + (e.label ? " [" + e.label + "]" : ""));
    }
  }

  const outside: string[] = [];
  for (const e of board.edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    const ain = inIds.has(a.id);
    const bin = inIds.has(b.id);
    if (ain === bin) continue;
    const ext = ain ? b : a;
    if (ext.status === "rejected") continue;
    const reason = includedStatus(ext.status) ? "not selected" : ext.status;
    outside.push("- " + a.text + " -> " + b.text + " (" + ext.text + " is " + reason + ")");
  }
  if (outside.length) {
    lines.push("", "## Outside-scope references");
    for (const o of outside) lines.push(o);
  }

  const branch = sel.length > 0;
  const branchIds = new Set(sel);
  const branchGroups = new Set<string>();
  for (const i of board.items) {
    if (i.group && (branchIds.has(i.id) || inIds.has(i.id))) branchGroups.add(i.group);
  }
  const relatedToBranch = (item: Item): boolean => {
    if (!branch || inIds.has(item.id) || branchIds.has(item.id)) return true;
    if (item.group && branchGroups.has(item.group)) return true;
    return board.edges.some((e) => (e.from === item.id && inIds.has(e.to)) || (e.to === item.id && inIds.has(e.from)));
  };

  section("Deferred (out of scope)", board.items.filter((i) => i.status === "deferred" && relatedToBranch(i)));
  const rejected = board.items.filter(i => i.status === "rejected" && relatedToBranch(i));
  section("Non-goals (rejected)", rejected.filter(i => i.kind !== "question"));
  section("Past questions (not requirements or exclusions)", rejected.filter(i => i.kind === "question"));
  section("Excluded suggestions (not requirements)", board.items.filter((i) => i.status === "proposed" && relatedToBranch(i)));

  lines.push("");
  return lines.join("\n");
}
