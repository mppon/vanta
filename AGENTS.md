# Vanta 项目开发规范

## 项目概览

Vanta 是一个 TypeScript/Node.js coding agent，包含模型协议适配、工具执行、Skill、MCP、会话持久化和终端 UI。

当前运行链路如下：

```text
src/index.ts
  -> createVantaHost（src/application-host.ts）
      -> ModelConfigStore
      -> SkillRegistry
      -> McpManager
      -> SessionManager
      -> SessionController
      -> VantaAgent
      -> VantaApplication

src/cli.ts
  -> ApplicationRuntime
      -> createVantaHost
      -> VantaUI
```

Agent 内部只使用 `packages/agent/protocol` 中的统一消息和事件类型。OpenAI Responses API 与 Anthropic Messages API 的原始结构只允许出现在各自的客户端适配器中。

## 目录职责

### `src/index.ts`

- 作为包入口，只负责导出 `createVantaHost`、`VantaApplication`、`ModelConfigStore` 及前端需要的类型。
- 保持零副作用，导入这个入口不得启动 TUI、读取配置或创建 Agent。
- 不导出 `ApplicationRuntime` 和 TUI 相关实现。
- 不在这里注册工具、创建 Agent、读取 session 或实现 TUI 行为。

### `src/cli.ts`

- 只负责创建 `ApplicationRuntime`、调用 `start()` 和处理顶层异常。
- 不在这里注册工具、创建 Agent、读取 session 或实现 TUI 行为。

### `src/application-host.ts`

- 提供 `createVantaHost`，负责组装应用依赖：ModelConfigStore、SkillRegistry、McpManager、SessionManager、SessionController、VantaAgent、PermissionController、ToolManage 和 VantaApplication。
- 在这里注册全部工具（内置工具、MCP 工具和 Web 工具）。
- 负责构建 System Prompt、创建模型客户端，并通过返回的 `shutdown` 关闭 Agent 请求、session 写队列和 MCP 连接。
- 不实现 session 的创建、恢复、fork 细节，不实现 Provider 协议转换和工具执行逻辑。

### `src/application-runtime.ts`

- 作为 CLI 运行时包装 `createVantaHost`，启动 `VantaUI` 并转发关闭操作。
- 不在这里创建模型客户端、注册工具或组装其它依赖。
- 不实现 session 的创建、恢复、fork 细节。具体操作交给 `SessionController`。
- 不实现 Provider 协议转换、工具执行逻辑或 TUI 组件行为。

### `src/config/models.ts`

- 负责读取和保存 `~/.vanta/agent/models.json`。
- 负责模型配置校验、选中模型维护和原子写入。
- 逐条校验模型配置，无效条目按字段报告并跳过，不影响其他有效条目；写回配置时保留无效条目原文。
- 不创建模型客户端，不发起网络请求，不处理 TUI 选择器。

### `src/prompt/`

- 负责构建 System Prompt、工具说明、Skill 说明和项目指令。
- 项目指令只从当前工作目录读取，不递归搜索子目录。
- Prompt 构建不应创建工具、访问 Provider 或修改 Agent 状态。

### `packages/agent/protocol/`

- 定义 Agent 内部使用的统一结构，包括：
  - `ConversationMessage`
  - `ContentBlock`
  - `ToolCall` 和 `ToolResult`
  - `ModelEvent`
  - `Usage`
  - `StopReason`
  - `AgentError`、`ModelError`、`ProtocolError` 和 `CancellationError`
- Provider 原始消息可以通过 `providerData` 保留，用于同一 Provider 的连续请求。
- 不在协议层导入 OpenAI 或 Anthropic SDK 类型。
- 不在协议层实现 UI、工具执行或 session 文件读写。

### `packages/agent/client/`

- 每个客户端只负责一个 Provider 的 API 调用和协议转换。
- OpenAI Responses 的原始结构只放在 `openai-responses-client.ts`。
- Anthropic Messages 的原始结构只放在 `anthropic-client.ts`。
- 客户端负责：
  - 统一消息转换为 Provider 请求
  - Provider 响应转换为 `ModelEvent` 和统一消息
  - Provider usage、stop reason 和错误转换
  - 流式响应、取消和 `sendPromptToLlm`
- 客户端不操作 TUI，不执行本地工具，不读写 session 文件。

### `packages/agent/index.ts`

