/**
 * 知识树「正面看」纯计算模块（零 DOM 依赖，确定性可单测）：
 *   · 骨架按公式三分枝（12×3^层）、二分根（55×2^层），画到第 6 层细度为止；
 *   · 真实已写领域按层级占位（第 1 层占主枝，子领域占父枝分叉，超 12 主枝或超 3 子枝自动多分一叉）；
 *   · 同数据两次调用输出完全一致（固定种子 LCG）；
 *   · 内置自适应细度档位（lod 0/1/2），保证 2,000 个领域时单帧投影远低于 16ms。
 */
import type { DomainTreeNode, EnrichedBranchProposal, MetaDomain } from '../../knowledge-tree-api';

export const VISUAL_MAX_DEPTH = 6;
export const BASE_MAIN_BRANCHES = 12;
export const BASE_MAIN_ROOTS = 55;
export const BRANCH_LENGTHS = [86, 60, 46, 37, 30, 25, 21] as const;
export const ROOT_LENGTHS = [70, 42, 30, 24, 20, 17, 14] as const;
export const LEAF_COUNTS = [17, 12, 8, 4, 2, 1, 1] as const;
export const LEAF_SIZES = [17, 16, 15, 13.5, 12.5, 12.5, 10.5] as const;

export type Vec3 = readonly [number, number, number];

export interface BranchSlot {
  /** 层索引：0=主枝（对应第 1 层领域），1..6=逐级三分枝 */
  readonly level: number;
  /** 在本层数组里的下标 */
  readonly index: number;
  /** 上一层父枝下标（主枝为 -1） */
  readonly parentIndex: number;
  /** 主枝在树干上的挂接高度比例（0.5..1） */
  readonly at: number;
  /** 单位方向向量 */
  readonly v: Vec3;
  /** 长度倍率 */
  readonly l: number;
  /** 确定性随机相位（用于风摆和叶片排布） */
  readonly f: number;
  /** 占住这根枝的真实领域编号（null 表示光枝） */
  domainId: number | null;
  /** 占住这根枝的领域名字 */
  domainName: string;
  /** 占住这根枝的领域层级（1..N） */
  domainDepth: number;
  /** 该领域（含被归并到第 6 层的深层后代）词条总数，决定叶片疏密 */
  knowledgeCount: number;
  /** 该领域在按时间排序列表中的顺序（用于「从种子长起」重放，-1 表示光枝） */
  chronoOrder: number;
  /** 领域原始建立时间戳 */
  createdAt: number;
  /** 是否已锁定（管理员加锁） */
  locked: boolean;
  /** 待审分叉编号（非 null 时为虚线待审嫩枝，不计入真长出领域与年轮） */
  proposalId: number | null;
  /** 是否超出默认 12/3 架子额外分出来的叉 */
  readonly extraFork: boolean;
}

export const MAX_META_ROOT_LABELS = 12;

export interface RootSlot {
  readonly level: number;
  readonly index: number;
  readonly parentIndex: number;
  readonly v: Vec3;
  readonly l: number;
  /** 绑定到主根的系统元领域信息（按生效元领域数量动态分配，最多 12 个） */
  metaId: string;
  metaLabel: string;
  metaTerm: string;
  metaDef: string;
  metaSide: '' | 'left' | 'right';
  metaOrder: number;
  metaOverflowCount: number;
  readonly featured: boolean;
}

export interface FrontTreeModel {
  /** 视觉渲染层级上限（0..6） */
  readonly visualDepth: number;
  /** 服务端真实最大深度 */
  readonly actualMaxDepth: number;
  /** 树枝骨架：levels[0..visualDepth] */
  readonly branches: BranchSlot[][];
  /** 根系骨架：levels[0..visualDepth] */
  readonly roots: RootSlot[][];
  /** 按真实建立时间（created_at asc, id asc）排好序的领域序列，供重放使用 */
  readonly chronological: readonly {
    readonly id: number;
    readonly name: string;
    readonly depth: number;
    readonly knowledgeCount: number;
    readonly createdAt: number;
  }[];
  /** 每个领域对应的父领域编号，用于选中后点亮从根到它的一路 */
  readonly parentMap: ReadonlyMap<number, number>;
  /** 真实已写领域总数 */
  readonly writtenCount: number;
  /** 被映射到枝上的领域数（含被归并到第 6 层的更深领域） */
  readonly domainToSlot: ReadonlyMap<number, { readonly level: number; readonly index: number }>;
}

export interface ProjectedBranch {
  readonly level: number;
  readonly index: number;
  readonly domainId: number | null;
  readonly proposalId: number | null;
  readonly domainName: string;
  readonly domainDepth: number;
  readonly knowledgeCount: number;
  readonly locked: boolean;
  readonly occupied: boolean;
  readonly sproutScale: number;
  readonly x0: number;
  readonly y0: number;
  readonly xm: number;
  readonly ym: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly f: number;
}

export interface ProjectedRoot {
  readonly level: number;
  readonly x0: number;
  readonly y0: number;
  readonly xm: number;
  readonly ym: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly metaId: string;
  readonly metaLabel: string;
  readonly metaTerm: string;
  readonly metaDef: string;
  readonly metaSide: '' | 'left' | 'right';
  readonly metaOrder: number;
  readonly metaOverflowCount: number;
  readonly featured: boolean;
}

export interface MetaRootLabelBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly textX: number;
  readonly textY: number;
  readonly align: 'left' | 'right';
  readonly fontSize: number;
  readonly label: string;
  readonly metaId: string;
  readonly metaTerm: string;
  readonly metaDef: string;
  readonly isOverflow: boolean;
  readonly overflowCount: number;
  readonly side: 'left' | 'right';
  readonly order: number;
}

export interface ProjectedFrontTree {
  readonly width: number;
  readonly height: number;
  readonly cx: number;
  readonly gy: number;
  readonly scale: number;
  readonly baseHeight: number;
  readonly trunkHalfWidth: number;
  readonly crownRadius: number;
  /** 树冠屏幕包围盒（含叶片余量），用于校验占屏比例 */
  readonly crownTopY: number;
  readonly crownLeftX: number;
  readonly crownRightX: number;
  readonly canopyWidth: number;
  readonly lod: 0 | 1 | 2;
  readonly branches: ProjectedBranch[][];
  readonly roots: ProjectedRoot[][];
  /** 按 Z 从前到后排好的已写领域枝段，供指针命中测试 */
  readonly hitTargets: readonly ProjectedBranch[];
}

export interface ProjectInput {
  readonly width: number;
  readonly height: number;
  readonly depthVal: number;
  readonly ringsValue: number;
  readonly angle: number;
  readonly time: number;
  readonly reducedMotion: boolean;
  readonly lod: 0 | 1 | 2;
  /** 风力系数（默认 0.25，刮风 1.9），驱动枝叶摆幅 */
  readonly windStrength?: number;
  /** 若给数值，仅 chronoOrder < visibleChronoCount 的领域长出叶子与枝段（用于「从种子长起」重放） */
  readonly visibleChronoCount?: number;
  /** 新建领域刚抽芽的进度表（domainId -> 0..1） */
  readonly sproutProgress?: ReadonlyMap<number, number>;
  /** 上一帧缩放（平滑过渡用，0 表示直接贴合目标缩放） */
  readonly prevScale?: number;
  readonly dt?: number;
}

export type WeatherKind = 'sun' | 'cloud' | 'rain' | 'wind' | 'snow';
export type WeatherSelection = 'auto' | WeatherKind;
export type TimeSpeed = 0 | 1 | 2 | 5 | 10 | 30;
export type MotionOverride = 'auto' | 'play' | 'pause';

export const STORAGE_MOTION_KEY = 'wm.ktree.motion';

/** 单一裁定：系统减少动效设置 + 用户在本浏览器的选择，决定当前是否停画 */
export function resolveReducedMotion(systemReduced: boolean, override: MotionOverride): boolean {
  if (override === 'play') return false;
  if (override === 'pause') return true;
  return systemReduced;
}

