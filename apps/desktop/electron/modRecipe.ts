export interface ModRecipe {
  recipeId: string;
  recipeRev: number;
  label: string;
  supportedStock: {
    hardwareModelDescription: string;
    minOsVersionInclusive: string;
    maxOsVersionExclusive: string;
    matchesHardwareModel: (hardwareModel: string) => boolean;
    requiredFiles: readonly string[];
    requiredExecutables: readonly string[];
  };
}

export interface ParsedYdopenRelease {
  schema: number;
  recipeId: string | null;
  recipeRev: number | null;
  osVersion: string | null;
  baseBackupId: string | null;
  bakedAgentVersion: string | null;
  builtAt: string | null;
}

export const CV1813_X8_GEN1_RECIPE: ModRecipe = {
  recipeId: 'cv1813-x8-gen1',
  recipeRev: 1,
  label: '有道词典笔 X8 (CV1813) 极简跳板配方',
  supportedStock: {
    hardwareModelDescription: 'Cvitek CV1813 / Youdao Y18 (X8)',
    minOsVersionInclusive: '4.60.0',
    maxOsVersionExclusive: '4.62.0',
    matchesHardwareModel(hardwareModel: string): boolean {
      const norm = hardwareModel.trim().toLowerCase();
      return (
        norm.includes('cv1813') &&
        (norm.includes('youdao') || norm.includes('y18') || norm.includes('ydpx8'))
      );
    },
    requiredFiles: ['/etc/shadow'],
    requiredExecutables: [
      '/etc/init.d/rcS',
      '/usr/sbin/sshd',
      '/usr/bin/ssh-keygen',
      '/usr/bin/update_engine',
      '/usr/bin/adbd',
    ],
  },
};

export function parseNumericVersionTuple(version: string): number[] | null {
  const trimmed = version.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('.');
  if (parts.length < 2 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) {
      return null;
    }
    nums.push(Number.parseInt(part, 10));
  }
  return nums;
}

export function compareVersionTuples(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) {
      return av < bv ? -1 : 1;
    }
  }
  return 0;
}

export function isOsVersionInRange(
  osVersion: string,
  minInclusive: string,
  maxExclusive: string,
): boolean {
  const cur = parseNumericVersionTuple(osVersion);
  const min = parseNumericVersionTuple(minInclusive);
  const max = parseNumericVersionTuple(maxExclusive);
  if (!cur || !min || !max) {
    return false;
  }
  return compareVersionTuples(cur, min) >= 0 && compareVersionTuples(cur, max) < 0;
}

export function assertStockCompatibleWithRecipe(
  recipe: ModRecipe,
  stock: { hardwareModel: string; osVersion: string },
): void {
  if (!recipe.supportedStock.matchesHardwareModel(stock.hardwareModel)) {
    throw new Error(
      `当前设备硬件型号（${stock.hardwareModel}）不在配方 ${recipe.recipeId} 支持范围内（期望 ${recipe.supportedStock.hardwareModelDescription}）`,
    );
  }
  if (
    !isOsVersionInRange(
      stock.osVersion,
      recipe.supportedStock.minOsVersionInclusive,
      recipe.supportedStock.maxOsVersionExclusive,
    )
  ) {
    throw new Error(
      `系统版本 OS ${stock.osVersion} 不在配方 ${recipe.recipeId} 已验证范围内（支持 [${recipe.supportedStock.minOsVersionInclusive}, ${recipe.supportedStock.maxOsVersionExclusive})）`,
    );
  }
}

/**
 * Generates a remote `sh` snippet verifying critical filesystem anchors inside `rootfsDir`
 * before applying `ModRecipe` patches.
 */
export function buildRootfsAnchorCheckScript(
  rootfsDir: string,
  recipe: ModRecipe,
  options?: { allowAlreadyHardened?: boolean },
): string {
  const allowHardened = Boolean(options?.allowAlreadyHardened);
  const lines: string[] = ['set -e', `R="${rootfsDir}"`];

  if (!allowHardened) {
    lines.push(
      'if [ -e "$R/etc/ydopen-release" ] || [ -e "$R/etc/init.d/S98ydopen-agent" ]; then',
      '  echo "ANCHOR_ERR: 母盘已包含 Ydopen 魔改标记，拒绝在非纯净母盘上二次派生" >&2',
      '  exit 1',
      'fi',
    );
  }

  for (const rel of recipe.supportedStock.requiredFiles) {
    lines.push(
      `if [ ! -f "$R${rel}" ]; then echo "ANCHOR_ERR: 缺少关键系统文件 ${rel}" >&2; exit 1; fi`,
    );
  }
  for (const rel of recipe.supportedStock.requiredExecutables) {
    lines.push(
      `if [ ! -x "$R${rel}" ]; then echo "ANCHOR_ERR: 缺少关键可执行锚点 ${rel}" >&2; exit 1; fi`,
    );
  }

  if (allowHardened) {
    lines.push(
      'if [ ! -x "$R/usr/bin/runOtaMgr" ] && [ ! -f "$R/usr/bin/runOtaMgr.orig" ]; then',
      '  echo "ANCHOR_ERR: 缺少 /usr/bin/runOtaMgr 锚点" >&2',
      '  exit 1',
      'fi',
    );
  } else {
    lines.push(
      'if [ ! -x "$R/usr/bin/runOtaMgr" ]; then',
      '  echo "ANCHOR_ERR: 母盘缺少原厂 /usr/bin/runOtaMgr 锚点" >&2',
      '  exit 1',
      'fi',
    );
  }

  return lines.join('\n');
}

/**
 * Parses `/etc/ydopen-release` (`key=value` lines).
 * Ignores comments and unknown keys, and tolerates legacy `schema=1` slots.
 */
export function parseYdopenRelease(content: string): ParsedYdopenRelease {
  const result: ParsedYdopenRelease = {
    schema: 1,
    recipeId: null,
    recipeRev: null,
    osVersion: null,
    baseBackupId: null,
    bakedAgentVersion: null,
    builtAt: null,
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = line.slice(0, eqIdx).trim();
    const val = line.slice(eqIdx + 1).trim();
    switch (key) {
      case 'schema': {
        const n = Number.parseInt(val, 10);
        if (Number.isFinite(n) && n > 0) result.schema = n;
        break;
      }
      case 'recipe_id':
        result.recipeId = val || null;
        break;
      case 'recipe_rev': {
        const rev = Number.parseInt(val, 10);
        result.recipeRev = Number.isFinite(rev) && rev > 0 ? rev : null;
        break;
      }
      case 'os_version':
        result.osVersion = val || null;
        break;
      case 'base_backup_id':
        result.baseBackupId = val && val !== 'none' ? val : null;
        break;
      case 'baked_agent_version':
        result.bakedAgentVersion = val || null;
        break;
      case 'built_at':
        result.builtAt = val || null;
        break;
      default:
        break;
    }
  }

  return result;
}
