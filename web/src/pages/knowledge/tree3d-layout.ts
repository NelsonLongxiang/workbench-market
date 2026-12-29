/**
 * 知识树「正面看」立体树纯布局与算法模块（零 Three.js / DOM 依赖，Node 单测直接可跑）。
 *
 * 核心不变量（TASK-159）：
 *   1. 长得稳：每根枝的位置、走向、弯度、子细枝全部只由 `domain.id` 的确定性哈希算出，
 *      不依赖数组下标或全局共享随机数。同一份数据两次布局逐点相同；新种一根，别的枝原地不动；撤回只少那一根；
 *   2. 接真数据：父子关系严格照 tree 接口（第几层即第几级分枝，视觉封顶第 6 层）；
 *      树高随层数增长，树干粗细随实长年轮（real_rings）增长；
 *      生效系统元领域映射地下主根，最近加的排在最上面；
 *      空枝位（12×3^层）近处最多画 40 根带嫩芽的细枝；
 *   3. 叶子数量：每条知识画一丛，随总数收放，全局总簇数严格 ≤ 60,000；领域少时每根枝也丰满；
 *   4. 名字排布：最多同时标 24 个领域名，互不重叠，不盖在树干正中；其余指上去才出；
 *   5. 三档画质（high / medium / low）与自动降档裁定。
 */
import type { DomainTreeNode, EnrichedBranchProposal, MetaDomain } from '../../knowledge-tree-api';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type Tree3DQuality = 'high' | 'medium' | 'low';

export const STORAGE_3D_QUALITY_KEY = 'wm.ktree.3d.quality';
export const MAX_LEAF_CLUSTERS = 60_000;
export const MAX_BARE_TWIGS = 40;
export const MAX_VISIBLE_DOMAIN_LABELS = 24;
export const VISUAL_MAX_DEPTH_3D = 6;

export interface Tree3DQualityConfig {
  readonly tier: Tree3DQuality;
  readonly label: string;
  readonly bloom: boolean;
  readonly shadows: boolean;
  readonly shadowMapSize: number;
  readonly grassCount: number;
  readonly maxPixelRatio: number;
  readonly leafScaleFactor: number;
  readonly maxLeafClusters: number;
  readonly flowerCount: number;
}

export const TREE3D_QUALITY_CONFIGS: Record<Tree3DQuality, Tree3DQualityConfig> = {
  high: {
    tier: 'high',
    label: '高',
    bloom: true,
    shadows: true,
    shadowMapSize: 2048,
    grassCount: 48_000,
    maxPixelRatio: 1.5,
    leafScaleFactor: 1,
    maxLeafClusters: MAX_LEAF_CLUSTERS,
    flowerCount: 260,
  },
  medium: {
    tier: 'medium',
    label: '中',
    bloom: false,
    shadows: true,
    shadowMapSize: 1024,
    grassCount: 24_000,
    maxPixelRatio: 1,
    leafScaleFactor: 0.85,
    maxLeafClusters: 45_000,
    flowerCount: 180,
  },
  low: {
    tier: 'low',
    label: '低',
    bloom: false,
    shadows: false,
    shadowMapSize: 0,
    grassCount: 12_000,
    maxPixelRatio: 1,
    leafScaleFactor: 0.25,
    maxLeafClusters: 15_000,
    flowerCount: 80,
  },
};

export function stepDownQuality(tier: Tree3DQuality): Tree3DQuality | null {
  if (tier === 'high') return 'medium';
  if (tier === 'medium') return 'low';
  return null;
}

export function decideQualityAfterProbe(
  current: Tree3DQuality,
  fps: number,
): { action: 'keep' | 'degrade' | 'fallback_2d'; next: Tree3DQuality } {
  if (!Number.isFinite(fps) || fps <= 0) return { action: 'keep', next: current };
  if (current === 'low' && fps < 20) return { action: 'fallback_2d', next: 'low' };
  // 高档极低帧（如软件渲染 / 无独显 < 18 FPS）直接跨中档降到低档，保证 6 秒内完成降档退回而不卡死
  if (current === 'high' && fps < 18) return { action: 'degrade', next: 'low' };
  if (fps < 40) {
    const lower = stepDownQuality(current);
    if (lower) return { action: 'degrade', next: lower };
  }
  return { action: 'keep', next: current };
}

/** 识别常见软件 WebGL 渲染器（SwiftShader / llvmpipe / WARP / Microsoft Basic Render Driver） */
export function isSoftwareWebGLRenderer(rendererName: string | null | undefined): boolean {
  if (!rendererName) return false;
  return /swiftshader|llvmpipe|software|microsoft basic render driver|warp|mesa offscreen/i.test(rendererName);
}

/** 确定性 32 位整型哈希（无状态、与输入顺序无关） */
export function hash32(n: number, salt = 0): number {
  let x = (Math.imul(n | 0, 0x9e3779b1) ^ Math.imul(salt | 0, 0x85ebca6b) ^ 0x27d4eb2d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x2c1b3c6d) >>> 0;
  x ^= x >>> 12;
  x = Math.imul(x, 0x297a2d39) >>> 0;
  x ^= x >>> 15;
  return x >>> 0;
}

export function hashUnit(id: number, salt = 0): number {
  return hash32(id, salt) / 4294967296;
}

