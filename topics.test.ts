import assert from 'node:assert/strict';
import test from 'node:test';
import type { Board, Item } from './model.ts';
import {
  analyzeBoard,
  edgesBetweenTopics,
  prepareHandoff,
  recognizeTopics,
  summarize,
  topicForItem,
  type BoardAnalysis,
} from './topics.ts';

function card(id: string, text: string, status: string, kind: string, x = 0): Item {
  return { id, text, x, y: 0, w: 200, h: 90, kind, status, color: '#ffffff' };
}

function fixture(): Board {
  return {
    items: [
      card('a1', 'Teachers upload assignments for their classes', 'accepted', 'action', 0),
      card('a2', 'Teachers grade assignments in the class feed', 'accepted', 'action', 240),
      card('a3', 'Should teachers upload grades to the district office?', 'open', 'question', 480),
      card('p1', 'Teachers export grade reports', 'proposed', 'feature', 720),
      card('b1', "Let's use Stripe for billing", 'accepted', 'note', 0),
      card('b2', 'Billing invoices arrive by email', 'accepted', 'note', 240),
      card('b3', 'Billing reminders through SMS', 'proposed', 'feature', 480),
      card('b4', 'Billing analytics dashboard', 'deferred', 'feature', 720),
      card('c1', 'Teachers use Stripe for payroll', 'rejected', 'note', 960),
      card('c2', 'Billing via Bitcoin', 'superseded', 'note', 1200),
    ],
    edges: [
      { id: 'e-in', from: 'a1', to: 'a2', label: 'feeds' },
      { id: 'e-cross', from: 'a2', to: 'b2', label: 'notifies' },
      { id: 'e-proposed', from: 'b2', to: 'b3' },
      { id: 'e-retired', from: 'c1', to: 'a1' },
    ],
    insight: {
      summary: 'ignored by topics',
      decisions: ["Let's use Stripe for billing", 'Send invoices by email'],
      questions: [
        'Should teachers upload grades to the district office?',
        'Will billing invoices arrive by email?',
        'What about payroll?',
      ],
      considerations: [],
    },
  };
}

test('topics cluster related live items, skip retired ones and keep titles from the board', () => {
  const board = fixture();
  const before = structuredClone(board);
  const topics = recognizeTopics(board);
  assert.deepEqual(board, before);
  assert.equal(topics.length, 2);

  const teaching = topics[0];
  const billing = topics[1];
  assert.equal(teaching.title, 'Teachers');
  assert.equal(billing.title, 'Billing');
  assert.deepEqual(teaching.itemIds, ['a1', 'a2', 'a3', 'p1']);
  assert.deepEqual(billing.itemIds, ['b1', 'b2', 'b3', 'b4']);
  assert.deepEqual(teaching.acceptedIds, ['a1', 'a2']);
  assert.deepEqual(teaching.openIds, ['a3']);
  assert.deepEqual(teaching.proposedIds, ['p1']);
  assert.deepEqual(billing.deferredIds, ['b4']);

  for (const topic of topics) {
    assert.ok(topic.title.length > 0);
    assert.ok(topic.keywords.every(keyword => board.items.some(item => item.text.toLowerCase().includes(keyword))));
    for (const id of topic.itemIds) {
      const item = board.items.find(entry => entry.id === id)!;
      assert.ok(item.status !== 'rejected' && item.status !== 'superseded');
    }
  }
  assert.equal(topicForItem(topics, 'a3')?.id, teaching.id);
  assert.equal(topicForItem(topics, 'c1'), undefined);
});

test('cross-topic edges become directed links with labels, internal and retired edges do not', () => {
  const board = fixture();
  const topics = recognizeTopics(board);
  const [teaching, billing] = topics;
  assert.deepEqual(teaching.links.map(link => [link.edgeId, link.direction, link.otherTopicId, link.otherTitle]), [
    ['e-cross', 'out', billing.id, 'Billing'],
  ]);
  assert.deepEqual(billing.links.map(link => [link.edgeId, link.direction, link.otherTopicId, link.otherTitle]), [
    ['e-cross', 'in', teaching.id, 'Teachers'],
  ]);
  assert.equal(teaching.links[0].label, 'notifies');
  assert.equal(teaching.links[0].fromText, 'Teachers grade assignments in the class feed');
  assert.equal(teaching.links[0].toText, 'Billing invoices arrive by email');
  assert.deepEqual(edgesBetweenTopics(board, topics).map(entry => entry.edge.id), ['e-cross']);
});

