// Regressions from the recorded "Shed" tool-library session (Spoke-test-2026-12-19T20-36-45-064Z).
import assert from 'node:assert/strict';
import test from 'node:test';
import { gatherGroups, presentCapture } from './capture.ts';
import { parseSpokenHandoff, resolveSpokenScope } from './handoffScope.ts';
import { scope, type Board, type Item } from './model.ts';
import { applyStudioPlan, capturePlan, emptyInsight, isAgentHandoff, type StudioPlan, type StudioRequest } from './studio.ts';
import { displayItem } from './visual.ts';
import { revisedWords } from './speechDraft.ts';

const item = (id: string, text: string, extra: Partial<Item> = {}): Item => ({
  id, text, x: 0, y: 0, w: 300, h: 48, color: '#ffffff', kind: 'note', status: 'accepted', presentation: 'loose', ...extra,
});

const shed: Board = {
  items: [
    item('title', 'Shed — neighborhood tool library', { kind: 'goal', h: 76 }),
    item('problem', "Problem: everyone owns a drill they've used twice, and nobody knows who has one", { y: 120, h: 76 }),
    item('home', "Home screen: Map of nearby tools (top); Search bar; Tool card: photo; Tool card: owner's first name; Tool card: walking time; Tool card: borrow button",
      { x: 420, w: 360, h: 260, kind: 'feature', presentation: undefined, visual: { shape: 'screen', lines: ['Map of nearby tools (top)'] } }),
  ],
  edges: [],
};

const request = (text: string, board: Board = shed, context: string[] = []): StudioRequest =>
  ({ engine: 'nexus', text, board, context, preview: false, selected: [] });

const plan = (patches: StudioPlan['patches'], layout: StudioPlan['layout'] = []): StudioPlan =>
  ({ patches, layout, insight: emptyInsight(), confidence: 0.9 });

test('a heading-only phrase cannot invent a whole flow', () => {
  const invented = plan([
    { op: 'add', text: 'Borrow request: pick up and return times', kind: 'action', ref: 'n1' },
    { op: 'add', text: 'Request sent to owner', kind: 'action', ref: 'n2' },
    { op: 'add', text: 'Owner approves or declines', kind: 'decision', ref: 'n3' },
    { op: 'add', text: 'Declined — borrower is told', kind: 'action', ref: 'n4' },
    { op: 'add', text: 'Pickup and handover arranged', kind: 'action', ref: 'n5' },
    { op: 'add', text: 'Tool returned', kind: 'action', ref: 'n6' },
    { op: 'connect', from: 'home', to: 'n1' }, { op: 'connect', from: 'n1', to: 'n2' }, { op: 'connect', from: 'n2', to: 'n3' },
    { op: 'connect', from: 'n3', to: 'n4', label: 'declined' }, { op: 'connect', from: 'n3', to: 'n5' }, { op: 'connect', from: 'n5', to: 'n6' },
  ], [{ id: 'n1', x: 900, visual: { shape: 'screen', lines: ['Pick up time', 'Return time', 'Send request'] } }]);
  const context = ['User: distance and a borrow button.', 'User: Actually no, drop distance from the card, show the walking time instead.'];
  const guarded = capturePlan(request('No, the borrowing flow.', shed, context), invented);
  assert.equal(guarded.patches.filter(patch => patch.op === 'add').length, 0);
  assert.equal(guarded.patches.filter(patch => patch.op === 'connect').length, 0);
  assert.deepEqual(guarded.layout, []);

  const heading = capturePlan(request('No, the borrowing flow.', shed, context), plan([{ op: 'add', text: 'Borrowing flow', kind: 'note', ref: 'h' }]));
  assert.equal(heading.patches.length, 1);
});

test('the steps the speaker lists are kept and chained', () => {
  const said = plan([
    { op: 'add', text: 'Request', kind: 'action', ref: 'a' },
    { op: 'add', text: 'Owner approves', kind: 'action', ref: 'b' },
    { op: 'add', text: 'Pickup', kind: 'action', ref: 'c' },
    { op: 'connect', from: 'a', to: 'b', label: 'then' },
    { op: 'connect', from: 'b', to: 'c', label: 'then' },
  ]);
  const kept = capturePlan(request('Request then owner approves then pickup', shed, ['User: Now the borrowing flow.']), said);
  assert.equal(kept.patches.length, 5);
});

