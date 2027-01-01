/* Ydopen on-device companion console (936x280 Falcon / QuickJS 2020-07-05). */
import {
  clearManagedLog,
  fetchCoreSnapshot,
  fetchDeviceLogs,
  fetchInstalledApps,
  fetchSshKeys,
  launchAppById,
  postAppGuardAction,
  postSshAction,
  postUsbAction,
  triggerDeviceReboot,
  uninstallAppById
} from './api.js';
import {
  deriveServiceSummary,
  formatUptime,
  truncateVisual
} from './format.js';
import { PALETTE, badge, btn, dot, txt } from './ui.js';
import {
  renderOfflineView,
  renderOverviewTab,
  renderServicesTab
} from './views-system.js';
import { renderAppsTab, renderLogsTab } from './views-tools.js';

const TABS = ['系统概览', '系统服务', '应用管理', '设备日志'];
const AUTO_REFRESH_MS = 5000;

let alive = true;
let pageVisible = false;
let activeVm = null;
let autoTimer = null;

function stopAutoTimer() {
  if (autoTimer !== null) {
    clearInterval(autoTimer);
    autoTimer = null;
  }
}

function syncAutoTimer() {
  stopAutoTimer();
  if (!alive || !pageVisible || !activeVm || !activeVm.autoRefresh) {
    return;
  }
  autoTimer = setInterval(() => {
    if (!alive || !pageVisible || !activeVm) return;
    if (activeVm.busy || activeVm.confirmKey) return;
    activeVm.refreshAll(true);
  }, AUTO_REFRESH_MS);
}

