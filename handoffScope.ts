import type { Board, Item } from './model.ts';
import { wantsCleanup } from './tidyBoard.ts';

export type SpokenDestination = 't3' | 'cursor' | 'claude-code' | 'codex';
export type SpokenHandoff = { destination?: SpokenDestination; targets: string[] };

export type LocalCommand =
  | 'cleanup'
  | 'undo'
  | 'redo'
  | 'delete'
  | 'select-all'
  | 'deselect'
  | 'fit'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'zoom-to'
  | 'mute'
  | 'handoff';

export type CommandMatch = { command: LocalCommand; destination?: SpokenDestination; target?: string };

const AGENT = '(t3|cursor|claude|codex)';
const AGENT_NAME = '(?:my\\s+)?(?:claude(?:\\s+code)?|cloud code|codex|cursor|t[\\s-]?(?:3|three)(?:\\s+code)?)';
const VERB = '(?:send|hand off|handoff|hand|pass|give)';
const SCOPED = new RegExp(`\\b${VERB}\\s+(?:(?:only|just)\\s+)?(.+?)\\s+(?:off\\s+|over\\s+)?to\\s+(?:my\\s+)?${AGENT}(?:\\s+code)?$`);
// The object is optional so a bare "send to Claude Code" is a whole-board handoff too.
const WHOLE = new RegExp(`\\b${VERB}\\s+(?:(?:this|it|that|everything|the board|the whole board|the whole thing|all of it)(?:\\s+(?:board|off|over))?\\s+)?to\\s+(?:my\\s+)?${AGENT}(?:\\s+code)?$`);
const GENERIC = new Set(['flow', 'flows', 'rule', 'rules', 'part', 'parts', 'section', 'sections', 'stuff', 'thing', 'things',
  'item', 'items', 'note', 'notes', 'card', 'cards', 'idea', 'ideas', 'bit', 'bits', 'branch', 'branches', 'step', 'steps',
  'journey', 'piece', 'pieces', 'area', 'side', 'one', 'ones', 'whole', 'entire', 'all', 'only', 'just']);
const STOP = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'with', 'on', 'in', 'at', 'by', 'from', 'is', 'are',
  'it', 'this', 'that', 'my', 'our', 'about', 'around', 'related']);
const CHAIN = /\b(?:flows?|branch(?:es)?|steps|journey|process|pipeline|chain)\b/;
// Edges that make up a flow: sequence steps, branches ("if ID card", "yes") and rules attached to a step.
// Architecture and actor edges ("uses", "writes to", "does") are not part of a flow.
const FLOW_EDGE = /^(?:then|next|after(?:wards)?|followed by|leads? to|goes to|continues to|→|->|if\b.*|yes|no|else|otherwise|on .+|when .+)$/i;
const RULE_EDGE = /^(?:applies to|constrains|governs|limits|rule for)$/i;

// Leading words that may come before the command verb ("okay so now send ...", "can you hand this off ...").
const FILLER = /^(?:(?:ok|okay|alright|all right|so|now|please|hey|um|uh|wait|no|actually|sorry|then|just|and|can you|could you|would you|will you|go ahead and)[\s,]+)+/;
const POLITE_TAIL = /(?:\s+(?:please|now|thanks|thank you))+$/;
const COMMAND_VERB = /\b(?:send|hand off|handoff|hand|pass|give)\b/;
// A sentence with one of these before the verb is describing someone else acting ("Users can send ..."), not a command.
const SUBJECTS = new Set(['users', 'user', 'we', 'us', 'they', 'them', 'people', 'app', 'apps', 'it', 'its', 'i', 'you', 'he', 'she',
  'who', 'that', 'which', 'this', 'these', 'those', 'someone', 'anyone', 'everyone', 'somebody', 'anybody', 'nobody', 'our', 'my', 'your', 'their']);
const MODALS = new Set(['can', 'could', 'should', 'would', 'will', 'shall', 'must', 'may', 'might', 'let', 'lets']);

