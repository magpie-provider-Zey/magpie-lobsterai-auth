<div align="center">

<img src="assets/icon.svg" width="104" alt="LobsterAI">

# LobsterAI for magpie

### LobsterAI plan models in magpie: browser sign-in, dynamic catalog, thinking levels, token renewal, real credit usage and daily check-in.

[![version](https://img.shields.io/badge/version-0.7.5-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-dynamic%20catalog-6ea8fe)](#models)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>Private repository · invited members only · based on <code>BowlongRise/magpie-lobsterai-auth</code> 0.4.0 · maintained by <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> Unofficial plugin, not affiliated with NetEase Youdao. LobsterAI asks users not to relay quota through third-party plugins; using this plugin may lead to account restrictions. It does not bypass risk controls, captchas, or verification.

Connect [magpie](https://usemagpie.ai) to LobsterAI. Provider id: `lobsterai`; models appear as `lobsterai/<public model id>`. Credentials stay in magpie account storage; the plugin never reads or migrates another account's credentials.

## Models

After sign-in the plugin reads `GET /api/models/available` and follows the account's available models. If that call fails, the cached or static catalog is kept. Virtual models `yd-fast` and `yd-ultra` are filtered out.

Public model ids hide upstream raw ids:

| Public id | Display name | Upstream raw id | Notes |
|---|---|---|---|
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | `deepseek-flash` | Default 400K; server offers up to 1M, Magpie reports 1M |
| `doubao-seed-2-1-pro` | Doubao-Seed-2.1-Pro | `doubao-seed-2-1-pro-260915` | Date suffix hidden |
| `deepseek-v4-pro`, `deepseek-v4-flash`, `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `glm-5.3-flash`, `glm-5.3`, `kimi-k3.1-pro`, `kimi-k3`, `MiniMax-M3`, and others | Same as id | Same as id | Static fallback; the account catalog replaces it |

- Context options accept only integers in the 400K–1M range; output limits come from `maxTokens` (static fallback 32,768; Kimi K3 is 1,048,576, matching the official client default). The static fallback is aligned with the official public `GET /api/models/pricing-catalog` text model entries; the built-in table is a fallback only and the account catalog wins: `deepseek-flash` defaults to 400K with selectable 400K/600K/800K/1M, and the plugin reports the authorized ceiling 1,000,000; `qwen4-max` is 400,000; `glm-5.4` and `MiniMax-M4` are 400,000.
- Magpie draws its own context badge only for >= 1M; models below 1M carry a `tag` (`400K`, `262K`, `256K`) generated from the final `limit.context`.
- `supportsImage` / `supportsVideo` set input modalities; `agenticReady:false` disables `tool_call` / `toolcall`.
- Models with no thinking levels do not advertise reasoning variants.
- Requests map public ids back to upstream raw ids. Response `model` echoes are normalized to the public id only when equivalent (including known aliases such as `deepseek-flash-youdaoinner`); real model switches and unknown labels pass through unchanged. JSON and SSE share the rule; untouched SSE frames stay byte-identical.

## Sign-in and accounts

- **Browser sign-in**: opens the official LobsterAI login page and receives the callback on a temporary local port.
- **Paste callback URL**: for Docker, remote servers, or browsers that cannot reach `127.0.0.1`; accepts the full callback URL or the `code`.
- **Manual token (advanced)**: paste an access token and optional refresh token after verification.

Token handling:

- Checks JWT expiry before requests (2-minute lead).
- `auth.refresh` is called up to 5 minutes before expiry; concurrent refreshes for one account are coalesced, newly rotated tokens are cached for 60 seconds, and new access/refresh tokens are written back to magpie.
- Enterprise accounts send `X-LobsterAI-Account-Mode: enterprise` and `X-LobsterAI-Enterprise-Id`.
- Multi-account isolation follows magpie account scopes.

## Request behavior

- Base URL: `https://lobsterai-server.youdao.com`; model proxy: `/api/proxy/v1`.
- Client version and UA match the official LobsterAI public desktop client: `LobsterAI/2026.12.17`, Electron `43.9.2`, Chromium `150.0.7871.250`; platform-specific UA for Windows / macOS / Linux.
- Per-account request gate: one upstream request in flight per account by default, with a random 250–500 ms gap between request starts. An SSE stream keeps its slot until the body ends or is cancelled. The plugin option `allow_parallel` raises the limit to 2 in flight per account while keeping the spacing; the declared host `maxConcurrency` is 2.
- Unified cooldown: `40302` restrictions (recognized on 402, 403, or 200 responses) last until the server's recovery time and are not shortened by a later short cooldown; `429` cools down per `Retry-After` or 60 seconds, `402` for 60 seconds, and an ordinary `403` per `Retry-After` or 5 minutes. Every hook refuses locally while an account is cooling down.
- Quota and model catalog responses are cached per account (30 s and 60 s) and concurrent calls are coalesced; a failed quota call does not fall through to the profile request.
- The installed copy writes a sanitized request audit to `~/.cache/magpie/lobsterai-audit.log` (time, method, path, status, duration, truncated error; no query strings, tokens, user ids, or bodies; `LOBSTERAI_AUDIT_FILE` overrides, 512 KB rotation).
- Attribution query/body uses the official fields: `firstKeyfrom`, `latestKeyfrom`, `uuid`, `userId`, `version`; no `keyfrom=magpie`.
- Capability and client-version headers apply only to `/api/models/available`, `/api/model-presets/*`, and `/api/proxy/*`; quota, profile, and activity calls do not carry them.
- Chat request headers match the official 2026.12.17 desktop client: `x-lobster-session-id` (magpie's session id via `chat.headers`, sanitized), `traceparent`, `x-lobster-turn-id`, `x-lobster-user-message` (the turn's last user message, URL-encoded and capped at 200 characters), and `accept-language`; no `sec-fetch-*` or `priority` (its local token proxy sends neither), and no magpie markers.
- JSON requests default to `Content-Type: application/json`.
- A 401 triggers one token refresh and retry (the retry keeps the same turn's `traceparent` / `x-lobster-turn-id`); a one-shot streaming request body is not replayed; if the retry still fails, the response is marked `X-Magpie-Sign-In: kept` instead of immediately treating the account as expired.
- An HTTP 403 with business code `40302` / `data.accountAccess.state=TEMP_RESTRICTED` is not treated as an expired sign-in: the static catalog is kept, the server message and code are shown as magpie's `fellBackWhy`, and the account is not asked again before `restrictedUntil`.
- Model error responses keep upstream status and body; `retry-after` / `retry-after-ms` are preserved.

## Quota and daily check-in

- Quota reads `/api/user/quota` and merges campaign credits from `/api/user/profile-summary` (`creditItems`) into magpie's account card and `magpie quota`.
- Multiple credit batches with different expiry dates collapse into 4 native rows: credit balance (expiry hint only when the entire remaining balance lapses at once; partial expiry appears in the detail and nearest-expiry rows), plan quota bar (when expired it becomes a text-only note: keeps only `display` and `unit`, drops `used`/`amount`/`limit`, and is marked `aside` so it does not drive quota or routing), reward summary (count · total · nearest expiry), and nearest expiries (3 days merged per `Asia/Shanghai` day). No custom page or panel is provided.
- Only `401` or explicit expired business codes mark `signIn: expired`; an ordinary `403` does not.
- Daily check-in follows the desktop activity flow: slot lookup (`placement=desktop_sidebar`, `containerApiVersion=2`), context read, then `POST /api/client-activities/<activityCode>/actions/check_in` with `configRevision`, `idempotencyKey: daily-check-in-<uuid>`, and empty `payload`.
- Concurrent check-ins per account are coalesced and return one result.
- A repeat claim returns `done`; inactive or non-daily activities return `inactive`.
- On `configRevision` mismatch (`51106`), the context is re-read and the action is retried once; a second `51104` is treated as claimed.
- Login expiry is recognized only for `401`, `51102`, `40100`, `40101`; a plain HTTP 403 is a normal failure.
- A success body without `result` or `context` raises an error instead of reporting a fake claim.
- `until` is computed from the activity timezone (default `Asia/Shanghai`).

## Configuration

- Option `hide_dsh` (default on): removes DeepSeek Harness / DSH plus third-party client and vendor names (Claude Code, Claude Agent SDK, Claude, Anthropic, Codex, OpenAI) from system instructions, developer messages, and tool descriptions. User messages and tool results stay unchanged. It does not guarantee account safety.
- Option `allow_parallel` (default off): off keeps one request in flight per account; on allows up to 2 in flight. Both modes keep the 250–500 ms gap between request starts and remain conservative; verify with defaults first after a restriction lifts.
- The plugin does not modify Desktop `inferenceModels` / `labelOverride`.
- Legacy `lobsterai/deepseek-flash` keys in `modelNames` / `hiddenModels` migrate to `lobsterai/deepseek-v4.1-flash-1214`.

## Install and development

```bash
magpie plugin add github:magpie-provider-Zey/magpie-lobsterai-auth
```

```bash
npm test       # run tests
npm run check  # syntax check
```

## Provenance and references

- Upstream baseline: `BowlongRise/magpie-lobsterai-auth` 0.4.0.
- Client behavior baseline: attribution fields, client version/UA, capability header scope, and check-in idempotency key follow the official LobsterAI desktop client.
- See [CHANGELOG.md](CHANGELOG.md) for detailed changes, [README.md](README.md) for the Chinese documentation, and [LICENSE](LICENSE) for license terms.

## License

MIT
