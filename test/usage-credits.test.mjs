import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LobsterAIAuthPlugin } from "../index.mjs";
import { normalizeQuota, readCreditItems } from "../lib/usage.mjs";
import { resetRestrictions } from "../lib/restriction.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const restrictionTestDir = mkdtempSync(join(tmpdir(), "lobsterai-usage-"));
process.env.LOBSTERAI_RESTRICTION_FILE = join(restrictionTestDir, "restrictions.json");
process.env.LOBSTERAI_REQUEST_MIN_INTERVAL_MS = "0";
process.env.LOBSTERAI_REQUEST_MAX_INTERVAL_MS = "0";
process.env.LOBSTERAI_AUDIT_FILE = join(restrictionTestDir, "audit.log");
process.on("exit", () => {
  try {
    rmSync(restrictionTestDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup for temporary test files.
  }
});

function fakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function authForTest(extra = {}) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return {
    type: "oauth",
    access: fakeJwt({ yid: "u-usage-test", exp }),
    refresh: "usage-refresh-secret",
    expires: exp * 1000,
    uid: "u-usage-test",
    ...extra,
  };
}

function isoAfter(now, days) {
  return new Date(now + days * DAY_MS).toISOString();
}

function shanghaiDay(ms) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const pick = {};
  for (const part of parts) pick[part.type] = part.value;
  return `${pick.month}-${pick.day}`;
}

function sampleQuota() {
  return {
    planName: "免费",
    subscriptionStatus: "free",
    freeCreditsTotal: 300,
    freeCreditsUsed: 300,
    freeCreditsRemaining: 0,
    freeCreditsExpiresAt: "2026-12-04",
    freeCreditsExpired: true,
    dailyCreditsUsed: 0,
    hasPaidCredits: true,
  };
}

function sampleProfile(now) {
  const items = [
    {
      label: "每日登录奖励",
      type: "daily_check_in",
      creditsRemaining: 10.4518,
      expiresAt: isoAfter(now, 10),
    },
  ];
  for (let i = 0; i < 17; i += 1) {
    items.push({
      label: "每日登录奖励",
      type: "daily_check_in",
      creditsRemaining: 100,
      expiresAt: isoAfter(now, 11 + i),
    });
  }
  return { totalCreditsRemaining: 1710.4518, creditItems: items };
}

test("package ships no custom page or panel declarations", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  const magpie = pkg.magpie ?? {};
  assert.equal(magpie.page, undefined);
  assert.equal(magpie.panels, undefined);
  assert.equal(pkg.files.includes("panel"), false);
});

test("normalizeQuota merges 18 credit items into a balance window, a plan pool bar and compact details", () => {
  const now = Date.now();
  const profile = sampleProfile(now);
  const result = normalizeQuota(sampleQuota(), { email: "u@example.com" }, profile, { now });
  assert.equal(result.plan, "免费");
  assert.equal(result.balance, "1,710.45 credits");
  assert.equal(result.windows.length, 4);

  const [balance, pool, detail, nearest] = result.windows;
  assert.equal(balance.name, "积分余额");
  assert.equal(balance.balance, 1710.4518);
  assert.equal(balance.unit, "credits");
  assert.equal(balance.runsOut, undefined, "部分到期不写在无 limit 的钱包窗口上");
  assert.equal(balance.runsOutAt, undefined, "部分到期不写在无 limit 的钱包窗口上");

  assert.equal(pool.name, "免费体验额度 · 已过期");
  assert.equal(pool.used, undefined, "an expired pool must not report a used percentage");
  assert.equal(pool.amount, undefined, "an expired pool must not carry amount so the host cannot derive 100%");
  assert.equal(pool.limit, undefined, "an expired pool must not carry limit so the host cannot derive 100%");
  assert.equal(pool.display, "300 / 300 credits");
  assert.equal(pool.unit, "credits");
  assert.equal(pool.aside, true, "an expired pool must stay a note, not drive quota or routing");
  assert.equal(pool.resetsAt, undefined, "an expired pool must not show a future reset");

  assert.equal(detail.name, "奖励明细");
  assert.equal(detail.aside, true);
  assert.match(detail.display, /18 笔奖励/);
  assert.match(detail.display, /合计 1,710\.45/);
  assert.match(detail.display, new RegExp(`最近 ${shanghaiDay(Date.parse(profile.creditItems[0].expiresAt))} 到期`));

  assert.equal(nearest.name, "最近到期");
  assert.equal(nearest.aside, true);
  assert.match(nearest.display, /10\.45/);
  assert.match(nearest.display, /100/);
  assert.equal(nearest.display.split(" · ").length, 3);
  assert.ok(
    result.windows.every((w) => w.balance === undefined || w.name === "积分余额"),
    "credit items must not each become a wallet window",
  );
});

