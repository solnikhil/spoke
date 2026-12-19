# Spoke benchmark results

## Concept capture (offline reconstruction)

The saved Vault responses contain board snapshots, not the original model patches. For this check, changes between the 22 successive raw boards were converted into additions, edits and links using the original final phrases, with references remapped after compression. This is an approximation of the old response stream through the current guards, **not** a fresh model evaluation. No audio was used. It exercises the fallback for repeated feature labels, not live adherence to the new `fields` or `evidence` operations.

| Stage | Stored | Visible | Links | Whole-board scope |
|---|---:|---:|---:|---:|
| Earlier composition | 23 | 17 | 2 | 14 |
| Reconstructed capture | 20 | 14 | 2 | 11 |

Three dashboard fields became one feature. A personal observation moved to considerations. A hesitation did not approve the product analogy. The resulting scope has nine accepted and two open items; the three proposals and six retired items remain outside that scope. The dashboard, final price and no-auto-cancellation constraint survived both local brief and cloud prompt checks. A history question received six past ideas separately from the 14 live items. Ordinary capture excluded the past ideas.

All 63 whole-board and single-item brief comparisons across the three recomposed styles matched the compressed reference. There were no visible item rectangle overlaps. Each project round-tripped; its last item was visible after reload in isolated Chrome at 320, 760 and 1440 CSS pixels. Desktop Adaptive editing and undo were also checked. The 14-item result meets this recording's density target only; the [opt-in synthetic benchmark](../EVALUATION.md#capture-simulations) is available for a separate live provider check.

## Composition replay

The revised canvas was evaluated offline using the 22 saved Nexus responses below. It retained 23 project items and two links, showed 17 current items and kept six rejected alternatives out of the working view. No accepted status was changed to hit the 10-14 item target. That target remains unmet. In particular, the new guard against personal evidence becoming a commitment is not a retroactive correction to the earlier run.

Across Adaptive, Outline and Diagram, 705 turn-level and 72 final recomposition comparisons matched the reference whole-board and individual-item briefs generated with the same brief writer. There were no visible item rectangle intersections. All three project files round-tripped. In the packaged renderer, the latest item was visible on all nine style/viewport combinations at 320, 760 and 1440 CSS pixels. The phone opens the Adaptive project at 69% instead of an 18% overview. These checks measure presentation and scope stability, not whether the model made the right decisions.

Separately, the original caption and final event sequence on the local fallback produced 25 stored items, 23 visible, no overlaps, no duplicate live labels and no style-dependent brief differences. The latest item cleared the controls on all nine layouts. The new Nexus instructions and commitment checks have synthetic regression coverage; no new live conversation or microphone accuracy measurement is included.

The portable Windows archive passed checksum, API, MCP, SQLite backup, browser edit and reload checks. In 100 packaged Chrome trials with a simulated stream, worst per-case p95 times were 16 ms to first local draw, 11 ms for preview and 11.3 ms for the result. All three 1,000-turn soak runs and the 75 ms rendering budget passed. These times exclude recognition, inference and display latency.

## Live Nexus capture replay (before composition changes)

One authorized run of the 22 finalized phrases from the same recording, in order, starting empty. Spoke used the Studio endpoint, rolling memory and Adaptive presentation with `deepseek-v4p1-flash-1214-ultrafast`. No audio, interim captions or images were sent. All 22 requests completed, 19 changed the board and 19 produced a changed streamed preview. These are Studio request counts, not upstream billing records.

| Final board | Original recording | Current local | Live Nexus |
| --- | ---: | ---: | ---: |
| Objects, including rejected items | 26 | 25 | 23 |
| Links | 21 | 0 | 2 |
| Accepted items | Not recorded | 18 | 13 |
| Open items | Not recorded | 1 | 1 |

Nexus resolved the pricing change, kept the score tentative and correctly recovered reminders instead of automatic cancellation. It still promoted a hesitation to approval and included a personal anecdote as an accepted note. The deterministic whole-board brief names an earlier question about free access under non-goals despite the accepted free tier. Review before implementation.

The link count met the 0-5 goal, but visible objects exceeded the 10-14 goal. Six rejected items remained visible. Even excluding them leaves 17 items. Ten non-rejected items repeated part of the title in a detail line. Fourteen items contained provider-supplied visual details and retained the same presentation across styles. Replaying the same results locally in all three styles produced zero item rectangle intersections and zero differences in 705 whole-board and single-item brief comparisons to Adaptive, including self-checks. These were not three independent live runs.

Studio completion median was 1.585 s, p95 2.243 s, max 2.320 s. Median time to first changed provider preview was 1.308 s across 19 previewed turns. These sequential timings exclude original speech recognition, queue delay and display. Local parser and presentation alone took a median 0.126 ms over 20 warm replays (440 turns), excluding UI and storage. The computed local board matched the browser replay. One recording cannot establish general accuracy or latency.

## Local capture replay

**Verdict: the local fallback still captures too much for open-ended brainstorming.** The original recording had 165 interim captions, 22 final turns and a final board of 26 objects and 21 links using Parakeet and Nexus. It is historical context, not a controlled comparison to the local interpreter. The ZIP contains no audio. No live inference was performed.

Replayed those events through the browser speech interface at 320x640, 760x900 and 1440x900 with reduced motion. Each run started on an empty board. Numbers below compare the local interpreter before and after the capture and camera fixes, with the same recording and test harness.

| Measure | Before | After |
| --- | ---: | ---: |
| Final objects, including rejected material | 33 | 25 |
| Accepted items | 26 | 18 |
| Semantic links | 0 | 0 |
| Last item clear of UI across 9 style/size combinations | 6 | 9 |
| Adaptive camera changes at 320 / 760 / 1440 px | 18 / 17 / 18 | 18 / 12 / 12 |
| Outline camera changes | 18 / 18 / 18 | 18 / 11 / 11 |
| Diagram camera changes | 17 / 17 / 17 | 18 / 18 / 17 |

All nine final boards had zero item rectangle overlaps and zero exact duplicate live labels. The 156 full and single-item brief comparisons against Adaptive matched. Separately, 1,227 brief comparisons using 34 historical Nexus result boards across six scenarios and three styles also matched. These checks measure stability, not factual accuracy.

The working name now stays accepted, a tentative score stays out of accepted scope, and automatic cancellation stays rejected. The fallback still retains a superseded price alongside the latest one and carries a mistranscribed reminder into the brief. All three styles missed the session-specific 10-14 object target. Inspect semantics before approving a handoff. See [replay instructions](../EVALUATION.md#capture-simulations); private inputs and outputs are not included.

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
