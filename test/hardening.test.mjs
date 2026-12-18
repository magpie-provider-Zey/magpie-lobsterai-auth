import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LobsterAIAuthPlugin, _internal } from "../index.mjs";
import { MAX_CONCURRENCY, SERIAL_CONCURRENCY, PARALLEL_CONCURRENCY } from "../lib/constants.mjs";
import { acquireSlot, concurrencyFor, gatedFetch, resetGate } from "../lib/gate.mjs";
import { auditRequest } from "../lib/audit.mjs";
import {
  accountCooldownFromResponse,
  activeRestriction,
  rememberRestriction,
  resetRestrictions,
} from "../lib/restriction.mjs";

const stateDir = mkdtempSync(join(tmpdir(), "lobsterai-hardening-"));
const auditPath = join(stateDir, "audit.log");
process.env.LOBSTERAI_RESTRICTION_FILE = join(stateDir, "restrictions.json");
process.env.LOBSTERAI_AUDIT_FILE = auditPath;
process.env.LOBSTERAI_REQUEST_MIN_INTERVAL_MS = "0";
process.env.LOBSTERAI_REQUEST_MAX_INTERVAL_MS = "0";
process.on("exit", () => {
  try {
    rmSync(stateDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup for temporary test files.
  }
});

function fakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function authForTest(uid = "u-hardening") {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return {
    type: "oauth",
    access: fakeJwt({ yid: uid, exp }),
    refresh: `refresh-${uid}`,
    expires: exp * 1000,
    uid,
  };
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("concurrency switch is declared as a boolean option defaulting to off; host cap drops to 2", async () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.magpie.maxConcurrency, 2);
  assert.equal(MAX_CONCURRENCY, 2);
  assert.equal(SERIAL_CONCURRENCY, 1);
  assert.equal(PARALLEL_CONCURRENCY, 2);
  assert.equal(concurrencyFor(false), 1);
  assert.equal(concurrencyFor(undefined), 1);
  assert.equal(concurrencyFor(true), 2);

  const plugin = await LobsterAIAuthPlugin({ client: null });
  assert.equal(plugin.auth.maxConcurrency, 2);
  const option = plugin.auth.options.find((entry) => entry.key === "allow_parallel");
  assert.ok(option, "allow_parallel option must exist");
  assert.equal(option.default, false);
  assert.equal(option.type, undefined);
  assert.ok(option.labels?.zh);
  assert.ok(option.descriptions?.zh);
});

test("gate serializes by default and allows two in flight when enabled", async () => {
  const auth = authForTest("u-gate-limit");
  resetGate();

  const release1 = await acquireSlot(auth, { limit: 1, minIntervalMs: 0, maxIntervalMs: 0 });
  let secondDone = false;
  const second = acquireSlot(auth, { limit: 1, minIntervalMs: 0, maxIntervalMs: 0 }).then((release) => {
    secondDone = true;
    return release;
  });
  await sleep(20);
  assert.equal(secondDone, false, "second request must wait for the first slot");
  release1();
  const release2 = await second;
  assert.equal(secondDone, true);
  release2();

  resetGate();
  const a = await acquireSlot(auth, { limit: 2, minIntervalMs: 0, maxIntervalMs: 0 });
  const b = await acquireSlot(auth, { limit: 2, minIntervalMs: 0, maxIntervalMs: 0 });
  let thirdDone = false;
  const third = acquireSlot(auth, { limit: 2, minIntervalMs: 0, maxIntervalMs: 0 }).then((release) => {
    thirdDone = true;
    return release;
  });
  await sleep(20);
  assert.equal(thirdDone, false, "third request must wait when limit is 2");
  a();
  const c = await third;
  c();
  b();
  resetGate();
});

