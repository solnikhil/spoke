import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { createServer } from 'vite';

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const HANDOFFS = '/__spoke/handoffs';
const DIRECT = '/__spoke/direct';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function makePng(width, height, seed) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  let cursor = 0;
  for (let y = 0; y < height; y += 1) {
    raw[cursor] = 0;
    cursor += 1;
    for (let x = 0; x < width; x += 1) {
      raw[cursor] = (seed * 37 + x * 53) & 0xff;
      raw[cursor + 1] = (seed * 71 + y * 29) & 0xff;
      raw[cursor + 2] = (seed * 113 + x * y * 17) & 0xff;
      cursor += 3;
    }
  }
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const TOOLS = {
  t3: [
    {
      name: 't3_attachment_prepare_upload',
      description: 'Prepare an attachment upload and return its upload URL',
      inputSchema: {
        type: 'object',
        properties: { mimeType: { type: 'string' }, fileName: { type: 'string' }, bytes: { type: 'number' } },
      },
    },
    {
      name: 't3_thread_launch',
      description: 'Launch a T3 thread',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          message: { type: 'string' },
          clientRequestId: { type: 'string' },
          interactionMode: { type: 'string', enum: ['plan', 'default'] },
          runtimeMode: { type: 'string', enum: ['approval-required'] },
          attachments: { type: 'array', items: { type: 'object' } },
          projectId: { type: 'string' },
          scratch: { type: 'boolean' },
        },
        required: ['title', 'message', 'clientRequestId', 'interactionMode', 'runtimeMode'],
      },
    },
  ],
  generic: [
    {
      name: 'receive_handoff',
      description: 'Receive an approved Spoke handoff',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          brief: { type: 'string' },
          imageBase64: { type: 'string' },
          mimeType: { type: 'string' },
        },
        required: ['id', 'title', 'brief', 'imageBase64', 'mimeType'],
      },
    },
  ],
};

const DEFERRED_TOOLS = [
  {
    name: 'tool_search',
    description: 'Search for deferred tools',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
    },
  },
  {
    name: 'tool_call',
    description: 'Call a deferred tool',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, arguments: { type: 'object' } },
      required: ['name'],
    },
  },
];

const events = [];
let mockBase = '';
let mockServer;
let fixtureDir;
let storeDir;
let server;
let base;
let t3Id;
let otherId;

