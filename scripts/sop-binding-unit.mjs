#!/usr/bin/env node
/** 「给智能体用」（SOP 的 A2A 人工绑定）的纯函数单测（web/src/sop-binding-view.ts）：名册拍成选项、一条绑定给了谁、能做到哪一步；都不露句柄。全是合成值。 */
import { boundText, boundTo, nodeOptions } from '../web/src/sop-binding-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = JSON.stringify;

const teams = [
  { team: 'zone/canvas/采购队', name: '采购队', seats: [{ seat: 'zone/0a1b2c3d', name: '小采 (0a1b2c3d)' }, { seat: 'zone/00000000', name: '' }, null, { name: '没有句柄的' }] },
  // 同一队在另一台机器上也报了一份：绑定只认句柄，不分机器，只留一项
  { team: 'zone/canvas/采购队', name: '采购队', seats: [{ seat: 'zone/0a1b2c3d', name: '小采' }] },
  { team: 'zone/canvas/仓库队', name: '', seats: [{ seat: 'zone/ffff0000', name: '仓管员' }] },
  { team: 'zone/12345678', name: '', seats: [{ seat: 'zone/12345678', name: '独自在线的' }] }, // 进程团队不是画布队：不当成「整个团队」
  'bad', null,
];
const opts = nodeOptions(teams);
ok('两组：整个团队、单个智能体；同一个句柄只留一项，没名字的、没句柄的、形状不对的不列', J(opts.map((g) => [g.label, g.options.map((o) => o.value)])) === J([
  ['整个团队', ['zone/canvas/采购队', 'zone/canvas/仓库队'].sort((a, b) => a.split('/')[2].localeCompare(b.split('/')[2], 'zh-CN'))],
  ['单个智能体', [['仓管员', 'zone/ffff0000'], ['独自在线的', 'zone/12345678'], ['小采（采购队）', 'zone/0a1b2c3d']].sort((a, b) => a[0].localeCompare(b[0], 'zh-CN')).map((x) => x[1])],
]), J(opts));
ok('选项写名字，席位后面跟队名；句柄不写在字上', opts.flatMap((g) => g.options).every((o) => o.label && !o.label.includes('/')) && opts[1].options.some((o) => o.label === '小采（采购队）'), J(opts));
ok('没给队名的画布队取地址里的名字', opts[0].options.some((o) => o.value === 'zone/canvas/仓库队' && o.label === '仓库队'));
ok('已经给过、还有效的不再列', J(nodeOptions(teams, ['zone/canvas/采购队', 'zone/0a1b2c3d', 'zone/12345678']).map((g) => g.options.map((o) => o.value))) === J([['zone/canvas/仓库队'], ['zone/ffff0000']]));
ok('名册读不到、是空的：一组都没有', J(nodeOptions(null)) === '[]' && J(nodeOptions([])) === '[]' && J(nodeOptions({})) === '[]');

const roster = { 'zone/0a1b2c3d': '小采' };
ok('给了谁：团队写团队名，席位查名册；查不到写「一位 AI 员工」，不露句柄', boundTo('zone/canvas/采购队', roster) === '采购队' && boundTo('zone/0a1b2c3d', roster) === '小采' && boundTo('zone/99999999', roster) === '一位 AI 员工');
ok('能做什么：只看、能执行；通知和两样都有的照实写', J([['admits', 'read'], ['admits', 'run'], ['notify', 'read'], ['both', 'read'], ['both', 'run']].map(([direction, mode]) => boundText({ direction, mode })))
  === J(['只能看', '能执行', '交上来以后通知它', '只能看，交上来以后通知它', '能执行，交上来以后通知它']));

console.log(`\nsop-binding-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
