import { contextBridge, ipcRenderer } from 'electron'
import type { VantaBridge } from '../shared/ipc'

/** 调用主进程 IPC 并还原被 Electron 包裹的错误消息。 */
async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return await ipcRenderer.invoke(channel, ...args) as T
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const cleaned = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    throw new Error(cleaned)
  }
}

const api: VantaBridge = {
  openWorkspaceFolder: () => invoke('vanta:open-workspace-folder'),
  openWorkspace: path => invoke('vanta:open-workspace', path),
  getState: path => invoke('vanta:get-state', path),
  listSessions: path => invoke('vanta:list-sessions', path),
  createSession: path => invoke('vanta:create-session', path),
  resumeSession: (id, path) => invoke('vanta:resume-session', id, path),
  forkSession: (id, path) => invoke('vanta:fork-session', id, path),
  deleteSession: (id, path) => invoke('vanta:delete-session', id, path),
  submit: (payload, path) => invoke('vanta:submit', payload, path),
  abort: path => invoke('vanta:abort', path),
  clearQueue: path => invoke('vanta:clear-queue', path),
  compact: path => invoke('vanta:compact', path),
  selectModel: (id, path) => invoke('vanta:select-model', id, path),
  setEffort: (effort, path) => invoke('vanta:set-effort', effort, path),
  setPermissionMode: (mode, path) => invoke('vanta:set-permission-mode', mode, path),
  respondApproval: (requestId, choice) => invoke('vanta:respond-approval', requestId, choice),
  getMcpStatuses: path => invoke('vanta:get-mcp-statuses', path),
  listSkills: path => invoke('vanta:list-skills', path),
  readClipboardImage: () => invoke('vanta:read-clipboard-image'),
  openExternal: url => invoke('vanta:open-external', url),
  listWorkspaces: () => invoke('vanta:list-workspaces'),
  removeWorkspace: path => invoke('vanta:remove-workspace', path),
  onEvent: (listener) => {
    const handler = (_event: unknown, payload: Parameters<typeof listener>[0]) => {
      listener(payload)
    }
    ipcRenderer.on('vanta:event', handler)
    return () => {
      ipcRenderer.removeListener('vanta:event', handler)
    }
  }
}

contextBridge.exposeInMainWorld('vanta', api)
