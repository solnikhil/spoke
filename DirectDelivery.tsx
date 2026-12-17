import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CheckCircle2,
  ExternalLink,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
} from 'lucide-react';

const DIRECT_URL = '/__spoke/direct';
const T3_IMPLEMENT_PROMPT = 'implement the scoped work; do not add anything outside this snapshot';
const DIRECT_HEADERS = {
  'Content-Type': 'application/json',
  Accept: 'application/json',
  'X-Spoke-Handoff': '1',
};

export type DirectHandoff = {
  id: string;
  title: string;
  intent: string;
};

type DirectDeliveryProps = {
  destination: string;
  destinationLabel: string;
  handoff: DirectHandoff | null;
  blockedReason: string | null;
  taskId: string;
  taskLabel: string;
  taskPrompt: string;
  onSendingChange?: (sending: boolean) => void;
};

type DirectInfo =
  | { status: 'loading' }
  | { status: 'ready'; configured: boolean; endpoint: string | null; project: string | null }
  | { status: 'error'; message: string };

type ConnectState =
  | { status: 'idle' }
  | { status: 'connecting' }
  | { status: 'ready'; message: string | null }
  | { status: 'authorize'; url: string | null; message: string | null }
  | { status: 'unavailable'; message: string | null }
  | { status: 'error'; message: string };

type SendOutcome = 'accepted' | 'failed' | 'unknown';

