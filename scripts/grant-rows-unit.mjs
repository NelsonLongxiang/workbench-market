#!/usr/bin/env node
/** 「改授权」的分组和挡位（web/src/grant-rows.ts、market-tool-names.ts）。这里管的是谁能用什么，重点核三样：
 *  动一行只动这一行；「只看」「能改」里没有管理类；名单里别的（只给到一张台的、认不出来的）一个不丢。不起实例。 */
import { DELEGATED_ONLY_NAMES } from '../server/src/delegated-tools.ts';
import { MCP_SCOPED_TOOLS, resolveScopedGrantSlug } from '../server/src/mcp-scope.ts';
import { MCP_TOOLS } from '../server/src/mcp-tools.ts';
import { BENCH_TOOL_SAYS, benchToolText } from '../web/src/bench-tool-names.ts';
import { cardKind, cardRow, cardsHeld, changeText, everyRow, fitsCard, flip, givable, levelOf, levelsOf, setLevel, strays, strayText, tokensAt, toolRows } from '../web/src/grant-rows.ts';
import { FREE_TOOL_SAYS, MARKET_TOOL_SAYS, PROXY_TOOL_SAYS, TOOL_GROUPS } from '../web/src/market-tool-names.ts';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => { console.log(`  ${cond ? '✓' : '✗'} ${name}${cond ? '' : `：${detail}`}`); if (cond) pass++; else fail++; };
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

// 和 GET /api/mcp/tools 一样的一份
const tools = MCP_TOOLS.map((t) => ({ name: t.name, description: t.description, category: t.category, ...(MCP_SCOPED_TOOLS.has(t.name) ? { scopable: true } : {}), ...(t.exempt ? { always_allowed: true } : {}),
  ...(DELEGATED_ONLY_NAMES.has(t.name) ? { delegated_only: true } : {}), ...(t.benchScoped ? { bench_scoped: true } : {}) }));
const kind = new Map(tools.map((t) => [t.name, t.category]));
const UP = [{ name: 'syn__look', category: 'read', description: '[syn] 看一眼。第二句不要' }, { name: 'syn__put', category: 'write', description: '[syn] 放一条' }, { name: 'kb__read', category: 'read', scopable: true, description: '[kb] Read' }, { name: 'brand_new', category: 'read', description: '新来的' }, { name: 'odd_kind', description: '没写是哪类' }];
const all = [...tools, ...UP], rows = toolRows(all, true), row = (key) => rows.find((r) => r.key === key);

console.log('一、名字和分组');
{
  const mine = tools.filter((t) => !t.bench_scoped), names = mine.map((t) => t.name);
  ok('市场自己的每个工具都有一句中文；多写的、漏写的都红', names.length > 30 && same(names, Object.keys(MARKET_TOOL_SAYS)), JSON.stringify([names.filter((n) => !MARKET_TOOL_SAYS[n]), Object.keys(MARKET_TOOL_SAYS).filter((n) => !names.includes(n))]));
  ok('不用给的、只凭委托的，和工具自己的标记对得上', same(Object.keys(FREE_TOOL_SAYS), mine.filter((t) => t.always_allowed).map((t) => t.name)) && same(Object.keys(PROXY_TOOL_SAYS), mine.filter((t) => t.delegated_only).map((t) => t.name)));
  const says = [...Object.values(MARKET_TOOL_SAYS), ...Object.values(BENCH_TOOL_SAYS)];
  ok('和台上的工具放在一起，说法也各不相同；不带分号和代号', new Set(says).size === says.length && says.every((s) => /[\u4e00-\u9fff]/.test(s) && !/[；;_]/.test(s)), says.filter((s, i) => says.indexOf(s) !== i).join());
  ok('拍板卡上市场自己的工具也写中文，代号在括号里', benchToolText('sop_publish') === '把流程上架（sop_publish）' && benchToolText('syn__look') === 'syn__look');
}
{
  const listed = rows.flatMap((r) => r.items.map((x) => x.tool));
  ok('能给的每个工具正好在一行里', same(listed, givable(all).map((t) => t.name)) && new Set(listed).size === listed.length);
  ok('台上的、不用给的、只凭委托的，一个都不摆出来', all.filter((t) => t.bench_scoped).length > 20 && all.filter((t) => t.bench_scoped || t.always_allowed || t.delegated_only).every((t) => !listed.includes(t.name)));
  ok('外接的一个上游一行，写它自己的名字和头一句说明；没归类的在「别的」里', row('up-syn')?.title === '外接：syn' && row('up-syn').items[0].says === 'look' && row('up-syn').items[0].hint === '看一眼。' && same(row('other').items.map((x) => x.tool), ['brand_new', 'odd_kind']));
  const other = toolRows(all, false), six = ['session_list', 'session_read', 'session_watch_list', 'session_say', 'session_watch_note', 'session_watch_add_rounds'], four = ['owner_choice_list', 'owner_lesson_list', 'owner_lesson_write', 'owner_lesson_judge'];
  ok('来改的不是属主本人：只有他给得出去的那两组不摆，也不混进「别的」，别的组一个不少', same(row('session').items.map((x) => x.tool), six) && same(row('lesson').items.map((x) => x.tool), four) && other.map((r) => r.key).join() === rows.map((r) => r.key).filter((k) => !['session', 'lesson'].includes(k)).join() && !other.some((r) => r.items.some((x) => [...six, ...four].includes(x.tool))));
  ok('它已经有的，别人看得到、收得回，写明只有属主本人给得出去', strays(['session_say', 'use_url', 'owner_lesson_write'], other).join() === 'session_say,owner_lesson_write' && ['session_say', 'owner_lesson_write'].every((t) => /只有属主本人给得出去/.test(strayText(t, all))) && !strays(['session_say', 'owner_lesson_write'], rows).length);
  ok('每一组里先看的、再改的、最后管理的', TOOL_GROUPS.every((g) => { const n = Object.keys(g.says).map((t) => ['read', 'write', 'admin'].indexOf(kind.get(t))); return n.every((x, i) => x >= 0 && (i === 0 || x >= n[i - 1])); }));
}

