import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

export type LocalModel = 'moonshine' | 'whisper' | 'parakeet';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(ROOT, 'localVoice.py');
const FRAME_BYTES = 2560;
const AUDIO_TAG = Buffer.from('A');
const MAX_CHILD_PENDING = 512 * 1024;
const MAX_CLIENT_BACKLOG = 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024;
const MAX_STATUS_BYTES = 8192;
const STATUS_TIMEOUT_MS = 8000;
const STARTUP_TIMEOUT_MS = 30000;
const STARTUP_TIMEOUT_REFINE_MS = 60000;
const CLOSE_GRACE_MS = 3000;
const CLOSE_GRACE_REFINE_MS = 10000;
const MODELS: readonly LocalModel[] = ['moonshine', 'whisper', 'parakeet'];
const OFFLINE_ENV: Record<string, string> = {
  HF_HUB_OFFLINE: '1',
  HF_HUB_DISABLE_TELEMETRY: '1',
  TRANSFORMERS_OFFLINE: '1',
  PYTHONUTF8: '1',
  PYTHONIOENCODING: 'utf-8',
  PYTHONUNBUFFERED: '1',
};

function pythonCommand(): string {
  const override = process.env.SPOKE_VOICE_PYTHON;
  return typeof override === 'string' && override.trim().length > 0
    ? override.trim()
    : path.join(ROOT, 'node_modules', '.spoke-voice', 'Scripts', 'python.exe');
}

function childEnv(): NodeJS.ProcessEnv {
  return { ...process.env, ...OFFLINE_ENV };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toBuffer(data: unknown): Buffer | null {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data) && data.every((part) => Buffer.isBuffer(part))) return Buffer.concat(data);
  return null;
}

function emptyAvailability(): Record<string, boolean> {
  return { moonshine: false, whisper: false, parakeet: false };
}

function probeAvailability(): Promise<Record<string, boolean>> {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let child: ChildProcess | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: Record<string, boolean>) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      try { child?.kill(); } catch {}
      resolve(value);
    };
    try {
      child = spawn(pythonCommand(), [SCRIPT, '--status'], {
        cwd: ROOT,
        env: childEnv(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolve(emptyAvailability());
      return;
    }
    timer = setTimeout(() => finish(emptyAvailability()), STATUS_TIMEOUT_MS);
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < MAX_STATUS_BYTES) stdout += chunk;
    });
    child.stderr?.on('data', () => undefined);
    child.on('error', () => finish(emptyAvailability()));
    child.on('close', () => {
      const out = emptyAvailability();
      const line = stdout.trim().split(/\r?\n/).pop() ?? '';
      let parsed: unknown = null;
      try { parsed = JSON.parse(line) as unknown; } catch { parsed = null; }
      if (isRecord(parsed)) {
        for (const model of MODELS) out[model] = parsed[model] === true;
      }
      finish(out);
    });
  });
}

export async function localAvailability(): Promise<Record<string, boolean>> {
  try {
    return await probeAvailability();
  } catch {
    return emptyAvailability();
  }
}

