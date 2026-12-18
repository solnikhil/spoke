import { expect, test, type Locator, type Page } from '@playwright/test';

const BASE_URL = 'http://127.0.0.1:5184';
const STORAGE_KEY = 'spoke.workspace.v1';
const VAULT_PATTERN = /\/__spoke\/vault(?:\?.*)?$/;
const FIRST_SPEECH = 'Add an offline mode for commuters';
const SECOND_SPEECH = 'Add a booking reminder for students';
const OUTLINE_ORIGINAL = 'Gion noodle alley';
const OUTLINE_RENAMED = 'Gion ramen alley';

type SpeechResult = {
  isFinal: boolean;
  length: number;
  0: { transcript: string };
};

type SpeechInstance = {
  stops: number;
  onend: (() => void) | null;
  starts: number;
  fireStart: () => void;
  fireResult: (resultIndex: number, results: SpeechResult[]) => void;
};

type SpeechStub = {
  instances: SpeechInstance[];
};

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

async function openNotebook(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Transcript, outline and history' }).click();
  const panel = page.locator('#spoke-panel');
  await expect(panel).toBeVisible();
  return panel;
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

async function waitForPersisted(page: Page, fragment: string): Promise<void> {
  await expect
    .poll(async () => page.evaluate((key) => window.localStorage.getItem(key) ?? '', STORAGE_KEY))
    .toContain(fragment);
  await expect(page.locator('.save-status')).toHaveText('Saved');
}

async function installSpeechStub(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const stub: SpeechStub = { instances: [] };

    class FakeSpeechRecognition {
      continuous = false;
      interimResults = false;
      lang = '';
      maxAlternatives = 1;
      starts = 0;
      onstart: (() => void) | null = null;
      onresult: ((event: { resultIndex: number; results: SpeechResult[] }) => void) | null = null;
      onerror: ((event: { error: string; message?: string }) => void) | null = null;
      onend: (() => void) | null = null;

      constructor() {
        stub.instances.push(this);
      }

      start() {
        this.starts += 1;
      }

      stops = 0;
      stop() { this.stops++; }

      abort() {}

      fireStart() {
        this.onstart?.();
      }

      fireResult(resultIndex: number, results: SpeechResult[]) {
        this.onresult?.({ resultIndex, results });
      }
    }

    const speechWindow = window as unknown as {
      __speechStub: SpeechStub;
      SpeechRecognition: typeof FakeSpeechRecognition;
      webkitSpeechRecognition: typeof FakeSpeechRecognition;
    };
    speechWindow.__speechStub = stub;
    speechWindow.SpeechRecognition = FakeSpeechRecognition;
    speechWindow.webkitSpeechRecognition = FakeSpeechRecognition;
  });
}

async function speechState(page: Page): Promise<{ instances: number; starts: number[] }> {
  return page.evaluate(() => {
    const stub = (window as unknown as { __speechStub: SpeechStub }).__speechStub;
    return {
      instances: stub.instances.length,
      starts: stub.instances.map((instance) => instance.starts),
    };
  });
}

async function fireSpeechStart(page: Page): Promise<void> {
  await page.evaluate(() => {
    const stub = (window as unknown as { __speechStub: SpeechStub }).__speechStub;
    stub.instances.at(-1)!.fireStart();
  });
}

async function fireSpeechResult(
  page: Page,
  resultIndex: number,
  results: SpeechResult[],
): Promise<void> {
  await page.evaluate(
    ({ index, items }) => {
      const stub = (window as unknown as { __speechStub: SpeechStub }).__speechStub;
      stub.instances.at(-1)!.fireResult(index, items);
    },
    { index: resultIndex, items: results },
  );
}

function finalResult(transcript: string): SpeechResult {
  return { isFinal: true, length: 1, 0: { transcript } };
}

