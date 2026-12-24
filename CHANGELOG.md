# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.7.5] - 2026-12-24

### 修复

- 对照 `pasze888/magpie-lobsterai-auth` 的 `lobsterai-9.4-parity` 分支吸收的健壮性修复，不改变本地已对齐的 2026.12.17 请求面：
  - 聊天请求头 `x-lobster-user-message` 先替换孤立代理项（U+FFFD），畸形用户文本不再让 `encodeURIComponent` 抛错导致整个请求失败。
  - 401 续期后的重试沿用上一轮的 `traceparent` / `x-lobster-turn-id`；单次可读的流式请求体（`ReadableStream` / 异步可迭代）不重放并补 `duplex: "half"`；请求体被改写时删除旧的 `content-length`。
  - 要求 `off` / `none` 档位而模型没有 `off` 档时回退模型默认档，不再发送未声明的 `off`。
  - 服务端显式 `supportsVideo: false` 时清除先前记住的视频能力（Kimi K3 仍固定为 true）。
  - 粘贴回调输入含 `&` 但不是 `?code=...` 形式时按无法识别报错，不再把整串当授权码。
  - 额度时间戳与积分项一样按北京时间解析：无时区的 `periodEnd` / `subscriptionEndAt` 不再被当成本机时区；纯日期 `YYYY-MM-DD` 的到期日能正确识别为已过期。
  - 签到 `until` 的本地零点按目标时刻实际生效的时区偏移计算（跨夏令时不再差 1 小时）。

### 文档

- 测试：新增 `test/robustness.test.mjs`（10 条）；`node --test` 65/65，`npm run check` 通过。

## [0.7.4] - 2026-12-21

### 修复

- 聊天请求头对齐官方 2026.12.17 客户端的本地 token 代理（`openclawTokenProxy.ts` 的 `buildUpstreamRequestHeaders` 与 `llmUsageContext.ts`）：去掉官方不发的 `sec-fetch-site`、`sec-fetch-mode`、`sec-fetch-dest`、`priority` 四个头；保留 `accept-language`（Chromium 网络栈默认带）以及 `traceparent`、`x-lobster-turn-id`、`x-lobster-user-message`。`x-lobster-session-id` 继续由 `chat.headers` 把 magpie 的会话号传给上游，新增加载钩子用例覆盖会话号清洗、空值与别的 provider。

### 文档

- 测试：`node --test` 55/55，`npm run check` 通过。

## [0.7.3] - 2026-12-21

### 修复

- **「积分余额」钱包窗口只在整笔余额同一时刻到期时写 `runsOutAt`/`runsOut`**：钱包无 limit，部分奖励到期被宿主当成整笔余额到期，路由 pace 被按 100%/距到期小时数重算；部分到期现在只保留在「奖励明细」「最近到期」附注里。新调整笔到期用例，`node --test` 54/54。

## [0.7.2] - 2026-12-21

### 修复

- 已过期的套餐额度池（如「免费体验额度 · 已过期」）改为纯附注文字行：保留 `300 / 300 credits` 的 `display` 与 `unit`，去掉 `used`/`amount`/`limit` 并标记 `aside: true`，宿主无法再反推出 100% 进度条，也不参与主额度或路由；主导额度回到「积分余额」与最早未到期批次的 `runsOutAt`。

### 文档

- 测试：新增过期池 `aside` 与非过期池保持主窗口用例；`node --test`、`npm run check` 通过。

## [0.7.1] - 2026-12-18

### 新增

- `hide_dsh` 选项（默认开）扩展为同时隐去第三方客户端身份：除 DeepSeek Harness / DSH 外，还从系统指令、开发者消息和工具描述中隐去 Claude Code、Claude Agent SDK、Claude、Anthropic、Codex、OpenAI 名称，并识别 `You are a Claude agent, built on Anthropic's Claude Agent SDK` 与 `You are Codex` 等整句；用户消息和工具结果保持原样。选项键名不变，现有开关值继续有效，界面显示名改为「隐去框架与客户端名称（DeepSeek Harness、Claude Code、Codex）」。

### 文档

- 测试：新增两项身份隐去用例；`node --test` 52/52，`npm run check` 通过。

## [0.7.0] - 2026-12-18

### 新增

- 账号级请求闸门：默认同一账号同一时刻只发 1 个上游请求，相邻请求起始间隔 250–500 毫秒随机抖动；SSE 流式响应会一直占用槽位到正文结束或被取消。
- 并发开关 `allow_parallel`（magpie 插件选项，默认关）：关闭时每账号并发 1；打开时每账号最多 2 个请求同时在途，仍保留起始间隔。声明给宿主的 `maxConcurrency` 从 4 降到 2。
- 统一冷却：`40302` 账号限制（不限制 HTTP 载体，402/403/200 均可识别）按服务端恢复时间冷却，且不会被更短的冷却覆盖；`429` 按 `Retry-After` 或 60 秒冷却，`402` 冷却 60 秒，普通 `403` 按 `Retry-After` 或 5 分钟冷却；冷却期间该账号在模型、额度、签到、聊天、续期钩子全部本地拒绝，不再发上游请求。
- 额度与模型目录请求按账号缓存与合并并发：额度 30 秒、模型目录 60 秒；模型目录按当前映射重建；额度读取在套餐接口失败后不再继续请求积分明细。
- 脱敏请求审计：安装副本在 `~/.cache/magpie/lobsterai-audit.log` 记录时间、方法、接口路径、状态码、耗时与截断后的错误，不含查询串、token、用户 ID、提示词或响应正文（`LOBSTERAI_AUDIT_FILE` 可覆盖）；超过 512 KB 轮转。
- 请求头版本对齐官方 2026.12.17 桌面版：`LobsterAI/2026.12.17`、Electron `43.9.2`；Chrome 版本沿用 12.11 的 `150.0.7871.250`（未独立核对）。

