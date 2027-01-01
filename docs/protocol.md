# kbot 协议与错误处理

逆向结论见 `docs/reverse/kbot/protocol.md`。本文记录当前实现的行为契约与对账。

## 状态码与错误体

| 上游情况 | 插件返回 |
|---|---|
| 非 2xx | 原状态码、原始响应正文、`content-type`、`Retry-After` 原样透传，不改写状态码，不把网关页换成本地文案；正文与错误消息中的凭据串按 `src/redact.mjs` 脱敏 |
| 401 且正文/业务码有登录失效证据（如 `NEED_LOGIN`、`AUTH_FAILED`、登录态过期） | 401，加 `X-Magpie-Sign-In: expired`，正文仍为上游原文 |
| 裸 401（无登录失效证据） | 401，不加 `X-Magpie-Sign-In`，交给宿主判断 |
| 402 | 402，加 `X-Magpie-Sign-In: kept` |
| 403 | 原状态原样，不添加登录头；按文案分类为 `risk_control` / `content_filter` / `permission` / `forbidden`，附中文 `hint` 与 `x-magpie-error-category`、`x-magpie-error-hint`（URL 编码）响应头 |
| 404 | 原状态原样，附 `x-magpie-error-category: not_found` 与中文 hint |
| 429 | 原状态原样，保留 `Retry-After`，附 `x-magpie-error-category: rate_limit` 与中文 hint，并触发账号冷却 |
| 5xx | 原状态原样，不改写 |

HTTP 200 但响应体或 SSE 帧是业务错误时按语义转码，文案取上游 `errorMsg` / `message` / `msg` 原文（截断并脱敏），并在重建的 JSON/SSE 错误对象中附带 `hint`：

| 语义 | 状态 |
|---|---|
| 登录失效 | 401 + `X-Magpie-Sign-In: expired` |
| 额度不足 / 欠费 | 402 + `X-Magpie-Sign-In: kept` |
| 限流 | 429 + `category: rate_limit` + 中文 hint |
| 风控 / 内容过滤 / 无权限 | 403 + 对应 `category` 与中文 hint |
| 对象不存在 / 模型不可用 | 404 + `category: not_found` + 中文 hint |
| 其他业务错误 | 上游嵌入的 `httpCode` / `http_code`（400–599），否则 502 |

### 403 分类与中文 hint

- `content_filter`：内容过滤、内容安全、违规、敏感词、非法请求、`permission_error`、审核等文案。
- `risk_control`：风控、风险控制、设备/环境/账号异常、异常请求、人机验证、滑块、`captcha` 等文案。
- `permission`：权限、无权、`forbidden`、`permission`、`not_allowed`、`prohibit` 等文案。
- 其余 403 归为 `forbidden`，给通用中文 hint。

分类顺序为内容过滤 → 风控 → 权限，避免 `permission_error` 被权限规则先吞掉。

### 脱敏

`src/redact.mjs` 擦除 Bearer token、JWT、`sk`/`key`/`cpk`/`cpa` 前缀密钥、`x-u-kps-wg` / `x-u-sign-wg` / `x-u-vcode` 头、`kpsWg` / `signWg` / `serviceTicket` / `utdId` / `vcode` 字段、Cookie、查询串里的 `token`/`ut`/`uid` 以及 `sta…` 票据。应用于错误消息、`upstreamBody`、SSE 错误帧、登录页错误提示与 `index.mjs` 的失败结果。

## 流式首帧预读与超时

