import { expect, test, type Download, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const BASE_URL = 'http://127.0.0.1:5184';
const STORAGE_KEY = 'spoke.workspace.v1';
const VAULT_PATTERN = /\/__spoke\/vault(?:\?.*)?$/;
const THOUGHT = 'Add an offline mode for commuters';
const SHORTCUT_THOUGHT = 'Add a booking reminder for students';
const PLAN_INTENT = 'plan only — propose an approach for the scoped work; do not implement it';
const CRITIQUE_INTENT =
  'critique — stress-test this thinking, surface risks and name what is missing or unclear';
const EXPECTED_BRIEF = [
  '# Untitled board',
  '',
  `Intent: ${PLAN_INTENT}`,
  'Scope: whole board (1 included)',
  '',
  '## Requirements and constraints',
  `- ${THOUGHT}`,
  '',
].join('\n');
const NEW_BOARD_TOAST =
  'New blank board ready. Type a thought, or open the board name to rename it.';

test.use({
  baseURL: BASE_URL,
  channel: 'chrome',
  viewport: { width: 1440, height: 900 },
});

async function prepareLocalPage(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'spoke.providers.v2',
      JSON.stringify({ engine: 'local', voice: 'browser' }),
    );
  });
  await page.route(VAULT_PATTERN, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false }),
      });
      return;
    }
    let revision: unknown = null;
    try {
      const payload = request.postDataJSON() as { revision?: unknown };
      revision = payload.revision ?? null;
    } catch {
      revision = null;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, revision }),
    });
  });
}

function trackNetwork(page: Page) {
  const mutating: string[] = [];
  const vault: string[] = [];
  const external: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (request.method() !== 'GET' && request.method() !== 'HEAD') {
      if (VAULT_PATTERN.test(url)) vault.push(`${request.method()} ${url}`);
      else mutating.push(`${request.method()} ${url}`);
    }
    if (/^https?:/i.test(url) && !url.startsWith(BASE_URL)) {
      external.push(`${request.method()} ${url}`);
    }
  });
  return { mutating, vault, external };
}

function expectOnlyVaultBackups(net: ReturnType<typeof trackNetwork>): void {
  expect(net.mutating).toEqual([]);
  expect(net.vault.filter((entry) => entry !== `POST ${BASE_URL}/__spoke/vault`)).toEqual([]);
  expect(net.external).toEqual([]);
}

function undoButton(page: Page): Locator {
  return page.getByRole('group', { name: 'Undo and redo' }).getByRole('button', { name: 'Undo' });
}

function redoButton(page: Page): Locator {
  return page.getByRole('group', { name: 'Undo and redo' }).getByRole('button', { name: 'Redo' });
}

async function openNotebook(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Transcript, outline and history' }).click();
  const panel = page.locator('#spoke-panel');
  await expect(panel).toBeVisible();
  return panel;
}

async function closeNotebook(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Close panel' }).click();
  await expect(page.locator('#spoke-panel')).toHaveCount(0);
}

async function showTab(panel: Locator, tab: string): Promise<void> {
  await panel.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
}

async function openExampleBoard(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Board: / }).click();
  const menu = page.getByRole('menu', { name: 'Boards and board actions' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemradio', { name: /^Pocket Kyoto/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.board-title')).toHaveText('Pocket Kyoto');
  await expect(page).toHaveTitle('Pocket Kyoto · Spoke');
}

