p='server/src/a2a/decision-card-inbound.ts'
s=open(p).read()
old="""const refuse = (status: number, code: string, why: string): Out => { note(why); return { status, body: { ok: false, error: code } } };"""
new="""/** 每次拒收落一行结构化日志（可观测性，不改验签与判定）：只放诊断字段——原因代号、来源根地址、团队、卡号、时点。
 *  不放令牌、签名原文、载荷内容；对外应答形状照旧（{ ok:false, error:<代号> }）。 */
const refuseLine = (why: string, detail: { root?: string; team?: string; card?: string }): void => {
  try {
    console.error(JSON.stringify({
      source: 'a2a-decision-card', event: 'refused', reason: why, at: new Date().toISOString(),
      ...(detail.root ? { root: detail.root } : {}),
      ...(detail.team ? { team: detail.team } : {}),
      ...(detail.card ? { card: detail.card } : {}),
    }));
  } catch { /* 记日志失败不影响判定 */ }
};

const refuse = (status: number, code: string, why: string, detail: { root?: string; team?: string; card?: string } = {}): Out => {
  note(why);
  refuseLine(why, detail);
  return { status, body: { ok: false, error: code } };
};"""
assert old in s, 'refuse anchor'
s=s.replace(old,new,1)
# attach detail at call sites
s=s.replace("if (!zone) return refuse(401, 'untrusted-origin', 'not_in_roster');","if (!zone) return refuse(401, 'untrusted-origin', 'not_in_roster', { root });",1)
s=s.replace("if (!verdict.ok) return refuse(401, 'untrusted-origin', `sig_${verdict.reason}`);","if (!verdict.ok) return refuse(401, 'untrusted-origin', `sig_${verdict.reason}`, { root });",1)
s=s.replace("if (pinnedVerdict(root, verdict.publicKey) !== 'ok') return refuse(401, 'untrusted-origin', 'not_pinned');","if (pinnedVerdict(root, verdict.publicKey) !== 'ok') return refuse(401, 'untrusted-origin', 'not_pinned', { root });",1)
s=s.replace("if (!parsed.ok) return refuse(400, 'decision-card-invalid', `bad_${parsed.reason}`);","if (!parsed.ok) return refuse(400, 'decision-card-invalid', `bad_${parsed.reason}`, { root });",1)
s=s.replace("if (!teamInSignerRoster(parsed.doc.card.team, root, fp)) return refuse(403, 'team-not-bound', 'team_not_bound');","if (!teamInSignerRoster(parsed.doc.card.team, root, fp)) return refuse(403, 'team-not-bound', 'team_not_bound', { root, team: parsed.doc.card.team, card: parsed.doc.card.id });",1)
open(p,'w').write(s)
print('inbound patched')

p2='server/src/index.ts'
s2=open(p2).read()
old2="      binding: svc<SopService>('sop').activeBindingCount(),"
new2="      binding: svc<SopService>('sop').activeBindingCount(),\n      // 决策卡入站：每种结局的计数（含各类拒收），只读；诊断 401 到底是哪一步没过\n      decision_card_inbound: decisionCardCounts(),"
assert old2 in s2, 'state anchor'
s2=s2.replace(old2,new2,1)
assert 'decisionCardCounts' not in s2.split('import')[0]
import re
m=re.search(r"import \{([^}]*)\} from './a2a/decision-card-inbound.ts';", s2)
assert m, 'import anchor'
names=m.group(1)
if 'decisionCardCounts' not in names:
    s2=s2.replace(m.group(0), "import {" + names.rstrip() + " decisionCardCounts } from './a2a/decision-card-inbound.ts';", 1)
open(p2,'w').write(s2)
print('index patched')