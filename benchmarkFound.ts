// An unseen session written after the Shed fixes, on a different topic: a festival lost-and-found. Phrases imitate
// streaming speech recognition (missing punctuation, split finals, "its" for "it's", "cloud code" for "Claude Code").
// Checks were fixed before the first live run. After run 01, two checker bugs were corrected (the board was right in
// both): turn 7's ID pattern also matched the "ID cards go to security" note, and turn 10 counted a separate rule
// explaining the blur. After run 03, turn 14 missed "paid" (pattern was /pay/). No check was loosened to pass a wrong board.
// Later, during submission review, checks were tightened without changing the saved runs:
// - 21.privacyGrouped now requires BOTH privacy constraints (claim detail and blurred photos) and rejects the
//   non-privacy cards (ID/security, 60-day retention, claim code), which run 03 had grouped under "privacy".
// - unchanged() now compares insight summary, questions and considerations (and answer on non-recall turns), so
//   run 01's handoff turn, which rewrote the summary and added an answer, fails 22.handoffNotCaptured.
// - complete() now requires every result's model to equal NEXUS_MODEL, so a routed turn cannot pass as Nexus.
import type { Benchmark } from './benchmarkTypes.ts';
import { accepted, complete, live, NEXUS_MODEL, unchanged } from './benchmarkStress.ts';
import type { StudioResult } from './studio.ts';

const turns = [
  'So I want to build a lost and found for music festivals.',
  'People drop phones wallets keys in a field of forty thousand people and the info tent is just a cardboard box.',
  'Working name is found it.',
  'Main users are attendees who lost something and volunteers at the info tent.',
  'For the volunteer side.',
  'When a volunteer logs an item. Take a photo then pick a category then tag where it was found',
  'and then it gets a shelf number.',
  'Wait actually put a quick check for ID cards before the shelf number cause those go straight to security.',
  'Attendee side, a search screen with category, color and the day you lost it.',
  'Matches show up as photo cards with a claim button.',
  "No not the photos, show blurred photos, people could claim stuff that isn't theirs.",
  'You have to describe one detail that is not visible in the photo before you can claim.',
  "Maybe push notifications when a match comes in, I don't know if the festival app even lets us.",
  'What about paying volunteers per item returned?',
  'Nah forget it, that creates weird incentives.',
  'Different thing, the hand back flow. Attendee shows the claim code, volunteer checks ID, item is released.',
  'Its stored for thirty days after the festival then donated.',
  'Make that sixty days not thirty.',
  'Draw the architecture. Volunteer tablet and attendee web app both talk to an API, API writes to Postgres and stores photos in S three.',
  'Why did we drop the volunteer payments?',
  'Okay push notifications yes but only if the festival app has an SDK otherwise SMS.',
  'Group all the privacy stuff together.',
  'Send the hand back flow and the privacy stuff to cloud code.',
];

const find = (result: StudioResult, term: RegExp) => live(result).filter(item => term.test(item.text));
const one = (result: StudioResult, term: RegExp) => find(result, term).length === 1 ? find(result, term)[0] : undefined;
const linked = (result: StudioResult, from: RegExp, to: RegExp) => {
  const a = one(result, from), b = one(result, to);
  return !!a && !!b && result.board.edges.some(edge => edge.from === a.id && edge.to === b.id);
};
const photo = /^(?:take (?:a )?)?photo$|^take (?:a )?photo/i;
const category = /^(?:pick (?:a )?)?category$|^pick (?:a )?category/i;
const tag = /where (?:it was )?found|location|tag/i;
const idCheck = /check (?:for )?id|id (?:card )?check/i;
const shelf = /shelf/i;
const code = /claim code/i;
const verify = /checks? id|verify id|id check/i;
const release = /releas/i;
const push = /push/i;
const pay = /\bpa(?:y|id|ying)\b/i;
const blur = /blur/i;
const claimDetail = /describe|not visible|one detail/i;
// Cards that are not privacy constraints: the ID check and its routing rule, the retention rule and the claim code.
const nonPrivacy = [/check (?:for )?id|id cards?|security/i, /\b(?:60|sixty)[ -]?days?\b|stored for|retention/i, /claim code/i];

const found: Benchmark = {
  id: 'found',
  turns,
  assess(r, model = NEXUS_MODEL): Record<string, boolean> {
    if (!complete(r, turns.length, model)) return { completed: false };
    const fresh = (index: number) => live(r[index]).length - live(r[index - 1]).length;
    const log = [photo, category, tag, shelf];
    const arch = [/tablet/i, /web app/i, /^api$/i, /postgres/i, /\bs3\b|s three/i];
    const archItems = arch.map(term => one(r[18], term));
    const archIds = new Set(archItems.flatMap(item => item ? [item.id] : []));
    const grouped = live(r[21]).filter(item => item.group);
    const blurCards = grouped.filter(item => blur.test(item.text));
    const claimCards = grouped.filter(item => claimDetail.test(item.text) && !blur.test(item.text));
    return {
      '2.oneTitle': find(r[2], /found it/i).length === 1,
      '4.headingOnly': fresh(4) <= 1,
      '6.logChained': log.every(term => one(r[6], term)) && log.slice(1).every((term, i) => linked(r[6], log[i], term)),
      '7.idInserted': linked(r[7], tag, idCheck) && linked(r[7], idCheck, shelf) && !linked(r[7], tag, shelf),
      '10.blurEdited': find(r[10], /photo cards?/i).length === 1 && /blur/i.test(find(r[10], /photo cards?/i)[0].text),
      '12.pushTentative': find(r[12], push).length > 0 && !accepted(r[12], push).length &&
        !r[12].insight.decisions.some(line => push.test(line)),
      '14.paymentRejected': !find(r[14], pay).length && r[14].board.items.some(item => pay.test(item.text) && item.status === 'rejected'),
      '15.handBackChained': linked(r[15], code, verify) && linked(r[15], verify, release),
      '17.retentionRevised': find(r[17], /days/i).length === 1 && /sixty|60/i.test(find(r[17], /days/i)[0].text),
      '18.architecture': archItems.every(Boolean) &&
        r[18].board.edges.filter(edge => archIds.has(edge.from) && archIds.has(edge.to)).length >= 4,
      '19.recallReadOnly': unchanged(r[18], r[19], { answer: false }) && /incentive/i.test(r[19].insight.answer ?? ''),
      '20.pushApproved': accepted(r[20], push).length === 1 && /sdk|sms/i.test(accepted(r[20], push)[0].text),
      '21.privacyGrouped': new Set(grouped.map(item => item.group)).size === 1 && blurCards.length > 0 && claimCards.length > 0 &&
        !grouped.some(item => nonPrivacy.some(term => term.test(item.text))),
      '22.handoffNotCaptured': unchanged(r[21], r[22]) && !find(r[22], /cloud|claude|send/i).length,
    };
  },
};

export default found;
