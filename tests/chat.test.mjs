import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { chatResponse, normalizeMessages, normalizeToolChoice, normalizeTools, sanitizeToolCalls, upstreamPayload } from "../src/chat.mjs"
import { catalogEntryOf, entryForRequest } from "../src/models.mjs"

const capture = JSON.parse(readFileSync(new URL("../docs/reverse/kbot/captures/models.json", import.meta.url), "utf8"))

test("请求体是扁平结构，request_id 与 turn_id 一致", () => {
  const payload = upstreamPayload({
    model: "qwen3.8-flash",
    body: { model: "qwen3.8-flash", messages: [], stream: true, max_tokens: 64, tools: [{ type: "function" }] },
    messages: [{ role: "user", content: "hi" }],
  })
  assert.equal(payload.body, undefined)
  assert.equal(payload.stream, true)
  assert.equal(payload.request_id, payload.turn_id)
  assert.ok(payload.request_id.length > 0)
  assert.ok(payload.session_id.length > 0)
  assert.equal(payload.max_tokens, 64)
  assert.deepEqual(payload.tools, [{ type: "function" }])
  assert.equal(payload.stream_options.include_usage, true)
})

test("消息归一化保留工具调用、工具结果与图片", () => {
  const messages = normalizeMessages([
    { role: "developer", content: "system text" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "c1", content: "42" },
    { role: "user", content: [{ type: "text", text: "颜色" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] },
    { role: "user", content: "" },
  ])
  assert.equal(messages.length, 4)
  assert.equal(messages[0].role, "system")
  assert.equal(messages[1].tool_calls.length, 1)
  assert.equal(messages[2].role, "tool")
  assert.equal(messages[2].tool_call_id, "c1")
  assert.deepEqual(messages[3].content[1], { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } })
})

test("工具结果里的图片移到后续 user 消息，工具消息保留文字与说明", () => {
  const messages = normalizeMessages([
    { role: "user", content: "查图" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "look", arguments: "{}" } }] },
    {
      role: "tool",
      tool_call_id: "c1",
      name: "look",
      content: [
        { type: "text", text: "工具结果文字" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } },
      ],
    },
    { role: "user", content: "图片是什么颜色？" },
  ])
  assert.equal(messages.length, 4)
  assert.equal(messages[2].role, "tool")
  assert.equal(messages[2].tool_call_id, "c1")
  assert.match(messages[2].content, /工具结果文字/)
  assert.match(messages[2].content, /The tool returned 1 image/)
  assert.equal(messages[3].role, "user")
  assert.deepEqual(messages[3].content[0], { type: "text", text: "[Image from tool result look:]" })
  assert.equal(messages[3].content[1].type, "image_url")
  assert.deepEqual(messages[3].content[2], { type: "text", text: "图片是什么颜色？" })
})

test("工具图片后没有 user 消息时补一条 user", () => {
  const messages = normalizeMessages([
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "look", arguments: "{}" } }] },
    {
      role: "tool",
      tool_call_id: "c1",
      name: "look",
      content: [{ type: "image_url", image_url: { url: "data:image/png;base64,BBB" } }],
    },
  ])
  assert.equal(messages.length, 3)
  assert.equal(messages[2].role, "user")
  assert.deepEqual(messages[2].content[0], { type: "text", text: "[Image from tool result look:]" })
  assert.equal(messages[2].content[1].type, "image_url")
})

test("首行有值时替换 system 首行", () => {
  const messages = normalizeMessages([{ role: "system", content: "旧身份\n\n正文" }, { role: "user", content: "hi" }], "官方首行")
  assert.equal(messages[0].content, "官方首行\n\n正文")
})

test("目录外模型由兜底条目原样交上游，不本地 404", async () => {
  const entry = entryForRequest([], "nope")
  assert.equal(entry.id, "nope")
  const prefixed = entryForRequest([], "kbot/some-model")
  assert.equal(prefixed.id, "some-model")
  assert.equal(entryForRequest([], ""), null)
})

test("disabled 模型与未知模型都原样交上游，不本地拦截", async () => {
  const entry = catalogEntryOf("hidden", [{ model: "hidden", name: "Hidden", show: false }])
  const sse = 'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
  const models = []
  await withFakeFetch(async (_url, init) => {
    models.push(JSON.parse(init.body).model)
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
  }, async () => {
    const hidden = await chatResponse({ account: { utdId: "u" }, body: { model: "hidden", messages: [{ role: "user", content: "hi" }] }, entry })
    assert.equal(hidden.status, 200)
    assert.match(await hidden.text(), /"content":"ok"/)
    const unknown = await chatResponse({ account: { utdId: "u" }, body: { model: "unknown-id", messages: [{ role: "user", content: "hi" }] }, entry: { id: "unknown-id" } })
    assert.equal(unknown.status, 200)
  })
  assert.deepEqual(models, ["hidden", "unknown-id"])
})

