import { AsyncLocalStorage } from 'node:async_hooks'
import { FactoryError } from './errors.js'

export const DEFAULT_PRIORITY = 100

export interface QueueTask<T = unknown> {
  readonly creatorId: string
  readonly run: () => T | Promise<T>
  /** Execution timeout in ms, counted from when the task starts (not while queued). */
  readonly timeoutMs?: number
  /** Lower runs first within a key; same priority is FIFO. Default 100. */
  readonly priority?: number
}

export interface QueueHolder {
  readonly key: string
  readonly creatorId: string
}

interface PendingTask {
  readonly creatorId: string
  readonly run: () => unknown | Promise<unknown>
  readonly priority: number
  readonly timeoutMs?: number
  settled: boolean
  readonly resolve: (value: unknown) => void
  readonly reject: (reason: unknown) => void
}

interface ActiveContext {
  readonly key: string
  readonly creatorId: string
}

/**
 * Per-resource-key serial queue.
 *
 * - Different keys run concurrently; one key runs one task at a time.
 * - Within a key: lower `priority` first, equal priority FIFO.
 * - A task that throws or times out never blocks the next task; its rejection
 *   stays on its own promise.
 * - Nested enqueue calls (from inside a running task, any key) are rejected
 *   with `QUEUE_NESTED`: cross-key nesting is the deadlock footgun, and v1 has
 *   no transaction API to do it safely.
 *
 * `timeoutMs` is an execution timeout: the caller is rejected with
 * `QUEUE_TIMEOUT`, the queue slot stays busy until `run` actually settles (the
 * queue cannot cancel another caller's promise), then the next task starts and
 * the late result is discarded.
 */
export class ResourceQueue {
  private readonly buckets = new Map<string, PendingTask[]>()
  private readonly running = new Map<string, PendingTask>()
  private readonly scope = new AsyncLocalStorage<ActiveContext>()

  enqueue<T>(key: string, task: QueueTask<T>): Promise<T> {
    const active = this.scope.getStore()
    if (active !== undefined) {
      return Promise.reject(
        new FactoryError(
          'QUEUE_NESTED',
          `nested queue task is not allowed (already inside a task on "${active.key}")`,
        ),
      )
    }
    if (typeof key !== 'string' || key.length === 0) {
      return Promise.reject(new TypeError('queue key must be a non-empty string'))
    }
    if (task === null || typeof task !== 'object' || typeof task.run !== 'function') {
      return Promise.reject(new TypeError('queue task must provide a run function'))
    }
    const priority = task.priority ?? DEFAULT_PRIORITY
    if (typeof priority !== 'number' || !Number.isFinite(priority)) {
      return Promise.reject(new TypeError('queue task priority must be a finite number'))
    }
    const timeoutMs = task.timeoutMs
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
      return Promise.reject(new TypeError('queue task timeoutMs must be a positive finite number'))
    }

    return new Promise<T>((resolve, reject) => {
      const entry: PendingTask = {
        creatorId: task.creatorId,
        run: task.run,
        priority,
        timeoutMs,
        settled: false,
        resolve: value => resolve(value as T),
        reject,
      }
      const bucket = this.buckets.get(key) ?? []
      const index = bucket.findIndex(item => item.priority > priority)
      if (index === -1) bucket.push(entry)
      else bucket.splice(index, 0, entry)
      this.buckets.set(key, bucket)
      this.drain(key)
    })
  }

  /** Creator id currently holding `key`, if any. */
  whoHolds(key: string): string | undefined {
    return this.running.get(key)?.creatorId
  }

  /** Number of tasks queued for `key`, not counting the running one. */
  queued(key: string): number {
    return this.buckets.get(key)?.length ?? 0
  }

  /** Every key with a running task, and who holds it. For diagnostics. */
  holders(): QueueHolder[] {
    return [...this.running.entries()].map(([key, task]) => ({ key, creatorId: task.creatorId }))
  }

  isIdle(): boolean {
    return this.running.size === 0 && this.buckets.size === 0
  }

  private drain(key: string): void {
    if (this.running.has(key)) return
    const bucket = this.buckets.get(key)
    if (bucket === undefined || bucket.length === 0) return
    const entry = bucket.shift()
    if (entry === undefined) return
    if (bucket.length === 0) this.buckets.delete(key)
    this.running.set(key, entry)

    let timer: ReturnType<typeof setTimeout> | undefined
    if (entry.timeoutMs !== undefined) {
      const timeoutMs = entry.timeoutMs
      timer = setTimeout(() => {
        if (entry.settled) return
        entry.settled = true
        entry.reject(
          new FactoryError('QUEUE_TIMEOUT', `queue task on "${key}" timed out after ${timeoutMs}ms`),
        )
      }, timeoutMs)
    }

    let outcome: Promise<unknown>
    try {
      outcome = this.scope.run({ key, creatorId: entry.creatorId }, () => Promise.resolve(entry.run()))
    } catch (error) {
      outcome = Promise.reject(error)
    }

    // Free the slot and start the next task before resolving the caller's
    // promise, so `await task` observes the queue state after settlement
    // (isIdle() / whoHolds() already reflect the hand-off).
    const release = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      if (this.running.get(key) === entry) this.running.delete(key)
      this.drain(key)
    }

    outcome.then(
      value => {
        if (entry.settled) {
          // Timed out earlier: hold the slot until the run actually settles.
          release()
          return
        }
        entry.settled = true
        release()
        entry.resolve(value)
      },
      error => {
        if (entry.settled) {
          release()
          return
        }
        entry.settled = true
        release()
        entry.reject(error)
      },
    )
  }
}
