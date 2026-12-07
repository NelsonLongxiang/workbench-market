/**
 * #941 分片 0（锁 ygl verify 契约，设计 docs/task-goal-verify-design.md §七.1 / §七.6）：
 * 在隔离临时 YGL_HOME 中跑真实 ygl-trees CLI 链路：
 *   submit → prepare(--draft / --draft --run / 非 ready / 冻结) → trace(--spec-version) → run / report → archive verify
 * 锁定每步退出码（rc）、JSON 形状、四态 overall 折叠顺序（FAIL > NEEDS-MATERIAL > ERROR > PASS）
 * 与归档校验（archive_verified 正反例）。纯增量脚本，不改产品代码、不读业务数据、不碰 ~/.ygl-trees。
 *
 * 分片 0b（后续「只存证据的机器预检」依赖的事实）：
 *   · file 型 + --submission 的四种结果；
 *   · agent / command 型：prepare 不收进 spec（和别的条款一起交时静默剔除，run 照样可以 PASS，
 *     只有 prepare 回执与 trace 的 rejected 里看得到，export 里没有）；带这两型的便携件经 import 进来后 run 判 ERROR；
 *   · export 不认 --spec-version；只含 file 型的 spec，run 仍要 --db。
 *
 * 入口解析：优先 WM_YGL_CLI（绝对路径，经当前 node 执行，与 server/src/ygl-cli.ts 同口径）；
 * 否则直接调用 PATH 上的 ygl-trees。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TMP_BASE = join(ROOT, 'tmp');
mkdirSync(TMP_BASE, { recursive: true });
const WORK = mkdtempSync(join(TMP_BASE, 'ygl-verify-contract-'));
const HOME = join(WORK, 'ygl-home');

let pass = 0, fail = 0;
function check(cond, name, detail) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name}${detail !== undefined ? ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); }
}

const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

const CLI_OVERRIDE = (process.env.WM_YGL_CLI || '').trim();
if (CLI_OVERRIDE && !isAbsolute(CLI_OVERRIDE)) {
  console.error('WM_YGL_CLI 必须是绝对路径');
  process.exit(2);
}

/** 最小环境白名单（对齐设计 §七.5 与 work-item-material.ts：显式置空 YGL_VERIFY_ALLOW_CMD，隔离 YGL_HOME） */
function minimalEnv(extra = {}) {
  const out = {};
  for (const k of ['PATH', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP']) {
    if (process.env[k] !== undefined) out[k] = process.env[k];
  }
  return { ...out, YGL_HOME: HOME, YGL_VERIFY_ALLOW_CMD: '', ...extra };
}

function runYgl(args, { stdin, extraEnv } = {}) {
  const cmd = CLI_OVERRIDE ? process.execPath : 'ygl-trees';
  const argv = CLI_OVERRIDE ? [CLI_OVERRIDE, ...args] : [...args];
  try {
    const stdout = execFileSync(cmd, argv, {
      env: minimalEnv(extraEnv),
      input: stdin,
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let json = null;
    try { json = JSON.parse(stdout); } catch { /* 非 JSON（如 --version） */ }
    return { rc: 0, stdout: stdout.trim(), json, stderr: '' };
  } catch (e) {
    const stdout = String(e.stdout ?? '').trim();
    const stderr = String(e.stderr ?? '').trim();
    let json = null;
    try { json = JSON.parse(stdout); } catch { /* 非 JSON */ }
    return { rc: typeof e.status === 'number' ? e.status : -1, stdout, json, stderr };
  }
}

const keysOf = (obj) => (obj && typeof obj === 'object' && !Array.isArray(obj) ? Object.keys(obj).sort() : []);

const reviewFor = (clause, locator, reason) => ({
  source_clause: clause,
  findings: [
    { question: 'faithful', verdict: 'ok', reason: '逐字摘录', anchor: { quote: clause, locator } },
    { question: 'decidable', verdict: 'ok', reason: '可判定检查器' },
    { question: 'not-vacuous', verdict: 'ok', reason },
  ],
});

/** 便携件里把指定判据换成另一型检查器，清单与总摘要照格式重算（ygl 的 import 只核身份与摘要，不核检查器型别） */
function retype(bundlePath, outPath, checkers) {
  const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
  const spec = JSON.parse(Buffer.from(bundle.payload['spec.json'], 'base64').toString('utf8'));
  for (const [i, checker] of Object.entries(checkers)) spec.vu[Number(i)].checker = checker;
  const bytes = Buffer.from(JSON.stringify(spec, null, 2) + '\n', 'utf8');
  bundle.payload['spec.json'] = bytes.toString('base64');
  const entry = bundle.entries.find((e) => e.path === 'spec.json');
  entry.size = bytes.length;
  entry.sha256 = createHash('sha256').update(bytes).digest('hex');
  const canonical = [...bundle.entries].sort((a, b) => a.path.localeCompare(b.path))
    .map((e) => Object.fromEntries(Object.keys(e).sort().map((k) => [k, e[k]])));
  bundle.digest = sha256(JSON.stringify(canonical));
  writeFileSync(outPath, JSON.stringify(bundle, null, 2) + '\n');
}

/** 构造一份含指定检查器列表的材料、候选与盲审，完成 submit → prepare 并返回 { materialId, specId, specVersion, prepare } */
function prepareSpec(tag, items, dbPath, { draft = false, runDraft = false, reviewsOverride, attach = [] } = {}) {
  const matText = items.map((x) => x.clause).join('\n');
  const sub = runYgl(['verify', 'submit', '--title', `合成目标 ${tag}`, '--text', '-', ...attach.flatMap((f) => ['--attach', f]), '--json'], { stdin: matText });
  const candPath = join(WORK, `cand-${tag}.json`);
  const revPath = join(WORK, `rev-${tag}.json`);
  writeFileSync(candPath, JSON.stringify(items.map((x) => ({
    source_clause: x.clause,
    anchor: { quote: x.clause, locator: x.locator },
    checker: x.checker,
  }))));
  const reviews = reviewsOverride ?? { reviews: items.map((x) => reviewFor(x.clause, x.locator, x.notVacuousReason)) };
  writeFileSync(revPath, JSON.stringify(reviews));
  const args = [
    'verify', 'prepare', sub.json?.material_id ?? 'mat_missing',
    '--candidates', candPath, '--reviews', revPath,
    '--db', dbPath, '--as-of', '2026-12-07T00:00:00Z',
    ...(draft ? ['--draft'] : []),
    ...(runDraft ? ['--run'] : []),
    '--json',
  ];
  const prep = runYgl(args);
  return { matText, sub, prep };
}

/** 市场镜像钉的版本（只用来提示读数是在哪个版本上取的） */
const PINNED = JSON.parse(readFileSync(join(ROOT, 'deploy', 'ygl-trees', 'package.json'), 'utf8')).dependencies?.['ygl-trees'] ?? null;

const observed = {
  ygl_version: null,
  pinned_version: PINNED,
  steps: {},
  folding_matrix: [],
  archive_verified: {},
};

try {
  const ver = runYgl(['--version']);
  observed.ygl_version = ver.stdout;
  check(ver.rc === 0 && /^\d+\.\d+\.\d+/.test(ver.stdout), '（准备）ygl-trees CLI 可执行并输出语义版本', { rc: ver.rc, stdout: ver.stdout, stderr: ver.stderr });

  if (ver.stdout !== PINNED) console.log(`  （注意）本次跑的是 ${ver.stdout}，市场镜像钉的是 ${PINNED}：结论只对跑到的版本成立`);

  const init = runYgl(['db', 'init', '--json']);
  check(init.rc === 0 && init.json?.created === true, '（准备）临时 YGL_HOME 初始化成功', { rc: init.rc, json: init.json, stderr: init.stderr });

  // 合成 SQLite 快照：
  // - prepareDb 含 records(2 行)、empty_records(0 行) 与 drift_records(1 行，供 prepare 冻结后在 runDb 中缺失以触发真实运行期 ERROR)
  // - snapDb 含 records(2 行) 与 empty_records(0 行)，不含 drift_records
  const prepareDb = join(WORK, 'prepare-snapshot.sqlite');
  const pdb = new DatabaseSync(prepareDb);
  pdb.exec(`
    CREATE TABLE records (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL, status TEXT NOT NULL);
    INSERT INTO records VALUES (1, 100, 'ok'), (2, 200, 'ok');
    CREATE TABLE empty_records (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL);
    CREATE TABLE drift_records (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL);
    INSERT INTO drift_records VALUES (1, 50);
  `);
  pdb.close();
  const snapDb = join(WORK, 'snapshot.sqlite');
  const db = new DatabaseSync(snapDb);
  db.exec(`
    CREATE TABLE records (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL, status TEXT NOT NULL);
    INSERT INTO records VALUES (1, 100, 'ok'), (2, 200, 'ok');
    CREATE TABLE empty_records (id INTEGER PRIMARY KEY, amount INTEGER NOT NULL);
  `);
  db.close();

  console.log('一、verify submit（stdin、sha256、幂等重交、用法错误）');
  const goalPayload = JSON.stringify({
    item_id: 'wi_synth_941_01',
    intent: 'C1 合成记录表至少有一条已入账记录。',
    deliverable: '包含 records 表的合成快照',
  });
  const sub1 = runYgl(['verify', 'submit', '--title', '事项 wi_synth_941_01', '--text', '-', '--json'], { stdin: goalPayload });
  const sub2 = runYgl(['verify', 'submit', '--title', '事项 wi_synth_941_01', '--text', '-', '--json'], { stdin: goalPayload });
  const subBad = runYgl(['verify', 'submit', '--text', '-', '--json'], { stdin: goalPayload });
  observed.steps.submit = { rc: sub1.rc, keys: keysOf(sub1.json), bad_rc: subBad.rc };
  check(sub1.rc === 0 && /^mat_[a-f0-9]{12}$/.test(String(sub1.json?.material_id ?? '')) && sub1.json?.text_sha256 === sha256(goalPayload),
    'submit 正例：rc=0，返回 mat_<12hex> 且 text_sha256 与 UTF-8 stdin 精确一致', sub1);
  check(sub2.rc === 0 && sub2.json?.material_id === sub1.json?.material_id && sub2.json?.text_sha256 === sub1.json?.text_sha256,
    'submit 幂等重交：同正文返回同一 material_id 与 text_sha256', { first: sub1.json, second: sub2.json });
  check(subBad.rc !== 0, 'submit 缺 --title：非零退出码', { rc: subBad.rc, stderr: subBad.stderr });

  console.log('二、verify prepare（--draft / --draft --run / 非 ready rc=1 / 正式冻结）');
  const passItem = {
    clause: 'C1 合成记录表至少有 1 条记录。',
    locator: 'material.md#C1',
    checker: { type: 'count', predicate: { from: 'records', select: ['id'] }, op: '>=', value: 1 },
    notVacuousReason: '空表 0 < 1 必判 FAIL',
  };
  const draftOnly = prepareSpec('draft-only', [passItem], snapDb, { draft: true });
  const listAfterDraft = runYgl(['verify', 'list', '--json']);
  observed.steps.prepare_draft = { rc: draftOnly.prep.rc, keys: keysOf(draftOnly.prep.json) };
  check(draftOnly.prep.rc === 0 && draftOnly.prep.json?.draft === true && draftOnly.prep.json?.verdict === 'ready' && draftOnly.prep.json?.record === null,
    'prepare --draft：rc=0、draft=true、verdict=ready、record=null', draftOnly.prep);
  const dirCount = (p) => (existsSync(p) ? readdirSync(p).length : 0);
  check(listAfterDraft.rc === 0 && Array.isArray(listAfterDraft.json) && listAfterDraft.json.length === 0 && dirCount(join(HOME, 'verify', 'specs')) === 0,
    'prepare --draft 不向工作区冻结 spec 版本（verify list=[] 且 specs 目录下 0 项）', { list: listAfterDraft.json, specs: dirCount(join(HOME, 'verify', 'specs')) });

  const draftAndRun = prepareSpec('draft-run', [passItem], snapDb, { draft: true, runDraft: true });
  const listAfterDraftRun = runYgl(['verify', 'list', '--json']);
  observed.steps.prepare_draft_run = { rc: draftAndRun.prep.rc, report_keys: keysOf(draftAndRun.prep.json?.run?.report) };
  check(draftAndRun.prep.rc === 0 && draftAndRun.prep.json?.draft === true && draftAndRun.prep.json?.run?.report?.draft === true && draftAndRun.prep.json?.run?.report?.overall === 'PASS',
    'prepare --draft --run：rc=0，返回 draft=true 报告且 overall=PASS', { rc: draftAndRun.prep.rc, overall: draftAndRun.prep.json?.run?.report?.overall, draft: draftAndRun.prep.json?.run?.report?.draft });
  check(listAfterDraftRun.rc === 0 && Array.isArray(listAfterDraftRun.json) && listAfterDraftRun.json.length === 0 && dirCount(join(HOME, 'verify', 'specs')) === 0 && dirCount(join(HOME, 'verify', 'reports')) === 0,
    'prepare --draft --run 工作区零落盘（verify list=[] 且 specs/reports 均 0 项）', { list: listAfterDraftRun.json, specs: dirCount(join(HOME, 'verify', 'specs')), reports: dirCount(join(HOME, 'verify', 'reports')) });

  const rejectedPrep = prepareSpec('non-ready', [passItem], snapDb, {
    reviewsOverride: {
      reviews: [{
        source_clause: passItem.clause,
        findings: [
          { question: 'faithful', verdict: 'reject', reason: '合成反例：盲审驳回', anchor: { quote: passItem.clause, locator: passItem.locator } },
          { question: 'decidable', verdict: 'ok', reason: '可判定' },
          { question: 'not-vacuous', verdict: 'ok', reason: '非空判据' },
        ],
      }],
    },
  });
  observed.steps.prepare_non_ready = { rc: rejectedPrep.prep.rc, verdict: rejectedPrep.prep.json?.verdict };
  check(rejectedPrep.prep.rc === 1 && rejectedPrep.prep.json?.verdict !== 'ready',
    'prepare 非 ready（盲审 reject）：rc=1 且 verdict 不为 ready', { rc: rejectedPrep.prep.rc, verdict: rejectedPrep.prep.json?.verdict });

  const frozenPass = prepareSpec('pass-v1', [passItem], snapDb);
  observed.steps.prepare_freeze = { rc: frozenPass.prep.rc, keys: keysOf(frozenPass.prep.json) };
  const passSpecId = frozenPass.prep.json?.spec_id;
  check(frozenPass.prep.rc === 0 && frozenPass.prep.json?.verdict === 'ready' && typeof passSpecId === 'string' && frozenPass.prep.json?.spec_version === 1 && typeof frozenPass.prep.json?.record === 'string',
    'prepare 正式冻结：rc=0、verdict=ready、spec_version=1、落盘 prepare.json', frozenPass.prep.json);

  console.log('三、verify trace（指定版本绑定 material_id 与错版本/不存在拒收）');
  const trOk = runYgl(['verify', 'trace', passSpecId, '--spec-version', '1', '--json']);
  const trBadVer = runYgl(['verify', 'trace', passSpecId, '--spec-version', '99', '--json']);
  const trMissing = runYgl(['verify', 'trace', 'spec_000000000000', '--spec-version', '1', '--json']);
  observed.steps.trace = { rc: trOk.rc, keys: keysOf(trOk.json), bad_ver_rc: trBadVer.rc, missing_rc: trMissing.rc };
  check(trOk.rc === 0 && trOk.json?.material_id === frozenPass.sub.json?.material_id && trOk.json?.spec_id === passSpecId && trOk.json?.spec_version === 1 && Array.isArray(trOk.json?.units) && trOk.json.units.length === 1,
    'trace 指定版本：rc=0，material_id 与 submit 精确绑定、spec_version=1、units=1', trOk.json);
  check(trBadVer.rc !== 0 && trMissing.rc !== 0,
    'trace 错版本或不存在 spec：非零退出码（不静默回落最新）', { badVer: trBadVer.rc, missing: trMissing.rc });

  console.log('四、verify run / report 与 overall 折叠顺序（FAIL > NEEDS-MATERIAL > ERROR > PASS）');
  const runPass = runYgl(['verify', 'run', passSpecId, '--db', snapDb, '--json']);
  const repPass = runYgl(['verify', 'report', runPass.json?.run_id ?? '', '--json']);
  const repMissing = runYgl(['verify', 'report', 'run_0000000000000000', '--json']);
  observed.steps.run = { rc: runPass.rc, keys: keysOf(runPass.json), archive_keys: keysOf(runPass.json?.archive) };
  observed.steps.report = { rc: repPass.rc, keys: keysOf(repPass.json), contract_version: repPass.json?.contract_version, missing_rc: repMissing.rc };
  check(runPass.rc === 0 && runPass.json?.overall === 'PASS' && runPass.json?.spec_id === passSpecId && runPass.json?.spec_version === 1 && typeof runPass.json?.run_id === 'string' && typeof runPass.json?.archive?.path === 'string',
    'run PASS：rc=0、overall=PASS、spec_version=1、产出默认归档', runPass.json);
  check(repPass.rc === 0 && repPass.json?.run_id === runPass.json?.run_id && repPass.json?.spec_id === passSpecId && repPass.json?.overall === 'PASS' && repPass.json?.verifier?.spec_version === 1 && typeof repPass.json?.payload_sha256 === 'string',
    'report 与 run 一致：run_id/spec_id/spec_version/overall/payload_sha256 齐备', { rc: repPass.rc, overall: repPass.json?.overall, contract: repPass.json?.contract_version });
  check(repMissing.rc !== 0, 'report 不存在 run_id：非零退出码', { rc: repMissing.rc });

  // 四类单叶检查器（用于单独验证与全组合折叠顺序）：
  const itemPass = {
    clause: 'P1 记录表至少有 1 条记录。',
    locator: 'material.md#P1',
    checker: { type: 'count', predicate: { from: 'records', select: ['id'] }, op: '>=', value: 1 },
    notVacuousReason: '空表 0 < 1 必判 FAIL',
  };
  const itemFail = {
    clause: 'F1 记录表至少有 100 条记录。',
    locator: 'material.md#F1',
    checker: { type: 'count', predicate: { from: 'records', select: ['id'] }, op: '>=', value: 100 },
    notVacuousReason: '2 < 100 必判 FAIL',
  };
  const itemNeeds = {
    clause: 'N1 空记录表不得存在负金额行。',
    locator: 'material.md#N1',
    checker: {
      type: 'sql',
      predicate: { from: 'empty_records', select: ['id', 'amount'], where: { col: 'amount', op: '<', value: 0 } },
      fail_when: 'rows>0',
    },
    notVacuousReason: '存在负金额行即 FAIL；空表无输入判 NEEDS-MATERIAL',
  };
  const itemError = {
    clause: 'E1 运行期快照缺少预期表 drift_records 时记录为 ERROR。',
    locator: 'material.md#E1',
    checker: { type: 'count', predicate: { from: 'drift_records', select: ['id'] }, op: '>=', value: 1 },
    notVacuousReason: 'prepare 期针对含 drift_records 快照通过，run 期缺表报 SQLite ERROR（绝不落 PASS）',
  };

  // 单叶 FAIL 显式锁「rc=0 不等于 PASS」
  const frozenFail = prepareSpec('single-fail', [itemFail], prepareDb);
  const runFail = runYgl(['verify', 'run', frozenFail.prep.json?.spec_id, '--db', snapDb, '--no-archive', '--json']);
  check(frozenFail.prep.rc === 0 && runFail.rc === 0 && runFail.json?.overall === 'FAIL' && runFail.json?.summary?.fail === 1,
    'run FAIL：rc=0 但 overall=FAIL（锁契约：退出码 0 绝不代表 PASS）', { prepRc: frozenFail.prep.rc, runRc: runFail.rc, overall: runFail.json?.overall, summary: runFail.json?.summary });

  // 折叠顺序全矩阵：FAIL > NEEDS-MATERIAL > ERROR > PASS
  const combos = [
    { tag: 'fold-pass-only', items: [itemPass], expect: 'PASS', summary: { pass: 1, fail: 0, needs_material: 0, error: 0 } },
    { tag: 'fold-error-over-pass', items: [itemPass, itemError], expect: 'ERROR', summary: { pass: 1, fail: 0, needs_material: 0, error: 1 } },
    { tag: 'fold-needs-over-error-pass', items: [itemPass, itemError, itemNeeds], expect: 'NEEDS-MATERIAL', summary: { pass: 1, fail: 0, needs_material: 1, error: 1 } },
    { tag: 'fold-fail-over-all', items: [itemPass, itemError, itemNeeds, itemFail], expect: 'FAIL', summary: { pass: 1, fail: 1, needs_material: 1, error: 1 } },
  ];
  for (const c of combos) {
    const p = prepareSpec(c.tag, c.items, prepareDb);
    const r = runYgl(['verify', 'run', p.prep.json?.spec_id, '--db', snapDb, '--no-archive', '--json']);
    observed.folding_matrix.push({ tag: c.tag, rc: r.rc, overall: r.json?.overall, summary: r.json?.summary, expect: c.expect });
    check(p.prep.rc === 0 && p.prep.json?.rejected === 0 && r.rc === 0 && r.json?.overall === c.expect && JSON.stringify(r.json?.summary) === JSON.stringify(c.summary),
      `overall 折叠 ${c.tag}：rc=0、overall=${c.expect}、summary=${JSON.stringify(c.summary)}`,
      { prepRc: p.prep.rc, rejected: p.prep.json?.rejected, rejectedDetail: p.prep.json?.rejected_detail, runRc: r.rc, got: r.json?.overall, summary: r.json?.summary });
  }

  console.log('五、verify archive verify（archive_verified 正例、篡改包与缺失包反例）');
  const zipPath = runPass.json?.archive?.path;
  const avOk = runYgl(['verify', 'archive', 'verify', zipPath, '--json']);
  const archiveVerifiedOk = avOk.rc === 0
    && avOk.json?.ok === true
    && Array.isArray(avOk.json?.problems) && avOk.json.problems.length === 0
    && avOk.json?.archive_id === runPass.json?.archive?.archive_id
    && avOk.json?.archive_sha256 === runPass.json?.archive?.archive_sha256;
  observed.archive_verified.valid = { rc: avOk.rc, ok: avOk.json?.ok, items: avOk.json?.items, problems: avOk.json?.problems?.length, archive_verified: archiveVerifiedOk, keys: keysOf(avOk.json) };
  check(archiveVerifiedOk && Number.isSafeInteger(avOk.json?.items) && avOk.json.items > 0,
    'archive verify 正包：rc=0、ok=true、problems=[]、archive_id 与 archive_sha256 与 run 回执精确一致（archive_verified=true）', avOk.json);

  // 篡改归档字节（翻转 zip 内非头尾载荷字节，验证验包必拒且 archive_verified=false）
  const tamperedZip = join(WORK, 'tampered.yglverify.zip');
  copyFileSync(zipPath, tamperedZip);
  const raw = readFileSync(tamperedZip);
  const buf = Buffer.from(raw);
  const idx = buf.indexOf(Buffer.from('"overall":"PASS"'));
  if (idx >= 0) buf.write('"overall":"FAIL"', idx, 'utf8');
  else buf[Math.floor(buf.length / 2)] ^= 0xff;
  writeFileSync(tamperedZip, buf);
  const avTampered = runYgl(['verify', 'archive', 'verify', tamperedZip, '--json']);
  const archiveVerifiedTampered = avTampered.rc === 0 && avTampered.json?.ok === true && (avTampered.json?.problems?.length ?? 1) === 0;
  observed.archive_verified.tampered = { rc: avTampered.rc, ok: avTampered.json?.ok, problems: avTampered.json?.problems, archive_verified: archiveVerifiedTampered };
  check(avTampered.rc !== 0 && avTampered.json?.ok === false && Array.isArray(avTampered.json?.problems) && avTampered.json.problems.length > 0 && !archiveVerifiedTampered,
    'archive verify 篡改包：非零退出码、ok=false、problems 非空（archive_verified=false）', { rc: avTampered.rc, json: avTampered.json });

  const avMissing = runYgl(['verify', 'archive', 'verify', join(WORK, 'no-such.zip'), '--json']);
  observed.archive_verified.missing = { rc: avMissing.rc };
  check(avMissing.rc !== 0, 'archive verify 缺失文件：非零退出码', { rc: avMissing.rc });

  console.log('六、file 型检查器与 --submission（分片 0b）');
  const fileItem = {
    clause: 'D1 交付目录里要有一份名为 report.md 的报告。',
    locator: 'material.md#D1',
    checker: { type: 'file', glob: '*.md', min: 1, require: ['report.md'] },
    notVacuousReason: '目录里没有 report.md 必判 FAIL',
  };
  const attachDir = join(WORK, 'attach');
  mkdirSync(attachDir);
  writeFileSync(join(attachDir, 'report.md'), '合成附件\n');
  const fileNoAttach = prepareSpec('file-no-attach', [fileItem], snapDb);
  const fileSpec = prepareSpec('file-attach', [fileItem], snapDb, { attach: [join(attachDir, 'report.md')] });
  const fileSpecId = fileSpec.prep.json?.spec_id;
  check(fileNoAttach.prep.rc === 1 && fileNoAttach.prep.json?.verdict !== 'ready' && fileSpec.prep.rc === 0 && fileSpec.prep.json?.verdict === 'ready' && fileSpec.prep.json?.rejected === 0,
    'file 型：材料不带附件 prepare 过不了（rc=1），带 --attach 才冻结', { without: fileNoAttach.prep.json?.verdict, with: fileSpec.prep.json?.verdict });
  const dirOf = (name, files) => {
    const d = join(WORK, `submission-${name}`);
    mkdirSync(d);
    for (const f of files) writeFileSync(join(d, f), 'x\n');
    return d;
  };
  const runFile = (extra) => runYgl(['verify', 'run', fileSpecId, '--db', snapDb, ...extra, '--no-archive', '--json']);
  const fileRuns = {
    pass: runFile(['--submission', dirOf('good', ['report.md'])]),
    fail: runFile(['--submission', dirOf('wrong', ['other.txt'])]),
    empty: runFile(['--submission', dirOf('empty', [])]),
    none: runFile([]),
  };
  observed.steps.file = Object.fromEntries(Object.entries(fileRuns).map(([k, r]) => [k, { rc: r.rc, overall: r.json?.overall }]));
  check(fileRuns.pass.rc === 0 && fileRuns.pass.json?.overall === 'PASS', 'file 型：目录里有 report.md → rc=0、PASS', fileRuns.pass.json);
  check(fileRuns.fail.rc === 0 && fileRuns.fail.json?.overall === 'FAIL', 'file 型：目录里缺 report.md → rc=0、FAIL', fileRuns.fail.json);
  check(fileRuns.empty.rc === 0 && fileRuns.empty.json?.overall === 'NEEDS-MATERIAL', 'file 型：交付目录是空的 → NEEDS-MATERIAL', fileRuns.empty.json);
  check(fileRuns.none.rc === 0 && fileRuns.none.json?.overall === 'ERROR', 'file 型：没给 --submission → ERROR（不落 PASS）', fileRuns.none.json);
  const noDb = runYgl(['verify', 'run', fileSpecId, '--submission', dirOf('nodb', ['report.md']), '--no-archive', '--json']);
  observed.steps.file.no_db = { rc: noDb.rc };
  check(noDb.rc === 2 && /--db/.test(String(noDb.json?.error ?? noDb.stderr)), '只含 file 型的 spec：run 仍要 --db（rc=2 用法错误）', { rc: noDb.rc, json: noDb.json });

  console.log('七、agent / command 型（分片 0b）');
  const outOfScope = {
    agent: { type: 'agent' },
    command: { type: 'command', argv: [process.execPath, '-e', 'process.exit(0)'] },
  };
  for (const [kind, checker] of Object.entries(outOfScope)) {
    const clause = `X1 这一条只能由 ${kind} 型判。`;
    const odd = { clause, locator: 'material.md#X1', checker, notVacuousReason: '合成' };
    const alone = prepareSpec(`${kind}-alone`, [odd], snapDb);
    check(alone.prep.rc === 1 && alone.prep.json?.verdict !== 'ready' && alone.prep.json?.rejected === 1,
      `${kind} 单独一条：prepare rc=1、不冻结`, { rc: alone.prep.rc, verdict: alone.prep.json?.verdict });

    const mixed = prepareSpec(`${kind}-mixed`, [passItem, odd], snapDb);
    const mixedId = mixed.prep.json?.spec_id;
    const mixedRun = runYgl(['verify', 'run', mixedId, '--db', snapDb, '--no-archive', '--json']);
    check(mixed.prep.rc === 0 && mixed.prep.json?.verdict === 'ready' && mixed.prep.json?.rejected === 1 && mixedRun.rc === 0 && mixedRun.json?.overall === 'PASS' && mixedRun.json?.summary?.pass === 1 && mixedRun.json?.summary?.error === 0,
      `${kind} 和可判条款一起交：prepare 仍 ready（rejected=1），run 只判留下的那条、overall=PASS`, { verdict: mixed.prep.json?.verdict, rejected: mixed.prep.json?.rejected, run: mixedRun.json?.overall });
    const mixedTrace = runYgl(['verify', 'trace', mixedId, '--spec-version', '1', '--json']);
    const exportPath = join(WORK, `${kind}-export.json`);
    const mixedExport = runYgl(['verify', 'export', mixedId, '--out', exportPath, '--json']);
    check(mixedTrace.rc === 0 && mixedTrace.json?.units?.length === 1 && mixedTrace.json?.rejected?.length === 1 && mixedTrace.json.rejected[0].source_clause === clause
      && mixedExport.rc === 0 && !readFileSync(exportPath, 'utf8').includes(clause),
      `${kind} 被剔掉的条款：trace.rejected 里看得到，export 的判据全文里没有`, { rejected: mixedTrace.json?.rejected, exportRc: mixedExport.rc });

    // 绕过 prepare 进来的这两型（便携件 import）：run 判 ERROR，不会当 PASS
    const src = prepareSpec(`${kind}-import`, [passItem, { ...passItem, clause: `P2 ${kind} 换型位。`, locator: 'material.md#P2' }], snapDb);
    const bundle = join(WORK, `${kind}-portable.json`), changed = join(WORK, `${kind}-portable-changed.json`);
    runYgl(['verify', 'export', src.prep.json?.spec_id, '--portable', '--out', bundle, '--json']);
    retype(bundle, changed, { 1: checker });
    const home2 = join(WORK, `home-${kind}`);
    const other = { extraEnv: { YGL_HOME: home2 } };
    runYgl(['db', 'init', '--json'], other);
    const imported = runYgl(['verify', 'import', changed, '--json'], other);
    const ran = runYgl(['verify', 'run', src.prep.json?.spec_id, '--db', snapDb, '--no-archive', '--json'], other);
    observed.steps[`import_${kind}`] = { import_rc: imported.rc, run_rc: ran.rc, overall: ran.json?.overall, summary: ran.json?.summary };
    check(imported.rc === 0 && ran.rc === 0 && ran.json?.overall === 'ERROR' && ran.json?.summary?.pass === 1 && ran.json?.summary?.error === 1,
      `${kind} 经 import 进来后 run：那一条 ERROR，overall=ERROR 而不是 PASS`, { importRc: imported.rc, importErr: imported.json?.error ?? imported.stderr, runRc: ran.rc, overall: ran.json?.overall, summary: ran.json?.summary });
  }

  console.log('八、export 只导最新版（分片 0b）');
  // 带上 --out：上游哪天认了这个旗标，导出件也只落在临时目录里
  const expVer = runYgl(['verify', 'export', passSpecId, '--spec-version', '1', '--out', join(WORK, 'versioned-export.json'), '--json']);
  const expPath = join(WORK, 'latest-export.json');
  const expLatest = runYgl(['verify', 'export', passSpecId, '--out', expPath, '--json']);
  observed.steps.export = { spec_version_rc: expVer.rc, rc: expLatest.rc };
  check(expVer.rc === 2 && /--spec-version/.test(String(expVer.json?.error ?? expVer.stderr)), 'export 带 --spec-version：rc=2，报不认识的旗标', { rc: expVer.rc, json: expVer.json });
  check(expLatest.rc === 0 && JSON.parse(readFileSync(expPath, 'utf8')).spec_id === passSpecId, 'export 不带版本：rc=0，导出这份 spec', expLatest.json);

  console.log('\nCONTRACT_SNAPSHOT=' + JSON.stringify(observed));
  console.log(`ygl-verify-contract-lock-test: ${pass} passed / ${fail} failed`);
} finally {
  rmSync(WORK, { recursive: true, force: true });
}
process.exit(fail ? 1 : 0);
