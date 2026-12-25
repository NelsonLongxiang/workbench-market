/**
 * 数据视图组件的外框和四种状态。每个块都包这一层，驾驶舱不用再包：
 * 标题在左，右上角是调用方给的操作和「数据截至 HH:mm」；读取中、出错、空、数据不全各有固定的样子。
 * 空的只占一行：一句话写在标题旁边，不画图、不留白（一页里常有好几块是空的，各占两百像素要多翻两屏）。
 * 外框的类名沿用现有看板的（.wm-dash-card、.wm-span-N），放进一行 12 栏的 DashGrid 里，宽度只取 3 / 4 / 6 / 12，一行没占满就撑满。
 */
import { CopyAnchorButton, useBlockAnchor } from '../components/PageToc';
import { createContext, useContext, type KeyboardEvent, type ReactNode } from 'react';
import { Alert, Empty, Skeleton, Tag } from 'antd';
import dayjs from 'dayjs';
import { errorText, isEmptyData, type BlockData, type BlockError } from './blocks-view';

/** #1237 仅供报告取数的块在管理视图展示时带「仅供取数」标记 */
export const BlockReportOnlyContext = createContext(false);
export const useBlockReportOnly = () => useContext(BlockReportOnlyContext);

export type BlockSpan = 3 | 4 | 6 | 12;
export interface BlockFrameProps {
  title?: ReactNode;
  span?: BlockSpan;
  /** 右上角的操作（「查看全部」这类） */
  extra?: ReactNode;
  /** 数据是什么时候的；超过 staleAfterMs 就在块头显示「数据截至 HH:mm」 */
  asOf?: number | null;
  staleAfterMs?: number;
  loading?: boolean;
  /** 还没画出来的块先占多高（像素），画出来以后不给（draw-steps.ts 的 heightOf） */
  minHeight?: number;
  error?: BlockError | null;
  /** 出错时说什么；不给用缺省的说法（blocks-view.ts 的 errorText） */
  errorMessage?: (e: BlockError) => string;
  /** 空的时候说什么：说清为什么空、下一步能做什么。不给就只说还没有数据 */
  empty?: string;
  data?: BlockData | null;
  /** 外框：card（缺省，单独成页时用）带白底细边框；none 没有外框，拼进驾驶舱的面板里用——统计卡和进度是浅底圆角的一块，图表和表格是裸内容 */
  frame?: 'card' | 'none';
}

export function BlockFrame({ title, span = 6, extra, asOf, staleAfterMs, loading, minHeight, error, errorMessage, empty, data, frame = 'card', kind, skipEmpty, smallTitle, onClick, label, children }: BlockFrameProps & {
  /** skipEmpty：这个块没有「空」这一说（筛选栏、表单）。smallTitle：标题画成数字上面那行小标签（统计卡、进度），四种状态下都在 */
  kind: string; skipEmpty?: boolean; smallTitle?: boolean; onClick?: () => void; label?: string; children?: ReactNode;
}) {
  const stale = asOf != null && staleAfterMs != null && Date.now() - asOf > staleAfterMs;
  // #1099 块锚点：有锚点的块带 id；有标题行的放「复制本块链接」
  const anchor = useBlockAnchor();
  const reportOnly = useBlockReportOnly();
  const copy = anchor && title && !smallTitle ? <CopyAnchorButton anchor={anchor} /> : null;
  const reportBadge = reportOnly ? <Tag data-testid="block-report-only">仅供取数</Tag> : null;
  const head = (title && !smallTitle) || extra || stale || reportOnly;
  const onKey = (e: KeyboardEvent) => { if (onClick && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick(); } };
  const state = loading ? 'loading' : error ? 'error' : !skipEmpty && isEmptyData(data) ? 'empty' : 'ready';
  return (
    <section
      className={`${frame === 'none' ? 'wm-bb-bare' : 'wm-dash-card'} wm-bb wm-bb-${kind} wm-span-${span}${onClick ? ' wm-dash-clickable' : ''}`}
      data-span={span} data-bb={kind} data-bb-state={state} data-bb-frame={frame} style={minHeight ? { minHeight } : undefined}
      {...(reportOnly ? { 'data-report-only': 'true' } : {})}
      {...(anchor ? { id: anchor, 'data-anchor': anchor } : {})}
      {...(onClick ? { role: 'button', tabIndex: 0, 'aria-label': label, onClick, onKeyDown: onKey } : {})}
    >
      {head ? (
        <header className="wm-dash-card-head">
          <h3 className="wm-dash-card-title">{smallTitle ? null : title}{copy}</h3>
          <div className="wm-dash-card-extra">
            {reportBadge}
            {stale && <span className="wm-dash-stale">数据截至 {dayjs(asOf).format('HH:mm')}</span>}
            {extra}
          </div>
        </header>
      ) : null}
      <div className="wm-dash-card-body wm-bb-body">
        {smallTitle && title ? <span className="wm-stat-label">{title}</span> : null}
        {state === 'loading' ? <Skeleton active={!minHeight} paragraph={{ rows: 2 }} title={false} />
          : state === 'error' ? <Alert type="warning" showIcon message={(errorMessage ?? errorText)(error as BlockError)} />
            : state === 'empty' ? <Empty image={<></>} styles={{ image: { display: 'none' } }} description={empty ?? '还没有数据'} />
              : children}
        {state === 'ready' && data?.truncated ? <div className="wm-bb-truncated">数据不止这些，这里只显示了前 {data.rows.length} 行。把筛选范围缩小一点能看全。</div> : null}
      </div>
      {state === 'loading' && minHeight ? <p className="wm-bb-wait">这一块还在加载，稍等一下</p> : null}
    </section>
  );
}
