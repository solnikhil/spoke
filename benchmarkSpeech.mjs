import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAPI_CORPUS, prepareManifestCorpus, prepareSyntheticCorpus } from './benchmarkSpeechCorpus.mjs';
import { aggregateTrials, scoreTranscript, termHits } from './benchmarkSpeechMetrics.mjs';
import { FRAME_BYTES, FRAME_MS, SAMPLE_RATE, buildFrames } from './benchmarkSpeechWav.mjs';
import { ENGINES, probeEngines, pythonCommand, runWorkerTrial } from './benchmarkSpeechWorker.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA = 'spoke.speech-benchmark.v1';
const QUICK_SAMPLE_LIMIT = 3;
const DEFAULT_SEED = 'spoke-speech-v1';
const CONDITIONS = {
  clean: { id: 'clean', snrDb: null },
  noise20: { id: 'noise20', snrDb: 20 },
  noise10: { id: 'noise10', snrDb: 10 },
};

const HELP = `Spoke offline speech benchmark

Usage:
  node benchmarkSpeech.mjs [options]

Options:
  --quick                     Use the 3-sample synthetic quick set, clean + noise10, and one repeat
  --engines <list>            Comma-separated engines: moonshine, whisper, parakeet (default: all available)
  --refine                    Check Moonshine finals with Parakeet (use --engines moonshine)
  --conditions <list>         Comma-separated conditions: clean, noise20, noise10
                              Default: clean,noise20,noise10 (quick: clean,noise10)
  --samples <list>            Comma-separated sample ids; overrides the quick corpus subset
  --manifest <file>           Benchmark your own labelled WAVs instead of SAPI synthetic speech
  --voice <name>              SAPI voice name (default: Zira when installed, otherwise the first en-US voice)
  --rate <n>                  SAPI speaking rate from -10 to 10 (default: 0)
  --repeats <n>               Trials per sample, condition and engine (default: 1)
  --retries <n>               Extra attempts after a failed worker trial (default: 1)
  --seed <text>               Deterministic noise seed (default: ${DEFAULT_SEED})
  --trailing-silence-ms <n>   Trailing silence sent after each utterance (default: 1600)
  --timeout-ms <n>            Per-trial worker timeout in milliseconds (default: 60000)
  --out <file>                Also write the JSON report to this file
  --keep-audio                Keep generated SAPI WAV files and report their directory
  --quiet                     Suppress progress and summary lines on stderr
  --help, -h                  Show this help

Manifest formats:
  JSON:
    {"samples":[{"id":"greeting","audio":"wav/greeting.wav","text":"Hello there.","category":"general","terms":[]}]}
  JSON Lines:
    One sample object per line. audio, wav, path or file selects the WAV. text, reference, transcript
    or label selects the transcript. Paths are relative to the manifest. terms and category are optional.
  With --quick, a manifest uses its first ${QUICK_SAMPLE_LIMIT} samples unless --samples is given.

Output:
  One JSON report goes to stdout. Progress and a summary table go to stderr.
  Exit 0 when every trial completes, 1 when any trial fails, 2 for invalid arguments or setup errors.
`;

function parseList(value) {
  return value.split(',').map((item) => item.trim()).filter(Boolean);
}

function integerOption(name, value, minimum, maximum) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new Error(`Invalid value for ${name}: ${value} (expected an integer from ${minimum} to ${maximum})`);
  }
  return number;
}

