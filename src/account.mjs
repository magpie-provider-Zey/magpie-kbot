import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { desktopApplicationRoots } from "./browser-runtime.mjs"

const EXTENSION_STORE_ROOT = "Default/Local Extension Settings"
const ACCOUNT_KEYS = ["nickname", "uId", "utdId", "kps_wg", "sign_wg", "vcode", "service_ticket", "uid_wsg"]
const QUARK_DIRECTORY_NAMES = ["Quark", "quark", "Quark Browser", "QuarkBrowser"]

export function localQuarkUserData(env = process.env, platform = process.platform) {
  const roots = desktopApplicationRoots({ platform, env })
  const candidates = []
  for (const root of roots) {
    for (const directoryName of QUARK_DIRECTORY_NAMES) {
      candidates.push(join(root, directoryName, "User Data"))
      candidates.push(join(root, directoryName))
    }
  }
  const found = candidates.find((candidatePath) => existsSync(join(candidatePath, EXTENSION_STORE_ROOT)))
  if (found) return found
  throw new Error(`当前平台没有找到夸克浏览器账号数据。已查找：${candidates.join("、")}`)
}

function latestField(text, name) {
  const re = new RegExp('"' + name + '":"([^"]*)"', "g")
  let match
  let last = null
  while ((match = re.exec(text))) if (match[1]) last = match[1]
  return last
}

function accountFromStore(storeDir) {
  const accounts = []
  const seenUserIds = new Set()
  for (const entry of readdirSync(storeDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(storeDir, entry.name)
    let files
    try { files = readdirSync(dir) } catch { continue }
    const logFile = files.filter((name) => /\.log$/.test(name)).sort().pop()
    if (!logFile) continue
    let text
    try { text = readFileSync(join(dir, logFile), "utf8") } catch { continue }
    const values = Object.fromEntries(ACCOUNT_KEYS.map((key) => [key, latestField(text, key)]))
    if (!values.nickname || !values.uId || !values.utdId) continue
    if (seenUserIds.has(values.uId)) continue
    seenUserIds.add(values.uId)
    accounts.push(values)
  }
  return accounts
}

function normalizeAccount(values, userDataDir) {
  const missing = ["kps_wg", "sign_wg", "vcode"].filter((key) => !values[key])
  if (missing.length) throw new Error(`账号 ${values.nickname} 凭据缺少字段：${missing.join("、")}，请在夸克浏览器重新登录`)
  return {
    nickname: values.nickname,
    userId: values.uId,
    utdId: values.utdId,
    kpsWg: values.kps_wg,
    signWg: values.sign_wg,
    vcode: values.vcode,
    serviceTicket: values.service_ticket || "",
    uidWsg: values.uid_wsg || "",
    userDataDir,
  }
}

export function readAccounts(userDataDir = localQuarkUserData()) {
  if (!existsSync(userDataDir)) throw new Error("本机没有找到夸克浏览器数据目录")
  const storeDir = join(userDataDir, EXTENSION_STORE_ROOT)
  if (!existsSync(storeDir)) throw new Error("夸克浏览器数据目录缺少账号存储")
  const accounts = accountFromStore(storeDir).map((values) => normalizeAccount(values, userDataDir))
  if (!accounts.length) throw new Error("夸克浏览器没有登录账号，请先登录")
  return accounts
}

export function readAccount(userDataDir = localQuarkUserData()) {
  const accounts = readAccounts(userDataDir)
  return accounts[0]
}
