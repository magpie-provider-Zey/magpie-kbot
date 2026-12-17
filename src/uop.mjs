import { randomUUID } from "node:crypto"
import { ACCESS_ORIGIN, BROWSER_USER_AGENT, CLIENT_ID, PATHS } from "./config.mjs"
import { timeoutError } from "./harness.mjs"
import { CLIENT_VERSION } from "./manifest.mjs"
import { redactText } from "./redact.mjs"
import { uopSign } from "./signer.mjs"
import { wsgDecrypt, wsgEncrypt } from "./wsg.mjs"

const ACCESS_TIMEOUT_MS = 15000

export function newUtdId() {
  return `axT79${randomUUID().replace(/-/g, "").slice(0, 19)}`
}

function clientInfo(utdid) {
  const fields = [
    ["app_name", "ucpro"],
    ["bssid", ""],
    ["client_identity", CLIENT_ID],
    ["idfa", ""],
    ["imei", ""],
    ["imsi", ""],
    ["ip", ""],
    ["mac", ""],
    ["machine", ""],
    ["net_id", ""],
    ["net_type", ""],
    ["os", "Windows"],
    ["port", ""],
    ["sn", ""],
    ["ssid", ""],
    ["udid", ""],
    ["utdid", utdid],
    ["version", CLIENT_VERSION],
  ]
  return fields.map(([key, value]) => `${key}:${value}`).join("`")
}

function uopQuery(params) {
  return Object.keys(params).map((key) => `${key}=${encodeURIComponent(params[key])}`).join("&")
}

export async function uopAccessRequest({ method, utdid, params = {} }) {
  const base = {
    client_id: CLIENT_ID,
    client_info: clientInfo(utdid),
    method,
    request_id: randomUUID(),
    v: "1.2",
    ...params,
  }
  const signed = { ...base, sign: uopSign(base) }
  let response
  let text
  try {
    response = await fetch(`${ACCESS_ORIGIN}${PATHS.access}`, {
      method: "POST",
      headers: { "content-type": "text/plain", "user-agent": BROWSER_USER_AGENT },
      body: wsgEncrypt(uopQuery(signed)),
      signal: AbortSignal.timeout(ACCESS_TIMEOUT_MS),
    })
    text = await response.text()
  } catch (error) {
    throw timeoutError("登录换票请求", error)
  }
  if (!text.startsWith("Nx")) throw new Error(redactText(text.slice(0, 200) || `WSG 通道返回 HTTP ${response.status}`))
  try { return JSON.parse(wsgDecrypt(text.trim())) } catch { throw new Error("WSG 响应无法解析") }
}

export async function basicInfoByTicket({ ticket, utdid }) {
  let current = ticket
  let message = ""
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const payload = await uopAccessRequest({ method: "cas.getUserBasicInfoByServiceTicket", utdid, params: { service_ticket: current } })
    message = payload?.message ?? ""
    const data = payload?.data
    if (data && typeof data === "object") {
      const renewed = [data.service_ticket, data.st, data.ticket, data.new_service_ticket]
        .map((value) => String(value ?? ""))
        .find((value) => value.startsWith("sta") && value !== current)
      const uid = String(data.uid ?? data.uid_string ?? "")
      if (uid) {
        return { uid, nickname: data.nickname ?? "", avatar: data.avatar_uri ?? "", serviceTicket: renewed || current }
      }
      if (renewed) { current = renewed; continue }
    }
    if (typeof data === "string" && data.startsWith("sta") && data !== current) { current = data; continue }
    break
  }
  throw new Error(redactText(message) || "票据未返回账号信息")
}