function recordToolCall(serverName, name, args) {
  if (serverName === 't3' && name === 't3_attachment_prepare_upload') {
    const attachmentId = `att_${events.filter((event) => event.type === 'prepare').length + 1}`;
    const uploadUrl = `${mockBase}/uploads/${attachmentId}`;
    events.push({ type: 'prepare', args, attachmentId, uploadUrl });
    return { ok: true, attachmentId, uploadUrl, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  }
  if (serverName === 't3' && name === 't3_thread_launch') {
    events.push({ type: 'launch', args });
    return { ok: true, threadId: `thread_${events.filter((event) => event.type === 'launch').length}`, status: 'launched' };
  }
  if (serverName === 'generic' && name === 'receive_handoff') {
    events.push({ type: 'receive', args });
    return { accepted: true, id: args?.id ?? null };
  }
  throw new Error(`Unexpected tool call: ${serverName}/${name}`);
}

function toolResult(id, payload) {
  return {
    jsonrpc: '2.0',
    id,
    result: { content: [{ type: 'text', text: JSON.stringify(payload) }], structuredContent: payload },
  };
}

function rpcResponse(message, serverName, mode = 'direct') {
  const { id, method, params } = message;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: `mock-${serverName}-mcp`, version: '1.0.0' },
      },
    };
  }
  if (method === 'notifications/initialized') return null;
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: mode === 'direct' ? TOOLS[serverName] : DEFERRED_TOOLS } };
  }
  if (method === 'tools/call') {
    const name = params?.name;
    if (mode !== 'direct') {
      if (name === 'tool_search') {
        const query = typeof params?.arguments?.query === 'string' ? params.arguments.query : '';
        events.push({ type: 'search', query, withSchema: mode === 'deferred' });
        const results = TOOLS[serverName]
          .filter((tool) => query === '' || tool.name === query || tool.name.includes(query))
          .map((tool) => (mode === 'deferred' ? tool : { name: tool.name, description: tool.description }));
        return toolResult(id, { results });
      }
      if (name === 'tool_call') {
        const innerName = params?.arguments?.name;
        if (!TOOLS[serverName].some((tool) => tool.name === innerName)) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${innerName}` } };
        }
        return toolResult(id, recordToolCall(serverName, innerName, params?.arguments?.arguments ?? {}));
      }
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } };
    }
    if (!TOOLS[serverName].some((tool) => tool.name === name)) {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${name}` } };
    }
    return toolResult(id, recordToolCall(serverName, name, params?.arguments ?? {}));
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function startMock() {
  const httpServer = createHttpServer((req, res) => {
    void (async () => {
      const send = (status, body) => {
        res.statusCode = status;
        if (body === undefined) {
          res.end();
          return;
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(body));
      };
      try {
        const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        if (pathname === '/.well-known/oauth-protected-resource' || pathname === '/.well-known/oauth-protected-resource/t3-oauth') {
          send(200, {
            resource: `${mockBase}/t3-oauth`,
            authorization_servers: [mockBase],
            scopes_supported: ['mcp'],
          });
          return;
        }
        if (pathname === '/.well-known/oauth-authorization-server') {
          send(200, {
            issuer: mockBase,
            authorization_endpoint: `${mockBase}/authorize`,
            token_endpoint: `${mockBase}/token`,
            registration_endpoint: `${mockBase}/register`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            token_endpoint_auth_methods_supported: ['none'],
            code_challenge_methods_supported: ['S256'],
          });
          return;
        }
        if (pathname === '/register' && req.method === 'POST') {
          const body = JSON.parse((await readRaw(req)).toString('utf8') || '{}');
          send(201, {
            client_id: 'mock-client',
            client_name: body.client_name,
            redirect_uris: body.redirect_uris ?? [],
            grant_types: body.grant_types,
            response_types: body.response_types,
            token_endpoint_auth_method: 'none',
          });
          return;
        }
        if (pathname === '/token' && req.method === 'POST') {
          const form = new URLSearchParams((await readRaw(req)).toString('utf8'));
          if (form.get('code') === 'good-code') {
            send(200, { access_token: 'mock-access', token_type: 'Bearer', expires_in: 3600, refresh_token: 'mock-refresh' });
          } else {
            send(400, { error: 'invalid_grant', error_description: 'bad code' });
          }
          return;
        }
        const route =
          pathname === '/t3'
            ? { serverName: 't3', mode: 'direct', oauth: false }
            : pathname === '/generic'
              ? { serverName: 'generic', mode: 'direct', oauth: false }
              : pathname === '/t3-deferred'
                ? { serverName: 't3', mode: 'deferred', oauth: false }
                : pathname === '/t3-deferred-noschema'
                  ? { serverName: 't3', mode: 'noschema', oauth: false }
                  : pathname === '/t3-oauth'
                    ? { serverName: 't3', mode: 'direct', oauth: true }
                    : null;
        if (route) {
          if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST');
            send(405, { error: 'method not allowed' });
            return;
          }
          if (route.oauth && req.headers.authorization !== 'Bearer mock-access') {
            res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${mockBase}/.well-known/oauth-protected-resource/t3-oauth"`);
            send(401, { error: 'unauthorized' });
            return;
          }
          let parsed;
          try {
            parsed = JSON.parse((await readRaw(req)).toString('utf8'));
          } catch {
            send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
            return;
          }
          const messages = Array.isArray(parsed) ? parsed : [parsed];
          const responses = messages
            .filter((message) => message && typeof message === 'object' && message.id !== undefined && message.id !== null)
            .map((message) => rpcResponse(message, route.serverName, route.mode))
            .filter((response) => response !== null);
          if (responses.length === 0) {
            send(202);
            return;
          }
          send(200, Array.isArray(parsed) ? responses : responses[0]);
          return;
        }
        const upload = /^\/uploads\/([^/]+)$/.exec(pathname);
        if (upload && req.method === 'POST') {
          const body = await readRaw(req);
          events.push({ type: 'upload', attachmentId: decodeURIComponent(upload[1]), body });
          send(200, { ok: true, bytes: body.length });
          return;
        }
        send(404, { error: 'not found' });
      } catch {
        send(500, { error: 'mock failure' });
      }
    })();
  });
  return new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const address = httpServer.address();
      resolve({ httpServer, port: address.port });
    });
  });
}