export interface Level1BranchLabelBox {
  readonly domainId: number;
  readonly domainName: string;
  readonly text: string;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly cx: number;
  readonly cy: number;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly highlighted: boolean;
}

export interface WeatherParams {
  cloud: number;
  rain: number;
  snow: number;
  wind: number;
}

export const WEATHER_PRESETS: Readonly<Record<WeatherKind, Readonly<WeatherParams>>> = {
  sun: { cloud: 0.08, rain: 0, snow: 0, wind: 0.2 },
  cloud: { cloud: 0.75, rain: 0, snow: 0, wind: 0.4 },
  rain: { cloud: 1, rain: 1, snow: 0, wind: 0.6 },
  wind: { cloud: 0.4, rain: 0, snow: 0, wind: 1.9 },
  snow: { cloud: 0.9, rain: 0, snow: 1, wind: 0.3 },
};

export const WEATHER_LABELS: Readonly<Record<WeatherSelection, string>> = {
  auto: '自己变',
  sun: '晴',
  cloud: '多云',
  rain: '下雨',
  wind: '刮风',
  snow: '下雪',
};

export const TIME_SPEEDS: readonly TimeSpeed[] = [0, 1, 2, 5, 10, 30];

export interface DynamicScenePalette {
  readonly sky: readonly [string, string, string];
  readonly sun: string;
  readonly moon: string;
  readonly cloud: string;
  readonly hill: readonly [string, string];
  readonly grass: string;
  readonly soil: readonly [string, string];
  readonly bark: readonly [string, string, string];
  readonly bare: string;
  readonly leaf: readonly [string, string, string, string, string];
  readonly root: readonly [string, string];
  readonly wood: string;
  readonly ringLine: string;
  readonly figure: string;
  readonly rainColor: string;
  readonly snowColor: string;
  readonly nightness: number;
  readonly glow: number;
  readonly labelInk: string;
  readonly labelBg: string;
  readonly labelBorder: string;
  readonly rootLabelInk: string;
  readonly rootLabelBg: string;
  readonly highlight: string;
  readonly highlightGlow: string;
}

export const clamp = (x: number, a = 0, b = 1): number => Math.max(a, Math.min(b, x));
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export const easeOutCubic = (t: number): number => 1 - ((1 - clamp(t)) ** 3);

function createRng(seed = 11) {
  let sd = seed >>> 0;
  const rnd = (): number => {
    sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0;
    return sd / 4294967296;
  };
  const range = (a: number, b: number): number => a + (b - a) * rnd();
  return { rnd, range };
}

function norm(v: readonly [number, number, number]): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

