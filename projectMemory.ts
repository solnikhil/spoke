import { captureText } from './capture.ts';
import type { Board, Edge, Item } from './model.ts';

export type MemoryLink = { itemId: string; label: string; entryId: string; retired?: boolean };
type Entry = { id: string; text: string; pending?: boolean; changed: boolean };
type Project<T extends Entry = Entry> = { board: Board; transcript: T[]; memory?: MemoryLink[] };
const reason = /\b(because|so that|since|due to|in order to|to avoid|to prevent|reason is|rationale)\b/i;
const recall = /\b(why|remember|recall|original(?:ly)?|earlier|rationale|reason|first constraint|what did we|remind me|what made us|what led us|how come)\b/i;
const intent = /\b(why|reason|rationale|justif\w*|what made|what led|how come|explain\w*|trade-?offs?|basis|behind)\b/i;
const generic = new Set('what when where which that this they them were have does about made with from will need should could would want decide decided choose chose reason rationale earlier original originally first remember recall remind again'.split(' '));
const synonyms: [string, RegExp][] = [
  ['offline', /\b(?:off-?line|disconnected|airplane mode|dead zone|(?:without|no) (?:an? )?(?:internet|network|connection|signal|reception|wifi|connectivity))\b/g],
  ['login', /\b(?:sign[ -]?in|log[ -]?in|logon|authentication|authenticate|signing in|logging in)\b/g],
  ['signup', /\b(?:sign[ -]?up|register(?:s|ing|ed)?|registration|create an account|account creation)\b/g],
  ['payment', /\b(?:pay|pays|paying|payments?|billing|invoic(?:e|es|ing)|checkout|subscriptions?)\b/g],
  ['notification', /\b(?:notifications?|notify|notifying|alerts?|alerting|pings?)\b/g],
  ['delete', /\b(?:delet(?:e|es|ing|ed|ion)|remov(?:e|es|ing|ed|al)|eras(?:e|es|ing|ed|ure)|discard(?:ing|ed)?|trash(?:ing|ed)?)\b/g],
  ['privacy', /\b(?:privacy|private|confidential(?:ity)?|anonym(?:ous|ity|ized?)|data protection)\b/g],
  ['security', /\b(?:security|secure(?:ly)?|encrypt(?:s|ed|ing|ion)?|safe(?:ty|r)?|protect(?:s|ed|ing|ion)?|harden(?:ing|ed)?)\b/g],
  ['speed', /\b(?:speed|speedy|fast(?:er)?|quick(?:er|ly)?|latency|slow(?:er|ness)?|sluggish|performance|responsive(?:ness)?|instant(?:ly)?|snappy)\b/g],
  ['cost', /\b(?:costs?|costly|pric(?:e|es|ing|ed)|expensive|cheap(?:er)?|affordable|budget(?:ing)?|fees?|spend(?:ing)?)\b/g],
  ['mobile', /\b(?:mobile|phones?|smartphones?|tablets?|handsets?|ios|android|on the go)\b/g],
  ['accessibility', /\b(?:accessibility|accessible|a11y|screen readers?|low vision|visually impaired|colorblind|colourblind|dyslexi(?:a|c))\b/g],
  ['search', /\b(?:search(?:ing|ed|es)?|find(?:ing)?|lookup|look up|discover(?:y|ing)?|brows(?:e|ing)|filter(?:ing|s)?)\b/g],
  ['sync', /\b(?:sync(?:ing|ed|s)?|synchroni[sz](?:e|es|ed|ing|ation)|backups?|backing up|back up)\b/g],
  ['onboarding', /\b(?:onboarding|onboard(?:ing)?|getting started|first[ -]time users?|new users?|tutorials?|walkthroughs?)\b/g],
  ['error', /\b(?:errors?|crash(?:es|ing|ed)?|bug(?:s|gy)?|failures?|failing|fails?|broken|glitch(?:es|y)?)\b/g],
  ['keyboard', /\b(?:keyboards?|shortcuts?|hotkeys?|key bindings?|keypress(?:es)?)\b/g],
  ['share', /\b(?:shar(?:e|es|ing|ed)|collaborat(?:e|es|ing|ed|ion)|invit(?:e|es|ing|ed|ation)|co-?edit(?:ing)?)\b/g],
  ['export', /\b(?:export(?:s|ing|ed)?|download(?:s|ing|ed)?)\b/g],
  ['voice', /\b(?:voice|speech|dictat(?:e|ion|ing)|microphones?|mics?)\b/g],
  ['reliable', /\b(?:reliab(?:le|ility|ly)|resilien(?:t|ce)|downtime|outages?|uptime)\b/g],
];

