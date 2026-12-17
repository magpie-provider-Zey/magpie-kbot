import { randomUUID } from "node:crypto"

export function sseHeaders() {
  return {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  }
}

export function chunkPayload(id, model, { delta = {}, finishReason = null, usage } = {}) {
  return {
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  }
}

export function encodeChunk(id, model, options) {
  return `data: ${JSON.stringify(chunkPayload(id, model, options))}\n\n`
}

export function encodeError(message, status = 502) {
  return `data: ${JSON.stringify({ error: { message: String(message), type: "provider_error", code: status } })}\n\n`
}

export function encodeDone() {
  return "data: [DONE]\n\n"
}

export function jsonCompletion(id, model, text, { toolCalls = [], usage, finishReason = null } = {}) {
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: {
        role: "assistant",
        content: text || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
      finish_reason: toolCalls.length ? "tool_calls" : finishReason || "stop",
    }],
    ...(usage ? { usage } : {}),
  }
}

export function newCompletionId() {
  return `chatcmpl-${randomUUID().replace(/-/g, "").slice(0, 24)}`
}

export function errorResponse(message, status = 502, headers = {}) {
  return new Response(JSON.stringify({ error: { message: String(message), type: "provider_error" } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}
