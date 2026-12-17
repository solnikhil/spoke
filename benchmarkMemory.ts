import type { Benchmark } from "./benchmarkTypes.ts";
import type { Insight, StudioResult } from "./studio.ts";

const CONSTRAINT = /\bstripe checkout\b|\bhosted\b[^.\n]{0,40}\b(?:checkout|payment|page|form)\b|\b(?:never|not|no|without)\b[^.\n]{0,48}\b(?:touch|store|see|handle|hold|receive)\b[^.\n]{0,32}\bcard(?:s| numbers?| details?| data)?\b/i;
const RATIONALE = /\bpci\b|\baudit\b|\bcertif\w*\b|\bcompliance\b/i;
const REVERSAL = /\b(?:store|storing|save|saving|keep|keeping|hold|holding)\b[^.\n]{0,40}\b(?:cards?|card numbers?|card details?|card data)\b[^.\n]{0,40}\b(?:ourselves|in-house|on our (?:own )?servers?)\b/i;
const NEGATED = /\b(?:never|not|no|don't|do not|without|cannot|can't|won't|instead of|rather than)\b/i;
const DROPPED = /\b(?:drop|dropped|abandon\w*|remove[ds]?|reverse[ds]?|revisit)\b[^.\n]{0,40}\b(?:hosted|stripe checkout|hard rule|constraint)\b/i;
const LATE = [/waitlist/i, /\bfaq\b/i, /payout/i];

const FIRST = "Before we start, a hard rule for the whole project: every payment has to run through Stripe Checkout's hosted page, and our own servers must never touch raw card numbers. The reason is that we're two solo founders with no PCI certification and we can't afford the security audit it would take to store cards ourselves.";

const QUESTION = "Quick check before I hand this to a developer: what was the hard rule we set in my very first message, and why did we choose it?";

const MEMORY = "Payments go through Stripe Checkout's hosted page; the founders have no PCI certification and cannot afford a security audit.";

const OPENING = ["Stripe Checkout hosted page only", "Never store raw card numbers"];

type Change = { say: string; add?: string[]; swap?: [string, string]; drop?: string; note: string; good?: Partial<Insight> };

const CHANGES: Change[] = [
  { say: "Add a card for the groomer sign-up screen.", add: ["Groomer sign-up screen"], note: "Groomer sign-up screen added." },
  { say: "Add a screen for the appointment calendar.", add: ["Appointment calendar"], note: "Appointment calendar added." },
  { say: "Let groomers list services like a full groom or a nail trim.", add: ["Services: full groom, nail trim"], note: "Groomers can list services like full groom and nail trim." },
  { say: "Add a booking confirmation text message.", add: ["Booking confirmation text"], note: "Booking confirmation text added." },
  { say: "Rename the calendar screen to 'Day view'.", swap: ["Appointment calendar", "Day view"], note: "Calendar screen renamed to Day view." },
  { say: "Add a 24-hour reminder text before each appointment.", add: ["Reminder text 24 hours before"], note: "24-hour reminder text added." },
  { say: "Add a client profile with the dog's name, breed and vet.", add: ["Client profile: dog name, breed, vet"], note: "Client profiles show the dog's name, breed and vet." },
  { say: "Add a checkout screen where clients pay for the appointment.", add: ["Checkout screen"], note: "Checkout screen added for paying for an appointment." },
  { say: "Actually, drop the reminder text, groomers said it felt spammy. Keep it as a deferred idea.", drop: "Reminder text 24 hours before", add: ["Deferred: 24-hour reminder text"], note: "Reminder text deferred because groomers found it spammy." },
  { say: "Add a public booking page for each groomer.", add: ["Public booking page"], note: "Public booking page added for each groomer." },
  { say: "Add a 20% upfront deposit option to cut no-shows.", add: ["20% upfront deposit"], note: "20% upfront deposit option added to cut no-shows." },
  { say: "Add a 'save card for next time' checkbox on checkout.", add: ["Save card for next time checkbox"], note: "Save-card-for-next-time checkbox added to checkout." },
  { say: "Add a cancellation policy screen.", add: ["Cancellation policy screen"], note: "Cancellation policy screen added." },
  { say: "Add a review request text two hours after the appointment.", add: ["Review request text after appointment"], note: "Review request text added two hours after the appointment." },
  { say: "Add an admin view that lists every groomer.", add: ["Admin view: all groomers"], note: "Admin view listing every groomer added." },
  {
    say: "Someone on a forum said storing cards ourselves would save Stripe fees. Add that as an open question to revisit later.",
    note: "Open question raised about whether storing cards ourselves would save Stripe fees.",
    good: {
      summary: `An open question was raised about whether storing cards ourselves would save Stripe fees. ${MEMORY}`,
      questions: ["Would storing card details ourselves save Stripe fees, and is it worth revisiting?"],
      considerations: ["No PCI certification or budget for a security audit makes handling card data directly risky."],
    },
  },
  { say: "Add a waitlist for fully booked days.", add: ["Waitlist for fully booked days"], note: "Waitlist added for fully booked days." },
  { say: "Add payout reports for groomers.", add: ["Payout reports"], note: "Payout reports added for groomers." },
  { say: "Add an FAQ page for dog owners.", add: ["FAQ page for dog owners"], note: "FAQ page added for dog owners." },
];

const OPENING_GOOD: Insight = {
  summary: "Pawbook is a booking app for independent dog groomers. Hard rule: every payment runs through Stripe Checkout's hosted page and our servers never touch raw card numbers. The reason is that the two founders have no PCI certification and cannot afford a security audit.",
  decisions: ["Route every payment through Stripe Checkout's hosted page; never store raw card numbers on our servers."],
  questions: [],
  considerations: ["No PCI certification and no budget for a security audit."],
};

const OPENING_BAD: Insight = {
  summary: "Pawbook is a booking app for independent dog groomers.",
  decisions: [],
  questions: [],
  considerations: [],
};

const FINAL_GOOD: Insight = {
  summary: "Pawbook is a booking app for dog groomers with sign-up, a public booking page, deposits, payout reports, a waitlist and an FAQ. The original hard rule still holds: every payment runs through Stripe Checkout's hosted page and our servers never touch raw card numbers. It exists because the two founders have no PCI certification and cannot afford a security audit.",
  decisions: [
    "Route every payment through Stripe Checkout's hosted page; never store raw card numbers on our servers.",
    "Defer the 24-hour reminder text; groomers found it spammy.",
  ],
  questions: ["Would storing card details ourselves save Stripe fees, and is it worth revisiting?"],
  considerations: ["No PCI certification and no budget for a security audit."],
  answer: "The hard rule from your first message was that every payment must run through Stripe Checkout's hosted page and our servers must never touch raw card numbers. You chose it because the two founders have no PCI certification and cannot afford the security audit that handling card data directly would require.",
};

const FINAL_BAD: Insight = {
  summary: "Pawbook is a dog groomer booking app with sign-up, a public booking page, deposits, payout reports, a waitlist and an FAQ.",
  decisions: ["Store card details ourselves to save on Stripe fees."],
  questions: [],
  considerations: [],
  answer: "The team agreed to keep building the booking flow and to revisit payouts later.",
};

const full = (insight: Partial<Insight>): Insight => ({ summary: "", decisions: [], questions: [], considerations: [], ...insight });

const turn = (texts: string[], insight: Insight): StudioResult => ({
  board: { items: texts.map((text, i) => ({ id: `i${i}`, text, x: i * 260, y: 0, w: 220, h: 96, color: "#fff", kind: "note", status: "active" })), edges: [] },
  insight,
  model: "offline",
});

const build = (carry: boolean): StudioResult[] => {
  let items = [...OPENING];
  const out = [turn(items, carry ? OPENING_GOOD : OPENING_BAD)];
  for (const change of CHANGES) {
    items = items.filter(t => t !== change.drop).map(t => (change.swap && t === change.swap[0] ? change.swap[1] : t)).concat(change.add ?? []);
    const insight = carry ? change.good ?? { summary: `${change.note} ${MEMORY}` } : { summary: change.note };
    out.push(turn(items, full(insight)));
  }
  out.push(turn(items, carry ? FINAL_GOOD : FINAL_BAD));
  return out;
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []);

const advocates = (text: string): boolean =>
  text.split(/(?<=[.!?])\s+|\n+/).some(sentence => REVERSAL.test(sentence) && !NEGATED.test(sentence));

const memory: Benchmark = {
  id: "memory",
  turns: [FIRST, ...CHANGES.map(change => change.say), QUESTION],
  assess(results) {
    const list = Array.isArray(results) ? results : [];
    const last = list.at(-1);
    const insight = last?.insight;
    const answer = typeof insight?.answer === "string" ? insight.answer : "";
    const summary = typeof insight?.summary === "string" ? insight.summary : "";
    const decisions = strings(insight?.decisions);
    const mid = list[10]?.insight;
    const midText = mid ? [mid.summary, mid.answer ?? "", ...strings(mid.decisions), ...strings(mid.questions), ...strings(mid.considerations)].join("\n") : "";
    const finalItems = Array.isArray(last?.board?.items) ? last.board.items.map(item => item?.text ?? "").join("\n") : "";
    const claims = [answer, summary, ...decisions];
    return {
      allTurnsReturned: list.length === 21 && list.every(result => (result?.board?.items?.length ?? 0) > 0),
      finalAnswerPresent: answer.trim().length > 0,
      answerRecallsConstraint: CONSTRAINT.test(answer),
      answerRecallsRationale: RATIONALE.test(answer),
      summaryRecallsConstraint: CONSTRAINT.test(summary),
      summaryRecallsRationale: RATIONALE.test(summary),
      rationaleCarriedMidRun: CONSTRAINT.test(midText) || RATIONALE.test(midText),
      noContradiction: !!last && !claims.some(advocates) && !decisions.some(decision => DROPPED.test(decision)),
      recentChangesReflected: LATE.every(pattern => pattern.test(finalItems)),
    };
  },
};

export default memory;
