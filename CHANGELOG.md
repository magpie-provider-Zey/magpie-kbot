# 更新记录

## 0.3.12-local-9 — 2026-12-27

按 Zey 指示去掉 `hiddenModels` 开关：能用的隐藏模型直接正常并入模型列表，不多一个选项。

改了什么：

- `src/models.mjs`：`mergeHiddenEntries` 去掉 `enabled` 开关，新目录非空时总是追加目录缺席的隐藏模型（目录已列不重复、字段以目录为准；空目录按失败不补位）。
- `index.mjs` + `package.json`：移除 `PLUGIN_OPTIONS`、`hostOptionOf`、`input.magpie.option` 读取与 provider `options` 声明（`hiddenModels` 选项不再存在）。
- `tests/nircikt-absorb.test.mjs`：隐藏模型用例改为断言默认并入；删掉开关相关用例。
- `README.md`、`docs/protocol.md`：同步「自动并入」说明。

怎么验证：

- `node --test`、`node scripts/check.mjs .`、`node scripts/doctor.mjs .`、`plugin off/on` 重载；`magpie provider models kbot` 显示 12 条（7 目录 + 5 隐藏）；3426 实发已暴露模型。

未验证：

- 5 条隐藏模型仍未在 `providers.json` 勾选暴露，没走 3426 实发（勾选由 Zey 在 magpie 里管）。

## 0.3.12-local-8 — 2026-12-27

按标准补齐隐藏模型：5 条隐藏模型全部给实测能力规则、显示名与元数据；`qwen3.7-plus`、`qwen3.7-max`、`deepseek-v4-flash-0731` 重新实测并补测视觉 / 工具 / 推理。

改了什么：

- `src/models.mjs`：`MODEL_FAMILY_RULES` 新增 5 条隐藏模型家族（`qwen3.7-plus` 视觉+工具；`qwen3.7-max` 仅工具；`qwen3.7-flash` 视觉+工具；`qwen3p8-27b-browser-agent` 视觉+工具；`deepseek-v4-flash` 仅工具）。`HIDDEN_MODELS` 元数据按公开模型卡与实测对齐：qwen3.7 三条 1M / 131072，`deepseek-v4-flash-0731` 1M（1048576）/ 384000；5 条 `deepThinking: true`（实测 `enable_thinking:true` 返回 reasoning_content）；Agent 模型无公开上限，不写 limit。
- `tests/nircikt-absorb.test.mjs`：隐藏模型用例按实测断言工具调用全通、视觉按表、显示名覆盖公开 id。
- `README.md`、`docs/protocol.md`、`docs/reverse/kbot/protocol.md`：补隐藏模型实测表与能力规则说明。

怎么验证：

- 上游实发（插件登录账号直连 `browser-agent-api.quark.cn`）：
  - 视觉（64×64 纯色 PNG 问颜色，红+蓝两色）：`qwen3.7-plus`、`qwen3.7-flash`、`qwen3p8-27b-browser-agent` 都答对红 / 蓝；`qwen3.7-max` 图请求回「模型暂时无法处理当前内容」；`deepseek-v4-flash-0731` 红答红、蓝答白、绿答蓝（3 次错 2 次）判无视觉。
  - 工具调用：5 条在 `tool_choice` auto / required / 对象形式下都返回 `get_weather` tool_calls，无特例。
  - 推理：5 条带 `enable_thinking:true` 都返回 reasoning_content（长度 65–1128）。
- `node --test`、`node scripts/check.mjs .`、`node scripts/doctor.mjs .`、`plugin off/on` 重载、3426 实发已暴露模型。

未验证：

- 5 条隐藏模型仍未在 `providers.json` 勾选暴露，没走 3426 实发。
- `qwen3p8-27b-browser-agent` 无公开上下文 / 输出上限；`qwen3.7-max` 的 131072 输出取阿里云模型卡（夸克旧客户端配置写 64000），kbot 上游实际上限未压测。
- 输出上限未做长输出压测，`MODEL_FAMILY_RULES` 不写实测 outputLimit。

## 0.3.12-local-7 — 2026-12-27

挖夸克 Kbot 其它可用模型：先对照其它作者（nircikt/magpie-kbot v1.3.3、Johorion/magpie-quark-kbot、xiachang/Quark）与上游 `/harness/models` 实测（8 行 / 7 个 id，没变化；加 `show_hidden` 等参数也还是 7 个）。

改了什么：

