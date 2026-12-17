import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SOAK, MAX_HISTORY, checkBoardInvariants, parseSoakArgs, pruneBoard, runSessionSoak, summarizeLatency } from "./sessionSoak.ts";
import type { SoakReport } from "./sessionSoak.ts";
import type { Board, Item } from "./model.ts";

const CI_SOAK = { turns: 160, cap: 24, seed: 424242, maxWallMs: 30000 };

let cached: SoakReport | null = null;
const ciReport = (): SoakReport => {
  if (!cached) cached = runSessionSoak(CI_SOAK);
  return cached;
};

const item = (id: string, text: string, status = "accepted", kind = "note"): Item => ({
  id,
  text,
  x: 0,
  y: 0,
  w: 220,
  h: 96,
  color: "#f3e8ff",
  kind,
  status,
});

test("CI soak survives 160 synthetic turns on a bounded board with every invariant intact", () => {
  const report = ciReport();
  const failed = Object.entries(report.checks).filter(([, ok]) => !ok).map(([name]) => name);
  assert.deepEqual(failed, []);
  assert.deepEqual(report.failures, []);
  assert.equal(report.turns, CI_SOAK.turns);
  assert.equal(report.cap, CI_SOAK.cap);
  assert.equal(report.ops.turns, CI_SOAK.turns);
  assert.ok(report.ops.maxItems <= CI_SOAK.cap);
  assert.ok(report.ops.peakItemsBeforePrune <= CI_SOAK.cap + 1);
  assert.ok(report.ops.finalItems <= CI_SOAK.cap);
  assert.ok(report.ops.maxEdges <= CI_SOAK.cap * 3);
  assert.ok(report.ops.pruned > 0);
  assert.ok(report.wallMs > 0 && report.wallMs <= CI_SOAK.maxWallMs);
});

test("CI soak exercises mixed adds, edits, corrections, links, status changes and memory", () => {
  const { ops } = ciReport();
  assert.ok(ops.adds >= 40);
  assert.equal(ops.draftAdds, ops.adds - ops.memoryAdds);
  assert.equal(ops.fallbackAdds, 0);
  assert.ok(ops.edits >= 16);
  assert.ok(ops.corrections >= 16);
  assert.ok(ops.links >= 8);
  assert.ok(ops.rejects >= 6);
  assert.ok(ops.defers >= 2);
  assert.ok(ops.accepts >= 2);
  assert.ok(ops.memoryAdds >= 5);
  assert.equal(ops.memoryLinks, ops.memoryAdds);
  assert.ok(ops.recallHits >= ops.memoryAdds - 2);
  assert.ok(ops.undoRedos >= 3);
  assert.ok(ops.briefs >= 6);
  assert.equal(ops.promptChecks, CI_SOAK.turns);
});

test("CI soak reports latency and wall statistics for every stage", () => {
  const { latency, wallMs } = ciReport();
  assert.equal(latency.turn.count, CI_SOAK.turns);
  assert.equal(latency.prompt.count, CI_SOAK.turns);
  assert.equal(latency.draft.count, CI_SOAK.turns);
  assert.equal(latency.persist.count, CI_SOAK.turns);
  assert.equal(latency.check.count, CI_SOAK.turns);
  for (const stage of [latency.turn, latency.prompt, latency.draft, latency.plan, latency.persist, latency.brief, latency.history, latency.check, latency.maintenance]) {
    assert.ok(stage.count > 0);
    assert.ok(stage.totalMs >= 0);
    assert.ok(stage.medianMs <= stage.p95Ms);
    assert.ok(stage.p95Ms <= stage.maxMs);
  }
  assert.ok(latency.turn.totalMs <= wallMs);
});

test("persisted workspace snapshot retains the undo window without copying fifty full boards", () => {
  const { storage, ops, turns } = ciReport();
  assert.ok(storage.finalSnapshotBytes >= storage.boardBytes);
  assert.ok(storage.pastSnapshots <= MAX_HISTORY);
  assert.equal(storage.pastSnapshots, MAX_HISTORY);
  assert.equal(storage.transcriptEntries, turns + ops.undoRedos * 2);
  assert.ok(storage.historyBytes >= storage.pastBytes + storage.futureBytes);
  assert.ok(storage.historyBytes < storage.boardBytes * MAX_HISTORY / 2);
  assert.ok(storage.historyShare > 0 && storage.historyShare < 1);
  assert.equal(storage.transcriptBytes, Math.round(storage.transcriptBytesPerTurn * turns));
  assert.equal(storage.vaultLimitBytes, 8 * 1024 * 1024);
  assert.equal(storage.exceedsVaultLimit, storage.peakSnapshotBytes > storage.vaultLimitBytes);
});

test("a second seed and tighter cap stay consistent", () => {
  const report = runSessionSoak({ turns: 64, cap: 20, seed: 99, maxWallMs: 30000 });
  const failed = Object.entries(report.checks).filter(([, ok]) => !ok).map(([name]) => name);
  assert.deepEqual(failed, []);
  assert.deepEqual(report.failures, []);
  assert.ok(report.ops.maxItems <= 20);
  assert.ok(report.ops.edits > 0 && report.ops.corrections > 0 && report.ops.links > 0);
  assert.ok(report.ops.memoryLinks > 0 && report.ops.recallHits > 0);
});

