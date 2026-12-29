/**
 * 知识树「正面看」立体树画布（Three.js 0.188.0，仅打开「正面看」时按需下载，不影响其他页面体积）。
 *
 * 画面忠实复刻样稿（天空/昼夜/云星/日光/阴影/树皮/叶脉/草地/野花/远山/雨雪/浮尘/萤火/落叶/根部金光流），
 * 接真数据、可射线拾取点击开抽屉、支持 24 名字防重防遮树干、三档画质与自动降档、无 WebGL/低帧率自动退回平面树、
 * 沿用 158 甲 motion-pref 单源动画开关，且切走/滚出停画、离开释放全部显存。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as T from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Button, Select, Space, Typography } from 'antd';
import { PauseCircleOutlined, PlayCircleOutlined, PlusOutlined } from '@ant-design/icons';
import {
  fmtBig,
  type DepthFormula,
  type DomainTreeNode,
  type EnrichedBranchProposal,
  type GrowthEvent,
  type MetaDomain,
  type RealRingsFormula,
} from '../../knowledge-tree-api';
import {
  TIME_SPEEDS,
  WEATHER_LABELS,
  beijingHourNow,
  clamp,
  formatClockLabel,
  type TimeSpeed,
  type WeatherKind,
  type WeatherSelection,
} from './front-tree-layout';
import { getMotionState, subscribeMotionState, writeMotionOverride } from './motion-pref';
import {
  STORAGE_3D_QUALITY_KEY,
  TREE3D_QUALITY_CONFIGS,
  VISUAL_MAX_DEPTH_3D,
  buildTree3DLayout,
  computeTree3DBounds,
  computeTree3DCameraFrame,
  decideQualityAfterProbe,
  filterVisible3DLabels,
  isSoftwareWebGLRenderer,
  layout3DDomainLabels,
  mulberry32,
  type ScreenLabelInput,
  type Tree3DBounds,
  type Tree3DQuality,
  type Tree3DTube,
} from './tree3d-layout';

export interface FrontTree3DCanvasProps {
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
  initialLowQuality?: boolean;
  allowSoftwareStay?: boolean;
  onReady?: () => void;
  onSelect: (nodeId: number) => void;
  onSelectProposal?: (proposalId: number) => void;
  onBranchFrom: (parentId: number) => void;
  onOpenMetaTab?: () => void;
  onFallback2D: (reason: string) => void;
}

const STORAGE_WEATHER_KEY = 'wm.ktree.weather';
const STORAGE_SPEED_KEY = 'wm.ktree.speed';
const EMPTY_PROPOSALS: EnrichedBranchProposal[] = [];
const AUTO_WEATHER_POOL: readonly WeatherKind[] = ['sun', 'sun', 'cloud', 'rain', 'wind', 'snow'];
const VALID_WEATHERS = new Set<string>(['auto', 'sun', 'cloud', 'rain', 'wind', 'snow']);
const VALID_SPEEDS = new Set<number>(TIME_SPEEDS);
const VALID_QUALITIES = new Set<string>(['high', 'medium', 'low']);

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

const QUALITY_OPTIONS: { value: Tree3DQuality; label: string }[] = [
  { value: 'high', label: '画质：高' },
  { value: 'medium', label: '画质：中' },
  { value: 'low', label: '画质：低' },
];

type WxParams = { c: number; w: number; r: number; s: number; d: number; f: number };
const WX: Record<WeatherKind, WxParams> = {
  sun: { c: 0.32, w: 0.22, r: 0, s: 0, d: 1, f: 0.0085 },
  cloud: { c: 0.72, w: 0.35, r: 0, s: 0, d: 0.72, f: 0.013 },
  rain: { c: 1.05, w: 0.5, r: 1, s: 0, d: 0.4, f: 0.015 },
  wind: { c: 0.55, w: 1.0, r: 0, s: 0, d: 0.9, f: 0.01 },
  snow: { c: 0.98, w: 0.24, r: 0, s: 1, d: 0.62, f: 0.015 },
};

// 昼夜 10 关键帧（逐字对齐样稿 tree.js，不跟浅/深主题走）
const KEY: readonly [number, string, string, string, number, number][] = [
  [0, '#071230', '#1b3157', '#8fabea', 1.05, 1.15],
  [4.6, '#0c1b40', '#33426a', '#8fabea', 1.0, 1.1],
  [6.2, '#3a6cab', '#ffb27c', '#ffa860', 3.2, 1.1],
  [8, '#1f74c9', '#bfe0ea', '#ffe2b0', 4.6, 1.7],
  [12, '#1668c4', '#a9d8ee', '#fff3da', 5.2, 1.9],
  [16, '#2273c4', '#d3e2d2', '#ffe0a4', 4.9, 1.7],
  [18.1, '#3c5596', '#ff9a55', '#ff8f3e', 3.9, 1.15],
  [19.5, '#1a2658', '#8a5270', '#9a90d0', 1.0, 1.0],
  [21, '#081434', '#1c325a', '#8fabea', 1.05, 1.15],
  [24, '#071230', '#1b3157', '#8fabea', 1.05, 1.15],
];

const SWAY = `uniform float time,wind,grow,snow;
vec3 sway(vec3 p){float k=pow(max(p.y,0.)*.1,1.6);float a=time*(.7+wind*.9);
 return vec3((sin(a+p.x*.22+p.z*.3)+.45*sin(a*2.3+p.x*.6)+wind*.9)*k*(.05+wind*.42),0.,cos(a*.8+p.x*.3)*k*(.04+wind*.16));}`;

const NOISE = `float h21(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float vn(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h21(i),h21(i+vec2(1,0)),f.x),mix(h21(i+vec2(0,1)),h21(i+1.),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<5;i++){s+=a*vn(p);p=p*2.03+vec2(17.,9.);a*=.5;}return s;}`;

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

function readStoredQuality(): Tree3DQuality {
  try {
    const raw = window.localStorage.getItem(STORAGE_3D_QUALITY_KEY);
    if (raw && VALID_QUALITIES.has(raw)) return raw as Tree3DQuality;
  } catch { /* ignore */ }
  return 'high';
}

function parseRingsNumber(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 23;
}

function hill(x: number, z: number): number {
  const d = Math.max(0, -z - 7);
  return Math.sin(x * 0.09 + 1) * Math.min(d * 0.05, 1.5)
    + Math.sin(x * 0.21 + z * 0.13) * Math.min(d * 0.02, 0.5)
    + d * 0.028;
}

function makeCanvasTex(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  srgb = true,
): T.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (ctx) draw(ctx, w, h);
  const tex = new T.CanvasTexture(c);
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

