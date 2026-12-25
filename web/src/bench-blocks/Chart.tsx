/**
 * 柱、线、饼。图表库用到时才加载（echarts-lite.ts）；颜色、字体、线条全部取设计 token（chart-option.ts）。
 * 系列最多 5 个，再多的并成「其他」并在图下说明。点图上的一格，把它对应的那几行数据交给调用方（onSelect）——
 * 驾驶舱用它做下钻和预填。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { repainting, useTokens, type Tokens } from '../theme';
import { BlockFrame, type BlockFrameProps } from './Frame';
import { MAX_SERIES, toSeries, toSlices, toneNote, toneOf, toneRules, fmtColumnNumber } from './blocks-view';
import { cartesianOption, pieOption, type ChartTokens } from './chart-option';

type Row = Record<string, unknown>;
const chartTokens = (T: Tokens): ChartTokens => ({
  // 系列的颜色只有 token 里这几种。危险色排最后：它本来的意思是「出问题了」，只有分到第五个系列才用上
  series: [T.colors.primary, T.colors.success, T.colors.warning, T.colors['text-secondary'], T.colors.danger],
  muted: T.colors['border-strong'], tones: { danger: T.colors.danger, warning: T.colors.warning, success: T.colors.success }, text: T.colors.text, textSecondary: T.colors['text-secondary'], border: T.colors.border, surface: T.colors.surface, raised: T.colors.raised,
  fontFamily: T.typography['family-sans'], fontSize: parseInt(T.typography.caption.fontSize, 10),
});
const useChartTokens = () => { const T = useTokens(); return useMemo(() => chartTokens(T), [T]); };

type Picked = { name?: string; seriesName?: string; dataIndex?: number };
type Option = Record<string, unknown>;
function Canvas({ option, onPick, label }: { option: Option; onPick?: (p: Picked) => void; label: string }) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<{ setOption: (o: Option, notMerge?: boolean) => void; resize: () => void; dispose: () => void; on: (e: string, f: (p: Picked) => void) => void; off: (e: string) => void } | null>(null);
  const pick = useRef(onPick), latest = useRef(option);
  pick.current = onPick; latest.current = option;
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false, ro: ResizeObserver | null = null;
    import('./echarts-lite').then(({ default: echarts }) => {
      if (gone || !el.current) return;
      const c = echarts.init(el.current);
      chart.current = c as never;
      c.setOption(latest.current, true); // 图表库还在下载时数据、深浅可能已经换过
      c.on('click', (p) => pick.current?.(p as Picked));
      ro = new ResizeObserver(() => c.resize());
      ro.observe(el.current);
    }).catch(() => { if (!gone) setFailed(true); });
    return () => { gone = true; ro?.disconnect(); chart.current?.dispose(); chart.current = null; };
    // 只在挂上去的时候建一次；配置变了走下面那个 effect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 换深浅、打印时重画不放入场动画：打印在这一下就截图，放动画会印出一张空图
  useEffect(() => { chart.current?.setOption(repainting() ? { ...option, animation: false } : option, true); }, [option]);
  if (failed) return <div className="wm-bb-truncated">图表没能加载出来，刷新页面再试。</div>;
  return <div ref={el} className={`wm-bb-canvas${onPick ? ' wm-bb-canvas-click' : ''}`} role="img" aria-label={label} />;
}

const mergedNote = <div className="wm-bb-truncated">分得太细了，只画了前 {MAX_SERIES - 1} 个，其余并在「其他」里。</div>;

interface CartesianProps extends BlockFrameProps {
  x: string; y: string | string[]; series?: string;
  /** 视图描述里的 value_labels：横轴类目、拆系列的名字照说法显示（#1118） */
  valueLabels?: unknown;
  /** 点了某个类目（柱或点）：给出这个类目对应的那几行 */
  onSelect?: (rows: Row[], category: string) => void;
}
/** 柱状图另有：按值着色（只有一个系列时生效），图下自动带一行说明 */
function Cartesian({ kind, x, y, series, valueLabels, onSelect, flags, rules, unit, ...frame }: CartesianProps & { kind: 'bar' | 'line'; flags: { stacked?: boolean; horizontal?: boolean; area?: boolean }; rules?: unknown; unit?: string }) {
  const m = useMemo(() => toSeries(frame.data, x, y, series, valueLabels), [frame.data, x, y, series, valueLabels]);
  const tr = useMemo(() => (kind === 'bar' && m.series.length === 1 ? toneRules(rules) : []), [kind, m, rules]);
  const tones = useMemo(() => (tr.length ? m.rowsAt.map((rows) => toneOf(rows[0], tr)) : undefined), [m, tr]);
  const formats = useMemo(() => {
    const columns = (Array.isArray(y) ? y : [y]).map((name) => frame.data?.columns.find((c) => c.name === name));
    const formatKey = (c: typeof columns[number]) => {
      const f = c?.format;
      return f ? JSON.stringify([f.decimals, f.thousands, f.percent, f.currency, f.unit]) : c?.scale ?? null;
    };
    const first = formatKey(columns[0]);
    const valueFmt = first !== null && columns.every((c) => formatKey(c) === first)
      ? (n: number) => fmtColumnNumber(n, columns[0]) : undefined;
    // 一个数值轴只用一套格式。混合量纲时，各系列的提示仍按各自的列格式显示。
    const seriesFmt = !valueFmt && columns.some((c) => formatKey(c) !== null)
      ? m.series.map((s, i) => {
        if (m.merged && i === m.series.length - 1) return undefined;
        const col = series ? columns[0] : columns.find((c) => c && (c.label || c.name) === s.name);
        return col && formatKey(col) !== null ? (n: number) => fmtColumnNumber(n, col) : undefined;
      }) : undefined;
    return { valueFmt, seriesFmt };
  }, [frame.data, m, series, y]);
  const tokens = useChartTokens();
  const option = useMemo(() => cartesianOption(kind, m, tokens, { ...flags, tones, ...formats }), [kind, m, tokens, tones, formats, flags.stacked, flags.horizontal, flags.area]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = `${typeof frame.title === 'string' ? frame.title : '图表'}：${m.categories.map((c, i) => `${c} ${m.series.map((s) => `${s.name} ${s.values[i] ?? '无'}`).join('，')}`).join('；')}`;
  return (
    <BlockFrame {...frame} kind={kind}>
      <Canvas option={option} label={label} onPick={onSelect ? (p) => { const i = m.categories.indexOf(String(p.name)); if (i >= 0) onSelect(m.rowsAt[i], m.categories[i]); } : undefined} />
      {m.merged ? mergedNote : null}
      {tr.length ? <div className="wm-bb-truncated" data-bb-tone-note>{toneNote(tr, frame.data, unit)}</div> : null}
    </BlockFrame>
  );
}

export interface BarBlockProps extends CartesianProps { stacked?: boolean; horizontal?: boolean; toneRules?: unknown; /** 说明那一行里数值后面带的单位（如 %） */ toneUnit?: string }
export function BarBlock({ stacked, horizontal, toneRules: rules, toneUnit, ...p }: BarBlockProps) { return <Cartesian {...p} kind="bar" flags={{ stacked, horizontal }} rules={rules} unit={toneUnit} />; }

export interface LineBlockProps extends CartesianProps { area?: boolean }
export function LineBlock({ area, ...p }: LineBlockProps) { return <Cartesian {...p} kind="line" flags={{ area }} />; }

export interface PieBlockProps extends BlockFrameProps {
  label: string; value: string; donut?: boolean;
  onSelect?: (rows: Row[], name: string) => void;
}
export function PieBlock({ label, value, donut, onSelect, ...frame }: PieBlockProps) {
  const m = useMemo(() => toSlices(frame.data, label, value), [frame.data, label, value]);
  // 块窄（占 3、4 栏）时图例放不下右边，放到下面
  const legendBelow = (frame.span ?? 6) <= 4;
  const tokens = useChartTokens();
  const option = useMemo(() => pieOption(m.slices, tokens, { donut, merged: m.merged, legendBelow }), [m, tokens, donut, legendBelow]);
  const aria = `${typeof frame.title === 'string' ? frame.title : '占比'}：${m.slices.map((s) => `${s.name} ${s.value}`).join('；')}`;
  return (
    <BlockFrame {...frame} kind="pie" data={m.slices.length ? frame.data : null} empty={frame.data?.rows?.length ? '没有大于 0 的数，画不出占比' : frame.empty}>
      <Canvas option={option} label={aria} onPick={onSelect ? (p) => { const s = m.slices.find((z) => z.name === p.name); if (s) onSelect(s.rows, s.name); } : undefined} />
      {m.merged ? mergedNote : null}
    </BlockFrame>
  );
}
