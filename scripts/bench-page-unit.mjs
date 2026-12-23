#!/usr/bin/env node
/** 视图台页面（/use/<卡片 id>）的纯函数单测（web/src/bench-page-view.ts）：入口应答怎么走、地址里的视图和筛选、表单没交上去时说什么。数据都是合成的。 */
import { BACKOFF_MS, POLL_MS, afterReload, canToggleReportOnly, nextDelay, pollAction, ENTRY_REFRESH_MIN_MS, ENTRY_TEXT, asEntry, entryOutcome, formError, pageTitle, paramsFromQuery, reloadOutcome, renameOutcome, shouldRefreshEntry, showFromCard, toQuery, toViewPath, viewFromQuery, visibleViewsOf } from '../web/src/bench-page-view.ts';
import { viewTocEntries } from '../web/src/page-toc-view.ts';
import { viewTitles } from '../web/src/market-view.ts';
import { viewChoices } from '../web/src/cockpit-bench-view.ts';
import { revealDelta } from '../web/src/view-tabs-scroll.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (x) => JSON.stringify(x);

const E = { bench: { slug: 'synth-wb', title: '合成台', workbench_id: 7 }, version: 3, title: '合成看板', default_view: 'board', views: [{ key: 'board', title: '看板' }, { key: 'rows', title: '明细' }] };

// 入口
ok('200 且形状对：进视图台页面', entryOutcome(200, E).kind === 'bench' && entryOutcome(200, E).entry.title === '合成看板');
ok('404：照原来打开卡片（不管 error 写的是什么）', entryOutcome(404, { error: 'bench_not_found' }).kind === 'card' && entryOutcome(404, null).kind === 'card' && entryOutcome(404, { error: 'bench_views_off' }).kind === 'card');
ok('401（没登录）、403（只带管理口令、跨站）也照原来打开卡片，不拦成「去登录」；5xx、断网读不到', entryOutcome(401, {}).kind === 'card' && entryOutcome(403, {}).kind === 'card' && entryOutcome(500, {}).kind === 'error' && entryOutcome(0, null).kind === 'error');
ok('200 但形状不对（没有视图、键重复、台名缺）：当读不到，不猜', entryOutcome(200, { ...E, views: [] }).kind === 'error' && entryOutcome(200, { ...E, views: [{ key: 'a', title: 'A' }, { key: 'a', title: 'B' }] }).kind === 'error' && entryOutcome(200, { ...E, bench: {} }).kind === 'error' && entryOutcome(200, null).kind === 'error');
ok('默认视图不在清单里：用第一份；标题缺了用台名', asEntry({ ...E, default_view: 'gone', title: '' }).default_view === 'board' && asEntry({ ...E, title: '' }).title === '合成台');

// 地址
const Q = (s) => new URLSearchParams(s);
ok('地址里的视图：认得的照用，认不出、没写的用默认', viewFromQuery(E, Q('v=rows')) === 'rows' && viewFromQuery(E, Q('v=nope')) === 'board' && viewFromQuery(E, Q('')) === 'board');
ok('路径里的页签优先于旧 query，直接打开不丢视图', viewFromQuery(E, Q('v=board'), 'rows') === 'rows');
ok('路径页签不认识时沿用默认，不被 query 偷换成另一份', viewFromQuery(E, Q('v=rows'), 'gone') === 'board');
ok('地址里的筛选：只收 p.<字段>，空值不算', J(paramsFromQuery(Q('v=rows&p.month=2026-11&p.site=&x=1&p.=y'))) === '{"month":"2026-11"}');
ok('写回地址：默认视图不写 v，筛选空值不写', toQuery(E, 'board', {}) === '' && toQuery(E, 'rows', { month: '2026-11', site: '' }) === '?v=rows&p.month=2026-11');
ok('写回再读回来是同一份（链接发给别人看到的一样）', (() => { const s = toQuery(E, 'rows', { month: '2026-11', 区域: '东 区' }); const q = Q(s.slice(1)); return viewFromQuery(E, q) === 'rows' && J(paramsFromQuery(q)) === J({ month: '2026-11', 区域: '东 区' }); })());
ok('路径地址与筛选往返：p.编码保留、没有多余v', (() => { const u = new URL(toViewPath(E, '7', 'rows', { month: '2026-11', 区域: '东 区', empty: '' }), 'https://example.invalid'); return u.pathname === '/use/7/rows' && !u.searchParams.has('v') && viewFromQuery(E, u.searchParams, 'rows') === 'rows' && J(paramsFromQuery(u.searchParams)) === J({ month: '2026-11', 区域: '东 区' }); })());
ok('路径形式的默认页签仍有自己的地址', toViewPath(E, '7', 'board', {}) === '/use/7/board');
ok('reports同名视图沿旧地址，报告页保留原路径', toViewPath({ ...E, views: [...E.views, { key: 'reports', title: '报告视图' }] }, '7', 'reports', { month: '2026-11' }) === '/use/7?v=reports&p.month=2026-11');
ok('标签页标题：视图标题和台名不同时带台名', pageTitle(E) === '合成看板 · 合成台' && pageTitle({ ...E, title: '合成台' }) === '合成台');

