import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import {
  ECHO_MODEL_LABELS,
  MEASURED_OUTPUT_LIMITS,
  MODEL_ALIASES,
  MODEL_FAMILY_RULES,
  TOOLCALL_MODEL_PATTERNS,
  UNAVAILABLE_MODEL_IDS,
  VISION_MODEL_PATTERNS,
  capabilitiesOfModel,
  catalogEntryOf,
  createCatalogCache,
  entryForRequest,
  findEntry,
  isRequestEcho,
  isUnavailableModel,
  normalizeCatalog,
  resolveModelAlias,
  servedModelFor,
  toolChoicePolicyOf,
} from "../src/models.mjs"

const capture = JSON.parse(readFileSync(new URL("../docs/reverse/kbot/captures/models.json", import.meta.url), "utf8"))

test("上游目录 8 行去重后是 7 个模型，与逆向文档总数一致", () => {
  const entries = normalizeCatalog(capture.data.models)
  assert.equal(capture.data.models.length, 8)
  assert.equal(entries.length, 7)
  assert.deepEqual(entries.map((entry) => entry.id).sort(), [
    "MiniMax-M2.5",
    "deepseek-v4-pro",
    "deepseek-v4.1-flash-1017",
    "glm-5.3",
    "kimi-k2.7-code",
    "qwen3.8-flash",
    "qwen3.8-max",
  ])
})

test("同名占位行不覆盖真实名称", () => {
  const entries = normalizeCatalog(capture.data.models)
  assert.equal(entries.find((entry) => entry.id === "qwen3.8-flash").name, "Qwen3.8-Flash")
})

test("上下文取最大档，输出取接口 maxTokens", () => {
  const entries = normalizeCatalog(capture.data.models)
  const flash = entries.find((entry) => entry.id === "qwen3.8-flash")
  assert.equal(flash.limit.context, 1000000)
  assert.equal(flash.limit.output, 128000)
  const glm = entries.find((entry) => entry.id === "glm-5.3")
  assert.equal(glm.limit.context, 1048576)
  assert.equal(glm.limit.output, 131072)
  assert.equal(entries.find((entry) => entry.id === "qwen3.8-max").limit.output, 65536)
})

test("视觉与推理能力按实测写入", () => {
  const entries = normalizeCatalog(capture.data.models)
  const visionIds = entries.filter((entry) => entry.capabilities.input.image === true).map((entry) => entry.id).sort()
  assert.deepEqual(visionIds, ["deepseek-v4.1-flash-1017", "kimi-k2.7-code", "qwen3.8-flash", "qwen3.8-max"])
  for (const entry of entries) {
    assert.equal(entry.capabilities.toolcall, true)
    assert.equal(entry.capabilities.output.text, true)
    assert.ok(entry.modalities.input.includes("text"))
  }
  assert.deepEqual(Object.keys(entries.find((entry) => entry.id === "kimi-k2.7-code").variants ?? {}), [])
})

test("推理档位来自 reasoningEffortList", () => {
  const entries = normalizeCatalog(capture.data.models)
  assert.deepEqual(Object.keys(entries.find((entry) => entry.id === "deepseek-v4-pro").variants), ["high", "max"])
})

