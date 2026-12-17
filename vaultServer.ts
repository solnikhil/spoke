import { existsSync, mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Plugin } from 'vite';

export const VAULT_PATH = '/__spoke/vault';
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
export const MAX_BODY_BYTES = MAX_SNAPSHOT_BYTES * 2 + 4096;
const WORKSPACE_ID = /^w_[a-f0-9]{32}$/;
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const VAULT_ROOT_ENV = 'SPOKE_VAULT_ROOT';

class HttpError extends Error {
  status: number;
  code: string;
  revision: number | undefined;

  constructor(status: number, code: string, revision?: number) {
    super(code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.revision = revision;
  }
}

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
type BackupRecord = { revision: number; snapshot: string; savedAt: number };
type BackupInput = { workspaceId: string; revision: number; snapshot: string };

export function vaultDirectory(): string {
  const override = process.env[VAULT_ROOT_ENV];
  if (override && override.trim().length > 0) return path.resolve(override);
  const home = os.homedir();
  let base: string;
  if (process.platform === 'win32') {
    base = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  } else if (process.platform === 'darwin') {
    base = path.join(home, 'Library', 'Application Support');
  } else {
    base = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  }
  return path.join(base, 'Spoke', 'workspaces');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dbFile(workspaceId: string): string {
  return path.join(vaultDirectory(), `${workspaceId}.sqlite`);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(body));
}

function assertHost(req: IncomingMessage): string {
  const host = req.headers.host;
  if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) {
    throw new HttpError(403, 'forbidden');
  }
  return host;
}

function assertOrigin(req: IncomingMessage, host: string, required: boolean): void {
  const origin = req.headers.origin;
  if (origin === undefined) {
    if (required) throw new HttpError(403, 'forbidden');
    return;
  }
  if (typeof origin !== 'string' || origin.length === 0) throw new HttpError(403, 'forbidden');
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new HttpError(403, 'forbidden');
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    origin.toLowerCase() !== `${parsed.protocol}//${host.toLowerCase()}`
  ) {
    throw new HttpError(403, 'forbidden');
  }
}

function assertHandoffHeader(req: IncomingMessage): void {
  if (req.headers['x-spoke-handoff'] !== '1') throw new HttpError(403, 'forbidden');
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = req.headers['content-length'];
    if (declared !== undefined) {
      if (!/^\d+$/.test(declared)) {
        req.resume();
        reject(new HttpError(400, 'invalid_request'));
        return;
      }
      if (Number(declared) > limit) {
        req.resume();
        reject(new HttpError(413, 'too_large'));
        return;
      }
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
      fn();
    };
    const onData = (chunk: Buffer | string): void => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > limit) {
        req.resume();
        finish(() => reject(new HttpError(413, 'too_large')));
        return;
      }
      chunks.push(buf);
    };
    const onEnd = (): void => finish(() => resolve(Buffer.concat(chunks, total)));
    const onError = (): void => finish(() => reject(new HttpError(400, 'invalid_request')));
    const onAborted = (): void => finish(() => reject(new HttpError(400, 'invalid_request')));
    const onClose = (): void => {
      if (!req.complete) finish(() => reject(new HttpError(400, 'invalid_request')));
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

function parseBackup(body: Buffer): BackupInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
  if (!isRecord(parsed)) throw new HttpError(400, 'invalid_body');
  const { workspaceId, revision, snapshot } = parsed;
  if (typeof workspaceId !== 'string' || !WORKSPACE_ID.test(workspaceId)) {
    throw new HttpError(400, 'invalid_workspace');
  }
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    throw new HttpError(400, 'invalid_revision');
  }
  if (typeof snapshot !== 'string' || snapshot.length === 0) {
    throw new HttpError(400, 'invalid_snapshot');
  }
  if (Buffer.byteLength(snapshot, 'utf8') > MAX_SNAPSHOT_BYTES) {
    throw new HttpError(413, 'snapshot_too_large');
  }
  let doc: unknown;
  try {
    doc = JSON.parse(snapshot);
  } catch {
    throw new HttpError(400, 'invalid_snapshot');
  }
  if (!isRecord(doc)) throw new HttpError(400, 'invalid_snapshot');
  return { workspaceId, revision, snapshot };
}

