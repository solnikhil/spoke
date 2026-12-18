import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const AUDIO_TAG = Buffer.from('A');
const CLOSE_MESSAGE = Buffer.from(`C${JSON.stringify({ type: 'CloseStream' })}\n`);
const MAX_LINE_BYTES = 64 * 1024;

export const ENGINES = ['moonshine', 'whisper', 'parakeet'];
export const OFFLINE_ENV = {
  HF_HUB_OFFLINE: '1',
  HF_HUB_DISABLE_TELEMETRY: '1',
  TRANSFORMERS_OFFLINE: '1',
  PYTHONUTF8: '1',
  PYTHONIOENCODING: 'utf-8',
  PYTHONUNBUFFERED: '1',
};

export function pythonCommand(root = ROOT) {
  const override = process.env.SPOKE_VOICE_PYTHON;
  return typeof override === 'string' && override.trim().length > 0
    ? override.trim()
    : path.join(root, 'node_modules', '.spoke-voice', 'Scripts', 'python.exe');
}

function emptyAvailability() {
  return { moonshine: false, whisper: false, parakeet: false };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function probeEngines({ root = ROOT, python = pythonCommand(root), timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = '';
    let child;
    let timer;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      try { child?.kill(); } catch {}
      resolve(value);
    };
    try {
      child = spawn(python, [path.join(root, 'localVoice.py'), '--status'], {
        cwd: root,
        env: { ...process.env, ...OFFLINE_ENV },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      resolve(emptyAvailability());
      return;
    }
    timer = setTimeout(() => finish(emptyAvailability()), timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 16384) stdout += chunk;
    });
    child.stderr.on('data', () => {});
    child.on('error', () => finish(emptyAvailability()));
    child.on('close', () => {
      const out = emptyAvailability();
      const lines = stdout.trim().split(/\r?\n/);
      try {
        const parsed = JSON.parse(lines[lines.length - 1] ?? '');
        if (parsed && typeof parsed === 'object') {
          for (const engine of ENGINES) out[engine] = parsed[engine] === true;
        }
      } catch {}
      finish(out);
    });
  });
}

