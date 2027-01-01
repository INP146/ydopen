/// <reference types="vite/client" />
import type { YdopenDesktopApi } from '../shared/ipc.js';

declare global {
  interface Window {
    ydopen: YdopenDesktopApi;
  }
}

export {};
