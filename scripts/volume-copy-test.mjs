#!/usr/bin/env node
/**
 * 上线冷备的两趟拷贝（scripts/volume-copy.mjs）。全用临时目录里的合成文件，按真实用法起进程跑。
 *
 *  一、热拷贝：副本和源逐字节一样；再跑一趟，没改过的不再拷，刚改过的再拷一次。
 *  二、两趟之间改过的都补上：追加、同样大小改内容（连 mtime 都设回去）、删、改名、目录变文件、文件变目录、链接换指向、只改权限；没改过的不重拷。
 *  三、SQLite：热拷贝时有人在写，停下之后补差，副本打得开、完整、行数对。
 *  四、停机那趟源还在变：没成，不留清单。
 *  五、不该动的不动：暂存目录不是自己建的、两个目录套着、源是空的、上一趟没完、参数写错。
 *  六、副本被人动过：重拷。
 *  七、大文件只改了几处：只写那几块；变短、变长也对。
 *  八、清单（--manifest）：只有停机那趟成了才写得出来，副本之后又被动过就不写。
 *  九、停机前占住大库的 checkpoint（scripts/hold-checkpoint.mjs）：补差不用再碰主文件，副本照样完整；到点自己放开。
 */
import { appendFileSync, chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync('tmp', { recursive: true });
const DIR = mkdtempSync(resolve('tmp/volume-copy-'));
const run = (from, stage, ...more) => { const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/volume-copy.mjs', ...(from ? ['--from', from] : []), '--stage', stage, ...more], { encoding: 'utf8' }); let out = null; try { out = JSON.parse(r.stdout); } catch { /* 用法不对时没有 */ } return { code: r.status, out, lines: r.stdout.split('\n').filter(Boolean).length, err: r.stderr }; };
const list = (stage) => run(null, stage, '--manifest');
/** 不借脚本自己的走法：一棵树摊平成「路径 → 种类、权限、内容摘要或指向」 */
const tree = (root, rel = '') => readdirSync(join(root, rel)).flatMap((n) => { const r = rel ? `${rel}/${n}` : n, at = join(root, r), st = lstatSync(at); if (st.isSymbolicLink()) return [`${r} → ${readlinkSync(at)}`]; const mode = (st.mode & 0o7777).toString(8); return st.isDirectory() ? [`${r}/ ${mode}`, ...tree(root, r)] : [`${r} ${mode} ${st.size} ${createHash('sha256').update(readFileSync(at)).digest('hex')}`]; }).sort();
const same = (a, b) => { const x = tree(a), y = tree(b); return { ok: JSON.stringify(x) === JSON.stringify(y), diff: [...x.filter((l) => !y.includes(l)), ...y.filter((l) => !x.includes(l))].slice(0, 6) }; };

try {
  const src = join(DIR, 'src'), stage = join(DIR, 'stage'), copy = join(stage, 'data');
  mkdirSync(join(src, '台库/空的'), { recursive: true }); mkdirSync(join(src, 'uploads/深/一层'), { recursive: true });
  writeFileSync(join(src, 'big.bin'), Buffer.alloc(20 << 20, 'ab'));
  for (const [f, t] of [['a.txt', '甲'], ['same-size.txt', 'AAAA'], ['gone.txt', '要删'], ['old-name.txt', '改名'], ['uploads/深/一层/带 空格.txt', '空格'], ['back\\slash\n换行.txt', '反斜杠和换行'], ['empty.txt', ''], ['mode.key', '权限'], ['was-file', '变目录'], ['x-shm', 'S']]) writeFileSync(join(src, f), t);
  mkdirSync(join(src, 'was-dir/in'), { recursive: true }); writeFileSync(join(src, 'was-dir/in/f'), '变文件');
  symlinkSync('a.txt', join(src, 'link')); symlinkSync('没有这个', join(src, 'dangling')); chmodSync(join(src, 'mode.key'), 0o600);
  await sleep(2300); // 两秒之内刚改过的不算数，等它们沉下来

  console.log('一、热拷贝');
  mkdirSync(stage, { mode: 0o755 });
  let r = run(src, stage), eq = same(src, copy);
  ok('第一趟：退出码 0，标准输出一行 JSON，副本和源逐字节一样', r.code === 0 && r.lines === 1 && r.out.ok && r.out.pass === 'hot' && eq.ok, { r, diff: eq.diff });
  ok('数得对：12 个文件全拷了，没有清单（清单只有停机那趟才有）', r.out.files === 12 && r.out.copied_files === 12 && r.out.bytes === tree(src).reduce((n, l) => n + (/\/ \d+$| → /.test(l) ? 0 : Number(l.split(' ').at(-2))), 0) && !existsSync(join(stage, 'manifest.sha256')), r.out);
  ok('暂存目录收成只有属主进得去（副本里有主库和密钥文件）', (statSync(stage).mode & 0o777) === 0o700, (statSync(stage).mode & 0o777).toString(8));
  ok('时间也照原样', Math.abs(statSync(join(copy, 'big.bin')).mtimeMs - statSync(join(src, 'big.bin')).mtimeMs) < 1);
  r = run(src, stage);
  ok('再跑一趟：没改过的不拷，-shm 总是重拷', r.code === 0 && r.out.copied_files === 1 && r.out.files === 12, r.out);
  writeFileSync(join(src, 'a.txt'), '乙'); r = run(src, stage); const again = run(src, stage);
  ok('两秒之内刚改过的：这趟拷，下一趟再拷一次', r.out.copied_files === 2 && again.out.copied_files === 2 && same(src, copy).ok, [r.out, again.out]);
  await sleep(2300); run(src, stage);

  console.log('二、两趟之间改过的都补上');
  const at = statSync(join(src, 'same-size.txt'));
  writeFileSync(join(src, 'same-size.txt'), 'BBBB'); utimesSync(join(src, 'same-size.txt'), at.atime, at.mtime); // 大小一样、mtime 设回去：只有 ctime 露馅
  appendFileSync(join(src, 'a.txt'), '追加'); rmSync(join(src, 'gone.txt')); renameSync(join(src, 'old-name.txt'), join(src, 'new-name.txt')); chmodSync(join(src, 'mode.key'), 0o640);
  rmSync(join(src, 'was-file')); mkdirSync(join(src, 'was-file')); writeFileSync(join(src, 'was-file/新的'), '1');
  rmSync(join(src, 'was-dir'), { recursive: true }); writeFileSync(join(src, 'was-dir'), '现在是文件');
  rmSync(join(src, 'link')); symlinkSync('big.bin', join(src, 'link')); mkdirSync(join(src, '新目录/里'), { recursive: true });
  r = run(src, stage, '--final'); eq = same(src, copy);
  ok('停机那趟：退出码 0，副本和源逐字节一样（追加、同大小改内容、删、改名、目录和文件互换、链接、权限、新目录）', r.code === 0 && r.out.ok && r.out.pass === 'final' && eq.ok, { r, diff: eq.diff });
  ok('只补改过的 7 个，20 MB 的那个没重拷', r.out.copied_files === 7 && r.out.copied_bytes < 1000 && r.out.files === 11, r.out);
  const manifest = join(stage, 'manifest.sha256'), early = existsSync(manifest), made0 = list(stage), text = existsSync(manifest) ? readFileSync(manifest, 'utf8') : '';
  const tool = process.platform === 'darwin' ? ['shasum', '-a', '256', '-c'] : ['sha256sum', '-c', '--quiet']; // Mac 自带的 sha256sum 不认名字里有反斜杠时的标准写法
  const checked = (cwd) => spawnSync(tool[0], [...tool.slice(1), manifest], { cwd, encoding: 'utf8' });
  const good = checked(copy);
  ok('清单：停机那趟不写，之后单独一步写；每个文件一行，标准的 sha256sum -c 核得过（名字带空格、反斜杠、换行的也行）', early === false && made0.code === 0 && made0.lines === 1 && made0.out.pass === 'manifest' && made0.out.files === 11 && text.split('\n').filter(Boolean).length === 11 && good.status === 0 && made0.out.manifest_sha256 === createHash('sha256').update(text).digest('hex'), [made0, good.stdout + good.stderr]);
  ok('只给停机那趟拷过的 7 个算摘要，别的用热拷贝时记下的', made0.out.hashed_files === 7 && made0.out.hashed_bytes === r.out.copied_bytes, made0.out);
  r = run(src, stage);
  ok('之后又跑热拷贝：旧清单先删掉，不会拿它当这一趟的', r.code === 0 && !existsSync(manifest), r.out);

  console.log('三、SQLite');
  const lib = join(DIR, 'lib'), libStage = join(DIR, 'lib-stage'); mkdirSync(lib);
  const code = `const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS t(id INTEGER PRIMARY KEY,v TEXT)');const w=db.prepare('INSERT INTO t(v) VALUES(?)');let n=0;const go=setInterval(()=>{for(let i=0;i<50;i++){w.run('x'.repeat(300));n++}},2);process.on('SIGTERM',()=>{clearInterval(go);db.close();process.stdout.write(String(n));});console.error('在写')`;
  const writer = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', code, join(lib, 'main.db')], { stdio: ['ignore', 'pipe', 'pipe'] });
  let wrote = ''; writer.stdout.on('data', (d) => { wrote += d; }); await new Promise((r2) => writer.stderr.once('data', r2)); await sleep(300);
  const hot = run(lib, libStage), hot2 = run(lib, libStage);
  const ended = new Promise((r2) => writer.on('close', r2)); writer.kill('SIGTERM'); await ended;
  r = run(lib, libStage, '--final'); eq = same(lib, join(libStage, 'data'));
  let rows = -1, whole = ''; // 副本是坏的就打不开：记成红，不让测试自己崩掉
  try { const db = new DatabaseSync(join(libStage, 'data/main.db')); rows = db.prepare('SELECT count(*) n FROM t').get().n; whole = db.prepare('PRAGMA integrity_check').get().integrity_check; db.close(); } catch (e) { whole = e.message; }
  ok('热拷贝时一直在写也不报错；停下补差之后，副本打得开、完整，行数和写进去的一样', hot.code === 0 && hot2.code === 0 && r.code === 0 && eq.ok && whole === 'ok' && rows === Number(wrote) && rows > 0, { hot: hot.out, final: r.out, rows, wrote, whole, diff: eq.diff });

  console.log('四、停机那趟源还在变');
  const live = join(DIR, 'live'), liveStage = join(DIR, 'live-stage'); mkdirSync(live); writeFileSync(join(live, 'big'), Buffer.alloc(64 << 20, 'z')); writeFileSync(join(live, 'log'), ''); writeFileSync(join(live, 'aaa'), '');
  /** 一边改源一边跑停机那趟。每次从空的暂存目录开始：大文件要真拷一遍，留给「被改到」的时间才够长（只比不写的话几十毫秒就过了）。
   *  退出 0 只说明这一趟里恰好没动到（机器忙的时候，改文件的那个进程会被晾着），再来一趟；认不出变化的话几趟都是 0，照样红 */
  const noisy = async (body) => {
    let x;
    for (let turn = 0; turn < 5 && x?.code !== 1; turn++) {
      rmSync(liveStage, { recursive: true, force: true });
      const p = spawn(process.execPath, ['-e', `const fs=require('node:fs');let i=0;setInterval(()=>{i++;${body}},1);console.error('动')`], { cwd: live, stdio: ['ignore', 'ignore', 'pipe'] });
      await new Promise((r2) => p.stderr.once('data', r2));
      x = await new Promise((done) => { const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/volume-copy.mjs', '--from', live, '--stage', liveStage, '--final']); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('close', (status) => done({ code: status, out: JSON.parse(o) })); });
      const gone = new Promise((r2) => p.on('close', r2)); p.kill('SIGKILL'); await gone;
    }
    return x;
  };
  const app = await noisy(`fs.appendFileSync('log','x')`), more = await noisy(`fs.writeFileSync('n'+(i%400),'x')`), late = await noisy(`if(i%15===0)fs.appendFileSync('aaa','x')`);
  ok('有文件一直在追加：退出码 1，说源还在变，不留清单，锁也放掉', app.code === 1 && app.out.ok === false && /源还在变/.test(app.out.error) && !existsSync(join(liveStage, 'manifest.sha256')) && !existsSync(join(liveStage, 'lock')), app);
  ok('已经拷过的小文件，趁拷大文件时又变了：一样', late.code === 1 && /源还在变：aaa/.test(late.out.error) && !existsSync(join(liveStage, 'manifest.sha256')), late);
  ok('一直在冒新文件：一样', more.code === 1 && /源还在变/.test(more.out.error) && !existsSync(join(liveStage, 'manifest.sha256')), more);

  console.log('五、不该动的不动');
  const other = join(DIR, 'other'); mkdirSync(join(other, 'data'), { recursive: true }); writeFileSync(join(other, 'data/别人的'), '别删');
  r = run(src, other); ok('暂存目录里有东西又不是自己建的：拒，里面的一样没动', r.code === 1 && /不动它/.test(r.out.error) && tree(other).length === 2, r.out);
  writeFileSync(join(other, 'state.json'), '{"files":{}}'); r = run(src, other); ok('有 state.json 但不是这个脚本的：一样拒', r.code === 1 && existsSync(join(other, 'data/别人的')), r.out);
  for (const [name, f, t] of [['暂存在数据目录里', src, join(src, 'uploads/stage')], ['数据目录在暂存里', join(stage, 'data'), stage], ['同一个', src, src]]) { r = run(f, t); ok(`两个目录套着（${name}）：拒`, r.code === 1 && /套着/.test(r.out.error), r.out); }
  rmSync(join(src, 'uploads/stage'), { recursive: true, force: true });
  const blank = join(DIR, 'blank'); mkdirSync(join(blank, '只有目录'), { recursive: true }); const before = tree(copy).length;
  r = run(blank, stage, '--final'); ok('源是空的（卷名写错时就是这样）：拒，副本一个没删', r.code === 1 && /一个文件都没有/.test(r.out.error) && tree(copy).length === before && before > 12, r.out);
  r = run(join(DIR, '没有的'), stage); ok('源不在：拒', r.code === 1 && /没有这个目录/.test(r.out.error), r.out);
  writeFileSync(join(stage, 'lock'), ''); r = run(src, stage); ok('上一趟还没完：拒，锁留着', r.code === 1 && /还没完/.test(r.out.error) && existsSync(join(stage, 'lock')), r.out); rmSync(join(stage, 'lock'), { force: true });
  const usage = [run(src, stage, '--fina'), run(src, stage, '--final', '--manifest'), spawnSync(process.execPath, ['scripts/volume-copy.mjs', '--from', src], { encoding: 'utf8' })];
  ok('参数写错、写漏、两种一起写：退出码 2，不当成热拷贝跑', usage[0].code === 2 && usage[1].code === 2 && usage[2].status === 2 && usage[0].lines === 0, usage.map((x) => [x.code ?? x.status, x.err ?? x.stderr]));

  const odd = join(DIR, 'odd'); mkdirSync(odd); writeFileSync(join(odd, 'a'), '1'); let made = true;
  try { writeFileSync(Buffer.concat([Buffer.from(join(odd, 'x-')), Buffer.from([0xff, 0xfe])]), '2'); } catch { made = false; }
  if (made) { r = run(odd, join(DIR, 'odd-stage')); ok('名字不是 UTF-8 的文件：热拷贝就说清楚，不等停机那趟才发现', r.code === 1 && /不是 UTF-8/.test(r.out.error), r.out); }
  else console.log('  – 名字不是 UTF-8 的文件：这台机器的文件系统建不出来，没测（CI 上测）');

  console.log('六、副本被人动过');
  await sleep(2300); run(src, stage); writeFileSync(join(copy, 'same-size.txt'), 'CCCC'); rmSync(join(copy, 'new-name.txt')); writeFileSync(join(copy, '多出来的'), 'x');
  r = run(src, stage, '--final'); eq = same(src, copy);
  ok('改过的重拷、少了的补上、多出来的删掉', r.code === 0 && eq.ok && r.out.copied_files === 3 && r.out.removed === 1, { out: r.out, diff: eq.diff });

  console.log('七、大文件只改了几处');
  const MB = 1 << 20, poke = (f, pos, text2) => { const fd = openSync(f, 'r+'); writeSync(fd, text2, pos); closeSync(fd); };
  const big = join(DIR, 'big'), bigStage = join(DIR, 'big-stage'); mkdirSync(big);
  for (const n of ['poked', 'shorter', 'longer', 'locked']) writeFileSync(join(big, n), Buffer.alloc(24 * MB, n));
  chmodSync(join(big, 'locked'), 0o400); await sleep(2300); run(big, bigStage);
  poke(join(big, 'poked'), 5 * MB + 7, '改'); poke(join(big, 'poked'), 24 * MB - 3, '尾'); // 两处，一处在中间，一处是最后三个字节
  truncateSync(join(big, 'shorter'), 3 * MB + 11); appendFileSync(join(big, 'longer'), '多出来的一截');
  chmodSync(join(big, 'locked'), 0o600); poke(join(big, 'locked'), 0, '头'); chmodSync(join(big, 'locked'), 0o400);
  r = run(big, bigStage, '--final'); eq = same(big, join(bigStage, 'data'));
  const wrote2 = Object.fromEntries((r.out?.largest ?? []).map(([rel, , n]) => [rel, n]));
  ok('改几个字节、变短、变长、只读的文件改了内容：副本和源逐字节一样', r.code === 0 && eq.ok, { r, diff: eq.diff });
  ok('只写不一样的块：改两处写 2 块，变短的只写截断处那块，变长的只写尾巴，加起来不到 5 MB', wrote2.poked === 2 * MB && wrote2.shorter <= MB && wrote2.longer < 100 && wrote2.locked === MB && r.out.written_bytes < 5 * MB && r.out.copied_bytes > 70 * MB, [wrote2, r.out]);

  console.log('八、清单什么时候写得出来');
  const lst = join(bigStage, 'manifest.sha256');
  appendFileSync(join(bigStage, 'data/longer'), '!'); r = list(bigStage);
  ok('停机补差之后副本又被动过：拒，点出是哪个，不留清单', r.code === 1 && /又被动过：longer/.test(r.out.error) && !existsSync(lst), r.out);
  run(big, bigStage, '--final'); writeFileSync(join(bigStage, 'data/多的'), 'x'); const extra2 = list(bigStage); rmSync(join(bigStage, 'data/多的'));
  rmSync(join(bigStage, 'data/poked')); const lost = list(bigStage);
  ok('多了一个、少了一个：一样拒', extra2.code === 1 && /多的/.test(extra2.out.error) && lost.code === 1 && /poked/.test(lost.out.error) && !existsSync(lst), [extra2.out, lost.out]);
  run(big, bigStage, '--final'); const twice = [list(bigStage), list(bigStage)];
  ok('重跑停机那趟补齐之后写得出来，再写一次一样', twice.every((x) => x.code === 0) && twice[0].out.manifest_sha256 === twice[1].out.manifest_sha256 && existsSync(lst), twice.map((x) => x.out));
  await sleep(2300); run(big, bigStage, '--final'); list(bigStage); r = run(big, bigStage);
  ok('写清单时算出来的摘要接着用：下一批的热拷贝不用再拷', r.code === 0 && r.out.copied_files === 0, r.out);
  r = list(bigStage); ok('最近一趟是热拷贝：拒，不拿它当停机那趟的', r.code === 1 && /不是成了的停机补差/.test(r.out.error) && !existsSync(lst), r.out);
  poke(join(big, 'poked'), 0, '又'); await sleep(2300); run(big, bigStage, '--final'); r = run(big, bigStage);
  ok('停机那趟之后没写清单就开始下一批：缺摘要的那一个再比一遍', r.code === 0 && r.out.copied_files === 1 && r.out.written_bytes === 0, r.out);
  poke(join(big, 'poked'), 0, '再'); await sleep(2300); run(big, bigStage, '--final'); r = list(bigStage);
  ok('停机那趟一个摘要都不算，都留到写清单时算', r.code === 0 && r.out.hashed_files === 1 && r.out.files === 4 && !/null/.test(readFileSync(lst, 'utf8')), r.out);

  console.log('九、停机前占住大库的 checkpoint');
  const HOLD = ['--disable-warning=ExperimentalWarning', 'scripts/hold-checkpoint.mjs'];
  /** 起辅助进程，等它说出那一行（没说出来的 said 是空的，留给断言去红） */
  const hold = async (...args) => {
    const p = spawn(process.execPath, [...HOLD, ...args]), h = { p, line: '', over: new Promise((r2) => p.on('close', (code) => r2(code))) };
    p.stdout.on('data', (d) => { h.line += d; }); p.stderr.resume();
    for (let i = 0; i < 200 && !h.line.includes('\n') && p.exitCode === null; i++) await sleep(25);
    try { h.said = JSON.parse(h.line); } catch { h.said = {}; }
    return h;
  };
  // 演服务：库先长到 8 MB 多，之后一直小笔地写；收到 SIGTERM 就关库退出，报写了几行、关库花了几毫秒
  const serve = `const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec('PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;CREATE TABLE t(id INTEGER PRIMARY KEY,k TEXT,v TEXT);CREATE INDEX i ON t(k)');const w=db.prepare('INSERT INTO t(k,v) VALUES(?,?)');let n=0;const put=(c)=>{for(let i=0;i<c;i++){w.run(String(Math.random()),'x'.repeat(900));n++}};db.exec('BEGIN');put(8000);db.exec('COMMIT');db.exec('PRAGMA wal_checkpoint(TRUNCATE)');const go=setInterval(()=>put(10),5);process.on('SIGTERM',()=>{clearInterval(go);const t=performance.now();db.close();process.stdout.write(JSON.stringify({n,close:performance.now()-t}))});console.error('在写')`;
  const release = async (withHold) => {
    const vol = join(DIR, `vol-${withHold}`), st = join(DIR, `vol-stage-${withHold}`), db = join(vol, '台库/main.db'); mkdirSync(join(vol, '台库'), { recursive: true });
    const svc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', serve, db], { stdio: ['ignore', 'pipe', 'pipe'] });
    let said = ''; svc.stdout.on('data', (d) => { said += d; }); await new Promise((r2) => svc.stderr.once('data', r2));
    const first = run(vol, st), h = withHold ? await hold('--data', vol, '--min-mb', '4', '--seconds', '60') : null;
    await sleep(2300); // 主文件要沉两秒，热拷贝才肯记它
    const second = run(vol, st), size = statSync(db).size; await sleep(1500); // 这一秒半里写的，够触发好几次自动 checkpoint
    const moved = statSync(db).size !== size, over = new Promise((r2) => svc.on('close', r2)); svc.kill('SIGTERM'); await over;
    const lived = h?.p.exitCode === null; if (h) { h.p.kill('SIGKILL'); await h.over; } // 容器停了，里面 exec 起来的进程就是这样没的
    const last = run(vol, st, '--final'), alike = same(vol, join(st, 'data')); let count = -1, sound = '';
    try { const c = new DatabaseSync(join(st, 'data/台库/main.db')); count = c.prepare('SELECT count(*) n FROM t').get().n; sound = c.prepare('PRAGMA integrity_check').get().integrity_check; c.close(); } catch (e) { sound = e.message; }
    return { first, second, last, moved, alike, count, sound, lived, svc: JSON.parse(said || '{}'), held: h?.said, main: (last.out?.largest ?? []).find(([rel]) => rel === '台库/main.db') };
  };
  const [bare, kept] = await Promise.all([release(false), release(true)]);
  ok('不占的时候：停机补差要把主文件整个再比一遍（下一条不是碰巧）', bare.last.code === 0 && bare.moved && bare.main?.[1] > 8 * MB && bare.count === bare.svc.n, { last: bare.last.out, moved: bare.moved, count: bare.count, svc: bare.svc });
  ok('占住以后：主文件不再变，补差只拷 -wal 这些小的', kept.last.code === 0 && !kept.moved && !kept.main && kept.last.out.copied_files > 0 && kept.lived && kept.held.ok && kept.held.held[0][0] === '台库/main.db', { last: kept.last.out, moved: kept.moved, held: kept.held, lived: kept.lived });
  ok('占住以后拷出来的副本：和源逐字节一样，打得开、完整，最后几笔也在', kept.alike.ok && kept.sound === 'ok' && kept.count === kept.svc.n && kept.count > 8000, { diff: kept.alike.diff, sound: kept.sound, count: kept.count, svc: kept.svc });
  ok('占着不拖慢服务退出：关库不等它', kept.svc.close < 1000, kept.svc);

  const lone = join(DIR, '带 空格#和?号'); mkdirSync(join(lone, '锁着的'), { recursive: true }); chmodSync(join(lone, '锁着的'), 0o000); const own = new DatabaseSync(join(lone, 'main.db')); own.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE t(v TEXT); INSERT INTO t VALUES('甲')");
  writeFileSync(join(lone, 'not-a-db'), Buffer.alloc(100)); writeFileSync(join(lone, 'not-a-db-wal'), ''); { const idle = new DatabaseSync(join(lone, 'idle.db')); idle.exec('CREATE TABLE t(v)'); idle.close(); }
  const timed = await hold('--data', lone, '--min-mb', '0', '--seconds', '1.5'), since = performance.now();
  const main0 = readFileSync(join(lone, 'main.db')); own.exec("INSERT INTO t VALUES('乙')"); const during = own.prepare('PRAGMA wal_checkpoint(PASSIVE)').get(), untouched = readFileSync(join(lone, 'main.db')).equals(main0), rc = await timed.over, took = performance.now() - since, after = own.prepare('PRAGMA wal_checkpoint(PASSIVE)').get(); own.close();
  chmodSync(join(lone, '锁着的'), 0o700);
  ok('只占正开着的库：不是库的、没人开着的都不碰，进不去的目录跳过', timed.said.held?.map((x) => x[0]).join() === 'main.db' && timed.said.missed.length === 0 && !existsSync(join(lone, 'idle.db-wal')), timed.said);
  ok('占着的时候别人来 checkpoint，主文件一个字节都不动；到点自己放开，服务照常 checkpoint', untouched && during.checkpointed < during.log && rc === 0 && took < 5000 && after.checkpointed === after.log && after.log > 0, { untouched, during, rc, took, after });
  const small = join(DIR, 'small'); mkdirSync(small); const tiny = new DatabaseSync(join(small, 'main.db')); tiny.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(v)");
  const tries = [['--data', small], [], ['--data', small, '--seconds', '0'], ['--data', join(DIR, '没有的')]].map((args) => spawnSync(process.execPath, [...HOLD, ...args], { encoding: 'utf8', timeout: 20000 })); tiny.close();
  ok('只有不够大的库，一个都没占住：退出 1，不空等；参数不对、目录不在：退出 2', tries.map((x) => x.status).join() === '1,2,2,2' && /"ok":false/.test(tries[0].stdout), tries.map((x) => [x.status, x.stdout]));
} finally { rmSync(DIR, { recursive: true, force: true }); }
console.log(`volume-copy-test: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
