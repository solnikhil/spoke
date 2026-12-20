import type { Item } from './model.ts';

export type VisualShape = 'card' | 'screen' | 'database' | 'person' | 'decision' | 'note' | 'terminal' | 'table' | 'sketch';
export type Visual = { shape: VisualShape; icon?: string; lines?: string[]; paths?: number[][] };
export type VisualOpts = { title: string; accent: string; dashed: boolean; cut: boolean; ghost: boolean; editing?: boolean };

export const INK = '#222328';
export const ULTRAMARINE = '#2B4CE0';
export const AQUA = '#12B5A0';
export const APRICOT = '#F0964A';
export const CORAL = '#E5655C';
export const VIOLET = '#7665D6';
export const MUTED = '#545860';
export const HAIR = '#c9cbd0';
export const PEARL = '#F7F9FC';
export const CARD = '#FFFFFF';
export const TENTATIVE = '#98ABC8';
export const TERMINAL_BG = '#0F1D33';

export function visualOf(n: Item): Visual | undefined {
  const v = (n as { visual?: Visual }).visual;
  return v && typeof v === 'object' ? v : undefined;
}

const SOFTWARE = /\b(?:api|apis|service|services|server|servers|backend|back-end|frontend|worker|workers|queue|queues|database|db|cache|cli|command|terminal|shell|pipeline|job|jobs|cron|webhook|webhooks|endpoint|endpoints|function|lambda|sdk|socket|stream|gateway|auth|notification|notifications|indexer|recorder|engine|model|bot|script|scheduler|storage|bucket|broker|proxy|microservice|lambda|container|cluster|search api)\b/i;
const FIELD_TEXT = /^([^:;\n]{1,48}):\s*(.+;.+)$/;

