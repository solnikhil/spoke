# Voice-first thinking canvas

Consolidated design | Nikhil | Fireworks Ultra-fast Buildathon, solo Indie | 2026-12-16

Historical design. The current build supersedes the rules-first architecture described below. The selected AI engine now directs the scene and notebook together and writes scoped briefs. See [README.md](./README.md) for current setup, processing boundaries and storage.

## Product contract

A solo builder can talk continuously, see an editable interpretation develop, correct it in place, and send the conclusion to an AI application. The transcript preserves what was said. The graph represents what is currently meant. An approved snapshot specifies what the next agent should do.

For example, "Teachers assign quizzes. Wait, students upload their own notes. No teachers. Maybe sharing later. Ask for a plan only." should produce a student-led flow, retire assignment-specific assumptions, keep sharing outside the current scope and request a plan without implementation. Neither a retired teacher workflow nor a sharing feature should reappear in the attached implementation board.

### Decisions

- Build with Claude Code through Fireworks Nexus Auto. This is separate from the app's own authenticated inference.
- Integrate a dedicated Nexus API credential in the local service for runtime `auto` requests. Do not embed a key in the distributed app or repurpose the coding CLI's stored credential.
- Use our own **Canvas 2D renderer**, an **HTML overlay for text editing**, and shared geometry for PNG and optional SVG export. No tldraw, SVG scene tree or React component per shape.
- Keep input, drawing and interruption independent of remote processing. Measure time to a correct visual change, not just tokens per second.
- Produce a destination-neutral prompt and board image. Support direct delivery where available and read-only MCP retrieval elsewhere. No external handoff before review and approval.

## 1. Development and application inference

### Claude Code

The local check on December 16 found Nexus CLI 0.12.7 signed in, Claude Code 2.1.347 enabled, provider Fireworks, current main model exactly `auto`, and a fresh access check with no blocked entries. The December 12 expiry is no longer the reported state. No reconfiguration or login was necessary. This verifies configuration, not a billed agent turn or the route of this design conversation.

When building is authorized, start a fresh Claude Code session, verify Nexus Auto in `/model` and confirm the first meaningful development turn in Nexus usage. Record how Nexus contributed to the renderer, interpretation tests and performance work for the submission. Auto can select different providers; do not equate Auto with open-only routing or Claude Code's permission mode.

### Runtime credential and service boundary

The local Node service is the app's Fireworks (and Deepgram) client. Implemented as a server-only key lookup (`providerKey.ts`): `FIREWORKS_API_KEY` / `DEEPGRAM_API_KEY` from the service process environment, or on Windows a DPAPI CurrentUser-encrypted file under `%LOCALAPPDATA%\VoiceThinkingCanvas` written by `setup-provider.ps1` through a masked `Read-Host -AsSecureString` prompt (or `-InputFile`), with `-Replace` to overwrite. A future hosted service would use a server-side secret manager, never a developer's personal key shipped to users.

The key is read into service memory per request and sent as bearer authorization over TLS to `https://api.fireworks.ai/inference/v1/chat/completions` with model `auto` (`SPOKE_FIREWORKS_MODEL` overrides). Keep the key out of browser JavaScript, Vite variables, files in the repo, telemetry, error bodies, MCP tools and exported packages. The browser only sees boolean availability from `/__spoke/providers`. Support replacement and removal. Keep speech credentials and MCP grants independent. Bind the local service to loopback and restrict requests to loopback hosts, same-origin requests and the local request header.

The app must not read Claude Code's stored key, and does not. Runtime Fireworks access with a real key has not yet been verified end to end; automated tests cover request/response handling. On provider error, timeout (25 s) or missing key, Spoke keeps the local result and tells the user it fell back, rather than retrying every utterance. Local editing and the approved export stay available.

Nexus documents programmatic Auto calls, but Nexus and Fireworks Platform have distinct accounts and billing. Do not assume a Nexus subscription grants pinned Ultra-fast models, deployment access or buildathon runtime credits. If the selected plan cannot call a named route, keep Auto or separately authorize a suitable Platform account. Never switch billing sources silently.

### Speed strategy

