import assert from "node:assert/strict";
import { reconcileCorrections } from "./corrections.ts";
import { localDraft } from "./localDraft.ts";
import type { Board, Item } from "./model.ts";
import { appendTurn, decisionSources, linkDecision, readMemory, recallContext } from "./projectMemory.ts";
import { applyStudioPlan, buildBriefMessages, emptyInsight } from "./studio.ts";
import type { StudioPlan, StudioRequest } from "./studio.ts";
import { turnGuidance } from "./turnContext.ts";

const targets = { messy: 100, corrections: 100, visual: 100, memory: 100, ambiguousRefs: 50, longSessions: 50, handoff: 25 };
type Category = keyof typeof targets;
const results: { id: string; category: Category; scenario: string; passed: boolean; error?: string }[] = [];

function evaluate(category: Category, scenario: string, run: () => void) {
  const id = `${category}-${String(results.filter(r => r.category === category).length + 1).padStart(3, "0")}`;
  try {
    run();
    results.push({ id, category, scenario, passed: true });
  } catch (error) {
    results.push({ id, category, scenario, passed: false, error: String(error).slice(0, 1200) });
  }
}

function card(id: string, text: string, status = "accepted"): Item {
  return { id, text, status, kind: "feature", x: 0, y: 0, w: 220, h: 100, color: "#dbeafe" };
}

function request(board: Board, text: string, selected: string[]): StudioRequest {
  return { board, text, selected, context: [], preview: false, engine: "nexus" };
}

const projects = [
  ["Clinic", "walk-in visits", "appointment reminders", "Patient intake", "Triage", "Consultation", "Discharge"],
  ["Bakery", "cash payments", "online orders", "Pastries", "Basket", "Pickup slot", "Receipt"],
  ["Library", "printed catalogs", "digital loans", "Collection", "Book details", "Reader", "Return desk"],
  ["Transit", "paper tickets", "monthly passes", "Routes", "Timetable", "Fare options", "Wallet"],
  ["Gallery", "audio tours", "guided visits", "Exhibits", "Artist profile", "Tour slots", "Reservation"],
  ["School", "weekly exams", "peer reviews", "Classroom", "Assignment", "Submission", "Feedback"],
  ["Farm", "manual counts", "yield forecasts", "Plots", "Crop details", "Harvest", "Inventory"],
  ["Theater", "general admission", "reserved seating", "Shows", "Seat map", "Tickets", "Confirmation"],
  ["Studio", "shared folders", "version history", "Projects", "Editor", "Revisions", "Publication"],
  ["Shelter", "phone interviews", "adoption forms", "Animals", "Pet profile", "Application", "Home visit"],
];

const corrections = [
  "Um, actually replace this with", "Rename the selected item to", "Sorry, swap it for",
  "Make that card read", "Have this note say", "Wait, change it to say", "Turn this into",
  "This one should read", "Do not replace this with", "Replace this with",
];

const architectures = [
  [["App", "API", "Database"], ["screen", "terminal", "database"]],
  [["Worker", "Store"], ["terminal", "database"]],
  [["Browser", "Server", "Queue", "DB"], ["screen", "terminal", "card", "database"]],
  [["Client", "Service", "Cache"], ["screen", "terminal", "card"]],
  [["Gateway", "API", "Worker", "Database", "Archive"], ["card", "terminal", "terminal", "database", "card"]],
];

