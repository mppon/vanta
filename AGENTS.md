# Vanta 项目开发指南

## 项目背景

Vanta 是一个使用 TypeScript 和 Node.js 开发的 Coding Agent MVP。它通过统一的 Agent 层连接大语言模型，为模型提供文件读取、内容搜索、代码编辑、命令执行等工具，并通过终端交互界面完成用户与 Agent 之间的对话。

项目当前支持 OpenAI Responses API 和 Anthropic Messages API，并通过环境变量选择模型供应商及相关配置。

## 项目结构

```text
.
├── src/
│   ├── index.ts              # CLI 入口，负责组装模型、工具、Agent 和 TUI
│   └── prompt/               # system prompt 的构建与项目指令加载
├── packages/
│   ├── agent/                # Agent 核心逻辑、消息循环和模型客户端
│   │   └── client/           # OpenAI、Anthropic 客户端及统一接口
│   ├── tool/                 # Agent 可调用的工具及公共工具基础设施
│   │   ├── bash/             # Bash 命令执行
│   │   ├── read/             # 文件读取
│   │   ├── write/            # 文件写入
│   │   ├── edit/             # 文件精确编辑
│   │   ├── grep/             # 内容搜索
│   │   ├── find/             # 文件查找
│   │   └── ls/               # 目录浏览
│   └── tui/                  # 终端交互界面、命令和 UI 组件
├── dist/                     # 构建产物，不应直接修改
├── package.json              # 项目脚本与依赖配置
├── pnpm-workspace.yaml       # pnpm workspace 配置
├── tsconfig.json             # TypeScript 配置
└── tsdown.config.ts          # 构建配置
```

## 开发约定

- 使用 TypeScript，并保持严格类型检查通过。
- 新增或修改代码时，尽量延续现有模块边界和代码风格。
- 代码注释使用中文。
- 不要直接修改 `dist/` 和 `node_modules/` 中的内容。
- 修改完成后，根据改动范围运行以下检查：

```bash
pnpm run typecheck
pnpm test
pnpm run build
```

- 开发过程中暂时不要修改 `README.md`。只有用户明确要求修改时，才可以更新该文件。
