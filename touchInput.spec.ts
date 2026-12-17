import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';

const BASE_URL = 'http://127.0.0.1:5184';
const STORAGE_KEY = 'spoke.workspace.v1';
const PROVIDERS_KEY = 'spoke.providers.v2';
const VAULT_PATTERN = /\/__spoke\/vault(?:\?.*)?$/;

test.use({
  baseURL: BASE_URL,
  channel: 'chrome',
  viewport: { width: 1440, height: 900 },
  hasTouch: true,
});

type Pt = { x: number; y: number };
type TouchType = 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel';
type Finger = Pt & { id: number };
type Net = { external: string[]; vault: string[]; mutating: string[]; blocked: string[] };
type StoredItem = {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text?: string;
  visual?: { paths?: number[][] };
};
type StoredBoard = {
  items: StoredItem[];
  edges: unknown[];
  past: number;
  future: number;
};

async function isolate(page: Page): Promise<Net> {
  const net: Net = { external: [], vault: [], mutating: [], blocked: [] };
  await page.addInitScript((key) => {
    window.localStorage.setItem(key, JSON.stringify({ engine: 'local', voice: 'browser' }));
  }, PROVIDERS_KEY);
  page.on('request', (request) => {
    const url = request.url();
    const method = request.method();
    if (/^https?:/i.test(url) && !url.startsWith(BASE_URL)) net.external.push(`${method} ${url}`);
    if (VAULT_PATTERN.test(url)) {
      net.vault.push(`${method} ${url}`);
      return;
    }
    if (url.startsWith(BASE_URL) && method !== 'GET' && method !== 'HEAD') net.mutating.push(`${method} ${url}`);
  });
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = request.url();
    if (!/^https?:/i.test(url)) {
      await route.continue();
      return;
    }
    if (!url.startsWith(BASE_URL)) {
      await route.abort();
      return;
    }
    if (VAULT_PATTERN.test(url)) {
      if (request.method() !== 'POST') {
        await route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
        return;
      }
      let revision: unknown = null;
      try {
        revision = (request.postDataJSON() as { revision?: unknown }).revision ?? null;
      } catch {
        revision = null;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, revision }) });
      return;
    }
    if (request.method() === 'GET' && /^\/__spoke\/(engines|local-voice|providers)$/.test(new URL(url).pathname)) {
      await route.fulfill({ json: {} });
      return;
    }
    if (url.includes('/__spoke/')) {
      net.blocked.push(`${request.method()} ${url}`);
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
      return;
    }
    await route.continue();
  });
  return net;
}

function expectIsolated(net: Net): void {
  expect(net.external).toEqual([]);
  expect(net.blocked).toEqual([]);
  expect(net.mutating).toEqual([]);
  expect(net.vault.filter((entry) => entry !== `POST ${BASE_URL}/__spoke/vault`)).toEqual([]);
}

type App = { cdp: CDPSession; tools: Locator; canvas: Locator; reloads: { count: number } };

async function openApp(page: Page): Promise<App> {
  await page.goto('/');
  const tools = page.getByRole('navigation', { name: 'Drawing tools' });
  const canvas = page.locator('canvas');
  await expect(tools).toBeVisible();
  await expect(canvas).toBeVisible();
  const reloads = { count: 0 };
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) reloads.count += 1;
  });
  const cdp = await page.context().newCDPSession(page);
  return { cdp, tools, canvas, reloads };
}

async function sendTouch(cdp: CDPSession, type: TouchType, points: Finger[]): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((point) => ({ x: point.x, y: point.y, id: point.id, radiusX: 6, radiusY: 6, force: 1 })),
  });
}

async function touchTap(cdp: CDPSession, point: Pt): Promise<void> {
  await sendTouch(cdp, 'touchStart', [{ ...point, id: 1 }]);
  await sendTouch(cdp, 'touchEnd', []);
}

