import { useState } from 'react';
import type { ReactNode } from 'react';
import { AudioLines, Grid2X2, LayoutPanelLeft, Send, Video } from 'lucide-react';
import { RecordingReview } from './RecordingReview.tsx';
import { MicrophonePicker } from './MicrophonePicker.tsx';

export interface EditorPrefs {
  microphone: string;
  vocabulary: string;
  grid: 'dots' | 'lines' | 'none';
  wheel: 'pan' | 'zoom';
  snap: boolean;
  stickyTools: boolean;
  motion: boolean;
  autoNotebook: boolean;
  hints: boolean;
  sidebar: boolean;
  voicePreview: boolean;
  refineSpeech: boolean;
  recordBoard: boolean;
  destination: 't3' | 'cursor' | 'claude-code' | 'codex' | 'other';
}

const defaults: EditorPrefs = {
  microphone: '',
  vocabulary: '',
  refineSpeech: false,
  recordBoard: false,
  grid: 'dots', wheel: 'pan', snap: false, stickyTools: false, motion: true,
  autoNotebook: false, hints: true, sidebar: false, voicePreview: true, destination: 't3',
};
const key = 'spoke.editor.v1';
const choices = {
  grid: { dots: 'Dots', lines: 'Lines', none: 'Plain white' },
  wheel: { pan: 'Pan', zoom: 'Zoom' },
  destination: { t3: 'T3 Code', cursor: 'Cursor', 'claude-code': 'Claude Code', codex: 'Codex', other: 'General' },
};

function load(): EditorPrefs {
  const prefs = { ...defaults };
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}');
    for (const name of Object.keys(prefs) as (keyof EditorPrefs)[]) {
      if (name === 'microphone' || name === 'vocabulary') {
        if (typeof value[name] === 'string') prefs[name] = value[name].slice(0, 2000);
      } else if (name === 'grid' || name === 'wheel' || name === 'destination') {
        if (typeof value[name] === 'string' && Object.hasOwn(choices[name], value[name])) Object.assign(prefs, { [name]: value[name] });
      } else if (typeof value[name] === 'boolean') prefs[name] = value[name];
    }
  } catch {
    return prefs;
  }
  return prefs;
}

export function useEditorPrefs() {
  const [settings, set] = useState(load);
  const [temporary, setTemporary] = useState(false);
  function updateSettings(patch: Partial<EditorPrefs>) {
    const next = { ...settings, ...patch };
    set(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }
  return { settings, updateSettings, temporary };
}

const sections = [
  ['Workspace', LayoutPanelLeft],
  ['Canvas', Grid2X2],
  ['Voice & AI', AudioLines],
  ['Handoff', Send],
  ['Developer', Video],
] as const;

interface Props {
  settings: EditorPrefs;
  update: (patch: Partial<EditorPrefs>) => void;
  voiceFirst: boolean;
  browserVoice: boolean;
  canRefine: boolean;
  temporary: boolean;
  children: ReactNode;
}

export function EditorSettings({ settings, update, voiceFirst, browserVoice, canRefine, temporary, children }: Props) {
  const [page, setPage] = useState(voiceFirst ? 2 : 0);
  const toggle = (id: Exclude<keyof EditorPrefs, keyof typeof choices | 'microphone' | 'vocabulary'>, label: string, detail: string) => (
    <label className="preference">
      <span><strong>{label}</strong>{detail}</span>
      <input type="checkbox" role="switch" aria-label={label} checked={settings[id]} onChange={event => update({ [id]: event.target.checked })} />
    </label>
  );
  const select = (id: keyof typeof choices, label: string, detail: string) => (
    <label className="preference">
      <span><strong>{label}</strong>{detail}</span>
      <select aria-label={label} value={settings[id]} onChange={event => update({ [id]: event.target.value })}>
        {Object.entries(choices[id]).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select>
    </label>
  );
  return (
    <div className="preferences">
      <nav aria-label="Settings sections">
        {sections.map(([title, Icon], index) => (
          <button key={title} aria-current={page === index ? 'page' : undefined} onClick={() => setPage(index)}>
            <Icon size={16} />{title}
          </button>
        ))}
      </nav>
      <section key={page} className="preferences-page" aria-label={sections[page][0]}>
        <h3>{sections[page][0]}</h3>
        {temporary && <p role="alert">Storage is unavailable. Changes only apply in this tab.</p>}
        {page === 0 && <>
          {toggle('sidebar', 'Show sidebar', 'Keep boards and layers visible on larger screens.')}
          {toggle('autoNotebook', 'Open Activity automatically', 'Show the transcript after the first AI response on desktop.')}
          {toggle('hints', 'Empty board hint', 'Show brainstorming starters on empty boards.')}
          {toggle('motion', 'Animate new objects', 'Follow system reduced motion when enabled.')}
        </>}
        {page === 1 && <>
          {select('grid', 'Background', 'The grid is a guide and stays out of PNGs.')}
          {toggle('snap', 'Snap to grid', 'Align new and moved shapes to 24-unit intervals.')}
          {select('wheel', 'Scroll wheel', 'Hold Ctrl or Command while scrolling to zoom.')}
          {toggle('stickyTools', 'Keep drawing tool active', 'Draw several shapes without reselecting a tool. Press Esc to finish.')}
        </>}
        {page === 2 && <>
          <MicrophonePicker value={settings.microphone} change={microphone => update({ microphone })} browserVoice={browserVoice} />
          {toggle('voicePreview', 'Preview while speaking', 'Sketch locally as you talk. Only final phrases go to the board AI.')}
          {canRefine && toggle('refineSpeech', 'Refine Moonshine captions', 'Check finished phrases with Parakeet on this computer. Uses more memory and may delay final text.')}
          <details className="vocabulary">
            <summary>Custom spellings</summary>
            <p>Correct names and terms before they reach the transcript and board. One spoken phrase = spelling per line.</p>
            <textarea aria-label="Custom spellings" placeholder={'post grass = Postgres\nnext jay ess = Next.js'} rows={3}
              maxLength={2000} value={settings.vocabulary} onChange={event => update({ vocabulary: event.target.value })} />
          </details>
          {children}
        </>}
        {page === 3 && <>
          {select('destination', 'Default destination', 'Use this format when you open a handoff without naming a destination.')}
          <p>Each handoff opens for review. You can change the scope, destination, writer and brief before approving the snapshot. Direct delivery always requires a separate confirmation.</p>
        </>}
        {page === 4 && <>
          {toggle('recordBoard', 'Record voice sessions', 'Automatically capture board snapshots, live and final captions, and response timing when you use the mic. No microphone audio or other windows.')}
          <p>Saved only in this browser until deleted, separately from transcript history. Up to one hour or 100 MB per session. Recording continues briefly after Stop to catch the board response.</p>
          <RecordingReview />
        </>}
      </section>
    </div>
  );
}
