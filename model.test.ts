import { test } from "node:test";
import assert from "node:assert/strict";
import { brief, interpret, scope } from "./model.ts";
import type { Board, Item } from "./model.ts";

const empty = (): Board => ({ items: [], edges: [] });

const say = (board: Board, speech: string, selected: string[] = []): Board => interpret(board, speech, selected);

const LIGHT_HEX = /^#[0-9a-f]{6}$/;

const section = (text: string, heading: string): string => {
  const start = text.indexOf("## " + heading);
  if (start < 0) return "";
  const rest = text.slice(start + 3 + heading.length);
  const next = rest.indexOf("\n## ");
  return next < 0 ? rest : rest.slice(0, next);
};

const overlap = (a: Item, b: Item): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("design example retires the teacher workflow and keeps sharing out of scope", () => {
  const speech =
    "Teachers assign quizzes. Wait, students upload their own notes. No teachers. Maybe sharing later. Ask for a plan only.";
  const board = say(empty(), speech);

  assert.equal(board.items.length, 3);
  const [teacher, student, sharing] = board.items;
  assert.equal(teacher.status, "rejected");
  assert.equal(student.status, "accepted");
  assert.equal(student.text, "Students upload their own notes");
  assert.equal(sharing.status, "deferred");
  assert.equal(sharing.text, "Sharing");
  assert.equal(board.edges.length, 0);
  assert.equal(board.items.some((i) => i.text.toLowerCase().includes("ask for a plan")), false);

  const scoped = scope(board, []);
  assert.deepEqual(scoped.items.map((i) => i.id), [student.id]);

  const text = brief(board, "Quiz tool", "plan", []);
  assert.match(text, /^# Quiz tool/);
  assert.match(text, /Intent: plan/);
  const flow = section(text, "Flow");
  assert.match(flow, /Students upload their own notes/);
  assert.doesNotMatch(flow, /teacher/i);
  assert.doesNotMatch(flow, /sharing/i);
  assert.match(section(text, "Deferred \(out of scope\)"), /Sharing/);
  assert.match(section(text, "Non-goals \(rejected\)"), /Teachers assign quizzes/);
  assert.doesNotMatch(text, /Ask for a plan/);
});

test("no-op and non-board utterances return the same board instance", () => {
  const board = say(empty(), "Teachers assign quizzes. Students upload notes.");
  assert.equal(say(board, "", []), board);
  assert.equal(say(board, "   ", []), board);
  assert.equal(say(board, "Ask for a plan only.", []), board);
  assert.equal(say(board, "Focus on quizzes.", []), board);
  assert.equal(say(board, "undo", []), board);
  assert.equal(say(board, "No teachers.", []).items.length, 2);
  const rejected = say(board, "No teachers.", []);
  assert.equal(say(rejected, "No teachers.", []), rejected);
});

test("interpret does not mutate its input", () => {
  const board = say(empty(), "Teachers assign quizzes. Students upload notes.");
  const snapshot = JSON.stringify(board);
  say(board, "Connect quizzes to notes. No teachers. Maybe sharing later. Wait, parents review notes.", [board.items[1].id]);
  assert.equal(JSON.stringify(board), snapshot);
  scope(board, [board.items[0].id]);
  brief(board, "T", "plan", [board.items[0].id]);
  assert.equal(JSON.stringify(board), snapshot);
});

test("plain thoughts get kinds, statuses, light colors and non-overlapping forward placement", () => {
  const board = say(empty(), "Teachers assign quizzes. Students upload notes. We must not store raw audio. Should sharing be optional?");
  const [first, second, constraint, question] = board.items;
  assert.equal(first.kind, "action");
  assert.equal(first.status, "accepted");
  assert.equal(second.kind, "action");
  assert.equal(constraint.kind, "constraint");
  assert.equal(constraint.status, "accepted");
  assert.equal(question.kind, "question");
  assert.equal(question.status, "open");
  for (const item of board.items) {
    assert.match(item.color, LIGHT_HEX);
    assert.ok(parseInt(item.color.slice(1, 3), 16) >= 0xc0);
    assert.ok(parseInt(item.color.slice(3, 5), 16) >= 0xc0);
    assert.ok(parseInt(item.color.slice(5, 7), 16) >= 0xc0);
    assert.ok(item.w > 0 && item.h > 0);
  }
  assert.ok(second.x > first.x + first.w);
  for (let i = 0; i < board.items.length; i++) {
    for (let j = i + 1; j < board.items.length; j++) {
      assert.equal(overlap(board.items[i], board.items[j]), false);
    }
  }
  assert.equal(board.items[0].y, board.items[1].y);
});

test("correction with a single selected card renames in place when identity is unchanged", () => {
  const board = say(empty(), "Teachers assign quizzes.");
  const id = board.items[0].id;
  const next = say(board, "Actually, teachers create quizzes.", [id]);
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].id, id);
  assert.equal(next.items[0].text, "Teachers create quizzes");
  assert.equal(next.items[0].status, "accepted");
  assert.equal(next.items[0].x, board.items[0].x);
});

