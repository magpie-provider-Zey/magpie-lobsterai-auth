# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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
