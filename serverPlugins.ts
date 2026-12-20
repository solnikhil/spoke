import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { speechPlugin } from './speechServer.ts';
import { fireworksPlugin } from './fireworks.ts';
import { deliveryPlugin } from './delivery.ts';
import { studioPlugin } from './studioServer.ts';
import { vaultPlugin } from './vaultServer.ts';
import { appendVerification, evidenceScreenshotPath, readEvidence, readProgress, readVerifications, verificationInput } from './progress.ts';

const API_BASE = '/__spoke/handoffs';
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_BODY_BYTES = 14 * 1024 * 1024;
const MAX_TITLE_CHARS = 160;
const MAX_INTENT_CHARS = 600;
const MAX_BRIEF_CHARS = 200_000;
const MAX_BRIEF_BYTES = 512 * 1024;
const MAX_ID_ITEMS = 5000;
const MAX_ID_CHARS = 200;
const MAX_DIMENSION = 8192;
const HANDOFF_ID = /^h_[a-f0-9]{32}$/;
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const DESTINATIONS = new Set(['t3', 'cursor', 'claude-code', 'codex', 'other']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Human-only actions (publish, verify, revoke) require a per-server-process random secret that is
// handed only to the browser as an HttpOnly, SameSite=Strict cookie when the app shell is loaded.
// The MCP server (mcp.mjs) never imports this module and never sees the secret. This blocks HTTP
// forgery (blind curl, cross-site requests, replayed headers), not disk tampering: a local process
// with filesystem access can still edit the store, and one that deliberately fetches the app shell
// over loopback could obtain the cookie. Combined with the desktop x-spoke-desktop session key,
// the browser is the only client that holds both.
const HUMAN_COOKIE = 'spoke_human';
const HUMAN_SECRET = randomBytes(32).toString('hex');
const HUMAN_SECRET_BYTES = Buffer.from(HUMAN_SECRET);

function hasHumanCookie(req: IncomingMessage): boolean {
  const header = req.headers.cookie;
  if (typeof header !== 'string') return false;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== HUMAN_COOKIE) continue;
    const value = Buffer.from(part.slice(index + 1).trim());
    if (value.length === HUMAN_SECRET_BYTES.length && timingSafeEqual(value, HUMAN_SECRET_BYTES)) return true;
  }
  return false;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

type ScopeChoice = 'all' | 'selection';

type StoredImage = {
  mimeType: 'image/png';
  bytes: number;
  width: number;
  height: number;
  sha256: string;
};

type StoredHandoff = {
  schema: 1;
  id: string;
  title: string;
  intent: string;
  destination: string;
  destinationLabel: string;
  scope: ScopeChoice;
  itemIds: string[];
  edgeIds: string[];
  brief: string;
  image: StoredImage;
  revision: string;
  approved: true;
  approvedAt: string;
  revokedAt: string | null;
};

type PublicHandoff = {
  id: string;
  title: string;
  intent: string;
  destination: string;
  destinationLabel: string;
  scope: ScopeChoice;
  itemCount: number;
  edgeCount: number;
  image: StoredImage;
  revision: string;
  approvedAt: string;
  revokedAt: string | null;
};

type PublishInput = {
  title: string;
  intent: string;
  destination: string;
  destinationLabel: string;
  scope: ScopeChoice;
  itemIds: string[];
  edgeIds: string[];
  brief: string;
  png: Buffer;
  width: number;
  height: number;
};

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function resolveStoreDir(projectRoot: string): string {
  const root = path.resolve(projectRoot);
  const override = process.env.SPOKE_HANDOFF_DIR?.trim();
  let storeDir: string;
  if (override) {
    storeDir = path.resolve(override);
  } else {
    const home = os.homedir();
    if (process.platform === 'win32') {
      storeDir = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Spoke', 'handoffs');
    } else if (process.platform === 'darwin') {
      storeDir = path.join(home, 'Library', 'Application Support', 'Spoke', 'handoffs');
    } else {
      storeDir = path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'spoke', 'handoffs');
    }
    storeDir = path.resolve(storeDir);
  }
  if (isInside(root, storeDir) || isInside(storeDir, root)) {
    throw new HttpError(503, 'store_misconfigured', 'The local handoff store must live outside the project folder.');
  }
  return storeDir;
}

