import { existsSync, readFileSync, readdirSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const ROOT = resolve(process.argv[2] ?? ".")
const failures = []
const checks = []

function expect(condition, label, reason) {
  checks.push({ label, ok: Boolean(condition) })
  if (!condition) failures.push(`${label} ｜ ${reason}`)
}

const pkgPath = join(ROOT, "package.json")
expect(existsSync(pkgPath), "package.json 存在", "插件必须是 npm 包")
const pkg = existsSync(pkgPath) ? JSON.parse(readFileSync(pkgPath, "utf8")) : {}
const magpie = pkg.magpie ?? {}
const providers = magpie.providers ?? {}
const providerIds = Object.keys(providers)

expect(pkg.type === "module", "type 是 module", "magpie 用 import() 加载")
expect(/^\d+\.\d+\.\d+/.test(pkg.version ?? ""), "version 是语义化版本", "否则更新检测失效")
expect(Boolean(magpie.name), "magpie.name 存在", "已安装列表要显示")
expect(/[\u3400-\u9fff]/.test(magpie.name ?? "") && /[A-Za-z]/.test(magpie.name ?? ""), "magpie.name 是中文 + English", "只写一种语言，另一种语言搜不到")
expect(String(magpie.icon ?? "").startsWith("data:image/") || String(magpie.icon ?? "").startsWith("https://"), "magpie.icon 是 data URI 或 https", "其它形式会被丢弃")
expect(String(magpie.icon ?? "").length <= 1_572_864, "magpie.icon ≤ 1MB", "超限会被丢弃")
expect(magpie.carries === undefined, "无已作废的 magpie.carries", "宿主不读这个字段")
expect(existsSync(join(ROOT, "assets", "icon.png")), "本地 LOGO 存在：assets/icon.png", "README 顶部要引用本地图标")
expect(Array.isArray(pkg.files) && pkg.files.includes("assets"), "package.json files 包含 assets", "发布包要带本地 LOGO")
const readmePath = join(ROOT, "README.md")
expect(existsSync(readmePath) && readFileSync(readmePath, "utf8").includes("assets/icon.png"), "README 引用本地 LOGO", "README 顶部需居中引用 assets/icon.png")
if (magpie.maxConcurrency !== undefined) {
  expect(Number.isInteger(magpie.maxConcurrency) && magpie.maxConcurrency >= 1 && magpie.maxConcurrency <= 1000, "magpie.maxConcurrency 是 1–1000 整数", "超出范围会被忽略")
}

expect(providerIds.length > 0, "有 magpie.providers", "渠道元数据唯一来源")
for (const id of providerIds) {
  const provider = providers[id]
  expect(provider.id === id, `providers.${id}.id 与键一致`, "id 要同时用于账号库与路由")
  const missing = ["name", "website", "icon", "subscription", "systemPrompt", "api", "member", "login", "clientVersion"].filter((field) => !provider[field])
  expect(missing.length === 0, `providers.${id} 字段齐全`, `缺少 ${missing.join("、")}`)
  expect(String(provider.icon ?? "").startsWith("data:image/") || String(provider.icon ?? "").startsWith("https://"), `providers.${id}.icon 是 data URI 或 https`, "其它形式会被丢弃")
  expect(typeof provider.systemPrompt?.source === "string" && provider.systemPrompt.source.length > 0, `providers.${id}.systemPrompt.source 存在`, "首行必须写明来源或标注未核实")
  const origins = ["website", "api", "member", "login"].filter((key) => provider[key])
  expect(origins.length <= 4, `providers.${id} origin 不超过 4 个`, `当前 ${origins.length} 个`)
  expect(provider.memberApi === undefined, `providers.${id} 不再有 memberApi 键`, "改为 member")
}

const entry = pkg.main ?? pkg.exports?.["."]?.import ?? pkg.exports?.["."] ?? "index.mjs"
const entryPath = join(ROOT, String(entry))
expect(existsSync(entryPath), `入口存在：${entry}`, "加载不到插件")

let pluginFns = []
if (existsSync(entryPath)) {
  try {
    const loaded = await import(pathToFileURL(entryPath).href)
    pluginFns = Object.entries(loaded).filter(([, value]) => typeof value === "function" && /Plugin$/.test(value.name ?? ""))
    expect(pluginFns.length > 0, "至少导出一个 XxxPlugin 函数", "没有插件函数等于不加载")
  } catch (error) {
    expect(false, "入口能被 import", String(error?.message ?? error))
  }
}

for (const [name, factory] of pluginFns) {
  try {
    const hooks = await factory({ client: {} })
    const shape = ["config", "auth", "provider"].filter((key) => hooks?.[key] !== undefined)
    expect(shape.length > 0, `${name} 返回钩子`, "一个都没有就不是插件")
    if (hooks?.config) {
      const config = {}
      await hooks.config(config)
      for (const [id, provider] of Object.entries(providers)) {
        if (config.provider?.[id]) expect(config.provider[id].website === provider.website, `${name}.config 写入 ${id} 官网`, `应为 ${provider.website}`)
      }
    }
    if (hooks?.auth) {
      expect(typeof hooks.auth.provider === "string" && hooks.auth.provider.length > 0, `${name}.auth.provider 存在`, "账号库要按 provider 存")
      expect(providers[hooks.auth.provider] !== undefined, `${name}.auth.provider 在清单里`, "清单与代码不一致")
      const labels = (hooks.auth.methods ?? []).map((method) => method.label)
      expect(labels.length > 0, `${name} 至少一个登录方式`, "没有登录入口")
      expect(labels.every((label) => !/夸克|quark|chrome|edge/i.test(label)), `${name} 登录 label 不含浏览器名`, "label 要中性")
      expect(labels[0] === "浏览器登录", `${name} 浏览器登录在前`, "宿主按顺序展示")
      expect(typeof hooks.auth.import === "function", `${name} 实现 auth.import`, "多账号导入要返回数组")
      expect(typeof hooks.auth.action === "function", `${name} 实现 auth.action`, "导出账号依赖卡片动作")
    }
  } catch (error) {
    expect(false, `${name} 能在空参数上加载`, String(error?.message ?? error))
  }
}

const sources = []
const walk = (dir) => {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "native", "tests", "docs"].includes(item.name)) continue
    const full = join(dir, item.name)
    if (item.isDirectory()) walk(full)
    else if (/\.(mjs|js|cjs)$/.test(item.name) && !item.name.startsWith("check")) sources.push(full)
  }
}
walk(ROOT)