- 流式端点在返回 200 之前先读取并缓冲第一个事件帧，只判断首帧是否为错误帧（`errorCode` / `error_code` / `code`、`error`、`success:false`、`finish_reason:"ERROR"`）。`code: "0"` 或数字 `0` 不当作错误帧。
- 首帧错误直接返回上表对应的错误状态与上游原文，不把错误当正文写进 SSE。
- 首帧成功则回放首帧并原样透传后续原始事件；后续帧错误按 SSE 错误帧输出并带 `hint`。
- 聊天流超时：首包 60 秒（含响应头与首个数据块），数据块之间空闲 120 秒（`src/harness.mjs` 的 `CHAT_FIRST_BYTE_TIMEOUT_MS` / `CHAT_IDLE_TIMEOUT_MS`）。超时返回 504「上游流式响应首包超时」或「上游流式响应空闲超时」，错误码 `stream_first_byte_timeout` / `stream_idle_timeout`。每次收到数据块重置空闲计时。
- 非流式请求同样遵循上述非 2xx 透传与 200 业务错误转码。

## 响应 model 回显

- 响应流式每帧（含收尾 usage 帧）与非流式 JSON 的 `model` 统一写请求的公开模型 id（`src/models.mjs` 的 `servedModelFor`）；上游帧的 `model` 不再透传到响应。
- 公开 id 解析：去掉 `kbot/` 前缀，按大小写不敏感把显示名、别名（`MODEL_ALIASES`）、`api.id` 等价值映射到目录条目的 `id`；目录外请求用去前缀后的请求 id。
- 上游返回 raw/内部 id、大小写变体或中途换 model 都不泄漏；同一响应所有流式帧与收尾 usage 帧的 `model` 一致。
- `ECHO_MODEL_LABELS` 仅在拿不到公开 id 时作兜底（当前为空）；有公开 id 时不覆盖公开 id。

## 冷却、退避与节流

`src/request-gate.mjs` 按账号身份（`utdId`，缺省时 `userId`）隔离状态：

| 触发 | 本地冷却 | 本地响应 |
|---|---|---|
| 429 且带 `Retry-After` | 按 `Retry-After`，最短 1 秒、上限 60 秒 | 冷却期内返回 429 + `Retry-After`，不发上游 |
| 429 无 `Retry-After` | 默认 30 秒 | 同上 |
| 403 风控（`risk_control`） | 首次 30 秒，连续命中指数退避，上限 10 分钟 | 冷却期内返回 503 + `Retry-After`，不发上游 |
| 成功响应 | 清零连续风控计数 | — |

- 403 权限/内容过滤不触发账号冷却。
- 最小节流间隔默认 0，可用 `KBOT_MIN_INTERVAL_MS` 覆盖；风控参数可用 `KBOT_RISK_COOLDOWN_MS`、`KBOT_RISK_COOLDOWN_MAX_MS`，限流参数可用 `KBOT_RATE_LIMIT_COOLDOWN_MS`、`KBOT_RATE_LIMIT_COOLDOWN_MAX_MS`。
- 冷却期间不向上游发请求；`Retry-After` 超长时本地冷却封顶 60 秒，但原响应头仍原样带回宿主。

## 目录缓存、别名与不可用名单

- 目录缓存 TTL 600 秒（10 分钟）、上限 64 个账号、同 key 并发合并为一次加载；失败不写入新缓存。
- last-good 兜底：已有旧条目且距离上次成功不超过 `TTL + 300 秒` 时，加载失败返回旧值并带 `stale: true`（及 `staleAt`）与 `Symbol.for("magpie.fellBack")`；`provider.models` 返回的对象同样带该标记。首次冷启动失败或超过兜底窗口才抛错。
- 目录外模型：`HIDDEN_MODELS`（`qwen3.7-plus`、`qwen3.7-max`、`qwen3.7-flash`、`deepseek-v4-flash-0731`、`qwen3p8-27b-browser-agent`）在每次成功拉取目录后自动追加（目录已列不重复、字段以目录为准；空目录按失败不补位），不写 cost/rate。5 条的视觉 / 工具调用 / 推理已实测并写进 `MODEL_FAMILY_RULES`：`qwen3.7-plus`、`qwen3.7-flash`、`qwen3p8-27b-browser-agent` 有视觉，`qwen3.7-max`、`deepseek-v4-flash-0731` 无视觉；工具调用全通，`tool_choice` 三种形态无特例；带 `enable_thinking:true` 均返回 reasoning_content。判别口径：聊天接口对未知 id 回 404 `llm model not found: [id]`，能正常开流并答话的才算存在（`kimi-k3.2-flash`、`deepseek-v4.1-flash-1214` 等候选实测均为 404）。

