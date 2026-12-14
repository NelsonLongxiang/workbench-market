#!/usr/bin/env node
/**
 * #1108 对话框试点（对话框做成 Cordis 客户端插件）单测：对话框槽与呈现 store，纯数据、零 React、不连网络。
 * 核的是不变式，不是实现细节：
 *   1. 登记：一个对话框 = 槽 wm.dialog 里一条贡献 + 一个呈现 store；内置清单里每个都登记得上，句柄拿得到；
 *   2. 重复：同一个对话框登记两次抛错，且不留半截（槽、store 都没多出来）；
 *   3. 开关：open 带参数、close 关掉但保留参数（收起动画期间弹窗还在读它）；订阅者收到通知；
 *   4. 身份世代切换（宿主 setGeneration）：开着的对话框回到关闭、参数清空——换了登录的人不会还开着上一个人的对话框；
 *   5. 撤销登记：幂等；撤掉后槽里不再有它、再 open 没人收到；
 *   6. 清单与组件两张表对得上（BUILTIN_DIALOGS ↔ DIALOG_COMPONENTS），不出现登记了却没组件、或有组件没登记。
 */
import { readFileSync } from 'node:fs';
import { createShellHost } from '../web/src/cordis-shell/shell-registry.ts';
import { createSeededShellHost } from '../web/src/cordis-shell/seed.ts';
import {
  BUILTIN_DIALOGS,
  CLOSED,
  dialogStoreId,
  DIALOG_SLOT_ID,
  registerBuiltinDialogs,
  registerDialogPlugin,
} from '../web/src/cordis-shell/dialog-plan.ts';
import { bindDialogHandles, dialogHandlesOf, resolveDialogs } from '../web/src/cordis-shell/dialog-components.ts';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { if (cond) pass++; else fail++; console.log(`  ${cond ? '✓' : '✗'} ${name}${cond || detail === '' ? '' : ' :: ' + JSON.stringify(detail)}`); };
const slotIds = (host) => host.getSlots(DIALOG_SLOT_ID).map((s) => s.id).sort().join(' ');

console.log('一、登记：槽贡献 + 呈现 store + 句柄');
{
  const host = createShellHost();
  const { dialogs, dispose } = registerBuiltinDialogs(host);
  ok('内置清单里每个对话框都在槽 wm.dialog 里有一条贡献', slotIds(host) === BUILTIN_DIALOGS.map((id) => 'wm.dialog.' + id).sort().join(' '), slotIds(host));
  ok('每个对话框都有句柄（页面用它开、关）', BUILTIN_DIALOGS.every((id) => dialogs.get(id)?.dialogId === id));
  ok('清单含改台名、对应卡片、驾驶舱数据视图、数据集编辑说明、退回快照与退役', BUILTIN_DIALOGS.join() === 'bench-rename,bench-link,cockpit-views,dataset-describe,dataset-restore-snapshot,dataset-lifecycle,dataset-drop,type-editor', BUILTIN_DIALOGS);
  ok('撤销一次后槽清空', (() => { dispose(); return slotIds(host) === ''; })());
  ok('撤销幂等：再撤一次不抛', (() => { dispose(); return true; })());
}

console.log('二、重复登记不留半截');
{
  const host = createShellHost();
  const first = registerDialogPlugin(host, 'dup');
  let threw = false;
  try { registerDialogPlugin(host, 'dup'); } catch { threw = true; }
  ok('同一个对话框登记两次抛错', threw);
  ok('槽里仍只有一条', host.getSlots(DIALOG_SLOT_ID).length === 1, host.getSlots(DIALOG_SLOT_ID).length);
  first.dispose();
  ok('标识不合规的拒收（大写、空、带斜杠）', ['', 'Bad', 'a/b'].every((id) => { try { registerDialogPlugin(host, id); return false; } catch { return true; } }));
}

console.log('三、开关与通知');
{
  const host = createShellHost();
  const d = registerDialogPlugin(host, 'x');
  let fired = 0; const off = d.subscribe(() => { fired++; });
  d.open({ a: 1 });
  ok('open 带参数、状态为开', d.getSnapshot().open === true && d.getSnapshot().params?.a === 1);
  d.close();
  ok('close 关掉但保留参数（收起动画期间弹窗还在读）', d.getSnapshot().open === false && d.getSnapshot().params?.a === 1, d.getSnapshot());
  ok('两次变化订阅者各收到一次', fired === 2, fired);
  off();
  d.open({ a: 2 });
  ok('退订后不再收到', fired === 2, fired);
  // update：开着的时候换参数（页面上最新的入口），不重开；关着的时候不碰
  d.close();
  d.update({ a: 99 });
  ok('关着时 update 不做事（仍是关、参数还是关之前那份）', d.getSnapshot().open === false && d.getSnapshot().params?.a === 2, d.getSnapshot());
  let ups = 0; const offU = d.subscribe(() => { ups++; });
  d.open({ a: 2 }); d.update({ a: 3 });
  ok('开着时 update 换参数、仍是开（不重开）', d.getSnapshot().open === true && d.getSnapshot().params?.a === 3 && ups === 2, [d.getSnapshot(), ups]);
  d.update(d.getSnapshot().params);
  ok('同一份参数（同一个引用）再 update 不通知', ups === 2, ups);
  offU();
}

