#!/usr/bin/env node
/**
 * 知识树「正面看」浏览器 E2E 与两档尺寸深浅截图脚本（TASK-155）：
 *   · 启隔离后端实例（含 identity-fake-preload 与真实编译产物 web/dist）；
 *   · 生成真实 depthFormula 计算的 0/1/3/6 层（写满与四分之一）场景数据；
 *   · 调 Playwright（.venv/bin/python）验证默认「正面看」、悬停显名、点击开抽屉、拖动旋转、
 *     「从种子长起」重放、切大纲、prefers-reduced-motion 停画，以及 1366×768 / 1093×614 × 浅/深截图。
 * 命令后面写了别的脚本，就用同一个实例跑那一个：
 *   node scripts/knowledge-tree-front-browser.mjs scripts/knowledge-tree-move-browser.py       （挪枝、已被取代、别名）
 *   node scripts/knowledge-tree-front-browser.mjs scripts/knowledge-tree-proposal-browser.py   （提请新枝：迁入、逐字对照、撤回）
 *   node scripts/knowledge-tree-front-browser.mjs scripts/knowledge-tree-trail-browser.py      （流水：点开一处算一次读）
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from './owned-script-fixture.mjs';
import { freePort } from './lib/free-port.mjs';
import { SESSIONS } from './identity-fake-provider.mjs';
import { depthFormula, milestoneOf, realRingsFormula } from '../server/src/knowledge-tree-math.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const OUT = join(ROOT, 'tmp', `ktree-front-browser-${process.pid}-${Date.now().toString(36)}`);
const SHOTS_DIR = process.env.WM_KTREE_FRONT_SHOTS || join(ROOT, 'tmp', 'knowledge-tree-front', 'shots');
const ADMIN_TOKEN = 'synthetic-ktree-front-admin';
const PRELOAD = pathToFileURL(join(HERE, 'identity-fake-preload.mjs')).href;
const PY = process.env.WM_PYTHON
  || (existsSync(join(ROOT, '.venv/bin/python'))
    ? join(ROOT, '.venv/bin/python')
    : existsSync(join(ROOT, '../../.venv/bin/python'))
      ? join(ROOT, '../../.venv/bin/python')
      : 'python3');

const META6 = [
  { id: 'meta-ontology', name: '概念与本体', category: '基础元领域', meta_term: '范畴边界', meta_def: '界定核心对象与不变量。', status: 'active', updated_by: 'system:knowledge-tree', updated_at: 1735000000000 },
  { id: 'meta-methodology', name: '方法与范式', category: '基础元领域', meta_term: '可复现路径', meta_def: '将隐性经验沉淀为方法论骨架。', status: 'active', updated_by: 'system:knowledge-tree', updated_at: 1735000000000 },
  { id: 'meta-architecture', name: '系统与架构', category: '工程元领域', meta_term: '上下文边界', meta_def: '通过服务契约约束复杂度。', status: 'active', updated_by: 'system:knowledge-tree', updated_at: 1735000000000 },
  { id: 'meta-evidence', name: '证据与判据', category: '治理元领域', meta_term: '可证伪断言', meta_def: '结论绑定原始依据与判据。', status: 'active', updated_by: 'system:knowledge-tree', updated_at: 1735000000000 },
  { id: 'meta-collaboration', name: '组织与协作', category: '组织元领域', meta_term: '分工与交接契约', meta_def: '明确人机权责与交接格式。', status: 'active', updated_by: 'system:knowledge-tree', updated_at: 1735000000000 },
  { id: 'meta-evolution', name: '演化与度量', category: '演化元领域', meta_term: '复利年轮', meta_def: '以长期增量衡量知识深度。', status: 'active', updated_by: 'system:knowledge-tree', updated_at: 1735000000000 },
];

const L1_NAMES = ['清结算', '交易撮合', '账户账务', '风险控制', '渠道对接', '合规审计', '商品目录', '履约交付', '用户增长', '数据治理', '研发效能', '基础架构'];

/** 按层级与填充比例构造由真实 depthFormula 驱动的场景快照 */
function buildScenario(depth, mode, metaList = META6) {
  const domains = [];
  let nextId = 1;
  const t0 = 1735000000000;
  const addNode = (parentId, d, name, kCount) => {
    const id = nextId++;
    domains.push({
      id,
      parent_id: parentId,
      depth: d,
      name,
      meta_domain_id: metaList[id % metaList.length].id,
      is_depth_breaker: false,
      created_by: 'user:alpha',
      created_by_name: '共养成员',
      created_at: t0 + id * 60_000,
      status: 'active',
      knowledge_count: kCount,
      knowledge: [{ id: id * 10, domain_id: id, term: `${name}核心名词`, definition: `${name}的标准业务定义与口径说明。`, created_by: 'user:alpha', created_by_name: '共养成员', updated_by: 'user:alpha', updated_at: t0 + id * 60_000 }],
    });
    return id;
  };

  if (depth === 1) {
    if (mode === 'seven') {
      const names7 = ['策略组', '风险控制', '交易撮合', '清结算', '账户账务', '渠道对接', '规则演进'];
      names7.forEach((nm, i) => addNode(0, 1, nm, 2 + (i % 3)));
    } else {
      const n = mode === 'one' ? 1 : mode === 'quarter' ? 3 : 12;
      for (let i = 0; i < n; i++) addNode(0, 1, L1_NAMES[i], mode === 'one' ? 3 : mode === 'quarter' ? 2 + (i % 3) : 4 + (i % 4));
    }
  } else if (depth === 3) {
    // quarter: 3 个主象限向下长满 3 层（1/4 树冠有叶、3/4 光枝）；full: 12 个主象限全长满 3 层
    const mainCount = mode === 'quarter' ? 3 : 12;
    for (let i = 0; i < mainCount; i++) {
      const p1 = addNode(0, 1, L1_NAMES[i], 3 + (i % 3));
      for (let j = 0; j < 3; j++) {
        const p2 = addNode(p1, 2, `${L1_NAMES[i]}-${j + 1}`, 2 + (j % 3));
        const kids = mode === 'quarter' ? 3 : 3;
        for (let k = 0; k < kids; k++) {
          addNode(p2, 3, `${L1_NAMES[i]}-${j + 1}.${k + 1}`, 2 + ((i + k) % 4));
        }
      }
    }
  } else if (depth === 5) {
    // 第 5 层刮风 + 30 倍真机帧率压测场景（约 1,200 个领域）
    let parents = [];
    for (let i = 0; i < 12; i++) parents.push(addNode(0, 1, L1_NAMES[i], 4));
    const perParent = [3, 3, 3, 3];
    const cap = 1200;
    for (let d = 2; d <= 5; d++) {
      const next = [];
      const fan = perParent[d - 2];
      for (const pid of parents) {
        for (let j = 0; j < fan; j++) {
          if (domains.length >= cap && d === 5) break;
          next.push(addNode(pid, d, `L${d}-${pid}-${j + 1}`, 2 + ((pid + j) % 4)));
        }
        if (domains.length >= cap && d === 5) break;
      }
      if (next.length === 0 && parents.length > 0) next.push(addNode(parents[0], d, `L${d}-破层`, 4));
      parents = next;
    }
  } else if (depth === 6) {
    // quarter: 3 个主象限一路分叉到第 6 层（约 480 域）；full: 12 个主象限一路分叉到第 6 层（约 2,000 域）
    const mainCount = mode === 'quarter' ? 3 : 12;
    const perParent = mode === 'quarter' ? [3, 2, 2, 2, 2] : [3, 3, 2, 2, 2];
    const cap = mode === 'quarter' ? 500 : 2000;
    let parents = [];
    for (let i = 0; i < mainCount; i++) parents.push(addNode(0, 1, L1_NAMES[i], 4));
    for (let d = 2; d <= 6; d++) {
      const next = [];
      const fan = perParent[d - 2];
      for (const pid of parents) {
        for (let j = 0; j < fan; j++) {
          if (domains.length >= cap && d === 6) break;
          next.push(addNode(pid, d, `L${d}-${pid}-${j + 1}`, 2 + ((pid + j) % 4)));
        }
        if (domains.length >= cap && d === 6) break;
      }
      // 保证至少到达第 6 层
      if (next.length === 0 && parents.length > 0) next.push(addNode(parents[0], d, `L${d}-破层`, 4));
      parents = next;
    }
  }

  // 标记每层破层节点
  for (let d = 1; d <= depth; d++) {
    const first = domains.find((x) => x.depth === d);
    if (first) first.is_depth_breaker = true;
  }

  const formula = depthFormula(depth);
  const nextPreview = depthFormula(depth + 1);
  const totalKnow = domains.reduce((s, d) => s + d.knowledge_count, 0);
  const realRings = realRingsFormula(domains.length, totalKnow);
  const milestone = milestoneOf(realRings.rings_total);
  const activeBands = Array.from({ length: depth + 1 }, (_, d) => {
    const fd = depthFormula(d);
    const breaker = domains.find((x) => x.depth === d && x.is_depth_breaker);
    return {
      id: d + 1,
      event_type: 'breakthrough',
      depth: d,
      domain_count: fd.domain_count,
      knowledge_count: fd.knowledge_count,
      meta_count: fd.meta_count,
      meta_knowledge_count: fd.meta_knowledge_count,
      sum_value: fd.sum_value,
      rings_total: fd.rings_total,
      rings_added: fd.rings_added,
      last_prime: fd.last_prime,
      next_prime: fd.next_prime,
      breaker_domain_id: breaker?.id ?? 0,
      breaker_domain_name: breaker?.name ?? '元领域（系统根）',
      breaker_by: 'user:alpha',
      breaker_by_name: '共养成员',
      created_at: breaker?.created_at ?? t0,
    };
  });

  return {
    state: {
      bench: 'knowledge-tree',
      max_depth: depth,
      formula,
      real_rings: realRings,
      next_depth_preview: nextPreview,
      milestone,
      totals: { meta_active: metaList.filter((m) => m.status === 'active').length, domains: domains.length, knowledge: totalKnow, contributors: domains.length ? 1 : 0, growth_events: activeBands.length },
      updated_at: t0 + domains.length * 60_000,
      actor_by: 'user:alpha',
      can: { contribute: true, manage_meta: true },
    },
    tree: { max_depth: depth, meta_domains: metaList, domains, matched_ids: null },
    rings: { max_depth: depth, formula, real_rings: realRings, milestone, events: activeBands, active_bands: activeBands, contributors: [] },
  };
}

