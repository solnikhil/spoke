import type { Board, Item } from './model.ts';
import { fieldList } from './concepts.ts';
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
  const words = text.trim().toLowerCase().replace(/[.,;:!?-]+/g, ' ').trim().replace(/\s+/g, ' ');
  return /^(?:(?:yeah|okay|ok|well|so|right|um+|uh+|hmm+) )*(?:actually|um+|uh+|hmm+|let me think|(?:maybe )?(?:i|we|you) (?:can|could|should|might|want to|need to)(?: also| just)?)$/.test(words);
}

export function isStructuredRequest(text: string) {
  return /^(?:(?:please|just|can you|could you|would you|let's) )*(?:draw|sketch|diagram|wireframe|map|compare|design|visualize|connect|link|group|ungroup|regroup|arrange|move|resize|restyle|recolor|redraw|tidy|turn (?:this|these|the)|(?:add|make|show|create|build|generate) (?:me )?(?:(?:a|an|the|new|simple) )?(?:card|note|screen|flow|diagram|wireframe|chart|table|architecture|map|mind map|sketch|timeline|roadmap|user flow|user journey))\b|->|=>/i.test(text);
}

export function requestsLayout(text: string) {
  return isStructuredRequest(text) ||
    /\b(?:larger|bigger|smaller|wider|taller|resize|colour|color|recolour|move|rearrange|align|reorder|restyle|layout|reposition|redraw|look like)\b/i.test(text);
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
  const board = { ...after, items };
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
  return formatItems(board, fresh, presentation, anchor);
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
