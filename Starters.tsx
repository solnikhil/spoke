import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowRight, Boxes, Clock3, FlaskConical, GitFork, Grid2x2, Grid3x3, LayoutTemplate, Lightbulb, ListChecks, Network, PenLine, Scissors, ShieldAlert, Sparkles, Waypoints, X } from 'lucide-react';
import { exercises, extent, fills, outline, type Exercise } from './brainstorm.ts';
import { paint } from './scene.ts';
import './templates.css';

type Insert = (exercise: Exercise, topic?: string) => void;
const icons = {
  'mind-map': Waypoints, 'idea-wall': Grid2x2, flow: GitFork, hmw: Lightbulb, eight: Grid3x3,
  write: PenLine, analogy: Boxes, subtract: Scissors, tree: Network, compare: ListChecks,
  premortem: ShieldAlert, experiment: FlaskConical,
};
const stages = ['All', 'Frame', 'Explore', 'Choose', 'Test'] as const;

function Preview({ exercise, topic }: { exercise: Exercise; topic: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const board = outline(exercise.id, topic.trim());
    const box = extent(board.items);
    const scale = Math.min(canvas.width / (box.w + 50), canvas.height / (box.h + 50));
    ctx.resetTransform();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.scale(scale, scale);
    ctx.translate(-box.x - box.w / 2, -box.y - box.h / 2);
    paint(ctx, board);
  }, [exercise, topic]);
  return <canvas key={exercise.id} ref={ref} width={1000} height={500} aria-label={`${exercise.name} layout preview`} />;
}

export function TemplateLibrary({ insert, close, initialTopic }: { insert: Insert; close: () => void; initialTopic: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [stage, setStage] = useState<typeof stages[number]>('All');
  const [active, setActive] = useState<Exercise>(() => {
    try {
      const last = localStorage.getItem('spoke.lastExercise');
      return exercises.find(ex => ex.id === last) ?? exercises[0];
    } catch { return exercises[0]; }
  });
  const [topic, setTopic] = useState(initialTopic);
  const options = exercises.filter(ex => stage === 'All' || stage === ex.stage);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} className="template-library" aria-labelledby="library-title"
    onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="library-body">
      <header><LayoutTemplate size={20}/><h2 id="library-title">Brainstorming templates</h2>
        <button type="button" aria-label="Close templates" onClick={close}><X size={18}/></button>
      </header>
      <div className="library-tabs" role="group" aria-label="Filter by goal">
        {stages.map(s => <button key={s} aria-pressed={s === stage} onClick={() => {
          setStage(s);
          if (s !== 'All' && active.stage !== s) setActive(exercises.find(ex => ex.stage === s)!);
        }}>{s}</button>)}
      </div>
      <div className="library-grid">
        <select className="library-select" aria-label="Choose an exercise" value={active.id}
          onChange={event => setActive(options.find(ex => ex.id === event.target.value)!)}>
          {options.map(ex => <option key={ex.id} value={ex.id}>{ex.name}</option>)}
        </select>
        <div className="library-list">
          {options.map(ex => {
            const Icon = icons[ex.id];
            return <button key={ex.id} aria-pressed={active === ex} onClick={() => setActive(ex)}>
              <span data-stage={ex.stage}><Icon size={17}/></span>{ex.name}
            </button>;
          })}
        </div>
        <section className="library-detail">
          <div className="library-preview"><Preview exercise={active} topic={topic}/></div>
          <header><h3>{active.name}</h3><span><Clock3 size={14}/>{active.minutes} min</span></header>
          <p>{active.goal}</p>
          <ol>{active.steps.map(step => <li key={step}>{step}</li>)}</ol>
          <form onSubmit={event => {
            event.preventDefault();
            try { localStorage.setItem('spoke.lastExercise', active.id); } catch {}
            insert(active, topic);
          }}>
            <input value={topic} maxLength={60} aria-label="Topic" placeholder="Add a topic (optional)" onChange={event => setTopic(event.target.value)}/>
            <button>Add to board <ArrowRight size={16}/></button>
          </form>
        </section>
      </div>
    </div>
  </dialog>;
}

