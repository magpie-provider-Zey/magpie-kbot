import test from "node:test"
import assert from "node:assert/strict"

import { DEFAULT_BASE, filterKbotModels, planText, probeLive } from "../scripts/probe-live.mjs"

test("probe-live 默认只打印计划，不发任何请求", async () => {
  let calls = 0
  const result = await probeLive({
    run: false,
    fetchImpl: async () => {
      calls += 1
      throw new Error("should not fetch")
    },
  })
  assert.equal(result.ran, false)
  assert.equal(result.ok, true)
  assert.equal(calls, 0)
  assert.match(result.plan, /GET \/v1\/models/)
  assert.match(result.plan, /3426/)
  assert.match(result.plan, /never call 3425 directly/)
  assert.equal(planText("http://127.0.0.1:9999").includes("9999"), true)
  assert.equal(DEFAULT_BASE, "http://127.0.0.1:3426")
})

test("probe-live 只发 GET /v1/models，过滤出 kbot 模型", async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return new Response(JSON.stringify({
      object: "list",
      data: [
        { id: "kbot/qwen3.8-flash" },
        { id: "other/model" },
        { id: "kbot/deepseek-v4-pro" },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } })
  }
  const result = await probeLive({ base: "http://127.0.0.1:3426/", run: true, fetchImpl })
  assert.equal(result.ran, true)
  assert.equal(result.ok, true)
  assert.equal(result.status, 200)
  assert.equal(result.url, "http://127.0.0.1:3426/v1/models")
  assert.deepEqual(result.models, ["kbot/qwen3.8-flash", "kbot/deepseek-v4-pro"])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.method, "GET")
  assert.equal(calls[0].url, "http://127.0.0.1:3426/v1/models")
})

test("probe-live 上游非 200 或没有 kbot 模型时返回失败", async () => {
  const notOk = await probeLive({
    run: true,
    fetchImpl: async () => new Response("down", { status: 503, headers: { "content-type": "text/plain" } }),
  })
  assert.equal(notOk.ok, false)
  assert.equal(notOk.status, 503)
  const empty = await probeLive({
    run: true,
    fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: "other/model" }] }), { status: 200 }),
  })
  assert.equal(empty.ok, false)
  assert.deepEqual(empty.models, [])
})

test("filterKbotModels 兼容数组与字符串条目", () => {
  assert.deepEqual(filterKbotModels({ data: ["kbot/a", "x/b", { id: "kbot/c" }] }), ["kbot/a", "kbot/c"])
  assert.deepEqual(filterKbotModels({ models: [{ id: "kbot/d" }] }), ["kbot/d"])
  assert.deepEqual(filterKbotModels(null), [])
})

test("probe-live 请求失败时抛出错误，由 CLI 转为失败退出", async () => {
  await assert.rejects(
    () => probeLive({ run: true, fetchImpl: async () => { throw new Error("connect refused") } }),
    /connect refused/,
  )
})
