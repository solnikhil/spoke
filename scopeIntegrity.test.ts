import { test } from "node:test";
import assert from "node:assert/strict";
import { brief, interpret, scope } from "./model.ts";
import type { Board, Item } from "./model.ts";

const empty = (): Board => ({ items: [], edges: [] });
const say = (board: Board, speech: string, selected: string[] = []): Board => interpret(board, speech, selected);

const item = (id: string, text: string, status: string, extra: Partial<Item> = {}): Item => ({
  id,
  text,
  x: 0,
  y: 0,
  w: 220,
  h: 96,
  color: "#ffffff",
  kind: "note",
  status,
  ...extra,
});

const section = (text: string, heading: string): string => {
  const start = text.indexOf("## " + heading);
  if (start < 0) return "";
  const rest = text.slice(start + 3 + heading.length);
  const next = rest.indexOf("\n## ");
  return next < 0 ? rest : rest.slice(0, next);
};

const ids = (board: Board): string[] => board.items.map((i) => i.id);

test("scope keeps only accepted and open items and drops links to excluded or missing items", () => {
  const board: Board = {
    items: [
      item("a", "Students upload notes", "accepted"),
      item("q", "How are notes graded", "open"),
      item("p", "Dark mode", "proposed"),
      item("d", "Sharing", "deferred"),
      item("r", "Teachers assign quizzes", "rejected"),
      item("s", "Legacy sync", "superseded"),
      item("x", "Draft sketch", "draft"),
    ],
    edges: [
      { id: "e1", from: "a", to: "q" },
      { id: "e2", from: "a", to: "p" },
      { id: "e3", from: "a", to: "d" },
      { id: "e4", from: "a", to: "r" },
      { id: "e5", from: "a", to: "s" },
      { id: "e6", from: "a", to: "x" },
      { id: "e7", from: "p", to: "d" },
      { id: "e8", from: "a", to: "missing" },
    ],
  };

  const whole = scope(board, []);
  assert.deepEqual(ids(whole), ["a", "q"]);
  assert.deepEqual(whole.edges.map((e) => e.id), ["e1"]);

  const acceptedOnly = scope(board, ["a"]);
  assert.deepEqual(ids(acceptedOnly), ["a"]);
  assert.deepEqual(acceptedOnly.edges, []);

  assert.deepEqual(ids(scope(board, ["p"])), []);
  assert.deepEqual(ids(scope(board, ["d"])), []);
  assert.deepEqual(ids(scope(board, ["r"])), []);
  assert.deepEqual(ids(scope(board, ["s"])), []);
  assert.deepEqual(ids(scope(board, ["p", "a", "s"])), ["a"]);
  assert.deepEqual(scope(board, ["p", "a", "s"]).edges, []);
});

test("grouped selection excludes non accepted members and crossing links", () => {
  const board: Board = {
    items: [
      item("a", "Students upload notes", "accepted", { group: "g1" }),
      item("b", "Admins review notes", "open", { group: "g1" }),
      item("p", "Dark mode", "proposed", { group: "g1" }),
      item("d", "Sharing", "deferred", { group: "g1" }),
      item("s", "Legacy sync", "superseded", { group: "g1" }),
      item("r", "Teachers assign quizzes", "rejected", { group: "g1" }),
      item("f", "Accounts", "accepted"),
    ],
    edges: [
      { id: "e1", from: "a", to: "b" },
      { id: "e2", from: "a", to: "p" },
      { id: "e3", from: "p", to: "b" },
      { id: "e4", from: "b", to: "d" },
      { id: "e5", from: "a", to: "s" },
      { id: "e6", from: "a", to: "r" },
      { id: "e7", from: "b", to: "f" },
      { id: "e8", from: "a", to: "f" },
    ],
  };

  const grouped = scope(board, ["a"]);
  assert.deepEqual(ids(grouped), ["a", "b"]);
  assert.deepEqual(grouped.edges.map((e) => e.id), ["e1"]);

  const mixed = scope(board, ["f", "d"]);
  assert.deepEqual(ids(mixed), ["f"]);
  assert.deepEqual(mixed.edges, []);
});

