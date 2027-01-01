/* Core system tabs: Offline diagnostic, Overview & Power, and Unified System Services. */
import {
  calcCpuStats,
  calcDiskStats,
  calcMemoryStats,
  deriveServiceSummary,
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
      on: { click: onClick },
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
        txt(h, title, 13, PALETTE.textPrimary)
      ]),
      txt(h, stateText, 12, PALETTE.textMuted, { marginTop: '2px' })
    ]
  );
}

export function renderOverviewTab(h, vm) {
  const sys = vm.sys;
  const health = vm.health || {};
  const svc = deriveServiceSummary(vm.ssh, vm.usb, vm.appGuard);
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
      h('div', { style: { flexDirection: 'row', marginTop: '8px' } }, [
        serviceTile(h, 'OpenSSH', svc.ssh.shortLabel, svc.ssh.tone, () =>
          vm.openServiceUnit('ssh')
        ),
        serviceTile(
          h,
          'USB ADB',
          svc.adb.shortLabel,
          svc.adb.tone,
          () => vm.openServiceUnit('usb'),
          true
        )
      ]),
      h('div', { style: { flexDirection: 'row', marginTop: '6px' } }, [
        serviceTile(
          h,
          'ADB 公钥',
          svc.adb.adbKeysCount + ' 把',
          svc.adb.adbKeysCount > 0 ? 'emerald' : 'amber',
          () => vm.openServiceUnit('usb')
        ),
        serviceTile(
          h,
          '防清退',
          svc.guard.shortLabel,
          svc.guard.tone,
          () => vm.openServiceUnit('guard'),
          true
        )
      ]),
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

function renderServiceSubTabButton(h, selected, label, statusText, tone, width, marginRight, onClick) {
  return h(
    'div',
    {
      on: { click: onClick },
      style: {
        width: width + 'px',
        height: '32px',
        marginRight: marginRight + 'px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderColor: selected ? PALETTE.borderActive : '#1c2436',
        backgroundColor: selected ? PALETTE.bgTabActive : PALETTE.bgCard,
        paddingLeft: '9px',
        paddingRight: '8px',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        flexShrink: 0
      }
    },
    [
      h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
        dot(h, tone, 6, 6),
        txt(h, label, 13, selected ? '#ffffff' : PALETTE.textSecondary)
      ]),
      txt(h, statusText, 12, selected ? '#7dd3fc' : PALETTE.textDim)
    ]
  );
}

function renderSshUnitPanel(h, vm, svc) {
  const ssh = vm.ssh || {};
  const sshSvc = svc.ssh;
  const ips =
    ssh.wifiIps && ssh.wifiIps.length ? ssh.wifiIps : (vm.sys && vm.sys.wifiIps) || [];
  const cmdText = ips.length
    ? 'ssh root@' + ips[0] + (sshSvc.port !== 22 ? ' -p ' + sshSvc.port : '')
    : '请先在系统设置连接 Wi-Fi 以获取局域网 IPv4';
  const keys = Array.isArray(vm.sshKeys) ? vm.sshKeys : [];

  const leftCard = card(
    h,
    [
      h(
        'div',
        {
          style: {
            width: '428px',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between'
          }
        },
        [
          txt(h, 'OpenSSH 无线终端', 17, PALETTE.textPrimary),
          h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
            badge(
              h,
              sshSvc.running
                ? '运行中 PID ' + sshSvc.pid
                : sshSvc.active
                  ? '守护拉起中'
                  : '已停止',
              sshSvc.tone,
              { marginRight: '6px' }
            ),
            badge(h, sshSvc.enabled ? '自启:开' : '自启:关', sshSvc.enabled ? 'sky' : 'slate')
          ])
        ]
      ),
      h(
        'div',
        {
          style: {
            width: '428px',
            height: '44px',
            marginTop: '7px',
            borderRadius: '6px',
            backgroundColor: PALETTE.bgCardInset,
            borderWidth: '1px',
            borderColor: '#1e273a',
            paddingLeft: '11px',
            paddingRight: '11px',
            justifyContent: 'center'
          }
        },
        [
          txt(
            h,
            '局域网命令（端口 ' + sshSvc.port + '）：' + truncateVisual(cmdText, 30),
            13,
            ips.length ? '#38bdf8' : PALETTE.textMuted
          )
        ]
      ),
      txt(
        h,
        '开启系统服务后，Agent 每 2 秒巡检守护，防原厂开关误杀 sshd。',
        12,
        PALETTE.textDim,
        { marginTop: '6px' }
      ),
      h(
        'div',
        { style: { flexDirection: 'row', alignItems: 'center', marginTop: '8px' } },
        [
          btn(
            h,
            sshSvc.active ? '停止当前服务' : '立即启动服务',
            () => vm.runSshAction(sshSvc.active ? 'action=stop' : 'action=start'),
            {
              variant: sshSvc.active ? 'secondary' : 'emerald',
              width: 156,
              height: 34,
              marginRight: 10,
              fontSize: 13,
              disabled: vm.busy
            }
          ),
          btn(
            h,
            sshSvc.enabled ? '开机自启守护：开' : '开机自启守护：关',
            () => vm.runSshAction(sshSvc.enabled ? 'action=disable' : 'action=enable'),
            {
              variant: sshSvc.enabled ? 'primary' : 'secondary',
              width: 194,
              height: 34,
              fontSize: 13,
              disabled: vm.busy
            }
          )
        ]
      )
    ],
    { width: '452px', height: '160px', marginRight: '12px' }
  );

  const keyPreviewNodes =
    keys.length === 0
      ? [
          txt(h, '当前尚未写入免密公钥', 13, PALETTE.textSecondary, { marginTop: '12px' }),
          txt(
            h,
            '可在电脑端「系统服务」模块一键扫描导入本机 ~/.ssh/*.pub 公钥。',
            12,
            PALETTE.textMuted,
            { marginTop: '7px' }
          )
        ]
      : keys.slice(0, 2).map((k, idx) =>
          h(
            'div',
            {
              key: 'sshkey-' + idx,
              style: {
                width: '268px',
                height: '46px',
                marginTop: idx === 0 ? '8px' : '6px',
                borderRadius: '6px',
                backgroundColor: PALETTE.bgCardInset,
                borderWidth: '1px',
                borderColor: '#1d2536',
                paddingLeft: '10px',
                paddingRight: '10px',
                justifyContent: 'center'
              }
            },
            [
              txt(
                h,
                truncateVisual(k.comment || k.keyPreview || '未命名公钥', 28),
                13,
                PALETTE.textPrimary
              ),
              txt(
                h,
                truncateVisual((k.keyType || 'ssh') + ' · ' + (k.keyPreview || ''), 32),
                11,
                PALETTE.textDim,
                { marginTop: '2px' }
              )
            ]
          )
        );

  const rightCard = card(
    h,
    [
      h(
        'div',
        {
          style: {
            width: '268px',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between'
          }
        },
        [
          txt(h, '免密公钥', 16, PALETTE.textPrimary),
          badge(
            h,
            keys.length ? '已授权 ' + keys.length + ' 把' : '密码登录',
            keys.length ? 'emerald' : 'slate'
          )
        ]
      )
    ].concat(keyPreviewNodes),
    { width: '292px', height: '160px' }
  );

  return h('div', { style: { flexDirection: 'row', width: '756px', height: '160px' } }, [
    leftCard,
    rightCard
  ]);
}