test("request starts are spaced by the configured gap", async () => {
  resetGate();
  const auth = authForTest("u-gate-interval");
  const options = { limit: 2, minIntervalMs: 50, maxIntervalMs: 50 };
  const t0 = Date.now();
  const release1 = await acquireSlot(auth, options);
  const release2 = await acquireSlot(auth, options);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 40, `expected spacing near 50ms, got ${elapsed}ms`);
  release1();
  release2();
  resetGate();
});

test("streaming responses hold their slot until the body is cancelled", async () => {
  resetGate();
  const auth = authForTest("u-gate-sse");
  const encoder = new TextEncoder();
  const fetchImpl = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode("data: hello\n\n"));
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  const response = await gatedFetch(auth, { limit: 1 }, fetchImpl, "https://example.test/chat", {});
  let nextDone = false;
  const next = acquireSlot(auth, { limit: 1, minIntervalMs: 0, maxIntervalMs: 0 }).then((release) => {
    nextDone = true;
    return release;
  });
  await sleep(20);
  assert.equal(nextDone, false, "open SSE stream must keep the slot");
  await response.body.cancel();
  const releaseNext = await next;
  releaseNext();
  resetGate();
});

test("non-streaming responses release their slot as soon as headers arrive", async () => {
  resetGate();
  const auth = authForTest("u-gate-json");
  const fetchImpl = async () => jsonResponse({ ok: true });
  await gatedFetch(auth, { limit: 1 }, fetchImpl, "https://example.test/x", {});
  const release = await Promise.race([
    acquireSlot(auth, { limit: 1, minIntervalMs: 0, maxIntervalMs: 0 }),
    sleep(50).then(() => null),
  ]);
  assert.ok(release, "slot should be free after a JSON response");
  release();
  resetGate();
});

test("cooldowns are derived from 402, 403, 429 and 40302 payloads without downgrading", () => {
  resetRestrictions();
  const auth = authForTest("u-cooldown");

  const limited = accountCooldownFromResponse(
    429,
    { code: 0, message: "slow down" },
    new Headers({ "retry-after": "2" }),
  );
  assert.equal(limited.state, "RATE_LIMITED");
  assert.ok(limited.retryAfterMs >= 1500 && limited.retryAfterMs <= 2000);

  const forbidden = accountCooldownFromResponse(403, { code: 999, message: "forbidden" }, new Headers());
  assert.equal(forbidden.state, "FORBIDDEN");
  assert.equal(forbidden.retryAfterMs, 300_000);

  const payment = accountCooldownFromResponse(402, { code: 0, message: "pay" }, new Headers());
  assert.equal(payment.state, "QUOTA_EXHAUSTED");
  assert.equal(payment.retryAfterMs, 60_000);

  const restrictedUntil = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const restricted = accountCooldownFromResponse(
    402,
    { code: 40302, message: "账号暂时无法使用相关服务", data: { accountAccess: { state: "TEMP_RESTRICTED", restrictedUntil } } },
    new Headers(),
  );
  assert.equal(restricted.code, 40302);
  assert.equal(restricted.state, "TEMP_RESTRICTED");

  assert.equal(accountCooldownFromResponse(200, { code: 0, message: "ok" }, new Headers()), null);

  rememberRestriction(auth, restricted);
  const kept = rememberRestriction(auth, limited);
  assert.equal(kept.code, 40302, "a longer 40302 restriction must not be replaced by a short cooldown");
  assert.equal(activeRestriction(auth).code, 40302);
  resetRestrictions();
});

test("usage skips profile when quota fails, records cooldown and stops calling upstream", async () => {
  resetRestrictions();
  _internal.resetRequestState();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    const text = String(url);
    calls.push(text);
    if (text.includes("/api/user/quota")) {
      return jsonResponse({ code: 40302, message: "账号暂时无法使用相关服务" }, 402);
    }
    return jsonResponse({ code: 0, message: "unexpected", data: {} });
  };
  try {
    const plugin = await LobsterAIAuthPlugin({ client: null });
    const auth = authForTest("u-usage-cooldown");
    const first = await plugin.auth.usage(async () => auth);
    assert.equal(calls.length, 1, "profile must not be requested after a quota failure");
    assert.match(first.error, /40302/);

    const second = await plugin.auth.usage(async () => auth);
    assert.equal(calls.length, 1, "a cooling account must not reach upstream again");
    assert.match(second.error, /40302/);
  } finally {
    globalThis.fetch = originalFetch;
    resetRestrictions();
    _internal.resetRequestState();
  }
});

