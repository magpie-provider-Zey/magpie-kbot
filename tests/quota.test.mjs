import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { HOST_FREE_PLAN_WORDS, isHostFreePlanName, planOf, quotaWindowsOf } from "../src/quota.mjs"

const capture = JSON.parse(readFileSync(new URL("../docs/reverse/kbot/captures/quota.json", import.meta.url), "utf8"))
const CAPTURE_NOW = capture.timestamp

const WHITELIST = new Set([
  "name", "used", "amount", "limit", "unit", "display", "resetsAt", "resetSecs",
  "span", "model", "models", "notModels", "family", "pool", "aside", "runsOutAt",
  "runsOut", "outlasts", "credits", "balance", "balanceText", "free", "marker",
])

function windowOf(name, extra = {}, now = undefined) {
  return now === undefined ? quotaWindowsOf({ [name]: extra })[0] : quotaWindowsOf({ [name]: extra }, now)[0]
}

test("两个池都有真实总量，画进度条，任何窗口都不写 pool", () => {
  const windows = quotaWindowsOf(capture.data)
  assert.deepEqual(windows.map((window) => window.name), ["5 小时额度", "7 天额度"])
  assert.equal(windows.length, 2)
  for (const window of windows) {
    assert.ok(window.limit > 0)
    assert.ok(window.amount >= 0)
    assert.equal(typeof window.used, "number")
    assert.equal(window.marker, window.used > 0 ? window.used : undefined)
    assert.equal(window.unit, "积分")
    assert.equal("pool" in window, false)
    assert.equal("aside" in window, false)
    assert.equal("display" in window, false)
  }
  const fiveHours = windows.find((window) => window.name === "5 小时额度")
  assert.equal(fiveHours.used, 0)
  assert.equal(fiveHours.marker, undefined)
})

test("窗口名不重复", () => {
  const names = quotaWindowsOf(capture.data).map((window) => window.name)
  assert.equal(new Set(names).size, names.length)
})

test("used 是百分数，来自上游 used 字段", () => {
  const windows = quotaWindowsOf(capture.data)
  const week = windows.find((window) => window.name === "7 天额度")
  assert.equal(week.limit, 1200)
  assert.equal(week.amount, 13.33)
  assert.equal(week.used, 1.11)
})

test("月度池与 7 天池共用同一已用量，不单独出窗口", () => {
  const windows = quotaWindowsOf(capture.data)
  assert.equal(windows.some((window) => window.name === "月度额度"), false)
  assert.equal(windows.length, 2)
})

test("判定表第 1 行：没有总量只有剩余时给余额窗口", () => {
  assert.deepEqual(windowOf("five_hours", { remaining: "10" }), {
    name: "5 小时额度",
    unit: "积分",
    balance: 10,
    balanceText: "10",
  })
})

test("判定表第 1 行：总量为 0 但仍有剩余时给余额窗口", () => {
  const window = windowOf("five_hours", { limit: "0", remaining: "1200", used: "0" })
  assert.equal(window.balance, 1200)
  assert.equal("limit" in window, false)
})

test("判定表第 1 行：balanceText 是纯数字，不用千分位", () => {
  const window = windowOf("five_hours", { remaining: "11852.5" })
  assert.equal(window.balanceText, "11852.5")
  assert.doesNotMatch(window.balanceText, /,/)
})

test("判定表第 2 行：总量与剩余反推已用", () => {
  const window = windowOf("five_hours", { limit: "200", remaining: "150" })
  assert.equal(window.amount, 50)
  assert.equal(window.limit, 200)
  assert.equal(window.used, 25)
  assert.equal(window.marker, 25)
  assert.equal("display" in window, false)
  assert.equal("balance" in window, false)
})

test("判定表第 3 行：总量为 0 且已用大于 0 显示已用尽", () => {
  assert.deepEqual(windowOf("week", { limit: "0", used: "12" }), {
    name: "7 天额度",
    unit: "积分",
    display: "已用尽",
  })
})

test("判定表第 4 行：总量为 0 且已用为 0 或缺失显示无可用额度", () => {
  assert.equal(windowOf("week", { limit: "0", used: "0" }).display, "无可用额度")
  assert.equal(windowOf("week", { limit: "0" }).display, "无可用额度")
})

test("判定表第 5 行：总量为负显示未设上限", () => {
  assert.deepEqual(windowOf("week", { limit: "-1", remaining: "5" }), {
    name: "7 天额度",
    unit: "积分",
    display: "未设上限",
  })
})