function normalize(text: string): string {
  return text.toLowerCase()
    .replace(/[’']/g, '')
    .replace(/\b(this|that) thing\b/g, '$1')
    .replace(/[^a-z0-9\s-]+/g, ' ')
    .replace(/\b(?:t|tea|tee)[\s-]?(?:three|3)\b/g, 't3')
    .replace(/\b(?:claude|cloud|clawed|clod|claud) code\b/g, 'claude')
    .replace(/\s+/g, ' ')
    .trim();
}

function destinationOf(word: string): SpokenDestination {
  return word === 'claude' ? 'claude-code' : word as SpokenDestination;
}

/** The command verb must come first: nothing that names a subject or a modal may sit before it. */
function imperative(text: string): boolean {
  const verb = COMMAND_VERB.exec(text);
  if (!verb) return false;
  const before = text.slice(0, verb.index).trim().split(/\s+/).filter(Boolean);
  if (before.some(word => SUBJECTS.has(word) || MODALS.has(word))) return false;
  const rest = text.slice(verb.index + verb[0].length);
  const cut = rest.lastIndexOf(' to ');
  const middle = (cut > 0 ? rest.slice(0, cut) : rest).split(/\s+/).filter(Boolean);
  return !middle.some(word => MODALS.has(word));
}

/** Recognise "send only the flow and the trust rules to T3 Code", even after a false start. */
export function parseSpokenHandoff(text: string): SpokenHandoff | null {
  const t = normalize(text).replace(FILLER, '').replace(POLITE_TAIL, '').trim();
  if (!t || !imperative(t)) return null;
  const whole = WHOLE.exec(t);
  if (whole) return { destination: destinationOf(whole[1]), targets: [] };
  const scoped = SCOPED.exec(t);
  if (scoped) {
    // Drop a false start ("only the bo send only the flow") by keeping what follows the last command verb.
    const raw = scoped[1].replace(/^.*\b(?:send|hand off|handoff|pass|give)\s+(?:(?:only|just)\s+)?/, '')
      .replace(/^(?:off|over)\s+/, '').trim();
    // "hand off to T3" and "hand over to Codex" name the whole board, not a target called "off" or "over".
    if (!raw || /^(?:off|over)$/.test(raw)) return { destination: destinationOf(scoped[2]), targets: [] };
    const targets = raw.split(/\s*(?:,|\band\b|\bplus\b|\balong with\b)\s*/).map(part => part.replace(/^(?:the|my|our)\s+/, '').trim())
      .filter(part => part && !/^(?:the )?(?:board|this|it|that|off|over)$/.test(part));
    return { destination: destinationOf(scoped[2]), targets };
  }
  return null;
}

function stems(text: string): string[] {
  return normalize(text).split(' ').filter(word => word && !STOP.has(word) && !GENERIC.has(word))
    .map(word => word.length > 4 ? word.replace(/(?:ing|ed)$/, '') : word)
    .map(word => word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word)
    .map(word => /([b-df-hj-np-tv-z])\1$/.test(word) ? word.slice(0, -1) : word)
    .map(word => word.slice(0, 5));
}

function live(item: Item) {
  return item.status !== 'rejected' && item.status !== 'superseded' && !['ink', 'arrow'].includes(item.kind);
}

function matchWords(pool: Item[], spoken: Set<string>): string[] {
  const ids: string[] = [];
  for (const item of pool) {
    const words = stems(item.text);
    if (words.length >= 2 && words.filter(word => spoken.has(word)).length / words.length >= 0.6) ids.push(item.id);
  }
  return ids;
}

/** A short utterance that names a flow without listing any of its steps, e.g. "Now the game day flow." */
function headingOnly(text: string): boolean {
  return CHAIN.test(normalize(text)) && stems(text).length <= 4;
}

/** Flow chains (sequence-linked groups of cards) in board order, so the first one starts nearest the heading. */
function flowChains(board: Board, pool: Item[]): Item[][] {
  const liveIds = new Set(pool.map(item => item.id));
  const adjacency = new Map<string, string[]>();
  for (const edge of board.edges) {
    const label = (edge.label ?? '').trim();
    if (label && !FLOW_EDGE.test(label)) continue;
    if (!liveIds.has(edge.from) || !liveIds.has(edge.to)) continue;
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    if (!adjacency.has(edge.to)) adjacency.set(edge.to, []);
    adjacency.get(edge.from)!.push(edge.to);
    adjacency.get(edge.to)!.push(edge.from);
  }
  const byId = new Map(pool.map(item => [item.id, item]));
  const seen = new Set<string>();
  const chains: Item[][] = [];
  for (const item of pool) {
    if (seen.has(item.id) || !adjacency.has(item.id)) continue;
    const queue = [item.id];
    seen.add(item.id);
    const chain: Item[] = [];
    while (queue.length) {
      const id = queue.shift()!;
      chain.push(byId.get(id)!);
      for (const other of adjacency.get(id) ?? []) {
        if (!seen.has(other)) {
          seen.add(other);
          queue.push(other);
        }
      }
    }
    chains.push(chain);
  }
  return chains;
}

function nearestChain(board: Board, pool: Item[], spoken: Set<string>): string[] {
  const chains = flowChains(board, pool);
  if (!chains.length) return [];
  let best: Item[] | null = null;
  let bestScore = 0;
  for (const chain of chains) {
    const score = chain.filter(item => stems(item.text).some(word => spoken.has(word))).length;
    if (score > bestScore) {
      bestScore = score;
      best = chain;
    }
  }
  return (best ?? chains[0]).map(item => item.id);
}

/**
 * Map one spoken target ("borrowing flow", "trust rules") to board items: named groups, matching items and, for flows,
 * their linked steps. When no card carries the name ("the hand back flow" whose steps never say "hand back"), fall back
 * to the latest sentence in `said` that used the name and take the cards built from that sentence.
 */
export function resolveSpokenTarget(board: Board, phrase: string, said: string[] = []): string[] {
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
  // Unlabeled links usually join a heading to its first step, so they count as part of a flow.
  const flowEdges = board.edges.filter(edge => !(edge.label ?? '').trim() || FLOW_EDGE.test((edge.label ?? '').trim()));
  const linked = new Set((chain && flowEdges.length ? flowEdges : board.edges).flatMap(edge => [edge.from, edge.to]));
  const pool = chain && items.some(item => linked.has(item.id)) ? items.filter(item => linked.has(item.id)) : items;
  let best = 0;
  const scored = pool.map(item => {
    const words = new Set(stems(item.text));
    const score = wanted.filter(word => words.has(word)).length;
    best = Math.max(best, score);
    return { item, score };
  });
  if (best > 0) for (const { item, score } of scored) if (score === best) ids.add(item.id);
  if (!ids.size) {
    const lines = [...said];
    let found = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      const text = lines[i];
      if (!parseSpokenHandoff(text) && wanted.every(word => stems(text).includes(word))) {
        found = i;
        break;
      }
    }
    const spoken = new Set<string>(found >= 0 ? stems(lines[found]) : []);
    // "Now the game day flow." can be its own utterance: take the steps from the utterances that follow it.
    const after = new Set<string>();
    if (found >= 0 && headingOnly(lines[found])) {
      for (let i = found + 1; i < lines.length; i++) {
        const line = lines[i];
        if (parseSpokenHandoff(line) || headingOnly(line)) break;
        for (const word of stems(line)) after.add(word);
        if (matchWords(pool, after).length) break;
      }
    }
    if (after.size) {
      for (const id of matchWords(pool, after)) ids.add(id);
      if (!ids.size) for (const id of nearestChain(board, pool, after)) ids.add(id);
    } else {
      for (const id of matchWords(pool, spoken)) ids.add(id);
    }
  }
  if (chain && ids.size) {
    const liveIds = new Set(items.map(item => item.id));
    const queue = [...ids];
    while (queue.length) {
      const id = queue.shift()!;
      for (const edge of board.edges) {
        const other = edge.from === id ? edge.to : edge.to === id ? edge.from : '';
        if (!other || !liveIds.has(other) || ids.has(other)) continue;
        const label = (edge.label ?? '').trim();
        if (!label || FLOW_EDGE.test(label)) {
          ids.add(other);
          queue.push(other);
        } else if (RULE_EDGE.test(label)) {
          ids.add(other); // attach the rule, but don't walk on from it
        }
      }
    }
  }
  return [...ids];
}

export function resolveSpokenScope(board: Board, targets: string[], said: string[] = []) {
  const ids = new Set<string>();
  const missing: string[] = [];
  for (const target of targets) {
    const found = resolveSpokenTarget(board, target, said);
    if (!found.length) missing.push(target);
    for (const id of found) ids.add(id);
  }
  return { ids: [...ids], missing };
}

/** Group ids made by uid('group') or plain g1 / uuid keys carry no name and get a numbered label instead. */
export function isGenericGroupKey(key: string): boolean {
  return /^g\d+(?:-\d+)?$/i.test(key)
    || /^group(?:-|$)/i.test(key)
    || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key);
}

