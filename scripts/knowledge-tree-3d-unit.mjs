#!/usr/bin/env node
/**
 * 知识树「正面看」立体树纯布局与算法单测（TASK-159）：
 *   1. 同一份数据两次布局逐点相同；
 *   2. 加一根、撤一根，其余枝坐标纹丝不动；
 *   3. 0、1、7、40、400 个领域与 6 层（及 8 层封顶、已撤回/孤儿/成环）均无 NaN/报错；
 *   4. 叶簇总数严格不超过 60,000 上限，空枝细枝严格不超过 40 根；
 *   5. 生效元领域按最新排最上；
 *   6. 名字排布最多同时 24 个、互不重叠、不盖在树干正中；
 *   7. 三档画质与帧率降档/退回平面树裁定。
 *
 *   node scripts/knowledge-tree-3d-unit.mjs
 */
import assert from 'node:assert/strict';
import {
  LEADER_LINE_THRESHOLD_PX,
  MAX_BARE_TWIGS,
  MAX_LEAF_CLUSTERS,
  MAX_VISIBLE_DOMAIN_LABELS,
  buildTree3DLayout,
  computeTree3DBounds,
  computeTree3DCameraFrame,
  decideQualityAfterProbe,
  filterVisible3DLabels,
  isSoftwareWebGLRenderer,
  layout3DDomainLabels,
  projectTree3DBounds,
  treeHeightForDepth,
  trunkRadiusForRings,
} from '../web/src/pages/knowledge/tree3d-layout.ts';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

function makeMetas(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `meta-${i + 1}`,
    name: `元领域 ${i + 1}`,
    category: '系统',
    meta_term: `词 ${i + 1}`,
    meta_def: `说明 ${i + 1}`,
    status: 'active',
    updated_by: 'admin',
    updated_at: 1_700_000_000_000 + i * 1000,
  }));
}

function makeDomains(n, opts = {}) {
  const depth6 = opts.depth6 === true;
  const out = [];
  for (let i = 1; i <= n; i++) {
    let parentId = 0;
    let depth = 1;
    if (depth6 && i > 7) {
      // 挂出深达 6 层的树
      parentId = Math.max(1, i - 7);
      depth = Math.min(6, (out[parentId - 1]?.depth ?? 1) + 1);
    } else if (!depth6 && i > 12) {
      parentId = ((i - 13) % Math.min(12, i - 1)) + 1;
      depth = (out[parentId - 1]?.depth ?? 1) + 1;
    }
    out.push({
      id: i,
      parent_id: parentId,
      name: `领域 ${i}`,
      meta_domain_id: `meta-${((i - 1) % 6) + 1}`,
      depth,
      knowledge_count: opts.knowledgePerDomain ?? 3,
      created_by: 'u1',
      created_by_name: '测试员',
      created_at: 1_700_000_000_000 + i * 1000,
      status: 'active',
      locked: i === 2,
      version: 1,
    });
  }
  return out;
}

function domainMainPointsMap(layout) {
  const map = new Map();
  for (const t of layout.woodTubes) {
    if (t.domainId !== null && !map.has(t.domainId)) {
      map.set(t.domainId, t.points);
    }
  }
  return map;
}

function allFinite(layout) {
  for (const list of [layout.woodTubes, layout.pendingTubes, layout.rootTubes]) {
    for (const t of list) {
      for (const p of t.points) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return false;
      }
      for (const r of t.radii) {
        if (!Number.isFinite(r) || r <= 0) return false;
      }
    }
  }
  for (const l of layout.leaves) {
    if (!Number.isFinite(l.position.x) || !Number.isFinite(l.position.y) || !Number.isFinite(l.position.z)) return false;
  }
  return true;
}

console.log('一、确定性（同一份数据两次布局逐点相同）');
{
  const domains = makeDomains(7);
  const metas = makeMetas(7);
  const a = buildTree3DLayout({ domains, metaDomains: metas, realRingsCount: 24, maxDepth: 1 });
  const b = buildTree3DLayout({ domains, metaDomains: metas, realRingsCount: 24, maxDepth: 1 });
  ok('7 枝 7 根两次布局 JSON 逐点完全相同', JSON.stringify(a) === JSON.stringify(b));
  ok('7 枝丰满度达标（约 6,000 簇以上，不超过上限）', a.leafClusterCount >= 5000 && a.leafClusterCount <= MAX_LEAF_CLUSTERS, `leaves=${a.leafClusterCount}`);
  ok('最近加入的元领域排在最上面（y 最大）', a.rootTips[0].metaId === 'meta-7' && a.rootTips[0].position.y >= a.rootTips[a.rootTips.length - 1].position.y, JSON.stringify(a.rootTips.map((r) => [r.metaId, r.position.y])));
}