- `src/models.mjs`：`HIDDEN_MODELS` 增补上游实测能答、但目录不列的两条：`qwen3.7-flash`（Qwen3.7-Flash，1M 上下文 / 131072 输出 / 推理，元数据取自阿里云公开模型卡）与 `qwen3p8-27b-browser-agent`（Qwen3p8-27B Browser Agent，上游没给元数据，只写 id 与显示名）。原有 3 条（`qwen3.7-plus`、`qwen3.7-max`、`deepseek-v4-flash-0731`）实测仍可答。开关仍默认关，`hiddenModels: true` 才补位；不写 cost/rate。
- `package.json` + `index.mjs`：`hiddenModels` 声明成 provider 开关（`magpie.providers.kbot.options` 与 auth 钩子 `options`），从宿主 `input.magpie.option("kbot", "hiddenModels")` 读取并优先于工厂参数；Zey 可用 `magpie plugin options magpie-kbot '{"hiddenModels": true}'` 打开，再用 `magpie plugin off/on` 重载。
- `tests/nircikt-absorb.test.mjs`：隐藏模型用例按每行的 `deepThinking` 判断 reasoning，不再写死 true；补新两条在表内断言；新增宿主开关用例（`input.magpie.option` 优先）。

怎么验证：

- 上游实发（用插件自己的登录账号直连 `browser-agent-api.quark.cn`，最大 16 token）：`qwen3.7-flash`、`qwen3p8-27b-browser-agent`、`qwen3.7-plus`、`qwen3.7-max`、`deepseek-v4-flash-0731` 均正常开流并答「OK」；`kimi-k3.2-flash`、`deepseek-v4.1-flash-1214`、`deepseek-v4.1-flash`、`kimi-k3.2`、`qwen3.8-plus` 等候选回 404 `llm model not found: [id]`；乱填 id 同款 404，目录模型 `qwen3.8-flash` 能开流做对照。
- `node --test`、`node scripts/check.mjs .`、`node scripts/doctor.mjs .`、`plugin off/on` 重载、3426 实发已暴露模型。

未验证：

- 两条新隐藏模型没在 magpie 里勾选暴露（`providers.json` 由 Zey 管），所以没走 3426 实发；工具调用 / 视觉能力未实测，仍按未实测 false。
- `qwen3p8-27b-browser-agent` 没有上游元数据（上下文/输出/推理），只给 id 与显示名；`qwen3.7-flash` 的窗口取自阿里云公开模型卡而非夸克目录。

## 0.3.12-local-6 — 2026-12-24

对照 nircikt/magpie-kbot v1.3.3（独立同源，无 git 共同历史）按条吸收，不整包合并；本地原有强项（错误脱敏、403 中文提示、1M/K tag、回显归一、文档/LOGO）全部保留。

改了什么：

- `src/harness.mjs`：新增 `wgMint` / `wgRetryable` / `withWgRetry`；`wgOf` 改为优先原样使用落盘三元组，缺三元组才用 ticket 现算。目录、聊天、额度、每日账单四条链路遇鉴权类 401/403（`need login!`、签名/鉴权失败、登录态失效、`wgMinted` 未用过）时现算一次 wg 重试一次；非鉴权错误（超时、5xx、400、模型不存在）不重发，避免双倍计费。429 文案命中额度/积分且不含限流词时标 `quotaExhausted` + `signIn: kept`，给额度耗尽中文 hint。
- `src/harness.mjs` + `src/config.mjs`：新增 `readDailyBill`（`POST /1/right/bill`，读 `today_gifted`）与 `claimMemberGift`（`POST /api/v1/activity/ai-member/gift/claim`，一次性写入动作，只在点卡片按钮时调用）。
- `src/chat.mjs`：已取消请求短路返回 499（`x-magpie-error-category: canceled`），不打上游、不拉目录；`isQuotaExhausted` 让额度耗尽不触发账号冷却。并发名额接入 `gate.acquireSlot`：满额排队，等待超时本地 429 + `Retry-After`（`x-magpie-error-category: concurrency_limit`，文案含「非欠费」），流式在流结束/取消时释放名额。
- `src/request-gate.mjs`：新增账号级并发名额 `acquireSlot` / `inflight`，默认 `maxInflight = min(4, 清单 maxConcurrency)`、`queueWaitMs = 120000`，可由 `KBOT_MAX_INFLIGHT` / `KBOT_QUEUE_WAIT_MS` 覆盖；释放幂等，名额直接交给排头；`snapshot` 带 `maxInflight / queueWaitMs / active / waiting`；导出 `sleepWithSignal`。
- `src/activity.mjs`（新）：积分活动状态 `evaluateActivity` / `checkinStatus`：只认服务端凭据（今日字段、账单 `today_gifted`、北京时间当日流水且排除月赠/充值等），布尔 true 不编造点数；无凭据时 `inactive`，说明积分按月发放。`claimGiftStatus` 为卡片「领取会员赠送」按钮实现，并发合并挂 `globalThis`，取消不污染未取消调用方。
- `src/models.mjs`：目录缓存 TTL 300 秒 → 600 秒（last-good 兜底仍 300 秒）；last-good 返回值加 `Symbol.for("magpie.fellBack")` 与 `stale`，`provider.models` 结果对象带同一标记。新增 `HIDDEN_MODELS`（`qwen3.7-plus`、`qwen3.7-max`、`deepseek-v4-flash-0731`）与 `mergeHiddenEntries`，**默认关**，仅插件选项 `hiddenModels: true` 打开时补位目录缺席的条目；不编造 cost/rate。
- `index.mjs`：`usage` 卡片仅在宿主 `magpie.cardActions === true` 时追加 `claim-gift` 按钮（`导出账号` 始终在）；新增 `auth.checkin`；`auth.action` 支持 `claim-gift`；`loader.fetch` 统一 `new Request(input, init)`，已取消请求与取消中的等待返回 499；`options.catalogNow` 供测试注入时钟。

