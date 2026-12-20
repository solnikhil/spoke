import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type { HttpServer, Plugin } from 'vite';
import WebSocket, { WebSocketServer } from 'ws';
import { providerKey } from './providerKey.ts';
import { handleLocal, localAvailability } from './localVoice.ts';
import {
  CONTEXT_MESSAGE_TYPE,
  boundContext,
  buildGeminiAudioMessage,
  buildGeminiContextMessage,
  buildGeminiLiveSetup,
  buildGeminiSttSetup,
  buildGeminiStreamEnd,
  geminiSocketUrl,
  resolveGeminiModels,
  type GeminiModelConfig,
} from './geminiVoice.ts';

const SPEECH_PATH = '/__spoke/speech';
const LOCAL_VOICE_PATH = '/__spoke/local-voice';
const PROTOCOL = 'spoke-pcm-v1';
const FRAME_BYTES = 2560;
const MAX_PENDING_FRAMES = 25;
const MAX_PENDING_BYTES = 64 * 1024;
const MAX_CLIENT_PAYLOAD = 16 * 1024;
const MAX_UPSTREAM_PAYLOAD = 2 * 1024 * 1024;
const MAX_UPSTREAM_BUFFER = 1024 * 1024;
const FRAME_MS = 80;
const MAX_DROPPED_MS = 3000;
const MAX_DROPPED_FRAMES = Math.ceil(MAX_DROPPED_MS / FRAME_MS);
const KEY_TIMEOUT_MS = 3000;
const UPSTREAM_TIMEOUT_MS = 8000;
const CLOSE_GRACE_MS = 3000;
const MIN_CLEAN_SESSION_MS = 5000;
const CLOSE_STREAM = JSON.stringify({ type: 'CloseStream' });
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

type DeepgramModel = 'flux' | 'nova-3';
type GeminiModel = 'gemini-stt' | 'gemini-live';
type LocalModel = 'moonshine' | 'whisper' | 'parakeet';
type SpeechModel = DeepgramModel | GeminiModel | LocalModel;
type RemoteModel = DeepgramModel | GeminiModel;
type Verdict = { ok: true; model: SpeechModel; refine: boolean } | { ok: false; status: number; text: string };
type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

export interface SpeechPluginOptions {
  key?: (provider: 'deepgram' | 'gemini') => Promise<string | undefined>;
  upstreamUrl?: (model: RemoteModel, key: string, config: GeminiModelConfig) => string;
  local?: {
    handleLocal: (client: WebSocket, model: LocalModel, refine?: boolean) => void;
    localAvailability: () => Promise<Record<string, boolean>>;
  };
  gemini?: Partial<GeminiModelConfig>;
}

interface ResolvedOptions {
  key: (provider: 'deepgram' | 'gemini') => Promise<string | undefined>;
  upstreamUrl: (model: RemoteModel, key: string, config: GeminiModelConfig) => string;
  local: {
    handleLocal: (client: WebSocket, model: LocalModel, refine?: boolean) => void;
    localAvailability: () => Promise<Record<string, boolean>>;
  };
  gemini: Partial<GeminiModelConfig>;
}

const UPSTREAM_URLS: Record<DeepgramModel, string> = {
  flux: 'wss://api.deepgram.com/v2/listen?model=flux-general-en&encoding=linear16&sample_rate=16000',
  'nova-3':
    'wss://api.deepgram.com/v1/listen?model=nova-3&encoding=linear16&sample_rate=16000&channels=1&interim_results=true&smart_format=true&punctuate=true',
};

const SPEECH_MODELS: readonly SpeechModel[] = [
  'flux',
  'nova-3',
  'gemini-stt',
  'gemini-live',
  'moonshine',
  'whisper',
  'parakeet',
];
const LOCAL_MODELS: readonly LocalModel[] = ['moonshine', 'whisper', 'parakeet'];

