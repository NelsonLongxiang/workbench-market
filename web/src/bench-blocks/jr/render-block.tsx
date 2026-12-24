/** 按原有组件、原有回调绘制取数结果。 */
import { useCallback, useMemo } from 'react';
import { BarBlock, LineBlock, PieBlock } from '../Chart';
import { FilterBar, type FilterField } from '../FilterBar';
import { RecordsBlock } from '../Records';
import { FormBlock, type FormField } from '../Form';
import { ProgressBlock } from '../Progress';
import { StatBlock } from '../Stat';
import { TableBlock } from '../Table';
import { NativeTable } from '../NativeTable';
import { DagBlock, type DagBlockProps } from '../DagBlock';
import { GanttBlock, type GanttBlockProps } from '../GanttBlock';
import { BlockFrame } from '../Frame';
import { asTableContext } from '../../bench-table-view';
import { filterBarValue, valueLabel, withLabelColumns, type layoutSpans, type RecordsSpec } from '../blocks-view';
import type { BenchViewProps, ViewResult } from '../BenchView';
import type { SearchValues } from '../search-values';
export const FORM_DENIED = '你的账号不能在这个台上填表。要填的话，请管理层为你开通这个台的权限。';

type Block = ViewResult['blocks'][number];
type Span = ReturnType<typeof layoutSpans>[number];
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** 整页共用的画法设置：这些没变就是同一个对象 */
export type BlockSettings = Pick<BenchViewProps, 'loading' | 'formDisabledReason' | 'frame' | 'dense' | 'hideFilters' | 'showReportOnly' | 'tableBench' | 'imageBench' | 'onParams' | 'onSubmit' | 'onEdited'>;
export interface BlockCtx {
  result: ViewResult | null;
  /** 这一次取数的应答本身：换了一份就让没画出来的块再试一次，哪怕内容一样 */
  response: ViewResult | null;
  spanOf: Map<number, Span>; settings: BlockSettings;
  /** 画到第几块（不含）；后面的先占位，busy 时还有没画的 */
  drawnTo: number; busy: boolean;
  /** 会随取数和筛选变来变去的几项 */
  live: Pick<BenchViewProps, 'filterValue' | 'tableDisabled' | 'viewHref'> & { searchValues: SearchValues };
}
export interface BlockProps extends BlockCtxLive { block: Block; index: number; span: Span; settings: BlockSettings }
/** 只有对应的那类块才拿得到：筛选栏拿 filterValue、params、searchValues，表格拿 tableDisabled，记录卡拿 viewHref；empty 是空块要说的那句，只给空的块 */
interface BlockCtxLive extends Pick<BenchViewProps, 'filterValue' | 'tableDisabled' | 'viewHref'> { params?: Record<string, string>; searchValues?: SearchValues; empty?: string }

/** 表格块：数据和说法没变时，交给表格的参数也不换新的，几千行就不用重画 */
function TableView({ block: b, common, dense, bench, disabled, onEdited }: { block: Block; common: { data: Block['data'] | null; [k: string]: unknown }; dense?: boolean; bench?: string; disabled?: boolean; onEdited?: () => void }) {
  const data = useMemo(() => withLabelColumns(common.data, b.value_labels), [common.data, b.value_labels]);
  const statusText = useCallback((v: unknown, col: string) => valueLabel(b.value_labels, col, v), [b.value_labels]);
  const props = { ...common, dense, data, statusText, columns: Array.isArray(b.columns) ? b.columns as string[] : undefined, pageSize: typeof b.page_size === 'number' ? b.page_size : undefined };
  const context = asTableContext(b.table_context);
  return bench && context ? <NativeTable {...props} bench={bench} context={context} disabled={disabled} editable={b.editable} can_submit={b.can_submit} onEdited={onEdited} /> : <TableBlock {...props} />;
}