test('explicit groups merge items that share no keywords, while edges stay links between topics', () => {
  const board: Board = {
    items: [
      { ...card('x', 'Alpha launch party', 'accepted', 'note'), group: 'g1' },
      { ...card('y', 'Completely unrelated wording', 'proposed', 'note'), group: 'g1' },
      card('z', 'Zebra crossings', 'accepted', 'note'),
      card('w', 'Marsupial habitats', 'accepted', 'note'),
    ],
    edges: [{ id: 'zw', from: 'z', to: 'w', label: 'links' }],
  };
  const topics = recognizeTopics(board);
  assert.equal(topics.length, 3);
  const merged = topics.find(topic => topic.itemIds.includes('x'))!;
  assert.deepEqual(merged.itemIds, ['x', 'y']);
  const linked = topics.find(topic => topic.itemIds.includes('z'))!;
  const other = topics.find(topic => topic.itemIds.includes('w'))!;
  assert.notEqual(linked.id, other.id);
  assert.deepEqual(linked.links.map(link => [link.edgeId, link.otherTopicId, link.direction, link.label]), [
    ['zw', other.id, 'out', 'links'],
  ]);
  assert.deepEqual(other.links.map(link => [link.edgeId, link.otherTopicId, link.direction, link.label]), [
    ['zw', linked.id, 'in', 'links'],
  ]);
});

test('common words across a long board do not collapse every item into one topic', () => {
  const board: Board = {
    items: [
      card('1', 'Shared alpha billing flow', 'accepted', 'action'),
      card('2', 'Shared beta billing flow', 'accepted', 'action'),
      card('3', 'Shared gamma billing flow', 'accepted', 'action'),
      card('4', 'Shared delta billing flow', 'accepted', 'action'),
      card('5', 'Shared epsilon billing flow', 'accepted', 'action'),
      card('6', 'Shared zeta billing flow', 'accepted', 'action'),
    ],
    edges: [],
  };
  const topics = recognizeTopics(board);
  assert.equal(topics.length, 1);
  assert.deepEqual(topics[0].itemIds, ['1', '2', '3', '4', '5', '6']);
  assert.equal(topics[0].title, 'Shared');

  const mixed: Board = {
    items: [
      card('1', 'Shared billing onboarding wizard', 'accepted', 'action'),
      card('2', 'Shared billing tax receipts', 'accepted', 'action'),
      card('3', 'Shared billing invoice archive', 'accepted', 'action'),
      card('4', 'Shared export keyboard shortcuts', 'accepted', 'action'),
      card('5', 'Shared export background queue', 'accepted', 'action'),
      card('6', 'Shared export offline bundle', 'accepted', 'action'),
    ],
    edges: [],
  };
  const split = recognizeTopics(mixed);
  assert.equal(split.length, 2);
  assert.deepEqual(split.map(topic => topic.itemIds.length).sort(), [3, 3]);
  assert.deepEqual(split.map(topic => topic.title).sort(), ['Billing', 'Export']);
});

test('decisions come only from accepted items and insight, deduplicated and tied to topics', () => {
  const analysis = analyzeBoard(fixture());
  const billing = analysis.topics[1];
  assert.deepEqual(analysis.decisions.map(decision => [decision.text, decision.source, decision.topicId ?? null]), [
    ["Let's use Stripe for billing", 'item', billing.id],
    ['Send invoices by email', 'insight', billing.id],
  ]);
  const withoutInsight = analyzeBoard({ ...fixture(), insight: undefined });
  assert.deepEqual(withoutInsight.decisions.map(decision => decision.text), ["Let's use Stripe for billing"]);
  const rejectedOnly = analyzeBoard({
    items: [card('r', "Let's use Stripe for billing", 'rejected', 'note'), card('p', 'We decided to ship fast', 'proposed', 'note')],
    edges: [],
  });
  assert.deepEqual(rejectedOnly.decisions, []);
});

test('open questions track unresolved items and insight questions, and resolve against accepted content', () => {
  const analysis = analyzeBoard(fixture());
  const teaching = analysis.topics[0];
  assert.deepEqual(
    analysis.questions.map(question => [question.text, question.source, question.resolved, question.resolvedBy ?? null]),
    [
      ['Should teachers upload grades to the district office?', 'item', false, null],
      ['What about payroll?', 'insight', false, null],
      ['Will billing invoices arrive by email?', 'insight', true, 'Billing invoices arrive by email'],
    ],
  );
  assert.equal(analysis.questions[0].itemId, 'a3');
  assert.equal(analysis.questions[0].topicId, teaching.id);
  assert.equal(analysis.questions[2].resolvedById, 'b2');
  assert.equal(analysis.questions.filter(question => question.text.includes('district office')).length, 1);
});

