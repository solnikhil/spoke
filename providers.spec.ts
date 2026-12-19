import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
  type WebSocketRoute,
} from '@playwright/test';

const BASE_URL = 'http://localhost:5184';
const STORAGE_KEY = 'spoke.workspace.v1';
const PREFS_KEY = 'spoke.providers.v2';
const THOUGHT = 'Add offline maps for commuters';
const AI_MODEL = 'nexus-auto-test';
const FIRST_VOICE = 'Add a booking reminder for students';
const SECOND_VOICE = 'Add a calendar sync for students';
const SPEC_TEXT = 'Speculative draft node';
const FAILED_FLAG = 'Not applied · Nexus Auto request failed';
const SPOKE_BASE = [
  '/__spoke/engines',
  '/__spoke/local-voice',
  '/__spoke/providers',
  '/__spoke/vault',
  '/__spoke/studio',
];

type Visual = {
  shape: string;
  icon?: string;
  lines?: string[];
};

type Node = {
  id: string;
  text: string;
  kind: string;
  status: string;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
  visual: Visual;
};

type Edge = { id: string; from: string; to: string; label?: string };

type Insight = {
  summary: string;
  decisions: string[];
  questions: string[];
  considerations: string[];
  answer?: string;
};

type Board = { items: Node[]; edges: Edge[] };

type StudioRequest = {
  board: { items: Node[]; edges: Edge[]; insight?: unknown };
  selected: string[];
  text: string;
  context: string[];
  engine: string;
  preview: boolean;
};

type StoredDoc = {
  id: string;
  title: string;
  board: { items: Node[]; edges: Edge[]; insight?: Insight };
  transcript: Array<{
    id: string;
    source: string;
    text: string;
    changed: boolean;
    detail?: string;
    pending?: boolean;
  }>;
  past: unknown[];
  future: unknown[];
};

type StoredWorkspace = { version: number; activeId: string; boards: StoredDoc[] };

const EMPTY_INSIGHT: Insight = { summary: '', decisions: [], questions: [], considerations: [] };

function node(
  id: string,
  text: string,
  kind: string,
  status: string,
  color: string,
  x: number,
  y: number,
  w: number,
  h: number,
  visual: Visual,
): Node {
  return { id, text, kind, status, color, x, y, w, h, visual };
}

const AI_BOARD: Board = {
  items: [
    node('ai-maps', 'Offline maps', 'feature', 'accepted', '#ffedd5', -260, 0, 220, 96, {
      shape: 'screen',
      icon: 'map',
      lines: ['Offline maps', 'Works without signal'],
    }),
    node('ai-commuters', 'Commuters', 'actor', 'accepted', '#dcfce7', -560, 0, 200, 96, {
      shape: 'person',
      icon: 'user',
      lines: ['Daily commuters'],
    }),
    node('ai-cached-tiles', 'Cached city tiles', 'action', 'accepted', '#dbeafe', 40, 0, 220, 96, {
      shape: 'database',
      icon: 'database',
      lines: ['Tile cache', 'Stored on device'],
    }),
  ],
  edges: [
    { id: 'ai-e1', from: 'ai-commuters', to: 'ai-maps', label: 'uses' },
    { id: 'ai-e2', from: 'ai-maps', to: 'ai-cached-tiles', label: 'needs' },
  ],
};

const AI_INSIGHT: Insight = {
  summary: 'A commuter app that keeps maps usable without a signal.',
  decisions: ['Offline maps must work without a connection'],
  questions: ['Which cities launch first?'],
  considerations: ['Tile storage size on phones'],
};

const SPEC_BOARD: Board = {
  items: [
    node('spec-draft', SPEC_TEXT, 'note', 'proposed', '#f3e8ff', 0, 0, 220, 96, {
      shape: 'note',
      icon: 'sticky-note',
      lines: [SPEC_TEXT],
    }),
  ],
  edges: [],
};

const BOOKING_BOARD: Board = {
  items: [
    node('ai-booking', 'Booking reminder', 'feature', 'accepted', '#ffedd5', -120, 0, 220, 96, {
      shape: 'screen',
      icon: 'bell',
      lines: ['Booking reminder'],
    }),
    node('ai-students', 'Students', 'actor', 'accepted', '#dcfce7', -420, 0, 200, 96, {
      shape: 'person',
      icon: 'user',
      lines: ['Students'],
    }),
  ],
  edges: [{ id: 'ai-ve1', from: 'ai-students', to: 'ai-booking', label: 'gets' }],
};

const BOOKING_INSIGHT: Insight = {
  summary: 'Students receive booking reminders before their appointments.',
  decisions: ['Reminders are opt-in'],
  questions: ['SMS or push notifications first?'],
  considerations: ['Quiet hours'],
};

const CALENDAR_BOARD: Board = {
  items: [
    ...BOOKING_BOARD.items,
    node('ai-calendar', 'Calendar sync', 'feature', 'accepted', '#dbeafe', 180, 0, 220, 96, {
      shape: 'terminal',
      icon: 'calendar',
      lines: ['Two-way sync'],
    }),
  ],
  edges: [
    ...BOOKING_BOARD.edges,
    { id: 'ai-ve2', from: 'ai-booking', to: 'ai-calendar', label: 'syncs with' },
  ],
};

const CALENDAR_INSIGHT: Insight = {
  summary: 'Students receive booking reminders that sync with their calendars.',
  decisions: ['Reminders are opt-in', 'Calendar sync is two-way'],
  questions: ['SMS or push notifications first?'],
  considerations: ['Quiet hours', 'Calendar consent'],
};

test.use({
  baseURL: BASE_URL,
  channel: 'chrome',
  viewport: { width: 1440, height: 900 },
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  },
});

type Traffic = { external: string[]; unexpected: string[]; spoke: string[] };

function trackTraffic(page: Page, allowedSpoke: string[], allowedWs: string[] = []): Traffic {
  const traffic: Traffic = { external: [], unexpected: [], spoke: [] };
  const base = new URL(BASE_URL);
  page.on('request', (request) => {
    const url = request.url();
    if (!/^https?:/i.test(url)) return;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      traffic.external.push(`${request.method()} ${url}`);
      return;
    }
    if (parsed.origin !== base.origin) {
      traffic.external.push(`${request.method()} ${url}`);
      return;
    }
    if (parsed.pathname.startsWith('/__spoke/')) {
      traffic.spoke.push(`${request.method()} ${parsed.pathname}`);
      if (!allowedSpoke.includes(parsed.pathname)) {
        traffic.unexpected.push(`${request.method()} ${parsed.pathname}`);
      }
    }
  });
  page.on('websocket', (ws) => {
    const url = ws.url();
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      traffic.external.push(`WS ${url}`);
      return;
    }
    if (parsed.host !== base.host) {
      traffic.external.push(`WS ${url}`);
      return;
    }
    if (parsed.pathname.startsWith('/__spoke/')) {
      traffic.spoke.push(`WS ${parsed.pathname}`);
      if (!allowedWs.includes(parsed.pathname)) {
        traffic.unexpected.push(`WS ${parsed.pathname}`);
      }
    }
  });
  return traffic;
}

