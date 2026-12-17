import assert from "node:assert/strict";
import test from "node:test";
import { STATUSES } from "./inference.ts";
import { STUDIO_SYSTEM, VISUAL_SHAPES } from "./studio.ts";
import type { StudioRequest } from "./studio.ts";
import { visualGuidance } from "./visualPlanning.ts";

const request = (text: string, extra: Partial<StudioRequest> = {}): StudioRequest => ({
  board: { items: [], edges: [] },
  selected: [],
  text,
  context: [],
  engine: "nexus",
  preview: false,
  ...extra,
});

const sections = (guidance: string): string[] =>
  guidance
    .split("\n")
    .filter((line) => line.length > 0 && !line.startsWith("- ") && !line.startsWith("VISUAL PLANNING"))
    .filter((line) => !line.startsWith("Turn budget"));

test("returns no guidance unless the user explicitly asks for a visual plan", () => {
  for (const text of [
    "",
    "   ",
    "undo",
    "what is missing?",
    "the wireframe looks good",
    "we discussed the user flow yesterday",
    "the data model is messy",
    "the information architecture is a mess",
    "what is the schema for orders?",
    "is the api schema valid?",
    "the schema is broken",
    "we compared it to last year's numbers",
    "compared to last week the numbers are up",
    "i'm going with the flow",
    "this workflow is slow",
    "make the text flow better",
    "cash flow was tight this quarter so plan the budget",
    "the checkout flow is broken",
    "interior architecture updates are out of scope",
    "no thanks",
  ]) {
    assert.equal(visualGuidance(request(text)), "", JSON.stringify(text));
  }
});

test("wireframe requests produce wireframe-only guidance", () => {
  for (const text of [
    "wireframe the checkout screen",
    "can you sketch a wireframe for the onboarding?",
    "please draw wireframes for the dashboard",
    "i'd like a wireframe of the settings page",
  ]) {
    const guidance = visualGuidance(request(text));
    assert.equal(guidance.startsWith("VISUAL PLANNING"), true, text);
    assert.equal(guidance.includes("WIREFRAME:"), true, text);
    for (const token of ["screen", "connect", "accepted", "proposed", "insight.considerations"]) {
      assert.equal(guidance.includes(token), true, `${text}: ${token}`);
    }
    for (const other of ["USER FLOW:", "SYSTEM ARCHITECTURE:", "SCHEMA:", "COMPARISON:"]) {
      assert.equal(guidance.includes(other), false, `${text}: ${other}`);
    }
  }
});

test("user flow requests produce user-flow guidance, not data flow", () => {
  for (const text of [
    "draw the checkout flow",
    "sketch the user flow for sign up",
    "flowchart the onboarding",
    "map a new flow for booking",
    "show the sign-up flow and the recovery flow",
  ]) {
    const guidance = visualGuidance(request(text));
    assert.equal(guidance.includes("USER FLOW:"), true, text);
    for (const token of ["person", "decision", "condition labels", "open"]) {
      assert.equal(guidance.includes(token), true, `${text}: ${token}`);
    }
    assert.equal(guidance.includes("WIREFRAME:"), false, text);
    assert.equal(guidance.includes("SCHEMA:"), false, text);
    assert.equal(guidance.includes("COMPARISON:"), false, text);
    assert.equal(guidance.includes("SYSTEM ARCHITECTURE:"), false, text);
  }
  assert.equal(visualGuidance(request("make sure data flows to the store")), "");
  const dataFlow = visualGuidance(request("diagram the data flow"));
  assert.equal(dataFlow.includes("SYSTEM ARCHITECTURE:"), true);
  assert.equal(dataFlow.includes("USER FLOW:"), false);
});