test('a spoken send command never becomes a board note', () => {
  const text = 'Only the bo send only the borrowing flow and the trust rules to T three code.';
  const note = plan([{ op: 'add', text: 'Handoff to T3 Code: send only the borrowing flow and the trust rules', kind: 'note' }]);
  assert.equal(capturePlan(request(text), note).patches.length, 0);
  assert.deepEqual(parseSpokenHandoff(text), { destination: 't3', targets: ['borrowing flow', 'trust rules'] });
  assert.deepEqual(parseSpokenHandoff('Send this to my Cursor.'), { destination: 'cursor', targets: [] });
  assert.equal(parseSpokenHandoff('The app should send reminders to borrowers'), null);
});

function flowBoard(): Board {
  const step = (id: string, text: string, x: number) => item(id, text, { x, y: 400, w: 220, h: 96, kind: 'action', presentation: 'diagram' });
  return {
    items: [...shed.items, step('req', 'Request', 0), step('own', 'Owner approves', 292), step('pick', 'Pickup', 584), step('ret', 'Return', 876),
      step('rate', 'Both people rate each other', 1168)],
    edges: [
      { id: 'e1', from: 'req', to: 'own', label: 'then' }, { id: 'e2', from: 'own', to: 'pick', label: 'then' },
      { id: 'e3', from: 'pick', to: 'ret', label: 'then' }, { id: 'e4', from: 'ret', to: 'rate', label: 'then' },
    ],
  };
}

const overlapping = (board: Board) => board.items.some((a, i) => board.items.slice(i + 1).some(b =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));

test('a step put between two steps lands between them and pushes the rest of the flow right', () => {
  const before = flowBoard();
  const after = applyStudioPlan(before, capturePlan(request('Hmm wait, put a photo check between pickup and return.', before), plan([
    { op: 'add', text: 'Photo check', kind: 'action', ref: 'p' },
    { op: 'disconnect', from: 'pick', to: 'ret' },
    { op: 'connect', from: 'pick', to: 'p', label: 'then' },
    { op: 'connect', from: 'p', to: 'ret', label: 'then' },
  ]))).board;
  const shown = presentCapture(before, after, 'Hmm wait, put a photo check between pickup and return.', 'adaptive', []);
  const at = (id: string) => shown.items.find(entry => entry.id === id)!;
  const photo = shown.items.find(entry => entry.text === 'Photo check')!;
  assert.equal(photo.presentation, 'diagram');
  assert.ok(photo.x > at('pick').x + at('pick').w, 'photo check sits right of pickup');
  assert.ok(photo.x + photo.w < at('ret').x, 'return moved right to make room');
  assert.ok(at('ret').x + at('ret').w < at('rate').x, 'later steps keep their order');
  assert.ok(Math.abs(photo.y + photo.h / 2 - (at('pick').y + at('pick').h / 2)) < 2, 'stays on the flow row');
  assert.equal(overlapping(shown), false);
});

test('a next step continues the flow and a rule sits under the step it governs', () => {
  const before = flowBoard();
  const speech = 'One thing that matters a lot, owner always have to approve. Nothing gets auto approved ever.';
  const after = applyStudioPlan(before, capturePlan(request(speech, before), plan([
    { op: 'add', text: 'Owner always approves — nothing is ever auto-approved', kind: 'constraint', ref: 'r' },
    { op: 'connect', from: 'r', to: 'own', label: 'applies to' },
  ]))).board;
  const shown = presentCapture(before, after, speech, 'adaptive', []);
  const rule = shown.items.find(entry => entry.kind === 'constraint')!;
  const owner = shown.items.find(entry => entry.id === 'own')!;
  assert.equal(rule.x, owner.x);
  assert.ok(rule.y > owner.y + owner.h && rule.y < owner.y + owner.h + 80);
  assert.equal(overlapping(shown), false);

  const next = applyStudioPlan(before, capturePlan(request('then they leave a review', before), plan([
    { op: 'add', text: 'Leave a review', kind: 'action', ref: 'v' },
    { op: 'connect', from: 'rate', to: 'v', label: 'then' },
  ]))).board;
  const continued = presentCapture(before, next, 'then they leave a review', 'adaptive', []);
  const review = continued.items.find(entry => entry.text === 'Leave a review')!;
  const rate = continued.items.find(entry => entry.id === 'rate')!;
  assert.ok(review.x > rate.x + rate.w && Math.abs(review.y + review.h / 2 - (rate.y + rate.h / 2)) < 2);
});

