import { expect, test, type Page } from '@playwright/test';

const BASE_URL = 'http://127.0.0.1:5184';
const STORAGE_KEY = 'spoke.workspace.v1';
const GUIDE_KEY = 'spoke.onboarding.v1';
const VAULT_PATTERN = /\/__spoke\/vault(?:\?.*)?$/;

test.use({
  baseURL: BASE_URL,
  channel: 'chrome',
  viewport: { width: 1440, height: 900 },
});

type Box = { x: number; y: number; width: number; height: number };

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

async function workspaceRaw(page: Page): Promise<string> {
  return page.evaluate((key) => window.localStorage.getItem(key) ?? '', STORAGE_KEY);
}


async function activeBoardCounts(page: Page): Promise<{ items: number; edges: number; transcript: number }> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return { items: 0, edges: 0, transcript: 0 };
    const data = JSON.parse(raw) as {
      boards?: { id?: string; board?: { items?: unknown[]; edges?: unknown[] }; transcript?: unknown[] }[];
      activeId?: string;
    };
    const doc = data.boards?.find((entry) => entry.id === data.activeId) ?? data.boards?.[0];
    return {
      items: doc?.board?.items?.length ?? 0,
      edges: doc?.board?.edges?.length ?? 0,
      transcript: doc?.transcript?.length ?? 0,
    };
  }, STORAGE_KEY);
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

async function boxOf(page: Page, selector: string): Promise<Box> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`No box for ${selector}`);
  return box;
}

async function expectGuideClearOfChrome(page: Page, selector = '.guide-card'): Promise<void> {
  const card = await boxOf(page, selector);
  for (const otherSelector of ['.editor-header', '.drawing-dock', '.zoom-cluster', '.help-fab']) {
    const other = await boxOf(page, otherSelector);
    expect(overlaps(card, other), `guide overlaps ${otherSelector}`).toBe(false);
  }
  const chat = page.locator('#board-chat');
  if (await chat.isVisible()) {
    const chatBox = await boxOf(page, '#board-chat');
    expect(overlaps(card, chatBox), 'guide overlaps chat').toBe(false);
  }
  const viewport = page.viewportSize()!;
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.y).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(viewport.width);
  expect(card.y + card.height).toBeLessThanOrEqual(viewport.height);
}

