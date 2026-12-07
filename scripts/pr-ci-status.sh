#!/usr/bin/env bash
# 盯一个 PR 的 hosted CI 状态：一条入口读出 PR 头与该头的 CI run（2026-12-07 从 #1371 盯单的 tmp 入口收进仓内，工单 4264f118）。
# 用法：scripts/pr-ci-status.sh <PR号> [owner/repo]（缺省仓 NelsonLongxiang/workbench-market）
# 登记理由（CONTRIBUTING：scripts/ 下测试脚本须接 CI 或在 tech-route.json 登记）：本脚本不是测试脚本、无断言，
# 只读 gh API（gh run list / gh pr view --json），不进 CI 也不进 tech-route.json 的 tests 登记（该段只收测试类脚本，
# 与 scripts/co-checkout.sh 同类先例）；测试依赖它的判定请看退出码约定，别改输出形状。
# 只读：两条 gh 原生 --json，不落临时文件、不用 awk。输出一行 JSON：
#   {at,head,state,draft,total,pass,fail,pending,failed:[失败项名],runs:[{id,s,c,at}]}
# 退出码：0=取到且计数自洽（pass+fail+pending==total）；1=用法错或 gh 调用失败（含不存在的 PR）；2=计数不自洽（口径坏了，退回 gh pr checks 逐项读）。
set -uo pipefail
if [ $# -lt 1 ]; then echo "用法: pr-ci-status.sh <PR号> [owner/repo]" >&2; exit 1; fi
PR="$1"; REPO="${2:-NelsonLongxiang/workbench-market}"
H=$(gh pr view "$PR" --repo "$REPO" --json headRefOid --jq .headRefOid) || { echo "gh pr view 失败（PR 不存在或 gh 不可用）" >&2; exit 1; }
PRJ=$(gh pr view "$PR" --repo "$REPO" --json headRefOid,state,isDraft,statusCheckRollup --jq '{at:(now|todate),head:.headRefOid,state,draft:.isDraft,total:([.statusCheckRollup[]?]|length),pass:([.statusCheckRollup[]?|select((.conclusion//.state//.status)=="SUCCESS")]|length),fail:([.statusCheckRollup[]?|select((.conclusion//.state//.status)|test("FAILURE|ERROR|CANCELLED|TIMED_OUT"))]|length),pending:([.statusCheckRollup[]?|select(((.conclusion//.state//.status)=="SUCCESS") or ((.conclusion//.state//.status)|test("FAILURE|ERROR|CANCELLED|TIMED_OUT"))|not)]|length),failed:[.statusCheckRollup[]?|select((.conclusion//.state//.status)|test("FAILURE|ERROR|CANCELLED|TIMED_OUT"))|(.name//.context)]}') || { echo "gh pr view checks 失败" >&2; exit 1; }
RUNS=$(gh run list --repo "$REPO" -c "$H" --json databaseId,status,conclusion,createdAt --jq '{runs:[.[]|{id:(.databaseId|tostring),s:.status,c:.conclusion,at:.createdAt}]}') || { echo "gh run list 失败" >&2; exit 1; }
python3 - "$PRJ" "$RUNS" <<'PYEOF' || exit 2
import json,sys
a=json.loads(sys.argv[1]); b=json.loads(sys.argv[2])
a.update(b)
assert a["pass"]+a["fail"]+a["pending"]==a["total"], "计数不自洽：pass+fail+pending != total"
print(json.dumps(a,ensure_ascii=False))
PYEOF
