// Points-activity status and the one-off AI-member gift claim.
//
// Status rule: only server-side evidence counts as "done" (an explicit today field, a
// ledger row dated today in Asia/Shanghai, or bill.today_gifted > 0). Without evidence
// the channel is reported "inactive": this provider has no daily check-in endpoint, and
// points are granted monthly. Never invent a credit count from a boolean `true`.
//
// The claim is a write action: it only runs on the user's card-button click and only
// reports what the server answered (status/days/reason).

function beijingDay(ms) {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date(ms))
  } catch {
    return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10)
  }
}

function num(value) {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Next 00:00 in Asia/Shanghai (UTC+8, no DST), epoch ms. */
export function nextBeijingMidnight(now = Date.now()) {
  const shanghai = now + 8 * 3600_000
  return (Math.floor(shanghai / 86_400_000) + 1) * 86_400_000 - 8 * 3600_000
}

const EXPLICIT_CLAIM_KEYS = [
  "today_claimed", "todayCheckedIn", "today_checkin", "daily_claimed",
  "sign_in_today", "checked_in_today", "today_granted", "todaySignIn",
]
const EXCLUDED_ROW_RE = /月度|每月|月赠|monthly|购买|充值|付费|purchase|paid|退款|refund/i
const DAILY_ROW_RE = /签到|每日|登录|赠送|领取|sign.?in|daily|check.?in/i

function rowDayOf(row) {
  const raw = row?.occurredTime ?? row?.occurred_at ?? row?.time ?? row?.createdAt ?? row?.date ?? ""
  if (typeof raw === "number" || /^\d{10,13}$/.test(String(raw))) {
    const value = Number(raw)
    return beijingDay(value < 1e12 ? value * 1000 : value)
  }
  const text = String(raw)
  if (!text) return ""
  const naive = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(text) && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(text)
  const parsed = Date.parse(naive ? `${text.replace(" ", "T")}+08:00` : text)
  return Number.isFinite(parsed) ? beijingDay(parsed) : text
}

/** Today's claim evidence from a usage response, or null. */
export function todayClaimEvidence(data, now = Date.now()) {
  if (!data || typeof data !== "object") return null
  for (const key of EXPLICIT_CLAIM_KEYS) {
    const value = data[key]
    if (value === true || num(value) > 0) {
      // A boolean true proves "claimed", not how many points.
      return { source: `field:${key}`, credit: value === true ? 0 : num(value) }
    }
  }
  const rows = data.transactions ?? data.records ?? data.bills ?? data.flow ?? data.consumptions ?? []
  if (Array.isArray(rows)) {
    const day = beijingDay(now)
    let total = 0
    let hits = 0
    for (const row of rows) {
      if (!row || typeof row !== "object") continue
      if (!rowDayOf(row).startsWith(day)) continue
      const title = String(row.title ?? row.event ?? row.eventName ?? row.name ?? row.reason ?? "")
      if (EXCLUDED_ROW_RE.test(title) || !DAILY_ROW_RE.test(title)) continue
      const rawDelta = row.pointDelta ?? row.points ?? row.amount ?? row.total_amount ?? row.value
      const delta = rawDelta === true ? 0 : num(rawDelta)
      if (delta > 0 || rawDelta === true) {
        total += delta
        hits += 1
      }
    }
    if (hits > 0) return { source: "ledger", credit: total }
  }
  return null
}

function formatGrant(ms) {
  return new Date(ms).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })
}

/**
 * Evaluate the points-activity state from a usage response plus an optional daily bill.
 * Returns { outcome, credit, message, until?, evidence? } with outcome in done|inactive.
 */
