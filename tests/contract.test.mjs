import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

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
