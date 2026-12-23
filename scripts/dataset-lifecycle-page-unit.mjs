#!/usr/bin/env node
/** 数据集退役与恢复页（web/src/dataset-lifecycle-view.ts，#1015）的纯函数单测：应答整形、阻断的说法、占用、确认检查、凭据剩余、没成的说法。数据都是合成的。 */
import { asActive, asReads, asUsage, dayText, idleNote, readsText, slotsText, usersText, describeError, descriptionProblem, insertHint, mayDescribe, asOperationReceipt, asPrecheck, asRetired, blockerText, bytesText, confirmProblem, createReceiptLookupGuard, descriptionFirstLine, lifecycleError, newOperationId, operationIdProblem, readLastOperation, receiptError, receiptTimeText, ticketLeft, writeLastOperation } from '../web/src/dataset-lifecycle-view.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (x) => JSON.stringify(x);

const active = asActive({ datasets: [{ name: 'zeta', title: 'Z', row_count: 3, updated_at: 9, updated_by: 'user:a' }, { name: 'alpha', title: 'A', row_count: '7' }] });
ok('在用清单：按名字排序，带行数、最近改动的时间和人；读不出来的留空，不当成 0 行',
  J(active) === J([{ name: 'alpha', title: 'A', description: '', version: 0, rows: null, updatedAt: null, updatedBy: '' }, { name: 'zeta', title: 'Z', description: '', version: 0, rows: 3, updatedAt: 9, updatedBy: 'user:a' }]), J(active));
const usage = asUsage({ usage: { limit: 50, used: 50, retired: 2, by: { a: { views: ['总览', '付款'], datasets: [] }, b: { views: [], datasets: ['c'] } } } });
ok('谁在用：视图写标题，别的数据集写标识；没人用的是空数组', J(usersText(usage, 'a')) === J(['视图「总览」', '视图「付款」']) && J(usersText(usage, 'b')) === J(['数据集 c']) && J(usersText(usage, 'zzz')) === '[]');
ok('谁在用：应答里没有这一段或读不全，回 null（页面不把它显示成「没有视图在用」）', [undefined, {}, { usage: {} }, { usage: { limit: 50, used: 1, retired: 0 } }, { usage: { limit: 50, used: 1, retired: 0, by: { a: { views: 'x', datasets: [] } } } }, { usage: { limit: 50, used: 1, retired: 0, by: { a: { views: [] } } } }].every((b) => asUsage(b) === null));
const DAY = 86_400_000, noon = new Date(2026, 11, 24, 12, 30).getTime(), at = (days, extra = 0) => noon - days * DAY + extra;
const reads = asReads({ reads: { since: at(30), by: { a: [{ reader: 'mcp:读表会话', last_at: noon - 60_000, hits: 1234 }, { reader: 'user:x', last_at: at(9), hits: 2 }], b: [{ reader: 'mcp:读表会话', last_at: at(8), hits: 1 }], c: [{ reader: 'm', last_at: at(7), hits: 1 }], d: [{ reader: 'm', last_at: at(7, 1), hits: 1 }] } } });
ok('日期：今天写钟点，别的写几月几日', dayText(noon - 60_000, noon) === '今天 12:29 ' && dayText(at(1), noon) === ' 12 月 23 日' && dayText(new Date(2026, 11, 24, 0, 5).getTime(), noon) === '今天 00:05 ');
ok('谁直接查过：最近的在前，会话写成人话，次数和时间都有', J(readsText(reads, 'a', noon)) === J({ recent: true, text: '今天 12:29 被直接查过', readers: ['AI 会话「读表会话」查过 1234 次，最近一次是今天 12:29', 'user:x 查过 2 次，最近一次是 12 月 15 日'] }));
ok('谁直接查过：7 天以前的不算还有人用，差一毫秒不到 7 天的算', !readsText(reads, 'b', noon).recent && readsText(reads, 'b', noon).text === '12 月 16 日被直接查过' && !readsText(reads, 'c', noon).recent && readsText(reads, 'd', noon).recent);
ok('谁直接查过：没有记录的只说从哪天起没有；一笔都还没记的照实说', J(readsText(reads, 'zzz', noon)) === J({ recent: false, text: '11 月 24 日起没被直接查过', readers: [] }) && readsText({ since: null, by: new Map() }, 'a', noon).text === '还没开始记有没有被直接查过');
ok('谁直接查过：应答里没有这一段、有一条读不全，都不出错；读不全的那条不算', [undefined, {}, { reads: {} }, { reads: { since: 'x', by: { a: 'x' } } }].every((x) => { const r = asReads(x); return r.since === null && r.by.size === 0; })
  && J(asReads({ reads: { since: 1, by: { a: [null, { reader: 'm' }, { reader: '', last_at: 1 }, { reader: 'n', last_at: 5 }] } } }).by.get('a')) === J([{ reader: 'n', at: 5, hits: 0 }]));
