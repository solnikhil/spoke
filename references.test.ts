import assert from "node:assert/strict";
import { test } from "node:test";
import { interpret, type Board, type Item } from "./model.ts";
import { resolveReference } from "./references.ts";
import { localDraft } from "./localDraft.ts";

function card(id: string, x: number, y: number, status = "accepted"): Item {
  return { id, text: id, x, y, w: 160, h: 80, kind: "note", color: "#ffffff", status };
}

const board: Board = {
  items: [
    card("Billing", 600, 300),
    card("Login", 0, 150),
    card("Search", 300, 0, "proposed"),
    card("Old", -300, -200, "rejected"),
    card("Archive", 900, 500, "superseded"),
  ],
  edges: [],
};

function run(text: string, selected: string[] = [], source = board) {
  const result = resolveReference(source, text, selected);
  assert.equal(result.clarify, undefined);
  const next = interpret(source, result.text, result.selected);
  assert.equal(next.items.length, source.items.length);
  return next;
}

test("connect these two uses distinct live items in selection order", () => {
  const selected = ["Search", "Old", "Search", "missing", "Login", "Archive"];
  const connected = run("Could you please connect these two cards together?", selected);
  assert.deepEqual(connected.edges.map(e => [e.from, e.to]), [["Search", "Login"]]);
  assert.deepEqual(run("unlink both of them", selected, connected).edges, []);
  assert.deepEqual(selected, ["Search", "Old", "Search", "missing", "Login", "Archive"]);
});

test("only a unique board pair can substitute for an absent selection", () => {
  const two = { ...board, items: board.items.filter(item => item.id !== "Search") };
  assert.equal(run("link those two", [], two).edges.length, 1);
  for (const selected of [[], ["Login"], ["Login", "Login"], ["Billing", "Login", "Search"]]) {
    assert.ok(resolveReference(board, "connect these two", selected).clarify);
  }
  assert.ok(resolveReference(two, "connect these two", ["missing"]).clarify);
});

test("spatial edits target live geometry, not insertion order or label matches", () => {
  for (const [phrase, id] of [
    ["the item on the left", "Login"], ["rightmost card", "Billing"],
    ["the middle one", "Search"], ["the shape at the top", "Search"], ["bottom node", "Billing"],
  ]) {
    const next = run(`Park ${phrase}.`);
    assert.deepEqual(next.items.filter(item => item.status === "deferred").map(item => item.id), [id]);
  }
  assert.equal(run("keep the one on the right", ["Search", "Login"]).items[2].status, "accepted");
});

test("ordered spatial endpoints, selected pronouns and named targets resolve to IDs", () => {
  assert.equal(run("connect the right one to the left one").edges[0].from, "Billing");
  assert.equal(run("link this one to the item on the right", ["Search"]).edges[0].to, "Billing");
  assert.equal(run("connect the top card to Login").edges[0].to, "Login");
  assert.equal(run("reject that card", ["Login"]).items[1].status, "rejected");
  const grouped = run("group these two", ["Billing", "Search"]);
  assert.ok(grouped.items[0].group);
  assert.equal(grouped.items[0].group, grouped.items[2].group);
});

test("close positions, ambiguous pronouns, missing or identical endpoints require clarification", () => {
  const crowded = { ...board, items: [...board.items, card("Profile", 5, 200)] };
  for (const text of ["drop the left card", "connect right to bottom", "link the right one to Missing", "reject it"]) {
    const result = resolveReference(crowded, text, []);
    assert.ok(result.clarify);
    assert.equal(result.text, text);
    assert.deepEqual(result.selected, []);
  }
  assert.ok(resolveReference(board, "defer this one", ["Login", "Search"]).clarify);
  assert.ok(resolveReference({ items: [], edges: [] }, "accept the top card", []).clarify);
});

test("an ordinal never adds a note or promotes an option without an ordered selection", () => {
  const options = { items: [card("A", 0, 0, "proposed"), card("B", 200, 0, "proposed")], edges: [] };
  assert.equal(localDraft(options, "Use the second one", []), null);
  assert.ok(resolveReference(options, "Use the second one", []).clarify);
  assert.deepEqual(run("Use the second one", ["B", "A"], options).items.map(i => i.status), ["accepted", "proposed"]);
});

test("unrelated speech and named model commands pass through unchanged", () => {
  const selected = ["Login"];
  for (const text of ["Where is the item on the right?", "Keep left navigation", "Connect Login to Search", "Add a box on the left", ""]) {
    assert.deepEqual(resolveReference(board, text, selected), { text, selected });
  }
});
