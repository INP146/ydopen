import { spawn } from 'node:child_process';
import type { UsbDeviceInfo } from '../shared/ipc.js';
import { buildAdbEnv } from './adbProvisioner.js';
import { assertSafeDeviceShellCommand } from './partitionSafety.js';

const SHELL_EXIT_SENTINEL_PREFIX = '__YDOPEN_EXIT__:';

export function parseAdbDevicesOutput(output: string): UsbDeviceInfo[] {
  const devices: UsbDeviceInfo[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices attached') || line.startsWith('*')) {
      continue;
    }
    const tokens = line.split(/\s+/);
    if (tokens.length < 2) {
      continue;
    }
    const [serial, rawState, ...rest] = tokens;
    if (!serial || !rawState) {
      continue;
    }
    const state: UsbDeviceInfo['state'] =
      rawState === 'device' || rawState === 'unauthorized' || rawState === 'offline'
        ? rawState
        : 'unknown';

    const meta: Record<string, string> = {};
    for (const item of rest) {
      const idx = item.indexOf(':');
      if (idx > 0) {
        meta[item.slice(0, idx)] = item.slice(idx + 1);
      }
    }

    devices.push({
      serial,
      state,
      usb: meta.usb,
      product: meta.product,
      model: meta.model,
      device: meta.device,
      transportId: meta.transport_id,
    });
  }
  return devices;
}

/**
 * Wraps a remote command so legacy `adbd` (which lacks `shell_v2` exit-code propagation)
 * reliably reports its numeric exit status back over the PTY stream.
 */
export function wrapRemoteShellCommand(remoteCommand: string): string {
  return `(\n${remoteCommand}\n)\n__ydopen_rc=$?\nprintf '\\n${SHELL_EXIT_SENTINEL_PREFIX}%d\\n' "$__ydopen_rc"`;
}

export function unwrapRemoteShellOutput(rawOutput: string): { stdout: string; exitCode: number } {
  const normalized = rawOutput.replace(/\r\n/g, '\n');
  const regex = new RegExp(`(?:^|\\n)${SHELL_EXIT_SENTINEL_PREFIX}(\\d+)\\n?$`);
  const match = normalized.match(regex);
  if (!match || !match[1]) {
    throw new Error(`设备端命令未返回完成状态标记（输出：${normalized.slice(-200)}）`);
  }
  const exitCode = Number.parseInt(match[1], 10);
  const stdout = normalized.slice(0, match.index ?? normalized.length);
  return { stdout, exitCode };
}

export class AdbClient {
  private readonly adbPath: string;
  private readonly env: NodeJS.ProcessEnv;

  constructor(adbPath: string, env: NodeJS.ProcessEnv = buildAdbEnv()) {
    this.adbPath = adbPath;
    this.env = env;
  }

  async runRaw(
    args: string[],
    timeoutMs = 30_000,
    options?: { keepStdinOpen?: boolean },
  ): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.adbPath, args, {
        env: this.env,
        // Keep stdin pipe open for `adb shell` so legacy PTY-only `adbd` does not send SIGHUP on immediate stdin EOF.
        stdio: [options?.keepStdinOpen ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.stdout?.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        const stdout = Buffer.concat(stdoutChunks).toString('utf8');
        const stderr = Buffer.concat(stderrChunks).toString('utf8');
        if (timedOut) {
          reject(new Error(`ADB 命令超时（>${timeoutMs}ms）：adb ${args.join(' ')}`));
          return;
        }
        if (code !== 0) {
          reject(
            new Error(
              `ADB 命令退出码 ${code}：adb ${args.join(' ')}\n${(stderr || stdout).trim()}`,
            ),
          );
          return;
        }
        resolve({ stdout, stderr });
      });
    });
  }

  async startServer(): Promise<void> {
    await this.runRaw(['start-server'], 15_000);
  }

  async listDevices(): Promise<UsbDeviceInfo[]> {
    await this.startServer();
    const { stdout } = await this.runRaw(['devices', '-l'], 10_000);
    return parseAdbDevicesOutput(stdout);
  }

  async getState(serial: string): Promise<string> {
    try {
      const { stdout } = await this.runRaw(['-s', serial, 'get-state'], 5_000);
      return stdout.trim();
    } catch {
      return 'disconnected';
    }
  }

  async shell(serial: string, remoteCommand: string, timeoutMs = 30_000): Promise<string> {
    assertSafeDeviceShellCommand(remoteCommand);
    const wrapped = wrapRemoteShellCommand(remoteCommand);
    const { stdout: rawStdout } = await this.runRaw(
      ['-s', serial, 'shell', wrapped],
      timeoutMs,
      { keepStdinOpen: true },
    );
    const { stdout, exitCode } = unwrapRemoteShellOutput(rawStdout);
    if (exitCode !== 0) {
      throw new Error(`设备端命令执行失败（退出码 ${exitCode}）：${stdout.trim().slice(-400)}`);
    }
    return stdout;
  }

  async pull(serial: string, remotePath: string, localPath: string, timeoutMs = 120_000): Promise<void> {
    await this.runRaw(['-s', serial, 'pull', remotePath, localPath], timeoutMs);
  }

  async push(serial: string, localPath: string, remotePath: string, timeoutMs = 120_000): Promise<void> {
    await this.runRaw(['-s', serial, 'push', localPath, remotePath], timeoutMs);
  }

  async identity(serial: string): Promise<string> {
    try {
      const out = await this.shell(serial, 'id', 8_000);
      return out.trim();
    } catch {
      return '';
    }
  }
}
