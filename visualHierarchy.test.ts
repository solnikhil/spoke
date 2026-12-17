import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { drawVisual, screenHierarchy, titleBox } from './visual.ts';
import type { Visual, VisualOpts } from './visual.ts';

type Drawn = { text: string; x: number; y: number; font: string; fill: string; align: string };

const pxOf = (font: string): number => Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 12);
const weightOf = (font: string): number => Number(/^(\d+)/.exec(font)?.[1] ?? 500);

function textWidth(font: string, text: string): number {
  const px = pxOf(font);
  const bold = weightOf(font) >= 600 ? 1.04 : 1;
  let w = 0;
  for (const ch of text) {
    if (ch === ' ') w += 0.28;
    else if ("il.,;:'!|".includes(ch)) w += 0.28;
    else if ('mwMW'.includes(ch)) w += 0.86;
    else if (ch >= 'A' && ch <= 'Z') w += 0.66;
    else w += 0.54;
  }
  return w * px * bold;
}

class FakeContext {
  font = '500 12px sans-serif';
  fillStyle = '#000';
  strokeStyle = '#000';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  shadowColor = '';
  shadowBlur = 0;
  shadowOffsetY = 0;
  drawn: Drawn[] = [];
  rects: { x: number; y: number; w: number; h: number; fill: string }[] = [];
  save(): void {}
  restore(): void {}
  translate(): void {}
  setLineDash(): void {}
  beginPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  arc(): void {}
  arcTo(): void {}
  ellipse(): void {}
  quadraticCurveTo(): void {}
  clip(): void {}
  fill(): void {}
  stroke(): void {}
  createLinearGradient(): never {
    throw new Error('gradients are not allowed');
  }
  createRadialGradient(): never {
    throw new Error('gradients are not allowed');
  }
  createConicGradient(): never {
    throw new Error('gradients are not allowed');
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.rects.push({ x, y, w, h, fill: String(this.fillStyle) });
  }
  fillText(text: string, x: number, y: number): void {
    this.drawn.push({ text: String(text), x, y, font: this.font, fill: String(this.fillStyle), align: this.textAlign });
  }
  measureText(text: string): { width: number } {
    return { width: textWidth(this.font, String(text)) };
  }
}

const asCanvas = (ctx: FakeContext): CanvasRenderingContext2D => ctx as unknown as CanvasRenderingContext2D;
const opts = (title: string, editing = false): VisualOpts => ({ title, accent: '#2B4CE0', dashed: false, cut: false, ghost: false, editing });
const padOf = (w: number): number => Math.max(10, Math.min(16, w * 0.06));
const squash = (s: string): string => s.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, ' ').trim();

type RunItem = { text: string; w: number; h: number; visual: Visual };
const run = JSON.parse(fs.readFileSync(new URL('./nexus-run-01.json', import.meta.url), 'utf8')) as unknown;
const screens: RunItem[] = [];
const seen = new Set<string>();
const walk = (node: unknown): void => {
  if (!node || typeof node !== 'object') return;
  const obj = node as Record<string, unknown>;
  const v = obj.visual as Visual | undefined;
  if (v && typeof v === 'object' && v.shape === 'screen') {
    const key = JSON.stringify([obj.text, obj.w, obj.h, v]);
    if (!seen.has(key)) {
      seen.add(key);
      screens.push({ text: String(obj.text), w: Number(obj.w), h: Number(obj.h), visual: v });
    }
  }
  for (const k of Object.keys(obj)) if (k !== 'visual') walk(obj[k]);
};
walk(run);