test("architecture requests produce architecture guidance", () => {
  for (const text of [
    "draw the system architecture",
    "sketch a high-level architecture for the app",
    "show me the architecture",
    "design the backend architecture for payments",
    "draw a component diagram of the services",
  ]) {
    const guidance = visualGuidance(request(text));
    assert.equal(guidance.includes("SYSTEM ARCHITECTURE:"), true, text);
    for (const token of ["terminal", "database", "person", "connect", "proposed"]) {
      assert.equal(guidance.includes(token), true, `${text}: ${token}`);
    }
    assert.equal(guidance.includes("USER FLOW:"), false, text);
  }
  assert.equal(visualGuidance(request("draw the information architecture")), "");
});

test("schema requests produce schema guidance", () => {
  for (const text of [
    "diagram the schema",
    "define the database schema for orders",
    "make an ER diagram for tickets",
    "show me the data model",
    "schema the orders",
  ]) {
    const guidance = visualGuidance(request(text));
    assert.equal(guidance.includes("SCHEMA:"), true, text);
    for (const token of ["database", "connect", "has many", "12 lines", "proposed"]) {
      assert.equal(guidance.includes(token), true, `${text}: ${token}`);
    }
    assert.equal(guidance.includes("WIREFRAME:"), false, text);
    assert.equal(guidance.includes("SYSTEM ARCHITECTURE:"), false, text);
  }
});

test("comparison requests produce comparison guidance", () => {
  for (const text of [
    "compare Stripe and Adyen",
    "make a comparison table of Notion vs. Coda",
    "list the pros and cons of the three options",
    "show the options side by side",
    "build a decision matrix for the pricing tiers",
    "show the difference between the two plans",
    "let's compare the two onboarding ideas",
  ]) {
    const guidance = visualGuidance(request(text));
    assert.equal(guidance.includes("COMPARISON:"), true, text);
    for (const token of ["table", " | ", "unknown", "proposed"]) {
      assert.equal(guidance.includes(token), true, `${text}: ${token}`);
    }
    assert.equal(guidance.includes("WIREFRAME:"), false, text);
    assert.equal(guidance.includes("SCHEMA:"), false, text);
  }
});

test("several explicit requests combine sections in a fixed order", () => {
  const guidance = visualGuidance(request("wireframe the checkout and draw the user flow for it"));
  assert.equal(guidance.includes("asked for: wireframe, user flow"), true);
  assert.equal(guidance.indexOf("USER FLOW:") > guidance.indexOf("WIREFRAME:"), true);
  const headings = sections(guidance);
  assert.deepEqual(headings, ["WIREFRAME:", "USER FLOW:"]);
  const both = visualGuidance(request("design the architecture and the schema"));
  assert.deepEqual(sections(both), ["SYSTEM ARCHITECTURE:", "SCHEMA:"]);
});

test("negated and cancelled requests are ignored per clause", () => {
  assert.equal(visualGuidance(request("don't draw a wireframe yet")), "");
  assert.equal(visualGuidance(request("we don't need the user flow")), "");
  assert.equal(visualGuidance(request("skip the schema, just draw the user flow")).includes("SCHEMA:"), false);
  const swapped = visualGuidance(request("no user flow for now, just sketch the wireframe"));
  assert.equal(swapped.includes("USER FLOW:"), false);
  assert.equal(swapped.includes("WIREFRAME:"), true);
  const reminded = visualGuidance(request("don't forget to sketch the wireframe"));
  assert.equal(reminded.includes("WIREFRAME:"), true);
  assert.equal(visualGuidance(request("instead of a wireframe, draw the schema")).includes("WIREFRAME:"), false);
});

test("guidance never echoes raw speech, transcript or board content", () => {
  const speech = "sketch a wireframe for the TotallySecret Zebra 7731 project";
  const context = ["Earlier we said HushHushProjectName is the focus"];
  const board = {
    items: [{ id: "i1", text: "ConfidentialAcmeRoadmap", x: 0, y: 0, w: 200, h: 100, color: "#dbeafe", kind: "goal", status: "accepted" }],
    edges: [],
  };
  const guidance = visualGuidance(request(speech, { context, board: board as StudioRequest["board"] }));
  const lowered = guidance.toLowerCase();
  assert.equal(guidance.includes("WIREFRAME:"), true);
  for (const secret of ["totallysecret", "zebra", "7731", "hushhush", "confidentialacmeroadmap", "i1"]) {
    assert.equal(lowered.includes(secret), false, secret);
  }
});

