#!/usr/bin/env node
/** 工作台市场页的纯函数单测（web/src/market-view.ts）：三个来源合成卡片、分类计数、读不到和空着时怎么说。数据都是合成的。 */
import { readFileSync } from 'node:fs'
import { createDirectoryCache, flowDirectory, findFlows, flowLink, nodeLink, flowQuestions, deliveryPoints } from '../web/src/process-directory.ts';
import { combineEntrances } from '../web/src/market-view.ts';
import { methodEntry } from '../web/src/process-terms.ts';
import { assetCatalog, assetLinks } from '../web/src/process-links.ts';
import { TOPICS_MAX, inTopic, topicsOf, COPY_PURPOSE_EXTRA, copyWorkbenchInitial, PURPOSE_PLACEHOLDER, PURPOSE_REQUIRED, purposeProblem, purposeRules, directoryCards, menuCockpits, isTestOrDemo, needsDescription, workbenchListParams, shouldWarnMissingDescription, MISSING_DESCRIPTION_HINT, NO_DESCRIPTION, reviewerLabel, sizeLabel, skillFileOf, skillHref, skillLink, skillOf, skillProblem, skillSlugs, skillVersionHistory, skillVersionsOf, benchSlugFor, viewTitles, PAGE_ROWS, sectionsOf, connectorCards, detailProblem, filterCards, findViews, viewIndexOf, manageHref, searchEmptyText, tabsFor, workbenchIdOf, cardsOf, emptyText, healthLabel, initialOf, runningBySlug, skillCards, sopCards, sourceProblem, tabFromQuery, usableIcon, workbenchCards } from '../web/src/market-view.ts';
import { PAGE_SIZE, PAGING, paging } from '../web/src/paging.ts'

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };
const J = (x) => JSON.stringify(x);

const wb = (id, name, more = {}) => ({ id, name, url: 'http://wb.example/', type: 'web', icon: '', description: '', category: '', tags: [], enabled: true, last_status: 'up', sort: 0, ...more });
const sop = (slug, more = {}) => ({ id: 1, slug, title: slug, description: '', created_by: '', active_version: 1, status: 'published', kind: 'sop', versions: [], ...more });
const skill = (slug, more = {}) => ({ slug, name: slug, layer: 1, layer_name: '业务角色', family_parent: '', description: '', legacy: false, versions: 1, active_version: 1, ...more });

// 头一个字、图标
ok('头一个字：汉字、英文转大写、emoji 不切坏；空的给一个点', initialOf('合成台') === '合' && initialOf('alpha') === 'A' && initialOf('🧪实验') === '🧪' && initialOf('  ') === '·');
ok('图标：emoji 直接用；网址、英文图标名、长串、非字符串都不用', usableIcon('💹') === '💹' && usableIcon('https://x/a.png') === null && usableIcon('AppstoreOutlined') === null && usableIcon('很长的一串文字') === null && usableIcon(3) === null && usableIcon('') === null);
ok('健康：在线、离线、待对应、还没检查过；认不出的当还没检查过', healthLabel('up') === '在线' && healthLabel('down') === '离线' && healthLabel('pending') === '待对应' && healthLabel('unknown') === '还没检查过' && healthLabel('weird') === '还没检查过');

// 工作台
const wbs = workbenchCards([wb(2, '乙台', { sort: 1 }), wb(1, '甲台', { icon: '💹', category: '分类一', tags: ['a', '', 'b', 'c', 'd'], last_status: 'down' }), wb(3, '停用台', { enabled: false }), { id: 'x', name: 'bad' }, null]);
ok('工作台：停用的、形状不对的不列；按 sort 再按名字排', J(wbs.map((c) => c.name)) === '["甲台","乙台"]', J(wbs.map((c) => c.name)));
ok('工作台：图标、分类、标签最多三个、健康、去处 /use/<id>、「打开」', wbs[0].icon === '💹' && !wbs[0].initial && wbs[0].caption === '分类一' && J(wbs[0].tags) === '["a","b","c"]' && wbs[0].usage === '离线' && wbs[0].href === '/use/1' && wbs[0].action === '打开');
ok('工作台：没有图标用名字的头一个字', wbs[1].icon === '乙' && wbs[1].initial === true);
const checked = workbenchCards([wb(5, '有检测', { last_status: 'down', last_checked_at: '2026-11-11 10:00:00' }), wb(6, '空检测', { last_status: 'down', last_checked_at: '  ' }), wb(7, '在线的', { last_status: 'up', last_checked_at: '2026-11-11 10:00:00' })]);
const checkedOf = (name) => checked.find((c) => c.name === name);
ok('工作台：不在线的写状态，带最近一次检测时间（页面接相对时间）；空的不带', checkedOf('有检测').usage === '离线' && checkedOf('有检测').checkedAt === '2026-11-11 10:00:00' && !('checkedAt' in checkedOf('空检测')));
ok('工作台：在线的、巡检关着的不写状态，卡片上只说要人知道的', checkedOf('在线的').usage === '' && !('checkedAt' in checkedOf('在线的')) && workbenchCards([wb(8, '关着巡检')], '', true)[0].usage === '');
ok('工作台：应答不是数组按空处理，不抛', workbenchCards({ error: 'x' }).length === 0 && workbenchCards(null).length === 0);

// 流程
const running = runningBySlug([{ sop_slug: 'p-a', status: 'running' }, { sop_slug: 'p-a', status: 'running' }, { sop_slug: 'p-a', status: 'finished' }, { sop_slug: 7, status: 'running' }, null]);
ok('在办：只数 running，按流程分', running.get('p-a') === 2 && running.size === 1);
ok('在办：应答不是数组就是空的', runningBySlug({}).size === 0);
const sops = sopCards([sop('p-b', { title: '乙流程', active_version: 3 }), sop('p-a', { title: '甲流程', description: ' 说明 ' }), sop('draft', { status: 'draft' }), sop('old', { status: 'deprecated' }), sop('task-center', { title: '任务中心' })], running);
ok('流程：只列已发布的；草稿、停用的、任务中心的录入模板不进市场', J(sops.map((c) => c.name)) === '["甲流程","乙流程"]', J(sops.map((c) => c.name)));
ok('流程：版本、在办数（没有在办的不写）、去处 /sops/<slug>', sops[1].caption === '第 3 版' && sops[0].usage === '在办 2 件' && sops[1].usage === '' && sops[0].href === '/sops/p-a' && sops[0].description === '说明');
ok('流程：在办数读不到时不写，不说成 0', sopCards([sop('p-a')], null)[0].usage === '');
ok('流程：slug 里的怪字符编码进地址', sopCards([sop('a b')], null)[0].href === '/sops/a%20b');
ok('市场不生成流程的执行地址', sops.length > 0 && sops.every(s => !('run' in s)));
ok('只有明确提供流程图的版本显示图入口', sopCards([sop('a', { has_process_map: true })], null)[0].processMap === true
  && !sopCards([sop('b', { has_process_map: 'true' })], null)[0].processMap && !sops[0].processMap);