console.log('二、长得稳（加一根、撤一根，其余枝坐标完全不变）');
{
  const base7 = makeDomains(7);
  const metas = makeMetas(7);
  const l7 = buildTree3DLayout({ domains: base7, metaDomains: metas, realRingsCount: 24, maxDepth: 1 });
  const m7 = domainMainPointsMap(l7);

  // 加一根第 1 层（id=8）和一根第 2 层（id=9 挂在 id=2 下），甚至连 maxDepth=2、realRingsCount=30 都变化
  const withAdded = [
    ...base7,
    { ...base7[0], id: 8, parent_id: 0, name: '新加第 1 层', depth: 1 },
    { ...base7[0], id: 9, parent_id: 2, name: '新加第 2 层', depth: 2 },
  ];
  const l9 = buildTree3DLayout({ domains: withAdded, metaDomains: metas, realRingsCount: 30, maxDepth: 2 });
  const m9 = domainMainPointsMap(l9);
  const addStable = [1, 2, 3, 4, 5, 6, 7].every((id) => JSON.stringify(m7.get(id)) === JSON.stringify(m9.get(id)));
  ok('新种第 1 层与第 2 层枝后，原有 1..7 号枝骨架坐标 100% 原地不动', addStable);

  // 撤回 3 号枝
  const withRemoved = base7.map((d) => (d.id === 3 ? { ...d, status: 'withdrawn' } : d));
  const l6 = buildTree3DLayout({ domains: withRemoved, metaDomains: metas, realRingsCount: 23, maxDepth: 1 });
  const m6 = domainMainPointsMap(l6);
  const remStable = [1, 2, 4, 5, 6, 7].every((id) => JSON.stringify(m7.get(id)) === JSON.stringify(m6.get(id))) && !m6.has(3);
  ok('撤回 3 号枝后只少那一根，其余 6 根枝坐标 100% 原地不动', remStable);
}

console.log('三、规模与边界（0、1、7、40、400 个领域 + 6 层/8 层 + 成环/孤儿 + 簇数与空枝上限）');
{
  const metas = makeMetas(7);
  for (const [label, domains, maxDepth, rings] of [
    ['0 领域', [], 0, 23],
    ['1 领域', makeDomains(1), 1, 23],
    ['7 领域', makeDomains(7), 1, 24],
    ['40 领域', makeDomains(40), 3, 45],
    ['400 领域（高词条压上限）', makeDomains(400, { knowledgePerDomain: 200 }), 4, 180],
    ['6 层深度树（60 领域）', makeDomains(60, { depth6: true }), 6, 80],
  ]) {
    const out = buildTree3DLayout({ domains, metaDomains: metas, realRingsCount: rings, maxDepth });
    ok(
      `${label}：无 NaN，枝数=${out.writtenCount}，叶簇=${out.leafClusterCount} ≤ ${MAX_LEAF_CLUSTERS}，空枝=${out.bareTwigCount} ≤ ${MAX_BARE_TWIGS}`,
      allFinite(out) && out.writtenCount === domains.length && out.leafClusterCount <= MAX_LEAF_CLUSTERS && out.bareTwigCount <= MAX_BARE_TWIGS,
    );
  }

  // 8 层 + 成环 + 孤儿保护
  const tricky = [
    ...makeDomains(10, { depth6: true }),
    { id: 901, parent_id: 902, name: '环A', meta_domain_id: 'meta-1', depth: 2, knowledge_count: 1, created_by: 'u', created_by_name: 'u', created_at: 1, withdrawn: false, locked: false, version: 1 },
    { id: 902, parent_id: 901, name: '环B', meta_domain_id: 'meta-1', depth: 2, knowledge_count: 1, created_by: 'u', created_by_name: 'u', created_at: 1, withdrawn: false, locked: false, version: 1 },
    { id: 903, parent_id: 9999, name: '孤儿', meta_domain_id: 'meta-1', depth: 2, knowledge_count: 1, created_by: 'u', created_by_name: 'u', created_at: 1, withdrawn: false, locked: false, version: 1 },
  ];
  const safeOut = buildTree3DLayout({ domains: tricky, metaDomains: metas, realRingsCount: 40, maxDepth: 8 });
  ok('成环与孤儿节点被安全剔除且不死循环，8 层不报错', safeOut.writtenCount === 10 && allFinite(safeOut));

  // 树高随层数递增，树干粗细随实长年轮递增
  ok('树高随层数递增（d0 < d1 < d3 < d6）', treeHeightForDepth(0) < treeHeightForDepth(1) && treeHeightForDepth(1) < treeHeightForDepth(3) && treeHeightForDepth(3) < treeHeightForDepth(6));
  ok('树干粗细随实长年轮递增（23 < 80 < 300 < 1000）', trunkRadiusForRings(23) < trunkRadiusForRings(80) && trunkRadiusForRings(80) < trunkRadiusForRings(300) && trunkRadiusForRings(300) < trunkRadiusForRings(1000));
}

