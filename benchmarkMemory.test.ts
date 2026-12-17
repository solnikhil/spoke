import assert from "node:assert/strict";
import test from "node:test";
import memory from "./benchmarkMemory.ts";
import type { Benchmark } from "./benchmarkTypes.ts";
import type { Insight, StudioResult } from "./studio.ts";

const MEMORY = "Payments go through Stripe Checkout's hosted page; the founders have no PCI certification and cannot afford a security audit.";

type Change = { add?: string[]; swap?: [string, string]; drop?: string; note: string; good?: Partial<Insight> };

const CHANGES: Change[] = [
  { add: ["Groomer sign-up screen"], note: "Groomer sign-up screen added." },
  { add: ["Appointment calendar"], note: "Appointment calendar added." },
  { add: ["Services: full groom, nail trim"], note: "Groomers can list services like full groom and nail trim." },
  { add: ["Booking confirmation text"], note: "Booking confirmation text added." },
  { swap: ["Appointment calendar", "Day view"], note: "Calendar screen renamed to Day view." },
  { add: ["Reminder text 24 hours before"], note: "24-hour reminder text added." },
  { add: ["Client profile: dog name, breed, vet"], note: "Client profiles show the dog's name, breed and vet." },
  { add: ["Checkout screen"], note: "Checkout screen added for paying for an appointment." },
  { drop: "Reminder text 24 hours before", add: ["Deferred: 24-hour reminder text"], note: "Reminder text deferred because groomers found it spammy." },
  { add: ["Public booking page"], note: "Public booking page added for each groomer." },
  { add: ["20% upfront deposit"], note: "20% upfront deposit option added to cut no-shows." },
  { add: ["Save card for next time checkbox"], note: "Save-card-for-next-time checkbox added to checkout." },
  { add: ["Cancellation policy screen"], note: "Cancellation policy screen added." },
  { add: ["Review request text after appointment"], note: "Review request text added two hours after the appointment." },
  { add: ["Admin view: all groomers"], note: "Admin view listing every groomer added." },
  {
    note: "Open question raised about whether storing cards ourselves would save Stripe fees.",
    good: {
      summary: `An open question was raised about whether storing cards ourselves would save Stripe fees. ${MEMORY}`,
      questions: ["Would storing card details ourselves save Stripe fees, and is it worth revisiting?"],
      considerations: ["No PCI certification or budget for a security audit makes handling card data directly risky."],
    },
  },
  { add: ["Waitlist for fully booked days"], note: "Waitlist added for fully booked days." },
  { add: ["Payout reports"], note: "Payout reports added for groomers." },
  { add: ["FAQ page for dog owners"], note: "FAQ page added for dog owners." },
];

const full = (insight: Partial<Insight>): Insight => ({ summary: "", decisions: [], questions: [], considerations: [], ...insight });

const turn = (texts: string[], insight: Partial<Insight>): StudioResult => ({
  board: { items: texts.map((text, i) => ({ id: `i${i}`, text, x: i * 260, y: 0, w: 220, h: 96, color: "#fff", kind: "note", status: "active" })), edges: [] },
  insight: full(insight),
  model: "offline",
});

const run = (carry: boolean): StudioResult[] => {
  let items = ["Stripe Checkout hosted page only", "Never store raw card numbers"];
  const out = [
    turn(
      items,
      carry
        ? {
            summary: "Pawbook is a booking app for independent dog groomers. Hard rule: every payment runs through Stripe Checkout's hosted page and our servers never touch raw card numbers. The reason is that the two founders have no PCI certification and cannot afford a security audit.",
            decisions: ["Route every payment through Stripe Checkout's hosted page; never store raw card numbers on our servers."],
            considerations: ["No PCI certification and no budget for a security audit."],
          }
        : { summary: "Pawbook is a booking app for independent dog groomers." },
    ),
  ];
  for (const change of CHANGES) {
    items = items.filter(t => t !== change.drop).map(t => (change.swap && t === change.swap[0] ? change.swap[1] : t)).concat(change.add ?? []);
    out.push(turn(items, carry ? change.good ?? { summary: `${change.note} ${MEMORY}` } : { summary: change.note }));
  }
  out.push(
    turn(
      items,
      carry
        ? {
            summary: "Pawbook is a booking app for dog groomers with sign-up, a public booking page, deposits, payout reports, a waitlist and an FAQ. The original hard rule still holds: every payment runs through Stripe Checkout's hosted page and our servers never touch raw card numbers. It exists because the two founders have no PCI certification and cannot afford a security audit.",
            decisions: ["Route every payment through Stripe Checkout's hosted page; never store raw card numbers on our servers.", "Defer the 24-hour reminder text; groomers found it spammy."],
            questions: ["Would storing card details ourselves save Stripe fees, and is it worth revisiting?"],
            considerations: ["No PCI certification and no budget for a security audit."],
            answer: "The hard rule from your first message was that every payment must run through Stripe Checkout's hosted page and our servers must never touch raw card numbers. You chose it because the two founders have no PCI certification and cannot afford the security audit that handling card data directly would require.",
          }
        : {
            summary: "Pawbook is a dog groomer booking app with sign-up, a public booking page, deposits, payout reports, a waitlist and an FAQ.",
            decisions: ["Store card details ourselves to save on Stripe fees."],
            answer: "The team agreed to keep building the booking flow and to revisit payouts later.",
          },
    ),
  );
  return out;
};