## wg 过期自愈

- `wgOf` 优先原样使用落盘三元组；缺三元组（浏览器登录）时用 service ticket 现算。
- `withWgRetry`：目录、聊天流、额度、每日账单遇鉴权类 401/403（`need login!`、签名验证失败、鉴权失败、缺失 utdid、登录态失效等）时，用 ticket 现算一组 wg 重试一次（`wgMinted` 防循环）。非鉴权错误（超时、5xx、400、模型不存在）绝不重发，避免双倍计费。

## 取消与并发名额

- 客户端已取消的请求（signal 已 abort 或等待名额时被取消）直接返回 499，`x-magpie-error-category: canceled`，不打上游、不拉目录、不耗额度。
- 账号级并发名额：每账号同时最多 `min(4, 清单 maxConcurrency)` 个上游请求，多出的排队，等待预算 120 秒（`KBOT_MAX_INFLIGHT` / `KBOT_QUEUE_WAIT_MS` 可覆盖），超时本地 429 + `Retry-After`，`x-magpie-error-category: concurrency_limit`，文案标注「非欠费」。非流式结束、流结束或取消都释放名额，释放幂等。
- 额度耗尽不冷却：402 或 429 文案命中额度/积分且不含限流词时标 `quotaExhausted`、`signIn: kept`，不触发账号冷却。

## 额度与套餐

- 5 小时与 7 天额度窗口映射见 `docs/reverse/kbot/protocol.md` 第 6 节；额度缓存 60 秒。
- 套餐名：`src/quota.mjs` 的 `planOf` 对空或含宿主免费套餐字样（`free` / `trial` / `免费` / `试用` / `体验` / `體驗`）的 `member_name` 上报清单 `subscription.plans[0]`（「积分用户」），其它套餐名原样上报。宿主 `provider.FreePlan()` 命中这些字样时会把席位当免费套餐（界面「免费 · 不花额度」并隐藏额度条），而 Kbot 每次调用实际扣 5 小时 / 7 天积分。

## 积分活动与领取

- `auth.checkin` 只报服务端凭据：`today_claimed` 等今日字段、`/1/right/bill` 的 `today_gifted`、或使用时记录里北京时间当日的签到/每日/赠送/领取入账（排除月度/充值/购买等）。布尔 true 只证明已发放，`credit` 记 0。无凭据报 `outcome: inactive`（积分按月自动发放，附下次发放时间与当前积分），读失败报 `failed`。
- `auth.action({id: "claim-gift"})`：`POST /api/v1/activity/ai-member/gift/claim`（WSG 加密、一次活动），只报服务端 `status` / `days` / `reason`（`CLAIMED` / `ALREADY_CLAIMED` / `NOT_STARTED` / `NOT_MEMBER` 等）。同一账号并发点击合并为一次请求，取消不污染未取消调用方。卡片按钮仅在宿主 `magpie.cardActions === true` 时出现。
- 模型目录单源：`src/models.mjs` 的 `MODEL_FAMILY_RULES` 同时派生视觉、工具调用、实测输出上限与 `tool_choice` 特例；`chat.mjs` 不重复定义。
- `MODEL_ALIASES` 与 `UNAVAILABLE_MODEL_IDS` 是预留配置点，当前为空；别名在 `entryForRequest` 解析，不可用名单在 `chatResponse` 本地返回 404。
- `provider.models` 只列可用模型：剔除上游 `show:false`（目录条目 `disabled: true`）与 `UNAVAILABLE_MODEL_IDS` 命中的条目；过滤结果为空时回退完整原目录，避免把列表清空。上游 `/harness/models` 没有逐模型权限/套餐字段（`data.tiers=[]`），额度接口只给 `member_type`/`member_name`，当前 7 个目录模型与 5 条目录外模型实测全部可调用；不添加可用性标签。
- 上下文显示：真实上下文 ≥ 1,000,000 的模型 `limit.context` 统一写 1,000,000（前端 `ctxShort` 显示 1M）；不足 1M 保留真实值并写模型 `tag`（`Math.round(context/1000)+"K"`）。上游 tag 里已有的上下文 K 片段（如 `229K`、`上下文 · 229K`）先剥离，其余 tag 合并为 `K · 原tag` 并按代理对安全截断到 16 字以内；1M 模型不加上下文 tag，保留上游非上下文 tag；上下文缺失不写上下文 tag。
- 显示名包含公开 id 的字母数字（前端 `rawId` 规则），缺失后缀自动补齐（如 `deepseek-v4.1-flash-1017` → `DeepSeek-v4.1-flash 1017`）。
- 未知模型 id 与目录中 `disabled: true` 的模型请求仍原样交上游判定，不本地拦截；可用性过滤只作用于 `provider.models` 列表。

