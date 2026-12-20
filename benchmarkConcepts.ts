import type { Benchmark } from './benchmarkTypes.ts';
import { brief, scope } from './model.ts';
import { buildBriefMessages } from './studio.ts';
import { workingBoard } from './workingBoard.ts';

const fare = /\b(?:fares?|ticket prices?)\b/i;
const updated = (text: string) => ['destination', 'arrival', 'platform'].every(word => text.toLowerCase().includes(word));

const scenario: Benchmark = {
  id: 'concepts',
  turns: [
    'The main goal is to help travelers make tight rail connections.',
    'The trip overview must show destination, departure time and platform.',
    'Maybe show the ticket fare too.',
    'Yeah, actually.',
    'I missed a connection in Berlin last week.',
    'Replace departure time in the trip overview with arrival time. Keep the other two fields.',
  ],
  assess(results) {
    const [, initial, tentative, hesitation, observation, final] = results;
    const fields = workingBoard(initial.board).items.filter(item => /destination|departure|platform/i.test(item.text));
    const revised = workingBoard(final.board).items.find(item => item.id === fields[0]?.id);
    const local = brief(scope(final.board, []), 'Rail', 'Build', []);
    const cloud = buildBriefMessages({ board: final.board, title: 'Rail', intent: 'Build', destination: 'codex', engine: 'nexus' });
    const snapshot = (i: number) => JSON.stringify([results[i].board.items, results[i].board.edges, results[i].insight.decisions]);
    const fareItems = workingBoard(tentative.board).items.filter(item => fare.test(item.text));
    return {
      principalGoal: results[0].board.items.some(item => item.kind === 'goal' && item.status === 'accepted'),
      oneConcept: fields.length === 1 && fields[0].status === 'accepted' &&
        ['destination', 'departure', 'platform'].every(word => fields[0].text.toLowerCase().includes(word)),
      suggestionNotApproved: fareItems.length > 0 && fareItems.every(item => item.status === 'proposed') &&
        !tentative.insight.decisions.some(line => fare.test(line)),
      hesitationChangesNothing: snapshot(2) === snapshot(3) && tentative.insight.summary === hesitation.insight.summary,
      observationOnly: snapshot(3) === snapshot(4) && observation.insight.considerations.some(line => /Berlin|missed/i.test(line)),
      correctedInPlace: !!revised && revised.status === 'accepted' && updated(revised.text) && !/departure/i.test(revised.text),
      handoff: [local, cloud.user].every(text => updated(text) && !fare.test(text) && !/Berlin|missed a connection|departure/i.test(text)),
      noUnaskedLinks: results.every(result => result.board.edges.length === 0),
    };
  },
};

export default scenario;
