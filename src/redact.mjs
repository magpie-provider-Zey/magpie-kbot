// Redact credentials and auth material from text that may surface in error messages.
// Patterns cover the header/query/cookie shapes used by this provider's own requests
// plus generic bearer tokens, JWTs and API-key prefixes.

const PATTERNS = [
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]"],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "[REDACTED]"],
  [/\b(?:sk|key|cpk|cpa)[-_][A-Za-z0-9_-]{12,}\b/g, "[REDACTED]"],
  [/\b(x-u-(?:kps-wg|sign-wg|vcode))\s*[:=]\s*[^\s,;}"']+/gi, "$1: [REDACTED]"],
  [
    /\b(kpsWg|signWg|kps_wg|sign_wg|serviceTicket|service_ticket|utdId|utd_id|uidWsg|uid_wsg|vcode)\b["']?\s*[:=]\s*["']?[^"'\s,;}]+/gi,
    "$1=[REDACTED]",
  ],
  [
    /(["']?(?:access[_-]?token|refresh[_-]?token|service_ticket|serviceTicket|ticket|token|cookie)["']?\s*[:=]\s*["']?)[^"'\s,;}]+/gi,
    "$1[REDACTED]",
  ],
  [/([?&](?:kps_wg|sign_wg|vcode|token|ut|uid)=)[^&\s]+/gi, "$1[REDACTED]"],
  [/\bsta[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]"],
]

export function redactText(value) {
  let text = typeof value === "string" ? value : String(value ?? "")
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement)
  return text
}

const SENSITIVE_HEADER = /authorization|cookie|token|ticket|kps|sign|vcode|utdid|uid|service/i

export function redactHeaders(headers = {}) {
  const entries =
    headers && typeof headers.forEach === "function" && !Array.isArray(headers)
      ? (() => {
          const list = []
          headers.forEach((value, key) => list.push([key, value]))
          return list
        })()
      : Array.isArray(headers)
        ? headers
        : Object.entries(headers ?? {})
  const output = {}
  for (const [key, value] of entries) {
    const name = String(key)
    output[name] = SENSITIVE_HEADER.test(name) ? "[REDACTED]" : redactText(value)
  }
  return output
}