test('grouping by voice names the group and gathers its members', () => {
  const before: Board = { items: [...flowBoard().items,
    item('phone', 'Every new user verifies their phone number', { x: 420, y: 700 }),
    item('five', 'First five borrows are limited to small tools', { x: 420, y: 780 }),
    item('free', 'Shed stays free — no credits or marketplace mechanics', { x: 1400, y: 60 }),
  ], edges: flowBoard().edges };
  const speech = 'Group everything about trust together.';
  const result = applyStudioPlan(before, capturePlan(request(speech, before), plan([{ op: 'group', ids: ['phone', 'five', 'free'] }]))).board;
  assert.deepEqual(result.items.filter(entry => entry.group).map(entry => entry.group), ['trust', 'trust', 'trust']);
  const shown = gatherGroups(before, result);
  const members = shown.items.filter(entry => entry.group === 'trust').sort((a, b) => a.y - b.y);
  assert.equal(new Set(members.map(entry => entry.x)).size, 1);
  for (let i = 1; i < members.length; i++) assert.ok(members[i].y - (members[i - 1].y + members[i - 1].h) <= 40);
  assert.equal(overlapping(shown), false);

  const { ids, missing } = resolveSpokenScope(shown, ['borrowing flow', 'trust rules']);
  assert.deepEqual(missing, ['borrowing flow']);
  assert.deepEqual(scope(shown, ids).items.map(entry => entry.id).sort(), ['five', 'free', 'phone']);
  const withHeading: Board = { items: [...shown.items, item('bf', 'Borrowing flow', { x: 0, y: 340 })],
    edges: [...shown.edges, { id: 'h', from: 'bf', to: 'req' }] };
  const scoped = resolveSpokenScope(withHeading, ['borrowing flow', 'trust rules']);
  assert.deepEqual(scoped.missing, []);
  assert.deepEqual(scoped.ids.sort(), ['bf', 'five', 'free', 'own', 'phone', 'pick', 'rate', 'req', 'ret']);
});

test('screens show their fields in the body and physical steps are not drawn as terminals', () => {
  const shown = displayItem(shed.items[2]);
  assert.equal(shown.text, 'Home screen');
  assert.deepEqual(shown.visual?.lines, ['Map of nearby tools (top)', 'Search bar',
    "Tool card: photo, owner's first name, walking time, borrow button"]);
  const step = item('s', 'Request sent to owner', { visual: { shape: 'terminal', lines: ['Request to owner'] } });
  assert.equal(displayItem(step).visual?.shape, 'card');
  const api = item('a', 'API', { visual: { shape: 'terminal', lines: ['Borrow requests'] } });
  assert.equal(displayItem(api), api);
});

test('the live caption flags words the recognizer rewrote', () => {
  let marks = revisedWords('', 'Who on their street has a', new Set());
  marks = revisedWords('Who on their street has a', 'Who on this sheet has a letter', marks);
  assert.deepEqual([...marks].sort(), [2, 3]);
  marks = revisedWords('Who on this sheet has a letter', 'Who on this sheet has a letter?', marks);
  assert.deepEqual([...marks].sort(), [2, 3]);
  assert.equal(revisedWords('Okay so the', 'Okay, so the idea', new Set()).size, 0);
});

test('asking why an idea was dropped recalls the sentence that dropped it', async () => {
  const { linkDecision, recallContext } = await import('./projectMemory.ts');
  const points = item('pts', 'Point system: earn credits by lending', { status: 'proposed' });
  const proposed: Board = { items: [...shed.items, points], edges: [] };
  const dropped: Board = { items: [...shed.items, { ...points, status: 'rejected' },
    item('free', 'Keep Shed free — no marketplace mechanics', { kind: 'constraint' })], edges: [] };
  const entry = { id: '21', text: 'Mm no, scratch that. That turns into a marketplace. Keep it free.', changed: true };
  const memory = linkDecision({ board: proposed, transcript: [] }, dropped, entry);
  const doc = { board: dropped, transcript: [entry], memory };
  assert.match(recallContext(doc, 'But why did we decide against the point again?', [], []).join(), /marketplace/);
  const plan = capturePlan(request('But why did we decide against the point again?', dropped),
    { patches: [{ op: 'decision', text: 'Point system rejected' }], layout: [], confidence: 1,
      insight: { ...emptyInsight(), answer: 'It turns Shed into a marketplace.' } });
  assert.equal(plan.patches.length, 0);
  assert.equal(plan.insight.answer, 'It turns Shed into a marketplace.');
});

