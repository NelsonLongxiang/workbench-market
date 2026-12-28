/**
 * 红杉树干无限年轮剖面（HTML5 Canvas 2D）。
 *
 * 设计要点：
 *   · 全部颜色从 DESIGN.md 的 --wm-* CSS 变量经 getComputedStyle 读取，监听 <html data-theme> 变化实时重绘；
 *   · 圆心标注「元」，各年代带标注「第 0 层」「第 1 层」等通俗中文；
 *   · 不设生长上限：按层级年代带做对数缩放分配径向带宽，在 1366×768 与 1093×614 首屏完整呈现整个年轮圆盘。
 */
import { useEffect, useRef, useState } from 'react';
import { Button, Space, Tooltip, Typography } from 'antd';
import { AimOutlined, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
import { fmtBig, type GrowthEvent } from '../../knowledge-tree-api';

interface RingsCanvasProps {
  events: GrowthEvent[];
  onSelectDepth: (depth: number) => void;
}

interface BandGeom {
  event: GrowthEvent;
  innerR: number;
  outerR: number;
  ringCount: number;
}

function organicRadius(baseR: number, angle: number, seed: number): number {
  const wobble = Math.sin(3 * angle + seed * 0.7) * 0.018 + Math.cos(5 * angle - seed * 0.4) * 0.01;
  return baseR * (1 + wobble);
}

function readPalette() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string) => cs.getPropertyValue(name).trim();
  return {
    primary: v('--wm-color-primary'),
    onPrimary: v('--wm-color-on-primary'),
    primarySubtle: v('--wm-color-primary-subtle'),
    warning: v('--wm-color-warning'),
    warningBg: v('--wm-color-warning-bg'),
    success: v('--wm-color-success'),
    textSecondary: v('--wm-color-text-secondary'),
    borderStrong: v('--wm-color-border-strong'),
    surface: v('--wm-color-surface'),
    sans: v('--wm-font-sans') || 'sans-serif',
  };
}