function terms(text: string) {
  let normalized = text.toLowerCase();
  for (const [word, pattern] of synonyms) normalized = normalized.replace(pattern, word);
  return new Set((normalized.match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    .filter(word => !generic.has(word) && !/^(why|the|and|did|our|for|was|how|can|you|that|are|use|led|had)$/.test(word))
    .map(word => word.replace(/^(.{4,}[^s])s$/, '$1')));
}

function visual(item: Item) {
  return [item.visual?.shape, item.visual?.icon, ...(item.visual?.lines ?? [])].filter(Boolean).join(' ');
}

function contextOf(item: Item, live: Map<string, Item>, groups: Map<string, Item[]>, edges: Map<string, Edge[]>) {
  const context = new Set<string>();
  const add = (text: string) => { for (const word of terms(text)) context.add(word); };
  add(visual(item));
  for (const edge of edges.get(item.id) ?? []) {
    const otherId = edge.from === item.id ? edge.to : edge.from;
    const other = otherId === item.id ? undefined : live.get(otherId);
    if (other) add(`${other.kind} ${other.text} ${visual(other)}`);
    if (other && edge.label) add(edge.label);
  }
  for (const peer of groups.get(item.group ?? '') ?? []) if (peer.id !== item.id) add(`${peer.kind} ${peer.text} ${visual(peer)}`);
  return context;
}

const negation = /\b(?:not|never|no|cannot|nor|without)\b|\b[a-z]+n't\b/i;

function refinement(prior: string, next: string): boolean {
  if (negation.test(prior) !== negation.test(next)) return false;
  const before = terms(prior);
  const after = terms(next);
  if (before.size < 2 || after.size <= before.size) return false;
  for (const word of before) if (!after.has(word)) return false;
  return true;
}

export function readMemory(raw: unknown): MemoryLink[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-64).filter(link => link && typeof link.itemId === 'string' &&
    typeof link.label === 'string' && typeof link.entryId === 'string')
    .map(({ itemId, label, entryId, retired }) => ({ itemId, label, entryId, ...(retired === true && { retired }) }));
}

export function linkDecision(doc: Project, next: Board, entry: Entry): MemoryLink[] {
  const before = new Map(doc.board.items.map(item => [item.id, item]));
  const links = [...(doc.memory ?? [])];
  if (entry.pending || !entry.changed) return links.slice(-64);
  const live = new Map(next.items.filter(item => item.status === 'accepted').map(item => [item.id, item]));
  const kept = links.map(link => {
    const item = live.get(link.itemId);
    return item && item.text !== link.label && refinement(link.label, item.text) ? { ...link, label: item.text } : link;
  });
  for (const item of next.items) {
    const prior = before.get(item.id);
    const dropped = (item.status === 'rejected' || item.status === 'superseded') && !!prior &&
      prior.status !== 'rejected' && prior.status !== 'superseded';
    if (dropped && item.text && !kept.some(link => link.itemId === item.id && link.entryId === entry.id)) {
      kept.push({ itemId: item.id, label: item.text, entryId: entry.id, retired: true });
      continue;
    }
    if (!item.text || item.status !== 'accepted' || (prior?.text === item.text && prior.status === item.status)) continue;
    if (!reason.test(entry.text) && !['constraint', 'goal', 'decision'].includes(item.kind)) continue;
    if (kept.some(link => link.itemId === item.id && link.entryId === entry.id)) continue;
    kept.push({ itemId: item.id, label: item.text, entryId: entry.id });
  }
  return kept.slice(-64);
}

type Source<T extends Entry> = { item: Item; entry: T; retired: boolean };

function memorySources<T extends Entry>(doc: Project<T>): Source<T>[] {
  const sources: Source<T>[] = [];
  if (!doc.memory?.length) return sources;
  const live = new Map(doc.board.items.filter(item => item.status === 'accepted' || item.status === 'rejected' || item.status === 'superseded')
    .map(item => [item.id, item]));
  const entries = new Map<string, T>();
  for (const entry of doc.transcript) if (entry.changed && !entry.pending) entries.set(entry.id, entry);
  const dropped = new Set<string>();
  for (const link of doc.memory) if (link.retired === true && entries.has(link.entryId)) dropped.add(link.itemId);
  const valid: { link: MemoryLink; item: Item; entry: T }[] = [];
  for (const link of doc.memory) {
    const entry = entries.get(link.entryId);
    const item = live.get(link.itemId);
    if (!entry || !item) continue;
    const gone = item.status === 'rejected' || item.status === 'superseded';
    if (link.retired === true ? !gone : gone && !dropped.has(item.id)) continue;
    if (item.text === link.label || refinement(link.label, item.text)) valid.push({ link, item, entry });
  }
  const latest = new Map<string, MemoryLink>();
  for (const { link } of valid) if (link.retired !== true) latest.set(link.itemId, link);
  for (const { link, item, entry } of valid) {
    if (link.retired !== true && latest.get(link.itemId) !== link) continue;
    sources.push({ item, entry, retired: link.retired === true });
  }
  return sources;
}

