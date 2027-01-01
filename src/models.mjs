import { BASE_URL, SDK } from "./manifest.mjs"

const PLACEHOLDER_NAMES = new Set(["默认", "default", "Default"])

// Single source of model-family knowledge: capability flags, measured output limits and
// tool_choice quirks all derive from this table. Families, not exact ids: upstream appends
// or drops build dates (e.g. -1017 / -1214 / no suffix).
export const MODEL_FAMILY_RULES = Object.freeze([
  Object.freeze({
    family: "qwen3.8-flash",
    pattern: /^qwen3\.8-flash(?:$|[-_.])/i,
    vision: true,
    toolcall: true,
  }),
  Object.freeze({
    family: "qwen3.8-max",
    pattern: /^qwen3\.8-max(?:$|[-_.])/i,
    vision: true,
    toolcall: true,
    outputLimit: 65536,
  }),
  // Hidden models (live-probed 2026-12-27): qwen3.7-plus / qwen3.7-flash /
  // qwen3p8-27b-browser-agent answer red and blue images; qwen3.7-max rejects
  // image input ("模型暂时无法处理当前内容"). All five hidden models call tools.
  Object.freeze({
    family: "qwen3.7-plus",
    pattern: /^qwen3\.7-plus(?:$|[-_.])/i,
    vision: true,
    toolcall: true,
  }),
  Object.freeze({
    family: "qwen3.7-max",
    pattern: /^qwen3\.7-max(?:$|[-_.])/i,
    vision: false,
    toolcall: true,
  }),
  Object.freeze({
    family: "qwen3.7-flash",
    pattern: /^qwen3\.7-flash(?:$|[-_.])/i,
    vision: true,
    toolcall: true,
  }),
  Object.freeze({
    family: "qwen3p8-27b-browser-agent",
    pattern: /^qwen3p8-27b-browser-agent(?:$|[-_.])/i,
    vision: true,
    toolcall: true,
  }),
  Object.freeze({
    family: "deepseek-v4-pro",
    pattern: /^deepseek-v4-pro(?:$|[-_.])/i,
    vision: false,
    toolcall: true,
  }),
  // deepseek-v4-flash-0731 misreads blue/green images as white/blue (1 of 3 right):
  // keep vision false. Tool calling works with auto / required / object tool_choice.
  Object.freeze({
    family: "deepseek-v4-flash",
    pattern: /^deepseek-v4-flash(?:$|[-_.])/i,
    vision: false,
    toolcall: true,
  }),
  Object.freeze({
    family: "deepseek-v4.1-flash",
    pattern: /^deepseek-v4\.1-flash(?:$|[-_.])/i,
    vision: true,
    toolcall: true,
  }),
  Object.freeze({
    family: "glm-5.3",
    pattern: /^glm-5\.3(?:$|[-_.])/i,
    vision: false,
    toolcall: true,
  }),
  Object.freeze({
    family: "kimi-k2.7-code",
    pattern: /^kimi-k2\.7-code(?:$|[-_.])/i,
    vision: true,
    toolcall: true,
    toolChoice: Object.freeze({ noRequired: true }),
  }),
  Object.freeze({
    family: "minimax-m2.5",
    pattern: /^minimax-m2\.5(?:$|[-_.])/i,
    vision: false,
    toolcall: true,
    toolChoice: Object.freeze({ namedAsRequired: true }),
  }),
])

export const VISION_MODEL_PATTERNS = Object.freeze(
  MODEL_FAMILY_RULES.filter((rule) => rule.vision).map((rule) => rule.pattern),
)
export const TOOLCALL_MODEL_PATTERNS = Object.freeze(
  MODEL_FAMILY_RULES.filter((rule) => rule.toolcall).map((rule) => rule.pattern),
)
export const MEASURED_OUTPUT_LIMITS = Object.freeze(
  MODEL_FAMILY_RULES.filter((rule) => Number.isFinite(rule.outputLimit)).map((rule) => Object.freeze([rule.pattern, rule.outputLimit])),
)
export const TOOL_CHOICE_NO_REQUIRED = Object.freeze(
  MODEL_FAMILY_RULES.filter((rule) => rule.toolChoice?.noRequired).map((rule) => rule.pattern),
)
export const TOOL_CHOICE_NAMED_AS_REQUIRED = Object.freeze(
  MODEL_FAMILY_RULES.filter((rule) => rule.toolChoice?.namedAsRequired).map((rule) => rule.pattern),
)