export function mulberry32(seedInit: number): () => number {
  let s = seedInit | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function vAdd(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function vSub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vScale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

function vLen(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

function vNorm(a: Vec3): Vec3 {
  const l = vLen(a);
  return l > 1e-6 ? { x: a.x / l, y: a.y / l, z: a.z / l } : { x: 0, y: 1, z: 0 };
}

function vCross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/** 绕单位轴旋转向量（Rodrigues） */
function vRotAxis(v: Vec3, axis: Vec3, angle: number): Vec3 {
  const k = vNorm(axis);
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const dot = v.x * k.x + v.y * k.y + v.z * k.z;
  const cr = vCross(k, v);
  return {
    x: v.x * c + cr.x * s + k.x * dot * (1 - c),
    y: v.y * c + cr.y * s + k.y * dot * (1 - c),
    z: v.z * c + cr.z * s + k.z * dot * (1 - c),
  };
}

/** Catmull-Rom 样条插值，与 Three.js CatmullRomCurve3 形状一致 */
export function sampleCatmullRom(pts: readonly Vec3[], segments: number): Vec3[] {
  if (pts.length <= 1) return pts.map((p) => ({ ...p }));
  const n = pts.length - 1;
  const out: Vec3[] = [];
  for (let i = 0; i <= segments; i++) {
    const u = (i / segments) * n;
    const idx = Math.min(n - 1, Math.floor(u));
    const t = u - idx;
    const p0 = pts[Math.max(0, idx - 1)];
    const p1 = pts[idx];
    const p2 = pts[Math.min(n, idx + 1)];
    const p3 = pts[Math.min(n, idx + 2)];
    const t2 = t * t;
    const t3 = t2 * t;
    const interp = (a: number, b: number, c: number, d: number) =>
      0.5 * (
        (2 * b)
        + (-a + c) * t
        + (2 * a - 5 * b + 4 * c - d) * t2
        + (-a + 3 * b - 3 * c + d) * t3
      );
    out.push({
      x: interp(p0.x, p1.x, p2.x, p3.x),
      y: interp(p0.y, p1.y, p2.y, p3.y),
      z: interp(p0.z, p1.z, p2.z, p3.z),
    });
  }
  return out;
}

/**
 * 固定树干中心线：只与世界高度 y 有关，不随树高缩放。
 * 这样树长高或新增领域时，既有 1 层枝的附着点坐标纹丝不动。
 */
export function trunkCenterAt(y: number): Vec3 {
  return {
    x: 0.085 * Math.sin(y * 0.92),
    y,
    z: 0.045 * Math.cos(y * 0.72),
  };
}

export function treeHeightForDepth(maxDepth: number): number {
  const d = clamp(Math.floor(maxDepth), 0, VISUAL_MAX_DEPTH_3D);
  if (d === 0) return 3.7;
  if (d === 1) return 4.25;
  return 4.25 + (d - 1) * 0.34;
}

export function trunkRadiusForRings(realRings: number): number {
  const r = Math.max(23, Number.isFinite(realRings) ? realRings : 23);
  // 23 圈 → ~0.34；80 圈 → ~0.48；300 圈 → ~0.64；1000+ 圈 → ~0.78
  return clamp(0.32 + Math.log10(Math.max(1, r - 18)) * 0.16, 0.3, 0.8);
}

export interface Tree3DTube {
  readonly domainId: number | null;
  readonly proposalId: number | null;
  readonly isBare: boolean;
  readonly isPending: boolean;
  readonly isRoot: boolean;
  readonly depth: number;
  readonly points: readonly Vec3[];
  readonly radii: readonly number[];
  readonly sides: number;
  readonly b0: number;
  readonly b1: number;
  readonly dist0: number;
}

export interface Tree3DLeafCluster {
  readonly domainId: number | null;
  readonly proposalId: number | null;
  readonly isBud: boolean;
  readonly isPending: boolean;
  readonly position: Vec3;
  readonly direction: Vec3;
  readonly birth: number;
  readonly scale: number;
  readonly hueShift: number;
  readonly swaySeed: number;
}

export interface Tree3DBranchTip {
  readonly domainId: number | null;
  readonly proposalId: number | null;
  readonly name: string;
  readonly depth: number;
  readonly knowledgeCount: number;
  readonly locked: boolean;
  readonly isPending: boolean;
  readonly position: Vec3;
  readonly birth: number;
}

export interface Tree3DRootTip {
  readonly metaId: string;
  readonly name: string;
  readonly metaTerm: string;
  readonly metaDef: string;
  readonly rank: number;
  readonly position: Vec3;
  readonly birth: number;
}

export interface Tree3DLayout {
  readonly height: number;
  readonly trunkRadius: number;
  readonly maxDepth: number;
  readonly writtenCount: number;
  readonly leafClusterCount: number;
  readonly bareTwigCount: number;
  readonly woodTubes: readonly Tree3DTube[];
  readonly pendingTubes: readonly Tree3DTube[];
  readonly rootTubes: readonly Tree3DTube[];
  readonly leaves: readonly Tree3DLeafCluster[];
  readonly branchTips: readonly Tree3DBranchTip[];
  readonly rootTips: readonly Tree3DRootTip[];
}

/**
 * 1 层分枝的正面舒展槽位表（前 12 个整数 ID 直接落到平衡的正面扇区，与样稿 a.png 的 7 枝构图一致；
 * 更高 ID 用黄金角螺旋展开），完全由 domain.id 唯一决定，与数组长度/顺序无关。
 */
const HERO_L1_ANGLES: readonly number[] = [
  0.25, 2.95, -0.72, 2.35, 0.92, 3.72, 1.52, -1.28, 3.35, -0.18, 2.65, 1.98,
];
const HERO_L1_HEIGHTS: readonly number[] = [
  0.08, 0.17, 0.30, 0.42, 0.56, 0.68, 0.88, 0.24, 0.50, 0.74, 0.36, 0.62,
];

function level1ParamsForId(id: number): { attachY: number; az: number; elev: number; len: number; isCrownTop: boolean } {
  const k = Math.abs(Math.floor(id));
  if (k >= 1 && k <= HERO_L1_ANGLES.length) {
    const idx = k - 1;
    const hf = HERO_L1_HEIGHTS[idx];
    const isTop = idx === 6; // 第 7 根枝（id=7）占树冠正顶，呼应样稿 7 枝构图
    return {
      attachY: isTop ? 4.05 : 1.55 + hf * 2.45,
      az: HERO_L1_ANGLES[idx],
      elev: isTop ? 1.38 : lerp(0.24, 1.12, Math.pow(hf, 1.35)),
      len: isTop ? 2.65 : lerp(2.55, 1.75, hf),
      isCrownTop: isTop,
    };
  }
  const u1 = hashUnit(id, 11);
  const u2 = hashUnit(id, 23);
  const hf = 0.06 + u1 * 0.88;
  const az = (k * 2.399963229728653 + 0.5) % (Math.PI * 2);
  return {
    attachY: 1.55 + hf * 2.5,
    az,
    elev: lerp(0.22, 1.18, Math.pow(hf, 1.35)),
    len: lerp(2.45, 1.65, hf) * (0.9 + u2 * 0.2),
    isCrownTop: false,
  };
}

function buildBranchSpline(
  start: Vec3,
  dir: Vec3,
  len: number,
  steps: number,
  rnd: () => number,
  upBias: number,
): Vec3[] {
  const pts: Vec3[] = [{ ...start }];
  let d = vNorm(dir);
  let p = { ...start };
  const bend: Vec3 = {
    x: (rnd() * 2 - 1) * 0.15,
    y: (-0.25 + rnd() * 1.0) * 0.15,
    z: (rnd() * 2 - 1) * 0.15,
  };
  for (let i = 1; i <= steps; i++) {
    d = vNorm({
      x: d.x + bend.x + (rnd() * 2 - 1) * 0.12,
      y: d.y + bend.y + upBias,
      z: d.z + bend.z + (rnd() * 2 - 1) * 0.12,
    });
    p = vAdd(p, vScale(d, len / steps));
    pts.push({ ...p });
  }
  return sampleCatmullRom(pts, steps * 2);
}

/** 过滤已撤回/孤儿/成环节点，得到干净的父子映射（迭代防爆栈） */
function sanitizeDomains(domains: readonly DomainTreeNode[]): {
  active: DomainTreeNode[];
  byId: Map<number, DomainTreeNode>;
  visualDepthOf: Map<number, number>;
} {
  const map = new Map<number, DomainTreeNode>();
  for (const d of domains) {
    if (d.status !== 'withdrawn') map.set(d.id, d);
  }
  const active: DomainTreeNode[] = [];
  const visualDepthOf = new Map<number, number>();
  for (const d of map.values()) {
    // 迭代向上走，检测孤儿或环
    const seen = new Set<number>([d.id]);
    let cur: DomainTreeNode | undefined = d;
    let steps = 0;
    let valid = true;
    while (cur && cur.parent_id !== 0) {
      if (seen.has(cur.parent_id)) { valid = false; break; }
      const p = map.get(cur.parent_id);
      if (!p) { valid = false; break; }
      seen.add(p.id);
      cur = p;
      steps++;
      if (steps > 64) { valid = false; break; }
    }
    if (valid) {
      active.push(d);
      visualDepthOf.set(d.id, Math.min(VISUAL_MAX_DEPTH_3D, steps + 1));
    }
  }
  // 按层浅到深、再按 id 升序构建（仅用于保证父先于子，每根枝的坐标仍只由自身 id 和父枝坐标决定）
  active.sort((a, b) => {
    const da = visualDepthOf.get(a.id) ?? 1;
    const db = visualDepthOf.get(b.id) ?? 1;
    if (da !== db) return da - db;
    return a.id - b.id;
  });
  return { active, byId: map, visualDepthOf };
}

export interface BuildTree3DOptions {
  readonly domains: readonly DomainTreeNode[];
  readonly metaDomains: readonly MetaDomain[];
  readonly proposals?: readonly EnrichedBranchProposal[];
  readonly realRingsCount: number;
  readonly maxDepth: number;
  readonly leafBudget?: number;
}

export function buildTree3DLayout(opts: BuildTree3DOptions): Tree3DLayout {
  const { active, visualDepthOf } = sanitizeDomains(opts.domains);
  const maxDepth = Math.max(0, Math.floor(opts.maxDepth));
  const H = treeHeightForDepth(maxDepth);
  const TR = trunkRadiusForRings(opts.realRingsCount);
  const leafBudget = Math.min(MAX_LEAF_CLUSTERS, Math.max(100, Math.floor(opts.leafBudget ?? MAX_LEAF_CLUSTERS)));

  const woodTubes: Tree3DTube[] = [];
  const pendingTubes: Tree3DTube[] = [];
  const rootTubes: Tree3DTube[] = [];
  const leaves: Tree3DLeafCluster[] = [];
  const branchTips: Tree3DBranchTip[] = [];
  const rootTips: Tree3DRootTip[] = [];

  // ── 1. 树干（固定中心线 trunkCenterAt，按层数向上延伸，粗细看 real_rings） ──
  const trunkSteps = 34;
  const trunkTopY = H * 1.12;
  const trunkPts: Vec3[] = [];
  const trunkRad: number[] = [];
  for (let i = 0; i <= trunkSteps; i++) {
    const t = i / trunkSteps;
    const y = lerp(-0.42, trunkTopY, t);
    trunkPts.push(trunkCenterAt(y));
    const baseR = (TR * (1 - 0.72 * t) + TR * 0.85 * Math.exp(-t * 17)) * (i < 3 ? [0.12, 0.55, 0.88][i] : 1);
    trunkRad.push(Math.max(0.03, baseR));
  }
  woodTubes.push({
    domainId: null,
    proposalId: null,
    isBare: false,
    isPending: false,
    isRoot: false,
    depth: 0,
    points: trunkPts,
    radii: trunkRad,
    sides: 20,
    b0: 0.06,
    b1: 0.3,
    dist0: 6,
  });

  // 树脚板根（7 根，确定性种子）
  {
    const brRnd = mulberry32(101);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + (brRnd() * 0.4 - 0.2);
      const ox = Math.cos(a);
      const oz = Math.sin(a) * 0.8;
      const pts = sampleCatmullRom([
        { x: ox * TR * 0.45, y: TR * 1.7, z: oz * TR * 0.45 },
        { x: ox * TR * 1.15, y: TR * 0.55, z: oz * TR * 1.1 },
        { x: ox * TR * 2.3, y: -0.02, z: oz * TR * 1.7 },
        { x: ox * TR * 3.4, y: -0.3, z: oz * TR * 2.0 },
      ], 9);
      const rad = [0.34, 0.36, 0.35, 0.32, 0.28, 0.24, 0.2, 0.15, 0.1, 0.06].map((x) => x * TR * 1.25);
      woodTubes.push({
        domainId: null,
        proposalId: null,
        isBare: false,
        isPending: false,
        isRoot: false,
        depth: 0,
        points: pts,
        radii: rad,
        sides: 8,
        b0: 0.05,
        b1: 0.12,
        dist0: 5,
      });
    }
  }

  // ── 2. 真实领域分枝（每根枝的骨架完全由自身 id 和父枝骨架唯一决定） ──
  const splineByDomain = new Map<number, { points: Vec3[]; radii: number[]; distEnd: number; birth: number }>();

  // 叶子预算分配：每条知识画一丛，领域少时也丰满（7 枝 ≈ 6,500 簇），多时压进 leafBudget（≤ 60,000）
  const activeCount = active.length;
  const totalKnowledgeEntries = active.reduce((acc, d) => acc + Math.max(1, d.knowledge_count || 0), 0);
  // 基准期望簇数：少时每域 ~900 簇、最多随总词条平滑增长至 leafBudget
  const targetTotalLeaves = activeCount === 0
    ? 0
    : Math.min(leafBudget, Math.max(Math.min(activeCount * 920, 7200), Math.min(leafBudget, totalKnowledgeEntries * 65)));

  // 确定每个领域的细枝层数（领域少时画 3 层细枝让树冠丰满，领域多时压到 1 层保帧率与几何体体量）
  const twigDepthBudget = activeCount <= 16 ? 3 : activeCount <= 80 ? 2 : 1;

  for (const dom of active) {
    const vDepth = visualDepthOf.get(dom.id) ?? 1;
    const rnd = mulberry32(hash32(dom.id, 7919));

    let start: Vec3;
    let dir: Vec3;
    let len: number;
    let baseRad: number;
    let birth: number;
    let dist0: number;

    if (dom.parent_id === 0) {
      const p1 = level1ParamsForId(dom.id);
      start = trunkCenterAt(p1.attachY);
      dir = p1.isCrownTop
        ? vNorm({ x: 0.06, y: 1, z: 0.05 })
        : vNorm({
            x: Math.cos(p1.az) * Math.cos(p1.elev),
            y: Math.sin(p1.elev) + 0.12,
            z: Math.sin(p1.az) * Math.cos(p1.elev) * 0.8,
          });
      len = p1.len;
      baseRad = clamp(0.18 + (1 - (p1.attachY - 1.5) / 3.0) * 0.08, 0.13, 0.28);
      birth = 0.2 + 0.16 * clamp((p1.attachY - 1.2) / 3.2, 0, 1);
      dist0 = 6 + p1.attachY;
    } else {
      const parent = splineByDomain.get(dom.parent_id);
      if (!parent) continue;
      const pm = parent.points.length - 1;
      const attachT = 0.36 + hashUnit(dom.id, 31) * 0.56;
      const pIdx = clamp(Math.round(attachT * pm), 1, pm);
      start = { ...parent.points[pIdx] };
      const pTan = vNorm(vSub(
        parent.points[Math.min(pm, pIdx + 1)],
        parent.points[Math.max(0, pIdx - 1)],
      ));
      const randAxis = vCross(
        { x: hashUnit(dom.id, 41) * 2 - 1, y: hashUnit(dom.id, 43) * 1.4 - 0.3, z: hashUnit(dom.id, 47) * 2 - 1 },
        pTan,
      );
      const safeAxis = vLen(randAxis) > 1e-4 ? vNorm(randAxis) : { x: 0, y: 0, z: 1 };
      const spreadAngle = lerp(0.45, 0.98, hashUnit(dom.id, 53));
      const rotated = vRotAxis(pTan, safeAxis, spreadAngle);
      dir = vNorm({ x: rotated.x, y: Math.max(0.12, rotated.y + 0.15), z: rotated.z * 0.85 });
      const depthShrink = Math.pow(0.74, Math.max(0, vDepth - 2));
      len = lerp(1.05, 1.62, hashUnit(dom.id, 59)) * depthShrink;
      baseRad = Math.max(0.018, parent.radii[pIdx] * lerp(0.58, 0.74, hashUnit(dom.id, 61)));
      birth = Math.min(0.78, parent.birth + 0.06 + 0.08 * attachT);
      dist0 = parent.distEnd * attachT + 2;
    }

    const mainPts = buildBranchSpline(start, dir, len, vDepth === 1 ? 7 : 5, rnd, 0.05 + (vDepth - 1) * 0.012);
    const m = mainPts.length - 1;
    const mainRad = mainPts.map((_, i) => Math.max(0.012, baseRad * (1 - 0.62 * (i / m))));
    const sides = vDepth === 1 ? 11 : vDepth === 2 ? 8 : 5;

    woodTubes.push({
      domainId: dom.id,
      proposalId: null,
      isBare: false,
      isPending: false,
      isRoot: false,
      depth: vDepth,
      points: mainPts,
      radii: mainRad,
      sides,
      b0: birth,
      b1: Math.min(0.86, birth + 0.16),
      dist0,
    });

    splineByDomain.set(dom.id, { points: mainPts, radii: mainRad, distEnd: dist0 + len, birth });

    const tipPos = mainPts[m];
    branchTips.push({
      domainId: dom.id,
      proposalId: null,
      name: dom.name,
      depth: dom.depth,
      knowledgeCount: dom.knowledge_count,
      locked: Boolean(dom.locked),
      isPending: false,
      position: { x: tipPos.x * 1.08, y: tipPos.y, z: tipPos.z },
      birth: Math.min(0.72, birth + 0.25),
    });

    // 生成本领域的植物细枝（只用于视觉茂密和承载叶簇，全部绑定到 dom.id 供拾取）
    const leafAnchors: { pos: Vec3; dir: Vec3; birth: number }[] = [];
    const growTwigs = (
      s: Vec3,
      dVec: Vec3,
      tLen: number,
      tRad: number,
      twigDep: number,
      bStart: number,
      dStart: number,
    ) => {
      const c = buildBranchSpline(s, dVec, tLen, 4, rnd, 0.06);
      const cm = c.length - 1;
      woodTubes.push({
        domainId: dom.id,
        proposalId: null,
        isBare: false,
        isPending: false,
        isRoot: false,
        depth: vDepth + twigDep,
        points: c,
        radii: c.map((_, i) => Math.max(0.008, tRad * (1 - 0.62 * (i / cm)))),
        sides: twigDep === 1 ? 6 : 4,
        b0: bStart,
        b1: Math.min(0.86, bStart + 0.14),
        dist0: dStart,
      });
      if (twigDep < twigDepthBudget) {
        const subK = twigDep === 1 ? (activeCount <= 16 ? 4 : 3) : 2;
        for (let i = 0; i < subK; i++) {
          const tt = i === subK - 1 ? 1 : lerp(0.36, 0.94, (i + rnd() * 0.55) / subK);
          const qi = clamp(Math.round(tt * cm), 0, cm);
          const q = c[qi];
          const tan = vNorm(vSub(c[Math.min(cm, qi + 1)], c[Math.max(0, qi - 1)]));
          const ax = vCross({ x: rnd() * 2 - 1, y: rnd() * 1.4 - 0.4, z: rnd() * 2 - 1 }, tan);
          const safeAx = vLen(ax) > 1e-4 ? vNorm(ax) : { x: 0, y: 1, z: 0 };
          const nd = vRotAxis(tan, safeAx, i === subK - 1 ? lerp(0.06, 0.3, rnd()) : lerp(0.48, 1.02, rnd()));
          growTwigs(q, nd, tLen * lerp(0.54, 0.72, rnd()), tRad * (1 - 0.62 * tt) * 0.7, twigDep + 1, Math.min(0.8, bStart + 0.05 + 0.08 * tt), dStart + tLen * tt);
        }
      }
      if (twigDep >= twigDepthBudget - 1) {
        for (let i = 0; i < 4; i++) {
          const qi = clamp(Math.round(lerp(0.28, 1, rnd()) * cm), 0, cm);
          leafAnchors.push({ pos: c[qi], dir: dVec, birth: Math.min(0.88, bStart + 0.14) });
        }
      }
    };

    const primaryTwigCount = activeCount <= 16 ? 5 : activeCount <= 80 ? 3 : 2;
    for (let i = 0; i < primaryTwigCount; i++) {
      const tt = i === primaryTwigCount - 1 ? 1 : lerp(0.34, 0.94, (i + rnd() * 0.55) / primaryTwigCount);
      const qi = clamp(Math.round(tt * m), 0, m);
      const q = mainPts[qi];
      const tan = vNorm(vSub(mainPts[Math.min(m, qi + 1)], mainPts[Math.max(0, qi - 1)]));
      const ax = vCross({ x: rnd() * 2 - 1, y: rnd() * 1.4 - 0.4, z: rnd() * 2 - 1 }, tan);
      const safeAx = vLen(ax) > 1e-4 ? vNorm(ax) : { x: 0, y: 1, z: 0 };
      const nd = vRotAxis(tan, safeAx, i === primaryTwigCount - 1 ? lerp(0.05, 0.28, rnd()) : lerp(0.48, 1.0, rnd()));
      growTwigs(q, nd, len * lerp(0.5, 0.68, rnd()), mainRad[qi] * 0.72, 1, Math.min(0.76, birth + 0.06 + 0.08 * tt), dist0 + len * tt);
    }

    // 分配本领域叶簇数（按知识词条占比）
    const entryWeight = Math.max(1, dom.knowledge_count || 0);
    const domainLeafTarget = Math.max(
      1,
      Math.min(
        activeCount <= 16 ? 1200 : 400,
        Math.round((entryWeight / Math.max(1, totalKnowledgeEntries)) * targetTotalLeaves),
      ),
    );
    if (leafAnchors.length === 0) leafAnchors.push({ pos: tipPos, dir, birth: 0.75 });
    const leafRnd = mulberry32(hash32(dom.id, 31337));
    const domHueShift = ((dom.id % 5) - 2) * 0.01;
    for (let i = 0; i < domainLeafTarget && leaves.length < leafBudget; i++) {
      const anc = leafAnchors[i % leafAnchors.length];
      const spread = activeCount <= 16 ? 0.34 : 0.26;
      leaves.push({
        domainId: dom.id,
        proposalId: null,
        isBud: false,
        isPending: false,
        position: {
          x: anc.pos.x + (leafRnd() * 2 - 1) * spread,
          y: anc.pos.y + (leafRnd() * 2 - 1) * spread,
          z: anc.pos.z + (leafRnd() * 2 - 1) * spread,
        },
        direction: anc.dir,
        birth: Math.min(0.88, anc.birth + leafRnd() * 0.05),
        scale: lerp(0.28, 0.5, leafRnd()),
        hueShift: domHueShift + lerp(-0.022, 0.016, leafRnd()),
        swaySeed: leafRnd(),
      });
    }
  }

  // ── 3. 待审分叉（半透明嫩枝） ──
  for (const prop of opts.proposals ?? []) {
    if (prop.status !== 'pending') continue;
    const pRnd = mulberry32(hash32(prop.id + 50_000, 997));
    let start: Vec3;
    let dir: Vec3;
    let len: number;
    if (prop.parent_id === 0 || !splineByDomain.has(prop.parent_id)) {
      const p1 = level1ParamsForId(prop.id + 13);
      start = trunkCenterAt(p1.attachY);
      dir = vNorm({
        x: Math.cos(p1.az) * Math.cos(p1.elev),
        y: Math.sin(p1.elev) + 0.14,
        z: Math.sin(p1.az) * Math.cos(p1.elev) * 0.8,
      });
      len = p1.len * 0.75;
    } else {
      const parent = splineByDomain.get(prop.parent_id)!;
      const pm = parent.points.length - 1;
      const qi = clamp(Math.round(lerp(0.55, 0.92, hashUnit(prop.id, 71)) * pm), 0, pm);
      start = { ...parent.points[qi] };
      const tan = vNorm(vSub(parent.points[Math.min(pm, qi + 1)], parent.points[Math.max(0, qi - 1)]));
      const ax = vCross({ x: pRnd() * 2 - 1, y: 0.7, z: pRnd() * 2 - 1 }, tan);
      dir = vRotAxis(tan, vLen(ax) > 1e-4 ? vNorm(ax) : { x: 0, y: 1, z: 0 }, 0.65);
      len = 1.1;
    }
    const pts = buildBranchSpline(start, dir, len, 5, pRnd, 0.07);
    const pm = pts.length - 1;
    pendingTubes.push({
      domainId: null,
      proposalId: prop.id,
      isBare: false,
      isPending: true,
      isRoot: false,
      depth: prop.depth || 1,
      points: pts,
      radii: pts.map((_, i) => Math.max(0.015, 0.07 * (1 - 0.6 * (i / pm)))),
      sides: 7,
      b0: 0.35,
      b1: 0.65,
      dist0: 8,
    });
    const tip = pts[pm];
    branchTips.push({
      domainId: null,
      proposalId: prop.id,
      name: prop.name,
      depth: prop.depth || 1,
      knowledgeCount: prop.initial_knowledge?.length ?? 0,
      locked: false,
      isPending: true,
      position: { x: tip.x * 1.05, y: tip.y, z: tip.z },
      birth: 0.62,
    });
    // 待审嫩枝顶上点几枚嫩芽
    for (let i = 0; i < 6 && leaves.length < leafBudget; i++) {
      const q = pts[clamp(Math.round(lerp(0.55, 1, i / 5) * pm), 0, pm)];
      leaves.push({
        domainId: null,
        proposalId: prop.id,
        isBud: true,
        isPending: true,
        position: { x: q.x + (pRnd() * 2 - 1) * 0.1, y: q.y + (pRnd() * 2 - 1) * 0.1, z: q.z + (pRnd() * 2 - 1) * 0.1 },
        direction: dir,
        birth: 0.65,
        scale: lerp(0.14, 0.22, pRnd()),
        hueShift: -0.04,
        swaySeed: pRnd(),
      });
    }
  }

  // ── 4. 空枝位（12×3^层，近处最多画 40 根带嫩芽的细枝，其余不画） ──
  const occupiedL1Count = active.filter((d) => d.parent_id === 0).length;
  const openL1Slots = Math.max(0, 12 - occupiedL1Count);
  const openChildSlots = Math.min(MAX_BARE_TWIGS - openL1Slots, Math.max(0, active.length * 2));
  const totalBare = Math.min(MAX_BARE_TWIGS, openL1Slots + openChildSlots);
  let bareTwigCount = 0;

  for (let i = 0; i < totalBare; i++) {
    const bRnd = mulberry32(hash32(i + 1, 55555));
    let start: Vec3;
    let dir: Vec3;
    let len: number;
    if (i < openL1Slots) {
      // 放在未占用的第 1 层槽位附近
      const slotIdx = (occupiedL1Count + i) % HERO_L1_ANGLES.length;
      const hf = HERO_L1_HEIGHTS[slotIdx];
      const az = HERO_L1_ANGLES[slotIdx] + (i >= HERO_L1_ANGLES.length ? 0.35 : 0);
      const elev = lerp(0.24, 1.15, Math.pow(hf, 1.35));
      start = trunkCenterAt(1.55 + hf * 2.4);
      dir = vNorm({ x: Math.cos(az) * Math.cos(elev), y: Math.sin(elev) + 0.12, z: Math.sin(az) * Math.cos(elev) * 0.8 });
      len = lerp(1.5, 1.05, hf);
    } else {
      const hostDom = active[(i - openL1Slots) % active.length];
      const host = hostDom ? splineByDomain.get(hostDom.id) : undefined;
      if (!host) continue;
      const hm = host.points.length - 1;
      const qi = clamp(Math.round(lerp(0.45, 0.92, bRnd()) * hm), 0, hm);
      start = { ...host.points[qi] };
      const tan = vNorm(vSub(host.points[Math.min(hm, qi + 1)], host.points[Math.max(0, qi - 1)]));
      const ax = vCross({ x: bRnd() * 2 - 1, y: 0.6, z: bRnd() * 2 - 1 }, tan);
      dir = vRotAxis(tan, vLen(ax) > 1e-4 ? vNorm(ax) : { x: 0, y: 1, z: 0 }, lerp(0.55, 1.05, bRnd()));
      len = lerp(0.65, 1.05, bRnd());
    }
    const pts = buildBranchSpline(start, dir, len, 4, bRnd, 0.06);
    const pm = pts.length - 1;
    woodTubes.push({
      domainId: null,
      proposalId: null,
      isBare: true,
      isPending: false,
      isRoot: false,
      depth: 1,
      points: pts,
      radii: pts.map((_, k) => Math.max(0.008, 0.045 * (1 - 0.65 * (k / pm)))),
      sides: 5,
      b0: 0.28,
      b1: 0.52,
      dist0: 7,
    });
    if (leaves.length < leafBudget) {
      leaves.push({
        domainId: null,
        proposalId: null,
        isBud: true,
        isPending: false,
        position: { ...pts[pm] },
        direction: dir,
        birth: 0.56,
        scale: lerp(0.08, 0.13, bRnd()),
        hueShift: -0.04,
        swaySeed: bRnd(),
      });
    }
    bareTwigCount++;
  }

  // ── 5. 地下根系：根的条数看生效元领域，最近加的排在最上面（贴着土的切面往下扎） ──
  const activeMetas = opts.metaDomains
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m.status === 'active')
    .sort((a, b) => (b.m.updated_at || 0) - (a.m.updated_at || 0) || b.idx - a.idx)
    .map(({ m }) => m);

  const rootSpread = lerp(4.2, 6.2, clamp(maxDepth / VISUAL_MAX_DEPTH_3D, 0, 1));
  const rootCount = Math.max(7, activeMetas.length);
  const totalRootsWithFillers = Math.min(25, rootCount * 2 - 1);

  const growRoot = (
    s: Vec3,
    angInit: number,
    rLen: number,
    rRad: number,
    dep: number,
    bStart: number,
    distStart: number,
    rRnd: () => number,
  ): Vec3[] => {
    const steps = 7;
    let p = { ...s };
    const pts: Vec3[] = [{ ...p }];
    let a = angInit;
    for (let i = 1; i <= steps; i++) {
      a += rRnd() * 0.4 - 0.2;
      a = lerp(a, -Math.PI / 2, 0.03);
      p = {
        x: p.x + Math.cos(a) * (rLen / steps),
        y: Math.min(p.y + Math.sin(a) * (rLen / steps), -0.07),
        z: lerp(p.z, TR * 0.55 + 0.05 + dep * 0.03, 0.5),
      };
      pts.push({ ...p });
    }
    const c = sampleCatmullRom(pts, steps * 3);
    const cm = c.length - 1;
    rootTubes.push({
      domainId: null,
      proposalId: null,
      isBare: false,
      isPending: false,
      isRoot: true,
      depth: dep,
      points: c,
      radii: c.map((_, i) => rRad * Math.pow(1 - i / cm, 0.75) + 0.006),
      sides: dep === 0 ? 9 : 6,
      b0: bStart,
      b1: bStart + 0.14,
      dist0: distStart,
    });
    if (dep < 2) {
      const k = dep === 0 ? 5 : 2;
      for (let i = 0; i < k; i++) {
        const t = lerp(0.18, 0.9, (i + rRnd()) / k);
        const qi = clamp(Math.round(t * cm), 0, cm);
        growRoot(
          c[qi],
          a + (rRnd() < 0.5 ? -1 : 1) * lerp(0.35, 0.85, rRnd()),
          rLen * lerp(0.34, 0.54, rRnd()),
          rRad * (1 - t) * 0.72 + 0.008,
          dep + 1,
          Math.min(bStart + 0.05, 0.3),
          distStart - rLen * t,
          rRnd,
        );
      }
    }
    return c;
  };

  // 为每个生效元领域按新→旧排位：最新的放在最靠近地面（最上方、最外展）的根位置
  const metaSlotOrder: number[] = [];
  {
    const n = activeMetas.length;
    for (let rank = 0; rank < n; rank++) {
      // 左右交替：rank 0 → 最左上方，rank 1 → 最右上方，往中间向下排
      const pair = Math.floor(rank / 2);
      const isRight = rank % 2 === 1;
      const frac = n <= 1 ? 0.5 : isRight ? 1 - pair / Math.max(1, n - 1) : pair / Math.max(1, n - 1);
      metaSlotOrder.push(frac);
    }
  }

  for (let i = 0; i < totalRootsWithFillers; i++) {
    const t = totalRootsWithFillers <= 1 ? 0.5 : i / (totalRootsWithFillers - 1);
    const isHero = i % 2 === 0;
    const rRnd = mulberry32(hash32(i + 1, 7777));
    const ang = lerp(-Math.PI + 0.2, -0.2, t);
    const edgeK = Math.abs(t - 0.5) * 2;
    const rLen = lerp(1.5, rootSpread, edgeK) * (isHero ? 1 : 0.72);
    growRoot(
      { x: (t - 0.5) * TR * 1.5, y: 0.05 - Math.abs(t - 0.5) * 0.1, z: TR * 0.55 },
      ang,
      rLen,
      TR * (isHero ? 0.36 : 0.24),
      0,
      0,
      6,
      rRnd,
    );
  }

  // 生成生效元领域标签锚点（最新排在最上方：y 从 -0.75 向下排开）
  activeMetas.forEach((meta, rank) => {
    const frac = metaSlotOrder[rank] ?? 0.5;
    const sideX = (frac - 0.5) * 2; // [-1, 1]
    const row = Math.floor(rank / 2);
    const x = sideX * lerp(1.6, rootSpread * 0.92, Math.abs(sideX));
    const y = -0.62 - row * 0.48;
    rootTips.push({
      metaId: meta.id,
      name: meta.name,
      metaTerm: meta.meta_term,
      metaDef: meta.meta_def,
      rank,
      position: { x, y, z: TR * 0.65 },
      birth: 0.1,
    });
  });

  return {
    height: H,
    trunkRadius: TR,
    maxDepth,
    writtenCount: active.length,
    leafClusterCount: leaves.length,
    bareTwigCount,
    woodTubes,
    pendingTubes,
    rootTubes,
    leaves,
    branchTips,
    rootTips,
  };
}

export interface Tree3DBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
}

