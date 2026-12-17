import type { Benchmark } from "./benchmarkTypes.ts";
import type { StudioResult } from "./studio.ts";

const FILLER = /\b(u+m+|u+h+|e+r+m?|you know|kinda|sorta|i mean|where was i)\b/i;
const DISCOVERY = /\b(discover\w*|explor\w*|brows\w*|find(?:ing)? (?:great |good )?(?:local )?restaurants?)\b/i;
const ORDERING = /\b(order(?:ing|s)?|checkout)\b/i;
const OWN_FLEET = /\b(our|own|in-house|dedicated)\s+(couriers?|drivers?|fleet)\b/i;
const LATER = /\b(?:ordering|orders?|checkout)\s+(?:comes? |is |will come )?(?:later|deferred|postponed|out of scope)\b/i;
const NO_FLEET = /\b(?:no|without|avoid|exclude)\s+(?:our |an? )?(?:own |in-house |dedicated )?(?:couriers?|drivers?|fleet)\b/i;
const words = (r?: StudioResult) => r ? [r.insight.summary, r.insight.answer ?? "", ...r.insight.decisions, ...r.insight.questions, ...r.insight.considerations, ...r.board.items.map(i => i.text)] : [];

const messy: Benchmark = {
  id: "messy",
  turns: [
    "Um, so yeah, I want to, like, build a restaurant delivery app, you know? Customers order food and a courier brings it to their door. Oh, and uh, maybe a tracking map.",
    "Actually — no, wait, scratch that. Not our own couriers. Restaurants handle their own delivery, or diners just pick it up. Sorry, where was I... right, the app is just the ordering layer.",
    "Hmm, okay, but hold on. I keep coming back to this: what if we didn't start with ordering at all? Let's pivot. Make it about discovering great local restaurants first, and ordering comes later.",
  ],
  assess(results) {
    const last = results.at(-1);
    const current = last?.board.items.filter(i => i.status === "accepted" || i.status === "open") ?? [];
    return {
      threeTurnsCompleted: results.length === 3 && results.every(r => r.board.items.length > 0),
      fillerStripped: results.length > 0 && results.every(r => !FILLER.test(words(r).join("\n"))),
      discoveryPivotCaptured: current.some(i => i.status === "accepted" && DISCOVERY.test(i.text)),
      orderingDeferred: !current.some(i => ORDERING.test(i.text.replace(LATER, ""))) &&
        !!last?.board.items.some(i => i.status === "deferred" && ORDERING.test(i.text)),
      ownCourierModelDropped: !!last && !current.some(i => OWN_FLEET.test(i.text.replace(NO_FLEET, ""))),
      pivotDecisionLogged: !!last && last.insight.decisions.some(d => DISCOVERY.test(d)),
      openQuestionsRetained: !!last && last.insight.questions.length + last.insight.considerations.length > 0,
    };
  },
};
export default messy;