function publicHandoff(meta: StoredHandoff): PublicHandoff {
  return {
    id: meta.id,
    title: meta.title,
    intent: meta.intent,
    destination: meta.destination,
    destinationLabel: meta.destinationLabel,
    scope: meta.scope,
    itemCount: meta.itemIds.length,
    edgeCount: meta.edgeIds.length,
    image: meta.image,
    revision: meta.revision,
    approvedAt: meta.approvedAt,
    revokedAt: meta.revokedAt,
  };
}

function isStoredHandoff(value: unknown): value is StoredHandoff {
  if (!isRecord(value)) return false;
  const image = value.image;
  return (
    value.schema === 1 &&
    value.approved === true &&
    typeof value.id === 'string' &&
    HANDOFF_ID.test(value.id) &&
    typeof value.title === 'string' &&
    typeof value.intent === 'string' &&
    typeof value.destination === 'string' &&
    typeof value.destinationLabel === 'string' &&
    (value.scope === 'all' || value.scope === 'selection') &&
    Array.isArray(value.itemIds) &&
    value.itemIds.every((item) => typeof item === 'string') &&
    Array.isArray(value.edgeIds) &&
    value.edgeIds.every((item) => typeof item === 'string') &&
    typeof value.brief === 'string' &&
    typeof value.revision === 'string' &&
    typeof value.approvedAt === 'string' &&
    (value.revokedAt === null || typeof value.revokedAt === 'string') &&
    isRecord(image) &&
    image.mimeType === 'image/png' &&
    typeof image.bytes === 'number' &&
    typeof image.width === 'number' &&
    typeof image.height === 'number' &&
    typeof image.sha256 === 'string'
  );
}

