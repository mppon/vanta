/** 主题偏好，system 表示跟随系统外观。 */
export type ThemePreference = 'system' | 'light' | 'dark'

/** 实际生效的主题。 */
export type ResolvedTheme = 'light' | 'dark'

const STORAGE_KEY = 'vanta.theme'
const MEDIA_QUERY = '(prefers-color-scheme: dark)'

/** 读取保存的主题偏好，未保存或非法值时回退到跟随系统。 */
export function loadThemePreference(): ThemePreference {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    // 存储不可用时按跟随系统处理。
  }
  return 'system'
}

/** 保存主题偏好，失败时忽略以便界面继续运行。 */
export function saveThemePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, preference)
  } catch {
    // 忽略存储失败。
  }
}

/** 根据偏好和系统外观计算最终主题。 */
export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') return preference
  return window.matchMedia(MEDIA_QUERY).matches ? 'dark' : 'light'
}

/** 把解析后的主题写入根元素 class，同时更新窗口原生配色。 */
export function applyTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference)
  const root = document.documentElement
  root.classList.toggle('dark', resolved === 'dark')
  root.style.colorScheme = resolved
  return resolved
}