test("guidance only names shapes, fields, ops and statuses that already exist", () => {
  const guidance = [
    visualGuidance(request("wireframe the checkout")),
    visualGuidance(request("draw the user flow")),
    visualGuidance(request("sketch the system architecture")),
    visualGuidance(request("diagram the schema")),
    visualGuidance(request("compare Stripe and Adyen")),
    visualGuidance(request("wireframe the checkout, draw the user flow, design the architecture, define the schema and compare Stripe and Adyen")),
  ].join("\n");
  const backticked = new Set<string>();
  for (const match of guidance.matchAll(/`([a-z]+)`/g)) backticked.add(match[1]!);
  const allowed = new Set<string>([
    ...VISUAL_SHAPES,
    "connect",
    "label",
    "lines",
    "question",
    "feature",
    "action",
    "x",
    "y",
    "w",
    "h",
  ]);
  for (const token of backticked) {
    assert.equal(allowed.has(token), true, token);
  }
  for (const status of ["accepted", "proposed", "open", "deferred", "rejected"]) {
    if (guidance.includes(status)) assert.equal((STATUSES as readonly string[]).includes(status), true, status);
  }
  for (const absent of ["startPort", "endPort", "arrow", "swimlane", "z-index", "group:", "paths", "sketch shape"]) {
    assert.equal(guidance.includes(absent), false, absent);
  }
});

test("guidance refines the studio system prompt without duplicating its rules", () => {
  const guidance = visualGuidance(request("wireframe the checkout"));
  const appended = `${STUDIO_SYSTEM}\n${guidance}`;
  assert.equal(appended.includes("VISUAL PLANNING"), true);
  for (const existing of [
    "60-80px gaps",
    "x grows downstream",
    "#dbeafe",
    "unique ref",
    "up to 16 strokes",
    "up to 12 short lines",
    "Never hallucinate",
    "Kinds: actor",
    "At most 24 patches",
    "WORKED EXAMPLE",
  ]) {
    assert.equal(guidance.includes(existing), false, existing);
  }
  for (const shared of ["24 patches max", "insight.considerations"]) {
    assert.equal(guidance.includes(shared), true, shared);
  }
});

test("guidance depends only on the spoken text, not engine, preview, board or history", () => {
  const text = "sketch the user flow for onboarding";
  const baseline = visualGuidance(request(text));
  assert.equal(
    visualGuidance(request(text, { engine: "gemini", preview: true, selected: ["i9"], context: ["wireframe the login"] })),
    baseline,
  );
  const busy: StudioRequest = {
    ...request(text),
    board: {
      items: [
        { id: "a1", text: "Onboarding step", x: 0, y: 0, w: 220, h: 96, color: "#dbeafe", kind: "action", status: "accepted" },
      ],
      edges: [{ id: "e1", from: "a1", to: "a1", label: "then" }],
    },
  };
  assert.equal(visualGuidance(busy), baseline);
  assert.equal(visualGuidance(request(text)), baseline);
});

test("single-intent guidance stays concise and deterministic", () => {
  const first = visualGuidance(request("wireframe the checkout"));
  const second = visualGuidance(request("wireframe the checkout"));
  assert.equal(first, second);
  assert.equal(first.length < 1700, true, `${first.length} chars`);
  assert.equal(first.split("\n").length <= 14, true);
  for (const line of first.split("\n")) {
    if (!line.trim() || line.endsWith(":")) continue;
    assert.equal(line.startsWith("- ") || line.startsWith("VISUAL PLANNING") || line.startsWith("Turn budget"), true, line);
  }
  const combined = visualGuidance(request("wireframe the checkout, draw the user flow, design the architecture, define the schema and compare Stripe and Adyen"));
  assert.equal(combined.length < 6000, true, `${combined.length} chars`);
});
