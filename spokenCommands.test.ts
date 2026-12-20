// Regressions for spoken handoff parsing, local commands and the main.tsx wiring around them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { detectLocalCommand, isGenericGroupKey, parseSpokenHandoff, resolveSpokenScope } from './handoffScope.ts';
import type { Board, Item } from './model.ts';

const item = (id: string, text: string, extra: Partial<Item> = {}): Item => ({
  id, text, x: 0, y: 0, w: 300, h: 48, color: '#ffffff', kind: 'note', status: 'accepted', presentation: 'loose', ...extra,
});

test('ordinary sentences about sending things are not hijacked as handoffs', () => {
  const sentences = [
    'The volunteer can send the receipt to Claude.',
    'Send it to the printer.',
    'Users can send their notes to Cursor',
    'Let users hand off tasks to Claude Code',
    'We should let people send a summary to codex',
  ];
  for (const sentence of sentences) {
    assert.equal(parseSpokenHandoff(sentence), null, sentence);
    assert.equal(detectLocalCommand(sentence), null, sentence);
  }
});

test('imperative handoffs still parse, including fillers and misheard agent names', () => {
  assert.deepEqual(parseSpokenHandoff('Send the logging flow and the privacy stuff to cloud code'),
    { destination: 'claude-code', targets: ['logging flow', 'privacy stuff'] });
  assert.deepEqual(parseSpokenHandoff('hand this off to codex'), { destination: 'codex', targets: [] });
  assert.deepEqual(parseSpokenHandoff('send it to claude code'), { destination: 'claude-code', targets: [] });
  assert.deepEqual(parseSpokenHandoff('Okay so now send the trust rules to T3 Code'),
    { destination: 't3', targets: ['trust rules'] });
  assert.deepEqual(parseSpokenHandoff('Can you hand this off to Cursor?'), { destination: 'cursor', targets: [] });
  const bare = detectLocalCommand('send to claude code');
  assert.equal(bare?.command, 'handoff');
  assert.equal(bare?.destination, 'claude-code');
  assert.equal(bare?.target, undefined);
});

test('"this thing" and "that thing" are whole-board handoffs', () => {
  assert.deepEqual(parseSpokenHandoff('Hand off this thing to Claude'), { destination: 'claude-code', targets: [] });
  assert.deepEqual(parseSpokenHandoff('Hand off that thing to T3 Code'), { destination: 't3', targets: [] });
  const match = detectLocalCommand('Hand off this thing to Claude');
  assert.equal(match?.command, 'handoff');
  assert.equal(match?.destination, 'claude-code');
  assert.equal(match?.target, undefined);
});

test('"hand off to T3" and "hand over the budget to Codex" do not capture off or over as targets', () => {
  assert.deepEqual(parseSpokenHandoff('hand off to T3'), { destination: 't3', targets: [] });
  assert.deepEqual(parseSpokenHandoff('hand over to Codex'), { destination: 'codex', targets: [] });
  assert.deepEqual(parseSpokenHandoff('hand over the budget to Codex'), { destination: 'codex', targets: ['budget'] });
});

test('trailing politeness does not kill a handoff command', () => {
  assert.deepEqual(parseSpokenHandoff('Send the flow to Claude Code please.'), { destination: 'claude-code', targets: ['flow'] });
  assert.deepEqual(parseSpokenHandoff('send the logging flow to codex, thanks'), { destination: 'codex', targets: ['logging flow'] });
  assert.deepEqual(parseSpokenHandoff('hand off the budget to Claude now'), { destination: 'claude-code', targets: ['budget'] });
  assert.equal(detectLocalCommand('Send the flow to Claude Code please.')?.command, 'handoff');
});

test('go to / focus on only zooms when exactly one card matches', () => {
  const board = [item('a', 'Borrow request'), item('b', 'Borrow approval'), item('c', 'Checkout desk')];
  assert.equal(detectLocalCommand('go to the market', board), null);
  assert.equal(detectLocalCommand('focus on the borrow', board), null);
  assert.equal(detectLocalCommand('take me to the borrow', board), null);
  const one = detectLocalCommand('take me to the checkout desk', board);
  assert.deepEqual(one, { command: 'zoom-to', target: 'checkout desk' });
  assert.equal(detectLocalCommand('go to the market'), null);
});

test('outline group keys from uid("group") and uuids get the numbered label', () => {
  assert.equal(isGenericGroupKey('group-3f2a9c1e-7b4d-4e8a-9f10-2c3d4e5f6a7b'), true);
  assert.equal(isGenericGroupKey('group-m1abc2-x9y8z7'), true);
  assert.equal(isGenericGroupKey('3f2a9c1e-7b4d-4e8a-9f10-2c3d4e5f6a7b'), true);
  assert.equal(isGenericGroupKey('g1'), true);
  assert.equal(isGenericGroupKey('g12-3'), true);
  assert.equal(isGenericGroupKey('privacy'), false);
  assert.equal(isGenericGroupKey('safety'), false);
  assert.equal(isGenericGroupKey('groups'), false);
});

function flowStep(id: string, text: string, x: number): Item {
  return item(id, text, { x, y: 400, w: 220, h: 96, kind: 'action', presentation: 'diagram' });
}