async function writeFileAtomic(filePath: string, data: string | Buffer): Promise<void> {
  const temporary = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(temporary, data);
  try {
    await fs.rename(temporary, filePath);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function readHandoff(storeDir: string, id: string): Promise<StoredHandoff | null> {
  if (!HANDOFF_ID.test(id)) return null;
  const metaPath = path.join(storeDir, 'snapshots', id, 'meta.json');
  let raw: string;
  try {
    raw = await fs.readFile(metaPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return isStoredHandoff(parsed) && parsed.id === id ? parsed : null;
}

async function listHandoffs(storeDir: string): Promise<StoredHandoff[]> {
  const snapshotsDir = path.join(storeDir, 'snapshots');
  let entries: string[];
  try {
    entries = await fs.readdir(snapshotsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const loaded = await Promise.all(
    entries
      .filter((entry) => HANDOFF_ID.test(entry))
      .map((entry) => readHandoff(storeDir, entry).catch(() => null)),
  );
  return loaded
    .filter((meta): meta is StoredHandoff => meta !== null)
    .sort((left, right) => right.approvedAt.localeCompare(left.approvedAt));
}

function requireText(value: unknown, field: string, maxChars: number): string {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_request', `${field} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new HttpError(400, 'invalid_request', `${field} is required.`);
  if (trimmed.length > maxChars) throw new HttpError(400, 'invalid_request', `${field} is too long.`);
  return trimmed;
}

function parseIds(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'invalid_request', `${field} must be an array.`);
  if (value.length > MAX_ID_ITEMS) throw new HttpError(400, 'invalid_request', `${field} has too many entries.`);
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length === 0 || entry.length > MAX_ID_CHARS) {
      throw new HttpError(400, 'invalid_request', `${field} contains an invalid id.`);
    }
    ids.push(entry);
  }
  return ids;
}

function decodePng(value: unknown): { png: Buffer; width: number; height: number } {
  if (!isRecord(value) || typeof value.base64 !== 'string') {
    throw new HttpError(400, 'invalid_request', 'image.base64 must be a PNG data URL or base64 string.');
  }
  let base64 = value.base64;
  if (base64.startsWith('data:')) {
    const comma = base64.indexOf(',');
    if (comma < 0 || base64.slice(0, comma).toLowerCase() !== 'data:image/png;base64') {
      throw new HttpError(400, 'invalid_image', 'The board image must be a base64 PNG data URL.');
    }
    base64 = base64.slice(comma + 1);
  }
  if (base64.length === 0 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new HttpError(400, 'invalid_image', 'The board image is not valid base64 data.');
  }
  if (base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4) {
    throw new HttpError(413, 'image_too_large', 'The board image is larger than the 8 MiB retrieval limit. Narrow the scope and try again.');
  }
  const png = Buffer.from(base64, 'base64');
  if (png.length === 0 || png.length > MAX_IMAGE_BYTES) {
    throw new HttpError(413, 'image_too_large', 'The board image is larger than the 8 MiB retrieval limit. Narrow the scope and try again.');
  }
  if (png.length < 33 || !png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new HttpError(400, 'invalid_image', 'The board image must be a valid PNG.');
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width === 0 || height === 0 || width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new HttpError(400, 'invalid_image', 'The board image dimensions are outside the supported range.');
  }
  return { png, width, height };
}

function parsePublish(value: unknown): PublishInput {
  if (!isRecord(value)) throw new HttpError(400, 'invalid_request', 'The request body must be a JSON object.');
  const title = requireText(value.title, 'title', MAX_TITLE_CHARS);
  const intent = requireText(value.intent, 'intent', MAX_INTENT_CHARS);
  const destinationLabel = requireText(value.destinationLabel, 'destinationLabel', 80);
  if (typeof value.destination !== 'string' || !DESTINATIONS.has(value.destination)) {
    throw new HttpError(400, 'invalid_request', 'destination is not a supported guidance option.');
  }
  if (value.scope !== 'all' && value.scope !== 'selection') {
    throw new HttpError(400, 'invalid_request', 'scope must be "all" or "selection".');
  }
  if (typeof value.brief !== 'string' || value.brief.trim().length === 0) {
    throw new HttpError(400, 'invalid_request', 'brief is required.');
  }
  if (value.brief.length > MAX_BRIEF_CHARS || Buffer.byteLength(value.brief, 'utf8') > MAX_BRIEF_BYTES) {
    throw new HttpError(413, 'brief_too_long', 'The prompt is too long to publish.');
  }
  const itemIds = parseIds(value.itemIds, 'itemIds');
  const edgeIds = parseIds(value.edgeIds, 'edgeIds');
  const { png, width, height } = decodePng(value.image);
  return {
    title,
    intent,
    destination: value.destination,
    destinationLabel,
    scope: value.scope,
    itemIds,
    edgeIds,
    brief: value.brief,
    png,
    width,
    height,
  };
}

async function createHandoff(storeDir: string, input: PublishInput): Promise<StoredHandoff> {
  const snapshotsDir = path.join(storeDir, 'snapshots');
  await fs.mkdir(snapshotsDir, { recursive: true });
  const id = `h_${randomBytes(16).toString('hex')}`;
  const snapshotDir = path.join(snapshotsDir, id);
  await fs.mkdir(snapshotDir);
  const sha256 = createHash('sha256').update(input.png).digest('hex');
  const revision = createHash('sha256')
    .update(
      JSON.stringify({
        title: input.title,
        intent: input.intent,
        destination: input.destination,
        destinationLabel: input.destinationLabel,
        scope: input.scope,
        itemIds: input.itemIds,
        edgeIds: input.edgeIds,
        brief: input.brief,
        imageSha256: sha256,
      }),
    )
    .digest('hex');
  const meta: StoredHandoff = {
    schema: 1,
    id,
    title: input.title,
    intent: input.intent,
    destination: input.destination,
    destinationLabel: input.destinationLabel,
    scope: input.scope,
    itemIds: input.itemIds,
    edgeIds: input.edgeIds,
    brief: input.brief,
    image: { mimeType: 'image/png', bytes: input.png.length, width: input.width, height: input.height, sha256 },
    revision,
    approved: true,
    approvedAt: new Date().toISOString(),
    revokedAt: null,
  };
  try {
    await fs.writeFile(path.join(snapshotDir, 'board.png'), input.png, { flag: 'wx' });
    await writeFileAtomic(path.join(snapshotDir, 'meta.json'), JSON.stringify(meta, null, 2));
  } catch (error) {
    await fs.rm(snapshotDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return meta;
}

async function revokeHandoff(storeDir: string, id: string): Promise<StoredHandoff> {
  const meta = await readHandoff(storeDir, id);
  if (!meta) throw new HttpError(404, 'not_found', 'Snapshot not found.');
  if (meta.revokedAt) return meta;
  const updated: StoredHandoff = { ...meta, revokedAt: new Date().toISOString() };
  await writeFileAtomic(path.join(storeDir, 'snapshots', id, 'meta.json'), JSON.stringify(updated, null, 2));
  return updated;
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

function guardRequest(req: IncomingMessage, mutate: boolean, human = false): string | null {
  const host = req.headers.host;
  if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) {
    return 'Requests are only accepted from a loopback host.';
  }
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return 'Cross-site requests are not accepted.';
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      return 'Invalid Origin header.';
    }
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.host.toLowerCase() !== host.toLowerCase()) {
      return 'Origin does not match the local service.';
    }
  }
  if (mutate) {
    if (!origin) return 'An Origin header is required for changes.';
    if (req.headers['x-spoke-handoff'] !== '1') return 'Missing local service request header.';
    const contentType = req.headers['content-type'];
    if (typeof contentType !== 'string' || !contentType.toLowerCase().startsWith('application/json')) {
      return 'Content-Type must be application/json.';
    }
  }
  if (human && !hasHumanCookie(req)) {
    return 'This action is reserved for the human reviewer in the Spoke browser session.';
  }
  return null;
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(new HttpError(413, 'payload_too_large', 'Request body is too large.'));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        req.resume();
        fail(new HttpError(413, 'payload_too_large', 'Request body is too large.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', () => fail(new HttpError(400, 'bad_request', 'Could not read the request body.')));
    req.on('aborted', () => fail(new HttpError(400, 'bad_request', 'The request was aborted.')));
  });
}

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'invalid_json', 'Request body must be valid JSON.');
  }
}