test("superseded items are not revived by accept, correction, rejection or repetition", () => {
  const base: Board = {
    items: [
      item("a", "Students upload notes", "accepted"),
      item("s", "Legacy billing", "superseded"),
    ],
    edges: [],
  };

  const accepted = say(base, "Accept legacy billing.", ["s"]);
  assert.equal(accepted.items.find((i) => i.id === "s")?.status, "superseded");
  const promoted = accepted.items.filter((i) => i.status === "accepted");
  assert.equal(promoted.length, 2);
  assert.ok(promoted.some((i) => i.id !== "s" && i.text === "Legacy billing"));
  assert.equal(ids(scope(accepted, ["s"])).includes("s"), false);

  const corrected = say(base, "Wait, legacy billing stays.", ["s"]);
  const legacy = corrected.items.find((i) => i.id === "s");
  assert.equal(legacy?.status, "superseded");
  assert.equal(legacy?.text, "Legacy billing");
  const fresh = corrected.items.find((i) => i.text === "Legacy billing stays");
  assert.equal(fresh?.status, "accepted");
  assert.notEqual(fresh?.id, "s");
  assert.equal(ids(scope(corrected, [])).includes("s"), false);

  assert.equal(say(base, "No legacy billing.", []), base);

  const repeated = say(base, "Legacy billing.", []);
  assert.equal(repeated.items.length, 3);
  const added = repeated.items.find((i) => i.text === "Legacy billing" && i.id !== "s");
  assert.equal(added?.status, "accepted");
  assert.equal(repeated.items.find((i) => i.id === "s")?.status, "superseded");
});

test("grouping ignores rejected and superseded members", () => {
  let board = say(empty(), "Teachers assign quizzes. Students upload notes. Admins review notes.");
  const [teacher, student, admin] = board.items;
  board = say(board, "No teachers.");
  const rejected = say(board, "Group teachers and students.");
  assert.equal(rejected, board);
  assert.equal(rejected.items.find((i) => i.id === teacher.id)?.group, undefined);
  assert.equal(rejected.items.find((i) => i.id === student.id)?.group, undefined);

  const withSuperseded: Board = {
    items: [
      item("a", "Students upload notes", "accepted"),
      item("s", "Legacy sync", "superseded"),
    ],
    edges: [],
  };
  assert.equal(say(withSuperseded, "Group legacy sync and students upload notes."), withSuperseded);

  const grouped = say(board, "Group students and admins.");
  assert.equal(grouped.items.find((i) => i.id === student.id)?.group, "g1");
  assert.equal(grouped.items.find((i) => i.id === admin.id)?.group, "g1");
  assert.equal(grouped.items.find((i) => i.id === teacher.id)?.group, undefined);
});

test("pivot replacement keeps grouped scope clean and drops retired data and stale links", () => {
  let board = say(empty(), "Students upload notes. Accounts. Group students and accounts. Connect students to accounts.");
  const [student, accounts] = board.items;
  assert.equal(board.items.find((i) => i.id === student.id)?.group, "g1");
  assert.equal(board.items.find((i) => i.id === accounts.id)?.group, "g1");

  board = say(board, "Wait, parents upload notes.", [student.id]);
  const old = board.items.find((i) => i.id === student.id);
  const created = board.items.find((i) => i.text === "Parents upload notes");
  assert.equal(old?.status, "rejected");
  assert.equal(old?.group, undefined);
  assert.equal(created?.status, "accepted");
  assert.equal(created?.group, "g1");
  assert.equal(board.edges.some((e) => e.from === student.id || e.to === student.id), false);
  assert.ok(board.edges.some((e) => e.from === created?.id && e.to === accounts.id));

  const grouped = scope(board, [accounts.id]);
  assert.deepEqual(ids(grouped), [accounts.id, created?.id]);
  assert.deepEqual(grouped.edges.map((e) => [e.from, e.to]), [[created?.id, accounts.id]]);

  const deferred = say(board, "Defer accounts.");
  const branch = scope(deferred, [created!.id]);
  assert.deepEqual(ids(branch), [created!.id]);
  assert.deepEqual(branch.edges, []);

  const text = brief(deferred, "Notes", "plan", [created!.id]);
  assert.match(section(text, "Flow"), /Parents upload notes/);
  assert.doesNotMatch(section(text, "Flow"), /Students upload notes/);
  assert.doesNotMatch(section(text, "Connections"), /Accounts/);
  assert.match(section(text, "Deferred \(out of scope\)"), /Accounts/);
  assert.match(section(text, "Outside-scope references"), /Accounts is deferred/);
});

