# 更新日志

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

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
