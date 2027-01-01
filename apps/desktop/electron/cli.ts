import fs from 'node:fs';
import path from 'node:path';
import {
  SERVICE_ACTIONS,
  type ClearableDeviceLogSource,
  type DeviceLogSource,
} from '../shared/ipc.js';
import { DesktopBackend } from './desktopBackend.js';
import { resolveYdopenPaths } from './paths.js';

const CALLER_CWD = process.env.INIT_CWD?.trim() || process.cwd();
function resolveCliPath(rawPath: string): string {
  return path.resolve(CALLER_CWD, rawPath);
}

async function main(): Promise<void> {
  if (!process.env.YDOPEN_HOME?.trim()) {
    throw new Error(
      '开发环境未激活：运行 ydopen CLI 前请先执行 direnv allow 或 source scripts/dev-env.sh（或显式传入 YDOPEN_HOME=...）。',
    );
  }

  const [command = 'status', ...rest] = process.argv.slice(2);
  const paths = resolveYdopenPaths();
  const backend = new DesktopBackend(paths);

  switch (command) {
    case 'status': {
      const snapshot = await backend.getSnapshot();
      console.log(JSON.stringify(snapshot, null, 2));
      return;
    }
    case 'connect': {
      const snapshot = await backend.connectDevice();
      console.log(JSON.stringify(snapshot.connection, null, 2));
      return;
    }
    case 'provision-adb': {
      const status = await backend.provisionAdb();
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    case 'backups': {
      const list = await backend.listBackups();
      console.log(JSON.stringify(list, null, 2));
      return;
    }
    case 'backup': {
      const targetParentDir = rest[0] ? resolveCliPath(rest[0]) : undefined;
      const result = await backend.runFullBackup(targetParentDir, (ev) => {
        console.error(
          `[${ev.phase}] (${ev.completedEntries}/${ev.totalEntries}) ${ev.message}`,
        );
      });
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case 'backup-userdata': {
      const result = await backend.createBackup(
        {
          bootAndParam: false,
          activeSystem: false,
          inactiveSystem: false,
          userdata: true,
          label: rest[0],
        },
        (ev) => {
          console.error(
            `[${ev.phase}] (${ev.completedEntries}/${ev.totalEntries}) ${ev.message}`,
          );
        },
      );
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case 'verify-backup': {
      const dir = rest[0];
      if (!dir) {
        throw new Error('用法：ydopen verify-backup <备份目录>');
      }
      const result = await backend.verifyAndSelectBackupDir(resolveCliPath(dir));
      console.log(JSON.stringify(result, null, 2));
      if (!result.valid) {
        process.exitCode = 1;
      }
      return;
    }
    case 'images': {
      const images = await backend.listDerivedImages();
      console.log(JSON.stringify(images, null, 2));
      return;
    }
    case 'build-image': {
      const rootPassword = rest[0];
      if (!rootPassword) {
        throw new Error('用法：ydopen build-image <rootPassword> [label]');
      }
      const manifest = await backend.buildDerivedImage(
        {
          rootPassword,
          label: rest[1],
        },
        (ev) => {
          console.error(`[${ev.phase}] (${ev.stepIndex}/${ev.totalSteps}) ${ev.message}`);
        },
      );
      console.log(JSON.stringify(manifest, null, 2));
      return;
    }
    case 'flash-image': {
      const target = rest[0];
      const modeArg = rest[1] ?? 'sync';
      if (!target || (modeArg !== 'switch' && modeArg !== 'sync')) {
        throw new Error('用法：ydopen flash-image <imageId|stock:备份路径> [sync|switch]');
      }
      const source = target.startsWith('stock:')
        ? ({ kind: 'golden-stock', backupDir: resolveCliPath(target.slice('stock:'.length)) } as const)
        : ({ kind: 'derived-image', imageId: target } as const);
      const res = await backend.flashImageToInactiveSlot(
        {
          source,
          postFlashAction: modeArg === 'switch' ? 'switch-and-reboot' : 'sync-standby-only',
        },
        (ev) => {
          console.error(`[${ev.phase}] (${ev.stepIndex}/${ev.totalSteps}) ${ev.message}`);
        },
      );
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    case 'hot-update-agent': {
      const snapshot = await backend.hotUpdateAgent();
      console.log(JSON.stringify(snapshot.agent, null, 2));
      return;
    }
    case 'restore-stock-slot': {
      const res = await backend.restoreStockSlot((ev) => {
        console.error(`[${ev.phase}] (${ev.stepIndex}/${ev.totalSteps}) ${ev.message}`);
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    case 'confirm-slot': {
      const snapshot = await backend.confirmActiveSlot();
      console.log(JSON.stringify(snapshot.root.overview?.abState ?? snapshot.agent, null, 2));
      return;
    }
    case 'install-miniapp': {
      const snapshot = await backend.installMiniapp();
      console.log(JSON.stringify(snapshot.miniapp, null, 2));
      return;
    }
    case 'uninstall-miniapp': {
      const snapshot = await backend.uninstallMiniapp();
      console.log(JSON.stringify(snapshot.miniapp, null, 2));
      return;
    }
    case 'apps': {
      const apps = await backend.listInstalledApps();
      console.log(JSON.stringify(apps, null, 2));
      return;
    }
    case 'services': {
      const snapshot = await backend.getSnapshot();
      console.log(JSON.stringify(snapshot.agent.services, null, 2));
      return;
    }
    case 'service': {
      const id = rest[0];
      const action = SERVICE_ACTIONS.find((a) => a === rest[1]);
      if (!id || !action) {
        throw new Error(`用法：ydopen service <id> <${SERVICE_ACTIONS.join('|')}>`);
      }
      const snapshot = await backend.controlService(id, action);
      const service = snapshot.agent.services.find((s) => s.id === id) ?? null;
      console.log(JSON.stringify(service, null, 2));
      return;
    }
    case 'save-service': {
      const [id, file] = rest;
      if (!id || !file) {
        throw new Error('用法：ydopen save-service <id> <定义.json> [--make-executable]');
      }
      const definition = JSON.parse(fs.readFileSync(resolveCliPath(file), 'utf8'));
      const snapshot = await backend.saveService(id, {
        definition,
        createOnly: false,
        makeExecutable: rest.includes('--make-executable'),
      });
      console.log(JSON.stringify(snapshot.agent.services.find((s) => s.id === id), null, 2));
      return;
    }
    case 'delete-service': {
      if (!rest[0]) {
        throw new Error('用法：ydopen delete-service <id>');
      }
      const snapshot = await backend.deleteService(rest[0]);
      console.log(JSON.stringify(snapshot.agent.services, null, 2));
      return;
    }
    case 'resume-services': {
      const snapshot = await backend.resumeCustomServices();
      console.log(JSON.stringify(snapshot.agent.services, null, 2));
      return;
    }
    case 'install-amr': {
      const amrPath = rest[0];
      if (!amrPath) {
        throw new Error('用法：ydopen install-amr <package.amr>');
      }
      const snapshot = await backend.installAmrFromPath(resolveCliPath(amrPath), true);
      console.log(JSON.stringify(snapshot.installedApps, null, 2));
      return;
    }
    case 'ssh-keys': {
      const keys = await backend.listDeviceSshKeys();
      console.log(JSON.stringify(keys, null, 2));
      return;
    }
    case 'logs': {
      const sourceArg = (rest[0] ?? 'agent') as DeviceLogSource;
      const log = await backend.readDeviceLog({ source: sourceArg, fileName: rest[1] });
      console.log(JSON.stringify(log, null, 2));
      return;
    }
    case 'clear-logs': {
      const sourceArg = (rest[0] ?? 'agent') as ClearableDeviceLogSource;
      const log = await backend.clearDeviceLog(sourceArg);
      console.log(JSON.stringify(log, null, 2));
      return;
    }
    case 'ls': {
      const dir = rest[0] ?? '/userdisk';
      const fullFs = rest[1] === '--full-fs';
      const listing = await backend.listDeviceDirectory(dir, fullFs);
      console.log(JSON.stringify(listing, null, 2));
      return;
    }
    case 'dev-build-miniapp': {
      const srcDir = rest[0];
      if (!srcDir) {
        throw new Error('用法：ydopen dev-build-miniapp <源码目录> [--export <输出.amr>] [--no-push]');
      }
      const exportIdx = rest.indexOf('--export');
      const exportAmrPath =
        exportIdx !== -1 && rest[exportIdx + 1] ? resolveCliPath(rest[exportIdx + 1]!) : undefined;
      const noPush = rest.includes('--no-push');
      const res = await backend.buildDevMiniappFromSource({
        sourceDir: resolveCliPath(srcDir),
        pushAndLaunch: !noPush,
        exportAmrPath,
      });
      console.log(
        JSON.stringify(
          {
            appId: res.appId,
            appName: res.appName,
            version: res.version,
            compiledModules: res.compiledModules,
            sizeBytes: res.sizeBytes,
            sha256: res.sha256,
            outputAmrPath: res.outputAmrPath,
            pushedToDevice: res.pushedToDevice,
          },
          null,
          2,
        ),
      );
      return;
    }
    case 'ota': {
      const sub = rest[0];
      const args = rest.slice(1);
      const pkgPaths: string[] = [];
      let baseDir: string | undefined;
      let label: string | undefined;
      let confirmedHost: string | undefined;
      for (let i = 0; i < args.length; i += 1) {
        const arg = args[i]!;
        if (arg === '--base' && args[i + 1]) {
          baseDir = resolveCliPath(args[i + 1]!);
          i += 1;
        } else if (arg === '--label' && args[i + 1]) {
          label = args[i + 1]!;
          i += 1;
        } else if (arg === '--confirm-host' && args[i + 1]) {
          confirmedHost = args[i + 1]!;
          i += 1;
        } else if (!arg.startsWith('--')) {
          pkgPaths.push(resolveCliPath(arg));
        }
      }
      if (sub === 'check' || sub === 'download') {
        const offer = await backend.checkOtaUpdate();
        console.log(JSON.stringify(offer, null, 2));
        if (!offer) {
          console.error('当前未查到更新（不代表已是最新，结果取决于词典笔所在网络）');
          return;
        }
        if (sub === 'check') {
          return;
        }
        if (!confirmedHost) {
          throw new Error(
            `请核对以上信息，确认后执行：ydopen ota download --confirm-host ${offer.host}`,
          );
        }
        const result = await backend.downloadOtaUpdate(
          { confirmedHost, baseBackupDir: baseDir },
          (ev) => console.error(`[${ev.phase}] ${ev.receivedBytes}/${ev.totalBytes}`),
        );
        console.log(JSON.stringify(result, null, 2));
        if (!result.report.ok) {
          process.exitCode = 1;
        }
        return;
      }
      if (sub === 'inspect') {
        if (pkgPaths.length === 0) {
          throw new Error('用法：ydopen ota inspect [--base <母盘目录>] <pkg1.img> [pkg2.img...]');
        }
        const report = await backend.inspectOtaPackages(pkgPaths, baseDir);
        console.log(JSON.stringify(report, null, 2));
        if (!report.ok) {
          process.exitCode = 1;
        }
        return;
      }
      if (sub === 'synthesize') {
        if (pkgPaths.length === 0) {
          throw new Error(
            '用法：ydopen ota synthesize [--base <母盘目录>] [--label <备注>] <pkg1.img> [pkg2.img...]',
          );
        }
        const result = await backend.synthesizeOtaGoldenStock(
          { baseBackupDir: baseDir, packagePaths: pkgPaths, label },
          (ev) => {
            console.error(`[${ev.phase}] (${ev.stepIndex}/${ev.totalSteps}) ${ev.message}`);
          },
        );
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      throw new Error('用法：ydopen ota <check | download --confirm-host <域名> | inspect | synthesize> [--base <母盘目录>] [<pkg1.img> ...]');
    }
    default:
      throw new Error(
        `未知子命令：${command}（可用：status | connect | provision-adb | backups | backup | backup-userdata | verify-backup | images | build-image | flash-image | hot-update-agent | restore-stock-slot | confirm-slot | install-miniapp | uninstall-miniapp | apps | services | service | install-amr | ssh-keys | logs | clear-logs | ls | dev-build-miniapp | ota）`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
