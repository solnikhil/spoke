import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { hasInsight, think } from './studio.ts';
import type { Insight } from './studio.ts';
import type { Board } from './model.ts';
import { appendTurn, recallContext, type MemoryLink } from './projectMemory.ts';
import { localDraft } from './localDraft.ts';

export type Source = 'typed' | 'voice';
export type StudioEngine = 'nexus' | 'gemini' | 'local';
export type CloudEngine = 'nexus' | 'gemini';
export type StudioBoard = Board & { insight?: Insight };

export const ENGINE_LABEL: Record<StudioEngine, string> = {
  nexus: 'Nexus Auto',
  gemini: 'Gemini',
  local: 'Local',
};

export interface StudioTranscriptEntry {
  id: string;
  at: number;
  source: Source;
  text: string;
  changed: boolean;
  detail?: string;
  pending?: boolean;
}

export interface StudioDoc {
  memory?: MemoryLink[];
  id: string;
  board: StudioBoard;
  transcript: StudioTranscriptEntry[];
}

export interface StudioViewState {
  boards: StudioDoc[];
  activeId: string;
  selected: string[];
}

export type NoticeKind = 'info' | 'success' | 'error';
export type NoticeAction = { type: 'retry'; text: string; source: Source };

export type StudioAction =
  | { type: 'interpret'; id: string; text: string; source: Source; at: number; detail?: string }
  | { type: 'say'; id: string; boardId: string; text: string; source: Source; at: number }
  | {
      type: 'thought-applied';
      engine: CloudEngine;
      boardId: string;
      entryId: string;
      board: StudioBoard;
      changed: boolean;
      detail: string;
      at: number;
    }
  | { type: 'thought-failed'; boardId: string; entryId: string; detail: string }
  | { type: 'thought-stopped'; boardId: string; entryId: string; detail: string }
  | { type: 'insight-set'; boardId: string; expected: Board; insight: Insight };

export interface UseStudioOptions {
  getState: () => StudioViewState;
  dispatch: (action: StudioAction) => void;
  engine: StudioEngine;
  available: Record<string, boolean>;
  ready: boolean;
  draft: string;
  previewDelay: number;
  notify: (kind: NoticeKind, message: string, action?: NoticeAction) => void;
  onIdle: () => void;
}

export interface StudioController {
  busy: boolean;
  resultTick: number;
  previewBoard: Board | null;
  streaming: boolean;
  isBusy: () => boolean;
  processUtterance: (text: string, source: Source) => void;
  interrupt: (clearQueue?: boolean) => void;
  noteManualChange: () => void;
  regenerateInsight: (board: Board, boardId: string, selected: string[]) => void;
  clearPreview: () => void;
}

interface QueueItem {
  id: string;
  boardId: string;
  text: string;
  source: Source;
  at: number;
  selected: string[];
  engine: CloudEngine;
}

const PREVIEW_THROTTLE_MS = 500;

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function boardContent(board: Board): string {
  return JSON.stringify({ items: board.items, edges: board.edges });
}

export function contentEqual(a: Board, b: Board): boolean {
  return boardContent(a) === boardContent(b);
}

export function semanticSignature(board: Board): string {
  return JSON.stringify({
    items: board.items.map((item) => [item.id, item.text, item.kind, item.status, item.group ?? '']),
    edges: board.edges.map((edge) => [edge.id, edge.from, edge.to, edge.label ?? '']),
  });
}

export function stripInsight(board: Board): Board {
  const { insight: _drop, ...rest } = board as StudioBoard;
  return rest as Board;
}

function isBoardLike(value: unknown): value is Board {
  return isRecord(value) && Array.isArray(value.items) && Array.isArray(value.edges);
}

function asInsight(value: unknown): Insight | null {
  if (!isRecord(value)) return null;
  if (typeof value.summary !== 'string') return null;
  if (!Array.isArray(value.decisions) || !Array.isArray(value.questions) || !Array.isArray(value.considerations)) {
    return null;
  }
  return value as unknown as Insight;
}

