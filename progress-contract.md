GET `${API_URL}/${encodeURIComponent(id)}/progress` (`/__spoke/handoffs/:id/progress`), same fetch options as fetchService. 200 `{ ok: true, id: string, progress: ProgressEntry[] }`, oldest first, last 50, empty before first update. Missing/revoked: 404.

`type ProgressEntry = { status: 'started' | 'in_progress' | 'blocked' | 'completed' | 'failed'; message: string; createdAt: string; itemIds: string[] }`

MCP `report_progress({ id, status, message, itemIds?, evidence? })` appends a local agent-reported update. Single-line plain text message 1–500 characters, no secrets. Optional itemIds must belong to this snapshot (up to 20 distinct IDs). Server assigns ISO createdAt. Never treat reports as verified work.

## Implementation evidence (agent-reported claims)

`report_progress` also accepts optional `evidence`, stored in a separate `evidence.json` sidecar plus `evidence-<seq>.png` files inside the snapshot folder. `progress.json` and the `/progress` response shape are unchanged; a call with evidence still appends its normal progress entry.

```ts
type EvidenceInput = {
  items: Array<{
    itemId: string;            // distinct, must belong to this snapshot; 1–20 entries
    gitRefs?: string[];        // full commit hashes only: 40 or 64 lowercase hex; ≤20 per item, ≤100 total
    changedFiles?: string[];   // repo-relative POSIX paths, no leading /, ~, drive letter, or . / .. segments; ≤50 per item, ≤100 total
    tests?: Array<{ name: string; outcome: 'passed' | 'failed' | 'skipped' }>; // ≤50 per item, ≤100 total
    gap?: string;              // one plain line, ≤300 chars: what is still missing for this item
  }>;
  screenshot?: { base64: string }; // one PNG (base64 or data:image/png;base64 URL), ≤8 MiB decoded, dimensions ≤8192, validated by signature + IHDR
};
```

Only MCP can append evidence. The server assigns `seq` (1, 2, …), `createdAt`, and the screenshot digest/size/dimensions; it never fetches URLs, reads repo paths, or runs commands named in evidence. Evidence is kept for the last 25 reports; screenshots of dropped entries are deleted. `evidence.json` is capped at 2 MiB and is validated against the snapshot id, revision, and item scope on every read.

GET `${API_URL}/${encodeURIComponent(id)}/evidence` (`/__spoke/handoffs/:id/evidence`). 200 `{ ok: true, id, scope: string[], evidence: EvidenceEntry[], verifications: Verification[] }` (oldest first, last 25 / last 50). Missing/revoked: 404.

```ts
type EvidenceEntry = { seq: number; createdAt: string; itemIds: string[]; items: EvidenceItem[]; screenshot: { mimeType: 'image/png'; bytes: number; width: number; height: number; sha256: string } | null }
type EvidenceItem = { itemId: string; gitRefs: string[]; changedFiles: string[]; tests: Array<{ name: string; outcome: 'passed' | 'failed' | 'skipped' }>; gap?: string }
```

GET `${API_URL}/${encodeURIComponent(id)}/evidence/${seq}/screenshot` returns the stored PNG (`image/png`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`) after checking size and sha256 against the evidence record; `HEAD` is allowed. Missing/revoked: 404. Integrity mismatch: 500 `evidence_integrity`, no bytes returned.

## Human verification (distinct from agent claims)

POST `${API_URL}/${encodeURIComponent(id)}/verify` with the same mutation guard as publish/revoke (loopback Host, same-origin `Origin`, `X-Spoke-Handoff: 1`, `Content-Type: application/json`) plus the browser-only session cookie (`spoke_human`, HttpOnly, SameSite=Strict, issued when the app shell loads and valid only for this server process). Body `{ itemIds: string[], verdict: 'verified' | 'rejected', note?: string }`: 1–20 distinct in-scope item IDs, optional one-line note ≤300 chars. 200 `{ ok: true, id, verification: { itemIds, verdict, note?, createdAt } }`. Invalid body or out-of-scope IDs: 400. Missing/revoked: 404. Non-POST: 405.

Verifications live in their own `verification.json` sidecar (last 50, ≤256 KiB, revision- and scope-checked). Only this human endpoint writes them; MCP has no tool that can verify or alter them, and agents can only report claims. Other local HTTP clients do not have the cookie, so they cannot verify through the API. This blocks HTTP forgery, not disk tampering: a local process with filesystem access could still edit the store, and one that deliberately fetches the app shell over loopback could obtain the cookie. The UI labels agent reports/evidence/screenshots as claims and shows verification state ("Verified by you" / "Flagged by you" / "Not verified") separately, including items in scope with no evidence yet. Board badges prefer the latest human verdict and otherwise fall back to agent-reported status.
