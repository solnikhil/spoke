import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryOAuthProvider } from './oauth.js';

const API_BASE = '/__spoke/direct';
const CALLBACK_PATH = '/__spoke/direct/callback';
const MAX_BODY_BYTES = 4096;
const CONNECT_TIMEOUT_MS = 10_000;
const AUTH_TIMEOUT_MS = 20_000;
const TOOL_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 30_000;
const HANDOFF_ID = /^h_[a-f0-9]{32}$/;
const LOOPBACK_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
const DESTINATIONS = new Set(['t3', 'other']);
const T3_TOOLS = ['t3_attachment_prepare_upload', 't3_thread_launch'];
const GENERIC_TOOL = 'receive_handoff';
const T3_IMPLEMENT_PROMPT = 'implement the scoped work; do not add anything outside this snapshot';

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

type Middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
type ReceiptStatus = 'pending' | 'accepted' | 'failed' | 'unknown';
type SendStatus = 'accepted' | 'failed' | 'unknown';

type Snapshot = {
  id: string;
  title: string;
  intent: string;
  destination: string;
  brief: string;
  image: { mimeType: 'image/png'; bytes: number; sha256: string };
  approved: boolean;
  revokedAt: string | null;
};

type Receipt = {
  id: string;
  destination: string;
  status: ReceiptStatus;
  message: string;
  link?: string;
  threadId?: string;
  at: string;
};

type SendOutcome = { status: SendStatus; message: string; link?: string; threadId?: string };
type SendResponse = { status: SendStatus; message: string; link?: string };
type ConnectResponse = { status: 'ready' | 'authorize' | 'unavailable'; url?: string; message?: string };

type Session = {
  destination: string;
  endpoint: URL;
  client: Client;
  transport: StreamableHTTPClientTransport;
  provider?: InMemoryOAuthProvider;
  bearerToken?: string;
  deferred: boolean;
  connected: boolean;
};

type RawToolResult = { isError?: boolean; structuredContent?: unknown; content?: unknown };
type ToolOutcome = { ok: boolean; ambiguous: boolean; payload: Record<string, unknown> | null; message: string };

const sessions = new Map<string, Session>();
const sendsInFlight = new Set<string>();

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

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.end(JSON.stringify(body));
}