- `VantaAgent` 负责 Agent 回合编排：模型请求、工具调用循环、上下文压缩、取消、模型切换和 session 持久化回调。
- Agent 保存统一的 `ConversationMessage[]`。
- Agent 的上下文 entry 同时保留对应的 session entry id，压缩边界使用稳定 id 记录。
- Agent 通过 `AgentSessionPersistence` 写入 session，不直接访问文件系统。
- Agent 可以切换模型和 session，但只能在空闲状态切换。
- 首轮对话正常结束后通过 `title.ts` 异步生成会话标题，并通过 `onTitleChanged` 通知界面；生成失败静默回退到 session preview。
- Agent 不导入 Provider SDK，不直接调用 TUI，不负责 session 列表 UI。

### `packages/agent/title.ts`

- 根据首轮用户消息和助手文本，用当前模型生成不超过 6 个词的会话标题。
- 清理模型输出（引号、标题前缀、空白）并限制长度；空响应按可重试错误少量重试。
- 只返回标题文本，不写 session 文件，由 Agent 通过 `SessionManager.setTitle` 持久化。

### `packages/agent/compaction.ts` 和 `context-budget.ts`

- `context-budget.ts` 负责 token 估算、缓存命中率和输出 token 预算。
- `compaction.ts` 负责根据统一消息生成压缩摘要和新的上下文消息。
- 压缩完成后，Agent 通过 session 持久化回调追加 compaction record，并保存第一条保留消息的 entry id。
- 压缩模块不直接写文件，不操作 TUI。

### `packages/agent/session/`

- `SessionCatalog` 负责 session 元数据，包括标题、预览、模型、工作目录和更新时间。
- `SessionStore` 负责带 entry id 的 JSONL transcript、compaction record 的读取写入和串行化。
- `SessionManager` 协调 Catalog 和 Store，提供新建、列出、显式恢复、追加消息、compaction record、写入标题、fork 和删除。
- `SessionController` 负责当前 session 的激活，并把消息、压缩和标题写入能力绑定到 Agent。
- session 默认按工作目录隔离存储在 `~/.vanta/agent/sessions/` 下。
- session 在首次发送消息前按需创建（`SessionController.ensure`），不自动恢复最近 session。
- session 恢复必须通过显式操作，例如 `/resume`。
- system prompt 不写入 transcript。恢复时使用当前运行环境重新生成 system prompt，再加载历史消息。
- UI 不应直接访问 JSONL 文件，必须通过 `SessionController` 或 `SessionManager`。

### `packages/tool/`

- 每个工具继承 `BaseTool`，定义 `displayName`、工具名称、描述、JSON Schema 和执行逻辑。
- `ToolManage` 负责工具注册、参数解析、Schema 校验、取消和执行结果整理。
- 工具不应依赖 OpenAI、Anthropic、TUI 或 SessionManager。
- 工具错误通过 `ToolResult` 返回，工具执行上下文通过 `ToolExecutionContext` 传递。
- 新增工具时需要：
  1. 在 `packages/tool/<tool-name>/` 定义工具。
  2. 在 `packages/tool/index.ts` 导出工具。
  3. 在 `src/application-host.ts` 注册工具。
  4. 让 Prompt 从已注册工具定义自动生成工具说明。

### `packages/mcp/` 和 `packages/tool/mcp/`

- `packages/mcp/` 负责 MCP 配置、连接、工具发现、状态和关闭。
- `packages/tool/mcp/` 负责把 MCP 工具转换为 Vanta `BaseTool`。
- MCP 配置文件为 `~/.vanta/agent/mcp.json`。
- MCP 连接生命周期不应写入 TUI 组件。TUI 通过 `McpManager` 的状态接口显示信息。
- 运行期间的 MCP 热重载、断线重连、非文本内容和权限控制仍属于后续扩展范围。

### `packages/skill/`

- `SkillRegistry` 负责扫描和读取 Skill 元数据及 `SKILL.md`。
- Skill 正文按需加载，不应直接写入启动时的 System Prompt。
- `LoadSkillTool` 负责向 Agent 暴露 Skill 加载能力。
- Skill 不应修改 Agent、Provider 或 Session 状态。

### `apps/tui/`

- TUI 负责消息展示、输入编辑器、Loader、Footer、选择器和 slash command。
- TUI 通过 Agent 事件展示模型输出和工具调用，不直接调用 Provider SDK。
- session 相关命令通过 `SessionController` 操作，不直接读取 session 文件。
- 当前命令包括：
  - `/new`
  - `/resume`
  - `/fork`
  - `/delete`
  - `/compact`
  - `/model`
  - `/effort`
  - `/permissions`
  - `/mcp` 和 `/mcp:<server>`
  - `/skill:<name>`
- 新增 slash command 时，在 `apps/tui/commands/` 创建命令，并在 `apps/tui/index.ts` 注册。
- 需要交互选择时，复用 `SelectorHost` 和对应的选择器组件。

