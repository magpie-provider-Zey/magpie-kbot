import test from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { KbotPlugin } from "../index.mjs"
import {
  EXPORT_ACTION,
  accountsPayloadOf,
  exportAccountsAction,
  exportAccountsMessage,
  exportAccountsToFile,
  readProviderStore,
} from "../src/export-accounts.mjs"

const PROVIDER = "kbot"

const SAMPLE = {
  [PROVIDER]: {
    type: "oauth",
    access: "fake-credential-main",
    refresh: "",
    expires: 1_796_786_333_000,
    accountId: "夸克主账号",
    uid: "3001",
    metadata: { utdId: "utdid-main", serviceTicket: "ticket-main" },
  },
  [`${PROVIDER}#abc123`]: {
    type: "oauth",
    access: "fake-credential-second",
    accountId: "夸克副账号",
    uid: "3002",
    metadata: { utdId: "utdid-second" },
  },
  other: { type: "oauth", access: "other-provider" },
}

function sandbox(store = SAMPLE) {
  const home = mkdtempSync(join(tmpdir(), "magpie-kbot-export-"))
  const configHome = join(home, ".config")
  mkdirSync(join(configHome, "magpie"), { recursive: true })
  writeFileSync(join(configHome, "magpie", "plugin-auth.json"), JSON.stringify(store))
  return { home, env: { XDG_CONFIG_HOME: configHome }, cleanup: () => rmSync(home, { recursive: true, force: true }) }
}

test("导出动作的 id、label 与确认文案", async () => {
  assert.equal(EXPORT_ACTION.id, "export-accounts")
  assert.equal(EXPORT_ACTION.label, "导出账号")
  assert.equal(EXPORT_ACTION.confirm, "导出包含有效登录凭据，确认导出？")
  const plugin = await KbotPlugin()
  const usage = await plugin.auth.usage(async () => ({}))
  assert.equal(usage.actions[0].id, "export-accounts")
})

test("整渠道导出：只取 kbot 与 kbot#*，字段原样", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: [PROVIDER], home: box.home, env: box.env })
    assert.equal(entries.length, 2)
    const payload = accountsPayloadOf(entries, [PROVIDER])
    assert.deepEqual(Object.keys(payload), [PROVIDER])
    assert.deepEqual(Object.keys(payload[PROVIDER]).sort(), ["夸克主账号", "夸克副账号"])
    assert.deepEqual(payload[PROVIDER]["夸克主账号"], SAMPLE[PROVIDER])
    assert.equal(payload[PROVIDER]["夸克副账号"].metadata.utdId, "utdid-second")
  } finally {
    box.cleanup()
  }
})

test("导出文件：文件名、内容与权限", () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: [PROVIDER], home: box.home, env: box.env })
    const now = () => new Date(2026, 11, 9, 14, 5, 6).getTime()
    const result = exportAccountsToFile({ entries, providers: [PROVIDER], home: box.home, now, platform: "linux" })
    assert.equal(result.count, 2)
    assert.match(result.file, /magpie-kbot-accounts-20261209-140506\.json$/)
    const content = JSON.parse(readFileSync(result.file, "utf8"))
    assert.deepEqual(Object.keys(content), [PROVIDER])
    assert.equal(content[PROVIDER]["夸克主账号"].metadata.serviceTicket, "ticket-main")
    if (process.platform !== "win32") assert.equal(statSync(result.file).mode & 0o777, 0o600)
  } finally {
    box.cleanup()
  }
})

test("多 provider 合并导出，文件名用 multi", () => {
  const box = sandbox({ alpha: { access: "a" }, "alpha#1": { access: "a2" }, beta: { access: "b" } })
  try {
    const { entries } = readProviderStore({ providers: ["alpha", "beta"], home: box.home, env: box.env })
    const now = () => new Date(2026, 0, 2, 3, 4, 5).getTime()
    const result = exportAccountsToFile({ entries, providers: ["alpha", "beta"], home: box.home, now, platform: "linux" })
    assert.equal(result.count, 3)
    assert.match(result.file, /magpie-multi-accounts-20260102-030405\.json$/)
    const content = JSON.parse(readFileSync(result.file, "utf8"))
    assert.deepEqual(Object.keys(content).sort(), ["alpha", "beta"])
  } finally {
    box.cleanup()
  }
})

test("消息不超过 300 字符", () => {
  const box = sandbox()
  try {
    const message = exportAccountsMessage({ providers: [PROVIDER], home: box.home, env: box.env, platform: "win32" })
    assert.match(message.message, /^已导出 2 个账号到 /)
    assert.ok(message.message.length <= 300)
    assert.match(message.message, /Windows 下文件权限取决于 Downloads 目录 ACL/)
  } finally {
    box.cleanup()
  }
})

test("没有账号时返回提示，不写文件", () => {
  const box = sandbox({ other: { access: "x" } })
  try {
    const message = exportAccountsMessage({ providers: [PROVIDER], home: box.home, env: box.env })
    assert.equal(message.message, "没有可导出的账号")
    assert.equal(existsSync(join(box.home, "Downloads")), false)
  } finally {
    box.cleanup()
  }
})

test("写失败时抛错，action 返回明确错误", async () => {
  const box = sandbox()
  try {
    const { entries } = readProviderStore({ providers: [PROVIDER], home: box.home, env: box.env })
    assert.throws(
      () => exportAccountsToFile({ entries, providers: [PROVIDER], home: box.home, writeFile: () => { throw new Error("EACCES: permission denied") } }),
      /permission denied/,
    )
    const blocked = sandbox()
    try {
      writeFileSync(join(blocked.home, "Downloads"), "not a directory")
      const plugin = await KbotPlugin({}, { homeDirectory: blocked.home })
      const result = await plugin.auth.action(async () => ({}), {}, { id: "export-accounts" })
      assert.match(result.message, /导出失败/)
      assert.ok(result.message.length <= 300)
    } finally {
      blocked.cleanup()
    }
  } finally {
    box.cleanup()
  }
})

test("未知动作返回明确提示", async () => {
  const plugin = await KbotPlugin()
  const result = await plugin.auth.action(async () => ({}), {}, { id: "nope" })
  assert.match(result.message, /未知动作/)
  assert.equal(exportAccountsAction({ id: "nope" }).message.includes("未知动作"), true)
})
