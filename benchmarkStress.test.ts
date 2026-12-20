import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { evaluate } from './benchmarkRunner.ts';
import { complete, localCapture, modelMismatches, NEXUS_MODEL, stress, unchanged } from './benchmarkStress.ts';
import { conceptGuidance } from './concepts.ts';
import { interpret, scope, type Board } from './model.ts';
import { appendTurn } from './projectMemory.ts';
import { applyStudioPlan, capturePlan, emptyInsight, parseStudioPlan, STUDIO_SYSTEM, type StudioRequest, type StudioResult } from './studio.ts';
import { turnGuidance } from './turnContext.ts';

const [kiln, wardrobe, birdsong] = stress;
const blank: Board = { items: [], edges: [] };

test('saved live runs distinguish a clean handoff from a dropped decision, stale scope and extra links', () => {
  const fixture = (run: string) => readFileSync(new URL(`./benchmark-results/stress-nexus-${run}.jsonl`, import.meta.url), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line) as { id: string; turns: string[]; results: StudioResult[] });
  const baseline = fixture('01');
  const final = fixture('04');
  for (const [index, scenario] of stress.entries()) {
    assert.deepEqual(final[index].turns, scenario.turns);
    const failures = Object.entries(scenario.assess(final[index].results)).filter(([, passed]) => !passed);
    assert.deepEqual(failures, []);
    assert.ok(Object.values(scenario.assess(baseline[index].results)).includes(false));
  }
  const missing = structuredClone(final[1].results);
  missing[7].board.items = missing[7].board.items.filter(item => !/offline/i.test(item.text));
  assert.equal(wardrobe.assess(missing)['12.preservation'], false);
  const leaked = structuredClone(final[2].results);
  leaked[3].board.items.find(item => item.status === 'rejected')!.status = 'accepted';
  assert.equal(birdsong.assess(leaked)['4.handoff'], false);
  const extra = structuredClone(final[0].results);
  extra[3].board.edges.push({ id: 'e1', from: 'i2', to: 'i3' });
  assert.equal(kiln.assess(extra).noLinks, false);
  assert.equal(kiln.assess(fixture('02')[0].results)['6.evidenceOnly'], false);
  assert.equal(wardrobe.assess(fixture('03')[1].results).noLinks, false);
});

test('leaving one proposal undecided does not move it into open handoff scope', () => {
  const board = interpret(blank, 'Maybe scheduled backups. Maybe color themes.', []);
  const [backups, themes] = board.items;
  const request: StudioRequest = { engine: 'nexus', preview: false, board, selected: [], context: [],
    text: 'Confirm scheduled backups. Keep color themes undecided.' };
  for (const status of ['open', 'accepted']) {
    const plan = parseStudioPlan(JSON.stringify({ patches: [
      { op: 'edit', id: backups.id, status: 'accepted' },
      { op: 'edit', id: themes.id, status },
    ] }));
    for (const preview of [true, false]) {
      const result = applyStudioPlan(board, capturePlan(request, plan), { preview });
      assert.deepEqual(scope(result.board, []).items.map(item => item.id), [backups.id]);
      assert.deepEqual(result.board.items[1], themes);
    }
    const explicit = capturePlan({ ...request, text: 'Confirm both options.' }, plan);
    assert.equal(explicit.patches.length, 2);
  }
});

test('a tentative addition does not imply an edge, but stated dependencies are retained', () => {
  const board = interpret(blank, 'Document editor.', []);
  const request: StudioRequest = { board, engine: 'nexus', text: 'Maybe a preview pane.', selected: [], context: [], preview: false };
  const plan = parseStudioPlan(JSON.stringify({ patches: [
    { op: 'add', ref: 'new', text: 'Preview pane', status: 'proposed' },
    { op: 'connect', from: board.items[0].id, to: 'new', label: 'could include' },
  ] }));
  const result = applyStudioPlan(board, capturePlan(request, plan)).board;
  assert.equal(result.items[1].status, 'proposed');
  assert.equal(result.edges.length, 0);
  const explicit = capturePlan({ ...request, text: 'Maybe the editor needs a preview pane.' }, plan);
  assert.equal(applyStudioPlan(board, explicit).board.edges.length, 1);
});

