import { useState } from 'react';
import { ChevronDown, ChevronRight, Compass, ArrowUpRight, Mic } from 'lucide-react';
import type { ThinkingMode } from './thinkingModes.ts';

const modes = {
  listen: ['Listen', 'Capture ideas without interruptions'],
  brainstorm: ['Brainstorm', 'Explore ideas as proposals'],
  challenge: ['Challenge', 'Review assumptions without editing'],
  architect: ['Architect', 'Map components and data flow'],
  design: ['Design', 'Sketch editable screens'],
} as const;

export function ModeBar({ mode, questions, onChange, onMicrophone }: {
  mode: ThinkingMode;
  questions: string[];
  onChange: (mode: ThinkingMode) => void;
  onMicrophone: () => void;
}) {
  const [index, setIndex] = useState(0);
  const current = modes[mode === 'build' ? 'listen' : mode];
  return <div className="mode-bar">
    <div className="mode-controls">
      <label title={current[1]}>
        <Compass size={15} aria-hidden="true" />
        {current[0]} <ChevronDown size={13} aria-hidden="true" />
        <select aria-label="Thinking mode" value={mode} onChange={event => {
          setIndex(0);
          onChange(event.target.value as ThinkingMode);
        }}>
          {Object.entries(modes).map(([id, [name, hint]]) => <option value={id} key={id}>{name} · {hint}</option>)}
        </select>
      </label>
      <button type="button" aria-label="Choose microphone" title="Choose microphone (stops listening)" onClick={onMicrophone}>
        <Mic size={15} aria-hidden="true" /><ChevronDown size={13} aria-hidden="true" />
      </button>
      <button type="button" onClick={() => onChange('build')} title="Review the scope and brief before sending">
        Build <ArrowUpRight size={14} aria-hidden="true" />
      </button>
    </div>
    {mode !== 'listen' && <div className="mode-question">
      <span>{questions.length ? questions[index % questions.length] : current[1]}</span>
      {questions.length > 1 && <button type="button" aria-label="Next question" onClick={() => setIndex(index + 1)}>
        <ChevronRight size={16} />
      </button>}
    </div>}
  </div>;
}