ok('只看没人用的，凭什么说：记满 7 天就不加「不作准」', idleNote(reads, noon) === '没有视图在用，没有别的表指着，7 天里也没被直接查过。删之前先问一声最近改它的人。'
  && idleNote({ since: at(7, 1), by: new Map() }, noon).includes('直接查的从 12 月 17 日才开始记，记满 7 天之前不作准。') && !idleNote({ since: at(7), by: new Map() }, noon).includes('不作准')
  && idleNote({ since: noon - 60_000, by: new Map() }, noon).includes('直接查的从今天 12:29 才开始记，') && idleNote(asReads(null), noon).includes('直接查的还没开始记，记满'));
ok('占位：没满只报数，满了说清建不了新的、怎么腾；没有删除权限的说找谁', J(slotsText({ ...usage, used: 23, retired: 0 }, true)) === J({ full: false, text: '占了 23 个位置，最多 50 个' })
  && slotsText(usage, true).full && slotsText(usage, true).text === '50 个位置占满了（在用 48、已退役 2），建不了新的数据集。删掉不用的才腾得出来；已退役的也占位置，要先恢复再删。'
  && slotsText({ ...usage, retired: 0 }, false).text === '50 个位置占满了，建不了新的数据集。请有删除权限的人删掉不用的才腾得出来。');
const described = asActive({ datasets: [{ name: 'a', title: 'A', description: '  用途：对账\n来源：采集  ' }, { name: 'b', title: 'B', description: '   ' }, { name: 'c', title: 'C', description: 7 }] });
ok('在用清单：带出说明并去掉首尾空白；只有空白、不是文本都当没写', J(described?.map((d) => d.description)) === J(['用途：对账\n来源：采集', '', '']));
ok('说明列：只显示第一行，后面还有内容才加省略号', descriptionFirstLine('用途：对账\n来源：采集') === '用途：对账…' && descriptionFirstLine('用途：对账\r\n  \n') === '用途：对账' && descriptionFirstLine('一行') === '一行' && descriptionFirstLine('') === '');
ok('在用清单：应答不像样当读取出错，不显示成空', asActive(null) === null && asActive({ datasets: 'x' }) === null && asActive({ datasets: [{ title: '没名字' }] }) === null);
ok('在用清单：空数组就是没有', J(asActive({ datasets: [] })) === '[]');
const retired = asRetired({ datasets: [{ name: 'old', title: '旧', row_count: 2, data_bytes: 2048, revision: 3 }] });
ok('已退役清单：保留行数、占用、修订', retired?.[0]?.row_count === 2 && retired[0].data_bytes === 2048 && retired[0].revision === 3);
ok('已退役清单：缺行数或占用当读取出错', asRetired({ datasets: [{ name: 'old', title: '旧', data_bytes: 1, revision: 1 }] }) === null && asRetired({}) === null);

