import { useEffect, useRef, useState } from 'react';
import type { TransitionEvent } from 'react';
import { ArrowUpRight, Boxes, LayoutTemplate, Workflow } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import Liquid from './Liquid.tsx';
import './welcome.css';

type WelcomeState = 'idle' | 'listening' | 'starting' | 'thinking';

type WelcomeProps = {
  state: WelcomeState;
  onStart: () => void;
  onPrompt: (text: string) => void;
  onExample: () => void;
  visible: boolean;
};

type Example = {
  icon: LucideIcon;
  label: string;
  prompt: string;
};

type Phase = 'in' | 'out' | 'gone';

const EXIT_MS = 800;

const EXAMPLES: Example[] = [
  {
    icon: Workflow,
    label: 'Map a user flow',
    prompt:
      'Map the user flow for booking a table at a neighborhood restaurant, from opening the app to the confirmation, including what happens when the time is taken.',
  },
  {
    icon: LayoutTemplate,
    label: 'Sketch an app',
    prompt:
      'Sketch the core screens of a habit tracker: today’s list, a single habit in detail, and weekly progress, with the navigation between them.',
  },
  {
    icon: Boxes,
    label: 'Explore a system',
    prompt:
      'Explore how a city bike-share works: bikes, docks, stations, payments, and overnight rebalancing, and how each part depends on the others.',
  },
];

const VOICE: Record<WelcomeState, { line: string; label: string; hint: string }> = {
  idle: {
    line: 'Talk or type. I’ll draw it as you go.',
    label: 'Start talking',
    hint: 'Tap the pearl to start talking',
  },
  listening: {
    line: 'Listening — take your time.',
    label: 'Stop listening',
    hint: 'Listening now',
  },
  starting: {
    line: 'Waking up the microphone…',
    label: 'Starting the microphone',
    hint: 'Starting the microphone',
  },
  thinking: {
    line: 'Thinking it through…',
    label: 'Start talking',
    hint: 'Thinking',
  },
};

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

export default function Welcome({ state, onStart, onPrompt, onExample, visible }: WelcomeProps) {
  const [phase, setPhase] = useState<Phase>(visible ? 'in' : 'gone');
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;

  useEffect(() => {
    if (visible) {
      setPhase('in');
      return;
    }
    if (phaseRef.current === 'gone') return;
    if (prefersReducedMotion()) {
      setPhase('gone');
      return;
    }
    setPhase('out');
    const timer = window.setTimeout(() => setPhase('gone'), EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [visible]);

  if (phase === 'gone') return null;

  const handleExitEnd = (event: TransitionEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && event.propertyName === 'opacity') setPhase('gone');
  };

  const voice = VOICE[state];
  const leaving = phase === 'out';
  const rootClass = `sp-welcome sp-welcome--${state}${leaving ? ' is-leaving' : ''}`;

  return (
    <div
      className={rootClass}
      role="region"
      aria-label="Welcome to Spoke"
      aria-hidden={leaving || undefined}
      inert={leaving}
      onTransitionEnd={handleExitEnd}
    >
      <div className="sp-hero">
        <div className="sp-stage">
          <div className="sp-aura" aria-hidden="true" />
          <div className="sp-ripples" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <div className="sp-shadow" aria-hidden="true" />
          <button
            type="button"
            className="sp-pearl"
            onClick={onStart}
            aria-label={voice.label}
            aria-pressed={state === 'listening'}
            title={voice.hint}
          >
            <span className="sp-ring" aria-hidden="true" />
            <Liquid state={state} />
          </button>
        </div>

        <div className="sp-copy">
          <h1 className="sp-headline">
            What’s on your <em>mind</em>?
          </h1>
          <p className="sp-sub" role="status" aria-live="polite">
            <span key={state} className="sp-sub-text">
              {voice.line}
            </span>
          </p>
          <div className="sp-actions">
            <ul className="sp-examples" aria-label="Starting points">
              {EXAMPLES.map(({ icon: Icon, label, prompt }) => (
                <li key={label}>
                  <button type="button" className="sp-example" onClick={() => onPrompt(prompt)}>
                    <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="sp-open" onClick={onExample}>
              <span>Open the Kyoto example</span>
              <ArrowUpRight size={14} strokeWidth={1.9} aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
