import { randomUUID } from "node:crypto"
import { redactText } from "./redact.mjs"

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

export function encodeError(message, status = 502, hint = "") {
  return `data: ${JSON.stringify({ error: { message: redactText(message), type: "provider_error", code: status, ...(hint ? { hint: redactText(hint) } : {}) } })}\n\n`
}

export function encodeDone() {
  return "data: [DONE]\n\n"
}

export function jsonCompletion(id, model, text, { toolCalls = [], usage, finishReason = null, reasoningContent = "" } = {}) {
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
        ...(reasoningContent ? { reasoning_content: reasoningContent, reasoning: reasoningContent } : {}),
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

export function errorResponse(message, status = 502, headers = {}, hint = "") {
  return new Response(JSON.stringify({ error: { message: redactText(message), type: "provider_error", ...(hint ? { hint: redactText(hint) } : {}) } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}
