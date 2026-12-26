import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { KbotPlugin, _internal } from "../index.mjs"
import { uopSign } from "../src/signer.mjs"

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const provider = manifest.magpie.providers[Object.keys(manifest.magpie.providers)[0]]

test("清单包含渠道元数据与并发依据", () => {
  assert.ok(provider.id && provider.name && provider.website)
  assert.ok(provider.api && provider.member && provider.login)
  assert.ok(provider.clientVersion)
  assert.ok(provider.icon.startsWith("data:image/"))
  assert.equal(provider.maxConcurrency, 16)
  assert.equal(manifest.magpie.maxConcurrency, provider.maxConcurrency)
  assert.ok(provider.subscription)
  assert.ok(provider.systemPrompt)
  assert.equal(manifest.magpie.carries, undefined)
})

test("登录方式与渠道能力一致，label 不含厂商浏览器名", async () => {
  const plugin = await KbotPlugin()
  const labels = plugin.auth.methods.map((method) => method.label)
  assert.deepEqual(labels, ["浏览器登录", "从本机导入"])
  for (const label of labels) assert.equal(/夸克|Quark/i.test(label), false)
  assert.equal(plugin.auth.provider, provider.id)
  assert.equal(plugin.auth.icon, provider.icon)
  assert.equal(plugin.auth.maxConcurrency, provider.maxConcurrency)
})

test("WSG 通道签名对脱敏样本复现", () => {
  const params = {
    client_id: "533",
    client_info: "app_name:ucpro`bssid:`client_identity:533`idfa:`imei:`imsi:`ip:`mac:`machine:sample`net_id:`net_type:`os:Windows`port:9001`sn:`ssid:`umid:SAMPLEUMID`utdid:SAMPLEUTDID`version:7.6.0.1089",
    method: "cas.getServiceTicketByQrcodeToken",
    request_id: "00000000-0000-4000-8000-000000000000",
    token: "statestsample000000000000000",
    v: "1.2",
  }
  assert.equal(uopSign(params), "3714dd51f2490f5a2c768a8b8516b11819c50656fd81")
})

test("首行未核实时不改写请求", () => {
  assert.equal(provider.systemPrompt.firstLine, "")
  assert.ok(provider.systemPrompt.source.includes("未核实"))
})

test("config 写入官网", async () => {
  const plugin = await KbotPlugin()
  const cfg = {}
  await plugin.config(cfg)
  assert.equal(cfg.provider[provider.id].website, provider.website)
  assert.equal(cfg.provider[provider.id].api, provider.api)
})

test("没有账号时 provider.models 明确报错，不返回静态表", async () => {
  const plugin = await KbotPlugin()
  await assert.rejects(() => plugin.provider.models({}, { auth: null }), /未登录/)
})

test("代码不写死渠道名、官网与登录 origin", () => {
  for (const file of ["../index.mjs", "../src/login-page.mjs", "../src/harness.mjs", "../src/models.mjs"]) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8")
    assert.equal(text.includes(provider.name), false, `${file} 写了渠道显示名`)
    assert.equal(text.includes(provider.website), false, `${file} 写了官网`)
    assert.equal(text.includes("uop.quark.cn"), false, `${file} 写了登录 origin`)
  }
})

test("两个登录方式都是 oauth，宿主显示账号而不是密钥", () => {
  return KbotPlugin().then((plugin) => {
    assert.deepEqual(plugin.auth.methods.map((method) => method.type), ["oauth", "oauth"])
    const local = plugin.auth.methods[1]
    assert.equal(local.prompts, undefined)
    return local.authorize().then((action) => {
      assert.equal(action.method, "auto")
      assert.equal(action.opened, true)
      assert.equal(action.url, "")
      assert.ok(action.instructions.length > 0)
      assert.equal(typeof action.callback, "function")
    })
  })
})

test("本机导入成功结果带凭据与昵称", () => {
  const account = { nickname: "测试账号", userId: "123", utdId: "u", kpsWg: "k", signWg: "s", vcode: "v", serviceTicket: "", userDataDir: "D:/tmp" }
  const result = _internal.localImportSuccess(account, "免费用户")
  assert.equal(result.type, "success")
  assert.equal(result.accountId, "测试账号")
  assert.equal(result.uid, "123")
  assert.equal(JSON.parse(result.key).nickname, "测试账号")
  assert.equal(result.metadata.plan, "免费用户")
})

