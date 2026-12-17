import assert from "node:assert/strict";
import test from "node:test";
import benchmark from "./benchmarkVisual.ts";
import type { Benchmark } from "./benchmarkTypes.ts";
import type { StudioResult } from "./studio.ts";
import { visualGuidance } from "./visualPlanning.ts";

type Item = StudioResult["board"]["items"][number];
type Edge = StudioResult["board"]["edges"][number];
type Visual = NonNullable<Item["visual"]>;

const item = (id: string, text: string, x: number, y: number, w: number, h: number, visual?: Visual, status = "accepted"): Item => ({
  id,
  text,
  x,
  y,
  w,
  h,
  color: "#dbeafe",
  kind: "action",
  status,
  ...(visual ? { visual } : {}),
});

const edge = (id: string, from: string, to: string, label: string, extra: Partial<Edge> = {}): Edge => ({ id, from, to, label, ...extra });
const result = (items: Item[], edges: Edge[]): StudioResult => ({
  board: { items, edges },
  insight: { summary: "Checkout sketched as screens and services.", decisions: [], questions: [], considerations: [] },
  model: "offline",
});

const flowItems = (): Item[] => [
  item("s1", "Cart", 0, 0, 260, 200, { shape: "screen", icon: "shopping-cart", lines: ["Cart items", "Subtotal", "Checkout"] }),
  item("s2", "Sign in", 340, 0, 260, 200, { shape: "screen", icon: "user", lines: ["Email", "Password", "Sign in"] }),
  item("s3", "Payment", 680, 0, 260, 200, { shape: "screen", icon: "credit-card", lines: ["Card number", "Expiry", "Pay now"] }),
  item("s4", "Confirmation", 1020, 0, 260, 200, { shape: "screen", icon: "check", lines: ["Order number", "Receipt", "Continue shopping"] }),
];

const flowEdges = (): Edge[] => [
  edge("e1", "s1", "s2", "taps Checkout"),
  edge("e2", "s2", "s3", "signs in"),
  edge("e3", "s3", "s4", "pays"),
];

const archItems = (): Item[] => [
  item("a1", "Shopper", 0, 340, 220, 140, { shape: "person", icon: "user", lines: ["Pays by card"] }),
  item("a2", "Web app", 300, 340, 240, 160, { shape: "terminal", icon: "monitor", lines: ["Checkout UI", "Calls payments API"] }),
  item("a3", "Payments API", 620, 340, 240, 160, { shape: "terminal", icon: "server", lines: ["POST /pay", "Validates card"] }),
  item("a4", "Order database", 940, 340, 240, 160, { shape: "database", icon: "database", lines: ["orders", "payments"] }),
];

const archEdges = (): Edge[] => [
  edge("e4", "a1", "a2", "opens checkout"),
  edge("e5", "a2", "a3", "POST /pay"),
  edge("e6", "a3", "a4", "writes order"),
];

const good = (): StudioResult[] => [
  result(flowItems(), flowEdges()),
  result([...flowItems(), ...archItems()], [...flowEdges(), ...archEdges()]),
];

const ALL_GOOD = {
  results: true,
  editableVisuals: true,
  legibleGeometry: true,
  connections: true,
  noOverlap: true,
  turn1ScreenFlow: true,
  turn2Architecture: true,
};

const only = (key: string): Record<string, boolean> => ({ ...ALL_GOOD, [key]: false });

const at = (results: StudioResult[], turn: number, id: string): Item => results[turn].board.items.find((entry) => entry.id === id)!;

test("visual benchmark declares two synthetic product turns for screen flow and architecture", () => {
  const fixture: Benchmark = benchmark;
  assert.equal(fixture.id, "visual");
  assert.equal(fixture.turns.length, 2);
  for (const turn of fixture.turns) {
    assert.ok(turn.trim().length > 0);
    assert.ok(turn.length <= 140);
  }
  assert.equal(new Set(fixture.turns).size, 2);
  assert.notEqual(fixture.turns[0], fixture.turns[1]);
  const request = (text: string) => ({ board: { items: [], edges: [] }, selected: [], text, context: [], engine: "nexus" as const, preview: false });
  const flow = visualGuidance(request(fixture.turns[0]));
  const system = visualGuidance(request(fixture.turns[1]));
  assert.ok(flow.startsWith("VISUAL PLANNING"));
  assert.ok(flow.includes("WIREFRAME:"));
  assert.ok(system.startsWith("VISUAL PLANNING"));
  assert.ok(system.includes("SYSTEM ARCHITECTURE:"));
});

test("assess passes a good cumulative screen flow and architecture fixture without mutating it", () => {
  const results = good();
  const snapshot = structuredClone(results);
  assert.deepEqual(benchmark.assess(results), ALL_GOOD);
  assert.deepEqual(results, snapshot);
  assert.deepEqual(benchmark.assess(results), ALL_GOOD);
});

