import assert from "node:assert/strict";
import test from "node:test";
import { turnGuidance } from "./turnContext.ts";
import type { StudioRequest } from "./studio.ts";
import type { Board, Item } from "./model.ts";

const item = (id: string, text: string, status = "accepted"): Item => ({
  id,
  text,
  x: 0,
  y: 0,
  w: 220,
  h: 96,
  color: "#dbeafe",
  kind: "feature",
  status,
});

function request(overrides: Partial<StudioRequest> = {}): StudioRequest {
  return {
    board: { items: [item("i1", "Alpha"), item("i2", "Beta")], edges: [] },
    selected: [],
    text: "",
    context: [],
    engine: "nexus",
    preview: false,
    ...overrides,
  };
}

const lines = (value: string): string[] => value.split("\n");
const bullets = (value: string): string[] => lines(value).slice(1);

test("turn guidance stays silent without speech and stays provisional during preview", () => {
  assert.equal(turnGuidance(request()), "");
  assert.equal(turnGuidance(request({ text: "   ", context: ["User: Maybe we could add export."] })), "");

  const preview = turnGuidance(request({ text: "We will definitely use the second option.", preview: true }));
  assert.equal(bullets(preview).length, 1);
  assert.match(preview, /Partial speech/);
  assert.match(preview, /provisional/);
  assert.doesNotMatch(preview, /Explicit commitment|Confirmation|Deliberative/);
});

test("turn guidance distinguishes corrections from additive pivots and short follow-ons", () => {
  const correction = turnGuidance(request({ text: "Actually, replace the current direction with the other one instead." }));
  assert.match(correction, /^TURN GUIDANCE/);
  assert.match(correction, /Conversational pivot/);
  assert.match(correction, /corrects or replaces/);
  assert.match(correction, /unaffected content/);
  assert.doesNotMatch(correction, /new or adjacent thread/);

  const additive = turnGuidance(request({ text: "Also, add reporting to the project." }));
  assert.match(additive, /new or adjacent thread/);
  assert.match(additive, /Keep earlier decisions and existing nodes intact/);
  assert.doesNotMatch(additive, /corrects or replaces/);

  const followOn = turnGuidance(
    request({ text: "But make it simpler", context: ["User: Draft the onboarding flow.", "Spoke: A draft flow exists."] }),
  );
  assert.match(followOn, /Short follow-on/);
  assert.match(followOn, /elided subject, verb and target/);
  assert.doesNotMatch(followOn, /Conversational pivot/);
});

test("turn guidance separates tentative, explicit and mixed commitments", () => {
  const tentative = turnGuidance(request({ text: "Maybe we could add export later." }));
  assert.match(tentative, /Tentative stance/);
  assert.match(tentative, /open options, not settled decisions/);
  assert.match(tentative, /do not promote existing proposals/);
  assert.doesNotMatch(tentative, /Explicit commitment|Mixed stance/);

  const explicit = turnGuidance(request({ text: "We will definitely use the second approach." }));
  assert.match(explicit, /Explicit commitment/);
  assert.match(explicit, /Treat only that point as settled/);
  assert.doesNotMatch(explicit, /Tentative stance|Mixed stance/);

  const mixed = turnGuidance(request({ text: "We must launch on Friday, but maybe keep the banner optional." }));
  assert.match(mixed, /Mixed stance/);
  assert.match(mixed, /Classify clause by clause/);
  assert.doesNotMatch(mixed, /Tentative stance|Explicit commitment/);
});

test("turn guidance handles confirmations, deferrals and declines against prior options", () => {
  const context = ["User: Maybe we could add export, or perhaps a report.", "Spoke: Export and a report are open options."];
  const confirmed = turnGuidance(request({ text: "Yes, go ahead.", context }));
  assert.match(confirmed, /Confirmation/);
  assert.match(confirmed, /Settle only the option it points to/);
  assert.doesNotMatch(confirmed, /Tentative stance|Explicit commitment/);

  const proposed = turnGuidance(
    request({
      text: "Go with the first one.",
      board: { items: [item("i1", "Alpha", "proposed"), item("i2", "Beta", "proposed")], edges: [] },
      selected: ["i1", "i2"],
    }),
  );
  assert.match(proposed, /Confirmation/);
  assert.doesNotMatch(proposed, /Tentative stance|Explicit commitment/);

  const qualified = turnGuidance(request({ text: "Yes, but make the scope smaller.", context }));
  assert.doesNotMatch(qualified, /Confirmation/);

  const deferred = turnGuidance(request({ text: "Not now, later.", context }));
  assert.match(deferred, /Deferred proposal/);
  assert.match(deferred, /rather than rejecting or accepting/);
  assert.doesNotMatch(deferred, /Declined proposal|Confirmation/);

  const declined = turnGuidance(request({ text: "No, drop that.", context }));
  assert.match(declined, /Declined proposal/);
  assert.match(declined, /not accepted or merely deferred/);
  assert.doesNotMatch(declined, /Deferred proposal|Confirmation/);
});

