import { expect, test, type Page, type Route } from '@playwright/test';

const BASE_URL = 'http://localhost:5184';
const STORAGE_KEY = 'spoke.workspace.v1';
const PREFS_KEY = 'spoke.providers.v2';
const AI_MODEL = 'nexus-auto-queue-test';
const FIRST_TEXT = 'Add offline maps for commuters';
const SECOND_TEXT = 'Add a calendar sync for students';

type Visual = { shape: string; icon?: string; lines?: string[] };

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
  board: Board & { insight?: Insight };
  selected: string[];
  text: string;
  context: string[];
  engine: string;
  preview: boolean;
};

type StoredDoc = {
  id: string;
  board: Board & { insight?: Insight };
  transcript: Array<{
    id: string;
    source: string;
    text: string;
    changed: boolean;
    detail?: string;
    pending?: boolean;
  }>;
};

type StoredWorkspace = { version: number; activeId: string; boards: StoredDoc[] };

const EMPTY_INSIGHT: Insight = { summary: '', decisions: [], questions: [], considerations: [] };

const MAPS_NODE: Node = {
  id: 'queue-maps',
  text: 'Offline maps',
  kind: 'feature',
  status: 'accepted',
  color: '#ffedd5',
  x: -240,
  y: 0,
  w: 220,
  h: 96,
  visual: { shape: 'screen', icon: 'map', lines: ['Offline maps', 'Works without signal'] },
};

const SYNC_NODE: Node = {
  id: 'queue-sync',
  text: 'Calendar sync',
  kind: 'feature',
  status: 'accepted',
  color: '#dbeafe',
  x: 180,
  y: 0,
  w: 220,
  h: 96,
  visual: { shape: 'terminal', icon: 'calendar', lines: ['Calendar sync', 'Two-way updates'] },
};

const MAPS_INSIGHT: Insight = {
  summary: 'Commuters keep their maps available without a connection.',
  decisions: ['Offline maps ship first'],
  questions: ['Which cities launch first?'],
  considerations: ['Tile storage size on phones'],
};

const SYNC_INSIGHT: Insight = {
  summary: 'Commuters keep offline maps and their plans stay in sync.',
  decisions: ['Offline maps ship first', 'Calendar sync is two-way'],
  questions: ['Which cities launch first?'],
  considerations: ['Tile storage size on phones', 'Calendar consent'],
};

const SPEC_INSIGHT: Insight = {
  summary: 'A speculative draft while the thought is still being spoken.',
  decisions: [],
  questions: [],
  considerations: [],
};

test.use({
  baseURL: BASE_URL,
  channel: 'chrome',
  viewport: { width: 1440, height: 900 },
});

type Gate = {
  arrived: Promise<void>;
  markArrived: () => void;
  waitRelease: () => Promise<void>;
  release: () => void;
};

function createGate(): Gate {
  let arrive: () => void = () => undefined;
  let unlock: () => void = () => undefined;
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const released = new Promise<void>((resolve) => {
    unlock = resolve;
  });
  return {
    arrived,
    markArrived: () => arrive(),
    waitRelease: () => released,
    release: () => unlock(),
  };
}

function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

async function setPrefs(page: Page): Promise<void> {
  await page.addInitScript(
    ({ key, value }) => {
      try {
        window.localStorage.setItem(key, value);
      } catch {
        void 0;
      }
    },
    { key: PREFS_KEY, value: JSON.stringify({ engine: 'nexus', voice: 'browser' }) },
  );
}

async function disableMicrophone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const deny = () => Promise.reject(new Error('Microphone is disabled in this test'));
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = deny;
    }
    Object.defineProperty(window, 'SpeechRecognition', { value: undefined, configurable: true });
    Object.defineProperty(window, 'webkitSpeechRecognition', { value: undefined, configurable: true });
  });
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

async function readActiveDoc(page: Page): Promise<StoredDoc | null> {
  return page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as StoredWorkspace;
      return parsed.boards.find((entry) => entry.id === parsed.activeId) ?? null;
    } catch {
      return null;
    }
  }, STORAGE_KEY);
}

async function waitForActiveBoard(page: Page, predicate: (doc: StoredDoc) => boolean): Promise<void> {
  await expect
    .poll(async () => {
      const doc = await readActiveDoc(page);
      return doc ? predicate(doc) : false;
    })
    .toBe(true);
  await expect(page.locator('.save-status')).toHaveText('Saved');
}

type MockTraffic = {
  studio: StudioRequest[];
  external: string[];
  sockets: string[];
  unexpected: string[];
};

