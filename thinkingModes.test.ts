import assert from 'node:assert/strict';
import test from 'node:test';
import { localDraft } from './localDraft.ts';
import type { Board, Item } from './model.ts';
import { inferIntent, modeGuidance, modePrompt, thinkingQuestions, type ThinkingMode } from './thinkingModes.ts';

const modes: ThinkingMode[] = ['brainstorm', 'challenge', 'architect', 'design', 'build'];

function card(text: string, status = 'accepted', kind = 'feature'): Item {
  return { id: text, text, kind, status, x: 0, y: 0, w: 100, h: 60, color: 'blue' };
}

const board: Board = {
  items: [
    card('Payments', 'deferred'), card('Chat', 'rejected'), card('Email', 'superseded'),
    card('Why now?', 'open', 'question'), card('Field notes'), card('FIELD NOTES!'), card('Trail map'),
  ],
  edges: [],
};

test('design requests with a named subject still route to design', () => {
  for (const request of [
    'design a login screen',
    'design a login page',
    'design the checkout interface',
    'Design an onboarding flow',
    'design the dashboard layout',
    'design a profile view',
    'design a screen',
    'wireframe the checkout page',
  ]) {
    assert.equal(inferIntent(request), 'design', request);
  }
  for (const request of ['design a pricing model', 'designing the schema', 'describe the login screen']) {
    assert.equal(inferIntent(request), 'listen', request);
  }
});

test('listen captures the original request without initiating a conversation', () => {
  assert.deepEqual(thinkingQuestions(board, 'listen'), []);
  assert.equal(modePrompt('listen', 'Keep field notes'), 'Keep field notes');
  assert.match(modeGuidance('listen'), /silent/);
});

test('each mode asks distinct questions about active topics only', () => {
  const first = new Set<string>();
  for (const mode of modes) {
    assert.deepEqual(thinkingQuestions({ items: [], edges: [] }, mode), []);
    const questions = thinkingQuestions(board, mode);
    assert.equal(questions.length, 2);
    assert.match(questions[0], /Field notes/);
    assert.match(questions[1], /Trail map/);
    assert.doesNotMatch(questions.join(' '), /payments|chat|email|why now|database|customer/i);
    first.add(questions[0]);
    assert.match(modeGuidance(mode), /deferred, rejected/);
    assert.ok(modePrompt(mode, 'Field notes').includes('Field notes'));
  }
  assert.equal(first.size, modes.length);
});

test('avoid repeating insight questions or question cards even with different punctuation', () => {
  const [question] = thinkingQuestions(board, 'challenge');
  const existing = question.toUpperCase().replace('?', '!');
  const insight = { summary: '', considerations: [], decisions: [], questions: [existing] };
  for (const input of [{ ...board, insight }, { ...board, items: [...board.items, card(existing, 'open', 'question')] }]) {
    assert.doesNotMatch(thinkingQuestions(input, 'challenge').join(' '), /field notes/i);
  }
});

test('proposals can be explored but are not build scope', () => {
  const input = { items: [card('Voice notes', 'proposed')], edges: [] };
  assert.match(thinkingQuestions(input, 'brainstorm')[0], /Voice notes/);
  assert.deepEqual(thinkingQuestions(input, 'build'), []);
});

test('explicit visual requests route to local drafts without promoting guesses', () => {
  for (const mode of ['architect', 'design'] as const) {
    const draft = localDraft({ items: [], edges: [] }, modePrompt(mode, 'Browser, API'), []);
    assert.ok(draft);
    assert.deepEqual(draft.items.map(item => item.text), ['Browser', 'API']);
    assert.ok(draft.items.every(item => item.status === 'proposed'));
    assert.equal(draft.items[1].visual?.shape, mode === 'architect' ? 'terminal' : 'screen');
  }
});
