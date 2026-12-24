/** Register view blocks without adding catalog schemas to the browser bundle. */
import { Component, createContext, memo, useContext, type ReactNode } from 'react';
import type { ComponentRegistry, ComponentRenderProps } from '@json-render/react';
import { DashGrid } from '../../components/Dash';
import { BlockFrame, BlockReportOnlyContext } from '../Frame';
import { emptyText, isEmptyData, snapSpan } from '../blocks-view';
import { heightOf } from '../draw-steps';
import { pickedRows } from '../page-rows';
import { BlockPlaceContext } from '../use-page';
import type { ViewResult } from '../BenchView';
import { BLOCK_TYPE_LIST } from './block-types.ts';
import { renderBenchBlock, type BlockCtx, type BlockProps } from './render-block';
import { BlockAnchorContext } from '../../components/PageToc';
import { blockAnchor } from '../../page-toc-view';

export const BenchBlockContext = createContext<BlockCtx | null>(null);
/** 这一块在哪：台、视图、第几块。不知道是哪个台就给空的 */
export const blockPlace = (bench: string | undefined, view: string, index: number): string => (bench ? `${bench}/${view}/${index}` : '');
function BenchGrid({ children }: { children?: ReactNode }) { return <DashGrid top busy={useContext(BenchBlockContext)?.busy}>{children}</DashGrid>; }

/** 一个块。它自己的数据、说法和页面设置都没变就不重画：点刷新、切回标签页、别人改了别的数据集，都不该让几千行的表格重画一遍 */
const BlockBody = memo(function BlockBody(p: BlockProps) { return renderBenchBlock(p); });

type BoundaryState = { response: ViewResult | null; failed: boolean };
const renderError = { code: 'block_render_failed' };

// Retry a failed block on a new response without remounting healthy blocks on refresh.
class BlockBoundary extends Component<BlockProps & { response: ViewResult | null }, BoundaryState> {
  state: BoundaryState = { response: this.props.response, failed: false };

  static getDerivedStateFromProps({ response }: { response: ViewResult | null }, state: BoundaryState): BoundaryState | null {
    return response === state.response ? null : { response, failed: false };
  }

  static getDerivedStateFromError() { return { failed: true }; }

  render() {
    const { response: _response, ...body } = this.props;
    if (!this.state.failed) return <BlockBody {...body} />;
    const { block, span, settings } = body;
    return <BlockFrame
      kind="render-error"
      frame={settings.frame}
      title={typeof block.title === 'string' ? block.title : undefined}
      span={span}
      error={renderError}
      errorMessage={() => '这一块暂时无法显示。刷新数据后会重新尝试。'}
    />;
  }
}

function BenchBlockElement({ element }: ComponentRenderProps<{ index?: number }>) {
  const context = useContext(BenchBlockContext);
  const { index } = element.props;
  if (!context || typeof index !== 'number') return null;
  const block = context.result?.blocks[index];
  if (!block) return null;
  const { settings, live } = context, span = context.spanOf.get(index) ?? snapSpan(block.span, block.type);
  // #1099 块锚点：单独成页（带外框）时每块有 b<序号> 锚点；拼进驾驶舱面板的不给（一页里会有好几份同样的序号）
  const anchor = settings.frame === 'none' ? null : blockAnchor(index), place = blockPlace(settings.imageBench, context.result?.view.key ?? '', index);
  return (
    <BlockAnchorContext.Provider value={anchor}><BlockPlaceContext.Provider value={place}>
      <BlockReportOnlyContext.Provider value={block.report_only === true}>
        {index < context.drawnTo
          // 筛选值、能不能点、下钻地址会随页面状态变，只给用得着它的那类块，别的块不跟着重画
          ? <BlockBoundary block={block} index={index} span={span} settings={settings} response={context.response}
            filterValue={block.type === 'filter-bar' ? live.filterValue : undefined} params={block.type === 'filter-bar' ? context.result?.params : undefined}
            searchValues={block.type === 'filter-bar' ? live.searchValues : undefined}
            empty={isEmptyData(block.data) ? emptyText(block.query, context.result?.params) : undefined}
            tableDisabled={block.type === 'table' && live.tableDisabled === true}
            viewHref={block.type === 'records' ? live.viewHref : undefined} />
          : <BlockFrame kind={block.type} title={typeof block.title === 'string' ? block.title : undefined} span={span} frame={settings.frame} loading minHeight={heightOf(block, settings.dense, pickedRows(place))} />}
      </BlockReportOnlyContext.Provider>
    </BlockPlaceContext.Provider></BlockAnchorContext.Provider>
  );
}
export const benchRegistry: ComponentRegistry = {
  BenchGrid: BenchGrid as ComponentRegistry[string],
  UnknownBlock: BenchBlockElement as ComponentRegistry[string],
  ...Object.fromEntries(BLOCK_TYPE_LIST.map((t) => [t, BenchBlockElement as ComponentRegistry[string]])),
};