export interface Tree3DCameraFrame {
  readonly camY: number;
  readonly camDist: number;
  readonly eyeYOffset: number;
}

export interface ProjectedBounds2D {
  /** 树顶离画面上边的比例（0 = 顶边，0.06 = 距顶 6%） */
  readonly topFrac: number;
  /** 根尖离画面上边的比例（1 = 底边，<= 1 表示根尖在画面内） */
  readonly bottomFrac: number;
  readonly leftFrac: number;
  readonly rightFrac: number;
}

/** 计算整棵立体树（树干、所有枝、待审嫩枝、叶冠与地下根系）的实际 3D 包围盒（含世界 z 偏移与风摆安全余量） */
export function computeTree3DBounds(layout: Tree3DLayout): Tree3DBounds {
  const treeZ = 0.55 - layout.trunkRadius * 0.55;
  let minX = -layout.trunkRadius;
  let maxX = layout.trunkRadius;
  let minY = -1.2;
  let maxY = Math.max(2.6, layout.height);
  let minZ = treeZ - layout.trunkRadius;
  let maxZ = treeZ + layout.trunkRadius;

  const expand = (x: number, y: number, z: number, pad = 0) => {
    if (x - pad < minX) minX = x - pad;
    if (x + pad > maxX) maxX = x + pad;
    if (y - pad < minY) minY = y - pad;
    if (y + pad > maxY) maxY = y + pad;
    if (z - pad < minZ) minZ = z - pad;
    if (z + pad > maxZ) maxZ = z + pad;
  };

  for (const list of [layout.woodTubes, layout.pendingTubes, layout.rootTubes]) {
    for (const tube of list) {
      for (let i = 0; i < tube.points.length; i++) {
        const p = tube.points[i];
        const r = tube.radii[i] ?? 0.05;
        expand(p.x, p.y, p.z + treeZ, r);
      }
    }
  }
  for (const l of layout.leaves) {
    // 叶片平面有 1.0 单位高度并随风轻摆，留出 1.15 倍尺度包住最外侧叶尖
    expand(l.position.x, l.position.y, l.position.z + treeZ, l.scale * 1.15);
  }
  for (const rt of layout.rootTips) {
    expand(rt.position.x, rt.position.y, rt.position.z + treeZ, 0.35);
  }

  return {
    minX: minX - 0.3,
    maxX: maxX + 0.3,
    minY: minY - 0.18,
    maxY: maxY + 0.35,
    minZ: minZ - 0.25,
    maxZ: maxZ + 0.25,
  };
}