### 文档

- 测试：新增 `test/hardening.test.mjs`；`node --test` 50/50，`npm run check` 通过。

## [0.6.0] - 2026-12-18

### 新增

- 用量/概览额度整合：`normalizeQuota` 把 `profile-summary` 的多条活动赠送积分（不同到期日的每日登录奖励）合并为 4 个原生额度窗口：
  - 「积分余额」：全部剩余积分合计，`runsOutAt` 指向最早未到期批次；
  - 套餐额度进度条：免费体验额度/套餐额度，过期标「· 已过期」且不显示未来重置时间；
  - 「奖励明细」摘要行：笔数、合计、最近到期日；
  - 「最近到期」行：按 `Asia/Shanghai` 按日合并最近 3 个到期日。
- 顶层 `balance` 显示合计余额；只使用宿主原生额度卡片，不新增页面、面板或宿主改动。

### 文档

- 测试：新增 `test/usage-credits.test.mjs`；`node --test` 41/41，`npm run check` 通过。

## [0.5.2] - 2026-12-18

### 修复

- 40302 账号限制改为落盘持久化并覆盖全部账号钩子：状态以账号哈希写入 `~/.cache/magpie/lobsterai-restrictions.json`（`LOBSTERAI_RESTRICTION_FILE` 可覆盖），跨网关重启、插件重载和其他 magpie 进程共享；`provider.models`、`usage`、`checkin`、`loader` 聊天与 `auth.refresh` 在恢复时间前全部本地拒绝，0 上游请求。
- 修复 40302 只拦模型目录导致签到等其他钩子仍撞限制接口的问题；签到/额度/聊天响应出现 40302 时也会立即记住限制。结构化 `restrictedUntil` 缺失时从服务端原文解析恢复时间，仍无恢复时间则保守锁定 24 小时；不再使用 5 分钟短冷却。
- 测试：新增持久化、原文时间解析、签到 40302 记忆与全钩子零网络用例；`node --test` 35/35，`npm run check` 通过。

## [0.5.1] - 2026-12-18

### 修复

- 模型目录 HTTP 403 业务码 `40302`（`accountAccess.state=TEMP_RESTRICTED`）：保留兜底目录，把服务端限制原文、恢复时间和业务码作为 `magpie.fellBackWhy` 展示给 magpie；按 `restrictedUntil` 退避，期间不重复请求账号接口；不标记 `signIn: expired`。
- 上下文窗口对齐官方公开模型目录（2026-12-18 实读 23 个文本模型）：`deepseek-v4.1-flash-1214` 由 400K 改为服务端授权上限 1,000,000（默认 400K，可选 400K/600K/800K/1M）；`qwen4-max` 从 0 改为 400,000；新增 `glm-5.4`、`MiniMax-M4` 兜底（400,000）。
- 低于 1M 的模型按最终 `limit.context` 自动写 `tag`（`400K`、`262K`、`256K`），弥补宿主只给 ≥1M 画上下文徽章；配置迁移会刷新旧静态 `limit` 并移除过期的 `<1M` 标签。
- 测试：新增 `test/restriction-catalog.test.mjs`（6 项），覆盖 40302 解析/退避、模型上下文与 tag、配置迁移；`node --test` 33/33，`npm run check` 通过。

## [0.5.0] - 2026-12-17

### 新增

- 公开模型 id：`deepseek-flash` → `deepseek-v4.1-flash-1214`（DeepSeek V4.1 Flash 1214），`doubao-seed-2-1-pro-260915` → `doubao-seed-2-1-pro`（Doubao-Seed-2.1-Pro）。对外不再显示上游 raw id；请求体发出前映射回 raw id。
- JSON / SSE 响应 `model` 回显归一：只改写与本次请求等价的别名（含 `deepseek-flash-youdaoinner` 等已知别名），真实换模型和未知标签透传。
- 本地图标 `assets/icon.svg` + `lib/icon.mjs`（data URI），不再依赖远程图片。
- 测试覆盖公开 id、请求映射、响应回显、配置迁移、签到错误码与重试。

### 修复

- 签到：HTTP 403 不再误判为登录过期；只有 401 或 `51102/40100/40101` 判过期。`51106` 重试遇到 `51104` 按已签到处理；同一账号并发签到合并；空成功响应报错。
- 刷新：`auth.refresh` 与粘贴 token 验证走统一续期协调（并发合并、rotated 缓存）。
- 模型：保留已有名称不被上游 raw 名称覆盖；`contextWindowOptions` 只接受 400K–1M 整数；`agenticReady:false` 时关闭工具调用；无思考档位不声明推理。
- JSON 请求缺省补 `Content-Type: application/json`。

### 文档

- README / README.en 重写为组织私库版本，删除过时安装与 npm 链接。

## [0.4.0] - 2026-11-22

- 上游基线：新增粘贴回调登录、state 校验。更早记录见上游仓库。

## 2026-12-17 本地改造（合入 0.5.0）

- 反指纹基线（0.4.0 本地补丁）：官方 2026.12.11 归因字段、客户端版本/UA、能力头范围、签到幂等键。
- 本次新增：公开 id 与回显归一、签到/刷新/模型元数据修复。验证：`node --test` 27/27，`npm run check` 通过；受限账号未发真实请求。