let child = null;
async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(SHOTS_DIR, { recursive: true });
  const data = join(OUT, 'data'), home = join(OUT, 'home'), ext = join(OUT, 'ext');
  for (const d of [data, home, ext]) mkdirSync(d, { recursive: true });
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  const env = {};
  for (const k of ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) if (process.env[k]) env[k] = process.env[k];
  Object.assign(env, {
    HOME: home,
    PORT: String(port),
    WM_CONTROL_PORT: '0',
    DATA_DIR: data,
    NODE_ENV: 'test',
    ADMIN_TOKEN,
    REDIS_URL: '',
    WM_EXTENSIONS_DIR: ext,
    MARKET_PUBLIC_URL: base,
    WM_LOGIN_GATE: 'enforce',
  });

  let log = '';
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', PRELOAD, 'src/index.ts'], {
    cwd: join(ROOT, 'server'),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { log += String(d); });
  child.stderr.on('data', (d) => { log += String(d); });

  let ready = false;
  for (const deadline = Date.now() + 60000; !ready && Date.now() < deadline && child.exitCode === null;) {
    try { ready = (await fetch(`${base}/api/health`)).status === 200; } catch { /* wait */ }
    if (!ready) await new Promise((r) => setTimeout(r, 150));
  }
  if (!ready) throw new Error(`实例未起来：${log.trim().split('\n').slice(-8).join(' | ')}`);

  const META7 = [
    ...META6,
    { id: 'meta-domain-ops', name: '业务与合规', category: '扩展元领域', meta_term: '经营底线', meta_def: '记录线上真实经营规则与合规约束，悬停时应看到这两行说明并排在最上面。', status: 'active', updated_by: 'user:owner', updated_at: 1735100000000 },
  ];
  const META15 = [
    ...META7,
    ...Array.from({ length: 8 }, (_, idx) => ({
      id: `meta-extra-${idx + 1}`,
      name: `扩展域${idx + 1}`,
      category: '扩展元领域',
      meta_term: `扩展名词${idx + 1}`,
      meta_def: `第 ${idx + 1} 条扩展系统元领域说明。`,
      status: 'active',
      updated_by: 'user:owner',
      updated_at: 1735050000000 + idx * 1000,
    })),
  ];

  // 生成全部截图场景 JSON 文件供 Playwright 快速切换抓取
  const scenarios = {
    'd0': buildScenario(0, 'empty'),
    'd0-meta7': buildScenario(0, 'empty', META7),
    'd0-meta15': buildScenario(0, 'empty', META15),
    'd1-one': buildScenario(1, 'one'),
    'd1-quarter': buildScenario(1, 'quarter'),
    'd1-seven': buildScenario(1, 'seven', META7),
    'd1-full': buildScenario(1, 'full'),
    'd3-quarter': buildScenario(3, 'quarter'),
    'd3-full': buildScenario(3, 'full'),
    'd5-full': buildScenario(5, 'full'),
    'd6-quarter': buildScenario(6, 'quarter'),
    'd6-full': buildScenario(6, 'full'),
  };
  const cfgPath = join(OUT, 'cfg.json');
  writeFileSync(cfgPath, JSON.stringify({
    base,
    sessionCookie: SESSIONS.alpha,
    adminToken: ADMIN_TOKEN,
    shotsDir: SHOTS_DIR,
    scenarios,
  }));

  execFileSync(PY, [process.argv[2] ?? join(HERE, 'knowledge-tree-front-browser.py'), cfgPath], { stdio: 'inherit' });
}

try {
  await main();
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 400));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  rmSync(OUT, { recursive: true, force: true });
}
