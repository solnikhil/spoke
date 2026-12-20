import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer } from 'vite';

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const MCP_PATH = path.join(PROJECT_ROOT, 'mcp.mjs');
const API = '/__spoke/handoffs';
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
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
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

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function dataUrl(png) {
  return `data:image/png;base64,${png.toString('base64')}`;
}

function textOf(result) {
  return (result.content ?? [])
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
}

function betweenBrief(text) {
  const start = '--- BEGIN APPROVED BRIEF ---\n';
  const end = '\n--- END APPROVED BRIEF ---';
  const from = text.indexOf(start);
  const to = text.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to >= 0, 'brief markers must be present');
  return text.slice(from + start.length, to);
}

let fixtureDir;
let storeDir;
let server;
let base;
let originHeader;
let mcp;
let humanCookie;

async function readHumanCookie() {
  const shell = await fetch(`${base}/`, { headers: { Accept: 'text/html' } });
  assert.equal(shell.status, 200);
  const setCookie = shell.headers.get('set-cookie') ?? '';
  const match = /(?:^|,\s*)spoke_human=([a-f0-9]{64})/.exec(setCookie);
  assert.ok(match, 'the app shell must set the human-only cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  return `spoke_human=${match[1]}`;
}

async function startMcp() {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_PATH],
    env: { ...process.env, SPOKE_HANDOFF_DIR: storeDir },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'spoke-handoff-integration-test', version: '1.0.0' });
  await client.connect(transport);
  return client;
}

async function callTool(client, name, args = {}) {
  return client.callTool({ name, arguments: args });
}

function publishRequest(payload, headerOverrides = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Origin: originHeader,
    'x-spoke-handoff': '1',
    Cookie: humanCookie,
    ...headerOverrides,
  };
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) delete headers[key];
  }
  return fetch(`${base}${API}`, {
    method: 'POST',
    headers,
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

function revokeRequest(id, headerOverrides = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Origin: originHeader,
    'x-spoke-handoff': '1',
    Cookie: humanCookie,
    ...headerOverrides,
  };
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) delete headers[key];
  }
  return fetch(`${base}${API}/${id}/revoke`, { method: 'POST', headers, body: '{}' });
}

async function getService() {
  const response = await fetch(`${base}${API}`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  return response.json();
}

const firstPng = makePng(3, 2, 1);
const secondPng = makePng(4, 4, 2);
const firstBrief = [
  'Synthetic brief for the local integration test.',
  '',
  'Line two keeps leading spacing:   four spaces.',
  'Unicode marker: Ω ✓ — keep this exact.',
  '  trailing spaces stay too  ',
].join('\n');
const secondBrief = 'Second synthetic brief.\nOnly the second handoff should stay retrievable.';

const firstPayload = {
  title: 'Synthetic first handoff',
  intent: 'Verify text and image retrieval',
  destination: 'codex',
  destinationLabel: 'Codex CLI',
  scope: 'selection',
  itemIds: ['item-a', 'item-b', 'item-c'],
  edgeIds: ['edge-1', 'edge-2'],
  brief: firstBrief,
  image: { base64: dataUrl(firstPng) },
};

const secondPayload = {
  title: 'Synthetic second handoff',
  intent: 'Stay available after the first is revoked',
  destination: 'other',
  destinationLabel: 'Another assistant',
  scope: 'all',
  itemIds: ['item-x'],
  edgeIds: [],
  brief: secondBrief,
  image: { base64: secondPng.toString('base64') },
};

let firstId;
let secondId;

before(async () => {
  fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spoke-handoff-it-'));
  storeDir = path.join(fixtureDir, 'store');
  process.env.SPOKE_HANDOFF_DIR = storeDir;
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
  originHeader = base;
  humanCookie = await readHumanCookie();
  mcp = await startMcp();
});

after(async () => {
  await mcp?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  delete process.env.SPOKE_HANDOFF_DIR;
  if (fixtureDir) await fs.rm(fixtureDir, { recursive: true, force: true });
});

test('service starts empty on an ephemeral loopback port and exposes the MCP launch command', async () => {
  const service = await getService();
  assert.equal(service.ok, true);
  assert.equal(service.service, 'available');
  assert.deepEqual(service.handoffs, []);
  assert.equal(service.mcp.transport, 'stdio');
  assert.equal(service.mcp.command, process.execPath);
  assert.deepEqual(service.mcp.args, [MCP_PATH]);
  assert.equal(service.mcp.env.SPOKE_HANDOFF_DIR, path.resolve(storeDir));

  const tools = await mcp.listTools();
  const names = tools.tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ['get_board_image', 'get_handoff', 'list_handoffs', 'report_progress']);
  const listed = await callTool(mcp, 'list_handoffs');
  assert.notEqual(listed.isError, true);
  assert.match(textOf(listed), /No approved Spoke snapshots are available/);
});