test("能力与特例按家族匹配：1214、无日期别名与新后缀继承视觉/工具调用/输出上限", () => {
  for (const id of ["deepseek-v4.1-flash-1017", "deepseek-v4.1-flash-1214", "deepseek-v4.1-flash"]) {
    const entry = catalogEntryOf(id, [{ model: id, name: "DeepSeek-v4.1-flash", contextWindow: 1000000, maxTokens: 384000 }])
    assert.equal(entry.capabilities.toolcall, true, id)
    assert.equal(entry.capabilities.input.image, true, id)
    assert.equal(entry.capabilities.attachment, true, id)
    assert.ok(entry.modalities.input.includes("image"), id)
  }
  for (const id of ["kimi-k2.7-code", "kimi-k2.7-code-next", "kimi-k2.7-code-1214"]) {
    const entry = catalogEntryOf(id, [{ model: id, name: "Kimi" }])
    assert.equal(entry.capabilities.toolcall, true, id)
    assert.equal(entry.capabilities.input.image, true, id)
  }
  for (const id of ["MiniMax-M2.5", "MiniMax-M2.5-highspeed", "minimax-m2.5"]) {
    const entry = catalogEntryOf(id, [{ model: id, name: "MiniMax" }])
    assert.equal(entry.capabilities.toolcall, true, id)
    assert.equal(entry.capabilities.input.image, false, id)
  }
  const familyMax = catalogEntryOf("qwen3.8-max-1214", [{ model: "qwen3.8-max-1214", name: "Qwen", contextWindow: 1000000, maxTokens: 128000 }])
  assert.equal(familyMax.capabilities.toolcall, true)
  assert.equal(familyMax.capabilities.input.image, true)
  assert.equal(familyMax.limit.output, 65536)
  const unrelated = catalogEntryOf("unmeasured-model", [{ model: "unmeasured-model", name: "Unmeasured" }])
  assert.equal(unrelated.capabilities.toolcall, false)
  assert.equal(unrelated.capabilities.input.image, false)
  const boundaryA = catalogEntryOf("MiniMax-M2.50", [{ model: "MiniMax-M2.50", name: "Trap A" }])
  assert.equal(boundaryA.capabilities.toolcall, false)
  const boundaryB = catalogEntryOf("qwen3.8-flashlight", [{ model: "qwen3.8-flashlight", name: "Trap B" }])
  assert.equal(boundaryB.capabilities.input.image, false)
  assert.equal(boundaryB.capabilities.toolcall, false)
})

test("同 id 多行聚合：上下文与 maxTokens 取最大、档位并集、deepThinking 任一、名称取首个非占位", () => {
  const rows = [
    { model: "dup", name: "默认", contextWindow: 1000, maxTokens: 200, reasoningEffortList: [{ value: "low" }], deepThinking: false },
    { model: "dup", name: "Dup Model", contextWindow: 5000, maxTokens: 900, reasoningEffortList: [{ value: "high" }, { value: "low" }], deepThinking: true },
  ]
  const [entry] = normalizeCatalog(rows)
  assert.equal(entry.name, "Dup Model")
  assert.equal(entry.limit.context, 5000)
  assert.equal(entry.limit.output, 900)
  assert.deepEqual(Object.keys(entry.variants), ["low", "high"])
  assert.equal(entry.capabilities.reasoning, true)
  const reversed = catalogEntryOf("dup2", [
    { model: "dup2", name: "Real", contextWindow: 8000, contextWindowList: [{ value: 20000 }], maxTokens: 100 },
    { model: "dup2", name: "Other", contextWindow: 3000, maxTokens: 4000, deepThinking: true, reasoningEffortList: [{ value: "max" }] },
  ])
  assert.equal(reversed.name, "Real")
  assert.equal(reversed.limit.context, 20000)
  assert.equal(reversed.limit.output, 4000)
  assert.equal(reversed.capabilities.reasoning, true)
  assert.deepEqual(Object.keys(reversed.variants), ["max"])
})

test("show:false 的模型列出并标 disabled", () => {
  const entry = catalogEntryOf("hidden-model", [{ model: "hidden-model", name: "Hidden", show: false, contextWindow: 32000, maxTokens: 4000 }])
  assert.equal(entry.disabled, true)
  assert.ok(entry.disabledReason)
})

test("按 id 或显示名都能找到模型", () => {
  const entries = normalizeCatalog(capture.data.models)
  assert.equal(findEntry(entries, "qwen3.8-max").id, "qwen3.8-max")
  assert.equal(findEntry(entries, "Qwen3.8-Max").id, "qwen3.8-max")
  assert.equal(findEntry(entries, "missing"), null)
  assert.equal(entryForRequest(entries, "missing").id, "missing")
  assert.equal(entryForRequest(entries, "kbot/missing").id, "missing")
})