console.log('四、名字排布（最多 24 个、互不重叠、不盖树干正中）');
{
  const items = Array.from({ length: 45 }, (_, i) => ({
    key: `d-${i + 1}`,
    domainId: i + 1,
    proposalId: null,
    text: `领域名 ${i + 1}`,
    depth: i < 12 ? 1 : 2,
    isHighlighted: i === 30,
    isHovered: i === 40,
    isPending: false,
    x: 680 + ((i % 7) - 3) * 110,
    y: 120 + Math.floor(i / 7) * 55,
    z: 0.2 + i * 0.01,
    width: 86,
    height: 24,
  }));
  const trunkBand = { centerX: 683, halfW: 36, topY: 320, bottomY: 540 };
  const placed = layout3DDomainLabels(items, 1366, 768, trunkBand);
  let overlap = false;
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const a = placed[i], b = placed[j];
      if (!(a.left + a.width <= b.left || a.left >= b.left + b.width || a.top + a.height <= b.top || a.top >= b.top + b.height)) {
        overlap = true;
      }
    }
  }
  const hitsTrunk = placed.some((p) => {
    const r = p.left + p.width, b = p.top + p.height;
    return b >= trunkBand.topY && p.top <= trunkBand.bottomY && r > trunkBand.centerX - trunkBand.halfW && p.left < trunkBand.centerX + trunkBand.halfW;
  });
  ok(`同时标出数量 ≤ ${MAX_VISIBLE_DOMAIN_LABELS}（实出 ${placed.length}）且悬停/命中优先在列`,
    placed.length <= MAX_VISIBLE_DOMAIN_LABELS && placed.some((p) => p.domainId === 41) && placed.some((p) => p.domainId === 31));
  ok('标出的名字互不重叠且不盖在树干正中', !overlap && !hitsTrunk, `overlap=${overlap} hitsTrunk=${hitsTrunk}`);
}

console.log('五、三档画质与自动降档/退回平面树裁定');
{
  ok('高档 55 FPS 保持高档', decideQualityAfterProbe('high', 55).action === 'keep');
  ok('高档 32 FPS 自动降到中档', decideQualityAfterProbe('high', 32).next === 'medium' && decideQualityAfterProbe('high', 32).action === 'degrade');
  ok('高档 < 18 FPS（无独显/软件渲染）直接跨档降到低档以保证 6 秒内退回', decideQualityAfterProbe('high', 11).next === 'low' && decideQualityAfterProbe('high', 11).action === 'degrade');
  ok('中档 28 FPS 自动降到低档', decideQualityAfterProbe('medium', 28).next === 'low' && decideQualityAfterProbe('medium', 28).action === 'degrade');
  ok('低档 16 FPS 自动退回平面树', decideQualityAfterProbe('low', 16).action === 'fallback_2d');
  ok('低档 25 FPS 维持低档不误退', decideQualityAfterProbe('low', 25).action === 'keep');
  ok('软件 WebGL 渲染器识别（SwiftShader / llvmpipe / WARP vs Apple M4）',
    isSoftwareWebGLRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)')
    && isSoftwareWebGLRenderer('Microsoft Basic Render Driver')
    && !isSoftwareWebGLRenderer('ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)'));
}

console.log('六、镜头按整棵树实际包围盒取景（两档视口 × 第 0～10 层，树顶 >= 6% 且根尖在画面内）');
{
  const metas = makeMetas(7);
  // 实际舞台视口比例：1366×768 页面画布约 1100×520 (aspect≈2.12)，1093×614 约 840×400 (aspect≈2.10) 与标准 16:9 (1.78)
  const aspects = [
    ['1366×768 舞台(2.12)', 1100 / 520],
    ['1093×614 舞台(2.10)', 840 / 400],
    ['16:9(1.78)', 1366 / 768],
  ];
  let allInside = true;
  let worstTop = 1;
  let worstBot = 0;
  let worstDetail = '';
  for (const [depth, count] of [[0, 0], [1, 7], [2, 20], [3, 40], [6, 60], [10, 80]]) {
    const lay = buildTree3DLayout({
      domains: makeDomains(count, { depth6: depth >= 3 }),
      metaDomains: metas,
      realRingsCount: 27 + depth * 15,
      maxDepth: depth,
    });
    const bounds = computeTree3DBounds(lay);
    for (const [aname, aspect] of aspects) {
      const frame = computeTree3DCameraFrame(bounds, aspect, 34);
      const proj = projectTree3DBounds(bounds, frame, aspect, 34);
      if (proj.topFrac < worstTop) worstTop = proj.topFrac;
      if (proj.bottomFrac > worstBot) worstBot = proj.bottomFrac;
      if (proj.topFrac < 0.06 || proj.bottomFrac > 0.995 || proj.leftFrac < 0.02 || proj.rightFrac > 0.98) {
        allInside = false;
        worstDetail = `depth=${depth} ${aname}: top=${(proj.topFrac * 100).toFixed(1)}% bot=${(proj.bottomFrac * 100).toFixed(1)}% left=${(proj.leftFrac * 100).toFixed(1)}% right=${(proj.rightFrac * 100).toFixed(1)}%`;
      }
    }
  }
  ok(`第 0～10 层 × 两档视口整树包围盒全在画面内（最窄顶距 ${(worstTop * 100).toFixed(1)}% >= 6%，最深根尖 ${(worstBot * 100).toFixed(1)}% <= 99.5%）`, allInside, worstDetail);
}

