import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  AudioLines,
  Bird,
  Check,
  Copy,
  Cpu,
  Gem,
  Globe,
  LoaderCircle,
  Lock,
  Mic,
  Moon,
  Radio,
  ShieldCheck,
  Sparkles,
  Terminal,
  Waves,
  Wind,
  Zap,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import './providerSetup.css';

export type EngineId = 'nexus' | 'gemini' | 'local';
export type VoiceId =
  | 'moonshine'
  | 'whisper'
  | 'parakeet'
  | 'gemini-stt'
  | 'gemini-live'
  | 'browser'
  | 'flux'
  | 'nova-3';

export interface ProviderPrefs {
  engine: EngineId;
  voice: VoiceId;
  previewTyping?: boolean;
}

export type ProviderAvailability = Record<string, boolean>;

export interface ProvidersState {
  temporary: boolean;
  refresh: () => void;
  prefs: ProviderPrefs;
  applyPrefs: (patch: Partial<ProviderPrefs>) => void;
  available: ProviderAvailability;
  ready: boolean;
}

export interface ProviderSettingsProps {
  refresh?: () => void;
  prefs: ProviderPrefs;
  applyPrefs: (patch: Partial<ProviderPrefs>) => void;
  available: ProviderAvailability;
  ready: boolean;
}

const V2_KEY = 'spoke.providers.v2';
const V1_KEY = 'spoke.providers.v1';
const ENGINES_URL = '/__spoke/engines';
const LOCAL_VOICE_URL = '/__spoke/local-voice';
const PROVIDERS_URL = '/__spoke/providers';

const ENGINES: readonly EngineId[] = ['nexus', 'gemini', 'local'];
const VOICES: readonly VoiceId[] = [
  'moonshine',
  'whisper',
  'parakeet',
  'gemini-stt',
  'gemini-live',
  'browser',
  'flux',
  'nova-3',
];

const VOICE_LABEL: Record<VoiceId, string> = {
  moonshine: 'Moonshine',
  whisper: 'Whisper',
  parakeet: 'Parakeet',
  'gemini-stt': 'Gemini STT',
  'gemini-live': 'Gemini Live',
  browser: 'Browser voice',
  flux: 'Deepgram Flux',
  'nova-3': 'Deepgram Nova-3',
};

type ProbeKey = 'engines' | 'local' | 'providers';
type ProbeStatus = 'loading' | 'ok' | 'error';
type Probe = Record<ProbeKey, ProbeStatus>;
type Flags = Record<string, boolean>;

