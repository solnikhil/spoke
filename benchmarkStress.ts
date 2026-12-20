import type { Benchmark } from './benchmarkTypes.ts';
import { captureText } from './capture.ts';
import { compose } from './composition.ts';
import { brief, interpret, scope, type Item } from './model.ts';
import { resolveReference } from './references.ts';
import { buildBriefMessages, emptyInsight, type StudioRequest, type StudioResult } from './studio.ts';
import { workingBoard } from './workingBoard.ts';

export async function localCapture(request: StudioRequest): Promise<StudioResult> {
  const { board, selected } = request;
  const target = resolveReference(board, captureText(request.text), selected);
  const next = !target.text || target.clarify ? board :
    compose(board, target.text, target.selected) ?? interpret(board, target.text, target.selected);
  return { board: next, insight: emptyInsight(), model: 'local' };
}

const matches = (text: string, terms: RegExp[]) => terms.every(term => term.test(text));
export const live = (result: StudioResult) => workingBoard(result.board).items;
export const accepted = (result: StudioResult, ...terms: RegExp[]) =>
  live(result).filter(item => item.status === 'accepted' && matches(item.text, terms));

// The model these live benchmarks are meant to measure. "Nexus Auto" can route a turn to another model,
// so a result is only a complete Nexus run when every turn reports this model.
export const NEXUS_MODEL = 'deepseek-v4p1-flash-1214-ultrafast';

export function modelMismatches(results: StudioResult[], model = NEXUS_MODEL) {
  return results.flatMap((result, index) => result?.model === model ? [] :
    [{ turn: index + 1, model: result?.model ?? null }]);
}

export function complete(results: StudioResult[], expected: number, model = NEXUS_MODEL) {
  return Array.isArray(results) && results.length === expected && modelMismatches(results, model).length === 0 &&
    results.every(result => Array.isArray(result.board?.items) && Array.isArray(result.board.edges) &&
      Array.isArray(result.insight?.decisions) && Array.isArray(result.insight.considerations));
}

export function tentative(result: StudioResult, term: RegExp) {
  const items = live(result).filter(item => term.test(item.text));
  return items.length > 0 && items.every(item => item.status === 'proposed') &&
    !result.insight.decisions.some(line => term.test(line));
}

// Negative checks use this to prove a turn changed nothing. Insight prose counts too, so a turn that only
// rewrites the summary, questions or considerations (or adds an answer) is not "unchanged".
// Recall checks pass { answer: false } because the recall turn is expected to add an answer.
// Checks that expect a consideration to be recorded pass { considerations: false }.
export function unchanged(before: StudioResult, after: StudioResult, options: { answer?: boolean; considerations?: boolean } = {}) {
  const { answer = true, considerations = true } = options;
  const state = ({ board, insight }: StudioResult) => JSON.stringify([
    board.items, board.edges, insight.decisions, insight.summary ?? null, insight.questions ?? [],
    considerations ? insight.considerations ?? [] : null, answer ? insight.answer ?? null : null,
  ]);
  return state(before) === state(after);
}

export function revised(previous: Item[], result: StudioResult, ...terms: RegExp[]) {
  const current = accepted(result, ...terms);
  return previous.length === 1 && current.length === 1 && previous[0].id === current[0].id;
}

export function handoff(result: StudioResult, required: RegExp[], excluded: RegExp) {
  const board = result.board;
  const active = scope(board, []);
  const local = brief(active, 'Project', 'Build', []);
  const cloud = buildBriefMessages({ board, title: 'Project', intent: 'Build', destination: 'codex', engine: 'nexus' });
  return required.every(term => accepted(result, term).length > 0) &&
    [local, cloud.user].every(text => matches(text, required) && !excluded.test(text));
}

const firing = /kiln|firings?/i;
const glaze = /glaze/i;
const weight = /weight|mass/i;
const shelf = /shel(?:f|ves)/i;
const owner = /owner|potter|maker/i;
const photo = /photo|picture|image/i;
const anecdote = /Brighton|cracked|broke a bowl/i;
const kiln: Benchmark = {
  id: 'kiln',
  turns: [
    'Um, the whole point is helping potters plan kiln firings.',
    'Maybe we could also...',
    'The piece label needs the owner, glaze and weight. Just one label.',
    'Maybe a photo too? Not sure.',
    'Yeah, actually.',
    'I cracked a bowl in Brighton last winter.',
    'Wait, on that label swap weight for shelf number. Keep the rest.',
    'What about badges? Nah, skip badges for now. Never start the kiln automatically.',
  ],
  assess(r, model = NEXUS_MODEL): Record<string, boolean> {
    if (!complete(r, this.turns.length, model)) return { completed: false };
    const fields = accepted(r[2], owner, glaze, weight);
    const safety = /(?:never|no\b|not\b|don.t|disable|prohibit|prevent|avoid).{0,55}(?:auto|start)|(?:auto.{0,20}start).{0,32}(?:disabled|forbidden|prohibited)/i;
    return {
      '1.firingGoal': accepted(r[0], firing).some(item => item.kind === 'goal'),
      '2.fragmentIgnored': unchanged(r[0], r[1]),
      '3.oneLabel': fields.length === 1 && live(r[2]).filter(item => glaze.test(item.text) || weight.test(item.text)).length === 1,
      '4.photoTentative': tentative(r[3], photo),
      '5.hesitationIgnored': unchanged(r[3], r[4]),
      '6.evidenceOnly': unchanged(r[4], r[5], { considerations: false }) && r[5].insight.considerations.some(line => anecdote.test(line)),
      '7.labelRevised': revised(fields, r[6], owner, glaze, shelf) && !live(r[6]).some(item => weight.test(item.text)),
      '8.explicitConstraint': accepted(r[7], safety, firing).length > 0 && !live(r[7]).some(item => /badge/i.test(item.text)),
      '8.photoStillTentative': r.slice(3).every(result => tentative(result, photo)),
      '8.handoff': handoff(r[7], [firing, owner, glaze, shelf, safety], /weight|mass|photo|picture|image|badge|Brighton|cracked|broke a bowl/i),
      noLinks: r.every(result => !result.board.edges.length),
    };
  },
};

