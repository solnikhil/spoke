import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { speechPlugin } from './speechServer.ts';

const FRAME_BYTES = 2560;

interface Rig {
  port: number;
  upstreams: WebSocket[];
  close: () => Promise<void>;
}

const rigs: Rig[] = [];
after(async () => {
  for (const rig of rigs) await rig.close();
});

async function startRelay(mode: 'deepgram' | 'gemini'): Promise<Rig> {
  const upstreams: WebSocket[] = [];
  const upstreamServer = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => upstreamServer.once('listening', () => resolve()));
  const upstreamPort = (upstreamServer.address() as AddressInfo).port;
  upstreamServer.on('connection', (socket) => {
    upstreams.push(socket);
    socket.on('error', () => undefined);
    // Never read from the socket so the relay's upstream buffer backs up.
    socket.pause();
    if (mode === 'gemini') socket.send(JSON.stringify({ setupComplete: {} }));
  });
  let middleware: ((req: IncomingMessage, res: ServerResponse, next: () => void) => void) | null = null;
  const httpServer = createServer((req, res) => {
    if (middleware) middleware(req, res, () => { res.statusCode = 404; res.end(); });
    else { res.statusCode = 500; res.end(); }
  });
  const plugin = speechPlugin({
    key: async () => 'test-key',
    upstreamUrl: () => `ws://127.0.0.1:${upstreamPort}/up`,
  });
  const fakeVite = {
    httpServer,
    middlewares: {
      use: (fn: (req: IncomingMessage, res: ServerResponse, next: () => void) => void) => { middleware = fn; },
    },
  };
  (plugin.configureServer as unknown as (server: unknown) => void)(fakeVite);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const port = (httpServer.address() as AddressInfo).port;
  const rig: Rig = {
    port,
    upstreams,
    close: async () => {
      for (const socket of upstreams) socket.terminate();
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
  rigs.push(rig);
  return rig;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(rig: Rig, query: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${rig.port}/__spoke/speech${query}`, 'spoke-pcm-v1', {
    headers: { Origin: `http://127.0.0.1:${rig.port}` },
  });
  const closes: { code: number; reason: string }[] = [];
  socket.on('close', (code, reason) => closes.push({ code, reason: reason.toString() }));
  socket.on('error', () => undefined);
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', (error) => reject(error));
  });
  return { socket, closes };
}

async function waitFor<T>(check: () => T | undefined, label: string, timeoutMs = 8000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function blast(socket: WebSocket, limit: number) {
  const frame = Buffer.alloc(FRAME_BYTES, 7);
  for (let i = 0; i < limit; i += 1) {
    if (socket.readyState !== WebSocket.OPEN) return i;
    socket.send(frame, { binary: true });
  }
  return limit;
}

test('deepgram relay fails with 1013 when its upstream stops reading', { timeout: 20000 }, async () => {
  const rig = await startRelay('deepgram');
  const client = await open(rig, '?model=flux');
  await waitFor(() => rig.upstreams[0], 'upstream connection');
  await sleep(100);
  let sent = 0;
  const deadline = Date.now() + 15000;
  while (!client.closes.length && Date.now() < deadline && sent < 20000) {
    sent += blast(client.socket, 200);
    await sleep(5);
  }
  const close = await waitFor(() => client.closes[0], 'client close');
  assert.equal(close.code, 1013, `closed after ${sent} frames: ${close.code} ${close.reason}`);
});

test('gemini relay fails with 1011 once upstream backpressure drops about 3s of audio', { timeout: 20000 }, async () => {
  const rig = await startRelay('gemini');
  const client = await open(rig, '?model=gemini-stt');
  await waitFor(() => rig.upstreams[0], 'upstream connection');
  await sleep(150);
  let sent = 0;
  const deadline = Date.now() + 15000;
  while (!client.closes.length && Date.now() < deadline && sent < 20000) {
    sent += blast(client.socket, 100);
    await sleep(5);
  }
  const close = await waitFor(() => client.closes[0], 'client close');
  assert.equal(close.code, 1011, `closed after ${sent} frames: ${close.code} ${close.reason}`);
});
