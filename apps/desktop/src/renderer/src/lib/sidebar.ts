const STORAGE_KEY = 'vanta.sidebarCollapsed'

/** 读取保存的侧边栏折叠状态，未保存时默认展开。 */
export function loadSidebarCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true'
  } catch {
    // 存储不可用时按展开处理。
    return false
  }
}

/** 保存侧边栏折叠状态，失败时忽略以便界面继续运行。 */
export function saveSidebarCollapsed(collapsed: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, collapsed ? 'true' : 'false')
  } catch {
    // 忽略存储失败。
  }
}
