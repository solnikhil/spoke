import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Board } from './model.ts';

type Event = { ms: number; kind: string; text?: string; original?: string };
export type Recording = {
  id: string; title: string; started: number; voice: string; engine: string;
  duration: number; frames: number; bytes: number; end: string;
};
export type Frame = {
  id: string; index: number; ms: number; caption: string; interim: boolean;
  items: number; links: number; busy: boolean; preview: boolean; events: Event[]; image: Blob;
};

let database: Promise<IDBDatabase> | undefined;
function open() {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('spoke.testing', 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('sessions', { keyPath: 'id' });
        request.result.createObjectStore('frames', { keyPath: ['id', 'index'] });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.catch(() => { database = undefined; });
  }
  return database;
}

function range(id: string) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

async function write(change: (sessions: IDBObjectStore, frames: IDBObjectStore) => void) {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['sessions', 'frames'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    change(tx.objectStore('sessions'), tx.objectStore('frames'));
  });
}

export function removeRecording(id: string) {
  return write((sessions, frames) => {
    sessions.delete(id);
    frames.delete(range(id));
  });
}

async function read<T>(store: string, query?: IDBKeyRange): Promise<T[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).getAll(query);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const readRecordings = () => read<Recording>('sessions').then(rows => rows.sort((a, b) => b.started - a.started));
export const readFrames = (id: string) => read<Frame>('frames', range(id));

type Scene = {
  activeId: string; board: Board; preview: Board | null; busy: boolean;
  outcome: { id: string; changed: boolean; error: string | null } | null;
};