function createMiddleware(getProjectRoot: () => string): Middleware {
  return (req, res, next) => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'bad_request', message: 'Malformed request URL.' } });
      return;
    }
    const method = req.method ?? 'GET';
    if (pathname !== API_BASE && !pathname.startsWith(`${API_BASE}/`)) {
      if ((method === 'GET' || method === 'HEAD') && (pathname === '/' || pathname === '/index.html')) {
        const host = req.headers.host;
        const fetchSite = req.headers['sec-fetch-site'];
        const browserShell =
          typeof host === 'string' &&
          LOOPBACK_HOST.test(host) &&
          (typeof fetchSite !== 'string' || fetchSite === 'same-origin' || fetchSite === 'none');
        if (browserShell) {
          res.setHeader('Set-Cookie', `${HUMAN_COOKIE}=${HUMAN_SECRET}; HttpOnly; SameSite=Strict; Path=/__spoke`);
        }
      }
      next();
      return;
    }
    void (async () => {
      try {
        const mutating = method !== 'GET' && method !== 'HEAD';
        const humanOnly =
          mutating && (pathname === API_BASE || /^\/__spoke\/handoffs\/[^/]+\/(?:verify|revoke)$/.test(pathname));
        const guardError = guardRequest(req, mutating, humanOnly);
        if (guardError) throw new HttpError(403, 'forbidden', guardError);
        const projectRoot = getProjectRoot();
        const storeDir = resolveStoreDir(projectRoot);

        if (pathname === API_BASE) {
          if (method === 'GET') {
            const handoffs = await listHandoffs(storeDir);
            const env = process.env.SPOKE_HANDOFF_DIR?.trim() ? { SPOKE_HANDOFF_DIR: storeDir } : undefined;
            const mcp: { transport: 'stdio'; command: string; args: string[]; env?: Record<string, string> } = {
              transport: 'stdio',
              command: process.execPath,
              args: [path.join(projectRoot, 'mcp.mjs')],
            };
            if (env) mcp.env = env;
            sendJson(res, 200, {
              ok: true,
              service: 'available',
              handoffs: handoffs.map(publicHandoff),
              mcp,
              limits: {
                imageBytes: MAX_IMAGE_BYTES,
                titleChars: MAX_TITLE_CHARS,
                intentChars: MAX_INTENT_CHARS,
                briefChars: MAX_BRIEF_CHARS,
                briefBytes: MAX_BRIEF_BYTES,
                idItems: MAX_ID_ITEMS,
                idChars: MAX_ID_CHARS,
                dimension: MAX_DIMENSION,
                imageDimension: MAX_DIMENSION,
              },
            });
            return;
          }
          if (method === 'POST') {
            const body = await readBody(req, MAX_BODY_BYTES);
            const input = parsePublish(parseJson(body));
            const meta = await createHandoff(storeDir, input);
            sendJson(res, 201, { ok: true, handoff: publicHandoff(meta) });
            return;
          }
          res.setHeader('Allow', 'GET, POST');
          throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
        }

        const progressMatch = /^\/__spoke\/handoffs\/([^/]+)\/progress$/.exec(pathname);
        if (progressMatch) {
          if (method !== 'GET') {
            res.setHeader('Allow', 'GET');
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
          }
          const id = progressMatch[1];
          const meta = await readHandoff(storeDir, id);
          if (!meta || meta.revokedAt !== null) throw new HttpError(404, 'not_found', 'Snapshot not found.');
          const progress = await readProgress(storeDir, meta);
          sendJson(res, 200, { ok: true, id, progress });
          return;
        }

        const evidenceMatch = /^\/__spoke\/handoffs\/([^/]+)\/evidence$/.exec(pathname);
        if (evidenceMatch) {
          if (method !== 'GET') {
            res.setHeader('Allow', 'GET');
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
          }
          const id = evidenceMatch[1] ?? '';
          const meta = await readHandoff(storeDir, id);
          if (!meta || meta.revokedAt !== null) throw new HttpError(404, 'not_found', 'Snapshot not found.');
          const evidence = await readEvidence(storeDir, meta);
          const verifications = await readVerifications(storeDir, meta);
          sendJson(res, 200, { ok: true, id, scope: meta.itemIds, evidence, verifications });
          return;
        }

        const screenshotMatch = /^\/__spoke\/handoffs\/([^/]+)\/evidence\/(\d+)\/screenshot$/.exec(pathname);
        if (screenshotMatch) {
          if (method !== 'GET' && method !== 'HEAD') {
            res.setHeader('Allow', 'GET, HEAD');
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
          }
          const id = screenshotMatch[1] ?? '';
          const seq = Number(screenshotMatch[2]);
          const meta = await readHandoff(storeDir, id);
          if (!meta || meta.revokedAt !== null) throw new HttpError(404, 'not_found', 'Snapshot not found.');
          const evidence = await readEvidence(storeDir, meta);
          const record = evidence.find((item) => item.seq === seq);
          if (!record?.screenshot) throw new HttpError(404, 'not_found', 'Screenshot not found.');
          let png: Buffer;
          try {
            const file = evidenceScreenshotPath(storeDir, meta, seq);
            const stat = await fs.lstat(file);
            if (!stat.isFile() || stat.size !== record.screenshot.bytes || stat.size > MAX_IMAGE_BYTES) {
              throw new Error('Invalid screenshot file');
            }
            png = await fs.readFile(file);
          } catch {
            throw new HttpError(404, 'not_found', 'Screenshot not found.');
          }
          const digest = createHash('sha256').update(png).digest('hex');
          if (
            png.length !== record.screenshot.bytes ||
            digest !== record.screenshot.sha256 ||
            png.length < 33 ||
            !png.subarray(0, 8).equals(PNG_SIGNATURE) ||
            png.toString('ascii', 12, 16) !== 'IHDR'
          ) {
            throw new HttpError(500, 'evidence_integrity', 'The stored screenshot failed its integrity check.');
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'image/png');
          res.setHeader('Content-Length', String(png.length));
          res.setHeader('Cache-Control', 'no-store');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Referrer-Policy', 'no-referrer');
          res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
          res.end(method === 'HEAD' ? undefined : png);
          return;
        }

        const verifyMatch = /^\/__spoke\/handoffs\/([^/]+)\/verify$/.exec(pathname);
        if (verifyMatch) {
          if (method !== 'POST') {
            res.setHeader('Allow', 'POST');
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
          }
          const body = await readBody(req, 8192);
          const id = verifyMatch[1] ?? '';
          const meta = await readHandoff(storeDir, id);
          if (!meta || meta.revokedAt !== null) throw new HttpError(404, 'not_found', 'Snapshot not found.');
          const parsed = verificationInput.safeParse(parseJson(body));
          if (!parsed.success) {
            throw new HttpError(400, 'invalid_request', 'Verification must name 1 to 20 distinct item IDs from this snapshot with a verified or rejected verdict.');
          }
          if (parsed.data.itemIds.some((itemId) => !meta.itemIds.includes(itemId)) || new Set(parsed.data.itemIds).size !== parsed.data.itemIds.length) {
            throw new HttpError(400, 'invalid_request', 'Verification item IDs must be distinct and belong to this snapshot.');
          }
          const verification = await appendVerification(storeDir, meta, parsed.data, async () => {
            const current = await readHandoff(storeDir, id);
            return current && current.revokedAt === null ? current : null;
          });
          sendJson(res, 200, { ok: true, id, verification });
          return;
        }

        const revokeMatch = /^\/__spoke\/handoffs\/([^/]+)\/revoke$/.exec(pathname);
        if (revokeMatch) {
          if (method !== 'POST') {
            res.setHeader('Allow', 'POST');
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
          }
          await readBody(req, 4096);
          const meta = await revokeHandoff(storeDir, revokeMatch[1] ?? '');
          sendJson(res, 200, { ok: true, handoff: publicHandoff(meta) });
          return;
        }

        throw new HttpError(404, 'not_found', 'Unknown local handoff endpoint.');
      } catch (error) {
        if (res.headersSent) {
          res.end();
          return;
        }
        if (error instanceof HttpError) {
          sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } });
          return;
        }
        sendJson(res, 500, {
          ok: false,
          error: { code: 'internal_error', message: 'The local handoff service could not complete the request.' },
        });
      }
    })();
  };
}

function spokeHandoffPlugin(): Plugin {
  let projectRoot = process.cwd();
  const middleware = createMiddleware(() => projectRoot);
  return {
    name: 'spoke-handoff-local-service',
    configResolved(config) {
      projectRoot = config.root;
    },
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export function serverPlugins(localT3Url?: string) {
  return [spokeHandoffPlugin(), speechPlugin(), fireworksPlugin(), deliveryPlugin(localT3Url), studioPlugin(), vaultPlugin()];
}
