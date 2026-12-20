import type { Board, Item } from './model.ts';
import { paintImage } from './boardImages.ts';
import { noteLabel } from './capture.ts';
import { fieldList } from './concepts.ts';
import {
  APRICOT,
  AQUA,
  CARD,
  INK,
  TENTATIVE,
  ULTRAMARINE,
  accentOf,
  centeredText,
  drawGlyph,
  displayItem,
  drawVisual,
  mixHex,
  rrPath,
  uiFont,
  wrapText,
  strikeLine,
  visualOf,
  withAlpha,
  type Visual,
} from './visual.ts';

export const palette: string[] = [
  '#FFFFFF', '#E9EBEE', '#CAE3FF', '#BDEED8', '#FFF0A4', '#FFD3AD', '#FFC8D6', '#DCD1FF',
  '#2B4CE0', '#12B5A0', '#F0964A', '#E5655C', '#7665D6', '#0C2340', '#586A85', '#F7F9FC',
];

type VItem = Item & { visual?: Visual };
type Paint = { dashed: boolean; cut: boolean; ghost: boolean; accent: string };

function toneOf(color: string | undefined): string {
  const raw = String(color ?? '').trim();
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(raw) ? raw : CARD;
}

function cardShell(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, o: Paint): void {
  c.save();
  rrPath(c, x, y, w, h, r);
  c.fillStyle = fill;
  c.fill();
  c.restore();
  const tent = o.dashed || o.ghost;
  c.save();
  if (tent) c.setLineDash([7, 5]);
  c.strokeStyle = tent ? TENTATIVE : '#303239';
  c.lineWidth = 1.65;
  rrPath(c, x, y, w, h, r);
  c.stroke();
  c.restore();
}

export function labelLayout(c: CanvasRenderingContext2D, item: Item) {
  const loose = item.presentation === 'loose';
  const outline = item.presentation === 'outline';
  const text = !item.presentation && item.kind === 'text';
  const note = !item.presentation && item.kind === 'note';
  const factor = item.presentation ? 1 : item.kind === 'decision' ? .52 : item.kind === 'ellipse' ? .7 : 1;
  const inset = outline || loose ? 21 : text ? 5 : 10;
  const width = Math.max(14, item.w * factor - inset * 2);
  const heading = loose && item.kind === 'goal' && item.status === 'accepted';
  const weight = heading || (item.kind === 'decision' && item.presentation) ? 700 : note || text || loose ? 500 : 530;
  let px = heading ? 30 : loose ? (item.kind === 'decision' ? 22 : 20) : text ? 20 : note ? 19 : 18;
  let lines = wrapText(c, item.text, width, px, weight, Infinity);
  const padY = outline || loose ? 7 : inset;
  while (!text && px > (note ? 10 : 12) && lines.length * px * 1.24 > item.h * factor - padY * 2) {
    lines = wrapText(c, item.text, width, --px, weight, Infinity);
  }
  const height = lines.length * px * 1.24;
  const content = Math.min(width, lines.reduce((w, line) => Math.max(w, c.measureText(line).width), 12));
  const rangeX = (width - content) / 2;
  const rangeY = Math.max(0, (item.h * factor - inset * 2 - height) / 2);
  const dx = (item.labelPosition?.x ?? 0) * rangeX;
  const dy = (item.labelPosition?.y ?? 0) * rangeY;
  return { width, height, content, rangeX, rangeY, dx, dy, px, weight, lines, minHeight: Math.ceil((height + padY * 2) / factor) };
}

function label(c: CanvasRenderingContext2D, item: Item, cut: boolean, color = INK, subject?: string) {
  if (!item.text) return;
  const layout = labelLayout(c, item);
  c.save();
  c.fillStyle = color;
  const left = item.presentation === 'outline' || item.presentation === 'loose';
  c.textAlign = left ? 'left' : 'center';
  c.textBaseline = 'middle';
  const x = left ? item.x - layout.width / 2 : item.x + layout.dx;
  let y = item.y + layout.dy - layout.height / 2 + layout.px * .66;
  const titleLines = subject ? wrapText(c, subject, layout.width, layout.px, layout.weight, Infinity).length : 0;
  for (const [index, line] of layout.lines.entries()) {
    if (subject) {
      const title = index < titleLines;
      c.font = uiFont(layout.px, title ? 700 : layout.weight);
      c.fillStyle = title || color !== INK ? color : '#464b56';
    }
    c.fillText(line, x, y);
    if (cut) {
      const length = c.measureText(line).width;
      strikeLine(c, left ? x + length / 2 : x, y, length, color, layout.px);
    }
    y += layout.px * 1.24;
  }
  c.restore();
}

