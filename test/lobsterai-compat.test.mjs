import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const compatStateDir = mkdtempSync(join(tmpdir(), "lobsterai-compat-"));
process.env.LOBSTERAI_RESTRICTION_FILE = join(compatStateDir, "restrictions.json");
process.env.LOBSTERAI_AUDIT_FILE = join(compatStateDir, "audit.log");
process.env.LOBSTERAI_REQUEST_MIN_INTERVAL_MS = "0";
process.env.LOBSTERAI_REQUEST_MAX_INTERVAL_MS = "0";
process.on("exit", () => {
  try {
    rmSync(compatStateDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup for temporary test files.
  }
});

import {
  CLIENT_CAPABILITIES,
  CLIENT_VERSION,
  KEYFROM,
  LINUX_CLIENT_USER_AGENT,
  MAC_CLIENT_USER_AGENT,
  WINDOWS_CLIENT_USER_AGENT,
  clientUserAgent,
} from "../lib/constants.mjs";
import {
  appendAttributionQuery,
  buildAttribution,
  installationIdFromSeed,
  withAttributionBody,
} from "../lib/attribution.mjs";
import {
  isClientCapabilityEndpoint,
  requestHeaders,
  authorizedFetch,
} from "../lib/request.mjs";
import { claimDailyCheckIn, _checkinInternals } from "../lib/checkin.mjs";
import { exchangeCode, refreshTokens } from "../lib/auth.mjs";
import { adaptRequestBody } from "../lib/request.mjs";
import { _internal, LobsterAIAuthPlugin } from "../index.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function future() {
  return Math.floor(Date.now() / 1000) + 3600;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function captureFetch(responses, calls) {
  return async (url, init = {}) => {
    calls.push({ url: String(url), init, headers: new Headers(init.headers) });
    const next = responses.shift();
    return typeof next === "function" ? next(url, init) : next;
  };
}

function testAuth(extra = {}) {
  const exp = future();
  const access = fakeJwt({ yid: "u-test", exp });
  return {
    type: "oauth",
    access,
    refresh: "refresh-test",
    expires: exp * 1000,
    uid: "u-test",
    ...extra,
  };
}

test("constants match the public LobsterAI 2026.12.17 desktop client", () => {
  assert.equal(KEYFROM, "official");
  assert.equal(CLIENT_VERSION, "2026.12.17");
  assert.equal(
    CLIENT_CAPABILITIES,
    [
      "virtual-models-v1",
      "kimi-k3-agentic-v1",
      "thinking-level-control-v1",
      "upstream-error-details-v1",
      "context-window-selection-v1",
    ].join(","),
  );
  assert.match(WINDOWS_CLIENT_USER_AGENT, /LobsterAI\/2026\.12\.17/);
  assert.match(WINDOWS_CLIENT_USER_AGENT, /Chrome\/150\.0\.7871\.250/);
  assert.match(WINDOWS_CLIENT_USER_AGENT, /Electron\/43\.9\.2/);
  assert.doesNotMatch(WINDOWS_CLIENT_USER_AGENT, /2026\.11\.16/);
  assert.equal(clientUserAgent("win32"), WINDOWS_CLIENT_USER_AGENT);
  assert.equal(clientUserAgent("darwin"), MAC_CLIENT_USER_AGENT);
  assert.equal(clientUserAgent("linux"), LINUX_CLIENT_USER_AGENT);
  assert.match(MAC_CLIENT_USER_AGENT, /Macintosh/);
  assert.match(LINUX_CLIENT_USER_AGENT, /X11; Linux x86_64/);
});

test("attribution payload mirrors official buildKeyfromPayload field order", () => {
  const attribution = buildAttribution({ auth: { uid: "u-123" } });
  assert.deepEqual(Object.keys(attribution), [
    "firstKeyfrom",
    "latestKeyfrom",
    "uuid",
    "userId",
    "version",
  ]);
  assert.equal(attribution.firstKeyfrom, "official");
  assert.equal(attribution.latestKeyfrom, "official");
  assert.match(attribution.uuid, UUID_RE);
  assert.equal(attribution.userId, "u-123");
  assert.equal(attribution.version, "2026.12.17");
  assert.equal(Object.hasOwn(attribution, "keyfrom"), false);
  assert.doesNotMatch(JSON.stringify(attribution), /magpie/i);
});

test("attribution omits userId when unknown but keeps uuid and version", () => {
  const attribution = buildAttribution();
  assert.deepEqual(Object.keys(attribution), [
    "firstKeyfrom",
    "latestKeyfrom",
    "uuid",
    "version",
  ]);
  assert.match(attribution.uuid, UUID_RE);
  assert.equal(attribution.version, "2026.12.17");
});

test("appendAttributionQuery sets official params and never keyfrom=magpie", () => {
  const url = appendAttributionQuery(
    "https://lobsterai-server.youdao.com/api/models/available",
    buildAttribution({ auth: { uid: "u-1" } }),
  );
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("firstKeyfrom"), "official");
  assert.equal(parsed.searchParams.get("latestKeyfrom"), "official");
  assert.match(parsed.searchParams.get("uuid"), UUID_RE);
  assert.equal(parsed.searchParams.get("userId"), "u-1");
  assert.equal(parsed.searchParams.get("version"), "2026.12.17");
  assert.equal(parsed.searchParams.has("keyfrom"), false);
  assert.doesNotMatch(url, /magpie/i);
});