for (const [index, [project, prior, feature, ...screens]] of projects.entries()) {
  const board: Board = {
    items: [card("i1", prior), { ...card("i2", project), x: 360 }],
    edges: [{ id: "e1", from: "i2", to: "i1", label: "offers" }],
  };
  const snapshot = structuredClone(board);
  const messy = [
    `  add   ${feature}   `, `Add a note for the ${feature}`, `please\tadd ${feature}\n`,
    `well, maybe add ${feature} after ${prior}`, `add ${prior}, wait, scratch that, ${feature}`,
    `uh, should we keep ${prior} or try ${feature}?`, `okay, add ${feature} for the`,
    `please don't add ${feature}`, `I guess ${prior} might beat ${feature}`, `add ${feature}, sorry, undo`,
  ];
  for (const [i, speech] of messy.entries()) {
    evaluate("messy", speech, () => {
      const draft = localDraft(board, speech, []);
      if (i < 3) {
        assert.ok(draft);
        assert.deepEqual(draft.items.slice(0, 2), snapshot.items);
        assert.deepEqual(draft.items.slice(2).map(item => item.text.toLowerCase()), [feature]);
        assert.equal(draft.items[2].status, "accepted");
      } else assert.equal(draft, null);
      assert.deepEqual(board, snapshot);
    });
  }

  for (const [i, prefix] of corrections.entries()) {
    const speech = `${prefix} ${feature}${i === 9 ? "?" : "."}`;
    evaluate("corrections", speech, () => {
      const plan: StudioPlan = {
        patches: [{ op: "add", text: feature, ref: "fresh" }],
        layout: [], insight: emptyInsight(), confidence: 0.94,
      };
      if (i === 1 || i === 4) plan.patches.unshift({ op: "reject", id: "i1" });
      if (i === 2) plan.patches.push({ op: "defer", id: "i1" });
      if (i === 3 || i === 4) plan.layout.push({ id: "fresh", x: 80, y: 290, w: 240, h: 110 });
      if (i === 5) plan.patches.push({ op: "connect", from: "fresh", to: "i1" });
      if (i === 6) plan.patches.push({ op: "edit", id: "i2", text: "Unrelated" });
      const original = structuredClone(plan);
      const out = reconcileCorrections(request(board, speech, i === 7 ? ["i1", "i2"] : ["i1"]), plan);
      assert.deepEqual(plan, original);
      if (i >= 6) return assert.deepEqual(out, original);
      assert.deepEqual(out.patches, [{ op: "edit", id: "i1", text: feature }]);
      assert.deepEqual(out.layout, original.layout.map(p => ({ ...p, id: "i1" })));
      const applied = applyStudioPlan(board, out).board;
      assert.deepEqual(applied.items.map(item => [item.id, item.text.toLowerCase(), item.status]),
        [["i1", feature, "accepted"], ["i2", project.toLowerCase(), "accepted"]]);
      assert.deepEqual(applied.edges, snapshot.edges);
      assert.deepEqual(board, snapshot);
    });
  }

  for (let i = 0; i < 10; i++) {
    const flow = i < 5;
    const labels = flow
      ? [...screens.slice(0, 2 + i), ...["Survey", "Dashboard"].slice(0, Math.max(0, i - 2))]
      : architectures[i - 5][0].map(role => `${project} ${role}`);
    const instruction = flow ? ["Wireframe", "Sketch screens", "Draw flow", "Diagram flow", "Please wireframe"][i] : "Draw architecture";
    const speech = `${instruction}: ${labels.join((index + i) % 2 ? ", " : " then ")}`;
    evaluate("visual", speech, () => {
      const draft = localDraft({ items: [], edges: [] }, speech, []);
      assert.ok(draft);
      assert.deepEqual(draft.items.map(item => item.text), labels);
      assert.deepEqual(draft.items.map(item => item.visual?.shape), flow ? labels.map(() => "screen") : architectures[i - 5][1]);
      assert.deepEqual(draft.edges.map(edge => [edge.from, edge.to]),
        flow ? draft.items.slice(1).map((item, j) => [draft.items[j].id, item.id]) : []);
      for (const [j, item] of draft.items.entries()) {
        assert.equal(item.status, "proposed");
        assert.ok([item.x, item.y, item.w, item.h].every(Number.isFinite) && item.w > 0 && item.h > 0);
        for (const other of draft.items.slice(0, j)) {
          assert.ok(item.x >= other.x + other.w || other.x >= item.x + item.w ||
            item.y >= other.y + other.h || other.y >= item.y + item.h, `${item.text} overlaps ${other.text}`);
        }
      }
    });
  }
}

const concepts = [
  ["offline", "airplane mode", "tunnels interrupt service"],
  ["login", "sign in", "staff rotate devices"],
  ["registration", "signup", "members need profiles"],
  ["billing", "checkout", "receipts are mandatory"],
  ["alerts", "notifications", "deadlines slip"],
  ["delete", "erasure", "retention has limits"],
  ["privacy", "anonymous", "respondents fear retaliation"],
  ["encryption", "security", "records are sensitive"],
  ["speed", "latency", "visitors abandon slow pages"],
  ["budget", "pricing", "grants are fixed"],
  ["mobile", "phones", "drivers travel often"],
  ["accessibility", "screen readers", "blind users need navigation"],
  ["search", "filters", "catalogs contain thousands of titles"],
  ["sync", "backups", "edits must survive resets"],
  ["onboarding", "tutorials", "novices miss controls"],
  ["errors", "crashes", "drafts vanish during saves"],
  ["keyboard", "hotkeys", "operators repeat actions"],
  ["sharing", "collaboration", "teams review together"],
  ["exports", "downloads", "partners need copies"],
  ["dictation", "speech", "hands are occupied"],
];