The key authenticates the app; it does not make a request faster. Start with Nexus Auto and record the actual serving model from the response. Validate structured output, streaming and reasoning controls for the routes actually served. Compare against `accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast` with reasoning disabled if entitled. Consider GLM 5.3 Fast for difficult reconciliation only if it improves accuracy enough to justify the delay. Never require a second model pass for ordinary changes.

Use a stable prefix for instructions, compact operation definitions and a small board checkpoint. Append deltas, selection and the new clause last. Use a per-session `prompt_cache_key` where supported. Send no board screenshot or full transcript on the live path. Compare short schema-constrained JSON with a compact grammar on accuracy and time to first valid operation. Prefer readable JSON unless the measured advantage warrants a custom format. Track cached tokens, server time to first token, end-to-end time and cost per minute. Routing variability and speculative calls can increase tail latency and cost.

## 2. Architecture and ownership

| Component | Owns | Must not block |
| --- | --- | --- |
| React + TypeScript + Vite | Session controls, captions, inspector, approval preview | Pointer and camera updates |
| Custom browser engine | Camera, input, scene, immediate local edits, animation and paint | Speech or network work |
| AudioWorklet and speech worker | Sample capture, conversion, streaming, partial transcripts | Display frames |
| Geometry/export workers | Expensive routing, layout refinement, offscreen PNG encoding | Local editing |
| Node local service (Vite middleware plugins in `vite.config.ts`: snapshot store, Fireworks proxy, Deepgram speech relay, direct send) | WebSocket speech relay, inference requests, snapshot persistence, direct-send receipts | Browser interaction |
| Atomic JSON + PNG file store (outside the project) | Snapshots, receipts | Audio callbacks and rendering |

Use binary PCM and image bytes internally; small typed control events can remain JSON. Transfer large buffers rather than repeatedly copying them. The browser paints optimistic local changes. The service orders transactions and acknowledges durable revisions. Use unique operation IDs to deduplicate reconnects. Restore the latest persisted snapshot plus subsequent committed transactions, not unfinished animation or a hot microphone.

## 3. Speech to board

1. On explicit start, initialize capture, speech connection and service connections concurrently. Buffer the opening audio briefly while connecting. Mute stops transmission; stop releases the microphone. Do not retain raw audio by default. Audio goes to the speech provider; relevant text goes to Fireworks. Local-first does not mean offline inference.
2. Capture mono PCM with AudioWorklet and reusable buffers. Implemented: the browser streams PCM over a loopback WebSocket (`/__spoke/speech`, subprotocol `spoke-pcm-v1`) to the local service, which relays it to Deepgram with the server-side key — Flux (`flux-general-en`) or Nova-3 (interim results, smart formatting, punctuation). No audio is recorded; browser Web Speech remains the default and Deepgram is an explicit opt-in with its own per-session microphone disclosure. Compare Flux and Nova-3 on rapid speech, technical terms and negation. Fireworks deprecated legacy audio inference in June 2026.
3. Display interim captions immediately. Track committed spans, stable pending phrases and a mutable suffix. Start reversible interpretation on useful clauses, not a fixed silence timeout. Flux eager end-of-turn can prepare work; resumed speech retracts invalid guesses. Final turns reconcile earlier spans without duplicating them. Typed inputs use the same semantic operations.
4. Run clear local commands such as undo, fit board or defer a selected card without inference. Distinguish "stop" from "the app needs a stop button." Timestamp selection and deliberate pointing at speech time. Resolve explicit targets, current selection, named concepts and recent focus; ask when conflicting evidence would change the wrong object.
5. Send only the active neighborhood, relevant constraints, recent stable context and new speech to Fireworks. Allow add, revise, connect, disconnect, accept, defer, reject, supersede, group, focus, clarify and no-op. The model proposes meaning, not coordinates, raw drawing instructions or external tool calls.
6. Stream complete, validated operations into a provisional transaction. Check IDs, scope, evidence, revisions and legal transitions. Never apply partial JSON. Commit a coherent thought once supported by stable evidence. A confirmed transcript does not automatically make every idea an accepted decision.
7. Keep one active speculative request and a replaceable newest pending one. Preserve finalized spans in order. Interruptions and corrections preempt speculation; suggestions and brief polish yield first. Tag work with audio span, generation, base revision and affected object versions. Cancel obsolete work and reject stale responses even if cancellation fails. Rebase independent updates only if their dependencies still match.

