import type { Board, Item } from './model.ts';
import { fieldList, unresolvedChoice } from './concepts.ts';
import { settleLayout } from './spatialLayout.ts';
import { tidyBoard } from './tidyBoard.ts';
import { retired } from './workingBoard.ts';

export const captureStyles = ['adaptive', 'outline', 'diagram'] as const;
export type CaptureStyle = typeof captureStyles[number];

export function readCaptureStyle(value: unknown): CaptureStyle {
  return value === 'outline' || value === 'diagram' ? value : 'adaptive';
}

export function captureText(text: string) {
  if (unfinishedThought(text)) return '';
  return text.replace(/(?:^|(?<=[.!?;])\s+)(?:oh,? )?(?:what|how) about ([^.!?;,]{1,64})[?,]\s*(?:nah|no|actually),?\s*(?:skip|forget|ignore) (?:\1|that|it)(?: for now)?[.!?]*(?=\s|$)/gi, ' ').trim();
}

export function unfinishedThought(text: string) {
  if (unresolvedChoice(text)) return true;
  const words = text.trim().toLowerCase().replace(/[.,;:!?-]+/g, ' ').trim().replace(/\s+/g, ' ');
  return /^(?:(?:yeah|okay|ok|well|so|right|um+|uh+|hmm+) )*(?:actually|um+|uh+|hmm+|let me think|(?:maybe )?(?:i|we|you) (?:can|could|should|might|want to|need to)(?: also| just)?)$/.test(words);
}

