const VAULT_PATH = '/__spoke/vault';
const ID_KEY = 'spoke.vault.workspace.v1';
const REVISION_KEY = 'spoke.vault.revision.v1';
const ERROR_EVENT = 'spoke:backup-error';
const WORKSPACE_ID = /^w_[a-f0-9]{32}$/;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;

let pending: string | null = null;
let draining = false;
let tail: Promise<void> = Promise.resolve();
let lastAcked: string | null = null;
let revision = 0;
let memoryId: string | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    void 0;
  }
}

function report(code: string): void {
  try {
    window.dispatchEvent(new CustomEvent(ERROR_EVENT, { detail: { code } }));
  } catch {
    void 0;
  }
}

function randomWorkspaceId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return `w_${hex}`;
}

function workspaceId(create: boolean): string | null {
  const stored = readStored(ID_KEY);
  if (stored !== null && WORKSPACE_ID.test(stored)) {
    memoryId = stored;
    return stored;
  }
  if (!create) return memoryId !== null && WORKSPACE_ID.test(memoryId) ? memoryId : null;
  if (memoryId === null || !WORKSPACE_ID.test(memoryId)) memoryId = randomWorkspaceId();
  writeStored(ID_KEY, memoryId);
  return memoryId;
}

function storedRevision(): number {
  const raw = readStored(REVISION_KEY);
  if (raw === null || !/^\d+$/.test(raw)) return 0;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function nextRevision(): number | null {
  const base = Math.max(revision, storedRevision());
  if (base >= Number.MAX_SAFE_INTEGER) return null;
  revision = base + 1;
  writeStored(REVISION_KEY, String(revision));
  return revision;
}

function adoptRevision(value: unknown): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return;
  const next = Math.max(revision, storedRevision(), value);
  if (next === revision) return;
  revision = next;
  writeStored(REVISION_KEY, String(revision));
}

function endpoint(): string {
  return `${window.location.origin}${VAULT_PATH}`;
}

function snapshotBytes(snapshot: string): number {
  return new TextEncoder().encode(snapshot).length;
}

async function send(snapshot: string): Promise<void> {
  const id = workspaceId(true);
  if (id === null) {
    report('workspace');
    return;
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const rev = nextRevision();
    if (rev === null) {
      report('revision');
      return;
    }
    let response: Response;
    try {
      response = await fetch(endpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Spoke-Handoff': '1' },
        body: JSON.stringify({ workspaceId: id, revision: rev, snapshot }),
        credentials: 'same-origin',
        cache: 'no-store',
      });
    } catch {
      report('network');
      return;
    }
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    if (response.ok) {
      if (isRecord(data) && data.ok === true && data.revision === rev) lastAcked = snapshot;
      else report('rejected');
      return;
    }
    if (response.status === 409) {
      const current = isRecord(data) && isRecord(data.error) ? data.error.revision : null;
      if (attempt === 0 && typeof current === 'number' && Number.isSafeInteger(current) && current > 0) {
        adoptRevision(current);
        continue;
      }
      report('conflict');
      return;
    }
    report(response.status === 413 ? 'too_large' : 'rejected');
    return;
  }
  report('conflict');
}

async function drain(): Promise<void> {
  try {
    while (pending !== null) {
      const snapshot = pending;
      pending = null;
      if (snapshot === lastAcked) continue;
      await send(snapshot);
    }
  } finally {
    draining = false;
  }
}

export function enqueueBackup(snapshot: string): void {
  if (typeof snapshot !== 'string' || snapshot.length === 0) {
    report('invalid');
    return;
  }
  if (snapshotBytes(snapshot) > MAX_SNAPSHOT_BYTES) {
    report('too_large');
    return;
  }
  pending = snapshot;
  if (draining) return;
  draining = true;
  tail = tail.then(drain, drain);
}

export async function recoverBackup(): Promise<string | null> {
  const id = workspaceId(false);
  if (id === null) return null;
  let response: Response;
  try {
    response = await fetch(`${endpoint()}?workspace=${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: { 'X-Spoke-Handoff': '1' },
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return null;
  }
  if (
    !isRecord(data) ||
    data.ok !== true ||
    data.workspaceId !== id ||
    typeof data.snapshot !== 'string' ||
    data.snapshot.length === 0 ||
    snapshotBytes(data.snapshot) > MAX_SNAPSHOT_BYTES
  ) {
    return null;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(data.snapshot);
  } catch {
    return null;
  }
  if (!isRecord(doc)) return null;
  adoptRevision(data.revision);
  return data.snapshot;
}