const STOP_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'with', 'on', 'in', 'at', 'by', 'from', 'is', 'are', 'it', 'this', 'that', 'my']);

function nameWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

export function matchNamedItems(items: Item[], name: string): Item[] {
  const phrase = nameWords(name).join(' ');
  if (!phrase) return [];
  const wanted = nameWords(name).filter((w) => !STOP_WORDS.has(w));
  const scored: { item: Item; score: number }[] = [];
  for (const item of items) {
    if (item.status === 'rejected') continue;
    const words = nameWords(item.text);
    const itemPhrase = words.join(' ');
    if (!itemPhrase) continue;
    if (itemPhrase === phrase) {
      scored.push({ item, score: 3 });
      continue;
    }
    if (itemPhrase.includes(phrase) || phrase.includes(itemPhrase)) {
      scored.push({ item, score: 2 });
      continue;
    }
    if (wanted.length) {
      const pool = new Set(words);
      const hit = wanted.filter((w) => pool.has(w)).length / wanted.length;
      if (hit >= 0.5) scored.push({ item, score: hit });
    }
  }
  if (scored.length === 0) return [];
  const max = Math.max(...scored.map((entry) => entry.score));
  return scored.filter((entry) => entry.score === max).map((entry) => entry.item);
}

function handoffDestinationIn(text: string): SpokenDestination | undefined {
  if (/\bcursor\b/.test(text)) return 'cursor';
  if (/\bclaude\b/.test(text)) return 'claude-code';
  if (/\bt\s?3\b/.test(text)) return 't3';
  if (/\bcodex\b/.test(text)) return 'codex';
  return undefined;
}