export function isStructuredRequest(text: string) {
  return /^(?:(?:please|just|can you|could you|would you|let's) )*(?:draw|sketch|diagram|wireframe|map|compare|design|visualize|connect|link|group|ungroup|regroup|arrange|move|resize|restyle|recolor|redraw|tidy|turn (?:this|these|the)|(?:add|make|show|create|build|generate) (?:me )?(?:(?:a|an|the|new|simple) )?(?:card|note|screen|flow|diagram|wireframe|chart|table|architecture|map|mind map|sketch|timeline|roadmap|user flow|user journey))\b|->|=>/i.test(text);
}

// Layout words only count as a request when the speaker is commanding the board, not when the words merely appear
// in a sentence ("Users can move saved cards between wallets", "Smaller shops need saved cards", "pick a color for").
const LAYOUT_LEAD = "(?:^|[.!?;]\\s+)(?:(?:okay|ok|alright|all right|right|yeah|so|and|then|now|please|just|also|actually|wait|hey|well|um+|uh+|hmm+|can you|could you|would you|will you|let['’]s|let us)[,;:]?\\s+)*";
const LAYOUT_COMMAND = new RegExp([
  // "move the cards to the right", "align these", "resize the header", "rearrange the board"
  `${LAYOUT_LEAD}(?:move|resize|rearrange|realign|align|reorder|restyle|recolour|recolor|reposition|redraw|tidy)\\b`,
  // "make it bigger", "make the cards smaller", "make it look like a dashboard"
  `${LAYOUT_LEAD}(?:make|render|turn|scale|grow|shrink)\\b[^.!?]*\\b(?:larger|bigger|smaller|wider|taller|look like|colou?r|layout|size)\\b`,
  // "change the color of the header", "set the layout", "update the style"
  `${LAYOUT_LEAD}(?:change|set|switch|update|use|apply|redo|fix)\\b[^.!?]*\\b(?:colou?r|layout|size|look like|style)\\b`,
  // "color these red", "colour the cards blue"
  `${LAYOUT_LEAD}(?:color|colour)\\s+(?:it|this|that|these|those|them|the\\b|all\\b|everything\\b)`,
].join("|"), "i");

export function requestsLayout(text: string) {
  return isStructuredRequest(text) || LAYOUT_COMMAND.test(text);
}

function canFormat(item: Item) {
  return !item.imageId && !item.visual?.paths?.length &&
    (!item.visual || ['card', 'note', 'person'].includes(item.visual.shape)) &&
    !['ink', 'arrow', 'image', 'ellipse'].includes(item.kind);
}

function normalized(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export function noteDetails(item: Item) {
  const details: string[] = [];
  if (!item.visual?.lines?.length) return details;
  let seen = ` ${normalized(item.text)} `;
  for (const line of item.visual.lines) {
    const key = normalized(line);
    if (!line.trim() || (key && seen.includes(` ${key} `))) continue;
    details.push(line);
    seen += key + ' ';
  }
  return details;
}

export function noteLabel(item: Item) {
  if (!item.presentation) return item.text;
  const list = item.kind === 'feature' && !item.visual?.lines?.length && fieldList(item.text);
  if (list) return [list.subject, ...list.fields].join('\n');
  if (item.presentation === 'loose') return item.text;
  return [item.text, ...noteDetails(item)].join('\n');
}

function formatItems(board: Board, targets: Item[], presentation: NonNullable<Item['presentation']>, anchor?: Item) {
  if (!targets.length) return board;
  const ids = new Set(targets.map(item => item.id));
  const fixed = board.items.filter(item => !ids.has(item.id));
  const horizontal = presentation === 'diagram';
  const diagram = horizontal && targets.length > 3;
  fixed.sort((a, b) => horizontal ? a.x - b.x : a.y - b.y);
  const first = targets[0];
  const loose = presentation === 'loose';
  const links = new Set(board.edges.map(edge => JSON.stringify([edge.from, edge.to])));
  const origin = fixed.find(item => item.presentation === presentation && !retired(item)) ?? anchor ?? first;
  let x = anchor?.x ?? first.x;
  let y = anchor ? anchor.y + anchor.h + (loose ? 20 : 6) : first.y;
  const formatted = new Map<string, Item>();
  const sizes = targets.map(item => {
    const label = noteLabel({ ...item, presentation });
    const heading = loose && item.kind === 'goal' && item.status === 'accepted';
    const w = horizontal ? 220 : heading ? 360 : loose ? Math.min(336, Math.max(160, label.length * 11 + 48)) : 320;
    const chars = Math.max(1, Math.floor((w - 42) / (heading ? 16 : 11)));
    const lines = label.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / chars)), 0);
    const h = horizontal ? Math.max(96, lines * 23 + 28) : Math.max(48, lines * (heading ? 38 : loose ? 26 : 23) + 20);
    return { item, w, h };
  });
  for (const [index, { item, w, h }] of sizes.entries()) {
    const previous = sizes[index - 1]?.item;
    const limit = loose ? 640 : 880;
    let reserve = 0;
    if (loose) {
      let run = previous?.kind !== item.kind;
      let height = 0;
      for (const sibling of sizes.slice(index + 1, index + 4)) {
        height += sibling.h + 20;
        if (h + height > limit) break;
        run = run && sibling.item.kind === item.kind;
        if (run || links.has(JSON.stringify([item.id, sibling.item.id]))) reserve = height;
      }
    }
    for (let column = 0; ; column++) {
      for (const other of fixed) {
        if (x >= other.x + other.w + 12 || x + w + 12 <= other.x ||
            y >= other.y + other.h + 12 || y + h + 12 <= other.y) continue;
        if (horizontal) x = other.x + other.w + 56;
        else y = other.y + other.h + 16;
      }
      if (horizontal || column >= 12 || y <= origin.y || y + h + reserve <= origin.y + Math.max(limit, h)) break;
      x += loose ? 416 : 376;
      y = origin.y;
    }
    formatted.set(item.id, { ...item, presentation, x, y, w, h });
    if (horizontal) x += w + 72;
    else y += h + (loose ? 20 : 6);
  }
  if (diagram) {
    const layout = tidyBoard({ items: [...formatted.values()], edges: board.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to)) });
    const offset = fixed.reduce((right, item) => Math.max(right, item.x + item.w + 72), first.x);
    for (const item of layout.items) formatted.set(item.id, { ...item, x: offset + item.x, y: first.y + item.y });
  }
  return { ...board, items: board.items.map(item => formatted.get(item.id) ?? item) };
}

