import test from "node:test"
import assert from "node:assert/strict"

import {
  CHAT_FIRST_BYTE_TIMEOUT_MS,
  CHAT_IDLE_TIMEOUT_MS,
  CONTENT_FILTER_HINT,
  PERMISSION_HINT,
  RATE_LIMIT_HINT,
  RISK_BLOCK_HINT,
  classifyForbidden,
  errorFromPayload,
  errorFromResponse,
  errorOfFrame,
  listModels,
  openChat,
  readUsage,
} from "../src/harness.mjs"
import { uopAccessRequest } from "../src/uop.mjs"

async function withFakeFetch(responder, run) {
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => responder(String(url), init)
  try {
    return await run()
  } finally {
    globalThis.fetch = original
  }
}

function timeoutFailure() {
  return new DOMException("The operation was aborted due to timeout", "TimeoutError")
}

async function collectFrames(body) {
  return withFakeFetch(async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }), async () => {
    const stream = await openChat({ utdId: "u", userId: "1" }, { payload: { request_id: "req-sse" } })
    const frames = []
    while (true) {
      const next = await stream.nextFrame()
      if (next.done) break
      frames.push(next.frame)
    }
    return frames
  })
}

test("SSE 流结束但缓冲区末行没有换行时仍解析出帧", async () => {
  const body = 'data: {"choices":[{"index":0,"delta":{"content":"tail"},"finish_reason":"stop"}]}'
  const frames = await collectFrames(body)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].choices[0].delta.content, "tail")
})

test("SSE 末尾 [DONE] 无换行也能正常结束", async () => {
  const body = 'data: {"choices":[{"index":0,"delta":{"content":"tail"},"finish_reason":"stop"}]}\n\ndata: [DONE]'
  const frames = await collectFrames(body)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].choices[0].delta.content, "tail")
})

test("SSE 连续 data: 行按规范以换行拼接后解析", async () => {
  const body = [
    'data: {"choices":[{"index":0,',
    'data: "delta":{"content":"multi"},"finish_reason":"stop"}]}',
    "",
    "data: [DONE]",
    "",
  ].join("\n")
  const frames = await collectFrames(body)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].choices[0].delta.content, "multi")
})

test("SSE 支持 CRLF 行尾与注释行", async () => {
  const body = ': keepalive\r\ndata: {"choices":[{"index":0,"delta":{"content":"crlf"},"finish_reason":"stop"}]}\r\n\r\ndata: [DONE]\r\n\r\n'
  const frames = await collectFrames(body)
  assert.equal(frames.length, 1)
  assert.equal(frames[0].choices[0].delta.content, "crlf")
})

test("目录与额度请求带 AbortSignal 超时信号，超时转 504 明确错误", async () => {
  const signals = []
  await withFakeFetch(async (_url, init) => {
    signals.push(init?.signal)
    throw timeoutFailure()
  }, async () => {
    await assert.rejects(() => listModels({ utdId: "u" }), (error) => {
      assert.equal(error.status, 504)
      assert.match(error.message, /超时/)
      return true
    })
    await assert.rejects(() => readUsage({ utdId: "u" }), (error) => {
      assert.equal(error.status, 504)
      assert.match(error.message, /超时/)
      return true
    })
  })
  assert.equal(signals.length, 2)
  for (const signal of signals) assert.ok(signal instanceof AbortSignal)
})

test("登录换票请求带 AbortSignal 超时信号，超时转 504 明确错误", async () => {
  let signal
  await withFakeFetch(async (_url, init) => {
    signal = init?.signal
    throw timeoutFailure()
  }, async () => {
    await assert.rejects(
      () => uopAccessRequest({ method: "cas.sendSmsCodeForLogin", utdid: "utdid-test", params: { mobile: "13800000000" } }),
      (error) => {
        assert.equal(error.status, 504)
        assert.match(error.message, /超时/)
        return true
      },
    )
  })
  assert.ok(signal instanceof AbortSignal)
})

test("非超时网络错误原样抛出，不改写状态", async () => {
  await withFakeFetch(async () => { throw new TypeError("fetch failed") }, async () => {
    await assert.rejects(() => listModels({ utdId: "u" }), (error) => {
      assert.equal(error.name, "TypeError")
      assert.equal(error.status, undefined)
      assert.equal(error.message, "fetch failed")
      return true
    })
  })
})