export async function runWorkerTrial({
  root = ROOT,
  python = pythonCommand(root),
  engine,
  audioFrames,
  silenceFrames = [],
  frameMs = 80,
  timeoutMs = 60000,
  closeGraceMs = 4000,
  refine = false,
}) {
  if (!ENGINES.includes(engine)) throw new Error(`Unsupported local engine: ${engine}`);
  if (!Array.isArray(audioFrames) || audioFrames.length === 0) throw new Error('At least one audio frame is required');

  const child = spawn(python, [path.join(root, 'localVoice.py'), '--engine', engine, ...(refine ? ['--refine'] : [])], {
    cwd: root,
    env: { ...process.env, ...OFFLINE_ENV },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const spawnAt = performance.now();
  let stdoutBuffer = '';
  let stderrText = '';
  let ready = false;
  let readyAt = null;
  let firstUpdate = null;
  let finalEvent = null;
  let error = null;
  let updates = 0;
  let exitInfo = null;
  let resolveReady;
  let resolveFinal;
  let resolveExit;
  let deadline;
  const readyPromise = new Promise((resolve) => { resolveReady = resolve; });
  const finalPromise = new Promise((resolve) => { resolveFinal = resolve; });
  const exitPromise = new Promise((resolve) => { resolveExit = resolve; });
  let finalResolved = false;

  const resolveFinalOnce = (value) => {
    if (finalResolved) return;
    finalResolved = true;
    resolveFinal(value);
  };

  const fail = (message) => {
    if (!error) error = message;
    if (deadline !== undefined) clearTimeout(deadline);
    resolveReady(false);
    resolveFinalOnce(null);
  };

  const handleMessage = (message) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'Ready') {
      if (refine && message.refine !== true) return fail('Parakeet refinement unavailable');
      if (!ready) {
        ready = true;
        readyAt = performance.now();
        resolveReady(true);
      }
      return;
    }
    if (message.type === 'Error') {
      fail(`worker error: ${typeof message.message === 'string' ? message.message : 'unknown'}`);
      return;
    }
    if (message.type !== 'TurnInfo') return;
    const turn = message.turn_index;
    if (message.event === 'Update' && turn === 0 && typeof message.transcript === 'string' && message.transcript.trim()) {
      updates++;
      if (!firstUpdate) firstUpdate = { transcript: message.transcript, receivedAt: performance.now() };
      return;
    }
    if (message.event === 'EndOfTurn' && turn === 0 && !finalEvent) {
      finalEvent = {
        transcript: typeof message.transcript === 'string' ? message.transcript : '',
        receivedAt: performance.now(),
      };
      if (deadline !== undefined) clearTimeout(deadline);
      resolveFinalOnce(finalEvent);
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuffer += chunk;
    let newline = stdoutBuffer.indexOf('\n');
    while (newline !== -1) {
      const line = stdoutBuffer.slice(0, newline).replace(/\r$/, '');
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (line.length > 0) {
        try { handleMessage(JSON.parse(line)); } catch {}
      }
      if (stdoutBuffer.length > MAX_LINE_BYTES) {
        fail('worker protocol line exceeded the size limit');
        stdoutBuffer = '';
        break;
      }
      newline = stdoutBuffer.indexOf('\n');
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrText = `${stderrText}${chunk}`;
    if (stderrText.length > 8000) stderrText = stderrText.slice(-8000);
  });
  child.stdin.on('error', () => {});
  child.on('error', (spawnError) => {
    fail(`cannot start local voice worker: ${spawnError.message}`);
  });
  child.on('close', (code, signal) => {
    exitInfo = { code, signal };
    resolveExit(exitInfo);
    if (!finalEvent) {
      if (!error) error = `worker exited before EndOfTurn (code ${code ?? 'null'}, signal ${signal ?? 'null'})`;
      resolveFinalOnce(null);
    }
    if (!ready) resolveReady(false);
  });

  deadline = setTimeout(() => {
    fail(`timed out after ${timeoutMs} ms`);
  }, timeoutMs);

  let startAt = null;
  let framesSent = 0;
  let silenceSent = 0;
  let closeSentAt = null;
  const sendClose = () => {
    if (closeSentAt !== null) return;
    if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
      try {
        child.stdin.write(CLOSE_MESSAGE);
        closeSentAt = performance.now();
      } catch {}
    }
  };
  try {
    const becameReady = await readyPromise;
    if (becameReady && !error) {
      startAt = performance.now();
      const allFrames = [...audioFrames, ...silenceFrames];
      for (let index = 0; index < allFrames.length; index++) {
        if (finalEvent || error) break;
        const target = startAt + index * frameMs;
        const wait = target - performance.now();
        if (wait > 1) await sleep(wait);
        if (finalEvent || error) break;
        if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) {
          fail('worker stdin closed before the audio finished');
          break;
        }
        try {
          child.stdin.write(Buffer.concat([AUDIO_TAG, allFrames[index]]));
        } catch (writeError) {
          fail(`worker stdin write failed: ${writeError instanceof Error ? writeError.message : String(writeError)}`);
          break;
        }
        framesSent++;
        if (index >= audioFrames.length) silenceSent++;
      }
      if (!finalEvent && !error) {
        sendClose();
        await finalPromise;
      }
      if (finalEvent && !error) {
        const closedBy = closeSentAt !== null && finalEvent.receivedAt >= closeSentAt ? 'close' : 'endpoint';
        finalEvent.closedBy = closedBy;
        sendClose();
        await Promise.race([exitPromise, sleep(closeGraceMs)]);
      }
    }
    const ok = Boolean(finalEvent && !error && startAt !== null);
    return {
      ok,
      error: ok ? null : error ?? 'no EndOfTurn received',
      startupMs: readyAt !== null ? readyAt - spawnAt : null,
      firstPartialMs: firstUpdate && startAt !== null ? firstUpdate.receivedAt - startAt : null,
      finalMs: finalEvent && startAt !== null ? finalEvent.receivedAt - startAt : null,
      finalizationMs: finalEvent && startAt !== null ? finalEvent.receivedAt - (startAt + audioFrames.length * frameMs) : null,
      updates,
      firstPartial: firstUpdate?.transcript ?? null,
      finalTranscript: finalEvent?.transcript ?? null,
      finalizedBy: finalEvent?.closedBy ?? null,
      audioFrames: audioFrames.length,
      silenceFrames: silenceSent,
      sentFrames: framesSent,
      stderrTail: stderrText.trim().slice(-2000),
    };
  } finally {
    if (deadline !== undefined) clearTimeout(deadline);
    if (!exitInfo) {
      try { child.stdin?.destroy(); } catch {}
      try { child.kill(); } catch {}
    }
  }
}