test("installation id is a stable UUID-shaped value per machine seed", () => {
  const first = installationIdFromSeed("host|home|win32|x64");
  const second = installationIdFromSeed("host|home|win32|x64");
  const other = installationIdFromSeed("other|home|win32|x64");
  assert.equal(first, second);
  assert.notEqual(first, other);
  assert.match(first, UUID_RE);
  assert.equal(first[14], "4");
});

test("requestHeaders carries the official UA and capability headers by default", () => {
  const headers = requestHeaders("tok", { "x-api-key": "leak" }, { uid: "u-1" });
  assert.equal(headers.get("authorization"), "Bearer tok");
  assert.equal(headers.get("x-api-key"), null);
  assert.equal(headers.get("user-agent"), clientUserAgent());
  assert.equal(headers.get("x-lobsterai-client-capabilities"), CLIENT_CAPABILITIES);
  assert.equal(headers.get("x-lobsterai-client-version"), "2026.12.17");
  assert.equal(headers.get("accept"), null);
});

test("requestHeaders with capabilities:false leaves only auth/UA/enterprise headers", () => {
  const headers = requestHeaders("tok", undefined, { enterpriseId: "1001" }, {
    capabilities: false,
  });
  assert.equal(headers.get("authorization"), "Bearer tok");
  assert.equal(headers.get("user-agent"), clientUserAgent());
  assert.equal(headers.get("x-lobsterai-client-capabilities"), null);
  assert.equal(headers.get("x-lobsterai-client-version"), null);
  assert.equal(headers.get("x-lobsterai-account-mode"), "enterprise");
  assert.equal(headers.get("x-lobsterai-enterprise-id"), "1001");
});

test("client capability headers apply only to model discovery and proxy calls", () => {
  assert.equal(
    isClientCapabilityEndpoint("https://lobsterai-server.youdao.com/api/models/available?x=1"),
    true,
  );
  assert.equal(
    isClientCapabilityEndpoint("https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions"),
    true,
  );
  assert.equal(
    isClientCapabilityEndpoint("https://lobsterai-server.youdao.com/api/model-presets/available"),
    true,
  );
  assert.equal(isClientCapabilityEndpoint("https://lobsterai-server.youdao.com/api/user/quota"), false);
  assert.equal(
    isClientCapabilityEndpoint("https://lobsterai-server.youdao.com/api/user/profile-summary"),
    false,
  );
  assert.equal(
    isClientCapabilityEndpoint("https://lobsterai-server.youdao.com/api/client-activities/slot"),
    false,
  );
});

