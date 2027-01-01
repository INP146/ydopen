import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: {
      outDir: 'out/main',
      rollupOptions: {
        input: {
          main: path.resolve(import.meta.dirname, 'electron/main.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      outDir: 'out/preload',
      rollupOptions: {
        input: {
          preload: path.resolve(import.meta.dirname, 'electron/preload.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: path.resolve(import.meta.dirname, 'src'),
    build: {
      outDir: path.resolve(import.meta.dirname, 'out/renderer'),
      rollupOptions: {
        input: {
          index: path.resolve(import.meta.dirname, 'src/index.html'),
        },
      },
    },
    plugins: [react(), tailwindcss()],
  },
});
