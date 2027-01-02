import { createRoot } from 'react-dom/client'
import { App } from './components/App'
import { applyTheme, loadThemePreference } from './lib/theme'
import './styles.css'

const container = document.getElementById('root')
if (!container) throw new Error('Root container not found.')

// 在首次渲染前应用主题，避免出现整屏闪烁。
applyTheme(loadThemePreference())

createRoot(container).render(<App />)
