import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LobsterAIAuthPlugin } from "../index.mjs";
import { infoFromServerModel, magpieModel, staticConfigModels } from "../lib/catalog.mjs";
import {
  ACCOUNT_RESTRICTED_CODE,
  accountRestrictionFromResponse,
  accountRestrictionReason,
  activeRestriction,
  rememberRestriction,
  resetRestrictions,
} from "../lib/restriction.mjs";

const restrictionTestDir = mkdtempSync(join(tmpdir(), "lobsterai-restriction-"));
process.env.LOBSTERAI_RESTRICTION_FILE = join(restrictionTestDir, "restrictions.json");
process.env.LOBSTERAI_REQUEST_MIN_INTERVAL_MS = "0";
process.env.LOBSTERAI_REQUEST_MAX_INTERVAL_MS = "0";
process.env.LOBSTERAI_AUDIT_FILE = join(restrictionTestDir, "audit.log");
process.on("exit", () => {
  try {
    rmSync(restrictionTestDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup for the temporary test state file.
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
    access: fakeJwt({ yid: "u-restriction-test", exp }),
    refresh: "refresh-test",
    expires: exp * 1000,
    uid: "u-restriction-test",
    ...extra,
  };
}

function reasonBody(restrictedUntil, serverTime) {
  return {
    code: ACCOUNT_RESTRICTED_CODE,
    message: "账号暂时无法使用相关服务，预计于 2026-12-18 19:30:49 (UTC+08:00) 恢复。",
    data: {
      accountAccess: {
        state: "TEMP_RESTRICTED",
        restrictedUntil,
        serverTime,
        message:
          "账号暂时无法使用相关服务，预计于 2026-12-18 19:30:49 (UTC+08:00) 恢复。请通过有道龙虾官方客户端或官网使用服务，勿通过第三方反向代理或插件转接、共享本账号的服务额度。再次出现异常使用可能导致永久停用。",
        messageEn: "Your account is temporarily restricted until 2026-12-18 19:30:49 (UTC+08:00).",
      },
    },
  };
}

test("static catalog carries verified LobsterAI context windows and <1M tags", () => {
  const models = staticConfigModels();
  const expectedContext = {
    "deepseek-v4.1-flash-1214": 1_000_000,
    "deepseek-v4-pro": 1_000_000,
    "qwen4-max": 400_000,
    "glm-5.4": 400_000,
    "glm-5.3-flashx": 1_000_000,
    "glm-5.3-flash": 1_000_000,
    "glm-5.3": 1_000_000,
    "kimi-k3.1-pro": 1_000_000,
    "kimi-k3.1-pro-highspeed": 1_000_000,
    "kimi-k2.8-preview": 262_144,
    "MiniMax-M4": 400_000,
    "MiniMax-M3.1-Flash": 1_000_000,
    "MiniMax-M3": 1_000_000,
    "doubao-seed-2-1-pro": 256_000,
    "qwen3.8-max": 1_000_000,
    "qwen3.8-flash": 1_000_000,
    "qwen3.8-omni-flash": 1_000_000,
    "deepseek-v4-flash-vision-exp": 400_000,
    "deepseek-v4-flash": 400_000,
    "qwen3.7-max": 1_000_000,
    "qwen3.7-plus": 1_000_000,
    "kimi-k3": 1_000_000,
    "glm-5.2": 1_000_000,
  };
  const expectedTags = {
    "qwen4-max": "400K",
    "glm-5.4": "400K",
    "kimi-k2.8-preview": "262K",
    "MiniMax-M4": "400K",
    "doubao-seed-2-1-pro": "256K",
    "deepseek-v4-flash-vision-exp": "400K",
    "deepseek-v4-flash": "400K",
  };
  for (const [id, context] of Object.entries(expectedContext)) {
    assert.ok(models[id], `missing static model ${id}`);
    assert.equal(models[id].limit.context, context, `${id} context`);
    assert.equal(models[id].limit.output, id === "kimi-k3" ? 1_048_576 : 32_768, `${id} output`);
    assert.equal(models[id].tag, expectedTags[id], `${id} tag`);
  }
  assert.equal(Object.keys(models).length, Object.keys(expectedContext).length);
  assert.equal(
    Object.values(models).some((model) => model.limit.context === 0),
    false,
    "no model should leave context at 0",
  );
  assert.equal(models["glm-5.4"].reasoning, true);
  assert.deepEqual(Object.keys(models["glm-5.4"].variants), ["off", "high", "max"]);
  assert.equal(models["MiniMax-M4"].reasoning, true);
  assert.deepEqual(Object.keys(models["MiniMax-M4"].variants), ["low", "medium", "high", "max"]);
});

test("server model context options pick the authorized ceiling and tags follow the final context", () => {
  const fromOptions = infoFromServerModel({
    modelId: "deepseek-flash",
    modelName: "DeepSeek-V4.1-Flash",
    contextWindow: 400_000,
    contextWindowOptions: [400_000, 600_000, 800_000, 1_000_000],
    maxTokens: 32_768,
  });
  assert.equal(fromOptions.id, "deepseek-v4.1-flash-1214");
  assert.equal(fromOptions.context, 1_000_000);
  const selected = magpieModel(fromOptions, {});
  assert.equal(selected.limit.context, 1_000_000);
  assert.equal("tag" in selected, false);

  const defaultOnly = infoFromServerModel({
    modelId: "deepseek-v4-flash",
    contextWindow: 400_000,
    maxTokens: 32_768,
  });
  const tagged = magpieModel(defaultOnly, {});
  assert.equal(tagged.limit.context, 400_000);
  assert.equal(tagged.tag, "400K");

  const normalized = magpieModel({ ...defaultOnly, context: 1_048_576 }, {});
  assert.equal(normalized.limit.context, 1_000_000);
  assert.equal("tag" in normalized, false);
});

test("account restriction payload is parsed from 40302 on 403, 402 or 200; ordinary 403 is ignored", () => {
  const body = reasonBody("2026-12-18T11:30:49.513Z", "2026-12-17T16:10:31.565407707Z");
  const parsed = accountRestrictionFromResponse(403, body);
  assert.equal(parsed.code, 40302);
  assert.equal(parsed.state, "TEMP_RESTRICTED");
  assert.equal(parsed.restrictedUntil, Date.parse("2026-12-18T11:30:49.513Z"));
  assert.equal(parsed.serverTime, Date.parse("2026-12-17T16:10:31.565407707Z"));
  assert.equal(parsed.retryAfterMs, parsed.restrictedUntil - parsed.serverTime);
  assert.match(accountRestrictionReason(parsed), /40302/);
  assert.match(accountRestrictionReason(parsed), /19:30:49/);

  assert.equal(accountRestrictionFromResponse(402, body)?.code, 40302);
  assert.equal(accountRestrictionFromResponse(200, body)?.code, 40302);
  assert.equal(accountRestrictionFromResponse(403, { code: 999, message: "forbidden" }), null);
  assert.equal(accountRestrictionFromResponse(200, { code: 0, message: "ok" }), null);
  assert.equal(accountRestrictionFromResponse(401, { code: 40100 }), null);
});

test("restriction cache holds for the server-stated window and expires", () => {
  resetRestrictions();
  const auth = authForTest({ uid: "u-cache-test" });
  const body = reasonBody("2026-12-18T11:30:49.513Z", "2026-12-17T16:10:31.565407707Z");
  const restriction = accountRestrictionFromResponse(403, body);
  const startedAt = 1_000_000;
  rememberRestriction(auth, restriction, startedAt);
  assert.ok(activeRestriction(auth, startedAt + restriction.retryAfterMs - 1));
  assert.equal(activeRestriction(auth, startedAt + restriction.retryAfterMs), null);
  resetRestrictions();
});

test("restriction parses the restore time from the message and survives memory reset via disk", () => {
  resetRestrictions();
  const auth = authForTest({ uid: "u-persist-test" });
  const body = reasonBody(undefined, "2026-12-17T16:10:31.565407707Z");
  const restriction = accountRestrictionFromResponse(403, body);
  assert.equal(restriction.restrictedUntil, Date.parse("2026-12-18T11:30:49Z"));
  const startedAt = Date.parse("2026-12-17T16:10:32.000Z");
  rememberRestriction(auth, restriction, startedAt);
  resetRestrictions({ clearFile: false });
  const loaded = activeRestriction(auth, startedAt + 1000);
  assert.equal(loaded?.code, 40302);
  assert.equal(loaded?.restrictedUntil, restriction.restrictedUntil);
  resetRestrictions();
});

test("provider.models turns a 40302 restriction into a clear magpie fallback reason and backs off", async () => {
  resetRestrictions();
  const originalFetch = globalThis.fetch;
  const calls = [];
  const now = Date.now();
  const body = {
    code: 40302,
    message:
      "账号暂时无法使用相关服务，预计于 2026-12-18 19:30:49 (UTC+08:00) 恢复。",
    data: {
      accountAccess: {
        state: "TEMP_RESTRICTED",
        restrictedUntil: new Date(now + 60 * 60 * 1000).toISOString(),
        serverTime: new Date(now).toISOString(),
        message:
          "账号暂时无法使用相关服务，预计于 2026-12-18 19:30:49 (UTC+08:00) 恢复。请通过有道龙虾官方客户端或官网使用服务，勿通过第三方反向代理或插件转接、共享本账号的服务额度。再次出现异常使用可能导致永久停用。",
        messageEn: "Your account is temporarily restricted.",
      },
    },
  };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const plugin = await LobsterAIAuthPlugin({ client: null });
    const auth = authForTest({ uid: "u-provider-models-test" });
    const provider = { models: staticConfigModels() };
    const first = await plugin.provider.models(provider, { auth });
    assert.equal(calls.length, 1);
    assert.equal(first[Symbol.for("magpie.fellBack")], true);
    const why = first[Symbol.for("magpie.fellBackWhy")];
    assert.match(why, /账号暂时无法使用相关服务/);
    assert.match(why, /业务码 40302/);
    assert.equal(first["deepseek-v4.1-flash-1214"].limit.context, 1_000_000);
    assert.equal(first["deepseek-v4-flash"].tag, "400K");

    const second = await plugin.provider.models(provider, { auth });
    assert.equal(calls.length, 1, "restricted account must not be asked again during the cooldown");
    assert.equal(second[Symbol.for("magpie.fellBack")], true);
    assert.equal(second[Symbol.for("magpie.fellBackWhy")], why);

    resetRestrictions({ clearFile: false });
    const afterRestart = await plugin.provider.models(provider, { auth });
    assert.equal(calls.length, 1, "disk-persisted restriction must survive a process/plugin reload");
    assert.equal(afterRestart[Symbol.for("magpie.fellBack")], true);
  } finally {
    globalThis.fetch = originalFetch;
    resetRestrictions();
  }
});

test("a 40302 checkin response persists and blocks every account hook from networking", async () => {
  resetRestrictions();
  const originalFetch = globalThis.fetch;
  const calls = [];
  const now = Date.now();
  const body = reasonBody(
    new Date(now + 60 * 60 * 1000).toISOString(),
    new Date(now).toISOString(),
  );
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), {
      status: 403,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const plugin = await LobsterAIAuthPlugin({ client: null });
    const auth = authForTest({ uid: "u-hooks-restricted" });
    const getAuth = async () => auth;

    const firstCheckin = await plugin.auth.checkin(getAuth);
    assert.equal(calls.length, 1);
    assert.equal(firstCheckin.outcome, "failed");
    assert.match(firstCheckin.message, /业务码 40302/);
    assert.ok(activeRestriction(auth), "checkin 40302 must persist the account restriction");

    const secondCheckin = await plugin.auth.checkin(getAuth);
    assert.equal(calls.length, 1, "restricted checkin must not call upstream again");
    assert.equal(secondCheckin.outcome, "failed");

    const usage = await plugin.auth.usage(getAuth);
    assert.equal(calls.length, 1, "restricted usage must not call quota/profile endpoints");
    assert.match(usage.error, /业务码 40302/);
    assert.deepEqual(usage.windows, []);

    const loader = await plugin.auth.loader(getAuth);
    const blocked = await loader.fetch(
      "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions",
      { method: "POST", body: "{}" },
    );
    assert.equal(calls.length, 1, "restricted loader must not send chat upstream");
    assert.equal(blocked.status, 403);
    const payload = await blocked.json();
    assert.equal(payload.error.code, "account_restricted");

    assert.equal(await plugin.auth.refresh(auth), undefined, "restricted refresh must not hit token endpoints");
    assert.equal(calls.length, 1);

    const provider = { models: staticConfigModels() };
    const fallback = await plugin.provider.models(provider, { auth });
    assert.equal(calls.length, 1, "restricted provider.models must stay local");
    assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
  } finally {
    globalThis.fetch = originalFetch;
    resetRestrictions();
  }
});

test("config hook refreshes stale static limits and removes stale context tags", async () => {
  const plugin = await LobsterAIAuthPlugin({ client: null });
  const cfg = {
    provider: {
      lobsterai: {
        models: {
          "deepseek-flash": {
            id: "deepseek-flash",
            name: "Old Name",
            limit: { context: 400_000, output: 32_768 },
            tag: "400K",
          },
          "deepseek-v4-flash": {
            id: "deepseek-v4-flash",
            limit: { context: 400_000, output: 32_768 },
          },
          "some-dynamic-model": {
            id: "some-dynamic-model",
            limit: { context: 300_000, output: 32_768 },
            tag: "300K",
          },
        },
      },
    },
  };
  await plugin.config(cfg);
  const models = cfg.provider.lobsterai.models;
  assert.equal(models["deepseek-v4.1-flash-1214"].limit.context, 1_000_000);
  assert.equal(models["deepseek-v4.1-flash-1214"].limit.output, 32_768);
  assert.equal("tag" in models["deepseek-v4.1-flash-1214"], false);
  assert.equal(models["deepseek-v4-flash"].limit.context, 400_000);
  assert.equal(models["deepseek-v4-flash"].tag, "400K");
  assert.equal(models["some-dynamic-model"].tag, "300K");
});