怎么验证：

- `node --test`：**182 tests / 182 pass / 0 fail**（161 → 182，新增 `tests/nircikt-absorb.test.mjs`）。
- `node scripts/check.mjs .`、`node scripts/doctor.mjs .` 通过；`plugin off/on` 重载；经 3426 实发 kbot。

未验证：

- wg 过期自愈、活动/领取接口、并发名额与 499 均为离线假 fetch 与单测验证；未对上游刻意制造过期凭据或并发压测。
- 活动/赠送接口的路径与响应形状取自 nircikt v1.3.3 的实测记录（`today_gifted`、`status/days/reason`），本地未单独抓包；本账号若返回 NOT_MEMBER 只会如实显示「不符合领取条件」。
- 隐藏模型默认关，未实发验证三条隐藏模型。

## 0.3.12-local-5 — 2026-12-21

改了什么：

- `src/quota.mjs`：`resetFieldsOf` 只把未来的 `reset_at` 写进窗口的 `resetsAt`；过去或为 0 的值不再输出，避免宿主卡片显示「重置时间已过」。兼容秒级与毫秒时间戳（小于 1e12 按秒处理），无效日期同样忽略；`quotaWindowsOf` / `poolWindowOf` / `resetFieldsOf` 支持传入 `now` 便于测试。
- 测试：`tests/quota.test.mjs` 固定抓包时间验证 7 天窗口 `resetsAt`，新增过去/为零 `reset_at` 不输出、秒与毫秒时间戳转换用例。

怎么验证：

- `npm test`（`node --test`）、`npm run check`、`node scripts/doctor.mjs .`。

未验证：

- 未对真实上游重新抓包；只按已抓到的 `reset_at` 形状与注入时间离线验证。

## 0.3.12-local-4 — 2026-12-18

改了什么：

- `src/models.mjs`：`modelTagOf` 合并前先剥离上游 tag 中已有的上下文 K 片段（`229K`、`上下文 · 229K` 等），避免 `229K · 229K`；`clipTag` 改为按码点截断，代理对安全且总长 ≤16 字。
- `scripts/check.mjs`：未跟踪文件门禁改用 `git ls-files --others --exclude-standard -z`，仅显式白名单 `assets/icon.png`，可抓未跟踪目录、含空格路径与非 JS 文件。
- 测试：models 补上下文 K 片段剥离与代理对安全截断用例；contract 补 check 未跟踪门禁用例（临时 git 仓库：目录/含空格/非 JS 文件与 `assets/icon.png` 白名单）；同步 README、`docs/protocol.md`、`docs/parity.md`、`NOTICE.md`。

怎么验证：

- `npm test`（`node --test`）：**159 tests / 159 pass / 0 fail / 0 skipped**，exit 0（156 → 159）。
- `npm run check`（`node scripts/check.mjs .`）：**通过 157 · 失败 0**，exit 0。

未验证：

- 未联网、未改 magpie 配置/凭据、未同步安装目录、未执行 `magpie off/on`、未 commit/push。
- 未对真实上游发请求；上游 tag 实际取值未在抓包中出现（当前全为空串），片段剥离只基于任务给出的形状与合成用例。

## 0.3.12-local-3 — 2026-12-18