// 表单
ok('版本变了（409）：表单说页面过期', formError(409, { error: 'conflict', message: 'x' }).code === 'conflict');
ok('服务端说填得不对：原样带它的原因', J(formError(400, { error: 'invalid', message: '「件数」要是整数' })) === J({ code: 'invalid', message: '「件数」要是整数' }));
ok('不让交（403）给 forbidden，由表单块说；没登录、断网、别的：各一句人话', formError(401, null).message === '请先登录' && J(formError(403, { error: 'forbidden' })) === '{"code":"forbidden"}' && formError(0, null).message.includes('连不上') && formError(500, { error: 'internal', message: 'SQLITE_BUSY' }).message === '这次没交上去，稍后再试');
ok('入口没走到页面时的说法都不提「台」，猜不出卡片背后有没有台', Object.values(ENTRY_TEXT).every((t) => !t.includes('台') || t.includes('工作台市场')), JSON.stringify(ENTRY_TEXT));
ok('说法里没有开发用语、不露代号', [...Object.values(ENTRY_TEXT), ...[401, 0, 500, 413].map((s) => formError(s, { error: 'limit', message: 'raw' }).message)].every((t) => !/接口|字段|slug|bench|error|SQLITE|raw/i.test(t)));

// 改台名（#905）
ok('能不能改名：服务端说 true 才算；缺了、不是 true 都当不能', asEntry({ ...E, can: { rename: true } }).can.rename === true && asEntry({ ...E, can: { rename: 'yes' } }).can.rename === false && asEntry({ ...E, can: undefined }).can.rename === false && asEntry({ ...E, can: null }).can.rename === false);
ok('能不能看报告、能不能回应（报告第 1 步 PR D）：服务端说 true 才算；缺了、不是 true 都当不能', asEntry({ ...E, can: { reports: true, respond: true } }).can.reports === true && asEntry({ ...E, can: { reports: true, respond: true } }).can.respond === true && asEntry({ ...E, can: { reports: 'yes', respond: 1 } }).can.reports === false && asEntry({ ...E, can: { reports: 'yes', respond: 1 } }).can.respond === false && asEntry({ ...E }).can.reports === false);
ok('能不能进台的 MCP 授权页、能不能批（#904）：服务端说 true 才算；缺了、不是 true 都当不能', asEntry({ ...E, can: { mcp: true, mcp_decide: true } }).can.mcp === true && asEntry({ ...E, can: { mcp: true, mcp_decide: true } }).can.mcp_decide === true && asEntry({ ...E, can: { mcp: 'yes', mcp_decide: 1 } }).can.mcp === false && asEntry({ ...E, can: { mcp: 'yes', mcp_decide: 1 } }).can.mcp_decide === false && asEntry({ ...E }).can.mcp === false);
ok('数据集管理入口只认服务端明确许可：缺字段或类型不符不显示', asEntry({ ...E, can: { dataset_lifecycle: true } }).can.dataset_lifecycle === true && [false, 'true', 1, undefined].every(value => asEntry({ ...E, can: { dataset_lifecycle: value } }).can.dataset_lifecycle === false));
ok('改名成了：带回变没变和新名字', J(renameOutcome(200, { changed: true, bench: { title: '新名' } })) === J({ kind: 'ok', changed: true, title: '新名' }) && renameOutcome(200, { changed: false, bench: { title: '旧名' } }).changed === false);
ok('409：照服务端的说法；它没说就给一句默认的', J(renameOutcome(409, { error: 'conflict', message: '台的名字已经被改过了，先重新读一次再改' })) === J({ kind: 'conflict', text: '台的名字已经被改过了，先重新读一次再改' }) && renameOutcome(409, null).text.includes('重新读一次'));
ok('400 照服务端的说法；没登录、不让改、断网、别的各一句人话', renameOutcome(400, { message: '台的名字须为 1～64 个字符' }).text === '台的名字须为 1～64 个字符' && renameOutcome(401, null).text === '请先登录' && renameOutcome(403, {}).kind === 'error' && renameOutcome(0, null).text.includes('连不上') && renameOutcome(500, { message: 'raw' }).text === '这次没改成，稍后再试');
ok('200 但应答不像样：不当成了', renameOutcome(200, { changed: true }).kind === 'error');
ok('「重新读一次」取到了：输入框和 base 换成现在的名字', J(reloadOutcome({ ...E, bench: { ...E.bench, title: '别人改的' } })) === J({ title: '别人改的', type: 'info', text: '现在的名字是「别人改的」' }));
ok('「重新读一次」没取到（读不到、断网）：title 为 null，对话框里的输入不被覆盖，只说一句、还能再点', (() => { const o = reloadOutcome(null); return o.title === null && o.type === 'warning' && o.text.includes('输入框没动'); })());
ok('切回标签页重新取入口：离上一次不到 30 秒不取，满了才取', ENTRY_REFRESH_MIN_MS === 30_000 && !shouldRefreshEntry(1_000, 1_000 + 29_999) && shouldRefreshEntry(1_000, 1_000 + 30_000));

