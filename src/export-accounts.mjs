import fs from "node:fs"
import os from "node:os"
import path from "node:path"

export const EXPORT_ACTION_ID = "export-accounts"

export const EXPORT_ACTION = Object.freeze({
  id: EXPORT_ACTION_ID,
  label: "导出账号",
  confirm: "导出包含有效登录凭据，确认导出？",
})

const MESSAGE_LIMIT = 300
const CREDENTIAL_HINT = "（含有效登录凭据，请妥善保管）"
const WINDOWS_ACL_HINT = "；Windows 下文件权限取决于 Downloads 目录 ACL"
const NOTHING_TO_EXPORT = "没有可导出的账号"
const STORE_FILE_NAME = "plugin-auth.json"

function providerIdsOf({ providers, providerIds, provider } = {}) {
  const list = providers ?? providerIds ?? (provider ? [provider] : [])
  return [...new Set([list].flat().map((candidate) => String(candidate ?? "").trim()).filter(Boolean))]
}

function storeFilesOf({ home, env }) {
  const files = [
    path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "magpie", STORE_FILE_NAME),
    path.join(home, ".config", "magpie", STORE_FILE_NAME),
  ]
  if (env.APPDATA) files.push(path.join(env.APPDATA, "magpie", STORE_FILE_NAME))
  return [...new Set(files)]
}

function providerOfKey(providerIds, key) {
  return providerIds
    .filter((providerId) => key === providerId || key.startsWith(`${providerId}#`))
    .sort((left, right) => right.length - left.length)[0] ?? ""
}

export function readProviderStore({
  providers,
  providerIds,
  provider,
  home = os.homedir(),
  env = process.env,
} = {}) {
  const wanted = providerIdsOf({ providers, providerIds, provider })
  const files = storeFilesOf({ home, env })
  const errors = []
  for (const file of files) {
    let store
    try {
      store = JSON.parse(fs.readFileSync(file, "utf8"))
    } catch (error) {
      if (error?.code !== "ENOENT") errors.push(`${file}：${error?.message ?? error}`)
      continue
    }
    const entries = Object.entries(store).filter(([key]) => providerOfKey(wanted, key))
    if (entries.length > 0) return { file, entries }
  }
  if (errors.length > 0) throw new Error(`读取账号库失败：${errors[0]}`)
  return { file: files[0] ?? "", entries: [] }
}

export function accountsPayloadOf(entries, providers) {
  const wanted = providerIdsOf({ providers })
  const payload = {}
  for (const [key, value] of entries) {
    if (!value || typeof value !== "object") continue
    const providerId = providerOfKey(wanted, key)
    if (!providerId) continue
    payload[providerId] ??= {}
    payload[providerId][String(value.accountId || key)] = value
  }
  return payload
}

function timestampOf(now) {
  const date = new Date(now())
  const pad = (value) => String(value).padStart(2, "0")
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("")
}

function truncatePath(value, max) {
  const text = String(value)
  return text.length <= max ? text : `…${text.slice(text.length - (max - 1))}`
}

function accountCountOf(payload) {
  return Object.values(payload).reduce((total, accounts) => total + Object.keys(accounts).length, 0)
}

export function exportAccountsToFile({
  entries = [],
  providers,
  providerIds,
  provider,
  home = os.homedir(),
  now = Date.now,
  platform = process.platform,
  writeFile = (file, content, options) => fs.writeFileSync(file, content, options),
  ensureDir = (dir) => fs.mkdirSync(dir, { recursive: true }),
  chmod = (file, mode) => fs.chmodSync(file, mode),
} = {}) {
  const payload = accountsPayloadOf(entries, providerIdsOf({ providers, providerIds, provider }))
  const count = accountCountOf(payload)
  if (count === 0) return { count: 0, file: "", platform }
  const exportedIds = Object.keys(payload)
  const label = exportedIds.length === 1 ? exportedIds[0] : "multi"
  const downloadDir = path.join(home, "Downloads")
  ensureDir(downloadDir)
  const file = path.join(downloadDir, `magpie-${label}-accounts-${timestampOf(now)}.json`)
  writeFile(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
  chmod(file, 0o600)
  return { count, file, platform }
}

export function exportAccountsMessage(options = {}) {
  const providers = providerIdsOf(options)
  const { entries } = readProviderStore({ ...options, providers })
  if (entries.length === 0) return { message: NOTHING_TO_EXPORT }
  const result = exportAccountsToFile({ ...options, providers, entries, ...options.fileOptions })
  if (result.count === 0) return { message: NOTHING_TO_EXPORT }
  const prefix = `已导出 ${result.count} 个账号到 `
  const suffix = `${CREDENTIAL_HINT}${result.platform === "win32" ? WINDOWS_ACL_HINT : ""}`
  const budget = Math.max(20, MESSAGE_LIMIT - prefix.length - suffix.length)
  return { message: `${prefix}${truncatePath(result.file, budget)}${suffix}` }
}

export function exportAccountsAction(options = {}) {
  if (options.id !== EXPORT_ACTION_ID) return { message: `未知动作：${String(options.id ?? "")}` }
  const failurePrefix = "导出失败："
  try {
    return exportAccountsMessage(options)
  } catch (error) {
    return { message: `${failurePrefix}${String(error?.message ?? error).slice(0, MESSAGE_LIMIT - failurePrefix.length)}` }
  }
}

export function withExportAction(result) {
  return { ...result, actions: [EXPORT_ACTION] }
}
