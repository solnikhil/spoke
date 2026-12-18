import assert from 'node:assert/strict'
import test from 'node:test'
import { compose } from './composition.ts'
import type { Board, Item } from './model.ts'
import { tidyBoard, wantsCleanup } from './tidyBoard.ts'

test('cleanup preserves grouped spacing and cyclic relationships, and is stable on repeat', () => {
  assert.ok(wantsCleanup('clean up everything'))
  assert.ok(wantsCleanup('can you just clean up the board'))
  assert.ok(!wantsCleanup('do not clean up everything'))
  assert.ok(!wantsCleanup('add a clean up the board button'))
  const input = {
    items: [{ ...item('a', 'One', 350), group: 'pair' }, { ...item('b', 'Two', 565), group: 'pair' }, item('c', 'Three', 350)],
    edges: [{ id: 'ac', from: 'a', to: 'c' }, { id: 'ca', from: 'c', to: 'a' }],
  }
  const result = tidyBoard(input)
  assert.equal(result.items[1].x - result.items[0].x, 215)
  assert.ok(result.items[2].x >= result.items[1].x + result.items[1].w)
  assert.deepEqual(result.edges, input.edges)
  assert.equal(input.items[0].x, 350)
  assert.equal(tidyBoard(result), result)
})

function item(id: string, text: string, x: number, status = 'accepted'): Item {
  return { id, text, x, y: 300, w: 200, h: 90, kind: status === 'open' ? 'question' : 'feature', status, color: '#ffffff' }
}

const board: Board = {
  items: [
    item('composition-item-1', 'Atlas', -350), item('b', 'Compass', 0), item('c', 'Route', 350),
    item('d', 'Where?', 700, 'open'), item('e', 'Discarded', 1050, 'rejected'),
  ],
  edges: [{ id: 'composition-edge-4', from: 'b', to: 'c' }],
  insight: { summary: 'Trip', decisions: [], questions: ['Where?', 'When?'], considerations: [] },
}

function render(text: string, selected: string[] = [], input = board) {
  const before = structuredClone(input)
  const result = compose(input, text, selected)
  assert.ok(result, text)
  assert.deepEqual(input, before)
  assert.deepEqual(result, compose(input, text, selected))
  assert.deepEqual(result.insight, input.insight)
  assert.deepEqual(result.items.slice(0, input.items.length), input.items)
  assert.deepEqual(result.edges.slice(0, input.edges.length), input.edges)
  const ids = [...result.items, ...result.edges].map(entry => entry.id)
  assert.equal(ids.length, new Set(ids).size)
  const items = result.items.slice(input.items.length)
  const edges = result.edges.slice(input.edges.length)
  for (const node of items) {
    assert.ok(node.visual && ['proposed', 'open'].includes(node.status))
    for (const other of result.items) {
      if (node === other) continue
      assert.ok(node.x + node.w + 24 <= other.x || other.x + other.w + 24 <= node.x ||
        node.y + node.h + 24 <= other.y || other.y + other.h + 24 <= node.y, `${node.text} overlaps ${other.text}`)
    }
  }
  for (const edge of edges) {
    assert.ok(items.some(n => n.id === edge.from) && items.some(n => n.id === edge.to))
    assert.ok(edge.label && edge.from !== edge.to)
  }
  return { items, edges, names: items.map(n => n.text), result }
}

test('concept map distributes branches around a named hub and supports repeated insertion', () => {
  const prompt = 'Draw a concept map about Forests with fungi, trees, water and wildlife'
  const { names, edges, items, result } = render(prompt)
  assert.deepEqual(names, ['Forests', 'fungi', 'trees', 'water', 'wildlife'])
  assert.equal(edges.length, 4)
  assert.ok(edges.every(e => e.from === items[0].id))
  render(prompt, [], result)
  assert.deepEqual(render('Turn the selection into a mind map', ['b', 'c', 'e']).names, ['Concept map', 'Compass', 'Route'])
})

test('journeys and timed milestones remain in the requested order', () => {
  const journey = render('Map the user journey from Visitor to Browse to Reserve to Arrive')
  assert.deepEqual(journey.names, ['Visitor', 'Browse', 'Reserve', 'Arrive'])
  assert.equal(journey.items[0].visual?.shape, 'person')
  assert.equal(journey.edges.length, 3)
  const plan = render('Make a product roadmap: Now: interviews, sketches; Next: pilot; Later: launch')
  assert.deepEqual(plan.names, ['Now', 'Next', 'Later'])
  assert.deepEqual(plan.items[0].visual?.lines, ['interviews', 'sketches'])
  assert.equal(plan.edges.length, 2)
})