function findKey(value, pattern) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findKey(item, pattern);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      if (pattern.test(key)) return inner;
      const hit = findKey(inner, pattern);
      if (hit !== undefined) return hit;
    }
  }
  return undefined;
}

function postJson(urlPath, payload) {
  return fetch(`${base}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: base, 'x-spoke-handoff': '1' },
    body: JSON.stringify(payload),
  });
}

async function direct(payload) {
  const response = await postJson(DIRECT, payload);
  const raw = await response.text();
  let body = null;
  try {
    body = JSON.parse(raw);
  } catch {
    assert.fail(`Expected JSON from ${DIRECT}, got HTTP ${response.status}: ${raw.slice(0, 120)}`);
  }
  return { http: response.status, body };
}

async function publish(payload) {
  const response = await postJson(HANDOFFS, payload);
  assert.equal(response.status, 201);
  return (await response.json()).handoff.id;
}

const t3Png = makePng(3, 2, 1);
const otherPng = makePng(4, 3, 2);
const t3Brief = [
  'Synthetic delivery brief for the local mock T3 receiver.',
  '',
  'Keep leading spacing:   four spaces.',
  'Unicode marker: Ω ✓ — exact.',
  '  trailing spaces stay too  ',
].join('\n');
const otherBrief = 'Synthetic generic delivery brief.\nSecond line stays exact.';
const IMPLEMENT_PROMPT = 'implement the scoped work; do not add anything outside this snapshot';
const implementBrief = 'Synthetic implement brief.\nSecond line stays exact.';
const customBrief = 'Synthetic custom brief.\n  Leading and trailing spacing stays exact.  ';

const t3Payload = {
  title: 'Synthetic T3 delivery handoff',
  intent: 'Prove T3 delivery against a local mock receiver',
  destination: 't3',
  destinationLabel: 'T3',
  scope: 'selection',
  itemIds: ['item-a', 'item-b'],
  edgeIds: ['edge-1'],
  brief: t3Brief,
  image: { base64: `data:image/png;base64,${t3Png.toString('base64')}` },
};

const otherPayload = {
  title: 'Synthetic generic delivery handoff',
  intent: 'Prove generic delivery against a local mock receiver',
  destination: 'other',
  destinationLabel: 'Other assistant',
  scope: 'all',
  itemIds: ['item-x'],
  edgeIds: [],
  brief: otherBrief,
  image: { base64: otherPng.toString('base64') },
};

before(async () => {
  fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spoke-delivery-it-'));
  storeDir = path.join(fixtureDir, 'store');
  const mock = await startMock();
  mockServer = mock.httpServer;
  mockBase = `http://127.0.0.1:${mock.port}`;
  process.env.SPOKE_HANDOFF_DIR = storeDir;
  process.env.SPOKE_T3_MCP_URL = `${mockBase}/t3`;
  process.env.SPOKE_MCP_URL = `${mockBase}/generic`;
  process.env.SPOKE_MCP_TOKEN = '';
  delete process.env.SPOKE_T3_PROJECT_ID;
  server = await createServer({
    root: PROJECT_ROOT,
    configFile: path.join(PROJECT_ROOT, 'vite.config.ts'),
    cacheDir: path.join(fixtureDir, 'vite-cache'),
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
    server: { host: '127.0.0.1', port: 0, strictPort: false },
  });
  await server.listen();
  const address = server.httpServer.address();
  assert.ok(address && typeof address === 'object' && address.port > 0);
  base = `http://127.0.0.1:${address.port}`;

  const first = await postJson(HANDOFFS, t3Payload);
  assert.equal(first.status, 201);
  t3Id = (await first.json()).handoff.id;
  const second = await postJson(HANDOFFS, otherPayload);
  assert.equal(second.status, 201);
  otherId = (await second.json()).handoff.id;
  events.length = 0;
});