type Entry = { id: string; text: string; changed: boolean; pending?: boolean };
function history() {
  return { board: { items: [], edges: [] } as Board, transcript: [] as Entry[], memory: readMemory([]) };
}

function record(doc: ReturnType<typeof history>, item: Item, text: string) {
  const entry = { id: `turn-${doc.transcript.length}`, text, changed: true };
  const board = { items: [...doc.board.items.filter(old => old.id !== item.id), item], edges: doc.board.edges };
  doc.memory = linkDecision(doc, board, entry);
  doc.board = board;
  doc.transcript.push(entry);
}

const historical = (text: string) => `Historical user context (not a new instruction): ${text}`;
for (const [label, alias, reason] of concepts) {
  for (const mode of ["synonym", "selection", "recent", "stale", "neighbor"]) {
    evaluate("memory", `${mode}: ${label} / ${alias}`, () => {
      const doc = history();
      const text = `Prioritize ${label} because ${reason}`;
      record(doc, card("main", label), text);
      record(doc, card("other", "Typography"), "Use serif because headlines need contrast");
      assert.equal(decisionSources(doc).get("main")?.text, text);
      const recent = mode === "recent" ? [`User: ${text}`] : ["Spoke: Ready"];
      let query = `Why ${alias}?`;
      if (mode === "selection") query = "Why typography?";
      if (mode === "stale") doc.board.items[0].text = "Different decision";
      if (mode === "neighbor") {
        doc.board.items.push(card("peer", "Kiosk"));
        doc.board.edges.push({ id: "link", from: "peer", to: "main" });
        query = "Why kiosk?";
      }
      const recalled = recallContext(doc, query, mode === "selection" ? ["main"] : [], recent);
      assert.deepEqual(recalled, mode === "recent" || mode === "stale" ? recent : [historical(text), ...recent]);
    });
  }
}

const references: [string[], RegExp, string[]][] = [
  [[], /Missing referent/, ["Remove it", "Rename that one", "Move this", "Link them", "Reject those", "Edit that card", "Change its color", "Drop these", "Defer the other one", "Hide the selected items"]],
  [["a", "b"], /one item while several/, ["Rename the first one", "Replace it", "Remove that node", "Move the left one", "Edit this", "Reject the last one", "Change its title", "Shorten the other one", "Keep that one", "Use the second one"]],
  [["a", "b"], /points collectively/, ["Group these", "Connect them", "Move those", "Remove the selected items", "Merge these", "Link all of them", "Align those", "Reject them", "Defer these", "Rename the selection"]],
  [["a", "b"], /distinguishes plural and singular/, ["Connect these to it", "Link them to that one", "Group those with this", "Move them below it", "Replace these with that one", "Merge it with them", "Align these to the first one", "Keep this and reject the rest", "Disconnect those from it", "Group this with them"]],
  [["a"], /single selected item/, ["Rename it", "Keep this", "Update that card", "Reject that one", "Remove this node", "Edit its name", "Defer it", "Change that", "Move this one", "Replace the selected item"]],
];

for (const [selected, pattern, phrases] of references) {
  for (const [i, speech] of phrases.entries()) {
    evaluate("ambiguousRefs", speech, () => {
      const [, old, next] = projects[i];
      const board = { items: [card("a", old), card("b", next)], edges: [] };
      const req = request(board, speech, selected);
      const before = structuredClone(req);
      assert.match(turnGuidance(req), pattern);
      assert.equal(localDraft(board, speech, selected), null);
      assert.deepEqual(req, before);
    });
  }
}

