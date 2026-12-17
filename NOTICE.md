# NOTICE

本目录是 magpie-kbot 0.3.12 的本地打磨副本，provider id 保持 `kbot`，用于本机 magpie 的夸克 Kbot 渠道。

## 来源与许可

- 上游：`baijiu666/magpie-kbot` 0.3.12（MIT License，Copyright 2026 baijiu666）。上游仓库在 2026-12-17 返回 404，本机以 `plugin-patches/_upstream/kbot-0.3.12` 的冻结副本作为干净基线，补丁只在本机重放，不提交上游。
- 本目录的 `LICENSE` 保留上游 MIT 文本。

## 本地修改

- 第一轮（2026-12-17）：非流式 `reasoning_content`、模型能力按家族正则、同 id 多行目录聚合、登录页定时器与端口生命周期、非聊天请求超时、SSE 边界解析。
- 第二轮（2026-12-17）：响应 `model` 回显只重写已知回声、聊天流首包/空闲超时、403 风控/内容过滤/权限分类与中文提示、错误脱敏模块、429/403 按账号冷却与指数退避、目录缓存 last-good 兜底、模型目录单源规则与别名/不可用名单、本机导入续期 single-flight 锁、README/CHANGELOG/NOTICE/doctor/probe 工程文档与脚本。
- 第三轮（2026-12-18）：上下文 ≥1M 统一显示 1,000,000、不足 1M 写 K tag 并与上游 tag 合并（≤16 字）；显示名补齐公开 id 字母数字；`provider.models` 可用性过滤（disabled / `UNAVAILABLE_MODEL_IDS`，空结果回退完整目录）；响应 `model` 统一回显公开 id、不透传上游 raw id；README 本地 LOGO 与文档/门禁同步。
- 复核修复（2026-12-18）：上游 tag 先剥离已有上下文 K 片段再合并（代理对安全截断 ≤16 字）；`scripts/check.mjs` 未跟踪门禁改用 `git ls-files --others --exclude-standard` 并显式白名单 `assets/icon.png`。

## 参考

以下项目只作为工程质量与交互模式参考，本目录代码按 kbot 协议重写，未复制其私有资产或凭据：

- `E:\Claude\marvis-plugin`（MIT）：响应 model 回显规则、错误分类提示、错误文本脱敏、请求节奏/风险冷却、续期锁思路。
- `magpie-bohr` 本地分支（基于 `baijiu666/magpie-bohr`，MIT）：SSE 首包/空闲超时、按账号冷却与 `Retry-After` 处理思路。

## 数据与声明

- 仓库与文档不包含真实账号昵称、utdId、票据、Cookie 或其他凭据；`docs/reverse/kbot/captures/` 为脱敏后的协议样本。
- 本插件为非官方插件，与夸克 / Kbot 没有隶属或合作关系；上游协议可能变化，使用风险自负。
