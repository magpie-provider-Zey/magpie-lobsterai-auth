<div align="center">

<img src="assets/icon.svg" width="96" alt="LobsterAI">

# LobsterAI for magpie

### 用 LobsterAI 账号在 magpie 里使用套餐模型：浏览器登录、自动续期、真实积分额度与每日签到。

[![version](https://img.shields.io/badge/version-0.5.0-111111)](CHANGELOG.md)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>私人仓库 · 仅限受邀成员使用 · 基于 <code>BowlongRise/magpie-lobsterai-auth</code> 0.4.0 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与网易有道没有隶属关系。LobsterAI 的账号提示要求不要通过第三方插件转接额度，使用本插件可能导致账号受限；插件不会绕过风控或验证码。

把 [magpie](https://usemagpie.ai) 接到网易有道 LobsterAI（有道龙虾）。插件 id：`lobsterai`，模型显示为 `lobsterai/<公开模型 id>`。

## 模型目录

- 登录后读取 `GET /api/models/available`，跟随账号实际可用的套餐模型；读取失败时保留已有列表或静态兜底。
- 对外只使用公开模型 id。上游真实 id 保存在插件内部，请求发往上游前自动换回 raw id；响应里等价的 `model` 回显（含 SSE）会改回公开 id，真实换模型和未知标签原样透传。
- 模型名与上下文窗口来自上游目录；`contextWindowOptions` 只接受 400K–1M 的整数值。`agenticReady:false` 或 `supportsToolCalling:false` 时不会声明工具调用；没有思考档位的模型不会声明推理档位。

| 公开模型 id | 显示名 | 说明 |
|---|---|---|
| `deepseek-v4.1-flash-1214` | DeepSeek V4.1 Flash 1214 | 对应上游 `deepseek-flash`；2026-12-15 模型实验室指纹判为 1214 |
| `doubao-seed-2-1-pro` | Doubao-Seed-2.1-Pro | 对应上游 `doubao-seed-2-1-pro-260915` |
| 其余模型 | 上游显示名 | 公开 id 与上游 id 相同，例如 `qwen4-max`、`kimi-k3`、`glm-5.3` |

## 登录

- **浏览器登录**：打开官方登录页，回调到本机临时端口换取 access / refresh token。
- **粘贴回调地址**：适用于 Docker、服务器或远程浏览器环境。
- **Token（高级）**：直接粘贴已有 access / refresh token；验证通过后保存。
- 自动续期：请求前检查 JWT 过期时间，同一账号并发续期合并为一次；续期后的 token 写入账号库。
- 企业账号会携带 `X-LobsterAI-Account-Mode` 与 `X-LobsterAI-Enterprise-Id`。

## 请求与额度

- 客户端版本、UA、能力头和请求追踪头按 2026.12.11 桌面客户端行为发送；能力头只发给模型目录和 `/api/proxy/*`，额度、资料、活动接口不带。
- 请求体中的公开模型 id 在发出前映射为上游 raw id；JSON 请求缺省补 `Content-Type: application/json`。
- 响应 `model` 回显归一：只改写与本次请求等价的别名，不掩盖真实换模型。
- 积分用量合计套餐池与签到/活动赠送积分，在账号卡片和 `magpie quota` 中显示；登录失效（401 / 明确过期码）才标记 `signIn: expired`，普通 403 不误判。
- 每日签到：`auth.checkin` 读取活动槽位、上下文与 `configRevision`；同一账号并发签到合并；`51106` 版本变化后重读上下文重试，第二次遇到 `51104` 按已签到处理；只有 `401` 或明确过期码才判定登录过期。

## 安装

```bash
magpie plugin add github:magpie-provider-Zey/magpie-lobsterai-auth
```

本地开发：

```bash
npm test
npm run check
```

## 配置与选项

- 账号设置里可开关 `hide_dsh`（默认开）：从系统指令和工具描述中隐去 DeepSeek Harness 名称。该选项不能保证避免账号受限。
- 不修改 Desktop 的 `inferenceModels` / `labelOverride`；凭据由 magpie 管理，插件不读取或导出其他账号凭据。
- 旧版 `lobsterai/deepseek-flash` 的 `modelNames` 配置会迁移到公开 id `lobsterai/deepseek-v4.1-flash-1214`。

## 验证与来源

- 2026-12-17：`node --test` 27 项通过；`npm run check` 通过。覆盖公开 id 映射、请求 raw 回写、JSON/SSE 回显、真实换模型透传、签到 403/51102/51106→51104 和配置迁移。
- 本次改造未向受限账号发起任何真实请求；真机验收在账号解禁后由 Zey 在 magpie 窗口完成。
- 上游基线：`BowlongRise/magpie-lobsterai-auth` 0.4.0；详细改动见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

MIT