function drawCard(c: CanvasRenderingContext2D, n: Item, o: Paint): void {
  const x = n.x - n.w / 2;
  const y = n.y - n.h / 2;
  const r = Math.min(8, n.h * 0.14);
  cardShell(c, x, y, n.w, n.h, r, toneOf(n.color), o);
  label(c, n, o.cut);
}

function drawActor(c: CanvasRenderingContext2D, n: Item, o: Paint): void {
  const x = n.x - n.w / 2;
  const y = n.y - n.h / 2;
  const r = Math.min(20, n.h * 0.24);
  cardShell(c, x, y, n.w, n.h, r, toneOf(n.color), o);
  const icon = n.w >= 130;
  let shift = 0;
  if (icon) {
    const d = Math.min(34, n.h - 24);
    const ax = x + 14 + d / 2;
    c.beginPath();
    c.arc(ax, n.y, d / 2, 0, 6.2832);
    c.fillStyle = mixHex(CARD, o.accent, 0.13);
    c.fill();
    drawGlyph(c, 'user', ax, n.y, d * 0.6, o.accent, 2);
    shift = (d + 12) / 2;
  }
  centeredText(c, n.text, n.x + shift, n.y, n.w - (icon ? 78 : 28), n.h - 22, 24, 12, 600, INK, o.cut, 1.14);
}

function drawQuestion(c: CanvasRenderingContext2D, n: Item, o: Paint): void {
  const x = n.x - n.w / 2;
  const y = n.y - n.h / 2;
  const r = Math.min(16, n.h * 0.2);
  cardShell(c, x, y, n.w, n.h, r, toneOf(n.color), o);
  const by = y + 22;
  c.beginPath();
  c.arc(n.x, by, 13, 0, 6.2832);
  c.fillStyle = mixHex(CARD, o.accent, 0.12);
  c.fill();
  c.strokeStyle = o.accent;
  c.lineWidth = 1.7;
  c.stroke();
  c.font = uiFont(15, 700);
  c.fillStyle = o.accent;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText('?', n.x, by + 1);
  c.textAlign = 'left';
  centeredText(c, n.text, n.x, n.y + 12, n.w - 30, n.h - 48, 24, 12, 600, INK, o.cut, 1.14);
}

function drawConstraint(c: CanvasRenderingContext2D, n: Item, o: Paint): void {
  const x = n.x - n.w / 2;
  const y = n.y - n.h / 2;
  const r = Math.min(14, n.h * 0.2);
  cardShell(c, x, y, n.w, n.h, r, toneOf(n.color), o);
  c.save();
  c.setLineDash([4, 4]);
  c.strokeStyle = withAlpha(o.accent, 0.45);
  c.lineWidth = 1.2;
  rrPath(c, x + 5, y + 5, n.w - 10, n.h - 10, Math.max(2, r - 4));
  c.stroke();
  c.restore();
  const pad = Math.min(14, n.w * 0.07);
  rrPath(c, x + pad + 2, y + pad + 2, 22, 22, 7);
  c.fillStyle = mixHex(CARD, o.accent, 0.13);
  c.fill();
  drawGlyph(c, 'lock', x + pad + 13, y + pad + 13, 13, o.accent, 1.8);
  centeredText(c, n.text, n.x + 6, n.y + 5, n.w - 56, n.h - 32, 24, 12, 600, INK, o.cut, 1.14);
}

