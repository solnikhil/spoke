import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import scenario from './benchmarkConcepts.ts';
import { conceptGuidance } from './concepts.ts';
import type { StudioResult } from './studio.ts';

const fixture = new URL('./benchmark-results/rail-concepts-19368d1.json', import.meta.url);
const { results } = JSON.parse(readFileSync(fixture, 'utf8')) as { results: StudioResult[] };

test('the rail replay keeps the proposed fare outside both handoffs', () => {
  assert.deepEqual(scenario.assess(results), {
    principalGoal: true,
    oneConcept: true,
    suggestionNotApproved: true,
    hesitationChangesNothing: true,
    observationOnly: true,
    correctedInPlace: true,
    handoff: true,
    noUnaskedLinks: true,
  });
});

test('the scorer catches a dropped idea, a later promotion, and stale visual detail in the cloud input', () => {
  const dropped = structuredClone(results);
  dropped[2].board.items = dropped[2].board.items.filter(item => item.status !== 'proposed');
  assert.equal(scenario.assess(dropped).suggestionNotApproved, false);

  const promoted = structuredClone(results);
  promoted.at(-1)!.board.items.find(item => item.status === 'proposed')!.status = 'accepted';
  assert.equal(scenario.assess(promoted).handoff, false);

  const stale = structuredClone(results);
  const feature = stale.at(-1)!.board.items.find(item => item.kind === 'feature' && item.status === 'accepted')!;
  feature.visual = { shape: 'card', lines: ['Departure time'] };
  assert.equal(scenario.assess(stale).handoff, false);
});

test('Nexus examples do not supply the rail scenario answers', () => {
  assert.doesNotMatch(conceptGuidance, /trip overview|arrival time|departure time|ticket fare|missed a connection/i);
});
