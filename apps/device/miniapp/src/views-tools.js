/* On-device App Launcher & Whitelist Guard tab + Device Logs tail viewer tab. */
import {
  formatBytesCompact,
  parseLogTailLines,
  sortAndFilterApps,
  truncateVisual
} from './format.js';
import { PALETTE, badge, btn, txt } from './ui.js';

export function renderAppsTab(h, vm) {
  const allApps = Array.isArray(vm.apps) ? vm.apps : [];
  const userApps = sortAndFilterApps(allApps, 'user');
  const visibleApps = vm.appsFilter === 'all' ? sortAndFilterApps(allApps, 'all') : userApps;
  const guard = (vm.services || []).filter((service) => service.id === 'app-guard')[0];
  const guardOn = Boolean(guard && guard.state === 'running');

  const toolbar = h(
    'div',
    {
      style: {
        width: '756px',
        height: '36px',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between'
      }
    },
    [
      h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, [
        btn(
          h,
          '自制与可卸 (' + userApps.length + ')',
          () => vm.setAppsFilter('user'),
          {
            variant: vm.appsFilter === 'user' ? 'primary' : 'secondary',
            width: 144,
            height: 32,
            marginRight: 8,
            fontSize: 13
          }
        ),
        btn(
          h,
          '全部应用 (' + allApps.length + ')',
          () => vm.setAppsFilter('all'),
          {
            variant: vm.appsFilter === 'all' ? 'primary' : 'secondary',
            width: 132,
            height: 32,
            fontSize: 13
          }
        )
      ]),
      guard
        ? btn(
            h,
            '防清退：' + (guardOn ? '生效中 ›' : '未生效 ›'),
            () => vm.selectTab('系统服务'),
            {
              variant: guardOn ? 'emerald' : 'amber',
              width: 146,
              height: 30,
              fontSize: 13
            }
          )
        : txt(h, '已装应用列表', 13, PALETTE.textDim)
    ]
  );

  const rowNodes =
    visibleApps.length === 0
      ? [
          h(
            'div',
            {
              style: {
                width: '744px',
                height: '140px',
                borderRadius: '8px',
                backgroundColor: PALETTE.bgCard,
                borderWidth: '1px',
                borderColor: PALETTE.border,
                justifyContent: 'center',
                alignItems: 'center',
                flexShrink: 0
              }
            },
            [
              txt(
                h,
                vm.busy ? '正在扫描已安装的 Falcon 小程序…' : '当前分类下暂无应用',
                15,
                PALETTE.textMuted
              )
            ]
          )
        ]
      : visibleApps.map((app) => {
          const confirmUninstallKey = 'uninstall:' + app.appId;
          const isConfirming = vm.confirmKey === confirmUninstallKey;

          let actionNodes;
          if (app.kind === 'companion') {
            actionNodes = [badge(h, '当前前台应用', 'emerald')];
          } else if (isConfirming) {
            actionNodes = [
              btn(h, '确认卸载', () => vm.uninstallApp(app), {
                variant: 'danger',
                width: 90,
                height: 28,
                marginRight: 6,
                fontSize: 13,
                disabled: vm.busy
              }),
              btn(h, '取消', () => vm.setConfirm(''), {
                variant: 'secondary',
                width: 58,
                height: 28,
                fontSize: 13
              })
            ];
          } else {
            actionNodes = [
              btn(h, '亮屏启动', () => vm.launchApp(app), {
                variant: 'primary',
                width: 84,
                height: 28,
                marginRight: app.supportUninstall ? 6 : 0,
                fontSize: 13,
                disabled: vm.busy
              })
            ];
            if (app.supportUninstall) {
              actionNodes.push(
                btn(h, '卸载', () => vm.setConfirm(confirmUninstallKey), {
                  variant: 'ghost',
                  width: 58,
                  height: 28,
                  fontSize: 13,
                  disabled: vm.busy
                })
              );
            }
          }

          return h(
            'div',
            {
              key: 'app-' + app.appId,
              style: {
                width: '744px',
                height: '44px',
                marginBottom: '6px',
                borderRadius: '7px',
                backgroundColor: PALETTE.bgCard,
                borderWidth: '1px',
                borderColor: app.kind === 'custom' ? '#1e3a5f' : PALETTE.border,
                paddingLeft: '10px',
                paddingRight: '10px',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexShrink: 0
              }
            },
            [
              h(
                'div',
                {
                  style: {
                    width: '500px',
                    flexDirection: 'row',
                    alignItems: 'center'
                  }
                },
                [
                  badge(h, app.badge, app.tone, { marginRight: '9px' }),
                  txt(h, truncateVisual(app.appName, 20), 16, PALETTE.textPrimary, {
                    marginRight: '10px'
                  }),
                  txt(
                    h,
                    'v' + truncateVisual(app.version, 10) + ' · ' + truncateVisual(app.appId, 20),
                    13,
                    PALETTE.textDim
                  )
                ]
              ),
              h(
                'div',
                {
                  style: {
                    width: '216px',
                    flexDirection: 'row',
                    justifyContent: 'flex-end',
                    alignItems: 'center'
                  }
                },
                actionNodes
              )
            ]
          );
        });

  return h('div', { style: { flexDirection: 'column', width: '756px', height: '200px' } }, [
    toolbar,
    h(
      'scroller',
      {
        key: 'apps-scroller-' + vm.appsFilter,
        attrs: { 'scroll-direction': 'vertical', 'show-scrollbar': true },
        style: {
          width: '756px',
          height: '156px',
          marginTop: '8px'
        }
      },
      rowNodes
    )
  ]);
}

