import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

const limit = 50;
const evidenceLimit = 25;
const verificationLimit = 50;
const maxScreenshotBytes = 8 * 1024 * 1024;
const maxEvidenceFileBytes = 2 * 1024 * 1024;
const maxVerificationFileBytes = 256 * 1024;
const maxDimension = 8192;
const snapshotId = z.string().regex(/^h_[a-f0-9]{32}$/);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
const status = z.enum(['started', 'in_progress', 'blocked', 'completed', 'failed']);
const plainLine = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]+$/);
const itemIds = z.array(z.string().min(1).max(200)).max(20);

const gitRef = z
  .string()
  .regex(/^[0-9a-f]{40}$|^[0-9a-f]{64}$/, 'Git references must be full commit hashes (40 or 64 hex characters).');
const changedFile = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\x00-\x1f\x7f-\x9f\\:*?"<>|]+$/, 'Changed file paths must be plain repo-relative paths.')
  .refine(
    (value) =>
      !value.startsWith('/') &&
      !value.startsWith('~') &&
      !/^[A-Za-z]:/.test(value) &&
      value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
    'Changed file paths must be repo-relative with no parent or home segments.',
  );
const testOutcome = z.enum(['passed', 'failed', 'skipped']);
const testResult = z.object({ name: plainLine.max(200), outcome: testOutcome }).strict();

const evidenceItemInput = z
  .object({
    itemId: z.string().min(1).max(200).describe('One item ID from this snapshot.'),
    gitRefs: z
      .array(gitRef)
      .max(20)
      .optional()
      .describe('Full commit hashes that implement this item. Up to 20 per item, 100 per report.'),
    changedFiles: z
      .array(changedFile)
      .max(50)
      .optional()
      .describe('Repo-relative file paths changed for this item. Up to 50 per item, 100 per report.'),
    tests: z
      .array(testResult)
      .max(50)
      .optional()
      .describe('Test names and outcomes covering this item. Up to 50 per item, 100 per report.'),
    gap: plainLine
      .max(300)
      .optional()
      .describe('One line naming what is still missing for this item, if anything.'),
  })
  .strict();