### `apps/desktop/`

- 桌面端是独立的 Electron 工作区包，通过 `vanta: link:../..` 复用 `createVantaHost`，不重复实现 Agent 行为。
- `src/main/host-manager.ts` 管理每个工作区的应用实例，并把应用事件转发为 `src/shared/ipc.ts` 中定义的界面事件。
- `src/renderer/` 只消费 IPC 事件和调用 preload 暴露的接口，不直接导入 Provider、工具或 session 存储实现。
- 会话的新建、恢复、fork、删除通过主进程转给 `VantaApplication`，渲染进程不读取 JSONL 文件。
- 工作区列表由 `src/main/workspace-store.ts` 维护在 `~/.vanta/agent/workspaces.json`，从 session 元数据推导的旧做法已废弃。打开工作区时记录路径（已存在则不调整顺序），关闭工作区时移除条目并释放实例，该工作区已有的 session 文件保留；列出时清理已不存在的目录。
- 渲染进程支持 `/new`、`/resume`、`/fork`、`/delete`、`/compact`、`/model`、`/effort`、`/permissions`、`/mcp` 和 `/skill:<name>`，未知命令按普通消息发送。
- 新增界面事件时，同时修改 `shared/ipc.ts`、`main/host-manager.ts` 和 `renderer/src/lib/state.ts` 的事件处理；需要触发列表刷新等副作用的，在 `App.tsx` 的事件回调里处理（例如 `sessions_changed` 会重新拉取会话列表）。
- 使用 electron-builder 打包，配置在 `package.json` 的 `build` 字段：`pack` 只产出 `dist/mac-arm64/Vanta.app`，`dist` 产出 dmg/zip 等安装包。打包前需要先在根目录执行 `pnpm run build`。
- 图标资源放在 `apps/desktop/build/`（`icon.png`、`icon.icns`、`icon.ico` 和 `icons/` 各尺寸 PNG），主进程通过 `../../build/icon.png?asset` 引用，macOS 用 `app.dock.setIcon` 设置 Dock 图标；页面 favicon 在 `src/renderer/public/favicon.png`。

## Session 和上下文规则

- 持久化消息使用统一的 `ConversationMessage`。
- 完整用户消息、助手消息和工具结果会写入 JSONL transcript。
- transcript 保留完整消息和 compaction record。恢复时使用最新 compaction record 的摘要和 `firstKeptEntryId` 重建 Agent 上下文。
- Provider 专属的 reasoning 数据可以保存在 `providerData`，同一 Provider 恢复时原样使用，跨 Provider 时由适配器决定是否忽略。
- Session fork 会复制当前历史并生成新的 session id，原 session 保持不变。
- Session 列表使用元数据文件，不应为展示列表读取所有完整 transcript。

## 修改边界

- 新增 Provider 时，只修改 `packages/agent/client/`、Provider 配置类型和客户端工厂。Agent 只依赖统一协议。
- 修改统一消息结构时，先修改 `packages/agent/protocol/`，再同步 Agent、客户端、压缩和上下文预算模块。
- 修改 session 存储格式时，修改 `packages/agent/session/`，不要在 Runtime 或 TUI 中直接处理文件。
- 修改会话切换行为时，优先修改 `SessionController`，Runtime 只负责注入依赖。
- 修改会话标题生成时，改 `packages/agent/title.ts` 和 Agent 的触发条件，写入走 `SessionManager.setTitle`，不要在界面层生成标题。
- 修改模型流式展示时，修改 Agent 事件和 `apps/tui/`，不要让 Provider 客户端直接访问 UI。
- 新增工具时遵循工具注册流程，不把工具实现放入 Agent 或 Runtime。
- 修改 MCP 生命周期时集中在 `McpManager`，不要在命令组件中创建或关闭连接。

## 代码规范

- 使用 TypeScript，保持现有模块边界和命名风格。
- 代码注释使用中文。
- 每次新增或修改方法时，在方法上一行添加一行中文注释，说明方法作用。未改动的方法保持不变。
- Provider 细节只放在 Provider 客户端中，核心 Agent 只使用统一协议。
- 保持异步取消、文件写入顺序和 session 状态的一致性。
- 不要直接修改 `dist/` 或 `node_modules/`。
- 除非用户明确要求，不修改 `README.md`。

## 运行和验证

- Node.js 版本需要符合 `^20.19.0 || >=22.12.0`。
- 安装依赖：

```bash
pnpm install
```

- 从源码启动 CLI：

```bash
pnpm run run:cli
```

- 类型检查：

```bash
pnpm run typecheck
```

- 构建：

```bash
pnpm run build
```

