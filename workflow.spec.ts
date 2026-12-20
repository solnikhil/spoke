import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import type { Frame } from './boardRecorder.ts';
import { captureStyles } from './capture.ts';
import { brief, scope, type Board } from './model.ts';
import { workingBoard } from './workingBoard.ts';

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

async function replaySpeech(page: Page, style: string, events: { kind: string; text?: string }[]) {
  await installSpeechStub(page);
  await prepareLocalPage(page);
  await page.addInitScript(() => {
    const ctx = CanvasRenderingContext2D.prototype;
    const scale = ctx.scale;
    ctx.scale = function (x, y) {
      scale.call(this, x, y);
      if (!this.canvas.matches('.stage canvas')) return;
      const { a, e, f } = this.getTransform();
      this.canvas.dataset.view = JSON.stringify({ k: a / devicePixelRatio, x: e / devicePixelRatio, y: f / devicePixelRatio });
    };
  });
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== BASE_URL) return route.abort();
    if (VAULT_PATTERN.test(url.href)) return route.fallback();
    if (url.pathname.startsWith('/__spoke/')) return route.fulfill({ json: {} });
    return route.continue();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /^Board: / }).click();
  await page.getByRole('group', { name: 'Capture style for this board' })
    .getByRole('menuitemradio', { name: new RegExp(`^${style}$`, 'i') }).click();
  await page.locator('.mic-btn').click();
  await page.getByRole('button', { name: 'Turn on microphone' }).click();
  await fireSpeechStart(page);
  const finals: SpeechResult[] = [];
  const views: string[] = [];
  for (const event of events) {
    if (!event.text || !['Caption', 'Final'].includes(event.kind)) continue;
    const index = finals.length;
    const result = finalResult(event.text);
    if (event.kind === 'Final') finals.push(result);
    else result.isFinal = false;
    await fireSpeechResult(page, index, result.isFinal ? finals : [...finals, result]);
    if (result.isFinal) {
      const view = await page.evaluate(async () => {
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        return document.querySelector<HTMLCanvasElement>('.stage canvas')!.dataset.view;
      });
      expect(view).toBeTruthy();
      views.push(view!);
    }
  }
  await page.waitForFunction(({ key, count }) => {
    const data = JSON.parse(localStorage.getItem(key) ?? '{"boards":[]}');
    const doc = data.boards.find((b: {id: string}) => b.id === data.activeId);
    return doc?.transcript.length === count && doc.transcript.every((e: {source: string; pending?: boolean}) => e.source === 'voice' && !e.pending);
  }, { key: STORAGE_KEY, count: finals.length }, { timeout: 6000 });
  const doc = await page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key)!);
    return data.boards.find((b: {id: string}) => b.id === data.activeId);
  }, STORAGE_KEY);
  expect(doc.captureStyle ?? 'adaptive').toBe(style);
  const cameraChanges = views.filter((view, index) => index > 0 && view !== views[index - 1]).length;
  return { board: doc.board as Board, transcript: doc.transcript as {changed: boolean}[], cameraChanges };
}

async function lastItemVisible(page: Page, board: Board) {
  return page.locator('.stage canvas').evaluate((canvas, item) => {
    const { x, y, k } = JSON.parse(canvas.getAttribute('data-view')!);
    const rect = canvas.getBoundingClientRect();
    const left = rect.left + x + item.x * k;
    const top = rect.top + y + item.y * k;
    const right = left + item.w * k;
    const bottom = top + item.h * k;
    if (left < rect.left - 1 || top < rect.top - 1 || right > rect.right + 1 || bottom > rect.bottom + 1) return false;
    return !Array.from(document.querySelectorAll('.drawing-dock, #board-chat, .brand-cluster, .top-actions, .zoom-cluster'))
      .map(element => element.getBoundingClientRect())
      .some(box => box.width && box.height && left < box.right && right > box.left && top < box.bottom && bottom > box.top);
  }, board.items.at(-1)!);
}

function captureMetrics(board: Board) {
  const labels = board.items.filter(i => !['rejected', 'superseded'].includes(i.status))
    .map(i => i.text.trim().toLowerCase().replace(/\s+/g, ' '));
  const overlaps = board.items.reduce((count, item, index) => count + board.items.slice(index + 1).filter(other =>
    item.x < other.x + other.w && other.x < item.x + item.w &&
    item.y < other.y + other.h && other.y < item.y + item.h).length, 0);
  return { objects: board.items.length, links: board.edges.length, overlaps, duplicateLabels: labels.length - new Set(labels).size };
}