const good = { bench: 'b', dataset: 'old', title: '旧', rows: 2, bytes: 10, state: 'active', blockers: [], ticket: 't'.repeat(43), ticket_ref: 'rt-12345678', expires_at: 1000 };
ok('预检：没有阻断、有票和到期时刻', asPrecheck(good)?.ticket === good.ticket && asPrecheck(good)?.expires_at === 1000);
ok('预检：有票却没到期时刻，当不像样', asPrecheck({ ...good, expires_at: undefined }) === null);
ok('预检：有阻断又有票，当不像样（不给确认）', asPrecheck({ ...good, blockers: [{ kind: 'view', view: 'v', block: 0 }] }) === null);
const blocked = asPrecheck({ ...good, ticket: undefined, ticket_ref: undefined, expires_at: undefined, blockers: [{ kind: 'view', view: 'v', block: 0 }, { kind: 'report', dimension: 'weekly', reason: 'unresolvable' }] });
ok('预检：有阻断时没有票，阻断照原样保留', blocked?.ticket === null && blocked.expires_at === null && blocked.blockers.length === 2 && blocked.blockers[1].reason === 'unresolvable');
const safe = (f) => { try { return f(); } catch { return 'threw'; } };
ok('预检：阻断不是数组当不像样回 null（不抛错、不卡在加载）', [undefined, null, 'x', { kind: 'view' }].every((v) => safe(() => asPrecheck({ ...good, ticket: undefined, blockers: v })) === null));
ok('预检：阻断里有坏条目当不像样（不能当成没有阻断）', asPrecheck({ ...good, ticket: undefined, blockers: [{ kind: 'view' }, 7] }) === null);

ok('阻断说法：视图块从 1 数，写下一步', blockerText({ kind: 'view', view: 'sales', block: 0 }) === '视图「sales」第 1 个块在用它：先在视图里改指别的数据集或删掉这个块，再预检');
ok('阻断说法：报告绑定用到、解析不了分开说', blockerText({ kind: 'report', dimension: 'w' }).includes('现行绑定用到它') && blockerText({ kind: 'report', dimension: 'w', reason: 'unresolvable' }).includes('解析不了'));
ok('阻断说法：已退役、没退役、公共区', blockerText({ kind: 'state', reason: 'already_retired' }) === '它已经退役了，不用再退役' && blockerText({ kind: 'state', reason: 'not_retired' }) === '它没有退役，不用恢复' && blockerText({ kind: 'public_area', reason: 'public_area_not_retirable' }) === '公共区的数据集首版不能退役');
ok('阻断说法：别的数据集指着它，点名是哪一个', blockerText(asPrecheck({ ...good, ticket: undefined, blockers: [{ kind: 'dataset', dataset: 'lines' }] }).blockers[0]) === '数据集 lines 有一列指着它：先改掉那一列，再预检');
ok('阻断说法：认不出的照实写，仍是阻断', blockerText({ kind: 'job', reason: 'x' }).includes('job') && blockerText({ kind: 'job' }).includes('先处理'));

ok('占用：字节、KB、MB', bytesText(0) === '0 B' && bytesText(1023) === '1023 B' && bytesText(2048) === '2.0 KB' && bytesText(5 * 1024 * 1024) === '5.0 MB' && bytesText(200 * 1024) === '200 KB');

ok('确认检查：名字要一字不差（大小写、空格都算）', confirmProblem('old', 'Old', '理由') !== '' && confirmProblem('old', 'old ', '理由') !== '' && confirmProblem('old', 'old', '理由') === '');
ok('确认检查：理由不能只有空白，最多 500 字', confirmProblem('old', 'old', '   ') !== '' && confirmProblem('old', 'old', 'x'.repeat(501)) === '理由最多 500 个字' && confirmProblem('old', 'old', 'x'.repeat(500)) === '');