/** 根据父枝方向向量按角度偏移生成一根新的子枝方向 */
function forkDirection(parentV: Vec3, theta: number, spread: number, upBias: number): Vec3 {
  const ref: Vec3 = Math.abs(parentV[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = norm(cross(parentV, ref));
  const w = cross(parentV, u);
  const cs = Math.cos(spread);
  const sn = Math.sin(spread);
  const ct = Math.cos(theta);
  const st = Math.sin(theta);
  return norm([
    parentV[0] * cs + (u[0] * ct + w[0] * st) * sn,
    parentV[1] * cs + (u[1] * ct + w[1] * st) * sn + upBias,
    parentV[2] * cs + (u[2] * ct + w[2] * st) * sn,
  ]);
}

/** 按生效元领域数量在正面视角左右均分挑选主根（左 ceil(n/2) 个、右 floor(n/2) 个，自上而下排布） */
function pickMetaRootIndices(
  level0: readonly { v: Vec3 }[],
  leftCount: number,
  rightCount: number,
): { left: number[]; right: number[] } {
  const buildTargets = (count: number, sign: -1 | 1): [number, number][] => {
    const out: [number, number][] = [];
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 0.35 : i / (count - 1);
      const tx = sign * mix(0.88, 0.34, t);
      const ty = mix(-0.22, -0.82, t);
      out.push([tx, ty]);
    }
    return out;
  };
  const used = new Set<number>();
  const pickSide = (targets: readonly [number, number][]): number[] => {
    const picked: number[] = [];
    for (const [tx, ty] of targets) {
      let bestIdx = -1;
      let bestScore = Infinity;
      for (let i = 0; i < level0.length; i++) {
        if (used.has(i)) continue;
        const [vx, vy, vz] = level0[i].v;
        const dx = vx - tx;
        const dy = vy - ty;
        const score = dx * dx * 3.2 + dy * dy * 1.4 + (vz < -0.15 ? 0.45 : 0);
        if (score < bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) {
        used.add(bestIdx);
        picked.push(bestIdx);
      }
    }
    return picked;
  };
  return {
    left: pickSide(buildTargets(leftCount, -1)),
    right: pickSide(buildTargets(rightCount, 1)),
  };
}

/** 构建确定性 3D 骨架并将真实领域绑定到枝位（pendingProposals 以虚线嫩枝挂在父枝下，不计入 writtenCount 与年轮） */
export function buildFrontTreeModel(
  domains: readonly DomainTreeNode[],
  metaDomains: readonly MetaDomain[],
  maxDepth: number,
  proposals: readonly EnrichedBranchProposal[] = [],
): FrontTreeModel {
  const actualMaxDepth = Math.max(0, maxDepth);
  const pendingProps = proposals.filter((p) => p.status === 'pending');
  const maxPropLevel = pendingProps.reduce((m, p) => {
    const lv = Math.max(0, (Number.isFinite(p.depth) ? p.depth : 1) - 1);
    return Math.max(m, Math.min(VISUAL_MAX_DEPTH, lv));
  }, 0);
  const visualDepth = Math.min(VISUAL_MAX_DEPTH, Math.max(actualMaxDepth, maxPropLevel));
  const { rnd, range } = createRng(11);

  // 1. 构建 12 × 3^k 枝骨架（只建到 visualDepth，节省内存与计算）
  const branches: BranchSlot[][] = [];
  const level0Branches: BranchSlot[] = [];
  for (let i = 0; i < BASE_MAIN_BRANCHES; i++) {
    const t = (i + 0.5) / BASE_MAIN_BRANCHES;
    const el = mix(0.12, 1.42, t ** 0.8);
    const az = i * 2.39996 + 0.5;
    rnd(); // 保持与原样稿 LCG 步进一致
    level0Branches.push({
      level: 0,
      index: i,
      parentIndex: -1,
      at: mix(0.5, 1, t ** 0.7),
      v: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)],
      l: mix(1.12, 0.92, t),
      f: (i * 0.61803) % 6.2832,
      domainId: null,
      domainName: '',
      domainDepth: 0,
      knowledgeCount: 0,
      chronoOrder: -1,
      createdAt: 0,
      locked: false,
      proposalId: null,
      extraFork: false,
    });
  }
  branches.push(level0Branches);

  const childrenOfBranch = new Map<string, number[]>();
  const keyOf = (lv: number, idx: number) => `${lv}:${idx}`;

  for (let k = 1; k <= visualDepth; k++) {
    const prev = branches[k - 1];
    const cur: BranchSlot[] = [];
    for (let pi = 0; pi < prev.length; pi++) {
      const p = prev[pi];
      const o = range(0, 6.28);
      const kids: number[] = [];
      for (let i = 0; i < 3; i++) {
        const th = o + (i * 6.2832) / 3 + range(-0.35, 0.35);
        const s = 0.56 * range(0.65, 1.3);
        const l = range(0.78, 1.2);
        rnd(); // 对齐样稿 h 步进
        const f = range(0, 6.28);
        const idx = cur.length;
        cur.push({
          level: k,
          index: idx,
          parentIndex: pi,
          at: 0,
          v: forkDirection(p.v, th, s, 0.07),
          l,
          f,
          domainId: null,
          domainName: '',
          domainDepth: 0,
          knowledgeCount: 0,
          chronoOrder: -1,
          createdAt: 0,
          locked: false,
          proposalId: null,
          extraFork: false,
        });
        kids.push(idx);
      }
      childrenOfBranch.set(keyOf(k - 1, pi), kids);
    }
    branches.push(cur);
  }

  // 2. 构建 55 × 2^k 根系骨架（使用独立种子保证不随枝层变化漂移）
  const rootRng = createRng(2029);
  const roots: RootSlot[][] = [];
  const level0Roots: RootSlot[] = [];
  for (let i = 0; i < BASE_MAIN_ROOTS; i++) {
    const az = i * 2.39996;
    const el = -mix(0.06, 1.1, (((i * 7) % BASE_MAIN_ROOTS) / BASE_MAIN_ROOTS) ** 1.3);
    level0Roots.push({
      level: 0,
      index: i,
      parentIndex: -1,
      v: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)],
      l: rootRng.range(0.7, 1.15),
      metaId: '',
      metaLabel: '',
      metaTerm: '',
      metaDef: '',
      metaSide: '',
      metaOrder: -1,
      metaOverflowCount: 0,
      featured: false,
    });
  }
  // 最近加的生效元领域排在最上面，一眼看得到；1～12 个全标，超过 12 个末尾标「还有 N 个」
  const activeMeta = metaDomains
    .filter((m) => m.status === 'active')
    .map((m, idx) => ({ m, idx }))
    .sort((a, b) => ((b.m.updated_at || 0) - (a.m.updated_at || 0)) || (a.idx - b.idx))
    .map((x) => x.m);
  const overflowCount = activeMeta.length > MAX_META_ROOT_LABELS ? activeMeta.length - (MAX_META_ROOT_LABELS - 1) : 0;
  const displayMeta: { id: string; name: string; term: string; def: string; overflowCount: number }[] = overflowCount > 0
    ? [
      ...activeMeta.slice(0, MAX_META_ROOT_LABELS - 1).map((m) => ({
        id: m.id, name: m.name, term: m.meta_term, def: m.meta_def, overflowCount: 0,
      })),
      {
        id: '__meta_overflow__',
        name: `还有 ${overflowCount} 个`,
        term: '',
        def: `共 ${activeMeta.length} 个生效系统元领域，点击打开「系统元领域」查看全部`,
        overflowCount,
      },
    ]
    : activeMeta.map((m) => ({ id: m.id, name: m.name, term: m.meta_term, def: m.meta_def, overflowCount: 0 }));

  const leftCount = Math.ceil(displayMeta.length / 2);
  const rightCount = displayMeta.length - leftCount;
  const { left: leftRootIndices, right: rightRootIndices } = pickMetaRootIndices(level0Roots, leftCount, rightCount);

  const assignMetaRoot = (rootIdx: number, item: (typeof displayMeta)[number], side: 'left' | 'right', order: number) => {
    const slot = level0Roots[rootIdx];
    level0Roots[rootIdx] = {
      ...slot,
      l: Math.max(slot.l, 1.18),
      metaId: item.id,
      metaLabel: item.name,
      metaTerm: item.term,
      metaDef: item.def,
      metaSide: side,
      metaOrder: order,
      metaOverflowCount: item.overflowCount,
      featured: true,
    };
  };
  leftRootIndices.forEach((rootIdx, order) => {
    const item = displayMeta[order];
    if (item) assignMetaRoot(rootIdx, item, 'left', order);
  });
  rightRootIndices.forEach((rootIdx, order) => {
    const item = displayMeta[leftCount + order];
    if (item) assignMetaRoot(rootIdx, item, 'right', order);
  });
  roots.push(level0Roots);

  for (let k = 1; k <= visualDepth; k++) {
    const prev = roots[k - 1];
    const cur: RootSlot[] = [];
    for (let pi = 0; pi < prev.length; pi++) {
      const p = prev[pi];
      const o = rootRng.range(0, 6.28);
      for (let i = 0; i < 2; i++) {
        const th = o + (i * 6.2832) / 2 + rootRng.range(-0.35, 0.35);
        const s = 0.4 * rootRng.range(0.65, 1.3);
        const l = rootRng.range(0.78, 1.2);
        cur.push({
          level: k,
          index: cur.length,
          parentIndex: pi,
          v: forkDirection(p.v, th, s, -0.03),
          l,
          metaId: '',
          metaLabel: '',
          metaTerm: '',
          metaDef: '',
          metaSide: '',
          metaOrder: -1,
          metaOverflowCount: 0,
          featured: false,
        });
      }
    }
    roots.push(cur);
  }

  // 3. 过滤已撤回/非法环，并按真实建立时间排重放序
  const activeDomains = domains.filter((d) => d.status !== 'withdrawn');
  const byId = new Map(activeDomains.map((d) => [d.id, d]));
  const reachable: DomainTreeNode[] = [];
  const memoReach = new Map<number, boolean>();
  const visiting = new Set<number>();
  const isReachable = (id: number): boolean => {
    if (memoReach.has(id)) return memoReach.get(id)!;
    if (visiting.has(id)) { memoReach.set(id, false); return false; }
    const d = byId.get(id);
    if (!d) { memoReach.set(id, false); return false; }
    if (d.parent_id === 0) { memoReach.set(id, true); return true; }
    visiting.add(id);
    const ok = isReachable(d.parent_id);
    visiting.delete(id);
    memoReach.set(id, ok);
    return ok;
  };
  for (const d of activeDomains) {
    if (isReachable(d.id)) reachable.push(d);
  }

  const chronological = [...reachable]
    .sort((a, b) => (a.created_at - b.created_at) || (a.depth - b.depth) || (a.id - b.id))
    .map((d) => ({ id: d.id, name: d.name, depth: d.depth, knowledgeCount: Math.max(1, d.knowledge_count), createdAt: d.created_at }));
  const chronoMap = new Map<number, number>();
  chronological.forEach((item, idx) => chronoMap.set(item.id, idx));

  const parentMap = new Map<number, number>();
  for (const d of reachable) parentMap.set(d.id, d.parent_id);

  // 4. 真实领域依次占枝位：第 1 层占主枝（超 12 自动增主枝），子领域占父枝分叉（超 3 自动增叉）
  const domainToSlot = new Map<number, { level: number; index: number }>();
  const byDepthAsc = [...reachable].sort((a, b) => (a.depth - b.depth) || (a.parent_id - b.parent_id) || (a.created_at - b.created_at) || (a.id - b.id));
  const extraRng = createRng(7919);

  let nextMainSlot = 0;
  const usedChildCount = new Map<string, number>();

  for (const d of byDepthAsc) {
    const order = chronoMap.get(d.id) ?? 0;
    const kCount = Math.max(1, d.knowledge_count);

    if (d.parent_id === 0) {
      let slotIdx: number;
      if (nextMainSlot < branches[0].length) {
        slotIdx = nextMainSlot++;
      } else {
        const i = nextMainSlot++;
        const t = ((i * 7) % 19 + 0.5) / 19;
        const el = mix(0.16, 1.36, t ** 0.8);
        const az = i * 2.39996 + 0.5;
        slotIdx = branches[0].length;
        branches[0].push({
          level: 0,
          index: slotIdx,
          parentIndex: -1,
          at: mix(0.52, 0.98, t ** 0.7),
          v: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)],
          l: mix(1.08, 0.88, t),
          f: (i * 0.61803) % 6.2832,
          domainId: null,
          domainName: '',
          domainDepth: 0,
          knowledgeCount: 0,
          chronoOrder: -1,
          createdAt: 0,
          locked: false,
          proposalId: null,
          extraFork: true,
        });
      }
      const slot = branches[0][slotIdx];
      slot.domainId = d.id;
      slot.domainName = d.name;
      slot.domainDepth = d.depth;
      slot.knowledgeCount = kCount;
      slot.chronoOrder = order;
      slot.createdAt = d.created_at;
      slot.locked = Boolean(d.locked);
      domainToSlot.set(d.id, { level: 0, index: slotIdx });
      continue;
    }

    const parentSlot = domainToSlot.get(d.parent_id);
    if (!parentSlot) continue;
    const targetLevel = parentSlot.level + 1;

    // 超出第 6 层细度：归并到第 6 层祖先枝上增密叶片，不再无限制爆枝
    if (targetLevel > visualDepth) {
      const host = branches[parentSlot.level][parentSlot.index];
      host.knowledgeCount += kCount;
      domainToSlot.set(d.id, parentSlot);
      continue;
    }

    const pKey = keyOf(parentSlot.level, parentSlot.index);
    const existingKids = childrenOfBranch.get(pKey) ?? [];
    const used = usedChildCount.get(pKey) ?? 0;
    usedChildCount.set(pKey, used + 1);

    let slotIdx: number;
    if (used < existingKids.length) {
      slotIdx = existingKids[used];
    } else {
      // 超过 3 个子领域（或挂在额外增枝下）：按确定性角偏移多分一叉，照样画出来
      const parentBranch = branches[parentSlot.level][parentSlot.index];
      const th = (used * 2.39996) + extraRng.range(-0.22, 0.22);
      const s = 0.56 * extraRng.range(0.72, 1.24);
      const l = extraRng.range(0.8, 1.16);
      const f = extraRng.range(0, 6.28);
      slotIdx = branches[targetLevel].length;
      branches[targetLevel].push({
        level: targetLevel,
        index: slotIdx,
        parentIndex: parentSlot.index,
        at: 0,
        v: forkDirection(parentBranch.v, th, s, 0.07),
        l,
        f,
        domainId: null,
        domainName: '',
        domainDepth: 0,
        knowledgeCount: 0,
        chronoOrder: -1,
        createdAt: 0,
        locked: false,
        proposalId: null,
        extraFork: true,
      });
      existingKids.push(slotIdx);
      childrenOfBranch.set(pKey, existingKids);
    }

    const slot = branches[targetLevel][slotIdx];
    slot.domainId = d.id;
    slot.domainName = d.name;
    slot.domainDepth = d.depth;
    slot.knowledgeCount = kCount;
    slot.chronoOrder = order;
    slot.createdAt = d.created_at;
    slot.locked = Boolean(d.locked);
    domainToSlot.set(d.id, { level: targetLevel, index: slotIdx });
  }

  // 5. 待审分叉：画成虚线嫩枝，挂在对应父枝（或根干）上；不计入 writtenCount 与 chronological
  for (const p of pendingProps) {
    if (p.parent_id === 0) {
      let slotIdx: number;
      if (nextMainSlot < branches[0].length) {
        slotIdx = nextMainSlot++;
      } else {
        const i = nextMainSlot++;
        const t = ((i * 7) % 19 + 0.5) / 19;
        const el = mix(0.16, 1.36, t ** 0.8);
        const az = i * 2.39996 + 0.5;
        slotIdx = branches[0].length;
        branches[0].push({
          level: 0,
          index: slotIdx,
          parentIndex: -1,
          at: mix(0.52, 0.98, t ** 0.7),
          v: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)],
          l: mix(1.08, 0.88, t),
          f: (i * 0.61803) % 6.2832,
          domainId: null,
          domainName: '',
          domainDepth: 0,
          knowledgeCount: 0,
          chronoOrder: -1,
          createdAt: 0,
          locked: false,
          proposalId: null,
          extraFork: true,
        });
      }
      const slot = branches[0][slotIdx];
      slot.proposalId = p.id;
      slot.domainName = p.name;
      slot.domainDepth = 1;
      slot.knowledgeCount = p.initial_knowledge.length;
      continue;
    }
    const parentSlot = domainToSlot.get(p.parent_id);
    if (!parentSlot) continue;
    const targetLevel = Math.min(visualDepth, parentSlot.level + 1);
    const pKey = keyOf(parentSlot.level, parentSlot.index);
    const existingKids = childrenOfBranch.get(pKey) ?? [];
    const used = usedChildCount.get(pKey) ?? 0;
    usedChildCount.set(pKey, used + 1);
    let slotIdx: number;
    if (used < existingKids.length && targetLevel === parentSlot.level + 1) {
      slotIdx = existingKids[used];
    } else {
      const parentBranch = branches[parentSlot.level][parentSlot.index];
      const th = (used * 2.39996) + extraRng.range(-0.22, 0.22);
      const s = 0.56 * extraRng.range(0.72, 1.24);
      const l = extraRng.range(0.8, 1.16);
      const f = extraRng.range(0, 6.28);
      slotIdx = branches[targetLevel].length;
      branches[targetLevel].push({
        level: targetLevel,
        index: slotIdx,
        parentIndex: parentSlot.index,
        at: 0,
        v: forkDirection(parentBranch.v, th, s, 0.07),
        l,
        f,
        domainId: null,
        domainName: '',
        domainDepth: 0,
        knowledgeCount: 0,
        chronoOrder: -1,
        createdAt: 0,
        locked: false,
        proposalId: null,
        extraFork: true,
      });
      existingKids.push(slotIdx);
      childrenOfBranch.set(pKey, existingKids);
    }
    const slot = branches[targetLevel][slotIdx];
    slot.proposalId = p.id;
    slot.domainName = p.name;
    slot.domainDepth = Number.isFinite(p.depth) ? p.depth : (targetLevel + 1);
    slot.knowledgeCount = p.initial_knowledge.length;
  }

  return {
    visualDepth,
    actualMaxDepth,
    branches,
    roots,
    chronological,
    parentMap,
    writtenCount: reachable.length,
    domainToSlot,
  };
}