after(async () => {
  await server?.close().catch(() => undefined);
  if (mockServer) {
    mockServer.closeAllConnections?.();
    await new Promise((resolve) => mockServer.close(() => resolve()));
  }
  delete process.env.SPOKE_HANDOFF_DIR;
  delete process.env.SPOKE_T3_MCP_URL;
  delete process.env.SPOKE_MCP_URL;
  delete process.env.SPOKE_MCP_TOKEN;
  delete process.env.SPOKE_T3_PROJECT_ID;
  if (fixtureDir) await fs.rm(fixtureDir, { recursive: true, force: true });
});

test('connect reports ready for t3 and other without sending anything', async () => {
  for (const destination of ['t3', 'other']) {
    const { body } = await direct({ action: 'connect', destination });
    assert.equal(body.status, 'ready');
  }
  assert.deepEqual(events, []);
});

test('send without explicit approval is refused and never reaches a mock tool', async () => {
  for (const payload of [
    { action: 'send', destination: 't3', id: t3Id },
    { action: 'send', destination: 't3', id: t3Id, approved: false },
    { action: 'send', destination: 'other', id: otherId, approved: false },
    { action: 'send', destination: 'other', id: otherId },
  ]) {
    const { body } = await direct(payload);
    assert.notEqual(body.status, 'accepted');
  }
  assert.deepEqual(events, []);
});

test('unknown handoff id returns 404 not_found without calling any tool', async () => {
  const { http, body } = await direct({ action: 'send', destination: 't3', id: `h_${'0'.repeat(32)}`, approved: true });
  assert.equal(http, 404);
  assert.equal(body.error.code, 'not_found');
  assert.deepEqual(events, []);
});

test('t3 send prepares an upload, posts exact bytes, then launches one planning thread with the exact brief', async () => {
  const { http, body } = await direct({ action: 'send', destination: 't3', id: t3Id, approved: true });
  assert.equal(http, 200);
  assert.equal(body.status, 'accepted');
  assert.deepEqual(events.map((event) => event.type), ['prepare', 'upload', 'launch']);

  const [prepare, upload, launch] = events;
  assert.equal(upload.attachmentId, prepare.attachmentId);
  assert.ok(upload.body.equals(t3Png), 'upload must carry the exact published PNG bytes');
  assert.equal(launch.args.message, t3Brief);
  assert.equal(launch.args.title, t3Payload.title);
  assert.equal(launch.args.clientRequestId, t3Id);
  assert.equal(launch.args.interactionMode, 'plan');
  assert.equal(launch.args.runtimeMode, 'approval-required');
  assert.equal('brief' in launch.args, false);
  assert.equal('planningMode' in launch.args, false);
  const attachments = findKey(launch.args, /^attachments$/i);
  assert.ok(Array.isArray(attachments) && attachments.length >= 1, 'launch must reference the prepared attachment');
  const refs = JSON.stringify(attachments);
  assert.ok(refs.includes(prepare.attachmentId) || refs.includes(prepare.uploadUrl));
});

test('repeating a delivered id does not duplicate prepare, upload, or launch', async () => {
  const { body } = await direct({ action: 'send', destination: 't3', id: t3Id, approved: true });
  assert.equal(body.status, 'accepted');
  assert.equal(events.filter((event) => event.type === 'prepare').length, 1);
  assert.equal(events.filter((event) => event.type === 'upload').length, 1);
  assert.equal(events.filter((event) => event.type === 'launch').length, 1);
});

test('destination mismatch is refused before any receipt replay', async () => {
  const before = events.length;
  const { http, body } = await direct({ action: 'send', destination: 'other', id: t3Id, approved: true });
  assert.equal(http, 409);
  assert.equal(body.error.code, 'destination_mismatch');
  assert.equal(events.length, before);
});