function isLocalModel(model: SpeechModel): model is LocalModel {
  return (LOCAL_MODELS as readonly string[]).includes(model);
}

function isGeminiModel(model: RemoteModel): model is GeminiModel {
  return model === 'gemini-stt' || model === 'gemini-live';
}

function quiet(action: () => void): void {
  try { action(); } catch {}
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requestUrl(req: IncomingMessage): URL | null {
  try { return new URL(req.url ?? '/', 'http://localhost'); } catch { return null; }
}

function parseModel(url: URL): SpeechModel | null {
  const raw = url.searchParams.get('model');
  if (raw === null || raw === 'flux') return 'flux';
  return (SPEECH_MODELS as readonly string[]).includes(raw) ? (raw as SpeechModel) : null;
}

function verifyUpgrade(req: IncomingMessage, url: URL): Verdict {
  if (req.method !== 'GET') return { ok: false, status: 405, text: 'Method Not Allowed' };
  const host = req.headers.host;
  if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) {
    return { ok: false, status: 403, text: 'Forbidden' };
  }
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || origin.length === 0) {
    return { ok: false, status: 403, text: 'Forbidden' };
  }
  let parsed: URL;
  try { parsed = new URL(origin); } catch { return { ok: false, status: 403, text: 'Forbidden' }; }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    origin.toLowerCase() !== `${parsed.protocol}//${host.toLowerCase()}`
  ) {
    return { ok: false, status: 403, text: 'Forbidden' };
  }
  const offered = req.headers['sec-websocket-protocol'];
  const protocols = typeof offered === 'string' ? offered.split(',').map((value) => value.trim()) : [];
  if (!protocols.includes(PROTOCOL)) return { ok: false, status: 400, text: 'Bad Request' };
  const model = parseModel(url);
  return model ? { ok: true, model, refine: url.searchParams.get('refine') === '1' } : { ok: false, status: 400, text: 'Bad Request' };
}

function allowLocalRequest(req: IncomingMessage): boolean {
  const host = req.headers.host;
  if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) return false;
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let parsed: URL;
    try { parsed = new URL(origin); } catch { return false; }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.host.toLowerCase() !== host.toLowerCase()) {
      return false;
    }
  }
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  return true;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.end(payload);
}