export function parseArgs(argv) {
  const options = {
    quick: false,
    refine: false,
    engines: null,
    conditions: null,
    samples: null,
    manifest: null,
    voice: null,
    rate: 0,
    repeats: 1,
    retries: 1,
    seed: DEFAULT_SEED,
    trailingSilenceMs: 1600,
    timeoutMs: 60000,
    out: null,
    keepAudio: false,
    quiet: false,
    help: false,
  };
  const valueOptions = {
    '--engines': 'engines',
    '--conditions': 'conditions',
    '--samples': 'samples',
    '--manifest': 'manifest',
    '--voice': 'voice',
    '--rate': 'rate',
    '--repeats': 'repeats',
    '--retries': 'retries',
    '--seed': 'seed',
    '--trailing-silence-ms': 'trailingSilenceMs',
    '--timeout-ms': 'timeoutMs',
    '--out': 'out',
  };
  const flagOptions = {
    '--quick': 'quick',
    '--refine': 'refine',
    '--keep-audio': 'keepAudio',
    '--quiet': 'quiet',
    '--help': 'help',
    '-h': 'help',
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (Object.hasOwn(flagOptions, argument)) {
      options[flagOptions[argument]] = true;
      continue;
    }
    let name = argument;
    let value;
    const equals = argument.indexOf('=');
    if (argument.startsWith('--') && equals !== -1) {
      name = argument.slice(0, equals);
      value = argument.slice(equals + 1);
    }
    if (!Object.hasOwn(valueOptions, name)) throw new Error(`Unknown option: ${argument}`);
    if (value === undefined) {
      index++;
      if (index >= argv.length) throw new Error(`Missing value for ${name}`);
      value = argv[index];
    }
    options[valueOptions[name]] = value;
  }
  if (options.engines !== null) options.engines = parseList(String(options.engines));
  if (options.conditions !== null) options.conditions = parseList(String(options.conditions));
  if (options.samples !== null) options.samples = parseList(String(options.samples));
  if (options.manifest !== null) {
    options.manifest = String(options.manifest).trim();
    if (!options.manifest) throw new Error('--manifest requires a file path');
  }
  if (options.voice !== null) {
    options.voice = String(options.voice).trim();
    if (!options.voice) throw new Error('--voice requires a name');
  }
  options.rate = integerOption('--rate', options.rate, -10, 10);
  options.repeats = integerOption('--repeats', options.repeats, 1, 50);
  options.retries = integerOption('--retries', options.retries, 0, 5);
  options.trailingSilenceMs = integerOption('--trailing-silence-ms', options.trailingSilenceMs, 0, 10000);
  options.timeoutMs = integerOption('--timeout-ms', options.timeoutMs, 5000, 600000);
  options.seed = String(options.seed).trim();
  if (!options.seed) throw new Error('--seed must not be empty');
  if (options.out !== null) {
    options.out = String(options.out).trim();
    if (!options.out) throw new Error('--out requires a file path');
  }
  return options;
}

function selectSyntheticSamples(options) {
  if (Array.isArray(options.samples) && options.samples.length > 0) {
    return options.samples.map((id) => {
      const match = SAPI_CORPUS.find((sample) => sample.id === id);
      if (!match) throw new Error(`Unknown synthetic sample id: ${id}. Available: ${SAPI_CORPUS.map((sample) => sample.id).join(', ')}`);
      return match;
    });
  }
  if (options.quick) return SAPI_CORPUS.filter((sample) => sample.quick);
  return [...SAPI_CORPUS];
}

