import { compactNumber, firstString, toIso } from "./util.mjs";

const CREDIT_UNIT = "credits";

// LobsterAI writes its timestamps without a zone, in Beijing time.
function parseLobsterTime(value) {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const zoned = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? `${text}T00:00:00+08:00`
    : /(Z|[+-]\d{2}:?\d{2})$/.test(text)
      ? text
      : `${text}+08:00`;
  const date = new Date(zoned);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

// Quota timestamps follow the same zone-less Beijing-time convention as credit
// items, so they must not be parsed as the host's local time.
function quotaIso(value) {
  if (typeof value === "string") {
    const date = parseLobsterTime(value);
    if (date) return date.toISOString();
  }
  return toIso(value);
}

function localDay(date) {
  if (!date) return undefined;
  try {
    const text = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
    return text.slice(5);
  } catch {
    return undefined;
  }
}

function localDayKey(date) {
  if (!date) return undefined;
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return undefined;
  }
}

// Plan pools live on /api/user/quota. Every pool with a positive limit is
// kept; expired ones are marked so the card and the panel can say so.
export function readPlanPools(data, nowMs = Date.now()) {
  const source = data && typeof data === "object" ? data : {};
  const candidates = [
    { id: "team", name: "团队额度", limitKey: "limit", usedKey: "used" },
    {
      id: "free",
      name: "免费体验额度",
      limitKey: "freeCreditsTotal",
      usedKey: "freeCreditsUsed",
      expiresKey: "freeCreditsExpiresAt",
      expiredKey: "freeCreditsExpired",
    },
    { id: "monthly", name: "月度额度", limitKey: "monthlyCreditsLimit", usedKey: "monthlyCreditsUsed" },
    { id: "daily", name: "每日额度", limitKey: "dailyCreditsLimit", usedKey: "dailyCreditsUsed" },
    { id: "credits", name: "套餐额度", limitKey: "creditsLimit", usedKey: "creditsUsed" },
  ];
  const pools = [];
  for (const candidate of candidates) {
    const limit = Number(source[candidate.limitKey]);
    if (!Number.isFinite(limit) || limit <= 0) continue;
    const rawUsed = Number(source[candidate.usedKey]);
    const used = Number.isFinite(rawUsed) ? Math.min(Math.max(rawUsed, 0), limit) : 0;
    const expiresAt = candidate.expiresKey ? parseLobsterTime(source[candidate.expiresKey]) : undefined;
    const expired =
      source[candidate.expiredKey] === true ||
      Boolean(expiresAt && expiresAt.getTime() <= nowMs);
    pools.push({
      id: candidate.id,
      name: candidate.name,
      limit,
      used,
      remaining: Math.max(0, limit - used),
      usedPercent: (used / limit) * 100,
      ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
      expired,
    });
  }
  return pools;
}

// Campaign credits (the daily check-in, the new-user gift) live separately:
// /api/user/quota only reports the plan's own pool, while
// /api/user/profile-summary lists every item and the total across them.
export function readCreditItems(profile) {
  const raw = Array.isArray(profile?.creditItems) ? profile.creditItems : [];
  const items = [];
  for (const item of raw) {
    const remaining = Number(item?.creditsRemaining);
    if (!Number.isFinite(remaining) || remaining <= 0) continue;
    const label = firstString(item.label, item.labelEn, item.type, "奖励积分");
    const expires = parseLobsterTime(item.expiresAt);
    items.push({
      label,
      type: firstString(item.type),
      remaining,
      ...(expires ? { expiresAt: expires.toISOString(), expiresMs: expires.getTime() } : {}),
    });
  }
  items.sort(
    (a, b) =>
      (a.expiresMs ?? Number.POSITIVE_INFINITY) - (b.expiresMs ?? Number.POSITIVE_INFINITY) ||
      b.remaining - a.remaining,
  );
  return items;
}

export function readCreditTotal(profile, data, items = readCreditItems(profile)) {
  const profileTotal = Number(profile?.totalCreditsRemaining);
  if (Number.isFinite(profileTotal) && profileTotal >= 0) return profileTotal;
  const dataTotal = Number(data?.creditsRemaining);
  if (Number.isFinite(dataTotal) && dataTotal >= 0) return dataTotal;
  if (items.length > 0) return items.reduce((sum, item) => sum + item.remaining, 0);
  return undefined;
}

