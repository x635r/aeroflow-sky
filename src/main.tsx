import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { ErrorBoundary } from './ui/components/ErrorBoundary';
import './styles/base.css';
import './styles/layout.css';

const el = document.getElementById('root');
if (!el) throw new Error('#root 缺失');

// 最外层必须有 ErrorBoundary：没有的话任何一次渲染期抛错
// （例如上游数据异常导致的 undefined.lat）都会卸载整棵树变成白屏。
createRoot(el).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
