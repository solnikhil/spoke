import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreSnapshot, serializeWorkspace } from './workspaceHistory.ts';

test('large histories preserve all successive edits, redo, visual details and original transcript', () => {
  const items = Array.from({ length: 600 }, (_, i) => ({
    id: `i${i}`, text: `Stage ${i}`, status: 'accepted', kind: 'feature', color: '#ffffff',
    x: i * 260, y: 0, w: 230, h: 150, visual: { shape: 'screen' as const, lines: ['Name', 'Continue'] },
  }));
  const history = Array.from({ length: 50 }, (_, i) => ({
    label: `Revision ${i}`, at: i,
    board: { items: [{ ...items[0], text: `Name ${i}` }, ...items.slice(1)], edges: [{ id: 'e1', from: 'i0', to: 'i1' }] },
  }));
  const doc = { id: 'a', board: history[40].board, transcript: [{ text: 'Start here' }], past: history.slice(0, 40), future: history.slice(41) };
  const state = { boards: [doc], activeId: 'a' };
  const encoded = serializeWorkspace(state);
  assert.ok(encoded.length < JSON.stringify(state).length / 10);
  const saved = JSON.parse(encoded).boards[0];
  assert.deepEqual(saved.board, doc.board);
  assert.deepEqual(saved.transcript, doc.transcript);
  for (const key of ['past', 'future'] as const) {
    for (const [i, original] of doc[key].entries()) {
      assert.deepEqual(restoreSnapshot(saved[key][i].board, saved.historyObjects), original.board);
    }
  }
  assert.equal(restoreSnapshot({ items: [-1], edges: [] }, saved.historyObjects), null);
  assert.equal(restoreSnapshot(doc.board, undefined), doc.board);
});
