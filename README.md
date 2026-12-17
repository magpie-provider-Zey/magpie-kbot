<div align="center">

<img src="assets/icon.png" width="112" alt="夸克 Kbot">

# magpie-kbot

### 把夸克 Kbot 接入 magpie，运行期纯 HTTP：聊天、工具调用、模型目录与额度。

</div>

把夸克 Kbot 接入 magpie，运行期纯 HTTP。provider id 为 `kbot`，当前本地版本为 0.3.12 的打磨副本。

> 上游仓库 `github.com/baijiu666/magpie-kbot` 在 2026-12-17 返回 404，本插件在本机冻结维护；下面的安装命令仅作历史记录，当前请使用补丁集 `plugin-patches/magpie-kbot` 重放。

## 安装

```bash
magpie plugin add github:baijiu666/magpie-kbot
```

插件被更新/重装冲掉后，在 PowerShell 7 下用本地补丁集重放：

```powershell
& E:\Claude\.code\run.ps1 -Script E:\Claude\.code\magpie-runtime\plugin-patches\magpie-kbot\reapply.ps1 -ArgumentsJson '["-DryRun"]'
& E:\Claude\.code\run.ps1 -Script E:\Claude\.code\magpie-runtime\plugin-patches\magpie-kbot\reapply.ps1
```

## 能力

- 聊天流式/非流式、工具调用、`reasoning_content` 与 `reasoning` 双写。
- 模型目录运行时拉取；目录缓存 300 秒，失败时保留 last-good 快照短时兜底（300 秒），冷启动失败才报错。
- 5 小时与 7 天额度窗口、套餐名；额度缓存 60 秒。
- 浏览器登录（本地扫码/手机号短信页）、从本机导入、导出账号。
- 聊天流首包 60 秒、空闲 120 秒超时；429/403 风控按账号冷却与指数退避。
- 403 错误按风控/内容过滤/权限分类并给中文 hint；错误文本统一脱敏。
- 响应 `model`（流式每帧、收尾 usage 帧与非流式 JSON）统一回写为请求的公开模型 id（目录 id，去 `kbot/` 前缀，大小写/显示名/别名等价），不透传上游 raw id。

## 模型目录

目录由上游 `GET /harness/models` 运行时拉取；同 id 重复行聚合（上下文/输出取最大、推理档位并集、名称取首个非占位）。能力按家族匹配，新增日期后缀自动继承。

- 上下文显示：真实上下文 ≥ 1,000,000 的模型 `limit.context` 统一写 1,000,000，前端显示 1M；不足 1M 保留真实值并写模型 `tag`（`Math.round(context/1000)+"K"`，如 `229K`、`197K`）。上游 tag 里已有的上下文 K 片段（如 `229K`、`上下文 · 229K`）先剥离，其余 tag 合并为 `K · 原tag` 并按代理对安全截断到 16 字以内；1M 模型不加上下文 tag，保留上游非上下文 tag。
- 显示名包含公开 id 的字母数字（与前端 `rawId` 规则一致）；上游名称缺少的日期后缀自动补齐（如 `DeepSeek-v4.1-flash 1017`）。
- 目录只列可用模型：剔除上游 `show:false`（`disabled`）与 `UNAVAILABLE_MODEL_IDS`；过滤结果为空时回退完整原目录；上游没有逐模型权限/套餐字段，当前 7 个模型实测全部可调用；不贴可用性标签。

| 模型 id | 显示名 | 上下文 | tag | 输出上限 | 能力与特例 |
|---|---|---:|---|---:|---|
| `qwen3.8-flash` | Qwen3.8-Flash | 1,000,000 | — | 128,000 | 推理（low/medium/xhigh）、工具、图片 |
| `qwen3.8-max` | Qwen3.8-Max | 1,000,000 | — | 65,536 | 推理、工具、图片；输出上限按实测 64K 截断 |
| `deepseek-v4-pro` | DeepSeek-V4-Pro | 1,000,000 | — | 384,000 | 推理（high/max）、工具；实测到 32K |
| `deepseek-v4.1-flash-1017` | DeepSeek-v4.1-flash 1017 | 1,000,000 | — | 384,000 | 推理（low/high/max）、工具、图片 |
| `glm-5.3` | glm-5.3 | 1,000,000 | — | 131,072 | 推理（low/high/max）、工具；不支持图片 |
| `kimi-k2.7-code` | kimi-k2.7-code | 229,376 | 229K | 16,384 | 工具、图片；`tool_choice=required` 归一为 `auto` |
| `MiniMax-M2.5` | MiniMax-M2.5 | 196,608 | 197K | 32,768 | 工具；对象形式 `tool_choice` 归一为 `required` |

