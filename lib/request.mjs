import {
  ACCESS_LEAD_MS,
  CLIENT_CAPABILITIES,
  CLIENT_CAPABILITIES_HEADER,
  CLIENT_VERSION,
  CLIENT_VERSION_HEADER,
  ENTERPRISE_ID_HEADER,
  ENTERPRISE_MODE_HEADER,
  PROVIDER,
  ROTATED_TOKEN_TTL_MS,
  clientUserAgent,
} from "./constants.mjs";
import { refreshTokens, tokenExpiry } from "./auth.mjs";
import { modelInfo } from "./catalog.mjs";
import { rewriteModelResponse } from "./echo-model.mjs";
import { applyIdentity } from "./identity.mjs";
import { apiModelIdOf } from "./model-ids.mjs";
import { auditRequest } from "./audit.mjs";
import { concurrencyFor, gatedFetch } from "./gate.mjs";
import { rememberRestriction } from "./restriction.mjs";
import { asRecord, firstString, parseJson } from "./util.mjs";
import { randomBytes } from "node:crypto";

const refreshing = new Map();
const rotated = new Map();

function signedOut(message) {
  return Object.assign(new Error(message), { signIn: "expired" });
}

async function readAuth(getAuth) {
  if (!getAuth) return null;
  try {
    return await getAuth();
  } catch {
    return null;
  }
}

export function accessUsable(access, expires, lead = ACCESS_LEAD_MS) {
  if (typeof access !== "string" || !access) return false;
  const end = Number(expires) || tokenExpiry(access);
  return !end || end - Date.now() > lead;
}

function authState(auth) {
  if (!auth || typeof auth !== "object") return null;
  const access = typeof auth.access === "string" ? auth.access : "";
  const refresh = typeof auth.refresh === "string" ? auth.refresh : "";
  if (!access && !refresh) return null;
  return {
    ...auth,
    access,
    refresh,
    expires: Number(auth.expires) || tokenExpiry(access),
  };
}

function pruneRotated() {
  const now = Date.now();
  for (const [key, value] of rotated) {
    if (value.until <= now) rotated.delete(key);
  }
}

function rememberRotated(refresh, next) {
  pruneRotated();
  rotated.set(refresh, {
    ...next,
    until: Date.now() + ROTATED_TOKEN_TTL_MS,
  });
}

function latestAuth(auth, latest) {
  const base = authState(auth);
  const newer = authState(latest);
  const current =
    base && newer
      ? {
          ...base,
          ...newer,
          access: newer.access || base.access,
          refresh: newer.refresh || base.refresh,
          expires: Number(newer.expires) || Number(base.expires) || tokenExpiry(newer.access || base.access),
        }
      : newer ?? base;
  if (!current?.refresh) return current;
  pruneRotated();
  const rotatedEntry = rotated.get(current.refresh);
  if (rotatedEntry && rotatedEntry.access) {
    return {
      ...current,
      access: rotatedEntry.access,
      refresh: rotatedEntry.refresh,
      expires: Number(rotatedEntry.expires) || tokenExpiry(rotatedEntry.access),
    };
  }
  return current;
}

async function saveAuth(client, auth, next) {
  if (!client?.auth?.set) return;
  try {
    await client.auth.set({
      path: { id: PROVIDER },
      body: {
        ...auth,
        access: next.access,
        refresh: next.refresh,
        expires: next.expires,
      },
    });
  } catch {
    // The in-memory rotated-token cache still keeps this process usable.
  }
}

export async function refreshAuth(auth, { getAuth, client, fetchImpl = fetch } = {}) {
  const current = latestAuth(auth, await readAuth(getAuth));
  if (!current?.refresh) {
    throw signedOut("LobsterAI 账号没有 refresh token，请重新登录");
  }
  const key = current.refresh;
  const pending = refreshing.get(key);
  if (pending) {
    const result = await pending;
    return { ...current, ...result, expires: Number(result.expires) || tokenExpiry(result.access) };
  }
  const promise = (async () => {
    let tokens;
    try {
      tokens = await refreshTokens(key, fetchImpl, { auth: current });
    } catch (error) {
      if (error?.cooldown) rememberRestriction(current, error.cooldown);
      throw error;
    }
    const next = {
      access: tokens.access,
      refresh: tokens.refresh,
      expires: tokenExpiry(tokens.access),
    };
    rememberRotated(key, next);
    rememberRotated(tokens.refresh, next);
    return next;
  })();
  refreshing.set(key, promise);
  try {
    const next = await promise;
    if (getAuth) {
      const now = authState(await readAuth(getAuth));
      if (now?.refresh === key) {
        await saveAuth(client, current, next);
      }
    } else {
      await saveAuth(client, current, next);
    }
    return { ...current, ...next };
  } finally {
    refreshing.delete(key);
  }
}