const id = newOperationId(new Uint8Array(16).fill(171));
ok('操作号：符合服务端写法（8～64 位字母数字、下划线、连字符）', /^[A-Za-z0-9_-]{8,64}$/.test(id) && id === 'op-' + 'ab'.repeat(16));
ok('凭据剩余：分:秒，过期回 null', ticketLeft(301_000, 1_000) === '5:00' && ticketLeft(60_500, 1_000) === '0:59' && ticketLeft(1_000, 1_000) === null && ticketLeft(0, 1_000) === null);

ok('没成：400、409 照服务端说', lifecycleError(400, { message: '确认需要复述数据集名' }) === '确认需要复述数据集名' && lifecycleError(409, { message: '预检凭据无效' }) === '预检凭据无效');
ok('没成：403 不透露台在不在，说要什么授予', lifecycleError(403, { error: 'forbidden' }).includes('专用授予'));
ok('没成：401、断网、429、未开数据视图各一句', lifecycleError(401, null) === '请先登录' && lifecycleError(0, null) === '连不上服务，稍后再试' && lifecycleError(429, null).includes('太多') && lifecycleError(404, { error: 'bench_views_off' }) === '这个实例没有开数据视图');
ok('没成：500 不透露原文', lifecycleError(500, { message: 'stack trace secret' }) === '这次没成，稍后再试');

// #1015 操作回执查询（对接 #1261 GET /dataset-operations/:operationId）
ok('操作号校验：空串、过短、含点或斜杠拒绝；合法 8～64 位（含前后空白裁剪）放行',
  operationIdProblem('') !== '' &&
  operationIdProblem('   ') !== '' &&
  operationIdProblem('op-1234') !== '' &&
  operationIdProblem('op.12345678') !== '' &&
  operationIdProblem('op/12345678') !== '' &&
  operationIdProblem('a'.repeat(65)) !== '' &&
  operationIdProblem('op-12345678') === '' &&
  operationIdProblem('  op-12345678  ') === '',
);

