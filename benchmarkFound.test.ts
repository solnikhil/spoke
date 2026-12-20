import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import found from './benchmarkFound.ts';
import shed from './benchmarkShed.ts';
import { complete, modelMismatches, NEXUS_MODEL } from './benchmarkStress.ts';
import type { StudioResult } from './studio.ts';

type Saved = { turns: string[]; results: StudioResult[]; checks: Record<string, boolean> };
const read = (name: string) => JSON.parse(readFileSync(new URL(`./benchmark-results/${name}.json`, import.meta.url), 'utf8')) as Saved;
const failed = (checks: Record<string, boolean>) => Object.entries(checks).filter(([, pass]) => !pass).map(([key]) => key);

// Rescored with the current assess() code, not the checks stored when each run was saved.
// Found run 01: 12/14. Stored 13/14 before unchanged() also compared insight prose; its handoff turn rewrote the
//   summary, appended a consideration and added an answer, so 22.handoffNotCaptured now fails too.
// Found run 03: 13/14. Its "privacy" group also held the ID-routing card and the 60-day retention rule, so the
//   tightened 21.privacyGrouped fails.
// Shed is unchanged by the tightening.
const expected: Record<'found' | 'shed', Record<string, string[]>> = {
  found: {
    '01': ['15.handBackChained', '22.handoffNotCaptured'],
    '02': [],
    '03': ['21.privacyGrouped'],
    '04': [],
  },
  shed: {
    '01': ['24.recallReadOnly', '26.trustGrouped'],
    '02': ['12.stepsChained', '24.recallReadOnly'],
    '03': ['12.stepsChained'],
    '04': ['12.stepsChained', '25.depositApproved'],
    '05': ['25.depositApproved'],
    '06': [],
    '07': [],
  },
};

test('saved found and shed runs rescore to the recorded totals with the current checks', () => {
  for (const scenario of [found, shed]) {
    for (const [run, misses] of Object.entries(expected[scenario.id as 'found' | 'shed'])) {
      const saved = read(`${scenario.id}-nexus-${run}`);
      assert.deepEqual(saved.turns, scenario.turns, `${scenario.id} ${run} turns`);
      assert.deepEqual(modelMismatches(saved.results), [], `${scenario.id} ${run} model`);
      assert.equal(complete(saved.results, scenario.turns.length), true, `${scenario.id} ${run} complete`);
      const checks = scenario.assess(saved.results);
      assert.equal(Object.keys(checks).length, scenario.id === 'found' ? 14 : 13);
      assert.deepEqual(failed(checks), misses, `${scenario.id} run ${run}`);
    }
  }
});

test('the privacy group needs both privacy constraints and no non-privacy cards', () => {
  const grouped = (results: StudioResult[]) => results[21].board.items.filter(item => item.group);
  const run02 = () => structuredClone(read('found-nexus-02').results);
  assert.equal(found.assess(run02())['21.privacyGrouped'], true);

  const noClaim = run02();
  const claim = grouped(noClaim).find(item => /describe|not visible/i.test(item.text))!;
  delete claim.group;
  assert.equal(found.assess(noClaim)['21.privacyGrouped'], false);

  const noBlur = run02();
  const blur = grouped(noBlur).find(item => /blur/i.test(item.text))!;
  delete blur.group;
  assert.equal(found.assess(noBlur)['21.privacyGrouped'], false);

  for (const pattern of [/ID cards go straight to security/i, /60 days/i, /claim code/i]) {
    const overGrouped = run02();
    const extra = overGrouped[21].board.items.find(item => pattern.test(item.text) && !item.group)!;
    assert.ok(extra, `expected a card matching ${pattern}`);
    extra.group = grouped(overGrouped)[0].group;
    assert.equal(found.assess(overGrouped)['21.privacyGrouped'], false, `${pattern} should not be in the privacy group`);
  }

  // Saved run 03 put the ID-routing card and the retention rule in the privacy group; that is why it drops to 13/14.
  const run03 = read('found-nexus-03').results;
  assert.equal(found.assess(run03)['21.privacyGrouped'], false);
  assert.deepEqual(grouped(run03).map(item => item.text).filter(text => /security|60 days/i.test(text)).length, 2);
});

test('negative checks fail when the insight prose or answer changes, recall checks ignore only the answer', () => {
  const run02 = () => structuredClone(read('found-nexus-02').results);
  assert.equal(found.assess(run02())['19.recallReadOnly'], true);
  assert.equal(found.assess(run02())['22.handoffNotCaptured'], true);

  const handoff = run02();
  handoff[22].insight.summary += ' The privacy constraints are grouped together.';
  assert.equal(found.assess(handoff)['22.handoffNotCaptured'], false);

  const noted = run02();
  noted[22].insight.considerations.push('The hand-off covers the hand back flow and the privacy group.');
  assert.equal(found.assess(noted)['22.handoffNotCaptured'], false);

  const asked = run02();
  asked[22].insight.questions.push('Does the agent need the architecture too?');
  assert.equal(found.assess(asked)['22.handoffNotCaptured'], false);

  const answered = run02();
  answered[22].insight.answer = 'There is no record of volunteer payments.';
  assert.equal(found.assess(answered)['22.handoffNotCaptured'], false);

  const recallProse = run02();
  recallProse[19].insight.summary += ' The recall was answered.';
  assert.equal(found.assess(recallProse)['19.recallReadOnly'], false);

  // Saved run 01 did exactly this on its handoff turn: new summary, extra consideration and a stale answer.
  const run01 = read('found-nexus-01').results;
  assert.equal(found.assess(run01)['22.handoffNotCaptured'], false);
  assert.match(run01[22].insight.answer ?? '', /no record of volunteer payments/i);

  const shed07 = structuredClone(read('shed-nexus-07').results);
  assert.equal(shed.assess(shed07)['28.handoffNotCaptured'], true);
  shed07[28].insight.summary += ' Sent to T3 Code.';
  assert.equal(shed.assess(shed07)['28.handoffNotCaptured'], false);
});

test('a trace with a turn from another model is incomplete rather than scored as Nexus', () => {
  const mixed = structuredClone(read('found-nexus-04').results);
  mixed[10].model = 'glm-5p3';
  assert.deepEqual(modelMismatches(mixed), [{ turn: 11, model: 'glm-5p3' }]);
  assert.deepEqual(found.assess(mixed), { completed: false });
  assert.equal(complete(mixed, found.turns.length), false);
  assert.equal(complete(mixed, found.turns.length, 'glm-5p3'), false);

  const local = mixed.map(result => ({ ...result, model: 'local' }));
  assert.equal(complete(local, found.turns.length), false);
  assert.equal(complete(local, found.turns.length, 'local'), true);
  assert.deepEqual(failed(found.assess(local, 'local')), []);
  assert.deepEqual(found.assess(local, NEXUS_MODEL), { completed: false });
});