async function deleteBoard(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: /^Board: / }).click();
  const menu = page.getByRole('menu', { name: 'Boards and board actions' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Delete board' }).click();
  await expect(menu).toHaveCount(0);
  const dialog = page.getByRole('dialog', { name: `Delete “${title}”?` });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete board' }).click();
  await expect(dialog).toHaveCount(0);
}

async function createBlankBoard(page: Page): Promise<void> {
  await page.getByRole('button', { name: /^Board: / }).click();
  const menu = page.getByRole('menu', { name: 'Boards and board actions' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: 'New blank board' }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.board-title')).toHaveText('Untitled board');
  await expect(page).toHaveTitle('Untitled board · Spoke');
  await expect(page.locator('.toast-msg')).toHaveText(NEW_BOARD_TOAST);
}

async function typeThought(page: Page, text: string): Promise<void> {
  if (!await page.locator('.composer-input').isVisible()) await page.locator('.expand-chat').click();
  const composer = page.getByRole('textbox', { name: 'Type a thought' });
  await composer.fill(text);
  await expect(page.getByRole('button', { name: 'Send thought' })).toBeEnabled();
  await composer.press('Enter');
  await expect(composer).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Send thought' })).toBeDisabled();
}

async function waitForPersisted(page: Page, fragment: string): Promise<void> {
  await expect
    .poll(async () => page.evaluate((key) => window.localStorage.getItem(key) ?? '', STORAGE_KEY))
    .toContain(fragment);
  await expect(page.locator('.save-status')).toHaveText('Saved');
}

function pngInfo(buffer: Buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return {
    isPng: buffer.subarray(0, 8).equals(signature) && buffer.toString('ascii', 12, 16) === 'IHDR',
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

async function readDownload(download: Download): Promise<Buffer> {
  const filePath = await download.path();
  expect(filePath).toBeTruthy();
  return readFileSync(filePath as string);
}

test('the composer recognizes screens without a mode and exports a portable board without the transcript', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await page.locator('.expand-chat').click();
  await expect(page.getByLabel('Thinking mode')).toHaveCount(0);
  await expect(page.locator('.composer')).not.toContainText('Nexus Auto');
  await typeThought(page, 'Cart (Items, Checkout); Payment (Card, Pay now); Confirmation (Order number, Done)');
  await waitForPersisted(page, 'Confirmation');
  await typeThought(page, 'Accept the left card');
  await waitForPersisted(page, 'Accept the left card');
  await page.locator('.board-title-btn').click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Save board to file' }).click();
  const buffer = await readDownload(await download);
  const project = JSON.parse(buffer.toString());
  expect(project.board.items.map((item: { status: string }) => item.status)).toEqual(['accepted', 'proposed', 'proposed']);
  expect(project.board.items[1].visual.lines).toEqual(['Card', 'Pay now']);
  expect(project.transcript).toBeUndefined();
  await page.getByLabel('Open Spoke project file').setInputFiles({ name: 'cart.spoke.json', mimeType: 'application/json', buffer });
  await expect(page.locator('.toast-msg')).toContainText('new board');
  await expect.poll(() => page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    return data.boards.length === 3 ? data.boards[2].board : null;
  }, STORAGE_KEY)).toEqual(project.board);
});

test('clean up is undoable and clearing transcript history leaves the boards intact', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await page.locator('.expand-chat').click();
  await typeThought(page, 'Wireframe the checkout flow: Cart, Payment, Confirmation');
  await waitForPersisted(page, 'Confirmation');
  const boards = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).boards, STORAGE_KEY);
  const original = await boards();
  const topics = await openNotebook(page);
  await showTab(topics, 'Topics');
  await expect(topics.locator('.tv-link-route').filter({ hasText: 'Cart → Payment' })).toHaveCount(2);
  await expect(topics.locator('.tv-link-route').filter({ hasText: 'Payment → Cart' })).toHaveCount(0);
  await closeNotebook(page);
  await typeThought(page, 'Can you just clean up the board?');
  await waitForPersisted(page, 'Clean up board');
  const after = (await boards())[0].board;
  expect(after.edges).toEqual(original[0].board.edges);
  expect(after.items).toHaveLength(3);
  expect(after.items).not.toEqual(original[0].board.items);
  await typeThought(page, 'Undo');
  await expect.poll(async () => (await boards())[0].board).toEqual(original[0].board);
  await page.getByRole('button', { name: /Activity: transcript/i }).click();
  await showTab(page.locator('#spoke-panel'), 'Transcript');
  await page.getByRole('button', { name: 'Clear all transcripts' }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.transcript-text')).toHaveCount(3);
  await page.getByRole('button', { name: 'Clear all transcripts' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Clear all transcripts' }).click();
  await expect.poll(async () => (await boards()).map((b: any) => b.transcript.length)).toEqual([0, 0]);
  await page.reload();
  expect((await boards()).map((b: any) => b.board)).toEqual(original.map((b: any) => b.board));
});

test('frames nest without losing their members and arranging the outer selection is undoable', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await typeThought(page, THOUGHT);
  await typeThought(page, SHORTCUT_THOUGHT);
  await waitForPersisted(page, SHORTCUT_THOUGHT);
  await page.locator('.composer-input').press('Escape');
  await page.keyboard.press('Control+a');
  const frame = page.getByRole('button', { name: 'Frames and fields' });
  for (const name of ['Scope', 'Release']) {
    await frame.click();
    await page.getByLabel(/^Wrap /).fill(name);
    await page.getByRole('button', { name: 'Create frame' }).click();
    await waitForPersisted(page, `"name":"${name}"`);
  }
  await frame.click();
  await page.getByRole('button', { name: 'Select Release' }).click();
  const items = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).boards[0].board.items, STORAGE_KEY);
  const before = await items();
  expect(before.map((item: { frames: unknown[] }) => item.frames.length)).toEqual([2, 2]);
  const axis = before[0].x === before[1].x ? 'y' : 'x';
  await page.getByLabel('Align and distribute').selectOption({ label: axis === 'y' ? 'Top' : 'Left' });
  await expect.poll(async () => new Set((await items()).map((item: Record<string, number>) => item[axis])).size).toBe(1);
  await page.keyboard.press('Control+z');
  await expect.poll(items).toEqual(before);
});

