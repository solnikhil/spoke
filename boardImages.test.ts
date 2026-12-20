import assert from 'node:assert/strict'
import test from 'node:test'

let opens = 0
let mode: 'fail' | 'ok' = 'fail'
const events: string[] = []

function install() {
  Object.assign(globalThis, {
    indexedDB: {
      open: () => {
        opens += 1
        const request: Record<string, unknown> = {}
        queueMicrotask(() => {
          if (mode === 'fail') {
            request.error = new Error('image missing')
            ;(request.onerror as (() => void) | undefined)?.()
            return
          }
          const db = {
            close: () => undefined,
            transaction: () => {
              const tx: Record<string, unknown> = {}
              tx.objectStore = () => ({ get: () => ({ result: new Blob(['x']) }) })
              queueMicrotask(() => (tx.oncomplete as (() => void) | undefined)?.())
              return tx
            },
          }
          request.result = db
          ;(request.onsuccess as (() => void) | undefined)?.()
        })
        return request
      },
    },
    createImageBitmap: async () => ({ bitmap: true }),
    window: { dispatchEvent: (event: Event) => { events.push(event.type); return true } },
  })
}

test('failed image decodes are evicted from pending and remembered, and successes are cached', async () => {
  install()
  const { loadImage } = await import('./boardImages.ts')

  const first = loadImage('bad')
  const shared = loadImage('bad')
  assert.equal(first, shared, 'concurrent loads share one pending promise')
  await assert.rejects(first, /image missing/)
  assert.equal(opens, 1)

  await assert.rejects(loadImage('bad'), /image missing/)
  assert.equal(opens, 1, 'a remembered failure is not retried')

  mode = 'ok'
  await loadImage('good')
  assert.equal(opens, 2)
  await loadImage('good')
  assert.equal(opens, 2, 'a decoded image is served from cache')
  assert.deepEqual(events, ['spoke:image'])
})
