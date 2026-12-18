import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseArgs } from './benchmarkSpeech.mjs';
import { loadManifest, prepareManifestCorpus } from './benchmarkSpeechCorpus.mjs';
import { aggregateTrials, editCounts, latencyStats, normalizeWords, scoreTranscript, termHits } from './benchmarkSpeechMetrics.mjs';
import { FRAME_BYTES, FRAME_MS, FRAME_SAMPLES, buildFrames, decodeWav, encodeWavPcm16 } from './benchmarkSpeechWav.mjs';

function constantPcm(samples, value) {
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index++) buffer.writeInt16LE(value, index * 2);
  return buffer;
}

function rmsOfFrame(frame) {
  let sum = 0;
  for (let offset = 0; offset < frame.length; offset += 2) {
    const value = frame.readInt16LE(offset) / 32768;
    sum += value * value;
  }
  return Math.sqrt(sum / (frame.length / 2));
}

test('speech normalization handles case, punctuation, hyphens and apostrophes', () => {
  assert.deepEqual(normalizeWords("  Don't   stop—CI/CD, OAuth! "), ['dont', 'stop', 'ci', 'cd', 'oauth']);
  assert.deepEqual(normalizeWords('Café   déjà-vu.'), ['cafe', 'deja', 'vu']);
  assert.deepEqual(normalizeWords(''), []);
  assert.deepEqual(normalizeWords(null), []);
});

test('WER counts substitutions, deletions and insertions', () => {
  assert.deepEqual(editCounts(['one', 'two', 'three'], ['one', 'too', 'three']), {
    referenceWords: 3, hypothesisWords: 3, substitutions: 1, deletions: 0, insertions: 0, wordErrors: 1,
  });
  assert.deepEqual(editCounts(['one', 'two', 'three'], ['one', 'three']), {
    referenceWords: 3, hypothesisWords: 2, substitutions: 0, deletions: 1, insertions: 0, wordErrors: 1,
  });
  assert.deepEqual(editCounts(['one', 'two'], ['one', 'two', 'three']), {
    referenceWords: 2, hypothesisWords: 3, substitutions: 0, deletions: 0, insertions: 1, wordErrors: 1,
  });
  const scored = scoreTranscript('Add a card for the signup form.', 'add a card for the signup form');
  assert.equal(scored.wer, 0);
  assert.equal(scored.counts.wordErrors, 0);
  const missing = scoreTranscript('Add a card for the signup form.', '');
  assert.equal(missing.wer, 1);
  assert.equal(missing.counts.deletions, 7);
});

test('technical term hits require contiguous normalized tokens', () => {
  const tokens = normalizeWords('Configure OAuth and GraphQL with the CI CD pipeline and Redis cache');
  const result = termHits(['OAuth', 'GraphQL', 'CI/CD', 'Redis', 'Kafka'], tokens);
  assert.deepEqual(result.hits, ['OAuth', 'GraphQL', 'CI/CD', 'Redis']);
  assert.deepEqual(result.misses, ['Kafka']);
  assert.deepEqual(termHits(['OAuth'], normalizeWords('O Auth')).misses, ['OAuth']);
});

test('latency statistics use nearest-rank p95 and ignore nulls', () => {
  assert.deepEqual(latencyStats([100, 200, 300, 400, 500]), {
    count: 5, minMs: 100, meanMs: 300, medianMs: 300, p95Ms: 500, maxMs: 500,
  });
  assert.deepEqual(latencyStats([null, undefined, Number.NaN]), {
    count: 0, minMs: null, meanMs: null, medianMs: null, p95Ms: null, maxMs: null,
  });
  assert.equal(latencyStats([10, 20, 30, 40]).medianMs, 25);
  assert.equal(latencyStats(Array.from({ length: 20 }, (_, index) => index + 1)).p95Ms, 19);
});