test('a spoken T3 request prepares a scoped thread and waits for explicit launch', async ({ page }) => {
  await installSpeechStub(page);
  await prepareLocalPage(page);
  const actions: string[] = [];
  await page.route('**/__spoke/direct*', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { configured: true, endpoint: 'Mock T3' } });
    const payload = route.request().postDataJSON();
    actions.push(payload.action);
    return route.fulfill({ json: payload.action === 'connect' ? { status: 'ready' } : { status: 'accepted', message: 'Mock thread started' } });
  });
  await page.route('**/__spoke/handoffs', route => {
    const payload = route.request().postDataJSON();
    expect(payload.brief).toBe('Review this travel app');
    expect(payload.itemIds).toHaveLength(13);
    expect(payload.image.base64).toMatch(/^iVBOR/);
    actions.push('publish');
    return route.fulfill({ json: { ok: true, handoff: { id: `h_${'a'.repeat(32)}` } } });
  });
  await page.goto('/');
  await openExampleBoard(page);
  await page.locator('.mic-btn').click();
  await page.getByRole('button', { name: 'Turn on microphone' }).click();
  await fireSpeechStart(page);
  await fireSpeechResult(page, 0, [finalResult('Okay, hand off this thing to T3 Code.')]);
  const message = page.getByLabel('First agent message');
  await expect(message).toHaveValue(/Pocket Kyoto/);
  expect(actions).toEqual([]);
  await message.fill('Review this travel app');
  await page.getByRole('button', { name: 'Publish and start agent' }).click();
  await expect(page.getByText('Mock thread started')).toBeVisible();
  expect(actions).toEqual(['connect', 'publish', 'send']);
});

test('voice input waits for start and ignores a repeated final result', async ({ page }) => {
  await installSpeechStub(page);
  await prepareLocalPage(page);
  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.board-title')).toHaveText('Untitled board');

  const mic = page.locator('.mic-btn');
  await mic.click();
  const permission = page.getByRole('dialog', { name: 'Use your voice on this board?' });
  await expect(permission).toBeVisible();
  await permission.getByRole('button', { name: 'Turn on microphone' }).click();
  await expect(permission).toHaveCount(0);

  await expect.poll(() => speechState(page)).toEqual({ instances: 1, starts: [1] });
  await expect(mic).toHaveAttribute('aria-label', 'Cancel voice input');
  await expect(mic).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.listen-bubble')).toHaveCount(0);

  await fireSpeechStart(page);
  await expect(mic).toHaveAttribute('aria-label', 'Stop listening');
  await expect(mic).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.listen-bubble')).toContainText('Listening');

  const partial = { ...finalResult('Add an offline mode'), isFinal: false };
  await fireSpeechResult(page, 0, [partial, { ...finalResult('for travelers'), isFinal: false }]);
  await expect(page.locator('.heard')).toContainText('Add an offline mode for travelers');
  await fireSpeechResult(page, 1, [partial, { ...finalResult('for commuters'), isFinal: false }]);
  await expect(page.locator('.heard')).toContainText(FIRST_SPEECH);
  await fireSpeechResult(page, 1, [partial]);
  await expect(page.locator('.heard')).toContainText('Add an offline mode');
  await expect(page.locator('.heard')).not.toContainText('commuters');
  await fireSpeechResult(page, 0, [finalResult(FIRST_SPEECH)]);
  await fireSpeechResult(page, 0, [finalResult(FIRST_SPEECH), finalResult(SECOND_SPEECH)]);

  const panel = await openNotebook(page);
  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(2);
  await expect(panel.locator('.transcript-text')).toHaveText([FIRST_SPEECH, SECOND_SPEECH]);
  await expect(panel.locator('.source-chip')).toHaveText(['Voice', 'Voice']);
});

test('Stop drains the last phrase once and keeps unconfirmed words editable without committing them', async ({ page }) => {
  await installSpeechStub(page);
  await prepareLocalPage(page);
  await page.goto('/');
  const mic = page.locator('.mic-btn');
  await mic.click();
  await page.getByRole('button', { name: 'Turn on microphone' }).click();
  await fireSpeechStart(page);
  await fireSpeechResult(page, 0, [{ ...finalResult('Add an offline'), isFinal: false }]);
  await mic.click();
  await expect(mic).toBeDisabled();
  await fireSpeechResult(page, 0, [finalResult(FIRST_SPEECH)]);
  await fireSpeechResult(page, 0, [finalResult(FIRST_SPEECH)]);
  const finish = () => page.evaluate(() => {
    const instance = (window as unknown as { __speechStub: SpeechStub }).__speechStub.instances.at(-1)!;
    instance.onend?.();
    return instance.stops;
  });
  expect(await finish()).toBe(1);
  await expect(mic).toBeEnabled();
  await mic.click();
  await fireSpeechStart(page);
  await fireSpeechResult(page, 0, [{ ...finalResult('Delete selected'), isFinal: false }]);
  await mic.click();
  expect(await finish()).toBe(1);
  await expect(page.locator('.composer-input')).toHaveValue('Delete selected');
  const panel = await openNotebook(page);
  await expect(panel.locator('.transcript-text')).toHaveText([FIRST_SPEECH]);
});

