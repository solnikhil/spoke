# Spoke demo script (about 3 minutes)

Before recording:
- Start the server: `npm run dev -- --port 5184`. Open http://127.0.0.1:5184 in a fresh browser profile so the board is empty.
- Choose the microphone and a speech provider in Settings, and pick Nexus as the engine.
- If you'll show the agent reading the handoff, register Spoke's MCP server in the agent first. The handoff dialog has copyable steps for each destination.
- Record at 1440 px wide with the system cursor visible. Speak naturally; the point of the demo is that you never type.

## 0:00 – 0:20 · The problem

Say to camera: "When I brainstorm out loud, the ideas end up scattered across voice memos, sticky notes and a chat window. Then I have to rewrite all of it into a prompt for a coding agent. Spoke turns talking into a board, and the board into an agent brief."

## 0:20 – 1:20 · Think out loud

Click the mic and say these lines, pausing about a second after each:

1. "So I want to build a lost and found for music festivals."
2. "When a volunteer logs an item. Take a photo, then pick a category, then tag where it was found."
3. "And then it gets a shelf number."
4. "Wait, actually put a quick check for ID cards before the shelf number."
5. "Matches show up as blurred photo cards with a claim button."
6. "You have to describe one detail that is not visible in the photo before you can claim."

Point out while it happens:
- Each turn's server round trip was about 1.5 s in saved runs. That excludes speech finalisation and drawing on the canvas; end-to-end speech-to-paint time has not been measured. Nexus Auto picks the model each turn (saved benchmark turns ran on deepseek-v4p1-flash-1214-ultrafast, with one routed to glm-5p3).
- The steps chain into a flow on their own.
- "Put X before Y" re-links the flow instead of adding a duplicate.
- The claim rule is drawn as a constraint, not an ordinary note.

## 1:20 – 1:50 · Change your mind

7. "What about paying volunteers per item returned?"
8. "Nah, forget it, that creates weird incentives."
9. "Why did we drop the volunteer payments?"

Point out:
- The rejected idea leaves the canvas but stays in the outline.
- The recall answer quotes your own reason and doesn't touch the board.

## 1:50 – 2:10 · Organize by voice

10. "Group all the privacy stuff together."

Point out the named group label. Open **Activity > Outline** to show the group and the original words behind each card.

> Risk: this exact grouping previously benefited from benchmark-specific prompt wording that has been removed. The two privacy cards (blurred photos, describe a hidden detail before claiming) are still the intended members, but the model may now group only one of them or pull in the ID-routing card or the 60-day retention rule. Rehearse this line on the current build before recording. If the group is wrong or empty, select the two privacy cards and say "group these" instead.

## 2:10 – 2:50 · Hand off

11. "Send the logging flow and the privacy stuff to Claude Code."

Point out:
- The review opens already scoped to those cards, with Claude Code selected. (The recognizer often hears "cloud code"; Spoke maps that to Claude Code.)
- Nexus writes the brief, and the PNG matches the scope exactly.
- Cloud composition shares scoped content with the chosen model. **Approve** and **Publish snapshot** make the local handoff available to connected MCP clients.

If an agent is connected (for example Claude Code with Spoke's MCP server registered), switch to it and ask it to list Spoke handoffs and plan the top one. Switch back, click **Agent progress**, and show its report labeled "claims, not verification". Then click **Mark verified** on one card.

## 2:50 – 3:00 · Close

Explain the build in your own voice. “I used Claude Code with Nexus Auto to build and test spoken corrections. My favorite feature about Fireworks Nexus is its speed. When I added the ID check, I could see the flow change while I was still thinking through the next step.”

## If something goes wrong on camera

- If a card lands wrong, say "Actually …" and it is edited in place. That's worth showing anyway.
- If a grouping finds nothing, Spoke now says why. Select the cards and say "group these".
- If the brief is slow, the dialog shows "Composing the Nexus brief…". Choose **Local** to build the brief without Nexus.
