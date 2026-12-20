import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { captureStyles, captureText, noteLabel, presentationCommand, presentCapture, recomposeNotes, requestsLayout } from './capture.ts';
import { brief, interpret, scope, type Board } from './model.ts';
import { exportProject, openProject } from './projectFile.ts';
import { applyStudioPlan, capturePlan, emptyInsight, parseStudioPlan, type StudioPlan, type StudioRequest } from './studio.ts';
import { partialPlan } from './partialPlan.ts';
import { mergeCanvasEdit, workingBoard } from './workingBoard.ts';

const blank: Board = { items: [], edges: [] };
const capture = (before: Board, speech: string) =>
  presentCapture(before, interpret(before, captureText(speech), []), speech, 'adaptive', []);

test('legacy Nexus sibling fields compress before insertion without eating references or a separate request', () => {
  const text = 'The dashboard shows balance, spending and bills. A score might be useful.';
  const request: StudioRequest = { engine: 'nexus', text, board: blank, context: [], preview: false, selected: [] };
  const plan = parseStudioPlan(JSON.stringify({ patches: ['balance', 'spending', 'bills', 'score'].map(field => ({
    op: 'add', kind: 'feature', ref: field, text: `Dashboard shows ${field}`, status: field === 'score' ? 'proposed' : 'accepted',
  })) }));
  const result = applyStudioPlan(blank, capturePlan(request, plan)).board;
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].text, 'Dashboard: balance; spending; bills');
  assert.equal(result.items[1].status, 'proposed');
  for (const style of captureStyles) {
    const board = presentCapture(blank, result, text, style, []);
    assert.equal(noteLabel(board.items[0]), 'Dashboard\nbalance\nspending\nbills');
    assert.equal(brief(board, 'Project', 'Build', []), brief(result, 'Project', 'Build', []));
    assert.equal(scope(board, []).items.length, 1);
  }
  assert.equal(capturePlan({ ...request, text: 'Separate these fields', context: [text] }, plan).patches.length, 4);
  assert.equal(capturePlan({ ...request, text: 'Draw a dashboard' }, plan).patches.length, 4);
  const linked: StudioPlan = { ...plan, patches: [...plan.patches, { op: 'connect', from: 'balance', to: 'bills', label: 'funds' }] };
  const graph = applyStudioPlan(blank, capturePlan({ ...request, text: 'Balance funds bills', context: [text] }, linked)).board;
  assert.equal(graph.items.length, 4);
  assert.equal(graph.edges.length, 1);
});

test('concept patches are bounded, speculative until complete, and conservative about status', () => {
  const feature = { op: 'fields', subject: 'Trip', fields: ['Station', 'Departure'] };
  const wire = JSON.stringify({ patches: [feature, { op: 'evidence', text: 'Missed a train' }], layout: [], insight: emptyInsight() });
  assert.equal(partialPlan(wire.slice(0, wire.indexOf('Departure') + 3)), null);
  const preview = partialPlan(wire.slice(0, wire.indexOf('insight')))!;
  assert.equal(preview.patches.length, 1);
  const pending = applyStudioPlan(blank, preview, { preview: true });
  assert.equal(pending.board.items[0].status, 'proposed');
  assert.equal(pending.board.insight, undefined);
  assert.equal(scope(pending.board, []).items.length, 0);
  const mixed = parseStudioPlan(JSON.stringify({ patches: [{ ...feature, fields: [...feature.fields, 'Maybe fare?'], status: 'accepted' }] }));
  const board = applyStudioPlan(blank, mixed).board;
  assert.equal(board.items[1].status, 'proposed');
  assert.deepEqual(scope(board, []).items.map(item => item.text), ['Trip: Station; Departure']);
  for (const fields of [[], [''], [123], Array(13).fill('x'), ['a'.repeat(65)]]) {
    assert.throws(() => parseStudioPlan(JSON.stringify({ patches: [feature, { ...feature, fields }] })), /invalid_model_output/);
  }
  assert.throws(() => parseStudioPlan(JSON.stringify({ patches: Array(25).fill({ op: 'evidence', text: 'x' }) })));
});

test('an unfinished confirmation cannot approve an idea or overwrite Nexus memory', () => {
  const board = { ...capture(blank, 'Perhaps alerts?'), insight: { ...emptyInsight(), summary: 'Still exploring' } };
  const id = board.items[0].id;
  const request: StudioRequest = { engine: 'nexus', text: 'Yeah, actually.', board, context: [], preview: false, selected: [id] };
  const plan: StudioPlan = { patches: [{ op: 'edit', id, status: 'accepted' }], layout: [{ id, x: 600 }],
    confidence: 1, insight: { ...emptyInsight(), decisions: ['Alerts are confirmed'] } };
  for (const preview of [true, false]) {
    assert.deepEqual(applyStudioPlan(board, capturePlan(request, plan), { preview }).board, board);
  }
  const confirmed = capturePlan({ ...request, text: 'Actually, confirm alerts.' }, plan);
  assert.equal(applyStudioPlan(board, confirmed).board.items[0].status, 'accepted');
});