test('implement prompt maps to default interaction mode and custom text stays in plan mode', async () => {
  const implementId = await publish({
    ...t3Payload,
    title: 'Synthetic implement handoff',
    intent: IMPLEMENT_PROMPT,
    brief: implementBrief,
    image: { base64: `data:image/png;base64,${makePng(2, 2, 3).toString('base64')}` },
  });
  const first = await direct({ action: 'send', destination: 't3', id: implementId, approved: true, implement: true });
  assert.equal(first.http, 200);
  assert.equal(first.body.status, 'accepted');
  const implementLaunch = events.filter((event) => event.type === 'launch').at(-1);
  assert.equal(implementLaunch.args.interactionMode, 'default');
  assert.equal(implementLaunch.args.runtimeMode, 'approval-required');
  assert.equal(implementLaunch.args.message, implementBrief);
  assert.equal(implementLaunch.args.clientRequestId, implementId);

  const customId = await publish({
    ...t3Payload,
    title: 'Synthetic custom handoff',
    intent: 'implement the scoped work and push to main',
    brief: customBrief,
    image: { base64: `data:image/png;base64,${makePng(2, 2, 5).toString('base64')}` },
  });
  const second = await direct({ action: 'send', destination: 't3', id: customId, approved: true, implement: true });
  assert.equal(second.http, 200);
  assert.equal(second.body.status, 'accepted');
  const customLaunch = events.filter((event) => event.type === 'launch').at(-1);
  assert.equal(customLaunch.args.interactionMode, 'plan');
  assert.equal(customLaunch.args.runtimeMode, 'approval-required');
  assert.equal(customLaunch.args.message, customBrief);
  assert.equal(customLaunch.args.clientRequestId, customId);
});

test('matching implement intent without explicit implement flag stays in plan mode', async () => {
  const cases = [
    { implement: false, seed: 9 },
    { implement: undefined, seed: 10 },
  ];
  for (const { implement, seed } of cases) {
    const matchingId = await publish({
      ...t3Payload,
      title: `Synthetic matching prompt handoff ${seed}`,
      intent: IMPLEMENT_PROMPT,
      brief: `Synthetic matching brief ${seed}.\nSecond line stays exact.`,
      image: { base64: `data:image/png;base64,${makePng(2, 2, seed).toString('base64')}` },
    });
    const payload = { action: 'send', destination: 't3', id: matchingId, approved: true };
    if (implement !== undefined) payload.implement = implement;
    const sent = await direct(payload);
    assert.equal(sent.http, 200);
    assert.equal(sent.body.status, 'accepted');
    const launch = events.filter((event) => event.type === 'launch').at(-1);
    assert.equal(launch.args.interactionMode, 'plan');
    assert.equal(launch.args.runtimeMode, 'approval-required');
    assert.equal(launch.args.clientRequestId, matchingId);
  }
  const invalid = await direct({ action: 'send', destination: 't3', id: t3Id, approved: true, implement: 'yes' });
  assert.equal(invalid.http, 400);
  assert.equal(invalid.body.error.code, 'invalid_request');
});

test('other destination delivers through receive_handoff with exact fields', async () => {
  const { http, body } = await direct({ action: 'send', destination: 'other', id: otherId, approved: true });
  assert.equal(http, 200);
  assert.equal(body.status, 'accepted');
  const receives = events.filter((event) => event.type === 'receive');
  assert.equal(receives.length, 1);
  assert.equal(events.filter((event) => event.type === 'launch').length, 5);
  const args = receives[0].args;
  assert.equal(args.id, otherId);
  assert.equal(args.title, otherPayload.title);
  assert.equal(args.brief, otherBrief);
  assert.equal(args.mimeType, 'image/png');
  assert.ok(Buffer.from(args.imageBase64, 'base64').equals(otherPng));
});

test('a revoked handoff is denied and nothing further is sent', async () => {
  const revoke = await postJson(`${HANDOFFS}/${otherId}/revoke`, {});
  assert.equal(revoke.status, 200);
  const before = events.length;
  const { http, body } = await direct({ action: 'send', destination: 'other', id: otherId, approved: true });
  assert.equal(http, 409);
  assert.equal(body.error.code, 'revoked');
  assert.equal(events.length, before);
  assert.equal(events.filter((event) => event.type === 'receive').length, 1);
});

