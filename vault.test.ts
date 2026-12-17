import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { MAX_BODY_BYTES, MAX_SNAPSHOT_BYTES, VAULT_PATH, vaultDirectory, vaultPlugin } from './vaultServer.ts';

const previousRoot = process.env.SPOKE_VAULT_ROOT;
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'spoke-vault-test-'));
process.env.SPOKE_VAULT_ROOT = tempRoot;

after(() => {
  if (previousRoot === undefined) delete process.env.SPOKE_VAULT_ROOT;
  else process.env.SPOKE_VAULT_ROOT = previousRoot;
  rmSync(tempRoot, { recursive: true, force: true });
});

const realFetch = globalThis.fetch;
const wsA = `w_${'a'.repeat(32)}`;
const wsB = `w_${'b'.repeat(32)}`;
const ID_KEY = 'spoke.vault.workspace.v1';
const REV_KEY = 'spoke.vault.revision.v1';

type Middleware = (req: http.IncomingMessage, res: http.ServerResponse, next: () => void) => void;

async function startHarness(mount: 'configureServer' | 'configurePreviewServer' = 'configureServer') {
  const plugin = vaultPlugin();
  const stack: Middleware[] = [];
  const fake = {
    middlewares: {
      use(fn: Middleware) {
        stack.push(fn);
      },
    },
  };
  (plugin as unknown as Record<string, (server: unknown) => void>)[mount](fake);
  const server = http.createServer((req, res) => {
    let index = 0;
    const next = (): void => {
      const fn = stack[index++];
      if (!fn) {
        res.statusCode = 404;
        res.end('fallthrough');
        return;
      }
      fn(req, res, next);
    };
    next();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function guarded(base: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Origin: base, 'X-Spoke-Handoff': '1', 'Content-Type': 'application/json', ...extra };
}

function postBackup(base: string, body: unknown, headers: Record<string, string> | null = guarded(base)) {
  const init: RequestInit = { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) };
  if (headers !== null) init.headers = headers;
  return realFetch(`${base}${VAULT_PATH}`, init);
}

async function readJson(response: Response): Promise<any> {
  return JSON.parse(await response.text());
}

async function fetchStored(base: string, id: string): Promise<{ revision: number; snapshot: string } | null> {
  const response = await realFetch(`${base}${VAULT_PATH}?workspace=${id}`, { headers: { 'X-Spoke-Handoff': '1' } });
  if (response.status !== 200) return null;
  const body = await readJson(response);
  return { revision: body.revision, snapshot: body.snapshot };
}

function rawRequest(
  port: number,
  options: { method?: string; path: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; text: string }> {
  return new Promise((resolve) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: options.path, method: options.method ?? 'GET', headers: options.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', (error) => resolve({ status: 0, text: String(error) }));
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

test('vaultDirectory honours the test override and stays outside the repo', () => {
  assert.equal(vaultDirectory(), path.resolve(tempRoot));
  assert.ok(!vaultDirectory().startsWith(process.cwd()));
  const plugin = vaultPlugin();
  assert.equal(typeof plugin.configureServer, 'function');
  assert.equal(typeof plugin.configurePreviewServer, 'function');
});

test('GET for an unknown workspace returns 404 without creating anything', async () => {
  const harness = await startHarness();
  try {
    const before = readdirSync(tempRoot).sort();
    const response = await realFetch(`${harness.base}${VAULT_PATH}?workspace=${wsA}`, {
      headers: { 'X-Spoke-Handoff': '1' },
    });
    assert.equal(response.status, 404);
    assert.deepEqual(await readJson(response), { ok: false, error: { code: 'not_found' } });
    assert.deepEqual(readdirSync(tempRoot).sort(), before);
    assert.equal(existsSync(path.join(tempRoot, `${wsA}.sqlite`)), false);
  } finally {
    await harness.close();
  }
});

test('POST stores a durable SQLite backup and GET returns it', async () => {
  const harness = await startHarness();
  try {
    const snapshot = JSON.stringify({ version: 1, boards: [{ id: 'b1', title: 'Kyoto' }], activeId: 'b1' });
    const created = await postBackup(harness.base, { workspaceId: wsA, revision: 1, snapshot });
    assert.equal(created.status, 200);
    const ack = await readJson(created);
    assert.equal(ack.ok, true);
    assert.equal(ack.workspaceId, wsA);
    assert.equal(ack.revision, 1);
    assert.equal(typeof ack.savedAt, 'number');

    const stored = await fetchStored(harness.base, wsA);
    assert.deepEqual(stored, { revision: 1, snapshot });

    const file = path.join(tempRoot, `${wsA}.sqlite`);
    assert.equal(existsSync(file), true);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const row = db.prepare('SELECT workspace_id, revision, snapshot FROM backups').get() as Record<string, unknown>;
      assert.equal(row.workspace_id, wsA);
      assert.equal(row.revision, 1);
      assert.equal(row.snapshot, snapshot);
    } finally {
      db.close();
    }
    assert.equal(existsSync(path.join(process.cwd(), `${wsA}.sqlite`)), false);
  } finally {
    await harness.close();
  }
});

test('revisions are monotonic and stale writes are rejected without changing data', async () => {
  const harness = await startHarness();
  try {
    const first = '{"n":1}';
    const second = '{"n":2}';
    const third = '{"n":3}';
    assert.equal((await postBackup(harness.base, { workspaceId: wsB, revision: 2, snapshot: first })).status, 200);

    const same = await postBackup(harness.base, { workspaceId: wsB, revision: 2, snapshot: second });
    assert.equal(same.status, 409);
    assert.deepEqual(await readJson(same), { ok: false, error: { code: 'stale_revision', revision: 2 } });

    const lower = await postBackup(harness.base, { workspaceId: wsB, revision: 1, snapshot: second });
    assert.equal(lower.status, 409);
    assert.deepEqual(await readJson(lower), { ok: false, error: { code: 'stale_revision', revision: 2 } });
    assert.deepEqual(await fetchStored(harness.base, wsB), { revision: 2, snapshot: first });

    assert.equal((await postBackup(harness.base, { workspaceId: wsB, revision: 5, snapshot: second })).status, 200);
    assert.deepEqual(await fetchStored(harness.base, wsB), { revision: 5, snapshot: second });

    const gap = await postBackup(harness.base, { workspaceId: wsB, revision: 4, snapshot: third });
    assert.equal(gap.status, 409);
    assert.deepEqual(await fetchStored(harness.base, wsB), { revision: 5, snapshot: second });

    assert.equal((await postBackup(harness.base, { workspaceId: wsB, revision: 6, snapshot: third })).status, 200);
    assert.deepEqual(await fetchStored(harness.base, wsB), { revision: 6, snapshot: third });
  } finally {
    await harness.close();
  }
});

test('workspaces are isolated and survive a fresh plugin instance', async () => {
  const one = `w_${'1'.repeat(32)}`;
  const two = `w_${'2'.repeat(32)}`;
  const first = await startHarness();
  try {
    assert.equal((await postBackup(first.base, { workspaceId: one, revision: 1, snapshot: '{"who":"one"}' })).status, 200);
    assert.equal((await postBackup(first.base, { workspaceId: two, revision: 1, snapshot: '{"who":"two"}' })).status, 200);
  } finally {
    await first.close();
  }
  const second = await startHarness('configurePreviewServer');
  try {
    assert.deepEqual(await fetchStored(second.base, one), { revision: 1, snapshot: '{"who":"one"}' });
    assert.deepEqual(await fetchStored(second.base, two), { revision: 1, snapshot: '{"who":"two"}' });
    assert.equal((await postBackup(second.base, { workspaceId: one, revision: 2, snapshot: '{"who":"one","v":2}' })).status, 200);
    assert.deepEqual(await fetchStored(second.base, one), { revision: 2, snapshot: '{"who":"one","v":2}' });
    assert.deepEqual(await fetchStored(second.base, two), { revision: 1, snapshot: '{"who":"two"}' });
  } finally {
    await second.close();
  }
});

test('origin, handoff header, content type, host and method are guarded', async () => {
  const harness = await startHarness();
  const id = `w_${'3'.repeat(32)}`;
  const snapshot = '{"guarded":true}';
  const body = JSON.stringify({ workspaceId: id, revision: 1, snapshot });
  try {
    assert.equal((await postBackup(harness.base, body, null)).status, 403);
    assert.equal((await postBackup(harness.base, body, guarded('https://evil.example'))).status, 403);
    assert.equal((await postBackup(harness.base, body, guarded('http://127.0.0.1:1'))).status, 403);
    assert.equal((await postBackup(harness.base, body, { Origin: 'null', 'X-Spoke-Handoff': '1', 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await postBackup(harness.base, body, { Origin: harness.base, 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await postBackup(harness.base, body, { Origin: harness.base, 'X-Spoke-Handoff': '0', 'Content-Type': 'application/json' })).status, 403);
    assert.equal((await postBackup(harness.base, body, { Origin: harness.base, 'X-Spoke-Handoff': '1', 'Content-Type': 'text/plain' })).status, 415);
    assert.equal(existsSync(path.join(tempRoot, `${id}.sqlite`)), false);

    const noHeader = await realFetch(`${harness.base}${VAULT_PATH}?workspace=${id}`);
    assert.equal(noHeader.status, 403);
    const evilGet = await realFetch(`${harness.base}${VAULT_PATH}?workspace=${id}`, {
      headers: { 'X-Spoke-Handoff': '1', Origin: 'https://evil.example' },
    });
    assert.equal(evilGet.status, 403);

    const wrongHost = await rawRequest(harness.port, {
      method: 'POST',
      path: VAULT_PATH,
      headers: { Host: 'evil.example', ...guarded(harness.base) },
      body,
    });
    assert.equal(wrongHost.status, 403);
    const wrongHostGet = await rawRequest(harness.port, {
      path: `${VAULT_PATH}?workspace=${id}`,
      headers: { Host: 'evil.example', 'X-Spoke-Handoff': '1' },
    });
    assert.equal(wrongHostGet.status, 403);

    const options = await realFetch(`${harness.base}${VAULT_PATH}`, { method: 'OPTIONS' });
    assert.equal(options.status, 405);
    assert.equal(options.headers.get('allow'), 'GET, POST');

    const ok = await postBackup(harness.base, body, { Origin: harness.base, 'X-Spoke-Handoff': '1', 'Content-Type': 'application/json; charset=utf-8' });
    assert.equal(ok.status, 200);
    const getWithOrigin = await realFetch(`${harness.base}${VAULT_PATH}?workspace=${id}`, {
      headers: { 'X-Spoke-Handoff': '1', Origin: harness.base },
    });
    assert.equal(getWithOrigin.status, 200);
    assert.equal((await readJson(getWithOrigin)).snapshot, snapshot);

    const other = await realFetch(`${harness.base}/somewhere-else`);
    assert.equal(other.status, 404);
    assert.equal(await other.text(), 'fallthrough');
  } finally {
    await harness.close();
  }
});

test('validation and size limits reject bad input without echoing data', async () => {
  const harness = await startHarness();
  const marker = 'PRIVATE_BOARD_MARKER';
  const wsA = `w_${'6'.repeat(32)}`;
  try {
    for (const workspaceId of ['../escape', 'w_short', `w_${'A'.repeat(32)}`, `w_${'g'.repeat(32)}`, 42, null]) {
      const response = await postBackup(harness.base, { workspaceId, revision: 1, snapshot: `{"m":"${marker}"}` });
      assert.equal(response.status, 400);
      const text = await response.text();
      assert.equal(text.includes(marker), false);
      assert.equal(JSON.parse(text).error.code, 'invalid_workspace');
    }
    for (const revision of [0, -1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 1]) {
      const response = await postBackup(harness.base, { workspaceId: wsA, revision, snapshot: '{"a":1}' });
      assert.equal(response.status, 400);
      assert.equal((await readJson(response)).error.code, 'invalid_revision');
    }
    for (const snapshot of ['', `not json ${marker}`, '[]', 'null', '"text"', '42', null, 7]) {
      const response = await postBackup(harness.base, { workspaceId: wsA, revision: 1, snapshot });
      assert.equal(response.status, 400);
      const text = await response.text();
      assert.equal(text.includes(marker), false);
      assert.equal(JSON.parse(text).error.code, 'invalid_snapshot');
    }
    const badJson = await postBackup(harness.base, `{"workspaceId": ${marker}`);
    assert.equal(badJson.status, 400);
    const badJsonText = await badJson.text();
    assert.equal(badJsonText.includes(marker), false);
    assert.equal(JSON.parse(badJsonText).error.code, 'invalid_json');
    assert.equal((await readJson(await postBackup(harness.base, '[]'))).error.code, 'invalid_body');

    const huge = `{"m":"${marker}${'x'.repeat(MAX_SNAPSHOT_BYTES)}"}`;
    const tooBig = await postBackup(harness.base, { workspaceId: wsA, revision: 1, snapshot: huge });
    assert.equal(tooBig.status, 413);
    const tooBigText = await tooBig.text();
    assert.equal(tooBigText.includes(marker), false);
    assert.equal(JSON.parse(tooBigText).error.code, 'snapshot_too_large');

    const declared = await rawRequest(harness.port, {
      method: 'POST',
      path: VAULT_PATH,
      headers: { ...guarded(harness.base), 'Content-Length': String(MAX_BODY_BYTES + 1) },
    });
    assert.equal(declared.status, 413);

    assert.equal(existsSync(path.join(tempRoot, `${wsA}.sqlite`)), false);
    assert.equal(readdirSync(tempRoot).some((name) => name.includes('escape')), false);
    assert.equal(readdirSync(path.dirname(tempRoot)).some((name) => name.includes('escape.sqlite')), false);
  } finally {
    await harness.close();
  }
});

test('vault never logs workspace data', async () => {
  const harness = await startHarness();
  const marker = 'LOG_MARKER_SECRET';
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const originals = methods.map((name) => console[name]);
  const calls: unknown[][] = [];
  for (const name of methods) {
    console[name] = (...args: unknown[]) => {
      calls.push(args);
    };
  }
  try {
    const id = `w_${'4'.repeat(32)}`;
    const snapshot = `{"m":"${marker}"}`;
    await postBackup(harness.base, { workspaceId: id, revision: 1, snapshot });
    await fetchStored(harness.base, id);
    await postBackup(harness.base, { workspaceId: id, revision: 1, snapshot: `{"m":"${marker}2"}` });
    await postBackup(harness.base, { workspaceId: id, revision: 2, snapshot: `bad ${marker}` });
    const serialized = JSON.stringify(calls);
    assert.equal(serialized.includes(marker), false);
    assert.equal(serialized.includes(id), false);
    assert.equal(calls.length, 0);
  } finally {
    methods.forEach((name, index) => {
      console[name] = originals[index];
    });
    await harness.close();
  }
});

type FakeStorage = { storage: Storage; map: Map<string, string>; ops: () => number };

function fakeStorage(initial: Record<string, string> = {}): FakeStorage {
  const map = new Map(Object.entries(initial));
  let ops = 0;
  const storage = {
    getItem(key: string) {
      ops += 1;
      return map.has(key) ? (map.get(key) as string) : null;
    },
    setItem(key: string, value: string) {
      ops += 1;
      map.set(key, String(value));
    },
    removeItem(key: string) {
      ops += 1;
      map.delete(key);
    },
    clear() {
      ops += 1;
      map.clear();
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    get length() {
      return map.size;
    },
  };
  return { storage: storage as unknown as Storage, map, ops: () => ops };
}

function installWindow(storage: Storage, origin: string): { events: Event[] } {
  const events: Event[] = [];
  (globalThis as Record<string, unknown>).window = {
    localStorage: storage,
    location: { origin },
    dispatchEvent(event: Event) {
      events.push(event);
      return true;
    },
  };
  return { events };
}

type SpyCall = { url: string; method: string; headers: Record<string, string>; body: string | undefined };

function spyFetch(origin: string, override?: (input: RequestInfo | URL, init: RequestInit) => Promise<Response>) {
  const calls: SpyCall[] = [];
  let active = 0;
  let maxActive = 0;
  const wrapped = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? 'GET';
    const headers = { ...((init.headers as Record<string, string> | undefined) ?? {}) };
    calls.push({ url: String(input), method, headers, body: typeof init.body === 'string' ? init.body : undefined });
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      if (override) return await override(input, init);
      const outgoing = { ...headers };
      if (method === 'POST' && outgoing.Origin === undefined) outgoing.Origin = origin;
      return await realFetch(input, { ...init, headers: outgoing });
    } finally {
      active -= 1;
    }
  };
  globalThis.fetch = wrapped as typeof fetch;
  return { calls, maxActive: () => maxActive, restore: () => { globalThis.fetch = realFetch; } };
}

let moduleCounter = 0;
async function freshVault(): Promise<typeof import('./vault.ts')> {
  moduleCounter += 1;
  const url = new URL('./vault.ts', import.meta.url);
  url.searchParams.set('case', String(moduleCounter));
  return (await import(url.href)) as typeof import('./vault.ts');
}

async function waitFor(check: () => boolean | Promise<boolean>, timeout = 5000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeout) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('client makes no requests or storage writes on import and on recover without a workspace id', async () => {
  const fake = fakeStorage();
  installWindow(fake.storage, 'http://127.0.0.1:9');
  const spy = spyFetch('http://127.0.0.1:9');
  try {
    const vault = await freshVault();
    assert.equal(spy.calls.length, 0);
    assert.equal(fake.ops(), 0);
    assert.equal(await vault.recoverBackup(), null);
    assert.equal(spy.calls.length, 0);
    assert.equal(fake.ops(), 1);
    assert.equal(fake.map.size, 0);
  } finally {
    spy.restore();
  }
});

test('client recover ignores a malformed stored id without making a request', async () => {
  const fake = fakeStorage({ [ID_KEY]: '../../etc/passwd' });
  const win = installWindow(fake.storage, 'http://127.0.0.1:9');
  const spy = spyFetch('http://127.0.0.1:9');
  try {
    const vault = await freshVault();
    assert.equal(await vault.recoverBackup(), null);
    assert.equal(spy.calls.length, 0);
    assert.equal(win.events.length, 0);
  } finally {
    spy.restore();
  }
});

test('enqueueBackup generates a stable id in a separate key and sends a guarded JSON POST', async () => {
  const harness = await startHarness();
  const fake = fakeStorage({ 'spoke.workspace.v1': '{"boards":["local"]}' });
  installWindow(fake.storage, harness.base);
  const spy = spyFetch(harness.base);
  try {
    const vault = await freshVault();
    const first = '{"boards":["one"]}';
    vault.enqueueBackup(first);
    await waitFor(async () => (await fetchStored(harness.base, fake.map.get(ID_KEY) ?? '')) !== null);
    const id = fake.map.get(ID_KEY) ?? '';
    assert.match(id, /^w_[a-f0-9]{32}$/);
    assert.notEqual(id, 'spoke.workspace.v1');
    assert.equal(fake.map.get('spoke.workspace.v1'), '{"boards":["local"]}');
    assert.deepEqual(await fetchStored(harness.base, id), { revision: 1, snapshot: first });

    assert.equal(spy.calls.length, 1);
    const call = spy.calls[0];
    assert.equal(call.method, 'POST');
    assert.equal(call.url, `${harness.base}${VAULT_PATH}`);
    assert.equal(call.headers['Content-Type'], 'application/json');
    assert.equal(call.headers['X-Spoke-Handoff'], '1');
    assert.deepEqual(JSON.parse(call.body ?? ''), { workspaceId: id, revision: 1, snapshot: first });

    const second = '{"boards":["two"]}';
    vault.enqueueBackup(second);
    await waitFor(async () => (await fetchStored(harness.base, id))?.snapshot === second);
    assert.equal(fake.map.get(ID_KEY), id);
    assert.deepEqual(await fetchStored(harness.base, id), { revision: 2, snapshot: second });
    assert.equal(JSON.parse(spy.calls[1].body ?? '').revision, 2);
    assert.equal(fake.map.get(REV_KEY), '2');

    vault.enqueueBackup(second);
    await delay(80);
    assert.equal(spy.calls.length, 2);
    assert.deepEqual(await fetchStored(harness.base, id), { revision: 2, snapshot: second });
  } finally {
    spy.restore();
    await harness.close();
  }
});

test('client queue is serialized, coalesces pending saves and keeps revisions monotonic', async () => {
  const harness = await startHarness();
  const fake = fakeStorage();
  installWindow(fake.storage, harness.base);
  const spy = spyFetch(harness.base);
  try {
    const vault = await freshVault();
    vault.enqueueBackup('{"n":1}');
    await waitFor(() => spy.calls.length === 1);
    vault.enqueueBackup('{"n":2}');
    vault.enqueueBackup('{"n":3}');
    vault.enqueueBackup('{"n":4}');
    const id = fake.map.get(ID_KEY) ?? '';
    await waitFor(async () => (await fetchStored(harness.base, id))?.snapshot === '{"n":4}');
    await delay(40);
    assert.equal(spy.maxActive(), 1);
    const bodies = spy.calls.map((call) => JSON.parse(call.body ?? ''));
    assert.deepEqual(bodies.map((body) => body.snapshot), ['{"n":1}', '{"n":4}']);
    assert.deepEqual(bodies.map((body) => body.revision), [1, 2]);
    assert.equal(bodies.every((body) => body.workspaceId === id), true);
    assert.deepEqual(await fetchStored(harness.base, id), { revision: 2, snapshot: '{"n":4}' });
  } finally {
    spy.restore();
    await harness.close();
  }
});

test('client adopts a stale-revision conflict from the server and retries once', async () => {
  const harness = await startHarness();
  const fake = fakeStorage({ [ID_KEY]: wsA, [REV_KEY]: '2' });
  installWindow(fake.storage, harness.base);
  const spy = spyFetch(harness.base);
  try {
    const seed = await postBackup(harness.base, { workspaceId: wsA, revision: 50, snapshot: '{"n":0}' });
    assert.equal(seed.status, 200);
    const vault = await freshVault();
    vault.enqueueBackup('{"n":1}');
    await waitFor(async () => (await fetchStored(harness.base, wsA))?.snapshot === '{"n":1}');
    assert.equal(spy.calls.length, 2);
    assert.deepEqual(spy.calls.map((call) => JSON.parse(call.body ?? '').revision), [3, 51]);
    assert.deepEqual(await fetchStored(harness.base, wsA), { revision: 51, snapshot: '{"n":1}' });
    assert.equal(fake.map.get(REV_KEY), '51');

    vault.enqueueBackup('{"n":2}');
    await waitFor(async () => (await fetchStored(harness.base, wsA))?.snapshot === '{"n":2}');
    assert.equal(spy.calls.length, 3);
    assert.equal(JSON.parse(spy.calls[2].body ?? '').revision, 52);
  } finally {
    spy.restore();
    await harness.close();
  }
});

test('client dispatches spoke:backup-error on network, rejection and exhausted-conflict failures', async () => {
  const fake = fakeStorage();
  const win = installWindow(fake.storage, 'http://127.0.0.1:9');
  const network = spyFetch('http://127.0.0.1:9', async () => {
    throw new TypeError('offline');
  });
  try {
    const vault = await freshVault();
    vault.enqueueBackup('{"n":1}');
    await waitFor(() => win.events.length === 1);
    const event = win.events[0];
    assert.equal(event.type, 'spoke:backup-error');
    assert.equal(event instanceof CustomEvent, true);
    assert.equal((event as CustomEvent).detail.code, 'network');
    assert.equal(network.calls.length, 1);
    assert.equal(JSON.stringify((event as CustomEvent).detail).includes('"n":1'), false);
  } finally {
    network.restore();
  }

  const rejecting = spyFetch('http://127.0.0.1:9', async () => new Response('{"ok":false}', { status: 500 }));
  try {
    const vault = await freshVault();
    vault.enqueueBackup('{"n":2}');
    await waitFor(() => win.events.length === 2);
    assert.equal((win.events[1] as CustomEvent).detail.code, 'rejected');
    assert.equal(rejecting.calls.length, 1);
  } finally {
    rejecting.restore();
  }

  let conflicts = 0;
  const conflicting = spyFetch('http://127.0.0.1:9', async () => {
    conflicts += 1;
    return new Response(JSON.stringify({ ok: false, error: { code: 'stale_revision', revision: 100 + conflicts } }), {
      status: 409,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  try {
    const vault = await freshVault();
    vault.enqueueBackup('{"n":3}');
    await waitFor(() => win.events.length === 3);
    assert.equal((win.events[2] as CustomEvent).detail.code, 'conflict');
    assert.equal(conflicting.calls.length, 2);
    assert.deepEqual(conflicting.calls.map((call) => JSON.parse(call.body ?? '').revision), [3, 102]);
  } finally {
    conflicting.restore();
  }
});

test('client rejects invalid and oversized snapshots locally without a request', async () => {
  const fake = fakeStorage();
  const win = installWindow(fake.storage, 'http://127.0.0.1:9');
  const spy = spyFetch('http://127.0.0.1:9');
  try {
    const vault = await freshVault();
    vault.enqueueBackup('');
    vault.enqueueBackup(`{"x":"${'a'.repeat(MAX_SNAPSHOT_BYTES)}"}`);
    assert.deepEqual(win.events.map((event) => (event as CustomEvent).detail.code), ['invalid', 'too_large']);
    await delay(30);
    assert.equal(spy.calls.length, 0);
    assert.equal(fake.ops(), 0);
  } finally {
    spy.restore();
  }
});

test('recoverBackup restores the snapshot and later saves continue the revision sequence', async () => {
  const harness = await startHarness();
  const fake = fakeStorage();
  installWindow(fake.storage, harness.base);
  const spy = spyFetch(harness.base);
  try {
    const first = await freshVault();
    first.enqueueBackup('{"boards":["x"]}');
    await waitFor(async () => (await fetchStored(harness.base, fake.map.get(ID_KEY) ?? '')) !== null);
    const id = fake.map.get(ID_KEY) ?? '';

    const reloaded = await freshVault();
    const recovered = await reloaded.recoverBackup();
    assert.equal(recovered, '{"boards":["x"]}');
    const getCall = spy.calls[1];
    assert.equal(getCall.method, 'GET');
    assert.equal(getCall.url, `${harness.base}${VAULT_PATH}?workspace=${encodeURIComponent(id)}`);
    assert.equal(getCall.headers['X-Spoke-Handoff'], '1');

    reloaded.enqueueBackup('{"boards":["y"]}');
    await waitFor(async () => (await fetchStored(harness.base, id))?.snapshot === '{"boards":["y"]}');
    assert.deepEqual(await fetchStored(harness.base, id), { revision: 2, snapshot: '{"boards":["y"]}' });
    assert.deepEqual(spy.calls.map((call) => call.method), ['POST', 'GET', 'POST']);
    assert.equal(JSON.parse(spy.calls[2].body ?? '').revision, 2);
  } finally {
    spy.restore();
    await harness.close();
  }
});

test('recoverBackup returns null for a missing backup or network failure without firing backup errors', async () => {
  const harness = await startHarness();
  const fake = fakeStorage({ [ID_KEY]: `w_${'7'.repeat(32)}` });
  const win = installWindow(fake.storage, harness.base);
  const spy = spyFetch(harness.base);
  try {
    const vault = await freshVault();
    assert.equal(await vault.recoverBackup(), null);
    assert.equal(spy.calls.length, 1);
    assert.equal(spy.calls[0].method, 'GET');
    assert.equal(win.events.length, 0);
  } finally {
    spy.restore();
    await harness.close();
  }

  const offline = spyFetch(harness.base, async () => {
    throw new TypeError('offline');
  });
  try {
    const vault = await freshVault();
    assert.equal(await vault.recoverBackup(), null);
    assert.equal(offline.calls.length, 1);
    assert.equal(win.events.length, 0);
  } finally {
    offline.restore();
  }
});

test('separate browser profiles get separate workspaces and never share backups', async () => {
  const harness = await startHarness();
  const profileA = fakeStorage();
  const profileB = fakeStorage();
  try {
    installWindow(profileA.storage, harness.base);
    let spy = spyFetch(harness.base);
    try {
      const vaultA = await freshVault();
      vaultA.enqueueBackup('{"profile":"a"}');
      await waitFor(async () => (await fetchStored(harness.base, profileA.map.get(ID_KEY) ?? '')) !== null);
    } finally {
      spy.restore();
    }
    const idA = profileA.map.get(ID_KEY) ?? '';
    assert.match(idA, /^w_[a-f0-9]{32}$/);

    installWindow(profileB.storage, harness.base);
    spy = spyFetch(harness.base);
    try {
      const vaultB = await freshVault();
      assert.equal(await vaultB.recoverBackup(), null);
      assert.equal(spy.calls.length, 0);
      vaultB.enqueueBackup('{"profile":"b"}');
      await waitFor(async () => (await fetchStored(harness.base, profileB.map.get(ID_KEY) ?? '')) !== null);
    } finally {
      spy.restore();
    }
    const idB = profileB.map.get(ID_KEY) ?? '';
    assert.match(idB, /^w_[a-f0-9]{32}$/);
    assert.notEqual(idA, idB);
    assert.deepEqual(await fetchStored(harness.base, idA), { revision: 1, snapshot: '{"profile":"a"}' });
    assert.deepEqual(await fetchStored(harness.base, idB), { revision: 1, snapshot: '{"profile":"b"}' });
  } finally {
    await harness.close();
  }
});

test('client storage failure still backs up in-session and never logs snapshot data', async () => {
  const harness = await startHarness();
  const blocked = {
    getItem() {
      throw new Error('storage blocked');
    },
    setItem() {
      throw new Error('storage blocked');
    },
    removeItem() {},
    clear() {},
    key() {
      return null;
    },
    length: 0,
  } as unknown as Storage;
  installWindow(blocked, harness.base);
  const spy = spyFetch(harness.base);
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const originals = methods.map((name) => console[name]);
  const calls: unknown[][] = [];
  for (const name of methods) {
    console[name] = (...args: unknown[]) => {
      calls.push(args);
    };
  }
  try {
    const vault = await freshVault();
    const snapshot = '{"marker":"CLIENT_LOG_SECRET"}';
    vault.enqueueBackup(snapshot);
    await waitFor(() => spy.calls.length === 1);
    const sent = JSON.parse(spy.calls[0].body ?? '');
    assert.match(sent.workspaceId, /^w_[a-f0-9]{32}$/);
    await waitFor(async () => (await fetchStored(harness.base, sent.workspaceId))?.snapshot === snapshot);
    assert.equal(calls.length, 0);
  } finally {
    methods.forEach((name, index) => {
      console[name] = originals[index];
    });
    spy.restore();
    await harness.close();
  }
});
