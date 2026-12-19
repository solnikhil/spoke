import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { speechPlugin, type SpeechPluginOptions } from './speechServer.ts';
import { localAvailability, type LocalModel } from './localVoice.ts';

const FRAME_BYTES = 2560;
const FRAME_MS = 80;
const SPEECH_TEXT = 'Add a blue rectangle to the canvas and move it to the left.';

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

interface Rig {
  port: number;
  close(): Promise<void>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(probe: () => T | undefined | null | false, label: string, timeoutMs = 10000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function startRig(options: SpeechPluginOptions = {}): Promise<Rig> {
  let middleware: Middleware | null = null;
  const server = createServer((req, res) => {
    if (middleware) {
      middleware(req, res, () => {
        res.statusCode = 404;
        res.end('not found');
      });
    } else {
      res.statusCode = 500;
      res.end('missing middleware');
    }
  });
  const plugin = speechPlugin(options);
  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  const fakeVite = {
    httpServer: server,
    middlewares: {
      use: (fn: Middleware) => {
        middleware = fn;
      },
    },
  };
  (plugin.configureServer as unknown as (value: unknown) => void)(fakeVite);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
        server.closeAllConnections?.();
      }),
  };
}

function openSpeech(port: number, query: string): WebSocket {
  return new WebSocket(`ws://127.0.0.1:${port}/__spoke/speech${query}`, 'spoke-pcm-v1', {
    headers: { Origin: `http://127.0.0.1:${port}` },
  });
}

function waitClose(socket: WebSocket, timeoutMs = 10000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    if (socket.readyState === WebSocket.CLOSED) {
      resolve({ code: 1006, reason: '' });
      return;
    }
    const timer = setTimeout(() => reject(new Error('timed out waiting for socket close')), timeoutMs);
    socket.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function collect(socket: WebSocket): { messages: Array<Record<string, unknown>>; waitFor: (predicate: (messages: Array<Record<string, unknown>>) => boolean, timeoutMs: number) => Promise<Array<Record<string, unknown>>> } {
  const messages: Array<Record<string, unknown>> = [];
  socket.on('message', (data) => {
    const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) messages.push(parsed as Record<string, unknown>);
    } catch {}
  });
  const wait = (predicate: (all: Array<Record<string, unknown>>) => boolean, timeoutMs: number) =>
    waitFor(() => (predicate(messages) ? messages.slice() : undefined), 'speech messages', timeoutMs);
  return { messages, waitFor: wait };
}

function parseWavPcm(buffer: Buffer): Buffer | null {
  if (buffer.length < 44) return null;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') return null;
  let format: { tag: number; channels: number; rate: number; bits: number } | null = null;
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= buffer.length) {
      format = {
        tag: buffer.readUInt16LE(body),
        channels: buffer.readUInt16LE(body + 2),
        rate: buffer.readUInt32LE(body + 4),
        bits: buffer.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      if (!format || format.tag !== 1 || format.channels !== 1 || format.bits !== 16 || format.rate !== 16000) return null;
      return buffer.subarray(body, Math.min(buffer.length, body + size));
    }
    offset = body + size + (size % 2);
  }
  return null;
}

function synthesizeSpeech(text: string): Buffer | null {
  if (process.platform !== 'win32') return null;
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spoke-refine-test-'));
  const wav = path.join(dir, 'speech.wav');
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    "try { $s.SelectVoice('Microsoft Zira Desktop') } catch { }",
    '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
    '$s.SetOutputToWaveFile($env:SPOKE_TEST_WAV, $fmt)',
    '$s.Speak($env:SPOKE_TEST_TEXT)',
    '$s.SetOutputToNull()',
    '$s.Dispose()',
  ].join('; ');
  try {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      env: { ...process.env, SPOKE_TEST_WAV: wav, SPOKE_TEST_TEXT: text },
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
    });
    if (result.status !== 0 || !existsSync(wav)) return null;
    return parseWavPcm(readFileSync(wav));
  } catch {
    return null;
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

let speechPcmCache: Buffer | null | undefined;
function speechPcm(): Buffer | null {
  if (speechPcmCache === undefined) speechPcmCache = synthesizeSpeech(SPEECH_TEXT);
  return speechPcmCache;
}

function framesOf(pcm: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
    const chunk = pcm.subarray(offset, Math.min(pcm.length, offset + FRAME_BYTES));
    frames.push(chunk.length === FRAME_BYTES ? Buffer.from(chunk) : Buffer.concat([Buffer.from(chunk), Buffer.alloc(FRAME_BYTES - chunk.length)]));
  }
  return frames;
}

async function streamSpeech(socket: WebSocket, pcm: Buffer): Promise<void> {
  for (const frame of framesOf(pcm)) {
    socket.send(frame, { binary: true });
    await sleep(FRAME_MS);
  }
  for (let index = 0; index < 12; index++) {
    socket.send(Buffer.alloc(FRAME_BYTES), { binary: true });
    await sleep(FRAME_MS);
  }
}

function isTurn(message: Record<string, unknown>, event: 'Update' | 'EndOfTurn', turn = 0): boolean {
  return message.type === 'TurnInfo' && message.event === event && message.turn_index === turn;
}

