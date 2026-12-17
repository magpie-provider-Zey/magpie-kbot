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
  availableEntries,
  capabilitiesOfModel,
  catalogEntryOf,
  createCatalogCache,
  entryForRequest,
  findEntry,
  idKeyOf,
  isRequestEcho,
  isUnavailableModel,
  normalizeCatalog,
  publicModelIdOf,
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

test("上下文取最大档，≥1M 统一写 1,000,000，输出取接口 maxTokens", () => {
  const entries = normalizeCatalog(capture.data.models)
  const flash = entries.find((entry) => entry.id === "qwen3.8-flash")
  assert.equal(flash.limit.context, 1000000)
  assert.equal(flash.limit.output, 128000)
  const glm = entries.find((entry) => entry.id === "glm-5.3")
  assert.equal(glm.limit.context, 1000000)
  assert.equal(glm.limit.output, 131072)
  assert.equal(entries.find((entry) => entry.id === "qwen3.8-max").limit.output, 65536)
})

test("满 1M 不写上下文 tag；不足 1M 保留真实上下文并写 K tag", () => {
  const entries = normalizeCatalog(capture.data.models)
  for (const id of ["qwen3.8-flash", "qwen3.8-max", "deepseek-v4-pro", "deepseek-v4.1-flash-1017", "glm-5.3"]) {
    const entry = entries.find((item) => item.id === id)
    assert.equal(entry.limit.context, 1_000_000, id)
    assert.equal(entry.tag, undefined, id)
  }
  const kimi = entries.find((entry) => entry.id === "kimi-k2.7-code")
  assert.equal(kimi.limit.context, 229376)
  assert.equal(kimi.tag, "229K")
  const minimax = entries.find((entry) => entry.id === "MiniMax-M2.5")
  assert.equal(minimax.limit.context, 196608)
  assert.equal(minimax.tag, "197K")
  for (const entry of entries) {
    if (entry.tag !== undefined) assert.ok(entry.tag.length <= 16, entry.id)
  }
})

test("上游已有 tag 时与上下文 K tag 合并，总长不超过 16 字", () => {
  const merged = catalogEntryOf("m-small", [{ model: "m-small", name: "m-small", contextWindow: 229376, tag: " 新模型 " }])
  assert.equal(merged.tag, "229K · 新模型")
  assert.ok(merged.tag.length <= 16)
  const longTag = catalogEntryOf("m-long", [{ model: "m-long", name: "m-long", contextWindow: 196608, tag: "VeryLongUpstreamTag" }])
  assert.ok(longTag.tag.length <= 16)
  assert.ok(longTag.tag.startsWith("197K"))
  assert.match(longTag.tag, /…$/)
  const big = catalogEntryOf("m-big", [{ model: "m-big", name: "m-big", contextWindow: 1048576, tag: "Pro" }])
  assert.equal(big.limit.context, 1_000_000)
  assert.equal(big.tag, "Pro")
  const missingContext = catalogEntryOf("m-unknown", [{ model: "m-unknown", name: "m-unknown" }])
  assert.equal(missingContext.limit, undefined)
  assert.equal(missingContext.tag, undefined)
})

test("已有上下文 K tag 片段先剥离，不出现 229K · 229K", () => {
  const cases = [
    ["229K", "229K"],
    ["上下文 · 229K", "229K"],
    ["上下文·229K", "229K"],
    ["上下文 229K", "229K"],
    ["229K · 上下文", "229K"],
    ["229K · 新模型", "229K · 新模型"],
    ["新模型 · 229K", "229K · 新模型"],
    ["上下文 · 229K · 新模型", "229K · 新模型"],
    ["新模型 · 上下文 · 229K", "229K · 新模型"],
    ["229K 新模型", "229K · 新模型"],
    ["免费 · 229K · 限时", "229K · 免费 · 限时"],
  ]
  for (const [upstream, expected] of cases) {
    const entry = catalogEntryOf("m-dup", [{ model: "m-dup", name: "m-dup", contextWindow: 229376, tag: upstream }])
    assert.equal(entry.tag, expected, upstream)
    assert.ok(entry.tag.length <= 16, upstream)
    assert.equal(entry.tag.includes("229K · 229K"), false, upstream)
  }
  const stale = catalogEntryOf("m-stale", [{ model: "m-stale", name: "m-stale", contextWindow: 196608, tag: "上下文 · 229K" }])
  assert.equal(stale.tag, "197K")
})

test("代理对安全截断：不超过 16 字且不留孤立代理项", () => {
  const emojiTag = `a${"🎨".repeat(10)}`
  for (const contextWindow of [196608, 1048576]) {
    const entry = catalogEntryOf("m-emoji", [{ model: "m-emoji", name: "m-emoji", contextWindow, tag: emojiTag }])
    assert.ok(entry.tag.length <= 16, `${contextWindow}:${entry.tag.length}`)
    assert.equal(entry.tag.endsWith("…"), true)
    assert.equal(entry.tag.isWellFormed(), true)
    assert.equal(/[\uD800-\uDFFF]/.test(entry.tag.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, "")), false)
  }
  const merged = catalogEntryOf("m-emoji-merged", [{ model: "m-emoji-merged", name: "m-emoji-merged", contextWindow: 229376, tag: "🎨".repeat(8) }])
  assert.ok(merged.tag.length <= 16)
  assert.equal(merged.tag.startsWith("229K·"), true)
  assert.equal(merged.tag.isWellFormed(), true)
})

