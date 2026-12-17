# Spoke benchmark results

## Current release: Spoke-qRZqJO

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