## 4. Meaning, corrections and history

Maintain three related records: timestamped evidence, a semantic graph and a visual scene. Store stable node IDs, type, label, details, evidence spans, authorship, revision and replacement links. Separate interpretation stability (draft, stable, unclear) from intent (proposed, accepted, deferred, rejected, superseded, open). Distinguish user statements, manually entered content, model inferences and AI suggestions.

Actors, goals, actions, features, constraints, alternatives, decisions, questions and risks connect through typed edges such as performs, requires, produces, constrains, resolves and supersedes. Only show edges that aid understanding. Suggestions are not requirements until accepted.

On "wait", freeze affected provisional work immediately. Resolve the correction against the original focus. Rename in place when identity is unchanged; replace or merge actors when identity changes. Walk affected edges only. Retire invalid assumptions, preserve independent work and flag uncertain consequences rather than inventing replacements. Removing accounts, for example, raises a question about cross-device history; it does not automatically remove saved history. Highlight affected cards and retract invalid edges without moving unrelated content.

Group a thought, its arrows, dependent corrections and layout changes into one undoable transaction with before/after data. Finish a drag as one transaction. Undo cancels a current draft first, otherwise reverses the last meaningful transaction; redo and checkpoint restoration create consistent revisions. Keep historical speech as evidence, not live instructions. Do not include camera motion, interim words or animation frames in undo. Undo cannot recall an externally delivered package.

## 5. Custom whiteboard

### Interaction and geometry

- Store objects in unbounded world coordinates. Transform by camera translation and zoom into a viewport-sized, device-pixel-ratio-aware canvas. Invert the transform for input. Anchor wheel and pinch zoom to the point under the pointer. Support pan, fit board, focus selection, voice focus and optional follow mode. Never fight manual navigation.
- Use Pointer Events and pointer capture with explicit pan, drag, resize, marquee, connect, edit and pinch states. Support shift-selection, keyboard commands, group movement and Escape cancellation. Hit-test a spatial index, then exact geometry in reverse stacking order with a screen-space tolerance for arrows.
- Render cards, actor pills, decision diamonds, notes, constraints, questions, headings and group frames from shared primitives. Keep stable scene IDs, graph references, dimensions, z-order, parent, style, seed and placement ownership. Group bounds wrap children with padding; dragging a group moves its children once. Preserve manual positions, labels and deletions against later automatic updates.
- Cache measured text lines after fonts load. Place a native HTML textarea over the edited card using the camera transform. Preserve selection and IME composition, suppress canvas shortcuts during editing, and recompute dimensions and neighboring geometry only on change. Provide keyboard navigation and an accessible HTML outline because bitmap shapes are not accessible elements.
- Bind arrows to shape IDs and anchors. Score straight or curved paths first, then simple elbows around obstacles. Cache incident edges and reroute only affected connectors. Use the same geometry for rendering, hit testing and export.

### Placement and paint

Anchor new ideas beside related objects. Prefer forward flow for actions, side branches for alternatives and a separate area for deferred items. Measure first, generate nearby candidates and use RBush for collision checks. Reject overlap with cards and pinned placements. Minimize crossings, distance and existing movement; expand outward if necessary. Grow group frames and check neighboring groups. Run expensive cleanup off-thread, apply only current results and reserve global rearrangement for explicit requests.

Keep React out of pointer and frame updates. Paint on demand with `requestAnimationFrame`. Separate stable content from changing sketches and selection when profiling warrants the extra bitmap memory. Cache seeded outlines, text, bounds and paths. Cull offscreen content but include crossing arrows. Simplify distant details. Pan by transforming cached content during interaction if repaint is too expensive, then sharpen at rest.

Draft outlines start faint and draw progressively with a deterministic seed. Reuse the same object as it settles. Aim for 60-130 ms outline reveals and 40-100 ms label replacement, not blocking sequences. Retarget from the current visual position, shorten effects during rapid speech and respect reduced motion. No animation determines whether a transaction is committed.

