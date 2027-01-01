/* Pure formatting, slot-confirmation, app-classification & log-parsing helpers (QuickJS + Vitest). */
export const YDOPEN_COMPANION_APP_ID = '8009000000000002';

export function formatUptime(rawSeconds) {
  const sec = Math.max(0, Math.floor(Number(rawSeconds) || 0));
  if (sec < 60) return sec + 's';
  const mins = Math.floor(sec / 60);
  if (mins < 60) return mins + 'm ' + (sec % 60) + 's';
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + 'h ' + (mins % 60) + 'm';
  const days = Math.floor(hours / 24);
  return days + 'd ' + (hours % 24) + 'h';
}

export function formatMbFromKb(kb) {
  const n = Number(kb) || 0;
  if (n <= 0) return '—';
  return Math.round(n / 1024) + ' MB';
}

export function formatGb(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '—';
  return (n / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
}

export function formatBytesCompact(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

export function calcCpuStats(cpu) {
  const cores = Math.max(1, Math.round(Number(cpu && cpu.cores) || 0));
  const rawPct = cpu && cpu.usagePercent;
  if (typeof rawPct !== 'number' || !Number.isFinite(rawPct)) {
    return { percent: 0, text: '—', cores, hasValue: false, tone: 'slate' };
  }
  const percent = Math.min(100, Math.max(0, Math.round(rawPct)));
  const tone = percent >= 90 ? 'rose' : percent >= 75 ? 'amber' : 'sky';
  return {
    percent,
    text: percent + '% (' + cores + '核)',
    cores,
    hasValue: true,
    tone
  };
}

export function formatLoadAvg(loadAvg) {
  if (!loadAvg || typeof loadAvg.one !== 'number' || !Number.isFinite(loadAvg.one)) {
    return '—';
  }
  const one = loadAvg.one.toFixed(2);
  const five =
    typeof loadAvg.five === 'number' && Number.isFinite(loadAvg.five)
      ? loadAvg.five.toFixed(2)
      : '—';
  const fifteen =
    typeof loadAvg.fifteen === 'number' && Number.isFinite(loadAvg.fifteen)
      ? loadAvg.fifteen.toFixed(2)
      : '—';
  return one + ' · ' + five + ' · ' + fifteen;
}

export function calcMemoryStats(memory) {
  const totalKb = Math.max(0, Number(memory && memory.totalKb) || 0);
  const availKb = Math.min(totalKb, Math.max(0, Number(memory && memory.availableKb) || 0));
  if (totalKb <= 0) {
    return { totalMb: 0, usedMb: 0, availMb: 0, percent: 0, tone: 'slate' };
  }
  const usedKb = Math.max(0, totalKb - availKb);
  const percent = Math.min(100, Math.max(0, Math.round((usedKb / totalKb) * 100)));
  const tone = percent >= 85 ? 'rose' : percent >= 68 ? 'amber' : 'emerald';
  return {
    totalMb: Math.round(totalKb / 1024),
    usedMb: Math.round(usedKb / 1024),
    availMb: Math.round(availKb / 1024),
    percent,
    tone
  };
}

export function calcDiskStats(disk) {
  const totalBytes = Math.max(0, Number(disk && disk.totalBytes) || 0);
  const freeBytes = Math.min(totalBytes, Math.max(0, Number(disk && disk.freeBytes) || 0));
  if (totalBytes <= 0) {
    return { totalGb: '0.0', freeGb: '0.0', usedGb: '0.0', percent: 0, tone: 'slate' };
  }
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const percent = Math.min(100, Math.max(0, Math.round((usedBytes / totalBytes) * 100)));
  const tone = percent >= 90 ? 'rose' : percent >= 75 ? 'amber' : 'sky';
  const giB = 1024 * 1024 * 1024;
  return {
    totalGb: (totalBytes / giB).toFixed(1),
    freeGb: (freeBytes / giB).toFixed(1),
    usedGb: (usedBytes / giB).toFixed(1),
    percent,
    tone
  };
}

/**
 * Truncates mixed CJK + ASCII text by visual width units (ASCII = 1, CJK/wide = 2)
 * so text nodes inside fixed-width Falcon flex cards never wrap or clip unexpectedly.
 */
export function truncateVisual(input, maxUnits) {
  const str = String(input == null ? '' : input);
  const limit = Math.max(4, Number(maxUnits) || 20);
  let units = 0;
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    const w = code > 0x7f ? 2 : 1;
    if (units + w > limit) {
      return out + '…';
    }
    out += str.charAt(i);
    units += w;
  }
  return str;
}

/**
 * Matches `isAbActiveSlotConfirmed` in `apps/desktop/shared/ipc.ts` for Youdao X8 `rkbootloader.cpp`:
 * `update_engine --misc=now` writes `priority=15, tries_remaining=3, successful_boot=0, last_boot=<0|1>`.
 */
export function isSlotConfirmed(slotSuffix, abState) {
  if (!abState || !abState.crcValid) {
    return false;
  }
  const idx = slotSuffix === '_a' ? 0 : slotSuffix === '_b' ? 1 : -1;
  if (idx < 0) return false;
  const entry = idx === 0 ? abState.slotA : abState.slotB;
  const other = idx === 0 ? abState.slotB : abState.slotA;
  if (!entry || !other) return false;
  if (entry.priority <= 0 || entry.priority < other.priority) {
    return false;
  }
  if (entry.successfulBoot === 1) {
    return true;
  }
  return entry.triesRemaining >= 3 && abState.lastBoot === idx;
}

/**
 * Distinguishes Ydopen companion, third-party/homemade custom packages, stock Youdao downloadable
 * packages (`8001...` / `8080...` with `supportUninstall: true`), and protected stock system apps.
 */
export function classifyInstalledApp(app) {
  const appId = String((app && app.appId) || '');
  if (appId === YDOPEN_COMPANION_APP_ID) {
    return { kind: 'companion', badge: '当前面板', tone: 'emerald', rank: 1 };
  }
  const isSystem = Boolean(app && app.isSystemApp);
  if (isSystem) {
    return { kind: 'system', badge: '系统预置', tone: 'slate', rank: 3 };
  }
  const looksOfficialPrefix = /^80(01|80)\d{10,}$/.test(appId);
  if (!looksOfficialPrefix) {
    return { kind: 'custom', badge: '自制应用', tone: 'sky', rank: 0 };
  }
  return { kind: 'official-ext', badge: '官方扩展', tone: 'amber', rank: 2 };
}

export function sortAndFilterApps(apps, filterMode) {
  const list = Array.isArray(apps) ? apps.slice() : [];
  const decorated = list.map((app) => {
    const meta = classifyInstalledApp(app);
    return {
      appId: String(app.appId || ''),
      appName: String(app.appName || 'Unknown'),
      version: String(app.version || '0.0.0'),
      supportUninstall: Boolean(app.supportUninstall),
      isSystemApp: Boolean(app.isSystemApp),
      kind: meta.kind,
      badge: meta.badge,
      tone: meta.tone,
      rank: meta.rank
    };
  });

  decorated.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return a.appId.localeCompare(b.appId);
  });

  if (filterMode === 'user') {
    return decorated.filter((item) => !item.isSystemApp);
  }
  return decorated;
}

