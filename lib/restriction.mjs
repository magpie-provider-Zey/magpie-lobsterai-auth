// LobsterAI account-level restrictions (HTTP 403, business code 40302).
// The server returns data.accountAccess with state/restrictedUntil/serverTime.
// This module reads that payload and keeps a per-account cooldown so the
// plugin does not keep asking a restricted account's endpoints. The cooldown is
// persisted to disk so a gateway restart, plugin reload, or another magpie
// process cannot forget it and hit the restricted account again.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import {
  FORBIDDEN_COOLDOWN_MS,
  PAYMENT_REQUIRED_COOLDOWN_MS,
  RATE_LIMIT_COOLDOWN_MS,
} from "./constants.mjs";
import { firstString } from "./util.mjs";

export const ACCOUNT_RESTRICTED_CODE = 40302;
// If the server sends 40302 without a usable restore time, fail closed for a
// day instead of retrying every few minutes and risking a permanent ban.
export const DEFAULT_RESTRICTION_CACHE_MS = 24 * 60 * 60 * 1000;

const restrictions = new Map();
const RESTRICTION_FILE_ENV = "LOBSTERAI_RESTRICTION_FILE";

function restrictionFile() {
  const custom = process.env[RESTRICTION_FILE_ENV];
  if (typeof custom === "string" && custom.trim()) return custom.trim();
  return join(homedir(), ".cache", "magpie", "lobsterai-restrictions.json");
}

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

function restrictedUntilFromMessage(message) {
  const match =
    /预计于\s*(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*\(UTC([+-])(\d{2}):(\d{2})\)/.exec(
      String(message ?? ""),
    );
  if (!match) return 0;
  const [, year, month, day, hour, minute, second, sign, offsetHour, offsetMinute] = match;
  const offsetMinutes =
    (sign === "-" ? -1 : 1) * (Number(offsetHour) * 60 + Number(offsetMinute));
  const utc =
    Date.UTC(
      Number(year),
      Number(month) - 1,
      Number(day),
      Number(hour),
      Number(minute),
      Number(second),
    ) -
    offsetMinutes * 60_000;
  return Number.isFinite(utc) && utc > 0 ? utc : 0;
}

export function accountRestrictionFromResponse(status, body) {
  const code = Number(body?.code);
  const access = body?.data?.accountAccess;
  const state = firstString(access?.state);
  const message = firstString(
    access?.message,
    body?.message,
    "LobsterAI 账号暂时无法使用相关服务",
  );
  // 40302 can arrive on 403, but the chat proxy also wraps it as HTTP 402,
  // and some responses carry the same accountAccess payload on other statuses.
  const restricted =
    code === ACCOUNT_RESTRICTED_CODE ||
    (state !== "" && /RESTRICT/i.test(state)) ||
    (access && typeof access === "object" && firstString(access.restrictedUntil) !== "") ||
    (/账号暂时无法使用相关服务|账号已停止提供服务/.test(message) &&
      restrictedUntilFromMessage(message) > 0);
  if (!restricted) return null;
  let restrictedUntil = epochMs(access?.restrictedUntil);
  if (restrictedUntil <= 0) restrictedUntil = restrictedUntilFromMessage(message);
  const serverTime = epochMs(access?.serverTime);
  const base = serverTime > 0 ? serverTime : Date.now();
  const retryAfterMs =
    restrictedUntil > 0
      ? Math.max(60_000, restrictedUntil - base)
      : DEFAULT_RESTRICTION_CACHE_MS;
  return {
    code: Number.isFinite(code) && code > 0 ? code : ACCOUNT_RESTRICTED_CODE,
    state,
    restrictedUntil,
    serverTime,
    retryAfterMs,
    message,
  };
}

function headerGet(headers, name) {
  if (!headers) return "";
  if (typeof headers.get === "function") return firstString(headers.get(name));
  if (typeof headers === "object") {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === name.toLowerCase()) return firstString(value);
    }
  }
  return "";
}

function retryAfterMsFromHeaders(headers, now = Date.now()) {
  const seconds = Number(firstString(headerGet(headers, "retry-after")));
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(Math.max(seconds * 1000, 1000), DEFAULT_RESTRICTION_CACHE_MS);
  }
  const date = Date.parse(firstString(headerGet(headers, "retry-after")));
  if (Number.isFinite(date) && date > now) {
    return Math.min(date - now, DEFAULT_RESTRICTION_CACHE_MS);
  }
  return 0;
}