test('Nexus can remember personal evidence without turning it into scope or blocking a request', () => {
  const board = { ...capture(blank, 'Weekly digest'), insight: { ...emptyInsight(), decisions: ['Weekly digest'] } };
  const request: StudioRequest = { engine: 'nexus', text: "And I don't even know how many accounts I have.", board, context: [], preview: false, selected: [] };
  const evidence = 'Unknown number of personal accounts';
  const plan: StudioPlan = { patches: [{ op: 'add', kind: 'note', status: 'accepted', text: evidence, ref: 'new' }],
    layout: [{ id: 'new', visual: { shape: 'note', lines: [evidence] } }],
    confidence: 1, insight: { ...emptyInsight(), decisions: [evidence] } };
  const guarded = capturePlan(request, plan);
  assert.deepEqual(guarded.layout, []);
  for (const preview of [true, false]) {
    const result = applyStudioPlan(board, guarded, { preview });
    assert.deepEqual(result.board.items, board.items);
    assert.deepEqual(result.board.insight?.decisions, board.insight.decisions);
    assert.doesNotMatch(brief(result.board, 'Project', 'Build', []), /personal accounts/);
    if (!preview) assert.ok(result.insight.considerations.includes(evidence));
  }
  const mixed = capturePlan({ ...request, text: 'I have seven accounts, so add an account summary.' },
    { ...plan, patches: [{ op: 'add', kind: 'feature', status: 'accepted', text: 'Account summary', ref: 'new' }] });
  assert.equal(mixed.patches.length, 1);
});

test('a single hedged suggestion cannot become an accepted Nexus decision', () => {
  const request: StudioRequest = { engine: 'nexus', text: 'Maybe a daily digest?', board: blank, context: [], preview: false, selected: [] };
  const plan: StudioPlan = { patches: [{ op: 'decision', text: 'Daily digest' }], layout: [],
    confidence: 1, insight: { ...emptyInsight(), decisions: ['Daily digest'] } };
  const result = applyStudioPlan(blank, capturePlan(request, plan));
  assert.equal(result.board.items[0].status, 'proposed');
  assert.equal(scope(result.board, []).items.length, 0);
  assert.deepEqual(result.insight.decisions, []);
  assert.equal(capturePlan({ ...request, text: 'Maybe weekly later, but definitely ship the daily digest.' }, plan).patches[0].op, 'decision');
});

test('retired questions are neither requirements nor non-goals', () => {
  const board = capture(blank, 'Free accounts. Paid access only?');
  board.items[1].status = 'rejected';
  const prompt = brief(board, 'Plans', 'Build', []);
  assert.doesNotMatch(prompt, /Non-goals/);
  assert.match(prompt, /Past questions.*\n- Paid access only/);
});

test('a canvas edit preserves hidden records and shared bindings without resurrecting a deleted endpoint', () => {
  const source = capture(blank, 'Inbox. Old price. Search.');
  const [a, b, c] = source.items;
  const edges = [{ id: 'e1', from: a.id, to: b.id }, { id: 'e2', from: a.id, to: c.id }];
  const arrows = ['arrow1', 'arrow2'].map(id => ({ ...a, id, kind: 'arrow', binding: { id: a.id, port: 'left', end: 'start' } } as const));
  const full = { items: [a, { ...b, status: 'superseded' }, c, ...arrows], edges };
  const view = workingBoard(full);
  assert.deepEqual(view.items, [a, c, ...arrows]);
  assert.deepEqual(view.edges, [edges[1]]);
  const edited = mergeCanvasEdit(full, view, { ...view, items: [{ ...a, x: 45 }, c, ...arrows] });
  assert.deepEqual(edited.items.map(i => i.id), full.items.map(i => i.id));
  assert.equal(edited.items[0].x, 45);
  assert.deepEqual(workingBoard(edited, true).items[1], full.items[1]);
  assert.deepEqual(edited.edges, edges);
  assert.deepEqual(mergeCanvasEdit(full, view, { items: [c], edges: [] }), { items: [full.items[1], c], edges: [] });
});

