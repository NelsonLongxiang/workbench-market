#!/usr/bin/env node
/**
 * #1247：技能里「询价追溯：从回件回到定义，逐项查缺」这套视图是不是真的走得通。
 * skill-data-views-examples-test 只核「保存得了、取数不报错」；这里核结果：照文档建数据和视图，
 * 用页面自己的 recordCards / toViewPath / paramsFromQuery 取出卡片上的下钻链接，带着链接的参数取下一级，
 * 每一跳落在哪一行、每张查缺卡列出哪几行、文字里写的几条限制，都用真实现核。
 * 文档段落从 references/datasets.md 的「引用另一份数据集的行」和 references/recipes.md 的「询价追溯」现读。
 * 用法：node scripts/quote-trace-views-test.mjs
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

mkdirSync(resolve('tmp'), { recursive: true });
const DATA = mkdtempSync(resolve('tmp/quote-trace-'));
process.env.DATA_DIR = DATA;
const { BenchHost } = await import('../server/src/services/bench-store-core.ts');
const { benchSqlKit, db } = await import('../server/src/db.ts');
const { recordCards } = await import('../web/src/bench-blocks/blocks-view.ts');
const { paramsFromQuery, toViewPath } = await import('../web/src/bench-page-view.ts');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${typeof x === 'string' ? x : JSON.stringify(x)}`); } };
let clock = 1_700_000_000_000;
const ctx = (extra = {}) => ({ actor: 'trace-test', at: ++clock, ...extra });
const code = async (fn) => { try { await fn(); return null; } catch (e) { return e.code ?? e.message; } };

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

const host = new BenchHost(join(DATA, 'b'), benchSqlKit('sqlite'));
try {
  const s = await host.store('trace');
  let doc = null;
  for (const b of [...section('datasets.md', '引用另一份数据集的行'), ...section('recipes.md', '询价追溯')]) {
    const [kind, name] = b.kind.split(':');
    if (kind === 'dataset') await s.defineDataset(b.json, ctx());
    else if (kind === 'rows') await s.replace(name, b.json, ctx());
    else if (kind === 'upsert') await s.upsert(name, b.json, ctx());
    else if (kind === 'view-doc') { doc = b.json; await s.putView(b.json, ctx({ base: 0, note: 'trace' })); }
  }
  ok('文档里有视图描述', !!doc);

  // 第二条链：另一份定义 → 规格 → 询价 → 回件，下钻不能串到第一条链上
  await s.append('quote_definitions', [{ def_id: 'D3', title: '说明书报价定义', status: 'approved' }], ctx());
  await s.append('quote_specs', [{ spec_id: 'S4', version: 2, status: 'signed', send_approval_ref: 'A4', definition_id: 'D3' }], ctx());
  await s.append('quote_lines', [{ line_id: 'L2', spec_id: 'S4', approval_ref: 'A4', supplier: '供方乙', part: '说明书' }], ctx());
  await s.append('supplier_replies', [
    { reply_id: 'R3', line_id: 'L2', verbatim: '单价 0.3，交期再说', unit_price: 0.3 },
    { reply_id: 'R4', line_id: 'L2', verbatim: '交期写成了空串', unit_price: 0.4, lead_time: '' },
    { reply_id: 'R5', line_id: 'L2', verbatim: '交期只敲了空格', unit_price: 0.5, lead_time: '  ' },
  ], ctx());

  const view = async (key, params = {}) => (await s.renderView({ view: key, params })).blocks;
  const cardsOf = (block) => recordCards(block.data, block, block.link_targets);
  const recordsIn = async (key, params) => (await view(key, params)).find((b) => b.type === 'records');
  const entry = { default_view: doc.views[0].key, views: doc.views };
  /** 点卡片上的链接：走一遍页面拼地址、读地址的函数，再带着读出来的参数取目标页签 */
  const follow = async (card) => {
    const link = card.links.find((l) => l.view);
    if (!link) return { link: null };
    const url = new URL(toViewPath(entry, '7', link.view, link.params), 'http://x.invalid');
    const key = decodeURIComponent(url.pathname.split('/').pop());
    const block = await recordsIn(key, paramsFromQuery(url.searchParams));
    return { link, key, block, cards: cardsOf(block) };
  };

  console.log('一、从回件回到定义');
  const chains = { R1: ['L1', 'S2', 'D1'], R2: ['L1', 'S2', 'D1'], R3: ['L2', 'S4', 'D3'] };
  const replyCards = cardsOf(await recordsIn('replies'));
  for (const [reply, [line, spec, def]] of Object.entries(chains)) {
    let card = replyCards.find((c) => c.title === reply);
    const path = [];
    for (const [key, id] of [['line', line], ['spec', spec], ['definition', def]]) {
      const hop = card ? await follow(card) : { link: null };
      path.push(hop.link && hop.key === key && hop.cards.length === 1 && hop.cards[0].title === id ? id : `断在 ${key}`);
      card = hop.cards?.[0];
    }
    ok(`${reply} → ${line} → ${spec} → ${def}，每一跳只落在一行`, path.join() === [line, spec, def].join(), path);
  }

  console.log('二、回件卡上逐项看得到');
  const r1 = replyCards.find((c) => c.title === 'R1');
  const shown = Object.fromEntries([...r1.fields, ...r1.details].map((f) => [f.name, f]));
  const items = ['verbatim', 'unit_price', 'currency', 'unit', 'moq', 'tax_shipping', 'lead_time', 'basis'];
  ok('原话、单价、币种、单位、起订、税运、交期、依据都在卡上且有值', items.every((n) => shown[n] && !shown[n].empty && shown[n].label), items.filter((n) => !shown[n] || shown[n].empty));
  ok('回件日期在卡上', String(r1.date ?? '').includes('2026'), r1.date);
  ok('状态在卡上，写的是说法不是原值', r1.badges.length === 1 && r1.badges[0].text === '齐' && !r1.badges[0].undefinedValue, r1.badges);

  for (const [key, text] of [['spec', '已签认'], ['definition', '已通过']]) {
    const card = cardsOf(await recordsIn(key))[key === 'spec' ? 1 : 0];
    ok(`${key} 页的状态徽标是说法：${text}`, card.badges[0]?.text === text && !card.badges[0].undefinedValue, card.badges);
  }
  const bare = await recordsIn('replies');
  const noLabels = recordCards(bare.data, { ...bare, value_labels: undefined }, bare.link_targets).find((c) => c.title === 'R1');
  ok('组件里不写 value_labels 时，徽标显示原值', noLabels.badges[0]?.text === 'complete' && noLabels.badges[0].undefinedValue, noLabels.badges);

  console.log('三、逐项查缺');
  const gaps = await view('gaps');
  const gap = (title) => gaps.find((b) => b.title === title);
  const ids = (title) => cardsOf(gap(title)).map((c) => c.title);
  ok('单价没回：只列 R2', ids('单价没回').join() === 'R2', ids('单价没回'));
  ok('交期没回：空着的（R2、R3）、写成空串的（R4）、只敲了空格的（R5）都列出', ids('交期没回').join() === 'R2,R3,R4,R5', ids('交期没回'));
  const onlyNull = await s.query({ dataset: 'supplier_replies', filter: [{ col: 'lead_time', op: 'is_null' }], sort: [{ col: 'reply_id' }] });
  ok('换成 is_null 只查得到真正空着的两条', onlyNull.rows.map((r) => r.reply_id).join() === 'R2,R3', onlyNull.rows);
  const filled = await s.query({ dataset: 'supplier_replies', filter: [{ col: 'lead_time', op: 'not_null' }], sort: [{ col: 'reply_id' }] });
  const counted = await s.query({ dataset: 'supplier_replies', measures: [{ as: 'n', fn: 'count', col: 'lead_time' }] });
  ok('not_null 和带列的 count 把空串、只敲空格的当成填过了', filled.rows.map((r) => r.reply_id).join() === 'R1,R4,R5' && Number(counted.rows[0].n) === 3, { filled: filled.rows, counted: counted.rows });
  const r4 = replyCards.find((c) => c.title === 'R4').fields.find((f) => f.name === 'lead_time');
  ok('空串在卡上和没回长得一样', r4.empty === true && r4.text === '—', r4);
  const back = await follow(cardsOf(gap('单价没回'))[0]);
  ok('从查缺卡点回这条回件，只落在它一行', back.key === 'replies' && back.cards.length === 1 && back.cards[0].title === 'R2', back.cards?.map((c) => c.title));

  console.log('四、文字里写的限制');
  ok('下一级页签不带编号时列出全部', cardsOf(await recordsIn('line')).map((c) => c.title).join() === 'L1,L2');
  const block = await recordsIn('line', { line_id: 'L1' });
  const blank = recordCards({ ...block.data, rows: [{ ...block.data.rows[0], spec_id: null }] }, block, []);
  ok('这一行的编号为空时不给链接', blank[0].links.length === 0, blank[0].links);
  ok('数字列写空串直接拒收', await code(() => s.append('supplier_replies', [{ reply_id: 'R6', line_id: 'L1', unit_price: '' }], ctx())) === 'invalid');
  ok('日期列写空串直接拒收', await code(() => s.append('supplier_replies', [{ reply_id: 'R7', line_id: 'L1', replied_at: '' }], ctx())) === 'invalid');
  await s.upsert('quote_specs', [{ spec_id: 'S2', status: 'draft', definition_id: 'D1' }], ctx());
  const toLine = await follow(replyCards.find((c) => c.title === 'R1'));
  const toSpec = await follow(toLine.cards[0]);
  ok('规格事后改回草稿：链接照样点得开，看到现在的状态', toSpec.cards.length === 1 && toSpec.cards[0].title === 'S2' && toSpec.cards[0].badges[0].text === '草稿', toSpec.cards);
} finally {
  db.close();
  rmSync(DATA, { recursive: true, force: true });
}

console.log(`quote-trace-views-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
