import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { revisedWords } from './speechDraft.ts';

export function newSession() {
  return { start: 0, words: 0, levels: [] as number[] };
}

type Session = ReturnType<typeof newSession>;

function useElapsed(session: Session, active: boolean) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) return;
    const tick = () => setSeconds(Math.floor((performance.now() - session.start) / 1000));
    tick();
    const interval = window.setInterval(tick, 500);
    return () => clearInterval(interval);
  }, [session, active]);
  return seconds;
}

export function VoiceStats({ session, active, voice, draft }: {
  session: Session; active: boolean; voice: string; draft: string;
}) {
  const seconds = useElapsed(session, active);
  const words = session.words + (draft.match(/\S+/g)?.length ?? 0);
  return <div className="voice-stats">
    <span>Voice input<strong>{voice}</strong></span>
    <span>Speaking pace<strong>{active && seconds >= 5 ? Math.round(words * 60 / seconds) : '--'} wpm</strong></span>
  </div>;
}

export function VoiceBar({ session, draft, voice, children }: {
  session: Session; draft: string; voice: string; children: ReactNode;
}) {
  const seconds = useElapsed(session, true);
  const wave = useRef<HTMLSpanElement>(null);
  const caption = useRef<HTMLSpanElement>(null);
  const heard = useRef({ draft: '', marks: new Set<number>() });
  if (heard.current.draft !== draft) {
    heard.current = { draft, marks: draft ? revisedWords(heard.current.draft, draft, heard.current.marks) : new Set() };
  }
  const marks = heard.current.marks;
  const words = draft.split(/(\s+)/);
  useEffect(() => {
    const el = caption.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [draft]);
  useEffect(() => {
    const bars = wave.current?.children;
    if (!bars) return;
    const timer = window.setInterval(() => {
      for (let i = 0; i < bars.length; i++) {
        const level = session.levels.at(i - bars.length) ?? 0;
        (bars[i] as HTMLElement).style.height = `${3 + 26 * level}px`;
      }
    }, 80);
    return () => clearInterval(timer);
  }, [session]);
  return <div className="listen-bubble recording">
    <div className="record-time">
      <span className="live-dot" />
      {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
      <span className="record-wave" ref={wave} aria-hidden="true">
        {Array.from({ length: 48 }, (_, i) => <i key={i} />)}
      </span>
      <span className="record-source">Listening · {voice}</span>
    </div>
    <span ref={caption} className={`heard${draft ? '' : ' is-empty'}`} role="status">{draft
      ? marks.size
        ? (() => {
            let index = -1;
            return words.map((part, key) => {
              if (!part.trim()) return part;
              index++;
              return marks.has(index)
                ? <mark key={key} className="unsure" title="The recognizer changed this word while you spoke; it may be misheard">{part}</mark>
                : part;
            });
          })()
        : draft
      : 'Speak a thought or a command…'}</span>
    {children}
  </div>;
}
