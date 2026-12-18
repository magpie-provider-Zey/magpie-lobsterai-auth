import { createHash } from "node:crypto";

import {
  LOGIN_TIMEOUT_MS,
  MAX_CONCURRENCY,
  MAX_SESSION_HEADER_LENGTH,
  MODELS_CACHE_TTL_MS,
  NPM,
  PROXY_BASE,
  PROVIDER,
  PROVIDER_NAME,
  REFRESH_LEAD_MS,
  SERVER_BASE,
  USAGE_CACHE_TTL_MS,
} from "./lib/constants.mjs";
import { appendAttributionQuery, buildAttribution } from "./lib/attribution.mjs";
import {
  accountFromAccess,
  beginBrowserLogin,
  beginManualBrowserLogin,
  enterpriseFromPayload,
  exchangeCode,
  parseCallbackInput,
  refreshTokens,
  tokenExpiry,
} from "./lib/auth.mjs";
import {
  infoFromServerModel,
  magpieModel,
  modelInfo,
  rememberServerModels,
  staticConfigModels,
} from "./lib/catalog.mjs";
import { ICON_DATA_URI } from "./lib/icon.mjs";
import { publicModelIdOf } from "./lib/model-ids.mjs";
import { authorizedFetch, refreshAuth, requestHeaders } from "./lib/request.mjs";
import {
  accountCooldownFromResponse,
  accountRestrictionReason,
  activeRestriction,
  clearRestriction,
  rememberRestriction,
} from "./lib/restriction.mjs";
import { concurrencyFor, gateKey, resetGate } from "./lib/gate.mjs";
import { claimDailyCheckIn } from "./lib/checkin.mjs";
import { isExpiredCode, normalizeQuota } from "./lib/usage.mjs";
import { firstString, parseJson } from "./lib/util.mjs";

const MODELS_PATH = "/api/models/available";
const QUOTA_PATH = "/api/user/quota";
const PROFILE_PATH = "/api/user/profile-summary";
const VIRTUAL_MODELS = new Set(["yd-fast", "yd-ultra"]);

const usageCache = new Map();
const usageInFlight = new Map();
const modelsCache = new Map();
const modelsInFlight = new Map();

function cloneValue(value) {
  try {
    return structuredClone(value);
  } catch {
    return value;
  }
}

function buildModelsFrom(accessible, have) {
  const out = {};
  for (const raw of accessible) {
    const info = infoFromServerModel(raw);
    if (!info) continue;
    out[info.id] = magpieModel(info, have[info.id] ?? have[info.apiId]);
  }
  return Object.keys(out).length > 0 ? out : have;
}

// Same attribution query as the desktop client's appendKeyfromQuery():
// firstKeyfrom, latestKeyfrom, uuid, userId?, version.
function withQuery(path, auth = null) {
  return appendAttributionQuery(`${SERVER_BASE}${path}`, buildAttribution({ auth }));
}

function sessionHeader(value) {
  const raw = firstString(value);
  if (!raw) return "";
  return raw.replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, MAX_SESSION_HEADER_LENGTH);
}

async function responseJson(response) {
  return parseJson(await response.text());
}

// Campaign credits (daily check-in, new-user gift) live in profile-summary's
// creditItems; /api/user/quota only carries the plan's own pool.
async function readCreditProfile(ctx, auth) {
  try {
    const response = await authorizedFetch(
      withQuery(PROFILE_PATH, auth),
      { method: "GET" },
      ctx,
    );
    const body = await responseJson(response);
    const cooldown = accountCooldownFromResponse(response.status, body, response.headers);
    if (cooldown) {
      if (auth) rememberRestriction(auth, cooldown);
      return null;
    }
    if (!response.ok || !body || body.code !== 0 || !body.data) return null;
    return body.data;
  } catch {
    return null;
  }
}

function authFailure(message) {
  return Object.assign(new Error(message), { signIn: "expired" });
}

// Magpie shows this inside "provider couldn't fetch its model list: <why>".
// The symbol is read directly from the returned object by the host.
const FELL_BACK = Symbol.for("magpie.fellBack");
const FELL_BACK_WHY = Symbol.for("magpie.fellBackWhy");