test("brief discloses excluded statuses accurately and never as requirements or connections", () => {
  const board: Board = {
    items: [
      item("a", "Students upload notes", "accepted", { kind: "constraint" }),
      item("d", "Sharing", "deferred"),
      item("p", "Dark mode", "proposed"),
      item("s", "Legacy sync", "superseded"),
      item("r", "Teachers assign quizzes", "rejected"),
    ],
    edges: [
      { id: "e1", from: "a", to: "d" },
      { id: "e2", from: "a", to: "p" },
      { id: "e3", from: "a", to: "s" },
      { id: "e4", from: "a", to: "r" },
    ],
  };

  const whole = brief(board, "Notes", "plan", []);
  assert.match(section(whole, "Requirements and constraints"), /Students upload notes/);
  const reqs = section(whole, "Requirements and constraints");
  assert.doesNotMatch(reqs, /Sharing|Dark mode|Legacy sync|Teachers assign quizzes/);
  assert.equal(section(whole, "Connections"), "");
  const outside = section(whole, "Outside-scope references");
  assert.match(outside, /Sharing is deferred/);
  assert.match(outside, /Dark mode is proposed/);
  assert.match(outside, /Legacy sync is superseded/);
  assert.doesNotMatch(outside, /not selected/);
  assert.doesNotMatch(outside, /Teachers assign quizzes/);

  const branch = brief(board, "Notes", "plan", ["a", "d"]);
  assert.match(section(branch, "Outside-scope references"), /Legacy sync is superseded/);
  assert.doesNotMatch(section(branch, "Connections"), /Legacy sync|Dark mode/);
});

test("brief labels accepted items outside a selected branch as not selected", () => {
  const board: Board = {
    items: [
      item("a", "Students upload notes", "accepted", { kind: "action" }),
      item("b", "Accounts", "accepted"),
    ],
    edges: [{ id: "e1", from: "a", to: "b" }],
  };
  const branch = brief(board, "Notes", "plan", ["a"]);
  assert.match(section(branch, "Outside-scope references"), /Accounts is not selected/);
  assert.doesNotMatch(section(branch, "Flow"), /Accounts/);
});

test("brief discloses excluded items that were selected directly or share a selected group", () => {
  const board: Board = {
    items: [
      item("a", "Students upload notes", "accepted", { kind: "action", group: "g1" }),
      item("d", "Sharing", "deferred", { group: "g1" }),
      item("p", "Dark mode", "proposed"),
      item("r", "Teachers assign quizzes", "rejected"),
      item("s", "Legacy sync", "superseded"),
    ],
    edges: [{ id: "e1", from: "a", to: "d" }],
  };

  const grouped = brief(board, "Notes", "plan", ["a"]);
  assert.match(section(grouped, "Flow"), /Students upload notes/);
  assert.match(section(grouped, "Deferred \(out of scope\)"), /Sharing/);
  assert.equal(section(grouped, "Connections"), "");

  const onlyProposed = brief(board, "Notes", "plan", ["p"]);
  assert.match(onlyProposed, /No accepted or open thoughts in scope/);
  assert.match(section(onlyProposed, "Excluded suggestions \(not requirements\)"), /Dark mode/);
  assert.equal(section(onlyProposed, "Requirements and constraints"), "");
  assert.equal(section(onlyProposed, "Connections"), "");

  const onlyDeferred = brief(board, "Notes", "plan", ["d"]);
  assert.match(section(onlyDeferred, "Deferred \(out of scope\)"), /Sharing/);
  assert.equal(section(onlyDeferred, "Flow"), "");

  const onlyRejected = brief(board, "Notes", "plan", ["r"]);
  assert.match(section(onlyRejected, "Non-goals \(rejected\)"), /Teachers assign quizzes/);

  const onlySuperseded = brief(board, "Notes", "plan", ["s"]);
  assert.doesNotMatch(onlySuperseded, /Legacy sync/);
  assert.match(onlySuperseded, /No accepted or open thoughts in scope/);
});

test("scope and brief never mutate the board", () => {
  const board: Board = {
    items: [
      item("a", "Students upload notes", "accepted", { group: "g1" }),
      item("d", "Sharing", "deferred", { group: "g1" }),
      item("s", "Legacy sync", "superseded"),
    ],
    edges: [
      { id: "e1", from: "a", to: "d" },
      { id: "e2", from: "a", to: "s" },
    ],
  };
  const snapshot = JSON.stringify(board);
  scope(board, []);
  scope(board, ["a"]);
  brief(board, "Notes", "plan", []);
  brief(board, "Notes", "plan", ["a"]);
  brief(board, "Notes", "plan", ["s"]);
  assert.equal(JSON.stringify(board), snapshot);
});
