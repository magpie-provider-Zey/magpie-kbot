import test from "node:test"
import assert from "node:assert/strict"

import { KbotPlugin } from "../index.mjs"
import { createRefreshLock } from "../src/refresh-lock.mjs"

function fakeClock(start = 1000) {
  let now = start
  return { now: () => now, advance(ms) { now += ms } }
}

test("refresh lock 合并同 key 并发调用，成功结果短时回放", async () => {
  const clock = fakeClock()
  const lock = createRefreshLock({ replayMs: 1000, now: clock.now })
  let calls = 0
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const run = () => lock.run("account-a", async () => {
    calls += 1
    await gate
    return { key: `v${calls}` }
  })
  const first = run()
  const second = run()
  assert.equal(lock.pending, 1)
  release()
  const [a, b] = await Promise.all([first, second])
  assert.equal(calls, 1)
  assert.deepEqual(a, { key: "v1" })
  assert.equal(b, a)
  assert.equal(lock.pending, 0)
  assert.equal(lock.size, 1)

  const replayed = await lock.run("account-a", async () => { calls += 1; return { key: "v2" } })
  assert.deepEqual(replayed, { key: "v1" })
  assert.equal(calls, 1)

  clock.advance(1001)
  const refreshed = await lock.run("account-a", async () => { calls += 1; return { key: "v2" } })
  assert.deepEqual(refreshed, { key: "v2" })
  assert.equal(calls, 2)
})

test("refresh lock 失败不缓存，不同 key 互不影响，非法参数报错", async () => {
  const lock = createRefreshLock({ replayMs: 5000 })
  let calls = 0
  await assert.rejects(() => lock.run("bad", async () => { calls += 1; throw new Error("boom") }), /boom/)
  await assert.rejects(() => lock.run("bad", async () => { calls += 1; throw new Error("boom") }), /boom/)
  assert.equal(calls, 2)
  assert.equal(lock.size, 0)
  assert.equal(lock.pending, 0)

  const a = await lock.run("a", async () => "A")
  const b = await lock.run("b", async () => "B")
  assert.equal(a, "A")
  assert.equal(b, "B")
  lock.clear("a")
  assert.equal(lock.size, 1)
  assert.equal(lock.sweep(), 0)

  assert.throws(() => lock.run("", async () => "x"), /non-empty/)
  assert.throws(() => lock.run("a", "not-a-function"), /must be a function/)
  assert.throws(() => createRefreshLock({ replayMs: -1 }), /non-negative/)
})

function authOf(account) {
  return { type: "oauth", key: JSON.stringify(account) }
}

test("浏览器登录账号无 userDataDir：refresh 直接返回 undefined，不读本机数据", async () => {
  let reads = 0
  const plugin = await KbotPlugin({}, { readAccount: () => { reads += 1; throw new Error("should not read") } })
  const credential = { utdId: "u-login", userId: "1001", nickname: "扫码账号", serviceTicket: "sta-ticket", kpsWg: "", signWg: "", vcode: "" }
  assert.equal(await plugin.auth.refresh(authOf(credential)), undefined)
  assert.equal(reads, 0)
})

test("本机导入账号：refresh 读取本机账号并返回新 key，并发合并，失败不缓存", async () => {
  let reads = 0
  let fail = false
  let release
  let gate = null
  const readAccount = async () => {
    reads += 1
    if (gate) await gate
    if (fail) throw new Error("disk read failed")
    return {
      nickname: "本机账号",
      userId: `200${reads}`,
      utdId: "utd-local",
      kpsWg: `k${reads}`,
      signWg: `s${reads}`,
      vcode: `v${reads}`,
      serviceTicket: `sta-${reads}`,
      userDataDir: "D:/fake-profile",
    }
  }
  const plugin = await KbotPlugin({}, { readAccount })
  const credential = { utdId: "utd-local", userId: "2000", userDataDir: "D:/fake-profile" }
  gate = new Promise((resolve) => { release = resolve })
  const first = plugin.auth.refresh(authOf(credential))
  const second = plugin.auth.refresh(authOf(credential))
  release()
  gate = null
  const [a, b] = await Promise.all([first, second])
  assert.equal(reads, 1)
  assert.deepEqual(a, b)
  assert.equal(JSON.parse(a.key).nickname, "本机账号")
  assert.equal(JSON.parse(a.key).userDataDir, "D:/fake-profile")

  const replayed = await plugin.auth.refresh(authOf(credential))
  assert.equal(reads, 1)
  assert.deepEqual(replayed, a)

  fail = true
  const plugin2 = await KbotPlugin({}, { readAccount })
  const credential2 = { utdId: "utd-fail", userId: "3000", userDataDir: "D:/fake-profile-2" }
  assert.equal(await plugin2.auth.refresh(authOf(credential2)), undefined)
  assert.equal(await plugin2.auth.refresh(authOf(credential2)), undefined)
  assert.equal(reads, 3)
})

test("refresh lock sweep 清理过期回放，clear 只清回放不清在途", async () => {
  const clock = fakeClock()
  const lock = createRefreshLock({ replayMs: 100, now: clock.now })
  await lock.run("k", async () => "v")
  assert.equal(lock.size, 1)
  clock.advance(101)
  assert.equal(lock.sweep(), 1)
  assert.equal(lock.size, 0)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const pending = lock.run("k2", async () => { await gate; return "v2" })
  assert.equal(lock.pending, 1)
  lock.clear("k2")
  release()
  assert.equal(await pending, "v2")
  assert.equal(lock.pending, 0)
})