test('a split-turn heading takes its steps from the utterances that follow it', () => {
  const board: Board = {
    items: [
      flowStep('a', 'People arrive at the gate', 0), flowStep('b', 'Volunteers check tickets', 292),
      flowStep('c', 'Everyone gets a wristband', 584), flowStep('d', 'Find your seat', 876),
    ],
    edges: [
      { id: 'e1', from: 'a', to: 'b', label: 'then' }, { id: 'e2', from: 'b', to: 'c', label: 'then' },
      { id: 'e3', from: 'c', to: 'd', label: 'then' },
    ],
  };
  const said = ['Now the game day flow.', 'People arrive at the gate, volunteers check tickets, everyone gets a wristband, find your seat.'];
  const { ids, missing } = resolveSpokenScope(board, ['game day flow'], said);
  assert.deepEqual(missing, []);
  assert.deepEqual(ids.sort(), ['a', 'b', 'c', 'd']);
});

test('a split-turn heading falls back to the flow chain nearest it when the steps are paraphrased', () => {
  const board: Board = {
    items: [
      flowStep('x', 'Unrelated pricing note', 0),
      flowStep('a', 'Attendee arrives', 0), flowStep('b', 'Pass is inspected', 292), flowStep('c', 'Band is issued', 584),
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b', label: 'then' }, { id: 'e2', from: 'b', to: 'c', label: 'then' }],
  };
  const said = ['Now the game day flow.', 'People show up, staff look at passes, everyone gets a band.'];
  const { ids, missing } = resolveSpokenScope(board, ['game day flow'], said);
  assert.deepEqual(missing, []);
  assert.deepEqual(ids.sort(), ['a', 'b', 'c']);
});

test('a heading followed only by a handoff command does not borrow unrelated steps', () => {
  const board: Board = {
    items: [flowStep('a', 'People arrive at the gate', 0), flowStep('b', 'Volunteers check tickets', 292)],
    edges: [{ id: 'e1', from: 'a', to: 'b', label: 'then' }],
  };
  const said = ['Now the game day flow.', 'Send the game day flow to Claude Code.'];
  const { missing } = resolveSpokenScope(board, ['game day flow'], said);
  assert.deepEqual(missing, ['game day flow']);
});

test('a target named by a grouping in flight resolves only once the group exists', () => {
  const before: Board = {
    items: [
      item('phone', 'Every new user verifies their phone number', { x: 0, y: 0 }),
      item('five', 'First five borrows are limited to small tools', { x: 0, y: 90 }),
    ],
    edges: [],
  };
  const after: Board = { items: before.items.map(entry => ({ ...entry, group: 'safety' })), edges: [] };
  assert.deepEqual(resolveSpokenScope(before, ['safety stuff']).missing, ['safety stuff']);
  const settled = resolveSpokenScope(after, ['safety stuff']);
  assert.deepEqual(settled.missing, []);
  assert.deepEqual(settled.ids.sort(), ['five', 'phone']);
});

// main.tsx renders on import, so its handlers and reducer are checked from source.
const mainSource = readFileSync(new URL('./main.tsx', import.meta.url), 'utf8');

function functionBody(name: string): string {
  const start = mainSource.search(new RegExp(`(?:function|const) ${name}\\b`));
  assert.ok(start >= 0, `main.tsx defines ${name}`);
  const open = mainSource.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < mainSource.length; i++) {
    if (mainSource[i] === '{') depth++;
    else if (mainSource[i] === '}' && --depth === 0) return mainSource.slice(open, i + 1);
  }
  throw new Error(`unclosed body for ${name}`);
}

test('undo, redo and delete clear a queued voice cleanup', () => {
  for (const name of ['doUndo', 'doRedo']) {
    assert.match(functionBody(name), /pendingCleanup\.current = null/, `${name} clears pendingCleanup`);
  }
  const dispatchBody = functionBody('dispatchUtterance');
  const branch = dispatchBody.slice(dispatchBody.indexOf("if (command === 'undo'"));
  assert.match(branch.slice(0, 260), /pendingCleanup\.current = null/, 'undo/redo/delete commands clear pendingCleanup');
});

test('thought results apply even when their transcript entry was cleared', () => {
  const applied = mainSource.slice(mainSource.indexOf("case 'thought-applied'"), mainSource.indexOf("case 'thought-failed'"));
  assert.doesNotMatch(applied, /if \(index < 0\) return state;/);
  assert.match(applied, /index < 0\s*\?\s*doc\.transcript/);
  const stopped = mainSource.slice(mainSource.indexOf("case 'thought-failed'"), mainSource.indexOf("case 'insight-set'"));
  assert.doesNotMatch(stopped, /!doc\.transcript\.some\(/);
});

test('switching to the already-active board returns early', () => {
  const body = functionBody('handleSwitchBoard');
  const early = body.indexOf('if (id === latestRef.current.activeId) return;');
  assert.ok(early >= 0, 'early return on the active board');
  assert.ok(early < body.indexOf('interrupt(true)'), 'returns before interrupting the studio');
  assert.ok(early < body.indexOf('stopListening'), 'returns before stopping the microphone');
});

test('a handoff spoken while the studio is busy keeps its targets and resolves them when idle', () => {
  const idle = functionBody('handleStudioIdle');
  assert.match(idle, /pending\.targets/);
  assert.match(idle, /resolveSpokenScope\(/);
  const open = functionBody('openHandoff');
  assert.match(open, /targets, transcript/);
  const dispatchBody = functionBody('dispatchUtterance');
  assert.match(dispatchBody, /openHandoff\(destination, targets, /);
});
