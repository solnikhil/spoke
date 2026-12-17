import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localDraft } from './localDraft.ts'
import { interpret } from './model.ts'
import type { Board, Item } from './model.ts'

const item = (id: string, text: string, x: number, y: number): Item => ({
  id, text, x, y, w: 220, h: 96, color: '#dbeafe', kind: 'action', status: 'accepted',
})

const board = (): Board => ({
  items: [item('i1', 'Login', 0, 0), item('i2', 'Teachers assign quizzes', 300, 0)],
  edges: [{ id: 'e1', from: 'i1', to: 'i2' }],
})

const draft = (text: string, b: Board = board(), selected: string[] = []) => localDraft(b, text, selected)

test('the additive latency benchmark gets local feedback without command boilerplate', () => {
  const result = draft('Add a card for the signup form.', { items: [], edges: [] })
  assert.match(result?.items[0].text ?? '', /^signup form/i)
})

test('listed screens stay in sequence and architecture labels never become command fragments', () => {
  const first = draft('Wireframe the checkout flow: cart, sign in, payment, confirmation.', { items: [], edges: [] })
  assert.ok(first)
  assert.deepEqual(first.items.map(item => item.text.toLowerCase()), ['cart', 'sign in', 'payment', 'confirmation'])
  assert.ok(first.items.every(item => item.visual?.shape === 'screen'))
  assert.equal(first.edges.length, 3)
  const next = draft('Now draw the system architecture behind that checkout: shopper, web app, payments API, order database.', first)
  assert.ok(next)
  assert.deepEqual(next.items.slice(4).map(item => item.visual?.shape), ['card', 'screen', 'terminal', 'database'])
  assert.deepEqual(next.edges, first.edges)
  assert.equal(draft('Draw a flow: cart, delete payment'), null)
  assert.equal(draft('Sketch a screen'), null)
})

test('obvious additive command previews one new item and keeps originals intact', () => {
  const b = board()
  const snapshot = JSON.stringify(b)
  const out = draft('add a login screen', b)
  assert.ok(out)
  assert.equal(out.items.length, 3)
  assert.deepEqual(out.items.slice(0, 2), b.items)
  assert.deepEqual(out.edges, b.edges)
  const added = out.items[2]
  assert.equal(added.id, 'i3')
  assert.equal(added.text, 'Add a login screen')
  assert.equal(added.kind, 'feature')
  assert.equal(added.status, 'accepted')
  assert.ok([added.x, added.y, added.w, added.h].every(Number.isFinite))
  assert.equal(JSON.stringify(b), snapshot)
  assert.notEqual(out, b)
})

test('simple spoken concept becomes a new card without touching existing ones', () => {
  const out = draft('also students can upload homework')
  assert.ok(out)
  assert.equal(out.items.length, 3)
  assert.equal(out.items[2].text, 'Students can upload homework')
  assert.equal(out.items[2].status, 'accepted')
  assert.equal(out.items[2].kind, 'action')
  assert.deepEqual(out.edges, board().edges)
})

test('works on an empty board and preserves the board reference contract', () => {
  const empty: Board = { items: [], edges: [] }
  const out = draft('we need dark mode', empty)
  assert.ok(out)
  assert.equal(out.items.length, 1)
  assert.equal(out.items[0].status, 'accepted')
  assert.deepEqual(empty, { items: [], edges: [] })
})

test('selected item anchors placement', () => {
  const out = draft('add a login screen', board(), ['i2'])
  assert.ok(out)
  assert.equal(out.items[2].x, 300 + 220 + 80)
  assert.equal(out.items[2].y, 0)
})

test('caps speculative preview at three new items', () => {
  const out = draft('add login, add signup, add logout, add reset')
  assert.ok(out)
  assert.equal(out.items.length, 5)
  assert.deepEqual(out.items.slice(2).map((i) => i.id), ['i3', 'i4', 'i5'])
  assert.deepEqual(out.items.slice(2).map((i) => i.text), ['Add login', 'Add signup', 'Add logout'])
})

test('preview ids stay stable and deterministic while typing', () => {
  const b = board()
  const a = draft('add login', b)
  const c = draft('add a login screen', b)
  const d = draft('add a login screen', b)
  assert.ok(a && c && d)
  assert.equal(a.items[2].id, c.items[2].id)
  assert.equal(a.items[2].id, 'i3')
  assert.deepEqual(c, d)
  assert.deepEqual(c, localDraft(b, '  add a   login screen  ', []))
  assert.equal(draft('add', b), null)
  assert.equal(draft('add a', b), null)
  assert.equal(draft('add a login screen', b)?.items[2].id, 'i3')
})