test("turn guidance classifies requests, information questions and open questions", () => {
  const polite = turnGuidance(request({ text: "Can you maybe add a compact summary?" }));
  assert.match(polite, /Request in question form/);
  assert.match(polite, /Carry out the requested change/);
  assert.doesNotMatch(polite, /Tentative stance|Information question|Deliberative|Ambiguous question/);

  const collective = turnGuidance(request({ text: "Could we add export to the board?" }));
  assert.match(collective, /Request in question form/);
  assert.doesNotMatch(collective, /Information question/);

  const info = turnGuidance(request({ text: "Why does this board have two separate areas?" }));
  assert.match(info, /Information question/);
  assert.match(info, /leave the board unchanged/);
  assert.doesNotMatch(info, /Deliberative|Ambiguous question/);

  const deliberative = turnGuidance(request({ text: "Should we add export?" }));
  assert.match(deliberative, /Deliberative question/);
  assert.match(deliberative, /rather than choosing one/);
  assert.doesNotMatch(deliberative, /Information question|Ambiguous question|Tentative stance/);

  const ambiguous = turnGuidance(request({ text: "How should export work for teams or individuals?" }));
  assert.match(ambiguous, /Ambiguous question/);
  assert.match(ambiguous, /more than one plausible reading or target/);
  assert.doesNotMatch(ambiguous, /Deliberative|Information question/);

  const both = turnGuidance(request({ text: "Should we use one shared area or separate areas?" }));
  assert.match(both, /Open and ambiguous question/);
  assert.match(both, /Do not settle or edit/);
  assert.doesNotMatch(both, /Deliberative question:|Ambiguous question:|Information question/);
});

test("turn guidance binds references to selection scope and flags missing referents", () => {
  const single = turnGuidance(request({ selected: ["i1"], text: "Make it blue." }));
  assert.match(single, /single selected item/);
  assert.match(single, /answer about it without editing/);

  const plural = turnGuidance(request({ selected: ["i1", "i2"], text: "Connect these." }));
  assert.match(plural, /points collectively at the current selection/);
  assert.match(plural, /selected items as a set/);
  assert.doesNotMatch(plural, /one item while several are selected/);

  const singularAmongMany = turnGuidance(request({ selected: ["i1", "i2"], text: "Rename the first one." }));
  assert.match(singularAmongMany, /one item while several are selected/);
  assert.match(singularAmongMany, /instead of editing every selected item or guessing/);
  assert.doesNotMatch(singularAmongMany, /points collectively/);

  const mixed = turnGuidance(request({ selected: ["i1", "i2"], text: "Connect these to it." }));
  assert.match(mixed, /distinguishes plural and singular targets/);
  assert.match(mixed, /Map each reference to its own selected item or group/);
  assert.doesNotMatch(mixed, /points collectively|one item while several/);

  const missing = turnGuidance(request({ text: "Remove it." }));
  assert.match(missing, /Missing referent/);
  assert.match(missing, /nothing is selected/);
  assert.match(missing, /instead of guessing/);

  const noReference = turnGuidance(request({ text: "Add reporting." }));
  assert.equal(noReference, "");
});

test("turn guidance never interpolates speech, transcript, board labels or ids", () => {
  const board: Board = {
    items: [item("SENTINEL_ID_731", "SENTINEL_ITEM_842", "proposed"), item("i2", "Other item")],
    edges: [],
  };
  const req = request({
    board,
    selected: ["SENTINEL_ID_731"],
    text: "Actually, maybe change SENTINEL_SPEECH_953 to the other option, or keep it?",
    context: ["User: SENTINEL_CONTEXT_164", "Spoke: SENTINEL_SUMMARY_275"],
  });
  const snapshot = JSON.stringify(req);
  const guidance = turnGuidance(req);

  assert.notEqual(guidance, "");
  for (const secret of ["SENTINEL_ID_731", "SENTINEL_ITEM_842", "SENTINEL_SPEECH_953", "SENTINEL_CONTEXT_164", "SENTINEL_SUMMARY_275"]) {
    assert.equal(guidance.includes(secret), false, secret);
  }
  assert.equal(JSON.stringify(req), snapshot);
  assert.equal(turnGuidance(req), guidance);
});

test("turn guidance stays concise and avoids product-specific examples", () => {
  const samples = [
    request({ text: "Actually, maybe change the first area to the other option, or keep it?", selected: ["i1", "i2"] }),
    request({ text: "We must definitely keep one shared area, but maybe add separate areas later for teams or individuals.", selected: ["i1", "i2"] }),
    request({ text: "Can you add export?" }),
  ];
  for (const sample of samples) {
    const guidance = turnGuidance(sample);
    assert.ok(guidance.length <= 1500, `length ${guidance.length}`);
    assert.ok(bullets(guidance).length <= 5, `bullets ${bullets(guidance).length}`);
    for (const example of ["checkout", "sign-up", "signup", "database", "payment", "teacher", "student"]) {
      assert.equal(guidance.toLowerCase().includes(example), false, example);
    }
  }
});