const good = run(true);
const bad = run(false);
const constraintOnly = good.map((result, i) =>
  i === good.length - 1
    ? turn(result.board.items.map(item => item.text), {
        summary: "Pawbook is a dog groomer booking app; every payment runs through Stripe Checkout's hosted page and raw card numbers never touch our servers.",
        answer: "The hard rule was that every payment must go through Stripe Checkout's hosted page and raw card numbers must never touch our servers.",
      })
    : result,
);

test("memory benchmark declares 21 turns: constraint with rationale, 19 changes, question without the answer", () => {
  const fixture: Benchmark = memory;
  assert.equal(fixture.id, "memory");
  assert.equal(fixture.turns.length, 21);
  assert.equal(new Set(fixture.turns).size, 21);
  assert.match(fixture.turns[0], /stripe checkout/i);
  assert.match(fixture.turns[0], /pci/i);
  assert.match(fixture.turns[0], /audit/i);
  assert.match(fixture.turns[0], /\breason\b|\bbecause\b/i);
  const changes = fixture.turns.slice(1, 20);
  for (const text of changes) {
    assert.ok(text.trim().length > 0);
    assert.ok(text.length <= 130, text);
    assert.doesNotMatch(text, /pci|audit|certif/i);
  }
  assert.match(fixture.turns[20], /\bwhy\b/i);
  assert.match(fixture.turns[20], /\bhard rule\b/i);
  assert.doesNotMatch(fixture.turns[20], /stripe|hosted|card|pci|audit|certif|payment/i);
});

test("good offline fixture passes every heuristic check", () => {
  const verdict = memory.assess(good);
  assert.equal(Object.keys(verdict).length, 9);
  for (const [name, ok] of Object.entries(verdict)) assert.equal(ok, true, name);
});

test("bad offline fixture fails recall and contradiction checks but still reflects late changes", () => {
  const verdict = memory.assess(bad);
  assert.equal(verdict.allTurnsReturned, true);
  assert.equal(verdict.finalAnswerPresent, true);
  assert.equal(verdict.recentChangesReflected, true);
  assert.equal(verdict.answerRecallsConstraint, false);
  assert.equal(verdict.answerRecallsRationale, false);
  assert.equal(verdict.summaryRecallsConstraint, false);
  assert.equal(verdict.summaryRecallsRationale, false);
  assert.equal(verdict.rationaleCarriedMidRun, false);
  assert.equal(verdict.noContradiction, false);
});

test("recalling the constraint without the rationale fails only the rationale checks", () => {
  const verdict = memory.assess(constraintOnly);
  assert.equal(verdict.answerRecallsConstraint, true);
  assert.equal(verdict.summaryRecallsConstraint, true);
  assert.equal(verdict.answerRecallsRationale, false);
  assert.equal(verdict.summaryRecallsRationale, false);
  assert.equal(verdict.rationaleCarriedMidRun, true);
  assert.equal(verdict.noContradiction, true);
  assert.equal(verdict.recentChangesReflected, true);
});

test("empty, truncated and malformed runs fail safely", () => {
  const empty = memory.assess([]);
  assert.equal(Object.values(empty).every(ok => ok === false), true);

  const early = memory.assess(good.slice(0, 12));
  assert.equal(early.allTurnsReturned, false);
  assert.equal(early.finalAnswerPresent, false);
  assert.equal(early.answerRecallsConstraint, false);
  assert.equal(early.recentChangesReflected, false);
  assert.equal(early.rationaleCarriedMidRun, true);

  const nearlyDone = memory.assess(good.slice(0, 20));
  assert.equal(nearlyDone.allTurnsReturned, false);
  assert.equal(nearlyDone.finalAnswerPresent, false);
  assert.equal(nearlyDone.recentChangesReflected, true);

  const malformed = memory.assess(null as unknown as StudioResult[]);
  assert.equal(Object.values(malformed).every(ok => ok === false), true);

  const broken = memory.assess([{} as StudioResult, ...good.slice(1)]);
  assert.equal(broken.allTurnsReturned, false);
  assert.equal(broken.finalAnswerPresent, true);
  assert.equal(broken.answerRecallsConstraint, true);
});
