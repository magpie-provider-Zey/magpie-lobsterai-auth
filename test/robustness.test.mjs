import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const robustnessStateDir = mkdtempSync(join(tmpdir(), "lobsterai-robust-"));
process.env.LOBSTERAI_RESTRICTION_FILE = join(robustnessStateDir, "restrictions.json");
process.env.LOBSTERAI_AUDIT_FILE = join(robustnessStateDir, "audit.log");
process.env.LOBSTERAI_REQUEST_MIN_INTERVAL_MS = "0";
process.env.LOBSTERAI_REQUEST_MAX_INTERVAL_MS = "0";
process.on("exit", () => {
  try {
    rmSync(robustnessStateDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup for temporary test files.
  }
});

import { parseCallbackInput } from "../lib/auth.mjs";
import { infoFromServerModel } from "../lib/catalog.mjs";
import { nextLocalMidnight } from "../lib/checkin.mjs";
import { applyClientTrace, authorizedFetch, resolveThinkingLevel } from "../lib/request.mjs";
import { resetGate } from "../lib/gate.mjs";
import { normalizeQuota } from "../lib/usage.mjs";

function fakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function testAuth(extra = {}) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return {
    type: "oauth",
    access: fakeJwt({ yid: "u-robust", exp }),
    refresh: "robust-refresh-1",
    expires: exp * 1000,
    uid: "u-robust",
    ...extra,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("a lone surrogate in the last user message does not break the chat trace headers", () => {
  const headers = applyClientTrace(
    new Headers(),
    JSON.stringify({ messages: [{ role: "user", content: "\ud800 hi" }] }),
  );
  assert.ok(headers.get("traceparent"));
  assert.equal(headers.get("x-lobster-user-message"), "%EF%BF%BD%20hi");
});

test("requested thinking level off falls back to the model default when the model has no off level", () => {
  const thinking = {
    options: [
      { level: "high", openclawLevel: "high" },
      { level: "max", openclawLevel: "xhigh" },
    ],
    defaultLevel: "high",
  };
  assert.equal(resolveThinkingLevel(thinking, "off"), "high");
  assert.equal(resolveThinkingLevel(thinking, "none"), "high");
  assert.equal(resolveThinkingLevel(thinking, "max"), "max");
  const withOff = {
    options: [
      { level: "off", openclawLevel: "off" },
      { level: "high", openclawLevel: "high" },
    ],
    defaultLevel: "high",
  };
  assert.equal(resolveThinkingLevel(withOff, "off"), "off");
});

test("an explicit supportsVideo:false from the server clears a remembered video capability", () => {
  const first = infoFromServerModel({ modelId: "robust-video-model", modelName: "Video Probe", supportsVideo: true });
  assert.equal(first.video, true);
  const second = infoFromServerModel({ modelId: "robust-video-model", modelName: "Video Probe", supportsVideo: false });
  assert.equal(second.video, false);
  // Server refresh followed by a later refresh that omits the flag keeps the cleared state.
  assert.equal(infoFromServerModel({ modelId: "robust-video-model", modelName: "Video Probe" }).video, false);
  // kimi-k3 is fixed to video by its own contract and stays true.
  assert.equal(infoFromServerModel({ modelId: "kimi-k3", modelName: "Kimi-K3", supportsVideo: false }).video, true);
});

test("bare pasted input containing an ampersand is rejected as a callback query fragment", () => {
  assert.throws(
    () => parseCallbackInput("foo=1&bar=2", ""),
    /无法识别输入内容/,
  );
  assert.equal(parseCallbackInput("auth-code-only", ""), "auth-code-only");
  assert.equal(parseCallbackInput("?code=abc&state=s1", "s1"), "abc");
});

test("quota date-only and zone-less timestamps are parsed as Beijing time", () => {
  const result = normalizeQuota(
    {
      planName: "免费",
      periodEnd: "2026-12-31",
      subscriptionEndAt: "2026-12-31 23:59:59",
      freeCreditsTotal: 300,
      freeCreditsUsed: 10,
      freeCreditsExpiresAt: "2026-12-04",
    },
    {},
    null,
    { now: Date.parse("2026-12-03T00:00:00Z") },
  );
  assert.equal(result.until, "2026-12-31T15:59:59.000Z");
  assert.equal(result.windows[0].name, "免费体验额度");
  assert.equal(result.windows[0].resetsAt, "2026-12-03T16:00:00.000Z");
});

test("stale date-only quota expiry is recognised as expired regardless of the host time zone", () => {
  const result = normalizeQuota(
    {
      planName: "免费",
      freeCreditsTotal: 300,
      freeCreditsUsed: 300,
      freeCreditsExpiresAt: "2026-12-04",
      freeCreditsExpired: false,
    },
    {},
    null,
    { now: Date.parse("2026-12-04T00:00:00Z") },
  );
  assert.equal(result.windows[0].name, "免费体验额度 · 已过期");
  assert.equal(result.windows[0].aside, true);
  assert.equal(result.windows[0].resetsAt, undefined);
});

test("next check-in midnight resolves the offset in effect at the target moment across DST", () => {
  // 2026-03-08 00:30 EST (UTC-5) is still standard time, but the next midnight
  // (2026-03-09 00:00) falls after the US DST switch and is EDT (UTC-4).
  assert.equal(
    nextLocalMidnight("America/New_York", Date.parse("2026-03-08T05:30:00Z")),
    "2026-03-09T04:00:00.000Z",
  );
  assert.equal(
    nextLocalMidnight("Asia/Shanghai", Date.parse("2026-12-24T05:00:00Z")),
    "2026-12-24T16:00:00.000Z",
  );
});

test("authorizedFetch keeps the same trace id and turn id on the retry after a 401 refresh", async () => {
  resetGate();
  const calls = [];
  const auth = testAuth();
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init, headers: new Headers(init.headers) });
    if (String(url).endsWith("/api/auth/refresh")) {
      return jsonResponse({
        code: 0,
        data: { accessToken: fakeJwt({ yid: "u-robust", exp: Math.floor(Date.now() / 1000) + 7200 }), refreshToken: "robust-refresh-2" },
      });
    }
    if (calls.filter((call) => call.url.includes("/api/proxy/")).length === 1) {
      return jsonResponse({ error: { message: "expired" } }, 401);
    }
    return jsonResponse({ choices: [] });
  };
  const body = JSON.stringify({
    model: "deepseek-flash",
    messages: [{ role: "user", content: "hello" }],
  });
  const response = await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions",
    { method: "POST", headers: { "content-type": "application/json" }, body },
    { getAuth: async () => auth, fetchImpl, client: null },
  );
  assert.equal(response.status, 200);
  const chatCalls = calls.filter((call) => call.url.includes("/api/proxy/"));
  assert.equal(chatCalls.length, 2);
  assert.equal(chatCalls[0].headers.get("traceparent"), chatCalls[1].headers.get("traceparent"));
  assert.equal(chatCalls[0].headers.get("x-lobster-turn-id"), chatCalls[1].headers.get("x-lobster-turn-id"));
  assert.equal(chatCalls[0].headers.get("authorization"), `Bearer ${auth.access}`);
  assert.notEqual(chatCalls[1].headers.get("authorization"), `Bearer ${auth.access}`);
});

test("authorizedFetch does not replay a one-shot streaming body on 401", async () => {
  resetGate();
  const calls = [];
  const auth = testAuth();
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init, headers: new Headers(init.headers) });
    return jsonResponse({ error: { message: "expired" } }, 401);
  };
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"model":"deepseek-flash","messages":[]}'));
      controller.close();
    },
  });
  const response = await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions",
    { method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half" },
    { getAuth: async () => auth, fetchImpl, client: null },
  );
  assert.equal(response.status, 401);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.duplex, "half");
});

test("authorizedFetch drops a stale content-length when it rewrites the request body", async () => {
  resetGate();
  const calls = [];
  const auth = testAuth();
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init, headers: new Headers(init.headers) });
    return jsonResponse({ choices: [] });
  };
  const rawBody = '{ "model": "deepseek-flash", "messages": [ { "role": "user", "content": "hi" } ] }';
  await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions",
    {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(rawBody)) },
      body: rawBody,
    },
    { getAuth: async () => auth, fetchImpl, client: null },
  );
  assert.equal(calls.length, 1);
  assert.notEqual(calls[0].init.body, rawBody);
  assert.equal(calls[0].headers.get("content-length"), null);
});
