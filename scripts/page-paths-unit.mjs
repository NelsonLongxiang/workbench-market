#!/usr/bin/env node
/** 站内页面路径的单测（web/src/page-paths.ts）：卡片上只把站内真有的页面做成链接；路由表和内置路由注册清单（web/src/cordis-shell/route-manifest.ts）及 App.tsx 一致。全是合成值。 */
import { readFileSync } from 'node:fs';
import { PAGE_SEGMENTS, RETIRED_EXTENSION_PATHS, RETIRED_REDIRECTS, fallbackPlace, pageLink, retiredExtensionPath, retiredRedirect } from '../web/src/page-paths.ts';
import { BUILT_IN_ROUTE_MANIFEST, manifestPageSegments } from '../web/src/cordis-shell/route-manifest.ts';
import { tabTitle } from '../web/src/tab-title.ts';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${extra}`); } };

const app = readFileSync(new URL('../web/src/App.tsx', import.meta.url), 'utf8');
const pages = manifestPageSegments(BUILT_IN_ROUTE_MANIFEST);
const strayLiteralRoutes = [...app.matchAll(/<Route\s+[^>]*path="\/([a-z0-9-]+)/g)].map((m) => m[1]);
ok('页面首段和 BUILT_IN_ROUTE_MANIFEST 一致（加删页面没跟上就红）', JSON.stringify(pages) === JSON.stringify([...PAGE_SEGMENTS].sort()), JSON.stringify({ pages, listed: PAGE_SEGMENTS }));
ok('App.tsx 无绕过内置路由清单的硬编码字面量路由', strayLiteralRoutes.length === 0, JSON.stringify({ strayLiteralRoutes }));
ok('站内页面原样给：带子路径、查询串、锚点的也算；「/」本身也算', pageLink('/work-items/wi_1') === '/work-items/wi_1' && pageLink('/mcp-gateways?access_request=3') === '/mcp-gateways?access_request=3'
  && pageLink('/team#x') === '/team#x' && pageLink('/') === '/' && pageLink('/?a=1') === '/?a=1');
ok('接口地址不给：/api/…', pageLink('/api/principals/pending') === null && pageLink('/api') === null);
ok('验收回跳页是站内真有的页面：带子路径参数原样给', pageLink('/accept-handoff?bench=demo&view=accept&version=1&kind=request') === '/accept-handoff?bench=demo&view=accept&version=1&kind=request');
ok('路由表里没有的页面不给（/teams、/a2a-peers）', pageLink('/teams') === null && pageLink('/a2a-peers?peer=1') === null);
ok('不是站内路径的不给：外链、//主机、相对路径、空、不是字符串、带控制字符', pageLink('https://evil.invalid/team') === null && pageLink('//evil.invalid/team') === null
  && pageLink('team') === null && pageLink('') === null && pageLink(null) === null && pageLink(7) === null && pageLink('/team\n') === null && pageLink('/team\\x') === null);

ok('没给可用链接时的缺省去处：关系提议、团队状态去团队页；没有页面的写一句；认不出的来源什么都不给', fallbackPlace('relation-proposals').link === '/team' && fallbackPlace('team-health').link === '/team' && fallbackPlace('mcp-access').link === '/mcp-gateways?tab=requests'
  && fallbackPlace('a2a-peers').link === '' && fallbackPlace('a2a-peers').text.length > 0 && fallbackPlace('bogus').link === '' && fallbackPlace('bogus').text === '');

ok('删掉的页面有去处：/skills（和它下面的地址、带参数的）跳到市场的「技能」分类；别的地址不归它管', retiredRedirect('/skills') === '/market?k=技能' && retiredRedirect('/skills/x') === '/market?k=技能' && retiredRedirect('/skills?layer=2') === '/market?k=技能' && retiredRedirect('/skillsx') === null && retiredRedirect('/market') === null && retiredRedirect('/toString') === null);
ok('#1094 待属主看板退役：/owner-pending（含子路径、锚点）跳回全景的「等你拍板」；不再是站内页面，旧的看板链接不做成卡片链接', retiredRedirect('/owner-pending') === '/' && retiredRedirect('/owner-pending#3') === '/' && retiredRedirect('/owner-pending/x') === '/' && retiredRedirect('/owner-pendingx') === null && pageLink('/owner-pending#3') === null);
ok('删掉的页面不在页面清单里（不再是页面），去处都是站内真有的页面', Object.keys(RETIRED_REDIRECTS).every((k) => !PAGE_SEGMENTS.includes(k)) && Object.values(RETIRED_REDIRECTS).every((to) => pageLink(to) === to));
ok('生命周期全景清退（属主 2026-12-21）：/lifecycle（含子路径、参数）跳回全景；不再是站内页面、不在内置路由清单里，旧链接不做成卡片链接',
  retiredRedirect('/lifecycle') === '/' && retiredRedirect('/lifecycle/board') === '/' && retiredRedirect('/lifecycle?x=1') === '/' && retiredRedirect('/lifecycles') === null
  && !PAGE_SEGMENTS.includes('lifecycle') && pageLink('/lifecycle') === null && !BUILT_IN_ROUTE_MANIFEST.some((r) => r.path.split('/')[1] === 'lifecycle' || r.pluginId === 'wm.page.lifecycle'));
ok('已清退的页面扩展也不再挂：按首段认（含首尾斜杠、子路径、参数），别的地址和只是前缀相同的不算；表里的页面都有去处',
  retiredExtensionPath('/lifecycle') && retiredExtensionPath('lifecycle/') && retiredExtensionPath(' /lifecycle/x ') && retiredExtensionPath('/lifecycle?a=1')
  && !retiredExtensionPath('/lifecycles') && !retiredExtensionPath('/knowledge') && !retiredExtensionPath('') && !retiredExtensionPath('/')
  && [...RETIRED_EXTENSION_PATHS].every((k) => Object.hasOwn(RETIRED_REDIRECTS, k)));
ok('浏览器标签：先写具体的，再写在哪一页，最后写市场；一样的只写一遍；市场自己那一页不写两遍', tabTitle(['合成事项', '合成事项', '事项']) === '合成事项 · 事项 · 工作台市场' && tabTitle(['事项']) === '事项 · 工作台市场' && tabTitle(['工作台市场']) === '工作台市场' && tabTitle([]) === '工作台市场');
ok('浏览器标签：还没读到名字（…、空、没有）和不是文字的跳过；数字照写；两头的空白去掉', tabTitle(['…', '经验库']) === '经验库 · 工作台市场' && tabTitle([undefined, null, '  ', { type: 'b' }, ['x'], '事项']) === '事项 · 工作台市场' && tabTitle([12, ' 甲 ']) === '12 · 甲 · 工作台市场');
console.log(`\npage-paths-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