test.describe('capture simulation', () => {
  test.use({ reducedMotion: 'reduce', serviceWorkers: 'block' });
  test('a saved note wall reopens at reading size on a phone and Fit still shows the overview', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const events = Array.from({ length: 14 }, (_, i) => ({ kind: 'Final', text: `Trail marker ${i + 1} near the station` }));
    const { board } = await replaySpeech(page, 'adaptive', events);
    expect(board.items.length).toBeGreaterThan(10);
    await page.reload();
    const zoom = () => page.locator('.stage canvas').evaluate(canvas => JSON.parse(canvas.getAttribute('data-view') ?? '{}').k ?? 0);
    await expect.poll(zoom).toBeGreaterThan(.7);
    expect(await lastItemVisible(page, workingBoard(board))).toBe(true);
    await page.keyboard.press('Control+0');
    await expect.poll(zoom).toBeLessThan(.6);
  });

  test('a long final turn stays above the microphone on a small phone', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    const events = ['Trip planner.', 'Local maps.', 'Train times. Station platforms. Missed connections. Last train home.']
      .map(text => ({ kind: 'Final', text }));
    const { board } = await replaySpeech(page, 'adaptive', events);
    expect(board.items.at(-1)?.text).toBe('Last train home');
    expect(await lastItemVisible(page, board)).toBe(true);
  });
  for (const style of captureStyles) {
    test(`${style}: revisions, discarded ideas, selected formatting and deliberate flows`, async ({ page }) => {
      const turns = [
        'Offline maps. Trail search.', 'And maybe voice guidance.', 'Let me think.',
        'What about badges? Nah, skip badges for now.', 'Maybe by email?', 'Actually, make it in-app instead of email.',
        'We could also', 'Trail search.', 'Never upload locations.',
        'Select all', 'Circle these together', 'Show these as a list', 'Turn these into a diagram', 'Keep these loose',
        'Draw the user flow: Cart, Payment, Confirmation.',
      ];
      const { board, transcript } = await replaySpeech(page, style, turns.map(text => ({ kind: 'Final', text })));
      expect.soft(captureMetrics(board)).toEqual({ objects: 8, links: 2, overlaps: 0, duplicateLabels: 0 });
      expect.soft(transcript.flatMap((t, i) => !t.changed ? [i] : [])).toEqual(expect.arrayContaining([2, 3, 6, 7]));
      const notes = board.items.slice(0, 5);
      expect.soft(notes.every(i => i.presentation === 'loose' && i.enclosure && !i.group)).toBe(true);
      expect.soft(scope(board, []).items.map(i => i.text)).toEqual(['Offline maps', 'Trail search', 'In-app', 'Never upload locations']);
      expect.soft(brief(board, 'Maps', 'Build', [notes[0].id])).not.toMatch(/guidance|trail search|cart/i);
      expect.soft(board.items.slice(-3).map(i => i.text)).toEqual(['Cart', 'Payment', 'Confirmation']);
    });
  }

  const recording = process.env.SPOKE_REPLAY_ZIP;
  if (recording) {
    for (const width of [320, 760, 1440]) {
      test(`private recording at ${width}px`, async ({ browser }, info) => {
        test.setTimeout(120_000);
        const files = unzipSync(await readFile(recording), { filter: f => f.name === 'timeline.json' && f.originalSize < 16 * 1024 * 1024 });
        const { timeline } = JSON.parse(strFromU8(files['timeline.json'])) as {timeline: Frame[]};
        const events = timeline.flatMap(frame => frame.events);
        expect(events.some(e => e.kind === 'Final' && e.text)).toBe(true);
        const last = timeline.at(-1)!;
        console.log({ width, recorded: { objects: last.items, links: last.links }, captions: events.filter(e => e.kind === 'Caption').length });
        let expected: string[] | undefined;
        for (const style of captureStyles) {
          const page = await browser.newPage({ baseURL: BASE_URL, viewport: { width, height: width === 320 ? 640 : 900 },
            reducedMotion: 'reduce', serviceWorkers: 'block' });
          try {
            const { board, transcript, cameraChanges } = await replaySpeech(page, style, events);
            const view = workingBoard(board);
            const metrics = captureMetrics(view);
            expect(board.items.length).toBeGreaterThan(0);
            const briefs = [[], ...board.items.map(i => [i.id])].map(ids => brief(board, 'Replay', 'Build', ids));
            const drift = expected ? briefs.filter((s, i) => s !== expected![i]).length + Math.max(0, expected.length - briefs.length) : 0;
            expected ??= briefs;
            const visible = view.items.length ? await lastItemVisible(page, view) : null;
            const report = { width, style, finals: transcript.length, edits: transcript.filter(t => t.changed).length,
              ...metrics, storedObjects: board.items.length, drift, cameraChanges, lastItemVisible: visible };
            console.log(JSON.stringify(report));
            await page.screenshot({ path: info.outputPath(`${style}.png`) });
            await writeFile(info.outputPath(`${style}.json`), JSON.stringify({ report, board }, null, 2));
            if (visible !== null) expect.soft(visible).toBe(true);
            expect.soft(drift).toBe(0);
            expect.soft(metrics.overlaps).toBe(0);
            expect.soft(metrics.duplicateLabels).toBe(0);
          } finally {
            await page.close();
          }
        }
      });
    }
  }
});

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

