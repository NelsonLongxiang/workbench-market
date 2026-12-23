#!/usr/bin/env node
/**
 * #1587 第 2 片「标记」：台文件久未使用的标记（stale_since）。
 *
 *  零、迁移（隔离库，不起服务；与 db.ts 加列处同两条语句，真实库的升级另由 upgrade-smoke 验证）：
 *      这一片之前形状的 app_files 补上 stale_since 列（空 = 不陈旧），其余列不变；
 *      起算日写进 settings 且只写一次——再跑一遍不会把它往后推。幂等。
 *  一、每日任务的规则（隔离库，时间由测试给，不起定时器）：
 *      起算日与「上传晚于起算日的从上传那天算」；最后下载过的只看最后下载时间；阈值按整天、到点才算超期；
 *      被台数据行 file_ids 引用的不标；软删的不标；引用查不出来时整轮不标；再跑一轮不重复标、不改动已标的时刻。
 *  二、真实服务器（隔离实例 + 合成身份）：列表每项带 stale_since，浏览器与 app_files_list 的 stale 筛选都生效、
 *      翻页游标在筛选下照常工作；非法的 stale 取值被拒；被下载后标记立即清空；标记不影响下载。
 *
 * 测试数据都是合成的，不访问任何外部系统。
 */
import { freePort } from './lib/free-port.mjs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';

const ROOT = process.cwd();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? ' :: ' + extra : '')); } };
const J = (x) => JSON.stringify(x);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();
/** 库里 created_at 是 datetime('now') 的写法（空格分隔、不带 Z、按 UTC）；这里造行时照这个写法写 */
const sqlUtc = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

