import { randomUUID } from "node:crypto"
import { chat as upstreamChat, errorOfFrame, openChat } from "./harness.mjs"
import { UNAVAILABLE_MODEL_IDS, isUnavailableModel, servedModelFor, toolChoicePolicyOf } from "./models.mjs"
import { encodeChunk, encodeDone, encodeError, errorResponse, jsonCompletion, newCompletionId, sseHeaders } from "./protocol.mjs"

const FORWARDED_FIELDS = [
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "presence_penalty",
  "frequency_penalty",
  "stop",
  "parallel_tool_calls",
  "reasoning_effort",
  "response_format",
  "user",
]

const TOOL_CHOICES = new Set(["none", "auto", "required"])
const QUEUE_BUSY_NOTICE = "并发/频率，非欠费：余额与积分充足，无需充值"

// 上游对 qwen4-max 的瞬时 429「当前模型请求较多」（标题/低挡请求高发，2027-01-01 实测）：
// 非流式请求遇 429 退避重试，避免把瞬时限流直接抛给宿主导致账号冷却/改道。
const RATE_RETRY_MAX = 2
const RATE_RETRY_BASE_MS = 1200
const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Quota exhaustion is the host's failCredit path, not a rate storm: it must never start
// an account cooldown (otherwise "out of credits" would be misreported as "rate limited").
function isQuotaExhausted(error) {
  return error?.status === 402 || error?.signIn === "kept" || error?.quotaExhausted === true
}

function pinFirstLine(text, firstLine) {
  const value = String(text ?? "")
  if (!firstLine || value.startsWith(firstLine)) return value
  const breakAt = value.indexOf("\n")
  const rest = breakAt < 0 ? "" : value.slice(breakAt).replace(/^(?:[ \t]*\n)+/, "")
  return rest === "" ? firstLine : `${firstLine}\n\n${rest}`
}

export function normalizeContent(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts = []
  for (const part of content) {
    if (!part || typeof part !== "object") continue
    if (part.type === "text") parts.push({ type: "text", text: String(part.text ?? "") })
    else if (part.type === "image_url" || part.type === "image") {
      const imageUrl = part.image_url && typeof part.image_url === "object" ? part.image_url : { url: part.image_url ?? part.image ?? "" }
      if (imageUrl.url) parts.push({ type: "image_url", image_url: imageUrl })
    }
  }
  return parts
}

function argumentsText(value) {
  if (typeof value === "string") return value
  if (value === undefined || value === null) return "{}"
  return JSON.stringify(value)
}

function parametersObject(parameters) {
  if (parameters === undefined) return undefined
  if (!parameters || typeof parameters !== "object" || Array.isArray(parameters)) return { type: "object", properties: {} }
  return parameters
}

export function normalizeTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return undefined
  return tools.map((tool) => {
    if (!tool || typeof tool !== "object" || Array.isArray(tool)) return tool
    const fn = tool.function
    if (!fn || typeof fn !== "object" || Array.isArray(fn)) return tool
    const parameters = parametersObject(fn.parameters)
    if (parameters === fn.parameters) return tool
    return { ...tool, function: { ...fn, parameters } }
  })
}

export function normalizeToolChoice(toolChoice, model = "") {
  const policy = toolChoicePolicyOf(model)
  if (typeof toolChoice === "string") {
    const value = toolChoice.trim().toLowerCase()
    if (!TOOL_CHOICES.has(value)) return "auto"
    if (value === "required" && policy.noRequired) return "auto"
    return value
  }
  if (!toolChoice || typeof toolChoice !== "object" || Array.isArray(toolChoice)) return undefined
  const type = typeof toolChoice.type === "string" ? toolChoice.type.trim().toLowerCase() : ""
  if (type === "none") return "none"
  if (type === "auto") return "auto"
  if (type === "required") return policy.noRequired ? "auto" : "required"
  const name = typeof toolChoice.function?.name === "string" ? toolChoice.function.name.trim() : ""
  if (!name) return "auto"
  if (policy.namedAsRequired) return "required"
  return { type: "function", function: { name } }
}

