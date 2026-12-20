import { useEffect, useRef, useState } from 'react';
import { Bookmark, LayoutGrid, Search } from 'lucide-react';
import { bounds, paint } from './scene.ts';
import type { Board } from './model.ts';
import { loadImage } from './boardImages.ts';

type Version = { label: string; at: number; board: Board };
type Hit = { boardId: string; title: string; text: string; item?: string; turn?: string };

export function WorkspaceSearch({ boards, choose }: {
  boards: { id: string; title: string; board: Board; transcript: { text: string; id: string }[] }[];
  choose: (hit: Hit) => void;
}) {
  const [query, setQuery] = useState('');
  const key = query.trim().toLowerCase();
  const hits: Hit[] = [];
  for (const { id: boardId, title, board, transcript } of boards) {
    if (title.toLowerCase().includes(key)) hits.push({ boardId, title, text: title });
    if (!key) continue;
    for (const item of board.items) {
      const text = [item.text, ...item.visual?.lines ?? [], ...item.frames?.map(frame => frame.name) ?? []].join(' / ');
      if (text.toLowerCase().includes(key)) hits.push({ boardId, title, text, item: item.id });
    }
    for (const entry of transcript) {
      if (entry.text.toLowerCase().includes(key)) hits.push({ boardId, title, text: entry.text, turn: entry.id });
    }
  }
  return <div className="workspace-search">
    <input autoComplete="off" data-autofocus aria-label="Search workspace" placeholder="Boards, objects and transcripts"
      value={query} onChange={event => setQuery(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && hits[0] && !event.nativeEvent.isComposing) choose(hits[0]); }} />
    <small role="status">{hits.length > 80 ? `First 80 of ${hits.length} matches` : `${hits.length} results`}</small>
    {hits.slice(0, 80).map(hit => <button type="button" key={JSON.stringify([hit.boardId, hit.item, hit.turn])} onClick={() => choose(hit)}>
      <small>{hit.item ? 'Object' : hit.turn ? 'Transcript' : 'Board'} · {hit.title}</small>
      {hit.text}
    </button>)}
  </div>;
}

function Preview({ board }: { board: Board }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = ref.current!;
    const ctx = el.getContext('2d')!;
    let active = true;
    const rect = bounds(board.items);
    const scale = Math.min(3, 580 / Math.max(1, rect.w), 228 / Math.max(1, rect.h));
    void Promise.allSettled(board.items.flatMap(item => item.imageId ? [loadImage(item.imageId)] : [])).then(() => {
      if (!active) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, el.width, el.height);
      ctx.translate(el.width / 2, el.height / 2);
      ctx.scale(scale, scale);
      ctx.translate(-rect.x - rect.w / 2, -rect.y - rect.h / 2);
      paint(ctx, board);
    });
    return () => { active = false; };
  }, [board]);
  return <canvas ref={ref} width={620} height={268} aria-label="Saved version preview" />;
}

export function Versions({ versions, save, restore }: {
  versions: Version[]; save: (label: string) => void; restore: (version: Version) => void;
}) {
  const [name, setName] = useState('');
  return <div className="saved-versions">
    <form onSubmit={event => {
      event.preventDefault();
      if (name.trim()) { save(name.trim()); setName(''); }
    }}>
      <input aria-label="Version name" placeholder="Name this version" maxLength={60} value={name} onChange={event => setName(event.target.value)} />
      <button className="btn btn-secondary" disabled={!name.trim()}><Bookmark size={15}/> Save</button>
    </form>
    {versions.map(version => <details key={version.at}>
      <summary>{version.label}</summary>
      <Preview board={version.board} />
      <small>{new Date(version.at).toLocaleString()}</small>
      <button className="btn btn-secondary" onClick={() => restore(version)}>Restore version</button>
    </details>)}
  </div>;
}

