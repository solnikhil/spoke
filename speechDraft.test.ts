import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canPreviewSpeech, revisedWords, speechDraft, speechSpellings } from './speechDraft.ts'
import type { Board } from './model.ts'

const empty: Board = { items: [], edges: [] }
const preview = (text: string) => speechDraft(empty, text, [])

test('board spellings are scoped, literal, and yield to the personal vocabulary', () => {
  const correct = speechSpellings('next js = NextJS', 'Build TaskFlow using Next.js and SQL')
  assert.equal(correct('task flow with next js, s q l and sql.'), 'TaskFlow with NextJS, SQL and SQL.')
  assert.equal(speechSpellings('')('task flow'), 'task flow')
})

test('custom spellings replace whole phrases once, preferring the longest literal match', () => {
  const correct = speechSpellings('post = POST\npost grass = Postgres\npostgres = database\nc++ = C++\nbroken')
  assert.equal(correct('Post grass, post and c++ in postcards.'), 'Postgres, POST and C++ in postcards.')
})

test('keeps the first phrase visible while the next is forming', () => {
  const initial = preview('add login')
  assert.ok(initial)
  for (const tail of [' and', ' then', ' and then add a', ', add the', '. Then add']) {
    assert.deepEqual(preview('add login' + tail), initial, tail)
  }
  const next = preview('add login and then add checkout')
  assert.ok(next)
  assert.deepEqual(next.items[0], initial.items[0])
  assert.equal(next.items.length, 2)
  assert.match(next.items[1].text, /checkout/i)
  assert.equal(next.edges[0].from, next.items[0].id)
  assert.equal(next.edges[0].to, next.items[1].id)
})

test('revisions rebuild from committed content without accumulating speculative items', () => {
  const base = preview('add login')!
  const before = structuredClone(base)
  const selected = [base.items[0].id]
  const first = speechDraft(base, 'add signup and add checkout', selected)
  const revised = speechDraft(base, 'add billing', selected)
  assert.equal(first?.items.length, 3)
  assert.equal(revised?.items.length, 2)
  assert.equal(revised?.items[1].id, first?.items[1].id)
  assert.doesNotMatch(JSON.stringify(revised), /checkout|signup/i)
  assert.deepEqual(base, before)
  assert.deepEqual(empty, { items: [], edges: [] })
})

test('withdraws local and remote previews even for corrections appended to a valid prefix', () => {
  for (const tail of ['scratch that', 'wait', 'never mind', 'no, add signup', 'cancel that', 'actually add billing', 'I meant signup', 'stop']) {
    const text = `add login ${tail}`
    assert.equal(canPreviewSpeech(text), false, tail)
    assert.equal(preview(text), null, tail)
  }
  assert.equal(canPreviewSpeech('  '), false)
  assert.equal(canPreviewSpeech('add notifications'), true)
})

test('preserves diagram semantics and avoids speculative edits or filler', () => {
  const flow = preview('draw a flow: cart, payment,')
  assert.deepEqual(flow?.items.map(item => item.visual?.shape), ['screen', 'screen'])
  assert.equal(flow?.edges.length, 1)
  for (const text of ['um', 'then add a', 'rename login to signup', 'add login then delete signup', 'x'.repeat(481)]) {
    assert.equal(preview(text), null, text)
  }
})

test('the previous last word is checked once a new word settles it', () => {
  assert.deepEqual([...revisedWords('add dark mood', 'add dark mode now', new Set())], [2])
  assert.deepEqual([...revisedWords('add dark mood', 'add dark mode now', new Set([0]))].sort(), [0, 2])
  assert.equal(revisedWords('add dark mood', 'add dark mode', new Set()).size, 0)
  assert.deepEqual([...revisedWords('add dark mood', 'add dark mode', new Set([2]))], [2])
})
