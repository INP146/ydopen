/* Core system tabs: Offline diagnostic, Overview & Power, and the system service list. */
import {
  calcCpuStats,
  calcDiskStats,
  calcMemoryStats,
  describeServiceState,
  formatLoadAvg,
  formatUptime,
  isSlotConfirmed,
  truncateVisual
} from './format.js';
import { PALETTE, badge, btn, card, dot, hDivider, progressBar, txt } from './ui.js';

export function renderOfflineView(h, vm) {
  return card(
    h,
    [
      h('div', { style: { flexDirection: 'row', alignItems: 'center', marginBottom: '10px' } }, [
        dot(h, 'rose', 8, 9),
        txt(h, '未连接到本机 ydopen-agent 守护服务 (127.0.0.1:19461)', 19, '#fda4af'),
        badge(h, '离线', 'rose', { marginLeft: '12px' })
      ]),
      txt(
        h,
        '可能原因：当前启动在未硬化的原厂系统槽，或 /userdisk 热更二进制被停止。',
        15,
        PALETTE.textSecondary,
        { marginBottom: '6px' }
      ),
      txt(
        h,
        '处理建议：将词典笔通过 USB 连接电脑打开 Ydopen 桌面端，一键热更新拉起 Agent 或切入硬化槽。',
        14,
        PALETTE.textMuted,
        { marginBottom: '16px' }
      ),
      h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
        btn(h, vm.busy ? '正在重试…' : '重试本机连接', () => vm.refreshAll(), {
          variant: 'primary',
          width: 148,
          height: 38,
          marginRight: 10,
          disabled: vm.busy
        }),
        btn(h, '退出返回桌面', () => vm.closeApp(), {
          variant: 'secondary',
          width: 136,
          height: 38
        })
      ])
    ],
    {
      width: '756px',
      height: '200px',
      justifyContent: 'center',
      paddingLeft: '22px',
      paddingRight: '22px'
    }
  );
}

function serviceTile(h, title, stateText, tone, onClick, isRight = false) {
  return h(
    'div',
    {
      on: onClick ? { click: onClick } : {},
      style: {
        width: '107px',
        height: '42px',
        marginRight: isRight ? '0px' : '6px',
        borderRadius: '6px',
        backgroundColor: PALETTE.bgCardInset,
        borderWidth: '1px',
        borderColor: '#1e273a',
        paddingLeft: '8px',
        paddingRight: '6px',
        flexDirection: 'column',
        justifyContent: 'center'
      }
    },
    [
      h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
        dot(h, tone, 5, 6),
        txt(h, truncateVisual(title, 10), 13, PALETTE.textPrimary)
      ]),
      txt(h, stateText, 12, PALETTE.textMuted, { marginTop: '2px' })
    ]
  );
}