test('new edges are kept only when they touch a previewed item', () => {
  const then = draft('then add signup')
  assert.ok(then)
  assert.deepEqual(then.edges[0], board().edges[0])
  assert.deepEqual(then.edges.slice(1), [{ id: 'e2', from: 'i2', to: 'i3', label: 'then' }])
  const chained = draft('add a login screen, add signup')
  assert.ok(chained)
  assert.deepEqual(chained.edges, board().edges)
})

test('corrections and edits never preview', () => {
  for (const text of [
    'wait add a login screen',
    'actually add a login screen',
    'sorry, add a login screen',
    'no, add a login screen',
    'scratch that, add signup',
    'add a login screen instead of signup',
    'add login wait add signup',
    'add login, sorry, add signup',
    'no login',
    'not login',
    'remove the login card',
    'delete that',
    'rename it to home',
    'change the title to signup',
    'make it faster',
    'move the login card to the right',
    'put a search bar on the home page',
    'never add login',
    "don't add login",
    'undo',
    'never mind',
  ]) {
    assert.equal(draft(text), null, text)
  }
})

test('ambiguous instructions and canvas talk never preview', () => {
  for (const text of [
    'add a card',
    'add a note to the board',
    'add a title to the card',
    'add a card for each user',
    'add a link between login and signup',
    'add an arrow from login to signup',
    'connect login to signup',
    'group login and teachers',
    'add it to the login card',
    'add more',
    'add a login -> signup',
    'login -> admin dashboard',
    'login => signup',
    'make the login card bigger',
    "let's brainstorm",
    'tell me a joke',
    'summarize the board',
    'give me some ideas',
    'review pull requests before merging',
    'plan trips for teams',
  ]) {
    assert.equal(draft(text), null, text)
  }
})

test('questions never preview', () => {
  for (const text of [
    'how do we onboard users?',
    'what about dark mode',
    'should teachers grade homework',
    'can users upload files',
    'do students need accounts',
    'add a login screen?',
    'add login, how about signup',
  ]) {
    assert.equal(draft(text), null, text)
  }
})

test('filler, hedges and partial words never preview', () => {
  for (const text of [
    '',
    '   ',
    'um',
    'um, uh',
    'okay so',
    'yeah',
    'yeah yeah',
    'thanks',
    'the',
    'add',
    'add a',
    'add the',
    'users can',
    'dark',
    'teachers should be',
    'maybe we should add dark mode',
    'we could add dark mode',
    'we want notifications later',
    'i think we need dark mode',
    'perhaps export to pdf',
  ]) {
    assert.equal(draft(text), null, JSON.stringify(text))
  }
})

test('no-op, duplicates and oversized input return null', () => {
  assert.equal(draft('teachers assign quizzes'), null)
  assert.equal(draft('login'), null)
  assert.equal(draft('add a login screen ' + 'x'.repeat(600)), null)
  const out = draft('users can upload files, photos, and videos')
  assert.ok(out)
  assert.equal(out.items.length, 4)
  assert.ok(out.items.slice(2).every((i) => i.status === 'accepted'))
})

test('matches interpretation output for accepted additions and rejects edits it would make', () => {
  const b = board()
  const text = 'include a dark mode toggle'
  const expected = interpret(b, text, [])
  const out = draft(text, b)
  assert.ok(out)
  assert.deepEqual(out.items, expected.items)
  assert.deepEqual(out.edges, expected.edges)
  const refused = interpret(b, 'wait add a login screen', [])
  assert.notDeepEqual(refused.items.slice(0, 2), b.items)
  assert.equal(draft('wait add a login screen', b), null)
})

test('boards with rejected and deferred originals are left untouched', () => {
  const b: Board = {
    items: [
      item('i1', 'Login', 0, 0),
      { ...item('i2', 'No ads', 0, 128), kind: 'constraint', status: 'rejected', color: '#e5e7eb' },
      { ...item('i3', 'Sharing', 300, 0), kind: 'note', status: 'deferred', color: '#f3e8ff' },
    ],
    edges: [],
  }
  const out = draft('add a login screen', b)
  assert.ok(out)
  assert.deepEqual(out.items.slice(0, 3), b.items)
  assert.equal(out.items[3].id, 'i4')
})