### Export

Build a clean scene from the exact included graph IDs and visual revision, not a screenshot. Filter before rendering, including child labels and connectors. Compute world bounds including arrowheads, text and padding. Render with the same primitives and font metrics to a worker's OffscreenCanvas, then encode PNG. Fall back to a separate canvas if needed. Generate optional SVG directly from geometry; SVG is not the interactive renderer.

Prepare a preview and a readable delivery PNG after activity slows. Cache by semantic and visual revisions, selected IDs, style and dimensions. Cancel stale exports. Start near 2048-4096 pixels on the long side, check actual bytes and label legibility, and suggest a narrower branch when downscaling would obscure meaning. Inline MCP images may need smaller variants; base64 adds about one third. Preview the actual artifact being shared.

## 6. Destination-neutral handoff

Maintain a working brief incrementally as graph transactions commit. Generate objective, actors, flow, confirmed requirements, constraints, non-goals, rationale and open questions deterministically. Optional Fireworks prose refinement is keyed to the same revision and never required to open review. Exclude drafts, superseded statements and unaccepted suggestions. Explicit rejections can become non-goals, never requirements. Keep deferred work out of current scope. Include raw transcript only by explicit choice.

"Send this" opens review. Resolve the whole board, group or selected branch and disclose required shared dependencies. Choose destination and intent independently: research, critique, plan, implement, review or custom. Bind package ID, revision, scope, destination, intent, brief and PNG together. If any changes before approval, invalidate review and refresh affected artifacts. Do not send a stale image or silently omit one. Save the approved snapshot durably before external delivery.

MCP standardizes tools, resources and prompts, not a universal operation for starting chats. Track connection capabilities, allowed projects, image support, permissions, retry behavior and verified status per destination. Warm authorized connections and cache metadata, but do not upload content before approval.

### Direct push

Implemented in `delivery.ts` as an optional step separate from publishing, for T3 Code and a generic destination only. T3 Code is the first adapter: it uses the external MCP endpoint from T3 Code's Settings → Sharing & access, set as `SPOKE_T3_MCP_URL` for the service, with OAuth (dynamic client registration, PKCE, loopback callback) and tokens held in memory only — never a credential inherited from a coding session. `SPOKE_T3_PROJECT_ID` selects a project; otherwise the launch uses a scratch destination (`scratch: true`). Launches always use `runtimeMode: "approval-required"`; `interactionMode` is `plan` for every task except Implement, which uses `default`. The inspected connector allows up to eight attachments and 10 MiB per image.

After a separate per-send confirmation, revalidate the snapshot, call `t3_attachment_prepare_upload` with PNG metadata, POST the exact bytes to the supplied upload location (`https` or loopback only), then associate the attachment with `t3_thread_launch` using the snapshot ID as `clientRequestId` so an uncertain retry reuses it. Receipts in the handoff store prevent duplicate sends and distinguish `accepted`, `failed` and `unknown`; the returned link is shown when present. Generic destinations use `SPOKE_MCP_URL` (optional `SPOKE_MCP_TOKEN`) and a `receive_handoff` tool taking `{ id, title, brief, imageBase64, mimeType }` and returning `accepted: true`. No live upload or launch has been tested; only mock endpoints in automated tests.

### Retrieval and fallback

Implemented as a read-only stdio MCP server (`mcp.mjs`) exposing `list_handoffs`, `get_handoff` and `get_board_image`; the direct-send client speaks Streamable HTTP to destinations, not to Spoke. Serve only approved, authorized snapshots, never live drafts. Return a text brief and optional PNG image block, or separate image retrieval. Support resources and prompt templates as enhancements. No model call on retrieval. Scope access to authenticated connections, not a guessable package ID. Revocation stops future reads and direct sends, not copies already retrieved.

Validate Cursor first for mixed text/image retrieval, then Claude Code, Codex and VS Code. Host support does not guarantee the selected model sees images. ChatGPT may require a reachable authenticated endpoint or supported tunnel and eligible workspace. Use "Available" until a client requests data, "Retrieved" after retrieval and "Accepted" only on direct acknowledgment. Do not imply an agent started work without evidence. Offer Markdown plus PNG for incompatible hosts. No remote hosting or agent write-back in the first version.