function carriedInsight(prior: Insight | undefined, incoming: unknown, board: Board): Insight | undefined {
  const next = asInsight(incoming);
  if (next && hasInsight(next)) return next;
  const fromBoard = asInsight((board as StudioBoard).insight);
  if (fromBoard && hasInsight(fromBoard)) return fromBoard;
  if (prior && hasInsight(prior)) return prior;
  return undefined;
}

export function useStudio(options: UseStudioOptions): StudioController {
  const optsRef = useRef(options);
  optsRef.current = options;

  const [busy, setBusy] = useState(false);
  const [resultTick, setResultTick] = useState(0);
  const [previewBoard, setPreviewBoard] = useState<Board | null>(null);
  const [progress, setProgress] = useState<{ board: Board; streaming: boolean } | null>(null);

  const busyRef = useRef(false);
  const runningRef = useRef(false);
  const queueRef = useRef<QueueItem[]>([]);
  const genRef = useRef(0);
  const activeRef = useRef<{ gen: number; controller: AbortController } | null>(null);
  const insightRef = useRef<{ gen: number; controller: AbortController } | null>(null);
  const insightGenRef = useRef(0);
  const refreshedTick = useRef(0);
  const previewRef = useRef<{ gen: number; controller: AbortController; text: string } | null>(null);
  const previewGenRef = useRef(0);
  const previewForRef = useRef('');
  const lastPreviewAtRef = useRef(0);
  const turnsRef = useRef<Map<string, string[]>>(new Map());
  const engineRef = useRef(options.engine);

  const markBusy = useCallback((value: boolean) => {
    busyRef.current = value;
    setBusy(value);
  }, []);

  const invalidatePreview = useCallback(() => {
    previewGenRef.current += 1;
    const current = previewRef.current;
    previewRef.current = null;
    if (current) {
      try {
        current.controller.abort();
      } catch {
        void 0;
      }
    }
  }, []);

  const clearPreview = useCallback(() => {
    invalidatePreview();
    previewForRef.current = '';
    setPreviewBoard(null);
  }, [invalidatePreview]);

  const abortInsight = useCallback(() => {
    insightGenRef.current += 1;
    const current = insightRef.current;
    insightRef.current = null;
    if (current) {
      try {
        current.controller.abort();
      } catch {
        void 0;
      }
    }
  }, []);

  const resolveCloud = useCallback((): CloudEngine | null => {
    const o = optsRef.current;
    if (o.engine === 'local') return null;
    if (!o.ready) return null;
    if (o.available[o.engine] !== true) return null;
    return o.engine;
  }, []);

  const runItem = useCallback(
    async (item: QueueItem): Promise<void> => {
      const gen = ++genRef.current;
      const controller = new AbortController();
      activeRef.current = { gen, controller };
      abortInsight();
      clearPreview();

      const opts = optsRef.current;
      const start = opts.getState();
      const startDoc = start.boards.find((entry) => entry.id === item.boardId);
      if (!startDoc || start.activeId !== item.boardId) {
        if (activeRef.current?.gen === gen) activeRef.current = null;
        opts.dispatch({ type: 'thought-stopped', boardId: item.boardId, entryId: item.id, detail: 'Stopped · board changed' });
        return;
      }
      const snapshot: StudioBoard = startDoc.board;
      const snapshotSignature = semanticSignature(snapshot);
      const liveIds = new Set(startDoc.board.items.map((entry) => entry.id));
      const selected = item.selected.filter((id) => liveIds.has(id));
      const recent = turnsRef.current.get(item.boardId) ?? [];
      const context = item.engine === 'nexus' ? recallContext(startDoc, item.text, selected, recent) : recent;

      let result: { board: Board; insight: Insight; model: string } | null = null;
      let failed = false;
      try {
        const draft = item.engine === 'nexus' ? localDraft(snapshot, item.text, selected) : null;
        setProgress(draft ? { board: draft, streaming: false } : null);
        const out = await think(
          { board: snapshot, selected, text: item.text, context, engine: item.engine },
          controller.signal,
          board => {
            if (gen !== genRef.current || controller.signal.aborted) return;
            const current = optsRef.current;
            if (current.engine !== item.engine || current.getState().activeId !== item.boardId) return;
            setProgress({ board, streaming: true });
          },
        );
        if (isRecord(out) && isBoardLike(out.board) && isRecord(out.insight)) {
          result = { board: out.board, insight: out.insight, model: typeof out.model === 'string' ? out.model : '' };
        } else {
          failed = true;
        }
      } catch {
        failed = true;
      }
      if (activeRef.current?.gen === gen) {
        activeRef.current = null;
        setProgress(null);
      }

      if (gen !== genRef.current || controller.signal.aborted) {
        opts.dispatch({ type: 'thought-stopped', boardId: item.boardId, entryId: item.id, detail: 'Stopped' });
        return;
      }

      if (optsRef.current.engine !== item.engine) {
        opts.dispatch({ type: 'thought-stopped', boardId: item.boardId, entryId: item.id, detail: 'Stopped · engine changed' });
        return;
      }

      if (failed || !result) {
        opts.dispatch({
          type: 'thought-failed',
          boardId: item.boardId,
          entryId: item.id,
          detail: `Not applied · ${ENGINE_LABEL[item.engine]} request failed`,
        });
        opts.notify(
          'error',
          `${ENGINE_LABEL[item.engine]} couldn’t finish that thought. Your words were kept in the transcript.`,
          { type: 'retry', text: item.text, source: item.source },
        );
        return;
      }

      const now = opts.getState();
      const nowDoc = now.boards.find((entry) => entry.id === item.boardId);
      if (!nowDoc || now.activeId !== item.boardId) {
        opts.dispatch({ type: 'thought-stopped', boardId: item.boardId, entryId: item.id, detail: 'Stopped · board changed' });
        return;
      }
      if (semanticSignature(nowDoc.board) !== snapshotSignature) {
        opts.dispatch({ type: 'thought-stopped', boardId: item.boardId, entryId: item.id, detail: 'Stopped · board changed' });
        return;
      }
      const nextBoard: StudioBoard = {
        ...result.board,
        insight: carriedInsight(undefined, result.insight, result.board),
      };
      const changed = !contentEqual(nowDoc.board, nextBoard);
      flushSync(() => {
        opts.dispatch({
          type: 'thought-applied',
          engine: item.engine,
          boardId: item.boardId,
          entryId: item.id,
          board: nextBoard,
          changed,
          detail: `With ${result.model || ENGINE_LABEL[item.engine]}`,
          at: Date.now(),
        });
      });
      const committed = optsRef.current.getState().boards.find((entry) => entry.id === item.boardId);
      if (!committed || !contentEqual(committed.board, nextBoard)) {
        opts.dispatch({ type: 'thought-stopped', boardId: item.boardId, entryId: item.id, detail: 'Not applied · board changed' });
        return;
      }
      if (!hasInsight(result.insight) && !nextBoard.insight) turnsRef.current.delete(item.boardId);
      const summary = typeof result.insight.summary === 'string' ? result.insight.summary.trim() : '';
      turnsRef.current.set(item.boardId, appendTurn(turnsRef.current.get(item.boardId) ?? [], item.text, summary));
      setResultTick((value) => value + 1);
    },
    [abortInsight, clearPreview],
  );

  const pump = useCallback(async (): Promise<void> => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      while (queueRef.current.length > 0) {
        const item = queueRef.current.shift();
        if (!item) break;
        await runItem(item);
      }
    } finally {
      runningRef.current = false;
      if (queueRef.current.length === 0) {
        markBusy(false);
        optsRef.current.onIdle();
      }
    }
  }, [markBusy, runItem]);

  const processUtterance = useCallback(
    (rawText: string, source: Source) => {
      const text = rawText.replace(/\s+/g, ' ').trim();
      if (!text) return;
      const opts = optsRef.current;
      const state = opts.getState();
      const doc = state.boards.find((entry) => entry.id === state.activeId) ?? state.boards[0];
      if (!doc) return;
      clearPreview();
      const cloud = resolveCloud();
      if (!cloud) {
        let detail: string | undefined;
        if (opts.engine !== 'local') {
          const label = ENGINE_LABEL[opts.engine];
          const why = opts.ready
            ? `${label} isn’t available on this server right now`
            : `Spoke is still checking whether ${label} is available`;
          detail = 'Local fallback';
          opts.notify('info', `${why}, so this thought was applied with local rules instead.`);
        }
        opts.dispatch({ type: 'interpret', id: uid(source), text, source, at: Date.now(), detail });
        return;
      }
      const id = uid(source);
      const at = Date.now();
      const item: QueueItem = {
        id,
        boardId: doc.id,
        text,
        source,
        at,
        selected: [...state.selected],
        engine: cloud,
      };
      queueRef.current.push(item);
      opts.dispatch({ type: 'say', id, boardId: doc.id, text, source, at });
      markBusy(true);
      void pump();
    },
    [clearPreview, markBusy, pump, resolveCloud],
  );

  const interrupt = useCallback(
    (clearQueue = false) => {
      genRef.current += 1;
      setProgress(null);
      const active = activeRef.current;
      activeRef.current = null;
      if (active) {
        try {
          active.controller.abort();
        } catch {
          void 0;
        }
      }
      abortInsight();
      clearPreview();
      if (clearQueue) {
        const dropped = queueRef.current.splice(0);
        for (const item of dropped) {
          optsRef.current.dispatch({
            type: 'thought-stopped',
            boardId: item.boardId,
            entryId: item.id,
            detail: 'Stopped',
          });
        }
        if (dropped.length > 0 && !runningRef.current) {
          markBusy(false);
          optsRef.current.onIdle();
        }
      }
    },
    [abortInsight, clearPreview, markBusy],
  );

  const noteManualChange = useCallback(() => {
    genRef.current += 1;
    setProgress(null);
    const active = activeRef.current;
    activeRef.current = null;
    if (active) {
      try {
        active.controller.abort();
      } catch {
        void 0;
      }
    }
    turnsRef.current.clear();
    abortInsight();
    clearPreview();
  }, [abortInsight, clearPreview]);

  const regenerateInsight = useCallback(
    (board: Board, boardId: string, selected: string[]) => {
      const cloud = resolveCloud();
      if (!cloud) return;
      abortInsight();
      const gen = ++insightGenRef.current;
      const controller = new AbortController();
      insightRef.current = { gen, controller };
      const snapshot = stripInsight(board);
      const refresh = async () => {
        try {
          const result = await think(
            { board: snapshot, selected: [...selected], text: '', context: [], engine: cloud },
            controller.signal,
          );
          if (insightGenRef.current !== gen || controller.signal.aborted) return;
          if (!isRecord(result) || !isRecord(result.insight)) return;
          const state = optsRef.current.getState();
          const doc = state.boards.find((entry) => entry.id === boardId);
          if (!doc || state.activeId !== boardId) return;
          if (!contentEqual(doc.board, snapshot)) return;
          optsRef.current.dispatch({ type: 'insight-set', boardId, expected: snapshot, insight: result.insight });
        } catch {
          return;
        } finally {
          if (insightGenRef.current === gen) insightRef.current = null;
        }
      };
      const timer = window.setTimeout(refresh, 750);
      controller.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    },
    [abortInsight, resolveCloud],
  );

  const isBusy = useCallback(() => busyRef.current, []);

  const { draft, engine, ready, available, previewDelay } = options;
  const previewKey = `${engine}|${ready ? '1' : '0'}|${available[engine] === true ? '1' : '0'}`;

  useEffect(() => {
    if (resultTick === refreshedTick.current || busyRef.current) return;
    refreshedTick.current = resultTick;
    const state = optsRef.current.getState();
    const doc = state.boards.find(entry => entry.id === state.activeId);
    if (doc && doc.board.items.length && !doc.board.insight) {
      regenerateInsight(doc.board, doc.id, state.selected);
    }
  }, [resultTick, busy, regenerateInsight]);

  useEffect(() => {
    if (engineRef.current === engine) return;
    setProgress(null);
    engineRef.current = engine;
    turnsRef.current.clear();
    genRef.current += 1;
    const active = activeRef.current;
    activeRef.current = null;
    if (active) {
      try {
        active.controller.abort();
      } catch {
        void 0;
      }
    }
    abortInsight();
    clearPreview();
    const dropped = queueRef.current.splice(0);
    for (const item of dropped) {
      optsRef.current.dispatch({
        type: 'thought-stopped',
        boardId: item.boardId,
        entryId: item.id,
        detail: 'Stopped · engine changed',
      });
    }
    if (dropped.length > 0 && !runningRef.current) {
      markBusy(false);
      optsRef.current.onIdle();
    }
  }, [engine, abortInsight, clearPreview, markBusy]);

  useEffect(() => {
    const text = draft.replace(/\s+/g, ' ').trim();
    const pending = previewRef.current;
    if (pending && !text.startsWith(pending.text)) invalidatePreview();
    if (previewForRef.current && !text.startsWith(previewForRef.current)) {
      previewForRef.current = '';
      setPreviewBoard(null);
    }
    if (!text || busy || !resolveCloud()) {
      clearPreview();
      return;
    }
    const revision = previewGenRef.current;
    if (engine === 'nexus') {
      const state = optsRef.current.getState();
      const doc = state.boards.find(entry => entry.id === state.activeId);
      const immediate = doc && localDraft(doc.board, text, state.selected);
      if (immediate) {
        previewForRef.current = text;
        setPreviewBoard(immediate);
      } else if (previewForRef.current !== text) {
        previewForRef.current = '';
        setPreviewBoard(null);
      }
    }
    let timer: number | null = null;
    const fire = () => {
      timer = null;
      if (revision !== previewGenRef.current || busyRef.current || !resolveCloud()) return;
      if (previewRef.current) {
        if (previewRef.current.text === text) return;
        invalidatePreview();
      }
      const state = optsRef.current.getState();
      const doc = state.boards.find((entry) => entry.id === state.activeId);
      if (!doc) return;
      const cloud = resolveCloud();
      if (!cloud) return;
      const prior: StudioBoard = doc.board;
      const gen = ++previewGenRef.current;
      const controller = new AbortController();
      previewRef.current = { gen, controller, text };
      lastPreviewAtRef.current = Date.now();
      void think(
        {
          board: prior,
          selected: [...state.selected],
          text,
          context: [...(turnsRef.current.get(doc.id) ?? [])],
          engine: cloud,
          preview: true,
        },
        controller.signal,
      ).then(
        (result) => {
          if (previewGenRef.current !== gen || controller.signal.aborted) return;
          previewRef.current = null;
          const current = optsRef.current;
          if (current.draft.replace(/\s+/g, ' ').trim() !== text || current.getState().activeId !== doc.id) return;
          if (!isRecord(result) || !isBoardLike(result.board)) return;
          previewForRef.current = text;
          const insight = carriedInsight(prior.insight, result.insight, result.board);
          setPreviewBoard(insight ? { ...result.board, insight } : result.board);
        },
        () => {
          if (previewGenRef.current === gen) previewRef.current = null;
        },
      );
    };
    const wait = Math.max(previewDelay, PREVIEW_THROTTLE_MS - (Date.now() - lastPreviewAtRef.current));
    timer = window.setTimeout(fire, wait);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [draft, busy, previewKey, previewDelay, clearPreview, invalidatePreview, resolveCloud]);

  useEffect(() => {
    return () => {
      genRef.current += 1;
      insightGenRef.current += 1;
      previewGenRef.current += 1;
      const active = activeRef.current;
      activeRef.current = null;
      if (active) {
        try {
          active.controller.abort();
        } catch {
          void 0;
        }
      }
      const insight = insightRef.current;
      insightRef.current = null;
      if (insight) {
        try {
          insight.controller.abort();
        } catch {
          void 0;
        }
      }
      const preview = previewRef.current;
      previewRef.current = null;
      if (preview) {
        try {
          preview.controller.abort();
        } catch {
          void 0;
        }
      }
      queueRef.current = [];
      turnsRef.current.clear();
    };
  }, []);

  return {
    busy,
    resultTick,
    previewBoard: progress?.board ?? previewBoard,
    streaming: progress?.streaming ?? false,
    isBusy,
    processUtterance,
    interrupt,
    noteManualChange,
    regenerateInsight,
    clearPreview,
  };
}
