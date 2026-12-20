# Spoke: think out loud, hand off to an agent

**Builder:** Nikhil Solanki · **Track:** Indie (solo) · **Registered Nexus option:** Open-weight models only · **Coding agent:** Claude Code via Nexus Auto ([development disclosures](README.md#fireworks-ultra-fast-buildathon)) · **Reasoning engine:** Fireworks Nexus Auto (`deepseek-v4p1-flash-1214-ultrafast` on the benchmarked turns, except one routed turn noted below) · **Agent handoff:** MCP (any MCP client; verified with a scripted client)

## What it is

Spoke is a voice-first whiteboard for the messy stage of building something. You talk the way you think, with false starts, corrections and tangents, and Spoke keeps a clean board up to date. When you're ready, you say "send the hand back flow and the privacy stuff to Claude Code". Spoke scopes a brief to exactly those cards and shows it to you for approval, then publishes it over MCP. An MCP client can report progress back to the board. You review those claims in Spoke before marking them verified.

## Why it needs to be fast

A voice whiteboard only works if the board keeps pace with your speech. If a correction like "actually, sixty days, not thirty" takes several seconds to show up, you stop trusting the board and start repeating yourself. In Nexus mode, a standard capture turn makes a Nexus Auto call that returns semantic edits: add, edit, supersede, reject, connect, group, question or decision. Across the saved Found and Shed runs, the median call took about 1.5 s and the p95 about 1.9–2.2 s (latest Found run 04: median 1,580 ms, p95 2,014 ms; latest Shed run 07: median 1,467 ms, p95 1,877 ms). **These figures are the server's Studio round trip only.** They exclude speech finalisation and drawing on the canvas. End-to-end speech-to-paint latency has not been measured.

## What Nexus does each turn

- **Captures** short editable notes, not a transcript, and keeps uncertainty: "maybe deposits…" stays a proposal.
- **Edits in place** when you change your mind, and remembers rejected ideas with the sentence that rejected them.
- **Builds structure you state:** step chains, insertions ("put a photo check between pickup and return"), rules attached to the step they govern, and architecture diagrams.
- **Answers recall questions** ("why did we drop the points system?") from linked transcript excerpts without changing the board.
- **Writes the agent brief** from only the cards in scope.

Deterministic guards around the model catch the failures we saw in real recordings:
- New cards whose words the speaker never said are dropped.
- Heading-only phrases don't invent flows.
- App commands ("send … to Claude Code") never become notes.
- A grouping command that finds nothing explains why.

## Evidence

All of these are in [benchmark-results/REPORT.md](benchmark-results/REPORT.md), with the raw outputs. Scores below were rescored with the current, tightened checkers (see "How the scores are counted").

| Suite | What it is | Live results |
|---|---|---|
| Festival lost-and-found | 23 turns written before the first run, on a new topic | **Run 01 (the only unseen run): 11/14 raw; 12/14 under the current checks** (misses hand-back linking and an insight rewrite on the handoff turn). Runs 02–04 are **not unseen**: they ran after a prompt edit that included the exact privacy-grouping answer. Run 02: 14/14. Run 03: 13/14 (it grouped the ID-routing card and the 60-day retention rule with the privacy cards). Run 04: 14/14. **Rerun after removing benchmark-specific prompt wording: pending.** |
| Shed tool library | 29 turns replayed verbatim from a real recorded session, mishearings included | **13/13 on run 7 of 7** (first full pass: run 6 of 7). This is a regression replay, not an unseen session. The prompt at run 07 included homophone hints taken from this recording; they are being removed and the rerun is pending. |
| Conversation stress | 24 synthetic turns across **3** projects, 34 checks | **34/34 on runs 04, 07 and 08 of 8 complete runs** (latest: run 8 of 8). Runs 01, 02, 03, 05 and 06 did not pass all checks. |
| Museum kiosk | 50 turns with recall questions, 22 checks | **22/22 on run 2 of 2** (first run, unseen: 16/22). Run 02 used `deepseek-v4p1-flash-1214-ultrafast` on all 50 turns. Run 01 used it on 49 turns and `glm-5p3` on turn 11, because "Nexus Auto" routes between models. |

Model note: "Nexus Auto" is a router, not a single model. Every benchmark turn reported `deepseek-v4p1-flash-1214-ultrafast` except gallery run 01 turn 11, which reported `glm-5p3`. The scorer now requires every turn of a run to report the expected model, so a mixed-model trace is reported as incomplete rather than scored as a pure Nexus run.

Offline: **525 deterministic scenarios pass** (`npm run evaluate`). They are not 525 independent behaviours: they come from 50 distinct behaviour templates, of which 35 are repeated across 10 project vocabularies (messy 10 + corrections 10 + visual 10 + long-session 5, ×10 = 350 cases), plus 5 memory query modes × 20 concepts (100), 5 ambiguous-reference selection shapes × 10 commands (50) and 5 handoff modes × 5 destinations (25). Unit tests: 606/606 pass (`npm test`). Browser tests cover voice capture, scope changes, authorization and offline review (`npm run test:ui`, Playwright).

We also ran the handoff round trip in the real app: spoken scoped handoff, Nexus brief, approve and publish, an MCP client reading the brief and PNG, agent progress with evidence, then human verify and flag. That run used a **scripted MCP client**, not a live agent session. Spoke's handoff is a standard stdio MCP server, so any MCP client can read it; it has not yet been tried with a live agent.

## Privacy and safety

- Everything runs on loopback. Endpoints reject non-local hosts, cross-origin requests and unguarded writes.
- Nothing is published until you approve the exact brief and PNG.
- Revoking a handoff stops further MCP reads.
- Agents can only **report claims**, and MCP has no verify tool. Verification is a separate action in Spoke's UI, protected by a browser-only session cookie that other local HTTP clients do not have. A local process with disk access could still edit the store (and one that deliberately loads the app shell over loopback could obtain the cookie).

## Known limits

- Grounding is word-based, so the speech recognizer's mishearings can still slip through. The live caption flags words it revised.
- Model variance remains on some turns. In the Shed replay, one step was dropped in 3 of 6 early runs and restored on the next turn.
- Two benchmark sessions ran with prompt wording derived from benchmark material (the privacy-grouping example for Found runs 02–04; Shed homophone hints for the final Shed run). Only Found run 01 is a truly unseen result. The examples have been removed. No cleaned-prompt rerun is included. Future replays of these sessions count as regression tests.
- The 34/34 stress result and the 13/13 Shed result are regression passes on development scenarios, not estimates of accuracy on unseen speech.
- End-to-end speech-to-paint latency isn't measured yet. Only the server's Studio round-trip time is.
- The Windows release bundle needs Node 24 installed separately.

## Try it

```bash
npm ci
npm run dev -- --port 5184   # open http://127.0.0.1:5184
```

Set your Fireworks key in Settings, then pick Nexus as the engine. [DEMO.md](DEMO.md) has a 3-minute script.
