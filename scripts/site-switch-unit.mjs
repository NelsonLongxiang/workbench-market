#!/usr/bin/env node
/** 左上角切换的地址单测（web/src/site-switch.ts）：只认 http(s)；没给、写错、带账号密码、含空白的都不显示切换。 */
const { dataCenterHref } = await import('../web/src/site-switch.ts');
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('  ✓', n); } else { fail++; console.log('  ✗', n, x); } };
ok('http 地址照用', dataCenterHref('http://erp.example:3210/') === 'http://erp.example:3210/');
ok('https 地址照用，两端空白去掉', dataCenterHref('  https://erp.example/plm  ') === 'https://erp.example/plm');
ok('没给、空串、不是字符串：不显示', dataCenterHref(undefined) === null && dataCenterHref('') === null && dataCenterHref('   ') === null && dataCenterHref(42) === null && dataCenterHref(null) === null);
ok('不是 http(s)：javascript:、data:、ftp:、file: 都不用', ['javascript:alert(1)', 'data:text/html,x', 'ftp://erp.example/', 'file:///etc/passwd'].every((u) => dataCenterHref(u) === null));
ok('相对路径、协议相对地址、写错的：不用', ['/plm', '//erp.example/', 'erp.example:3210', 'http://'].every((u) => dataCenterHref(u) === null));
ok('带账号密码的：不用（密码不进页面）', dataCenterHref('http://user:pw@erp.example/') === null && dataCenterHref('http://user@erp.example/') === null);
ok('中间含空白：不用', dataCenterHref('http://erp.example/a b') === null);
console.log(`\nsite-switch-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
