export const S98_YDOPEN_AGENT_SCRIPT = `#!/bin/sh
# Ydopen resident loopback agent trampoline.
# Prefers mutable /userdisk/ydopen/bin/ydopen-agent for 1s hot updates, verifies the
# daemon survives post-start checks, and automatically falls back to read-only
# /usr/bin/ydopen-agent if /userdisk is wiped, unmounted, corrupted, or crashes on startup.
USER_BIN=/userdisk/ydopen/bin/ydopen-agent
FALLBACK_BIN=/usr/bin/ydopen-agent
RUN_DIR=/run/ydopen
LOG_DIR=/userdisk/ydopen/logs
PID_FILE="$RUN_DIR/ydopen-agent.pid"
VERIFY_STEP_SEC="\${YDOPEN_AGENT_VERIFY_WAIT:-1}"

matches_bin_proc() {
    check_pid="$1"
    target_bin="$2"
    kill -0 "$check_pid" 2>/dev/null || return 1
    if [ -d "/proc/$check_pid" ]; then
        exe=$(readlink "/proc/$check_pid/exe" 2>/dev/null || true)
        case "$exe" in
            "$target_bin"|"$target_bin (deleted)")
                return 0
                ;;
        esac
        cmdline=$(tr '\\000' ' ' <"/proc/$check_pid/cmdline" 2>/dev/null || true)
        case "$cmdline" in
            *"$target_bin "*)
                return 0
                ;;
        esac
        return 1
    fi
    return 0
}

is_running() {
    [ -f "$PID_FILE" ] || return 1
    pid=$(cat "$PID_FILE" 2>/dev/null || true)
    case "$pid" in ''|*[!0-9]*|0|1) return 1 ;; esac
    matches_bin_proc "$pid" "$USER_BIN" || matches_bin_proc "$pid" "$FALLBACK_BIN"
}

resolve_log_file() {
    if mkdir -p "$LOG_DIR" 2>/dev/null && [ -w "$LOG_DIR" ]; then
        echo "$LOG_DIR/ydopen-agent.log"
    else
        echo "$RUN_DIR/ydopen-agent.log"
    fi
}

try_launch_bin() {
    target_bin="$1"
    log_file="$2"
    [ -x "$target_bin" ] || return 1
    "$target_bin" --version >/dev/null 2>&1 || return 1
    rm -f "$PID_FILE"
    setsid nohup "$target_bin" --listen 127.0.0.1:19461 >>"$log_file" 2>&1 </dev/null &
    launched_pid="$!"
    echo "$launched_pid" >"$PID_FILE"
    for _step in 1 2; do
        sleep "$VERIFY_STEP_SEC"
        if ! matches_bin_proc "$launched_pid" "$target_bin"; then
            rm -f "$PID_FILE"
            return 1
        fi
    done
    return 0
}

start() {
    mkdir -p "$RUN_DIR"
    LOG_FILE=$(resolve_log_file)
    if is_running; then
        exit 0
    fi
    if try_launch_bin "$USER_BIN" "$LOG_FILE"; then
        exit 0
    fi
    if [ -e "$USER_BIN" ]; then
        echo "[S98ydopen-agent] $USER_BIN unavailable or crashed on startup; falling back to $FALLBACK_BIN" >>"$LOG_FILE" 2>/dev/null || true
    fi
    try_launch_bin "$FALLBACK_BIN" "$LOG_FILE" || exit 0
}

stop() {
    if is_running; then
        pid=$(cat "$PID_FILE")
        kill -TERM "$pid" 2>/dev/null || true
    fi
    rm -f "$PID_FILE"
}

case "\${1:-start}" in
    start) start ;;
    stop) stop ;;
    restart) stop; sleep 1; start ;;
    status)
        if is_running; then echo "running"; exit 0; else echo "stopped"; exit 1; fi
        ;;
    *) echo "Usage: $0 {start|stop|restart|status}"; exit 1 ;;
esac
exit 0
`;

export const RECOVERY_OTHER_SYSTEM_STUB_SCRIPT = `#!/bin/sh
# Ydopen: disabled automatic cross-slot overwrite to protect the fallback slot.
# Original script preserved at /usr/bin/recovery_other_system.orig
exit 0
`;

export interface BuildYdopenReleaseParams {
  recipeId: string;
  recipeRev: number;
  osVersion: string;
  bakedAgentVersion: string;
  builtAtIso: string;
  baseBackupId?: string | null;
  sourceSlot?: '_a' | '_b';
  targetSlot?: '_a' | '_b';
}

export function buildYdopenReleaseMetadata(params: BuildYdopenReleaseParams): string {
  const lines = [
    'schema=2',
    `recipe_id=${params.recipeId}`,
    `recipe_rev=${params.recipeRev}`,
    `os_version=${params.osVersion}`,
    `base_backup_id=${params.baseBackupId?.trim() || 'none'}`,
    `baked_agent_version=${params.bakedAgentVersion}`,
  ];
  if (params.sourceSlot) {
    lines.push(`source_slot=${params.sourceSlot}`);
  }
  if (params.targetSlot) {
    lines.push(`target_slot=${params.targetSlot}`);
  }
  lines.push(`built_at=${params.builtAtIso}`, '');
  return lines.join('\n');
}
