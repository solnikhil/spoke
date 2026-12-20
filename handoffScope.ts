import type { Board, Item } from './model.ts';

export type SpokenDestination = 't3' | 'cursor' | 'claude-code' | 'codex';
export type SpokenHandoff = { destination?: SpokenDestination; targets: string[] };

const AGENT = '(t3|cursor|claude|codex)';
const SCOPED = new RegExp(`\\b(?:send|hand off|handoff|pass|give)\\s+(?:only|just)\\s+(.+?)\\s+(?:over\\s+)?to\\s+(?:my\\s+)?${AGENT}(?:\\s+code)?$`);
const WHOLE = new RegExp(`\\b(?:send|hand off|handoff|pass)\\s+(?:this|it|that|everything|the board|the whole board|the whole thing|all of it)(?:\\s+(?:board|off|over))?\\s+to\\s+(?:my\\s+)?${AGENT}(?:\\s+code)?$`);
const GENERIC = new Set(['flow', 'flows', 'rule', 'rules', 'part', 'parts', 'section', 'sections', 'stuff', 'thing', 'things',
  'item', 'items', 'note', 'notes', 'card', 'cards', 'idea', 'ideas', 'bit', 'bits', 'branch', 'branches', 'step', 'steps',
  'journey', 'piece', 'pieces', 'area', 'side', 'one', 'ones', 'whole', 'entire', 'all', 'only', 'just']);
const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'with', 'on', 'in', 'at', 'by', 'from', 'is', 'are',
  'it', 'this', 'that', 'my', 'our', 'about', 'around', 'related']);
const CHAIN = /\b(?:flows?|branch(?:es)?|steps|journey|process|pipeline|chain)\b/;

function normalize(text: string): string {
  return text.toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9\s-]+/g, ' ')
    .replace(/\b(?:t|tea|tee)[\s-]?(?:three|3)\b/g, 't3')
    .replace(/\bclaude code\b/g, 'claude')
    .replace(/\s+/g, ' ')
    .trim();
}

function destinationOf(word: string): SpokenDestination {
  return word === 'claude' ? 'claude-code' : word as SpokenDestination;
}

/** Recognise "send only the flow and the trust rules to T3 Code", even after a false start. */
export function parseSpokenHandoff(text: string): SpokenHandoff | null {
  const t = normalize(text);
  const scoped = SCOPED.exec(t);
  if (scoped) {
    const raw = scoped[1].replace(/^.*\b(?:send|hand off|handoff|pass|give)\s+(?:only|just)\s+/, '');
    const targets = raw.split(/\s*(?:,|\band\b|\bplus\b|\balong with\b)\s*/).map(part => part.replace(/^(?:the|my|our)\s+/, '').trim())
      .filter(part => part && !/^(?:the )?(?:board|this|it|that)$/.test(part));
    return { destination: destinationOf(scoped[2]), targets };
  }
  const whole = WHOLE.exec(t);
  return whole ? { destination: destinationOf(whole[1]), targets: [] } : null;
}

function stems(text: string): string[] {
  return normalize(text).split(' ').filter(word => word && !STOP.has(word) && !GENERIC.has(word))
    .map(word => word.length > 4 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word)
    .map(word => word.slice(0, 5));
}

function live(item: Item) {
  return item.status !== 'rejected' && item.status !== 'superseded' && !['ink', 'arrow'].includes(item.kind);
}

/** Map one spoken target ("borrowing flow", "trust rules") to board items: named groups, matching items and, for flows, their linked steps. */
export function resolveSpokenTarget(board: Board, phrase: string): string[] {
  const wanted = stems(phrase);
  if (!wanted.length) return [];
  const items = board.items.filter(live);
  const ids = new Set<string>();
  for (const item of items) {
    if (!item.group) continue;
    const name = stems(item.group.replace(/[-_]+/g, ' '));
    if (name.some(word => wanted.includes(word))) ids.add(item.id);
  }
  const chain = CHAIN.test(normalize(phrase));
  const linked = new Set(board.edges.flatMap(edge => [edge.from, edge.to]));
  const pool = chain && items.some(item => linked.has(item.id)) ? items.filter(item => linked.has(item.id)) : items;
  let best = 0;
  const scored = pool.map(item => {
    const words = new Set(stems(item.text));
    const score = wanted.filter(word => words.has(word)).length;
    best = Math.max(best, score);
    return { item, score };
  });
  if (best > 0) for (const { item, score } of scored) if (score === best) ids.add(item.id);
  if (chain && ids.size) {
    const liveIds = new Set(items.map(item => item.id));
    const queue = [...ids];
    while (queue.length) {
      const id = queue.shift()!;
      for (const edge of board.edges) {
        const other = edge.from === id ? edge.to : edge.to === id ? edge.from : '';
        if (other && liveIds.has(other) && !ids.has(other)) {
          ids.add(other);
          queue.push(other);
        }
      }
    }
  }
  return [...ids];
}

export function resolveSpokenScope(board: Board, targets: string[]) {
  const ids = new Set<string>();
  const missing: string[] = [];
  for (const target of targets) {
    const found = resolveSpokenTarget(board, target);
    if (!found.length) missing.push(target);
    for (const id of found) ids.add(id);
  }
  return { ids: [...ids], missing };
}