const goodReceipt = {
  bench: 'b',
  operation_id: 'op-1234567890abcdef',
  dataset: 'old_orders',
  action: 'retire',
  actor: 'user:alpha',
  reason: '合成退役',
  at: 1700000000000,
  state: 'retired',
  revision: 3,
  current_generation: true,
};
ok('历史回执解析：retire 与 restore 均原样保留字段',
  asOperationReceipt(goodReceipt)?.operation_id === goodReceipt.operation_id &&
  asOperationReceipt(goodReceipt)?.state === 'retired' &&
  asOperationReceipt(goodReceipt)?.current_generation === true &&
  asOperationReceipt({ ...goodReceipt, action: 'restore', state: 'active', current_generation: false })?.current_generation === false,
);
ok('历史回执解析：缺字段、非法动作/状态、非法操作号、非布尔代次或负修订一律回 null',
  [
    null,
    {},
    { ...goodReceipt, bench: '' },
    { ...goodReceipt, operation_id: 'bad.id' },
    { ...goodReceipt, dataset: '' },
    { ...goodReceipt, action: 'delete' },
    { ...goodReceipt, state: 'deleted' },
    { ...goodReceipt, actor: '' },
    { ...goodReceipt, reason: 123 },
    { ...goodReceipt, at: -1 },
    { ...goodReceipt, revision: -1 },
    { ...goodReceipt, revision: 1.5 },
    { ...goodReceipt, current_generation: 'yes' },
  ].every((bad) => asOperationReceipt(bad) === null),
);
ok('回执时间格式化：合法时间戳出 UTC，非法回破折号',
  receiptTimeText(1700000000000) === '2023-11-14 22:13:20 UTC' &&
  receiptTimeText(0) === '—' &&
  receiptTimeText(Number.NaN) === '—',
);
ok('回执查不到与无权提示：404 未命中、403 优先服务端说明并回落专用授予、400 照服务端、401/0/500 各一句不泄栈',
  receiptError(404, { message: '没有这条操作回执' }) === '没有这条操作回执' &&
  receiptError(404, { error: 'bench_views_off' }) === '这个实例没有开数据视图' &&
  receiptError(403, { message: '管理口令不能操作数据集生命周期' }) === '管理口令不能操作数据集生命周期' &&
  receiptError(403, { error: 'forbidden' }).includes('专用授予') &&
  receiptError(400, { message: '操作号写法不对，且不收查询参数' }) === '操作号写法不对，且不收查询参数' &&
  receiptError(401, null) === '请先登录' &&
  receiptError(0, null) === '连不上服务，稍后再试' &&
  receiptError(500, { message: 'sql stack secret' }) === '这次没成，稍后再试',
);
ok('历史回执归属台校验：传 expectedBench 时跨台回执一律回 null',
  asOperationReceipt(goodReceipt, 'b')?.bench === 'b' &&
  asOperationReceipt(goodReceipt, 'other-bench') === null,
);
{
  // 换台/重查/卸载时的在途应答防护：旧请求 signal 中止且晚到应答不落地
  const guard = createReceiptLookupGuard();
  const reqA = guard.start('bench-a');
  ok('回执守卫：新请求启动时为当前有效、signal 未中止', guard.isCurrent(reqA) && !reqA.signal.aborted);
  // 场景 1：同台连发第二次查询，旧请求被中止且失效
  const reqA2 = guard.start('bench-a');
  ok('回执守卫：发起第二次查询后，旧请求 signal 中止且晚到应答失效',
    reqA.signal.aborted && !guard.isCurrent(reqA) && !reqA2.signal.aborted && guard.isCurrent(reqA2),
  );
  // 场景 2：换台（effect 调用 cancel）后，原台在途请求被中止且晚到应答不落地
  guard.cancel();
  ok('回执守卫：换台/卸载 cancel 后，原台在途请求 signal 中止且晚到应答不落地',
    reqA2.signal.aborted && !guard.isCurrent(reqA2),
  );
  // 场景 3：切到台 B 后即便台 A 的旧 token 晚到，也不会覆盖台 B
  const reqB = guard.start('bench-b');
  ok('回执守卫：切到台 B 后仅台 B 当前请求有效，台 A 旧请求均无效',
    !guard.isCurrent(reqA) && !guard.isCurrent(reqA2) && guard.isCurrent(reqB),
  );
}
{
  // 最近操作号按台持久化（sessionStorage）：刷新后可回读，且不同台隔离、坏数据回 null
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); } };
  const op = { operationId: 'op-1234567890abcdef', dataset: 'old_orders', action: 'retire', outcome: 'unknown' };
  writeLastOperation('bench-a', op, storage);
  ok('最近操作号按台读写：本台可回读，他台互不串台，坏内容回 null',
    J(readLastOperation('bench-a', storage)) === J(op) &&
    readLastOperation('bench-b', storage) === null &&
    (() => { storage.setItem('wm:ds-last-op:bad', '{bad'); return readLastOperation('bad', storage) === null; })(),
  );
}

// #1287 编辑说明
ok('编辑说明：服务端明说能改才出按钮', mayDescribe({ can: { describe: true } }) === true
  && [null, {}, { can: {} }, { can: { describe: 'true' } }, { can: { describe: 1 } }, { can: { describe: false } }].every((b) => mayDescribe(b) === false));
ok('编辑说明：定义版本带进清单，没有版本号记 0（不给编辑）', J(asActive({ datasets: [{ name: 'a', version: 4 }, { name: 'b' }, { name: 'c', version: '4' }] }).map((d) => d.version)) === '[4,0,0]');
ok('编辑说明：提示插在光标处，不在行首先换行', J(insertHint('', 0, 0, '用途：')) === J({ text: '用途：', cursor: 3 })
  && J(insertHint('甲乙', 1, 1, '口径：')) === J({ text: '甲\n口径：乙', cursor: 5 })
  && J(insertHint('甲\n', 2, 2, '口径：')) === J({ text: '甲\n口径：', cursor: 5 })
  && J(insertHint('甲乙丙', 1, 2, '维护方：')) === J({ text: '甲\n维护方：丙', cursor: 6 }));