/** 根据领域规模建议起始细度档位，避免 2,000 领域首帧超 16ms */
export function initialLodFor(writtenCount: number, visualDepth: number): 0 | 1 | 2 {
  if (writtenCount >= 1200 || (visualDepth >= 6 && writtenCount >= 600)) return 2;
  if (writtenCount >= 400 || visualDepth >= 6) return 1;
  return 0;
}

/** 树干粗细由实长年轮决定（照样稿 thick 公式：写得越多越粗，独苗虽高但细） */
export function trunkGirthFor(realRings: number): number {
  return 5 + 2.6 * (Math.max(0, Math.min(realRings, 120_000) - 22) ** 0.42);
}

/** 纯函数：将 3D 骨架投影到当前画布尺寸 (width × height) */
export function projectFrontTree(model: FrontTreeModel, input: ProjectInput): ProjectedFrontTree {
  const { width, height, angle, time, reducedMotion, lod } = input;
  const wind = input.windStrength ?? 0.25;
  const Dv = clamp(input.depthVal, 0, VISUAL_MAX_DEPTH);
  const cx = width / 2;
  // 地面以上占画布高的 74%（满足 ≥ 72% 要求，地下 26% 舒展根系与生效系统元领域标签）
  const gy = height * (width < 640 ? 0.72 : 0.74);
  const baseHeight = 74 + Dv * 31;
  // 树干粗细看真写了多少（实长年轮），高矮看层数
  const girth = trunkGirthFor(Math.max(23, input.ringsValue));
  const trunkHalfWidth = girth / 2;

  let ext = 0;
  let re = 0;
  for (let k = 0; k <= VISUAL_MAX_DEPTH; k++) {
    const e = k ? easeOutCubic(Dv - k + 1) : 1;
    ext += BRANCH_LENGTHS[k] * e * (k ? 0.86 : 0.9 * (0.62 + 0.38 * clamp(Dv / 2)));
    re += ROOT_LENGTHS[k] * e * 0.9;
  }

  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  let maxProposalK = -1;
  for (let k = model.branches.length - 1; k >= 0; k--) {
    if (model.branches[k].some((s) => s.proposalId !== null)) { maxProposalK = k; break; }
  }
  const maxK = Math.min(model.branches.length - 1, Math.max(Math.ceil(Dv), maxProposalK));

  // 第一遍：照样稿取景算法按真实 3D 枝端坐标算包围盒，让树尽可能撑满画布
  const bx: Float64Array[] = [];
  const by: Float64Array[] = [];
  const bz: Float64Array[] = [];
  const bx0: Float64Array[] = [];
  const by0: Float64Array[] = [];
  const bz0: Float64Array[] = [];
  const bLen: Float64Array[] = [];
  const bActive: Uint8Array[] = [];
  const bSprout: Float32Array[] = [];

  let maxY = 0;
  let maxR2 = 1;

  for (let k = 0; k <= maxK; k++) {
    const e = k ? easeOutCubic(Dv - k + 1) : 1;
    const layer = model.branches[k];
    const nLen = layer.length;
    const lx = new Float64Array(nLen);
    const ly = new Float64Array(nLen);
    const lz = new Float64Array(nLen);
    const lx0 = new Float64Array(nLen);
    const ly0 = new Float64Array(nLen);
    const lz0 = new Float64Array(nLen);
    const ll = new Float64Array(nLen);
    const la = new Uint8Array(nLen);
    const ls = new Float32Array(nLen);

    const hasProposalInLayer = layer.some((s) => s.proposalId !== null);
    if (e > 0 || hasProposalInLayer) {
      const effE = e > 0 ? e : 0.72;
      const zScale = BRANCH_LENGTHS[k] * (k ? 1 : 0.62 + 0.38 * clamp(Dv / 2)) * (1 + 0.05 * Math.min(4, Math.max(0, Dv - k))) * effE;
      for (let i = 0; i < nLen; i++) {
        const slot = layer[i];
        const hasDomain = slot.domainId !== null && (input.visibleChronoCount === undefined || slot.chronoOrder < input.visibleChronoCount);
        const hasProposal = slot.proposalId !== null && input.visibleChronoCount === undefined;
        if (e <= 0 && !hasProposal) continue;
        // LOD：高密大树下跳过深层无领域的光枝以保 <16ms，已写领域与待审分叉一律保留
        if (!hasDomain && !hasProposal && ((lod === 2 && k >= 4) || (lod === 1 && k >= 5 && (i % 3 !== 0)))) continue;
        // 额外分叉（超 12 / 超 3）只在它对应的领域或待审分叉出现时画出
        if (slot.extraFork && !hasDomain && !hasProposal) continue;
        if (k > 0 && !bActive[k - 1][slot.parentIndex]) continue;

        const sprout = hasDomain && input.sproutProgress?.has(slot.domainId!)
          ? easeOutCubic(input.sproutProgress.get(slot.domainId!)!)
          : 1;
        const px = k > 0 ? bx[k - 1][slot.parentIndex] : 0;
        const py = k > 0 ? by[k - 1][slot.parentIndex] : baseHeight * slot.at;
        const pz = k > 0 ? bz[k - 1][slot.parentIndex] : 0;
        const sway = !reducedMotion
          ? (Math.sin(time * 0.8 + slot.f + py * 0.004) * 0.012 + wind * wind * (0.012 + 0.009 * Math.sin(time * 2.3 + py * 0.02 + slot.f * 0.3))) * (k + 1)
          : 0;
        const segLen = zScale * slot.l * sprout;
        const nx = px + (slot.v[0] + sway) * segLen;
        const ny = py + slot.v[1] * segLen;
        const nz = pz + slot.v[2] * segLen;

        lx0[i] = px; ly0[i] = py; lz0[i] = pz;
        lx[i] = nx; ly[i] = ny; lz[i] = nz;
        ll[i] = segLen;
        la[i] = 1;
        ls[i] = sprout;

        if (ny > maxY) maxY = ny;
        const r2 = nx * nx + nz * nz;
        if (r2 > maxR2) maxR2 = r2;
      }
    }
    bx.push(lx); by.push(ly); bz.push(lz);
    bx0.push(lx0); by0.push(ly0); bz0.push(lz0);
    bLen.push(ll); bActive.push(la); bSprout.push(ls);
  }

  // 照样稿取景：树顶留 2.4%（顶叶离上沿 ≤ 6%）；第 0 层小苗占地面以上 55%～65%，第 1 层稳占半画布以上
  const top = (maxY || baseHeight + ext) + 12;
  const radX = Math.sqrt(maxR2) + 14;
  const topPad = height * (width < 640 ? 0.04 : 0.024);
  const sidePad = Math.max(12, width * 0.015);
  const fitScale = Math.min(
    (gy - topPad) / Math.max(40, top),
    (width / 2 - sidePad) / Math.max(40, radX),
    5.2,
  );
  const zoom = Dv <= 1
    ? mix(0.66, 0.90, clamp(Dv))
    : mix(0.90, 1.0, clamp((Dv - 1) / 2));
  const targetScale = fitScale * zoom;
  const S = input.prevScale && input.prevScale > 0 && !reducedMotion
    ? input.prevScale + (targetScale - input.prevScale) * Math.min(1, (input.dt ?? 0.016) * 3.4)
    : targetScale;

  // 第二遍：投影树枝到屏幕坐标，并记录屏幕树冠包围盒
  const projBranches: ProjectedBranch[][] = [];
  const hitTargets: ProjectedBranch[] = [];
  let crownTopY = gy;
  let crownLeftX = cx;
  let crownRightX = cx;
  const leafPadPx = Math.max(8, 16 * S);

  for (let k = 0; k <= maxK; k++) {
    const layer = model.branches[k];
    const out: ProjectedBranch[] = [];
    const lx = bx[k], ly = by[k], lz = bz[k];
    const lx0 = bx0[k], ly0 = by0[k], lz0 = bz0[k];
    const ll = bLen[k], la = bActive[k], ls = bSprout[k];
    for (let i = 0; i < layer.length; i++) {
      if (!la[i]) continue;
      const slot = layer[i];
      const hasDomain = slot.domainId !== null && (input.visibleChronoCount === undefined || slot.chronoOrder < input.visibleChronoCount);
      const hasProposal = slot.proposalId !== null && input.visibleChronoCount === undefined;
      const pv: Vec3 = k > 0
        ? model.branches[k - 1][slot.parentIndex].v
        : norm([slot.v[0] * 0.16, 0.97, slot.v[2] * 0.16]);
      const m = k > 0 ? 0.4 : 0.54;
      const ml = ll[i] * m;
      const sx = cx + (lx[i] * cosA + lz[i] * sinA) * S;
      const sy = gy - ly[i] * S;
      const item: ProjectedBranch = {
        level: k,
        index: i,
        domainId: hasDomain ? slot.domainId : null,
        proposalId: hasProposal ? slot.proposalId : null,
        domainName: hasDomain || hasProposal ? slot.domainName : '',
        domainDepth: hasDomain || hasProposal ? slot.domainDepth : 0,
        knowledgeCount: hasDomain || hasProposal ? slot.knowledgeCount : 0,
        locked: hasDomain ? slot.locked : false,
        occupied: hasDomain,
        sproutScale: ls[i],
        x0: cx + (lx0[i] * cosA + lz0[i] * sinA) * S,
        y0: gy - ly0[i] * S,
        xm: cx + ((lx0[i] + pv[0] * ml) * cosA + (lz0[i] + pv[2] * ml) * sinA) * S,
        ym: gy - (ly0[i] + pv[1] * ml) * S,
        x: sx,
        y: sy,
        z: lz[i] * cosA - lx[i] * sinA,
        f: slot.f,
      };
      if (sy - (hasDomain ? leafPadPx : 4) < crownTopY) crownTopY = sy - (hasDomain ? leafPadPx : 4);
      if (sx - (hasDomain ? leafPadPx : 4) < crownLeftX) crownLeftX = sx - (hasDomain ? leafPadPx : 4);
      if (sx + (hasDomain ? leafPadPx : 4) > crownRightX) crownRightX = sx + (hasDomain ? leafPadPx : 4);
      out.push(item);
      if (hasDomain || hasProposal) hitTargets.push(item);
    }
    projBranches.push(out);
  }
  hitTargets.sort((a, b) => b.z - a.z);

  // 第三遍：投影根系并按地下可用高度压缩纵向比例，避免被底边裁切
  const rootMaxK = Math.min(model.roots.length - 1, Math.ceil(Dv));
  const dep = Math.min(1, Math.max(0.24, (height - gy - 18) / Math.max(20, re * 0.86 * S)));
  const rx: Float64Array[] = [];
  const ry: Float64Array[] = [];
  const rz: Float64Array[] = [];
  const projRoots: ProjectedRoot[][] = [];

  for (let k = 0; k <= rootMaxK; k++) {
    const e = k ? easeOutCubic(Dv - k + 1) : 1;
    const layer = model.roots[k];
    const nLen = layer.length;
    const lx = new Float64Array(nLen);
    const ly = new Float64Array(nLen);
    const lz = new Float64Array(nLen);
    const out: ProjectedRoot[] = [];
    if (e > 0) {
      const zScale = ROOT_LENGTHS[k] * (k ? 1 : 0.62 + 0.38 * clamp(Dv / 2)) * (1 + 0.05 * Math.min(4, Math.max(0, Dv - k))) * e;
      const skipStep = lod === 2 && k >= 4 ? 3 : lod === 1 && k >= 5 ? 2 : 1;
      for (let i = 0; i < nLen; i++) {
        const slot = layer[i];
        const px = k > 0 ? rx[k - 1][slot.parentIndex] : 0;
        const py = k > 0 ? ry[k - 1][slot.parentIndex] : 0;
        const pz = k > 0 ? rz[k - 1][slot.parentIndex] : 0;
        const segLen = zScale * slot.l;
        const nx = px + slot.v[0] * segLen;
        const ny = py + slot.v[1] * segLen;
        const nz = pz + slot.v[2] * segLen;
        lx[i] = nx; ly[i] = ny; lz[i] = nz;
        if (!slot.featured && skipStep > 1 && (i % skipStep !== 0)) continue;
        const pv: Vec3 = k > 0 ? model.roots[k - 1][slot.parentIndex].v : [0, -1, 0];
        const ml = segLen * (k > 0 ? 0.4 : 0.45);
        out.push({
          level: k,
          x0: cx + (px * cosA + pz * sinA) * S,
          y0: gy + Math.max(2, (-py * S) * dep),
          xm: cx + ((px + pv[0] * ml) * cosA + (pz + pv[2] * ml) * sinA) * S,
          ym: gy + Math.max(2, (-(py + pv[1] * ml) * S) * dep),
          x: cx + (nx * cosA + nz * sinA) * S,
          y: gy + Math.max(2, (-ny * S) * dep),
          z: nz * cosA - nx * sinA,
          metaId: slot.metaId,
          metaLabel: slot.metaLabel,
          metaTerm: slot.metaTerm,
          metaDef: slot.metaDef,
          metaSide: slot.metaSide,
          metaOrder: slot.metaOrder,
          metaOverflowCount: slot.metaOverflowCount,
          featured: slot.featured,
        });
      }
    }
    rx.push(lx); ry.push(ly); rz.push(lz);
    projRoots.push(out);
  }

  return {
    width,
    height,
    cx,
    gy,
    scale: S,
    baseHeight,
    trunkHalfWidth,
    crownRadius: Math.max(80, ext),
    crownTopY: Math.max(0, crownTopY),
    crownLeftX,
    crownRightX,
    canopyWidth: Math.max(0, crownRightX - crownLeftX),
    lod,
    branches: projBranches,
    roots: projRoots,
    hitTargets,
  };
}

