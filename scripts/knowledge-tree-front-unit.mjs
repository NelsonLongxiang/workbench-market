#!/usr/bin/env node
/**
 * 知识树「正面看」纯位置算法单测（零 DOM / 零浏览器）：
 *   1. 确定性：同样的数据两次排布与投影完全一致；
 *   2. 0 领域基线与动态生效元领域主根：12 根光枝、55 条主根、按生效元领域数量（0/1/6/7/12/15）左右均分标注主根；
 *   3. 真写领域占位与超额分叉：第 1 层占主枝（超 12 自动增枝）、子领域占父枝分叉（超 3 自动增叉），未写保持光枝；
 *   4. 第 7 层以上视觉封顶第 6 层，真实深度与词条数照实保留；成环/已撤回不死循环；
 *   5. 指针命中测试与从根到选中枝的路径点亮；
 *   6. 2,000 个领域性能基准：单帧投影严格 < 16 ms。
 */
import assert from 'node:assert/strict';
import {
  BASE_MAIN_BRANCHES,
  BASE_MAIN_ROOTS,
  MAX_META_ROOT_LABELS,
  VISUAL_MAX_DEPTH,
  ancestorPathOf,
  beijingHourNow,
  buildFrontTreeModel,
  computeDawnDuskGlow,
  computeNightness,
  computeScenePalette,
  contrastRatioHex,
  formatClockLabel,
  hitTestFrontBranch,
  hitTestMetaRootLabel,
  initialLodFor,
  layoutLevel1BranchLabels,
  layoutMetaRootLabels,
  projectFrontTree,
  resolveReducedMotion,
} from '../web/src/pages/knowledge/front-tree-layout.ts';

