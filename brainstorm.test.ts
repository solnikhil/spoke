import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { exercises, instantiate } from './brainstorm.ts';
import { scope, type Item } from './model.ts';

const skill = readFileSync(new URL('./skills/spoke-brainstorming/SKILL.md', import.meta.url), 'utf8');

test('the facilitator can address every available exercise by a unique ID', () => {
  assert.equal(new Set(exercises.map(ex => ex.id)).size, exercises.length);
  for (const { name, id } of exercises) assert.ok(skill.includes(`${name} \`${id}\``), name);
});

test('a full workshop stays editable, separate and excluded from active scope', () => {
  const existing: Item[] = [];
  for (const exercise of exercises) {
    const board = instantiate(exercise, { x: -123, y: 209 }, existing, 'Test this idea');
    assert.ok(board.items.length > 0);
    assert.deepEqual(scope(board, []), { items: [], edges: [] });
    const ids = new Set(board.items.map(item => item.id));
    assert.equal(ids.size, board.items.length);
    for (const edge of board.edges) {
      assert.ok(ids.has(edge.from) && ids.has(edge.to));
      assert.notEqual(edge.from, edge.to);
    }
    for (const item of board.items) {
      for (const other of existing) {
        assert.notEqual(item.id, other.id);
        assert.ok(item.x >= other.x + other.w || other.x >= item.x + item.w ||
          item.y >= other.y + other.h || other.y >= item.y + item.h,
          `${exercise.name}: ${item.text} overlaps ${other.text}`);
      }
      existing.push(item);
    }
  }
});