## 续期契约与并发锁

- 浏览器登录（扫码/短信）账号：登录结果 `refresh: ""`、`expires: 0`。上游未验证存在可用的票据续期接口，插件不伪造过期时间、不自动续期；登录失效时返回 401 + `X-Magpie-Sign-In: expired`，由宿主提示重新登录。
- 从本机导入账号：`auth.refresh(auth)` 仅在凭据带 `userDataDir` 时重读本机扩展日志并返回新的 `{ key: authKey(...) }`；读盘失败返回 `undefined`；不发网络请求。
- 并发锁：`src/refresh-lock.mjs` 按账号身份 key（`utdId` + `userId` + `userDataDir`）做 single-flight；同一账号并发 refresh 合并为一次读取，成功结果短时回放 60 秒，失败不缓存。
- 两条登录路径的 `utdId` 表示不一致（扫码路径写 `wsgEncrypt(utdid)`，本机导入写原始值），上游接受哪种未验证。

## 用量与模型

- 上游未返回 `usage` 时，流式最后帧与非流式响应都不写 `usage` 字段，不填 `{0,0,0}`。
- `reasoning_content` 在流式 delta 与非流式 message 中同时写 `reasoning` 与 `reasoning_content`。
- 本地策略（参数校验 / 能力边界）：非 `/chat/completions` 端点返回 404「本地策略」；缺模型 id 或无可用消息返回 400「本地策略」；额度响应无法解析返回明确错误「本地策略」。
- `X-Magpie-Sign-In` 只在 401/402 场景写入；裸 401、403、404、429、5xx 不写。

## 测试

`node --test` 覆盖：首帧错误转码与原文、首帧成功后回放与后续帧错误、非 2xx 原对象透传（401 裸/有证据、402、403 分类、429 Retry-After、5xx HTML）、无 usage 省略、disabled/未知模型交上游、响应 model 统一回显公开 id（含显示名/大小写/前缀/别名、流式各帧与收尾 usage 帧一致、raw id 不泄漏）、上下文 ≥1M 归一与 <1M K tag（含已有上下文 K 片段剥离、上游 tag 合并、16 字上限与代理对安全截断）、显示名包含公开 id 字母数字、可用性过滤与空结果回退、check 未跟踪文件门禁（白名单 `assets/icon.png`，抓目录/含空格/非 JS 文件）、reasoning 双写、403 分类与 hint、脱敏、聊天流首包/空闲超时、429/403 冷却与恢复、目录 last-good 兜底、家族单源规则与别名/不可用名单、续期 single-flight、doctor/probe 脚本。
