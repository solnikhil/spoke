# Spoke offline speech benchmark

`benchmarkSpeech.mjs` measures Spoke's real local speech workers on Windows without a microphone or network access. It synthesizes labelled speech locally with SAPI, optionally mixes deterministic noise, streams 16 kHz PCM to `localVoice.py` in real time, and reports word error rate, technical-term recall, first-partial latency, final latency, and trial/word/error counts.

The benchmark uses only new files prefixed `benchmarkSpeech`; it does not change Spoke's runtime, package scripts, or local voice worker.

## Requirements

- Windows with PowerShell and `System.Speech` SAPI voices. `Microsoft Zira Desktop` is preferred when installed; otherwise the first installed `en-US` voice is used.
- Node.js 24 or newer.
- At least one local voice engine provisioned through Spoke's existing voice setup (`moonshine`, `whisper`, or `parakeet`). The benchmark uses `node_modules/.spoke-voice/Scripts/python.exe` by default and honors `SPOKE_VOICE_PYTHON`.
- No microphone, speakers, browser, or internet connection are used.

## Quick start

```powershell
node benchmarkSpeech.mjs --quick
node benchmarkSpeech.mjs --quick --engines whisper --out speech-report.json
node benchmarkSpeech.mjs --out speech-report.json
node benchmarkSpeech.mjs --help
```

`--quick` runs the three-sample synthetic quick set (`general-signup`, `technical-react`, `technical-auth`) with `clean` and `noise10` conditions, one repeat, and every available local engine. The full run uses all 12 synthetic samples and `clean`, `noise20`, `noise10`.

Progress and a per-engine summary table go to stderr. One complete JSON report goes to stdout; `--out` also writes that report to a file. Exit code `0` means every trial completed, `1` means at least one trial failed, and `2` means invalid arguments or a setup/corpus error.

## Options

| Option | Meaning |
| --- | --- |
| `--quick` | Three-sample quick set, `clean` + `noise10`, one repeat. |
| `--engines a,b` | Engines to run. Default: all available engines in `moonshine,whisper,parakeet` order. |
| `--conditions a,b` | Conditions from `clean`, `noise20`, `noise10`. Default: full uses all three, quick uses `clean,noise10`. |
| `--samples a,b` | Specific sample ids. Overrides the quick subset. |
| `--manifest file` | Use labelled WAV files instead of synthetic SAPI speech. |
| `--voice name` | SAPI voice name. |
| `--rate n` | SAPI speaking rate from `-10` to `10`; default `0`. |
| `--repeats n` | Repeats per sample, condition, and engine; default `1`. |
| `--retries n` | Extra attempts after a failed worker trial; default `1`, range `0` to `5`. |
| `--seed text` | Deterministic noise seed; default `spoke-speech-v1`. |
| `--trailing-silence-ms n` | Silence sent after speech to allow endpointing; default `1600`. |
| `--timeout-ms n` | Per-trial worker timeout; default `60000`. |
| `--out file` | Also write the JSON report to a file. |
| `--keep-audio` | Keep generated SAPI WAVs and record their directory in the report. |
| `--quiet` | Suppress stderr progress and summaries. |

## Synthetic corpus and noise

The synthetic corpus contains 12 English utterances: six general board-editing sentences and six sentences with technical terms such as `React`, `GraphQL`, `Redis`, `TypeScript`, `PostgreSQL`, `SQLite`, `OAuth`, `JWT`, `WebRTC`, `Docker`, `Kubernetes`, `Kafka`, `Nginx`, `gRPC`, `REST`, `API`, and `CI/CD`.

SAPI renders each sentence locally to 16 kHz mono 16-bit PCM. The report records the selected voice, culture, rate, per-sample WAV SHA-256, a reference hash, and a corpus hash.

Noise conditions add seeded white Gaussian noise to the whole clip, including trailing silence:

- `clean`: no added noise.
- `noise20`: 20 dB SNR relative to active speech RMS.
- `noise10`: 10 dB SNR relative to active speech RMS.

The noise seed for a trial is derived from `seed|condition|sampleId`, so the same sample and condition receive identical noise across engines and repeats. Active speech RMS is computed from 80 ms frames within 10% of the loudest frame; silent audio is rejected for noise conditions.

## Own labelled WAV manifest

Pass `--manifest` to benchmark your own recordings. Paths are resolved relative to the manifest file. WAV input can be 8/16/24/32-bit integer PCM or 32-bit float PCM, mono or multi-channel; it is downmixed to mono and linearly resampled to 16 kHz when needed.

JSON object with a `samples` array:

```json
{
  "samples": [
    {
      "id": "greeting",
      "audio": "wav/greeting.wav",
      "text": "Hello there, welcome to the board.",
      "category": "general",
      "terms": []
    },
    {
      "id": "api-note",
      "audio": "wav/api-note.wav",
      "text": "Connect the API gateway to Redis.",
      "category": "technical",
      "terms": ["API", "Redis"]
    }
  ]
}
```

