# kbot 协议逆向

实测日期 2026-12-09。账号来自账号库 `kbot`（夸克浏览器扩展登录态）。原始响应见 `captures/`。

## 1. 环境与来源

| 项 | 结论 | 证据 |
|---|---|---|
| 依据来源 | 网站渠道。没有可用安装包，只用页面 JS 与真实请求 | 本轮全部为纯 HTTP 实测 |
| 页面 | `https://kbot.quark.cn/work` 返回 200 | curl 实测 |
| 页面 JS | 不含 `harness/chat/completions` 字面量，聊天路径由调用方传入 | `_tmp/rev-login/chunks/5537.js` module 42865 |
| 签名契约 | 与页面 `eP/eN` 一致：`METHOD:pathname:ut:biz_id:req_id:body` + 毫秒盐 | 同上 |
| 证据等级 | 目录、聊天、额度、计费、视觉、输出上限为抓包实证；本机导入为未实测（无客户端） | 见第 9 节 |

## 2. 签名与信封

- 头签名：`x-ai-sign = "3714" + hex(HMAC-SHA1(secret, text + timestamp))`。
- `text = METHOD:pathname:ut:ai_browser:req_id:body`，GET 时 body 为空串。
- 身份头：`x-u-kps-wg`、`x-u-sign-wg`、`x-u-vcode`。
- WSG 信封：`base64(uint16BE(0x3714) || AES-128-CBC(keyIv, keyIv, 明文))`，`keyIv = md5(secret).hex` 前 16 字节。
- 额度接口：`x-u-content-encoding: wg`，请求与响应都走 WSG。

## 3. 模型目录

`GET /harness/models` 返回 `data.models`。没有 `total`/`count`，没有分页参数；`data.tiers` 为空数组。

| 字段 | 含义 |
|---|---|
| `model` / `resolvedModel` | 真实 model id |
| `name` | 显示名；占位值是「默认」 |
| `show` | false 表示上游隐藏 |
| `defaultModel` | 客户端默认模型 |
| `multimodal` | 上游自称的视觉能力，实测不可靠 |
| `deepThinking` / `reasoningEffortList` | 推理与档位 |
| `contextWindow` / `contextWindowList` | 上下文；列表是多档 |
| `maxTokens` | 输出上限 |
| `cost` | 输入/输出/缓存列表价，人民币每百万 token |
| `coefficient` | 倍率。本轮 7 个模型全为空字符串 |

总数对账：响应 8 行，去重后 7 个 id。`qwen3.8-flash` 出现两次（`默认` 与 `Qwen3.8-Flash`）。目录本身无排除项；插件另并入 5 条目录外模型（见 §5），`provider.models` 共 12 条。

多档上下文取最大档：`qwen3.8-flash` / `qwen3.8-max` 是 200K / 500K / 1M，取 1M。

## 4. 聊天

`POST /harness/chat/completions`。请求体是扁平结构，没有 `{requestId, body}` 外层包装。

| 字段 | 必需 | 说明 |
|---|---|---|
| `model` | 是 | 真实 model id |
| `messages` | 是 | OpenAI 风格；支持 `tool_calls`、`tool_call_id`、图片 `image_url` |
| `stream` | 是 | 只能是 `true`；`false` 返回 `stream must be true` |
| `session_id` / `request_id` / `turn_id` | 是 | UUID。`request_id` 与 `turn_id` 相同；`turn_id` 非法时报 `turn_id is invalid` |
| `stream_options.include_usage` | 否 | 置 true 时最后一帧带 `usage` |
| `max_tokens` / `temperature` / `top_p` | 否 | 实测接受 |
| `tools` / `tool_choice` | 否 | 实测接受，返回 `tool_calls` |
| `reasoning_effort` | 否 | 实测接受，取值来自 `reasoningEffortList` |

响应是 SSE，每帧形状 `{id, object:"ModelRequestProxy", created, model, choices, turn_id}`。`delta` 可能是 `role`、`content`、`reasoning_content`、`tool_calls`。`finish_reason` 缺席时是字符串 `"null"`。

