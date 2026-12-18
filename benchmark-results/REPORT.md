# Spoke benchmark results

## Voice cycle, December 18

Windows x64, Node 24.14.1. 488 Node checks passed with `node --experimental-strip-types --test --test-concurrency=3 --test-timeout=120000 "*.test.ts" "*.test.mjs"`. All 50 Playwright workflows, 11 Python refinement checks and 525 offline scenarios passed. A follow-up browser regression check confirmed incoming topic links retain their original direction. No live cloud reasoning or direct T3 thread launch was tested.

The [Moonshine](voice-cycle/moonshine.json) and [refined](voice-cycle/refined.json) runs used matching Microsoft Zira audio: four English sentences, each clean and at 10 dB SNR. Both produced eight final results. Moonshine had 11 word errors in 104 reference words (10.6%). Checking finals with local Parakeet produced nine errors (8.7%). Both recognized 9/12 technical term occurrences. The refined clean authentication example split WebRTC into three words. Refinement remains optional. The first partial median was 690 ms and 663 ms respectively, measured after worker readiness. The difference is not evidence that a second pass makes partials faster.

Reproduce with `node benchmarkSpeech.mjs --quick --engines moonshine --samples general-signup,general-clinic,technical-react,technical-auth`, then append `--refine`. These are tiny synthetic samples, not accent coverage, microphone-to-screen timings or real-user accuracy estimates.

The [browser timings](voice-cycle/canvas.jsonl) use the production renderer with mocked model responses. All 100 interactions and three 1,000-turn simulations passed the configured budgets (`node ci/budgets.mjs benchmark-results/voice-cycle`). The simulations are not real-time hour-long recordings.

The unsigned installer passed packaging checks and the unpacked executable passed a fresh-profile smoke test. The portable ZIP passed extraction, API, MCP discovery, browser edit, SQLite and reload checks. Neither check installs software on a clean Windows machine.

Installer SHA-256: `d83729f72ac4c2f9fedda0d5842a6d7fb16721ccb69fa8205d26f9be3fe96e88`. Spoke-1ff556.zip SHA-256: `77482eea0673e23b7be87ed7d1466b4f4fa9a69d1892443037ba090f2c2714f6`.

## Desktop 0.1.0 and Spoke-CuPn5R

Windows x64, Node 24.14.1. The final local runs passed 377 Node tests and 45 browser workflows (two workers, retries disabled). The desktop development and unpacked application smoke checks passed, including native Windows provider module loading. The ZIP passed extraction, API, MCP discovery, browser edit, SQLite and reload checks. The installer was built but not installed. These local checks are not a hosted CI run.

The [initial evaluation](evaluation-first.json) passed 504/525 scenarios. Twenty simple addition previews retained the command verb and one ambiguous ordinal created an unintended card. After correcting the draft rules and ordinal resolution, two runs passed [525/525](evaluation.json) with identical scenario texts and deterministic results. These cases exercise local rules and synthetic model outputs. See [evaluation scope](../EVALUATION.md).

The [packaged canvas benchmark](next/canvas.jsonl) used 25 samples after two warmups for each combination of a simple card and a checkout wireframe at 390 and 1440 pixels. The combined measurements are time to the first matching canvas text draw, not presentation or live model latency.

| Stage | Median ms | P95 ms | Max ms |
|---|---:|---:|---:|
| Local | 10.10 | 11.90 | 17.30 |
| Simulated stream | 7.85 | 10.90 | 12.00 |
| Simulated final | 7.20 | 10.40 | 18.30 |

All three 1,000-turn soaks used seed 20261217. All integrity checks and budgets passed (`node ci/budgets.mjs benchmark-results/next`).

| Capacity | Turn p95 ms | Save p95 ms | Peak bytes | Runtime s |
|---|---:|---:|---:|---:|
| [48](next/current-48.json) | 0.875 | 1.658 | 167155 | 1.85 |
| [200](next/current-200.json) | 2.168 | 4.105 | 240624 | 4.51 |
| [256](next/current-256.json) | 2.590 | 5.118 | 271107 | 5.17 |

Installer SHA-256: `a0d9b97265bdd2da4c3ddec43a55d4b359641fbf479951649f01a1b87bba559b`. ZIP SHA-256: `5c5c48c033024bb4d29b520833a0e2413cb62170de816b2002a5c198412af673`.