// 一份规程可以支撑两个业务，多份规程也可以共同交付同一个业务。
{
  const ship = { key: 'ship', title: '交付', nodes: ['send'], output: '签收单' };
  const review = { key: 'review', title: '复审', nodes: ['review'] };
  const cards = sopCards(['a', 'b', 'c', 'old', 'legacy', 'stale', 'plain'].map(slug =>
    sop(slug, { has_process_map: slug !== 'plain', description: slug === 'b' ? '机柜扭矩复核' : '' })), null);
  const defs = new Map(cards.map(c => {
    const slug = c.sop.slug;
    const work = [{ key: 'pack', title: '清点', after: [], business: ['send'] }];
    const business = [{ key: 'send', title: '送交', after: [], output: '签收单' }];
    const rows = [slug === 'c' ? { ...ship, output: '另一个交付物' } : ship];
    if (slug === 'b') {
      work.push({ key: 'torque', title: '扭矩复核', after: ['pack'], business: ['review'] });
      business.push({ key: 'review', title: '复审确认', after: ['send'] });
      rows.push(review);
    }
    const catalog = ['old', 'legacy'].includes(slug) ? undefined : { business: rows };
    const process_map = slug === 'plain' ? undefined : { goal: '确认交付', business, work, catalog };
    return [c.key, { slug, version: 1, active_version: slug === 'stale' ? 2 : 1, status: 'published',
      steps: [{ key: 'count', title: '数量检查' }], process_map }];
  }));
  const cache = createDirectoryCache();
  const mapped = cards.find(c => c.sop.slug === 'a'), good = defs.get(mapped.key);
  cache.save(mapped, good);
  ok('相同版本和读图范围能复用，另一市场页取不到', cache.get({ ...mapped }) === good
    && !createDirectoryCache().get(mapped));
  ok('换版、换规程、换读图范围都不能复用', !cache.get({ ...mapped, sop: { ...mapped.sop, version: 2 } })
    && !cache.get({ ...mapped, sop: { ...mapped.sop, slug: 'other' } })
    && !cache.get({ ...mapped, processMap: false }));
  cache.clear();
  ok('手动重读可丢掉已读定义', !cache.get(mapped));
  for (const changes of [{ version: 2 }, { active_version: 2 }, { slug: 'other' }, { status: 'draft' },
    { steps: null }, { process_map: null }, { process_map_error: 'unavailable' }]) {
    cache.save(mapped, { ...good, ...changes });
    ok('无效定义不进入目录缓存 ' + Object.keys(changes)[0], !cache.get(mapped));
  }
  const items = flowDirectory(cards, defs);
  const all = findFlows(items, '');
  const shared = all.business.find(e => e.name === '交付' && e.output === '签收单');
  ok('目录按完整业务计数，未声明标识或交付物冲突时分别保留', all.business.length === 5
    && shared.sources.length === 2 && items.get('sop-b').related.length === 2 && all.work.length === 7);
  ok('从工作行点共享的业务，回到该行的图', flowLink(shared, all.matches, items.get('sop-b'))
    === '/sops/b?tab=process&node=business.send&v=1');
  ok('已切版或无关联的工作流程不冒充业务流程', items.get('sop-stale').unavailable
    && !items.get('sop-stale').related.length && !items.get('sop-plain').unavailable && !items.get('sop-plain').related.length);
  const part = findFlows(items, '  扭矩复核  ');
  ok('标题和说明也含搜索词时优先匹配步骤，跨层定位不串到其他业务',
    flowLink(items.get('sop-b'), part.matches).endsWith('node=work.torque&v=1')
    && flowLink(part.business.find(e => e.name === '复审'), part.matches).endsWith('node=business.review&v=1')
    && part.business.length === 1 && part.work.length === 1);
  const reverse = findFlows(items, '复审确认');
  ok('按业务节点找工作步骤，沿支撑关系只走一层', reverse.work.length === 1 && reverse.business.length === 1
    && flowLink(reverse.work[0], reverse.matches).endsWith('node=work.torque&v=1'));
  const plain = findFlows(items, '数量检查');
  ok('没有图的流程也能定位同版步骤', plain.business.length === 0 && plain.work.length === 1
    && flowLink(plain.work[0], plain.matches) === '/sops/plain?tab=definition&step=count&v=1');
}