function buildTextures() {
  const R = mulberry32(7);
  const rr = (a: number, b: number) => a + (b - a) * R();

  const barkH = makeCanvasTex(256, 512, (g, w, h) => {
    g.fillStyle = '#777';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 620; i++) {
      const x = R() * w, y = R() * h, l = rr(40, 190), v = R() < 0.55 ? 0 : 255;
      g.strokeStyle = `rgba(${v},${v},${v},${rr(0.05, 0.32)})`;
      g.lineWidth = rr(1, 6);
      for (const o of [-w, 0, w]) {
        for (const q of [-h, 0, h]) {
          g.beginPath();
          g.moveTo(x + o, y + q);
          g.bezierCurveTo(x + o + 8, y + q + l * 0.3, x + o - 9, y + q + l * 0.6, x + o + 3, y + q + l);
          g.stroke();
        }
      }
    }
  }, false);

  const barkC = makeCanvasTex(256, 512, (g, w, h) => {
    g.fillStyle = '#6e4f38';
    g.fillRect(0, 0, w, h);
    const cols = ['#3d2a1d', '#8d6b4c', '#553c2a', '#a2825f', '#5f6a42'];
    const alphas = ['22', '44', '55'];
    for (let i = 0; i < 520; i++) {
      const x = R() * w, y = R() * h, l = rr(30, 170);
      g.strokeStyle = cols[Math.floor(R() * 5)] + alphas[Math.floor(R() * 3)];
      g.lineWidth = rr(1, 7);
      for (const o of [-w, 0, w]) {
        for (const q of [-h, 0, h]) {
          g.beginPath();
          g.moveTo(x + o, y + q);
          g.lineTo(x + o + rr(-1, 1), y + q + l);
          g.stroke();
        }
      }
    }
  }, true);

  const leafT = makeCanvasTex(256, 256, (g, w, h) => {
    g.clearRect(0, 0, w, h);
    const one = (x: number, y: number, a: number, s: number) => {
      g.save();
      g.translate(x, y);
      g.rotate(a);
      g.scale(s, s);
      const k = Math.floor(rr(200, 255));
      g.fillStyle = `rgb(${k},${k},${k})`;
      g.beginPath();
      g.moveTo(0, 0);
      g.bezierCurveTo(22, -14, 24, -52, 0, -78);
      g.bezierCurveTo(-24, -52, -22, -14, 0, 0);
      g.fill();
      g.strokeStyle = 'rgba(255,255,255,.75)';
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(0, -74);
      for (let i = 1; i < 6; i++) {
        g.moveTo(0, -i * 11);
        g.lineTo(13, -i * 11 - 9);
        g.moveTo(0, -i * 11);
        g.lineTo(-13, -i * 11 - 9);
      }
      g.stroke();
      g.fillStyle = 'rgba(0,0,0,.13)';
      g.beginPath();
      g.moveTo(0, 0);
      g.bezierCurveTo(22, -14, 24, -52, 0, -78);
      g.fill();
      g.restore();
    };
    g.strokeStyle = '#9a8a6a';
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(128, 252);
    g.quadraticCurveTo(120, 150, 130, 70);
    g.stroke();
    for (const [x, y, a, s] of [
      [128, 82, 0, 1], [127, 130, -0.95, 1.05], [127, 125, 0.95, 1.05],
      [126, 172, -1.25, 1], [127, 168, 1.2, 1], [128, 100, -0.45, 0.9],
      [128, 100, 0.5, 0.9], [128, 205, -1.5, 0.75], [128, 205, 1.5, 0.75],
    ] as const) {
      one(x, y, a, s);
    }
  }, true);

  const soilT = makeCanvasTex(1024, 512, (g, w, h) => {
    const q = g.createLinearGradient(0, 0, 0, h);
    q.addColorStop(0, '#2d1e13');
    q.addColorStop(0.12, '#4c3220');
    q.addColorStop(0.45, '#6a472c');
    q.addColorStop(1, '#3a281b');
    g.fillStyle = q;
    g.fillRect(0, 0, w, h);
    const cols = ['#1d120a', '#8a6342', '#a57c55', '#3b2616'];
    const alphas = ['22', '33', '55'];
    for (let i = 0; i < 15000; i++) {
      g.fillStyle = cols[Math.floor(R() * 4)] + alphas[Math.floor(R() * 3)];
      g.fillRect(R() * w, R() * h, rr(1, 4), rr(1, 3));
    }
    for (let i = 0; i < 9; i++) {
      const y = rr(60, h);
      g.strokeStyle = `rgba(${R() < 0.5 ? '20,12,6' : '190,145,95'},.14)`;
      g.lineWidth = rr(4, 20);
      g.beginPath();
      g.moveTo(0, y);
      for (let x = 0; x <= w; x += 64) {
        g.lineTo(x, y + Math.sin((x / w) * Math.PI * 2 * (1 + (i % 3)) + i) * 9);
      }
      g.stroke();
    }
    for (let i = 0; i < 130; i++) {
      const x = R() * w, y = rr(40, h), r = rr(2, 11);
      const k = Math.floor(rr(90, 165));
      g.fillStyle = 'rgba(0,0,0,.35)';
      g.beginPath();
      g.ellipse(x + 1, y + 2, r * 1.25, r * 0.85, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = `rgb(${k},${Math.floor(k * 0.9)},${Math.floor(k * 0.76)})`;
      g.beginPath();
      g.ellipse(x, y, r * 1.2, r * 0.8, rr(-0.4, 0.4), 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(255,245,225,.18)';
      g.beginPath();
      g.ellipse(x - r * 0.3, y - r * 0.25, r * 0.55, r * 0.3, 0, 0, Math.PI * 2);
      g.fill();
    }
  }, true);
  soilT.repeat.set(5, 1);

  const flowerT = makeCanvasTex(64, 64, (k) => {
    for (let i = 0; i < 6; i++) {
      k.save();
      k.translate(32, 32);
      k.rotate((i * Math.PI) / 3);
      k.fillStyle = '#fff';
      k.beginPath();
      k.ellipse(0, -15, 8, 14, 0, 0, Math.PI * 2);
      k.fill();
      k.restore();
    }
    k.fillStyle = '#ffc93a';
    k.beginPath();
    k.arc(32, 32, 8, 0, Math.PI * 2);
    k.fill();
  }, true);

  return { barkH, barkC, leafT, soilT, flowerT };
}

interface TubeGeometryBuild {
  geometry: T.BufferGeometry;
  triOwnerId: Int32Array; // 每三角形对应的 domainId（或 proposalId），-1 表示树干/空枝
  vertexOwnerId: Int32Array; // 每顶点对应的 domainId，供搜索高亮/暗淡与悬停刷新
}

function buildTubesGeometry(tubes: readonly Tree3DTube[], useProposalId = false): TubeGeometryBuild {
  const p: number[] = [];
  const n: number[] = [];
  const u: number[] = [];
  const c: number[] = [];
  const b: number[] = [];
  const d: number[] = [];
  const hi: number[] = [];
  const idx: number[] = [];
  const triOwners: number[] = [];
  const vertOwners: number[] = [];

  const nx = new T.Vector3();
  const up = new T.Vector3();
  const tVec = new T.Vector3();

  for (const tube of tubes) {
    const pts = tube.points;
    const rad = tube.radii;
    const sides = tube.sides;
    const N = pts.length;
    if (N < 2) continue;
    const base = p.length / 3;
    const owner = useProposalId ? (tube.proposalId ?? -1) : (tube.domainId ?? -1);
    nx.set(1, 0, 0);
    let L = 0;
    for (let i = 0; i < N; i++) {
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(N - 1, i + 1)];
      tVec.set(next.x - prev.x, next.y - prev.y, next.z - prev.z).normalize();
      nx.addScaledVector(tVec, -nx.dot(tVec));
      if (nx.lengthSq() < 1e-4) nx.set(0, 0, 1).addScaledVector(tVec, -tVec.z);
      nx.normalize();
      up.crossVectors(tVec, nx);
      if (i > 0) {
        L += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
      }
      const bi = T.MathUtils.lerp(tube.b0, tube.b1, i / (N - 1));
      const r = rad[i];
      for (let j = 0; j <= sides; j++) {
        const a = (j / sides) * Math.PI * 2;
        const cs = Math.cos(a), sn = Math.sin(a);
        const vx = nx.x * cs + up.x * sn;
        const vy = nx.y * cs + up.y * sn;
        const vz = nx.z * cs + up.z * sn;
        p.push(pts[i].x + vx * r, pts[i].y + vy * r, pts[i].z + vz * r);
        n.push(vx, vy, vz);
        u.push((j / sides) * Math.max(1, Math.round(rad[0] * 5)), L * 0.42);
        c.push(pts[i].x, pts[i].y, pts[i].z);
        b.push(bi);
        d.push(tube.dist0 + L);
        hi.push(1.0);
        vertOwners.push(owner);
      }
      if (i > 0) {
        for (let j = 0; j < sides; j++) {
          const a0 = base + (i - 1) * (sides + 1) + j;
          const b0 = a0 + sides + 1;
          idx.push(a0, a0 + 1, b0, b0, a0 + 1, b0 + 1);
          triOwners.push(owner, owner);
        }
      }
    }
  }

  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(p, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(n, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(u, 2));
  g.setAttribute('aC', new T.Float32BufferAttribute(c, 3));
  g.setAttribute('aB', new T.Float32BufferAttribute(b, 1));
  g.setAttribute('aD', new T.Float32BufferAttribute(d, 1));
  g.setAttribute('aHi', new T.Float32BufferAttribute(hi, 1));
  g.setIndex(idx);
  g.computeBoundingSphere();

  return {
    geometry: g,
    triOwnerId: new Int32Array(triOwners),
    vertexOwnerId: new Int32Array(vertOwners),
  };
}

function drawRingsCrossSection(canvas: HTMLCanvasElement, ringsNum: number, ringsLabel: string) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const size = 84;
  if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
    canvas.width = size * dpr;
    canvas.height = size * dpr;
  }
  const g = canvas.getContext('2d');
  if (!g) return;
  g.save();
  g.scale(dpr, dpr);
  g.clearRect(0, 0, size, size);
  const cx = size / 2;
  const cy = size / 2 - 4;
  const R = 28;
  g.fillStyle = '#5a3a22';
  g.beginPath();
  g.arc(cx, cy, R + 3, 0, Math.PI * 2);
  g.fill();
  const grad = g.createRadialGradient(cx, cy, 2, cx, cy, R);
  grad.addColorStop(0, '#c69963');
  grad.addColorStop(0.55, '#dfc092');
  grad.addColorStop(1, '#b6844f');
  g.fillStyle = grad;
  g.beginPath();
  g.arc(cx, cy, R, 0, Math.PI * 2);
  g.fill();
  const visRings = Math.min(24, Math.max(4, Math.round(Math.log2(Math.max(2, ringsNum)) * 4)));
  for (let i = 1; i <= visRings; i++) {
    const r = (i / visRings) * (R - 2);
    g.strokeStyle = i % 3 === 0 ? 'rgba(90,54,26,0.52)' : 'rgba(116,74,38,0.34)';
    g.lineWidth = i % 3 === 0 ? 1.15 : 0.75;
    g.beginPath();
    g.arc(cx, cy, r, 0, Math.PI * 2);
    g.stroke();
  }
  g.font = '600 11px "PingFang SC","Microsoft YaHei",system-ui,sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const tw = g.measureText(ringsLabel).width + 10;
  g.fillStyle = 'rgba(26,18,12,0.82)';
  g.beginPath();
  g.roundRect(cx - tw / 2, size - 16, tw, 15, 5);
  g.fill();
  g.fillStyle = '#ffe6bd';
  g.fillText(ringsLabel, cx, size - 8.5);
  g.restore();
}

