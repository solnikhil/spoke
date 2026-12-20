# Spoke

Spoke helps developers turn a spoken brainstorm into an editable board and a coding brief. Say “Remind people before renewal. Maybe by email?” Then say “Actually, use in-app instead of email.” Watch the existing idea change, select the relevant cards, and review the brief and image before publishing.

**[Run locally](#run-locally) · [Demo walkthrough](DEMO.md) · [Results and limitations](SUBMISSION.md) · [Benchmark evidence](benchmark-results/REPORT.md)**

## Fireworks Ultra-fast Buildathon

Nikhil Solanki built Spoke as a solo Indie entry during the December 14–20, 2026 build week. The registered Nexus option was **open-weight models only**.

- **Work during the event.** The project includes a custom HTML Canvas renderer and layout engine, streaming speech drafts, spoken corrections, decision history, scoped briefs, an MCP handoff service, desktop packaging and evaluation tools. The goal is to let a developer change a decision once and carry that change into a brief without rewriting their transcript.
- **Development assistance.** Claude Code with Fireworks Nexus Auto assisted with implementation, review and testing. Nexus agents worked on capture, layout, speech, delivery and regression tests. Gemini Neon reviewed the project and identified a benchmark example in the prompt. Codex assisted with the responsive layout, animations, handoff UI, T3 configuration, testing and documentation. These are development tools. The runtime provider is selected separately in Spoke.
- **Prior work and dependencies.** Spoke started as a new project. Voice computer use and tldraw agent demos informed the interaction design. The canvas uses the browser Canvas API. The app uses React, TypeScript, Vite, Electron, the Model Context Protocol SDK, Lucide icons and Fontsource fonts. See [package.json](package.json), [the lockfile](package-lock.json) and [speech options](#speech-options) for dependencies and optional services.
- **Nexus at runtime.** Choose Nexus Auto in Settings → Voice & AI to turn spoken thoughts into structured board edits and generate a brief. Try inserting a step into a flow, then inspect the revised links. For a key-free walkthrough choose local rules and type a thought. Local interpretation supports fewer commands.
- **Limits.** Speech recognition and grouping can be wrong. Complex boards may need manual layout adjustments. The roughly 1.5-second median measures the server round trip only. The MCP round trip was exercised with a scripted client. Direct T3 authorization was reached, but a live agent launch was not verified. See [known limits](SUBMISSION.md#known-limits) for the test conditions and benchmark corrections.

## Capture styles

Open the board name and choose **Adaptive**, **Outline** or **Diagram**. This workspace remembers the choice per board. It affects new thoughts, not existing content or requests already in progress. Adaptive uses loose text for ordinary thoughts. Explicit visual requests such as "Draw the user flow: Cart, Payment, Confirmation" still work in any style.

Select plain notes and say or type "Circle these", "Underline this", "Show these as a list", "Turn these into a diagram" or "Keep these loose". Formatting is undoable and does not create dependencies or change approval. Diagram formatting shows existing links; use "Connect these" to create a real relationship. To mark an unambiguous note without selecting it, say "Circle recurring payments". A saved project file keeps marks and layout, not the workspace preference.

Use **Recompose notes in this style** in the board menu to rearrange existing notes deliberately. Undo restores the previous layout. In Adaptive, open **Activity > Outline** for supporting detail. When an entire note wall would be too small to read, Spoke opens near the newest notes. Use Fit to see everything.

Rejected and superseded ideas stay in the project and outline, not on the working canvas. **Show past ideas** reveals them without changing approval. Select all and PNG export follow the visible board; project saves retain past ideas. The handoff review uses semantic scope, not canvas visibility.

Nexus can capture one feature with several fields as a single editable note. For example, double-click a trip overview to edit `Trip overview: Destination; Arrival; Platform`. Its fields travel together into the handoff. Ask for separate notes if you want independent approvals. Personal examples captured as evidence appear in **Considerations**, not as requirements. Recomposition emphasizes the accepted goal in Adaptive but does not merge or reclassify older notes.

This guide describes the current build. [DESIGN.md](./DESIGN.md) records the earlier design and performance targets.

## Run locally

Requires Node 24 and npm.

```bash
npm ci
npm run dev -- --port 5184
```

Open `http://127.0.0.1:5184`. Production build and preview:

```bash
npm run build
npx vite preview
```

The dev and preview servers are bound to loopback (`127.0.0.1`) in `vite.config.ts`. Keep the host on loopback: do not pass `--host`, and do not expose the port to your network. Every local endpoint (handoffs, providers/interpretation, speech WebSocket, direct send) accepts only loopback `Host` headers and same-origin requests, and changes require an `X-Spoke-Handoff: 1` header. Human-only actions (publish, verify and revoke) additionally require a per-process session cookie that the server issues only to the browser when the app shell loads.

Run `npm run release` with Node 24 to build a local distribution and checksum in `release/`. See [START.md](START.md) for installation. The bundle includes the production renderer, local HTTP/WebSocket server, native Windows provider support and the stdio handoff server. The package does not contain the Node runtime.

Run `npm run soak -- --turns=1000` for the offline, bounded-board session exercise. The fixture deliberately retires or prunes items at its cap; the app does not delete user items at that cap. Large saved histories index identical objects once per board. Current board items and transcripts remain readable directly. Older versions do not understand compacted undo entries.

## Evaluating Nexus

For a repeatable client-only measurement, serve an extracted release on `SPOKE_PORT=5193` and run `npm run -s benchmark:canvas -- 25`. Each Chrome viewport (390 and 1440 CSS pixels wide) runs a single card and a checkout flow, with two discarded warmups per combination. Each trial starts with an empty isolated workspace. Studio is replaced by a gated local NDJSON stream using saved boards and distinct title markers. `local` measures Enter to the first matching canvas text draw. `preview` and `result` measure each injected frame to its matching draw independently. These measurements do not include provider generation, actual display presentation, or microphone capture. JSON lines include all measured samples in milliseconds.

Run `npm run -s benchmark:routing -- 200` for 1,440 deterministic board trials without a browser or provider. The scenarios cover branching, merging, shuffled hierarchies, architecture, feedback loops, pinned ports, large boards and incremental additions. Compare the same seed count between builds. `collisions` counts connectors entering any card rectangle, `crossings` counts pairs with a strict segment intersection (not shared runs), and `hidden` estimates labels without a single-line fit before wrapping. Curves are sampled; these are geometry checks, not pixel comparisons. Timing covers routing and label placement only. Incremental trials also check that previews agree with commits and existing card positions are preserved.

Run `npm run -s benchmark:routing -- 200 --extended` for 1,600 additional trials: circular workflows, uneven split/join branches, mixed pinned and automatic handles, bidirectional request/reply links, vertical stages, staggered obstacles, resizing and dragging. `sharedAnchors` counts extra endpoints at an already occupied position on the same card, including intentional manual pins. Drag and resize trials check that distant links stay stable and moving the obstacle back restores the original routes.

`npm run benchmark` lists synthetic inputs offline. With the local server running on port 5184, `npm run benchmark -- --live messy` runs just the three-turn pivot. `npm run benchmark -- --live` runs the six default cases (34 Studio turns; provider usage may be billed). Other default case names are `memory`, `ideas`, `integrity`, `visual`, and `speed`. No saved workspace, audio, publishing or delivery is used.

The [conversation stress suite](EVALUATION.md#conversation-stress-suite) is separate. Preview it with `npm run benchmark -- stress` or test the fallback with `npm run benchmark -- stress --local`. Live runs require explicit `--live`.

Use `npm run -s benchmark -- --live` for JSON lines on stdout, one per completed scenario. Each includes the returned boards and insights for manual review, heuristic checks, and elapsed Studio round-trip times including any format fallback. This is not speech-to-paint latency. Treat p95 from small samples as descriptive only. Exit 1 flags failed checks; exit 2 stops on an execution failure.

On Nexus turns, Spoke stores up to 64 links per board from accepted decisions, goals, constraints or reason-bearing edits to their source transcript entries. Explicit recall questions can include up to two matching historical excerpts (540 characters each) in addition to recent context. A link must still match the accepted item's ID and label. This index is part of the saved workspace, not the brief, and is not sent to Gemini. It does not reconstruct decisions from before the index was introduced.

`firstPreviewMs` measures the first changed board received per turn, not the first token or browser paint. `firstPreview` summarizes only turns with changed previews. `noPreview` counts the remaining turns, including answer-only turns.

Open **Activity > Outline > Original words** to inspect a linked turn, its timestamp and input method. Recall ranks direct matches, rationale, groups, connected accepted items and visual details. It runs locally without a separate embedding service.

## What is implemented

- **Canvas and editing** — custom Canvas 2D board with React overlay UI, tools, selection, grouping, undo/redo, history, multiple boards and PNG export.
- **Reasoning** - Nexus Auto or Gemini generates semantic edits, layout, visual elements and notebook insights together. The local service validates the result and resolves overlapping positions. Final turns are queued, and failed requests keep the transcript for retry. Local rules are a limited alternative, not an AI model.
- **Voice** - interim speech can trigger cancellable drawing previews. Only finalized turns enter history. Stop listening to end capture; let the last phrase settle first. See the voice options below.
- **Typed previews** - enable **Preview as I type** under Board AI to share unsent drafts with that engine. At 12 characters, Nexus mode can sketch simple additions locally. The cloud preview still waits for a 650 ms pause. Clearing the text withdraws the preview. Changing engines turns this off.
- **Progressive canvas** - on submission Nexus mode can draw a local draft while the request starts, then replace it with provisional board updates streamed from the same request. Only the validated final response enters history, project memory or exports. An interrupted or truncated stream discards its drawings and leaves the transcript available for retry. The local Studio endpoint still returns JSON unless the client requests `application/x-ndjson` and at least one preview is available.
- **Handoff review** - the chosen writer drafts Markdown for the destination and task from accepted and open items, their fields and their connections. When every item is included in a whole-board review, the writer also receives the current conversation summary and decisions. Selecting branches or excluding any item omits that context. The writer never receives the raw transcript. Review or edit the draft: output can be wrong. Changing the draft, task, destination, engine or scope invalidates approval.
- **Local handoff service** — a Vite middleware plugin in `vite.config.ts` that stores approved snapshots outside the project folder and serves them to MCP clients.
- **Local stdio MCP server** — `mcp.mjs` exposes three retrieval tools and `report_progress` for separate reports. Agents cannot edit approved content or the canvas through MCP.
- **Direct send (optional)** — after publishing, an explicit second action can deliver a snapshot to T3 Code or a generic destination; see below. Retrieval-only destinations (Cursor, Claude Code, Codex) are unaffected.

## Brainstorming

Choose **Browse all 12 templates** on a blank board or **Brainstorm templates** on the dock. Pick a goal, preview the actual layout, optionally add a topic, then **Add to board**. Selecting one short item first suggests its text as the topic. Durations are estimates, not running timers. Edit the prompts in place. The whole insertion is one undoable change; later edits remain independent.

For a new product, try **How might we** to define the problem, **Crazy 8s** to explore options, **Decision matrix** to compare against the current workaround and **Experiment card** to design the cheapest informative test. Skip any step you have already resolved.

Nexus uses [selective brainstorming guidance](brainstormGuidance.ts) based on the [brainstorming skill](skills/spoke-brainstorming/SKILL.md) and [exercise catalog](brainstorm.ts). Try "Let's explore three different ways of doing that" or "What could sink this?" on a populated board. Recognized brainstorming turns can add proposed items and connections to them, not approve ideas or rewrite existing items. Accept a suggestion in a separate turn or use its status menu. Previews do not start an exercise. The skill document itself is not sent to the provider. See the [evidence notes](skills/spoke-brainstorming/research.md) for sources.

## AI and credentials

Open **Settings > Voice & AI** or click the engine beside the input. A fresh profile prefers configured Nexus Auto (Fireworks `auto`, which routes each turn between models; saved benchmark turns reported `deepseek-v4p1-flash-1214-ultrafast` except one that reported `glm-5p3`), then Gemini, otherwise local rules. An existing explicit preference is preserved, including the old Fireworks opt-out. Check the label before typing. Cloud use, including interim captions and draft generation, can incur charges. Availability means a key is configured, not that the account has access or credit. Preferences use `spoke.providers.v2`. Model overrides: `SPOKE_FIREWORKS_MODEL`, `SPOKE_GEMINI_MODEL`, `SPOKE_GEMINI_STT_MODEL`, `SPOKE_GEMINI_LIVE_MODEL`, `SPOKE_GEMINI_VOICE`.

Open **Settings** with `Ctrl+,` or `Cmd+,`. Workspace, grid, snapping, scroll, tool behavior, voice preview and handoff defaults are saved in `spoke.editor.v1` in this browser. Choose **Canvas > Background > Plain white** to remove the dot grid. Exports always omit the grid.

Double-click empty space for text. Drag rectangles (`R`), ellipses (`O`) and diamonds (`D`); hold Shift for equal sides. Use `P` for freehand, `N` for a sticky note, `A` for arrows and `E` to erase. Drawing an arrow between objects attaches it to both. Select a connector to edit its label or reverse it. `Esc` returns to selection, and `Ctrl+D` or `Cmd+D` duplicates a selection including its internal connectors.

Keys are read only by the local Node service (`providerKey.ts`), in this order:

1. `FIREWORKS_API_KEY`, `GEMINI_API_KEY` or `DEEPGRAM_API_KEY` in the local service environment.
2. Windows only: DPAPI-encrypted files under `%LOCALAPPDATA%\VoiceThinkingCanvas` (`fireworks.dpapi`, `gemini.dpapi`, `deepgram.dpapi`), decryptable by the same Windows user.

Windows setup uses a private prompt (the key is never on the command line or in shell history):

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-provider.ps1 -Provider fireworks
powershell -ExecutionPolicy Bypass -File .\setup-provider.ps1 -Provider gemini
powershell -ExecutionPolicy Bypass -File .\setup-provider.ps1 -Provider deepgram
```

The script prompts with a masked `Read-Host -AsSecureString`, verifies a DPAPI encrypt/decrypt round trip before writing, and overwrites only with `-Replace` (it also accepts `-InputFile`, which is less private). Delete the file to remove the key. Restart Spoke after any change. On macOS/Linux only the environment variables are read.

## Speech options

For offline recognition on Windows, run the commands for the engines you want after `npm ci`. Requires Python 3.11+ and internet during setup. Model files live under `%LOCALAPPDATA%\Spoke\voice`. The runtime uses `node_modules\.spoke-voice\Scripts\python.exe` or `SPOKE_VOICE_PYTHON`. Re-run setup after a clean dependency install. Reload Spoke to refresh availability.

```powershell
.\setup-voice.ps1 -Engine moonshine
.\setup-voice.ps1 -Engine whisper
.\setup-voice.ps1 -Engine parakeet
```

- Moonshine Small Streaming: English, on device, preferred on fresh profiles when installed.
- With Moonshine and Parakeet installed, turn on **Refine Moonshine captions** under Voice & AI to check full phrases locally. This can increase startup time and memory use. Failed or unusable refinement falls back to Moonshine. Stop waits for final text; any remaining unconfirmed caption goes to the chat draft for review. Switching boards or providers cancels capture instead.
- Compare the two paths using `npm run benchmark:speech -- --quick --engines moonshine` and the same command with `--refine`. See [offline speech testing](benchmarkSpeechREADME.md) for custom audio. Reports contain the test utterances and hypotheses; keep private recordings and results out of Git.
- Faster Whisper Base: local CPU int8 with overlapping audio windows. Set `SPOKE_VOICE_WHISPER_LANGUAGE=auto` on the server for language detection.
- NVIDIA Parakeet TDT v3: local windowed recognition via quantized ONNX on CPU.
- Browser voice: requires Web Speech support and may send audio to the browser vendor. Default when Moonshine is absent.
- Gemini STT: verbatim transcription. Gemini Live: spoken conversation, interruption and board context. Both use the Gemini key.
- Deepgram Flux and Nova-3: remote streaming through the local relay, using the Deepgram key.

## Developer recording

Enable **Settings > Developer > Record voice sessions** to start a board replay with each microphone session. The red indicator lets you flag an issue or stop board capture without stopping speech. Closing voice input allows up to 20 seconds for a pending board response. Opening settings, changing boards or interrupting voice ends the capture. The recorder samples the canvas roughly once per second and around events, not the whole desktop, modal UI or microphone audio. The timing log uses caption arrival and application state changes, not individual word onsets or measured provider latency.

Replay, export or permanently delete a session in the same settings section. ZIP exports contain WebP or PNG frames, a local `index.html` contact sheet and a `timeline.json` event log with interim and final captions, spelling corrections, item counts, flags and timings. These can contain private board content. Nothing is uploaded by the recorder. Sessions live in this browser's IndexedDB, separate from transcripts, workspace backup, projects and handoffs. Clearing transcripts does not remove recordings. A session stops at one hour or 100 MiB of images; storage exhaustion or closing the page can leave a partial recording.

## Privacy, consent and local storage

- Boards, insights, transcripts and history use `spoke.workspace.v1` in browser storage. A local SQLite copy is updated after edits (`%LOCALAPPDATA%\Spoke\workspaces` on Windows). Recovery of missing or corrupt data requires the original profile's workspace ID; clearing all site data removes that ID. The backup is not encrypted by Spoke. Deleting a board does not revoke published snapshots.
- Before capture, check the disclosure for the voice and engine pair. Local recognition keeps audio on the machine, **not necessarily text**. Cloud reasoning receives finalized phrases, recent turns, board context, selections and prior project insight, not interim speech. Gemini Live also receives current board text. To keep both audio and content on device, select a local voice, Local rules and the Local brief.
- Opening cloud handoff review sends the active scope to the writer **before** publication. No MCP snapshot is published or directly sent by model output.
- Cloud drafting supports up to 512 accepted/open items and 768 connections within the request limits. Above 200 items or 300 connections, Spoke limits the prompt data to 96 KiB, requests one overview and appends the scoped entries, visual fields and numbered connections locally. If the scope is too large, narrow the selection or use Local.
- Approved snapshots are written by the local service to the OS app-data folder, outside the project; direct-send receipts are kept beside them in `direct/<id>.json`:
  - Windows: `%LOCALAPPDATA%\Spoke\handoffs`
  - macOS: `~/Library/Application Support/Spoke/handoffs`
  - Linux: `$XDG_DATA_HOME/spoke/handoffs` (or `~/.local/share/spoke/handoffs`)
  - Override with `SPOKE_HANDOFF_DIR`; a path inside the project folder is rejected.

## Approval and MCP retrieval

Say or type **Hand off this thing to T3 Code** to prepare an editable first message and PNG for a **whole-board** handoff: every active item goes into the review (to hand off only part of the board, select the cards or say "send the … flow to Claude Code"). **Publish and start agent** connects to the configured T3 endpoint, publishes the snapshot locally, then requests a new planning thread with approval-required permissions. If authorization is required, complete it first and confirm again. Use **open review** for the full snapshot manager, other destinations, and revocation. In that view, tick **Approve this exact prompt and PNG** before publishing.

Images can be dropped or pasted. Image content is stored in this browser's IndexedDB, not in the SQLite backup. Clearing site data removes it. The board AI receives image labels rather than pixels. Exported and delivered PNGs include visible images. All template items start as editable proposals: accept the objects you want included before sending.

Select a shape and drag its label to position the text, or drag the background to move the shape. Drag from a round edge handle to connect shapes. Drag the grip on the left of the toolbar to move it; double-click to reset. Press `/` to type a prompt.

Publishing saves an immutable local snapshot containing exactly:

- title, task intent, destination and destination label
- scope (`all` or `selection`), included item IDs and edge IDs
- the generated Markdown brief (title, intent, actors, flow, requirements and constraints, notes, open questions and connections — built only from the scoped active items, so it contains no rejected names, deferred details or proposed suggestions)
- the exact PNG rendered for that scope, with its byte size, dimensions and SHA-256

It does **not** include raw transcripts, audio, other boards, undo history or items outside the selected scope. The PNG limit is 8 MiB. **Publishing only writes that local snapshot.** It does not contact T3 Code, Cursor, Claude Code, Codex or any external service; direct send is a separate, later, explicit action (below).

### Local downloads

The review panel also offers downloads that stay on your machine and are never sent anywhere:

- **Export PNG** — the exact image rendered for the current scope.
- **Export brief** — the generated Markdown brief as a `.md` file.
- **Export JSON** — a `.json` file with the board title, scope (`all` or `selection`), task intent, and the filtered items and edges for the current scope (accepted and open items only, grouped selections expanded; no transcript, no rejected/deferred/proposed items, no unselected items).

Separately, the Transcript panel can download the current board's transcript as a plain-text `.txt` file. That download is local and completely separate from handoff: transcripts are never published, exported to JSON, or included in any snapshot.

To connect a host, register the stdio server printed in the review panel. The equivalent command is:

```bash
node mcp.mjs
```

The server exposes four tools:

| Tool | Returns |
| --- | --- |
| `list_handoffs` | Metadata and a short brief preview for approved, non-revoked snapshots |
| `get_handoff` | The exact approved brief and metadata for one snapshot ID |
| `get_board_image` | The matching PNG as an MCP image block, after an integrity check |
| `report_progress` | Append a local milestone or blocker to an approved snapshot, optionally naming its item IDs |

Only approved, non-revoked snapshots are served; drafts never are. Revoking stops future MCP reads, progress submissions and direct sends, but cannot recall copies a host already retrieved. Open **Published snapshots > Agent progress** to inspect up to 50 reports. **Activity > Outline** shows per-item reports from the latest snapshot published on this board in this profile, and flags changes to the item's text, type, status or visual content since publication. A report is the connected agent's claim, not proof that code changed or tests passed. It never changes approval.

## Thinking and project files

Use **Ctrl+K** to search across boards, objects and transcripts. **Activity > Topics** builds a local overview, links related ideas and lists outstanding questions. Review handoff from Topics starts with accepted objects only. Review the scope and approve it explicitly. Agent evidence and human verification are separate; see [progress and verification](progress-contract.md). MCP has no verify tool: an agent can only report claims, while verification is a separate action in Spoke's UI protected by the browser-only session cookie. A local process with disk access could still edit the stored files.

Select items for **Align and distribute** or **Frames and fields**. Frames wrap the selection without adding a requirement; select a frame from a member to move the collection. Frame outlines are editor-only. Screen, table, terminal and database fields are editable one line at a time. **Activity > History** stores named versions with a preview, separate from automatic undo. Restoring changes the board, not past transcripts. Named versions count toward the workspace storage limit and are not in project exports.

Open chat with `/`. There is one composer. Try `Browser -> API -> Postgres` or `Cart (Items, Checkout); Payment (Card, Pay now)`. Say `clean up everything` to align cards and groups without changing their content. Undo restores the previous layout. Build opens approval review; it does not start an agent.

Activity opens the current board's continuous transcript. Toggle **Pace & voice input** for the active speech provider and estimated words per minute since listening started, including pauses. The trash icon opens a confirmation covering all boards in this workspace, including decision source links but not the boards themselves. **Settings > Voice & AI > Custom spellings** applies local phrase replacements such as `post grass = Postgres` before storing captions. Hovering or focusing the mic can pre-load the selected local recognizer for up to 12 seconds without opening the microphone.

Use the board name menu to save or open `.spoke.json` projects. Files contain the current editable board, insights and embedded images, including unapproved content, not the transcript, history, provider settings or published snapshots. Opening makes a new copy. File limit: 32 MiB; workspace backup limit: 8 MiB excluding images. For scoped sharing, use handoff review instead.

See [Windows desktop](desktop/README.md) for the self-contained installer and [offline evaluation](EVALUATION.md) for `npm run -s evaluate`. GitHub Actions runs on Windows, checks the release and installer, and captures browser timing and seeded session reports without live inference.

## Direct send (optional)

Direct send appears in the review panel for **T3 Code** and **Other** only; Cursor, Claude Code and Codex stay retrieval-only. It is configured per machine through the environment of the process running Spoke's local service, requires an explicit **Connect**, and then a separate confirmation for each send. Only the published, unrevoked snapshot whose destination matches is sent, and the server re-checks its fields and PNG checksum immediately before sending. A receipt in `direct/<id>.json` prevents re-sending a snapshot that was accepted or whose outcome is unknown (T3 retries reuse the same request ID instead). Results are `accepted`, `failed` or `unknown`; cancelling or losing the connection after dispatch can leave the outcome unknown, so check the destination before publishing a new snapshot. "Accepted" means the destination acknowledged the launch or handoff — not that an agent started or finished work.

**Live delivery is unverified.** A local connection check reached T3’s authorization step. The request shapes below are covered only by automated tests against mock endpoints; no real upload or thread launch has been made against T3 Code or any other destination.

### T3 Code

1. In T3 Code, open **Settings → Sharing & access** and copy the MCP URL.
2. Set `SPOKE_T3_MCP_URL` to that URL in the environment that runs Spoke's local service or in the project's ignored .env.local file for Vite, then restart Spoke. You can retrieve the URL with 	3 mcp url. Only `https://` URLs (or loopback `http://`) without embedded credentials are accepted.
3. Optionally set `SPOKE_T3_PROJECT_ID` to target a project. When it is unset, the thread launches in a scratch destination (`scratch: true`).
4. Publish a snapshot with destination T3 Code, then click **Connect** in Direct send. The first connection uses OAuth (dynamic client registration and PKCE) with a callback on the same origin at `/__spoke/direct/callback` (for example `http://127.0.0.1:5184/__spoke/direct/callback`): Spoke shows an authorization URL, you approve it in the browser, then click **Recheck connection**. No credential is inherited from a coding session, and OAuth tokens live only in the local server's memory, so a restart means connecting again.
5. Confirming send calls `t3_attachment_prepare_upload` with the PNG's name, type and size, POSTs the exact PNG bytes to the returned upload URL (`https` or loopback only; the bearer token is attached only when the upload is same-origin), re-validates the snapshot, then calls `t3_thread_launch` with the title, the brief as the message, `clientRequestId` equal to the snapshot ID, the attachment, `runtimeMode: "approval-required"`, `projectId` or `scratch: true`, and `interactionMode`:
   - **Implement** task → `default` (T3 runs the Implement task: build the scoped work and nothing outside the snapshot);
   - any other task (Plan, Research, Critique, Review, Custom) → `plan` (T3 proposes an approach without implementing).

Connectors that expose tools lazily through `tool_search` / `tool_call` are also supported. An unclear launch acknowledgement is reported as `unknown`. T3's connector allows up to eight attachments and 10 MiB per image.

### Other (generic `receive_handoff`)

Set `SPOKE_MCP_URL` in the service environment (and optionally `SPOKE_MCP_TOKEN` as a bearer token). The destination must expose an MCP tool named `receive_handoff` that accepts:

```json
{ "id": "h_…", "title": "…", "brief": "…", "imageBase64": "…", "mimeType": "image/png" }
```

and returns a JSON payload (structured content or a JSON text block) with `accepted: true`. A tool error is `failed`; a missing explicit `accepted: true` or an unclear acknowledgement is `unknown`. No separate upload step is used.

## Tests

Model / interpreter, inference, speech, handoff-service and MCP, and direct-delivery tests (the service tests start their own ephemeral Vite server, temporary store and mock endpoints):

```bash
npm test
```

Browser UI tests (Playwright, `channel: 'chrome'`, base URL `http://127.0.0.1:5184`). Start the dev server first in another terminal:

```bash
npm run dev -- --port 5184
npm run test:ui
```

## Development tooling

Nexus Auto development agents are independent of runtime inference. Spoke uses the configured server-side provider keys, not a coding session's credentials.