JSON Lines with one object per line is also accepted:

```json
{"id":"greeting","wav":"wav/greeting.wav","reference":"Hello there."}
{"id":"api-note","path":"wav/api-note.wav","transcript":"Connect the API gateway to Redis.","type":"technical","terms":["API","Redis"]}
```

Field aliases: `audio`, `wav`, `path`, or `file` for the WAV; `text`, `reference`, `transcript`, or `label` for the reference. `id` defaults to `sample-001`, `sample-002`, and so on; duplicate ids are rejected. `category` defaults to `custom`; only `technical` is treated as the technical WER bucket. `terms` accepts an array or a single string. With `--quick`, a manifest uses its first three samples unless `--samples` is supplied. Noise conditions are applied to manifest audio the same way as to synthetic audio.

## Measurement method

Each trial starts a fresh real local worker with `python localVoice.py --engine <engine>` and the same offline environment flags used by Spoke (`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, telemetry disabled). A failed worker trial is retried up to `--retries` times with a fresh worker; successful retries record `attempts`, `attemptErrors`, and a `retriedTrials` count. The benchmark waits for the worker's `Ready` message, then streams 80 ms frames on a real-time schedule from the first audio frame. After speech it sends the configured trailing silence, then `CloseStream` if the worker has not emitted `EndOfTurn` yet. A final emitted during stream close is recorded with `finalizedBy: "close"`; an endpointed final is `finalizedBy: "endpoint"`. Loud stationary noise can keep the windowed engines' voice detector active, in which case the close-flush path supplies the final.

Latency fields are measured from the first audio frame, not from process start:

- `firstPartialMs`: first audio frame to the first non-empty `Update` transcript. `null` when no interim arrives.
- `finalMs`: first audio frame to the first `EndOfTurn` for turn 0.
- `finalizationMs`: scheduled end of the speech WAV to `EndOfTurn`; includes trailing silence and any close-flush decode. It is negative when Moonshine finalizes on line end before the WAV finishes.
- `startupMs`: worker spawn to `Ready`; reported separately from speech latency.

`counts` reports trials, completed, failed, empty finals, reference words, hypothesis words, substitutions, deletions, insertions, word errors, trials with a first partial, finals, endpoint finals, close finals, total attempts, retried trials, technical terms, and technical term hits. `wer` is corpus-level `(substitutions + deletions + insertions) / reference words` over completed trials. `technicalWer` and `generalWer` use the same formula for their buckets. `technicalTermRecall` is technical-term hits divided by technical-term occurrences; a term hits when its normalized tokens appear contiguously in the hypothesis. Failed trials are counted and cause exit code `1`, but are excluded from WER and latency aggregates. A completed trial with an empty final transcript counts as all deletions.

Latency aggregates include `count`, `minMs`, `meanMs`, `medianMs`, `p95Ms`, and `maxMs`; p95 is nearest-rank. Small samples make p95 descriptive only.

## Report layout

The JSON report uses schema `spoke.speech-benchmark.v1` and contains:

- `mode`, timestamps, duration, platform, and the exact `config`.
- `corpus`: source (`sapi` or `manifest`), voice metadata, manifest metadata, hashes, and sample metadata.
- `counts`: overall counts for quick access.
- `summary.overall`: aggregate WER, technical/general WER, term recall, counts, and latency statistics.
- `summary.engines`: per-engine aggregates plus a per-condition breakdown.
- `trials`: every trial with engine, condition, sample id, repeat, attempts, attempt errors, reference, hypothesis, normalized text, WER, substitution/deletion/insertion counts, term hits/misses, latency fields, and `finalizedBy`. Failed trials include `stderrTail`.

Latency and startup numbers vary with CPU load and model cache state. Corpus audio, noise, references, and trial order are deterministic for a given SAPI voice/version/rate, engine model, seed, and options; the report records those inputs and hashes so runs can be compared and reproduced.

## Files

- `benchmarkSpeech.mjs`: CLI, orchestration, aggregation, report output.
- `benchmarkSpeechCorpus.mjs`: synthetic corpus, SAPI preparation, manifest loading.
- `benchmarkSpeechSapi.ps1`: offline SAPI WAV synthesis.
- `benchmarkSpeechWav.mjs`: WAV decode/resample, frame construction, deterministic noise.
- `benchmarkSpeechWorker.mjs`: local worker probing and real-time streaming protocol.
- `benchmarkSpeechMetrics.mjs`: normalization, WER, term hits, latency and aggregate statistics.
- `benchmarkSpeech.test.mjs`: offline unit tests.
- `benchmarkSpeechREADME.md`: this document.