test("工程入口与文档齐全：scripts、NOTICE、README 模型表与命令", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
  assert.equal(pkg.scripts.test, "node --test")
  assert.equal(pkg.scripts.check, "node scripts/check.mjs .")
  assert.equal(pkg.scripts.doctor, "node scripts/doctor.mjs .")
  assert.ok(pkg.scripts.probe)
  for (const file of ["NOTICE.md", "scripts/doctor.mjs", "scripts/probe-live.mjs", "src/redact.mjs", "src/request-gate.mjs", "src/refresh-lock.mjs", "assets/icon.png"]) {
    assert.equal(existsSync(new URL(`../${file}`, import.meta.url)), true, file)
  }
  assert.ok(pkg.files.includes("assets"))
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8")
  assert.match(readme, /assets\/icon\.png/)
  for (const id of ["qwen3.8-flash", "qwen3.8-max", "deepseek-v4-pro", "deepseek-v4.1-flash-1017", "glm-5.3", "kimi-k2.7-code", "MiniMax-M2.5", "qwen3.7-plus", "qwen3.7-max", "qwen3.7-flash", "deepseek-v4-flash-0731", "qwen3p8-27b-browser-agent"]) {
    assert.ok(readme.includes(id), id)
  }
  assert.match(readme, /DeepSeek-v4\.1-flash 1017/)
  assert.match(readme, /\| 229K \|/)
  assert.match(readme, /\| 197K \|/)
  assert.match(readme, /node --test/)
  assert.match(readme, /scripts\/doctor\.mjs/)
  assert.match(readme, /scripts\/probe-live\.mjs/)
  assert.match(readme, /已知限制/)
  const notice = readFileSync(new URL("../NOTICE.md", import.meta.url), "utf8")
  assert.match(notice, /MIT/)
  assert.match(notice, /baijiu666\/magpie-kbot/)
  const changelog = readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8")
  assert.match(changelog, /0\.3\.12-local/)
  assert.match(changelog, /未验证/)
})

test("docs/protocol.md 记录回显、冷却、缓存兜底、别名与续期契约", () => {
  const protocol = readFileSync(new URL("../docs/protocol.md", import.meta.url), "utf8")
  for (const keyword of ["回显", "冷却", "last-good", "别名", "不可用名单", "续期", "single-flight", "首包", "空闲", "脱敏"]) {
    assert.ok(protocol.includes(keyword), keyword)
  }
})

test("模型特例与能力规则不在 chat.mjs 重复定义", () => {
  const chat = readFileSync(new URL("../src/chat.mjs", import.meta.url), "utf8")
  assert.equal(chat.includes("NO_REQUIRED_CHOICE"), false)
  assert.equal(chat.includes("NO_NAMED_CHOICE"), false)
  assert.equal(/kimi-k2/i.test(chat), false)
  assert.equal(/minimax/i.test(chat), false)
  const models = readFileSync(new URL("../src/models.mjs", import.meta.url), "utf8")
  assert.match(models, /MODEL_FAMILY_RULES/)
  assert.match(models, /MODEL_ALIASES/)
  assert.match(models, /UNAVAILABLE_MODEL_IDS/)
  assert.match(models, /availableEntries/)
  assert.match(models, /idKeyOf/)
})

test("docs/parity.md 同步 last-good、403 分类、冷却与回显限制", () => {
  const parity = readFileSync(new URL("../docs/parity.md", import.meta.url), "utf8")
  for (const keyword of ["last-good", "风控", "回显", "冷却"]) assert.ok(parity.includes(keyword), keyword)
})

test("check 未跟踪文件门禁：白名单 assets/icon.png，抓未跟踪目录、含空格与非 JS 文件", (t) => {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" })
  } catch {
    t.skip("git 不可用")
    return
  }
  const dir = mkdtempSync(join(tmpdir(), "magpie-kbot-check-"))
  const configDir = mkdtempSync(join(tmpdir(), "magpie-kbot-gitconfig-"))
  const checkScript = fileURLToPath(new URL("../scripts/check.mjs", import.meta.url))
  const emptyConfig = join(configDir, "empty-gitconfig")
  const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: "1" }
  const runCheck = () => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [checkScript, dir], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }) }
    } catch (error) {
      return { code: error.status ?? -1, out: `${error.stdout ?? ""}${error.stderr ?? ""}` }
    }
  }
  try {
    writeFileSync(emptyConfig, "")
    execFileSync("git", ["init", "-q"], { cwd: dir, env, stdio: "ignore" })
    mkdirSync(join(dir, "assets"), { recursive: true })
    writeFileSync(join(dir, "assets", "icon.png"), "png")
    mkdirSync(join(dir, "new dir"), { recursive: true })
    writeFileSync(join(dir, "new dir", "nested.mjs"), "export {}\n")
    writeFileSync(join(dir, "plain.md"), "# notes\n")
    writeFileSync(join(dir, "with space.txt"), "x")
    const caught = runCheck()
    assert.equal(caught.code, 1)
    assert.match(caught.out, /✗ 无未跟踪文件（白名单：assets\/icon\.png）/)
    assert.match(caught.out, /new dir[\\/]nested\.mjs/)
    assert.match(caught.out, /plain\.md/)
    assert.match(caught.out, /with space\.txt/)
    assert.equal(caught.out.includes("提交前先 git add：assets/icon.png"), false)
    rmSync(join(dir, "new dir"), { recursive: true, force: true })
    rmSync(join(dir, "plain.md"), { force: true })
    rmSync(join(dir, "with space.txt"), { force: true })
    const allowed = runCheck()
    assert.match(allowed.out, /✓ 无未跟踪文件（白名单：assets\/icon\.png）/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
    rmSync(configDir, { recursive: true, force: true })
  }
})