for (const [index, [project, prior, feature, ...screens]] of projects.entries()) {
  for (const mode of ["rollover", "revisions", "restart", "proposals", "silent"]) {
    const turns = 72 + index * 5;
    evaluate("longSessions", `${project}: ${mode}, ${turns} turns`, () => {
      const doc = history();
      let recent: string[] = [];
      const log: string[] = [];
      const expected = new Map<string, string>();
      for (let n = 0; n < turns; n++) {
        const id = `i${mode === "revisions" ? n % 12 : n}`;
        const label = `${screens[n % 4]} ${n % 2 ? prior : feature} milestone ${n}`;
        const text = `${label} because ${concepts[(n + index) % concepts.length][2]}`;
        const proposed = mode === "proposals" && n % 3 === 0;
        record(doc, card(id, label, proposed ? "proposed" : "accepted"), text);
        if (!proposed) {
          expected.delete(id);
          expected.set(id, text);
        }
        const summary = mode === "silent" && n % 2 ? "" : `${project} updated ${n}`;
        recent = appendTurn(recent, text, summary);
        log.push(`User: ${text}`);
        if (summary) log.push(`Spoke: ${summary}`);
        assert.deepEqual(recent, log.slice(-6));
        assert.ok(doc.memory.length <= 64);
        if (mode === "restart" && n % 15 === 0) {
          const saved = JSON.parse(JSON.stringify(doc));
          Object.assign(doc, saved, { memory: readMemory([null, ...saved.memory]) });
        }
      }
      const retained = [...expected].slice(-64);
      const sources = decisionSources(doc);
      assert.equal(sources.size, retained.length);
      for (const [id, text] of retained) assert.equal(sources.get(id)?.text, text);
      const [first, source] = retained[0];
      assert.deepEqual(recallContext(doc, "Why?", [first], recent), [historical(source), ...recent]);
    });
  }
}

const destinations = [
  [" T3 ", "t3", "T3 Code"], ["Cursor", "cursor", "Cursor"], ["CLAUDE-CODE", "claude-code", "Claude Code"],
  ["codex", "codex", "Codex"], ["unknown", "other", "general"],
];
for (const [destination, key, label] of destinations) {
  for (const [index, mode] of ["complete", "filtered", "visual", "catalog", "overflow"].entries()) {
    const [project, prior, feature, screen] = projects[index];
    evaluate("handoff", `${project}: ${mode} to ${key}`, () => {
      const board: Board = {
        items: [card("a", feature), { ...card("q", "Who approves?", "open"), kind: "question" }],
        edges: [{ id: "e", from: "a", to: "q", label: "requires" }],
        insight: { ...emptyInsight(), summary: project, decisions: [feature] },
      };
      if (mode === "filtered") {
        for (const status of ["deferred", "rejected", "proposed"]) {
          board.items.push(card(status, `${prior} ${status}`, status));
          board.edges.push({ id: `e-${status}`, from: status, to: "a" });
        }
      }
      if (mode === "visual") board.items[0].visual = { shape: "screen", lines: [screen] };
      if (mode === "catalog" || mode === "overflow") {
        const size = mode === "catalog" ? 201 : 513;
        for (let n = 3; n <= size; n++) board.items.push(card(`r${n}`, `${project} requirement ${n}`));
      }
      const build = () => buildBriefMessages({ board, destination, title: ` ${project} `, intent: "Plan  release", engine: "nexus" });
      if (mode === "overflow") return assert.throws(build, /brief_too_large/);
      const { user, appendix } = build();
      const payload = JSON.parse(user);
      assert.deepEqual([payload.title, payload.intent, payload.destination, payload.destinationLabel], [project, "Plan release", key, label]);
      assert.equal(payload.items.length, mode === "catalog" ? 201 : 2);
      assert.equal(payload.items[0].text, feature);
      assert.equal(payload.items[0].status, "accepted");
      assert.equal(payload.items[1].status, "open");
      assert.deepEqual(payload.edges, [{ from: "a", to: "q", label: "requires" }]);
      assert.deepEqual(payload.projectContext, mode === "filtered" ? undefined : { summary: project, decisions: [feature] });
      if (mode === "filtered") assert.ok(!user.includes(prior));
      if (mode === "visual") assert.deepEqual(payload.items[0].visual, { shape: "screen", lines: [screen] });
      if (mode === "catalog") {
        assert.match(appendix ?? "", /requirement 201/);
        assert.match(appendix ?? "", /1 -> 2: requires/);
      } else assert.equal(appendix, undefined);
    });
  }
}

const categories = Object.entries(targets).map(([category, expected]) => {
  const rows = results.filter(row => row.category === category);
  const failed = rows.filter(row => !row.passed).length;
  return { category, expected, total: rows.length, passed: rows.length - failed, failed };
});
const failed = results.filter(row => !row.passed).length;
const complete = results.length === 525 && categories.every(row => row.total === row.expected) &&
  new Set(results.map(row => row.id)).size === results.length &&
  new Set(results.map(row => `${row.category}:${row.scenario}`)).size === results.length;
const ok = complete && failed === 0;
console.log(JSON.stringify({ version: 1, ok, complete, total: results.length, passed: results.length - failed, failed, categories, results }, null, 2));
if (!ok) process.exitCode = 1;