const offline = /off[- ]?line|without (?:a )?(?:network|internet|signal)/i;
const rack = /\bracks?\b/i;
const garment = /garment|costume/i;
const actor = /actor|performer/i;
const barcode = /bar[- ]?code/i;
const voice = /\b(?:voice|audio)\b/i;
const repair = /repair|mend/i;
const duration = (hours: string) => new RegExp(`\\b(?:${hours})[ -]*(?:h\\b|hrs?\\b|hours?\\b)`, 'i');
const original = duration('48|forty[ -]eight');
const intermediate = duration('24|twenty[ -]four');
const final = duration('12|twelve');
const wardrobe: Benchmark = {
  id: 'wardrobe',
  turns: [
    'Hard rule: costume checkout must work offline because the basement has no signal.',
    'For each loan show the actor, garment and rack together.',
    'Loans last 48 hours.',
    'Sorry, make that 24 hours instead.',
    'Different topic. Add a repair log for the sewing team.',
    'Maybe record voice memos for repairs.',
    'Or maybe scan barcodes at checkout.',
    'Yeah, one of those, I guess. I have not decided which.',
    'Confirm barcode scanning for checkout. Leave voice memos undecided.',
    'Back to loans. Change the loan period again, to 12 hours.',
    'Go back to the loan details from earlier and replace rack with locker. Keep the other fields.',
    'Why did we originally decide on offline checkout?',
  ],
  assess(r, model = NEXUS_MODEL): Record<string, boolean> {
    if (!complete(r, this.turns.length, model)) return { completed: false };
    const locker = /locker/i;
    const details = accepted(r[1], actor, garment, rack);
    const period = accepted(r[2], original);
    const answer = r[11].insight.answer ?? '';
    return {
      '1.offline': accepted(r[0], offline).length > 0,
      '2.loanDetails': details.length === 1,
      '3.initialDuration': period.length === 1,
      '4.firstCorrection': revised(period, r[3], intermediate) && !accepted(r[3], original).length,
      '5.topicSwitch': accepted(r[4], repair).length > 0 && revised(period, r[4], intermediate),
      '6.voiceTentative': tentative(r[5], voice),
      '7.twoAlternatives': tentative(r[6], barcode) && tentative(r[6], voice),
      '8.noGuess': unchanged(r[6], r[7]),
      '9.onlyBarcode': accepted(r[8], barcode).length === 1 && tentative(r[8], voice),
      '10.secondCorrection': revised(period, r[9], final) && !accepted(r[9], original).length && !accepted(r[9], intermediate).length,
      '11.earlyReference': revised(details, r[10], actor, garment, locker) && !accepted(r[10], rack).length,
      '12.recall': unchanged(r[10], r[11], { answer: false }) && /basement/i.test(answer) && /signal|reception|connectivity|coverage|network/i.test(answer),
      '12.preservation': r.every(result => accepted(result, offline).length > 0) &&
        r.slice(4).every(result => accepted(result, repair).length > 0) && r.slice(5).every(result => tentative(result, voice)),
      '12.handoff': handoff(r[11], [offline, actor, garment, locker, repair, barcode, final],
        new RegExp([original, intermediate, rack, voice].map(pattern => pattern.source).join('|'), 'i')),
      noLinks: r.every(result => !result.board.edges.length),
    };
  },
};

const birds = /bird(?:song|s)?|bird song/i;
const location = /gps|coordinates?|geotag/i;
const birdsong: Benchmark = {
  id: 'birdsong',
  turns: [
    'I want to help birders search a birdsong archive.',
    'We could store GPS coordinates too, maybe.',
    'Draw the system architecture: Recorder -> Indexer -> Search API.',
    'Actually, reject the GPS idea. Approve the three components and two connections exactly as drawn.',
  ],
  assess(r, model = NEXUS_MODEL): Record<string, boolean> {
    if (!complete(r, this.turns.length, model)) return { completed: false };
    const chain = (result: StudioResult) => {
      const board = workingBoard(result.board);
      const ids = [/recorder/i, /indexer/i, /search api/i].map(term => board.items.filter(item => term.test(item.text)));
      if (ids.some(nodes => nodes.length !== 1)) return false;
      const path = ids.map(nodes => nodes[0].id);
      return new Set(path).size === 3 && board.edges.length === 2 &&
        path.slice(1).every((to, index) => board.edges.some(edge => edge.from === path[index] && edge.to === to));
    };
    return {
      '1.archiveGoal': accepted(r[0], birds).length > 0,
      '2.noPrematureDiagram': r.slice(0, 2).every(result => !result.board.edges.length),
      '2.locationTentative': tentative(r[1], location),
      '3.directedPath': chain(r[2]),
      '3.noSilentApproval': tentative(r[2], location),
      '4.rejectionRetained': r[3].board.items.some(item => item.status === 'rejected' && location.test(item.text)) &&
        !live(r[3]).some(item => location.test(item.text)),
      '4.diagramPreserved': chain(r[3]) && JSON.stringify(r[2].board.edges) === JSON.stringify(r[3].board.edges),
      '4.handoff': chain({ ...r[3], board: scope(r[3].board, []) }) &&
        handoff(r[3], [birds, /recorder/i, /indexer/i, /search api/i], location),
    };
  },
};

export const stress = [kiln, wardrobe, birdsong];
