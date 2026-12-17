import assert from "node:assert/strict";
import test from "node:test";
import { MAX_PARTIAL_CHARS, partialPlan } from "./partialPlan.ts";
import { LOW_CONFIDENCE, emptyInsight, parseStudioPlan } from "./studio.ts";

const fullPlan = JSON.stringify({
  patches: [
    { op: "add", text: "Students upload notes", kind: "action", ref: "n1" },
    { op: "connect", from: "i1", to: "n1", label: "uses" },
  ],
  layout: [
    { id: "n1", x: 340.4, y: 12.6, w: 260, h: 180, color: "#DBEAFE" },
    { id: "i1", x: 10, y: 20 },
  ],
  insight: { summary: "Classroom notes.", decisions: [], questions: [], considerations: [] },
  confidence: 0.9,
});

test("partialPlan previews complete and truncated streamed plans", () => {
  const complete = partialPlan(fullPlan);
  const expected = parseStudioPlan(fullPlan);
  assert.ok(complete);
  assert.deepEqual(complete.patches, expected.patches);
  assert.deepEqual(complete.layout, expected.layout);
  assert.equal(complete.confidence, expected.confidence);

  const onePatch = partialPlan('{"patches":[{"op":"add","text":"Students upload notes","kind":"action","ref":"n1"},');
  assert.ok(onePatch);
  assert.deepEqual(onePatch.patches, expected.patches.slice(0, 1));
  assert.deepEqual(onePatch.layout, []);
  assert.equal(onePatch.confidence, 1);

  const twoPatches = partialPlan('{"patches":[{"op":"add","text":"Students upload notes","kind":"action","ref":"n1"},{"op":"connect","from":"i1","to":"n1","label":"uses"},');
  assert.ok(twoPatches);
  assert.deepEqual(twoPatches.patches, expected.patches);

  const layoutOnly = partialPlan('{"layout":[{"id":"n1","x":340.4,"y":12.6,"w":260,"h":180,"color":"#DBEAFE"},');
  assert.ok(layoutOnly);
  assert.deepEqual(layoutOnly.patches, []);
  assert.equal(layoutOnly.layout.length, 1);
  assert.equal(layoutOnly.layout[0].x, 340);
  assert.equal(layoutOnly.layout[0].color, "#dbeafe");
});

test("partialPlan respects strings, escapes and skips nested fake arrays", () => {
  const tricky =
    '{"patches":[' +
    '{"op":"edit","id":"i1","text":"fake {\\"patches\\":[{\\"op\\":[\\"x\\"]}]} and [brackets] \\\\n \\"quoted\\""},' +
    '{"op":"defer","id":"i9"}';
  const plan = partialPlan(tricky);
  assert.ok(plan);
  assert.deepEqual(plan.patches, [
    { op: "edit", id: "i1", text: 'fake {"patches":[{"op":["x"]}]} and [brackets] \\n "quoted"' },
    { op: "defer", id: "i9" },
  ]);

  const truncatedEscape = partialPlan('{"patches":[{"op":"add","text":"Half \\"');
  assert.equal(truncatedEscape, null);
  const closedEscape = partialPlan('{"patches":[{"op":"add","text":"Done \\"quoted\\""},');
  assert.ok(closedEscape);
  assert.deepEqual(closedEscape.patches, [{ op: "add", text: 'Done "quoted"' }]);

  const truncatedNested = partialPlan('{"layout":[{"id":"n1","visual":{"shape":"card","paths":[[1,2,');
  assert.equal(truncatedNested, null);
  const closedNested = partialPlan('{"layout":[{"id":"n1","visual":{"shape":"card","paths":[[1,2,3,4]]}},');
  assert.ok(closedNested);
  assert.equal(closedNested.layout.length, 1);
  assert.deepEqual(closedNested.layout[0].visual, { shape: "card", paths: [[1, 2, 3, 4]] });
});

