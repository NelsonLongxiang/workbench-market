#!/usr/bin/env node
// ci-suite: identity
/**
 * 判定比对报告的「接口合计」入口（judgment-compare-report.mjs --snapshot / --since）的单测。
 * 生产上不开 WM_JUDGMENT_COMPARE_OUT（每比一次加一行、不轮转），报告改拿 GET /api/judgment/compare 的应答出；
 * 这里核它和逐行输出（--from）出的是同一份数。
 *
 *   一、同一个实例、同一批请求：--from 逐行输出 和 --snapshot 接口应答，出的合计、按域、不一致（原因 × 身份 × 域）逐项相同
 *       （面门拦下的在库里和完整性门记在一起，比之前把逐行输出里的 surface-blocked 并进 integrity-blocked；error 只在库里有，不比）
 *   二、--since：两份应答相减，和逐行输出里两次取数之间的那几行出的数逐项相同
 *   三、拒绝的输入（退出 2，不出半截的报告）：--since 那份更多（库清过或给反了）、比对没打开的应答、不是这个接口的 JSON、
 *       --since 不带 --snapshot、--snapshot 和 --from 一起给
 *   四、--require-zero：接口合计里有不一致就失败（退出 1）
 *   五、切换开关拒掉的（enforced 表）进 enforced-deny；记账写失败不是 0 时报告点出来
 *   六、跑回放的 --require-zero（回放换成替身）：跑完且没有不一致才算过；中途断了，到那里为止没有不一致也算失败
 *
 * 真实的 server/src/index.ts，身份来源是假提供方，只在 127.0.0.1 上，不访问任何外部系统。
 *   node scripts/judgment-compare-snapshot-test.mjs
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { freePort } from './lib/free-port.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `judgment-snapshot-${process.pid}-${Date.now().toString(36)}`);
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const REPORT = join(HERE, 'judgment-compare-report.mjs');
const ADMIN_TOKEN = 'synthetic-snapshot-admin';
const REMOTE = { 'x-forwarded-for': '192.0.2.62' };
const token = { ...REMOTE, 'x-admin-token': ADMIN_TOKEN };

let pass = 0, fail = 0;
const check = (ok, label, detail = '') => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || !detail ? '' : `（${detail}）`}`); };
const show = (o) => JSON.stringify(o);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let child = null;
async function boot(outFile) {
  const port = await freePort();
  const data = join(OUT, 'data'), home = join(OUT, 'home'), ext = join(OUT, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  // 「没报动作」的结果用一个扩展直接挂在 ctx.app 上的路由来造（和 judgment-compare-smoke 一样）
  mkdirSync(join(ext, 'legacy-probe'), { recursive: true });
  writeFileSync(join(ext, 'legacy-probe', 'server.mjs'), "export function register(ctx) { ctx.app.get('/legacy-probe/ping', (_req, res) => { res.json({ ok: true }); }); }\n");
  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, { HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'on', ADMIN_TOKEN, REDIS_URL: '', IDENTITY_SEAM_ROOT: ROOT, IDENTITY_FAKE_ADMIN_GRANT: 'admin', WM_EXTENSIONS_DIR: ext, WM_JUDGMENT_COMPARE: 'on', WM_JUDGMENT_COMPARE_OUT: outFile });
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 40000;
  let ready = false;
  while (!ready && Date.now() < deadline && child.exitCode === null) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ }
    if (!ready) await sleep(200);
  }
  if (!ready) throw new Error(`隔离实例没起来：${log.trim().split('\n').slice(-4).join(' | ') || '没有输出'}`);
  const call = async (method, path, { headers = {}, body, session } = {}) => {
    const h = { ...headers };
    if (session) h.cookie = `session_id=${session}`;
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(30000) });
    const text = await res.text();
    let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: res.status, json };
  };
  return { base, host: new URL(base).host, call };
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((r) => { const t = setTimeout(r, 3000); child.once('exit', () => { clearTimeout(t); r(); }); });
  if (child.exitCode === null) child.kill('SIGKILL');
}

/** 跑报告脚本，返回退出码和它写的 JSON（没写出来为 null） */
function report(args, name) {
  const out = join(OUT, `${name}.md`);
  const r = spawnSync(process.execPath, [REPORT, ...args, '--out', out], { cwd: ROOT, encoding: 'utf8' });
  let json = null; try { json = JSON.parse(readFileSync(out.replace(/\.md$/, '.json'), 'utf8')); } catch { /* 没写出来 */ }
  let md = ''; try { md = readFileSync(out, 'utf8'); } catch { /* 没写出来 */ }
  return { status: r.status, json, md, stderr: r.stderr };
}
/** 两份报告可比的部分：逐行输出里的 surface-blocked 并进 integrity-blocked（库里就是这么记的）；error 只在库里有，不比 */
function comparable(j) {
  if (!j) return null;
  const fold = (e) => { const o = { ...e }; o['integrity-blocked'] = (o['integrity-blocked'] ?? 0) + (o['surface-blocked'] ?? 0); o.total = (o.total ?? 0) - (o.error ?? 0) - (o.other ?? 0); delete o['surface-blocked']; delete o.error; delete o.other; return o; };
  const byDomain = Object.fromEntries(Object.entries(j.by_domain).map(([d, e]) => [d, fold(e)]).filter(([, e]) => e.total > 0).sort());
  const reasons = j.reasons.map((r) => ({ reason: r.reason, actor: r.actor, count: r.count, domains: r.domains, routes: r.routes })).sort((a, b) => (a.reason + a.actor < b.reason + b.actor ? -1 : 1));
  return sorted({ totals: fold(j.totals), byDomain, reasons, uncertain: j.uncertain, unregistered: j.unregistered });
}
/** 键排好序（两条路攒数的先后不同，对象的键顺序会不一样） */
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