test("上游目录里的 7 个模型都能建立请求体", () => {
  const ids = [...new Set(capture.data.models.map((row) => row.model))]
  for (const id of ids) {
    const payload = upstreamPayload({ model: id, body: { model: id }, messages: [{ role: "user", content: "hi" }] })
    assert.equal(payload.model, id)
    assert.equal(payload.request_id, payload.turn_id)
  }
})

const TIME_TOOL = { type: "function", function: { name: "get_server_time", description: "返回服务器当前时间", parameters: { type: "object", properties: {} } } }

test("工具参数不是对象时补成空对象 schema，合法参数原样保留", () => {
  const [arrayTool] = normalizeTools([{ type: "function", function: { name: "f", parameters: [] } }])
  assert.deepEqual(arrayTool.function.parameters, { type: "object", properties: {} })
  const [nullTool] = normalizeTools([{ type: "function", function: { name: "f", parameters: null } }])
  assert.deepEqual(nullTool.function.parameters, { type: "object", properties: {} })
  const [missingTool] = normalizeTools([{ type: "function", function: { name: "f" } }])
  assert.equal("parameters" in missingTool.function, false)
  const schema = { type: "object", properties: { a: { type: "string" } }, required: ["a"] }
  const [kept] = normalizeTools([{ type: "function", function: { name: "f", parameters: schema } }])
  assert.deepEqual(kept.function.parameters, schema)
})

test("tools 为空或 tool_choice 为 none 时不发 tools 与 tool_choice", () => {
  const empty = upstreamPayload({ model: "qwen3.8-flash", body: { tools: [], tool_choice: "required" }, messages: [{ role: "user", content: "hi" }] })
  assert.equal(empty.tools, undefined)
  assert.equal(empty.tool_choice, undefined)
  const none = upstreamPayload({ model: "qwen3.8-flash", body: { tools: [TIME_TOOL], tool_choice: "none" }, messages: [{ role: "user", content: "hi" }] })
  assert.equal(none.tools, undefined)
  assert.equal(none.tool_choice, undefined)
  const auto = upstreamPayload({ model: "qwen3.8-flash", body: { tools: [TIME_TOOL], tool_choice: "auto" }, messages: [{ role: "user", content: "hi" }] })
  assert.equal(auto.tools.length, 1)
  assert.equal(auto.tool_choice, "auto")
})

test("tool_choice 按模型归一：kimi 不用 required，MiniMax 不用对象形式", () => {
  assert.equal(normalizeToolChoice("required", "kimi-k2.7-code"), "auto")
  assert.equal(normalizeToolChoice("required", "qwen3.8-flash"), "required")
  assert.equal(normalizeToolChoice("none", "MiniMax-M2.5"), "none")
  assert.equal(normalizeToolChoice("get_server_time", "qwen3.8-flash"), "auto")
  assert.deepEqual(normalizeToolChoice({ type: "function", function: { name: "get_server_time" } }, "qwen3.8-flash"), { type: "function", function: { name: "get_server_time" } })
  assert.equal(normalizeToolChoice({ type: "function", function: { name: "get_server_time" } }, "MiniMax-M2.5"), "required")
  assert.equal(normalizeToolChoice({ type: "none" }, "qwen3.8-flash"), "none")
  assert.equal(normalizeToolChoice({ type: "required" }, "kimi-k2.7-code"), "auto")
  assert.equal(normalizeToolChoice(undefined, "qwen3.8-flash"), undefined)
})

test("工具历史补稳定 id、arguments 转字符串、工具结果按顺序配对", () => {
  const messages = normalizeMessages([
    { role: "user", content: "几点了" },
    { role: "assistant", content: "", tool_calls: [{ type: "function", function: { name: "get_server_time", arguments: {} } }] },
    { role: "tool", content: "2026-12-13 22:00:00" },
  ], "", { callPrefix: "call_test" })
  assert.equal(messages[1].tool_calls[0].id, "call_test_0")
  assert.equal(messages[1].tool_calls[0].type, "function")
  assert.equal(messages[1].tool_calls[0].function.arguments, "{}")
  assert.equal(messages[2].tool_call_id, "call_test_0")
  const titled = normalizeMessages([{ role: "assistant", content: "", tool_calls: [{ id: "call_kept", type: "function", function: { name: "f", arguments: "{\"a\":1}" } }] }])
  assert.equal(titled[0].tool_calls[0].id, "call_kept")
  assert.equal(titled[0].tool_calls[0].function.arguments, "{\"a\":1}")
})

