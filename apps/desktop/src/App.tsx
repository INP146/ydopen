import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type {
  AppSnapshot,
  ThemeMode,
} from '../shared/ipc.js';
import { desktopApi } from './api.js';
import { Sidebar } from './components/Sidebar.js';
import { Topbar } from './components/Topbar.js';
import { Toaster } from './components/ui/sonner.js';
import { TooltipProvider } from './components/ui/tooltip.js';
import {
  readStoredPrivacyMode,
  writeStoredPrivacyMode,
} from './lib/privacy.js';
import { PrivacyProvider } from './lib/privacyContext.js';
import {
  applyThemeToDocument,
  normalizeThemeMode,
  readStoredThemeMode,
  writeStoredThemeMode,
} from './lib/theme.js';
import { cn } from './lib/utils.js';
import { AccessModule } from './modules/AccessModule.js';
import { AppsModule } from './modules/AppsModule.js';
import { ClassNotesModule } from './modules/ClassNotesModule.js';
import { FilesModule } from './modules/FilesModule.js';
import { OverviewModule } from './modules/OverviewModule.js';
import { resolveOverviewNotice } from './modules/overview/notice.js';
import { PhotosModule } from './modules/PhotosModule.js';
import { ReciterModule } from './modules/ReciterModule.js';
import { ScreenLogsModule } from './modules/ScreenLogsModule.js';
import { SettingsModule } from './modules/SettingsModule.js';
import { StockConfigModule } from './modules/StockConfigModule.js';
import { SystemBackupModule } from './modules/SystemBackupModule.js';
import { useSystemJob } from './modules/system/useSystemJob.js';
import { SystemServicesModule } from './modules/SystemServicesModule.js';
import { WordbookModule } from './modules/WordbookModule.js';
import type { ToolboxModuleKey } from './navigation.js';

const DISMISSED_STANDBY_SYNC_STORAGE_KEY = 'ydopen.dismissedStandbySyncKeys';

