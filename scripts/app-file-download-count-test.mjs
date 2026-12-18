#!/usr/bin/env node
/**
 * #1587 第 1 片「计数」：台文件的下载热度（last_download_at / download_count）。
 *
 *  零、迁移（隔离库，不起服务）：这一片之前形状的 app_files 打开后补上两列，存量行按「从未下载」、其余列不变；幂等。
 *  一、真实服务器（隔离实例 + 合成身份 + GitHub 替身）：三条取内容的路径都记一次——浏览器 GET、MCP REST 下载、MCP 下载票；
 *      钉住「不记」的分支：304、416、HEAD、被拒、不存在的文件、编造的票；
 *      浏览器路径原有的安全头（CSP / referrer-policy / no-store）经统一出口后一条不少。
 *  二、app_files_list 返回新字段，数值与实际下载次数对得上。
 *
 * 测试数据都是合成的，不访问任何外部系统。
 */
import { freePort } from './lib/free-port.mjs';
import { spawn, execSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startFakeGithub, ghPublish } from './github-fixture.mjs';
import { readFileSync } from 'node:fs';

const ROOT = process.cwd();
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? ' :: ' + extra : '')); } };
const J = (x) => JSON.stringify(x);
const sha = (b) => createHash('sha256').update(b).digest('hex');

// ---------- 零、迁移 ----------
console.log('零、迁移（隔离库）');
{
  const TMP0 = join(ROOT, 'tmp', 'app-file-download-count', 'schema-' + process.pid);
  mkdirSync(TMP0, { recursive: true });
  try {
    const old = join(TMP0, 'old.db');
    const o = new DatabaseSync(old);
    // 这一片之前的 app_files 形状：没有 last_download_at / download_count
    o.exec(`CREATE TABLE app_files (id INTEGER PRIMARY KEY AUTOINCREMENT, app_slug TEXT NOT NULL, original_name TEXT NOT NULL DEFAULT '', mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      size INTEGER NOT NULL DEFAULT 0, storage_path TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')),
      note TEXT NOT NULL DEFAULT '', deleted_at TEXT NOT NULL DEFAULT '', sha256 TEXT NOT NULL DEFAULT '')`);
    o.prepare("INSERT INTO app_files (app_slug, original_name, storage_path, size, created_by, note) VALUES ('syn-old', 'old.txt', 'uploads/syn-old/old.txt', 5, 'synthetic', 'keep')").run();
    o.close();
    /** 与 db.ts 的 addColumnIfMissing 同一判定：列已在就不动 */
    const addColumnIfMissingOn = (db, table, ddl) => {
      const column = ddl.trim().split(/\s+/)[0];
      const has = db.prepare(`SELECT 1 AS x FROM pragma_table_info('${table}') WHERE name = ?`).get(column);
      if (has) return false;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      return true;
    };
    // 与 db.ts 加列处同两条语句：第一次补上，第二次不动
    const COLS = ["last_download_at TEXT NOT NULL DEFAULT ''", "download_count INTEGER NOT NULL DEFAULT 0"];
    const run = (db) => COLS.map((ddl) => addColumnIfMissingOn(db, 'app_files', ddl));
    const db = new DatabaseSync(old);
    const first = run(db);
    ok('旧库打开：补上 last_download_at 与 download_count', first.every(Boolean), J(first));
    const cols = db.prepare("SELECT name FROM pragma_table_info('app_files')").all().map((r) => r.name);
    ok('两列都在表里', cols.includes('last_download_at') && cols.includes('download_count'), cols.join(','));
    const row = db.prepare("SELECT original_name, note, last_download_at, download_count FROM app_files WHERE app_slug = 'syn-old'").get();
    ok('存量行：从未下载（空 / 0），其余列原样', row.original_name === 'old.txt' && row.note === 'keep' && row.last_download_at === '' && Number(row.download_count) === 0, J(row));
    const second = run(db);
    ok('再跑一遍：两列都已在，不动（幂等）', second.every((x) => x === false), J(second));
    db.exec("INSERT INTO app_files (app_slug, original_name, storage_path, size, created_by) VALUES ('syn-old', 'new.txt', 'uploads/syn-old/new.txt', 1, 'synthetic')");
    const fresh = db.prepare("SELECT last_download_at, download_count FROM app_files WHERE original_name = 'new.txt'").get();
    ok('新插入的行默认 空 / 0', fresh.last_download_at === '' && Number(fresh.download_count) === 0, J(fresh));
    db.close();
  } finally { try { rmSync(TMP0, { recursive: true, force: true }); } catch {} }
}

