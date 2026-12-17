<div align="center">

<img src="assets/icon.svg" width="96" alt="LobsterAI">

# LobsterAI for magpie

### LobsterAI plan models in magpie: browser sign-in, token renewal, real credit usage and daily check-in.

[![version](https://img.shields.io/badge/version-0.5.0-111111)](CHANGELOG.md)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>Private repository · invited members only · based on <code>BowlongRise/magpie-lobsterai-auth</code> 0.4.0 · maintained by <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> Unofficial plugin, not affiliated with NetEase Youdao. LobsterAI asks users not to relay quota through third-party plugins; using this plugin may lead to account restrictions. It does not bypass risk controls or captchas.

Connect [magpie](https://usemagpie.ai) to LobsterAI. Provider id: `lobsterai`; models appear as `lobsterai/<public model id>`.

## Models

- Reads `GET /api/models/available` after sign-in and follows the account's available models.
- Only public model ids are exposed. Upstream raw ids stay inside the plugin and are restored before requests. Equivalent `model` echoes in JSON and SSE responses are rewritten to the public id; real model switches and unknown labels pass through.
- Context options accept integers from 400K to 1M. Models with `agenticReady:false` or `supportsToolCalling:false` do not advertise tool calls; models without thinking levels do not advertise reasoning variants.
- Public mappings: `deepseek-flash` → `deepseek-v4.1-flash-1214` (DeepSeek V4.1 Flash 1214), `doubao-seed-2-1-pro-260915` → `doubao-seed-2-1-pro` (Doubao-Seed-2.1-Pro).

## Sign-in and behavior

- Browser sign-in, paste-callback sign-in, and manual access/refresh token sign-in.
- Shared refresh coordination per account; enterprise headers supported.
- Desktop-compatible client headers (2026.12.11) limited to model discovery and `/api/proxy/*`; attribution query/body uses the official `firstKeyfrom/latestKeyfrom/uuid/userId/version` fields.
- Quota combines plan pool and campaign credits. A plain 403 is not treated as an expired login.
- Daily check-in handles `configRevision` mismatch and duplicate claims; concurrent check-ins for the same account are coalesced.
- `hide_dsh` (default on) removes the DeepSeek Harness name from system instructions and tool descriptions; it does not guarantee account safety.

## Install

```bash
magpie plugin add github:magpie-provider-Zey/magpie-lobsterai-auth
```

Development:

```bash
npm test
npm run check
```

## Evidence

- 2026-12-17: `node --test` 27/27 pass; `npm run check` passes.
- No live request was made to the restricted account during this change; live UI acceptance is left for Zey after the restriction window.
- Upstream baseline: `BowlongRise/magpie-lobsterai-auth` 0.4.0. See [CHANGELOG.md](CHANGELOG.md).

## License

MIT