export function deriveServiceSummary(ssh, usb, appGuard) {
  const sshEnabled = Boolean(
    ssh && (ssh.enabled !== undefined ? ssh.enabled : ssh.autostart)
  );
  const sshActive = Boolean(
    ssh && (ssh.active !== undefined ? ssh.active : ssh.running)
  );
  const sshRunning = Boolean(ssh && ssh.running);

  const adbEnabled = Boolean(
    usb && (usb.adbEnabled !== undefined ? usb.adbEnabled : usb.adbAutostart)
  );
  const adbActive = Boolean(
    usb &&
      (usb.adbActive !== undefined
        ? usb.adbActive
        : usb.adbRunning || usb.adbEnabledInConfig)
  );
  const adbRunning = Boolean(usb && usb.adbRunning);
  const usbAttached = Boolean(
    usb && (usb.usbAttached !== undefined ? usb.usbAttached : usb.adbRunning)
  );
  const adbKeysCount = usb && typeof usb.adbKeysCount === 'number' ? usb.adbKeysCount : 0;

  const guardEnabled = appGuard ? Boolean(appGuard.enabled) : false;
  const guardActive = appGuard ? Boolean(appGuard.active) : false;

  return {
    ssh: {
      enabled: sshEnabled,
      active: sshActive,
      running: sshRunning,
      pid: ssh && ssh.pid ? ssh.pid : null,
      port: (ssh && ssh.port) || 22,
      shortLabel: sshRunning ? '运行中' : sshActive ? '拉起中' : '已停止',
      tone: sshRunning ? 'emerald' : sshActive ? 'amber' : 'slate'
    },
    adb: {
      enabled: adbEnabled,
      active: adbActive,
      running: adbRunning,
      usbAttached,
      adbKeysCount,
      shortLabel: !adbActive ? '已停止' : adbRunning ? '已连线' : !usbAttached ? '待插线' : '对账中',
      tone: !adbActive ? 'slate' : adbRunning ? 'emerald' : 'sky'
    },
    guard: {
      supported: Boolean(appGuard),
      enabled: guardEnabled,
      active: guardActive,
      flagPresent: Boolean(appGuard && appGuard.flagPresent),
      shortLabel: !appGuard ? '未知' : guardActive ? '保护中' : '已关闭',
      tone: !appGuard ? 'slate' : guardActive ? 'emerald' : 'amber'
    }
  };
}

export function classifyLogLineLevel(line) {
  const s = String(line || '');
  if (/\b(ERROR|FATAL|PANIC|FAIL|FAILED)\b/i.test(s) || s.indexOf('失败') !== -1) {
    return 'error';
  }
  if (/\b(WARN|WARNING)\b/i.test(s)) {
    return 'warn';
  }
  if (/\b(INFO)\b/.test(s) || s.indexOf('[Ydopen]') !== -1) {
    return 'info';
  }
  return 'dim';
}

export function parseLogTailLines(rawContent, maxLines = 48, maxLineUnits = 92, newestFirst = false) {
  const text = String(rawContent || '').replace(/\r\n/g, '\n');
  if (!text.trim()) {
    return [];
  }
  const rawLines = text.split('\n');
  while (rawLines.length > 0 && !rawLines[rawLines.length - 1].trim()) {
    rawLines.pop();
  }
  const tail = rawLines.slice(-Math.max(1, maxLines));
  if (newestFirst) {
    tail.reverse();
  }
  return tail.map((raw, idx) => {
    const cleaned = raw.replace(/\t/g, '  ');
    const level = classifyLogLineLevel(cleaned);
    return {
      id: idx,
      level,
      text: truncateVisual(cleaned, maxLineUnits)
    };
  });
}