function drawDecision(c: CanvasRenderingContext2D, n: Item, o: Paint): void {
  const x = n.x - n.w / 2;
  const y = n.y - n.h / 2;
  const k = 0;
  const path = (): void => {
    c.beginPath();
    c.moveTo(n.x, y + k);
    c.lineTo(x + n.w - k, n.y);
    c.lineTo(n.x, y + n.h - k);
    c.lineTo(x + k, n.y);
    c.closePath();
  };
  c.save();
  path();
  c.fillStyle = toneOf(n.color);
  c.fill();
  c.restore();
  const tent = o.dashed || o.ghost;
  c.save();
  if (tent) c.setLineDash([7, 5]);
  c.strokeStyle = tent ? TENTATIVE : '#303239';
  c.lineWidth = 1.7;
  c.lineJoin = 'round';
  path();
  c.stroke();
  c.restore();
  label(c, n, o.cut);
}

function drawNote(c: CanvasRenderingContext2D, n: Item, o: Paint): void {
  const fill = toneOf(n.color);
  c.save();
  c.shadowColor = 'rgba(30,30,30,.14)';
  c.shadowBlur = 5;
  c.shadowOffsetY = 2;
  c.fillStyle = Number.parseInt(fill.slice(1, 3), 16) < 175 || Number.parseInt(fill.slice(3, 5), 16) < 175
    ? mixHex(CARD, fill, .32) : fill;
  rrPath(c, n.x - n.w / 2, n.y - n.h / 2, n.w, n.h, 2);
  c.fill();
  c.restore();
  if (o.ghost || o.dashed) {
    c.setLineDash([6, 4]);
    c.strokeStyle = TENTATIVE;
    c.stroke();
  }
  label(c, n, o.cut);
}

export function inkPath(item: Item) {
  const path = new Path2D();
  for (const line of item.visual?.paths ?? []) {
    const x = (i: number) => item.x + line[i] * item.w / 100;
    const y = (i: number) => item.y + line[i] * item.h / 100;
    path.moveTo(x(0), y(1));
    const last = line.length - 2;
    for (let i = 2; i < last; i += 2) {
      path.quadraticCurveTo(x(i), y(i + 1), (x(i) + x(i + 2)) / 2, (y(i + 1) + y(i + 3)) / 2);
    }
    path.lineTo(x(last), y(last + 1));
    if (item.kind === 'arrow') {
      const angle = Math.atan2(y(last + 1) - y(1), x(last) - x(0));
      for (const delta of [-.54, .54]) {
        path.moveTo(x(last), y(last + 1));
        path.lineTo(x(last) - 11 * Math.cos(angle + delta), y(last + 1) - 11 * Math.sin(angle + delta));
      }
    }
  }
  return path;
}

function openDot(c: CanvasRenderingContext2D, n: Item): void {
  const ox = n.x + n.w / 2 - 9;
  const oy = n.y - n.h / 2 + 9;
  c.beginPath();
  c.arc(ox, oy, 7.5, 0, 6.2832);
  c.fillStyle = CARD;
  c.fill();
  c.beginPath();
  c.arc(ox, oy, 4.6, 0, 6.2832);
  c.fillStyle = APRICOT;
  c.fill();
}

