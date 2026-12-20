import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

function textOf(result) {
  return (result.content ?? [])
    .filter((item) => item.type === 'text')
    .map((item) => item.text)
    .join('\n');
}

const boardPng = makePng(3, 2, 1);
const shotPng = makePng(6, 5, 7);
const otherShotPng = makePng(4, 3, 9);
const REF_ONE = 'a'.repeat(40);
const REF_TWO = 'b'.repeat(64);

let fixtureDir;
let storeDir;
let server;
let base;
let originHeader;
let mcp;
let firstId;
let secondId;
let humanCookie;

async function readHumanCookie() {
  const shell = await fetch(`${base}/`, { headers: { Accept: 'text/html' } });
  assert.equal(shell.status, 200);
  const setCookie = shell.headers.get('set-cookie') ?? '';
  const match = /(?:^|,\s*)spoke_human=([a-f0-9]{64})/.exec(setCookie);
  assert.ok(match, `app shell must hand the human cookie to the browser, got: ${setCookie}`);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  assert.match(setCookie, /Path=\/__spoke/);
  return `spoke_human=${match[1]}`;
}

function guardHeaders(overrides = {}) {
  const headers = { 'Content-Type': 'application/json', Origin: originHeader, 'x-spoke-handoff': '1', Cookie: humanCookie, ...overrides };
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) delete headers[key];
  }
  return headers;
}

async function publish(payload) {
  const response = await fetch(`${base}${API}`, { method: 'POST', headers: guardHeaders(), body: JSON.stringify(payload) });
  assert.equal(response.status, 201);
  return (await response.json()).handoff.id;
}

async function getJson(pathname) {
  const response = await fetch(`${base}${pathname}`);
  return { response, body: response.ok ? await response.json() : null };
}

async function verifyRequest(id, payload, overrides) {
  return fetch(`${base}${API}/${id}/verify`, {
    method: 'POST',
    headers: guardHeaders(overrides),
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}

before(async () => {
  fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), 'spoke-evidence-it-'));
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
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_PATH],
    env: { ...process.env, SPOKE_HANDOFF_DIR: storeDir },
    stderr: 'pipe',
  });
  mcp = new Client({ name: 'spoke-evidence-integration-test', version: '1.0.0' });
  await mcp.connect(transport);
  firstId = await publish({
    title: 'Synthetic evidence handoff',
    intent: 'Check implementation evidence',
    destination: 'codex',
    destinationLabel: 'Codex CLI',
    scope: 'selection',
    itemIds: ['item-a', 'item-b', 'item-c'],
    edgeIds: [],
    brief: 'Synthetic brief for evidence.',
    image: { base64: boardPng.toString('base64') },
  });
  secondId = await publish({
    title: 'Synthetic retention handoff',
    intent: 'Check evidence retention',
    destination: 'other',
    destinationLabel: 'Another assistant',
    scope: 'all',
    itemIds: ['item-x'],
    edgeIds: [],
    brief: 'Second synthetic brief.',
    image: { base64: boardPng.toString('base64') },
  });
});

after(async () => {
  await mcp?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  delete process.env.SPOKE_HANDOFF_DIR;
  if (fixtureDir) await fs.rm(fixtureDir, { recursive: true, force: true });
});

test('MCP tool list stays fixed while report_progress accepts optional evidence', async () => {
  const names = (await mcp.listTools()).tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ['get_board_image', 'get_handoff', 'list_handoffs', 'report_progress']);
  const before = await getJson(`${API}/${firstId}/evidence`);
  assert.equal(before.response.status, 200);
  assert.equal(before.response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(before.body, { ok: true, id: firstId, scope: ['item-a', 'item-b', 'item-c'], evidence: [], verifications: [] });
});

