import test from "node:test"
import assert from "node:assert/strict"

import { normalizeMessages, normalizeToolChoice, normalizeTools, sanitizeToolCalls, upstreamPayload } from "../src/chat.mjs"
import { MODEL_FAMILY_RULES, capabilitiesOfModel, catalogEntryOf, createCatalogCache, normalizeCatalog, servedModelFor, toolChoicePolicyOf } from "../src/models.mjs"
import { quotaWindowsOf } from "../src/quota.mjs"

const CASES = 500

function randomGenerator(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function randomInt(random, max) {
  return Math.floor(random() * max)
}

test("不变量 1：聊天请求体始终扁平，request_id 等于 turn_id", () => {
  const random = randomGenerator(0x1a2b3c4d)
  for (let index = 0; index < CASES; index += 1) {
    const fields = {
      max_tokens: randomInt(random, 4096),
      temperature: random(),
      tools: random() > 0.5 ? [{ type: "function", function: { name: "f" } }] : undefined,
      stream: random() > 0.2,
    }
    const body = { model: `m-${randomInt(random, 10)}`, messages: [], ...fields }
    const payload = upstreamPayload({ model: body.model, body, messages: normalizeMessages([{ role: "user", content: `p-${index}` }]) })
    assert.equal(payload.body, undefined)
    assert.equal(payload.stream, true)
    assert.equal(payload.request_id, payload.turn_id)
    assert.ok(payload.request_id.length > 0)
    assert.ok(payload.session_id.length > 0)
    assert.equal(payload.model, body.model)
    if (fields.tools !== undefined) assert.deepEqual(payload.tools, fields.tools)
    else assert.equal(payload.tools, undefined)
  }
})

test("不变量 2：目录条目 id 唯一，上下文取最大并统一 ≥1M 显示值，不足 1M 写 K tag", () => {
  const random = randomGenerator(0x5e6f7a8b)
  for (let index = 0; index < CASES; index += 1) {
    const familyCount = 1 + randomInt(random, 4)
    const rows = []
    const expected = new Map()
    for (let family = 0; family < familyCount; family += 1) {
      const rowCount = 1 + randomInt(random, 4)
      const id = `model-${index}-${family}`
      let context = 0
      let output = 0
      for (let row = 0; row < rowCount; row += 1) {
        const tiers = Array.from({ length: randomInt(random, 5) }, () => 1000 * (1 + randomInt(random, 2000)))
        const base = 1000 * (1 + randomInt(random, 2000))
        const maxTokens = 1000 + randomInt(random, 9000)
        context = Math.max(context, base, ...tiers)
        output = Math.max(output, maxTokens)
        rows.push({
          model: id,
          name: row === 0 ? "默认" : `Model-${family}-${row}`,
          show: random() > 0.1,
          contextWindow: base,
          contextWindowList: tiers.map((value) => ({ value })),
          maxTokens,
        })
      }
      expected.set(id, { context, output })
    }
    const entries = normalizeCatalog(rows)
    const ids = entries.map((entry) => entry.id)
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(entries.length, familyCount)
    for (const entry of entries) {
      const want = expected.get(entry.id)
      assert.ok(want)
      const shownContext = want.context >= 1_000_000 ? 1_000_000 : want.context
      assert.equal(entry.limit.context, shownContext)
      assert.equal(entry.limit.output, want.output)
      if (shownContext > 0 && shownContext < 1_000_000) {
        assert.equal(entry.tag, `${Math.round(shownContext / 1000)}K`)
      } else {
        assert.equal(entry.tag, undefined)
      }
      if (entry.tag !== undefined) assert.ok(entry.tag.length <= 16)
    }
  }
})

test("不变量 3：额度窗口名唯一，used 与 amount/limit 一致，缺失不写 0", () => {
  const random = randomGenerator(0x9c0d1e2f)
  const WHITELIST = new Set([
    "name", "used", "amount", "limit", "unit", "display", "resetsAt", "resetSecs",
    "span", "model", "models", "notModels", "family", "pool", "aside", "runsOutAt",
    "runsOut", "outlasts", "credits", "balance", "balanceText", "free", "marker",
  ])
  for (let index = 0; index < CASES; index += 1) {
    const limit = 1 + randomInt(random, 100000)
    const remaining = randomInt(random, limit + 1)
    const mode = random()
    const pool = mode < 0.2
      ? {}
      : mode < 0.35
        ? { limit: "0", remaining: String(remaining) }
        : mode < 0.5
          ? { remaining: String(remaining) }
          : { limit: String(limit), remaining: String(remaining), ...(random() > 0.5 ? { used: String(limit - remaining) } : {}) }
    const data = {
      five_hours: pool,
      week: random() > 0.5 ? pool : undefined,
      month: { limit: String(limit), remaining: String(remaining) },
    }
    const windows = quotaWindowsOf(data)
    const names = windows.map((window) => window.name)
    assert.equal(new Set(names).size, names.length)
    assert.equal(names.includes("月度额度"), false)
    for (const window of windows) {
      for (const key of Object.keys(window)) assert.ok(WHITELIST.has(key), `多余字段 ${key}`)
      if ("limit" in window) {
        assert.ok(window.limit > 0)
        const expected = Math.round((window.amount / window.limit) * 10000) / 100
        assert.ok(Math.abs(window.used - expected) <= 0.01)
        assert.equal(window.marker, window.used > 0 ? window.used : undefined)
        assert.equal("display" in window, false)
        assert.equal("balance" in window, false)
      } else if ("balance" in window) {
        assert.equal(typeof window.balance, "number")
        assert.equal(window.balanceText, String(window.balance))
        assert.equal("used" in window, false)
        assert.equal("amount" in window, false)
      } else {
        assert.equal(typeof window.display, "string")
        assert.equal("used" in window, false)
        assert.equal("amount" in window, false)
      }
    }
    if (windows.length > 1) {
      for (const window of windows) {
        assert.equal("pool" in window, false)
        assert.equal("aside" in window, false)
      }
    }
  }
})

test("不变量 4：工具 schema 归一后参数总是对象或缺失，tool_choice 不产生上游拒绝的形状", () => {
  const random = randomGenerator(0x3b4c5d6e)
  const MODELS = ["qwen3.8-flash", "qwen3.8-max", "deepseek-v4-pro", "deepseek-v4.1-flash-1017", "glm-5.3", "kimi-k2.7-code", "MiniMax-M2.5"]
  const SHAPES = [undefined, null, [], "x", 3, {}, { type: "object" }, { type: "object", properties: {} }, { type: "object", properties: [], required: "a" }]
  for (let index = 0; index < CASES; index += 1) {
    const model = MODELS[randomInt(random, MODELS.length)]
    const tools = Array.from({ length: randomInt(random, 4) }, () => ({
      type: "function",
      function: { name: `tool_${randomInt(random, 20)}`, parameters: SHAPES[randomInt(random, SHAPES.length)] },
    }))
    const normalized = normalizeTools(tools)
    if (normalized) {
      for (const tool of normalized) {
        const parameters = tool.function?.parameters
        if (parameters !== undefined) assert.equal(Array.isArray(parameters), false)
        if (parameters !== undefined) assert.equal(typeof parameters, "object")
      }
    }
    const choiceValue = [undefined, "auto", "none", "required", "tool_0", { type: "function", function: { name: "tool_0" } }, {}, []][randomInt(random, 8)]
    const choice = normalizeToolChoice(choiceValue, model)
    assert.equal(typeof choice === "string" ? choice !== "tool_0" : true, true)
    if (model === "kimi-k2.7-code") assert.notEqual(choice, "required")
    if (model === "MiniMax-M2.5") assert.equal(typeof choice === "object" ? false : true, true)
    const payload = upstreamPayload({ model, body: { tools, tool_choice: choiceValue }, messages: [{ role: "user", content: "q" }] })
    if (payload.tool_choice === "none") assert.equal(payload.tools, undefined)
    if (payload.tools === undefined) assert.equal(payload.tool_choice, undefined)
  }
})

test("不变量 5：工具历史每个调用都有非空 id 与字符串 arguments，结果按序配对", () => {
  const random = randomGenerator(0x7a8b9c0d)
  for (let index = 0; index < CASES; index += 1) {
    const callCount = 1 + randomInt(random, 3)
    const calls = Array.from({ length: callCount }, () => ({
      ...(random() > 0.5 ? { id: `call_${randomInt(random, 100)}` } : {}),
      type: "function",
      function: { name: "f", arguments: random() > 0.5 ? { n: randomInt(random, 9) } : "{}" },
    }))
    const toolMessages = Array.from({ length: callCount }, () => ({ role: "tool", ...(random() > 0.5 ? { tool_call_id: `call_${randomInt(random, 100)}` } : {}), content: "r" }))
    const messages = normalizeMessages([{ role: "user", content: "q" }, { role: "assistant", content: "", tool_calls: calls }, ...toolMessages], "", { callPrefix: "call_prop" })
    const assistant = messages.find((message) => Array.isArray(message.tool_calls))
    for (const call of assistant.tool_calls) {
      assert.equal(typeof call.id, "string")
      assert.ok(call.id.length > 0)
      assert.equal(call.type, "function")
      assert.equal(typeof call.function.arguments, "string")
    }
    for (const message of messages.filter((item) => item.role === "tool" && !item.tool_call_id)) {
      assert.equal("tool_call_id" in message, false)
    }
    const backfilled = normalizeMessages([{ role: "user", content: "q" }, { role: "assistant", content: "", tool_calls: [calls[0]] }, { role: "tool", content: "r" }], "", { callPrefix: "call_prop" })
    assert.equal(backfilled[2].tool_call_id, backfilled[1].tool_calls[0].id)
  }
})

test("不变量 6：响应工具调用总数不超过有效调用数，参数总是字符串", () => {
  const random = randomGenerator(0x1f2e3d4c)
  for (let index = 0; index < CASES; index += 1) {
    const input = Array.from({ length: randomInt(random, 6) }, () => ({
      ...(random() > 0.3 ? { id: `call_${randomInt(random, 50)}` } : {}),
      function: { name: random() > 0.2 ? "f" : "", arguments: [undefined, null, "", "{}", { a: 1 }, 5][randomInt(random, 6)] },
    }))
    const output = sanitizeToolCalls(input, "seed")
    assert.ok(output.length <= input.length)
    const ids = output.map((call) => call.id)
    assert.equal(new Set(ids).size, ids.length)
    for (const call of output) {
      assert.ok(call.function.name.length > 0)
      assert.equal(typeof call.function.arguments, "string")
      assert.ok(call.function.arguments.length > 0)
      assert.equal(call.type, "function")
    }
  }
})

test("不变量 7：家族能力与 tool_choice 特例只从 MODEL_FAMILY_RULES 派生", () => {
  const random = randomGenerator(0x2c3d4e5f)
  const suffixes = ["", "-1017", "-1214", "-next", "-highspeed", ".v2", "_beta", "-x", "x", "-", ".", "_"]
  for (let index = 0; index < CASES; index += 1) {
    const rule = MODEL_FAMILY_RULES[randomInt(random, MODEL_FAMILY_RULES.length)]
    const base = rule.family === "minimax-m2.5" ? "MiniMax-M2.5" : rule.family
    const suffix = suffixes[randomInt(random, suffixes.length)]
    const id = `${base}${suffix}`
    const matched = MODEL_FAMILY_RULES.find((item) => item.pattern.test(id)) ?? null
    const capabilities = capabilitiesOfModel(id)
    const entry = catalogEntryOf(id, [{ model: id, name: id, maxTokens: 1024 }])
    assert.equal(entry.capabilities.input.image, capabilities.vision, id)
    assert.equal(entry.capabilities.toolcall, capabilities.toolcall, id)
    assert.equal(entry.capabilities.attachment, capabilities.vision, id)
    const policy = toolChoicePolicyOf(id)
    assert.equal(policy.noRequired, matched?.toolChoice?.noRequired === true, id)
    assert.equal(policy.namedAsRequired, matched?.toolChoice?.namedAsRequired === true, id)
    if (policy.noRequired) assert.notEqual(normalizeToolChoice("required", id), "required", id)
    if (policy.namedAsRequired) {
      assert.equal(normalizeToolChoice({ type: "function", function: { name: "f" } }, id), "required", id)
    }
    if (!matched) {
      assert.equal(capabilities.toolcall, false, id)
      assert.equal(capabilities.vision, false, id)
    }
  }
})

test("不变量 8：响应 model 始终回显请求的公开模型 id，不透传上游 raw 值", () => {
  const random = randomGenerator(0x4e5f6a7b)
  for (let index = 0; index < CASES; index += 1) {
    const entryId = `model-${randomInt(random, 50)}`
    const hostModel = random() > 0.5 ? `kbot/${entryId}` : entryId
    const unknown = `raw-${randomInt(random, 100000)}`
    const displayName = `Model ${entryId}`
    assert.equal(servedModelFor(unknown, { hostModel, entryId }), entryId)
    assert.equal(servedModelFor(entryId, { hostModel, entryId }), entryId)
    assert.equal(servedModelFor(hostModel, { hostModel, entryId }), entryId)
    assert.equal(servedModelFor("", { hostModel, entryId }), entryId)
    assert.equal(servedModelFor(undefined, { hostModel, entryId }), entryId)
    assert.equal(servedModelFor(displayName, { hostModel, entryId }), entryId)
  }
})

test("不变量 9：目录缓存失败只在 last-good 兜底窗口内返回旧值", async () => {
  const random = randomGenerator(0x5a6b7c8d)
  for (let index = 0; index < 100; index += 1) {
    const ttl = 10 + randomInt(random, 100)
    const stale = 10 + randomInt(random, 100)
    let now = 1000
    let fail = false
    const cache = createCatalogCache({
      load: async () => {
        if (fail) throw new Error("down")
        return [{ id: "m" }]
      },
      ttlMs: ttl,
      staleTtlMs: stale,
      now: () => now,
    })
    await cache.get("k")
    const age = ttl + 1 + randomInt(random, stale + 20)
    now += age
    fail = true
    if (age <= ttl + stale) {
      const value = await cache.get("k")
      assert.equal(value[0].id, "m")
      assert.equal(value.stale, true)
    } else {
      await assert.rejects(() => cache.get("k"), /down/)
    }
  }
})