test('Nexus detail lines do not force cards or duplicate titles, and a redraw retains scoped evidence', () => {
  const source = interpret(blank, 'Order summary. Receipt. Delivery. Pickup. Returns.', []);
  source.items[0].visual = { shape: 'card', lines: ['Order summary', 'Include tax'] };
  source.items[1].visual = { shape: 'person', lines: ['Receipt'] };
  source.items[4].status = 'rejected';
  source.edges.push({ id: 'e1', from: source.items[0].id, to: source.items[1].id });
  const live = presentCapture(blank, source, 'Show order details at checkout', 'adaptive', []);
  assert.equal(noteLabel(live.items[0]), 'Order summary');
  assert.equal(workingBoard(live).items.length, 4);
  for (const style of captureStyles) {
    const result = recomposeNotes(live, style);
    const first = result.items[0];
    assert.equal(first.presentation, style === 'adaptive' ? 'loose' : style);
    assert.deepEqual(first.visual, source.items[0].visual);
    assert.equal(noteLabel(first).match(/Order summary/g)?.length, 1);
    if (style !== 'adaptive') assert.match(noteLabel(first), /Include tax/);
    assert.deepEqual(result.edges, source.edges);
    for (const ids of [[], ...source.items.map(item => [item.id])]) {
      assert.equal(brief(result, 'Store', 'Build', ids), brief(source, 'Store', 'Build', ids));
    }
  }
});

test('replaying saved Nexus results preserves the full and single-item briefs across capture styles', () => {
  const { reports } = JSON.parse(readFileSync(new URL('./nexus-run-01.json', import.meta.url), 'utf8')) as {
    reports: { id: string; turns: { text: string; result: { board: Board } }[] }[];
  };
  assert.ok(reports.length > 0);
  for (const { id, turns } of reports) {
    for (const style of captureStyles) {
      let board = blank;
      for (const { text, result } of turns) {
        board = presentCapture(board, result.board, text, style, []);
        assert.deepEqual(board.edges, result.board.edges);
        for (const ids of [[], ...result.board.items.map(item => [item.id])]) {
          assert.equal(brief(board, id, 'Build', ids), brief(result.board, id, 'Build', ids), `${id}: ${style}, ${text}`);
        }
      }
    }
  }
});

test('voice hesitation and loose matches do not promote an unconfirmed option', () => {
  const choice = capture(blank, 'And maybe weekly alerts.');
  assert.equal(choice.items[0].status, 'proposed');
  for (const text of ['Yeah, actually.', 'We could also', 'Stick with alerts for now.']) {
    assert.deepEqual(capture(choice, text), choice);
  }
  const named = capture(blank, "Let's call it Lantern. Actually let's stick with Lantern for now.");
  assert.equal(named.items.length, 1);
  assert.equal(named.items[0].status, 'accepted');
});

test('field lists stay together, but a separate idea or retraction changes only its own scope', () => {
  const board = capture(blank, 'I want to see calls, unread messages, due dates, maybe a calendar.');
  assert.deepEqual(scope(board, []).items.map(item => item.text), ['I want to see calls, unread messages, due dates']);
  const revised = capture(board, "Automatically clear the inbox. Actually don't do that.");
  assert.equal(revised.items.at(-1)?.status, 'rejected');
  assert.deepEqual(scope(revised, []), scope(board, []));
});

test('revisions keep their location and replace a tentative channel without promoting a discarded tangent', () => {
  const first = capture(blank, 'Detect recurring payments. Remind before renewal. Maybe by email?');
  const channel = first.items[2];
  assert.equal(channel.status, 'open');
  const next = capture(first, 'Actually, use in-app instead of email. Never auto-cancel anything. What about disputes? Nah, skip disputes for now.');
  assert.equal(next.items.length, 4);
  assert.equal(next.edges.length, 0);
  assert.ok(next.items.every(item => item.presentation === 'loose'));
  assert.deepEqual(next.items.slice(0, 2), first.items.slice(0, 2));
  const updated = next.items[2];
  assert.deepEqual([updated.id, updated.x, updated.y, updated.text, updated.status], [channel.id, channel.x, channel.y, 'In-app', 'accepted']);
  assert.equal(next.items[3].kind, 'constraint');
  assert.match(brief(next, 'Vault', '', []), /Never auto-cancel/);
  assert.equal(captureText('What about disputes? Skip refunds for now.'), 'What about disputes? Skip refunds for now.');
});