const GUIDE_KEY = 'spoke.onboarding.v1';
const WORKSPACE_KEY = 'spoke.workspace.v1';
const guideSteps: { id: string; label: string; next: string; body: ReactNode }[] = [
  {
    id: 'voice', label: 'Speak or type', next: 'Correct it',
    body: <>Speak into the mic or type a thought in chat. Try <strong>“Add a booking reminder for students.”</strong></>,
  },
  {
    id: 'correct', label: 'Correct it', next: 'Hand off',
    body: <>Select the reminder and say <strong>“Rename this to Class reminder.”</strong> Spoke updates the board. Undo if it misunderstood.</>,
  },
  {
    id: 'handoff', label: 'Hand off', next: '',
    body: <>Type <strong>hand off</strong> in chat to review the brief. Choose Local to draft privately. Check the scope before you approve.</>,
  },
];

function readGuide(): { step: number; dismissed: boolean } | null {
  try {
    const raw = localStorage.getItem(GUIDE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const record = parsed as { step?: unknown; dismissed?: unknown };
    const step = typeof record.step === 'number' && Number.isInteger(record.step)
      ? Math.min(Math.max(record.step, 0), guideSteps.length - 1)
      : 0;
    return { step, dismissed: record.dismissed === true };
  } catch { return null; }
}

function saveGuide(step: number, dismissed: boolean) {
  try { localStorage.setItem(GUIDE_KEY, JSON.stringify({ step, dismissed })); } catch {}
}

function activeBoardHasContent(): boolean {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    if (!raw) return false;
    const data = JSON.parse(raw) as { boards?: { id?: string; board?: { items?: unknown[]; edges?: unknown[] }; transcript?: unknown[] }[]; activeId?: string };
    if (!data || !Array.isArray(data.boards)) return false;
    const doc = data.boards.find(entry => entry && entry.id === data.activeId) ?? data.boards[0];
    if (!doc) return false;
    return Boolean(doc.board?.items?.length || doc.board?.edges?.length || doc.transcript?.length);
  } catch { return false; }
}

function QuickStart() {
  const initial = useRef<{ open: boolean; step: number; dismissed: boolean } | null>(null);
  if (!initial.current) {
    const saved = readGuide();
    if (saved) initial.current = { open: !saved.dismissed, step: saved.step, dismissed: saved.dismissed };
    else {
      const returning = activeBoardHasContent();
      initial.current = { open: !returning, step: 0, dismissed: returning };
    }
  }
  const [open, setOpen] = useState(initial.current.open);
  const [step, setStep] = useState(initial.current.step);
  const dismissed = useRef(initial.current.dismissed);
  const pendingFocus = useRef<'tab' | 'show' | null>(null);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const showButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const target = pendingFocus.current;
    pendingFocus.current = null;
    if (target === 'tab') tabs.current[step]?.focus();
    if (target === 'show') showButton.current?.focus();
  }, [open, step]);

  const choose = (index: number) => {
    setStep(index);
    saveGuide(index, dismissed.current);
  };
  const collapse = () => {
    dismissed.current = true;
    saveGuide(0, true);
    pendingFocus.current = 'show';
    setOpen(false);
  };
  const show = () => {
    dismissed.current = true;
    saveGuide(0, true);
    pendingFocus.current = 'tab';
    setStep(0);
    setOpen(true);
  };
  const advance = () => {
    pendingFocus.current = 'tab';
    choose(Math.min(step + 1, guideSteps.length - 1));
  };
  const openChat = () => {
    const toggle = document.querySelector<HTMLButtonElement>('.drawing-dock .expand-chat');
    const focusInput = () => document.querySelector<HTMLInputElement>('#board-chat .composer-input')?.focus();
    if (toggle && toggle.getAttribute('aria-expanded') !== 'true') {
      toggle.click();
      requestAnimationFrame(() => requestAnimationFrame(focusInput));
    } else focusInput();
  };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next = -1;
    if (event.key === 'ArrowRight') next = (index + 1) % guideSteps.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + guideSteps.length) % guideSteps.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = guideSteps.length - 1;
    if (next < 0) return;
    event.preventDefault();
    event.stopPropagation();
    choose(next);
    tabs.current[next]?.focus();
  };

  const active = guideSteps[step];
  return <section className="quick-guide" aria-label="Quick start">
    {open ? <div className="guide-card">
      <div className="guide-head">
        <span className="guide-title"><Sparkles size={13} aria-hidden="true"/>Quick start</span>
        <span className="guide-count">{step + 1} of {guideSteps.length}</span>
        <button type="button" className="guide-hide" aria-label="Hide quick start" onClick={collapse}><X size={15} aria-hidden="true"/></button>
      </div>
      <div className="guide-tabs" role="tablist" aria-label="Quick start steps">
        {guideSteps.map((item, index) => <button key={item.id} ref={el => { tabs.current[index] = el; }} type="button" role="tab"
          id={`guide-tab-${item.id}`} className="guide-tab" aria-selected={index === step} aria-controls={`guide-panel-${item.id}`}
          tabIndex={index === step ? 0 : -1} onClick={() => choose(index)} onKeyDown={event => onTabKeyDown(event, index)}>
          <span className="guide-num" aria-hidden="true">{index + 1}</span>{item.label}
        </button>)}
      </div>
      <div key={active.id} className="guide-panel" role="tabpanel" id={`guide-panel-${active.id}`}
        aria-labelledby={`guide-tab-${active.id}`} tabIndex={0}>
        <p>{active.body}</p>
        <div className="guide-actions">
          {step === 0 && <button type="button" className="guide-primary" onClick={openChat}>Open chat</button>}
          {active.next
            ? <button type="button" className="guide-next" onClick={advance}>Next: {active.next}<ArrowRight size={14} aria-hidden="true"/></button>
            : <button type="button" className="guide-primary guide-done" onClick={collapse}>Got it</button>}
        </div>
      </div>
    </div> : <button ref={showButton} type="button" className="guide-show" onClick={show}>
      <Sparkles size={13} aria-hidden="true"/>Quick start
    </button>}
  </section>;
}

