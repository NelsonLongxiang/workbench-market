#!/usr/bin/env node
/** #1456 B「退回到快照」入口的页面单测：
 *  一、纯函数（dataset-lifecycle-view.ts）：asSnapshots 应答整形、restoreSnapshotError 文案（403/404 两种/400/409/0/其他）
 *  二、页面结构（BenchDatasets.tsx 源码断言，bench-blocks-ui-unit 同姿势）：入口按钮、对话框挂载、确认按钮/理由必填、空清单明示「没有可退回点」
 *  三、api 封装：getDatasetSnapshots 走 snapshot-list（读）、datasetRestoreSnapshot 走台级 restore（write）且 body 带 snapshot_id+note
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const { asSnapshots, mayRestoreSnapshot, restoreSnapshotError, restoreSuccess } = await import('../web/src/dataset-lifecycle-view.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
const J = (x) => JSON.stringify(x);

console.log('一、纯函数');
ok('asSnapshots：正常清单整形', J(asSnapshots({ snapshots: [{ id: 7, reason: 'replace', row_count: 3, at: 123 }] })) === J([{ id: 7, reason: 'replace', row_count: 3, at: 123 }]));
ok('asSnapshots：不是数组/缺字段当读不到（不猜）', asSnapshots(null) === null && asSnapshots({}) === null && asSnapshots({ snapshots: 'x' }) === null && asSnapshots({ snapshots: [{ id: 'x', reason: 'r', row_count: 1, at: 1 }] }) === null);
ok('asSnapshots：空数组就是没有（合法，页面据此明示没有可退回点）', J(asSnapshots({ snapshots: [] })) === '[]');
const writePoint = { id: 8, reason: 'before-write', row_count: 0, at: 123 };
ok('#1456 写前快照的预检状态完整保留', asSnapshots({ snapshots: [{ ...writePoint, rollback_ready: false }] })?.[0]?.rollback_ready === false && asSnapshots({ snapshots: [{ ...writePoint, rollback_ready: true }] })?.[0]?.rollback_ready === true);
ok('#1456 写前快照缺少预检状态时拒绝，冲突显示服务器原因', asSnapshots({ snapshots: [writePoint] }) === null && restoreSnapshotError(409, { message: '写前快照不可退回' }) === '写前快照不可退回');
ok('restoreSnapshotError：403 说授权', restoreSnapshotError(403, {}).includes('snapshot-restore'));
ok('restoreSnapshotError：404 快照没了的说淘汰档', restoreSnapshotError(404, { error: 'snapshot_not_found' }).includes('淘汰档'));
ok('restoreSnapshotError：404 其他当不存在', restoreSnapshotError(404, {}).includes('不存在'));
ok('restoreSnapshotError：400 带服务端人话', restoreSnapshotError(400, { message: '要给 snapshot_id' }).includes('要给 snapshot_id'));
ok('restoreSnapshotError：409 说写入进行中；0 说网络；其他说稍后再试', restoreSnapshotError(409, {}).includes('写入正') && restoreSnapshotError(0, {}).includes('网络') && restoreSnapshotError(500, {}).includes('稍后再试'));

console.log('二、页面结构');
const page = readFileSync(resolve(ROOT, 'web/src/pages/BenchDatasets.tsx'), 'utf8');
const guardedButton = page.split(String.fromCharCode(10)).some(line => line.includes('{canRestoreSnapshot ? <Button') && line.includes('data-testid="dataset-restore-snapshot"') && line.includes(': null}'));
ok('有快照退回权限时显示入口', guardedButton && mayRestoreSnapshot({ can: { snapshotRestore: true } }));
ok('只读时隐藏入口，旧应答缺字段时也隐藏', guardedButton && !mayRestoreSnapshot({ can: { snapshotRestore: false } }) && !mayRestoreSnapshot({ can: {} }));
ok('确认说明为空时不留快照，成功时显示服务端说明', page.includes('退回前数据集为空时，不会留这份快照') && page.includes('restoreSuccess(picked, r.body)') && restoreSuccess(7, { rollback_note: '本次没有留快照' }).includes('本次没有留快照'));
ok('入口点开 RestoreDialog 并挂载', page.includes('<RestoreDialog') && page.includes('data-testid="restore-dialog"'));
ok('确认前必选快照、必填理由', page.includes('data-testid="restore-confirm"') && page.includes('disabled={picked === null || reasonBad}') && page.includes('options={REASONS.rollback}') && page.includes('testId="restore-reason"'));
ok('空清单明示「没有可退回点」不默不作声', page.includes('data-testid="restore-empty"') && page.includes('没有可退回的点'));
ok('清单不可读（403 等）也明示，不出空白对话框', page.includes('data-testid="restore-error"'));
ok('用的纯函数在 dataset-lifecycle-view（逻辑与渲染分开，D1 先例）', !page.includes('function restoreProblem') && page.includes('restoreSnapshotError') && page.includes('asSnapshots'));

console.log('三、api 封装');
const api = readFileSync(resolve(ROOT, 'web/src/api.ts'), 'utf8');
ok('清单走 snapshot-list（GET，读）', api.includes('/datasets/${encodeURIComponent(name)}/snapshots') && api.includes('getDatasetSnapshots'));
ok('退回走台级 restore（POST）且带 snapshot_id 与 note', api.includes('datasetRestoreSnapshot') && api.includes('${encodeURIComponent(bench)}/restore') && api.includes('snapshot_id: snapshotId, note: reason'));

console.log(`
${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
