# Spoke: think out loud, hand off to an agent

**Track:** Indie (solo) · **Reasoning engine:** Fireworks Nexus Auto · **Agent handoff:** MCP (T3 Code, Claude Code, Codex, Cursor)

## What it is

Spoke is a voice-first whiteboard for the messy stage of building something. You talk the way you think, with false starts, corrections and tangents, and Spoke keeps a clean board up to date. When you're ready, you say "send the logging flow and the privacy stuff to Claude Code". Spoke scopes a brief to exactly those cards and shows it to you for approval, then publishes it over MCP. The agent reports progress back to the same board, and only you can mark work verified.

## Why it needs to be fast

A voice whiteboard only works if the board keeps pace with your speech. If a correction like "actually, sixty days, not thirty" takes several seconds to show up, you stop trusting the board and start repeating yourself. Every spoken turn makes one Nexus Auto call that returns semantic edits: add, edit, supersede, reject, connect, group, question or decision. Across the live benchmark runs, the median call took about 1.5 s and the p95 about 2 s. These figures are Studio round-trips. They exclude speech recognition and drawing the board.

## What Nexus does each turn

- **Captures** short editable notes, not a transcript, and keeps uncertainty: "maybe deposits…" stays a proposal.
- **Edits in place** when you change your mind, and remembers rejected ideas with the sentence that rejected them.
- **Builds structure you state:** step chains, insertions ("put a photo check between pickup and return"), rules attached to the step they govern, and architecture diagrams.
- **Answers recall questions** ("why did we drop the points system?") from linked transcript excerpts without changing the board.
- **Writes the agent brief** from only the cards in scope.

Deterministic guards around the model catch the failures we saw in real recordings:
- New cards whose words the speaker never said are dropped.
- Heading-only phrases don't invent flows.
- App commands ("send … to T3 Code") never become notes.
- A grouping command that finds nothing explains why.

## Evidence

All of these are in [benchmark-results/REPORT.md](benchmark-results/REPORT.md), with the raw outputs.

| Suite | What it is | Latest live result |
|---|---|---|
| Festival lost-and-found | 23 turns written *after* the last round of fixes, on a new topic | 14/14 in 3 consecutive runs (first run before fixes: 13/14) |
| Shed tool library | 29 turns replayed verbatim from a real recorded session, mishearings included | 13/13 |
| Conversation stress | 24 synthetic turns across four projects | 34/34 |
| Museum kiosk | 50 turns with recall questions | 22/22 |

Offline: 551 unit tests, 525 deterministic scenarios and 60 browser tests pass.

We also ran the handoff round trip in the real app: spoken scoped handoff, Nexus brief, approve and publish, an MCP client reading the brief and PNG, agent progress with evidence, then human verify and flag. That run used a scripted MCP client, not a live agent session.

## Privacy and safety

- Everything runs on loopback. Endpoints reject non-local hosts, cross-origin requests and unguarded writes.
- Nothing is published until you approve the exact brief and PNG.
- Revoking a handoff stops further MCP reads.
- Agent reports are always labeled as claims. Verification is a separate, human-only action that MCP has no tool for.

## Known limits

- Grounding is word-based, so the speech recognizer's mishearings can still slip through. The live caption flags words it revised.
- Model variance remains on some turns. In the Shed replay, one step was dropped in 3 of 6 runs and restored on the next turn.
- End-to-end speech-to-paint latency isn't measured yet. Only the Studio round-trip is.
- The Windows release bundle needs Node 24 installed separately.

## Try it

```bash
npm ci
npm run dev -- --port 5184   # open http://127.0.0.1:5184
```

Set your Fireworks key in Settings, then pick Nexus as the engine. [DEMO.md](DEMO.md) has a 3-minute script.