export default function RingsCanvas({ events, onSelectDepth }: RingsCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [hovered, setHovered] = useState<GrowthEvent | null>(null);
  const [themeRev, setThemeRev] = useState(0);
  const bandsRef = useRef<BandGeom[]>([]);

  // 监听 <html data-theme> 变化，切换深浅主题后立即按新 token 重画
  useEffect(() => {
    const obs = new MutationObserver(() => setThemeRev((n) => n + 1));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const size = 400;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pal = readPalette();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const maxR = 172 * zoom;
    const pithR = 16 * zoom;

    const sorted = [...events].sort((a, b) => a.depth - b.depth);
    if (sorted.length === 0) return;

    const weights = sorted.map((e) => Math.max(0.9, Math.log10(Math.max(1, Number(e.rings_added)) + 5)));
    const totalW = weights.reduce((a, b) => a + b, 0) || 1;
    const bands: BandGeom[] = [];
    let curR = pithR;
    for (let i = 0; i < sorted.length; i++) {
      const span = ((maxR - pithR) * weights[i]) / totalW;
      bands.push({ event: sorted[i], innerR: curR, outerR: curR + span, ringCount: Math.max(1, Math.abs(Number(sorted[i].rings_added)) || 1) });
      curR += span;
    }
    bandsRef.current = bands;

    const drawRingPath = (radius: number, seed: number) => {
      const steps = 96;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        const r = organicRadius(radius, a, seed);
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    for (let i = bands.length - 1; i >= 0; i--) {
      const b = bands[i];
      const t = bands.length > 1 ? i / (bands.length - 1) : 0;
      const isHover = hovered?.depth === b.event.depth;

      drawRingPath(b.outerR, b.event.depth + 1);
      ctx.fillStyle = pal.surface;
      ctx.globalAlpha = 1;
      ctx.fill();

      drawRingPath(b.outerR, b.event.depth + 1);
      ctx.fillStyle = isHover ? pal.primarySubtle : (i % 2 === 0 ? pal.warningBg : pal.warning);
      ctx.globalAlpha = isHover ? 1 : (i % 2 === 0 ? 0.85 : 0.14 + (1 - t) * 0.12);
      ctx.fill();
      ctx.globalAlpha = 1;

      const subRings = Math.min(b.ringCount, Math.max(4, Math.floor((b.outerR - b.innerR) / 2.6)));
      for (let k = 1; k < subRings; k++) {
        const rr = b.innerR + ((b.outerR - b.innerR) * k) / subRings;
        drawRingPath(rr, b.event.depth * 7 + k * 0.3);
        ctx.strokeStyle = isHover ? pal.primary : pal.warning;
        ctx.globalAlpha = isHover ? 0.45 : 0.28;
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      drawRingPath(b.outerR, b.event.depth + 1);
      ctx.strokeStyle = isHover ? pal.primary : pal.warning;
      ctx.lineWidth = isHover ? 2 : 1.1;
      ctx.stroke();

      const totalBig = BigInt(b.event.rings_total);
      const addedBig = BigInt(b.event.rings_added);
      const prevBig = addedBig >= 0n ? totalBig - addedBig : totalBig;
      if (prevBig < 2300n && totalBig >= 2300n) {
        const frac = Number(2300n - prevBig) / Math.max(1, Number(totalBig - prevBig));
        const shermanR = b.innerR + (b.outerR - b.innerR) * Math.max(0.15, Math.min(0.85, frac));
        drawRingPath(shermanR, 23);
        ctx.strokeStyle = pal.success;
        ctx.lineWidth = 2.2;
        ctx.setLineDash([5, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    if (bands.length > 0) {
      drawRingPath(bands[bands.length - 1].outerR + 3, 99);
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // 树心（系统元领域根）
    ctx.beginPath();
    ctx.arc(cx, cy, pithR, 0, Math.PI * 2);
    ctx.fillStyle = pal.primary;
    ctx.fill();
    ctx.fillStyle = pal.onPrimary;
    ctx.font = `600 12px ${pal.sans}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('元', cx, cy);

    // 刻度标签（右上 45° 放射线标注各层）
    ctx.font = `600 11px ${pal.sans}`;
    ctx.textAlign = 'left';
    for (const b of bands) {
      const rMid = (b.innerR + b.outerR) / 2;
      if (b.outerR - b.innerR < 14 && hovered?.depth !== b.event.depth) continue;
      const lx = cx + Math.cos(-Math.PI / 4) * rMid;
      const ly = cy + Math.sin(-Math.PI / 4) * rMid;
      ctx.fillStyle = hovered?.depth === b.event.depth ? pal.primary : pal.textSecondary;
      ctx.fillText(`第 ${b.event.depth} 层`, lx + 2, ly);
    }
  }, [events, hovered, zoom, themeRev]);

  const hitBand = (clientX: number, clientY: number): GrowthEvent | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * 400 - 200;
    const y = ((clientY - rect.top) / rect.height) * 400 - 200;
    const dist = Math.hypot(x, y);
    for (const b of bandsRef.current) {
      if (dist >= b.innerR && dist <= b.outerR + 4) return b.event;
    }
    return null;
  };

  return (
    <div className="wm-kt-rings-wrap">
      <Space className="wm-kt-space-between">
        <Typography.Text type="secondary" className="wm-caption">
          悬停看合值与质数，点击跳回对应层
        </Typography.Text>
        <Space size={4} className="wm-kt-rings-tools">
          <Tooltip title="放大"><Button size="small" aria-label="放大" icon={<ZoomInOutlined />} onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.15).toFixed(2)))} /></Tooltip>
          <Tooltip title="缩小"><Button size="small" aria-label="缩小" icon={<ZoomOutOutlined />} onClick={() => setZoom((z) => Math.max(0.75, +(z - 0.15).toFixed(2)))} /></Tooltip>
          <Tooltip title="重置"><Button size="small" aria-label="重置" icon={<AimOutlined />} onClick={() => setZoom(1)} /></Tooltip>
        </Space>
      </Space>

      <div className="wm-kt-rings-box">
        <canvas
          ref={canvasRef}
          className={hovered ? 'wm-kt-rings-canvas wm-kt-rings-canvas-hover' : 'wm-kt-rings-canvas'}
          onMouseMove={(e) => setHovered(hitBand(e.clientX, e.clientY))}
          onMouseLeave={() => setHovered(null)}
          onClick={(e) => {
            const b = hitBand(e.clientX, e.clientY);
            if (b) onSelectDepth(b.depth);
          }}
        />
        {hovered && (
          <div className="wm-kt-rings-tip">
            <div className="wm-kt-rings-tip-title">
              第 {hovered.depth} 层年代带 · 「{hovered.breaker_domain_name}」（{hovered.breaker_by_name}）
            </div>
            <div className="wm-kt-rings-tip-meta">
              合值 {fmtBig(hovered.sum_value)} · 累计 {fmtBig(hovered.rings_total)} 圈（+{fmtBig(hovered.rings_added)}）· 已跨质数 {fmtBig(hovered.last_prime)}
            </div>
          </div>
        )}
      </div>

      <Space size={12} wrap className="wm-kt-rings-legend">
        <span>● 圆心「元」：系统元领域（第 0 层，23 圈）</span>
        <span>● 年代带：破层新增年轮</span>
        <span className="wm-kt-rings-legend-milestone">┄ 虚线：雪曼将军树 2,300 圈</span>
      </Space>
    </div>
  );
}