// Config points for the catalog. Empty by default: unknown ids are passed to upstream and
// names that already resolve are kept unchanged. Add entries here when upstream renames or
// retires a model instead of adding special cases in chat.mjs.
// UNAVAILABLE_MODEL_IDS is also filtered out of provider.models (with a full-catalog fallback).
export const MODEL_ALIASES = Object.freeze({})
export const UNAVAILABLE_MODEL_IDS = Object.freeze([])

// Legacy fallback labels for responses that carry no resolvable public model id.
// Responses always echo the request's public model id, so this table stays empty.
export const ECHO_MODEL_LABELS = Object.freeze({})

export const CATALOG_TTL_MS = 600000
export const CATALOG_STALE_TTL_MS = 300000
// Host contract marker: a catalog returned as fallback (last-good snapshot after a failed
// refresh) carries this symbol so the host knows not to treat it as authoritative.
export const FELL_BACK = Symbol.for("magpie.fellBack")

// Server-confirmed models missing from /harness/models. The first three were reported by
// nircikt/magpie-kbot v1.3.1 probing; qwen3.7-flash and qwen3p8-27b-browser-agent were
// confirmed by local live probing on 2026-12-27 (kimi-k3.2-flash and
// deepseek-v4.1-flash-1214 answer "llm model not found"). Live checks on all five:
// vision (red + blue PNG), tool calling (auto / required / object tool_choice) and
// reasoning_content with enable_thinking:true follow MODEL_FAMILY_RULES above.
// Limits: qwen3.7-* from the Alibaba Cloud model card (1M context, 131072 output);
// deepseek-v4-flash-0731 official 1M (1048576) / 384000. The browser-agent row has no
// published limits, so it stays without a limit block. They are appended to every
// successful catalog fetch (default on). No cost/rate is claimed for them.
export const HIDDEN_MODELS = Object.freeze([
  Object.freeze({ model: "qwen3.7-plus", name: "Qwen3.7-Plus", contextWindow: 1000000, maxTokens: 131072, deepThinking: true }),
  Object.freeze({ model: "qwen3.7-max", name: "Qwen3.7-Max", contextWindow: 1000000, maxTokens: 131072, deepThinking: true }),
  Object.freeze({ model: "qwen3.7-flash", name: "Qwen3.7-Flash", contextWindow: 1000000, maxTokens: 131072, deepThinking: true }),
  Object.freeze({ model: "deepseek-v4-flash-0731", name: "DeepSeek-V4-Flash 0731", contextWindow: 1048576, maxTokens: 384000, deepThinking: true }),
  Object.freeze({ model: "qwen3p8-27b-browser-agent", name: "Qwen3p8-27B Browser Agent", deepThinking: true }),
])

/** Append hidden models absent from the catalog; catalog fields always win. Empty rows stay empty. */
export function mergeHiddenEntries(entries, { hidden = HIDDEN_MODELS, unavailable = UNAVAILABLE_MODEL_IDS } = {}) {
  const list = Array.isArray(entries) ? entries : []
  if (list.length === 0) return list
  const seen = new Set(list.map((entry) => String(entry?.id ?? "").toLowerCase()))
  const extra = hidden
    .filter((row) => !seen.has(String(row.model).toLowerCase()))
    .map((row) => catalogEntryOf(row.model, [{ ...row, show: true }]))
    .filter((entry) => !isUnavailableModel(entry.id, unavailable))
  if (extra.length === 0) return list
  const merged = [...list, ...extra]
  if (list[FELL_BACK]) Object.defineProperty(merged, FELL_BACK, { value: true, enumerable: false, configurable: true })
  if (list.stale) Object.defineProperty(merged, "stale", { value: true, enumerable: false, configurable: true })
  return merged
}

