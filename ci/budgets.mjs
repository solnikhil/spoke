import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { latencyStats } from '../benchmarkSpeed.ts';

const directory = process.argv[2];
assert.ok(directory, 'Usage: node ci/budgets.mjs <report-directory>');
const read = name => readFileSync(join(directory, name), 'utf8');

function budget(label, value, limit) {
  console.log(`${label}: ${value} / ${limit}`);
  assert.ok(Number.isFinite(value) && value >= 0 && value <= limit, `${label} outside budget`);
}

for (const cap of [48, 200, 256]) {
  const report = JSON.parse(read(`current-${cap}.json`));
  assert.equal(report.id, 'session-soak');
  assert.equal(report.seed, 20261217);
  assert.equal(report.cap, cap);
  assert.equal(report.turns, 1000);
  assert.equal(report.ops.turns, report.turns);
  assert.ok(Object.keys(report.checks).length >= 18);
  for (const [name, passed] of Object.entries(report.checks)) assert.equal(passed, true, name);
  assert.deepEqual(report.failures, []);
  assert.equal(report.storage.overVaultLimitTurns, 0);
  budget(`${cap} peak bytes`, report.storage.peakSnapshotBytes, 512 * 1024);
  budget(`${cap} wall ms`, report.wallMs, 120000);
  for (const [phase, limit] of [['turn', 15], ['persist', 25]]) {
    const metric = report.latency[phase];
    assert.equal(metric.count, report.turns);
    budget(`${cap} ${phase} p95 ms`, metric.p95Ms, limit);
  }
}

const cases = new Set(['390-speed', '390-visual', '1440-speed', '1440-visual']);
for (const line of read('canvas.jsonl').trim().split(/\r?\n/)) {
  const { width, scenario, warmups, rows, stats } = JSON.parse(line);
  const key = `${width}-${scenario}`;
  assert.ok(cases.delete(key), `Unexpected or duplicate case: ${key}`);
  assert.equal(warmups, 2);
  assert.equal(rows.length, 25);
  for (const phase of ['local', 'preview', 'result']) {
    const samples = rows.map(row => row[phase]);
    assert.ok(samples.every(ms => Number.isFinite(ms) && ms >= 0));
    const measured = latencyStats(samples);
    assert.deepEqual(stats[phase], measured);
    budget(`${key} ${phase} p95 ms`, measured.p95Ms, 75);
  }
}
assert.equal(cases.size, 0, `Missing: ${[...cases].join(', ')}`);