export function drawItem(c: CanvasRenderingContext2D, shown: Item, ghost = false, editing = false): void {
  const topLeft = editing ? shown : displayItem(shown);
  const n: Item = { ...topLeft, x: topLeft.x + topLeft.w / 2, y: topLeft.y + topLeft.h / 2 };
  const kind = n.kind || 'card';
  const status = n.status || 'accepted';
  const dim = status === 'deferred' || status === 'rejected' || status === 'superseded';
  const dashed = status === 'proposed' || status === 'draft' || status === 'unclear' || status === 'deferred' || status === 'superseded';
  const cut = status === 'rejected' || status === 'superseded';
  const accent = accentOf(n.color);
  const o: Paint = { dashed, cut, ghost, accent };
  c.save();
  if (dim) c.globalAlpha *= 0.55;
  const v = visualOf(n);
  let boxed = true;
  n.text = editing ? '' : noteLabel(n);
  if (n.imageId) {
    paintImage(c, topLeft);
  } else if (kind === 'ink' || kind === 'arrow') {
    c.lineWidth = kind === 'ink' ? 2.6 : 1.7;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = n.color.toLowerCase() === '#25262b' ? n.color : mixHex(INK, accent, .75);
    c.stroke(inkPath(topLeft));
    boxed = false;
  } else if (n.presentation === 'loose' || n.presentation === 'outline') {
    const pending = status === 'open' || status === 'proposed' || status === 'deferred';
    if (n.presentation === 'outline' || pending) {
      c.fillStyle = pending ? '#98500f' : ULTRAMARINE;
      const left = n.x - n.w / 2 + 6;
      if (pending) {
        c.font = uiFont(15, 700);
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(status === 'deferred' ? '…' : '?', left, n.y);
      } else {
        c.beginPath();
        c.arc(left, n.y, 3, 0, Math.PI * 2);
        c.fill();
      }
    }
    if (!pending && !cut && n.presentation === 'loose' && kind === 'constraint') {
      const box = labelLayout(c, n);
      const width = Math.min(n.w, box.content + 24);
      const height = Math.min(n.h, box.height + 16);
      const left = n.x - n.w / 2;
      const top = n.y + box.dy - height / 2;
      c.beginPath();
      c.roundRect(left - 2, top - 2, width + 6, height + 4, 8);
      c.fillStyle = '#fdf0e6';
      c.fill();
      c.strokeStyle = 'rgba(215,121,57,.35)';
      c.lineWidth = 1;
      c.stroke();
      c.strokeStyle = '#d77939';
      c.lineCap = 'round';
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(n.x - n.w / 2 + 7, n.y - 10);
      c.lineTo(n.x - n.w / 2 + 7, n.y + 10);
      c.stroke();
    }
    const list = kind === 'feature' && !topLeft.visual?.lines?.length && fieldList(topLeft.text);
    label(c, n, cut, ghost ? ULTRAMARINE : pending ? '#78461b' : INK, list ? list.subject : undefined);
    boxed = false;
  } else if (n.presentation === 'diagram') {
    drawCard(c, n, o);
  } else if (kind === 'text') {
    const color = n.color.toLowerCase() === '#ffffff' ? INK : mixHex(INK, accent, .7);
    label(c, n, cut, color);
    boxed = false;
  } else if (kind === 'ellipse') {
    c.beginPath();
    c.ellipse(n.x, n.y, n.w / 2, n.h / 2, 0, 0, Math.PI * 2);
    c.fillStyle = toneOf(n.color);
    c.fill();
    c.lineWidth = 1.65;
    c.strokeStyle = '#303239';
    if (ghost || dashed) c.setLineDash([7, 5]);
    c.stroke();
    label(c, n, cut);
  } else if (v?.shape === 'note' && !v.lines?.length) {
    drawNote(c, n, o);
  } else if (v) {
    if (n.w >= 132 && n.h >= 84) drawVisual(c, topLeft.x, topLeft.y, n.w, n.h, v, { title: topLeft.text, editing, ...o });
    else drawCard(c, n, o);
  } else {
    switch (kind) {
      case 'note':
        drawNote(c, n, o);
        boxed = false;
        break;
      case 'decision':
        drawDecision(c, n, o);
        break;
      case 'actor':
        drawActor(c, n, o);
        break;
      case 'question':
        drawQuestion(c, n, o);
        boxed = false;
        break;
      case 'constraint':
        drawConstraint(c, n, o);
        break;
      default:
        drawCard(c, n, o);
    }
  }
  if (status === 'open' && boxed && !ghost) openDot(c, n);
  if (n.emphasis) {
    const loose = n.presentation === 'loose' && !editing ? labelLayout(c, n) : null;
    const width = loose ? Math.min(n.w, loose.content + 24) : n.w;
    const height = loose ? Math.min(n.h, loose.height + 16) : n.h;
    const cx = loose ? n.x + (loose.content - loose.width) / 2 : n.x;
    const cy = n.y + (loose?.dy ?? 0);
    c.strokeStyle = ULTRAMARINE;
    c.lineWidth = 2.4;
    c.lineCap = 'round';
    c.setLineDash([]);
    c.beginPath();
    if (n.emphasis === 'circle') {
      c.ellipse(cx, cy, width * .54 + 4, height * .57 + 4, -.025, -.9, 5.65);
    } else {
      const y = cy + height / 2 + (boxed ? 4 : -3);
      c.moveTo(cx - width * .46, y);
      c.quadraticCurveTo(cx, y - 4, cx + width * .46, y - 1);
    }
    c.stroke();
  }
  c.restore();
}