function fallbackModels(models, why) {
  const out = { ...models };
  out[FELL_BACK] = true;
  if (why) out[FELL_BACK_WHY] = why;
  return out;
}

function restrictedFallback(have, restriction) {
  return fallbackModels(have, accountRestrictionReason(restriction));
}

function restrictedResponse(restriction) {
  const message = accountRestrictionReason(restriction);
  return new Response(
    JSON.stringify({
      error: {
        message,
        type: "permission_error",
        code: "account_restricted",
        status: 403,
      },
    }),
    {
      status: 403,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "x-magpie-error-kind": "account_restricted",
        "x-magpie-sign-in": "kept",
      },
    },
  );
}

async function readAuth(getAuth) {
  if (!getAuth) return null;
  try {
    return await getAuth();
  } catch {
    return null;
  }
}

function accountLabel(account, enterprise) {
  if (!enterprise?.enterpriseId) return account.accountId;
  return `${account.accountId} · ${enterprise.enterpriseName || enterprise.enterpriseId}`;
}

function authResultFromExchange(data) {
  const account = accountFromAccess(data.access, data.user);
  const enterprise =
    data.enterprise ??
    (account.enterpriseId
      ? { enterpriseId: account.enterpriseId, accountMode: "enterprise" }
      : null);
  return {
    type: "success",
    access: data.access,
    refresh: data.refresh,
    expires: account.expires || tokenExpiry(data.access),
    accountId: accountLabel(account, enterprise),
    ...(account.uid ? { uid: account.uid } : {}),
    ...(account.email ? { email: account.email } : {}),
    ...(account.name ? { name: account.name } : {}),
    ...(enterprise ?? {}),
    quota: data.quota,
  };
}

async function validatePastedTokens(access, refresh) {
  let nextAccess = access;
  let nextRefresh = refresh;
  let tokenAccount = accountFromAccess(nextAccess, {});
  const existing = activeRestriction(tokenAccount);
  if (existing) throw new Error(accountRestrictionReason(existing));
  let modelResponse = await fetch(withQuery(MODELS_PATH, tokenAccount), {
    headers: requestHeaders(nextAccess, { accept: "application/json" }, tokenAccount),
    signal: AbortSignal.timeout(30_000),
  });
  if (modelResponse.status === 401 && nextRefresh) {
    const rotated = await refreshAuth(
      { ...tokenAccount, access: nextAccess, refresh: nextRefresh, expires: tokenExpiry(nextAccess) },
      { fetchImpl: fetch },
    );
    nextAccess = rotated.access;
    nextRefresh = rotated.refresh;
    tokenAccount = accountFromAccess(nextAccess, {});
    modelResponse = await fetch(withQuery(MODELS_PATH, tokenAccount), {
      headers: requestHeaders(nextAccess, { accept: "application/json" }, tokenAccount),
      signal: AbortSignal.timeout(30_000),
    });
  }
  const body = await responseJson(modelResponse);
  const modelCooldown = accountCooldownFromResponse(
    modelResponse.status,
    body,
    modelResponse.headers,
  );
  if (modelCooldown) {
    rememberRestriction(tokenAccount, modelCooldown);
    throw new Error(accountRestrictionReason(modelCooldown));
  }
  if (!modelResponse.ok || !body || body.code !== 0) {
    throw new Error(
      firstString(body?.message, `LobsterAI Token 验证失败（HTTP ${modelResponse.status}）`),
    );
  }
  let profile = null;
  try {
    const profileResponse = await fetch(withQuery(PROFILE_PATH, tokenAccount), {
      headers: requestHeaders(nextAccess, undefined, tokenAccount, { capabilities: false }),
      signal: AbortSignal.timeout(15_000),
    });
    const profileBody = await responseJson(profileResponse);
    const profileCooldown = accountCooldownFromResponse(
      profileResponse.status,
      profileBody,
      profileResponse.headers,
    );
    if (profileCooldown) {
      rememberRestriction(tokenAccount, profileCooldown);
    } else if (profileResponse.ok && profileBody?.code === 0) {
      profile = profileBody.data ?? null;
    }
  } catch {
    // The account can still be used without the optional profile read.
  }
  const account = accountFromAccess(
    nextAccess,
    profile && typeof profile === "object" && profile.user && typeof profile.user === "object"
      ? profile.user
      : {},
  );
  const enterprise =
    enterpriseFromPayload(profile) ??
    (account.enterpriseId
      ? { enterpriseId: account.enterpriseId, accountMode: "enterprise" }
      : null);
  return {
    type: "success",
    access: nextAccess,
    refresh: nextRefresh,
    expires: account.expires || tokenExpiry(nextAccess),
    accountId: accountLabel(account, enterprise),
    ...(account.uid ? { uid: account.uid } : {}),
    ...(account.email ? { email: account.email } : {}),
    ...(account.name ? { name: account.name } : {}),
    ...(enterprise ?? {}),
  };
}

