<div align="center">

<img src="assets/icon.svg" width="104" alt="LobsterAI">

# LobsterAI for magpie

### LobsterAI plan models in magpie: browser sign-in, dynamic catalog, thinking levels, token renewal, real credit usage and daily check-in.

[![version](https://img.shields.io/badge/version-0.5.1-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-23%20fallback-6ea8fe)](#models)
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
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | `deepseek-flash` | Fingerprinted as 1214 by the local model lab on 2026-12-15 |
| `doubao-seed-2-1-pro` | Doubao-Seed-2.1-Pro | `doubao-seed-2-1-pro-260915` | Date suffix hidden |
| `deepseek-v4-pro`, `deepseek-v4-flash`, `qwen4-max`, `qwen3.8-max`, `qwen3.8-flash`, `glm-5.3-flash`, `glm-5.3`, `kimi-k3.1-pro`, `kimi-k3`, `MiniMax-M3`, and others | Same as id | Same as id | Static fallback; live catalog replaces it |

- Context options accept only integers in the 400K–1M range; output limits come from `maxTokens` (Kimi K3 is 1,048,576). The static fallback is aligned with the official public `GET /api/models/pricing-catalog` (23 text models read on 2026-12-18): `deepseek-flash` defaults to 400K with selectable 400K/600K/800K/1M, and the plugin reports the authorized ceiling 1,000,000; `qwen4-max` is 400,000; `glm-5.4` and `MiniMax-M4` are 400,000.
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
- `auth.refresh` is called up to 5 minutes before expiry; concurrent refreshes for one account are coalesced, rotated tokens are cached briefly, and new access/refresh tokens are written back to magpie.
- Enterprise accounts send `X-LobsterAI-Account-Mode: enterprise` and `X-LobsterAI-Enterprise-Id`.
- Multi-account isolation follows magpie account scopes.

## Request behavior

- Base URL: `https://lobsterai-server.youdao.com`; model proxy: `/api/proxy/v1`.
- Client version and UA follow the public 2026.12.11 desktop build (`LobsterAI/2026.12.11`, Chromium `150.0.7871.250`, Electron `43.5.0`).
- Attribution query/body uses the official fields: `firstKeyfrom`, `latestKeyfrom`, `uuid`, `userId`, `version`; no `keyfrom=magpie`.
- Capability and client-version headers apply only to `/api/models/available`, `/api/model-presets/*`, and `/api/proxy/*`; quota, profile, and activity calls do not carry them.
- Chat requests send the official trace headers (`traceparent`, `x-lobster-turn-id`, `x-lobster-user-message` clipped to 200 characters), plus `accept-language`, `sec-fetch-*`, and `priority`.
- JSON requests default to `Content-Type: application/json`.
- A 401 triggers one token refresh and retry; if the retry still fails, the response is marked `X-Magpie-Sign-In: kept` instead of immediately treating the account as expired.
- An HTTP 403 with business code `40302` / `data.accountAccess.state=TEMP_RESTRICTED` is not treated as an expired sign-in: the static catalog is kept, the server message and code are shown as magpie's `fellBackWhy`, and the account is not asked again before `restrictedUntil`.
- Model error responses keep upstream status and body; `retry-after` / `retry-after-ms` are preserved.

## Quota and daily check-in

- Quota reads `/api/user/quota` and merges campaign credits from `/api/user/profile-summary` (`creditItems`) into magpie's account card and `magpie quota`.
- Only `401` or explicit expired business codes mark `signIn: expired`; an ordinary `403` does not.
- Daily check-in follows the desktop activity flow: slot lookup (`placement=desktop_sidebar`, `containerApiVersion=2`), context read, then `POST /api/client-activities/<activityCode>/actions/check_in` with `configRevision`, `idempotencyKey: daily-check-in-<uuid>`, and empty `payload`.
- Concurrent check-ins per account are coalesced and return one result.
- Already claimed returns `done`; inactive or non-daily activities return `inactive`.
- On `configRevision` mismatch (`51106`), the context is re-read and the action is retried once; a second `51104` is treated as already claimed.
- Login expiry is recognized only for `401`, `51102`, `40100`, `40101`; a plain HTTP 403 is a normal failure.
- A success body without `result` or `context` raises an error instead of reporting a fake claim.
- `until` is computed from the activity timezone (default `Asia/Shanghai`).

## Configuration

- Option `hide_dsh` (default on): removes the DeepSeek Harness name from system instructions and tool descriptions. It does not guarantee account safety.
- The plugin does not modify Desktop `inferenceModels` / `labelOverride`.
- Legacy `lobsterai/deepseek-flash` keys in `modelNames` / `hiddenModels` migrate to `lobsterai/deepseek-v4.1-flash-1214`.

## Install and development

```bash
magpie plugin add github:magpie-provider-Zey/magpie-lobsterai-auth
```

```bash
npm test       # 33 tests
npm run check  # syntax check
```

## Evidence and provenance

- 2026-12-18: `node --test` 33/33 pass; `npm run check` passes. Read-only probes: `/api/models/available` returned HTTP 403 `code=40302` (`TEMP_RESTRICTED`, `restrictedUntil=2026-12-18T11:30:49.513Z`) for this account, the same with a minimal Bearer-only request; anonymous returned 401 `40100`; `/api/user/quota` and `/api/user/profile-summary` still returned 200 `code=0`; public `GET /api/models/pricing-catalog` returned 200 `code=0` with 23 text models.
- 2026-12-17: `node --test` 27/27 pass; `npm run check` passes; the installed copy passes the same suite. Coverage includes public ids, raw request mapping, JSON/SSE echo, real-model passthrough, config migration, check-in `403` / `51102` / `51106→51104`, refresh coordination, context option filtering, and `agenticReady`.
- Anti-fingerprint baseline was checked against the LobsterAI 2026.12.11 desktop client: attribution fields, client version/UA, capability header scope, and check-in idempotency key.
- No live chat, check-in, or login request was sent to the restricted account during this change.
- Upstream baseline: `BowlongRise/magpie-lobsterai-auth` 0.4.0. See [CHANGELOG.md](CHANGELOG.md) and [README.md](README.md).

## License

MIT