const runtime: { engine: EngineId; probe: Probe } = {
  engine: 'local',
  probe: { engines: 'loading', local: 'loading', providers: 'loading' },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEngine(value: unknown): value is EngineId {
  return typeof value === 'string' && (ENGINES as readonly string[]).includes(value);
}

function isVoice(value: unknown): value is VoiceId {
  return typeof value === 'string' && (VOICES as readonly string[]).includes(value);
}

function baseAvailable(): ProviderAvailability {
  return {
    nexus: false,
    gemini: false,
    local: true,
    moonshine: false,
    whisper: false,
    parakeet: false,
    'gemini-stt': false,
    'gemini-live': false,
    browser: true,
    flux: false,
    'nova-3': false,
  };
}

function buildAvailable(engines: Flags, local: Flags, providers: Flags): ProviderAvailability {
  return {
    nexus: engines.nexus === true,
    gemini: engines.gemini === true,
    local: true,
    moonshine: local.moonshine === true,
    whisper: local.whisper === true,
    parakeet: local.parakeet === true,
    'gemini-stt': engines.gemini === true,
    'gemini-live': engines.gemini === true,
    browser: true,
    flux: providers.deepgram === true,
    'nova-3': providers.deepgram === true,
  };
}

function preferredEngine(available: ProviderAvailability): EngineId {
  if (available.nexus === true) return 'nexus';
  if (available.gemini === true) return 'gemini';
  return 'local';
}

function preferredVoice(available: ProviderAvailability): VoiceId {
  return available.moonshine === true ? 'moonshine' : 'browser';
}

type StoredPrefs = { engine: EngineId | null; voice: VoiceId | null; previewTyping?: boolean };

function readRecord(key: string): Record<string, unknown> | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeV2(engine: EngineId | null, voice: VoiceId | null, previewTyping = false): boolean {
  try {
    const payload: Record<string, string | boolean> = {};
    if (engine) payload.engine = engine;
    if (voice) payload.voice = voice;
    if (previewTyping) payload.previewTyping = true;
    window.localStorage.setItem(V2_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function loadExplicit(): StoredPrefs {
  const v2 = readRecord(V2_KEY);
  if (v2) {
    return {
      engine: isEngine(v2.engine) ? v2.engine : null,
      voice: isVoice(v2.voice) ? v2.voice : null,
      previewTyping: v2.previewTyping === true && (v2.engine === 'nexus' || v2.engine === 'gemini'),
    };
  }
  const v1 = readRecord(V1_KEY);
  if (!v1) return { engine: null, voice: null };
  const engine: EngineId | null =
    v1.fireworks === true ? 'nexus' : v1.fireworks === false ? 'local' : null;
  const voice: VoiceId | null =
    v1.voice === 'browser' || v1.voice === 'flux' || v1.voice === 'nova-3' ? v1.voice : null;
  if (engine !== null || voice !== null) writeV2(engine, voice);
  return { engine, voice };
}

async function getFlags(url: string, keys: readonly string[]): Promise<Flags | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(6000),
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (!isRecord(data)) return null;
    const flags: Flags = {};
    for (const key of keys) flags[key] = data[key] === true;
    return flags;
  } catch {
    return null;
  }
}

export function useProviders(): ProvidersState {
  const [temporary, setTemporary] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [available, setAvailable] = useState<ProviderAvailability>(baseAvailable);
  const [ready, setReady] = useState(false);
  const [stored, setStored] = useState<StoredPrefs>(loadExplicit);
  const storedRef = useRef(stored);
  storedRef.current = stored;
  const availableRef = useRef(available);
  availableRef.current = available;

  const prefs = useMemo<ProviderPrefs>(
    () => ({
      engine: stored.engine ?? preferredEngine(available),
      voice: stored.voice ?? preferredVoice(available),
      previewTyping: stored.previewTyping === true,
    }),
    [stored, available],
  );
  runtime.engine = prefs.engine;

  useEffect(() => {
    let alive = true;
    runtime.probe = { engines: 'loading', local: 'loading', providers: 'loading' };
    const load = async () => {
      const [engines, local, providers] = await Promise.all([
        getFlags(ENGINES_URL, ['nexus', 'gemini']),
        getFlags(LOCAL_VOICE_URL, ['moonshine', 'whisper', 'parakeet']),
        getFlags(PROVIDERS_URL, ['fireworks', 'deepgram']),
      ]);
      if (!alive) return;
      runtime.probe = {
        engines: engines ? 'ok' : 'error',
        local: local ? 'ok' : 'error',
        providers: providers ? 'ok' : 'error',
      };
      setAvailable(buildAvailable(engines ?? {}, local ?? {}, providers ?? {}));
      setReady(true);
    };
    void load();
    return () => {
      alive = false;
    };
  }, [attempt]);

  const applyPrefs = useCallback((patch: Partial<ProviderPrefs>) => {
    const prev = storedRef.current;
    const current: ProviderPrefs = {
      engine: prev.engine ?? preferredEngine(availableRef.current),
      voice: prev.voice ?? preferredVoice(availableRef.current),
    };
    const engine = isEngine(patch.engine) ? patch.engine : current.engine;
    const voice = isVoice(patch.voice) ? patch.voice : current.voice;
    const previewTyping = engine !== 'local' && (patch.previewTyping ?? (engine === prev.engine && !!prev.previewTyping));
    if (prev.engine === engine && prev.voice === voice && !!prev.previewTyping === previewTyping) return;
    const next: StoredPrefs = { engine, voice, previewTyping };
    storedRef.current = next;
    setStored(next);
    setTemporary(!writeV2(engine, voice, previewTyping));
  }, []);

  return { prefs, applyPrefs, available, ready, temporary, refresh: () => {
    setReady(false);
    setAttempt(value => value + 1);
  } };
}

export function voiceLabel(id: VoiceId | string): string {
  return isVoice(id) ? VOICE_LABEL[id] : typeof id === 'string' && id ? id : 'Voice';
}

const VOICE_NOTICE_HEADS: Record<VoiceId, string> = {
  moonshine:
    'Moonshine runs on this computer, so your microphone audio never leaves this device and no model is downloaded when you press the mic. Partial words appear on the board as they are decoded, then settle into finished thoughts.',
  whisper:
    'Whisper runs on this computer, so your microphone audio never leaves this device and no model is downloaded when you press the mic. Partial words appear on the board as they are decoded, then settle into finished thoughts.',
  parakeet:
    'Parakeet runs on this computer, so your microphone audio never leaves this device and no model is downloaded when you press the mic. Partial words appear on the board as they are decoded, then settle into finished thoughts.',
  browser:
    'Browser voice uses your browser’s speech service to transcribe your microphone audio. Partial words appear on the board as you speak and settle into finished thoughts.',
  'gemini-stt':
    'Gemini STT sends your microphone audio to Google Gemini to be transcribed. Partial words appear on the board as they stream back and settle into finished thoughts.',
  'gemini-live':
    'Gemini Live streams your microphone audio to Google and receives this board’s context, and it can talk back through your speakers. Partial words appear on the board as you speak and settle into finished thoughts.',
  flux: 'Deepgram Flux streams your microphone audio to Deepgram to be transcribed. Partial words appear on the board as you speak and settle into finished thoughts.',
  'nova-3':
    'Deepgram Nova-3 streams your microphone audio to Deepgram to be transcribed. Partial words appear on the board as you speak and settle into finished thoughts.',
};

const GENERIC_VOICE_NOTICE =
  'Your microphone audio goes to the selected speech service to be transcribed. Partial words appear on the board as you speak and settle into finished thoughts.';

const HANDOFF_NOTICE =
  'A cloud writer receives the scope before review, plus the summary and decisions for fully included boards. Publishing and direct delivery require your approval.';

function boardAiNotice(engine: EngineId): string {
  if (engine === 'nexus') {
    return 'Nexus Auto (Fireworks) receives final captions, recent turns, board content and the current summary. Recall questions can include up to two older excerpts linked to accepted items on this board. Partial captions are sent only when voice previews are on.';
  }
  if (engine === 'gemini') {
    return 'Gemini receives final captions, recent turns, board content and the current summary. Partial captions are sent to the board AI only when voice previews are on.';
  }
  return 'Board edits use local rules. Your voice provider is a separate choice.';
}

export function voiceNotice(id: VoiceId | string, engine: EngineId = runtime.engine): string {
  const head = isVoice(id) ? VOICE_NOTICE_HEADS[id] : GENERIC_VOICE_NOTICE;
  return `${head} ${boardAiNotice(isEngine(engine) ? engine : 'local')} ${HANDOFF_NOTICE}`;
}

type VoiceMeta = {
  id: VoiceId;
  name: string;
  desc: string;
  icon: LucideIcon;
  status?: string;
  setup?: string;
  probe?: ProbeKey;
};

type EngineMeta = {
  id: EngineId;
  name: string;
  desc: string;
  icon: LucideIcon;
  tag?: string;
  status?: string;
  setup?: string;
  probe?: ProbeKey;
};

const DEVICE_VOICES: readonly VoiceMeta[] = [
  {
    id: 'moonshine',
    name: 'Moonshine',
    desc: 'Streaming English captions on this computer. Best for quick back-and-forth.',
    icon: Moon,
    status: 'Not installed',
    setup: './setup-voice.ps1 -Model moonshine',
    probe: 'local',
  },
  {
    id: 'whisper',
    name: 'Whisper',
    desc: 'Transcribes short windows of audio locally. Supports multilingual models.',
    icon: Wind,
    status: 'Not installed',
    setup: './setup-voice.ps1 -Model whisper',
    probe: 'local',
  },
  {
    id: 'parakeet',
    name: 'Parakeet',
    desc: 'Local speech recognition with NVIDIA Parakeet on CPU.',
    icon: Bird,
    status: 'Not installed',
    setup: './setup-voice.ps1 -Model parakeet',
    probe: 'local',
  },
];

const CLOUD_VOICES: readonly VoiceMeta[] = [
  {
    id: 'browser',
    name: 'Browser voice',
    desc: 'Your browser’s built-in speech recognition. Works without setup; audio goes to your browser’s speech service.',
    icon: Globe,
  },
  {
    id: 'gemini-stt',
    name: 'Gemini STT',
    desc: 'Google Gemini transcribes your speech. Audio goes to Google.',
    icon: AudioLines,
    status: 'Not configured',
    setup: './setup-provider.ps1 -Provider gemini',
    probe: 'engines',
  },
  {
    id: 'gemini-live',
    name: 'Gemini Live',
    desc: 'A live Gemini session that hears your board and talks back. Audio and board context go to Google.',
    icon: Radio,
    status: 'Not configured',
    setup: './setup-provider.ps1 -Provider gemini',
    probe: 'engines',
  },
  {
    id: 'flux',
    name: 'Deepgram Flux',
    desc: 'Deepgram’s low-latency streaming model. Audio goes to Deepgram.',
    icon: Zap,
    status: 'Not configured',
    setup: './setup-provider.ps1 -Provider deepgram',
    probe: 'providers',
  },
  {
    id: 'nova-3',
    name: 'Deepgram Nova-3',
    desc: 'Deepgram’s higher-accuracy model. Audio goes to Deepgram.',
    icon: Waves,
    status: 'Not configured',
    setup: './setup-provider.ps1 -Provider deepgram',
    probe: 'providers',
  },
];

const ENGINE_META: readonly EngineMeta[] = [
  {
    id: 'nexus',
    name: 'Nexus Auto',
    desc: 'Fireworks chooses the model. It receives partial captions, turns and board context.',
    icon: Sparkles,
    tag: 'Auto-routed',
    status: 'Not configured',
    setup: './setup-provider.ps1 -Provider fireworks',
    probe: 'engines',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    desc: 'Google receives partial captions, turns and board context to draw and summarize.',
    icon: Gem,
    status: 'Not configured',
    setup: './setup-provider.ps1 -Provider gemini',
    probe: 'engines',
  },
  {
    id: 'local',
    name: 'Local rules',
    desc: 'Basic editing without AI summaries. Choose an on-device voice to keep audio local too.',
    icon: Cpu,
    tag: 'On this device',
  },
];

function probeFailed(probe: ProbeKey | undefined): boolean {
  return probe !== undefined && runtime.probe[probe] === 'error';
}

const CHECK_HINT =
  'Couldn’t reach Spoke’s local server to check this. Start Spoke, then reopen this window.';

function voicePrivacy(id: string, ok: boolean, label: string): string {
  if (!ok) return `${label} isn’t available, so no microphone audio is sent until it’s set up.`;
  switch (id) {
    case 'moonshine':
    case 'whisper':
    case 'parakeet':
      return `${label} runs on this device. Microphone audio never leaves it.`;
    case 'browser':
      return 'Your browser’s speech service transcribes audio. Spoke’s server never receives it.';
    case 'gemini-stt':
      return 'Microphone audio is sent to Google Gemini to be transcribed.';
    case 'gemini-live':
      return 'Audio and board context are streamed to Gemini Live, which can talk back.';
    case 'flux':
    case 'nova-3':
      return 'Microphone audio is streamed to Deepgram to be transcribed.';
    default:
      return 'Microphone audio goes to the selected speech service.';
  }
}

function enginePrivacy(id: EngineId, ok: boolean): string {
  if (id === 'local') return boardAiNotice(id);
  if (!ok) return 'Not configured right now, so thoughts stay on local rules. Your choice is kept.';
  return boardAiNotice(id);
}

function tabIndexFor(
  order: readonly string[],
  selectedId: string,
  id: string,
  isEnabled: (id: string) => boolean,
): number {
  if (order.includes(selectedId)) return id === selectedId ? 0 : -1;
  return id === order.find(isEnabled) ? 0 : -1;
}

function moveInGroup(
  event: ReactKeyboardEvent<HTMLElement>,
  order: readonly string[],
  isEnabled: (id: string) => boolean,
  select: (id: string) => void,
): void {
  const step =
    event.key === 'ArrowDown' || event.key === 'ArrowRight'
      ? 1
      : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
        ? -1
        : 0;
  if (step === 0) return;
  const enabled = order.filter(isEnabled);
  if (enabled.length === 0) return;
  event.preventDefault();
  const focused =
    document.activeElement instanceof HTMLElement
      ? (document.activeElement.dataset.psOption ?? null)
      : null;
  const at = focused ? enabled.indexOf(focused) : -1;
  const next = at < 0 ? enabled[0] : enabled[(at + step + enabled.length) % enabled.length];
  const node = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[data-ps-option]'),
  ).find((el) => el.dataset.psOption === next);
  node?.focus();
  if (next !== focused) select(next);
}

function SetupStrip({ command, label }: { command: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const copy = () => {
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard?.writeText) return;
    clipboard.writeText(command).then(
      () => {
        setCopied(true);
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setCopied(false), 1800);
      },
      () => undefined,
    );
  };

  return (
    <div className="ps-cmd">
      <Terminal size={14} strokeWidth={2} aria-hidden="true" />
      <span className="ps-cmd-body">
        <span className="ps-cmd-tag">PowerShell</span>
        <code className="ps-code">{command}</code>
      </span>
      <button
        type="button"
        className="ps-copybtn"
        onClick={copy}
        aria-label={`Copy setup command for ${label}`}
      >
        {copied ? (
          <Check size={14} strokeWidth={2.5} aria-hidden="true" />
        ) : (
          <Copy size={14} strokeWidth={2.1} aria-hidden="true" />
        )}
      </button>
      <span className="ps-sr" role="status" aria-live="polite">
        {copied ? 'Copied' : ''}
      </span>
    </div>
  );
}