function selectConditions(options) {
  const ids = Array.isArray(options.conditions) && options.conditions.length > 0
    ? options.conditions
    : options.quick
      ? ['clean', 'noise10']
      : ['clean', 'noise20', 'noise10'];
  if (ids.length === 0) throw new Error('At least one condition is required');
  const conditions = [];
  for (const id of ids) {
    if (!Object.hasOwn(CONDITIONS, id)) throw new Error(`Unknown condition: ${id}. Available: ${Object.keys(CONDITIONS).join(', ')}`);
    if (!conditions.some((condition) => condition.id === id)) conditions.push(CONDITIONS[id]);
  }
  return conditions;
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function formatMs(value) {
  return Number.isFinite(value) ? `${Math.round(value)}ms` : 'n/a';
}

function formatPercent(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : 'n/a';
}

function buildTrial({ engine, condition, sample, repeat, result, attempts, attemptErrors }) {
  const trial = {
    engine,
    condition: condition.id,
    sampleId: sample.id,
    repeat,
    attempts,
    attemptErrors: [...attemptErrors],
    category: sample.category,
    reference: sample.text,
    hypothesis: result.finalTranscript ?? null,
    completed: false,
    error: result.error ?? null,
    wer: null,
    counts: null,
    technicalTerms: [...sample.terms],
    technicalTermHits: 0,
    technicalTermMisses: [...sample.terms],
    audioMs: round(sample.audioMs, 1),
    firstPartialMs: round(result.firstPartialMs, 1),
    finalMs: round(result.finalMs, 1),
    finalizationMs: round(result.finalizationMs, 1),
    startupMs: round(result.startupMs, 1),
    updates: result.updates,
    firstPartial: result.firstPartial ?? null,
    finalizedBy: result.finalizedBy ?? null,
    audioFrames: result.audioFrames,
    silenceFrames: result.silenceFrames,
    sentFrames: result.sentFrames,
  };
  if (!result.ok) return { ...trial, stderrTail: result.stderrTail ?? '' };
  const score = scoreTranscript(sample.text, result.finalTranscript ?? '');
  const terms = termHits(sample.terms, score.hypothesisTokens);
  return {
    ...trial,
    completed: true,
    hypothesis: result.finalTranscript ?? '',
    normalizedReference: score.normalizedReference,
    normalizedHypothesis: score.normalizedHypothesis,
    wer: round(score.wer, 6),
    counts: score.counts,
    technicalTermHits: terms.hits.length,
    technicalTermMisses: terms.misses,
  };
}

function corpusReport(corpus, options) {
  return {
    source: corpus.source,
    sampleCount: corpus.samples.length,
    referenceSha256: corpus.referenceSha256,
    corpusSha256: corpus.corpusSha256,
    voice: corpus.voice,
    manifest: corpus.manifest,
    audioDir: options.keepAudio && corpus.audioDir ? corpus.audioDir : null,
    samples: corpus.samples.map((sample) => ({
      id: sample.id,
      text: sample.text,
      category: sample.category,
      terms: sample.terms,
      audioMs: round(sample.audioMs, 1),
      audioSha256: sample.audioSha256,
      ...(sample.source === 'manifest' ? { audioFile: sample.audioPath } : {}),
    })),
  };
}

function engineLine(summary) {
  const latency = summary.latencyMs;
  return `${summary.engine}: WER ${formatPercent(summary.wer)} | first partial median ${formatMs(latency.firstPartial.medianMs)} (n=${latency.firstPartial.count}) | final median ${formatMs(latency.final.medianMs)} p95 ${formatMs(latency.final.p95Ms)} (n=${latency.final.count}) | completed ${summary.counts.completed}/${summary.counts.trials} | failed ${summary.counts.failed}`;
}

export async function main(argv = process.argv.slice(2)) {
  const runStartedAt = performance.now();
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`benchmarkSpeech: ${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
    return 2;
  }
  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const log = (line) => {
    if (!options.quiet) process.stderr.write(`${line}\n`);
  };
  let tempRoot = null;
  try {
    const conditions = selectConditions(options);
    const python = pythonCommand(ROOT);
    const available = await probeEngines({ python });
    const engines = Array.isArray(options.engines) && options.engines.length > 0
      ? options.engines
      : ENGINES.filter((engine) => available[engine]);
    const unknownEngines = engines.filter((engine) => !ENGINES.includes(engine));
    if (options.refine && (engines.length !== 1 || engines[0] !== 'moonshine')) throw new Error('Use --engines moonshine with --refine');
    if (unknownEngines.length > 0) throw new Error(`Unknown engine(s): ${unknownEngines.join(', ')}. Available: ${ENGINES.join(', ')}`);
    if (engines.length === 0) throw new Error('No local voice engine is available. Provision one with setup-voice.ps1 or set SPOKE_VOICE_PYTHON.');
    const unavailable = engines.filter((engine) => !available[engine]);
    if (unavailable.length > 0) {
      const ready = ENGINES.filter((engine) => available[engine]);
      throw new Error(`Local voice engine(s) not available: ${unavailable.join(', ')}. Available: ${ready.join(', ') || 'none'}.`);
    }

    let corpus;
    if (options.manifest) {
      corpus = await prepareManifestCorpus(options.manifest, {
        ids: Array.isArray(options.samples) && options.samples.length > 0 ? options.samples : null,
        quickLimit: options.quick ? QUICK_SAMPLE_LIMIT : null,
      });
    } else {
      const selected = selectSyntheticSamples(options);
      tempRoot = await mkdtemp(path.join(os.tmpdir(), 'spoke-speech-benchmark-'));
      corpus = await prepareSyntheticCorpus({
        samples: selected,
        voice: options.voice,
        rate: options.rate,
        tempRoot,
        timeoutMs: Math.max(options.timeoutMs, 120000),
      });
    }

    const totalTrials = corpus.samples.length * conditions.length * engines.length * options.repeats;
    log(`Spoke speech benchmark (${options.quick ? 'quick' : 'full'}): ${corpus.samples.length} samples x ${conditions.length} conditions x ${engines.length} engines x ${options.repeats} repeat(s) = ${totalTrials} trials`);
    log(`Corpus: ${corpus.source}${corpus.voice ? `, voice ${corpus.voice.name} (rate ${corpus.voice.rate})` : ''}, ${corpus.samples.length} samples, sha256 ${corpus.corpusSha256.slice(0, 16)}`);

    const frameCache = new Map();
    const framesFor = (sample, condition) => {
      const key = `${condition.id}\u0000${sample.id}`;
      if (!frameCache.has(key)) {
        frameCache.set(key, buildFrames(
          sample.pcm,
          condition,
          `${options.seed}|${condition.id}|${sample.id}`,
          options.trailingSilenceMs,
        ));
      }
      return frameCache.get(key);
    };

    const trials = [];
    const engineSummaries = [];
    let completedTrials = 0;
    for (const engine of engines) {
      const engineTrials = [];
      for (const condition of conditions) {
        for (const sample of corpus.samples) {
          for (let repeat = 1; repeat <= options.repeats; repeat++) {
            const prepared = framesFor(sample, condition);
            let result;
            let attempts = 0;
            const attemptErrors = [];
            for (let attempt = 1; attempt <= options.retries + 1; attempt++) {
              attempts = attempt;
              result = await runWorkerTrial({
                python,
                engine,
                refine: options.refine,
                audioFrames: prepared.frames.slice(0, prepared.audioFrames),
                silenceFrames: prepared.frames.slice(prepared.audioFrames),
                frameMs: FRAME_MS,
                timeoutMs: options.timeoutMs,
              });
              if (result.ok) break;
              attemptErrors.push(result.error ?? 'worker trial failed');
            }
            const trial = buildTrial({ engine, condition, sample, repeat, result, attempts, attemptErrors });
            trials.push(trial);
            engineTrials.push(trial);
            completedTrials++;
            const suffix = options.repeats > 1 ? ` #${repeat}` : '';
            if (trial.completed) {
              const retryNote = attempts > 1 ? ` (retry ${attempts - 1}: ${attemptErrors[0]})` : '';
              log(`[${completedTrials}/${totalTrials}] ${engine} ${condition.id} ${sample.id}${suffix} WER ${formatPercent(trial.wer)} first ${formatMs(trial.firstPartialMs)} final ${formatMs(trial.finalMs)} tail ${formatMs(trial.finalizationMs)}${retryNote}`);
            } else {
              log(`[${completedTrials}/${totalTrials}] ${engine} ${condition.id} ${sample.id}${suffix} FAILED after ${attempts} attempt(s): ${trial.error}`);
            }
          }
        }
      }
      const engineSummary = aggregateTrials(engineTrials);
      const conditionSummaries = {};
      for (const condition of conditions) {
        conditionSummaries[condition.id] = aggregateTrials(engineTrials.filter((trial) => trial.condition === condition.id));
      }
      const entry = { engine, ...engineSummary, conditions: conditionSummaries };
      engineSummaries.push(entry);
      log(engineLine(entry));
    }

    const overall = aggregateTrials(trials);
    const finishedAt = new Date();
    const report = {
      schema: SCHEMA,
      name: 'Spoke offline speech benchmark',
      mode: options.quick ? 'quick' : 'full',
      generatedAt: finishedAt.toISOString(),
      durationMs: round(performance.now() - runStartedAt, 1),
      platform: {
        os: process.platform,
        release: os.release(),
        arch: process.arch,
        node: process.version,
        powershell: process.platform === 'win32' ? 'powershell.exe' : null,
      },
      config: {
        quick: options.quick,
        refine: options.refine,
        engines,
        conditions: conditions.map((condition) => ({ id: condition.id, snrDb: condition.snrDb })),
        sampleRate: SAMPLE_RATE,
        frameMs: FRAME_MS,
        frameBytes: FRAME_BYTES,
        pacing: 'real-time',
        workerPerTrial: true,
        repeats: options.repeats,
        retries: options.retries,
        seed: options.seed,
        trailingSilenceMs: options.trailingSilenceMs,
        timeoutMs: options.timeoutMs,
        manifest: options.manifest ? path.resolve(options.manifest) : null,
        voice: options.voice,
        rate: options.rate,
      },
      corpus: corpusReport(corpus, options),
      counts: overall.counts,
      summary: {
        counts: overall.counts,
        overall,
        engines: engineSummaries,
      },
      trials,
    };
    const json = `${JSON.stringify(report, null, 2)}\n`;
    process.stdout.write(json);
    if (options.out) {
      const target = path.resolve(options.out);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, json, 'utf8');
      log(`Report written to ${target}`);
    }
    return trials.some((trial) => !trial.completed) ? 1 : 0;
  } catch (error) {
    process.stderr.write(`benchmarkSpeech: ${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  } finally {
    if (tempRoot && !options.keepAudio) {
      try { await rm(tempRoot, { recursive: true, force: true }); } catch {}
    }
  }
}

if (path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1] ?? '')) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    process.stderr.write(`benchmarkSpeech: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 2;
  });
}