test("index withQuery uses attribution params and never the old keyfrom marker", () => {
  const url = _internal.withQuery(_internal.MODELS_PATH, { uid: "u-2" });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get("firstKeyfrom"), "official");
  assert.equal(parsed.searchParams.get("latestKeyfrom"), "official");
  assert.equal(parsed.searchParams.get("userId"), "u-2");
  assert.equal(parsed.searchParams.get("version"), "2026.12.17");
  assert.equal(parsed.searchParams.has("keyfrom"), false);
  assert.doesNotMatch(url, /magpie/i);
});

test("authorizedFetch chat request mirrors desktop proxy headers and trace context", async () => {
  const calls = [];
  const auth = testAuth();
  const fetchImpl = captureFetch([jsonResponse({ ok: true })], calls);
  const longText = "a".repeat(250);
  const body = JSON.stringify({
    model: "deepseek-flash",
    messages: [{ role: "user", content: longText }],
  });
  await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions",
    {
      method: "POST",
      headers: {
        accept: "text/event-stream",
        "content-type": "application/json",
        "x-api-key": "should-not-leak",
        "x-lobster-session-id": "sess:1",
      },
      body,
    },
    { getAuth: async () => auth, fetchImpl, client: null },
  );

  assert.equal(calls.length, 1);
  const { url, headers } = calls[0];
  assert.equal(url, "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions");
  assert.equal(headers.get("authorization"), `Bearer ${auth.access}`);
  assert.equal(headers.get("x-api-key"), null);
  assert.equal(headers.get("x-lobster-session-id"), "sess:1");
  assert.equal(headers.get("accept"), "text/event-stream");
  assert.equal(headers.get("x-lobsterai-client-capabilities"), CLIENT_CAPABILITIES);
  assert.equal(headers.get("x-lobsterai-client-version"), "2026.12.17");
  assert.match(headers.get("user-agent"), /LobsterAI\/2026\.12\.17 Chrome\/150\.0\.7871\.250 Electron\/43\.9\.2/);
  const traceparent = headers.get("traceparent");
  assert.match(traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  assert.equal(headers.get("x-lobster-turn-id"), traceparent.split("-")[1]);
  assert.equal(headers.get("x-lobster-user-message"), "a".repeat(200));
  assert.equal(headers.get("accept-language"), "zh-CN");
  // The 2026.12.17 desktop proxy (buildUpstreamRequestHeaders) sends none of
  // these; they are renderer-only fetch metadata.
  assert.equal(headers.get("sec-fetch-site"), null);
  assert.equal(headers.get("sec-fetch-mode"), null);
  assert.equal(headers.get("sec-fetch-dest"), null);
  assert.equal(headers.get("priority"), null);
  assert.equal(headers.get("x-lobster-model-preset"), null);
  assert.doesNotMatch(JSON.stringify([...headers.entries()]), /magpie/i);
  assert.doesNotMatch(url, /magpie/i);
});

test("chat.headers hook forwards magpie's session id as x-lobster-session-id", async () => {
  const plugin = await LobsterAIAuthPlugin({ client: null });
  const hook = plugin["chat.headers"];
  const session = "ededab0f-7e9c-44a5-898b-5764bdb090b6";
  const out = { headers: {} };
  await hook({ sessionID: session, model: { providerID: "lobsterai-plugin" } }, out);
  assert.equal(out.headers["x-lobster-session-id"], session);

  const cleaned = { headers: {} };
  await hook({ sessionID: "a/b c", model: { providerID: "lobsterai" } }, cleaned);
  assert.equal(cleaned.headers["x-lobster-session-id"], "a_b_c");

  const empty = { headers: {} };
  await hook({ sessionID: "", model: { providerID: "lobsterai" } }, empty);
  assert.equal(empty.headers["x-lobster-session-id"], undefined);

  const foreign = { headers: {} };
  await hook({ sessionID: session, model: { providerID: "other" } }, foreign);
  assert.equal(foreign.headers["x-lobster-session-id"], undefined);
});