test("correction with a selected card replaces it when the actor changes and retargets edges", () => {
  const board = say(empty(), "Teachers assign quizzes. Students upload notes. Quizzes require notes.");
  const [teacher, student] = board.items;
  const withEdge = say(board, "Connect teachers to students.");
  assert.equal(withEdge.edges.length, 1);
  const next = say(withEdge, "Wait, parents upload notes.", [student.id]);
  const old = next.items.find((i) => i.id === student.id);
  const fresh = next.items[next.items.length - 1];
  assert.ok(old);
  assert.equal(old.status, "rejected");
  assert.equal(fresh.status, "accepted");
  assert.equal(fresh.text, "Parents upload notes");
  assert.equal(fresh.x, student.x);
  assert.equal(fresh.y, student.y);
  assert.ok(old.y > student.y);
  assert.equal(next.items.filter((i) => i.status !== "rejected").some((i) => i.text === "Students upload notes"), false);
  assert.ok(next.edges.some((e) => e.from === teacher.id && e.to === fresh.id));
  assert.equal(next.edges.some((e) => e.to === student.id || e.from === student.id), false);
  const text = brief(next, "Quiz tool", "plan", []);
  assert.doesNotMatch(section(text, "Flow"), /Students upload notes/);
  assert.match(section(text, "Flow"), /Parents upload notes/);
});

test("unpunctuated recognized speech splits on wait and comma cues", () => {
  const board = say(empty(), "teachers assign quizzes wait students upload their own notes");
  assert.equal(board.items.length, 2);
  assert.equal(board.items[0].status, "rejected");
  assert.equal(board.items[1].status, "accepted");
  const corrected = say(empty(), "Teachers assign quizzes, sorry, parents review notes.");
  assert.equal(corrected.items.length, 2);
  assert.equal(corrected.items[0].status, "rejected");
  assert.equal(corrected.items[1].text, "Parents review notes");
});

test("natural names resolve existing thoughts for connect, defer, accept and reject", () => {
  let board = say(empty(), "Teachers assign quizzes. Students upload their own notes. Sharing.");
  const [teacher, upload, sharing] = board.items;
  assert.equal(sharing.text, "Sharing");

  board = say(board, "Connect upload notes to accounts.");
  assert.equal(board.edges.length, 1);
  const accounts = board.items.find((i) => i.text === "Accounts");
  assert.ok(accounts);
  assert.equal(board.edges[0].from, upload.id);
  assert.equal(board.edges[0].to, accounts.id);
  assert.equal(board.edges[0].label, "connects to");

  board = say(board, "Upload notes requires accounts.");
  assert.equal(board.edges.length, 1);

  board = say(board, "Defer sharing.");
  assert.equal(board.items.find((i) => i.id === sharing.id)?.status, "deferred");
  board = say(board, "Accept sharing.");
  assert.equal(board.items.find((i) => i.id === sharing.id)?.status, "accepted");
  board = say(board, "Defer sharing.");
  board = say(board, "Sharing later.");
  assert.equal(board.items.length, 4);

  board = say(board, "No teachers.");
  assert.equal(board.items.find((i) => i.id === teacher.id)?.status, "rejected");
  assert.equal(board.items.find((i) => i.id === upload.id)?.status, "accepted");

  board = say(board, "Disconnect upload notes from accounts.");
  assert.equal(board.edges.length, 0);
});