function readDismissedStandbySyncKeys(): string[] {
  try {
    const raw = window.localStorage.getItem(DISMISSED_STANDBY_SYNC_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function writeDismissedStandbySyncKeys(keys: string[]): void {
  try {
    window.localStorage.setItem(DISMISSED_STANDBY_SYNC_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // 忽略存储不可用时的异常，至少保持当前会话已关闭
  }
}

export function App() {
  const [activeModule, setActiveModule] = useState<ToolboxModuleKey>('overview');
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [themeMode, setThemeMode] = useState<ThemeMode>(() => readStoredThemeMode());
  const [privacyMode, setPrivacyMode] = useState<boolean>(() => readStoredPrivacyMode());
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [autoConnecting] = useState<boolean>(false);
  const [dismissedStandbySyncKeys, setDismissedStandbySyncKeys] = useState<string[]>(() =>
    readDismissedStandbySyncKeys(),
  );

  const notifySuccess = useCallback((msg: string) => {
    toast.success(msg);
  }, []);

  const notifyError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    toast.error(msg, { duration: 6000 });
  }, []);

  const refresh = useCallback(async () => {
    try {
      const next = await desktopApi().getSnapshot();
      setSnapshot(next);
    } catch (err) {
      notifyError(err);
    }
  }, [notifyError]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      if (!busyLabel && !autoConnecting) {
        void desktopApi()
          .getSnapshot()
          .then(setSnapshot)
          .catch(() => undefined);
      }
    }, 5_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [refresh, busyLabel, autoConnecting]);

  // 同步后端配置里的主题模式到本地并响应系统深浅色切换
  useEffect(() => {
    const configTheme = snapshot?.config.themeMode;
    if (!configTheme) return;
    const normalized = normalizeThemeMode(configTheme);
    setThemeMode((prev) => (prev === normalized ? prev : normalized));
  }, [snapshot?.config.themeMode]);

  useEffect(() => {
    writeStoredThemeMode(themeMode);
    applyThemeToDocument(themeMode);
    if (themeMode !== 'system' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      applyThemeToDocument('system');
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [themeMode]);

  const handleThemeModeChange = useCallback(
    (nextMode: ThemeMode) => {
      setThemeMode(nextMode);
      writeStoredThemeMode(nextMode);
      applyThemeToDocument(nextMode);
      void desktopApi()
        .updateSettings({ themeMode: nextMode })
        .then(setSnapshot)
        .catch((err) => {
          notifyError(err);
        });
    },
    [notifyError],
  );

  const togglePrivacyMode = useCallback(() => {
    setPrivacyMode((prev) => {
      const next = !prev;
      writeStoredPrivacyMode(next);
      return next;
    });
  }, []);

  // 全局快捷键：Cmd/Ctrl + Shift + H 一键切换演示脱敏模式
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.shiftKey && ev.key.toLowerCase() === 'h') {
        ev.preventDefault();
        togglePrivacyMode();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePrivacyMode]);

  const knownSerials = useMemo(() => {
    const set = new Set<string>();
    if (snapshot?.connection.serial) set.add(snapshot.connection.serial);
    if (snapshot?.config.selectedSerial) set.add(snapshot.config.selectedSerial);
    for (const dev of snapshot?.devices ?? []) {
      if (dev.serial) set.add(dev.serial);
    }
    return Array.from(set);
  }, [snapshot]);

  // 等待 ADB root 权限时按约 2.5s 轻量轮询并在窗口重新聚焦时自动复检，检测到 uid=0 后自动接管
  useEffect(() => {
    const mode = snapshot?.connection.mode;
    if (
      !snapshot ||
      busyLabel ||
      (mode !== 'stock-needs-root' && mode !== 'hardened-needs-root')
    ) {
      return;
    }
    const probe = () => {
      void desktopApi()
        .getSnapshot()
        .then(setSnapshot)
        .catch(() => undefined);
    };
    const timer = window.setInterval(probe, 2_500);
    window.addEventListener('focus', probe);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', probe);
    };
  }, [snapshot?.connection.mode, busyLabel]);

  const runAction = useCallback(
    async (label: string, fn: () => Promise<void>) => {
      setBusyLabel(label);
      try {
        await fn();
      } catch (err) {
        notifyError(err);
      } finally {
        setBusyLabel(null);
      }
    },
    [notifyError],
  );

  const {
    job: systemJob,
    runJob: runSystemJob,
    dismissJob: dismissSystemJob,
  } = useSystemJob(runAction, notifySuccess);

  const standbySyncDismissKey =
    snapshot?.connection.standbySlotNeedsSync && snapshot.root.overview
      ? `${snapshot.connection.serial ?? 'default'}:${snapshot.root.overview.inactiveSlot}`
      : null;

  const showStandbySyncPrompt = Boolean(
    standbySyncDismissKey && !dismissedStandbySyncKeys.includes(standbySyncDismissKey),
  );

  const overviewNotice = snapshot
    ? resolveOverviewNotice(snapshot, showStandbySyncPrompt)
    : null;

  const hotUpdateAgent = () =>
    void runAction('热更新 Agent', async () => {
      setSnapshot(await desktopApi().hotUpdateAgent());
      notifySuccess('ydopen-agent 已更新并重新上线');
    });

  const dismissStandbySyncPrompt = useCallback(() => {
    if (!standbySyncDismissKey) {
      return;
    }
    setDismissedStandbySyncKeys((prev) => {
      if (prev.includes(standbySyncDismissKey)) {
        return prev;
      }
      const next = [...prev, standbySyncDismissKey];
      writeDismissedStandbySyncKeys(next);
      return next;
    });
    notifySuccess('已关闭备用槽同步提示，后续仍可随时在「系统与备份」中操作');
  }, [standbySyncDismissKey, notifySuccess]);

  return (
    <PrivacyProvider
      privacyMode={privacyMode}
      togglePrivacyMode={togglePrivacyMode}
      knownSerials={knownSerials}
    >
      <TooltipProvider delayDuration={180}>
        <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
          <Topbar
            snapshot={snapshot}
            themeMode={themeMode}
            privacyMode={privacyMode}
            busyLabel={busyLabel}
            autoConnecting={autoConnecting}
            showStandbySyncPrompt={showStandbySyncPrompt}
            noticeOnPage={activeModule === 'overview' ? (overviewNotice?.kind ?? null) : null}
            onThemeModeChange={handleThemeModeChange}
            onTogglePrivacyMode={togglePrivacyMode}
            onRefresh={() => void runAction('刷新', refresh)}
          onSelectDevice={(serial) =>
            void runAction('切换设备', async () => {
              const next = await desktopApi().selectDevice(serial);
              setSnapshot(next);
            })
          }
          onHotUpdateAgent={hotUpdateAgent}
          onSyncCompanionMiniapp={() =>
            void runAction('升级配套应用', async () => {
              const next = await desktopApi().installMiniapp();
              setSnapshot(next);
              notifySuccess('Ydopen 词典笔端配套面板已更新并在笔端亮屏打开！');
            })
          }
          onDisconnectWireless={() =>
            void runAction('断开无线连接', async () => {
              const next = await desktopApi().disconnectWirelessDevice();
              setSnapshot(next);
              notifySuccess('已断开无线 SSH 隧道');
            })
          }
          onJumpToModule={(mod) => setActiveModule(mod)}
        />

        <div className="flex min-h-0 flex-1 overflow-hidden">
          <Sidebar
            activeModule={activeModule}
            snapshot={snapshot}
            onSelectModule={(key) => setActiveModule(key)}
          />

          <main
            className={cn(
              'flex-1 px-6 py-5',
              activeModule === 'apps' ||
                activeModule === 'debug' ||
                activeModule === 'files' ||
                activeModule === 'photos' ||
                activeModule === 'wordbook' ||
                activeModule === 'classnotes' ||
                activeModule === 'reciter'
                ? 'flex min-h-0 flex-col overflow-hidden'
                : 'overflow-y-auto',
            )}
          >
            <div
              className={cn(
                'mx-auto flex w-full flex-col gap-4',
                activeModule === 'apps' ||
                  activeModule === 'debug' ||
                  activeModule === 'files' ||
                  activeModule === 'photos' ||
                  activeModule === 'wordbook' ||
                  activeModule === 'classnotes' ||
                  activeModule === 'reciter'
                  ? 'min-h-0 flex-1'
                  : 'max-w-5xl pb-8',
              )}
            >
              {!snapshot ? (
                <div className="flex h-64 flex-col items-center justify-center gap-3 rounded-xl border border-border/70 bg-card/50 text-muted-foreground">
                  <Loader2 className="size-5 animate-spin text-muted-foreground" />
                  <span className="text-xs">正在初始化 Ydopen 桌面工具箱环境…</span>
                </div>
              ) : (
                <>
                  {activeModule === 'overview' && (
                    <OverviewModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      notice={overviewNotice}
                      onDismissStandbySyncPrompt={dismissStandbySyncPrompt}
                      onHotUpdateAgent={hotUpdateAgent}
                      onRunAction={runAction}
                      onRefresh={refresh}
                      onSnapshotChange={setSnapshot}
                      onNotice={notifySuccess}
                      onNavigate={setActiveModule}
                    />
                  )}

                  {activeModule === 'apps' && (
                    <AppsModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onSnapshotChange={setSnapshot}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'files' && (
                    <FilesModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onRefresh={refresh}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'photos' && (
                    <PhotosModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'wordbook' && (
                    <WordbookModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'classnotes' && (
                    <ClassNotesModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'reciter' && (
                    <ReciterModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'stockconfig' && (
                    <StockConfigModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'services' && (
                    <SystemServicesModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onSnapshotChange={setSnapshot}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'access' && (
                    <AccessModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onSnapshotChange={setSnapshot}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'debug' && (
                    <ScreenLogsModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      onRunAction={runAction}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'system' && (
                    <SystemBackupModule
                      snapshot={snapshot}
                      busyLabel={busyLabel}
                      job={systemJob}
                      onDismissJob={dismissSystemJob}
                      onRunAction={runAction}
                      onRunJob={runSystemJob}
                      onRefresh={refresh}
                      onSnapshotChange={setSnapshot}
                      onNotice={notifySuccess}
                    />
                  )}

                  {activeModule === 'settings' && (
                    <SettingsModule
                      snapshot={snapshot}
                      themeMode={themeMode}
                      busyLabel={busyLabel}
                      onThemeModeChange={handleThemeModeChange}
                      onRunAction={runAction}
                      onSnapshotChange={setSnapshot}
                      onNotice={notifySuccess}
                    />
                  )}
                </>
              )}
            </div>
          </main>
        </div>

        <Toaster theme={themeMode} />
      </div>
    </TooltipProvider>
    </PrivacyProvider>
  );
}