function capture(canvas: HTMLCanvasElement, scene: Scene, title: string, voice: string, engine: string,
  done: (problem?: string) => void) {
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const session: Recording = {
    id: crypto.randomUUID(), title, voice, engine, started: Date.now(), frames: 0, bytes: 0, duration: 0, end: '',
  };
  const target = document.createElement('canvas');
  const context = target.getContext('2d', { alpha: false });
  let view = scene;
  let events: Event[] = [];
  let caption = '';
  let interim = false;
  let closed = false;
  let failed = false;
  let draining = false;
  let timeout = 0;
  let scheduled = 0;
  let quiet = 0;
  let lastFrame = -1000;
  let previousFinal: number | undefined;
  let lastChange: number | undefined;
  const tick = window.setInterval(() => {
    if (elapsed() >= 3600000) finish('Time limit');
    else if (elapsed() - lastFrame >= 950) snapshot();
  }, 500);

  function stopTimers() {
    clearInterval(tick);
    clearTimeout(scheduled);
    clearTimeout(quiet);
    clearTimeout(timeout);
  }

  function fail() {
    if (failed) return;
    failed = closed = true;
    stopTimers();
    done('Board recording stopped. Check available storage and browser permissions.');
  }

  function snapshot(end = '') {
    if (closed) return;
    clearTimeout(scheduled);
    scheduled = 0;
    try {
      if (!context || !canvas.width || !canvas.height) return fail();
      const scale = Math.min(1, 1440 / canvas.width, 1080 / canvas.height);
      target.width = Math.max(1, Math.round(canvas.width * scale));
      target.height = Math.max(1, Math.round(canvas.height * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, target.width, target.height);
      context.drawImage(canvas, 0, 0, target.width, target.height);
      lastFrame = elapsed();
      const frame = {
        id: session.id, index: session.frames++, ms: lastFrame, caption, interim, events,
        items: view.board.items.length, links: view.board.edges.length, busy: view.busy, preview: Boolean(view.preview),
      };
      events = [];
      session.duration = lastFrame;
      session.end = end;
      const meta = { ...session };
      const encoded = new Promise<Blob | null>(resolve => target.toBlob(resolve, 'image/webp', 0.83));
      queue = queue.then(async () => {
        if (failed) return;
        const image = await encoded;
        if (!image) return fail();
        session.bytes += image.size;
        if (session.bytes > 100 * 1024 * 1024) return fail();
        await write((sessions, frames) => {
          sessions.put({ ...meta, bytes: session.bytes });
          frames.put({ ...frame, image });
        });
      }).catch(fail);
    } catch {
      fail();
    }
  }

  function finish(reason = 'Stopped') {
    if (closed) return;
    stopTimers();
    events.push({ ms: elapsed(), kind: reason });
    if (canvas.isConnected) snapshot(reason);
    closed = true;
    if (!failed) done();
  }

  function mark(kind: string, text?: string, original?: string) {
    if (closed) return;
    const ms = elapsed();
    events.push({ ms, kind, text, original: original !== text ? original : undefined });
    const firstCaption = kind === 'Caption' && !interim;
    if (kind === 'Final') {
      previousFinal = ms;
      lastChange = undefined;
    }
    if (kind === 'Board changed' && previousFinal !== undefined && lastChange === undefined) {
      lastChange = ms;
      events.push({ ms, kind: 'Since latest final', text: `${ms - previousFinal} ms` });
    }
    if (kind === 'Final' || kind === 'Caption') {
      caption = text ?? '';
      interim = kind === 'Caption';
    }
    if (kind === 'Final' || kind === 'Mic ready' || kind === 'Flag' || firstCaption) snapshot();
    else if (!scheduled) scheduled = window.setTimeout(() => snapshot(), Math.max(90, 280 - (elapsed() - lastFrame)));
  }

  function settle() {
    clearTimeout(quiet);
    if (draining && !view.busy) quiet = window.setTimeout(() => finish(), 1000);
  }

  mark('Mic requested');
  return {
    mark, finish,
    drain() {
      if (closed || draining) return;
      draining = true;
      mark('Mic ended');
      timeout = window.setTimeout(() => finish('Response timeout'), 20000);
      settle();
    },
    update(next: Scene) {
      if (closed) return;
      if (next.activeId !== scene.activeId) return finish('Board switched');
      const previous = view;
      view = next;
      if (next.busy !== previous.busy) mark(next.busy ? 'Processing' : 'Idle');
      if (next.preview !== previous.preview) mark(next.preview ? 'Preview' : 'Preview cleared');
      const completed = next.outcome && previous.outcome !== next.outcome;
      if (next.board !== previous.board && (!completed || next.outcome?.changed)) mark('Board changed');
      if (next.outcome && completed) {
        mark(next.outcome.error ? 'Turn failed' : next.outcome.changed ? 'Applied' : 'No change');
      }
      settle();
    },
  };
}

let queue = Promise.resolve();
export const saved = () => queue;

export function useBoardRecorder(scene: Scene, warn: (kind: 'error', text: string) => void) {
  const [recording, setRecording] = useState(false);
  const current = useRef<ReturnType<typeof capture> | null>(null);
  const latest = useRef(scene);
  useLayoutEffect(() => {
    latest.current = scene;
    current.current?.update(scene);
  }, [scene.activeId, scene.board, scene.busy, scene.preview, scene.outcome]);
  useEffect(() => {
    const end = () => current.current?.finish('Page closed');
    const hide = () => {
      if (document.visibilityState === 'hidden') current.current?.finish('Page hidden');
    };
    window.addEventListener('pagehide', end);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('pagehide', end);
      document.removeEventListener('visibilitychange', hide);
      end();
    };
  }, []);
  const api = useRef({
    start(voice: string, engine: string, title: string) {
      current.current?.finish();
      const canvas = document.querySelector<HTMLCanvasElement>('.stage canvas');
      if (!canvas) return warn('error', 'Board recording unavailable.');
      try {
        const run = capture(canvas, latest.current, title, voice, engine, problem => {
          if (current.current === run) {
            current.current = null;
            setRecording(false);
          }
          if (problem) warn('error', problem);
        });
        current.current = run;
        setRecording(true);
      } catch {
        warn('error', 'Board recording unavailable.');
      }
    },
    mark(kind: string, text?: string, original?: string) { current.current?.mark(kind, text, original); },
    drain() { current.current?.drain(); },
    stop(reason?: string) { current.current?.finish(reason); },
  });
  return { recorder: api.current, recording };
}
