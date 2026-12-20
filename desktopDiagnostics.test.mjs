import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const diagnostics = require('./desktop/diagnostics.cjs');
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const CONTEXT = { version: '0.1.0', electron: '42.0.0', platform: 'win32', arch: 'x64', packaged: true, port: 5185 };

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'spoke-diag-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('diagnostic records only keep allowlisted metadata', () => {
  const record = diagnostics.createRecord('renderer-crash', {
    reason: 'crashed',
    exitCode: 5,
    message: 'C:\\Users\\alice\\Documents\\private notes.txt',
    stack: 'Error: token ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    url: 'https://example.test/?key=AIzaabcdefghijklmnopqrstuvwxyz0123456789',
    path: 'C:\\Users\\alice',
    transcript: 'secret board text',
  }, CONTEXT, new Date('2026-12-18T10:00:00.000Z'));
  assert.deepEqual(Object.keys(record), [
    'schema', 'event', 'at', 'sequence', 'version', 'electron', 'platform', 'arch', 'packaged', 'port',
    'reason', 'code', 'stage', 'attempt', 'exitCode', 'processType',
  ]);
  assert.equal(record.event, 'renderer-crash');
  assert.equal(record.reason, 'crashed');
  assert.equal(record.exitCode, 5);
  assert.equal(record.at, '2026-12-18T10:00:00.000Z');
  assert.equal(record.packaged, true);
  const text = diagnostics.serialize(record);
  for (const secret of ['alice', 'private notes', 'ghp_', 'AIza', 'transcript', 'secret board']) {
    assert.equal(text.includes(secret), false, secret);
  }
});

test('untrusted field values fall back to safe defaults', () => {
  const record = diagnostics.createRecord('renderer-crash', {
    reason: 'C:\\Users\\alice\\boom with spaces',
    code: 'eaddrinuse',
    stage: 'C:\\Users\\alice',
    exitCode: '5',
    attempt: 1000,
    processType: 'renderer-evil',
  }, { version: '0.1.0; rm -rf', electron: 'bad', platform: 'WIN32\\x', arch: '', packaged: 'yes', port: 99999 }, new Date('invalid'));
  assert.equal(record.reason, 'unknown');
  assert.equal(record.code, null);
  assert.equal(record.stage, null);
  assert.equal(record.exitCode, null);
  assert.equal(record.attempt, null);
  assert.equal(record.processType, null);
  assert.equal(record.version, 'unknown');
  assert.equal(record.electron, 'unknown');
  assert.equal(record.platform, 'unknown');
  assert.equal(record.arch, 'unknown');
  assert.equal(record.packaged, false);
  assert.equal(record.port, null);
  assert.equal(record.at, new Date(0).toISOString());
  assert.equal(diagnostics.createRecord('not-an-event', {}, CONTEXT).event, 'unknown');
});

test('recordEvent writes sanitized history and last record with increasing sequence', t => {
  const dir = tempDir(t);
  const now = new Date('2026-12-18T10:00:00.000Z');
  const first = diagnostics.recordEvent(dir, 'renderer-crash', { reason: 'crashed', exitCode: 5 }, CONTEXT, now);
  const second = diagnostics.recordEvent(dir, 'service-exit', { reason: 'exited', exitCode: 1 }, CONTEXT, new Date(now.getTime() + 1000));
  assert.equal(first.sequence, 1);
  assert.equal(second.sequence, 2);
  const history = readFileSync(path.join(dir, diagnostics.HISTORY_FILE), 'utf8');
  const last = readFileSync(path.join(dir, diagnostics.LAST_FILE), 'utf8');
  assert.equal(history.trim().split(/\r?\n/).length, 2);
  assert.equal(JSON.parse(last).sequence, 2);
  assert.equal(history.includes(ROOT), false);
  assert.equal(history.includes(os.userInfo().username), false);
  assert.deepEqual(diagnostics.readHistory(dir).map(record => record.event), ['renderer-crash', 'service-exit']);
});

test('history stays bounded and drops oldest records when full', t => {
  const dir = tempDir(t);
  const start = Date.parse('2026-12-18T10:00:00.000Z');
  for (let index = 0; index < 120; index += 1) {
    diagnostics.recordEvent(dir, 'renderer-load-failed', { reason: 'load-failed', code: 'LOAD_FAILED', attempt: index % 3 }, CONTEXT, new Date(start + index * 1000));
  }
  const size = diagnostics.historySize(dir);
  assert.ok(size <= diagnostics.MAX_BYTES, `history grew to ${size}`);
  const history = diagnostics.readHistory(dir);
  assert.ok(history.length >= 10 && history.length < 120, `unexpected history length ${history.length}`);
  assert.equal(history.at(-1).attempt, 119 % 3);
  assert.equal(history.at(-1).sequence, 120);
  const sequences = history.map(record => record.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b));
  assert.equal(new Set(sequences).size, sequences.length);
});