test('a named architecture path constrains new components without losing prior work or layout', () => {
  const board = interpret(blank, 'Intake -> Review', []);
  const request: StudioRequest = { engine: 'nexus', preview: false, board, selected: [], context: [],
    mode: 'architect', text: 'Draw the architecture: Review -> Exporter -> Library.' };
  const review = board.items[1].id;
  const plan = parseStudioPlan(JSON.stringify({ patches: [
    { op: 'add', ref: 'out', text: 'Exporter' }, { op: 'add', ref: 'lib', text: 'Library' },
    { op: 'add', ref: 'extra', text: 'Queue' }, { op: 'connect', from: review, to: 'out' },
    { op: 'connect', from: 'out', to: 'lib' }, { op: 'connect', from: 'lib', to: 'extra' },
    { op: 'connect', from: 'lib', to: review }, { op: 'reject', id: board.items[0].id },
  ], layout: [{ id: 'lib', visual: { shape: 'database' } }, { id: 'extra', x: 750 }] }));
  const filtered = capturePlan(request, plan, true);
  assert.deepEqual(filtered.layout.map(row => row.id), ['lib']);
  const after = applyStudioPlan(board, filtered).board;
  assert.deepEqual(after.items.map(item => item.text), ['Intake', 'Review', 'Exporter', 'Library']);
  assert.equal(after.items[3].visual?.shape, 'database');
  assert.deepEqual(after.edges.map(edge => [edge.from, edge.to]), after.items.slice(1).map((item, index) => [after.items[index].id, item.id]));
  for (const text of ['Draw a system architecture', 'Draw the architecture: Review -> Exporter -> Library; add a queue.']) {
    assert.deepEqual(capturePlan({ ...request, text }, plan, true), plan);
  }
});

test('a placeholder summary cannot erase memory on a no-op', () => {
  const board = { ...blank, insight: { ...emptyInsight(), summary: 'An archive for designers.' } };
  const plan = parseStudioPlan(JSON.stringify({ patches: [], insight: { summary: 'x' } }));
  assert.deepEqual(applyStudioPlan(board, plan).insight, board.insight);
});

test('an interrupted choice cannot settle a proposal in the fallback or a streamed Nexus plan', () => {
  const board = interpret(blank, 'Maybe a weekly email. Or maybe a text message.', []);
  assert.deepEqual(board.items.map(item => item.status), ['proposed', 'proposed']);
  const id = board.items[1].id;
  const plan = parseStudioPlan(JSON.stringify({
    patches: [{ op: 'edit', id, status: 'accepted' }], insight: { decisions: ['Use text messages'] },
  }));
  for (const text of [wardrobe.turns[7], "Yes, either one. I haven't chosen yet.", 'One of these, I guess.']) {
    assert.equal(interpret(board, text, []), board);
    const request: StudioRequest = { engine: 'nexus', preview: false, board, selected: [], text, context: [] };
    assert.doesNotMatch(turnGuidance(request), /- Confirmation:/);
    for (const preview of [true, false]) {
      const result = applyStudioPlan(board, capturePlan({ ...request, preview }, plan), { preview });
      assert.deepEqual(result.board.items, board.items);
      assert.deepEqual(result.insight.decisions, []);
    }
  }
  const confirmed = interpret(board, 'Confirm text messages. Leave weekly email undecided.', []);
  assert.deepEqual(scope(confirmed, []).items.map(item => item.id), [id]);
});

test('a time-bound personal story and an explicit commitment are distinct', () => {
  const text = 'I lost my luggage last week.';
  const request: StudioRequest = { engine: 'nexus', preview: false, board: blank, selected: [], text, context: [] };
  const plan = parseStudioPlan(JSON.stringify({ patches: [{ op: 'add', text, kind: 'note', status: 'accepted' }] }));
  const { board, insight } = applyStudioPlan(blank, capturePlan(request, plan));
  assert.deepEqual(board.items, []);
  assert.deepEqual(insight.evidence, [text]);
  assert.deepEqual(interpret(blank, `${text} Add a baggage tracker.`, []).items.map(item => item.text), ['Add a baggage tracker']);
  assert.equal(interpret(blank, 'I approved baggage tracking last week.', []).items.length, 1);
});

