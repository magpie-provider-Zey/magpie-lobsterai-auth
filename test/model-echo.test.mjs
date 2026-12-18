import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LobsterAIAuthPlugin } from "../index.mjs";
import { claimDailyCheckIn } from "../lib/checkin.mjs";
import { infoFromServerModel, magpieModel, staticConfigModels } from "../lib/catalog.mjs";
import { adaptRequestBody, authorizedFetch } from "../lib/request.mjs";
import { resetRestrictions } from "../lib/restriction.mjs";
import {
  apiModelIdOf,
  equivalentEchoModelSet,
  publicModelIdOf,
} from "../lib/model-ids.mjs";

const testStateDir = mkdtempSync(join(tmpdir(), "lobsterai-model-echo-"));
process.env.LOBSTERAI_RESTRICTION_FILE = join(testStateDir, "restrictions.json");
process.env.LOBSTERAI_REQUEST_MIN_INTERVAL_MS = "0";
process.env.LOBSTERAI_REQUEST_MAX_INTERVAL_MS = "0";
process.env.LOBSTERAI_AUDIT_FILE = join(testStateDir, "audit.log");
process.on("exit", () => {
  try {
    rmSync(testStateDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup for temporary test files.
  }
});

function fakeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.sig`;
}

function future() {
  return Math.floor(Date.now() / 1000) + 3600;
}

function authForTest(extra = {}) {
  const exp = future();
  return {
    type: "oauth",
    access: fakeJwt({ yid: "u-test", exp }),
    refresh: "refresh-test",
    expires: exp * 1000,
    uid: "u-test",
    ...extra,
  };
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("public model ids hide raw ids and map back for upstream requests", () => {
  assert.equal(publicModelIdOf("deepseek-flash"), "deepseek-v4.1-flash-1214");
  assert.equal(publicModelIdOf("lobsterai/deepseek-flash"), "deepseek-v4.1-flash-1214");
  assert.equal(apiModelIdOf("deepseek-v4.1-flash-1214"), "deepseek-flash");
  assert.equal(publicModelIdOf("doubao-seed-2-1-pro-260915"), "doubao-seed-2-1-pro");
  assert.equal(apiModelIdOf("doubao-seed-2-1-pro"), "doubao-seed-2-1-pro-260915");

  const staticModels = staticConfigModels();
  assert.equal(Object.hasOwn(staticModels, "deepseek-flash"), false);
  assert.equal(Object.hasOwn(staticModels, "doubao-seed-2-1-pro-260915"), false);
  const deepseek = staticModels["deepseek-v4.1-flash-1214"];
  assert.equal(deepseek.id, "deepseek-v4.1-flash-1214");
  assert.equal(deepseek.apiId, "deepseek-flash");
  assert.equal(deepseek.name, "DeepSeek V4.1 Flash 1214");
  const doubao = staticModels["doubao-seed-2-1-pro"];
  assert.equal(doubao.apiId, "doubao-seed-2-1-pro-260915");
  assert.equal(doubao.name, "Doubao-Seed-2.1-Pro");
});

test("server model info keeps canonical public name, filters context options and respects agenticReady", () => {
  const info = infoFromServerModel({
    modelId: "deepseek-flash",
    modelName: "Some Vendor Label",
    contextWindowOptions: [128000, 400000, 1000000, 2000000, 999999.5],
    supportsToolCalling: true,
    agenticReady: false,
  });
  assert.equal(info.id, "deepseek-v4.1-flash-1214");
  assert.equal(info.apiId, "deepseek-flash");
  assert.equal(info.name, "DeepSeek V4.1 Flash 1214");
  assert.equal(info.context, 1_000_000);
  assert.equal(info.agenticReady, false);
  assert.equal(info.toolcall, false);
  const model = magpieModel(info, {});
  assert.equal(model.id, "deepseek-v4.1-flash-1214");
  assert.equal(model.apiId, "deepseek-flash");
  assert.equal(model.tool_call, false);
  assert.equal(model.capabilities.toolcall, false);
  assert.equal(model.capabilities.reasoning, true);
});

test("server model without thinking config does not advertise reasoning variants", () => {
  const info = infoFromServerModel({ modelId: "plain-dynamic", modelName: "Plain Dynamic" });
  const model = magpieModel(info, {});
  assert.equal(model.reasoning, false);
  assert.equal(model.capabilities.reasoning, false);
  assert.equal("variants" in model, false);
});

test("adaptRequestBody sends the raw upstream model id", () => {
  const output = adaptRequestBody(
    JSON.stringify({
      model: "deepseek-v4.1-flash-1214",
      stream: true,
      messages: [{ role: "user", content: "hi" }],
    }),
    undefined,
    true,
  );
  const parsed = JSON.parse(output);
  assert.equal(parsed.model, "deepseek-flash");
  assert.equal(parsed.lobsterai_options?.version, 1);
  assert.equal(parsed.messages.length, 1);
  assert.doesNotMatch(output, /deepseek-v4\.1-flash-1214/);
});

test("proxy JSON and SSE echo responses use public ids; real switches and unknown labels pass through", async () => {
  const auth = authForTest();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init, headers: new Headers(init.headers) });
    const model = JSON.parse(String(init.body ?? "{}")).model;
    if (String(url).includes("/sse")) {
      return new Response(
        `data: ${JSON.stringify({ model: "deepseek-flash-youdaoinner", choices: [] })}\n\ndata: ${JSON.stringify({ model: "qwen4-max", choices: [] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8" } },
      );
    }
    if (String(url).includes("/error")) {
      return jsonResponse({ model: model, error: "boom" }, 500);
    }
    if (String(url).includes("/switch")) {
      return jsonResponse({ model: "qwen4-max", choices: [] });
    }
    return jsonResponse({ model: "deepseek-flash-youdaoinner", choices: [] });
  };
  const ctx = { getAuth: async () => auth, fetchImpl, client: null };

  const jsonResult = await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/chat/completions",
    {
      method: "POST",
      headers: { accept: "application/json" },
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1214", messages: [] }),
    },
    ctx,
  );
  assert.equal((await jsonResult.json()).model, "deepseek-v4.1-flash-1214");
  assert.equal(JSON.parse(String(calls[0].init.body)).model, "deepseek-flash");
  assert.equal(calls[0].headers.get("content-type"), "application/json");

  const sseResult = await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/sse",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1214", stream: true, messages: [] }),
    },
    ctx,
  );
  const sseText = await sseResult.text();
  assert.match(sseText, /"model":"deepseek-v4\.1-flash-1214"/);
  assert.match(sseText, /"model":"qwen4-max"/);
  assert.match(sseText, /\[DONE\]/);

  const switchResult = await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/switch",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1214", messages: [] }),
    },
    ctx,
  );
  assert.equal((await switchResult.json()).model, "qwen4-max");

  const unknownResult = await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/unknown",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "unknown-label", messages: [] }),
    },
    ctx,
  );
  assert.equal((await unknownResult.json()).model, "deepseek-flash-youdaoinner");

  const errorResult = await authorizedFetch(
    "https://lobsterai-server.youdao.com/api/proxy/v1/error",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-v4.1-flash-1214", messages: [] }),
    },
    ctx,
  );
  assert.equal(errorResult.status, 500);
  assert.equal((await errorResult.json()).model, "deepseek-flash");
});