test("normalizeQuota keeps runsOutAt/runsOut on the balance window only when the whole balance lapses at once", () => {
  const now = Date.now();
  const expiresAt = isoAfter(now, 2);
  const profile = {
    totalCreditsRemaining: 50,
    creditItems: [
      { label: "到期奖励 A", creditsRemaining: 30, expiresAt },
      { label: "到期奖励 B", creditsRemaining: 20, expiresAt },
    ],
  };
  const result = normalizeQuota({ planName: "免费" }, {}, profile, { now });
  const [balance] = result.windows;
  assert.equal(balance.name, "积分余额");
  assert.equal(balance.runsOut, 50);
  assert.equal(balance.runsOutAt, expiresAt);
});

test("normalizeQuota falls back to plan pool windows when profile-summary has no credit items", () => {
  const now = Date.now();
  const result = normalizeQuota(sampleQuota(), {}, null, { now });
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].name, "免费体验额度 · 已过期");
  assert.equal(result.windows[0].used, undefined);
  assert.equal(result.windows[0].amount, undefined);
  assert.equal(result.windows[0].limit, undefined);
  assert.equal(result.windows[0].display, "300 / 300 credits");
  assert.equal(result.windows[0].aside, true);
  assert.equal(result.balance, "0 credits");
});

test("normalizeQuota keeps an active pool as the main quota window", () => {
  const now = Date.now();
  const quota = {
    ...sampleQuota(),
    freeCreditsUsed: 40,
    freeCreditsRemaining: 260,
    freeCreditsExpired: false,
    freeCreditsExpiresAt: isoAfter(now, 30),
  };
  const result = normalizeQuota(quota, {}, null, { now });
  assert.equal(result.windows.length, 1);
  assert.equal(result.windows[0].name, "免费体验额度");
  assert.equal(result.windows[0].aside, undefined);
  assert.equal(result.windows[0].used, (40 / 300) * 100);
  assert.equal(result.windows[0].resetsAt, quota.freeCreditsExpiresAt);
});

test("normalizeQuota skips a past run-out time for expired credit items", () => {
  const now = Date.now();
  const profile = {
    totalCreditsRemaining: 50,
    creditItems: [
      { label: "过期奖励", creditsRemaining: 50, expiresAt: isoAfter(now, -2) },
    ],
  };
  const result = normalizeQuota({ planName: "免费" }, {}, profile, { now });
  const [balance, , , nearest] = result.windows;
  assert.equal(balance.balance, 50);
  assert.equal(balance.runsOutAt, undefined);
  assert.equal(nearest, undefined);
});

test("readCreditItems drops empty items and sorts by expiry", () => {
  const now = Date.now();
  const items = readCreditItems({
    creditItems: [
      { label: "later", creditsRemaining: 5, expiresAt: isoAfter(now, 20) },
      { label: "zero", creditsRemaining: 0, expiresAt: isoAfter(now, 1) },
      { label: "soon", creditsRemaining: 7, expiresAt: isoAfter(now, 2) },
      { labelEn: "no expiry", creditsRemaining: 3 },
    ],
  });
  assert.equal(items.length, 3);
  assert.equal(items[0].label, "soon");
  assert.equal(items[1].label, "later");
  assert.equal(items[2].label, "no expiry");
});

test("auth.usage returns the merged credit windows without leaking credentials", async () => {
  resetRestrictions();
  const originalFetch = globalThis.fetch;
  const now = Date.now();
  const profile = sampleProfile(now);
  const calls = [];
  globalThis.fetch = async (url) => {
    const text = String(url);
    calls.push(text);
    if (text.includes("/api/user/quota")) {
      return new Response(JSON.stringify({ code: 0, message: "success", data: sampleQuota() }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (text.includes("/api/user/profile-summary")) {
      return new Response(JSON.stringify({ code: 0, message: "success", data: profile }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ code: 404, message: "not found" }), { status: 404 });
  };
  try {
    const plugin = await LobsterAIAuthPlugin({ client: null });
    const result = await plugin.auth.usage(async () => authForTest());
    assert.equal(calls.length, 2);
    assert.equal(result.windows.length, 4);
    assert.equal(result.windows[0].name, "积分余额");
    assert.equal(result.balance, "1,710.45 credits");
    assert.equal(
      result.windows.filter((w) => !w.aside).every((w) => w.used !== 100),
      true,
      "an expired pool must not leave a non-aside 100% window",
    );
    const text = JSON.stringify(result);
    assert.doesNotMatch(text, /usage-refresh-secret|eyJ/);
  } finally {
    globalThis.fetch = originalFetch;
    resetRestrictions();
  }
});
