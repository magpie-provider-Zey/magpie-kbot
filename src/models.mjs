import { BASE_URL, SDK } from "./manifest.mjs"

const PLACEHOLDER_NAMES = new Set(["默认", "default", "Default"])
const VISION_MODEL_IDS = new Set([
  "qwen3.8-flash",
  "qwen3.8-max",
  "deepseek-v4.1-flash-1017",
  "kimi-k2.7-code",
])

const MEASURED_OUTPUT_LIMITS = new Map([["qwen3.8-max", 65536]])
const TOOLCALL_MODEL_IDS = new Set([
  "qwen3.8-flash",
  "qwen3.8-max",
  "deepseek-v4-pro",
  "deepseek-v4.1-flash-1017",
  "glm-5.3",
  "kimi-k2.7-code",
  "MiniMax-M2.5",
])

export const CATALOG_TTL_MS = 300000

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
  const primary = groupRows[0] ?? {}
  const efforts = reasoningEffortsOf(primary)
  const image = VISION_MODEL_IDS.has(id)
  const context = largestContextWindow(primary)
  const declaredOutput = Number(primary.maxTokens) > 0 ? Math.trunc(Number(primary.maxTokens)) : 0
  const measuredOutput = MEASURED_OUTPUT_LIMITS.get(id) ?? declaredOutput
  const output = measuredOutput > 0 ? Math.min(declaredOutput || measuredOutput, measuredOutput) : 0
  const reasoning = primary.deepThinking === true || efforts.length > 0
  const disabled = groupRows.every((item) => item?.show === false)
  const rate = rateOf(primary)
  return {
    id,
    name: displayNameOf(id, groupRows),
    api: { id, url: BASE_URL, npm: SDK },
    status: "active",
    ...(rate > 0 ? { rate } : {}),
    ...(disabled ? { disabled: true, disabledReason: "上游目录 show:false" } : {}),
    modalities: { input: image ? ["text", "image"] : ["text"], output: ["text"] },
    capabilities: {
      temperature: true,
      reasoning,
      toolcall: TOOLCALL_MODEL_IDS.has(id),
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

export function entryForRequest(entries, requested) {
  const text = String(requested ?? "").trim()
  const found = findEntry(entries, text)
  if (found) return found
  if (!text) return null
  const cut = text.lastIndexOf("/")
  return { id: cut >= 0 ? text.slice(cut + 1) : text }
}

export function createCatalogCache({ load, ttlMs = CATALOG_TTL_MS, now = Date.now, limit = 64 } = {}) {
  const cached = new Map()
  const pending = new Map()
  const stats = { hits: 0, misses: 0, failures: 0 }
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
          cached.delete(key)
          cached.set(key, { value, at: now() })
          while (cached.size > limit) cached.delete(cached.keys().next().value)
          return value
        })
        .catch((error) => {
          stats.failures += 1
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
