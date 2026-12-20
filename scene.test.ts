import assert from 'node:assert/strict'
import test from 'node:test'
import type { Board } from './model.ts'
import { exportPNG } from './scene.ts'

type Call = { name: string; args: unknown[] }

function fakeContext() {
  const calls: Call[] = []
  const state: Record<string, unknown> = { canvas: { width: 1200, height: 800 }, globalAlpha: 1 }
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(_target, prop) {
      if (typeof prop === 'string' && prop in state) return state[prop]
      if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 })
      if (prop === 'measureText') return (text: string) => ({ width: String(text).length * 6 })
      if (prop === 'getLineDash') return () => []
      return (...args: unknown[]) => {
        calls.push({ name: String(prop), args })
        return undefined
      }
    },
    set(_target, prop, value) {
      state[prop as string] = value
      return true
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

test('large board exports still draw edge labels and architecture frames', async () => {
  const probe = fakeContext()
  const frame = { id: 'arch', name: 'Architecture' }
  const board: Board = {
    items: [
      { id: 'a', text: 'Ingest', x: 0, y: 0, w: 200, h: 90, kind: 'feature', status: 'accepted', color: '#ffffff', frames: [frame] },
      { id: 'b', text: 'Store', x: 5800, y: 0, w: 200, h: 90, kind: 'feature', status: 'accepted', color: '#ffffff' },
    ],
    edges: [{ id: 'e', from: 'a', to: 'b', label: 'causes' }],
  }
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => probe.ctx,
    toBlob: (callback: (blob: Blob | null) => void) => callback(new Blob(['png'])),
  }
  Object.assign(globalThis, { document: { createElement: () => canvas } })
  try {
    await exportPNG(board)
  } finally {
    delete (globalThis as Record<string, unknown>).document
  }
  const texts = probe.calls.filter(call => call.name === 'fillText').map(call => String(call.args[0]))
  assert.ok(probe.calls.some(call => call.name === 'strokeRect'), 'frame rectangle must be drawn in the export')
  assert.ok(texts.includes('Architecture'), `frame label missing from export: ${JSON.stringify(texts)}`)
  assert.ok(texts.includes('causes'), `edge label missing from export: ${JSON.stringify(texts)}`)
})