export async function freshAuth(auth, ctx) {
  const latest = await readAuth(ctx.getAuth);
  const current = latestAuth(auth, latest);
  if (!current) throw signedOut("LobsterAI 账号未登录，请重新登录");
  if (accessUsable(current.access, current.expires)) return current;
  return refreshAuth(current, ctx);
}

export function requestHeaders(access, initHeaders, auth, { capabilities = true } = {}) {
  const headers = new Headers(initHeaders);
  headers.delete("x-api-key");
  headers.delete("x-goog-api-key");
  headers.delete("api-key");
  headers.set("authorization", `Bearer ${access}`);
  if (capabilities) {
    headers.set(CLIENT_CAPABILITIES_HEADER, CLIENT_CAPABILITIES);
    headers.set(CLIENT_VERSION_HEADER, CLIENT_VERSION);
  }
  // The desktop client goes through Electron net.fetch, so every platform
  // carries its Electron/LobsterAI user agent; never leak Node's default UA.
  headers.set("user-agent", clientUserAgent());
  if (auth?.enterpriseId) {
    headers.set(ENTERPRISE_MODE_HEADER, "enterprise");
    headers.set(ENTERPRISE_ID_HEADER, String(auth.enterpriseId));
  }
  return headers;
}

/**
 * The desktop client only attaches the client capability/version headers to
 * model discovery and model proxy requests (buildServerModelCapabilityHeaders
 * + buildUpstreamRequestHeaders); quota, profile-summary and activity calls
 * carry Authorization alone.
 */
export function isClientCapabilityEndpoint(url) {
  try {
    const { pathname } = new URL(String(url));
    return (
      pathname === "/api/models/available" ||
      pathname.startsWith("/api/model-presets/") ||
      pathname.startsWith("/api/proxy/")
    );
  } catch {
    return false;
  }
}

