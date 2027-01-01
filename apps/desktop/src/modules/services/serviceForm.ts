import type { ServiceDefinition, ServiceRestartPolicy } from '../../../shared/ipc.js';

/** 编辑框里的原始文字；字段规则由 Agent 校验，这里只处理文字与定义之间的转换。 */
export interface ServiceForm {
  name: string;
  description: string;
  command: string;
  workingDirectory: string;
  environment: string;
  restart: ServiceRestartPolicy;
  stopTimeoutSec: string;
}

export const EMPTY_FORM: ServiceForm = {
  name: '',
  description: '',
  command: '',
  workingDirectory: '',
  environment: '',
  restart: 'on-failure',
  stopTimeoutSec: '10',
};

/** 按 shell 的引号规则拆成参数，但不做变量替换、通配符等任何展开。 */
export function parseCommand(text: string): string[] {
  const args: string[] = [];
  let current: string | null = null;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && (next === '"' || next === '\\')) {
        current += next;
        i += 1;
      } else {
        current += ch;
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current ??= '';
    } else if (/\s/.test(ch)) {
      if (current !== null) args.push(current);
      current = null;
    } else if (ch === '\\' && next !== undefined) {
      current = (current ?? '') + next;
      i += 1;
    } else {
      current = (current ?? '') + ch;
    }
  }
  if (quote) throw new Error(`命令里的引号 ${quote} 没有成对`);
  if (current !== null) args.push(current);
  return args;
}

export function formatCommand(args: string[]): string {
  return args
    .map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`))
    .join(' ');
}

const SHELL_OPERATORS = new Set(['|', '||', '&', '&&', ';', '>', '>>', '<', '2>&1']);

/** 单独出现的管道、重定向等符号会被原样传给程序，多半不是用户想要的。 */
export function usesShellSyntax(args: string[]): boolean {
  return args.some((arg) => SHELL_OPERATORS.has(arg));
}

export function parseEnvironment(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    const key = line.slice(0, at).trim();
    if (at < 0 || !key) throw new Error(`环境变量应写成 名称=值：${line.trim()}`);
    if (Object.hasOwn(env, key)) throw new Error(`环境变量 ${key} 重复`);
    env[key] = line.slice(at + 1);
  }
  return env;
}

export function toForm(definition: ServiceDefinition): ServiceForm {
  return {
    name: definition.name,
    description: definition.description,
    command: formatCommand(definition.exec),
    workingDirectory: definition.workingDirectory ?? '',
    environment: Object.entries(definition.environment)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n'),
    restart: definition.restart,
    stopTimeoutSec: String(definition.stopTimeoutSec),
  };
}

export function toDefinition(form: ServiceForm): ServiceDefinition {
  const stopTimeoutSec = Number(form.stopTimeoutSec);
  if (!/^\d+$/.test(form.stopTimeoutSec.trim())) throw new Error('停止等待时间须为整数秒');
  return {
    schema: 1,
    name: form.name.trim(),
    description: form.description.trim(),
    exec: parseCommand(form.command),
    workingDirectory: form.workingDirectory.trim() || null,
    environment: parseEnvironment(form.environment),
    restart: form.restart,
    stopTimeoutSec,
  };
}

/** 命令还没写完整（引号未闭合）时返回空，供界面边输入边提示。 */
export function previewCommand(text: string): string[] {
  try {
    return parseCommand(text);
  } catch {
    return [];
  }
}

const INTERPRETERS = new Set(['sh', 'busybox']);

/** 用程序文件名生成一个可用的标识，避开已有的服务。 */
export function suggestId(args: string[], taken: readonly string[]): string {
  const program = args[0] ?? '';
  const fileName = program.split('/').pop() ?? '';
  const script = INTERPRETERS.has(fileName) && args[1]?.startsWith('/') ? args[1] : null;
  const base = (script?.split('/').pop() ?? fileName)
    .replace(/\.[^.]*$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '');
  if (!base) return '';
  let id = base;
  for (let n = 2; taken.includes(id); n += 1) id = `${base}-${n}`;
  return id;
}
