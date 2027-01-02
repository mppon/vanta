import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, shell } from 'electron'
import type { PermissionApprovalChoice, ReasoningEffort } from 'vanta'
import appIcon from '../../build/icon.png?asset'
import { HostManager } from './host-manager'
import { listWorkspacePaths } from './workspace-store'
import type { HostEvent, SubmitPayload, WorkspaceOpenResult } from '../shared/ipc'

const currentDir = dirname(fileURLToPath(import.meta.url))

/** 允许发送到渲染进程的最大剪贴板图片体积。 */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024

/** 顶栏高度与 macOS 窗口按钮高度，用于让红绿灯垂直居中于顶栏。 */
const TITLE_BAR_HEIGHT = 44
const TRAFFIC_LIGHT_HEIGHT = 14

let mainWindow: BrowserWindow | null = null

const manager = new HostManager((workspace: string, event: HostEvent) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('vanta:event', { workspace, event })
  }
})

/** 读取系统剪贴板图片并转换成统一协议需要的 base64 与 MIME 类型。 */
async function readClipboardImage(): Promise<{ data: string; mimeType: string } | null> {
  const items = await clipboard.read()
  for (const item of items) {
    const type = item.types.find(entry => entry.startsWith('image/'))
    if (!type) continue
    const blob = await item.getType(type)
    if (!(blob instanceof Blob)) continue
    const buffer = Buffer.from(await blob.arrayBuffer())
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      throw new Error(`Image is too large. The maximum supported size is ${MAX_IMAGE_BYTES} bytes.`)
    }
    return { data: buffer.toString('base64'), mimeType: type }
  }
  return null
}

/** 注册渲染进程可调用的全部 IPC 处理器。 */
function registerIpcHandlers(): void {
  ipcMain.handle('vanta:open-workspace-folder', async (): Promise<WorkspaceOpenResult> => {
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, {
          title: 'Select workspace folder',
          properties: ['openDirectory', 'createDirectory']
        })
      : await dialog.showOpenDialog({
          title: 'Select workspace folder',
          properties: ['openDirectory', 'createDirectory']
        })
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true }
    return await manager.openWorkspace(result.filePaths[0]!)
  })

  ipcMain.handle('vanta:open-workspace', async (_event, path: string) => {
    return await manager.openWorkspace(path)
  })

  ipcMain.handle('vanta:get-state', (_event, path?: string) => manager.getState(path))
  ipcMain.handle('vanta:list-sessions', (_event, path?: string) => manager.listSessions(path))
  ipcMain.handle('vanta:create-session', (_event, path?: string) => manager.createSession(path))
  ipcMain.handle('vanta:resume-session', (_event, id: string, path?: string) => manager.resumeSession(id, path))
  ipcMain.handle('vanta:fork-session', (_event, id?: string, path?: string) => manager.forkSession(id, path))
  ipcMain.handle('vanta:delete-session', (_event, id: string, path?: string) => manager.deleteSession(id, path))
  ipcMain.handle('vanta:submit', (_event, payload: SubmitPayload, path?: string) => manager.submit(payload, path))
  ipcMain.handle('vanta:abort', (_event, path?: string) => manager.abort(path))
  ipcMain.handle('vanta:clear-queue', (_event, path?: string) => manager.clearQueue(path))
  ipcMain.handle('vanta:compact', (_event, path?: string) => manager.compact(path))
  ipcMain.handle('vanta:select-model', (_event, id: string, path?: string) => manager.selectModel(id, path))
  ipcMain.handle('vanta:set-effort', (_event, effort: ReasoningEffort, path?: string) => manager.setEffort(effort, path))
  ipcMain.handle('vanta:set-permission-mode', (_event, mode: 'workspace' | 'full', path?: string) => {
    manager.setPermissionMode(mode, path)
  })
  ipcMain.handle('vanta:respond-approval', (_event, requestId: string, choice: PermissionApprovalChoice) => {
    manager.respondApproval(requestId, choice)
  })
  ipcMain.handle('vanta:get-mcp-statuses', (_event, path?: string) => manager.getMcpStatuses(path))
  ipcMain.handle('vanta:list-skills', (_event, path?: string) => manager.listSkills(path))
  ipcMain.handle('vanta:read-clipboard-image', () => readClipboardImage())
  ipcMain.handle('vanta:list-workspaces', () => listWorkspacePaths())
  ipcMain.handle('vanta:remove-workspace', (_event, path: string) => manager.removeWorkspace(path))
  ipcMain.handle('vanta:open-external', async (_event, url: string) => {
    if (!/^https?:\/\//i.test(url)) return
    await shell.openExternal(url)
  })
}

/** 关闭工作区的最长等待时间，超时后放行，避免 MCP 关闭卡住退出流程。 */
const SHUTDOWN_TIMEOUT_MS = 5_000

let pendingShutdown: Promise<void> | null = null

/** 关闭全部工作区并限制等待时间，重复调用复用同一个 Promise。 */
function shutdownWorkspaces(): Promise<void> {
  if (pendingShutdown) return pendingShutdown
  const closeAll = manager.closeAll().catch((error: unknown) => {
    console.warn('Failed to close workspaces:', error)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)
  })
  const promise = Promise.race([closeAll, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
    if (pendingShutdown === promise) pendingShutdown = null
  })
  pendingShutdown = promise
  return promise
}

/** 创建主窗口并加载渲染进程页面。 */
function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 560,
    show: false,
    title: 'Vanta',
    icon: appIcon,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#101113' : '#fbfbfc',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: (TITLE_BAR_HEIGHT - TRAFFIC_LIGHT_HEIGHT) / 2 },
    webPreferences: {
      preload: join(currentDir, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.on('closed', () => {
    mainWindow = null
    void shutdownWorkspaces()
  })
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))

  const rendererUrl = process.env['ELECTRON_RENDERER_URL']
  if (rendererUrl) {
    void mainWindow.loadURL(rendererUrl)
  } else {
    void mainWindow.loadFile(join(currentDir, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  // macOS 开发态 Dock 图标取自 Electron 默认包，需要显式替换。
  if (process.platform === 'darwin') app.dock?.setIcon(appIcon)
  registerIpcHandlers()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length !== 0) return
    // 等上一次关闭流程结束后再建窗口，避免同一工作区出现两个实例。
    void (pendingShutdown ?? Promise.resolve()).then(() => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let cleanedUp = false
app.on('before-quit', (event) => {
  if (cleanedUp) return
  event.preventDefault()
  void shutdownWorkspaces().finally(() => {
    cleanedUp = true
    app.quit()
  })
})