错误体形状：`{errorCode, errorMsg, httpCode, success, traceId}`。鉴权失败是 `NEED_LOGIN`（HTTP 403，`httpCode` 200）。

## 5. 能力实测

每个模型发一条最小请求。视觉用 64×64 纯红 PNG，问「这张图是什么颜色」。

| 模型 | 可调用 | 视觉 | 工具调用 | 推理档位 |
|---|---|---|---|---|
| qwen3.8-flash | 是 | 是（答「红色」） | 是 | low / medium / xhigh |
| qwen3.8-max | 是 | 是（答「红色」） | 是 | low / medium / xhigh |
| deepseek-v4-pro | 是 | 否（答「无法查看图片」） | 是 | high / max |
| deepseek-v4.1-flash-1017 | 是 | 是（答「红色」） | 是 | low / high / max |
| glm-5.3 | 是 | 否（见下） | 是 | low / high / max |
| kimi-k2.7-code | 是 | 是（答「红色」） | 是 | 无 |
| MiniMax-M2.5 | 是 | 否（答「没有看到图片」） | 是 | 无 |

`multimodal` 字段与实测不一致：`deepseek-v4.1-flash-1017`、`kimi-k2.7-code` 标 false，实际能识别图片。插件按实测表写 `capabilities.input.image`。

### 目录外模型实测（2026-12-27）

目录不列、聊天接口能答的 5 条（前 3 条由 nircikt v1.3.1 报告，复测仍可答并补测能力；后 2 条新发现）；插件把它们并入 `provider.models`，能力按此表写进 `MODEL_FAMILY_RULES`。未知 id 回 404 `llm model not found: [id]`，可用的能正常开流答话；`kimi-k3.2-flash`、`deepseek-v4.1-flash-1214`、`deepseek-v4.1-flash`、`deepseek-v4.1-pro`、`kimi-k3.2`、`qwen3.8-plus`、`minimax-m2.7` / `m3`、`glm-5.4` / `glm-5.3-flash`、`qwen3.6-plus` / `flash`、`qwen3.5-plus`、`qwen3.8-27b` 等候选均为 404；`/harness/models` 加 `show_hidden` / `include_hidden` / `all` 参数仍是 7 个 id。

| 模型 | 可调用 | 视觉 | 工具调用 | 推理 | 上下文 / 输出 |
|---|---|---|---|---|---|
| qwen3.7-plus | 是 | 是（红、蓝两图都答对） | 是（auto / required / 对象） | 是（reasoning_content） | 1M / 131072（阿里云模型卡） |
| qwen3.7-max | 是 | 否（图请求回「模型暂时无法处理当前内容」） | 是（同上） | 是 | 1M / 131072（阿里云模型卡；夸克旧客户端配置写 64000） |
| qwen3.7-flash | 是 | 是（红、蓝都答对） | 是 | 是 | 1M / 131072（阿里云模型卡） |
| deepseek-v4-flash-0731 | 是 | 否（红答红、蓝答白、绿答蓝，3 次错 2 次） | 是 | 是 | 1M（1048576）/ 384000（官方） |
| qwen3p8-27b-browser-agent | 是 | 是（红、蓝都答对） | 是 | 是 | 无公开上限 |

测法：64×64 纯色 PNG 以 `image_url` data URI 传入、问颜色；工具用 `get_weather` 函数 + 三种 `tool_choice`；推理带 `enable_thinking:true` 看 `reasoning_content` 长度（65–1128）。

### 工具调用

2026-12-13 经插件链路复测（`auth.loader` 的 `fetch`，原始记录 `captures/chat-tools-plugin.json`）。原生 OpenAI `tools` 可用，不做提示词模拟。

