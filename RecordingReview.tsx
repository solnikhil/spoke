import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Pause, Play, Trash2 } from 'lucide-react';
import { readFrames, readRecordings, removeRecording, saved, type Frame, type Recording } from './boardRecorder.ts';
import './recording.css';

function time(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.${Math.floor(ms % 1000 / 100)}`;
}

async function download(session: Recording, frames: Frame[]) {
  const { strToU8, zipSync } = await import('fflate');
  const files: Record<string, Uint8Array> = {};
  const timeline = [];
  const sheet = document.createElement('main');
  for (const { image, ...frame } of frames) {
    const path = `frames/${String(frame.index).padStart(5, '0')}.${image.type === 'image/png' ? 'png' : 'webp'}`;
    files[path] = new Uint8Array(await image.arrayBuffer());
    timeline.push({ ...frame, image: path });
    const figure = document.createElement('figure');
    const photo = document.createElement('img');
    photo.src = path;
    photo.loading = 'lazy';
    const label = document.createElement('figcaption');
    label.textContent = `${time(frame.ms)} | ${frame.items} objects | ${frame.links} links\n${frame.events.map(e => `${time(e.ms)} ${e.kind} ${e.text ?? ''}`).join('\n') || frame.caption}`;
    figure.append(photo, label);
    sheet.append(figure);
  }
  files['timeline.json'] = strToU8(JSON.stringify({ version: 1, session, timeline }, null, 2));
  files['index.html'] = strToU8(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Spoke board recording</title><style>body{background:#edf0f5;font:16px/1.5 sans-serif;color:#15213b}main{margin:auto;max-width:1080px}figure{background:white;margin:18px 0;break-inside:avoid}img{width:100%}figcaption{padding:15px;white-space:pre-wrap;overflow-wrap:anywhere;border-top:1px solid #ddd}</style>${sheet.outerHTML}`);
  const data = zipSync(files, { level: 0 });
  const url = URL.createObjectURL(new Blob([new Uint8Array(data)], { type: 'application/zip' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `Spoke-test-${new Date(session.started).toISOString().replace(/[:.]/g, '-')}.zip`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function RecordingReview() {
  const [sessions, setSessions] = useState<Recording[]>([]);
  const [id, setId] = useState('');
  const [frames, setFrames] = useState<Frame[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [url, setUrl] = useState('');
  const session = sessions.find(run => run.id === id);
  const frame = frames[index];
  const flags = useMemo(() => frames.filter(row => row.events.some(event => event.kind === 'Flag')), [frames]);
  const firstCaption = useMemo(() => frames.flatMap(row => row.events).find(event => event.kind === 'Caption' || event.kind === 'Final'), [frames]);
  useEffect(() => {
    let active = true;
    saved().then(readRecordings).then(rows => {
      if (!active) return;
      setSessions(rows);
      setId(rows[0]?.id ?? '');
      setLoading(false);
    }).catch(() => setError('Cannot open recording storage.'));
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setPlaying(false);
    setConfirm(false);
    setFrames([]);
    if (id) readFrames(id).then(rows => {
      if (!active) return;
      setIndex(0);
      setFrames(rows);
    }).catch(() => setError('Cannot load recording.'));
    return () => { active = false; };
  }, [id]);
  useEffect(() => {
    if (!frame) return;
    const src = URL.createObjectURL(frame.image);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [frame]);
  useEffect(() => {
    if (!playing || !frame) return;
    const next = frames[index + 1];
    if (!next) return setPlaying(false);
    const timer = window.setTimeout(() => setIndex(index + 1), Math.max(80, next.ms - frame.ms));
    return () => clearTimeout(timer);
  }, [playing, frames, frame, index]);
  function seek(value: number) {
    setPlaying(false);
    setIndex(value);
  }
  async function action(remove: boolean) {
    if (!session || busy) return;
    setPlaying(false);
    setBusy(true);
    setError('');
    try {
      if (remove) {
        await removeRecording(id);
        const remaining = sessions.filter(run => run.id !== id);
        setSessions(remaining);
        setId(remaining[0]?.id ?? '');
      } else await download(session, frames);
    } catch {
      setError(remove ? 'Could not delete recording.' : 'Could not export recording.');
    } finally {
      setBusy(false);
    }
  }
  return <div className="replays">
    <h4>Session replays</h4>
    {error && <p role="alert">{error}</p>}
    {!session && !error && <p>{loading ? 'Loading recordings...' : 'No recordings yet. Turn on recording, close Settings and start speaking.'}</p>}
    {session && <>
      <select aria-label="Recorded session" disabled={busy} value={id} onChange={e => setId(e.target.value)}>
        {sessions.map(run => <option key={run.id} value={run.id}>{new Date(run.started).toLocaleString()} · {run.title}</option>)}
      </select>
      <p>{session.voice} · {session.engine} · {session.frames} frames · {(session.bytes / 1048576).toFixed(1)} MB · {session.end || 'Partial session'}</p>
      {frame && frame.id === id && <>
        <div className="replay-image">{url && <img src={url} alt="Recorded canvas" />}</div>
        <div className="replay-transport">
          <button aria-label="Previous frame" disabled={!index} onClick={() => seek(index - 1)}><ChevronLeft size={16}/></button>
          <button aria-label={playing ? 'Pause replay' : 'Play replay'} onClick={() => {
            if (index === frames.length - 1) setIndex(0);
            setPlaying(!playing);
          }}>{playing ? <Pause size={16}/> : <Play size={16}/>}</button>
          <button aria-label="Next frame" disabled={index === frames.length - 1} onClick={() => seek(index + 1)}><ChevronRight size={16}/></button>
          <input type="range" aria-label="Board timeline" min={0} max={frames.length - 1} value={index} onChange={e => seek(Number(e.target.value))}/>
          <output>{time(frame.ms)} / {time(session.duration)}</output>
        </div>
        <div className="replay-caption">
          <small>{frame.interim ? 'Live' : 'Last phrase'} · {frame.items} {frame.items === 1 ? 'object' : 'objects'} · {frame.links} {frame.links === 1 ? 'link' : 'links'}{frame.preview ? ' · Preview' : ''}{frame.busy ? ' · Processing' : ''}</small>
          <div>{frame.caption || 'Waiting for speech'}</div>
        </div>
        {flags.length > 0 && <div className="replay-flags">{flags.map(row => <button key={row.index} onClick={() => seek(row.index)}>Flag · {time(row.ms)}</button>)}</div>}
        <div className="replay-actions">
          <button className="btn btn-secondary" disabled={busy} onClick={() => void action(false)}><Download size={15}/> Export ZIP</button>
          {confirm ? <>
            <button disabled={busy} onClick={() => setConfirm(false)}>Cancel</button>
            <button className="replay-delete" disabled={busy} onClick={() => void action(true)}>Delete permanently</button>
          </> : <button aria-label="Delete recording" disabled={busy} onClick={() => setConfirm(true)}><Trash2 size={16}/></button>}
        </div>
        <p>Export includes the board images, captions and timing log. Only share it with someone you trust.</p>
        <h4>Speech and board events</h4>
        {firstCaption && <p>Mic request to first caption: {firstCaption.ms} ms. Times track caption arrival, not individual word onsets.</p>}
        <div className="replay-events">
          {frames.map(row => row.events.length > 0 && <button key={row.index} aria-current={index === row.index} onClick={() => seek(row.index)}>
            <time>{time(row.ms)}</time>
            <span>{row.events.map((event, i) => <span key={i}><strong>{event.kind}</strong> {event.text}</span>)}</span>
          </button>)}
        </div>
      </>}
    </>}
  </div>;
}
