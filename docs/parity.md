# kbot 原生行为对齐

结论只有四值：已对齐 / 不适用 / 宿主限制 / 未对齐。证据见 `docs/reverse/kbot/protocol.md`。

| 维度 | 上游行为 | 插件行为 | 结论 |
|---|---|---|---|
| 会话生命周期 | 一轮对话复用一个 `session_id`，`request_id`/`turn_id` 每轮一个 | 每轮新建全部三个 id | 宿主限制：宿主不传会话 id |
| 流式中发消息 | steer / queue 由客户端管 | 只跟随宿主取消信号，取消即断上游 | 不适用 |
| 会话标题 | 客户端自己生成 | 插件不管标题 | 不适用 |
| 历史与上下文 | 客户端发全文，服务端自行裁剪 | 原样转发宿主 `messages` | 已对齐 |
| 附件 | 图片走 `image_url`；文件由客户端上传 | 图片原样转发；文件按宿主拍平规则处理 | 宿主限制：宿主不传文件内容 |
| thinking | `delta.reasoning_content` 流式输出 | 原样转发 `reasoning_content`，并在流式 delta 与非流式 message 双写 `reasoning` | 已对齐 |
| 模型目录 | 8 行、7 个 id，含多档上下文、推理档位、列表价；另有 5 条目录外模型（聊天可答但目录不列） | 运行时拉取，多档取最大，去重后 7 条，自动并入 5 条目录外模型（`HIDDEN_MODELS`），列表共 12 条；真实上下文 ≥1M 统一写 1,000,000，不足 1M 保留真实值并写 K tag（先剥离已有上下文 K 片段再合并其它 tag，≤16 字，代理对安全）；显示名补齐公开 id 字母数字；能力/输出上限/`tool_choice` 特例按家族从 `MODEL_FAMILY_RULES` 单源导出；目录缓存失败保留 last-good 快照短时兜底；`provider.models` 剔除 disabled 与不可用名单，过滤为空回退完整目录；预留别名与不可用名单（当前为空） | 已对齐 |
| 额度 | 三窗口均给 limit/remaining/used；`five_hours` 耗尽后上游阻断请求（`docs/reverse/kbot/protocol.md` §6） | 只用 `five_hours` 与 `week` 两池：上游把 `week.used` 与 `month.used` 报成同一值（`captures/quota.json` 均为 `13.33`），月度窗口与 7 天窗口分子重复、只差分母，卡片上两行容易被读成算错，因此去掉月度窗口；5 小时与 7 天已覆盖短长两个周期。按 8.2 判定表逐池判：有总量画条（`used > 0` 才给 `marker`）；无总量有剩余给余额窗口（`balance` + 纯数字 `balanceText`）；总量 0 / 负值 / 字段缺失给文字窗口。两个窗口同单位，都不写 `pool`：宿主把 `pool` 当作共用一份额度的模型组，会给它画组标签「积分」并重排整个账号的窗口。不写 `aside`（8.4 第 9 条：窗口耗尽会阻断请求，不能标附属）；两池都不存在时用 `current_credits` 兜底成余额窗口。套餐名：上游 `member_name` 是「免费用户」，会命中宿主 `provider.FreePlan()` 的免费套餐判定（含 `free` / `trial` / `免费` / `试用` / `体验`），在 `expiring` / `free-cheap` 路由下把席位标成「免费 · 不花额度」，而每次调用实际扣 5 小时 / 7 天积分；插件 `planOf` 对这类名称与空值上报「积分用户」，其它名称原样上报 | 已对齐 |
| 错误与重试 | `NEED_LOGIN` / 限流 / 额度 / 参数错误；非 2xx 原状态原对象 | 非 2xx 原状态码、正文、content-type、Retry-After 透传；401 有登录证据才 expired、裸 401 不写头、402 kept、403 按风控/内容过滤/权限分类并给中文 hint、404/429/5xx 保留原状态；错误文本脱敏；429/403 风控按账号冷却与指数退避；聊天流首包 60 秒/空闲 120 秒超时；200 业务错误按语义转码并用上游原文；流式首帧预读（`docs/protocol.md`） | 已对齐 |
| 会话管理 | 新建、改名、删除在客户端 | 插件不实现 | 不适用 |
| 未用到的网关方法 | 无其他 chat 入口；`/1/right/bill` 存在 | `/1/right/bill` 只用于活动状态的 `today_gifted` 凭据；会员赠送领取只在用户点卡片按钮时调用 | 已对齐 |

