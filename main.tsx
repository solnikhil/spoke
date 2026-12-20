import '@fontsource-variable/dm-sans';
import '@fontsource-variable/caveat';
import '@fontsource/kalam/400.css';
import '@fontsource/kalam/700.css';
import './editor.css';
import './dock.css';

import {
  StrictMode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import type { FormEvent, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  AlertCircle,
  ArrowUp,
  ChevronsUpDown,
  LayoutTemplate,
  MessageSquarePlus,
  ArrowLeftRight,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  Circle,
  CircleHelp,
  CloudOff,
  Copy,
  Diamond,
  Download,
  Eraser,
  Focus,
  FolderOpen,
  Hand,
  History,
  BookOpen,
  Info,
  Keyboard,
  Layers,
  List,
  LoaderCircle,
  Lock,
  Mic,
  Minus,
  MousePointer2,
  MoveUpRight,
  PanelLeft,
  PenLine,
  Pencil,
  Plus,
  Redo2,
  Scan,
  Settings,
  Sparkles,
  ShieldCheck,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import Canvas, { exportPNG, followArrows, type CanvasHandle } from './Surface.tsx';
import { example, palette } from './art.ts';
import { parseSpokenHandoff, resolveSpokenScope } from './handoffScope.ts';
import { captureStyles, captureText, noteDetails, presentationCommand, presentCapture, readCaptureStyle, recomposeNotes, type CaptureStyle } from './capture.ts';
import { mergeCanvasEdit, retired, workingBoard } from './workingBoard.ts';
import { expandSelection, interpret, toggleSelection, type Board, type Item } from './model.ts';
import { DeepgramRecognition, prepareLocalVoice, releaseStandby } from './deepgram.ts';
import { speechSpellings } from './speechDraft.ts';
import { openMicrophone, supportsSpeechTrack } from './microphone.ts';
import { useProviders, ProviderSettings, voiceLabel, voiceNotice } from './Providers.tsx';
import type { VoiceId } from './Providers.tsx';
import InsightView from './InsightView.tsx';
import { Navigator } from './Navigator.tsx';
import { Dock } from './Dock.tsx';
import { Starters, TemplateLibrary } from './Starters.tsx';
import { instantiate, type Exercise } from './brainstorm.ts';
import { importImage } from './boardImages.ts';
import { EditorSettings, useEditorPrefs } from './EditorSettings.tsx';
import { enqueueBackup, recoverBackup } from './vault.ts';
import {
  useStudio,
  ENGINE_LABEL,
  contentEqual,
  semanticSignature,
  stripInsight,
  type StudioAction,
  type StudioBoard,
  type StudioController,
  type Source,
  type NoticeAction,
  type NoticeKind,
} from './useStudio.tsx';
import { decisionSources, linkDecision, readMemory, type MemoryLink } from './projectMemory.ts';
import { restoreSnapshot, serializeWorkspace } from './workspaceHistory.ts';
import { resolveReference } from './references.ts';
import { modePrompt, thinkingQuestions } from './thinkingModes.ts';
import { compose } from './composition.ts';
import { newSession, VoiceBar, VoiceStats } from './VoiceBar.tsx';
import { Arrange, Search, Structure, Versions, WorkspaceSearch } from './WorkspaceTools.tsx';
import TopicView from './TopicView.tsx';
import { useBoardRecorder } from './boardRecorder.ts';
import { tidyBoard, wantsCleanup } from './tidyBoard.ts';
import { useBoardProgress } from './boardProgress.ts';

const Handoff = lazy(() => import('./Handoff.tsx'));
const T3Launch = lazy(() => import('./T3Launch.tsx'));
const STORAGE_KEY = 'spoke.workspace.v1';
const RECOVERY_KEY = 'spoke.recovery.v1';
const MIC_ACK_KEY = 'spoke.mic-disclosure.v1';
const MAX_HISTORY = 50;
const MAX_VOICE_CONTEXT_CHARS = 4000;

function voiceAckKey(voice: string, engine: string): string {
  return `${MIC_ACK_KEY}.${voice}.${engine}`;
}

const STATUSES = ['accepted', 'deferred', 'open', 'proposed', 'rejected'] as const;

const STATUS_LABEL: Record<string, string> = {
  accepted: 'Accepted',
  deferred: 'Deferred',
  open: 'Open',
  proposed: 'Proposed',
  rejected: 'Rejected',
};

const FALLBACK_COLORS = ['#FFF1D6', '#FFE2D1', '#E3F1E8', '#E4ECFA', '#F1E6F8', '#F6EBDD'];

const REJECTED_FILL = '#e5e7eb';

const KIND_FILLS: Record<string, string> = {
  actor: '#dcfce7',
  action: '#dbeafe',
  feature: '#ffedd5',
  constraint: '#fee2e2',
  question: '#fef9c3',
  goal: '#e0e7ff',
  note: '#f3e8ff',
};

function hexLuminance(hex: string): number {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return 0;
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

const LIGHT_PALETTE = Array.isArray(palette)
  ? palette.filter((color) => typeof color === 'string' && hexLuminance(color) > 0.62)
  : [];

const SWATCHES: string[] = LIGHT_PALETTE.length > 0 ? LIGHT_PALETTE.slice(0, 8) : FALLBACK_COLORS;
const COLOR_NAMES = ['White', 'Gray', 'Blue', 'Mint', 'Yellow', 'Peach', 'Pink', 'Lavender'];

const TOOLS: { id: string; label: string; key: string; hint: string; icon: LucideIcon }[] = [
  { id: 'select', label: 'Select', key: 'V', hint: 'Click or drag to select', icon: MousePointer2 },
  { id: 'hand', label: 'Hand', key: 'H', hint: 'Drag to move the paper', icon: Hand },
  { id: 'card', label: 'Rectangle', key: 'R', hint: 'Click or drag to draw a rectangle', icon: Square },
  { id: 'ellipse', label: 'Ellipse', key: 'O', hint: 'Drag to draw an ellipse', icon: Circle },
  { id: 'decision', label: 'Diamond', key: 'D', hint: 'Draw a decision', icon: Diamond },
  { id: 'arrow', label: 'Arrow', key: 'A', hint: 'Drag between shapes to connect them', icon: MoveUpRight },
  { id: 'pen', label: 'Draw', key: 'P', hint: 'Drag to draw freehand', icon: PenLine },
  { id: 'text', label: 'Text', key: 'T', hint: 'Click to write', icon: Type },
  { id: 'note', label: 'Sticky note', key: 'N', hint: 'Add a sticky note', icon: StickyNote },
  { id: 'eraser', label: 'Eraser', key: 'E', hint: 'Click an object to erase it', icon: Eraser },
];

const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent) ? '⌘' : 'Ctrl';

type SaveState = 'saved' | 'saving' | 'error';
type PanelTab = 'insight' | 'transcript' | 'outline' | 'history' | 'topics';

interface EditPulse {
  nonce: number;
  boardId: string;
  regen: boolean;
}

function nextPulse(state: AppState, boardId: string, regen: boolean): EditPulse {
  return { nonce: (state.editPulse?.nonce ?? 0) + 1, boardId, regen };
}

type LocalCommand =
  | 'cleanup'
  | 'undo'
  | 'redo'
  | 'delete'
  | 'select-all'
  | 'deselect'
  | 'fit'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'zoom-to'
  | 'mute'
  | 'handoff';

type HandoffDestination = 't3' | 'cursor' | 'claude-code' | 'codex';

const HANDOFF_DEST_LABELS: Record<HandoffDestination, string> = {
  t3: 'T3 Code',
  cursor: 'Cursor',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

interface TranscriptEntry {
  id: string;
  at: number;
  source: Source;
  text: string;
  changed: boolean;
  detail?: string;
  pending?: boolean;
}

interface Snapshot {
  label: string;
  at: number;
  board: Board;
}

interface BoardDoc {
  captureStyle?: CaptureStyle;
  versions?: Snapshot[];
  memory?: MemoryLink[];
  id: string;
  title: string;
  board: Board;
  transcript: TranscriptEntry[];
  past: Snapshot[];
  future: Snapshot[];
  createdAt: number;
  updatedAt: number;
}

interface Notice {
  id: string;
  kind: NoticeKind;
  message: string;
  action?: 'download-recovery' | NoticeAction;
}

interface LastOutcome {
  id: string;
  changed: boolean;
  error: string | null;
}

interface AppState {
  showRetired?: boolean;
  boards: BoardDoc[];
  activeId: string;
  selected: string[];
  saveState: SaveState;
  lastSavedAt: number | null;
  notice: Notice | null;
  lastOutcome: LastOutcome | null;
  editPulse: EditPulse | null;
}

type ModalState =
  | null
  | { type: 'privacy' }
  | { type: 'unsupported' }
  | { type: 'providers' }
  | { type: 'settings' }
  | { type: 'rename' }
  | { type: 'delete-board' }
  | { type: 'clear-transcripts' }
  | { type: 'search' }
  | { type: 'structure' }
  | { type: 'help' };

type Action =
  | { type: 'toggle-retired' }
  | { type: 'capture-style'; style: CaptureStyle; at: number }
  | { type: 'commit'; board: Board; label?: string; at: number }
  | { type: 'local-command'; id: string; text: string; source: Source; at: number; command: LocalCommand; detail?: string }
  | { type: 'select'; ids: string[] }
  | { type: 'switch-board'; id: string }
  | { type: 'new-board'; doc: BoardDoc }
  | { type: 'duplicate-board'; id: string; newId: string; at: number }
  | { type: 'rename-board'; id: string; title: string; at: number }
  | { type: 'delete-board'; id: string }
  | { type: 'clear-transcripts' }
  | { type: 'undo'; at: number }
  | { type: 'redo'; at: number }
  | { type: 'restore'; index: number; at: number }
  | { type: 'save-version'; label: string; at: number }
  | { type: 'restore-version'; version: Snapshot; at: number }
  | { type: 'delete-selected' }
  | { type: 'set-status'; status: string }
  | { type: 'set-color'; color: string }
  | { type: 'toggle-group'; groupId: string }
  | { type: 'dismiss-notice'; id: string }
  | { type: 'notice'; notice: Notice }
  | { type: 'save-state'; state: SaveState; at?: number }
  | StudioAction;

interface SpeechAlternativeLike {
  transcript: string;
}

interface SpeechResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: SpeechAlternativeLike;
}

interface SpeechResultListLike {
  readonly length: number;
  [index: number]: SpeechResultLike;
}

interface SpeechResultEventLike {
  resultIndex: number;
  results: SpeechResultListLike;
}

interface SpeechErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: (track?: MediaStreamTrack) => void;
  stop: () => void;
  abort: () => void;
  syncContext?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognition(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function uid(prefix: string): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return `${prefix}-${crypto.randomUUID()}`;
    }
  } catch {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function boardsEqual(a: Board, b: Board): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function shortText(text: string, max = 40): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? (status ? status.charAt(0).toUpperCase() + status.slice(1) : 'Open');
}

function kindLabel(kind: string): string {
  return kind ? kind.charAt(0).toUpperCase() + kind.slice(1) : 'Thought';
}

function kindIcon(kind: string): LucideIcon {
  if (kind === 'decision') return Diamond;
  if (kind === 'question') return CircleHelp;
  if (kind === 'constraint') return Lock;
  if (kind === 'note' || kind === 'action' || kind === 'feature' || kind === 'goal') return StickyNote;
  return Square;
}

type CommandMatch = { command: LocalCommand; destination?: HandoffDestination; target?: string };

const HANDOFF_CMD_RE =
  /^(?:hand ?off(?: (?:this|it|that|the|this board|the board)(?: board)?)?|hand (?:this|it|that|this board|the board) off|send (?:this|it|that|this board|the board)(?: off)?|send to .+|open (?:the )?(?:existing )?(?:handoff|hand off|handoff review|review))(?: to .+)?$/;

const STOP_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'for', 'and', 'or', 'with', 'on', 'in', 'at', 'by', 'from', 'is', 'are', 'it', 'this', 'that', 'my']);

function nameWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

function matchNamedItems(items: Item[], name: string): Item[] {
  const phrase = nameWords(name).join(' ');
  if (!phrase) return [];
  const wanted = nameWords(name).filter((w) => !STOP_WORDS.has(w));
  const scored: { item: Item; score: number }[] = [];
  for (const item of items) {
    if (item.status === 'rejected') continue;
    const words = nameWords(item.text);
    const itemPhrase = words.join(' ');
    if (!itemPhrase) continue;
    if (itemPhrase === phrase) {
      scored.push({ item, score: 3 });
      continue;
    }
    if (itemPhrase.includes(phrase) || phrase.includes(itemPhrase)) {
      scored.push({ item, score: 2 });
      continue;
    }
    if (wanted.length) {
      const pool = new Set(words);
      const hit = wanted.filter((w) => pool.has(w)).length / wanted.length;
      if (hit >= 0.5) scored.push({ item, score: hit });
    }
  }
  if (scored.length === 0) return [];
  const max = Math.max(...scored.map((entry) => entry.score));
  return scored.filter((entry) => entry.score === max).map((entry) => entry.item);
}

function handoffDestinationIn(text: string): HandoffDestination | undefined {
  if (/\bcursor\b/.test(text)) return 'cursor';
  if (/\bclaude\b/.test(text)) return 'claude-code';
  if (/\bt\s?3\b/.test(text)) return 't3';
  if (/\bcodex\b/.test(text)) return 'codex';
  return undefined;
}

function detectLocalCommand(text: string): CommandMatch | null {
  const spoken = parseSpokenHandoff(text);
  if (spoken) return { command: 'handoff', destination: spoken.destination, target: spoken.targets.join('\u001f') || undefined };
  if (wantsCleanup(text.trim().replace(/[.!?,;:]+$/, '').replace(/,\s*/g, ' '))) return { command: 'cleanup' };
  const t = text
    .toLowerCase()
    .replace(/[.!?,;:]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:(?:wait|no|actually|sorry|um|uh|ok|okay)[,\s]+)+/g, '')
    .trim();
  if (!t) return null;
  if (
    /^(undo|undo that|undo this|go back|step back|revert that|take that back|scratch that|scratch this|scratch it)$/.test(
      t,
    )
  ) {
    return { command: 'undo' };
  }
  if (/^(redo|redo that|redo this)$/.test(t)) return { command: 'redo' };
  if (
    /^(stop|stop listening|stop the mic|stop mic|mute|mute the mic|mute microphone|mute the microphone|turn off the mic|turn off the microphone|stop voice|pause listening|be quiet|quiet)$/.test(
      t,
    )
  ) {
    return { command: 'mute' };
  }
  if (
    /^(?:please\s+)?(?:ask(?: (?:them|him|her|it|the agent|an agent|the ai))? for a plan|request a plan|plan only)(?: only)?(?:\s+to\s+.+)?$/.test(
      t,
    )
  ) {
    return { command: 'handoff', destination: handoffDestinationIn(t) };
  }
  const normalized = t.replace(/\b(this|that) thing\b/, '$1').replace(/\bt[ -]three\b/, 't3');
  if (HANDOFF_CMD_RE.test(normalized)) return { command: 'handoff', destination: handoffDestinationIn(normalized) };
  if (/^(reset zoom|actual size|zoom to 100|zoom to 100 percent|100 percent)$/.test(t)) {
    return { command: 'zoom-reset' };
  }
  if (/^(fit board|fit to screen|fit the board|fit|recenter|center the board|show the whole board)$/.test(t)) {
    return { command: 'fit' };
  }
  if (/^(zoom in|zoom closer)$/.test(t)) return { command: 'zoom-in' };
  if (/^(zoom out|zoom further)$/.test(t)) return { command: 'zoom-out' };
  const zoomTo = /^(?:zoom (?:in )?(?:to|into|on)|focus on|center on|go to|take me to)\s+(.+)$/.exec(t);
  if (zoomTo) {
    const target = zoomTo[1].replace(/^(?:the|a|an)\s+/, '').trim();
    if (target && !/^(?:fit|board|the board|100|100 percent)$/.test(target)) {
      return { command: 'zoom-to', target };
    }
  }
  if (/^(select all|select everything)$/.test(t)) return { command: 'select-all' };
  if (/^(deselect|deselect all|clear selection|cancel selection|select nothing)$/.test(t)) {
    return { command: 'deselect' };
  }
  if (
    /^(delete|delete that|delete this|delete selected|delete the selection|delete selection|remove selected|remove that|remove this|trash that)$/.test(
      t,
    )
  ) {
    return { command: 'delete' };
  }
  return null;
}

function deleteFromBoard(board: Board, selected: string[]): { board: Board; items: number; edges: number } {
  const ids = new Set(selected);
  const items = followArrows(board.items.filter((item) => !ids.has(item.id)));
  const edges = board.edges.filter((edge) => !ids.has(edge.id) && !ids.has(edge.from) && !ids.has(edge.to));
  return {
    board: { ...board, items, edges },
    items: board.items.length - items.length,
    edges: board.edges.length - edges.length,
  };
}

function deleteLabel(items: number, edges: number): string {
  const parts: string[] = [];
  if (items > 0) parts.push(`${items} ${items === 1 ? 'thought' : 'thoughts'}`);
  if (edges > 0) parts.push(`${edges} ${edges === 1 ? 'connection' : 'connections'}`);
  return `Delete ${parts.join(' and ')}`;
}

function timeLabel(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  } catch {
    return '';
  }
}

function timestampLabel(ts: number): string {
  const date = new Date(ts);
  return Number.isNaN(date.getTime())
    ? 'Unknown time'
    : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' });
}

function formatRelative(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  try {
    return new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric' });
  } catch {
    return `${days}d ago`;
  }
}

function slugify(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'spoke-board';
}

function notice(kind: NoticeKind, message: string, action?: Notice['action']): Notice {
  return { id: uid('notice'), kind, message, action };
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isItem(value: unknown): value is Item {
  if (isRecord(value) && value.frames !== undefined && (!Array.isArray(value.frames) || value.frames.length > 6 ||
    !value.frames.every(frame => isRecord(frame) && typeof frame.id === 'string' && typeof frame.name === 'string'))) return false;
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.text === 'string' &&
    typeof value.x === 'number' &&
    Number.isFinite(value.x) &&
    typeof value.y === 'number' &&
    Number.isFinite(value.y) &&
    typeof value.w === 'number' &&
    Number.isFinite(value.w) &&
    typeof value.h === 'number' &&
    Number.isFinite(value.h) &&
    typeof value.color === 'string' &&
    typeof value.kind === 'string' &&
    typeof value.status === 'string' &&
    (value.group === undefined || typeof value.group === 'string')
  );
}

function isEdge(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.from === 'string' &&
    typeof value.to === 'string' &&
    (value.label === undefined || typeof value.label === 'string')
  );
}

