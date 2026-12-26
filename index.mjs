import { readAccount, readAccounts } from "./src/account.mjs"
import { claimGiftStatus, checkinStatus } from "./src/activity.mjs"
import { cancelResponse, chatResponse } from "./src/chat.mjs"
import { EXPORT_ACTION, exportAccountsAction, withExportAction } from "./src/export-accounts.mjs"
import { claimMemberGift, listModels, readDailyBill, readUsage } from "./src/harness.mjs"
import { BASE_URL, FIRST_LINE, META, PROVIDER, PROVIDERS, SDK } from "./src/manifest.mjs"
import { FELL_BACK, availableEntries, createCatalogCache, entriesById, entryForRequest, mergeHiddenEntries, normalizeCatalog } from "./src/models.mjs"
import { errorResponse } from "./src/protocol.mjs"
import { planOf, quotaWindowsOf } from "./src/quota.mjs"
import { redactText } from "./src/redact.mjs"
import { createRefreshLock } from "./src/refresh-lock.mjs"
import { createRequestGate, defaultMaxInflight } from "./src/request-gate.mjs"
import { basicInfoByTicket, newUtdId } from "./src/uop.mjs"
import { wsgEncrypt } from "./src/wsg.mjs"

const QUOTA_TTL_MS = 60000
const IMPORT_CONCURRENCY = 4

export const CLAIM_ACTION = Object.freeze({
  id: "claim-gift",
  label: "领取会员赠送",
  confirm: "领取 AI 会员活动赠送（一次性活动，已领过服务端会提示）",
})

export const PLUGIN_OPTIONS = Object.freeze([
  Object.freeze({
    key: "hiddenModels",
    label: "隐藏模型",
    description: "把上游能答、但目录不列的隐藏模型也列出来（qwen3.7-plus、qwen3.7-max、qwen3.7-flash、deepseek-v4-flash-0731、qwen3p8-27b-browser-agent）。默认关闭。",
    default: false,
  }),
])

function hostOptionOf(input, key) {
  try {
    const value = input?.magpie?.option?.(PROVIDER, key)
    return typeof value === "boolean" ? value : undefined
  } catch {
    return undefined
  }
}

function credentialOf(auth) {
  try {
    const parsed = JSON.parse(String(auth?.key || auth?.access || "{}"))
    if (!parsed.utdId) return null
    return parsed
  } catch { return null }
}

function authKey(account) {
  return JSON.stringify({
    nickname: account.nickname,
    userId: account.userId,
    utdId: account.utdId,
    kpsWg: account.kpsWg,
    signWg: account.signWg,
    vcode: account.vcode,
    serviceTicket: account.serviceTicket,
    userDataDir: account.userDataDir,
  })
}

function failedLogin(error) {
  return { type: "failed", error: redactText(String(error?.message || error)) }
}

function refreshKeyOf(credential) {
  const parts = [credential?.utdId, credential?.userId, credential?.userDataDir]
    .map((value) => String(value ?? "").trim())
    .filter(Boolean)
  return parts.length > 0 ? parts.join("|") : ""
}

function localImportSuccess(account, plan) {
  return {
    type: "success",
    key: authKey(account),
    accountId: account.nickname || account.userId,
    uid: account.userId,
    metadata: { kind: "quark-account", nickname: account.nickname, plan },
  }
}

