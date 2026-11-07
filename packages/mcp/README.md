# MCP 实现状态与待完善事项

本目录负责 MCP Server 配置和连接管理（`config.ts`、`index.ts`）；`packages/tool/mcp/` 将发现的 MCP Tool 接入 Vanta 的工具接口。本文件记录当前实现的边界和后续改进方向，不表示下列功能已实现。

## 当前能力

- 从 `~/.vanta/agent/mcp.json` 读取 `servers` 或 `mcpServers` 配置；配置文件不存在时不启用 MCP。
- 支持本地 stdio 和远程 Streamable HTTP（`type: "http"`）Server 的初始化、分页调用 `tools/list`，以及调用 `tools/call`。
- 在 Agent 创建前发现工具，注册为 `mcp__<server>__<tool>`；连接失败的 Server 不阻止其他 Server 启动。
- `/mcp` 在 TUI 显示启动时的 Server 状态和工具数量；每个 Server 也有独立的 `/mcp:<server>` 斜杠命令，可在命令列表中选择查看其工具，无须输入服务名参数。命令不会请求模型或重新探测连接。
- 支持在 stdio 环境变量及 HTTP 请求头中使用 `${ENV_NAME}` 引用进程环境变量；HTTP 请求头也可以直接配置静态值。MCP 子进程默认只继承 SDK 的默认环境变量和配置中显式指定的变量。
- 使用现有工具参数校验和取消机制；连接/发现请求超时为 10 秒，工具调用超时为 60 秒。
- 仅返回文本结果（或没有文本时的 `structuredContent`）；结果最多保留约 50 KB。非文本和异步任务结果会返回不支持错误。

配置示例：

```json
{
  "servers": {
    "example": {
      "command": "example-mcp-server",
      "args": [],
      "env": {
        "EXAMPLE_TOKEN": "${EXAMPLE_TOKEN}"
      }
    }
  }
}
```

HTTP 配置示例（`mcpServers` 与 `servers` 均可使用）：

```json
{
  "mcpServers": {
    "example": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": { "Authorization": "Bearer ${EXAMPLE_TOKEN}" }
    }
  }
}
```

## 待完善事项

### 连接与生命周期

- 增加旧版 SSE 等其他传输和 OAuth；目前 HTTP 仅支持 Streamable HTTP，并通过静态请求头或环境变量引用提供令牌。
- 完善 TUI 连接诊断：`/mcp` 目前只展示启动时的状态快照，不反映后续断线，也不显示失败原因；启动警告和被忽略的子进程 stderr 仍不便于排查故障。
- 增加异常断线后的状态更新或重连。当前已注册的工具仍可能被模型调用，但此时调用会失败。
- 增加配置/工具热重载。当前只在启动时发现工具；运行中 Server 工具列表变化不会同步到 `ToolManage`、Agent 的工具定义和 system prompt。
- 完善信号退出及异常退出时的子进程清理；当前主要依赖正常退出 TUI 时调用 `McpManager.close()`。

### 工具与协议兼容性

- 支持 MCP resources、prompts 和通知；当前只处理 tools。
- 处理图片、音频、资源链接等非文本内容以及 MCP 异步任务结果；当前会显式报错，不能将这些内容交给模型。
- 改进工具名称映射：目前将不支持的字符替换为 `_`，名称超过 64 字符或映射后冲突的工具会被跳过；需要稳定且可追溯的冲突策略。
- 完善 JSON Schema 兼容性：无法由现有 TypeBox 校验器编译的 MCP 工具会被跳过，并输出警告。
- 完善大结果处理策略；目前截断后无法按页或按资源重新获取被截掉的内容。

### 配置与安全

- 增加用户可控的工具启用/禁用及执行前确认。当前未实现 MCP 工具权限控制，启用的 Server 工具可由 Agent 直接调用。
- 完善配置校验与凭据管理，例如连接参数、环境变量引用和敏感错误信息的处理；不要在配置或日志中暴露令牌。

## 验证

`tests/mcp-http.test.ts` 覆盖 Streamable HTTP 配置、请求头注入、工具发现与调用；`tests/mcp-command.test.ts` 覆盖状态命令。旧版 SSE、断线重连、热重载、复杂 Schema 和非文本内容仍需补测试。
