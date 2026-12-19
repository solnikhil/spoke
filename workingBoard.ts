import type { Board, Item } from './model.ts';

export function retired(item: Item) {
  return item.status === 'rejected' || item.status === 'superseded';
}

export function workingBoard(board: Board, showRetired = false): Board {
  if (showRetired || !board.items.some(retired)) return board;
  const hidden = new Set(board.items.filter(retired).map(item => item.id));
  for (const item of board.items) {
    if (item.binding && hidden.has(item.binding.id)) hidden.add(item.id);
  }
  return {
    ...board,
    items: board.items.filter(item => !hidden.has(item.id)),
    edges: board.edges.filter(edge => !hidden.has(edge.from) && !hidden.has(edge.to)),
  };
}

function mergeVisible<T extends { id: string }>(all: T[], visible: T[], edited: T[]): T[] {
  const shown = new Set(visible.map(row => row.id));
  const updates = new Map(edited.map(row => [row.id, row]));
  const merged: T[] = [];
  for (const row of all) {
    const update = updates.get(row.id);
    if (!shown.has(row.id)) merged.push(row);
    else if (update) merged.push(update);
    updates.delete(row.id);
  }
  return [...merged, ...updates.values()];
}

export function mergeCanvasEdit(full: Board, visible: Board, edited: Board): Board {
  if (visible === full) return edited;
  const items = mergeVisible(full.items, visible.items, edited.items);
  const ids = new Set(items.map(item => item.id));
  const edges = mergeVisible(full.edges, visible.edges, edited.edges)
    .filter(edge => ids.has(edge.from) && ids.has(edge.to));
  return { ...full, items, edges };
}
