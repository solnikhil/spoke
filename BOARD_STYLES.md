# Spoke: choosing how thoughts appear

Research and pilot proposal. The [interactive example](examples/board-styles.html) uses scripted Vault turns and local fonts, not the production renderer, microphone or a model. It never saves a preference. The delivery channel is hypothetical, not a new Vault requirement.

## Decision

Offer a reversible starting preference for new material. Do not classify the person. Keep one assistant. A builder can prefer outlines, brainstorm out loud, and request a flowchart for one interaction without changing any settings.

The experiment is whether previewing a choice helps builders get a useful board sooner than a good automatic default alone. If the preference helps but first-run choice slows people down, keep the selector on the board and remove it from first run.

## Evidence and limits

| Evidence | Implication to test, not a result about Spoke |
| --- | --- |
| [Hearst and Tory, IEEE VIS 2019](https://people.ischool.berkeley.edu/~hearst/papers/vis2019wouldyoulikeachart.pdf): two studies of conversational data answers found a split in preferences. Roughly 40% preferred no chart. Those favoring charts often wanted extra context. The tasks were comparisons and trends, not brainstorming. | Let people assess an actual example, not an abstract question about how visual they are. Do not infer how many Spoke users will prefer text. |
| [Walny et al., IEEE TVCG 2011, sections 4.2 and 6.1](https://nathaliehenryriche.com/assets/pdfs/contributions/2011-LkGwnXOMwfcC.pdf): 68 of 82 workplace whiteboards combined words and diagrams. The categories overlap. [Studying Visual Evidence from Using Physical Space to Think, ISS 2025](https://doi.org/10.1145/3773068) analyzed 308 publicly shared images and found multiple patterns coexisting. Neither sample is representative of solo founders. | Keep a sketch, a list and a flow on the same board. Do not force a single template or global restyle. |
| [Mangano et al., IEEE TSE, sections 5.2-5.3](https://doi.org/10.1109/TSE.2014.2362924): eight professional software designer pairs worked across complementary sketches and often discussed alternatives without changing the sketch. This was a paired design task. | Update an existing item when corrected. Keep discarded possibilities in history, not as permanent peer nodes. Sometimes the right edit is no edit. |
| [Van der Lugt, 2002](https://doi.org/10.1111/1467-8691.00235): verbal brainstorming produced more ideas, while brainsketching produced more connections to earlier ideas. The techniques differed in process, not just appearance. [Vessey and Galletta, 1991](https://doi.org/10.1287/isre.2.1.63) found benefits from matching representation to task, particularly for symbolic tasks in a graph/table experiment. | Test free exploration and grounded process design separately. Neither study establishes the best default for an AI canvas. |
| [Clinton-Lisell and Litzinger, 2024](https://doi.org/10.3389/fpsyg.2024.1428732): 21 studies, 1,712 participants. Small average benefit of matching instruction, but only 26% of outcome measures showed the relevant crossover for at least two styles. Learning research, not a brainstorming trial. | No personality assessment, type prediction or claim that matching the chosen format improves cognition. |
| [Xu et al., CHI 2025](https://doi.org/10.1145/3706598.3713649): among 47 people using design templates, all-at-once AI support led to more topically diverse results; incremental and no-AI groups revised more and reported higher process confidence. | Keep the assistant's initiative independent of the board style. Choosing a diagram does not authorize AI suggestions. |
| [Findlater and McGrenere, CHI 2004](https://doi.org/10.1145/985692.985704): in a 27-person menu experiment, most preferred the user-controlled option; the static menu was faster than automatic adaptation. [Microsoft's human-AI guidelines](https://www.microsoft.com/en-us/research/blog/guidelines-for-human-ai-interaction-design/) and [Apple's onboarding guidance](https://developer.apple.com/design/human-interface-guidelines/onboarding) favor control, correction and optional learning. | Offer a visible way back to Auto. Never silently change someone's default or move the entire workspace. |

### Product precedents

These are published capabilities, not independent usability findings.

- [Miro](https://help.miro.com/hc/en-us/articles/20164358139794-Create-with-AI) supports distinct formats using board context. Borrow the variety; keep the full catalog out of onboarding.
- [Xmind](https://xmind.com/user-guide/outliner-new) switches between a hierarchy and an outline. Borrow the continuity, not the assumption that arbitrary graphs are trees.
- [Granola](https://docs.granola.ai/help-center/taking-notes/customise-notes-with-templates) has an adaptive default and allows template changes during or after a call. Borrow the timing, but never regenerate across manual edits without a preview.
- [Verlo](https://verlo.in/ai-whiteboard/) and [BUD](https://www.budcanvas.app/) already advertise voice-driven diagramming. Test whether selective visual capture and accurate revisions help users enough to matter beyond voice-to-diagram alone.

## First use

1. Keep the mic, chat, drawing tools and templates immediately available. Add a quiet "Board style: Auto" control to the empty-board Quick start. A template inserts material; a style changes how future material appears. Do not insert a starter board when choosing a style.
2. On request, expand an inline example instead of opening a blocking setup screen. Ask "How should Spoke capture your ideas?" Use identical words, corrections and facts across examples. Allow keyboard selection, screen-reader summaries and reduced motion. Run entirely locally without mic permissions, provider requests or writes to board history.
3. "Use for new boards" sets the local default and applies to the still-empty first board. "Keep Auto" or simply starting a thought exits without requiring a choice. Dismissing the guide suppresses future unsolicited prompts. Existing users can opt in without migrating saved layouts.
4. During work, the board menu changes only future additions on this board. Settings > Canvas controls the device default for new boards. Label those scopes explicitly. Existing material stays where it is. A separate "Restyle selection" command, delivered later, previews any change before applying it in one undoable step.

## Five choices, four renderers

| Choice | What appears first | What must not happen |
| --- | --- | --- |
| Auto | Start sparse. Use a list for an enumeration and a small flow for an explicit process. On an ambiguous continuation, keep the nearby style. | Never oscillate on partial captions or restyle earlier regions automatically. |
| Whiteboard | Borderless phrases, meaningful spacing, emphasis and small editable marks. | A circle is not approval. A cross or underline alone is not a scope change. |
| Outline | Topic heading, editable indented lines and separate open questions. | Indentation does not create sequence, priority or a new dependency. |
| Mind map | A topic with branches for related concepts and sibling alternatives. | A branch does not imply that one idea triggers another. No invented parent for unrelated thoughts. |
| Diagram | Direct arrows for supported ordering, causality or data flow. Isolated concepts are allowed. | Never infer a relationship from speaking order alone. Do not turn a rejected option into a step. |

Use the same wording, commitment status and sources everywhere. Keep requests such as "compare these", "sketch the screen", "put these on sticky notes" and "draw the architecture" available from any style. Do not add a separate first-run choice for every artifact.

### Scope and priority

- "What did we decide?" answers without drawing. Explicit no-edit requests and protected manual work outrank any style.
- "Draw this part as a flow" targets the indicated region for this request only. Without a clear target, clarify rather than rewriting the whole board.
- "Actually, use in-app" updates the referenced item in place even if the default has changed. "Continue here" follows an explicitly selected region. A new topic follows the board preference, then the default copied at board creation. In Auto, use task cues before falling back to loose phrases.
- "Use outlines from now on" changes this board only, with a visible undo. "Make outlines my default for new boards" is the explicit persistent action. Do not treat a mention like "the product needs a diagram editor" as a command.
- "Clean this up" improves spacing within the current representations. No automatic change of format, scope, decision status or authorship.

## Delivery order

**1. Test recognition before engineering the full system.** Use the example with six to eight solo builders. Ask each to predict what appears next and what a preference change would affect. Shuffle option order for research, not in the shipping UI. Try a second scenario with unrelated product ideas and no process so the flow example cannot bias all choices. If people cannot distinguish Mind map from Diagram, revise the examples or keep Mind map as an explicit action.

**2. Ship one vertical slice behind a flag.** Start with Auto, Whiteboard, Outline and Diagram. Add Mind map to the pilot if participants use it for associations distinct from directed flows. Keep the flag off for saved boards by default. No account setup or new external service.

- `Starters.tsx`, `EditorSettings.tsx`, `main.tsx`: use the existing optional guide and validated local prefs. Snapshot the default per new board, with compatible fallbacks for older data. Preserve the current template picker.
- `thinkingModes.ts`, `useStudio.tsx`: leave intent inference independent. Snapshot the style, target and board at utterance submission. A pending request keeps its original scope; cancel stale speculative previews on style changes. No additional model call solely for style.
- `localDraft.ts`, `studio.ts`, local interpreter and streaming updates: pass the same normalized resolution into preview and commit. Compose the affected items after semantic operations, before layout. No separate prompts that reinvent product facts per style. If a form is unsupported locally, preserve the facts as plain text rather than fabricating a graph.
- `model.ts`, `scene.ts`, `Surface.tsx`, `projectFile.ts`: keep semantic IDs, statuses and real edges. Store optional display metadata separately from meaning. Render decorative branches and emphasis from item references, not fake requirements or dependency edges. Keep paint, hit testing, editing, selection, routing, export and undo in agreement. Test save/reopen and older files.
- `model.ts` scope and `Handoff.tsx`: real groups can expand the selected handoff. Do not use them for a purely visual enclosure. A diagram can show a relationship that an outline expresses in words, but the accepted facts, dependencies, exclusions and open questions must be equivalent.

**3. Add restyling only after equivalence tests pass.** Apply to a selection with a side-by-side preview. Preserve IDs, manual marks, fixed handles, links across the selection boundary and frame membership. If a graph cannot be expressed faithfully as a tree, keep cross-links visible or decline that conversion. One undo restores exact positions and status. Never silently infer a new permanent preference from usage.

## Evaluation and release gates

- **Automated:** replay the 22 recorded final turns as text fixtures locally, not as a microphone accuracy test. Use the full Vault script as a separate synthetic fixture. Compare every format against the same expected decisions and constraints. Include negation, price replacement, tentative score, undo, rapid style changes, delayed streams, interruptions and explicit one-off requests. No real session uploads.
- **Hard gates:** no scope drift across styles, no duplicate accepted facts, no approval by decoration, no loss of manual geometry, no stale preview saved, no workspace edits from the sample. Verify with and without network access. Maintain the existing 75 ms production client-side draw budget at phone and desktop widths; report inference separately.
- **Human pilot:** counterbalance three conditions across matched tasks: current behavior, Auto alone, Auto plus optional choice. Use three comparable briefs, each with exploratory, correction and process segments. Rotate briefs and condition order. For an initial 12-18 person pilot, treat results as directional, not proof. Plan a powered follow-up from observed variance.
- **Primary measure:** time from opening the blank board to the first representation the participant says they would keep, including time spent choosing. Also log time from first utterance, unwanted edits per ten turns, missed decisions, switches, and next-day ability to find and explain a decision. Ask what the user would change. Distinguish deliberate switches from repairs. Use the [Creativity Support Index](https://doi.org/10.1145/2617588) for perceived support, not as a substitute for output quality.
- **Decision:** retain first-run choice only if it improves useful capture or reduces repair work versus Auto alone without harming first use, decision correctness or perceived control. If only particular workflows benefit, put the control near those workflows. If neither beats current behavior, do not roll out the new default.