// 两侧都可见且确实指向同一规程时才整合。保留工作台分类的独立入口。
{
  const origin = 'https://market.example';
  const bench = (url, more) => workbenchCards([wb(9, '工具别名', { url, tags: ['装箱'], ...more })], origin);
  const flow = sopCards([sop('pack', { title: '包装', workbench_id: 9 })], null);
  const correct = bench('/sop/pack/');
  const one = combineEntrances([...correct, ...flow]);
  ok('整合入口，保留流程与原工作台详情，分类数据不变', one.length === 1 && one[0].href === '/sops/pack'
    && one[0].workbench?.href === '/use/9' && !flow[0].workbench && correct[0].kind === '工作台');
  ok('工作台原名、主题与标签仍能查到同一流程', filterCards(one, '工具别名').length === 1
    && filterCards(one, '装箱').length === 1 && inTopic(one[0], '装箱'));
  ok('本站完整地址与路径都能核对', combineEntrances([...flow, ...bench(origin + '/sop/pack/')]).length === 1);
  ok('同名异址、非本站、带参数、台号不同都保留', ['/sop/other/', 'https://other.example/sop/pack/', '/sop/pack/?run=1', '/use/9']
    .every(url => combineEntrances([...bench(url, { name: '包装' }), ...flow]).length === 2)
    && combineEntrances([...correct, ...sopCards([sop('pack', { workbench_id: 10 })], null)]).length === 2);
  ok('过滤掉演示或停用项，单边入口不消失', combineEntrances(directoryCards([...correct, { ...flow[0], testDemo: true }], false, false))[0] === correct[0]
    && !combineEntrances([...bench('/sop/pack/', { enabled: false }), ...flow])[0].workbench);
}
{
  const node = (key, after = [], more = {}) => ({ key, title: key, after, input: '领用单', rule: '成对核对',
    output: '清单' + key, method: '分件核验', owner: '装配岗', ...more });
  const graph = { goal: '按时组装', business: [node('order'), node('approve', ['order'], { pending: '由谁签收' })],
    work: [node('parts', [], { business: ['order'] }), node('one', ['parts'], { pending: '图纸版本', business: ['approve'] }),
      node('two', ['parts'], { business: ['approve'], method: '分件核验细则' })] };
  const cards = sopCards([sop('kit', { has_process_map: true })], null);
  const data = { process_map: graph, steps: [], slug: 'kit', version: 1, active_version: 1, status: 'published' };
  const entries = flowDirectory(cards, new Map([['sop-kit', data]]));
  const exact = findFlows(entries, '', '分件核验');
  const workHits = exact.matches.get('sop-kit');
  ok('反查方法只认完整引用，保留全部命中和同版定位', exact.business.length === 1 && exact.work.length === 1
    && workHits.length === 2 && nodeLink('work', workHits[1]).endsWith('node=work.one&v=1'));
  ok('按输入、责任人、规则、方法、待确认文字查找，普通关键词允许部分匹配',
    ['领用单', '装配岗', '成对核对', '分件', '待确认', '图纸版本'].every(q => findFlows(entries, q).work.length === 1)
    && findFlows(entries, '分件').matches.get('sop-kit').length === 3
    && !findFlows(entries, '', '分件').work.length);
  const points = deliveryPoints(graph.work);
  ok('并行末端分别列结果，来源由依赖确定，与数组顺序无关', points.start[0].key === 'parts'
    && J(points.end.map(n => n.key)) === J(['one', 'two']) && deliveryPoints(graph.work.slice().reverse()).start[0].key === 'parts');
  ok('待确认按版本和节点汇总，两层分别可追溯', J(flowQuestions(entries).map(x => x.node.pending).sort()) === J(['图纸版本', '由谁签收'].sort())
    && !flowQuestions(flowDirectory(cards, new Map([['sop-kit', { ...data, active_version: 2 }]]))).length);
  const term = { term: '分件核验', id: 9, domain_id: 3, definition: '逐件与清单比对' };
  const tree = entries => ({ meta_domains: [{ id: 'meta', status: 'active' }],
    domains: [{ meta_domain_id: 'meta', id: 3, knowledge: entries }] });
  ok('从词条编号反查时核对有效范围，同名歧义或已撤回均不引用',
    methodEntry(tree([term]), 9)?.term === term.term && !methodEntry(tree([term]), 2)
    && !methodEntry(tree([term, { ...term, id: 10 }]), 9)
    && !methodEntry(tree([{ ...term, status: 'withdrawn' }]), 9));
  const origin = 'https://market.example';
  const front = workbenchCards([wb(11, '登记台', { url: '/sop/kit/' }), wb(12, '核对台'), wb(13, '核对台'),
    wb(14, '停用台', { enabled: false })], origin);
  const flows = sopCards([sop('kit', { has_process_map: true, workbench_id: 11 }),
    sop('retired', { status: 'deprecated', workbench_id: 12 })], null);
  const linked = { ...data, process_map: { ...graph,
    business: [node('order', [], { workbench_ids: [12] }), graph.business[1]],
    work: [node('parts', [], { business: ['order'], workbench_ids: [12, 14] }), graph.work[1],
      { ...graph.work[2], workbench_ids: [13] }] } };
  const related = (focus, d = linked, entries = [term], benches = front) =>
    assetLinks(focus, flows, benches, new Map([['sop-kit', d]]), tree(entries));
  const bench = id => ({ kind: 'bench', id });
  const knowledge = { kind: 'term', id: term.id, term: term.term };
  const current = { kind: 'flow', lane: 'work', sources: [{ slug: 'kit', version: 1, keys: ['parts'] }] };
  const scope = focus => assetCatalog(focus, [sop('kit'), sop('show', { title: '流程（演示）' }), sop('invalid', { active_version: 0 })],
    [wb(11, '登记台'), wb(12, '【测试】工作台'), wb(13, '停用台', { enabled: false }), wb(14, '状态不明', { enabled: undefined })], origin);
  ok('查询按市场默认隐藏演示，只接受已启用台和有效版本', scope(knowledge).flows.length === 1
    && scope(knowledge).benches.length === 1 && scope(bench(12)).flows.length === 2
    && scope({ ...current, demo: true }).benches.length === 2);
  const row = related(current).groups[0].rows[0];
  ok('工作节点只到该节点可见台的详情与唯一有效词条', row.href === '/sops/kit?tab=process&node=work.parts&v=1'
    && row.knowledge.href === '/knowledge-tree?entry=9' && J(row.benches) === J([{ name: '核对台', href: '/market/wb/12' }])
    && !J(related(current)).includes('停用台') && related(current).warnings.length === 1);
  const support = related(bench(12)).groups;
  const catalog = { business: [
    { key: 'assemble', title: '组装领用', nodes: ['order'] },
    { key: 'verify', title: '结果核实', nodes: ['approve'] },
  ] };
  const listed = { ...linked, process_map: { ...linked.process_map, catalog } };
  ok('反查按节点列出所属业务流程，工作步骤只取明确支撑的业务', [bench(12), current].every(focus =>
    related(focus, listed).groups[0].rows.every(r => J(r.business) === J(['组装领用'])))
    && J(related(bench(13), listed).groups[0].rows[0].business) === J(['结果核实']));
  ok('台号反查保留两层定位，不串同名台和同版其他步骤', support.length === 1 && support[0].registered.href === '/market/wb/11'
    && J(support[0].rows.map(r => r.name)) === J(['order', 'parts']) && support[0].rows.every(r => r.knowledge.href.endsWith('=9'))
    && !related(bench(14)).groups.length && !related(bench(17)).groups.length);
  const refs = related(knowledge).groups[0].rows;
  ok('词条反查只列原节点的台，不把同版其他台当作引用者', refs.length === 4
    && refs.flatMap(r => r.benches).every(t => t.href === '/market/wb/12') && !refs.some(r => r.name === 'two'));
  ok('登记台须同时符合登记号、同源路径与规程标识', related(bench(11)).groups[0].rows.length === 5
    && !related(bench(11), linked, [term], workbenchCards([wb(11, '错误台', { url: '/sop/other/' })], origin)).groups.length);
  ok('重名、改名、撤回不串联，方法保留原文而不跳转',
    !related(knowledge, linked, [term, { ...term, id: 10 }]).groups.length
    && !related(knowledge, linked, [{ ...term, term: '名称变化' }]).groups.length
    && !related(knowledge, linked, [{ ...term, status: 'withdrawn' }]).groups.length
    && !related(current, linked, []).groups[0].rows[0].knowledge && related(current, linked, []).groups[0].rows[0].method === term.term);
  ok('旧版、隐藏、损坏或缺失的图都不反查', [{ active_version: 2 }, { version: 2 }, { slug: 'other' },
    { status: 'draft' }, { process_map_error: 'bad' }, { process_map: undefined }].every(change => {
    const result = related(bench(12), { ...linked, ...change });
    return result.warnings.length && !result.groups.length;
  }) && !related({ ...current, sources: [{ slug: 'kit', version: 2 }] }).groups.length);
  const plain = sopCards([sop('kit', { workbench_id: 11 })], null);
  const direct = assetLinks(bench(11), plain, front, new Map([['sop-kit', linked]]), tree([term]));
  ok('无图仍支持登记台和原定义互查，不借旧图补方法', !direct.groups[0].rows.length
    && direct.groups[0].href === '/sops/kit?tab=definition&v=1');
  const failed = related(bench(11), { ...linked, process_map_error: 'bad' });
  ok('图读取失败仍保留已核实的登记关系，并提示重试', failed.warnings.length > 0
    && failed.groups[0]?.registered?.href === '/market/wb/11' && !failed.groups[0].rows.length);
}