function relocateToolImages(messages) {
  const output = []
  let carried = []
  let source = "tool"
  const imagePartOf = (part) => part && typeof part === "object" && (part.type === "image_url" || part.type === "image")
  const labelPart = () => ({ type: "text", text: `[Image from tool result ${source}:]` })
  const flushInto = (message) => {
    const content = Array.isArray(message.content)
      ? message.content.filter((part) => part && typeof part === "object")
      : String(message.content ?? "").trim()
        ? [{ type: "text", text: String(message.content) }]
        : []
    output.push({ ...message, content: [labelPart(), ...carried, ...content] })
    carried = []
  }
  for (const message of messages) {
    if (message.role === "tool" && Array.isArray(message.content)) {
      const images = message.content.filter(imagePartOf)
      if (images.length > 0) {
        source = String(message.name || message.tool_call_id || "tool")
        const text = message.content.filter((part) => part?.type === "text").map((part) => String(part.text ?? "")).join("\n\n").trim()
        const note = `[The tool returned ${images.length} image(s); they follow in the next message.]`
        output.push({ ...message, content: text ? `${text}\n\n${note}` : note })
        carried = [...carried, ...images]
        continue
      }
    }
    if (carried.length > 0) {
      if (message.role === "user") {
        flushInto(message)
        continue
      }
      output.push({ role: "user", content: [labelPart(), ...carried] })
      carried = []
    }
    output.push(message)
  }
  if (carried.length > 0) output.push({ role: "user", content: [labelPart(), ...carried] })
  return output
}

function repairToolHistory(messages, callPrefix) {
  let serial = 0
  let pending = []
  for (const message of messages) {
    if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) {
      pending = []
      message.tool_calls = message.tool_calls.map((call) => {
        if (!call || typeof call !== "object") return call
        const id = String(call.id ?? "").trim() || `${callPrefix}_${serial++}`
        pending.push(id)
        const fn = call.function && typeof call.function === "object" ? call.function : {}
        return { ...call, id, type: call.type || "function", function: { ...fn, name: String(fn.name ?? ""), arguments: argumentsText(fn.arguments) } }
      })
    } else if (message.role === "tool") {
      if (!message.tool_call_id && pending.length) message.tool_call_id = pending.shift()
    } else {
      pending = []
    }
  }
  return messages
}

export function normalizeMessages(messages, firstLine = "", { callPrefix = "call" } = {}) {
  const output = []
  for (const message of Array.isArray(messages) ? messages : []) {
    const role = message?.role === "developer" ? "system" : message?.role
    if (!role) continue
    let content = normalizeContent(message.content)
    if (role === "system" && typeof content === "string") content = pinFirstLine(content, firstLine)
    const next = { role, content }
    if (message.name) next.name = String(message.name)
    if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) next.tool_calls = message.tool_calls
    if (message.tool_call_id) next.tool_call_id = String(message.tool_call_id)
    if (content === "" || (Array.isArray(content) && content.length === 0)) {
      if (!next.tool_calls && !next.tool_call_id) continue
      next.content = ""
    }
    output.push(next)
  }
  const repaired = repairToolHistory(relocateToolImages(output), callPrefix)
  if (firstLine && !repaired.some((message) => message.role === "system")) {
    repaired.unshift({ role: "system", content: firstLine })
  }
  return repaired
}

export function upstreamPayload({ model, body, messages, requestId = randomUUID(), sessionId = randomUUID() }) {
  const payload = {
    model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    session_id: sessionId,
    request_id: requestId,
    turn_id: requestId,
    client_ts: Date.now(),
  }
  for (const field of FORWARDED_FIELDS) {
    if (body?.[field] !== undefined && body[field] !== null) payload[field] = body[field]
  }
  // qwen4-max 拒绝任何 reasoning_effort（2027-01-01 实测）：出网前剥掉。
  if (String(model) === "qwen4-max") delete payload.reasoning_effort
  const tools = normalizeTools(body?.tools)
  if (tools) {
    const choice = normalizeToolChoice(body?.tool_choice, model)
    if (choice !== "none") {
      payload.tools = tools
      if (choice) payload.tool_choice = choice
    }
  }
  return payload
}

export function sanitizeToolCalls(calls, seed = "call") {
  const output = []
  const used = new Set()
  for (const call of Array.isArray(calls) ? calls : []) {
    if (!call || typeof call !== "object") continue
    const fn = call.function && typeof call.function === "object" ? call.function : {}
    const name = String(fn.name ?? "").trim()
    if (!name) continue
    let id = String(call.id ?? "").trim()
    if (!id || used.has(id)) id = `${seed}_${output.length}`
    while (used.has(id)) id = `${id}_${output.length}`
    used.add(id)
    output.push({ id, type: "function", function: { name, arguments: argumentsText(fn.arguments) || "{}" } })
  }
  return output
}

function deltaOf(frame) {
  const delta = frame?.choices?.[0]?.delta
  return delta && typeof delta === "object" ? delta : null
}

function finishOf(frame) {
  const reason = frame?.choices?.[0]?.finish_reason
  return reason && reason !== "null" ? reason : null
}

function accountKeyOf(account) {
  return String(account?.utdId ?? account?.userId ?? "anonymous").trim() || "anonymous"
}