test('real run screens classify into heading, field, summary, item and action roles', () => {
  const role = (title: string, lines: string[]) => screenHierarchy(title, lines).map((p) => `${p.role}:${p.label}${p.primary ? '!' : ''}`);
  assert.deepEqual(role('Cart screen', ['Cart items', 'Quantity / remove', 'Order total', 'Checkout button']), [
    'heading:Cart items',
    'item:Quantity / remove',
    'summary:Order total',
    'button:Checkout!',
  ]);
  assert.deepEqual(role('Sign in screen', ['Email', 'Password', 'Sign in', 'Create account link']), [
    'field:Email',
    'field:Password',
    'button:Sign in!',
    'link:Create account',
  ]);
  assert.deepEqual(role('Payment screen', ['Delivery address', 'Payment method', 'Card details', 'Order total', 'Pay now']), [
    'field:Delivery address',
    'field:Payment method',
    'field:Card details',
    'summary:Order total',
    'button:Pay now!',
  ]);
  assert.deepEqual(role('Confirmation screen', ['Order confirmed', 'Order number', 'Email receipt', 'Continue shopping']), [
    'heading:Order confirmed',
    'summary:Order number',
    'summary:Email receipt',
    'button:Continue shopping!',
  ]);
  assert.deepEqual(role('Appointment calendar screen', ['Appointment calendar', 'Week / day view', 'Booked appointments', 'Select a slot']), [
    'heading:Appointment calendar',
    'hint:Week / day view',
    'item:Booked appointments',
    'button:Select a slot!',
  ]);
  assert.deepEqual(role('Waitlist join prompt when a day is fully booked', ['Day is fully booked', 'Join the waitlist', 'Your name', 'Your phone number', 'Notify me']), [
    'heading:Day is fully booked',
    'button:Join the waitlist',
    'field:Your name',
    'field:Your phone number',
    'button:Notify me!',
  ]);
  assert.deepEqual(role('Services list screen', ['My services', 'Full groom', 'Nail trim', 'Add service']), [
    'heading:My services',
    'item:Full groom',
    'item:Nail trim',
    'button:Add service!',
  ]);
  assert.deepEqual(role('Admin view listing every groomer', ['Admin view', 'Every groomer listed', 'Groomer name', 'Open groomer']), [
    'heading:Admin view',
    'hint:Every groomer listed',
    'summary:Groomer name',
    'link:Open groomer',
  ]);
  assert.deepEqual(role('Public booking page for each groomer', ['Public booking page', 'Groomer name', 'Services offered', 'Available slots', 'Book appointment']), [
    'heading:Public booking page',
    'summary:Groomer name',
    'summary:Services offered',
    'item:Available slots',
    'button:Book appointment!',
  ]);
  assert.deepEqual(role('Pay deposit when booking', ['Choose a slot', 'Pay deposit', 'Booking confirmed']), [
    'button:Choose a slot',
    'button:Pay deposit!',
    'summary:Booking confirmed',
  ]);
  assert.deepEqual(role('Groomer sign-up screen', ['Groomer sign-up', 'Account details', 'Continue']), [
    'heading:Groomer sign-up',
    'field:Account details',
    'button:Continue!',
  ]);
  assert.deepEqual(role("Client profile with the dog's name, breed and vet", ['Client profile', "Dog's name", 'Breed', 'Vet', 'Save']), [
    'heading:Client profile',
    "field:Dog's name",
    'field:Breed',
    'field:Vet',
    'button:Save!',
  ]);
  assert.deepEqual(role('Checkout screen where clients pay for the appointment', ['Checkout', 'Appointment summary', 'Pay now', 'Redirects to Stripe Checkout']), [
    'heading:Checkout',
    'summary:Appointment summary',
    'button:Pay now!',
    'hint:Redirects to Stripe Checkout',
  ]);
});

test('every real run screen has a varied hierarchy and one primary action when it has buttons', () => {
  assert.ok(screens.length >= 20, `expected real screens, got ${screens.length}`);
  for (const s of screens) {
    const parts = screenHierarchy(s.text, s.visual.lines ?? []);
    const lines = (s.visual.lines ?? []).filter(Boolean);
    assert.equal(parts.length, lines.length, `${s.text}: every line keeps a role`);
    assert.ok(new Set(parts.map((p) => p.role)).size >= 2, `${s.text}: flat hierarchy`);
    const buttons = parts.filter((p) => p.role === 'button');
    assert.equal(buttons.filter((p) => p.primary).length, buttons.length ? 1 : 0, `${s.text}: primary action count`);
    if (buttons.length) assert.equal(parts.filter((p) => p.role === 'button').pop()?.primary, true, `${s.text}: final action is not the primary`);
    for (const line of lines) {
      const norm = squash(line).replace(/ (button|link)$/, '');
      assert.ok(parts.some((p) => squash(p.label) === norm), `${s.text}: missing ${line}`);
    }
  }
});

