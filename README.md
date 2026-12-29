# Vanta

终端中的 AI 编程代理。

## 能力

- 多模型接入：支持 OpenAI Responses 与 Anthropic Messages，可切换模型和推理强度。
- 工具执行：执行 Shell 命令、读写和编辑文件、应用补丁、搜索文件、抓取网页。
- 会话管理：支持新建、恢复、Fork 和上下文压缩。
- 扩展能力：支持 Skill 和 MCP 工具。

## 代理配置

Bash 子进程和 `web_fetch` 会自动读取 `~/.vanta/.env` 中的代理配置：

```dotenv
HTTP_PROXY=http://127.0.0.1:7897
HTTPS_PROXY=http://127.0.0.1:7897
ALL_PROXY=http://127.0.0.1:7897
NO_PROXY=localhost,127.0.0.1,::1
```

进程环境变量优先于该文件。
