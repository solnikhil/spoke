import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import {
  AlertCircle,
  ArrowDown,
  Ban,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cloud,
  Copy,
  Cpu,
  Download,
  FileText,
  Image as ImageIcon,
  Info,
  Layers,
  Loader2,
  Lock,
  PenLine,
  RefreshCw,
  RotateCcw,
  Send,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { brief, scope, type Board } from './model.ts';
import { briefContext, parseVisual, writeBrief } from './studio.ts';
import { isGenericGroupKey } from './handoffScope.ts';
import { exportPNG } from './Surface.tsx';
import DirectDelivery from './DirectDelivery.tsx';
import { AgentProgress } from './AgentProgress.tsx';
import { rememberScope } from './boardProgress.ts';
import './handoff.css';

const API_URL = '/__spoke/handoffs';
const FALLBACK_IMAGE_LIMIT = 8 * 1024 * 1024;
const FALLBACK_INTENT_LIMIT = 600;
const FALLBACK_DIMENSION_LIMIT = 8192;
const EMPTY_SELECTION: string[] = [];

type HandoffEngine = 'nexus' | 'gemini' | 'local';
type CloudEngine = 'nexus' | 'gemini';

type HandoffProps = {
  boardId: string;
  focusItem: (id: string) => void;
  board: Board;
  title: string;
  selected: string[];
  onClose: () => void;
  initialDestination?: string;
  engine?: HandoffEngine;
};

type TaskId = 'plan' | 'research' | 'critique' | 'implement' | 'review' | 'custom';
type DestinationId = 't3' | 'cursor' | 'claude-code' | 'codex' | 'other';
type ScopeChoice = 'all' | 'selection';

type McpInfo = {
  command: string;
  args: string[];
  env?: Record<string, string>;
};

type PublishedHandoff = {
  id: string;
  title: string;
  intent: string;
  destination: string;
  destinationLabel: string;
  scope: ScopeChoice;
  itemCount: number;
  edgeCount: number;
  image: {
    mimeType: 'image/png';
    bytes: number;
    width: number;
    height: number;
    sha256: string;
  };
  revision: string;
  approvedAt: string;
  revokedAt: string | null;
};

type ServiceInfo = {
  ok: true;
  handoffs: PublishedHandoff[];
  mcp: McpInfo;
  limits: {
    imageBytes: number;
    titleChars: number;
    intentChars: number;
    briefChars: number;
    briefBytes: number;
    idItems: number;
    idChars: number;
    dimension?: number;
    imageDimension?: number;
  };
};

type Branch = {
  key: string;
  kind: 'group' | 'item';
  label: string;
  itemIds: string[];
};

type ServiceState =
  | { status: 'loading' }
  | { status: 'ready'; info: ServiceInfo }
  | { status: 'error'; message: string };

type ImageState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; blob: Blob; url: string; width: number; height: number; bytes: number };

type Receipt = {
  handoff: PublishedHandoff;
  key: string;
};

type CopyState = {
  target: string | null;
  ok: boolean;
  message: string;
};

type AiBrief = {
  key: string;
  status: 'ready' | 'error';
  text: string;
  original: string;
  error: string | null;
};

type PublishPayload = {
  title: string;
  intent: string;
  destination: DestinationId;
  destinationLabel: string;
  brief: string;
  scope: ScopeChoice;
  itemIds: string[];
  edgeIds: string[];
  image: { base64: string };
};

type DestinationInfo = {
  short: string;
  title: string;
  summary: string;
  snippetLabel: string;
  steps: (ask: string) => string[];
  note: string;
  snippetType: 'json' | 'shell';
};

const TASKS: ReadonlyArray<{ id: TaskId; label: string; hint: string; prompt: string }> = [
  {
    id: 'plan',
    label: 'Plan',
    hint: 'Plan only — propose an approach, no implementation.',
    prompt: 'plan only — propose an approach for the scoped work; do not implement it',
  },
  {
    id: 'research',
    label: 'Research',
    hint: 'Investigate the open questions and report findings.',
    prompt: 'research only — investigate the open questions and report findings; do not implement',
  },
  {
    id: 'critique',
    label: 'Critique',
    hint: 'Stress-test the thinking, surface risks and gaps.',
    prompt: 'critique — stress-test this thinking, surface risks and name what is missing or unclear',
  },
  {
    id: 'implement',
    label: 'Implement',
    hint: 'Build the scoped work and nothing outside it.',
    prompt: 'implement the scoped work; do not add anything outside this snapshot',
  },
  {
    id: 'review',
    label: 'Review',
    hint: 'Review the scoped work and report issues, gaps and risks.',
    prompt: 'review the scoped work and report issues, gaps and risks',
  },
  {
    id: 'custom',
    label: 'Custom',
    hint: 'Write your own task for the receiving agent.',
    prompt: '',
  },
];

const ENGINES: ReadonlyArray<{ id: HandoffEngine; label: string; hint: string }> = [
  { id: 'nexus', label: 'Nexus', hint: 'Auto-composes a brief from the in-scope cards and connections.' },
  { id: 'gemini', label: 'Gemini', hint: 'Auto-composes a brief from the in-scope cards and connections.' },
  { id: 'local', label: 'Local', hint: 'Builds a deterministic brief from the scope. No AI, no network.' },
];

const DESTINATION_IDS: DestinationId[] = ['t3', 'cursor', 'claude-code', 'codex', 'other'];

const DESTINATION_LABELS: Record<DestinationId, string> = {
  t3: 'T3 Code',
  cursor: 'Cursor',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  other: 'Other',
};

const DESTINATION_INFO: Record<DestinationId, DestinationInfo> = {
  t3: {
    short: 'MCP · optional direct send',
    title: 'T3 Code retrieval',
    summary: 'T3 Code can retrieve approved snapshots and report progress through local MCP, or you can direct-send one after publishing.',
    snippetLabel: 'Stdio server config · JSON',
    snippetType: 'json',
    steps: (ask) => [
      'Publish the snapshot.',
      'Add Spoke as a local stdio MCP server in T3 Code using this config.',
      `Ask T3 Code: “${ask}”`,
    ],
    note: 'MCP retrieval is read-only. Direct send is separate and runs only when SPOKE_T3_MCP_URL is set, you click Connect, and you confirm the exact snapshot.',
  },
  cursor: {
    short: 'Stdio MCP',
    title: 'Cursor retrieval',
    summary: 'Add Spoke as a local stdio MCP server in Cursor, then retrieve the snapshot from chat.',
    snippetLabel: 'Cursor MCP config · JSON',
    snippetType: 'json',
    steps: (ask) => [
      'Open Cursor Settings → MCP and add a stdio server.',
      'Paste this config, merging it into an existing mcpServers block if you have one.',
      `In chat, ask: “${ask}”`,
    ],
    note: "If the selected model can't accept images, attach the exported PNG and brief instead.",
  },
  'claude-code': {
    short: 'Stdio MCP',
    title: 'Claude Code retrieval',
    summary: 'Register Spoke as a user-scope stdio MCP server, then retrieve the snapshot in Claude Code.',
    snippetLabel: 'Terminal · register server',
    snippetType: 'shell',
    steps: (ask) => [
      'Run this command in your terminal.',
      'Reopen Claude Code and confirm Spoke is listed under MCP servers.',
      `Ask Claude: “${ask}”`,
    ],
    note: "Spoke doesn't edit your Claude Code config. The command registers the server as spoke.",
  },
  codex: {
    short: 'Stdio MCP',
    title: 'Codex retrieval',
    summary: 'Register Spoke as a stdio MCP server with the Codex CLI, then retrieve the snapshot in Codex.',
    snippetLabel: 'Terminal · register server',
    snippetType: 'shell',
    steps: (ask) => [
      'Run this command in your terminal.',
      'Start a new Codex session so it picks up the spoke server.',
      `Ask Codex: “${ask}”`,
    ],
    note: "Spoke doesn't edit your Codex config. The command registers the server as spoke.",
  },
  other: {
    short: 'Any host · optional direct send',
    title: 'Other stdio MCP host',
    summary: 'Use this config wherever your MCP host accepts local stdio servers, or direct-send after publishing.',
    snippetLabel: 'Generic MCP config · JSON',
    snippetType: 'json',
    steps: (ask) => [
      'Add a stdio MCP server named spoke with this config.',
      'Confirm the host lists list_handoffs, get_handoff and get_board_image.',
      `Ask the agent: “${ask}”`,
    ],
    note: "MCP retrieval is read-only. Direct send runs only when SPOKE_MCP_URL is set, you click Connect, and you confirm the exact snapshot. If the host can't show images, attach the exported PNG and brief.",
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

function isDestinationId(value: string | undefined): value is DestinationId {
  return value !== undefined && (DESTINATION_IDS as readonly string[]).includes(value);
}

function isCloudEngine(value: HandoffEngine): value is CloudEngine {
  return value === 'nexus' || value === 'gemini';
}

function engineLabel(value: HandoffEngine): string {
  return value === 'local' ? 'Local' : value === 'nexus' ? 'Nexus' : 'Gemini';
}

function friendlyGroupName(groupId: string, items: Board['items']): string {
  if (!isGenericGroupKey(groupId)) return groupId;
  const labels = items
    .map((item) => item.text.trim())
    .filter((text) => text.length > 0)
    .map((text) => (text.length > 28 ? `${text.slice(0, 27).trimEnd()}…` : text));
  if (labels.length === 0) return 'Untitled group';
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} + ${labels[1]}`;
  return `${labels[0]} + ${labels[1]} + ${labels.length - 2} more`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function slugify(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'spoke-handoff';
}

function quoteArg(value: string): string {
  return /^[A-Za-z0-9_./:\\-]+$/.test(value) ? value : `"${value.replace(/["$`]/g, '\\$&')}"`;
}

function askText(snapshotId: string | null): string {
  if (snapshotId) return `Call Spoke's get_handoff and get_board_image for snapshot ${snapshotId}. Report milestones and blockers with report_progress using that snapshot ID.`;
  return "Call Spoke's list_handoffs, then get_handoff and get_board_image for the snapshot you want.";
}

function buildSnippet(destination: DestinationId, mcp: McpInfo): string {
  const info = DESTINATION_INFO[destination];
  if (info.snippetType === 'json') {
    const server: { command: string; args: string[]; env?: Record<string, string> } = {
      command: mcp.command,
      args: mcp.args,
    };
    if (mcp.env && Object.keys(mcp.env).length > 0) server.env = mcp.env;
    return JSON.stringify({ mcpServers: { spoke: server } }, null, 2);
  }
  const envArgs = Object.entries(mcp.env ?? {}).flatMap(([key, value]) => ['--env', quoteArg(`${key}=${value}`)]);
  const commandArgs = [quoteArg(mcp.command), ...mcp.args.map(quoteArg)];
  if (destination === 'claude-code') {
    return ['claude', 'mcp', 'add', '--scope', 'user', 'spoke', ...envArgs, '--', ...commandArgs].join(' ');
  }
  return ['codex', 'mcp', 'add', 'spoke', ...envArgs, '--', ...commandArgs].join(' ');
}

const BRIEF_TEXT_LIMIT = 2000;
const BRIEF_TOKEN_LIMIT = 200;
const BRIEF_COORD_LIMIT = 20000;

function cleanBriefText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .slice(0, BRIEF_TEXT_LIMIT)
    .trim();
}

