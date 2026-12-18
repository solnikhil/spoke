import {
  CONTEXT_MESSAGE_TYPE,
  CONTEXT_POLL_MS,
  GeminiAudioPlayer,
  GeminiLiveTranscript,
  GeminiTranscript,
  boundContext,
  type GeminiLiveUpdate,
  type SpeechResultEventLike,
} from './geminiVoice.ts';
import { openMicrophone } from './microphone.ts';

export type {
  SpeechAlternativeLike,
  SpeechResultEventLike,
  SpeechResultLike,
  SpeechResultListLike,
} from './geminiVoice.ts';

const SUBPROTOCOL = 'spoke-pcm-v1';
const WORKLET_URL = '/pcm.js';
const STOP_GRACE_MS = 3000;
const MAX_SOCKET_BUFFER = 128 * 1024;

export const SPEECH_MODELS = [
  'flux',
  'nova-3',
  'gemini-stt',
  'gemini-live',
  'moonshine',
  'whisper',
  'parakeet',
] as const;

export type DeepgramModel = (typeof SPEECH_MODELS)[number];

const speechUrl = (model: DeepgramModel, refine: boolean) =>
  `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/__spoke/speech?model=${encodeURIComponent(model)}${model === 'moonshine' && refine ? '&refine=1' : ''}`;

let standby: { socket: WebSocket; url: string; timer: ReturnType<typeof setTimeout> } | undefined;

export function releaseStandby() {
  if (!standby) return;
  clearTimeout(standby.timer);
  standby.socket.close();
  standby = undefined;
}

export function prepareLocalVoice(model: DeepgramModel | 'browser', refine = false) {
  if (model !== 'moonshine' && model !== 'whisper' && model !== 'parakeet') return;
  const url = speechUrl(model, refine);
  if (standby?.url === url && standby.socket.readyState < WebSocket.CLOSING) return;
  releaseStandby();
  try {
    const socket = new WebSocket(url, SUBPROTOCOL);
    standby = { socket, url, timer: setTimeout(releaseStandby, 12000) };
  } catch {}
}

interface Slot { text: string; isFinal: boolean; turn: number | null }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function textOf(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}
function quiet(action: () => void): void {
  try { action(); } catch {}
}

export class DeepgramTranscript {
  private slots: Slot[] = [];
  private interimIndex: number | null = null;
  private lastFinalTurn: number | null = null;

  reset(): void {
    this.slots = [];
    this.interimIndex = null;
    this.lastFinalTurn = null;
  }
  handle(message: unknown): SpeechResultEventLike | null {
    if (!isRecord(message)) return null;
    const type = typeof message.type === 'string' ? message.type : '';
    if (type === 'TurnInfo') return this.flux(message);
    return type === 'Results' || (type === '' && isRecord(message.channel)) ? this.nova(message) : null;
  }
  private emit(index: number): SpeechResultEventLike {
    const results = this.slots.map((slot) => ({ isFinal: slot.isFinal, length: 1, 0: { transcript: slot.text } }));
    return { resultIndex: index, results };
  }
  private put(index: number | null, text: string, isFinal: boolean, turn: number | null): number {
    if (index === null) {
      this.slots.push({ text, isFinal, turn });
      return this.slots.length - 1;
    }
    const slot = this.slots[index];
    slot.text = text;
    slot.isFinal = isFinal;
    return index;
  }
  private flux(message: Record<string, unknown>): SpeechResultEventLike | null {
    const event = typeof message.event === 'string' ? message.event : '';
    const turn = typeof message.turn_index === 'number' && Number.isFinite(message.turn_index) ? message.turn_index : null;
    const text = textOf(message.transcript);
    if (turn !== null && this.lastFinalTurn !== null && turn <= this.lastFinalTurn) return null;
    if (event === 'EndOfTurn') {
      let index = this.interimIndex;
      if (index !== null && turn !== null && this.slots[index].turn !== turn) index = null;
      if (turn !== null) this.lastFinalTurn = turn;
      if (!text) {
        if (index === null) return null;
        this.interimIndex = null;
        this.slots[index].text = '';
        return this.emit(index);
      }
      this.interimIndex = null;
      return this.emit(this.put(index, text, true, turn));
    }
    if (!['StartOfTurn', 'Update', 'EagerEndOfTurn', 'TurnResumed'].includes(event) || !text) return null;
    let index = this.interimIndex;
    if (index !== null && turn !== null && this.slots[index].turn !== turn) index = null;
    this.interimIndex = this.put(index, text, false, turn);
    return this.emit(this.interimIndex);
  }
  private nova(message: Record<string, unknown>): SpeechResultEventLike | null {
    const channel = message.channel;
    if (!isRecord(channel) || !Array.isArray(channel.alternatives)) return null;
    const first = channel.alternatives[0];
    if (!isRecord(first) || typeof first.transcript !== 'string') return null;
    const text = first.transcript.trim();
    const isFinal = message.is_final === true;
    if (!text) {
      if (this.interimIndex === null) return null;
      const index = this.interimIndex;
      this.slots[index].text = '';
      if (isFinal) this.interimIndex = null;
      return this.emit(index);
    }
    const index = this.put(this.interimIndex, text, isFinal, null);
    this.interimIndex = isFinal ? null : index;
    return this.emit(index);
  }
}