// A bare handoff command ("hand off", "send this") or the review opener; any destination must be a known agent.
const HANDOFF_CMD_RE = new RegExp(
  `^(?:hand ?off(?: (?:this|it|that|the|this board|the board)(?: board)?)?|hand (?:this|it|that|this board|the board) off|send (?:this|it|that|this board|the board)(?: off)?|send to ${AGENT_NAME}|open (?:the )?(?:existing )?(?:handoff|hand off|handoff review|review))(?: (?:off |over )?to ${AGENT_NAME})?$`,
);

/**
 * Recognise a spoken or typed local command. `items` is the visible board: "go to X" only zooms when exactly one
 * card is named X, so ordinary sentences like "go to the market" are captured as thoughts instead.
 */
export function detectLocalCommand(text: string, items: Item[] = []): CommandMatch | null {
  const spoken = parseSpokenHandoff(text);
  if (spoken) return { command: 'handoff', destination: spoken.destination, target: spoken.targets.join('\u001f') || undefined };
  if (wantsCleanup(text.trim().replace(/[.!?,;:]+$/, '').replace(/,\s*/g, ' '))) return { command: 'cleanup' };
  const t = text
    .toLowerCase()
    .replace(/[.!?,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:wait|no|actually|sorry|um|uh|ok|okay)[,\s]+)+/g, '')
    .trim();
  if (!t) return null;
  if (
    /^(undo|undo that|undo this|go back|step back|revert that|take that back|scratch that|scratch this|scratch it)$/.test(
      t,
    )
  ) {
    return { command: 'undo' };
  }
  if (/^(redo|redo that|redo this)$/.test(t)) return { command: 'redo' };
  if (
    /^(stop|stop listening|stop the mic|stop mic|mute|mute the mic|mute microphone|mute the microphone|turn off the mic|turn off the microphone|stop voice|pause listening|be quiet|quiet)$/.test(
      t,
    )
  ) {
    return { command: 'mute' };
  }
  if (
    /^(?:please\s+)?(?:ask(?: (?:them|him|her|it|the agent|an agent|the ai))? for a plan|request a plan|plan only)(?: only)?(?:\s+to\s+.+)?$/.test(
      t,
    )
  ) {
    return { command: 'handoff', destination: handoffDestinationIn(t) };
  }
  const normalized = t.replace(/\b(this|that) thing\b/, '$1').replace(/\bt[ -]three\b/, 't3').replace(/\bcloud code\b/, 'claude');
  if (HANDOFF_CMD_RE.test(normalized)) return { command: 'handoff', destination: handoffDestinationIn(normalized) };
  if (/^(reset zoom|actual size|zoom to 100|zoom to 100 percent|100 percent)$/.test(t)) {
    return { command: 'zoom-reset' };
  }
  if (/^(fit board|fit to screen|fit the board|fit|recenter|center the board|show the whole board)$/.test(t)) {
    return { command: 'fit' };
  }
  if (/^(zoom in|zoom closer)$/.test(t)) return { command: 'zoom-in' };
  if (/^(zoom out|zoom further)$/.test(t)) return { command: 'zoom-out' };
  const zoomTo = /^(?:zoom (?:in )?(?:to|into|on)|focus on|center on|go to|take me to)\s+(.+)$/.exec(t);
  if (zoomTo) {
    const target = zoomTo[1].replace(/^(?:the|a|an)\s+/, '').trim();
    if (target && !/^(?:fit|board|the board|100|100 percent)$/.test(target) && matchNamedItems(items, target).length === 1) {
      return { command: 'zoom-to', target };
    }
    return null;
  }
  if (/^(select all|select everything)$/.test(t)) return { command: 'select-all' };
  if (/^(deselect|deselect all|clear selection|cancel selection|select nothing)$/.test(t)) {
    return { command: 'deselect' };
  }
  if (
    /^(delete|delete that|delete this|delete selected|delete the selection|delete selection|remove selected|remove that|remove this|trash that)$/.test(
      t,
    )
  ) {
    return { command: 'delete' };
  }
  return null;
}
