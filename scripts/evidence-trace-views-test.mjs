#!/usr/bin/env node
/**
 * #1248：技能里「原件、派生与同源副本（证据索引）」这套视图是不是真的走得通。
 * skill-data-views-examples-test 只核「保存得了、取数不报错」；这里核结果：照文档建数据和视图，
 * 用页面自己的 recordCards / toViewPath / paramsFromQuery 核：
 *   一、按品类、站点、日期、状态单项与组合筛选，及下拉选项取自数据集；
 *   二、原件、派生、同源副本三态徽标区分（有/无 value_labels 对照）；
 *   三、两份同源资料（派生 + 副本）经真实下钻链接追到同一原件、列出全部同源件且两链互不串链；
 *   四、原件入口经服务端 link_targets 与前端 safeLink 双端核验可打开，非 http(s)/越界地址拒成 invalid、空地址不显示；
 *   五、文字里写的边界行为（原件自己无下钻链接、直接检索原件编号、不带编号列出全部）。
 * 文档段落从 skills/wm-data-views/references/datasets.md 的「原件、派生与同源副本」现读。
 * 用法：node scripts/evidence-trace-views-test.mjs
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

mkdirSync(resolve('tmp'), { recursive: true });
const DATA = mkdtempSync(resolve('tmp/evidence-trace-'));
process.env.DATA_DIR = DATA;
const { BenchHost } = await import('../server/src/services/bench-store-core.ts');
const { benchSqlKit, db } = await import('../server/src/db.ts');
const { recordCards } = await import('../web/src/bench-blocks/blocks-view.ts');
const { paramsFromQuery, toViewPath } = await import('../web/src/bench-page-view.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
let clock = 1_700_000_000_000;
const ctx = (extra = {}) => ({ actor: 'evidence-trace-test', at: ++clock, ...extra });

/** 一份文档里某个二级标题下的 JSON 代码块 */
function section(file, heading) {
  const text = readFileSync(resolve('skills/wm-data-views/references', file), 'utf8').replace(/\r\n/g, '\n');
  const start = text.split('\n').findIndex((l) => l.startsWith('## ') && l.includes(heading));
  if (start < 0) throw new Error(`${file} 里没有「${heading}」这一节`);
  const rest = text.split('\n').slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  const body = rest.slice(0, end < 0 ? rest.length : end).join('\n');
  return [...body.matchAll(/```json ([a-z-]+(?::[a-z0-9_]+)?)\n([\s\S]*?)```/g)].map((m) => ({ kind: m[1], json: JSON.parse(m[2]) }));
}

const SHA_4 = '4'.repeat(64);
const SHA_5 = '5'.repeat(64);
const SHA_7 = '7'.repeat(64);
const SHA_8 = '8'.repeat(64);
const SHA_9 = '9'.repeat(64);
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

