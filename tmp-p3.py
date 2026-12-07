p='server/src/index.ts'
s=open(p).read()
old="      binding: svc<SopService>('sop').activeBindingCount(),"
new="      binding: svc<SopService>('sop').activeBindingCount(),\n      // 决策卡入站：每种结局的计数（含各类拒收），只读；用来判断一次 401 是哪一步没过\n      decision_card_inbound: decisionCardCounts(),"
assert old in s, 'state anchor'
s=s.replace(old,new,1)
import_line=[l for l in s.split('\n') if "from './a2a/decision-card-inbound.ts'" in l][0]
print('OLD IMPORT:',import_line)
if 'decisionCardCounts' not in import_line:
    new_line=import_line.replace(' } from', ', decisionCardCounts } from',1)
    s=s.replace(import_line,new_line,1)
open(p,'w').write(s)
print('index patched')