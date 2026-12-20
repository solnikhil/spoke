import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { applyStudioPlan, buildStudioMessages, capturePlan, emptyInsight, parseStudioPlan, type StudioRequest } from './studio.ts';
import gallery from './benchmarkGallery.ts';
import { evaluate } from './benchmarkRunner.ts';
import { localCapture, modelMismatches, NEXUS_MODEL } from './benchmarkStress.ts';
import { interpret } from './model.ts';

test('long conversation rejects incomplete traces and checks intermediate decisions', async () => {
  assert.equal(gallery.turns.length, 50);
  const { results, checks } = await evaluate(gallery, localCapture, 'local');
  assert.deepEqual(gallery.assess(results.slice(1), 'local'), { completed: false });
  assert.equal(checks.beaconUnapproved, true);
  const proposal = results[17].board.items.find(item => /beacon/i.test(item.text))!;
  proposal.status = 'accepted';
  assert.equal(gallery.assess(results, 'local').beaconUnapproved, false);
});

test('a card edit preserves its identity, other fields and unrelated notes', () => {
  const board = interpret({ items: [], edges: [] }, 'The recipe card needs a name, cuisine and author.', []);
  const next = interpret(board, 'Add a shopping list.', []);
  const edit = interpret(next, 'Go back to the recipe card. Replace cuisine with region. Leave the other fields alone.', []);
  assert.equal(edit.items.length, 2);
  assert.equal(edit.items[0].id, board.items[0].id);
  assert.match(edit.items[0].text, /name.*region.*author/is);
  assert.deepEqual(edit.items[1], next.items[1]);
});

test('a recollection cannot approve a requirement, but an explicit request survives', () => {
  const blank = { items: [], edges: [] };
  assert.deepEqual(interpret(blank, 'I once forgot my umbrella in Prague.', []), blank);
  assert.equal(interpret(blank, 'I once forgot my umbrella. Add reminders.', []).items.length, 1);
  assert.equal(interpret(blank, 'I once decided to add reminders.', []).items.length, 1);
});

test('recall isolates the current answer from previous answers and proposed edits', () => {
  const board = {
    ...interpret({ items: [], edges: [] }, 'Use paper tickets.', []),
    insight: { ...emptyInsight(), decisions: ['Use paper tickets'], answer: 'Three minutes' },
  };
  const request: StudioRequest = {
    engine: 'nexus', board, text: 'Remind me why we chose paper tickets.',
    preview: false, selected: [], context: [],
  };
  const plan = parseStudioPlan(JSON.stringify({
    patches: [{ op: 'reject', id: board.items[0].id }],
    insight: { ...emptyInsight(), decisions: ['Remove tickets'], answer: 'No network coverage.' },
  }));
  assert.doesNotMatch(buildStudioMessages(request).user, /Three minutes/);
  const result = applyStudioPlan(board, capturePlan(request, plan), { preview: false });
  assert.deepEqual(result.board.items, board.items);
  assert.deepEqual(result.insight.decisions, board.insight.decisions);
  assert.equal(result.insight.answer, 'No network coverage.');
  const missing = capturePlan(request, { ...plan, insight: emptyInsight() });
  assert.doesNotMatch(missing.insight.answer ?? '', /Three minutes/);
  const mixed = { ...request, text: 'Remind me why we chose paper tickets and remove them.' };
  assert.equal(capturePlan(mixed, plan).patches.length, 1);
});

test('saved gallery runs expose historical overclaims separately from the frozen score', () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL('./benchmark-results/' + name + '.json', import.meta.url), 'utf8'));
  const first = read('gallery-nexus-01');
  const second = read('gallery-nexus-02');
  const replay = read('gallery-recall-final');
  for (const run of [first, second]) assert.deepEqual(run.turns, gallery.turns);
  // The second run used the expected model on every turn, so it rescores to its stored checks.
  assert.deepEqual(gallery.assess(second.results), second.checks);
  // The first run is not a complete Nexus run: "Nexus Auto" routed turn 11 to glm-5p3.
  // complete() reports that as a mismatch instead of scoring a mixed-model trace as if it were all Nexus.
  assert.deepEqual(modelMismatches(first.results), [{ turn: 11, model: 'glm-5p3' }]);
  assert.deepEqual(gallery.assess(first.results), { completed: false });
  // With the model requirement bypassed, the stored 16/22 checks still reproduce, so the checks themselves did not change.
  const asNexus = first.results.map((result: { model: string }) => ({ ...result, model: NEXUS_MODEL }));
  assert.deepEqual(gallery.assess(asNexus), first.checks);
  const deniesHistory = /(?:no other|never|only).{0,70}(?:was|were|ever|previously).{0,30}(?:recorded|discussed|considered|chosen)/i;
  assert.match(second.results[23].board.items.map((item: { text: string }) => item.text).join(' '), /CSV/i);
  assert.match(second.results[47].insight.answer, deniesHistory);
  const revised = replay.results[replay.turns.indexOf(48)].insight.answer;
  assert.match(revised, /JSON/i);
  assert.doesNotMatch(revised, deniesHistory);
  const combined = second.results.slice();
  replay.turns.forEach((turn: number, i: number) => { combined[turn - 1] = replay.results[i]; });
  assert.ok(Object.values(gallery.assess(combined)).every(Boolean));
});