try {
  mkdirSync(OUT, { recursive: true });
  const jsonl = join(OUT, 'compare.jsonl');
  const srv = await boot(jsonl);
  const same = { origin: `http://${srv.host}`, 'sec-fetch-site': 'same-origin' };
  const asRoot = { headers: { ...REMOTE, ...same }, session: SESSIONS.admin };
  const asAlpha = { headers: { ...REMOTE, ...same }, session: SESSIONS.alpha };
  const cross = { origin: 'https://elsewhere.example', 'sec-fetch-site': 'cross-site' };
  // 取数这一次请求自己的比对在应答之后才记：它不在自己这份里，却在逐行输出里。两边都去掉这条路由再比
  const SELF = 'GET /api/judgment/compare';
  const snapshot = async (name) => {
    await sleep(400);
    const r = await srv.call('GET', '/api/judgment/compare');
    const f = join(OUT, `${name}.json`);
    writeFileSync(f, JSON.stringify({ ...r.json, tally: (r.json?.tally ?? []).filter((t) => t.route !== SELF) }));
    return f;
  };
  const notSelf = (l) => { try { return JSON.parse(l).route !== SELF; } catch { return true; } };

  // 第一批：一致、不确定、404 不判、没报动作、状态码不代表授权、被完整性门拦下，再造一种不一致
  // （以前迁移给的 admin 授予还在库里：旧守卫认管理员时不算它，新判定按授予算——同一条请求旧拒新放）
  await srv.call('GET', '/api/principals', { headers: token });
  await srv.call('GET', '/api/types', { headers: REMOTE });
  await srv.call('GET', '/api/principals', asRoot); // 系统管理员读管理面：一致
  await srv.call('GET', '/api/types', asAlpha); // 第一次见到 alpha：迁出 member
  await srv.call('POST', '/api/grants', { body: { role: 'member', scope: '*' } }); // 400：不确定
  // 404：不判。部门清退后 /api/departments 已删（没进路由就不比），改用领域路由：本机命令行（属主）撤一个不存在的领域，回 404
  await srv.call('POST', '/api/areas/no-such-area-1/retire', { body: { reason: '合成：撤一个不存在的领域' } });
  await srv.call('GET', '/legacy-probe/ping'); // 没报动作
  await srv.call('GET', '/api/grants'); // 声明了状态码不代表授权
  await srv.call('GET', '/api/principals', { headers: { ...REMOTE, ...cross }, session: SESSIONS.admin }); // 跨站被拒
  { const d = new DatabaseSync(join(OUT, 'data', 'workbench-market.db'), { timeout: 10_000 }); const now = Date.now();
    const id = Number(d.prepare("INSERT INTO grants (principal_id, role, scope, expires_at, reason, created_by, created_at, updated_at, source) VALUES ('user:alpha', 'admin', '*', NULL, '合成：以前迁移来的 admin', 'system:migration', ?, ?, 'migration')").run(now, now).lastInsertRowid);
    d.prepare("UPDATE grants SET status = 'pending' WHERE id = ?").run(id);
    d.prepare("UPDATE grants SET status = 'active', approved_by = 'system:migration' WHERE id = ?").run(id);
    d.close(); }
  await srv.call('GET', '/api/principals', asAlpha); // 旧拒绝、新允许
  const snap1 = await snapshot('snap1');
  await sleep(300);
  const cut = readFileSync(jsonl, 'utf8').split('\n').filter((l) => l.trim()).length;
  // 第二批：同一种不一致再来两次，另有几次一致
  await srv.call('GET', '/api/principals', asAlpha);
  await srv.call('GET', '/api/principals', asAlpha);
  await srv.call('GET', '/api/types', { headers: REMOTE });
  await srv.call('GET', '/api/principals', { headers: token });
  const snap2 = await snapshot('snap2');
  await stop();
  const all = readFileSync(jsonl, 'utf8').split('\n').filter((l) => l.trim());
  const head = join(OUT, 'all.jsonl'), tail = join(OUT, 'tail.jsonl');
  writeFileSync(head, all.filter(notSelf).join('\n') + '\n');
  writeFileSync(tail, all.slice(cut).filter(notSelf).join('\n') + '\n');

  // ---------- 一、--snapshot 和 --from 同一份数 ----------
  {
    const a = report(['--from', head], 'from-all');
    const b = report(['--snapshot', snap2], 'snap-all');
    const ca = comparable(a.json), cb = comparable(b.json);
    check(a.status === 0 && b.status === 0 && !!ca && show(ca) === show(cb) && ca.totals.mismatch === 3 && ca.totals.agree > 0 && ca.totals.uncertain > 0
      && ca.totals['skip-404'] > 0 && ca.totals.unregistered > 0 && ca.totals['not-verdict'] > 0 && ca.totals['integrity-blocked'] > 0,
      '同一批请求：接口合计（--snapshot）和逐行输出（--from）出的合计、按域、不一致（原因 × 身份 × 域 × 路由）逐项相同；七类结果都有',
      show({ a: [a.status, ca?.totals], b: [b.status, cb?.totals], stderr: b.stderr.slice(0, 200) }));
    check(/记账写失败 0 次、队列满丢掉 0 次/.test(b.md) && /接口合计/.test(b.md) && !/记账写失败/.test(a.md),
      '接口合计的报告写明丢数计数（都是 0），不一致的复现指到路由；逐行输出的报告不写这一行', show(b.md.split('\n').slice(0, 6)));
  }

  // ---------- 二、--since：两份相减 ----------
  {
    const a = report(['--from', tail], 'from-tail');
    const b = report(['--snapshot', snap2, '--since', snap1], 'snap-delta');
    const ca = comparable(a.json), cb = comparable(b.json);
    check(a.status === 0 && b.status === 0 && !!ca && show(ca) === show(cb) && ca.totals.mismatch === 2 && /只算和上一份之间新增的/.test(b.md),
      '--since：两份应答之间新增的，和逐行输出里两次取数之间那几行出的数逐项相同（第二批的两次不一致、几次一致）',
      show({ a: ca?.totals, b: cb?.totals }));
  }

  // ---------- 三、拒绝的输入 ----------
  {
    const offFile = join(OUT, 'off.json'); writeFileSync(offFile, JSON.stringify({ on: false, tally: [], mismatches: [], writeFailures: 0, dropped: 0 }));
    const junk = join(OUT, 'junk.json'); writeFileSync(junk, JSON.stringify({ ok: true }));
    const r = {
      reversed: report(['--snapshot', snap1, '--since', snap2], 'rej-reversed'),
      off: report(['--snapshot', offFile], 'rej-off'),
      junk: report(['--snapshot', junk], 'rej-junk'),
      sinceAlone: report(['--since', snap1], 'rej-since'),
      both: report(['--snapshot', snap2, '--from', jsonl], 'rej-both'),
      missing: report(['--snapshot', join(OUT, 'nope.json')], 'rej-missing'),
    };
    const st = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [v.status, !!v.json]]));
    check(Object.values(r).every((v) => v.status === 2 && v.json === null) && /计数变小/.test(r.reversed.stderr) && /on=false/.test(r.off.stderr),
      '拒绝的输入一律退出 2、不出报告：--since 那份更多（库清过或给反了）、比对没打开、不是这个接口的应答、--since 单给、和 --from 一起给、文件不存在', show(st));
  }

  // ---------- 四、--require-zero ----------
  {
    const z = report(['--snapshot', snap2, '--require-zero'], 'zero');
    check(z.status === 1, '--require-zero：接口合计里有不一致就退出 1', show({ status: z.status }));
  }

  // ---------- 五、切换开关拒掉的（enforced 表）进「按域」的 enforced-deny 列 ----------
  {
    const f = join(OUT, 'enforced.json');
    writeFileSync(f, JSON.stringify({ on: true, tally: [{ route: 'GET /api/types', action: 'types.list', outcome: 'agree', count: 4 }], mismatches: [],
      enforced: [{ route: 'POST /api/grants', action: 'grant.create', actor_kind: 'person', verdict: 'deny', rule: 'no-grant', count: 3 }], writeFailures: 2, dropped: 0 }));
    const r = report(['--snapshot', f], 'enforced');
    check(r.status === 0 && r.json?.totals?.['enforced-deny'] === 3 && r.json?.by_domain?.grant?.['enforced-deny'] === 3 && r.json?.totals?.agree === 4
      && /记账写失败 2 次/.test(r.md) && /不是 0/.test(r.md),
      '接口合计里切换开关拒掉的（enforced 表）记进 enforced-deny，按动作归域；记账写失败不是 0 时报告点出来', show({ status: r.status, totals: r.json?.totals }));
  }

  // ---------- 六、跑回放的 --require-zero：回放没跑完，不能当成不一致为 0 ----------
  {
    const fake = join(OUT, 'fake-root'); mkdirSync(join(fake, 'scripts'), { recursive: true });
    for (const f of ['judgment-compare-report.mjs', 'ci-suite.mjs']) writeFileSync(join(fake, 'scripts', f), readFileSync(join(HERE, f), 'utf8'));
    const line = (outcome) => JSON.stringify({ route: 'GET /api/x', action: 'x.read', outcome, actor: 'anonymous', old: 'allow', new: outcome === 'mismatch' ? 'deny' : 'allow', rule: 'r', status: 200 });
    const go = (outcomes, exit, ...flags) => {
      writeFileSync(join(fake, 'scripts', 'route-replay-test.mjs'), `import { appendFileSync, writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(join(fake, 'argv.json'))}, JSON.stringify(process.argv.slice(2)));
appendFileSync(process.env.WM_JUDGMENT_COMPARE_OUT, ${JSON.stringify(outcomes.map((o) => `${line(o)}\n`).join(''))});
process.exit(${exit});
`);
      const r = spawnSync(process.execPath, [join(fake, 'scripts', 'judgment-compare-report.mjs'), '--replay-only', '--require-zero', ...flags, '--out', join(fake, 'report.md')], { cwd: fake, encoding: 'utf8' });
      return { code: r.status, said: r.stdout.split('\n').filter((l) => /^ {2}[✓✗] (?!route-replay)/.test(l)).map((l) => l.trim()), argv: JSON.parse(readFileSync(join(fake, 'argv.json'), 'utf8')) };
    };
    const whole = go(['agree', 'agree'], 0), differs = go(['agree'], 1), cut = go(['agree', 'agree'], 2), bad = go(['agree', 'mismatch'], 1, '--until-mismatch');
    check(whole.code === 0 && whole.said.join() === '✓ 比对 2 次，不一致为 0' && differs.code === 0, '回放跑完、没有不一致：过；应答和录下来的不一样（退出 1）另有一项管，这里照算', show({ whole, differs }));
    check(cut.code === 1 && cut.said.join() === '✗ 回放没跑完（退出 2），不能算不一致为 0', '回放中途断了：到那里为止没有不一致，也算失败，说清没跑完', show(cut));
    check(bad.code === 1 && bad.said[0].startsWith('✗ 不一致：') && bad.argv.join() === '--until-mismatch' && whole.argv.length === 0, '--until-mismatch 原样交给回放；见到不一致照样失败、照样说是哪一类', show({ bad, whole: whole.argv }));
  }
} catch (e) {
  fail++;
  console.log(`  ✗ 没跑完：${e?.stack ?? e}`);
} finally {
  await stop();
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`judgment-compare-snapshot-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