function readBackup(workspaceId: string): BackupRecord | null {
  const file = dbFile(workspaceId);
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  try {
    const row = db.prepare('SELECT revision, snapshot, saved_at FROM backups WHERE workspace_id = ?').get(workspaceId);
    if (!isRecord(row)) return null;
    return { revision: Number(row.revision), snapshot: String(row.snapshot), savedAt: Number(row.saved_at) };
  } catch (error) {
    if (error instanceof Error && /no such table/i.test(error.message)) return null;
    throw error;
  } finally {
    db.close();
  }
}

function writeBackup(workspaceId: string, revision: number, snapshot: string): { stale: true; current: number } | { stale: false; savedAt: number } {
  const file = dbFile(workspaceId);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    db.exec(
      'CREATE TABLE IF NOT EXISTS backups (workspace_id TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL CHECK (revision > 0), snapshot TEXT NOT NULL, saved_at INTEGER NOT NULL) STRICT;',
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT revision FROM backups WHERE workspace_id = ?').get(workspaceId);
      const current = isRecord(row) ? Number(row.revision) : 0;
      if (revision <= current) {
        db.exec('ROLLBACK');
        return { stale: true, current };
      }
      const savedAt = Date.now();
      db.prepare(
        'INSERT INTO backups (workspace_id, revision, snapshot, saved_at) VALUES (?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET revision = excluded.revision, snapshot = excluded.snapshot, saved_at = excluded.saved_at',
      ).run(workspaceId, revision, snapshot, savedAt);
      db.exec('COMMIT');
      return { stale: false, savedAt };
    } catch (error) {
      try {
        db.exec('ROLLBACK');
      } catch {
        void 0;
      }
      throw error;
    }
  } finally {
    db.close();
  }
}

async function handleGet(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const host = assertHost(req);
  assertHandoffHeader(req);
  assertOrigin(req, host, false);
  const workspaceId = url.searchParams.get('workspace');
  if (typeof workspaceId !== 'string' || !WORKSPACE_ID.test(workspaceId)) {
    throw new HttpError(400, 'invalid_workspace');
  }
  const record = readBackup(workspaceId);
  if (!record) {
    sendJson(res, 404, { ok: false, error: { code: 'not_found' } });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    workspaceId,
    revision: record.revision,
    savedAt: record.savedAt,
    snapshot: record.snapshot,
  });
}

async function handlePost(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const host = assertHost(req);
  assertOrigin(req, host, true);
  assertHandoffHeader(req);
  const contentType = req.headers['content-type'];
  const mediaType = typeof contentType === 'string' ? contentType.split(';')[0].trim().toLowerCase() : '';
  if (mediaType !== 'application/json') throw new HttpError(415, 'unsupported_media_type');
  const body = await readBody(req, MAX_BODY_BYTES);
  const input = parseBackup(body);
  const outcome = writeBackup(input.workspaceId, input.revision, input.snapshot);
  if (outcome.stale) {
    throw new HttpError(409, 'stale_revision', outcome.current);
  }
  sendJson(res, 200, { ok: true, workspaceId: input.workspaceId, revision: input.revision, savedAt: outcome.savedAt });
}

async function handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  try {
    const method = req.method ?? 'GET';
    if (method !== 'GET' && method !== 'POST') {
      res.setHeader('Allow', 'GET, POST');
      throw new HttpError(405, 'method_not_allowed');
    }
    if (method === 'GET') await handleGet(req, res, url);
    else await handlePost(req, res);
  } catch (error) {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (error instanceof HttpError) {
      const detail: Record<string, unknown> = { code: error.code };
      if (error.revision !== undefined) detail.revision = error.revision;
      sendJson(res, error.status, { ok: false, error: detail });
      return;
    }
    sendJson(res, 500, { ok: false, error: { code: 'internal_error' } });
  }
}

export const vaultMiddleware: Middleware = (req, res, next) => {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    next();
    return;
  }
  if (url.pathname !== VAULT_PATH) {
    next();
    return;
  }
  void handle(req, res, url);
};

export function vaultPlugin(): Plugin {
  return {
    name: 'spoke-vault-backup',
    configureServer(server) {
      server.middlewares.use(vaultMiddleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(vaultMiddleware);
    },
  };
}