// 技能
const sks = skillCards([skill('s-2', { name: '乙技能', layer: 2, layer_name: '开发运维', family_parent: '族一', legacy: true, versions: 3 }), skill('s-1', { name: '甲技能' }), skill('s-0', { versions: 0 })]);
ok('技能：没有版本的不列；按层再按名字排', J(sks.map((c) => c.name)) === '["甲技能","乙技能"]', J(sks.map((c) => c.name)));
ok('技能：层、族和「旧版」标签、版本数、「查看」', sks[1].caption === '开发运维' && J(sks[1].tags) === '["族一","旧版"]' && sks[1].usage === '3 个版本' && sks[1].action === '查看' && sks[1].href === '/market/skill/s-2');
ok('技能：应答是 { items } 也认；别的形状按空', skillCards({ items: [skill('s-1')] }).length === 1 && skillCards({ error: 'x' }).length === 0);

// 标签行、说明
ok('没有说明的卡片写待补说明，不补造业务内容', NO_DESCRIPTION === '待补说明');
ok('#1288 只有工作台卡片缺说明才标黄；流程/技能/连接器保持中性占位（连接器说明恒为空串）', shouldWarnMissingDescription({ kind: '工作台', description: '' }) && shouldWarnMissingDescription({ kind: '工作台', description: '   ' }) && !shouldWarnMissingDescription({ kind: '工作台', description: '用途：有说明' }) && !shouldWarnMissingDescription({ kind: '流程', description: '' }) && !shouldWarnMissingDescription({ kind: '技能', description: '' }) && !shouldWarnMissingDescription({ kind: '连接器', description: '' }));
ok('#1288 缺说明的标黄提示点名四件事，且只对缺说明的卡片成立', MISSING_DESCRIPTION_HINT.includes('用途') && MISSING_DESCRIPTION_HINT.includes('数据来源') && MISSING_DESCRIPTION_HINT.includes('谁维护') && MISSING_DESCRIPTION_HINT.includes('更新方式')
  && needsDescription({ description: '' }) && needsDescription({ description: NO_DESCRIPTION }) && !needsDescription({ description: MISSING_DESCRIPTION_HINT }));

// 分类与关键词过滤
const all = [...wbs, ...sops, ...sks];
ok('分类：全部原样，别的只留那一类', cardsOf(all, '全部').length === 6 && cardsOf(all, '流程').length === 2 && cardsOf(all, '流程').every((c) => c.kind === '流程'));
ok('关键词过滤：按名字、小字、说明、标签大小写不敏感匹配；空串原样返回', filterCards(all, '').length === 6 && filterCards(all, '  ').length === 6 && J(filterCards(all, '分类一').map((c) => c.name)) === '["甲台"]' && J(filterCards(all, '族一').map((c) => c.name)) === '["乙技能"]' && J(filterCards(all, '说明').map((c) => c.name)) === '["甲流程"]' && filterCards(all, '不存在的词').length === 0);
ok('搜索无结果说法：写清搜的词与当前分类', searchEmptyText('采购', '全部') === '没有找到含「采购」的条目。' && searchEmptyText('采购', '工作台') === '没有找到含「采购」的工作台。');
ok('地址里的分类：认得的照用（连接器也认，不是管理员时页面再落「全部」），认不出、没写的当全部', tabFromQuery('技能') === '技能' && tabFromQuery('连接器') === '连接器' && tabFromQuery('乱写') === '全部' && tabFromQuery(null) === '全部');
ok('卡片的 key 各不相同', new Set(all.map((c) => c.key)).size === all.length);