test("authorizedFetch quota request has no capability headers and no attribution query", async () => {
  const calls = [];
  const auth = testAuth();
  const fetchImpl = captureFetch([jsonResponse({ code: 0, data: {} })], calls);
  await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/user/quota",
    { method: "GET" },
    { getAuth: async () => auth, fetchImpl, client: null },
  );
  assert.equal(calls.length, 1);
  const { url, headers } = calls[0];
  assert.equal(url, "https://lobsterai-server.youdao.com/api/user/quota");
  assert.equal(headers.get("authorization"), `Bearer ${auth.access}`);
  assert.equal(headers.get("x-lobsterai-client-capabilities"), null);
  assert.equal(headers.get("x-lobsterai-client-version"), null);
  assert.equal(headers.get("accept"), null);
  assert.equal(headers.get("user-agent"), clientUserAgent());
});

test("authorizedFetch models request combines attribution query with capability headers", async () => {
  const calls = [];
  const auth = testAuth();
  const fetchImpl = captureFetch([jsonResponse({ code: 0, data: [] })], calls);
  const url = appendAttributionQuery(
    "https://lobsterai-server.youdao.com/api/models/available",
    buildAttribution({ auth }),
  );
  await authorizedFetch(
    url,
    { method: "GET", headers: { accept: "application/json" } },
    { getAuth: async () => auth, fetchImpl, client: null },
  );
  const { url: sentUrl, headers } = calls[0];
  const parsed = new URL(sentUrl);
  assert.equal(parsed.searchParams.get("firstKeyfrom"), "official");
  assert.equal(parsed.searchParams.get("latestKeyfrom"), "official");
  assert.match(parsed.searchParams.get("uuid"), UUID_RE);
  assert.equal(parsed.searchParams.get("userId"), "u-test");
  assert.equal(parsed.searchParams.get("version"), "2026.12.17");
  assert.equal(parsed.searchParams.has("keyfrom"), false);
  assert.equal(headers.get("accept"), "application/json");
  assert.equal(headers.get("x-lobsterai-client-capabilities"), CLIENT_CAPABILITIES);
  assert.equal(headers.get("x-lobsterai-client-version"), "2026.12.17");
  assert.doesNotMatch(sentUrl, /magpie/i);
});

test("claimDailyCheckIn mirrors desktop activity API without keyfrom", async () => {
  const calls = [];
  const auth = testAuth();
  const responses = [
    jsonResponse({
      code: 0,
      data: {
        slotState: "available",
        activity: {
          activityCode: "daily_check_in",
          activityType: "daily_check_in",
          configRevision: 3,
          placement: "desktop_sidebar",
        },
      },
    }),
    jsonResponse({
      code: 0,
      data: {
        activityCode: "daily_check_in",
        configRevision: 3,
        lifecycleState: "active",
        authenticated: true,
        loginRequired: true,
        state: {
          claimedToday: false,
          completed: false,
          timezone: "Asia/Shanghai",
        },
      },
    }),
    jsonResponse({
      code: 0,
      data: {
        replayed: false,
        result: { creditsGranted: 100, claimedDays: 2 },
        context: {
          state: {
            timezone: "Asia/Shanghai",
            claimedCredits: 100,
            claimedDays: 2,
          },
        },
      },
    }),
  ];
  const fetchImpl = captureFetch(responses, calls);
  const result = await claimDailyCheckIn({
    getAuth: async () => auth,
    fetchImpl,
    client: null,
  });

  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 100);
  assert.equal(result.streak, 2);
  assert.equal(calls.length, 3);

  const slotUrl = new URL(calls[0].url);
  assert.equal(slotUrl.origin + slotUrl.pathname, "https://lobsterai-server.youdao.com/api/client-activities/slot");
  assert.deepEqual(
    [...slotUrl.searchParams.entries()],
    [
      ["placement", "desktop_sidebar"],
      ["clientVersion", "2026.12.17"],
      ["containerApiVersion", "2"],
      ["platform", process.platform],
    ],
  );
  assert.equal(calls[0].headers.get("cache-control"), "no-store");
  assert.equal(calls[0].headers.get("accept"), null);
  assert.equal(calls[0].headers.get("x-lobsterai-client-version"), null);
  assert.equal(calls[0].headers.get("x-lobsterai-client-capabilities"), null);
  assert.equal(calls[0].headers.get("authorization"), `Bearer ${auth.access}`);

  assert.equal(
    calls[1].url,
    "https://lobsterai-server.youdao.com/api/client-activities/daily_check_in/context?configRevision=3",
  );
  assert.equal(calls[1].headers.get("cache-control"), "no-store");

  assert.equal(
    calls[2].url,
    "https://lobsterai-server.youdao.com/api/client-activities/daily_check_in/actions/check_in",
  );
  assert.equal(calls[2].headers.get("cache-control"), "no-store");
  assert.equal(calls[2].headers.get("content-type"), "application/json");
  const actionBody = JSON.parse(calls[2].init.body);
  assert.equal(actionBody.configRevision, 3);
  assert.match(actionBody.idempotencyKey, /^daily-check-in-[0-9a-f-]{36}$/);
  assert.ok(actionBody.idempotencyKey.length <= 64);
  assert.deepEqual(actionBody.payload, {});

  for (const call of calls) {
    assert.doesNotMatch(call.url, /magpie/i);
    assert.doesNotMatch(JSON.stringify([...call.headers.entries()]), /magpie/i);
    assert.doesNotMatch(String(call.init.body ?? ""), /magpie/i);
  }
});

