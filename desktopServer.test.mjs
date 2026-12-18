import assertStrict from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SERVER_MODULE = pathToFileURL(path.join(ROOT, 'desktop', 'server.mjs')).href;
const EXIT_PORT_IN_USE = 2;

const CHILD = `
import { createServer } from 'node:http';
import { attach } from ${JSON.stringify(SERVER_MODULE)};
const server = createServer((req, res) => {
  if (req.url.startsWith('/__spoke/direct/callback')) {
    res.writeHead(200);
    res.end('callback');
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ url: req.url, method: req.method, header: req.headers['x-spoke-desktop'] ?? null }));
});
server.on('upgrade', (req, socket) => {
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n\\r\\n');
  socket.end();
});
attach(server);
server.listen(Number(process.env.TEST_PORT ?? 0), '127.0.0.1', () => {
  if (process.send) process.send({ port: server.address().port });
});
`;

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spoke-server-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startChild(t, env = {}) {
  const dir = tempDir(t);
  const file = path.join(dir, 'child.mjs');
  writeFileSync(file, CHILD);
  const child = spawn(process.execPath, [file], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const messages = [];
  child.on('message', message => messages.push(message));
  while (messages.length < 2) {
    if (child.exitCode !== null) throw new Error(`child exited early with ${child.exitCode}`);
    await Promise.race([once(child, 'message'), once(child, 'exit')]);
  }
  const key = messages.find(message => typeof message.key === 'string')?.key;
  const port = messages.find(message => Number.isInteger(message.port))?.port;
  assertStrict.match(key, /^[a-f0-9]{64}$/);
  assertStrict.ok(port > 0);
  return { child, key, port, url: `http://127.0.0.1:${port}` };
}

function upgrade(port, headers = '') {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n${headers}\r\n`);
    });
    let data = '';
    socket.on('data', chunk => { data += chunk.toString('utf8'); });
    socket.on('close', () => resolve(data));
    socket.on('error', error => {
      if (error.code === 'ECONNRESET' || error.code === 'EPIPE') resolve(data);
      else reject(error);
    });
    setTimeout(() => { socket.destroy(); resolve(data); }, 2000).unref();
  });
}

test('desktop service rejects requests without the session key', async t => {
  const { url, key } = await startChild(t);
  const denied = await fetch(`${url}/__spoke/handoffs`);
  assertStrict.equal(denied.status, 403);
  assertStrict.equal(denied.headers.get('x-content-type-options'), 'nosniff');
  assertStrict.equal(await denied.text(), '');
  const wrong = await fetch(`${url}/__spoke/handoffs`, { headers: { 'x-spoke-desktop': '0'.repeat(64) } });
  assertStrict.equal(wrong.status, 403);
  const short = await fetch(`${url}/__spoke/handoffs`, { headers: { 'x-spoke-desktop': key.slice(0, 32) } });
  assertStrict.equal(short.status, 403);
  const allowed = await fetch(`${url}/__spoke/handoffs?x=1`, { headers: { 'x-spoke-desktop': key } });
  assertStrict.equal(allowed.status, 200);
  const body = await allowed.json();
  assertStrict.deepEqual(body, { url: '/__spoke/handoffs?x=1', method: 'GET', header: null });
});

test('desktop service keeps only the GET direct callback unauthenticated', async t => {
  const { url } = await startChild(t);
  const callback = await fetch(`${url}/__spoke/direct/callback?code=abc`);
  assertStrict.equal(callback.status, 200);
  assertStrict.equal(await callback.text(), 'callback');
  const post = await fetch(`${url}/__spoke/direct/callback?code=abc`, { method: 'POST' });
  assertStrict.equal(post.status, 403);
  const lookalike = await fetch(`${url}/__spoke/direct/callback/extra`);
  assertStrict.equal(lookalike.status, 403);
});

test('desktop service rejects unauthenticated upgrades and accepts keyed ones', async t => {
  const { port, key } = await startChild(t);
  const denied = await upgrade(port);
  assertStrict.equal(denied.includes('101'), false);
  const allowed = await upgrade(port, `x-spoke-desktop: ${key}\r\n`);
  assertStrict.ok(allowed.startsWith('HTTP/1.1 101'), allowed);
});

test('desktop service reports a busy port with a distinct exit code', async t => {
  const blocker = net.createServer();
  blocker.listen(0, '127.0.0.1');
  await once(blocker, 'listening');
  t.after(() => blocker.close());
  const dir = tempDir(t);
  const file = path.join(dir, 'child.mjs');
  writeFileSync(file, CHILD);
  const child = spawn(process.execPath, [file], {
    env: { ...process.env, TEST_PORT: String(blocker.address().port) },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  const [code, signal] = await once(child, 'exit');
  assertStrict.equal(signal, null);
  assertStrict.equal(code, EXIT_PORT_IN_USE);
});

test('desktop service refuses to attach without a Spoke parent', () => {
  const dir = tempDirForSync();
  const file = path.join(dir, 'standalone.mjs');
  writeFileSync(file, `
import { createServer } from 'node:http';
import { attach } from ${JSON.stringify(SERVER_MODULE)};
attach(createServer());
`);
  const result = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 10000 });
  assertStrict.notEqual(result.status, 0);
  assertStrict.match(result.stderr, /started by Spoke/);
  rmSync(dir, { recursive: true, force: true });
});

test('desktop service exits when the parent disconnects', async t => {
  const { child } = await startChild(t);
  const exited = once(child, 'exit');
  child.disconnect();
  const [code] = await exited;
  assertStrict.equal(code, 0);
});

function tempDirForSync() {
  return mkdtempSync(path.join(os.tmpdir(), 'spoke-server-'));
}