test("defer and reject act on the current selection", () => {
  const board = say(empty(), "Students upload notes. Students review notes. Students grade notes.");
  const ids = board.items.map((i) => i.id);
  const deferred = say(board, "Defer these.", [ids[0], ids[1]]);
  assert.equal(deferred.items[0].status, "deferred");
  assert.equal(deferred.items[1].status, "deferred");
  assert.equal(deferred.items[2].status, "accepted");
  assert.deepEqual(scope(deferred, []).items.map((i) => i.id), [ids[2]]);
  assert.deepEqual(scope(deferred, [ids[0]]).items, []);

  const rejected = say(board, "No, drop it.", [ids[1]]);
  assert.equal(rejected.items[1].status, "rejected");
  assert.equal(rejected.items[0].status, "accepted");
  assert.match(section(brief(rejected, "T", "plan", []), "Non-goals \(rejected\)"), /Students review notes/);
});

test("accept promotes a selected proposal into accepted scope", () => {
  const board = say(empty(), "We could add dark mode.");
  assert.equal(board.items[0].status, "proposed");
  assert.equal(scope(board, []).items.length, 0);
  const text = brief(board, "Theme", "plan", []);
  assert.match(section(text, "Excluded suggestions \(not requirements\)"), /dark mode/);
  assert.equal(section(text, "Requirements and constraints"), "");

  const accepted = say(board, "Yes, accept it.", [board.items[0].id]);
  assert.equal(accepted.items[0].status, "accepted");
  assert.equal(scope(accepted, []).items.length, 1);
  assert.match(section(brief(accepted, "Theme", "plan", []), "Requirements and constraints"), /dark mode/);
});

test("groups travel with a selection but rejected members and crossing edges stay out", () => {
  let board = say(empty(), "Students upload notes. Admins review notes. Teachers assign quizzes.");
  const [upload, review, teacher] = board.items;
  board = say(board, "Group students and admins.");
  assert.equal(board.items.find((i) => i.id === upload.id)?.group, "g1");
  assert.equal(board.items.find((i) => i.id === review.id)?.group, "g1");
  assert.equal(board.items.find((i) => i.id === teacher.id)?.group, undefined);

  board = say(board, "Connect upload notes to review notes.");
  board = say(board, "Connect review notes to teachers.");
  const scoped = scope(board, [upload.id]);
  assert.deepEqual(scoped.items.map((i) => i.id), [upload.id, review.id]);
  assert.equal(scoped.edges.length, 1);
  assert.equal(scoped.edges[0].from, upload.id);
  assert.equal(scoped.edges[0].to, review.id);

  board = say(board, "No admins.");
  assert.deepEqual(scope(board, [upload.id]).items.map((i) => i.id), [upload.id]);
  assert.equal(scope(board, [upload.id]).edges.length, 0);

  board = say(board, "Ungroup students and admins.");
  assert.equal(board.items.find((i) => i.id === upload.id)?.group, undefined);
  assert.equal(board.items.find((i) => i.id === review.id)?.group, undefined);
});

test("selected branch brief is scoped and discloses outside dependencies", () => {
  let board = say(empty(), "Students upload notes. Accounts. Students upload notes requires accounts.");
  const [upload, accounts] = board.items;
  board = say(board, "Defer accounts.");
  assert.equal(board.edges.length, 1);

  const whole = brief(board, "Notes", "implement", []);
  assert.match(whole, /Scope: whole board \(1 included\)/);
  assert.match(section(whole, "Outside-scope references"), /Accounts is deferred/);
  assert.doesNotMatch(section(whole, "Flow"), /Accounts/);

  const branch = brief(board, "Notes", "implement", [upload.id]);
  assert.match(branch, /Scope: selected branch \(1 included\)/);
  assert.match(section(branch, "Flow"), /Students upload notes/);
  assert.match(section(branch, "Deferred \(out of scope\)"), /Accounts/);
  assert.equal(branch, brief(board, "Notes", "implement", [upload.id]));
  assert.notEqual(whole, branch);
});