function guardRequest(req: IncomingMessage, host: string, mutate: boolean): string | null {
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return 'Cross-site requests are not accepted.';
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (typeof origin !== 'string') return 'Invalid Origin header.';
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

async function writeFileAtomic(filePath: string, data: string): Promise<void> {
  const temporary = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(temporary, data);
  try {
    await fs.rename(temporary, filePath);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out.`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function endpointFor(destination: string, localT3Url?: string): URL | null {
  const raw = destination === 't3' ? (process.env.SPOKE_T3_MCP_URL ?? localT3Url)?.trim() : process.env.SPOKE_MCP_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOST.test(url.host))) return null;
  if (url.username || url.password) return null;
  return url;
}

function isSnapshot(value: unknown): value is Snapshot {
  if (!isRecord(value)) return false;
  const image = value.image;
  return (
    typeof value.approved === 'boolean' &&
    (value.revokedAt === null || typeof value.revokedAt === 'string') &&
    typeof value.id === 'string' &&
    HANDOFF_ID.test(value.id) &&
    typeof value.title === 'string' &&
    typeof value.intent === 'string' &&
    typeof value.destination === 'string' &&
    typeof value.brief === 'string' &&
    isRecord(image) &&
    image.mimeType === 'image/png' &&
    typeof image.bytes === 'number' &&
    typeof image.sha256 === 'string'
  );
}

async function readSnapshot(storeDir: string, id: string): Promise<{ meta: Snapshot; png: Buffer } | null> {
  if (!HANDOFF_ID.test(id)) return null;
  const dir = path.join(storeDir, 'snapshots', id);
  let metaRaw: string;
  let png: Buffer;
  try {
    metaRaw = await fs.readFile(path.join(dir, 'meta.json'), 'utf8');
    png = await fs.readFile(path.join(dir, 'board.png'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(metaRaw);
  } catch {
    return null;
  }
  if (!isSnapshot(parsed)) return null;
  const sha256 = createHash('sha256').update(png).digest('hex');
  if (sha256 !== parsed.image.sha256 || png.length !== parsed.image.bytes) {
    throw new HttpError(409, 'snapshot_mismatch', 'The stored board image does not match its published checksum.');
  }
  return { meta: parsed, png };
}

function assertDeliverable(meta: Snapshot, destination: string): void {
  if (meta.approved !== true) throw new HttpError(403, 'not_approved', 'Only approved snapshots can be sent.');
  if (meta.revokedAt !== null) throw new HttpError(409, 'revoked', 'This snapshot was revoked and can no longer be sent.');
  if (meta.destination !== destination) throw new HttpError(409, 'destination_mismatch', 'The snapshot was not published for this destination.');
}

async function loadApprovedSnapshot(storeDir: string, id: string, destination: string): Promise<{ meta: Snapshot; png: Buffer }> {
  const snapshot = await readSnapshot(storeDir, id);
  if (!snapshot) throw new HttpError(404, 'not_found', 'No approved snapshot with this id was found.');
  assertDeliverable(snapshot.meta, destination);
  return snapshot;
}

async function revalidateBeforeSend(
  storeDir: string,
  meta: Snapshot,
  png: Buffer,
  destination: string,
): Promise<{ meta: Snapshot; png: Buffer } | string> {
  let fresh: { meta: Snapshot; png: Buffer } | null;
  try {
    fresh = await readSnapshot(storeDir, meta.id);
    if (!fresh) return 'The approved snapshot is no longer available, so nothing was sent.';
    assertDeliverable(fresh.meta, destination);
  } catch (error) {
    if (error instanceof HttpError) return error.message;
    throw error;
  }
  if (
    fresh.meta.title !== meta.title ||
    fresh.meta.intent !== meta.intent ||
    fresh.meta.brief !== meta.brief ||
    fresh.meta.destination !== meta.destination ||
    fresh.meta.image.sha256 !== meta.image.sha256 ||
    fresh.meta.image.bytes !== meta.image.bytes ||
    !fresh.png.equals(png)
  ) {
    return 'The approved snapshot changed before sending, so nothing was sent.';
  }
  return fresh;
}

function isReceipt(value: unknown): value is Receipt {
  if (!isRecord(value)) return false;
  const status = value.status;
  return (
    typeof value.id === 'string' &&
    HANDOFF_ID.test(value.id) &&
    typeof value.destination === 'string' &&
    (status === 'pending' || status === 'accepted' || status === 'failed' || status === 'unknown') &&
    typeof value.message === 'string' &&
    (value.link === undefined || typeof value.link === 'string') &&
    (value.threadId === undefined || typeof value.threadId === 'string') &&
    typeof value.at === 'string'
  );
}

function receiptPath(storeDir: string, id: string): string {
  return path.join(storeDir, 'direct', `${id}.json`);
}

async function readReceipt(storeDir: string, id: string): Promise<Receipt | null> {
  if (!HANDOFF_ID.test(id)) return null;
  let raw: string;
  try {
    raw = await fs.readFile(receiptPath(storeDir, id), 'utf8');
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
  return isReceipt(parsed) ? parsed : null;
}

async function writeReceipt(storeDir: string, receipt: Receipt): Promise<void> {
  await fs.mkdir(path.join(storeDir, 'direct'), { recursive: true });
  await writeFileAtomic(receiptPath(storeDir, receipt.id), JSON.stringify(receipt, null, 2));
}

function extractPayload(result: unknown): Record<string, unknown> | null {
  if (!isRecord(result)) return null;
  if (isRecord(result.structuredContent)) return result.structuredContent;
  const content = result.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
        try {
          const parsed: unknown = JSON.parse(block.text);
          if (isRecord(parsed)) return parsed;
        } catch {
          continue;
        }
      }
    }
  }
  return null;
}

function stringField(payload: Record<string, unknown> | null, keys: string[]): string | undefined {
  if (!payload) return undefined;
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === 'string' && value.length > 0 && value.length <= 2048) return value;
  }
  return undefined;
}

// Accepts http(s) links plus T3 Code's t3-thread://v2/<segments> links, with the same
// segment rules as safeReceiptUrl in DirectDelivery.tsx (which decides whether to render it).
function receiptUrl(raw: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return undefined;
  }
  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  if (!/^t3-thread:\/\/v2\//i.test(raw) || /[\s\\]/.test(raw)) return undefined;
  if (parsed.protocol !== 't3-thread:' || parsed.hostname !== 'v2' || parsed.username || parsed.password || parsed.port) return undefined;
  if (parsed.search || parsed.hash) return undefined;
  const pathname = parsed.pathname;
  if (!pathname.startsWith('/') || pathname.length < 2 || pathname.includes('//') || pathname.includes('..')) return undefined;
  const segments = pathname.slice(1).split('/');
  if (!segments.every((segment) => /^[A-Za-z0-9._~-]+$/.test(segment))) return undefined;
  return `t3-thread://v2/${segments.join('/')}`;
}

function urlField(payload: Record<string, unknown> | null, keys: string[]): string | undefined {
  const raw = stringField(payload, keys);
  return raw ? receiptUrl(raw) : undefined;
}

function hasToolSchema(entry: Record<string, unknown>): boolean {
  for (const key of ['inputSchema', 'input_schema', 'schema', 'parameters']) {
    const schema = entry[key];
    if (isRecord(schema) && Object.keys(schema).length > 0) return true;
  }
  return false;
}

function findTool(payload: Record<string, unknown> | null, name: string): boolean {
  if (!payload) return false;
  for (const key of ['results', 'tools', 'matches']) {
    const list = payload[key];
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (isRecord(entry) && entry.name === name && hasToolSchema(entry)) return true;
    }
  }
  return false;
}

function outcomeFrom(result: RawToolResult, name: string): ToolOutcome {
  if (result.isError === true) return { ok: false, ambiguous: false, payload: null, message: `${name} reported an error.` };
  return { ok: true, ambiguous: false, payload: extractPayload(result), message: '' };
}

async function invokeTool(session: Session, name: string, args: Record<string, unknown>): Promise<ToolOutcome> {
  const options = { timeout: TOOL_TIMEOUT_MS };
  try {
    if (session.deferred) {
      const search = (await session.client.callTool({ name: 'tool_search', arguments: { query: name } }, undefined, options)) as RawToolResult;
      if (search.isError === true) return { ok: false, ambiguous: false, payload: null, message: `tool_search failed for ${name}.` };
      if (!findTool(extractPayload(search), name)) return { ok: false, ambiguous: false, payload: null, message: `${name} is not available on this connection.` };
      const wrapped = (await session.client.callTool({ name: 'tool_call', arguments: { name, arguments: args } }, undefined, options)) as RawToolResult;
      return outcomeFrom(wrapped, name);
    }
    const direct = (await session.client.callTool({ name, arguments: args }, undefined, options)) as RawToolResult;
    return outcomeFrom(direct, name);
  } catch {
    return { ok: false, ambiguous: true, payload: null, message: `${name} did not return a usable acknowledgement.` };
  }
}

async function probeTools(session: Session, required: string[]): Promise<boolean> {
  try {
    const listed = await withTimeout(session.client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS }), AUTH_TIMEOUT_MS, 'Tool listing');
    const names = new Set(listed.tools.map((tool) => tool.name));
    if (required.every((name) => names.has(name))) {
      session.deferred = false;
      return true;
    }
    if (!names.has('tool_search') || !names.has('tool_call')) return false;
    for (const name of required) {
      const search = (await withTimeout(
        session.client.callTool({ name: 'tool_search', arguments: { query: name } }, undefined, { timeout: CONNECT_TIMEOUT_MS }),
        AUTH_TIMEOUT_MS,
        'Tool search',
      )) as RawToolResult;
      if (search.isError === true || !findTool(extractPayload(search), name)) return false;
    }
    session.deferred = true;
    return true;
  } catch {
    return false;
  }
}

