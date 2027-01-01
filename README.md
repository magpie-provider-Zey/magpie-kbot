<div align="center">

<img src="assets/icon.png" width="112" alt="夸克 Kbot">

# 夸克 Kbot for magpie

### 夸克 Kbot 进 magpie：纯 HTTP 运行，扫码或本机导入登录，多模型带推理与工具调用。

[![version](https://img.shields.io/badge/version-0.3.12-111111)](CHANGELOG.md)
[![models](https://img.shields.io/badge/models-catalog-6ea8fe)](#模型目录)
[![channel](https://img.shields.io/badge/channel-HTTP-2f81f7)](#通道)
[![license](https://img.shields.io/badge/license-MIT-111111)](LICENSE)

<sub>非官方 · 独立分支 · 基于 <code>baijiu666/magpie-kbot</code> 0.3.12 · 维护 <a href="https://github.com/Zey0829">Zey0829</a></sub>

</div>

---

> 非官方插件，与夸克 / Kbot 没有隶属或合作关系。
> 私人仓库，请勿外传或公开分发。

把 [magpie](https://usemagpie.ai) 接到夸克 Kbot。provider id 为 `kbot`，运行期纯 HTTP，无外部依赖。

## 通道

- 入口：`https://browser-agent-api.quark.cn/v1`；会员/额度 `https://agent-member.quark.cn`；登录 `https://uop.quark.cn`；客户端版本 `7.6.0.1089`。
- 请求签名：每个请求带签名，WSG 加解密与票据换取在 `src/signer.mjs`、`src/wsg.mjs`、`src/uop.mjs`。
- 聊天：流式 / 非流式都支持；上游只接受 `stream: true`，非流式请求由插件聚合后返回。支持工具调用，`reasoning_content` 与 `reasoning` 双写。
- 目录缓存：10 分钟，失败保留 last-good 快照 300 秒并带 `fellBack` 标记（宿主据此重试）。
- 超时：聊天流首包 60 秒、空闲 120 秒。
- 限流与风控：429 / 403 按账号冷却与指数退避；403 细分为风控、内容过滤、权限三类并给出中文 hint；错误文本统一脱敏。
- 并发与取消：每账号同时最多 4 个上游请求（不超过清单 `maxConcurrency`），多出的排队最多 120 秒，超时返回本地 429 + `Retry-After`；额度耗尽（402 / 额度文案 429）不触发冷却；客户端已取消的请求直接返回 499，不打上游、不耗额度。
- wg 自愈：落盘三元组过期（401/403 鉴权类）时用 service ticket 现算一组重试一次；非鉴权错误不重发。`withWgRetry` 同时作用于目录、聊天、额度与每日账单。
- 积分活动：`auth.checkin` 只报服务端凭据（今日字段、账单 `today_gifted`、北京时间当日流水），无凭据报 `inactive`（积分按月自动发放）。宿主声明 `cardActions` 时，卡片多一个「领取会员赠送」按钮（`claim-gift`，一次性活动，只报服务端状态）。
- 目录外模型：上游 `/harness/models` 不列、聊天接口实测可答的 5 条模型，每次成功拉目录后自动并入列表（目录已列不重复、字段以目录为准；空目录不补位），不写 cost/rate；能力与上下文见下表。
- 响应 `model`（流式每帧、收尾 usage 帧与非流式 JSON）统一回写为请求的公开模型 id（目录 id，去 `kbot/` 前缀，大小写/显示名/别名等价），不透传上游 raw id。
- 多账号：`maxConcurrency` 为 16。

## 模型目录

目录由 `GET /harness/models` 运行时拉取：同 id 的重复行会聚合（上下文 / 输出取最大、推理档位取并集、名称取首个非占位值）。能力按模型家族匹配，新增日期后缀自动继承。上游目录不列、聊天接口实测可答的 5 条目录外模型（`HIDDEN_MODELS`）每次成功后自动并入，列表共 12 条。

- 上下文显示：真实上下文 ≥ 1,000,000 的模型 `limit.context` 统一写 1,000,000，前端显示 1M；不足 1M 保留真实值并写模型 `tag`（`Math.round(context/1000)+"K"`，如 `229K`、`197K`）。上游 tag 里已有的上下文 K 片段（如 `229K`、`上下文 · 229K`）先剥离，其余 tag 合并为 `K · 原tag` 并按代理对安全截断到 16 字以内；1M 模型不加上下文 tag，保留上游非上下文 tag。
- 显示名包含公开 id 的字母数字（与前端 `rawId` 规则一致）；上游名称缺少的日期后缀自动补齐（如 `DeepSeek-v4.1-flash 1017`）。
- 目录只列可用模型：剔除上游 `show:false`（`disabled`）与 `UNAVAILABLE_MODEL_IDS`；过滤结果为空时回退完整原目录；上游没有逐模型权限/套餐字段，不贴可用性标签。

| 模型 id | 显示名 | 上下文 | tag | 输出上限 | 能力与特例 |
|---|---|---:|---|---:|---|
| `qwen3.8-flash` | Qwen3.8-Flash | 1,000,000 | — | 128,000 | 推理（low/medium/xhigh）、工具、图片 |
| `qwen3.8-max` | Qwen3.8-Max | 1,000,000 | — | 65,536 | 推理、工具、图片；输出上限截断为 65,536 |
| `deepseek-v4-pro` | DeepSeek-V4-Pro | 1,000,000 | — | 384,000 | 推理（high/max）、工具 |
| `deepseek-v4.1-flash-1017` | DeepSeek-v4.1-flash 1017 | 1,000,000 | — | 384,000 | 推理（low/high/max）、工具、图片 |
| `glm-5.3` | glm-5.3 | 1,000,000 | — | 131,072 | 推理（low/high/max）、工具；不支持图片 |
| `kimi-k2.7-code` | kimi-k2.7-code | 229,376 | 229K | 16,384 | 工具、图片；`tool_choice=required` 归一为 `auto` |
| `MiniMax-M2.5` | MiniMax-M2.5 | 196,608 | 197K | 32,768 | 工具；对象形式 `tool_choice` 归一为 `required` |
| `qwen3.7-plus` | Qwen3.7-Plus | 1,000,000 | — | 131,072 | 推理、工具、图片（目录外，自动并入） |
| `qwen3.7-max` | Qwen3.7-Max | 1,000,000 | — | 131,072 | 推理、工具；不支持图片（目录外，自动并入） |
| `qwen3.7-flash` | Qwen3.7-Flash | 1,000,000 | — | 131,072 | 推理、工具、图片（目录外，自动并入） |
| `deepseek-v4-flash-0731` | DeepSeek-V4-Flash 0731 | 1,000,000 | — | 384,000 | 推理、工具；不支持图片（目录外，自动并入） |
| `qwen3p8-27b-browser-agent` | Qwen3p8-27B Browser Agent | — | — | — | 推理、工具、图片（目录外，自动并入） |

- 模型家族规则、能力、输出上限、`tool_choice` 特例、别名表（`MODEL_ALIASES`）与不可用名单（`UNAVAILABLE_MODEL_IDS`）集中在 `src/models.mjs`，`chat.mjs` 不重复定义。
- 目录外模型 id 与 `disabled` 模型的请求仍原样交上游判定；可用性过滤只作用于 `provider.models` 列表。默认别名与不可用名单为空。
- 响应 `model` 回显规则见 `docs/protocol.md`。

## 登录与续期

- **浏览器登录**：插件起本地登录页（扫码 / 手机号短信页），带定时器与端口生命周期、超时处理。
- **从本机导入**：读取本机夸克浏览器扩展日志里的账号（`src/account.mjs`）。
- **导出账号**：账号卡片的导出动作在 `src/export-accounts.mjs`。
- 续期：浏览器登录的账号不自动续期（登录结果 `refresh: ""`、`expires: 0`），登录失效返回 401 + `X-Magpie-Sign-In: expired`，由宿主提示重登；从本机导入的账号续期是重读本机扩展日志（凭据带 `userDataDir` 时），不发网络请求，并用 single-flight 锁防并发重读。

## 额度

- 5 小时与 7 天额度窗口，带套餐名；额度缓存 60 秒。
- 套餐名：上游 `member_name` 为空或含宿主免费套餐字样（`free` / `trial` / `免费` / `试用` / `体验`）时上报「积分用户」，其它套餐名原样上报。宿主遇到这些字样会把席位当免费套餐（界面显示「免费 · 不花额度」），而 Kbot 每次调用实际扣 5 小时 / 7 天积分。
- 上游的月度窗口与 7 天窗口数值重复，所以不显示月度窗口。
- 没有签到、奖励、邀请或后台自动任务，插件不会在后台发请求。积分活动状态只读数、不自动领取；「领取会员赠送」只在用户点卡片按钮时发一次请求。

## 安装与测试

```bash
magpie plugin add github:magpie-provider-Zey/magpie-kbot
```

仓库是私有的，本机 git 需要具备对应 GitHub 授权，例如先执行 `gh auth login`。

```bash
node --test                         # 全部测试
node scripts/check.mjs .            # 工程门禁与目录对账
node scripts/doctor.mjs .           # 只读健康检查（账号库只计数，不打印凭据）
node scripts/probe-live.mjs         # 只打印探活计划，不发请求
node scripts/probe-live.mjs --run   # 经 3426 发 GET /v1/models（只读，人工触发）
```

`npm test`、`npm run check`、`npm run doctor`、`npm run probe` 对应以上入口。`probe-live.mjs --run` 不进入测试或 CI，不直连 3425，不发送聊天请求。

## 目录结构

```text
index.mjs               插件入口：config/auth/provider 钩子、账号缓存、目录与额度缓存、续期锁
src/chat.mjs            请求归一（消息/工具/tool_choice）、响应 model 回显、流式/非流式转发、冷却门控
src/harness.mjs         签名请求、目录/额度读取、聊天流解析、首包/空闲超时、错误分类与中文 hint
src/models.mjs          模型家族规则、目录归一、别名/不可用名单、回显解析、目录缓存与 last-good
src/protocol.mjs        SSE 帧与错误响应编码、reasoning 双写、错误消息脱敏
src/redact.mjs          错误文本与响应头凭据脱敏
src/request-gate.mjs    按账号最小间隔节流、429 冷却、403 风控指数退避、账号级并发名额
src/activity.mjs        积分活动状态（checkin）与「领取会员赠送」卡片动作
src/refresh-lock.mjs    续期/本机重读的 single-flight 与短时回放锁
src/quota.mjs           5 小时/7 天额度窗口与套餐名（避开宿主免费套餐判定）
src/account.mjs         从本机夸克浏览器扩展日志读取账号
src/login-page.mjs      本地登录页（扫码/短信）、定时器与端口生命周期、超时
src/uop.mjs             登录票据换取与短信入口
src/signer.mjs / src/wsg.mjs  请求签名与 WSG 加解密
src/export-accounts.mjs 导出账号卡片动作
src/vendor/qrcode.js    登录页二维码
scripts/                 check / doctor / probe-live
docs/protocol.md         行为契约、错误/超时/冷却/续期说明
docs/parity.md           11 维对齐
docs/reverse/kbot/       逆向协议、端点与脱敏抓包
assets/icon.png          本地 LOGO（README 顶部引用）
tests/                   单元、契约、属性与工程测试
```

## 已知限制

- 浏览器登录（扫码 / 短信）账号不自动续期：失效后需要重新登录。
- 从本机导入的账号续期只重读本机夸克浏览器扩展日志，依赖本机存在对应扩展日志。
- 两条登录路径的 utdId 表示不一致。
- `glm-5.3` 不接受图片：data URI 会静默零输出，远程 URL 返回 `LLM_BAD_REQUEST`。
- 上游只接受 `stream: true`；非流式请求由插件聚合。
- 输出上限：`qwen3.8-max` 截断为 65536；`glm-5.3`、`deepseek-v4-pro` 的输出上限以目录返回值为准。
- 本仓库以上游 `baijiu666/magpie-kbot` 0.3.12 为冻结维护基线。

## 许可与来源

MIT，见 [LICENSE](LICENSE)。来源、参考项目与本地修改声明见 [NOTICE.md](NOTICE.md) 与 [PROVENANCE.md](PROVENANCE.md)，细节见 `docs/protocol.md` 与 [CHANGELOG.md](CHANGELOG.md)。
