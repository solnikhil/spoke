import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav } from './benchmarkSpeechWav.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SAPI_SCRIPT = path.join(ROOT, 'benchmarkSpeechSapi.ps1');

export const SAPI_CORPUS = [
  {
    id: 'general-signup',
    category: 'general',
    quick: true,
    terms: [],
    text: 'Add a card for the signup form and connect it to the welcome email.',
  },
  {
    id: 'general-clinic',
    category: 'general',
    quick: false,
    terms: [],
    text: 'The clinic needs appointment reminders, patient intake, triage, and a simple discharge summary.',
  },
  {
    id: 'general-onboarding',
    category: 'general',
    quick: false,
    terms: [],
    text: 'Move the billing notes below the onboarding checklist, then group the open questions together.',
  },
  {
    id: 'general-bakery',
    category: 'general',
    quick: false,
    terms: [],
    text: 'Compare the bakery pickup slot with online orders and keep the receipt visible on the board.',
  },
  {
    id: 'general-transit',
    category: 'general',
    quick: false,
    terms: [],
    text: 'Rename the selected card to monthly passes, then add a route timetable beside it.',
  },
  {
    id: 'general-interviews',
    category: 'general',
    quick: false,
    terms: [],
    text: 'Summarize the interview notes and list every unresolved question at the bottom.',
  },
  {
    id: 'technical-react',
    category: 'technical',
    quick: true,
    terms: ['React', 'GraphQL', 'Redis'],
    text: 'Connect the React client to the GraphQL gateway and cache session data in Redis.',
  },
  {
    id: 'technical-database',
    category: 'technical',
    quick: false,
    terms: ['TypeScript', 'PostgreSQL', 'SQLite'],
    text: 'Use TypeScript strict mode, PostgreSQL migrations, and a SQLite fixture for the offline tests.',
  },
  {
    id: 'technical-auth',
    category: 'technical',
    quick: true,
    terms: ['OAuth', 'JWT', 'WebRTC'],
    text: 'Configure OAuth with JWT validation and rotate the WebRTC signaling keys.',
  },
  {
    id: 'technical-deploy',
    category: 'technical',
    quick: false,
    terms: ['Docker', 'Kubernetes', 'Kafka', 'Nginx'],
    text: 'Deploy the Docker worker through Kubernetes, then monitor Kafka lag and Nginx request latency.',
  },
  {
    id: 'technical-api',
    category: 'technical',
    quick: false,
    terms: ['gRPC', 'REST', 'API'],
    text: 'Add gRPC health checks, a REST fallback, and an idempotency key for every API retry.',
  },
  {
    id: 'technical-pipeline',
    category: 'technical',
    quick: false,
    terms: ['CI/CD', 'API'],
    text: 'Document the CI/CD pipeline, the feature flag rollout, and the rollback procedure for the API gateway.',
  },
];

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function referenceSha256(samples) {
  const lines = samples.map((sample) => [sample.id, sample.category, sample.terms.join('|'), sample.text].join('\t'));
  return sha256(`${lines.join('\n')}\n`);
}

function corpusSha256(samples) {
  const lines = samples.map((sample) => `${sample.id}\t${sample.audioSha256}\t${sample.text}`);
  return sha256(`${lines.join('\n')}\n`);
}

function normalizeTerms(value) {
  if (Array.isArray(value)) return value.map((term) => String(term).trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

export async function loadManifest(manifestPath) {
  const resolved = path.resolve(manifestPath);
  let text;
  try {
    text = await readFile(resolved, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read manifest ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const digest = sha256(text);
  let entries;
  let format;
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) entries = parsed;
    else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.samples)) entries = parsed.samples;
    else if (parsed && typeof parsed === 'object') entries = [parsed];
    else throw new Error('expected an object or array');
    format = 'json';
  } catch (jsonError) {
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) throw new Error(`Manifest ${resolved} is empty`);
    entries = [];
    for (const [index, line] of lines.entries()) {
      try {
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('expected an object');
        entries.push(parsed);
      } catch (lineError) {
        throw new Error(`Manifest ${resolved} is neither JSON nor valid JSON Lines (line ${index + 1}: ${lineError instanceof Error ? lineError.message : String(lineError)})`);
      }
    }
    format = 'jsonl';
  }
  if (!Array.isArray(entries) || entries.length === 0) throw new Error(`Manifest ${resolved} contains no samples`);

  const directory = path.dirname(resolved);
  const samples = [];
  const seen = new Set();
  for (const [index, entry] of entries.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`Manifest sample ${index + 1} must be an object`);
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `sample-${String(index + 1).padStart(3, '0')}`;
    if (seen.has(id)) throw new Error(`Manifest contains duplicate sample id: ${id}`);
    seen.add(id);
    const audioValue = entry.audio ?? entry.wav ?? entry.path ?? entry.file;
    if (typeof audioValue !== 'string' || !audioValue.trim()) throw new Error(`Manifest sample ${id} is missing an audio path`);
    const audioPath = path.resolve(directory, audioValue);
    if (!existsSync(audioPath) || !statSync(audioPath).isFile()) throw new Error(`Manifest sample ${id} audio file not found: ${audioPath}`);
    const referenceValue = entry.text ?? entry.reference ?? entry.transcript ?? entry.label;
    if (typeof referenceValue !== 'string' || !referenceValue.trim()) throw new Error(`Manifest sample ${id} is missing reference text`);
    const categoryValue = entry.category ?? entry.type;
    const category = typeof categoryValue === 'string' && categoryValue.trim() ? categoryValue.trim().toLowerCase() : 'custom';
    samples.push({
      id,
      text: referenceValue.trim(),
      category,
      terms: normalizeTerms(entry.terms),
      audioPath,
      source: 'manifest',
    });
  }
  return { samples, manifest: { path: resolved, sha256: digest, format, declared: entries.length } };
}

