#!/usr/bin/env node
/**
 * #1587 第 2 片：久未使用筛选在两种存储模式下对外一致（WM_APP_DATA_STORE = main 与 =bench 各一个隔离实例，同一串请求逐条比）。
 *
 * 陈旧筛选在 bench 档下走的是另一条路：主库里选出这一页的 id，再按 id 回台库取整行（bench-store-core 的 appFilesByIds）。
 * 那条分支只在 bench 档才会执行，而 app-file-stale-mark-test 跑在 main 档——这里补上它，并钉住「对外不变」
 * （docs/data-views.md 第十三节第 6 条）：两种模式下状态码、应答体、has_more、游标逐字节一样（只把时间字段归一化）。
 *
 * 布局是固定的，不靠随机：
 *   - syn-x 有卡片（bench 档下真的走台库）、syn-z 没有卡片（三档一样只用主库）；两个实例各建同样两个台。
 *   - 每个台上传 6 份文件，把其中 1、2、4 号标成久未使用（3 号夹在中间不陈旧——游标要能穿过去）。
 * 断言：不筛选时两边都是 6 项且带 stale_since；stale=true 只列 1、2、4（倒序）；limit=1 翻三页，最后一页恰好满且 has_more=false；
 *       limit=3 一页取完恰好满、has_more=false；stale=false 等同不过滤；stale=别的值两边都 400；软删一个陈旧文件后两边都不再列它。
 * 两个实例的数据都是合成的，只听回环，不访问任何外部系统。
 *
 *   node scripts/app-file-stale-store-test.mjs
 */
import { createServer } from 'node:net';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from './owned-script-fixture.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `app-stale-store-${process.pid}`);
const ADMIN_TOKEN = 'synthetic-app-stale-store-admin';
const MARKED_AT = '2026-03-04T05:06:07.000Z';

let pass = 0, fail = 0;
const check = (ok, label, detail) => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function freePort() { const p = createServer(); await new Promise((r) => p.listen(0, '127.0.0.1', r)); const { port } = p.address(); await new Promise((r) => p.close(r)); return port; }

async function boot(name, mode) {
  const port = await freePort();
  const data = join(OUT, name, 'data'), home = join(OUT, name, 'home'), ext = join(OUT, name, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: data, NODE_ENV: 'test', MCP_GATEWAY: 'off', ADMIN_TOKEN, REDIS_URL: '', WM_EXTENSIONS_DIR: ext, WM_APP_DATA_STORE: mode };
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/index.ts'], { cwd: join(ROOT, 'server'), env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  let up = false;
  for (let i = 0; i < 200 && !up; i++) { try { up = (await fetch(`${base}/api/health`)).status === 200; } catch { /* 还没起来 */ } if (!up) await sleep(200); }
  if (!up) { child.kill(); throw new Error(`${name}（${mode}）没起来：\n${log.slice(-1200)}`); }
  const stop = async () => { if (child.exitCode === null) { child.kill('SIGTERM'); await new Promise((r) => { const t = setTimeout(r, 4000); child.once('exit', () => { clearTimeout(t); r(); }); }); } };
  const call = async (method, path, { headers = {}, form } = {}) => {
    const h = { ...headers }; let b;
    if (form) b = form();
    const res = await fetch(base + path, { method, headers: h, body: b });
    const buf = Buffer.from(await res.arrayBuffer());
    let json = null; try { json = JSON.parse(buf.toString('utf8')); } catch { /* 不是 JSON */ }
    return { status: res.status, json, text: json ? null : buf.toString('base64') };
  };
  const db = new DatabaseSync(join(data, 'workbench-market.db'));
  return { name, mode, call, stop, db, log: () => log };
}

/** 只归一化时间字段（两个实例跑的时刻不同），别的逐字节比 */
const normalize = (v) => JSON.parse(JSON.stringify(v ?? null, (_k, x) => (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(x) ? '<时间>' : x)));