function line(from: Pt, to: Pt, steps: number): Pt[] {
  const points: Pt[] = [{ ...from }];
  for (let i = 1; i <= steps; i++) {
    points.push({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
  }
  return points;
}

async function touchDrag(cdp: CDPSession, from: Pt, to: Pt, steps = 12): Promise<void> {
  const path = line(from, to, steps);
  await sendTouch(cdp, 'touchStart', [{ ...path[0], id: 1 }]);
  for (const point of path.slice(1)) await sendTouch(cdp, 'touchMove', [{ ...point, id: 1 }]);
  await sendTouch(cdp, 'touchEnd', []);
}

async function touchStroke(cdp: CDPSession, points: Pt[]): Promise<void> {
  await sendTouch(cdp, 'touchStart', [{ ...points[0], id: 1 }]);
  for (const point of points.slice(1)) await sendTouch(cdp, 'touchMove', [{ ...point, id: 1 }]);
  await sendTouch(cdp, 'touchEnd', []);
}

async function twoFinger(cdp: CDPSession, first: Pt[], second: Pt[]): Promise<void> {
  await sendTouch(cdp, 'touchStart', [{ ...first[0], id: 1 }]);
  await sendTouch(cdp, 'touchStart', [{ ...first[0], id: 1 }, { ...second[0], id: 2 }]);
  for (let i = 1; i < first.length; i++) {
    await sendTouch(cdp, 'touchMove', [{ ...first[i], id: 1 }, { ...second[i], id: 2 }]);
  }
  await sendTouch(cdp, 'touchEnd', []);
}

async function readBoard(page: Page): Promise<StoredBoard | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const data = JSON.parse(raw) as { activeId?: string; boards?: { id: string; board: { items: unknown[]; edges: unknown[] }; past?: unknown[]; future?: unknown[] }[] };
    const docs = data.boards ?? [];
    const doc = docs.find((entry) => entry.id === data.activeId) ?? docs[0];
    if (!doc) return null;
    return { items: doc.board.items, edges: doc.board.edges, past: (doc.past ?? []).length, future: (doc.future ?? []).length };
  }, STORAGE_KEY) as Promise<StoredBoard | null>;
}

async function waitForItems(page: Page, count: number): Promise<StoredBoard> {
  await expect.poll(async () => (await readBoard(page))?.items.length ?? -1).toBe(count);
  return (await readBoard(page))!;
}

async function waitSaved(page: Page): Promise<void> {
  await expect(page.locator('.save-status')).toHaveText('Saved');
}

function selectionBar(page: Page): Locator {
  return page.getByRole('toolbar', { name: 'Selected thoughts' });
}

function undoButton(page: Page): Locator {
  return page.getByRole('group', { name: 'Undo and redo' }).getByRole('button', { name: 'Undo' });
}

function redoButton(page: Page): Locator {
  return page.getByRole('group', { name: 'Undo and redo' }).getByRole('button', { name: 'Redo' });
}

async function zoomPercent(page: Page): Promise<number> {
  const label = (await page.locator('.zoom-value').textContent()) ?? '';
  return Number(label.replace(/[^0-9]/g, ''));
}

async function drawRectangleWithTouch(cdp: CDPSession, tools: Locator): Promise<void> {
  await tools.getByRole('button', { name: 'Rectangle', exact: true }).tap();
  await touchDrag(cdp, { x: 600, y: 320 }, { x: 800, y: 440 }, 12);
}

test('touch drag draws a rectangle and a freehand stroke', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('spoke.editor.v1', JSON.stringify({ snap: true })));
  const net = await isolate(page);
  const { cdp, tools, reloads } = await openApp(page);
  await drawRectangleWithTouch(cdp, tools);
  const first = await waitForItems(page, 1);
  const rect = first.items[0];
  expect(rect.kind).toBe('card');
  expect(rect.w).toBeGreaterThanOrEqual(168);
  expect(rect.w).toBeLessThanOrEqual(216);
  expect(rect.h).toBeGreaterThanOrEqual(96);
  expect(rect.h).toBeLessThanOrEqual(144);
  expect(Math.abs(rect.x % 24)).toBe(0);
  expect(Math.abs(rect.y % 24)).toBe(0);
  await expect(tools.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(selectionBar(page)).toBeVisible();
  await expect(page.locator('.zoom-value')).toHaveText('100%');
  await waitSaved(page);

  const pen = tools.getByRole('button', { name: 'Draw', exact: true });
  const penBox = (await pen.boundingBox())!;
  await touchTap(cdp, { x: penBox.x + penBox.width / 2, y: penBox.y + penBox.height / 2 });
  await expect(pen).toHaveAttribute('aria-pressed', 'true');
  await expect(selectionBar(page)).toBeHidden();
  const stroke: Pt[] = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    stroke.push({ x: 560 + t * 300, y: 580 - Math.sin(t * Math.PI) * 90 });
  }
  await touchStroke(cdp, stroke);
  const second = await waitForItems(page, 2);
  const ink = second.items[1];
  expect(ink.kind).toBe('ink');
  expect(ink.visual?.paths?.[0]?.length ?? 0).toBeGreaterThan(8);
  expect(ink.w).toBeGreaterThan(250);
  expect(ink.h).toBeGreaterThan(70);
  await expect(pen).toHaveAttribute('aria-pressed', 'true');
  await waitSaved(page);
  expect(reloads.count).toBe(0);
  expectIsolated(net);
});