export async function prepareManifestCorpus(manifestPath, { ids = null, quickLimit = null } = {}) {
  const loaded = await loadManifest(manifestPath);
  let selected = loaded.samples;
  if (Array.isArray(ids) && ids.length > 0) {
    selected = ids.map((id) => {
      const match = loaded.samples.find((sample) => sample.id === id);
      if (!match) throw new Error(`Manifest has no sample with id: ${id}`);
      return match;
    });
  } else if (Number.isInteger(quickLimit) && quickLimit > 0) {
    selected = selected.slice(0, quickLimit);
  }
  const samples = [];
  for (const sample of selected) {
    const wav = await readWav(sample.audioPath);
    const raw = await readFile(sample.audioPath);
    samples.push({
      ...sample,
      pcm: wav.pcm,
      audioMs: wav.durationMs,
      audioSha256: sha256(raw),
      wavFormat: wav.source,
    });
  }
  return {
    source: 'manifest',
    samples,
    voice: null,
    manifest: { ...loaded.manifest, selected: samples.length },
    referenceSha256: referenceSha256(samples),
    corpusSha256: corpusSha256(samples),
  };
}

function runPowerShell(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', args, { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(reject, new Error(`PowerShell SAPI synthesis timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish(reject, new Error(`Cannot start powershell.exe: ${error.message}`)));
    child.on('close', (code) => finish(resolve, { code, stdout, stderr }));
  });
}

export async function prepareSyntheticCorpus({ samples, voice = null, rate = 0, tempRoot, timeoutMs = 120000 }) {
  if (process.platform !== 'win32') throw new Error('Synthetic SAPI corpus generation requires Windows');
  const audioDir = path.join(tempRoot, 'sapi');
  await mkdir(audioDir, { recursive: true });
  const requests = samples.map((sample, index) => ({
    id: sample.id,
    text: sample.text,
    path: path.join(audioDir, `${String(index + 1).padStart(3, '0')}-${sample.id.replace(/[^a-zA-Z0-9._-]+/g, '-')}.wav`),
  }));
  const inputPath = path.join(audioDir, 'input.json');
  await writeFile(inputPath, JSON.stringify({ voice, rate, samples: requests }), 'utf8');
  const result = await runPowerShell([
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    SAPI_SCRIPT,
    '-InputJson',
    inputPath,
  ], timeoutMs);
  if (result.code !== 0) {
    const detail = result.stderr.trim() || result.stdout.trim() || `exit code ${result.code}`;
    throw new Error(`SAPI synthesis failed: ${detail}`);
  }
  const lines = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  let summary = null;
  try {
    summary = JSON.parse(lines[lines.length - 1] ?? '');
  } catch {
    throw new Error(`SAPI synthesis returned invalid JSON: ${result.stdout.slice(-500)}`);
  }
  if (!summary || typeof summary.voice !== 'string' || !Array.isArray(summary.samples)) {
    throw new Error('SAPI synthesis returned an unexpected response');
  }
  const prepared = [];
  for (const [index, sample] of samples.entries()) {
    const request = requests[index];
    const wav = await readWav(request.path);
    const raw = await readFile(request.path);
    prepared.push({
      ...sample,
      source: 'sapi',
      wavPath: request.path,
      pcm: wav.pcm,
      audioMs: wav.durationMs,
      audioSha256: sha256(raw),
      wavFormat: wav.source,
    });
  }
  return {
    source: 'sapi',
    samples: prepared,
    voice: {
      name: summary.voice,
      culture: summary.culture ?? null,
      gender: summary.gender ?? null,
      rate: summary.rate ?? rate,
      sapi: summary.sapi ?? null,
    },
    manifest: null,
    audioDir,
    referenceSha256: referenceSha256(prepared),
    corpusSha256: corpusSha256(prepared),
  };
}