test('a spoken "send only X and Y" opens the handoff scoped to those parts and adds nothing to the board', async ({ page }) => {
  await installSpeechStub(page);
  await prepareLocalPage(page);
  const actions: string[] = [];
  await page.route('**/__spoke/direct*', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { configured: true, endpoint: 'Mock T3' } });
    const payload = route.request().postDataJSON();
    actions.push(payload.action);
    return route.fulfill({ json: payload.action === 'connect' ? { status: 'ready' } : { status: 'accepted', message: 'Mock thread started' } });
  });
  let itemIds: string[] = [];
  await page.route('**/__spoke/handoffs', route => {
    itemIds = route.request().postDataJSON().itemIds;
    actions.push('publish');
    return route.fulfill({ json: { ok: true, handoff: { id: `h_${'b'.repeat(32)}` } } });
  });
  await page.route('**/__spoke/studio', route => {
    actions.push('studio');
    return route.abort();
  });
  await page.goto('/');
  await openExampleBoard(page);
  await page.locator('.mic-btn').click();
  await page.getByRole('button', { name: 'Turn on microphone' }).click();
  await fireSpeechStart(page);
  await fireSpeechResult(page, 0, [finalResult('Only the fo send only the food spots and the audio walks to T three code.')]);
  const message = page.getByLabel('First agent message');
  await expect(message).toBeVisible();
  await message.fill('Build these two parts');
  await page.getByRole('button', { name: 'Publish and start agent' }).click();
  await expect(page.getByText('Mock thread started')).toBeVisible();
  expect(actions).toEqual(['connect', 'publish', 'send']);
  expect([...itemIds].sort()).toEqual(['audio', 'audio-n1', 'audio-n2', 'food', 'food-n1', 'food-n2']);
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

test('spoken capture respects board preferences, keeps marks after reload and lets undo remove only the mark', async ({ page }) => {
  await installSpeechStub(page);
  await prepareLocalPage(page);
  await page.goto('/');
  const openMenu = page.getByRole('button', { name: /^Board: / });
  const saved = () => page.evaluate(key => {
    const data = JSON.parse(localStorage.getItem(key) ?? '{"boards":[]}');
    return data.boards.find((board: { id: string }) => board.id === data.activeId);
  }, STORAGE_KEY);
  await page.locator('.mic-btn').click();
  await page.getByRole('button', { name: 'Turn on microphone' }).click();
  await fireSpeechStart(page);
  const speech = [finalResult('Recurring payments')];
  await fireSpeechResult(page, 0, speech);
  await expect.poll(async () => (await saved())?.board.items[0]?.presentation).toBe('loose');
  await openMenu.click();
  const outline = page.getByRole('menuitemradio', { name: 'Outline' });
  await outline.focus();
  await outline.press('Enter');
  await expect(openMenu).toBeFocused();
  speech.push(finalResult('Renewal reminders'));
  await fireSpeechResult(page, 1, speech);
  await expect.poll(async () => (await saved()).board.items[1]?.presentation).toBe('outline');
  speech.push(finalResult('Circle recurring payments'));
  await fireSpeechResult(page, 2, speech);
  await expect.poll(async () => (await saved()).board.items[0].emphasis).toBe('circle');
  await page.reload();
  await openMenu.click();
  await expect(outline).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await page.getByRole('group', { name: 'Undo and redo' }).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await saved()).board.items[0].emphasis).toBeUndefined();
  const result = await saved();
  expect(result.board.items).toMatchObject([{ presentation: 'loose' }, { presentation: 'outline' }]);
  expect(result.board.edges).toEqual([]);
  expect(result.transcript).toHaveLength(3);
});