let pass = 0, fail = 0;
const ok = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${detail ? `：${detail}` : ''}`); }
};

const META6 = [
  { id: 'meta-ontology', name: '概念与本体', category: '基础元领域', meta_term: '范畴', meta_def: '定义', status: 'active', updated_by: 'sys', updated_at: 1 },
  { id: 'meta-methodology', name: '方法与范式', category: '基础元领域', meta_term: '路径', meta_def: '定义', status: 'active', updated_by: 'sys', updated_at: 1 },
  { id: 'meta-architecture', name: '系统与架构', category: '工程元领域', meta_term: '边界', meta_def: '定义', status: 'active', updated_by: 'sys', updated_at: 1 },
  { id: 'meta-evidence', name: '证据与判据', category: '治理元领域', meta_term: '断言', meta_def: '定义', status: 'active', updated_by: 'sys', updated_at: 1 },
  { id: 'meta-collaboration', name: '组织与协作', category: '组织元领域', meta_term: '契约', meta_def: '定义', status: 'active', updated_by: 'sys', updated_at: 1 },
  { id: 'meta-evolution', name: '演化与度量', category: '演化元领域', meta_term: '年轮', meta_def: '定义', status: 'active', updated_by: 'sys', updated_at: 1 },
];

const mkDomain = (id, parentId, depth, name, kCount = 2, createdAt = id * 1000, status = 'active') => ({
  id,
  parent_id: parentId,
  depth,
  name,
  meta_domain_id: META6[id % 6].id,
  is_depth_breaker: false,
  created_by: 'user:test',
  created_by_name: '测试人',
  created_at: createdAt,
  status,
  knowledge_count: kCount,
  knowledge: [],
});

console.log('一、0 个领域基线与动态系统元领域主根（0 / 1 / 6 / 7 / 12 / 15 个）');
{
  const m0 = buildFrontTreeModel([], META6, 0);
  const p0 = projectFrontTree(m0, { width: 1093, height: 430, depthVal: 0, ringsValue: 23, angle: 0, time: 0, reducedMotion: true, lod: 0 });
  const featured = p0.roots[0].filter((r) => r.featured);
  ok('0 个领域时恰有 12 根光枝、0 根已占枝、55 条主根',
    m0.branches.length === 1
    && m0.branches[0].length === BASE_MAIN_BRANCHES
    && m0.branches[0].every((b) => b.domainId === null)
    && m0.roots[0].length === BASE_MAIN_ROOTS
    && p0.hitTargets.length === 0);
  ok('6 个生效元领域时左右各 3 条主根全部标出',
    featured.length === 6 && META6.every((m) => featured.some((r) => r.metaLabel === m.name)),
    JSON.stringify(featured.map((r) => r.metaLabel)));

  const makeMetas = (n) => Array.from({ length: n }, (_, i) => ({
    id: `meta-${String(i + 1).padStart(2, '0')}`,
    name: `元领域${i + 1}`,
    category: '扩展元领域',
    meta_term: `核心名词${i + 1}`,
    meta_def: `第 ${i + 1} 个元领域的详细业务解释，用于验证悬停展示前两行。`,
    status: 'active',
    updated_by: 'user:owner',
    updated_at: 1735000000000 + (i + 1) * 1000,
  }));
  const approxMeasure = (txt, fs) => [...txt].length * fs;

  for (const count of [0, 1, 6, 7, 12, 15]) {
    const metas = makeMetas(count);
    const mod = buildFrontTreeModel([], metas, 0);
    const expectedShown = Math.min(count, MAX_META_ROOT_LABELS);
    const expectedLeft = Math.ceil(expectedShown / 2);
    const expectedRight = expectedShown - expectedLeft;
    let allViewportOk = true;
    let detail = '';

    for (const [vw, vh] of [[1140, 590], [880, 430]]) {
      const pr = projectFrontTree(mod, { width: vw, height: vh, depthVal: 0, ringsValue: 23, angle: 0, time: 0, reducedMotion: true, lod: 0 });
      const boxes = layoutMetaRootLabels(pr, approxMeasure);
      const leftBoxes = boxes.filter((b) => b.side === 'left').sort((a, b) => a.order - b.order);
      const rightBoxes = boxes.filter((b) => b.side === 'right').sort((a, b) => a.order - b.order);
      if (boxes.length !== expectedShown || leftBoxes.length !== expectedLeft || rightBoxes.length !== expectedRight) {
        allViewportOk = false;
        detail = `${vw}x${vh} count=${boxes.length} (L=${leftBoxes.length},R=${rightBoxes.length})`;
        break;
      }
      // 不出画布且互不重叠
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (b.x1 < 0 || b.x2 > vw || b.y1 < pr.gy || b.y2 > vh) {
          allViewportOk = false;
          detail = `${vw}x${vh} out-of-bounds ${JSON.stringify(b)} gy=${pr.gy}`;
          break;
        }
        for (let j = i + 1; j < boxes.length; j++) {
          const o = boxes[j];
          const overlap = !(b.x2 <= o.x1 || b.x1 >= o.x2 || b.y2 <= o.y1 || b.y1 >= o.y2);
          if (overlap) {
            allViewportOk = false;
            detail = `${vw}x${vh} overlap ${b.label} & ${o.label}`;
            break;
          }
        }
        if (!allViewportOk) break;
      }
      if (!allViewportOk) break;
      // 最近加的排在最上面（左上第一行）
      if (count >= 1) {
        const newestName = metas[metas.length - 1].name;
        if (leftBoxes[0]?.label !== newestName) {
          allViewportOk = false;
          detail = `${vw}x${vh} newest expected ${newestName} got ${leftBoxes[0]?.label}`;
          break;
        }
        // 悬停命中测试带名词和解释
        const hit = hitTestMetaRootLabel(boxes, (leftBoxes[0].x1 + leftBoxes[0].x2) / 2, (leftBoxes[0].y1 + leftBoxes[0].y2) / 2);
        if (!hit || hit.metaTerm !== metas[metas.length - 1].meta_term || !hit.metaDef.includes('详细业务解释')) {
          allViewportOk = false;
          detail = `${vw}x${vh} hover hit mismatch`;
          break;
        }
      }
      // 超过 12 个时末项标「还有 N 个」并可命中
      if (count > MAX_META_ROOT_LABELS) {
        const lastRight = rightBoxes[rightBoxes.length - 1];
        const expectOver = count - (MAX_META_ROOT_LABELS - 1);
        if (!lastRight || !lastRight.isOverflow || lastRight.label !== `还有 ${expectOver} 个`) {
          allViewportOk = false;
          detail = `${vw}x${vh} overflow expected 还有 ${expectOver} 个 got ${lastRight?.label}`;
          break;
        }
      }
    }
    ok(`${count} 个生效元领域：显示 ${expectedShown} 枚（左 ${expectedLeft} 右 ${expectedRight}），两档尺寸不重影不出画布${count > 12 ? `且末项标「还有 ${count - 11} 个」` : ''}`, allViewportOk, detail);
  }
}

console.log('二、确定性（同样数据两次排布完全一致）');
{
  const sample = [
    mkDomain(1, 0, 1, '清结算', 3, 100),
    mkDomain(2, 0, 1, '风控', 5, 200),
    mkDomain(3, 1, 2, '备付金', 4, 300),
    mkDomain(4, 1, 2, '通道对账', 1, 400),
    mkDomain(5, 3, 3, 'T+1核对', 6, 500),
  ];
  const mA = buildFrontTreeModel(sample, META6, 3);
  const mB = buildFrontTreeModel(sample, META6, 3);
  const projOpts = { width: 1366, height: 420, depthVal: 3, ringsValue: 137, angle: 0.4, time: 1.5, reducedMotion: false, lod: 0 };
  const pA = projectFrontTree(mA, projOpts);
  const pB = projectFrontTree(mB, projOpts);
  assert.deepEqual(pA, pB);
  ok('相同数据两次 build + project 结果逐字段完全一致', true);
}

console.log('三、真实占位、超额多分一叉、光枝与已撤回/成环保护');
{
  const overflow = [];
  // 15 个第 1 层领域（超 12 根默认主枝）
  for (let i = 1; i <= 15; i++) overflow.push(mkDomain(i, 0, 1, `主域-${i}`, 2, i * 10));
  // 节点 1 下挂 5 个第 2 层子领域（超 3 叉）
  for (let i = 1; i <= 5; i++) overflow.push(mkDomain(100 + i, 1, 2, `子域-${i}`, i, 1000 + i * 10));
  // 注入已撤回与成环节点
  overflow.push(mkDomain(900, 0, 1, '已撤回主域', 2, 5000, 'withdrawn'));
  overflow.push(mkDomain(901, 900, 2, '父已撤回子域', 2, 5010, 'active'));
  overflow.push(mkDomain(902, 903, 2, '成环甲', 2, 5020, 'active'));
  overflow.push(mkDomain(903, 902, 2, '成环乙', 2, 5030, 'active'));

  const m = buildFrontTreeModel(overflow, META6, 2);
  const p = projectFrontTree(m, { width: 1366, height: 420, depthVal: 2, ringsValue: 68, angle: 0, time: 0, reducedMotion: true, lod: 0 });
  const l0Occ = p.branches[0].filter((b) => b.occupied);
  const l1Occ = p.branches[1].filter((b) => b.occupied);
  const l1Bare = p.branches[1].filter((b) => !b.occupied);
  ok('15 个第 1 层领域全部占住主枝（自动多出 3 根主枝），5 个子领域全部占住子叉（自动多出 2 根子叉）',
    l0Occ.length === 15 && l1Occ.length === 5 && m.writtenCount === 20,
    `l0=${l0Occ.length} l1=${l1Occ.length} written=${m.writtenCount}`);
  ok('未写的枝位保留为光枝（occupied=false）', l1Bare.length > 0);
  ok('已撤回、父已撤回与成环节点均不进入排布且不死循环',
    [900, 901, 902, 903].every((id) => !m.domainToSlot.has(id)));
}

console.log('四、第 7 层以上视觉封顶第 6 层 + 命中测试 + 根到枝路径点亮');
{
  const chain = [];
  for (let d = 1; d <= 8; d++) {
    chain.push(mkDomain(d, d === 1 ? 0 : d - 1, d, `链第${d}层`, 3, d * 100));
  }
  const m = buildFrontTreeModel(chain, META6, 8);
  ok('第 8 层树视觉细度封顶第 6 层，真实深度保留为 8，深层词条归并到第 6 层祖先枝',
    m.visualDepth === VISUAL_MAX_DEPTH
    && m.actualMaxDepth === 8
    && m.branches.length === VISUAL_MAX_DEPTH + 1
    && m.domainToSlot.get(8)?.level === VISUAL_MAX_DEPTH);

  const p = projectFrontTree(m, { width: 1366, height: 440, depthVal: VISUAL_MAX_DEPTH, ringsValue: 4000, angle: 0, time: 0, reducedMotion: true, lod: 0 });
  const target = p.hitTargets.find((b) => b.domainId === 4);
  assert.ok(target);
  const hit = hitTestFrontBranch(p, (target.x0 + target.x) / 2, (target.y0 + target.y) / 2, 16);
  const path = ancestorPathOf(m.parentMap, 4);
  ok('指针命中测试准确命中对应枝段，且 ancestorPathOf 返回从根到它的一路（1→2→3→4）',
    hit !== null && hit.domainId !== null && [...path].sort((a, b) => a - b).join(',') === '1,2,3,4',
    `hit=${hit?.domainId} path=${[...path].join(',')}`);
}

console.log('五、2,000 个领域一帧不超过 16 毫秒');
{
  const big = [];
  let nextId = 1;
  // 12 个第 1 层 -> 36 个第 2 层 -> 108 个第 3 层 -> 324 个第 4 层 -> 972 个第 5 层 -> 548 个第 6 层 = 2,000 个领域
  const byDepth = new Map([[0, [0]]]);
  const counts = [0, 12, 36, 108, 324, 972, 548];
  for (let d = 1; d <= 6; d++) {
    const parents = byDepth.get(d - 1);
    const cur = [];
    for (let i = 0; i < counts[d]; i++) {
      const pid = parents[i % parents.length];
      const id = nextId++;
      big.push(mkDomain(id, pid, d, `大树域-${d}-${i}`, (i % 5) + 1, id * 10));
      cur.push(id);
    }
    byDepth.set(d, cur);
  }
  assert.equal(big.length, 2000);
  const m = buildFrontTreeModel(big, META6, 6);
  const lod = initialLodFor(m.writtenCount, m.visualDepth);
  // 预热 V8 JIT
  projectFrontTree(m, { width: 1366, height: 440, depthVal: 6, ringsValue: 2630, angle: 0, time: 0, reducedMotion: false, lod });
  const times = [];
  for (let f = 0; f < 10; f++) {
    // 同一帧量五遍取最短的：机器忙的时候别的程序会抢走几毫秒，那不是它慢；它真慢，五遍都慢
    const same = Array.from({ length: 5 }, () => {
      const t0 = performance.now();
      const pr = projectFrontTree(m, { width: f % 2 ? 1093 : 1366, height: f % 2 ? 320 : 440, depthVal: 6, ringsValue: 2630, angle: f * 0.1, time: f * 0.016, reducedMotion: false, lod });
      const dt = performance.now() - t0;
      assert.ok(pr.hitTargets.length === 2000, `2000 个已写领域必须全部可画可点，实际 ${pr.hitTargets.length}`);
      return dt;
    });
    times.push(Math.min(...same));
  }
  const avg = times.reduce((a, b) => a + b, 0) / times.length;
  const max = Math.max(...times);
  ok(`2,000 领域（lod=${lod}）单帧投影 avg=${avg.toFixed(2)}ms max=${max.toFixed(2)}ms < 16ms`, avg < 16 && max < 16);
}

console.log('六、取景比例（地面 ≥ 72%、d0/d1 占半高以上、d3/d6 树顶 ≤ 6%）与昼夜天气/对比度纯函数');
{
  const makeFull = (depth) => {
    const out = [];
    let id = 1;
    let parents = [0];
    for (let d = 1; d <= depth; d++) {
      const next = [];
      const fan = d === 1 ? 12 : 3;
      for (const pid of parents) {
        for (let i = 0; i < fan; i++) {
          const nid = id++;
          out.push(mkDomain(nid, pid, d, `D${d}-${nid}`, 3, nid * 10));
          next.push(nid);
        }
      }
      parents = next;
    }
    return out;
  };
  const m0 = buildFrontTreeModel([], META6, 0);
  const p0 = projectFrontTree(m0, { width: 1140, height: 610, depthVal: 0, ringsValue: 23, angle: 0, time: 0, reducedMotion: true, lod: 0 });
  const m1 = buildFrontTreeModel(makeFull(1), META6, 1);
  const p1 = projectFrontTree(m1, { width: 1140, height: 610, depthVal: 1, ringsValue: 32, angle: 0, time: 0, reducedMotion: true, lod: 0 });
  const m3 = buildFrontTreeModel(makeFull(3), META6, 3);
  const p3 = projectFrontTree(m3, { width: 1140, height: 610, depthVal: 3, ringsValue: 110, angle: 0, time: 0, reducedMotion: true, lod: 0 });

  const d0AboveGround = (p0.gy - p0.crownTopY) / p0.gy;
  ok(`地面以上 ≥ 72%（实测 ${(p3.gy / p3.height * 100).toFixed(1)}%），第 0 层小苗占地面以上 55%～65%（实测 ${(d0AboveGround * 100).toFixed(1)}%），d1 占半画布以上（${((p1.gy - p1.crownTopY) / p1.height * 100).toFixed(1)}%）`,
    p3.gy / p3.height >= 0.72 && d0AboveGround >= 0.55 && d0AboveGround <= 0.65 && (p1.gy - p1.crownTopY) / p1.height >= 0.5);
  ok(`d3 树顶离上沿 ≤ 6%（实测 ${(p3.crownTopY / p3.height * 100).toFixed(2)}%），树冠宽 ${(p3.canopyWidth / p3.width * 100).toFixed(1)}%`,
    p3.crownTopY / p3.height <= 0.06);

  const bj = beijingHourNow(new Date('2026-12-29T02:30:00Z'));
  const palNight = computeScenePalette(22, 0.08, 0);
  const palSnow = computeScenePalette(10, 0.9, 1);
  const palDusk = computeScenePalette(18.6, 0.2, 0);
  const crLightHud = contrastRatioHex('#192E44', '#FFFFFF');
  const crDarkHud = contrastRatioHex('#E5E8EC', '#1E1E22');
  ok(`北京时间换算（UTC 02:30 → 10.5）、夜/雪/黄昏配色分化与 HUD 对比度（浅 ${crLightHud.toFixed(2)}:1 / 深 ${crDarkHud.toFixed(2)}:1）`,
    Math.abs(bj - 10.5) < 0.01
    && formatClockLabel(10.5, 'sun') === '10:30 · 晴'
    && computeNightness(22) === 1 && computeNightness(10) === 0
    && computeDawnDuskGlow(18.6) > 0.9
    && palNight.sky[0] !== palSnow.sky[0] && palSnow.sky[0] !== palDusk.sky[0]
    && palSnow.grass !== computeScenePalette(10, 0.08, 0).grass
    && crLightHud >= 7 && crDarkHud >= 7);
}

console.log('七、减少动效单一裁定（resolveReducedMotion）与 1 层 ≤ 12 根枝全标不丢名字（含 7 根枝「规则演进」）');
{
  ok('resolveReducedMotion 按系统设置与用户选择单一裁定',
    resolveReducedMotion(true, 'auto') === true
    && resolveReducedMotion(true, 'play') === false
    && resolveReducedMotion(true, 'pause') === true
    && resolveReducedMotion(false, 'auto') === false
    && resolveReducedMotion(false, 'pause') === true
    && resolveReducedMotion(false, 'play') === false);

  const names7 = ['策略组', '风险控制', '交易撮合', '清结算', '账户账务', '渠道对接', '规则演进'];
  const d7 = names7.map((name, i) => mkDomain(i + 1, 0, 1, name, 2, 1735000000000 + i * 1000));
  const m7 = buildFrontTreeModel(d7, META6, 1);
  const d12 = Array.from({ length: 12 }, (_, i) => mkDomain(i + 1, 0, 1, i === 6 ? '规则演进' : `主枝领域${i + 1}`, 2, 1735000000000 + i * 1000));
  const m12 = buildFrontTreeModel(d12, META6, 1);
  const measure = (text) => [...text].length * 12;

  for (const [label, model, expectedNames] of [
    ['7 根枝（含规则演进）', m7, names7],
    ['12 根枝', m12, d12.map((x) => x.name)],
  ]) {
    let allOk = true;
    for (const [w, h] of [[1140, 590], [880, 430]]) {
      for (const ang of [0, 0.7, 1.5, 2.3]) {
        const pr = projectFrontTree(model, { width: w, height: h, depthVal: 1, ringsValue: 26, angle: ang, time: 0, reducedMotion: true, lod: 0 });
        const boxes = layoutLevel1BranchLabels(pr, new Set(), measure);
        const gotNames = new Set(boxes.map((b) => b.domainName));
        if (boxes.length !== expectedNames.length || !expectedNames.every((n) => gotNames.has(n))) {
          allOk = false;
        }
        for (let i = 0; i < boxes.length; i++) {
          const a = boxes[i];
          if (a.x1 < 0 || a.x2 > w || a.y1 < 0 || a.y2 > pr.gy) allOk = false;
          for (let j = i + 1; j < boxes.length; j++) {
            const b = boxes[j];
            const ov = !(a.x2 <= b.x1 || a.x1 >= b.x2 || a.y2 <= b.y1 || a.y1 >= b.y2);
            if (ov) allOk = false;
          }
        }
      }
    }
    ok(`${label}：两档尺寸与多角度下 ${expectedNames.length}/${expectedNames.length} 全标、零重叠、不出画布`, allOk);
  }
}

console.log(`\nknowledge-tree-front-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
