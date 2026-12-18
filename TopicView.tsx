import { useId, useMemo } from 'react';
import { ArrowRight, Check, CircleDashed, FileCheck2, Layers, Link2, ListChecks, MessageCircleQuestion, Sparkles } from 'lucide-react';
import type { Board, Item } from './model.ts';
import { analyzeBoard, type Question, type Topic } from './topics.ts';
import './topics.css';

type TopicViewProps = {
  board: Board;
  onFocus: (id: string) => void;
  onReview: () => void;
};

const STATUS_LABEL: Record<string, string> = {
  accepted: 'Accepted',
  open: 'Open',
  proposed: 'Proposed',
  deferred: 'Deferred',
};

function statusOrder(status: string): number {
  return status === 'accepted' ? 0 : status === 'open' ? 1 : status === 'proposed' ? 2 : 3;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function QuestionRow({ question, topicTitle, onFocus }: { question: Question; topicTitle?: string; onFocus: (id: string) => void }) {
  return (
    <li className={`tv-q${question.resolved ? ' is-resolved' : ''}`}>
      <span className="tv-q-mark" aria-hidden="true">
        {question.resolved ? <Check size={13} strokeWidth={2.6} /> : <CircleDashed size={15} strokeWidth={1.9} />}
      </span>
      <span className="tv-q-body">
        <span className="tv-item-text">{question.text}</span>
        <span className="tv-q-meta">
          {question.resolved ? (
            <span className="tv-q-resolved">Resolved by: {question.resolvedBy}</span>
          ) : (
            <span className="tv-q-open">Still open</span>
          )}
          {topicTitle ? <span className="tv-tag">{topicTitle}</span> : null}
        </span>
      </span>
      {question.itemId ? (
        <button
          type="button"
          className="tv-jump"
          onClick={() => onFocus(question.itemId!)}
          aria-label={`Show on board: ${question.text}`}
        >
          Show
        </button>
      ) : null}
    </li>
  );
}

function TopicCard({ topic, items, topicTitles, onFocus }: {
  topic: Topic;
  items: Item[];
  topicTitles: Map<string, string>;
  onFocus: (id: string) => void;
}) {
  const ordered = [...items].sort((a, b) => statusOrder(a.status) - statusOrder(b.status));
  const counts = [
    topic.acceptedIds.length ? `${topic.acceptedIds.length} accepted` : '',
    topic.openIds.length ? `${topic.openIds.length} open` : '',
    topic.proposedIds.length ? `${topic.proposedIds.length} proposed` : '',
    topic.deferredIds.length ? `${topic.deferredIds.length} deferred` : '',
  ].filter(Boolean);
  return (
    <article className="tv-topic" aria-labelledby={`tv-topic-${topic.id}`}>
      <header className="tv-topic-head">
        <h4 className="tv-topic-title" id={`tv-topic-${topic.id}`}>{topic.title}</h4>
        <span className="tv-topic-counts">{counts.join(' · ')}</span>
      </header>
      {topic.keywords.length > 1 ? (
        <p className="tv-keywords" aria-label="Related terms">
          {topic.keywords.slice(1, 5).map((keyword) => (
            <span key={keyword} className="tv-keyword">{keyword}</span>
          ))}
        </p>
      ) : null}
      <ul className="tv-items">
        {ordered.map((item) => (
          <li key={item.id} className="tv-item">
            <button
              type="button"
              className={`tv-item-btn tv-status-${item.status}`}
              onClick={() => onFocus(item.id)}
              aria-label={`Show on board (${STATUS_LABEL[item.status] ?? item.status}): ${item.text}`}
            >
              <span className="tv-item-mark" aria-hidden="true">
                {item.status === 'accepted' ? <Check size={12} strokeWidth={2.6} /> : <span className="tv-item-dot" />}
              </span>
              <span className="tv-item-text">{item.text}</span>
              {item.status !== 'accepted' ? (
                <span className="tv-status-tag">{STATUS_LABEL[item.status] ?? item.status}</span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
      {topic.links.length ? (
        <div className="tv-links">
          <h5 className="tv-links-title">
            <Link2 size={12} strokeWidth={2} aria-hidden="true" />
            <span>Links to {[...new Set(topic.links.map((link) => link.otherTitle))].join(', ')}</span>
          </h5>
          <ul className="tv-link-list">
            {topic.links.map((link) => {
              const target = link.direction === 'out' ? link.toItemId : link.fromItemId;
              const targetText = link.direction === 'out' ? link.toText : link.fromText;
              return (
                <li key={`${link.edgeId}-${link.direction}`} className="tv-link">
                  <button
                    type="button"
                    className="tv-link-btn"
                    onClick={() => onFocus(target)}
                    aria-label={`Show linked item on board: ${targetText}`}
                  >
                    <span className="tv-link-arrow" aria-hidden="true">
                      <ArrowRight size={12} strokeWidth={2} />
                    </span>
                    <span className="tv-link-text">
                      <span className="tv-link-route">{link.fromText} → {link.toText}</span>
                      {link.label ? <span className="tv-link-label">{link.label}</span> : null}
                    </span>
                    <span className="tv-tag">{topicTitles.get(link.otherTopicId) ?? link.otherTitle}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </article>
  );
}

export default function TopicView({ board, onFocus, onReview }: TopicViewProps) {
  const uid = useId();
  const analysis = useMemo(() => analyzeBoard(board), [board]);
  const { topics, decisions, questions, summary, handoff } = analysis;
  const itemById = useMemo(() => new Map(board.items.map((item) => [item.id, item])), [board.items]);
  const topicTitles = useMemo(() => new Map(topics.map((topic) => [topic.id, topic.title])), [topics]);
  const openQuestions = questions.filter((question) => !question.resolved);
  const resolvedQuestions = questions.filter((question) => question.resolved);
  const counts = summary.counts;
  const excludedParts = [
    counts.open ? plural(counts.open, 'open question') : '',
    counts.proposed ? `${counts.proposed} proposed` : '',
    counts.deferred ? `${counts.deferred} deferred` : '',
    counts.rejected ? `${counts.rejected} rejected` : '',
    counts.superseded ? `${counts.superseded} superseded` : '',
  ].filter(Boolean);

  if (!topics.length) {
    return (
      <div className="tv tv--empty">
        <div className="tv-empty-mark" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <p className="tv-empty-title">No topics yet</p>
        <p className="tv-empty-note">
          As thoughts land on the board, related items gather into topics here, with the decisions and
          open questions that belong to them.
        </p>
      </div>
    );
  }

  return (
    <div className="tv">
      <section className="tv-summary" aria-labelledby={`${uid}-summary`}>
        <h3 className="tv-eyebrow" id={`${uid}-summary`}>
          <Sparkles size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>Product summary</span>
          <span className="tv-count">{counts.accepted}</span>
        </h3>
        {summary.text ? (
          <p className="tv-summary-text">{summary.text}</p>
        ) : (
          <p className="tv-summary-empty">
            Nothing accepted yet. {plural(topics.length, 'topic')} on the board, waiting for decisions.
          </p>
        )}
        <div className="tv-meta" aria-label="Board status counts">
          <span className="tv-meta-pill is-accepted">Accepted {counts.accepted}</span>
          {counts.open ? <span className="tv-meta-pill is-open">Open {counts.open}</span> : null}
          {counts.proposed ? <span className="tv-meta-pill">Proposed {counts.proposed}</span> : null}
          {counts.deferred ? <span className="tv-meta-pill">Deferred {counts.deferred}</span> : null}
        </div>
        {summary.sections.length ? (
          <dl className="tv-summary-sections">
            {summary.sections.map((section) => (
              <div key={section.heading} className="tv-summary-row">
                <dt>{section.heading}</dt>
                <dd>{section.items.join(' · ')}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </section>

      <section className="tv-section" aria-labelledby={`${uid}-topics`}>
        <h3 className="tv-eyebrow" id={`${uid}-topics`}>
          <Layers size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>Topics</span>
          <span className="tv-count">{topics.length}</span>
        </h3>
        <div className="tv-topics">
          {topics.map((topic) => (
            <TopicCard
              key={topic.id}
              topic={topic}
              items={topic.itemIds.map((id) => itemById.get(id)).filter((item): item is Item => Boolean(item))}
              topicTitles={topicTitles}
              onFocus={onFocus}
            />
          ))}
        </div>
      </section>

      {decisions.length || questions.length ? (
        <section className="tv-section" aria-labelledby={`${uid}-tracking`}>
          <h3 className="tv-eyebrow" id={`${uid}-tracking`}>
            <ListChecks size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>Decisions &amp; open questions</span>
          </h3>
          {decisions.length ? (
            <div className="tv-block" aria-labelledby={`${uid}-decisions`}>
              <h4 className="tv-subhead" id={`${uid}-decisions`}>
                <span>Decisions</span>
                <span className="tv-count">{decisions.length}</span>
              </h4>
              <ul className="tv-list">
                {decisions.map((decision) => (
                  <li key={decision.id} className="tv-decision">
                    <span className="tv-decision-mark" aria-hidden="true">
                      <Check size={12} strokeWidth={2.6} />
                    </span>
                    <span className="tv-item-text">{decision.text}</span>
                    {decision.topicId ? (
                      <span className="tv-tag">{topicTitles.get(decision.topicId) ?? decision.topicId}</span>
                    ) : null}
                    {decision.itemId ? (
                      <button
                        type="button"
                        className="tv-jump"
                        onClick={() => onFocus(decision.itemId!)}
                        aria-label={`Show on board: ${decision.text}`}
                      >
                        Show
                      </button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {questions.length ? (
            <div className="tv-block" aria-labelledby={`${uid}-questions`}>
              <h4 className="tv-subhead" id={`${uid}-questions`}>
                <span>Open questions</span>
                <span className="tv-count">{openQuestions.length}</span>
              </h4>
              {openQuestions.length ? (
                <ul className="tv-list tv-questions">
                  {openQuestions.map((question) => (
                    <QuestionRow
                      key={question.id}
                      question={question}
                      topicTitle={question.topicId ? topicTitles.get(question.topicId) : undefined}
                      onFocus={onFocus}
                    />
                  ))}
                </ul>
              ) : (
                <p className="tv-note">Every question on the board has a matching accepted item.</p>
              )}
              {resolvedQuestions.length ? (
                <details className="tv-resolved">
                  <summary>
                    <MessageCircleQuestion size={13} strokeWidth={1.9} aria-hidden="true" />
                    <span>Resolved questions ({resolvedQuestions.length})</span>
                  </summary>
                  <ul className="tv-list tv-questions">
                    {resolvedQuestions.map((question) => (
                      <QuestionRow
                        key={question.id}
                        question={question}
                        topicTitle={question.topicId ? topicTitles.get(question.topicId) : undefined}
                        onFocus={onFocus}
                      />
                    ))}
                  </ul>
                </details>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="tv-section" aria-labelledby={`${uid}-handoff`}>
        <h3 className="tv-eyebrow" id={`${uid}-handoff`}>
          <FileCheck2 size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>Handoff preparation</span>
          <span className={`tv-badge${handoff.ready ? ' is-ready' : ''}`}>
            {handoff.ready ? 'Accepted only' : 'Not ready'}
          </span>
        </h3>
        <div className="tv-handoff">
          <p className="tv-handoff-lead">
            {handoff.ready
              ? `${plural(handoff.accepted.length, 'accepted item')} ready across ${plural(handoff.sections.length, 'section')}.`
              : 'Accept at least one item to prepare a handoff.'}
          </p>
          {excludedParts.length ? (
            <p className="tv-handoff-excluded">Left out of the handoff: {excludedParts.join(', ')}.</p>
          ) : null}
          {openQuestions.length ? (
            <p className="tv-handoff-warn">
              {plural(openQuestions.length, 'open question')} still unresolved. Resolve them on the board before handing off.
            </p>
          ) : null}
          <button
            type="button"
            className="tv-review"
            onClick={onReview}
            disabled={!handoff.ready}
          >
            <FileCheck2 size={14} strokeWidth={2} aria-hidden="true" />
            <span>Review handoff</span>
          </button>
          <details className="tv-preview">
            <summary>Preview accepted scope</summary>
            {handoff.sections.length ? (
              <div className="tv-preview-body">
                {handoff.sections.map((section) => (
                  <div key={section.topicId} className="tv-preview-section">
                    <h5 className="tv-preview-title">{section.title}</h5>
                    <ul className="tv-preview-list">
                      {section.items.map((item) => (
                        <li key={item.id}>{item.text}</li>
                      ))}
                    </ul>
                  </div>
                ))}
                {handoff.connections.length ? (
                  <div className="tv-preview-section">
                    <h5 className="tv-preview-title">Connections</h5>
                    <ul className="tv-preview-list">
                      {handoff.connections.map((connection) => (
                        <li key={connection.edgeId}>
                          {connection.from} → {connection.to}
                          {connection.label ? ` (${connection.label})` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="tv-note">No accepted items yet.</p>
            )}
          </details>
        </div>
      </section>
    </div>
  );
}