export function renderBenchBlock({ block: b, index: i, span, settings, filterValue, params, searchValues, empty, tableDisabled, viewHref }: BlockProps) {
  const { loading, onParams, onSubmit, onEdited, formDisabledReason, frame, dense, hideFilters, showReportOnly = false, tableBench } = settings;
  if (b.report_only === true && !showReportOnly) return null;

  const common = { frame, title: b.title, span, loading, error: b.error ?? null, data: b.data ?? null, empty };
  if (b.type === 'filter-bar') return hideFilters ? null : <FilterBar key={i} frame={frame} title={b.title} span={common.span} fields={(b.fields as FilterField[]) ?? []} value={filterValue ? filterBarValue((b.fields as FilterField[]) ?? [], filterValue) : params ?? {}} valueLabels={b.value_labels} searchValues={searchValues} onChange={onParams} />;
  if (b.type === 'form') return <FormBlock key={i} frame={frame} title={b.title} span={common.span} error={b.error ?? null} fields={(b.columns as FormField[]) ?? []} submitLabel={str(b.submit_label) || undefined} onSubmit={(v) => onSubmit(i, v)} disabledReason={formDisabledReason ?? (b.can_submit === false ? FORM_DENIED : undefined)} />;
  if (b.type === 'stat') return <StatBlock key={i} {...common} value={str(b.value)} unit={str(b.unit) || undefined} toneRules={b.tone_rules} />;
  if (b.type === 'progress') return <ProgressBlock key={i} {...common} value={str(b.value)} total={typeof b.total === 'number' ? b.total : str(b.total)} />;
  if (b.type === 'table') return <TableView key={i} block={b} common={common} dense={dense} bench={tableBench} disabled={tableDisabled} onEdited={onEdited} />;
  if (b.type === 'records') return <RecordsBlock key={i} {...common} dense={dense} empty={str(b.empty_text) || empty} linkTargets={b.link_targets} viewHref={viewHref} pageSize={typeof b.page_size === 'number' ? b.page_size : undefined}
    spec={{ title_col: str(b.title_col), badges: b.badges as string[] | undefined, fields: b.fields as string[] | undefined, details: b.details as string[] | undefined, date_col: str(b.date_col) || undefined, links: b.links as RecordsSpec['links'], value_labels: b.value_labels }} />;
  if (b.type === 'bar') return <BarBlock key={i} {...common} x={str(b.x)} y={(b.y as string | string[]) ?? []} series={str(b.series) || undefined} stacked={b.stacked === true} horizontal={b.horizontal === true} toneRules={b.tone_rules} valueLabels={b.value_labels} />;
  if (b.type === 'line') return <LineBlock key={i} {...common} x={str(b.x)} y={(b.y as string | string[]) ?? []} series={str(b.series) || undefined} area={b.area === true} />;
  if (b.type === 'pie') return <PieBlock key={i} {...common} label={str(b.label)} value={str(b.value)} donut={b.donut === true} />;
  if (b.type === 'dag') return <DagBlock key={i} {...common} spec={{ id_col: str(b.id_col), label_col: str(b.label_col), deps_col: str(b.deps_col), role_col: str(b.role_col), status_col: str(b.status_col) || undefined,
    done_values: Array.isArray(b.done_values) ? b.done_values as string[] : undefined, progress_col: str(b.progress_col) || undefined, source_col: str(b.source_col) || undefined, group_col: str(b.group_col) || undefined,
    detail_cols: Array.isArray(b.detail_cols) ? b.detail_cols as string[] : undefined, direction: b.direction === 'TB' ? 'TB' : 'LR' }} graphMeta={b.graph_meta as DagBlockProps['graphMeta']} valueLabels={b.value_labels} />;
  if (b.type === 'flow') return <DagBlock key={i} kind="flow" {...common} spec={{ id_col: str(b.id_col), label_col: str(b.label_col), deps_col: str(b.deps_col), role_col: str(b.role_col), status_col: str(b.status_col) || undefined,
    done_values: Array.isArray(b.done_values) ? b.done_values as string[] : undefined, progress_col: str(b.progress_col) || undefined, source_col: str(b.source_col) || undefined, group_col: str(b.group_col) || undefined,
    detail_cols: Array.isArray(b.detail_cols) ? b.detail_cols as string[] : undefined, direction: b.direction === 'TB' ? 'TB' : 'LR', shape_col: str(b.shape_col) || undefined }} graphMeta={b.graph_meta as DagBlockProps['graphMeta']} valueLabels={b.value_labels} />;
  if (b.type === 'gantt') return <GanttBlock key={i} {...common} spec={{ id_col: str(b.id_col), label_col: str(b.label_col), start_col: str(b.start_col), end_col: str(b.end_col), deps_col: str(b.deps_col) || undefined, role_col: str(b.role_col) || undefined,
    status_col: str(b.status_col) || undefined, done_values: Array.isArray(b.done_values) ? b.done_values as string[] : undefined, progress_col: str(b.progress_col) || undefined, group_col: str(b.group_col) || undefined,
    detail_cols: Array.isArray(b.detail_cols) ? b.detail_cols as string[] : undefined }} graphMeta={b.graph_meta as GanttBlockProps['graphMeta']} />;
  // 不认识的组件类型：说一句，不画空白
  return <BlockFrame key={i} frame={frame} title={b.title} span={common.span} kind="unknown" skipEmpty><div className="wm-bb-truncated" data-testid="block-unknown">这个组件（{String(b.type).slice(0, 32)}）要新版页面才能显示，刷新页面或稍后再试。</div></BlockFrame>;
}