export function recomposeNotes(board: Board, style: CaptureStyle) {
  const targets = board.items.filter(item => !retired(item) && canFormat(item) &&
    !item.group && !item.frames?.length && !item.enclosure && item.text.trim() &&
    item.kind !== 'text' && (item.kind !== 'card' || item.presentation));
  if (!targets.length) return board;
  if (style === 'adaptive') {
    const goal = targets.findIndex(item => item.kind === 'goal' && item.status === 'accepted');
    if (goal > 0) {
      const [heading] = targets.splice(goal, 1);
      targets.unshift({ ...heading, x: targets[0].x, y: targets[0].y });
    }
  }
  const live = { ...board, items: board.items.filter(item => !retired(item)) };
  const result = formatItems(live, targets, style === 'adaptive' ? 'loose' : style);
  const placed = new Map(result.items.map(item => [item.id, item]));
  const left = Math.min(...result.items.map(item => item.x));
  let y = Math.min(...result.items.map(item => item.y));
  const items = board.items.map(item => {
    const current = placed.get(item.id);
    if (current) return current;
    const archived = { ...item, x: left - item.w - 96, y };
    y += item.h + 24;
    return archived;
  });
  return { ...board, items };
}

const SEQUENCE_LABEL = /^(?:then|next|after(?:wards)?|followed by|leads? to|goes to|continues to|->|\u2192)$/i;
const RULE_LABEL = /^(?:applies to|constrains|limits|governs|rule for|required (?:for|by)|requires|blocks|guards)$/i;
const FLOW_GAP = 72;
const STACK_GAP = 24;

function topicWords(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [])
    .filter(word => !['that', 'this', 'with', 'have', 'they', 'their', 'from', 'when', 'what', 'then', 'only', 'ever', 'always', 'never', 'every', 'each', 'nothing'].includes(word))
    .map(word => word.slice(0, 5)));
}

function stepSize(item: Item) {
  const label = noteLabel({ ...item, presentation: 'diagram' });
  const lines = label.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 16)), 0);
  return { w: 220, h: Math.max(96, lines * 23 + 28) };
}

function clash(rect: { x: number; y: number; w: number; h: number }, other: Item) {
  return rect.x < other.x + other.w + 12 && other.x < rect.x + rect.w + 12 &&
    rect.y < other.y + other.h + 12 && other.y < rect.y + rect.h + 12;
}

/**
 * Put new notes beside what they belong to: a next step to the right of the step before it, an inserted step
 * between its neighbours (pushing the rest of the flow right), a rule under the step it governs, and a related
 * note under the note it shares a topic with. Notes without a relation keep their reading-order slot.
 */