type SendState =
  | { status: 'idle' }
  | { status: 'sending'; key: string }
  | {
      status: 'done';
      key: string;
      outcome: SendOutcome;
      message: string;
      link: string | null;
      id: string;
      destination: string;
      endpoint: string | null;
      project: string | null;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

export function safeExternalUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

export function safeReceiptUrl(value: string | null | undefined): string | null {
  const external = safeExternalUrl(value);
  if (external) return external;
  if (!value) return null;
  if (!/^t3-thread:\/\/v2\//i.test(value)) return null;
  if (/[\s\\]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 't3-thread:' || url.hostname !== 'v2' || url.username || url.password || url.port) return null;
  if (url.search || url.hash) return null;
  const path = url.pathname;
  if (!path.startsWith('/') || path.length < 2 || path.includes('//') || path.includes('..')) return null;
  const segments = path.slice(1).split('/');
  if (!segments.every((segment) => /^[A-Za-z0-9._~-]+$/.test(segment))) return null;
  return `t3-thread://v2/${segments.join('/')}`;
}

async function readErrorMessage(response: Response): Promise<string> {
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.toLowerCase().includes('application/json')) {
    try {
      const data: unknown = await response.json();
      if (isRecord(data) && isRecord(data.error) && typeof data.error.message === 'string') return data.error.message;
      if (isRecord(data) && typeof data.message === 'string' && data.message.trim().length > 0) return data.message.trim();
    } catch {
      return `The local service returned an unexpected response (${response.status}).`;
    }
  }
  if (response.status === 404 || response.status === 405) {
    return 'The local direct-send service is not active. Open Spoke through Vite dev or preview.';
  }
  return `The local service returned an unexpected response (${response.status}).`;
}

export default function DirectDelivery({
  destination,
  destinationLabel,
  handoff,
  blockedReason,
  taskId,
  taskLabel,
  taskPrompt,
  onSendingChange,
}: DirectDeliveryProps) {
  const baseId = useId();
  const supported = destination === 't3' || destination === 'other';
  const envVar = destination === 't3' ? 'SPOKE_T3_MCP_URL' : 'SPOKE_MCP_URL';

  const [info, setInfo] = useState<DirectInfo>({ status: 'loading' });
  const [infoNonce, setInfoNonce] = useState(0);
  const [connect, setConnect] = useState<ConnectState>({ status: 'idle' });
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deliveries, setDeliveries] = useState<Record<string, SendState>>({});
  const send = handoff ? deliveries[`${destination}:${handoff.id}`] ?? { status: 'idle' as const } : { status: 'idle' as const };
  const setSend = (next: Exclude<SendState, { status: 'idle' }>) =>
    setDeliveries(previous => ({ ...previous, [next.key]: next }));
  const abortRef = useRef<AbortController | null>(null);
  const connectAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!supported) return;
    let alive = true;
    setInfo({ status: 'loading' });
    fetch(`${DIRECT_URL}?destination=${encodeURIComponent(destination)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readErrorMessage(response));
        const data: unknown = await response.json().catch(() => null);
        if (!isRecord(data) || typeof data.configured !== 'boolean') {
          throw new Error('The local service returned an unexpected response.');
        }
        return {
          configured: data.configured,
          endpoint: nonEmpty(data.endpoint),
          project: nonEmpty(data.project),
        };
      })
      .then((result) => {
        if (alive) setInfo({ status: 'ready', ...result });
      })
      .catch((error: unknown) => {
        if (!alive) return;
        setInfo({
          status: 'error',
          message: error instanceof Error ? error.message : 'The local direct-send service did not answer.',
        });
      });
    return () => {
      alive = false;
    };
  }, [destination, supported, infoNonce]);

  useEffect(() => {
    connectAbortRef.current?.abort();
    abortRef.current?.abort();
    setConnect({ status: 'idle' });
    setConfirmOpen(false);
  }, [destination]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      connectAbortRef.current?.abort();
    };
  }, []);

  const activeHandoff = handoff;

  useEffect(() => {
    setConfirmOpen(false);
  }, [activeHandoff?.id, blockedReason]);

  const handleConnect = useCallback(async () => {
    if (!supported) return;
    connectAbortRef.current?.abort();
    const controller = new AbortController();
    connectAbortRef.current = controller;
    setConfirmOpen(false);
    setConnect({ status: 'connecting' });
    try {
      const response = await fetch(DIRECT_URL, {
        method: 'POST',
        headers: DIRECT_HEADERS,
        body: JSON.stringify({ action: 'connect', destination }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(await readErrorMessage(response));
      const data: unknown = await response.json().catch(() => null);
      if (!isRecord(data) || (data.status !== 'ready' && data.status !== 'authorize' && data.status !== 'unavailable')) {
        throw new Error('The local service returned an unexpected response.');
      }
      const message = nonEmpty(data.message);
      if (data.status === 'ready') {
        setConnect({ status: 'ready', message });
        return;
      }
      if (data.status === 'unavailable') {
        setConnect({ status: 'unavailable', message });
        return;
      }
      const rawUrl = nonEmpty(data.url);
      const url = safeExternalUrl(rawUrl);
      setConnect({
        status: 'authorize',
        url,
        message:
          rawUrl !== null && url === null
            ? 'The service returned an authorization link with an unsupported protocol, so Spoke will not open it.'
            : message,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setConnect({
        status: 'error',
        message: error instanceof Error ? error.message : 'Could not reach the local direct-send service.',
      });
    } finally {
      if (connectAbortRef.current === controller) connectAbortRef.current = null;
    }
  }, [destination, supported]);

  const infoReady = info.status === 'ready';
  const configured = infoReady && info.configured;
  const endpoint = infoReady ? info.endpoint : null;
  const project = infoReady ? info.project : null;
  const connected = connect.status === 'ready';
  const sending = send.status === 'sending';
  const settled = send.status === 'done' ? send : null;
  const sendKey = activeHandoff ? `${destination}:${activeHandoff.id}` : null;
  const alreadySettled =
    settled !== null && sendKey !== null && settled.key === sendKey && (settled.outcome === 'accepted' || settled.outcome === 'unknown');
  const canSend = supported && configured && connected && activeHandoff !== null && blockedReason === null && !sending && !alreadySettled;
  const publishedTask = activeHandoff?.intent ?? taskPrompt;
  const t3Implement = destination === 't3' && taskId === 'implement' && publishedTask === T3_IMPLEMENT_PROMPT;

  const modeLabel = destination === 't3' ? (t3Implement ? 'Implement' : 'Plan') : taskLabel;
  const modeDetail =
    destination === 't3'
      ? t3Implement
        ? 'T3 runs the Implement task: build the scoped work and nothing outside this snapshot.'
        : `T3 runs in Plan mode for the “${taskLabel}” task: propose an approach without implementing.`
      : `The destination receives the “${taskLabel}” task exactly as published.`;
  const permissionLabel = 'Approval required';
  const permissionDetail = 'The destination must ask for your approval before changing files or running commands.';
  const projectLabel = project ?? (destination === 't3' ? 'New scratch workspace' : 'Not reported by the local service');

  function handleCancelSend() {
    abortRef.current?.abort();
  }

  async function handleSend() {
    if (!canSend || !activeHandoff) return;
    const id = activeHandoff.id;
    const key = `${destination}:${id}`;
    const base = { key, id, destination, endpoint, project };
    const controller = new AbortController();
    abortRef.current = controller;
    setConfirmOpen(false);
    setSend({ status: 'sending', key });
    onSendingChange?.(true);
    try {
      const response = await fetch(DIRECT_URL, {
        method: 'POST',
        headers: DIRECT_HEADERS,
        body: JSON.stringify({ action: 'send', destination, id, approved: true, implement: taskId === 'implement' }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const message = await readErrorMessage(response);
        setSend({
          ...base,
          status: 'done',
          outcome: response.status >= 500 ? 'unknown' : 'failed',
          message,
          link: null,
        });
        return;
      }
      const data: unknown = await response.json().catch(() => null);
      if (!isRecord(data) || (data.status !== 'accepted' && data.status !== 'failed' && data.status !== 'unknown')) {
        setSend({
          ...base,
          status: 'done',
          outcome: 'unknown',
          message:
            'The local service returned an unexpected response. The request may have been dispatched, so check the destination before sending again.',
          link: null,
        });
        return;
      }
      const message =
        nonEmpty(data.message) ??
        (data.status === 'accepted'
          ? 'The destination accepted the snapshot.'
          : data.status === 'failed'
            ? 'The destination did not accept the snapshot.'
            : 'Spoke could not confirm whether the destination received the snapshot.');
      const rawLink = nonEmpty(data.link);
      const link = safeReceiptUrl(rawLink);
      const linkNote = rawLink !== null && link === null ? ' The service returned a link with an unsupported protocol, so it is not shown.' : '';
      setSend({ ...base, status: 'done', outcome: data.status, message: `${message}${linkNote}`, link });
    } catch (error) {
      if (controller.signal.aborted) {
        setSend({
          ...base,
          status: 'done',
          outcome: 'unknown',
          message:
            'Send cancelled in Spoke. The request may already have been dispatched, so check the destination before sending again.',
          link: null,
        });
      } else {
        setSend({
          ...base,
          status: 'done',
          outcome: 'unknown',
          message: 'Spoke could not confirm whether the request reached the destination. Check the destination before sending again.',
          link: null,
        });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      onSendingChange?.(false);
    }
  }

  const connectBusy = connect.status === 'connecting';

  return (
    <section className="sp-hf-panel sp-hf-direct" aria-labelledby={`${baseId}-heading`}>
      <div className="sp-hf-panel-head">
        <div>
          <p className="sp-hf-eyebrow">Direct send</p>
          <h2 id={`${baseId}-heading`}>Send a published snapshot</h2>
        </div>
        <span className="sp-hf-muted-note sp-hf-readonly-note">
          <Lock size={12} />
          Optional · explicit
        </span>
      </div>
      <div className="sp-hf-panel-body">
        {!supported ? (
          <p className="sp-hf-direct-note">
            <Info size={14} />
            <span>
              Direct send is available for T3 Code and Other. {destinationLabel} retrieves published snapshots through the read-only MCP server above.
            </span>
          </p>
        ) : (
          <>
            <p className="sp-hf-hint sp-hf-direct-intro">
              Publishing sends nothing by itself. Direct send delivers only the published, unrevoked snapshot — and only after you connect and confirm.
            </p>

            {info.status === 'loading' && (
              <div className="sp-hf-service" data-state="loading" role="status">
                <Loader2 size={15} className="sp-hf-spin" />
                <span>Checking direct-send setup for {destinationLabel}…</span>
              </div>
            )}

            {info.status === 'error' && (
              <div className="sp-hf-service" data-state="error" role="alert">
                <AlertCircle size={15} />
                <div>
                  <strong>Direct-send setup could not be checked</strong>
                  <span>{info.message}</span>
                </div>
                <button
                  type="button"
                  className="sp-hf-btn sp-hf-btn-sm"
                  onClick={() => {
                    setConnect({ status: 'idle' });
                    setInfoNonce((value) => value + 1);
                  }}
                >
                  <RefreshCw size={14} />
                  Retry
                </button>
              </div>
            )}

            {infoReady && !info.configured && (
              <div className="sp-hf-direct-setup" role="status">
                <strong>Direct send to {destinationLabel} is not configured</strong>
                <p>
                  Set <code>{envVar}</code> in the environment that runs Spoke&apos;s local service, then restart Spoke and check again. Read-only MCP
                  retrieval above works without it.
                </p>
                <button
                  type="button"
                  className="sp-hf-btn sp-hf-btn-sm"
                  onClick={() => {
                    setConnect({ status: 'idle' });
                    setInfoNonce((value) => value + 1);
                  }}
                >
                  <RefreshCw size={14} />
                  Check again
                </button>
              </div>
            )}

            {configured && (
              <>
                <dl className="sp-hf-direct-facts" aria-label="Direct-send target">
                  <div>
                    <dt>Endpoint</dt>
                    <dd>{endpoint ?? 'Not reported by the local service'}</dd>
                  </div>
                  <div>
                    <dt>Project / scratch</dt>
                    <dd>{projectLabel}</dd>
                  </div>
                </dl>

                <div className="sp-hf-direct-connect" data-state={connect.status}>
                  <div className="sp-hf-direct-connect-text" role="status" aria-live="polite">
                    {connect.status === 'idle' && <span>Not connected yet. Connect to check whether {destinationLabel} is ready to receive.</span>}
                    {connect.status === 'connecting' && (
                      <>
                        <Loader2 size={14} className="sp-hf-spin" />
                        <span>Contacting {destinationLabel}…</span>
                      </>
                    )}
                    {connect.status === 'ready' && (
                      <>
                        <CheckCircle2 size={14} />
                        <span>{connect.message ?? `Connected. ${destinationLabel} is ready to receive this snapshot.`}</span>
                      </>
                    )}
                    {connect.status === 'authorize' && (
                      <>
                        <ShieldCheck size={14} />
                        <span>
                          {connect.message ??
                            `Authorization is required before ${destinationLabel} can receive snapshots. Open the link, finish authorizing, then recheck the connection.`}
                        </span>
                      </>
                    )}
                    {connect.status === 'unavailable' && (
                      <>
                        <AlertCircle size={14} />
                        <span>{connect.message ?? `${destinationLabel} reported that it is unavailable right now.`}</span>
                      </>
                    )}
                    {connect.status === 'error' && (
                      <>
                        <AlertCircle size={14} />
                        <span>{connect.message}</span>
                      </>
                    )}
                  </div>
                  {connect.status === 'authorize' && connect.url && (
                    <a className="sp-hf-btn sp-hf-btn-sm sp-hf-direct-auth" href={connect.url} target="_blank" rel="noopener noreferrer">
                      <ExternalLink size={14} />
                      Open authorization page
                    </a>
                  )}
                  <button
                    type="button"
                    className="sp-hf-btn sp-hf-btn-sm"
                    onClick={() => void handleConnect()}
                    disabled={connectBusy || sending}
                  >
                    {connectBusy ? (
                      <Loader2 size={14} className="sp-hf-spin" />
                    ) : connect.status === 'idle' ? (
                      <Server size={14} />
                    ) : (
                      <RefreshCw size={14} />
                    )}
                    {connect.status === 'idle' ? 'Connect' : connect.status === 'authorize' ? 'Recheck connection' : 'Recheck'}
                  </button>
                </div>

                {settled && (
                  <div className="sp-hf-direct-result" data-state={settled.outcome} role="status" aria-live="polite">
                    {settled.outcome === 'accepted' ? (
                      <CheckCircle2 size={18} />
                    ) : settled.outcome === 'failed' ? (
                      <AlertCircle size={18} />
                    ) : (
                      <AlertCircle size={18} />
                    )}
                    <div>
                      <strong>
                        {settled.outcome === 'accepted'
                          ? 'Sent · accepted by destination'
                          : settled.outcome === 'failed'
                            ? 'Send failed'
                            : 'Send outcome unknown'}
                      </strong>
                      <p>{settled.message}</p>
                      {settled.link && (
                        <a href={settled.link} target="_blank" rel="noopener noreferrer">
                          <ExternalLink size={13} />
                          Open in {settled.destination === 't3' ? 'T3 Code' : settled.destination === 'other' ? 'Other' : destinationLabel}
                        </a>
                      )}
                      <span className="sp-hf-direct-result-meta">
                        Snapshot <code>{settled.id}</code> · {settled.endpoint ?? 'endpoint not reported'}
                        {settled.project ? ` · ${settled.project}` : settled.destination === 't3' ? ' · New scratch workspace' : ''}
                      </span>
                    </div>
                  </div>
                )}

                {sending ? (
                  <div className="sp-hf-direct-sending" role="status" aria-live="polite">
                    <span>
                      <Loader2 size={14} className="sp-hf-spin" />
                      Sending snapshot {activeHandoff?.id ?? ''} to {destinationLabel}…
                    </span>
                    <button type="button" className="sp-hf-btn sp-hf-btn-sm sp-hf-btn-quiet-danger" onClick={handleCancelSend}>
                      <Ban size={14} />
                      Cancel send
                    </button>
                  </div>
                ) : blockedReason !== null ? (
                  <p className="sp-hf-hint">{blockedReason}</p>
                ) : activeHandoff === null ? null : settled !== null && alreadySettled ? (
                  <p className="sp-hf-hint">
                    {settled.outcome === 'accepted'
                      ? 'This snapshot was already sent to this destination. Publish a new snapshot to send again.'
                      : 'This snapshot may already have been dispatched, so Spoke will not send it again. Check the destination before publishing a new snapshot.'}
                  </p>
                ) : confirmOpen ? (
                  <div className="sp-hf-direct-confirm" role="group" aria-labelledby={`${baseId}-confirm`}>
                    <h3 id={`${baseId}-confirm`}>Confirm direct send</h3>
                    <p className="sp-hf-direct-confirm-lead">
                      This sends the snapshot below to {destinationLabel} now. It is a separate action from publishing.
                    </p>
                    <dl className="sp-hf-direct-facts" aria-label="Direct-send confirmation">
                      <div>
                        <dt>Destination</dt>
                        <dd>{destinationLabel}</dd>
                      </div>
                      <div>
                        <dt>Snapshot</dt>
                        <dd>
                          {activeHandoff.title} · <code>{activeHandoff.id}</code>
                        </dd>
                      </div>
                      <div>
                        <dt>Endpoint</dt>
                        <dd>{endpoint ?? 'Not reported by the local service'}</dd>
                      </div>
                      <div>
                        <dt>Project / scratch</dt>
                        <dd>{projectLabel}</dd>
                      </div>
                      <div>
                        <dt>Task mode</dt>
                        <dd>{modeLabel}</dd>
                      </div>
                      <div>
                        <dt>Permissions</dt>
                        <dd>{permissionLabel}</dd>
                      </div>
                    </dl>
                    <p className="sp-hf-direct-detail">
                      <strong>Task mode:</strong> {modeDetail}
                    </p>
                    <p className="sp-hf-direct-detail">
                      <strong>Permissions:</strong> {permissionLabel} — {permissionDetail}
                    </p>
                    {publishedTask.length > 0 && (
                      <p className="sp-hf-direct-prompt">
                        <span>Task sent exactly as published</span>
                        <code>{publishedTask}</code>
                      </p>
                    )}
                    <div className="sp-hf-direct-actions">
                      <button
                        type="button"
                        className="sp-hf-btn sp-hf-btn-sm sp-hf-btn-primary"
                        onClick={() => void handleSend()}
                        disabled={!canSend}
                      >
                        <Send size={14} />
                        Confirm send to {destinationLabel}
                      </button>
                      <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={() => setConfirmOpen(false)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="sp-hf-direct-actions">
                    <button type="button" className="sp-hf-btn sp-hf-btn-sm" onClick={() => setConfirmOpen(true)} disabled={!canSend}>
                      <Send size={14} />
                      Send to {destinationLabel}…
                    </button>
                    {!connected && <span className="sp-hf-hint sp-hf-direct-inline-hint">Connect to {destinationLabel} first.</span>}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