test("config migrates old raw model keys and names to public ids", async () => {
  const plugin = await LobsterAIAuthPlugin({ client: null });
  const cfg = {
    provider: {
      lobsterai: {
        models: {
          "deepseek-flash": { id: "deepseek-flash", name: "DeepSeek-V4.1-Flash" },
          "doubao-seed-2-1-pro-260915": { id: "doubao-seed-2-1-pro-260915" },
        },
      },
    },
  };
  await plugin.config(cfg);
  const models = cfg.provider.lobsterai.models;
  assert.equal(Object.hasOwn(models, "deepseek-flash"), false);
  assert.equal(Object.hasOwn(models, "doubao-seed-2-1-pro-260915"), false);
  assert.equal(models["deepseek-v4.1-flash-1214"].name, "DeepSeek V4.1 Flash 1214");
  assert.equal(models["deepseek-v4.1-flash-1214"].apiId, "deepseek-flash");
  assert.equal(models["doubao-seed-2-1-pro"].apiId, "doubao-seed-2-1-pro-260915");
});

test("checkin 403 is a normal failure, not an expired login; 51102 is expired", async () => {
  const ctx = (uid, responses) => ({
    getAuth: async () => authForTest({ uid }),
    client: null,
    fetchImpl: async () => responses.shift(),
  });
  await assert.rejects(
    claimDailyCheckIn(ctx("u-checkin-403", [jsonResponse({ code: 999, message: "forbidden" }, 403)])),
    (error) => error.signIn === undefined && error.status === 403,
  );
  await assert.rejects(
    claimDailyCheckIn(ctx("u-checkin-51102", [jsonResponse({ code: 51102, message: "login required" }, 200)])),
    (error) => error.signIn === "expired",
  );
  resetRestrictions();
});

test("checkin revision mismatch retry handles already-claimed on the second submit", async () => {
  const auth = authForTest({ uid: "u-checkin-revision" });
  const slot = {
    code: 0,
    data: {
      slotState: "available",
      activity: { activityCode: "daily_check_in", activityType: "daily_check_in", configRevision: 3 },
    },
  };
  const context = {
    code: 0,
    data: {
      activityCode: "daily_check_in",
      configRevision: 3,
      lifecycleState: "active",
      authenticated: true,
      state: { claimedToday: false, completed: false, timezone: "Asia/Shanghai" },
    },
  };
  const mismatch = { code: 51106, message: "revision mismatch" };
  const already = { code: 51104, message: "already claimed" };
  const doneContext = {
    code: 0,
    data: {
      state: { claimedToday: true, completed: true, timezone: "Asia/Shanghai", claimedCredits: 50 },
    },
  };
  const responses = [
    jsonResponse(slot),
    jsonResponse(context),
    jsonResponse(mismatch),
    jsonResponse(context),
    jsonResponse(already),
    jsonResponse(doneContext),
  ];
  const result = await claimDailyCheckIn({
    getAuth: async () => auth,
    client: null,
    fetchImpl: async () => responses.shift(),
  });
  assert.equal(result.outcome, "done");
  assert.equal(result.credit, 50);
});

test("equivalent echo set includes known aliases but not a separate catalog model", () => {
  const set = equivalentEchoModelSet("deepseek-v4.1-flash-1214");
  assert.equal(set.has("deepseek-flash"), true);
  assert.equal(set.has("deepseek-flash-youdaoinner"), true);
  assert.equal(set.has("deepseek-v4.1-flash-1214"), true);
  assert.equal(set.has("deepseek-v4-flash"), false);
});
