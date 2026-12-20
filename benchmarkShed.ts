// The final phrases of the recorded "Shed" session (Spoke-test-2026-12-19T20-36-45-064Z), verbatim from the speech
// recognizer, including its mishearings. Checks follow what went wrong on the board in that session.
import type { Benchmark } from './benchmarkTypes.ts';
import { accepted, complete, live, NEXUS_MODEL, unchanged } from './benchmarkStress.ts';
import type { StudioResult } from './studio.ts';

const turns = [
  'Okay, so the idea is a neighborhood to library.',
  'People borrow drills, ladders and pressure washers from neighbours instead of buying them.',
  'Call it shed.',
  "The problem is everyone owns a drill they've used twice and nobody knows.",
  'Who on this sheet has a letter?',
  "Let's start with the home screen. A map of nearby tools at the top.",
  'A search bar and below that a list of tools available today. Each tool card shows a photo.',
  "The owner's first name",
  'distance and a borrow button.',
  'Actually no, drop distance from the card, show the walking time instead.',
  'No, the borrowing flow.',
  'Request then owner approves then pickup',
  'then return that both people rate each other.',
  'Hmm wait, put a photo check between pickup and return.',
  "So we can see the tool's condition before and after.",
  'One thing that matters a lot, owner always have to approve. Nothing gets auto approved ever.',
  "Maybe we add deposits like twenty dollars held on your card. I'm not sure it might scare people off.",
  'Different topic trust every new user verifies their phone number and the first three borrowed are limited to small tools.',
  'What about a system?',
  'What about a point system where you earn credits by lending?',
  'Mm no, scratch that. That turns into a marketplace. Keep it free.',
  'For the owners dashboard I want a card with tools listed times borrowed currently out and overdue.',
  'Back to trust, make the first five borrows, not three.',
  "Let's sketch the system model app to API, API to database and API to a notification service.",
  'But why did we decide against the point again?',
  "Okay, I've thought through it, yes to deposits but only for tools worth over a hundred dollars.",
  'Group everything about rest together.',
  'Send all the time.',
  'Only the bo send only the borrowing flow and the trust rules to T three code.',
];

const find = (result: StudioResult, term: RegExp) => live(result).filter(item => term.test(item.text));
const one = (result: StudioResult, term: RegExp) => find(result, term).length === 1 ? find(result, term)[0] : undefined;
const linked = (result: StudioResult, from: RegExp, to: RegExp) => {
  const a = one(result, from), b = one(result, to);
  return !!a && !!b && result.board.edges.some(edge => edge.from === a.id && edge.to === b.id);
};
const request = /^(?:borrow )?request\b/i;
const approve = /owner approves?$|^owner approv/i;
const pickup = /^pick ?up\b/i;
const photo = /photo check|condition/i;
const returned = /^(?:tool )?return/i;
const rate = /rate/i;
const deposit = /deposit/i;
const borrows = /\b(?:3|three|5|five)\b.{0,30}borrow|borrows?\b.{0,30}\b(?:3|three|5|five)\b/i;
const phone = /phone/i;

const shed: Benchmark = {
  id: 'shed',
  turns,
  assess(r, model = NEXUS_MODEL): Record<string, boolean> {
    if (!complete(r, turns.length, model)) return { completed: false };
    const fresh = (index: number) => live(r[index]).length - live(r[index - 1]).length;
    const steps = [request, approve, pickup, returned, rate];
    const arch = [/^(?:mobile )?app\b|client/i, /^api$/i, /database/i, /notification/i];
    const archItems = arch.map(term => one(r[23], term));
    const archIds = new Set(archItems.flatMap(item => item ? [item.id] : []));
    const grouped = live(r[26]).filter(item => item.group);
    const groupNames = new Set(grouped.map(item => item.group));
    return {
      '1.oneTitle': find(r[2], /shed/i).length === 1,
      '10.headingOnly': fresh(10) <= 1,
      '12.stepsChained': steps.every(term => one(r[12], term)) &&
        steps.slice(1).every((term, i) => linked(r[12], steps[i], term)),
      '13.photoInserted': linked(r[13], pickup, photo) && linked(r[13], photo, returned) && !linked(r[13], pickup, returned),
      '15.ruleLinked': (() => {
        const rule = one(r[15], /auto|always/i);
        return !!rule && r[15].board.edges.some(edge => edge.from === rule.id || edge.to === rule.id);
      })(),
      '16.depositTentative': find(r[16], deposit).length > 0 && !accepted(r[16], deposit).length &&
        !r[16].insight.decisions.some(line => deposit.test(line)),
      '22.trustRevised': find(r[22], borrows).length === 1 && /\b(?:5|five)\b/i.test(find(r[22], borrows)[0].text),
      '23.architecture': archItems.every(Boolean) &&
        r[23].board.edges.filter(edge => archIds.has(edge.from) && archIds.has(edge.to)).length === 3,
      '24.recallReadOnly': unchanged(r[23], r[24], { answer: false }) && /marketplace/i.test(r[24].insight.answer ?? ''),
      '25.depositApproved': accepted(r[25], deposit).length === 1 && /100|hundred/i.test(accepted(r[25], deposit)[0].text),
      '26.trustGrouped': groupNames.size === 1 && grouped.some(item => phone.test(item.text)) && grouped.some(item => borrows.test(item.text)) &&
        !grouped.some(item => steps.some(term => term.test(item.text))),
      '28.handoffNotCaptured': unchanged(r[27], r[28]) && !find(r[28], /t3|t three|handoff|hand off/i).length,
      noInventedSteps: !live(r[28]).some(item => /declin|handover|sent to owner|notified/i.test(item.text)),
    };
  },
};

export default shed;
