// 开发期运行入口前置检查（由 predev / prepreview / preydopen 调用）：
// 确保宿主机 Node 版本满足要求且已显式设置 YDOPEN_HOME，防止忘记加载开发环境时误读写正式的 ~/.ydopen。

const problems = [];

const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
if (!Number.isFinite(major) || major < 22) {
  problems.push(`当前 Node 为 ${process.versions.node}，需要 >= 22（${process.execPath}）`);
}

if (!process.env.YDOPEN_HOME || !process.env.YDOPEN_HOME.trim()) {
  problems.push('未设置 YDOPEN_HOME（开发时应指向仓库内的 .dev/home 或 .local/try/<名字>）');
}

if (problems.length > 0) {
  console.error(['开发环境未激活：', ...problems.map((p) => `  - ${p}`)].join('\n'));
  console.error('请先执行 direnv allow（已装 direnv 时），或在当前 shell 执行：source scripts/dev-env.sh');
  process.exit(1);
}
