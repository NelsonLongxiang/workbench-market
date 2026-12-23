/**
 * 表格：列按数据的列定义来，格子按列的画法画——数字右对齐、时间显示相对时间、人和席位照 people.ts 的规则、状态用标签。
 * 状态列排最左（列表的规矩）；整行可以点（onRowClick）。
 */
import { memo, type ReactNode } from 'react';
import { Table, Tag } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import RelTime from '../components/RelTime';
import { seatLabel, who } from '../people';
import { BlockFrame, type BlockFrameProps } from './Frame';
import { BenchImage } from './BenchImage';
import { useTick } from './use-tick';
import { cellKind, cellText, mainColumns, nowrapWidth, tableHead, type BlockColumn } from './blocks-view';

type Row = Record<string, unknown>;
export interface TableBlockProps extends BlockFrameProps {
  /** 显示哪些列、按什么次序；不给就是数据里的全部列 */
  columns?: string[];
  pageSize?: number;
  onRowClick?: (row: Row) => void;
  /** 每行的操作：内容由调用方给，这里把它放在最右一列并固定。直接露出的不超过 2 个，多的由调用方收进「更多」（components/RowActions.tsx） */
  rowActions?: (row: Row) => ReactNode;
  /** 紧凑：行高照原型明细表的密度。拼进面板里用；单独成页不给 */
  dense?: boolean;
  /** 状态列的值怎么说、用什么颜色；没给的值原样显示成灰标签。不要把服务端的状态代号直接给人看 */
  statusText?: (value: unknown, column: string) => { text: string; tone?: 'success' | 'warning' | 'danger' | 'default' } | null;
  /** #1285 行内编辑：这一格由调用方来画（可编辑格的进入、编辑中、保存中、刚保存）。
   *  返回 undefined 就照原来的画法。不给这个钩子时整张表和以前完全一样 */
  renderCell?: (value: unknown, row: Row, column: BlockColumn) => ReactNode | undefined;
  /** 哪些列的表头带「可修改」的铅笔提示；给了才画，没给不画 */
  editableHead?: (column: BlockColumn) => boolean;
}

const TONE: Record<string, string> = { success: 'success', warning: 'warning', danger: 'error', default: 'default' };

export function TableBlock({ columns, pageSize, onRowClick, rowActions, statusText, renderCell, editableHead, dense, span = 12, ...frame }: TableBlockProps) {
  return (
    <BlockFrame {...frame} span={span} kind="table">
      <TableGrid data={frame.data} columns={columns} pageSize={pageSize} onRowClick={onRowClick} rowActions={rowActions} statusText={statusText} renderCell={renderCell} editableHead={editableHead} dense={dense} />
    </BlockFrame>
  );
}

type GridProps = Pick<TableBlockProps, 'data' | 'columns' | 'pageSize' | 'onRowClick' | 'rowActions' | 'statusText' | 'renderCell' | 'editableHead' | 'dense'>;
/** 表格本体。参数都没换就不重画：几千格重画一遍要几百毫秒，标题栏上的按钮、提示变了不该带着它 */
const TableGrid = memo(function TableGrid({ data, columns, pageSize = 10, onRowClick, rowActions, statusText, renderCell, editableHead, dense }: GridProps) {
  const defs = data?.columns ?? [];
  useTick(60_000, defs.some((c) => cellKind(c) === 'time'));
  // #1095 只在行详情里显示的列不进主表
  const picked = mainColumns(columns ? columns.map((n) => defs.find((c) => c.name === n)).filter((c): c is BlockColumn => !!c) : defs);
  // 状态列排最左
  const ordered = [...picked.filter((c) => cellKind(c) === 'status'), ...picked.filter((c) => cellKind(c) !== 'status')];
  const rows = data?.rows ?? [];
  let fixedSum = 0, flexCount = 0;
  const cols: ColumnsType<Row> = ordered.map((c, i) => {
    const kind = cellKind(c);
    // 表头只用说明名；没配的写「第 N 列」（按页面上的次序），不拿列名（键名）兜底——表头和悬停都不露键名
    const head = tableHead(c, i);
    // #1285 行内编辑：声明了可编辑的列，表头后面加个铅笔并说明「双击可以改」；整表只读时调用方不给这个判断，就不画
    const headWithPencil = editableHead?.(c) ? <span className="wm-bb-editable" title="双击单元格可修改">{head}<EditOutlined aria-hidden /></span> : head;
    // 短值列（数字、日期、时间、是否、状态）不折行：按这一页最长的值给列宽；文本列分剩下的宽度、超长省略
    const shownText = (v: unknown) => (kind === 'status' ? (statusText?.(v, c.name)?.text ?? String(v ?? '')) : cellText(v, kind, c));
    const width = nowrapWidth(kind, head, rows.map((r) => shownText(r[c.name])));
    if (width) fixedSum += width; else flexCount++;
    return {
      title: headWithPencil,
      dataIndex: c.name, key: c.name, align: kind === 'number' ? 'right' : 'left', ellipsis: kind === 'text',
      width, className: [kind === 'number' ? 'wm-num' : '', width ? 'wm-bb-nowrap' : ''].filter(Boolean).join(' ') || undefined,
      render: (v: unknown, row: Row) => {
        // 行内编辑：可编辑的格由调用方画；它说不管（undefined）就照原来的画法
        const own = renderCell?.(v, row, c);
        if (own !== undefined) return own;
        if (kind === 'image') return <BenchImage value={v} size="cell" />;
        if (kind === 'time') return <RelTime value={typeof v === 'string' ? v : null} />;
        if (kind === 'person') return who(v) || '-';
        if (kind === 'seat') return seatLabel(who(v)) || '-';
        if (kind === 'status') {
          if (v === null || v === undefined || v === '') return '-';
          const s = statusText?.(v, c.name);
          // 没配说法的取值：灰色的原文，比标签弱一档，一眼看得出「这个还没配说法」
          if (!s) return <span className="wm-bb-raw" title="这个取值还没有配说法">{String(v)}</span>;
          return <Tag color={TONE[s.tone ?? 'default']}>{s.text}</Tag>;
        }
        return cellText(v, kind, c);
      },
    };
  });
  // 操作列排最右、固定；点操作不算点这一行
  if (rowActions) cols.push({ title: '操作', key: '__actions', align: 'right', fixed: 'right', width: 1, className: 'wm-bb-actions', render: (_: unknown, row) => <span onClick={(e) => e.stopPropagation()}>{rowActions(row)}</span> });
  // 行没有天然的键：按它在这一页数据里的位置来
  const keyOf = new Map(rows.map((r, i) => [r, String(i)]));
  return (
    <Table<Row>
      size={dense ? 'small' : 'middle'} className={dense ? 'wm-bb-dense' : undefined} scroll={rowActions ? { x: 'max-content' } : fixedSum ? { x: fixedSum + flexCount * 160 } : undefined} columns={cols} dataSource={rows} rowKey={(r) => keyOf.get(r) ?? ''}
      pagination={rows.length > pageSize ? { pageSize, size: 'small', showSizeChanger: false, hideOnSinglePage: true } : false}
      onRow={onRowClick ? (row) => ({ onClick: () => onRowClick(row), className: 'wm-bb-row-click' }) : undefined}
    />
  );
});