function expectNoLeaks(traffic: Traffic): void {
  expect(traffic.external).toEqual([]);
  expect(traffic.unexpected).toEqual([]);
}

type ProviderFlags = {
  engines?: { nexus?: boolean; gemini?: boolean };
  local?: { moonshine?: boolean; whisper?: boolean; parakeet?: boolean };
  providers?: { fireworks?: boolean; deepgram?: boolean };
};

async function installProviderRoutes(
  page: Page,
  flags: ProviderFlags = {},
): Promise<{ calls: string[] }> {
  const calls: string[] = [];
  const engines = { nexus: flags.engines?.nexus ?? true, gemini: flags.engines?.gemini === true };
  const local = {
    moonshine: flags.local?.moonshine === true,
    whisper: flags.local?.whisper === true,
    parakeet: flags.local?.parakeet === true,
  };
  const providers = {
    fireworks: flags.providers?.fireworks !== false,
    deepgram: flags.providers?.deepgram === true,
  };
  const table: Array<[RegExp, string, Record<string, boolean>]> = [
    [/\/__spoke\/engines(?:\?|$)/, '/__spoke/engines', engines],
    [/\/__spoke\/local-voice(?:\?|$)/, '/__spoke/local-voice', local],
    [/\/__spoke\/providers(?:\?|$)/, '/__spoke/providers', providers],
  ];
  for (const [pattern, pathname, body] of table) {
    await page.route(pattern, async (route) => {
      if (route.request().method() !== 'GET') {
        await route.fulfill({
          status: 405,
          contentType: 'application/json',
          body: JSON.stringify({ ok: false }),
        });
        return;
      }
      calls.push(pathname);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    });
  }
  return { calls };
}

async function installVaultRoute(page: Page): Promise<{ posts: Array<Record<string, unknown>> }> {
  const posts: Array<Record<string, unknown>> = [];
  await page.route(/\/__spoke\/vault(?:\?|$)/, async (route) => {
    const method = route.request().method();
    if (method === 'GET') {
      await route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false, error: { code: 'not_found' } }),
      });
      return;
    }
    if (method === 'POST') {
      let parsed: Record<string, unknown> = {};
      try {
        const raw: unknown = JSON.parse(route.request().postData() ?? '{}');
        if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
          parsed = raw as Record<string, unknown>;
        }
      } catch {
        parsed = {};
      }
      posts.push(parsed);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true,
          workspaceId: parsed.workspaceId,
          revision: parsed.revision,
          savedAt: new Date().toISOString(),
        }),
      });
      return;
    }
    await route.fulfill({
      status: 405,
      contentType: 'application/json',
      body: JSON.stringify({ ok: false }),
    });
  });
  return { posts };
}

type StudioHandler = (body: StudioRequest, route: Route, index: number) => Promise<void> | void;

async function installStudioRoute(
  page: Page,
  handler: StudioHandler,
): Promise<{ requests: StudioRequest[] }> {
  const requests: StudioRequest[] = [];
  await page.route('**/__spoke/studio', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fulfill({
        status: 405,
        contentType: 'application/json',
        body: JSON.stringify({ ok: false }),
      });
      return;
    }
    let parsed: StudioRequest = {
      board: { items: [], edges: [] },
      selected: [],
      text: '',
      context: [],
      engine: '',
      preview: false,
    };
    try {
      const raw: unknown = JSON.parse(route.request().postData() ?? '{}');
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
        parsed = raw as StudioRequest;
      }
    } catch {
      parsed = { ...parsed };
    }
    const index = requests.length;
    requests.push(parsed);
    await handler(parsed, route, index);
  });
  return { requests };
}

function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

function studioResponse(board: Board, insight: Insight, model: string = AI_MODEL) {
  return { board, insight, model };
}

function previewResponse() {
  return { board: SPEC_BOARD, insight: EMPTY_INSIGHT, model: 'preview-only' };
}

type Gate = {
  arrived: Promise<void>;
  settled: Promise<void>;
  markArrived: () => void;
  markSettled: () => void;
  waitRelease: () => Promise<void>;
  release: () => void;
};

function createGate(): Gate {
  let arrive: () => void = () => undefined;
  let settle: () => void = () => undefined;
  let unlock: () => void = () => undefined;
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const released = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  return {
    arrived,
    settled,
    markArrived: () => arrive(),
    markSettled: () => settle(),
    waitRelease: () => released,
    release: () => unlock(),
  };
}

async function setPrefs(page: Page, prefs: { engine: string; voice: string }): Promise<void> {
  await page.addInitScript(
    ({ key, value }) => {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        void 0;
      }
    },
    { key: PREFS_KEY, value: JSON.stringify(prefs) },
  );
}

function undoButton(page: Page): Locator {
  return page.getByRole('group', { name: 'Undo and redo' }).getByRole('button', { name: 'Undo' });
}

function redoButton(page: Page): Locator {
  return page.getByRole('group', { name: 'Undo and redo' }).getByRole('button', { name: 'Redo' });
}

async function ensureNotebook(page: Page): Promise<Locator> {
  const panel = page.locator('#spoke-panel');
  if ((await panel.count()) === 0) {
    await page.getByRole('button', { name: 'Transcript, outline and history' }).click();
  }
  await expect(panel).toBeVisible();
  return panel;
}

async function showTab(panel: Locator, tab: string): Promise<void> {
  await panel.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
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

async function readWorkspace(page: Page): Promise<StoredWorkspace | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StoredWorkspace;
    } catch {
      return null;
    }
  }, STORAGE_KEY);
}

async function readActiveDoc(page: Page): Promise<StoredDoc | null> {
  const workspace = await readWorkspace(page);
  if (!workspace) return null;
  return workspace.boards.find((entry) => entry.id === workspace.activeId) ?? null;
}

async function readStoredRaw(page: Page): Promise<string> {
  return page.evaluate((key) => window.localStorage.getItem(key) ?? '', STORAGE_KEY);
}

async function waitForPersisted(page: Page, fragment: string): Promise<void> {
  await expect
    .poll(async () => page.evaluate((key) => window.localStorage.getItem(key) ?? '', STORAGE_KEY))
    .toContain(fragment);
  await expect(page.locator('.save-status')).toHaveText('Saved');
}

async function waitForActiveBoard(
  page: Page,
  predicate: (doc: StoredDoc) => boolean,
): Promise<void> {
  await expect
    .poll(async () => {
      const doc = await readActiveDoc(page);
      return doc ? predicate(doc) : false;
    })
    .toBe(true);
  await expect(page.locator('.save-status')).toHaveText('Saved');
}

async function openProviders(page: Page): Promise<Locator> {
  if (!await page.locator('.provider-btn').isVisible()) await page.locator('.expand-chat').click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Voice & AI' }).click();
  return dialog;
}

