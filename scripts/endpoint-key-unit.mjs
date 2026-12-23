#!/usr/bin/env node
/**
 * 端点计数的键（server/src/endpoint-key.ts，纯函数，不开库不起服务）。
 *   规则一：键是路由模板，路径里填的值不进键；只有 slug 和工具名在请求成功时保留。拿登记着的全部路由（surfaces/routes.json）逐条核，新加的路由自动在内。
 *   规则二：早先按网址原样记的旧行，读的时候合并成同样的键；合并过的再合并一次不变。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { endpointKey, normalizeEndpoint, storedKeyFold } from '../server/src/endpoint-key.ts';

let n = 0;
const check = (name, fn) => { fn(); n++; console.log(`  ✓ ${name}`); };
const templates = [...new Set(JSON.parse(readFileSync('surfaces/routes.json', 'utf8')).apps.flat()
  .map((row) => /^[A-Z]+ (\/\S*)/.exec(row)?.[1]).filter((p) => p?.startsWith('/api/') || p?.startsWith('/^')))];
const withParams = templates.filter((t) => t.startsWith('/api/') && t.includes('/:'));
const KEPT = (t, name) => name === 'slug' || t === '/api/mcp-rest/tools/:name';
/** 把模板的每个参数填成一个认得出来的值，返回网址和各参数填的值 */
const fill = (t) => {
  const vals = [];
  const url = t.split('/').map((s, i) => { const m = /^:([A-Za-z_]+)/.exec(s); if (!m) return s; vals.push({ name: m[1], v: `S3cret-${i}-x9` }); return vals.at(-1).v; }).join('/');
  return { url, vals };
};
const fold = storedKeyFold(templates);

check(`登记着的 ${withParams.length} 条带参数的接口：填在路径里的值不进键，只有 slug 和工具名在成功时保留`, () => {
  assert.ok(withParams.length > 150, `路由快照只读到 ${withParams.length} 条`);
  for (const t of withParams) {
    const { url, vals } = fill(t);
    for (const { name, v } of vals) {
      assert.equal(endpointKey(t, url, true).includes(v), KEPT(t, name), `${t} 成功时 :${name}`);
      assert.equal(endpointKey(t, url, false).includes(v), false, `${t} 失败时 :${name}`);
    }
  }
});
check('同一条路由不管填什么，失败的请求只有一个键：键的个数不随外来的值增长', () => {
  for (const t of withParams) assert.equal(new Set(['a', 'b', '%5Bc', '7'].map((v) => endpointKey(t, t.replace(/:[A-Za-z_]+(\([^)]*\))?/g, v), false))).size, 1, t);
});
check('参数的叫法不变：数字编号照旧是 :id，票是 :ticket；网址的大小写、末尾斜杠不影响键', () => {
  assert.equal(endpointKey('/api/sop/runs/:id(\\d+)/finish', '/api/sop/runs/42/finish'), '/api/sop/runs/:id/finish');
  assert.equal(endpointKey('/api/bench-views/:bench/datasets/:name', '/api/bench-views/1984/datasets/orders'), '/api/bench-views/:id/datasets/:id');
  assert.equal(endpointKey('/api/skills/dl/:ticket', '/api/skills/DL/abc'), '/api/skills/dl/:ticket');
  assert.equal(endpointKey('/api/mcp-rest/results/:id', '/API/mcp-rest/Results/Zm9v/'), '/api/mcp-rest/results/:id');
  assert.equal(endpointKey('/api/apps/:slug/data', '/api/apps/demo/data'), '/api/apps/demo/data');
  assert.equal(endpointKey('/api/apps/:slug/data', '/api/apps/demo/data', false), '/api/apps/:slug/data');
  assert.equal(endpointKey('/api/mcp-rest/tools/:name', '/api/mcp-rest/tools/dataset_query'), '/api/mcp-rest/tools/dataset_query');
  assert.equal(endpointKey('/api/health', '/api/health'), '/api/health');
});
check('门户只有一个键：后面的路径是上游自己的，12 小时有效的查看凭证也在里面', () => {
  const cap = 'mf3k2a.' + 'ab12'.repeat(8);
  for (const u of ['/go/12', '/go/12/', `/go/12/~wm/${cap}/index.html`, `/go/12/~WM/${cap}`, '/go/12/reset/a-token-of-the-upstream', '/go/:id/assets/x.js']) assert.equal(endpointKey(/^\/go\/(\d+)(.*)$/, u), '/go/:id', u);
  assert.equal(normalizeEndpoint('/go/abc'), '/go/abc');
});
check('旧行合并：取结果的编号、数据集名、用户名、主体编号、文件名都收成占位，次数记到今天的同一个键上', () => {
  for (const [old, want] of [
    ['/api/mcp-rest/results/Zm9vYmFyYmF6cXV4MTIz', '/api/mcp-rest/results/:id'],
    ['/api/bench-views/:id/datasets/orders/rows', '/api/bench-views/:id/datasets/:id/rows'],
    ['/api/local-accounts/someone/unlock', '/api/local-accounts/:id/unlock'],
    ['/api/principals/user%3Asomeone/access', '/api/principals/:id/access'],
    ['/api/mcp-rest/apps/demo/files/plan.xlsx', '/api/mcp-rest/apps/demo/files/:id'],
    ['/api/apps/demo/data', '/api/apps/demo/data'],
    ['/api/mcp-rest/tools/dataset_query', '/api/mcp-rest/tools/dataset_query'],
    ['/go/:id/~wm/mf3k2a.0123/index.html', '/go/:id'],
  ]) assert.equal(fold(old), want, old);
});
check('旧行合并：和带参数的路由撞形状的固定路由照自己的名字；早已退役、没有对应路由的旧键只按网址规则走', () => {
  assert.equal(fold('/api/work-items/teams'), '/api/work-items/teams');
  assert.equal(fold('/api/skills/role-packs'), '/api/skills/role-packs');
  assert.equal(fold('/api/areas/sales/specs/activate'), '/api/areas/:id/specs/activate');
  assert.equal(fold('/api/areas/sales/specs/:id'), '/api/areas/:id/specs/:id');
  assert.equal(fold('/api/retired-long-ago/x/7'), '/api/retired-long-ago/x/:id');
});
check('今天写下的每一个键，读的时候再合并一次都不变', () => {
  for (const t of templates.filter((x) => x.startsWith('/api/'))) for (const ok of [true, false]) { const k = endpointKey(t, fill(t).url, ok); assert.equal(fold(k), k, t); }
  assert.equal(fold('/go/:id'), '/go/:id');
});
console.log(`endpoint-key-unit: ${n} passed / 0 failed`);