for (const file of sources) {
  const text = readFileSync(file, "utf8")
  const shortName = file.split(/[\\/]/).slice(-1)[0]
  expect(!/C:\\\\Users\\\\[A-Za-z0-9._-]+\\\\/.test(text), `${shortName} 无硬编码本机用户路径`, "换机器会失败")
  expect(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(text), `${shortName} 无硬编码 JWT`, "看起来像真的 token")
  for (const provider of Object.values(providers)) {
    const display = provider.name
    if (display && display.length >= 3) {
      expect(!text.includes(display), `${shortName} 不写死渠道名「${display}」`, "渠道名只能在清单")
    }
    if (provider.website) expect(!text.includes(provider.website), `${shortName} 不写死官网`, "官网只能在清单")
  }
}

const indexPath = join(ROOT, "index.mjs")
if (existsSync(indexPath)) {
  const indexText = readFileSync(indexPath, "utf8")
  expect(!/FALLBACK_MODELS/.test(indexText), "index.mjs 没有手写模型回退表", "失败要明确报错，不伪造目录")
}

const qrPath = join(ROOT, "src", "vendor", "qrcode.js")
const loginPath = join(ROOT, "src", "login-page.mjs")
if (existsSync(loginPath)) {
  const loginText = readFileSync(loginPath, "utf8")
  expect(!existsSync(qrPath) || loginText.includes("vendor/qrcode.js"), "vendor/qrcode.js 被登录页引用", "否则是死文件")
}

