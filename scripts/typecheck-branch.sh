#!/usr/bin/env bash
# #1108 S2：在 worktree 改、到主 checkout 跑 web typecheck 的稳定入口。
# 原因：worktree 的 web/node_modules 是主 checkout 的软链，pnpm --filter 拒软链目录
#       （ERR_PNPM_UNSAFE_TASK_RUN_STATE_PATH）；tsc 必须在有真 node_modules 的主 checkout 跑。
# 用法：scripts/typecheck-branch.sh [额外要拷的文件…]（默认拷 S2 三件 + conversation-live）
set -euo pipefail
WT="${1:-$(pwd)}"
MAIN="/home/jf_serve_prod/workspace/workbench-market"
FILES=(web/src/cordis-shell/conversation-datasource.ts web/src/cordis-shell/conversation-host.ts web/src/cordis-shell/expected-manifest.ts web/src/cordis-shell/slot-adapter.ts web/src/cordis-shell/conversation-live.tsx)
cleanup() { for f in "${FILES[@]}"; do rm -f "$MAIN/$f"; done; }
trap cleanup EXIT
for f in "${FILES[@]}"; do cp "$WT/$f" "$MAIN/$f"; done
cd "$MAIN/web"
npx tsc --noEmit
echo "TYPECHECK_OK"