test('named versions survive reload and restoring a version preserves searchable transcript entries', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await page.locator('.expand-chat').click();
  await typeThought(page, THOUGHT);
  await waitForPersisted(page, THOUGHT);
  const panel = await openNotebook(page);
  await showTab(panel, 'History');
  await panel.getByLabel('Version name').fill('Initial idea');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await waitForPersisted(page, 'Initial idea');
  await closeNotebook(page);
  await typeThought(page, SHORTCUT_THOUGHT);
  await waitForPersisted(page, SHORTCUT_THOUGHT);
  await page.reload();
  await openNotebook(page);
  await showTab(panel, 'History');
  await panel.getByText('Initial idea', { exact: true }).click();
  await expect(panel.getByLabel('Saved version preview')).toBeVisible();
  await panel.getByText('Restore version').click();
  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-text')).toHaveCount(1);
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Search workspace' }).fill('booking reminder');
  await page.locator('.workspace-search button').filter({ hasText: 'Transcript' }).click();
  await expect(panel.locator('.transcript-item:focus')).toContainText(SHORTCUT_THOUGHT);
  await showTab(panel, 'Topics');
  await expect(panel.getByRole('button', { name: 'Review handoff' })).toBeEnabled();
});

test('single-click text has keyboard focus and a sweep can be cancelled or undone as one edit', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  const tools = page.getByRole('navigation', { name: 'Drawing tools' });
  for (const [x, label] of [[455, 'Start'], [825, 'Finish']] as const) {
    await tools.getByRole('button', { name: 'Text', exact: true }).click();
    await page.mouse.click(x, 350);
    await expect(page.getByLabel('Edit item text')).toBeFocused();
    await page.keyboard.type(label);
    await page.keyboard.press('Enter');
  }
  await page.getByRole('button', { name: 'Boards and layers' }).click();
  await page.getByRole('button', { name: 'Layers', exact: true }).click();
  const layers = page.locator('.layers .nav-row');
  await expect(layers).toHaveText(['Finish', 'Start']);
  for (const cancel of [true, false]) {
    await tools.getByRole('button', { name: 'Eraser' }).click();
    await page.mouse.move(290, 350);
    await page.mouse.down();
    await page.mouse.move(1330, 350, { steps: 16 });
    await expect(layers).toHaveCount(2);
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(layers).toHaveCount(cancel ? 2 : 0);
  }
  await undoButton(page).click();
  await expect(layers).toHaveText(['Finish', 'Start']);
});