export const evidenceInput = z
  .object({
    items: z
      .array(evidenceItemInput)
      .min(1)
      .max(20)
      .describe('Evidence for between 1 and 20 distinct item IDs from this snapshot.'),
    screenshot: z
      .object({ base64: z.string().min(4).max(Math.ceil(maxScreenshotBytes / 3) * 4 + 64) })
      .strict()
      .optional()
      .describe('Optional PNG screenshot of the working result, as a base64 or data URL string.'),
  })
  .strict()
  .superRefine((value, ctx) => {
    const ids = value.items.map((item) => item.itemId);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Evidence must not repeat an item ID.' });
    }
    for (const [field, cap] of [
      ['gitRefs', 100],
      ['changedFiles', 100],
      ['tests', 100],
    ] as const) {
      const total = value.items.reduce((sum, item) => sum + (item[field]?.length ?? 0), 0);
      if (total > cap) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Evidence lists more than ${cap} ${field} in total.` });
      }
    }
  });

export const progressInput = z
  .object({
    id: snapshotId.describe('Approved Spoke snapshot ID from get_handoff.'),
    status,
    message: plainLine.describe('One short line about the work. No code, secrets, logs or private paths.'),
    itemIds: itemIds.optional().describe('Up to 20 distinct item IDs from this snapshot. Omit for snapshot-wide progress.'),
    evidence: evidenceInput.optional().describe('Optional structured implementation evidence for specific items.'),
  })
  .strict();

export const verificationInput = z
  .object({
    itemIds: itemIds.min(1).describe('Between 1 and 20 distinct item IDs from this snapshot being verified.'),
    verdict: z.enum(['verified', 'rejected']),
    note: plainLine.max(300).optional().describe('Optional one-line note from the human reviewer.'),
  })
  .strict();

const entry = z.object({ status, message: plainLine, itemIds, createdAt: z.string().datetime() }).strict();
const sidecar = z
  .object({
    schema: z.literal(1),
    id: snapshotId,
    revision,
    progress: z.array(entry).max(limit),
  })
  .strict();

const screenshotMeta = z
  .object({
    mimeType: z.literal('image/png'),
    bytes: z.number().int().min(33).max(maxScreenshotBytes),
    width: z.number().int().min(1).max(maxDimension),
    height: z.number().int().min(1).max(maxDimension),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

const storedEvidenceItem = z
  .object({
    itemId: z.string().min(1).max(200),
    gitRefs: z.array(gitRef),
    changedFiles: z.array(changedFile),
    tests: z.array(testResult),
    gap: plainLine.max(300).optional(),
  })
  .strict();

const evidenceEntry = z
  .object({
    seq: z.number().int().min(1),
    createdAt: z.string().datetime(),
    itemIds: itemIds.min(1),
    items: z.array(storedEvidenceItem).min(1).max(20),
    screenshot: screenshotMeta.nullable(),
  })
  .strict();

const evidenceSidecar = z
  .object({
    schema: z.literal(1),
    id: snapshotId,
    revision,
    evidence: z.array(evidenceEntry).max(evidenceLimit),
  })
  .strict();

const storedVerification = z
  .object({
    itemIds: itemIds.min(1),
    verdict: z.enum(['verified', 'rejected']),
    note: plainLine.max(300).optional(),
    createdAt: z.string().datetime(),
  })
  .strict();

const verificationSidecar = z
  .object({
    schema: z.literal(1),
    id: snapshotId,
    revision,
    verifications: z.array(storedVerification).max(verificationLimit),
  })
  .strict();

type Snapshot = { id: string; revision: string; itemIds: string[]; approved: boolean; revokedAt: string | null };

function inScope(snapshot: Snapshot, ids: string[]) {
  return new Set(ids).size === ids.length && ids.every((id) => snapshot.itemIds.includes(id));
}

async function snapshotDir(store: string, snapshot: Snapshot) {
  if (!snapshot.approved || snapshot.revokedAt !== null) throw new Error('Unavailable snapshot');
  const snapshots = path.join(store, 'snapshots');
  const dir = path.join(snapshots, snapshotId.parse(snapshot.id));
  for (const folder of [snapshots, dir]) {
    if (!(await fs.lstat(folder)).isDirectory()) throw new Error('Invalid snapshot folder');
  }
  return dir;
}

async function progressPath(store: string, snapshot: Snapshot) {
  return path.join(await snapshotDir(store, snapshot), 'progress.json');
}

async function readSidecar<S extends z.ZodTypeAny>(file: string, schema: S, maxBytes: number): Promise<z.infer<S> | null> {
  const stat = await fs.lstat(file).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > maxBytes) throw new Error('Invalid progress file');
  return schema.parse(JSON.parse(await fs.readFile(file, 'utf8')));
}

export async function readProgress(store: string, snapshot: Snapshot): Promise<z.infer<typeof entry>[]> {
  const data = await readSidecar(path.join(await snapshotDir(store, snapshot), 'progress.json'), sidecar, 2 * 1024 * 1024);
  if (!data) return [];
  if (data.id !== snapshot.id || data.revision !== snapshot.revision || data.progress.some((update) => !inScope(snapshot, update.itemIds))) {
    throw new Error('Progress does not match snapshot');
  }
  return data.progress;
}

function checkEvidenceSidecar(data: z.infer<typeof evidenceSidecar>, snapshot: Snapshot) {
  if (data.id !== snapshot.id || data.revision !== snapshot.revision) throw new Error('Evidence does not match snapshot');
  let previous = 0;
  for (const record of data.evidence) {
    if (record.seq <= previous) throw new Error('Evidence does not match snapshot');
    previous = record.seq;
    if (!inScope(snapshot, record.itemIds)) throw new Error('Evidence does not match snapshot');
    const ids = record.items.map((item) => item.itemId);
    const distinct = new Set(ids);
    if (distinct.size !== ids.length || !record.itemIds.every((id) => distinct.has(id)) || distinct.size !== record.itemIds.length) {
      throw new Error('Evidence does not match snapshot');
    }
  }
  return data.evidence;
}

export async function readEvidence(store: string, snapshot: Snapshot): Promise<z.infer<typeof evidenceEntry>[]> {
  const data = await readSidecar(
    path.join(await snapshotDir(store, snapshot), 'evidence.json'),
    evidenceSidecar,
    maxEvidenceFileBytes,
  );
  if (!data) return [];
  return checkEvidenceSidecar(data, snapshot);
}

export async function readVerifications(store: string, snapshot: Snapshot): Promise<z.infer<typeof storedVerification>[]> {
  const data = await readSidecar(
    path.join(await snapshotDir(store, snapshot), 'verification.json'),
    verificationSidecar,
    maxVerificationFileBytes,
  );
  if (!data) return [];
  if (
    data.id !== snapshot.id ||
    data.revision !== snapshot.revision ||
    data.verifications.some((record) => !inScope(snapshot, record.itemIds))
  ) {
    throw new Error('Verification does not match snapshot');
  }
  return data.verifications;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function decodeScreenshot(value: string): { png: Buffer; meta: z.infer<typeof screenshotMeta> } {
  let base64 = value;
  if (base64.startsWith('data:')) {
    const comma = base64.indexOf(',');
    if (comma < 0 || base64.slice(0, comma).toLowerCase() !== 'data:image/png;base64') {
      throw new Error('Invalid screenshot');
    }
    base64 = base64.slice(comma + 1);
  }
  if (base64.length === 0 || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error('Invalid screenshot');
  }
  const png = Buffer.from(base64, 'base64');
  if (
    png.length < 33 ||
    png.length > maxScreenshotBytes ||
    !png.subarray(0, 8).equals(PNG_SIGNATURE) ||
    png.toString('ascii', 12, 16) !== 'IHDR'
  ) {
    throw new Error('Invalid screenshot');
  }
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (width === 0 || height === 0 || width > maxDimension || height > maxDimension) throw new Error('Invalid screenshot');
  const meta = screenshotMeta.parse({
    mimeType: 'image/png',
    bytes: png.length,
    width,
    height,
    sha256: createHash('sha256').update(png).digest('hex'),
  });
  return { png, meta };
}

const lockStaleMs = 30_000;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH means no such process; EPERM means it exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

async function lockIsStale(lock: string): Promise<boolean> {
  let stat;
  try {
    stat = await fs.stat(lock);
  } catch {
    return false;
  }
  if (!stat.isDirectory()) return false;
  if (Date.now() - stat.mtimeMs > lockStaleMs) return true;
  try {
    const owner: unknown = JSON.parse(await fs.readFile(path.join(lock, 'owner.json'), 'utf8'));
    if (typeof owner === 'object' && owner !== null && Number.isInteger((owner as { pid?: unknown }).pid)) {
      return !processAlive((owner as { pid: number }).pid);
    }
  } catch {
    // The owner file may not be written yet; fall back to the age check.
  }
  return false;
}

async function reclaimStaleLock(lock: string): Promise<boolean> {
  if (!(await lockIsStale(lock))) return false;
  // Rename first so only one waiter can claim the stale lock; then delete the renamed copy.
  const tombstone = `${lock}.stale-${process.pid}-${randomUUID()}`;
  try {
    await fs.rename(lock, tombstone);
  } catch {
    return false;
  }
  await fs.rm(tombstone, { recursive: true, force: true }).catch(() => undefined);
  return true;
}

async function acquireLock(lock: string) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await fs.mkdir(lock);
      await fs
        .writeFile(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }), {
          flag: 'wx',
          mode: 0o600,
        })
        .catch(() => undefined);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (await reclaimStaleLock(lock)) continue;
      await delay(20);
    }
  }
  throw new Error('Progress busy');
}

export function evidenceScreenshotPath(store: string, snapshot: Snapshot, seq: number) {
  return path.join(store, 'snapshots', snapshotId.parse(snapshot.id), `evidence-${seq}.png`);
}

async function appendEvidence(store: string, snapshot: Snapshot, input: z.infer<typeof evidenceInput>) {
  const dir = await snapshotDir(store, snapshot);
  const file = path.join(dir, 'evidence.json');
  const decoded = input.screenshot ? decodeScreenshot(input.screenshot.base64) : null;
  const current = await readSidecar(file, evidenceSidecar, maxEvidenceFileBytes);
  const history = current ? checkEvidenceSidecar(current, snapshot) : [];
  const nextSeq = (history.at(-1)?.seq ?? 0) + 1;
  const items = input.items.map((item) => ({
    itemId: item.itemId,
    gitRefs: item.gitRefs ?? [],
    changedFiles: item.changedFiles ?? [],
    tests: item.tests ?? [],
    ...(item.gap === undefined ? {} : { gap: item.gap }),
  }));
  const itemIds = [...new Set(items.map((item) => item.itemId))];
  const record = {
    seq: nextSeq,
    createdAt: new Date().toISOString(),
    itemIds,
    items,
    screenshot: decoded ? decoded.meta : null,
  };
  const kept = [...history, record].slice(-evidenceLimit);
  const data = evidenceSidecar.parse({ schema: 1, id: snapshot.id, revision: snapshot.revision, evidence: kept });
  const screenshotTemp = decoded ? `${file}.${nextSeq}.${randomUUID()}.tmp` : null;
  const temp = `${file}.${randomUUID()}.tmp`;
  if (decoded && screenshotTemp) {
    await fs.writeFile(screenshotTemp, decoded.png, { flag: 'wx', mode: 0o600 });
  }
  await fs.writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  try {
    if (decoded && screenshotTemp) {
      await fs.rename(screenshotTemp, path.join(dir, `evidence-${nextSeq}.png`));
    }
    await fs.rename(temp, file);
    const retained = new Set(kept.filter((item) => item.screenshot).map((item) => item.seq));
    for (const name of await fs.readdir(dir)) {
      const match = /^evidence-(\d+)\.png$/.exec(name);
      if (match && !retained.has(Number(match[1]))) await fs.rm(path.join(dir, name), { force: true }).catch(() => undefined);
    }
  } finally {
    await fs.unlink(temp).catch(() => undefined);
    if (screenshotTemp) await fs.unlink(screenshotTemp).catch(() => undefined);
  }
  return record;
}

export async function appendProgress(
  store: string,
  snapshot: Snapshot,
  input: z.infer<typeof progressInput>,
  active: () => Promise<Snapshot | null>,
) {
  const parsed = progressInput.parse(input);
  const { id, status, message, itemIds = [], evidence } = parsed;
  if (snapshot.id !== id || !inScope(snapshot, itemIds)) throw new Error('Invalid progress scope');
  if (evidence && !inScope(snapshot, evidence.items.map((item) => item.itemId))) throw new Error('Invalid evidence scope');
  const file = await progressPath(store, snapshot);
  const lock = `${file}.lock`;
  const temp = `${file}.${randomUUID()}.tmp`;
  await acquireLock(lock);
  try {
    const history = await readProgress(store, snapshot);
    const update = { status, message, itemIds, createdAt: new Date().toISOString() };
    const progress = [...history, update].slice(-limit);
    const data = sidecar.parse({ schema: 1, id, revision: snapshot.revision, progress });
    await fs.writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    if ((await active())?.revision !== snapshot.revision) throw new Error('Unavailable snapshot');
    if (evidence) await appendEvidence(store, snapshot, evidence);
    await fs.rename(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => undefined);
    await fs.rm(lock, { recursive: true, force: true });
  }
}

export async function appendVerification(
  store: string,
  snapshot: Snapshot,
  input: z.infer<typeof verificationInput>,
  active: () => Promise<Snapshot | null>,
): Promise<z.infer<typeof storedVerification>> {
  const parsed = verificationInput.parse(input);
  if (!inScope(snapshot, parsed.itemIds)) throw new Error('Invalid verification scope');
  const dir = await snapshotDir(store, snapshot);
  const file = path.join(dir, 'verification.json');
  const lock = `${file}.lock`;
  const temp = `${file}.${randomUUID()}.tmp`;
  await acquireLock(lock);
  try {
    const history = await readVerifications(store, snapshot);
    const record = {
      itemIds: parsed.itemIds,
      verdict: parsed.verdict,
      ...(parsed.note === undefined ? {} : { note: parsed.note }),
      createdAt: new Date().toISOString(),
    };
    const verifications = [...history, record].slice(-verificationLimit);
    const data = verificationSidecar.parse({ schema: 1, id: snapshot.id, revision: snapshot.revision, verifications });
    await fs.writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    if ((await active())?.revision !== snapshot.revision) throw new Error('Unavailable snapshot');
    await fs.rename(temp, file);
    return record;
  } finally {
    await fs.unlink(temp).catch(() => undefined);
    await fs.rm(lock, { recursive: true, force: true });
  }
}