const endpointsPath = join(ROOT, "docs", "reverse", "kbot", "endpoints.json")
const capturePath = join(ROOT, "docs", "reverse", "kbot", "captures", "models.json")
if (existsSync(endpointsPath) && existsSync(capturePath)) {
  const endpoints = JSON.parse(readFileSync(endpointsPath, "utf8"))
  const capture = JSON.parse(readFileSync(capturePath, "utf8"))
  const { normalizeCatalog, HIDDEN_MODELS, capabilitiesOfModel } = await import(pathToFileURL(join(ROOT, "src", "models.mjs")).href)
  const entries = normalizeCatalog(capture.data.models)
  const catalog = endpoints.catalog ?? {}
  expect(entries.length === catalog.uniqueTotal, "目录条数与逆向文档总数一致", `插件 ${entries.length}，文档 ${catalog.uniqueTotal}`)
  expect(
    JSON.stringify(entries.map((item) => item.id).sort()) === JSON.stringify([...(catalog.ids ?? [])].sort()),
    "目录 id 与逆向文档一致",
    "漏模型或多了模型",
  )
  const vision = entries.filter((item) => item.capabilities.input.image === true).map((item) => item.id).sort()
  expect(
    JSON.stringify(vision) === JSON.stringify([...(catalog.visionIds ?? [])].sort()),
    "视觉能力与实测记录一致",
    `插件 ${vision.join(",")}`,
  )
  const toolcall = entries.filter((item) => item.capabilities.toolcall === true).map((item) => item.id).sort()
  expect(
    JSON.stringify(toolcall) === JSON.stringify([...(catalog.toolcallIds ?? [])].sort()),
    "工具调用能力与实测记录一致",
    `插件 ${toolcall.join(",")}`,
  )
  const hiddenIds = HIDDEN_MODELS.map((row) => row.model).sort()
  expect(
    JSON.stringify(hiddenIds) === JSON.stringify([...(catalog.hiddenIds ?? [])].sort()),
    "目录外模型名单与逆向文档一致",
    `插件 ${hiddenIds.join(",")}`,
  )
  const hiddenVision = HIDDEN_MODELS.filter((row) => capabilitiesOfModel(row.model).vision).map((row) => row.model).sort()
  expect(
    JSON.stringify(hiddenVision) === JSON.stringify([...(catalog.hiddenVisionIds ?? [])].sort()),
    "目录外模型视觉与实测记录一致",
    `插件 ${hiddenVision.join(",")}`,
  )
  const hiddenToolcall = HIDDEN_MODELS.filter((row) => capabilitiesOfModel(row.model).toolcall).map((row) => row.model).sort()
  expect(
    JSON.stringify(hiddenToolcall) === JSON.stringify([...(catalog.hiddenToolcallIds ?? [])].sort()),
    "目录外模型工具调用与实测记录一致",
    `插件 ${hiddenToolcall.join(",")}`,
  )
  const { catalogEntryOf, availableEntries, servedModelFor } = await import(pathToFileURL(join(ROOT, "src", "models.mjs")).href)
  const unmeasured = catalogEntryOf("unmeasured-model", [{ model: "unmeasured-model", name: "Unmeasured" }])
  expect(unmeasured.capabilities.toolcall === false, "未实测模型不声明工具调用", "新模型要实测后再开")
  expect(
    entries.every((item) => (item.limit?.context ?? 0) <= 1_000_000),
    "上下文显示值不超过 1,000,000",
    "≥1M 统一写 1,000,000，避免前端显示 1.0M",
  )
  expect(
    entries.filter((item) => item.limit?.context >= 1_000_000).every((item) => item.limit.context === 1_000_000),
    "≥1M 上下文统一写 1,000,000",
    "前端 ctxShort 只在整百万时显示 1M",
  )
  const subMillion = entries.filter((item) => item.limit?.context > 0 && item.limit.context < 1_000_000)
  expect(
    subMillion.every((item) => item.tag === `${Math.round(item.limit.context / 1000)}K`),
    "不足 1M 的模型写对应 K tag",
    subMillion.map((item) => `${item.id}:${item.tag}`).join(","),
  )
  expect(
    entries.every((item) => item.tag === undefined || item.tag.length <= 16),
    "模型 tag 不超过 16 字",
    entries.filter((item) => item.tag && item.tag.length > 16).map((item) => item.id).join(","),
  )
  const idKey = (value) => String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
  expect(
    entries.every((item) => idKey(item.name).includes(idKey(item.id))),
    "显示名包含公开 id 字母数字",
    entries.filter((item) => !idKey(item.name).includes(idKey(item.id))).map((item) => item.id).join(","),
  )
  const filteredEntries = availableEntries(entries.map((item, index) => (index === 0 ? { ...item, disabled: true } : item)))
  expect(filteredEntries.length === entries.length - 1, "可用性过滤剔除 disabled 模型", `剩余 ${filteredEntries.length}`)
  expect(
    availableEntries(entries.map((item) => ({ ...item, disabled: true }))).length === entries.length,
    "可用性过滤为空时回退完整目录",
    "过滤结果不能为空",
  )
  expect(
    availableEntries(entries, { unavailable: entries.map((item) => item.id) }).length === entries.length,
    "不可用名单过滤为空时回退完整目录",
    "过滤结果不能为空",
  )
  const sampleEntry = entries[0]
  expect(
    servedModelFor("raw-upstream-id", { hostModel: `kbot/${sampleEntry.id}`, entryId: sampleEntry.id }) === sampleEntry.id,
    "响应 model 统一回显公开 id",
    "不得透传上游 raw id",
  )
} else {
  expect(false, "逆向产物入库", "缺 docs/reverse/kbot/endpoints.json 或 captures/models.json")
}

const parityPath = join(ROOT, "docs", "parity.md")
expect(existsSync(parityPath), "docs/parity.md 存在", "11 维对齐结论要入库")