| 形态 | 上游结果 | 插件处置 |
|---|---|---|
| `tools` + `tool_choice:"auto"` | 200，`finish_reason:"tool_calls"`；SSE 的 `delta.tool_calls` 跨 5 帧（首帧 id/name/type，后续 arguments 分片） | 原样透传（`src/chat.mjs:148-156`） |
| `tool_choice:"required"` | qwen / deepseek / glm / MiniMax 200；`kimi-k2.7-code` 400 `The tool_choice ...` | kimi 归一为 `auto`（`src/chat.mjs:74`） |
| `tool_choice` 对象形式 | qwen / deepseek / glm / kimi 200；`MiniMax-M2.5` 400 | MiniMax 归一为 `required`（`src/chat.mjs:84`） |
| `tool_choice:"none"` | qwen / deepseek / glm / kimi 200 不调用；`MiniMax-M2.5` 忽略并返回 `tool_calls` | 删 `tools` 与 `tool_choice`，不发上游（`src/chat.mjs:150-153`） |
| `tool_choice:"<函数名>"` 字符串 | 400 `Invalid value for tool_choice`（qwen/deepseek/kimi/MiniMax） | 归一为 `auto`（`src/chat.mjs:76`） |
| `parameters` 为数组 / 字符串 / null | 400 `invalid request body` | 补 `{type:"object",properties:{}}`（`src/chat.mjs:52-56`） |
| `parameters` 缺失、`{}`、`{type:"object"}` | 200 | 原样 |
| 历史 `function.arguments` 是对象 | 400 `invalid request body` | 转 JSON 字符串（`src/chat.mjs:46-50`） |
| 历史调用缺 `id`、工具结果缺 `tool_call_id` | 200 但不配对，模型重复调用 | 按位置补稳定 id 并配对（`src/chat.mjs:88-108`） |
| 工具名含 `.`、空格、中文 | 200，原名返回 | 不改名、不过滤 |
| `parallel_tool_calls:true` + 两工具 | 200，返回两个 `tool_calls` | 透传 |
| `tools: []` | 200 | 不发 `tools` 与 `tool_choice` |

工具结果回传用 assistant `tool_calls` 加 `role:"tool"` 消息（`tool_call_id` 配对）。目录 7 个模型都返回 200 与最终文本；流式与非流式都实测。

工具结果里的图片：Kbot 不读 `role:"tool"` 的 `image_url`。纯红 64×64 PNG 放在工具结果里，模型答「黑色」；同一图片放在 user 消息里答「红色」。插件把工具结果里的图片移到后续 user 消息（前面加 `[Image from tool result <name>:]`），工具消息保留文字与 `[The tool returned N image(s)…]` 说明；没有后续 user 时补一条。移动后同一红图经插件链路答「红色」，200、`finish_reason:"stop"`（`src/chat.mjs` 的 `relocateToolImages`）。

未发现服务端 `tool_call` 事件：`captures/chat-tools.json` 与 `captures/chat-tools-plugin.json` 只有 `delta.tool_calls`，没有 `TOOL_CALL_*` 或 `tool_call` 组件帧；`endpoints.json` 没有服务端工具端点。所以不按服务端工具形态实现。

提示词模拟不启用：归一后目录 7 个模型的工具调用都返回 200。

### glm-5.3 视觉

| 形状 | 结果 |
|---|---|
| `image_url` + `data:image/png;base64`（64×64、16×16，`max_tokens` 2000/3000/8000，含 `reasoning_effort:low`） | HTTP 200 SSE，只有 `role` 帧；无 `content`、无 `reasoning_content`、无 `finish_reason`、无 `usage`，随后 `[DONE]`。4 次相同 |
| `image_url` + 远程 PNG URL | HTTP 200 SSE，第 2 帧是错误：`code=LLM_BAD_REQUEST`，`error_code_debug=bailian_com.openai.errors.BadRequestException: 400 ... InternalError.Algo.InvalidParameter`，`message=模型暂时无法处理当前内容` |
| Anthropic 形状 `{type:"image",source:{...}}` | HTTP 200，`finish=stop`，`usage.prompt_tokens=235`，回答「我没有看到您上传的图片」 |

结论：glm-5.3 不接受图片输入。data URI 静默零输出，远程 URL 由百炼返回 `InternalError.Algo.InvalidParameter`。原始帧见 `captures/vision-glm.json`。

## 6. 额度与计费

