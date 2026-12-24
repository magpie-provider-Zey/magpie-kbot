import { createHash } from "node:crypto"
import { randomUUID } from "node:crypto"
import { AGENT_ORIGIN, CLIENT_VERSION, META } from "./manifest.mjs"
import { BIZ_ID, COMMON_QUERY, OPENAI_USER_AGENT, PATHS, USAGE_QUERY } from "./config.mjs"
import { redactText } from "./redact.mjs"
import { signRequest } from "./signer.mjs"
import { wsgDecrypt, wsgEncrypt } from "./wsg.mjs"

export function wgMint(account) {
  const nickname = account?.nickname ?? ""
  const vcode = String(Date.now())
  const kpsWg = wsgEncrypt(`token=${account.serviceTicket}&uid=${account.userId}&nickname=${nickname}`)
  const source = `${vcode.slice(0, 5)}${account.serviceTicket}${account.userId}${nickname}${vcode.slice(-1)}`
  const signWg = wsgEncrypt(createHash("md5").update(source, "utf8").digest("hex").toUpperCase())
  return { kpsWg, signWg, vcode }
}

export function wgOf(account) {
  // Vendor-issued triple on disk is used verbatim; only when it is missing do we mint
  // from the service ticket (browser sign-in has ticket/uid but no triple yet).
  if (account?.kpsWg && account?.signWg && account?.vcode) {
    return { kpsWg: account.kpsWg, signWg: account.signWg, vcode: account.vcode }
  }
  if (account?.serviceTicket && account?.userId) return wgMint(account)
  return { kpsWg: account?.kpsWg ?? "", signWg: account?.signWg ?? "", vcode: account?.vcode ?? "" }
}

// Auth-class failure wording: an expired wg triple shows up as `need login!` (403) or a
// signature/auth failure; plain 401 is also auth. Only these, and only once per call.
const WG_EXPIRED_RE = /NEED_LOGIN|need.?login|AUTH_FAILED|签名验证失败|鉴权失败|缺失\s*utdid|登录态|登录.{0,4}(失效|过期|无效)|未登录|重新登录/i

/** Retry with a freshly minted wg triple only when a ticket exists, it was not minted yet, and the error is auth-class. */
export function wgRetryable(account, error) {
  if (!account?.serviceTicket || !account?.userId) return false
  if (account.wgMinted) return false
  const status = Number(error?.status)
  if (status !== 401 && status !== 403) return false
  return status === 401 || error?.signIn === "expired" || WG_EXPIRED_RE.test(String(error?.message ?? ""))
}

/**
 * wg expiry self-heal: run with the account as given; on an auth-class 401/403 mint a
 * fresh wg triple from the service ticket and retry exactly once. Non-auth errors
 * (timeout, 5xx, model missing, 400) are never resent — chat must not be billed twice.
 */