test("typed arrows and selected chains create edges, duplicates are ignored", () => {
  let board = say(empty(), "Students upload notes. Accounts.");
  const [upload, accounts] = board.items;
  board = say(board, "upload notes -> accounts");
  assert.equal(board.edges.length, 1);
  assert.equal(board.edges[0].from, upload.id);
  assert.equal(board.edges[0].to, accounts.id);
  assert.equal(say(board, "connect upload notes to accounts"), board);
  assert.equal(say(board, "accounts -> upload notes"), board);

  let chain = say(empty(), "Students upload notes. Teachers assign quizzes. Admins review notes.");
  const ids = chain.items.map((i) => i.id);
  chain = say(chain, "Connect selected.", [ids[0], ids[1], ids[2]]);
  assert.equal(chain.edges.length, 2);
  assert.deepEqual(chain.edges.map((e) => [e.from, e.to]), [[ids[0], ids[1]], [ids[1], ids[2]]]);
});

test("brief excludes deferred and proposed work from requirements and lists open questions", () => {
  const board = say(empty(), "Students upload notes. We must not store raw audio. How should students submit notes? We could add dark mode. Maybe sharing later. No teachers.");
  const text = brief(board, "Notes tool", "plan", []);
  const reqs = section(text, "Requirements and constraints");
  assert.match(reqs, /must not store raw audio/);
  assert.doesNotMatch(reqs, /dark mode/);
  assert.doesNotMatch(reqs, /sharing/i);
  assert.match(section(text, "Open questions"), /How should students submit notes/);
  assert.match(section(text, "Excluded suggestions \(not requirements\)"), /dark mode/);
  assert.match(section(text, "Deferred \(out of scope\)"), /Sharing/);
  assert.match(section(text, "Non-goals \(rejected\)"), /No teachers/);
  assert.match(section(text, "Flow"), /Students upload notes/);
  assert.doesNotMatch(section(text, "Flow"), /dark mode|Sharing|No teachers/);
});

test("retired replacement lands below the lowest card without overlapping the replacement", () => {
  const board = say(empty(), "Teachers assign quizzes then Wait, students upload their own notes.");
  assert.equal(board.items.length, 2);
  const [teacher, student] = board.items;
  assert.equal(teacher.status, "rejected");
  assert.equal(student.status, "accepted");
  assert.equal(student.text, "Students upload their own notes");
  assert.equal(teacher.y, student.y + student.h + 32);
  assert.equal(overlap(teacher, student), false);
});

test("repeated identical ordinary utterances are no-ops and then-clauses link from the prior thought", () => {
  const board = say(empty(), "Teachers assign quizzes.");
  assert.equal(say(board, "Teachers assign quizzes.", []), board);
  const next = say(board, "Then generate quizzes.", []);
  assert.equal(next.items.length, 2);
  const [prior, step] = next.items;
  assert.equal(step.text, "Generate quizzes");
  assert.equal(next.edges.length, 1);
  assert.equal(next.edges[0].from, prior.id);
  assert.equal(next.edges[0].to, step.id);
  assert.equal(say(next, "Then generate quizzes.", []), next);
  assert.equal(say(next, "Generate quizzes.", []), next);
});

test("connecting two new endpoints creates both cards with finite coordinates and one edge", () => {
  const board = say(empty(), "Connect students to parents.");
  assert.equal(board.items.length, 2);
  const [from, to] = board.items;
  assert.equal(from.text, "Students");
  assert.equal(to.text, "Parents");
  for (const item of board.items) {
    assert.ok(Number.isFinite(item.x) && Number.isFinite(item.y), item.text);
    assert.ok(item.w > 0 && item.h > 0);
  }
  assert.equal(overlap(from, to), false);
  assert.equal(board.edges.length, 1);
  assert.equal(board.edges[0].from, from.id);
  assert.equal(board.edges[0].to, to.id);
});