test("判定表第 6 行：额度字段全缺失显示未提供额度数据", () => {
  assert.equal(windowOf("week", {}).display, "未提供额度数据")
  assert.equal(windowOf("week", { limit: "200" }).display, "未提供额度数据")
})

test("判定表第 7 行：没有总量与剩余、只有已用时不输出窗口", () => {
  assert.deepEqual(quotaWindowsOf({ five_hours: { used: "5" } }), [])
})

test("缺失值不写 0", () => {
  const windows = quotaWindowsOf({
    five_hours: { limit: "200" },
    week: { limit: "0" },
  })
  for (const window of windows) {
    if ("display" in window) {
      assert.equal("amount" in window, false)
      assert.equal("limit" in window, false)
      assert.equal("used" in window, false)
      assert.equal("marker" in window, false)
    }
    assert.notEqual(window.amount, 0)
  }
})

test("没有任何池与余额时不输出窗口", () => {
  assert.deepEqual(quotaWindowsOf({}), [])
  assert.deepEqual(quotaWindowsOf(undefined), [])
})

test("只有顶层余额时给余额窗口", () => {
  assert.deepEqual(quotaWindowsOf({ current_credits: "1986.67" }), [{
    name: "积分",
    unit: "积分",
    balance: 1986.67,
    balanceText: "1986.67",
  }])
})

test("单池时不写 pool 与 aside", () => {
  const [window] = quotaWindowsOf({ week: { limit: "100", remaining: "40" } })
  assert.equal("pool" in window, false)
  assert.equal("aside" in window, false)
})

test("重置时间转 ISO", () => {
  const windows = quotaWindowsOf(capture.data, CAPTURE_NOW)
  const week = windows.find((window) => window.name === "7 天额度")
  assert.match(week.resetsAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(week.resetsAt, new Date(1797143691617).toISOString())
})

test("过去或为零的 reset_at 不输出 resetsAt", () => {
  const now = 1796795789965
  const past = windowOf("five_hours", { limit: "540", remaining: "539.1", reset_at: String(now - 1000) }, now)
  assert.equal("resetsAt" in past, false)
  const zero = windowOf("five_hours", { limit: "540", remaining: "540", reset_at: "0" }, now)
  assert.equal("resetsAt" in zero, false)
})

test("未来 reset_at 按秒或毫秒都转 ISO", () => {
  const now = Date.parse("2026-12-21T00:00:00.000Z")
  const futureMs = now + 3600_000
  const ms = windowOf("week", { limit: "1200", remaining: "600", reset_at: String(futureMs) }, now)
  assert.equal(ms.resetsAt, new Date(futureMs).toISOString())
  const sec = windowOf("week", { limit: "1200", remaining: "600", reset_at: String(Math.floor(futureMs / 1000)) }, now)
  assert.equal(sec.resetsAt, new Date(futureMs).toISOString())
})

test("窗口只用宿主白名单字段", () => {
  const samples = [
    capture.data,
    { five_hours: { limit: "200" } },
    { five_hours: { limit: "0", used: "3" } },
    { five_hours: { remaining: "9" } },
    { five_hours: { limit: "-2" } },
    { five_hours: {} },
    { current_credits: "12" },
  ]
  for (const sample of samples) {
    for (const window of quotaWindowsOf(sample)) {
      for (const key of Object.keys(window)) assert.ok(WHITELIST.has(key), `多余字段 ${key}`)
    }
  }
})

test("画条窗口不带 balance、text、display", () => {
  for (const window of quotaWindowsOf(capture.data)) {
    assert.equal("balance" in window, false)
    assert.equal("text" in window, false)
    assert.equal("display" in window, false)
  }
})

test("套餐名避开宿主免费套餐字样：上游「免费用户」上报为积分用户", () => {
  assert.equal(planOf(capture.data), "积分用户")
  assert.equal(planOf({}), "积分用户")
  assert.equal(planOf({ member_name: "免费用户", member_type: "NORMAL" }), "积分用户")
  assert.equal(planOf({ member_name: "AI会员", member_type: "VIP" }), "AI会员")
  assert.equal(isHostFreePlanName(planOf(capture.data)), false)
  for (const word of HOST_FREE_PLAN_WORDS) assert.equal(isHostFreePlanName(`Pro ${word}`), true)
})