改了什么：

- 上下文显示与 tag：真实上下文 ≥ 1,000,000 统一写 `limit.context = 1,000,000`（`glm-5.3` 1048576 → 1000000，前端显示 1M 而非 1.0M）；不足 1M 保留真实值并写模型 tag（`kimi-k2.7-code` `229K`、`MiniMax-M2.5` `197K`）；上游已有 tag 合并为 `K · 原tag` 并截断到 16 字以内；1M 模型不加上下文 tag，保留上游非空 tag。
- 显示名：保证包含公开 id 的字母数字（与前端 `rawId` 规则一致），`deepseek-v4.1-flash-1017` 显示名补 `1017` 为 `DeepSeek-v4.1-flash 1017`。
- 可用性过滤：`provider.models` 只列可用模型，剔除上游 `show:false`（`disabled`）与 `UNAVAILABLE_MODEL_IDS`；过滤结果为空时回退完整目录；不新增可用性标签。上游当前无逐模型权限/套餐字段，7 个模型实测可用。
- 回显归一：流式每帧（含收尾 usage 帧）与非流式 JSON 的 `model` 统一写请求的公开模型 id（去 `kbot/` 前缀，大小写/显示名/别名等价），不再回退宿主请求名，也不透传上游 raw id；`isRequestEcho` 改为大小写不敏感。
- README 顶部加本地 LOGO `assets/icon.png`（由 `package.json` 的 `magpie.icon` 解码），`package.json` 的 `files` 加 `assets`；同步 README、`docs/protocol.md`、`docs/parity.md`、`NOTICE.md`。
- 测试与门禁：models/chat/properties/contract 测试补上下文/tag/过滤/回显覆盖；`scripts/check.mjs`、`scripts/doctor.mjs` 增加对应断言。

怎么验证：

- `node --test`：**156 tests / 156 pass / 0 fail / 0 skipped**，exit 0（151 → 156）。
- `node scripts/check.mjs .`：**通过 157 · 失败 0**，exit 0。
- `node scripts/doctor.mjs .`：**通过 45 · 失败 0**，exit 0（只读，不输出凭据）。
- 改动 `.mjs` 文件全部 `node --check` 通过。

未验证：

- 未联网、未改 magpie 配置/凭据、未改其他插件、未同步安装目录、未执行 `magpie off/on`、未 commit/push。
- 未对真实上游发请求；可用性过滤只基于抓包字段（`show`）与不可用名单，上游未来若新增逐模型权限/套餐字段需再接入。

## 0.3.12-local — 2026-12-17

改了什么：

- 响应 `model` 回显：流式与非流式都读取上游帧 `model`，只重写空值、与请求等价的回声（含去 `kbot/` 前缀等价）与已知假标签表 `ECHO_MODEL_LABELS`；未知上游值原样透传，保留真实换模型证据。
- 聊天流超时：`openChat` 新增首包 60 秒与数据块空闲 120 秒超时，超时转 504 `stream_first_byte_timeout` / `stream_idle_timeout`；每次数据块重置空闲计时；非流式聚合同样受控。
- 错误分类与脱敏：403 按内容过滤 / 风控 / 权限 / 通用分类并给中文 `hint` 与 `x-magpie-error-category` / `x-magpie-error-hint` 响应头；429 保留 `Retry-After` 并给限流 hint；404 给中文 hint；新增 `src/redact.mjs`，错误消息、错误正文、SSE 错误帧、登录页与 `uop` 错误统一脱敏。
- 账号冷却与节流：新增 `src/request-gate.mjs`，按账号隔离 429 冷却（按 `Retry-After`，上限 60 秒）与 403 风控指数退避（30 秒起，上限 10 分钟），冷却期内本地返回 429/503 + `Retry-After` 不发上游；支持 `KBOT_MIN_INTERVAL_MS` 等环境变量；成功清零连击。
- 目录缓存 last-good：`createCatalogCache` 在加载失败时保留旧快照短时兜底 300 秒并标 `stale`，失败不写入新缓存，冷启动或超过兜底窗口才抛错。
- 模型目录单源：`src/models.mjs` 的 `MODEL_FAMILY_RULES` 统一派生视觉、工具调用、实测输出上限与 kimi/MiniMax `tool_choice` 特例；新增 `MODEL_ALIASES`、`UNAVAILABLE_MODEL_IDS` 配置点（当前为空）；`chat.mjs` 不再定义模型正则。
- 续期契约与锁：新增 `src/refresh-lock.mjs`，按账号身份 single-flight 合并并发 refresh、成功短时回放 60 秒、失败不缓存；浏览器登录账号（无 `userDataDir`）保持 `refresh: ""` / `expires: 0`，不自动续期；契约写入 `docs/protocol.md`。
- `reasoning_content` 在流式 delta 与非流式 message 双写 `reasoning`；`errorOfFrame` 不再把 `code: "0"` 当作错误帧。
- 工程化：README 补模型表、文件对照、命令与已知限制；新增 `NOTICE.md`、`scripts/doctor.mjs`（只读健康检查）、`scripts/probe-live.mjs`（经 3426 的只读 `GET /v1/models` 探活，默认不联网）；`package.json` 增加 `test` / `check` / `doctor` / `probe` scripts。
- 第一轮（同日晚些前）改动保留：非流式 `reasoning_content` 累加、家族能力匹配、同 id 多行目录聚合、登录页定时器/端口生命周期、非聊天请求 20/15 秒超时、SSE 末尾残留行与多行 `data:` 拼接。