test("显示名包含公开 id 的字母数字，缺失日期后缀自动补齐", () => {
  const entries = normalizeCatalog(capture.data.models)
  for (const entry of entries) assert.ok(idKeyOf(entry.name).includes(idKeyOf(entry.id)), entry.id)
  const deepseek = entries.find((entry) => entry.id === "deepseek-v4.1-flash-1017")
  assert.equal(deepseek.name, "DeepSeek-v4.1-flash 1017")
  const synthetic = catalogEntryOf("deepseek-v4.1-flash-1214", [{ model: "deepseek-v4.1-flash-1214", name: "DeepSeek-v4.1-flash" }])
  assert.equal(synthetic.name, "DeepSeek-v4.1-flash 1214")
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
  const reversed = catalogEntryOf("real-model-2", [
    { model: "real-model-2", name: "Real", contextWindow: 8000, contextWindowList: [{ value: 20000 }], maxTokens: 100 },
    { model: "real-model-2", name: "Other", contextWindow: 3000, maxTokens: 4000, deepThinking: true, reasoningEffortList: [{ value: "max" }] },
  ])
  assert.equal(reversed.name, "Real model-2")
  assert.equal(reversed.limit.context, 20000)
  assert.equal(reversed.limit.output, 4000)
  assert.equal(reversed.capabilities.reasoning, true)
  assert.deepEqual(Object.keys(reversed.variants), ["max"])
})

test("show:false 的模型标 disabled，可用目录过滤掉它", () => {
  const entry = catalogEntryOf("hidden-model", [{ model: "hidden-model", name: "Hidden", show: false, contextWindow: 32000, maxTokens: 4000 }])
  assert.equal(entry.disabled, true)
  assert.ok(entry.disabledReason)
  const visible = catalogEntryOf("visible-model", [{ model: "visible-model", name: "visible-model", show: true }])
  assert.deepEqual(availableEntries([entry, visible]).map((item) => item.id), ["visible-model"])
  assert.deepEqual(availableEntries([entry]).map((item) => item.id), ["hidden-model"])
})

test("可用性过滤剔除不可用名单，过滤为空时回退完整目录", () => {
  const entries = normalizeCatalog(capture.data.models)
  const filtered = availableEntries(entries, { unavailable: ["glm-5.3", "kbot/kimi-k2.7-code"] })
  assert.equal(filtered.length, entries.length - 2)
  assert.equal(filtered.some((entry) => entry.id === "glm-5.3" || entry.id === "kimi-k2.7-code"), false)
  assert.deepEqual(
    availableEntries(entries, { unavailable: entries.map((entry) => entry.id) }).map((entry) => entry.id),
    entries.map((entry) => entry.id),
  )
  const allHidden = entries.map((entry) => ({ ...entry, disabled: true }))
  assert.deepEqual(availableEntries(allHidden).map((entry) => entry.id), entries.map((entry) => entry.id))
  const shown = availableEntries(entries)
  assert.equal(shown.length, entries.length)
  assert.equal(shown.some((entry) => entry.disabled === true), false)
})

test("按 id 或显示名都能找到模型，大小写与 kbot/ 前缀等价", () => {
  const entries = normalizeCatalog(capture.data.models)
  assert.equal(findEntry(entries, "qwen3.8-max").id, "qwen3.8-max")
  assert.equal(findEntry(entries, "Qwen3.8-Max").id, "qwen3.8-max")
  assert.equal(findEntry(entries, "QWEN3.8-MAX").id, "qwen3.8-max")
  assert.equal(findEntry(entries, "kbot/Qwen3.8-Max").id, "qwen3.8-max")
  assert.equal(findEntry(entries, "DeepSeek-v4.1-flash 1017").id, "deepseek-v4.1-flash-1017")
  assert.equal(findEntry(entries, "missing"), null)
  assert.equal(entryForRequest(entries, "missing").id, "missing")
  assert.equal(entryForRequest(entries, "kbot/missing").id, "missing")
  assert.equal(entryForRequest(entries, "kbot/Qwen3.8-Flash").id, "qwen3.8-flash")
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

test("响应 model 统一回显请求的公开模型 id，不泄漏上游 raw id", () => {
  assert.equal(servedModelFor("qwen3.8-flash", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor("kbot/qwen3.8-flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor("qwen3.8-flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor("", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor(null, { entryId: "only-entry" }), "only-entry")
  assert.equal(servedModelFor("other-real-model", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor("Qwen3.8-Flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor("raw-internal-id", { hostModel: "Qwen3.8-Flash", entryId: "qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(servedModelFor("fake-label", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash", echoLabels: { "fake-label": "" } }), "qwen3.8-flash")
  assert.equal(servedModelFor("fake-label", { hostModel: "kbot/qwen3.8-flash", entryId: "qwen3.8-flash", echoLabels: { "fake-label": "qwen3.8-max" } }), "qwen3.8-flash")
  assert.equal(servedModelFor("raw", { hostModel: "kbot/old-flash", aliases: { "old-flash": "qwen3.8-flash" } }), "qwen3.8-flash")
  assert.equal(servedModelFor("raw", { hostModel: "kbot/qwen3.8-flash" }), "qwen3.8-flash")
  assert.equal(publicModelIdOf("kbot/qwen3.8-flash"), "qwen3.8-flash")
  assert.equal(publicModelIdOf("old-flash", { aliases: { "old-flash": "qwen3.8-flash" } }), "qwen3.8-flash")
  assert.equal(isRequestEcho("other-real-model", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), false)
  assert.equal(isRequestEcho("qwen3.8-flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), true)
  assert.equal(isRequestEcho("Qwen3.8-Flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), true)
  assert.equal(isRequestEcho("kbot/qwen3.8-flash", { hostModel: "qwen3.8-flash", entryId: "qwen3.8-flash" }), true)
  assert.equal(isRequestEcho("qwen3.8-flash", { hostModel: "Qwen3.8-Flash", entryId: "qwen3.8-flash" }), true)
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