test('first visit shows optional quick start on the quiet empty board with no modal, network or board changes', async ({ page }) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  const region = page.getByRole('region', { name: 'Welcome to Spoke' });
  await expect(region).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  for (const name of ['Mind map', 'Idea wall', 'User flow']) {
    await expect(region.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(region.getByRole('button', { name: /^Browse all 12 templates/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start voice input' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand into chat' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Drawing tools' })).toBeVisible();

  const guide = page.getByRole('region', { name: 'Quick start' });
  await expect(guide).toBeVisible();
  const tabs = guide.getByRole('tab');
  await expect(tabs).toHaveCount(3);
  await expect(guide.getByRole('tab', { name: 'Speak or type' })).toHaveAttribute('aria-selected', 'true');
  await expect(guide.getByRole('tab', { name: 'Correct it' })).toHaveAttribute('aria-selected', 'false');
  await expect(guide.getByRole('tab', { name: 'Hand off' })).toHaveAttribute('aria-selected', 'false');
  const panel = guide.getByRole('tabpanel');
  await expect(panel).toContainText('Speak into the mic or type a thought in chat');
  await expect(panel).toContainText('Add a booking reminder for students.');
  await expect(guide.getByRole('button', { name: 'Open chat' })).toBeVisible();
  await expect(guide.getByRole('button', { name: /^Next: Correct it/ })).toBeVisible();
  await expectGuideClearOfChrome(page);

  const before = await workspaceRaw(page);
  await page.waitForTimeout(400);
  expect(await workspaceRaw(page)).toBe(before);
  expect(await activeBoardCounts(page)).toEqual({ items: 0, edges: 0, transcript: 0 });
  expectOnlyVaultBackups(net);
});

test('quick start steps explain speak or type, corrections and approved handoff and work from the keyboard', async ({ page }) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  const before = await workspaceRaw(page);
  const guide = page.getByRole('region', { name: 'Quick start' });
  const panel = guide.getByRole('tabpanel');

  const speak = guide.getByRole('tab', { name: 'Speak or type' });
  await speak.focus();
  await page.keyboard.press('ArrowRight');
  const correct = guide.getByRole('tab', { name: 'Correct it' });
  await expect(correct).toBeFocused();
  await expect(correct).toHaveAttribute('aria-selected', 'true');
  await expect(speak).toHaveAttribute('tabindex', '-1');
  await expect(panel).toContainText('Rename this to Class reminder.');
  await expect(panel).toContainText('Spoke updates the board');

  await page.keyboard.press('ArrowRight');
  const handoff = guide.getByRole('tab', { name: 'Hand off' });
  await expect(handoff).toBeFocused();
  await expect(handoff).toHaveAttribute('aria-selected', 'true');
  await expect(panel).toContainText('hand off');
  await expect(panel).toContainText('Choose Local to draft privately');
  await expect(panel).toContainText('Check the scope before you approve');
  await expect(guide.getByRole('button', { name: 'Open chat' })).toHaveCount(0);

  await page.keyboard.press('Home');
  await expect(speak).toBeFocused();
  await expect(speak).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(handoff).toBeFocused();
  await expect(handoff).toHaveAttribute('aria-selected', 'true');

  await speak.click();
  await guide.getByRole('button', { name: /^Next: Correct it/ }).click();
  await expect(correct).toHaveAttribute('aria-selected', 'true');
  await expect(correct).toBeFocused();
  await guide.getByRole('button', { name: /^Next: Hand off/ }).click();
  await expect(handoff).toHaveAttribute('aria-selected', 'true');
  await expect(handoff).toBeFocused();

  await guide.getByRole('button', { name: 'Got it' }).click();
  await expect(page.locator('.guide-card')).toHaveCount(0);
  const reopen = page.getByRole('button', { name: 'Quick start' });
  await expect(reopen).toBeVisible();
  await expect(reopen).toBeFocused();
  expect(await page.evaluate((key) => window.localStorage.getItem(key), GUIDE_KEY)).toBe(JSON.stringify({ step: 0, dismissed: true }));
  await expectGuideClearOfChrome(page, '.guide-show');

  expect(await workspaceRaw(page)).toBe(before);
  expectOnlyVaultBackups(net);

  await page.reload();
  await expect(page.locator('.guide-card')).toHaveCount(0);
  await expect(reopen).toBeVisible();
  await reopen.click();
  await expect(page.locator('.guide-card')).toBeVisible();
  await expect(guide.getByRole('tab', { name: 'Speak or type' })).toHaveAttribute('aria-selected', 'true');
  await expect(guide.getByRole('tab', { name: 'Speak or type' })).toBeFocused();
  await expectGuideClearOfChrome(page);
  expect(await activeBoardCounts(page)).toEqual({ items: 0, edges: 0, transcript: 0 });
  expectOnlyVaultBackups(net);
});

test('open chat focuses the composer, tucks the guide away while chat is open and leaves the board untouched', async ({ page }) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  const before = await workspaceRaw(page);
  const guide = page.getByRole('region', { name: 'Quick start' });
  await expect(guide).toBeVisible();

  await guide.getByRole('button', { name: 'Open chat' }).click();
  const input = page.getByRole('textbox', { name: 'Type a thought' });
  await expect(input).toBeFocused();
  await expect(input).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collapse chat' })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#board-chat')).toBeVisible();
  await expect(guide).toBeHidden();
  const chat = await boxOf(page, '#board-chat');
  const dock = await boxOf(page, '.drawing-dock');
  expect(overlaps(chat, dock)).toBe(false);

  expect(await workspaceRaw(page)).toBe(before);
  expect(await activeBoardCounts(page)).toEqual({ items: 0, edges: 0, transcript: 0 });
  expectOnlyVaultBackups(net);

  await page.keyboard.press('Escape');
  await expect(page.locator('#board-chat')).toBeHidden();
  await expect(guide).toBeVisible();
  await expect(guide.getByRole('button', { name: 'Open chat' })).toBeVisible();
  await expectGuideClearOfChrome(page);
  expect(await workspaceRaw(page)).toBe(before);
  expectOnlyVaultBackups(net);
});

test('quick start stays compact on a phone, hides without a trace and existing controls still work', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  const region = page.getByRole('region', { name: 'Welcome to Spoke' });
  const guide = page.getByRole('region', { name: 'Quick start' });
  await expect(guide).toBeVisible();
  await expect(region.getByRole('button', { name: 'Mind map', exact: true })).toBeVisible();
  await expect(region.getByRole('button', { name: /^Browse all 12 templates/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start voice input' })).toBeVisible();
  await expectGuideClearOfChrome(page);

  const tabsFit = await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll<HTMLElement>('.guide-tab'));
    const list = document.querySelector<HTMLElement>('.guide-tabs')!;
    return tabs.every((tab) => tab.scrollWidth <= tab.clientWidth + 1 && tab.getBoundingClientRect().right <= list.getBoundingClientRect().right + 1);
  });
  expect(tabsFit).toBe(true);

  for (const name of ['Correct it', 'Hand off', 'Speak or type']) {
    await guide.getByRole('tab', { name }).click();
    await expectGuideClearOfChrome(page);
  }

  await guide.getByRole('button', { name: 'Hide quick start' }).click();
  await expect(page.locator('.guide-card')).toHaveCount(0);
  const reopen = page.getByRole('button', { name: 'Quick start' });
  await expect(reopen).toBeVisible();
  await expect(reopen).toBeFocused();
  await expectGuideClearOfChrome(page, '.guide-show');

  await page.reload();
  await expect(page.locator('.guide-card')).toHaveCount(0);
  await expect(reopen).toBeVisible();

  await region.getByRole('button', { name: /^Browse all 12 templates/ }).click();
  const library = page.getByRole('dialog', { name: 'Brainstorming templates' });
  await expect(library).toBeVisible();
  await library.getByRole('button', { name: 'Close templates' }).click();
  await expect(library).toHaveCount(0);
  expect(await activeBoardCounts(page)).toEqual({ items: 0, edges: 0, transcript: 0 });

  await region.getByRole('button', { name: 'Mind map', exact: true }).click();
  await expect(page.locator('.starters')).toHaveCount(0);
  await expect.poll(async () => (await activeBoardCounts(page)).items).toBeGreaterThan(0);
  expectOnlyVaultBackups(net);
});