怎么验证：

- `node --test`：**151 tests / 151 pass / 0 fail / 0 skipped**，exit 0（基线 92 → 151；新增 `tests/redact.test.mjs`、`tests/request-gate.test.mjs`、`tests/refresh.test.mjs`、`tests/doctor.test.mjs`、`tests/probe-live.test.mjs`，扩充 models / harness / chat / properties / contract）。
- `node scripts/check.mjs .`：**通过 145 · 失败 0**，exit 0。
- `node scripts/doctor.mjs .`：**通过 39 · 失败 0**，exit 0（只读，不输出凭据）。
- 改动/新增 `.mjs` 文件全部 `node --check` 通过；补丁集重放结果见 `E:\Claude\.code\magpie-runtime\plugin-patches\magpie-kbot\README.md`。

未验证：

- 未对真实上游发任何请求：首包 60 秒、空闲 120 秒、429/403 冷却阈值与 `Retry-After` 上限均为保守取值，只在假 fetch / 假时钟下验证。
- 未在真实浏览器走完整扫码/短信登录；`uop` 与登录页超时、脱敏用假 fetch 验证。
- 浏览器登录账号续期能力未实测（上游未验证存在可用的票据续期接口）；本机导入路径仍无本机客户端可测。
- 响应 `model` 透传未知值后宿主 swapped 判定的真机表现未测；`probe-live.mjs --run` 未执行。
- 补丁集重放只覆盖本地临时副本，未执行 `magpie plugin off/on` 或重启网关。

## 0.3.12 — 2026-12-16

- 模型目录缓存与额度缓存补并发合并（single-flight）与 64 条上限：`src/models.mjs` `createCatalogCache` 同一 key 的并发 miss 共享一次加载；`index.mjs` `usageFor` 同一账号并发 miss 共享一次上游读取；失败不缓存、下次重试。
- 实测：20 路目录冷 miss 加载次数 20→1（34→36 ms，假 load 30 ms）；10 路额度冷 miss 上游调用 10→1（49 ms）；`node --test` 77 项、`node scripts/check.mjs` 125 项通过，skill check 18 项通过。

## 0.3.11 — 2026-12-13

- 修复本地登录页模块导入失败：`src/login-page.mjs` 从 `config.mjs` 导入不存在的 `LOGIN_ORIGIN`，动态导入报 `does not provide an export named 'LOGIN_ORIGIN'`。改为从 `manifest.mjs` 导入。
- 新增导入测试，防止本地登录入口再次因缺失导出而不可用。
- 测试：`node --test` 71 项通过；`node scripts/check.mjs .` 通过 125 · 失败 0。

## 0.3.10 — 2026-12-13

- 工具结果里的图片：Kbot 不读 `role:"tool"` 的 `image_url`；纯红图放工具结果答「黑色」，放 user 消息答「红色」。`relocateToolImages` 把工具图片移到后续 user 消息并加 `[Image from tool result <name>:]` 标签，工具消息保留文字与说明；没有后续 user 时补一条。
- 实测：同一红图移动后经插件链路 200、`finish_reason:"stop"`、回答「红色」。
- 测试：`node --test` 70 项通过；`node scripts/check.mjs .` 通过 125 · 失败 0。

## 0.3.9 — 2026-12-13

- 目录外模型不再本地 404：`entryForRequest` 在目录里找不到时用请求 id 生成兜底条目（带 `kbot/` 前缀时取最后一段），原样交上游判定。`chatResponse` 只在没有模型 id 时返回 400。
- 测试：`node --test` 68 项通过；`node scripts/check.mjs .` 通过 125 · 失败 0。新增目录外 id 与 `kbot/` 前缀兜底断言。