test('evidence is appended with scoped item detail, kept out of progress entries, and its screenshot is served intact', async () => {
  const evidence = {
    items: [
      {
        itemId: 'item-a',
        gitRefs: [REF_ONE, REF_TWO],
        changedFiles: ['src/parser.ts', 'tests/parser.test.ts'],
        tests: [{ name: 'parser rejects empty input', outcome: 'passed' }, { name: 'parser fuzz', outcome: 'skipped' }],
      },
      { itemId: 'item-b', gitRefs: [REF_ONE], changedFiles: ['docs/readme.md'], tests: [{ name: 'docs lint', outcome: 'failed' }], gap: 'Docs still describe the old flag.' },
    ],
    screenshot: { base64: `data:image/png;base64,${shotPng.toString('base64')}` },
  };
  const result = await mcp.callTool({
    name: 'report_progress',
    arguments: { id: firstId, status: 'in_progress', message: 'Parser wired, docs pending', itemIds: ['item-a', 'item-b'], evidence },
  });
  assert.notEqual(result.isError, true, textOf(result));

  const progress = await getJson(`${API}/${firstId}/progress`);
  assert.equal(progress.body.progress.length, 1);
  assert.deepEqual(Object.keys(progress.body.progress[0]).sort(), ['createdAt', 'itemIds', 'message', 'status']);

  const { body } = await getJson(`${API}/${firstId}/evidence`);
  assert.equal(body.id, firstId);
  assert.equal(body.evidence.length, 1);
  const [entry] = body.evidence;
  assert.equal(entry.seq, 1);
  assert.equal(new Date(entry.createdAt).toISOString(), entry.createdAt);
  assert.deepEqual(entry.itemIds, ['item-a', 'item-b']);
  assert.deepEqual(entry.items, [
    {
      itemId: 'item-a',
      gitRefs: [REF_ONE, REF_TWO],
      changedFiles: ['src/parser.ts', 'tests/parser.test.ts'],
      tests: [{ name: 'parser rejects empty input', outcome: 'passed' }, { name: 'parser fuzz', outcome: 'skipped' }],
    },
    {
      itemId: 'item-b',
      gitRefs: [REF_ONE],
      changedFiles: ['docs/readme.md'],
      tests: [{ name: 'docs lint', outcome: 'failed' }],
      gap: 'Docs still describe the old flag.',
    },
  ]);
  assert.deepEqual(entry.screenshot, { mimeType: 'image/png', bytes: shotPng.length, width: 6, height: 5, sha256: sha256(shotPng) });
  assert.deepEqual(body.verifications, []);

  const shot = await fetch(`${base}${API}/${firstId}/evidence/1/screenshot`);
  assert.equal(shot.status, 200);
  assert.equal(shot.headers.get('content-type'), 'image/png');
  assert.equal(shot.headers.get('cache-control'), 'no-store');
  assert.equal(shot.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(Buffer.from(await shot.arrayBuffer()).equals(shotPng));
  assert.equal((await fetch(`${base}${API}/${firstId}/evidence/1/screenshot`, { method: 'HEAD' })).status, 200);

  const progressOnly = await getJson(`${API}/${secondId}/evidence`);
  assert.deepEqual(progressOnly.body.evidence, []);
  const listed = await getJson(API);
  assert.equal(JSON.stringify(listed.body).includes('Docs still describe the old flag.'), false);
  const handoffText = textOf(await mcp.callTool({ name: 'get_handoff', arguments: { id: firstId } }));
  assert.equal(handoffText.includes('Docs still describe the old flag.'), false);
  const meta = await fs.readFile(path.join(storeDir, 'snapshots', firstId, 'meta.json'), 'utf8');
  assert.equal(JSON.parse(meta).revokedAt, null);
});

test('out-of-scope, malformed, or unsafe evidence is rejected without writing anything', async () => {
  const dir = path.join(storeDir, 'snapshots', firstId);
  const evidenceBefore = await fs.readFile(path.join(dir, 'evidence.json'));
  const progressBefore = await fs.readFile(path.join(dir, 'progress.json'));
  const baseArgs = { id: firstId, status: 'in_progress', message: 'Should not save' };
  const valid = { itemId: 'item-a', gitRefs: [REF_ONE] };
  const badEvidence = [
    { items: [] },
    { items: [{ ...valid, itemId: 'item-x' }] },
    { items: [valid, { itemId: 'item-a' }] },
    { items: [{ ...valid, gitRefs: ['HEAD~1'] }] },
    { items: [{ ...valid, gitRefs: ['ABCDEF'.repeat(7).slice(0, 40)] }] },
    { items: [{ ...valid, changedFiles: ['../outside.ts'] }] },
    { items: [{ ...valid, changedFiles: ['/etc/passwd'] }] },
    { items: [{ ...valid, changedFiles: ['C:/Windows/system.ini'] }] },
    { items: [{ ...valid, changedFiles: ['src\\parser.ts'] }] },
    { items: [{ ...valid, changedFiles: ['src/./parser.ts'] }] },
    { items: [{ ...valid, changedFiles: ['src/'] }] },
    { items: [{ ...valid, tests: [{ name: 'suite', outcome: 'maybe' }] }] },
    { items: [{ ...valid, tests: [{ name: 'x'.repeat(201), outcome: 'passed' }] }] },
    { items: [{ ...valid, gap: 'line one\nline two' }] },
    { items: [{ ...valid, gap: 'g'.repeat(301) }] },
    { items: [valid], screenshot: { base64: Buffer.from('not a png, synthetic bytes only').toString('base64') } },
    { items: [valid], screenshot: { base64: `data:image/jpeg;base64,${shotPng.toString('base64')}` } },
    { items: [valid], command: 'git log' },
    { items: [valid], screenshot: { base64: shotPng.toString('base64'), path: 'C:/secret.png' } },
  ];
  for (const evidence of badEvidence) {
    const result = await mcp.callTool({ name: 'report_progress', arguments: { ...baseArgs, itemIds: ['item-a'], evidence } });
    assert.equal(result.isError, true, JSON.stringify(evidence).slice(0, 120));
  }
  const direct = await mcp.callTool({ name: 'report_progress', arguments: { ...baseArgs, evidence: { items: [{ ...valid, itemId: 'item-x' }] } } });
  assert.equal(direct.isError, true);
  assert.ok((await fs.readFile(path.join(dir, 'evidence.json'))).equals(evidenceBefore));
  assert.ok((await fs.readFile(path.join(dir, 'progress.json'))).equals(progressBefore));
  assert.equal((await getJson(`${API}/${firstId}/evidence`)).body.evidence.length, 1);
});

test('a stored screenshot that no longer matches its recorded digest is withheld', async () => {
  const file = path.join(storeDir, 'snapshots', firstId, 'evidence-1.png');
  const original = await fs.readFile(file);
  const tampered = Buffer.from(original);
  tampered[tampered.length - 1] ^= 0xff;
  await fs.writeFile(file, tampered);
  try {
    const response = await fetch(`${base}${API}/${firstId}/evidence/1/screenshot`);
    assert.equal(response.status, 500);
    assert.equal((await response.json()).error.code, 'evidence_integrity');
  } finally {
    await fs.writeFile(file, original);
  }
  assert.ok(Buffer.from(await (await fetch(`${base}${API}/${firstId}/evidence/1/screenshot`)).arrayBuffer()).equals(shotPng));
  assert.equal((await fetch(`${base}${API}/${firstId}/evidence/9/screenshot`)).status, 404);
});

test('only the guarded human endpoint records verification, separate from agent evidence', async () => {
  const noCookie = await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' }, { Cookie: undefined });
  assert.equal(noCookie.status, 403);
  const forgedCookie = await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' }, { Cookie: `spoke_human=${'0'.repeat(64)}` });
  assert.equal(forgedCookie.status, 403);
  const shortCookie = await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' }, { Cookie: 'spoke_human=abc' });
  assert.equal(shortCookie.status, 403);
  const noOrigin = await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' }, { Origin: undefined });
  assert.equal(noOrigin.status, 403);
  const foreign = await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' }, { Origin: 'http://evil.example' });
  assert.equal(foreign.status, 403);
  const noHeader = await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' }, { 'x-spoke-handoff': undefined });
  assert.equal(noHeader.status, 403);
  const wrongType = await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' }, { 'Content-Type': 'text/plain' });
  assert.equal(wrongType.status, 403);
  const getAttempt = await fetch(`${base}${API}/${firstId}/verify`);
  assert.equal(getAttempt.status, 405);
  const evidencePost = await fetch(`${base}${API}/${firstId}/evidence`, { method: 'POST', headers: guardHeaders(), body: '{}' });
  assert.equal(evidencePost.status, 405);

  for (const body of [
    { itemIds: [], verdict: 'verified' },
    { itemIds: ['item-x'], verdict: 'verified' },
    { itemIds: ['item-a', 'item-a'], verdict: 'verified' },
    { itemIds: ['item-a'], verdict: 'approved' },
    { itemIds: ['item-a'], verdict: 'verified', note: 'n'.repeat(301) },
    { itemIds: ['item-a'], verdict: 'verified', createdAt: 'spoofed' },
  ]) {
    const response = await verifyRequest(firstId, body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).error.code, 'invalid_request');
  }
  assert.equal((await verifyRequest(firstId, '{not json')).status, 400);
  assert.equal((await verifyRequest(`h_${'0'.repeat(32)}`, { itemIds: ['item-a'], verdict: 'verified' })).status, 404);
  assert.deepEqual((await getJson(`${API}/${firstId}/evidence`)).body.verifications, []);

  const evidenceBefore = await fs.readFile(path.join(storeDir, 'snapshots', firstId, 'evidence.json'));
  const verified = await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified', note: 'Checked locally' });
  assert.equal(verified.status, 200);
  const verifiedBody = await verified.json();
  assert.equal(verifiedBody.ok, true);
  assert.equal(verifiedBody.id, firstId);
  assert.deepEqual(Object.keys(verifiedBody.verification).sort(), ['createdAt', 'itemIds', 'note', 'verdict']);
  assert.equal(verifiedBody.verification.verdict, 'verified');

  const rejected = await verifyRequest(firstId, { itemIds: ['item-b'], verdict: 'rejected' });
  assert.equal(rejected.status, 200);

  const { body } = await getJson(`${API}/${firstId}/evidence`);
  assert.deepEqual(body.verifications.map((record) => [record.itemIds, record.verdict, record.note ?? null]), [
    [['item-a'], 'verified', 'Checked locally'],
    [['item-b'], 'rejected', null],
  ]);
  assert.ok((await fs.readFile(path.join(storeDir, 'snapshots', firstId, 'evidence.json'))).equals(evidenceBefore));
  assert.equal((await getJson(`${API}/${firstId}/evidence`)).body.evidence[0].items[1].gap, 'Docs still describe the old flag.');

  const moreEvidence = await mcp.callTool({
    name: 'report_progress',
    arguments: { id: firstId, status: 'completed', message: 'Docs updated', itemIds: ['item-b'], evidence: { items: [{ itemId: 'item-b', gitRefs: [REF_TWO] }] } },
  });
  assert.notEqual(moreEvidence.isError, true);
  const after = (await getJson(`${API}/${firstId}/evidence`)).body;
  assert.deepEqual(after.evidence.map((entry) => entry.seq), [1, 2]);
  assert.equal(after.evidence[1].screenshot, null);
  assert.equal(after.verifications.length, 2);

  const verificationFile = path.join(storeDir, 'snapshots', firstId, 'verification.json');
  const original = await fs.readFile(verificationFile);
  const changed = JSON.parse(original);
  changed.verifications[0].itemIds = ['item-x'];
  await fs.writeFile(verificationFile, JSON.stringify(changed));
  try {
    assert.equal((await getJson(`${API}/${firstId}/evidence`)).response.status, 500);
    assert.equal((await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' })).status, 500);
  } finally {
    await fs.writeFile(verificationFile, original);
  }
  assert.equal((await getJson(`${API}/${firstId}/evidence`)).body.verifications.length, 2);
});

test('evidence retention keeps the latest 25 reports and removes dropped screenshots', async () => {
  for (let index = 1; index <= 26; index += 1) {
    const result = await mcp.callTool({
      name: 'report_progress',
      arguments: {
        id: secondId,
        status: 'in_progress',
        message: `Retention step ${index}`,
        itemIds: ['item-x'],
        evidence: { items: [{ itemId: 'item-x', tests: [{ name: `suite ${index}`, outcome: 'passed' }] }], screenshot: { base64: otherShotPng.toString('base64') } },
      },
    });
    assert.notEqual(result.isError, true, textOf(result));
  }
  const { body } = await getJson(`${API}/${secondId}/evidence`);
  assert.equal(body.evidence.length, 25);
  assert.equal(body.evidence[0].seq, 2);
  assert.equal(body.evidence.at(-1).seq, 26);
  const dir = path.join(storeDir, 'snapshots', secondId);
  const shots = (await fs.readdir(dir)).filter((name) => /^evidence-\d+\.png$/.test(name)).sort((a, b) => Number(a.split('-')[1].split('.')[0]) - Number(b.split('-')[1].split('.')[0]));
  assert.equal(shots.length, 25);
  assert.equal(shots[0], 'evidence-2.png');
  assert.equal((await fetch(`${base}${API}/${secondId}/evidence/1/screenshot`)).status, 404);
  assert.equal((await fetch(`${base}${API}/${secondId}/evidence/2/screenshot`)).status, 200);
});

test('publish, verify, and revoke reject requests without the browser human cookie', async () => {
  const publishPayload = {
    title: 'Forged handoff',
    intent: 'Should never be published',
    destination: 'other',
    destinationLabel: 'Another assistant',
    scope: 'all',
    itemIds: ['item-a'],
    edgeIds: [],
    brief: 'Forged brief.',
    image: { base64: boardPng.toString('base64') },
  };
  const forgedPublish = await fetch(`${base}${API}`, { method: 'POST', headers: guardHeaders({ Cookie: undefined }), body: JSON.stringify(publishPayload) });
  assert.equal(forgedPublish.status, 403);
  assert.equal((await forgedPublish.json()).error.code, 'forbidden');
  const forgedVerify = await verifyRequest(secondId, { itemIds: ['item-x'], verdict: 'verified' }, { Cookie: undefined });
  assert.equal(forgedVerify.status, 403);
  const forgedRevoke = await fetch(`${base}${API}/${secondId}/revoke`, { method: 'POST', headers: guardHeaders({ Cookie: undefined }), body: '{}' });
  assert.equal(forgedRevoke.status, 403);
  // Agent-accessible reads and MCP writes keep working without the cookie.
  assert.equal((await getJson(`${API}/${secondId}/evidence`)).response.status, 200);
  assert.equal((await getJson(`${API}/${secondId}/progress`)).response.status, 200);
  assert.equal((await getJson(`${API}/${secondId}/evidence`)).body.verifications.length, 0);
  const stillActive = await mcp.callTool({ name: 'report_progress', arguments: { id: secondId, status: 'in_progress', message: 'Still agent-writable' } });
  assert.notEqual(stillActive.isError, true, textOf(stillActive));
  const listed = (await getJson(API)).body.handoffs;
  assert.equal(listed.some((handoff) => handoff.title === 'Forged handoff'), false);
  assert.equal(listed.find((handoff) => handoff.id === secondId).revokedAt, null);
});

test('a stale progress lock left by a killed writer is reclaimed', async () => {
  const dir = path.join(storeDir, 'snapshots', secondId);
  const lock = path.join(dir, 'progress.json.lock');
  // A lock owned by a process that has already exited is stale immediately.
  const dead = spawnSync(process.execPath, ['-e', '']);
  assert.ok(Number.isInteger(dead.pid) && dead.pid > 0);
  await fs.mkdir(lock);
  await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: dead.pid, createdAt: new Date().toISOString() }));
  const afterDeadOwner = await mcp.callTool({ name: 'report_progress', arguments: { id: secondId, status: 'in_progress', message: 'After dead owner' } });
  assert.notEqual(afterDeadOwner.isError, true, textOf(afterDeadOwner));
  assert.equal(await fs.stat(lock).then(() => true, () => false), false);

  // A lock with no owner file (killed between mkdir and write) is stale once it is old enough.
  await fs.mkdir(lock);
  const old = new Date(Date.now() - 60_000);
  await fs.utimes(lock, old, old);
  const afterOldLock = await mcp.callTool({ name: 'report_progress', arguments: { id: secondId, status: 'in_progress', message: 'After old lock' } });
  assert.notEqual(afterOldLock.isError, true, textOf(afterOldLock));
  assert.equal(await fs.stat(lock).then(() => true, () => false), false);

  // A fresh lock held by a live process is respected rather than stolen.
  await fs.mkdir(lock);
  await fs.writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
  try {
    const busy = await mcp.callTool({ name: 'report_progress', arguments: { id: secondId, status: 'in_progress', message: 'Blocked by live lock' } });
    assert.equal(busy.isError, true);
    assert.equal(await fs.stat(lock).then(() => true, () => false), true);
  } finally {
    await fs.rm(lock, { recursive: true, force: true });
  }
  const { progress } = (await getJson(`${API}/${secondId}/progress`)).body;
  const messages = progress.map((update) => update.message);
  assert.ok(messages.includes('After dead owner'));
  assert.ok(messages.includes('After old lock'));
  assert.equal(messages.includes('Blocked by live lock'), false);
});