test('an anecdote cannot confirm an earlier proposal through a stale interpretation', () => {
  const board = { ...interpret(blank, 'Maybe shipment tracking.', []), insight: { ...emptyInsight(), summary: 'Exploring shipping.' } };
  const recent = appendTurn([], 'Maybe shipment tracking.', board.insight.summary);
  assert.deepEqual(appendTurn(recent, 'Yeah, actually.', 'Tracking confirmed'), recent);
  const request: StudioRequest = { engine: 'nexus', preview: false, board, selected: [], context: recent,
    text: 'I lost a parcel last month.' };
  const plan = parseStudioPlan(JSON.stringify({ patches: [
    { op: 'edit', id: board.items[0].id, status: 'accepted' },
    { op: 'evidence', text: 'Lost a parcel last month' },
  ], insight: { summary: 'Tracking confirmed.', decisions: ['Include tracking'] } }));
  for (const preview of [true, false]) {
    const next = applyStudioPlan(board, capturePlan(request, plan), { preview }).board;
    assert.deepEqual(next.items, board.items);
    assert.equal(next.insight?.summary, board.insight.summary);
    assert.deepEqual(next.insight?.decisions, []);
    if (!preview) assert.deepEqual(next.insight?.evidence, ['Lost a parcel last month']);
  }
});

test('accepting a drawing changes status without copying the path into a new decision or moving nodes', () => {
  const board = interpret(blank, 'Upload -> Review. Maybe add a watermark.', []);
  board.items[0].status = 'proposed';
  const [upload, , watermark] = board.items;
  const request: StudioRequest = { engine: 'nexus', preview: false, board, selected: [], context: [],
    text: 'Reject the watermark. Approve the workflow exactly as drawn.' };
  const plan = parseStudioPlan(JSON.stringify({ patches: [
    { op: 'reject', id: watermark.id }, { op: 'decision', id: upload.id, text: 'Confirmed' },
    { op: 'decision', text: 'Upload -> Review approved' },
  ], layout: [{ id: upload.id, x: 1000 }] }));
  const result = applyStudioPlan(board, capturePlan(request, plan)).board;
  assert.deepEqual(result.items.map(item => item.status), ['accepted', 'accepted', 'rejected']);
  assert.equal(result.items[0].text, upload.text);
  assert.equal(result.items[0].x, upload.x);
  assert.deepEqual(result.edges, board.edges);
});

test('field revisions and duration corrections require a unique target and preserve other notes', () => {
  const forms = interpret(blank, 'Um, the incident form needs name, severity and code. The return form shows name, address and reference.', []);
  assert.equal(forms.items.length, 2);
  assert.equal(interpret(forms, 'Swap name for initials.', []), forms);
  const revised = interpret(forms, 'Swap name for initials.', [forms.items[1].id]);
  assert.deepEqual(revised.items[0], forms.items[0]);
  assert.equal(revised.items[1].text, 'Return form: initials; address; reference');
  const times = interpret(blank, 'Trial lasts 14 days. Trial reminder after 7 days.', []);
  assert.equal(interpret(times, 'Change the trial period to 30 days.', []), times);
  const edited = interpret(times, 'Make that 30 days instead.', [times.items[0].id]);
  assert.equal(edited.items[0].id, times.items[0].id);
  assert.equal(edited.items[0].text, 'Trial lasts 30 days');
  assert.deepEqual(edited.items[1], times.items[1]);
});

test('stress inputs are independent of the prompt examples and incomplete replays cannot pass', () => {
  assert.doesNotMatch(STUDIO_SYSTEM + conceptGuidance, /kiln|Brighton|costume checkout|voice memos|birdsong|barcodes/i);
  for (const scenario of stress) assert.deepEqual(scenario.assess([]), { completed: false });
});