test('capture styles and decoration leave the selected brief, real dependencies and exclusions unchanged', () => {
  const base = interpret(blank, 'Detect renewals. Send reminders. Email delivery. Reject email delivery.', []);
  const source = interpret(base, 'Connect detect renewals to send reminders', []);
  assert.equal(source.edges.length, 1);
  const ids = [source.items[0].id, source.items[1].id];
  const expected = brief(source, 'Vault', 'Build', ids.slice(0, 1));
  for (const style of captureStyles) {
    let board = presentCapture(blank, source, 'Renewal notifications', style, []);
    for (const command of ['circle these', 'show these as a list', 'turn these into a diagram', 'keep these loose']) {
      const previous = board.items[2];
      board = presentationCommand(board, command, ids)!.board;
      assert.ok(board.items[0].enclosure);
      assert.equal(board.items[0].enclosure, board.items[1].enclosure);
      assert.equal(board.items[0].group, undefined);
      assert.equal(board.items[2], previous);
      assert.equal(scope(board, [ids[0]]).items.length, 1);
      assert.deepEqual(board.edges, source.edges);
      assert.equal(brief(board, 'Vault', 'Build', [ids[0]]), expected);
    }
  }
});

test('ambiguous references, explicit drawings and visual-only annotations do not create requirements', async () => {
  const source = capture(blank, 'Card payments. Bank payments.');
  assert.equal(presentationCommand(source, 'Circle payments', [])?.board, source);
  assert.equal(presentationCommand(source, 'Circle this', [])?.board, source);
  const marked = presentationCommand(source, 'Underline bank payments', [])!.board;
  assert.equal(marked.items[1].emphasis, 'underline');
  assert.equal(marked.items[0].emphasis, undefined);
  const file = new File([await exportProject('Payments', marked)], 'payments.spoke');
  assert.deepEqual((await openProject(file)).board, marked);
  const drawing = interpret(blank, 'Cart -> Checkout', []);
  assert.deepEqual(presentCapture(blank, drawing, 'Cart -> Checkout', 'outline', []), drawing);
});

test('layout words in ordinary sentences are not layout commands', () => {
  for (const sentence of [
    'Users can move saved cards between wallets.',
    'Smaller shops need saved cards.',
    'Pick a color for each label.',
    'The app should align cards to a grid.',
    'People can choose a bigger plan later.',
    'Let users move cards into folders.',
  ]) assert.equal(requestsLayout(sentence), false, sentence);
  for (const command of [
    'Move the saved cards to the right.',
    'Okay, move the saved cards to the right.',
    'Make it bigger.',
    'Make the cards smaller.',
    'Change the color of the header.',
    'Align these.',
    'Make it look like a dashboard.',
    'Recolour these notes.',
    'Resize the header.',
  ]) assert.equal(requestsLayout(command), true, command);
});

test('ordinary sentences with layout words still ground new cards and ignore existing-node layout rows', () => {
  const before = capture(blank, 'Recurring payments');
  const existingId = before.items[0].id;
  for (const text of ['Users can move saved cards between wallets.', 'Smaller shops need saved cards.', 'Pick a color for each label.']) {
    const request: StudioRequest = { board: before, text, engine: 'nexus', selected: [], context: [], preview: false };
    const next = capturePlan(request, {
      confidence: 1, insight: emptyInsight(),
      patches: [{ op: 'add', text: 'Merchant rewards', kind: 'feature', ref: 'n1' }],
      layout: [{ id: existingId, x: 900 }, { id: 'n1', x: 500, visual: { shape: 'screen', lines: ['Wallets'] } }],
    });
    assert.equal(next.patches.length, 0, text);
    assert.deepEqual(next.layout, [], text);
  }
});

test('ordinary cloud capture ignores unsolicited rearrangement and grouping in both preview and final', () => {
  const before = capture(blank, 'Recurring payments');
  const request: StudioRequest = { board: before, text: 'Renewal reminders', engine: 'nexus', selected: [], context: [], preview: false };
  const plan: StudioPlan = {
    confidence: 1, insight: emptyInsight(),
    patches: [{ op: 'add', text: 'Renewal reminders', group: 'subscriptions', ref: 'r' },
      { op: 'connect', from: before.items[0].id, to: 'r', label: 'related to' },
      { op: 'group', ids: [before.items[0].id, 'r'] }],
    layout: [{ id: before.items[0].id, x: 700 }, { id: 'r', visual: { shape: 'card' } }],
  };
  for (const preview of [true, false]) {
    const next = applyStudioPlan(before, capturePlan(request, plan), { preview }).board;
    assert.deepEqual(next.items[0], before.items[0]);
    assert.equal(next.items[1].group, undefined);
    assert.equal(next.items[1].visual, undefined);
    assert.deepEqual(next.edges, []);
    assert.equal(scope(next, [before.items[0].id]).items.length, 1);
  }
  const explicit = capturePlan({ ...request, text: 'Group these' }, plan);
  assert.deepEqual(explicit.patches, plan.patches);
  const relationship = capturePlan({ ...request, text: 'Recurring payments trigger renewal reminders' }, plan);
  assert.equal(applyStudioPlan(before, relationship).board.edges.length, 1);
});
