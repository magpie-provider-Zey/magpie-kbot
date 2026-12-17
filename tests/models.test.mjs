import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { catalogEntryOf, createCatalogCache, entryForRequest, findEntry, normalizeCatalog } from "../src/models.mjs"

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
