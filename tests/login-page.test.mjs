import test from "node:test"
import assert from "node:assert/strict"

import { startLoginPage } from "../src/login-page.mjs"

test("本地登录页模块可导入，导出 startLoginPage", () => {
  assert.equal(typeof startLoginPage, "function")
})
