#!/usr/bin/env node
/** 端点计数冒烟（direct-10eba7cb · K1/K2/K3 自查版 · 独立实例）：
 *  K1 连续两请求计数+2、跨重启持久并续增；K2 业务端点契约不变（/api/tasks 信封仍全字段）；
 *  K3 /api/stats 可读（per-endpoint 总量 + 按日分桶）；
 *  K4 路径里填的值不进统计：随口编的工具名、结果编号只记到各自接口的那一个键上，键的个数不随外来的值增长；
 *  K5 早先按网址原样记的旧行：读的时候合并到今天的键上，次数一次不少。取结果的旧行（键里是一次性编号）启动时就在库里按天并好，
 *  别的旧行原样留在库里；再启动一次什么都不变。
 *  K6 出错次数：回了 5xx 的另记一笔，按天；4xx 不算出错；门户那边的 5xx（台没在运行）只算出错、不算使用；跨重启还在。
 *  K5 的旧行只能直接写库（现在的代码写不出那种行），写在两次启动之间；核对也直接读库：接口上看不出并没并。 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const DATA = 'tmp/e2e-stats-data';
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${x}`); } };

async function waitReady(url, ms = 20000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.status < 500) return true; } catch { }
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
const start = (extra = {}) => spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.ts'], {
  cwd: 'server', env: { ...process.env, MCP_GATEWAY: 'on', NODE_ENV: 'test', PORT: String(PORT), DATA_DIR: `../${DATA}`, ADMIN_TOKEN: 'synthetic-stats-admin', ...extra }, stdio: ['ignore', 'pipe', 'pipe'],
});
const stats = async () => (await fetch(`${BASE}/api/stats`)).json();

rmSync(DATA, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });
let child = start();
if (!(await waitReady(BASE + '/api/health'))) { console.log('  ✗ 实例未就绪'); child.kill(); process.exit(1); } // 先停起的服务端再退，免得留成孤儿

try {
  // K1：基线 → 两连击 → +2
  await fetch(`${BASE}/api/workbenches`);
  await new Promise((r) => setTimeout(r, 300));
  const s0 = await stats();
  const before = s0.endpoints.find((e) => e.endpoint === '/api/workbenches')?.total ?? 0;
  await fetch(`${BASE}/api/workbenches`);
  await fetch(`${BASE}/api/workbenches`);
  await new Promise((r) => setTimeout(r, 300));
  const s1 = await stats();
  const after = s1.endpoints.find((e) => e.endpoint === '/api/workbenches')?.total ?? 0;
  ok('K1 两连击计数 +2', after - before === 2, `${before} → ${after}`);

  // 路径参数规范化：/api/sop/runs/:id 不炸且聚合
  await fetch(`${BASE}/api/sop/runs/1`).catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  const s2 = await stats();
  ok('数字段折叠为 :id', !s2.endpoints.some((e) => /\/api\/sop\/runs\/\d+/.test(e.endpoint)));

  // K4：没有会话的请求（401）照样计数，但路径里的值不进键
  const ids = Array.from({ length: 5 }, (_, i) => `Zm9vYmFyYmF6cXV4${i}`);
  const codes = [];
  for (const id of ids) codes.push((await fetch(`${BASE}/api/mcp-rest/results/${id}`)).status, (await fetch(`${BASE}/api/mcp-rest/tools/${id}`, { method: 'POST' })).status);
  await new Promise((r) => setTimeout(r, 300));
  const s2b = await stats();
  const total = (s, k) => s.endpoints.find((e) => e.endpoint === k)?.total ?? 0;
  ok('K4 准备：十次都是 401（没带会话）', codes.every((c) => c === 401), JSON.stringify(codes));
  ok('K4 结果编号、编的工具名都不进统计，五次记在一个键上', !JSON.stringify(s2b).includes('Zm9vYmFyYmF6') && total(s2b, '/api/mcp-rest/results/:id') === 5 && total(s2b, '/api/mcp-rest/tools/:name') === 5, JSON.stringify(s2b.endpoints.map((e) => e.endpoint)));

  // K6：台没在运行，经门户打开回 5xx
  const ADMIN = { 'X-Admin-Token': 'synthetic-stats-admin', 'Content-Type': 'application/json' };
  const today = new Date().toISOString().slice(0, 10), of = (s, k) => s.endpoints.find((e) => e.endpoint === k);
  const card = await (await fetch(`${BASE}/api/workbenches`, { method: 'POST', headers: ADMIN, body: JSON.stringify({ name: '没在运行的台', url: `http://127.0.0.1:${await freePort()}/`, description: '合成：端口上没有服务' }) })).json();
  const down = []; for (let i = 0; i < 3; i++) down.push((await fetch(`${BASE}/go/${card.id}/`, { redirect: 'manual' })).status);
  await new Promise((r) => setTimeout(r, 300));
  const s2c = await stats();
  ok('K6 台没在运行：门户的三次 5xx 记成出错，不算使用', down.every((c) => c >= 500) && of(s2c, '/go/:id')?.errors?.[today] === 3 && of(s2c, '/go/:id').total === 0 && Object.keys(of(s2c, '/go/:id').by_day).length === 0, JSON.stringify([down, of(s2c, '/go/:id')]));
  ok('K6 没带会话的 401 不算出错；没出过错的接口不带 errors', s2c.endpoints.filter((e) => e.errors).map((e) => e.endpoint).join() === '/go/:id', JSON.stringify(s2c.endpoints.filter((e) => e.errors)));

  // K1：跨重启持久并续增
  child.kill();
  await new Promise((r) => setTimeout(r, 800));
  // K5：放进早先那种旧行（每取一次结果一行；台页面的查看凭证、用户名也在网址里）
  const old = new DatabaseSync(`${DATA}/workbench-market.db`);
  const ins = old.prepare('INSERT INTO endpoint_stats (endpoint, day, hits) VALUES (?, ?, ?)');
  for (let i = 0; i < 40; i++) ins.run(`/api/mcp-rest/results/b2xkLXJlc3VsdA${i}`, i % 2 ? '2026-01-01' : '2026-01-02', i < 10 ? 3 : 1); // 每天 5 行三次、15 行一次
  ins.run('/api/mcp-rest/results/b2xkLXJlc3VsdA0', '2026-01-01', 2); // 同一个编号跨了零点：两天各有一行
  ins.run('/api/mcp-rest/results/:id', '2026-01-01', 7); // 同一天模板那一行已经在，自己也出过错
  old.exec("UPDATE endpoint_stats SET errors = 5 WHERE endpoint = '/api/mcp-rest/results/:id' AND day = '2026-01-01'");
  ins.run('/api/mcp-rest/downloads/:ticket', '2026-01-01', 6);
  old.exec("UPDATE endpoint_stats SET errors = 2 WHERE endpoint IN ('/api/mcp-rest/results/b2xkLXJlc3VsdA1', '/api/mcp-rest/results/b2xkLXJlc3VsdA3')");
  ins.run('/go/:id/~wm/mf3k2a.0123456789abcdef0123456789abcdef/index.html', '2026-01-01', 3);
  ins.run('/go/:id/app.js', '2026-01-01', 4);
  ins.run('/api/local-accounts/someone/unlock', '2026-01-01', 2);
  old.close();
  const past = () => { // 库里今天以前的行：不受正在记的请求影响
    const db = new DatabaseSync(`${DATA}/workbench-market.db`, { readOnly: true });
    const rows = db.prepare("SELECT endpoint, day, hits FROM endpoint_stats WHERE day < '2026-02-01' ORDER BY endpoint, day").all().map((r) => `${r.day} ${r.endpoint} ${r.hits}`);
    db.close();
    return JSON.stringify(rows);
  };
  child = start();
  if (!(await waitReady(BASE + '/api/health'))) { console.log('  ✗ 重启失败'); throw new Error('重启失败'); } // 抛出去让 finally 停服务端
  const s3 = await stats();
  const persisted = s3.endpoints.find((e) => e.endpoint === '/api/workbenches')?.total ?? 0;
  const stopped = total(s2c, '/api/workbenches'); // 停之前最后一次读数
  ok('K1 跨重启计数持久', stopped > after && persisted === stopped, `重启后 ${persisted} vs ${stopped}`);
  await fetch(`${BASE}/api/workbenches`);
  await fetch(`${BASE}/go/${card.id}/`, { redirect: 'manual' });
  await new Promise((r) => setTimeout(r, 300));
  const s4 = await stats();
  const resumed = s4.endpoints.find((e) => e.endpoint === '/api/workbenches')?.total ?? 0;
  ok('K6 同一天又出一次错，接着往上加', of(s4, '/go/:id')?.errors?.[today] === 4, JSON.stringify(of(s4, '/go/:id')));
  ok('K1 重启后续增 +1', resumed === persisted + 1, `${persisted} → ${resumed}`);

  // K5：旧行读的时候合并，次数不少，按日分桶也对；库里的旧行不动
  const text = JSON.stringify(s3);
  const res = s3.endpoints.find((e) => e.endpoint === '/api/mcp-rest/results/:id');
  ok('K5 四十一行旧的取结果合成一个键，次数和按日分桶都对', res?.total === 74 && res.by_day['2026-01-01'] === 39 && res.by_day['2026-01-02'] === 30 && !text.includes('b2xkLXJlc3VsdA'), JSON.stringify(res));
  ok('K5 并行的时候，出错次数也加在一起，模板那一行原来的也在里面', JSON.stringify(res?.errors) === '{"2026-01-01":9}', JSON.stringify(res));
  ok('K6 跨重启，出错次数还在', of(s3, '/go/:id')?.errors?.[today] === 3, JSON.stringify(of(s3, '/go/:id')));
  ok('K5 门户旧行合成 /go/:id，查看凭证不再读得到', total(s3, '/go/:id') === 7 && !text.includes('~wm'));
  ok('K5 用户名不再读得到，次数记在 /api/local-accounts/:id/unlock', total(s3, '/api/local-accounts/:id/unlock') === 2 && !text.includes('someone'));
  ok('K5 同一个端点只出现一次', new Set(s3.endpoints.map((e) => e.endpoint)).size === s3.endpoints.length);
  const want = JSON.stringify(['2026-01-01 /api/local-accounts/someone/unlock 2', '2026-01-01 /api/mcp-rest/downloads/:ticket 6', '2026-01-01 /api/mcp-rest/results/:id 39', '2026-01-02 /api/mcp-rest/results/:id 30',
    '2026-01-01 /go/:id/app.js 4', '2026-01-01 /go/:id/~wm/mf3k2a.0123456789abcdef0123456789abcdef/index.html 3']);
  ok('K5 库里：四十一行旧的取结果并成一天一行，别的旧行原样留着', past() === want, past());

  // K3：结构（per-endpoint 总量 + 按日分桶 + generated_at）
  ok('K3 stats 结构（total/by_day/generated_at）', s4.endpoints.every((e) => typeof e.total === 'number' && e.by_day && Object.keys(e.by_day).length > 0) && !!s4.generated_at, JSON.stringify(s4.endpoints[0]));
  ok('K3 stats 自身不计入', !s4.endpoints.some((e) => e.endpoint === '/api/stats'));

  // K2：业务契约不变（/api/tasks 信封字段仍全）
  const t = await (await fetch(`${BASE}/api/tasks`, { headers: { 'X-Admin-Token': 'synthetic-stats-admin' } })).json();
  ok('K2 /api/tasks 契约不变（tasks/sources/generated_at）', Array.isArray(t.tasks) && 'sources' in t && 'generated_at' in t);
  ok('K2 静态/非 api 路径不计（/tasks 页只按 URL 计一次，/ 不计）', !s4.endpoints.some((e) => e.endpoint === '/'));

  // K5：并过以后再启动一次，不会再加一遍
  child.kill();
  await new Promise((r) => setTimeout(r, 800));
  child = start({ WM_OUTBOUND: 'off' }); // 对外断开时「全部检测」回 503，拿它当接口自己出错
  if (!(await waitReady(BASE + '/api/health'))) { console.log('  ✗ 再次重启失败'); throw new Error('再次重启失败'); }
  ok('K5 再启动一次，旧行一行一次都不变', past() === want, past());
  const before6 = of(await stats(), '/api/check-all')?.total ?? 0, refused = [];
  for (let i = 0; i < 2; i++) refused.push((await fetch(`${BASE}/api/check-all`, { method: 'POST', headers: ADMIN })).status);
  await new Promise((r) => setTimeout(r, 300));
  const e6 = of(await stats(), '/api/check-all');
  ok('K6 接口回 503：次数照常加，出错次数也加', refused.join() === '503,503' && e6?.total === before6 + 2 && e6.errors?.[today] === 2, JSON.stringify([refused, e6]));
} finally {
  child.kill();
  await new Promise((r) => setTimeout(r, 500));
}
console.log(`\n===== 端点计数冒烟 ${pass + fail} 项：${pass} 通过 / ${fail} 失败 =====`);
process.exit(fail ? 1 : 0);