test('local endpoints reject unguarded or malformed publishes without writing to the store', async () => {
  const noCookie = await publishRequest(firstPayload, { Cookie: undefined });
  assert.equal(noCookie.status, 403);
  assert.equal((await noCookie.json()).error.code, 'forbidden');

  const forgedCookie = await publishRequest(firstPayload, { Cookie: `spoke_human=${'a'.repeat(64)}` });
  assert.equal(forgedCookie.status, 403);

  const noOrigin = await publishRequest(firstPayload, { Origin: undefined });
  assert.equal(noOrigin.status, 403);
  assert.equal((await noOrigin.json()).error.code, 'forbidden');

  const foreignOrigin = await publishRequest(firstPayload, { Origin: 'http://evil.example' });
  assert.equal(foreignOrigin.status, 403);

  const missingHeader = await publishRequest(firstPayload, { 'x-spoke-handoff': undefined });
  assert.equal(missingHeader.status, 403);

  const wrongType = await publishRequest(firstPayload, { 'Content-Type': 'text/plain' });
  assert.equal(wrongType.status, 403);

  const notPng = await publishRequest({ ...firstPayload, image: { base64: Buffer.from('not a png at all, just synthetic bytes').toString('base64') } });
  assert.equal(notPng.status, 400);
  assert.equal((await notPng.json()).error.code, 'invalid_image');

  const badDestination = await publishRequest({ ...firstPayload, destination: 'unknown-tool' });
  assert.equal(badDestination.status, 400);

  const invalidJson = await publishRequest('{not json');
  assert.equal(invalidJson.status, 400);
  assert.equal((await invalidJson.json()).error.code, 'invalid_json');

  const service = await getService();
  assert.deepEqual(service.handoffs, []);
  const entries = await fs.readdir(path.join(storeDir, 'snapshots')).catch(() => []);
  assert.deepEqual(entries, []);
});

test('publishing stores both synthetic handoffs in the isolated temporary store', async () => {
  const first = await publishRequest(firstPayload);
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.ok, true);
  assert.match(firstBody.handoff.id, /^h_[a-f0-9]{32}$/);
  assert.equal(firstBody.handoff.revokedAt, null);
  assert.equal(firstBody.handoff.itemCount, 3);
  assert.equal(firstBody.handoff.edgeCount, 2);
  assert.equal(firstBody.handoff.image.sha256, sha256(firstPng));
  assert.equal(firstBody.handoff.image.bytes, firstPng.length);
  assert.equal(firstBody.handoff.image.width, 3);
  assert.equal(firstBody.handoff.image.height, 2);
  firstId = firstBody.handoff.id;

  await new Promise((resolve) => setTimeout(resolve, 15));

  const second = await publishRequest(secondPayload);
  assert.equal(second.status, 201);
  const secondBody = await second.json();
  secondId = secondBody.handoff.id;
  assert.notEqual(firstId, secondId);
  assert.equal(secondBody.handoff.image.sha256, sha256(secondPng));
  assert.equal(secondBody.handoff.image.width, 4);
  assert.equal(secondBody.handoff.image.height, 4);

  const service = await getService();
  assert.deepEqual(service.handoffs.map((handoff) => handoff.id), [secondId, firstId]);
  assert.ok(service.handoffs.every((handoff) => handoff.revokedAt === null));

  const storedDirs = (await fs.readdir(path.join(storeDir, 'snapshots'))).sort();
  assert.deepEqual(storedDirs, [firstId, secondId].sort());
  const storedPng = await fs.readFile(path.join(storeDir, 'snapshots', firstId, 'board.png'));
  assert.ok(storedPng.equals(firstPng));
  const storedMeta = JSON.parse(await fs.readFile(path.join(storeDir, 'snapshots', firstId, 'meta.json'), 'utf8'));
  assert.equal(storedMeta.brief, firstBrief);
  assert.equal(storedMeta.approved, true);
  assert.equal(storedMeta.revokedAt, null);
});