test('product summary is assembled only from accepted item text and reports live counts', () => {
  const board = fixture();
  const topics = recognizeTopics(board);
  const summary = summarize(board, topics);
  assert.deepEqual(summary.sections.map(section => [section.heading, section.items.length]), [
    ['What it does', 2],
    ['Decisions', 1],
    ['Notes', 1],
  ]);
  assert.equal(summary.counts.accepted, 4);
  assert.equal(summary.counts.open, 1);
  assert.equal(summary.counts.proposed, 2);
  assert.equal(summary.counts.deferred, 1);
  assert.equal(summary.counts.rejected, 1);
  assert.equal(summary.counts.superseded, 1);
  assert.equal(summary.counts.topics, 2);
  const acceptedTexts = board.items.filter(item => item.status === 'accepted').map(item => item.text);
  const sentences = summary.text.split(/(?<=\.)\s+/);
  assert.equal(sentences.length, 4);
  for (const sentence of sentences) {
    const source = acceptedTexts.find(text => sentence === `${text}.` || sentence === text);
    assert.ok(source, `unexpected summary sentence: ${sentence}`);
  }
  for (const item of board.items.filter(entry => entry.status !== 'accepted')) {
    assert.ok(!summary.text.includes(item.text), `non-accepted text leaked: ${item.text}`);
  }
  const empty = summarize({ items: [card('o', 'Should we ship?', 'open', 'question')], edges: [] });
  assert.equal(empty.text, '');
  assert.deepEqual(empty.sections, []);
  assert.equal(empty.counts.accepted, 0);
});

test('handoff preparation includes accepted items only and lists unresolved questions separately', () => {
  const board = fixture();
  const handoff = prepareHandoff(board);
  assert.equal(handoff.ready, true);
  assert.deepEqual(handoff.accepted.map(item => item.id), ['a1', 'a2', 'b1', 'b2']);
  assert.deepEqual(handoff.sections.map(section => [section.title, section.items.map(item => item.id)]), [
    ['Teachers', ['a1', 'a2']],
    ['Billing', ['b1', 'b2']],
  ]);
  assert.deepEqual(handoff.connections.map(connection => connection.edgeId), ['e-in', 'e-cross']);
  assert.equal(handoff.connections[1].label, 'notifies');
  assert.deepEqual(handoff.decisions.map(decision => decision.text), ["Let's use Stripe for billing", 'Send invoices by email']);
  assert.deepEqual(handoff.openQuestions.map(question => question.text), [
    'Should teachers upload grades to the district office?',
    'What about payroll?',
  ]);
  assert.deepEqual(handoff.excluded, { open: 1, proposed: 2, deferred: 1, rejected: 1, superseded: 1 });

  const acceptedTexts = handoff.accepted.map(item => item.text);
  for (const text of acceptedTexts) {
    assert.ok(handoff.text.includes(text));
  }
  for (const item of board.items.filter(entry => entry.status !== 'accepted')) {
    assert.ok(!handoff.text.includes(item.text), `non-accepted item leaked into handoff: ${item.text}`);
  }
  assert.ok(!handoff.text.includes('What about payroll?'));
  assert.ok(!handoff.text.includes('Should teachers upload grades'));
  assert.ok(handoff.lines.includes('Accepted items: 4'));
});

test('handoff is not ready without accepted items, and accepted-only boards still produce one section', () => {
  const none: Board = {
    items: [card('o', 'Should we ship?', 'open', 'question'), card('p', 'Add dark mode', 'proposed', 'feature')],
    edges: [{ id: 'e', from: 'o', to: 'p' }],
  };
  const notReady = prepareHandoff(none);
  assert.equal(notReady.ready, false);
  assert.deepEqual(notReady.accepted, []);
  assert.deepEqual(notReady.sections, []);
  assert.deepEqual(notReady.connections, []);
  assert.ok(!notReady.text.includes('Add dark mode'));
  assert.ok(!notReady.text.includes('Should we ship?'));

  const ready: Board = {
    items: [card('a', 'Fast checkout', 'accepted', 'feature'), card('b', 'Slow reports', 'proposed', 'feature')],
    edges: [{ id: 'e', from: 'a', to: 'b' }],
  };
  const prepared = prepareHandoff(ready);
  assert.equal(prepared.ready, true);
  assert.deepEqual(prepared.sections.map(section => section.items.map(item => item.id)), [['a']]);
  assert.deepEqual(prepared.connections, []);
  assert.ok(prepared.text.includes('Fast checkout'));
  assert.ok(!prepared.text.includes('Slow reports'));
});

test('analysis is deterministic, does not mutate the board and handles empty boards', () => {
  const board = fixture();
  const before = structuredClone(board);
  const first = analyzeBoard(board);
  const second: BoardAnalysis = analyzeBoard(board);
  assert.deepEqual(first, second);
  assert.deepEqual(board, before);
  assert.deepEqual(first.topics.map(topic => topic.id), ['topic-1', 'topic-2']);

  const empty = analyzeBoard({ items: [], edges: [] });
  assert.deepEqual(empty.topics, []);
  assert.deepEqual(empty.decisions, []);
  assert.deepEqual(empty.questions, []);
  assert.equal(empty.summary.text, '');
  assert.equal(empty.handoff.ready, false);
  assert.deepEqual(empty.handoff.excluded, { open: 0, proposed: 0, deferred: 0, rejected: 0, superseded: 0 });
});
