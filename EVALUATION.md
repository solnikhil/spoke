# Offline Spoke evaluation

## Capture simulations

`npm run benchmark -- concepts` prints a synthetic six-turn rail planner conversation without calling a provider. It is opt-in and not part of the default benchmark run. With a configured Spoke server, `npm run benchmark -- concepts --live` sends the synthetic turns to Nexus Auto (up to 12 upstream requests including format retries, potentially billed). It checks the primary goal, field compression, hesitation, personal evidence, correction by ID, links and the local handoff. The checks look for specific terminology; inspect the returned boards for paraphrases. They do not exercise microphone recognition or rendering.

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
