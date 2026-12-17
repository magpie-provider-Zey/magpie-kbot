import test from "node:test"
import assert from "node:assert/strict"

import { createRequestGate, retryAfterMs } from "../src/request-gate.mjs"

function clockGate(options = {}) {
  let now = 1_000_000
  const waits = []
  const gate = createRequestGate({
    now: () => now,
    sleep: async (ms) => { waits.push(ms) },
    ...options,
  })
  return {
    gate,
    waits,
    advance(ms) { now += ms },
    set(value) { now = value },
  }
}

test("retryAfterMs 解析秒数与 HTTP 日期，非法值返回 0", () => {
  const now = Date.parse("2026-12-17T00:00:00Z")
  assert.equal(retryAfterMs("9", () => now), 9000)
  assert.equal(retryAfterMs("1.5", () => now), 1500)
  assert.equal(retryAfterMs("Thu, 17 Dec 2026 00:00:30 GMT", () => now), 30000)
  assert.equal(retryAfterMs("not-a-date", () => now), 0)
  assert.equal(retryAfterMs(undefined, () => now), 0)
  assert.equal(retryAfterMs("", () => now), 0)
})

test("429 冷却按 Retry-After 生效并返回 429 + Retry-After，超长值封顶 60 秒", () => {
  const { gate, advance } = clockGate()
  gate.noteRateLimit("u1", "9")
  const blocked = gate.check("u1")
  assert.equal(blocked.limited, true)
  assert.equal(blocked.kind, "rate_limit")
  assert.equal(blocked.status, 429)
  assert.equal(blocked.retryAfterSec, 9)
  assert.match(blocked.message, /冷却中/)
  assert.equal(gate.remaining("u1"), 9000)
  advance(9001)
  assert.deepEqual(gate.check("u1"), { limited: false })

  const capped = clockGate()
  capped.gate.noteRateLimit("u2", "3600")
  assert.equal(capped.gate.remaining("u2"), 60000)
  assert.equal(capped.gate.check("u2").retryAfterSec, 60)
})

test("429 无 Retry-After 时使用默认冷却，且冷却按账号隔离", () => {
  const { gate, advance } = clockGate()
  gate.noteRateLimit("a", undefined)
  assert.equal(gate.remaining("a"), 30000)
  assert.deepEqual(gate.check("b"), { limited: false })
  advance(30001)
  assert.deepEqual(gate.check("a"), { limited: false })
})

test("403 风控冷却按指数退避，上限 10 分钟，成功清零连击", () => {
  const { gate, advance } = clockGate()
  assert.equal(gate.noteRisk("u"), 30000)
  assert.equal(gate.check("u").status, 503)
  assert.equal(gate.check("u").kind, "risk_control")
  gate.noteRisk("u")
  assert.equal(gate.remaining("u"), 60000)
  gate.noteRisk("u")
  assert.equal(gate.remaining("u"), 120000)
  for (let index = 0; index < 10; index += 1) gate.noteRisk("u")
  assert.equal(gate.remaining("u"), 600000)

  gate.noteSuccess("u")
  advance(700000)
  assert.deepEqual(gate.check("u"), { limited: false })
  assert.equal(gate.noteRisk("u"), 30000)
})

test("风控与限流同时存在时返回较晚结束的冷却", () => {
  const { gate } = clockGate()
  gate.noteRateLimit("u", "10")
  gate.noteRisk("u")
  const blocked = gate.check("u")
  assert.equal(blocked.kind, "risk_control")
  assert.equal(blocked.retryAfterSec, 30)
})

test("最小节流间隔按账号串行等待，可被取消信号中断", async () => {
  const { gate, waits } = clockGate({ minIntervalMs: 250 })
  await gate.acquire("a")
  await gate.acquire("a")
  assert.deepEqual(waits, [250])
  await gate.acquire("b")
  assert.deepEqual(waits, [250])

  const controller = new AbortController()
  controller.abort(new DOMException("aborted", "AbortError"))
  await assert.rejects(() => gate.acquire("c", { signal: controller.signal }), /aborted/)
})

test("reset 与 snapshot 可诊断状态", async () => {
  const { gate } = clockGate({ minIntervalMs: 100, riskCooldownMs: 1000, maxRiskCooldownMs: 8000 })
  gate.noteRisk("u")
  const snapshot = gate.snapshot("u")
  assert.equal(snapshot.riskStreak, 1)
  assert.equal(snapshot.riskCooldownMs, 1000)
  assert.equal(snapshot.maxRiskCooldownMs, 8000)
  gate.reset("u")
  assert.deepEqual(gate.check("u"), { limited: false })
  gate.noteRateLimit("u", "5")
  gate.reset()
  assert.deepEqual(gate.check("u"), { limited: false })
})

test("冷却期间成功不会清掉仍有效的冷却，但会清零风控连击", () => {
  const { gate, advance } = clockGate()
  gate.noteRisk("u")
  gate.noteSuccess("u")
  assert.equal(gate.check("u").limited, true)
  assert.equal(gate.snapshot("u").riskStreak, 0)
  advance(30001)
  assert.equal(gate.noteRisk("u"), 30000)
})

test("默认最小间隔为 0，环境变量可覆盖且非法值回退默认", () => {
  const saved = process.env.KBOT_MIN_INTERVAL_MS
  try {
    delete process.env.KBOT_MIN_INTERVAL_MS
    const defaults = createRequestGate({ now: () => 0, sleep: async () => {} })
    assert.equal(defaults.snapshot("x").minIntervalMs, 0)
    process.env.KBOT_MIN_INTERVAL_MS = "120"
    assert.equal(createRequestGate().snapshot("x").minIntervalMs, 120)
    process.env.KBOT_MIN_INTERVAL_MS = "-5"
    assert.equal(createRequestGate().snapshot("x").minIntervalMs, 0)
  } finally {
    if (saved === undefined) delete process.env.KBOT_MIN_INTERVAL_MS
    else process.env.KBOT_MIN_INTERVAL_MS = saved
  }
})
