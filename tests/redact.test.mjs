import test from "node:test"
import assert from "node:assert/strict"

import { redactHeaders, redactText } from "../src/redact.mjs"

test("redactText 擦除 Bearer、WSG 头、凭据字段、查询串、JWT 与 API Key 前缀", () => {
  const samples = [
    ["Authorization: Bearer abcdef1234567890", /Bearer \[REDACTED\]/],
    ["x-u-kps-wg: wsg-secret-value-123", /x-u-kps-wg: \[REDACTED\]/],
    ['{"kpsWg":"secret-kps","signWg":"secret-sign","vcode":"123"}', /kpsWg=\[REDACTED\]/],
    ['{"serviceTicket":"sta-very-secret-ticket-value"}', /serviceTicket=\[REDACTED\]/],
    ["Cookie: session=abc123; other=def", /Cookie: \[REDACTED\]/],
    ["utdId=axT79secretvalue&uid=3001", /utdId=\[REDACTED\]/],
    ["https://example.test/x?kps_wg=secret&sign_wg=sign&token=tok123", /kps_wg=\[REDACTED\]/],
    ["token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop", /\[REDACTED\]/],
    ["key cpk_abcdefghijklmnop1234 leaked", /\[REDACTED\]/],
    ["ticket staABCDEFGHIJKLMNOPQRSTUV123456", /\[REDACTED\]/],
  ]
  for (const [input, pattern] of samples) {
    const output = redactText(input)
    assert.match(output, pattern, input)
    assert.notEqual(output, input, input)
    assert.equal(/secret-kps|secret-sign|sta-very-secret|abcdef1234567890|cpk_abcdefghijklmnop1234|eyJhbGciOi/.test(output), false, output)
  }
})

test("redactText 不改普通中文与错误说明，redactHeaders 按头名脱敏", () => {
  const plain = "登录已失效，请重新登录"
  assert.equal(redactText(plain), plain)
  assert.equal(redactText("模型暂时无法处理当前内容，请调整输入后重试"), "模型暂时无法处理当前内容，请调整输入后重试")
  const headers = redactHeaders({
    authorization: "Bearer abcdef123456",
    cookie: "session=abc",
    "x-u-kps-wg": "wsg-secret",
    "content-type": "application/json",
    "x-note": "Bearer abcdef123456",
  })
  assert.equal(headers.authorization, "[REDACTED]")
  assert.equal(headers.cookie, "[REDACTED]")
  assert.equal(headers["x-u-kps-wg"], "[REDACTED]")
  assert.equal(headers["content-type"], "application/json")
  assert.equal(headers["x-note"], "Bearer [REDACTED]")
})

test("redactText 只擦凭据形状，不误伤普通英文单词", () => {
  assert.equal(redactText("status ok; starting soon"), "status ok; starting soon")
  assert.equal(redactText("https://example.test/path?a=1&ut=user123&b=2"), "https://example.test/path?a=1&ut=[REDACTED]&b=2")
  assert.equal(redactText("Bearer short"), "Bearer short")
  assert.equal(redactText("sta-short"), "sta-short")
})

test("redactHeaders 支持 Headers 实例与键值数组", () => {
  const fromHeaders = redactHeaders(new Headers({ authorization: "Bearer abcdef123456", "content-type": "application/json" }))
  assert.equal(fromHeaders.authorization, "[REDACTED]")
  assert.equal(fromHeaders["content-type"], "application/json")
  const fromPairs = redactHeaders([["cookie", "session=abc"], ["x-note", "kpsWg=secret-value"]])
  assert.equal(fromPairs.cookie, "[REDACTED]")
  assert.match(fromPairs["x-note"], /kpsWg=\[REDACTED\]/)
})