test('MCP retrieval returns text and image byte-for-byte matching the published package', async () => {
  const listed = await callTool(mcp, 'list_handoffs');
  assert.notEqual(listed.isError, true);
  const listedText = textOf(listed);
  assert.match(listedText, /Approved Spoke handoffs \(2\)/);
  assert.ok(listedText.includes(firstId));
  assert.ok(listedText.includes(secondId));
  assert.ok(listedText.includes('Synthetic first handoff'));
  assert.ok(listedText.includes('Synthetic second handoff'));

  for (const fixture of [
    { id: firstId, payload: firstPayload, png: firstPng, width: 3, height: 2 },
    { id: secondId, payload: secondPayload, png: secondPng, width: 4, height: 4 },
  ]) {
    const textResult = await callTool(mcp, 'get_handoff', { id: fixture.id });
    assert.notEqual(textResult.isError, true);
    assert.deepEqual(textResult.content.map((item) => item.type), ['text']);
    const text = textOf(textResult);
    assert.equal(betweenBrief(text), fixture.payload.brief);
    assert.ok(text.includes(`Spoke handoff ${fixture.id}`));
    assert.ok(text.includes(`Title: ${fixture.payload.title}`));
    assert.ok(text.includes(`Task: ${fixture.payload.intent}`));
    assert.ok(text.includes(`Destination guidance: ${fixture.payload.destinationLabel}`));
    assert.ok(text.includes(`Scope: ${fixture.payload.scope}`));
    assert.ok(text.includes(`sha256 ${sha256(fixture.png)}`));
    assert.ok(text.includes(`Image: ${fixture.width}×${fixture.height} PNG · ${fixture.png.length} bytes`));

    const imageResult = await callTool(mcp, 'get_board_image', { id: fixture.id });
    assert.notEqual(imageResult.isError, true);
    const textPart = imageResult.content.find((item) => item.type === 'text');
    const imagePart = imageResult.content.find((item) => item.type === 'image');
    assert.ok(textPart && imagePart);
    assert.equal(imagePart.mimeType, 'image/png');
    const returned = Buffer.from(imagePart.data, 'base64');
    assert.ok(returned.equals(fixture.png));
    assert.equal(sha256(returned), sha256(fixture.png));
    assert.equal(returned.readUInt32BE(16), fixture.width);
    assert.equal(returned.readUInt32BE(20), fixture.height);
    assert.ok(textPart.text.includes(fixture.id));
    assert.ok(textPart.text.includes(fixture.payload.title));
  }

  const unknown = await callTool(mcp, 'get_handoff', { id: `h_${'0'.repeat(32)}` });
  assert.equal(unknown.isError, true);
  assert.match(textOf(unknown), /No available approved Spoke snapshot matches/);
  const unknownImage = await callTool(mcp, 'get_board_image', { id: `h_${'0'.repeat(32)}` });
  assert.equal(unknownImage.isError, true);
  assert.equal(unknownImage.content.some((item) => item.type === 'image'), false);
});