function renderUsbUnitPanel(h, vm, svc) {
  const adb = svc.adb;
  return card(
    h,
    [
      h(
        'div',
        {
          style: {
            width: '732px',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between'
          }
        },
        [
          txt(h, 'USB ADB 调试通道 (ydopen-adbd)', 17, PALETTE.textPrimary),
          h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
            badge(h, adb.shortLabel, adb.tone, { marginRight: '6px' }),
            badge(h, 'RSA 公钥 ' + adb.adbKeysCount + ' 把', 'sky')
          ])
        ]
      ),
      h(
        'div',
        {
          style: {
            width: '732px',
            height: '48px',
            marginTop: '7px',
            borderRadius: '6px',
            backgroundColor: PALETTE.bgCardInset,
            borderWidth: '1px',
            borderColor: '#1e273a',
            paddingLeft: '11px',
            paddingRight: '11px',
            justifyContent: 'center'
          }
        },
        [
          txt(
            h,
            '连接：' + (adb.usbAttached ? '已插电脑数据线' : '当前未插 USB 主机') +
              ' · 自启：' + (adb.enabled ? '开机自动重配 mtp_adb' : '已关闭（开机仅 MTP）'),
            12,
            adb.usbAttached ? '#86efac' : PALETTE.textSecondary
          ),
          txt(
            h,
            '认证：仅放行已写入 adb_keys 的 RSA-2048 主机公钥（由内核 ConfigFS 切换，不干扰 sshd）',
            12,
            PALETTE.textMuted,
            { marginTop: '3px' }
          )
        ]
      ),
      h(
        'div',
        { style: { flexDirection: 'row', alignItems: 'center', marginTop: '10px' } },
        [
          btn(
            h,
            adb.active ? '停止 ADB' : '启动 ADB',
            () => vm.runUsbAction(adb.active ? 'action=adb_stop' : 'action=adb_start'),
            {
              variant: adb.active ? 'secondary' : 'emerald',
              width: 170,
              height: 36,
              marginRight: 12,
              fontSize: 13,
              disabled: vm.busy
            }
          ),
          btn(
            h,
            adb.enabled ? '开机自启：已开启' : '开机自启：已关闭',
            () =>
              vm.runUsbAction(
                adb.enabled ? 'action=adb_service_disable' : 'action=adb_service_enable'
              ),
            {
              variant: adb.enabled ? 'primary' : 'secondary',
              width: 210,
              height: 36,
              fontSize: 13,
              disabled: vm.busy
            }
          )
        ]
      )
    ],
    { width: '756px', height: '160px' }
  );
}

