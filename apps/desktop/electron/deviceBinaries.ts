import fs from 'node:fs';
import path from 'node:path';

export interface DeviceBinariesPaths {
  dir: string;
  mkfsErofsPath: string;
  ydopenAdbdPath: string;
  ydopenAgentPath: string;
}

export function assertArm32ElfBinary(binPath: string): string {
  const resolved = path.resolve(binPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`未找到二进制文件：${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile() || stat.size < 52) {
    throw new Error(`文件不是有效的 ARM32 ELF 二进制：${resolved}`);
  }
  const header = Buffer.alloc(20);
  const fd = fs.openSync(resolved, 'r');
  try {
    fs.readSync(fd, header, 0, 20, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (
    header[0] !== 0x7f ||
    header[1] !== 0x45 ||
    header[2] !== 0x4c ||
    header[3] !== 0x46 ||
    header[4] !== 1 ||
    header.readUInt16LE(18) !== 40
  ) {
    throw new Error(`设备端二进制格式不是有效的 32-bit ARM ELF：${resolved}`);
  }
  return resolved;
}

/**
 * Resolves the prebuilt static ARMv7 device binaries (`mkfs.erofs` and `ydopen-agent`).
 * Checks packaged Electron `process.resourcesPath/device-bin` first, then `apps/desktop/resources/device-bin`.
 */
export function resolveDeviceBinaries(customDir?: string): DeviceBinariesPaths {
  const candidates: string[] = [];
  if (customDir) {
    candidates.push(path.resolve(customDir));
  }
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    candidates.push(path.join(resourcesPath, 'device-bin'));
  }
  // Works from both `apps/desktop/electron` (tsx) and `apps/desktop/out/main` (electron-vite).
  candidates.push(path.resolve(import.meta.dirname, '..', 'resources', 'device-bin'));
  candidates.push(path.resolve(import.meta.dirname, '..', '..', 'resources', 'device-bin'));

  for (const dir of candidates) {
    const mkfsErofsPath = path.join(dir, 'mkfs.erofs');
    const ydopenAdbdPath = path.join(dir, 'ydopen-adbd');
    const ydopenAgentPath = path.join(dir, 'ydopen-agent');
    if (
      fs.existsSync(mkfsErofsPath) &&
      fs.existsSync(ydopenAdbdPath) &&
      fs.existsSync(ydopenAgentPath)
    ) {
      assertArm32ElfBinary(mkfsErofsPath);
      assertArm32ElfBinary(ydopenAdbdPath);
      assertArm32ElfBinary(ydopenAgentPath);
      return { dir, mkfsErofsPath, ydopenAdbdPath, ydopenAgentPath };
    }
  }

  throw new Error(
    '未找到设备端 ARMv7 静态二进制（mkfs.erofs / ydopen-adbd / ydopen-agent）；请先运行 npm run build:device。',
  );
}
