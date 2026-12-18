import { useEffect, useRef, useState } from 'react';
import { brief, scope, type Board } from './model.ts';
import { exportPNG } from './scene.ts';
import { writeBrief } from './studio.ts';
import { blobToDataUrl, createHandoff } from './Handoff.tsx';
import { safeExternalUrl, safeReceiptUrl } from './DirectDelivery.tsx';
import { rememberScope } from './boardProgress.ts';

const intent = 'plan only — propose an approach for the scoped work; do not implement it';
const endpoint = '/__spoke/direct';

async function direct(action: 'connect' | 'send', id?: string) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Spoke-Handoff': '1' },
    body: JSON.stringify({ action, destination: 't3', ...(id ? { id, approved: true, implement: false } : {}) }),
  });
  if (!response.ok) throw new Error('Connection failed');
  return response.json();
}

type Props = {
  boardId: string;
  title: string;
  board: Board;
  selected: string[];
  engine: 'local' | 'nexus' | 'gemini';
  busy: boolean;
  setBusy: (busy: boolean) => void;
};

export default function T3Launch({ boardId, title, board, selected, engine, busy, setBusy }: Props) {
  const [snapshot] = useState(() => scope(board, selected));
  const [prompt, setPrompt] = useState<string | null>(null);
  const [image, setImage] = useState('');
  const [target, setTarget] = useState('');
  const [message, setMessage] = useState('Checking T3 Code...');
  const [auth, setAuth] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [publishedId, setPublishedId] = useState('');
  const sent = useRef(false);
  const branch = selected.some(id => board.items.some(item => item.id === id));
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function prepare() {
      if (!snapshot.items.length || (selected.length && !branch)) {
        setMessage('Select accepted or open objects, or clear the selection to use the board.');
        return;
      }
      const response = await fetch(`${endpoint}?destination=t3`, { signal });
      if (!response.ok) throw new Error();
      const info = await response.json();
      if (!info.configured) {
        setMessage('T3 Code is not connected. Set SPOKE_T3_MCP_URL on the Spoke server and restart it. Nothing was sent.');
        return;
      }
      setTarget(`${info.endpoint} / ${info.project || 'New scratch workspace'}`);
      const png = await blobToDataUrl(await exportPNG(snapshot));
      if (signal.aborted) return;
      setImage(png);
      const context = !branch && snapshot.items.length === board.items.length ? { ...snapshot, insight: board.insight } : snapshot;
      const local = brief(snapshot, title, intent, branch ? selected : []);
      setMessage('Preparing the first message...');
      const text = engine === 'local' ? local : await writeBrief({ board: context, title, intent, destination: 't3', engine }, signal).catch(() => '');
      if (signal.aborted) return;
      setPrompt(text || local);
      setMessage(`${text ? '' : 'AI unavailable. Using local notes. '}Publish this snapshot locally and send the message and image to a new T3 Code planning thread. Edits require approval.`);
    }
    void prepare().catch(() => { if (!signal.aborted) setMessage('Could not prepare this board. Nothing was sent.'); });
    return () => controller.abort();
  }, [snapshot, board, title, selected, branch, engine]);

  async function launch() {
    if (busy || sent.current || !prompt?.trim()) return;
    setBusy(true);
    setAuth(null);
    try {
      setMessage('Connecting to T3 Code...');
      const connection = await direct('connect');
      if (connection.status !== 'ready') {
        if (connection.status === 'authorize') setAuth(safeExternalUrl(connection.url));
        setMessage(connection.message || 'T3 Code is not ready.');
        return;
      }
      const published = await createHandoff({
        title, intent, destination: 't3', destinationLabel: 'T3 Code', brief: prompt,
        scope: branch ? 'selection' : 'all', itemIds: snapshot.items.map(item => item.id),
        edgeIds: snapshot.edges.map(edge => edge.id), image: { base64: image.split(',')[1] },
      });
      sent.current = true;
      await rememberScope(boardId, published.id, snapshot);
      setPublishedId(published.id);
      setMessage('Starting the planning thread...');
      const result = await direct('send', published.id);
      setMessage(result.message || 'Check T3 Code for the thread status.');
      if (result.status === 'accepted') setReceipt(safeReceiptUrl(result.link));
    } catch {
      setMessage(sent.current ? 'Launch unconfirmed. Check T3 Code before retrying.' : 'Could not connect or publish. No launch was requested.');
    } finally {
      setBusy(false);
    }
  }
  return <div className="launch">
    {target && <strong>{target}</strong>}
    {target && <div className="launch-scope">{branch ? 'Selected branch' : 'Board'} · {snapshot.items.length} included · Planning only</div>}
    {image && <img src={image} alt="Board scope for T3 Code" />}
    {prompt !== null && <textarea aria-label="First agent message" value={prompt} disabled={busy || sent.current} onChange={e => setPrompt(e.target.value)} />}
    <p role="status">{message}</p>
    {publishedId && <div className="launch-scope">Published locally: <code>{publishedId}</code>. Open handoff review to manage or revoke this snapshot.</div>}
    {auth && <a href={auth} target="_blank" rel="noreferrer">Authorize T3 Code</a>}
    {receipt && <a href={receipt} target="_blank" rel="noreferrer">Open thread</a>}
    {image && !sent.current && <button className="btn btn-primary" disabled={!prompt?.trim() || busy} onClick={launch}>Publish and start agent</button>}
  </div>;
}
