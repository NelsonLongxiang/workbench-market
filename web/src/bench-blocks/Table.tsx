/**
 * 表格：列按数据的列定义来，格子按列的画法画——数字右对齐、时间显示相对时间、人和席位照 people.ts 的规则、状态用标签。
 * 状态列排最左（列表的规矩）；整行可以点（onRowClick）。
 * 点表头按那一列排：再点反过来，第三下回到视图给的次序；find 是要在表里找的字，只留对得上的行。
 * 排和找都只管手上这些行，数据没显示全时在第一行上面说明。
 */
import { createContext, memo, useContext, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { Table, Tag, type GetRef } from 'antd';
import { EditOutlined } from '@ant-design/icons';
import type { ColumnsType } from 'antd/es/table';
import RelTime, { parseServerTime } from '../components/RelTime';
import { seatLabel, who } from '../people';
import { BlockFrame, type BlockFrameProps } from './Frame';
import { BenchImage } from './BenchImage';
import { usePager } from './use-page';
import { useTick } from './use-tick';
import { bigFirst, cellKind, cellText, findText, findWords, hasWords, mainColumns, nowrapWidth, sortHint, sortKey, sortRows, statusKey, tableHead, tableNote, type BlockColumn, type SortKey } from './blocks-view';

type Row = Record<string, unknown>;
export interface TableBlockProps extends BlockFrameProps {
  /** 显示哪些列、按什么次序；不给就是数据里的全部列 */
  columns?: string[];
  /** 视图里写的每页几行；真画几行见 page-rows.ts */
  pageSize?: number;
  onRowClick?: (row: Row) => void;
  /** 每行的操作：内容由调用方给，这里把它放在最右一列并固定。直接露出的不超过 2 个，多的由调用方收进「更多」（components/RowActions.tsx） */
  rowActions?: (row: Row) => ReactNode;
  /** 紧凑：行高照原型明细表的密度。拼进面板里用；单独成页不给 */
  dense?: boolean;
  /** 状态列的值怎么说、用什么颜色；没给的值原样显示成灰标签。不要把服务端的状态代号直接给人看 */
  statusText?: (value: unknown, column: string) => { text: string; tone?: 'success' | 'warning' | 'danger' | 'default' } | null;
  /** #1285 在表格里直接改（EditableCell.tsx）。不给就和以前完全一样 */
  edit?: TableEdit;
  /** 在表里找的字，见 blocks-view.ts 的 findWords */
  find?: string;
}
export interface TableEdit {
  /** 哪些列能改：表头带铅笔提示 */
  cols: { has: (column: string) => boolean };
  /** 行按主键认：前面插进一行，正在改的那一格不会跑到别的行上。给不出的行改不了 */
  rowKey: (row: Row) => string | null;
  /** 能改的格上的属性（点一下、键盘、读屏）；shown 是格子里现在的字 */
  cell: (row: Row, column: BlockColumn, shown: string) => (HTMLAttributes<HTMLElement> & { 'data-col': string }) | undefined;
  /** 包住原来的画法 draw：轮到这一格时换成输入框。shown 把一个值写成格子里的字，下拉里的说法照它来 */
  wrap: (row: Row, column: BlockColumn, draw: (value: unknown) => ReactNode, shown: (value: unknown) => string) => ReactNode;
}

const TONE: Record<string, string> = { success: 'success', warning: 'warning', danger: 'error', default: 'default' };

export function TableBlock({ columns, pageSize, onRowClick, rowActions, statusText, edit, dense, find, span = 12, ...frame }: TableBlockProps) {
  return (
    <BlockFrame {...frame} span={span} kind="table">
      <TableGrid data={frame.data} columns={columns} pageSize={pageSize} onRowClick={onRowClick} rowActions={rowActions} statusText={statusText} edit={edit} dense={dense} find={find} />
    </BlockFrame>
  );
}

type GridProps = Pick<TableBlockProps, 'data' | 'columns' | 'pageSize' | 'onRowClick' | 'rowActions' | 'statusText' | 'edit' | 'dense' | 'find'>;
/** 表头：能排的是一个按钮（键盘走得到），整个表头格都点得中；箭头和 aria-sort 说明现在怎么排 */
const SortHead = ({ name, hint }: { name: string; hint: string }) => (
  <button type="button" className="wm-bb-sort" title={`${name}（${hint}）`}><span className="wm-bb-sort-name">{name}</span><i className="wm-bb-sort-mark" aria-hidden /></button>
);
/** 找到几行、数据没显示全的说明，夹在表头和第一行之间：表头不挪，接着点还点得中 */
const TableNote = createContext<ReactNode>(null);
const TableBody = ({ children, ...rest }: HTMLAttributes<HTMLTableSectionElement>) => <tbody {...rest}>{useContext(TableNote)}{children}</tbody>;
const PARTS = { body: { wrapper: TableBody } };
const NO_ROWS: Row[] = [];
/** 表格本体。参数都没换就不重画：几千格重画一遍要几百毫秒，标题栏上的按钮、提示变了不该带着它 */
const TableGrid = memo(function TableGrid({ data, columns, pageSize, onRowClick, rowActions, statusText, edit, dense, find = '' }: GridProps) {
  const rows = data?.rows ?? NO_ROWS, box = useRef<GetRef<typeof Table>>(null);
  const [sort, setSort] = useState<{ col: string; desc: boolean } | null>(null);
  const { key: asked, setPage, pager } = usePager({ total: rows.length, asked: pageSize, more: find, at: () => box.current?.nativeElement });
  const sortBy = (next: typeof sort) => { setSort(next); setPage(1); };
  // 能改的表：改完一格，那一行先留在原处（和要找的字对不上了也留着），一行行、一页页往下改的人不丢位置，也不会跳过没看到的行；再点表头、换筛选、换要找的字时才按新值来
  const [held, kept] = useMemo(() => [new Map<string, SortKey>(), new Set<string>()], [sort, asked]); // eslint-disable-line react-hooks/exhaustive-deps
  const defs = data?.columns ?? [];
  useTick(60_000, defs.some((c) => cellKind(c) === 'time'));
  // #1095 只在行详情里显示的列不进主表
  const picked = mainColumns(columns ? columns.map((n) => defs.find((c) => c.name === n)).filter((c): c is BlockColumn => !!c) : defs);
  // 状态列排最左
  const ordered = [...picked.filter((c) => cellKind(c) === 'status'), ...picked.filter((c) => cellKind(c) !== 'status')];
  // 格子里的字（时间、人、席位由组件自己画，见 seen）
  const shownText = (c: BlockColumn, v: unknown) => (cellKind(c) === 'status' ? (statusText?.(v, c.name)?.text ?? String(v ?? '')) : cellText(v, cellKind(c), c));
  // 在表里找：照页面上看得见的字找。带格式的数再认原来的写法（1234.5 找得到 1,234.50），时间认悬停看到的那个时刻
  const words = findWords(find), textOf = useMemo(() => new WeakMap<Row, string>(), [data?.columns, columns, statusText]);
  const seen = (c: BlockColumn, v: unknown): string => {
    const kind = cellKind(c);
    if (kind === 'image' || v === null || v === undefined || v === '') return '';
    if (kind === 'person') return who(v);
    if (kind === 'seat') return seatLabel(who(v));
    if (kind === 'time') { const t = parseServerTime(String(v)); return t.isValid() ? t.format('YYYY-MM-DD HH:mm:ss') : String(v); }
    return kind === 'number' ? `${shownText(c, v)} ${v}` : shownText(c, v);
  };
  const found = useMemo(() => (!words.length ? rows : rows.filter((r) => {
    const id = edit?.rowKey(r) ?? null;
    if (id !== null && kept.has(id)) return true;
    let text = textOf.get(r);
    if (text === undefined) textOf.set(r, text = findText(ordered.map((c) => seen(c, r[c.name]))));
    const hit = hasWords(text, words);
    if (hit && id !== null) kept.add(id);
    return hit;
  })), [rows, find, kept, textOf]); // eslint-disable-line react-hooks/exhaustive-deps
  const keyOf = (c: BlockColumn, row: Row): SortKey => {
    const v = row[c.name], kind = cellKind(c);
    return kind === 'status' ? statusKey(v, statusText?.(v, c.name)) : sortKey(kind === 'person' ? who(v) : kind === 'seat' ? seatLabel(who(v)) : v);
  };
  const by = sort && rows.length > 1 ? ordered.find((c) => c.name === sort.col) : undefined;
  const shownRows = useMemo(() => (!by || !sort ? found : sortRows(found, (r) => {
    const id = edit?.rowKey(r) ?? null, k = id === null ? undefined : held.get(id);
    if (k !== undefined) return k;
    const now = keyOf(by, r);
    if (id !== null) held.set(id, now);
    return now;
  }, sort.desc)), [found, by, sort, held, statusText]); // eslint-disable-line react-hooks/exhaustive-deps
  let fixedSum = 0, flexCount = 0;
  const cols: ColumnsType<Row> = ordered.map((c, i) => {
    const kind = cellKind(c);
    // 表头只用说明名；没配的写「第 N 列」（按页面上的次序），不拿列名（键名）兜底——表头和悬停都不露键名
    const head = tableHead(c, i);
    // #1285 行内编辑：能改的列，表头后面加个铅笔，格子下面有一条虚线；整表只读时调用方不给 edit，就不画
    const editing = edit?.cols.has(c.name) ? edit : undefined;
    // 点表头排序：图片没有先后，只有一行也不用排
    const first = kind !== 'image' && rows.length > 1 ? bigFirst(kind, rows.map((r) => r[c.name])) : null;
    const now = by === c && sort ? sort.desc : null;
    const name = first === null ? head : <SortHead name={head} hint={sortHint(kind, first, now)} />;
    const turn = () => sortBy(now === null ? { col: c.name, desc: first === true } : now === first ? { col: c.name, desc: !first } : null);
    const headWithPencil = editing ? <span className="wm-bb-editable" title="这一列点一下格子就能改">{name}<EditOutlined aria-hidden /></span> : name;
    // 短值列（数字、日期、时间、是否、状态）不折行：按这一页最长的值给列宽；文本列分剩下的宽度、超长省略
    const shown = (v: unknown) => shownText(c, v);
    const width = nowrapWidth(kind, head, rows.map((r) => shown(r[c.name])));
    if (width) fixedSum += width; else flexCount++;
    const draw = (v: unknown): ReactNode => {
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
    };
    return {
      title: headWithPencil,
      dataIndex: c.name, key: c.name, align: kind === 'number' ? 'right' : 'left', ellipsis: kind === 'text',
      width, className: [kind === 'number' ? 'wm-num' : '', width ? 'wm-bb-nowrap' : ''].filter(Boolean).join(' ') || undefined,
      onHeaderCell: first === null ? undefined : () => ({ onClick: turn, 'aria-sort': now === null ? undefined : now ? 'descending' : 'ascending', className: 'wm-bb-sortable' }),
      // 套了一层以后组件库认不出格里的字，截断了的全文由这里给 title
      onCell: editing ? (row: Row) => { const text = shown(row[c.name]); return { title: kind === 'text' ? text : undefined, ...editing.cell(row, c, text) }; } : undefined,
      render: (v: unknown, row: Row) => (editing ? editing.wrap(row, c, draw, shown) : draw(v)),
    };
  });
  // 操作列排最右、固定；点操作不算点这一行
  if (rowActions) cols.push({ title: '操作', key: '__actions', align: 'right', fixed: 'right', width: 1, className: 'wm-bb-actions', render: (_: unknown, row) => <span onClick={(e) => e.stopPropagation()}>{rowActions(row)}</span> });
  // 行没有天然的键：按它在这一页数据里的位置来；能改的表按主键
  const place = new Map(rows.map((r, i) => [r, String(i)]));
  const note = tableNote({ found: words.length ? found.length : null, sorted: !!by, rows: rows.length, truncated: data?.truncated === true });
  const said = <span role="status" className="wm-bb-truncated">{note}</span>;
  return <TableNote.Provider value={note && found.length ? <tr className="wm-bb-note"><td colSpan={cols.length}>{said}</td></tr> : null}>
    <Table<Row> ref={box} components={PARTS} locale={words.length ? { emptyText: said } : undefined}
      size={dense ? 'small' : 'middle'} className={dense ? 'wm-bb-dense' : undefined} scroll={rowActions ? { x: 'max-content' } : fixedSum ? { x: fixedSum + flexCount * 160 } : undefined} columns={cols} dataSource={shownRows} rowKey={(r) => edit?.rowKey(r) ?? place.get(r) ?? ''}
      pagination={pager && { ...pager, showTotal: words.length || data?.truncated ? undefined : (n) => `共 ${n} 行` }}
      onRow={onRowClick ? (row) => ({ onClick: () => onRowClick(row), className: 'wm-bb-row-click' }) : undefined}
    />
  </TableNote.Provider>;
});