export function modelRuleOf(id) {
  const value = String(id ?? "").trim()
  if (!value) return null
  return MODEL_FAMILY_RULES.find((rule) => rule.pattern.test(value)) ?? null
}

export function capabilitiesOfModel(id) {
  const rule = modelRuleOf(id)
  return {
    vision: rule?.vision === true,
    toolcall: rule?.toolcall === true,
    outputLimit: Number.isFinite(rule?.outputLimit) ? rule.outputLimit : undefined,
    toolChoice: rule?.toolChoice ?? {},
  }
}

export function toolChoicePolicyOf(id) {
  const rule = modelRuleOf(id)
  return {
    noRequired: rule?.toolChoice?.noRequired === true,
    namedAsRequired: rule?.toolChoice?.namedAsRequired === true,
  }
}

function measuredOutputLimit(id) {
  return capabilitiesOfModel(id).outputLimit
}

function largestContextWindow(item) {
  const values = [Number(item?.contextWindow)]
  for (const tier of Array.isArray(item?.contextWindowList) ? item.contextWindowList : []) {
    values.push(Number(tier?.value))
  }
  return values.reduce((largest, value) => (Number.isFinite(value) && value > largest ? Math.trunc(value) : largest), 0)
}

function reasoningEffortsOf(item) {
  const efforts = Array.isArray(item?.reasoningEffortList) ? item.reasoningEffortList : []
  return [...new Set(efforts.map((effort) => String(effort?.value ?? "").trim()).filter(Boolean))]
}

// qwen4-max 上游目录声明了 reasoningEffortList，但实际 API 拒绝任何 reasoning_effort
// （low/high/max 均回 LLM_BAD_REQUEST「模型暂时无法处理当前内容」，2027-01-01 实测）；不带 effort 正常 200。
// 不声明推理挡位，避免客户端/标题生成发 effort 被拒。
const NO_EFFORT_MODEL_IDS = new Set(["qwen4-max"])