function cleanBriefToken(value: unknown, fallback: string, limit: number): string {
  if (typeof value !== 'string') return fallback;
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, limit);
  return cleaned || fallback;
}

function cleanBriefNumber(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return minimum;
  return Math.max(minimum, Math.min(BRIEF_COORD_LIMIT, Math.round(value * 100) / 100));
}

function sanitizeBoardForBrief(board: Board): Board {
  const itemIds = new Set<string>();
  const items: Board['items'] = [];
  for (const item of board.items) {
    const id = cleanBriefToken(item.id, '', BRIEF_TOKEN_LIMIT);
    if (!id || itemIds.has(id)) continue;
    const status = item.status === 'accepted' ? 'accepted' : item.status === 'open' ? 'open' : null;
    if (status === null) continue;
    itemIds.add(id);
    const next: Board['items'][number] = {
      id,
      text: cleanBriefText(item.text),
      x: cleanBriefNumber(item.x, -BRIEF_COORD_LIMIT),
      y: cleanBriefNumber(item.y, -BRIEF_COORD_LIMIT),
      w: cleanBriefNumber(item.w, 1),
      h: cleanBriefNumber(item.h, 1),
      color: cleanBriefToken(item.color, '#ffffff', 40),
      kind: cleanBriefToken(item.kind, 'note', 40),
      status,
    };
    const group = cleanBriefToken(item.group, '', BRIEF_TOKEN_LIMIT);
    if (group) next.group = group;
    const visual = parseVisual(item.visual);
    if (visual) next.visual = { shape: visual.shape, lines: visual.lines };
    items.push(next);
  }
  const edgeIds = new Set<string>();
  const edges: Board['edges'] = [];
  for (const edge of board.edges) {
    const id = cleanBriefToken(edge.id, '', BRIEF_TOKEN_LIMIT);
    const from = cleanBriefToken(edge.from, '', BRIEF_TOKEN_LIMIT);
    const to = cleanBriefToken(edge.to, '', BRIEF_TOKEN_LIMIT);
    if (!id || edgeIds.has(id) || !itemIds.has(from) || !itemIds.has(to)) continue;
    edgeIds.add(id);
    const next: Board['edges'][number] = { id, from, to };
    const label = cleanBriefText(edge.label);
    if (label) next.label = label;
    edges.push(next);
  }
  return { items, edges };
}

function describeBriefError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'brief_too_large') {
    return 'This scope is too large for the AI composer. Select a smaller branch or switch to the local brief.';
  }
  if (message === 'brief_failed') {
    return 'The AI composer could not write a brief. Check the provider setup, retry, or switch to the local brief.';
  }
  if (message === 'invalid_response') {
    return 'The AI composer returned an unexpected response. Retry, or switch to the local brief.';
  }
  return 'The AI composer did not answer. Retry, or switch to the local brief.';
}

function measureImage(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const dimensions = { width: img.naturalWidth, height: img.naturalHeight };
      URL.revokeObjectURL(url);
      resolve(dimensions);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('The exported PNG could not be decoded.'));
    };
    img.src = url;
  });
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('The board image could not be prepared for publishing.'));
    };
    reader.onerror = () => reject(new Error('The board image could not be read.'));
    reader.readAsDataURL(blob);
  });
}

async function writeClipboardText(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      void 0;
    }
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '-9999px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
  return copied;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

async function parseApiError(response: Response): Promise<string> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.toLowerCase().includes('application/json')) {
    try {
      const data: unknown = await response.json();
      if (isRecord(data) && isRecord(data.error) && typeof data.error.message === 'string') return data.error.message;
    } catch {
      return `The local publishing service returned an unexpected response (${response.status}).`;
    }
  }
  if (response.status === 404 || response.status === 405) {
    return 'The local publishing service is not active. Open Spoke through Vite dev or preview.';
  }
  return `The local publishing service returned an unexpected response (${response.status}).`;
}

async function fetchService(): Promise<ServiceInfo> {
  let response: Response;
  try {
    response = await fetch(API_URL, { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' });
  } catch {
    throw new Error('The local publishing service did not answer. Start Spoke with Vite dev or preview, then retry.');
  }
  if (!response.ok) throw new Error(await parseApiError(response));
  const data: unknown = await response.json().catch(() => null);
  if (
    !isRecord(data) ||
    data.ok !== true ||
    !Array.isArray(data.handoffs) ||
    !isRecord(data.mcp) ||
    typeof data.mcp.command !== 'string' ||
    !Array.isArray(data.mcp.args) ||
    !isRecord(data.limits) ||
    typeof data.limits.imageBytes !== 'number' ||
    typeof data.limits.titleChars !== 'number' ||
    typeof data.limits.intentChars !== 'number' ||
    typeof data.limits.briefChars !== 'number' ||
    typeof data.limits.briefBytes !== 'number' ||
    typeof data.limits.idItems !== 'number' ||
    typeof data.limits.idChars !== 'number' ||
    (typeof data.limits.dimension !== 'number' && typeof data.limits.imageDimension !== 'number')
  ) {
    throw new Error('The local service returned an unexpected response. Open Spoke through Vite dev or preview.');
  }
  return data as unknown as ServiceInfo;
}

export async function createHandoff(payload: PublishPayload): Promise<PublishedHandoff> {
  let response: Response;
  try {
    response = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Spoke-Handoff': '1' },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error('Could not reach the local publishing service. Check that Spoke is still running through Vite dev or preview.');
  }
  if (!response.ok) throw new Error(await parseApiError(response));
  const data: unknown = await response.json().catch(() => null);
  if (!isRecord(data) || data.ok !== true || !isRecord(data.handoff)) {
    throw new Error('The local service returned an unexpected response. The snapshot may not have been saved.');
  }
  return data.handoff as unknown as PublishedHandoff;
}

async function revokeHandoff(id: string): Promise<PublishedHandoff> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Spoke-Handoff': '1' },
      body: '{}',
    });
  } catch {
    throw new Error('Could not reach the local publishing service. Check that Spoke is still running through Vite dev or preview.');
  }
  if (!response.ok) throw new Error(await parseApiError(response));
  const data: unknown = await response.json().catch(() => null);
  if (!isRecord(data) || data.ok !== true || !isRecord(data.handoff)) {
    throw new Error('The local service returned an unexpected response. Retrieval may not have been revoked.');
  }
  return data.handoff as unknown as PublishedHandoff;
}