test('selection helper flips after a drag and avoids a repositioned dock', async ({ page }) => {
  await prepareLocalPage(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.locator('.toolstrip').getByLabel('Rectangle').click();
  await page.mouse.click(720, 440);
  const bar = page.getByRole('toolbar', { name: 'Selected thoughts' });
  await expect(bar).toHaveAttribute('data-side', 'above');
  expect(await bar.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  await page.mouse.move(720, 440);
  await page.mouse.down();
  await page.mouse.move(110, 150, { steps: 8 });
  await expect(bar).toBeHidden();
  await page.mouse.up();
  await expect(bar).toHaveAttribute('data-side', 'below');
  const box = (await bar.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(8);
  expect(box.y).toBeGreaterThan(198);
  const grip = (await page.locator('.dock-grip').boundingBox())!;
  await page.mouse.move(grip.x + 7, grip.y + 16);
  await page.mouse.down();
  await page.mouse.move(50, box.y + 16, { steps: 6 });
  await page.mouse.up();
  const dock = (await page.locator('.drawing-dock').boundingBox())!;
  await expect.poll(async () => (await bar.boundingBox())!.y).toBeGreaterThan(dock.y + dock.height);
  await bar.getByLabel('Mint').click();
  await expect(bar.getByLabel('Mint')).toHaveAttribute('aria-pressed', 'true');
});

test('phone tools stay reachable and the boards drawer owns keyboard focus', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await expect(page.locator('.drawing-dock')).toBeVisible();
  for (const [width, height] of [[320, 640], [390, 844], [421, 800], [740, 360]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.locator('.toolstrip button, .zoom-btn, .help-fab, .expand-chat').evaluateAll(buttons =>
      buttons.filter(button => {
        const r = button.getBoundingClientRect();
        return !button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }).map(button => button.ariaLabel))).toEqual([]);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  const trigger = page.getByRole('button', { name: 'Boards and layers' });
  await trigger.click();
  const drawer = page.getByRole('dialog', { name: 'Board navigator' });
  await expect(drawer.locator('[aria-current]')).toBeFocused();
  await drawer.getByRole('button', { name: 'Settings' }).focus();
  await page.keyboard.press('Tab');
  await expect(drawer.getByLabel('Manage current board')).toBeFocused();
  await drawer.getByRole('button', { name: 'Close navigator' }).click();
  await expect(trigger).toBeFocused();
});

test('chat drafts are local to a board and Escape restores focus', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  const toggle = page.locator('.expand-chat');
  const input = page.locator('.composer-input');
  await toggle.click();
  await input.fill('Keep this on the first board');
  await input.press('Escape');
  await expect(toggle).toBeFocused();
  await openExampleBoard(page);
  await toggle.click();
  await expect(input).toHaveValue('');
  await input.fill('Kyoto draft');
  await page.locator('.board-title-btn').click();
  await page.getByRole('menuitemradio', { name: /Untitled board/ }).click();
  await page.keyboard.press('/');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Keep this on the first board');
});

test('arrows attached at just one end follow their shape after moving and reloading', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  const tools = page.locator('.toolstrip');
  const drag = async (x: number, y: number, toX: number, toY: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(toX, toY, { steps: 8 });
    await page.mouse.up();
  };
  await tools.getByLabel('Rectangle').click();
  await drag(610, 320, 810, 430);
  await tools.getByLabel('Arrow').click();
  await drag(320, 375, 610, 375);
  await tools.getByLabel('Arrow').click();
  await drag(810, 375, 1130, 375);
  await drag(710, 375, 710, 535);
  await waitForPersisted(page, '"binding"');
  const read = () => page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    return data.boards.find((doc: { id: string }) => doc.id === data.activeId).board.items;
  }, STORAGE_KEY);
  await expect.poll(async () => (await read())[1].h).toBeCloseTo(168);
  await page.reload();
  await expect(tools).toBeVisible();
  const [box, incoming, outgoing] = await read();
  expect(incoming.binding).toMatchObject({ id: box.id, end: 'end', port: 'left' });
  expect(outgoing.binding).toMatchObject({ id: box.id, end: 'start', port: 'right' });
  expect(outgoing.h).toBeCloseTo(168);
});

test('template previews do not edit the board and a mobile insertion undoes as one step', async ({ page }) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  await page.getByRole('button', { name: /Browse all/ }).click();
  const library = page.getByRole('dialog', { name: 'Brainstorming templates' });
  await library.getByRole('button', { name: 'Explore', exact: true }).click();
  await library.getByRole('button', { name: 'Crazy 8s' }).click();
  await expect(library.getByLabel('Crazy 8s layout preview')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(library).not.toBeVisible();
  await expect(undoButton(page)).toBeDisabled();
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole('button', { name: /Browse all/ }).click();
  await library.getByRole('button', { name: 'Test', exact: true }).click();
  await library.getByLabel('Choose an exercise').selectOption('experiment');
  await library.getByLabel('Topic').fill('Teacher receipts');
  await library.getByRole('button', { name: 'Add to board' }).click();
  await waitForPersisted(page, 'Teacher receipts');
  await waitForPersisted(page, 'Pass threshold');
  await undoButton(page).click();
  await expect(page.getByRole('button', { name: /Browse all/ })).toBeVisible();
  await expect(undoButton(page)).toBeDisabled();
  expectOnlyVaultBackups(net);
});

test('editing a rich note leaves the detail row visible and grows for a longer title', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Idea wall' }).click();
  await waitForPersisted(page, 'Wild idea');
  await page.addInitScript(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    const doc = data.boards.find((entry: {id: string}) => entry.id === data.activeId);
    doc.board.items = [{ ...doc.board.items[0], text: 'A question', kind: 'question', w: 290, h: 106,
      visual: { shape: 'note', lines: ['Supporting detail'] } }];
    localStorage.setItem(key, JSON.stringify(data));
    const fill = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, x, y) {
      if (text === 'Supporting detail') this.canvas.dataset.detail = String(y);
      if (text === 'A question') this.canvas.dataset.title = String(y);
      fill.call(this, text, x, y);
    };
  }, STORAGE_KEY);
  await page.reload();
  const canvas = page.locator('.stage canvas');
  await expect(canvas).toHaveAttribute('data-detail', /.+/);
  const y = await canvas.getAttribute('data-detail');
  await page.mouse.dblclick(650, 407);
  const editor = page.getByLabel('Edit item text');
  await expect(editor).toHaveValue('A question');
  const top = (await editor.boundingBox())!.y;
  expect(top).toBeLessThan(430);
  await canvas.evaluate(el => el.removeAttribute('data-detail'));
  await editor.fill('New question');
  await expect(canvas).toHaveAttribute('data-detail', y!);
  await editor.fill('New question\nAnother consideration\nA much longer example to discuss\nFinal line');
  expect(Math.abs((await editor.boundingBox())!.y - top)).toBeLessThan(2);
  await expect.poll(async () => Number(await canvas.getAttribute('data-detail'))).toBeGreaterThan(Number(y));
  await editor.press('Enter');
  await waitForPersisted(page, 'Final line');
  await expect(editor).not.toBeVisible();
});

