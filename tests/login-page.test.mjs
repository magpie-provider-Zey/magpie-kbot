import test from "node:test"
import assert from "node:assert/strict"
import net from "node:net"
import vm from "node:vm"

import { pageHtml, startLoginPage } from "../src/login-page.mjs"

function started(options = {}) {
  let markReady
  const ready = new Promise((resolve) => { markReady = resolve })
  const promise = startLoginPage({
    open: false,
    ...options,
    onReady: (url) => {
      markReady(url)
      options.onReady?.(url)
    },
  })
  return { ready, promise }
}

function connectionRefused(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: Number(port) })
    socket.once("connect", () => { socket.destroy(); resolve(false) })
    socket.once("error", () => resolve(true))
    socket.setTimeout(500, () => { socket.destroy(); resolve(false) })
  })
}

async function waitClosed(port, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await connectionRefused(port)) return true
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return false
}

test("本地登录页模块可导入，导出 startLoginPage", () => {
  assert.equal(typeof startLoginPage, "function")
  assert.equal(typeof pageHtml, "function")
})

test("登录页脚本单一轮询定时器：过期重载不叠加，done 清理定时器与 qrToken", async () => {
  const html = pageHtml()
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
  const appScript = scripts.at(-1)[1]
  const elements = new Map()
  const elementOf = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        textContent: "",
        innerHTML: "",
        value: "",
        style: {},
        disabled: false,
        className: "",
        dataset: {},
        addEventListener() {},
        classList: { toggle() {} },
        focus() {},
      })
    }
    return elements.get(id)
  }
  const intervals = new Map()
  const cleared = []
  let nextTimer = 1
  let qrRound = 0
  const fetchCalls = []
  const pollAnswers = { t1: { expired: true }, t2: { ticket: "sta-ticket" } }
  const context = vm.createContext({
    console,
    document: {
      getElementById: elementOf,
      querySelectorAll: () => [],
    },
    qrcode: () => ({ addData() {}, make() {}, createSvgTag: () => "<svg></svg>" }),
    setInterval(fn, ms) {
      const id = nextTimer
      nextTimer += 1
      intervals.set(id, { fn, ms })
      return id
    },
    clearInterval(id) {
      cleared.push(id)
      intervals.delete(id)
    },
    fetch: async (url, init) => {
      const text = String(url)
      fetchCalls.push({ url: text, init })
      if (text === "/api/qr") {
        qrRound += 1
        return { json: async () => ({ token: `t${qrRound}`, qr: `qr-${qrRound}` }) }
      }
      if (text.startsWith("/api/qr/poll?token=")) {
        const token = decodeURIComponent(text.split("=")[1])
        return { json: async () => pollAnswers[token] ?? {} }
      }
      if (text === "/api/ticket") return { json: async () => ({ ok: true }) }
      throw new Error(`unexpected fetch ${text}`)
    },
  })
  const flush = async () => {
    for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setImmediate(resolve))
  }
  vm.runInContext(appScript, context)
  await flush()
  assert.equal(intervals.size, 1)
  const firstId = [...intervals.keys()][0]
  assert.equal([...intervals.values()][0].ms, 1500)
  assert.equal(vm.runInContext("qrToken", context), "t1")
  assert.equal(vm.runInContext("qrTimer", context), firstId)

  // 二维码过期：重载二维码并重启轮询，旧定时器必须清掉
  await [...intervals.values()][0].fn()
  await flush()
  assert.deepEqual(cleared, [firstId])
  assert.equal(intervals.size, 1)
  const secondId = [...intervals.keys()][0]
  assert.notEqual(secondId, firstId)
  assert.equal(vm.runInContext("qrToken", context), "t2")
  assert.equal(fetchCalls.filter((item) => item.url === "/api/qr").length, 2)

  // 拿到票据：done 清定时器、清 qrToken、提交票据且不再轮询
  await [...intervals.values()][0].fn()
  await flush()
  assert.equal(intervals.size, 0)
  assert.deepEqual(cleared, [firstId, secondId])
  assert.equal(vm.runInContext("qrToken", context), "")
  assert.equal(vm.runInContext("qrTimer", context), null)
  assert.equal(fetchCalls.filter((item) => item.url === "/api/ticket").length, 1)
  const ticketCall = fetchCalls.find((item) => item.url === "/api/ticket")
  assert.deepEqual(JSON.parse(ticketCall.init.body), { ticket: "sta-ticket" })
  const pollCount = fetchCalls.filter((item) => item.url.startsWith("/api/qr/poll")).length
  await flush()
  assert.equal(fetchCalls.filter((item) => item.url.startsWith("/api/qr/poll")).length, pollCount)
})

test("拿到票据后关闭本地服务并释放端口", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const text = String(url)
    if (text.includes("getTokenForQrcodeLogin")) {
      return new Response(JSON.stringify({ data: { members: { token: "tok-1" } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    if (text.includes("getServiceTicketByQrcodeToken")) {
      return new Response(JSON.stringify({ status: 0, data: { members: { service_ticket: "sta-ticket" } } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    }
    return realFetch(url)
  }
  try {
    const { ready, promise } = started({ timeoutMs: 5000 })
    const pageUrl = await ready
    const base = pageUrl.replace(/\/$/, "")
    const qrResponse = await realFetch(`${base}/api/qr`)
    const qrJson = await qrResponse.json()
    assert.equal(qrJson.token, "tok-1")
    const pollResponse = await realFetch(`${base}/api/qr/poll?token=tok-1`)
    const pollJson = await pollResponse.json()
    assert.equal(pollJson.ticket, "sta-ticket")
    assert.deepEqual(await promise, { serviceTicket: "sta-ticket" })
    assert.equal(await waitClosed(new URL(pageUrl).port), true)
  } finally {
    globalThis.fetch = realFetch
  }
})

test("等待登录超时拒绝并关闭本地服务", async () => {
  const { ready, promise } = started({ timeoutMs: 60 })
  const pageUrl = await ready
  await assert.rejects(() => promise, /等待登录超时/)
  assert.equal(await waitClosed(new URL(pageUrl).port), true)
})

test("登录页上游请求超时转明确错误", async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const text = String(url)
    if (text.includes("getTokenForQrcodeLogin")) {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError")
    }
    if (text.includes("custom/login/commit")) {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError")
    }
    return realFetch(url, init)
  }
  try {
    const { ready, promise } = started({ timeoutMs: 500 })
    const pageUrl = await ready
    const base = pageUrl.replace(/\/$/, "")
    const qrResponse = await realFetch(`${base}/api/qr`)
    const qrJson = await qrResponse.json()
    assert.match(qrJson.error, /超时/)
    const loginResponse = await realFetch(`${base}/api/sms/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone: "13800000000", smsCode: "123456" }),
    })
    const loginJson = await loginResponse.json()
    assert.match(loginJson.message, /超时/)
    await assert.rejects(() => promise, /等待登录超时/)
    assert.equal(await waitClosed(new URL(pageUrl).port), true)
  } finally {
    globalThis.fetch = realFetch
  }
})