/** 点到二次贝塞尔曲线（取 4 段折线近似）的平方距离 */
function distSqToQuad(px: number, py: number, x0: number, y0: number, xm: number, ym: number, x1: number, y1: number): number {
  let best = Infinity;
  let ax = x0, ay = y0;
  for (let s = 1; s <= 4; s++) {
    const t = s / 4;
    const mt = 1 - t;
    const bx = mt * mt * x0 + 2 * mt * t * xm + t * t * x1;
    const by = mt * mt * y0 + 2 * mt * t * ym + t * t * y1;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const u = len2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / len2) : 0;
    const cx = ax + u * dx - px, cy = ay + u * dy - py;
    const d2 = cx * cx + cy * cy;
    if (d2 < best) best = d2;
    ax = bx; ay = by;
  }
  return best;
}

/**
 * 计算正面画布地下系统元领域标签的位置包围盒（纯函数，画布绘制、悬停/点击命中与单测共用同一算法）：
 *   · 左 ceil(n/2) 个、右 floor(n/2) 个；按 metaOrder 自上而下排列（最新加的在左上第一行，超出 12 个时「还有 N 个」在右下末行）；
 *   · 自适应行高与字号，确保 1366×768 与 1093×614 两档尺寸下 1～12 个均不重影、不压根、不出画布。
 */
