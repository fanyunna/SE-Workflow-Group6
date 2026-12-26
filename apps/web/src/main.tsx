import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { applyThemeToDocument, useAppStore } from './transport/store.js'
import './styles.css'

// 首屏渲染前同步主题，避免深色偏好下出现浅色闪烁。
applyThemeToDocument(useAppStore.getState().theme)

const container = document.getElementById('root')
if (!container) {
  throw new Error('未找到 #root 挂载点，无法启动 SE-Workflow 界面。')
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
