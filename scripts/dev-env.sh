# 将开发环境的家目录 YDOPEN_HOME 设为仓库下的 .dev/home（布局与安装后的 ~/.ydopen 完全一致）。
# 用法：在仓库根目录执行 `source scripts/dev-env.sh`（bash、zsh 均可）；装了 direnv 时由 .envrc 自动加载。
# 只设置环境变量，不在当前 shell 中留下临时变量或函数。

_ydopen_root="${YDOPEN_DEV_ROOT:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
if [ ! -f "${_ydopen_root}/apps/desktop/package.json" ]; then
    echo "dev-env.sh：未找到 apps/desktop/package.json，请在 Ydopen 仓库内 source 本脚本。" >&2
else
    # 总是覆盖为仓库内的 .dev/home，防止 shell 里残留的值指向正式安装的 ~/.ydopen。
    # 临时试验在命令前单次覆盖：YDOPEN_HOME=.local/try/<名字> npm run dev
    export YDOPEN_HOME="${_ydopen_root}/.dev/home"
fi
unset _ydopen_root
