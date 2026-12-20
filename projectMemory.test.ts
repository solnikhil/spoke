import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate } from './benchmarkRunner.ts';
import { decisionSources, linkDecision, readMemory, recallContext } from './projectMemory.ts';
import { emptyInsight } from './studio.ts';
import type { Board, Item } from './model.ts';

const board: Board = { items: [{ id: 'a', kind: 'constraint', status: 'accepted', text: 'Offline mode', color: '#fff', x: 0, y: 0, w: 200, h: 80 }], edges: [] };
const entry = { id: '1', text: 'Offline mode because tunnels block reception.', changed: true };
const card = (id: string, text: string, extra: Partial<Item> = {}): Item => ({ id, kind: 'decision', status: 'accepted', text, color: '#fff', x: 0, y: 0, w: 200, h: 80, ...extra });
type Turn = { id: string; text: string; changed: boolean; pending?: boolean };
const turn = (id: string, text: string, extra: Partial<Turn> = {}): Turn => ({ id, text, changed: true, ...extra });
const remember = (items: Item[], turns: Turn[], edges: Board['edges'] = [], linked = items.map((_, index) => index)) => ({
  board: { items, edges },
  transcript: turns,
  memory: linked.map(index => ({ itemId: items[index].id, label: items[index].text, entryId: turns[index].id })),
});

test('a verified decision source survives reload but stays out of ordinary turns and retired decisions', () => {
  const memory = linkDecision({ board: { items: [], edges: [] }, transcript: [] }, board, entry);
  const doc = { board, transcript: [entry], memory: readMemory(JSON.parse(JSON.stringify(memory))) };
  assert.match(recallContext(doc, 'Why offline?', [], []).join(), /tunnels/);
  assert.deepEqual(recallContext(doc, 'Add a card', [], []), []);
  assert.deepEqual(recallContext(doc, 'Why offline?', ['b'], []), []);
  for (const change of [{ status: 'rejected' }, { status: 'deferred' }, { text: 'Online only' }]) {
    const edited = { ...doc, board: { items: [{ ...board.items[0], ...change }], edges: [] } };
    assert.deepEqual(recallContext(edited, 'Why offline?', [], []), []);
  }
});

test('recall uses topic words rather than matching substrings or unrelated recent decisions', () => {
  const other = { ...board.items[0], id: 'b', text: 'Payment deadline' };
  const doc = {
    board: { items: [other, ...board.items], edges: [] },
    memory: [{ itemId: 'a', label: 'Offline mode', entryId: '1' }, { itemId: 'b', label: other.text, entryId: '2' }],
    transcript: [entry, { ...entry, id: '2', text: 'Payment deadline because the store closes.' }],
  };
  assert.deepEqual(recallContext(doc, 'What made us plan for no signal?', [], []).map(line => line.includes('tunnels')), [true]);
  assert.equal(recallContext(doc, 'Remind me about billing', [], []).length, 1);
  assert.deepEqual(recallContext(doc, 'Why a line?', [], []), []);
  assert.match(recallContext(doc, 'What did we decide first?', [], [])[0], /tunnels/);
});

test('the runner recalls a reason twenty turns later without replaying the transcript', async () => {
  const turns = [entry.text, ...Array(19).fill('Keep going'), 'Why did we need offline mode?'];
  let calls = 0;
  await evaluate({ id: 'recall', turns, assess: () => ({}) }, async request => {
    calls++;
    if (calls === 21) {
      assert.match(request.context[0], /tunnels/);
      assert.equal(request.context.length, 7);
    }
    return { model: 'fixture', board, insight: { ...emptyInsight(), summary: 'Current state' } };
  });
  assert.equal(calls, 21);
});

test('paraphrased questions reach decisions through shared concepts', () => {
  const items = [card('n', 'Push alerts'), card('d', 'Account deletion'), card('p', 'Privacy first', { kind: 'constraint' }), card('s', 'Instant search')];
  const doc = remember(items, [
    turn('1', 'Push alerts because outages make email too slow.'),
    turn('2', 'Account deletion so that former staff lose access.'),
    turn('3', 'Privacy first due to health data rules.'),
    turn('4', 'Instant search because people abandon slow lookup.'),
  ]);
  assert.match(recallContext(doc, 'Why did we pick notifications?', [], [])[0], /outages/);
  assert.match(recallContext(doc, 'Why do we remove old accounts?', [], [])[0], /former staff/);
  assert.match(recallContext(doc, 'How come we protect private data?', [], [])[0], /health data/);
  assert.match(recallContext(doc, 'Why must lookup feel fast?', [], [])[0], /abandon slow lookup/);
});