test('developer recorder syncs voice with rendered board changes and supports local replay, export and deletion', async ({ page }) => {
  await installSpeechStub(page);
  await prepareLocalPage(page);
  await page.goto('/');
  const settings = async () => {
    await page.keyboard.press('Control+,');
    await page.getByRole('button', { name: 'Developer' }).click();
  };
  const toggle = page.getByRole('switch', { name: 'Record voice sessions' });
  await expect(page.locator('.toolstrip')).toBeVisible();
  await settings();
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.reload();
  const mic = page.locator('.mic-btn');
  await mic.click();
  await page.getByRole('button', { name: 'Turn on microphone' }).click();
  await fireSpeechStart(page);
  await expect(page.locator('.capture-badge')).toBeVisible();
  const partial = 'Add an offline';
  await fireSpeechResult(page, 0, [{ ...finalResult(partial), isFinal: false }]);
  await expect(page.locator('.heard')).toHaveText(partial);
  await page.getByRole('button', { name: 'Flag moment' }).click();
  await fireSpeechResult(page, 0, [finalResult(FIRST_SPEECH)]);
  await fireSpeechResult(page, 0, [finalResult(FIRST_SPEECH)]);
  await mic.click();
  await page.evaluate(() => (window as unknown as { __speechStub: SpeechStub }).__speechStub.instances[0].onend?.());
  await expect(page.locator('.capture-badge')).toHaveCount(0);
  await settings();
  await expect(toggle).toBeChecked();
  await expect(page.getByAltText('Recorded canvas')).toBeVisible();
  await page.locator('.replay-flags button').click();
  await expect(page.locator('.replay-caption')).toContainText(partial);
  await page.locator('.replay-events button').filter({ hasText: 'Final' }).first().click();
  await expect(page.locator('.replay-caption')).toContainText(FIRST_SPEECH);
  await page.getByLabel('Board timeline').press('End');
  await expect(page.locator('.replay-caption')).toContainText('1 object');
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export ZIP' }).click();
  const zip = unzipSync(await readFile(await (await pending).path()));
  const { timeline } = JSON.parse(strFromU8(zip['timeline.json'])) as { timeline: (Frame & { image: string })[] };
  const events = timeline.flatMap(row => row.events);
  expect(events.filter(e => e.kind === 'Final').map(e => e.text)).toEqual([FIRST_SPEECH]);
  expect(events.some(e => e.kind === 'Caption' && e.text === partial)).toBe(true);
  expect(timeline[0].items).toBe(0);
  expect(timeline.at(-1)?.items).toBe(1);
  expect(timeline.every(row => row.events.every(event => event.ms <= row.ms))).toBe(true);
  expect(zip[timeline[0].image]).not.toEqual(zip[timeline.at(-1)!.image]);
  expect(strFromU8(zip['index.html'])).toContain(FIRST_SPEECH);
  await toggle.uncheck();
  await page.reload();
  await expect(page.locator('.toolstrip')).toBeVisible();
  await settings();
  await expect(toggle).not.toBeChecked();
  await page.getByLabel('Delete recording').click();
  await page.getByText('Delete permanently').click();
  await expect(page.getByText(/No recordings yet/)).toBeVisible();
  await page.keyboard.press('Escape');
  const panel = await openNotebook(page);
  await expect(panel.locator('.transcript-text')).toHaveText([FIRST_SPEECH]);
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

for (const configured of [false, true]) {
  test(`T3 review keeps the brief and PNG available during ${configured ? 'authorization' : 'offline use'}`, async ({ page }) => {
    await installSpeechStub(page);
    await prepareLocalPage(page);
    const actions: string[] = [];
    await page.route('**/__spoke/direct*', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { configured } });
      actions.push(route.request().postDataJSON().action);
      return route.fulfill({ json: { status: 'authorize', url: 'https://example.com/authorize' } });
    });
    await page.goto('/');
    await openExampleBoard(page);
    await page.locator('.mic-btn').click();
    await page.getByRole('button', { name: 'Turn on microphone' }).click();
    await fireSpeechStart(page);
    await fireSpeechResult(page, 0, [finalResult('Hand off this thing to T3 Code.')]);
    const message = page.getByLabel('First agent message');
    await expect(message).toHaveValue(/Pocket Kyoto/);
    await message.fill('My edited plan');
    await expect(page.locator('.launch a[download]')).toHaveAttribute('href', /^data:image\/png/);
    const publish = page.getByRole('button', { name: 'Publish and start agent' });
    if (configured) {
      await publish.click();
      await expect(page.getByRole('link', { name: 'Authorize T3 Code' })).toBeVisible();
    } else {
      await expect(publish).toHaveCount(0);
      await expect(page.getByText('Connect T3 Code', { exact: true })).toBeVisible();
    }
    for (const width of [1096, 700, 320]) {
      await page.setViewportSize({ width, height: 780 });
      await expect.poll(() => page.locator('.launch').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    }
    await expect(message).toHaveValue('My edited plan');
    expect(actions).toEqual(configured ? ['connect'] : []);
  });
}