function mergeToolCalls(collected, deltaToolCalls) {
  for (const part of Array.isArray(deltaToolCalls) ? deltaToolCalls : []) {
    const index = Number.isInteger(part.index) ? part.index : collected.length
    const slot = collected[index] ?? (collected[index] = { id: "", type: "function", function: { name: "", arguments: "" } })
    if (part.id) slot.id = part.id
    if (part.type) slot.type = part.type
    if (part.function?.name) slot.function.name += part.function.name
    if (part.function?.arguments) slot.function.arguments += part.function.arguments
  }
}

function errorHeaders(error) {
  const headers = {}
  if (error?.contentType) headers["content-type"] = error.contentType
  if (error?.retryAfter) headers["retry-after"] = error.retryAfter
  if (error?.signIn) headers["x-magpie-sign-in"] = error.signIn
  if (error?.category) headers["x-magpie-error-category"] = error.category
  if (error?.hint) headers["x-magpie-error-hint"] = encodeURIComponent(error.hint)
  return headers
}

function isAborted(signal) {
  return signal?.aborted === true
}

export function cancelResponse() {
  return errorResponse("客户端已取消", 499, { "x-magpie-error-category": "canceled" })
}

function abortedError(signal) {
  const reason = signal?.reason
  const error = new Error("客户端已取消")
  error.status = 499
  error.category = "canceled"
  error.cause = reason
  return error
}

function responseFromError(error) {
  if (error?.status === 499) return cancelResponse()
  const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 502
  const headers = errorHeaders(error)
  if (error?.upstreamBody !== undefined) {
    const body = status === 204 || status === 304 || !error.upstreamBody ? null : error.upstreamBody
    return new Response(body, { status, headers })
  }
  return errorResponse(error?.message || String(error), status, headers, error?.hint)
}