function renderGuardUnitPanel(h, vm, svc) {
  const guard = svc.guard;

  return card(
    h,
    [
      h(
        'div',
        {
          style: {
            width: '732px',
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between'
          }
        },
        [
          txt(h, '自制应用防清退保护 (appWhitelistGuard)', 17, PALETTE.textPrimary),
          h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
            badge(
              h,
              guard.active ? '保护生效中' : '已暂停',
              guard.tone,
              { marginRight: '6px' }
            ),
            badge(h, guard.enabled ? '自启:开' : '自启:关', guard.enabled ? 'sky' : 'slate')
          ])
        ]
      ),
      h(
        'div',
        {
          style: {
            width: '732px',
            height: '48px',
            marginTop: '7px',
            borderRadius: '6px',
            backgroundColor: PALETTE.bgCardInset,
            borderWidth: '1px',
            borderColor: '#1e273a',
            paddingLeft: '11px',
            paddingRight: '11px',
            justifyContent: 'center'
          }
        },
        [
          txt(
            h,
            '豁免标记：/userdata/.disable_app_whitelist_clean（' +
              (guard.flagPresent ? '磁盘文件已存在' : '当前未写入') +
              '）',
            12,
            guard.flagPresent ? '#86efac' : PALETTE.textSecondary
          ),
          txt(
            h,
            '拦截效果：阻止原厂桌面联网拉取云端白名单静默卸载自制 .amr 小程序',
            12,
            PALETTE.textMuted,
            { marginTop: '3px' }
          )
        ]
      ),
      txt(
        h,
        '开启系统服务后，Agent 开机及每 2 秒自动巡检对账该豁免标记文件。',
        12,
        PALETTE.textDim,
        { marginTop: '5px' }
      ),
      h(
        'div',
        { style: { flexDirection: 'row', alignItems: 'center', marginTop: '7px' } },
        [
          btn(
            h,
            guard.active ? '暂停当前保护' : '立即开启保护',
            () => vm.runAppGuardAction(guard.active ? 'action=stop' : 'action=start'),
            {
              variant: guard.active ? 'secondary' : 'emerald',
              width: 164,
              height: 34,
              marginRight: 10,
              fontSize: 13,
              disabled: vm.busy || !guard.supported
            }
          ),
          btn(
            h,
            guard.enabled ? '开机自启守护：开' : '开机自启守护：关',
            () => vm.runAppGuardAction(guard.enabled ? 'action=disable' : 'action=enable'),
            {
              variant: guard.enabled ? 'primary' : 'secondary',
              width: 196,
              height: 34,
              marginRight: 10,
              fontSize: 13,
              disabled: vm.busy || !guard.supported
            }
          ),
          btn(
            h,
            '查看已装应用 ›',
            () => vm.selectTab('应用管理'),
            {
              variant: 'ghost',
              width: 146,
              height: 34,
              fontSize: 13
            }
          )
        ]
      )
    ],
    { width: '756px', height: '160px' }
  );
}

export function renderServicesTab(h, vm) {
  const svc = deriveServiceSummary(vm.ssh, vm.usb, vm.appGuard);
  const unit = vm.serviceUnit || 'ssh';
  const usbTone =
    svc.adb.active && svc.adb.running
      ? 'emerald'
      : svc.adb.active
        ? 'sky'
        : 'slate';
  const usbShort =
    svc.adb.shortLabel + ' · ' + svc.adb.adbKeysCount + '钥';

  const subBar = h(
    'div',
    {
      style: {
        width: '756px',
        height: '32px',
        marginBottom: '8px',
        flexDirection: 'row',
        alignItems: 'center'
      }
    },
    [
      renderServiceSubTabButton(
        h,
        unit === 'ssh',
        'OpenSSH',
        svc.ssh.shortLabel,
        svc.ssh.tone,
        244,
        12,
        () => vm.setServiceUnit('ssh')
      ),
      renderServiceSubTabButton(
        h,
        unit === 'usb',
        'USB / ADB',
        usbShort,
        usbTone,
        244,
        12,
        () => vm.setServiceUnit('usb')
      ),
      renderServiceSubTabButton(
        h,
        unit === 'guard',
        '应用防清退',
        svc.guard.shortLabel,
        svc.guard.tone,
        244,
        0,
        () => vm.setServiceUnit('guard')
      )
    ]
  );

  let detailPanel;
  if (unit === 'usb') {
    detailPanel = renderUsbUnitPanel(h, vm, svc);
  } else if (unit === 'guard') {
    detailPanel = renderGuardUnitPanel(h, vm, svc);
  } else {
    detailPanel = renderSshUnitPanel(h, vm, svc);
  }

  return h('div', { style: { flexDirection: 'column', width: '756px', height: '200px' } }, [
    subBar,
    detailPanel
  ]);
}
