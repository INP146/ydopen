import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ensureHpatchzBinary, HPATCHZ_BIN_NAME } from '../apps/desktop/electron/hpatchzTool.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const TOOLS_CACHE_DIR = path.join(REPO_ROOT, '.dev', 'tools');
const RESOURCES_HPATCHZ_DIR = path.join(REPO_ROOT, 'apps', 'desktop', 'resources', 'hpatchz');

async function main(): Promise<void> {
  const binPath = await ensureHpatchzBinary({ cacheDir: TOOLS_CACHE_DIR });
  fs.mkdirSync(RESOURCES_HPATCHZ_DIR, { recursive: true });

  const bundledPath = path.join(RESOURCES_HPATCHZ_DIR, HPATCHZ_BIN_NAME);
  fs.copyFileSync(binPath, bundledPath);
  if (process.platform !== 'win32') {
    fs.chmodSync(bundledPath, 0o755);
  }

  const versionOut = execFileSync(bundledPath, ['-v'], { encoding: 'utf8' }).trim();
  const sizeKb = (fs.statSync(bundledPath).size / 1024).toFixed(1);
  console.log(`==> 构建完成：${bundledPath} (${sizeKb} KiB, ${versionOut})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
