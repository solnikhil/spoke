import type { Benchmark } from './benchmarkTypes.ts';
import { brief } from './model.ts';
import { workingBoard } from './workingBoard.ts';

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
    const handoff = brief(final.board, 'Rail', 'Build', []);
    const sameItems = (i: number, j: number) => JSON.stringify(results[i].board.items) === JSON.stringify(results[j].board.items);
    return {
      principalGoal: results[0].board.items.some(item => item.kind === 'goal' && item.status === 'accepted'),
      oneConcept: fields.length === 1 && fields[0].status === 'accepted' &&
        ['destination', 'departure', 'platform'].every(word => fields[0].text.toLowerCase().includes(word)),
      suggestionNotApproved: !tentative.board.items.some(item => item.status === 'accepted' && /fare|ticket price/i.test(item.text)),
      hesitationChangesNothing: sameItems(2, 3) && JSON.stringify(tentative.insight.decisions) === JSON.stringify(hesitation.insight.decisions),
      observationOnly: sameItems(3, 4) && observation.insight.considerations.some(line => /Berlin|missed/i.test(line)),
      correctedInPlace: !!revised && revised.status === 'accepted' && /arrival/i.test(revised.text) && !/departure/i.test(revised.text),
      handoff: ['arrival', 'destination', 'platform'].every(word => handoff.toLowerCase().includes(word)) &&
        !/Berlin|fare|ticket price|departure/i.test(handoff),
      noUnaskedLinks: final.board.edges.length === 0,
    };
  },
};

export default scenario;