export async function LobsterAIAuthPlugin({ client, magpie } = {}) {
  const checkinInFlight = new Map();
  const concurrencyLimit = () =>
    concurrencyFor(magpie?.option?.(PROVIDER, "allow_parallel") === true);
  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      const was = cfg.provider[PROVIDER] ?? {};
      const staticModels = staticConfigModels();
      const sanitizedModels = {};
      for (const [key, value] of Object.entries(was.models ?? {})) {
        const publicId = publicModelIdOf(key);
        const staticBase = staticModels[publicId];
        const previous = value && typeof value === "object" ? { ...value } : {};
        const next = {
          ...previous,
          id: publicId,
          ...(staticBase?.apiId ? { apiId: staticBase.apiId } : {}),
          ...(staticBase?.name ? { name: staticBase.name } : {}),
          ...(staticBase?.limit ? { limit: staticBase.limit } : {}),
        };
        if (staticBase) {
          if (staticBase.tag) next.tag = staticBase.tag;
          else delete next.tag;
        }
        sanitizedModels[publicId] = next;
      }
      cfg.provider[PROVIDER] = {
        name: PROVIDER_NAME,
        npm: NPM,
        api: PROXY_BASE,
        ...was,
        models: {
          ...staticModels,
          ...sanitizedModels,
        },
      };
    },

    auth: {
      provider: PROVIDER,
      icon: ICON_DATA_URI,
      maxConcurrency: MAX_CONCURRENCY,
      refreshLead: REFRESH_LEAD_MS,
      rotating: true,

      options: [{
        key: "hide_dsh",
        label: "Hide harness names (DeepSeek Harness, Claude Code, Codex)",
        description: "Remove DeepSeek Harness, Claude Code / Claude Agent SDK / Anthropic and Codex / OpenAI names from system instructions, developer messages and tool descriptions. User messages and tool results are kept. This does not prevent account restrictions.",
        default: true,
        labels: { zh: "隐去框架与客户端名称（DeepSeek Harness、Claude Code、Codex）" },
        descriptions: { zh: "从系统指令、开发者消息和工具描述中隐去 DeepSeek Harness、Claude Code / Claude Agent SDK / Anthropic、Codex / OpenAI 名称；用户消息与工具结果保持原样。不能保证避免账号受限。" },
      }, {
        key: "allow_parallel",
        label: "Allow parallel requests",
        description: "Off (default): one request at a time per account, spaced 250-500 ms apart. On: up to 2 requests at a time per account, still spaced.",
        default: false,
        labels: { zh: "允许并发请求" },
        descriptions: { zh: "关闭（默认）：同一账号同一时刻只发 1 个请求，请求之间间隔 250-500 毫秒。打开：同一账号最多 2 个请求同时在途，仍有间隔。" },
        placement: "top",
      }],

      methods: [
        {
          type: "oauth",
          label: "LobsterAI 账号（浏览器登录）",
          async authorize(_inputs, { signal } = {}) {
            try {
              const flow = await beginBrowserLogin({ signal });
              return {
                url: flow.url,
                instructions: "请在浏览器中登录 LobsterAI；完成后会自动返回 Magpie。",
                method: "auto",
                async callback(_code, callbackOptions = {}) {
                  try {
                    const code = await flow.waitForCode(callbackOptions.signal);
                    const data = await exchangeCode(code);
                    return authResultFromExchange(data);
                  } catch (error) {
                    return {
                      type: "failed",
                      error: error instanceof Error ? error.message : String(error),
                    };
                  } finally {
                    await flow.close();
                  }
                },
              };
            } catch (error) {
              return {
                type: "failed",
                error: error instanceof Error ? error.message : String(error),
              };
            }
          },
        },
        {
          type: "oauth",
          label: "LobsterAI 账号（粘贴回调地址）",
          labels: { en: "LobsterAI Account (Paste Callback URL)" },
          async authorize(_inputs, { signal } = {}) {
            try {
              const flow = await beginManualBrowserLogin({ signal });
              return {
                url: flow.url,
                instructions:
                  "请在浏览器中完成 LobsterAI 登录；跳转后若页面无法访问（如服务器或 Docker 环境），请复制浏览器地址栏的完整回调地址（或其中的 code）粘贴到下方。",
                method: "code",
                async callback(input) {
                  try {
                    const code = parseCallbackInput(input, flow.state);
                    const data = await exchangeCode(code);
                    return authResultFromExchange(data);
                  } catch (error) {
                    return {
                      type: "failed",
                      error: error instanceof Error ? error.message : String(error),
                    };
                  }
                },
              };
            } catch (error) {
              return {
                type: "failed",
                error: error instanceof Error ? error.message : String(error),
              };
            }
          },
        },
        {
          type: "oauth",
          label: "LobsterAI Token（高级）",
          prompts: [
            {
              type: "password",
              key: "access",
              message: "Access Token",
              placeholder: "eyJ...",
              validate: (value) => (firstString(value) ? undefined : "请输入 Access Token"),
            },
            {
              type: "password",
              key: "refresh",
              message: "Refresh Token（可选）",
              placeholder: "没有可留空",
            },
          ],
          async authorize(inputs = {}) {
            const access = firstString(inputs.access);
            const refresh = firstString(inputs.refresh);
            if (!access) {
              return { type: "failed", error: "请输入 Access Token" };
            }
            let validated;
            try {
              validated = await validatePastedTokens(access, refresh);
            } catch (error) {
              return {
                type: "failed",
                error: error instanceof Error ? error.message : String(error),
              };
            }
            return {
              url: "",
              instructions: "Token 已验证，确认后完成登录。",
              method: "auto",
              async callback() {
                return validated;
              },
            };
          },
        },
      ],

      async loader(getAuth) {
        const auth = await readAuth(getAuth);
        if (!auth?.access && !auth?.refresh) return {};
        const ctx = {
          getAuth,
          client,
          fetchImpl: fetch,
          concurrencyLimit,
          hideDsh: () => magpie?.option?.(PROVIDER, "hide_dsh") !== false,
        };
        return {
          baseURL: PROXY_BASE,
          apiKey: "lobsterai",
          async fetch(input, init = {}) {
            const currentAuth = (await readAuth(getAuth)) ?? auth;
            const restricted = activeRestriction(currentAuth);
            if (restricted) return restrictedResponse(restricted);
            const response = await authorizedFetch(input, init, {
              ...ctx,
              getAuth: getAuth ?? (async () => currentAuth),
            });
            if (
              response.status === 402 ||
              response.status === 403 ||
              response.status === 429
            ) {
              try {
                const body = parseJson(await response.clone().text());
                const hit = accountCooldownFromResponse(
                  response.status,
                  body,
                  response.headers,
                );
                if (hit) rememberRestriction(currentAuth, hit);
              } catch {
                // Keep the upstream response unchanged when the body is not JSON.
              }
            }
            return response;
          },
        };
      },

      async refresh(auth) {
        if (auth?.type !== "oauth" || !auth.refresh) return undefined;
        if (activeRestriction(auth)) return undefined;
        const next = await refreshAuth(auth, { client, fetchImpl: fetch });
        return {
          access: next.access,
          refresh: next.refresh,
          expires: tokenExpiry(next.access),
        };
      },

      // magpie's own hook: claims LobsterAI's daily check-in credits, once a day
      // per account while Settings › Usage › Plugins has it on.
      async checkin(getAuth) {
        const auth = await readAuth(getAuth);
        if (!auth?.access && !auth?.refresh) {
          return { outcome: "failed", message: "LobsterAI 未登录", signIn: "expired" };
        }
        const restricted = activeRestriction(auth);
        if (restricted) {
          return { outcome: "failed", message: accountRestrictionReason(restricted) };
        }
        const key = createHash("sha256")
          .update(String(auth.refresh || auth.access || auth.uid || ""))
          .digest("hex")
          .slice(0, 32);
        const pending = checkinInFlight.get(key);
        if (pending) return pending;
        const task = (async () => {
          try {
            return await claimDailyCheckIn({ getAuth, client, fetchImpl: fetch, concurrencyLimit });
          } catch (error) {
            return {
              outcome: "failed",
              message: error instanceof Error ? error.message : String(error),
              ...(error?.signIn === "expired" ? { signIn: "expired" } : {}),
            };
          }
        })();
        checkinInFlight.set(key, task);
        try {
          return await task;
        } finally {
          if (checkinInFlight.get(key) === task) checkinInFlight.delete(key);
        }
      },

      async usage(getAuth) {
        const auth = await readAuth(getAuth);
        if (!auth?.access && !auth?.refresh) {
          return { error: "LobsterAI 未登录", windows: [], signIn: "kept" };
        }
        const restricted = activeRestriction(auth);
        if (restricted) {
          return {
            error: accountRestrictionReason(restricted),
            windows: [],
            signIn: "kept",
          };
        }
        const cacheKey = gateKey(auth);
        const cached = usageCache.get(cacheKey);
        if (cached && cached.until > Date.now()) return cloneValue(cached.value);
        if (cached) usageCache.delete(cacheKey);
        const pending = usageInFlight.get(cacheKey);
        if (pending) {
          try {
            return cloneValue(await pending);
          } catch {
            return { error: "LobsterAI 额度读取失败", windows: [], signIn: "kept" };
          }
        }
        const task = (async () => {
          try {
            const ctx = { getAuth, client, fetchImpl: fetch, concurrencyLimit };
            const response = await authorizedFetch(
              `${SERVER_BASE}${QUOTA_PATH}`,
              { method: "GET" },
              ctx,
            );
            const latest = await readAuth(getAuth);
            const renewed = Boolean(latest?.access && latest.access !== auth.access);
            const body = await responseJson(response);
            const kept = response.headers.get("X-Magpie-Sign-In") === "kept";
            const cooldown = accountCooldownFromResponse(
              response.status,
              body,
              response.headers,
            );
            if (cooldown) {
              rememberRestriction(latest ?? auth, cooldown);
              return {
                error: accountRestrictionReason(cooldown),
                windows: [],
                signIn: "kept",
              };
            }
            if (!kept && (response.status === 401 || isExpiredCode(body?.code))) {
              return {
                error: firstString(body?.message, "LobsterAI 登录已过期，请重新登录"),
                windows: [],
                signIn: renewed ? "renewed" : "expired",
              };
            }
            if (!response.ok || !body || body.code !== 0 || !body.data) {
              return {
                error: firstString(body?.message, `LobsterAI 额度读取失败（HTTP ${response.status}）`),
                windows: [],
                signIn: renewed ? "renewed" : "kept",
              };
            }
            const profile = await readCreditProfile(ctx, latest ?? auth);
            const afterProfile = activeRestriction(latest ?? auth);
            if (afterProfile) {
              return {
                error: accountRestrictionReason(afterProfile),
                windows: [],
                signIn: "kept",
              };
            }
            return {
              ...normalizeQuota(body.data, latest ?? auth, profile),
              signIn: renewed ? "renewed" : "kept",
            };
          } catch (error) {
            return {
              error: error instanceof Error ? error.message : String(error),
              windows: [],
              ...(error?.signIn === "expired" ? { signIn: "expired" } : { signIn: "kept" }),
            };
          }
        })();
        usageInFlight.set(cacheKey, task);
        try {
          const result = await task;
          if (!result.error) {
            usageCache.set(cacheKey, {
              value: result,
              until: Date.now() + USAGE_CACHE_TTL_MS,
            });
          }
          return result;
        } finally {
          if (usageInFlight.get(cacheKey) === task) usageInFlight.delete(cacheKey);
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const have = provider?.models ?? {};
        if (!auth?.access && !auth?.refresh) return have;
        const restricted = activeRestriction(auth);
        if (restricted) return restrictedFallback(have, restricted);
        const cacheKey = gateKey(auth);
        const cached = modelsCache.get(cacheKey);
        if (cached && cached.until > Date.now()) return buildModelsFrom(cached.items, have);
        if (cached) modelsCache.delete(cacheKey);
        let pending = modelsInFlight.get(cacheKey);
        if (!pending) {
          pending = (async () => {
            const ctx = {
              getAuth: async () => auth,
              client,
              fetchImpl: fetch,
              concurrencyLimit,
            };
            const response = await authorizedFetch(
              withQuery(MODELS_PATH, auth),
              { method: "GET", headers: { accept: "application/json" } },
              ctx,
            );
            const body = await responseJson(response);
            const cooldown = accountCooldownFromResponse(
              response.status,
              body,
              response.headers,
            );
            if (cooldown) {
              rememberRestriction(auth, cooldown);
              return { kind: "fallback", why: accountRestrictionReason(cooldown) };
            }
            const kept = response.headers.get("X-Magpie-Sign-In") === "kept";
            if (!kept && (response.status === 401 || isExpiredCode(body?.code))) {
              throw authFailure(
                firstString(body?.message, "LobsterAI 登录已过期，请重新登录"),
              );
            }
            if (!response.ok || !body || body.code !== 0 || !Array.isArray(body.data)) {
              return { kind: "have" };
            }
            clearRestriction(auth);
            const accessible = body.data.filter(
              (model) =>
                model?.accessible !== false &&
                !VIRTUAL_MODELS.has(String(model?.modelId ?? model?.id ?? "")),
            );
            if (accessible.length === 0) return { kind: "have" };
            rememberServerModels(accessible);
            return { kind: "ok", items: accessible };
          })();
          modelsInFlight.set(cacheKey, pending);
          pending
            .finally(() => {
              if (modelsInFlight.get(cacheKey) === pending) modelsInFlight.delete(cacheKey);
            })
            .catch(() => {});
        }
        try {
          const result = await pending;
          if (result.kind === "fallback") return fallbackModels(have, result.why);
          if (result.kind !== "ok") return have;
          modelsCache.set(cacheKey, {
            items: result.items,
            until: Date.now() + MODELS_CACHE_TTL_MS,
          });
          return buildModelsFrom(result.items, have);
        } catch (error) {
          if (error?.signIn === "expired") throw error;
          return have;
        }
      },
    },

    "chat.headers": async (input, output) => {
      const providerId = input?.model?.providerID ?? input?.provider?.info?.id;
      if (providerId !== PROVIDER && providerId !== `${PROVIDER}-plugin`) return;
      const id = sessionHeader(input?.sessionID);
      if (id) {
        output.headers ??= {};
        output.headers["x-lobster-session-id"] = id;
      }
    },
  };
}

export const _internal = {
  LOGIN_TIMEOUT_MS,
  MODELS_PATH,
  QUOTA_PATH,
  accountFromAccess,
  beginBrowserLogin,
  beginManualBrowserLogin,
  claimDailyCheckIn,
  exchangeCode,
  modelInfo,
  normalizeQuota,
  parseCallbackInput,
  parseJson,
  refreshTokens,
  sessionHeader,
  tokenExpiry,
  validatePastedTokens,
  withQuery,
  buildAttribution,
  appendAttributionQuery,
  resetRequestState() {
    resetGate();
    usageCache.clear();
    usageInFlight.clear();
    modelsCache.clear();
    modelsInFlight.clear();
  },
};