export function placeLinked(board: Board, freshIds: Set<string>): Board {
  if (!freshIds.size) return board;
  const items = board.items.map(item => ({ ...item }));
  const byId = new Map(items.map(item => [item.id, item]));
  const live = (item: Item | undefined): item is Item => !!item && !retired(item);
  const placed = new Set(items.filter(item => live(item) && !freshIds.has(item.id)).map(item => item.id));
  const sequence = (edge: Board['edges'][number]) => SEQUENCE_LABEL.test((edge.label ?? '').trim());
  const flowIds = new Set<string>();
  for (const edge of board.edges) {
    if (!sequence(edge) || !(freshIds.has(edge.from) || freshIds.has(edge.to))) continue;
    for (const id of [edge.from, edge.to]) {
      const item = byId.get(id);
      if (live(item) && canFormat(item) && item.kind !== 'constraint' && item.presentation !== 'outline') flowIds.add(id);
    }
  }
  for (const id of flowIds) {
    const item = byId.get(id)!;
    if (item.presentation === 'diagram') continue;
    Object.assign(item, { presentation: 'diagram' as const }, stepSize(item));
  }
  const free = (item: Item, x: number, y: number) => {
    let top = y;
    for (let guard = 0; guard < 200; guard++) {
      const rect = { x, y: top, w: item.w, h: item.h };
      const hit = items.find(other => other !== item && live(other) && placed.has(other.id) && clash(rect, other));
      if (!hit) return { x, y: top };
      top = hit.y + hit.h + STACK_GAP;
    }
    return { x, y: top };
  };
  const shiftDownstream = (start: Item, by: number) => {
    const queue = [start];
    const seen = new Set<string>();
    while (queue.length) {
      const current = queue.shift()!;
      if (seen.has(current.id)) continue;
      seen.add(current.id);
      current.x += by;
      for (const edge of board.edges) {
        if (edge.from !== current.id || !sequence(edge)) continue;
        const next = byId.get(edge.to);
        if (live(next) && placed.has(next.id) && next.x >= start.x - by - 1 && !seen.has(next.id)) queue.push(next);
      }
    }
  };
  const fresh = items.filter(item => freshIds.has(item.id) && live(item));
  for (let pass = 0; pass < fresh.length; pass++) {
    let progress = false;
    for (const item of fresh) {
      if (placed.has(item.id)) continue;
      const incoming = board.edges.find(edge => edge.to === item.id && placed.has(edge.from) && sequence(edge));
      const outgoing = board.edges.find(edge => edge.from === item.id && placed.has(edge.to));
      const rule = board.edges.find(edge => (edge.from === item.id || edge.to === item.id) &&
        placed.has(edge.from === item.id ? edge.to : edge.from) && (item.kind === 'constraint' || RULE_LABEL.test((edge.label ?? '').trim())));
      let spot: { x: number; y: number } | undefined;
      if (rule) {
        const target = byId.get(rule.from === item.id ? rule.to : rule.from)!;
        spot = free(item, target.x, target.y + target.h + STACK_GAP + 8);
      } else if (incoming) {
        const before = byId.get(incoming.from)!;
        const after = outgoing && sequence(outgoing) ? byId.get(outgoing.to) : undefined;
        const x = before.x + before.w + FLOW_GAP;
        if (after && after.x >= before.x + before.w) {
          const room = after.x - (before.x + before.w) - FLOW_GAP;
          if (room < item.w + FLOW_GAP) shiftDownstream(after, item.w + FLOW_GAP - Math.max(0, room - FLOW_GAP));
        }
        spot = free(item, x, before.y + (before.h - item.h) / 2);
      } else if (outgoing && sequence(outgoing)) {
        const next = byId.get(outgoing.to)!;
        spot = free(item, next.x - item.w - FLOW_GAP, next.y);
      } else {
        const neighbour = board.edges.map(edge => edge.from === item.id ? edge.to : edge.to === item.id ? edge.from : '')
          .map(id => byId.get(id)).find(other => live(other) && placed.has(other.id));
        if (neighbour) spot = free(item, neighbour.x, neighbour.y + neighbour.h + STACK_GAP);
      }
      if (!spot) continue;
      item.x = Math.round(spot.x);
      item.y = Math.round(spot.y);
      placed.add(item.id);
      progress = true;
    }
    if (!progress) break;
  }
  for (const item of fresh) {
    if (placed.has(item.id)) continue;
    const words = topicWords(item.text);
    let best: Item | undefined;
    let score = 1;
    for (const other of items) {
      if (!placed.has(other.id) || !live(other) || (other.kind === 'goal' && other.status === 'accepted')) continue;
      const overlap = [...topicWords(other.text)].filter(word => words.has(word)).length;
      if (overlap > score) {
        best = other;
        score = overlap;
      }
    }
    const spot = best ? free(item, best.x, best.y + best.h + STACK_GAP) : free(item, item.x, item.y);
    item.x = Math.round(spot.x);
    item.y = Math.round(spot.y);
    placed.add(item.id);
  }
  return { ...board, items };
}