// ---------- 零、迁移 ----------
console.log('零、迁移（隔离库）');
{
  const TMP0 = join(ROOT, 'tmp', 'app-file-stale-mark', 'schema-' + process.pid);
  mkdirSync(TMP0, { recursive: true });
  try {
    const old = join(TMP0, 'old.db');
    const o = new DatabaseSync(old);
    // 第 1 片之后、这一片之前的形状：有下载热度两列，没有 stale_since
    o.exec(`CREATE TABLE app_files (id INTEGER PRIMARY KEY AUTOINCREMENT, app_slug TEXT NOT NULL, original_name TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      size INTEGER NOT NULL DEFAULT 0, storage_path TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')),
      note TEXT NOT NULL DEFAULT '', sha256 TEXT NOT NULL DEFAULT '', deleted_at TEXT NOT NULL DEFAULT '',
      last_download_at TEXT NOT NULL DEFAULT '', download_count INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    o.prepare("INSERT INTO app_files (app_slug, original_name, storage_path, note, last_download_at, download_count) VALUES ('syn-old', 'old.txt', 'uploads/syn-old/old.txt', 'keep', '2026-01-02T03:04:05.000Z', 7)").run();
    o.close();
    /** 与 db.ts 的 addColumnIfMissing 同一判定：列已在就不动 */
    const addColumnIfMissingOn = (db, table, ddl) => {
      const column = ddl.trim().split(/\s+/)[0];
      if (db.prepare(`SELECT 1 AS x FROM pragma_table_info('${table}') WHERE name = ?`).get(column)) return false;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      return true;
    };
    // 与 db.ts 加列处同一条 DDL 和同一条写起算日的语句：第一次补上，第二次不动
    const DDL = "stale_since TEXT NOT NULL DEFAULT ''";
    const migrate = (db) => {
      const added = addColumnIfMissingOn(db, 'app_files', DDL);
      const ins = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING').run('app_files_stale_since_epoch', new Date().toISOString());
      return { added, wrote: Number(ins.changes) };
    };
    const db0 = new DatabaseSync(old);
    const m1 = migrate(db0);
    ok('旧库打开：补上 stale_since', m1.added === true);
    const cols = db0.prepare("SELECT name FROM pragma_table_info('app_files')").all().map((c) => c.name);
    ok('第 1 片的两列还在', cols.includes('last_download_at') && cols.includes('download_count'));
    const row = db0.prepare("SELECT note, last_download_at, download_count, stale_since FROM app_files WHERE app_slug = 'syn-old'").get();
    ok('存量行：不陈旧（空），热度与其他列原样', row.note === 'keep' && row.last_download_at === '2026-01-02T03:04:05.000Z' && Number(row.download_count) === 7 && row.stale_since === '', J(row));
    ok('起算日写进 settings（ISO），第一次写了', m1.wrote === 1, J(m1));
    const epoch1 = db0.prepare("SELECT value FROM settings WHERE key = 'app_files_stale_since_epoch'").get().value;
    ok('起算日是合法的时间', !Number.isNaN(Date.parse(epoch1)), epoch1);
    const fresh = db0.prepare("INSERT INTO app_files (app_slug, original_name, storage_path) VALUES ('syn-old', 'new.txt', 'uploads/new.txt') RETURNING stale_since").get();
    ok('新插入的行默认不陈旧', fresh.stale_since === '', J(fresh));
    db0.close();
    // 再跑一遍迁移（幂等）：列不重复加、起算日不被改写
    const db1 = new DatabaseSync(old);
    const m2 = migrate(db1);
    ok('再跑一遍：列没有重复加', m2.added === false && db1.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('app_files') WHERE name = 'stale_since'").get().n === 1);
    ok('再跑一遍：起算日不变（只写一次）', m2.wrote === 0 && db1.prepare("SELECT value FROM settings WHERE key = 'app_files_stale_since_epoch'").get().value === epoch1, `${epoch1}`);
    const epoch2 = db1.prepare("SELECT value FROM settings WHERE key = 'app_files_stale_since_epoch'").get()?.value;
    ok('再跑一遍：表还能读、行数不变', epoch2 === epoch1 && db1.prepare('SELECT COUNT(*) AS n FROM app_files').get().n === 2);
    db1.close();
  } finally { rmSync(TMP0, { recursive: true, force: true }); }
}

console.log('一、每日任务的规则（隔离库，时间由测试给）');
{
  const TMP1 = join(ROOT, 'tmp', 'app-file-stale-mark', 'rules-' + process.pid);
  mkdirSync(TMP1, { recursive: true });
  const savedData = process.env.DATA_DIR;
  try {
    process.env.DATA_DIR = TMP1;
    // db.ts 不设 DATA_DIR 会落到仓库的 server/data：加载前先钉住，绝不碰开发库
    if (!process.env.DATA_DIR || !process.env.DATA_DIR.includes('app-file-stale-mark')) throw new Error('DATA_DIR 没指到隔离目录，拒绝加载 db.ts');
    const mod = await import('../server/src/services/app-file-stale.ts?rules=' + Math.random().toString(36).slice(2));
    const { AppFileStaleService } = mod;
    const { db } = await import('../server/src/db.ts?rules=' + Math.random().toString(36).slice(2));
    // 规则只用 db 和 staleDays：造一个不带定时器的实例（不走构造函数里的 ctx.effect）
    const svcOf = (days) => { const s = Object.create(AppFileStaleService.prototype); s.staleDays = days; return s; };
    const insert = db.prepare("INSERT INTO app_files (app_slug, original_name, storage_path, created_at, last_download_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)");

    const at = Date.parse('2026-06-01T12:00:00.000Z'); // 「现在」
    const EPOCH = '2026-01-01T00:00:00.000Z';
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('app_files_stale_since_epoch', EPOCH);
    const OLD_UPLOADED = sqlUtc(Date.parse('2025-06-01T00:00:00.000Z')); // 比起算日早：从起算日算
    const NEW_UPLOADED = sqlUtc(at - 100 * DAY);                        // 比起算日晚：从上传那天算（100 天前 → 超期）
    const JUST_UPLOADED = sqlUtc(at - 10 * DAY);                        // 10 天前上传、没下载过：不够 90 天
    const id = (slug, created, extra = {}) => Number(insert.run(slug, 'f.bin', 'uploads/x', created, extra.last ?? '', extra.deleted ?? '').lastInsertRowid);

    // 起算日比「现在」只早 30 天：一年前上传、没下载过的文件按起算日算才 30 天，不够 90 → 不标。
    // 这一条专守「没下载过的从起算日算，不从上传那天算」——否则存量文件一上线就被标。
    const savedEpochRow = db.prepare("SELECT value FROM settings WHERE key = 'app_files_stale_since_epoch'").get();
    const EPOCH_RECENT = iso(at - 30 * DAY);
    db.prepare("UPDATE settings SET value = ? WHERE key = 'app_files_stale_since_epoch'").run(EPOCH_RECENT);
    const i = id('syn2', OLD_UPLOADED);
    const rEpoch = svcOf(90).run(at);
    ok('没下载过的从起算日算：上线才 30 天，一年前上传的也不标', rEpoch.marked === 0 && db.prepare('SELECT stale_since FROM app_files WHERE id = ?').get(i).stale_since === '', J(rEpoch));
    ok('起算日往后拨满 90 天后它就被标（证明上一步不是因为它本来就不够条件）', (() => { db.prepare("UPDATE settings SET value = ? WHERE key = 'app_files_stale_since_epoch'").run(iso(at - 91 * DAY)); const r = svcOf(90).run(at); return r.marked === 1 && db.prepare('SELECT stale_since FROM app_files WHERE id = ?').get(i).stale_since === iso(at); })());
    db.prepare("UPDATE settings SET value = ? WHERE key = 'app_files_stale_since_epoch'").run(savedEpochRow.value);
    db.prepare('DELETE FROM app_files WHERE id = ?').run(i);
    db.prepare("UPDATE app_files SET stale_since = ''").run();

    // a：起算日 1/1，现在 6/1（151 天）→ 超期。b：100 天前上传 → 超期。c：10 天前上传 → 不超期
    const a = id('syn', OLD_UPLOADED), b = id('syn', NEW_UPLOADED), c = id('syn', JUST_UPLOADED);
    // d：上传得很早，但 20 天前下载过 → 只看最后下载时间，不超期
    const d = id('syn', OLD_UPLOADED, { last: iso(at - 20 * DAY) });
    // e：上传得早、最后下载是恰好 90 天前（边界）→ 「早于」才算，等于不算
    const e = id('syn', OLD_UPLOADED, { last: iso(at - 90 * DAY) });
    // f：最后下载是 90 天零 1 毫秒之前 → 超期
    const f = id('syn', OLD_UPLOADED, { last: iso(at - 90 * DAY - 1) });
    // g：被台数据行 file_ids 引用 → 不标
    const g = id('syn', OLD_UPLOADED);
    db.prepare("INSERT INTO app_data (app_slug, data, created_by) VALUES ('syn', ?, 'synthetic')").run(J({ file_ids: [g] }));
    // h：软删的 → 不标
    const h = id('syn', OLD_UPLOADED, { deleted: sqlUtc(at) });
    const r1 = svcOf(90).run(at);
    ok('一轮：新标 3 个（a、b、f）', r1.marked === 3, J(r1));
    ok('一轮：被引用而跳过的计 1 个', r1.skipped_referenced === 1, J(r1));
    ok('一轮：没有出错', r1.skipped_reason === null, J(r1));
    ok('一轮：报出起算日、阈值和查不到的引用来源', r1.epoch === EPOCH && r1.stale_days === 90 && J(r1.uncovered_sources) === J(['work-item events', 'knowledge items', 'views']), J(r1));
    const since = (i) => String(db.prepare('SELECT stale_since FROM app_files WHERE id = ?').get(i).stale_since);
    ok('a、b、f 标上了，时刻是「现在」', since(a) === iso(at) && since(b) === iso(at) && since(f) === iso(at), [since(a), since(b), since(f)]);
    ok('c（才上传 10 天）不标', since(c) === '', since(c));
    ok('d（20 天前下载过）不标', since(d) === '', since(d));
    ok('e（恰好 90 天，等于不算）不标', since(e) === '', since(e));
    ok('g（被 file_ids 引用）不标', since(g) === '', since(g));
    ok('h（软删）不标', since(h) === '', since(h));
    ok('标记只写 stale_since：a 的最后下载时间仍是空', db.prepare('SELECT last_download_at, download_count FROM app_files WHERE id = ?').get(a).last_download_at === '' && Number(db.prepare('SELECT download_count FROM app_files WHERE id = ?').get(a).download_count) === 0);
    ok('标记不动文件行数、不碰软删标记', Number(db.prepare('SELECT COUNT(*) AS n FROM app_files').get().n) === 8 && db.prepare('SELECT deleted_at FROM app_files WHERE id = ?').get(h).deleted_at === sqlUtc(at));

    const reporter = svcOf(90);
    const reportPath = reporter.writeWeeklyReport(at, r1);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    ok('每周清单：当前已标记文件及属主核对字段齐全', report.week_start_utc === '2026-06-01' && report.count === 3 && J(report.items.map((x) => x.id)) === J([a, b, f]) && report.items.every((x) => ['app_slug', 'original_name', 'size', 'last_download_at', 'created_by', 'stale_since'].every((k) => k in x) && !('storage_path' in x)));
    ok('同一周重启或再次巡检，不重复生成清单', svcOf(90).writeWeeklyReport(at + DAY, r1) === null);
    db.prepare('UPDATE app_files SET stale_since = ?, last_download_at = ? WHERE id = ?').run('', iso(at), a);
    const nextReport = JSON.parse(readFileSync(reporter.writeWeeklyReport(at + 7 * DAY, r1), 'utf8'));
    ok('下周清单：重新下载的文件已移出，历史清单保持', nextReport.week_start_utc === '2026-06-08' && J(nextReport.items.map((x) => x.id)) === J([b, f]) && J(JSON.parse(readFileSync(reportPath, 'utf8'))) === J(report));
    ok('巡检失败不生成周清单', reporter.writeWeeklyReport(at + 14 * DAY, { ...r1, skipped_reason: 'reference_lookup_failed' }) === null);
    db.prepare('UPDATE app_files SET stale_since = ?, last_download_at = ? WHERE id = ?').run(iso(at), '', a);

    // 再跑一轮（同一时刻）：已标的不重复、时刻不改
    const r2 = svcOf(90).run(at);
    ok('再跑一轮：没有新标（幂等）', r2.marked === 0 && r2.skipped_reason === null, J(r2));
    ok('再跑一轮：已标的时刻不变', since(a) === iso(at), since(a));

    // 阈值改小（30 天）：d（20 天前下载）仍不标，c（10 天前上传）仍不标，e（90 天前下载）现在标
    const r3 = svcOf(30).run(at);
    ok('阈值 30 天：e（90 天前下载）现在标，c、d 仍不标', r3.marked === 1 && since(e) === iso(at) && since(c) === '' && since(d) === '', J(r3));

    // 库里没有起算日：整轮不标并说明原因
    db.prepare("DELETE FROM settings WHERE key = 'app_files_stale_since_epoch'").run();
    db.prepare("UPDATE app_files SET stale_since = ''").run();
    const r4 = svcOf(90).run(at);
    ok('没有起算日：整轮不标并报原因', r4.marked === 0 && typeof r4.skipped_reason === 'string' && r4.skipped_reason.startsWith('no_epoch'), J(r4));
    ok('没有起算日：一个都没被标', db.prepare("SELECT COUNT(*) AS n FROM app_files WHERE stale_since <> ''").get().n === 0);
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('app_files_stale_since_epoch', EPOCH);

    // 引用查不出来：整轮不标并报原因（宁可少标，不误标）。把 app_data 弄坏来触发
    db.prepare("ALTER TABLE app_data RENAME TO app_data_hidden").run();
    const r5 = svcOf(90).run(at);
    ok('引用查不出来：整轮不标并报原因', r5.marked === 0 && typeof r5.skipped_reason === 'string' && r5.skipped_reason.startsWith('reference_lookup_failed'), J(r5).slice(0, 200));
    ok('引用查不出来：确实一个都没标', db.prepare("SELECT COUNT(*) AS n FROM app_files WHERE stale_since <> ''").get().n === 0);
    db.prepare("ALTER TABLE app_data_hidden RENAME TO app_data").run();

    // 配置：WM_APP_FILES_STALE_DAYS
    const { Config } = mod;
    ok('配置：不设是 90', Config.read({}).staleDays === 90);
    ok('配置：给 30 就是 30', Config.read({ WM_APP_FILES_STALE_DAYS: '30' }).staleDays === 30);
    const bad = (v) => { try { Config.read({ WM_APP_FILES_STALE_DAYS: v }); return 'accepted'; } catch (e) { return 'rejected: ' + e.message; } };
    ok('配置：0、负数、小数、非数字都拒绝', ['0', '-1', '1.5', 'abc', ''].every((v) => v === '' ? Config.read({ WM_APP_FILES_STALE_DAYS: v }).staleDays === 90 : bad(v).startsWith('rejected')), J(['0', '-1', '1.5', 'abc'].map(bad)));
    ok('配置：不合法时的报错点名字', /WM_APP_FILES_STALE_DAYS/.test(bad('0')), bad('0'));

    // epoch()：库里的值不是时间就当没有
    db.prepare("UPDATE settings SET value = 'not-a-time' WHERE key = 'app_files_stale_since_epoch'").run();
    ok('epoch()：值不是时间就当没有', svcOf(90).epoch() === null);
  } finally {
    // db.ts 的连接是模块级的，测试进程里关不掉，Windows 上会锁住库文件、目录删不掉：
    // 重试几次，仍删不掉就算了（目录在本任务的 tmp/ 下，由任务收尾统一清），不让测试因此判红
    for (let i = 0; i < 5; i++) { try { rmSync(TMP1, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
    if (savedData === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = savedData;
  }
}

console.log('二、真实服务器（隔离实例 + 合成身份）');
let gh = null, server = null;
const TMP2 = join(ROOT, 'tmp', 'app-file-stale-mark', 'live-' + process.pid);
const DATA = join(TMP2, 'data');
mkdirSync(DATA, { recursive: true });
try {
  const { instanceStartError } = await import('./lib/self-probe-env.mjs');
  gh = await startFakeGithub();
  const port = await freePort();
  const ADMIN = 'synthetic-admin-token-for-stale-mark';
  const BASE = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], {
    // env 与 scripts/app-file-download-count-test.mjs 同形（已验证能发布合成台）。不带 WM_OUTBOUND=off：
    // 那是「一个字节都不往外发」的闸，会把连本机 GitHub 替身的请求也拦掉。这里的流量全部指向回环上的合成夹具。
    cwd: ROOT, env: { PATH: process.env.PATH, HOME: join(DATA, 'home'), NODE_ENV: 'test', PORT: String(port), WM_CONTROL_PORT: '0', DATA_DIR: DATA, ADMIN_TOKEN: ADMIN,
      MCP_GATEWAY: 'on', REDIS_URL: '', WM_GITHUB_API: gh.api, WM_LOGIN_GATE: 'off', WM_APP_DATA_READ: 'enforce' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  server.stdout.on('data', (d) => { out += d; });
  server.stderr.on('data', (d) => { out += d; });
  let up = false;
  for (let i = 0; i < 150 && !up; i++) {
    if (server.exitCode !== null) break;
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) up = true; else out += await r.text(); } catch { /* 还没起来 */ }
    if (!up) await new Promise((r) => setTimeout(r, 200));
  }
  if (!up) { const diag = instanceStartError(out); ok('准备：隔离实例起来', false, diag ?? out.slice(-600)); throw new Error('server did not start'); }
  ok('准备：隔离实例起来', true);
  const AT = { 'X-Admin-Token': ADMIN };
  async function call(method, path, body, headers = {}) {
    const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    let j = null; try { j = await r.json(); } catch { /* 不是 JSON */ }
    return { status: r.status, body: j, headers: r.headers };
  }
  const rpc = (method, params, token) => call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params }, token ? { Authorization: 'Bearer ' + token } : {});
  async function tool(token, name, args = {}) {
    const r = await rpc('tools/call', { name, arguments: args }, token);
    const text = r.body?.result?.content?.[0]?.text ?? '';
    let payload = null; try { payload = JSON.parse(text); } catch { /* 错误是一句话 */ }
    return { status: r.status, isError: !!r.body?.result?.isError, text, payload };
  }
  async function get(path, headers = {}) {
    const r = await fetch(BASE + path, { headers });
    const buf = Buffer.from(await r.arrayBuffer());
    return { status: r.status, text: buf.toString('utf8'), headers: r.headers, json: (() => { try { return JSON.parse(buf.toString('utf8')); } catch { return null; } })() };
  }

  const pub = await ghPublish(BASE, gh, { slug: 'syn-stale', title: '合成标记台', files: [{ path: 'index.html', content: '<h1>合成</h1>' }] }, AT);
  ok('准备：合成自产台发布成功', pub.status === 201, String(pub.status));
  const s = await call('POST', '/api/mcp/sessions', { name: 'syn-stale-sess' }, AT);
  await call('PUT', '/api/mcp/sessions/' + s.body.id + '/grants', { grants: ['app_files_list', 'app_files_upload'] }, AT);
  const AUTH = { Authorization: 'Bearer ' + s.body.token };
  const BODY = 'CANARY-STALE-MARK-0123456789';
  const uploadOne = async (name) => { const x = await tool(s.body.token, 'app_files_upload', { slug: 'syn-stale', name, content_base64: Buffer.from(BODY).toString('base64'), size: BODY.length, sha256: sha(Buffer.from(BODY)) }); return x.payload?.id; };
  const A = await uploadOne('a.bin'), B = await uploadOne('b.bin'), C = await uploadOne('c.bin'), D = await uploadOne('d.bin');
  ok('准备：四份文件入库', [A, B, C, D].every((x) => typeof x === 'number'), J([A, B, C, D]));

  const DB = join(DATA, 'workbench-market.db');
  const withDb = (fn) => { const db = new DatabaseSync(DB); try { return fn(db); } finally { db.close(); } };
  const BROWSE = { Origin: BASE, 'X-Admin-Token': ADMIN };

  // 起点：都不陈旧，列表每项带 stale_since
  const l0 = await get('/api/apps/syn-stale/files', BROWSE);
  ok('起点：浏览器列表每项带 stale_since 且都为空', l0.status === 200 && (l0.json?.items ?? []).length === 4 && l0.json.items.every((it) => it.stale_since === ''), l0.status + ' ' + J(l0.json).slice(0, 300));
  const t0 = await tool(s.body.token, 'app_files_list', { slug: 'syn-stale' });
  ok('起点：app_files_list 每项带 stale_since 且都为空', !t0.isError && t0.payload.items.length === 4 && t0.payload.items.every((it) => it.stale_since === ''), t0.text.slice(0, 200));
  const rst0 = await call('GET', '/api/mcp-rest/apps/syn-stale/files', undefined, AUTH);
  ok('起点：REST 列表每项带 stale_since', rst0.status === 200 && rst0.body.items.every((it) => it.stale_since === ''), rst0.status);
  ok('起点：stale 筛选为空（没有陈旧的）', (await get('/api/apps/syn-stale/files?stale=true', BROWSE)).json.items.length === 0);

  // 把 a、c 标成久未使用（直接写库：任务本身的规则已在第一部分验过；这里验的是列表、筛选、下载清空）
  const markedAt = '2026-03-04T05:06:07.000Z';
  withDb((db) => { db.prepare('UPDATE app_files SET stale_since = ? WHERE id IN (?, ?)').run(markedAt, A, C); });

  const l1 = await get('/api/apps/syn-stale/files', BROWSE);
  ok('不筛选：四项都在，a、c 的 stale_since 是写入的值，b、d 仍为空', l1.json.items.length === 4 && l1.json.items.find((i) => i.id === A).stale_since === markedAt && l1.json.items.find((i) => i.id === C).stale_since === markedAt && l1.json.items.find((i) => i.id === B).stale_since === '', J(l1.json.items.map((i) => [i.id, i.stale_since])));
  const l2 = await get('/api/apps/syn-stale/files?stale=true', BROWSE);
  ok('浏览器 stale=true：只列 a、c（倒序）', l2.status === 200 && J(l2.json.items.map((i) => i.id)) === J([C, A]) && l2.json.count === 2, J(l2.json.items.map((i) => i.id)));
  const l3 = await get('/api/apps/syn-stale/files?stale=false', BROWSE);
  ok('浏览器 stale=false：等同不过滤', l3.json.items.length === 4);
  const l4 = await get('/api/apps/syn-stale/files?stale=maybe', BROWSE);
  ok('浏览器 stale=别的值：400，不当成 true', l4.status === 400, String(l4.status));
  const l5 = await get('/api/apps/syn-stale/files?stale=1', BROWSE);
  ok('浏览器 stale=1：也认', l5.json.items.length === 2);

  // 筛选下的游标：limit=1 先拿 c，再用 before_id 拿 a，然后没有更多
  const p1 = await get('/api/apps/syn-stale/files?stale=true&limit=1', BROWSE);
  ok('筛选下分页：第一页是 c，has_more', p1.json.items.length === 1 && p1.json.items[0].id === C && p1.json.has_more === true, J(p1.json));
  const p2 = await get(`/api/apps/syn-stale/files?stale=true&limit=1&before_id=${p1.json.next_before_id}`, BROWSE);
  ok('筛选下分页：第二页是 a，没有更多', p2.json.items.length === 1 && p2.json.items[0].id === A && p2.json.has_more === false && p2.json.next_before_id === null, J(p2.json));
  ok('筛选下分页：游标穿过了不陈旧的 b（b 在 a、c 之间）', withDb((db) => Number(db.prepare('SELECT id FROM app_files WHERE id = ?').get(B).id)) === B && p1.json.next_before_id === C);

// 最后一页恰好满 limit：这时「还有没有下一页」从行数上看不出来，必须由分页自己如实报（否则多出一个空页）
  withDb((db) => db.prepare('UPDATE app_files SET stale_since = ? WHERE id = ?').run(markedAt, B)); // 现在 a、b、c 三个都陈旧
  const f1 = await get('/api/apps/syn-stale/files?stale=true&limit=1', BROWSE);
  const f2 = await get(`/api/apps/syn-stale/files?stale=true&limit=1&before_id=${f1.json.next_before_id}`, BROWSE);
  const f3 = await get(`/api/apps/syn-stale/files?stale=true&limit=1&before_id=${f2.json.next_before_id}`, BROWSE);
  ok('满页边界：limit=1 翻三页，依次 c、b、a', f1.json.items[0]?.id === C && f2.json.items[0]?.id === B && f3.json.items[0]?.id === A, J([f1.json.items, f2.json.items, f3.json.items].map((x) => x.map((i) => i.id))));
  ok('满页边界：第三页恰好满 1 项且到头——has_more 必须是 false', f3.json.items.length === 1 && f3.json.has_more === false && f3.json.next_before_id === null, J({ n: f3.json.items.length, has_more: f3.json.has_more, next: f3.json.next_before_id }));
  ok('满页边界：前两页都如实报还有', f1.json.has_more === true && f2.json.has_more === true);
  const all = await get('/api/apps/syn-stale/files?stale=true&limit=3', BROWSE);
  ok('满页边界：limit=3 一页取完恰好满 3 项——has_more 必须是 false', all.json.items.length === 3 && all.json.has_more === false && all.json.next_before_id === null, J({ n: all.json.items.length, has_more: all.json.has_more }));
  const t5 = await tool(s.body.token, 'app_files_list', { slug: 'syn-stale', stale: true, limit: 3 });
  ok('满页边界（MCP 工具）：一页取完恰好满 3 项——has_more 必须是 false', !t5.isError && t5.payload.items.length === 3 && t5.payload.has_more === false && t5.payload.next_before_id === null, t5.text.slice(0, 160));
  withDb((db) => db.prepare("UPDATE app_files SET stale_since = '' WHERE id = ?").run(B)); // 还原：后面断言 b 不陈旧

  // MCP 工具的 stale 参数
  const t1 = await tool(s.body.token, 'app_files_list', { slug: 'syn-stale', stale: true });
  ok('app_files_list stale: true：只列 a、c，项里有 stale_since', !t1.isError && J(t1.payload.items.map((i) => i.id)) === J([C, A]) && t1.payload.items.every((i) => i.stale_since === markedAt), t1.text.slice(0, 200));
  const t2 = await tool(s.body.token, 'app_files_list', { slug: 'syn-stale', stale: false });
  ok('app_files_list stale: false：不过滤', !t2.isError && t2.payload.items.length === 4);
  const t3 = await tool(s.body.token, 'app_files_list', { slug: 'syn-stale', stale: 'yes' });
  ok('app_files_list stale=别的值：报错，不当成 true', t3.isError && /stale/.test(t3.text), t3.text.slice(0, 160));
  const t4 = await tool(s.body.token, 'app_files_list', { slug: 'syn-stale', stale: true, limit: 1 });
  ok('app_files_list stale + limit：分页照常', !t4.isError && t4.payload.items.length === 1 && t4.payload.items[0].id === C && t4.payload.has_more === true, t4.text.slice(0, 160));
  const rst1 = await call('GET', '/api/mcp-rest/apps/syn-stale/files?stale=true', undefined, AUTH);
  ok('REST 列表 stale=true：只列 a、c', rst1.status === 200 && J(rst1.body.items.map((i) => i.id)) === J([C, A]), J((rst1.body?.items ?? []).map((i) => i.id)));

  // 标记不影响下载；下载后标记立即清空
  const d1 = await get(`/api/apps/syn-stale/files/${A}`, BROWSE);
  ok('标了记号的文件照常能下载，内容一致', d1.status === 200 && d1.text === BODY, d1.status);
  const afterA = withDb((db) => db.prepare('SELECT stale_since, last_download_at FROM app_files WHERE id = ?').get(A));
  ok('浏览器下载后：a 的标记立即清空、记下最后下载时间', afterA.stale_since === '' && afterA.last_download_at !== '', J(afterA));
  const d2 = await get(`/api/mcp-rest/apps/syn-stale/files/${C}`, AUTH);
  ok('REST 下载后：c 的标记也清空', d2.status === 200 && withDb((db) => db.prepare('SELECT stale_since FROM app_files WHERE id = ?').get(C).stale_since) === '');
  const l6 = await get('/api/apps/syn-stale/files?stale=true', BROWSE);
  ok('都下载过后：陈旧筛选为空', l6.json.items.length === 0, J(l6.json.items));

  // 续传那一段也清空（被取就是在用）
  withDb((db) => db.prepare('UPDATE app_files SET stale_since = ? WHERE id = ?').run(markedAt, B));
  const part = await get(`/api/apps/syn-stale/files/${B}`, { ...BROWSE, Range: 'bytes=0-3' });
  ok('206 续传的那一段也清空标记', part.status === 206 && withDb((db) => db.prepare('SELECT stale_since FROM app_files WHERE id = ?').get(B).stale_since) === '', String(part.status));

  // 筛选不越台：另一个台看不到这个台的陈旧文件
  const pubB = await ghPublish(BASE, gh, { slug: 'syn-stale-b', title: '合成标记台乙', files: [{ path: 'index.html', content: '<h1>乙</h1>' }] }, AT);
  ok('准备：第二个合成台发布成功', pubB.status === 201, String(pubB.status));
  withDb((db) => db.prepare('UPDATE app_files SET stale_since = ? WHERE id = ?').run(markedAt, D));
  const other = await get('/api/apps/syn-stale-b/files?stale=true', BROWSE);
  ok('别的台的陈旧筛选看不到这个台的文件', other.status === 200 && other.json.items.length === 0, J(other.json));
  const mine = await get('/api/apps/syn-stale/files?stale=true', BROWSE);
  ok('本台的陈旧筛选只剩 d（a、b、c 都被下载过）', J(mine.json.items.map((i) => i.id)) === J([D]), J(mine.json.items.map((i) => i.id)));

  // 列表的应答头没变（no-store 仍在）
  ok('筛选后的列表仍不进缓存', String(l2.headers.get('cache-control')).includes('no-store'));
} catch (e) {
  ok('真实服务器这一节跑完', false, (e && e.stack) || String(e));
} finally {
  if (server && server.exitCode === null) { server.kill(); await new Promise((r) => setTimeout(r, 300)); }
  if (gh) await gh.close?.();
  rmSync(TMP2, { recursive: true, force: true });
}

console.log(`\napp-file-stale-mark: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