// ---------- 零之二、取内容的出口只有一个（源码断言：以后新增一条绕过 sendStoredFile 的路，这里先红） ----------
console.log('零之二、台文件取内容的出口只有一个');
{
  const src = (p) => readFileSync(join(ROOT, p), 'utf8');
  const appData = src('server/src/routes/app-data.ts');
  ok('浏览器下载路由不再自行流式输出（经 deps.sendStoredFile）', !/createReadStream/.test(appData) && !/\.pipe\(\s*res/.test(appData), 'app-data.ts 里出现了 createReadStream / pipe(res)');
  ok('浏览器下载路由把文件 id 交给统一出口计数', /deps\.sendStoredFile\(/.test(appData) && /appFile:\s*\{\s*id:\s*row\.id,\s*slug:\s*a\.slug/.test(appData));
  // 凡是读 app_files 的 storage_path 去送内容的服务端文件，都必须经 sendStoredFile；唯一出口自己（index.ts）定义它
  const files = execSync('git ls-files "server/src/**/*.ts"', { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const offenders = [];
  for (const f of files) {
    const t = src(f);
    if (!/app_files/.test(t) || !/storage_path/.test(t)) continue; // 不碰台文件的存储路径，就不在本规则的范围内
    if (/createReadStream\([^)]*\)\s*\.pipe\(\s*res|pipeline\(\s*createReadStream|res\.(?:download|sendFile)\(/.test(t) && !/async function sendStoredFile\(/.test(t)) offenders.push(f);
    if (!/sendStoredFile/.test(t) && /storage_path/.test(t) && /res\.(?:json|send|end)\(|res\.setHeader\('content-(?:type|length)'/.test(t) && /fileById|FROM app_files/.test(t) && f !== 'server/src/services/app-data.ts') offenders.push(f + ' (reads app_files and answers, but never mentions sendStoredFile)');
  }
  ok('没有别处绕过统一出口取台文件内容', offenders.length === 0, offenders.join(', '));
  const sender = src('server/src/index.ts');
  ok('统一出口里计数点在「确定要送内容」之后（304、416、HEAD 的早退都已在前面）', (() => {
    const body = sender.slice(sender.indexOf('async function sendStoredFile('));
    const end = body.indexOf('\n}\n');
 const fn = end > 0 ? body.slice(0, end) : body;
    const mark = fn.indexOf('fileMarkDownloaded(');
    const head = fn.indexOf("req.method === 'HEAD'"); const r416 = fn.indexOf('status(416)'); const r304 = fn.indexOf('status(304)'); const pipe = fn.indexOf('await pipeline(');
    return mark > 0 && mark > head && mark > r416 && mark > r304 && mark < pipe;
  })());
}

// ---------- 一、真实服务器 ----------
const PORT = await freePort();
const BASE = 'http://127.0.0.1:' + PORT;
const TMP = join(ROOT, 'tmp', 'app-file-download-count', 'server-' + process.pid);
for (const d of ['data', 'home']) mkdirSync(join(TMP, d), { recursive: true });
const DATA = join(TMP, 'data');
const ADMIN = 'synthetic-download-count-admin';
const gh = await startFakeGithub();
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/src/index.ts'], {
  // env 与 scripts/mcp-download-ticket-test.mjs 同形。不带 WM_OUTBOUND=off：那是「一个字节都不往外发」的闸，
  // 会把连本机 GitHub 替身的请求也拦掉（实测：发布台 502、替身零请求）。这里的流量全部指向回环上的合成夹具。
  env: { PATH: process.env.PATH, HOME: join(DATA, 'home'), NODE_ENV: 'test', PORT: String(PORT), WM_CONTROL_PORT: '0', DATA_DIR: DATA, ADMIN_TOKEN: ADMIN, MCP_GATEWAY: 'on', REDIS_URL: '', WM_GITHUB_API: gh.api, WM_LOGIN_GATE: 'off', WM_APP_DATA_READ: 'enforce' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
const end = Date.now() + 60000;
let up = false;
while (!up && Date.now() < end && child.exitCode === null) {
  try { up = (await fetch(BASE + '/api/health')).status === 200; } catch { /* 还没起来 */ }
  if (!up) await new Promise((r) => setTimeout(r, 250));
}
if (!up) { console.log('  ✗ 实例没起来\n' + log.slice(-1500)); child.kill(); await gh.close?.(); process.exit(1); }
const stop = async () => { try { child.kill(); } catch {} await new Promise((r) => setTimeout(r, 300)); try { rmSync(TMP, { recursive: true, force: true }); } catch {} await gh.close?.(); };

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
async function newSession(name, grants = []) {
  const r = await call('POST', '/api/mcp/sessions', { name }, AT);
  if (grants.length) await call('PUT', '/api/mcp/sessions/' + r.body.id + '/grants', { grants }, AT);
  return { id: r.body.id, token: r.body.token, name };
}
/** 取内容：不带 JSON 头（二进制） */
async function get(path, headers = {}, method = 'GET') {
  const r = await fetch(BASE + path, { method, headers });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, text: buf.toString('utf8'), headers: r.headers };
}
const upload = async (s, slug, name, bytes) => {
  const x = await tool(s.token, 'app_files_upload', { slug, name, content_base64: bytes.toString('base64'), size: bytes.length, sha256: sha(bytes) });
  return { id: x.payload?.id, isError: x.isError, text: x.text };
};

console.log('一、真实服务器（隔离实例 + 合成身份）');
try {
  const pub = await ghPublish(BASE, gh, { slug: 'syn-count', title: '合成计数台', files: [{ path: 'index.html', content: '<h1>合成</h1>' }] }, AT);
  ok('准备：合成自产台发布成功', pub.status === 201, String(pub.status));
  const pubB = await ghPublish(BASE, gh, { slug: 'syn-count-b', title: '合成计数台乙', files: [{ path: 'index.html', content: '<h1>乙</h1>' }] }, AT);
  ok('准备：第二个合成自产台发布成功（跨台对照用）', pubB.status === 201, String(pubB.status));
  const sess = await newSession('syn-count-sess', ['app_files_list', 'app_files_upload']);
  const AUTH = { Authorization: 'Bearer ' + sess.token };
  const BODY = 'CANARY-DOWNLOAD-COUNT-0123456789'; // 31 字节，够分 Range
  const f = await upload(sess, 'syn-count', 'f1.bin', Buffer.from(BODY));
  ok('准备：经 app_files_upload 入库一份文件', typeof f.id === 'number' && !f.isError, f.text.slice(0, 160));
  const F = f.id;
  // 空文件：上传接口把空的 content_base64 当「没给」拒掉（既有的输入校验，不在这一片的范围），
  // 这一行照 scripts/app-dl-ticket-test.mjs 的做法直接种进隔离库——要验的是「被 GET 到的空文件算不算下载」，不是上传。
  const seed = new DatabaseSync(join(DATA, 'workbench-market.db'));
  const fPath = String(seed.prepare('SELECT storage_path FROM app_files WHERE id = ?').get(F).storage_path);
  const emptyPath = join(dirname(fPath), 'empty-count.bin');
  writeFileSync(join(DATA, emptyPath), '');
  const EMPTY = Number(seed.prepare("INSERT INTO app_files (app_slug, original_name, storage_path, mime, size, created_by, sha256) VALUES ('syn-count', 'empty.bin', ?, 'application/octet-stream', 0, 'synthetic', ?)").run(emptyPath, sha(Buffer.from(''))).lastInsertRowid);
  seed.close();

  const DB = join(DATA, 'workbench-market.db');
  /** 读热度：直读主库——断言的是「库里记了什么」 */
  const stats = (id) => {
    const db = new DatabaseSync(DB);
    try { const r = db.prepare('SELECT last_download_at, download_count FROM app_files WHERE id = ?').get(id); return { at: String(r?.last_download_at ?? ''), n: Number(r?.download_count ?? -1) }; }
    finally { db.close(); }
  };
  const start = stats(F);
  ok('起点：从未下载（空 / 0）', start.at === '' && start.n === 0, J(start));

  // --- 路径 1：浏览器 GET ---
  const BROWSE = { Origin: BASE, 'X-Admin-Token': ADMIN };
  const b1 = await get(`/api/apps/syn-count/files/${F}`, BROWSE);
  ok('浏览器 GET：200 且内容逐字一致', b1.status === 200 && b1.text === BODY, b1.status + ' ' + J(b1.text.slice(0, 40)));
  const s1 = stats(F);
  ok('浏览器 GET 记一次：count=1，时间已写', s1.n === 1 && /^\d{4}-\d{2}-\d{2}T/.test(s1.at), J(s1));
  const H = b1.headers;
  ok('浏览器 GET 原有安全头一条不少（经统一出口后）', H.get('referrer-policy') === 'no-referrer' && String(H.get('cache-control')).includes('no-store')
    && H.get('x-content-type-options') === 'nosniff' && String(H.get('content-security-policy')).includes("default-src 'none'")
    && String(H.get('content-disposition')).startsWith('attachment;'),
    [H.get('referrer-policy'), H.get('cache-control'), H.get('content-security-policy'), H.get('content-disposition')].join(' | '));
  ok('浏览器 GET 现在带强 ETag 与 Accept-Ranges（汇入统一出口）', /^"[0-9a-f]{64}"$/.test(String(H.get('etag'))) && H.get('accept-ranges') === 'bytes', String(H.get('etag')));

  // --- 安全面对抗组：这条路由换了「怎么送字节」，下面几条既有防线一条都不能松 ---
  // 种三份文件：可 inline 的图片（合法对照）、html（非白名单 mime）、名字是 .xlsx 但 mime 被存成 text/plain（#215 线）
  const seed2 = new DatabaseSync(join(DATA, 'workbench-market.db'));
  const dirOf = dirname(String(seed2.prepare('SELECT storage_path FROM app_files WHERE id = ?').get(F).storage_path));
  const seedFile = (name, bytes, mime) => {
    const p = join(dirOf, 'adv-' + name);
    writeFileSync(join(DATA, p), bytes);
    return Number(seed2.prepare("INSERT INTO app_files (app_slug, original_name, storage_path, mime, size, created_by, sha256) VALUES ('syn-count', ?, ?, ?, ?, 'synthetic', ?)").run(name, p, mime, bytes.length, sha(bytes)).lastInsertRowid);
  };
  const PNG = Buffer.from('89504e470d0a1a0a00', 'hex'); // 合成：只取头部，足以验 attachment/inline 的判定，不是真图
  const IMG = seedFile('pic.png', PNG, 'image/png');
  const HTML = seedFile('page.html', Buffer.from('<script>alert(1)</script>'), 'text/html');
  const XLSX = seedFile('book.xlsx', Buffer.from('not-really-a-workbook'), 'text/plain');
  seed2.close();
  const dispOf = (h) => String(h.get('content-disposition') ?? '');
  const img = await get(`/api/apps/syn-count/files/${IMG}`, BROWSE);
  ok('合法对照：白名单图片 inline，CSP 带 sandbox（照旧）', img.status === 200 && dispOf(img.headers).startsWith('inline;') && /;\s*sandbox/.test(String(img.headers.get('content-security-policy'))), dispOf(img.headers) + ' | ' + img.headers.get('content-security-policy'));
  const html = await get(`/api/apps/syn-count/files/${HTML}`, BROWSE);
  ok('对抗 1：html 等非白名单 mime 强制 attachment（不许当页面执行）', html.status === 200 && dispOf(html.headers).startsWith('attachment;') && /;\s*sandbox/.test(String(html.headers.get('content-security-policy'))), dispOf(html.headers));
  const xlsx = await get(`/api/apps/syn-count/files/${XLSX}`, BROWSE);
  ok('对抗 2：二进制扩展名即使 mime 存错也强制 attachment（#215 线）', xlsx.status === 200 && dispOf(xlsx.headers).startsWith('attachment;'), dispOf(xlsx.headers));
  ok('对抗组三份文件的文件名都是 RFC 5987 编码（不回原始字节进头）', [img, html, xlsx].every((r) => /filename\*=UTF-8''/.test(dispOf(r.headers))), [img, html, xlsx].map((r) => dispOf(r.headers)).join(' | '));
  ok('对抗组三份都被记了一次（合法取到内容的各记一次）', stats(IMG).n === 1 && stats(HTML).n === 1 && stats(XLSX).n === 1, [stats(IMG).n, stats(HTML).n, stats(XLSX).n].join(','));
  // 跨台：F 属于 syn-count；用 syn-count-b 的路由去要它，必须 404（fileById 按 (id, slug) 查），且不动计数
  const nBeforeCross = stats(F).n;
  const cross = await get(`/api/apps/syn-count-b/files/${F}`, BROWSE); // F 属于 syn-count，不是 syn-count-b
  ok('对抗 3：拿别的台的文件 id 走本台路由 → 404，不计数', cross.status === 404 && stats(F).n === nBeforeCross, cross.status + ' n=' + stats(F).n + ' (before ' + nBeforeCross + ')');
  // 被拒的请求拿不到任何一个字节
  const deniedBytes = await get(`/api/apps/syn-count/files/${HTML}`, { Origin: 'http://127.0.0.1:9' });
  ok('对抗 4：无凭据的请求被拒且响应体里没有文件内容', deniedBytes.status === 403 && !deniedBytes.text.includes('<script>alert(1)</script>'), deniedBytes.status + ' ' + J(deniedBytes.text.slice(0, 60)));
  ok('对照：被拒的请求确实拿得到内容的那条路是通的（上一条不是空转）', html.text.includes('<script>alert(1)</script>'));

  // --- 不记：304 ---
  const notMod = await get(`/api/apps/syn-count/files/${F}`, { ...BROWSE, 'If-None-Match': H.get('etag') });
  ok('If-None-Match → 304，不记', notMod.status === 304 && stats(F).n === 1, notMod.status + ' n=' + stats(F).n);

  // --- Range：206 记一次 ---
  const part = await get(`/api/apps/syn-count/files/${F}`, { ...BROWSE, Range: 'bytes=0-9' });
  ok('Range 首段 → 206，内容是这一段，记一次', part.status === 206 && part.text === BODY.slice(0, 10) && stats(F).n === 2, part.status + ' n=' + stats(F).n);
  ok('Range 响应带 content-range', part.headers.get('content-range') === `bytes 0-9/${Buffer.byteLength(BODY)}`, String(part.headers.get('content-range')));

  // --- 不记：416 ---
  const bad = await get(`/api/apps/syn-count/files/${F}`, { ...BROWSE, Range: 'bytes=999999-' });
  ok('Range 越界 → 416，不记', bad.status === 416 && stats(F).n === 2, bad.status + ' n=' + stats(F).n);

  // --- 不记：HEAD（不取内容） ---
  const head = await get(`/api/apps/syn-count/files/${F}`, BROWSE, 'HEAD');
  ok('HEAD → 200，不记（它不取内容）', head.status === 200 && stats(F).n === 2, head.status + ' n=' + stats(F).n);

  // --- 空文件：GET 到算一次 ---
  const eb = await get(`/api/apps/syn-count/files/${EMPTY}`, BROWSE);
  ok('空文件被 GET 到也记一次（拿到了文件，只是 0 字节）', eb.status === 200 && stats(EMPTY).n === 1, eb.status + ' n=' + stats(EMPTY).n);

  // --- 不记：被拒的请求 ---
  const denied = await get(`/api/apps/syn-count/files/${F}`, { Origin: 'http://127.0.0.1:9' }); // 无凭据的浏览器请求
  ok('无权下载被拒 → 不记', denied.status === 403 && stats(F).n === 2, denied.status + ' n=' + stats(F).n);
  const ghost = await get(`/api/apps/syn-count/files/999999`, BROWSE);
  ok('不存在的文件 → 404，不记', ghost.status === 404 && stats(F).n === 2, String(ghost.status));

  // --- 路径 2：MCP REST 下载 ---
  const r1 = await get(`/api/mcp-rest/apps/syn-count/files/${F}`, AUTH);
  ok('MCP REST 下载：200 且内容一致', r1.status === 200 && r1.text === BODY, r1.status);
  ok('MCP REST 下载记一次（同一行累加）', stats(F).n === 3, 'n=' + stats(F).n);
  const r304 = await get(`/api/mcp-rest/apps/syn-count/files/${F}`, { ...AUTH, 'If-None-Match': r1.headers.get('etag') });
  ok('MCP REST 的 304 不记', r304.status === 304 && stats(F).n === 3, r304.status + ' n=' + stats(F).n);
  const rHead = await get(`/api/mcp-rest/apps/syn-count/files/${F}`, AUTH, 'HEAD');
  ok('MCP REST 的 HEAD 不记', rHead.status === 200 && stats(F).n === 3, rHead.status + ' n=' + stats(F).n);

  // --- 路径 3：MCP 下载票 ---
  const tick = await tool(sess.token, 'app_files_list', { slug: 'syn-count', ticket_for_id: F, max_uses: 5 });
  ok('app_files_list 申请下载票：带 download_url', typeof tick.payload?.download_url === 'string', tick.text.slice(0, 160));
  const viaTicket = await get(new URL(tick.payload.download_url, BASE).pathname);
  ok('凭下载票取内容：200 且内容一致', viaTicket.status === 200 && viaTicket.text === BODY, viaTicket.status);
  ok('下载票路径记一次（同一行累加）', stats(F).n === 4, 'n=' + stats(F).n);
  ok('下载票路径不进缓存', String(viaTicket.headers.get('cache-control')).includes('no-store'));
  const continued = await get(new URL(tick.payload.download_url, BASE).pathname, { Range: 'bytes=10-' });
  ok('同一 MCP 下载票续传仍为一次取件链', continued.status === 206 && continued.text === BODY.slice(10) && stats(F).n === 4);

  // --- 不记：编造的票 ---
  const forged = await get('/api/mcp-rest/downloads/' + 'A'.repeat(43));
  ok('编造的下载票 → 404，不记', forged.status === 404 && stats(F).n === 4, forged.status + ' n=' + stats(F).n);

  // --- 时间随下载前进 ---
  const before = stats(F).at;
  await new Promise((r) => setTimeout(r, 1100));
  await get(`/api/mcp-rest/apps/syn-count/files/${F}`, AUTH);
  ok('再下一次：count+1，last_download_at 前进', stats(F).n === 5 && stats(F).at > before, `${before} → ${stats(F).at}`);

  // --- 并发：各 +1，不丢 ---
  const base0 = stats(F).n;
  await Promise.all(Array.from({ length: 8 }, () => get(`/api/mcp-rest/apps/syn-count/files/${F}`, AUTH)));
  ok('8 个并发下载各记一次（原子自增不丢）', stats(F).n === base0 + 8, `want ${base0 + 8} got ${stats(F).n}`);

  // ---------- 二、app_files_list 返回新字段 ----------
  console.log('二、app_files_list 返回新字段');
  const list = await tool(sess.token, 'app_files_list', { slug: 'syn-count' });
  const items = list.payload?.items ?? [];
  const fRow = items.find((it) => it.id === F), eRow = items.find((it) => it.id === EMPTY);
  ok('列表成功且每项带 last_download_at 与 download_count', !list.isError && items.length > 0 && items.every((it) => 'last_download_at' in it && 'download_count' in it), list.text.slice(0, 200));
  ok('列表里的次数与实际下载次数一致', fRow?.download_count === stats(F).n && eRow?.download_count === 1, `list=${fRow?.download_count} db=${stats(F).n} empty=${eRow?.download_count}`);
  ok('last_download_at 是 ISO 时间', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(String(fRow?.last_download_at)), String(fRow?.last_download_at));
  ok('原有字段与 url 照旧', typeof fRow?.url === 'string' && fRow.url.endsWith('/files/' + F) && fRow.original_name === 'f1.bin' && fRow.size === Buffer.byteLength(BODY), J(Object.keys(fRow ?? {})));

  // REST 列表（与工具同一结果）
  const restList = await call('GET', `/api/mcp-rest/apps/syn-count/files`, undefined, AUTH);
  const restRow = (restList.body?.items ?? []).find((it) => it.id === F);
  ok('REST 列表同样带新字段且数值一致', restList.status === 200 && restRow?.download_count === stats(F).n && typeof restRow?.download_url === 'string', restList.status + ' ' + restRow?.download_count);

  const countBeforeChain = stats(F).n;
  const chainHeaders = { ...AUTH, 'X-Download-Chain': randomUUID() };
  const split1 = await get(`/api/mcp-rest/apps/syn-count/files/${F}`, { ...chainHeaders, Range: 'bytes=0-9' });
  const split2 = await get(`/api/mcp-rest/apps/syn-count/files/${F}`, { ...chainHeaders, Range: 'bytes=10-' });
  ok('直接 REST 下载复用链标识：两段合成原文件、只增加一次计数', split1.status === 206 && split2.status === 206 && split1.text + split2.text === BODY && stats(F).n === countBeforeChain + 1);
  const independent = await get(`/api/mcp-rest/apps/syn-count/files/${F}`, { ...AUTH, 'X-Download-Chain': randomUUID(), Range: 'bytes=10-' });
  ok('独立链从非零偏移开始也记一次', independent.status === 206 && stats(F).n === countBeforeChain + 2);
  const browserTicket = await call('POST', `/api/apps/syn-count/files/${F}/dl-ticket`, { max_uses: 3 }, AT);
  const browserPart1 = await get(browserTicket.body.url, { Origin: BASE, Range: 'bytes=0-9' });
  const browserPart2 = await get(browserTicket.body.url, { Origin: BASE, Range: 'bytes=10-' });
  ok('页面下载票的两段续传只增加一次计数', browserPart1.status === 206 && browserPart2.status === 206 && browserPart1.text + browserPart2.text === BODY && stats(F).n === countBeforeChain + 3);

  // 软删的文件不再出现在列表里（加列没有带出软删行）
  const del = await call('DELETE', `/api/apps/syn-count/files/${EMPTY}`, undefined, AT);
  const after = await tool(sess.token, 'app_files_list', { slug: 'syn-count' });
  ok('软删后不再列出（新列不影响软删过滤）', del.status === 200 && !(after.payload?.items ?? []).some((it) => it.id === EMPTY), del.status);
} finally {
  await stop();
}

console.log(`app-file-download-count: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
