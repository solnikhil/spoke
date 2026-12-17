import { useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUpRight, ChevronDown, Circle, Database, Diamond, Ellipsis, File, Layers, Monitor, PenLine, Plus, Search,
  Settings, Square, StickyNote, Table2, Terminal, Type, User, X,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { Board } from './model.ts';

interface NavigatorProps {
  boards: { id: string; title: string }[];
  board: Board;
  activeId: string;
  selected: string[];
  onDismiss: () => void;
  onAdd: () => void;
  onSwitch: (id: string) => void;
  onLayer: (id: string, multi: boolean) => void;
  onSettings: () => void;
  compact: boolean;
  manage: () => void;
}

const icons: Record<string, LucideIcon> = {
  ellipse: Circle, note: StickyNote, text: Type, sketch: PenLine, decision: Diamond,
  terminal: Terminal, screen: Monitor, table: Table2, person: User, database: Database,
};
const labels: Record<string, string> = { card: 'Rectangle', note: 'Sticky note', decision: 'Diamond', ellipse: 'Ellipse' };

export function Navigator({ boards, activeId, board, selected, onDismiss, onAdd, onSwitch, onLayer, onSettings, compact, manage }: NavigatorProps) {
  const nav = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!compact) return;
    const root = nav.current!;
    const toggle = document.getElementById('boards-trigger');
    const other = Array.from(root.parentElement!.children).filter((el): el is HTMLElement =>
      el instanceof HTMLElement && el !== root && !el.matches('.drawer-scrim') && !el.inert);
    root.querySelector<HTMLButtonElement>('[aria-current]')?.focus();
    other.forEach(el => { el.inert = true; });
    return () => {
      other.forEach(el => { el.inert = false; });
      toggle?.focus();
    };
  }, [compact]);
  const [query, setQuery] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const matches = (text: string) => !query || text.toLowerCase().includes(query.trim().toLowerCase());
  const labelFor = (item: Board['items'][number]) => item.text || labels[item.kind] || 'Untitled shape';
  const items = board.items.filter(item => matches(labelFor(item))).reverse();
  const edges = board.edges.filter(edge => matches(edge.label || 'Connector'));
  return (
    <>
      <button className="drawer-scrim" type="button" tabIndex={-1} onClick={onDismiss} aria-label="Close boards and layers" />
      <aside ref={nav} className="navigator" aria-label="Board navigator" role={compact ? 'dialog' : undefined}
        aria-modal={compact || undefined} onKeyDown={e => {
          if (!compact) return;
          e.stopPropagation();
          if (e.key === 'Escape') onDismiss();
          if (e.key !== 'Tab') return;
          const controls = e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input');
          const first = controls[0], last = controls[controls.length - 1];
          if (e.target === (e.shiftKey ? first : last)) {
            e.preventDefault();
            (e.shiftKey ? last : first).focus();
          }
        }}>
        <section className="boards">
          <div className="nav-heading">
            <h2>Boards</h2>
            <button type="button" className="nav-action" style={{ marginLeft: 'auto' }} aria-label="Manage current board" title="Manage current board" onClick={manage}><Ellipsis size={17}/></button>
            <button type="button" className="nav-action" aria-label="New blank board" title="New board" onClick={onAdd}><Plus size={17} /></button>
            {compact && <button type="button" className="nav-action" aria-label="Close navigator" onClick={onDismiss}><X size={17}/></button>}
          </div>
          <div className="nav-list">
            {boards.map(doc => (
              <button type="button" key={doc.id} className="nav-row" aria-current={doc.id === activeId ? 'page' : undefined}
                onClick={() => onSwitch(doc.id)} title={doc.title}>
                <File size={15} /><span>{doc.title}</span>
              </button>
            ))}
          </div>
        </section>
        <section className="layers">
          <button className="layer-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <Layers size={15} /> Layers <ChevronDown size={14} />
          </button>
          {expanded && <>
          <div className="nav-heading">
            {query === null ? <span>{items.length + edges.length} objects</span> : (
              <input autoFocus placeholder="Find a layer" aria-label="Find a layer" value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setQuery(null); } }} />
            )}
            <button type="button" className="nav-action" aria-label={query === null ? 'Search layers' : 'Close layer search'}
              onClick={() => setQuery(query === null ? '' : null)}>
              {query === null ? <Search size={15} /> : <X size={15} />}
            </button>
          </div>
          <div className="nav-list">
            {!items.length && !edges.length && (
              <div className="no-layers">
                <Layers size={21} strokeWidth={1.5} />
                {query ? 'No matching layers' : 'No layers yet'}
              </div>
            )}
            {items.map(item => {
              const Icon = item.kind === 'arrow' ? ArrowUpRight : icons[item.visual?.shape ?? item.kind] ?? Square;
              const label = labelFor(item);
              return (
                <button type="button" key={item.id} className="nav-row" aria-pressed={selected.includes(item.id)}
                  onClick={event => onLayer(item.id, event.shiftKey)} title={label}>
                  <Icon size={15} /><span>{label}</span>
                </button>
              );
            })}
            {edges.map(edge => (
              <button type="button" key={edge.id} className="nav-row" aria-pressed={selected.includes(edge.id)}
                onClick={event => onLayer(edge.id, event.shiftKey)}>
                <ArrowUpRight size={15} /><span>{edge.label || 'Connector'}</span>
              </button>
            ))}
          </div>
          </>}
        </section>
        <footer>
          <button type="button" className="nav-row" onClick={onSettings}>
            <Settings size={17} /> Settings
          </button>
        </footer>
      </aside>
    </>
  );
}

export function BoardHint() {
  return (
    <div className="board-hint" role="region" aria-label="Welcome to Spoke">
      <svg width="178" height="90" viewBox="0 0 178 90" fill="none" stroke="#292b33" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <g transform="rotate(-12 46 45)">
          <path d="M25 21 Q47 20 70 22 L68 66 Q45 65 24 66 Z" fill="#fff2ac" />
          <path d="M34 34q12 -2 26 0M34 42l17 1M34 51l23 -1" />
        </g>
        <path d="M77 48C85 25 102 28 98 37C94 46 85 28 113 26M107 20l8 6-7 7"/>
        <path d="M142 30c12 4 17 15 13 27s-18 18-30 10c-15-9-13-32 6-37q6-2 11 0Z" fill="#c6defe"/>
        <path d="M135 51l20 13-10 2-5 9Z" fill="#22252b" stroke="white" strokeWidth="3.4"/>
        <path d="M135 51l20 13-10 2-5 9Z" fill="#22252b"/>
        <path d="M15 26l-5-2m10-3-4-8m11 5 1-5m124 10 4-6m2 11 7-2" />
      </svg>
      <span>Double-click anywhere to write</span>
    </div>
  );
}