/** 纯数学透视投影：将 3D 包围盒 8 个顶点按与 Three.js PerspectiveCamera 一致的相机矩阵投影到视口 [0..1] */
export function projectTree3DBounds(
  bounds: Tree3DBounds,
  frame: Tree3DCameraFrame,
  aspect: number,
  fovDeg = 34,
): ProjectedBounds2D {
  const safeAspect = Math.max(0.5, aspect);
  const ex = 0;
  const ey = frame.camY + frame.eyeYOffset;
  const ez = frame.camDist;
  const fx = -ex;
  const fy = frame.camY - ey;
  const fz = -ez;
  const fl = Math.hypot(fx, fy, fz) || 1;
  const fwdX = fx / fl;
  const fwdY = fy / fl;
  const fwdZ = fz / fl;
  // right = normalize(cross(fwd, (0,1,0))) -> (1, 0, 0) since fwdX === 0 and fwdZ < 0
  const rightX = 1;
  const upY = -fwdZ;
  const upZ = fwdY;

  const tanHalfV = Math.tan(((fovDeg * Math.PI) / 180) / 2);
  const tanHalfH = tanHalfV * safeAspect;

  let topFrac = Infinity;
  let bottomFrac = -Infinity;
  let leftFrac = Infinity;
  let rightFrac = -Infinity;

  for (const x of [bounds.minX, bounds.maxX]) {
    for (const y of [bounds.minY, bounds.maxY]) {
      for (const z of [bounds.minZ, bounds.maxZ]) {
        const dx = x - ex;
        const dy = y - ey;
        const dz = z - ez;
        const cz = dx * fwdX + dy * fwdY + dz * fwdZ;
        if (cz <= 0.1) {
          topFrac = -1;
          bottomFrac = 2;
          leftFrac = -1;
          rightFrac = 2;
          continue;
        }
        const cx = dx * rightX;
        const cy = dy * upY + dz * upZ;
        const ndcX = cx / (cz * tanHalfH);
        const ndcY = cy / (cz * tanHalfV);
        const sx = 0.5 + ndcX * 0.5;
        const sy = 0.5 - ndcY * 0.5;
        if (sy < topFrac) topFrac = sy;
        if (sy > bottomFrac) bottomFrac = sy;
        if (sx < leftFrac) leftFrac = sx;
        if (sx > rightFrac) rightFrac = sx;
      }
    }
  }
  return { topFrac, bottomFrac, leftFrac, rightFrac };
}