function sanitizeBoard(raw: unknown): Board | null {
  if (!isRecord(raw) || !Array.isArray(raw.items) || !Array.isArray(raw.edges)) return null;
  for (const item of raw.items) {
    if (!isItem(item)) return null;
  }
  for (const edge of raw.edges) {
    if (!isEdge(edge)) return null;
  }
  return clone(raw as unknown as Board);
}

function isTranscriptEntry(value: unknown): value is TranscriptEntry {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.at === 'number' &&
    (value.source === 'typed' || value.source === 'voice') &&
    typeof value.text === 'string' &&
    typeof value.changed === 'boolean' &&
    (value.detail === undefined || typeof value.detail === 'string') &&
    (value.pending === undefined || typeof value.pending === 'boolean')
  );
}

function sanitizeSnapshots(raw: unknown, objects: unknown): Snapshot[] {
  if (!Array.isArray(raw)) return [];
  const result: Snapshot[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const board = sanitizeBoard(restoreSnapshot(entry.board, objects));
    if (!board) continue;
    result.push({
      label: typeof entry.label === 'string' && entry.label ? entry.label : 'Edit board',
      at: typeof entry.at === 'number' ? entry.at : Date.now(),
      board,
    });
  }
  return result.slice(-MAX_HISTORY);
}

function sanitizeDoc(raw: unknown): BoardDoc | null {
  if (!isRecord(raw)) return null;
  const board = sanitizeBoard(raw.board);
  if (!board) return null;
  const now = Date.now();
  const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : now;
  const transcript: TranscriptEntry[] = Array.isArray(raw.transcript)
    ? raw.transcript
        .filter(isTranscriptEntry)
        .map((entry) =>
          entry.pending
            ? { ...entry, pending: false, changed: false, detail: entry.detail ?? 'Interrupted when the tab closed' }
            : { ...entry },
        )
    : [];
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : uid('board'),
    captureStyle: readCaptureStyle(raw.captureStyle),
    title:
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 60)
        : 'Untitled board',
    board,
    transcript,
    memory: readMemory(raw.memory),
    past: sanitizeSnapshots(raw.past, raw.historyObjects),
    versions: sanitizeSnapshots(raw.versions, raw.historyObjects),
    future: sanitizeSnapshots(raw.future, raw.historyObjects),
    createdAt,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : createdAt,
  };
}

function createDoc(title: string, board: Board, at: number): BoardDoc {
  return {
    id: uid('board'),
    title,
    board,
    transcript: [],
    past: [],
    future: [],
    createdAt: at,
    updatedAt: at,
  };
}

function defaultState(): AppState {
  const at = Date.now();
  const blank = createDoc('Untitled board', { items: [], edges: [] }, at);
  const sample = createDoc('Pocket Kyoto', structuredClone(example), at);
  return {
    boards: [blank, sample],
    activeId: blank.id,
    selected: [],
    saveState: 'saved',
    lastSavedAt: at,
    notice: null,
    lastOutcome: null,
    editPulse: null,
  };
}

function stateFromRaw(raw: string): AppState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.boards)) return null;
    const boards: BoardDoc[] = [];
    for (const entry of parsed.boards) {
      const doc = sanitizeDoc(entry);
      if (doc) boards.push(doc);
    }
    if (boards.length === 0) return null;
    const seen = new Set<string>();
    for (const doc of boards) {
      if (seen.has(doc.id)) doc.id = uid('board');
      seen.add(doc.id);
    }
    const activeId =
      typeof parsed.activeId === 'string' && boards.some((doc) => doc.id === parsed.activeId)
        ? parsed.activeId
        : boards[0].id;
    return {
      boards,
      activeId,
      selected: [],
      saveState: 'saved',
      lastSavedAt: Math.max(...boards.map((doc) => doc.updatedAt)),
      notice: null,
      lastOutcome: null,
      editPulse: null,
    };
  } catch {
    return null;
  }
}

type LocalRead =
  | { kind: 'ok'; state: AppState }
  | { kind: 'blocked'; state: AppState }
  | { kind: 'missing' }
  | { kind: 'corrupt'; raw: string };

function readLocal(): LocalRead {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    const fresh = defaultState();
    fresh.saveState = 'error';
    fresh.notice = notice(
      'error',
      'This browser is blocking local storage, so changes won’t be saved after you close the tab.',
    );
    return { kind: 'blocked', state: fresh };
  }
  if (!raw) return { kind: 'missing' };
  const state = stateFromRaw(raw);
  if (state) return { kind: 'ok', state };
  return { kind: 'corrupt', raw };
}

async function loadInitialState(): Promise<AppState> {
  const local = readLocal();
  if (local.kind === 'ok') return local.state;
  if (local.kind === 'blocked') return local.state;
  let backup: string | null = null;
  try {
    backup = await recoverBackup();
  } catch {
    backup = null;
  }
  if (typeof backup === 'string' && backup) {
    const restored = stateFromRaw(backup);
    if (restored) {
      restored.notice = notice('info', 'Restored your workspace from a backup.');
      return restored;
    }
  }
  if (local.kind === 'missing') return defaultState();
  try {
    window.localStorage.setItem(RECOVERY_KEY, JSON.stringify({ savedAt: Date.now(), raw: local.raw }));
  } catch {
    void 0;
  }
  const fresh = defaultState();
  fresh.notice = notice(
    'error',
    'We couldn’t read your saved workspace, so Spoke opened a fresh one. A recovery copy was kept.',
    'download-recovery',
  );
  return fresh;
}

function pushHistory(doc: BoardDoc, nextBoard: Board, label: string, at: number): BoardDoc {
  const past = [...doc.past, { label, at, board: doc.board }].slice(-MAX_HISTORY);
  return { ...doc, board: nextBoard, past, future: [], updatedAt: at };
}

function filterSelection(selected: string[], board: Board): string[] {
  if (selected.length === 0) return selected;
  const ids = new Set(board.items.map((item) => item.id));
  for (const edge of board.edges) ids.add(edge.id);
  const next = selected.filter((id) => ids.has(id));
  return next.length === selected.length ? selected : next;
}

function replaceDoc(state: AppState, doc: BoardDoc): BoardDoc[] {
  return state.boards.map((entry) => (entry.id === doc.id ? doc : entry));
}

function activeDocOf(state: AppState): BoardDoc | undefined {
  return state.boards.find((entry) => entry.id === state.activeId) ?? state.boards[0];
}

function canToggleGroup(selected: string[], board: Board): boolean {
  const ids = new Set(selected);
  const chosen = board.items.filter((item) => ids.has(item.id));
  if (chosen.length === 0) return false;
  const shared = chosen[0].group;
  if (shared && chosen.every((item) => item.group === shared)) return true;
  return chosen.length > 1;
}

function reducer(state: AppState, action: Action): AppState {
  const next = updateState(state, action);
  if (next.activeId !== state.activeId) return { ...next, showRetired: false };
  if (next === state || next.showRetired || !next.selected.length) return next;
  const board = activeDocOf(next)?.board;
  if (!board || (next.selected === state.selected && board === activeDocOf(state)?.board && next.showRetired === state.showRetired)) return next;
  const selected = filterSelection(next.selected, workingBoard(board));
  if (selected === next.selected) return next;
  if (action.type === 'select') return { ...next, showRetired: true };
  return { ...next, selected };
}

function updateState(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'toggle-retired':
      return { ...state, showRetired: !state.showRetired };
    case 'capture-style': {
      const doc = activeDocOf(state);
      if (!doc || readCaptureStyle(doc.captureStyle) === action.style) return state;
      return { ...state, boards: replaceDoc(state, { ...doc, captureStyle: action.style, updatedAt: action.at }) };
    }
    case 'commit': {
      const doc = activeDocOf(state);
      if (!doc) return state;
      const nextBoard = sanitizeBoard(action.board);
      if (!nextBoard || boardsEqual(doc.board, nextBoard)) return state;
      const updated = pushHistory(doc, nextBoard, action.label ?? 'Edit board', action.at);
      return {
        ...state,
        boards: replaceDoc(state, updated),
        selected: filterSelection(state.selected, nextBoard),
        lastOutcome: null,
      };
    }

    case 'interpret': {
      const text = action.text.replace(/\s+/g, ' ').trim();
      if (!text) return state;
      const doc = activeDocOf(state);
      if (!doc) return state;
      const presentation = presentationCommand(doc.board, text, state.selected);
      if (presentation) {
        const changed = !boardsEqual(doc.board, presentation.board);
        const next = changed ? pushHistory(doc, { ...presentation.board, items: followArrows(presentation.board.items) }, text, action.at) : doc;
        const entry = { id: action.id, at: action.at, source: action.source, text, changed, detail: presentation.detail };
        return {
          ...state, boards: replaceDoc(state, { ...next, transcript: [...doc.transcript, entry], updatedAt: action.at }),
          notice: notice('info', presentation.detail), lastOutcome: { id: action.id, changed, error: null },
        };
      }
      let nextBoard: Board | null = null;
      let failure: string | null = null;
      try {
        const before = clone(stripInsight(doc.board));
        const mode = action.mode ?? 'listen';
        const target = resolveReference(before, captureText(text), state.selected);
        if (target.clarify || mode === 'challenge') {
          const detail = target.clarify ?? thinkingQuestions(before, mode)[0] ?? 'Add a thought to start a review.';
          const entry = { id: action.id, at: action.at, source: action.source, text, changed: false, detail };
          return {
            ...state, boards: replaceDoc(state, { ...doc, transcript: [...doc.transcript, entry], updatedAt: action.at }),
            notice: notice('info', detail), lastOutcome: { id: action.id, changed: false, error: null },
          };
        }
        const prompt = mode === 'architect' || mode === 'design' ? modePrompt(mode, target.text) : target.text;
        const visual = compose(before, target.text, target.selected) ??
          (prompt !== target.text ? compose(before, prompt, target.selected) : null);
        let candidate = target.text === 'delete selected'
          ? deleteFromBoard(before, target.selected).board
          : visual ?? interpret(before, target.text, target.selected);
        if (mode === 'brainstorm') {
          const original = new Set(before.items.map(item => item.id));
          const additions = candidate.items.filter(item => !original.has(item.id)).map(item => ({ ...item, status: 'proposed' }));
          const added = new Set(additions.map(item => item.id));
          candidate = { items: [...before.items, ...additions], edges: [...before.edges, ...candidate.edges.filter(edge => added.has(edge.from) || added.has(edge.to))] };
        }
        nextBoard = sanitizeBoard(visual ? candidate : presentCapture(before, candidate, text, readCaptureStyle(doc.captureStyle), target.selected));
        if (!nextBoard) failure = 'the interpreter returned an unexpected board';
        else if (doc.board.items.length === 0 && nextBoard.items.length > 0) {
          const anchor = nextBoard.items.find((i) => i.status !== 'rejected') ?? nextBoard.items[0];
          const dx = -anchor.w / 2 - anchor.x;
          const dy = -anchor.h / 2 - anchor.y;
          nextBoard = { ...nextBoard, items: nextBoard.items.map((i) => ({ ...i, x: i.x + dx, y: i.y + dy })) };
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : 'unknown interpreter error';
      }
      const changed = nextBoard !== null && !boardsEqual(stripInsight(doc.board), nextBoard);
      const entry: TranscriptEntry = {
        id: action.id,
        at: action.at,
        source: action.source,
        text,
        changed,
        ...(action.detail ? { detail: action.detail } : {}),
      };
      let updated: BoardDoc;
      if (nextBoard && changed) {
        const label =
          action.source === 'voice' ? `Said “${shortText(text)}”` : `Typed “${shortText(text)}”`;
        updated = {
          ...pushHistory(doc, stripInsight(nextBoard), label, action.at),
          transcript: [...doc.transcript, entry],
        };
      } else {
        updated = { ...doc, transcript: [...doc.transcript, entry], updatedAt: action.at };
      }
      return {
        ...state,
        boards: replaceDoc(state, updated),
        selected: nextBoard ? filterSelection(state.selected, nextBoard) : state.selected,
        lastOutcome: { id: action.id, changed, error: failure },
        notice: failure
          ? notice('error', `Couldn’t apply that thought: ${failure}. Your words were kept in the transcript.`)
          : state.notice,
      };
    }

    case 'clear-transcripts':
      return {
        ...state, lastOutcome: null,
        boards: state.boards.map(board => ({ ...board, transcript: [], memory: [] })),
      };
    case 'say': {
      const doc = state.boards.find((entry) => entry.id === action.boardId);
      if (!doc) return state;
      const entry: TranscriptEntry = {
        id: action.id,
        at: action.at,
        source: action.source,
        text: action.text,
        changed: false,
        pending: true,
      };
      return {
        ...state,
        boards: replaceDoc(state, { ...doc, transcript: [...doc.transcript, entry], updatedAt: action.at }),
        lastOutcome: null,
      };
    }

    case 'thought-applied': {
      const doc = state.boards.find((entry) => entry.id === action.boardId);
      if (!doc) return state;
      const index = doc.transcript.findIndex((entry) => entry.id === action.entryId);
      if (index < 0) return state;
      const nextBoard = sanitizeBoard(action.board) as StudioBoard | null;
      if (!nextBoard) return state;
      const transcript = doc.transcript.map((entry, i) =>
        i === index ? { ...entry, pending: false, changed: action.changed, detail: action.detail } : entry,
      );
      if (boardsEqual(doc.board, nextBoard)) {
        return {
          ...state,
          boards: replaceDoc(state, { ...doc, transcript, updatedAt: action.at }),
          lastOutcome: { id: action.entryId, changed: false, error: null },
        };
      }
      const said = transcript[index];
      const label = said.source === 'voice' ? `Said “${shortText(said.text)}”` : `Typed “${shortText(said.text)}”`;
      const updated: BoardDoc = { ...pushHistory(doc, nextBoard, label, action.at), transcript };
      if (action.engine === 'nexus' && action.changed) updated.memory = linkDecision(doc, nextBoard, said);
      return {
        ...state,
        boards: replaceDoc(state, updated),
        selected: filterSelection(state.selected, nextBoard),
        lastOutcome: { id: action.entryId, changed: action.changed, error: null },
      };
    }

    case 'thought-failed':
    case 'thought-stopped': {
      const doc = state.boards.find((entry) => entry.id === action.boardId);
      if (!doc || !doc.transcript.some((entry) => entry.id === action.entryId)) return state;
      const transcript = doc.transcript.map((entry) =>
        entry.id === action.entryId
          ? { ...entry, pending: false, changed: false, detail: action.detail }
          : entry,
      );
      return {
        ...state,
        boards: replaceDoc(state, { ...doc, transcript }),
        lastOutcome:
          action.type === 'thought-failed'
            ? { id: action.entryId, changed: false, error: action.detail }
            : state.lastOutcome,
      };
    }

    case 'insight-set': {
      const doc = state.boards.find((entry) => entry.id === action.boardId);
      if (!doc || state.activeId !== action.boardId) return state;
      if (!contentEqual(doc.board, action.expected)) return state;
      const current = (doc.board as StudioBoard).insight;
      if (current && JSON.stringify(current) === JSON.stringify(action.insight)) return state;
      const nextBoard: StudioBoard = { ...doc.board, insight: action.insight };
      return { ...state, boards: replaceDoc(state, { ...doc, board: nextBoard }) };
    }

    case 'local-command': {
      const doc = activeDocOf(state);
      if (!doc) return state;
      const text = action.text.replace(/\s+/g, ' ').trim();
      const command = action.command;
      const entry = (changed: boolean, detail: string): TranscriptEntry => ({
        id: action.id,
        at: action.at,
        source: action.source,
        text,
        changed,
        detail,
      });
      const withEntry = (updatedDoc: BoardDoc, transcriptEntry: TranscriptEntry): BoardDoc => ({
        ...updatedDoc,
        transcript: [...doc.transcript, transcriptEntry],
        updatedAt: action.at,
      });

      if (command === 'cleanup') {
        const visible = workingBoard(doc.board, state.showRetired);
        const tidy = tidyBoard(visible);
        const changed = tidy !== visible;
        const laidOut = changed ? mergeCanvasEdit(doc.board, visible, tidy) : doc.board;
        const next = changed ? pushHistory(doc, { ...laidOut, items: followArrows(laidOut.items) }, 'Clean up board', action.at) : doc;
        const detail = changed ? 'Board organized' : 'Nothing to rearrange';
        return {
          ...state, boards: replaceDoc(state, withEntry(next, entry(changed, detail))),
          lastOutcome: null, notice: notice('info', detail),
        };
      }
      if (command === 'undo' || command === 'redo') {
        const goingBack = command === 'undo';
        if (goingBack && doc.past.length === 0) {
          return {
            ...state,
            boards: replaceDoc(state, withEntry(doc, entry(false, 'Nothing to undo'))),
            lastOutcome: null,
          };
        }
        if (!goingBack && doc.future.length === 0) {
          return {
            ...state,
            boards: replaceDoc(state, withEntry(doc, entry(false, 'Nothing to redo'))),
            lastOutcome: null,
          };
        }
        let updated: BoardDoc;
        if (goingBack) {
          const last = doc.past[doc.past.length - 1];
          const future = [
            { label: last.label, at: last.at, board: doc.board },
            ...doc.future,
          ].slice(0, MAX_HISTORY);
          updated = withEntry(
            { ...doc, board: last.board, past: doc.past.slice(0, -1), future },
            entry(true, 'Undid edit'),
          );
        } else {
          const first = doc.future[0];
          const past = [...doc.past, { label: first.label, at: action.at, board: doc.board }].slice(
            -MAX_HISTORY,
          );
          updated = withEntry(
            { ...doc, board: first.board, past, future: doc.future.slice(1) },
            entry(true, 'Redid edit'),
          );
        }
        return {
          ...state,
          boards: replaceDoc(state, updated),
          selected: filterSelection(state.selected, updated.board),
          lastOutcome: null,
          editPulse: nextPulse(state, doc.id, false),
        };
      }

      if (command === 'delete') {
        const result = deleteFromBoard(doc.board, state.selected);
        if (result.items === 0 && result.edges === 0) {
          return {
            ...state,
            boards: replaceDoc(state, withEntry(doc, entry(false, 'Nothing selected to delete'))),
            lastOutcome: null,
          };
        }
        const updated = withEntry(
          pushHistory(doc, stripInsight(result.board), deleteLabel(result.items, result.edges), action.at),
          entry(true, 'Deleted selection'),
        );
        return {
          ...state,
          boards: replaceDoc(state, updated),
          selected: [],
          lastOutcome: null,
          editPulse: nextPulse(state, doc.id, true),
        };
      }

      if (command === 'select-all') {
        return {
          ...state,
          boards: replaceDoc(state, withEntry(doc, entry(false, 'Selected all thoughts'))),
          selected: workingBoard(doc.board, state.showRetired).items.map(item => item.id),
          lastOutcome: null,
        };
      }

      if (command === 'deselect') {
        return {
          ...state,
          boards: replaceDoc(state, withEntry(doc, entry(false, 'Selection cleared'))),
          selected: [],
          lastOutcome: null,
        };
      }

      const detail =
        action.detail ??
        (command === 'fit'
          ? 'View fitted'
          : command === 'zoom-in'
            ? 'Zoomed in'
            : command === 'zoom-out'
              ? 'Zoomed out'
              : command === 'mute'
                ? 'Stopped listening'
                : command === 'handoff'
                  ? 'Handoff review opened'
                  : 'Zoom reset');
      return {
        ...state,
        boards: replaceDoc(state, withEntry(doc, entry(false, detail))),
        lastOutcome: null,
      };
    }

    case 'select': {
      const board = activeDocOf(state)?.board;
      const ids = expandSelection(board ? workingBoard(board, state.showRetired).items : [], action.ids);
      if (ids.length === state.selected.length && ids.every((id, index) => state.selected[index] === id)) {
        return state;
      }
      return { ...state, selected: ids };
    }

    case 'switch-board': {
      if (action.id === state.activeId || !state.boards.some((doc) => doc.id === action.id)) return state;
      return { ...state, activeId: action.id, selected: [], lastOutcome: null };
    }

    case 'new-board': {
      return {
        ...state,
        boards: [...state.boards, action.doc],
        activeId: action.doc.id,
        selected: [],
        lastOutcome: null,
      };
    }

    case 'duplicate-board': {
      const index = state.boards.findIndex((doc) => doc.id === action.id);
      if (index < 0) return state;
      const original = state.boards[index];
      const copyDoc: BoardDoc = {
        id: action.newId,
        title: `${original.title} copy`.slice(0, 60),
        captureStyle: original.captureStyle,
        board: clone(original.board),
        transcript: [],
        past: [],
        future: [],
        createdAt: action.at,
        updatedAt: action.at,
      };
      const boards = [...state.boards];
      boards.splice(index + 1, 0, copyDoc);
      return { ...state, boards, activeId: copyDoc.id, selected: [], lastOutcome: null };
    }

    case 'rename-board': {
      const title = action.title.trim().slice(0, 60);
      if (!title) return state;
      const doc = state.boards.find((entry) => entry.id === action.id);
      if (!doc || doc.title === title) return state;
      return {
        ...state,
        boards: state.boards.map((entry) =>
          entry.id === action.id ? { ...entry, title, updatedAt: action.at } : entry,
        ),
      };
    }

    case 'delete-board': {
      if (state.boards.length <= 1) return state;
      const index = state.boards.findIndex((doc) => doc.id === action.id);
      if (index < 0) return state;
      const deleted = state.boards[index];
      const boards = state.boards.filter((doc) => doc.id !== action.id);
      const deletedActive = action.id === state.activeId;
      const nextActive = deletedActive ? boards[Math.min(index, boards.length - 1)].id : state.activeId;
      const nextDoc = boards.find((doc) => doc.id === nextActive);
      return {
        ...state,
        boards,
        activeId: nextActive,
        selected: deletedActive || !nextDoc ? [] : filterSelection(state.selected, nextDoc.board),
        lastOutcome: null,
        notice: notice('info', `Deleted “${deleted.title}”.`),
      };
    }

    case 'undo': {
      const doc = activeDocOf(state);
      if (!doc || doc.past.length === 0) return state;
      const last = doc.past[doc.past.length - 1];
      const future = [
        { label: last.label, at: last.at, board: doc.board },
        ...doc.future,
      ].slice(0, MAX_HISTORY);
      const updated: BoardDoc = {
        ...doc,
        board: last.board,
        past: doc.past.slice(0, -1),
        future,
        updatedAt: action.at,
      };
      return {
        ...state,
        boards: replaceDoc(state, updated),
        selected: filterSelection(state.selected, last.board),
        lastOutcome: null,
        notice: notice('info', `Undid: ${last.label}`),
        editPulse: nextPulse(state, doc.id, false),
      };
    }

    case 'redo': {
      const doc = activeDocOf(state);
      if (!doc || doc.future.length === 0) return state;
      const first = doc.future[0];
      const past = [...doc.past, { label: first.label, at: action.at, board: doc.board }].slice(
        -MAX_HISTORY,
      );
      const updated: BoardDoc = {
        ...doc,
        board: first.board,
        past,
        future: doc.future.slice(1),
        updatedAt: action.at,
      };
      return {
        ...state,
        boards: replaceDoc(state, updated),
        selected: filterSelection(state.selected, first.board),
        lastOutcome: null,
        notice: notice('info', `Redid: ${first.label}`),
        editPulse: nextPulse(state, doc.id, false),
      };
    }

    case 'save-version': {
      const doc = activeDocOf(state);
      if (!doc) return state;
      const versions = doc.versions ?? [];
      if (versions.length >= MAX_HISTORY) return { ...state, notice: notice('info', 'Version limit reached. Save a project file instead.') };
      const version = { label: action.label, at: action.at, board: doc.board };
      return { ...state, boards: replaceDoc(state, { ...doc, versions: [version, ...versions], updatedAt: action.at }) };
    }
    case 'restore-version': {
      const doc = activeDocOf(state);
      if (!doc || !doc.versions?.includes(action.version)) return state;
      const next = pushHistory(doc, action.version.board, `Restore ${action.version.label}`, action.at);
      return { ...state, boards: replaceDoc(state, next), selected: [], lastOutcome: null, editPulse: nextPulse(state, doc.id, false) };
    }
    case 'restore': {
      const doc = activeDocOf(state);
      if (!doc || action.index < 0 || action.index >= doc.past.length) return state;
      let board = doc.board;
      let future: Snapshot[] = [...doc.future];
      for (let i = doc.past.length - 1; i >= action.index; i -= 1) {
        const entry = doc.past[i];
        future = [{ label: entry.label, at: entry.at, board }, ...future].slice(0, MAX_HISTORY);
        board = entry.board;
      }
      const updated: BoardDoc = {
        ...doc,
        board,
        past: doc.past.slice(0, action.index),
        future,
        updatedAt: action.at,
      };
      return {
        ...state,
        boards: replaceDoc(state, updated),
        selected: filterSelection(state.selected, board),
        lastOutcome: null,
        notice: notice('info', 'Restored an earlier version. Redo is available in History.'),
        editPulse: nextPulse(state, doc.id, false),
      };
    }

    case 'delete-selected': {
      const doc = activeDocOf(state);
      if (!doc || state.selected.length === 0) return state;
      const result = deleteFromBoard(doc.board, state.selected);
      if (result.items === 0 && result.edges === 0) return state;
      const updated = pushHistory(
        doc,
        stripInsight(result.board),
        deleteLabel(result.items, result.edges),
        Date.now(),
      );
      return {
        ...state,
        boards: replaceDoc(state, updated),
        selected: [],
        lastOutcome: null,
        editPulse: nextPulse(state, doc.id, true),
      };
    }

    case 'set-status': {
      const doc = activeDocOf(state);
      if (!doc || state.selected.length === 0) return state;
      const ids = new Set(state.selected);
      const rejectedIds = new Set<string>();
      let changed = 0;
      const items = doc.board.items.map((item) => {
        if (!ids.has(item.id) || item.status === action.status) return item;
        changed += 1;
        if (action.status === 'rejected') {
          rejectedIds.add(item.id);
          const next = { ...item, status: action.status, color: REJECTED_FILL };
          delete next.group;
          return next;
        }
        if (item.status === 'rejected' && item.color.toLowerCase() === REJECTED_FILL) {
          return { ...item, status: action.status, color: KIND_FILLS[item.kind] ?? KIND_FILLS.note };
        }
        return { ...item, status: action.status };
      });
      if (changed === 0) return state;
      const edges =
        rejectedIds.size > 0
          ? doc.board.edges.filter((edge) => !rejectedIds.has(edge.from) && !rejectedIds.has(edge.to))
          : doc.board.edges;
      const updated = pushHistory(
        doc,
        stripInsight({ ...doc.board, items, edges }),
        `Mark as ${statusLabel(action.status).toLowerCase()}`,
        Date.now(),
      );
      return {
        ...state,
        boards: replaceDoc(state, updated),
        lastOutcome: null,
        editPulse: nextPulse(state, doc.id, true),
      };
    }

    case 'set-color': {
      const doc = activeDocOf(state);
      if (!doc || state.selected.length === 0) return state;
      const ids = new Set(state.selected);
      let changed = 0;
      const items = doc.board.items.map((item) => {
        if (!ids.has(item.id) || item.color === action.color) return item;
        changed += 1;
        return { ...item, color: action.color };
      });
      if (changed === 0) return state;
      const updated = pushHistory(doc, { ...doc.board, items }, 'Change color', Date.now());
      return {
        ...state,
        boards: replaceDoc(state, updated),
        lastOutcome: null,
        editPulse: nextPulse(state, doc.id, false),
      };
    }

    case 'toggle-group': {
      const doc = activeDocOf(state);
      if (!doc || !canToggleGroup(state.selected, doc.board)) return state;
      const ids = new Set(state.selected);
      const chosen = doc.board.items.filter((item) => ids.has(item.id));
      const sharedGroup = chosen[0].group;
      const allSameGroup = Boolean(sharedGroup) && chosen.every((item) => item.group === sharedGroup);
      const items = doc.board.items.map((item) => {
        if (!ids.has(item.id)) return item;
        if (allSameGroup) {
          const next = { ...item };
          delete next.group;
          return next;
        }
        return { ...item, group: action.groupId };
      });
      const updated = pushHistory(
        doc,
        { ...doc.board, items },
        allSameGroup ? 'Ungroup thoughts' : 'Group thoughts',
        Date.now(),
      );
      return {
        ...state,
        boards: replaceDoc(state, updated),
        lastOutcome: null,
        editPulse: nextPulse(state, doc.id, false),
      };
    }

    case 'dismiss-notice': {
      if (state.notice?.id !== action.id) return state;
      return { ...state, notice: null };
    }

    case 'notice': {
      return { ...state, notice: action.notice };
    }

    case 'save-state': {
      return {
        ...state,
        saveState: action.state,
        lastSavedAt: action.state === 'saved' ? action.at ?? Date.now() : state.lastSavedAt,
      };
    }

    default:
      return state;
  }
}