export function renderOverviewTab(h, vm) {
  const sys = vm.sys;
  const health = vm.health || {};
  const services = Array.isArray(vm.services) ? vm.services : [];
  const cpu = calcCpuStats(sys.cpu);
  const mem = calcMemoryStats(sys.memory);
  const disk = calcDiskStats(sys.userdisk);
  const loadText = formatLoadAvg(sys.loadAvg);

  const recipeText = health.recipeId
    ? health.recipeId + (health.recipeRev ? ' r' + health.recipeRev : '')
    : sys.activeSlotHardened
      ? 'Ydopen 硬化镜像'
      : '原厂只读系统';
  const fromFallback = health.runningFrom === 'rootfs-fallback';
  const activeConfirmed = isSlotConfirmed(sys.activeSlot, sys.abState);
  const standbyLabel =
    sys.inactiveSlotHardened === true
      ? '硬化'
      : sys.inactiveSlotHardened === false
        ? '原厂'
        : '未探';
  const sshKeyCount = (vm.access && vm.access.ssh && vm.access.ssh.authorizedKeysCount) || 0;
  const adbKeyCount = (vm.access && vm.access.adb && vm.access.adb.authorizedKeysCount) || 0;
  const openServices = () => vm.selectTab('系统服务');
  const tiles = services.slice(0, 3).map((service) => {
    const state = describeServiceState(service.state);
    return { title: service.name, text: state.label, tone: state.tone, onClick: openServices };
  });
  tiles.push({
    title: '授权公钥',
    text: 'SSH ' + sshKeyCount + ' · ADB ' + adbKeyCount,
    tone: sshKeyCount + adbKeyCount > 0 ? 'emerald' : 'slate',
    onClick: null
  });
  const tileRow = (items, marginTop) =>
    h(
      'div',
      { style: { flexDirection: 'row', marginTop: marginTop + 'px' } },
      items.map((t, idx) => serviceTile(h, t.title, t.text, t.tone, t.onClick, idx === 1))
    );
  const primaryIp =
    sys.wifiIps && sys.wifiIps.length ? sys.wifiIps[0] : 'Wi-Fi 未连接';

  const card1 = card(
    h,
    [
      h(
        'div',
        {
          style: {
            width: '220px',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between'
          }
        },
        [
          txt(h, '系统与底座', 14, PALETTE.textMuted),
          badge(
            h,
            sys.otaDisabled ? 'OTA 已屏蔽' : 'OTA 未屏蔽',
            sys.otaDisabled ? 'emerald' : 'amber'
          )
        ]
      ),
      txt(h, 'OS ' + sys.osVersion, 21, PALETTE.textPrimary, { marginTop: '7px' }),
      txt(h, truncateVisual(recipeText, 28), 13, '#38bdf8', { marginTop: '3px' }),
      hDivider(h, 220, 8),
      txt(
        h,
        'Agent v' + (health.version || '0.1.0') + ' · PID ' + (health.pid || '—'),
        13,
        PALETTE.textSecondary
      ),
      txt(
        h,
        '位置：' + (fromFallback ? '只读槽保底 (/usr)' : '热更目录 (/userdisk)'),
        13,
        fromFallback ? '#fde047' : '#86efac',
        { marginTop: '4px' }
      ),
      txt(
        h,
        '持续运行：' + formatUptime(health.uptimeSec),
        13,
        PALETTE.textMuted,
        { marginTop: '4px' }
      )
    ],
    { width: '244px', height: '200px', marginRight: '12px' }
  );

  const card2 = card(
    h,
    [
      h(
        'div',
        {
          style: {
            width: '220px',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between'
          }
        },
        [
          txt(h, '硬件与存储', 14, PALETTE.textMuted),
          badge(h, '主槽 ' + sys.activeSlot, activeConfirmed ? 'sky' : 'amber')
        ]
      ),
      h(
        'div',
        {
          style: {
            width: '220px',
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '7px'
          }
        },
        [
          txt(h, 'CPU', 12, PALETTE.textSecondary),
          txt(h, cpu.text, 12, PALETTE.textMuted)
        ]
      ),
      progressBar(h, 220, cpu.percent, cpu.tone, {
        marginTop: '3px',
        height: '6px',
        borderRadius: '3px'
      }),
      h(
        'div',
        {
          style: {
            width: '220px',
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '7px'
          }
        },
        [
          txt(h, '内存', 12, PALETTE.textSecondary),
          txt(
            h,
            mem.usedMb + ' / ' + mem.totalMb + 'M (' + mem.percent + '%)',
            12,
            PALETTE.textMuted
          )
        ]
      ),
      progressBar(h, 220, mem.percent, mem.tone, {
        marginTop: '3px',
        height: '6px',
        borderRadius: '3px'
      }),
      h(
        'div',
        {
          style: {
            width: '220px',
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '7px'
          }
        },
        [
          txt(h, '磁盘', 12, PALETTE.textSecondary),
          txt(h, '余 ' + disk.freeGb + ' / ' + disk.totalGb + 'G', 12, PALETTE.textMuted)
        ]
      ),
      progressBar(h, 220, disk.percent, disk.tone, {
        marginTop: '3px',
        height: '6px',
        borderRadius: '3px'
      }),
      h(
        'div',
        {
          style: {
            width: '220px',
            flexDirection: 'row',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: '7px'
          }
        },
        [
          txt(h, '负载', 12, PALETTE.textSecondary),
          txt(h, loadText, 12, PALETTE.textMuted)
        ]
      ),
      hDivider(h, 220, 6),
      txt(
        h,
        '当前 ' +
          sys.activeSlot +
          (activeConfirmed ? ' 已固化' : ' 试启动') +
          ' · 备槽 ' +
          sys.inactiveSlot +
          ' ' +
          standbyLabel,
        12,
        activeConfirmed ? PALETTE.textSecondary : '#fde047'
      )
    ],
    { width: '244px', height: '200px', marginRight: '12px' }
  );

  const confirmingReboot = vm.confirmKey === 'reboot';
  const card3 = card(
    h,
    [
      h(
        'div',
        {
          style: {
            width: '220px',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between'
          }
        },
        [
          txt(h, '系统服务速览', 14, PALETTE.textMuted),
          txt(
            h,
            truncateVisual(primaryIp, 16),
            12,
            sys.wifiIps && sys.wifiIps.length ? '#38bdf8' : PALETTE.textDim
          )
        ]
      ),
      tileRow(tiles.slice(0, 2), 8),
      tileRow(tiles.slice(2, 4), 6),
      h(
        'div',
        { style: { flexDirection: 'row', alignItems: 'center', marginTop: '11px' } },
        confirmingReboot
          ? [
              btn(h, '确认重启设备', () => vm.executeReboot(), {
                variant: 'danger',
                width: 142,
                height: 34,
                marginRight: 6,
                fontSize: 13,
                disabled: vm.busy
              }),
              btn(h, '取消', () => vm.setConfirm(''), {
                variant: 'secondary',
                width: 72,
                height: 34,
                fontSize: 13
              })
            ]
          : [
              btn(h, '安全重启词典笔', () => vm.setConfirm('reboot'), {
                variant: 'secondary',
                width: 220,
                height: 34,
                fontSize: 13,
                disabled: vm.busy
              })
            ]
      )
    ],
    { width: '244px', height: '200px' }
  );

  return h('div', { style: { flexDirection: 'row', width: '756px', height: '200px' } }, [
    card1,
    card2,
    card3
  ]);
}

