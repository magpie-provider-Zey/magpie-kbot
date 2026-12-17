// Per-account pacing, rate-limit cooldown and risk-control exponential backoff.
//
// Kbot accounts are isolated by utdId: one account hitting 429/403 must not freeze the
// others. Cooldowns are kept local so host retries do not hammer upstream during the
// window; Retry-After is still returned to the host unchanged.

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

function sleepWithSignal(ms, signal, sleep) {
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
  now = Date.now,
  sleep = null,
} = {}) {
  const states = new Map()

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
      }
      states.set(key, state)
    }
    return state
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
      }
    },
  }
}
