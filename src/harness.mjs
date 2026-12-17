import { createHash } from "node:crypto"
import { randomUUID } from "node:crypto"
import { AGENT_ORIGIN, CLIENT_VERSION, META } from "./manifest.mjs"
import { BIZ_ID, COMMON_QUERY, OPENAI_USER_AGENT, PATHS, USAGE_QUERY } from "./config.mjs"
import { signRequest } from "./signer.mjs"
import { wsgDecrypt, wsgEncrypt } from "./wsg.mjs"

export function wgOf(account) {
  if (!account?.serviceTicket || !account?.userId) {
    return { kpsWg: account?.kpsWg ?? "", signWg: account?.signWg ?? "", vcode: account?.vcode ?? "" }
  }
  const nickname = account.nickname ?? ""
  const vcode = String(Date.now())
  const kpsWg = wsgEncrypt(`token=${account.serviceTicket}&uid=${account.userId}&nickname=${nickname}`)
  const source = `${vcode.slice(0, 5)}${account.serviceTicket}${account.userId}${nickname}${vcode.slice(-1)}`
  const signWg = wsgEncrypt(createHash("md5").update(source, "utf8").digest("hex").toUpperCase())
  return { kpsWg, signWg, vcode }
}

export function harnessQuery(account, requestId) {
  return new URLSearchParams({
    biz_id: BIZ_ID,
    ...COMMON_QUERY,
    ut: account.utdId,
    ve: CLIENT_VERSION,
    uid: account.userId,
    req_id: requestId,
    entry: "quark_work_chat",
  })
}

export function harnessHeaders(account, { sign, timestamp, accept }) {
  const wg = wgOf(account)
  return {
    accept,
    "content-type": "application/json",
    authorization: "Bearer no-auth",
    "user-agent": OPENAI_USER_AGENT,
    "x-u-kps-wg": wg.kpsWg,
    "x-u-sign-wg": wg.signWg,
    "x-u-vcode": wg.vcode,
    "x-ai-ts": timestamp,
    "x-ai-sign": sign,
  }
}

const LOGIN_RE = /NEED_LOGIN|AUTH_FAILED|need.?login|登录态|未登录|登录失效|登录过期|重新登录|登录已过期/i
const QUOTA_RE = /积分|额度|余额|credit|quota|balance|insufficient|membership_card|欠费|用量耗尽|请先增购/i
const RATE_RE = /限流|频繁|rate.?limit|too.?many|throttl/i
const PERMISSION_RE = /权限|无权|forbidden|permission|not.?allowed|prohibit/i
const NOTFOUND_RE = /不存在|not.?found|model.*(?:invalid|not.?support)|模型.*(?:不可用|不存在)/i

function parsedPayload(text) {
  if (typeof text !== "string") return { text: String(text ?? ""), json: null }
  try { return { text, json: JSON.parse(text) } } catch { return { text, json: null } }
}

function messageOf(json, text) {
  const message = json?.errorMsg ?? json?.message ?? json?.msg ?? json?.error?.message
  return String(message ?? "").trim() || String(text ?? "").trim().slice(0, 300) || "请求失败"
}

function codeOf(json) {
  return String(json?.errorCode ?? json?.error_code ?? json?.code ?? json?.error?.code ?? "")
}

export function errorFromPayload(text, fallbackStatus = 502) {
  const { json } = parsedPayload(text)
  const code = codeOf(json)
  const message = messageOf(json, text)
  const signature = `${code} ${message} ${json?.error_code_debug ?? ""}`
  const error = new Error(message)
  error.upstreamCode = code
  if (LOGIN_RE.test(signature)) {
    error.status = 401
    error.signIn = "expired"
  } else if (QUOTA_RE.test(signature)) {
    error.status = 402
    error.signIn = "kept"
  } else if (RATE_RE.test(signature)) {
    error.status = 429
  } else if (PERMISSION_RE.test(signature)) {
    error.status = 403
  } else if (NOTFOUND_RE.test(signature)) {
    error.status = 404
  } else {
    const embedded = Number(json?.httpCode ?? json?.http_code)
    error.status = Number.isInteger(embedded) && embedded >= 400 && embedded <= 599 ? embedded : fallbackStatus
  }
  return error
}

export function errorFromResponse(response, text) {
  const { json } = parsedPayload(text)
  const error = new Error(messageOf(json, text))
  error.status = response.status
  error.upstreamBody = text
  error.contentType = response.headers.get("content-type") || ""
  const retryAfter = response.headers.get("retry-after")
  if (retryAfter) error.retryAfter = retryAfter
  if (response.status === 401 && LOGIN_RE.test(`${codeOf(json)} ${messageOf(json, text)} ${text}`)) {
    error.signIn = "expired"
  } else if (response.status === 402) {
    error.signIn = "kept"
  }
  return error
}