// 说法
ok('读不到：401 请先登录、403 不能查看、404 没上线、500 和断网读不到', sourceProblem('工作台', { status: 401, body: {} }).text.startsWith('请先登录') && sourceProblem('流程', { status: 403, body: {} }).text === '你的账号现在不能查看流程。' && sourceProblem('技能', { status: 404, body: {} }).type === 'info' && sourceProblem('技能', { status: 500, body: {} }).text === '读不到技能，稍后再试。' && sourceProblem('工作台', { status: 0, body: null }).type === 'warning');
ok('读到了、还没读：没有说法', sourceProblem('工作台', { status: 200, body: [] }) === null && sourceProblem('工作台', null) === null);
ok('空着：每一类说为什么空、下一步做什么；工作台对管理员指到「管理工作台」', emptyText('工作台', true).includes('管理工作台') && !emptyText('工作台', false).includes('管理工作台') && emptyText('流程', false).includes('SOP 交付空间') && emptyText('全部', false).length > 0);
ok('说法里没有开发用语', [emptyText('全部', true), emptyText('工作台', true), emptyText('流程', true), emptyText('技能', true), sourceProblem('工作台', { status: 500 }).text].every((t) => !/接口|字段|暂无数据|待实现|slug/.test(t)));

// 连接器只给管理员；类别标签只在「全部」补；详情页的说法
ok('分类页签：不是管理员没有「连接器」，管理员有、排最后', tabsFor(false).join() === '全部,工作台,流程,技能' && tabsFor(true).join() === '全部,工作台,流程,技能,连接器');
// 「全部」一类一段
{
  const many = [...Array.from({ length: 9 }, (_, i) => ({ key: `k${i}`, kind: '技能' })), ...Array.from({ length: 8 }, (_, i) => ({ key: `w${i}`, kind: '工作台' })), { key: 'p1', kind: '流程' }];
  const shape = (list) => list.map((s) => `${s.kind} ${s.cards.length}/${s.total}`).join('，');
  ok('「全部」按页签的次序分段，空的类不占位置；工作台全列，别的类只列一行（宽屏一行四张）', shape(sectionsOf(many, false, 3)) === '工作台 8/8，流程 1/1，技能 3/9' && shape(sectionsOf(many, false, 4)) === '工作台 8/8，流程 1/1，技能 4/9', shape(sectionsOf(many, false, 3)));
  ok('在搜索、在筛选时一条不藏；段里照原来的次序；一条都没有就没有段', shape(sectionsOf(many, true, 3)) === '工作台 8/8，流程 1/1，技能 9/9' && sectionsOf(many, false, 3)[2].cards.map((c) => c.key).join() === 'k0,k1,k2' && sectionsOf([], false, 3).length === 0);
  ok('正好三个：全列，没有「还有几个」', shape(sectionsOf(many.slice(0, 3), false, 3)) === '技能 3/3');
}
{
  const card = (name, caption = '', tags = []) => ({ key: name, kind: '工作台', name, caption, tags });
  const few = [...Array.from({ length: 6 }, (_, i) => card(`财务甲 ${i}`)), card('乙', '采购'), card('丙', '', ['采购']), card('只此一份的物流')];
  const many = [...few, card('丁')];
  ok('主题：名字、分类、标签里带着就算，多的在前；只有一个的、全都带着的不列', J(topicsOf(many, 3)) === '[{"word":"财务","n":6},{"word":"采购","n":2}]' && inTopic(many[7], '采购') && !inTopic(many[7], '财务') && topicsOf([...many.slice(0, 6), ...Array.from({ length: 6 }, (_, i) => card(`财务乙 ${i}`))], 3).length === 0, J(topicsOf(many, 3)));
  ok('主题：一屏看得完的不列，宽屏一屏十二张；最多六个', topicsOf(few, 3).length === 0 && topicsOf(many, 4).length === 0 && PAGE_ROWS === 3 && TOPICS_MAX === 6);
}
ok('翻页：十个以内不分页，多一个就分，写着一共几条，一页能看 10、20、50', PAGE_SIZE === 10 && paging(10) === false && paging(0) === false && paging(11) === PAGING && PAGING.showTotal(11, [1, 10]) === '共 11 条' && J(PAGING.pageSizeOptions) === '[10,20,50]');
const conns = connectorCards([{ prefix: 'zz', reachable: false }, { prefix: 'aa', kind: 'ygl-trees', reachable: true, tools: 4, last_checked_at: '2026-11-12 08:00:00' }, { prefix: 'mm', enabled: false, reachable: true, tools: 2 }, { prefix: 'nn' }, { prefix: '' }, null]);
ok('连接器卡片：按名字排；连得上写几个工具，连不上、停用、还没检查过各说各的；直接到 MCP 网关页的「上游聚合」', conns.map((c) => `${c.name}:${c.usage}`).join('|') === 'aa:连得上 · 4 个工具|mm:已停用|nn:还没检查过|zz:连不上' && conns.every((c) => c.kind === '连接器' && c.href === '/mcp-gateways?tab=upstreams') && conns[0].caption === '经验库连接' && conns[0].checkedAt && !conns[1].checkedAt, JSON.stringify(conns.map((c) => [c.name, c.usage])));
ok('连接器应答形状不对：按空处理', connectorCards(null).length === 0 && connectorCards({ upstreams: [] }).length === 0);
ok('详情页读不到：不在了 / 请先登录 / 没权限 / 读不到 各说各的；读到了是 null', detailProblem(200) === null && detailProblem(404).kind === 'gone' && detailProblem(401).kind === 'login' && detailProblem(403).kind === 'denied' && detailProblem(500).kind === 'error' && detailProblem(0).kind === 'error');
ok('地址里的台号：正整数才认', workbenchIdOf('12') === 12 && workbenchIdOf('0') === null && workbenchIdOf('abc') === null && workbenchIdOf('1.5') === null && workbenchIdOf(undefined) === null && workbenchIdOf('-3') === null);
ok('「编辑」回管理页那一行：?q=台名（编码过）', manageHref('采购 台&x') === '/market/manage?q=' + encodeURIComponent('采购 台&x'));

