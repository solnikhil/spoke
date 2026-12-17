import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import { handleLocal, localAvailability, type LocalModel } from './localVoice.ts';

const FRAME_BYTES = 2560;
const FRAME_MS = 80;
const MODELS: readonly LocalModel[] = ['moonshine', 'whisper', 'parakeet'];
const SPEECH_TEXT = 'Add a blue rectangle to the canvas and move it to the left.';

interface TurnEvent {
  type: 'TurnInfo';
  event: 'Update' | 'EndOfTurn';
  turn_index: number;
  transcript: string;
}

interface Session {
  events: TurnEvent[];
  send(frame: Buffer): void;
  closeStream(): void;
  terminate(): void;
  waitFor(predicate: (events: TurnEvent[]) => boolean, timeoutMs: number): Promise<void>;
  waitClosed(timeoutMs: number): Promise<{ code: number; reason: string }>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTurnEvent(value: unknown): value is TurnEvent {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.type === 'TurnInfo' &&
    (record.event === 'Update' || record.event === 'EndOfTurn') &&
    typeof record.turn_index === 'number' &&
    typeof record.transcript === 'string'
  );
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
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spoke-voice-test-'));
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

let speechPcmPromise: Promise<Buffer | null> | null = null;
function speechPcm(): Promise<Buffer | null> {
  if (!speechPcmPromise) speechPcmPromise = Promise.resolve(synthesizeSpeech(SPEECH_TEXT));
  return speechPcmPromise;
}

function framesOf(pcm: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
    const chunk = pcm.subarray(offset, Math.min(pcm.length, offset + FRAME_BYTES));
    frames.push(chunk.length === FRAME_BYTES ? Buffer.from(chunk) : Buffer.concat([Buffer.from(chunk), Buffer.alloc(FRAME_BYTES - chunk.length)]));
  }
  return frames;
}

function silenceFrames(count: number): Buffer[] {
  return Array.from({ length: count }, () => Buffer.alloc(FRAME_BYTES));
}

function openSession(model: LocalModel): Promise<{ session: Session; dispose: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
    let client: WebSocket | null = null;
    const dispose = () => new Promise<void>((done) => {
      try { client?.terminate(); } catch {}
      for (const socket of wss.clients) {
        try { socket.terminate(); } catch {}
      }
      try {
        wss.close(() => done());
      } catch {
        done();
      }
    });
    wss.on('error', reject);
    wss.on('listening', () => {
      const port = (wss.address() as AddressInfo).port;
      const events: TurnEvent[] = [];
      let closeInfo: { code: number; reason: string } | null = null;
      const closeWaiters: Array<(info: { code: number; reason: string }) => void> = [];
      wss.on('connection', (socket: WebSocket) => handleLocal(socket, model));
      const socket = new WebSocket(`ws://127.0.0.1:${port}`);
      client = socket;
      socket.on('message', (data) => {
        const text = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
        let parsed: unknown = null;
        try { parsed = JSON.parse(text) as unknown; } catch { parsed = null; }
        if (isTurnEvent(parsed)) events.push(parsed);
      });
      socket.on('close', (code, reason) => {
        closeInfo = { code, reason: reason.toString() };
        for (const waiter of closeWaiters.splice(0)) waiter(closeInfo);
      });
      socket.on('error', (error) => {
        if (socket.readyState === WebSocket.CONNECTING) reject(error);
      });
      socket.on('open', () => {
        const session: Session = {
          events,
          send(frame: Buffer) {
            if (socket.readyState === WebSocket.OPEN) socket.send(frame, { binary: true });
          },
          closeStream() {
            if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'CloseStream' }));
          },
          terminate() {
            try { socket.terminate(); } catch {}
          },
          async waitFor(predicate, timeoutMs) {
            const deadline = Date.now() + timeoutMs;
            while (Date.now() < deadline) {
              if (predicate(events)) return;
              if (closeInfo !== null) break;
              await sleep(20);
            }
            if (predicate(events)) return;
            throw new Error(`timed out waiting for transcript events; saw ${JSON.stringify(events)}`);
          },
          waitClosed(timeoutMs) {
            if (closeInfo !== null) return Promise.resolve(closeInfo);
            return new Promise((done, fail) => {
              const timer = setTimeout(() => fail(new Error('timed out waiting for socket close')), timeoutMs);
              closeWaiters.push((info) => {
                clearTimeout(timer);
                done(info);
              });
            });
          },
        };
        resolve({ session, dispose });
      });
    });
  });
}

async function stream(session: Session, frames: Buffer[], paceMs: number): Promise<void> {
  for (const frame of frames) {
    session.send(frame);
    if (paceMs > 0) await sleep(paceMs);
  }
}

function countWorkers(): number {
  if (process.platform !== 'win32') return -1;
  try {
    const command = "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*localVoice.py*' } | Measure-Object | Select-Object -ExpandProperty Count";
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (result.status !== 0) return -1;
    const value = Number.parseInt(result.stdout.trim(), 10);
    return Number.isFinite(value) ? value : -1;
  } catch {
    return -1;
  }
}

test('localAvailability reports one boolean per engine', async () => {
  const availability = await localAvailability();
  assert.deepEqual(Object.keys(availability).sort(), ['moonshine', 'parakeet', 'whisper']);
  for (const model of MODELS) assert.equal(typeof availability[model], 'boolean');
});

