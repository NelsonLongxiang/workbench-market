/**
 * 把一次视图取数的结果（台库 renderView 的应答）排成一页：照视图描述里的次序，一个组件一个块，放进 12 列栅格。
 * 筛选栏变了就把新的值交给调用方去重新取数；表单提交交给调用方。这里不取数、不判权限。
 * 大视图分几步画、刷新时只重画变了的块（draw-steps.ts）：一口气画几千行会把浏览器卡住好几秒。
 */
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { JSONUIProvider, Renderer } from '@json-render/react';
import { viewResultToSpec } from './jr/to-spec';
import { benchRegistry, BenchBlockContext, blockPlace } from './jr/registry';
import { ImageSourceContext } from './BenchImage';
import { layoutSpans, type BlockData, type BlockError } from './blocks-view';
import { cellsOf, drawTo, keepSame, nextTo } from './draw-steps';
import { FilterKeyContext, PrintingContext } from './use-page';
import { pickedRows } from './page-rows';
import { useSearchValues } from './use-search-values';

type Block = { type: string; title?: string; span?: number; data?: BlockData; error?: BlockError; [k: string]: unknown };
/** cursor：变更游标（实时刷新用，见 web/src/bench-change-poll.ts） */
export type ViewResult = { title: string; version: number; view: { key: string; title: string; report_only?: boolean }; params: Record<string, string>; blocks: Block[]; cursor?: string };

export interface BenchViewProps {
  result: ViewResult | null;
  loading?: boolean;
  onParams: (params: Record<string, string>) => void;
  /** 人最新选的筛选值（台页面：地址里的；驾驶舱面板：它自己记着的）。给了，筛选栏的值和下一次改动都按它（盖在视图的缺省值上）算，不按上一次取数回来的 params——取数还在路上时连着改第二个，第一个不会被冲掉 */
  filterValue?: Record<string, string>;
  onSubmit: (blockIndex: number, values: Record<string, unknown>) => Promise<unknown>;
  /** 表单现在不能提交的原因；给了，所有表单的按钮都不可点（比如驾驶舱里一律不能交）。没给时按块：取数应答里表单块的 can_submit 是 false，那一块不可点、说明原因 */
  formDisabledReason?: string;
  /** 外框：card（缺省，单独成页）/ none（拼进驾驶舱的面板里：每个块都不带外框） */
  frame?: 'card' | 'none';
  /** 表格用紧凑的行高（拼进面板里用） */
  dense?: boolean;
  /** 不画视图自己的筛选栏：筛选由外面管（驾驶舱顶上那一排），值照样经取数传进来 */
  hideFilters?: boolean;
  /** 是否显示标为「仅供报告取数」的块（默认 false；有台管理权的人可切开核对，#1237） */
  showReportOnly?: boolean;
  /** Only the standalone bench page enables authenticated table download/detail actions. */
  tableBench?: string;
  tableDisabled?: boolean;
  /** 人在表格里改了一格、存上了（#1285）：调用方在后台取一次新的 */
  onEdited?: () => void;
  /** 图片列经哪个台代取（台页面给卡片 id，驾驶舱给引用的台）；不给就画「图片取不到」占位 */
  imageBench?: string;
  /** 记录卡里跳到本台别的页签的链接（#1118 行内下钻）怎么拼地址；只有台页面给，驾驶舱不给（这类链接不画） */
  viewHref?: (view: string, params: Record<string, string>) => string | null;
}

export { FORM_DENIED } from './jr/render-block';
const NO_BLOCKS: Block[] = [];
export function BenchView(props: BenchViewProps) {
  const { imageBench, hideFilters, showReportOnly = false, loading, formDisabledReason, frame, dense, tableBench, tableDisabled, filterValue, viewHref } = props;
  // 取回新结果时，没变的块沿用上一次的对象，下面的 memo 就不用重画它们
  const last = useRef<ViewResult | null>(null);
  const result = useMemo(() => (last.current = keepSame(last.current, props.result)), [props.result]);
  const blocks = result?.blocks ?? NO_BLOCKS;
  const spanOf = useMemo(() => {
    const shown = blocks.map((b, i) => ({ b, i })).filter(({ b }) => !(b.type === 'filter-bar' && hideFilters) && (showReportOnly || b.report_only !== true));
    const laid = layoutSpans(shown.map(({ b }) => b));
    return new Map(shown.map(({ i }, k) => [i, laid[k]]));
  }, [blocks, hideFilters, showReportOnly]);
  const spec = useMemo(() => viewResultToSpec(result, hideFilters, showReportOnly), [result, hideFilters, showReportOnly]);
  const imageSource = useMemo(() => (imageBench && result ? { bench: imageBench, view: result.view.key, version: result.version, params: result.params } : null), [imageBench, result?.view, result?.version, result?.params]); // eslint-disable-line react-hooks/exhaustive-deps

  // 交给块的两个动作：地址不变，点的时候用的是最新的那一份
  const act = useRef(props);
  useLayoutEffect(() => { act.current = props; });
  const settings = useMemo(() => ({
    loading, formDisabledReason, frame, dense, hideFilters, showReportOnly, tableBench, imageBench,
    onParams: (p: Record<string, string>) => act.current.onParams(p),
    onSubmit: (i: number, v: Record<string, unknown>) => act.current.onSubmit(i, v),
    onEdited: () => act.current.onEdited?.(),
  }), [loading, formDisabledReason, frame, dense, hideFilters, showReportOnly, tableBench, imageBench]);

  // 先画首屏（第一步），剩下的一步一步补；每一步都让得开点击和滚动。打印时一次补齐
  const viewKey = result?.view.key ?? '';
  const cells = useMemo(() => blocks.map((b, i) => (spanOf.has(i) ? cellsOf(b, pickedRows(blockPlace(imageBench, viewKey, i))) : 0)), [blocks, spanOf, imageBench, viewKey]);
  const [drawn, setDrawn] = useState(0);
  const to = Math.max(drawn, drawTo(cells)), busy = to < cells.length;
  useEffect(() => { if (busy) startTransition(() => setDrawn(nextTo(cells, to))); }, [busy, cells, to]);
  const [printing, setPrinting] = useState(false);
  useEffect(() => {
    const on = () => flushSync(() => { setDrawn(cells.length); setPrinting(true); }), off = () => setPrinting(false);
    window.addEventListener('beforeprint', on); window.addEventListener('afterprint', off);
    return () => { window.removeEventListener('beforeprint', on); window.removeEventListener('afterprint', off); };
  }, [cells]);

  const searchValues = useSearchValues(useMemo(() => [result], [result]));
  const context = useMemo(() => ({ result, response: props.result, spanOf, settings, drawnTo: to, busy, live: { filterValue, tableDisabled, viewHref, searchValues } }),
    [result, props.result, spanOf, settings, to, busy, filterValue, tableDisabled, viewHref, searchValues]);
  return (
    <ImageSourceContext.Provider value={imageSource}>
      <FilterKeyContext.Provider value={JSON.stringify(result?.params ?? {})}>
        <PrintingContext.Provider value={printing}>
          <BenchBlockContext.Provider value={context}>
            <JSONUIProvider registry={benchRegistry}>
              <Renderer spec={spec} registry={benchRegistry} />
            </JSONUIProvider>
          </BenchBlockContext.Provider>
        </PrintingContext.Provider>
      </FilterKeyContext.Provider>
    </ImageSourceContext.Provider>
  );
}