function progressRequest(id, options) {
  return fetch(`${base}${API}/${id}/progress`, options);
}

test('only MCP can append progress for active snapshot items; histories stay separate and local', async () => {
  const initial = await progressRequest(firstId);
  assert.equal(initial.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await initial.json(), { ok: true, id: firstId, progress: [] });
  assert.equal((await progressRequest(firstId, { headers: { Origin: 'https://example.com' } })).status, 403);
  const headers = { Origin: base, 'x-spoke-handoff': '1', 'Content-Type': 'application/json' };
  assert.equal((await progressRequest(firstId, { method: 'POST', headers })).status, 405);
  const args = { id: firstId, status: 'started', message: 'Working on the parser', itemIds: ['item-a'] };
  for (const invalid of [
    { id: '../draft' }, { id: `h_${'0'.repeat(32)}` }, { status: 'yes' }, { itemIds: ['item-x'] },
    { itemIds: ['item-a', 'item-a'] }, { message: ' ' }, { message: 'x'.repeat(501) },
    { message: 'a\u0000b' }, { createdAt: 'spoofed' },
  ]) {
    const result = await callTool(mcp, 'report_progress', { ...args, ...invalid });
    assert.equal(result.isError, true, JSON.stringify(invalid));
  }
  assert.deepEqual((await (await progressRequest(firstId)).json()).progress, []);
  const dir = path.join(storeDir, 'snapshots', firstId);
  const meta = await fs.readFile(path.join(dir, 'meta.json'));
  assert.notEqual((await callTool(mcp, 'report_progress', args)).isError, true);
  const peer = await startMcp();
  try {
    const updates = await Promise.all([peer, mcp].map((client, index) =>
      callTool(client, 'report_progress', { id: firstId, status: 'in_progress', message: `Task ${index}` }),
    ));
    assert.ok(updates.every(update => !update.isError));
  } finally {
    await peer.close();
  }
  const { progress } = await (await progressRequest(firstId)).json();
  const { createdAt } = progress[0];
  assert.equal(new Date(createdAt).toISOString(), createdAt);
  assert.deepEqual(progress[0], { createdAt, status: args.status, message: args.message, itemIds: args.itemIds });
  assert.deepEqual(progress.slice(1).map(update => update.message).sort(), ['Task 0', 'Task 1']);
  assert.deepEqual((await (await progressRequest(secondId)).json()).progress, []);
  assert.deepEqual(await fs.readFile(path.join(dir, 'meta.json')), meta);
  assert.equal(JSON.stringify(await getService()).includes(args.message), false);
  assert.equal(textOf(await callTool(mcp, 'get_handoff', { id: firstId })).includes(args.message), false);
  const file = path.join(dir, 'progress.json');
  const original = await fs.readFile(file);
  const changed = JSON.parse(original);
  changed.progress[0].itemIds = ['item-x'];
  await fs.writeFile(file, JSON.stringify(changed));
  try {
    const denied = await progressRequest(firstId);
    assert.equal(denied.status, 500);
    assert.equal((await denied.text()).includes(args.message), false);
    assert.equal((await callTool(mcp, 'report_progress', args)).isError, true);
  } finally {
    await fs.writeFile(file, original);
  }
});