test('a fresh workspace opens a blank board with Nexus Auto and browser voice defaults from mocked availability', async ({
  page,
}) => {
  const traffic = trackTraffic(page, SPOKE_BASE);
  const providers = await installProviderRoutes(page);
  await installVaultRoute(page);
  const studio = await installStudioRoute(page, async (_body, route) => {
    await fulfillJson(route, 500, { ok: false, error: { code: 'unexpected', message: 'no studio call' } });
  });

  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.board-title')).toHaveText('Untitled board');
  await expect(page.locator('.mic-btn')).toBeEnabled();

  const dialog = await openProviders(page);
  const nexus = dialog.getByRole('radio', { name: 'Nexus Auto' });
  const browserVoice = dialog.getByRole('radio', { name: 'Browser voice' });
  const localRules = dialog.getByRole('radio', { name: 'Local rules' });
  await expect(nexus).toHaveAttribute('aria-checked', 'true');
  await expect(browserVoice).toHaveAttribute('aria-checked', 'true');
  await expect(localRules).toBeEnabled();

  await localRules.click();
  await expect(localRules).toHaveAttribute('aria-checked', 'true');
  await expect
    .poll(() => page.evaluate((key) => window.localStorage.getItem(key), PREFS_KEY))
    .toBe(JSON.stringify({ engine: 'local', voice: 'browser' }));

  await nexus.click();
  await expect(nexus).toHaveAttribute('aria-checked', 'true');
  await expect
    .poll(() => page.evaluate((key) => window.localStorage.getItem(key), PREFS_KEY))
    .toBe(JSON.stringify({ engine: 'nexus', voice: 'browser' }));
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);

  const panel = await ensureNotebook(page);
  await showTab(panel, 'Outline');
  await expect(panel.getByText('No thoughts yet')).toBeVisible();
  await showTab(panel, 'Insight');
  await expect(panel.getByText('Nothing to understand yet')).toBeVisible();
  await showTab(panel, 'Transcript');
  await expect(panel.getByText('Nothing said yet')).toBeVisible();

  expect(studio.requests).toEqual([]);
  expect(Array.from(new Set(providers.calls)).sort()).toEqual([
    '/__spoke/engines',
    '/__spoke/local-voice',
    '/__spoke/providers',
  ]);
  expectNoLeaks(traffic);
});

test('typed previews require opt-in, disappear on clear and never enter history or the committed board', async ({ page }) => {
  await installProviderRoutes(page);
  await installVaultRoute(page);
  const studio = await installStudioRoute(page, async (_body, route) => {
    await fulfillJson(route, 200, previewResponse());
  });
  await page.goto('/');
  await expect(page.locator('.mic-btn')).toBeEnabled();
  const dialog = await openProviders(page);
  const toggle = dialog.getByRole('checkbox', { name: /Preview as I type/ });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await dialog.getByRole('button', { name: 'Done' }).click();
  const composer = page.getByRole('textbox', { name: 'Type a thought' });
  await composer.fill(THOUGHT);
  await expect(page.locator('.ai-status')).toContainText('previews as you type');
  await expect.poll(() => studio.requests.length).toBe(1);
  expect(studio.requests[0]).toMatchObject({ preview: true, text: THOUGHT, engine: 'nexus' });
  await expect(page.getByRole('region', { name: 'Welcome to Spoke' })).toHaveCount(0);
  await composer.clear();
  await expect(page.getByRole('region', { name: 'Welcome to Spoke' })).toBeVisible();
  await expect(undoButton(page)).toBeDisabled();
  expect(await readStoredRaw(page)).not.toContain(THOUGHT);
  expect(await readStoredRaw(page)).not.toContain(SPEC_TEXT);
  expect(studio.requests.filter(entry => !entry.preview)).toEqual([]);
});

test('a saved decision shows its source and answers a paraphrased recall question after reload', async ({ page }) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  await installProviderRoutes(page);
  await installVaultRoute(page);
  const thought = 'Add offline maps because commuters lose reception in tunnels.';
  const response = studioResponse({ items: [AI_BOARD.items[0]], edges: [] }, AI_INSIGHT);
  const studio = await installStudioRoute(page, async (_, route) => fulfillJson(route, 200, response));
  await page.goto('/');
  await typeThought(page, thought);
  await expect.poll(async () => (await readActiveDoc(page))?.board.items.length).toBe(1);
  await page.reload();
  const panel = await ensureNotebook(page);
  await showTab(panel, 'Outline');
  const source = panel.locator('.thought-source summary');
  await source.focus();
  await source.press('Enter');
  await expect(panel.locator('.thought-source blockquote')).toHaveText(thought);
  await page.getByRole('button', { name: 'Transcript, outline and history' }).click();
  await typeThought(page, 'Why do we need this without internet?');
  await expect.poll(() => studio.requests.length).toBe(2);
  expect(studio.requests[1].context).toEqual([expect.stringContaining(thought)]);
});

test('capture style is fixed at submission and queued emphasis needs no model request', async ({ page }) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  await installProviderRoutes(page);
  await installVaultRoute(page);
  const gate = createGate();
  const first = node('maps', 'Offline maps', 'feature', 'accepted', '#ffedd5', 0, 0, 210, 88, { shape: 'card' });
  const second = node('search', 'Search trails', 'feature', 'accepted', '#ffedd5', 320, 0, 210, 88, { shape: 'card' });
  const studio = await installStudioRoute(page, async (body, route) => {
    if (!body.board.items.length) {
      gate.markArrived();
      await gate.waitRelease();
    }
    const items = body.board.items.length ? [first, second] : [first];
    await fulfillJson(route, 200, studioResponse({ items, edges: [] }, AI_INSIGHT));
  });
  await page.goto('/');
  await typeThought(page, 'Offline maps');
  await gate.arrived;
  await page.getByRole('button', { name: /^Board: / }).click();
  await page.getByRole('menuitemradio', { name: 'Outline' }).click();
  await typeThought(page, 'Circle offline maps');
  await typeThought(page, 'Search trails');
  gate.release();
  await waitForActiveBoard(page, doc => doc.transcript.length === 3 && doc.transcript.every(entry => !entry.pending));
  expect(studio.requests.map(request => request.text)).toEqual(['Offline maps', 'Search trails']);
  expect((await readActiveDoc(page))?.board.items).toMatchObject([
    { id: 'maps', presentation: 'loose', emphasis: 'circle' },
    { id: 'search', presentation: 'outline' },
  ]);
});

