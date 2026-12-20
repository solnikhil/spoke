import {
  expect,
  test,
  type Locator,
  type Page,
  type Route,
} from '@playwright/test';

const BASE_URL = 'http://localhost:5184';
const STORAGE_KEY = 'spoke.workspace.v1';
const progressId = `h_${'ab'.repeat(16)}`;
const progressPath = `/__spoke/handoffs/${progressId}/progress`;
const evidencePath = `/__spoke/handoffs/${progressId}/evidence`;
const PREFS_KEY = 'spoke.providers.v2';
const AI_MODEL = 'nexus-auto-test';
const DELIVERY_TURN = "I want to build a food delivery app that brings restaurant meals to people's doors";
const PIVOT_TURN = 'Wait, not food delivery. I mean local restaurant discovery instead. Maybe add a swipe to save places?';
const PLAN_INTENT = 'plan only — propose an approach for the scoped work; do not implement it';
const SPOKE_BASE = [
  '/__spoke/engines',
  '/__spoke/local-voice',
  '/__spoke/providers',
  '/__spoke/vault',
  '/__spoke/studio',
  '/__spoke/brief',
  '/__spoke/handoffs',
  progressPath,
  evidencePath,
  '/__spoke/direct',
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
  board: { items: Node[]; edges: Edge[]; insight?: Insight };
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

type BriefPayload = {
  board: { items: Node[]; edges: Edge[] };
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

const DELIVERY_BOARD: Board = {
  items: [
    node('i1', 'Food delivery from local restaurants', 'goal', 'accepted', '#e0e7ff', -260, 0, 280, 112, {
      shape: 'screen',
      icon: 'truck',
      lines: ['Food delivery', 'Restaurant meals at home'],
    }),
    node('i2', 'Hungry customers', 'actor', 'accepted', '#dcfce7', -600, 0, 200, 96, {
      shape: 'person',
      icon: 'user',
      lines: ['Hungry customers'],
    }),
    node('i3', 'Order meals for delivery', 'action', 'accepted', '#dbeafe', 100, 0, 260, 112, {
      shape: 'terminal',
      icon: 'navigation',
      lines: ['Order meals for delivery', 'Courier pickup'],
    }),
    node('i4', 'Live courier tracking', 'feature', 'accepted', '#ffedd5', 440, 0, 240, 112, {
      shape: 'screen',
      icon: 'map-pin',
      lines: ['Live courier tracking', 'Driver location'],
    }),
  ],
  edges: [
    { id: 'e1', from: 'i2', to: 'i1', label: 'wants' },
    { id: 'e2', from: 'i1', to: 'i3', label: 'via' },
    { id: 'e3', from: 'i1', to: 'i4', label: 'includes' },
  ],
};

const DELIVERY_INSIGHT: Insight = {
  summary: 'A food delivery app where hungry customers order restaurant meals brought to their door.',
  decisions: ['Focus on restaurant food delivery', 'Track couriers live'],
  questions: ['Which neighborhoods launch first?'],
  considerations: ['Courier supply during peak hours'],
};

const PIVOT_BOARD: Board = {
  items: [
    node('i1', 'Food delivery from local restaurants', 'goal', 'rejected', '#e5e7eb', -260, 144, 280, 112, {
      shape: 'screen',
      icon: 'truck',
      lines: ['Food delivery', 'Restaurant meals at home'],
    }),
    node('i2', 'Hungry customers', 'actor', 'accepted', '#dcfce7', -600, 0, 200, 96, {
      shape: 'person',
      icon: 'user',
      lines: ['Hungry customers'],
    }),
    node('i3', 'Order meals for delivery', 'action', 'rejected', '#e5e7eb', 100, 288, 260, 112, {
      shape: 'terminal',
      icon: 'navigation',
      lines: ['Order meals for delivery', 'Courier pickup'],
    }),
    node('i4', 'Live courier tracking', 'feature', 'rejected', '#e5e7eb', 440, 0, 240, 112, {
      shape: 'screen',
      icon: 'map-pin',
      lines: ['Live courier tracking', 'Driver location'],
    }),
    node('i5', 'Local restaurant discovery', 'goal', 'accepted', '#e0e7ff', -260, 0, 280, 112, {
      shape: 'screen',
      icon: 'search',
      lines: ['Local restaurant discovery', 'Find places nearby'],
    }),
    node('i6', 'Browse nearby restaurants', 'action', 'accepted', '#dbeafe', 100, 0, 260, 112, {
      shape: 'screen',
      icon: 'map-pin',
      lines: ['Browse nearby restaurants', 'Filter by cuisine'],
    }),
    node('i7', 'Curated neighborhood guides', 'feature', 'accepted', '#ffedd5', 440, 160, 260, 120, {
      shape: 'note',
      icon: 'book-open',
      lines: ['Curated neighborhood guides', 'Editor picks by area'],
    }),
    node('i8', 'Swipe to save a place', 'feature', 'proposed', '#ffedd5', 740, 160, 260, 120, {
      shape: 'screen',
      icon: 'heart',
      lines: ['Swipe to save a place', 'Saved places list'],
    }),
  ],
  edges: [
    { id: 'e1', from: 'i2', to: 'i5', label: 'wants' },
    { id: 'e2', from: 'i5', to: 'i6', label: 'via' },
    { id: 'e4', from: 'i7', to: 'i8', label: 'could add' },
  ],
};

const PIVOT_INSIGHT: Insight = {
  summary: 'A local restaurant discovery app that helps hungry customers find places to eat nearby.',
  decisions: ['Focus on local restaurant discovery', 'Curated neighborhood guides come first'],
  questions: ['Which neighborhoods should be covered first?'],
  considerations: ['Swipe to save a place is only a proposed idea and has not been approved'],
};

const EXPECTED_BRIEF = [
  '# Untitled board',
  '',
  `Intent: ${PLAN_INTENT}`,
  'Scope: whole board (4 included)',
  '',
  '## Actors',
  '- Hungry customers',
  '',
  '## Flow',
  '- Browse nearby restaurants',
  '',
  '## Requirements and constraints',
  '- Local restaurant discovery',
  '- Curated neighborhood guides',
  '',
  '## Connections',
  '- Hungry customers -> Local restaurant discovery [wants]',
  '- Local restaurant discovery -> Browse nearby restaurants [via]',
  '',
].join('\n');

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

async function installProviderRoutes(
  page: Page,
  flags: { engines?: { nexus?: boolean; gemini?: boolean } } = {},
): Promise<{ calls: string[] }> {
  const calls: string[] = [];
  const engines = { nexus: flags.engines?.nexus ?? true, gemini: flags.engines?.gemini === true };
  const local = { moonshine: false, whisper: false, parakeet: false };
  const providers = { fireworks: true, deepgram: false };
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

async function installHandoffRoutes(page: Page): Promise<{
  briefCalls: BriefPayload[];
  publishCalls: PublishPayload[];
  serviceCalls: string[];
}> {
  const briefCalls: BriefPayload[] = [];
  const publishCalls: PublishPayload[] = [];
  const serviceCalls: string[] = [];
  await page.route(/\/__spoke\/brief(?:\?|$)/, async (route) => {
    try {
      const raw: unknown = JSON.parse(route.request().postData() ?? '{}');
      if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) briefCalls.push(raw as BriefPayload);
    } catch {
      void 0;
    }
    await fulfillJson(route, 500, {
      ok: false,
      error: { code: 'unexpected', message: 'the local brief must not call the AI composer' },
    });
  });
  await page.route(/\/__spoke\/handoffs(?:\?|\/|$)/, async (route) => {
    const method = route.request().method();
    if (new URL(route.request().url()).pathname === evidencePath) {
      expect(method).toBe('GET');
      expect(publishCalls).toHaveLength(1);
      await fulfillJson(route, 200, { ok: true, id: progressId, scope: publishCalls[0].itemIds, evidence: [], verifications: [] });
      return;
    }
    if (new URL(route.request().url()).pathname === progressPath) {
      expect(method).toBe('GET');
      expect(publishCalls).toHaveLength(1);
      await fulfillJson(route, 200, { ok: true, id: progressId, progress: [] });
      return;
    }
    if (method === 'GET') {
      serviceCalls.push('GET');
      await fulfillJson(route, 200, {
        ok: true,
        service: 'available',
        handoffs: [],
        mcp: { transport: 'stdio', command: 'node', args: ['mcp.mjs'] },
        limits: {
          imageBytes: 8 * 1024 * 1024,
          titleChars: 160,
          intentChars: 600,
          briefChars: 200000,
          briefBytes: 512 * 1024,
          idItems: 5000,
          idChars: 200,
          dimension: 8192,
          imageDimension: 8192,
        },
      });
      return;
    }
    if (method === 'POST') {
      let payload: PublishPayload = {
        title: '',
        intent: '',
        destination: '',
        destinationLabel: '',
        brief: '',
        scope: '',
        itemIds: [],
        edgeIds: [],
        image: { base64: '' },
      };
      try {
        const raw: unknown = JSON.parse(route.request().postData() ?? '{}');
        if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) payload = raw as PublishPayload;
      } catch {
        payload = { ...payload };
      }
      publishCalls.push(payload);
      await fulfillJson(route, 201, {
        ok: true,
        handoff: {
          id: progressId,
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
      });
      return;
    }
    await fulfillJson(route, 405, { ok: false });
  });
  await page.route(/\/__spoke\/direct(?:\?|\/|$)/, async (route) => {
    await fulfillJson(route, 200, { configured: false });
  });
  return { briefCalls, publishCalls, serviceCalls };
}

function fulfillJson(route: Route, status: number, body: unknown): Promise<void> {
  return route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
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

async function readStoredRaw(page: Page): Promise<string> {
  return page.evaluate((key) => window.localStorage.getItem(key) ?? '', STORAGE_KEY);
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

test('a typed correction to local restaurant discovery retires the delivery goal, keeps the swipe idea tentative and out of the approved export', async ({
  page,
}) => {
  await setPrefs(page, { engine: 'nexus', voice: 'browser' });
  const traffic = trackTraffic(page, SPOKE_BASE);
  const providers = await installProviderRoutes(page);
  const vault = await installVaultRoute(page);
  const handoff = await installHandoffRoutes(page);
  const studio = await installStudioRoute(page, async (body, route) => {
    if (body.text === DELIVERY_TURN) {
      await fulfillJson(route, 200, {
        board: { ...DELIVERY_BOARD, insight: DELIVERY_INSIGHT },
        insight: DELIVERY_INSIGHT,
        model: AI_MODEL,
      });
      return;
    }
    if (body.text === PIVOT_TURN) {
      await fulfillJson(route, 200, {
        board: { ...PIVOT_BOARD, insight: PIVOT_INSIGHT },
        insight: PIVOT_INSIGHT,
        model: AI_MODEL,
      });
      return;
    }
    await fulfillJson(route, 400, {
      ok: false,
      error: { code: 'unexpected', message: 'unexpected studio request' },
    });
  });

  await page.goto('/');
  await expect(page).toHaveTitle('Untitled board · Spoke', { timeout: 15000 });
  await expect(page.locator('.mic-btn')).toBeEnabled();

  await typeThought(page, DELIVERY_TURN);
  await waitForActiveBoard(
    page,
    (doc) =>
      doc.board.items.length === 4 &&
      doc.board.insight?.summary === DELIVERY_INSIGHT.summary &&
      doc.transcript.length === 1 &&
      doc.transcript[0]?.pending === false,
  );
  await expect(page.locator('.ai-status')).toHaveCount(0);

  const firstRequest = studio.requests[0];
  expect(studio.requests).toHaveLength(1);
  expect(firstRequest).toMatchObject({
    text: DELIVERY_TURN,
    engine: 'nexus',
    preview: false,
    selected: [],
    context: [],
  });
  expect(firstRequest.board).toEqual({ items: [], edges: [] });

  const panel = await ensureNotebook(page);
  await showTab(panel, 'Insight');
  await expect(panel.locator('.iv-summary-text')).toHaveText(DELIVERY_INSIGHT.summary);
  await expect(panel.locator('.iv-decisions .iv-item-text')).toHaveText(DELIVERY_INSIGHT.decisions);
  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-text')).toHaveText(DELIVERY_BOARD.items.map((item) => item.text));

  await typeThought(page, PIVOT_TURN);
  await waitForActiveBoard(
    page,
    (doc) =>
      doc.board.items.length === PIVOT_BOARD.items.length &&
      doc.board.insight?.summary === PIVOT_INSIGHT.summary &&
      doc.transcript.length === 2 &&
      doc.transcript.every((entry) => entry.pending === false),
  );
  await expect(page.locator('.ai-status')).toHaveCount(0);

  expect(studio.requests).toHaveLength(2);
  expect(studio.requests.map((entry) => entry.text)).toEqual([DELIVERY_TURN, PIVOT_TURN]);
  expect(studio.requests.filter((entry) => entry.preview)).toEqual([]);
  const secondRequest = studio.requests[1];
  expect(secondRequest).toMatchObject({
    text: PIVOT_TURN,
    engine: 'nexus',
    preview: false,
    selected: [],
  });
  expect(secondRequest.board.items).toEqual(DELIVERY_BOARD.items);
  expect(secondRequest.board.edges).toEqual(DELIVERY_BOARD.edges);
  expect(secondRequest.board.insight).toEqual(DELIVERY_INSIGHT);
  expect(secondRequest.context).toContain(`User: ${DELIVERY_TURN}`);
  expect(secondRequest.context).toContain(`Spoke: ${DELIVERY_INSIGHT.summary}`);

  const stored = await readActiveDoc(page);
  expect(stored?.board.items).toEqual(PIVOT_BOARD.items);
  expect(stored?.board.edges).toEqual(PIVOT_BOARD.edges);
  expect(stored?.board.insight).toEqual(PIVOT_INSIGHT);

  const items = stored?.board.items ?? [];
  const byId = new Map(items.map((item) => [item.id, item]));
  expect(byId.get('i1')).toMatchObject({
    text: 'Food delivery from local restaurants',
    kind: 'goal',
    status: 'rejected',
    color: '#e5e7eb',
  });
  expect(byId.get('i3')).toMatchObject({
    text: 'Order meals for delivery',
    status: 'rejected',
    color: '#e5e7eb',
  });
  expect(byId.get('i4')).toMatchObject({
    text: 'Live courier tracking',
    status: 'rejected',
    color: '#e5e7eb',
  });
  expect(byId.get('i5')).toMatchObject({
    text: 'Local restaurant discovery',
    kind: 'goal',
    status: 'accepted',
  });
  expect(byId.get('i6')).toMatchObject({
    text: 'Browse nearby restaurants',
    kind: 'action',
    status: 'accepted',
  });
  expect(byId.get('i7')).toMatchObject({
    text: 'Curated neighborhood guides',
    kind: 'feature',
    status: 'accepted',
  });
  expect(byId.get('i8')).toMatchObject({
    text: 'Swipe to save a place',
    kind: 'feature',
    status: 'proposed',
  });

  const liveItems = items.filter((item) => item.status !== 'rejected');
  expect(liveItems.map((item) => item.id)).toEqual(['i2', 'i5', 'i6', 'i7', 'i8']);
  expect(liveItems.some((item) => item.status === 'proposed')).toBe(true);
  expect(liveItems.filter((item) => item.status === 'accepted').map((item) => item.text)).toEqual([
    'Hungry customers',
    'Local restaurant discovery',
    'Browse nearby restaurants',
    'Curated neighborhood guides',
  ]);
  for (const item of liveItems) {
    expect(`${item.text} ${(item.visual.lines ?? []).join(' ')}`).not.toMatch(/deliver|courier|tracking/i);
  }
  const rejectedIds = new Set(items.filter((item) => item.status === 'rejected').map((item) => item.id));
  expect(rejectedIds.size).toBe(3);
  expect(stored?.board.edges.filter((edge) => rejectedIds.has(edge.from) || rejectedIds.has(edge.to))).toEqual([]);
  expect(stored?.board.edges.map((edge) => `${edge.from}->${edge.to}`)).toEqual(['i2->i5', 'i5->i6', 'i7->i8']);
  expect(stored?.board.insight?.summary).not.toMatch(/deliver|courier/i);
  expect(stored?.board.insight?.decisions).toEqual(PIVOT_INSIGHT.decisions);
  expect(JSON.stringify(stored?.board.insight)).not.toMatch(/deliver|courier/i);
  expect(stored?.board.insight?.considerations).toContain(
    'Swipe to save a place is only a proposed idea and has not been approved',
  );

  expect(stored?.transcript).toHaveLength(2);
  expect(stored?.transcript.map((entry) => entry.text)).toEqual([DELIVERY_TURN, PIVOT_TURN]);
  expect(stored?.transcript.map((entry) => entry.source)).toEqual(['typed', 'typed']);
  expect(stored?.transcript).toEqual([
    expect.objectContaining({
      text: DELIVERY_TURN,
      pending: false,
      changed: true,
      detail: `With ${AI_MODEL}`,
    }),
    expect.objectContaining({
      text: PIVOT_TURN,
      pending: false,
      changed: true,
      detail: `With ${AI_MODEL}`,
    }),
  ]);
  const raw = await readStoredRaw(page);
  expect(raw).toContain(DELIVERY_TURN);
  expect(raw).toContain(PIVOT_TURN);

  await showTab(panel, 'Transcript');
  await expect(panel.locator('.transcript-item')).toHaveCount(2);
  await expect(panel.locator('.transcript-text')).toHaveText([DELIVERY_TURN, PIVOT_TURN]);
  await expect(panel.locator('.source-chip')).toHaveText(['Typed', 'Typed']);
  await expect(panel.locator('.transcript-flag')).toHaveText([`With ${AI_MODEL}`, `With ${AI_MODEL}`]);

  await showTab(panel, 'Insight');
  await expect(panel.locator('.iv-summary-text')).toHaveText(PIVOT_INSIGHT.summary);
  await expect(panel.locator('.iv-decisions .iv-item-text')).toHaveText(PIVOT_INSIGHT.decisions);
  await expect(panel.locator('.iv-questions .iv-item-text')).toHaveText(PIVOT_INSIGHT.questions);
  await expect(panel.locator('.iv-considerations .iv-item-text')).toHaveText(PIVOT_INSIGHT.considerations);
  await expect(panel.locator('.iv-summary-text')).not.toContainText('delivery');
  await expect(panel.locator('.iv-decisions .iv-item-text')).not.toContainText(['delivery', 'couriers']);

  await showTab(panel, 'Outline');
  await expect(panel.locator('.outline-text')).toHaveText(PIVOT_BOARD.items.map((item) => item.text));
  const oldGoalRow = panel.locator('.outline-item').filter({ has: page.locator('.outline-text', { hasText: 'Food delivery from local restaurants' }) });
  await expect(oldGoalRow.locator('.outline-meta')).toContainText('Rejected');
  await expect(oldGoalRow.locator('.outline-meta')).toContainText('Goal');
  const newGoalRow = panel.locator('.outline-item').filter({ has: page.locator('.outline-text', { hasText: 'Local restaurant discovery' }) });
  await expect(newGoalRow.locator('.outline-meta')).toContainText('Accepted');
  await expect(newGoalRow.locator('.outline-meta')).toContainText('Goal');
  const swipeRow = panel.locator('.outline-item').filter({ has: page.locator('.outline-text', { hasText: 'Swipe to save a place' }) });
  await expect(swipeRow.locator('.outline-meta')).toContainText('Proposed');
  await expect(swipeRow.locator('.outline-meta')).toContainText('Feature');
  await expect(swipeRow.locator('.status-dot')).toHaveAttribute('data-status', 'proposed');

  if (!await page.locator('.composer-input').isVisible()) await page.locator('.expand-chat').click();
  const reviewComposer = page.getByRole('textbox', { name: 'Type a thought' });
  await reviewComposer.fill('open review');
  await reviewComposer.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Review before you publish' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.sp-hf-status-pill')).toHaveText('Local service ready', { timeout: 15000 });
  await expect.poll(() => handoff.briefCalls.length).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(250);
  const composerCalls = handoff.briefCalls.length;
  expect(composerCalls).toBeLessThanOrEqual(2);
  for (const composerRequest of handoff.briefCalls) {
    expect(composerRequest.engine).toBe('nexus');
    expect(composerRequest.title).toBe('Untitled board');
    expect(composerRequest.intent).toBe(PLAN_INTENT);
    expect(composerRequest.board.items.map((item) => item.id)).toEqual(['i2', 'i5', 'i6', 'i7']);
    expect(composerRequest.board.items.every((item) => item.status === 'accepted' || item.status === 'open')).toBe(true);
    expect(composerRequest.board.edges.map((edge) => edge.id)).toEqual(['e1', 'e2']);
    const composerSerialized = JSON.stringify(composerRequest.board);
    expect(composerSerialized).not.toContain('Swipe to save a place');
    expect(composerSerialized).not.toContain('Food delivery');
    expect(composerSerialized).not.toContain('Order meals for delivery');
    expect(composerSerialized).not.toContain('Live courier tracking');
    expect(composerSerialized).not.toContain('insight');
    expect(composerSerialized).not.toContain(DELIVERY_TURN);
  }

  const localButton = dialog.getByRole('button', { name: 'Local', exact: true });
  await expect(localButton).toBeEnabled();
  await localButton.click();
  await expect(localButton).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('textarea.sp-hf-prompt')).toHaveCount(0);

  const local = dialog.locator('pre.sp-hf-prompt');
  await expect(local).toContainText('# Untitled board');
  await expect(local).toContainText('Scope: whole board (4 included)');
  const briefText = (await local.textContent()) ?? '';
  expect(briefText).toBe(EXPECTED_BRIEF);
  expect(briefText).toContain('Local restaurant discovery');
  expect(briefText).toContain('Curated neighborhood guides');
  expect(briefText).toContain('Browse nearby restaurants');
  expect(briefText).toContain('Hungry customers');
  expect(briefText).not.toContain('Swipe to save a place');
  expect(briefText).not.toContain('Food delivery from local restaurants');
  expect(briefText).not.toContain('Order meals for delivery');
  expect(briefText).not.toContain('Live courier tracking');
  expect(briefText).not.toMatch(/swipe|deliver|courier|tracking/i);
  expect(handoff.briefCalls).toHaveLength(composerCalls);

  const approve = dialog.locator('.sp-hf-approve input[type="checkbox"]');
  await expect(approve).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Publish snapshot' })).toBeDisabled();
  await approve.check();
  await expect(dialog.locator('.sp-hf-footer-state')).toContainText('Ready to publish');
  await dialog.getByRole('button', { name: 'Publish snapshot' }).click();
  await expect(dialog.locator('.sp-hf-receipt')).toContainText('Snapshot published');

  expect(handoff.publishCalls).toHaveLength(1);
  const payload = handoff.publishCalls[0];
  expect(payload.title).toBe('Untitled board');
  expect(payload.intent).toBe(PLAN_INTENT);
  expect(payload.destination).toBe('t3');
  expect(payload.scope).toBe('all');
  expect(payload.brief).toBe(EXPECTED_BRIEF);
  expect(payload.brief).toBe(briefText);
  expect(payload.itemIds).toEqual(['i2', 'i5', 'i6', 'i7']);
  expect(payload.edgeIds).toEqual(['e1', 'e2']);
  expect(payload.itemIds).not.toContain('i1');
  expect(payload.itemIds).not.toContain('i3');
  expect(payload.itemIds).not.toContain('i4');
  expect(payload.itemIds).not.toContain('i8');
  expect(payload.edgeIds).not.toContain('e4');
  const png = Buffer.from(payload.image.base64, 'base64');
  expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(png.length).toBeGreaterThan(100);
  expect(png.readUInt32BE(16)).toBeGreaterThan(0);
  expect(png.readUInt32BE(20)).toBeGreaterThan(0);

  await dialog.getByRole('button', { name: 'Close handoff review' }).click();
  await expect(dialog).toHaveCount(0);
  const afterExport = await readActiveDoc(page);
  expect(afterExport?.board.items).toEqual(PIVOT_BOARD.items);
  expect(afterExport?.board.edges).toEqual(PIVOT_BOARD.edges);
  expect(afterExport?.board.insight).toEqual(PIVOT_INSIGHT);
  expect(afterExport?.transcript.slice(0, 2).map((entry) => entry.text)).toEqual([DELIVERY_TURN, PIVOT_TURN]);

  expect(studio.requests).toHaveLength(2);
  expect(handoff.briefCalls).toHaveLength(composerCalls);
  expect(handoff.serviceCalls.length).toBeGreaterThanOrEqual(1);
  expect(handoff.serviceCalls.length).toBeLessThanOrEqual(2);
  expect(handoff.serviceCalls.every((entry) => entry === 'GET')).toBe(true);
  expect(handoff.publishCalls).toHaveLength(1);
  expect(vault.posts.length).toBeGreaterThan(0);
  expect(Array.from(new Set(providers.calls)).sort()).toEqual([
    '/__spoke/engines',
    '/__spoke/local-voice',
    '/__spoke/providers',
  ]);
  expect(traffic.spoke.filter((entry) => entry === 'POST /__spoke/brief')).toHaveLength(composerCalls);
  expect(traffic.spoke.filter(entry => entry === `GET ${progressPath}`)).toHaveLength(1);
  expect(traffic.spoke.filter(entry => entry === `GET ${evidencePath}`)).toHaveLength(1);
  expectNoLeaks(traffic);
});