test('recall ranks decisions through active neighbors, groups and visual detail', () => {
  const neighbor = card('mode', 'Offline mode', { kind: 'constraint' });
  const linked = card('sync', 'Sync engine');
  const link = remember([linked, neighbor], [turn('1', 'Sync engine because changes queue locally until reception returns.'), turn('2', 'Offline mode because tunnels block reception.')], [{ id: 'e1', from: 'sync', to: 'mode' }], [0]);
  assert.match(recallContext(link, 'Why does it work without internet?', [], [])[0], /queue locally/);
  assert.deepEqual(recallContext({ ...link, board: { ...link.board, items: [linked, { ...neighbor, status: 'rejected' }] } }, 'Why does it work without internet?', [], []), []);

  const conflict = card('conflict', 'Conflict resolution', { group: 'g1' });
  const peer = card('peer', 'Offline mode', { group: 'g1' });
  const grouped = remember([conflict, peer], [turn('1', 'Conflict resolution because the newest edit wins.'), turn('2', 'Offline mode because tunnels block reception.')], [], [0]);
  assert.match(recallContext(grouped, 'Why does it work offline?', [], [])[0], /newest edit/);
  assert.deepEqual(recallContext({ ...grouped, board: { ...grouped.board, items: [conflict, { ...peer, status: 'deferred' }] } }, 'Why does it work offline?', [], []), []);
  assert.match(recallContext(grouped, 'Why does it work offline?', ['conflict'], [])[0], /newest edit/);
  assert.equal(recallContext(grouped, 'Why does it work offline?', ['conflict'], []).length, 1);
  assert.deepEqual(recallContext(grouped, 'Why does it work offline?', ['missing'], []), []);

  const drawn = card('cache', 'Local cache', { visual: { shape: 'database', lines: ['drafts survive without internet'] } });
  const visual = remember([drawn], [turn('1', 'Local cache because drafts must survive crashes.')]);
  assert.match(recallContext(visual, 'Why does it work offline?', [], [])[0], /survive crashes/);
  assert.match(recallContext(visual, 'Why a database?', [], [])[0], /survive crashes/);
  assert.deepEqual(recallContext({ ...visual, board: { ...visual.board, items: [card('cache', 'Local cache')] } }, 'Why does it work offline?', [], []), []);
});

test('rare terms lift an older decision above a large field of common distractors', () => {
  const items = [card('rare', 'Calibration ritual')];
  const turns = [turn('0', 'Calibration ritual because sensors drift in cold rooms.')];
  for (let index = 1; index <= 40; index++) {
    items.push(card(`d${index}`, 'Dashboard layout'));
    turns.push(turn(String(index), 'Dashboard layout because dashboard users scan quickly.'));
  }
  const doc = remember(items, turns);
  const recalled = recallContext(doc, 'Why did we choose the calibration dashboard?', [], []);
  assert.deepEqual(recalled.map(line => line.includes('sensors drift')), [true]);
  assert.match(recallContext(doc, 'Why the dashboard?', [], [])[0], /dashboard users/);
});

test('rationale intent favors a stated reason over a bare mention', () => {
  const items = [card('btn', 'Export button'), card('queue', 'Background queue')];
  const doc = remember(items, [turn('1', 'Export button was requested by sales.'), turn('2', 'Background queue because export froze the browser.')]);
  assert.match(recallContext(doc, 'Why did we add export?', [], [])[0], /froze/);
  assert.match(recallContext(doc, 'Remind me about export', [], [])[0], /sales/);
  assert.deepEqual(recallContext(doc, 'Tell me a story', [], []), []);
});

test('pending, unchanged and unlinked turns stay out while bounds hold', () => {
  const pending = remember(board.items, [turn('1', entry.text, { pending: true })]);
  assert.deepEqual(recallContext(pending, 'Why offline?', [], []), []);
  assert.deepEqual(linkDecision({ board: { items: [], edges: [] }, transcript: [] }, board, turn('1', entry.text, { pending: true })), []);
  assert.deepEqual(linkDecision({ board: { items: [], edges: [] }, transcript: [] }, board, turn('1', entry.text, { changed: false })), []);
  const unlinked = { board, transcript: [entry, turn('2', 'Offline mode because unrelated chatter.')], memory: [{ itemId: 'a', label: 'Offline mode', entryId: '1' }] };
  assert.deepEqual(recallContext(unlinked, 'Why offline?', [], []).map(line => line.includes('unrelated chatter')), [false]);

  const long = remember([card('a', 'Offline mode', { kind: 'constraint' })], [turn('1', `Offline mode because ${'x'.repeat(700)}`)]);
  const line = recallContext(long, 'Why offline?', [], [])[0];
  assert.equal(line, `Historical user context (not a new instruction): ${`Offline mode because ${'x'.repeat(700)}`.slice(0, 540)}`);
  const crowd = remember(Array.from({ length: 6 }, (_, index) => card(`c${index}`, 'Offline mode')), Array.from({ length: 6 }, (_, index) => turn(String(index), `Offline mode because reason ${index}.`)));
  assert.equal(recallContext(crowd, 'Why offline?', [], []).length, 2);
  const many = Array.from({ length: 70 }, (_, index) => ({ itemId: `i${index}`, label: 'L', entryId: String(index) }));
  assert.equal(readMemory(many).length, 64);
  assert.equal(readMemory(many)[0].itemId, 'i6');
});

test('a dropped decision keeps its original reason and ranks original versus drop by the question', () => {
  const sync = card('sync', 'Offline sync', { kind: 'constraint' });
  const original = turn('1', 'Offline sync because crews work in tunnels.');
  const drop = turn('2', 'Drop offline sync.');
  let memory = linkDecision({ board: { items: [], edges: [] }, transcript: [] }, { items: [sync], edges: [] }, original);
  const rejected: Board = { items: [{ ...sync, status: 'rejected' }], edges: [] };
  memory = linkDecision({ board: { items: [sync], edges: [] }, transcript: [original], memory }, rejected, drop);
  const doc = { board: rejected, transcript: [original, drop], memory: readMemory(JSON.parse(JSON.stringify(memory))) };
  assert.equal(decisionSources(doc).size, 1);
  assert.match(recallContext(doc, 'Why did we originally want offline sync?', [], [])[0], /tunnels/);
  assert.match(recallContext(doc, 'Why did we want offline sync?', [], [])[0], /tunnels/);
  assert.match(recallContext(doc, 'Why did we drop offline sync?', [], [])[0], /Drop offline sync/);
  const superseded: Board = { items: [{ ...sync, status: 'superseded' }], edges: [] };
  const swapped = { ...doc, board: superseded };
  assert.match(recallContext(swapped, 'Why did we originally want offline sync?', [], [])[0], /tunnels/);
});