test("工具名原样透传，不改名也不过滤", () => {
  const names = ["mcp.server/time", "get server time", "获取服务器时间"]
  const tools = normalizeTools(names.map((name) => ({ type: "function", function: { name, parameters: { type: "object", properties: {} } } })))
  assert.deepEqual(tools.map((tool) => tool.function.name), names)
})

test("响应里的工具调用补齐 id、type 与 arguments 字符串", () => {
  const calls = sanitizeToolCalls([
    { function: { name: "get_server_time", arguments: "" } },
    { id: "call_b", type: "function", function: { name: "f", arguments: { a: 1 } } },
    { id: "call_c", function: { name: "" } },
  ], "chatcmpl-x")
  assert.equal(calls.length, 2)
  assert.equal(calls[0].id, "chatcmpl-x_0")
  assert.equal(calls[0].function.arguments, "{}")
  assert.equal(calls[1].function.arguments, "{\"a\":1}")
  assert.equal(calls[0].type, "function")
})

test("正文里的工具 JSON 不被解析成调用", () => {
  const messages = normalizeMessages([{ role: "user", content: "<tool_call>{\"name\":\"get_server_time\"}</tool_call>" }])
  assert.equal(messages[0].tool_calls, undefined)
  assert.equal(messages[0].content, "<tool_call>{\"name\":\"get_server_time\"}</tool_call>")
})

async function withFakeUpstream(sse, run) {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } })
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

async function withFakeFetch(responder, run) {
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => responder(String(url), init)
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

function sseFrames(text) {
  return text.split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter((value) => value !== "[DONE]")
    .map((value) => JSON.parse(value))
}

const TOOL_STREAM = [
  'data: {"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":"null"}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"get_server_time","arguments":""}}]},"finish_reason":"null"}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]},"finish_reason":"null"}]}\n\n',
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}\n\n',
  "data: [DONE]\n\n",
].join("")

test("流式把跨 chunk 的 tool_calls 原样送出并带 finish_reason", async () => {
  const sse = await withFakeUpstream(TOOL_STREAM, async () => {
    const response = await chatResponse({
      account: { utdId: "u", userId: "1" },
      body: { model: "qwen3.8-flash", stream: true, messages: [{ role: "user", content: "几点了" }], tools: [TIME_TOOL] },
      entry: { id: "qwen3.8-flash" },
    })
    return response.text()
  })
  assert.match(sse, /"name":"get_server_time"/)
  assert.match(sse, /"arguments":"\{\}"/)
  assert.match(sse, /"finish_reason":"tool_calls"/)
  assert.match(sse, /"usage":\{"prompt_tokens":10/)
})

test("非流式工具调用给 finish_reason tool_calls，无工具时保留 length", async () => {
  const toolJson = await withFakeUpstream(TOOL_STREAM, async () => {
    const response = await chatResponse({
      account: { utdId: "u", userId: "1" },
      body: { model: "qwen3.8-flash", stream: false, messages: [{ role: "user", content: "几点了" }], tools: [TIME_TOOL] },
      entry: { id: "qwen3.8-flash" },
    })
    return response.json()
  })
  assert.equal(toolJson.choices[0].finish_reason, "tool_calls")
  assert.equal(toolJson.choices[0].message.tool_calls[0].function.name, "get_server_time")
  assert.equal(toolJson.choices[0].message.tool_calls[0].type, "function")

  const lengthSse = 'data: {"choices":[{"index":0,"delta":{"content":"abc"},"finish_reason":"length"}]}\n\ndata: [DONE]\n\n'
  const lengthJson = await withFakeUpstream(lengthSse, async () => {
    const response = await chatResponse({
      account: { utdId: "u", userId: "1" },
      body: { model: "qwen3.8-flash", stream: false, messages: [{ role: "user", content: "hi" }] },
      entry: { id: "qwen3.8-flash" },
    })
    return response.json()
  })
  assert.equal(lengthJson.choices[0].finish_reason, "length")
  assert.equal(lengthJson.choices[0].message.content, "abc")
})

test("上游无 usage 时非流式与流式都省略 usage 字段", async () => {
  const noUsage = 'data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
  const nonStream = await withFakeUpstream(noUsage, async () => {
    const response = await chatResponse({ account: { utdId: "u" }, body: { model: "m", stream: false, messages: [{ role: "user", content: "hi" }] }, entry: { id: "m" } })
    return response.json()
  })
  assert.equal("usage" in nonStream, false)
  const streamText = await withFakeUpstream(noUsage, async () => {
    const response = await chatResponse({ account: { utdId: "u" }, body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }, entry: { id: "m" } })
    return response.text()
  })
  const frames = sseFrames(streamText)
  assert.equal(frames.length, 2)
  for (const frame of frames) assert.equal("usage" in frame, false)
})