// 这个台的数据视图（#674 的 workbench_id）：只按台号对，不按名字；取不到都当没有
{
  const list = { benches: [{ slug: 'pricing', title: '定价台', workbench_id: 7 }, { slug: 'ops', title: '运营台', workbench_id: null }, { slug: 'same-name', title: '任务中心', workbench_id: 9 }] };
  ok('数据视图的台：只认 workbench_id 正好是这个台号的那一项', benchSlugFor(200, list, 7) === 'pricing' && benchSlugFor(200, list, 8) === null && benchSlugFor(200, list, 9) === 'same-name');
  ok('清单没取到（401 / 403 / 404 / 出错）或形状不对：当没有', benchSlugFor(403, list, 7) === null && benchSlugFor(404, { error: 'bench_views_off' }, 7) === null && benchSlugFor(200, { benches: 'x' }, 7) === null && benchSlugFor(200, null, 7) === null && benchSlugFor(200, { benches: [{ slug: 'x', workbench_id: '7' }] }, 7) === null);
  const doc = { view: { content: { views: [{ key: 'board', title: '利润看板' }, { key: 'rows', title: ' 商品明细 ' }, { key: 'nokey' }] } } };
  ok('视图的名字：取 view.content.views[].title；没写名字的不拿键顶替；没取到都是空', viewTitles(200, doc).join() === '利润看板,商品明细' && viewTitles(403, doc).length === 0 && viewTitles(200, { view: null }).length === 0);
}

// 搜索里按名字找数据视图：清单摊成一份一行、怎么算对上
{
  const list = { benches: [
    { slug: 'stock', title: '合成库存台', workbench_id: 7, views: [{ key: 'turn', title: '周转看库存' }, { key: 'board', title: '库存总览' }, { key: 'reports', title: '库存报告' }, { key: 'a b', title: 'SKU 明细' }, { key: 'x' }] },
    { slug: 'no-card', title: ' ', workbench_id: null, views: [{ key: 'v', title: '库存' }] },
    { slug: 'demo', title: '合成台（演示）', workbench_id: 9, views: [{ key: 'v', title: '样例' }] },
    { slug: 'broken', title: '库坏了的台', workbench_id: 8, views: null }, { views: [{ key: 'k', title: '没有台标识' }] }, null,
  ] };
  const idx = viewIndexOf(200, list), titles = (q) => findViews(idx.views, q).map((v) => v.title).join();
  ok('视图清单：一份一行、带着在哪个台；形状不对的跳过；库没读到的台记个数', idx.views.map((v) => `${v.bench}/${v.title}`).join() === '合成库存台/周转看库存,合成库存台/库存总览,合成库存台/库存报告,合成库存台/SKU 明细,no-card/库存,合成台（演示）/样例' && idx.unread === 1 && !idx.failed, J(idx));
  ok('视图的去处：有卡片的写卡片号，没有的写台标识；键编码进地址；键叫 reports 的走旧地址（/use/<台>/reports 是报告清单）', idx.views.map((v) => v.href).join() === '/use/7/turn,/use/7/board,/use/7?v=reports,/use/7/a%20b,/use/no-card/v,/use/9/v', J(idx.views.map((v) => v.href)));
  ok('视图或台标了测试、演示的认得出，默认不列（和卡片同一个认法）', idx.views.filter((v) => v.testDemo).map((v) => v.title).join() === '样例' && viewIndexOf(200, { benches: [{ slug: 's', title: '台', views: [{ key: 'k', title: '看板（测试）' }] }] }).views[0].testDemo);
  ok('没登录、一个台都进不去、入口关着：当没有，不报错；断网、5xx、形状不对：说没读到', [401, 403, 404].every((s) => { const x = viewIndexOf(s, { error: 'x' }); return !x.failed && x.views.length === 0; }) && [[0, null], [500, {}], [200, null], [200, { benches: 'x' }]].every(([s, b]) => viewIndexOf(s, b).failed));
  ok('找视图：名字正好是它的排最前，再是以它开头的，再是中间带它的', titles('库存') === '库存,库存总览,库存报告,周转看库存', titles('库存'));
  ok('找视图：几个词都要对上（视图名或台名），不分大小写；只对上台名的不列，那个台的卡片已经在下面', titles('sku') === 'SKU 明细' && titles('SKU') === 'SKU 明细' && titles(' 总览  库存台 ') === '库存总览' && titles('库存台') === '' && titles('总览 采购') === '' && titles('没有') === '');
  ok('没写搜的词：一份也不列', findViews(idx.views, '').length === 0 && findViews(idx.views, '  ').length === 0 && findViews(idx.views, null).length === 0);
}

// #1229: presentation-only marker and filter scenarios.
const directory = [
  ...sopCards([sop('probe', { description: '一次性探测合成输入，勿使用' }), sop('sample', { title: '示例（演示）' }),
    sop('regular', { title: '产品测试报告', description: '使用说明' }), sop('needs-copy', { description: '待补说明' })], null),
  ...workbenchCards([wb(91, '合成台', { tags: ['甲', '乙', '丙', ' DEMO '] }), wb(92, '未写说明的台')]),
];
const names = cards => cards.map(c => c.key).sort().join();
ok('目录：明确标记的演示和测试默认隐藏，开关打开恢复，不误隐藏正式测试报告',
  names(directoryCards(directory, false, false)) === 'sop-needs-copy,sop-regular,wb-92'
  && directoryCards(directory, true, false).length === directory.length && directory.length === 6);
ok('目录：待补说明认空值和精确占位，两个开关可叠加',
  names(directoryCards(directory, false, true)) === 'sop-needs-copy,wb-92'
  && names(directoryCards(directory, true, true)) === 'sop-needs-copy,sop-sample,wb-91,wb-92'
  && !needsDescription({ description: '这里介绍如何补写「待补说明」' }));
ok('只识别明确的独立标记或警示，不用标题子串猜测',
  isTestOrDemo('[test] 合成流程') && isTestOrDemo('合成（测试）旧档（演示）')
  && !isTestOrDemo('数据（测试）报告') && !isTestOrDemo('我的驾驶舱') && !isTestOrDemo('公开指南', '勿使用已失效的链接'));