export default function FrontTree3DCanvas(props: FrontTree3DCanvasProps) {
  const {
    domains,
    metaDomains,
    proposals = EMPTY_PROPOSALS,
    maxDepth,
    formula,
    realRings,
    knowledgeCount,
    milestoneName,
    matchedIds,
    selectedId,
    canContribute,
    canDirectBranch = true,
    initialLowQuality = false,
    allowSoftwareStay = false,
    onReady,
    onSelect,
    onSelectProposal,
    onBranchFrom,
    onOpenMetaTab,
    onFallback2D,
  } = props;

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const leaderSvgRef = useRef<SVGSVGElement | null>(null);
  const labelLayerRef = useRef<HTMLDivElement | null>(null);
  const ringsCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const manualQualityRef = useRef(false);

  const [weatherSel, setWeatherSel] = useState<WeatherSelection>(readStoredWeather);
  const [timeSpeed, setTimeSpeed] = useState<TimeSpeed>(readStoredSpeed);
  const [quality, setQuality] = useState<Tree3DQuality>(() => {
    const w = typeof window !== 'undefined' ? (window as unknown as Record<string, unknown>) : null;
    if (w?.__WM_KT_KEEP_TIER__) return readStoredQuality();
    return initialLowQuality ? 'low' : readStoredQuality();
  });
  const [motion, setMotion] = useState(getMotionState);
  const [replayState, setReplayState] = useState<'idle' | 'playing'>('idle');
  const [clockText, setClockText] = useState(() => formatClockLabel(beijingHourNow(), 'sun'));
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [hoveredTip, setHoveredTip] = useState<{
    domainId: number | null;
    proposalId: number | null;
    name: string;
    depth: number;
    knowledgeCount: number;
    locked: boolean;
  } | null>(null);
  const [hoveredMeta, setHoveredMeta] = useState<{ name: string; metaTerm: string; metaDef: string } | null>(null);

  const { systemReduced, reduced } = motion;
  useEffect(() => subscribeMotionState(setMotion), []);

  const ringsNum = useMemo(() => parseRingsNumber(realRings.rings_total), [realRings.rings_total]);
  const qualityCfg = TREE3D_QUALITY_CONFIGS[quality];

  const layout = useMemo(
    () => buildTree3DLayout({
      domains,
      metaDomains,
      proposals,
      realRingsCount: ringsNum,
      maxDepth,
      leafBudget: qualityCfg.maxLeafClusters,
    }),
    [domains, metaDomains, proposals, ringsNum, maxDepth, qualityCfg.maxLeafClusters],
  );

  // 最新回调与搜索集放 ref，供渲染循环零重建读取
  const propsRef = useRef({
    onSelect,
    onSelectProposal,
    onOpenMetaTab,
    onFallback2D,
    onReady,
    allowSoftwareStay,
    matchedIds,
    selectedId,
    weatherSel,
    timeSpeed,
    reduced,
    quality,
    layout,
  });
  propsRef.current = {
    onSelect,
    onSelectProposal,
    onOpenMetaTab,
    onFallback2D,
    onReady,
    allowSoftwareStay,
    matchedIds,
    selectedId,
    weatherSel,
    timeSpeed,
    reduced,
    quality,
    layout,
  };

  // 记录已见过的领域编号，用于新种一根/新写一条的局部抽枝展开动画
  const knownDomainCountsRef = useRef<Map<number, number> | null>(null);
  const sproutMapRef = useRef<Map<number, number>>(new Map());
  useEffect(() => {
    const prev = knownDomainCountsRef.current;
    const nowMs = performance.now();
    if (prev !== null) {
      for (const d of domains) {
        if (d.status === 'withdrawn') continue;
        const oldCount = prev.get(d.id);
        if (oldCount === undefined || d.knowledge_count > oldCount) {
          sproutMapRef.current.set(d.id, nowMs);
        }
      }
    }
    const next = new Map<number, number>();
    for (const d of domains) {
      if (d.status !== 'withdrawn') next.set(d.id, d.knowledge_count);
    }
    knownDomainCountsRef.current = next;
  }, [domains]);

  // 绘制右下角年轮横截面
  useEffect(() => {
    const cv = ringsCanvasRef.current;
    if (!cv) return;
    const label = `树干 ${realRings.exact ? '' : '约 '}${fmtBig(realRings.rings_total)} 圈`;
    drawRingsCrossSection(cv, ringsNum, label);
  }, [ringsNum, realRings]);

  // 触发单帧绘制或开始「从种子长起」的桥接 ref
  const ctrlRef = useRef<{
    requestStaticFrame: () => void;
    startReplay: () => void;
    stopReplay: () => void;
    rebuildTreeMesh: () => void;
    refreshHighlights: () => void;
    setHoveredDomainId: (id: number | null) => void;
  }>({
    requestStaticFrame: () => undefined,
    startReplay: () => undefined,
    stopReplay: () => undefined,
    rebuildTreeMesh: () => undefined,
    refreshHighlights: () => undefined,
    setHoveredDomainId: () => undefined,
  });

  const ensureMotionByUserAction = useCallback(() => {
    if (propsRef.current.reduced) {
      writeMotionOverride('play');
      setStatusNote(null);
    }
  }, []);

  const handleWeatherChange = (v: WeatherSelection) => {
    setWeatherSel(v);
    try { window.localStorage.setItem(STORAGE_WEATHER_KEY, v); } catch { /* ignore */ }
    ensureMotionByUserAction();
    ctrlRef.current.requestStaticFrame();
  };

  const handleSpeedChange = (v: TimeSpeed) => {
    setTimeSpeed(v);
    try { window.localStorage.setItem(STORAGE_SPEED_KEY, String(v)); } catch { /* ignore */ }
    if (v !== 0) ensureMotionByUserAction();
    ctrlRef.current.requestStaticFrame();
  };

  const handleQualityChange = (v: Tree3DQuality) => {
    manualQualityRef.current = true;
    setQuality(v);
    try { window.localStorage.setItem(STORAGE_3D_QUALITY_KEY, v); } catch { /* ignore */ }
    setStatusNote(`已切换到${TREE3D_QUALITY_CONFIGS[v].label}画质`);
  };

  const handleMotionToggle = () => {
    if (reduced) {
      writeMotionOverride('play');
      setStatusNote(null);
    } else {
      writeMotionOverride('pause');
      setReplayState('idle');
      ctrlRef.current.stopReplay();
    }
  };

  const handleReplayToggle = () => {
    if (replayState === 'playing') {
      ctrlRef.current.stopReplay();
      setReplayState('idle');
      return;
    }
    ensureMotionByUserAction();
    ctrlRef.current.startReplay();
    setReplayState('playing');
    setStatusNote('从种子长起…');
  };

  // 主 Three.js 场景生命周期（画质变更时干净销毁并按新档位重建，离开页面全部释放显存）
  useEffect(() => {
    const stageEl = stageRef.current;
    const hostEl = canvasHostRef.current;
    const leaderSvgEl = leaderSvgRef.current;
    const labelLayerEl = labelLayerRef.current;
    if (!stageEl || !hostEl || !leaderSvgEl || !labelLayerEl) return;

    const mountStartMs = performance.now();
    const wGlobal = window as unknown as Record<string, unknown>;
    if (wGlobal.__WM_KT_FORCE_NO_WEBGL__) {
      propsRef.current.onFallback2D('这台电脑带不动立体树，先看平面的');
      return;
    }

    let renderer: T.WebGLRenderer;
    try {
      renderer = new T.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    } catch {
      propsRef.current.onFallback2D('这台电脑带不动立体树，先看平面的');
      return;
    }

    // 探测是否为软件 WebGL（无独显 SwiftShader / llvmpipe / WARP）：若未手动指定档位，立刻切低档省去高档阴影/辉光卡顿
    let glRendererName = '';
    try {
      const gl = renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      glRendererName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '') : String(gl.getParameter(gl.RENDERER) ?? '');
    } catch { /* ignore */ }
    const isSoftwareGl = isSoftwareWebGLRenderer(glRendererName);
    stageEl.dataset.tree3dRenderer = glRendererName;
    stageEl.dataset.tree3dSoftware = isSoftwareGl ? '1' : '0';
    if (isSoftwareGl && quality !== 'low' && !manualQualityRef.current && !wGlobal.__WM_KT_KEEP_TIER__) {
      const loseExt = renderer.getContext()?.getExtension('WEBGL_lose_context');
      renderer.dispose();
      loseExt?.loseContext();
      try { window.localStorage.setItem(STORAGE_3D_QUALITY_KEY, 'low'); } catch { /* ignore */ }
      setQuality('low');
      return;
    }

    const qCfg = TREE3D_QUALITY_CONFIGS[quality];
    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.shadowMap.enabled = qCfg.shadows;
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.shadowMap.autoUpdate = false;
    renderer.domElement.className = 'wm-kt-front-canvas';
    renderer.domElement.setAttribute('data-testid', 'kt-tree3d-canvas');
    hostEl.innerHTML = '';
    hostEl.appendChild(renderer.domElement);

    const onContextLost = (ev: Event) => {
      ev.preventDefault();
      propsRef.current.onFallback2D('这台电脑带不动立体树，先看平面的');
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);

    const scene = new T.Scene();
    const camera = new T.PerspectiveCamera(34, 1, 0.1, 400);
    scene.fog = new T.FogExp2(0xbcd3cf, 0.011);

    const U = {
      time: { value: 0 },
      wind: { value: 0.35 },
      grow: { value: 1 },
      snow: { value: 0 },
      wet: { value: 0 },
      sun: { value: new T.Vector3(0, 1, 0) },
      sunC: { value: new T.Color() },
      glow: { value: 0.4 },
      h: { value: 10 },
      cloud: { value: 0.35 },
      zen: { value: new T.Color() },
      hor: { value: new T.Color() },
      star: { value: 0 },
      night: { value: 0 },
    };

    const patchMat = <M extends T.Material>(
      m: M,
      vsHead: string,
      vs: readonly [string, string][],
      fsHead: string,
      fs: readonly [string, string][],
    ): M => {
      m.onBeforeCompile = (s) => {
        s.uniforms.time = U.time;
        s.uniforms.wind = U.wind;
        s.uniforms.grow = U.grow;
        s.uniforms.snow = U.snow;
        s.uniforms.wet = U.wet;
        s.uniforms.glow = U.glow;
        s.uniforms.sunW = U.sun;
        s.uniforms.sunC = U.sunC;
        s.uniforms.night = U.night;
        s.vertexShader = `${vsHead}\n${s.vertexShader}`;
        for (const [a, b] of vs) s.vertexShader = s.vertexShader.replace(a, b);
        s.fragmentShader = `${fsHead}\n${s.fragmentShader}`;
        for (const [a, b] of fs) s.fragmentShader = s.fragmentShader.replace(a, b);
      };
      m.customProgramCacheKey = () => vsHead + fsHead + fs.map(([a, b]) => a + b).join('|');
      return m;
    };

    // ── 天空球 ──
    const sky = new T.Mesh(
      new T.SphereGeometry(300, 48, 32),
      new T.ShaderMaterial({
        side: T.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: { ...U, sunW: U.sun },
        vertexShader: 'varying vec3 d;void main(){d=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
        fragmentShader: `varying vec3 d;uniform vec3 zen,hor,sunW,sunC;uniform float time,cloud,star;${NOISE}
void main(){vec3 v=normalize(d);float y=max(v.y,0.);vec3 c=mix(hor,zen,pow(smoothstep(.0,.42,y),.8));
 float s=max(dot(v,normalize(sunW)),0.);c+=sunC*(pow(s,900.)*7.+pow(s,60.)*.22+pow(s,7.)*.16);
 vec2 g=v.xy*vec2(230.,230.);float st=step(.991,h21(floor(g)))*smoothstep(.16+.2*h21(floor(g)+3.),.0,length(fract(g)-.5));
 c+=star*st*(.55+.45*sin(time*2.+h21(floor(g))*40.))*1.3;
 vec2 p=v.xz/(y+.16)*1.15+vec2(time*.008,time*.002);float n=fbm(p*1.25),n2=fbm(p*1.25+normalize(sunW.xz+.001)*.12);
 float k=smoothstep(.60-cloud*.42,.80-cloud*.3,n)*smoothstep(.0,.13,v.y);
 vec3 lit=mix(hor*.75+sunC*.62+vec3(.06),zen*.5+hor*.34,clamp((n2-.35)*1.7*(.5+cloud),0.,1.));
 c=mix(c,lit,k*.92);gl_FragColor=vec4(c,1.);}`,
      }),
    );
    sky.renderOrder = -10;
    scene.add(sky);

    // ── 灯光（逐字对齐样稿） ──
    const sun = new T.DirectionalLight(0xffffff, 3);
    sun.castShadow = qCfg.shadows;
    if (qCfg.shadows) {
      sun.shadow.mapSize.set(qCfg.shadowMapSize, qCfg.shadowMapSize);
      sun.shadow.bias = -0.0006;
      sun.shadow.normalBias = 0.05;
      sun.shadow.camera.left = -13;
      sun.shadow.camera.right = 13;
      sun.shadow.camera.top = 13;
      sun.shadow.camera.bottom = -8;
      sun.shadow.camera.near = 1;
      sun.shadow.camera.far = 70;
    }
    scene.add(sun, sun.target);
    const hemi = new T.HemisphereLight(0xffffff, 0x4a3a22, 1);
    scene.add(hemi);
    const front = new T.DirectionalLight(0xffe2bd, 0.5);
    front.position.set(-3, 2, 14);
    scene.add(front);

    const textures = buildTextures();

    const makeWoodMat = (col: number, isRoot: boolean, isPending = false) => patchMat(
      new T.MeshStandardMaterial({
        map: textures.barkC,
        bumpMap: textures.barkH,
        bumpScale: isRoot ? 2 : 5,
        roughness: isPending ? 0.65 : 0.92,
        color: col,
        fog: !isRoot,
        transparent: isPending,
        opacity: isPending ? 0.84 : 1,
      }),
      `attribute vec3 aC;attribute float aB,aD,aHi;varying float vD,vUp,vHi;varying vec3 vN2;${SWAY}`,
      [['#include <begin_vertex>', 'float g=smoothstep(aB,aB+.12,grow);vec3 transformed=mix(aC,position,g);vD=aD;vN2=normal;vUp=position.y;vHi=aHi;transformed+=sway(transformed);']],
      'varying float vD,vUp,vHi;varying vec3 vN2;uniform float time,snow,glow,wet,night;',
      [
        ['#include <color_fragment>', `#include <color_fragment>
${isRoot ? '' : `float moss=smoothstep(2.6,.2,vUp)*smoothstep(-.2,.7,vN2.x*-.5+vN2.y*.6+.25);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.12,.2,.05),moss*.55);
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.86,.9,.95),snow*smoothstep(.25,.75,vN2.y));`}diffuseColor.rgb*=1.-wet*.35;
diffuseColor.rgb*=mix(.32,1.,clamp(vHi,0.,1.));
${isPending ? 'float dash=step(.42,fract(vD*2.8));diffuseColor.a*=mix(.14,.92,dash);' : ''}`],
        ['#include <emissivemap_fragment>', `float w=fract(vD*.11-time*.1);float pu=pow(.5+.5*cos((w-.5)*6.2832),16.)+.05;totalEmissiveRadiance+=vec3(1.,.62,.2)*pu*glow*${isRoot ? '1.2' : '.3'};
totalEmissiveRadiance+=vec3(.95,.82,.35)*max(vHi-1.,0.)*.55;
${isPending ? 'totalEmissiveRadiance+=vec3(.24,.88,.54)*step(.42,fract(vD*2.8))*(.32+night*.35);' : 'totalEmissiveRadiance+=vec3(.18,.28,.48)*night*.14;'}`],
      ],
    );

    const woodMat = makeWoodMat(0xffffff, false, false);
    const rootMat = makeWoodMat(0xffdcae, true, false);
    const pendingMat = makeWoodMat(0x52e096, false, true);
    const pendingDashLineMat = new T.LineDashedMaterial({
      color: 0x7df5b6,
      dashSize: 0.24,
      gapSize: 0.16,
      transparent: true,
      opacity: 0.95,
    });

    const woodDepthMat = patchMat(
      new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking }),
      'attribute vec3 aC;attribute float aB;uniform float grow;',
      [['#include <begin_vertex>', 'vec3 transformed=mix(aC,position,smoothstep(aB,aB+.12,grow));']],
      '',
      [],
    );

    const leafMat = patchMat(
      new T.MeshStandardMaterial({ map: textures.leafT, alphaTest: 0.42, side: T.DoubleSide, roughness: 0.58 }),
      `attribute vec3 aN;attribute float aB,aS,aHi;varying float vT,vHi;varying vec3 vW;${SWAY}`,
      [
        ['#include <begin_vertex>', 'vec3 transformed=position*smoothstep(aB,aB+.1,grow);vT=uv.y;vHi=aHi;transformed.z+=sin(time*(2.4+wind*5.)+aS*40.)*position.y*position.y*(.06+wind*.3);'],
        ['#include <defaultnormal_vertex>', 'vec3 transformedNormal=normalize(normalMatrix*aN);'],
        ['#include <project_vertex>', 'vec4 wp=instanceMatrix*vec4(transformed,1.);wp.xyz+=sway(wp.xyz);vW=wp.xyz;vec4 mvPosition=modelViewMatrix*wp;gl_Position=projectionMatrix*mvPosition;'],
      ],
      'varying float vT,vHi;varying vec3 vW;uniform vec3 sunW,sunC;uniform float snow,wet,night;',
      [
        ['#include <normal_fragment_begin>', 'vec3 normal=normalize(vNormal);vec3 nonPerturbedNormal=normal;'],
        ['#include <color_fragment>', `#include <color_fragment>
diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.9,.94,1.),snow*smoothstep(.25,.8,vT)*.85);
diffuseColor.rgb*=mix(.28,1.,clamp(vHi,0.,1.));`],
        ['#include <emissivemap_fragment>', `vec3 vd=normalize(vW-cameraPosition);float tr=pow(max(dot(vd,normalize(sunW)),0.),2.5);totalEmissiveRadiance+=diffuseColor.rgb*sunC*vec3(1.25,1.15,.45)*(tr*.95+.1);
float moonRim=pow(1.-abs(dot(normalize(vNormal),normalize(-vd))),2.05);
totalEmissiveRadiance+=vec3(.38,.60,.94)*(moonRim*.62+.16*smoothstep(.15,.85,vT))*night*clamp(vHi,.25,1.45);
totalEmissiveRadiance+=vec3(.78,.95,.42)*max(vHi-1.,0.)*.65;`],
      ],
    );

    const leafDepthMat = patchMat(
      new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking, map: textures.leafT, alphaTest: 0.42, side: T.DoubleSide }),
      'attribute float aB;uniform float grow;',
      [['#include <begin_vertex>', 'vec3 transformed=position*smoothstep(aB,aB+.1,grow);']],
      '',
      [],
    );

    // ── 地、土、草、野花、远山 ──
    const envRnd = mulberry32(29);
    const rrEnv = (a: number, b: number) => a + (b - a) * envRnd();
    {
      const g = new T.PlaneGeometry(150, 90, 150, 90);
      g.rotateX(-Math.PI / 2);
      g.translate(0, 0, -44.45);
      const pos = g.attributes.position;
      for (let i = 0; i < pos.count; i++) pos.setY(i, hill(pos.getX(i), pos.getZ(i)));
      g.computeVertexNormals();
      const gm = patchMat(
        new T.MeshStandardMaterial({ color: 0x35561c, roughness: 1 }),
        'varying vec3 vP;',
        [['#include <begin_vertex>', '#include <begin_vertex>\nvP=position;']],
        `varying vec3 vP;uniform float snow;${NOISE}`,
        [['#include <color_fragment>', 'float n=fbm(vP.xz*.35),q=vn(vP.xz*7.);diffuseColor.rgb*=.62+n*.75+q*.16;diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.42,.42,.14),smoothstep(.5,.8,n)*.3);diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.86,.9,.96),snow*(.6+.4*n));']],
      );
      const ground = new T.Mesh(g, gm);
      ground.receiveShadow = qCfg.shadows;
      scene.add(ground);

      const soil = new T.Mesh(
        new T.PlaneGeometry(90, 9),
        new T.MeshStandardMaterial({ map: textures.soilT, bumpMap: textures.soilT, bumpScale: 3, roughness: 1, fog: false }),
      );
      soil.position.set(0, -4.5, 0.55);
      scene.add(soil);
    }

    // 草地
    {
      const g = new T.PlaneGeometry(0.045, 1, 1, 3);
      g.translate(0, 0.5, 0);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i);
        p.setX(i, p.getX(i) * (1 - y * 0.92));
        p.setZ(i, y * y * 0.28);
      }
      const gm = patchMat(
        new T.MeshStandardMaterial({ side: T.DoubleSide, roughness: 0.8 }),
        `varying float vT;${SWAY}`,
        [
          ['#include <begin_vertex>', 'vec3 transformed=position;vT=uv.y;vec3 ip=instanceMatrix[3].xyz;transformed.x+=(sin(time*(1.4+wind*2.6)+ip.x*.9+ip.z*.7)*(.12+wind*.4)+wind*.45)*uv.y*uv.y;'],
          ['#include <defaultnormal_vertex>', 'vec3 transformedNormal=normalize(normalMatrix*vec3(0.,1.,.25));'],
        ],
        'varying float vT;uniform float snow;uniform vec3 sunC;',
        [
          ['#include <normal_fragment_begin>', 'vec3 normal=normalize(vNormal);vec3 nonPerturbedNormal=normal;'],
          ['#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb*=.32+vT*.95;diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.88,.92,.97),snow*smoothstep(.3,.9,vT)*.8);'],
          ['#include <emissivemap_fragment>', 'totalEmissiveRadiance+=diffuseColor.rgb*sunC*vT*.1;'],
        ],
      );
      const nBlade = qCfg.grassCount;
      const grass = new T.InstancedMesh(g, gm, nBlade);
      const o = new T.Object3D();
      const c = new T.Color();
      for (let i = 0; i < nBlade; i++) {
        const f = Math.pow(envRnd(), 1.9);
        const z = 0.52 - f * 24;
        const x = rrEnv(-1, 1) * (16 + f * 17);
        if (Math.abs(x) < 0.62 && z > -0.7) {
          o.scale.setScalar(0);
          o.updateMatrix();
          grass.setMatrixAt(i, o.matrix);
          continue;
        }
        o.position.set(x, hill(x, z) - 0.02, z);
        o.rotation.set(rrEnv(-0.25, 0.25), rrEnv(-0.9, 0.9), rrEnv(-0.3, 0.3));
        const s = rrEnv(0.13, 0.4) * (envRnd() < 0.08 ? 1.6 : 1);
        o.scale.set(1 + f * 2.2, s, 1);
        o.updateMatrix();
        grass.setMatrixAt(i, o.matrix);
        c.setHSL(rrEnv(0.22, 0.3), rrEnv(0.5, 0.72), rrEnv(0.1, 0.2));
        grass.setColorAt(i, c);
      }
      grass.receiveShadow = qCfg.shadows;
      grass.frustumCulled = false;
      scene.add(grass);
    }

    // 野花
    const flowers = new T.InstancedMesh(
      new T.PlaneGeometry(0.13, 0.13),
      new T.MeshStandardMaterial({ map: textures.flowerT, alphaTest: 0.5, side: T.DoubleSide }),
      qCfg.flowerCount,
    );
    {
      const o = new T.Object3D();
      const c = new T.Color();
      const cols = ['#ffffff', '#ffe27a', '#f7a8c4', '#c6b3ff'];
      for (let i = 0; i < qCfg.flowerCount; i++) {
        const f = envRnd() ** 2;
        const z = 0.45 - f * 13;
        const x = rrEnv(-1, 1) * (9 + f * 8);
        o.position.set(x, hill(x, z) + rrEnv(0.2, 0.42), z);
        o.rotation.set(rrEnv(-0.8, -0.1), rrEnv(-0.5, 0.5), 0);
        o.scale.setScalar(rrEnv(0.7, 1.3));
        o.updateMatrix();
        flowers.setMatrixAt(i, o.matrix);
        c.set(cols[Math.floor(envRnd() * 4)]);
        flowers.setColorAt(i, c);
      }
      scene.add(flowers);
    }

    // 4 层远山剪影
    const ridges: T.MeshBasicMaterial[] = [];
    for (let k = 0; k < 4; k++) {
      const z = -62 - k * 26;
      const w = 260 + k * 90;
      const g = new T.PlaneGeometry(w, 46, k ? 220 : 1200, 1);
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        if (p.getY(i) > 0) {
          const x = p.getX(i);
          let y = 0, a = 1;
          for (let o = 0; o < 5; o++) {
            y += Math.sin(x * 0.021 * (1.9 ** o) + k * 7.3 + o * 2.1) * a;
            a *= 0.5;
          }
          p.setY(i, 7 + k * 5 + y * (3 + k * 1.5) + (k === 0 ? (i % 2 ? rrEnv(0.5, 1.9) : rrEnv(-0.1, 0.5)) : 0));
        }
      }
      const m = new T.MeshBasicMaterial({ fog: false });
      const ridge = new T.Mesh(g, m);
      ridge.position.set(0, -4, z);
      scene.add(ridge);
      ridges.push(m);
    }

    // ── 雨、雪、浮尘、萤火、落叶 ──
    const makePts = (n: number, vs: string, fs: string, blend?: T.Blending) => {
      const g = new T.BufferGeometry();
      const pos = new Float32Array(n * 3);
      const s = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        pos.set([envRnd(), envRnd(), envRnd()], i * 3);
        s[i] = envRnd();
      }
      g.setAttribute('position', new T.BufferAttribute(pos, 3));
      g.setAttribute('s', new T.BufferAttribute(s, 1));
      const m = new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: blend ?? T.NormalBlending,
        uniforms: { time: U.time, wind: U.wind, a: { value: 0 }, px: { value: 1 }, sunC: U.sunC },
        vertexShader: `attribute float s;uniform float time,wind,px;varying float vS;void main(){vS=s;vec3 p=position;${vs}vec4 m=viewMatrix*vec4(p,1.);gl_Position=projectionMatrix*m;gl_PointSize=sz*px/-m.z;}`,
        fragmentShader: `uniform float a,time;varying float vS;void main(){vec2 q=gl_PointCoord-.5;float r=length(q);${fs}}`,
      });
      const o = new T.Points(g, m);
      o.frustumCulled = false;
      scene.add(o);
      return o;
    };
    const snowP = makePts(
      quality === 'low' ? 1600 : 4800,
      'p.y=fract(p.y-time*(.045+s*.05));p=vec3((p.x-.5)*30.+sin(time*.7+s*30.)*.6+wind*4.*(1.-p.y),p.y*15.-.1,1.6-p.z*22.);float sz=9.+s*20.;',
      'gl_FragColor=vec4(1.,1.,1.,a*smoothstep(.5,.12,r)*.9);',
    );
    const dustP = makePts(
      150,
      'p=vec3((p.x-.5)*20.+sin(time*.21+s*50.)*1.4,.3+p.y*7.+sin(time*.33+s*70.)*.5,(p.z-.5)*9.+1.);float sz=3.+s*6.;',
      'gl_FragColor=vec4(1.,.93,.7,a*smoothstep(.5,0.,r)*(.3+.5*sin(time+vS*40.)));',
      T.AdditiveBlending,
    );
    const fireP = makePts(
      85,
      'p=vec3((p.x-.5)*17.+sin(time*.5+s*50.)*1.1,.25+p.y*4.2+sin(time*.7+s*90.)*.45,(p.z-.5)*8.+1.);float sz=26.+s*26.;',
      'float b=pow(max(sin(time*1.3+vS*60.),0.),2.);gl_FragColor=vec4(vec3(.95,1.,.35)*(smoothstep(.1,0.,r)*3.+smoothstep(.5,0.,r)*.35),a*b);',
      T.AdditiveBlending,
    );
    const rainLines = (() => {
      const n = quality === 'low' ? 1400 : 3800;
      const g = new T.BufferGeometry();
      const pos = new Float32Array(n * 6);
      const e = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const a = [envRnd(), envRnd(), envRnd()];
        pos.set([...a, ...a], i * 6);
        e[i * 2 + 1] = 1;
      }
      g.setAttribute('position', new T.BufferAttribute(pos, 3));
      g.setAttribute('e', new T.BufferAttribute(e, 1));
      const m = new T.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { time: U.time, wind: U.wind, a: { value: 0 } },
        vertexShader: 'attribute float e;uniform float time,wind;varying float v;void main(){vec3 p=position;p.y=fract(p.y-time*(1.25+p.z*.4));p=vec3((p.x-.5)*30.,p.y*16.,1.4-p.z*20.);float k=(p.y+e*.55);p.y=k;p.x-=k*wind*.35;v=e;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}',
        fragmentShader: 'uniform float a;varying float v;void main(){gl_FragColor=vec4(.82,.9,1.,a*v*.42);}',
      });
      const o = new T.LineSegments(g, m);
      o.frustumCulled = false;
      scene.add(o);
      return o;
    })();
    const fallN = 44;
    const fallMesh = new T.InstancedMesh(
      new T.PlaneGeometry(0.17, 0.17),
      new T.MeshStandardMaterial({ map: textures.leafT, alphaTest: 0.4, side: T.DoubleSide, color: 0xa9b84a }),
      fallN,
    );
    const fallSeeds = Array.from({ length: fallN }, () => [envRnd(), envRnd(), envRnd(), envRnd()] as const);
    fallMesh.frustumCulled = false;
    scene.add(fallMesh);

    // ── 后处理（仅高档启 Bloom；中/低档直出省显存提帧率） ──
    let composer: EffectComposer | null = null;
    let bloomPass: UnrealBloomPass | null = null;
    let renderTarget: T.WebGLRenderTarget | null = null;
    if (qCfg.bloom) {
      renderTarget = new T.WebGLRenderTarget(4, 4, { type: T.HalfFloatType, samples: 4 });
      composer = new EffectComposer(renderer, renderTarget);
      composer.addPass(new RenderPass(scene, camera));
      bloomPass = new UnrealBloomPass(new T.Vector2(4, 4), 0.2, 0.7, 0.92);
      composer.addPass(bloomPass);
      composer.addPass(new OutputPass());
    }

    // ── 动态树容器（按 layout 重建几何体并精准释放旧几何体） ──
    const treeGroup = new T.Group();
    scene.add(treeGroup);

    let woodMesh: T.Mesh | null = null;
    let woodTriOwner: Int32Array = new Int32Array(0);
    let woodVertOwner: Int32Array = new Int32Array(0);
    let pendingMesh: T.Mesh | null = null;
    let pendingTriOwner: Int32Array = new Int32Array(0);
    let leafMesh: T.InstancedMesh | null = null;
    let leafOwners: Int32Array = new Int32Array(0);
    let leafBaseBirth: Float32Array = new Float32Array(0);
    let hoveredDomainId: number | null = null;
    let pointerStageX: number | null = null;
    let pointerStageY: number | null = null;
    let treeBounds: Tree3DBounds = computeTree3DBounds(propsRef.current.layout);
    let builtLayout: ReturnType<typeof buildTree3DLayout> | null = null;

    // HTML 标签池
    let domLabelEls: { tipIdx: number; el: HTMLButtonElement; w: number; h: number }[] = [];
    let rootLabelEls: { metaId: string; name: string; metaTerm: string; metaDef: string; isOverflow: boolean; el: HTMLButtonElement; w: number; h: number; x: number; y: number; z: number }[] = [];

    const disposeTreeMeshes = () => {
      treeGroup.traverse((obj) => {
        const m = obj as T.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      treeGroup.clear();
      woodMesh = null;
      pendingMesh = null;
      leafMesh = null;
    };

    const applyHighlights = () => {
      const { matchedIds: mids, selectedId: selId } = propsRef.current;
      const matchSet = mids ? new Set(mids) : null;

      const scoreOf = (domId: number): number => {
        if (domId < 0) return matchSet ? 0.45 : 1.0;
        if (domId === hoveredDomainId) return 1.55;
        if (domId === selId) return 1.45;
        if (matchSet) return matchSet.has(domId) ? 1.6 : 0.24;
        return 1.0;
      };

      if (woodMesh) {
        const attr = woodMesh.geometry.getAttribute('aHi') as T.BufferAttribute | undefined;
        if (attr) {
          const arr = attr.array as Float32Array;
          for (let i = 0; i < arr.length; i++) arr[i] = scoreOf(woodVertOwner[i]);
          attr.needsUpdate = true;
        }
      }
      if (leafMesh) {
        const attr = leafMesh.geometry.getAttribute('aHi') as T.InstancedBufferAttribute | undefined;
        if (attr) {
          const arr = attr.array as Float32Array;
          for (let i = 0; i < arr.length; i++) arr[i] = scoreOf(leafOwners[i]);
          attr.needsUpdate = true;
        }
      }
    };

    const rebuildTreeMesh = () => {
      disposeTreeMeshes();
      const lay = propsRef.current.layout;
      builtLayout = lay;
      const woodBuild = buildTubesGeometry(lay.woodTubes, false);
      woodTriOwner = woodBuild.triOwnerId;
      woodVertOwner = woodBuild.vertexOwnerId;
      woodMesh = new T.Mesh(woodBuild.geometry, woodMat);
      woodMesh.castShadow = qCfg.shadows;
      woodMesh.receiveShadow = qCfg.shadows;
      woodMesh.customDepthMaterial = woodDepthMat;
      treeGroup.add(woodMesh);

      const rootBuild = buildTubesGeometry(lay.rootTubes, false);
      const rootMesh = new T.Mesh(rootBuild.geometry, rootMat);
      rootMesh.receiveShadow = false;
      treeGroup.add(rootMesh);

      if (lay.pendingTubes.length > 0) {
        const pBuild = buildTubesGeometry(lay.pendingTubes, true);
        pendingTriOwner = pBuild.triOwnerId;
        pendingMesh = new T.Mesh(pBuild.geometry, pendingMat);
        treeGroup.add(pendingMesh);
        // 叠加虚线嫩枝轮廓线，使待审分叉在远近视角下都有清晰虚线质感
        for (const ptube of lay.pendingTubes) {
          if (ptube.points.length < 2) continue;
          const lineGeo = new T.BufferGeometry().setFromPoints(
            ptube.points.map((p) => new T.Vector3(p.x, p.y, p.z)),
          );
          const dashLine = new T.Line(lineGeo, pendingDashLineMat);
          dashLine.computeLineDistances();
          treeGroup.add(dashLine);
        }
      } else {
        pendingTriOwner = new Int32Array(0);
      }

      // 叶子实例化网格
      const nLeaf = lay.leaves.length;
      if (nLeaf > 0) {
        const g = new T.PlaneGeometry(1, 1, 2, 3);
        g.translate(0, 0.5, 0);
        const gp = g.attributes.position;
        for (let i = 0; i < gp.count; i++) {
          gp.setZ(i, -0.22 * (gp.getY(i) ** 2) - 0.35 * (Math.abs(gp.getX(i)) ** 2));
        }
        const M = new T.InstancedMesh(g, leafMat, nLeaf);
        const aN = new Float32Array(nLeaf * 3);
        const aB = new Float32Array(nLeaf);
        const aS = new Float32Array(nLeaf);
        const aHi = new Float32Array(nLeaf);
        const owners = new Int32Array(nLeaf);
        const o = new T.Object3D();
        const mid = new T.Vector3(0, lay.height * 1.02, 0);
        const col = new T.Color();
        const lRnd = mulberry32(4321);
        const canopyRadius = Math.max(3.6, lay.height * 0.92);

        for (let i = 0; i < nLeaf; i++) {
          const l = lay.leaves[i];
          const pos = new T.Vector3(l.position.x, l.position.y, l.position.z);
          const out = pos.clone().sub(mid);
          out.y *= 1.15;
          const dep = clamp(out.length() / canopyRadius, 0, 1);
          if (out.lengthSq() > 1e-6) out.normalize();
          else out.set(0, 1, 0);

          o.position.copy(pos);
          o.up.set(lRnd() * 2 - 1, 0.2 + lRnd() * 0.8, lRnd() * 2 - 1);
          const look = out.clone().multiplyScalar(0.9).add(new T.Vector3(lRnd() * 2 - 1, -0.7 + lRnd() * 1.7, -0.4 + lRnd() * 1.6));
          o.lookAt(pos.clone().add(look));
          o.rotateZ(-1.3 + lRnd() * 2.6);
          o.scale.setScalar(l.scale);
          o.updateMatrix();
          M.setMatrixAt(i, o.matrix);

          out.addScaledVector(new T.Vector3(lRnd() * 2 - 1, lRnd() * 2 - 1, lRnd() * 2 - 1), 0.35).normalize();
          aN.set([out.x, out.y, out.z], i * 3);
          aB[i] = l.birth;
          aS[i] = l.swaySeed;
          aHi[i] = 1.0;
          owners[i] = l.domainId ?? -1;

          const hue = 0.262 + l.hueShift - dep * 0.028;
          col.setHSL(
            l.isBud ? 0.21 : hue,
            l.isBud ? 0.72 : (0.6 + lRnd() * 0.18),
            l.isBud ? (l.isPending ? 0.62 : 0.52) : (T.MathUtils.lerp(0.13, 0.4, dep * dep) * (0.8 + lRnd() * 0.42)),
          );
          M.setColorAt(i, col);
        }
        g.setAttribute('aN', new T.InstancedBufferAttribute(aN, 3));
        g.setAttribute('aB', new T.InstancedBufferAttribute(aB, 1));
        g.setAttribute('aS', new T.InstancedBufferAttribute(aS, 1));
        g.setAttribute('aHi', new T.InstancedBufferAttribute(aHi, 1));
        M.castShadow = qCfg.shadows;
        M.receiveShadow = qCfg.shadows;
        M.customDepthMaterial = leafDepthMat;
        M.frustumCulled = false;
        M.instanceMatrix.needsUpdate = true;
        M.computeBoundingSphere();
        treeGroup.add(M);
        leafMesh = M;
        leafOwners = owners;
        leafBaseBirth = Float32Array.from(aB);
      } else {
        leafOwners = new Int32Array(0);
        leafBaseBirth = new Float32Array(0);
      }

      treeGroup.position.z = 0.55 - lay.trunkRadius * 0.55;
      treeGroup.updateMatrixWorld(true);
      treeBounds = computeTree3DBounds(lay);

      // 重建 HTML 标签层（领域最多同时展示 24 个 + 生效元领域最多 12 个含「还有 N 个」）
      labelLayerEl.textContent = '';
      domLabelEls = lay.branchTips.map((tip, tipIdx) => {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = tip.isPending
          ? 'wm-kt-3d-pill wm-kt-3d-pill-pending'
          : tip.locked
            ? 'wm-kt-3d-pill wm-kt-3d-pill-locked'
            : 'wm-kt-3d-pill';
        const shortName = [...tip.name].length > 12 ? `${[...tip.name].slice(0, 11).join('')}…` : tip.name;
        el.textContent = tip.isPending ? `待审·${shortName}` : (tip.locked ? `🔒 ${shortName}` : shortName);
        el.dataset.testid = tip.isPending ? `kt-3d-prop-${tip.proposalId}` : `kt-3d-label-${tip.domainId}`;
        el.onclick = (ev) => {
          ev.stopPropagation();
          if (tip.isPending && tip.proposalId !== null) propsRef.current.onSelectProposal?.(tip.proposalId);
          else if (tip.domainId !== null) propsRef.current.onSelect(tip.domainId);
        };
        el.onpointerenter = () => {
          hoveredDomainId = tip.domainId;
          applyHighlights();
          setHoveredTip({
            domainId: tip.domainId,
            proposalId: tip.proposalId,
            name: tip.name,
            depth: tip.depth,
            knowledgeCount: tip.knowledgeCount,
            locked: tip.locked,
          });
        };
        el.onpointerleave = () => {
          if (hoveredDomainId === tip.domainId) hoveredDomainId = null;
          applyHighlights();
          setHoveredTip(null);
        };
        labelLayerEl.appendChild(el);
        return { tipIdx, el, w: 0, h: 0 };
      });

      const shownRoots = lay.rootTips.slice(0, 12);
      const overflowCount = lay.rootTips.length > 12 ? lay.rootTips.length - 11 : 0;
      rootLabelEls = shownRoots.map((rt, i) => {
        const isOverflow = overflowCount > 0 && i === shownRoots.length - 1;
        const el = document.createElement('button');
        el.type = 'button';
        el.className = isOverflow ? 'wm-kt-3d-pill wm-kt-3d-pill-root wm-kt-3d-pill-root-more' : 'wm-kt-3d-pill wm-kt-3d-pill-root';
        el.textContent = isOverflow ? `还有 ${overflowCount} 个` : rt.name;
        el.dataset.testid = isOverflow ? 'kt-3d-root-overflow' : `kt-3d-root-${rt.metaId}`;
        if (isOverflow) {
          el.onclick = (ev) => {
            ev.stopPropagation();
            propsRef.current.onOpenMetaTab?.();
          };
        }
        el.onpointerenter = () => {
          setHoveredMeta({ name: isOverflow ? `还有 ${overflowCount} 个系统元领域` : rt.name, metaTerm: rt.metaTerm, metaDef: rt.metaDef });
        };
        el.onpointerleave = () => setHoveredMeta(null);
        labelLayerEl.appendChild(el);
        return {
          metaId: rt.metaId,
          name: rt.name,
          metaTerm: rt.metaTerm,
          metaDef: rt.metaDef,
          isOverflow,
          el,
          w: 0,
          h: 0,
          x: rt.position.x,
          y: rt.position.y,
          z: rt.position.z + treeGroup.position.z,
        };
      });

      applyHighlights();
      renderer.shadowMap.needsUpdate = true;
      stageEl.dataset.tree3dLeaves = String(lay.leafClusterCount);
    };

    // ── 相机、交互（左键 ±60° 旋转、滚轮远近、双击回正、射线拾取） ──
    let VW = Math.max(320, stageEl.clientWidth || 1000);
    let VH = Math.max(260, stageEl.clientHeight || 600);
    let ang = 0;
    let targetAng = 0;
    let zoomScale = 1;
    let targetZoom = 1;
    let camDist = 20;
    let camY = 2.8;
    let dragStartX: number | null = null;
    let dragStartAng = 0;
    let dragMoved = 0;
    const MAX_YAW = Math.PI / 3; // ±60°

    const updateSize = () => {
      VW = Math.max(320, stageEl.clientWidth || 1000);
      VH = Math.max(260, stageEl.clientHeight || 600);
      const pr = Math.min(window.devicePixelRatio || 1, qCfg.maxPixelRatio);
      renderer.setPixelRatio(pr);
      renderer.setSize(VW, VH, false);
      if (composer) {
        composer.setPixelRatio(pr);
        composer.setSize(VW, VH);
      }
      camera.aspect = VW / VH;
      camera.updateProjectionMatrix();
      for (const o of [snowP, dustP, fireP]) {
        (o.material as T.ShaderMaterial).uniforms.px.value = (VH * pr) / 90;
      }
      for (const x of domLabelEls) { x.w = 0; x.h = 0; }
      for (const x of rootLabelEls) { x.w = 0; x.h = 0; }
    };

    const raycaster = new T.Raycaster();
    const pointerNdc = new T.Vector2();
    const pickAt = (clientX: number, clientY: number): { domainId: number | null; proposalId: number | null } => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return { domainId: null, proposalId: null };
      treeGroup.updateMatrixWorld(true);
      pointerNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);

      if (pendingMesh) {
        const hits = raycaster.intersectObject(pendingMesh, false);
        for (const h of hits) {
          if (h.faceIndex !== undefined && h.faceIndex !== null) {
            const pid = pendingTriOwner[h.faceIndex];
            if (pid > 0) return { domainId: null, proposalId: pid };
          }
        }
      }
      if (woodMesh) {
        const hits = raycaster.intersectObject(woodMesh, false);
        for (const h of hits) {
          if (h.faceIndex !== undefined && h.faceIndex !== null) {
            const did = woodTriOwner[h.faceIndex];
            if (did > 0) return { domainId: did, proposalId: null };
          }
        }
      }
      if (leafMesh) {
        const hits = raycaster.intersectObject(leafMesh, false);
        for (const h of hits) {
          if (h.instanceId !== undefined) {
            const did = leafOwners[h.instanceId];
            if (did > 0) return { domainId: did, proposalId: null };
          }
        }
      }
      return { domainId: null, proposalId: null };
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      dragStartX = e.clientX;
      dragStartAng = targetAng;
      dragMoved = 0;
      try { renderer.domElement.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    const onPointerMove = (e: PointerEvent) => {
      const stageRect = stageEl.getBoundingClientRect();
      pointerStageX = e.clientX - stageRect.left;
      pointerStageY = e.clientY - stageRect.top;
      if (dragStartX !== null) {
        const dx = e.clientX - dragStartX;
        dragMoved = Math.max(dragMoved, Math.abs(dx));
        targetAng = clamp(dragStartAng - (dx / Math.max(240, VW)) * Math.PI * 0.9, -MAX_YAW, MAX_YAW);
        requestStaticFrame();
        return;
      }
      const picked = pickAt(e.clientX, e.clientY);
      const prevHover = hoveredDomainId;
      hoveredDomainId = picked.domainId;
      renderer.domElement.style.cursor = picked.domainId || picked.proposalId ? 'pointer' : 'grab';
      if (prevHover !== hoveredDomainId) {
        applyHighlights();
      }
      requestStaticFrame();
      if (picked.proposalId) {
        const tip = propsRef.current.layout.branchTips.find((t) => t.proposalId === picked.proposalId);
        if (tip) setHoveredTip({ domainId: null, proposalId: tip.proposalId, name: tip.name, depth: tip.depth, knowledgeCount: tip.knowledgeCount, locked: false });
      } else if (picked.domainId) {
        const tip = propsRef.current.layout.branchTips.find((t) => t.domainId === picked.domainId);
        if (tip) setHoveredTip({ domainId: tip.domainId, proposalId: null, name: tip.name, depth: tip.depth, knowledgeCount: tip.knowledgeCount, locked: tip.locked });
      } else if (prevHover !== null) {
        setHoveredTip(null);
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      const wasClick = dragStartX !== null && dragMoved < 6;
      dragStartX = null;
      if (!wasClick) return;
      const picked = pickAt(e.clientX, e.clientY);
      if (picked.proposalId !== null) propsRef.current.onSelectProposal?.(picked.proposalId);
      else if (picked.domainId !== null) propsRef.current.onSelect(picked.domainId);
    };
    const onPointerLeave = () => {
      dragStartX = null;
      pointerStageX = null;
      pointerStageY = null;
      if (hoveredDomainId !== null) {
        hoveredDomainId = null;
        applyHighlights();
        setHoveredTip(null);
      }
      requestStaticFrame();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      targetZoom = clamp(targetZoom * (e.deltaY > 0 ? 1.08 : 0.92), 0.55, 1.85);
      requestStaticFrame();
    };
    const onDblClick = () => {
      targetAng = 0;
      targetZoom = 1;
      requestStaticFrame();
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointercancel', onPointerLeave);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });
    renderer.domElement.addEventListener('dblclick', onDblClick);

    // ── 时间与天气（与昼夜 10 关键帧一致） ──
    let simHour = beijingHourNow();
    let autoWxIdx = Math.floor(simHour / 4) % AUTO_WEATHER_POOL.length;
    let autoWxTimer = 0;
    const curWx: WxParams = { ...WX.sun };
    let snowAccum = 0;
    let lastShadowHour = -99;
    let replayStartMs: number | null = null;

    const colA = new T.Color();
    const colB = new T.Color();
    const grey = new T.Color();
    const tmpV = new T.Vector3();
    const fallObj = new T.Object3D();

    const activeWeatherKind = (): WeatherKind => {
      const sel = propsRef.current.weatherSel;
      return sel === 'auto' ? AUTO_WEATHER_POOL[autoWxIdx % AUTO_WEATHER_POOL.length] : sel;
    };

    const updateLighting = (dt: number) => {
      const wk = activeWeatherKind();
      const target = WX[wk];
      const kLerp = Math.min(1, dt * 0.9);
      curWx.c += (target.c - curWx.c) * kLerp;
      curWx.w += (target.w - curWx.w) * kLerp;
      curWx.r += (target.r - curWx.r) * kLerp;
      curWx.s += (target.s - curWx.s) * kLerp;
      curWx.d += (target.d - curWx.d) * kLerp;
      curWx.f += (target.f - curWx.f) * kLerp;
      snowAccum += ((target.s > 0 ? 1 : 0) - snowAccum) * Math.min(1, dt * (target.s ? 0.22 : 0.35));

      const h24 = ((simHour % 24) + 24) % 24;
      let i = 0;
      while (i < KEY.length - 2 && KEY[i + 1][0] <= h24) i++;
      const a = KEY[i], b = KEY[i + 1];
      const t = T.MathUtils.smoothstep(h24, a[0], b[0]);
      U.zen.value.set(a[1]).lerp(colB.set(b[1]), t);
      U.hor.value.set(a[2]).lerp(colB.set(b[2]), t);
      colA.set(a[3]).lerp(colB.set(b[3]), t);

      const day = T.MathUtils.smoothstep(h24, 4.8, 6.6) * (1 - T.MathUtils.smoothstep(h24, 18.6, 20));
      const dim = 1 - curWx.d;
      const lum = (c: T.Color) => c.r * 0.3 + c.g * 0.59 + c.b * 0.11;
      for (const c of [U.zen.value, U.hor.value]) {
        const l = lum(c) * (1 - dim * 0.35);
        grey.setRGB(l * 0.93, l * 1.0, l * 1.06);
        c.lerp(grey, Math.min(1, dim * 1.15));
      }
      const an = ((h24 - 6) / 12) * Math.PI;
      const night = 1 - day;
      const sv = U.sun.value;
      if (day > 0.5) sv.set(-Math.cos(an) * 0.95, Math.max(Math.sin(an) * 0.85, 0.07), -0.62 + Math.sin(an) * 0.95).normalize();
      else sv.set(-0.42, 0.5, -0.45).normalize();

      const inten = T.MathUtils.lerp(a[4], b[4], t) * T.MathUtils.lerp(0.22, 1, (curWx.d - 0.4) / 0.6);
      U.sunC.value.copy(colA).multiplyScalar(clamp(inten / 4.2, 0, 1.15) * (day > 0.5 ? 1 : 0.5));
      sun.color.copy(colA);
      sun.intensity = inten * 1.05;
      sun.position.copy(sv).multiplyScalar(32).add(new T.Vector3(0, 3, 0));
      sun.target.position.set(0, 3, 0);

      hemi.color.copy(U.zen.value).lerp(U.hor.value, 0.55).lerp(grey.set(0x7ca4df), night * 0.35);
      hemi.groundColor.set(0x5a4a2a).multiplyScalar(0.35 + day * 0.65);
      hemi.intensity = Math.max(0.42 * night, T.MathUtils.lerp(a[5], b[5], t) * 1.55);
      front.intensity = 0.68 + day * 1.05;
      front.color.copy(colA).lerp(grey.set(0xffffff), 0.6).lerp(colB.set(0x9ec4f8), night * 0.62);

      U.night.value = night;
      U.star.value = night * (1 - T.MathUtils.smoothstep(curWx.c, 0.3, 0.8));
      U.cloud.value = curWx.c;
      U.wind.value = curWx.w;
      U.snow.value = snowAccum;
      U.wet.value += (curWx.r - U.wet.value) * Math.min(1, dt * 0.5);
      U.glow.value = 0.3 + night * 0.45;
      stageEl.classList.toggle('wm-kt-3d-night', night > 0.45);

      (scene.fog as T.FogExp2).density = curWx.f;
      (scene.fog as T.FogExp2).color.copy(U.hor.value).lerp(U.zen.value, 0.12);
      ridges.forEach((m, k) => m.color.copy(U.zen.value).multiplyScalar(0.36).lerp((scene.fog as T.FogExp2).color, 0.3 + k * 0.17));

      (rainLines.material as T.ShaderMaterial).uniforms.a.value = curWx.r;
      rainLines.visible = curWx.r > 0.02;
      (snowP.material as T.ShaderMaterial).uniforms.a.value = curWx.s;
      snowP.visible = curWx.s > 0.02;
      (dustP.material as T.ShaderMaterial).uniforms.a.value = day * (1 - dim) * 0.4;
      (fireP.material as T.ShaderMaterial).uniforms.a.value = night * (1 - curWx.r) * (1 - curWx.s);
      flowers.visible = snowAccum < 0.5;
      if (bloomPass) bloomPass.strength = 0.2 + night * 0.22;
      renderer.toneMappingExposure = 1.02 + night * 0.35;

      if (qCfg.shadows && Math.abs(h24 - lastShadowHour) > 0.06) {
        lastShadowHour = h24;
        renderer.shadowMap.needsUpdate = true;
      }
    };

    const updateCamera = (instant = false) => {
      const frame = computeTree3DCameraFrame(treeBounds, camera.aspect, 34);
      const wantDist = frame.camDist * targetZoom;
      const k = instant ? 1 : 0.08;
      camDist += (wantDist - camDist) * k;
      camY += (frame.camY - camY) * k;
      ang += (targetAng - ang) * (instant ? 1 : 0.12);
      zoomScale += (targetZoom - zoomScale) * k;
      camera.position.set(Math.sin(ang) * camDist, camY + frame.eyeYOffset, Math.cos(ang) * camDist);
      camera.lookAt(0, camY, 0);
      camera.updateMatrixWorld();
    };

    const projectLabels = () => {
      const lay = propsRef.current.layout;
      const matchSet = propsRef.current.matchedIds ? new Set(propsRef.current.matchedIds) : null;
      const growVal = U.grow.value;

      // 投影树干正中带（避免名字盖在树干正中）
      tmpV.set(0, 0, treeGroup.position.z).project(camera);
      const groundScreenY = (-tmpV.y * 0.5 + 0.5) * VH;
      const trunkCenterX = (tmpV.x * 0.5 + 0.5) * VW;
      tmpV.set(0, lay.height * 0.55, treeGroup.position.z).project(camera);
      const trunkTopY = (-tmpV.y * 0.5 + 0.5) * VH;

      const inputs: ScreenLabelInput[] = [];
      for (const item of domLabelEls) {
        const tip = lay.branchTips[item.tipIdx];
        if (!tip) continue;
        tmpV.set(tip.position.x, tip.position.y, tip.position.z + treeGroup.position.z);
        const swayK = (Math.max(tmpV.y, 0) * 0.1) ** 1.6 * U.wind.value * 0.3;
        tmpV.x += swayK;
        tmpV.project(camera);
        if (!item.w) {
          item.w = item.el.offsetWidth || 74;
          item.h = item.el.offsetHeight || 24;
        }
        inputs.push({
          key: String(item.tipIdx),
          domainId: tip.domainId,
          proposalId: tip.proposalId,
          text: item.el.textContent ?? tip.name,
          depth: tip.depth,
          isHighlighted: Boolean(tip.domainId !== null && (matchSet?.has(tip.domainId) || tip.domainId === propsRef.current.selectedId)),
          isHovered: tip.domainId !== null && tip.domainId === hoveredDomainId,
          isPending: tip.isPending,
          x: (tmpV.x * 0.5 + 0.5) * VW,
          y: (-tmpV.y * 0.5 + 0.5) * VH,
          z: tmpV.z,
          width: item.w,
          height: item.h,
        });
      }

      const candidates = filterVisible3DLabels(inputs, {
        zoomScale,
        hasSearch: Boolean(matchSet && matchSet.size > 0),
        pointerX: pointerStageX,
        pointerY: pointerStageY,
      });

      const placed = layout3DDomainLabels(candidates, VW, VH, {
        centerX: trunkCenterX,
        halfW: 34,
        topY: trunkTopY,
        bottomY: groundScreenY,
      });
      const placedByKey = new Map(placed.map((p) => [p.key, p]));
      const leaderParts: string[] = [];
      for (const item of domLabelEls) {
        const p = placedByKey.get(String(item.tipIdx));
        const tip = lay.branchTips[item.tipIdx];
        if (p && tip && growVal >= tip.birth) {
          item.el.style.transform = `translate(${p.left.toFixed(1)}px,${p.top.toFixed(1)}px)`;
          item.el.style.opacity = '1';
          item.el.style.pointerEvents = 'auto';
          item.el.classList.toggle('wm-kt-3d-pill-hi', p.isHighlighted || p.isHovered);
          if (p.needsLeader) {
            const lx = clamp(p.x, p.left, p.left + p.width);
            const ly = clamp(p.y, p.top, p.top + p.height);
            leaderParts.push(
              `<line class="wm-kt-3d-leader-line" x1="${p.x.toFixed(1)}" y1="${p.y.toFixed(1)}" x2="${lx.toFixed(1)}" y2="${ly.toFixed(1)}" />`
              + `<circle class="wm-kt-3d-leader-dot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.2" />`,
            );
          }
        } else {
          item.el.style.opacity = '0';
          item.el.style.pointerEvents = 'none';
        }
      }
      leaderSvgEl.setAttribute('viewBox', `0 0 ${VW} ${VH}`);
      leaderSvgEl.innerHTML = leaderParts.join('');

      // 根部标签（贴在地面以下土层，互不重叠）
      const rootBoxes: [number, number, number, number][] = [];
      for (const item of rootLabelEls) {
        tmpV.set(item.x, item.y, item.z).project(camera);
        if (!item.w) {
          item.w = item.el.offsetWidth || 74;
          item.h = item.el.offsetHeight || 22;
        }
        let lx = clamp((tmpV.x * 0.5 + 0.5) * VW - item.w / 2, 10, VW - item.w - 10);
        let ly = clamp((-tmpV.y * 0.5 + 0.5) * VH - item.h / 2, Math.min(VH - 40, groundScreenY + 8), VH - 28);
        for (let g = 0; g < 12; g++) {
          const hit = rootBoxes.find((b) => lx < b[0] + b[2] + 6 && lx + item.w + 6 > b[0] && ly < b[1] + b[3] + 4 && ly + item.h + 4 > b[1]);
          if (!hit) break;
          ly = clamp(hit[1] + hit[3] + 5, groundScreenY + 8, VH - 28);
          if (ly + item.h > VH - 24) {
            lx = clamp(lx + (lx < VW / 2 ? -item.w - 8 : item.w + 8), 10, VW - item.w - 10);
          }
        }
        rootBoxes.push([lx, ly, item.w, item.h]);
        item.el.style.transform = `translate(${lx.toFixed(1)}px,${ly.toFixed(1)}px)`;
        item.el.style.opacity = growVal >= 0.08 ? '1' : '0';
        item.el.style.pointerEvents = growVal >= 0.08 ? 'auto' : 'none';
      }
    };

    // ── 帧循环、可见性停画与 2 秒帧率探测降档 ──
    let disposed = false;
    let initialRendered = false;
    let rafId: number | null = null;
    let inViewport = true;
    let docVisible = !document.hidden;
    let lastTs = performance.now();
    let probeStartTs: number | null = null;
    let probeFrames = 0;
    let probed = false;
    let lastClockStamp = '';
    let fpsFrames = 0;
    let fpsSince = performance.now();

    const updateSprouts = (nowMs: number) => {
      if (!leafMesh || sproutMapRef.current.size === 0) return;
      const aBAttr = leafMesh.geometry.getAttribute('aB') as T.InstancedBufferAttribute | undefined;
      if (!aBAttr) return;
      const arr = aBAttr.array as Float32Array;
      let anyActive = false;
      for (const [domId, startedAt] of [...sproutMapRef.current.entries()]) {
        const progress = clamp((nowMs - startedAt) / 1400, 0, 1);
        for (let i = 0; i < leafOwners.length; i++) {
          if (leafOwners[i] === domId) {
            arr[i] = progress >= 1 ? leafBaseBirth[i] : T.MathUtils.lerp(1.1, leafBaseBirth[i], progress);
          }
        }
        if (progress >= 1) sproutMapRef.current.delete(domId);
        else anyActive = true;
      }
      aBAttr.needsUpdate = true;
      if (anyActive) renderer.shadowMap.needsUpdate = true;
    };

    const renderOnce = (nowMs: number, isStatic = false) => {
      if (disposed) return;
      const dt = isStatic ? 0 : Math.min((nowMs - lastTs) / 1000, 0.1);
      lastTs = nowMs;
      if (!isStatic) {
        U.time.value += dt;
        const sp = propsRef.current.timeSpeed;
        if (sp > 0) {
          simHour = (simHour + (dt * sp) / 60) % 24;
          if (propsRef.current.weatherSel === 'auto') {
            autoWxTimer += dt * sp;
            if (autoWxTimer > 120) {
              autoWxTimer = 0;
              autoWxIdx = (autoWxIdx + 1) % AUTO_WEATHER_POOL.length;
            }
          }
        }
        if (replayStartMs !== null) {
          const t = (nowMs - replayStartMs) / 7500;
          U.grow.value = clamp(t, 0, 1);
          if (qCfg.shadows) renderer.shadowMap.needsUpdate = true;
          if (t >= 1) {
            replayStartMs = null;
            setReplayState('idle');
            setStatusNote(null);
          }
        }
        updateSprouts(nowMs);
      }
      updateLighting(isStatic ? 10 : dt);
      updateCamera(isStatic);

      // 落叶
      const w = U.wind.value;
      for (let i = 0; i < fallN; i++) {
        const f = fallSeeds[i];
        const p = (f[1] + U.time.value * (0.03 + f[3] * 0.03)) % 1;
        fallObj.position.set(
          (f[0] - 0.5) * 8 + w * p * 9 + Math.sin(U.time.value * 1.3 + i) * 0.5,
          6.4 * (1 - p) - 0.02,
          (f[2] - 0.5) * 4 + 1,
        );
        fallObj.rotation.set(U.time.value * 1.7 + i, U.time.value * 1.1 + i * 2, i);
        fallObj.scale.setScalar(U.grow.value > 0.95 && i < 6 + w * 40 ? 1 : 0);
        fallObj.updateMatrix();
        fallMesh.setMatrixAt(i, fallObj.matrix);
      }
      fallMesh.instanceMatrix.needsUpdate = true;

      const tRenderStart = performance.now();
      if (composer) composer.render();
      else renderer.render(scene, camera);
      const renderElapsedMs = performance.now() - tRenderStart;

      // 无显卡 + 减少动效只画单帧静图：若未手动点「看立体的」且单帧超 2.5 秒直接退回平面树
      if (isStatic && isSoftwareGl && renderElapsedMs > 2500 && !propsRef.current.allowSoftwareStay && !wGlobal.__WM_KT_DISABLE_AUTO_DEGRADE__) {
        propsRef.current.onFallback2D('这台电脑带不动立体树，先看平面的');
        return;
      }

      projectLabels();

      const stamp = formatClockLabel(simHour, activeWeatherKind());
      if (stamp !== lastClockStamp) {
        lastClockStamp = stamp;
        setClockText(stamp);
      }

      // 诊断数据（显存对象数、首屏出画时间与实时帧率）
      const mem = renderer.info.memory;
      const firstReady = !stageEl.dataset.tree3dFirstFrameMs;
      if (firstReady) {
        stageEl.dataset.tree3dFirstFrameMs = String(Math.round(performance.now() - mountStartMs));
      }
      stageEl.dataset.tree3dReady = '1';
      stageEl.dataset.tree3dQuality = quality;
      stageEl.dataset.tree3dGeo = String(mem.geometries);
      stageEl.dataset.tree3dTex = String(mem.textures);
      if (firstReady) {
        propsRef.current.onReady?.();
      }

      if (!isStatic) {
        fpsFrames++;
        if (nowMs - fpsSince >= 1000) {
          const curFps = Math.round((fpsFrames * 1000) / (nowMs - fpsSince));
          stageEl.dataset.tree3dFps = String(curFps);
          wGlobal.__wmTree3dStats = { fps: curFps, quality, geometries: mem.geometries, textures: mem.textures, leaves: propsRef.current.layout.leafClusterCount };
          fpsFrames = 0;
          fpsSince = nowMs;
        }
        // 开头 2 秒量帧数（用户主动在无显卡环境点「看立体的」时不再自动踢回平面；其余情况掉帧自动降档/退回平面）
        if (!probed && !propsRef.current.reduced && !propsRef.current.allowSoftwareStay && !wGlobal.__WM_KT_DISABLE_AUTO_DEGRADE__) {
          if (probeStartTs === null) probeStartTs = nowMs;
          probeFrames++;
          const elapsed = nowMs - probeStartTs;
          const windowMs = quality === 'low' || isSoftwareGl ? 2000 : 1800;
          if (elapsed >= windowMs && (probeFrames >= 2 || elapsed >= windowMs + 300)) {
            probed = true;
            const measuredFps = (probeFrames * 1000) / elapsed;
            stageEl.dataset.tree3dProbeFps = measuredFps.toFixed(1);
            const verdict = decideQualityAfterProbe(quality, measuredFps);
            if (verdict.action === 'degrade') {
              try { window.localStorage.setItem(STORAGE_3D_QUALITY_KEY, verdict.next); } catch { /* ignore */ }
              setQuality(verdict.next);
            } else if (verdict.action === 'fallback_2d') {
              propsRef.current.onFallback2D('这台电脑带不动立体树，先看平面的');
            }
          }
        }
      }
    };

    const tick = (nowMs: number) => {
      rafId = null;
      if (disposed || !inViewport || !docVisible) return;
      renderOnce(nowMs, false);
      if (!propsRef.current.reduced) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const scheduleLoop = () => {
      if (disposed || !initialRendered || !inViewport || !docVisible) return;
      if (propsRef.current.reduced) {
        if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null; }
        renderOnce(performance.now(), true);
      } else if (rafId === null) {
        lastTs = performance.now();
        rafId = requestAnimationFrame(tick);
      }
    };

    const requestStaticFrame = () => {
      if (disposed || !initialRendered) return;
      if (propsRef.current.reduced || rafId === null) {
        renderOnce(performance.now(), propsRef.current.reduced);
      }
    };

    // 测试专用只读入口（不改权限/数据）：可设模拟时刻与天气供多场景截图
    wGlobal.__wmTree3dScene = {
      setHour: (h: number) => { simHour = h; lastShadowHour = -99; renderOnce(performance.now(), true); },
      setWeather: (wk: WeatherKind) => {
        setWeatherSel(wk);
        propsRef.current.weatherSel = wk;
        Object.assign(curWx, WX[wk]);
        snowAccum = WX[wk].s;
        renderOnce(performance.now(), true);
      },
      getMemory: () => ({ ...renderer.info.memory }),
      projectDomainMid: (domainId: number) => {
        const tube = propsRef.current.layout.woodTubes.find((t) => t.domainId === domainId);
        if (!tube || tube.points.length === 0) return null;
        const pt = tube.points[Math.floor(tube.points.length * 0.55)];
        const v = new T.Vector3(pt.x, pt.y, pt.z + treeGroup.position.z).project(camera);
        const rect = renderer.domElement.getBoundingClientRect();
        return {
          x: rect.left + (v.x * 0.5 + 0.5) * rect.width,
          y: rect.top + (-v.y * 0.5 + 0.5) * rect.height,
        };
      },
    };

    ctrlRef.current = {
      requestStaticFrame: scheduleLoop,
      startReplay: () => {
        U.grow.value = 0;
        replayStartMs = performance.now();
        scheduleLoop();
      },
      stopReplay: () => {
        replayStartMs = null;
        U.grow.value = 1;
        requestStaticFrame();
      },
      rebuildTreeMesh: () => {
        if (!initialRendered || builtLayout === propsRef.current.layout) return;
        rebuildTreeMesh();
        renderOnce(performance.now(), true);
      },
      refreshHighlights: () => {
        applyHighlights();
        requestStaticFrame();
      },
      setHoveredDomainId: (id) => {
        hoveredDomainId = id;
        applyHighlights();
        requestStaticFrame();
      },
    };

    const onVisibility = () => {
      docVisible = !document.hidden;
      if (!docVisible && rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      } else if (docVisible) {
        scheduleLoop();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          inViewport = entries.some((e) => e.isIntersecting);
          if (!inViewport && rafId !== null) {
            cancelAnimationFrame(rafId);
            rafId = null;
          } else if (inViewport) {
            scheduleLoop();
          }
        }, { threshold: 0.02 })
      : null;
    io?.observe(stageEl);

    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          updateSize();
          requestStaticFrame();
        })
      : null;
    ro?.observe(stageEl);

    // 首次建树与首帧绘制（软件渲染按单个对象分批编译着色器并在每批间让出 16ms 给浏览器输入事件，避免阻塞用户切「大纲」）
    const pendingTimers: number[] = [];
    const yieldTick = (ms = 16) => new Promise<void>((resolve) => {
      const tid = window.setTimeout(() => {
        const idx = pendingTimers.indexOf(tid);
        if (idx >= 0) pendingTimers.splice(idx, 1);
        resolve();
      }, ms);
      pendingTimers.push(tid);
    });

    if (isSoftwareGl) {
      void (async () => {
        await yieldTick(16);
        if (disposed) return;
        rebuildTreeMesh();
        updateSize();
        updateLighting(10);
        updateCamera(true);
        const renderables: { obj: T.Object3D; vis: boolean }[] = [];
        scene.traverse((obj) => {
          const anyObj = obj as T.Mesh;
          if (anyObj.isMesh || (obj as T.Points).isPoints || (obj as T.Line).isLine) {
            renderables.push({ obj, vis: obj.visible });
            obj.visible = false;
          }
        });
        for (const entry of renderables) {
          if (disposed) return;
          if (!entry.vis) continue;
          entry.obj.visible = true;
          renderer.compile(scene, camera);
          entry.obj.visible = false;
          await yieldTick(16);
        }
        if (disposed) return;
        for (const entry of renderables) entry.obj.visible = entry.vis;
        initialRendered = true;
        renderOnce(performance.now(), true);
        if (!disposed) scheduleLoop();
      })();
    } else {
      rebuildTreeMesh();
      updateSize();
      updateLighting(10);
      updateCamera(true);
      initialRendered = true;
      renderOnce(performance.now(), true);
      scheduleLoop();
    }

    return () => {
      disposed = true;
      for (const tid of pendingTimers) window.clearTimeout(tid);
      pendingTimers.length = 0;
      if (rafId !== null) cancelAnimationFrame(rafId);
      io?.disconnect();
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerLeave);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('wheel', onWheel);
      renderer.domElement.removeEventListener('dblclick', onDblClick);

      disposeTreeMeshes();
      scene.traverse((obj) => {
        const m = obj as T.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
        for (const mat of mats) mat.dispose();
      });
      woodMat.dispose();
      rootMat.dispose();
      pendingMat.dispose();
      pendingDashLineMat.dispose();
      woodDepthMat.dispose();
      leafMat.dispose();
      leafDepthMat.dispose();
      textures.barkC.dispose();
      textures.barkH.dispose();
      textures.leafT.dispose();
      textures.soilT.dispose();
      textures.flowerT.dispose();
      bloomPass?.dispose();
      composer?.dispose();
      renderTarget?.dispose();
      const loseExt = renderer.getContext()?.getExtension('WEBGL_lose_context');
      renderer.dispose();

      // 记录释放后的显存对象数供内存泄漏验证，并立刻归还浏览器 WebGL 上下文槽位避免反复切换触顶（Chromium 16 上下文上限）
      wGlobal.__wmTree3dLastDisposedMem = { ...renderer.info.memory };
      loseExt?.loseContext();
      delete wGlobal.__wmTree3dScene;
      if (hostEl.contains(renderer.domElement)) hostEl.removeChild(renderer.domElement);
      leaderSvgEl.innerHTML = '';
      labelLayerEl.textContent = '';
    };
  }, [quality]);

  // 数据变化时增量重建树几何体（不销毁 WebGL 上下文和环境贴图）
  useEffect(() => {
    ctrlRef.current.rebuildTreeMesh();
  }, [layout]);

  // 搜索/选中变化时仅刷新高亮属性
  useEffect(() => {
    ctrlRef.current.refreshHighlights();
  }, [matchedIds, selectedId]);

  // 动画开关或天气/倍速变化时同步渲染循环
  useEffect(() => {
    ctrlRef.current.requestStaticFrame();
  }, [reduced, weatherSel, timeSpeed]);

  const ringsText = `树干 ${realRings.exact ? '' : '约 '}${fmtBig(realRings.rings_total)} 圈`;
  const ariaLabel = `知识树立体正面视角：第 ${maxDepth} 层，${ringsText}，枝位 ${fmtBig(formula.domain_count)}，已写 ${fmtBig(layout.writtenCount)} 个领域、${fmtBig(knowledgeCount)} 条词，根 ${fmtBig(formula.meta_count)} 条。键盘与读屏操作请切换上方「大纲」标签。`;

  return (
    <div ref={stageRef} className="wm-kt-front-stage wm-kt-front-stage-3d" data-testid="kt-front-stage" aria-label={ariaLabel}>
      <div ref={canvasHostRef} className="wm-kt-3d-canvas-host" />
      <svg ref={leaderSvgRef} className="wm-kt-3d-leader-layer" data-testid="kt-3d-leader-layer" aria-hidden="true" />
      <div ref={labelLayerRef} className="wm-kt-3d-label-layer" data-testid="kt-3d-label-layer" />

      {/* 左上：服务端公式数字、实长年轮与当前景色时刻（照模板主题色） */}
      <div className="wm-kt-front-hud" aria-live="polite" data-testid="kt-front-hud">
        <div className="wm-kt-front-hud-main wm-num">
          第 {maxDepth} 层 · {ringsText} · {milestoneName}
        </div>
        <div className="wm-kt-front-hud-sub wm-num">
          枝位 {fmtBig(formula.domain_count)}，写了 {fmtBig(layout.writtenCount)} · 词条 {fmtBig(knowledgeCount)} · 叶簇 {fmtBig(String(layout.leafClusterCount))}
          {maxDepth > VISUAL_MAX_DEPTH_3D ? '（画到第 6 层细度，数字照实）' : ''}
        </div>
        <div className="wm-kt-front-hud-clock wm-num" data-testid="kt-front-clock">
          {clockText}
        </div>
        {statusNote && <div className="wm-kt-front-hud-note">{statusNote}</div>}
      </div>

      {/* 右上：天气、时间倍速、画质档位与「从种子长起」 */}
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
          <Select<Tree3DQuality>
            size="small"
            className="wm-kt-front-select wm-kt-3d-quality-select"
            aria-label="画质档位"
            data-testid="kt-3d-quality-select"
            value={quality}
            onChange={handleQualityChange}
            options={QUALITY_OPTIONS}
          />
          <Button
            size="small"
            type="primary"
            icon={replayState === 'playing' ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
            onClick={handleReplayToggle}
          >
            {replayState === 'playing' ? '停一下' : '从种子长起'}
          </Button>
        </Space>
      </div>

      {/* 右下：年轮横截面保留 */}
      <div
        className={(systemReduced || motion.override === 'pause') ? 'wm-kt-3d-rings-badge wm-kt-3d-rings-badge-lifted' : 'wm-kt-3d-rings-badge'}
        data-testid="kt-3d-rings-badge"
      >
        <canvas ref={ringsCanvasRef} width={84} height={84} className="wm-kt-3d-rings-canvas" />
      </div>

      {/* 悬停提示 */}
      {hoveredTip && (
        <div className="wm-kt-front-hover-tip" data-testid="kt-front-hover-tip">
          {hoveredTip.proposalId ? (
            <><strong>待审分叉 · {hoveredTip.name}</strong> · 含 {hoveredTip.knowledgeCount} 条解释（点击审批）</>
          ) : (
            <><strong>{hoveredTip.locked ? '🔒 ' : ''}{hoveredTip.name}</strong> · 第 {hoveredTip.depth} 层 · {hoveredTip.knowledgeCount} 条词条（点击打开详情）</>
          )}
        </div>
      )}
      {!hoveredTip && hoveredMeta && (
        <div className="wm-kt-front-hover-tip wm-kt-front-meta-tip" data-testid="kt-front-meta-tip">
          <div>
            <strong>{hoveredMeta.name}</strong>
            {hoveredMeta.metaTerm ? ` · ${hoveredMeta.metaTerm}` : ''}
          </div>
          {hoveredMeta.metaDef && <div className="wm-kt-front-meta-tip-def">{hoveredMeta.metaDef}</div>}
        </div>
      )}

      {/* 右下：沿用 158 甲同一套动画开关 */}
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

      {/* 0 个领域时的空树引导 */}
      {layout.writtenCount === 0 && (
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