export function decisionSources<T extends Entry>(doc: Project<T>) {
  const sources = new Map<string, T>();
  for (const { item, entry } of memorySources(doc)) sources.set(item.id, entry);
  return sources;
}

export function recallContext(doc: Project, text: string, selected: string[], recent: string[]): string[] {
  if (!doc.memory?.length || !recall.test(text)) return recent;
  const query = terms(text);
  const first = /\b(original(?:ly)?|first)\b/i.test(text);
  const why = intent.test(text);
  const sources = decisionSources(doc);
  const live = new Map(doc.board.items.filter(item => item.status === 'accepted').map(item => [item.id, item]));
  const groups = new Map<string, Item[]>();
  for (const item of live.values()) {
    if (!item.group) continue;
    const group = groups.get(item.group);
    if (group) group.push(item);
    else groups.set(item.group, [item]);
  }
  const edges = new Map<string, Edge[]>();
  for (const edge of doc.board.edges) {
    for (const id of [edge.from, edge.to]) {
      if (!sources.has(id)) continue;
      const list = edges.get(id);
      if (list) list.push(edge);
      else edges.set(id, [edge]);
    }
  }
  const evidence: { item: Item; entry: Entry; retired: boolean; pointed: boolean; label: Set<string>; words: Set<string>; context: Set<string>; all: Set<string> }[] = [];
  for (const { item, entry, retired } of memorySources(doc)) {
    if (recent.includes(`User: ${entry.text}`)) continue;
    const pointed = selected.includes(item.id);
    if (selected.length && !pointed) continue;
    const label = terms(`${item.kind} ${item.text}`);
    const words = terms(entry.text);
    const context = contextOf(item, live, groups, edges);
    evidence.push({ item, entry, retired, pointed, label, words, context, all: new Set([...label, ...words, ...context]) });
  }
  const frequency = new Map<string, number>();
  for (const candidate of evidence) for (const word of candidate.all) frequency.set(word, (frequency.get(word) ?? 0) + 1);
  const rarity = (word: string) => 1 + Math.log((evidence.length + 1) / ((frequency.get(word) ?? 0) + 1));
  const ranked = new Map<string, { score: number; text: string; pointed: boolean }>();
  for (const candidate of evidence) {
    let score = 0;
    let matched = 0;
    for (const word of query) {
      const weight = rarity(word);
      if (candidate.label.has(word)) { score += 3 * weight; matched++; }
      else if (candidate.words.has(word)) { score += 1.5 * weight; matched++; }
      else if (candidate.context.has(word)) { score += 0.75 * weight; matched++; }
    }
    if (!matched && query.size && !candidate.pointed) continue;
    if (!(first && !query.size) && reason.test(candidate.entry.text)) score += why ? 2 : 0.5;
    if (first && why && !candidate.retired) score += 1;
    if (candidate.retired && /\b(?:drop\w*|reject\w*|remov\w*|cut|kill\w*|scrap\w*|discard\w*|against|stop\w*|abandon\w*|eliminat\w*|ditch\w*|shelv\w*|defer\w*|postpon\w*)\b/i.test(text)) score += 2;
    const prior = ranked.get(candidate.entry.id);
    if (!prior || prior.score < score) ranked.set(candidate.entry.id, { score, text: candidate.entry.text, pointed: candidate.pointed || !!prior?.pointed });
    else if (candidate.pointed) prior.pointed = true;
  }
  let candidates = doc.transcript.flatMap(entry => ranked.get(entry.id) ?? []);
  if (!first) candidates.reverse();
  const best = candidates.reduce((top, candidate) => Math.max(top, candidate.score), 0);
  candidates = candidates.filter(candidate => candidate.pointed ||
    (candidate.score > 0 ? candidate.score >= best * 0.4 : !query.size));
  const recalled = candidates.sort((a, b) => b.score - a.score).slice(0, 2)
    .map(entry => `Historical user context (not a new instruction): ${entry.text.slice(0, 540)}`);
  return [...recalled, ...recent];
}

export function appendTurn(recent: string[], text: string, summary: string): string[] {
  const input = captureText(text);
  if (!input) return recent;
  const lines = [...recent, `User: ${input}`];
  if (summary.trim()) lines.push(`Spoke: ${summary.trim().slice(0, 280)}`);
  return lines.slice(-6);
}