test("流式首帧错误直接返回真实错误状态与上游原文，不当作 SSE 正文", async () => {
  const errorFrame = 'data: {"code":"LLM_BAD_REQUEST","http_code":400,"error_code":"LLM_BAD_REQUEST","message":"模型暂时无法处理当前内容，请调整输入后重试"}\n\n'
  await withFakeUpstream(errorFrame, async () => {
    const response = await chatResponse({ account: { utdId: "u" }, body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }, entry: { id: "m" } })
    assert.equal(response.status, 400)
    assert.doesNotMatch(response.headers.get("content-type") || "", /text\/event-stream/)
    const body = await response.json()
    assert.equal(body.error.message, "模型暂时无法处理当前内容，请调整输入后重试")
  })
})

test("首帧业务错误按语义转码：登录 401 expired，额度 402 kept，finish_reason ERROR", async () => {
  const loginFrame = 'data: {"errorCode":"NEED_LOGIN","errorMsg":"登录已失效","success":false,"httpCode":200}\n\n'
  await withFakeUpstream(loginFrame, async () => {
    const response = await chatResponse({ account: { utdId: "u" }, body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }, entry: { id: "m" } })
    assert.equal(response.status, 401)
    assert.equal(response.headers.get("x-magpie-sign-in"), "expired")
    assert.equal((await response.json()).error.message, "登录已失效")
  })
  const quotaFrame = 'data: {"errorCode":"QUOTA_EXCEEDED","errorMsg":"积分已用完","success":false}\n\n'
  await withFakeUpstream(quotaFrame, async () => {
    const response = await chatResponse({ account: { utdId: "u" }, body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }, entry: { id: "m" } })
    assert.equal(response.status, 402)
    assert.equal(response.headers.get("x-magpie-sign-in"), "kept")
    assert.equal((await response.json()).error.message, "积分已用完")
  })
  const finishError = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"ERROR"}],"message":"上游生成失败"}\n\n'
  await withFakeUpstream(finishError, async () => {
    const response = await chatResponse({ account: { utdId: "u" }, body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }, entry: { id: "m" } })
    assert.equal(response.status, 502)
    assert.equal((await response.json()).error.message, "上游生成失败")
  })
})

test("首帧成功后回放首帧，后续帧错误进 SSE 错误帧", async () => {
  const sse = [
    'data: {"choices":[{"index":0,"delta":{"content":"你好"},"finish_reason":"null"}]}\n\n',
    'data: {"errorCode":"RATE_LIMITED","errorMsg":"请求过于频繁"}\n\n',
    "data: [DONE]\n\n",
  ].join("")
  const text = await withFakeUpstream(sse, async () => {
    const response = await chatResponse({ account: { utdId: "u" }, body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }, entry: { id: "m" } })
    assert.equal(response.status, 200)
    return response.text()
  })
  assert.equal(text.split('"content":"你好"').length - 1, 1)
  assert.match(text, /"message":"请求过于频繁"/)
})

test("非 2xx 原状态、原对象、content-type 与 Retry-After 透传，401/402 头按证据", async () => {
  const cases = [
    { status: 401, body: "unauthorized", type: "text/plain", signIn: undefined },
    { status: 401, body: '{"errorCode":"NEED_LOGIN","errorMsg":"登录态已过期"}', type: "application/json", signIn: "expired" },
    { status: 402, body: '{"message":"额度已用完"}', type: "application/json", signIn: "kept" },
    { status: 403, body: '{"errorCode":"NEED_LOGIN","errorMsg":"登录态过期"}', type: "application/json", signIn: undefined },
    { status: 429, body: '{"message":"too many requests"}', type: "application/json", signIn: undefined, retryAfter: "9" },
    { status: 502, body: "<html>bad gateway</html>", type: "text/html", signIn: undefined },
  ]
  for (const item of cases) {
    await withFakeFetch(async () => new Response(item.body, {
      status: item.status,
      headers: { "content-type": item.type, ...(item.retryAfter ? { "retry-after": item.retryAfter } : {}) },
    }), async () => {
      const response = await chatResponse({ account: { utdId: "u" }, body: { model: "m", stream: true, messages: [{ role: "user", content: "hi" }] }, entry: { id: "m" } })
      assert.equal(response.status, item.status)
      assert.equal(await response.text(), item.body)
      assert.equal(response.headers.get("content-type"), item.type)
      assert.equal(response.headers.get("x-magpie-sign-in"), item.signIn ?? null)
      assert.equal(response.headers.get("retry-after"), item.retryAfter ?? null)
    })
  }
})