/**
 * 照整棵树的实际 3D 包围盒定镜头（FIRST-163）：
 *   · 树顶离画面上边严格 >= 8%（留出右上角控制条与风摆余量，始终 >= 6% 红线）；
 *   · 根尖严格落在画面内（bottomFrac <= 0.97）；
 *   · 树冠左右不裁边（leftFrac >= 0.04, rightFrac <= 0.96）；
 *   · 适配 1366×768、1093×614 及第 0～10 层全规模。
 */
export function computeTree3DCameraFrame(
  bounds: Tree3DBounds,
  aspect: number,
  fovDeg = 34,
  opts?: { topMargin?: number; bottomMargin?: number; sideMargin?: number },
): Tree3DCameraFrame {
  const safeAspect = Math.max(0.5, aspect);
  const topMargin = opts?.topMargin ?? 0.085;
  const bottomMargin = opts?.bottomMargin ?? 0.035;
  const sideMargin = opts?.sideMargin ?? 0.05;
  const eyeYOffset = 0.35;
  const tanHalfV = Math.tan(((fovDeg * Math.PI) / 180) / 2);
  const tanHalfH = tanHalfV * safeAspect;

  const spanY = Math.max(4, bounds.maxY - bounds.minY);
  const midY = (bounds.minY + bounds.maxY) * 0.5;
  const maxAbsX = Math.max(Math.abs(bounds.minX), Math.abs(bounds.maxX), 2.5);
  const frontZ = Math.max(0, bounds.maxZ);

  const availV = Math.max(0.5, 1 - topMargin - bottomMargin);
  const availH = Math.max(0.5, 1 - 2 * sideMargin);
  const distV = (spanY * 0.5) / (availV * tanHalfV) + frontZ + 0.6;
  const distH = maxAbsX / (availH * tanHalfH) + frontZ + 0.6;
  let camDist = Math.max(18.5, distV, distH);

  // 让包围盒上下两端分别贴合 topMargin 与 1 - bottomMargin
  const biasV = (topMargin - bottomMargin) * 0.5;
  let camY = midY + biasV * (2 * Math.max(8, camDist - frontZ * 0.5) * tanHalfV);

  // 迭代精调，确保透视畸变下 8 个角点全部严格满足边距
  for (let iter = 0; iter < 6; iter++) {
    const proj = projectTree3DBounds(bounds, { camY, camDist, eyeYOffset }, safeAspect, fovDeg);
    const needTop = topMargin - proj.topFrac;
    const needBot = proj.bottomFrac - (1 - bottomMargin);
    const needSide = Math.max(sideMargin - proj.leftFrac, proj.rightFrac - (1 - sideMargin));

    if (needTop <= 0.002 && needBot <= 0.002 && needSide <= 0.002) break;

    const effH = 2 * Math.max(8, camDist - frontZ * 0.5) * tanHalfV;
    if (needTop > 0 && needBot <= 0) {
      // 树顶偏高、底部尚有余量：轻微抬高镜头中心把树往下移
      const shift = Math.min(needTop + 0.005, (1 - bottomMargin - proj.bottomFrac) * 0.65);
      if (shift > 0.001) camY += shift * effH;
    }
    const projAfterShift = projectTree3DBounds(bounds, { camY, camDist, eyeYOffset }, safeAspect, fovDeg);
    const vSpanActual = projAfterShift.bottomFrac - projAfterShift.topFrac;
    const hSpanActual = projAfterShift.rightFrac - projAfterShift.leftFrac;
    const scaleV = vSpanActual > availV ? vSpanActual / availV : 1;
    const scaleH = hSpanActual > availH ? hSpanActual / availH : 1;
    const grow = Math.max(scaleV, scaleH);
    if (grow > 1.001) {
      camDist = frontZ + (camDist - frontZ) * (grow + 0.015);
      // 重置垂直偏置以对称贴合上下边距
      const p2 = projectTree3DBounds(bounds, { camY, camDist, eyeYOffset }, safeAspect, fovDeg);
      const centerErr = ((p2.topFrac + p2.bottomFrac) * 0.5) - ((topMargin + (1 - bottomMargin)) * 0.5);
      camY -= centerErr * (2 * Math.max(8, camDist - frontZ * 0.5) * tanHalfV);
    } else {
      const centerErr = ((projAfterShift.topFrac + projAfterShift.bottomFrac) * 0.5) - ((topMargin + (1 - bottomMargin)) * 0.5);
      camY -= centerErr * (2 * Math.max(8, camDist - frontZ * 0.5) * tanHalfV);
    }
  }

  return { camY, camDist, eyeYOffset };
}

