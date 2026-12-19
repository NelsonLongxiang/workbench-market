#!/usr/bin/env node
/** 驾驶舱左栏紧凑行（web/src/cockpit-attention.ts）：键、标签怎么说、选中的那条还在不在。 */
import { keepSelection, rowKey, rowTag, stepSelection, stillThere, TAG_COLOR } from '../web/src/cockpit-attention.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

ok('一条的键：来源 + 编号（同一件事项的验收和提问是两条）', rowKey({ source: 'work-items', source_id: 'wi-1' }) === 'work-items:wi-1' && rowKey({ source: 'seat-asks', source_id: '7' }) !== rowKey({ source: 'work-items', source_id: '7' }));
ok('标签：等你验收 / 等你过目 / 等你核准 / 等你审核；认不出的写等你处理', rowTag({ category: 'accept' }) === '等你验收' && rowTag({ category: 'glance' }) === '等你过目' && rowTag({ category: 'grant' }) === '等你核准' && rowTag({ category: 'review' }) === '等你审核' && rowTag({ category: 'zzz' }) === '等你处理');
ok('在问你：有名字写「某某 在问你」，没有就只写「在问你」（不露标识）', rowTag({ category: 'ask' }, '合成甲') === '合成甲 在问你' && rowTag({ category: 'ask' }, '  ') === '在问你' && rowTag({ category: 'ask' }) === '在问你');
// 12-19 研究第一轮 S1：和全景卡片（DecisionCard）同一组模板状态色——在问你＝要跟进，验收、审核、核准＝待复核，过目不分状态
ok('标签颜色和全景卡片同一组（模板状态色）', TAG_COLOR.accept === 'processing' && TAG_COLOR.review === 'processing' && TAG_COLOR.grant === 'processing' && TAG_COLOR.ask === 'warning' && TAG_COLOR.glance === 'default');
const rows = [{ source: 'work-items', source_id: 'a' }, { source: 'mcp-access', source_id: '3' }];
ok('选中的那条还在：在就是 true；答完消失了、没选都是 false', stillThere('work-items:a', rows) && !stillThere('work-items:b', rows) && !stillThere(null, rows) && !stillThere('work-items:a', []));

// 一次处理一条（#1588 T4 片 2）：办完一条自动选下一条；上下键换条
{
  const before = ['a', 'b', 'c', 'd'];
  ok('办完一条：原来那条还在就不动；不在了选它后面第一条还在的', keepSelection(before, ['a', 'b', 'c', 'd'], 'b') === 'b' && keepSelection(before, ['a', 'c', 'd'], 'b') === 'c'
    && keepSelection(before, ['a', 'd'], 'b') === 'd');
  ok('办完最后一条选前面最近的；没选或认不出选第一条；列表空了没选', keepSelection(before, ['a', 'b', 'c'], 'd') === 'c' && keepSelection(before, ['b', 'c'], null) === 'b'
    && keepSelection(before, ['b', 'c'], 'zz') === 'b' && keepSelection(before, [], 'a') === null && keepSelection(['a'], ['x', 'y'], 'a') === 'x');
  ok('上下键：往下往上各一条，到头停住不绕回；没选时选第一条；空列表没选', stepSelection(before, 'b', 1) === 'c' && stepSelection(before, 'b', -1) === 'a'
    && stepSelection(before, 'd', 1) === 'd' && stepSelection(before, 'a', -1) === 'a' && stepSelection(before, null, 1) === 'a' && stepSelection([], 'a', 1) === null);
}
console.log(`\ncockpit-attention-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
