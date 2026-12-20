# Offline Spoke evaluation

## Long conversation

Run `npm run -s benchmark -- gallery` to inspect a 50-turn synthetic museum kiosk conversation.
Append `--local` for the fallback interpreter or `--live` for Nexus through Studio on port 5184
(up to 100 upstream requests including retries). This case runs separately from `stress`.
The 22 checks cover proposal status across turns, corrections by item ID, exclusions, privacy,
read-only recall and the final local and cloud brief inputs. Recall checks require both the expected
answer term and unchanged items, edges, decisions, summary, questions and considerations (the answer itself is allowed to change on a recall turn). They do not grade every statement
in an answer. The first live run was held out from development; it used `deepseek-v4p1-flash-1214-ultrafast` on 49 turns and `glm-5p3` on turn 11 because Nexus Auto routes between models. Subsequent runs are regression tests.
`complete()` requires every turn to report the expected model (`NEXUS_MODEL`), so the first run is reported as incomplete for a Nexus trace rather than scored as one.

## Conversation stress suite

Run `npm run -s benchmark -- stress` to preview the three synthetic conversations. They are opt-in, including when `--live` is used. Substitute one case ID for `stress` to run just that conversation. Each starts from an empty board.

| Case | Turns | Checks | Focus |
|---|---:|---:|---|
| `kiln` | 8 | 11 | Interrupted speech, one editable label, a tentative photo, a personal story, a field swap and a safety rule |
| `wardrobe` | 12 | 15 | Two loan-period corrections, a topic switch, ambiguous approval, a named choice and a question about the first decision |
| `birdsong` | 4 | 8 | Switch from notes to a directed three-component diagram, reject an option, approve the diagram |