test('aggregateTrials reports counts, WER buckets, term recall and latency', () => {
  const rows = [
    {
      attempts: 1,
      completed: true,
      counts: { referenceWords: 4, hypothesisWords: 4, substitutions: 0, deletions: 0, insertions: 0, wordErrors: 0 },
      wer: 0,
      category: 'technical',
      technicalTerms: ['React', 'Redis'],
      technicalTermHits: 1,
      firstPartialMs: 100,
      finalMs: 1000,
      finalizationMs: 50,
      startupMs: 500,
      updates: 3,
      finalizedBy: 'endpoint',
      hypothesis: 'connect react to redis now',
    },
    {
      attempts: 1,
      completed: true,
      counts: { referenceWords: 4, hypothesisWords: 3, substitutions: 1, deletions: 0, insertions: 0, wordErrors: 1 },
      wer: 0.25,
      category: 'general',
      technicalTerms: [],
      technicalTermHits: 0,
      firstPartialMs: null,
      finalMs: 1200,
      finalizationMs: 100,
      startupMs: 600,
      updates: 0,
      finalizedBy: 'close',
      hypothesis: 'add a card',
    },
    {
      attempts: 2,
      completed: false,
      counts: null,
      wer: null,
      category: 'general',
      technicalTerms: [],
      technicalTermHits: 0,
      firstPartialMs: null,
      finalMs: null,
      finalizationMs: null,
      startupMs: 700,
      updates: 0,
      finalizedBy: null,
      hypothesis: null,
    },
  ];
  const aggregate = aggregateTrials(rows);
  assert.equal(aggregate.counts.trials, 3);
  assert.equal(aggregate.counts.completed, 2);
  assert.equal(aggregate.counts.failed, 1);
  assert.equal(aggregate.counts.emptyFinals, 0);
  assert.equal(aggregate.counts.referenceWords, 8);
  assert.equal(aggregate.counts.wordErrors, 1);
  assert.equal(aggregate.counts.firstPartial, 1);
  assert.equal(aggregate.counts.finals, 2);
  assert.equal(aggregate.counts.endpointFinals, 1);
  assert.equal(aggregate.counts.closeFinals, 1);
  assert.equal(aggregate.counts.totalAttempts, 4);
  assert.equal(aggregate.counts.retriedTrials, 1);
  assert.equal(aggregate.counts.technicalTerms, 2);
  assert.equal(aggregate.counts.technicalTermHits, 1);
  assert.equal(aggregate.wer, 0.125);
  assert.equal(aggregate.werPercent, 12.5);
  assert.equal(aggregate.technicalWer, 0);
  assert.equal(aggregate.generalWer, 0.25);
  assert.equal(aggregate.technicalTermRecall, 0.5);
  assert.equal(aggregate.utteranceWerMean, 0.125);
  assert.equal(aggregate.latencyMs.firstPartial.count, 1);
  assert.equal(aggregate.latencyMs.firstPartial.medianMs, 100);
  assert.equal(aggregate.latencyMs.final.count, 2);
  assert.equal(aggregate.latencyMs.final.medianMs, 1100);
  assert.equal(aggregate.latencyMs.final.p95Ms, 1200);
  assert.equal(aggregate.latencyMs.startup.count, 2);
  assert.equal(aggregate.latencyMs.startup.medianMs, 550);
});

test('WAV decoding round-trips 16 kHz mono and resamples or downmixes other PCM', () => {
  const mono = constantPcm(320, 1234);
  const decoded = decodeWav(encodeWavPcm16(mono, 16000, 1));
  assert.equal(decoded.sampleCount, 320);
  assert.equal(decoded.durationMs, 20);
  assert.deepEqual(decoded.pcm, mono);

  const eightKhz = constantPcm(160, 2000);
  const upsampled = decodeWav(encodeWavPcm16(eightKhz, 8000, 1));
  assert.equal(upsampled.sampleCount, 320);
  assert.equal(upsampled.pcm.readInt16LE(0), 2000);
  assert.equal(upsampled.pcm.readInt16LE(318), 2000);

  const stereo = Buffer.alloc(8);
  stereo.writeInt16LE(1000, 0);
  stereo.writeInt16LE(3000, 2);
  stereo.writeInt16LE(-1000, 4);
  stereo.writeInt16LE(-3000, 6);
  const downmixed = decodeWav(encodeWavPcm16(stereo, 16000, 2));
  assert.equal(downmixed.sampleCount, 2);
  assert.equal(downmixed.pcm.readInt16LE(0), 2000);
  assert.equal(downmixed.pcm.readInt16LE(2), -2000);
});