export async function withWgRetry(account, run) {
  try {
    return await run(account)
  } catch (error) {
    if (!wgRetryable(account, error)) throw error
    return await run({ ...account, ...wgMint(account), wgMinted: true })
  }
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
const CONTENT_FILTER_RE = /内容过滤|内容安全|content.?filter|content.?policy|违规|敏感词|非法请求|permission_error|safety|审核未通过|审核/i
const RISK_BLOCK_RE = /风控|风险控制|risk.?control|risk.?block|设备异常|异常请求|环境异常|账号异常|频繁操作|人机验证|滑块|captcha/i

export const FORBIDDEN_HINT = "上游拒绝请求（403）：可能是权限不足、内容过滤或风控限制，请稍后重试。"
export const CONTENT_FILTER_HINT = "上游内容过滤拦截：请求内容触发了上游审核，请调整输入后重试。"
export const RISK_BLOCK_HINT = "上游风控拦截：请求可能因频率或环境异常被拦，请暂停几分钟后再试，不要并发重试。"
export const PERMISSION_HINT = "上游权限不足：当前账号无权使用该模型或接口，请检查账号权限或更换账号。"
export const RATE_LIMIT_HINT = "上游限流，请稍后再试。"
export const NOT_FOUND_HINT = "上游未找到模型或接口，请检查模型 id 是否可用。"

function parsedPayload(text) {
  if (typeof text !== "string") return { text: String(text ?? ""), json: null }
  try { return { text, json: JSON.parse(text) } } catch { return { text, json: null } }
}

function messageOf(json, text) {
  const message = json?.errorMsg ?? json?.message ?? json?.msg ?? json?.error?.message
  const raw = String(message ?? "").trim() || String(text ?? "").trim().slice(0, 300) || "请求失败"
  return redactText(raw)
}

function codeOf(json) {
  return String(json?.errorCode ?? json?.error_code ?? json?.code ?? json?.error?.code ?? "")
}

export function classifyForbidden(text, json) {
  const message = String(json?.errorMsg ?? json?.message ?? json?.msg ?? json?.error?.message ?? "").trim()
  const signature = `${codeOf(json)} ${message} ${json?.error_code_debug ?? ""} ${String(text ?? "")}`
  if (CONTENT_FILTER_RE.test(signature)) return { category: "content_filter", hint: CONTENT_FILTER_HINT }
  if (RISK_BLOCK_RE.test(signature)) return { category: "risk_control", hint: RISK_BLOCK_HINT }
  if (PERMISSION_RE.test(signature)) return { category: "permission", hint: PERMISSION_HINT }
  return { category: "forbidden", hint: FORBIDDEN_HINT }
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
    error.category = "rate_limit"
    error.hint = RATE_LIMIT_HINT
  } else if (PERMISSION_RE.test(signature) || CONTENT_FILTER_RE.test(signature) || RISK_BLOCK_RE.test(signature)) {
    error.status = 403
    Object.assign(error, classifyForbidden(text, json))
  } else if (NOTFOUND_RE.test(signature)) {
    error.status = 404
    error.category = "not_found"
    error.hint = NOT_FOUND_HINT
  } else {
    const embedded = Number(json?.httpCode ?? json?.http_code)
    error.status = Number.isInteger(embedded) && embedded >= 400 && embedded <= 599 ? embedded : fallbackStatus
    if (error.status === 403) Object.assign(error, classifyForbidden(text, json))
    else if (error.status === 429) {
      error.category = "rate_limit"
      error.hint = RATE_LIMIT_HINT
    } else if (error.status === 404) {
      error.category = "not_found"
      error.hint = NOT_FOUND_HINT
    }
  }
  return error
}

export function errorFromResponse(response, text) {
  const rawText = typeof text === "string" ? text : String(text ?? "")
  const { json } = parsedPayload(rawText)
  const error = new Error(messageOf(json, rawText))
  error.status = response.status
  error.upstreamBody = redactText(rawText)
  error.contentType = response.headers.get("content-type") || ""
  const retryAfter = response.headers.get("retry-after")
  if (retryAfter) error.retryAfter = retryAfter
  if (response.status === 401 && LOGIN_RE.test(`${codeOf(json)} ${messageOf(json, rawText)} ${rawText}`)) {
    error.signIn = "expired"
  } else if (response.status === 402) {
    error.signIn = "kept"
  }
  if (response.status === 403) {
    Object.assign(error, classifyForbidden(rawText, json))
  } else if (response.status === 429) {
    error.category = "rate_limit"
    error.hint = RATE_LIMIT_HINT
    // A 429 whose wording is quota/credits (and not rate wording) is exhaustion, not throttling.
    const signature = `${codeOf(json)} ${messageOf(json, rawText)} ${rawText}`
    if (QUOTA_RE.test(signature) && !RATE_RE.test(signature)) {
      error.quotaExhausted = true
      error.signIn = "kept"
      error.hint = "上游额度或积分已耗尽，请等待额度恢复或更换账号。"
    }
  } else if (response.status === 404) {
    error.category = "not_found"
    error.hint = NOT_FOUND_HINT
  }
  return error
}

