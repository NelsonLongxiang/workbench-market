/**
 * 知识树「正面看」交互画布（单文件独立实现，零新增依赖）。
 *
 * 画法忠实于样稿（昼夜天空/日月星/漂云/远山/草地/泥土/雨雪风叶/三分枝/二分根/年轮树干与剖面/参照人影），并接入真实服务端数据：
 *   · 天空与景色按时间与天气在昼夜两套配色间平滑过渡，与市场浅色/深色主题解耦；工具条、左上数字卡与下拉框仍走 --wm-* 主题令牌；
 *   · 树叶主绿取自模板主色，画内场景色登记在 DESIGN.md「知识树正面画布专用色」；
 *   · 树冠撑满画布（地面以上 ≥ 72%，树顶 ≤ 6%），生效系统元领域按数量左右均分贴在主根外侧（无连线、不压根；超 12 个末项标「还有 N 个」可点去系统元领域）；
 *   · 拖动绕看、指向显名、点击开抽屉并点亮根到枝一路；右上可调天气、时间倍速与「从种子长起」真实时间线重放；
 *   · 切走/隐藏/prefers-reduced-motion 停画（减少动态效果时冻结时间与雨雪动画，选天气仅换静态景色）；单帧超时自动降细度。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Select, Space, Typography } from 'antd';
import { PauseCircleOutlined, PlayCircleOutlined, PlusOutlined } from '@ant-design/icons';
import { fmtBig, type DepthFormula, type DomainTreeNode, type EnrichedBranchProposal, type GrowthEvent, type MetaDomain, type RealRingsFormula } from '../../knowledge-tree-api';
import { useTokens } from '../../theme';
import {
  LEAF_COUNTS, LEAF_SIZES, TIME_SPEEDS, VISUAL_MAX_DEPTH, WEATHER_LABELS, WEATHER_PRESETS,
  ancestorPathOf, beijingHourNow, buildFrontTreeModel, clamp, computeDawnDuskGlow, computeNightness, computeScenePalette, formatClockLabel,
  hitTestFrontBranch, hitTestMetaRootLabel, initialLodFor, layoutLevel1BranchLabels, layoutMetaRootLabels, mix, mixHex, projectFrontTree, trunkGirthFor,
  type DynamicScenePalette, type MetaRootLabelBox, type ProjectedBranch, type ProjectedFrontTree, type TimeSpeed, type WeatherKind, type WeatherParams, type WeatherSelection,
} from './front-tree-layout';
import { getMotionState, subscribeMotionState, writeMotionOverride, type MotionState } from './motion-pref';

interface FrontTreeCanvasProps {
  domains: DomainTreeNode[];
  metaDomains: MetaDomain[];
  proposals?: EnrichedBranchProposal[];
  maxDepth: number;
  formula: DepthFormula;
  realRings: RealRingsFormula;
  knowledgeCount: number;
  milestoneName: string;
  activeBands: GrowthEvent[];
  matchedIds: number[] | null;
  selectedId: number | null;
  canContribute: boolean;
  canDirectBranch?: boolean;
  onSelect: (nodeId: number) => void;
  onSelectProposal?: (proposalId: number) => void;
  onBranchFrom: (parentId: number) => void;
  onOpenMetaTab?: () => void;
}

const STORAGE_WEATHER_KEY = 'wm.ktree.weather';
const STORAGE_SPEED_KEY = 'wm.ktree.speed';
const AUTO_WEATHER_POOL: readonly WeatherKind[] = ['sun', 'sun', 'cloud', 'rain', 'wind', 'snow'];
const VALID_WEATHERS = new Set<string>(['auto', 'sun', 'cloud', 'rain', 'wind', 'snow']);
const VALID_SPEEDS = new Set<number>(TIME_SPEEDS);

const WEATHER_OPTIONS: { value: WeatherSelection; label: string }[] = [
  { value: 'auto', label: `天气：${WEATHER_LABELS.auto}` },
  { value: 'sun', label: `天气：${WEATHER_LABELS.sun}` },
  { value: 'cloud', label: `天气：${WEATHER_LABELS.cloud}` },
  { value: 'rain', label: `天气：${WEATHER_LABELS.rain}` },
  { value: 'wind', label: `天气：${WEATHER_LABELS.wind}` },
  { value: 'snow', label: `天气：${WEATHER_LABELS.snow}` },
];

const SPEED_OPTIONS: { value: TimeSpeed; label: string }[] = TIME_SPEEDS.map((s) => ({
  value: s,
  label: s === 0 ? '时间：停住' : `时间：${s} 倍`,
}));

function readStoredWeather(): WeatherSelection {
  try {
    const raw = window.localStorage.getItem(STORAGE_WEATHER_KEY);
    if (raw && VALID_WEATHERS.has(raw)) return raw as WeatherSelection;
  } catch { /* ignore */ }
  return 'auto';
}

function readStoredSpeed(): TimeSpeed {
  try {
    const raw = window.localStorage.getItem(STORAGE_SPEED_KEY);
    const n = raw === null ? NaN : Number(raw);
    if (VALID_SPEEDS.has(n)) return n as TimeSpeed;
  } catch { /* ignore */ }
  return 1;
}

function refreshLeafSprites(leafColors: readonly string[], existing: HTMLCanvasElement[]): HTMLCanvasElement[] {
  return leafColors.map((c, i) => {
    const o = existing[i] ?? document.createElement('canvas');
    if (o.width !== 48) o.width = 48;
    if (o.height !== 30) o.height = 30;
    const x = o.getContext('2d');
    if (!x) return o;
    x.clearRect(0, 0, 48, 30);
    x.fillStyle = c;
    x.beginPath();
    x.moveTo(1, 15);
    x.quadraticCurveTo(18, -5, 47, 15);
    x.quadraticCurveTo(18, 35, 1, 15);
    x.fill();
    x.strokeStyle = leafColors[Math.max(0, i - 1)];
    x.lineWidth = 1.8;
    x.beginPath();
    x.moveTo(1, 15);
    x.lineTo(42, 15);
    x.stroke();
    return o;
  });
}

function parseRingsNumber(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 23;
}

/** 生成 260 颗确定性初始雨雪粒子，避免首帧空白 */
function createParticles() {
  let sd = 20261229;
  const rnd = () => {
    sd = (Math.imul(sd, 1664525) + 1013904223) >>> 0;
    return sd / 4294967296;
  };
  return Array.from({ length: 260 }, () => ({
    x: rnd(),
    y: rnd(),
    z: 0.5 + rnd() * 0.5,
    p: rnd() * Math.PI * 2,
  }));
}

interface BlownLeaf {
  x: number;
  y: number;
  r: number;
  s: number;
}