test("聊天流首包超时：fetch 挂起返回 504 首包超时", async () => {
  await withFakeFetch(() => new Promise(() => {}), async () => {
    const started = Date.now()
    await assert.rejects(
      () => openChat({ utdId: "u", userId: "1" }, { payload: { request_id: "req-timeout" }, firstByteTimeoutMs: 25 }),
      (error) => {
        assert.equal(error.status, 504)
        assert.equal(error.code, "stream_first_byte_timeout")
        assert.match(error.message, /首包超时/)
        return true
      },
    )
    assert.ok(Date.now() - started < 1000)
  })
})

test("聊天流首包超时：响应头已到但首个数据块不来也返回 504", async () => {
  const body = new ReadableStream({ start() {} })
  await withFakeFetch(async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }), async () => {
    const stream = await openChat({ utdId: "u", userId: "1" }, { payload: { request_id: "req-stall" }, firstByteTimeoutMs: 25 })
    await assert.rejects(() => stream.nextFrame(), (error) => {
      assert.equal(error.status, 504)
      assert.match(error.message, /首包超时/)
      return true
    })
  })
})

test("聊天流空闲超时：首帧正常后停住返回 504 空闲超时", async () => {
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"null"}]}\n\n'))
    },
  })
  await withFakeFetch(async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }), async () => {
    const stream = await openChat(
      { utdId: "u", userId: "1" },
      { payload: { request_id: "req-idle" }, firstByteTimeoutMs: 1000, idleTimeoutMs: 25 },
    )
    const first = await stream.nextFrame()
    assert.equal(first.frame.choices[0].delta.content, "hi")
    await assert.rejects(() => stream.nextFrame(), (error) => {
      assert.equal(error.status, 504)
      assert.equal(error.code, "stream_idle_timeout")
      assert.match(error.message, /空闲超时/)
      return true
    })
  })
})

test("聊天流空闲计时在每块数据到达时重置", async () => {
  const encoder = new TextEncoder()
  const body = new ReadableStream({
    start(controller) {
      setTimeout(() => controller.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"a"},"finish_reason":"null"}]}\n\n')), 15)
      setTimeout(() => controller.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"b"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')), 30)
      setTimeout(() => controller.close(), 45)
    },
  })
  await withFakeFetch(async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }), async () => {
    const stream = await openChat(
      { utdId: "u", userId: "1" },
      { payload: { request_id: "req-reset" }, firstByteTimeoutMs: 1000, idleTimeoutMs: 25 },
    )
    const frames = []
    while (true) {
      const next = await stream.nextFrame()
      if (next.done) break
      frames.push(next.frame)
    }
    assert.deepEqual(frames.map((frame) => frame.choices[0].delta.content), ["a", "b"])
  })
})

test("默认聊天超时常量为 60 秒首包与 120 秒空闲", () => {
  assert.equal(CHAT_FIRST_BYTE_TIMEOUT_MS, 60000)
  assert.equal(CHAT_IDLE_TIMEOUT_MS, 120000)
})

test("403 按文案分类为风控/内容过滤/权限并给中文 hint", () => {
  const risk = classifyForbidden('{"errorCode":"RISK_BLOCK","message":"风控拦截"}', { errorCode: "RISK_BLOCK", message: "风控拦截" })
  assert.equal(risk.category, "risk_control")
  assert.equal(risk.hint, RISK_BLOCK_HINT)
  const content = classifyForbidden('{"message":"内容过滤拦截"}', { message: "内容过滤拦截" })
  assert.equal(content.category, "content_filter")
  assert.equal(content.hint, CONTENT_FILTER_HINT)
  const permission = classifyForbidden('{"message":"permission denied"}', { message: "permission denied" })
  assert.equal(permission.category, "permission")
  assert.equal(permission.hint, PERMISSION_HINT)
  const generic = classifyForbidden('{"message":"unknown denial"}', { message: "unknown denial" })
  assert.equal(generic.category, "forbidden")
  assert.match(generic.hint, /403/)

  const response = new Response('{"message":"risk control"}', { status: 403, headers: { "content-type": "application/json" } })
  const error = errorFromResponse(response, '{"message":"risk control"}')
  assert.equal(error.status, 403)
  assert.equal(error.category, "risk_control")
  assert.match(error.hint, /风控/)
  const payloadError = errorFromPayload('{"success":false,"message":"内容过滤拦截"}')
  assert.equal(payloadError.status, 403)
  assert.equal(payloadError.category, "content_filter")
  assert.match(payloadError.hint, /内容过滤/)
  const permissionPayload = errorFromPayload('{"success":false,"message":"无权限访问"}')
  assert.equal(permissionPayload.status, 403)
  assert.equal(permissionPayload.category, "permission")
})