export function errorOfFrame(frame) {
  if (!frame || typeof frame !== "object") return null
  const finish = frame.choices?.[0]?.finish_reason ?? frame.finish_reason
  const rawCode = frame.errorCode ?? frame.error_code ?? frame.code
  const hasErrorCode = rawCode !== undefined && rawCode !== null && rawCode !== "" && String(rawCode) !== "0"
  const flagged = hasErrorCode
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

export const CATALOG_TIMEOUT_MS = 20000
export const USAGE_TIMEOUT_MS = 20000
export const CHAT_FIRST_BYTE_TIMEOUT_MS = 60000
export const CHAT_IDLE_TIMEOUT_MS = 120000

export function timeoutError(label, error) {
  if (error?.name !== "TimeoutError" && error?.cause?.name !== "TimeoutError") return error
  const wrapped = new Error(`${label}超时`)
  wrapped.status = 504
  wrapped.cause = error
  return wrapped
}

function streamTimeoutError(kind) {
  const idle = kind === "idle"
  const error = new Error(idle ? "上游流式响应空闲超时" : "上游流式响应首包超时")
  error.status = 504
  error.code = idle ? "stream_idle_timeout" : "stream_first_byte_timeout"
  return error
}

export async function listModels(account) {
  return withWgRetry(account, (acc) => listModelsRaw(acc))
}

async function listModelsRaw(account) {
  const requestId = randomUUID()
  const request = signRequest({ method: "GET", path: PATHS.models, ut: account.utdId, bizId: BIZ_ID, reqId: requestId })
  let response
  let read
  try {
    response = await fetch(`${AGENT_ORIGIN}${PATHS.models}?${harnessQuery(account, requestId)}`, {
      headers: harnessHeaders(account, { sign: request.sign, timestamp: request.timestamp, accept: "application/json" }),
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    })
    read = await readJson(response)
  } catch (error) {
    throw timeoutError("上游模型目录请求", error)
  }
  const { text, json } = read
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

export async function openChat(account, options = {}) {
  return withWgRetry(account, (acc) => openChatRaw(acc, options))
}

async function openChatRaw(account, {
  payload,
  signal,
  firstByteTimeoutMs = CHAT_FIRST_BYTE_TIMEOUT_MS,
  idleTimeoutMs = CHAT_IDLE_TIMEOUT_MS,
} = {}) {
  const bodyText = JSON.stringify(payload)
  const requestId = payload.request_id
  const request = signRequest({ method: "POST", path: PATHS.chat, ut: account.utdId, bizId: BIZ_ID, reqId: requestId, bodyText })
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener("abort", onExternalAbort, { once: true })
  }
  const cleanupExternal = () => signal?.removeEventListener?.("abort", onExternalAbort)
  const startedAt = Date.now()
  const fetchPromise = fetch(`${AGENT_ORIGIN}${PATHS.chat}?${harnessQuery(account, requestId)}`, {
    method: "POST",
    headers: harnessHeaders(account, { sign: request.sign, timestamp: request.timestamp, accept: "text/event-stream" }),
    body: bodyText,
    signal: controller.signal,
  })
  fetchPromise.catch(() => {})
  let response
  if (firstByteTimeoutMs > 0) {
    let timer = null
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(new DOMException("first byte timeout", "TimeoutError"))
        reject(streamTimeoutError("first_byte"))
      }, firstByteTimeoutMs)
    })
    try {
      response = await Promise.race([fetchPromise, timeoutPromise])
    } catch (error) {
      cleanupExternal()
      controller.abort()
      throw error
    } finally {
      if (timer) clearTimeout(timer)
    }
  } else {
    try {
      response = await fetchPromise
    } catch (error) {
      cleanupExternal()
      throw error
    }
  }
  if (!response.ok) {
    cleanupExternal()
    const text = await response.text().catch(() => "")
    throw errorFromResponse(response, text)
  }
  const contentType = response.headers.get("content-type") || ""
  if (!contentType.includes("text/event-stream")) {
    cleanupExternal()
    const text = await response.text().catch(() => "")
    throw errorFromPayload(text, 502)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let finished = false
  let dataLines = []
  let firstChunkSeen = false
  function cleanup() {
    cleanupExternal()
  }
  function dispatchEvent() {
    if (dataLines.length === 0) return null
    const payloadText = dataLines.join("\n").trim()
    dataLines = []
    if (!payloadText) return null
    if (payloadText === "[DONE]") {
      finished = true
      cleanup()
      return { done: true }
    }
    try {
      return { frame: JSON.parse(payloadText) }
    } catch {
      return null
    }
  }
  function consumeLine(rawLine) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine
    if (line === "") return dispatchEvent()
    if (!line.startsWith("data:")) return null
    const value = line.slice(5)
    dataLines.push(value.startsWith(" ") ? value.slice(1) : value)
    return null
  }
  async function readChunk() {
    const isFirst = !firstChunkSeen
    const limit = isFirst
      ? (firstByteTimeoutMs > 0 ? Math.max(1, firstByteTimeoutMs - (Date.now() - startedAt)) : 0)
      : idleTimeoutMs
    if (!(limit > 0)) {
      const result = await reader.read()
      if (!result.done) firstChunkSeen = true
      return result
    }
    let timer = null
    let timedOut = false
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        reject(streamTimeoutError(isFirst ? "first_byte" : "idle"))
        controller.abort(new DOMException("stream timeout", "TimeoutError"))
        reader.cancel().catch(() => {})
      }, limit)
    })
    try {
      const result = await Promise.race([reader.read(), timeoutPromise])
      if (timedOut) throw streamTimeoutError(isFirst ? "first_byte" : "idle")
      if (!result.done) firstChunkSeen = true
      return result
    } catch (error) {
      if (timedOut) throw streamTimeoutError(isFirst ? "first_byte" : "idle")
      throw error
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
  async function nextFrame() {
    while (!finished) {
      const breakIndex = buffer.indexOf("\n")
      if (breakIndex >= 0) {
        const rawLine = buffer.slice(0, breakIndex)
        buffer = buffer.slice(breakIndex + 1)
        const event = consumeLine(rawLine)
        if (event) return event
        continue
      }
      const { done, value } = await readChunk()
      if (done) {
        finished = true
        cleanup()
        if (buffer.length > 0) {
          const event = consumeLine(buffer)
          buffer = ""
          if (event) return event
        }
        const flushed = dispatchEvent()
        if (flushed) return flushed
        break
      }
      buffer += decoder.decode(value, { stream: true })
    }
    return { done: true }
  }
  return { nextFrame, cancel: () => { cleanup(); controller.abort(); return reader.cancel().catch(() => {}) } }
}