test('wireframes keep controls with their own screen', () => {
  const flow = compose({ items: [], edges: [] }, 'Wireframe the checkout flow: cart, sign in, payment, confirmation.', [])
  assert.deepEqual(flow?.items.map(item => item.text), ['cart', 'sign in', 'payment', 'confirmation'])
  const { items, edges, names } = render('Sketch wireframes: Search (Location, Dates, Find) → Results (Map, Filters)')
  assert.deepEqual(names, ['Search', 'Results'])
  assert.deepEqual(items.map(i => i.visual), [
    { shape: 'screen', lines: ['Location', 'Dates', 'Find'] },
    { shape: 'screen', lines: ['Map', 'Filters'] },
  ])
  assert.equal(edges.length, 1)
  assert.deepEqual(render('Wireframe the profile with avatar and name').names, ['profile'])
})

test('architecture preserves forks and reuses the same API', () => {
  const { items, edges, names } = render('Diagram the system architecture: Browser -> API -> Postgres; API publishes to Queue')
  assert.deepEqual(names, ['Browser', 'API', 'Postgres', 'Queue'])
  assert.deepEqual(items.map(i => i.visual?.shape), ['screen', 'terminal', 'database', 'terminal'])
  assert.equal(items[2].x, items[3].x)
  assert.equal(edges.filter(e => e.from === items[1].id).length, 2)
  assert.equal(edges[2].label, 'publishes to')
})

test('ER diagrams keep field names and explicit cardinality without guessing keys', () => {
  const { items, edges } = render('Create an ER diagram: Shop(id, city), Order(total, placed_at); Shop has many Order')
  assert.deepEqual(items.map(i => i.visual), [
    { shape: 'database', lines: ['id', 'city'] },
    { shape: 'database', lines: ['total', 'placed_at'] },
  ])
  assert.deepEqual(edges.map(e => e.label), ['has many'])
  assert.equal(render('ERD: Person, Booking').edges[0].label, 'relation?')
})

test('business canvas has nine independently editable areas with only supplied details', () => {
  const { items } = render('Build a business model canvas: Customers: cyclists; Channels: shops; Revenue: rentals')
  assert.equal(items.length, 9)
  assert.deepEqual(items.find(i => i.text === 'Revenue streams')?.visual?.lines, ['rentals'])
  assert.deepEqual(items.flatMap(i => i.visual?.lines).sort(), ['cyclists', 'rentals', 'shops'])
  assert.ok(render('Draw a lean canvas for City Bikes').names.includes('Problem'))
})

test('comparison retains criteria and makes missing values explicit', () => {
  const { items } = render('Compare Rail vs. Ferry on cost and travel time')
  assert.deepEqual(items[0].visual?.lines, ['Rail | Ferry', 'cost | unknown | unknown', 'travel time | unknown | unknown'])
  assert.deepEqual(render('Compare these', ['b', 'c']).names, ['Comparison', 'Compass', 'Route'])
})

test('unresolved questions combine real open issues with insight or limit to selection', () => {
  const all = render('Show unresolved questions')
  assert.deepEqual(all.names, ['Unresolved questions', 'Where?', 'When?'])
  assert.ok(all.items.slice(1).every(n => n.status === 'open' && n.kind === 'question'))
  assert.deepEqual(render('List open questions', ['d']).names, ['Unresolved questions', 'Where?'])
  assert.deepEqual(render('Map open questions: Who pays? When is launch?').names.slice(1), ['Who pays?', 'When is launch?'])
})

test('ordinary commands, incidental mentions and insufficient inputs fall through', () => {
  for (const text of ['undo', 'add a note about the roadmap', 'connect API to database', 'move the wireframe left',
    'make the wireframe bigger', 'the architecture looks fine', 'do not draw a user journey', 'what is an ERD?',
    'rename roadmap to Launch', 'add roadmap', 'draw the information architecture', 'delete unresolved questions']) {
    assert.equal(compose(board, text, []), null, text)
  }
  for (const text of ['Draw a concept map', 'Compare this', 'Map the user journey', 'Create a system architecture for travel', 'Show unresolved questions']) {
    assert.equal(compose({ items: [], edges: [] }, text, []), null, text)
  }
})
