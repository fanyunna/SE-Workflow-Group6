/**
 * 前端入口（index.html 以 module 方式载入）。
 * 仅负责挂载 App 与引入全局样式；路由、守卫、导航均在 App.tsx / router.tsx。
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/app.css';

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