test("a named subject in a field swap is found even when an unrelated card is selected", () => {
  const board = say(empty(), "The book details card needs a name, author and price. Add a shopping list.");
  const [details, shopping] = board.items;
  assert.equal(details.text, "Book details card: name; author; price");
  const next = say(board, "go back to the book details and swap author for writer", [shopping.id]);
  assert.equal(next.items.find((i) => i.id === details.id)?.text, "Book details card: name; writer; price");
  assert.equal(next.items.find((i) => i.id === shopping.id)?.text, "Add a shopping list");
  assert.equal(next.items.length, 2);
});

test("use X instead of Y keeps settled status and decision kind, and settles a tentative option", () => {
  const card = (id: string, text: string, kind: string, status: string): Item => ({ id, text, kind, status, color: "#ffffff", x: 0, y: 0, w: 220, h: 96 });
  const decision = say({ items: [card("a", "PayPal", "decision", "accepted")], edges: [] }, "Use Stripe instead of PayPal.");
  assert.equal(decision.items[0].text, "Stripe");
  assert.equal(decision.items[0].kind, "decision");
  assert.equal(decision.items[0].status, "accepted");

  const proposed = say({ items: [card("a", "PayPal", "note", "proposed")], edges: [] }, "Use Stripe instead of PayPal.");
  assert.equal(proposed.items[0].text, "Stripe");
  assert.equal(proposed.items[0].status, "accepted");

  const open = say({ items: [card("a", "PayPal", "question", "open")], edges: [] }, "Use Stripe instead of PayPal.");
  assert.equal(open.items[0].text, "Stripe");
  assert.equal(open.items[0].status, "accepted");

  const deferred = say({ items: [card("a", "PayPal", "note", "deferred")], edges: [] }, "Use Stripe instead of PayPal.");
  assert.equal(deferred.items[0].status, "deferred");

  const accepted = say({ items: [card("a", "PayPal", "note", "accepted")], edges: [] }, "Use Stripe instead of PayPal.");
  assert.equal(accepted.items[0].text, "Stripe");
  assert.equal(accepted.items[0].kind, "note");
  assert.equal(accepted.items[0].status, "accepted");
});

test("abbreviations and initials do not split sentences", () => {
  const regions = say(empty(), "The app targets U.S. users.");
  assert.deepEqual(regions.items.map((i) => i.text), ["App targets U.S. users"]);

  const example = say(empty(), "Add dark mode, e.g. night theme");
  assert.deepEqual(example.items.map((i) => i.text), ["Add dark mode", "E.g. night theme"]);

  const letters = say(empty(), "Sync data, i.e. backups. Dr. Smith reviews notes. U.K. teams upload files.");
  assert.deepEqual(letters.items.map((i) => i.text), ["Sync data", "I.e. backups", "Dr. Smith reviews notes", "U.K. teams upload files"]);

  const initials = say(empty(), "J. K. Rowling writes books. Mr. and Mrs. Smith review notes. Add sync etc. and backups.");
  assert.deepEqual(initials.items.map((i) => i.text), ["J. K. Rowling writes books", "Mr. and Mrs. Smith review notes", "Add sync etc. and backups"]);

  const versus = say(empty(), "Compare iOS vs. Android.");
  assert.deepEqual(versus.items.map((i) => i.text), ["Compare iOS vs. Android"]);
});

test("a corrected same-subject restatement updates the card kind along with its status", () => {
  const board = say(empty(), "Teachers assign quizzes.");
  const id = board.items[0].id;
  assert.equal(board.items[0].kind, "action");
  const next = say(board, "actually should teachers assign quizzes?", [id]);
  assert.equal(next.items.length, 1);
  assert.equal(next.items[0].id, id);
  assert.equal(next.items[0].text, "Should teachers assign quizzes");
  assert.equal(next.items[0].kind, "question");
  assert.equal(next.items[0].status, "open");
  assert.notEqual(next.items[0].color, board.items[0].color);
});

test("the explicit defer command strips temporal filler from the new card name", () => {
  const board = say(empty(), "Defer dark mode for now.");
  assert.equal(board.items.length, 1);
  assert.equal(board.items[0].text, "Dark mode");
  assert.equal(board.items[0].status, "deferred");
  const plain = say(empty(), "Defer the sharing eventually.");
  assert.equal(plain.items[0].text, "Sharing");
});
