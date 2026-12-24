import { randomUUID } from "node:crypto";

import { CLIENT_VERSION, SERVER_BASE } from "./constants.mjs";
import { authorizedFetch } from "./request.mjs";
import {
  accountCooldownFromResponse,
  accountRestrictionReason,
  activeRestriction,
  rememberRestriction,
} from "./restriction.mjs";
import { firstString, parseJson } from "./util.mjs";

const SLOT_PATH = "/api/client-activities/slot";
const PLACEMENT = "desktop_sidebar";
// ActivityContainerApiVersion.NativeDailyCheckInV1 in the LobsterAI client.
const CONTAINER_API_VERSION = 2;
const DAILY_CHECK_IN = "daily_check_in";
const CHECK_IN_ACTION = "check_in";
const FALLBACK_TIMEZONE = "Asia/Shanghai";

// ActivityServerErrorCode in the LobsterAI client.
const ERROR_CODE = {
  notActive: 51101,
  loginRequired: 51102,
  alreadyClaimed: 51104,
  revisionMismatch: 51106,
};
const EXPIRED_CODES = new Set([51102, 40100, 40101]);

function currentPlatform() {
  const value = typeof process !== "undefined" ? process.platform : "";
  return firstString(value) || "unknown";
}

function activityUrl(path, params = {}) {
  const url = new URL(`${SERVER_BASE}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function numberOrUndefined(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

// Same shape as the desktop renderer's createIdempotencyKey():
// `daily-check-in-<uuid>`, capped at 64 characters.
function idempotencyKey() {
  let suffix;
  try {
    suffix = randomUUID();
  } catch {
    suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }
  return `daily-check-in-${suffix}`.slice(0, 64);
}

/**
 * The instant the vendor's day turns, as RFC 3339. LobsterAI's activity reports
 * its own timezone; the daily reward is granted per local calendar day.
 */
export function nextLocalMidnight(timezone = FALLBACK_TIMEZONE, now = Date.now()) {
  const zone = firstString(timezone) || FALLBACK_TIMEZONE;
  const date = new Date(now);
  try {
    const dayParts = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(date)
      .filter((part) => part.type !== "literal");
    const parts = Object.fromEntries(dayParts.map((part) => [part.type, part.value]));
    const utcMidnight = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day) + 1,
    );
    if (!Number.isFinite(utcMidnight)) throw new Error("invalid local date");
    // The offset can change between now and the target midnight (DST), so
    // resolve it at the candidate instant and refine once.
    let localMidnight = utcMidnight;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      localMidnight = utcMidnight - zoneOffsetMinutes(new Date(localMidnight), zone) * 60_000;
    }
    return new Date(localMidnight).toISOString();
  } catch {
    // An unknown zone falls through to plain UTC midnight.
  }
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1),
  ).toISOString();
}

function zoneOffsetMinutes(date, zone) {
  const zoneName =
    new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(date)
      .find((part) => part.type === "timeZoneName")?.value ?? "";
  const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(zoneName);
  if (!match) return 0;
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0));
}

function apiData(body, fallback) {
  if (!body || body.code !== 0 || body.data === undefined) {
    const error = new Error(firstString(body?.message, fallback));
    if (body?.code !== undefined) error.code = body.code;
    throw error;
  }
  return body.data;
}

async function authOf(ctx) {
  try {
    return (await ctx?.getAuth?.()) ?? null;
  } catch {
    return null;
  }
}

async function callActivity(ctx, url, init) {
  const response = await authorizedFetch(url, init, ctx);
  const body = parseJson(await response.text());
  const kept = response.headers.get("X-Magpie-Sign-In") === "kept";
  if (!kept && (response.status === 401 || EXPIRED_CODES.has(Number(body?.code)))) {
    throw Object.assign(
      new Error(firstString(body?.message, "LobsterAI 登录已过期，请重新登录")),
      { signIn: "expired" },
    );
  }
  const restriction = accountCooldownFromResponse(response.status, body, response.headers);
  if (restriction) {
    const auth = await authOf(ctx);
    if (auth) rememberRestriction(auth, restriction);
    const error = new Error(accountRestrictionReason(restriction));
    error.code = restriction.code;
    error.status = response.status;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(
      firstString(body?.message, `LobsterAI 签到请求失败（HTTP ${response.status}）`),
    );
    if (body?.code !== undefined) error.code = body.code;
    error.status = response.status;
    throw error;
  }
  return body;
}

function doneOutcome(context) {
  const state = context?.state ?? {};
  const credit = numberOrUndefined(state.claimedCredits ?? state.rewardCredits);
  const streak = numberOrUndefined(state.claimedDays);
  return {
    outcome: "done",
    ...(credit ? { credit } : {}),
    ...(streak ? { streak } : {}),
    message: "今天已经签到过了",
    until: nextLocalMidnight(state.timezone),
  };
}

function claimedOutcome(data, context) {
  if (!data || typeof data !== "object" || (!data.result && !data.context)) {
    throw new Error("LobsterAI 签到响应缺少结果字段");
  }
  const result = data?.result ?? {};
  const state = data?.context?.state ?? context?.state ?? {};
  const credit = numberOrUndefined(result.creditsGranted ?? state.claimedCredits);
  const streak = numberOrUndefined(result.claimedDays ?? state.claimedDays);
  return {
    outcome: "claimed",
    ...(credit ? { credit } : {}),
    ...(streak ? { streak } : {}),
    message: `已签到${credit ? ` +${credit}` : ""}${streak ? ` · 连续 ${streak} 天` : ""}`,
    until: nextLocalMidnight(state.timezone),
  };
}

function statusFromContext(context) {
  const state = context?.state ?? {};
  if (context?.lifecycleState && context.lifecycleState !== "active") {
    return { outcome: "inactive", message: "签到活动不在进行中" };
  }
  if (context?.loginRequired && context?.authenticated === false) {
    throw Object.assign(new Error("LobsterAI 登录已过期，请重新登录"), {
      signIn: "expired",
    });
  }
  if (state.claimedToday || state.completed) return doneOutcome(context);
  return null;
}

async function readContext(ctx, activityCode, configRevision) {
  const body = await callActivity(
    ctx,
    activityUrl(`/api/client-activities/${encodeURIComponent(activityCode)}/context`, {
      configRevision,
    }),
    { method: "GET", headers: { "cache-control": "no-store" } },
  );
  return apiData(body, "LobsterAI 签到状态读取失败");
}

async function submitCheckIn(ctx, activityCode, context, revision) {
  const body = await callActivity(
    ctx,
    activityUrl(
      `/api/client-activities/${encodeURIComponent(activityCode)}/actions/${CHECK_IN_ACTION}`,
    ),
    {
      method: "POST",
      headers: { "cache-control": "no-store", "content-type": "application/json" },
      body: JSON.stringify({
        configRevision: Number(context?.configRevision ?? revision) || 0,
        idempotencyKey: idempotencyKey(),
        payload: {},
      }),
    },
  );
  return apiData(body, "LobsterAI 签到失败");
}

/**
 * Claims LobsterAI's daily check-in reward for the signed-in account.
 * Returns magpie's checkin contract: {outcome, credit?, streak?, message?, until?}.
 */
export async function claimDailyCheckIn(ctx) {
  const restricted = activeRestriction(await authOf(ctx));
  if (restricted) return { outcome: "failed", message: accountRestrictionReason(restricted) };
  const slot = apiData(
    await callActivity(
      ctx,
      activityUrl(SLOT_PATH, {
        placement: PLACEMENT,
        clientVersion: CLIENT_VERSION,
        containerApiVersion: CONTAINER_API_VERSION,
        platform: currentPlatform(),
      }),
      { method: "GET", headers: { "cache-control": "no-store" } },
    ),
    "LobsterAI 签到活动读取失败",
  );

  const activity = slot?.activity;
  if (slot?.slotState !== "available" || !activity) {
    return { outcome: "inactive", message: "今天没有可领取的签到活动" };
  }
  if (activity.activityType && activity.activityType !== DAILY_CHECK_IN) {
    return { outcome: "inactive", message: "当前活动不是每日签到" };
  }
  const activityCode = firstString(activity.activityCode);
  if (!activityCode) {
    return { outcome: "inactive", message: "签到活动缺少 activityCode" };
  }
  const revision = Number(activity.configRevision) || 0;

  const context = await readContext(ctx, activityCode, revision);
  const early = statusFromContext(context);
  if (early) return early;

  try {
    return claimedOutcome(await submitCheckIn(ctx, activityCode, context, revision), context);
  } catch (error) {
    if (error?.code === ERROR_CODE.alreadyClaimed) {
      const latest = await readContext(ctx, activityCode, revision).catch(() => context);
      return doneOutcome(latest);
    }
    if (error?.code === ERROR_CODE.revisionMismatch) {
      const latest = await readContext(ctx, activityCode, revision);
      const again = statusFromContext(latest);
      if (again) return again;
      try {
        return claimedOutcome(await submitCheckIn(ctx, activityCode, latest, revision), latest);
      } catch (retryError) {
        if (retryError?.code === ERROR_CODE.alreadyClaimed) {
          const newest = await readContext(ctx, activityCode, revision).catch(() => latest);
          return doneOutcome(newest);
        }
        throw retryError;
      }
    }
    if (error?.code === ERROR_CODE.notActive) {
      return { outcome: "inactive", message: "签到活动当前不可用" };
    }
    if (error?.code === ERROR_CODE.loginRequired) {
      throw Object.assign(new Error("LobsterAI 登录已过期，请重新登录"), {
        signIn: "expired",
      });
    }
    throw error;
  }
}

export const _checkinInternals = {
  CHECK_IN_ACTION,
  ERROR_CODE,
  PLACEMENT,
  SLOT_PATH,
  activityUrl,
  idempotencyKey,
};