// #927 剩下的两处
const R = (card, extra = {}) => asEntry({ ...E, bench: { ...E.bench, card_title: card }, can: { rename: true }, ...extra });
ok('卡片名只在能改名时留着；不能改的入口里就算带了也去掉', R('合成卡片').bench.card_title === '合成卡片' && !('card_title' in asEntry({ ...E, bench: { ...E.bench, card_title: '合成卡片' } }).bench) && R(null).bench.card_title === null && !('card_title' in R(42).bench));
ok('「跟卡片同名」：卡片名和台名不同才出；同名、没卡片（null）、卡片名空、没给卡片名都不出', showFromCard(R('合成卡片')) && !showFromCard(R('合成台')) && !showFromCard(R(null)) && !showFromCard(R('')) && !showFromCard(asEntry({ ...E, can: { rename: true } })));
ok('「跟卡片同名」：不能改名的人永远不出（就算入口里带了卡片名，也不靠 asEntry 先去掉）', !showFromCard(asEntry({ ...E, bench: { ...E.bench, card_title: '合成卡片' }, can: { rename: false } })) && !showFromCard({ ...asEntry(E), bench: { ...E.bench, card_title: '合成卡片' }, can: { rename: false } }));

// 实时刷新（docs/task-graph-step1.md 第五节之六）
ok('回答：200 带游标或结果照常；200 却没有按临时失败重试；401、403、404、未开启停下；断网、5xx、409、429 重试', pollAction(200, undefined, true) === 'ok' && pollAction(200, undefined, false) === 'retry' && pollAction(401, undefined, true) === 'stop' && pollAction(403, undefined, true) === 'stop' && pollAction(404, undefined, true) === 'stop' && pollAction(503, 'bench_views_off', false) === 'stop' && pollAction(0, undefined, false) === 'retry' && pollAction(500, undefined, false) === 'retry' && pollAction(502, undefined, false) === 'retry' && pollAction(409, 'conflict', false) === 'retry' && pollAction(429, undefined, false) === 'retry');
ok('重新取数之后：取到就换上；自动刷新的后台取数临时失败留着旧图；手动或首次取数失败、任何时候停下都收起', afterReload('ok', true) === 'show' && afterReload('ok', false) === 'show' && afterReload('retry', true) === 'keep' && afterReload('retry', false) === 'collapse' && afterReload('stop', true) === 'collapse' && afterReload('stop', false) === 'collapse');
ok('间隔：平时 5 秒；连续失败按 5、10、20、40、60 秒退避，封顶 60 秒', POLL_MS === 5000 && nextDelay(0) === 5000 && J([1, 2, 3, 4, 5, 9].map(nextDelay)) === J([5000, 10000, 20000, 40000, 60000, 60000]) && BACKOFF_MS.length === 5);
{
  const { readFileSync } = await import('node:fs');
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const hook = read('../web/src/bench-change-poll.ts'), page = read('../web/src/pages/BenchPage.tsx'), panel = read('../web/src/components/cockpit/BenchViewPanel.tsx');
  ok('轮询：页面不可见就停、回来立刻问；上一轮没问完不并发再问；晚到的回答作废', /if \(gone \|\| busy \|\| document\.visibilityState !== 'visible'\) return;/.test(hook) && /finally \{ busy = false; \}/.test(hook) && /addEventListener\('visibilitychange'/.test(hook) && /removeEventListener\('visibilitychange'/.test(hook) && /const r = await getBenchChanges\(bench\);\s*if \(gone\) return;/.test(hook));
  ok('轮询：200 没游标按重试；停下就不再排；失败退避并标暂停；游标没变照常接着问', /pollAction\(r\.status, r\.error, typeof r\.cursor === 'string'\)/.test(hook) && /act === 'stop'\) \{ gone = true; cb\.current\.onStop/.test(hook) && /act === 'retry'\) \{ fail\(\); return; \}/.test(hook) && /const fail = \(\) => \{ failures\+\+; setPaused\(true\); schedule\(nextDelay\(failures\)\); \};/.test(hook) && /if \(r\.cursor === cursor\) \{ failures = 0; setPaused\(false\); schedule\(POLL_MS\); return; \}/.test(hook));
  ok('轮询：游标变了等后台取数的结果——停下不再问、临时失败退避、取到了（游标没变也）接着问，不会永久失活', /const got = await cb\.current\.onChanged\(\);\s*if \(gone\) return;\s*if \(got === 'stop'\) \{ gone = true; return; \}\s*if \(got === 'retry'\) \{ fail\(\); return; \}\s*failures = 0; setPaused\(false\); schedule\(POLL_MS\);/.test(hook));
  ok('台页面：只在当前结果对应当前视图和筛选、没在取数时轮询；停下时作废在途取数并收起旧结果；暂停有提示', /active: s\.phase === 'ok' && s\.requestKey === key && !refreshing/.test(page) && /onStop: \(status, error\) => \{ seq\.current\+\+; setS\(/.test(page) && /data-testid="bench-page-poll-paused"/.test(page));
  ok('台页面：自动刷新走后台取数，按 afterReload 换上（放在过渡里，大视图重画时页面照常能点）、留着或收起', /onChanged: \(\) => load\(true\)/.test(page) && /async \(background = false\): Promise<PollAction>/.test(page) && /const next = afterReload\(act, background\);\s*(?:\/\/[^\n]*\s*)?if \(next === 'show'\) \{ startTransition\(\(\) => \{ setRefreshing\(false\); setS\(\{ phase: 'ok',/.test(page) && /\}\); return act; \}\s*setRefreshing\(false\);\s*if \(next === 'collapse'\) setS\(/.test(page));
  ok('驾驶舱面板：同样只在结果对应当前台、视图、筛选且没在取数时轮询', /const reqKey = JSON\.stringify\(\[refItem\.bench, refItem\.view, key\]\)/.test(panel) && /requestKey: JSON\.stringify\(\[refItem\.bench, refItem\.view, key\]\)/.test(panel) && /active: s\.phase === 'ok' && s\.requestKey === reqKey && !fetching/.test(panel) && /setFetching\(true\); void load\(\);/.test(panel) && /if \(mine !== seq\.current\) return 'ok';[^\n]*\n\s*setFetching\(false\);/.test(panel));
  ok('驾驶舱面板：停下时作废在途取数、叫页签清掉这份结果；后台取数临时失败留着旧图也不清', /onStop: \(status, error\) => \{ seq\.current\+\+; setFetching\(false\); onLoaded\?\.\(refItem\.i, null\); setS\(/.test(panel) && /onChanged: \(\) => load\(true\)/.test(panel) && /const next = afterReload\(act, background\);\s*if \(next === 'keep'\) return act;\s*const got = next === 'show'/.test(panel) && /data-testid="ck-bench-view-poll-paused"/.test(panel));
}

// #1237 仅供报告取数的页签与块：读者默认隐藏，有台管理权可切「显示全部（含取数块）」
{
  const mgrEntry = asEntry({
    ...E,
    default_view: 'board',
    views: [{ key: 'src', title: '报告取数', report_only: true }, { key: 'board', title: '看板' }, { key: 'rows', title: '明细' }],
    has_report_only: true,
    can: { rename: false, manage_views: true },
  });
  const readerEntry = asEntry({
    ...E,
    default_view: 'board',
    views: [{ key: 'src', title: '报告取数', report_only: true }, { key: 'board', title: '看板' }],
    has_report_only: true,
    can: { rename: false, manage_views: false },
  });
  ok('取数页签：无论读者还是管理员，默认页签清单都隐藏 report_only 页签；管理视图切开后显示全部并保留标记',
    J(visibleViewsOf(mgrEntry, false).map((v) => v.key)) === J(['board', 'rows'])
    && J(visibleViewsOf(mgrEntry, true).map((v) => [v.key, !!v.report_only])) === J([['src', true], ['board', false], ['rows', false]])
    && J(visibleViewsOf(readerEntry, true).map((v) => v.key)) === J(['board']));
  const invalidDefaultEntry = asEntry({
    ...E,
    default_view: 'nonexistent',
    views: [{ key: 'src', title: '报告取数', report_only: true }, { key: 'board', title: '看板' }, { key: 'rows', title: '明细' }],
    has_report_only: true,
    can: { rename: false, manage_views: true },
  });
  ok('取数页签地址解析：默认状态下直接访问 report_only 路径回落到默认正式页签；服务端 default_view 非法时也落到首个公开页签而非 report_only；管理员切开后可正常打开',
    viewFromQuery(mgrEntry, Q(''), 'src', false) === 'board'
    && viewFromQuery(invalidDefaultEntry, Q(''), undefined, false) === 'board'
    && viewFromQuery(mgrEntry, Q(''), 'src', true) === 'src'
    && viewFromQuery(readerEntry, Q('v=src'), undefined, true) === 'board');
  ok('切换开关资格：只有 can.manage_views 且存在 report_only 内容时才显示',
    canToggleReportOnly(mgrEntry)
    && !canToggleReportOnly(readerEntry)
    && !canToggleReportOnly(asEntry({ ...E, can: { manage_views: true } })));
  const tocBlocks = [
    { type: 'stat', title: '一' },
    { type: 'stat', title: '二' },
    { type: 'stat', title: '三' },
    { type: 'table', title: '隐藏取数', report_only: true },
  ];
  ok('本页目录：默认隐藏 report_only 块不进目录；切开后恢复并保留原锚点序号',
    viewTocEntries(tocBlocks, false).length === 0
    && J(viewTocEntries(tocBlocks, true).map((t) => [t.key, t.title])) === J([['b0', '一'], ['b1', '二'], ['b2', '三'], ['b3', '隐藏取数']]));
  const docBody = { view: { content: { views: [{ key: 'board', title: '看板' }, { key: 'src', title: '报告取数', report_only: true }] } } };
  ok('详情页视图名与驾驶舱可选视图均自动过滤 report_only 页签',
    J(viewTitles(200, docBody)) === J(['看板'])
    && J(viewChoices(200, docBody).views.map((v) => v.key)) === J(['board']));
}

// #1443 页签条：把当前页签滚进来要做到「挪一次就稳」，组件在尺寸变化时会反复调它
{
  const strip = { left: 160, right: 216 };
  const moved = (tab, by) => ({ left: tab.left - by, right: tab.right - by });
  const settle = (tab) => { const first = revealDelta(strip, tab); return [first, revealDelta(strip, moved(tab, first))]; };
  ok('页签条：本来就看得见的不挪', revealDelta(strip, { left: 170, right: 200 }) === 0);
  ok('页签条：左边出界往回挪、右边出界往前挪', revealDelta(strip, { left: 150, right: 190 }) === -10 && revealDelta(strip, { left: 200, right: 240 }) === 24);
  ok('页签比条还宽（390 视口：条 56、页签 64）：靠左显示开头，挪完再算是 0', J(settle({ left: 168, right: 232 })) === '[8,0]' && J(settle({ left: 160, right: 224 })) === '[0,0]' && J(settle({ left: 152, right: 216 })) === '[-8,0]',
    J([settle({ left: 168, right: 232 }), settle({ left: 160, right: 224 }), settle({ left: 152, right: 216 })]));
  const unstable = [];
  for (let left = 60; left <= 320; left += 4) for (const width of [10, 40, 55, 56, 57, 64, 120]) { const [, again] = settle({ left, right: left + width }); if (again !== 0) unstable.push([left, width, again]); }
  ok('页签条：任何位置和宽度，挪一次之后都不再动', unstable.length === 0, J(unstable.slice(0, 4)));
}

console.log(`\nbench-page-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