test("usage and models requests are cached and deduplicated per account", async () => {
  resetRestrictions();
  _internal.resetRequestState();
  const originalFetch = globalThis.fetch;
  const calls = [];
  const now = Date.now();
  globalThis.fetch = async (url) => {
    const text = String(url);
    calls.push(text);
    await sleep(10);
    if (text.includes("/api/user/quota")) {
      return jsonResponse({
        code: 0,
        message: "success",
        data: { planName: "免费", freeCreditsTotal: 300, freeCreditsUsed: 10 },
      });
    }
    if (text.includes("/api/user/profile-summary")) {
      return jsonResponse({
        code: 0,
        message: "success",
        data: {
          totalCreditsRemaining: 290,
          creditItems: [
            { label: "每日登录奖励", creditsRemaining: 290, expiresAt: new Date(now + 5 * 86400000).toISOString() },
          ],
        },
      });
    }
    if (text.includes("/api/user/models") || text.includes("/models")) {
      return jsonResponse({
        code: 0,
        message: "success",
        data: [{ modelId: "deepseek-flash", modelName: "DeepSeek Flash", accessible: true }],
      });
    }
    return jsonResponse({ code: 404, message: "not found" }, 404);
  };
  try {
    const plugin = await LobsterAIAuthPlugin({ client: null });
    const auth = authForTest("u-cache-dedupe");
    const [u1, u2] = await Promise.all([
      plugin.auth.usage(async () => auth),
      plugin.auth.usage(async () => auth),
    ]);
    assert.equal(u1.windows?.length > 0, true);
    assert.equal(u2.windows?.length, u1.windows.length);
    assert.equal(calls.filter((url) => url.includes("/api/user/quota")).length, 1);
    assert.equal(calls.filter((url) => url.includes("/api/user/profile-summary")).length, 1);

    const provider = { models: {} };
    const [m1, m2] = await Promise.all([
      plugin.provider.models(provider, { auth }),
      plugin.provider.models(provider, { auth }),
    ]);
    assert.ok(Object.keys(m1).length > 0);
    assert.deepEqual(Object.keys(m2), Object.keys(m1));
    assert.equal(calls.filter((url) => url.includes("/models")).length, 1);

    await plugin.provider.models(provider, { auth });
    assert.equal(calls.filter((url) => url.includes("/models")).length, 1, "cache should serve the second round");
  } finally {
    globalThis.fetch = originalFetch;
    resetRestrictions();
    _internal.resetRequestState();
  }
});

test("audit log keeps only path and status, never query secrets", () => {
  auditRequest({
    url: "https://example.test/audit-probe/quota?token=secret-token-value&userId=12345",
    method: "GET",
    status: 200,
    ms: 12,
  });
  auditRequest({
    url: "https://example.test/audit-probe/completions?api_key=another-secret",
    method: "POST",
    status: 429,
    ms: 30,
    error: "rate limited",
  });
  const entries = readFileSync(auditPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((entry) => entry.path.startsWith("/audit-probe/"));
  assert.equal(entries.length, 2);
  assert.equal(entries[0].path, "/audit-probe/quota");
  assert.equal(entries[0].status, 200);
  assert.equal(entries[1].method, "POST");
  assert.equal(entries[1].status, 429);
  const raw = readFileSync(auditPath, "utf8");
  assert.doesNotMatch(raw, /secret-token-value|another-secret|userId|api_key|12345/);
});