## 7. Speed budgets and validation

These are proposed warm-session targets, not measurements. Report cold starts separately. Timestamp capture, speech result, inference scheduling, first token, first valid operation, layout, visible frame, durable commit, preview and delivery. Correlate clocks across processes. Use annotated speech to measure from the earliest audible evidence of a concept, not the end of a long monologue.

| Interaction | Initial target |
| --- | --- |
| Local input and interruption after recognition | Next frame; under 50 ms |
| Canvas interaction | 60 FPS typical; 120 FPS stretch on capable displays |
| Interim captions | Under 350 ms from relevant audio |
| First correct semantic change | Under 900 ms from identifiable concept |
| Simple correction | Under 500 ms after relevant recognition |
| Handoff preview | Under 150 ms to open; mark any pending artifacts |
| Warm local retrieval | Under 200 ms server preparation, excluding host reasoning |
| Warm direct handoff | Under 1.5 s to destination acceptance where feasible |

Track median and p95, tail stalls, wrong or duplicate changes, rejected features leaking into scope, frame drops and cost per minute. Fast incorrect guesses do not count. More speculation trades quota for responsiveness. Reduce speculative work before dropping final speech. Profile before adopting shared memory, Rust, WASM, native audio, GPU rendering or dedicated regional hosting. Never optimize a few milliseconds of geometry at the expense of a full extra inference round trip.

### Validation order after approval

1. Verify a real Claude Code development turn through Nexus Auto. Separately validate runtime key access, billing, serving model, schema support, Deepgram speech credentials and network latency with real credentials; none of the runtime providers or direct sends have been exercised live yet.
2. Replay the same annotated rapid monologue through Flux and Nova-3; compare Auto and entitled named models on first correct change, negation, interruptions and corrections. Check a 15-minute session for growth in latency.
3. Feed deterministic edits into the custom canvas at 100 and 500 nodes. Drag while drawing, interrupt a transformation, edit text during zoom, restore history and compare exported text and edge bounds. Stress at 1000 nodes before changing renderer technology.
4. Verify that the example at the top produces matching prompt and PNG, including after branch selection and last-second corrections. Test stale responses, cancelled uploads and lost launch acknowledgments.
5. With separate approval for live delivery, prove the same package in one direct T3 planning handoff and one independent MCP retrieval host. Verify the image is actually visible to the model and no private or superseded content is present.

## References

- [Fireworks: Claude Code](https://docs.fireworks.ai/nexus/harnesses/claude-code), [custom APIs and SDKs](https://docs.fireworks.ai/nexus/apis-and-sdks), [account boundaries](https://docs.fireworks.ai/nexus/plans), [Buildathon rules](https://ultra-fast-buildathon.fireworks.ai/rules)
- [Fireworks: serverless modes](https://docs.fireworks.ai/serverless/serverless-modes), [prompt caching](https://docs.fireworks.ai/guides/prompt-caching), [structured output](https://docs.fireworks.ai/structured-responses/structured-response-formatting), [audio deprecation](https://docs.fireworks.ai/updates/changelog)
- [Deepgram Flux events](https://developers.deepgram.com/reference/speech-to-text/listen-flux), [audio framing](https://developers.deepgram.com/docs/flux/nova-3-migration), [latency measurement](https://developers.deepgram.com/docs/measuring-streaming-latency)
- [Pointer Events](https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events), [text measurement](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/measureText), [OffscreenCanvas export](https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas/convertToBlob), [RBush](https://github.com/mourner/rbush)
- [MCP specification](https://modelcontextprotocol.io/specification/2025-11-25), [T3 external clients](https://github.com/pingdotgg/t3code/blob/HEAD/docs/user/outside-agents.md), [Cursor](https://cursor.com/docs/mcp), [Claude Code](https://code.claude.com/docs/en/mcp), [VS Code](https://code.visualstudio.com/blogs/2025/06/12/full-mcp-spec-support/), [ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