console.log('四、身份世代切换：开着的对话框关闭、参数清空');
{
  const host = createShellHost(1);
  const d = registerDialogPlugin(host, 'x');
  d.open({ secret: '上一个人的' });
  host.setGeneration(2);
  ok('换登录的人之后对话框关着、参数没了', d.getSnapshot().open === false && d.getSnapshot().params === null, d.getSnapshot());
  ok('关闭态的快照就是 CLOSED（reset 回到同一引用）', d.getSnapshot() === CLOSED);
}

console.log('五、撤销登记后不再有它');
{
  const host = createShellHost();
  const d = registerDialogPlugin(host, 'x');
  d.open({ a: 1 });
  d.dispose();
  let fired = 0; d.subscribe(() => { fired++; });
  d.open({ a: 2 });
  ok('撤掉后槽里没有它、store 也撤了（同名可再登记）', slotIds(host) === '' && (() => { try { registerDialogPlugin(host, 'x').dispose(); return true; } catch { return false; } })());
  ok('撤掉后 open 不通知', fired === 0, fired);
  ok('撤掉后快照是关闭（页面若还拿着旧句柄，看到的也是关着）', d.getSnapshot() === CLOSED);
  d.update({ a: 9 });
  ok('撤掉后 update 不做事', d.getSnapshot() === CLOSED);
}

console.log('六、清单与组件两张表对得上；句柄登记处按宿主取');
{
  const src = readFileSync(new URL('../web/src/cordis-shell/DialogHost.tsx', import.meta.url), 'utf8');
  const bound = [...src.matchAll(/^  '([a-z0-9-]+)': (\w+) as DialogComponent,/gm)].map((m) => m[1]).sort();
  ok('DialogHost 里绑定的组件 = 内置清单', bound.join() === [...BUILTIN_DIALOGS].sort().join(), { bound, BUILTIN_DIALOGS });
  const host = createShellHost();
  const { dialogs, dispose } = registerBuiltinDialogs(host);
  bindDialogHandles(host, dialogs);
  ok('句柄登记处：按宿主取到同一批', dialogHandlesOf(host).map((h) => h.dialogId).sort().join() === [...BUILTIN_DIALOGS].sort().join());
  ok('没登记过的宿主取到空（不抛）', dialogHandlesOf({}).length === 0);
  ok('store 的 id 带对话框名，不与别的呈现 store 撞', dialogStoreId('bench-rename') === 'wm.dialog.bench-rename.state');
  dispose();
}

console.log('七、接线：seed 写进的那张表，就是 DialogHost 读的那张（#1502 评审：两张表各写各读 → 对话框打不开）');
{
  // 照 seed 的做法装一遍：真宿主 → 登记内置对话框 → 把句柄绑进登记处
  const seeded = createSeededShellHost();
  const host = seeded.host;
  // DialogHost 渲染时做的查找：槽里的每条贡献，按 id 在句柄表里找得到句柄
  const slotIdsNow = host.getSlots(DIALOG_SLOT_ID).map((s) => s.payload.dialogId);
  // 走的就是 DialogHost 渲染时那一步：槽里的贡献 → 句柄。两张表没连上时这里得到空
  const resolved = resolveDialogs(host, host.getSlots(DIALOG_SLOT_ID));
  ok('渲染时：槽里每条对话框贡献都解析得到句柄（解析不到就不画，对话框打不开）', resolved.length === BUILTIN_DIALOGS.length && resolved.every((h) => !!h), { slotIdsNow, resolved: resolved.map((h) => h.dialogId) });
  // 找到的句柄就是能开对话框的那个：open 之后，按 DialogHost 的方式订阅能读到「开」
  const d = resolved[0];
  let seen = null;
  const off = d.subscribe(() => { seen = { open: d.getSnapshot().open }; });
  d.open({ a: 1 });
  ok('页面经 useDialog 开、DialogHost 经同一句柄订阅：读到开', seen?.open === true && d.getSnapshot().open === true);
  off();
  // 组件表也对得上：槽里每个 id 都有组件可画
  const src = readFileSync(new URL('../web/src/cordis-shell/DialogHost.tsx', import.meta.url), 'utf8');
  ok('槽里每个对话框都有组件可画', slotIdsNow.every((id) => new RegExp("^  '" + id + "':", 'm').test(src)), slotIdsNow);
  seeded.handover.forEach((release) => release());
}

console.log(`\ncordis-dialog-pilot-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