class RecognitionFailure extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RecognitionFailure';
    this.code = code;
  }
}

type GeminiKind = 'stt' | 'live' | null;

interface Session {
  state: 'starting' | 'running' | 'stopping' | 'ended';
  ws: WebSocket | null;
  stream: MediaStream | null;
  ctx: AudioContext | null;
  node: AudioWorkletNode | null;
  source: MediaStreamAudioSourceNode | null;
  sink: GainNode | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  contextTimer: ReturnType<typeof setInterval> | null;
  player: GeminiAudioPlayer | null;
  live: GeminiLiveTranscript | null;
  stt: GeminiTranscript | null;
  gemini: GeminiKind;
  sentContext: string;
  cleaned: boolean;
}

function mediaErrorCode(error: unknown): string {
  const name = isRecord(error) && typeof error.name === 'string' ? error.name : '';
  return name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError' ? 'not-allowed' : 'audio-capture';
}

function geminiKindOf(model: DeepgramModel): GeminiKind {
  return model === 'gemini-stt' ? 'stt' : model === 'gemini-live' ? 'live' : null;
}

export class DeepgramRecognition {
  continuous = true;
  interimResults = true;
  lang = 'en-US';
  maxAlternatives = 1;
  onstart: (() => void) | null = null;
  onresult: ((event: SpeechResultEventLike) => void) | null = null;
  onerror: ((event: { error: string; message?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  getContext?: () => string;
  onLevel?: (level: number) => void;
  readonly model: DeepgramModel;
  private current: Session | null = null;
  private readonly transcript = new DeepgramTranscript();

  readonly microphone: string;
  readonly refine: boolean;

  constructor(model: DeepgramModel = 'flux', microphone = '', refine = false) {
    if (!(SPEECH_MODELS as readonly string[]).includes(model)) throw new RangeError('Unsupported speech model.');
    this.model = model;
    this.microphone = microphone;
    this.refine = model === 'moonshine' && refine;
  }

  syncContext(): void {
    const session = this.current;
    if (!session || session.gemini !== 'live') return;
    this.sendContext(session);
  }

  start(): void {
    const previous = this.current;
    if (previous && (previous.state === 'starting' || previous.state === 'running')) {
      throw Object.assign(new Error('Recognition has already started.'), { name: 'InvalidStateError' });
    }
    if (previous) this.finish(previous, null, false);
    this.transcript.reset();
    const gemini = geminiKindOf(this.model);
    const session: Session = {
      state: 'starting',
      ws: null,
      stream: null,
      ctx: null,
      node: null,
      source: null,
      sink: null,
      stopTimer: null,
      contextTimer: null,
      player: gemini === 'live' ? new GeminiAudioPlayer() : null,
      live: gemini === 'live' ? new GeminiLiveTranscript() : null,
      stt: gemini === 'stt' ? new GeminiTranscript() : null,
      gemini,
      sentContext: '',
      cleaned: false,
    };
    this.current = session;
    void this.open(session);
  }

  stop(): void {
    const session = this.current;
    if (!session) return;
    if (session.state === 'starting') {
      this.finish(session, null);
      return;
    }
    if (session.state !== 'running') return;
    session.state = 'stopping';
    const port = session.node?.port;
    if (port?.postMessage) {
      const stream = session.stream;
      session.stream = null;
      if (stream) for (const track of stream.getTracks()) quiet(() => track.stop());
      session.stopTimer = setTimeout(() => this.closeStream(session), 150);
      try {
        port.postMessage('flush');
        return;
      } catch {
        this.closeStream(session);
        return;
      }
    }
    this.closeStream(session);
  }

  private closeStream(session: Session): void {
    if (this.current !== session || session.state !== 'stopping') return;
    if (session.stopTimer !== null) clearTimeout(session.stopTimer);
    this.releaseCapture(session);
    const ws = session.ws;
    let sent = false;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ type: 'CloseStream' })); sent = true; } catch { sent = false; }
    }
    if (!sent) {
      this.finish(session, null);
      return;
    }
    session.stopTimer = setTimeout(() => { session.stopTimer = null; this.finish(session, null); }, this.refine ? 12000 : STOP_GRACE_MS);
  }

  abort(): void {
    const session = this.current;
    if (session) this.finish(session, null);
  }

  private sendContext(session: Session): void {
    if (this.current !== session || session.gemini !== 'live') return;
    if (session.state !== 'starting' && session.state !== 'running') return;
    const ws = session.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    let text = '';
    try {
      text = boundContext(typeof this.getContext === 'function' ? this.getContext() : '');
    } catch {
      text = '';
    }
    if (!text || text === session.sentContext) return;
    try {
      ws.send(JSON.stringify({ type: CONTEXT_MESSAGE_TYPE, text }));
      session.sentContext = text;
    } catch {
      void 0;
    }
  }

  private async open(session: Session): Promise<void> {
    try {
      const [ws, stream] = await Promise.all([this.connect(session), this.openMedia(session)]);
      if (this.current !== session || session.state !== 'starting') return;
      await this.startAudio(session, stream, ws);
    } catch (error) {
      if (this.current !== session) return;
      const failure = error instanceof RecognitionFailure ? error : new RecognitionFailure('audio-capture', 'capture failed');
      this.finish(session, failure);
    }
  }

  private connect(session: Session): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      let ws: WebSocket;
      const url = speechUrl(this.model, this.refine);
      if (standby?.url === url && standby.socket.readyState < WebSocket.CLOSING) {
        ws = standby.socket;
        clearTimeout(standby.timer);
        standby = undefined;
      } else {
        try { ws = new WebSocket(url, SUBPROTOCOL); } catch { reject(new RecognitionFailure('network', 'connection failed')); return; }
      }
      session.ws = ws;
      ws.binaryType = 'arraybuffer';
      let opened = false;
      const connected = () => {
        if (this.current !== session || session.state !== 'starting') {
          quiet(() => ws.close(1000));
          reject(new RecognitionFailure('aborted', 'stopped'));
          return;
        }
        opened = true;
        if (session.gemini === 'live') {
          this.sendContext(session);
          session.contextTimer = setInterval(() => {
            if (this.current === session) this.sendContext(session);
          }, CONTEXT_POLL_MS);
        }
        resolve(ws);
      };
      ws.onopen = connected;
      if (ws.readyState === WebSocket.OPEN) connected();
      ws.onerror = () => {
        const failure = new RecognitionFailure('network', 'connection failed');
        if (opened) this.finish(session, failure);
        else reject(failure);
      };
      ws.onclose = (event) => {
        if (!opened) {
          reject(new RecognitionFailure('network', 'connection closed'));
          return;
        }
        if (session.state === 'stopping' || event.code === 1000) this.finish(session, null);
        else this.finish(session, new RecognitionFailure('network', 'connection closed'));
      };
      ws.onmessage = (event) => {
        if (this.current === session) this.receive(session, event.data);
      };
    });
  }

  private async openMedia(session: Session): Promise<MediaStream> {
    const devices = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
    if (!devices || typeof devices.getUserMedia !== 'function') throw new RecognitionFailure('audio-capture', 'microphone unavailable');
    let stream: MediaStream;
    try {
      stream = await openMicrophone(this.microphone);
    } catch (error) {
      throw new RecognitionFailure(mediaErrorCode(error), 'microphone failed');
    }
    if (this.current !== session || session.cleaned || session.state !== 'starting') {
      for (const track of stream.getTracks()) quiet(() => track.stop());
      throw new RecognitionFailure('aborted', 'stopped');
    }
    session.stream = stream;
    for (const track of stream.getTracks()) {
      track.onended = () => this.finish(session, new RecognitionFailure('audio-capture', 'microphone disconnected'));
    }
    return stream;
  }

  private async startAudio(session: Session, stream: MediaStream, ws: WebSocket): Promise<void> {
    const Ctor: typeof AudioContext | undefined =
      typeof AudioContext !== 'undefined' ? AudioContext : (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) throw new RecognitionFailure('audio-capture', 'capture unsupported');
    try {
      session.player?.prepare();
      const ctx = new Ctor();
      session.ctx = ctx;
      await ctx.audioWorklet.addModule(WORKLET_URL);
      if (this.current !== session || session.state !== 'starting') return;
      await ctx.resume();
      if (this.current !== session || session.state !== 'starting') return;
      const source = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'spoke-pcm');
      const sink = ctx.createGain();
      sink.gain.value = 0;
      source.connect(node);
      node.connect(sink);
      sink.connect(ctx.destination);
      session.source = source;
      session.node = node;
      session.sink = sink;
      node.port.onmessage = (event: MessageEvent) => {
        if (this.current !== session || session.node !== node) return;
        const frame = event.data;
        if (session.state === 'stopping' && frame === 'flushed') return this.closeStream(session);
        if (session.state !== 'running' && session.state !== 'stopping') return;
        if (this.onLevel && frame instanceof ArrayBuffer && frame.byteLength >= 2) {
          const samples = new Int16Array(frame);
          const rms = Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
          this.onLevel(Math.min(1, Math.sqrt(rms / 6000)));
        }
        if (!(frame instanceof ArrayBuffer) || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > MAX_SOCKET_BUFFER) return;
        try { ws.send(frame); } catch { this.finish(session, new RecognitionFailure('network', 'connection failed')); }
      };
      node.onprocessorerror = () => this.finish(session, new RecognitionFailure('audio-capture', 'audio processing stopped'));
      session.state = 'running';
    } catch {
      throw new RecognitionFailure('audio-capture', 'capture failed');
    }
    quiet(() => this.onstart?.());
  }

  private receive(session: Session, data: unknown): void {
    if (typeof data !== 'string') return;
    if (session.state !== 'running' && session.state !== 'stopping') return;
    let message: unknown;
    try { message = JSON.parse(data) as unknown; } catch { return; }
    if (isRecord(message) && (message.type === 'Error' || message.type === 'FatalError' || message.error !== undefined)) {
      this.finish(session, new RecognitionFailure('network', 'speech service error'));
      return;
    }
    if (session.live) {
      const update = session.live.handle(message);
      if (update) this.applyLive(session, update);
      return;
    }
    const event = session.stt ? session.stt.handle(message) : this.transcript.handle(message);
    if (event) quiet(() => this.onresult?.(event));
  }

  private applyLive(session: Session, update: GeminiLiveUpdate): void {
    const speech = update.speech;
    if (speech) quiet(() => this.onresult?.(speech));
    const player = session.player;
    if (player) {
      if (update.interrupted) player.cancel();
      for (const chunk of update.audio) player.enqueue(chunk);
    }
    if (update.goAway) this.finish(session, null);
  }

  private releaseCapture(session: Session): void {
    const { node, source, sink, ctx, stream } = session;
    session.node = session.source = session.sink = session.ctx = session.stream = null;
    if (stream) for (const track of stream.getTracks()) quiet(() => track.stop());
    if (node) {
      node.port.onmessage = null;
      node.onprocessorerror = null;
      quiet(() => node.port.close());
      quiet(() => node.disconnect());
    }
    if (source) quiet(() => source.disconnect());
    if (sink) quiet(() => sink.disconnect());
    if (ctx) quiet(() => void ctx.close().catch(() => undefined));
  }

  private teardown(session: Session): void {
    if (session.cleaned) return;
    session.cleaned = true;
    if (session.stopTimer !== null) { clearTimeout(session.stopTimer); session.stopTimer = null; }
    if (session.contextTimer !== null) { clearInterval(session.contextTimer); session.contextTimer = null; }
    const player = session.player;
    session.player = null;
    if (player) player.close();
    session.live = null;
    session.stt = null;
    this.releaseCapture(session);
    const ws = session.ws;
    session.ws = null;
    if (!ws) return;
    ws.onopen = ws.onerror = ws.onmessage = ws.onclose = null;
    quiet(() => { if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close(1000); });
  }

  private finish(session: Session, failure: RecognitionFailure | null, notify = true): void {
    if (session.state === 'ended') return;
    session.state = 'ended';
    const wasCurrent = this.current === session;
    if (wasCurrent) this.current = null;
    this.teardown(session);
    if (!notify || !wasCurrent) return;
    queueMicrotask(() => {
      if (failure && failure.code !== 'aborted') quiet(() => this.onerror?.({ error: failure.code, message: failure.message }));
      quiet(() => this.onend?.());
    });
  }
}