test('revocation removes MCP access to the revoked handoff while the other stays retrievable', async () => {
  const noCookie = await revokeRequest(firstId, { Cookie: undefined });
  assert.equal(noCookie.status, 403);
  const unguarded = await revokeRequest(firstId, { Origin: undefined });
  assert.equal(unguarded.status, 403);
  const missingHeader = await revokeRequest(firstId, { 'x-spoke-handoff': undefined });
  assert.equal(missingHeader.status, 403);

  const revoked = await revokeRequest(firstId);
  assert.equal(revoked.status, 200);
  const revokedBody = await revoked.json();
  assert.equal(revokedBody.ok, true);
  assert.equal(revokedBody.handoff.id, firstId);
  assert.equal(typeof revokedBody.handoff.revokedAt, 'string');
  const revokedAt = revokedBody.handoff.revokedAt;
  assert.equal((await progressRequest(firstId)).status, 404);
  const deniedReport = await callTool(mcp, 'report_progress', { id: firstId, status: 'completed', message: 'Done' });
  assert.equal(deniedReport.isError, true);

  const again = await revokeRequest(firstId);
  assert.equal(again.status, 200);
  assert.equal((await again.json()).handoff.revokedAt, revokedAt);

  const missing = await revokeRequest(`h_${'f'.repeat(32)}`);
  assert.equal(missing.status, 404);

  const service = await getService();
  const byId = new Map(service.handoffs.map((handoff) => [handoff.id, handoff]));
  assert.equal(byId.get(firstId).revokedAt, revokedAt);
  assert.equal(byId.get(secondId).revokedAt, null);

  const listed = await callTool(mcp, 'list_handoffs');
  assert.notEqual(listed.isError, true);
  const listedText = textOf(listed);
  assert.match(listedText, /Approved Spoke handoffs \(1\)/);
  assert.equal(listedText.includes(firstId), false);
  assert.ok(listedText.includes(secondId));

  for (const name of ['get_handoff', 'get_board_image']) {
    const denied = await callTool(mcp, name, { id: firstId });
    assert.equal(denied.isError, true);
    const text = textOf(denied);
    assert.match(text, /No available approved Spoke snapshot matches/);
    assert.match(text, /revoked/);
    assert.equal(text.includes('Synthetic brief for the local integration test'), false);
    assert.equal(denied.content.some((item) => item.type === 'image'), false);
  }

  const stillThere = await callTool(mcp, 'get_handoff', { id: secondId });
  assert.notEqual(stillThere.isError, true);
  assert.equal(betweenBrief(textOf(stillThere)), secondBrief);
  const stillImage = await callTool(mcp, 'get_board_image', { id: secondId });
  assert.notEqual(stillImage.isError, true);
  const imagePart = stillImage.content.find((item) => item.type === 'image');
  assert.ok(imagePart && Buffer.from(imagePart.data, 'base64').equals(secondPng));

  const fresh = await startMcp();
  try {
    const freshList = textOf(await callTool(fresh, 'list_handoffs'));
    assert.equal(freshList.includes(firstId), false);
    assert.ok(freshList.includes(secondId));
    const freshText = await callTool(fresh, 'get_handoff', { id: firstId });
    assert.equal(freshText.isError, true);
    assert.equal(freshText.content.some((item) => item.type === 'image'), false);
    const freshImage = await callTool(fresh, 'get_board_image', { id: firstId });
    assert.equal(freshImage.isError, true);
    assert.equal(freshImage.content.some((item) => item.type === 'image'), false);
    const freshSecond = await callTool(fresh, 'get_board_image', { id: secondId });
    assert.notEqual(freshSecond.isError, true);
    assert.ok(Buffer.from(freshSecond.content.find((item) => item.type === 'image').data, 'base64').equals(secondPng));
  } finally {
    await fresh.close();
  }
});

test('MCP refuses to serve a stored image that no longer matches the approved digest', async () => {
  const tampered = Buffer.from(secondPng);
  tampered[tampered.length - 1] ^= 0xff;
  await fs.writeFile(path.join(storeDir, 'snapshots', secondId, 'board.png'), tampered);
  try {
    const result = await callTool(mcp, 'get_board_image', { id: secondId });
    assert.equal(result.isError, true);
    assert.match(textOf(result), /failed its integrity check/);
    assert.equal(result.content.some((item) => item.type === 'image'), false);
  } finally {
    await fs.writeFile(path.join(storeDir, 'snapshots', secondId, 'board.png'), secondPng);
  }
  const restored = await callTool(mcp, 'get_board_image', { id: secondId });
  assert.notEqual(restored.isError, true);
  assert.ok(Buffer.from(restored.content.find((item) => item.type === 'image').data, 'base64').equals(secondPng));
});