function renderServiceRow(h, vm, service) {
  const state = describeServiceState(service.state);
  const facts = [
    service.detail,
    service.pid ? 'PID ' + service.pid : '',
    typeof service.uptimeSec === 'number' ? '已运行 ' + formatUptime(service.uptimeSec) : ''
  ].filter(Boolean);
  const hint = service.lastError || facts.join(' · ') || service.description;

  return h(
    'div',
    {
      key: 'service-' + service.id,
      style: {
        width: '744px',
        height: '60px',
        marginBottom: '7px',
        borderRadius: '7px',
        backgroundColor: PALETTE.bgCard,
        borderWidth: '1px',
        borderColor: PALETTE.border,
        paddingLeft: '12px',
        paddingRight: '10px',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexShrink: 0
      }
    },
    [
      h('div', { style: { width: '464px', flexDirection: 'column' } }, [
        h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
          txt(h, truncateVisual(service.name, 28), 16, PALETTE.textPrimary, {
            marginRight: '9px'
          }),
          badge(h, state.label, state.tone)
        ]),
        txt(
          h,
          truncateVisual(hint, 68),
          12,
          service.lastError ? '#fda4af' : PALETTE.textMuted,
          { marginTop: '4px' }
        )
      ]),
      h(
        'div',
        {
          style: {
            width: '246px',
            flexDirection: 'row',
            justifyContent: 'flex-end',
            alignItems: 'center'
          }
        },
        [
          btn(
            h,
            service.enabled ? '自启：开' : '自启：关',
            () => vm.runServiceAction(service, service.enabled ? 'disable' : 'enable'),
            {
              variant: service.enabled ? 'primary' : 'secondary',
              width: 86,
              height: 34,
              marginRight: 8,
              fontSize: 13,
              disabled: vm.busy
            }
          ),
          btn(
            h,
            service.active ? '停止' : '启动',
            () => vm.runServiceAction(service, service.active ? 'stop' : 'start'),
            {
              variant: service.active ? 'secondary' : 'emerald',
              width: 68,
              height: 34,
              marginRight: 8,
              fontSize: 13,
              disabled: vm.busy
            }
          ),
          btn(h, '重启', () => vm.runServiceAction(service, 'restart'), {
            variant: 'ghost',
            width: 68,
            height: 34,
            fontSize: 13,
            disabled: vm.busy || !service.active
          })
        ]
      )
    ]
  );
}

function renderPausedNotice(h, vm) {
  const canResume = vm.customPaused === 'bootGuard';
  return h(
    'div',
    {
      key: 'services-paused',
      style: {
        width: '744px',
        height: '46px',
        marginBottom: '7px',
        borderRadius: '7px',
        backgroundColor: '#33250b',
        borderWidth: '1px',
        borderColor: '#854d0e',
        paddingLeft: '12px',
        paddingRight: '10px',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexShrink: 0
      }
    },
    [
      txt(
        h,
        canResume
          ? '连续 3 次开机不稳定，自定义服务已暂停。先关掉有问题的自启，再恢复'
          : '正在运行只读保底版 Agent，自定义服务不会启动',
        14,
        '#fde047'
      ),
      canResume
        ? btn(h, '恢复', () => vm.resumeCustomServices(), {
            variant: 'amber',
            width: 68,
            height: 32,
            fontSize: 13,
            disabled: vm.busy
          })
        : txt(h, '', 12)
    ]
  );
}

export function renderServicesTab(h, vm) {
  const services = Array.isArray(vm.services) ? vm.services : [];
  return h(
    'scroller',
    {
      key: 'services-scroller',
      attrs: { 'scroll-direction': 'vertical', 'show-scrollbar': true },
      style: { width: '756px', height: '200px' }
    },
    (vm.customPaused ? [renderPausedNotice(h, vm)] : []).concat(
      services.map((service) => renderServiceRow(h, vm, service))
    )
  );
}