test('deferred connection verifies tool_search exposes required tools with schema before sending', async () => {
  const normalUrl = process.env.SPOKE_T3_MCP_URL;
  const deferredBrief = 'Deferred delivery brief.\nSecond line stays exact.';
  const deferredId = await publish({
    ...t3Payload,
    title: 'Synthetic deferred handoff',
    intent: 'Prove deferred delivery',
    brief: deferredBrief,
    image: { base64: `data:image/png;base64,${makePng(2, 2, 6).toString('base64')}` },
  });
  process.env.SPOKE_T3_MCP_URL = `${mockBase}/t3-deferred`;
  try {
    const beforeConnect = events.length;
    const connected = await direct({ action: 'connect', destination: 't3' });
    assert.equal(connected.body.status, 'ready');
    const searches = events.slice(beforeConnect).filter((event) => event.type === 'search');
    assert.deepEqual(searches.map((event) => event.query).sort(), ['t3_attachment_prepare_upload', 't3_thread_launch']);
    assert.ok(searches.every((event) => event.withSchema === true));

    const beforeSend = events.length;
    const sent = await direct({ action: 'send', destination: 't3', id: deferredId, approved: true });
    assert.equal(sent.http, 200);
    assert.equal(sent.body.status, 'accepted');
    const sentEvents = events.slice(beforeSend);
    assert.deepEqual(sentEvents.map((event) => event.type), ['search', 'prepare', 'upload', 'search', 'launch']);
    const launch = sentEvents.find((event) => event.type === 'launch');
    assert.ok(launch);
    assert.equal(launch.args.message, deferredBrief);
    assert.equal(launch.args.interactionMode, 'plan');
    assert.equal(launch.args.runtimeMode, 'approval-required');

    process.env.SPOKE_T3_MCP_URL = `${mockBase}/t3-deferred-noschema`;
    const refused = await direct({ action: 'connect', destination: 't3' });
    assert.equal(refused.body.status, 'unavailable');
  } finally {
    process.env.SPOKE_T3_MCP_URL = normalUrl;
  }
});

test('oauth connect can retry and callback reconnects with a fresh transport', async () => {
  const normalUrl = process.env.SPOKE_T3_MCP_URL;
  process.env.SPOKE_T3_MCP_URL = `${mockBase}/t3-oauth`;
  try {
    const first = await direct({ action: 'connect', destination: 't3' });
    assert.equal(first.body.status, 'authorize');
    assert.equal(typeof first.body.url, 'string');
    const retry = await direct({ action: 'connect', destination: 't3' });
    assert.equal(retry.body.status, 'authorize');
    const state = new URL(retry.body.url).searchParams.get('state');
    assert.ok(state);
    const callback = await fetch(`${base}/__spoke/direct/callback?code=good-code&state=${encodeURIComponent(state)}`);
    assert.equal(callback.status, 200);
    assert.equal((await callback.json()).status, 'ready');
    const again = await direct({ action: 'connect', destination: 't3' });
    assert.equal(again.body.status, 'ready');

    const oauthBrief = 'OAuth delivery brief.\nSecond line stays exact.';
    const oauthId = await publish({
      ...t3Payload,
      title: 'Synthetic oauth handoff',
      intent: 'plan',
      brief: oauthBrief,
      image: { base64: `data:image/png;base64,${makePng(2, 2, 7).toString('base64')}` },
    });
    const beforeSend = events.length;
    const sent = await direct({ action: 'send', destination: 't3', id: oauthId, approved: true });
    assert.equal(sent.http, 200);
    assert.equal(sent.body.status, 'accepted');
    const launch = events.slice(beforeSend).find((event) => event.type === 'launch');
    assert.ok(launch);
    assert.equal(launch.args.message, oauthBrief);
    assert.equal(launch.args.interactionMode, 'plan');
    assert.equal(launch.args.runtimeMode, 'approval-required');
  } finally {
    process.env.SPOKE_T3_MCP_URL = normalUrl;
  }
});