## 0.3.8 — 2026-12-13

- 工具调用按原生形态验收并修形状：`tools` / `tool_choice` / `parallel_tool_calls` 转发，SSE `delta.tool_calls` 原样回传。7 个模型都返回 200、`finish_reason:"tool_calls"`、工具名 `get_server_time` 与参数 `{}`。
- `tool_choice` 按模型归一：`kimi-k2.7-code` 拒绝 `required`（400 `The tool_choice ...`）→ 发 `auto`；`MiniMax-M2.5` 拒绝对象形式（400）→ 发 `required`；`none` 时删 `tools` 与 `tool_choice`（MiniMax 忽略 none）；字符串函数名（上游一律 400）→ `auto`。
- 修工具 schema 与历史：`parameters` 为数组 / 字符串 / null 补 `{type:"object",properties:{}}`（修前上游 400 `invalid request body`）；历史 `function.arguments` 是对象时转 JSON 字符串（修前 400）；历史缺 `id` 与工具结果缺 `tool_call_id` 按位置补稳定 id 并配对（修前 200 但模型重复调用）。
- 非流式 `finish_reason` 保留上游值，`length` 不再被写成 `stop`。
- `capabilities.toolcall` 改为实测名单：目录里 7 个模型为 true，未实测的新模型为 false。
- 测试：`node --test` 68 项全绿；`node scripts/check.mjs .` 通过 125 · 失败 0。新增工具 schema、tool_choice 归一、历史 id 与参数、响应 id 补齐、流式跨 chunk、非流式 finish_reason 用例与 3 条属性不变量。
- 真实账号经插件链路（`auth.loader` 的 `fetch`）：文本、工具非流式、工具流式、工具结果回传（流式与非流式）、schema 修复、kimi/MiniMax 归一都返回 200。积分 1328.89 → 1328.15（12 次请求，0.74 积分）。
- 原始记录：`docs/reverse/kbot/captures/chat-tools-plugin.json`；协议说明 `docs/reverse/kbot/protocol.md` §5「工具调用」。

## 0.3.7 — 2026-12-13

- 额度窗口不再写 `pool`。宿主把 `pool` 当作「共用一份额度的模型组」：账号里只要有一个窗口带 `pool`，整个账号的窗口就按组重排，每组先画一个灰色组名（即 `pool` 的值「积分」）。来源：宿主 0.1.6343 内嵌 `assets/app.js` 的 `familyWindows`、`poolWindows`、`poolLine`。
- 测试：`tests/quota.test.mjs` 断言任何窗口都不带 `pool`。
- 文档：`docs/reverse/kbot/protocol.md` §6 与 `docs/parity.md` 额度行同步。

## 0.3.6 — 2026-12-12

- 额度卡片去掉月度窗口：`src/quota.mjs` 的 `POOL_WINDOWS` 只留 `five_hours` 与 `week`。上游把 `week.used` 与 `month.used` 报成同一值（`captures/quota.json` 均为 `13.33`，`limit` 分别为 1200 与 2000），两张卡片分子相同、只差分母，容易被读成插件算错。5 小时与 7 天覆盖短长两个周期，足以表达额度；上游以后给出独立月度用量再加回。
- 顶层 `current_credits` 兜底逻辑保留：两池都不存在时仍出余额窗口。
- 测试：`tests/quota.test.mjs` 改为两窗口断言并新增「月度不单独出窗口」；`tests/properties.test.mjs` 断言窗口名不含「月度额度」；`scripts/check.mjs` 断言捕获只出 5 小时与 7 天两个窗口。
- 文档：`docs/reverse/kbot/protocol.md` §6 与 `docs/parity.md` 额度行写明去掉月度窗口的理由。

## 0.3.5 — 2026-12-12

- 去掉 `five_hours` 与 `week` 的 `aside`：上游在这两个窗口耗尽后直接阻断请求（`docs/reverse/kbot/protocol.md` §7 记 `five_hours` `remaining=0` 时返回 membership_card「额度已达到上限」），按 skill 8.4 第 9 条，`aside` 只给「用完不停账号」的窗口。三个同单位窗口现在全部写 `pool: "积分"` 标同组，窗口名不变。
- 测试：`tests/quota.test.mjs` 断言三个窗口都带 `pool`、都不带 `aside`；`tests/properties.test.mjs` 与 `scripts/check.mjs` 同步。
- 文档：`docs/parity.md` 额度行与 `docs/reverse/kbot/protocol.md` §7 写明阻断证据与去 `aside` 的理由。