test('Nexus keeps past ideas in memory while canvas selection, recompose and undo operate on current work', async ({ page }) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  await installProviderRoutes(page);
  await installVaultRoute(page);
  const old = node('old', 'Paper tickets', 'feature', 'rejected', '#e5e7eb', 0, 0, 220, 96, { shape: 'note' });
  const live = node('now', 'Mobile tickets', 'feature', 'accepted', '#ffedd5', 300, 0, 220, 96,
    { shape: 'card', lines: ['Mobile tickets', 'Works offline'] });
  const studio = await installStudioRoute(page, async (_, route) => {
    await fulfillJson(route, 200, studioResponse({ items: [old, live], edges: [] }, AI_INSIGHT));
  });
  await page.goto('/');
  await typeThought(page, 'Use mobile tickets instead of paper tickets');
  await waitForActiveBoard(page, doc => doc.board.items.length === 2);
  const original = (await readActiveDoc(page))!.board;
  await typeThought(page, 'Yeah, actually.');
  await typeThought(page, 'Select all');
  await expect(page.locator('.ctx-count')).toHaveText('1 selected');
  await typeThought(page, 'What did we decide?');
  await waitForActiveBoard(page, doc => doc.transcript.length === 4 && doc.transcript.every(t => !t.pending));
  expect(studio.requests.map(r => r.engine)).toEqual(['nexus', 'nexus']);
  expect(studio.requests[1].selected).toEqual(['now']);
  expect(studio.requests[1].board.items.map(i => i.id)).toEqual(['old', 'now']);
  const menu = page.getByRole('button', { name: /^Board: / });
  await menu.click();
  await page.getByRole('menuitemradio', { name: 'Outline' }).click();
  await menu.click();
  await page.getByRole('menuitem', { name: 'Recompose notes in this style' }).click();
  await waitForActiveBoard(page, doc => doc.board.items.some(item => 'presentation' in item && item.presentation === 'outline'));
  await undoButton(page).click();
  await waitForActiveBoard(page, doc => doc.future.length > 0);
  expect((await readActiveDoc(page))?.board).toEqual(original);
  await menu.click();
  await page.getByRole('menuitemcheckbox', { name: 'Show past ideas (1)' }).click();
  await typeThought(page, 'Select all');
  await expect(page.locator('.ctx-count')).toHaveText('2 selected');
  await menu.click();
  await page.getByRole('menuitemcheckbox', { name: 'Show past ideas (1)' }).click();
  await expect(page.locator('.ctx-count')).toHaveText('1 selected');
  expect(studio.requests).toHaveLength(2);
});

test('Nexus paints a local draft then a streamed draft without saving either', async ({ page }) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  await installProviderRoutes(page);
  await installVaultRoute(page);
  await page.addInitScript(() => {
    const send = window.fetch.bind(window);
    const events = window as Window & { pushFrame?: (event: unknown) => void };
    window.fetch = async (input, init) => {
      if (input !== '/__spoke/studio') return send(input, init);
      const body = new ReadableStream({
        start(controller) {
          events.pushFrame = event => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'));
            if ((event as {type: string}).type === 'result') controller.close();
          };
        },
      });
      return new Response(body, { headers: { 'content-type': 'application/x-ndjson' } });
    };
  });
  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke');
  const canvas = page.locator('canvas').first();
  const pixels = () => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL());
  const empty = await pixels();
  await typeThought(page, THOUGHT);
  await expect.poll(pixels).not.toBe(empty);
  const local = await pixels();
  const push = (event: unknown) => page.evaluate(value => {
    (window as Window & { pushFrame: (e: unknown) => void }).pushFrame(value);
  }, event);
  await push({ type: 'preview', board: SPEC_BOARD });
  await expect(page.locator('.ai-status')).toContainText('Sketching with Nexus Auto');
  await expect.poll(pixels).not.toBe(local);
  await waitForPersisted(page, THOUGHT);
  expect((await readActiveDoc(page))?.board.items).toEqual([]);
  await expect(undoButton(page)).toBeDisabled();
  await push({ type: 'result', ...studioResponse(AI_BOARD, AI_INSIGHT) });
  await expect(page.locator('.ai-status')).toHaveCount(0);
  await expect.poll(async () => (await readActiveDoc(page))?.board.items.length).toBe(AI_BOARD.items.length);
  expect(await readStoredRaw(page)).not.toContain(SPEC_TEXT);
  await undoButton(page).click();
  await expect.poll(async () => (await readActiveDoc(page))?.board.items.length).toBe(0);
});

test('a typed thought stays pending with no premature board change, then commits the mocked multi-node visual board and insight atomically', async ({
  page,
}) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  const traffic = trackTraffic(page, SPOKE_BASE);
  await installProviderRoutes(page);
  const vault = await installVaultRoute(page);
  const gate = createGate();
  const studio = await installStudioRoute(page, async (body, route) => {
    if (body.preview) {
      await fulfillJson(route, 200, previewResponse());
      return;
    }
    gate.markArrived();
    await gate.waitRelease();
    try {
      await fulfillJson(route, 200, studioResponse(AI_BOARD, AI_INSIGHT));
    } catch {
      void 0;
    }
    gate.markSettled();
  });

  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await typeThought(page, THOUGHT);
  await gate.arrived;
  await expect(page.locator('.ai-status')).toContainText('Thinking with Nexus Auto…');
  await waitForPersisted(page, THOUGHT);

  const inflight = await readActiveDoc(page);
  expect(inflight).not.toBeNull();
  expect(inflight?.board.items).toEqual([]);
  expect(inflight?.board.edges).toEqual([]);
  expect(inflight?.board.insight).toBeUndefined();
  expect(inflight?.transcript).toHaveLength(1);
  expect(inflight?.transcript[0]).toMatchObject({
    text: THOUGHT,
    source: 'typed',
    pending: true,
    changed: false,
  });
  const rawInflight = await readStoredRaw(page);
  expect(rawInflight).not.toContain('ai-maps');
  expect(inflight?.board.items.some(item => item.visual)).toBe(false);
  expect(rawInflight).not.toContain(AI_INSIGHT.summary);
  await expect(undoButton(page)).toBeDisabled();
  await expect(redoButton(page)).toBeDisabled();

  const panel = await ensureNotebook(page);
  await showTab(panel, 'Outline');
  await expect(panel.getByText('No thoughts yet')).toBeVisible();
  await showTab(panel, 'Insight');
  await expect(panel.getByText('Reading your board…')).toBeVisible();
  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(1);
  await expect(panel.locator('.transcript-text')).toHaveText(THOUGHT);
  await expect(panel.locator('.transcript-flag')).toHaveText('Thinking with Nexus Auto…');
  await expect(panel.locator('.source-chip')).toHaveText('Typed');
  await showTab(panel, 'Outline');
  await expect(panel.getByText('No thoughts yet')).toBeVisible();

  gate.release();
  await gate.settled;
  await waitForActiveBoard(page, (doc) => doc.board.items.length === 3);
  await expect(page.locator('.ai-status')).toHaveCount(0);

  expect(studio.requests).toHaveLength(1);
  expect(studio.requests[0]).toMatchObject({
    text: THOUGHT,
    engine: 'nexus',
    preview: false,
    selected: [],
    context: [],
  });
  expect(studio.requests[0].board).toEqual({ items: [], edges: [] });

  await expect(panel.locator('[data-tab="outline"]')).toHaveAttribute('aria-selected', 'true');
  await showTab(panel, 'Insight');
  await expect(panel.locator('.iv-summary-text')).toHaveText(AI_INSIGHT.summary);
  await expect(panel.locator('.iv-decisions .iv-item-text')).toHaveText(AI_INSIGHT.decisions);
  await expect(panel.locator('.iv-questions .iv-item-text')).toHaveText(AI_INSIGHT.questions);
  await expect(panel.locator('.iv-considerations .iv-item-text')).toHaveText(AI_INSIGHT.considerations);

  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-text')).toHaveText([
    'Offline maps',
    'Commuters',
    'Cached city tiles',
  ]);
  await expect(panel.locator('.outline-meta').first()).toContainText('Accepted');
  await expect(panel.locator('.outline-meta').first()).toContainText('Feature');

  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(1);
  await expect(panel.locator('.transcript-text')).toHaveText(THOUGHT);
  await expect(panel.locator('.transcript-flag')).toHaveText(`With ${AI_MODEL}`);
  await expect(panel.locator('.source-chip')).toHaveText('Typed');

  await showTab(panel, 'History');
  await expect(panel.locator('.history-item')).toHaveCount(2);
  await expect(panel.locator('.history-restore')).toHaveCount(1);
  await expect(panel.locator('.history-label').filter({ hasText: `Typed “${THOUGHT}”` })).toHaveCount(1);

  const stored = await readActiveDoc(page);
  expect(stored?.board.items.map((item) => item.id)).toEqual([
    'ai-maps',
    'ai-commuters',
    'ai-cached-tiles',
  ]);
  expect(stored?.board.edges).toEqual(AI_BOARD.edges);
  expect(stored?.board.items.map((item) => item.visual)).toEqual(AI_BOARD.items.map((item) => item.visual));
  expect(stored?.board.insight).toEqual(AI_INSIGHT);
  expect(stored?.transcript).toEqual([
    expect.objectContaining({
      text: THOUGHT,
      pending: false,
      changed: true,
      detail: `With ${AI_MODEL}`,
    }),
  ]);
  expect(vault.posts.length).toBeGreaterThan(0);
  expectNoLeaks(traffic);
});

