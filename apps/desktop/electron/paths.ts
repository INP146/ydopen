import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PathsSummary } from '../shared/ipc.js';

export interface ResolvePathsOptions {
  env?: NodeJS.ProcessEnv;
  homeDirOverride?: string;
}

function expandHomePrefix(rawPath: string, userHome: string): string {
  if (rawPath === '~') {
    return userHome;
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(userHome, rawPath.slice(2));
  }
  return rawPath;
}

/**
 * Single source of truth for `YDOPEN_HOME` and all host-side directories.
 * Development and production run the exact same code path (`YDOPEN_HOME` || `~/.ydopen`).
 */
export function resolveYdopenPaths(options: ResolvePathsOptions = {}): PathsSummary {
  const env = options.env ?? process.env;
  const userHome = os.homedir();
  const explicitHome = options.homeDirOverride?.trim() || env.YDOPEN_HOME?.trim();
  const baseCwd = env.INIT_CWD?.trim() || process.cwd();

  const homeDir = explicitHome
    ? path.resolve(baseCwd, expandHomePrefix(explicitHome, userHome))
    : path.join(userHome, '.ydopen');

  const toolsDir = path.join(homeDir, 'tools');

  return {
    homeDir,
    configFile: path.join(homeDir, 'config.json'),
    adbDir: path.join(homeDir, 'adb'),
    sshDir: path.join(homeDir, 'ssh'),
    toolsDir,
    platformToolsDir: path.join(toolsDir, 'platform-tools'),
    backupsDir: path.join(homeDir, 'backups'),
    imagesDir: path.join(homeDir, 'images'),
    otaPackagesDir: path.join(homeDir, 'ota-packages'),
    logsDir: path.join(homeDir, 'logs'),
    electronDir: path.join(homeDir, 'electron'),
  };
}

export function ensureYdopenDirs(paths: PathsSummary): void {
  for (const dir of [
    paths.homeDir,
    paths.adbDir,
    paths.sshDir,
    paths.toolsDir,
    paths.backupsDir,
    paths.imagesDir,
    paths.otaPackagesDir,
    paths.logsDir,
    paths.electronDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}
