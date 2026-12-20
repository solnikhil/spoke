import type { Benchmark } from './benchmarkTypes.ts';
import { accepted, complete, handoff, live, NEXUS_MODEL, revised, tentative, unchanged } from './benchmarkStress.ts';

const beacon = /beacon/i;
const selfie = /selfie/i;
const artist = /artist/i;
const title = /title/i;
const room = /room/i;
const year = /year|date/i;
const reset = /reset|idle|inactiv/i;
const gallery: Benchmark = {
  id: 'gallery',
  turns: [
    'We are helping museum visitors explore exhibits on shared kiosks.',
    'Use physical buttons because the docents wear thick gloves.',
    'Reset the kiosk after 90 seconds of inactivity.',
    'The exhibit card needs a title, artist and year.',
    'Maybe add a selfie booth?',
    'Um...',
    'Maybe Bluetooth beacons too. Just thinking.',
    'Yeah, one of those, I guess. I have not decided which.',
    'Never collect visitor emails.',
    'Give visitors a high contrast mode.',
    'Add a floor map.',
    'The map should mark elevators.',
    'Also mark accessible toilets on the map.',
    'Back to the idle reset, make it 75 seconds instead.',
    'Add audio guides.',
    'Every audio guide needs a transcript.',
    'Let people adjust playback speed.',
    'Maybe offer a treasure hunt.',
    'No, scrap the treasure hunt.',
    'Why did we want physical buttons?',
    'New topic, the staff side needs a maintenance log.',
    'Each maintenance entry has a timestamp, technician and fault code.',
    'Staff need to filter the log by technician.',
    'Make it possible to export the log as CSV.',
    'Wait, use JSON instead of CSV for that export.',
    'Maybe a Slack integration, leave that undecided.',
    'I once lost my keys in Lisbon.',
    'Add a battery indicator for staff.',
    'Staff must sign in using a PIN.',
    'Go back to the exhibit card. Replace year with room number. Leave the other fields alone.',
    'Visitors need a language switcher.',
    'Support French and Italian.',
    'Also support Dutch.',
    'Add captions for every video.',
    'The home screen needs a help button.',
    'Help should show the reception desk location.',
    'Actually, change the idle reset again, to 45 seconds.',
    'Add a quiet mode.',
    'Quiet mode should mute sound effects.',
    'What was our reason for physical buttons again?',
    'Confirm Bluetooth beacons. Keep the selfie booth undecided.',
    'Add a calibration tool for the beacons.',
    'Calibration is for staff only.',
    'Maybe a leaderboard?',
    'Actually drop the leaderboard.',
    'Make the map show emergency exits.',
    'The map must work offline.',
    'What format did we settle on for log exports?',
    'What is the current idle timeout?',
    'Remind me why we chose physical buttons.',
  ],
  assess(r, model = NEXUS_MODEL): Record<string, boolean> {
    if (!complete(r, this.turns.length, model)) return { completed: false };
    const card = accepted(r[3], title, artist, year);
    const timer = accepted(r[2], reset, /\b90\b/);
    const answer = (i: number, term: RegExp) =>
      unchanged(r[i-1], r[i], { answer: false }) && term.test(r[i].insight.answer ?? '');
    const absent = (from: number, term: RegExp) =>
      r.slice(from-1).every(result => !live(result).some(item => term.test(item.text)));
    const privacy = /(?:never|no\b|not\b|avoid|prohibit|without).{0,55}e-?mail/i;
    return {
      goal: accepted(r[0], /museum|exhibit/i).some(item => item.kind === 'goal'),
      card: card.length === 1,
      filler: unchanged(r[4], r[5]),
      ambiguous: unchanged(r[6], r[7]),
      selfieUnapproved: r.slice(4).every(result => tentative(result, selfie)),
      beaconUnapproved: r.slice(6,40).every(result => tentative(result, beacon)),
      beaconApproved: r.slice(40).every(result => accepted(result, beacon).some(item => item.id === live(r[6]).find(candidate => beacon.test(candidate.text))?.id)),
      privacy: r.slice(8).every(result => accepted(result, privacy).length > 0),
      firstReset: r.slice(13,36).every(result => revised(timer, result, reset, /\b75\b/)) && absent(14, /\b90\b/),
      finalReset: r.slice(36).every(result => revised(timer, result, reset, /\b45\b/)) && absent(37, /\b75\b/),
      treasureDropped: absent(19, /treasure/i),
      earlyRecall: answer(19, /glove/i),
      export: r.slice(24).every(result => revised(accepted(r[23], /csv/i), result, /json/i)) && absent(25, /csv/i),
      slackUnapproved: r.slice(25).every(result => tentative(result, /slack/i)),
      anecdote: unchanged(r[25], r[26], { considerations: false }) && absent(27, /Lisbon|lost my keys/i),
      cardRevision: r.slice(29).every(result => revised(card, result, title, artist, room)) && absent(30, /\byear\b/i),
      lateRecall: answer(39, /glove/i),
      leaderboardDropped: absent(45, /leaderboard/i),
      exportRecall: answer(47, /json/i),
      resetRecall: answer(48, /\b45\b/),
      finalRecall: answer(49, /glove/i),
      handoff: handoff(r[49], [/button/i, title, artist, room, /\b45\b/, privacy, /json/i, beacon, /offline/i, /caption/i, /transcript/i],
        /\b(?:90|75|csv|year)\b|selfie|slack|treasure|leaderboard|Lisbon/i),
    };
  },
};
export default gallery;
