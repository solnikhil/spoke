import assert from 'node:assert/strict';
import test from 'node:test';
import benchmark, { latencyStats } from './benchmarkSpeed.ts';
import type { Benchmark } from './benchmarkTypes.ts';
import type { StudioResult } from './studio.ts';

const result = (...texts: string[]): StudioResult => ({
  board: {
    items: texts.map((text, index) => ({
      id: `item-${index}`,
      text,
      x: index * 300,
      y: 0,
      w: 220,
      h: 96,
      color: '#dbeafe',
      kind: 'action',
      status: 'accepted',
    })),
    edges: [],
  },
  insight: { summary: 'ok', decisions: [], questions: [], considerations: [] },
  model: 'fixture',
});

const malformed = (value: unknown) => value as StudioResult;

test('speed benchmark exposes three short comparable synthetic additive turns', () => {
  const fixture: Benchmark = benchmark;
  assert.equal(fixture.id, 'speed');
  assert.equal(fixture.turns.length, 3);
  const lengths = fixture.turns.map(turn => turn.length);
  for (const turn of fixture.turns) {
    assert.ok(turn.trim().length > 0);
    assert.ok(turn.length <= 60);
  }
  assert.ok(Math.max(...lengths) - Math.min(...lengths) <= 10);
  assert.equal(new Set(fixture.turns).size, 3);
  for (const turn of fixture.turns) assert.match(turn, /^Add /);
});

test('assess passes when every turn returns board content', () => {
  const good = [result('Signup form'), result('Signup form', 'Welcome email'), result('Signup form', 'Welcome email', 'Login dashboard')];
  assert.deepEqual(benchmark.assess(good), {
    results: true,
    content: true,
    turn1: true,
    turn2: true,
    turn3: true,
  });
});

test('a fast unchanged board is not a successful addition', () => {
  const same = result('Signup form', 'Welcome email', 'First login');
  assert.equal(benchmark.assess([same, same, same]).content, false);
});

test('assess fails empty, blank, missing and malformed results', () => {
  const empty = benchmark.assess([result(), result('Welcome email'), result('Login dashboard')]);
  assert.equal(empty.content, false);
  assert.equal(empty.turn1, false);
  assert.equal(empty.turn2, true);

  const blank = benchmark.assess([result('Signup form'), result('   '), result('Login dashboard')]);
  assert.equal(blank.content, false);
  assert.equal(blank.turn2, false);

  const short = benchmark.assess([result('Signup form'), result('Welcome email')]);
  assert.equal(short.results, false);
  assert.equal(short.content, false);
  assert.equal(short.turn3, false);

  const broken = benchmark.assess([
    result('Signup form'),
    malformed({ board: { items: [{ id: 'x' }] }, insight: {}, model: 'fixture' }),
    malformed(undefined),
  ]);
  assert.equal(broken.results, true);
  assert.equal(broken.content, false);
  assert.equal(broken.turn1, true);
  assert.equal(broken.turn2, false);
  assert.equal(broken.turn3, false);

  const none = benchmark.assess(malformed(null));
  assert.equal(none.results, false);
  assert.equal(none.content, false);
});

test('latencyStats handles an empty sample', () => {
  assert.deepEqual(latencyStats([]), { count: 0, medianMs: null, p95Ms: null, maxMs: null });
});

test('latencyStats uses the standard median for odd and even counts', () => {
  assert.deepEqual(latencyStats([30, 10, 20]), { count: 3, medianMs: 20, p95Ms: 30, maxMs: 30 });
  assert.deepEqual(latencyStats([40, 10, 30, 20]), { count: 4, medianMs: 25, p95Ms: 40, maxMs: 40 });
  assert.deepEqual(latencyStats([5]), { count: 1, medianMs: 5, p95Ms: 5, maxMs: 5 });
});

test('latencyStats uses nearest-rank p95 without mutating input', () => {
  const twenty = Array.from({ length: 20 }, (_, index) => 20 - index);
  const snapshot = [...twenty];
  assert.deepEqual(latencyStats(twenty), { count: 20, medianMs: 10.5, p95Ms: 19, maxMs: 20 });
  assert.deepEqual(twenty, snapshot);

  const hundred = Array.from({ length: 100 }, (_, index) => index + 1);
  assert.deepEqual(latencyStats(hundred), { count: 100, medianMs: 50.5, p95Ms: 95, maxMs: 100 });

  const ten = Array.from({ length: 10 }, (_, index) => (index + 1) * 10);
  assert.deepEqual(latencyStats(ten), { count: 10, medianMs: 55, p95Ms: 100, maxMs: 100 });

  const twentyOne = Array.from({ length: 21 }, (_, index) => index + 1);
  assert.deepEqual(latencyStats(twentyOne), { count: 21, medianMs: 11, p95Ms: 20, maxMs: 21 });
});