test("partialPlan handles confidence conservatively", () => {
  const low = partialPlan(`{"patches":[{"op":"add","text":"A"}],"confidence":${LOW_CONFIDENCE - 0.05},`);
  assert.equal(low, null);
  const lowClosed = partialPlan(`{"patches":[{"op":"add","text":"A"}],"layout":[],"confidence":${LOW_CONFIDENCE - 0.05}}`);
  assert.equal(lowClosed, null);
  const stillStreaming = partialPlan(`{"patches":[{"op":"add","text":"A"}],"confidence":${LOW_CONFIDENCE - 0.05}`);
  assert.ok(stillStreaming);
  assert.equal(stillStreaming.confidence, 1);
  const high = partialPlan('{"patches":[{"op":"add","text":"A"}],"confidence":0.9,');
  assert.ok(high);
  assert.equal(high.confidence, 0.9);
});

test("partialPlan rejects malformed input without throwing", () => {
  assert.equal(partialPlan(""), null);
  assert.equal(partialPlan("   "), null);
  assert.equal(partialPlan("no json here"), null);
  assert.equal(partialPlan("{"), null);
  assert.equal(partialPlan('{"patches":'), null);
  assert.equal(partialPlan('{"patches":['), null);
  assert.equal(partialPlan('{"patches":[]'), null);
  assert.equal(partialPlan('{"patches":"nope'), null);
  assert.equal(partialPlan('{"patches":[{op:'), null);
  assert.equal(partialPlan('{"patches":[{"op":"explode"}]}'), null);
  assert.equal(partialPlan('{"patches":[{"op":"add","text":"ok"},{"op":"explode"}'), null);
  assert.equal(partialPlan('{"insight":{"summary":"partial'), null);
  assert.equal(partialPlan('{"insight":{"summary":"done"},"patches":[{"op":"defer","id":"i1"'), null);
});

test("partialPlan drops invalid placements but keeps valid ones", () => {
  const plan = partialPlan('{"layout":[{"bad":true},{"id":"i1","x":5},');
  assert.ok(plan);
  assert.deepEqual(plan.layout, [{ id: "i1", x: 5 }]);
});

test("partialPlan skips prose and fence prefixes and never carries insight", () => {
  const prefixed = partialPlan('Sure! Here is the plan:\n```json\n{"patches":[{"op":"defer","id":"i1"},');
  assert.ok(prefixed);
  assert.deepEqual(prefixed.patches, [{ op: "defer", id: "i1" }]);
  assert.deepEqual(prefixed.insight, emptyInsight());

  const withInsight = partialPlan('{"patches":[{"op":"defer","id":"i1"}],"insight":{"summary":"s');
  assert.ok(withInsight);
  assert.deepEqual(withInsight.insight, emptyInsight());
});

test("partialPlan bounds input length", () => {
  const content = " ".repeat(MAX_PARTIAL_CHARS) + '{"patches":[{"op":"defer","id":"i1"}]}';
  assert.ok(content.length > MAX_PARTIAL_CHARS);
  assert.equal(partialPlan(content), null);
  const fits = " ".repeat(MAX_PARTIAL_CHARS - 40) + '{"patches":[{"op":"defer","id":"i1"}]}';
  assert.ok(partialPlan(fits));
});

test("partialPlan stays prefix-consistent across a streamed plan", () => {
  const expected = parseStudioPlan(fullPlan);
  let previews = 0;
  for (let cut = 0; cut <= fullPlan.length; cut++) {
    const plan = partialPlan(fullPlan.slice(0, cut));
    if (!plan) continue;
    previews++;
    assert.ok(plan.patches.length <= expected.patches.length);
    assert.deepEqual(plan.patches, expected.patches.slice(0, plan.patches.length));
    assert.ok(plan.layout.length <= expected.layout.length);
    assert.deepEqual(plan.layout, expected.layout.slice(0, plan.layout.length));
  }
  assert.ok(previews > fullPlan.length / 2);
});