// Account cooldown for any "stop asking" response: 40302 anywhere (402/403/
// 200...), plus 429, 402 and non-40302 403 with a bounded local cooldown.
export function accountCooldownFromResponse(status, body, headers) {
  const restriction = accountRestrictionFromResponse(status, body);
  if (restriction) return restriction;
  const code = Number(status);
  const now = Date.now();
  const bodyMessage = firstString(body?.message);
  const bodyCode = Number(body?.code);
  let ttl = 0;
  let state = "";
  let message = "";
  if (code === 429) {
    ttl = retryAfterMsFromHeaders(headers, now) || RATE_LIMIT_COOLDOWN_MS;
    state = "RATE_LIMITED";
    message = bodyMessage || "LobsterAI 请求过于频繁，已暂停该账号请求";
  } else if (code === 402) {
    ttl = PAYMENT_REQUIRED_COOLDOWN_MS;
    state = "QUOTA_EXHAUSTED";
    message = bodyMessage || "LobsterAI 额度不足或账号受限，已暂停该账号请求";
  } else if (code === 403) {
    ttl = retryAfterMsFromHeaders(headers, now) || FORBIDDEN_COOLDOWN_MS;
    state = "FORBIDDEN";
    message = bodyMessage || "LobsterAI 拒绝请求（HTTP 403），已暂停该账号请求";
  }
  if (!ttl) return null;
  return {
    code: Number.isFinite(bodyCode) && bodyCode > 0 ? bodyCode : code,
    state,
    restrictedUntil: now + ttl,
    serverTime: now,
    retryAfterMs: ttl,
    message,
  };
}

export function accountRestrictionReason(restriction) {
  const code = Number.isFinite(restriction?.code)
    ? restriction.code
    : ACCOUNT_RESTRICTED_CODE;
  return `${firstString(restriction?.message, "LobsterAI 账号暂时无法使用相关服务")}（业务码 ${code}）`;
}

function restrictionKey(auth) {
  const identity = firstString(auth?.uid, auth?.accountId, auth?.refresh, auth?.access);
  if (!identity) return "";
  return createHash("sha256").update(identity).digest("hex").slice(0, 32);
}

function readPersisted() {
  try {
    const parsed = JSON.parse(readFileSync(restrictionFile(), "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writePersisted(entries) {
  try {
    const file = restrictionFile();
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(entries, null, 2)}\n`);
    renameSync(tmp, file);
  } catch {
    // A persistence failure must not break the in-memory cooldown.
  }
}

export function activeRestriction(auth, now = Date.now()) {
  const key = restrictionKey(auth);
  if (!key) return null;
  let best = null;
  const memory = restrictions.get(key);
  if (memory && Number.isFinite(memory.until) && memory.until > now) {
    best = memory;
  } else if (memory) {
    restrictions.delete(key);
  }
  const saved = readPersisted()[key];
  if (saved && Number.isFinite(saved.until) && saved.until > now) {
    if (!best || saved.until > best.until) {
      best = saved;
      restrictions.set(key, saved);
    }
  }
  return best;
}

export function rememberRestriction(auth, restriction, now = Date.now()) {
  const key = restrictionKey(auth);
  if (!key || !restriction) return null;
  const ttl =
    Number.isFinite(restriction.retryAfterMs) && restriction.retryAfterMs > 0
      ? restriction.retryAfterMs
      : DEFAULT_RESTRICTION_CACHE_MS;
  const current = activeRestriction(auth, now);
  // Never shorten a real 40302 restriction because a later short cooldown
  // (429/403/402) happened while a concurrent request was in flight.
  if (
    current &&
    Number(current.code) === ACCOUNT_RESTRICTED_CODE &&
    current.until > now + ttl
  ) {
    return current;
  }
  const entry = { ...restriction, until: now + ttl };
  restrictions.set(key, entry);
  const persisted = readPersisted();
  for (const [entryKey, entryValue] of Object.entries(persisted)) {
    if (!entryValue || !Number.isFinite(entryValue.until) || entryValue.until <= now) {
      delete persisted[entryKey];
    }
  }
  persisted[key] = entry;
  writePersisted(persisted);
  return entry;
}

export function clearRestriction(auth) {
  const key = restrictionKey(auth);
  if (!key) return;
  restrictions.delete(key);
  const persisted = readPersisted();
  if (Object.prototype.hasOwnProperty.call(persisted, key)) {
    delete persisted[key];
    writePersisted(persisted);
  }
}

export function resetRestrictions({ clearFile = true } = {}) {
  restrictions.clear();
  if (!clearFile) return;
  try {
    rmSync(restrictionFile(), { force: true });
  } catch {
    // Ignore missing/unwritable test state files.
  }
}
