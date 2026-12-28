/**
 * 红杉树干无限年轮剖面（HTML5 Canvas 2D）。
 *
 * 设计要点：
 *   · 全部颜色从 DESIGN.md 的 --wm-* CSS 变量经 getComputedStyle 读取，监听 <html data-theme> 变化实时重绘，
 *     浅色与深色主题下都清晰可读；
 *   · 不设生长上限：按层级年代带（d = 0..d_max）做对数缩放分配径向带宽，每带内按 LOD 绘制代表性有机年轮（带轻微偏心波纹），
 *     即使总年轮涨到数十万圈也能 60fps 流畅交互；
 *   · 悬停任一年代带显示精确合值 S_d、新增年轮 ΔR、跨过最大质数与破层人；点击年代带直跳「知识树视图」对应层级。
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
    mono: v('--wm-font-mono') || 'monospace',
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
    const size = 500;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pal = readPalette();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const maxR = 216 * zoom;
    const pithR = 18 * zoom;

    const sorted = [...events].sort((a, b) => a.depth - b.depth);
    if (sorted.length === 0) return;

    // 按 log(1 + deltaRings) 分配各层年代带宽度，保证无限增长下每一层都清晰可读
    const weights = sorted.map((e) => Math.max(0.9, Math.log10(Number(e.rings_added) + 5)));
    const totalW = weights.reduce((a, b) => a + b, 0) || 1;
    const bands: BandGeom[] = [];
    let curR = pithR;
    for (let i = 0; i < sorted.length; i++) {
      const span = ((maxR - pithR) * weights[i]) / totalW;
      bands.push({ event: sorted[i], innerR: curR, outerR: curR + span, ringCount: Math.max(1, Number(sorted[i].rings_added)) });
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

    // 从外往内填充年代带（全部走模板颜色 token + globalAlpha 区分层次）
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

      // 带内细年轮线（LOD：每带绘制 min(真实圈数, 24) 条有机细纹）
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

      // 年代带边界线（破层年轮）
      drawRingPath(b.outerR, b.event.depth + 1);
      ctx.strokeStyle = isHover ? pal.primary : pal.warning;
      ctx.lineWidth = isHover ? 2 : 1.1;
      ctx.stroke();

      // 雪曼将军树 2,300 轮里程碑标尺圈（跨过 2,300 的那个年代带内高亮成功色）
      const totalBig = BigInt(b.event.rings_total);
      const prevBig = totalBig - BigInt(b.event.rings_added);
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

    // 外树皮边框
    if (bands.length > 0) {
      drawRingPath(bands[bands.length - 1].outerR + 4, 99);
      ctx.strokeStyle = pal.borderStrong;
      ctx.lineWidth = 3.5;
      ctx.stroke();
    }

    // 树心（系统元领域根 d=0 种子）
    ctx.beginPath();
    ctx.arc(cx, cy, pithR, 0, Math.PI * 2);
    ctx.fillStyle = pal.primary;
    ctx.fill();
    ctx.fillStyle = pal.onPrimary;
    ctx.font = `600 10px ${pal.mono}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('META', cx, cy);

    // 刻度标签（右上 45° 放射线标注各年代带）
    ctx.font = `600 11px ${pal.mono}`;
    ctx.textAlign = 'left';
    for (const b of bands) {
      const rMid = (b.innerR + b.outerR) / 2;
      if (b.outerR - b.innerR < 14 && hovered?.depth !== b.event.depth) continue;
      const lx = cx + Math.cos(-Math.PI / 4) * rMid;
      const ly = cy + Math.sin(-Math.PI / 4) * rMid;
      ctx.fillStyle = hovered?.depth === b.event.depth ? pal.primary : pal.textSecondary;
      ctx.fillText(`d${b.event.depth}`, lx + 2, ly);
    }
  }, [events, hovered, zoom, themeRev]);

  const hitBand = (clientX: number, clientY: number): GrowthEvent | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = ((clientX - rect.left) / rect.width) * 500 - 250;
    const y = ((clientY - rect.top) / rect.height) * 500 - 250;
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
          悬停年代带查看质数阈值，点击直跳该层知识树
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
              第 {hovered.depth} 层年代带 · 破层领域「{hovered.breaker_domain_name}」（{hovered.breaker_by_name}）
            </div>
            <div className="wm-kt-rings-tip-meta">
              S = {fmtBig(hovered.sum_value)} · 累计 {fmtBig(hovered.rings_total)} 轮（+{fmtBig(hovered.rings_added)}）· 最大质数 {fmtBig(hovered.last_prime)}
            </div>
          </div>
        )}
      </div>

      <Space size={16} wrap className="wm-kt-rings-legend">
        <span>● 树心：系统元领域（d=0，先天 23 轮）</span>
        <span>● 年代带：最大深度破层年代带</span>
        <span className="wm-kt-rings-legend-milestone">┄ 虚线：雪曼将军树 2,300 轮里程碑</span>
      </Space>
    </div>
  );
}