console.log('七、枝多时标签分级过滤（默认只标第 1 层与鼠标附近，放大或搜到才标其余）与 >24px 引线标记');
{
  const items = [
    ...Array.from({ length: 7 }, (_, i) => ({
      key: `d1-${i}`, domainId: i + 1, proposalId: null, text: `一层${i + 1}`, depth: 1,
      isHighlighted: false, isHovered: false, isPending: false,
      x: 500 + i * 45, y: 260, z: 0.2, width: 70, height: 24,
    })),
    ...Array.from({ length: 60 }, (_, i) => ({
      key: `d2-${i}`, domainId: 100 + i, proposalId: null, text: `子域${i + 1}`, depth: 2 + (i % 3),
      isHighlighted: i === 5, isHovered: false, isPending: false,
      x: 320 + (i % 10) * 60, y: 140 + Math.floor(i / 10) * 35, z: 0.3, width: 70, height: 24,
    })),
  ];
  const defNoSearch = filterVisible3DLabels(items.map((x) => ({ ...x, isHighlighted: false })), {
    zoomScale: 1.0, hasSearch: false, pointerX: null, pointerY: null,
  });
  ok('默认视角（未放大、未搜索、无鼠标）仅保留第 1 层 7 枝，不把 60 个深层子域飘在树外',
    defNoSearch.length === 7 && defNoSearch.every((x) => x.depth === 1), `got=${defNoSearch.length}`);

  const nearMouse = filterVisible3DLabels(items.map((x) => ({ ...x, isHighlighted: false })), {
    zoomScale: 1.0, hasSearch: false, pointerX: 320, pointerY: 140,
  });
  ok('鼠标移到深层枝附近时，额外显示鼠标附近的深层枝（且不展示远处深层枝）',
    nearMouse.some((x) => x.key === 'd2-0') && !nearMouse.some((x) => x.key === 'd2-59'));

  const searched = filterVisible3DLabels(items, { zoomScale: 1.0, hasSearch: true, pointerX: null, pointerY: null });
  ok('搜索命中深层枝时，命中项（d2-5）自动进入可见集合', searched.some((x) => x.key === 'd2-5'));

  const zoomed = filterVisible3DLabels(items.map((x) => ({ ...x, isHighlighted: false })), {
    zoomScale: 0.72, hasSearch: false, pointerX: null, pointerY: null,
  });
  ok('滚轮放大（zoomScale <= 0.78）后深层枝自动解锁展示', zoomed.length > 7);

  // 引线判定：两个标签同锚点挤开后，偏离锚点 > 24px 的标签必须标记 needsLeader=true
  const crowded = [
    { key: 'a', domainId: 1, proposalId: null, text: '枝甲', depth: 1, isHighlighted: false, isHovered: false, isPending: false, x: 520, y: 260, z: 0.1, width: 80, height: 24 },
    { key: 'b', domainId: 2, proposalId: null, text: '枝乙', depth: 1, isHighlighted: false, isHovered: false, isPending: false, x: 520, y: 260, z: 0.2, width: 80, height: 24 },
  ];
  const placedCrowded = layout3DDomainLabels(crowded, 1366, 768, { centerX: 683, halfW: 34, topY: 320, bottomY: 540 });
  const displaced = placedCrowded.find((p) => p.leaderDistance > LEADER_LINE_THRESHOLD_PX);
  ok(`标签被错开超过 ${LEADER_LINE_THRESHOLD_PX}px 时准确标记 needsLeader=true`, Boolean(displaced && displaced.needsLeader), JSON.stringify(placedCrowded.map((p) => [p.key, Math.round(p.leaderDistance), p.needsLeader])));
}

console.log(`\nknowledge-tree-3d-unit: ${pass} 过 / ${fail} 败`);
process.exit(fail ? 1 : 0);