test('touch tap selects, drag moves, undo and redo step one edit at a time', async ({ page }) => {
  const net = await isolate(page);
  const { cdp, tools, canvas, reloads } = await openApp(page);
  await drawRectangleWithTouch(cdp, tools);
  const created = await waitForItems(page, 1);
  const original = created.items[0];
  await waitSaved(page);
  const box = (await canvas.boundingBox())!;
  const originX = box.x + box.width / 2;
  const originY = box.y + box.height / 2;
  const center = { x: originX + original.x + original.w / 2, y: originY + original.y + original.h / 2 };

  await expect(selectionBar(page)).toBeVisible();
  await touchTap(cdp, { x: 1180, y: 680 });
  await expect(selectionBar(page)).toBeHidden();

  await touchTap(cdp, center);
  await expect(selectionBar(page)).toBeVisible();
  await touchTap(cdp, { x: 1180, y: 680 });
  await expect(selectionBar(page)).toBeHidden();
  await touchTap(cdp, { x: center.x - 40, y: center.y - 20 });
  await expect(selectionBar(page)).toBeVisible();

  const delta = { x: 144, y: 96 };
  const path = line(center, { x: center.x + delta.x, y: center.y + delta.y }, 12);
  await sendTouch(cdp, 'touchStart', [{ ...path[0], id: 1 }]);
  for (const point of path.slice(1)) {
    await sendTouch(cdp, 'touchMove', [{ ...point, id: 1 }]);
    await expect(selectionBar(page)).toBeHidden();
  }
  await sendTouch(cdp, 'touchEnd', []);
  await expect.poll(async () => (await readBoard(page))!.items[0]).toMatchObject({ x: original.x + delta.x, y: original.y + delta.y });
  await waitSaved(page);
  await expect(selectionBar(page)).toBeVisible();
  const moved = (await readBoard(page))!.items[0];
  expect(moved.id).toBe(original.id);
  expect(moved.w).toBe(original.w);
  expect(moved.h).toBe(original.h);

  await undoButton(page).tap();
  await expect.poll(async () => (await readBoard(page))!.items[0]).toMatchObject({ x: original.x, y: original.y });
  await expect.poll(async () => (await readBoard(page))!.items.length).toBe(1);
  await waitSaved(page);

  await redoButton(page).tap();
  await expect.poll(async () => (await readBoard(page))!.items[0]).toMatchObject({ x: original.x + delta.x, y: original.y + delta.y });
  await waitSaved(page);

  await touchTap(cdp, { x: 1180, y: 680 });
  await expect(selectionBar(page)).toBeHidden();
  const topLeft = { x: originX + moved.x - 24, y: originY + moved.y - 24 };
  const bottomRight = { x: originX + moved.x + moved.w + 24, y: originY + moved.y + moved.h + 24 };
  const marquee = line(topLeft, bottomRight, 10);
  await sendTouch(cdp, 'touchStart', [{ ...marquee[0], id: 1 }]);
  for (const point of marquee.slice(1)) await sendTouch(cdp, 'touchMove', [{ ...point, id: 1 }]);
  await expect(selectionBar(page)).toBeHidden();
  await sendTouch(cdp, 'touchEnd', []);
  await expect(selectionBar(page)).toBeVisible();
  expect((await readBoard(page))!.items[0]).toMatchObject({ x: moved.x, y: moved.y });
  expect(reloads.count).toBe(0);
  expectIsolated(net);
});