test('undo and redo restore the AI board with its visuals and insight and both survive reloads', async ({
  page,
}) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  const traffic = trackTraffic(page, SPOKE_BASE);
  await installProviderRoutes(page);
  await installVaultRoute(page);
  const studio = await installStudioRoute(page, async (body, route) => {
    if (body.preview) {
      await fulfillJson(route, 200, previewResponse());
      return;
    }
    await fulfillJson(route, 200, studioResponse(AI_BOARD, AI_INSIGHT));
  });

  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await typeThought(page, THOUGHT);
  await waitForActiveBoard(page, (doc) => doc.board.items.length === 3);
  const panel = await ensureNotebook(page);
  await showTab(panel, 'Insight');
  await expect(panel.locator('.iv-summary-text')).toHaveText(AI_INSIGHT.summary);

  await undoButton(page).click();
  await expect(page.locator('.toast-msg')).toHaveText(`Undid: Typed “${THOUGHT}”`);
  await expect(undoButton(page)).toBeDisabled();
  await expect(redoButton(page)).toBeEnabled();
  await waitForActiveBoard(page, (doc) => doc.board.items.length === 0 && !doc.board.insight);
  await expect(panel.locator('.iv-summary-text')).toHaveCount(0);
  await expect(panel.getByText('Nothing to understand yet')).toBeVisible();
  await showTab(panel, 'Outline');
  await expect(panel.getByText('No thoughts yet')).toBeVisible();
  const rawUndone = JSON.stringify((await readActiveDoc(page))?.board);
  expect(rawUndone).not.toContain('ai-maps');
  expect(rawUndone).not.toContain(AI_INSIGHT.summary);

  await page.reload();
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.board-title')).toHaveText('Untitled board');
  await expect(undoButton(page)).toBeDisabled();
  await expect(redoButton(page)).toBeEnabled();
  const reloaded = await ensureNotebook(page);
  await showTab(reloaded, 'Outline');
  await expect(reloaded.getByText('No thoughts yet')).toBeVisible();

  await redoButton(page).click();
  await expect(page.locator('.toast-msg')).toHaveText(`Redid: Typed “${THOUGHT}”`);
  await waitForActiveBoard(
    page,
    (doc) => doc.board.items.length === 3 && Boolean(doc.board.insight?.summary),
  );
  await expect(redoButton(page)).toBeDisabled();
  await expect(undoButton(page)).toBeEnabled();
  await showTab(reloaded, 'Insight');
  await expect(reloaded.locator('.iv-summary-text')).toHaveText(AI_INSIGHT.summary);
  await expect(reloaded.locator('.iv-decisions .iv-item-text')).toHaveText(AI_INSIGHT.decisions);
  await expect(reloaded.locator('.iv-questions .iv-item-text')).toHaveText(AI_INSIGHT.questions);
  await expect(reloaded.locator('.iv-considerations .iv-item-text')).toHaveText(AI_INSIGHT.considerations);
  await showTab(reloaded, 'Outline');
  await expect(reloaded.locator('.outline-text')).toHaveText([
    'Offline maps',
    'Commuters',
    'Cached city tiles',
  ]);
  const redone = await readActiveDoc(page);
  expect(redone?.board.edges).toEqual(AI_BOARD.edges);
  expect(redone?.board.items.map((item) => item.visual)).toEqual(AI_BOARD.items.map((item) => item.visual));
  expect(redone?.board.insight).toEqual(AI_INSIGHT);

  await page.reload();
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  const persisted = await ensureNotebook(page);
  await showTab(persisted, 'Outline');
  await expect(persisted.locator('.outline-text')).toHaveText([
    'Offline maps',
    'Commuters',
    'Cached city tiles',
  ]);
  await showTab(persisted, 'Insight');
  await expect(persisted.locator('.iv-summary-text')).toHaveText(AI_INSIGHT.summary);
  expect(studio.requests).toHaveLength(1);
  expectNoLeaks(traffic);
});

