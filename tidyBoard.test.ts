import assert from 'node:assert/strict'
import test from 'node:test'
import type { Board, Item } from './model.ts'
import { tidyBoard } from './tidyBoard.ts'

function item(id: string, text: string, x: number, y: number, extra: Partial<Item> = {}): Item {
  return { id, text, x, y, w: 200, h: 90, kind: 'feature', status: 'accepted', color: '#ffffff', ...extra }
}

function assertNoOverlaps(board: Board) {
  for (let i = 0; i < board.items.length; i++) {
    for (let j = i + 1; j < board.items.length; j++) {
      const a = board.items[i], b = board.items[j]
      const separate = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y
      assert.ok(separate, `${a.id} overlaps ${b.id}`)
    }
  }
}

function readingOrder(board: Board) {
  return [...board.items].sort((a, b) => a.y - b.y || a.x - b.x).map(i => i.id)
}

function consecutive(order: string[], ids: string[]) {
  const positions = ids.map(id => order.indexOf(id)).sort((a, b) => a - b)
  return positions[positions.length - 1] - positions[0] === positions.length - 1
}

test('similar and duplicate concepts are clustered next to each other', () => {
  const input: Board = {
    items: [
      item('pay1', 'Payment API', 0, 0),
      item('hire', 'Hiring plan', 400, 200),
      item('login1', 'User login', 900, 500),
      item('pay2', 'Payment webhook', 300, 0),
      item('login2', 'user login!', -200, 300),
      item('login3', 'User login flow', 50, 800),
    ],
    edges: [],
  }
  const result = tidyBoard(input)
  const order = readingOrder(result)
  assert.ok(consecutive(order, ['pay1', 'pay2']))
  assert.ok(consecutive(order, ['login1', 'login2', 'login3']))
  assertNoOverlaps(result)
  assert.equal(tidyBoard(result), result)
})

test('statuses are grouped while preserving every item id and edge', () => {
  const items = [
    item('a1', 'Alpha roadmap', 0, 0),
    item('q1', 'Who owns support?', 50, 50, { status: 'open', kind: 'question' }),
    item('r1', 'Legacy billing', 100, 100, { status: 'rejected' }),
    item('a2', 'Beta roadmap', 150, 150),
    item('q2', 'When is launch?', 200, 200, { status: 'open', kind: 'question' }),
    item('p1', 'Gamma idea', 250, 250, { status: 'proposed' }),
  ]
  const edges = [{ id: 'e1', from: 'a1', to: 'a2', label: 'then' }]
  const input: Board = { items, edges }
  const result = tidyBoard(input)
  assert.deepEqual(result.items.map(i => i.id).sort(), items.map(i => i.id).sort())
  assert.deepEqual(result.edges, edges)
  const order = readingOrder(result)
  assert.ok(consecutive(order, ['q1', 'q2']))
  assert.ok(consecutive(order, ['r1']))
  assert.ok(order.indexOf('r1') > order.indexOf('a1'))
  assertNoOverlaps(result)
  assert.equal(tidyBoard(result), result)
})

test('cleanup aligns shuffled branches under their own parents and centers the root', () => {
  const items = ['root', 'a', 'b', 'c', 'cc', 'aa', 'bb'].map(id => item(id, id, 0, 0))
  const edges = ['a', 'b', 'c'].flatMap(id => [
    { id, from: 'root', to: id }, { id: id + id, from: id, to: id + id },
  ])
  const result = tidyBoard({ items, edges })
  const y = (id: string) => result.items.find(n => n.id === id)!.y
  for (const id of ['a', 'b', 'c']) assert.equal(y(id), y(id + id))
  assert.equal(y('root'), (y('a') + y('c')) / 2)
  assertNoOverlaps(result)
  assert.equal(tidyBoard(result), result)
})

test('connected components form a hierarchy with parents before children', () => {
  const input: Board = {
    items: [
      item('d', 'Deploy', 800, 0),
      item('a', 'Plan', 0, 500),
      item('c', 'Review', 400, 700),
      item('b', 'Build', 200, 100),
      item('x', 'Unrelated', 900, 900),
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b' },
      { id: 'ac', from: 'a', to: 'c' },
      { id: 'bd', from: 'b', to: 'd' },
    ],
  }
  const result = tidyBoard(input)
  const byId = new Map(result.items.map(i => [i.id, i]))
  const a = byId.get('a')!, b = byId.get('b')!, c = byId.get('c')!, d = byId.get('d')!
  assert.ok(a.x + a.w <= b.x && a.x + a.w <= c.x)
  assert.equal(b.x, c.x)
  assert.notEqual(b.y, c.y)
  assert.ok(b.x + b.w <= d.x)
  assert.deepEqual(result.edges, input.edges)
  assertNoOverlaps(result)
  assert.equal(tidyBoard(result), result)
})

test('explicit groups, drawings and labels are preserved without overlap', () => {
  const ink = item('ink', 'Drawing', 10, 10, { kind: 'ink', w: 120, h: 80, visual: { shape: 'sketch', paths: [[0, 0, 100, 100]] } })
  const arrow = item('arrow', 'Arrow', 200, 10, { kind: 'arrow', w: 80, h: 20, binding: { id: 'g1', port: 'left', end: 'end' } })
  const label = item('label', 'Caption', 20, 150, { kind: 'text', w: 150, h: 40 })
  const input: Board = {
    items: [
      ink, arrow, label,
      item('g1', 'Goal', 500, 500, { group: 'pair' }),
      item('g2', 'Sub goal', 700, 560, { group: 'pair' }),
      item('n1', 'Note one', 0, 0),
      item('n2', 'Note two', 30, 20),
    ],
    edges: [{ id: 'e', from: 'g2', to: 'n1' }],
  }
  const result = tidyBoard(input)
  const byId = new Map(result.items.map(i => [i.id, i]))
  assert.deepEqual(byId.get('ink'), ink)
  assert.deepEqual(byId.get('arrow'), arrow)
  assert.deepEqual(byId.get('label'), label)
  assert.equal(byId.get('g2')!.x - byId.get('g1')!.x, 200)
  assert.equal(byId.get('g2')!.y - byId.get('g1')!.y, 60)
  assert.deepEqual(result.edges, input.edges)
  assertNoOverlaps(result)
  assert.equal(tidyBoard(result), result)
})

