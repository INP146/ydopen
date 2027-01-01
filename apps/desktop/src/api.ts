import type { YdopenDesktopApi } from '../shared/ipc.js';

export function desktopApi(): YdopenDesktopApi {
  if (!window.ydopen) {
    throw new Error('未检测到 Electron Preload 桥接接口（window.ydopen）');
  }
  return window.ydopen;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}