test('a finger moves a selected card by its edge, resizes by a corner and connects only with Arrow', async ({ page }) => {
  const net = await isolate(page);
  const { cdp, tools, reloads } = await openApp(page);
  await drawRectangleWithTouch(cdp, tools);
  const original = (await waitForItems(page, 1)).items[0];
  await touchDrag(cdp, { x: 800, y: 380 }, { x: 900, y: 380 });
  await expect.poll(async () => (await readBoard(page))?.items).toEqual([{ ...original, x: original.x + 100 }]);
  await touchDrag(cdp, { x: 915, y: 440 }, { x: 950, y: 480 });
  await expect.poll(async () => (await readBoard(page))?.items[0]).toMatchObject({ w: 250, h: 160 });
  await tools.getByRole('button', { name: 'Rectangle', exact: true }).tap();
  await touchDrag(cdp, { x: 1100, y: 320 }, { x: 1300, y: 480 });
  const second = (await waitForItems(page, 2)).items[1];
  await tools.getByRole('button', { name: 'Arrow', exact: true }).tap();
  await touchDrag(cdp, { x: 965, y: 400 }, { x: 1085, y: 400 });
  await expect.poll(async () => (await readBoard(page))?.edges).toEqual([
    expect.objectContaining({ from: original.id, to: second.id, startPort: 'right', endPort: 'left' }),
  ]);
  expect(reloads.count).toBe(0);
  expectIsolated(net);
});

test('two-finger pinch zooms around its midpoint and two-finger drag pans without editing the board', async ({ page }) => {
  const net = await isolate(page);
  const { cdp, tools, reloads } = await openApp(page);
  await drawRectangleWithTouch(cdp, tools);
  const created = await waitForItems(page, 1);
  await waitSaved(page);
  const snapshot = JSON.stringify(created.items);
  const historyBefore = created.past;
  expect(await zoomPercent(page)).toBe(100);

  await twoFinger(cdp, line({ x: 500, y: 600 }, { x: 400, y: 600 }, 10), line({ x: 700, y: 600 }, { x: 800, y: 600 }, 10));
  await expect.poll(() => zoomPercent(page)).toBe(200);
  const afterZoom = (await readBoard(page))!;
  expect(JSON.stringify(afterZoom.items)).toBe(snapshot);
  expect(afterZoom.past).toBe(historyBefore);
  expect(afterZoom.future).toBe(0);

  await touchTap(cdp, { x: 900, y: 200 });
  await expect(selectionBar(page)).toBeVisible();
  await touchTap(cdp, { x: 700, y: 390 });
  await expect(selectionBar(page)).toBeHidden();

  await twoFinger(cdp, line({ x: 400, y: 600 }, { x: 500, y: 600 }, 10), line({ x: 800, y: 600 }, { x: 700, y: 600 }, 10));
  await expect.poll(() => zoomPercent(page)).toBe(100);
  await touchTap(cdp, { x: 900, y: 200 });
  await expect(selectionBar(page)).toBeHidden();

  await twoFinger(cdp, line({ x: 500, y: 650 }, { x: 620, y: 710 }, 8), line({ x: 700, y: 650 }, { x: 820, y: 710 }, 8));
  await expect.poll(() => zoomPercent(page)).toBe(100);
  const afterPan = (await readBoard(page))!;
  expect(JSON.stringify(afterPan.items)).toBe(snapshot);
  expect(afterPan.past).toBe(historyBefore);

  await touchTap(cdp, { x: 696, y: 390 });
  await expect(selectionBar(page)).toBeHidden();
  await touchTap(cdp, { x: 816, y: 450 });
  await expect(selectionBar(page)).toBeVisible();

  await twoFinger(cdp, line({ x: 816, y: 450 }, { x: 766, y: 450 }, 10), line({ x: 1016, y: 450 }, { x: 1066, y: 450 }, 10));
  await expect.poll(() => zoomPercent(page)).toBe(150);
  const afterPinchOnItem = (await readBoard(page))!;
  expect(JSON.stringify(afterPinchOnItem.items)).toBe(snapshot);
  expect(afterPinchOnItem.past).toBe(historyBefore);
  await waitSaved(page);
  expect(reloads.count).toBe(0);
  expectIsolated(net);
});