const sunRing: number[] = [];
for (let i = 0; i <= 16; i++) {
  const a = (i / 16) * Math.PI * 2;
  sunRing.push(86 + Math.cos(a) * 5.5, 11 + Math.sin(a) * 5.5);
}

const KYOTO_PATHS: number[][] = [
  sunRing,
  [2, 82, 14, 70, 28, 82],
  [70, 82, 85, 68, 98, 82],
  [4, 82, 96, 82],
  [8, 31, 24, 26, 50, 25, 76, 26, 92, 31],
  [17, 40, 83, 40],
  [26, 31, 21, 82],
  [74, 31, 79, 82],
  [24, 51, 76, 51],
  [50, 40, 50, 30],
  [33, 14, 36, 12, 39, 14],
  [42, 10, 44, 9, 46, 10],
];

const V = {
  kyoto: { shape: 'sketch', paths: KYOTO_PATHS },
  food: { shape: 'card', icon: 'utensils', lines: ['12 stalls shortlisted', 'Budget ¥3,000 / day', 'Best before 10 am'] },
  audio: { shape: 'card', icon: 'mic', lines: ['6 self-guided routes', '20–45 min each', 'Offline audio packs'] },
  map: { shape: 'card', icon: 'map-pin', lines: ['Works without signal', 'Trains, buses, walking', 'Updated this week'] },
  saved: { shape: 'card', icon: 'heart', lines: ['9 places pinned', '2 tea houses reserved', 'Hike on day three'] },
} satisfies Record<string, Visual>;

const noteColor = { food: APRICOT, audio: AQUA, map: ULTRAMARINE, saved: '#7C5CE0' };

const exampleEdges: Board['edges'] = [
  { id: 'e-kyoto-food', from: 'kyoto', to: 'food', label: 'eat' },
  { id: 'e-kyoto-audio', from: 'kyoto', to: 'audio', label: 'listen' },
  { id: 'e-kyoto-map', from: 'kyoto', to: 'map', label: 'navigate' },
  { id: 'e-kyoto-saved', from: 'kyoto', to: 'saved', label: 'save' },
  { id: 'e-food-n1', from: 'food', to: 'food-n1' },
  { id: 'e-food-n2', from: 'food', to: 'food-n2' },
  { id: 'e-audio-n1', from: 'audio', to: 'audio-n1' },
  { id: 'e-audio-n2', from: 'audio', to: 'audio-n2' },
  { id: 'e-map-n1', from: 'map', to: 'map-n1' },
  { id: 'e-map-n2', from: 'map', to: 'map-n2' },
  { id: 'e-saved-n1', from: 'saved', to: 'saved-n1' },
  { id: 'e-saved-n2', from: 'saved', to: 'saved-n2' },
];

const exampleCenteredItems: VItem[] = [
  { id: 'kyoto', text: 'Pocket Kyoto', x: 0, y: 0, w: 300, h: 210, color: '#E6EEFF', kind: 'kyoto', status: 'accepted', visual: V.kyoto },

  { id: 'food', text: 'Food spots', x: -355, y: -165, w: 230, h: 140, color: '#FFEEDD', kind: 'food', status: 'accepted', group: 'food', visual: V.food },
  { id: 'food-n1', text: 'Gion noodle alley', x: -620, y: -236, w: 150, h: 60, color: noteColor.food, kind: 'note', status: 'accepted', group: 'food' },
  { id: 'food-n2', text: 'Nishiki breakfast', x: -620, y: -98, w: 150, h: 60, color: noteColor.food, kind: 'note', status: 'accepted', group: 'food' },

  { id: 'audio', text: 'Audio walks', x: 355, y: -165, w: 230, h: 140, color: '#DDF5F0', kind: 'audio', status: 'accepted', group: 'audio', visual: V.audio },
  { id: 'audio-n1', text: "Philosopher's Path", x: 620, y: -236, w: 150, h: 60, color: noteColor.audio, kind: 'note', status: 'accepted', group: 'audio' },
  { id: 'audio-n2', text: 'Night canal loop', x: 620, y: -98, w: 150, h: 60, color: noteColor.audio, kind: 'note', status: 'accepted', group: 'audio' },

  { id: 'map', text: 'Offline maps', x: -355, y: 165, w: 230, h: 140, color: '#E6EEFF', kind: 'map', status: 'accepted', group: 'map', visual: V.map },
  { id: 'map-n1', text: 'Old town streets', x: -620, y: 98, w: 150, h: 60, color: noteColor.map, kind: 'note', status: 'accepted', group: 'map' },
  { id: 'map-n2', text: 'Train + bus lines', x: -620, y: 236, w: 150, h: 60, color: noteColor.map, kind: 'note', status: 'accepted', group: 'map' },

  { id: 'saved', text: 'Saved places', x: 355, y: 165, w: 230, h: 140, color: '#ECE7FB', kind: 'saved', status: 'accepted', group: 'saved', visual: V.saved },
  { id: 'saved-n1', text: 'Fushimi Inari hike', x: 620, y: 98, w: 150, h: 60, color: noteColor.saved, kind: 'note', status: 'accepted', group: 'saved' },
  { id: 'saved-n2', text: 'Tea house shortlist', x: 620, y: 236, w: 150, h: 60, color: noteColor.saved, kind: 'note', status: 'accepted', group: 'saved' },
];

