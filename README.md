<div align="center">

<img src="assets/icon.svg" width="104" alt="LobsterAI">

# LobsterAI for magpie

### 用 LobsterAI 账号在 magpie 里使用套餐模型：浏览器登录、动态模型目录、思考档位、自动续期、真实积分额度与每日签到。

[![version](https://img.shields.io/badge/version-0.7.1-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-23%20fallback-6ea8fe)](#模型目录)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>BowlongRise/magpie-lobsterai-auth</code> 0.4.0 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与网易有道没有隶属关系。LobsterAI 的账号提示要求不要通过第三方插件转接额度；使用本插件可能导致账号受限。插件不会绕过风控、验证码或人脸验证。

把 [magpie](https://usemagpie.ai) 接到网易有道 LobsterAI（有道龙虾）。插件 id 为 `lobsterai`，模型在 magpie 里显示为 `lobsterai/<公开模型 id>`。插件只使用 LobsterAI 自己的账号、官方登录流程和模型接口，不读取、迁移或借用其他账号凭据。

## 模型目录

登录后读取 `GET /api/models/available`，按账号实际可用模型刷新列表；接口失败时保留已有列表或退回静态兜底表。虚拟模型 `yd-fast`、`yd-ultra` 不进入列表。

对外只暴露公开模型 id，上游 raw id 留在插件内部：

| 公开模型 id | 显示名 | 上游 raw id | 说明 |
|---|---|---|---|
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | `deepseek-flash` | 2026-12-15 模型实验室指纹判为 1214；默认 400K，服务端可选最高 1M，Magpie 报 1M |
| `doubao-seed-2-1-pro` | Doubao-Seed-2.1-Pro | `doubao-seed-2-1-pro-260915` | 去掉上游日期后缀 |
| `deepseek-v4-pro` | DeepSeek-V4-Pro | 同 id | 1M 上下文 |
| `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` | DeepSeek-V4-Flash / Vision Exp | 同 id | 官方公开目录默认 400K |
| `glm-5.4` / `MiniMax-M4` | 同名 | 同 id | 2026-12-18 官方公开目录新增；400K 兜底 |
| `qwen4-max` / `qwen3.8-max` / `qwen3.8-flash` / `qwen3.8-omni-flash` | 同名 | 同 id | Qwen 系列 |
| `glm-5.3-flashx` / `glm-5.3-flash` / `glm-5.3` / `glm-5.2` | 同名 | 同 id | GLM 系列 |
| `kimi-k3.1-pro` / `kimi-k3.1-pro-highspeed` / `kimi-k2.8-preview` / `kimi-k3` | 同名 | 同 id | Kimi K3 固定思考契约 |
| `MiniMax-M3.1-Flash` / `MiniMax-M3` | 同名 | 同 id | MiniMax 系列 |
| `qwen3.7-max` / `qwen3.7-plus` | 同名 | 同 id | Qwen 系列 |

模型元数据规则：

- 名称优先使用本地已知名称或上游 `modelName` / `name`；服务端刷新不会把用户已有的显示名改回 raw 名称。
- 上下文窗口取 `contextWindowOptions` 中 400K–1M 的整数最大值；没有合规选项时回退 `contextWindow` 或静态值。静态兜底值对齐官方公开 `GET /api/models/pricing-catalog`（2026-12-18 实读 23 个文本模型）：`deepseek-flash` 官方默认 400K、可选档位 400K/600K/800K/1M，静态兜底报授权上限 1,000,000；`qwen4-max` 400,000；`glm-5.4` / `MiniMax-M4` 400,000。输出上限取 `maxTokens`，静态兜底 32,768，Kimi K3 固定 1,048,576（官方客户端默认值一致）。
- 宿主只给 ≥1M 上下文画徽章；低于 1M 的模型由插件写 `tag`（如 `400K`、`262K`、`256K`）显示在名字旁，随最终 `limit.context` 自动生成。
- `supportsImage` / `supportsVideo` 决定输入模态；`agenticReady:false` 时关闭 `tool_call` / `toolcall`。
- 思考档位来自 `thinkingConfig` 或静态表；没有档位的模型不声明推理能力，也不给 `variants`。
- 请求体中的公开模型 id 在发往上游前换回 raw id；响应里的 `model` 只改写与本次请求等价的别名（含 `deepseek-flash-youdaoinner`、`deepseek-flash-tx-youdaoinner`、`deepseek-v4.1-flash` 等），真实换模型和未知标签原样透传。
- JSON 与 SSE 共用同一回显逻辑；SSE 未改写帧逐字节保留。

## 登录与账号

`magpie plugin login lobsterai` 提供三种方式：

1. **浏览器登录**：打开 LobsterAI 官方登录页，回调到本机临时端口，自动换取 access / refresh token。state 不匹配、缺少 code 会直接报错。
2. **粘贴回调地址**：适合 Docker、远程服务器或 `127.0.0.1` 回调无法直达的环境；粘贴完整回调 URL 或其中的 `code`。
3. **粘贴 Token（高级）**：手动填入 access token，可选 refresh token；会先调用模型目录接口验证。

续期与账号行为：

- 请求前检查 JWT 过期时间（提前 2 分钟）；到期前 5 分钟可由 magpie 调用 `auth.refresh`。
- 同一账号并发续期合并为一次请求；续期后的 access / refresh 写回 magpie 账号库，并缓存最近轮换的 token 60 秒，避免并发请求互相顶掉。
- 企业账号携带 `X-LobsterAI-Account-Mode: enterprise` 与 `X-LobsterAI-Enterprise-Id`。
- 多账号按 magpie 账号作用域隔离，不把一个账号的 token 用到另一个账号。

## 请求链路与客户端协议

- 基础地址：`https://lobsterai-server.youdao.com`；模型代理：`/api/proxy/v1`。
- 客户端版本与 UA 按 2026.12.17 公开桌面版：`LobsterAI/2026.12.17`、Electron `43.9.2`；Chrome 版本沿用 12.11 的 `150.0.7871.250`（未能独立核对）；按平台选择 Windows / macOS / Linux UA。
- 账号级请求闸门：默认同一账号同一时刻只发 1 个上游请求，相邻请求起始间隔 250–500 毫秒随机抖动；SSE 流从请求到正文结束/取消都占用槽位。插件选项 `allow_parallel` 打开后每账号最多 2 个请求同时在途，仍保留间隔；同时声明给宿主的 `maxConcurrency` 为 2。
- 统一冷却：`40302` 账号限制（402 / 403 / 200 响应均可识别）按服务端恢复时间冷却，且不被更短冷却覆盖；`429` 按 `Retry-After` 或 60 秒冷却，`402` 冷却 60 秒，普通 `403` 按 `Retry-After` 或 5 分钟冷却；冷却期间该账号所有钩子本地拒绝。
- 额度与模型目录按账号缓存并合并并发请求（额度 30 秒、目录 60 秒）；额度读取在套餐接口失败后不再请求积分明细。
- 安装副本写脱敏请求审计 `~/.cache/magpie/lobsterai-audit.log`（时间、方法、路径、状态码、耗时、截断错误；不含查询串、token、用户 ID 或正文；`LOBSTERAI_AUDIT_FILE` 可覆盖，512 KB 轮转）。
- 归因参数和登录/刷新请求体使用官方字段：`firstKeyfrom`、`latestKeyfrom`、`uuid`、`userId`、`version`；不发送 `keyfrom=magpie`。
- 能力头 `X-LobsterAI-Client-Capabilities` 与版本头只发给 `/api/models/available`、`/api/model-presets/*`、`/api/proxy/*`；额度、资料和活动接口不带。
- 模型目录使用归因 query；`/api/user/quota` 不带归因；`/api/user/profile-summary` 带归因 query。
- 聊天请求补充 `traceparent`、`x-lobster-turn-id`、`x-lobster-user-message`（首条用户消息前 200 字符 URL 编码），以及 `accept-language`、`sec-fetch-*`、`priority` 头；只保留官方客户端行为，不注入 magpie 标记。
- JSON 请求缺少 `Content-Type` 时补 `application/json`。
- 401 时自动刷新一次并重试原请求；重试仍失败返回 `X-Magpie-Sign-In: kept`，不直接判定账号失效。
- 模型目录或签到等接口返回 HTTP 403 且业务码 `40302` / `data.accountAccess.state=TEMP_RESTRICTED` 时，不当作登录过期：保留兜底目录，把服务端原文与业务码作为 magpie 的 `fellBackWhy` 显示；按服务端 `restrictedUntil`（缺字段时从原文恢复时间解析）做账号级持久化退避，状态以账号哈希写入本地文件，跨进程/重启/插件重载共享；退避期间 `provider.models`、`usage`、`checkin`、`loader` 聊天与 `auth.refresh` 全部本地拒绝，不再请求该账号。
- 模型请求错误响应不修改正文与状态码，只保留 `retry-after` / `retry-after-ms`。

## 额度与每日签到

### 额度

- 套餐额度读取 `GET /api/user/quota`；活动赠送积分读取 `GET /api/user/profile-summary` 的 `creditItems`，两者在 `normalizeQuota` 中合并成账号卡片和 `magpie quota` 的额度窗口。
- 多条不同到期日的赠送积分合并为 4 行原生窗口：积分余额（含最早到期提示）、套餐额度进度条（过期标「已过期」）、奖励明细摘要（笔数·合计·最近到期）、最近到期（最近 3 个到期日按日合并）；不新增自定义页面或面板。
- 余额、总量、套餐等级分别显示；读取失败时返回已有窗口或明确错误，不把失败伪装成 0。
- 只把 `401` 或明确过期业务码当作登录失效；普通 `403` 不标记 `signIn: expired`。

### 每日签到

`auth.checkin` 复刻桌面端活动接口：

1. `GET /api/client-activities/slot?placement=desktop_sidebar&clientVersion=2026.12.17&containerApiVersion=2&platform=...`
2. 读取 `GET /api/client-activities/<activityCode>/context?configRevision=N`
3. `POST /api/client-activities/<activityCode>/actions/check_in`，请求体带 `configRevision`、`idempotencyKey: daily-check-in-<uuid>`、空 `payload`。

处理规则：

- 同一账号并发签到合并为一次请求，避免重复领取。
- 已领取返回 `outcome: "done"`；活动不在进行中或不是每日签到返回 `inactive`。
- `configRevision` 不匹配（`51106`）时重读上下文后重试一次；第二次遇到已领取（`51104`）按已签到处理。
- 登录问题只认 `401`、`51102`、`40100`、`40101`；HTTP 403 按普通失败返回。
- 成功响应缺少 `result` 与 `context` 时抛错，不伪造“已签到”。
- `until` 按活动时区（默认 `Asia/Shanghai`）计算下一个本地零点。

## 安装与配置

```bash
magpie plugin add github:magpie-provider-Zey/magpie-lobsterai-auth
```

本地开发与检查：

```bash
npm test          # 52 项测试
npm run check     # 所有源码语法检查
```

插件选项：

- `hide_dsh`（默认开）：从系统指令、开发者消息和工具描述中隐去 DeepSeek Harness / DSH，以及 Claude Code、Claude Agent SDK、Claude、Anthropic、Codex、OpenAI 等第三方客户端与厂商标识；用户消息和工具结果保持原样。该选项不改变账号风控判断，也不能保证避免受限。
- `allow_parallel`（默认关）：关闭时同一账号同一时刻只发 1 个请求；打开时最多 2 个请求同时在途。两种模式都保留 250–500 毫秒的请求起始间隔，仍属保守设置；账号刚解除限制时先用默认设置验证。
- 不修改 Desktop 的 `inferenceModels` / `labelOverride`；凭据由 magpie 管理。
- 旧版 `lobsterai/deepseek-flash` 的 `modelNames` / `hiddenModels` 配置会迁移到 `lobsterai/deepseek-v4.1-flash-1214`。

## 错误处理与已知限制

- 浏览器/粘贴登录、Token 验证失败时返回原始错误信息，不吞掉业务码。
- 模型目录请求失败时使用缓存或静态表；目录与回显逻辑不修改真实换模型。
- 账号被服务端临时限制（`40302`）时，模型目录退回静态表，且所有账号钩子在恢复时间前不再发请求；插件不绕过限制；恢复时间以服务端 `restrictedUntil` 或原文恢复时间为准。持久化文件默认在 `~/.cache/magpie/lobsterai-restrictions.json`，可用 `LOBSTERAI_RESTRICTION_FILE` 覆盖；无恢复时间时保守锁定 24 小时。
- 签到、额度接口的 HTTP 403 不再误判为登录过期；只有明确登录错误才让 magpie 标记账号失效。
- 静态上下文的 `MiniMax-M4` 目前取官方公开目录默认 400K；其鉴权目录 `contextWindowOptions` 因账号受限未实测，解限后由 `/api/models/available` 自动覆盖。
- 受限于 LobsterAI 服务端协议：没有公开的模型指纹接口，`deepseek-flash` 的 1214 结论来自本地模型实验室行为指纹与历史实测，不是官方声明。
- 本次改造没有绕过任何风控或验证码；受限账号未进行真实聊天/签到/登录测试。

## 验证记录与来源

- 2026-12-18（晚三）：0.7.1 身份隐去扩展。`node --test` 52/52 通过；`npm run check` 通过；新增用例覆盖隐藏 DeepSeek Harness、Claude Code / Claude Agent SDK / Anthropic、Codex / OpenAI 于系统指令、开发者消息和工具描述，用户消息与工具结果不变，关闭开关只保留原有整句改写。
- 2026-12-18（晚二）：0.7.0 加固。`node --test` 50/50 通过；`npm run check` 通过；覆盖默认串行与并发 2、请求间隔、SSE 占槽、非流式响应释放槽位、402/403/429/40302 冷却且不降级、额度失败不请求明细、额度/目录缓存去重、审计脱敏、插件选项与 `maxConcurrency=2`。重启 magpie 后真实宿主加载核对：`/api/providers` 返回 `pluginConcurrency=2`，插件选项含 `hide_dsh` 与 `allow_parallel`（中文标签「允许并发请求」，置顶）；19:30:55 恢复后调用宿主登录态额度接口一次，产生 3 条脱敏审计（quota 200、profile-summary 200、models/available 200），第二轮调用未增加额度请求（命中缓存）。真实聊天并发行为与并发开关打开态未在真实请求下验证。
- 2026-12-18（晚）：`node --test` 41/41 通过；`npm run check` 通过；安装副本已同步且 `/api/plugin-panels`、`/api/plugin-pages` 不再列出 LobsterAI 自定义页面或面板。额度合并只由宿主原生卡片渲染；受限账号（40302）下成功态未在 GUI 实拍，合并结果用缓存数据与单测核对。
- 2026-12-18：`node --test` 33/33 通过；`npm run check` 通过。新增：403/40302 账号限制解析与退避、模型上下文与 <1M `tag` 校验、配置迁移刷新旧 `limit`/`tag`。只读探测：`/api/models/available` 对该账号返回 HTTP 403 `code=40302`（`TEMP_RESTRICTED`，`restrictedUntil=2026-12-18T11:30:49.513Z`），最小化 Bearer 请求结果相同；匿名请求 401 `40100`；`/api/user/quota` 与 `/api/user/profile-summary` 仍为 200 `code=0`。公开 `GET /api/models/pricing-catalog` 200 `code=0`，23 个文本模型用于核对静态上下文。
- 2026-12-17：`node --test` 27/27 通过；`npm run check` 通过；安装目录测试同样通过。覆盖公开 id 映射、请求 raw 回写、JSON/SSE 回显、真实换模型透传、配置迁移、签到 `403` / `51102` / `51106→51104`、续期协调、上下文选项过滤与 `agenticReady`。
- 2026-12-17 本地反指纹基线来自 LobsterAI 2026.12.11 桌面端源码核对：归因字段、客户端版本/UA、能力头范围、签到幂等键。
- 上游基线：`BowlongRise/magpie-lobsterai-auth` 0.4.0；详细变更见 [CHANGELOG.md](CHANGELOG.md)。英文说明见 [README.en.md](README.en.md)。

## 许可

MIT