test('a failed Nexus Auto request keeps the original transcript and board intact, and retry applies the mocked result', async ({
  page,
}) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  const traffic = trackTraffic(page, SPOKE_BASE);
  await installProviderRoutes(page);
  await installVaultRoute(page);
  const studio = await installStudioRoute(page, async (body, route) => {
    if (body.preview) {
      await fulfillJson(route, 200, previewResponse());
      return;
    }
    if (studio.requests.filter((entry) => !entry.preview).length === 1) {
      await fulfillJson(route, 503, {
        ok: false,
        error: { code: 'provider_unavailable', message: 'Nexus Auto is not configured on this machine.' },
      });
      return;
    }
    await fulfillJson(route, 200, studioResponse(AI_BOARD, AI_INSIGHT));
  });

  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await typeThought(page, THOUGHT);

  const toast = page.locator('.toast');
  await expect(toast).toBeVisible();
  await expect(toast).toHaveClass(/is-error/);
  await expect(toast.locator('.toast-msg')).toHaveText(
    'Nexus Auto couldn’t finish that thought. Your words were kept in the transcript.',
  );
  const retry = toast.locator('.toast-action');
  await expect(retry).toHaveText('Retry');
  await waitForActiveBoard(
    page,
    (doc) => doc.transcript.length === 1 && doc.transcript[0]?.pending === false,
  );
  await expect(page.locator('.ai-status')).toHaveCount(0);
  await expect(undoButton(page)).toBeDisabled();

  const failed = await readActiveDoc(page);
  expect(failed?.board.items).toEqual([]);
  expect(failed?.board.edges).toEqual([]);
  expect(failed?.board.insight).toBeUndefined();
  expect(failed?.past).toEqual([]);
  expect(failed?.transcript).toHaveLength(1);
  expect(failed?.transcript[0]).toMatchObject({
    text: THOUGHT,
    source: 'typed',
    pending: false,
    changed: false,
    detail: FAILED_FLAG,
  });

  const panel = await ensureNotebook(page);
  await showTab(panel, 'Outline');
  await expect(panel.getByText('No thoughts yet')).toBeVisible();
  await showTab(panel, 'Insight');
  await expect(panel.getByText('Nothing to understand yet')).toBeVisible();
  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(1);
  await expect(panel.locator('.transcript-text')).toHaveText(THOUGHT);
  await expect(panel.locator('.source-chip')).toHaveText('Typed');
  await expect(panel.locator('.transcript-flag')).toHaveText(FAILED_FLAG);

  await retry.click();
  await expect(toast).toHaveCount(0);
  await waitForActiveBoard(page, (doc) => doc.board.items.length === 3);
  await expect(page.locator('.ai-status')).toHaveCount(0);
  expect(studio.requests).toHaveLength(2);
  expect(studio.requests[0]).toMatchObject({ text: THOUGHT, engine: 'nexus', preview: false });
  expect(studio.requests[1]).toMatchObject({
    text: THOUGHT,
    engine: 'nexus',
    preview: false,
    selected: [],
    context: [],
  });
  expect(studio.requests[1].board).toEqual({ items: [], edges: [] });

  await expect(panel.locator('[data-tab="transcript"]')).toHaveAttribute('aria-selected', 'true');
  await showTab(panel, 'Insight');
  await expect(panel.locator('.iv-summary-text')).toHaveText(AI_INSIGHT.summary);
  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-text')).toHaveText([
    'Offline maps',
    'Commuters',
    'Cached city tiles',
  ]);
  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(2);
  await expect(panel.locator('.transcript-text')).toHaveText([THOUGHT, THOUGHT]);
  await expect(panel.locator('.transcript-flag')).toHaveText([FAILED_FLAG, `With ${AI_MODEL}`]);
  await showTab(panel, 'History');
  await expect(panel.locator('.history-item')).toHaveCount(2);
  await expect(panel.locator('.history-restore')).toHaveCount(1);

  const recovered = await readActiveDoc(page);
  expect(recovered?.board.items.map((item) => item.id)).toEqual([
    'ai-maps',
    'ai-commuters',
    'ai-cached-tiles',
  ]);
  expect(recovered?.board.insight).toEqual(AI_INSIGHT);
  expect(recovered?.transcript).toHaveLength(2);
  expect(recovered?.transcript[0]).toMatchObject({
    text: THOUGHT,
    pending: false,
    changed: false,
    detail: FAILED_FLAG,
  });
  expect(recovered?.transcript[1]).toMatchObject({
    text: THOUGHT,
    pending: false,
    changed: true,
    detail: `With ${AI_MODEL}`,
  });
  expectNoLeaks(traffic);
});

test('a stale Nexus Auto reply that resolves after switching boards is never applied to either board', async ({
  page,
}) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  const traffic = trackTraffic(page, SPOKE_BASE);
  await installProviderRoutes(page);
  await installVaultRoute(page);
  const gate = createGate();
  const studio = await installStudioRoute(page, async (body, route) => {
    if (body.preview) {
      await fulfillJson(route, 200, previewResponse());
      return;
    }
    gate.markArrived();
    await gate.waitRelease();
    try {
      await fulfillJson(route, 200, studioResponse(AI_BOARD, AI_INSIGHT));
    } catch {
      void 0;
    }
    gate.markSettled();
  });

  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await typeThought(page, THOUGHT);
  await gate.arrived;
  await waitForPersisted(page, THOUGHT);

  const before = await readWorkspace(page);
  expect(before).not.toBeNull();
  const sourceId = before?.activeId ?? '';
  const kyotoBefore = before?.boards.find((entry) => entry.title === 'Pocket Kyoto');
  expect(kyotoBefore).toBeDefined();
  expect(kyotoBefore?.board.items.length ?? 0).toBeGreaterThan(0);

  await page.getByRole('button', { name: /^Board: / }).click();
  const menu = page.getByRole('menu', { name: 'Boards and board actions' });
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitemradio', { name: /Pocket Kyoto/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.board-title')).toHaveText('Pocket Kyoto');
  await expect(page).toHaveTitle('Pocket Kyoto · Spoke');

  gate.release();
  await gate.settled;
  await expect
    .poll(async () => {
      const workspace = await readWorkspace(page);
      const source = workspace?.boards.find((entry) => entry.id === sourceId);
      return source?.transcript[0]?.detail ?? '';
    })
    .toBe('Stopped');
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await page.waitForTimeout(250);

  await expect(page.locator('.board-title')).toHaveText('Pocket Kyoto');
  await expect(page.locator('.ai-status')).toHaveCount(0);
  await expect(undoButton(page)).toBeDisabled();

  const after = await readWorkspace(page);
  const kyotoAfter = after?.boards.find((entry) => entry.title === 'Pocket Kyoto');
  expect(kyotoAfter?.board).toEqual(kyotoBefore?.board);
  expect(kyotoAfter?.past).toEqual([]);
  expect(kyotoAfter?.transcript).toEqual([]);
  const sourceAfter = after?.boards.find((entry) => entry.id === sourceId);
  expect(sourceAfter?.board.items).toEqual([]);
  expect(sourceAfter?.board.edges).toEqual([]);
  expect(sourceAfter?.board.insight).toBeUndefined();
  expect(sourceAfter?.past).toEqual([]);
  expect(sourceAfter?.transcript).toHaveLength(1);
  expect(sourceAfter?.transcript[0]).toMatchObject({
    text: THOUGHT,
    source: 'typed',
    pending: false,
    changed: false,
    detail: 'Stopped',
  });
  const rawAfter = await readStoredRaw(page);
  expect(rawAfter).not.toContain('ai-maps');
  expect(sourceAfter?.board.items).toEqual([]);
  expect(rawAfter).not.toContain(AI_INSIGHT.summary);

  await page.getByRole('button', { name: /^Board: / }).click();
  await page
    .getByRole('menu', { name: 'Boards and board actions' })
    .getByRole('menuitemradio', { name: /Untitled board/ })
    .click();
  await expect(page.locator('.board-title')).toHaveText('Untitled board');
  await expect(page).toHaveTitle('Untitled board · Spoke');

  const panel = await ensureNotebook(page);
  await showTab(panel, 'Outline');
  await expect(panel.getByText('No thoughts yet')).toBeVisible();
  await showTab(panel, 'Insight');
  await expect(panel.getByText('Nothing to understand yet')).toBeVisible();
  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(1);
  await expect(panel.locator('.transcript-text')).toHaveText(THOUGHT);
  await expect(panel.locator('.source-chip')).toHaveText('Typed');
  await expect(panel.locator('.transcript-flag')).toHaveText('Stopped');
  expect(studio.requests).toHaveLength(1);
  expectNoLeaks(traffic);
});