test("assess accepts explicit valid ports and rejects only unknown port names", () => {
  const ported = good();
  ported[0].board.edges[0].startPort = "right";
  ported[0].board.edges[0].endPort = "left";
  ported[1].board.edges[0].startPort = "right";
  ported[1].board.edges[0].endPort = "left";
  assert.deepEqual(benchmark.assess(ported), ALL_GOOD);
  ported[0].board.edges[0].startPort = "middle" as never;
  assert.deepEqual(benchmark.assess(ported), only("connections"));
});

test("assess requires exactly two well-formed completed results", () => {
  const [first, second] = good();
  assert.deepEqual(benchmark.assess([first]), { ...ALL_GOOD, results: false, turn2Architecture: false });
  assert.equal(benchmark.assess([first, second, structuredClone(second)]).results, false);
  assert.deepEqual(benchmark.assess([] as StudioResult[]), {
    results: false,
    editableVisuals: false,
    legibleGeometry: false,
    connections: false,
    noOverlap: false,
    turn1ScreenFlow: false,
    turn2Architecture: false,
  });
  assert.deepEqual(benchmark.assess(null as never), benchmark.assess([] as StudioResult[]));
  const broken = { board: { items: [{ id: "x" }] }, insight: {}, model: "fixture" } as unknown as StudioResult;
  assert.deepEqual(benchmark.assess([first, broken]), {
    results: false,
    editableVisuals: false,
    legibleGeometry: false,
    connections: false,
    noOverlap: false,
    turn1ScreenFlow: true,
    turn2Architecture: false,
  });
  const blankText = good();
  at(blankText, 1, "a2").text = "   ";
  assert.equal(benchmark.assess(blankText).results, false);
  const noModel = good();
  noModel[0] = { ...noModel[0], model: "" };
  assert.equal(benchmark.assess(noModel).results, false);
});

test("editableVisuals fails when any live node lacks a valid structured visual", () => {
  const missing = good();
  delete at(missing, 1, "s3").visual;
  assert.equal(benchmark.assess(missing).editableVisuals, false);
  assert.equal(benchmark.assess(missing).turn1ScreenFlow, true);
  assert.equal(benchmark.assess(missing).turn2Architecture, true);

  const badShape = good();
  at(badShape, 0, "s2").visual!.shape = "hexagon" as never;
  assert.equal(benchmark.assess(badShape).editableVisuals, false);

  const emptyLines = good();
  at(emptyLines, 1, "s2").visual!.lines = [];
  assert.equal(benchmark.assess(emptyLines).editableVisuals, false);

  const bareSketch = good();
  at(bareSketch, 1, "a1").visual = { shape: "sketch" };
  assert.equal(benchmark.assess(bareSketch).editableVisuals, false);

  const escaped = good();
  at(escaped, 1, "a1").visual = { shape: "sketch", paths: [[0, 0, 101, 50]] };
  assert.deepEqual(benchmark.assess(escaped), only("editableVisuals"));

  const badIcon = good();
  at(badIcon, 1, "s1").visual!.icon = "Credit Card";
  assert.deepEqual(benchmark.assess(badIcon), only("editableVisuals"));

  const raster = good();
  at(raster, 1, "a1").imageId = "img-1";
  assert.deepEqual(benchmark.assess(raster), only("editableVisuals"));

  const longLine = good();
  at(longLine, 1, "s1").visual!.lines = ["x".repeat(121)];
  assert.deepEqual(benchmark.assess(longLine), only("editableVisuals"));

  const tooMany = good();
  at(tooMany, 1, "a4").visual!.lines = Array.from({ length: 13 }, (_, index) => `field-${index}`);
  assert.equal(benchmark.assess(tooMany).editableVisuals, false);
});

test("editableVisuals ignores retired nodes but still demands visuals on live ones", () => {
  const retired = good();
  retired[1].board.items.push(item("old", "Old idea", 0, 600, 220, 120, undefined, "rejected"));
  retired[1].board.edges.push(edge("e7", "old", "s1", "superseded by"));
  assert.deepEqual(benchmark.assess(retired), ALL_GOOD);
  const live = good();
  live[1].board.items.push(item("plain", "Plain note", 0, 600, 220, 120));
  assert.equal(benchmark.assess(live).editableVisuals, false);
});

test("legibleGeometry fails nodes that are out of bounds or too small for their detail", () => {
  const tiny = good();
  Object.assign(at(tiny, 1, "s2"), { w: 120, h: 70 });
  assert.deepEqual(benchmark.assess(tiny), only("legibleGeometry"));

  const crowded = good();
  at(crowded, 1, "a4").visual!.lines = Array.from({ length: 12 }, (_, index) => `column-${index}`);
  assert.deepEqual(benchmark.assess(crowded), only("legibleGeometry"));

  const wordyDecision = good();
  at(wordyDecision, 1, "s4").visual = { shape: "decision", lines: ["yes", "no", "maybe"] };
  assert.deepEqual(benchmark.assess(wordyDecision), only("legibleGeometry"));

  const faraway = good();
  at(faraway, 1, "a4").x = 6000;
  assert.deepEqual(benchmark.assess(faraway), only("legibleGeometry"));

  const wide = good();
  at(wide, 1, "a4").w = 800;
  assert.deepEqual(benchmark.assess(wide), only("legibleGeometry"));

  const broken = good();
  at(broken, 1, "a4").h = Number.NaN;
  assert.equal(benchmark.assess(broken).legibleGeometry, false);
});