- 运行构建产物：

```bash
pnpm run run:cli:dist
```

- 桌面端类型检查与构建：

```bash
pnpm --dir apps/desktop run typecheck
pnpm --dir apps/desktop run build
```

- 桌面端打包（先在根目录 `pnpm run build` 产出核心 `dist`）：

```bash
pnpm --dir apps/desktop run pack   # 只产出 dist/mac-arm64/Vanta.app
pnpm --dir apps/desktop run dist   # 产出 dmg/zip 安装包
```

本仓库没有测试。核心改动完成后至少运行 `pnpm run typecheck` 和 `pnpm run build`，改动入口或打包配置时再运行 `pnpm run run:cli:dist`；改动桌面端时运行桌面端的 `typecheck` 和 `build`。

## 调试桌面端

桌面端没有自动化测试，排查界面行为时用 Electron 的远程调试端口加 CDP 脚本，在渲染进程里直接执行 JS。需要验证时启动一次实例，后续脚本复用同一个端口和实例，不要每测一次就重启一份；改动渲染进程后重新 `pnpm run build` 并刷新页面即可。

- 构建后带上固定调试端口启动一次：

```bash
cd apps/desktop
pnpm run build
./node_modules/.bin/electron . --remote-debugging-port=9222 > /tmp/vanta-desktop.log 2>&1 &
```

窗口不是立刻可用的，先轮询 `http://127.0.0.1:9222/json`，看到 `type: "page"` 的目标再执行脚本。测试打包产物时用 `dist/mac-arm64/Vanta.app/Contents/MacOS/Vanta --remote-debugging-port=<端口>` 启动，并先 `env -u ELECTRON_RENDERER_URL` 清掉开发态注入的渲染地址，否则会加载开发服务器页面。

- 在仓库外放一个执行脚本（Node 22 起自带全局 `fetch` 和 `WebSocket`，无需依赖）：

```js
// 用法：node /tmp/cdp.mjs <调试端口> "<页面内表达式>"
const [port, expr] = process.argv.slice(2)
const res = await fetch(`http://127.0.0.1:${port}/json`)
const targets = await res.json()
const page = targets.find(t => t.type === 'page')
if (!page) { console.log('no page target', JSON.stringify(targets)); process.exit(1) }
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise(r => ws.addEventListener('open', r))
const reply = await new Promise((resolve) => {
  ws.addEventListener('message', (e) => {
    const data = JSON.parse(e.data)
    if (data.id === 1) resolve(data)
  })
  ws.send(JSON.stringify({
    id: 1,
    method: 'Runtime.evaluate',
    params: { expression: expr, awaitPromise: true, returnByValue: true }
  }))
})
console.log(JSON.stringify(reply.result?.result?.value ?? reply, null, 2))
ws.close()
```

`awaitPromise: true` 允许表达式里写 async 函数，`returnByValue: true` 把返回值序列化成 JSON。preload 暴露的 `window.vanta` 包含 `openWorkspace`、`listSessions`、`resumeSession`、`createSession`、`deleteSession`、`submit`、`abort` 等方法，在页面里调用它等价于用户点击。

- 常用写法：

```js
// 打开工作区、恢复会话并读取 DOM 指标
(async () => {
  const path = '/Users/admin/code/vanta'
  await window.vanta.openWorkspace(path)
  const sessions = await window.vanta.listSessions(path)
  await window.vanta.resumeSession(sessions[0].id, path)
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  return { elements: document.querySelectorAll('*').length }
})()

// 测一段操作从发起到画完的耗时
(async () => {
  const t0 = performance.now()
  await window.vanta.resumeSession(id, path)
  const ipc = performance.now() - t0
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  return { ipc, total: performance.now() - t0 }
})()

// 模拟滚动或点击
scroll.scrollTop -= 600
document.querySelector('button')?.click()
```

- 结束前清理：
  - 需要关掉实例时用 `pkill -f "remote-debugging-port=<端口>"`。
  - 桌面端和日常使用共用同一份 userData，`localStorage` 里的界面状态（例如 `vanta.sidebarCollapsed`）改动会保留，测完要改回原值。
  - 测试优先用临时工作目录，避免污染真实工作区的会话；测试造的会话用 `window.vanta.deleteSession(id, path)` 或直接删除 `~/.vanta/agent/sessions/` 下对应的会话文件清理。
  - 应用启动时不会自动创建会话，session 在首次发送消息时才创建。

- 局限：脚本只能看 DOM 结构、尺寸和耗时，无法判断像素级显示效果。需要视觉确认时可以用 CDP 的 `Page.captureScreenshot` 截图后再看。