`npm run -s benchmark -- stress --local` runs the fallback parser and composition rules offline. It does not call an AI model, generate insights, or exercise the UI. The same checks apply to both engines, so missing capabilities appear as failures. `node --test benchmarkStress.test.ts` rescores the [saved Nexus runs](benchmark-results/REPORT.md#conversation-stress-live-nexus-auto) offline and checks controlled failures including a temporary approval, a missing decision, stale visual detail and a reversed edge. `node --test benchmarkFound.test.ts` rescores the saved Found and Shed runs with the current checks, including the tightened privacy-group check and the insight comparison in `unchanged()`, and checks that a turn reporting another model makes the trace incomplete.

`npm run -s benchmark -- stress --live` requires a configured Studio server at `127.0.0.1:5184`. It makes 24 sequential Studio calls, up to 48 potentially billed upstream requests including format retries. The live path deliberately sends even fragments to test the server guards; the browser may skip those turns. No workspace, recording, handoff delivery or model-based grading is involved. Do not combine `--local` with `--live`.

Stdout is JSON Lines. Each report includes the input turns, boards, insights, checks and timings. Check-name number prefixes are not a consistent turn number; read the check's definition for the exact result it inspects. The stress checks (`kiln`, `wardrobe`, `birdsong`) use the one-based turn, so `10.secondCorrection` is turn 10. The Found and Shed checks mostly use the zero-based result index, so Found's `21.privacyGrouped` inspects `results[21]`, the 22nd turn, and Shed's `10.headingOnly` inspects `results[10]`, the 11th turn. Shed's `1.oneTitle` is an exception: it inspects `results[2]`, the third turn. The prefixes were left as-is so saved-run rescores keep matching their check names. A failed check sets exit 1 but does not stop later cases. Execution errors stop the run with exit 2. Inspect failures against the recorded text: checks use terms, item identity, statuses, graph direction, scoped Markdown and cloud brief input, not a general semantic judge. A local timing is not a Nexus measurement.

`complete(results, expected, model = NEXUS_MODEL)` requires `results` to have the expected length, every result to report the expected model, and every board and insight to have the required arrays. `NEXUS_MODEL` is `deepseek-v4p1-flash-1214-ultrafast`; offline tests pass `'local'` or their fixture model explicitly, both to `evaluate()` and to `assess()`. `unchanged(before, after)` compares board items, edges, decisions, summary, questions, considerations and answer. Recall checks pass `{ answer: false }`; checks that expect a consideration to be recorded (Kiln's `6.evidenceOnly`, Gallery's `anecdote`) pass `{ considerations: false }`.

## Capture simulations

`npm run benchmark -- concepts` prints a synthetic six-turn rail planner conversation without calling a provider. It is opt-in and not part of the default benchmark run. With a configured Spoke server, `npm run benchmark -- concepts --live` sends the synthetic turns to Nexus Auto (up to 12 upstream requests including format retries, potentially billed). It checks the primary goal, field compression, hesitation, personal evidence, correction by ID, links, the scoped local handoff and the cloud brief input. The checks look for specific terminology; inspect the returned boards for paraphrases. They do not exercise microphone recognition, rendering or cloud brief generation.

Run `node --experimental-strip-types --test benchmarkConcepts.test.ts` to rescore the [saved rail responses](benchmark-results/rail-concepts-19368d1.json) offline and check that genuine scope leaks still fail. The fixture retains the original scorer's results.

Start Spoke on `127.0.0.1:5184` with `npm run dev`. In another terminal run `npm run simulate:capture`.
The browser suite also runs these synthetic cases automatically: tentative and retracted ideas, spoken corrections, duplicate turns, manual formatting, deliberate flow creation and phone visibility. `npm test` separately replays previously saved Nexus boards to check that styling preserves the brief.

To replay your own Spoke recording as well, set `SPOKE_REPLAY_ZIP` to its absolute path for that command. For example, in Git Bash:

```bash
SPOKE_REPLAY_ZIP="C:/path/to/Spoke-test.zip" npm run simulate:capture
```

This reads only the timeline from the ZIP. Each style and viewport uses a fresh browser profile, simulated speech recognition and the **local** interpreter. Network routes stub provider access and backups. Caption and final events run in sequence at accelerated speed, not at their recorded timestamps. No original drawings, external state, or manual pointer actions are reconstructed. Use a recording that starts on an empty board. This does not evaluate raw audio, latency or live Nexus behavior.

`test-results/capture` contains private screenshots and board JSON; keep them out of source control. Playwright replaces this output on the next run. Compare the recorded and replayed counts, then review the actual decisions. The automated checks cover exact duplicate labels, item rectangle intersections, whole-board and single-item brief equality across styles, and whether the last item clears the main toolbars and chat. Camera changes count different transforms sampled after consecutive final events, not animation frames or necessarily unwanted moves. A passing simulation does not certify that the board has the right meaning or density.

## Deterministic evaluation

From the repository root with Node 22.6+ supporting TypeScript stripping:

```sh
node --experimental-strip-types evaluation.ts
```

Stdout is one JSON document. Redirect stdout to save a report; Node may print an experimental warning on stderr. No server, keys, remote inference, audio, browser or network access is needed. Use the same checkout and Node version to compare runs. Inputs and execution order are fixed; the report includes no wall-clock data or timings.

`ok` requires all assertions to pass and `complete` to be true. Completeness checks the total, category sizes, unique IDs and distinct scenario descriptions within categories. Exit status is 0 on success and 1 on failed assertions or an incomplete suite. `categories` gives expected and observed counts. `results` gives each scenario's ID, category, description, pass flag and, on failure, the first error (up to 1,200 characters). A failed case does not stop later cases. Startup failures such as an unsupported Node runtime can occur before a report is emitted.

| Category | Cases | Checks |
| --- | ---: | --- |
| messy | 100 | Ten domains × ten noisy inputs. Local drafts preserve prior items and capture clear additions, or abstain on hedges, reversals, negations, unfinished clauses and questions. |
| corrections | 100 | Ten domains × ten speech/plan pairs. Reconcile synthetic provider mistakes, apply edits, preserve identity and links, remap layout, and avoid rewrites on ambiguous or unsafe inputs. |
| visual | 100 | Fifty ordered screen flows and fifty architecture drafts. Check exact labels, roles, directed topology, proposal status and non-overlapping finite bounds. |
| memory | 100 | Twenty concepts × synonym, selection, recent duplicate, stale label and linked-neighbor queries, each with competing evidence. |
| ambiguousRefs | 50 | Fifty distinct commands across missing, singular-among-many, plural, mixed and single-selection controls. Check guidance and local abstention. |
| longSessions | 50 | Ten projects × five histories of 72–117 turns. Check six-line context windows, source retention, revisions, JSON restoration, proposal exclusion and missing summaries. |
| handoff | 25 | Five destination inputs × complete, filtered, visual, 201-entry appendix and 513-entry overflow boards. Validate the brief payload, not delivery. |
| Total | 525 | Each scenario counts once regardless of assertion or turn count. |

These are deterministic regression checks, not independent samples of real conversations or an estimate of model quality. They exercise the existing local modules, not transcription, generated replies, pixel rendering, live handoff or provider reliability. Reference checks inspect prompt guidance, not model compliance. Long sessions simulate board changes and use the memory APIs, not UI storage or a browser soak. The suite deliberately checks some specific wording and fixed limits; review changes to those contracts before revising expectations.