const LOG_SOURCES = [
  { key: 'agent', label: 'Agent', width: 66, canClear: true },
  { key: 'sshd', label: 'OpenSSH', width: 84, canClear: true },
  { key: 'miniapp', label: '宿主日志', width: 82, canClear: false },
  { key: 'ota', label: 'OTA', width: 58, canClear: false }
];

const LOG_LEVEL_COLOR = {
  error: '#fda4af',
  warn: '#fde047',
  info: '#cbd5e1',
  dim: '#8b9bb4'
};

export function renderLogsTab(h, vm) {
  const activeSrc =
    LOG_SOURCES.find((item) => item.key === vm.logSource) || LOG_SOURCES[0];
  const logData = vm.logData;
  const newestFirst = Boolean(vm.logNewestFirst);
  const lines = logData ? parseLogTailLines(logData.content, 48, 90, newestFirst) : [];

  let metaLabel = '等待读取日志…';
  if (logData) {
    const fileName = logData.selectedFile || activeSrc.key + '.log';
    if (!logData.exists) {
      metaLabel = fileName + ' (未生成)';
    } else {
      metaLabel =
        truncateVisual(fileName, 18) +
        ' · ' +
        formatBytesCompact(logData.totalBytes);
    }
  }

  const clearConfirmKey = 'clearlog:' + activeSrc.key;
  const confirmingClear = vm.confirmKey === clearConfirmKey;

  const orderBtn = btn(
    h,
    newestFirst ? '最新↑' : '时间↓',
    () => vm.toggleLogOrder(),
    {
      variant: 'secondary',
      width: 62,
      height: 30,
      marginRight: 6,
      fontSize: 13
    }
  );

  let rightActions;
  if (activeSrc.canClear) {
    rightActions = confirmingClear
      ? [
          btn(h, '确认清空', () => vm.clearCurrentLog(), {
            variant: 'danger',
            width: 84,
            height: 30,
            marginRight: 6,
            fontSize: 13,
            disabled: vm.busy
          }),
          btn(h, '取消', () => vm.setConfirm(''), {
            variant: 'secondary',
            width: 56,
            height: 30,
            fontSize: 13
          })
        ]
      : [
          orderBtn,
          btn(h, '清空', () => vm.setConfirm(clearConfirmKey), {
            variant: 'ghost',
            width: 58,
            height: 30,
            marginRight: 6,
            fontSize: 13,
            disabled: vm.busy || !logData || !logData.totalBytes
          }),
          btn(h, '刷新', () => vm.loadLogs(activeSrc.key), {
            variant: 'secondary',
            width: 60,
            height: 30,
            fontSize: 13,
            disabled: vm.busy
          })
        ];
  } else {
    rightActions = [
      orderBtn,
      badge(h, '只读', 'slate', { marginRight: '6px' }),
      btn(h, '刷新', () => vm.loadLogs(activeSrc.key), {
        variant: 'secondary',
        width: 60,
        height: 30,
        fontSize: 13,
        disabled: vm.busy
      })
    ];
  }

  const toolbar = h(
    'div',
    {
      style: {
        width: '756px',
        height: '34px',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between'
      }
    },
    [
      h(
        'div',
        { style: { flexDirection: 'row', alignItems: 'center' } },
        LOG_SOURCES.map((item, idx) =>
          btn(h, item.label, () => vm.selectLogSource(item.key), {
            variant: vm.logSource === item.key ? 'primary' : 'secondary',
            width: item.width,
            height: 30,
            marginRight: idx < LOG_SOURCES.length - 1 ? 6 : 10,
            fontSize: 13
          })
        ).concat([txt(h, metaLabel, 12, PALETTE.textMuted)])
      ),
      h('div', { style: { flexDirection: 'row', alignItems: 'center' } }, rightActions)
    ]
  );

  const lineNodes =
    lines.length === 0
      ? [
          h(
            'div',
            {
              style: {
                width: '728px',
                height: '136px',
                justifyContent: 'center',
                alignItems: 'center',
                flexShrink: 0
              }
            },
            [
              txt(
                h,
                vm.busy
                  ? '正在读取设备日志尾部…'
                  : logData && !logData.exists
                    ? '该日志文件尚未产生记录'
                    : '当前日志内容为空',
                14,
                PALETTE.textDim
              )
            ]
          )
        ]
      : lines.map((entry) =>
          h(
            'div',
            {
              key: 'logline-' + entry.id,
              style: {
                width: '728px',
                height: '20px',
                justifyContent: 'center',
                flexShrink: 0
              }
            },
            [txt(h, entry.text, 13, LOG_LEVEL_COLOR[entry.level] || PALETTE.textSecondary)]
          )
        );

  return h('div', { style: { flexDirection: 'column', width: '756px', height: '200px' } }, [
    toolbar,
    h(
      'scroller',
      {
        key: 'logs-scroller-' + vm.logSource,
        attrs: { 'scroll-direction': 'vertical', 'show-scrollbar': true },
        style: {
          width: '756px',
          height: '158px',
          marginTop: '8px',
          borderRadius: '7px',
          backgroundColor: '#0a0d14',
          borderWidth: '1px',
          borderColor: '#1d2536',
          paddingTop: '6px',
          paddingBottom: '6px',
          paddingLeft: '10px',
          paddingRight: '8px'
        }
      },
      lineNodes
    )
  ]);
}