test('WAV decoding rejects non-WAV and empty audio', () => {
  assert.throws(() => decodeWav(Buffer.from('not a wav file')), /RIFF\/WAVE/);
  assert.throws(() => decodeWav(encodeWavPcm16(Buffer.alloc(0))), /no audio samples/);
});

test('frame building pads audio, adds deterministic noise and preserves trailing silence', () => {
  const pcm = constantPcm(FRAME_SAMPLES, 8000);
  const clean = buildFrames(pcm, { id: 'clean', snrDb: null }, 'seed-a', FRAME_MS * 2);
  assert.equal(clean.audioFrames, 1);
  assert.equal(clean.silenceFrames, 2);
  assert.equal(clean.frames.length, 3);
  assert.equal(clean.frames[0].length, FRAME_BYTES);
  assert.deepEqual(clean.frames[0], pcm);
  assert.deepEqual(clean.frames[1], Buffer.alloc(FRAME_BYTES));
  assert.deepEqual(clean.frames[2], Buffer.alloc(FRAME_BYTES));
  assert.equal(clean.noise, null);

  const first = buildFrames(pcm, { id: 'noise20', snrDb: 20 }, 'seed-a', FRAME_MS);
  const second = buildFrames(pcm, { id: 'noise20', snrDb: 20 }, 'seed-a', FRAME_MS);
  const different = buildFrames(pcm, { id: 'noise20', snrDb: 20 }, 'seed-b', FRAME_MS);
  assert.equal(first.frames.length, 2);
  assert.equal(Buffer.compare(first.frames[0], second.frames[0]), 0);
  assert.equal(Buffer.compare(first.frames[1], second.frames[1]), 0);
  assert.notEqual(Buffer.compare(first.frames[0], different.frames[0]), 0);
  assert.equal(first.noise.snrDb, 20);
  assert.ok(Math.abs(first.noise.speechRms - 8000 / 32768) < 1e-4);
  const measuredNoiseRms = rmsOfFrame(first.frames[1]);
  assert.ok(Math.abs(measuredNoiseRms - first.noise.noiseRms) / first.noise.noiseRms < 0.25, `${measuredNoiseRms} vs ${first.noise.noiseRms}`);
  assert.throws(() => buildFrames(Buffer.alloc(FRAME_BYTES), { id: 'noise20', snrDb: 20 }, 'seed-a', 0), /silent audio/);
});

function writeTempCorpus() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'benchmarkSpeech-test-'));
  mkdirSync(path.join(root, 'wav'), { recursive: true });
  writeFileSync(path.join(root, 'wav', 'first.wav'), encodeWavPcm16(constantPcm(1600, 1000), 16000, 1));
  writeFileSync(path.join(root, 'wav', 'second.wav'), encodeWavPcm16(constantPcm(3200, -1000), 16000, 1));
  return root;
}

