// Concurrency gate for one-time refresh reads.
//
// Concurrent refreshes for the same account identity run once; the second caller receives
// the same in-flight result. Successful results are replayed briefly; failures are not cached.

const DEFAULT_REPLAY_MS = 60_000

export function createRefreshLock({ replayMs = DEFAULT_REPLAY_MS, now = Date.now } = {}) {
  if (typeof replayMs !== "number" || !Number.isFinite(replayMs) || replayMs < 0) {
    throw new TypeError(`createRefreshLock: replayMs must be a non-negative finite number, got ${replayMs}`)
  }
  const inflight = new Map()
  const replay = new Map()

  function assertKey(key) {
    if (typeof key !== "string" || key.trim() === "") {
      throw new TypeError("refresh lock key must be a non-empty credential identity")
    }
  }

  function sweep() {
    const at = now()
    let removed = 0
    for (const [key, entry] of replay) {
      if (entry.expiresAt <= at) {
        replay.delete(key)
        removed += 1
      }
    }
    return removed
  }

  return {
    run(key, fn) {
      assertKey(key)
      if (typeof fn !== "function") throw new TypeError("refresh lock fn must be a function")
      sweep()
      const cached = replay.get(key)
      if (cached) {
        if (cached.expiresAt > now()) return Promise.resolve(cached.value)
        replay.delete(key)
      }
      const pending = inflight.get(key)
      if (pending) return pending
      let task = Promise.resolve()
        .then(fn)
        .then((value) => {
          replay.set(key, { value, expiresAt: now() + replayMs })
          return value
        })
      task = task.finally(() => {
        if (inflight.get(key) === task) inflight.delete(key)
      })
      inflight.set(key, task)
      return task
    },

    clear(key) {
      assertKey(key)
      replay.delete(key)
    },

    sweep,

    get size() {
      return replay.size
    },

    get pending() {
      return inflight.size
    },
  }
}