test("目录缓存命中不重复加载，失败不缓存", async () => {
  let loads = 0
  let now = 1000
  const cache = createCatalogCache({ load: async () => { loads += 1; return [{ id: "m" }] }, ttlMs: 100, now: () => now })
  await cache.get("k")
  await cache.get("k")
  assert.equal(loads, 1)
  now += 5000
  await cache.get("k")
  assert.equal(loads, 2)

  assert.equal(cache.stats.hits, 1)
  assert.equal(cache.stats.misses, 2)

  const failing = createCatalogCache({ load: async () => { throw new Error("boom") }, ttlMs: 100, now: () => now })
  await assert.rejects(() => failing.get("k"), /boom/)
  await assert.rejects(() => failing.get("k"), /boom/)
  assert.equal(failing.stats.failures, 2)
})

test("并发 miss 合并为一次加载", async () => {
  let loads = 0
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const cache = createCatalogCache({
    load: async () => {
      loads += 1
      await gate
      return [{ id: "m" }]
    },
  })
  const pending = Promise.all(Array.from({ length: 20 }, () => cache.get("k")))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(loads, 1)
  release()
  const values = await pending
  assert.equal(loads, 1)
  assert.ok(values.every((value) => value[0].id === "m"))
})

test("coefficient 为空不写 rate，有数值写 rate", () => {
  const entries = normalizeCatalog(capture.data.models)
  for (const entry of entries) assert.equal(entry.rate, undefined)
  const rated = catalogEntryOf("rated", [{ model: "rated", name: "Rated", coefficient: "1.5" }])
  assert.equal(rated.rate, 1.5)
  const zero = catalogEntryOf("zero", [{ model: "zero", name: "Zero", coefficient: "0" }])
  assert.equal(zero.rate, undefined)
})

test("目录缓存失败保留 last-good 快照，失败不缓存，超期或冷启动才抛错", async () => {
  let now = 1000
  let fail = false
  let loads = 0
  const cache = createCatalogCache({
    load: async () => {
      loads += 1
      if (fail) throw new Error("upstream down")
      return [{ id: `m${loads}` }]
    },
    ttlMs: 100,
    staleTtlMs: 1000,
    now: () => now,
  })
  const fresh = await cache.get("k")
  assert.equal(fresh[0].id, "m1")
  assert.equal(fresh.stale, undefined)
  now = 1500
  fail = true
  const stale = await cache.get("k")
  assert.equal(stale[0].id, "m1")
  assert.equal(stale.stale, true)
  assert.equal(stale.staleAt, 1000)
  assert.equal(cache.stats.failures, 1)
  assert.equal(cache.stats.staleHits, 1)
  assert.equal(loads, 2)
  const staleAgain = await cache.get("k")
  assert.equal(staleAgain.stale, true)
  assert.equal(loads, 3)
  fail = false
  const recovered = await cache.get("k")
  assert.equal(recovered[0].id, "m4")
  assert.equal(recovered.stale, undefined)
  now = 3000
  fail = true
  await assert.rejects(() => cache.get("k"), /upstream down/)
  assert.equal(cache.stats.staleHits, 2)

  const cold = createCatalogCache({ load: async () => { throw new Error("cold boom") } })
  await assert.rejects(() => cold.get("cold"), /cold boom/)
  await assert.rejects(() => cold.get("cold"), /cold boom/)
  assert.equal(cold.stats.failures, 2)
  assert.equal(cold.stats.staleHits, 0)
})