/** A spoken "group these" should look grouped: gather new or changed groups into one column in clear space. */
export function gatherGroups(before: Board, after: Board): Board {
  const prior = new Map(before.items.map(item => [item.id, item.group]));
  const changed = new Set<string>();
  for (const item of after.items) {
    if (item.group && !retired(item) && prior.get(item.id) !== item.group) changed.add(item.group);
  }
  if (!changed.size) return after;
  let items = after.items.map(item => ({ ...item }));
  for (const group of changed) {
    const chained = new Set(after.edges.filter(edge => SEQUENCE_LABEL.test((edge.label ?? '').trim())).flatMap(edge => [edge.from, edge.to]));
    const members = items.filter(item => item.group === group && !retired(item) && !chained.has(item.id))
      .sort((a, b) => a.y - b.y || a.x - b.x);
    if (members.length < 2) continue;
    const ids = new Set(members.map(item => item.id));
    const others = items.filter(item => !ids.has(item.id) && !retired(item));
    const width = Math.max(...members.map(item => item.w));
    const height = members.reduce((sum, item) => sum + item.h + STACK_GAP, -STACK_GAP);
    const blocked = (x: number, y: number) => others.some(other => clash({ x, y, w: width, h: height }, other));
    const left = Math.min(...members.map(item => item.x));
    let x = left;
    let y = members[0].y;
    for (let guard = 0; guard < 200 && blocked(x, y); guard++) {
      const hit = others.filter(other => clash({ x, y, w: width, h: height }, other));
      y = Math.max(...hit.map(other => other.y + other.h)) + STACK_GAP + 8;
    }
    if (blocked(x, y)) {
      x = Math.max(...others.map(other => other.x + other.w)) + 120;
      y = members[0].y;
    }
    let top = y + 28;
    const placed = new Map<string, { x: number; y: number }>();
    for (const member of members) {
      placed.set(member.id, { x, y: top });
      top += member.h + STACK_GAP;
    }
    items = items.map(item => placed.has(item.id) ? { ...item, ...placed.get(item.id) } : item);
  }
  return { ...after, items };
}

export function presentCapture(before: Board, after: Board, text: string, style: CaptureStyle, selected: string[]) {
  const structured = requestsLayout(text);
  const originals = new Map(before.items.map(item => [item.id, item]));
  const replaced = after.items.flatMap(item => {
    const prior = originals.get(item.id);
    return retired(item) && prior?.presentation && !retired(prior) ? [prior] : [];
  });
  const items = after.items.map(item => {
    const original = originals.get(item.id);
    if (!original) {
      const prior = replaced.find(old => old.x === item.x && old.y === item.y);
      if (prior && canFormat(item)) return { ...item, presentation: prior.presentation };
    }
    if (!original) return item;
    const keepPosition = !structured && original.presentation && !retired(item) && canFormat(item);
    return {
      ...item,
      ...(keepPosition && { x: original.x, y: original.y, w: original.w, h: original.h }),
      ...(original.presentation && canFormat(item) && !(structured && item.visual && !original.visual) && { presentation: original.presentation }),
      ...(original.emphasis && { emphasis: original.emphasis }),
      ...(original.enclosure && { enclosure: original.enclosure }),
      ...(original.frames && { frames: original.frames }),
      ...(original.imageId && { imageId: original.imageId }),
      ...(original.binding && { binding: original.binding }),
      ...(original.labelPosition && { labelPosition: original.labelPosition }),
    };
  });
  const board = gatherGroups(before, { ...after, items });
  if (structured) return board;
  const additions = items.filter(item => !originals.has(item.id) && !retired(item));
  if (additions.some(item => item.visual && !canFormat(item))) return board;
  if (style === 'diagram') {
    return settleLayout(before, { ...board, items: items.map(item => !originals.has(item.id) && !item.presentation && canFormat(item)
      ? { ...item, presentation: 'diagram' as const } : item) });
  }
  const fresh = additions.filter(item => !item.presentation && canFormat(item) && !item.group && !item.frames?.length);
  const presentation = style === 'outline' ? 'outline' : 'loose';
  const prior = items.filter(item => originals.has(item.id) && !retired(item));
  const anchor = prior.find(item => item.id === selected.at(-1)) ??
    prior.reverse().find(item => item.presentation === presentation);
  const formatted = formatItems(board, fresh, presentation, anchor);
  return placeLinked(formatted, new Set(fresh.map(item => item.id)));
}