export async function chatResponse({
  account,
  body,
  entry,
  firstLine = "",
  signal,
  gate,
  firstByteTimeoutMs,
  idleTimeoutMs,
  unavailable = UNAVAILABLE_MODEL_IDS,
}) {
  const model = String(entry?.id ?? "").trim()
  if (isAborted(signal)) return cancelResponse()
  if (!model) return errorResponse("本地策略：请求没有模型 id", 400)
  if (isUnavailableModel(model, unavailable)) {
    return errorResponse(
      `本地策略：模型「${model}」在当前不可用名单中`,
      404,
      { "x-magpie-error-category": "model_unavailable" },
      "该模型已被标记为不可用，请更换模型。",
    )
  }

  const completionId = newCompletionId()
  const messages = normalizeMessages(body?.messages, firstLine, { callPrefix: completionId.replace(/^chatcmpl-/, "call_") })
  if (messages.length === 0) return errorResponse("本地策略：请求没有可用消息", 400)
  const payload = upstreamPayload({ model, body, messages })
  const hostModel = String(body?.model ?? model)
  const gateKey = accountKeyOf(account)
  const noteFailure = (error) => {
    if (!gate) return
    if (isQuotaExhausted(error)) return // out of credits is not a rate storm: never cool the account down
    if (error?.status === 429) gate.noteRateLimit?.(gateKey, error.retryAfter)
    else if (error?.status === 403 && error?.category === "risk_control") gate.noteRisk?.(gateKey)
  }
  if (gate) {
    const blocked = gate.check?.(gateKey)
    if (blocked?.limited) {
      const headers = { "retry-after": String(blocked.retryAfterSec) }
      if (blocked.category) headers["x-magpie-error-category"] = blocked.category
      return errorResponse(blocked.message, blocked.status, headers, blocked.hint)
    }
    try {
      await gate.acquire?.(gateKey, { signal })
    } catch (error) {
      return isAborted(signal) ? cancelResponse() : responseFromError(error)
    }
  }
  if (isAborted(signal)) return cancelResponse()
  let slot = null
  if (gate?.acquireSlot) {
    slot = await gate.acquireSlot(gateKey, { signal })
    if (!slot.ok) {
      if (slot.reason === "canceled") return cancelResponse()
      const retryAfterSec = Math.max(1, Math.ceil(Number(slot.retryAfterSec) || 5))
      return errorResponse(
        `账号并发已满（${QUEUE_BUSY_NOTICE}）：本账号同时最多 ${gate.snapshot?.(gateKey)?.maxInflight ?? ""} 个请求，约 ${retryAfterSec} 秒后自动放行`,
        429,
        { "retry-after": String(retryAfterSec), "x-magpie-error-category": "concurrency_limit" },
        "账号并发名额已满，等待超时；不是额度耗尽，稍后会自动放行。",
      )
    }
    if (isAborted(signal)) {
      slot.release()
      return cancelResponse()
    }
  }
  const releaseSlot = () => {
    try { slot?.release?.() } catch {}
    slot = null
  }

  if (body?.stream === false || body?.stream === undefined) {
    let text = ""
    let reasoningContent = ""
    const toolCalls = []
    let finishReason = null
    let usage = null
    let result = null
    for (let attempt = 0; ; attempt++) {
      try {
        result = await upstreamChat(account, {
          payload,
          signal,
          firstByteTimeoutMs,
          idleTimeoutMs,
          onFrame(frame) {
            const delta = deltaOf(frame)
            if (typeof delta?.content === "string") text += delta.content
            if (typeof delta?.reasoning_content === "string") reasoningContent += delta.reasoning_content
            if (Array.isArray(delta?.tool_calls)) mergeToolCalls(toolCalls, delta.tool_calls)
            finishReason = finishOf(frame) ?? finishReason
          },
        })
        break
      } catch (error) {
        if (isAborted(signal)) { releaseSlot(); return cancelResponse() }
        const retryable = error?.status === 429 && !isQuotaExhausted(error) && attempt < RATE_RETRY_MAX
        if (!retryable) {
          releaseSlot()
          noteFailure(error)
          return responseFromError(error)
        }
        const retryAfterMs = Number(error?.retryAfter) > 0 ? Number(error.retryAfter) * 1000 : 0
        await sleepMs(Math.max(retryAfterMs, RATE_RETRY_BASE_MS * (attempt + 1)))
        if (isAborted(signal)) { releaseSlot(); return cancelResponse() }
        text = ""; reasoningContent = ""; toolCalls.length = 0; finishReason = null
      }
    }
    usage = result.usage
    releaseSlot()
    gate?.noteSuccess?.(gateKey)
    const calls = sanitizeToolCalls(toolCalls, completionId)
    const responseModel = servedModelFor("", { hostModel, entryId: model })
    return new Response(JSON.stringify(jsonCompletion(completionId, responseModel, text, { toolCalls: calls, usage, finishReason, reasoningContent })), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    })
  }

  const abortController = new AbortController()
  if (signal) {
    if (signal.aborted) abortController.abort()
    else signal.addEventListener("abort", () => abortController.abort(), { once: true })
  }
  let upstream
  let first
  try {
    upstream = await openChat(account, {
      payload,
      signal: abortController.signal,
      firstByteTimeoutMs,
      idleTimeoutMs,
    })
    first = await upstream.nextFrame()
  } catch (error) {
    const canceled = isAborted(signal) || isAborted(abortController.signal)
    abortController.abort()
    releaseSlot()
    if (canceled) return cancelResponse()
    noteFailure(error)
    return responseFromError(error)
  }
  if (first.frame) {
    const failure = errorOfFrame(first.frame)
    if (failure) {
      abortController.abort()
      releaseSlot()
      noteFailure(failure)
      return responseFromError(failure)
    }
  }
  gate?.noteSuccess?.(gateKey)
  const encoder = new TextEncoder()
  const responseModel = servedModelFor("", { hostModel, entryId: model })
  const stream = new ReadableStream({
    async start(controller) {
      const push = (value) => controller.enqueue(encoder.encode(value))
      let finishReason = null
      let usage = null
      const consume = (frame) => {
        const delta = deltaOf(frame)
        if (delta && (delta.content !== undefined || delta.reasoning_content !== undefined || delta.tool_calls !== undefined || delta.role !== undefined)) {
          const outDelta = typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0
            ? { ...delta, reasoning: delta.reasoning_content }
            : delta
          push(encodeChunk(completionId, responseModel, { delta: outDelta }))
        }
        finishReason = finishOf(frame) ?? finishReason
        if (frame?.usage) usage = frame.usage
      }
      try {
        if (first.frame) consume(first.frame)
        if (!first.done) {
          while (true) {
            const next = await upstream.nextFrame()
            if (next.done) break
            const failure = errorOfFrame(next.frame)
            if (failure) throw failure
            consume(next.frame)
          }
        }
        push(encodeChunk(completionId, responseModel, { delta: {}, finishReason: finishReason ?? "stop", usage }))
        push(encodeDone())
      } catch (error) {
        if (!abortController.signal.aborted) {
          noteFailure(error)
          push(encodeError(error?.message || error, error?.status || 502, error?.hint))
        }
        push(encodeDone())
      } finally {
        releaseSlot()
        controller.close()
      }
    },
    cancel() {
      abortController.abort()
      releaseSlot()
      upstream.cancel()
    },
  })
  return new Response(stream, { status: 200, headers: sseHeaders() })
}
