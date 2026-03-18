#!/usr/bin/env bash
set -euo pipefail

# Non-destructive smoke test for a real OpenClaw environment where the plugin is installed.
# Intended for release preflight and on-host validation.

openclaw memory-pro version
# 显示后端信息
echo "后端信息:"
openclaw memory-pro stats --scope global --json 2>/dev/null | grep -q '"backend"' && \
  echo "  ✓ 已启用多后端架构 (LanceDB/SQLite/Fallback)" || \
  echo "  ℹ 使用传统模式"
openclaw memory-pro stats
openclaw memory-pro list --limit 3
openclaw memory-pro search "plugin" --limit 3

# export/import (dry-run)
TMP_JSON="/tmp/memory-pro-export.json"
openclaw memory-pro export --scope global --category decision --output "$TMP_JSON"
openclaw memory-pro import --dry-run "$TMP_JSON"

# delete commands (dry-run/help only)
openclaw memory-pro delete --help >/dev/null
openclaw memory-pro delete-bulk --scope global --before 1900-01-01 --dry-run

# migrate (read-only)
openclaw memory-pro migrate check

# reembed (dry-run). Adjust source-db path if needed.
# 检查旧路径（向后兼容）
if [[ -d "$HOME/.openclaw/memory/lancedb-pro" ]]; then
  echo "NOTE: 检测到旧版 LanceDB 路径"
  openclaw memory-pro reembed --source-db "$HOME/.openclaw/memory/lancedb-pro" --limit 1 --dry-run
# 检查新路径（SQLite 或其他后端）
elif [[ -d "$HOME/.openclaw/memory/memory-pro" ]]; then
  echo "NOTE: 检测到新版 memory-pro 路径"
  openclaw memory-pro reembed --source-db "$HOME/.openclaw/memory/memory-pro" --limit 1 --dry-run
else
  echo "NOTE: 未找到现有数据库；跳过 reembed smoke 测试"
fi

echo "OK: openclaw smoke suite passed"

# CPU 兼容性验证（非破坏性）
echo ""
echo "=== CPU 兼容性检查 ==="
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -f "$SCRIPT_DIR/verify-cpu-compat.mjs" ]]; then
  node "$SCRIPT_DIR/verify-cpu-compat.mjs" 2>&1 | head -20
else
  echo "NOTE: verify-cpu-compat.mjs 未找到；跳过 CPU 兼容性检查"
fi