const examplePortraitItems: VItem[] = [
  { id: 'kyoto', text: 'Pocket Kyoto', x: 0, y: 0, w: 260, h: 180, color: '#E6EEFF', kind: 'kyoto', status: 'accepted', visual: V.kyoto },

  { id: 'food', text: 'Food spots', x: -126, y: -214, w: 212, h: 130, color: '#FFEEDD', kind: 'food', status: 'accepted', group: 'food', visual: V.food },
  { id: 'food-n1', text: 'Gion noodle alley', x: -218, y: -359, w: 132, h: 48, color: noteColor.food, kind: 'note', status: 'accepted', group: 'food' },
  { id: 'food-n2', text: 'Nishiki breakfast', x: -72, y: -359, w: 132, h: 48, color: noteColor.food, kind: 'note', status: 'accepted', group: 'food' },

  { id: 'audio', text: 'Audio walks', x: 126, y: -214, w: 212, h: 130, color: '#DDF5F0', kind: 'audio', status: 'accepted', group: 'audio', visual: V.audio },
  { id: 'audio-n1', text: "Philosopher's Path", x: 72, y: -359, w: 132, h: 48, color: noteColor.audio, kind: 'note', status: 'accepted', group: 'audio' },
  { id: 'audio-n2', text: 'Night canal loop', x: 218, y: -359, w: 132, h: 48, color: noteColor.audio, kind: 'note', status: 'accepted', group: 'audio' },

  { id: 'map', text: 'Offline maps', x: -126, y: 214, w: 212, h: 130, color: '#E6EEFF', kind: 'map', status: 'accepted', group: 'map', visual: V.map },
  { id: 'map-n1', text: 'Old town streets', x: -218, y: 359, w: 132, h: 48, color: noteColor.map, kind: 'note', status: 'accepted', group: 'map' },
  { id: 'map-n2', text: 'Train + bus lines', x: -72, y: 359, w: 132, h: 48, color: noteColor.map, kind: 'note', status: 'accepted', group: 'map' },

  { id: 'saved', text: 'Saved places', x: 126, y: 214, w: 212, h: 130, color: '#ECE7FB', kind: 'saved', status: 'accepted', group: 'saved', visual: V.saved },
  { id: 'saved-n1', text: 'Fushimi Inari hike', x: 72, y: 359, w: 132, h: 48, color: noteColor.saved, kind: 'note', status: 'accepted', group: 'saved' },
  { id: 'saved-n2', text: 'Tea house shortlist', x: 218, y: 359, w: 132, h: 48, color: noteColor.saved, kind: 'note', status: 'accepted', group: 'saved' },
];

const portraitLayout =
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(max-width: 760px) and (orientation: portrait)').matches;

const exampleSource = portraitLayout ? examplePortraitItems : exampleCenteredItems;

export const example: Board = {
  items: exampleSource.map((i) => ({
    ...i,
    x: i.x - i.w / 2,
    y: i.y - i.h / 2,
  })),
  edges: exampleEdges,
};