test("manual CLI defaults describe a long session", () => {
  assert.ok(DEFAULT_SOAK.turns >= 500);
  assert.ok(DEFAULT_SOAK.cap >= 16 && DEFAULT_SOAK.cap <= 64);
  assert.ok(DEFAULT_SOAK.maxWallMs >= 10000);
  assert.deepEqual(parseSoakArgs(["--turns=520", "--cap=32", "--seed=7", "--budget=9000", "--brief-every=20", "--history-every=40"]), {
    turns: 520,
    cap: 32,
    seed: 7,
    maxWallMs: 9000,
    briefEvery: 20,
    historyEvery: 40,
  });
  assert.throws(() => parseSoakArgs(["--nope=1"]));
  assert.throws(() => parseSoakArgs(["--turns"]));
  assert.throws(() => parseSoakArgs(["turns=5"]));
});

test("latency summary handles empty, odd and even samples", () => {
  assert.deepEqual(summarizeLatency([]), { count: 0, totalMs: 0, meanMs: 0, medianMs: 0, p95Ms: 0, maxMs: 0 });
  const odd = summarizeLatency([5, 1, 3, 2, 4]);
  assert.equal(odd.count, 5);
  assert.equal(odd.totalMs, 15);
  assert.equal(odd.meanMs, 3);
  assert.equal(odd.medianMs, 3);
  assert.equal(odd.p95Ms, 5);
  assert.equal(odd.maxMs, 5);
  const even = summarizeLatency([10, 20, 30, 40]);
  assert.equal(even.medianMs, 25);
  assert.equal(even.p95Ms, 40);
});

test("board invariant checker accepts a clean board and flags each corruption", () => {
  const clean = (): Board => ({ items: [item("i1", "Signup form"), item("i2", "Welcome email")], edges: [{ id: "e1", from: "i1", to: "i2" }] });
  assert.deepEqual(checkBoardInvariants(clean(), 8), []);
  assert.ok(checkBoardInvariants(clean(), 1).some((problem) => problem.includes("exceed cap")));

  const dangling = clean();
  dangling.edges.push({ id: "e2", from: "i1", to: "i9" });
  assert.ok(checkBoardInvariants(dangling, 8).some((problem) => problem.includes("dangling edge")));

  const duplicate = clean();
  duplicate.items.push(item("i1", "Duplicate card"));
  assert.ok(checkBoardInvariants(duplicate, 8).some((problem) => problem.includes("duplicate item id")));

  const loop = clean();
  loop.edges.push({ id: "e2", from: "i1", to: "i1" });
  assert.ok(checkBoardInvariants(loop, 8).some((problem) => problem.includes("self loop")));

  const pair = clean();
  pair.edges.push({ id: "e2", from: "i2", to: "i1" });
  assert.ok(checkBoardInvariants(pair, 8).some((problem) => problem.includes("duplicate pair")));

  const broken = clean();
  broken.items[0] = { ...broken.items[0], x: Number.NaN };
  assert.ok(checkBoardInvariants(broken, 8).some((problem) => problem.includes("non-finite geometry")));

  const badStatus = clean();
  badStatus.items[0] = { ...badStatus.items[0], status: "archived" };
  assert.ok(checkBoardInvariants(badStatus, 8).some((problem) => problem.includes("bad status")));

  const retired = clean();
  retired.items[1] = { ...retired.items[1], status: "rejected" };
  assert.ok(checkBoardInvariants(retired, 8).some((problem) => problem.includes("edge touches retired item")));

  const grouped = clean();
  grouped.items[1] = { ...grouped.items[1], status: "rejected", group: "g1" };
  assert.ok(checkBoardInvariants(grouped, 8).some((problem) => problem.includes("retired item still grouped")));

  const empty = clean();
  empty.items[0] = { ...empty.items[0], text: "   " };
  assert.ok(checkBoardInvariants(empty, 8).some((problem) => problem.includes("empty text")));
});

test("prune keeps the board within cap and drops dangling edges without mutating the input", () => {
  const board: Board = {
    items: [item("i1", "Alpha card"), item("i2", "Beta card", "rejected"), item("i3", "Gamma card"), item("i4", "Delta card"), item("i5", "Epsilon card")],
    edges: [
      { id: "e1", from: "i1", to: "i3" },
      { id: "e2", from: "i3", to: "i4" },
    ],
  };
  const snapshot = JSON.stringify(board);
  const pruned = pruneBoard(board, 3);
  assert.equal(pruned.removed, 2);
  assert.equal(pruned.retired, 1);
  assert.equal(pruned.live, 1);
  assert.deepEqual(pruned.board.items.map((entry) => entry.id), ["i3", "i4", "i5"]);
  assert.deepEqual(pruned.board.edges.map((edge) => edge.id), ["e2"]);
  assert.equal(JSON.stringify(board), snapshot);
  assert.deepEqual(checkBoardInvariants(pruned.board, 3), []);
  assert.equal(pruneBoard(board, 5).board, board);
});