test("legibleGeometry accepts shapes sized to the renderer, including tables and notes", () => {
  const rich = good();
  rich[1].board.items.push(
    item("t1", "Plan compare", 1340, 560, 260, 140, { shape: "table", lines: ["Plan | Price", "Free | 0", "Pro | 10", "Team | 20", "Scale | 40", "Custom | Talk"] }),
    item("n1", "Rollout note", 1680, 560, 220, 120, { shape: "note", lines: ["One", "Two", "Three", "Four", "Five", "Six", "Seven"] }),
  );
  rich[1].board.edges.push(edge("e7", "s4", "t1", "compares plans"), edge("e8", "s4", "n1", "adds note"));
  assert.deepEqual(benchmark.assess(rich), ALL_GOOD);
  rich[1].board.items.at(-1)!.visual!.lines!.push("Eight", "Nine", "Ten", "Eleven", "Twelve");
  assert.equal(benchmark.assess(rich).legibleGeometry, false);
});

test("connections fails unlabeled, dangling, duplicate, looping, backward or orphaned links", () => {
  const unlabeled = good();
  delete unlabeled[1].board.edges[1].label;
  assert.deepEqual(benchmark.assess(unlabeled), only("connections"));

  const blank = good();
  blank[1].board.edges[1].label = "   ";
  assert.deepEqual(benchmark.assess(blank), only("connections"));

  const long = good();
  long[1].board.edges[1].label = "x".repeat(61);
  assert.deepEqual(benchmark.assess(long), only("connections"));

  const dangling = good();
  dangling[1].board.edges.push(edge("e9", "s4", "ghost", "pings"));
  assert.deepEqual(benchmark.assess(dangling), only("connections"));

  const selfLoop = good();
  selfLoop[1].board.edges.push(edge("e9", "s1", "s1", "loops"));
  assert.deepEqual(benchmark.assess(selfLoop), only("connections"));

  const duplicate = good();
  duplicate[1].board.edges.push(edge("e9", "s1", "s2", "taps Checkout again"));
  assert.deepEqual(benchmark.assess(duplicate), only("connections"));

  const backward = good();
  Object.assign(backward[1].board.edges[2], { from: "s4", to: "s3" });
  assert.deepEqual(benchmark.assess(backward), only("connections"));

  const orphaned = good();
  orphaned[0].board.edges.pop();
  orphaned[1].board.edges.splice(2, 1);
  assert.deepEqual(benchmark.assess(orphaned), { ...ALL_GOOD, connections: false, turn1ScreenFlow: false });
});

test("noOverlap fails intersecting nodes and tolerates nodes that only touch", () => {
  const collided = good();
  at(collided, 1, "a4").x = 700;
  assert.deepEqual(benchmark.assess(collided), only("noOverlap"));

  const stacked = good();
  at(stacked, 0, "s2").x = 200;
  at(stacked, 1, "s2").x = 200;
  assert.deepEqual(benchmark.assess(stacked), only("noOverlap"));

  const touching = good();
  at(touching, 1, "a4").x = 860;
  assert.deepEqual(benchmark.assess(touching), ALL_GOOD);
});

test("turn1ScreenFlow needs three detailed screens wired into the flow", () => {
  const short = good();
  short[0].board.items = short[0].board.items.slice(0, 2);
  short[0].board.edges = short[0].board.edges.slice(0, 1);
  assert.deepEqual(benchmark.assess(short), only("turn1ScreenFlow"));

  const vague = good();
  for (const id of ["s2", "s4"]) {
    at(vague, 0, id).visual = { shape: "screen" };
    at(vague, 1, id).visual = { shape: "screen" };
  }
  assert.deepEqual(benchmark.assess(vague), { ...ALL_GOOD, editableVisuals: false, turn1ScreenFlow: false });
});

test("turn2Architecture needs new services, a store and a client in the final board", () => {
  const unchanged = good();
  unchanged[1] = result(flowItems(), flowEdges());
  assert.deepEqual(benchmark.assess(unchanged), only("turn2Architecture"));

  const noStore = good();
  at(noStore, 1, "a4").visual = { shape: "card", lines: ["orders", "payments"] };
  assert.deepEqual(benchmark.assess(noStore), only("turn2Architecture"));

  const blankStore = good();
  at(blankStore, 1, "a4").visual = { shape: "database" };
  assert.deepEqual(benchmark.assess(blankStore), { ...ALL_GOOD, editableVisuals: false, turn2Architecture: false });
});