export function layoutMetaRootLabels(
  proj: ProjectedFrontTree,
  measureWidth: (text: string, fontSize: number) => number,
): MetaRootLabelBox[] {
  const { width: W, height: H, cx, gy } = proj;
  if (H - gy < 40) return [];
  const featured = (proj.roots[0] ?? []).filter((r) => r.featured && r.metaLabel);
  if (featured.length === 0) return [];

  const leftGroup = featured
    .filter((r) => r.metaSide === 'left')
    .sort((a, b) => a.metaOrder - b.metaOrder);
  const rightGroup = featured
    .filter((r) => r.metaSide === 'right')
    .sort((a, b) => a.metaOrder - b.metaOrder);

  const maxPerSide = Math.max(leftGroup.length, rightGroup.length, 1);
  const topPad = 8;
  const bottomPad = 6;
  const availH = Math.max(20, H - gy - topPad - bottomPad);
  const rawStep = availH / maxPerSide;
  const thPx = Math.min(20, Math.max(14, Math.floor(rawStep) - 1));
  const fontSize = thPx <= 16 ? 11 : 12;
  const minY = gy + topPad + thPx / 2;
  const maxY = H - bottomPad - thPx / 2;

  const yPositions = (count: number): number[] => {
    if (count <= 0) return [];
    if (count === 1) return [minY + Math.min(18, (maxY - minY) * 0.35)];
    const step = Math.min(26, (maxY - minY) / (count - 1));
    const span = step * (count - 1);
    const start = minY + Math.max(0, (maxY - minY - span) * 0.25);
    const ys: number[] = [];
    for (let i = 0; i < count; i++) ys.push(start + i * step);
    return ys;
  };

  // 按当前纵带量出全部根系（含外延细根）的左右外缘，保证标签紧贴根端外侧且完全不压根
  const outerEdgeAtY = (ly: number, side: 'left' | 'right', fallback: number): number => {
    let edge = fallback;
    const band = Math.max(12, thPx * 0.75);
    for (let k = 0; k < proj.roots.length; k++) {
      for (const r of proj.roots[k]) {
        if (Math.abs(r.y - ly) > band && Math.abs(r.ym - ly) > band) continue;
        if (side === 'left') {
          if (r.x < edge) edge = r.x;
          if (r.xm < edge) edge = r.xm;
        } else {
          if (r.x > edge) edge = r.x;
          if (r.xm > edge) edge = r.xm;
        }
      }
    }
    return edge;
  };

  const out: MetaRootLabelBox[] = [];
  const leftYs = yPositions(leftGroup.length);
  leftGroup.forEach((r, idx) => {
    const ly = leftYs[idx];
    const w = Math.min(Math.max(48, measureWidth(r.metaLabel, fontSize) + 14), Math.max(80, cx - 24));
    const leftOuter = outerEdgeAtY(ly, 'left', r.x);
    const rightEdge = clamp(Math.min(r.x - 8, leftOuter - 10, cx - 24), w + 8, cx - 16);
    const x1 = rightEdge - w;
    out.push({
      x1,
      y1: ly - thPx / 2,
      x2: rightEdge,
      y2: ly + thPx / 2,
      textX: rightEdge - 7,
      textY: ly + 0.5,
      align: 'right',
      fontSize,
      label: r.metaLabel,
      metaId: r.metaId,
      metaTerm: r.metaTerm,
      metaDef: r.metaDef,
      isOverflow: r.metaOverflowCount > 0,
      overflowCount: r.metaOverflowCount,
      side: 'left',
      order: r.metaOrder,
    });
  });

  const rightYs = yPositions(rightGroup.length);
  rightGroup.forEach((r, idx) => {
    const ly = rightYs[idx];
    const w = Math.min(Math.max(48, measureWidth(r.metaLabel, fontSize) + 14), Math.max(80, W - cx - 24));
    const rightOuter = outerEdgeAtY(ly, 'right', r.x);
    const leftEdge = clamp(Math.max(r.x + 8, rightOuter + 10, cx + 24), cx + 16, W - w - 8);
    out.push({
      x1: leftEdge,
      y1: ly - thPx / 2,
      x2: leftEdge + w,
      y2: ly + thPx / 2,
      textX: leftEdge + 7,
      textY: ly + 0.5,
      align: 'left',
      fontSize,
      label: r.metaLabel,
      metaId: r.metaId,
      metaTerm: r.metaTerm,
      metaDef: r.metaDef,
      isOverflow: r.metaOverflowCount > 0,
      overflowCount: r.metaOverflowCount,
      side: 'right',
      order: r.metaOrder,
    });
  });

  return out;
}