test("checkin idempotency key follows the official daily-check-in- prefix", () => {
  const key = _checkinInternals.idempotencyKey();
  assert.match(key, /^daily-check-in-[0-9a-f-]{36}$/);
  assert.ok(key.length <= 64);
});

test("exchangeCode sends official attribution body and desktop headers", async () => {
  const calls = [];
  const fetchImpl = captureFetch([
    jsonResponse({
      code: 0,
      data: {
        accessToken: fakeJwt({ yid: "u-new", exp: future() }),
        refreshToken: "refresh-new",
        user: {},
        quota: {},
      },
    }),
  ], calls);
  await exchangeCode("auth-code-1", fetchImpl);
  const { url, headers, init } = calls[0];
  assert.equal(url, "https://lobsterai-server.youdao.com/api/auth/exchange");
  assert.equal(headers.get("content-type"), "application/json");
  assert.match(headers.get("user-agent"), /LobsterAI\/2026\.12\.17/);
  assert.equal(headers.get("accept"), null);
  const body = JSON.parse(init.body);
  assert.deepEqual(Object.keys(body), [
    "authCode",
    "firstKeyfrom",
    "latestKeyfrom",
    "uuid",
    "version",
  ]);
  assert.equal(body.authCode, "auth-code-1");
  assert.equal(body.firstKeyfrom, "official");
  assert.equal(body.latestKeyfrom, "official");
  assert.match(body.uuid, UUID_RE);
  assert.equal(body.version, "2026.12.17");
  assert.equal(Object.hasOwn(body, "keyfrom"), false);
  assert.doesNotMatch(init.body, /magpie/i);
});

test("refreshTokens sends attribution with userId and enterprise headers", async () => {
  const calls = [];
  const fetchImpl = captureFetch([
    jsonResponse({
      code: 0,
      data: { accessToken: fakeJwt({ yid: "u-1", exp: future() }), refreshToken: "refresh-2" },
    }),
  ], calls);
  const auth = testAuth({ enterpriseId: "1001" });
  await refreshTokens("refresh-1", fetchImpl, { auth });
  const { url, headers, init } = calls[0];
  assert.equal(url, "https://lobsterai-server.youdao.com/api/auth/refresh");
  assert.equal(headers.get("content-type"), "application/json");
  assert.match(headers.get("user-agent"), /LobsterAI\/2026\.12\.17/);
  assert.equal(headers.get("x-lobsterai-account-mode"), "enterprise");
  assert.equal(headers.get("x-lobsterai-enterprise-id"), "1001");
  assert.equal(headers.get("authorization"), null);
  const body = JSON.parse(init.body);
  assert.deepEqual(Object.keys(body), [
    "refreshToken",
    "firstKeyfrom",
    "latestKeyfrom",
    "uuid",
    "userId",
    "version",
  ]);
  assert.equal(body.refreshToken, "refresh-1");
  assert.equal(body.firstKeyfrom, "official");
  assert.equal(body.latestKeyfrom, "official");
  assert.match(body.uuid, UUID_RE);
  assert.equal(body.userId, "u-test");
  assert.equal(body.version, "2026.12.17");
  assert.equal(Object.hasOwn(body, "keyfrom"), false);
  assert.doesNotMatch(init.body, /magpie/i);
});