test('corrupt or tampered history is ignored or re-sanitized on read', t => {
  const dir = tempDir(t);
  mkdirSync(dir, { recursive: true });
  const valid = diagnostics.createRecord('renderer-crash', { reason: 'crashed', exitCode: 5 }, { ...CONTEXT, sequence: 4 }, new Date('2026-12-18T10:00:00.000Z'));
  const tampered = { ...valid, sequence: 5, reason: 'C:\\Users\\alice\\notes', message: 'private text', exitCode: 999999999999 };
  writeFileSync(path.join(dir, diagnostics.HISTORY_FILE), [
    'not json',
    '{"schema":1,"event":"renderer-crash","at":"nope"}',
    JSON.stringify({ schema: 2, event: 'renderer-crash', at: valid.at }),
    JSON.stringify(valid),
    JSON.stringify(tampered),
    '',
  ].join('\n'));
  const history = diagnostics.readHistory(dir);
  assert.equal(history.length, 2);
  assert.equal(history[0].sequence, 4);
  assert.equal(history[1].reason, 'unknown');
  assert.equal(history[1].exitCode, null);
  assert.equal('message' in history[1], false);
  assert.equal(JSON.stringify(history).includes('private text'), false);
});

test('recentEvents filters by event and time window', t => {
  const dir = tempDir(t);
  const base = Date.parse('2026-12-18T10:00:00.000Z');
  diagnostics.recordEvent(dir, 'renderer-crash', { reason: 'crashed', exitCode: 5 }, CONTEXT, new Date(base));
  diagnostics.recordEvent(dir, 'service-exit', { reason: 'exited', exitCode: 1 }, CONTEXT, new Date(base + 1000));
  diagnostics.recordEvent(dir, 'renderer-crash', { reason: 'oom', exitCode: 9 }, CONTEXT, new Date(base + 20000));
  assert.deepEqual(diagnostics.recentEvents(dir, 'renderer-crash', base + 21000, 60000), [base, base + 20000]);
  assert.deepEqual(diagnostics.recentEvents(dir, 'renderer-crash', base + 100000, 60000), []);
  assert.deepEqual(diagnostics.recentEvents(dir, 'service-exit', base + 5000, 60000), [base + 1000]);
  assert.deepEqual(diagnostics.recentEvents(dir, 'renderer-crash', base - 200000, 60000), []);
});

test('recovery policy escalates and resets after the window', () => {
  const now = Date.parse('2026-12-18T10:00:00.000Z');
  assert.deepEqual(diagnostics.planRecovery([], { now }), { action: 'reload', crashes: 1, repeated: false });
  assert.deepEqual(diagnostics.planRecovery([now - 1000], { now }), { action: 'reset', crashes: 2, repeated: true });
  assert.deepEqual(diagnostics.planRecovery([now - 30000, now - 1000], { now }), { action: 'stop', crashes: 3, repeated: true });
  assert.deepEqual(diagnostics.planRecovery([now - 30000, now - 1000, now - 500], { now }), { action: 'stop', crashes: 4, repeated: true });
  assert.deepEqual(diagnostics.planRecovery([now - 200000, now - 190000], { now }), { action: 'reload', crashes: 1, repeated: false });
  assert.deepEqual(diagnostics.planRecovery([now - 30000, NaN, now + 999999], { now }), { action: 'reset', crashes: 2, repeated: true });
  assert.deepEqual(diagnostics.planRecovery([now - 30000], { now, windowMs: 10000 }), { action: 'reload', crashes: 1, repeated: false });
});

test('renderer crash ladder escalates reload, reset, stop when the current crash is recorded after planning', t => {
  const dir = tempDir(t);
  const base = Date.parse('2026-12-18T10:00:00.000Z');
  const actions = [];
  for (let crash = 0; crash < 4; crash += 1) {
    const now = new Date(base + crash * 1000);
    // Same order as desktop/main.cjs: read prior crashes, record this one, then plan.
    const recent = diagnostics.recentEvents(dir, 'renderer-crash', now.getTime());
    diagnostics.recordEvent(dir, 'renderer-crash', { reason: 'crashed', exitCode: 5, stage: 'running' }, CONTEXT, now);
    actions.push(diagnostics.planRecovery(recent, { now: now.getTime() }).action);
  }
  assert.deepEqual(actions, ['reload', 'reset', 'stop', 'stop']);
  assert.equal(diagnostics.recentEvents(dir, 'renderer-crash', base + 4000).length, 4);
});

test('describe formats only known diagnostic fields', () => {
  const record = diagnostics.createRecord('service-start-failed', { reason: 'restart-failed', code: 'PORT_IN_USE', stage: 'running', exitCode: 2 }, CONTEXT);
  const text = diagnostics.describe(record);
  assert.equal(text, 'service-start-failed, reason restart-failed, exit 2, code PORT_IN_USE, stage running, Spoke 0.1.0, win32 x64');
  assert.equal(diagnostics.describe(null), 'No diagnostics recorded.');
});

test('recordEvent never throws when the diagnostics location is unusable', t => {
  const dir = tempDir(t);
  const blocker = path.join(dir, 'file');
  writeFileSync(blocker, 'x');
  assert.equal(diagnostics.recordEvent(blocker, 'renderer-crash', { reason: 'crashed' }, CONTEXT), null);
  assert.deepEqual(diagnostics.readHistory(blocker), []);
  assert.deepEqual(diagnostics.recentEvents(blocker, 'renderer-crash'), []);
  assert.equal(diagnostics.clearHistory(path.join(dir, 'missing')), true);
});