- 模型家族规则、能力、输出上限、`tool_choice` 特例、别名表（`MODEL_ALIASES`）与不可用名单（`UNAVAILABLE_MODEL_IDS`）集中在 `src/models.mjs`，`chat.mjs` 不重复定义。
- 目录外模型 id 与 `disabled` 模型的请求仍原样交上游判定；可用性过滤只作用于 `provider.models` 列表。默认别名与不可用名单为空。
- 响应 `model` 回显规则见 `docs/protocol.md`。

## 文件对照

| 路径 | 职责 |
|---|---|
| `index.mjs` | 插件入口：config/auth/provider 钩子、账号缓存、目录与额度缓存、续期锁、请求门控接入 |
| `src/chat.mjs` | 请求归一（消息/工具/tool_choice）、响应 `model` 回显、流式/非流式转发、冷却门控 |
| `src/harness.mjs` | 签名请求、目录/额度读取、聊天流解析、首包/空闲超时、错误分类与中文 hint |
| `src/models.mjs` | 模型家族单源规则、目录归一、别名/不可用名单、回显解析、目录缓存与 last-good |
| `src/protocol.mjs` | SSE 帧与错误响应编码、`reasoning` 双写、错误消息脱敏 |
| `src/redact.mjs` | 错误文本与响应头凭据脱敏 |
| `src/request-gate.mjs` | 按账号最小间隔节流、429 冷却、403 风控指数退避 |
| `src/refresh-lock.mjs` | 续期/本机重读的 single-flight 与短时回放锁 |
| `src/quota.mjs` | 5 小时/7 天额度窗口与套餐名映射 |
| `src/account.mjs` | 从本机夸克浏览器扩展日志读取账号 |
| `src/login-page.mjs` | 本地登录页（扫码/短信）、定时器与端口生命周期、超时 |
| `src/uop.mjs` | 登录票据换取与短信入口 |
| `src/signer.mjs` / `src/wsg.mjs` | 请求签名与 WSG 加解密 |
| `src/config.mjs` / `src/manifest.mjs` | 路径常量与清单读取 |
| `src/export-accounts.mjs` | 导出账号卡片动作 |
| `src/browser-runtime.mjs` | 本机浏览器目录探测与登录页打开（保留历史实现） |
| `scripts/check.mjs` | 工程门禁与逆向产物对账 |
| `scripts/doctor.mjs` | 只读健康检查（不联网、不输出凭据） |
| `scripts/probe-live.mjs` | 经 3426 的只读 `GET /v1/models` 探活说明，默认不联网 |
| `tests/` | `node --test` 单元、契约、属性与工程测试 |
| `docs/protocol.md` / `docs/parity.md` | 行为契约、错误/超时/冷却/续期说明与 11 维对齐 |
| `docs/reverse/kbot/` | 逆向协议、端点与脱敏抓包 |
| `assets/icon.png` | 本地 LOGO（README 顶部引用，由 `package.json` 的 `magpie.icon` 解码） |

## 命令

```bash
node --test                      # 全部测试
node scripts/check.mjs .         # 工程门禁与目录对账
node scripts/doctor.mjs .        # 只读健康检查（账号库只计数，不打印凭据）
node scripts/probe-live.mjs      # 只打印探活计划，不发请求
node scripts/probe-live.mjs --run  # 经 3426 发 GET /v1/models（只读，人工触发）
```

`npm test`、`npm run check`、`npm run doctor`、`npm run probe` 对应以上入口。`probe-live.mjs --run` 不进入测试或 CI，不调用 3425，不发送聊天请求。

## 已知限制

- 上游仓库已 404，本地冻结在 0.3.12 基线 + 补丁集；无法向上游提交 PR。
- 浏览器登录（扫码/短信）账号不自动续期：登录结果 `refresh: ""`、`expires: 0`，上游未验证存在可用的票据续期接口；登录失效返回 401 + `X-Magpie-Sign-In: expired`，由宿主提示重登。
- 从本机导入账号的续期只重读本机扩展日志（凭据带 `userDataDir` 时），不发网络请求；本机导入路径在本机无客户端，未实测。
- 两条登录路径的 utdId 表示不一致，上游接受哪种未验证。
- 上游月度窗口与 7 天窗口数值重复，不显示月度窗口。
- `glm-5.3` 不接受图片：data URI 静默零输出，远程 URL 返回 `LLM_BAD_REQUEST`。
- 上游只接受 `stream: true`；非流式请求由插件聚合后返回。
- 输出上限：`qwen3.8-max` 按实测写 65536；`glm-5.3` / `deepseek-v4-pro` 更高档因额度耗尽未测。
- 插件没有签到、奖励、邀请或后台自动任务，不会在后台发请求。
- `maxConcurrency` 为 16（上游实测 1–16 成功、24 路排队）。
- 超时、冷却、`probe-live` 与续期锁只在假 fetch / 本地模拟下验证，未对真实上游做长时压测。

## 许可

MIT。来源与修改声明见 `NOTICE.md`，细节见 `docs/protocol.md` 与 `CHANGELOG.md`。