function poolWindow(pool, resetsAt, nowMs) {
  const nextReset =
    pool.expiresAt && Date.parse(pool.expiresAt) > nowMs
      ? pool.expiresAt
      : resetsAt;
  const display = `${compactNumber(pool.used)} / ${compactNumber(pool.limit)} ${CREDIT_UNIT}`;
  if (pool.expired) {
    return {
      name: `${pool.name} · 已过期`,
      aside: true,
      display,
      unit: CREDIT_UNIT,
      ...(nextReset ? { resetsAt: nextReset } : {}),
    };
  }
  return {
    name: pool.name,
    used: pool.usedPercent,
    amount: pool.used,
    limit: pool.limit,
    unit: CREDIT_UNIT,
    display,
    ...(nextReset ? { resetsAt: nextReset } : {}),
  };
}

// The card used to draw one wallet row per credit item (18 of them, all
// text). Merge them into a single balance window plus compact details:
// the plan pool keeps its measured bar, the credit items become a summary
// and the nearest expiries.
function creditWindows(items, poolWindows, total, nowMs) {
  const windows = [];
  const earliest = items.find((item) => item.expiresMs && item.expiresMs > nowMs);
  // A wallet has no limit (Of): the host takes any runsOut on it as the whole
  // balance lapsing at runsOutAt. Only carry it when every remaining credit
  // goes at that same moment; partial lapse stays visible in the detail rows.
  let runsOutAt;
  let runsOut;
  if (earliest && Number.isFinite(total)) {
    const lapsing = items
      .filter((item) => item.expiresMs === earliest.expiresMs)
      .reduce((sum, item) => sum + item.remaining, 0);
    if (lapsing + 1e-9 >= total) {
      runsOutAt = earliest.expiresAt;
      runsOut = lapsing;
    }
  }
  windows.push({
    name: "积分余额",
    balance: total,
    unit: CREDIT_UNIT,
    ...(runsOutAt ? { runsOutAt, runsOut } : {}),
  });
  windows.push(...poolWindows);

  const detail = [`${items.length} 笔奖励`, `合计 ${compactNumber(total)}`];
  if (earliest) detail.push(`最近 ${localDay(new Date(earliest.expiresMs))} 到期`);
  windows.push({ name: "奖励明细", aside: true, display: detail.join(" · ") });

  const byDay = new Map();
  for (const item of items) {
    if (!item.expiresMs) continue;
    const key = localDayKey(new Date(item.expiresMs));
    if (!key) continue;
    const entry = byDay.get(key);
    if (entry) {
      entry.remaining += item.remaining;
    } else {
      byDay.set(key, {
        day: key.slice(5),
        remaining: item.remaining,
        ms: item.expiresMs,
      });
    }
  }
  const days = [...byDay.values()].sort((a, b) => a.ms - b.ms);
  if (days.length > 0) {
    const near = days.slice(0, 3).map((day) => `${day.day} ${compactNumber(day.remaining)}`);
    windows.push({ name: "最近到期", aside: true, display: near.join(" · ") });
  }
  return windows;
}

export function normalizeQuota(raw, auth = {}, profile = null, options = {}) {
  const nowMs = Number.isFinite(options.now) ? options.now : Date.now();
  const data = raw && typeof raw === "object" ? raw : {};
  const resetsAt = quotaIso(
    data.periodEndExclusive ??
      data.periodEnd ??
      data.nextResetAt ??
      data.resetAt ??
      data.expireAt,
  );
  const until = quotaIso(
    data.subscriptionEndAt ??
      data.subscriptionExpireAt ??
      data.periodEndExclusive ??
      data.expireAt,
  );
  const pools = readPlanPools(data, nowMs);
  const poolWindows = pools
    .map((pool) => poolWindow(pool, resetsAt, nowMs))
    .filter(Boolean);
  const items = readCreditItems(profile);
  const remaining = readCreditTotal(profile, data, items);

  const windows =
    items.length > 0
      ? creditWindows(items, poolWindows, remaining, nowMs)
      : poolWindows;

  const firstPool = pools[0];
  const fallbackRemaining =
    remaining !== undefined
      ? remaining
      : firstPool
        ? Math.max(0, firstPool.limit - firstPool.used)
        : undefined;

  const plan = firstString(
    data.planName,
    data.plan,
    data.subscriptionStatus === "enterprise"
      ? "Team"
      : data.subscriptionStatus === "active"
        ? "Standard"
        : "Free",
  );

  return {
    plan,
    user: firstString(data.userName, data.user, auth.email, auth.accountId),
    until,
    windows,
    ...(fallbackRemaining !== undefined
      ? { balance: `${compactNumber(fallbackRemaining)} ${CREDIT_UNIT}` }
      : {}),
    signIn: "kept",
  };
}

export function isExpiredCode(code) {
  const value = Number(code);
  return value === 40100 || value === 40101;
}
