const STORAGE_KEY = 'vanta.activeWorkspace'

/** 读取上次激活的工作区路径。 */
export function loadActiveWorkspace(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY)
  } catch {
    // 存储不可用时返回空。
    return null
  }
}

/** 保存当前激活的工作区路径，传 null 时清空。 */
export function saveActiveWorkspace(path: string | null): void {
  try {
    if (path) {
      window.localStorage.setItem(STORAGE_KEY, path)
    } else {
      window.localStorage.removeItem(STORAGE_KEY)
    }
  } catch {
    // 忽略存储失败。
  }
}