console.log('二、挡位');
{
  const of = (tokens) => new Set(tokens.map((t) => all.find((x) => x.name === t.split('@')[0]).category ?? '没写'));
  ok('「只看」全是只读的；「能改」是只读加会改的，没有管理类；「全给」一个不少', rows.every((r) => [...of(tokensAt(r, 'read'))].every((c) => c === 'read') && [...of(tokensAt(r, 'write'))].every((c) => c === 'read' || c === 'write') && tokensAt(r, 'all').length === r.items.length));
  ok('没写明是哪类的，只在「全给」和「挑几个」里', !tokensAt(row('other'), 'write').includes('odd_kind') && tokensAt(row('other'), 'all').includes('odd_kind'));
  ok('没有那一类的不出那一挡；只有一样的不出「挑几个」', levelsOf(row('design')).join() === 'none,read' && levelsOf(row('change')).join() === 'none,read,write,some' && levelsOf(row('up-kb')).join() === 'none,read' && levelsOf(row('card')).join() === 'none,read,write,all,some');
  ok('「全部一起」的「只看」「能改」里没有管理类', ['read', 'write'].every((l) => tokensAt(everyRow(rows), l).every((t) => all.find((x) => x.name === t).category !== 'admin')) && tokensAt(everyRow(rows), 'write').length > 15);
  const every = everyRow(rows), ten = ['session', 'lesson'].flatMap((k) => tokensAt(row(k), 'write')), less = everyRow(toolRows(all, false)).note;
  ok('进会话的、读他的选择的要单独给：「全部一起」给到哪一挡都不带上，已经给了的不动；换成「不给」才一起收回；那一行写明不带哪几组，没摆出来的不提', every.note.includes('还有「进会话」「属主的选择和经验」') && !/进会话|经验/.test(less) && ten.length === 10 && ['read', 'write', 'all'].every((l) => !setLevel(every, l, []).some((t) => ten.includes(t)) && same(setLevel(every, l, ten).filter((t) => ten.includes(t)), ten)) && setLevel(every, 'none', ten).length === 0);
}
{
  // 名单里混着各种写法：别的行的、只给到一张台的、删了的台的、下线的工具、没连上的上游
  const cards = [{ id: 7, name: '合成甲台', kind: 'app' }, { id: 8, name: '合成乙台', kind: 'sop' }, { id: 9, name: '合成丙台', kind: 'other' }];
  const pool = [...all.map((t) => t.name), 'workbench_vars_set@7', 'app_files_list@7', 'app_files_list@9', 'sop_run_list@8', 'kb__read@9', 'use_url@999', 'gone_tool', 'down__put'];
  let seed = 20261225; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  let moved = 0, wrong = null, lost = null, order = null;
  for (let i = 0; i < 400; i++) {
    const held = pool.filter(() => rnd() < 0.4).sort(() => rnd() - 0.5), many = [...rows, everyRow(rows), ...cards.map((c) => cardRow(all, c, held))];
    const r = many[Math.floor(rnd() * many.length)], l = levelsOf(r).filter((x) => x !== 'some')[Math.floor(rnd() * (levelsOf(r).filter((x) => x !== 'some').length))];
    const next = setLevel(r, l, held), own = new Set(r.items.map((x) => x.token)), beside = r.items.filter((x) => x.beside && held.includes(x.token)).map((x) => x.token);
    if (!same(next.filter((t) => own.has(t)), [...tokensAt(r, l), ...(l === 'none' ? [] : beside)])) wrong ??= [r.key, l, next];
    if (held.filter((t) => !own.has(t)).join() !== next.filter((t) => !own.has(t)).join()) lost ??= [r.key, l];
    if (held.filter((t) => next.includes(t)).join() !== next.filter((t) => held.includes(t)).join() || new Set(next).size !== next.length) order ??= [r.key, l];
    if (!beside.length && levelOf(r, new Set(next)) !== l) wrong ??= ['读回来不是那一挡', r.key, l];
    moved++;
  }
  ok('换到某一挡：这一行正好是那一挡的那几个，读回来也是那一挡', moved === 400 && wrong === null, JSON.stringify(wrong));
  ok('换一行，别的行、只给到一张台的、认不出来的一个不动', lost === null, JSON.stringify(lost));
  ok('原来就有的先后不变，不会出两份', order === null, JSON.stringify(order));
  ok('全不给就是空的：「全部一起」点「不给」，只收回这些行里的', setLevel(everyRow(rows), 'none', ['use_url', 'gone_tool', 'use_url@7']).join() === 'gone_tool,use_url@7');
  ok('一个一个勾：勾上接在后面，再点一下去掉', flip(['a'], 'b').join() === 'a,b' && flip(['a', 'b'], 'a').join() === 'b');
}