/** 检测指针是否命中某枚地下系统元领域标签 */
export function hitTestMetaRootLabel(boxes: readonly MetaRootLabelBox[], mx: number, my: number): MetaRootLabelBox | null {
  for (const b of boxes) {
    if (mx >= b.x1 && mx <= b.x2 && my >= b.y1 && my <= b.y2) return b;
  }
  return null;
}

/**
 * 计算正面画布第 1 层领域常驻标签位置（纯函数，画布绘制与单测共用）：
 *   · 12 根以内全部标出，放不下就按近邻螺旋/网格错开，不丢名字、互不重叠、不出画布（地面以上）；
 *   · 超过 12 根时优先标高亮与靠前枝（最多 18 个）。
 */
export function layoutLevel1BranchLabels(
  proj: ProjectedFrontTree,
  highlightSet: ReadonlySet<number>,
  measureWidth: (text: string) => number,
): Level1BranchLabelBox[] {
  const { width: W, gy } = proj;
  const level1 = (proj.branches[0] ?? []).filter((b) => b.occupied && b.domainId !== null && b.domainName);
  if (level1.length === 0) return [];

  const mustKeepAll = level1.length <= BASE_MAIN_BRANCHES;
  const sorted = [...level1].sort((b1, b2) => {
    const p1 = (b1.domainId !== null && highlightSet.has(b1.domainId)) ? 1000 : b1.z;
    const p2 = (b2.domainId !== null && highlightSet.has(b2.domainId)) ? 1000 : b2.z;
    return p2 - p1;
  });

  const thPx = 22;
  const minY = 56 + thPx / 2;
  const maxY = Math.max(minY, gy - 14 - thPx / 2);
  const padX = 8;
  const boxes: Level1BranchLabelBox[] = [];

  const collides = (x1: number, y1: number, x2: number, y2: number, gapX: number, gapY: number): boolean =>
    boxes.some((o) => !(x2 <= o.x1 - gapX || x1 >= o.x2 + gapX || y2 <= o.y1 - gapY || y1 >= o.y2 + gapY));

  const tryPlace = (
    cxRaw: number,
    cyRaw: number,
    twPx: number,
    gapX: number,
    gapY: number,
  ): { x1: number; y1: number; x2: number; y2: number; cx: number; cy: number } | null => {
    const halfW = twPx / 2;
    const cx = clamp(cxRaw, halfW + padX, Math.max(halfW + padX, W - halfW - padX));
    const cy = clamp(cyRaw, minY, maxY);
    const x1 = cx - halfW;
    const y1 = cy - thPx / 2;
    const x2 = cx + halfW;
    const y2 = cy + thPx / 2;
    if (x1 < 0 || x2 > W || y1 < 0 || y2 > gy) return null;
    if (collides(x1, y1, x2, y2, gapX, gapY)) return null;
    return { x1, y1, x2, y2, cx, cy };
  };

  const dxSteps = [0, -28, 28, -58, 58, -92, 92, -130, 130, -172, 172];
  const dySteps = [0, -26, 26, -52, 52, -78, 78, -104, 104, -130, 130];

  for (const b of sorted.slice(0, 18)) {
    const domainId = b.domainId!;
    const text = [...b.domainName].length > 10 ? `${[...b.domainName].slice(0, 9).join('')}…` : b.domainName;
    const twPx = Math.min(Math.max(44, measureWidth(text) + 14), Math.max(80, W - padX * 2));
    const idealX = clamp(b.x, twPx / 2 + padX, W - twPx / 2 - padX);
    const idealY = clamp(b.y - 14, minY, maxY);
    const isHi = highlightSet.has(domainId);

    // 1. 首选贴近枝梢的原位
    let chosen = tryPlace(idealX, idealY, twPx, 4, 3);

    // 2. 放不下就按近邻螺旋错开，优先选离枝梢最近的无重叠位置
    if (!chosen && (mustKeepAll || isHi)) {
      let bestDist2 = Infinity;
      for (const dy of dySteps) {
        for (const dx of dxSteps) {
          if (dx === 0 && dy === 0) continue;
          const cand = tryPlace(idealX + dx, idealY + dy, twPx, 3, 2);
          if (!cand) continue;
          const d2 = ((cand.cx - idealX) ** 2) + ((cand.cy - idealY) ** 2) * 1.15;
          if (d2 < bestDist2) {
            bestDist2 = d2;
            chosen = cand;
          }
        }
      }
    }

    // 3. 12 根以内兜底全画布网格扫描（零间距仍保证绝不重叠、绝不出画布、绝不丢名字）
    if (!chosen && mustKeepAll) {
      let bestDist2 = Infinity;
      const halfW = twPx / 2;
      for (let gyY = minY; gyY <= maxY; gyY += thPx + 2) {
        for (let gxX = halfW + padX; gxX <= W - halfW - padX; gxX += 24) {
          const cand = tryPlace(gxX, gyY, twPx, 1, 1);
          if (!cand) continue;
          const d2 = ((cand.cx - idealX) ** 2) + ((cand.cy - idealY) ** 2);
          if (d2 < bestDist2) {
            bestDist2 = d2;
            chosen = cand;
          }
        }
      }
    }

    if (!chosen) continue;
    boxes.push({
      domainId,
      domainName: b.domainName,
      text,
      x1: chosen.x1,
      y1: chosen.y1,
      x2: chosen.x2,
      y2: chosen.y2,
      cx: chosen.cx,
      cy: chosen.cy,
      anchorX: b.x,
      anchorY: b.y,
      highlighted: isHi,
    });
  }
  return boxes;
}

/** 指针命中测试：优先返回离指针最近且最靠前的已写领域枝 */
export function hitTestFrontBranch(projected: ProjectedFrontTree, mx: number, my: number, radius = 14): ProjectedBranch | null {
  const maxD2 = radius * radius;
  let best: ProjectedBranch | null = null;
  let bestDist2 = maxD2;
  for (const b of projected.hitTargets) {
    const minX = Math.min(b.x0, b.xm, b.x) - radius;
    const maxX = Math.max(b.x0, b.xm, b.x) + radius;
    if (mx < minX || mx > maxX) continue;
    const minY = Math.min(b.y0, b.ym, b.y) - radius;
    const maxY = Math.max(b.y0, b.ym, b.y) + radius;
    if (my < minY || my > maxY) continue;
    const d2 = distSqToQuad(mx, my, b.x0, b.y0, b.xm, b.ym, b.x, b.y);
    if (d2 <= bestDist2) {
      bestDist2 = d2;
      best = b;
    }
  }
  return best;
}

/** 计算从第 1 层根枝到目标领域的整条路径（防环） */
export function ancestorPathOf(parentMap: ReadonlyMap<number, number>, targetId: number | null): Set<number> {
  const path = new Set<number>();
  if (!targetId || targetId <= 0) return path;
  let cur: number | undefined = targetId;
  let guard = 0;
  while (cur && cur > 0 && !path.has(cur) && guard < 128) {
    path.add(cur);
    cur = parentMap.get(cur);
    guard++;
  }
  return path;
}