const host = new BenchHost(join(DATA, 'b'), benchSqlKit('sqlite'));
try {
  const s = await host.store('evidence');
  let doc = null;
  for (const b of section('datasets.md', '原件、派生与同源副本')) {
    const [kind, name] = b.kind.split(':');
    if (kind === 'dataset') await s.defineDataset(b.json, ctx());
    else if (kind === 'rows') await s.replace(name, b.json, ctx());
    else if (kind === 'upsert') await s.upsert(name, b.json, ctx());
    else if (kind === 'view-doc') { doc = b.json; await s.putView(b.json, ctx({ base: 0, note: 'evidence-trace' })); }
  }
  ok('文档里有证据索引视图描述', !!doc);

  // 第二条独立链（不同品类/站点/日期/状态）：验证筛选与同源追查绝不串链
  // 再加三条原件地址边界（javascript:、app_file:、空地址、带账号密码的网址）：验证原件入口安全收口
  await s.append('evidence_index', [
    { id: 'E4', category: '质检', site: '北区', day: '2026-02-02', status: '作废', kind: 'original', sha256: SHA_4, source_url: 'https://example.com/archive/e4.pdf' },
    { id: 'E5', category: '质检', site: '北区', day: '2026-02-05', status: '有效', kind: 'derived', origin: 'E4', sha256: SHA_5, source_url: 'https://example.com/archive/e5.pdf' },
    { id: 'E6', category: '质检', site: '东区', day: '2026-02-08', status: '有效', kind: 'copy', origin: 'E4', sha256: SHA_4, source_url: 'https://example.com/archive/e6.pdf' },
    { id: 'E7', category: '报关', site: '西区', day: '2026-02-10', status: '有效', kind: 'original', sha256: SHA_7, source_url: 'javascript:alert(1)' },
    { id: 'E8', category: '报关', site: '西区', day: '2026-02-11', status: '有效', kind: 'original', sha256: SHA_8, source_url: 'app_file:42' },
    { id: 'E9', category: '报关', site: '西区', day: '2026-02-12', status: '有效', kind: 'original', sha256: SHA_9, source_url: '' },
    { id: 'E10', category: '报关', site: '西区', day: '2026-02-13', status: '有效', kind: 'original', sha256: SHA_A, source_url: 'https://user:pass@example.com/e10.pdf' },
    { id: 'E11', category: '报关', site: '西区', day: '2026-02-14', status: '有效', kind: 'derived', origin: 'E7', sha256: SHA_B, source_url: 'https://example.com/archive/e11.pdf' },
    { id: 'E12', category: '报关', site: '西区', day: '2026-02-15', status: '有效', kind: 'derived', origin: 'E9', sha256: SHA_B, source_url: 'https://example.com/archive/e12.pdf' },
  ], ctx());

  const render = async (key, params = {}) => s.renderView({ view: key, params });
  const cardsOf = (block) => recordCards(block?.data, block, block?.link_targets);
  const entry = { default_view: doc.views[0].key, views: doc.views };

  const followView = async (card) => {
    const link = card?.links?.find((l) => 'view' in l);
    if (!link) return { link: null };
    const url = new URL(toViewPath(entry, '7', link.view, link.params), 'http://x.invalid');
    const key = decodeURIComponent(url.pathname.split('/').pop());
    const rendered = await render(key, paramsFromQuery(url.searchParams));
    const recordsBlock = rendered.blocks.find((b) => b.type === 'records');
    const tableBlock = rendered.blocks.find((b) => b.type === 'table');
    return {
      link,
      key,
      blocks: rendered.blocks,
      recordsBlock,
      tableBlock,
      originCards: recordsBlock ? cardsOf(recordsBlock) : [],
      tableRows: tableBlock?.data?.rows ?? [],
    };
  };

  console.log('一、按品类、站点、日期和状态查找证据');
  const allRendered = await render('index');
  const filterBar = allRendered.blocks.find((b) => b.type === 'filter-bar');
  const indexRecords = allRendered.blocks.find((b) => b.type === 'records');
  const allCards = cardsOf(indexRecords);
  ok('不选筛选时列出全部证据（12 条）', allCards.length === 12, allCards.map((c) => c.title));

  const catField = filterBar?.fields?.find((f) => f.name === 'category');
  const siteField = filterBar?.fields?.find((f) => f.name === 'site');
  const catOpts = (catField?.options ?? []).map((o) => (typeof o === 'string' ? o : o.value));
  const siteOpts = (siteField?.options ?? []).map((o) => (typeof o === 'string' ? o : o.value));
  ok('品类下拉从数据集动态取到 合同/质检/报关', ['合同', '质检', '报关'].every((v) => catOpts.includes(v)), catOpts);
  ok('站点下拉从数据集动态取到 东区/南区/北区/西区', ['东区', '南区', '北区', '西区'].every((v) => siteOpts.includes(v)), siteOpts);

  const idsFor = async (params) => cardsOf((await render('index', params)).blocks.find((b) => b.type === 'records')).map((c) => c.title);
  ok('按品类=合同 筛出 E3,E2,E1（按日期倒序）', (await idsFor({ category: '合同' })).join() === 'E3,E2,E1', await idsFor({ category: '合同' }));
  ok('按站点=南区 筛出 E3', (await idsFor({ site: '南区' })).join() === 'E3', await idsFor({ site: '南区' }));
  ok('按日期=2026-01-12 筛出 E2', (await idsFor({ day: '2026-01-12' })).join() === 'E2', await idsFor({ day: '2026-01-12' }));
  ok('按状态=作废 筛出 E4', (await idsFor({ status: '作废' })).join() === 'E4', await idsFor({ status: '作废' }));
  ok('组合筛选 品类=合同 + 站点=东区 + 状态=有效 筛出 E2,E1', (await idsFor({ category: '合同', site: '东区', status: '有效' })).join() === 'E2,E1', await idsFor({ category: '合同', site: '东区', status: '有效' }));
  ok('无匹配条件时返回空集', (await idsFor({ category: '合同', status: '作废' })).length === 0, await idsFor({ category: '合同', status: '作废' }));

  console.log('二、区分原件、派生与同源副本');
  const cardOf = (id) => allCards.find((c) => c.title === id);
  ok('E1 徽标为「原件」（非原值）', cardOf('E1')?.badges[0]?.text === '原件' && !cardOf('E1')?.badges[0]?.undefinedValue, cardOf('E1')?.badges);
  ok('E2 徽标为「派生」（非原值）', cardOf('E2')?.badges[0]?.text === '派生' && !cardOf('E2')?.badges[0]?.undefinedValue, cardOf('E2')?.badges);
  ok('E3 徽标为「同源副本」（非原值）', cardOf('E3')?.badges[0]?.text === '同源副本' && !cardOf('E3')?.badges[0]?.undefinedValue, cardOf('E3')?.badges);
  const rawCards = recordCards(indexRecords.data, { ...indexRecords, value_labels: undefined }, indexRecords.link_targets);
  const rawE3 = rawCards.find((c) => c.title === 'E3');
  ok('去掉 value_labels 后，徽标回退原值 copy 并标 undefinedValue', rawE3?.badges[0]?.text === 'copy' && rawE3?.badges[0]?.undefinedValue === true, rawE3?.badges);

  console.log('三、两份同源资料追到同一原件且互不串链');
  const e2Href = cardOf('E2')?.links.find((l) => 'href' in l);
  const e3Href = cardOf('E3')?.links.find((l) => 'href' in l);
  ok('主列表中 E2/E3 自己的链接标「打开本件」而非冒充「打开原件」',
    e2Href?.label === '打开本件' && e2Href?.href === 'https://example.com/archive/e2.pdf'
    && e3Href?.label === '打开本件' && e3Href?.href === 'https://example.com/archive/e3.pdf',
    { e2Href, e3Href });

  const fromE2 = await followView(cardOf('E2'));
  const fromE3 = await followView(cardOf('E3'));
  ok('E2（派生）经真实链接跳到 same-origin，原件卡只落 E1 一行',
    fromE2.key === 'same-origin' && fromE2.originCards.length === 1 && fromE2.originCards[0].title === 'E1' && fromE2.originCards[0].badges[0]?.text === '原件',
    { key: fromE2.key, origins: fromE2.originCards.map((c) => c.title) });
  ok('E3（同源副本）经真实链接跳到 same-origin，原件卡同样只落 E1 一行',
    fromE3.key === 'same-origin' && fromE3.originCards.length === 1 && fromE3.originCards[0].title === 'E1',
    { key: fromE3.key, origins: fromE3.originCards.map((c) => c.title) });
  ok('从 E2 和 E3 追到的原件编号都是 E1 且同源表只列 E2,E3（不串第二条链）',
    fromE2.originCards[0]?.title === 'E1'
    && fromE2.originCards[0]?.title === fromE3.originCards[0]?.title
    && fromE2.tableRows.map((r) => r.id).join() === 'E2,E3'
    && fromE3.tableRows.map((r) => r.id).join() === 'E2,E3',
    { e2Origin: fromE2.originCards[0]?.title, e3Origin: fromE3.originCards[0]?.title, e2Table: fromE2.tableRows.map((r) => r.id), e3Table: fromE3.tableRows.map((r) => r.id) });

  const fromE5 = await followView(cardOf('E5'));
  const fromE6 = await followView(cardOf('E6'));
  ok('第二条链 E5（派生）与 E6（副本）追到同一原件 E4，同源表只列 E5,E6',
    fromE5.originCards.length === 1 && fromE5.originCards[0].title === 'E4'
    && fromE6.originCards.length === 1 && fromE6.originCards[0].title === 'E4'
    && fromE5.tableRows.map((r) => r.id).join() === 'E5,E6'
    && fromE6.tableRows.map((r) => r.id).join() === 'E5,E6',
    { e5: fromE5.originCards.map((c) => c.title), e6: fromE6.originCards.map((c) => c.title), rows: fromE5.tableRows.map((r) => r.id) });

  console.log('四、原件入口可打开且非法地址安全收口');
  const e1OpenFromE2 = fromE2.originCards[0]?.links?.find((l) => 'href' in l);
  const e1OpenFromE3 = fromE3.originCards[0]?.links?.find((l) => 'href' in l);
  const e4OpenFromE5 = fromE5.originCards[0]?.links?.find((l) => 'href' in l);
  ok('从 E2/E3 追到 E1 后，「打开原件」给出服务端与前端双端核验通过的 https 入口',
    e1OpenFromE2?.label === '打开原件' && e1OpenFromE2?.href === 'https://example.com/archive/e1.pdf' && e1OpenFromE2?.host === 'example.com'
    && e1OpenFromE3?.href === e1OpenFromE2?.href,
    { e1OpenFromE2, e1OpenFromE3 });
  ok('第二条链追到 E4 后，「打开原件」给出 E4 自己的 https 入口',
    e4OpenFromE5?.label === '打开原件' && e4OpenFromE5?.href === 'https://example.com/archive/e4.pdf',
    e4OpenFromE5);

  const fromE11 = await followView(cardOf('E11'));
  const badJsLink = fromE11.originCards[0]?.links?.[0];
  ok('原件地址为 javascript: 时被双端拒为 invalid、不产出 href',
    fromE11.originCards[0]?.title === 'E7' && badJsLink?.invalid === true && !('href' in badJsLink),
    badJsLink);

  const e8Link = cardOf('E8')?.links?.find((l) => l.label === '打开本件');
  const e10Link = cardOf('E10')?.links?.find((l) => l.label === '打开本件');
  ok('未开放的 app_file:42 与带 user:pass@ 的地址一律判为 invalid、不产出 href',
    e8Link?.invalid === true && !('href' in e8Link) && e10Link?.invalid === true && !('href' in e10Link),
    { e8Link, e10Link });

  const fromE12 = await followView(cardOf('E12'));
  ok('原件 source_url 为空时，不显示「打开原件」链接',
    fromE12.originCards[0]?.title === 'E9' && fromE12.originCards[0]?.links?.length === 0,
    fromE12.originCards[0]?.links);

  console.log('五、文字里写的边界行为');
  const e1Card = cardOf('E1');
  ok('原件 E1 自己没有 origin，主列表不显示下钻链接，但「打开本件」直接指向 e1.pdf',
    !e1Card?.links?.some((l) => 'view' in l)
    && e1Card?.links?.some((l) => 'href' in l && l.label === '打开本件' && l.href === 'https://example.com/archive/e1.pdf'),
    e1Card?.links);

  const directE1 = await render('same-origin', { origin: 'E1' });
  const directOriginCards = cardsOf(directE1.blocks.find((b) => b.type === 'records'));
  const directTableRows = directE1.blocks.find((b) => b.type === 'table')?.data?.rows ?? [];
  ok('在「原件与同源件」页直接输入原件编号 E1，同时看到原件 E1 与同源派生/副本 E2,E3',
    directOriginCards.length === 1 && directOriginCards[0].title === 'E1'
    && directTableRows.map((r) => r.id).join() === 'E2,E3',
    { origins: directOriginCards.map((c) => c.title), rows: directTableRows.map((r) => r.id) });

  const unfilteredSameOrigin = await render('same-origin');
  const unfilteredOriginCards = cardsOf(unfilteredSameOrigin.blocks.find((b) => b.type === 'records'));
  const unfilteredTableRows = unfilteredSameOrigin.blocks.find((b) => b.type === 'table')?.data?.rows ?? [];
  ok('不带 origin 参数直接打开「原件与同源件」时，「原件」卡只列原件（6 条），下方同源表列出全部（12 条）',
    unfilteredOriginCards.map((c) => c.title).join() === 'E1,E10,E4,E7,E8,E9'
    && unfilteredOriginCards.every((c) => c.badges[0]?.text === '原件')
    && unfilteredTableRows.length === 12,
    { origins: unfilteredOriginCards.map((c) => c.title), tableCount: unfilteredTableRows.length });

  const derivedOriginSearch = cardsOf((await render('same-origin', { origin: 'E2' })).blocks.find((b) => b.type === 'records'));
  const copyOriginSearch = cardsOf((await render('same-origin', { origin: 'E3' })).blocks.find((b) => b.type === 'records'));
  ok('在「原件与同源件」输入派生件 E2 或副本 E3 时，「原件」卡为空，不把非原件当原件展示',
    derivedOriginSearch.length === 0 && copyOriginSearch.length === 0,
    { e2: derivedOriginSearch.map((c) => c.title), e3: copyOriginSearch.map((c) => c.title) });
} finally {
  db.close();
  rmSync(DATA, { recursive: true, force: true });
}

console.log(`evidence-trace-views-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
