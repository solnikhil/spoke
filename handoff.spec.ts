import { expect, test, type Locator, type Page, type Route } from '@playwright/test';
const BASE_URL = 'http://127.0.0.1:5184';
const PLAN_INTENT = 'plan only — propose an approach for the scoped work; do not implement it';
const CRITIQUE_INTENT = 'critique — stress-test this thinking, surface risks and name what is missing or unclear';
const STALE_BRIEF = '# Stale AI brief that must never appear';
const FRESH_BRIEF = '# Fresh AI brief written for the current task';

type BriefPayload = {
  board: { items: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> };
  title: string;
  intent: string;
  destination: string;
  engine: string;
};

type PublishPayload = {
  title: string;
  intent: string;
  destination: string;
  destinationLabel: string;
  brief: string;
  scope: string;
  itemIds: string[];
  edgeIds: string[];
  image: { base64: string };
};

test.use({
  baseURL: BASE_URL,
  channel: 'chrome',
  viewport: { width: 1440, height: 900 },
});

type MockOptions = {
  respondBrief?: (route: Route, call: number) => Promise<void>;
};

type Rig = {
  briefCalls: BriefPayload[];
  publishCalls: PublishPayload[];
  external: string[];
  setBriefResponder: (respond: (route: Route, call: number) => Promise<void>) => void;
};

const okBrief = (text: string) => async (route: Route): Promise<void> => {
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ brief: text, model: 'handoff-test-model' }) });
};

const failingBrief = (status: number, message: string) => async (route: Route): Promise<void> => {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'provider_unavailable', message } }) });
};

async function installMocks(page: Page, options: MockOptions = {}): Promise<Rig> {
  const briefCalls: BriefPayload[] = [];
  const publishCalls: PublishPayload[] = [];
  const external: string[] = [];
  let respondBrief = options.respondBrief ?? okBrief('# Composed AI brief');
  let briefCallCount = 0;

  page.on('request', (request) => {
    const url = request.url();
    if (/^https?:/i.test(url) && !url.startsWith(BASE_URL)) external.push(`${request.method()} ${url}`);
  });

  await page.route('**/__spoke/vault', route => route.fulfill({ json: { ok: true, revision: route.request().postDataJSON().revision } }));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:5184)/i, async (route) => {
    await route.abort();
  });

  await page.route('**/__spoke/brief', async (route) => {
    briefCallCount += 1;
    const raw = route.request().postData() ?? '';
    try {
      briefCalls.push(JSON.parse(raw) as BriefPayload);
    } catch {
      briefCalls.push({ board: { items: [], edges: [] }, title: '', intent: '', destination: '', engine: '' });
    }
    await respondBrief(route, briefCallCount);
  });

  await page.route('**/__spoke/handoffs', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          service: 'available',
          handoffs: [],
          mcp: { transport: 'stdio', command: 'node', args: ['mcp.mjs'] },
          limits: {
            imageBytes: 8 * 1024 * 1024,
            titleChars: 160,
            intentChars: 600,
            briefChars: 200_000,
            briefBytes: 512 * 1024,
            idItems: 5000,
            idChars: 200,
            dimension: 8192,
            imageDimension: 8192,
          },
        }),
      });
      return;
    }
    const payload = JSON.parse(route.request().postData() ?? '{}') as PublishPayload;
    publishCalls.push(payload);
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        handoff: {
          id: `h_${'ab'.repeat(16)}`,
          title: payload.title,
          intent: payload.intent,
          destination: payload.destination,
          destinationLabel: payload.destinationLabel,
          scope: payload.scope,
          itemCount: payload.itemIds.length,
          edgeCount: payload.edgeIds.length,
          image: { mimeType: 'image/png', bytes: 1024, width: 512, height: 384, sha256: '0'.repeat(64) },
          revision: 'r'.repeat(64),
          approvedAt: new Date().toISOString(),
          revokedAt: null,
        },
      }),
    });
  });

  await page.route(/\/__spoke\/direct(\?|\/|$)/, async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ configured: false }) });
  });

  await page.route('**/__spoke/engines', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ nexus: false, gemini: false }) });
  });

  await page.route('**/__spoke/local-voice', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ moonshine: false, whisper: false, parakeet: false }) });
  });

  await page.route('**/__spoke/providers', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ fireworks: false, deepgram: false }) });
  });

  return {
    briefCalls,
    publishCalls,
    external,
    setBriefResponder: (respond) => {
      respondBrief = respond;
    },
  };
}