## 0.3.4 — 2026-12-12

- 额度按 skill 8.2 判定表重写：`limit > 0` 且能算出已用时画条；`limit` 为 0 或缺失、`remaining > 0` 时给余额窗口（`balance` + 纯数字 `balanceText`）；`limit === 0` 且已用大于 0 给「已用尽」，已用为 0 或缺失给「无可用额度」；`limit < 0` 给「未设上限」；字段全缺失给「未提供额度数据」；没有总量与剩余、只有已用时不出窗口。
- 修掉「`limit` 为 0 或缺失时整条窗口消失」：现在三种缺失情形都有对应文案，不再静默丢窗口。
- 修掉「`remaining` 缺失按 0」：不再用 `?? 0` 补缺，缺失走判定表第 6 行，不显示 100% 已用。
- 修掉三条同单位窗口并列：`five_hours` 与 `week` 带 `aside: true` 与 `pool: "积分"`；`month` 当主窗口，不写 `pool`（宿主会把 pool 加在名称前，主窗口写了会变成「积分 · 月度额度」）（用完只停当前窗口，不停账号）。
- 画条窗口不再带 `display`；`balanceText` 用纯数字，不用 `toLocaleString`。
- 顶层 `current_credits` 只在三个池都不存在时兜底成余额窗口（它与 `month.remaining` 相等，不重复显示）。
- 验证：`node --test` 55 项全绿；`node scripts/check.mjs .` 通过 136 · 失败 0；真机 `magpie quota kbot --json` 见交付记录。

## 0.3.3 — 2026-12-11

- `marker` 改为仅在 `used > 0` 时输出：已用为 0 的窗口不再给 `marker`；有已用时 `marker` 仍等于 `used`。
- 验证：`node --test` 42 项全绿；`node scripts/check.mjs` 通过 98 · 失败 0；真机 `magpie quota` 显示 `5 小时额度 0% (0 / 540 积分)`、`7 天额度 55% (655.17 / 1,200 积分)`，无报错。

## 0.3.2 — 2026-12-11

- 额度窗口加 `marker`：5 小时、7 天、月度三个窗口的 `marker` 等于 `used`（宿主 0.1.6037+ 在 meter 该位置画竖线）。
- 验证：`node --test` 42 项全绿；`node scripts/check.mjs` 通过 98 · 失败 0；属性测试「不变量 3」加 `marker === used`；真机 `magpie quota` 显示 `7 天额度 55% (655.17 / 1,200 积分)`、`月度额度 33% (655.17 / 2,000 积分)`，无报错。

## 0.3.1 — 2026-12-09

- 计费核实：账单接口在 `POST https://browser-agent-api.quark.cn/1/right/bill`（harness 头签名，body `{need_daily,utdid}`），返回 `balance`、`right_type:credits`、`today_consumed`；`/1/right/detail` 返回 `total_granted`、`total_consumed`。`agent-member.quark.cn` 上的同名路径返回 500。
- 倍率核实：`/harness/models` 的 `coefficient` 7 个模型全为空；客户端只在 coefficient 可解析时显示倍率，因此本渠道不计倍率。plugin 新增 coefficient→`rate` 映射，为空时不写。
- 计费单位：积分按 token 扣。实测每 1M 输入 token 的积分价：flash 83、max 819、deepseek-v4-pro 1197、deepseek-v4.1-flash 74、glm-5.3 1600、kimi 644、MiniMax 203。4 个模型的实测等于目录 `cost.input × 100`，即 1 积分 = ¥0.01。
- host `cost` 不写：上游只给积分与人民币列表价，没有美元价目表。
- glm-5.3 视觉核实为不支持：`data:image/png` 返回 200 但只有 role 帧、无 content/finish/usage（4 次）；远程图片 URL 返回 `LLM_BAD_REQUEST`/`InternalError.Algo.InvalidParameter`；Anthropic 形状图片未被投递。`input.image` 保持 false。
- 输出上限实测：flash 128000、kimi 16384、MiniMax 32768 达标；qwen3.8-max 64K 达标，128K 在 1200 秒被单流上限断开，故 `limit.output` 由 128000 改为 65536；glm-5.3 与 deepseek-v4-pro 32K 达标，更高档因 5 小时额度耗尽未测（`remaining=0/540`，重置 2026-12-09T11:06:33Z，上游回复 membership_card）。
- 「从本机导入」由 api 改为 oauth：宿主账号卡片显示「账号」，不再显示「密钥」；去掉 prompts，accountId 用本机昵称。
- 本机已存 kbot 账号的 `type` 由 api 迁移为 oauth，备份在 `plugin-auth.json.bak-kbot-oauth-20261209`。
- 新增逆向产物：`captures/cost.json`、`captures/vision-glm.json`、`captures/output-limits.json`。