export interface ScreenLabelInput {
  readonly key: string;
  readonly domainId: number | null;
  readonly proposalId: number | null;
  readonly text: string;
  readonly depth: number;
  readonly isHighlighted: boolean;
  readonly isHovered: boolean;
  readonly isPending: boolean;
  readonly isNearPointer?: boolean;
  readonly x: number;
  readonly y: number;
  readonly z: number; // NDC z，越小越靠前
  readonly width: number;
  readonly height: number;
}

export interface PlacedScreenLabel extends ScreenLabelInput {
  readonly left: number;
  readonly top: number;
  readonly leaderDistance: number;
  readonly needsLeader: boolean;
}

export const LEADER_LINE_THRESHOLD_PX = 24;
export const ZOOM_IN_LABEL_THRESHOLD = 0.78;
export const POINTER_NEAR_RADIUS_PX = 128;

/**
 * 枝多时避免名字飘在树外（FIRST-163）：
 *   · 默认（未放大、未搜索）只标第 1 层的枝、待审分叉、当前悬停/选中以及鼠标附近（128px 内）的枝；
 *   · 滚轮放大（zoomScale <= 0.78）或搜索命中时，才把更深层的枝放进候选池。
 */
export function filterVisible3DLabels(
  items: readonly ScreenLabelInput[],
  opts: {
    zoomScale: number;
    hasSearch: boolean;
    pointerX: number | null;
    pointerY: number | null;
    nearRadiusPx?: number;
  },
): ScreenLabelInput[] {
  const zoomedIn = opts.zoomScale <= ZOOM_IN_LABEL_THRESHOLD;
  const nearR = opts.nearRadiusPx ?? POINTER_NEAR_RADIUS_PX;
  const hasPtr = opts.pointerX !== null && opts.pointerY !== null;
  const out: ScreenLabelInput[] = [];
  for (const item of items) {
    const isNear = hasPtr
      ? Math.hypot(item.x - opts.pointerX!, item.y - opts.pointerY!) <= nearR
      : Boolean(item.isNearPointer);
    const keep = item.depth <= 1
      || item.isPending
      || item.isHovered
      || item.isHighlighted
      || isNear
      || zoomedIn;
    if (!keep) continue;
    // 搜索态下优先聚焦命中项与第 1 层/悬停项，不让未命中的深层枝抢位
    if (opts.hasSearch && item.depth > 1 && !item.isHighlighted && !item.isHovered && !isNear && !zoomedIn) continue;
    out.push(isNear === Boolean(item.isNearPointer) ? item : { ...item, isNearPointer: isNear });
  }
  return out;
}