async function openHandoff(page: Page): Promise<Locator> {
  await page.goto('/');
  await page.locator('.board-title-btn').click();
  await page.getByRole('menuitemradio', { name: /Pocket Kyoto/ }).click();
  await expect(page.locator('.board-title')).toHaveText('Pocket Kyoto');
  await page.locator('.expand-chat').click();
  await page.getByLabel('Type a thought').fill('open review');
  await page.getByLabel('Type a thought').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Review before you publish' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.sp-hf-status-pill')).toHaveText('Local service ready', { timeout: 15_000 });
  return dialog;
}

function approveCheckbox(dialog: Locator): Locator {
  return dialog.locator('.sp-hf-approve input[type="checkbox"]');
}

function briefTextarea(dialog: Locator): Locator {
  return dialog.locator('textarea.sp-hf-prompt');
}

function localBrief(dialog: Locator): Locator {
  return dialog.locator('pre.sp-hf-prompt');
}

test.describe('handoff · local engine', () => {
  test('local default builds the deterministic brief with no AI request, and publishes the approved text', async ({ page }) => {
    const rig = await installMocks(page);
    const dialog = await openHandoff(page);

    await expect(dialog.getByRole('button', { name: 'Local', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(localBrief(dialog)).toContainText('# Pocket Kyoto');
    await expect(localBrief(dialog)).toContainText(`Intent: ${PLAN_INTENT}`);
    await expect(localBrief(dialog)).toContainText('Scope: whole board (13 included)');

    await expect(dialog.locator('.sp-hf-snippet code')).toContainText('mcpServers');
    await expect(dialog.locator('.sp-hf-snippet code')).toContainText('spoke');

    const approve = approveCheckbox(dialog);
    await expect(approve).not.toBeChecked();
    await expect(dialog.getByRole('button', { name: 'Publish snapshot' })).toBeDisabled();
    await approve.check();
    await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Ready to publish');
    await dialog.getByRole('button', { name: 'Publish snapshot' }).click();
    await expect(dialog.locator('.sp-hf-receipt')).toContainText('Snapshot published');

    expect(rig.briefCalls).toEqual([]);
    expect(rig.publishCalls).toHaveLength(1);
    const payload = rig.publishCalls[0];
    expect(payload.brief).toBe(await localBrief(dialog).textContent());
    expect(payload.brief).toContain('# Pocket Kyoto');
    expect(payload.intent).toBe(PLAN_INTENT);
    expect(payload.destination).toBe('t3');
    expect(payload.image.base64.length).toBeGreaterThan(100);
    await page.route('**/__spoke/handoffs/*/progress', route => route.fulfill({ json: {
      ok: true, id: `h_${'ab'.repeat(16)}`, progress: [{
        status: 'blocked', message: 'Need the station list', createdAt: new Date().toISOString(), itemIds: [payload.itemIds[0]],
      }],
    } }));
    await dialog.locator('.agent-updates summary').click();
    await expect(dialog.locator('.agent-updates')).toContainText('Need the station list');
    await dialog.getByRole('button', { name: /Find on board:/ }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: 'Transcript, outline and history' }).click();
    await page.getByRole('tab', { name: /^Outline/ }).click();
    await expect(page.locator('.outline-list')).toContainText('Agent: Blocked');
    expect(rig.external).toEqual([]);
  });

  test('changing scope resets approval in local mode', async ({ page }) => {
    const rig = await installMocks(page);
    const dialog = await openHandoff(page);
    expect(rig.briefCalls).toEqual([]);

    const approve = approveCheckbox(dialog);
    await expect(approve).toBeEnabled();
    await approve.check();
    await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Ready to publish');

    await dialog.getByText('Choose branches').click();
    const foodBranch = dialog.locator('.sp-hf-branch').filter({ hasText: /food/i });
    await foodBranch.getByRole('checkbox').uncheck();
    await expect(approve).not.toBeChecked();
    await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Approval required');
    await expect(localBrief(dialog)).toContainText('Scope: selected branch (10 included)');
    await expect(localBrief(dialog)).not.toContainText('Gion noodle alley');

    expect(rig.external).toEqual([]);
  });
});

test.describe('handoff · cloud engine', () => {
  test('auto-composes from the sanitized scope, supports manual edits and publishes the edited text', async ({ page }) => {
    const composedBrief = '# AI brief\n\n- Gion noodle alley\n- Saved places';
    const rig = await installMocks(page, { respondBrief: okBrief(composedBrief) });
    const dialog = await openHandoff(page);

    expect(rig.briefCalls).toEqual([]);
    await dialog.getByRole('button', { name: 'Nexus', exact: true }).click();

    await expect
      .poll(() => rig.briefCalls.length, { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
    const body = rig.briefCalls[rig.briefCalls.length - 1];
    expect(body.engine).toBe('nexus');
    expect(body.title).toBe('Pocket Kyoto');
    expect(body.intent).toBe(PLAN_INTENT);
    expect(body.destination).toBe('t3');

    const allowedItemKeys = new Set(['id', 'text', 'x', 'y', 'w', 'h', 'color', 'kind', 'status', 'group', 'visual']);
    const allowedEdgeKeys = new Set(['id', 'from', 'to', 'label']);
    expect(body.board.items).toHaveLength(13);
    expect(body.board.edges).toHaveLength(12);
    for (const item of body.board.items) {
      for (const key of Object.keys(item)) expect(allowedItemKeys.has(key)).toBe(true);
      expect(['accepted', 'open']).toContain(item.status);
    }
    for (const edge of body.board.edges) {
      for (const key of Object.keys(edge)) expect(allowedEdgeKeys.has(key)).toBe(true);
    }
    const serialized = JSON.stringify(body);
    expect(body.board.items.some(item => item.visual)).toBe(true);
    expect(serialized).not.toContain('"paths"');
    expect(serialized).not.toContain('insight');
    expect(serialized).not.toContain('transcript');
    const ids = new Set(body.board.items.map((item) => item.id));
    for (const edge of body.board.edges) {
      expect(ids.has(edge.from)).toBe(true);
      expect(ids.has(edge.to)).toBe(true);
    }

    await expect(briefTextarea(dialog)).toHaveValue(composedBrief, { timeout: 15_000 });
    const approve = approveCheckbox(dialog);
    await expect(approve).toBeEnabled({ timeout: 15_000 });
    await approve.check();
    await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Ready to publish');

    await briefTextarea(dialog).fill('# AI brief edited by hand');
    await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Approval required');
    await expect(approve).not.toBeChecked();

    await dialog.getByRole('button', { name: 'Restore AI draft' }).click();
    await expect(briefTextarea(dialog)).toHaveValue(composedBrief);

    await briefTextarea(dialog).fill('# AI brief edited by hand');
    await approve.check();
    await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Ready to publish');
    await dialog.getByRole('button', { name: 'Publish snapshot' }).click();
    await expect(dialog.locator('.sp-hf-receipt')).toContainText('Snapshot published');

    expect(rig.publishCalls).toHaveLength(1);
    expect(rig.publishCalls[0].brief).toBe('# AI brief edited by hand');
    expect(rig.external).toEqual([]);
  });

  test('scope, task and destination changes invalidate the composed brief, approval and request board', async ({ page }) => {
    const rig = await installMocks(page, { respondBrief: okBrief('# Composed AI brief') });
    const dialog = await openHandoff(page);

    await dialog.getByRole('button', { name: 'Gemini', exact: true }).click();
    await expect(briefTextarea(dialog)).toHaveValue('# Composed AI brief', { timeout: 15_000 });
    const geminiBody = rig.briefCalls[rig.briefCalls.length - 1];
    expect(geminiBody.engine).toBe('gemini');

    const approve = approveCheckbox(dialog);
    await expect(approve).toBeEnabled({ timeout: 15_000 });
    await approve.check();
    await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Ready to publish');

    await dialog.getByText('Choose branches').click();
    const foodBranch = dialog.locator('.sp-hf-branch').filter({ hasText: /food/i });
    const pending = Promise.withResolvers<void>();
    rig.setBriefResponder(async route => {
      await pending.promise;
      await okBrief('# Composed AI brief')(route);
    });
    await foodBranch.getByRole('checkbox').uncheck();
    await expect(approve).not.toBeChecked();
    await expect(approve).toBeDisabled();
    await expect(dialog.getByRole('status').filter({ hasText: 'Composing your brief with Gemini' })).toBeVisible();
    pending.resolve();
    await expect
      .poll(() => rig.briefCalls.length, { timeout: 15_000 })
      .toBeGreaterThan(1);
    const scopedBody = rig.briefCalls[rig.briefCalls.length - 1];
    expect(scopedBody.engine).toBe('gemini');
    const texts = scopedBody.board.items.map((item) => item.text);
    expect(texts).toHaveLength(10);
    expect(texts).not.toContain('Food spots');
    expect(texts).not.toContain('Gion noodle alley');
    expect(texts).not.toContain('Nishiki breakfast');
    const scopedIds = new Set(scopedBody.board.items.map((item) => item.id));
    for (const edge of scopedBody.board.edges) {
      expect(scopedIds.has(edge.from)).toBe(true);
      expect(scopedIds.has(edge.to)).toBe(true);
    }
    expect(scopedBody.board.edges).toHaveLength(9);
    await expect(briefTextarea(dialog)).toHaveValue('# Composed AI brief', { timeout: 15_000 });

    await dialog.getByRole('button', { name: 'Critique', exact: true }).click();
    await expect
      .poll(() => rig.briefCalls.length, { timeout: 15_000 })
      .toBeGreaterThan(2);
    const critiqueBody = rig.briefCalls[rig.briefCalls.length - 1];
    expect(critiqueBody.intent).toBe(CRITIQUE_INTENT);
    expect(critiqueBody.board.items).toHaveLength(10);

    await dialog.getByRole('button', { name: /^Cursor/ }).click();
    await expect
      .poll(() => rig.briefCalls.length, { timeout: 15_000 })
      .toBeGreaterThan(3);
    const cursorBody = rig.briefCalls[rig.briefCalls.length - 1];
    expect(cursorBody.destination).toBe('cursor');

    expect(rig.external).toEqual([]);
  });

  test('composer failures surface an error with retry and an explicit local fallback', async ({ page }) => {
    const rig = await installMocks(page, {
      respondBrief: failingBrief(503, 'Nexus is not configured on this machine.'),
    });
    const dialog = await openHandoff(page);

    await dialog.getByRole('button', { name: 'Nexus', exact: true }).click();
    const errorState = dialog.locator('.sp-hf-brief-error');
    await expect(errorState).toBeVisible({ timeout: 15_000 });
    await expect(errorState).toContainText('The AI brief could not be composed');
    await expect(errorState).toContainText('Check the provider setup');
    await expect(dialog.locator('.sp-hf-blocker')).toContainText('The AI brief could not be composed. Retry, or switch to the local brief.');
    const approve = approveCheckbox(dialog);
    await expect(approve).toBeDisabled();

    const callsAfterFailure = rig.briefCalls.length;
    await dialog.getByRole('button', { name: 'Use local brief' }).click();
    await expect(dialog.getByRole('button', { name: 'Local', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(localBrief(dialog)).toContainText('# Pocket Kyoto');
    await expect(briefTextarea(dialog)).toHaveCount(0);
    expect(rig.briefCalls.length).toBe(callsAfterFailure);

    await dialog.getByRole('button', { name: 'Nexus', exact: true }).click();
    await expect(dialog.locator('.sp-hf-brief-error')).toBeVisible({ timeout: 15_000 });
    rig.setBriefResponder(okBrief('# Brief after retry'));
    await dialog.getByRole('button', { name: 'Retry' }).click();
    await expect(briefTextarea(dialog)).toHaveValue('# Brief after retry', { timeout: 15_000 });

    expect(rig.external).toEqual([]);
  });

  test('a late response for an abandoned request never replaces the current brief', async ({ page }) => {
    const rig = await installMocks(page);
    rig.setBriefResponder(async (route, call) => {
      if (call === 1) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ brief: STALE_BRIEF, model: 'stale' }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ brief: FRESH_BRIEF, model: 'fresh' }) });
    });
    const dialog = await openHandoff(page);

    await dialog.getByRole('button', { name: 'Nexus', exact: true }).click();
    await expect.poll(() => rig.briefCalls.length).toBe(1);
    await dialog.getByRole('button', { name: 'Critique', exact: true }).click();

    await expect(briefTextarea(dialog)).toHaveValue(FRESH_BRIEF, { timeout: 15_000 });
    const intents = rig.briefCalls.map((call) => call.intent);
    expect(intents).toContain(CRITIQUE_INTENT);
    await page.waitForTimeout(1800);
    await expect(briefTextarea(dialog)).toHaveValue(FRESH_BRIEF);
    await expect(briefTextarea(dialog)).not.toHaveValue(STALE_BRIEF);
    await expect(dialog.locator('.sp-hf-brief-state')).toHaveCount(0);

    expect(rig.external).toEqual([]);
  });
});

test.describe('handoff · accessibility and narrow viewports', () => {
  test.use({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });

  test('the dialog stays operable at 320px with reduced motion', async ({ page }) => {
    const rig = await installMocks(page, { respondBrief: okBrief('# Composed AI brief') });
    const dialog = await openHandoff(page);

    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(page.locator('.sp-hf-dialog')).toBeFocused();

    const nexus = dialog.getByRole('button', { name: 'Nexus', exact: true });
    const gemini = dialog.getByRole('button', { name: 'Gemini', exact: true });
    const local = dialog.getByRole('button', { name: 'Local', exact: true });
    for (const button of [nexus, gemini, local]) {
      await expect(button).toBeVisible();
      await expect(button).toHaveAttribute('aria-pressed', /^(true|false)$/);
    }

    const pending = Promise.withResolvers<void>();
    rig.setBriefResponder(async route => {
      await pending.promise;
      await okBrief('# Composed AI brief')(route);
    });
    await nexus.click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Composing your brief with Nexus' })).toBeVisible({ timeout: 15_000 });
    pending.resolve();
    await expect(briefTextarea(dialog)).toHaveValue('# Composed AI brief', { timeout: 15_000 });
    await expect(briefTextarea(dialog)).toHaveAttribute('aria-label', 'Generated handoff prompt');

    const approve = approveCheckbox(dialog);
    await expect(approve).toBeVisible();
    await expect(approve).toBeEnabled({ timeout: 15_000 });
    await approve.check();
    await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Ready to publish');

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    await dialog.getByRole('button', { name: 'Close handoff review' }).click();
    await expect(dialog).toHaveCount(0);
    expect(rig.external).toEqual([]);
  });
});
