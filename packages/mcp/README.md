# MCP 实现说明

本目录实现 Vanta 的 MCP 客户端侧能力；`packages/tool/mcp/` 负责把发现的远程 MCP Tool 适配为 Vanta 的 `BaseTool`。当前实现只覆盖 MCP 的 tools 能力，不是完整 MCP Host。

## 文件职责

- `config.ts`：读取和校验 `~/.vanta/agent/mcp.json`，解析环境变量引用。
- `connection.ts`：管理单个 MCP Server 的传输、初始化、工具发现、调用、断线检测、重连和关闭。
- `index.ts`：`McpManager`，负责并行启动 Server、聚合工具、维护状态快照和统一关闭。
- `naming.ts`：生成稳定且唯一的 Vanta 工具名。
- `types.ts`：MCP Server 状态类型。
- `../tool/mcp/index.ts`：`McpTool`，转换 MCP 工具结果和错误。

## 当前能力

### 配置

- 默认配置文件为 `~/.vanta/agent/mcp.json`；文件不存在时不启用 MCP。
- 顶层必须且只能包含 `servers` 或 `mcpServers` 之一。
- 支持两种 Server：
  - stdio：`command`、`args`、`env`
  - Streamable HTTP：`type: "http"`、`url`、`headers`
- 单个 Server 配置错误会记录为该 Server 的失败状态并触发警告，不会阻止 Vanta 启动或其他 Server 连接。
- 配置文件缺失、JSON 解析失败或顶层结构错误会降级为警告，不抛出到应用启动流程。
- stdio 环境变量和 HTTP 请求头支持 `${ENV_NAME}` 引用；引用的进程环境变量缺失时，该 Server 连接失败。
- stdio 子进程默认使用 SDK 提供的默认环境变量，再叠加配置中的显式环境变量。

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

HTTP 示例：

```json
{
  "mcpServers": {
    "example": {
      "type": "http",
      "url": "http://127.0.0.1:3000/mcp",
      "headers": {
        "Authorization": "Bearer ${EXAMPLE_TOKEN}"
      }
    }
  }
}
```

### 连接与生命周期

- `McpManager` 在启动时并行连接所有有效 Server，状态和返回的工具顺序与配置顺序一致。
- 初始化和工具发现超时默认为 10 秒，工具调用超时默认为 60 秒；可通过 `McpManagerOptions` 覆盖。
- `tools/list` 支持分页、重复游标检测和重复远程工具名检测。
- 无法通过现有 TypeBox 校验器编译的输入 Schema 会导致该工具被跳过并输出警告。
- Server 状态包括 `starting`、`connected`、`reconnecting`、`failed`、`closed`，失败时保留不含配置凭据的错误说明。
- 支持连接后的 `onclose` / `onerror` 检测；连接断开后状态更新为 `failed`。
- 下一次工具调用发现连接不可用时会尝试重新连接；已经发出但结果不明确的调用不会自动重试，避免重复执行副作用。
- `start()` 支持并发调用复用同一次启动，重复调用会先关闭旧连接再重新建立。
- `close()` 幂等，会关闭活跃和启动中的 Client，并阻止后续调用和重连。

### 工具映射与命名

- 工具注册名格式为 `mcp__<server>__<tool>`。
- Server 名和工具名中不支持的字符替换为 `_`。
- 名称超过 64 字符、映射后冲突，或存在 `__` 边界歧义时，截断并追加来源的 SHA-256 短哈希后缀。
- 名称在重连和重新启动后保持稳定。

### 工具调用与结果

- 使用 Vanta 现有 `ToolManage` 完成参数解析、Schema 校验、并发控制和取消信号传递。
- 支持文本内容。
- 支持 PNG、JPEG、GIF、WebP 图片内容，单张图片复用统一大小上限。
- 支持资源链接，以及文本形式的 embedded resource。
- 没有文本内容时回退到 `structuredContent` 的 JSON 序列化结果。
- MCP 返回 `isError: true` 时转换为失败的 Vanta 工具结果。
- 不支持的音频、二进制资源、未知内容类型和不支持的图片 MIME 会明确返回错误。
- 文本结果超过约 50 KB 时截断，并提示结果已截断；UTF-8 截断不会切断多字节字符。

### TUI 集成

- `/mcp` 显示 Server 状态和工具数量。
- 每个 Server 提供独立命令 `/mcp:<server>` 查看其工具列表。
- 当前 TUI 命令只读取启动时的状态快照，不请求模型，也不主动重新探测连接。

## 当前未实现

### MCP 协议能力

- 未实现 resources、resource templates 和资源订阅。
- 未实现 prompts。
- 未实现 logging、completion、ping 和 MCP 异步任务。
- 未实现 Server 发起的 Roots、Sampling 和 Elicitation 请求。
- 未实现 Client 能力协商中的可选能力，只使用 SDK 默认客户端能力。
- 未处理运行中的 `tools/list_changed` 等通知。

### 传输与认证

- HTTP 仅支持 Streamable HTTP，不支持旧版 SSE。
- 未实现 OAuth、动态客户端注册、令牌刷新和交互式登录。
- 未提供代理、TLS 自定义、限流和自定义重试策略配置。
- stdio 子进程的 stderr 当前被忽略，失败时无法查看子进程诊断输出。
- 未处理进程信号退出和异常退出时的完整子进程清理；主要依赖正常关闭时调用 `McpManager.close()`。

### Host 编排与安全

- 未实现按 Server 或工具启用的权限控制、禁用列表和调用前确认。
- 未实现调用审计、操作日志和行为配额。
- 未实现配置热重载和工具列表热更新。
- 重连时会重新发现工具并更新连接内部记录，但不会同步新增或删除的工具到 `ToolManage`、Agent 工具定义和 System Prompt。
- 未实现大结果分页或资源化，超出限制的内容只保留截断结果。
- 未实现 `outputSchema` 校验和 Tool annotations 的策略处理。
- 未实现更完整的诊断 UI；`/mcp` 仍不显示后续断线变化、失败原因和 stderr。

## 使用接口

```ts
const manager = new McpManager()
const tools = await manager.start(message => console.warn(message))
const statuses = manager.getStatus()
await manager.close()
```

构造函数也接受配置文件路径或 `McpManagerOptions`：

```ts
const manager = new McpManager({
  configPath: '/path/to/mcp.json',
  startupTimeoutMs: 10_000,
  requestTimeoutMs: 60_000
})
```

## 验证

- 代码变更需要运行 `pnpm run typecheck` 和 `pnpm run build`。
- 当前仓库没有 MCP 自动化测试文件；异常配置隔离、命名冲突、文本/图片/结构化结果、失败状态和断线重连目前通过临时 stdio 集成脚本验证。