test("模型目录单源：能力、tool_choice 特例、别名与不可用名单从同一张表导出", () => {
  assert.deepEqual(Object.keys(MODEL_ALIASES), [])
  assert.deepEqual([...UNAVAILABLE_MODEL_IDS], [])
  assert.deepEqual(Object.keys(ECHO_MODEL_LABELS), [])
  assert.deepEqual(VISION_MODEL_PATTERNS, MODEL_FAMILY_RULES.filter((rule) => rule.vision).map((rule) => rule.pattern))
  assert.deepEqual(TOOLCALL_MODEL_PATTERNS, MODEL_FAMILY_RULES.filter((rule) => rule.toolcall).map((rule) => rule.pattern))
  assert.equal(MEASURED_OUTPUT_LIMITS.length, 1)
  assert.equal(MEASURED_OUTPUT_LIMITS[0][1], 65536)

  for (const rule of MODEL_FAMILY_RULES) {
    const sample = `${rule.family}${rule.family.startsWith("minimax") ? "" : "-test"}`
    const entry = catalogEntryOf(sample, [{ model: sample, name: sample, maxTokens: 1000 }])
    const capabilities = capabilitiesOfModel(sample)
    assert.equal(entry.capabilities.input.image, capabilities.vision, sample)
    assert.equal(entry.capabilities.toolcall, capabilities.toolcall, sample)
    assert.equal(entry.capabilities.attachment, capabilities.vision, sample)
    assert.equal(toolChoicePolicyOf(sample).noRequired, rule.toolChoice?.noRequired === true, sample)
    assert.equal(toolChoicePolicyOf(sample).namedAsRequired, rule.toolChoice?.namedAsRequired === true, sample)
  }
  assert.equal(toolChoicePolicyOf("kimi-k2.7-code-1214").noRequired, true)
  assert.equal(toolChoicePolicyOf("MiniMax-M2.5-highspeed").namedAsRequired, true)
  assert.deepEqual(toolChoicePolicyOf("qwen3.8-flash"), { noRequired: false, namedAsRequired: false })
  assert.equal(capabilitiesOfModel("unknown-family").toolcall, false)

  assert.equal(resolveModelAlias("kbot/old-id", { "old-id": "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(resolveModelAlias("kbot/qwen3.8-flash"), "kbot/qwen3.8-flash")
  const entries = normalizeCatalog(capture.data.models)
  const aliased = entryForRequest(entries, "kbot/old-flash", { aliases: { "old-flash": "qwen3.8-flash" } })
  assert.equal(aliased.id, "qwen3.8-flash")
  assert.equal(entryForRequest(entries, "kbot/old-flash", { aliases: { "old-flash": "brand-new" } }).id, "brand-new")
  assert.equal(isUnavailableModel("kbot/retired", ["retired"]), true)
  assert.equal(isUnavailableModel("retired", ["kbot/retired"]), true)
  assert.equal(isUnavailableModel("retired"), false)
})

test("响应 model 回显：请求等价与已知假标签才重写，未知上游值原样透传", () => {
  assert.equal(servedModelFor("qwen3.8-flash", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash" }), "kbot/qwen3.8-flash")
  assert.equal(servedModelFor("kbot/qwen3.8-flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor("qwen3.8-flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor("", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash" }), "kbot/qwen3.8-flash")
  assert.equal(servedModelFor(null, { entryId: "only-entry" }), "only-entry")
  assert.equal(servedModelFor("other-real-model", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash" }), "other-real-model")
  assert.equal(servedModelFor("fake-label", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash", echoLabels: { "fake-label": "" } }), "kbot/qwen3.8-flash")
  assert.equal(servedModelFor("fake-label", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash", echoLabels: { "fake-label": "qwen3.8-max" } }), "qwen3.8-max")
  assert.equal(isRequestEcho("other-real-model", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), false)
  assert.equal(isRequestEcho("qwen3.8-flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), true)
})

test("目录缓存上限 64 条，超出后淘汰最旧账号", async () => {
  let loads = 0
  const cache = createCatalogCache({ load: async (key) => { loads += 1; return [{ id: key }] }, ttlMs: 1000, limit: 2 })
  await cache.get("a")
  await cache.get("b")
  await cache.get("c")
  assert.equal(loads, 3)
  await cache.get("c")
  assert.equal(loads, 3)
  await cache.get("a")
  assert.equal(loads, 4)
})