export function normalizeModelId(id) {
  return String(id ?? "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isKimiK3(id) {
  const normalized = normalizeModelId(id);
  return normalized === "kimik3" || normalized === "kimik3youdaoinner";
}

export function resolveThinkingLevel(thinking, requested) {
  const options = thinking?.options ?? [];
  const wanted = String(requested ?? "").trim().toLowerCase();
  if (wanted === "none" || wanted === "off") {
    const off = options.find((option) => option.level === "off");
    if (off) return off.level;
  }
  if (wanted) {
    const byLevel = options.find((option) => option.level.toLowerCase() === wanted);
    if (byLevel) return byLevel.level;
    const byOpenClaw = options.find(
      (option) => String(option.openclawLevel ?? "").toLowerCase() === wanted,
    );
    if (byOpenClaw) return byOpenClaw.level;
  }
  return (
    thinking?.defaultLevel ??
    options.find((option) => option.level !== "off")?.level ??
    options[0]?.level
  );
}

const KIMI_K3_FIXED_SAMPLING_FIELDS = [
  "temperature",
  "top_p",
  "n",
  "presence_penalty",
  "frequency_penalty",
];

export function applyKimiK3Contract(payload) {
  if (!asRecord(payload)) return payload;
  delete payload.thinking;
  delete payload.reasoningEffort;
  delete payload.lobsterai_options;
  for (const field of KIMI_K3_FIXED_SAMPLING_FIELDS) delete payload[field];
  delete payload.stream_options;
  if (payload.max_completion_tokens !== undefined && payload.max_tokens === undefined) {
    payload.max_tokens = payload.max_completion_tokens;
  }
  delete payload.max_completion_tokens;
  payload.reasoning_effort = "max";

  if (Array.isArray(payload.messages)) {
    for (const message of payload.messages) {
      if (
        asRecord(message) &&
        message.role === "assistant" &&
        Array.isArray(message.tool_calls) &&
        message.tool_calls.length > 0 &&
        !("reasoning_content" in message)
      ) {
        message.reasoning_content = "";
      }
    }
  }
  return payload;
}

export function isProxyEndpoint(url) {
  try {
    return new URL(String(url)).pathname.startsWith("/api/proxy/");
  } catch {
    return false;
  }
}

export function adaptRequestBody(text, modelId, hideDsh = true) {
  if (typeof text !== "string" || !text.trim()) return text;
  const payload = parseJson(text);
  if (!asRecord(payload)) return text;
  applyIdentity(payload, { hideHarness: hideDsh });
  const requestedModel = firstString(payload.model, modelId);
  const rawModel = apiModelIdOf(requestedModel);
  if (typeof payload.model === "string" && rawModel && payload.model !== rawModel) {
    payload.model = rawModel;
  }
  const lookupModel = rawModel || requestedModel;
  const info = modelInfo(lookupModel) ?? modelInfo(requestedModel);
  const kimiK3 = isKimiK3(requestedModel) || isKimiK3(rawModel);
  if (kimiK3) {
    applyKimiK3Contract(payload);
    return JSON.stringify(payload);
  }
  const thinking = info?.thinking ?? null;
  const supportsRequestOptions =
    !Array.isArray(info?.requestCapabilities) ||
    info.requestCapabilities.includes("thinking-level-control-v1");
  const requested =
    payload.reasoning_effort ??
    payload.reasoningEffort ??
    payload.reasoning?.effort ??
    payload.lobsterai_options?.thinking?.level;

  if (thinking && supportsRequestOptions) {
    const level = resolveThinkingLevel(thinking, requested);
    payload.lobsterai_options = {
      version: 1,
      thinking: { level },
    };
    delete payload.reasoning_effort;
    delete payload.reasoningEffort;
  }

  return JSON.stringify(payload);
}

function requestInitWithBody(init, bodyText) {
  const next = { ...init };
  if (bodyText !== undefined) next.body = bodyText;
  return next;
}

// The desktop sends a W3C trace context with every chat: the trace id is also
// the turn id, and the user's message rides along URL-encoded. These headers
// match the 2026.12.17 client exactly (openclawTokenProxy.ts
// buildUpstreamRequestHeaders + llmUsageContext.ts LlmUsageHeader): it sends
// no sec-fetch-*, priority or x-lobster-model-preset here (model preset is
// only for yd-fast/yd-ultra turns; x-lobster-session-id comes from the host
// through chat.headers). Accept-Language is added by Chromium's network stack,
// which net.fetch uses, so it stays.
function lastUserMessage(payload) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "user") continue;
    const content = message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
          : "";
    if (text.trim()) return text.trim();
  }
  return "";
}

// A JSON string may carry an unpaired surrogate (e.g. "\ud800"); encodeURIComponent
// throws on those, which would fail the whole request. Replace them with U+FFFD.
function wellFormed(text) {
  if (typeof text.toWellFormed === "function") return text.toWellFormed();
  return Array.from(text, (char) => {
    const code = char.codePointAt(0);
    return code >= 0xd800 && code <= 0xdfff ? "\uFFFD" : char;
  }).join("");
}

export function applyClientTrace(headers, bodyText) {
  if (typeof bodyText !== "string" || !bodyText.trim()) return headers;
  const payload = parseJson(bodyText);
  if (!asRecord(payload) || !Array.isArray(payload.messages)) return headers;
  const traceId = randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  headers.set("traceparent", `00-${traceId}-${spanId}-01`);
  headers.set("x-lobster-turn-id", traceId);
  const said = lastUserMessage(payload);
  if (said) {
    // The desktop keeps the first 200 characters of the turn's user message.
    const clipped = Array.from(said).slice(0, 200).join("");
    headers.set("x-lobster-user-message", encodeURIComponent(wellFormed(clipped)));
  }
  if (!headers.has("accept-language")) headers.set("accept-language", "zh-CN");
  return headers;
}