const quotaCapturePath = join(ROOT, "docs", "reverse", "kbot", "captures", "quota.json")
if (existsSync(quotaCapturePath)) {
  const { HOST_FREE_PLAN_WORDS, isHostFreePlanName, planOf, quotaWindowsOf } = await import(pathToFileURL(join(ROOT, "src", "quota.mjs")).href)
  const quotaCapture = JSON.parse(readFileSync(quotaCapturePath, "utf8"))
  const planLabel = providers[providerIds[0]]?.subscription?.plans?.[0] ?? ""
  expect(Boolean(planLabel) && !isHostFreePlanName(planLabel), "套餐标签不含宿主免费套餐字样", `plans[0]=${planLabel}`)
  expect(planOf(quotaCapture.data) === planLabel, "上游免费套餐名上报为积分标签", `实际 ${planOf(quotaCapture.data)}`)
  const endpointsPathForPlan = join(ROOT, "docs", "reverse", "kbot", "endpoints.json")
  const quotaDoc = existsSync(endpointsPathForPlan) ? (JSON.parse(readFileSync(endpointsPathForPlan, "utf8")).quota ?? {}) : {}
  expect(
    JSON.stringify(quotaDoc.hostFreePlanWords ?? []) === JSON.stringify([...HOST_FREE_PLAN_WORDS]) && quotaDoc.planReported === planLabel,
    "套餐判定词与上报标签和逆向文档一致",
    `文档 ${JSON.stringify(quotaDoc.hostFreePlanWords ?? [])} / ${quotaDoc.planReported ?? ""}`,
  )
  const WINDOW_KEYS = new Set([
    "name", "used", "amount", "limit", "unit", "display", "resetsAt", "resetSecs",
    "span", "model", "models", "notModels", "family", "pool", "aside", "runsOutAt",
    "runsOut", "outlasts", "credits", "balance", "balanceText", "free", "marker",
  ])
  const windows = quotaWindowsOf(quotaCapture.data)
  expect(windows.length === 2, "额度捕获出 5 小时与 7 天两个窗口", `实际 ${windows.length} 个`)
  expect(
    JSON.stringify(windows.map((window) => window.name)) === JSON.stringify(["5 小时额度", "7 天额度"]),
    "额度窗口只剩 5 小时与 7 天",
    "月度与 7 天共用同一已用量，重复显示",
  )
  expect(new Set(windows.map((window) => window.name)).size === windows.length, "额度窗口名唯一", "同名窗口宿主只显示一个")
  for (const window of windows) {
    for (const key of Object.keys(window)) expect(WINDOW_KEYS.has(key), `额度窗口只用白名单字段：${key}`, "宿主不读自造键")
    const carriesBalance = Object.hasOwn(window, "balance")
    const carriesLimit = Object.hasOwn(window, "limit")
    expect(!(carriesBalance && carriesLimit), `${window.name} 不同时带 balance 与 limit`, "余额窗口不画条")
    if (carriesLimit) {
      expect(window.limit > 0, `${window.name} 画条时总量大于 0`, "0 总量不得画条")
      expect(!Object.hasOwn(window, "display"), `${window.name} 画条不带 display`, "宿主不读带总量窗口的 display")
    }
    if (carriesBalance) expect(typeof window.balanceText === "string" && !window.balanceText.includes(","), `${window.name} balanceText 是纯数字`, "宿主原样显示")
  }
  if (windows.length > 1) {
    for (const window of windows) {
      expect(!Object.hasOwn(window, "pool"), `${window.name} 不带 pool`, "宿主把 pool 当作共用一份额度的模型组，会画组标签")
      expect(!Object.hasOwn(window, "aside"), `${window.name} 不写 aside`, "aside 只给用完不停账号的窗口（8.4 第 9 条）")
    }
  }
} else {
  expect(false, "额度捕获入库", "缺 docs/reverse/kbot/captures/quota.json")
}

const UNTRACKED_ALLOWLIST = new Set(["assets/icon.png"])
try {
  const raw = execFileSync("git", ["ls-files", "--others", "--exclude-standard", "-z"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const untracked = raw.split("\0").filter(Boolean).map((file) => file.replace(/\\/g, "/"))
  const unexpected = untracked.filter((file) => !UNTRACKED_ALLOWLIST.has(file))
  expect(unexpected.length === 0, "无未跟踪文件（白名单：assets/icon.png）", `提交前先 git add：${unexpected.join("、")}`)
} catch {
  checks.push({ label: "git 状态可读（非仓库时跳过）", ok: true })
}

for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.label}`)
console.log(`\n通过 ${checks.filter((c) => c.ok).length} · 失败 ${failures.length}`)
if (failures.length) {
  console.log("\n失败明细：")
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exit(1)
}