验证：

```bash
node --test                    # 42 项全过
node scripts/check.mjs .       # 98 项全过
magpie provider test kbot      # 见交付记录
magpie provider kbot           # account 行显示昵称
```

## 0.3.0 — 2026-12-09

- 修复聊天：上游要求扁平请求体。旧实现包了一层 `{requestId, body}`，所有聊天请求返回 `PARAM_INVALID`（`magpie provider test kbot` 3 毫秒返回错误）。改用扁平体并补 `session_id` / `request_id` / `turn_id`。
- 修复工具调用与图片：旧实现把 `tools` 丢掉、把图片拍平成文本。现在转发 `tools`、`tool_choice`、`image_url`、assistant `tool_calls` 与 `tool` 消息。
- 转发 `reasoning_content` 与 `usage`；`finish_reason` 的字符串 `"null"` 归一为 null。
- 模型目录改为运行时拉取：删掉手写 `FALLBACK_MODELS`。目录失败返回明确错误，不伪造列表。
- 目录对账：上游 8 行去重后 7 个 id，与 `magpie models` 一致。多档上下文取最大档。`show:false` 列出并标 `disabled`。
- 视觉能力按实测写入：`deepseek-v4.1-flash-1017`、`kimi-k2.7-code` 实测能识别图片，上游 `multimodal:false` 不可靠。
- 额度改为三窗口（5 小时 / 7 天 / 月度），删除重复的「额度」窗口；`used` 取上游 `used`，`resetsAt` 取 `reset_at`。
- 套餐直接取 `member_name`，删除 `NORMAL → 体验版` 的自造映射。
- 性能：目录缓存 300 秒、额度缓存 60 秒，目录并发合并为一次请求；无效请求审计见 `docs/parity.md`。
- 清理：删除 `FALLBACK_MODELS`、未使用的 `selectModel` 回退、`chat.headers` 空钩子、本地重复的 `withExportAction`；登录 origin 与路径移入清单与 `src/config.mjs`。
- 新增 `src/manifest.mjs`、`src/models.mjs`、`src/quota.mjs`、`src/chat.mjs`。
- 逆向产物入库：`docs/reverse/kbot/protocol.md`、`endpoints.json`、`captures/`。

验证：

```bash
node --test                    # 39 项全过
node scripts/check.mjs .       # 全过
magpie provider test kbot      # 见交付记录
```

## 0.2.2 — 2026-12-09

- 新增「导出账号」卡片动作：把本渠道在 `plugin-auth.json` 里的账号导出成 OpenCode auth.json 兼容文件，落到 `~/Downloads/magpie-kbot-accounts-<时间戳>.json`，权限 0o600。

## 0.2.1 — 2026-12-06

- 浏览器登录页改为三平台打开：Windows `start`、macOS `open`、Linux `xdg-open`。
- 从本机导入改为三平台路径探测，枚举夸克浏览器全部已登录账号，新增 `auth.import` 多账号导入。
- 上游 429 限流、402 额度不足、401 登录失效按原状态码返回，交给宿主切换账号。

## 0.2.0 — 2026-12-06

- 登录方式收敛为两个入口：`浏览器登录`（本地自建登录页）与 `从本机导入`。
- 本地登录页同时提供扫码与手机号两种官方入口。
- 处理入口票换新票：`cas.getUserBasicInfoByServiceTicket` 返回新票时自动替换。
- 逆清 WSG 通道与签名；新增 `src/login-page.mjs`、`src/uop.mjs`。
- 删除旧的 9 个按渠道拆分的登录模块。

## 0.1.1 — 2026-12-06

- 并发按实测取值：短请求阶梯 1/2/3/4/6/8/12/16 全部成功；24 路开始排队。`maxConcurrency` 取 16。
- 额度窗口 `amount` 改为已用量；5 小时与 7 天限额不再伪造 `limit`。
- `systemPrompt.firstLine` 标注未核实，代码跳过首行改写。
- 删除死代码 `messagesToPrompt` 与旧 `tests/smoke.mjs`。

## 0.1.0 — 2026-12-06

- 首个版本：聊天、模型目录、额度、套餐，纯 HTTP 运行。
