import { useEffect, useState } from 'react';
import type { Board, Item } from './model.ts';

export const states = { started: 'Started', in_progress: 'In progress', blocked: 'Blocked', completed: 'Completed', failed: 'Failed' };
export type Report = { status: keyof typeof states; message: string; createdAt: string; itemIds: string[] };

export const testOutcomes = { passed: 'Passed', failed: 'Failed', skipped: 'Skipped' };
export type TestOutcome = keyof typeof testOutcomes;
export type EvidenceTest = { name: string; outcome: TestOutcome };
export type EvidenceItem = { itemId: string; gitRefs: string[]; changedFiles: string[]; tests: EvidenceTest[]; gap?: string };
export type EvidenceScreenshot = { mimeType: 'image/png'; bytes: number; width: number; height: number; sha256: string };
export type EvidenceEntry = { seq: number; createdAt: string; itemIds: string[]; items: EvidenceItem[]; screenshot: EvidenceScreenshot | null };
export type Verdict = 'verified' | 'rejected';
export type Verification = { itemIds: string[]; verdict: Verdict; note?: string; createdAt: string };
export type EvidenceBundle = { scope: string[]; evidence: EvidenceEntry[]; verifications: Verification[] };

async function fingerprint(item: Item) {
  const bytes = new TextEncoder().encode(JSON.stringify([item.id, item.text, item.kind, item.status, item.visual, item.imageId]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function rememberScope(boardId: string, snapshot: string, board: Board) {
  try {
    localStorage.setItem(`spoke.snapshot.${snapshot}`, boardId);
    const items = await Promise.all(board.items.map(async item => [item.id, await fingerprint(item)]));
    localStorage.setItem(`spoke.progress.${boardId}`, JSON.stringify({ snapshot, items }));
  } catch {}
}

export async function readReports(snapshot: string, signal: AbortSignal): Promise<Report[]> {
  const response = await fetch(`/__spoke/handoffs/${encodeURIComponent(snapshot)}/progress`, {
    cache: 'no-store', signal, headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error();
  const data = await response.json();
  if (data.id !== snapshot || !Array.isArray(data.progress) || !data.progress.every((entry: Report) =>
    entry && Object.hasOwn(states, entry.status) && typeof entry.message === 'string' &&
    Array.isArray(entry.itemIds) && entry.itemIds.every(id => typeof id === 'string') && Number.isFinite(Date.parse(entry.createdAt)))) throw new Error();
  return data.progress.slice(-50).reverse();
}

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string');
const isLine = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;

function isEvidenceItem(value: unknown): value is EvidenceItem {
  if (!value || typeof value !== 'object') return false;
  const item = value as Record<string, unknown>;
  return isLine(item.itemId, 200) && isStrings(item.gitRefs) && isStrings(item.changedFiles) &&
    Array.isArray(item.tests) && item.tests.every((test: EvidenceTest) =>
      test && typeof test === 'object' && isLine(test.name, 200) && Object.hasOwn(testOutcomes, test.outcome)) &&
    (item.gap === undefined || isLine(item.gap, 300));
}

function isEvidenceEntry(value: unknown): value is EvidenceEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  const shot = entry.screenshot as EvidenceScreenshot | null | undefined;
  return Number.isInteger(entry.seq) && Number(entry.seq) > 0 && typeof entry.createdAt === 'string' && Number.isFinite(Date.parse(entry.createdAt)) &&
    isStrings(entry.itemIds) && Array.isArray(entry.items) && entry.items.every(isEvidenceItem) &&
    (shot === null || (Boolean(shot) && typeof shot === 'object' && shot.mimeType === 'image/png' &&
      Number.isInteger(shot.bytes) && Number.isInteger(shot.width) && Number.isInteger(shot.height) && typeof shot.sha256 === 'string'));
}

function isVerification(value: unknown): value is Verification {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return isStrings(record.itemIds) && record.itemIds.length > 0 &&
    (record.verdict === 'verified' || record.verdict === 'rejected') &&
    (record.note === undefined || isLine(record.note, 300)) &&
    typeof record.createdAt === 'string' && Number.isFinite(Date.parse(record.createdAt));
}

export async function readEvidence(snapshot: string, signal: AbortSignal): Promise<EvidenceBundle> {
  const response = await fetch(`/__spoke/handoffs/${encodeURIComponent(snapshot)}/evidence`, {
    cache: 'no-store', signal, headers: { Accept: 'application/json' },
  });
  if (!response.ok) throw new Error();
  const data = await response.json();
  if (data.id !== snapshot || !isStrings(data.scope) || !Array.isArray(data.evidence) || !data.evidence.every(isEvidenceEntry) ||
    !Array.isArray(data.verifications) || !data.verifications.every(isVerification)) throw new Error();
  return {
    scope: data.scope,
    evidence: data.evidence.slice(-25).reverse(),
    verifications: data.verifications.slice(-50).reverse(),
  };
}

export async function submitVerification(snapshot: string, itemIds: string[], verdict: Verdict, note?: string): Promise<void> {
  const body: { itemIds: string[]; verdict: Verdict; note?: string } = { itemIds, verdict };
  if (note?.trim()) body.note = note.trim();
  const response = await fetch(`/__spoke/handoffs/${encodeURIComponent(snapshot)}/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-Spoke-Handoff': '1' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error();
}

export function latestVerdict(verifications: Verification[], itemId: string): Verdict | undefined {
  return verifications.find(record => record.itemIds.includes(itemId))?.verdict;
}

export function useBoardProgress(boardId: string, board: Board, enabled: boolean) {
  const [badges, setBadges] = useState<Map<string, string>>();
  useEffect(() => {
    setBadges(undefined);
    if (!enabled) return;
    const controller = new AbortController();
    let timer: number;
    const load = async () => {
      try {
        const scope = JSON.parse(localStorage.getItem(`spoke.progress.${boardId}`) ?? 'null');
        if (!scope || !/^h_[a-f0-9]{32}$/.test(scope.snapshot)) return;
        const items = new Map(scope.items);
        const [reports, evidence] = await Promise.allSettled([
          readReports(scope.snapshot, controller.signal),
          readEvidence(scope.snapshot, controller.signal),
        ]);
        if (reports.status === 'rejected' && evidence.status === 'rejected') throw new Error();
        const updates = new Map<string, string>();
        const verifications = evidence.status === 'fulfilled' ? evidence.value.verifications : [];
        await Promise.all(board.items.filter(item => items.has(item.id)).map(async item => {
          const verdict = latestVerdict(verifications, item.id);
          if (verdict === 'verified') { updates.set(item.id, 'Verified by you'); return; }
          if (verdict === 'rejected') { updates.set(item.id, 'Flagged by you'); return; }
          const report = reports.status === 'fulfilled' ? reports.value.find(entry => entry.itemIds.includes(item.id)) : undefined;
          if (!report) return;
          const changed = await fingerprint(item) !== items.get(item.id);
          updates.set(item.id, changed ? 'Changed since handoff' : `Agent: ${states[report.status]}`);
        }));
        if (!controller.signal.aborted) setBadges(updates);
      } catch {
        if (!controller.signal.aborted) setBadges(undefined);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(load, 15000);
    };
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [boardId, board, enabled]);
  return badges;
}