test('long idea wall notes stay in place and edit without scrolling', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Idea wall' }).click();
  await waitForPersisted(page, 'Audience');
  const getNote = () => page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    return data.boards.find((doc: { id: string }) => doc.id === data.activeId).board.items[1];
  }, STORAGE_KEY);
  const before = await getNote();
  const box = (await page.locator('canvas').boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2 - 85);
  const editor = page.getByLabel('Edit item text');
  await expect(editor).toHaveValue('Audience');
  const text = 'Sticky notes should keep all their lines, even if you have a lot to say. '.repeat(4);
  await editor.fill(text);
  expect(await editor.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
  await editor.press('Enter');
  await waitForPersisted(page, 'Sticky notes should');
  expect(await getNote()).toMatchObject({ x: before.x, y: before.y, w: before.w, h: before.h, text });
});

test('labels move independently and edge handles snap across a small gap', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  const drag = async (x: number, y: number, endX: number, endY: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 8 });
    await page.mouse.up();
  };
  const rectangle = page.getByRole('button', { name: 'Rectangle', exact: true });
  await rectangle.click();
  await drag(300, 200, 580, 360);
  await page.mouse.dblclick(440, 280);
  const editor = page.getByLabel('Edit item text');
  await editor.fill('Join');
  await editor.press('Enter');
  await drag(440, 280, 350, 244);
  await rectangle.click();
  await drag(750, 220, 970, 350);
  await drag(750, 285, 584, 280);
  await waitForPersisted(page, '"startPort"');
  const board = await page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    return data.boards.find((doc: { id: string }) => doc.id === data.activeId).board;
  }, STORAGE_KEY);
  const [left, right] = board.items;
  expect(left.labelPosition.x).toBeLessThan(0);
  expect(left.labelPosition.y).toBeLessThan(0);
  expect(left.x + left.w + 170).toBeCloseTo(right.x);
  expect(board.edges[0]).toMatchObject({ from: right.id, to: left.id, startPort: 'left', endPort: 'right' });
  await drag(585, 280, 440, 360);
  await waitForPersisted(page, '"endPort":"bottom"');
  await drag(747, 285, 860, 220);
  await waitForPersisted(page, '"startPort":"top"');
  const reconnected = await page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    return data.boards.find((doc: { id: string }) => doc.id === data.activeId).board.edges;
  }, STORAGE_KEY);
  expect(reconnected).toEqual([{ ...board.edges[0], startPort: 'top', endPort: 'bottom' }]);
});

test('drawing, labeling and reversing an attached arrow survives a move and reload', async ({ page }) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  const tools = page.getByRole('navigation', { name: 'Drawing tools' });
  const drag = async (x: number, y: number, endX: number, endY: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(endX, endY, { steps: 8 });
    await page.mouse.up();
  };
  const write = async (x: number, y: number, text: string) => {
    await page.mouse.dblclick(x, y);
    const editor = page.getByLabel('Edit item text');
    await editor.fill(text);
    await editor.press('Enter');
  };
  await expect(tools).toBeVisible();
  await write(810, 265, 'Classroom');
  await tools.getByRole('button', { name: 'Rectangle' }).click();
  await drag(475, 340, 655, 440);
  await write(565, 390, 'Join');
  await tools.getByRole('button', { name: 'Ellipse' }).click();
  await drag(875, 340, 1055, 440);
  await write(965, 390, 'Invite');
  await tools.getByRole('button', { name: 'Arrow' }).click();
  await drag(565, 390, 965, 390);
  const input = page.getByLabel('Connector label');
  await input.fill('allows');
  await input.press('Enter');
  await page.getByRole('button', { name: 'Reverse arrow' }).click();
  await drag(565, 390, 565, 590);
  await tools.getByRole('button', { name: 'Draw', exact: true }).click();
  await drag(650, 680, 810, 684);
  await page.keyboard.press('Escape');
  await waitForPersisted(page, '"kind":"ink"');
  await page.reload();
  await page.getByRole('button', { name: 'Boards and layers' }).click();
  await page.getByRole('button', { name: 'Layers', exact: true }).click();
  await expect(page.getByRole('button', { name: 'allows', exact: true })).toBeVisible();
  const state = await page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    return data.boards.find((doc: { id: string }) => doc.id === data.activeId).board;
  }, STORAGE_KEY);
  const [title, join, invite, ink] = state.items;
  expect(title).toMatchObject({ text: 'Classroom', kind: 'text' });
  expect(join.y - invite.y).toBeCloseTo(200);
  expect(ink.visual.paths[0].length).toBeGreaterThan(4);
  expect(state.edges).toEqual([expect.objectContaining({ from: invite.id, to: join.id, label: 'allows' })]);
  expectOnlyVaultBackups(net);
});