export function Arrange({ board, selected, apply }: { board: Board; selected: string[]; apply: (next: Board) => void }) {
  const ids = new Set(selected);
  const items = board.items.filter(item => ids.has(item.id) && !item.binding);
  if (items.length < 2) return null;
  const options = ['Left', 'Center horizontally', 'Right', 'Top', 'Center vertically', 'Bottom', 'Space horizontally', 'Space vertically'];
  function arrange(index: number) {
    const axis = index < 3 || index === 6 ? 'x' : 'y';
    const size = axis === 'x' ? 'w' : 'h';
    const rect = bounds(items);
    let cursor = rect[axis];
    const gap = Math.max(0, (rect[size] - items.reduce((total, item) => total + item[size], 0)) / (items.length - 1));
    const positions = new Map<string, number>();
    for (const item of items.sort((a, b) => a[axis] - b[axis])) {
      positions.set(item.id, index >= 6 ? cursor : rect[axis] + (index % 3) * (rect[size] - item[size]) / 2);
      cursor += item[size] + gap;
    }
    apply({ ...board, items: board.items.map(item => positions.has(item.id) ? { ...item, [axis]: positions.get(item.id)! } : item) });
  }
  return <label className="ctx-icon-btn arrange-control" title="Align and distribute">
    <LayoutGrid size={16}/>
    <select value="" aria-label="Align and distribute" onChange={event => arrange(Number(event.target.value))}>
      <option disabled value="">Arrange selection</option>
      {options.map((label, i) => <option key={label} value={i} disabled={i >= 6 && items.length < 3}>{label}</option>)}
    </select>
  </label>;
}

export function Structure({ board, selected, apply, select }: {
  board: Board; selected: string[]; apply: (board: Board) => void; select: (ids: string[]) => void;
}) {
  const members = board.items.filter(item => selected.includes(item.id));
  const [name, setName] = useState('');
  const item = members.length === 1 ? members[0] : null;
  const itemId = item?.id ?? '';
  const linesText = item?.visual?.lines?.join('\n') ?? '';
  const [fields, setFields] = useState(linesText);
  const [edited, setEdited] = useState(false);
  const [synced, setSynced] = useState({ id: itemId, lines: linesText });
  if (synced.id !== itemId || synced.lines !== linesText) {
    const sameItem = synced.id === itemId;
    setSynced({ id: itemId, lines: linesText });
    if (!sameItem || !edited) {
      setFields(linesText);
      setEdited(false);
    }
  }
  const frames = new Map(members.flatMap(member => member.frames?.map(frame => [frame.id, frame] as const) ?? []));
  const ids = new Set(selected);
  for (const member of board.items) if (member.frames?.some(frame => frames.has(frame.id))) ids.add(member.id);
  const lineItems = fields.split('\n').map(field => field.trim()).filter(Boolean);
  return <div className="workspace-search">
    {item?.visual && ['screen', 'table', 'terminal', 'database'].includes(item.visual.shape) && <>
      <label htmlFor="wire-fields">Fields and controls, one per line</label>
      <textarea id="wire-fields" rows={6} maxLength={3000} value={fields} onChange={event => { setFields(event.target.value); setEdited(true); }} />
      <button className="btn btn-secondary" disabled={lineItems.length > 100} onClick={() => {
        apply({ ...board, items: board.items.map(current => current === item && current.visual ? {
          ...current, h: Math.max(current.h, 96 + lineItems.length * 38), visual: { ...current.visual, lines: lineItems },
        } : current) });
        setFields(lineItems.join('\n'));
        setEdited(false);
      }}>Update fields</button>
    </>}
    {Array.from(frames.values()).map(frame => <div className="frame-row" key={frame.id}>
      <button onClick={() => select(board.items.filter(member => member.frames?.some(f => f.id === frame.id)).map(member => member.id))}>
        Select {frame.name}
      </button>
      <button onClick={() => apply({ ...board, items: board.items.map(member => member.frames?.some(f => f.id === frame.id)
        ? { ...member, frames: member.frames.filter(f => f.id !== frame.id) } : member) })}>Unframe</button>
    </div>)}
    <label htmlFor="frame-name">Wrap {ids.size} {ids.size === 1 ? 'object' : 'objects'} in a frame</label>
    <input id="frame-name" maxLength={60} value={name} onChange={event => setName(event.target.value)} placeholder="Frame name"/>
    <button className="btn btn-secondary" disabled={!name.trim() || !ids.size || board.items.some(member => ids.has(member.id) && member.frames?.length === 6)}
      onClick={() => {
        const frame = { name: name.trim(), id: crypto.randomUUID() };
        apply({ ...board, items: board.items.map(member => ids.has(member.id) ? { ...member, frames: [...member.frames ?? [], frame] } : member) });
      }}>Create frame</button>
  </div>;
}

export { Search };
