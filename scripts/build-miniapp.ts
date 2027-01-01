import fs from 'node:fs';
import path from 'node:path';
import {
  buildMiniappAmrFromSource,
  ensureQuickJsCompiler,
} from '../apps/desktop/electron/miniappBuilder.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
export const YDOPEN_MINIAPP_ID = '8009000000000002';

const TOOLS_CACHE_DIR = path.join(REPO_ROOT, '.dev', 'tools');
const HELPER_C_PATH = path.join(REPO_ROOT, 'toolchains', 'quickjs', 'quickjs_tool.c');
const MINIAPP_PROJECT_DIR = path.join(REPO_ROOT, 'apps', 'device', 'miniapp');
const OUTPUT_AMR = path.join(
  REPO_ROOT,
  'apps',
  'desktop',
  'resources',
  'miniapp',
  'ydopen-miniapp.amr',
);
const RESOURCES_QUICKJS_DIR = path.join(REPO_ROOT, 'apps', 'desktop', 'resources', 'quickjs');

async function main(): Promise<void> {
  const qjsBin = await ensureQuickJsCompiler({
    cacheDir: TOOLS_CACHE_DIR,
    forceRebuildIfOlderThanHelper: true,
  });

  // Bundle host QuickJS 2020-07-05 compiler & helper C source into desktop resources for 100% offline dev builds.
  fs.mkdirSync(RESOURCES_QUICKJS_DIR, { recursive: true });
  const bundledQjsBin = path.join(RESOURCES_QUICKJS_DIR, path.basename(qjsBin));
  fs.copyFileSync(qjsBin, bundledQjsBin);
  fs.chmodSync(bundledQjsBin, 0o755);
  fs.copyFileSync(HELPER_C_PATH, path.join(RESOURCES_QUICKJS_DIR, 'quickjs_tool.c'));

  const built = await buildMiniappAmrFromSource({
    sourceDir: MINIAPP_PROJECT_DIR,
    appId: YDOPEN_MINIAPP_ID,
    appName: 'Ydopen',
    version: '0.1.0',
    outputAmrPath: OUTPUT_AMR,
    toolsCacheDir: TOOLS_CACHE_DIR,
  });

  const sizeKb = (built.sizeBytes / 1024).toFixed(1);
  console.log(
    `==> 构建完成：${OUTPUT_AMR} (${sizeKb} KiB, 模块: ${built.compiledModules.join(', ')})`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
