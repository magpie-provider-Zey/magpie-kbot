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
  Object.freeze({
    family: "deepseek-v4-pro",
    pattern: /^deepseek-v4-pro(?:$|[-_.])/i,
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
export const MODEL_ALIASES = Object.freeze({})
export const UNAVAILABLE_MODEL_IDS = Object.freeze([])

// Known fake upstream model labels that should be rewritten to the requested host model.
// Captures currently show upstream echoing the real model id, so this table stays empty
// until a fake label is observed; unknown values are always passed through.
export const ECHO_MODEL_LABELS = Object.freeze({})

export const CATALOG_TTL_MS = 300000
export const CATALOG_STALE_TTL_MS = 300000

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

function rateOf(item) {
  const parsed = Number.parseFloat(String(item?.coefficient ?? ""))
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

function displayNameOf(id, groupRows) {
  const named = groupRows.find((item) => {
    const name = String(item?.name ?? "").trim()
    return name && !PLACEHOLDER_NAMES.has(name)
  })
  return String(named?.name ?? "").trim() || id
}

export function catalogEntryOf(id, groupRows) {
  const rows = Array.isArray(groupRows) && groupRows.length > 0 ? groupRows : [{}]
  const primary = rows[0]
  const efforts = [...new Set(rows.flatMap((item) => reasoningEffortsOf(item)))]
  const capabilities = capabilitiesOfModel(id)
  const image = capabilities.vision
  const context = rows.reduce((largest, item) => Math.max(largest, largestContextWindow(item)), 0)
  const declaredOutput = rows.reduce((largest, item) => {
    const value = Number(item?.maxTokens)
    return Number.isFinite(value) && value > largest ? Math.trunc(value) : largest
  }, 0)
  const measuredOutput = measuredOutputLimit(id) ?? declaredOutput
  const output = measuredOutput > 0 ? Math.min(declaredOutput || measuredOutput, measuredOutput) : 0
  const reasoning = rows.some((item) => item?.deepThinking === true) || efforts.length > 0
  const disabled = rows.every((item) => item?.show === false)
  const rate = rateOf(primary)
  return {
    id,
    name: displayNameOf(id, rows),
    api: { id, url: BASE_URL, npm: SDK },
    status: "active",
    ...(rate > 0 ? { rate } : {}),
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
  return entries.find((entry) => entry.id === text) ?? entries.find((entry) => entry.name === text) ?? null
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
  return bareModelId(value)
}

export function isRequestEcho(upstreamModel, { hostModel = "", entryId = "", echoLabels = ECHO_MODEL_LABELS } = {}) {
  const upstream = String(upstreamModel ?? "").trim()
  if (!upstream) return true
  const host = String(hostModel ?? "").trim()
  const id = String(entryId ?? "").trim()
  if (host && upstream === host) return true
  if (id && upstream === id) return true
  const upstreamKey = modelKeyOf(upstream)
  if (host && upstreamKey && upstreamKey === modelKeyOf(host)) return true
  if (id && upstreamKey && upstreamKey === modelKeyOf(id)) return true
  return Object.prototype.hasOwnProperty.call(echoLabels, upstream)
}

/**
 * Resolve the model value written into the response.
 * Rewrite only request-equivalent echoes and known fake labels; pass unknown upstream
 * values through unchanged so real model swaps stay visible to the host.
 */
export function servedModelFor(upstreamModel, { hostModel = "", entryId = "", echoLabels = ECHO_MODEL_LABELS } = {}) {
  const host = String(hostModel ?? "").trim()
  const id = String(entryId ?? "").trim()
  const fallback = host || id
  const upstream = String(upstreamModel ?? "").trim()
  if (!upstream) return fallback
  if (Object.prototype.hasOwnProperty.call(echoLabels, upstream)) {
    const mapped = echoLabels[upstream]
    return typeof mapped === "string" && mapped ? mapped : fallback
  }
  if (isRequestEcho(upstream, { hostModel, entryId, echoLabels })) return fallback
  return upstream
}

function markStale(value, at) {
  if (value && (typeof value === "object" || typeof value === "function")) {
    Object.defineProperty(value, "stale", { value: true, enumerable: false, configurable: true, writable: true })
    Object.defineProperty(value, "staleAt", { value: at, enumerable: false, configurable: true, writable: true })
  }
  return value
}

function clearStale(value) {
  if (value && (typeof value === "object" || typeof value === "function")) {
    delete value.stale
    delete value.staleAt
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