export function errorOfFrame(frame) {
  if (!frame || typeof frame !== "object") return null
  const finish = frame.choices?.[0]?.finish_reason ?? frame.finish_reason
  const flagged = Boolean(frame.errorCode || frame.error_code || frame.code)
    || (frame.error !== undefined && frame.error !== null && frame.error !== false)
    || frame.success === false
    || String(finish ?? "").toUpperCase() === "ERROR"
  if (!flagged) return null
  return errorFromPayload(JSON.stringify(frame), 502)
}

async function readJson(response) {
  const text = await response.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  return { text, json }
}

export async function listModels(account) {
  const requestId = randomUUID()
  const request = signRequest({ method: "GET", path: PATHS.models, ut: account.utdId, bizId: BIZ_ID, reqId: requestId })
  const response = await fetch(`${AGENT_ORIGIN}${PATHS.models}?${harnessQuery(account, requestId)}`, {
    headers: harnessHeaders(account, { sign: request.sign, timestamp: request.timestamp, accept: "application/json" }),
  })
  const { text, json } = await readJson(response)
  if (!response.ok) throw errorFromResponse(response, text)
  if (json?.success !== true) throw errorFromPayload(text, 502)
  const models = json?.data?.models
  if (!Array.isArray(models) || models.length === 0) {
    const error = new Error("上游模型目录为空")
    error.status = 502
    throw error
  }
  return models
}

export async function openChat(account, { payload, signal }) {
  const bodyText = JSON.stringify(payload)
  const requestId = payload.request_id
  const request = signRequest({ method: "POST", path: PATHS.chat, ut: account.utdId, bizId: BIZ_ID, reqId: requestId, bodyText })
  const response = await fetch(`${AGENT_ORIGIN}${PATHS.chat}?${harnessQuery(account, requestId)}`, {
    method: "POST",
    headers: harnessHeaders(account, { sign: request.sign, timestamp: request.timestamp, accept: "text/event-stream" }),
    body: bodyText,
    signal,
  })
  if (!response.ok) {
    const text = await response.text().catch(() => "")
    throw errorFromResponse(response, text)
  }
  const contentType = response.headers.get("content-type") || ""
  if (!contentType.includes("text/event-stream")) {
    const text = await response.text().catch(() => "")
    throw errorFromPayload(text, 502)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let finished = false
  async function nextFrame() {
    while (!finished) {
      const breakIndex = buffer.indexOf("\n")
      if (breakIndex >= 0) {
        const line = buffer.slice(0, breakIndex).trim()
        buffer = buffer.slice(breakIndex + 1)
        if (!line.startsWith("data:")) continue
        const payloadText = line.slice(5).trim()
        if (payloadText === "[DONE]") {
          finished = true
          return { done: true }
        }
        let frame
        try { frame = JSON.parse(payloadText) } catch { continue }
        return { frame }
      }
      const { done, value } = await reader.read()
      if (done) {
        finished = true
        break
      }
      buffer += decoder.decode(value, { stream: true })
    }
    return { done: true }
  }
  return { nextFrame, cancel: () => reader.cancel().catch(() => {}) }
}

export async function chat(account, { payload, signal, onFrame }) {
  const stream = await openChat(account, { payload, signal })
  let usage = null
  while (true) {
    const { frame, done } = await stream.nextFrame()
    if (done) break
    const failure = errorOfFrame(frame)
    if (failure) throw failure
    if (frame?.usage) usage = frame.usage
    onFrame?.(frame)
  }
  return { usage }
}

export async function readUsage(account) {
  const wg = wgOf(account)
  const query = new URLSearchParams({
    ...USAGE_QUERY,
    kps_wg: wg.kpsWg,
    sign_wg: wg.signWg,
    vcode: wg.vcode,
    ve: CLIENT_VERSION,
    ut: account.utdId,
  })
  const response = await fetch(`${META.member}${PATHS.usage}?${query}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-u-content-encoding": "wg",
      origin: META.website,
      referer: `${META.website}/`,
      "user-agent": `Mozilla/5.0 QuarkPC/${CLIENT_VERSION}`,
    },
    body: wsgEncrypt("{}"),
  })
  const text = await response.text()
  let plain = text
  try { plain = wsgDecrypt(text) } catch {}
  if (!response.ok) throw errorFromResponse(response, plain)
  let json = null
  try { json = JSON.parse(plain) } catch { throw new Error("本地策略：额度响应无法解析") }
  if (json.code && json.code !== 2000000) throw errorFromPayload(plain, 502)
  return json.data ?? {}
}