test('editor preferences persist on mobile without creating a board edit', async ({ page }) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/');
  const open = () => page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await open();
  await dialog.getByRole('switch', { name: 'Empty board hint' }).uncheck();
  await dialog.getByRole('button', { name: 'Canvas' }).click();
  await dialog.getByLabel('Background').selectOption('none');
  await dialog.getByRole('switch', { name: 'Snap to grid' }).check();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await page.reload();
  await expect(page.locator('.toolstrip')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Welcome to Spoke' })).toHaveCount(0);
  await expect(undoButton(page)).toBeDisabled();
  await page.keyboard.press('Control+,');
  await dialog.getByRole('button', { name: 'Canvas' }).click();
  await expect(dialog.getByLabel('Background')).toHaveValue('none');
  await expect(dialog.getByRole('switch', { name: 'Snap to grid' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  expectOnlyVaultBackups(net);
});

test('opens the example board with idle history and a matching review brief', async ({ page }) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.board-title')).toHaveText('Untitled board');

  await openExampleBoard(page);
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await expect(undoButton(page)).toBeDisabled();
  await expect(redoButton(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Start voice input' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(page.getByRole('dialog')).toHaveCount(0);

  const panel = await openNotebook(page);
  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-item')).toHaveCount(13);
  await expect(panel.locator('.outline-text').filter({ hasText: 'Pocket Kyoto' })).toHaveCount(1);
  await expect(panel.locator('.outline-text').filter({ hasText: 'Gion noodle alley' })).toHaveCount(1);
  await showTab(panel, 'Transcript');
  await expect(panel.getByText('Nothing said yet')).toBeVisible();
  await showTab(panel, 'History');
  await expect(panel.getByText('No edits yet')).toBeVisible();
  await closeNotebook(page);

  await page.locator('.expand-chat').click();
  await page.getByLabel('Type a thought').fill('open review');
  await page.getByLabel('Type a thought').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Review before you publish' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.sp-hf-title-chip')).toHaveText('Pocket Kyoto');
  await expect(dialog.locator('.sp-hf-status-pill')).toHaveText('Local service ready', {
    timeout: 15000,
  });
  await expect(
    dialog.getByRole('img', { name: 'Board preview for Pocket Kyoto: whole board' }),
  ).toBeVisible({ timeout: 15000 });
  const prompt = dialog.locator('.sp-hf-prompt');
  await expect(prompt).toContainText('# Pocket Kyoto');
  await expect(prompt).toContainText('Scope: whole board (13 included)');
  await expect(prompt).toContainText('- Gion noodle alley');
  await expect(dialog.locator('.sp-hf-approve input[type="checkbox"]')).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Publish snapshot' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Close handoff review' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  expectOnlyVaultBackups(net);
});

test('creates a board, types a thought, undoes and redoes, reloads, and exports the matching brief', async ({
  page,
}) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.board-title')).toHaveText('Untitled board');

  await deleteBoard(page, 'Untitled board');
  await expect(page).toHaveTitle('Pocket Kyoto · Spoke', { timeout: 15000 });
  await createBlankBoard(page);
  await expect(undoButton(page)).toBeDisabled();
  await expect(redoButton(page)).toBeDisabled();

  const emptyPanel = await openNotebook(page);
  await showTab(emptyPanel, 'Outline');
  await expect(emptyPanel.getByText('No thoughts yet')).toBeVisible();
  await showTab(emptyPanel, 'Transcript');
  await expect(emptyPanel.getByText('Nothing said yet')).toBeVisible();
  await closeNotebook(page);

  await typeThought(page, THOUGHT);
  await expect(page.locator('.save-status')).toContainText('Saving', { timeout: 3000 });
  await waitForPersisted(page, THOUGHT);

  const typedPanel = await openNotebook(page);
  await showTab(typedPanel, 'Outline');
  await expect(typedPanel.locator('.outline-text')).toHaveText(THOUGHT);
  await showTab(typedPanel, 'Transcript');
  await expect(typedPanel.locator('.transcript-item')).toHaveCount(1);
  await expect(typedPanel.locator('.transcript-text')).toHaveText(THOUGHT);
  await expect(typedPanel.locator('.source-chip')).toHaveText('Typed');
  await expect(typedPanel.locator('.transcript-flag')).toHaveText('Board updated');
  await showTab(typedPanel, 'History');
  await expect(typedPanel.locator('.history-item')).toHaveCount(2);
  await expect(typedPanel.locator('.history-item.is-current')).toContainText('1 thought');
  await expect(
    typedPanel.locator('.history-label').filter({ hasText: `Typed “${THOUGHT}”` }),
  ).toHaveCount(1);
  await expect(typedPanel.locator('.history-restore')).toHaveCount(1);
  await closeNotebook(page);

  await undoButton(page).click();
  await expect(page.locator('.toast-msg')).toHaveText(`Undid: Typed “${THOUGHT}”`);
  await expect(undoButton(page)).toBeDisabled();
  await expect(redoButton(page)).toBeEnabled();
  await redoButton(page).click();
  await expect(page.locator('.toast-msg')).toHaveText(`Redid: Typed “${THOUGHT}”`);
  await expect(undoButton(page)).toBeEnabled();
  await expect(redoButton(page)).toBeDisabled();

  const redonePanel = await openNotebook(page);
  await showTab(redonePanel, 'Outline');
  await expect(redonePanel.locator('.outline-text')).toHaveText(THOUGHT);
  await closeNotebook(page);

  await waitForPersisted(page, THOUGHT);
  await page.reload();
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.board-title')).toHaveText('Untitled board');
  await expect(page.getByRole('button', { name: 'Start voice input' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );

  const reloadedPanel = await openNotebook(page);
  await showTab(reloadedPanel, 'Outline');
  await expect(reloadedPanel.locator('.outline-text')).toHaveText(THOUGHT);
  await showTab(reloadedPanel, 'Transcript');
  await expect(reloadedPanel.locator('.transcript-item')).toHaveCount(1);
  await expect(reloadedPanel.locator('.transcript-text')).toHaveText(THOUGHT);
  await showTab(reloadedPanel, 'History');
  await expect(reloadedPanel.locator('.history-restore')).toHaveCount(1);
  await closeNotebook(page);
  await expect(undoButton(page)).toBeEnabled();
  await expect(redoButton(page)).toBeDisabled();

  await page.getByRole('button', { name: /^Board: Untitled board/ }).click();
  const menu = page.getByRole('menu', { name: 'Boards and board actions' });
  await expect(menu.getByRole('group', { name: 'Your boards' }).getByRole('menuitemradio')).toHaveCount(2);
  await expect(menu.getByRole('menuitemradio', { name: /Pocket Kyoto/ })).toHaveAttribute(
    'aria-checked',
    'false',
  );
  await expect(menu.getByRole('menuitemradio', { name: /^Untitled board/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await menu.getByRole('menuitemradio', { name: /Pocket Kyoto/ }).click();
  await expect(page.locator('.board-title')).toHaveText('Pocket Kyoto');
  const examplePanel = await openNotebook(page);
  await showTab(examplePanel, 'Outline');
  await expect(examplePanel.locator('.outline-item')).toHaveCount(13);
  await closeNotebook(page);
  await page.getByRole('button', { name: /^Board: Pocket Kyoto/ }).click();
  await page
    .getByRole('menu', { name: 'Boards and board actions' })
    .getByRole('menuitemradio', { name: /^Untitled board/ })
    .click();
  await expect(page.locator('.board-title')).toHaveText('Untitled board');

  const exportDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export board as PNG' }).click();
  const exportDownload = await exportDownloadPromise;
  expect(exportDownload.suggestedFilename()).toBe('untitled-board.png');
  const exportedBoard = pngInfo(await readDownload(exportDownload));
  expect(exportedBoard.isPng).toBe(true);
  expect(exportedBoard.width).toBeGreaterThan(0);
  expect(exportedBoard.height).toBeGreaterThan(0);
  await expect(page.locator('.toast-msg')).toHaveText('Exported “Untitled board” as a PNG.');

  if (!await page.locator('.composer-input').isVisible()) await page.locator('.expand-chat').click();
  await page.getByLabel('Type a thought').fill('open review');
  await page.getByLabel('Type a thought').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Review before you publish' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.sp-hf-title-chip')).toHaveText('Untitled board');
  await expect(dialog.locator('.sp-hf-status-pill')).toHaveText('Local service ready', {
    timeout: 15000,
  });
  await expect(
    dialog.getByRole('img', { name: 'Board preview for Untitled board: whole board' }),
  ).toBeVisible({ timeout: 15000 });
  const metaRow = dialog.locator('.sp-hf-meta-row');
  await expect(metaRow).toContainText('1 item');
  await expect(metaRow).toContainText('0 connections');
  const prompt = dialog.locator('.sp-hf-prompt');
  await expect.poll(async () => prompt.textContent()).toBe(EXPECTED_BRIEF);
  await expect(dialog.locator('.sp-hf-space-name')).toHaveText('Ungrouped');
  await expect(dialog.locator('.sp-hf-space-items li')).toHaveText(THOUGHT);
  await expect(dialog.getByRole('button', { name: 'Plan', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(dialog.getByRole('button', { name: /^T3 Code/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(dialog.locator('.sp-hf-snippet code')).toContainText('mcpServers');
  await expect(dialog.locator('.sp-hf-snippet code')).toContainText('spoke');
  await dialog.getByRole('button', { name: 'Critique', exact: true }).click();
  await expect(prompt).toContainText(`Intent: ${CRITIQUE_INTENT}`);
  await dialog.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect.poll(async () => prompt.textContent()).toBe(EXPECTED_BRIEF);

  const briefDownloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export brief' }).click();
  const briefDownload = await briefDownloadPromise;
  expect(briefDownload.suggestedFilename()).toBe('untitled-board-brief.md');
  expect((await readDownload(briefDownload)).toString('utf8')).toBe(EXPECTED_BRIEF);

  const pngDownloadPromise = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export PNG' }).click();
  const pngDownload = await pngDownloadPromise;
  expect(pngDownload.suggestedFilename()).toBe('untitled-board-board.png');
  const handoffPng = pngInfo(await readDownload(pngDownload));
  expect(handoffPng.isPng).toBe(true);
  expect(handoffPng.width).toBeGreaterThan(0);
  expect(handoffPng.height).toBeGreaterThan(0);
  await expect(metaRow).toContainText(`${handoffPng.width} × ${handoffPng.height} px`);

  const approveCheckbox = dialog.locator('.sp-hf-approve input[type="checkbox"]');
  await expect(approveCheckbox).toBeEnabled();
  await expect(approveCheckbox).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Publish snapshot' })).toBeDisabled();
  await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Approval required');
  await dialog.getByRole('button', { name: 'Close handoff review' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  expectOnlyVaultBackups(net);
});

test('keyboard shortcuts undo and redo a typed thought', async ({ page }) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.board-title')).toHaveText('Untitled board');
  await typeThought(page, SHORTCUT_THOUGHT);
  const panel = await openNotebook(page);
  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-text')).toHaveText(SHORTCUT_THOUGHT);

  await page.getByRole('textbox', { name: 'Type a thought' }).blur();
  await page.keyboard.press('Control+z');
  await expect(page.locator('.toast-msg')).toHaveText(`Undid: Typed “${SHORTCUT_THOUGHT}”`);
  await expect(panel.getByText('No thoughts yet')).toBeVisible();

  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('.toast-msg')).toHaveText(`Redid: Typed “${SHORTCUT_THOUGHT}”`);
  await expect(panel.locator('.outline-text')).toHaveText(SHORTCUT_THOUGHT);

  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await expect(panel.locator('.outline-text')).toHaveText(SHORTCUT_THOUGHT);
  await closeNotebook(page);
  await expect(undoButton(page)).toBeEnabled();
  await expect(redoButton(page)).toBeDisabled();
});

test('Activity keeps a moved toolbar clear of the transcript across resizes', async ({ page }) => {
  await prepareLocalPage(page);
  await page.addInitScript(() => localStorage.setItem('spoke.toolbar.v1', '{"x":492,"y":72}'));
  await page.setViewportSize({ width: 1096, height: 818 });
  await page.goto('/');
  await page.getByRole('button', { name: /Activity: transcript/i }).click();
  const panel = page.locator('.side-panel');
  const dock = page.locator('.drawing-dock');
  await expect(panel).toBeVisible();
  await panel.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)).then(() => {}));
  for (const width of [1096, 900, 899, 820, 740, 621, 620, 390, 1440]) {
    await page.setViewportSize({ width, height: 818 });
    await expect.poll(async () => {
      const p = (await panel.boundingBox())!;
      const d = (await dock.boundingBox())!;
      return width >= 900 ? p.x - d.x - d.width : d.y - p.y - p.height;
    }, { message: 'Toolbar clearance at ' + width }).toBeGreaterThanOrEqual(4);
  }
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect.poll(async () => (await dock.boundingBox())?.x).toBe(492);
});