test('revocation closes evidence, screenshots, verification, and MCP evidence writes together', async () => {
  const unguardedRevoke = await fetch(`${base}${API}/${firstId}/revoke`, { method: 'POST', headers: guardHeaders({ Cookie: undefined }), body: '{}' });
  assert.equal(unguardedRevoke.status, 403);
  const revoke = await fetch(`${base}${API}/${firstId}/revoke`, { method: 'POST', headers: guardHeaders(), body: '{}' });
  assert.equal(revoke.status, 200);
  assert.equal((await getJson(`${API}/${firstId}/evidence`)).response.status, 404);
  assert.equal((await fetch(`${base}${API}/${firstId}/evidence/1/screenshot`)).status, 404);
  assert.equal((await verifyRequest(firstId, { itemIds: ['item-a'], verdict: 'verified' })).status, 404);
  const denied = await mcp.callTool({
    name: 'report_progress',
    arguments: { id: firstId, status: 'completed', message: 'Late', itemIds: ['item-a'], evidence: { items: [{ itemId: 'item-a', gitRefs: [REF_ONE] }] } },
  });
  assert.equal(denied.isError, true);
  assert.equal((await getJson(`${API}/${secondId}/evidence`)).response.status, 200);
  assert.equal((await verifyRequest(secondId, { itemIds: ['item-x'], verdict: 'verified' })).status, 200);
});
