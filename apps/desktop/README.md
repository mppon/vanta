# Vanta Desktop

基于 Electron 的 Vanta 桌面客户端。核心能力复用根包 `vanta`，桌面端只负责界面和 IPC 桥接。

## 开发

```bash
# 根目录先构建一次核心产物，桌面端通过 link 依赖 dist
pnpm run build

# 启动桌面端开发模式（渲染进程 HMR，主进程改动自动重启）
pnpm run dev:desktop
```

核心代码改动后需要重新 `pnpm run build`，再重启桌面端。

## 目录结构

```text
src/main/host-manager.ts   持有 createVantaHost 创建的应用实例，桥接 IPC 调用和事件流
src/main/index.ts          窗口创建、IPC 处理器注册、剪贴板与外部链接
src/preload/index.ts       contextBridge 暴露 window.vanta
src/shared/ipc.ts          主进程与渲染进程共享的类型定义
src/renderer/              React + Tailwind + shadcn 风格组件的界面
```

## 类型检查与构建

```bash
cd apps/desktop
pnpm run typecheck
pnpm run build
```

## 已知限制

- 桌面端不提供模型、MCP、Skill 配置界面，配置仍由 `~/.vanta/agent` 下的文件维护。
- 打包分发（electron-builder、签名、公证）尚未配置。
- 从 Finder 启动时不会继承终端 PATH，Bash 工具和依赖 `npx` 的 MCP 服务器可能找不到命令。