test('the scorer detects a cloud-only field leak even with a clean local brief', async () => {
  const { results } = await evaluate(kiln, localCapture, 'local');
  results[5].insight.considerations = ['A bowl cracked over winter.'];
  assert.deepEqual(Object.entries(kiln.assess(results, 'local')).filter(([, pass]) => !pass), []);
  results[7].board.items.find(item => item.text.includes('glaze'))!.visual = { shape: 'card', lines: ['Weight'] };
  assert.equal(kiln.assess(results, 'local')['8.handoff'], false);
});

test('the final recall receives the original reason; a later fix cannot conceal a transient approval', async () => {
  const { results } = await evaluate(wardrobe, async request => {
    const local = await localCapture(request);
    if (request.text !== wardrobe.turns.at(-1)) return { ...local, model: 'fixture' };
    assert.match(request.context[0], /^Historical user context .*basement has no signal/);
    return { board: request.board, model: 'fixture', insight: { ...emptyInsight(), answer: 'The basement has no reception.' } };
  }, 'fixture');
  assert.deepEqual(Object.entries(wardrobe.assess(results, 'fixture')).filter(([, pass]) => !pass), []);
  results[7] = structuredClone(results[7]);
  results[7].board.items.find(item => /voice/i.test(item.text))!.status = 'accepted';
  const checks = wardrobe.assess(results, 'fixture');
  assert.equal(checks['8.noGuess'], false);
  assert.equal(checks['12.preservation'], false);
  assert.equal(checks['12.handoff'], true);
});

test('a diagram needs the right direction and explicit acceptance for handoff', async () => {
  const { results } = await evaluate(birdsong, localCapture, 'local');
  assert.equal(birdsong.assess(results, 'local')['3.directedPath'], true);
  const diagram = results[3].board;
  const ids = diagram.edges.flatMap(edge => [edge.from, edge.to]);
  results[3].board = interpret(diagram, 'Approve these.', ids);
  assert.deepEqual(Object.entries(birdsong.assess(results, 'local')).filter(([, pass]) => !pass), []);
  const edge = results[3].board.edges[0];
  [edge.from, edge.to] = [edge.to, edge.from];
  assert.equal(birdsong.assess(results, 'local')['4.diagramPreserved'], false);
  assert.equal(birdsong.assess(results, 'local')['4.handoff'], false);
});

test('complete requires every turn to use the expected model, and unchanged compares insight prose', () => {
  const base: StudioResult = { board: blank, insight: { ...emptyInsight(), summary: 'Exploring a tool.' }, model: NEXUS_MODEL };
  const next = (patch: Partial<StudioResult['insight']>): StudioResult => ({ ...base, insight: { ...base.insight, ...patch } });
  assert.equal(complete([base], 1), true);
  assert.equal(complete([{ ...base, model: 'glm-5p3' }], 1), false);
  assert.equal(complete([{ ...base, model: '' }], 1), false);
  assert.deepEqual(modelMismatches([base, { ...base, model: 'glm-5p3' }, { ...base, model: 'local' }]),
    [{ turn: 2, model: 'glm-5p3' }, { turn: 3, model: 'local' }]);
  assert.equal(complete([{ ...base, model: 'local' }], 1, 'local'), true);
  assert.deepEqual(kiln.assess([{ ...base, model: 'glm-5p3' }]), { completed: false });
  assert.deepEqual(kiln.assess(Array.from({ length: kiln.turns.length }, () => ({ ...base, model: 'local' })), 'local')['2.fragmentIgnored'], true);
  assert.equal(unchanged(base, next({ summary: 'A different summary.' })), false);
  assert.equal(unchanged(base, next({ questions: ['Who is it for?'] })), false);
  assert.equal(unchanged(base, next({ considerations: ['A tentative note.'] })), false);
  assert.equal(unchanged(base, next({ answer: 'Because the basement has no signal.' })), false);
  assert.equal(unchanged(base, next({ decisions: ['Use paper tickets'] })), false);
  assert.equal(unchanged(base, next({ answer: 'Because the basement has no signal.' }), { answer: false }), true);
  assert.equal(unchanged(base, next({ considerations: ['A tentative note.'] }), { considerations: false }), true);
  assert.equal(unchanged(base, next({ summary: 'Exploring a tool.' })), true);
});
