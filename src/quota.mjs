import { TRIAL_PLAN } from "./manifest.mjs"

const UNIT = "积分"
const POOL_WINDOWS = [
  ["five_hours", "5 小时额度"],
  ["week", "7 天额度"],
]

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function round2(value) {
  return Math.round(value * 100) / 100
}

function resetFieldsOf(raw, now = Date.now()) {
  const resetAt = numberOrNull(raw?.reset_at)
  if (resetAt === null || resetAt <= 0) return {}
  // Backend reports seconds in some captures; normalise to milliseconds.
  const ms = resetAt < 1e12 ? resetAt * 1000 : resetAt
  const date = new Date(ms)
  if (Number.isNaN(date.getTime()) || ms <= now) return {}
  return { resetsAt: date.toISOString() }
}

function barWindowOf(name, amount, limit, annotations) {
  const used = round2((amount / limit) * 100)
  return {
    name,
    ...annotations,
    unit: UNIT,
    amount: round2(amount),
    limit,
    used,
    ...(used > 0 ? { marker: used } : {}),
  }
}

function balanceWindowOf(name, balance, annotations = {}) {
  const rounded = round2(balance)
  return { name, ...annotations, unit: UNIT, balance: rounded, balanceText: String(rounded) }
}

function textWindowOf(name, display, annotations = {}) {
  return { name, ...annotations, unit: UNIT, display }
}

function poolWindowOf(name, raw, now = Date.now()) {
  if (!raw || typeof raw !== "object") return null
  const limit = numberOrNull(raw.limit)
  const remaining = numberOrNull(raw.remaining)
  const reportedUsed = numberOrNull(raw.used)
  const amount = reportedUsed === null
    ? (limit !== null && remaining !== null ? Math.max(0, limit - remaining) : null)
    : Math.max(0, reportedUsed)
  const annotations = resetFieldsOf(raw, now)
  if (limit > 0) {
    if (amount === null) return textWindowOf(name, "未提供额度数据", annotations)
    return barWindowOf(name, amount, limit, annotations)
  }
  if (limit < 0) return textWindowOf(name, "未设上限")
  if (limit === 0) {
    if (amount !== null && amount > 0) return textWindowOf(name, "已用尽")
    if (remaining !== null && remaining > 0) return balanceWindowOf(name, remaining)
    return textWindowOf(name, "无可用额度")
  }
  if (remaining !== null) return balanceWindowOf(name, remaining)
  if (amount !== null) return null
  return textWindowOf(name, "未提供额度数据")
}

function balanceOnlyWindowOf(data) {
  const balance = numberOrNull(data?.current_credits)
  if (balance === null) return null
  return balanceWindowOf(UNIT, balance)
}

export function quotaWindowsOf(data, now = Date.now()) {
  const built = []
  for (const [key, name] of POOL_WINDOWS) {
    const window = poolWindowOf(name, data?.[key], now)
    if (window) built.push({ key, window })
  }
  if (built.length === 0) {
    const fallback = balanceOnlyWindowOf(data)
    return fallback === null ? [] : [fallback]
  }
  return built.map(({ window }) => window)
}

// Host provider.FreePlan() reads any plan name containing "free", "trial",
// "免费", "试用" or "体验" as a free-plan seat: FreeExpiring / FreeCheapest then
// mark all of that seat's models as costing nothing ("免费 · 不花额度"), while
// every Kbot call draws on the 5-hour / 7-day credit windows. Upstream names
// this credit tier 免费用户 (member_type NORMAL), so planOf reports the credits
// label from the manifest instead and keeps every other member_name as sent.
export const HOST_FREE_PLAN_WORDS = Object.freeze(["free", "trial", "免费", "试用", "体验", "體驗"])

export function isHostFreePlanName(name) {
  const lower = String(name ?? "").toLowerCase()
  return HOST_FREE_PLAN_WORDS.some((word) => lower.includes(word))
}

export function planOf(data) {
  const name = String(data?.member_name ?? "").trim()
  if (!name || isHostFreePlanName(name)) return TRIAL_PLAN
  return name
}
