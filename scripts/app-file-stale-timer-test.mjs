#!/usr/bin/env node
/**
 * 台文件久未使用的每日任务：定时器那一段真实跑一遍（#1587 第 2 片）。
 *
 * app-file-stale-mark-test 直接调 run()，验的是规则；定时器那一段（起来一会儿后跑第一次、出错不冒出去、之后接着排、
 * 随插件卸载停掉）从来没有测试走到——服务起来 1 分钟后才第一次跑，测试都活不到那时候。
 * 第 2 片就因此在那一行留了一个 run().catch(...)：run 是同步的，没有 .catch，运行到即 TypeError，
 * 在定时器回调里是未捕获异常，会让进程退出；而类型检查在 Windows 上读数是 0，直到 Linux 的门禁才报出来。
 *
 * 这里真的把插件装进 Cordis 上下文，用真实的 setTimeout，只是经子类覆盖 cadence() 把节奏调小（服务留的注入点），
 * 定时器那一段的代码一字不改。断言：
 *   1. 装上后过一会儿真的跑了一轮：库里该标的标上了，没有报错；
 *   2. run() 抛错时：进程不退出、错误被记到 console.error、之后的轮次照样排上；
 *   3. 不再抛错后的下一轮真的又跑了（标记被重新写上）；
 *   4. 卸载插件：定时器被清掉，不再触发；
 *   5. 节奏的缺省值没被改动（起来 1 分钟后一次、之后每天一次）；阈值不是正整数时拒绝启动并点名变量。
 *
 * 每条断言都以「定时器真的跑过」为前提，跑不到就红，不会空过。
 * 隔离库，不访问任何外部系统。
 *   node scripts/app-file-stale-timer-test.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const TMP = join(ROOT, 'tmp', `app-file-stale-timer-${process.pid}`);
mkdirSync(TMP, { recursive: true });
let pass = 0, fail = 0;
const check = (ok, label, detail) => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 500)}）`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const saved = process.env.DATA_DIR;
let origError = console.error;
const origLog = console.log;
process.env.DATA_DIR = TMP; // db.ts 不设 DATA_DIR 会落到仓库的 server/data：先钉住
if (!process.env.DATA_DIR.includes('app-file-stale-timer')) throw new Error('DATA_DIR 没指到隔离目录，拒绝加载 db.ts');

try {
  // 从 server/ 解析 cordis：拿到的才是 server 自己用的那一份（照 scripts/http-service-test.mjs）
  const require = createRequire(join(ROOT, 'server', 'package.json'));
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const { AppFileStaleService, Config } = await import('../server/src/services/app-file-stale.ts');
  const { db } = await import('../server/src/db.ts');

  // --- 5a. 节奏的缺省值没被改动 ---
  const def = Config.read({});
  check(def.staleDays === 90 && Object.keys(def).join() === 'staleDays', '配置只有一项：90 天（节奏不是配置）', def);
  // 缺省节奏从真实实例上读（下面第 4 步卸载后另装一个不调小节奏的来看）

  // 规则本身在 app-file-stale-mark-test 里验；这里只要数据「到点该标」：把起算日往回拨 400 天（定时器用真实时间，
  // 而新建库里迁移刚写下的起算日是今天——不拨的话文件从今天算才 0 天，按规则就不该标）。上传时间早于起算日。
  db.prepare("UPDATE settings SET value = ? WHERE key = 'app_files_stale_since_epoch'").run(new Date(Date.now() - 400 * 86_400_000).toISOString());
  const insert = db.prepare("INSERT INTO app_files (app_slug, original_name, storage_path, created_at) VALUES ('syn-timer', 'f.bin', 'uploads/x', '2020-01-01 00:00:00')");
  const ids = [Number(insert.run().lastInsertRowid), Number(insert.run().lastInsertRowid)];
  const sinceOf = () => db.prepare('SELECT stale_since FROM app_files WHERE id IN (?, ?) ORDER BY id').all(...ids).map((r) => r.stale_since);
  const marked = () => { const s = sinceOf(); return s.length === 2 && s.every((x) => typeof x === 'string' && x !== '' && !Number.isNaN(Date.parse(x))); };
  const unmark = () => db.prepare("UPDATE app_files SET stale_since = '' WHERE id IN (?, ?)").run(...ids);

  // 接住 console.error：不让输出弄脏测试日志，也要断言「出错被记下来了」
  const errors = [];
  const results = [];
  console.error = (...a) => { errors.push(a.map(String).join(' ')); };
  console.log = (...a) => {
    if (typeof a[0] === 'string' && a[0].startsWith('{"source":"app-file-stale"')) results.push(JSON.parse(a[0]));
    else origLog(...a);
  };

  /** 一个节奏很快的子类：定时器那一段的代码不改，只把两个延迟调小。
   *  failNext > 0 时接下来的 run 抛错（模拟标记时出错）；calls 记下真实被调用的次数 */
  let failNext = 0, calls = 0;
  class Fast extends AppFileStaleService {
    cadence() { return { firstMs: 20, everyMs: 25 }; }
    run(...a) { calls++; if (failNext > 0) { failNext--; throw new Error('合成故障：标记时出错'); } return super.run(...a); }
  }

  // --- 1. 装上，过一会儿真的跑了一轮 ---
  const ctx = new Context();
  const fiber = await ctx.plugin(Fast, Config.read({}));
  check(!!fiber, '插件装进上下文');
  await sleep(120);
  check(calls >= 1, `过一会儿定时器回调真的跑了（${calls} 次）`);
  check(marked(), '这一轮真的标了：两份文件都标上了', sinceOf());
  check(errors.length === 0, '正常一轮没有报错', errors);
  check(results.some((r) => r.marked === 2 && r.uncovered_sources.length === 3 && r.skipped_reason === null), '每日任务输出打标结果和未覆盖来源', results);
  const reportsDir = join(TMP, 'reports', 'app-file-stale');
  const reports = readdirSync(reportsDir).filter((name) => name.endsWith('.json'));
  check(reports.length === 1 && JSON.parse(readFileSync(join(reportsDir, reports[0]), 'utf8')).count === 2, '定时任务实际生成一份周清单');

  // --- 2. run() 抛错：进程不退、错误被记下、之后的轮次照样排上 ---
  unmark();
  const callsBefore = calls;
  failNext = 1;
  await sleep(70); // 比一个节奏长：失败的那轮之后，至少还有一轮
  const failedCalls = calls - callsBefore;
  check(failedCalls >= 2, `抛错的那一轮之后，又跑了（共 ${failedCalls} 轮）`);
  check(errors.length === 1 && errors[0].includes('合成故障'), '错误被 console.error 记下一条、带着原因（没有冒出定时器回调）', errors);
  check(true, '抛错之后进程还活着（能走到这一行）');
  // --- 3. 之后的轮次真的把标记补上 ---
  check(marked(), '出错之后的下一轮照样跑了：标记重新写上', sinceOf());

  // --- 4. 卸载插件：定时器清掉，不再触发 ---
  await fiber.dispose();
  unmark();
  const callsAtDispose = calls;
  await sleep(100);
  check(calls === callsAtDispose, `卸载后定时器不再触发（卸载后又调了 ${calls - callsAtDispose} 次，必须是 0）`);
  check(sinceOf().every((s) => s === ''), '卸载后标记没再被写', sinceOf());
  console.error = origError;

  // --- 5b. 不调小节奏的本类：缺省是起来 1 分钟后一次、之后每天一次（从真实实例上读），装得上、且这段时间里一次都没跑 ---
  {
    const ctx2 = new Context();
    const baseCalls0 = calls;
    const f2 = await ctx2.plugin(AppFileStaleService, Config.read({}));
    const inst = ctx2.get('appFileStale');
    check(!!f2 && !!inst, '本类（不调小节奏）装进上下文');
    const cad = inst?.cadence?.();
    check(cad?.firstMs === 60_000 && cad?.everyMs === 86_400_000, '节奏缺省：起来 1 分钟后一次、之后每天一次', cad);
    unmark();
    await sleep(120);
    // 本类的 run 不经 Fast，calls 不会因它增加，所以只看效果：120 毫秒里标记必须还是空的——60 秒的延迟若是假的，早被标上了
    check(sinceOf().every((s) => s === ''), '这段时间里本类一次都没跑（60 秒的首延迟是真的）', sinceOf());
    await f2.dispose();
  }

  // --- 5c. 阈值不是正整数：拒绝装插件并点名变量（Cordis 把传入的配置当环境变量表读） ---
  const tried = await new Context().plugin(Fast, { WM_APP_FILES_STALE_DAYS: '0' }).then((f) => ({ started: !!f }), (e) => ({ rejected: String(e?.message ?? e) }));
  check('rejected' in tried && /WM_APP_FILES_STALE_DAYS/.test(tried.rejected ?? ''), "阈值填 '0'：拒绝装插件并点名 WM_APP_FILES_STALE_DAYS", tried);
  const tried2 = await new Context().plugin(Fast, { WM_APP_FILES_STALE_DAYS: '30' }).then(async (f) => { await f.dispose(); return { started: !!f }; }, (e) => ({ rejected: String(e?.message ?? e) }));
  check('started' in tried2, "阈值填 '30'：装得上", tried2);
} catch (e) {
  check(false, '这一节跑完', (e && e.stack) || String(e));
} finally {
  console.error = origError;
  console.log = origLog;
  for (let i = 0; i < 5; i++) { try { rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); break; } catch { await sleep(200); } }
  if (saved === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = saved;
}

console.log(`\napp-file-stale-timer: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
