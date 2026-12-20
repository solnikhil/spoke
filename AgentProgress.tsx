import { useEffect, useState } from 'react';
import type { Board } from './model.ts';

import {
  states,
  testOutcomes,
  readReports,
  readEvidence,
  submitVerification,
  type Report,
  type EvidenceBundle,
  type Verdict,
} from './boardProgress.ts';

export function AgentProgress({ snapshot, boardId, board, focusItem }: {
  snapshot: string;
  boardId: string;
  board: Board;
  focusItem: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reports, setReports] = useState<Report[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [bundle, setBundle] = useState<EvidenceBundle | null>(null);
  const [evidenceFailed, setEvidenceFailed] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        const data = await readReports(snapshot, controller.signal);
        if (controller.signal.aborted) return;
        setReports(data);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
      try {
        const data = await readEvidence(snapshot, controller.signal);
        if (controller.signal.aborted) return;
        setBundle(data);
        setEvidenceFailed(false);
      } catch {
        if (!controller.signal.aborted) setEvidenceFailed(true);
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, 10000);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [open, snapshot, refreshKey]);
  const verify = async (itemId: string, verdict: Verdict) => {
    setPending(itemId);
    setVerifyError(false);
    try {
      await submitVerification(snapshot, [itemId], verdict);
      setRefreshKey(key => key + 1);
    } catch {
      setVerifyError(true);
    } finally {
      setPending(null);
    }
  };
  let linked = false;
  try { linked = localStorage.getItem(`spoke.snapshot.${snapshot}`) === boardId; } catch {}
  const boardItem = (id: string) => (linked ? board.items.find(item => item.id === id) : undefined);
  const scope = bundle?.scope ?? [];
  const covered = new Set(bundle?.evidence.flatMap(entry => entry.items.map(item => item.itemId)) ?? []);
  const unreported = scope.filter(id => !covered.has(id));
  return <details className="agent-updates" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Agent progress{reports?.length && !failed ? ` · ${states[reports[0].status]}` : ''}</summary>
    {failed ? <p>Progress unavailable. Check that the snapshot is still active.</p> : <>
      {!reports ? <p>Checking for updates...</p> : !reports.length ? <p>No reports yet.</p> :
        reports.map((report, index) => <article key={`${report.createdAt}-${index}`}>
          <strong>{states[report.status]}</strong> <time dateTime={report.createdAt}>{new Date(report.createdAt).toLocaleString()}</time>
          <p>{report.message}</p>
          {report.itemIds.map(id => {
            const item = boardItem(id);
            return item ? <button type="button" key={id} className="sp-hf-btn sp-hf-btn-sm" onClick={() => focusItem(id)}>
              Find on board: {item.text.slice(0, 48)}
            </button> : <code key={id}>{id} </code>;
          })}
        </article>)}

      <section className="agent-evidence" aria-label="Implementation evidence">
        <h4>Implementation evidence</h4>
        <p className="agent-evidence-note">Reported by the agent. These are claims, not verification.</p>
        {evidenceFailed && !bundle ? <p>Evidence unavailable right now.</p> : null}
        {bundle ? <>
          {bundle.evidence.length === 0 ? <p>No implementation evidence reported yet.</p> : bundle.evidence.map(entry => <article key={entry.seq} className="agent-evidence-entry">
            <header><strong>Evidence #{entry.seq}</strong> <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time></header>
            {entry.items.map(item => {
              const itemOnBoard = boardItem(item.itemId);
              return <div key={item.itemId} className="agent-evidence-item" data-item-id={item.itemId}>
                <div className="agent-evidence-item-head">
                  <strong>{itemOnBoard ? itemOnBoard.text.slice(0, 60) : item.itemId}</strong>{' '}
                  {itemOnBoard ? <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={() => focusItem(item.itemId)}>
                    Find on board: {itemOnBoard.text.slice(0, 48)}
                  </button> : null}
                </div>
                {item.gitRefs.length > 0 ? <p className="agent-evidence-refs"><span>Git references: </span>
                  {item.gitRefs.map(ref => <code key={ref} title={ref} data-git-ref={ref}>{ref.slice(0, 12)}</code>)}
                </p> : null}
                {item.changedFiles.length > 0 ? <div className="agent-evidence-files"><span>Changed files:</span>
                  <ul>{item.changedFiles.map(file => <li key={file}><code>{file}</code></li>)}</ul>
                </div> : null}
                {item.tests.length > 0 ? <div className="agent-evidence-tests"><span>Test evidence:</span>
                  <ul>{item.tests.map((test, index) => <li key={`${test.name}-${index}`} data-outcome={test.outcome}>
                    <strong>{testOutcomes[test.outcome]}</strong> <code>{test.name}</code>
                  </li>)}</ul>
                </div> : null}
                {item.gap ? <p className="agent-evidence-gap"><strong>Reported gap:</strong> {item.gap}</p> : null}
              </div>;
            })}
            {entry.screenshot ? <figure className="agent-evidence-shot">
              <img
                src={`/__spoke/handoffs/${encodeURIComponent(snapshot)}/evidence/${entry.seq}/screenshot`}
                alt={`Screenshot returned by the agent for evidence ${entry.seq}`}
                width={entry.screenshot.width}
                height={entry.screenshot.height}
                loading="lazy"
                style={{ maxWidth: '100%', height: 'auto' }}
              />
              <figcaption>
                Screenshot returned by agent · {entry.screenshot.width}×{entry.screenshot.height} PNG · {Math.max(1, Math.round(entry.screenshot.bytes / 1024))} KB · a claim, not human verification
              </figcaption>
            </figure> : null}
          </article>)}
          {unreported.length > 0 ? <p className="agent-evidence-unreported">
            <strong>No evidence yet for {unreported.length} in-scope {unreported.length === 1 ? 'item' : 'items'}:</strong>{' '}
            {unreported.map(id => {
              const itemOnBoard = boardItem(id);
              return <code key={id} title={id}>{itemOnBoard ? itemOnBoard.text.slice(0, 40) : id}</code>;
            })}
          </p> : null}
        </> : null}
      </section>

      <section className="agent-verification" aria-label="Human verification">
        <h4>Human verification</h4>
        <p className="agent-verification-note">Agents can only report claims. Verifying is your action in Spoke; agent reports and evidence above never count as verification.</p>
        {verifyError ? <p role="alert">Verification not saved. Check that the snapshot is still active.</p> : null}
        {scope.length === 0 ? <p>No in-scope items to verify.</p> : <ul className="agent-verification-list">
          {scope.map(id => {
            const record = bundle?.verifications.find(entry => entry.itemIds.includes(id));
            const itemOnBoard = boardItem(id);
            const label = itemOnBoard ? itemOnBoard.text.slice(0, 60) : id;
            return <li key={id} data-verdict={record?.verdict ?? 'unverified'}>
              <span className="agent-verification-item">{label}</span>{' '}
              <span className="agent-verification-state">
                {record ? (record.verdict === 'verified' ? 'Verified by you' : 'Flagged by you') : 'Not verified'}
                {record ? ` · ${new Date(record.createdAt).toLocaleString()}` : ''}
              </span>
              {record?.note ? <span className="agent-verification-note-text"> — {record.note}</span> : null}{' '}
              <button type="button" className="sp-hf-btn sp-hf-btn-sm" disabled={pending !== null} onClick={() => void verify(id, 'verified')}>
                {pending === id ? 'Saving...' : 'Mark verified'}
              </button>
              <button type="button" className="sp-hf-btn sp-hf-btn-sm" disabled={pending !== null} onClick={() => void verify(id, 'rejected')}>
                Flag concern
              </button>
            </li>;
          })}
        </ul>}
      </section>
    </>}
  </details>;
}