/** 取当前北京时间（Asia/Shanghai）的小时数（0..24 浮点），打开画布时作为默认起点 */
export function beijingHourNow(date: Date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
    const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '9');
    const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    if (Number.isFinite(h) && Number.isFinite(m)) return (h % 24) + m / 60;
  } catch { /* fallback UTC+8 */ }
  const utcMs = date.getTime() + 8 * 3600 * 1000;
  const d8 = new Date(utcMs);
  return d8.getUTCHours() + d8.getUTCMinutes() / 60;
}

/** 格式化模拟时间与天气标签（每 10 分钟一跳，避免快速跳秒干扰阅读） */
export function formatClockLabel(hour: number, activeWeather: WeatherKind): string {
  const hNorm = ((hour % 24) + 24) % 24;
  const hh = String(Math.floor(hNorm)).padStart(2, '0');
  const m10 = String(Math.floor((hNorm % 1) * 6) * 10).padStart(2, '0');
  return `${hh}:${m10} · ${WEATHER_LABELS[activeWeather]}`;
}

/** 夜色权重（0=白昼，1=深夜；5-7 点黎明、18-20 点黄昏平滑过渡，照样稿公式） */
export function computeNightness(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  if (h < 5 || h >= 20) return 1;
  if (h < 7) return 1 - (h - 5) / 2;
  if (h < 18) return 0;
  return (h - 18) / 2;
}

/** 朝霞/晚霞辉光权重（日出 ~6.2、日落 ~18.6 达到峰值） */
export function computeDawnDuskGlow(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  return Math.max(0, 1 - Math.abs(h - 6.2) / 1.5, 1 - Math.abs(h - 18.6) / 1.7);
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

export function mixHex(a: string, b: string, t: number): string {
  const k = clamp(t);
  const [ar, ag, ab] = parseHexRgb(a);
  const [br, bg, bb] = parseHexRgb(b);
  const r = Math.round(mix(ar, br, k)).toString(16).padStart(2, '0');
  const g = Math.round(mix(ag, bg, k)).toString(16).padStart(2, '0');
  const bl = Math.round(mix(ab, bb, k)).toString(16).padStart(2, '0');
  return `#${r}${g}${bl}`;
}

/** WCAG 2.1 相对亮度对比度（供单测与脚本实测） */
export function contrastRatioHex(fgHex: string, bgHex: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = parseHexRgb(hex).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const l1 = lum(fgHex);
  const l2 = lum(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const DAY_BASE = {
  sky: ['#9FD0DB', '#D6EBDF', '#FCEDC8'] as const,
  sun: '#FFFAE3',
  hill: ['#A3CAB0', '#7BB092'] as const,
  grass: '#579760',
  soil: ['#6D4C35', '#3E2A1D'] as const,
  bark: ['#432C1F', '#71503A', '#AB8059'] as const,
  bare: '#8D7B63',
  root: ['#9A7048', '#DDB588'] as const,
  figure: '#28433A',
};

const NIGHT_BASE = {
  sky: ['#061820', '#113339', '#2D5C4D'] as const,
  sun: '#F3EFD2',
  hill: ['#173F3E', '#0F302E'] as const,
  grass: '#1D4A36',
  soil: ['#2A1D15', '#120D0A'] as const,
  bark: ['#35261D', '#6B4E38', '#A98159'] as const,
  bare: '#8A7A66',
  root: ['#6E4F38', '#C79A6D'] as const,
  figure: '#DFEADF',
};

const GLOW_SKY = ['#6F87B5', '#E39A7A', '#FFB067'] as const;
const SNOW_LEAF_WEIGHTS = [0.05, 0.15, 0.35, 0.7, 0.92] as const;

/**
 * 照样稿昼夜两套配色平滑过渡（与市场浅色/深色主题解耦）：
 *   · 结合时间（昼夜 + 朝晚霞）、云量（阴天去饱和）与积雪覆盖（远山/草地/叶片覆白）；
 *   · 树叶主绿仍从模板主色（#007466 ↔ #4FC3B0）展开，符合 DESIGN.md 约定。
 */
export function computeScenePalette(
  hour: number,
  cloud: number,
  snowCover: number,
  primaryLight = '#007466',
  primaryDark = '#4FC3B0',
  warningColor = '#AC4416',
): DynamicScenePalette {
  const n = Math.round(computeNightness(hour) * 24) / 24;
  const gl = Math.round(computeDawnDuskGlow(hour) * 12) / 12;
  const gr = Math.round(clamp(cloud) * 10) / 10;
  const cv = Math.round(clamp(snowCover) * 12) / 12;

  const overcastSky = mixHex('#B3C0C5', '#1A262C', n);
  const sky = DAY_BASE.sky.map((c, i) => {
    const base = mixHex(c, NIGHT_BASE.sky[i], n);
    const withGlow = mixHex(base, GLOW_SKY[i], gl * 0.75);
    return mixHex(withGlow, overcastSky, Math.max(0, gr - 0.2) * 0.8);
  }) as unknown as readonly [string, string, string];

  const snowHill = mixHex('#F2F6F8', '#8FA3AD', n);
  const hill = DAY_BASE.hill.map((c, i) => mixHex(mixHex(c, NIGHT_BASE.hill[i], n), snowHill, cv * 0.85)) as unknown as readonly [string, string];
  const grass = mixHex(mixHex(DAY_BASE.grass, NIGHT_BASE.grass, n), mixHex('#F7FAFB', '#A9BAC3', n), cv * 0.95);
  const soil = DAY_BASE.soil.map((c, i) => mixHex(c, NIGHT_BASE.soil[i], n)) as unknown as readonly [string, string];
  const bark = DAY_BASE.bark.map((c, i) => mixHex(c, NIGHT_BASE.bark[i], n)) as unknown as readonly [string, string, string];
  const root = DAY_BASE.root.map((c, i) => mixHex(c, NIGHT_BASE.root[i], n)) as unknown as readonly [string, string];

  const dayLeaf: readonly [string, string, string, string, string] = ['#07503D', primaryLight, '#34935A', '#6FB453', '#BBD965'];
  const nightLeaf: readonly [string, string, string, string, string] = ['#0D4437', '#17634C', '#2C8A65', primaryDark, '#A9E2A1'];
  const snowColor = mixHex('#F4F8FA', '#B3C5CF', n);
  const leaf = dayLeaf.map((c, i) => mixHex(mixHex(c, nightLeaf[i], n), snowColor, cv * SNOW_LEAF_WEIGHTS[i])) as unknown as readonly [string, string, string, string, string];

  const cloudColor = mixHex(mixHex('#FFFFFF', '#8C9AA3', clamp((gr - 0.3) * 1.3)), '#33454F', n * 0.8);
  const isNightText = n > 0.45;

  return {
    sky,
    sun: mixHex(DAY_BASE.sun, '#FFB25E', gl * 0.8),
    moon: NIGHT_BASE.sun,
    cloud: cloudColor,
    hill,
    grass,
    soil,
    bark,
    bare: mixHex(DAY_BASE.bare, NIGHT_BASE.bare, n),
    leaf,
    root,
    wood: mixHex('#ECC995', '#C49A6C', n),
    ringLine: '#8A5A33',
    figure: mixHex(DAY_BASE.figure, NIGHT_BASE.figure, n),
    rainColor: mixHex('#5F7F95', '#A9C3D4', n),
    snowColor,
    nightness: n,
    glow: gl,
    labelInk: isNightText ? '#EEF6EE' : '#173229',
    labelBg: isNightText ? 'rgba(12, 28, 26, 0.86)' : 'rgba(255, 253, 246, 0.90)',
    labelBorder: isNightText ? 'rgba(79, 195, 176, 0.50)' : 'rgba(0, 116, 102, 0.38)',
    rootLabelInk: '#FFF6E8',
    rootLabelBg: isNightText ? 'rgba(18, 13, 10, 0.82)' : 'rgba(42, 27, 17, 0.78)',
    highlight: isNightText ? primaryDark : primaryLight,
    highlightGlow: warningColor,
  };
}