test('desktop outline edit closes the panel, focuses the editor, and saves the new label', async ({
  page,
}) => {
  await prepareLocalPage(page);
  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await openExampleBoard(page);

  const panel = await openNotebook(page);
  await showTab(panel, 'Outline');
  const row = panel.locator('.outline-item').filter({ hasText: OUTLINE_ORIGINAL });
  await expect(row).toHaveCount(1);
  await row.locator('.outline-edit').click();

  await expect(page.locator('#spoke-panel')).toHaveCount(0);
  const editor = page.getByRole('textbox', { name: 'Edit item text' });
  await expect(editor).toBeVisible();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(OUTLINE_ORIGINAL);

  await editor.fill(OUTLINE_RENAMED);
  await editor.press('Enter');
  await expect(editor).toHaveCount(0);
  await waitForPersisted(page, OUTLINE_RENAMED);

  const reopened = await openNotebook(page);
  await showTab(reopened, 'Outline');
  await expect(reopened.locator('.outline-text').filter({ hasText: OUTLINE_RENAMED })).toHaveCount(1);
  await expect(reopened.locator('.outline-text').filter({ hasText: OUTLINE_ORIGINAL })).toHaveCount(0);
});

test('changing branches resets approval and clearing every branch blocks publishing', async ({
  page,
}) => {
  await prepareLocalPage(page);
  const net = trackNetwork(page);
  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await openExampleBoard(page);

  await page.locator('.expand-chat').click();
  await page.getByLabel('Type a thought').fill('open review');
  await page.getByLabel('Type a thought').press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Review before you publish' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.sp-hf-status-pill')).toHaveText('Local service ready', {
    timeout: 15000,
  });
  await expect(
    dialog.getByRole('img', { name: 'Board preview for Pocket Kyoto: whole board' }),
  ).toBeVisible({ timeout: 15000 });

  const approve = dialog.locator('.sp-hf-approve input[type="checkbox"]');
  const publish = dialog.getByRole('button', { name: 'Publish snapshot' });
  const prompt = dialog.locator('.sp-hf-prompt');
  await expect(approve).toBeEnabled();
  await expect(approve).not.toBeChecked();
  await approve.check();
  await expect(approve).toBeChecked();
  await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Ready to publish');
  await expect(publish).toBeEnabled();
  await expect(prompt).toContainText('Food spots');

  await dialog.getByText('Choose branches').click();
  const foodBranch = dialog.locator('.sp-hf-branch').filter({ hasText: /food/i });
  const audioBranch = dialog.locator('.sp-hf-branch').filter({ hasText: /audio/i });
  await expect(foodBranch.getByRole('checkbox')).toBeChecked();
  await expect(audioBranch.getByRole('checkbox')).toBeChecked();
  await foodBranch.getByRole('checkbox').uncheck();

  await expect(foodBranch.getByRole('checkbox')).not.toBeChecked();
  await expect(audioBranch.getByRole('checkbox')).toBeChecked();
  await expect(approve).not.toBeChecked();
  await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Approval required');
  await expect(publish).toBeDisabled();
  await expect.poll(async () => prompt.textContent()).toContain('Scope: selected branch (10 included)');
  await expect(prompt).not.toContainText('Food spots');
  await expect(prompt).not.toContainText('Gion noodle alley');
  await expect(prompt).not.toContainText('Nishiki breakfast');
  await expect(prompt).toContainText('Audio walks');
  await expect(prompt).toContainText("Philosopher's Path");
  await expect(prompt).toContainText('Offline maps');
  await expect(prompt).toContainText('Saved places');
  await expect(prompt).toContainText('Pocket Kyoto');

  await dialog.getByRole('button', { name: /^Selection/ }).click();
  await expect(dialog.locator('.sp-hf-branch').getByRole('checkbox')).toHaveCount(5);
  for (const checkbox of await dialog.locator('.sp-hf-branch').getByRole('checkbox').all()) {
    await expect(checkbox).not.toBeChecked();
  }
  await expect(dialog.locator('.sp-hf-blocker')).toHaveText(
    'No branches are chosen, so there is nothing to publish. Choose a branch or All board.',
  );
  await expect(approve).toBeDisabled();
  await expect(publish).toBeDisabled();
  await expect.poll(async () => prompt.textContent()).toContain('Scope: selected branch (0 included)');
  await expect(prompt).not.toContainText('Audio walks');
  await expect(prompt).not.toContainText('Food spots');

  expectOnlyVaultBackups(net);
});