test('rendered screens show full labels without ellipsis or overflow', () => {
  for (const s of screens) {
    const ctx = new FakeContext();
    drawVisual(asCanvas(ctx), 40, 30, s.w, s.h, s.visual, opts(s.text));
    const texts = ctx.drawn.filter((d) => d.text.trim().length > 0);
    assert.ok(texts.length > 0, `${s.text}: nothing drawn`);
    for (const d of texts) assert.equal(d.text.includes('…'), false, `${s.text}: truncated ${d.text}`);
    const joined = squash(texts.map((d) => d.text).join(' '));
    for (const part of screenHierarchy(s.text, s.visual.lines ?? [])) {
      assert.ok(joined.includes(squash(part.label)), `${s.text}: ${part.role} "${part.label}" not fully drawn in "${joined}"`);
    }
    for (const d of texts) {
      const w = textWidth(d.font, d.text);
      const left = d.align === 'center' ? d.x - w / 2 : d.align === 'right' ? d.x - w : d.x;
      assert.ok(left >= 40 + padOf(s.w) - 0.75, `${s.text}: "${d.text}" crosses left padding at ${left}`);
      assert.ok(left + w <= 40 + s.w - padOf(s.w) + 1, `${s.text}: "${d.text}" crosses right padding at ${left + w}`);
      assert.ok(d.y - pxOf(d.font) / 2 >= 30, `${s.text}: "${d.text}" above panel`);
      assert.ok(d.y + pxOf(d.font) / 2 <= 30 + s.h + 0.5, `${s.text}: "${d.text}" below panel`);
    }
  }
});

test('screen title editing geometry is unchanged', () => {
  const ctx = new FakeContext();
  const item = { w: 300, h: 220, text: 'Cart screen', visual: { shape: 'screen', lines: ['Cart items', 'Quantity / remove', 'Order total', 'Checkout button'] } } as never;
  const box = titleBox(asCanvas(ctx), item)!;
  assert.ok(Math.abs(box.left - 57.6) < 1e-6);
  assert.ok(Math.abs(box.width - 226.4) < 1e-6);
  assert.ok(Math.abs(box.top - 8.375) < 1e-6);
  assert.equal(box.px, 12.5);
  assert.equal(box.lh, 1.22);
  assert.equal(box.weight, 600);
  assert.equal(box.align, 'left');
  assert.equal(box.radius, 4);
  assert.equal(box.bar, 32);
  assert.deepEqual(box.lines, ['Cart screen']);
  const live = new FakeContext();
  drawVisual(asCanvas(live), 0, 0, 300, 220, item.visual, opts('Cart screen'));
  assert.ok(live.drawn.some((d) => d.text === 'Cart screen'), 'title should paint when not editing');
  const editing = new FakeContext();
  drawVisual(asCanvas(editing), 0, 0, 300, 220, item.visual, opts('Cart screen', true));
  assert.equal(editing.drawn.some((d) => d.text === 'Cart screen'), false, 'title is hidden while editing');
  assert.ok(editing.drawn.some((d) => d.text === 'Cart items'));
  assert.ok(editing.drawn.some((d) => d.text === 'Checkout'));
  assert.deepEqual(editing.rects.filter((r) => r.h === 32).length > 0, true);
});

test('other visual shapes still render without gradients', () => {
  const visuals: Visual[] = [
    { shape: 'card', icon: 'star', lines: ['Loyalty points', 'For regular customers'] },
    { shape: 'terminal', icon: 'mail', lines: ['Welcome email', 'Sent after signup'] },
    { shape: 'database', icon: 'database', lines: ['orders', 'order items'] },
    { shape: 'person', icon: 'user', lines: ['Customer', 'Books a groom'] },
    { shape: 'decision', icon: 'git-branch', lines: ['Already signed in?'] },
    { shape: 'note', icon: 'file-text', lines: ['Two solo founders', 'No PCI certification'] },
    { shape: 'table', lines: ['Free | Pro', 'Seats | 1 | 10'] },
    { shape: 'sketch', icon: 'pen', lines: ['Sketch'], paths: [[10, 20, 40, 30, 70, 80]] },
    { shape: 'screen', icon: 'layout', lines: [] },
  ];
  for (const v of visuals) {
    const ctx = new FakeContext();
    drawVisual(asCanvas(ctx), 0, 0, 300, 200, v, opts(v.shape === 'sketch' ? 'Sketch' : 'Sample'));
    assert.ok(ctx.drawn.length + ctx.rects.length > 0, `${v.shape}: nothing drawn`);
  }
  const tiny = new FakeContext();
  drawVisual(asCanvas(tiny), 0, 0, 132, 84, { shape: 'screen', lines: ['Email', 'Password', 'Sign in'] }, opts('Sign in'));
  for (const d of tiny.drawn) assert.equal(d.text.includes('…'), false, 'tiny screen truncated');
});