export async function chat(account, { payload, signal, onFrame, firstByteTimeoutMs, idleTimeoutMs }) {
  const stream = await openChat(account, { payload, signal, firstByteTimeoutMs, idleTimeoutMs })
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
  return withWgRetry(account, (acc) => readUsageRaw(acc))
}

// Daily grant evidence: POST /1/right/bill on the harness origin with the same signature
// chain as chat (body {need_daily, utdid}). Read-only: data.today_gifted is what the
// server actually granted today, never a claim action.
export async function readDailyBill(account) {
  return withWgRetry(account, (acc) => readDailyBillRaw(acc))
}

async function readDailyBillRaw(account) {
  const requestId = randomUUID()
  const bodyText = JSON.stringify({ need_daily: true, utdid: account.utdId })
  const request = signRequest({ method: "POST", path: PATHS.bill, ut: account.utdId, bizId: BIZ_ID, reqId: requestId, bodyText })
  let response
  let text
  try {
    response = await fetch(`${AGENT_ORIGIN}${PATHS.bill}?${harnessQuery(account, requestId)}`, {
      method: "POST",
      headers: harnessHeaders(account, { sign: request.sign, timestamp: request.timestamp, accept: "application/json" }),
      body: bodyText,
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
    })
    text = await response.text()
  } catch (error) {
    throw timeoutError("每日赠送查询", error)
  }
  if (!response.ok) throw errorFromResponse(response, text)
  const { json } = parsedPayload(text)
  if (json?.success === false || (json?.errorCode !== undefined && json?.errorCode !== null && String(json.errorCode) !== "0")) {
    throw errorFromPayload(text, 502)
  }
  return json?.data?.data ?? json?.data ?? {}
}

