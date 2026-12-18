export const PROVIDER = "lobsterai";
export const PROVIDER_NAME = "LobsterAI";

export const SERVER_BASE = "https://lobsterai-server.youdao.com";
export const PROXY_BASE = `${SERVER_BASE}/api/proxy/v1`;
export const LOGIN_FALLBACK_URL = "https://lobsterai.youdao.com/portal#/login";
export const LOGIN_URL_LOOKUP =
  "https://api-overmind.youdao.com/openapi/get/luna/hardware/lobsterai/prod/login-url";
export const ICON_URL =
  "https://raw.githubusercontent.com/netease-youdao/LobsterAI/main/public/logo.png";

// LobsterAI 2026.12.17 is the latest public desktop release (published
// 2026-12-18 01:00 UTC; release notes: Electron 43.9.2). The server uses these
// values for diagnostics and feature negotiation. The Chrome version below is
// carried from the 2026.12.11 desktop UA until the official 2026.12.17 UA is
// verified against an installed client.
export const CLIENT_VERSION = "2026.12.17";
export const WINDOWS_CLIENT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) LobsterAI/2026.12.17 Chrome/150.0.7871.250 Electron/43.9.2 Safari/537.36";
export const MAC_CLIENT_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) LobsterAI/2026.12.17 Chrome/150.0.7871.250 Electron/43.9.2 Safari/537.36";
export const LINUX_CLIENT_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) LobsterAI/2026.12.17 Chrome/150.0.7871.250 Electron/43.9.2 Safari/537.36";

export function clientUserAgent(platform = typeof process !== "undefined" ? process.platform : "") {
  if (platform === "darwin") return MAC_CLIENT_USER_AGENT;
  if (platform === "win32") return WINDOWS_CLIENT_USER_AGENT;
  return LINUX_CLIENT_USER_AGENT;
}
export const CLIENT_CAPABILITIES = [
  "virtual-models-v1",
  "kimi-k3-agentic-v1",
  "thinking-level-control-v1",
  "upstream-error-details-v1",
  "context-window-selection-v1",
].join(",");

export const CLIENT_CAPABILITIES_HEADER = "X-LobsterAI-Client-Capabilities";
export const CLIENT_VERSION_HEADER = "X-LobsterAI-Client-Version";
export const ENTERPRISE_MODE_HEADER = "X-LobsterAI-Account-Mode";
export const ENTERPRISE_ID_HEADER = "X-LobsterAI-Enterprise-Id";
// Default build keyfrom of the official desktop client (scripts/build-keyfrom.cjs
// DEFAULT_KEYFROM / DefaultKeyfrom.Official). Channel builds change this, but
// the normal installer and the portal login use "official".
export const KEYFROM = "official";
export const NPM = "@ai-sdk/openai-compatible";
export const ANTHROPIC_NPM = "@ai-sdk/anthropic";
export const GOOGLE_NPM = "@ai-sdk/google";

export const MAX_CONCURRENCY = 2;
export const SERIAL_CONCURRENCY = 1;
export const PARALLEL_CONCURRENCY = 2;
export const REQUEST_MIN_INTERVAL_MS = 250;
export const REQUEST_MAX_INTERVAL_MS = 500;
export const USAGE_CACHE_TTL_MS = 30 * 1000;
export const MODELS_CACHE_TTL_MS = 60 * 1000;
export const RATE_LIMIT_COOLDOWN_MS = 60 * 1000;
export const PAYMENT_REQUIRED_COOLDOWN_MS = 60 * 1000;
export const FORBIDDEN_COOLDOWN_MS = 5 * 60 * 1000;
export const ACCESS_LEAD_MS = 2 * 60 * 1000;
export const REFRESH_LEAD_MS = 5 * 60 * 1000;
export const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
export const LOGIN_URL_CACHE_MS = 10 * 60 * 1000;
export const ROTATED_TOKEN_TTL_MS = 60 * 1000;
export const MAX_SESSION_HEADER_LENGTH = 128;