test('Moonshine uses the tested microphone after reload, stops tracks, and never substitutes a missing device', async ({ page }) => {
  await page.context().grantPermissions(['microphone'], { origin: BASE_URL });
  await installProviderRoutes(page, { local: { moonshine: true, parakeet: true } });
  await page.addInitScript(() => {
    if (!localStorage.getItem('spoke.providers.v2')) localStorage.setItem('spoke.providers.v2', JSON.stringify({ engine: 'local', voice: 'moonshine' }));
  });
  await installVaultRoute(page);
  const connections: string[] = [];
  const closed: string[] = [];
  await page.routeWebSocket(/\/__spoke\/speech/, ws => {
    connections.push(ws.url());
    ws.onMessage(data => {
      if (typeof data !== 'string' || JSON.parse(data).type !== 'CloseStream') return;
      closed.push(ws.url());
      ws.send(JSON.stringify({ type: 'TurnInfo', event: 'EndOfTurn', turn_index: 0, transcript: 'Add a booking reminder' }));
      ws.close({ code: 1000 });
    });
  });
  await page.addInitScript(() => {
    const devices = navigator.mediaDevices;
    const open = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async constraints => {
      const stream = await open(constraints);
      const track = stream.getAudioTracks()[0];
      Object.assign(window, { captureTrack: track });
      return stream;
    };
  });
  const capture = () => page.evaluate(() => {
    const track = (window as Window & { captureTrack?: MediaStreamTrack }).captureTrack;
    return track && [track.getSettings().deviceId, track.readyState];
  });
  await page.goto('/');
  await page.locator('.expand-chat').click();
  await page.getByRole('button', { name: 'Choose microphone' }).click();
  const picker = page.getByRole('combobox', { name: 'Microphone' });
  await page.getByText('Refine Moonshine captions', { exact: true }).click();
  await picker.selectOption({ label: 'Fake Audio Input 2' });
  const selected = await picker.inputValue();
  expect(selected).toBeTruthy();
  await page.getByRole('button', { name: 'Test mic' }).click();
  await expect.poll(capture).toEqual([selected, 'live']);
  await expect(page.getByRole('meter')).toBeVisible();
  expect(connections).toEqual([]);
  await page.getByRole('button', { name: 'Done' }).click();
  await expect.poll(capture).toEqual([selected, 'ended']);
  await page.reload();
  await expect(page.locator('.mic-btn')).toBeEnabled();
  await page.locator('.mic-btn').hover();
  await expect.poll(() => connections.length).toBe(1);
  expect(await capture()).toBeUndefined();
  await page.locator('.mic-btn').click();
  await page.getByRole('button', { name: 'Turn on microphone' }).click();
  await expect(page.locator('.mic-btn')).toHaveAttribute('aria-pressed', 'true');
  expect(await capture()).toEqual([selected, 'live']);
  expect(connections).toHaveLength(1);
  expect(connections[0]).toContain('model=moonshine');
  expect(connections[0]).toContain('refine=1');
  expect(connections[0]).not.toContain(selected);
  await page.locator('.mic-btn').click();
  await expect.poll(capture).toEqual([selected, 'ended']);
  await expect.poll(() => closed.length).toBe(1);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('spoke.workspace.v1'))).toContain('Add a booking reminder');
  await page.evaluate(() => {
    const key = 'spoke.editor.v1';
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)!), microphone: 'unplugged' }));
  });
  await page.reload();
  await page.locator('.mic-btn').click();
  await expect(page.locator('.toast-msg')).toContainText('Selected microphone unavailable');
  expect(await capture()).toBeUndefined();
});