async function installMockedSpoke(page: Page): Promise<{ traffic: MockTraffic; gate: Gate }> {
  const traffic: MockTraffic = {
    studio: [],
    external: [],
    sockets: [],
    unexpected: [],
  };
  const gate = createGate();
  await page.route(/^https?:\/\/(?!localhost:5184(?::\d+)?\/)/, async (route) => {
    traffic.external.push(`${route.request().method()} ${route.request().url()}`);
    await route.abort();
  });
  await page.routeWebSocket(/\/__spoke\/speech/, (ws) => {
    traffic.sockets.push(ws.url());
    ws.close();
  });
  await page.route(/\/__spoke\//, async (route) => {
    const request = route.request();
    const method = request.method();
    let pathname = '';
    try {
      pathname = new URL(request.url()).pathname;
    } catch {
      pathname = '';
    }
    if (pathname === '/__spoke/engines' && method === 'GET') {
      await fulfillJson(route, 200, { nexus: true, gemini: false });
      return;
    }
    if (pathname === '/__spoke/local-voice' && method === 'GET') {
      await fulfillJson(route, 200, { moonshine: false, whisper: false, parakeet: false });
      return;
    }
    if (pathname === '/__spoke/providers' && method === 'GET') {
      await fulfillJson(route, 200, { fireworks: true, deepgram: false });
      return;
    }
    if (pathname === '/__spoke/vault') {
      if (method === 'GET') {
        await fulfillJson(route, 404, { ok: false, error: { code: 'not_found' } });
        return;
      }
      if (method === 'POST') {
        let parsed: Record<string, unknown> = {};
        try {
          const raw: unknown = JSON.parse(request.postData() ?? '{}');
          if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
            parsed = raw as Record<string, unknown>;
          }
        } catch {
          parsed = {};
        }
        await fulfillJson(route, 200, {
          ok: true,
          workspaceId: parsed.workspaceId,
          revision: parsed.revision,
          savedAt: new Date().toISOString(),
        });
        return;
      }
    }
    if (pathname === '/__spoke/studio' && method === 'POST') {
      const fallback: StudioRequest = {
        board: { items: [], edges: [] },
        selected: [],
        text: '',
        context: [],
        engine: '',
        preview: false,
      };
      let parsed: StudioRequest = fallback;
      try {
        const raw: unknown = JSON.parse(request.postData() ?? '{}');
        if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
          parsed = raw as StudioRequest;
        }
      } catch {
        parsed = fallback;
      }
      traffic.studio.push(parsed);
      if (parsed.preview) {
        const draft: Board = {
          items: [...parsed.board.items, { ...MAPS_NODE, id: 'queue-spec', text: 'Speculative draft' }],
          edges: parsed.board.edges,
        };
        await fulfillJson(route, 200, { board: draft, insight: SPEC_INSIGHT, model: 'preview-only' });
        return;
      }
      if (parsed.text === FIRST_TEXT) {
        gate.markArrived();
        await gate.waitRelease();
        try {
          await fulfillJson(route, 200, {
            board: { items: [...parsed.board.items, MAPS_NODE], edges: parsed.board.edges },
            insight: MAPS_INSIGHT,
            model: AI_MODEL,
          });
        } catch {
          void 0;
        }
        return;
      }
      if (parsed.text === SECOND_TEXT) {
        await fulfillJson(route, 200, {
          board: { items: [...parsed.board.items, SYNC_NODE], edges: parsed.board.edges },
          insight: SYNC_INSIGHT,
          model: AI_MODEL,
        });
        return;
      }
      await fulfillJson(route, 400, { ok: false, error: { code: 'unexpected', message: 'unexpected studio request' } });
      return;
    }
    traffic.unexpected.push(`${method} ${pathname}`);
    await fulfillJson(route, 404, { ok: false, error: { code: 'not_mocked', message: 'endpoint is not mocked' } });
  });
  return { traffic, gate };
}

test('rapid typed turns queue behind a delayed first response and the second sees and keeps the first board', async ({
  page,
}) => {
  await setPrefs(page);
  await disableMicrophone(page);
  const { traffic, gate } = await installMockedSpoke(page);

  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });

  await typeThought(page, FIRST_TEXT);
  await gate.arrived;
  await expect(page.locator('.ai-status')).toContainText('Thinking with Nexus Auto…');

  await typeThought(page, SECOND_TEXT);

  const beforeRelease = traffic.studio.filter((entry) => !entry.preview);
  expect(beforeRelease).toHaveLength(1);
  expect(beforeRelease[0]).toMatchObject({
    text: FIRST_TEXT,
    engine: 'nexus',
    preview: false,
    selected: [],
    context: [],
  });
  expect(beforeRelease[0].board).toEqual({ items: [], edges: [] });

  await waitForActiveBoard(page, doc => doc.transcript.length === 2);
  const pending = await readActiveDoc(page);
  expect(pending?.board.items).toEqual([]);
  expect(pending?.transcript.map((entry) => [entry.text, entry.pending])).toEqual([
    [FIRST_TEXT, true],
    [SECOND_TEXT, true],
  ]);

  gate.release();
  await waitForActiveBoard(page, (doc) => doc.board.items.length === 2);
  await expect(page.locator('.ai-status')).toHaveCount(0);

  const turns = traffic.studio.filter((entry) => !entry.preview);
  expect(turns).toHaveLength(2);
  expect(turns[0].text).toBe(FIRST_TEXT);
  expect(turns[1]).toMatchObject({
    text: SECOND_TEXT,
    engine: 'nexus',
    preview: false,
  });
  expect(turns[1].board.items.map((item) => item.id)).toEqual(['queue-maps']);
  expect(turns[1].board.items[0].text).toBe('Offline maps');
  expect(turns[1].board.insight).toEqual(MAPS_INSIGHT);
  expect(turns[1].context).toContain(`User: ${FIRST_TEXT}`);
  expect(turns[1].context).toContain(`Spoke: ${MAPS_INSIGHT.summary}`);

  const stored = await readActiveDoc(page);
  expect(stored?.board.items.map((item) => item.id)).toEqual(['queue-maps', 'queue-sync']);
  expect(stored?.board.items.map((item) => item.text)).toEqual(['Offline maps', 'Calendar sync']);
  expect(stored?.board.edges).toEqual([]);
  expect(stored?.board.insight).toEqual(SYNC_INSIGHT);
  expect(stored?.transcript).toHaveLength(2);
  expect(stored?.transcript).toEqual([
    expect.objectContaining({
      text: FIRST_TEXT,
      source: 'typed',
      pending: false,
      changed: true,
      detail: `With ${AI_MODEL}`,
    }),
    expect.objectContaining({
      text: SECOND_TEXT,
      source: 'typed',
      pending: false,
      changed: true,
      detail: `With ${AI_MODEL}`,
    }),
  ]);

  expect(traffic.external).toEqual([]);
  expect(traffic.unexpected).toEqual([]);
  expect(traffic.sockets).toEqual([]);
});