额度：`POST https://agent-member.quark.cn/1/right/credit/usage`（WSG）。`data` 含 `member_type`、`member_name`、`current_credits`、`monthly_credits`，以及 `five_hours` / `week` / `month` 三个窗口。窗口字段：`limit`、`remaining`、`used`、`remaining_percentage`、`available`；`week` 与 `month` 另有 `reset_at`。插件只用 `five_hours` 与 `week`，`month` 不读，原因见本节末尾。

套餐名：上游对普通账号报 `member_type: "NORMAL"`、`member_name: "免费用户"`，但请求实际扣 `five_hours` / `week` 积分。宿主 `provider.FreePlan()` 把套餐名含 `free` / `trial` / `免费` / `试用` / `体验` 的账号当成免费套餐，在 `expiring` / `free-cheap` 路由下把该席位全部模型标成免费（界面显示「免费 · 不花额度」并隐藏额度条）。插件 `src/quota.mjs` 的 `planOf` 对空或命中这些字样的 `member_name` 上报清单 `subscription.plans[0]`（「积分用户」），其它套餐名原样上报。

卡片映射（`src/quota.mjs`）：

| 情况 | 输出 |
|---|---|
| `limit > 0`，`used` 或 `remaining` 可算已用 | 画条窗口 `{ name, unit, amount, limit, used }`，`used > 0` 时加 `marker`，`resetsAt` 取 `reset_at` |
| `limit` 为 0 或缺失，`remaining > 0` | 余额窗口 `{ name, unit, balance, balanceText }` |
| `limit === 0` 且已用大于 0 / 已用为 0 或缺失 | 文字窗口「已用尽」/「无可用额度」 |
| `limit < 0` | 文字窗口「未设上限」 |
| 额度字段全缺失 | 文字窗口「未提供额度数据」 |
| 没有 `limit` 与 `remaining`，只有 `used` | 不出窗口 |

- 上游 `used` 是已用数量（capture 里 `used: 13.33`、`limit: 2000`），不是百分数；百分数由 `amount / limit` 算。
- 卡片只保留 `five_hours` 与 `week` 两个窗口。上游把 `week.used` 与 `month.used` 报成同一值（`captures/quota.json` 两个字段都是 `13.33`，只 `limit` 不同：1200 与 2000），月度窗口与 7 天窗口的分子重复，两行数字只差分母，容易被读成插件算错。5 小时与 7 天已覆盖短、长两个周期，足够表达额度；上游以后给出独立月度用量再加回 `month`。
- 两个窗口的计费单位都是积分（接口没有 `unit` 字段），都不写 `pool`：宿主把 `pool` 当作共用一份额度的模型组，写了会画组标签「积分」。不写 `aside`：`five_hours` 耗尽后上游直接阻断请求，`week` 没有「用完不停账号」的证据，按 8.4 第 9 条不标附属窗口。
- 顶层 `current_credits` 与 `month.remaining` 相等，不另出余额窗口；两个池都不存在时用 `current_credits` 兜底。


账单接口在本轮找到：`POST https://browser-agent-api.quark.cn/1/right/bill`，body `{need_daily, utdid}`，与 harness 同一套头签名。

| 接口 | 返回 |
|---|---|
| `/1/right/bill` | `{balance, right_type:"credits", can_chat, today_consumed, today_gifted}` |
| `/1/right/detail` | `{balance, total_granted, total_consumed}` |

`agent-member.quark.cn` 上的同名路径返回 500（那是 Spring 默认错误页），计费接口在 `browser-agent-api`。

计费结论：没有倍率。`coefficient` 全为空；客户端只在 `coefficient` 可解析时才显示「消耗速度 X 倍率」（`_tmp/rev-login/chunks/4968.js`）。计费单位是积分，按 token 扣。

| 模型 | 目录 `cost.input` | 实测积分/1M 输入 token | 比值 |
|---|---|---|---|
| qwen3.8-flash | 0.8 | 83 | 103.8 |
| qwen3.8-max | 12 | 819 | 68.3 |
| deepseek-v4-pro | 12 | 1197 | 99.8 |
| deepseek-v4.1-flash-1017 | 12 | 74 | 6.2 |
| glm-5.3 | 8 | 1600 | 200 |
| kimi-k2.7-code | 6.5 | 644 | 99.1 |
| MiniMax-M2.5 | 2.1 | 203 | 96.7 |