const emptyCockpit = { id: 1, name: '我的驾驶舱', panels: [] };
const unknownCockpit = { id: 2, name: '未返回面板信息' };
const demoCockpit = { id: 99, name: '示例【演示】', panels: [] };
const regularCockpits = Array.from({ length: 9 }, (_, i) => ({ id: i + 10, name: '合成驾驶舱 ' + i, panels: [{}] }));
const cockpits = [emptyCockpit, unknownCockpit, ...regularCockpits, demoCockpit];
const ids = (open) => menuCockpits(cockpits, open).map((c) => c.id).join();
ok('侧栏的驾驶舱：空的、测试与演示的不列，没给面板信息的照列，最多八个', ids() === '2,10,11,12,13,14,15,16');
ok('正开着的那一个总在：空的、演示的、排在八个以后的都算，也不挤掉别的',
  ids(1) === '1,2,10,11,12,13,14,15,16' && ids(99) === '2,10,11,12,13,14,15,16,99' && ids(18) === '2,10,11,12,13,14,15,16,18' && ids(10) === ids() && ids(NaN) === ids());

// 技能自己的页面（/market/skill/<标识>；上一版的 /skills 总表删了）
ok('技能卡片的「查看」去这个技能自己的页面；标识编码进地址', skillHref('dsh:a b') === '/market/skill/dsh%3Aa%20b' && skillCards([skill('s-1')])[0].href === '/market/skill/s-1');
ok('按标识找技能是整串相等：列表有 s-10，找 s-1 找不到；只有前缀、只有后缀都不算', skillOf([skill('s-10')], 's-1') === null && skillOf([skill('xs-1')], 's-1') === null && skillOf([skill('s-10'), skill('s-1')], 's-1').slug === 's-1');
ok('按标识在技能列表里找一条：数组、{ items } 都认；找不到给 null', skillOf([skill('s-1'), skill('s-2')], 's-2').slug === 's-2' && skillOf({ items: [skill('s-1')] }, 's-1') !== null && skillOf([skill('s-1')], 'x') === null && skillOf(null, 's-1') === null);
ok('在看哪份文件写在地址里：说明文件不写，别的写 ?file=', skillHref('a:b', 'SKILL.md') === '/market/skill/a%3Ab' && skillHref('a:b', 'references/x y.md') === '/market/skill/a%3Ab?file=references%2Fx%20y.md');
ok('技能清单里的全部标识：坏行跳过', J(skillSlugs([skill('s-1'), null, skill('s-2')])) === '["s-1","s-2"]' && J(skillSlugs(null)) === '[]');
{
  const file = (content, more = {}) => skillFileOf(200, { slug: 'a:b', path: 'SKILL.md', content, files: [{ path: 'SKILL.md', size: 1 }, null, { path: 'references/x.md' }], ...more });
  ok('正文：开头给程序读的那段（名字、说明）不显示，后面原样', file('---\nname: b\ndescription: 说明\n---\n\n# 标题\n').text === '\n# 标题\n' && file('\uFEFF---\r\nname: b\r\n---\r\n正文').text === '正文' && file('---\nname: b\n---').text === '');
  ok('正文：没有那一段的原样；开头是分隔线、后面不是「键: 值」的不当成那一段', file('# 标题\n\n---\n\n尾').text === '# 标题\n\n---\n\n尾' && file('---\n\n先一条线\n\n---\n再一条').text === '---\n\n先一条线\n\n---\n再一条' && file('---\nname: 没收尾\n正文').text === '---\nname: 没收尾\n正文');
  ok('正文：文件清单只取路径，坏行跳过；二进制（没有 content）给 null；读不到、形状不对整个是 null', J(file('x').files) === '["SKILL.md","references/x.md"]' && file(undefined, { binary: true }).text === null && skillFileOf(404, { error: 'x' }) === null && skillFileOf(200, null) === null && skillFileOf(500, { path: 'a' }) === null);
  const at = (path = 'SKILL.md') => ({ slug: 'ag:one', path, files: ['SKILL.md', 'references/a.md', 'references/b c.md'], known: ['ag:one', 'ag:two', 'xx:three'] });
  const to = (href, path) => skillLink(href, at(path))?.to ?? null;
  ok('正文里的链接：相对路径按正在看的文件算', to('references/a.md') === '/market/skill/ag%3Aone?file=references%2Fa.md' && to('./references/b%20c.md#一节') === '/market/skill/ag%3Aone?file=references%2Fb%20c.md' && to('b%20c.md', 'references/a.md') === '/market/skill/ag%3Aone?file=references%2Fb%20c.md' && to('../SKILL.md', 'references/a.md') === '/market/skill/ag%3Aone');
  ok('正文里的链接：并排放着的另一个技能，同一个来源、库里有的才给', to('../two/SKILL.md#x') === '/market/skill/ag%3Atwo' && to('../../two/references/z.md', 'references/a.md') === '/market/skill/ag%3Atwo?file=references%2Fz.md' && to('../three/SKILL.md') === null && to('../four/SKILL.md') === null && to('../two') === null);
  ok('正文里的链接：外面的网址原样，开新页', J(skillLink('https://example.com/a?b=1#c', at())) === '{"out":"https://example.com/a?b=1#c"}' && J(skillLink('//example.com/x', at())) === '{"out":"http://example.com/x"}');
  ok('正文里的链接：指不到的文件、页内锚点、别的写法都不做成链接', ['', '#一节', 'references/none.md', 'mailto:a@example.com', 'javascript:alert(1)', 'data:text/html,x', 'references/%E0%A4%A', '/etc/hosts', '../../../..'].every((h) => skillLink(h, at()) === null));
}
ok('技能版本请求成功但列表为空：说明旧版尚未登记，不报读取错误',
  J(skillVersionHistory(200, { versions: [] })) === J({ versions: [], message: '还没有登记版本（旧版技能）' }));
ok('技能版本请求失败：非 2xx 或断网才提示稍后再试',
  [503, 0].every(status => J(skillVersionHistory(status, null)) === J({ versions: [], message: '读不到版本记录，稍后再试。' })));