test('manifest loading resolves relative WAV paths and metadata', async () => {
  const root = writeTempCorpus();
  try {
    const manifestPath = path.join(root, 'manifest.json');
    writeFileSync(manifestPath, JSON.stringify({
      samples: [
        { id: 'first', audio: 'wav/first.wav', text: 'Hello there.', category: 'General', terms: ['Hello'] },
        { id: 'second', wav: 'wav/second.wav', reference: 'Second sample.', category: 'technical', terms: 'Second' },
      ],
    }), 'utf8');
    const loaded = await loadManifest(manifestPath);
    assert.equal(loaded.manifest.format, 'json');
    assert.equal(loaded.manifest.declared, 2);
    assert.equal(loaded.manifest.sha256.length, 64);
    assert.equal(loaded.samples.length, 2);
    assert.equal(loaded.samples[0].audioPath, path.join(root, 'wav', 'first.wav'));
    assert.equal(loaded.samples[0].category, 'general');
    assert.deepEqual(loaded.samples[0].terms, ['Hello']);
    assert.deepEqual(loaded.samples[1].terms, ['Second']);

    const prepared = await prepareManifestCorpus(manifestPath, { ids: ['second'] });
    assert.equal(prepared.samples.length, 1);
    assert.equal(prepared.samples[0].id, 'second');
    assert.equal(prepared.samples[0].audioMs, 200);
    assert.equal(prepared.samples[0].audioSha256.length, 64);
    assert.equal(prepared.corpusSha256.length, 64);

    const limited = await prepareManifestCorpus(manifestPath, { quickLimit: 1 });
    assert.equal(limited.samples.length, 1);
    assert.equal(limited.samples[0].id, 'first');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('manifest loading supports JSON Lines and rejects invalid entries', async () => {
  const root = writeTempCorpus();
  try {
    const jsonlPath = path.join(root, 'manifest.jsonl');
    writeFileSync(jsonlPath, [
      JSON.stringify({ id: 'one', file: 'wav/first.wav', transcript: 'First line.' }),
      JSON.stringify({ id: 'two', path: 'wav/second.wav', label: 'Second line.', type: 'technical' }),
    ].join('\n'), 'utf8');
    const loaded = await loadManifest(jsonlPath);
    assert.equal(loaded.manifest.format, 'jsonl');
    assert.deepEqual(loaded.samples.map((sample) => sample.id), ['one', 'two']);
    assert.equal(loaded.samples[1].category, 'technical');

    const duplicatePath = path.join(root, 'duplicate.json');
    writeFileSync(duplicatePath, JSON.stringify([
      { id: 'same', audio: 'wav/first.wav', text: 'One.' },
      { id: 'same', audio: 'wav/second.wav', text: 'Two.' },
    ]), 'utf8');
    await assert.rejects(() => loadManifest(duplicatePath), /duplicate sample id/);

    const missingAudioPath = path.join(root, 'missing-audio.json');
    writeFileSync(missingAudioPath, JSON.stringify([{ id: 'missing', audio: 'wav/nope.wav', text: 'Text.' }]), 'utf8');
    await assert.rejects(() => loadManifest(missingAudioPath), /audio file not found/);

    const missingTextPath = path.join(root, 'missing-text.json');
    writeFileSync(missingTextPath, JSON.stringify([{ id: 'notext', audio: 'wav/first.wav' }]), 'utf8');
    await assert.rejects(() => loadManifest(missingTextPath), /missing reference text/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI argument parsing supports quick and rejects invalid values', () => {
  const quick = parseArgs(['--quick']);
  assert.equal(quick.quick, true);
  assert.equal(quick.repeats, 1);
  assert.equal(quick.retries, 1);
  assert.equal(quick.rate, 0);
  const custom = parseArgs(['--engines', 'whisper,moonshine', '--conditions=clean,noise20', '--rate=-2', '--repeats=2', '--samples', 'a,b']);
  assert.deepEqual(custom.engines, ['whisper', 'moonshine']);
  assert.deepEqual(custom.conditions, ['clean', 'noise20']);
  assert.equal(custom.rate, -2);
  assert.equal(custom.repeats, 2);
  assert.deepEqual(custom.samples, ['a', 'b']);
  assert.throws(() => parseArgs(['--unknown']), /Unknown option/);
  assert.throws(() => parseArgs(['--repeats', '0']), /Invalid value/);
  assert.throws(() => parseArgs(['--retries', '6']), /Invalid value/);
  assert.throws(() => parseArgs(['--rate', '11']), /Invalid value/);
  assert.throws(() => parseArgs(['--manifest']), /Missing value/);
});