test('localAvailability reports nothing ready when the interpreter is missing', async () => {
  const previous = process.env.SPOKE_VOICE_PYTHON;
  process.env.SPOKE_VOICE_PYTHON = path.join(os.tmpdir(), 'spoke-voice-missing-python', 'python.exe');
  try {
    const availability = await localAvailability();
    assert.deepEqual(availability, { moonshine: false, whisper: false, parakeet: false });
  } finally {
    if (previous === undefined) delete process.env.SPOKE_VOICE_PYTHON;
    else process.env.SPOKE_VOICE_PYTHON = previous;
  }
});

test('a session without a usable interpreter closes with 1011', async () => {
  const previous = process.env.SPOKE_VOICE_PYTHON;
  process.env.SPOKE_VOICE_PYTHON = path.join(os.tmpdir(), 'spoke-voice-missing-python', 'python.exe');
  const { session, dispose } = await openSession('moonshine');
  try {
    const closed = await session.waitClosed(10000);
    assert.equal(closed.code, 1011);
    assert.equal(session.events.length, 0);
  } finally {
    await dispose();
    if (previous === undefined) delete process.env.SPOKE_VOICE_PYTHON;
    else process.env.SPOKE_VOICE_PYTHON = previous;
  }
});

test('a frame that is not 80ms of PCM closes the session with 1003', async (t) => {
  const availability = await localAvailability();
  const model = MODELS.find((candidate) => availability[candidate]);
  if (!model) {
    t.skip('no local engine provisioned; run setup-voice.ps1 <engine>');
    return;
  }
  const { session, dispose } = await openSession(model);
  try {
    session.send(Buffer.alloc(100, 1));
    const closed = await session.waitClosed(10000);
    assert.equal(closed.code, 1003);
  } finally {
    await dispose();
  }
});

for (const model of MODELS) {
  test(`${model}: streams interim updates and stable finals for synthetic speech`, async (t) => {
    const availability = await localAvailability();
    if (!availability[model]) {
      t.skip(`${model} is not provisioned; run setup-voice.ps1 ${model}`);
      return;
    }
    const pcm = await speechPcm();
    if (!pcm) {
      t.skip('offline SAPI speech synthesis is unavailable');
      return;
    }
    const { session, dispose } = await openSession(model);
    try {
      await stream(session, framesOf(pcm), FRAME_MS);
      await stream(session, silenceFrames(12), FRAME_MS);
      await session.waitFor((events) => events.some((event) => event.event === 'EndOfTurn' && event.turn_index === 0), 30000);
      session.closeStream();
      const closed = await session.waitClosed(15000);
      assert.equal(closed.code, 1000);
      assert.equal(closed.reason, 'done');
    } finally {
      await dispose();
    }
    const finals = session.events.filter((event) => event.event === 'EndOfTurn');
    assert.ok(finals.length >= 1, 'expected at least one EndOfTurn');
    const turns = finals.map((event) => event.turn_index);
    assert.equal(new Set(turns).size, turns.length, 'each EndOfTurn must use a fresh turn_index');
    assert.deepEqual(turns, [...turns].sort((a, b) => a - b));
    const finalText = finals[0].transcript.toLowerCase();
    assert.match(finalText, /blue/);
    assert.match(finalText, /rectang/);
    assert.match(finalText, /canvas/);
    const firstFinal = session.events.findIndex((event) => event.event === 'EndOfTurn');
    const interims = session.events.slice(0, firstFinal).filter((event) => event.event === 'Update' && event.turn_index === 0 && event.transcript.trim().length > 0);
    assert.ok(interims.length >= 1, 'expected at least one interim Update before EndOfTurn');
    for (const event of session.events) {
      assert.deepEqual(Object.keys(event).sort(), ['event', 'transcript', 'turn_index', 'type']);
      assert.ok(Number.isInteger(event.turn_index) && event.turn_index >= 0);
    }
  });

  test(`${model}: silence produces no transcript`, async (t) => {
    const availability = await localAvailability();
    if (!availability[model]) {
      t.skip(`${model} is not provisioned; run setup-voice.ps1 ${model}`);
      return;
    }
    const { session, dispose } = await openSession(model);
    try {
      await stream(session, silenceFrames(25), 10);
      await sleep(400);
      session.closeStream();
      const closed = await session.waitClosed(20000);
      assert.equal(closed.code, 1000);
    } finally {
      await dispose();
    }
    const spoken = session.events.filter((event) => event.transcript.trim().length > 0);
    assert.deepEqual(spoken, []);
  });
}

test('disconnecting the client stops the local worker process', async (t) => {
  const availability = await localAvailability();
  const model = MODELS.find((candidate) => availability[candidate]);
  if (!model) {
    t.skip('no local engine provisioned; run setup-voice.ps1 <engine>');
    return;
  }
  const baseline = countWorkers();
  const { session, dispose } = await openSession(model);
  const pcm = await speechPcm();
  const frames = pcm ? framesOf(pcm).slice(0, 8) : silenceFrames(8);
  try {
    await stream(session, frames, 20);
    await sleep(1500);
    if (baseline >= 0) {
      const active = countWorkers();
      assert.ok(active > baseline, `expected a worker process while the session is open (baseline ${baseline}, active ${active})`);
    }
    session.terminate();
  } finally {
    await dispose();
  }
  if (baseline < 0) return;
  let remaining = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < 40; attempt++) {
    remaining = countWorkers();
    if (remaining <= baseline) break;
    await sleep(250);
  }
  assert.ok(remaining <= baseline, `expected the worker to exit after disconnect (baseline ${baseline}, remaining ${remaining})`);
});