const VS = skillVersionsOf({ versions: [
  { version: 1, changelog: ' 首版 ', breaking: 0, active: false, file_count: 3, total_bytes: 2048, reviewed_by: '合成审阅人', created_at: '2026-11-10 08:00:00', tree_digest: 'sha256:abc', snapshot_path: 'skill-snapshots/x/v1' },
  { version: 2, changelog: '', breaking: 1, active: true, file_count: 4, total_bytes: 3 * 1024 * 1024, reviewed_by: 'user:syn-r', created_at: '2026-11-12 08:00:00' },
  { version: 'x' }, null] });
ok('版本：新的在前；改了什么、是不是不兼容、现在用的、文件数和大小；摘要和快照路径不取', VS.map((v) => v.version).join() === '2,1' && VS[0].breaking && VS[0].active && !VS[1].breaking && VS[1].changelog === '首版' && VS[1].files === 3 && !('tree_digest' in VS[0]) && !('snapshot_path' in VS[1]) && skillVersionsOf(null).length === 0);
ok('谁审的：写的是名字就写；像内部标识（user:… 这类）不写', VS[1].reviewer === '合成审阅人' && VS[0].reviewer === '' && reviewerLabel('cli:local') === '' && reviewerLabel('') === '');
ok('大小：KB / MB 一位小数；0 不写', sizeLabel(2048) === '2.0 KB' && sizeLabel(3 * 1024 * 1024) === '3.0 MB' && sizeLabel(0) === '' && sizeLabel(10) === '0.1 KB');
ok('技能页读不到：404 没有这个技能、401、403、别的读不到；不露代号', skillProblem(404).text.includes('没有这个技能') && skillProblem(401).kind === 'login' && skillProblem(403).kind === 'denied' && skillProblem(500).kind === 'error' && skillProblem(200) === null);
// #1287：建台必填用途
ok('用途：空串、纯空格、仅制表换行、只有标点、只有符号或表情、没填都不算', ['', '   ', '\t\n\t', '...', '。，、！？', '--- *** ___', '🧪🚀', undefined, null, 3].every((v) => purposeProblem(v) === PURPOSE_REQUIRED));
ok('用途：照填占位提示语「待补说明」「待补用途」（含前后空白）也拒收', [NO_DESCRIPTION, `  ${NO_DESCRIPTION}  `, '待补用途', ' 待补用途 '].every((v) => purposeProblem(v) === PURPOSE_PLACEHOLDER));
ok('用途：有一个文字或数字就算（中文、英文、数字、带 Markdown 记号的）', ['给财务看月度成本', 'a', '2026', '**对账**', '— 给运营 —'].every((v) => purposeProblem(v) === null));
{
  const [rule, ...more] = purposeRules(false);
  const verdict = (v) => rule.validator({}, v).then(() => '过', (e) => e.message);
  ok('用途规则：新建带必填标记，校验器按上面的判断放行或报同一句话', more.length === 0 && rule.required === true && (await verdict('...')) === PURPOSE_REQUIRED && (await verdict(undefined)) === PURPOSE_REQUIRED && (await verdict(NO_DESCRIPTION)) === PURPOSE_PLACEHOLDER && (await verdict('给财务看月度成本')) === '过');
  ok('用途规则：编辑不强制回填', purposeRules(true).length === 0);
}
// #1287 终点 1：复制工作台时不照抄原台用途（留空强制复制者填自己的用途），其余配置照旧复制
{
  const srcWb = wb(7, '原台', { url: 'https://orig.example/', category: '财务', tags: ['对账'], description: '原台自己的用途', auth: { type: 'bearer', value: 'tok' } });
  const copied = copyWorkbenchInitial(srcWb);
  ok('复制工作台初值：用途置空，名称加 (副本)，其余字段照旧复制',
    copied.description === ''
    && copied.name === '原台 (副本)'
    && copied.url === 'https://orig.example/'
    && copied.category === '财务'
    && J(copied.tags) === J(['对账'])
    && copied.authType === 'bearer'
    && copied.authValue === 'tok',
    J(copied));
}
// 接线：表单上的用途字段挂的是这套规则（页面上的实际拦截由 evidence/e2e_test.py 验）
{
  const formSrc = readFileSync(new URL('../web/src/components/WorkbenchForm.tsx', import.meta.url), 'utf8');
  ok('建台表单：用途字段挂了 purposeRules，编辑时按有没有原记录区分', /<ProFormTextArea\s+name="description"[^>]*?rules=\{purposeRules\(Boolean\(initial\)\)\}/.test(formSrc));
  ok('建台表单：复制态走 copyWorkbenchInitial 且显示复制提示文案', /copyWorkbenchInitial\(copySource\)/.test(formSrc) && /extra=\{copySource && !initial \? COPY_PURPOSE_EXTRA : undefined\}/.test(formSrc) && COPY_PURPOSE_EXTRA.includes('复制来的台'));
}
// #1287 终点 1：台详情页缺用途横条按管理员身份传 onFill（有编辑权见「补写用途」按钮，无权不显）
{
  const detailSrc = readFileSync(new URL('../web/src/pages/market/WorkbenchDetail.tsx', import.meta.url), 'utf8');
  ok('台详情页接线：MissingDescriptionAlert 仅在 admin 为真时传 onFill 跳管理页', /<MissingDescriptionAlert\s+onFill=\{admin \? \(\) => navigate\(manageHref\(w\.name\)\) : undefined\}\s*\/>/.test(detailSrc));
}

// #1287 终点 3：管理页只看没写用途的 → 拉清单带 no_purpose=1；不勾就不带任何参数（别的筛选在页面里照旧）
ok('管理页清单参数：勾「只看没写用途的」带 no_purpose=1，不勾什么都不带', J(workbenchListParams(true)) === J({ no_purpose: '1' }) && J(workbenchListParams(false)) === J({}));

ok('管理页接线：复选框改 filters.noPurpose，拉清单时把它交给 workbenchListParams（页面上的实际筛选由 import-smoke 的服务端用例加上这条接线守）', (() => { const src = readFileSync(new URL('../web/src/pages/Market.tsx', import.meta.url), 'utf8'); return /checked=\{filters\.noPurpose\}/.test(src) && /api\.listWorkbenches\(workbenchListParams\(params\.noPurpose === true\)\)/.test(src); })());
console.log(`\nmarket-ui-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