export default function FrontTreeCanvas({
  domains,
  metaDomains,
  proposals = [],
  maxDepth,
  formula,
  realRings,
  knowledgeCount,
  milestoneName,
  activeBands,
  matchedIds,
  selectedId,
  canContribute,
  canDirectBranch = true,
  onSelect,
  onSelectProposal,
  onBranchFrom,
  onOpenMetaTab,
}: FrontTreeCanvasProps) {
  const tokens = useTokens();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const projectedRef = useRef<ProjectedFrontTree | null>(null);
  const metaBoxesRef = useRef<MetaRootLabelBox[]>([]);
  const spritesRef = useRef<HTMLCanvasElement[]>([]);
  const paletteRef = useRef<DynamicScenePalette | null>(null);
  const paletteKeyRef = useRef<string>('');
  const particlesRef = useRef(createParticles());
  const blownRef = useRef<BlownLeaf[]>([]);

  const [weatherSel, setWeatherSel] = useState<WeatherSelection>(readStoredWeather);
  const [timeSpeed, setTimeSpeed] = useState<TimeSpeed>(readStoredSpeed);
  const [clockText, setClockText] = useState<string>(() => {
    const initW = readStoredWeather();
    return formatClockLabel(beijingHourNow(), initW === 'auto' ? 'sun' : initW);
  });
  const clockTextRef = useRef<string>(clockText);
  const [hovered, setHovered] = useState<{ id: number; proposalId?: number; name: string; depth: number; knowledgeCount: number; locked?: boolean } | null>(null);
  const [hoveredMeta, setHoveredMeta] = useState<MetaRootLabelBox | null>(null);
  const [replayState, setReplayState] = useState<'idle' | 'playing' | 'paused'>('idle');
  const [statusNote, setStatusNote] = useState<string>('');
  const [motion, setMotion] = useState<MotionState>(getMotionState);
  const reduced = motion.reduced;
  const systemReduced = motion.systemReduced;

  const model = useMemo(() => buildFrontTreeModel(domains, metaDomains, maxDepth, proposals), [domains, metaDomains, maxDepth, proposals]);
  const matchedSet = useMemo(() => (matchedIds ? new Set(matchedIds) : null), [matchedIds]);

  void activeBands;

  const realRingsNum = parseRingsNumber(realRings.rings_total);
  const formulaRingsNum = parseRingsNumber(formula.rings_total);

  const animRef = useRef((() => {
    const initHour = beijingHourNow();
    const initSel = readStoredWeather();
    const initKind: WeatherKind = initSel === 'auto' ? 'sun' : initSel;
    const initPreset = WEATHER_PRESETS[initKind];
    const initReduced = getMotionState().reduced;
    return {
      width: 0,
      height: 0,
      dpr: 1,
      dv: Math.min(VISUAL_MAX_DEPTH, maxDepth),
      targetDv: Math.min(VISUAL_MAX_DEPTH, maxDepth),
      dvStart: Math.min(VISUAL_MAX_DEPTH, maxDepth),
      dvAnimStartAt: 0,
      dvAnimDurationMs: 2400,
      ringsFrom: realRingsNum,
      ringsTo: realRingsNum,
      ringsCur: realRingsNum,
      ang: 0,
      vel: 0,
      time: 0,
      scale: 0,
      lod: initialLodFor(model.writtenCount, model.visualDepth) as 0 | 1 | 2,
      dragX: null as number | null,
      dragMoved: 0,
      autoRotate: true,
      sproutStart: new Map<number, number>(),
      // 天气与时间模拟（从当前北京时间开始）
      hour: initHour,
      speed: readStoredSpeed() as TimeSpeed,
      wsel: initSel as WeatherSelection,
      wnow: initKind as WeatherKind,
      wnext: initHour + 8,
      held: 0,
      wCur: { ...initPreset } as WeatherParams,
      cover: initKind === 'snow' && initReduced ? 1 : 0,
      cloudX: 260,
      frameSeq: 0,
      // 重放态（由倍速控制快慢）
      replayMode: 'idle' as 'idle' | 'playing' | 'paused',
      replayShown: 0,
      replayDepth: 0,
      replayElapsed: 0,
      replayStepBudget: 0.25,
      replaySeedProgress: 0,
      replayDefaultSpeed: 1,
      needsDraw: true,
      lastFrameTs: 0,
    };
  })());

  const prevSnapshotRef = useRef<{ ids: Set<number>; depth: number; rings: number; initialized: boolean }>({
    ids: new Set(),
    depth: maxDepth,
    rings: realRingsNum,
    initialized: false,
  });

  useEffect(() => {
    const prev = prevSnapshotRef.current;
    const now = performance.now();
    const curIds = new Set(domains.filter((d) => d.status !== 'withdrawn').map((d) => d.id));
    const curRings = parseRingsNumber(realRings.rings_total);
    const a = animRef.current;
    a.lod = initialLodFor(model.writtenCount, model.visualDepth);

    if (!prev.initialized) {
      prev.initialized = true;
      prev.ids = curIds;
      prev.depth = maxDepth;
      prev.rings = curRings;
      a.dv = Math.min(VISUAL_MAX_DEPTH, maxDepth);
      a.targetDv = a.dv;
      a.ringsCur = curRings;
      a.ringsFrom = curRings;
      a.ringsTo = curRings;
      a.needsDraw = true;
      return;
    }

    let addedCount = 0;
    if (!reduced) {
      for (const id of curIds) {
        if (!prev.ids.has(id)) {
          a.sproutStart.set(id, now);
          addedCount++;
        }
      }
    }

    const nextVisual = Math.min(VISUAL_MAX_DEPTH, maxDepth);
    if (maxDepth > prev.depth && !reduced) {
      a.dvStart = a.dv;
      a.targetDv = nextVisual;
      a.dvAnimStartAt = now;
      a.dvAnimDurationMs = 2400;
      a.ringsFrom = prev.rings;
      a.ringsTo = curRings;
      setStatusNote(`长到第 ${maxDepth} 层：枝变 ${fmtBig(formula.domain_count)}，根变 ${fmtBig(formula.meta_count)}`);
    } else if (maxDepth !== prev.depth) {
      a.dv = nextVisual;
      a.targetDv = nextVisual;
      a.ringsCur = curRings;
      a.ringsFrom = curRings;
      a.ringsTo = curRings;
      setStatusNote('');
    } else if (curRings !== prev.rings) {
      a.ringsFrom = prev.rings;
      a.ringsTo = curRings;
      a.dvStart = a.dv;
      a.dvAnimStartAt = reduced ? 0 : now;
      a.dvAnimDurationMs = 900;
      if (reduced) a.ringsCur = curRings;
      if (curRings > prev.rings) setStatusNote(`树干多了一圈，现在 ${fmtBig(curRings)} 圈`);
    } else if (addedCount > 0) {
      setStatusNote(`新长出 ${addedCount} 根枝并展开新叶`);
    }

    prev.ids = curIds;
    prev.depth = maxDepth;
    prev.rings = curRings;
    a.needsDraw = true;
  }, [domains, maxDepth, realRings.rings_total, formula.domain_count, formula.meta_count, model.writtenCount, model.visualDepth, reduced]);

  // 监听单一动效状态源（系统 prefers-reduced-motion + 用户在本浏览器的选择）
  useEffect(() => subscribeMotionState((next) => {
    setMotion(next);
    animRef.current.needsDraw = true;
    animRef.current.lastFrameTs = performance.now();
  }), []);

  const highlightSet = useMemo(() => {
    const target = hovered?.id ?? selectedId;
    return ancestorPathOf(model.parentMap, target);
  }, [hovered?.id, selectedId, model.parentMap]);

  useEffect(() => {
    animRef.current.needsDraw = true;
  }, [highlightSet, matchedSet]);

  const drawFrameRef = useRef<((now: number) => void) | null>(null);

  const ensureMotionByUserAction = () => {
    const cur = getMotionState();
    if (cur.reduced) {
      writeMotionOverride('play');
    }
  };

  const handleMotionToggle = () => {
    const cur = getMotionState();
    writeMotionOverride(cur.reduced ? 'play' : 'pause');
  };

  const handleWeatherChange = (next: WeatherSelection) => {
    setWeatherSel(next);
    try { window.localStorage.setItem(STORAGE_WEATHER_KEY, next); } catch { /* ignore */ }
    const a = animRef.current;
    a.wsel = next;
    const activeKind: WeatherKind = next === 'auto' ? a.wnow : next;
    if (next !== 'auto') a.wnow = next;
    // 用户主动选了天气也算要它动：直接开动并记住在这个浏览器里
    ensureMotionByUserAction();
    const nextLabel = formatClockLabel(a.hour, activeKind);
    clockTextRef.current = nextLabel;
    setClockText(nextLabel);
    a.needsDraw = true;
  };

  const handleSpeedChange = (next: TimeSpeed) => {
    setTimeSpeed(next);
    try { window.localStorage.setItem(STORAGE_SPEED_KEY, String(next)); } catch { /* ignore */ }
    const a = animRef.current;
    a.speed = next;
    // 用户主动选了非零倍速也算要它动：直接开动并记住在这个浏览器里
    if (next > 0) ensureMotionByUserAction();
    a.needsDraw = true;
  };

  // 核心绘制函数
  const drawFrame = useCallback((now: number) => {
    const cv = canvasRef.current;
    if (!cv) return;
    const g = cv.getContext('2d');
    if (!g) return;
    const a = animRef.current;
    if (a.width <= 0 || a.height <= 0) return;

    const frameStart = performance.now();
    const dt = a.lastFrameTs > 0 ? Math.min(0.05, Math.max(0.001, (now - a.lastFrameTs) / 1000)) : 0.016;
    a.lastFrameTs = now;
    if (!reduced) a.time += dt;

    // 1. 推进时间与天气（1 倍 = 60 秒过一天；自己变至少停 6 秒不闪；减少动态效果时冻结时间与动态雨雪）
    const spd = reduced ? 0 : a.speed;
    const ds = dt * spd;
    if (!reduced) {
      a.hour = (a.hour + ds * 0.4) % 24;
      a.held += dt;
      if (a.wsel === 'auto' && a.held >= 6) {
        const diff = ((a.hour - a.wnext) % 24 + 24) % 24;
        if (diff < 12 || a.held >= 24) {
          a.held = 0;
          const choices = AUTO_WEATHER_POOL.filter((x) => x !== a.wnow);
          a.wnow = choices[Math.floor(Math.random() * choices.length)];
          a.wnext = (a.hour + 6 + Math.random() * 6) % 24;
        }
      }
      const targetWeather = WEATHER_PRESETS[a.wsel === 'auto' ? a.wnow : a.wsel];
      const wk = 1 - Math.exp(-dt * (1 + Math.min(spd, 10) * 0.25));
      a.wCur.cloud += (targetWeather.cloud - a.wCur.cloud) * wk;
      a.wCur.rain += (targetWeather.rain - a.wCur.rain) * wk;
      a.wCur.snow += (targetWeather.snow - a.wCur.snow) * wk;
      a.wCur.wind += (targetWeather.wind - a.wCur.wind) * wk;
      // 积雪随下雪慢慢变白，停雪后慢慢化（下雨化得更快）；倍速为 0 时仍随真实时间缓变，选下雪立即可见覆雪
      const coverDt = Math.max(dt, ds);
      a.cover = clamp(a.cover + coverDt * (a.wCur.snow > 0.4 ? 0.08 : -0.06 - a.wCur.rain * 0.1));
      a.cloudX += dt * (5 + a.wCur.wind * 34) * (1 + Math.min(spd, 10) * 0.3);
    } else {
      const staticKind: WeatherKind = a.wsel === 'auto' ? 'sun' : a.wsel;
      Object.assign(a.wCur, WEATHER_PRESETS[staticKind]);
      a.cover = staticKind === 'snow' ? 1 : 0;
    }

    const activeWeather: WeatherKind = reduced
      ? (a.wsel === 'auto' ? 'sun' : a.wsel)
      : (a.wsel === 'auto' ? a.wnow : a.wsel);
    const nextClock = formatClockLabel(a.hour, activeWeather);
    if (nextClock !== clockTextRef.current) {
      clockTextRef.current = nextClock;
      setClockText(nextClock);
    }

    // 重建昼夜 + 云量 + 积雪动态配色与叶片精灵（按实际夜色/霞光/云量/积雪量化键缓存，高倍速白昼/深夜零重建且复用离屏画布）
    const pKey = [
      Math.round(computeNightness(a.hour) * 24),
      Math.round(computeDawnDuskGlow(a.hour) * 12),
      Math.round(a.wCur.cloud * 10),
      Math.round(a.cover * 12),
    ].join('|');
    if (!paletteRef.current || pKey !== paletteKeyRef.current) {
      paletteKeyRef.current = pKey;
      const nextPal = computeScenePalette(a.hour, a.wCur.cloud, a.cover, '#007466', '#4FC3B0', tokens.colors.warning);
      paletteRef.current = nextPal;
      spritesRef.current = refreshLeafSprites(nextPal.leaf, spritesRef.current);
    }
    const P = paletteRef.current;

    // 2. 推进「从种子长起」真实时间线重放（倍速管快慢，放完停在现在）
    if (a.replayMode === 'playing') {
      const replaySpd = reduced ? 1 : (a.speed > 0 ? a.speed : a.replayDefaultSpeed);
      const rdt = dt * replaySpd;
      const total = model.chronological.length;
      if (total === 0) {
        a.replaySeedProgress = Math.min(1, a.replaySeedProgress + rdt / 1.8);
        a.dv = 0;
        if (a.replaySeedProgress >= 1) {
          a.replayMode = 'idle';
          setReplayState('idle');
          setStatusNote('根已经扎好了，种下第一个领域就会长出叶子');
        }
      } else {
        a.replayElapsed += rdt;
        // 高倍速下每帧最多连续推进多条，保证 30 倍顺滑收尾
        let stepsThisFrame = 0;
        while (a.replayElapsed >= a.replayStepBudget && a.replayShown < total && stepsThisFrame < 24) {
          a.replayElapsed -= a.replayStepBudget;
          stepsThisFrame++;
          const item = model.chronological[a.replayShown];
          a.replayShown += 1;
          if (!reduced) a.sproutStart.set(item.id, now);
          const nextDepth = Math.max(a.replayDepth, item.depth);
          const broke = nextDepth > a.replayDepth;
          a.replayDepth = nextDepth;
          a.targetDv = Math.min(VISUAL_MAX_DEPTH, nextDepth);
          const frac = total > 0 ? a.replayShown / total : 1;
          const targetR = mix(23, realRingsNum, frac);
          a.ringsFrom = a.ringsCur;
          a.ringsTo = targetR;
          a.dvStart = a.dv;
          a.dvAnimStartAt = reduced ? 0 : now;
          a.dvAnimDurationMs = Math.max(80, (broke ? 900 : 260) / Math.max(1, replaySpd));
          if (reduced) {
            a.dv = a.targetDv;
            a.ringsCur = targetR;
          }
          const baseSec = clamp(4.2 / Math.max(1, total), 0.018, 0.48);
          a.replayStepBudget = broke ? Math.max(0.55, baseSec * 1.8) : baseSec;
          setStatusNote(broke
            ? `重放至第 ${nextDepth} 层 · 「${item.name}」（${a.replayShown}/${total}）`
            : `重放：种下「${item.name}」（${a.replayShown}/${total}）`);
        }
        if (a.replayShown >= total && Math.abs(a.dv - a.targetDv) < 0.01) {
          a.dv = Math.min(VISUAL_MAX_DEPTH, maxDepth);
          a.targetDv = a.dv;
          a.ringsCur = realRingsNum;
          a.replayMode = 'idle';
          setReplayState('idle');
          setStatusNote('');
        }
      }
    }

    // 3. 推进层深与年轮平滑过渡
    if (reduced) {
      a.dv = a.targetDv;
      a.ringsCur = a.ringsTo;
    } else if (a.dvAnimStartAt > 0) {
      const p = clamp((now - a.dvAnimStartAt) / a.dvAnimDurationMs);
      const eased = 1 - ((1 - p) ** 3);
      a.dv = mix(a.dvStart, a.targetDv, eased);
      a.ringsCur = mix(a.ringsFrom, a.ringsTo, eased);
      if (p >= 1) {
        a.dv = a.targetDv;
        a.ringsCur = a.ringsTo;
        a.dvAnimStartAt = 0;
      }
    } else if (Math.abs(a.dv - a.targetDv) > 0.001) {
      a.dv = a.dv < a.targetDv ? Math.min(a.targetDv, a.dv + dt * 1.1) : Math.max(a.targetDv, a.dv - dt * 2.2);
    }

    // 4. 推进旋转角
    if (a.dragX === null) {
      a.vel *= 0.92;
      if (Math.abs(a.vel) < 0.0001) a.vel = 0;
      a.ang += a.vel + (reduced || !a.autoRotate ? 0 : dt * 0.055);
    }

    // 5. 新建枝抽芽进度表
    let sproutProgress: Map<number, number> | undefined;
    if (a.sproutStart.size > 0) {
      sproutProgress = new Map();
      for (const [id, started] of a.sproutStart.entries()) {
        const prog = reduced ? 1 : (now - started) / 1300;
        if (prog >= 1) a.sproutStart.delete(id);
        else sproutProgress.set(id, prog);
      }
    }

    // 6. 纯函数投影（确定性计算 2D 屏幕坐标 + 风摆）
    const proj = projectFrontTree(model, {
      width: a.width,
      height: a.height,
      depthVal: a.dv,
      ringsValue: a.ringsCur,
      angle: a.ang,
      time: a.time,
      reducedMotion: reduced,
      lod: a.lod,
      windStrength: a.wCur.wind,
      visibleChronoCount: a.replayMode !== 'idle' ? a.replayShown : undefined,
      sproutProgress,
      prevScale: a.scale,
      dt,
    });
    a.scale = proj.scale;
    projectedRef.current = proj;

    const W = a.width;
    const H = a.height;
    const DP = a.dpr;
    const { cx, gy, scale: S, baseHeight: base, trunkHalfWidth: tw, crownRadius: rad } = proj;

    // 写入只读度量供自动化截图与回归测试核验（高帧率下按需节流，避免每帧写 DOM 属性）
    a.frameSeq += 1;
    const treeH = Math.max(40, gy - proj.crownTopY);
    const seedlingMix = clamp(1 - a.dv / 1.4);
    const matureHalf = tw * S;
    const saplingHalf = Math.min(matureHalf, treeH * 0.017);
    const trunkBaseHalf = mix(matureHalf, saplingHalf, seedlingMix);
    const trunkFlare = mix(1.5, 0.25, seedlingMix);
    const trunkBaseWidthPx = trunkBaseHalf * (1 + trunkFlare) * 2;
    if (reduced || a.frameSeq === 1 || a.frameSeq % 15 === 0) {
      cv.dataset.gyRatio = (gy / Math.max(1, H)).toFixed(4);
      cv.dataset.crownTopRatio = (proj.crownTopY / Math.max(1, H)).toFixed(4);
      cv.dataset.treeAboveGroundRatio = (treeH / Math.max(1, gy)).toFixed(4);
      cv.dataset.trunkWidthRatio = (trunkBaseWidthPx / Math.max(1, treeH)).toFixed(4);
      cv.dataset.canopyWidthRatio = (proj.canopyWidth / Math.max(1, W)).toFixed(4);
      cv.dataset.weather = activeWeather;
      cv.dataset.hour = a.hour.toFixed(2);
      cv.dataset.nightness = P.nightness.toFixed(2);
      cv.dataset.skyTop = P.sky[0];
    }

    g.setTransform(DP, 0, 0, DP, 0, 0);
    g.lineCap = 'round';
    g.lineJoin = 'round';

    // ── 背景：昼夜渐变天空 + 星星 + 日月弧线 + 飘云 + 两层远山 + 泥土 ──
    const skyGrad = g.createLinearGradient(0, 0, 0, gy);
    P.sky.forEach((c, i) => skyGrad.addColorStop(i / 2, c));
    g.fillStyle = skyGrad;
    g.fillRect(0, 0, W, H);

    // 星空（夜色 > 0.3 且非厚云遮挡）
    if (P.nightness > 0.3) {
      g.fillStyle = '#FFFFFF';
      const starVis = clamp((P.nightness - 0.3) * 1.3) * (1 - a.wCur.cloud * 0.95);
      if (starVis > 0.02) {
        for (let i = 0; i < 90; i++) {
          const twinkle = reduced ? 0.72 : 0.35 + 0.6 * Math.abs(Math.sin(a.time * 0.7 + i));
          g.globalAlpha = starVis * twinkle;
          const sz = i % 7 ? 1.4 : 2.4;
          g.fillRect((i * 197.3) % W, (i * 83.7) % (gy * 0.8), sz, sz);
        }
        g.globalAlpha = 1;
      }
    }

    // 太阳与月亮沿地平线弧线运行
    const drawOrb = (u: number, color: string, radiusRatio: number) => {
      if (u < -0.08 || u > 1.08) return;
      g.fillStyle = color;
      g.globalAlpha = 1 - a.wCur.cloud * 0.55;
      g.beginPath();
      g.arc(
        W * mix(0.06, 0.94, u),
        gy - Math.sin(clamp(u, 0, 1) * Math.PI) * gy * 0.76 + gy * 0.06,
        Math.min(W, H) * radiusRatio,
        0,
        Math.PI * 2,
      );
      g.fill();
      g.globalAlpha = 1;
    };
    const hMod = ((a.hour % 24) + 24) % 24;
    drawOrb((hMod - 5.5) / 13.5, P.sun, 0.052);
    drawOrb(((hMod + 6) % 24) / 11.5 - 0.02, P.moon, 0.04);

    // 漂浮云朵（云量越多越密）
    g.fillStyle = P.cloud;
    for (let i = 0; i < 11; i++) {
      const al = clamp(2 + a.wCur.cloud * 9 - i);
      if (al <= 0.01) continue;
      g.globalAlpha = al * 0.86;
      const z = (0.6 + ((i * 37) % 10) / 14) * Math.min(W, 900) * 0.1;
      const x = ((i * W * 0.137 + a.cloudX * (0.6 + (i % 4) * 0.2)) % (W + z * 5)) - z * 2.5;
      const y = gy * (0.08 + (((i * 29) % 10) / 10) * 0.36);
      g.beginPath();
      for (const [dx, dy, q] of [[-1.2, 0.15, 0.5], [-0.5, -0.12, 0.72], [0.35, -0.2, 0.8], [1.1, 0.12, 0.55]] as const) {
        g.moveTo(x + dx * z + q * z * 0.8, y + dy * z);
        g.arc(x + dx * z, y + dy * z, q * z * 0.8, 0, Math.PI * 2);
      }
      g.rect(x - z * 1.2, y + z * 0.1, z * 2.3, z * 0.45);
      g.fill();
    }
    g.globalAlpha = 1;

    // 远山
    const drawHill = (yBase: number, amp: number, freq: number, color: string) => {
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(0, H);
      for (let x = 0; x <= W + 24; x += 24) {
        g.lineTo(x, yBase - amp * (Math.sin(x * freq + amp) + 0.5 * Math.sin(x * freq * 2.3 + 1)));
      }
      g.lineTo(W, H);
      g.fill();
    };
    drawHill(gy - H * 0.05, H * 0.022, 0.004, P.hill[0]);
    drawHill(gy - H * 0.018, H * 0.014, 0.0065, P.hill[1]);

    // 泥土
    const soilGrad = g.createLinearGradient(0, gy, 0, H);
    P.soil.forEach((c, i) => soilGrad.addColorStop(i, c));
    g.fillStyle = soilGrad;
    g.fillRect(0, gy + 2, W, H - gy);

    // ── 根系 ──
    const rootWidth = (k: number) => Math.max(0.7, 0.75 * Math.sqrt(2 ** Math.max(0, a.dv - k)) * 1.45);
    const drawRoots = (front: boolean) => {
      for (let k = proj.roots.length - 1; k >= 0; k--) {
        const layer = proj.roots[k];
        if (layer.length === 0) continue;
        const w = Math.max(front ? 0.7 : 0.6, rootWidth(k) * S);
        g.strokeStyle = front ? P.root[1] : P.root[0];
        g.lineWidth = w;
        g.beginPath();
        for (const n of layer) {
          if ((n.z >= 0) !== front || n.featured) continue;
          g.moveTo(n.x0, n.y0);
          g.quadraticCurveTo(n.xm, n.ym, n.x, n.y);
        }
        g.stroke();
      }
    };
    drawRoots(false);
    drawRoots(true);

    // 生效系统元领域主根（加粗突出）
    const featuredRoots = proj.roots[0]?.filter((r) => r.featured) ?? [];
    if (featuredRoots.length > 0) {
      const fw = Math.max(2.6, rootWidth(0) * S * 1.55);
      g.strokeStyle = P.root[0];
      g.lineWidth = fw + 1.4;
      g.beginPath();
      for (const n of featuredRoots) {
        g.moveTo(n.x0, n.y0);
        g.quadraticCurveTo(n.xm, n.ym, n.x, n.y);
      }
      g.stroke();

      g.strokeStyle = P.root[1];
      g.lineWidth = fw;
      g.beginPath();
      for (const n of featuredRoots) {
        g.moveTo(n.x0, n.y0);
        g.quadraticCurveTo(n.xm, n.ym, n.x, n.y);
      }
      g.stroke();
    }

    // 草带
    g.fillStyle = P.grass;
    g.fillRect(0, gy - 3, W, 8);

    // ── 树枝绘制：未写的第 1 层主枝画成带弧度的嫩枝 + 浅绿芽点（芽不算叶），更深层光枝画浅色细枝；已写枝画立体树皮 ──
    const girthRatio = clamp(trunkGirthFor(a.ringsCur) / (2.1 * Math.sqrt(Math.max(23, formulaRingsNum)) + 3), 0.34, 1.15);
    const branchWidth = (k: number) => 0.86 * Math.sqrt(3 ** Math.max(0, a.dv - k)) * mix(1.9, 1, clamp(a.dv / 4)) * girthRatio;
    const shootColor = mixHex(P.bark[1], P.leaf[1], 0.32);
    const budFill = mixHex(P.leaf[4], '#DFF5B0', 0.36);
    const budStroke = P.leaf[2];
    const drawBranchStrokes = (front: boolean) => {
      // 未写的更深层光枝（k >= 1）：浅色细枝
      g.strokeStyle = P.bare;
      g.lineWidth = Math.max(0.75, 0.85 * Math.min(1.2, S));
      g.globalAlpha = 0.62;
      g.beginPath();
      for (let k = proj.branches.length - 1; k >= 1; k--) {
        for (const n of proj.branches[k]) {
          if (n.occupied || n.proposalId !== null || (n.z >= 0) !== front) continue;
          g.moveTo(n.x0, n.y0);
          g.quadraticCurveTo(n.xm, n.ym, n.x, n.y);
        }
      }
      g.stroke();
      g.globalAlpha = 1;

      // 未写的第 0 层主枝：带弧度的嫩枝 + 枝梢浅绿芽点（芽不算叶、不算写了的）
      const l0 = proj.branches[0] ?? [];
      const shootW = Math.max(1.3, 1.85 * Math.min(1.15, S));
      g.strokeStyle = shootColor;
      g.lineWidth = shootW;
      g.globalAlpha = 0.88;
      g.beginPath();
      for (const n of l0) {
        if (n.occupied || n.proposalId !== null || (n.z >= 0) !== front) continue;
        g.moveTo(n.x0, n.y0);
        g.quadraticCurveTo(n.xm, n.ym, n.x, n.y);
      }
      g.stroke();
      g.globalAlpha = 1;

      // 嫩枝梢头的浅绿芽点
      const budRx = Math.max(2.6, Math.min(4.2, 2.3 * S));
      const budRy = budRx * 0.56;
      g.fillStyle = budFill;
      g.strokeStyle = budStroke;
      g.lineWidth = 0.9;
      for (const n of l0) {
        if (n.occupied || n.proposalId !== null || (n.z >= 0) !== front) continue;
        const tipAng = Math.atan2(n.y - n.ym, n.x - n.xm);
        const bx = n.x + Math.cos(tipAng) * budRx * 0.55;
        const by = n.y + Math.sin(tipAng) * budRx * 0.55;
        g.beginPath();
        g.ellipse(bx, by, budRx, budRy, tipAng, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }

      // 待审分叉：虚线嫩枝 + 梢头嫩芽（点开就能审，不计入年轮）
      g.save();
      g.setLineDash([5, 4]);
      g.strokeStyle = P.highlight;
      g.lineWidth = Math.max(2, 2.4 * Math.min(1.15, S));
      g.beginPath();
      const pendingTips: ProjectedBranch[] = [];
      for (let k = proj.branches.length - 1; k >= 0; k--) {
        for (const n of proj.branches[k]) {
          if (n.proposalId === null || (n.z >= 0) !== front) continue;
          g.moveTo(n.x0, n.y0);
          g.quadraticCurveTo(n.xm, n.ym, n.x, n.y);
          pendingTips.push(n);
        }
      }
      g.stroke();
      g.setLineDash([]);
      for (const n of pendingTips) {
        const tipAng = Math.atan2(n.y - n.ym, n.x - n.xm);
        g.fillStyle = budFill;
        g.strokeStyle = P.highlight;
        g.lineWidth = 1.2;
        g.beginPath();
        g.ellipse(n.x + Math.cos(tipAng) * 3, n.y + Math.sin(tipAng) * 3, Math.max(3.8, budRx * 1.25), Math.max(2.2, budRy * 1.25), tipAng, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
      g.restore();

      // 已写领域占住的枝：立体树皮
      for (let k = proj.branches.length - 1; k >= 0; k--) {
        const layer = proj.branches[k];
        if (layer.length === 0) continue;
        const w = Math.max(front ? 0.9 : 0.8, branchWidth(k) * S);
        const passes: readonly (readonly [number, number, string])[] = w > 3 && (a.lod === 0 || k <= 2)
          ? [[0, 1, P.bark[1]], [-0.24, 0.3, P.bark[2]], [0.3, 0.26, P.bark[0]]]
          : [[0, 1, front ? P.bark[1] : P.bark[0]]];
        for (const [of, ww, co] of passes) {
          g.strokeStyle = co;
          g.lineWidth = w * ww;
          g.beginPath();
          for (const n of layer) {
            if (!n.occupied || (n.z >= 0) !== front) continue;
            const o = w * of;
            g.moveTo(n.x0 + o, n.y0);
            g.quadraticCurveTo(n.xm + o, n.ym, n.x + o * 0.6, n.y);
          }
          g.stroke();
        }
      }
    };

    const drawLeaves = (front: boolean) => {
      const sprites = spritesRef.current;
      if (sprites.length === 0) return;
      const leafCap = a.lod === 2 ? 2 : a.lod === 1 ? 6 : 18;
      const windSwayFreq = 1.6 + a.wCur.wind * 2;
      const windSwayAmp = 0.1 + a.wCur.wind * 0.13;
      for (let k = proj.branches.length - 1; k >= 0; k--) {
        const layer = proj.branches[k];
        if (layer.length === 0) continue;
        const baseCount = LEAF_COUNTS[Math.min(k, LEAF_COUNTS.length - 1)];
        const leafSize = LEAF_SIZES[Math.min(k, LEAF_SIZES.length - 1)];
        for (const n of layer) {
          if (!n.occupied || (n.z >= 0) !== front) continue;
          const dim = matchedSet && n.domainId !== null && !matchedSet.has(n.domainId);
          const densityFactor = 0.55 + Math.min(1.65, Math.log2(n.knowledgeCount + 1) * 0.55);
          const count = Math.max(1, Math.min(leafCap, Math.round(baseCount * densityFactor)));
          const scaleFactor = leafSize * S * n.sproutScale * (front ? 1 : 1.12) / 22;
          if (dim) g.globalAlpha = 0.32;
          for (let i = 0; i < count; i++) {
            const angL = n.f * 3 + i * 2.4;
            const spreadR = count > 1 ? Math.sqrt((i + 0.6) / count) * (k < 2 ? 24 : 14) * S : 3 * S;
            const lx = n.x + Math.cos(angL) * spreadR;
            const ly = n.y + Math.sin(angL) * spreadR * 0.8;
            const shade = clamp(
              Math.round(1.5 + (n.z / rad) * 1.5 + ((gy - ly) / Math.max(1, S) / rad) * 0.55 - Math.sin(angL) * 0.8 + Math.cos(angL) * 0.4 + ((n.f % 1) - 0.5) * 1.4),
              0,
              4,
            );
            const rot = angL + (reduced ? 0 : Math.sin(a.time * windSwayFreq + n.f) * windSwayAmp);
            const c = Math.cos(rot) * scaleFactor;
            const s = Math.sin(rot) * scaleFactor;
            g.setTransform(DP * c, DP * s, -DP * s, DP * c, DP * lx, DP * ly);
            g.drawImage(sprites[front ? shade : Math.max(0, shade - 1)], -8, -15);
          }
          if (dim) g.globalAlpha = 1;
        }
      }
      g.setTransform(DP, 0, 0, DP, 0, 0);
    };

    // 背面枝叶
    drawBranchStrokes(false);
    drawLeaves(false);

    // ── 树干：第 0 层小苗细干收尖（底宽 ≤ 树高 5%），长大后平滑过渡为厚重年轮树干 ──
    const trunkTopTaper = mix(0.42, 0.86, seedlingMix);
    const trunkX = (y: number, sideSign: number) => {
      const t = y / Math.max(1, base);
      return cx + sideSign * (trunkBaseHalf * (1 - trunkTopTaper * t) + trunkBaseHalf * trunkFlare * Math.max(0, 1 - t * 6) ** 2);
    };
    const trunkSide = (frac: number): [number, number][] => {
      const pts: [number, number][] = [];
      for (let i = 0; i <= 20; i++) {
        const y = base * 1.02 * (i / 20);
        pts.push([trunkX(y, mix(-1, 1, frac)), gy - y * S + (i ? 0 : 3)]);
      }
      return pts;
    };
    const fillBand = (left: [number, number][], right: [number, number][], color: string) => {
      g.fillStyle = color;
      g.beginPath();
      left.forEach((p, i) => (i ? g.lineTo(p[0], p[1]) : g.moveTo(p[0], p[1])));
      for (let i = right.length - 1; i >= 0; i--) g.lineTo(right[i][0], right[i][1]);
      g.closePath();
      g.fill();
    };
    const leftEdge = trunkSide(0);
    const rightEdge = trunkSide(1);
    const trunkMidColor = seedlingMix > 0 ? mixHex(P.bark[1], shootColor, seedlingMix * 0.45) : P.bark[1];
    fillBand(leftEdge, rightEdge, trunkMidColor);
    fillBand(leftEdge, trunkSide(0.22), P.bark[2]);
    fillBand(trunkSide(0.76), rightEdge, P.bark[0]);

    const grainCount = seedlingMix > 0.7 ? 3 : Math.min(24, 4 + Math.round(Math.sqrt(a.ringsCur) / 1.6));
    for (let i = 0; i < grainCount; i++) {
      const u = (i + 0.5) / grainCount;
      const startFrac = ((i * 41) % 17) / 17 * 0.5;
      g.strokeStyle = i % 3 ? P.bark[0] : P.bark[2];
      g.lineWidth = Math.max(0.6, trunkBaseHalf * 2 * 0.012);
      g.beginPath();
      for (let j = 0; j <= 7; j++) {
        const y = base * (startFrac + j * 0.06);
        const x = trunkX(y, mix(-1, 1, u) + Math.sin(j * 1.3 + i) * 0.03);
        if (j === 0) g.moveTo(x, gy - y * S);
        else g.lineTo(x, gy - y * S);
      }
      g.stroke();
    }

    // 正面枝叶
    drawBranchStrokes(true);
    drawLeaves(true);

    // ── 高亮选中 / 悬停路径 ──
    if (highlightSet.size > 0) {
      const hitRootBranch = proj.branches[0]?.find((b) => b.domainId !== null && highlightSet.has(b.domainId));
      if (hitRootBranch) {
        g.strokeStyle = P.highlightGlow;
        g.lineWidth = Math.max(4, tw * S * 0.36);
        g.beginPath();
        g.moveTo(cx, gy + 4);
        g.lineTo(hitRootBranch.x0, hitRootBranch.y0);
        g.stroke();
      }
      for (let k = 0; k < proj.branches.length; k++) {
        const w = Math.max(3, branchWidth(k) * S + 2.5);
        for (const b of proj.branches[k]) {
          if (b.domainId === null || !highlightSet.has(b.domainId)) continue;
          g.strokeStyle = P.highlightGlow;
          g.lineWidth = w + 2.5;
          g.beginPath();
          g.moveTo(b.x0, b.y0);
          g.quadraticCurveTo(b.xm, b.ym, b.x, b.y);
          g.stroke();

          g.strokeStyle = P.highlight;
          g.lineWidth = w;
          g.beginPath();
          g.moveTo(b.x0, b.y0);
          g.quadraticCurveTo(b.xm, b.ym, b.x, b.y);
          g.stroke();

          g.fillStyle = P.highlightGlow;
          g.beginPath();
          g.arc(b.x, b.y, Math.max(4, w * 0.7), 0, Math.PI * 2);
          g.fill();
        }
      }
    }

    // ── 参照人影 ──
    {
      const ph = Math.max(14, Math.min(48, 26 * S));
      const px = cx - (tw * 2.6 + 34) * S;
      if (px > 18 && px < W - 18) {
        g.fillStyle = P.figure;
        g.beginPath();
        g.arc(px, gy - ph * 0.89, ph * 0.11, 0, Math.PI * 2);
        g.fill();
        g.beginPath();
        g.roundRect(px - ph * 0.13, gy - ph * 0.76, ph * 0.26, ph * 0.42, ph * 0.09);
        g.fill();
        g.fillRect(px - ph * 0.11, gy - ph * 0.4, ph * 0.09, ph * 0.4);
        g.fillRect(px + ph * 0.02, gy - ph * 0.4, ph * 0.09, ph * 0.4);
      }
    }

    // ── 雨、雪、风吹落叶（减少动态效果时不播雨雪和飘叶动画，仅保留静态景色） ──
    if (!reduced) {
      const drops = particlesRef.current;
      if (a.wCur.rain > 0.03) {
        const m = Math.floor(drops.length * a.wCur.rain);
        const sl = a.wCur.wind * 9;
        g.strokeStyle = P.rainColor;
        g.globalAlpha = 0.55;
        g.lineWidth = 1.3;
        g.beginPath();
        for (let i = 0; i < m; i++) {
          const d = drops[i];
          d.y += dt * 1.7 * d.z;
          if (d.y > 1) { d.y = 0; d.x = Math.random(); }
          const x = d.x * (W + 80) + d.y * sl * 8 - 40;
          const y = d.y * (gy + 4);
          g.moveTo(x, y);
          g.lineTo(x - sl * d.z, y - 17 * d.z);
        }
        g.stroke();
        g.globalAlpha = 1;
      }

      if (a.wCur.snow > 0.03) {
        const m = Math.floor(drops.length * a.wCur.snow);
        g.fillStyle = '#FFFFFF';
        g.beginPath();
        for (let i = 0; i < m; i++) {
          const d = drops[i];
          d.y += dt * 0.13 * d.z;
          if (d.y > 1) { d.y = 0; d.x = Math.random(); }
          const x = (d.x * (W + 60) + Math.sin(a.time * 0.8 + d.p) * 16 + d.y * a.wCur.wind * 60) % (W + 30);
          const y = d.y * (gy + 2);
          const q = 1.4 + d.z * 2.2;
          g.moveTo(x + q, y);
          g.arc(x, y, q, 0, Math.PI * 2);
        }
        g.fill();
      }

      const blown = blownRef.current;
      const sprites = spritesRef.current;
      const maxBlown = a.lod === 2 ? 12 : 16;
      if (a.wCur.wind > 1 && model.writtenCount > 0 && blown.length < maxBlown && Math.random() < dt * 10) {
        blown.push({
          x: cx + (Math.random() - 0.5) * 0.4 * W,
          y: gy * (0.2 + Math.random() * 0.4),
          r: Math.random() * Math.PI * 2,
          s: 1 + Math.floor(Math.random() * 4),
        });
      }
      if (sprites.length > 0 && blown.length > 0) {
        for (let i = blown.length - 1; i >= 0; i--) {
          const d = blown[i];
          d.x += dt * 150 * a.wCur.wind;
          d.y += dt * (26 + 30 * Math.sin(a.time * 3 + d.r));
          d.r += dt * 4;
          if (d.x > W + 20 || d.y > gy) {
            blown.splice(i, 1);
            continue;
          }
          const c = Math.cos(d.r) * 0.3;
          const s = Math.sin(d.r) * 0.3;
          g.setTransform(DP * c, DP * s, -DP * s, DP * c, DP * d.x, DP * d.y);
          g.drawImage(sprites[d.s % sprites.length], -24, -15);
        }
        g.setTransform(DP, 0, 0, DP, 0, 0);
      }
    }

    // ── 右侧树干年轮剖面（带高对比度底牌，夜/雪/黄昏均清晰可读） ──
    if (W > 720 && gy > 140) {
      const maxR = Math.max(28, Math.min(72, W * 0.058, (gy - 96) * 0.42));
      const r = maxR * clamp(0.32 + Math.sqrt(Math.max(23, a.ringsCur)) / 36, 0.36, 1);
      const rx0 = W - r - 28;
      const ry0 = gy - r - 18;
      const ringLines = Math.min(Math.round(a.ringsCur), 46);
      g.fillStyle = P.bark[1];
      g.beginPath();
      g.arc(rx0, ry0, r + 4, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = P.wood;
      g.beginPath();
      g.arc(rx0, ry0, r, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = P.ringLine;
      for (let i = 1; i < ringLines; i++) {
        g.lineWidth = i % 5 ? 0.6 : 1.1;
        g.beginPath();
        g.ellipse(rx0, ry0, (r * i) / ringLines, ((r * i) / ringLines) * (1 - 0.03 * (i % 3)), i, 0, Math.PI * 2);
        g.stroke();
      }
      g.font = '600 12px "Segoe UI","Microsoft YaHei",system-ui,sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      const exactPrefix = realRings.exact || a.replayMode !== 'idle' ? '' : '约 ';
      const ringCap = `树干 ${exactPrefix}${fmtBig(Math.round(a.ringsCur))} 圈`;
      const capW = g.measureText(ringCap).width + 14;
      const capY = ry0 - r - 16;
      g.fillStyle = P.labelBg;
      g.beginPath();
      g.roundRect(rx0 - capW / 2, capY - 10, capW, 20, 6);
      g.fill();
      g.fillStyle = P.labelInk;
      g.fillText(ringCap, rx0, capY + 0.5);
    }

    // ── 第 1 层领域常驻标签（12 根以内全标，放不下就错开）+ 待审分叉虚线标签 + 锁定小锁标 ──
    {
      g.font = '600 12px "Segoe UI","Microsoft YaHei",system-ui,sans-serif';
      const lockedById = new Map<number, boolean>();
      for (const b of proj.branches[0] ?? []) {
        if (b.domainId !== null && b.locked) lockedById.set(b.domainId, true);
      }
      const l1Boxes = layoutLevel1BranchLabels(proj, highlightSet, (text) => g.measureText(text).width);
      cv.dataset.level1Labels = String(l1Boxes.length);
      cv.dataset.level1LabelNames = l1Boxes.map((b) => b.domainName).join(',');
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      for (const box of l1Boxes) {
        const dist = Math.hypot(box.cx - box.anchorX, box.cy - box.anchorY);
        if (dist > 26) {
          g.strokeStyle = box.highlighted ? P.highlight : P.labelBorder;
          g.lineWidth = 1;
          g.globalAlpha = 0.65;
          g.beginPath();
          g.moveTo(box.anchorX, box.anchorY);
          g.lineTo(box.cx, box.cy);
          g.stroke();
          g.globalAlpha = 1;
        }
        const shownText = lockedById.get(box.domainId) ? `🔒 ${box.text}` : box.text;
        const padW = Math.max(box.x2 - box.x1, g.measureText(shownText).width + 14);
        const rx = clamp(box.cx - padW / 2, 8, W - padW - 8);
        g.save();
        g.fillStyle = P.labelBg;
        g.strokeStyle = box.highlighted ? P.highlight : P.labelBorder;
        g.lineWidth = box.highlighted ? 1.8 : 1;
        g.beginPath();
        g.roundRect(rx, box.y1, padW, box.y2 - box.y1, 6);
        g.fill();
        g.stroke();
        g.restore();
        g.fillStyle = P.labelInk;
        g.fillText(shownText, rx + padW / 2, box.cy + 0.5);
      }

      const pendingAll = proj.branches.flatMap((layer) => layer.filter((b) => b.proposalId !== null && b.domainName));
      for (const b of pendingAll.slice(0, 10)) {
        const shortBase = [...b.domainName].length > 10 ? `${[...b.domainName].slice(0, 9).join('')}…` : b.domainName;
        const text = `待审·${shortBase}`;
        const twPx = g.measureText(text).width + 14;
        const thPx = 22;
        const lx = clamp(b.x, twPx / 2 + 8, W - twPx / 2 - 8);
        const ly = clamp(b.y - 14, 72, gy - 16);
        g.save();
        g.setLineDash([4, 3]);
        g.fillStyle = P.labelBg;
        g.strokeStyle = P.highlight;
        g.lineWidth = 1.6;
        g.beginPath();
        g.roundRect(lx - twPx / 2, ly - thPx / 2, twPx, thPx, 6);
        g.fill();
        g.stroke();
        g.restore();
        g.fillStyle = P.labelInk;
        g.fillText(text, lx, ly + 0.5);
      }
    }

    // ── 生效系统元领域主根名字：按数量左右均分，最新加的在最上，无连线、不压根、不出画布 ──
    const metaBoxes = layoutMetaRootLabels(proj, (text, fontSize) => {
      g.font = `600 ${fontSize}px "Segoe UI","Microsoft YaHei",system-ui,sans-serif`;
      return g.measureText(text).width;
    });
    metaBoxesRef.current = metaBoxes;
    if (metaBoxes.length > 0) {
      g.textBaseline = 'middle';
      for (const box of metaBoxes) {
        g.font = `600 ${box.fontSize}px "Segoe UI","Microsoft YaHei",system-ui,sans-serif`;
        g.textAlign = box.align;
        g.fillStyle = P.rootLabelBg;
        g.beginPath();
        g.roundRect(box.x1, box.y1, box.x2 - box.x1, box.y2 - box.y1, 5);
        g.fill();
        if (box.isOverflow) {
          g.strokeStyle = P.highlight;
          g.lineWidth = 1;
          g.stroke();
        }
        g.fillStyle = P.rootLabelInk;
        g.fillText(box.label, box.textX, box.textY);
      }
    }

    // ── 单帧耗时守卫：超 14ms 自动降一档细度 ──
    const elapsed = performance.now() - frameStart;
    if (elapsed > 14 && a.lod < 2) {
      a.lod = (a.lod + 1) as 0 | 1 | 2;
    }
    a.needsDraw = false;
  }, [model, maxDepth, reduced, highlightSet, matchedSet, realRingsNum, formulaRingsNum, realRings.exact, tokens.colors.warning]);

  drawFrameRef.current = drawFrame;

  // 尺寸监听（ResizeObserver）
  useEffect(() => {
    const cv = canvasRef.current;
    const stage = stageRef.current;
    if (!cv || !stage) return;

    const resize = () => {
      const r = Math.min(2, window.devicePixelRatio || 1);
      const w = stage.clientWidth;
      const h = stage.clientHeight;
      if (w <= 0 || h <= 0) return;
      cv.width = Math.round(w * r);
      cv.height = Math.round(h * r);
      animRef.current.width = w;
      animRef.current.height = h;
      animRef.current.dpr = r;
      animRef.current.scale = 0;
      animRef.current.needsDraw = true;
      if (reduced) drawFrameRef.current?.(performance.now());
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [reduced]);

  // 动画主循环：页面隐藏/切走/减少动态效果时停画
  useEffect(() => {
    let rafId: number | null = null;
    let alive = true;

    const tick = (now: number) => {
      if (!alive) return;
      if (document.visibilityState === 'hidden') {
        rafId = null;
        return;
      }
      drawFrameRef.current?.(now);
      if (reduced) {
        if (animRef.current.replayMode === 'playing' || animRef.current.needsDraw) {
          rafId = requestAnimationFrame(tick);
        } else {
          rafId = null;
        }
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    const kick = () => {
      if (!alive || document.visibilityState === 'hidden') return;
      if (rafId === null) {
        animRef.current.lastFrameTs = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else {
        animRef.current.needsDraw = true;
        kick();
      }
    };

    document.addEventListener('visibilitychange', onVis);
    kick();

    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVis);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [reduced, replayState, model, highlightSet, weatherSel, timeSpeed]);

  // 指针交互：拖动绕着看 + 悬停显名 + 点击打开抽屉
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const a = animRef.current;
    a.dragX = e.clientX;
    a.dragMoved = 0;
    a.autoRotate = false;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const a = animRef.current;
    const cv = canvasRef.current;
    if (!cv) return;
    if (a.dragX !== null) {
      const dx = e.clientX - a.dragX;
      a.dragMoved += Math.abs(dx);
      a.vel = dx * 0.006;
      a.ang += a.vel;
      a.dragX = e.clientX;
      a.needsDraw = true;
      if (reduced) drawFrameRef.current?.(performance.now());
      return;
    }
    const proj = projectedRef.current;
    if (!proj) return;
    const rect = cv.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const metaHit = hitTestMetaRootLabel(metaBoxesRef.current, mx, my);
    if (metaHit) {
      if (hovered !== null) setHovered(null);
      if (hoveredMeta?.metaId !== metaHit.metaId) setHoveredMeta(metaHit);
      return;
    }
    if (hoveredMeta !== null) setHoveredMeta(null);

    const hit: ProjectedBranch | null = hitTestFrontBranch(proj, mx, my, 14);
    if (hit && hit.proposalId !== null) {
      if (hovered?.proposalId !== hit.proposalId) {
        setHovered({ id: -hit.proposalId, proposalId: hit.proposalId, name: hit.domainName, depth: hit.domainDepth, knowledgeCount: hit.knowledgeCount });
      }
    } else if (hit && hit.domainId !== null) {
      if (hovered?.id !== hit.domainId) {
        setHovered({ id: hit.domainId, name: hit.domainName, depth: hit.domainDepth, knowledgeCount: hit.knowledgeCount, locked: hit.locked });
      }
    } else if (hovered !== null) {
      setHovered(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const a = animRef.current;
    const wasClick = a.dragX !== null && a.dragMoved < 6;
    a.dragX = null;
    if (!wasClick) return;
    const proj = projectedRef.current;
    const cv = canvasRef.current;
    if (!proj || !cv) return;
    const rect = cv.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const metaHit = hitTestMetaRootLabel(metaBoxesRef.current, mx, my);
    if (metaHit?.isOverflow) {
      onOpenMetaTab?.();
      return;
    }
    const hit = hitTestFrontBranch(proj, mx, my, 16);
    if (hit && hit.proposalId !== null) {
      onSelectProposal?.(hit.proposalId);
      return;
    }
    if (hit && hit.domainId !== null) {
      onSelect(hit.domainId);
    }
  };

  const handlePointerLeave = () => {
    animRef.current.dragX = null;
    if (hovered !== null) setHovered(null);
    if (hoveredMeta !== null) setHoveredMeta(null);
  };

  // 顶上「从种子长起」：按真实建立时间重放，倍速管快慢，放完停在现在的样子；点了也算要它动
  const handleReplayToggle = () => {
    const a = animRef.current;
    if (a.replayMode === 'playing') {
      a.replayMode = 'paused';
      setReplayState('paused');
      return;
    }
    ensureMotionByUserAction();
    if (a.replayMode === 'paused') {
      a.replayMode = 'playing';
      a.lastFrameTs = performance.now();
      setReplayState('playing');
      return;
    }
    a.replayMode = 'playing';
    a.replayShown = 0;
    a.replayDepth = 0;
    a.replayElapsed = 0;
    a.replayStepBudget = 0.25;
    a.replaySeedProgress = 0;
    a.dv = 0;
    a.targetDv = 0;
    a.dvStart = 0;
    a.dvAnimStartAt = 0;
    a.ringsCur = 23;
    a.ringsFrom = a.ringsCur;
    a.ringsTo = a.ringsCur;
    a.sproutStart.clear();
    a.scale = 0;
    a.lastFrameTs = performance.now();
    setReplayState('playing');
    setStatusNote('从种子开始，按真实建立时间重放…');
  };

  const replayLabel = replayState === 'playing' ? '停一下' : replayState === 'paused' ? '接着长' : '从种子长起';
  const ringsText = `树干 ${realRings.exact ? '' : '约 '}${fmtBig(realRings.rings_total)} 圈`;
  const ariaLabel = `知识树正面视角：第 ${maxDepth} 层，${ringsText}，枝位 ${fmtBig(formula.domain_count)}，已写 ${fmtBig(model.writtenCount)} 个领域、${fmtBig(knowledgeCount)} 条词，根 ${fmtBig(formula.meta_count)} 条。键盘与读屏操作请切换上方「大纲」标签。`;

  return (
    <div ref={stageRef} className="wm-kt-front-stage" data-testid="kt-front-stage">
      <canvas
        ref={canvasRef}
        className={hovered || hoveredMeta?.isOverflow ? 'wm-kt-front-canvas wm-kt-front-canvas-pointer' : 'wm-kt-front-canvas'}
        role="img"
        aria-label={ariaLabel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerLeave}
        onPointerLeave={handlePointerLeave}
      />

      {/* 左上：服务端公式数字、实长年轮与当前景色时刻（实体面卡片保证夜/雪/黄昏均高对比可读） */}
      <div className="wm-kt-front-hud" aria-live="polite" data-testid="kt-front-hud">
        <div className="wm-kt-front-hud-main wm-num">
          第 {maxDepth} 层 · {ringsText} · {milestoneName}
        </div>
        <div className="wm-kt-front-hud-sub wm-num">
          枝位 {fmtBig(formula.domain_count)}，写了 {fmtBig(model.writtenCount)} · 词条 {fmtBig(knowledgeCount)} · 根 {fmtBig(formula.meta_count)}
          {maxDepth > VISUAL_MAX_DEPTH ? '（画到第 6 层细度，数字照实）' : ''}
        </div>
        <div className="wm-kt-front-hud-clock wm-num" data-testid="kt-front-clock">
          {clockText}
        </div>
        {statusNote && <div className="wm-kt-front-hud-note">{statusNote}</div>}
      </div>

      {/* 右上：从种子长起 + 天气与时间倍速下拉（使用现成组件，鼠标操作） */}
      <div className="wm-kt-front-actions" data-testid="kt-front-actions">
        <Space size={6} wrap>
          <Select<WeatherSelection>
            size="small"
            className="wm-kt-front-select"
            aria-label="天气"
            data-testid="kt-weather-select"
            value={weatherSel}
            onChange={handleWeatherChange}
            options={WEATHER_OPTIONS}
          />
          <Select<TimeSpeed>
            size="small"
            className="wm-kt-front-select"
            aria-label="时间倍速"
            data-testid="kt-speed-select"
            value={timeSpeed}
            onChange={handleSpeedChange}
            options={SPEED_OPTIONS}
          />
          <Button
            size="small"
            type="primary"
            icon={replayState === 'playing' ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
            onClick={handleReplayToggle}
          >
            {replayLabel}
          </Button>
        </Space>
      </div>

      {/* 仅在鼠标指向枝条或地下系统元领域标签时短暂浮出提示，平时画布底部保持干净 */}
      {hovered && (
        <div className="wm-kt-front-hover-tip" data-testid="kt-front-hover-tip">
          {hovered.proposalId ? (
            <><strong>待审分叉 · {hovered.name}</strong> · 含 {hovered.knowledgeCount} 条解释（点击审批）</>
          ) : (
            <><strong>{hovered.locked ? '🔒 ' : ''}{hovered.name}</strong> · 第 {hovered.depth} 层 · {hovered.knowledgeCount} 条词条（点击打开详情）</>
          )}
        </div>
      )}
      {!hovered && hoveredMeta && (
        <div className="wm-kt-front-hover-tip wm-kt-front-meta-tip" data-testid="kt-front-meta-tip">
          <div>
            <strong>{hoveredMeta.label}</strong>
            {hoveredMeta.metaTerm ? ` · ${hoveredMeta.metaTerm}` : ''}
          </div>
          {hoveredMeta.metaDef && (
            <div className="wm-kt-front-meta-tip-def">{hoveredMeta.metaDef}</div>
          )}
        </div>
      )}

      {/* 右下：系统关闭动画效果（或用户手动停住）时给明示与一键切换 */}
      {(systemReduced || motion.override === 'pause') && (
        <div className="wm-kt-front-motion-bar" data-testid="kt-motion-banner">
          {reduced && <span className="wm-kt-front-motion-text">你的电脑关了动画效果，树先停着。</span>}
          <Button
            size="small"
            type={reduced ? 'primary' : 'default'}
            data-testid="kt-motion-toggle"
            onClick={handleMotionToggle}
          >
            {reduced ? '让它动起来' : '停住'}
          </Button>
        </div>
      )}

      {/* 0 个领域时保留「种下第一个领域」入口，贴在左上数字卡下方不遮树与云 */}
      {model.writtenCount === 0 && (
        <div className="wm-kt-front-empty" data-testid="kt-front-empty">
          <Typography.Text strong className="wm-kt-empty-title">根已经扎好了，等第一根枝</Typography.Text>
          <Typography.Paragraph type="secondary" className="wm-kt-front-empty-desc">
            种下第一个领域，它就会长出叶子。
          </Typography.Paragraph>
          {canContribute && (
            <Button type="primary" size="small" icon={<PlusOutlined />} onClick={() => onBranchFrom(0)}>
              {canDirectBranch ? '种下第一个领域' : '提交分叉'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
