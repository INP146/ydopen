import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { SimulatorApp } from './SimulatorApp.js';
import { initThemeBeforeRender } from './lib/theme.js';
import './styles.css';

initThemeBeforeRender();

const rootEl = document.getElementById('root');
if (!rootEl) {
  throw new Error('Missing #root element');
}

const isSimulatorMode =
  new URLSearchParams(window.location.search).get('mode') === 'simulator';

if (isSimulatorMode) {
  document.documentElement.classList.add('simulator-window');
}

createRoot(rootEl).render(
  <StrictMode>{isSimulatorMode ? <SimulatorApp /> : <App />}</StrictMode>,
);