function failed(message: string): SendOutcome {
  return { status: 'failed', message };
}

async function sendT3(storeDir: string, session: Session, meta: Snapshot, png: Buffer, implement: boolean): Promise<SendOutcome> {
  const name = `${meta.id}.png`;
  const prepare = await invokeTool(session, 't3_attachment_prepare_upload', {
    upload: { type: 'image', name, mimeType: 'image/png', sizeBytes: png.length },
  });
  if (!prepare.ok) return failed('The board upload could not be prepared, so nothing was sent.');
  const attachmentId = stringField(prepare.payload, ['attachmentId', 'attachment_id', 'id']);
  const uploadUrlRaw = stringField(prepare.payload, ['uploadUrl', 'upload_url']);
  const relativeRaw = stringField(prepare.payload, ['relativeUrl', 'relative_url']);
  if (!attachmentId || (!uploadUrlRaw && !relativeRaw)) {
    return failed('The upload preparation response did not include a usable attachment id and upload location, so nothing was sent.');
  }
  let target: URL;
  try {
    target = new URL(uploadUrlRaw ?? relativeRaw ?? '', uploadUrlRaw ? undefined : session.endpoint);
  } catch {
    return failed('The prepared upload location is not a valid URL, so nothing was sent.');
  }
  if (target.protocol !== 'https:' && !(target.protocol === 'http:' && LOOPBACK_HOST.test(target.host))) {
    return failed('The prepared upload location is not an https or loopback http URL, so nothing was sent.');
  }
  const headers: Record<string, string> = { 'Content-Type': 'image/png' };
  if (target.origin === session.endpoint.origin) {
    const token = session.provider?.accessToken() ?? session.bearerToken;
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  let response: Response;
  try {
    response = await fetch(target, {
      method: 'POST',
      headers,
      body: new Uint8Array(png),
      redirect: 'error',
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
  } catch {
    return failed('The board image upload did not complete, so nothing was sent.');
  }
  if (!response.ok) {
    await response.arrayBuffer().catch(() => undefined);
    return failed(`The board image upload was rejected with status ${response.status}, so nothing was sent.`);
  }
  await response.arrayBuffer().catch(() => undefined);
  const fresh = await revalidateBeforeSend(storeDir, meta, png, 't3');
  if (typeof fresh === 'string') return failed(fresh);
  const approved = fresh.meta;
  const projectId = process.env.SPOKE_T3_PROJECT_ID?.trim() || undefined;
  const launchArgs: Record<string, unknown> = {
    title: approved.title,
    message: approved.brief,
    clientRequestId: approved.id,
    interactionMode: implement && approved.intent === T3_IMPLEMENT_PROMPT ? 'default' : 'plan',
    runtimeMode: 'approval-required',
    attachments: [{ type: 'image', id: attachmentId, name, mimeType: 'image/png', sizeBytes: fresh.png.length }],
  };
  if (projectId) launchArgs.projectId = projectId;
  else launchArgs.scratch = true;
  const launch = await invokeTool(session, 't3_thread_launch', launchArgs);
  if (!launch.ok && launch.ambiguous) {
    return { status: 'unknown', message: 'The launch acknowledgement is unclear. The handoff may or may not have started; a retry reuses the same request id.' };
  }
  if (!launch.ok) return failed('The destination rejected the launch, so nothing further was sent.');
  const threadId = stringField(launch.payload, ['threadId', 'thread_id', 'id']);
  if (!threadId) return { status: 'unknown', message: 'The launch response did not confirm a thread id, so delivery cannot be confirmed.' };
  const link = urlField(launch.payload, ['url', 'link', 'threadUrl', 'thread_url']);
  const outcome: SendOutcome = { status: 'accepted', message: 'The destination accepted the handoff and started a thread.', threadId };
  if (link) outcome.link = link;
  return outcome;
}

async function sendGeneric(storeDir: string, session: Session, meta: Snapshot, png: Buffer): Promise<SendOutcome> {
  const fresh = await revalidateBeforeSend(storeDir, meta, png, 'other');
  if (typeof fresh === 'string') return failed(fresh);
  const approved = fresh.meta;
  const call = await invokeTool(session, 'receive_handoff', {
    id: approved.id,
    title: approved.title,
    brief: approved.brief,
    imageBase64: fresh.png.toString('base64'),
    mimeType: 'image/png',
  });
  if (!call.ok && call.ambiguous) return { status: 'unknown', message: 'The destination acknowledgement is unclear, so delivery cannot be confirmed.' };
  if (!call.ok) return failed('The destination rejected the handoff.');
  if (call.payload?.accepted !== true) return { status: 'unknown', message: 'The destination did not explicitly accept the handoff, so delivery cannot be confirmed.' };
  return { status: 'accepted', message: 'The destination acknowledged the handoff.' };
}

async function handleSend(storeDir: string, destination: string, id: string, implement: boolean): Promise<SendResponse> {
  if (sendsInFlight.has(id)) throw new HttpError(409, 'send_in_progress', 'A delivery for this handoff is already in progress.');
  sendsInFlight.add(id);
  try {
    const snapshot = await loadApprovedSnapshot(storeDir, id, destination);
    const existing = await readReceipt(storeDir, id);
    if (existing && existing.status === 'accepted') {
      return existing.link
        ? { status: 'accepted', message: 'This handoff was already delivered.', link: existing.link }
        : { status: 'accepted', message: 'This handoff was already delivered.' };
    }
    if (existing && (existing.status === 'pending' || (existing.status === 'unknown' && destination !== 't3'))) {
      return { status: 'unknown', message: 'A previous delivery attempt for this handoff was never acknowledged, so nothing was sent again.' };
    }
    const session = sessions.get(destination);
    if (!session || !session.connected) return { status: 'failed', message: 'The destination is not connected. Connect before sending.' };
    await writeReceipt(storeDir, { id, destination, status: 'pending', message: 'Delivery in progress.', at: new Date().toISOString() });
    const outcome =
      destination === 't3'
        ? await sendT3(storeDir, session, snapshot.meta, snapshot.png, implement)
        : await sendGeneric(storeDir, session, snapshot.meta, snapshot.png);
    const receipt: Receipt = { id, destination, status: outcome.status, message: outcome.message, at: new Date().toISOString() };
    if (outcome.link) receipt.link = outcome.link;
    if (outcome.threadId) receipt.threadId = outcome.threadId;
    await writeReceipt(storeDir, receipt);
    return outcome.link ? { status: outcome.status, message: outcome.message, link: outcome.link } : { status: outcome.status, message: outcome.message };
  } finally {
    sendsInFlight.delete(id);
  }
}

function createClient(): Client {
  return new Client({ name: 'spoke-direct-delivery', version: '0.1.0' });
}

function createTransport(endpoint: URL, provider?: InMemoryOAuthProvider, bearerToken?: string): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(endpoint, {
    ...(provider ? { authProvider: provider } : {}),
    ...(bearerToken ? { requestInit: { headers: { Authorization: `Bearer ${bearerToken}` } } } : {}),
  });
}

async function resetSessionConnection(session: Session): Promise<void> {
  await session.client.close().catch(() => undefined);
  session.client = createClient();
  session.transport = createTransport(session.endpoint, session.provider, session.bearerToken);
  session.connected = false;
}

// Opens a fresh transport for the session. Returns the response to send when it cannot connect,
// or null when the session is connected. Authorization failures keep the session so the OAuth
// callback can find its pending state.
async function openSession(session: Session): Promise<ConnectResponse | null> {
  await resetSessionConnection(session);
  try {
    await withTimeout(session.client.connect(session.transport, { timeout: CONNECT_TIMEOUT_MS }), AUTH_TIMEOUT_MS, 'The connection attempt');
    session.connected = true;
    return null;
  } catch (error) {
    await session.client.close().catch(() => undefined);
    if (error instanceof UnauthorizedError) {
      const url = session.provider?.authorizationUrl;
      return url
        ? { status: 'authorize', url, message: 'Open the authorization URL in this browser, then connect again.' }
        : { status: 'authorize', message: 'The destination requires authorization, but no authorization URL was returned.' };
    }
    return { status: 'unavailable', message: 'The destination endpoint could not be reached.' };
  }
}

async function handleConnect(destination: string, origin: string, localT3Url?: string): Promise<ConnectResponse> {
  const endpoint = endpointFor(destination, localT3Url);
  if (!endpoint) {
    return {
      status: 'unavailable',
      message: destination === 't3' ? 'SPOKE_T3_MCP_URL is not configured for this destination.' : 'SPOKE_MCP_URL is not configured for this destination.',
    };
  }
  let session = sessions.get(destination);
  if (session && session.endpoint.href !== endpoint.href) {
    sessions.delete(destination);
    await session.client.close().catch(() => undefined);
    session = undefined;
  }
  if (!session) {
    const provider = destination === 't3' ? new InMemoryOAuthProvider(`${origin}${CALLBACK_PATH}`) : undefined;
    const bearerToken = destination === 't3' ? undefined : process.env.SPOKE_MCP_TOKEN?.trim() || undefined;
    session = {
      destination,
      endpoint,
      client: createClient(),
      transport: createTransport(endpoint, provider, bearerToken),
      ...(provider ? { provider } : {}),
      ...(bearerToken ? { bearerToken } : {}),
      deferred: false,
      connected: false,
    };
    sessions.set(destination, session);
  }
  const required = destination === 't3' ? T3_TOOLS : [GENERIC_TOOL];
  if (!session.connected) {
    const failure = await openSession(session);
    if (failure) {
      if (failure.status !== 'authorize') sessions.delete(destination);
      return failure;
    }
  }
  if (await probeTools(session, required)) {
    return { status: 'ready', message: 'The destination is connected and ready.' };
  }
  // A cached connection can go stale when the destination restarts (its session or transport
  // stops answering). Drop it, reconnect once from scratch and probe again before giving up.
  const retry = await openSession(session);
  if (retry) {
    if (retry.status !== 'authorize') sessions.delete(destination);
    return retry;
  }
  if (await probeTools(session, required)) {
    return { status: 'ready', message: 'The destination is connected and ready.' };
  }
  await session.client.close().catch(() => undefined);
  sessions.delete(destination);
  return { status: 'unavailable', message: 'The destination does not expose the required tools.' };
}

async function handleCallback(res: ServerResponse, url: URL): Promise<void> {
  const errorParam = url.searchParams.get('error');
  if (errorParam) {
    sendJson(res, 400, { status: 'unavailable', message: `Authorization was not granted (${errorParam}).` });
    return;
  }
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (!code || !state) throw new HttpError(400, 'invalid_request', 'The authorization response is missing a code or state.');
  let matched: Session | undefined;
  for (const session of sessions.values()) {
    if (session.provider?.currentState() === state) {
      matched = session;
      break;
    }
  }
  if (!matched || !matched.provider) throw new HttpError(400, 'invalid_state', 'No pending authorization matches this response.');
  try {
    await resetSessionConnection(matched);
    await withTimeout(matched.transport.finishAuth(code), AUTH_TIMEOUT_MS, 'Authorization exchange');
    await withTimeout(matched.client.connect(matched.transport, { timeout: CONNECT_TIMEOUT_MS }), AUTH_TIMEOUT_MS, 'The connection attempt');
    matched.connected = true;
  } catch (error) {
    await matched.client.close().catch(() => undefined);
    if (error instanceof UnauthorizedError && matched.provider.authorizationUrl) {
      sendJson(res, 401, { status: 'authorize', url: matched.provider.authorizationUrl, message: 'Authorization did not complete. Open the URL to try again.' });
      return;
    }
    const destination = matched.destination;
    sessions.delete(destination);
    sendJson(res, 502, { status: 'unavailable', message: 'Authorization could not be completed.' });
    return;
  }
  const ready = await probeTools(matched, matched.destination === 't3' ? T3_TOOLS : [GENERIC_TOOL]);
  if (ready) {
    sendJson(res, 200, { status: 'ready', message: 'Authorization complete. Return to Spoke and send the handoff.' });
    return;
  }
  await matched.client.close().catch(() => undefined);
  sessions.delete(matched.destination);
  sendJson(res, 502, { status: 'unavailable', message: 'Authorization complete, but the destination does not expose the required tools.' });
}

function handleGet(res: ServerResponse, url: URL, localT3Url?: string): void {
  const destination = url.searchParams.get('destination') ?? '';
  if (!DESTINATIONS.has(destination)) throw new HttpError(400, 'invalid_request', 'destination is not a supported delivery option.');
  const endpoint = endpointFor(destination, localT3Url);
  const body: { configured: boolean; endpoint?: string; project?: string } = { configured: endpoint !== null };
  if (endpoint) body.endpoint = endpoint.toString();
  const project = destination === 't3' ? process.env.SPOKE_T3_PROJECT_ID?.trim() : undefined;
  if (project) body.project = project;
  sendJson(res, 200, body);
}

async function handlePost(req: IncomingMessage, res: ServerResponse, projectRoot: string, localT3Url?: string): Promise<void> {
  const body = parseJson(await readBody(req, MAX_BODY_BYTES));
  if (!isRecord(body)) throw new HttpError(400, 'invalid_request', 'The request body must be a JSON object.');
  const destination = body.destination;
  if (typeof destination !== 'string' || !DESTINATIONS.has(destination)) {
    throw new HttpError(400, 'invalid_request', 'destination is not a supported delivery option.');
  }
  if (body.action === 'connect') {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : `http://${req.headers.host}`;
    sendJson(res, 200, await handleConnect(destination, origin, localT3Url));
    return;
  }
  if (body.action === 'send') {
    if (body.approved !== true) throw new HttpError(400, 'invalid_request', 'Only explicitly approved handoffs can be sent.');
    if (typeof body.id !== 'string' || !HANDOFF_ID.test(body.id)) throw new HttpError(400, 'invalid_request', 'id must reference a published handoff.');
    if (body.implement !== undefined && typeof body.implement !== 'boolean') {
      throw new HttpError(400, 'invalid_request', 'implement must be a boolean.');
    }
    sendJson(res, 200, await handleSend(resolveStoreDir(projectRoot), destination, body.id, body.implement === true));
    return;
  }
  throw new HttpError(400, 'invalid_request', 'action must be "connect" or "send".');
}

export function deliveryPlugin(localT3Url?: string): Plugin {
  let projectRoot = process.cwd();
  const middleware: Middleware = (req, res, next) => {
    let requestUrl: URL;
    try {
      requestUrl = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'bad_request', message: 'Malformed request URL.' } });
      return;
    }
    const pathname = requestUrl.pathname;
    if (pathname !== API_BASE && pathname !== CALLBACK_PATH) {
      next();
      return;
    }
    void (async () => {
      try {
        const host = req.headers.host;
        if (typeof host !== 'string' || !LOOPBACK_HOST.test(host)) {
          throw new HttpError(403, 'forbidden', 'Requests are only accepted from a loopback host.');
        }
        if (pathname === CALLBACK_PATH) {
          if ((req.method ?? 'GET') !== 'GET') {
            res.setHeader('Allow', 'GET');
            throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
          }
          await handleCallback(res, requestUrl);
          return;
        }
        const method = req.method ?? 'GET';
        if (method === 'GET') {
          const guardError = guardRequest(req, host, false);
          if (guardError) throw new HttpError(403, 'forbidden', guardError);
          handleGet(res, requestUrl, localT3Url);
          return;
        }
        if (method === 'POST') {
          const guardError = guardRequest(req, host, true);
          if (guardError) throw new HttpError(403, 'forbidden', guardError);
          await handlePost(req, res, projectRoot, localT3Url);
          return;
        }
        res.setHeader('Allow', 'GET, POST');
        throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
      } catch (error) {
        if (res.headersSent) {
          res.end();
          return;
        }
        if (error instanceof HttpError) {
          sendJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } });
          return;
        }
        sendJson(res, 500, { ok: false, error: { code: 'internal_error', message: 'The direct delivery service could not complete the request.' } });
      }
    })();
  };
  return {
    name: 'spoke-direct-delivery',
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