const component = {
  data() {
    return {
      tab: '系统概览',
      serviceUnit: 'ssh',
      busy: false,
      autoRefresh: true,
      agentOnline: false,
      statusBar: '正在连接本机 ydopen-agent…',
      statusTone: 'sky',
      confirmKey: '',
      health: null,
      sys: null,
      ssh: null,
      sshKeys: [],
      usb: null,
      appGuard: null,
      apps: [],
      appsFilter: 'user',
      logSource: 'agent',
      logNewestFirst: true,
      logData: null
    };
  },
  created() {
    activeVm = this;
  },
  mounted() {
    pageVisible = true;
    this.refreshAll(false);
    syncAutoTimer();
  },
  beforeDestroy() {
    stopAutoTimer();
    if (activeVm === this) {
      activeVm = null;
    }
  },
  methods: {
    setStatus(msg, tone = 'slate') {
      this.statusBar = String(msg || '');
      this.statusTone = tone;
    },
    setConfirm(key) {
      this.confirmKey = key || '';
    },
    toggleAutoRefresh() {
      this.autoRefresh = !this.autoRefresh;
      syncAutoTimer();
      this.setStatus(
        this.autoRefresh ? '已开启前台每 5 秒自动同步状态' : '已暂停自动同步（可手动点击刷新）',
        this.autoRefresh ? 'emerald' : 'slate'
      );
    },
    closeApp() {
      stopAutoTimer();
      if (this.$page && typeof this.$page.finish === 'function') {
        this.$page.finish();
      }
    },
    selectTab(nextTab) {
      if (this.tab === nextTab) return;
      this.tab = nextTab;
      this.confirmKey = '';
      this.refreshAll(false);
    },
    setServiceUnit(unit) {
      this.serviceUnit = unit || 'ssh';
      this.confirmKey = '';
      if (this.serviceUnit === 'ssh') {
        this.refreshAll(true);
      }
    },
    openServiceUnit(unit) {
      this.serviceUnit = unit || 'ssh';
      this.tab = '系统服务';
      this.confirmKey = '';
      this.refreshAll(false);
    },
    setAppsFilter(mode) {
      this.appsFilter = mode;
      this.confirmKey = '';
    },
    selectLogSource(source) {
      this.logSource = source;
      this.confirmKey = '';
      this.loadLogs(source);
    },
    toggleLogOrder() {
      this.logNewestFirst = !this.logNewestFirst;
    },
    async refreshAll(silent = false) {
      if (this.busy || !alive) return;
      this.busy = true;
      try {
        const core = await fetchCoreSnapshot();
        if (!alive) return;
        this.health = core.health;
        this.sys = core.sys;
        this.ssh = core.ssh;
        this.usb = core.usb;
        this.appGuard = core.appGuard;
        this.agentOnline = true;

        if (this.tab === '系统服务' && this.serviceUnit === 'ssh') {
          try {
            this.sshKeys = await fetchSshKeys();
          } catch (_e) {
            this.sshKeys = [];
          }
        } else if (this.tab === '应用管理' || this.apps.length === 0) {
          try {
            this.apps = await fetchInstalledApps();
          } catch (_e) {
            // Keep last known apps list on transient query error
          }
        }

        if (this.tab === '设备日志') {
          try {
            this.logData = await fetchDeviceLogs(this.logSource, 6144);
          } catch (_e) {
            // Keep previous log payload
          }
        }

        if (!silent) {
          const svc = deriveServiceSummary(core.ssh, core.usb, core.appGuard);
          this.setStatus(
            '状态已同步 · SSH ' +
              svc.ssh.shortLabel +
              ' · ADB ' +
              svc.adb.shortLabel +
              ' · 防清退 ' +
              svc.guard.shortLabel,
            'emerald'
          );
        }
      } catch (err) {
        if (!alive) return;
        this.agentOnline = false;
        this.setStatus(
          '连接失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      } finally {
        this.busy = false;
      }
    },
    async runSshAction(query) {
      if (this.busy || !alive) return;
      const action = String(query).replace(/^action=/, '');
      this.busy = true;
      try {
        const nextSsh = await postSshAction(action);
        if (!alive) return;
        this.ssh = nextSsh;
        const svc = deriveServiceSummary(nextSsh, this.usb, this.appGuard).ssh;
        this.setStatus(
          'OpenSSH：' + svc.shortLabel + ' · 开机自启守护：' + (svc.enabled ? '开' : '关'),
          svc.tone
        );
      } catch (err) {
        if (!alive) return;
        this.setStatus(
          'SSH 操作失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      } finally {
        this.busy = false;
      }
    },
    async runUsbAction(query) {
      if (this.busy || !alive) return;
      const action = String(query).replace(/^action=/, '');
      this.busy = true;
      try {
        const nextUsb = await postUsbAction(action);
        if (!alive) return;
        this.usb = nextUsb;
        const svc = deriveServiceSummary(this.ssh, nextUsb, this.appGuard);
        this.setStatus(
          'USB ADB：' +
            svc.adb.shortLabel +
            ' (自启:' +
            (svc.adb.enabled ? '开' : '关') +
            ') · RSA 公钥：' +
            svc.adb.adbKeysCount +
            ' 把',
          'emerald'
        );
      } catch (err) {
        if (!alive) return;
        this.setStatus(
          'USB 操作失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      } finally {
        this.busy = false;
      }
    },
    async runAppGuardAction(query) {
      if (this.busy || !alive) return;
      const action = String(query).replace(/^action=/, '');
      this.busy = true;
      try {
        const nextGuard = await postAppGuardAction(action);
        if (!alive) return;
        this.appGuard = nextGuard;
        this.setStatus(
          '自制应用防清退保护：' +
            (nextGuard.active ? '生效中' : '已暂停') +
            ' · 自启服务：' +
            (nextGuard.enabled ? '开' : '关'),
          nextGuard.active ? 'emerald' : 'amber'
        );
      } catch (err) {
        if (!alive) return;
        this.setStatus(
          '防清退操作失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      } finally {
        this.busy = false;
      }
    },
    async executeReboot() {
      if (this.busy || !alive) return;
      this.busy = true;
      this.confirmKey = '';
      try {
        await triggerDeviceReboot();
        stopAutoTimer();
        this.setStatus('已下发 sync && reboot，词典笔即将重启…', 'amber');
      } catch (err) {
        this.busy = false;
        this.setStatus(
          '重启指令失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      }
    },
    async launchApp(app) {
      if (this.busy || !alive || !app) return;
      this.busy = true;
      this.confirmKey = '';
      try {
        await launchAppById(app.appId);
        this.setStatus('正在亮屏切换至「' + app.appName + '」…', 'sky');
      } catch (err) {
        this.setStatus(
          '启动失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      } finally {
        this.busy = false;
      }
    },
    async uninstallApp(app) {
      if (this.busy || !alive || !app) return;
      this.busy = true;
      this.confirmKey = '';
      try {
        const nextApps = await uninstallAppById(app.appId);
        if (!alive) return;
        this.apps = nextApps;
        this.setStatus('已卸载「' + app.appName + '」(' + app.appId + ')', 'emerald');
      } catch (err) {
        if (!alive) return;
        this.setStatus(
          '卸载失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      } finally {
        this.busy = false;
      }
    },
    async loadLogs(source) {
      if (this.busy || !alive) return;
      const target = source || this.logSource;
      this.busy = true;
      try {
        const res = await fetchDeviceLogs(target, 6144);
        if (!alive) return;
        this.logData = res;
        this.setStatus(
          '已读取 ' + (res.selectedFile || target) + ' 最新日志尾部',
          'sky'
        );
      } catch (err) {
        if (!alive) return;
        this.setStatus(
          '读取日志失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      } finally {
        this.busy = false;
      }
    },
    async clearCurrentLog() {
      if (this.busy || !alive) return;
      const target = this.logSource;
      this.busy = true;
      this.confirmKey = '';
      try {
        const res = await clearManagedLog(target);
        if (!alive) return;
        this.logData = res;
        this.setStatus('已原地清空 ' + (res.selectedFile || target) + ' 日志', 'emerald');
      } catch (err) {
        if (!alive) return;
        this.setStatus(
          '清空日志失败：' + (err && err.message ? err.message : String(err)),
          'rose'
        );
      } finally {
        this.busy = false;
      }
    }
  },
  render(h) {
    const sys = this.sys;
    const health = this.health;
    const svc = deriveServiceSummary(this.ssh, this.usb, this.appGuard);

    let mainView;
    if (!this.agentOnline || !sys) {
      mainView = renderOfflineView(h, this);
    } else if (this.tab === '系统概览') {
      mainView = renderOverviewTab(h, this);
    } else if (this.tab === '系统服务') {
      mainView = renderServicesTab(h, this);
    } else if (this.tab === '应用管理') {
      mainView = renderAppsTab(h, this);
    } else {
      mainView = renderLogsTab(h, this);
    }

    const fromFallback = Boolean(health && health.runningFrom === 'rootfs-fallback');
    const headerSummary =
      this.agentOnline && sys
        ? (sys.wifiIps && sys.wifiIps.length ? 'IP ' + sys.wifiIps[0] : 'Wi-Fi 未连') +
          (health ? '  ·  运行 ' + formatUptime(health.uptimeSec) : '')
        : '本机回环未就绪';

    const sidebarIndicator = (tabName) => {
      if (!this.agentOnline || !sys) {
        return dot(h, tabName === '系统概览' ? 'rose' : 'slate', 0, 6);
      }
      if (tabName === '系统概览') return dot(h, 'emerald', 0, 6);
      if (tabName === '系统服务') {
        const needsAttention = svc.guard.supported && !svc.guard.active;
        const anyRunning = svc.ssh.running || svc.adb.active;
        return dot(h, needsAttention ? 'amber' : anyRunning ? 'emerald' : 'slate', 0, 6);
      }
      if (tabName === '应用管理') {
        return txt(
          h,
          this.apps.length ? String(this.apps.length) : '·',
          12,
          svc.guard.active ? '#38bdf8' : '#fbbf24'
        );
      }
      return txt(h, '›', 14, PALETTE.textDim);
    };

    const statusColorMap = {
      emerald: '#86efac',
      sky: '#7dd3fc',
      amber: '#fde047',
      rose: '#fda4af',
      slate: '#94a3b8'
    };

    return h(
      'div',
      {
        style: {
          width: '936px',
          height: '280px',
          backgroundColor: PALETTE.bgCanvas,
          flexDirection: 'column'
        }
      },
      [
        /* Top Bar: 40px */
        h(
          'div',
          {
            style: {
              width: '936px',
              height: '40px',
              paddingLeft: '14px',
              paddingRight: '12px',
              backgroundColor: PALETTE.bgHeader,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between'
            }
          },
          [
            h(
              'div',
              {
                style: {
                  width: '656px',
                  flexDirection: 'row',
                  alignItems: 'center'
                }
              },
              [
                h('div', {
                  style: {
                    width: '4px',
                    height: '18px',
                    borderRadius: '2px',
                    backgroundColor: this.agentOnline ? '#10b981' : '#f43f5e',
                    marginRight: '9px'
                  }
                }),
                txt(h, 'Ydopen', 20, PALETTE.textPrimary, { marginRight: '10px' }),
                this.agentOnline && health
                  ? badge(
                      h,
                      'v' + health.version + (fromFallback ? ' 保底' : ''),
                      fromFallback ? 'amber' : 'emerald',
                      { marginRight: '8px' }
                    )
                  : badge(h, '离线', 'rose', { marginRight: '8px' }),
                this.agentOnline && sys
                  ? badge(h, '槽 ' + sys.activeSlot, 'sky', { marginRight: '10px' })
                  : txt(h, '', 12),
                txt(h, truncateVisual(headerSummary, 38), 13, PALETTE.textMuted)
              ]
            ),
            h(
              'div',
              {
                style: {
                  width: '250px',
                  flexDirection: 'row',
                  justifyContent: 'flex-end',
                  alignItems: 'center'
                }
              },
              [
                btn(
                  h,
                  this.autoRefresh ? '自动:5s' : '自动:关',
                  () => this.toggleAutoRefresh(),
                  {
                    variant: this.autoRefresh ? 'emerald' : 'ghost',
                    width: 80,
                    height: 28,
                    marginRight: 6,
                    fontSize: 13
                  }
                ),
                btn(
                  h,
                  this.busy ? '同步中' : '刷新',
                  () => this.refreshAll(false),
                  {
                    variant: 'secondary',
                    width: 74,
                    height: 28,
                    marginRight: 6,
                    fontSize: 13,
                    disabled: this.busy
                  }
                ),
                btn(h, '退出', () => this.closeApp(), {
                  variant: 'ghost',
                  width: 68,
                  height: 28,
                  fontSize: 13
                })
              ]
            )
          ]
        ),
        /* Top 1px Divider */
        h('div', {
          style: { width: '936px', height: '1px', backgroundColor: PALETTE.divider }
        }),
        /* Middle Workspace: 216px */
        h('div', { style: { width: '936px', height: '216px', flexDirection: 'row' } }, [
          /* Left Sidebar: 154px */
          h(
            'div',
            {
              style: {
                width: '154px',
                height: '216px',
                backgroundColor: PALETTE.bgSidebar,
                paddingTop: '8px',
                paddingLeft: '7px',
                paddingRight: '7px',
                flexDirection: 'column'
              }
            },
            TABS.map((t) => {
              const selected = this.tab === t;
              return h(
                'div',
                {
                  key: 'nav-' + t,
                  on: { click: () => this.selectTab(t) },
                  style: {
                    width: '140px',
                    height: '44px',
                    marginBottom: '6px',
                    borderRadius: '6px',
                    borderWidth: '1px',
                    borderColor: selected ? PALETTE.borderActive : '#151c2b',
                    backgroundColor: selected ? PALETTE.bgTabActive : PALETTE.bgTabIdle,
                    paddingLeft: '10px',
                    paddingRight: '9px',
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between'
                  }
                },
                [
                  txt(h, t, 15, selected ? '#ffffff' : PALETTE.textSecondary),
                  sidebarIndicator(t)
                ]
              );
            })
          ),
          /* Vertical 1px Divider */
          h('div', {
            style: { width: '1px', height: '216px', backgroundColor: PALETTE.divider }
          }),
          /* Main Content Viewport: 781px x 216px -> inner 756px x 200px */
          h(
            'div',
            {
              style: {
                width: '781px',
                height: '216px',
                paddingLeft: '12px',
                paddingRight: '13px',
                paddingTop: '8px',
                paddingBottom: '8px',
                flexDirection: 'column'
              }
            },
            [mainView]
          )
        ]),
        /* Bottom 1px Divider */
        h('div', {
          style: { width: '936px', height: '1px', backgroundColor: PALETTE.divider }
        }),
        /* Bottom Status Bar: 22px */
        h(
          'div',
          {
            style: {
              width: '936px',
              height: '22px',
              paddingLeft: '14px',
              paddingRight: '14px',
              backgroundColor: PALETTE.bgSidebar,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between'
            }
          },
          [
            h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
              dot(h, this.statusTone, 7, 6),
              txt(
                h,
                truncateVisual(this.statusBar, 76),
                13,
                statusColorMap[this.statusTone] || PALETTE.textMuted
              )
            ]),
            txt(
              h,
              '127.0.0.1:19461 · Epoch ' + ((health && health.protocolEpoch) || 3),
              12,
              PALETTE.textDim
            )
          ]
        )
      ]
    );
  }
};

class YdopenMainPage extends $falcon.Page {
  onLoad(options) {
    super.onLoad(options);
    alive = true;
    pageVisible = true;
    this.setRootComponent(component);
  }
  onShow() {
    super.onShow();
    pageVisible = true;
    if (activeVm) {
      activeVm.refreshAll(true);
    }
    syncAutoTimer();
  }
  onHide() {
    pageVisible = false;
    stopAutoTimer();
    if (activeVm) {
      activeVm.confirmKey = '';
    }
    super.onHide();
  }
  onUnload() {
    alive = false;
    pageVisible = false;
    stopAutoTimer();
    activeVm = null;
    super.onUnload();
  }
}

export default YdopenMainPage;