test('a named flow listed with commas keeps its sequence links', () => {
  const said = plan([
    { op: 'add', text: 'Attendee shows the claim code', kind: 'action', ref: 'a' },
    { op: 'add', text: 'Volunteer checks ID', kind: 'action', ref: 'b' },
    { op: 'add', text: 'Item is released', kind: 'action', ref: 'c' },
    { op: 'connect', from: 'a', to: 'b', label: 'then' },
    { op: 'connect', from: 'b', to: 'c', label: 'then' },
  ]);
  const text = 'Different thing, the hand back flow. Attendee shows the claim code, volunteer checks ID, item is released.';
  const kept = capturePlan(request(text), said);
  assert.equal(kept.patches.filter(patch => patch.op === 'connect').length, 2);
  assert.equal(parseSpokenHandoff(text), null);
});

test('spoken handoffs work without "only" and with common mishearings of the agent name', () => {
  assert.deepEqual(parseSpokenHandoff('Send the hand back flow and the privacy stuff to cloud code.'),
    { destination: 'claude-code', targets: ['hand back flow', 'privacy stuff'] });
  assert.deepEqual(parseSpokenHandoff('hand this off to codex'), { destination: 'codex', targets: [] });
  assert.equal(parseSpokenHandoff('Hand the receipt to the customer.'), null);
  const kept = capturePlan(request('Send the hand back flow and the privacy stuff to cloud code.'),
    plan([{ op: 'add', text: 'Send to Claude Code', kind: 'note', ref: 'n1' }]));
  assert.equal(kept.patches.length, 0);
});

test('a grouping command that groups nothing explains why', () => {
  const none = capturePlan(request('Group all the privacy stuff together.'), plan([]));
  assert.match(none.insight.answer ?? '', /privacy/);
  const done = capturePlan(request('Group all the privacy stuff together.'), plan([{ op: 'group', ids: ['home'], name: 'Privacy' }]));
  assert.equal(done.insight.answer, undefined);
});

test('a grouping command survives spoken fillers and punctuation', () => {
  const before: Board = { items: [item('a', 'Login screen', { x: 0, y: 0 }), item('b', 'Password reset', { x: 0, y: 80 })], edges: [] };
  for (const speech of ['Okay, group these', 'Alright, group these', 'Right, group these', 'Yeah, group these', 'Okay, so group these']) {
    const kept = capturePlan(request(speech, before), plan([{ op: 'group', ids: ['a', 'b'], name: 'Login' }]));
    assert.equal(kept.patches.filter(patch => patch.op === 'group').length, 1, speech);
  }
  const named = capturePlan(request('So, group the login stuff together', before), plan([{ op: 'group', ids: ['a', 'b'] }]));
  const group = named.patches.find(patch => patch.op === 'group');
  assert.deepEqual(group && group.op === 'group' ? [group.ids, group.name] : null, [['a', 'b'], 'login']);
  const statement = capturePlan(request('Users can group saved cards into collections.', before), plan([{ op: 'group', ids: ['a', 'b'] }]));
  assert.equal(statement.patches.some(patch => patch.op === 'group'), false);
});

test('handoff commands with a trailing please are treated as commands, not lost', () => {
  const text = 'Send the flow to t3 code please.';
  assert.equal(parseSpokenHandoff(text) !== null, true);
  assert.equal(isAgentHandoff(text), true);
  assert.equal(isAgentHandoff('Send this to T3 Code'), true);
  assert.equal(isAgentHandoff('Users can send this to codex'), false);
  assert.equal(isAgentHandoff('The app should send reminders to borrowers'), false);
  const kept = capturePlan(request(text), plan([{ op: 'add', text: 'Handoff to T3 Code: send the flow', kind: 'note', ref: 'n1' }]));
  assert.deepEqual(kept.patches, []);
  assert.deepEqual(kept.layout, []);
});