export default function Handoff({ board, boardId, focusItem, title, selected, onClose, initialDestination, engine }: HandoffProps) {
  const baseId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const receiptRef = useRef<HTMLDivElement>(null);
  const connectRef = useRef<HTMLElement>(null);
  const copyTimer = useRef<number | null>(null);
  const selectedKey = selected.join('\u001f');
  const safeTitle = title.trim() || 'Untitled board';

  const validSelected = useMemo(() => {
    const ids = new Set(board.items.map((item) => item.id));
    return selected.filter((id) => ids.has(id));
  }, [board, selectedKey]);
  const allBoard = useMemo(() => scope(board, EMPTY_SELECTION), [board]);
  const selectionBoard = useMemo<Board>(
    () => (validSelected.length > 0 ? scope(board, validSelected) : { items: [], edges: [] }),
    [board, validSelected],
  );
  const selectionRequested = selected.length > 0;

  const branches = useMemo<Branch[]>(() => {
    const groups = new Map<string, Board['items']>();
    const order: Array<{ kind: 'group'; id: string } | { kind: 'item'; id: string }> = [];
    for (const item of allBoard.items) {
      const raw = item.group?.trim();
      const group = raw && raw.length > 0 ? raw : null;
      if (group) {
        const existing = groups.get(group);
        if (existing) existing.push(item);
        else {
          groups.set(group, [item]);
          order.push({ kind: 'group', id: group });
        }
      } else {
        order.push({ kind: 'item', id: item.id });
      }
    }
    return order.map((entry) => {
      if (entry.kind === 'group') {
        const items = groups.get(entry.id) ?? [];
        return {
          key: `group:${entry.id}`,
          kind: 'group' as const,
          label: friendlyGroupName(entry.id, items),
          itemIds: items.map((item) => item.id),
        };
      }
      const item = allBoard.items.find((candidate) => candidate.id === entry.id);
      return {
        key: `item:${entry.id}`,
        kind: 'item' as const,
        label: item?.text.trim() || 'Untitled item',
        itemIds: [entry.id],
      };
    });
  }, [allBoard]);
  const allBranchKeys = useMemo(() => branches.map((branch) => branch.key), [branches]);
  const originalSelectionKeys = useMemo(() => {
    if (selectionBoard.items.length === 0) return [] as string[];
    const ids = new Set(selectionBoard.items.map((item) => item.id));
    return branches.filter((branch) => branch.itemIds.some((id) => ids.has(id))).map((branch) => branch.key);
  }, [branches, selectionBoard]);

  const [scopeChoice, setScopeChoice] = useState<ScopeChoice>(() => (selected.length > 0 ? 'selection' : 'all'));
  const [branchPick, setBranchPick] = useState<string[]>(() => (selected.length > 0 ? originalSelectionKeys : allBranchKeys));
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [intentChoice, setIntentChoice] = useState<TaskId>('plan');
  const [customIntent, setCustomIntent] = useState('');
  const [engineChoice, setEngineChoice] = useState<HandoffEngine>(() => engine ?? 'local');
  const [destination, setDestination] = useState<DestinationId>(() => (isDestinationId(initialDestination) ? initialDestination : 't3'));
  const [approvedKey, setApprovedKey] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [directSending, setDirectSending] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [handoffs, setHandoffs] = useState<PublishedHandoff[]>([]);
  const [service, setService] = useState<ServiceState>({ status: 'loading' });
  const [serviceNonce, setServiceNonce] = useState(0);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const [copy, setCopy] = useState<CopyState>({ target: null, ok: true, message: '' });
  const [renderNonce, setRenderNonce] = useState(0);
  const [image, setImage] = useState<ImageState>({ status: 'loading' });
  const [connectOpen, setConnectOpen] = useState(false);
  const [ai, setAi] = useState<AiBrief | null>(null);
  const [composeNonce, setComposeNonce] = useState(0);

  const usingSelection = scopeChoice === 'selection';
  const branchKeySet = useMemo(() => new Set(allBranchKeys), [allBranchKeys]);
  const checkedKeySet = useMemo(() => {
    const keys = usingSelection ? branchPick : allBranchKeys;
    return new Set(keys.filter((key) => branchKeySet.has(key)));
  }, [usingSelection, branchPick, allBranchKeys, branchKeySet]);
  const checkedBranchKeys = useMemo(() => allBranchKeys.filter((key) => checkedKeySet.has(key)), [allBranchKeys, checkedKeySet]);
  const chosenItemIds = useMemo(() => {
    if (!usingSelection) return EMPTY_SELECTION;
    const ids: string[] = [];
    for (const branch of branches) {
      if (checkedKeySet.has(branch.key)) ids.push(...branch.itemIds);
    }
    return ids;
  }, [usingSelection, branches, checkedKeySet]);
  const snapshotBoard = useMemo<Board>(() => {
    if (!usingSelection) return allBoard;
    if (chosenItemIds.length === 0) return { items: [], edges: [] };
    return scope(board, chosenItemIds);
  }, [usingSelection, allBoard, chosenItemIds, board]);
  const matchesOriginalSelection =
    usingSelection &&
    checkedBranchKeys.length === originalSelectionKeys.length &&
    originalSelectionKeys.every((key) => checkedKeySet.has(key));
  const taskPrompt = TASKS.find((task) => task.id === intentChoice)?.prompt ?? '';
  const intentValue = intentChoice === 'custom' ? customIntent.trim() : taskPrompt;

  const localBriefText = useMemo(() => {
    const task = intentChoice === 'custom' ? customIntent.trim() : (TASKS.find((entry) => entry.id === intentChoice)?.prompt ?? '');
    if (!task) return '';
    if (usingSelection) {
      const ids = snapshotBoard.items.map((item) => item.id);
      const text = brief(snapshotBoard, safeTitle, task, ids);
      if (ids.length > 0) return text;
      return text.replace(/^Scope: whole board \(0 included\)$/m, 'Scope: selected branch (0 included)');
    }
    return brief(allBoard, safeTitle, task, EMPTY_SELECTION);
  }, [snapshotBoard, allBoard, safeTitle, intentChoice, customIntent, usingSelection]);

  const briefBoard = useMemo<Board>(() => {
    const scoped = sanitizeBoardForBrief(snapshotBoard);
    const context = !usingSelection && briefContext(board, scoped);
    if (context) scoped.insight = context;
    return scoped;
  }, [board, snapshotBoard, usingSelection]);
  const briefBoardKey = useMemo(() => JSON.stringify(briefBoard), [briefBoard]);
  const composeKey = `${engineChoice}\u001f${safeTitle}\u001f${intentValue}\u001f${destination}\u001f${briefBoardKey}`;
  const cloudSelected = isCloudEngine(engineChoice);
  const canCompose = cloudSelected && intentValue.trim().length > 0 && briefBoard.items.length > 0;
  const aiCurrent = ai !== null && ai.key === composeKey;
  const aiStatus: 'idle' | 'pending' | 'ready' | 'error' = !canCompose ? 'idle' : !aiCurrent ? 'pending' : ai.status;

  useEffect(() => {
    if (!canCompose) return;
    const controller = new AbortController();
    const cloudEngine = engineChoice as CloudEngine;
    setAi(null);
    writeBrief(
      { board: briefBoard, title: safeTitle, intent: intentValue, destination, engine: cloudEngine },
      controller.signal,
    )
      .then((text) => {
        if (controller.signal.aborted) return;
        const next = typeof text === 'string' ? text.trim() : '';
        if (!next) {
          setAi({ key: composeKey, status: 'error', text: '', original: '', error: 'The AI composer returned an empty brief. Retry, or switch to the local brief.' });
          return;
        }
        setAi({ key: composeKey, status: 'ready', text: next, original: next, error: null });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setAi({ key: composeKey, status: 'error', text: '', original: '', error: describeBriefError(error) });
      });
    return () => controller.abort();
  }, [composeKey, composeNonce, canCompose]);

  const promptText = engineChoice === 'local' ? localBriefText : aiStatus === 'ready' && aiCurrent ? ai.text : '';
  const aiEdited = cloudSelected && aiStatus === 'ready' && aiCurrent && ai.text !== ai.original;

  const spaces = useMemo(() => {
    const groups = new Map<string, { id: string; name: string; items: Board['items'] }>();
    for (const item of snapshotBoard.items) {
      const raw = item.group?.trim();
      const id = raw && raw.length > 0 ? raw : 'Ungrouped';
      const existing = groups.get(id);
      if (existing) existing.items.push(item);
      else groups.set(id, { id, name: id, items: [item] });
    }
    return Array.from(groups.values()).map((group) => ({
      ...group,
      name: group.id === 'Ungrouped' ? 'Ungrouped' : friendlyGroupName(group.id, group.items),
    }));
  }, [snapshotBoard]);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setImage({ status: 'loading' });
    Promise.resolve()
      .then(() => exportPNG(snapshotBoard))
      .then(async (blob) => {
        if (cancelled) return;
        if (!(blob instanceof Blob) || blob.size === 0) throw new Error('The board image came back empty.');
        const dimensions = await measureImage(blob);
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setImage({
          status: 'ready',
          blob,
          url: objectUrl,
          width: dimensions.width,
          height: dimensions.height,
          bytes: blob.size,
        });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setImage({
          status: 'error',
          message: error instanceof Error ? error.message : 'The board image could not be rendered.',
        });
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [snapshotBoard, renderNonce]);

  useEffect(() => {
    let alive = true;
    setService({ status: 'loading' });
    fetchService()
      .then((info) => {
        if (!alive) return;
        setService({ status: 'ready', info });
        setHandoffs(info.handoffs);
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setService({
          status: 'error',
          message: error instanceof Error ? error.message : 'The local publishing service is unavailable.',
        });
      });
    return () => {
      alive = false;
    };
  }, [serviceNonce]);

  const draftKey = `${safeTitle}\u001f${engineChoice}\u001f${scopeChoice}\u001f${destination}\u001f${promptText}\u001f${briefBoardKey}\u001f${
    image.status === 'ready' ? image.url : image.status
  }`;
  const approved = approvedKey !== null && approvedKey === draftKey;

  useEffect(() => {
    setApprovedKey(null);
    setPublishError(null);
  }, [draftKey]);

  useEffect(() => {
    if (receipt) receiptRef.current?.scrollIntoView({ block: 'nearest' });
  }, [receipt]);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, []);

  const flashCopy = useCallback((target: string, ok: boolean, message: string) => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    setCopy({ target, ok, message });
    copyTimer.current = window.setTimeout(() => {
      setCopy({ target: null, ok: true, message: '' });
      copyTimer.current = null;
    }, 2800);
  }, []);

  const isCopied = (target: string) => copy.target === target && copy.ok;

  const serviceReady = service.status === 'ready';
  const limits = serviceReady ? service.info.limits : null;
  const imageLimit = limits ? limits.imageBytes : FALLBACK_IMAGE_LIMIT;
  const intentLimit = limits ? limits.intentChars : FALLBACK_INTENT_LIMIT;
  const dimensionLimit = limits ? (limits.imageDimension ?? limits.dimension ?? FALLBACK_DIMENSION_LIMIT) : FALLBACK_DIMENSION_LIMIT;
  const imageReady = image.status === 'ready';
  const imageTooLarge = image.status === 'ready' && image.bytes > imageLimit;
  const imageBadDimensions =
    image.status === 'ready' && (image.width <= 0 || image.height <= 0 || image.width > dimensionLimit || image.height > dimensionLimit);
  const hasPrompt = promptText.trim().length > 0;
  const briefByteLength = new TextEncoder().encode(promptText).length;
  const titleTooLong = limits !== null && safeTitle.length > limits.titleChars;
  const intentTooLong = limits !== null && intentValue.trim().length > limits.intentChars;
  const briefTooLongChars = limits !== null && promptText.length > limits.briefChars;
  const briefTooLongBytes = limits !== null && briefByteLength > limits.briefBytes;
  const idsTooMany = limits !== null && (snapshotBoard.items.length > limits.idItems || snapshotBoard.edges.length > limits.idItems);
  const idTooLong =
    limits !== null && [...snapshotBoard.items, ...snapshotBoard.edges].some((entry) => entry.id.length === 0 || entry.id.length > limits.idChars);

  let blocker: string | null = null;
  if (!serviceReady) {
    blocker =
      service.status === 'loading'
        ? 'Checking the local publishing service…'
        : 'Local publishing service unavailable. Copy and export still work.';
  } else if (snapshotBoard.items.length === 0) {
    blocker = usingSelection
      ? 'No branches are chosen, so there is nothing to publish. Choose a branch or All board.'
      : 'This scope has no items to publish.';
  } else if (intentValue.trim().length === 0) {
    blocker = cloudSelected
      ? 'Describe the custom task so the AI composer can write the brief.'
      : 'Describe the custom task to generate the prompt.';
  } else if (cloudSelected && aiStatus === 'pending') {
    blocker = `Composing the ${engineLabel(engineChoice)} brief…`;
  } else if (cloudSelected && aiStatus === 'error') {
    blocker = 'The AI brief could not be composed. Retry, or switch to the local brief.';
  } else if (!hasPrompt) {
    blocker = 'Choose a task to generate the prompt.';
  } else if (titleTooLong && limits) {
    blocker = `The board title is longer than the ${limits.titleChars}-character limit. Shorten it before publishing.`;
  } else if (intentTooLong && limits) {
    blocker = `The task is longer than the ${limits.intentChars}-character limit. Shorten it before publishing.`;
  } else if (briefTooLongChars && limits) {
    blocker = `The prompt is ${promptText.length.toLocaleString()} characters, over the ${limits.briefChars.toLocaleString()}-character limit. Narrow the scope before publishing.`;
  } else if (briefTooLongBytes && limits) {
    blocker = `The prompt is ${formatBytes(briefByteLength)} bytes, over the ${formatBytes(limits.briefBytes)} limit. Narrow the scope before publishing.`;
  } else if (idsTooMany && limits) {
    blocker = `This scope has too many items or connections (limit ${limits.idItems}). Narrow the scope before publishing.`;
  } else if (idTooLong && limits) {
    blocker = `An item or connection ID is longer than the ${limits.idChars}-character limit.`;
  } else if (image.status === 'loading') {
    blocker = 'Rendering the exact PNG…';
  } else if (image.status === 'error') {
    blocker = 'The PNG could not be rendered. Refresh the image before publishing.';
  } else if (imageTooLarge) {
    blocker = `The PNG is ${formatBytes(image.bytes)}, over the ${formatBytes(imageLimit)} retrieval limit. Narrow the scope and refresh.`;
  } else if (image.status === 'ready' && imageBadDimensions) {
    blocker = `The PNG is ${image.width} × ${image.height} px, outside the supported ${dimensionLimit} px dimension limit. Narrow the scope and refresh.`;
  }

  const inFlight = publishing || directSending || revokingId !== null;
  const canApprove = blocker === null && !publishing && !directSending;
  const canPublish = canApprove && approved;
  const receiptCurrent = receipt !== null && receipt.key === draftKey;
  const directHandoff =
    receipt && receiptCurrent && !receipt.handoff.revokedAt
      ? { id: receipt.handoff.id, title: receipt.handoff.title, intent: receipt.handoff.intent }
      : null;
  const directBlockedReason =
    publishing
      ? 'Wait for the current action to finish.'
      : directHandoff !== null
        ? null
        : receipt === null
          ? 'Publish a snapshot first. Direct send is a separate, explicit step after local publish.'
          : receipt.handoff.revokedAt
            ? 'This snapshot was revoked. Publish a new snapshot to send it directly.'
            : 'The draft changed after this snapshot was published. Publish the current draft to get a fresh receipt before sending.';
  const activeCount = handoffs.filter((handoff) => !handoff.revokedAt).length;
  const latestActiveId = handoffs.find((handoff) => !handoff.revokedAt)?.id ?? null;
  const receiptActiveId = receipt && !receipt.handoff.revokedAt ? receipt.handoff.id : null;
  const ask = askText(receiptActiveId ?? latestActiveId);
  const destInfo = DESTINATION_INFO[destination];
  const snippet = serviceReady ? buildSnippet(destination, service.info.mcp) : '';
  const destSteps = destInfo.steps(ask);
  const currentTask =
    TASKS.find((task) => task.id === intentChoice) ?? {
      id: 'plan' as TaskId,
      label: 'Plan',
      hint: 'Plan only — propose an approach, no implementation.',
      prompt: 'plan only — propose an approach for the scoped work; do not implement it',
    };
  const currentEngine = ENGINES.find((entry) => entry.id === engineChoice) ?? ENGINES[2];
  const fileStem = useMemo(() => slugify(safeTitle), [safeTitle]);
  const scopeSummary = usingSelection
    ? `selection of ${snapshotBoard.items.length} ${plural(snapshotBoard.items.length, 'item')}`
    : 'whole board';
  const selectionHint = usingSelection
    ? snapshotBoard.items.length === 0
      ? 'No branches chosen — pick one, or switch to All board.'
      : `${snapshotBoard.items.length} ${plural(snapshotBoard.items.length, 'item')} and only the connections between them.`
    : 'Every item and connection on the board.';
  const receiptAsk = receipt ? askText(receipt.handoff.id) : '';
  const briefHeading =
    engineChoice === 'local'
      ? 'Local brief'
      : aiStatus === 'pending'
        ? `${engineLabel(engineChoice)} is writing…`
        : aiEdited
          ? `${engineLabel(engineChoice)} brief · edited`
          : `${engineLabel(engineChoice)} brief`;
  const briefMeta = !hasPrompt
    ? engineChoice === 'local'
      ? 'Waiting for a task'
      : aiStatus === 'pending'
        ? 'Composing'
        : 'No brief yet'
    : `${promptText.length.toLocaleString()} characters${aiEdited ? ' · edited by you' : ''}`;

  function handleToggleBranch(key: string) {
    if (publishing || directSending) return;
    const next = checkedBranchKeys.includes(key) ? checkedBranchKeys.filter((item) => item !== key) : [...checkedBranchKeys, key];
    setBranchPick(next);
    setScopeChoice('selection');
  }

  function handleUseOriginalSelection() {
    if (publishing || directSending || !selectionRequested) return;
    setBranchPick(originalSelectionKeys);
    setScopeChoice('selection');
  }

  function handleEngineChange(next: HandoffEngine) {
    if (publishing || directSending) return;
    if (next === engineChoice) return;
    setEngineChoice(next);
  }

  function handleRetryCompose() {
    setAi(null);
    setComposeNonce((value) => value + 1);
  }

  function handleUseLocalFallback() {
    if (publishing || directSending) return;
    setEngineChoice('local');
  }

  function handleEditBrief(next: string) {
    setAi((previous) => (previous && previous.key === composeKey && previous.status === 'ready' ? { ...previous, text: next } : previous));
  }

  function handleRestoreAiDraft() {
    setAi((previous) => (previous && previous.key === composeKey && previous.status === 'ready' ? { ...previous, text: previous.original } : previous));
  }

  function handleShowConnect() {
    setConnectOpen(true);
    window.setTimeout(() => connectRef.current?.scrollIntoView({ block: 'start' }), 0);
  }

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!inFlight) onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ).filter(
      (element) =>
        element.getAttribute('aria-hidden') !== 'true' &&
        element.offsetParent !== null &&
        !(element instanceof HTMLInputElement && element.type === 'hidden'),
    );
    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0] as HTMLElement;
    const last = focusable[focusable.length - 1] as HTMLElement;
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === dialog || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || active === dialog || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  async function handleCopyPrompt() {
    if (!hasPrompt) return;
    const ok = await writeClipboardText(promptText);
    flashCopy('prompt', ok, ok ? 'Prompt copied.' : 'Clipboard access was blocked. Select the prompt and copy it manually.');
  }

  async function handleCopyImage() {
    if (image.status !== 'ready') return;
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
        throw new Error('unsupported');
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': image.blob })]);
      flashCopy('image', true, 'PNG copied to the clipboard.');
    } catch {
      flashCopy('image', false, "Image copy isn't available in this browser. Use Export PNG instead.");
    }
  }

  async function handleCopySnippet() {
    if (!snippet) return;
    const ok = await writeClipboardText(snippet);
    flashCopy('snippet', ok, ok ? 'Connection snippet copied.' : 'Clipboard access was blocked. Select the snippet and copy it manually.');
  }

  async function handleCopyValue(target: string, value: string, okMessage: string, failMessage: string) {
    const ok = await writeClipboardText(value);
    flashCopy(target, ok, ok ? okMessage : failMessage);
  }

  function handleExportPng() {
    if (image.status !== 'ready') return;
    downloadBlob(image.blob, `${fileStem}-board.png`);
  }

  function handleExportBrief() {
    if (!hasPrompt) return;
    downloadBlob(new Blob([promptText], { type: 'text/markdown;charset=utf-8' }), `${fileStem}-brief.md`);
  }

  function handleExportJson() {
    if (snapshotBoard.items.length === 0) return;
    const data = {
      title: safeTitle,
      scope: usingSelection ? 'selection' : 'all',
      intent: intentValue,
      items: snapshotBoard.items,
      edges: snapshotBoard.edges,
    };
    downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' }), `${fileStem}-snapshot.json`);
  }

  async function handlePublish() {
    if (!canPublish || image.status !== 'ready' || service.status !== 'ready') return;
    const key = draftKey;
    const snapshotBlob = image.blob;
    const payload: PublishPayload = {
      title: safeTitle,
      intent: intentValue,
      destination,
      destinationLabel: DESTINATION_LABELS[destination],
      brief: promptText,
      scope: usingSelection ? 'selection' : 'all',
      itemIds: snapshotBoard.items.map((item) => item.id),
      edgeIds: snapshotBoard.edges.map((edge) => edge.id),
      image: { base64: '' },
    };
    dialogRef.current?.focus({ preventScroll: true });
    setPublishing(true);
    setApprovedKey(null);
    setPublishError(null);
    try {
      const dataUrl = await blobToDataUrl(snapshotBlob);
      payload.image.base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
      const handoff = await createHandoff(payload);
      await rememberScope(boardId, handoff.id, snapshotBoard);
      setHandoffs((previous) => [handoff, ...previous.filter((item) => item.id !== handoff.id)]);
      setReceipt({ handoff, key });
      setConfirmRevokeId(null);
      setRevokeError(null);
    } catch (error) {
      setPublishError(error instanceof Error ? error.message : 'The snapshot could not be published.');
    } finally {
      setPublishing(false);
    }
  }

  async function handleRevoke(id: string) {
    dialogRef.current?.focus({ preventScroll: true });
    setRevokingId(id);
    setRevokeError(null);
    try {
      const updated = await revokeHandoff(id);
      setHandoffs((previous) => previous.map((item) => (item.id === id ? updated : item)));
      setReceipt((previous) => (previous && previous.handoff.id === id ? { ...previous, handoff: updated } : previous));
      setConfirmRevokeId(null);
    } catch (error) {
      setRevokeError(error instanceof Error ? error.message : 'The snapshot could not be revoked.');
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <div
      className="sp-hf-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !inFlight) onClose();
      }}
    >
      <div
        className="sp-hf-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${baseId}-heading`}
        aria-busy={inFlight}
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={handleDialogKeyDown}
      >
        <header className="sp-hf-header">
          <div className="sp-hf-brand">
            <span className="sp-hf-mark" aria-hidden="true">
              <Send size={18} strokeWidth={2.2} />
            </span>
            <div className="sp-hf-brand-text">
              <p className="sp-hf-eyebrow">Spoke · Handoff</p>
              <h1 id={`${baseId}-heading`}>Review before you publish</h1>
            </div>
          </div>
          <div className="sp-hf-header-side">
            <span className="sp-hf-title-chip" title={safeTitle}>
              <FileText size={14} />
              <span>{safeTitle}</span>
            </span>
            <span className="sp-hf-status-pill" data-state={service.status}>
              <span className="sp-hf-dot" aria-hidden="true" />
              {service.status === 'ready' ? 'Local service ready' : service.status === 'loading' ? 'Checking service' : 'Service unavailable'}
            </span>
            <button
              type="button"
              className="sp-hf-icon-btn"
              aria-label="Close handoff review"
              onClick={() => {
                if (!inFlight) onClose();
              }}
              disabled={inFlight}
            >
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="sp-hf-body">
          <div className="sp-hf-col sp-hf-col-preview">
            <section className="sp-hf-panel sp-hf-panel-stage" aria-labelledby={`${baseId}-image`}>
              <div className="sp-hf-panel-head">
                <div>
                  <p className="sp-hf-eyebrow">Board image</p>
                  <h2 id={`${baseId}-image`}>Exact matching PNG</h2>
                </div>
                <div className="sp-hf-actions">
                  <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={() => void handleCopyImage()} disabled={!imageReady}>
                    {isCopied('image') ? <Check size={14} /> : <ImageIcon size={14} />}
                    {isCopied('image') ? 'Copied' : 'Copy image'}
                  </button>
                  <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={handleExportPng} disabled={!imageReady}>
                    <Download size={14} />
                    Export PNG
                  </button>
                </div>
              </div>
              <div className="sp-hf-stage">
                {image.status === 'loading' && (
                  <div className="sp-hf-stage-state" role="status">
                    <Loader2 size={22} className="sp-hf-spin" />
                    <strong>Rendering the exact PNG</strong>
                    <span>Using the current scope and board content.</span>
                  </div>
                )}
                {image.status === 'error' && (
                  <div className="sp-hf-stage-state sp-hf-stage-error" role="alert">
                    <AlertCircle size={22} />
                    <strong>Image could not be rendered</strong>
                    <span>{image.message}</span>
                    <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={() => setRenderNonce((value) => value + 1)}>
                      <RefreshCw size={14} />
                      Refresh image
                    </button>
                  </div>
                )}
                {image.status === 'ready' && (
                  <img className="sp-hf-image" src={image.url} alt={`Board preview for ${safeTitle}: ${scopeSummary}`} />
                )}
              </div>
              <div className="sp-hf-meta-row">
                {image.status === 'ready' ? (
                  <>
                    <span className="sp-hf-chip">
                      <ImageIcon size={13} />
                      {image.width} × {image.height} px
                    </span>
                    <span className="sp-hf-chip">{formatBytes(image.bytes)}</span>
                    <span className="sp-hf-chip">PNG</span>
                    {imageTooLarge && (
                      <span className="sp-hf-chip sp-hf-chip-warn">
                        <AlertCircle size={13} />
                        Over {formatBytes(imageLimit)} retrieval limit
                      </span>
                    )}
                  </>
                ) : (
                  <span className="sp-hf-chip">{image.status === 'loading' ? 'Rendering…' : 'No image available'}</span>
                )}
                <span className="sp-hf-chip">
                  {snapshotBoard.items.length} {plural(snapshotBoard.items.length, 'item')}
                </span>
                <span className="sp-hf-chip">
                  {snapshotBoard.edges.length} {plural(snapshotBoard.edges.length, 'connection')}
                </span>
              </div>
            </section>

            <section className="sp-hf-panel sp-hf-brief-panel" aria-labelledby={`${baseId}-prompt`} aria-busy={cloudSelected && aiStatus === 'pending'}>
              <div className="sp-hf-panel-head">
                <div>
                  <p className="sp-hf-eyebrow">
                    {engineChoice === 'local' ? 'Prompt · local' : `Prompt · ${engineLabel(engineChoice)}`}
                  </p>
                  <h2 id={`${baseId}-prompt`}>{briefHeading}</h2>
                </div>
                <div className="sp-hf-actions">
                  {cloudSelected && aiStatus === 'ready' && aiEdited && (
                    <button type="button" className="sp-hf-mini-btn" onClick={handleRestoreAiDraft}>
                      <RotateCcw size={13} />
                      Restore AI draft
                    </button>
                  )}
                  <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={handleExportBrief} disabled={!hasPrompt}>
                    <Download size={14} />
                    Export brief
                  </button>
                  <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={() => void handleCopyPrompt()} disabled={!hasPrompt}>
                    {isCopied('prompt') ? <Check size={14} /> : <Copy size={14} />}
                    {isCopied('prompt') ? 'Copied' : 'Copy prompt'}
                  </button>
                </div>
              </div>

              {engineChoice === 'local' ? (
                <pre className="sp-hf-prompt" aria-label="Generated handoff prompt" tabIndex={0}>
                  {localBriefText || 'Choose a task to generate the prompt.'}
                </pre>
              ) : aiStatus === 'pending' || aiStatus === 'idle' ? (
                <div className="sp-hf-brief-state" role="status" aria-live="polite">
                  {aiStatus === 'pending' ? (
                    <>
                      <Loader2 size={20} className="sp-hf-spin" />
                      <strong>Composing your brief with {engineLabel(engineChoice)}</strong>
                      <span>Reading only the in-scope cards and connections. Earlier results were cleared.</span>
                      <div className="sp-hf-skeleton" aria-hidden="true">
                        <span />
                        <span />
                        <span />
                        <span />
                      </div>
                    </>
                  ) : (
                    <>
                      <PenLine size={20} />
                      <strong>Nothing to compose yet</strong>
                      <span>{intentValue.trim().length === 0 ? 'Describe the custom task to start.' : 'Choose at least one branch in scope.'}</span>
                    </>
                  )}
                </div>
              ) : aiStatus === 'error' ? (
                <div className="sp-hf-brief-state sp-hf-brief-error" role="alert">
                  <AlertCircle size={20} />
                  <strong>The AI brief could not be composed</strong>
                  <span>{ai?.error ?? 'The AI composer did not answer.'}</span>
                  <div className="sp-hf-brief-state-actions">
                    <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={handleRetryCompose} disabled={publishing || directSending}>
                      <RefreshCw size={14} />
                      Retry
                    </button>
                    <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={handleUseLocalFallback} disabled={publishing || directSending}>
                      <Cpu size={14} />
                      Use local brief
                    </button>
                  </div>
                </div>
              ) : (
                <div className="sp-hf-brief-edit-wrap">
                  <textarea
                    className="sp-hf-prompt sp-hf-prompt-edit"
                    aria-label="Generated handoff prompt"
                    value={ai?.text ?? ''}
                    onChange={(event) => handleEditBrief(event.target.value)}
                    spellCheck={false}
                    rows={14}
                    disabled={publishing || directSending}
                  />
                  <p className="sp-hf-brief-edit-hint">
                    <Sparkles size={13} aria-hidden="true" />
                    {aiEdited ? 'Edited by you — this exact text is what publishes.' : 'Edit freely. Any change resets approval.'}
                  </p>
                </div>
              )}

              <div className="sp-hf-prompt-foot">
                <span>{briefMeta}</span>
                <span className="sp-hf-prompt-note">
                  <Lock size={12} />
                  Stored only when you publish
                </span>
              </div>
            </section>

            <section className="sp-hf-panel sp-hf-spaces" aria-labelledby={`${baseId}-spaces`}>
              <div className="sp-hf-panel-head sp-hf-panel-head-tight">
                <div>
                  <p className="sp-hf-eyebrow">Grouped by space</p>
                  <h2 id={`${baseId}-spaces`}>What this snapshot includes</h2>
                </div>
                <div className="sp-hf-actions">
                  <span className="sp-hf-muted-note">
                    {spaces.length} {plural(spaces.length, 'space')}
                  </span>
                  <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={handleExportJson} disabled={snapshotBoard.items.length === 0}>
                    <Download size={14} />
                    Export JSON
                  </button>
                </div>
              </div>
              {spaces.length === 0 ? (
                <p className="sp-hf-empty">No items fall inside this scope.</p>
              ) : (
                <div className="sp-hf-space-list">
                  {spaces.map((space) => (
                    <div className="sp-hf-space" key={space.id}>
                      <div className="sp-hf-space-head">
                        <span className="sp-hf-space-name">
                          <Layers size={13} />
                          {space.name}
                        </span>
                        <span className="sp-hf-count">{space.items.length}</span>
                      </div>
                      <ul className="sp-hf-space-items">
                        {space.items.map((item) => (
                          <li key={item.id}>{item.text.trim() || 'Untitled item'}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          <div className="sp-hf-col sp-hf-col-review">
            <section className="sp-hf-panel sp-hf-settings" aria-labelledby={`${baseId}-setup`}>
              <div className="sp-hf-panel-head">
                <div>
                  <p className="sp-hf-eyebrow">Setup</p>
                  <h2 id={`${baseId}-setup`}>Scope, task, engine and destination</h2>
                </div>
              </div>
              <div className="sp-hf-panel-body">
                <div className="sp-hf-field">
                  <div className="sp-hf-label">
                    <span className="sp-hf-step" aria-hidden="true">
                      1
                    </span>
                    Scope
                  </div>
                  <div className="sp-hf-segment" role="group" aria-label="Snapshot scope">
                    <button
                      type="button"
                      className="sp-hf-segment-btn"
                      aria-pressed={!usingSelection}
                      onClick={() => setScopeChoice('all')}
                      disabled={publishing || directSending}
                    >
                      <span>All board</span>
                      <span className="sp-hf-count">{allBoard.items.length}</span>
                    </button>
                    <button
                      type="button"
                      className="sp-hf-segment-btn"
                      aria-pressed={usingSelection}
                      onClick={() => {
                        if (selectionRequested) setBranchPick(originalSelectionKeys);
                        else setBranchPick([]);
                        setScopeChoice('selection');
                      }}
                      disabled={publishing || directSending || (!selectionRequested && !usingSelection)}
                      title={selectionRequested ? 'Use the original board selection' : usingSelection ? 'Clear branch choices' : 'Select cards on the board first'}
                    >
                      <span>Selection</span>
                      <span className="sp-hf-count">
                        {usingSelection ? snapshotBoard.items.length : selectionRequested ? selectionBoard.items.length : 'None'}
                      </span>
                    </button>
                  </div>
                  <details className="sp-hf-branches" onToggle={(event) => setBranchesOpen(event.currentTarget.open)}>
                    <summary className="sp-hf-branches-summary">Choose branches</summary>
                    {branchesOpen && (
                      <div className="sp-hf-branches-body">
                        {branches.length === 0 ? (
                          <p className="sp-hf-branches-empty">No active groups or thoughts on this board.</p>
                        ) : (
                          <ul className="sp-hf-branches-list">
                            {branches.map((branch) => (
                              <li key={branch.key}>
                                <label className="sp-hf-branch">
                                  <input
                                    type="checkbox"
                                    checked={checkedKeySet.has(branch.key)}
                                    onChange={() => handleToggleBranch(branch.key)}
                                    disabled={publishing || directSending}
                                  />
                                  <span className="sp-hf-branch-label">{branch.label}</span>
                                  {branch.kind === 'group' && <span className="sp-hf-count">{branch.itemIds.length}</span>}
                                </label>
                              </li>
                            ))}
                          </ul>
                        )}
                        <button
                          type="button"
                          className="sp-hf-mini-btn"
                          onClick={handleUseOriginalSelection}
                          disabled={publishing || directSending || !selectionRequested || matchesOriginalSelection}
                          title={selectionRequested ? undefined : 'No board selection to restore'}
                        >
                          Use original selection
                        </button>
                      </div>
                    )}
                  </details>
                  <p className="sp-hf-hint">{selectionHint}</p>
                </div>

                <div className="sp-hf-field">
                  <div className="sp-hf-label">
                    <span className="sp-hf-step" aria-hidden="true">
                      2
                    </span>
                    Task
                  </div>
                  <div className="sp-hf-options sp-hf-options-tasks" role="group" aria-label="Task for the receiving agent">
                    {TASKS.map((task) => (
                      <button
                        key={task.id}
                        type="button"
                        className="sp-hf-option"
                        aria-pressed={intentChoice === task.id}
                        onClick={() => setIntentChoice(task.id)}
                        disabled={publishing || directSending}
                      >
                        {task.label}
                      </button>
                    ))}
                  </div>
                  {intentChoice === 'custom' ? (
                    <div className="sp-hf-custom">
                      <label className="sp-hf-sublabel" htmlFor={`${baseId}-custom`}>
                        Custom task
                      </label>
                      <textarea
                        id={`${baseId}-custom`}
                        className="sp-hf-textarea"
                        value={customIntent}
                        onChange={(event) => setCustomIntent(event.target.value)}
                        maxLength={intentLimit}
                        rows={3}
                        placeholder="Tell the receiving agent what to do with this snapshot."
                        disabled={publishing || directSending}
                      />
                      <span className="sp-hf-char">
                        {customIntent.length}/{intentLimit}
                      </span>
                    </div>
                  ) : (
                    <p className="sp-hf-hint">{currentTask.hint}</p>
                  )}
                </div>

                <div className="sp-hf-field">
                  <div className="sp-hf-label">
                    <span className="sp-hf-step" aria-hidden="true">
                      3
                    </span>
                    Brief engine
                  </div>
                  <div className="sp-hf-options sp-hf-options-engines" role="group" aria-label="Brief engine">
                    {ENGINES.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        className="sp-hf-option sp-hf-option-engine"
                        aria-pressed={engineChoice === entry.id}
                        onClick={() => handleEngineChange(entry.id)}
                        disabled={publishing || directSending}
                      >
                        {entry.id === 'local' ? <Cpu size={14} aria-hidden="true" /> : <Cloud size={14} aria-hidden="true" />}
                        <span>{entry.label}</span>
                      </button>
                    ))}
                  </div>
                  <p className="sp-hf-hint">{currentEngine.hint}</p>
                </div>

                <div className="sp-hf-field sp-hf-field-last">
                  <div className="sp-hf-label">
                    <span className="sp-hf-step" aria-hidden="true">
                      4
                    </span>
                    Destination
                  </div>
                  <div className="sp-hf-options sp-hf-options-dest" role="group" aria-label="Destination and retrieval">
                    {DESTINATION_IDS.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className="sp-hf-option sp-hf-option-stack"
                        aria-pressed={destination === id}
                        onClick={() => setDestination(id)}
                        disabled={publishing || directSending}
                      >
                        <span>{DESTINATION_LABELS[id]}</span>
                        <small>{DESTINATION_INFO[id].short}</small>
                      </button>
                    ))}
                  </div>
                  <p className="sp-hf-hint">{destInfo.summary}</p>
                  <button type="button" className="sp-hf-link-btn" onClick={handleShowConnect}>
                    <Terminal size={14} />
                    Read-only MCP steps and config for {DESTINATION_LABELS[destination]}
                    <ArrowDown size={14} />
                  </button>
                </div>
              </div>
            </section>

            <section className="sp-hf-panel sp-hf-connect-panel-wrap" ref={connectRef} aria-labelledby={`${baseId}-connect`}>
              <details className="sp-hf-disclosure" open={connectOpen} onToggle={(event) => setConnectOpen(event.currentTarget.open)}>
                <summary className="sp-hf-disclosure-summary">
                  <span className="sp-hf-disclosure-title">
                    <Terminal size={15} aria-hidden="true" />
                    <span>
                      <span className="sp-hf-eyebrow">Read-only MCP retrieval</span>
                      <span className="sp-hf-disclosure-heading" id={`${baseId}-connect`}>
                        {destInfo.title}
                      </span>
                    </span>
                  </span>
                  <span className="sp-hf-disclosure-side">
                    <span className="sp-hf-muted-note sp-hf-readonly-note">
                      <Lock size={12} />
                      Read-only stdio MCP
                    </span>
                    <ChevronDown size={16} className="sp-hf-chevron" aria-hidden="true" />
                  </span>
                </summary>
                <div className="sp-hf-panel-body">
                  <div className="sp-hf-connect sp-hf-connect-panel">
                    <p className="sp-hf-connect-summary">{destInfo.summary}</p>
                    <ol className="sp-hf-steps">
                      {destSteps.map((step, index) => (
                        <li key={index}>{step}</li>
                      ))}
                    </ol>
                    <div className="sp-hf-snippet">
                      <div className="sp-hf-snippet-head">
                        <span>{destInfo.snippetLabel}</span>
                        <button type="button" className="sp-hf-snippet-copy" onClick={() => void handleCopySnippet()} disabled={!snippet}>
                          {isCopied('snippet') ? <Check size={13} /> : <Copy size={13} />}
                          {isCopied('snippet') ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                      <pre>
                        <code>{snippet || 'Local service unavailable. Start Spoke with Vite dev or preview to get the exact command.'}</code>
                      </pre>
                    </div>
                    <p className="sp-hf-connect-note">
                      <Info size={13} />
                      <span>{destInfo.note}</span>
                    </p>
                  </div>
                </div>
              </details>
            </section>

            <section className="sp-hf-panel" aria-labelledby={`${baseId}-publish`}>
              <div className="sp-hf-panel-head">
                <div>
                  <p className="sp-hf-eyebrow">Publish</p>
                  <h2 id={`${baseId}-publish`}>Local snapshots</h2>
                </div>
                {serviceReady && (
                  <span className="sp-hf-count">
                    {activeCount} available
                  </span>
                )}
              </div>
              <div className="sp-hf-panel-body">
                {service.status === 'loading' && (
                  <div className="sp-hf-service" data-state="loading" role="status">
                    <Loader2 size={15} className="sp-hf-spin" />
                    <span>Checking the local publishing service…</span>
                  </div>
                )}
                {service.status === 'error' && (
                  <div className="sp-hf-service" data-state="error" role="alert">
                    <AlertCircle size={15} />
                    <div>
                      <strong>Local publishing service unavailable</strong>
                      <span>{service.message} Copy and export still work.</span>
                    </div>
                    <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={() => setServiceNonce((value) => value + 1)}>
                      <RefreshCw size={14} />
                      Retry
                    </button>
                  </div>
                )}
                {service.status === 'ready' && (
                  <div className="sp-hf-service" data-state="ready">
                    <Server size={15} />
                    <div>
                      <strong>Publishing service ready</strong>
                      <span>Loopback only. Snapshots stay in local app data. Nothing is sent externally until you choose Direct send.</span>
                    </div>
                  </div>
                )}

                {publishError && (
                  <div className="sp-hf-alert" role="alert">
                    <AlertCircle size={15} />
                    <span>{publishError}</span>
                  </div>
                )}

                {receipt && (
                  <div
                    className={`sp-hf-receipt${receiptCurrent && !receipt.handoff.revokedAt ? '' : ' sp-hf-receipt-stale'}`}
                    ref={receiptRef}
                    role="status"
                  >
                    {receipt.handoff.revokedAt ? <Ban size={18} /> : <CheckCircle2 size={18} />}
                    <div className="sp-hf-receipt-body">
                      <strong>
                        {receipt.handoff.revokedAt
                          ? 'Published, then revoked'
                          : receiptCurrent
                            ? 'Snapshot published'
                            : 'Snapshot published · draft has changed'}
                      </strong>
                      <p>
                        {receipt.handoff.revokedAt
                          ? "Connected MCP hosts can no longer retrieve this snapshot. Copies already retrieved or sent directly are outside Spoke's control."
                          : receiptCurrent
                            ? 'Saved locally for connected MCP hosts. Nothing was sent externally.'
                            : 'The earlier snapshot is unchanged. Publish the current draft to create a new one.'}
                      </p>
                      <div className="sp-hf-receipt-id">
                        <code>{receipt.handoff.id}</code>
                        <button
                          type="button"
                          className="sp-hf-mini-btn"
                          onClick={() =>
                            void handleCopyValue('id', receipt.handoff.id, 'Snapshot ID copied.', 'Clipboard access was blocked. Select the ID and copy it manually.')
                          }
                        >
                          {isCopied('id') ? <Check size={13} /> : <Copy size={13} />}
                          {isCopied('id') ? 'Copied' : 'Copy ID'}
                        </button>
                      </div>
                      {!receipt.handoff.revokedAt && (
                        <div className="sp-hf-ask">
                          <span>{receiptAsk}</span>
                          <button
                            type="button"
                            className="sp-hf-mini-btn"
                            onClick={() =>
                              void handleCopyValue('ask', receiptAsk, 'Request copied.', 'Clipboard access was blocked. Select the text and copy it manually.')
                            }
                          >
                            {isCopied('ask') ? <Check size={13} /> : <Copy size={13} />}
                            {isCopied('ask') ? 'Copied' : 'Copy ask'}
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="sp-hf-pub-head">
                  <h3>Published snapshots</h3>
                  <span className="sp-hf-count">{handoffs.length}</span>
                  <button
                    type="button"
                    className="sp-hf-mini-btn sp-hf-refresh-btn"
                    onClick={() => setServiceNonce((value) => value + 1)}
                    disabled={service.status === 'loading'}
                  >
                    <RefreshCw size={13} className={service.status === 'loading' ? 'sp-hf-spin' : undefined} />
                    Refresh
                  </button>
                </div>
                {revokeError && (
                  <div className="sp-hf-alert" role="alert">
                    <AlertCircle size={15} />
                    <span>{revokeError}</span>
                  </div>
                )}
                {handoffs.length === 0 ? (
                  <p className="sp-hf-empty-box">
                    <Clock size={16} />
                    Nothing published yet. Approved snapshots appear here and in list_handoffs.
                  </p>
                ) : (
                  <ul className="sp-hf-pub-list">
                    {handoffs.map((handoff) => {
                      const revoked = Boolean(handoff.revokedAt);
                      const confirming = confirmRevokeId === handoff.id;
                      const busy = revokingId === handoff.id;
                      return (
                        <li key={handoff.id} className="sp-hf-pub" data-revoked={revoked}>
                          <div className="sp-hf-pub-top">
                            <div className="sp-hf-pub-title">
                              <strong>{handoff.title}</strong>
                              <code>{handoff.id}</code>
                            </div>
                            <span className="sp-hf-pub-status" data-state={revoked ? 'revoked' : 'available'}>
                              {revoked ? 'Retrieval revoked' : 'Available for retrieval'}
                            </span>
                          </div>
                          <p className="sp-hf-pub-meta">
                            {handoff.itemCount} {plural(handoff.itemCount, 'item')} · {handoff.edgeCount} {plural(handoff.edgeCount, 'connection')} ·{' '}
                            {handoff.image.width}×{handoff.image.height} PNG · {handoff.destinationLabel} guidance · {formatWhen(handoff.approvedAt)}
                          </p>
                          {!revoked && <AgentProgress snapshot={handoff.id} boardId={boardId} board={board} focusItem={focusItem} />}
                          {revoked ? (
                            <p className="sp-hf-pub-note">
                              Revoked {formatWhen(handoff.revokedAt ?? handoff.approvedAt)}. MCP retrieval returns nothing for this ID.
                            </p>
                          ) : (
                            <div className="sp-hf-pub-actions">
                              <button
                                type="button"
                                className="sp-hf-btn sp-hf-btn-sm"
                                onClick={() =>
                                  void handleCopyValue(
                                    `request:${handoff.id}`,
                                    askText(handoff.id),
                                    'Request copied.',
                                    'Clipboard access was blocked. Select the text and copy it manually.',
                                  )
                                }
                              >
                                {isCopied(`request:${handoff.id}`) ? <Check size={14} /> : <Copy size={14} />}
                                {isCopied(`request:${handoff.id}`) ? 'Copied' : 'Copy request'}
                              </button>
                              {confirming ? (
                                <>
                                  <span className="sp-hf-confirm-text">Revoke retrieval? Connected hosts will stop seeing this snapshot.</span>
                                  <button
                                    type="button"
                                    className="sp-hf-btn sp-hf-btn-sm sp-hf-btn-danger"
                                    onClick={() => void handleRevoke(handoff.id)}
                                    disabled={busy || directSending}
                                  >
                                    {busy ? <Loader2 size={14} className="sp-hf-spin" /> : <Ban size={14} />}
                                    {busy ? 'Revoking…' : 'Confirm revoke'}
                                  </button>
                                  <button
                                    type="button"
                                    className="sp-hf-btn sp-hf-btn-sm"
                                    onClick={() => {
                                      dialogRef.current?.focus({ preventScroll: true });
                                      setConfirmRevokeId(null);
                                    }}
                                    disabled={busy || directSending}
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="sp-hf-btn sp-hf-btn-sm sp-hf-btn-quiet-danger"
                                  onClick={() => {
                                    dialogRef.current?.focus({ preventScroll: true });
                                    setConfirmRevokeId(handoff.id);
                                    setRevokeError(null);
                                  }}
                                  disabled={directSending}
                                >
                                  <Trash2 size={14} />
                                  Revoke retrieval
                                </button>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="sp-hf-panel-note">
                  <Info size={13} />
                  <span>Updates are agent reports, not verified changes. Revoking stops future MCP reads, not copies already taken.</span>
                </p>
              </div>
            </section>

            <DirectDelivery
              destination={destination}
              destinationLabel={DESTINATION_LABELS[destination]}
              handoff={directHandoff}
              blockedReason={directBlockedReason}
              taskId={intentChoice}
              taskLabel={currentTask.label}
              taskPrompt={intentValue}
              onSendingChange={setDirectSending}
            />
          </div>
        </div>

        <footer className="sp-hf-footer">
          <label className={`sp-hf-approve${canApprove ? '' : ' sp-hf-approve-disabled'}`}>
            <input
              type="checkbox"
              checked={approved}
              disabled={!canApprove}
              onChange={(event) => setApprovedKey(event.target.checked ? draftKey : null)}
            />
            <span>
              <strong>Approve this exact prompt and PNG</strong>
              <small>Saves a local snapshot for connected MCP hosts. Sends nothing until you choose Direct send.</small>
            </span>
          </label>
          <div className="sp-hf-footer-actions">
            {publishing ? (
              <span className="sp-hf-footer-state">
                <Loader2 size={14} className="sp-hf-spin" />
                Saving snapshot…
              </span>
            ) : blocker ? (
              <span className="sp-hf-blocker">
                <AlertCircle size={14} />
                {blocker}
              </span>
            ) : publishError ? (
              <span className="sp-hf-blocker">
                <AlertCircle size={14} />
                {publishError}
              </span>
            ) : !approved ? (
              <span className="sp-hf-footer-state">
                <Lock size={14} />
                Approval required
              </span>
            ) : (
              <span className="sp-hf-footer-state" data-ready="true">
                <CheckCircle2 size={14} />
                Ready to publish
              </span>
            )}
            <button type="button" className="sp-hf-btn sp-hf-btn-primary sp-hf-btn-lg" onClick={() => void handlePublish()} disabled={!canPublish}>
              {publishing ? <Loader2 size={17} className="sp-hf-spin" /> : <ShieldCheck size={17} />}
              {publishing ? 'Publishing…' : 'Publish snapshot'}
            </button>
          </div>
        </footer>

        {copy.target && (
          <div className="sp-hf-toast" role="status" aria-live="polite" data-ok={copy.ok}>
            {copy.ok ? <Check size={15} /> : <AlertCircle size={15} />}
            <span>{copy.message}</span>
          </div>
        )}
      </div>
    </div>
  );
}