function rejectUpgrade(socket: Duplex, status: number, text: string): void {
  if (socket.destroyed) return;
  quiet(() => socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`));
  socket.destroy();
}

function toBuffer(data: unknown): Buffer | null {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data) && data.every((part) => Buffer.isBuffer(part))) return Buffer.concat(data);
  return null;
}

function toText(data: unknown): string | null {
  const buffer = toBuffer(data);
  return buffer ? buffer.toString('utf8') : null;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, ms);
    const done = (value: T | undefined) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    promise.then(done, () => done(undefined));
  });
}

function defaultUpstreamUrl(model: RemoteModel, key: string, config: GeminiModelConfig): string {
  if (model === 'flux' || model === 'nova-3') return UPSTREAM_URLS[model];
  return geminiSocketUrl(model === 'gemini-stt' ? config.stt : config.live, key);
}

function resolveOptions(options: SpeechPluginOptions): ResolvedOptions {
  return {
    key: options.key ?? ((provider) => providerKey(provider)),
    upstreamUrl: options.upstreamUrl ?? defaultUpstreamUrl,
    local: options.local ?? { handleLocal, localAvailability },
    gemini: options.gemini ?? {},
  };
}

function geminiConfig(opts: ResolvedOptions): GeminiModelConfig {
  const base = resolveGeminiModels();
  return {
    stt: opts.gemini.stt ?? base.stt,
    live: opts.gemini.live ?? base.live,
    voice: opts.gemini.voice ?? base.voice,
  };
}

function handleRelay(client: WebSocket, model: RemoteModel, opts: ResolvedOptions): void {
  const gemini = isGeminiModel(model);
  const live = model === 'gemini-live';
  const config = gemini ? geminiConfig(opts) : null;
  let upstream: WebSocket | null = null;
  let finished = false;
  let ready = !gemini;
  let readyAt = 0;
  let closing = false;
  let closeQueued = false;
  let closeSent = false;
  let context = '';
  let contextPending = false;
  const pending: Buffer[] = [];
  let pendingBytes = 0;
  let droppedFrames = 0;
  let connectTimer: ReturnType<typeof setTimeout> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;

  const clearConnectTimer = () => {
    if (connectTimer !== null) clearTimeout(connectTimer);
    connectTimer = null;
  };

  const cleanup = () => {
    if (finished) return;
    finished = true;
    clearConnectTimer();
    if (closeTimer !== null) clearTimeout(closeTimer);
    closeTimer = null;
    pending.length = 0;
    pendingBytes = 0;
    client.removeAllListeners();
    client.on('error', () => undefined);
    const up = upstream;
    upstream = null;
    if (up) {
      up.removeAllListeners();
      up.on('error', () => undefined);
      quiet(() => up.terminate());
    }
  };

  const closeClient = (code: number, reason: string) => {
    if (client.readyState === WebSocket.OPEN) {
      try { client.close(code, reason); } catch { quiet(() => client.terminate()); }
    } else if (client.readyState !== WebSocket.CLOSING && client.readyState !== WebSocket.CLOSED) {
      quiet(() => client.terminate());
    }
    cleanup();
  };

  const fail = (code: number, reason: string) => {
    if (!finished) closeClient(code, reason);
  };

  const sendUpstreamText = (text: string): boolean => {
    const up = upstream;
    if (!up || up.readyState !== WebSocket.OPEN) return false;
    try {
      up.send(text);
      return true;
    } catch {
      return false;
    }
  };

  const forward = (text: string) => {
    if (finished || client.readyState !== WebSocket.OPEN) return;
    if (client.bufferedAmount > MAX_UPSTREAM_PAYLOAD) {
      fail(1013, 'client is not reading');
      return;
    }
    try { client.send(text); } catch { cleanup(); }
  };

  const flushContext = () => {
    if (!live || !config || !contextPending || !ready) return;
    const message = buildGeminiContextMessage(config.live, context);
    contextPending = false;
    if (!message) return;
    if (!sendUpstreamText(message)) fail(1011, 'speech service unavailable');
  };

  const flushPending = () => {
    const up = upstream;
    if (!up || !ready || up.readyState !== WebSocket.OPEN) return;
    try {
      for (const frame of pending) {
        if (gemini) up.send(buildGeminiAudioMessage(frame));
        else up.send(frame, { binary: true });
      }
      pending.length = 0;
      pendingBytes = 0;
      flushContext();
      if (finished) return;
      if (closeQueued && !closeSent) {
        closeSent = true;
        up.send(gemini ? buildGeminiStreamEnd() : CLOSE_STREAM);
      }
    } catch {
      fail(1011, 'speech service unavailable');
    }
  };

  const sendAudio = (frame: Buffer) => {
    const up = upstream;
    if (!up || up.readyState !== WebSocket.OPEN) return;
    try {
      if (gemini) {
        if (up.bufferedAmount > MAX_UPSTREAM_BUFFER) {
          droppedFrames += 1;
          if (droppedFrames >= MAX_DROPPED_FRAMES) fail(1011, 'speech service unavailable');
          return;
        }
        droppedFrames = 0;
        up.send(buildGeminiAudioMessage(frame));
      } else {
        if (up.bufferedAmount > MAX_UPSTREAM_BUFFER) {
          fail(1013, 'speech service is not reading');
          return;
        }
        up.send(frame, { binary: true });
      }
    } catch {
      fail(1011, 'speech service unavailable');
    }
  };

  client.on('message', (data, isBinary) => {
    if (finished) return;
    if (!isBinary) {
      const text = toText(data);
      let control: unknown = null;
      try { control = text === null ? null : (JSON.parse(text) as unknown); } catch { control = null; }
      if (isRecord(control) && control.type === 'CloseStream' && !closing) {
        closing = true;
        if (ready && upstream && upstream.readyState === WebSocket.OPEN && !closeSent) {
          closeSent = true;
          if (!sendUpstreamText(gemini ? buildGeminiStreamEnd() : CLOSE_STREAM)) {
            closeClient(1000, 'done');
            return;
          }
        } else {
          closeQueued = true;
        }
        closeTimer = setTimeout(() => closeClient(1000, 'done'), CLOSE_GRACE_MS);
        return;
      }
      if (live && isRecord(control) && control.type === CONTEXT_MESSAGE_TYPE) {
        if (!closing) {
          const bounded = boundContext(control.text);
          if (bounded && bounded !== context) {
            context = bounded;
            contextPending = true;
            flushContext();
          }
        }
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
    if (ready && upstream && upstream.readyState === WebSocket.OPEN) {
      sendAudio(frame);
      return;
    }
    if (pending.length >= MAX_PENDING_FRAMES || pendingBytes + frame.length > MAX_PENDING_BYTES) {
      fail(1013, 'audio buffer overflow');
      return;
    }
    pending.push(Buffer.from(frame));
    pendingBytes += frame.length;
  });

  client.on('close', () => cleanup());
  client.on('error', () => cleanup());

  void (async () => {
    let key: string | undefined;
    try { key = await withTimeout(opts.key(gemini ? 'gemini' : 'deepgram'), KEY_TIMEOUT_MS); } catch { key = undefined; }
    if (finished || client.readyState !== WebSocket.OPEN) return;
    const token = typeof key === 'string' ? key.trim() : '';
    if (!token) {
      fail(1011, 'speech service unavailable');
      return;
    }
    let url: string;
    try {
      url = opts.upstreamUrl(model, token, config ?? resolveGeminiModels());
    } catch {
      fail(1011, 'speech service unavailable');
      return;
    }
    let up: WebSocket;
    try {
      up = new WebSocket(url, {
        headers: gemini ? undefined : { Authorization: `Token ${token}` },
        handshakeTimeout: UPSTREAM_TIMEOUT_MS,
        maxPayload: MAX_UPSTREAM_PAYLOAD,
        perMessageDeflate: false,
      });
    } catch {
      fail(1011, 'speech service unavailable');
      return;
    }
    upstream = up;
    connectTimer = setTimeout(() => {
      connectTimer = null;
      if (!ready) fail(1011, 'speech service timeout');
    }, UPSTREAM_TIMEOUT_MS);

    up.on('open', () => {
      if (finished) return;
      if (!gemini || !config) {
        ready = true;
        readyAt = Date.now();
        clearConnectTimer();
        flushPending();
        return;
      }
      let setup: string;
      try {
        setup = model === 'gemini-stt' ? buildGeminiSttSetup(config.stt) : buildGeminiLiveSetup(config.live, config.voice, context);
      } catch {
        fail(1011, 'speech service unavailable');
        return;
      }
      contextPending = false;
      if (!sendUpstreamText(setup)) {
        fail(1011, 'speech service unavailable');
        return;
      }
    });

    up.on('message', (data, isBinary) => {
      if (finished || isBinary) return;
      const text = toText(data);
      if (!text) return;
      if (gemini) {
        let parsed: unknown = null;
        try { parsed = JSON.parse(text) as unknown; } catch { parsed = null; }
        if (!isRecord(parsed) || parsed.error !== undefined) {
          fail(1011, 'speech service unavailable');
          return;
        }
        if (!ready) {
          if (parsed.setupComplete === undefined) return;
          ready = true;
          readyAt = Date.now();
          clearConnectTimer();
          flushPending();
          if (finished) return;
          forward(text);
          return;
        }
        const content = parsed.serverContent;
        if (closing && isRecord(content) && (content.generationComplete === true || content.turnComplete === true)) {
          forward(text);
          closeClient(1000, 'done');
          return;
        }
      }
      forward(text);
    });

    up.on('error', () => fail(1011, 'speech service unavailable'));
    up.on('close', (code) => {
      if (finished) return;
      const codeOk = gemini ? code === 1000 || code === 1001 : code === 1000;
      const clean = closing || (ready && codeOk && Date.now() - readyAt >= MIN_CLEAN_SESSION_MS);
      if (clean) closeClient(1000, 'done');
      else fail(1011, 'speech service unavailable');
    });
  })();
}

function localVoiceMiddleware(opts: ResolvedOptions): Middleware {
  return (req, res, next) => {
    const url = requestUrl(req);
    if (!url || url.pathname !== LOCAL_VOICE_PATH) {
      next();
      return;
    }
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return;
    }
    if (!allowLocalRequest(req)) {
      sendJson(res, 403, { ok: false, error: 'forbidden' });
      return;
    }
    void (async () => {
      try {
        const raw = await opts.local.localAvailability();
        const availability: Record<string, boolean> = {};
        if (isRecord(raw)) {
          for (const [name, value] of Object.entries(raw)) availability[name] = value === true;
        }
        sendJson(res, 200, availability);
      } catch {
        sendJson(res, 503, { ok: false, error: 'local_voice_unavailable' });
      }
    })();
  };
}

export function speechPlugin(options: SpeechPluginOptions = {}): Plugin {
  const opts = resolveOptions(options);
  const attached = new WeakSet<HttpServer>();
  const middleware = localVoiceMiddleware(opts);
  const attach = (server: HttpServer | null | undefined): void => {
    if (!server || attached.has(server)) return;
    attached.add(server);
    const wss = new WebSocketServer({
      noServer: true,
      clientTracking: true,
      perMessageDeflate: false,
      maxPayload: MAX_CLIENT_PAYLOAD,
      handleProtocols: (protocols) => (protocols.has(PROTOCOL) ? PROTOCOL : false),
    });
    wss.on('error', () => undefined);
    wss.on('wsClientError', (_error, socket) => {
      if (!socket.destroyed) socket.destroy();
    });
    wss.on('connection', (client, req) => {
      const url = requestUrl(req);
      const model = url ? parseModel(url) : null;
      if (!model || isLocalModel(model)) {
        quiet(() => client.close(1008, 'unsupported message'));
        return;
      }
      handleRelay(client, model, opts);
    });
    const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
      const url = requestUrl(req);
      if (!url || url.pathname !== SPEECH_PATH) return;
      const verdict = verifyUpgrade(req, url);
      if (!verdict.ok) {
        rejectUpgrade(socket, verdict.status, verdict.text);
        return;
      }
      if (isLocalModel(verdict.model)) {
        const localModel = verdict.model;
        const refine = verdict.refine && localModel === 'moonshine';
        try {
          wss.handleUpgrade(req, socket, head, (client) => {
            try { opts.local.handleLocal(client, localModel, refine); } catch { quiet(() => client.terminate()); }
          });
        } catch {
          rejectUpgrade(socket, 400, 'Bad Request');
        }
        return;
      }
      try {
        wss.handleUpgrade(req, socket, head, (client) => wss.emit('connection', client, req));
      } catch {
        rejectUpgrade(socket, 400, 'Bad Request');
      }
    };
    server.on('upgrade', onUpgrade);
    server.once('close', () => {
      server.off('upgrade', onUpgrade);
      for (const client of wss.clients) quiet(() => client.terminate());
      wss.close();
      attached.delete(server);
    });
  };
  return {
    name: 'spoke-speech-proxy',
    configureServer(server) {
      server.middlewares.use(middleware);
      attach(server.httpServer);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
      attach(server.httpServer);
    },
  };
}