const tok = { 'x-admin-token': ADMIN_TOKEN };
const SLUGS = ['syn-x', 'syn-z']; // syn-x 有卡片，syn-z 没有
let A = null, B = null;
try {
  [A, B] = await Promise.all([boot('main', 'main'), boot('bench', 'bench')]);
  for (const s of [A, B]) {
    s.db.prepare('INSERT INTO apps (slug, title) VALUES (?, ?)').run('syn-x', '合成·有卡片');
    s.db.prepare('INSERT INTO apps (slug, title) VALUES (?, ?)').run('syn-z', '合成·无卡片');
    s.db.prepare("INSERT INTO workbenches (name, url, type, enabled) VALUES (?, ?, 'market-app', 1)").run('合成·有卡片', '/apps/syn-x/');
  }
  check(true, '两个隔离实例起来（main 与 bench），合成台建好');

  const uploadAll = async (s) => {
    for (const slug of SLUGS) for (let i = 1; i <= 6; i++) {
      const r = await s.call('POST', `/api/apps/${slug}/files`, { form: () => { const f = new FormData(); f.append('file', new Blob([`内容-${slug}-${i}`], { type: 'text/plain' }), `f${i}.txt`); return f; } });
      if (r.status !== 201) throw new Error(`上传失败 ${slug} ${i}：${r.status} ${JSON.stringify(r.json)}`);
    }
  };
  await uploadAll(A); await uploadAll(B);
  check(true, '每个实例两个台各上传 6 份文件');

  // 标记：按台取各自的 id（两个实例的 id 相同，但不假设——各按各的查），把序号 1、2、4 标成久未使用
  const idsOf = (s, slug) => s.db.prepare('SELECT id FROM app_files WHERE app_slug = ? ORDER BY id ASC').all(slug).map((r) => Number(r.id));
  for (const s of [A, B]) for (const slug of SLUGS) {
    const ids = idsOf(s, slug);
    for (const k of [0, 1, 3]) s.db.prepare('UPDATE app_files SET stale_since = ? WHERE id = ?').run(MARKED_AT, ids[k]);
  }
  const IA = idsOf(A, 'syn-x'), IB = idsOf(B, 'syn-x');
  check(IA.length === 6 && IB.length === 6, '每个台 6 份文件', { IA, IB });
  check(JSON.stringify(IA) === JSON.stringify(IB), '两个实例的文件 id 一致（下面的断言按 id 比）', { IA, IB });
  const staleIds = [IA[3], IA[1], IA[0]]; // 倒序：4、2、1
  const freshId = IA[2]; // 3 号不陈旧，夹在 2 与 4 之间

  /** 两边发同一个请求并比对；want 是对归一化后应答的断言 */
  const both = async (label, path, want) => {
    const a = await A.call('GET', path, { headers: tok }), b = await B.call('GET', path, { headers: tok });
    const na = normalize(a), nb = normalize(b);
    // 不一样时把差异说清楚：先比分页字段，再按 id 对齐逐字段比
    const brief = (r) => { const j = r.json ?? {}; return `status=${r.status} ids=${JSON.stringify((j.items ?? []).map((i) => i.id))} count=${j.count} has_more=${j.has_more} next=${j.next_before_id}`; };
    const diffOf = () => {
      const ja = na.json ?? {}, jb = nb.json ?? {};
      const out = [];
      if (na.status !== nb.status) out.push(`status ${na.status} vs ${nb.status}`);
      for (const k of ['count', 'has_more', 'next_before_id']) if (JSON.stringify(ja[k]) !== JSON.stringify(jb[k])) out.push(`${k} ${JSON.stringify(ja[k])} vs ${JSON.stringify(jb[k])}`);
      const byId = new Map((jb.items ?? []).map((i) => [i.id, i]));
      for (const it of ja.items ?? []) {
        const other = byId.get(it.id);
        if (!other) { out.push(`id ${it.id} 只在 main 里有`); continue; }
        for (const k of new Set([...Object.keys(it), ...Object.keys(other)])) if (JSON.stringify(it[k]) !== JSON.stringify(other[k])) out.push(`id ${it.id}.${k}: ${JSON.stringify(it[k])} vs ${JSON.stringify(other[k])}`);
      }
      for (const it of jb.items ?? []) if (!(ja.items ?? []).some((x) => x.id === it.id)) out.push(`id ${it.id} 只在 bench 里有`);
      return out.slice(0, 10).join('；') + (out.length > 10 ? `；另有 ${out.length - 10} 处` : '');
    };
    const same = JSON.stringify(na) === JSON.stringify(nb);
    // 应答状态不对（比如 500）时把那一侧实例日志的尾部带上，原因才看得见
    const tail = (r, s) => (r.status >= 500 ? ` ‖ ${s.name} 实例日志尾：${s.log().split('\n').filter(Boolean).slice(-6).join(' / ').slice(0, 500)}` : '');
    check(same, `${label}：两种模式应答逐字节一样`, same ? undefined : `差异：${diffOf()} ‖ main: ${brief(a)} ‖ bench: ${brief(b)}${tail(a, A)}${tail(b, B)}`);
    check(want(a), `${label}：应答符合预期`, a.status !== 200 ? { status: a.status, json: a.json } : { 分页: brief(a), 前三项: (a.json.items ?? []).slice(0, 3) });
  };

  for (const slug of SLUGS) {
    const tag = slug === 'syn-x' ? '有卡片的台' : '没有卡片的台';
    // 这个台的陈旧 id（按各台自己的 id 算，倒序）
    const ids = slug === 'syn-x' ? IA : idsOf(A, slug);
    const stale = [ids[3], ids[1], ids[0]];
    await both(`${tag} 不筛选`, `/api/apps/${slug}/files`, (r) => r.status === 200 && r.json.items.length === 6 && r.json.items.every((it) => 'stale_since' in it) && r.json.items.filter((i) => i.stale_since === MARKED_AT).length === 3 && r.json.has_more === false);
    await both(`${tag} stale=true`, `/api/apps/${slug}/files?stale=true`, (r) => r.status === 200 && JSON.stringify(r.json.items.map((i) => i.id)) === JSON.stringify(stale) && r.json.items.every((i) => i.stale_since === MARKED_AT) && r.json.count === 3);
    await both(`${tag} stale=false 等同不过滤`, `/api/apps/${slug}/files?stale=false`, (r) => r.status === 200 && r.json.items.length === 6);
    await both(`${tag} stale=别的值`, `/api/apps/${slug}/files?stale=maybe`, (r) => r.status === 400);
    // 翻页：limit=1 三页，依次 4、2、1；最后一页恰好满且到头
    const p1 = await both(`${tag} stale 翻页第一页`, `/api/apps/${slug}/files?stale=true&limit=1`, (r) => r.json.items.length === 1 && r.json.items[0].id === stale[0] && r.json.has_more === true && r.json.next_before_id === stale[0]);
    const nb1 = normalize(await A.call('GET', `/api/apps/${slug}/files?stale=true&limit=1`, { headers: tok })).json.next_before_id;
    await both(`${tag} stale 翻页第二页`, `/api/apps/${slug}/files?stale=true&limit=1&before_id=${nb1}`, (r) => r.json.items.length === 1 && r.json.items[0].id === stale[1] && r.json.has_more === true);
    const nb2 = normalize(await A.call('GET', `/api/apps/${slug}/files?stale=true&limit=1&before_id=${nb1}`, { headers: tok })).json.next_before_id;
    await both(`${tag} stale 翻页第三页（恰好满且到头）`, `/api/apps/${slug}/files?stale=true&limit=1&before_id=${nb2}`, (r) => r.json.items.length === 1 && r.json.items[0].id === stale[2] && r.json.has_more === false && r.json.next_before_id === null);
    await both(`${tag} stale limit=3 一页取完恰好满`, `/api/apps/${slug}/files?stale=true&limit=3`, (r) => r.json.items.length === 3 && r.json.has_more === false && r.json.next_before_id === null);
    await both(`${tag} stale limit=2 第一页`, `/api/apps/${slug}/files?stale=true&limit=2`, (r) => r.json.items.length === 2 && r.json.has_more === true);
    // 不筛选的翻页也不受影响：仍按既有口径「行数 === limit」判 has_more——总数恰好是 limit 的整数倍时最后一页会多报一个「还有」，
    // 客户端再翻一次拿到空页。这是这一片之前就有的行为（数据列表等同一口径），不在这里改：单独改文件列表会让几个列表口径不一。
    // 新写的筛选路径没有这个包袱，上面已钉住它如实报。两种模式在这点上必须一致。
    await both(`${tag} 不筛选 limit=4`, `/api/apps/${slug}/files?limit=4`, (r) => r.json.items.length === 4 && r.json.has_more === true);
    await both(`${tag} 不筛选 limit=6（恰好取完：既有口径下 has_more 仍为 true）`, `/api/apps/${slug}/files?limit=6`, (r) => r.json.items.length === 6 && r.json.has_more === true && r.json.next_before_id === ids[0]);
    await both(`${tag} 不筛选再翻一页是空（既有口径的收尾）`, `/api/apps/${slug}/files?limit=6&before_id=${ids[0]}`, (r) => r.json.items.length === 0 && r.json.has_more === false && r.json.next_before_id === null);
    await both(`${tag} 不筛选 limit=7（多于一页的上限，取完 6 项，has_more 如实为 false）`, `/api/apps/${slug}/files?limit=7`, (r) => r.json.items.length === 6 && r.json.has_more === false);
    // 游标落在不陈旧的 3 号上：stale=true 从它往后只剩 2、1（3 号自己不列）
    await both(`${tag} 游标穿过去：从 3 号往后`, `/api/apps/${slug}/files?stale=true&before_id=${ids[2]}`, (r) => JSON.stringify(r.json.items.map((i) => i.id)) === JSON.stringify([ids[1], ids[0]]));
    // 软删一个陈旧文件（4 号）：走正式入口（bench 档下要经主库再抄进台库，直接改主库会让两边分叉），两边都不再列它
    const da = await A.call('DELETE', `/api/apps/${slug}/files/${ids[3]}`, { headers: tok }), dbb = await B.call('DELETE', `/api/apps/${slug}/files/${ids[3]}`, { headers: tok });
    check(da.status === dbb.status && [200, 204].includes(da.status), `${tag} 经正式入口软删一个陈旧文件`, { main: da.status, bench: dbb.status });
    await both(`${tag} 软删一个陈旧文件后 stale=true`, `/api/apps/${slug}/files?stale=true`, (r) => JSON.stringify(r.json.items.map((i) => i.id)) === JSON.stringify([ids[1], ids[0]]) && r.json.count === 2);
    await both(`${tag} 软删后不筛选`, `/api/apps/${slug}/files`, (r) => r.json.items.length === 5);
  }
  // 台库那一侧确实被走到了（否则上面的比对只证明了主库分支）：bench 实例的台库文件里有这些文件行，且 4 号已软删
  try {
    const dir = join(OUT, 'bench', 'data', 'bench-stores');
    const { readdirSync } = await import('node:fs');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sqlite'));
    const bdb = new DatabaseSync(join(dir, files.find((f) => f.startsWith('syn-x.')) ?? files[0]), { readOnly: true });
    try {
      const rows = bdb.prepare("SELECT id, deleted_at FROM bs_app_files WHERE id IN (1, 2, 4) ORDER BY id").all();
      check(rows.length === 3 && rows.every((r) => Number(r.id) !== 4 || r.deleted_at !== ''), 'bench 实例的台库里有这些文件行，4 号已软删（筛选走的是台库分支）', rows);
    } finally { bdb.close(); }
  } catch (e) { check(false, '读 bench 实例的台库文件', (e && e.message) || String(e)); }
} catch (e) {
  check(false, '这一节跑完', (e && e.stack) || String(e));
} finally {
  for (const s of [A, B]) { if (!s) continue; try { s.db.close(); } catch { /* 已关 */ } try { await s.stop(); } catch { /* 已停 */ } }
  for (let i = 0; i < 5; i++) { try { rmSync(OUT, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); break; } catch { await sleep(200); } }
}

console.log(`\napp-file-stale-store: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