export function ProviderSettings({ prefs, applyPrefs, available, ready, refresh }: ProviderSettingsProps) {
  const baseId = useId();
  const voiceHeadingId = `${baseId}-voice`;
  const deviceGroupId = `${baseId}-device`;
  const cloudGroupId = `${baseId}-cloud`;
  const engineHeadingId = `${baseId}-engine`;
  const privacyHeadingId = `${baseId}-privacy`;

  const pending = !ready;
  const isOk = (id: string) => available[id] === true;
  const voiceEnabled = (id: string) => isOk(id) || prefs.voice === id;
  const engineEnabled = (id: string) => isOk(id) || prefs.engine === id;

  const deviceIds = DEVICE_VOICES.map((meta) => meta.id);
  const cloudIds = CLOUD_VOICES.map((meta) => meta.id);
  const engineIds = ENGINE_META.map((meta) => meta.id);

  const pickVoice = (id: string) => {
    if (isVoice(id)) applyPrefs({ voice: id });
  };
  const pickEngine = (id: string) => {
    if (isEngine(id)) applyPrefs({ engine: id });
  };

  const renderVoice = (meta: VoiceMeta, groupIds: readonly VoiceId[]) => {
    const selected = prefs.voice === meta.id;
    const ok = isOk(meta.id);
    const missing = ready && !ok;
    const checking = !ready && !ok;
    const disabled = !ok && !selected;
    const failed = probeFailed(meta.probe);
    const chip = ok ? null : checking ? 'Checking' : failed ? 'Unavailable' : (meta.status ?? 'Unavailable');
    const showDesc = ok || selected;
    const label = chip ? `${meta.name}, ${chip.toLowerCase()}` : meta.name;
    const Icon = meta.icon;

    return (
      <div
        key={meta.id}
        className={`ps-opt${selected ? ' is-selected' : ''}${missing ? ' is-missing' : ''}${disabled ? ' is-disabled' : ''}`}
      >
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          aria-label={label}
          disabled={disabled}
          tabIndex={tabIndexFor(groupIds, prefs.voice, meta.id, voiceEnabled)}
          data-ps-option={meta.id}
          className="ps-choice"
          onClick={() => applyPrefs({ voice: meta.id })}
          onKeyDown={(event) => moveInGroup(event, groupIds, voiceEnabled, pickVoice)}
        >
          <span className="ps-tile" aria-hidden="true">
            <Icon size={16} strokeWidth={2} />
          </span>
          <span className="ps-copy">
            <span className="ps-row">
              <span className="ps-name">{meta.name}</span>
              {chip ? <span className={`ps-chip${checking ? ' is-checking' : ''}`}>{chip}</span> : null}
            </span>
            {showDesc ? <span className="ps-desc">{meta.desc}</span> : null}
          </span>
          <span className="ps-radio" aria-hidden="true">
            {selected ? <Check size={12} strokeWidth={3} /> : null}
          </span>
        </button>
        {missing ? (
          <div className={`ps-help${selected ? ' is-warn' : ''}`}>
            {selected ? (
              <p className="ps-warn">
                <AlertCircle size={14} strokeWidth={2.2} aria-hidden="true" />
                <span>
                  Selected, but {meta.name} isn’t available right now. Spoke keeps your choice and
                  won’t send your audio anywhere else.
                </span>
              </p>
            ) : null}
            {failed ? (
              <p className="ps-hint">{CHECK_HINT}</p>
            ) : meta.setup ? (
              <SetupStrip command={meta.setup} label={meta.name} />
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderEngine = (meta: EngineMeta) => {
    const selected = prefs.engine === meta.id;
    const ok = isOk(meta.id);
    const missing = ready && !ok;
    const checking = !ready && !ok;
    const disabled = !ok && !selected;
    const failed = probeFailed(meta.probe);
    const chip = ok ? null : checking ? 'Checking' : failed ? 'Unavailable' : (meta.status ?? 'Unavailable');
    const showDesc = ok || selected;
    const label = chip ? `${meta.name}, ${chip.toLowerCase()}` : meta.name;
    const Icon = meta.icon;

    return (
      <div
        key={meta.id}
        className={`ps-opt${selected ? ' is-selected' : ''}${missing ? ' is-missing' : ''}${disabled ? ' is-disabled' : ''}`}
      >
        <button
          type="button"
          role="radio"
          aria-checked={selected}
          aria-label={label}
          disabled={disabled}
          tabIndex={tabIndexFor(engineIds, prefs.engine, meta.id, engineEnabled)}
          data-ps-option={meta.id}
          className="ps-choice"
          onClick={() => applyPrefs({ engine: meta.id })}
          onKeyDown={(event) => moveInGroup(event, engineIds, engineEnabled, pickEngine)}
        >
          <span className="ps-tile" aria-hidden="true">
            <Icon size={16} strokeWidth={2} />
          </span>
          <span className="ps-copy">
            <span className="ps-row">
              <span className="ps-name">{meta.name}</span>
              {meta.tag ? <span className="ps-tag">{meta.tag}</span> : null}
              {chip ? <span className={`ps-chip${checking ? ' is-checking' : ''}`}>{chip}</span> : null}
            </span>
            {showDesc ? <span className="ps-desc">{meta.desc}</span> : null}
          </span>
          <span className="ps-radio" aria-hidden="true">
            {selected ? <Check size={12} strokeWidth={3} /> : null}
          </span>
        </button>
        {missing ? (
          <div className={`ps-help${selected ? ' is-warn' : ''}`}>
            {selected ? (
              <p className="ps-warn">
                <AlertCircle size={14} strokeWidth={2.2} aria-hidden="true" />
                <span>
                  Selected, but {meta.name} isn’t configured on this server. Spoke keeps your choice;
                  until it’s set up, thoughts are applied with local rules.
                </span>
              </p>
            ) : null}
            {failed ? (
              <p className="ps-hint">{CHECK_HINT}</p>
            ) : meta.setup ? (
              <SetupStrip command={meta.setup} label={meta.name} />
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const voiceOk = isOk(prefs.voice);
  const engineOk = isOk(prefs.engine);
  const voiceName = voiceLabel(prefs.voice);
  const voiceLine = pending
    ? `Checking whether ${voiceName} is available on this server…`
    : voicePrivacy(prefs.voice, voiceOk, voiceName);
  const engineLine = pending
    ? 'Checking which board AI is configured on this server…'
    : enginePrivacy(prefs.engine, engineOk);

  return (
    <div className="ps">
      {ready && refresh && Object.values(runtime.probe).includes('error') &&
        <button className="btn" type="button" onClick={refresh}>Check availability again</button>}
      {pending ? (
        <div className="ps-checking" role="status">
          <LoaderCircle size={14} strokeWidth={2.2} aria-hidden="true" />
          <span>Checking what’s configured on this server…</span>
        </div>
      ) : null}

      <section className="ps-section" aria-labelledby={voiceHeadingId}>
        <div className="ps-head">
          <h3 className="ps-eyebrow" id={voiceHeadingId}>
            <Mic size={13} strokeWidth={2.4} aria-hidden="true" />
            <span>Voice</span>
          </h3>
          <p className="ps-sub">
            How Spoke turns speech into text. Partial words show on the board while you speak.
          </p>
        </div>

        <h4 className="ps-group" id={deviceGroupId}>
          <span>On this device</span>
          <span className="ps-group-note">Audio stays here</span>
        </h4>
        <div
          className="ps-options"
          role="radiogroup"
          aria-labelledby={deviceGroupId}
          onKeyDown={(event) => moveInGroup(event, deviceIds, voiceEnabled, pickVoice)}
        >
          {DEVICE_VOICES.map((meta) => renderVoice(meta, deviceIds))}
        </div>

        <h4 className="ps-group" id={cloudGroupId}>
          <span>Browser &amp; cloud</span>
          <span className="ps-group-note">Audio leaves this device</span>
        </h4>
        <div
          className="ps-options"
          role="radiogroup"
          aria-labelledby={cloudGroupId}
          onKeyDown={(event) => moveInGroup(event, cloudIds, voiceEnabled, pickVoice)}
        >
          {CLOUD_VOICES.map((meta) => renderVoice(meta, cloudIds))}
        </div>
      </section>

      <section className="ps-section" aria-labelledby={engineHeadingId}>
        <div className="ps-head">
          <h3 className="ps-eyebrow" id={engineHeadingId}>
            <Sparkles size={13} strokeWidth={2.4} aria-hidden="true" />
            <span>Board AI</span>
          </h3>
          <p className="ps-sub">What draws the diagram, updates your notebook and drafts the handoff.</p>
        </div>
        <div
          className="ps-options"
          role="radiogroup"
          aria-labelledby={engineHeadingId}
          onKeyDown={(event) => moveInGroup(event, engineIds, engineEnabled, pickEngine)}
        >
          {ENGINE_META.map((meta) => renderEngine(meta))}
        </div>
        {ready && engineOk && prefs.engine !== 'local' && (
          <label className="ps-typing">
            <input
              type="checkbox"
              checked={!!prefs.previewTyping}
              onChange={event => applyPrefs({ previewTyping: event.target.checked })}
            />
            <span>
              <strong>Preview as I type</strong>
              Send unsent drafts to {prefs.engine === 'nexus' ? 'Nexus Auto' : 'Gemini'} after a pause.
              Only submitted thoughts are saved. Previews can incur charges.
            </span>
          </label>
        )}
      </section>

      <section className="ps-section ps-section-last" aria-labelledby={privacyHeadingId}>
        <div className="ps-privacy">
          <h3 className="ps-eyebrow ps-eyebrow-soft" id={privacyHeadingId}>
            <ShieldCheck size={14} strokeWidth={2.3} aria-hidden="true" />
            <span>Privacy at a glance</span>
          </h3>
          <ul className="ps-privacy-list">
            <li>
              <span className="ps-privacy-icon" aria-hidden="true">
                <Mic size={13} strokeWidth={2.2} />
              </span>
              <span>
                <strong>Voice.</strong> {voiceLine}
              </span>
            </li>
            <li>
              <span className="ps-privacy-icon" aria-hidden="true">
                {prefs.engine === 'local' ? (
                  <Cpu size={13} strokeWidth={2.2} />
                ) : (
                  <Sparkles size={13} strokeWidth={2.2} />
                )}
              </span>
              <span>
                <strong>Board AI.</strong> {engineLine}
              </span>
            </li>
            <li>
              <span className="ps-privacy-icon" aria-hidden="true">
                <ArrowUpRight size={13} strokeWidth={2.2} />
              </span>
              <span>
                <strong>Handoffs.</strong> {HANDOFF_NOTICE}
              </span>
            </li>
          </ul>
        </div>
        <p className="ps-foot">
          <Lock size={12} strokeWidth={2.2} aria-hidden="true" />
          <span>
            Saved in this browser only. API keys are stored encrypted by Spoke’s server and never
            appear here.
          </span>
        </p>
      </section>
    </div>
  );
}