ok('编辑说明：超过 1000 字本地拦下，首尾空白不算', descriptionProblem('x'.repeat(1000)) === '' && descriptionProblem(`  ${'x'.repeat(1000)}\n`) === '' && descriptionProblem('x'.repeat(1001)) !== '' && descriptionProblem('') === '');
ok('编辑说明：版本对不上和没收到应答都只给刷新，别的错误可以接着改', describeError(409, { message: '数据集定义已经变了（现在是第 3 版），请刷新后再改' }).text === '数据集定义已经变了，请刷新后再改'
  && describeError(409, {}).stale === true && describeError(409, { message: '这个数据集已退役，不能改说明' }).text.includes('已退役') && describeError(0, null).stale === true
  && describeError(403, {}).stale === false && describeError(403, {}).text.includes('说明') && describeError(400, { message: '数据集说明最多 1000 个字符' }).text === '数据集说明最多 1000 个字符' && describeError(500, null).stale === false);

// #1287 走查：窄屏下没定宽的那一列不能被定宽列挤成 0 宽。读页面源码里两张表的定宽，核最小宽度 = 定宽之和 + 那一列的留宽，且页面确实把它接到 scroll.x
{
  const { DATASET_TABLE_MIN_WIDTH, DATASET_FLEX_MIN_WIDTH } = await import('../web/src/dataset-lifecycle-view.ts');
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../web/src/pages/BenchDatasets.tsx', import.meta.url), 'utf8');
  const tableOf = (source) => { const at = page.indexOf('dataSource={' + source + '}'); const end = page.indexOf(']} />', at); return at < 0 || end < 0 ? '' : page.slice(at, end); };
  const fixed = (block) => [...block.matchAll(/width: (\d+)/g)].reduce((s, m) => s + Number(m[1]), 0);
  const descUnsized = (block) => /title: '说明', dataIndex: 'description', ellipsis/.test(block), nameUnsized = (block) => /title: '名称', dataIndex: 'title', render/.test(block);
  const act = tableOf('shown'), ret = tableOf('retired');
  // 在用表的操作列按能不能编辑说明取两档宽度，两档各配一个最小宽度
  const op = /width: canDescribe \? (\d+) : (\d+)/.exec(act);
  ok('#1287 窄屏：在用表最小宽度 = 定宽列之和 + 说明留宽（操作列两档各算），并接到 scroll.x',
    op !== null && act.includes('scroll={{ x: canDescribe ? DATASET_TABLE_MIN_WIDTH.activeDescribe : DATASET_TABLE_MIN_WIDTH.active }}') && descUnsized(act) && DATASET_FLEX_MIN_WIDTH >= 160
      && DATASET_TABLE_MIN_WIDTH.activeDescribe === fixed(act) + Number(op[1]) + DATASET_FLEX_MIN_WIDTH
      && DATASET_TABLE_MIN_WIDTH.active === fixed(act) + Number(op[2]) + DATASET_FLEX_MIN_WIDTH, J({ fixed: fixed(act), op: op?.slice(1), min: DATASET_TABLE_MIN_WIDTH }));
  ok('#1287 窄屏：已退役表同样处理',
    ret.includes('scroll={{ x: DATASET_TABLE_MIN_WIDTH.retired }}') && nameUnsized(ret)
      && DATASET_TABLE_MIN_WIDTH.retired === fixed(ret) + DATASET_FLEX_MIN_WIDTH, J({ fixed: fixed(ret), min: DATASET_TABLE_MIN_WIDTH.retired }));
}

console.log(`dataset-lifecycle-page-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