function command(text: string) {
  const input = text.toLowerCase().replace(/^(?:(?:can you|could you|please|just) )+/, '').replace(/[.!?]+$/, '');
  if (/^keep (?:the board|everything) loose$/.test(input)) return { action: 'loose notes', target: 'the board' };
  const mark = /^(circle|underline|uncircle|remove emphasis from|remove the underline from) (.+?)(?: together)?$/.exec(input);
  if (mark) return { action: mark[1], target: mark[2] };
  const change = /^(?:show|turn|make|put|draw|convert) (this|these|them|the selection|the selected (?:items|notes)|the board) (?:into |as |in )?(?:a |an )?(list|outline|diagram|flow|loose notes)$/.exec(input);
  if (change) return { action: change[2], target: change[1] };
  const simple = /^(list|outline|diagram) (this|these|them|the selection|the board)$/.exec(input);
  if (simple) return { action: simple[1], target: simple[2] };
  if (/^(?:draw|show) just (?:this|the selected) (?:flow|diagram)$/.test(input)) return { action: 'flow', target: 'this' };
  if (/^keep (?:this|these) loose$/.test(input)) return { action: 'loose notes', target: 'these' };
}

export function presentationCommand(board: Board, text: string, selected: string[]) {
  const request = command(text);
  if (!request) return null;
  const { action, target } = request;
  const live = board.items.filter(item => item.status !== 'rejected' && item.status !== 'superseded' &&
    !['ink', 'arrow'].includes(item.kind));
  let targets: Item[];
  if (target === 'the board') targets = live;
  else if (/^(?:this|these|those|it|that|them|the selection|(?:the )?selected)(?: (?:one|items?|notes?|cards?))?$/.test(target)) {
    targets = selected.length ? live.filter(item => selected.includes(item.id)) : live.length === 1 ? live : [];
  } else {
    const name = target.replace(/^the /, '');
    const exact = live.filter(item => item.text.toLowerCase().replace(/[.!?]+$/, '') === name);
    const matches = exact.length ? exact : live.filter(item => item.text.toLowerCase().includes(name));
    targets = matches.length === 1 ? matches : [];
  }
  if (!targets.length) return { board, detail: 'Select the notes you mean and try again.' };
  if (['list', 'outline', 'loose notes', 'diagram', 'flow'].includes(action)) {
    if (!targets.every(canFormat)) return { board, detail: 'Select plain notes without sketches or embedded details.' };
    const presentation = action === 'loose notes' ? 'loose' : action === 'list' || action === 'outline' ? 'outline' : 'diagram';
    return { board: formatItems(board, targets, presentation), detail: 'Formatted selection' };
  }
  const ids = new Set(targets.map(item => item.id));
  let enclosure: string | undefined;
  if (action === 'circle' && ids.size > 1) {
    const used = new Set(board.items.filter(item => !ids.has(item.id)).map(item => item.enclosure));
    let index = 1;
    while (used.has(`ring-${index}`)) index++;
    enclosure = `ring-${index}`;
  }
  const items = board.items.map((item): Item => {
    if (!ids.has(item.id)) return item;
    if (action === 'underline') return { ...item, emphasis: 'underline' };
    if (action === 'remove the underline from') return item.emphasis === 'underline' ? { ...item, emphasis: undefined } : item;
    if (action === 'uncircle' && item.emphasis === 'underline') return { ...item, enclosure: undefined };
    if (enclosure && item.emphasis === 'underline') return { ...item, enclosure };
    return { ...item, enclosure, emphasis: !enclosure && action === 'circle' ? 'circle' : undefined };
  });
  return { board: { ...board, items }, detail: action === 'circle' || action === 'underline' ? 'Marked on board' : 'Emphasis removed' };
}
