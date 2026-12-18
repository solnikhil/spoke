import type { Board } from './model.ts';

type Snapshot = { board: Board };
type Document = { board: Board; past: Snapshot[]; future: Snapshot[]; versions?: Snapshot[] };

const historyKeys = new WeakMap<object, string>();

function pack(doc: Document) {
  const count = [...doc.past, ...doc.future, ...doc.versions ?? []].reduce((sum, { board }) => sum + board.items.length + board.edges.length, 0);
  if (count < 1000) return doc;
  const refs = new Map<string, number>();
  const objects: unknown[] = [];
  const ref = (value: object) => {
    let key = historyKeys.get(value);
    if (key === undefined) {
      key = JSON.stringify(value);
      historyKeys.set(value, key);
    }
    let slot = refs.get(key);
    if (slot === undefined) {
      slot = objects.length;
      refs.set(key, slot);
      objects.push(value);
    }
    return slot;
  };
  const snapshot = ({ board, ...meta }: Snapshot) => ({
    ...meta,
    board: { ...board, items: board.items.map(ref), edges: board.edges.map(ref) },
  });
  return { ...doc, past: doc.past.map(snapshot), future: doc.future.map(snapshot), versions: doc.versions?.map(snapshot), historyObjects: objects };
}

export function serializeWorkspace(state: { boards: Document[]; activeId: string }) {
  return JSON.stringify({ version: 1, boards: state.boards.map(pack), activeId: state.activeId });
}

export function restoreSnapshot(raw: unknown, objects: unknown) {
  if (!Array.isArray(objects) || !raw || typeof raw !== 'object') return raw;
  const { items, edges } = raw as Record<string, unknown>;
  if (!Array.isArray(items) || !Array.isArray(edges)) return null;
  const valid = (id: unknown) => typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < objects.length;
  if (!items.every(valid) || !edges.every(valid)) return null;
  return { ...raw, items: items.map(i => objects[i]), edges: edges.map(i => objects[i]) };
}
