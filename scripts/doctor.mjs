// Read-only local health check. Never sends network requests and never prints credentials.
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

function expect(checks, condition, label, reason) {
  checks.push({ label, ok: Boolean(condition), reason: condition ? "" : reason })
}

export function versionAtLeast(actual, minimum) {
  const parse = (value) => String(value).split(".").map((part) => Number.parseInt(part, 10) || 0)
  const left = parse(actual)
  const right = parse(minimum)
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a > b
  }
  return true
}

function storeFilesOf(home, env) {
  const files = [
    join(env.XDG_CONFIG_HOME || join(home, ".config"), "magpie", "plugin-auth.json"),
    join(home, ".config", "magpie", "plugin-auth.json"),
  ]
  if (env.APPDATA) files.push(join(env.APPDATA, "magpie", "plugin-auth.json"))
  return [...new Set(files)]
}

export async function runDoctor({
  root = process.cwd(),
  home = homedir(),
  env = process.env,
  nodeVersion = process.versions.node,
  now = Date.now,
} = {}) {
  const checks = []
  const failures = []
  const add = (condition, label, reason) => {
    expect(checks, condition, label, reason)
    if (!condition) failures.push(`${label} | ${reason}`)
  }

  add(versionAtLeast(nodeVersion, "22.19.0"), "Node 版本满足 >=22.19.0", `当前 ${nodeVersion}`)

  const pkgPath = join(root, "package.json")
  add(existsSync(pkgPath), "package.json 存在", pkgPath)
  let pkg = {}
  if (existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"))
      add(true, "package.json 可解析", "")
    } catch (error) {
      add(false, "package.json 可解析", String(error?.message ?? error))
    }
  }
  const magpie = pkg.magpie ?? {}
  const providers = magpie.providers ?? {}
  const providerIds = Object.keys(providers)
  add(pkg.type === "module", "type 是 module", "magpie 用 import() 加载")
  add(/^\d+\.\d+\.\d+/.test(pkg.version ?? ""), "version 是语义化版本", String(pkg.version ?? ""))
  add(providerIds.length > 0, "清单有 provider", "缺少 magpie.providers")
  const provider = providers[providerIds[0]] ?? {}
  add(Boolean(provider.id && provider.name && provider.api), "provider 元数据齐全", "缺 id/name/api")
  const scripts = pkg.scripts ?? {}
  for (const name of ["test", "check", "doctor"]) {
    add(typeof scripts[name] === "string" && scripts[name].length > 0, `package.json scripts.${name} 存在`, "缺 npm 入口")
  }

  const requiredFiles = [
    "index.mjs",
    "README.md",
    "CHANGELOG.md",
    "NOTICE.md",
    "docs/parity.md",
    "docs/protocol.md",
    "docs/reverse/kbot/protocol.md",
    "docs/reverse/kbot/endpoints.json",
    "docs/reverse/kbot/captures/models.json",
    "scripts/check.mjs",
    "scripts/doctor.mjs",
    "scripts/probe-live.mjs",
    "src/redact.mjs",
    "src/request-gate.mjs",
    "src/refresh-lock.mjs",
  ]
  for (const rel of requiredFiles) add(existsSync(join(root, rel)), `文件存在：${rel}`, "缺少工程文件")

  const entryPath = join(root, String(pkg.main ?? "index.mjs"))
  if (existsSync(entryPath)) {
    try {
      const loaded = await import(pathToFileURL(entryPath).href)
      const factories = Object.entries(loaded).filter(([, value]) => typeof value === "function" && /Plugin$/.test(value.name ?? ""))
      add(factories.length > 0, "入口导出 XxxPlugin", "没有插件函数")
      if (factories.length > 0) {
        const hooks = await factories[0][1]({ client: {} })
        add(Boolean(hooks?.config && hooks?.auth && hooks?.provider), "插件钩子齐全", "缺 config/auth/provider")
        add(typeof hooks?.auth?.refresh === "function", "auth.refresh 存在", "续期契约缺失")
      }
    } catch (error) {
      add(false, "入口可 import", String(error?.message ?? error))
    }
  }

  const capturePath = join(root, "docs", "reverse", "kbot", "captures", "models.json")
  const endpointsPath = join(root, "docs", "reverse", "kbot", "endpoints.json")
  const modelsPath = join(root, "src", "models.mjs")
  if (existsSync(capturePath) && existsSync(endpointsPath) && existsSync(modelsPath)) {
    try {
      const models = await import(pathToFileURL(modelsPath).href)
      const capture = JSON.parse(readFileSync(capturePath, "utf8"))
      const endpoints = JSON.parse(readFileSync(endpointsPath, "utf8"))
      const entries = models.normalizeCatalog(capture.data.models)
      const catalog = endpoints.catalog ?? {}
      add(entries.length === catalog.uniqueTotal, "目录去重条数与逆向文档一致", `插件 ${entries.length}，文档 ${catalog.uniqueTotal}`)
      const ids = entries.map((entry) => entry.id).sort()
      add(JSON.stringify(ids) === JSON.stringify([...(catalog.ids ?? [])].sort()), "目录 id 与逆向文档一致", ids.join(","))
      const vision = entries.filter((entry) => entry.capabilities.input.image === true).map((entry) => entry.id).sort()
      add(JSON.stringify(vision) === JSON.stringify([...(catalog.visionIds ?? [])].sort()), "视觉能力与实测一致", vision.join(","))
      const toolcall = entries.filter((entry) => entry.capabilities.toolcall === true).map((entry) => entry.id).sort()
      add(JSON.stringify(toolcall) === JSON.stringify([...(catalog.toolcallIds ?? [])].sort()), "工具调用能力与实测一致", toolcall.join(","))
      const hiddenIds = models.HIDDEN_MODELS.map((row) => row.model).sort()
      add(JSON.stringify(hiddenIds) === JSON.stringify([...(catalog.hiddenIds ?? [])].sort()), "目录外模型名单与逆向文档一致", hiddenIds.join(","))
      const hiddenVision = models.HIDDEN_MODELS.filter((row) => models.capabilitiesOfModel(row.model).vision).map((row) => row.model).sort()
      add(JSON.stringify(hiddenVision) === JSON.stringify([...(catalog.hiddenVisionIds ?? [])].sort()), "目录外模型视觉与实测一致", hiddenVision.join(","))
      const hiddenToolcall = models.HIDDEN_MODELS.filter((row) => models.capabilitiesOfModel(row.model).toolcall).map((row) => row.model).sort()
      add(JSON.stringify(hiddenToolcall) === JSON.stringify([...(catalog.hiddenToolcallIds ?? [])].sort()), "目录外模型工具调用与实测一致", hiddenToolcall.join(","))
      add(models.catalogEntryOf("unmeasured-model", [{ model: "unmeasured-model" }]).capabilities.toolcall === false, "未实测模型不声明工具调用", "默认应为 false")
      add(models.toolChoicePolicyOf("kimi-k2.7-code-1214").noRequired === true, "kimi 家族 noRequired 规则存在", "单源特例缺失")
      add(models.toolChoicePolicyOf("MiniMax-M2.5-highspeed").namedAsRequired === true, "MiniMax 家族 namedAsRequired 规则存在", "单源特例缺失")
      add(models.isUnavailableModel("anything") === false, "默认不可用名单为空", "默认名单不应拦截模型")
      add(models.servedModelFor("other-real-model", { hostModel: "kbot/requested", entryId: "requested" }) === "requested", "响应 model 统一回显公开 id，不泄漏上游 raw id", "不得透传未知上游值")
      const glm = entries.find((entry) => entry.id === "glm-5.3")
      add(glm?.limit?.context === 1_000_000, "≥1M 上下文统一写 1,000,000", `glm-5.3 上下文 ${glm?.limit?.context}`)
      add(entries.find((entry) => entry.id === "kimi-k2.7-code")?.tag === "229K", "不足 1M 模型写 K tag（229K）", "上下文不足 1M 时前端不画徽章")
      add(entries.find((entry) => entry.id === "MiniMax-M2.5")?.tag === "197K", "不足 1M 模型写 K tag（197K）", "上下文不足 1M 时前端不画徽章")
      add(entries.every((entry) => entry.tag === undefined || entry.tag.length <= 16), "模型 tag 不超过 16 字", "前端 modelTag 只显示 16 字")
      const idKey = (value) => String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
      add(entries.every((entry) => idKey(entry.name).includes(idKey(entry.id))), "显示名包含公开 id 字母数字", "否则前端会在名称旁露出 id")
      add(models.availableEntries(entries.map((entry) => ({ ...entry, disabled: true }))).length === entries.length, "可用性过滤为空时回退完整目录", "不得把模型列表清空")
    } catch (error) {
      add(false, "目录与单源规则可加载", String(error?.message ?? error))
    }
  }

  const redactPath = join(root, "src", "redact.mjs")
  if (existsSync(redactPath)) {
    try {
      const redact = await import(pathToFileURL(redactPath).href)
      add(redact.redactText("Bearer abcdef123456") === "Bearer [REDACTED]", "redactText 可用", "脱敏规则异常")
    } catch (error) {
      add(false, "redactText 可加载", String(error?.message ?? error))
    }
  }

  const quotaPath = join(root, "src", "quota.mjs")
  const quotaCapturePath = join(root, "docs", "reverse", "kbot", "captures", "quota.json")
  const planEndpointsPath = join(root, "docs", "reverse", "kbot", "endpoints.json")
  if (existsSync(quotaPath) && existsSync(quotaCapturePath) && existsSync(planEndpointsPath)) {
    try {
      const quota = await import(pathToFileURL(quotaPath).href)
      const quotaCapture = JSON.parse(readFileSync(quotaCapturePath, "utf8"))
      const planEndpoints = JSON.parse(readFileSync(planEndpointsPath, "utf8"))
      const planLabel = provider?.subscription?.plans?.[0] ?? ""
      add(Boolean(planLabel) && !quota.isHostFreePlanName(planLabel), "套餐标签不含宿主免费套餐字样", `plans[0]=${planLabel}`)
      add(quota.planOf(quotaCapture.data) === planLabel, "上游免费套餐名上报为积分标签", `实际 ${quota.planOf(quotaCapture.data)}`)
      const quotaDoc = planEndpoints.quota ?? {}
      add(
        JSON.stringify(quotaDoc.hostFreePlanWords ?? []) === JSON.stringify([...quota.HOST_FREE_PLAN_WORDS]) && quotaDoc.planReported === planLabel,
        "套餐判定词与上报标签和逆向文档一致",
        "endpoints.json quota.hostFreePlanWords / planReported 与插件不一致",
      )
    } catch (error) {
      add(false, "套餐名判定可加载", String(error?.message ?? error))
    }
  }

  const storeFile = storeFilesOf(home, env).find((file) => existsSync(file))
  if (!storeFile) {
    add(true, "账号库只读检查（未找到文件，跳过）", "")
  } else {
    try {
      const store = JSON.parse(readFileSync(storeFile, "utf8"))
      const providerId = providerIds[0] ?? ""
      const keys = Object.keys(store).filter((key) => key === providerId || key.startsWith(`${providerId}#`))
      let expired = 0
      let soon = 0
      let noExpiry = 0
      const at = now()
      for (const key of keys) {
        const value = store[key]
        const expires = Number(value?.expires)
        if (!Number.isFinite(expires) || expires <= 0) noExpiry += 1
        else if (expires <= at) expired += 1
        else if (expires <= at + 7 * 24 * 60 * 60 * 1000) soon += 1
      }
      add(keys.length > 0, `账号库只读检查：${keys.length} 个账号（过期 ${expired}，7 天内到期 ${soon}，未设到期 ${noExpiry}）`, "账号库没有该渠道账号")
    } catch (error) {
      add(false, "账号库只读检查", "读取失败（内容未输出）")
    }
  }

  return { checks, failures }
}

const isDirectRun = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isDirectRun) {
  let root = process.cwd()
  let home = homedir()
  const args = process.argv.slice(2)
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--root" && args[index + 1]) root = args[index + 1]
    if (args[index] === "--home" && args[index + 1]) home = args[index + 1]
  }
  const { checks, failures } = await runDoctor({ root, home })
  for (const check of checks) {
    console.log(`${check.ok ? "✓" : "✗"} ${check.label}${check.ok ? "" : ` | ${check.reason}`}`)
  }
  console.log(`\n通过 ${checks.filter((item) => item.ok).length} · 失败 ${failures.length}`)
  if (failures.length > 0) process.exit(1)
}