/**
 * 立体树 2D 屏幕名字排布：
 *   · 最多同时标 24 个；
 *   · 互不重叠；
 *   · 不盖在树干正中带（[trunkX - trunkHalfW, trunkX + trunkHalfW] × [trunkTopY, groundY]）；
 *   · 优先展示悬停/搜索命中/待审/鼠标附近/第 1 层领域；
 *   · 计算标签中心到枝锚点的距离，超过 24px 标记 needsLeader 供细引线绘制。
 */
export function layout3DDomainLabels(
  items: readonly ScreenLabelInput[],
  viewportW: number,
  viewportH: number,
  trunkBand: { centerX: number; halfW: number; topY: number; bottomY: number },
  maxLabels = MAX_VISIBLE_DOMAIN_LABELS,
): PlacedScreenLabel[] {
  const limit = Math.min(MAX_VISIBLE_DOMAIN_LABELS, Math.max(0, maxLabels));
  const sorted = [...items].sort((a, b) => {
    const score = (x: ScreenLabelInput) =>
      (x.isHovered ? 4000 : 0)
      + (x.isHighlighted ? 2000 : 0)
      + (x.isPending ? 1500 : 0)
      + (x.isNearPointer ? 1100 : 0)
      + (x.depth <= 1 ? 800 : Math.max(0, 600 - x.depth * 80))
      - x.z * 50;
    return score(b) - score(a);
  });

  const placed: PlacedScreenLabel[] = [];
  const padX = 6;
  const padY = 4;
  const minTop = 58;
  const maxBottom = Math.max(minTop + 40, trunkBand.bottomY - 12);

  const hitsTrunk = (l: number, t: number, w: number, h: number) => {
    const r = l + w;
    const b = t + h;
    if (b < trunkBand.topY || t > trunkBand.bottomY) return false;
    return r > trunkBand.centerX - trunkBand.halfW && l < trunkBand.centerX + trunkBand.halfW;
  };

  const overlapsAny = (l: number, t: number, w: number, h: number) =>
    placed.some((p) => !(l + w + padX <= p.left || l >= p.left + p.width + padX || t + h + padY <= p.top || t >= p.top + p.height + padY));

  for (const item of sorted) {
    if (placed.length >= limit) break;
    if (item.x < -80 || item.x > viewportW + 80 || item.y < -40 || item.y > viewportH + 40) continue;

    let left = clamp(item.x - item.width / 2, 8, Math.max(8, viewportW - item.width - 8));
    let top = clamp(item.y - item.height / 2, minTop, Math.max(minTop, maxBottom - item.height));

    // 若落在树干正中带，先水平推到树干左或右侧
    if (hitsTrunk(left, top, item.width, item.height)) {
      const pushRight = item.x >= trunkBand.centerX;
      const candRight = trunkBand.centerX + trunkBand.halfW + 8;
      const candLeft = trunkBand.centerX - trunkBand.halfW - 8 - item.width;
      if (pushRight && candRight + item.width <= viewportW - 8) left = candRight;
      else if (candLeft >= 8) left = candLeft;
      else if (candRight + item.width <= viewportW - 8) left = candRight;
    }

    let okSpot = !overlapsAny(left, top, item.width, item.height) && !hitsTrunk(left, top, item.width, item.height);
    if (!okSpot) {
      // 尝试由近到远的错开偏移位，确保窄视口下 7 根枝全标出同时尽量贴近所属枝条
      const shifts = [
        [0, -26], [0, 26], [-48, -22], [48, -22], [-48, 22], [48, 22],
        [0, -52], [0, 52], [-86, 0], [86, 0], [-86, -30], [86, -30],
        [-86, 30], [86, 30], [0, -78], [0, 78],
        [118, -16], [118, 16], [-118, -16], [-118, 16],
      ];
      for (const [dx, dy] of shifts) {
        const cl = clamp(left + dx, 8, Math.max(8, viewportW - item.width - 8));
        const ct = clamp(top + dy, minTop, Math.max(minTop, maxBottom - item.height));
        if (!hitsTrunk(cl, ct, item.width, item.height) && !overlapsAny(cl, ct, item.width, item.height)) {
          left = cl;
          top = ct;
          okSpot = true;
          break;
        }
      }
    }
    if (okSpot) {
      const cx = left + item.width * 0.5;
      const cy = top + item.height * 0.5;
      const leaderDistance = Math.hypot(cx - item.x, cy - item.y);
      placed.push({
        ...item,
        left,
        top,
        leaderDistance,
        needsLeader: leaderDistance > LEADER_LINE_THRESHOLD_PX,
      });
    }
  }
  return placed;
}
