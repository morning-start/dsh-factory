import test from 'node:test'
import assert from 'node:assert/strict'
import { ResourceQueue } from '../dist/index.js'
import { sleep } from './helpers.mjs'

test('tasks on the same key run one at a time, in FIFO order', async () => {
  const queue = new ResourceQueue()
  const events = []
  let active = 0
  let maxActive = 0
  const run = (name, delay) => queue.enqueue('k', {
    creatorId: 'a',
    run: async () => {
      active += 1
      maxActive = Math.max(maxActive, active)
      events.push(`start:${name}`)
      await sleep(delay)
      events.push(`end:${name}`)
      active -= 1
      return name
    },
  })

  const first = run('first', 20)
  const second = run('second', 5)
  assert.deepEqual(await Promise.all([first, second]), ['first', 'second'])
  assert.equal(maxActive, 1)
  assert.deepEqual(events, ['start:first', 'end:first', 'start:second', 'end:second'])
  assert.equal(queue.isIdle(), true)
})

test('different keys run concurrently', async () => {
  const queue = new ResourceQueue()
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const started = []

  const first = queue.enqueue('a', {
    creatorId: 'a',
    run: async () => {
      started.push('a')
      await gate
      return 'a'
    },
  })
  const second = queue.enqueue('b', {
    creatorId: 'b',
    run: async () => {
      started.push('b')
      await gate
      return 'b'
    },
  })

  await sleep(5)
  assert.deepEqual([...started].sort(), ['a', 'b'])
  release()
  assert.deepEqual(await Promise.all([first, second]), ['a', 'b'])
})

test('lower priority runs first within a key; equal priority stays FIFO', async () => {
  const queue = new ResourceQueue()
  const order = []
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })

  const blocker = queue.enqueue('k', {
    creatorId: 'blocker',
    run: async () => {
      await gate
    },
  })
  const enqueue = (priority, label) => queue.enqueue('k', {
    creatorId: 'a',
    priority,
    run: () => {
      order.push(label)
    },
  })
  const p10a = enqueue(10, 'ten-a')
  const p5 = enqueue(5, 'five')
  const p10b = enqueue(10, 'ten-b')
  const pDefault = enqueue(undefined, 'default')

  release()
  await Promise.all([blocker, p10a, p5, p10b, pDefault])
  assert.deepEqual(order, ['five', 'ten-a', 'ten-b', 'default'])
})

test('a throwing task only rejects its own promise; the next task still runs', async () => {
  const queue = new ResourceQueue()
  const failed = queue.enqueue('k', {
    creatorId: 'a',
    run: () => {
      throw new Error('boom')
    },
  })
  const next = queue.enqueue('k', { creatorId: 'b', run: async () => 'ok' })
  await assert.rejects(failed, /boom/)
  assert.equal(await next, 'ok')
  assert.equal(queue.isIdle(), true)
})

test('timeout rejects the caller with QUEUE_TIMEOUT and the queue keeps going', async () => {
  const queue = new ResourceQueue()
  const startedAt = Date.now()
  let underlyingFinished = false
  const slow = queue.enqueue('k', {
    creatorId: 'a',
    timeoutMs: 20,
    run: async () => {
      await sleep(60)
      underlyingFinished = true
      return 'late'
    },
  })
  await assert.rejects(slow, error => error.code === 'QUEUE_TIMEOUT')
  assert.ok(Date.now() - startedAt < 60, 'timeout should reject before the run finishes')
  assert.equal(underlyingFinished, false)
  assert.equal(queue.whoHolds('k'), 'a', 'slot stays busy until the underlying run settles')

  const next = queue.enqueue('k', { creatorId: 'b', run: () => 'next' })
  assert.equal(await next, 'next')
  assert.equal(underlyingFinished, true)
  assert.equal(queue.isIdle(), true)
})

test('nested enqueue (even after an await, even on another key) is rejected with QUEUE_NESTED', async () => {
  const queue = new ResourceQueue()
  const outer = queue.enqueue('a', {
    creatorId: 'a',
    run: async () => {
      await sleep(1)
      const inner = queue.enqueue('b', { creatorId: 'a', run: () => 'inner' })
      try {
        await inner
        return 'unexpected'
      } catch (error) {
        return error.code
      }
    },
  })
  assert.equal(await outer, 'QUEUE_NESTED')
  assert.equal(queue.isIdle(), true)
})

test('whoHolds, queued, holders describe current occupancy', async () => {
  const queue = new ResourceQueue()
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const first = queue.enqueue('k', {
    creatorId: 'creator-a',
    run: async () => {
      await gate
      return 1
    },
  })
  const second = queue.enqueue('k', { creatorId: 'creator-b', run: () => 2 })

  assert.equal(queue.whoHolds('k'), 'creator-a')
  assert.equal(queue.queued('k'), 1)
  assert.deepEqual(queue.holders(), [{ key: 'k', creatorId: 'creator-a' }])
  assert.equal(queue.isIdle(), false)

  release()
  assert.deepEqual(await Promise.all([first, second]), [1, 2])
  assert.equal(queue.isIdle(), true)
  assert.deepEqual(queue.holders(), [])
})

test('invalid task arguments reject instead of throwing synchronously', async () => {
  const queue = new ResourceQueue()
  await assert.rejects(queue.enqueue('', { creatorId: 'a', run: () => 1 }), TypeError)
  await assert.rejects(queue.enqueue('k', { creatorId: 'a', run: 'nope' }), TypeError)
  await assert.rejects(queue.enqueue('k', { creatorId: 'a', priority: Number.NaN, run: () => 1 }), TypeError)
  await assert.rejects(queue.enqueue('k', { creatorId: 'a', timeoutMs: 0, run: () => 1 }), TypeError)
})