export async function authorizedFetch(input, init = {}, ctx) {
  const url = input instanceof Request ? input.url : String(input);
  const fetchImpl = ctx.fetchImpl ?? fetch;
  const baseInit =
    input instanceof Request
      ? {
          method: input.method,
          headers: input.headers,
          body: input.body,
          signal: input.signal,
          ...init,
        }
      : { ...init };

  let auth = await readAuth(ctx.getAuth);
  if (!authState(auth)) throw signedOut("LobsterAI 账号未登录，请重新登录");
  auth = await freshAuth(auth, ctx);

  let bodyText;
  // A streaming request body can be read only once, so a 401 must not replay it.
  const oneShotBody =
    typeof baseInit.body?.getReader === "function" ||
    typeof baseInit.body?.[Symbol.asyncIterator] === "function";
  if (oneShotBody && !baseInit.duplex) baseInit.duplex = "half";
  if (typeof baseInit.body === "string") {
    bodyText = adaptRequestBody(baseInit.body, undefined, ctx.hideDsh?.() ?? true);
  } else if (baseInit.body instanceof Uint8Array) {
    const text = new TextDecoder().decode(baseInit.body);
    const adapted = adaptRequestBody(text, undefined, ctx.hideDsh?.() ?? true);
    bodyText = adapted === text ? baseInit.body : adapted;
  }

  let requestedModel = "";
  if (typeof bodyText === "string" && bodyText.trim()) {
    const parsedBody = parseJson(bodyText);
    if (asRecord(parsedBody) && typeof parsedBody.model === "string") {
      requestedModel = parsedBody.model;
    }
  }
  const shouldEcho = isProxyEndpoint(url) && Boolean(requestedModel);

  const capabilities = isClientCapabilityEndpoint(url);
  const concurrencyLimit =
    typeof ctx.concurrencyLimit === "function"
      ? ctx.concurrencyLimit()
      : concurrencyFor(ctx.parallel === true);
  // Build the trace once per turn: a refreshed retry must keep the same
  // traceparent / turn id instead of looking like a new turn.
  const trace = applyClientTrace(new Headers(), bodyText);
  const send = (token) => {
    baseInit.signal?.throwIfAborted();
    const next = requestInitWithBody(baseInit, bodyText);
    const headers = requestHeaders(token, baseInit.headers, auth, { capabilities });
    for (const [key, value] of trace) {
      if (key === "accept-language" && headers.has("accept-language")) continue;
      headers.set(key, value);
    }
    if (typeof bodyText === "string" && bodyText.trim() && !headers.has("content-type")) {
      const parsed = parseJson(bodyText);
      if (asRecord(parsed)) headers.set("content-type", "application/json");
    }
    if (typeof bodyText === "string" && bodyText !== baseInit.body) headers.delete("content-length");
    next.headers = headers;
    const method = String(next.method || "GET").toUpperCase();
    const started = Date.now();
    return gatedFetch(auth, { limit: concurrencyLimit }, fetchImpl, url, next).then(
      (response) => {
        auditRequest({ url, method, status: response.status, ms: Date.now() - started });
        return response;
      },
      (error) => {
        auditRequest({
          url,
          method,
          status: 0,
          ms: Date.now() - started,
          error: error?.message || "network error",
        });
        throw error;
      },
    );
  };
  const finalize = (result) => {
    if (!shouldEcho || !result.ok) return result;
    return rewriteModelResponse(result, requestedModel, {
      wantsStream: /text\/event-stream/i.test(String(result.headers.get("content-type") ?? "")),
    });
  };

  let response = await send(auth.access);
  if (response.status !== 401 || oneShotBody) return finalize(response);
  if (/text\/event-stream/i.test(String(response.headers.get("content-type") ?? ""))) {
    try {
      await response.body?.cancel?.();
    } catch {
      // The stream may already be closed.
    }
    response = new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }

  let next;
  try {
    next = await refreshAuth(auth, ctx);
  } catch (error) {
    if (error?.signIn === "expired") throw error;
    const headers = new Headers(response.headers);
    headers.set("X-Magpie-Sign-In", "kept");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  response = await send(next.access);
  return finalize(response);
}

export const _requestInternals = {
  authState,
  latestAuth,
  signedOut,
};