test('refine query reaches the local handler only for moonshine with refine=1', async () => {
  const localCalls: Array<{ model: LocalModel; refine: boolean | undefined }> = [];
  const rig = await startRig({
    local: {
      handleLocal: (client, model, refine) => {
        localCalls.push({ model, refine });
        client.on('message', (data, isBinary) => {
          if (!isBinary && data.toString().includes('CloseStream')) client.close(1000, 'done');
        });
      },
      localAvailability: async () => ({ moonshine: true, whisper: true, parakeet: true }),
    },
  });
  try {
    const cases: Array<[string, LocalModel, boolean]> = [
      ['?model=moonshine&refine=1', 'moonshine', true],
      ['?model=moonshine', 'moonshine', false],
      ['?model=moonshine&refine=0', 'moonshine', false],
      ['?model=moonshine&refine=true', 'moonshine', false],
      ['?model=parakeet&refine=1', 'parakeet', false],
      ['?model=whisper&refine=1', 'whisper', false],
    ];
    for (const [query, model, refine] of cases) {
      const before = localCalls.length;
      const client = openSpeech(rig.port, query);
      await waitFor(() => client.readyState === WebSocket.OPEN && localCalls[before], `open local stream for ${query}`);
      assert.deepEqual(localCalls[before], { model, refine }, query);
      client.send(JSON.stringify({ type: 'CloseStream' }));
      const closed = await waitClose(client);
      assert.equal(closed.code, 1000, query);
    }
    assert.equal(localCalls.length, cases.length);
  } finally {
    await rig.close();
  }
});

test('refine is ignored for remote models and never reaches the local handler', async () => {
  const localCalls: unknown[] = [];
  const rig = await startRig({
    key: async () => undefined,
    local: {
      handleLocal: (_client, model, refine) => {
        localCalls.push({ model, refine });
      },
      localAvailability: async () => ({}),
    },
  });
  try {
    const client = openSpeech(rig.port, '?model=flux&refine=1');
    const closed = await waitClose(client, 15000);
    assert.equal(closed.code, 1011);
    assert.deepEqual(localCalls, []);
  } finally {
    await rig.close();
  }
});

test('moonshine with refine=1 announces the second pass, keeps interims and stops cleanly', async (t) => {
  const availability = await localAvailability();
  if (!availability.moonshine || !availability.parakeet) {
    t.skip('moonshine and parakeet must be provisioned; run setup-voice.ps1 moonshine parakeet');
    return;
  }
  const pcm = speechPcm();
  if (!pcm) {
    t.skip('offline SAPI speech synthesis is unavailable');
    return;
  }
  const rig = await startRig();
  try {
    const client = openSpeech(rig.port, '?model=moonshine&refine=1');
    const channel = collect(client);
    const ready = await channel.waitFor((all) => all.some((message) => message.type === 'Ready'), 60000);
    assert.deepEqual(ready.find((message) => message.type === 'Ready'), { type: 'Ready', engine: 'moonshine', refine: true });
    await streamSpeech(client, pcm);
    const seen = await channel.waitFor((all) => all.some((message) => isTurn(message, 'EndOfTurn')), 45000);
    const events = seen.filter((message) => message.type === 'TurnInfo' && message.turn_index === 0);
    const finals = events.filter((message) => message.event === 'EndOfTurn');
    assert.equal(finals.length, 1);
    const finalIndex = events.indexOf(finals[0]);
    const updates = events.slice(0, finalIndex).filter((message) => message.event === 'Update' && String(message.transcript).trim().length > 0);
    assert.ok(updates.length >= 1, 'expected a fast partial before the refined final');
    const text = String(finals[0].transcript).toLowerCase();
    assert.match(text, /blue/);
    assert.match(text, /rectang/);
    assert.match(text, /canvas/);
    for (const message of events) {
      assert.deepEqual(Object.keys(message).sort(), ['event', 'transcript', 'turn_index', 'type']);
    }
    client.send(JSON.stringify({ type: 'CloseStream' }));
    const closed = await waitClose(client, 20000);
    assert.equal(closed.code, 1000);
    assert.equal(closed.reason, 'done');
  } finally {
    await rig.close();
  }
});

test('moonshine without refine=1 reports refine false and keeps the default path', async (t) => {
  const availability = await localAvailability();
  if (!availability.moonshine) {
    t.skip('moonshine is not provisioned; run setup-voice.ps1 moonshine');
    return;
  }
  const pcm = speechPcm();
  if (!pcm) {
    t.skip('offline SAPI speech synthesis is unavailable');
    return;
  }
  const rig = await startRig();
  try {
    const client = openSpeech(rig.port, '?model=moonshine');
    const channel = collect(client);
    const ready = await channel.waitFor((all) => all.some((message) => message.type === 'Ready'), 60000);
    assert.deepEqual(ready.find((message) => message.type === 'Ready'), { type: 'Ready', engine: 'moonshine', refine: false });
    await streamSpeech(client, pcm);
    const seen = await channel.waitFor((all) => all.some((message) => isTurn(message, 'EndOfTurn')), 30000);
    const final = seen.find((message) => isTurn(message, 'EndOfTurn'));
    assert.ok(final);
    const text = String(final.transcript).toLowerCase();
    assert.match(text, /blue/);
    assert.match(text, /rectang/);
    assert.match(text, /canvas/);
    client.send(JSON.stringify({ type: 'CloseStream' }));
    const closed = await waitClose(client, 15000);
    assert.equal(closed.code, 1000);
    assert.equal(closed.reason, 'done');
  } finally {
    await rig.close();
  }
});