## 性能与请求审计

| 请求 | 用途 | 是否被使用 | 处置 |
|---|---|---|---|
| `GET /harness/models` | 目录与路由 | 是 | 按账号缓存 600 秒、上限 64 个账号，并发合并为一次；失败保留 last-good 快照短时兜底 300 秒并带 `fellBack` 标记 |
| `POST /harness/chat/completions` | 聊天 | 是 | 每轮一次，无预热请求 |
| `POST /1/right/credit/usage` | 额度卡片与套餐 | 是 | 缓存 60 秒、上限 64 个账号，并发合并为一次 |
| `POST /wsg_access` | 登录换票据 | 登录/导入时用 | 保持按需 |
| 首 token 前的本地开销 | 签名 + 目录缓存命中 + 建 Request | 是 | 目录命中后本地开销低于 5 毫秒（`node --test` 中目录缓存用例） |

并发基准（2026-12-16，假 load 30 ms）：20 路目录冷 miss 加载次数从 20 次降为 1 次（34→36 ms，耗时受单次假延迟与调度影响）；10 路额度冷 miss 上游调用从 10 次降为 1 次（49 ms）。缓存均加上限 64，避免账号增长时无限累积。

## 已知限制

- 不写 `rate` / `rateWas` / `free`：上游 `coefficient` 全为空，价目表 `cost.input` 是人民币列表价、不能换算成倍率；本地未实测扣费倍率，按「拿不到实测就先不做」。
- 浏览器登录账号不自动续期（`refresh: ""`、`expires: 0`）；本机导入账号的续期只重读本机日志。上游仓库已 404，本地冻结维护。
- 响应 `model` 回显统一写请求的公开模型 id，不透传上游 raw id 或真实换模型值；上游换模型只能从内容/计费侧观察，响应 model 不再暴露。
- 冷却阈值、首包/空闲超时与 `probe-live` 只在离线假 fetch 下验证，未对真实上游长时压测。
- glm-5.3 不接受图片：data URI 静默零输出，远程 URL 返回 `LLM_BAD_REQUEST`。`input.image` 写 false。
- 工具调用走原生形态：7 个目录模型与 5 条目录外模型实测通过；`kimi-k2.7-code` 的 `required` 归一为 `auto`，`MiniMax-M2.5` 的对象形式归一为 `required`。没有服务端 `tool_call` 事件，不做提示词模拟。
- 本机导入路径在本机无客户端，未实测。
- 上游只接受 `stream: true`；非流式请求由插件聚合后返回。
- 输出上限：`qwen3.8-max` 按实测写 65536（128K 被 20 分钟单流上限截断）。`glm-5.3` / `deepseek-v4-pro` 实测到 32768，更高档因 5 小时额度耗尽未测，声明值见 protocol 第 7 节。

## 生图能力（2026-12-09 核查）

结论：无生图能力。

- 全量接口清单 `docs/reverse/kbot/endpoints.json` 只有 `GET /harness/models` 与 `POST /harness/chat/completions`（加额度、登录、账单），没有 image / draw / images 路由。
- 模型目录 7 条（去重后）+ 目录外 5 条，全部文本输出；`images/generations` 不在 harness 路由内。
- 请求头需要 `x-u-sign-wg` / `x-ai-sign` 签名，未签名的图片路径即使存在也拿不到 200；清单里没有可签名的图片端点。