test('synthetic Flux capture keeps interim previews speculative and commits each final turn through mocked Studio', async ({
  page,
}) => {
  const traffic = trackTraffic(page, [...SPOKE_BASE, '/__spoke/speech'], ['/__spoke/speech']);
  await installProviderRoutes(page, { providers: { fireworks: true, deepgram: true } });
  await installVaultRoute(page);
  const studio = await installStudioRoute(page, async (body, route) => {
    expect(body.preview).toBe(false);
    if (body.text === FIRST_VOICE) {
      await fulfillJson(route, 200, studioResponse(BOOKING_BOARD, BOOKING_INSIGHT));
      return;
    }
    if (body.text === SECOND_VOICE) {
      await fulfillJson(route, 200, studioResponse(CALENDAR_BOARD, CALENDAR_INSIGHT));
      return;
    }
    await fulfillJson(route, 500, {
      ok: false,
      error: { code: 'unexpected', message: 'unexpected final thought' },
    });
  });

  const socketState: { route: WebSocketRoute | null; frames: number } = { route: null, frames: 0 };
  await page.routeWebSocket(/\/__spoke\/speech/, (ws) => {
    socketState.route = ws;
    ws.onMessage((message) => {
      if (typeof message !== 'string') socketState.frames += 1;
    });
  });

  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.mic-btn')).toBeEnabled();

  const dialog = await openProviders(page);
  const flux = dialog.getByRole('radio', { name: /^Deepgram Flux/ });
  await expect(flux).toBeEnabled();
  await flux.click();
  await expect(flux).toHaveAttribute('aria-checked', 'true');
  await expect
    .poll(() => page.evaluate((key) => window.localStorage.getItem(key), PREFS_KEY))
    .toBe(JSON.stringify({ engine: 'nexus', voice: 'flux' }));
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);

  const mic = page.locator('.mic-btn');
  await mic.click();
  const permission = page.getByRole('dialog', { name: 'Use Deepgram Flux for voice?' });
  await expect(permission).toBeVisible();
  await permission.getByRole('button', { name: 'Turn on microphone' }).click();
  await expect(permission).toHaveCount(0);
  await expect(mic).toHaveAttribute('aria-pressed', 'true', { timeout: 15000 });

  const bubble = page.locator('.listen-bubble');
  await expect(bubble).toContainText('Listening · Deepgram Flux');
  await expect.poll(() => socketState.route !== null).toBe(true);
  await expect.poll(() => socketState.frames, { timeout: 15000 }).toBeGreaterThan(0);
  const socket = socketState.route as WebSocketRoute;

  const canvas = page.locator('canvas').first();
  const pixels = () => canvas.evaluate((el: HTMLCanvasElement) => el.toDataURL());
  const idlePixels = await pixels();
  socket.send(
    JSON.stringify({
      type: 'TurnInfo',
      event: 'StartOfTurn',
      turn_index: 0,
      transcript: 'Add a booking reminder',
    }),
  );
  await expect(bubble.locator('.heard')).toContainText('Add a booking reminder');
  await expect.poll(pixels).not.toBe(idlePixels);
  expect(studio.requests).toEqual([]);
  await expect(bubble.locator('.heard')).toContainText('Add a booking reminder');
  expect((await readActiveDoc(page))?.board.items ?? []).toEqual([]);
  expect((await readActiveDoc(page))?.transcript ?? []).toEqual([]);
  await expect(undoButton(page)).toBeDisabled();
  const rawSpeculative = await readStoredRaw(page);
  expect(rawSpeculative).not.toContain('spec-draft');
  expect(rawSpeculative).not.toContain(SPEC_TEXT);

  const panel = await ensureNotebook(page);
  await showTab(panel, 'Outline');
  await expect(panel.getByText('No thoughts yet')).toBeVisible();
  await showTab(panel, 'Transcript');
  await expect(panel.locator('.live-transcript')).toHaveText('Add a booking reminder');
  await panel.getByRole('button', { name: 'Pace & voice input' }).click();
  await expect(panel.locator('.voice-stats')).toContainText('Deepgram Flux');

  socket.send(
    JSON.stringify({
      type: 'TurnInfo',
      event: 'Update',
      turn_index: 0,
      transcript: 'Add a booking reminder for students',
    }),
  );
  await expect(bubble.locator('.heard')).toContainText('Add a booking reminder for students');
  await expect(panel.locator('.live-transcript')).toHaveText('Add a booking reminder for students');
  expect(studio.requests).toEqual([]);
  await expect(bubble.locator('.heard')).toContainText('Add a booking reminder for students');
  expect((await readActiveDoc(page))?.board.items ?? []).toEqual([]);
  expect((await readActiveDoc(page))?.transcript ?? []).toEqual([]);
  await showTab(panel, 'Outline');
  await expect(panel.getByText('No thoughts yet')).toBeVisible();

  socket.send(
    JSON.stringify({
      type: 'TurnInfo',
      event: 'EndOfTurn',
      turn_index: 0,
      transcript: FIRST_VOICE,
    }),
  );
  await expect(bubble.locator('.heard')).toHaveClass(/is-empty/);
  await waitForActiveBoard(page, (doc) => doc.board.items.length === 2);
  await showTab(panel, 'Insight');
  await expect(panel.locator('.iv-summary-text')).toHaveText(BOOKING_INSIGHT.summary);
  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-text')).toHaveText(['Booking reminder', 'Students']);
  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(1);
  await expect(panel.locator('.transcript-text')).toHaveText(FIRST_VOICE);
  await expect(panel.locator('.source-chip')).toHaveText('Voice');
  await expect(panel.locator('.transcript-flag')).toHaveText(`With ${AI_MODEL}`);

  const finalsAfterFirst = studio.requests.filter((entry) => !entry.preview);
  expect(finalsAfterFirst).toHaveLength(1);
  expect(finalsAfterFirst[0]).toMatchObject({
    text: FIRST_VOICE,
    engine: 'nexus',
    preview: false,
    selected: [],
    context: [],
  });
  expect(finalsAfterFirst[0].board).toEqual({ items: [], edges: [] });
  const rawFirst = await readStoredRaw(page);
  expect(rawFirst).not.toContain('spec-draft');
  expect(rawFirst).not.toContain(SPEC_TEXT);

  socket.send(
    JSON.stringify({
      type: 'TurnInfo',
      event: 'StartOfTurn',
      turn_index: 1,
      transcript: 'Add a calendar sync',
    }),
  );
  await expect(bubble.locator('.heard')).toContainText('Add a calendar sync');
  await expect(panel.locator('.live-transcript')).toHaveText('Add a calendar sync');
  expect(studio.requests).toHaveLength(1);
  await expect(bubble.locator('.heard')).toContainText('Add a calendar sync');
  const midDoc = await readActiveDoc(page);
  expect(midDoc?.board.items.map((item) => item.id)).toEqual(['ai-booking', 'ai-students']);
  expect(midDoc?.transcript).toHaveLength(1);
  expect(midDoc?.board.insight).toEqual(BOOKING_INSIGHT);

  socket.send(
    JSON.stringify({
      type: 'TurnInfo',
      event: 'EndOfTurn',
      turn_index: 1,
      transcript: SECOND_VOICE,
    }),
  );
  await expect(bubble.locator('.heard')).toHaveClass(/is-empty/);
  await waitForActiveBoard(page, (doc) => doc.board.items.length === 3);
  await showTab(panel, 'Insight');
  await expect(panel.locator('.iv-summary-text')).toHaveText(CALENDAR_INSIGHT.summary);
  await expect(panel.locator('.iv-decisions .iv-item-text')).toHaveText(CALENDAR_INSIGHT.decisions);
  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-text')).toHaveText([
    'Booking reminder',
    'Students',
    'Calendar sync',
  ]);
  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(2);
  await expect(panel.locator('.transcript-text')).toHaveText([FIRST_VOICE, SECOND_VOICE]);
  await expect(panel.locator('.source-chip')).toHaveText(['Voice', 'Voice']);
  await expect(panel.locator('.transcript-flag')).toHaveText([
    `With ${AI_MODEL}`,
    `With ${AI_MODEL}`,
  ]);

  const finals = studio.requests.filter((entry) => !entry.preview);
  expect(studio.requests).toHaveLength(2);
  expect(finals).toHaveLength(2);
  expect(finals[1]).toMatchObject({
    text: SECOND_VOICE,
    engine: 'nexus',
    preview: false,
  });
  expect(finals[1].context).toEqual(
    expect.arrayContaining([`User: ${FIRST_VOICE}`, `Spoke: ${BOOKING_INSIGHT.summary}`]),
  );
  expect(finals[1].board.items.map((item) => item.id)).toEqual(['ai-booking', 'ai-students']);

  const done = await readActiveDoc(page);
  expect(done?.board.items.map((item) => item.id)).toEqual([
    'ai-booking',
    'ai-students',
    'ai-calendar',
  ]);
  expect(done?.board.items.map((item) => item.visual.shape)).toEqual(['screen', 'person', 'terminal']);
  expect(done?.board.edges).toEqual(CALENDAR_BOARD.edges);
  expect(done?.board.insight).toEqual(CALENDAR_INSIGHT);
  expect(done?.transcript).toHaveLength(2);
  expect(done?.transcript.map((entry) => entry.source)).toEqual(['voice', 'voice']);
  expect(done?.transcript.map((entry) => entry.detail)).toEqual([
    `With ${AI_MODEL}`,
    `With ${AI_MODEL}`,
  ]);
  const rawDone = await readStoredRaw(page);
  expect(rawDone).not.toContain('spec-draft');
  expect(rawDone).not.toContain(SPEC_TEXT);

  await mic.click();
  await expect(mic).toHaveAttribute('aria-pressed', 'false');
  expectNoLeaks(traffic);
});