test('circled notes and framed cards move as units', () => {
  const frame = { id: 'arch', name: 'Architecture' }
  const input: Board = {
    items: [
      item('a', 'Alpha one', 0, 0, { enclosure: 'ring' }),
      item('b', 'Beta two', 900, 700, { enclosure: 'ring' }),
      item('c', 'Gamma three', 40, 600, { frames: [frame] }),
      item('d', 'Delta four', 700, 20, { frames: [frame] }),
      item('x', 'Zeta five', 300, 300),
      item('y', 'Eta six', 500, 400),
      item('z', 'Theta seven', 100, 100),
    ],
    edges: [],
  }
  const result = tidyBoard(input)
  const byId = new Map(result.items.map(i => [i.id, i]))
  const a = byId.get('a')!, b = byId.get('b')!, c = byId.get('c')!, d = byId.get('d')!
  // members keep their relative layout instead of drifting apart
  assert.equal(b.x - a.x, 900)
  assert.equal(b.y - a.y, 700)
  assert.equal(d.x - c.x, 660)
  assert.equal(d.y - c.y, -580)
  // no stranger sits inside the ring or the architecture frame
  const ring = {
    x: Math.min(a.x, b.x) - 9,
    y: Math.min(a.y, b.y) - 9,
    w: Math.abs(b.x - a.x) + a.w + 18,
    h: Math.abs(b.y - a.y) + a.h + 18,
  }
  const framed = {
    x: Math.min(c.x, d.x) - 16,
    y: Math.min(c.y, d.y) - 48,
    w: Math.abs(d.x - c.x) + c.w + 32,
    h: Math.abs(d.y - c.y) + c.h + 64,
  }
  const inside = (s: Item, r: { x: number; y: number; w: number; h: number }) =>
    s.x < r.x + r.w && r.x < s.x + s.w && s.y < r.y + r.h && r.y < s.y + s.h
  for (const id of ['c', 'd', 'x', 'y', 'z']) assert.ok(!inside(byId.get(id)!, ring), `${id} inside ring`)
  for (const id of ['a', 'b', 'x', 'y', 'z']) assert.ok(!inside(byId.get(id)!, framed), `${id} inside frame`)
  assertNoOverlaps(result)
  assert.equal(tidyBoard(result), result)
})

test('groups, circles and frames containing fixed items stay put', () => {
  const frame = { id: 'arch', name: 'Architecture' }
  const pinnedItems: Item[] = [
    item('cap', 'Pair title', 500, 500, { kind: 'text', w: 120, h: 40, group: 'pair' }),
    item('g1', 'Goal one', 500, 560, { group: 'pair' }),
    item('g2', 'Goal two', 720, 560, { group: 'pair' }),
    item('rt', 'Circled caption', 0, 0, { kind: 'text', w: 100, h: 30, enclosure: 'circle' }),
    item('r1', 'Circled one', 0, 60, { enclosure: 'circle' }),
    item('ft', 'Frame label', 0, 800, { kind: 'text', w: 100, h: 30, frames: [frame] }),
    item('f1', 'Boxed one', 0, 860, { frames: [frame] }),
  ]
  const input: Board = {
    items: [
      ...pinnedItems,
      item('n1', 'Free one', 900, 0),
      item('n2', 'Free two', 1200, 300),
      item('n3', 'Free three', 300, 300),
    ],
    edges: [],
  }
  const result = tidyBoard(input)
  const byId = new Map(result.items.map(i => [i.id, i]))
  for (const fixed of pinnedItems) {
    const now = byId.get(fixed.id)!
    assert.equal(now.x, fixed.x, `${fixed.id} x moved`)
    assert.equal(now.y, fixed.y, `${fixed.id} y moved`)
  }
  assertNoOverlaps(result)
  assert.equal(tidyBoard(result), result)
})

test('overlapping group members and large boards are handled efficiently', () => {
  const items: Item[] = [
    item('g1', 'Grouped one', 0, 0, { group: 'g' }),
    item('g2', 'Grouped two', 10, 10, { group: 'g' }),
  ]
  const statuses = ['accepted', 'open', 'proposed', 'rejected']
  for (let i = 0; i < 600; i++) {
    items.push(item(`n${i}`, `Topic ${i % 40} detail ${i}`, (i * 37) % 900, (i * 53) % 700, { status: statuses[i % statuses.length] }))
  }
  const edges = Array.from({ length: 150 }, (_, i) => ({ id: `e${i}`, from: `n${i * 4}`, to: `n${i * 4 + 1}` }))
  const input: Board = { items, edges }
  const started = Date.now()
  const result = tidyBoard(input)
  const elapsed = Date.now() - started
  assert.ok(elapsed < 1500, `took ${elapsed}ms`)
  assert.equal(result.items.length, items.length)
  assert.deepEqual(result.items.map(i => i.id), items.map(i => i.id))
  assert.deepEqual(result.edges, edges)
  assertNoOverlaps(result)
  assert.equal(tidyBoard(result), result)
})