function rateOf(item) {
  const parsed = Number.parseFloat(String(item?.coefficient ?? ""))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

const ONE_MILLION = 1_000_000
const MODEL_TAG_MAX = 16

// Same rule as magpie frontend rawId(): letters and numbers only, lower-cased.
export function idKeyOf(value) {
  return String(value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
}

function displayNameOf(id, groupRows) {
  const named = groupRows.find((item) => {
    const name = String(item?.name ?? "").trim()
    return name && !PLACEHOLDER_NAMES.has(name)
  })
  const raw = String(named?.name ?? "").trim()
  if (!raw) return id
  const idKey = idKeyOf(id)
  const rawKey = idKeyOf(raw)
  if (!idKey || rawKey.includes(idKey)) return raw
  // The frontend shows the full id beside a name whose letters/numbers do not
  // cover it. Complete a missing suffix (e.g. a build date like 1017) from the id.
  if (rawKey && idKey.startsWith(rawKey)) {
    const missing = idKey.length - rawKey.length
    const matches = [...id.matchAll(/[\p{L}\p{N}]/gu)]
    if (missing > 0 && matches.length >= missing) {
      const start = matches[matches.length - missing].index
      const suffix = id.slice(start).trim()
      const candidate = suffix ? `${raw} ${suffix}` : raw
      if (idKeyOf(candidate).includes(idKey)) return candidate
    }
  }
  return id
}

function upstreamTagOf(rows) {
  for (const item of rows) {
    const tag = String(item?.tag ?? "").trim()
    if (tag) return tag
  }
  return ""
}

// Magpie only draws its own context badge for >= 1M; below that the plugin has
// to say the window in its model tag (plain number + K, at most 16 characters).
function contextTagOf(context) {
  if (!Number.isFinite(context) || context <= 0 || context >= ONE_MILLION) return ""
  const thousands = Math.round(context / 1_000)
  return thousands > 0 ? `${thousands}K` : ""
}

function clipTag(value) {
  const text = String(value ?? "").trim()
  if (text.length <= MODEL_TAG_MAX) return text
  const limit = MODEL_TAG_MAX - 1
  let clipped = ""
  for (const char of text) {
    if (clipped.length + char.length > limit) break
    clipped += char
  }
  return `${clipped}…`
}

const CONTEXT_TAG_FRAGMENT_PATTERNS = [
  /上下文\s*[·•・|:：-]?\s*\d+(?:\.\d+)?\s*[Kk](?![A-Za-z0-9])/gu,
  /\d+(?:\.\d+)?\s*[Kk]\s*[·•・|]\s*上下文/gu,
  /\b\d+(?:\.\d+)?\s*[Kk]\b/gu,
]

// Strip context K tag fragments already present in an upstream tag (e.g.
// "229K" or "上下文 · 229K") so merging never yields "229K · 229K".
function stripContextTagFragments(value) {
  const source = String(value ?? "")
  let text = source
  let changed = false
  for (const pattern of CONTEXT_TAG_FRAGMENT_PATTERNS) {
    const next = text.replace(pattern, " ")
    if (next !== text) changed = true
    text = next
  }
  if (!changed) return source.trim()
  return text
    .split(/\s*[·•・|]\s*/u)
    .map((part) => part.replace(/\s+/gu, " ").trim())
    .filter(Boolean)
    .join(" · ")
}

function modelTagOf(context, upstreamTag) {
  const original = String(upstreamTag ?? "").trim()
  const contextTag = contextTagOf(context)
  const rest = Number.isFinite(context) && context > 0 ? stripContextTagFragments(original) : original
  if (!contextTag) return clipTag(rest)
  if (!rest) return contextTag
  const spaced = `${contextTag} · ${rest}`
  if (spaced.length <= MODEL_TAG_MAX) return spaced
  const compact = `${contextTag}·${rest}`
  if (compact.length <= MODEL_TAG_MAX) return compact
  return clipTag(compact)
}

export function catalogEntryOf(id, groupRows) {
  const rows = Array.isArray(groupRows) && groupRows.length > 0 ? groupRows : [{}]
  const primary = rows[0]
  const efforts = NO_EFFORT_MODEL_IDS.has(id) ? [] : [...new Set(rows.flatMap((item) => reasoningEffortsOf(item)))]
  const capabilities = capabilitiesOfModel(id)
  const image = capabilities.vision
  const rawContext = rows.reduce((largest, item) => Math.max(largest, largestContextWindow(item)), 0)
  // Frontend ctxShort renders non-multiples of 1M as 1.0M; cap every >=1M window
  // at 1,000,000 so all 1M models show the same 1M badge.
  const context = rawContext >= ONE_MILLION ? ONE_MILLION : rawContext
  const tag = modelTagOf(context, upstreamTagOf(rows))
  const declaredOutput = rows.reduce((largest, item) => {
    const value = Number(item?.maxTokens)
    return Number.isFinite(value) && value > largest ? Math.trunc(value) : largest
  }, 0)
  const measuredOutput = measuredOutputLimit(id) ?? declaredOutput
  const output = measuredOutput > 0 ? Math.min(declaredOutput || measuredOutput, measuredOutput) : 0
  const reasoning = NO_EFFORT_MODEL_IDS.has(id) ? false : (rows.some((item) => item?.deepThinking === true) || efforts.length > 0)
  const disabled = rows.every((item) => item?.show === false)
  const rate = rateOf(primary)
  return {
    id,
    name: displayNameOf(id, rows),
    api: { id, url: BASE_URL, npm: SDK },
    status: "active",
    ...(rate > 0 ? { rate } : {}),
    ...(tag ? { tag } : {}),
    ...(disabled ? { disabled: true, disabledReason: "上游目录 show:false" } : {}),
    modalities: { input: image ? ["text", "image"] : ["text"], output: ["text"] },
    capabilities: {
      temperature: true,
      reasoning,
      toolcall: capabilities.toolcall,
      attachment: image,
      input: { text: true, image, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    ...(efforts.length ? { variants: Object.fromEntries(efforts.map((effort) => [effort, {}])) } : {}),
    ...(context > 0 ? { limit: { context, ...(output > 0 ? { output } : {}) } } : {}),
  }
}

export function normalizeCatalog(rows) {
  const groups = new Map()
  for (const item of Array.isArray(rows) ? rows : []) {
    const id = String(item?.model ?? "").trim()
    if (!id) continue
    const existing = groups.get(id)
    if (existing) existing.push(item)
    else groups.set(id, [item])
  }
  return [...groups.entries()].map(([id, groupRows]) => catalogEntryOf(id, groupRows))
}

export function entriesById(entries) {
  return Object.fromEntries(entries.map((entry) => [entry.id, entry]))
}

export function findEntry(entries, requested) {
  const text = String(requested ?? "").trim()
  if (!text) return null
  const bare = bareModelId(text)
  const lower = bare.toLowerCase()
  const key = idKeyOf(bare)
  return entries.find((entry) => entry.id === text)
    ?? entries.find((entry) => entry.id === bare)
    ?? entries.find((entry) => entry.name === text)
    ?? entries.find((entry) => String(entry.id ?? "").toLowerCase() === lower)
    ?? entries.find((entry) => String(entry.name ?? "").toLowerCase() === text.toLowerCase())
    ?? (key ? entries.find((entry) => idKeyOf(entry.id) === key) ?? entries.find((entry) => idKeyOf(entry.name) === key) : null)
    ?? null
}

function bareModelId(value) {
  const text = String(value ?? "").trim()
  if (!text) return ""
  const cut = text.lastIndexOf("/")
  return cut >= 0 ? text.slice(cut + 1) : text
}

export function resolveModelAlias(id, aliases = MODEL_ALIASES) {
  const text = String(id ?? "").trim()
  if (!text) return ""
  const bare = bareModelId(text)
  if (Object.prototype.hasOwnProperty.call(aliases, bare)) return String(aliases[bare])
  if (Object.prototype.hasOwnProperty.call(aliases, text)) return String(aliases[text])
  return text
}

export function isUnavailableModel(id, unavailable = UNAVAILABLE_MODEL_IDS) {
  const text = String(id ?? "").trim()
  if (!text) return false
  const bare = bareModelId(text)
  return unavailable.some((item) => {
    const value = String(item ?? "").trim()
    return value === text || value === bare || bareModelId(value) === bare
  })
}

// Models listed to the host: drop upstream-hidden rows (show:false) and the
// configured unavailable ids. Never return an empty list: fall back to the raw catalog.
export function availableEntries(entries, { unavailable = UNAVAILABLE_MODEL_IDS } = {}) {
  const list = Array.isArray(entries) ? entries : []
  const filtered = list.filter((entry) => entry && entry.disabled !== true && !isUnavailableModel(entry.id, unavailable))
  return filtered.length > 0 ? filtered : list
}

export function entryForRequest(entries, requested, { aliases = MODEL_ALIASES } = {}) {
  const text = String(requested ?? "").trim()
  if (!text) return null
  const resolved = resolveModelAlias(text, aliases)
  const found = findEntry(entries, text) ?? (resolved !== text ? findEntry(entries, resolved) : null)
  if (found) return found
  const id = bareModelId(resolved)
  return { id }
}

export function modelKeyOf(value) {
  return bareModelId(value).trim().toLowerCase()
}

export function publicModelIdOf(value, { aliases = MODEL_ALIASES } = {}) {
  const text = String(value ?? "").trim()
  if (!text) return ""
  const resolved = resolveModelAlias(text, aliases)
  return bareModelId(resolved).trim()
}

function echoKeysOf(value) {
  const text = String(value ?? "").trim()
  if (!text) return []
  const bare = bareModelId(text)
  return [...new Set([text.toLowerCase(), bare.toLowerCase(), idKeyOf(text), idKeyOf(bare)])].filter(Boolean)
}

export function isRequestEcho(upstreamModel, { hostModel = "", entryId = "", echoLabels = ECHO_MODEL_LABELS, aliases = MODEL_ALIASES } = {}) {
  const upstream = String(upstreamModel ?? "").trim()
  if (!upstream) return true
  if (Object.prototype.hasOwnProperty.call(echoLabels, upstream)) return true
  const upstreamKeys = echoKeysOf(upstream)
  const candidateKeys = new Set([
    ...echoKeysOf(hostModel),
    ...echoKeysOf(entryId),
    ...echoKeysOf(resolveModelAlias(hostModel, aliases)),
    ...echoKeysOf(resolveModelAlias(entryId, aliases)),
  ])
  return upstreamKeys.some((key) => candidateKeys.has(key))
}

/**
 * Resolve the model value written into the response.
 * Always echo the request's public model id (catalog entry id, prefix stripped);
 * never pass an upstream raw/internal model id through to the host.
 */
export function servedModelFor(upstreamModel, { hostModel = "", entryId = "", echoLabels = ECHO_MODEL_LABELS, aliases = MODEL_ALIASES } = {}) {
  const publicId = publicModelIdOf(entryId, { aliases }) || publicModelIdOf(hostModel, { aliases })
  if (publicId) return publicId
  const upstream = String(upstreamModel ?? "").trim()
  if (upstream && Object.prototype.hasOwnProperty.call(echoLabels, upstream)) {
    const mapped = echoLabels[upstream]
    if (typeof mapped === "string" && mapped) return mapped
  }
  return upstream
}

function markStale(value, at) {
  if (value && (typeof value === "object" || typeof value === "function")) {
    Object.defineProperty(value, "stale", { value: true, enumerable: false, configurable: true, writable: true })
    Object.defineProperty(value, "staleAt", { value: at, enumerable: false, configurable: true, writable: true })
    Object.defineProperty(value, FELL_BACK, { value: true, enumerable: false, configurable: true, writable: true })
  }
  return value
}

function clearStale(value) {
  if (value && (typeof value === "object" || typeof value === "function")) {
    delete value.stale
    delete value.staleAt
    delete value[FELL_BACK]
  }
  return value
}

export function createCatalogCache({
  load,
  ttlMs = CATALOG_TTL_MS,
  staleTtlMs = CATALOG_STALE_TTL_MS,
  now = Date.now,
  limit = 64,
} = {}) {
  const cached = new Map()
  const pending = new Map()
  const stats = { hits: 0, misses: 0, failures: 0, staleHits: 0 }
  return {
    stats,
    async get(key, { force = false } = {}) {
      const cachedEntry = cached.get(key)
      if (!force && cachedEntry && now() - cachedEntry.at < ttlMs) {
        stats.hits += 1
        return cachedEntry.value
      }
      stats.misses += 1
      const inflight = pending.get(key)
      if (inflight) return inflight
      const task = Promise.resolve()
        .then(() => load(key))
        .then((value) => {
          clearStale(value)
          cached.delete(key)
          cached.set(key, { value, at: now() })
          while (cached.size > limit) cached.delete(cached.keys().next().value)
          return value
        })
        .catch((error) => {
          stats.failures += 1
          const existing = cached.get(key)
          if (existing && now() - existing.at <= ttlMs + staleTtlMs) {
            stats.staleHits += 1
            return markStale(existing.value, existing.at)
          }
          cached.delete(key)
          throw error
        })
        .finally(() => {
          if (pending.get(key) === task) pending.delete(key)
        })
      pending.set(key, task)
      return task
    },
  }
}