export function Starters({ insert, browse }: { insert: Insert; browse: () => void }) {
  return <div className="starters" role="region" aria-label="Welcome to Spoke">
    <div className="starter-intro">
      <h1>Think out loud.</h1>
      <p>Start with a thought. Ask for a list or a diagram anytime.</p>
    </div>
    <div className="starter-row">
      {exercises.slice(0, 3).map((exercise, i) => <button key={exercise.id} onClick={() => insert(exercise)}>
        <svg viewBox="0 0 118 80" fill="none" stroke="#27262b" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {i === 0 && <>
            <path d="M54 38Q30 38 26 17M60 36Q87 40 94 18M56 44Q25 44 21 63M66 44Q85 45 89 63" />
            <path d="M38 43C32 20 74 20 78 35S45 63 38 43Z" fill={fills[0]}/>
            <path d="M48 40q9-4 20-2M53 44l11-1"/>
            {[[22,16],[94,17],[22,63],[93,62]].map(([cx,cy],j)=><ellipse key={cx+cy} cx={cx} cy={cy} rx="13" ry="8" fill={fills[j+1]}/>)}
          </>}
          {i === 1 && <>
            <g transform="rotate(-13 37 40)"><path d="M11 18H59V64H11Z" fill={fills[1]}/><path d="M21 30h25M21 38h18"/></g>
            <g transform="rotate(10 82 37)"><path d="M60 11H105V57H60Z" fill={fills[3]}/><path d="M70 25l5 4 13-11M72 39h20"/></g>
            <path d="M35 27l46-3 2 39-9 9-37 2Z" fill={fills[0]}/><path d="M74 72l-1-9h10M46 41q10-3 23-2M47 48l16-1M47 55l21-1"/>
          </>}
          {i === 2 && <>
            <path d="M31 39h15m-6-5 6 5-6 5M72 39q10 0 11-21h10m-6-5 6 5-6 5M72 39q10 1 11 22h10m-6-5 6 5-6 5"/>
            <rect x="4" y="27" width="27" height="24" rx="5" fill={fills[2]}/>
            <path d="M47 39l14-19 14 19-14 19Z" fill={fills[4]}/>
            <circle cx="104" cy="18" r="9" fill={fills[0]}/><circle cx="104" cy="61" r="9" fill={fills[1]}/>
          </>}
        </svg>
        {exercise.name}
      </button>)}
    </div>
    <button className="browse-library" onClick={browse}>Browse all {exercises.length} templates <ArrowRight size={14}/></button>
    <QuickStart/>
  </div>;
}
