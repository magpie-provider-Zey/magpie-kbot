import test from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { runDoctor, versionAtLeast } from "../scripts/doctor.mjs"

const ROOT = resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"))

test("versionAtLeast 比较主次修订号", () => {
  assert.equal(versionAtLeast("22.19.0", "22.19.0"), true)
  assert.equal(versionAtLeast("24.22.1", "22.19.0"), true)
  assert.equal(versionAtLeast("22.18.9", "22.19.0"), false)
  assert.equal(versionAtLeast("20.0.0", "22.19.0"), false)
})

test("doctor 只读自检通过，且账号库检查不输出凭据", async () => {
  const home = mkdtempSync(join(tmpdir(), "magpie-kbot-doctor-"))
  try {
    const configDir = join(home, ".config", "magpie")
    mkdirSync(configDir, { recursive: true })
    const secret = "Bearer fake-secret-token-123456"
    writeFileSync(join(configDir, "plugin-auth.json"), JSON.stringify({
      kbot: { type: "oauth", access: JSON.stringify({ utdId: "utd-secret-value", serviceTicket: "sta-secret-ticket-value" }), expires: 0, accountId: "private-nickname" },
      "kbot#2": { type: "oauth", access: JSON.stringify({ utdId: "utd-second" }), expires: Date.now() - 1000, accountId: "private-second" },
      other: { type: "oauth", access: secret },
    }))
    const { checks, failures } = await runDoctor({ root: ROOT, home, env: {}, nodeVersion: "24.22.1", now: () => Date.now() })
    assert.equal(failures.length, 0, failures.join("\n"))
    const text = JSON.stringify(checks)
    assert.equal(text.includes(secret), false)
    assert.equal(text.includes("utd-secret-value"), false)
    assert.equal(text.includes("sta-secret-ticket-value"), false)
    assert.equal(text.includes("private-nickname"), false)
    const accountCheck = checks.find((item) => item.label.startsWith("账号库只读检查"))
    assert.ok(accountCheck)
    assert.match(accountCheck.label, /2 个账号/)
    assert.match(accountCheck.label, /过期 1/)
    assert.equal(accountCheck.ok, true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("doctor 在缺少账号库时跳过账号检查而不失败", async () => {
  const home = mkdtempSync(join(tmpdir(), "magpie-kbot-doctor-empty-"))
  try {
    const { checks, failures } = await runDoctor({ root: ROOT, home, env: {}, nodeVersion: "24.22.1" })
    assert.equal(failures.length, 0, failures.join("\n"))
    assert.ok(checks.some((item) => item.label.includes("未找到文件，跳过")))
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test("doctor 在空目录报告失败而不是崩溃", async () => {
  const empty = mkdtempSync(join(tmpdir(), "magpie-kbot-doctor-fail-"))
  try {
    const { failures } = await runDoctor({ root: empty, home: empty, env: {}, nodeVersion: "20.0.0" })
    assert.ok(failures.length > 0)
    assert.ok(failures.some((item) => item.includes("Node 版本")))
    assert.ok(failures.some((item) => item.includes("package.json")))
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})