// One-off AI-member gift claim (a write action: only runs on the user's card-button click).
// The endpoint answers an idempotent status; only the server's facts are returned.
export async function claimMemberGift(account, { signal } = {}) {
  const wg = wgOf(account)
  const query = new URLSearchParams({
    uc_param_str: "frpfvepcntnwprutsscp",
    pr: "ucpro",
    fr: "pc",
    kps_wg: wg.kpsWg,
    sign_wg: wg.signWg,
    vcode: wg.vcode,
  })
  const bodyText = JSON.stringify({ req_id: randomUUID(), client: {}, data: {} })
  let response
  let text
  try {
    response = await fetch(`${META.member}${PATHS.giftClaim}?${query}`, {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        "x-u-content-encoding": "wg",
        origin: META.website,
        referer: `${META.website}/`,
        "user-agent": `Mozilla/5.0 QuarkPC/${CLIENT_VERSION}`,
      },
      body: wsgEncrypt(bodyText),
      signal: signal ?? AbortSignal.timeout(USAGE_TIMEOUT_MS),
    })
    text = await response.text()
  } catch (error) {
    throw timeoutError("会员赠送领取", error)
  }
  let plain = text
  try { plain = wsgDecrypt(text) } catch {}
  if (!response.ok) throw errorFromResponse(response, plain)
  let json = null
  try { json = JSON.parse(plain) } catch { throw new Error("本地策略：领取响应无法解析") }
  const code = Number(json.code)
  if (Number.isFinite(code) && code !== 0 && code !== 200 && code !== 2000000) throw errorFromPayload(plain, 502)
  const data = json.data ?? {}
  const days = Number(data.days)
  return {
    status: String(data.status ?? ""),
    days: Number.isSafeInteger(days) && days > 0 ? days : 0,
    reason: String(data.reason ?? ""),
  }
}

async function readUsageRaw(account) {
  const wg = wgOf(account)
  const query = new URLSearchParams({
    ...USAGE_QUERY,
    kps_wg: wg.kpsWg,
    sign_wg: wg.signWg,
    vcode: wg.vcode,
    ve: CLIENT_VERSION,
    ut: account.utdId,
  })
  let response
  let text
  try {
    response = await fetch(`${META.member}${PATHS.usage}?${query}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-u-content-encoding": "wg",
        origin: META.website,
        referer: `${META.website}/`,
        "user-agent": `Mozilla/5.0 QuarkPC/${CLIENT_VERSION}`,
      },
      body: wsgEncrypt("{}"),
      signal: AbortSignal.timeout(USAGE_TIMEOUT_MS),
    })
    text = await response.text()
  } catch (error) {
    throw timeoutError("额度查询", error)
  }
  let plain = text
  try { plain = wsgDecrypt(text) } catch {}
  if (!response.ok) throw errorFromResponse(response, plain)
  let json = null
  try { json = JSON.parse(plain) } catch { throw new Error("本地策略：额度响应无法解析") }
  if (json.code && json.code !== 2000000) throw errorFromPayload(plain, 502)
  return json.data ?? {}
}