function getFocusable(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  );
}

interface ModalProps {
  title: string;
  icon: ReactNode;
  tone?: 'danger';
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

function Modal({ title, icon, tone, wide, onClose, children, footer }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const titleId = useId();

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = panelRef.current;
    const preferred = node?.querySelector<HTMLElement>('[data-autofocus]');
    const target = preferred ?? getFocusable(node)[0] ?? node;
    target?.focus({ preventScroll: true });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const items = getFocusable(node).filter((el) => el.offsetParent !== null);
      if (items.length === 0) {
        event.preventDefault();
        node.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === node)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      previous?.focus?.({ preventScroll: true });
    };
  }, []);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeRef.current();
      }}
    >
      <div
        className={`modal${wide ? ' is-wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        ref={panelRef}
        tabIndex={-1}
      >
        <div className="modal-head">
          <span className={`modal-icon${tone === 'danger' ? ' is-danger' : ''}`} aria-hidden="true">
            {icon}
          </span>
          <h2 id={titleId} className="modal-title">
            {title}
          </h2>
          <button
            type="button"
            className="modal-close"
            onClick={() => closeRef.current()}
            aria-label="Close dialog"
          >
            <X size={18} strokeWidth={2} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

interface StatusMenuProps {
  anchorRef: RefObject<HTMLDivElement | null>;
  current: string | null;
  multiple: boolean;
  onPick: (status: string) => void;
  onClose: () => void;
}

function StatusMenu({ anchorRef, current, multiple, onPick, onClose }: StatusMenuProps) {
  const [position, setPosition] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    const target = items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0];
    target?.focus({ preventScroll: true });
  }, []);

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]:not([disabled])'),
    );
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next >= 0) {
      event.preventDefault();
      event.stopPropagation();
      items[next].focus();
    }
  };

  useLayoutEffect(() => {
    const compute = () => {
      const anchor = anchorRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const toolbar = anchor.closest<HTMLElement>('.context-bar');
      const frame = toolbar?.getBoundingClientRect() ?? rect;
      const width = 228;
      const height = menuRef.current?.offsetHeight || 222;
      let left = rect.left + rect.width / 2 - width / 2;
      left = Math.max(10, Math.min(left, window.innerWidth - width - 10));
      const above = frame.top - height - 8;
      const below = frame.bottom + 8;
      const preferAbove = toolbar?.dataset.side === 'above' || below + height > window.innerHeight - 10;
      const top = preferAbove && above >= 10 ? above : Math.max(10, Math.min(below, window.innerHeight - height - 10));
      setPosition({ top, left });
    };
    compute();
    const bar = anchorRef.current?.closest('.context-bar');
    bar?.addEventListener('helperposition', compute);
    bar?.addEventListener('animationend', compute);
    window.addEventListener('resize', compute);
    window.addEventListener('scroll', compute, true);
    return () => {
      window.removeEventListener('resize', compute);
      window.removeEventListener('scroll', compute, true);
      bar?.removeEventListener('helperposition', compute);
      bar?.removeEventListener('animationend', compute);
    };
  }, [anchorRef]);

  return createPortal(
    <div
      className="status-menu"
      role="menu"
      aria-label="Set status"
      ref={menuRef}
      onKeyDown={onMenuKeyDown}
      style={{ top: position.top, left: position.left }}
    >
      <div className="status-menu-label">{multiple ? 'Set status for all' : 'Status'}</div>
      {STATUSES.map((status) => (
        <button
          key={status}
          type="button"
          role="menuitemradio"
          aria-checked={current === status}
          className="status-option"
          onClick={() => onPick(status)}
        >
          <span className="status-dot" data-status={status} aria-hidden="true" />
          <span>{STATUS_LABEL[status]}</span>
          {current === status ? <Check size={15} strokeWidth={2.4} aria-hidden="true" /> : null}
        </button>
      ))}
    </div>,
    document.body,
  );
}

interface RenameDialogProps {
  initial: string;
  onCancel: () => void;
  onSave: (title: string) => void;
}

function RenameDialog({ initial, onCancel, onSave }: RenameDialogProps) {
  const [value, setValue] = useState(initial);
  const trimmed = value.trim();

  const submit = () => {
    if (trimmed) onSave(trimmed.slice(0, 60));
  };

  return (
    <Modal
      title="Rename board"
      icon={<Pencil size={19} strokeWidth={2.1} />}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={!trimmed} onClick={submit}>
            Save name
          </button>
        </>
      }
    >
      <div className="modal-field">
        <label className="field-label" htmlFor="board-name-input">
          Board name
        </label>
        <input
          id="board-name-input"
          className="field-input"
          data-autofocus
          value={value}
          maxLength={60}
          onChange={(event) => setValue(event.target.value)}
          onFocus={(event) => event.currentTarget.select()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          }}
          placeholder="e.g. Kyoto tasting menu"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
    </Modal>
  );
}

function ShortcutRow({ label, keys }: { label: string; keys: string[] }) {
  return (
    <div className="shortcut-row">
      <span>{label}</span>
      <span className="shortcut-keys">
        {keys.map((key) => (
          <kbd key={key}>{key}</kbd>
        ))}
      </span>
    </div>
  );
}

function App({ initial }: { initial: AppState }) {
  const [state, dispatch] = useReducer(reducer, initial, (seed) => seed);
  const { boards, activeId, selected, saveState, notice: toast, lastOutcome } = state;
  const doc = boards.find((entry) => entry.id === activeId) ?? boards[0];
  const board = doc.board;
  const visibleBoard = useMemo(() => workingBoard(board, state.showRetired), [board, state.showRetired]);
  const retiredCount = board.items.filter(retired).length;

  const [tool, setTool] = useState('select');
  const { settings, updateSettings, temporary } = useEditorPrefs();
  const [drawer, setDrawer] = useState(false);
  const [compact, setCompact] = useState(() => window.innerWidth < 1000);
  const navigatorVisible = compact ? drawer : settings.sidebar;
  const toggleNavigator = () => {
    if (compact) {
      setDrawer(!drawer);
      setPanelOpen(false);
    } else updateSettings({ sidebar: !settings.sidebar });
  };
  useEffect(() => {
    const media = window.matchMedia('(max-width: 999px)');
    const resized = () => {
      setCompact(media.matches);
      setDrawer(false);
    };
    media.addEventListener('change', resized);
    return () => media.removeEventListener('change', resized);
  }, []);
  const [zoom, setZoom] = useState(1);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const typed = drafts[activeId] ?? '';
  const setTyped = (value: string) => setDrafts(previous => ({ ...previous, [activeId]: value }));
  const chatToggle = useRef<HTMLButtonElement>(null);
  const toolTouch = useRef<{ id: number; x: number; y: number } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const session = useRef(newSession());
  const [showStats, setShowStats] = useState(false);
  const followTranscript = useRef(true);
  const [templates, setTemplates] = useState(false);
  const [typingOn, setTypingOn] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [listening, setListening] = useState(false);
  const [starting, setStarting] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const finishTimer = useRef<number | null>(null);
  const clearFinish = useCallback(() => {
    if (finishTimer.current !== null) window.clearTimeout(finishTimer.current);
    finishTimer.current = null;
    setFinishing(false);
  }, []);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<PanelTab>('transcript');
  const [handoffOpen, setHandoffOpen] = useState(false);
  const progress = useBoardProgress(activeId, board, !handoffOpen && panelOpen && panelTab === 'outline');
  const [launchBusy, setLaunchBusy] = useState(false);
  const [handoffDestination, setHandoffDestination] = useState<HandoffDestination | null>(null);
  const [topicScope, setTopicScope] = useState<Board | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [statusMenuOpen, setStatusMenuOpen] = useState(false);
  const [modal, setModal] = useState<ModalState>(null);
  const [exporting, setExporting] = useState(false);
  const { prefs, applyPrefs, available, ready, temporary: providerTemporary, refresh } = useProviders();
  const refineSpeech = settings.refineSpeech && prefs.voice === 'moonshine' && available.parakeet === true;
  const engineLabel = ENGINE_LABEL[prefs.engine];

  const latestRef = useRef(state);
  latestRef.current = state;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const modalRef = useRef<ModalState>(modal);
  modalRef.current = modal;
  const handoffOpenRef = useRef(handoffOpen);
  handoffOpenRef.current = handoffOpen;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const providersRef = useRef({ available, ready });
  providersRef.current = { available, ready };
  const pendingHandoffRef = useRef<{ destination: HandoffDestination | null } | null>(null);
  const openHandoffNowRef = useRef<(destination?: HandoffDestination) => void>(() => undefined);
  const studioRef = useRef<StudioController | null>(null);
  const focusPanelRef = useRef(true);
  const autoInsightRef = useRef(false);

  const canvasRef = useRef<CanvasHandle>(null);
  const helperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (expanded) inputRef.current?.focus();
  }, [expanded]);
  const boardMenuRef = useRef<HTMLDivElement>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  const boardTriggerRef = useRef<HTMLButtonElement>(null);
  const statusMenuRef = useRef<HTMLDivElement>(null);
  const statusTriggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const panelBodyRef = useRef<HTMLDivElement>(null);
  const panelTriggerRef = useRef<HTMLButtonElement>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechTrack = useRef<MediaStreamTrack | null>(null);
  const releaseSpeechTrack = useCallback(() => {
    speechTrack.current?.stop();
    speechTrack.current = null;
  }, []);
  const listenGenRef = useRef(0);
  const wantListenRef = useRef(false);
  const fatalVoiceRef = useRef(false);
  const restartTimerRef = useRef<number | null>(null);
  const initialBoardsRef = useRef(state.boards);
  const initialActiveRef = useRef(state.activeId);

  const notify = useCallback((kind: NoticeKind, message: string, action?: NoticeAction) => {
    dispatch({ type: 'notice', notice: notice(kind, message, action) });
  }, []);

  const pendingCleanup = useRef<{ boardId: string; action: Action } | null>(null);
  const handleStudioIdle = useCallback(() => {
    const cleanup = pendingCleanup.current;
    pendingCleanup.current = null;
    if (cleanup && latestRef.current.activeId === cleanup.boardId) {
      dispatch(cleanup.action);
      requestAnimationFrame(() => canvasRef.current?.fit());
    }
    const pending = pendingHandoffRef.current;
    if (!pending) return;
    pendingHandoffRef.current = null;
    openHandoffNowRef.current(pending.destination ?? undefined);
  }, []);

  const typingSession = `${activeId}:${prefs.engine}`;
  const previewTyping = ready && available[prefs.engine] && prefs.previewTyping && typingOn === typingSession && !modal && !handoffOpen && !listening && !starting;
  const typedDraft = previewTyping && typed.trim().length >= 12 && !detectLocalCommand(typed.trim()) ? typed : '';

  const studio = useStudio({
    getState: () => latestRef.current,
    dispatch,
    engine: prefs.engine,
    available,
    ready,
    draft: draft ? (settings.voicePreview && !detectLocalCommand(draft) ? draft : '') : typedDraft,
    previewDelay: draft ? 0 : 650,
    notify,
    onIdle: handleStudioIdle,
  });
  studioRef.current = studio;
  const { recorder, recording } = useBoardRecorder({
    activeId, board: visibleBoard, preview: studio.previewBoard, busy: studio.busy, outcome: lastOutcome,
  }, notify);

  const selectedItems = useMemo(() => {
    const ids = new Set(selected);
    return board.items.filter((item) => ids.has(item.id));
  }, [board.items, selected]);

  const singleSelected = selectedItems.length === 1 ? selectedItems[0] : null;
  const connector = selected.length === 1 ? board.edges.find(edge => edge.id === selected[0]) : undefined;
  const sharedStatus =
    selectedItems.length > 0 && selectedItems.every((item) => item.status === selectedItems[0].status)
      ? selectedItems[0].status
      : null;
  const currentColor =
    selectedItems.length > 0 &&
    selectedItems.every((item) => item.color.toLowerCase() === selectedItems[0].color.toLowerCase())
      ? selectedItems[0].color
      : null;
  const allSameGroup =
    selectedItems.length > 0 &&
    selectedItems.every((item) => Boolean(item.group) && item.group === selectedItems[0].group);
  const canGroup = selectedItems.length > 1 || allSameGroup;

  const sources = useMemo(() => panelOpen && panelTab === 'outline' ? decisionSources(doc) : null, [doc, panelOpen, panelTab]);
  const outlineGroups = useMemo(() => {
    const clusters: { key: string; items: Item[] }[] = [];
    const index = new Map<string, number>();
    const solo: Item[] = [];
    for (const item of board.items) {
      if (item.group) {
        const existing = index.get(item.group);
        if (existing === undefined) {
          index.set(item.group, clusters.length);
          clusters.push({ key: item.group, items: [item] });
        } else {
          clusters[existing].items.push(item);
        }
      } else {
        solo.push(item);
      }
    }
    const groups = clusters.map((cluster, i) => ({
      key: cluster.key,
      // Named groups ("privacy") show their name; generic ids (g1) keep the numbered label.
      label: `${/^g\d+(?:-\d+)?$/i.test(cluster.key) ? `Cluster ${i + 1}` : cluster.key.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase())} · ${cluster.items.length} ${cluster.items.length === 1 ? 'thought' : 'thoughts'}`,
      items: cluster.items,
    }));
    if (solo.length > 0) {
      groups.push({
        key: '__solo__',
        label: clusters.length > 0 ? 'Other thoughts' : 'All thoughts',
        items: solo,
      });
    }
    return groups;
  }, [board.items]);

  const handleChange = useCallback(
    (next: Board) => {
      const cur = latestRef.current;
      const curDoc = cur.boards.find((entry) => entry.id === cur.activeId) ?? cur.boards[0];
      if (!curDoc) return;
      next = { ...next, items: followArrows(next.items) };
      const semantic = semanticSignature(next) !== semanticSignature(curDoc.board);
      const api = studioRef.current;
      api?.noteManualChange();
      let out: Board = next;
      if (semantic) {
        out = stripInsight(next);
      } else {
        const previousInsight = (curDoc.board as StudioBoard).insight;
        out = previousInsight ? { ...next, insight: previousInsight } : next;
      }
      dispatch({ type: 'commit', board: out, at: Date.now() });
      if (semantic) api?.regenerateInsight(out, curDoc.id, cur.selected);
    },
    [],
  );

  const handleSelect = useCallback((ids: string[]) => {
    dispatch({ type: 'select', ids });
  }, []);

  const insert = useCallback((addition: Board) => {
    const current = activeDocOf(latestRef.current)!.board;
    handleChange({ items: [...current.items, ...addition.items], edges: [...current.edges, ...addition.edges] });
    handleSelect(addition.items.length === 1 ? [addition.items[0].id] : []);
    setTemplates(false);
    setTool('select');
  }, [handleChange, handleSelect]);

  const addFiles = useCallback(async (files: FileList, point = canvasRef.current?.center()) => {
    if (!point || !files.length) return;
    const source = latestRef.current.activeId;
    try {
      const items: Item[] = [];
      for (const file of Array.from(files)) {
        const offset = items.length * 36;
        items.push(await importImage(file, point.x + offset, point.y + offset));
      }
      if (latestRef.current.activeId === source) insert({ items, edges: [] });
    } catch {
      notify('error', 'Image import failed. Try a PNG, JPEG or WebP under 24 MB and check browser storage.');
    }
  }, [insert, notify]);

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (modal || handoffOpen || templates || (event.target instanceof HTMLElement && event.target.closest('input,textarea,[contenteditable]'))) return;
      if (event.clipboardData?.files.length) {
        event.preventDefault();
        void addFiles(event.clipboardData.files);
      }
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, [addFiles, modal, handoffOpen, templates]);

  useEffect(() => {
    setTemplates(false);
    setExpanded(false);
    setTypingOn(null);
  }, [activeId]);

  useLayoutEffect(() => {
    if (expanded && !listening && !starting) inputRef.current?.focus();
  }, [expanded, listening, starting]);

  const duplicateSelection = useCallback(() => {
    const current = latestRef.current;
    const board = activeDocOf(current)?.board;
    if (!board) return;
    const originals = board.items.filter(item => current.selected.includes(item.id));
    if (!originals.length) return;
    const copies = new Map(originals.map(item => [item.id, uid('item')]));
    const groups = new Map<string, string>();
    const frames = new Map<string, string>();
    const items = originals.map(item => {
      if (item.group && !groups.has(item.group)) groups.set(item.group, uid('group'));
      const duplicate = { ...item, id: copies.get(item.id)!, x: item.x + 24, y: item.y + 24 };
      if (item.group) duplicate.group = groups.get(item.group);
      if (item.frames) duplicate.frames = item.frames.map(frame => {
        if (!frames.has(frame.id)) frames.set(frame.id, uid('frame'));
        return { ...frame, id: frames.get(frame.id)! };
      });
      if (item.binding) {
        const id = copies.get(item.binding.id);
        duplicate.binding = id ? { ...item.binding, id } : undefined;
      }
      return duplicate;
    });
    const edges = board.edges.flatMap(edge => {
      const from = copies.get(edge.from), to = copies.get(edge.to);
      return from && to ? [{ ...edge, id: uid('edge'), from, to }] : [];
    });
    handleChange({ items: [...board.items, ...items], edges: [...board.edges, ...edges] });
    handleSelect([...copies.values()]);
  }, [handleChange, handleSelect]);

  const handleZoom = useCallback((scale: number) => {
    if (Number.isFinite(scale) && scale > 0) setZoom(scale);
  }, []);

  const fitBoard = useCallback(() => {
    canvasRef.current?.fit();
  }, []);

  const zoomBy = useCallback((factor: number) => {
    canvasRef.current?.zoomBy(factor);
  }, []);

  const doUndo = useCallback(() => {
    const current = latestRef.current;
    const currentDoc = current.boards.find((entry) => entry.id === current.activeId) ?? current.boards[0];
    if (currentDoc && currentDoc.past.length > 0) dispatch({ type: 'undo', at: Date.now() });
  }, []);

  const doRedo = useCallback(() => {
    const current = latestRef.current;
    const currentDoc = current.boards.find((entry) => entry.id === current.activeId) ?? current.boards[0];
    if (currentDoc && currentDoc.future.length > 0) dispatch({ type: 'redo', at: Date.now() });
  }, []);

  const closePanel = useCallback((restoreFocus = true) => {
    setPanelOpen(false);
    if (restoreFocus) window.requestAnimationFrame(() => panelTriggerRef.current?.focus());
  }, []);

  const closeStatusMenu = useCallback(() => {
    setStatusMenuOpen(false);
    window.requestAnimationFrame(() => statusTriggerRef.current?.focus());
  }, []);

  const persist = useCallback((snapshot: AppState) => {
    const serialized = serializeWorkspace(snapshot);
    try {
      window.localStorage.setItem(STORAGE_KEY, serialized);
      dispatch({ type: 'save-state', state: 'saved', at: Date.now() });
    } catch (error) {
      dispatch({ type: 'save-state', state: 'error' });
      const full =
        error instanceof DOMException &&
        (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED');
      dispatch({
        type: 'notice',
        notice: notice(
          'error',
          full
            ? 'Browser storage is full, so the latest changes weren’t saved. Delete or export a board to make room.'
            : 'Couldn’t save to this browser. Your changes are still here until you close this tab.',
        ),
      });
    }
    try {
      enqueueBackup(serialized);
    } catch {
      void 0;
    }
  }, []);

  const stopListening = useCallback(() => {
    recorder.stop('Interrupted');
    clearFinish();
    releaseSpeechTrack();
    studioRef.current?.clearPreview();
    listenGenRef.current += 1;
    wantListenRef.current = false;
    fatalVoiceRef.current = true;
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        void 0;
      }
    }
    setListening(false);
    setStarting(false);
    setDraft('');
  }, [releaseSpeechTrack, clearFinish, recorder]);

  const openHandoffNow = useCallback(
    (destination?: HandoffDestination) => {
      stopListening();
      setHandoffDestination(destination ?? null);
      setHandoffOpen(true);
    },
    [stopListening],
  );
  openHandoffNowRef.current = openHandoffNow;

  const openHandoff = useCallback(
    (destination?: HandoffDestination) => {
      if (studioRef.current?.isBusy()) {
        pendingHandoffRef.current = { destination: destination ?? null };
        stopListening();
        dispatch({
          type: 'notice',
          notice: notice('info', 'Handoff will open as soon as Spoke finishes the current thought.'),
        });
        return;
      }
      openHandoffNow(destination);
    },
    [openHandoffNow, stopListening],
  );

  const voiceProblem = useCallback((voice: string): string | null => {
    if (voice === 'browser') {
      return getSpeechRecognition()
        ? null
        : 'This browser doesn’t offer built-in speech recognition. Choose another voice in Providers, or keep typing.';
    }
    const p = providersRef.current;
    const label = voiceLabel(voice);
    if (!p.ready) {
      return `Still checking whether ${label} is available on this server. Try again in a moment.`;
    }
    if (p.available[voice] !== true) {
      return `${label} isn’t available on this server right now. Choose another voice in Providers, or keep typing.`;
    }
    return null;
  }, []);

  const visibleBoardText = useCallback((): string => {
    const current = latestRef.current;
    const currentDoc = current.boards.find((entry) => entry.id === current.activeId) ?? current.boards[0];
    if (!currentDoc) return '';
    const text = currentDoc.board.items
      .filter((item) => item.status !== 'rejected')
      .map((item) => item.text.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n');
    return text.slice(0, MAX_VOICE_CONTEXT_CHARS);
  }, []);

  const dispatchUtterance = useCallback(
    (rawText: string, source: Source) => {
      const text = rawText.replace(/\s+/g, ' ').trim();
      if (!text) return;
      const match = detectLocalCommand(text);
      if (match) {
        const { command, destination, target } = match;
        if (command === 'cleanup') {
          studioRef.current?.clearPreview();
          if (studioRef.current?.isBusy()) {
            pendingCleanup.current = { boardId: latestRef.current.activeId,
              action: { type: 'local-command', id: uid(source), text, source, at: Date.now(), command } };
            return;
          }
          requestAnimationFrame(fitBoard);
        }
        if (
          command === 'undo' ||
          command === 'redo' ||
          command === 'delete' ||
          command === 'select-all' ||
          command === 'deselect'
        ) {
          studioRef.current?.noteManualChange();
        }
        let detail: string | undefined;
        if (command === 'mute') {
          stopListening();
          detail = 'Stopped listening';
        } else if (command === 'handoff') {
          const waiting = studioRef.current?.isBusy() === true;
          let scoped = '';
          if (target) {
            const doc = activeDocOf(latestRef.current);
            const { ids, missing } = resolveSpokenScope(doc?.board ?? { items: [], edges: [] }, target.split('\u001f'),
              (doc?.transcript ?? []).map((entry) => entry.text));
            dispatch({ type: 'select', ids });
            if (ids.length) {
              scoped = ` with ${ids.length} selected ${ids.length === 1 ? 'thought' : 'thoughts'}`;
            }
            if (missing.length) {
              scoped += `${ids.length ? '; ' : ' for the whole board; '}couldn’t find ${missing.map((entry) => `“${shortText(entry, 30)}”`).join(', ')}`;
            }
          }
          openHandoff(destination);
          detail = (waiting
            ? 'Handoff review will open when Spoke finishes thinking'
            : destination
              ? `Handoff review opened for ${HANDOFF_DEST_LABELS[destination]}`
              : 'Handoff review opened') + scoped;
        } else if (command === 'zoom-to') {
          const current = latestRef.current;
          const currentDoc =
            current.boards.find((entry) => entry.id === current.activeId) ?? current.boards[0];
          const matches = matchNamedItems(currentDoc?.board.items ?? [], target ?? '');
          if (matches.length === 1) {
            dispatch({ type: 'select', ids: [matches[0].id] });
            canvasRef.current?.focus(matches[0].id);
            detail = `Zoomed to “${shortText(matches[0].text)}”`;
          } else {
            detail =
              matches.length > 1
                ? `More than one thought matches “${shortText(target ?? '', 30)}”`
                : `No thought named “${shortText(target ?? '', 30)}”`;
          }
        } else if (command === 'fit') fitBoard();
        else if (command === 'zoom-in') zoomBy(1.2);
        else if (command === 'zoom-out') zoomBy(1 / 1.2);
        else if (command === 'zoom-reset' && zoomRef.current > 0) zoomBy(1 / zoomRef.current);
        dispatch({
          type: 'local-command',
          id: uid(source),
          text,
          source,
          at: Date.now(),
          command,
          detail,
        });
        return;
      }
      const current = latestRef.current;
      const currentDoc = activeDocOf(current);
      if (currentDoc && !studioRef.current?.isBusy()) {
        const target = resolveReference(currentDoc.board, text, current.selected);
        if (target.clarify || target.text !== text || target.selected !== current.selected) {
          studioRef.current?.clearPreview();
          dispatch({ type: 'interpret', id: uid(source), source, text, at: Date.now() });
          return;
        }
      }
      studioRef.current?.processUtterance(text, source);
    },
    [fitBoard, zoomBy, stopListening, openHandoff],
  );

  const failVoice = useCallback((message: string) => {
    recorder.stop('Voice error');
    clearFinish();
    releaseSpeechTrack();
    fatalVoiceRef.current = true;
    wantListenRef.current = false;
    listenGenRef.current += 1;
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        void 0;
      }
    }
    setListening(false);
    setStarting(false);
    setDraft('');
    dispatch({ type: 'notice', notice: notice('error', message) });
  }, [releaseSpeechTrack, clearFinish, recorder]);

  const startListening = useCallback(() => {
    if (handoffOpenRef.current || modalRef.current) return;
    const voice = prefsRef.current.voice;
    const problem = voiceProblem(voice);
    if (problem) {
      if (voice === 'browser') setModal({ type: 'unsupported' });
      else dispatch({ type: 'notice', notice: notice('error', problem) });
      return;
    }
    if (wantListenRef.current && recognitionRef.current) return;
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const previous = recognitionRef.current;
    if (previous) {
      previous.onend = null;
      try {
        previous.abort();
      } catch {
        void 0;
      }
      recognitionRef.current = null;
    }

    let rec: SpeechRecognitionLike;
    try {
      if (voice === 'browser') {
        const Ctor = getSpeechRecognition();
        if (!Ctor) {
          setModal({ type: 'unsupported' });
          return;
        }
        rec = new Ctor();
      } else {
        const hosted = new DeepgramRecognition(voice, settings.microphone, refineSpeech);
        hosted.onLevel = level => {
          const levels = session.current.levels;
          levels.push(level);
          if (levels.length > 48) levels.shift();
        };
        hosted.getContext = visibleBoardText;
        rec = hosted;
      }
    } catch (error) {
      failVoice(
        `Voice recognition couldn’t start (${error instanceof Error ? error.message : 'unknown error'}). Try typing instead.`,
      );
      return;
    }
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.lang = navigator.language || 'en-US';
    const gen = ++listenGenRef.current;
    const boardId = latestRef.current.activeId;
    const finalized = new Set<number>();
    const current = () =>
      recognitionRef.current === rec && listenGenRef.current === gen && latestRef.current.activeId === boardId;
    wantListenRef.current = true;
    fatalVoiceRef.current = false;

    session.current = newSession();
    if (settings.recordBoard) {
      recorder.start(voiceLabel(voice) + (refineSpeech ? ' + refinement requested' : ''), prefsRef.current.engine, activeDocOf(latestRef.current)?.title ?? 'Board');
    }
    rec.onstart = () => {
      if (!current()) return;
      recorder.mark('Mic ready');
      if (!session.current.start) session.current.start = performance.now();
      finalized.clear();
      setStarting(false);
      setListening(true);
    };

    let contextItems: Item[] | undefined;
    let correct = speechSpellings(settings.vocabulary);
    let unconfirmed = '';
    rec.onresult = (event) => {
      if (!current()) return;
      const items = activeDocOf(latestRef.current)?.board.items;
      if (contextItems !== items) {
        contextItems = items;
        correct = speechSpellings(settings.vocabulary, visibleBoardText());
      }
      const interim: string[] = [];
      let from = Number.isInteger(event.resultIndex) ? Math.min(event.results.length, Math.max(0, event.resultIndex)) : 0;
      while (from > 0 && event.results[from - 1]?.isFinal === false) from--;
      for (let i = from; i < event.results.length; i += 1) {
        if (!current()) return;
        const result = event.results[i];
        if (!result) continue;
        const alternative = result[0];
        const original = alternative?.transcript ?? '';
        const corrected = detectLocalCommand(original) ? original : correct(original);
        const text = corrected !== original && detectLocalCommand(corrected) ? original : corrected;
        if (result.isFinal) {
          if (finalized.has(i)) continue;
          finalized.add(i);
          const finalText = text.replace(/\s+/g, ' ').trim();
          if (finalText) {
            recorder.mark('Final', finalText, original.trim());
            session.current.words += finalText.split(' ').length;
            dispatchUtterance(finalText, 'voice');
          }
        } else {
          if (!finalized.has(i)) interim.push(text);
        }
      }
      if (!current()) return;
      const nextCaption = interim.join(' ').replace(/\s+/g, ' ').trim();
      if (nextCaption && nextCaption !== unconfirmed) recorder.mark('Caption', nextCaption);
      unconfirmed = nextCaption;
      setDraft(unconfirmed);
    };

    rec.onerror = (event) => {
      if (!current()) return;
      const code = event.error || 'unknown';
      recorder.mark('Speech error', code);
      if (code === 'aborted' || code === 'no-speech') return;
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        failVoice(
          'Microphone access is blocked. Allow microphone access for this site in your browser settings, or keep typing instead.',
        );
        return;
      }
      if (code === 'audio-capture') {
        failVoice(settings.microphone
          ? 'Selected microphone unavailable. Reconnect it or choose another in Settings > Voice & AI.'
          : 'No microphone was found. Check that one is connected and allowed, or type your thought instead.');
        return;
      }
      if (code === 'network') {
        failVoice(
          voice === 'browser'
            ? 'Voice recognition lost its connection to your browser’s speech service. Check your network, or type instead.'
            : `Voice recognition lost its connection to ${voiceLabel(voice)}. Check your network, or type instead.`,
        );
        return;
      }
      if (
        voice !== 'browser' &&
        (code === 'key' ||
          code === 'auth' ||
          code === 'unauthorized' ||
          code === 'forbidden' ||
          code === 'invalid-key' ||
          code === 'not-configured' ||
          code === 'missing-key')
      ) {
        failVoice(
          `${voiceLabel(voice)} rejected the provider key. Check the key on Spoke’s server, or choose another voice in Providers.`,
        );
        return;
      }
      if (code === 'language-not-supported' || code === 'unsupported-language') {
        failVoice(
          voice === 'browser'
            ? 'Your browser’s speech service doesn’t support this language. Try typing instead.'
            : `${voiceLabel(voice)} doesn’t support this language setting. Try typing instead.`,
        );
        return;
      }
      failVoice(`Voice recognition stopped (${event.message || code}). You can keep typing instead.`);
    };

    const begin = () => {
      if (speechTrack.current) rec.start(speechTrack.current);
      else rec.start();
    };
    rec.onend = () => {
      if (!current()) return;
      if (finishTimer.current !== null && unconfirmed) {
        const recovered = unconfirmed;
        setDrafts(previous => ({ ...previous, [boardId]: [previous[boardId], recovered].filter(Boolean).join(' ') }));
        setTypingOn(null);
        setExpanded(true);
        notify('info', 'Last words were not confirmed. Review them in chat.');
      }
      clearFinish();
      unconfirmed = '';
      setDraft('');
      if (wantListenRef.current && !fatalVoiceRef.current) {
        restartTimerRef.current = window.setTimeout(() => {
          restartTimerRef.current = null;
          if (!wantListenRef.current || fatalVoiceRef.current || !current()) return;
          try {
            begin();
          } catch {
            if (recognitionRef.current === rec) {
              failVoice('Voice recognition couldn’t restart. Tap the mic to try again, or type instead.');
            }
          }
        }, 260);
      } else {
        recorder.drain();
        releaseSpeechTrack();
        recognitionRef.current = null;
        setListening(false);
        setStarting(false);
      }
    };

    recognitionRef.current = rec;
    setStarting(true);
    if (voice === 'browser' && settings.microphone) {
      if (!supportsSpeechTrack()) {
        failVoice('Browser speech cannot select this microphone here. Choose a local voice or System default in Settings > Voice & AI.');
        return;
      }
      void openMicrophone(settings.microphone).then(stream => {
        if (!current()) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        const track = stream.getAudioTracks()[0];
        if (!track) throw new Error('No audio track');
        speechTrack.current = track;
        track.onended = () => { if (current()) rec.onerror?.({ error: 'audio-capture' }); };
        begin();
      }).catch(error => {
        if (current()) rec.onerror?.({ error: error?.name === 'NotAllowedError' ? 'not-allowed' : 'audio-capture' });
      });
      return;
    }
    try {
      begin();
    } catch (error) {
      recognitionRef.current = null;
      failVoice(
        `Voice recognition couldn’t start (${error instanceof Error ? error.message : 'unknown error'}). Try typing instead.`,
      );
    }
  }, [failVoice, dispatchUtterance, voiceProblem, visibleBoardText, settings.microphone, settings.vocabulary, settings.recordBoard, recorder, refineSpeech, releaseSpeechTrack, clearFinish, notify]);

  useEffect(() => releaseStandby, [prefs.voice, refineSpeech]);

  const prepareVoice = () => {
    if (ready && !listening && !starting && !finishing && available[prefs.voice]) prepareLocalVoice(prefs.voice, refineSpeech);
  };

  const onMicClick = () => {
    if (!ready) {
      notify('info', 'Checking your voice and AI settings. Try again in a moment.');
      return;
    }
    if (finishTimer.current !== null) return;
    const rec = recognitionRef.current;
    if (listening && rec && restartTimerRef.current === null) {
      recorder.mark('Stop requested');
      wantListenRef.current = false;
      setListening(false);
      setFinishing(true);
      finishTimer.current = window.setTimeout(() => {
        if (recognitionRef.current !== rec) return;
        rec.onend?.();
        rec.abort();
      }, refineSpeech ? 13000 : 4500);
      try {
        rec.stop();
      } catch {
        rec.onend?.();
        rec.abort();
      }
      releaseSpeechTrack();
      return;
    }
    if (listening || starting) {
      stopListening();
      return;
    }
    const voice = prefsRef.current.voice;
    const problem = voiceProblem(voice);
    if (problem) {
      if (voice === 'browser') setModal({ type: 'unsupported' });
      else dispatch({ type: 'notice', notice: notice('error', problem) });
      return;
    }
    let acknowledged = false;
    try {
      acknowledged = window.sessionStorage.getItem(voiceAckKey(voice, prefs.engine)) === '1';
    } catch {
      acknowledged = false;
    }
    if (!acknowledged) {
      setModal({ type: 'privacy' });
      return;
    }
    startListening();
  };

  useEffect(() => {
    const capture = () => {
      if (!modalRef.current && !handoffOpenRef.current && !document.querySelector('dialog[open]')) onMicClick();
    };
    window.addEventListener('spoke:capture', capture);
    return () => window.removeEventListener('spoke:capture', capture);
  }, [onMicClick]);

  const confirmPrivacy = () => {
    const voice = prefsRef.current.voice;
    try {
      window.sessionStorage.setItem(voiceAckKey(voice, prefs.engine), '1');
    } catch {
      void 0;
    }
    setModal(null);
    modalRef.current = null;
    startListening();
  };

  const submitTyped = () => {
    const text = typed.replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (!ready) {
      notify('info', 'Checking your AI settings. Your text is still here.');
      return;
    }
    dispatchUtterance(text, 'typed');
    setTyped('');
    inputRef.current?.focus();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    submitTyped();
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    const current = latestRef.current;
    const currentDoc = current.boards.find((entry) => entry.id === current.activeId) ?? current.boards[0];
    try {
      const blob = await exportPNG(workingBoard(currentDoc.board, current.showRetired));
      if (!(blob instanceof Blob) || blob.size === 0) throw new Error('the exported image was empty');
      downloadBlob(blob, `${slugify(currentDoc.title)}.png`);
      dispatch({
        type: 'notice',
        notice: notice('success', `Exported “${currentDoc.title}” as a PNG.`),
      });
    } catch (error) {
      dispatch({
        type: 'notice',
        notice: notice(
          'error',
          `Export failed: ${error instanceof Error ? error.message : 'the image could not be created'}.`,
        ),
      });
    } finally {
      setExporting(false);
    }
  };

  const handleTranscriptDownload = () => {
    const current = latestRef.current;
    const currentDoc = current.boards.find((entry) => entry.id === current.activeId) ?? current.boards[0];
    if (!currentDoc || currentDoc.transcript.length === 0) return;
    const lines = [
      `Spoke transcript: ${currentDoc.title}`,
      `Exported: ${timestampLabel(Date.now())}`,
      'Private transcript — exported locally and kept separate from handoff.',
      '',
    ];
    for (const entry of currentDoc.transcript) {
      const source = entry.source === 'voice' ? 'Voice' : 'Typed';
      const outcome = entry.detail ?? (entry.changed ? 'Board updated' : 'No board change');
      lines.push(`[${timestampLabel(entry.at)}] ${source} · ${outcome}`, entry.text, '');
    }
    downloadBlob(
      new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }),
      `${slugify(currentDoc.title)}-transcript.txt`,
    );
  };

  const handleRecoveryDownload = () => {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(RECOVERY_KEY);
    } catch {
      raw = null;
    }
    if (!raw) {
      dispatch({
        type: 'notice',
        notice: notice('error', 'No recovery copy was found in this browser.'),
      });
      return;
    }
    let content = raw;
    try {
      content = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      void 0;
    }
    downloadBlob(new Blob([content], { type: 'application/json' }), 'spoke-recovery.json');
  };

  const saveProject = async () => {
    setMenuOpen(false);
    try {
      const { exportProject } = await import('./projectFile.ts');
      downloadBlob(await exportProject(doc.title, board), `${slugify(doc.title)}.spoke.json`);
    } catch {
      notify('error', 'Could not export the board. Check that images are available and the file fits within 32 MB.');
    }
  };

  const loadProject = async (file: File) => {
    try {
      const { openProject } = await import('./projectFile.ts');
      const project = await openProject(file);
      const copy = createDoc(project.title || 'Imported board', project.board, Date.now());
      const current = latestRef.current;
      const saved = serializeWorkspace({ boards: [...current.boards, copy], activeId: copy.id });
      if (new Blob([saved]).size > 8 * 1024 * 1024) throw new Error();
      stopListening();
      dispatch({ type: 'new-board', doc: copy });
      setTool('select');
      notify('success', 'Opened the project as a new board.');
    } catch {
      notify('error', 'Cannot open this project. Check the file format, its 32 MB limit and available workspace space.');
    }
  };

  const handleNewBoard = () => {
    stopListening();
    const current = latestRef.current;
    const names = new Set(current.boards.map((entry) => entry.title.toLowerCase()));
    let title = 'Untitled board';
    let n = 2;
    while (names.has(title.toLowerCase())) {
      title = `Untitled board ${n}`;
      n += 1;
    }
    const newDoc = createDoc(title, { items: [], edges: [] }, Date.now());
    dispatch({ type: 'new-board', doc: newDoc });
    dispatch({
      type: 'notice',
      notice: notice('info', 'New blank board ready. Type a thought, or open the board name to rename it.'),
    });
    setMenuOpen(false);
    setTool('select');
  };

  const handleDuplicateBoard = () => {
    stopListening();
    const current = latestRef.current;
    dispatch({ type: 'duplicate-board', id: current.activeId, newId: uid('board'), at: Date.now() });
    notify('info', 'Board copied. The copy starts with a new transcript and edit history.');
    setMenuOpen(false);
    setTool('select');
  };

  const handleSwitchBoard = (id: string) => {
    studioRef.current?.interrupt(true);
    stopListening();
    dispatch({ type: 'switch-board', id });
    setMenuOpen(false);
    setTool('select');
  };

  const handleRenameSave = (title: string) => {
    const current = latestRef.current;
    dispatch({ type: 'rename-board', id: current.activeId, title, at: Date.now() });
    setModal(null);
  };

  const handleDeleteBoard = () => {
    stopListening();
    const current = latestRef.current;
    if (current.boards.length > 1) dispatch({ type: 'delete-board', id: current.activeId });
    setModal(null);
  };

  const applyStatus = (status: string) => {
    dispatch({ type: 'set-status', status });
    closeStatusMenu();
  };

  const openPanel = (tab: PanelTab) => {
    focusPanelRef.current = true;
    setPanelTab(tab);
    setPanelOpen(true);
  };

  const togglePanel = () => {
    if (panelOpen) closePanel();
    else openPanel('transcript');
  };

  const onBoardMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      setMenuOpen(false);
      boardTriggerRef.current?.focus();
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])'),
    );
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
    else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    if (next >= 0) {
      event.preventDefault();
      event.stopPropagation();
      items[next].focus();
    }
  };

  const onTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
    if (tabs.length === 0) return;
    const index = tabs.indexOf(document.activeElement as HTMLElement);
    const from =
      index >= 0 ? index : tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    let next = -1;
    if (event.key === 'ArrowRight') next = (from + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (from - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    const tab = tabs[next];
    const id = tab.dataset.tab as PanelTab | undefined;
    if (id) setPanelTab(id);
    tab.focus();
  };

  useEffect(() => {
    document.title = `${doc.title} · Spoke`;
  }, [doc.title]);

  useEffect(() => {
    const warn = () => {
      if (latestRef.current.saveState === 'saved') {
        notify('error', 'Saved in this browser, but the local backup failed. Export your work before clearing browser data.');
      }
    };
    window.addEventListener('spoke:backup-error', warn);
    return () => window.removeEventListener('spoke:backup-error', warn);
  }, [notify]);

  const prevVoiceRef = useRef(prefs.voice);
  useEffect(() => {
    if (prevVoiceRef.current === prefs.voice) return;
    prevVoiceRef.current = prefs.voice;
    if (wantListenRef.current || recognitionRef.current) stopListening();
  }, [prefs.voice, stopListening]);

  const { noteManualChange, regenerateInsight } = studio;
  useEffect(() => {
    const pulse = state.editPulse;
    if (!pulse) return;
    noteManualChange();
    if (!pulse.regen) return;
    const current = latestRef.current;
    const target = current.boards.find((entry) => entry.id === pulse.boardId);
    if (target && current.activeId === target.id) {
      regenerateInsight(target.board, target.id, current.selected);
    }
  }, [state.editPulse, noteManualChange, regenerateInsight]);

  useEffect(() => {
    if (studio.resultTick === 0 || autoInsightRef.current) return;
    autoInsightRef.current = true;
    if (!settings.autoNotebook || panelOpen) return;
    if (typeof window.matchMedia !== 'function' || !window.matchMedia('(min-width: 900px)').matches) return;
    focusPanelRef.current = false;
    setPanelTab('transcript');
    setPanelOpen(true);
  }, [studio.resultTick, settings.autoNotebook, panelOpen]);

  useEffect(() => {
    if (state.boards === initialBoardsRef.current && state.activeId === initialActiveRef.current) return;
    dispatch({ type: 'save-state', state: 'saving' });
    const timer = window.setTimeout(() => persist(latestRef.current), 450);
    return () => window.clearTimeout(timer);
  }, [state.boards, state.activeId, persist]);

  useEffect(() => {
    const flush = () => {
      try {
        const current = latestRef.current;
        window.localStorage.setItem(
          STORAGE_KEY,
          serializeWorkspace(current),
        );
      } catch {
        void 0;
      }
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, []);

  useEffect(() => {
    const current = state.notice;
    if (!current || current.action || current.kind === 'error') return;
    const ms = 3200;
    const timer = window.setTimeout(() => {
      dispatch({ type: 'dismiss-notice', id: current.id });
    }, ms);
    return () => window.clearTimeout(timer);
  }, [state.notice]);

  useEffect(() => {
    pendingCleanup.current = null;
    pendingHandoffRef.current = null;
    studioRef.current?.interrupt(true);
    stopListening();
  }, [activeId, stopListening]);

  useEffect(() => {
    if (modal) stopListening();
  }, [modal, stopListening]);

  useEffect(() => {
    if (!menuOpen) return;
    const menu = boardMenuRef.current?.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) return;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])'));
    const target = items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0];
    target?.focus({ preventScroll: true });
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const wrap = boardMenuRef.current;
      if (wrap && !wrap.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setMenuOpen(false);
        boardTriggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const selectionKey = selected.join('|');

  useEffect(() => {
    setStatusMenuOpen(false);
  }, [selectionKey]);

  useEffect(() => {
    if (!statusMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.status-menu')) return;
      const wrap = statusMenuRef.current;
      if (wrap && target instanceof Node && wrap.contains(target)) return;
      setStatusMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeStatusMenu();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [statusMenuOpen, closeStatusMenu]);

  useEffect(() => {
    if (!wantListenRef.current) return;
    const rec = recognitionRef.current;
    try {
      rec?.syncContext?.();
    } catch {
      void 0;
    }
  }, [state.boards]);

  useEffect(() => {
    if (!panelOpen) return;
    if (!focusPanelRef.current) return;
    panelRef.current?.focus({ preventScroll: true });
  }, [panelOpen]);

  useEffect(() => {
    if (!panelOpen) return;
    const body = panelBodyRef.current;
    if (!body) return;
    followTranscript.current = true;
    body.scrollTop = panelTab === 'transcript' ? body.scrollHeight : 0;
  }, [panelOpen, panelTab, activeId]);

  useEffect(() => {
    const body = panelBodyRef.current;
    if (body && panelTab === 'transcript' && followTranscript.current) body.scrollTop = body.scrollHeight;
  }, [panelTab, doc.transcript.length, draft, showStats]);

  useEffect(() => {
    return () => {
      pendingHandoffRef.current = null;
      wantListenRef.current = false;
      if (finishTimer.current !== null) window.clearTimeout(finishTimer.current);
      releaseSpeechTrack();
      if (restartTimerRef.current !== null) {
        window.clearTimeout(restartTimerRef.current);
        restartTimerRef.current = null;
      }
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      if (rec) {
        rec.onstart = null;
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
        try {
          rec.abort();
        } catch {
          void 0;
        }
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (handoffOpen || modal || templates || drawer) return;
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setModal({ type: 'search' });
        return;
      }
      if (event.key === ',' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setModal({ type: 'settings' });
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      const typing = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'),
      );
      if (typing) return;
      if (menuOpen || statusMenuOpen) return;

      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;

      if (mod) {
        if (key === 'd' && latestRef.current.selected.length) {
          event.preventDefault();
          duplicateSelection();
          return;
        }
        if (key === 'z') {
          event.preventDefault();
          if (event.shiftKey) doRedo();
          else doUndo();
          return;
        }
        if (key === 'y') {
          event.preventDefault();
          doRedo();
          return;
        }
        if (key === 'a') {
          event.preventDefault();
          const current = latestRef.current;
          const currentDoc =
            current.boards.find((entry) => entry.id === current.activeId) ?? current.boards[0];
          if (currentDoc) dispatch({ type: 'select', ids: workingBoard(currentDoc.board, current.showRetired).items.map(item => item.id) });
          return;
        }
        if (key === '0') {
          event.preventDefault();
          fitBoard();
          return;
        }
        if (key === '=' || key === '+') {
          event.preventDefault();
          zoomBy(1.2);
          return;
        }
        if (key === '-') {
          event.preventDefault();
          zoomBy(1 / 1.2);
          return;
        }
        if (key === 'g') {
          event.preventDefault();
          const current = latestRef.current;
          const currentDoc =
            current.boards.find((entry) => entry.id === current.activeId) ?? current.boards[0];
          if (currentDoc && canToggleGroup(current.selected, currentDoc.board)) {
            dispatch({ type: 'toggle-group', groupId: uid('group') });
          }
          return;
        }
        return;
      }

      if (event.altKey) return;

      if (key === 'delete' || key === 'backspace') {
        if (latestRef.current.selected.length > 0) {
          event.preventDefault();
          dispatch({ type: 'delete-selected' });
        }
        return;
      }

      if (key === 'escape') {
        setTemplates(false);
        setExpanded(false);
        setTool('select');
        setDrawer(false);
        if (statusMenuOpen) {
          setStatusMenuOpen(false);
          return;
        }
        if (menuOpen) {
          setMenuOpen(false);
          return;
        }
        if (panelOpen) {
          closePanel();
          return;
        }
        if (latestRef.current.selected.length > 0) {
          dispatch({ type: 'select', ids: [] });
        }
        return;
      }

      if (key === '?') {
        event.preventDefault();
        setModal({ type: 'help' });
        return;
      }

      if (key === '/') {
        event.preventDefault();
        setExpanded(true);
        inputRef.current?.focus();
        return;
      }

      if (key === 'f2') {
        event.preventDefault();
        const first = latestRef.current.selected[0];
        if (first) canvasRef.current?.edit(first);
        return;
      }

      const matched = TOOLS.find((entry) => entry.key.toLowerCase() === (key === 'c' ? 'r' : key));
      if (matched) {
        setTool(matched.id);
        if (matched.id !== 'select') handleSelect([]);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handoffOpen, modal, templates, drawer, panelOpen, menuOpen, statusMenuOpen, closePanel, doUndo, doRedo, fitBoard, zoomBy, duplicateSelection, handleSelect]);

  const saveText =
    saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving…' : 'Not saved';
  const zoomPercent = Math.max(1, Math.round(zoom * 100));

  let modalNode: ReactNode = null;
  if (modal) {
    if (modal.type === 'privacy') {
      const voice = prefs.voice;
      const engine = prefs.engine;
      const label = voiceLabel(voice);
      const usingBrowser = voice === 'browser';
      modalNode = (
        <Modal
          key="privacy"
          title={usingBrowser ? 'Use your voice on this board?' : `Use ${label} for voice?`}
          icon={<Mic size={20} strokeWidth={2.1} />}
          onClose={() => setModal(null)}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setModal(null)}>
                Not now
              </button>
              <button type="button" className="btn btn-primary" data-autofocus onClick={confirmPrivacy}>
                <Mic size={16} strokeWidth={2.2} aria-hidden="true" /> Turn on microphone
              </button>
            </>
          }
        >
          <p>{voiceNotice(voice, engine)}</p>
          <ul className="privacy-list">
            <li>
              <Mic size={16} strokeWidth={2.1} aria-hidden="true" />
              <span>
                Stop the microphone at any time. Spoke does not save your audio.
              </span>
            </li>
            <li>
              <Lock size={16} strokeWidth={2.1} aria-hidden="true" />
              <span>
                Finished speech is saved in your transcript in this browser and its local SQLite backup.
              </span>
            </li>
          </ul>
          <p className="privacy-note">
            Change voice and engine any time in Settings under Voice &amp; AI.
          </p>
        </Modal>
      );
    } else if (modal.type === 'unsupported') {
      const alternatives: VoiceId[] = ['moonshine', 'whisper', 'parakeet', 'gemini-stt', 'flux', 'nova-3', 'gemini-live'];
      const altVoice = alternatives.find(id => available[id]);
      modalNode = (
        <Modal
          key="unsupported"
          title="Voice isn’t available in this browser"
          icon={<Mic size={20} strokeWidth={2.1} />}
          onClose={() => setModal(null)}
          footer={
            <>
              <button type="button" className="btn btn-ghost" onClick={() => setModal(null)}>
                Close
              </button>
              {ready && altVoice ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    applyPrefs({ voice: altVoice });
                    setModal(null);
                  }}
                >
                  Use {voiceLabel(altVoice)}
                </button>
              ) : null}
              <button
                type="button"
                className="btn btn-primary"
                data-autofocus
                onClick={() => {
                  setModal(null);
                  setExpanded(true);
                }}
              >
                <Keyboard size={16} strokeWidth={2.2} aria-hidden="true" /> Use typing
              </button>
            </>
          }
        >
          <p>
            <strong>Browser voice uses your browser’s own speech recognition</strong>, and this browser
            doesn’t offer it. Chrome, Edge and Safari usually do.
          </p>
          <p>
            {ready && altVoice
              ? `${voiceLabel(altVoice)} works here without browser speech. Open Settings > Voice & AI to switch, or keep typing.`
              : 'Choose another voice in Settings > Voice & AI, or keep typing.'}
          </p>
          <p>
            Typing does everything voice does, including corrections. Try{' '}
            <strong>“add Interview five chefs”</strong>, then{' '}
            <strong>“actually, make it three.”</strong>
          </p>
          <p className="privacy-note">
            No audio is recorded or sent anywhere from this dialog. Nothing changes until you press the
            mic and confirm.
          </p>
        </Modal>
      );
    } else if (modal.type === 'providers' || modal.type === 'settings') {
      modalNode = (
        <Modal
          key="settings"
          title={modal.type === 'providers' ? 'Voice & AI providers' : 'Settings'}
          icon={<Settings size={19} />}
          wide
          onClose={() => setModal(null)}
          footer={
            <button type="button" className="btn btn-primary" data-autofocus onClick={() => setModal(null)}>
              Done
            </button>
          }
        >
          <EditorSettings settings={settings} update={updateSettings} temporary={temporary || providerTemporary} voiceFirst={modal.type === 'providers'} browserVoice={prefs.voice === 'browser'} canRefine={prefs.voice === 'moonshine' && available.parakeet === true}>
            <ProviderSettings {...{ prefs, applyPrefs, available, ready, refresh }} voiceOnly={modal.type === 'providers'} />
          </EditorSettings>
        </Modal>
      );
    } else if (modal.type === 'rename') {
      modalNode = (
        <RenameDialog
          key={`rename-${doc.id}`}
          initial={doc.title}
          onCancel={() => setModal(null)}
          onSave={handleRenameSave}
        />
      );
    } else if (modal.type === 'structure') {
      modalNode = <Modal title="Frames and fields" icon={<FolderOpen size={18}/>} onClose={() => setModal(null)}>
        <Structure board={board} selected={selected} select={ids => { handleSelect(ids); setModal(null); }}
          apply={next => { handleChange(next); setModal(null); }} />
      </Modal>;
    } else if (modal.type === 'search') {
      modalNode = <Modal title="Search workspace" icon={<Search size={18}/>} onClose={() => setModal(null)}>
        <WorkspaceSearch boards={boards} choose={hit => {
          setModal(null);
          if (hit.boardId !== activeId) handleSwitchBoard(hit.boardId);
          if (hit.turn) {
            openPanel('transcript');
            const turn = hit.turn;
            requestAnimationFrame(() => requestAnimationFrame(() => {
              const el = document.getElementById(`turn-${turn}`);
              el?.scrollIntoView({ block: 'center' });
              el?.focus({ preventScroll: true });
            }));
          } else {
            closePanel(false);
            const id = hit.item;
            if (id) requestAnimationFrame(() => {
              handleSelect([id]);
              requestAnimationFrame(() => canvasRef.current?.focus(id));
            });
          }
        }} />
      </Modal>;
    } else if (modal.type === 'clear-transcripts') {
      const total = state.boards.reduce((n, board) => n + board.transcript.length, 0);
      modalNode = <Modal title="Clear all transcripts?" icon={<Trash2 size={19} />} tone="danger"
        onClose={() => setModal(null)} footer={<>
          <button type="button" className="btn btn-ghost" data-autofocus onClick={() => setModal(null)}>Cancel</button>
          <button type="button" className="btn btn-danger" onClick={() => {
            pendingCleanup.current = null;
            studio.interrupt(true);
            studio.noteManualChange();
            dispatch({ type: 'clear-transcripts' });
            setModal(null);
          }}>Clear all transcripts</button>
        </>}>
        <p>Remove {total} entries and their decision source links across all {state.boards.length} boards in this workspace? This cannot be undone.</p>
        <p>Board recordings are separate. Delete them in Settings &gt; Developer.</p>
        <p>Canvas objects, insights, undo history and published snapshots stay intact.</p>
      </Modal>;
    } else if (modal.type === 'delete-board') {
      const count = board.items.length;
      modalNode = (
        <Modal
          key="delete-board"
          title={`Delete “${doc.title}”?`}
          icon={<Trash2 size={19} strokeWidth={2.1} />}
          tone="danger"
          onClose={() => setModal(null)}
          footer={
            <>
              <button type="button" className="btn btn-ghost" data-autofocus onClick={() => setModal(null)}>
                Cancel
              </button>
              <button type="button" className="btn btn-danger" onClick={handleDeleteBoard}>
                <Trash2 size={15} strokeWidth={2.2} aria-hidden="true" /> Delete board
              </button>
            </>
          }
        >
          <p>
            This removes its {count} {count === 1 ? 'thought' : 'thoughts'}, transcript and undo history
            from this browser. It can’t be undone.
          </p>
          <p>Exported PNGs and anything already handed off are not affected.</p>
        </Modal>
      );
    } else if (modal.type === 'help') {
      modalNode = (
        <Modal
          key="help"
          title="How to use Spoke"
          icon={<CircleHelp size={20} strokeWidth={2.1} />}
          wide
          onClose={() => setModal(null)}
          footer={
            <button type="button" className="btn btn-primary" data-autofocus onClick={() => setModal(null)}>
              Got it
            </button>
          }
        >
          <div className="help-section">
            <h3>
              <Mic size={15} strokeWidth={2.2} aria-hidden="true" /> Talk or type
            </h3>
            <p>
              Press the mic and speak naturally. Interim words appear above the toolbar, and a lightweight
              preview sketches where the board is heading while you talk; each finished thought is sent
              to your AI engine, which updates the board and writes the insight. Press / to open chat
              and Enter to send. Open <strong>Settings &gt; Voice &amp; AI</strong>
              to choose the engine (Nexus Auto, Gemini or Local) and your voice.
            </p>
            <ul className="help-examples">
              <li>
                <code>Add</code> “Interview five chefs for the Kyoto guide”
              </li>
              <li>
                <code>Actually,</code> make it three chefs and defer the budget
              </li>
              <li>
                <code>Connect</code> the shortlist to the tasting menu
              </li>
              <li>
                <code>Undo that</code> · <code>Group</code> the selected items · <code>Accept</code> the
                shortlist
              </li>
            </ul>
          </div>
          <div className="help-section">
            <h3>
              <Pencil size={15} strokeWidth={2.2} aria-hidden="true" /> Shape what’s on the board
            </h3>
            <p>
              Double-click to write, or drag with a shape tool. Hold Shift for a square or circle.
              Drag from a round handle to connect shapes. Select a connector and drag either end to another shape.
              Select a shape and drag its text to reposition
              the label, or drag the background to move the whole shape. Click a thought to
              select it; shift-click for several. The floating bar edits, focuses, sets status,
              recolors, groups or deletes. Choose Edit or press F2 to rewrite the selected thought in
              place. Drag the grip on the left of the toolbar to move it. Double-click the grip or press Home while focused to reset.
            </p>
          </div>
          <div className="help-section">
            <h3>
              <Layers size={15} strokeWidth={2.2} aria-hidden="true" /> Boards, history and handoff
            </h3>
            <p>
              Open the board name to start a blank board, switch to the Pocket Kyoto example, rename,
              duplicate or delete. Activity in the top right keeps the insight, the transcript, an
              accessible outline and earlier versions.{' '}
              Type <strong>hand off</strong> in chat to review a brief. A cloud writer sees the scope to draft it.
              Publishing creates a local snapshot. Sending shares it externally. The T3 launch confirmation does both.
            </p>
          </div>
          <div className="help-section">
            <h3>
              <ShieldCheck size={15} strokeWidth={2.2} aria-hidden="true" /> Privacy
            </h3>
            <p>
              Boards, insights and transcripts are saved in this browser’s local storage, with a
              backup kept in Spoke’s local vault. Spoke’s local server reaches the AI engine and voice
              provider you have selected: finished thoughts, recent turns, selections,
              the project summary and board content are sent to Nexus Auto (Fireworks) or Gemini to update the
              board, and while the mic is on your audio goes to the voice provider you chose. Local
              mode applies finished thoughts on this device with local rules instead.
            </p>
            <p>
              With Gemini Live, partial words while you speak and the visible board text are shared
              with Gemini as you go. Voice and engine can be changed any time in Providers, and
              provider keys live only on the server. Hand off opens a review; nothing is published
              until you approve it there. Export writes a PNG straight to your device.
            </p>
          </div>
          <div className="help-section">
            <h3>
              <Keyboard size={15} strokeWidth={2.2} aria-hidden="true" /> Keyboard shortcuts
            </h3>
            <div className="shortcut-grid">
              <ShortcutRow label="Undo" keys={[MOD_KEY, 'Z']} />
              <ShortcutRow label="Redo" keys={['⇧', MOD_KEY, 'Z']} />
              <ShortcutRow label="Redo (alternate)" keys={[MOD_KEY, 'Y']} />
              <ShortcutRow label="Select all" keys={[MOD_KEY, 'A']} />
              <ShortcutRow label="Duplicate selection" keys={[MOD_KEY, 'D']} />
              <ShortcutRow label="Pan while dragging" keys={['Space']} />
              <ShortcutRow label="Group / ungroup" keys={[MOD_KEY, 'G']} />
              <ShortcutRow label="Fit board" keys={[MOD_KEY, '0']} />
              <ShortcutRow label="Zoom in / out" keys={[MOD_KEY, '+', '−']} />
              <ShortcutRow label="Edit selected" keys={['F2']} />
              <ShortcutRow label="Expand chat" keys={['/']} />
              <ShortcutRow label="Settings" keys={[MOD_KEY, ',']} />
              {TOOLS.map(entry => <ShortcutRow key={entry.id} label={entry.label} keys={[entry.key]} />)}
              <ShortcutRow label="Delete selected" keys={['Del']} />
              <ShortcutRow label="Help" keys={['?']} />
              <ShortcutRow label="Rectangle (alternate)" keys={['C']} />
            </div>
          </div>
        </Modal>
      );
    }
  }

  const previewBoard = useMemo(() => studio.previewBoard && workingBoard(studio.previewBoard, state.showRetired),
    [studio.previewBoard, state.showRetired]);
  const isEmptyBoard = visibleBoard.items.length === 0 && visibleBoard.edges.length === 0;
  const addExercise = (exercise: Exercise, topic?: string) => {
    const canvas = canvasRef.current!;
    const addition = instantiate(exercise, canvas.center(), board.items, topic);
    insert(addition);
    if (!isEmptyBoard) requestAnimationFrame(() => canvas.fitItems(addition.items));
  };
  const showHint = settings.hints && isEmptyBoard && tool === 'select' && !previewBoard && !draft && !listening && !studio.busy;
  const insight = (board as StudioBoard).insight;
  const insightCount = insight
    ? (insight.summary ? 1 : 0) +
      (insight.answer ? 1 : 0) +
      insight.decisions.length +
      insight.questions.length +
      insight.considerations.length
    : 0;
  const toastRetry = toast && typeof toast.action === 'object' && toast.action !== null ? toast.action : null;

  return (
    <div
      className={`app${isEmptyBoard ? ' is-empty' : ''}${navigatorVisible ? ' navigator-open' : ''}${selected.length ? ' has-selection' : ''}${panelOpen ? ' transcript-open' : ''}${settings.motion ? '' : ' no-motion'}`}
    >
      <div className="stage" onPointerDown={() => { setExpanded(false); setTemplates(false); }}
        onDragOver={event => event.preventDefault()}
        onDrop={event => {
          event.preventDefault();
          if (!modal && !handoffOpen) void addFiles(event.dataTransfer.files, canvasRef.current?.point(event.clientX, event.clientY));
        }}>
        <Canvas
          key={doc.id}
          helperRef={helperRef}
          ref={canvasRef}
          board={visibleBoard}
          selected={selected}
          select={handleSelect}
          change={next => handleChange(mergeCanvasEdit(board, visibleBoard, next))}
          tool={tool}
          setTool={setTool}
          onZoom={handleZoom}
          settings={settings}
          preview={previewBoard ?? undefined}
        />
      </div>

      <div className={`ui-layer${handoffOpen ? ' is-dimmed' : ''}`} aria-hidden={handoffOpen || undefined}>
        {recording && <div className="capture-badge">
          Recording board
          <button type="button" onClick={() => { recorder.mark('Flag'); notify('info', 'Moment flagged in replay.'); }}>Flag moment</button>
          <button type="button" onClick={() => recorder.stop()} aria-label="Stop board recording"
            title="Stop recording the board without turning off the mic">Stop</button>
        </div>}
        {showHint && <Starters insert={addExercise} browse={() => setTemplates(true)} />}
        {templates && <TemplateLibrary insert={addExercise} close={() => setTemplates(false)}
          initialTopic={selected.length === 1 ? board.items.find(item => item.id === selected[0] && item.text.length <= 60)?.text ?? '' : ''} />}
        {navigatorVisible && (
          <Navigator
            {...{ boards, activeId, selected, compact }} board={visibleBoard}
            manage={() => { setDrawer(false); setMenuOpen(true); }}
            onDismiss={() => setDrawer(false)}
            onAdd={() => { handleNewBoard(); setDrawer(false); }}
            onSwitch={id => { if (id !== activeId) handleSwitchBoard(id); setDrawer(false); }}
            onLayer={(id, multi) => {
              setTool('select');
              handleSelect(multi ? toggleSelection(visibleBoard.items, selected, id) : [id]);
              if (!multi) canvasRef.current?.focus(id);
              setDrawer(false);
            }}
            onSettings={() => { setDrawer(false); setModal({ type: 'settings' }); }}
          />
        )}
        <header className="editor-header">
        <div className="brand-cluster">
          <div className="brand-row">
            <div className="identity">
              <button id="boards-trigger" type="button" className="nav-action" aria-label="Boards and layers" aria-expanded={navigatorVisible} onClick={toggleNavigator}>
                <PanelLeft size={17} />
              </button>
            </div>
            <div className="board-switch-wrap" ref={boardMenuRef}>
              <input hidden type="file" accept=".json" ref={projectInput} aria-label="Open Spoke project file" onChange={event => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void loadProject(file);
              }} />
              <button
                ref={boardTriggerRef}
                type="button"
                className="board-title-btn"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={`Board: ${doc.title}. Open boards menu`}
                onClick={() => setMenuOpen((open) => !open)}
              >
                <span className="board-title">{doc.title}</span>
                <ChevronDown size={17} strokeWidth={2.2} aria-hidden="true" />
              </button>

              {menuOpen ? (
                <div
                  className="popover board-menu"
                  role="menu"
                  aria-label="Boards and board actions"
                  onKeyDown={onBoardMenuKeyDown}
                >
                  <div className="menu-heading">Your boards</div>
                  <div className="board-list" role="group" aria-label="Your boards">
                    {boards.map((entry) => {
                      const active = entry.id === activeId;
                      const count = entry.board.items.length;
                      return (
                        <button
                          key={entry.id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          className={`board-option${active ? ' is-active' : ''}`}
                          onClick={() => handleSwitchBoard(entry.id)}
                        >
                          <span className="board-option-main">
                            <span className="board-option-title">{entry.title}</span>
                            <span className="board-option-meta">
                              {count} {count === 1 ? 'thought' : 'thoughts'} · {formatRelative(entry.updatedAt)}
                            </span>
                          </span>
                          {active ? (
                            <Check className="board-option-check" size={16} strokeWidth={2.5} aria-hidden="true" />
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                  <div className="menu-divider" role="separator" />
                  <div className="menu-heading">Capture new thoughts as</div>
                  <div className="capture-styles" role="group" aria-label="Capture style for this board">
                    {captureStyles.map(style => {
                      const Icon = style === 'adaptive' ? PenLine : style === 'outline' ? List : ArrowLeftRight;
                      const name = style[0].toUpperCase() + style.slice(1);
                      return <button key={style} type="button" role="menuitemradio" aria-checked={readCaptureStyle(doc.captureStyle) === style}
                        onClick={() => {
                          dispatch({ type: 'capture-style', style, at: Date.now() });
                          setMenuOpen(false);
                          boardTriggerRef.current?.focus();
                          notify('info', `${name} capture for new thoughts on this board`);
                        }}>
                        <Icon size={17} aria-hidden="true"/>{name}
                      </button>;
                    })}
                  </div>
                  {!isEmptyBoard && <button type="button" role="menuitem" className="menu-action" disabled={studio.busy}
                    onClick={() => {
                      const composed = recomposeNotes(board, readCaptureStyle(doc.captureStyle));
                      setMenuOpen(false);
                      boardTriggerRef.current?.focus();
                      if (boardsEqual(composed, board)) {
                        notify('info', 'No notes to rearrange in this style');
                        return;
                      }
                      dispatch({ type: 'commit', board: { ...composed, items: followArrows(composed.items) },
                        label: 'Recompose notes', at: Date.now() });
                      requestAnimationFrame(() => canvasRef.current?.resume());
                    }}>
                    <LayoutTemplate size={16} aria-hidden="true"/> Recompose notes in this style
                  </button>}
                  {retiredCount > 0 && <button type="button" role="menuitemcheckbox" aria-checked={!!state.showRetired}
                    className="menu-action" onClick={() => {
                      dispatch({ type: 'toggle-retired' });
                      setMenuOpen(false);
                      boardTriggerRef.current?.focus();
                      requestAnimationFrame(() => state.showRetired ? canvasRef.current?.resume() : fitBoard());
                    }}>
                    {state.showRetired ? <Check size={16} aria-hidden="true"/> : <History size={16} aria-hidden="true"/>}
                    Show past ideas ({retiredCount})
                  </button>}
                  <div className="menu-divider" role="separator" />
                  <button type="button" role="menuitem" className="menu-action" onClick={handleNewBoard}>
                    <Plus size={16} strokeWidth={2.1} aria-hidden="true" /> New blank board
                  </button>
                  <button type="button" role="menuitem" className="menu-action" onClick={() => {
                    setMenuOpen(false);
                    projectInput.current?.click();
                  }}>
                    <FolderOpen size={16} aria-hidden="true" /> Open project as copy
                  </button>
                  <button type="button" role="menuitem" className="menu-action" onClick={saveProject}
                    title="Board, insights and images only. Excludes transcript and undo history.">
                    <Download size={16} aria-hidden="true" /> Save board to file
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="menu-action"
                    onClick={() => {
                      setMenuOpen(false);
                      setModal({ type: 'rename' });
                    }}
                  >
                    <Pencil size={16} strokeWidth={2.1} aria-hidden="true" /> Rename board
                  </button>
                  <button type="button" role="menuitem" className="menu-action" onClick={handleDuplicateBoard}>
                    <Copy size={16} strokeWidth={2.1} aria-hidden="true" /> Duplicate board
                  </button>
                  {boards.length > 1 ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="menu-action danger"
                      onClick={() => {
                        setMenuOpen(false);
                        setModal({ type: 'delete-board' });
                      }}
                    >
                      <Trash2 size={16} strokeWidth={2.1} aria-hidden="true" /> Delete board
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
          <div className="brand-meta">
            <div
              className={`save-status is-${saveState}`}
              role="status"
              aria-live="polite"
              title="Boards are saved in this browser’s local storage and backed up to Spoke’s local vault. Hand off publishes a snapshot to Spoke’s local MCP handoff server only when you approve it."
            >
              {saveState === 'saved' ? (
                <CheckCheck size={13} strokeWidth={2.1} aria-hidden="true" />
              ) : saveState === 'saving' ? (
                <LoaderCircle size={13} strokeWidth={2.2} className="spin" aria-hidden="true" />
              ) : (
                <CloudOff size={13} strokeWidth={2.1} aria-hidden="true" />
              )}
              <span>{saveText}</span>
            </div>
          </div>
        </div>

        <div className="top-actions">
          <div className="pill-group" role="group" aria-label="Undo and redo">
            <button
              type="button"
              className="icon-btn"
              onClick={doUndo}
              disabled={doc.past.length === 0}
              aria-label="Undo"
            >
              <Undo2 size={18} strokeWidth={2.1} aria-hidden="true" />
              <span className="tip" aria-hidden="true">
                Undo <kbd>{MOD_KEY} Z</kbd>
              </span>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={doRedo}
              disabled={doc.future.length === 0}
              aria-label="Redo"
            >
              <Redo2 size={18} strokeWidth={2.1} aria-hidden="true" />
              <span className="tip" aria-hidden="true">
                Redo <kbd>⇧ {MOD_KEY} Z</kbd>
              </span>
            </button>
          </div>

          <div className="pill-group" role="group" aria-label="Activity and export">
            <button type="button" className="icon-btn find-workspace" aria-label="Search workspace" title="Search workspace (Ctrl+K)" onClick={() => setModal({ type: 'search' })}><Search size={16}/></button>
            {!navigatorVisible && <button type="button" className="icon-btn settings-btn" onClick={() => setModal({ type: 'settings' })} aria-label="Settings"><Settings size={17} /></button>}
            <button
              ref={panelTriggerRef}
              type="button"
              className={`pill-btn${panelOpen ? ' is-active' : ''}`}
              onClick={togglePanel}
              aria-expanded={panelOpen}
              aria-controls="spoke-panel"
              aria-label="Activity: transcript, outline and history"
            >
              <BookOpen size={17} strokeWidth={1.8} aria-hidden="true" />
              <span className="btn-label">Activity</span>
            </button>
            <button
              type="button"
              className="pill-btn"
              onClick={() => {
                void handleExport();
              }}
              disabled={exporting}
              aria-label={exporting ? 'Exporting board' : 'Export board as PNG'}
            >
              {exporting ? (
                <LoaderCircle size={17} strokeWidth={2.2} className="spin" aria-hidden="true" />
              ) : (
                <Download size={17} strokeWidth={2.1} aria-hidden="true" />
              )}
              <span className="btn-label">{exporting ? 'Exporting…' : 'Export'}</span>
            </button>
          </div>

        </div>
        </header>

        {connector && (
          <div ref={helperRef} key={connector.id} data-motion={settings.motion} className="context-bar connector-bar" role="toolbar" aria-label="Connector">
            <input
              key={`${connector.id}:${connector.label}`}
              aria-label="Connector label"
              placeholder="Add a label"
              maxLength={100}
              defaultValue={connector.label}
              onKeyDown={event => {
                if (event.key === 'Escape') event.currentTarget.value = connector.label ?? '';
                if (event.key === 'Enter' || event.key === 'Escape') event.currentTarget.blur();
              }}
              onBlur={event => {
                const label = event.currentTarget.value.trim();
                if (label === (connector.label ?? '')) return;
                const edges = board.edges.map(edge => edge === connector ? { ...edge, label: label || undefined } : edge);
                handleChange({ ...board, edges });
              }}
            />
            <button className="ctx-icon-btn" aria-label="Reverse arrow" title="Reverse arrow" onClick={() => {
              const edges = board.edges.map(edge => edge === connector ? { ...edge, from: edge.to, to: edge.from, startPort: edge.endPort, endPort: edge.startPort } : edge);
              handleChange({ ...board, edges });
            }}><ArrowLeftRight size={16} /></button>
            <button className="ctx-icon-btn ctx-danger" aria-label="Delete connector" onClick={() => dispatch({ type: 'delete-selected' })}><Trash2 size={16} /></button>
          </div>
        )}
        {selectedItems.length > 0 ? (
          <div ref={helperRef} key={JSON.stringify(selected)} data-motion={settings.motion} className="context-bar" role="toolbar" aria-label="Selected thoughts">
            <span className="ctx-count">
              {selectedItems.length} selected
            </span>
            {singleSelected && !['ink', 'arrow', 'image'].includes(singleSelected.kind) ? (
              <button
                type="button"
                className="ctx-btn"
                onClick={() => canvasRef.current?.edit(singleSelected.id)}
              >
                <Pencil size={15} strokeWidth={2.1} aria-hidden="true" />
                <span>Edit</span>
              </button>
            ) : null}
            <button
              type="button"
              className="ctx-btn"
              onClick={() => {
                const first = selectedItems[0];
                if (first) canvasRef.current?.focus(first.id);
              }}
            >
              <Focus size={15} strokeWidth={2.1} aria-hidden="true" />
              <span>Focus</span>
            </button>
            <span className="ctx-divider" aria-hidden="true" />
            <div className="ctx-status-wrap" ref={statusMenuRef}>
              <button
                ref={statusTriggerRef}
                type="button"
                className={`ctx-btn ctx-status-btn${statusMenuOpen ? ' is-open' : ''}`}
                aria-haspopup="menu"
                aria-expanded={statusMenuOpen}
                onClick={() => setStatusMenuOpen((open) => !open)}
              >
                <span
                  className="status-dot"
                  data-status={sharedStatus ?? 'open'}
                  aria-hidden="true"
                />
                <span>{sharedStatus ? statusLabel(sharedStatus) : 'Set status'}</span>
                <ChevronDown size={14} strokeWidth={2.2} aria-hidden="true" />
              </button>
              {statusMenuOpen ? (
                <StatusMenu
                  anchorRef={statusMenuRef}
                  current={sharedStatus}
                  multiple={selectedItems.length > 1}
                  onPick={applyStatus}
                  onClose={closeStatusMenu}
                />
              ) : null}
            </div>
            {SWATCHES.length > 0 ? (
              <>
                <span className="ctx-divider" aria-hidden="true" />
                <div className="swatches" role="group" aria-label="Color">
                  {SWATCHES.map((color, index) => {
                    const active = currentColor?.toLowerCase() === color.toLowerCase();
                    return (
                      <button
                        key={`${color}-${index}`}
                        type="button"
                        className={`swatch${active ? ' is-current' : ''}`}
                        style={{ background: color, animationDelay: `${70 + index * 22}ms` }}
                        aria-label={COLOR_NAMES[index] ?? color}
                        aria-pressed={active}
                        title={COLOR_NAMES[index] ?? color}
                        onClick={() => dispatch({ type: 'set-color', color })}
                      />
                    );
                  })}
                </div>
              </>
            ) : null}
            <span className="ctx-divider" aria-hidden="true" />
            <button
              type="button"
              className="ctx-btn"
              disabled={!canGroup}
              onClick={() => dispatch({ type: 'toggle-group', groupId: uid('group') })}
              aria-label={allSameGroup ? 'Ungroup selected thoughts' : 'Group selected thoughts'}
            >
              <Layers size={15} strokeWidth={2.1} aria-hidden="true" />
              <span>{allSameGroup ? 'Ungroup' : 'Group'}</span>
            </button>
            <Arrange board={board} selected={selected} apply={handleChange} />
            <button type="button" className="ctx-icon-btn" aria-label="Frames and fields" title="Frames and fields" onClick={() => setModal({ type: 'structure' })}><FolderOpen size={16}/></button>
            <button type="button" className="ctx-icon-btn" onClick={duplicateSelection} aria-label="Duplicate selection" title="Duplicate selection">
              <Copy size={15} />
            </button>
            <button
              type="button"
              className="ctx-icon-btn ctx-danger"
              onClick={() => dispatch({ type: 'delete-selected' })}
              aria-label="Delete selected thoughts"
              title="Delete selected (Del)"
            >
              <Trash2 size={16} strokeWidth={2.1} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        <div className="zoom-cluster" role="group" aria-label="Zoom and view">
          <button
            type="button"
            className="zoom-btn"
            onClick={() => zoomBy(1 / 1.2)}
            aria-label="Zoom out"
          >
            <Minus size={16} strokeWidth={2.2} aria-hidden="true" />
            <span className="tip tip-up" aria-hidden="true">
              Zoom out <kbd>{MOD_KEY} −</kbd>
            </span>
          </button>
          <button
            type="button"
            className="zoom-value"
            onClick={() => {
              if (zoom > 0) zoomBy(1 / zoom);
            }}
            aria-label={`Zoom ${zoomPercent} percent. Reset to 100 percent`}
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            className="zoom-btn"
            onClick={() => zoomBy(1.2)}
            aria-label="Zoom in"
          >
            <Plus size={16} strokeWidth={2.2} aria-hidden="true" />
            <span className="tip tip-up" aria-hidden="true">
              Zoom in <kbd>{MOD_KEY} +</kbd>
            </span>
          </button>
          <span className="zoom-divider" aria-hidden="true" />
          <button
            type="button"
            className="zoom-btn"
            onClick={fitBoard}
            aria-label="Fit board to screen"
          >
            <Scan size={16} strokeWidth={2.1} aria-hidden="true" />
            <span className="tip tip-up" aria-hidden="true">
              Fit board <kbd>{MOD_KEY} 0</kbd>
            </span>
          </button>
        </div>

        <button
          type="button"
          className="help-fab"
          onClick={() => setModal({ type: 'help' })}
          aria-label="Help and keyboard shortcuts"
        >
          <CircleHelp size={20} strokeWidth={2.05} aria-hidden="true" />
          <span className="tip tip-up" aria-hidden="true">
            Help <kbd>?</kbd>
          </span>
        </button>

        <Dock>
        <nav className="toolstrip" aria-label="Drawing tools" onClick={() => { setExpanded(false); setTemplates(false); }}>
          {TOOLS.map((entry) => {
            const Icon = entry.icon;
            const active = tool === entry.id;
            const activate = () => {
              setTool(entry.id);
              if (entry.id !== 'select') handleSelect([]);
              setExpanded(false);
              setTemplates(false);
            };
            return (
              <button
                key={entry.id}
                type="button"
                className={`tool-btn${active ? ' is-selected' : ''}`}
                aria-pressed={active}
                aria-label={entry.label}
                aria-description={entry.hint}
                onPointerDown={event => {
                  toolTouch.current = event.pointerType === 'touch' && event.isPrimary
                    ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
                }}
                onPointerCancel={() => { toolTouch.current = null; }}
                onPointerUp={event => {
                  const start = toolTouch.current;
                  toolTouch.current = null;
                  if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 10) activate();
                }}
                onClick={event => {
                  activate();
                  if (event.detail) event.currentTarget.blur();
                }}
              >
                <Icon size={19} strokeWidth={1.8} fill={entry.id === 'select' ? 'currentColor' : 'none'} aria-hidden="true" />
                <span className="tool-tip" aria-hidden="true">
                  {entry.label} <kbd>{entry.key}</kbd>
                </span>
              </button>
            );
          })}
          <button className="tool-btn" aria-label="Brainstorm templates" aria-expanded={templates}
            onClick={event => { event.stopPropagation(); setExpanded(false); setTool('select'); setTemplates(!templates); }}>
            <LayoutTemplate size={19}/><span className="tool-tip">Brainstorm templates</span>
          </button>
        </nav>
        <div className="voice-tools">
          <button type="button" className="mic-btn" disabled={!ready || finishing} onPointerEnter={prepareVoice} onFocus={prepareVoice} onClick={() => { setTemplates(false); onMicClick(); }}
            aria-label={finishing ? 'Finishing transcript' : listening ? 'Stop listening' : starting ? 'Cancel voice input' : 'Start voice input'}
            aria-pressed={listening} title={listening ? 'Stop listening' : 'Speak'}>
            {listening || starting ? <Square size={15} fill="currentColor" /> : <Mic size={19} />}
          </button>
          <button ref={chatToggle} type="button" className="expand-chat" aria-label={expanded ? 'Collapse chat' : 'Expand into chat'}
            data-draft={Boolean(typed.trim())} aria-controls="board-chat"
            aria-expanded={expanded || listening || starting || finishing} title={expanded ? 'Collapse chat' : typed ? 'Resume draft (/)' : 'Expand into chat (/)'}
            onClick={() => { setTemplates(false); setExpanded(!expanded); }}>
            {!expanded && studio.busy ? <LoaderCircle className="spin" size={18}/> : expanded ? <ChevronsUpDown size={19}/> : <MessageSquarePlus size={19}/>}
          </button>
        </div>

        <div id="board-chat" className="composer-wrap popped" hidden={!expanded && !listening && !starting && !finishing}>
          {finishing && <div role="status" className="ai-status"><LoaderCircle className="spin" size={15} /> Finishing transcript… {draft}</div>}
          {starting && <div role="status" className="ai-status"><LoaderCircle className="spin" size={15} /> Starting microphone…</div>}
          {listening ? (
            <VoiceBar draft={draft} voice={voiceLabel(prefs.voice)} session={session.current}>
              {draft && <button type="button" aria-label="Edit live caption" onClick={() => {
                stopListening();
                setTyped([typed, draft].filter(Boolean).join(' '));
                setTypingOn(null);
                setExpanded(true);
                inputRef.current?.focus();
              }}><Pencil size={16}/></button>}
            </VoiceBar>
          ) : null}
          {typedDraft && !studio.busy ? (
            <div className="ai-status" role="status">
              <span className="ai-status-text">{engineLabel} previews as you type</span>
            </div>
          ) : null}
          {studio.busy ? (
            <div
              className="ai-status is-processing"
              role="status"
              aria-live="polite"
              title={`${engineLabel} is thinking`}
            >
              <LoaderCircle size={13} strokeWidth={2.3} className="spin" aria-hidden="true" />
              <span className="ai-status-text">{studio.streaming ? `Sketching with ${engineLabel}…` : `Thinking with ${engineLabel}…`}</span>
            </div>
          ) : null}
          <form
            className={`composer${listening ? ' is-listening' : ''}${typed.trim() ? ' has-text' : ''}`}
            onSubmit={onSubmit}
          >
            <input
              ref={inputRef}
              className="composer-input"
              type="text"
              value={typed}
              onFocus={() => setExpanded(true)}
              onKeyDown={event => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setExpanded(false);
                  chatToggle.current?.focus();
                }
              }}
              onChange={(event) => {
                setTypingOn(prefs.previewTyping ? typingSession : null);
                setTyped(event.target.value);
              }}
              placeholder="Describe an idea or edit the board..."
              aria-label="Type a thought"
              autoComplete="off"
              autoCapitalize="sentences"
              enterKeyHint="send"
              spellCheck
            />
            <div className="composer-actions">
              <button className="provider-btn" type="button" aria-label="Choose microphone" aria-haspopup="dialog"
                onClick={() => setModal({ type: 'providers' })} title="Choose microphone (stops listening)">
                <Mic size={15} /> Microphone <ChevronDown size={13} />
              </button>
              <button type="button" onClick={() => openHandoff()} title="Review handoff"><Sparkles size={14}/> Build</button>
            </div>
            <button
              type="submit"
              className="send-btn"
              aria-label="Send thought"
              disabled={!ready || !typed.trim()}
            >
              <ArrowUp size={18} strokeWidth={2.4} aria-hidden="true" />
            </button>
          </form>
        </div>
        </Dock>

        {panelOpen ? (
          <aside
            id="spoke-panel"
            className="side-panel"
            aria-label="Transcript, outline and history"
            ref={panelRef}
            tabIndex={-1}
          >
            <div className="panel-head">
              <div>
                <h2 className="panel-title">{panelTab === 'transcript' ? 'Transcript' : 'Activity'}</h2>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 2, flex: 'none' }}>
                {panelTab === 'transcript' && state.boards.some(b => b.transcript.length > 0) &&
                  <button className="panel-close" type="button" aria-label="Clear all transcripts" title="Clear all transcripts"
                    onClick={() => setModal({ type: 'clear-transcripts' })}><Trash2 size={16} /></button>}
                {panelTab === 'transcript' && doc.transcript.length > 0 ? (
                  <button
                    type="button"
                    className="panel-close"
                    onClick={handleTranscriptDownload}
                    aria-label="Download transcript as plain text"
                    title="Download transcript (.txt)"
                  >
                    <Download size={17} strokeWidth={2.1} aria-hidden="true" />
                  </button>
                ) : null}
                <button type="button" className="panel-close" onClick={() => closePanel()} aria-label="Close panel">
                  <X size={18} strokeWidth={2.1} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div
              className="panel-tabs"
              role="tablist"
              aria-label="Activity views"
              onKeyDown={onTabListKeyDown}
            >
              {(
                [
                  ['transcript', 'Transcript', doc.transcript.length],
                  ['topics', 'Topics', board.items.length],
                  ['insight', 'Insight', insightCount],
                  ['outline', 'Outline', board.items.length],
                  ['history', 'History', doc.past.length + doc.future.length],
                ] as [PanelTab, string, number][]
              ).map(([id, label, count]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  data-tab={id}
                  title={`${label}: ${count}`}
                  aria-selected={panelTab === id}
                  tabIndex={panelTab === id ? 0 : -1}
                  className={`panel-tab${panelTab === id ? ' is-active' : ''}`}
                  onClick={() => setPanelTab(id)}
                >
                  {label}
                  <span className="tab-count">{count}</span>
                </button>
              ))}
            </div>

            {panelTab === 'transcript' && <>
              <button className="stats-toggle" type="button" aria-expanded={showStats} onClick={() => setShowStats(!showStats)}>
                Pace & voice input <ChevronDown size={14} />
              </button>
              {showStats && <VoiceStats session={session.current} active={listening} voice={voiceLabel(prefs.voice)} draft={draft} />}
            </>}
            <div className="panel-body" ref={panelBodyRef} role="tabpanel" onScroll={event => {
              const el = event.currentTarget;
              followTranscript.current = el.scrollHeight - el.clientHeight - el.scrollTop < 36;
            }}>
              {panelTab === 'topics' && <TopicView board={board}
                onFocus={id => {
                  closePanel(false);
                  handleSelect([id]);
                  requestAnimationFrame(() => canvasRef.current?.focus(id));
                }}
                onReview={() => {
                  if (studio.isBusy()) {
                    notify('info', 'Finish the current thought before reviewing these topics.');
                    return;
                  }
                  const items = board.items.filter(item => item.status === 'accepted');
                  const ids = new Set(items.map(item => item.id));
                  setTopicScope({ items, edges: board.edges.filter(edge => ids.has(edge.from) && ids.has(edge.to)) });
                  openHandoff();
                }} />}
              {panelTab === 'insight' ? (
                <InsightView
                  insight={insight}
                  onAsk={(text: string) => dispatchUtterance(text, 'typed')}
                  busy={studio.busy}
                />
              ) : null}

              {panelTab === 'transcript' ? (
                doc.transcript.length === 0 && !draft ? (
                  <div className="panel-empty">
                    <span className="panel-empty-icon" aria-hidden="true">
                      <Mic size={21} strokeWidth={2.1} />
                    </span>
                    <h3>Nothing said yet</h3>
                    <p>
                      Tap the mic or type a thought below. Every phrase you speak or type is kept here,
                      whether or not it changes the board.
                    </p>
                  </div>
                ) : (
                  <div className="transcript-list">
                    {doc.transcript.map((entry) => (
                      <span
                        key={entry.id}
                        id={`turn-${entry.id}`} tabIndex={-1}
                        title={`${timeLabel(entry.at)} · ${entry.source} · ${entry.detail ?? (entry.pending ? 'Processing' : 'Captured')}`}
                        className={`transcript-item${entry.source === 'voice' ? ' is-voice' : ''}`}
                      >
                        <span className="transcript-meta">
                          <span className="source-chip">
                            {entry.source === 'voice' ? (
                              <Mic size={12} strokeWidth={2.2} aria-hidden="true" />
                            ) : (
                              <Keyboard size={12} strokeWidth={2.2} aria-hidden="true" />
                            )}
                            {entry.source === 'voice' ? 'Voice' : 'Typed'}
                          </span>
                          <span>{timeLabel(entry.at)}</span>
                          <span className={`transcript-flag${entry.changed || entry.pending ? '' : ' is-quiet'}`}>
                            {entry.pending
                              ? `Thinking with ${engineLabel}…`
                              : entry.detail ?? (entry.changed ? 'Board updated' : 'No board change')}
                          </span>
                        </span>
                        <span className="transcript-text">{entry.text}</span>{' '}
                      </span>
                    ))}
                    {draft && <span className="live-transcript">{draft}</span>}
                  </div>
                )
              ) : null}

              {panelTab === 'outline' ? (
                outlineGroups.length === 0 ? (
                  <div className="panel-empty">
                    <span className="panel-empty-icon" aria-hidden="true">
                      <Layers size={21} strokeWidth={2.1} />
                    </span>
                    <h3>No thoughts yet</h3>
                    <p>
                      Everything on this board appears here as a tidy outline. Pick a row to find it on the
                      paper, or edit it in place.
                    </p>
                  </div>
                ) : (
                  <div className="outline-list">
                    {outlineGroups.map((group) => (
                      <div key={group.key} className="outline-group">
                        <div className="outline-group-head">
                          <Layers size={12} strokeWidth={2.2} aria-hidden="true" />
                          {group.label}
                        </div>
                        {group.items.map((item) => {
                          const Icon = kindIcon(item.kind);
                          const label = shortText(item.text || 'Untitled thought', 70);
                          const source = sources?.get(item.id);
                          const details = item.presentation === 'loose' ? noteDetails(item) : [];
                          return (
                            <div key={item.id} className="outline-item" data-linked={source ? true : undefined}>
                              <span className="outline-kind" aria-hidden="true">
                                <Icon size={15} strokeWidth={2.1} />
                              </span>
                              <button
                                type="button"
                                className="outline-main"
                                title={item.text}
                                onClick={() => {
                                  handleSelect([item.id]);
                                  requestAnimationFrame(() => canvasRef.current?.focus(item.id));
                                }}
                              >
                                <span className="outline-text">{label}</span>
                                {details.length > 0 && <span className="outline-meta">{details.join(' / ')}</span>}
                                <span className="outline-meta">
                                  <span className="status-chip">
                                    <span
                                      className="status-dot"
                                      data-status={item.status}
                                      aria-hidden="true"
                                    />
                                    {statusLabel(item.status)}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>{kindLabel(item.kind)}</span>
                                  {progress?.has(item.id) && <span>{progress.get(item.id)}</span>}
                                </span>
                              </button>
                              {!['ink', 'arrow', 'image'].includes(item.kind) && <button
                                type="button"
                                className="outline-edit"
                                aria-label={`Edit ${shortText(item.text || 'untitled thought', 28)}`}
                                onClick={() => {
                                  handleSelect([item.id]);
                                  closePanel(false);
                                  requestAnimationFrame(() => {
                                    canvasRef.current?.focus(item.id);
                                    canvasRef.current?.edit(item.id);
                                  });
                                }}
                              >
                                <Pencil size={14} strokeWidth={2.1} aria-hidden="true" />
                              </button>}
                              {source && (
                                <details key={source.id} className="thought-source">
                                  {item.status === 'rejected' || item.status === 'superseded'
                                    ? <summary aria-label={`Why ${label} was dropped`}>Why it was dropped</summary>
                                    : <summary aria-label={`Original words for ${label}`}>Original words</summary>}
                                  <blockquote>{source.text}</blockquote>
                                  <span>{source.source === 'voice' ? 'Voice' : 'Typed'} · {timeLabel(source.at)}</span>
                                </details>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )
              ) : null}

              {panelTab === 'history' ? (
                <>
                  <Versions key={activeId} versions={doc.versions ?? []}
                    save={label => dispatch({ type: 'save-version', label, at: Date.now() })}
                    restore={version => {
                      studio.interrupt(true);
                      dispatch({ type: 'restore-version', version, at: Date.now() });
                      requestAnimationFrame(fitBoard);
                    }} />
                  <div className="history-top">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={doc.past.length === 0}
                      onClick={doUndo}
                    >
                      <Undo2 size={15} strokeWidth={2.2} aria-hidden="true" /> Undo
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={doc.future.length === 0}
                      onClick={doRedo}
                    >
                      <Redo2 size={15} strokeWidth={2.2} aria-hidden="true" /> Redo
                    </button>
                  </div>
                  {doc.past.length === 0 && doc.future.length === 0 ? (
                    <div className="panel-empty">
                      <span className="panel-empty-icon" aria-hidden="true">
                        <History size={21} strokeWidth={2.1} />
                      </span>
                      <h3>No edits yet</h3>
                      <p>
                        Every edit, correction and deletion lands here as a step you can step back to.
                        Camera moves and half-spoken words never do.
                      </p>
                    </div>
                  ) : (
                    <div className="history-list">
                      <div className="history-item is-current">
                        <div className="history-info">
                          <div className="history-label">Current version</div>
                          <div className="history-meta">
                            {board.items.length} {board.items.length === 1 ? 'thought' : 'thoughts'} ·{' '}
                            {saveState === 'saved'
                              ? 'saved in this browser'
                              : saveState === 'saving'
                                ? 'saving…'
                                : 'not saved'}
                          </div>
                        </div>
                        <span className="history-check" aria-hidden="true">
                          <Check size={16} strokeWidth={2.5} />
                        </span>
                      </div>
                      {doc.past
                        .slice()
                        .reverse()
                        .map((snap, reverseIndex) => {
                          const index = doc.past.length - 1 - reverseIndex;
                          const count = snap.board.items.length;
                          return (
                            <div className="history-item" key={`past-${snap.at}-${index}`}>
                              <div className="history-info">
                                <div className="history-label">{snap.label}</div>
                                <div className="history-meta">
                                  {formatRelative(snap.at)} · before this edit ({count}{' '}
                                  {count === 1 ? 'thought' : 'thoughts'})
                                </div>
                              </div>
                              <button
                                type="button"
                                className="history-restore"
                                aria-label={`Restore ${snap.label}, ${formatRelative(snap.at)}, version ${index + 1}`}
                                onClick={() => dispatch({ type: 'restore', index, at: Date.now() })}
                              >
                                Restore
                              </button>
                            </div>
                          );
                        })}
                      {doc.future.map((snap, index) => (
                        <div className="history-item is-future" key={`future-${snap.at}-${index}`}>
                          <div className="history-info">
                            <div className="history-label">{snap.label}</div>
                            <div className="history-meta">Undone · {formatRelative(snap.at)}</div>
                          </div>
                          {index === 0 ? (
                            <button type="button" className="history-restore" aria-label={`Redo ${snap.label}`} onClick={doRedo}>
                              Redo
                            </button>
                          ) : (
                            <span className="history-meta">Up next</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : null}
            </div>

          </aside>
        ) : null}

        {toast ? (
          <div
            className={`toast is-${toast.kind}`}
            role={toast.kind === 'error' ? 'alert' : 'status'}
            aria-live={toast.kind === 'error' ? 'assertive' : 'polite'}
          >
            {toast.kind === 'error' ? (
              <AlertCircle size={17} strokeWidth={2.2} aria-hidden="true" />
            ) : toast.kind === 'success' ? (
              <CheckCircle2 size={17} strokeWidth={2.2} aria-hidden="true" />
            ) : (
              <Info size={17} strokeWidth={2.2} aria-hidden="true" />
            )}
            <span className="toast-msg">{toast.message}</span>
            {toast.action === 'download-recovery' ? (
              <button type="button" className="toast-action" onClick={handleRecoveryDownload}>
                Download copy
              </button>
            ) : toastRetry ? (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  dispatch({ type: 'dismiss-notice', id: toast.id });
                  dispatchUtterance(toastRetry.text, toastRetry.source);
                }}
              >
                Retry
              </button>
            ) : null}
            <button
              type="button"
              className="toast-close"
              onClick={() => dispatch({ type: 'dismiss-notice', id: toast.id })}
              aria-label="Dismiss notification"
            >
              <X size={14} strokeWidth={2.4} aria-hidden="true" />
            </button>
          </div>
        ) : null}
      </div>

      {handoffOpen && handoffDestination === 't3' ? (
        <Modal title="Start a T3 Code agent" icon={<Sparkles size={18}/>} wide onClose={() => { if (!launchBusy) setHandoffOpen(false); }}>
          <Suspense fallback="Loading...">
            <T3Launch boardId={activeId} board={board} title={doc.title} selected={selected} engine={prefs.engine} busy={launchBusy} setBusy={setLaunchBusy} />
          </Suspense>
        </Modal>
      ) : handoffOpen ? (
        <Suspense fallback={<div className="toast" role="status">Opening handoff review…</div>}>
          <Handoff
            board={topicScope ?? board}
            boardId={activeId}
            focusItem={id => {
              setTopicScope(null);
              setHandoffOpen(false);
              handleSelect([id]);
              requestAnimationFrame(() => canvasRef.current?.focus(id));
            }}
            title={doc.title}
            selected={topicScope ? [] : selected}
            onClose={() => { setTopicScope(null); setHandoffOpen(false); }}
            engine={prefs.engine}
            initialDestination={handoffDestination ?? settings.destination}
          />
        </Suspense>
      ) : null}

      {modalNode}

      <div className="sr-only" role="status" aria-live="polite">
        {lastOutcome && !lastOutcome.error
          ? lastOutcome.changed
            ? 'Board updated.'
            : 'No board changes from that thought.'
          : ''}
      </div>
    </div>
  );
}

async function waitForFonts(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) return;
  const specs = [
    '400 16px "DM Sans Variable"',
    '500 16px "DM Sans Variable"',
    '600 16px "DM Sans Variable"',
    '700 16px "DM Sans Variable"',
    '400 24px "Caveat Variable"',
    '700 24px "Caveat Variable"',
    '400 16px "Kalam"',
    '700 16px "Kalam"',
  ];
  const loading = Promise.all(
    specs.map((spec) => document.fonts.load(spec).catch(() => [] as FontFace[])),
  ).then(() => document.fonts.ready);
  const timeout = new Promise<void>((resolve) => {
    window.setTimeout(resolve, 3000);
  });
  try {
    await Promise.race([loading, timeout]);
  } catch {
    void 0;
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Spoke could not find its #root element.');
const root = createRoot(rootElement);

void Promise.all([loadInitialState(), waitForFonts()]).then(([initial]) => {
  root.render(
    <StrictMode>
      <App initial={initial} />
    </StrictMode>,
  );
});
