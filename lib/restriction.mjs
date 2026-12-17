// LobsterAI account-level restrictions (HTTP 403, business code 40302).
// The server returns data.accountAccess with state/restrictedUntil/serverTime.
// This module only reads that payload and keeps a per-account cooldown so the
// plugin does not keep asking a restricted account's account endpoints.

import { firstString } from "./util.mjs";

export const ACCOUNT_RESTRICTED_CODE = 40302;
export const DEFAULT_RESTRICTION_CACHE_MS = 5 * 60 * 1000;

const restrictions = new Map();

function epochMs(value) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value > 10_000_000_000 ? Math.trunc(value) : Math.trunc(value * 1000);
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value.trim());
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }
  return 0;
}

export function accountRestrictionFromResponse(status, body) {
  if (status !== 403) return null;
  const code = Number(body?.code);
  const access = body?.data?.accountAccess;
  const state = firstString(access?.state);
  const restricted =
    code === ACCOUNT_RESTRICTED_CODE ||
    (state !== "" && /RESTRICT/i.test(state)) ||
    (access && typeof access === "object" && firstString(access.restrictedUntil) !== "");
  if (!restricted) return null;
  const restrictedUntil = epochMs(access?.restrictedUntil);
  const serverTime = epochMs(access?.serverTime);
  const base = serverTime > 0 ? serverTime : Date.now();
  const retryAfterMs =
    restrictedUntil > 0 ? Math.max(0, restrictedUntil - base) : DEFAULT_RESTRICTION_CACHE_MS;
  return {
    code: Number.isFinite(code) ? code : ACCOUNT_RESTRICTED_CODE,
    state,
    restrictedUntil,
    serverTime,
    retryAfterMs,
    message: firstString(
      access?.message,
      body?.message,
      "LobsterAI 账号暂时无法使用相关服务",
    ),
  };
}

export function accountRestrictionReason(restriction) {
  const code = Number.isFinite(restriction?.code)
    ? restriction.code
    : ACCOUNT_RESTRICTED_CODE;
  return `${firstString(restriction?.message, "LobsterAI 账号暂时无法使用相关服务")}（业务码 ${code}）`;
}

function restrictionKey(auth) {
  return firstString(auth?.uid, auth?.accountId);
}

export function activeRestriction(auth, now = Date.now()) {
  const key = restrictionKey(auth);
  if (!key) return null;
  const entry = restrictions.get(key);
  if (!entry) return null;
  if (entry.until <= now) {
    restrictions.delete(key);
    return null;
  }
  return entry;
}

export function rememberRestriction(auth, restriction, now = Date.now()) {
  const key = restrictionKey(auth);
  if (!key || !restriction) return null;
  const ttl =
    Number.isFinite(restriction.retryAfterMs) && restriction.retryAfterMs > 0
      ? restriction.retryAfterMs
      : DEFAULT_RESTRICTION_CACHE_MS;
  const entry = { ...restriction, until: now + ttl };
  restrictions.set(key, entry);
  return entry;
}

export function clearRestriction(auth) {
  const key = restrictionKey(auth);
  if (key) restrictions.delete(key);
}

export function resetRestrictions() {
  restrictions.clear();
}