console.log('三、只给到某张台');
{
  const url = { app: '/apps/x/', sop: '/sop/x/' }, bad = [...MCP_SCOPED_TOOLS].filter((t) => ['app', 'sop'].some((k) => fitsCard(t, k) !== (resolveScopedGrantSlug(t, 'x', (u) => (u === url[k] ? 1 : null)) === 1)));
  ok('哪种台摆哪些工具，和服务端认目标的规矩一样', MCP_SCOPED_TOOLS.size > 15 && bad.length === 0, bad.join());
  ok('别处的台只摆按台号认的', [...MCP_SCOPED_TOOLS].filter((t) => fitsCard(t, 'other')).every((t) => t.startsWith('workbench_') || t === 'use_url'));
  ok('台是哪种，照它的地址认', cardKind('/apps/x/') === 'app' && cardKind('/sop/x/') === 'sop' && cardKind('http://a.invalid/apps/x/') === 'other' && cardKind('') === 'other');
  const app = cardRow(all, { id: 7, name: '甲', kind: 'app' }, []), read = tokensAt(app, 'read');
  ok('每一个都带着这张台的编号；只有能限定到台的', app.items.every((x) => x.token === `${x.tool}@7` && (MCP_SCOPED_TOOLS.has(x.tool) || x.tool === 'kb__read')) && read.length > 2 && !app.items.some((x) => x.tool.startsWith('sop_')));
  ok('外接的只能单独勾，不跟着挡位给', app.items.find((x) => x.tool === 'kb__read').beside === true && !tokensAt(app, 'all').includes('kb__read@7'));
  const odd = cardRow(all, { id: 9, name: '丙', kind: 'other' }, ['app_files_list@9', 'app_files_list@7']);
  ok('它已经有的，对这种台没用也照样摆出来，能点掉', odd.items.some((x) => x.token === 'app_files_list@9' && x.beside) && !odd.items.some((x) => x.token.endsWith('@7')) && !setLevel(odd, 'none', ['app_files_list@9']).length);
  ok('单独给过的台照先后列，删了的不算', cardsHeld(['use_url@9', 'use_url@7', 'use_url@999', 'workbench_check@9', 'use_url'], [{ id: 7 }, { id: 9 }]).join() === '9,7');
}

console.log('四、名单里剩下的，和改了多少');
{
  const held = ['use_url', 'skills_list', 'use_url@999', 'down__put', 'use_url@7'], left = strays(held, [...rows, cardRow(all, { id: 7, name: '甲', kind: 'app' }, held)]);
  ok('哪一行都没有的列在最后，一个不漏', left.join() === 'skills_list,use_url@999,down__put', left.join());
  ok('谁都能用的说不用单独给；别的照旧说为什么用不上', strayText('skills_list', all).includes('谁都能用') && strayText('use_url@999', all).includes('999') && !strayText('down__put', all).includes('谁都能用'));
  ok('多给几个、收回几个分开说；没动就是空的，只换先后不算动', changeText(['a', 'b'], ['b', 'c', 'd']) === '多给 2 个，收回 1 个' && changeText(['a', 'b'], ['b', 'a']) === '' && changeText(['a'], []) === '收回 1 个');
}

console.log(`\n${pass} 过，${fail} 没过`);
process.exit(fail ? 1 : 0);