export function handleLocal(client: WebSocket, model: LocalModel, refine = false): void {
  const refineRequested = refine === true && model === 'moonshine';
  let refineActive = refineRequested;
  let child: ChildProcess | undefined;
  let finished = false;
  let closing = false;
  let ready = false;
  let stdoutBuffer: Buffer = Buffer.alloc(0);
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (startupTimer !== undefined) clearTimeout(startupTimer);
    if (closeTimer !== undefined) clearTimeout(closeTimer);
    startupTimer = undefined;
    closeTimer = undefined;
  };

  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearTimers();
    stdoutBuffer = Buffer.alloc(0);
    client.removeAllListeners();
    client.on('error', () => undefined);
    const proc = child;
    child = undefined;
    if (!proc) return;
    proc.stdout?.removeAllListeners();
    proc.stderr?.removeAllListeners();
    proc.removeAllListeners();
    proc.on('error', () => undefined);
    const stdin = proc.stdin;
    if (stdin) {
      stdin.removeAllListeners();
      stdin.on('error', () => undefined);
      try { stdin.destroy(); } catch {}
    }
    try { proc.kill(); } catch {}
  };

  const closeClient = (code: number, reason: string) => {
    if (client.readyState === WebSocket.OPEN) {
      try { client.close(code, reason); } catch { try { client.terminate(); } catch {} }
    } else if (client.readyState !== WebSocket.CLOSING && client.readyState !== WebSocket.CLOSED) {
      try { client.terminate(); } catch {}
    }
    cleanup();
  };

  const fail = (code: number, reason: string) => {
    if (!finished) closeClient(code, reason);
  };

  if (!MODELS.includes(model)) {
    closeClient(1008, 'unsupported model');
    return;
  }

  let proc: ChildProcess;
  try {
    const args = [SCRIPT, '--engine', model];
    if (refineRequested) args.push('--refine');
    proc = spawn(pythonCommand(), args, {
      cwd: ROOT,
      env: childEnv(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    fail(1011, 'speech service unavailable');
    return;
  }
  child = proc;

  startupTimer = setTimeout(() => {
    startupTimer = undefined;
    if (!ready) fail(1011, 'speech service timeout');
  }, refineRequested ? STARTUP_TIMEOUT_REFINE_MS : STARTUP_TIMEOUT_MS);

  const handleLine = (line: string) => {
    let message: unknown;
    try { message = JSON.parse(line) as unknown; } catch { return; }
    if (!isRecord(message)) return;
    const type = message.type;
    if (type === 'TurnInfo') {
      const event = message.event;
      const turn = message.turn_index;
      const transcript = message.transcript;
      if (event !== 'Update' && event !== 'EndOfTurn') return;
      if (typeof turn !== 'number' || !Number.isInteger(turn) || turn < 0) return;
      if (typeof transcript !== 'string') return;
      if (client.readyState !== WebSocket.OPEN) return;
      if (client.bufferedAmount > MAX_CLIENT_BACKLOG) {
        fail(1013, 'client is not reading');
        return;
      }
      try {
        client.send(JSON.stringify({ type: 'TurnInfo', event, turn_index: turn, transcript }));
      } catch {
        cleanup();
      }
      return;
    }
    if (type === 'Ready') {
      ready = true;
      refineActive = refineRequested && message.refine === true;
      if (startupTimer !== undefined) {
        clearTimeout(startupTimer);
        startupTimer = undefined;
      }
      if (client.readyState === WebSocket.OPEN && client.bufferedAmount <= MAX_CLIENT_BACKLOG) {
        try {
          client.send(JSON.stringify({ type: 'Ready', engine: model, refine: refineActive }));
        } catch {
          cleanup();
        }
      }
      return;
    }
    if (type === 'Error') {
      fail(1011, 'speech service unavailable');
      return;
    }
    if (type === 'Done') {
      closeClient(1000, 'done');
    }
  };

  proc.stdout?.on('data', (chunk: Buffer) => {
    if (finished) return;
    stdoutBuffer = stdoutBuffer.length === 0 ? chunk : Buffer.concat([stdoutBuffer, chunk]);
    let newline = stdoutBuffer.indexOf(0x0a);
    if (newline === -1 && stdoutBuffer.length > MAX_LINE_BYTES) {
      fail(1011, 'speech service protocol error');
      return;
    }
    while (newline !== -1) {
      const line = stdoutBuffer.subarray(0, newline).toString('utf8').replace(/\r$/, '');
      stdoutBuffer = stdoutBuffer.subarray(newline + 1);
      if (line.length > 0) handleLine(line);
      if (finished) return;
      newline = stdoutBuffer.indexOf(0x0a);
    }
  });
  proc.stderr?.on('data', () => undefined);

  proc.on('error', () => fail(1011, 'speech service unavailable'));
  proc.on('exit', () => {
    if (finished) return;
    if (closing) closeClient(1000, 'done');
    else fail(1011, 'speech service unavailable');
  });

  client.on('message', (data, isBinary) => {
    if (finished) return;
    if (!isBinary) {
      const buffer = toBuffer(data);
      const text = buffer ? buffer.toString('utf8') : null;
      let control: unknown = null;
      try { control = text === null ? null : (JSON.parse(text) as unknown); } catch { control = null; }
      if (isRecord(control) && control.type === 'CloseStream' && !closing) {
        closing = true;
        const stdin = proc.stdin;
        let sent = false;
        if (stdin && !stdin.destroyed && stdin.writable) {
          try {
            stdin.write(`C${JSON.stringify({ type: 'CloseStream' })}\n`);
            sent = true;
          } catch {
            sent = false;
          }
        }
        if (!sent) {
          closeClient(1000, 'done');
          return;
        }
        closeTimer = setTimeout(() => {
          closeTimer = undefined;
          closeClient(1000, 'done');
        }, refineActive ? CLOSE_GRACE_REFINE_MS : CLOSE_GRACE_MS);
        return;
      }
      fail(1008, 'unsupported message');
      return;
    }
    const frame = toBuffer(data);
    if (!frame || frame.length !== FRAME_BYTES) {
      fail(1003, 'expected 80ms 16kHz mono PCM frames');
      return;
    }
    if (closing) return;
    const stdin = proc.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      fail(1011, 'speech service unavailable');
      return;
    }
    if (stdin.writableLength > MAX_CHILD_PENDING) {
      fail(1013, 'audio buffer overflow');
      return;
    }
    try {
      stdin.write(Buffer.concat([AUDIO_TAG, frame]));
    } catch {
      fail(1011, 'speech service unavailable');
    }
  });

  client.on('close', () => cleanup());
  client.on('error', () => cleanup());
}
