import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/theme.css';

declare global {
  interface Window {
    __KEYBOW_STUDIO_BOOTED__?: boolean;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  window.__KEYBOW_STUDIO_BOOTED__ = true;
}