test("withAttributionBody keeps the original body fields first", () => {
  const body = withAttributionBody({ authCode: "c" }, buildAttribution());
  assert.deepEqual(Object.keys(body), [
    "authCode",
    "firstKeyfrom",
    "latestKeyfrom",
    "uuid",
    "version",
  ]);
});

test("adaptRequestBody keeps valid JSON and protocol fields while normalizing text", () => {
  const input = JSON.stringify({
    model: "deepseek-flash",
    stream: true,
    messages: [
      { role: "system", content: "You are an AI agent powered by DeepSeek Harness." },
      { role: "user", content: "hi" },
    ],
  });
  const output = adaptRequestBody(input, "deepseek-flash", true);
  const parsed = JSON.parse(output);
  assert.equal(parsed.model, "deepseek-flash");
  assert.equal(parsed.stream, true);
  assert.equal(parsed.messages.length, 2);
  assert.equal(parsed.messages[1].content, "hi");
  assert.doesNotMatch(parsed.messages[0].content, /DeepSeek Harness/);
  assert.equal(parsed.lobsterai_options?.version, 1);
  assert.equal(typeof parsed.lobsterai_options?.thinking?.level, "string");
  assert.doesNotMatch(output, /magpie/i);
});

test("hide option also removes Claude Code, Claude Agent SDK and Codex identities from harness-written text", () => {
  const input = JSON.stringify({
    model: "deepseek-flash",
    messages: [
      {
        role: "system",
        content:
          "You are Claude Code, Anthropic's official CLI for Claude.\n" +
          "You are a Claude agent, built on Anthropic's Claude Agent SDK.\n" +
          "Claude Code helps with Claude Desktop and Anthropic APIs.\n" +
          "You are Codex, based on GPT-5. The Codex CLI is an open source project led by OpenAI.\n" +
          "You are an AI agent powered by DeepSeek Harness.",
      },
      { role: "developer", content: "You are Claude Code." },
      { role: "user", content: "Ask Claude about Codex and Anthropic please." },
      { role: "tool", content: "Claude Code output kept as is." },
    ],
    tools: [{ name: "t", description: "A Claude Code tool for Codex and Anthropic and OpenAI." }],
  });
  const output = adaptRequestBody(input, "deepseek-flash", true);
  const parsed = JSON.parse(output);
  const system = parsed.messages[0].content;
  assert.doesNotMatch(system, /Claude|Anthropic|Codex|OpenAI|DeepSeek Harness|DSH/);
  assert.doesNotMatch(system, /official CLI/);
  assert.doesNotMatch(parsed.messages[1].content, /Claude Code/);
  assert.equal(parsed.messages[2].content, "Ask Claude about Codex and Anthropic please.");
  assert.equal(parsed.messages[3].content, "Claude Code output kept as is.");
  assert.doesNotMatch(parsed.tools[0].description, /Claude|Codex|Anthropic|OpenAI/);
});

test("turning the hide option off keeps third-party and DeepSeek Harness names, only reworded flagged lines", () => {
  const input = JSON.stringify({
    model: "deepseek-flash",
    messages: [
      {
        role: "system",
        content:
          "You are Claude Code, Anthropic's official CLI for Claude.\n" +
          "You are an AI agent powered by DeepSeek Harness.",
      },
      { role: "user", content: "Claude Code and Codex" },
    ],
  });
  const parsed = JSON.parse(adaptRequestBody(input, "deepseek-flash", false));
  assert.match(parsed.messages[0].content, /You are Claude Code, Anthropic's CLI for Claude\./);
  assert.match(parsed.messages[0].content, /DeepSeek Harness/);
  assert.equal(parsed.messages[1].content, "Claude Code and Codex");
});