## Previous release: Spoke-qRZqJO

350 Node tests and 44 browser tests passed with no browser retries. Extracted archive verification passed. With 1,000 turns and seed 20261217, all three runs passed all 18 checks. The 256-item run produced 40 valid brief inputs out of 40, versus 21 previously. A separate mocked endpoint test verifies that one upstream response yields a summary and a deterministic scope reference.

| Cap | Previous serialization p95 (ms) | Current p95 (ms) | Current total soak (s) |
|---:|---:|---:|---:|
| 48 | 4.176 | 1.696 | 1.86 |
| 200 | 14.325 | 3.968 | 4.47 |
| 256 | 17.378 | 5.044 | 5.11 |

See `current-*.json`. The intermediate `after-256.json` tested an unsuccessful per-save cache; the current implementation uses a weak cache across saves for immutable history objects. The 256-item maximum single serialization was 21.411 ms. The original results below, including the old scope limits and recorded AI metrics, are historical.

## Baseline

Windows x64, Intel i7-11800H, Node 24.14.1, headless Chrome 159.0.8154.107. Release `Spoke-3Lk2ug.zip` (SHA-256 `a998e506b4d44d468093a7ca03d14786ad3f0659900105605db3a14e6f92613f`).

## Verification

- `npm test`: 349 passed, no failures or skips. See `unit.log`.
- `npm run test:ui -- --retries=0`: 44 passed, two workers, 1.5 minutes. See `browser.log`.
- `npm run check:release -- release/Spoke-3Lk2ug.zip`: checksum, extraction, local API, MCP tool list, browser edit, SQLite backup and reload passed.

## Client latency

`npm run -s benchmark:canvas -- 25` with the packaged app listening on port 5193. Four conditions, two warmups excluded per condition. Chrome uses an empty isolated workspace and a gated simulated stream. Each pair is median / nearest-rank p95 in ms. See `canvas.jsonl` for individual measurements.

| Viewport and input | Enter to local draw | Preview received to draw | Result received to draw |
|---|---:|---:|---:|
| 390px signup | 9.9 / 10.4 | 7.6 / 10.6 | 6.6 / 7.3 |
| 390px checkout | 9.5 / 9.8 | 8.6 / 10.3 | 6.6 / 7.0 |
| 1440px signup | 10.7 / 11.6 | 6.6 / 11.1 | 8.0 / 8.7 |
| 1440px checkout | 10.4 / 10.8 | 9.0 / 10.6 | 10.0 / 10.7 |

The timer stops at the first matching canvas text draw, not display presentation. The stream stages start when injecting each NDJSON frame. Do not add these numbers to infer wall time. No model, microphone, physical mobile hardware, or cold-load latency was measured here.

## Session scaling

`npm run -s soak -- --turns=1000 --cap=48 --seed=42 --budget=120000` with the cap and seed varied below. Each run starts empty, grows to its cap and prunes older items. The fixture serializes every turn; the app debounces saves. Serialization excludes browser and SQLite writes. See `soak-<cap>-<seed>.json`.

| Cap | Seed | Elapsed s | Turn CPU p95 ms | Serialization p95 ms | Final bytes | Checks |
|---:|---:|---:|---:|---:|---:|---:|
| 48 | 42 | 3.95 | 0.868 | 4.026 | 167310 | 18/18 |
| 48 | 424242 | 4.02 | 0.846 | 4.215 | 168079 | 18/18 |
| 48 | 20261217 | 3.98 | 0.914 | 4.176 | 167155 | 18/18 |
| 200 | 20261217 | 11.73 | 2.243 | 14.325 | 240624 | 18/18 |
| 256 | 20261217 | 13.46 | 2.574 | 17.378 | 271107 | 17/18 |

No history or board invariant failures. At 256 items, 19 of 40 whole-board cloud brief builds failed starting on turn 550. The first rejected size for short, unconnected accepted items is 201. Local Markdown retained all 256; one-item scoped cloud input worked. This is a pre-inference limit, not a provider failure. See `brief-boundary.json`. Other limits include 300 edges and 400 characters per item.

## Recorded model quality

Rescoring the earlier `nexus-run-01.json` returned 47/47 heuristic checks on 34 matching inputs. Historical Studio latency: median 2995 ms, p95 10303 ms, maximum 17481 ms. No fresh live inferences were made. The recording cannot establish current streaming latency. See `rescore.json`.
