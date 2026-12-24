// Per-account pacing, rate-limit cooldown and risk-control exponential backoff.
//
// Kbot accounts are isolated by utdId: one account hitting 429/403 must not freeze the
// others. Cooldowns are kept local so host retries do not hammer upstream during the
// window; Retry-After is still returned to the host unchanged.
//
// The same object also carries an in-flight concurrency limit per account (default 4,
// below the manifest's host-side maxConcurrency of 16): the trial quota windows are small
// (5h 540 / week 1200), so 16 in flight makes the account 429 itself. Extra requests queue
// up to queueWaitMs; past that they get a local 429 with Retry-After. Quota-exhausted
// errors (402 / insufficient) never start a cooldown and never lower the streak.

function envNumber(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw === "") return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

export const DEFAULT_MIN_INTERVAL_MS = 0
export const DEFAULT_RISK_COOLDOWN_MS = 30_000
export const DEFAULT_MAX_RISK_COOLDOWN_MS = 10 * 60_000
export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 30_000
export const DEFAULT_MAX_RATE_LIMIT_COOLDOWN_MS = 60_000
export const DEFAULT_MAX_INFLIGHT = 4
export const DEFAULT_QUEUE_WAIT_MS = 120_000

/** Gate width: never more than the manifest's host-side maxConcurrency, never more than 4. */
export function defaultMaxInflight(manifestLimit = DEFAULT_MAX_INFLIGHT) {
  const declared = Math.trunc(Number(manifestLimit))
  if (!Number.isFinite(declared) || declared <= 0) return DEFAULT_MAX_INFLIGHT
  return Math.min(DEFAULT_MAX_INFLIGHT, Math.max(1, declared))
}

export function retryAfterMs(value, now = Date.now) {
  if (value === undefined || value === null) return 0
  const raw = String(value).trim()
  if (!raw) return 0
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Math.max(0, Math.ceil(Number(raw) * 1000))
  const at = Date.parse(raw)
  if (Number.isNaN(at)) return 0
  return Math.max(0, at - now())
}

function abortReasonOf(signal) {
  if (signal?.reason !== undefined) return signal.reason
  return new DOMException("The operation was aborted.", "AbortError")
}