function normalLine(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * How an item should be shown: "Home screen: Map; Search bar; Tool card: photo; Tool card: walking time" becomes the title
 * "Home screen" with one body line per field (repeated prefixes merged), and a terminal shape is kept only for software.
 */
export function displayItem<T extends Item>(item: T): T {
  const v = visualOf(item);
  if (!v) return item;
  let visual = v;
  let text = item.text;
  if (visual.shape === 'terminal' && !SOFTWARE.test(text)) visual = { ...visual, shape: 'card' };
  const match = ['screen', 'card', 'table', 'database', 'terminal', 'note', 'person'].includes(visual.shape) ? FIELD_TEXT.exec(text) : null;
  if (match) {
    const parts: string[] = [];
    let prefix = '';
    for (const raw of match[2].split(/\s*;\s*/)) {
      const part = raw.trim();
      if (!part) continue;
      const inner = /^([^:]{1,32}):\s*(.+)$/.exec(part);
      if (inner && inner[1] === prefix && parts.length) parts[parts.length - 1] += `, ${inner[2]}`;
      else parts.push(part);
      prefix = inner ? inner[1] : '';
    }
    const seen = new Set(parts.map(normalLine));
    const extra = (visual.lines ?? []).filter(line => {
      const key = normalLine(line);
      return key && !seen.has(key) && ![...seen].some(entry => entry.includes(key)) && key !== normalLine(match[1]);
    });
    text = match[1].trim();
    visual = { ...visual, lines: [...parts, ...extra].slice(0, 12) };
  }
  return visual === v && text === item.text ? item : { ...item, text, visual };
}

export function uiFont(px: number, weight = 500): string {
  return `${weight} ${px}px "DM Sans Variable", "DM Sans", system-ui, sans-serif`;
}

function parseHex(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? m[1]!.replace(/./g, (ch) => ch + ch) : m[1]!;
  const v = parseInt(h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function hexOf(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
}

export function withAlpha(color: string, a: number): string {
  const rgb = parseHex(color) ?? [43, 76, 224];
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${Math.max(0, Math.min(1, a))})`;
}

export function mixHex(a: string, b: string, t: number): string {
  const x = parseHex(a) ?? [255, 255, 255];
  const y = parseHex(b) ?? [12, 35, 64];
  const k = Math.max(0, Math.min(1, t));
  return hexOf(x[0] + (y[0] - x[0]) * k, x[1] + (y[1] - x[1]) * k, x[2] + (y[2] - x[2]) * k);
}

export function accentOf(color: string | undefined): string {
  const rgb = parseHex(color ?? '');
  if (!rgb) return ULTRAMARINE;
  const r = rgb[0] / 255;
  const g = rgb[1] / 255;
  const b = rgb[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const sat = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (sat < 0.16) return ULTRAMARINE;
  let h = 0;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  if (h < 18 || h >= 330) return CORAL;
  if (h < 68) return APRICOT;
  if (h < 180) return AQUA;
  if (h < 252) return ULTRAMARINE;
  return VIOLET;
}

export function rrPath(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}

export function ellipsize(c: CanvasRenderingContext2D, text: string, maxW: number, px: number, weight = 500): string {
  c.font = uiFont(px, weight);
  const s = String(text ?? '');
  if (maxW <= 0) return '';
  if (c.measureText(s).width <= maxW) return s;
  let lo = 0;
  let hi = s.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (c.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo).trimEnd() + '…';
}

export function wrapText(c: CanvasRenderingContext2D, text: string, maxW: number, px: number, weight: number, maxLines = 99): string[] {
  c.font = uiFont(px, weight);
  const out: string[] = [];
  for (const para of String(text ?? '').split('\n')) {
    let line = '';
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (c.measureText(word).width > maxW && word.length > 1) {
        if (line) {
          out.push(line);
          line = '';
        }
        let k = 1, high = word.length - 1;
        while (k < high) {
          const mid = Math.ceil((k + high) / 2);
          if (c.measureText(word.slice(0, mid)).width <= maxW) k = mid;
          else high = mid - 1;
        }
        out.push(word.slice(0, k));
        word = word.slice(k);
      }
      const trial = line ? line + ' ' + word : word;
      if (!line || c.measureText(trial).width <= maxW) line = trial;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  if (!out.length) out.push('');
  if (out.length > maxLines) {
    out.length = maxLines;
    out[maxLines - 1] = ellipsize(c, out[maxLines - 1]! + '…', maxW, px, weight);
  }
  return out;
}

export function fitText(
  c: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxH: number,
  maxPx: number,
  minPx: number,
  weight: number,
  lh = 1.12,
  maxLines = 4,
): { px: number; lines: string[] } {
  const w = Math.max(12, maxW);
  const h = Math.max(10, maxH);
  for (let px = Math.max(minPx, Math.round(maxPx)); px >= minPx; px--) {
    const lines = wrapText(c, text, w, px, weight, maxLines);
    if (lines.length * px * lh <= h) return { px, lines };
  }
  return { px: minPx, lines: wrapText(c, text, w, minPx, weight, maxLines) };
}

export function strikeLine(c: CanvasRenderingContext2D, cx: number, cy: number, tw: number, color: string, px: number): void {
  c.save();
  c.strokeStyle = color;
  c.lineWidth = Math.max(1.3, px * 0.07);
  c.lineCap = 'round';
  c.beginPath();
  c.moveTo(cx - tw / 2 - 3, cy + 1.2);
  c.lineTo(cx + tw / 2 + 3, cy - 1);
  c.stroke();
  c.restore();
}

export function centeredText(
  c: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  maxW: number,
  maxH: number,
  maxPx: number,
  minPx: number,
  weight: number,
  color: string,
  cut: boolean,
  lh = 1.14,
): void {
  const f = fitText(c, text, maxW, maxH, maxPx, minPx, weight, lh);
  const lhPx = f.px * lh;
  let y = cy - (f.lines.length * lhPx) / 2 + lhPx / 2;
  c.fillStyle = color;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  for (const ln of f.lines) {
    const yy = y + f.px * 0.04;
    c.fillText(ln, cx, yy);
    if (cut) strikeLine(c, cx, yy, c.measureText(ln).width, color, f.px);
    y += lhPx;
  }
  c.textAlign = 'left';
}

type Glyph = { p?: number[][]; c?: number[][]; a?: number[][]; rr?: number[][] };

const starGlyph = ((): Glyph => {
  const pts: number[] = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? 0.74 : 0.32;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(Math.cos(a) * r, Math.sin(a) * r);
  }
  pts.push(pts[0]!, pts[1]!);
  return { p: [pts] };
})();

const sunGlyph = ((): Glyph => {
  const rays: number[][] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    rays.push([Math.cos(a) * 0.52, Math.sin(a) * 0.52, Math.cos(a) * 0.74, Math.sin(a) * 0.74]);
  }
  return { c: [[0, 0, 0.3]], p: rays };
})();

const gearGlyph = ((): Glyph => {
  const teeth: number[][] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    teeth.push([Math.cos(a) * 0.46, Math.sin(a) * 0.46, Math.cos(a) * 0.72, Math.sin(a) * 0.72]);
  }
  return { c: [[0, 0, 0.3]], p: teeth };
})();

const ICONS: Record<string, Glyph> = {
  chart: { p: [[-0.62, 0.68, -0.62, -0.08], [-0.2, 0.68, -0.2, -0.5], [0.22, 0.68, 0.22, -0.26], [0.62, 0.68, 0.62, -0.78], [-0.82, 0.68, 0.82, 0.68]] },
  'bar-chart': { p: [[-0.62, 0.68, -0.62, -0.08], [-0.2, 0.68, -0.2, -0.5], [0.22, 0.68, 0.22, -0.26], [0.62, 0.68, 0.62, -0.78], [-0.82, 0.68, 0.82, 0.68]] },
  trending: { p: [[-0.72, 0.42, -0.26, -0.02, -0.02, 0.2, 0.68, -0.5], [0.38, -0.52, 0.7, -0.52, 0.7, -0.2]] },
  bolt: { p: [[0.12, -0.86, -0.46, 0.1, -0.06, 0.1, -0.14, 0.86, 0.46, -0.14, 0.06, -0.14, 0.12, -0.86]] },
  zap: { p: [[0.12, -0.86, -0.46, 0.1, -0.06, 0.1, -0.14, 0.86, 0.46, -0.14, 0.06, -0.14, 0.12, -0.86]] },
  cart: { p: [[-0.78, -0.56, -0.48, -0.56, -0.26, 0.26, 0.58, 0.26, 0.8, -0.34, -0.36, -0.34]], c: [[-0.14, 0.64, 0.13], [0.44, 0.64, 0.13]] },
  user: { p: [[-0.64, 0.84, -0.62, 0.48, -0.32, 0.18, 0, 0.08, 0.32, 0.18, 0.62, 0.48, 0.64, 0.84]], c: [[0, -0.42, 0.34]] },
  person: { p: [[-0.64, 0.84, -0.62, 0.48, -0.32, 0.18, 0, 0.08, 0.32, 0.18, 0.62, 0.48, 0.64, 0.84]], c: [[0, -0.42, 0.34]] },
  users: { p: [[-0.78, 0.82, -0.76, 0.5, -0.52, 0.26, -0.28, 0.18, -0.04, 0.26, 0.2, 0.5, 0.22, 0.82], [0.34, 0.2, 0.56, 0.24, 0.76, 0.48, 0.78, 0.82]], c: [[-0.28, -0.34, 0.3], [0.44, -0.28, 0.24]] },
  lock: { p: [[-0.5, -0.08, 0.5, -0.08, 0.5, 0.68, -0.5, 0.68, -0.5, -0.08], [-0.3, -0.08, -0.3, -0.46, -0.15, -0.64, 0.15, -0.64, 0.3, -0.46, 0.3, -0.08]], c: [[0, 0.28, 0.1]] },
  key: { c: [[0.42, -0.42, 0.26]], p: [[0.24, -0.24, -0.68, 0.68], [-0.48, 0.48, -0.28, 0.62]] },
  search: { c: [[-0.16, -0.18, 0.46]], p: [[0.18, 0.16, 0.68, 0.66]] },
  mail: { p: [[-0.72, -0.5, 0.72, -0.5, 0.72, 0.5, -0.72, 0.5, -0.72, -0.5], [-0.68, -0.44, 0, 0.08, 0.68, -0.44]] },
  calendar: { rr: [[-0.7, -0.56, 1.4, 1.28, 0.18]], p: [[-0.34, -0.8, -0.34, -0.48], [0.34, -0.8, 0.34, -0.48], [-0.7, -0.2, 0.7, -0.2]], c: [[-0.32, 0.18, 0.09], [0.06, 0.18, 0.09], [-0.32, 0.46, 0.09]] },
  file: { p: [[-0.5, -0.8, 0.18, -0.8, 0.52, -0.44, 0.52, 0.8, -0.5, 0.8, -0.5, -0.8], [0.18, -0.8, 0.18, -0.44, 0.52, -0.44]] },
  folder: { p: [[-0.72, -0.46, -0.16, -0.46, 0, -0.62, 0.72, -0.62, 0.72, 0.58, -0.72, 0.58, -0.72, -0.46]] },
  heart: { p: [[0, -0.72, -0.74, -0.2, -0.72, 0.24, -0.36, 0.54, 0, 0.3, 0.36, 0.54, 0.72, 0.24, 0.74, -0.2, 0, -0.72]] },
  star: starGlyph,
  check: { p: [[-0.7, 0.06, -0.24, 0.5, 0.7, -0.48]] },
  x: { p: [[-0.55, -0.55, 0.55, 0.55], [0.55, -0.55, -0.55, 0.55]] },
  play: { p: [[-0.44, -0.6, -0.44, 0.6, 0.6, 0, -0.44, -0.6]] },
  cloud: { p: [[-0.66, 0.36, -0.76, 0.1, -0.56, -0.2, -0.26, -0.36, 0.14, -0.42, 0.5, -0.26, 0.72, 0.04, 0.66, 0.36, -0.66, 0.36]] },
  settings: gearGlyph,
  gear: gearGlyph,
  database: { p: [[-0.56, -0.5, -0.56, 0.5], [0.56, -0.5, 0.56, 0.5]], a: [[0, -0.5, 0.56, 0, 3.1416], [0, 0, 0.56, 0.3, 2.84], [0, 0.5, 0.56, 0.3, 2.84]] },
  server: { rr: [[-0.62, -0.68, 1.24, 0.56, 0.12], [-0.62, 0.12, 1.24, 0.56, 0.12]], c: [[-0.34, -0.4, 0.09], [-0.34, 0.4, 0.09]] },
  globe: { c: [[0, 0, 0.64]], p: [[-0.64, 0, 0.64, 0], [-0.5, -0.34, 0.5, -0.34], [-0.5, 0.34, 0.5, 0.34], [0, -0.64, -0.28, -0.36, -0.34, 0, -0.28, 0.36, 0, 0.64, 0.28, 0.36, 0.34, 0, 0.28, -0.36, 0, -0.64]] },
  clock: { c: [[0, 0, 0.64]], p: [[0, 0, 0, -0.36], [0, 0, 0.28, 0.1]] },
  spark: { p: [[0, -0.72, 0.14, -0.14, 0.72, 0, 0.14, 0.14, 0, 0.72, -0.14, 0.14, -0.72, 0, -0.14, -0.14, 0, -0.72]] },
  sparkle: { p: [[0, -0.72, 0.14, -0.14, 0.72, 0, 0.14, 0.14, 0, 0.72, -0.14, 0.14, -0.72, 0, -0.14, -0.14, 0, -0.72]] },
  arrow: { p: [[-0.6, 0, 0.5, 0], [0.2, -0.3, 0.5, 0, 0.2, 0.3]] },
  'arrow-right': { p: [[-0.6, 0, 0.5, 0], [0.2, -0.3, 0.5, 0, 0.2, 0.3]] },
  home: { p: [[-0.72, 0.04, 0, -0.66, 0.72, 0.04], [-0.5, -0.12, -0.5, 0.66, 0.5, 0.66, 0.5, -0.12], [-0.14, 0.66, -0.14, 0.3, 0.14, 0.3, 0.14, 0.66]] },
  code: { p: [[-0.26, -0.6, -0.76, 0, -0.26, 0.6], [0.26, -0.6, 0.76, 0, 0.26, 0.6]] },
  mic: { rr: [[-0.2, -0.78, 0.4, 0.96, 0.2]], p: [[-0.44, -0.02, -0.44, 0.1, -0.3, 0.32, 0, 0.42, 0.3, 0.32, 0.44, 0.1, 0.44, -0.02], [0, 0.42, 0, 0.68], [-0.3, 0.68, 0.3, 0.68]] },
  'map-pin': { c: [[0, -0.24, 0.42], [0, -0.24, 0.14]], p: [[-0.4, -0.02, 0, 0.76, 0.4, -0.02]] },
  pin: { c: [[0, -0.24, 0.42], [0, -0.24, 0.14]], p: [[-0.4, -0.02, 0, 0.76, 0.4, -0.02]] },
  bell: { p: [[-0.56, 0.34, -0.56, -0.06, -0.3, -0.56, 0, -0.66, 0.3, -0.56, 0.56, -0.06, 0.56, 0.34, -0.56, 0.34]], c: [[0, 0.56, 0.12]] },
  tag: { p: [[-0.7, 0.42, 0.3, 0.42, 0.7, 0.02, 0.7, -0.52, -0.7, -0.52, -0.7, 0.42]], c: [[0.34, -0.06, 0.09]] },
  camera: { rr: [[-0.72, -0.42, 1.44, 0.98, 0.16]], p: [[-0.26, -0.42, -0.18, -0.62, 0.18, -0.62, 0.26, -0.42]], c: [[0, 0.06, 0.28]] },
  image: { rr: [[-0.72, -0.6, 1.44, 1.2, 0.18]], p: [[-0.62, 0.38, -0.2, -0.1, 0.06, 0.16, 0.3, -0.14, 0.62, 0.38]], c: [[-0.34, -0.3, 0.12]] },
  shield: { p: [[0, -0.74, 0.6, -0.5, 0.6, 0.08, 0, 0.72, -0.6, 0.08, -0.6, -0.5, 0, -0.74], [-0.26, 0, -0.06, 0.2, 0.3, -0.2]] },
  layers: { p: [[-0.62, -0.32, 0, -0.64, 0.62, -0.32, 0, 0, -0.62, -0.32], [-0.62, 0.02, 0, 0.34, 0.62, 0.02], [-0.62, 0.36, 0, 0.68, 0.62, 0.36]] },
  box: { p: [[-0.62, -0.34, 0, -0.66, 0.62, -0.34, 0.62, 0.32, 0, 0.66, -0.62, 0.32, -0.62, -0.34], [-0.62, -0.34, 0, -0.02, 0.62, -0.34], [0, -0.02, 0, 0.66]] },
  target: { c: [[0, 0, 0.66], [0, 0, 0.38], [0, 0, 0.1]] },
  link: { rr: [[-0.78, -0.22, 0.72, 0.44, 0.22], [0.06, -0.22, 0.72, 0.44, 0.22]] },
  dollar: { p: [[0, -0.76, 0, 0.76], [0.34, -0.46, -0.04, -0.56, -0.34, -0.36, -0.1, -0.1, 0.26, 0.06, 0.34, 0.32, 0, 0.56, -0.34, 0.42]] },
  'credit-card': { rr: [[-0.74, -0.5, 1.48, 1.0, 0.16]], p: [[-0.74, -0.2, 0.74, -0.2], [-0.46, 0.28, 0.04, 0.28]] },
  truck: { p: [[-0.76, -0.4, 0.1, -0.4, 0.16, -0.1, 0.7, -0.1, 0.76, 0.16, -0.76, 0.16, -0.76, -0.4]], c: [[-0.4, 0.36, 0.15], [0.4, 0.36, 0.15]] },
  phone: { rr: [[-0.34, -0.72, 0.68, 1.44, 0.16]], c: [[0, 0.5, 0.07]] },
  cpu: { rr: [[-0.46, -0.46, 0.92, 0.92, 0.14]], p: [[-0.18, -0.18, 0.18, -0.18, 0.18, 0.18, -0.18, 0.18, -0.18, -0.18], [-0.46, -0.24, -0.72, -0.24], [-0.46, 0.24, -0.72, 0.24], [0.46, -0.24, 0.72, -0.24], [0.46, 0.24, 0.72, 0.24], [-0.24, -0.46, -0.24, -0.72], [0.24, -0.46, 0.24, -0.72], [-0.24, 0.46, -0.24, 0.72], [0.24, 0.46, 0.24, 0.72]] },
  edit: { p: [[0.56, -0.66, 0.76, -0.46, -0.34, 0.64, -0.7, 0.74, -0.6, 0.38, 0.56, -0.66], [0.36, -0.46, 0.56, -0.26]] },
  pen: { p: [[0.56, -0.66, 0.76, -0.46, -0.34, 0.64, -0.7, 0.74, -0.6, 0.38, 0.56, -0.66], [0.36, -0.46, 0.56, -0.26]] },
  flag: { p: [[-0.54, -0.74, -0.54, 0.76], [-0.54, -0.68, 0.56, -0.48, 0.3, -0.16, 0.6, 0.18, -0.54, 0.06]] },
  eye: { p: [[-0.76, 0, -0.4, -0.44, 0, -0.54, 0.4, -0.44, 0.76, 0, 0.4, 0.44, 0, 0.54, -0.4, 0.44, -0.76, 0]], c: [[0, 0, 0.2]] },
  sun: sunGlyph,
  book: { p: [[-0.72, -0.58, -0.1, -0.58, 0, -0.48, 0.1, -0.58, 0.72, -0.58, 0.72, 0.58, 0.1, 0.58, 0, 0.48, -0.1, 0.58, -0.72, 0.58, -0.72, -0.58], [0, -0.48, 0, 0.48]] },
  bulb: { c: [[0, -0.2, 0.42]], p: [[-0.2, 0.26, 0.2, 0.26], [-0.15, 0.46, 0.15, 0.46], [-0.3, -0.2, -0.16, 0.14], [0.3, -0.2, 0.16, 0.14]] },
  lightbulb: { c: [[0, -0.2, 0.42]], p: [[-0.2, 0.26, 0.2, 0.26], [-0.15, 0.46, 0.15, 0.46], [-0.3, -0.2, -0.16, 0.14], [0.3, -0.2, 0.16, 0.14]] },
  utensils: { p: [[-0.46, -0.72, -0.46, 0.72], [-0.66, -0.72, -0.66, -0.32, -0.26, -0.32, -0.26, -0.72], [-0.66, -0.32, -0.26, -0.32], [0.4, -0.72, 0.4, 0.36], [0.4, -0.72, 0.62, -0.24, 0.4, 0.36]] },
  coffee: { p: [[-0.56, -0.2, 0.3, -0.2, 0.24, 0.34, -0.48, 0.34, -0.56, -0.2], [-0.74, 0.62, 0.5, 0.62]], a: [[0.3, 0.02, 0.2, -1.5708, 1.5708]] },
  wifi: { a: [[0, 0.5, 0.72, -2.45, -0.69], [0, 0.5, 0.46, -2.45, -0.69]], c: [[0, 0.46, 0.09]] },
  brain: { p: [[0, -0.6, -0.4, -0.66, -0.66, -0.36, -0.6, 0, -0.72, 0.36, -0.4, 0.64, 0, 0.56, 0.4, 0.64, 0.72, 0.36, 0.6, 0, 0.66, -0.36, 0.4, -0.66, 0, -0.6, 0, 0.56]] },
};

export function drawGlyph(c: CanvasRenderingContext2D, name: string | undefined, cx: number, cy: number, size: number, color: string, lw = 1.9): void {
  const key = String(name ?? '').toLowerCase().trim();
  const g = ICONS[key] ?? ICONS.spark!;
  const s = size / 2;
  c.save();
  c.translate(cx, cy);
  c.strokeStyle = color;
  c.lineWidth = lw;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  for (const poly of g.p ?? []) {
    c.beginPath();
    for (let i = 0; i + 1 < poly.length; i += 2) {
      if (i === 0) c.moveTo(poly[0]! * s, poly[1]! * s);
      else c.lineTo(poly[i]! * s, poly[i + 1]! * s);
    }
    c.stroke();
  }
  for (const [x, y, r] of g.c ?? []) {
    c.beginPath();
    c.arc(x! * s, y! * s, r! * s, 0, 6.2832);
    c.stroke();
  }
  for (const [x, y, r, a0, a1] of g.a ?? []) {
    c.beginPath();
    c.arc(x! * s, y! * s, r! * s, a0!, a1!);
    c.stroke();
  }
  for (const [x, y, w, h, r] of g.rr ?? []) {
    rrPath(c, x! * s, y! * s, w! * s, h! * s, r! * s);
    c.stroke();
  }
  c.restore();
}

function shadowOn(c: CanvasRenderingContext2D): void {
  c.shadowColor = 'rgba(20,24,36,0.07)';
  c.shadowBlur = 4;
  c.shadowOffsetY = 2;
}

function panel(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, o: VisualOpts, border?: string): void {
  c.save();
  if (!o.ghost) shadowOn(c);
  rrPath(c, x, y, w, h, r);
  c.fillStyle = fill;
  c.fill();
  c.restore();
  const tent = o.dashed || o.ghost;
  c.save();
  if (tent) c.setLineDash([7, 5]);
  c.strokeStyle = border ?? (tent ? TENTATIVE : HAIR);
  c.lineWidth = 1.4;
  rrPath(c, x, y, w, h, r);
  c.stroke();
  c.restore();
}

function iconChip(c: CanvasRenderingContext2D, icon: string | undefined, x: number, y: number, size: number, accent: string): void {
  rrPath(c, x, y, size, size, size * 0.3);
  c.fillStyle = mixHex(CARD, accent, 0.12);
  c.fill();
  drawGlyph(c, icon, x + size / 2, y + size / 2, size * 0.56, accent, 1.9);
}

function dots(c: CanvasRenderingContext2D, x: number, cy: number, r: number): void {
  const cols = [CORAL, APRICOT, AQUA];
  for (let i = 0; i < 3; i++) {
    c.beginPath();
    c.arc(x + i * r * 3.6, cy, r, 0, 6.2832);
    c.fillStyle = cols[i]!;
    c.fill();
  }
}

function headerBox(c: CanvasRenderingContext2D, title: string, w: number, pad: number, chip: number, icon?: string) {
  const left = pad + (icon ? chip + 10 : 0);
  const width = w - pad - left;
  const f = fitText(c, title, width, chip + 2, 16, 12.5, 600, 1.12, Infinity);
  const top = pad + Math.max(0, (chip - f.lines.length * f.px * 1.12) / 2);
  return { ...f, left, width, top, lh: 1.12, weight: 600, align: 'left' as const };
}

function header(c: CanvasRenderingContext2D, x: number, y: number, w: number, icon: string | undefined, o: VisualOpts, pad: number, chip: number): number {
  if (icon) iconChip(c, icon, x + pad, y + pad, chip, o.accent);
  const f = headerBox(c, o.title, w, pad, chip, icon);
  const tx = x + f.left;
  const lh = f.px * f.lh;
  let ty = y + f.top + lh / 2 + f.px * .03;
  c.font = uiFont(f.px, 600);
  c.fillStyle = INK;
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  for (const ln of o.editing ? [] : f.lines) {
    c.fillText(ln, tx, ty);
    if (o.cut) strikeLine(c, tx + c.measureText(ln).width / 2, ty, c.measureText(ln).width, INK, f.px);
    ty += lh;
  }
  return y + Math.max(pad + chip, f.top + lh * f.lines.length);
}

function textRows(c: CanvasRenderingContext2D, lines: string[], x: number, y: number, w: number, h: number, pxMax: number, rowMax: number, color: string, bullet?: string): void {
  if (!lines.length || h < 8) return;
  const n = lines.length;
  const rowH = Math.min(rowMax, h / n);
  const px = Math.max(10.5, Math.min(pxMax, rowH * 0.56));
  if (rowH < px * 0.9) return;
  const bx = bullet ? 9 : 0;
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  for (let i = 0; i < n; i++) {
    const cy = y + rowH * i + rowH / 2;
    if (bullet) {
      c.beginPath();
      c.arc(x + 2.5, cy, 2.1, 0, 6.2832);
      c.fillStyle = bullet;
      c.fill();
    }
    c.font = uiFont(px, 500);
    c.fillStyle = color;
    c.fillText(ellipsize(c, lines[i]!, w - bx, px, 500), x + bx, cy + px * 0.03);
  }
}

function drawVisualCard(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, v: Visual, lines: string[], o: VisualOpts, pad: number): void {
  panel(c, x, y, w, h, 8, mixHex(CARD, o.accent, .075), o, o.dashed || o.ghost ? TENTATIVE : mixHex(INK, o.accent, .48));
  const chip = Math.max(24, Math.min(32, h * 0.26));
  if (!lines.length) {
    if (v.icon) {
      iconChip(c, v.icon, x + w / 2 - chip / 2, y + h / 2 - chip / 2 - 12, chip, o.accent);
      centeredText(c, o.title, x + w / 2, y + h / 2 + chip / 2 + 6, w - pad * 2, h / 2 - chip / 2 - 2, 17, 12.5, 600, INK, o.cut);
    } else {
      centeredText(c, o.title, x + w / 2, y + h / 2, w - pad * 2, h - pad * 2, 18, 12.5, 600, INK, o.cut);
    }
    return;
  }
  const used = header(c, x, y, w, v.icon, o, pad, chip);
  const ty0 = used + Math.min(12, h * 0.06);
  textRows(c, lines, x + pad, ty0, w - pad * 2, y + h - pad - ty0, 13, 26, MUTED);
}

function barTitle(c: CanvasRenderingContext2D, shape: 'screen' | 'table' | 'terminal', text: string, w: number, h: number, pad: number) {
  const terminal = shape === 'terminal', table = shape === 'table';
  const base = Math.max(terminal ? 24 : 22, Math.min(terminal ? 34 : 32, h * (shape === 'screen' ? .2 : .22)));
  const radius = Math.max(2.6, Math.min(terminal ? 4.2 : 4, base * .14));
  const left = pad + (table ? 0 : radius * 10.4);
  const px = table ? Math.max(9.5, Math.min(11, base * .4)) : Math.max(10, Math.min(terminal ? 12 : 12.5, base * (terminal ? .42 : .44)));
  const width = w - pad - left, weight = table ? 700 : 600, lh = 1.22;
  const lines = wrapText(c, text, width, px, weight, Infinity);
  const top = (base - px * lh) / 2;
  return { left, width, top, px, lh, weight, align: 'left' as const, radius, lines, bar: base + (lines.length - 1) * px * lh };
}

function paintBarTitle(c: CanvasRenderingContext2D, x: number, y: number, box: ReturnType<typeof barTitle>, color: string, o: VisualOpts) {
  if (o.editing) return;
  c.font = uiFont(box.px, box.weight);
  c.fillStyle = color;
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  box.lines.forEach((line, index) => {
    const cy = y + box.top + (index + .5) * box.px * box.lh;
    c.fillText(line, x + box.left, cy);
    if (o.cut) {
      const width = c.measureText(line).width;
      strikeLine(c, x + box.left + width / 2, cy, width, color, box.px);
    }
  });
}

export type ScreenRole = 'heading' | 'field' | 'summary' | 'item' | 'hint' | 'button' | 'link';
export type ScreenPart = { role: ScreenRole; label: string; primary: boolean };

const SCREEN_VERBS = new Set([
  'pay', 'checkout', 'sign', 'log', 'create', 'continue', 'save', 'book', 'select', 'add', 'open', 'join', 'notify', 'choose',
  'submit', 'confirm', 'cancel', 'resend', 'verify', 'send', 'upload', 'start', 'get', 'apply', 'remove', 'update', 'invite',
  'share', 'delete', 'edit', 'browse', 'place', 'track', 'accept', 'decline', 'claim', 'view', 'see', 'explore', 'find', 'search',
  'filter', 'sort', 'back', 'next', 'finish', 'skip', 'retry', 'try', 'schedule', 'reschedule', 'message', 'call', 'contact',
  'learn', 'forgot', 'reset', 'change', 'manage', 'done', 'reserve', 'request', 'follow', 'reply', 'mark', 'clear', 'close',
  'connect', 'install', 'upgrade', 'download', 'copy', 'print', 'export', 'refresh', 'replay', 'watch', 'listen', 'read', 'rate',
  'review', 'redeem', 'reorder', 'buy', 'purchase', 'rent', 'subscribe', 'register', 'signup', 'login',
]);

const SCREEN_FIELDS = new Set([
  'email', 'email address', 'password', 'phone', 'phone number', 'mobile', 'name', 'full name', 'first name', 'last name', 'breed',
  'vet', 'address', 'username', 'date of birth', 'postcode', 'zip code', 'card number', 'expiry', 'cvc', 'cvv', 'notes', 'message',
  'special requests', 'company', 'website',
]);

const screenNorm = (s: string): string => String(s ?? '').toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').replace(/[:*]+$/, '').trim();

function screenAction(raw: string): { label: string; link: boolean } | null {
  const words = raw.replace(/\s+/g, ' ').trim().split(' ');
  if (words.length >= 2 && /\blink$/i.test(raw)) return { label: words.slice(0, -1).join(' '), link: true };
  if (words.length >= 2 && /\bbutton$/i.test(raw)) return { label: words.slice(0, -1).join(' '), link: false };
  const lower = screenNorm(raw);
  const first = lower.split(' ')[0] ?? '';
  if (!SCREEN_VERBS.has(first)) return null;
  const link = /^(back to|open |see |view |browse |explore |learn |forgot|resend|not now|maybe later|find |search )/.test(lower) || / for later$/.test(lower);
  return { label: raw, link };
}

function screenField(lower: string): boolean {
  if (SCREEN_FIELDS.has(lower)) return true;
  if (/^(your|my|dog's|client's|customer's|owner's|pet's)\b/.test(lower)) return lower !== 'my services';
  if (/\b(details|address|method)$/.test(lower) && !/^(appointment|order|booking)\b/.test(lower)) return true;
  if (/\b(email|password|phone number|phone|name)$/.test(lower) && !/^(order|booking|groomer|client|restaurant|product|item|service|business)\b/.test(lower)) return true;
  return false;
}

function screenHint(lower: string): boolean {
  if (/^(redirects?|opens?|sends?|links?|leads?|goes?|every|all|each|questions from|curated|note\b|e\.g\.|for example|used for|shows?|displays?|contains?|only)\b/.test(lower)) return true;
  return /\bview$/.test(lower) && lower.includes('/');
}

function screenSummary(lower: string): boolean {
  return /\b(total|number|status|arrival|location|summary|window|terms|text|offered|receipt|hours|price|amount|balance|fee|duration|distance|rating|eta|name|confirmed|completed|verified|pending|approved|declined|cancelled|failed|paid|saved|sent)$/.test(lower);
}

export function screenHierarchy(title: string, lines: string[]): ScreenPart[] {
  const parts: ScreenPart[] = [];
  const t = screenNorm(title);
  let lead = true;
  for (const raw of lines) {
    const trimmed = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    const lower = screenNorm(trimmed);
    const first = lead;
    lead = false;
    if (first && t && (t === lower || t.startsWith(lower + ' '))) {
      parts.push({ role: 'heading', label: trimmed, primary: false });
      continue;
    }
    const action = screenAction(trimmed);
    if (action) {
      parts.push({ role: action.link ? 'link' : 'button', label: action.label, primary: false });
      continue;
    }
    if (screenField(lower)) {
      parts.push({ role: 'field', label: trimmed, primary: false });
      continue;
    }
    if (screenHint(lower)) {
      parts.push({ role: 'hint', label: trimmed, primary: false });
      continue;
    }
    if (first) {
      parts.push({ role: 'heading', label: trimmed, primary: false });
      continue;
    }
    parts.push({ role: screenSummary(lower) ? 'summary' : 'item', label: trimmed, primary: false });
  }
  for (let i = parts.length - 1; i >= 0; i--) {
    if (parts[i]!.role === 'button') {
      parts[i]!.primary = true;
      break;
    }
  }
  return parts;
}

type ScreenBlock = {
  part: ScreenPart;
  px: number;
  lh: number;
  weight: number;
  lines: string[];
  h: number;
  stacked?: boolean;
  inputH?: number;
  boxX?: number;
  boxW?: number;
  barW?: number;
  barH?: number;
  btnW?: number;
  tile?: number;
};

function screenBlocks(c: CanvasRenderingContext2D, parts: ScreenPart[], cw: number, s: number): ScreenBlock[] {
  return parts.map((part) => {
    const label = part.label;
    switch (part.role) {
      case 'heading': {
        const px = Math.max(11, 15.5 * s);
        const weight = 700;
        const lh = 1.16;
        const lines = wrapText(c, label, cw, px, weight, Infinity);
        return { part, px, lh, weight, lines, h: lines.length * px * lh + 7 * s };
      }
      case 'hint': {
        const px = Math.max(8.5, 10.5 * s);
        const weight = 500;
        const lh = 1.24;
        const lines = wrapText(c, label, cw, px, weight, Infinity);
        return { part, px, lh, weight, lines, h: lines.length * px * lh };
      }
      case 'field': {
        const px = Math.max(9, 11.5 * s);
        const weight = 500;
        const lh = 1.18;
        const inputH = Math.max(14, 21 * s);
        c.font = uiFont(px, weight);
        const full = c.measureText(label).width;
        if (cw < 170) {
          const lines = wrapText(c, label, cw, px, weight, Infinity);
          return { part, px, lh, weight, lines, h: lines.length * px * lh + 3 * s + inputH, inputH, stacked: true, boxX: 0, boxW: cw };
        }
        const labelW = Math.min(full, cw * 0.46);
        const lines = wrapText(c, label, labelW, px, weight, Infinity);
        const boxX = labelW + 10 * s;
        return { part, px, lh, weight, lines, h: Math.max(inputH + 6 * s, lines.length * px * lh), inputH, stacked: false, boxX, boxW: Math.max(24, cw - boxX) };
      }
      case 'summary': {
        const px = Math.max(9, 11.5 * s);
        const weight = 500;
        const lh = 1.2;
        const barW = cw * (0.18 + ((label.length * 7 + label.charCodeAt(0)) % 13) / 100);
        const barH = Math.max(5, 6.5 * s);
        const lines = wrapText(c, label, Math.max(30, cw - barW - 10), px, weight, Infinity);
        return { part, px, lh, weight, lines, h: Math.max(lines.length * px * lh, barH + 9 * s), barW, barH };
      }
      case 'item': {
        const px = Math.max(9, 11.5 * s);
        const weight = 500;
        const lh = 1.2;
        const tile = Math.max(12, Math.min(18, 15.5 * s));
        const lines = wrapText(c, label, cw - tile - 8, px, weight, Infinity);
        return { part, px, lh, weight, lines, h: Math.max(tile + 5 * s, lines.length * px * lh + 7 * s), tile };
      }
      case 'button': {
        const px = Math.max(9.5, 12.5 * s);
        const weight = 600;
        const lh = 1.16;
        if (part.primary) {
          const lines = wrapText(c, label, cw - 24 * s, px, weight, Infinity);
          return { part, px, lh, weight, lines, h: Math.max(26 * s, lines.length * px * lh + 12 * s), btnW: cw };
        }
        const lines = wrapText(c, label, cw - 28 * s, px, weight, Infinity);
        const tw = Math.max(...lines.map((ln) => c.measureText(ln).width));
        const btnW = Math.min(cw, Math.max(56, tw + 28 * s));
        return { part, px, lh, weight, lines, h: Math.max(26 * s, lines.length * px * lh + 12 * s), btnW };
      }
      default: {
        const px = Math.max(9, 11.5 * s);
        const weight = 600;
        const lh = 1.22;
        const lines = wrapText(c, label, cw - 18, px, weight, Infinity);
        return { part, px, lh, weight, lines, h: lines.length * px * lh + 5 * s };
      }
    }
  });
}

function screenGap(prev: ScreenRole | undefined, next: ScreenRole, s: number): number {
  if (!prev) return 0;
  if (prev === 'heading') return 7 * s;
  if (next === 'heading') return 7 * s;
  if (next === 'button' && prev !== 'button' && prev !== 'link') return 11 * s;
  if (prev === 'field' && next === 'field') return 5.5 * s;
  if (prev === 'summary' && next === 'summary') return 4.5 * s;
  if (prev === 'item' && next === 'item') return 3 * s;
  if (prev === 'button' && next === 'button') return 6 * s;
  if (prev === 'button' || next === 'link' || prev === 'link') return 5 * s;
  return 7.5 * s;
}

function screenTotal(blocks: ScreenBlock[], s: number): number {
  let total = 0;
  blocks.forEach((b, i) => {
    total += b.h + screenGap(i ? blocks[i - 1]!.part.role : undefined, b.part.role, s);
  });
  return total;
}

function screenLayout(c: CanvasRenderingContext2D, parts: ScreenPart[], cw: number, avail: number): { blocks: ScreenBlock[]; gaps: number[]; top: number } {
  let s = 1;
  let blocks = screenBlocks(c, parts, cw, s);
  while (s > 0.68 && screenTotal(blocks, s) > avail) {
    s = Math.max(0.68, s - 0.04);
    blocks = screenBlocks(c, parts, cw, s);
  }
  const gaps = blocks.map((b, i) => screenGap(i ? blocks[i - 1]!.part.role : undefined, b.part.role, s));
  const open = gaps.filter((g) => g > 0).length;
  const slack = Math.max(0, avail - screenTotal(blocks, s));
  if (open > 0) {
    const add = Math.min(14 * s, slack / open);
    for (let i = 0; i < gaps.length; i++) if (gaps[i]! > 0) gaps[i]! += add;
  }
  const total = blocks.reduce((sum, b) => sum + b.h, 0) + gaps.reduce((a, b) => a + b, 0);
  return { blocks, gaps, top: Math.min(16 * s, Math.max(0, avail - total) / 2) };
}

function paintScreenBlock(c: CanvasRenderingContext2D, b: ScreenBlock, x: number, y: number, cw: number, o: VisualOpts, next: ScreenRole | undefined, gapAfter: number): void {
  const lh = b.px * b.lh;
  const role = b.part.role;
  if (role === 'heading') {
    c.font = uiFont(b.px, b.weight);
    c.fillStyle = INK;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    b.lines.forEach((ln, i) => {
      const cy = y + (i + 0.5) * lh;
      c.fillText(ln, x, cy + b.px * 0.03);
      if (o.cut) strikeLine(c, x + c.measureText(ln).width / 2, cy, c.measureText(ln).width, INK, b.px);
    });
    rrPath(c, x, y + b.h - 2.6, Math.min(26, cw * 0.18), 2.6, 1.3);
    c.fillStyle = o.accent;
    c.fill();
    return;
  }
  if (role === 'hint') {
    c.font = uiFont(b.px, b.weight);
    c.fillStyle = MUTED;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    b.lines.forEach((ln, i) => c.fillText(ln, x, y + (i + 0.5) * lh + b.px * 0.03));
    return;
  }
  if (role === 'field') {
    const inputH = b.inputH!;
    const boxX = x + (b.boxX ?? 0);
    const boxW = b.boxW ?? cw;
    const boxY = b.stacked ? y + b.lines.length * lh + (b.h - b.lines.length * lh - inputH) : y + (b.h - inputH) / 2;
    const labelTop = b.stacked ? y : y + (b.h - b.lines.length * lh) / 2;
    c.font = uiFont(b.px, b.weight);
    c.fillStyle = MUTED;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    b.lines.forEach((ln, i) => c.fillText(ln, x, labelTop + (i + 0.5) * lh + b.px * 0.03));
    rrPath(c, boxX, boxY, boxW, inputH, Math.min(6, inputH / 2));
    c.fillStyle = '#FAFBFD';
    c.fill();
    c.save();
    c.strokeStyle = mixHex(HAIR, INK, 0.08);
    c.lineWidth = 1.2;
    rrPath(c, boxX, boxY, boxW, inputH, Math.min(6, inputH / 2));
    c.stroke();
    c.restore();
    const ph = Math.max(4, inputH * 0.24);
    rrPath(c, boxX + Math.min(8, boxW * 0.14), boxY + (inputH - ph) / 2, Math.max(6, boxW * 0.34), ph, ph / 2);
    c.fillStyle = mixHex(CARD, o.accent, 0.24);
    c.fill();
    return;
  }
  if (role === 'summary') {
    const barH = b.barH!;
    const barW = b.barW!;
    const top = y + (b.h - b.lines.length * lh) / 2;
    c.font = uiFont(b.px, b.weight);
    c.fillStyle = INK;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    b.lines.forEach((ln, i) => c.fillText(ln, x, top + (i + 0.5) * lh + b.px * 0.03));
    rrPath(c, x + cw - barW, y + (b.h - barH) / 2, barW, barH, barH / 2);
    c.fillStyle = mixHex(CARD, o.accent, 0.32);
    c.fill();
    if (next === 'summary') {
      c.fillStyle = '#E8EDF5';
      c.fillRect(x, y + b.h + gapAfter / 2 - 0.5, cw, 1);
    }
    return;
  }
  if (role === 'item') {
    const tile = b.tile!;
    const ty = y + (b.h - tile) / 2;
    rrPath(c, x, ty, tile, tile, tile * 0.3);
    c.fillStyle = mixHex(CARD, o.accent, 0.14);
    c.fill();
    c.beginPath();
    c.arc(x + tile / 2, ty + tile / 2, tile * 0.17, 0, 6.2832);
    c.fillStyle = o.accent;
    c.fill();
    const top = y + (b.h - b.lines.length * lh) / 2;
    c.font = uiFont(b.px, b.weight);
    c.fillStyle = INK;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    b.lines.forEach((ln, i) => c.fillText(ln, x + tile + 8, top + (i + 0.5) * lh + b.px * 0.03));
    if (next === 'item') {
      c.fillStyle = '#E8EDF5';
      c.fillRect(x, y + b.h + gapAfter / 2 - 0.5, cw, 1);
    }
    return;
  }
  const bw = b.btnW ?? cw;
  const primary = b.part.primary;
  const rad = b.h / 2;
  rrPath(c, x, y, bw, b.h, rad);
  if (primary) {
    c.fillStyle = o.ghost ? mixHex(CARD, o.accent, 0.55) : mixHex(o.accent, INK, 0.08);
    c.fill();
  } else {
    c.fillStyle = mixHex(CARD, o.accent, 0.09);
    c.fill();
    c.save();
    c.strokeStyle = mixHex(CARD, o.accent, 0.78);
    c.lineWidth = 1.3;
    rrPath(c, x, y, bw, b.h, rad);
    c.stroke();
    c.restore();
  }
  const top = y + (b.h - b.lines.length * lh) / 2;
  c.font = uiFont(b.px, b.weight);
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  if (role === 'link') {
    const color = mixHex(o.accent, INK, 0.18);
    c.fillStyle = color;
    const cx = x + cw / 2;
    b.lines.forEach((ln, i) => c.fillText(ln, cx, top + (i + 0.5) * lh + b.px * 0.03));
    const last = b.lines[b.lines.length - 1]!;
    drawGlyph(c, 'arrow-right', cx + c.measureText(last).width / 2 + b.px * 0.72, top + (b.lines.length - 0.5) * lh, b.px * 0.82, color, 1.8);
    c.textAlign = 'left';
    return;
  }
  c.fillStyle = primary ? '#FFFFFF' : mixHex(o.accent, INK, 0.32);
  b.lines.forEach((ln, i) => c.fillText(ln, x + bw / 2, top + (i + 0.5) * lh + b.px * 0.03));
  c.textAlign = 'left';
}

function drawScreenSkeleton(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, bar: number, o: VisualOpts, pad: number): void {
  const y0 = y + bar;
  const ch = h - bar;
  const sideW = Math.min(w * 0.24, 84);
  c.save();
  c.fillStyle = mixHex(CARD, o.accent, 0.07);
  c.fillRect(x, y0, sideW, ch);
  for (let i = 0; i < 3; i++) {
    rrPath(c, x + pad * 0.72, y0 + pad + 4 + i * 17, sideW * (i === 0 ? 0.62 : 0.48), 6, 3);
    c.fillStyle = mixHex(CARD, o.accent, i === 0 ? 0.5 : 0.22);
    c.fill();
  }
  c.restore();
  const cx0 = x + sideW + pad;
  const cw = x + w - pad - cx0;
  if (cw < 20) return;
  const top = y0 + pad;
  const avail = y + h - pad - top;
  const heroH = avail * 0.42;
  rrPath(c, cx0, top, cw, heroH, 8);
  c.fillStyle = mixHex(CARD, o.accent, 0.1);
  c.fill();
  rrPath(c, cx0 + 10, top + 10, Math.max(10, cw * 0.34), 7, 3.5);
  c.fillStyle = mixHex(CARD, o.accent, 0.55);
  c.fill();
  rrPath(c, cx0 + 10, top + heroH - 16, Math.max(8, cw * 0.2), 6, 3);
  c.fillStyle = mixHex(CARD, o.accent, 0.22);
  c.fill();
  const barY = top + heroH + 12;
  if (barY + 8 < y + h - pad) {
    rrPath(c, cx0, barY, cw * 0.86, 7, 3.5);
    c.fillStyle = '#E3EAF4';
    c.fill();
    rrPath(c, cx0, barY + 14, cw * 0.6, 7, 3.5);
    c.fillStyle = '#E9EEF6';
    c.fill();
  }
  const btnH = Math.min(20, Math.max(10, avail * 0.16));
  rrPath(c, cx0, y + h - pad - btnH, Math.min(cw * 0.36, 74), btnH, btnH / 2);
  c.fillStyle = o.accent;
  c.fill();
}

function drawScreen(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lines: string[], o: VisualOpts, pad: number): void {
  const r = Math.min(14, h * 0.14);
  panel(c, x, y, w, h, r, CARD, o);
  const box = barTitle(c, 'screen', o.title, w, h, pad);
  const { bar, radius } = box;
  c.save();
  rrPath(c, x, y, w, h, r);
  c.clip();
  c.fillStyle = '#F0F4FA';
  c.fillRect(x, y, w, bar);
  c.fillStyle = HAIR;
  c.fillRect(x, y + bar - 0.75, w, 0.75);
  c.restore();
  dots(c, x + pad + radius, y + bar / 2, radius);
  paintBarTitle(c, x, y, box, MUTED, o);
  const parts = screenHierarchy(o.title, lines);
  c.save();
  rrPath(c, x, y, w, h, r);
  c.clip();
  if (!parts.length) {
    drawScreenSkeleton(c, x, y, w, h, bar, o, pad);
    c.restore();
    return;
  }
  const cx = x + pad;
  const cw = w - pad * 2;
  const top0 = y + bar + pad * 0.72;
  const avail = y + h - pad * 0.85 - top0;
  if (cw < 24 || avail < 8) {
    c.restore();
    return;
  }
  const { blocks, gaps, top } = screenLayout(c, parts, cw, avail);
  let ry = top0 + top;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]!;
    ry += gaps[i]!;
    paintScreenBlock(c, b, cx, ry, cw, o, blocks[i + 1]?.part.role, gaps[i + 1] ?? 0);
    ry += b.h;
  }
  c.restore();
}

function drawTerminal(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lines: string[], o: VisualOpts, pad: number): void {
  panel(c, x, y, w, h, 14, TERMINAL_BG, o, o.dashed || o.ghost ? TENTATIVE : 'rgba(12,35,64,0.9)');
  const box = barTitle(c, 'terminal', o.title, w, h, pad);
  const { bar, radius } = box;
  dots(c, x + pad + radius, y + bar / 2, radius);
  paintBarTitle(c, x, y, box, '#bdd1ed', o);
  const y0 = y + bar;
  const ch = h - bar - pad * 0.5;
  const rows = lines.length ? lines : [''];
  const rowH = Math.min(26, ch / rows.length);
  const px = Math.max(10, Math.min(13, rowH * 0.52));
  if (rowH < px * 0.9) return;
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  for (let i = 0; i < rows.length; i++) {
    const cy = y0 + pad * 0.35 + rowH * i + rowH / 2;
    c.font = uiFont(px, 700);
    c.fillStyle = AQUA;
    c.fillText('›', x + pad, cy + px * 0.03);
    if (rows[i]) {
      c.font = uiFont(px, 500);
      c.fillStyle = '#DCE7F7';
      c.fillText(ellipsize(c, rows[i]!, w - pad * 2 - px * 1.2, px, 500), x + pad + px * 1.1, cy + px * 0.03);
    } else {
      rrPath(c, x + pad + px * 1.1, cy - px * 0.46, px * 0.5, px * 0.92, 1.5);
      c.fillStyle = AQUA;
      c.fill();
    }
  }
}

function cylinder(c: CanvasRenderingContext2D, cx: number, topCy: number, rx: number, ry: number, layerH: number, fill: string, stroke: string, lw: number): void {
  c.beginPath();
  c.moveTo(cx - rx, topCy);
  c.lineTo(cx - rx, topCy + layerH);
  c.ellipse(cx, topCy + layerH, rx, ry, 0, Math.PI, 0, true);
  c.lineTo(cx + rx, topCy);
  c.closePath();
  c.fillStyle = fill;
  c.fill();
  c.strokeStyle = stroke;
  c.lineWidth = lw;
  c.stroke();
  c.beginPath();
  c.ellipse(cx, topCy, rx, ry, 0, 0, 6.2832);
  c.fillStyle = fill;
  c.fill();
  c.stroke();
}

function drawDatabase(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, v: Visual, lines: string[], o: VisualOpts, pad: number): void {
  panel(c, x, y, w, h, 14, CARD, o);
  const chip = Math.max(24, Math.min(30, h * 0.25));
  const used = header(c, x, y, w, v.icon || 'database', o, pad, chip);
  const y0 = used + Math.min(12, h * 0.06);
  const avail = y + h - pad - y0;
  if (avail < 16) return;
  const layers = 3;
  const rx = lines.length ? Math.max(14, Math.min(32, w * 0.15)) : Math.max(20, Math.min(42, w * 0.2));
  const layerH = Math.max(8, Math.min(22, (avail - 8) / (layers + 0.25)));
  const ry = Math.max(4, layerH * 0.42);
  const totalH = layers * layerH + ry * 2;
  const topCy = y0 + Math.max(0, (avail - totalH) / 2) + ry;
  const cx = lines.length ? x + pad + rx + 2 : x + w / 2;
  for (let i = layers - 1; i >= 0; i--) {
    const cyi = topCy + i * layerH;
    const top = i === 0;
    cylinder(c, cx, cyi, rx, ry, layerH, top ? mixHex(CARD, o.accent, 0.1) : '#F4F7FC', top ? o.accent : '#8EA3C6', top ? 1.8 : 1.4);
  }
  if (lines.length) {
    const tx = cx + rx + 14;
    const tw = x + w - pad - tx;
    if (tw > 20) textRows(c, lines, tx, y0, tw, avail, 12.5, 26, MUTED, o.accent);
  }
}

function drawPerson(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lines: string[], o: VisualOpts, pad: number): void {
  panel(c, x, y, w, h, 16, CARD, o);
  const d = Math.max(26, Math.min(54, h - pad * 2, w * 0.24));
  const ax = x + pad + d / 2;
  const ay = y + h / 2;
  c.beginPath();
  c.arc(ax, ay, d / 2, 0, 6.2832);
  c.fillStyle = mixHex(CARD, o.accent, 0.13);
  c.fill();
  c.save();
  c.beginPath();
  c.arc(ax, ay, d / 2, 0, 6.2832);
  c.clip();
  c.fillStyle = o.accent;
  c.beginPath();
  c.arc(ax, ay - d * 0.13, d * 0.17, 0, 6.2832);
  c.fill();
  c.beginPath();
  c.ellipse(ax, ay + d * 0.66, d * 0.38, d * 0.34, 0, 0, 6.2832);
  c.fill();
  c.restore();
  const tx = ax + d / 2 + 12;
  const tw = x + w - pad - tx;
  if (tw < 24) {
    centeredText(c, o.title, x + w / 2, y + h / 2, w - pad * 2, h - pad * 2, 16, 12, 600, INK, o.cut);
    return;
  }
  if (!lines.length) {
    const f = fitText(c, o.title, tw, h - pad * 2, 17, 12.5, 600, 1.14, 2);
    const lh = f.px * 1.14;
    let ty = ay - ((f.lines.length - 1) * lh) / 2 + f.px * 0.03;
    c.font = uiFont(f.px, 600);
    c.fillStyle = INK;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    for (const ln of f.lines) {
      c.fillText(ln, tx, ty);
      if (o.cut) strikeLine(c, tx + c.measureText(ln).width / 2, ty, c.measureText(ln).width, INK, f.px);
      ty += lh;
    }
    return;
  }
  const f = fitText(c, o.title, tw, h * 0.46, 16, 12.5, 600, 1.12, Infinity);
  const lh = f.px * 1.12;
  let ty = y + pad + f.px * 0.6;
  c.font = uiFont(f.px, 600);
  c.fillStyle = INK;
  c.textAlign = 'left';
  c.textBaseline = 'middle';
  for (const ln of f.lines) {
    if (!o.editing) c.fillText(ln, tx, ty);
    if (!o.editing && o.cut) strikeLine(c, tx + c.measureText(ln).width / 2, ty, c.measureText(ln).width, INK, f.px);
    ty += lh;
  }
  const ry0 = ty - lh * 0.5 + 5;
  textRows(c, lines, tx, ry0, tw, y + h - pad - ry0, 12.5, 24, MUTED);
}

function drawDecision(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lines: string[], o: VisualOpts): void {
  const title = o.title.trim().replace(/\?$/, '').toLowerCase();
  lines = lines.filter(line => line.trim().replace(/\?$/, '').toLowerCase() !== title);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const k = 5;
  const path = (): void => {
    c.beginPath();
    c.moveTo(cx, y + k);
    c.lineTo(x + w - k, cy);
    c.lineTo(cx, y + h - k);
    c.lineTo(x + k, cy);
    c.closePath();
  };
  c.save();
  if (!o.ghost) shadowOn(c);
  path();
  c.fillStyle = mixHex(CARD, o.accent, 0.09);
  c.fill();
  c.restore();
  const tent = o.dashed || o.ghost;
  c.save();
  if (tent) c.setLineDash([7, 5]);
  c.strokeStyle = tent ? TENTATIVE : o.accent;
  c.lineWidth = 1.7;
  c.lineJoin = 'round';
  path();
  c.stroke();
  c.restore();
  if (lines.length) {
    centeredText(c, o.title, cx, cy - h * 0.09, w * 0.56, h * 0.32, 16, 12, 600, INK, o.cut, 1.12);
    c.font = uiFont(10.5, 500);
    c.fillStyle = MUTED;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const maxW = w * 0.46;
    for (let i = 0; i < Math.min(2, lines.length); i++) {
      const yy = cy + h * 0.13 + i * 13;
      if (yy > y + h - 12) break;
      c.fillText(ellipsize(c, lines[i]!, maxW, 10.5, 500), cx, yy);
    }
    c.textAlign = 'left';
  } else {
    centeredText(c, o.title, cx, cy, w * 0.58, h * 0.5, 16, 11.5, 600, INK, o.cut, 1.12);
  }
}

function noteTitle(c: CanvasRenderingContext2D, text: string, w: number, h: number, pad: number) {
  const left = pad + 14;
  const width = w - pad - left;
  const f = fitText(c, text, width, h * .42, 15.5, 12.5, 600, 1.12, Infinity);
  return { ...f, left, width, top: pad + f.px * .04, lh: 1.12, weight: 600, align: 'left' as const };
}

function drawVisualNote(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lines: string[], o: VisualOpts, pad: number): void {
  const cy = y + h / 2;
  c.save();
  panel(c, x, y, w, h, 2, mixHex(CARD, o.accent, .18), o);
  const bx = x + pad;
  rrPath(c, bx, y + pad + 2, 4, h - pad * 2 - 4, 2);
  c.fillStyle = APRICOT;
  c.fill();
  const tx = bx + 14;
  const tw = x + w - pad - tx;
  if (!lines.length) {
    const f = fitText(c, o.title, tw, h - pad * 2, 16, 12.5, 600, 1.14, 2);
    const lh = f.px * 1.14;
    let ty = cy - ((f.lines.length - 1) * lh) / 2 + f.px * 0.03;
    c.font = uiFont(f.px, 600);
    c.fillStyle = INK;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    for (const ln of f.lines) {
      c.fillText(ln, tx, ty);
      if (o.cut) strikeLine(c, tx + c.measureText(ln).width / 2, ty, c.measureText(ln).width, INK, f.px);
      ty += lh;
    }
  } else {
    const f = noteTitle(c, o.title, w, h, pad);
    const lh = f.px * f.lh;
    let ty = y + f.top + lh / 2;
    c.font = uiFont(f.px, f.weight);
    c.fillStyle = INK;
    c.textAlign = 'left';
    c.textBaseline = 'middle';
    for (const ln of f.lines) {
      if (!o.editing) c.fillText(ln, tx, ty);
      if (!o.editing && o.cut) strikeLine(c, tx + c.measureText(ln).width / 2, ty, c.measureText(ln).width, INK, f.px);
      ty += lh;
    }
    const ry0 = ty - lh * 0.5 + 5;
    textRows(c, lines, tx, ry0, tw, y + h - pad - ry0, 12.5, 24, MUTED);
  }
  c.restore();
}

function drawTable(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lines: string[], o: VisualOpts, pad: number): void {
  panel(c, x, y, w, h, 14, CARD, o);
  const box = barTitle(c, 'table', o.title, w, h, pad);
  const { bar } = box;
  c.save();
  rrPath(c, x, y, w, h, 14);
  c.clip();
  c.fillStyle = mixHex(CARD, o.accent, 0.11);
  c.fillRect(x, y, w, bar);
  c.restore();
  paintBarTitle(c, x, y, box, INK, o);
  const y0 = y + bar;
  const avail = y + h - pad * 0.6 - y0;
  if (avail < 12) return;
  if (!lines.length) {
    const rowH = Math.min(28, avail / 3);
    for (let i = 0; i < 3; i++) {
      const ry = y0 + rowH * i + rowH / 2;
      rrPath(c, x + pad, ry - 3.5, (w - pad * 2) * (i === 0 ? 0.7 : i === 1 ? 0.52 : 0.62), 7, 3.5);
      c.fillStyle = i === 0 ? mixHex(CARD, o.accent, 0.2) : '#E6ECF5';
      c.fill();
    }
    return;
  }
  const n = lines.length;
  const rowH = Math.min(30, avail / n);
  const rpx = Math.max(10, Math.min(12.5, rowH * 0.46));
  if (rowH < rpx * 0.9) return;
  for (let i = 0; i < n; i++) {
    const ry = y0 + rowH * i;
    const cy = ry + rowH / 2;
    if (i % 2 === 1) {
      c.fillStyle = '#F6F9FD';
      c.fillRect(x + 1, ry, w - 2, rowH);
    }
    if (i > 0) {
      c.fillStyle = '#EDF1F7';
      c.fillRect(x + pad, ry - 0.5, w - pad * 2, 1);
    }
    const parts = lines[i]!.split('|').map((s) => s.trim());
    c.textBaseline = 'middle';
    if (parts.length >= 2) {
      c.font = uiFont(rpx, 600);
      c.fillStyle = INK;
      c.textAlign = 'left';
      c.fillText(ellipsize(c, parts[0]!, (w - pad * 2) * 0.54, rpx, 600), x + pad, cy + rpx * 0.03);
      c.font = uiFont(rpx, 500);
      c.fillStyle = MUTED;
      c.textAlign = 'right';
      c.fillText(ellipsize(c, parts.slice(1).join(' · '), (w - pad * 2) * 0.4, rpx, 500), x + w - pad, cy + rpx * 0.03);
      c.textAlign = 'left';
    } else {
      c.font = uiFont(rpx, 500);
      c.fillStyle = '#2C405C';
      c.textAlign = 'left';
      c.fillText(ellipsize(c, parts[0]!, w - pad * 2, rpx, 500), x + pad, cy + rpx * 0.03);
    }
  }
}

function drawSketch(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, v: Visual, o: VisualOpts, pad: number): void {
  panel(c, x, y, w, h, 14, CARD, o);
  const titleH = Math.min(30, Math.max(18, h * 0.2));
  const ix = x + pad;
  const iy = y + pad * 0.8;
  const iw = w - pad * 2;
  const ih = h - titleH - pad * 1.5;
  const s = Math.max(0.01, Math.min(iw / 100, ih / 100));
  const ox = ix + (iw - 100 * s) / 2;
  const oy = iy + (ih - 100 * s) / 2;
  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.strokeStyle = o.accent;
  c.fillStyle = o.accent;
  c.lineWidth = Math.max(1.7, Math.min(3.2, s * 1.5));
  if (o.dashed || o.ghost) c.setLineDash([6, 5]);
  for (const raw of v.paths ?? []) {
    if (!Array.isArray(raw) || raw.length < 2) continue;
    const pts: [number, number][] = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const px = Number(raw[i]);
      const py = Number(raw[i + 1]);
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue;
      pts.push([ox + Math.max(0, Math.min(100, px)) * s, oy + Math.max(0, Math.min(100, py)) * s]);
    }
    if (pts.length === 1) {
      c.beginPath();
      c.arc(pts[0]![0], pts[0]![1], c.lineWidth * 0.9, 0, 6.2832);
      c.fill();
      continue;
    }
    c.beginPath();
    c.moveTo(pts[0]![0], pts[0]![1]);
    if (pts.length === 2) c.lineTo(pts[1]![0], pts[1]![1]);
    else {
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i]![0] + pts[i + 1]![0]) / 2;
        const my = (pts[i]![1] + pts[i + 1]![1]) / 2;
        c.quadraticCurveTo(pts[i]![0], pts[i]![1], mx, my);
      }
      c.lineTo(pts[pts.length - 1]![0], pts[pts.length - 1]![1]);
    }
    c.stroke();
  }
  c.restore();
  centeredText(c, o.title, x + w / 2, y + h - titleH / 2 - pad * 0.25, w - pad * 2, titleH, 15.5, 12, 600, INK, o.cut, 1.1);
}

const visualPadding = (w: number) => Math.max(10, Math.min(16, w * 0.06));

export function titleBox(c: CanvasRenderingContext2D, item: Item) {
  const { w, h, text, visual: v } = item;
  const pad = visualPadding(w);
  const fitted = (left: number, width: number, centerY: number, height: number, size: number,
    min: number, lh: number, align: 'left' | 'center' = 'center', maxLines = 4) => {
    const f = fitText(c, text, width, height, size, min, 600, lh, maxLines);
    return { left, width, top: centerY - f.lines.length * f.px * lh / 2, px: f.px, lh, weight: 600, align };
  };
  if (!v) {
    if (item.kind === 'question') return fitted(15, w - 30, h / 2 + 12, h - 48, 24, 12, 1.14);
    if (item.kind === 'constraint') return fitted(34, w - 56, h / 2 + 5, h - 32, 24, 12, 1.14);
    if (item.kind === 'actor') {
      const shift = w >= 130 ? (Math.min(34, h - 24) + 12) / 2 : 0;
      const width = w - (w >= 130 ? 78 : 28);
      return fitted((w - width) / 2 + shift, width, h / 2, h - 22, 24, 12, 1.14);
    }
    return;
  }
  if (w < 132 || h < 84 || item.kind === 'ellipse' || item.kind === 'text') return;
  const details = v.lines?.some(Boolean);
  switch (v.shape) {
    case 'note':
      return details ? noteTitle(c, text, w, h, pad) : undefined;
    case 'database':
    case 'card': {
      const database = v.shape === 'database';
      const chip = database ? Math.max(24, Math.min(30, h * .25)) : Math.max(24, Math.min(32, h * .26));
      if (!database && !details) return v.icon
        ? fitted(pad, w - 2 * pad, h / 2 + chip / 2 + 6, h / 2 - chip / 2 - 2, 17, 12.5, 1.14)
        : fitted(pad, w - 2 * pad, h / 2, h - 2 * pad, 18, 12.5, 1.14);
      return headerBox(c, text, w, pad, chip, database ? v.icon || 'database' : v.icon);
    }
    case 'person': {
      const left = pad + Math.max(26, Math.min(54, h - 2 * pad, w * .24)) + 12;
      const width = w - pad - left;
      if (!details) return fitted(left, width, h / 2, h - 2 * pad, 17, 12.5, 1.14, 'left', 2);
      const f = fitted(left, width, 0, h * .46, 16, 12.5, 1.12, 'left', Infinity);
      return { ...f, top: pad + f.px * .04 };
    }
    case 'screen':
    case 'terminal':
    case 'table':
      return barTitle(c, v.shape, text, w, h, pad);
    case 'sketch': {
      const height = Math.min(30, Math.max(18, h * .2));
      return fitted(pad, w - 2 * pad, h - height / 2 - pad * .25, height, 15.5, 12, 1.1);
    }
    case 'decision':
      return details ? fitted(w * .22, w * .56, h * .41, h * .32, 16, 12, 1.12)
        : fitted(w * .21, w * .58, h / 2, h * .5, 16, 11.5, 1.12);
  }
}

function flowTitle(v: Visual) {
  return ['screen', 'table', 'terminal', 'database'].includes(v.shape) || (['note', 'person', 'card'].includes(v.shape) && v.lines?.some(Boolean));
}

export function titleHeight(c: CanvasRenderingContext2D, shown: Item) {
  const item = displayItem(shown);
  const v = item.visual;
  if (!v || !flowTitle(v)) return item.h;
  let height = item.h;
  for (let pass = 0; pass < 4; pass++) {
    const box = titleBox(c, { ...item, h: height });
    if (!box) break;
    const rows = wrapText(c, item.text, box.width, box.px, box.weight, Infinity).length;
    const required = Math.ceil(box.top + box.lh * box.px * rows + visualPadding(item.w) + 12 + Math.max(1, v.lines?.length ?? 0) * 18);
    if (required <= height) break;
    height = required;
  }
  return height;
}

export function drawVisual(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, v: Visual, o: VisualOpts): void {
  if (o.editing && !flowTitle(v)) o = { ...o, title: '' };
  const lines = (v.lines ?? []).map((s) => String(s ?? '')).filter((s) => s.length > 0);
  const pad = visualPadding(w);
  c.save();
  switch (v.shape) {
    case 'screen':
      drawScreen(c, x, y, w, h, lines, o, pad);
      break;
    case 'terminal':
      drawTerminal(c, x, y, w, h, lines, o, pad);
      break;
    case 'database':
      drawDatabase(c, x, y, w, h, v, lines, o, pad);
      break;
    case 'person':
      drawPerson(c, x, y, w, h, lines, o, pad);
      break;
    case 'decision':
      drawDecision(c, x, y, w, h, lines, o);
      break;
    case 'note':
      drawVisualNote(c, x, y, w, h, lines, o, pad);
      break;
    case 'table':
      drawTable(c, x, y, w, h, lines, o, pad);
      break;
    case 'sketch':
      drawSketch(c, x, y, w, h, v, o, pad);
      break;
    default:
      drawVisualCard(c, x, y, w, h, v, lines, o, pad);
  }
  c.restore();
}