test("429 保留 Retry-After 并带限流分类与中文 hint", () => {
  const text = '{"message":"too many requests"}'
  const response = new Response(text, { status: 429, headers: { "content-type": "application/json", "retry-after": "9" } })
  const error = errorFromResponse(response, text)
  assert.equal(error.status, 429)
  assert.equal(error.retryAfter, "9")
  assert.equal(error.category, "rate_limit")
  assert.equal(error.hint, RATE_LIMIT_HINT)
  const payloadError = errorFromPayload('{"success":false,"errorMsg":"请求过于频繁"}')
  assert.equal(payloadError.status, 429)
  assert.equal(payloadError.category, "rate_limit")
  assert.equal(payloadError.hint, RATE_LIMIT_HINT)
})

test("错误消息与错误正文经脱敏，普通文案不变", () => {
  const text = '{"message":"Authorization: Bearer abcdef1234567890; kpsWg=secret-kps-value"}'
  const response = new Response(text, { status: 500, headers: { "content-type": "application/json" } })
  const error = errorFromResponse(response, text)
  assert.equal(error.message.includes("abcdef1234567890"), false)
  assert.equal(error.message.includes("secret-kps-value"), false)
  assert.equal(error.upstreamBody.includes("abcdef1234567890"), false)
  const payloadError = errorFromPayload('{"success":false,"message":"serviceTicket=sta-secret-ticket-value"}')
  assert.equal(payloadError.message.includes("sta-secret-ticket-value"), false)
  assert.equal(errorFromPayload('{"success":false,"message":"模型不可用"}').status, 404)
})

test("errorOfFrame 不把字符串 0 当错误码，真实错误码仍判错", () => {
  assert.equal(errorOfFrame({ code: "0", choices: [{ index: 0, delta: { content: "ok" } }] }), null)
  assert.equal(errorOfFrame({ code: 0, choices: [{ index: 0, delta: { content: "ok" } }] }), null)
  assert.equal(errorOfFrame({ errorCode: "", choices: [{ index: 0, delta: { content: "ok" } }] }), null)
  const failure = errorOfFrame({ code: "LLM_BAD_REQUEST", message: "bad" })
  assert.ok(failure)
  assert.equal(failure.status, 502)
  const login = errorOfFrame({ errorCode: "NEED_LOGIN", errorMsg: "登录已失效" })
  assert.equal(login.status, 401)
  assert.equal(login.signIn, "expired")
})

test("404 与嵌入状态码的错误分类", () => {
  const notFound = errorFromResponse(new Response('{"message":"not found"}', { status: 404 }), '{"message":"not found"}')
  assert.equal(notFound.status, 404)
  assert.equal(notFound.category, "not_found")
  assert.match(notFound.hint, /模型|接口/)
  const embeddedRisk = errorFromPayload('{"success":false,"httpCode":403,"message":"风控拦截"}')
  assert.equal(embeddedRisk.status, 403)
  assert.equal(embeddedRisk.category, "risk_control")
  const embeddedRate = errorFromPayload('{"success":false,"http_code":429,"message":"too many requests"}')
  assert.equal(embeddedRate.status, 429)
  assert.equal(embeddedRate.category, "rate_limit")
  const embeddedMissing = errorFromPayload('{"success":false,"httpCode":404,"message":"model missing"}')
  assert.equal(embeddedMissing.status, 404)
  assert.equal(embeddedMissing.category, "not_found")
})

test("登录换票错误文本经脱敏", async () => {
  await withFakeFetch(async () => new Response("Bearer abcdef1234567890", { status: 200 }), async () => {
    await assert.rejects(
      () => uopAccessRequest({ method: "cas.sendSmsCodeForLogin", utdid: "utdid-test", params: {} }),
      (error) => {
        assert.match(error.message, /Bearer \[REDACTED\]/)
        assert.equal(error.message.includes("abcdef1234567890"), false)
        return true
      },
    )
  })
})