test('an architecture chain keeps layout rows for existing items it names', () => {
  const before: Board = { items: [item('w', 'Web app'), item('a', 'API'), item('x', 'Unrelated note')], edges: [] };
  const planned = plan([
    { op: 'add', text: 'Database', kind: 'feature', ref: 'n1' },
    { op: 'connect', from: 'w', to: 'a' },
    { op: 'connect', from: 'a', to: 'n1' },
  ], [
    { id: 'w', x: 100, y: 0 }, { id: 'a', x: 400, y: 0 }, { id: 'n1', x: 700, y: 0 }, { id: 'x', x: 50, y: 50 },
  ]);
  const result = capturePlan({ ...request('architecture: Web app -> API -> Database', before), mode: 'architect' }, planned);
  assert.deepEqual(result.patches.filter(patch => patch.op === 'add').map(patch => patch.text), ['Database']);
  assert.equal(result.patches.filter(patch => patch.op === 'connect').length, 2);
  assert.deepEqual(result.layout.map(row => row.id), ['w', 'a', 'n1']);
});

test('a comma list continuing a flow named in the previous turn keeps its sequence links', () => {
  const heading: Board = { items: [item('h', 'Game day flow', { kind: 'goal' })], edges: [] };
  const said = plan([
    { op: 'add', text: 'Manager posts the game', kind: 'action', ref: 'a' },
    { op: 'add', text: 'Families mark if they can drive', kind: 'action', ref: 'b' },
    { op: 'add', text: 'App builds the car list', kind: 'action', ref: 'c' },
    { op: 'connect', from: 'a', to: 'b', label: 'then' },
    { op: 'connect', from: 'b', to: 'c', label: 'then' },
  ]);
  const text = 'Manager posts the game, families mark if they can drive, app builds the car list.';
  const withContext = capturePlan(request(text, heading, ['User: Now the game day flow.']), said);
  assert.deepEqual(withContext.patches.filter(patch => patch.op === 'connect').map(patch => patch.label), ['then', 'then']);
  const withoutContext = capturePlan(request(text, heading), said);
  assert.equal(withoutContext.patches.filter(patch => patch.op === 'connect').length, 2);
  const unrelated = capturePlan(request(text, { items: [item('g', 'Teachers assign quizzes')], edges: [] }), said);
  assert.equal(unrelated.patches.filter(patch => patch.op === 'connect').length, 0);
});

test('a flow named only in speech resolves through the sentence that built it', () => {
  const board: Board = {
    items: [
      item('p', 'People cannot claim items that are not theirs', { kind: 'constraint', group: 'privacy' }),
      item('a', 'Attendee shows the claim code', { kind: 'action' }),
      item('b', 'Volunteer checks ID', { kind: 'action' }),
      item('c', 'Item is released', { kind: 'action' }),
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b', label: 'then' }, { id: 'e2', from: 'b', to: 'c', label: 'then' }],
  };
  const said = ['Different thing, the hand back flow. Attendee shows the claim code, volunteer checks ID, item is released.',
    'Send the hand back flow and the privacy stuff to cloud code.'];
  const { ids, missing } = resolveSpokenScope(board, ['hand back flow', 'privacy stuff'], said);
  assert.deepEqual(ids.sort(), ['a', 'b', 'c', 'p']);
  assert.deepEqual(missing, []);
  assert.deepEqual(resolveSpokenScope(board, ['hand back flow']).missing, ['hand back flow']);
});

test('a spoken flow follows sequence links and attached rules, not actor or architecture links', () => {
  const board: Board = {
    items: [
      item('vol', 'Volunteers at the info tent', { kind: 'actor' }),
      item('log', 'Volunteer logs a found item', { kind: 'action' }),
      item('photo', 'Take a photo of the item', { kind: 'action' }),
      item('shelf', 'Item gets a shelf number', { kind: 'action' }),
      item('sec', 'ID cards go straight to security', { kind: 'action' }),
      item('rule', 'Shelf numbers are never reused', { kind: 'constraint' }),
      item('tab', 'Volunteer tablet', { kind: 'feature' }),
      item('api', 'API', { kind: 'feature' }),
    ],
    edges: [
      { id: 'a', from: 'vol', to: 'log', label: 'logs' },
      { id: 'b', from: 'log', to: 'photo', label: 'then' },
      { id: 'c', from: 'photo', to: 'shelf', label: 'then' },
      { id: 'd', from: 'photo', to: 'sec', label: 'if ID card' },
      { id: 'e', from: 'rule', to: 'shelf', label: 'applies to' },
      { id: 'f', from: 'tab', to: 'api', label: 'talks to' },
    ],
  };
  const { ids } = resolveSpokenScope(board, ['logging flow']);
  assert.deepEqual(ids.sort(), ['log', 'photo', 'rule', 'sec', 'shelf']);
});