async function mapWithLimit(items, limit, mapper) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await mapper(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

export const KbotPlugin = async (input = {}, options = {}) => {
  const accountsByUtdId = new Map()
  const hiddenModels = hostOptionOf(input, "hiddenModels") ?? (options.hiddenModels === true)
  const catalog = createCatalogCache({
    load: async (utdId) => normalizeCatalog(await listModels(accountsByUtdId.get(utdId))),
    ...(typeof options.catalogNow === "function" ? { now: options.catalogNow } : {}),
  })
  const gate = options.requestGate ?? createRequestGate({
    maxInflight: options.maxInflight ?? defaultMaxInflight(META.maxConcurrency),
    queueWaitMs: options.queueWaitMs,
  })
  const cardActions = input?.magpie?.cardActions === true
  const usageActions = cardActions ? [EXPORT_ACTION, CLAIM_ACTION] : [EXPORT_ACTION]
  const refreshLock = createRefreshLock({ replayMs: options.refreshReplayMs ?? 60000 })
  const readLocalAccount = options.readAccount ?? readAccount
  const quotaCache = new Map()
  const quotaPending = new Map()
  const quotaLimit = 64

  const catalogFor = (account) => {
    accountsByUtdId.set(account.utdId, account)
    return catalog.get(account.utdId)
  }

  const usageFor = async (account, { force = false } = {}) => {
    const cached = quotaCache.get(account.utdId)
    if (!force && cached && Date.now() - cached.at < QUOTA_TTL_MS) return cached.data
    const inflight = quotaPending.get(account.utdId)
    if (inflight) return inflight
    const task = readUsage(account)
      .then((data) => {
        quotaCache.delete(account.utdId)
        quotaCache.set(account.utdId, { data, at: Date.now() })
        while (quotaCache.size > quotaLimit) quotaCache.delete(quotaCache.keys().next().value)
        return data
      })
      .finally(() => {
        if (quotaPending.get(account.utdId) === task) quotaPending.delete(account.utdId)
      })
    quotaPending.set(account.utdId, task)
    return task
  }

  const planOfAccount = async (account) => {
    try {
      return planOf(await usageFor(account))
    } catch {
      return META.subscription?.plans?.[0] || ""
    }
  }

  async function completeLogin(serviceTicket, kind) {
    const utdid = newUtdId()
    const info = await basicInfoByTicket({ ticket: serviceTicket, utdid })
    const account = {
      nickname: info.nickname,
      userId: info.uid,
      utdId: wsgEncrypt(utdid),
      serviceTicket: info.serviceTicket || serviceTicket,
      kpsWg: "",
      signWg: "",
      vcode: "",
    }
    return {
      type: "success",
      access: authKey(account),
      refresh: "",
      expires: 0,
      accountId: account.nickname || account.userId,
      uid: account.userId,
      metadata: { kind, nickname: account.nickname, plan: await planOfAccount(account) },
    }
  }

  return {
    config(cfg) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= { name: META.name, npm: SDK, api: BASE_URL }
      cfg.provider[PROVIDER].website ??= META.website
    },

    auth: {
      provider: PROVIDER,
      icon: META.icon,
      maxConcurrency: META.maxConcurrency,
      options: PLUGIN_OPTIONS,
      methods: [
        {
          type: "oauth",
          label: "浏览器登录",
          async authorize() {
            return {
              url: `${META.website.replace(/\/+$/, "")}/work`,
              opened: true,
              method: "auto",
              instructions: "会打开一个登录页，可用夸克 App 扫码，或用手机号加短信验证码登录。",
              async callback() {
                try {
                  const { startLoginPage } = await import("./src/login-page.mjs")
                  const result = await startLoginPage({ open: true })
                  return await completeLogin(result.serviceTicket, "quark-web")
                } catch (error) {
                  return failedLogin(error)
                }
              },
            }
          },
        },
        {
          type: "oauth",
          label: "从本机导入",
          async authorize() {
            return {
              url: "",
              opened: true,
              method: "auto",
              instructions: "正在读取本机已登录的账号。",
              async callback() {
                try {
                  const account = readAccount()
                  const plan = await planOfAccount(account)
                  return localImportSuccess(account, plan)
                } catch (error) {
                  return failedLogin(error)
                }
              },
            }
          },
        },
      ],

      async import() {
        try {
          const accounts = readAccounts()
          const nicknameCounts = new Map()
          for (const account of accounts) nicknameCounts.set(account.nickname, (nicknameCounts.get(account.nickname) || 0) + 1)
          return await mapWithLimit(accounts, IMPORT_CONCURRENCY, async (account) => {
            try {
              const plan = await planOfAccount(account)
              const duplicated = nicknameCounts.get(account.nickname) > 1
              return {
                type: "success",
                key: authKey(account),
                accountId: duplicated ? `${account.nickname} ${account.userId.slice(-6)}` : account.nickname,
                uid: account.userId,
                metadata: { kind: "quark-account", nickname: account.nickname, plan },
              }
            } catch (error) {
              return failedLogin(error)
            }
          })
        } catch (error) {
          return [failedLogin(error)]
        }
      },

      async refresh(auth) {
        const credential = credentialOf(auth)
        if (!credential?.userDataDir) return undefined
        const key = refreshKeyOf(credential)
        if (!key) return undefined
        try {
          return await refreshLock.run(key, async () => ({ key: authKey(await readLocalAccount(credential.userDataDir)) }))
        } catch {
          return undefined
        }
      },

      async loader(getAuth) {
        const auth = await getAuth()
        const credential = credentialOf(auth)
        if (!credential) return {}
        return {
          baseURL: BASE_URL,
          apiKey: "no-auth",
          headers: {},
          async fetch(input, init) {
            // init overrides the Request: never short-circuit on "input is a Request".
            const request = new Request(input, init)
            // Client already gone: do not touch upstream (catalog included) or spend credits.
            if (request.signal?.aborted) return cancelResponse()
            const url = new URL(request.url)
            if (!/\/chat\/completions$/.test(url.pathname)) {
              return errorResponse(`本地策略：只支持 chat/completions，收到 ${url.pathname}`, 404)
            }
            let body
            try { body = await request.json() } catch { return errorResponse("请求体不是 JSON", 400) }
            if (request.signal?.aborted) return cancelResponse()
            let entries
            try {
              entries = await catalogFor(credential)
            } catch (error) {
              return errorResponse(`模型目录读取失败：${redactText(error?.message || error)}`, error?.status || 502)
            }
            if (request.signal?.aborted) return cancelResponse()
            const entry = entryForRequest(entries, body?.model)
            return chatResponse({ account: credential, body, entry, firstLine: FIRST_LINE, signal: request.signal, gate })
          },
        }
      },

      async usage(getAuth) {
        const withActions = (result) => ({ ...result, actions: usageActions })
        let auth
        try {
          auth = await getAuth()
        } catch {
          return withActions({ error: "登录状态不可用，请重新登录一次", windows: [] })
        }
        const credential = credentialOf(auth)
        if (!credential) return withActions({ error: "未登录", windows: [] })
        try {
          const data = await usageFor(credential)
          return withActions({ windows: quotaWindowsOf(data), plan: planOf(data) })
        } catch (error) {
          return withActions({ error: redactText(String(error?.message || error)), windows: [] })
        }
      },

      async checkin(getAuth) {
        return checkinStatus(getAuth, { readUsage, readDailyBill })
      },

      async action(getAuth, _provider, { id, signal } = {}) {
        if (id === CLAIM_ACTION.id) return claimGiftStatus(getAuth, { signal, claimMemberGift })
        return exportAccountsAction({ id, providers: PROVIDERS, home: options.homeDirectory })
      },
    },

    provider: {
      id: PROVIDER,
      async models(_provider, { auth } = {}) {
        const credential = credentialOf(auth)
        if (!credential) throw new Error("未登录，无法读取上游模型目录")
        const entries = await catalogFor(credential)
        const visible = availableEntries(mergeHiddenEntries(entries, { enabled: hiddenModels }))
        const map = entriesById(visible)
        if (entries?.[FELL_BACK] || entries?.stale) {
          Object.defineProperty(map, FELL_BACK, { value: true, enumerable: false, configurable: true })
        }
        return map
      },
    },
  }
}

export const _internal = { localImportSuccess, CLAIM_ACTION }