export function sleepWithSignal(ms, signal, sleep) {
  if (signal?.aborted) return Promise.reject(abortReasonOf(signal))
  if (!(ms > 0)) return Promise.resolve()
  if (typeof sleep === "function") return Promise.resolve(sleep(ms))
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      signal?.removeEventListener?.("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(abortReasonOf(signal))
    }
    signal?.addEventListener?.("abort", onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}

export function createRequestGate({
  minIntervalMs = envNumber("KBOT_MIN_INTERVAL_MS", DEFAULT_MIN_INTERVAL_MS),
  riskCooldownMs = envNumber("KBOT_RISK_COOLDOWN_MS", DEFAULT_RISK_COOLDOWN_MS),
  maxRiskCooldownMs = envNumber("KBOT_RISK_COOLDOWN_MAX_MS", DEFAULT_MAX_RISK_COOLDOWN_MS),
  rateLimitCooldownMs = envNumber("KBOT_RATE_LIMIT_COOLDOWN_MS", DEFAULT_RATE_LIMIT_COOLDOWN_MS),
  maxRateLimitCooldownMs = envNumber("KBOT_RATE_LIMIT_COOLDOWN_MAX_MS", DEFAULT_MAX_RATE_LIMIT_COOLDOWN_MS),
  maxInflight = envNumber("KBOT_MAX_INFLIGHT", DEFAULT_MAX_INFLIGHT),
  queueWaitMs = envNumber("KBOT_QUEUE_WAIT_MS", DEFAULT_QUEUE_WAIT_MS),
  now = Date.now,
  sleep = null,
} = {}) {
  const states = new Map()
  const inflightLimit = Math.max(1, Math.trunc(maxInflight) || DEFAULT_MAX_INFLIGHT)
  const waitBudgetMs = Math.max(0, Math.trunc(queueWaitMs))

  function assertKey(key) {
    if (typeof key !== "string" || key.trim() === "") {
      throw new TypeError("request gate key must be a non-empty account identity")
    }
  }

  function stateOf(key) {
    assertKey(key)
    let state = states.get(key)
    if (!state) {
      state = {
        chain: Promise.resolve(),
        lastStartAt: -Infinity,
        rateUntil: 0,
        riskUntil: 0,
        riskStreak: 0,
        riskLastAt: 0,
        active: 0,
        waiters: [],
      }
      states.set(key, state)
    }
    return state
  }

  // Hand a freed slot straight to the head waiter (active stays the same); only when no
  // waiter is left does the count drop. Release is idempotent: a double cancel must not
  // widen the limit.
  function makeRelease(key) {
    let released = false
    return () => {
      if (released) return
      released = true
      const state = stateOf(key)
      while (state.waiters.length > 0) {
        const waiter = state.waiters.shift()
        if (waiter.grant()) return
      }
      state.active = Math.max(0, state.active - 1)
    }
  }

  function activeCooldown(state, at) {
    const riskLeft = Math.max(0, state.riskUntil - at)
    const rateLeft = Math.max(0, state.rateUntil - at)
    if (riskLeft > 0 && riskLeft >= rateLeft) return { kind: "risk_control", left: riskLeft }
    if (rateLeft > 0) return { kind: "rate_limit", left: rateLeft }
    return null
  }

  return {
    async acquire(key, { signal } = {}) {
      if (signal?.aborted) throw abortReasonOf(signal)
      const state = stateOf(key)
      const previous = state.chain
      let release
      state.chain = new Promise((resolve) => {
        release = resolve
      })
      try {
        await previous
        const wait = Math.max(0, state.lastStartAt + minIntervalMs - now())
        if (wait > 0) await sleepWithSignal(wait, signal, sleep)
        state.lastStartAt = now()
      } finally {
        release()
      }
    },

    /**
     * Take an in-flight slot for the account. At most `inflightLimit` upstream requests
     * per account run at once; the rest queue up to `queueWaitMs`, then get busy.
     * Returns { ok: true, release } or { ok: false, reason: "busy" | "canceled", retryAfterSec? }.
     * The slot must be released when the upstream request (stream included) is done.
     */
    async acquireSlot(key, { signal } = {}) {
      if (signal?.aborted) return { ok: false, reason: "canceled" }
      const state = stateOf(key)
      if (state.active < inflightLimit) {
        state.active += 1
        return { ok: true, release: makeRelease(key) }
      }
      return await new Promise((resolve) => {
        const waiter = { done: false, grant: null, resolve }
        let timer = null
        const drop = () => {
          const index = state.waiters.indexOf(waiter)
          if (index >= 0) state.waiters.splice(index, 1)
        }
        const finish = (value) => {
          if (waiter.done) return
          waiter.done = true
          if (timer) clearTimeout(timer)
          signal?.removeEventListener?.("abort", onAbort)
          resolve(value)
        }
        const onAbort = () => {
          drop()
          finish({ ok: false, reason: "canceled" })
        }
        waiter.grant = () => {
          if (waiter.done) return false
          waiter.done = true
          if (timer) clearTimeout(timer)
          signal?.removeEventListener?.("abort", onAbort)
          resolve({ ok: true, release: makeRelease(key) })
          return true
        }
        state.waiters.push(waiter)
        if (waitBudgetMs > 0) {
          timer = setTimeout(() => {
            drop()
            finish({ ok: false, reason: "busy", retryAfterSec: Math.max(1, Math.ceil(waitBudgetMs / 1000)) })
          }, waitBudgetMs)
          timer?.unref?.()
        }
        signal?.addEventListener?.("abort", onAbort, { once: true })
        if (signal?.aborted) onAbort()
      })
    },

    /** Local cooldown check; returns { limited: false } or the blocking response shape. */
    check(key) {
      const state = stateOf(key)
      const at = now()
      const cooldown = activeCooldown(state, at)
      if (!cooldown) return { limited: false }
      const retryAfterSec = Math.max(1, Math.ceil(cooldown.left / 1000))
      if (cooldown.kind === "risk_control") {
        return {
          limited: true,
          kind: "risk_control",
          category: "risk_control",
          status: 503,
          retryAfterSec,
          retryAfterMs: cooldown.left,
          message: `账号风控冷却中，请 ${retryAfterSec} 秒后再试`,
          hint: "上游风控冷却期间不会发送请求，请等待冷却结束后再试，不要并发重试。",
        }
      }
      return {
        limited: true,
        kind: "rate_limit",
        category: "rate_limit",
        status: 429,
        retryAfterSec,
        retryAfterMs: cooldown.left,
        message: `账号限流冷却中，请 ${retryAfterSec} 秒后再试`,
        hint: "上游限流冷却期间不会发送请求，请稍后再试。",
      }
    },

    noteRateLimit(key, retryAfter) {
      const state = stateOf(key)
      const at = now()
      const parsed = retryAfterMs(retryAfter, now)
      const base = parsed > 0 ? parsed : rateLimitCooldownMs
      const cap = Math.max(0, maxRateLimitCooldownMs)
      const cooldown = Math.min(cap, Math.max(1000, base))
      state.rateUntil = Math.max(state.rateUntil, at + cooldown)
      return Math.max(0, state.rateUntil - at)
    },

    noteRisk(key) {
      const state = stateOf(key)
      const at = now()
      if (at - state.riskLastAt > Math.max(riskCooldownMs * 2, 60_000)) state.riskStreak = 0
      state.riskStreak += 1
      state.riskLastAt = at
      const base = Math.max(0, riskCooldownMs)
      const cap = Math.max(base, maxRiskCooldownMs)
      const cooldown = Math.min(cap, base * 2 ** (state.riskStreak - 1))
      state.riskUntil = Math.max(state.riskUntil, at + cooldown)
      return Math.max(0, state.riskUntil - at)
    },

    noteSuccess(key) {
      const state = stateOf(key)
      state.riskStreak = 0
      state.riskLastAt = 0
    },

    inflight(key) {
      const state = stateOf(key)
      return { active: state.active, waiting: state.waiters.length, limit: inflightLimit }
    },

    remaining(key) {
      const state = stateOf(key)
      const cooldown = activeCooldown(state, now())
      return cooldown ? cooldown.left : 0
    },

    reset(key) {
      if (key === undefined) {
        states.clear()
        return
      }
      states.delete(key)
    },

    snapshot(key) {
      const state = stateOf(key)
      return {
        minIntervalMs,
        riskCooldownMs,
        maxRiskCooldownMs,
        rateLimitCooldownMs,
        maxRateLimitCooldownMs,
        lastStartAt: state.lastStartAt,
        rateUntil: state.rateUntil,
        riskUntil: state.riskUntil,
        riskStreak: state.riskStreak,
        maxInflight: inflightLimit,
        queueWaitMs: waitBudgetMs,
        active: state.active,
        waiting: state.waiters.length,
      }
    },
  }
}
