const { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const SCHEMA = 1;
const HISTORY_FILE = 'diagnostics.jsonl';
const LAST_FILE = 'last.json';
const MAX_BYTES = 16 * 1024;
const MAX_ENTRIES = 100;
const MAX_TEXT = 48;

const EVENTS = new Set([
  'app-start-failed',
  'renderer-crash',
  'renderer-unresponsive',
  'renderer-load-failed',
  'service-exit',
  'service-start-failed',
  'child-process-gone',
  'uncaught-exception',
  'update-error',
]);

const STAGES = new Set(['start', 'load', 'ready', 'running', 'update', 'main']);
const PROCESS_TYPES = new Set(['gpu', 'utility', 'zygote', 'sandbox-helper', 'other']);

function cleanToken(value, pattern, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= MAX_TEXT && pattern.test(trimmed) ? trimmed : fallback;
}

function cleanInteger(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

function cleanVersion(value) {
  return cleanToken(value, /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,24})?$/, 'unknown');
}

function cleanTimestamp(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date(0).toISOString();
}

function createRecord(event, fields = {}, context = {}, now = new Date()) {
  const name = EVENTS.has(event) ? event : 'unknown';
  const record = {
    schema: SCHEMA,
    event: name,
    at: cleanTimestamp(now),
    sequence: cleanInteger(context.sequence, 0, 1e9) ?? 0,
    version: cleanVersion(context.version),
    electron: cleanVersion(context.electron),
    platform: cleanToken(context.platform, /^[a-z0-9]{1,16}$/, 'unknown'),
    arch: cleanToken(context.arch, /^[a-z0-9]{1,16}$/, 'unknown'),
    packaged: context.packaged === true,
    port: cleanInteger(context.port, 1, 65535),
    reason: cleanToken(fields.reason, /^[A-Za-z0-9_-]{1,48}$/, 'unknown'),
    code: cleanToken(fields.code, /^[A-Z0-9_]{1,24}$/, null),
    stage: STAGES.has(fields.stage) ? fields.stage : null,
    attempt: cleanInteger(fields.attempt, 0, 100),
    exitCode: cleanInteger(fields.exitCode, -2147483648, 2147483647),
    processType: PROCESS_TYPES.has(fields.processType) ? fields.processType : null,
  };
  return record;
}

function serialize(record) {
  return `${JSON.stringify(record)}\n`;
}

function ensureDir(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
}

function writeAtomic(file, contents) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, contents, { encoding: 'utf8', mode: 0o600 });
  renameSync(temporary, file);
}

function parseHistory(text) {
  const records = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (!value || value.schema !== SCHEMA || !EVENTS.has(value.event) || typeof value.at !== 'string') continue;
      const at = new Date(value.at);
      if (!Number.isFinite(at.getTime())) continue;
      records.push(createRecord(value.event, value, value, at));
    } catch {
      continue;
    }
  }
  return records;
}

function readHistory(directory, limit = MAX_ENTRIES) {
  try {
    const records = parseHistory(readFileSync(join(directory, HISTORY_FILE), 'utf8'));
    return limit > 0 ? records.slice(-limit) : [];
  } catch {
    return [];
  }
}

function recordEvent(directory, event, fields = {}, context = {}, now = new Date()) {
  try {
    ensureDir(directory);
    const history = readHistory(directory);
    const previous = history[history.length - 1]?.sequence ?? 0;
    const record = createRecord(event, fields, { ...context, sequence: previous + 1 }, now);
    const line = serialize(record);
    let next = `${history.map(serialize).join('')}${line}`;
    if (Buffer.byteLength(next, 'utf8') > MAX_BYTES) {
      const recent = [...history, record].slice(-Math.floor(MAX_ENTRIES / 2));
      next = recent.map(serialize).join('');
    }
    writeAtomic(join(directory, HISTORY_FILE), next);
    writeAtomic(join(directory, LAST_FILE), `${JSON.stringify(record, null, 2)}\n`);
    return record;
  } catch {
    return null;
  }
}

function recentEvents(directory, event, now = Date.now(), windowMs = 180000) {
  const cutoff = now - windowMs;
  const ceiling = now + 60000;
  return readHistory(directory)
    .filter(record => record.event === event)
    .map(record => Date.parse(record.at))
    .filter(time => Number.isFinite(time) && time >= cutoff && time <= ceiling)
    .sort((left, right) => left - right);
}

function planRecovery(recent, options = {}) {
  const windowMs = options.windowMs ?? 180000;
  const now = options.now ?? Date.now();
  const prior = recent.filter(time => Number.isFinite(time) && time >= now - windowMs && time <= now + 60000).length;
  if (prior === 0) return { action: 'reload', crashes: 1, repeated: false };
  if (prior === 1) return { action: 'reset', crashes: 2, repeated: true };
  return { action: 'stop', crashes: prior + 1, repeated: true };
}

function describe(record) {
  if (!record || typeof record !== 'object') return 'No diagnostics recorded.';
  const parts = [`${record.event}`, `reason ${record.reason}`];
  if (record.exitCode !== null && record.exitCode !== undefined) parts.push(`exit ${record.exitCode}`);
  if (record.code) parts.push(`code ${record.code}`);
  if (record.stage) parts.push(`stage ${record.stage}`);
  if (record.processType) parts.push(`process ${record.processType}`);
  parts.push(`Spoke ${record.version}`, `${record.platform} ${record.arch}`);
  return parts.join(', ');
}

function clearHistory(directory) {
  try {
    rmSync(directory, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

function historySize(directory) {
  try {
    return statSync(join(directory, HISTORY_FILE)).size;
  } catch {
    return 0;
  }
}

module.exports = {
  SCHEMA,
  HISTORY_FILE,
  LAST_FILE,
  MAX_BYTES,
  MAX_ENTRIES,
  EVENTS,
  createRecord,
  serialize,
  recordEvent,
  readHistory,
  recentEvents,
  planRecovery,
  describe,
  clearHistory,
  historySize,
};
