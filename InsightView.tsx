import { useId } from 'react';
import { Check, CircleDashed, LoaderCircle, Sparkles } from 'lucide-react';
import './welcome.css';

type Insight = {
  summary: string;
  decisions: string[];
  questions: string[];
  considerations: string[];
  answer?: string;
};

type InsightViewProps = {
  insight?: Insight;
  onAsk: (text: string) => void;
  busy: boolean;
};

function clean(text: string | undefined): string {
  return typeof text === 'string' ? text.trim() : '';
}

function cleanList(items: string[] | undefined): string[] {
  if (!Array.isArray(items)) return [];
  return items.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
}

export default function InsightView({ insight, onAsk, busy }: InsightViewProps) {
  const uid = useId();
  const answer = clean(insight?.answer);
  const summary = clean(insight?.summary);
  const decisions = cleanList(insight?.decisions);
  const questions = cleanList(insight?.questions);
  const considerations = cleanList(insight?.considerations);
  const hasInsight = Boolean(answer || summary || decisions.length || questions.length || considerations.length);

  if (!hasInsight) {
    return (
      <div className="iv iv--empty">
        <div className={`iv-empty-mark${busy ? ' is-busy' : ''}`} aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <p className="iv-empty-title" role="status" aria-live="polite">
          {busy ? 'Reading your board…' : 'Nothing to understand yet'}
        </p>
        <p className="iv-empty-note">
          {busy
            ? 'Gathering the decisions and open questions as they surface.'
            : 'Talk or sketch on the canvas. As your board takes shape, what Spoke understands will gather here.'}
        </p>
      </div>
    );
  }

  return (
    <div className="iv" aria-busy={busy || undefined}>
      {busy ? (
        <div className="iv-status" role="status" aria-live="polite">
          <span className="iv-live" aria-hidden="true" />
          <LoaderCircle size={13} strokeWidth={2.2} className="iv-spin" aria-hidden="true" />
          <span>Updating as you go</span>
        </div>
      ) : null}

      {answer ? (
        <section className="iv-answer" aria-labelledby={`${uid}-answer`}>
          <h3 className="iv-answer-label" id={`${uid}-answer`}>
            <Sparkles size={14} strokeWidth={1.9} aria-hidden="true" />
            <span>Answer</span>
          </h3>
          <p className="iv-answer-text">{answer}</p>
        </section>
      ) : null}

      {summary ? (
        <section className="iv-summary" aria-labelledby={`${uid}-summary`}>
          <h3 className="iv-eyebrow" id={`${uid}-summary`}>
            <span>Summary</span>
          </h3>
          <p className="iv-summary-text">{summary}</p>
        </section>
      ) : null}

      {decisions.length ? (
        <section className="iv-section" aria-labelledby={`${uid}-decisions`}>
          <h3 className="iv-eyebrow" id={`${uid}-decisions`}>
            <span>Decisions</span>
            <span className="iv-count">{decisions.length}</span>
          </h3>
          <ul className="iv-list iv-decisions">
            {decisions.map((decision, index) => (
              <li key={index} className="iv-item iv-decision">
                <span className="iv-decision-mark" aria-hidden="true">
                  <Check size={12} strokeWidth={2.6} />
                </span>
                <span className="iv-item-text">{decision}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {questions.length ? (
        <section className="iv-section" aria-labelledby={`${uid}-questions`}>
          <h3 className="iv-eyebrow" id={`${uid}-questions`}>
            <span>Open questions</span>
            <span className="iv-count">{questions.length}</span>
          </h3>
          <ul className="iv-list iv-questions">
            {questions.map((question, index) => (
              <li key={index} className="iv-item iv-question">
                <span className="iv-q-mark" aria-hidden="true">
                  <CircleDashed size={15} strokeWidth={1.9} />
                </span>
                <span className="iv-q-body">
                  <span className="iv-item-text">{question}</span>
                  <button
                    type="button"
                    className="iv-ask"
                    onClick={() => onAsk(question)}
                    disabled={busy}
                    aria-label={`Ask AI to explore: ${question}`}
                  >
                    {busy ? (
                      <LoaderCircle size={13} strokeWidth={2.2} className="iv-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles size={13} strokeWidth={1.9} aria-hidden="true" />
                    )}
                    <span>Explore with AI</span>
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <p className="iv-hint">Spoke only explores when you ask. Nothing joins the board on its own.</p>
        </section>
      ) : null}

      {considerations.length ? (
        <section className="iv-section" aria-labelledby={`${uid}-considerations`}>
          <h3 className="iv-eyebrow" id={`${uid}-considerations`}>
            <span>Considerations</span>
          </h3>
          <ul className="iv-list iv-considerations">
            {considerations.map((consideration, index) => (
              <li key={index} className="iv-item iv-consideration">
                <span className="iv-dot" aria-hidden="true" />
                <span className="iv-item-text">{consideration}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