export function evaluateActivity(data, now = Date.now(), bill = null) {
  const evidence = todayClaimEvidence(data, now)
  const balance = num(data?.current_credits ?? data?.availablePoints ?? 0)
  if (evidence) {
    return {
      outcome: "done",
      credit: evidence.credit,
      message: evidence.credit > 0
        ? `今日已领取 ${evidence.credit} 积分（服务端凭据：${evidence.source}）`
        : `今日已领取（服务端凭据：${evidence.source}，未报点数）`,
      evidence,
      until: nextBeijingMidnight(now),
    }
  }
  const giftedRaw = bill?.today_gifted ?? bill?.todayGifted ?? 0
  const gifted = giftedRaw === true ? 0 : num(giftedRaw)
  if (giftedRaw === true || gifted > 0) {
    return {
      outcome: "done",
      credit: gifted,
      message: gifted > 0
        ? `今日已自动发放 ${gifted} 积分（账单 today_gifted 凭据）`
        : "今日已自动发放（账单 today_gifted 凭据，未报点数）",
      evidence: { source: "field:bill.today_gifted", credit: gifted },
      until: nextBeijingMidnight(now),
    }
  }
  const grantRaw = num(data?.next_grant_at ?? data?.nextGrantAt ?? 0)
  const grantMs = grantRaw > 0 && grantRaw < 1e11 ? grantRaw * 1000 : grantRaw
  const nextText = grantMs > 0 ? formatGrant(grantMs) : "见官网"
  return {
    outcome: "inactive",
    credit: 0,
    message: `本渠道没有每日签到活动：积分按月自动发放（下次 ${nextText}），当前积分 ${balance}。官网如出现可领活动请手动领取。`,
  }
}

/** auth.checkin hook: read usage (and bill, best effort) and report evidence only. */
export async function checkinStatus(getAuth, { readUsage, readDailyBill } = {}) {
  let credential
  try {
    const auth = await getAuth()
    credential = JSON.parse(String(auth?.key || auth?.access || "{}"))
  } catch {
    return { outcome: "inactive", credit: 0, message: "未登录" }
  }
  if (!credential?.utdId) return { outcome: "inactive", credit: 0, message: "未登录" }
  try {
    const data = await readUsage(credential)
    let bill = null
    try { bill = await readDailyBill(credential) } catch { bill = null }
    return evaluateActivity(data, Date.now(), bill)
  } catch (error) {
    return { outcome: "failed", credit: 0, message: `活动状态暂不可用：${String(error?.message || error)}` }
  }
}

/** Translate a claimMemberGift result into the card message shown to the user. */
export function claimMessageOf(result) {
  const status = String(result?.status ?? "")
  const days = Number(result?.days) || 0
  if (status === "CLAIMED") return days > 0 ? `已领取 AI 会员赠送 ${days} 天` : "领取成功（服务端未报天数）"
  if (status === "ALREADY_CLAIMED") return "该赠送已领取过（服务端：ALREADY_CLAIMED）"
  if (status === "NOT_STARTED") return "活动尚未开始（服务端：NOT_STARTED）"
  if (status === "NOT_ELIGIBLE" || status === "NOT_MEMBER" || status === "NOT_PURCHASED_BEFORE_LAUNCH") {
    return `不符合领取条件（服务端：${status}${result?.reason ? " · " + result.reason : ""}）`
  }
  return `服务端返回未知状态：${status || "(空)"}${result?.reason ? " · " + result.reason : ""}`
}

// One claim per account at a time across plugin copies (the host loads gateway and GUI
// copies separately, so the map lives on globalThis).
const CLAIM_KEY = Symbol.for("magpie.kbot.claim")
function claimInflight() {
  return (globalThis[CLAIM_KEY] ??= new Map())
}

/** auth.action({id: "claim-gift"}): one-off claim, reports the server's answer. */
export async function claimGiftStatus(getAuth, { signal, claimMemberGift } = {}) {
  let credential
  try {
    const auth = await getAuth()
    credential = JSON.parse(String(auth?.key || auth?.access || "{}"))
  } catch {
    return { message: "未登录，请先在插件页登录" }
  }
  if (!credential?.utdId) return { message: "未登录，请先在插件页登录" }
  const key = `${credential.utdId}#${credential.userId ?? ""}`
  const inflight = claimInflight()
  if (inflight.has(key)) {
    const shared = await inflight.get(key)
    if (!shared?.cancelled || signal?.aborted) return shared
  }
  const task = (async () => {
    try {
      const result = await claimMemberGift(credential, { signal })
      return { message: claimMessageOf(result) }
    } catch (error) {
      if (signal?.aborted) return { message: "已取消", cancelled: true }
      return { message: `领取失败：${String(error?.message || error)}` }
    } finally {
      inflight.delete(key)
    }
  })()
  inflight.set(key, task)
  return task
}