测法：每个模型两次请求（约 231 与约 1318 prompt tokens），前后读 `current_credits` 求差。原始数据见 `captures/cost.json`。

4 个模型的实测积分/1M 等于 `cost × 100`，即 1 积分 = ¥0.01。`qwen3.8-max`、`glm-5.3`、`deepseek-v4.1-flash-1017` 与列表价不一致（按实测积分计）。

插件不写 host `cost`：host 要求美元/1M，上游只给积分，没有积分到美元的官方价目表。插件不写 `rate`：上游没有给出倍率。

## 7. 输出上限

任务：要求按序写出 `def fK(): return K` 的 Python 文件，逼模型输出到上限；读 `usage.completion_tokens` 与 `finish_reason`。原始记录见 `captures/output-limits.json`。

| 模型 | 声明 `maxTokens` | 实测 `max_tokens` | `completion_tokens` | `finish_reason` | 结论 |
|---|---|---|---|---|---|
| qwen3.8-flash | 128000 | 128000 | 128000 | length | 达标 |
| qwen3.8-max | 128000 | 32768 / 65536 / 128000 | 32768 / 65536 / 无 | length / length / 无 | 64K 达标；128K 在 1200 秒被断开，无 `usage` 与 `finish_reason`。按实测 57 tok/s，128K 需约 37 分钟，超过单流 20 分钟上限。`limit.output` 取 65536 |
| glm-5.3 | 131072 | 32768；131072 | 32768；1150 | length；stop | 32K 达标。131072 那次模型自行停止（回答「一次回复无法完成…分批」，未触及截断）。更高档未测：5 小时额度耗尽 |
| deepseek-v4-pro | 384000 | 32768；384000 | 32768；71 | length；stop | 32K 达标。384000 那次模型拒绝任务（「生成 48000 个函数不实际」）。65536 探针因额度耗尽没有执行 |
| kimi-k2.7-code | 16384 | 16384 | 16383 | length | 达标 |
| MiniMax-M2.5 | 32768 | 32768 | 32770 | length | 达标 |

额度阻断证据：`five_hours` 为 `remaining=0`、`limit=540`、`used=641.84`，`reset_at=2026-12-09T11:06:33Z`。上游对后续请求返回 `当前使用额度已达到上限，在额度恢复后，发送“继续”即可接着完成当前任务。[(membership_card)]`。

精度说明：已测点按 32K / 64K / 128K 取整。qwen3.8-max 的 64K 与 128K 之间没有可测的中间档：81920 按 57 tok/s 需约 24 分钟，超过 20 分钟单流上限。

## 8. 登录

| 入口 | 结论 | 证据 |
|---|---|---|
| 扫码 | `su.quark.cn/8_iWD15` 二维码 + `getServiceTicketByQrcodeToken` 轮询 | 实测通 |
| 手机号 | `cas.sendSmsCodeForLogin` 发码，`cas/custom/login/commit` 提交，无需图形验证码 | 实测通 |
| 本机导入 | 读夸克浏览器 `Default/Local Extension Settings` | 本机客户端已卸载，未实测 |

## 9. 未决项与硬原因

| 项 | 状态 | 原因与证据 |
|---|---|---|
| host `cost`（美元） | 不写 | 上游只返回积分：`/1/right/bill` 与 `/1/right/credit/usage` 都没有货币字段；没有官方积分兑美元价目表 |
| host `rate`（倍率） | 不写 | `coefficient` 全为空字符串；客户端不显示倍率（`chunks/4968.js` 以 `coefficient` 为显示条件） |
| 本机导入 | 未实测 | 本机没有夸克客户端数据目录，`localQuarkUserData()` 列出的 16 个候选路径全不存在 |
| glm-5.3 / deepseek-v4-pro 的更高输出档 | 未测 | 5 小时窗口 `remaining=0/540`，`reset_at=2026-12-09T11:06:33Z`；上游回复 membership_card「额度已达到上限」 |
| 会话复用 | 未对齐 | 宿主不传会话 id，插件每轮新建 `session_id` |
