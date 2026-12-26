import test from "node:test"
import assert from "node:assert/strict"

import { KbotPlugin, CLAIM_ACTION } from "../index.mjs"
import {
  claimGiftStatus,
  claimMessageOf,
  evaluateActivity,
  nextBeijingMidnight,
  todayClaimEvidence,
} from "../src/activity.mjs"
import { chatResponse } from "../src/chat.mjs"
import { wgMint, wgOf, wgRetryable, withWgRetry, listModels, openChat, readUsage } from "../src/harness.mjs"
import { FELL_BACK, HIDDEN_MODELS, createCatalogCache, idKeyOf, mergeHiddenEntries, normalizeCatalog } from "../src/models.mjs"
import { createRequestGate, defaultMaxInflight, sleepWithSignal } from "../src/request-gate.mjs"

async function withFakeFetch(responder, run) {
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => responder(String(url), init)
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

const ACCOUNT = {
  nickname: "n",
  userId: "u1",
  utdId: "ut-stored",
  serviceTicket: "sta-ticket-abc",
  kpsWg: "stored-kps",
  signWg: "stored-sign",
  vcode: "stored-vcode",
}

const needLogin = () => new Response(JSON.stringify({ errorCode: "10007", errorMsg: "need login!", success: false }), {
  status: 403,
  headers: { "content-type": "application/json" },
})

const sseOk = () => new Response(
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "hi" } }] })}\n\n` +
  `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\n` +
  "data: [DONE]\n\n",
  { status: 200, headers: { "content-type": "text/event-stream" } },
)

function wgStub({ failTimes = 1, failResponse = needLogin, okResponse }) {
  const seen = []
  const original = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const headers = init?.headers ?? {}
    seen.push({ vcode: headers["x-u-vcode"], kps: headers["x-u-kps-wg"], sign: headers["x-u-sign-wg"] })
    if (seen.length <= failTimes) return failResponse()
    return okResponse()
  }
  return { seen, restore: () => { globalThis.fetch = original } }
}

// ---- 1. wg expiry self-heal ----

test("wgOf 优先原样使用落盘三元组，缺三元组时用 ticket 现算", () => {
  assert.deepEqual(wgOf(ACCOUNT), { kpsWg: "stored-kps", signWg: "stored-sign", vcode: "stored-vcode" })
  const minted = wgOf({ ...ACCOUNT, kpsWg: "", signWg: "", vcode: "" })
  assert.ok(minted.kpsWg && minted.signWg && minted.vcode)
  assert.notEqual(minted.kpsWg, "stored-kps")
  const none = wgOf({ utdId: "u" })
  assert.deepEqual(none, { kpsWg: "", signWg: "", vcode: "" })
})

test("wgRetryable 只对鉴权类 401/403 且未现算过时成立", () => {
  const auth = Object.assign(new Error("need login!"), { status: 403 })
  assert.equal(wgRetryable(ACCOUNT, auth), true)
  assert.equal(wgRetryable({ ...ACCOUNT, serviceTicket: "" }, auth), false)
  assert.equal(wgRetryable({ ...ACCOUNT, wgMinted: true }, auth), false)
  assert.equal(wgRetryable(ACCOUNT, Object.assign(new Error("boom"), { status: 500 })), false)
  assert.equal(wgRetryable(ACCOUNT, Object.assign(new Error("llm model not found"), { status: 502 })), false)
  assert.equal(wgRetryable(ACCOUNT, Object.assign(new Error("plain forbidden"), { status: 403, category: "permission" })), false)
})

test("withWgRetry 鉴权失败现算重试一次，非鉴权错误不重发", async () => {
  let calls = 0
  const ok = await withWgRetry(ACCOUNT, async (acc) => {
    calls += 1
    if (!acc.wgMinted) throw Object.assign(new Error("need login!"), { status: 403 })
    assert.notEqual(acc.kpsWg, ACCOUNT.kpsWg)
    return "ok"
  })
  assert.equal(ok, "ok")
  assert.equal(calls, 2)

  let badCalls = 0
  await assert.rejects(async () => {
    await withWgRetry(ACCOUNT, async () => {
      badCalls += 1
      throw Object.assign(new Error("invalid body"), { status: 400 })
    })
  })
  assert.equal(badCalls, 1)
})

test("目录/聊天/额度：落盘 wg 过期（403 need login）时自动现算重试一次并成功", async () => {
  const catalog = () => new Response(JSON.stringify({ success: true, data: { models: [{ model: "qwen3.8-flash", show: true }] } }), {
    status: 200, headers: { "content-type": "application/json" },
  })
  const stub = wgStub({ okResponse: catalog })
  try {
    const rows = await listModels(ACCOUNT)
    assert.deepEqual(rows.map((row) => row.model), ["qwen3.8-flash"])
    assert.equal(stub.seen.length, 2)
    assert.equal(stub.seen[0].vcode, "stored-vcode")
    assert.notEqual(stub.seen[1].vcode, "stored-vcode")
  } finally { stub.restore() }

  const chatStub = wgStub({ okResponse: sseOk })
  try {
    const stream = await openChat(ACCOUNT, { payload: { request_id: "req-wg" } })
    const first = await stream.nextFrame()
    assert.equal(first.frame.choices[0].delta.content, "hi")
    await stream.cancel()
    assert.equal(chatStub.seen.length, 2)
  } finally { chatStub.restore() }

  const usageStub = wgStub({
    okResponse: () => new Response(JSON.stringify({ code: 2000000, data: { current_credits: "1" } }), { status: 200 }),
  })
  try {
    const data = await readUsage(ACCOUNT)
    assert.equal(data.current_credits, "1")
    assert.equal(usageStub.seen.length, 2)
  } finally { usageStub.restore() }
})

// ---- 2. canceled requests short-circuit 499 ----

test("已取消的请求直接 499，不打上游也不耗额度", async () => {
  let calls = 0
  const controller = new AbortController()
  controller.abort()
  await withFakeFetch(async () => { calls += 1; return sseOk() }, async () => {
    const response = await chatResponse({
      account: { utdId: "u" },
      body: { model: "m", stream: false, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "m" },
      signal: controller.signal,
    })
    assert.equal(response.status, 499)
    assert.equal(response.headers.get("x-magpie-error-category"), "canceled")
    assert.equal(calls, 0)
  })
})

test("loader 收到已取消的 Request（含 init 覆盖）直接 499，不拉目录", async () => {
  const controller = new AbortController()
  controller.abort()
  const plugin = await KbotPlugin()
  const loader = await plugin.auth.loader(async () => ({ key: JSON.stringify({ utdId: "u-abort", userId: "1", nickname: "n" }) }))
  let calls = 0
  await withFakeFetch(async () => { calls += 1; return new Response("{}", { status: 200 }) }, async () => {
    const response = await loader.fetch(new Request("https://local/chat/completions", { method: "POST", body: "{}" }), { signal: controller.signal })
    assert.equal(response.status, 499)
    assert.equal(calls, 0)
  })
})

test("请求在等待并发名额时被取消，返回 499", async () => {
  const gate = createRequestGate({ maxInflight: 1, queueWaitMs: 60000 })
  const first = await gate.acquireSlot("u-q", {})
  const controller = new AbortController()
  await withFakeFetch(async () => sseOk(), async () => {
    const pending = chatResponse({
      account: { utdId: "u-q" },
      body: { model: "m", stream: false, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "m" },
      gate,
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 5)
    const response = await pending
    assert.equal(response.status, 499)
  })
  first.release()
})

// ---- 3. activity status + claim-gift ----

test("活动状态只认服务端凭据：字段 / 账单 today_gifted / 流水，布尔 true 不编造点数", () => {
  const now = Date.parse("2026-12-24T04:00:00Z")
  const idle = evaluateActivity({ current_credits: "1986.67", next_grant_at: 1798848000000 }, now, null)
  assert.equal(idle.outcome, "inactive")
  assert.equal(idle.credit, 0)
  assert.equal(idle.until, undefined)
  assert.match(idle.message, /没有每日签到活动/)
  assert.match(idle.message, /1986\.67/)

  const byBill = evaluateActivity({ current_credits: "10" }, now, { today_gifted: "300" })
  assert.equal(byBill.outcome, "done")
  assert.equal(byBill.credit, 300)
  assert.equal(byBill.until, nextBeijingMidnight(now))

  const byBool = evaluateActivity({ today_claimed: true }, now, null)
  assert.equal(byBool.outcome, "done")
  assert.equal(byBool.credit, 0)

  const ledger = todayClaimEvidence({
    transactions: [{ occurredTime: "2026-12-24T09:00:00", title: "每日签到", pointDelta: 15 }],
  }, now)
  assert.deepEqual(ledger, { source: "ledger", credit: 15 })

  const monthlyOnly = todayClaimEvidence({
    transactions: [{ occurredTime: "2026-12-24T09:00:00", title: "月度赠送", pointDelta: 2000 }],
  }, now)
  assert.equal(monthlyOnly, null)

  const yesterday = todayClaimEvidence({
    transactions: [{ occurredTime: "2026-12-23T09:00:00", title: "每日签到", pointDelta: 15 }],
  }, now)
  assert.equal(yesterday, null)
})

test("领取结果文案按服务端状态如实翻译", () => {
  assert.equal(claimMessageOf({ status: "CLAIMED", days: 30 }), "已领取 AI 会员赠送 30 天")
  assert.equal(claimMessageOf({ status: "CLAIMED", days: 0 }), "领取成功（服务端未报天数）")
  assert.match(claimMessageOf({ status: "ALREADY_CLAIMED" }), /ALREADY_CLAIMED/)
  assert.match(claimMessageOf({ status: "NOT_MEMBER", reason: "NOT_MEMBER" }), /不符合领取条件/)
  assert.match(claimMessageOf({ status: "" }), /未知状态/)
})

test("claimGiftStatus 并发合并、取消污染后未取消方独立重发、失败给文案", async () => {
  let calls = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const getAuth = async () => ({ key: JSON.stringify(ACCOUNT) })
  const claim = async () => { calls += 1; await gate; return { status: "CLAIMED", days: 7, reason: "" } }
  const a = claimGiftStatus(getAuth, { claimMemberGift: claim })
  const b = claimGiftStatus(getAuth, { claimMemberGift: claim })
  release()
  const [ra, rb] = await Promise.all([a, b])
  assert.equal(calls, 1)
  assert.equal(ra.message, "已领取 AI 会员赠送 7 天")
  assert.deepEqual(ra, rb)

  const failed = await claimGiftStatus(getAuth, { claimMemberGift: async () => { throw new Error("boom") } })
  assert.match(failed.message, /领取失败：boom/)

  const none = await claimGiftStatus(async () => ({}), { claimMemberGift: async () => ({}) })
  assert.match(none.message, /未登录/)

  const canceled = await claimGiftStatus(getAuth, { signal: AbortSignal.abort(), claimMemberGift: async () => { throw new DOMException("aborted", "AbortError") } })
  assert.equal(canceled.message, "已取消")
})

test("usage 卡片带 claim-gift 按钮（仅在宿主声明 cardActions 时），action 未知 id 仍返回导出提示", async () => {
  const plain = await KbotPlugin()
  const usage = await plain.auth.usage(async () => ({}))
  assert.deepEqual(usage.actions.map((item) => item.id), ["export-accounts"])
  assert.equal(typeof plain.auth.checkin, "function")

  const withCards = await KbotPlugin({ magpie: { cardActions: true } })
  const cardsUsage = await withCards.auth.usage(async () => ({}))
  assert.deepEqual(cardsUsage.actions.map((item) => item.id), ["export-accounts", CLAIM_ACTION.id])
  assert.equal(CLAIM_ACTION.label, "领取会员赠送")

  const unknown = await withCards.auth.action(async () => ({}), {}, { id: "nope" })
  assert.match(unknown.message, /未知动作/)
})

test("auth.checkin 钩子：读额度与账单，无凭据报 inactive，读失败报 failed", async () => {
  const plugin = await KbotPlugin()
  const none = await plugin.auth.checkin(async () => ({}))
  assert.equal(none.outcome, "inactive")

  await withFakeFetch(async (url) => {
    if (url.includes("/1/right/credit/usage")) {
      return new Response(JSON.stringify({ code: 2000000, data: { current_credits: "12", five_hours: { limit: "540", remaining: "500" } } }), { status: 200 })
    }
    if (url.includes("/1/right/bill")) {
      return new Response(JSON.stringify({ success: true, data: { data: { today_gifted: 0, balance: 12 } } }), { status: 200 })
    }
    return new Response("{}", { status: 404 })
  }, async () => {
    const result = await plugin.auth.checkin(async () => ({ key: JSON.stringify(ACCOUNT) }))
    assert.equal(result.outcome, "inactive")
    assert.match(result.message, /当前积分 12/)
  })

  await withFakeFetch(async () => new Response('{"message":"too many"}', { status: 500 }), async () => {
    const failed = await plugin.auth.checkin(async () => ({ key: JSON.stringify(ACCOUNT) }))
    assert.equal(failed.outcome, "failed")
  })
})

// ---- 4. hidden models opt-in ----

test("hiddenModels 默认关；打开后补位目录缺席的隐藏模型，不编造价目/倍率", () => {
  const rows = [
    { model: "qwen3.8-flash", name: "默认", show: true, cost: { input: 0.8 }, contextWindow: 1000000, maxTokens: 128000 },
  ]
  const entries = normalizeCatalog(rows)
  assert.equal(mergeHiddenEntries(entries).length, 1)
  assert.equal(mergeHiddenEntries(entries, { enabled: false }).length, 1)
  const merged = mergeHiddenEntries(entries, { enabled: true })
  assert.equal(merged.length, 1 + HIDDEN_MODELS.length)
  const expectedVision = {
    "qwen3.7-plus": true,
    "qwen3.7-max": false,
    "qwen3.7-flash": true,
    "deepseek-v4-flash-0731": false,
    "qwen3p8-27b-browser-agent": true,
  }
  for (const row of HIDDEN_MODELS) {
    const entry = merged.find((item) => item.id === row.model)
    assert.ok(entry, row.model)
    assert.equal(entry.rate, undefined)
    assert.equal(entry.cost, undefined)
    assert.equal(entry.capabilities.reasoning, row.deepThinking === true, "推理档只跟有证据的字段走")
    assert.equal(entry.capabilities.toolcall, true, `${row.model} 工具调用已实测`)
    assert.equal(entry.capabilities.input.image, expectedVision[row.model], `${row.model} 视觉按实测`)
    assert.ok(idKeyOf(entry.name).includes(idKeyOf(row.model)), `${row.model} 显示名覆盖公开 id`)
  }
  assert.deepEqual(Object.keys(expectedVision).sort(), HIDDEN_MODELS.map((row) => row.model).sort())
  for (const id of ["qwen3.7-flash", "qwen3p8-27b-browser-agent"]) {
    assert.ok(HIDDEN_MODELS.some((row) => row.model === id), `${id} 应在上游实测可答的隐藏模型表内`)
  }
  assert.equal(mergeHiddenEntries([], { enabled: true }).length, 0, "空目录是失败信号，不补位")
  const present = mergeHiddenEntries(normalizeCatalog([{ model: "qwen3.7-plus", name: "目录名", show: true, contextWindow: 123 }]), { enabled: true })
  assert.equal(present.filter((item) => item.id === "qwen3.7-plus").length, 1)
  assert.equal(present.find((item) => item.id === "qwen3.7-plus").limit.context, 123)
})

test("provider.models：默认不补隐藏模型，options.hiddenModels=true 才出", async () => {
  const auth = { key: JSON.stringify({ utdId: `hidden-${Math.random()}`, userId: "u", nickname: "n", kpsWg: "k", signWg: "s", vcode: "v" }) }
  const catalog = () => new Response(JSON.stringify({ success: true, data: { models: [{ model: "qwen3.8-flash", name: "默认", show: true, contextWindow: 1000000, maxTokens: 128000 }] } }), {
    status: 200, headers: { "content-type": "application/json" },
  })
  await withFakeFetch(async () => catalog(), async () => {
    const off = await KbotPlugin()
    assert.deepEqual(Object.keys(await off.provider.models({}, { auth })), ["qwen3.8-flash"])
    const on = await KbotPlugin({}, { hiddenModels: true })
    const ids = Object.keys(await on.provider.models({}, { auth }))
    for (const row of HIDDEN_MODELS) assert.ok(ids.includes(row.model), row.model)
    assert.equal(ids.length, 1 + HIDDEN_MODELS.length)
  })
})

test("hiddenModels 走宿主 plugin options：input.magpie.option 优先于函数参数", async () => {
  const auth = { key: JSON.stringify({ utdId: `hidden-host-${Math.random()}`, userId: "u", nickname: "n", kpsWg: "k", signWg: "s", vcode: "v" }) }
  const catalog = () => new Response(JSON.stringify({ success: true, data: { models: [{ model: "qwen3.8-flash", name: "默认", show: true, contextWindow: 1000000, maxTokens: 128000 }] } }), {
    status: 200, headers: { "content-type": "application/json" },
  })
  await withFakeFetch(async () => catalog(), async () => {
    const on = await KbotPlugin({ magpie: { option: (provider, key) => (provider === "kbot" && key === "hiddenModels" ? true : undefined) } })
    assert.ok(on.auth.options.some((option) => option.key === "hiddenModels"), "auth 钩子要带开关声明")
    const ids = Object.keys(await on.provider.models({}, { auth }))
    assert.ok(ids.includes("qwen3.7-flash"), "宿主开关打开后应补隐藏模型")
    const off = await KbotPlugin({ magpie: { option: () => false } }, { hiddenModels: true })
    assert.deepEqual(Object.keys(await off.provider.models({}, { auth })), ["qwen3.8-flash"], "宿主开关关闭时函数参数不能覆盖")
  })
})

// ---- 5. per-account inflight gate + quota-exhausted never cools down ----

test("defaultMaxInflight 不超过清单与 4；名额满时排队，等待预算用完回 busy", async () => {
  assert.equal(defaultMaxInflight(16), 4)
  assert.equal(defaultMaxInflight(2), 2)
  assert.equal(defaultMaxInflight(0), 4)

  const gate = createRequestGate({ maxInflight: 2, queueWaitMs: 40 })
  const a = await gate.acquireSlot("acct")
  const b = await gate.acquireSlot("acct")
  assert.equal(a.ok && b.ok, true)
  assert.deepEqual(gate.inflight("acct"), { active: 2, waiting: 0, limit: 2 })
  const started = Date.now()
  const third = await gate.acquireSlot("acct")
  assert.equal(third.ok, false)
  assert.equal(third.reason, "busy")
  assert.ok(third.retryAfterSec >= 1)
  assert.ok(Date.now() - started >= 30)
  assert.equal(gate.inflight("acct").waiting, 0)
  a.release()
  b.release()
  assert.equal(gate.inflight("acct").active, 0)
})

test("名额释放交给排头、重复释放幂等、按账号隔离", async () => {
  const gate = createRequestGate({ maxInflight: 1, queueWaitMs: 500 })
  const first = await gate.acquireSlot("a")
  const waiting = gate.acquireSlot("a")
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(gate.inflight("a").waiting, 1)
  const other = await gate.acquireSlot("b")
  assert.equal(other.ok, true)
  first.release()
  const second = await waiting
  assert.equal(second.ok, true)
  assert.equal(gate.inflight("a").active, 1)
  first.release()
  assert.equal(gate.inflight("a").active, 1)
  second.release()
  assert.equal(gate.inflight("a").active, 0)
  other.release()
})

test("并发已满等待超时：本地返回 429 + Retry-After，不打上游；流式结束释放名额", async () => {
  const gate = createRequestGate({ maxInflight: 1, queueWaitMs: 20 })
  let calls = 0
  await withFakeFetch(async () => { calls += 1; return sseOk() }, async () => {
    const first = await chatResponse({
      account: { utdId: "acc-slot" },
      body: { model: "m", stream: false, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "m" },
      gate,
    })
    assert.equal(first.status, 200)
    assert.equal(gate.inflight("acc-slot").active, 0, "非流式结束必须释放")

    const held = await gate.acquireSlot("acc-slot")
    const busy = await chatResponse({
      account: { utdId: "acc-slot" },
      body: { model: "m", stream: false, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "m" },
      gate,
    })
    assert.equal(busy.status, 429)
    assert.equal(busy.headers.get("x-magpie-error-category"), "concurrency_limit")
    assert.ok(Number(busy.headers.get("retry-after")) >= 1)
    assert.match((await busy.json()).error.message, /非欠费/)
    assert.equal(calls, 1)
    held.release()

    const streamed = await chatResponse({
      account: { utdId: "acc-slot" },
      body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "m" },
      gate,
    })
    assert.equal(streamed.status, 200)
    await streamed.text()
    assert.equal(gate.inflight("acc-slot").active, 0, "流式结束必须释放")
  })
})

test("额度耗尽（402 / 429 额度文案）不触发冷却；429 限流仍冷却", async () => {
  let now = 500000
  const gate = createRequestGate({ now: () => now, sleep: async () => {} })
  await withFakeFetch(async () => new Response('{"message":"credits insufficient"}', { status: 429, headers: { "content-type": "application/json" } }), async () => {
    const response = await chatResponse({
      account: { utdId: "acc-quota" },
      body: { model: "m", stream: false, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "m" },
      gate,
    })
    assert.equal(response.status, 429)
    assert.equal(response.headers.get("x-magpie-sign-in"), "kept")
    assert.match(response.headers.get("x-magpie-error-hint") || "", /%E9%A2%9D%E5%BA%A6|%E7%A7%AF%E5%88%86/)
    assert.equal(gate.remaining("acc-quota"), 0)
  })
  await withFakeFetch(async () => new Response('{"message":"额度已用完"}', { status: 402, headers: { "content-type": "application/json" } }), async () => {
    await chatResponse({
      account: { utdId: "acc-quota" },
      body: { model: "m", stream: false, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "m" },
      gate,
    })
    assert.equal(gate.remaining("acc-quota"), 0)
  })
  await withFakeFetch(async () => new Response('{"message":"too many requests"}', { status: 429, headers: { "content-type": "application/json", "retry-after": "5" } }), async () => {
    await chatResponse({
      account: { utdId: "acc-rate" },
      body: { model: "m", stream: false, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "m" },
      gate,
    })
    assert.equal(gate.remaining("acc-rate"), 5000)
  })
})

// ---- 6. catalog cache 10 min + fellBack marker ----

test("目录缓存默认 10 分钟；失败 last-good 返回带 stale 与 fellBack 标记", async () => {
  let now = 1000
  let fail = false
  const cache = createCatalogCache({
    load: async () => { if (fail) throw new Error("down"); return [{ id: "m" }] },
    now: () => now,
  })
  await cache.get("k")
  now += 599000
  await cache.get("k")
  assert.equal(cache.stats.misses, 1, "10 分钟内（此处为 stale 窗口 300 秒）")
  assert.equal(cache.stats.hits, 1)
  now += 50000
  fail = true
  const stale = await cache.get("k")
  assert.equal(stale.stale, true)
  assert.equal(stale[FELL_BACK], true)
  fail = false
  const fresh = await cache.get("k")
  assert.equal(fresh.stale, undefined)
  assert.equal(fresh[FELL_BACK], undefined)
})

test("provider.models 在目录走 last-good 时结果对象带 fellBack 标记", async () => {
  let fail = false
  let now = 1000
  const auth = { key: JSON.stringify({ utdId: `fell-${Math.random()}`, userId: "u", nickname: "n", kpsWg: "k", signWg: "s", vcode: "v" }) }
  const plugin = await KbotPlugin({}, { catalogNow: () => now })
  await withFakeFetch(async () => {
    if (fail) return new Response("down", { status: 500 })
    return new Response(JSON.stringify({ success: true, data: { models: [{ model: "qwen3.8-flash", name: "默认", show: true }] } }), { status: 200 })
  }, async () => {
    const first = await plugin.provider.models({}, { auth })
    assert.equal(first[FELL_BACK], undefined)
    now += 600001
    fail = true
    const second = await plugin.provider.models({}, { auth })
    assert.equal(second[FELL_BACK], true)
  })
})

test("sleepWithSignal 可被已取消信号立即拒绝", async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(() => sleepWithSignal(1000, controller.signal), /abort/i)
  await sleepWithSignal(0, undefined)
})
