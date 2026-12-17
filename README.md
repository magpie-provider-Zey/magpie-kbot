# magpie-kbot

把夸克 Kbot 接入 magpie，运行期纯 HTTP。

## 安装

```bash
magpie plugin add github:baijiu666/magpie-kbot
```

## 能力

- 聊天流式/非流式、工具调用与 `reasoning_content`。
- 模型目录运行时拉取；5 小时与 7 天额度窗口、套餐名。
- 浏览器登录、从本机导入、导出账号。

## 已知限制

- 上游月度窗口与 7 天窗口数值重复，不显示月度窗口。
- 细节见 `docs/protocol.md`。

## 许可

MIT
