/**
 * #1285 在表格里直接改一格（界面席 2026-12-06 的交互规范）。
 *
 * 开始改：点一下（拖着选字、点格里的链接不算）；用键盘的，选中以后按 Enter 或 F2，数字列选中后直接打字，方向键在能改的格之间走。
 * 存：按 Enter（多行的按 Ctrl／⌘＋Enter）或点别处；Tab 存完接着改下一格，Shift＋Tab 往回；下拉、日期选中就存。
 * 不存：Esc；没改过；填得不合要求（留在输入框里，旁边说原因）。
 * 输入框一关就先显示新值，后台去存：存上绿一下；没存上退回原来的值、旁边说原因，断网的给一个「再试一次」。
 * 页面的自动刷新照常走，不打断正在打的字：行按主键认；开始改时的值存的时候一起带上，别人刚改过就不覆盖。
 *
 * 文字列不接「选中后直接打字」：拼音输入法的第一个字母会原样漏进格子。
 * 能不能改按取数应答判（bench-cell-edit.ts），真正的校验与授权在服务端。
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type MutableRefObject, type ReactNode } from 'react';
import { App, Button, DatePicker, Input, Popover, Select, type InputRef } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import dayjs, { type Dayjs } from 'dayjs';
import { updateBenchTableCell } from '../api';
import { cellKey, cellSaveFailure, draftText, editableColumn, editableNames, numberScale, precheckValue, readDraft, rowId, rowsById, sameValue, tableEditable, tableGoesReadOnly, type EditableColumn } from '../bench-cell-edit';
import type { TableContext } from '../bench-table-view';
import { DAY, TIME } from '../date-pick';
import type { BlockColumn, BlockData } from './blocks-view';
import type { TableEdit } from './Table';

type Row = Record<string, unknown>;
/** 输入框关掉以后焦点去哪：留在这一格、不管（人点了别处）、接着改下一格、上一格 */
type Where = 'here' | 'away' | 1 | -1;
/** 正在改的那一格。was 是开始改时的值，存的时候带上：和库里现在的对不上，就是别人刚改过 */
type Open = { row: string; col: string; was: unknown; seed?: string };
/** 改过的格。带 value 的先显示它，等新数据取回来 */
type Mark = { state: 'saving' | 'saved' | 'failed'; value?: unknown; note?: string; again?: () => void };
interface Editing {
  open: Open | null;
  marks: ReadonlyMap<string, Mark>;
  /** 开着的输入框怎么收尾，由输入框填 */
  finish: MutableRefObject<() => void>;
  leave: (td: HTMLElement, to: Where, next?: { value: unknown }) => void;
  /** 输入框还开着就没了：这一行被删了、挤到下一页去了。typed：人已经填了东西 */
  lost: (typed: boolean) => void;
  forget: (id: string) => void;
}

const NO_MARKS: ReadonlyMap<string, Mark> = new Map();
const NO_COLUMNS: BlockColumn[] = [];
const YES_NO = [{ value: 'true', label: '是' }, { value: 'false', label: '否' }];
const CellEditing = createContext<Editing>({ open: null, marks: NO_MARKS, finish: { current: () => {} }, leave: () => {}, lost: () => {}, forget: () => {} });
export const CellEditProvider = CellEditing.Provider;

const idOf = (row: string, col: string) => `${row}\n${col}`;
const pinned = (m: Mark | undefined): m is Mark & { value: unknown } => !!m && Object.hasOwn(m, 'value');
const isNumber = (c: EditableColumn) => c.values === undefined && (c.type === 'integer' || c.type === 'decimal');
/** 这张表里能改的格，按从左到右、从上到下 */
const editCells = (td: HTMLElement) => [...(td.closest('table')?.querySelectorAll<HTMLElement>('td[data-col]') ?? [])];
/** 点的是不是这一格本身：格里的链接、开着的输入框，还有说明、下拉这些画在页面别处、事件却冒到格子上的，都不是；从 from 按下、拖着选了字的也不是 */
const picksCell = (e: MouseEvent<HTMLElement>, from: { x: number; y: number }) => {
  const at = e.target as Element, dragged = Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4 && !!window.getSelection()?.toString();
  return e.currentTarget.contains(at) && !at.closest('.wm-bb-cell-box, .wm-bb-cell-tall, a, button') && !dragged;
};
/** 方向键：同一行左右、同一列上下，只在能改的格之间走 */
function neighbour(td: HTMLElement, key: string): HTMLElement | undefined {
  const by = key === 'ArrowRight' || key === 'ArrowDown' ? 1 : key === 'ArrowLeft' || key === 'ArrowUp' ? -1 : 0;
  if (!by) return undefined;
  const sideways = key === 'ArrowLeft' || key === 'ArrowRight';
  const line = editCells(td).filter((x) => (sideways ? x.parentElement === td.parentElement : x.dataset.col === td.dataset.col));
  return line[line.indexOf(td) + by];
}
/** 窄窗口里操作列钉在右边，会盖住靠右的格：轮到的那一格滚到看得见的地方（让出多宽写在样式的 scroll-padding 里） */
const reveal = (e: Element | null) => e?.scrollIntoView({ block: 'nearest', inline: 'nearest' });

export interface CellEditOptions {
  bench: string; context: TableContext; data: BlockData | null | undefined;
  editable: unknown; can_submit: unknown;
  /** 正在取数：先不让开始改；表格本体不因它重画 */
  disabled?: boolean;
  /** 存上了，或者发现数据已经变了：页面去取一次新的 */
  onEdited?: () => void;
}

/** 一张表的行内编辑。edit 交给表格画格子，editing 交给 CellEditProvider，said 是读屏要报的话 */
export function useCellEdit(given: CellEditOptions): { edit?: TableEdit; editing: Editing; said: string } {
  const { data, editable, can_submit } = given;
  const { message } = App.useApp();
  const [open, setOpen] = useState<Open | null>(null);
  const [marks, setMarks] = useState(NO_MARKS);
  const [locked, setLocked] = useState(false);
  const [said, setSaid] = useState('');
  const columns: EditableColumn[] = data?.columns ?? NO_COLUMNS;
  const rows = useMemo(() => rowsById(columns, data?.rows ?? []), [columns, data?.rows]);
  const may = !locked && tableEditable({ editable, can_submit, columns });

  const live = useRef({ ...given, columns, rows, open, marks });
  useLayoutEffect(() => { live.current = { ...given, columns, rows, open, marks }; });
  const gone = useRef(false), flying = useRef(0), finish = useRef(() => {}), press = useRef({ x: 0, y: 0 });
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

  const begin = useCallback((td: HTMLElement, seed?: string) => {
    // 还有一格开着：先让它收尾。收不了的是填得不合要求，回到它那里改好或按 Esc
    if (live.current.open) finish.current();
    const l = live.current, row = td.parentElement?.dataset.rowKey ?? '', col = td.dataset.col ?? '';
    if (l.open) { td.closest('table')?.querySelector<HTMLElement>('.wm-bb-cell-box input, .wm-bb-cell-tall textarea')?.focus(); return; }
    const r = l.rows.get(row), mark = l.marks.get(idOf(row, col));
    if (!r || l.disabled || mark?.state === 'saving') return;
    // 别处的绿底、没存上的说明都收起；还没存完、还等着新数据的留着
    setMarks((m) => new Map([...m].filter(([, x]) => pinned(x))));
    setOpen({ row, col, was: (pinned(mark) ? mark.value : r[col]) ?? null, seed });
  }, []);

  const send = useCallback(async (td: HTMLElement, cell: Open, value: unknown) => {
    const l = live.current, id = idOf(cell.row, cell.col), row = l.rows.get(cell.row), key = row && cellKey(l.columns, row);
    if (!key) return;
    const put = (x: Mark | null) => setMarks((m) => { const n = new Map(m); if (x) n.set(id, x); else n.delete(id); return n; });
    const name = l.columns.find((c) => c.name === cell.col)?.label || '这一格';
    put({ state: 'saving', value });
    flying.current++;
    const r = await updateBenchTableCell(l.bench, l.context, { key, column: cell.col, value, expect: cell.was });
    flying.current--;
    const now = live.current;
    if (r.status === 200 && r.body && !r.body.error) {
      put({ state: 'saved', value: r.body.value });
      setSaid(`${name}存好了`);
    } else {
      const note = cellSaveFailure(r.status, r.body);
      if (tableGoesReadOnly(r.status)) { setLocked(true); setOpen(null); setMarks(NO_MARKS); void message.error(note); return; }
      // 那一格还在眼前就写在它旁边；行没了、翻了页、换走了，就在页面顶上说
      if (td.isConnected && r.status !== 404) put({ state: 'failed', note, again: r.status === 0 || r.status >= 500 ? () => void send(td, cell, value) : undefined });
      else { put(null); void message.error(`${name}${note}`); }
      if (r.status !== 404 && r.status !== 409) return;
    }
    // 连着存几格时，等最后一格存完再取
    if (!gone.current && flying.current === 0) now.onEdited?.();
  }, [message]);

  const leave = useCallback((td: HTMLElement, to: Where, next?: { value: unknown }) => {
    const cell = live.current.open;
    live.current.open = null; setOpen(null); // 下面马上要开下一格，等不到重画
    if (cell && next) void send(td, cell, next.value);
    if (to === 'away') return;
    const all = editCells(td), other = to === 'here' ? undefined : all[all.indexOf(td) + to];
    if (other) { begin(other); return; }
    // 人已经点到别的地方去了，就不把焦点抢回来（下拉和日期的面板算自己的）
    const at = document.activeElement;
    if (!at || at === document.body || td.contains(at) || at.closest('.ant-select-dropdown, .ant-picker-dropdown')) td.focus({ preventScroll: true });
  }, [begin, send]);
  const lost = useCallback((typed: boolean) => {
    if (typed && live.current.open) void message.warning('正在改的那一行不在这里了，刚才填的没有存。');
    live.current.open = null; setOpen(null);
  }, [message]);
  const forget = useCallback((id: string) => setMarks((m) => { const n = new Map(m); n.delete(id); return n; }), []);

  // 新数据取回来了：存好的格改按数据显示，绿底留着
  useEffect(() => {
    if (flying.current === 0) setMarks((m) => ([...m.values()].some((x) => x.state === 'saved' && pinned(x)) ? new Map([...m].map(([k, x]) => [k, x.state === 'saved' ? { state: x.state } : x])) : m));
  }, [data]);

  const edit = useMemo<TableEdit | undefined>(() => {
    if (!may) return undefined;
    const cols = new Map(editableNames(editable).flatMap((n) => { const c = editableColumn(columns, n); return c ? [[n, c] as const] : []; }));
    const idFor = (row: Row) => { const id = rowId(columns, row); return id !== null && rows.get(id) === row ? id : null; };
    const onKey = (e: KeyboardEvent<HTMLElement>) => {
      const td = e.currentTarget, c = cols.get(td.dataset.col ?? '');
      if (!c || e.target !== td || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); begin(td); return; }
      if (isNumber(c) && /^[-.0-9]$/.test(e.key)) { e.preventDefault(); begin(td, e.key); return; }
      const next = neighbour(td, e.key);
      if (next) { e.preventDefault(); next.focus(); reveal(next); }
    };
    return {
      cols, rowKey: idFor,
      cell: (row, c, shown) => (idFor(row) === null ? undefined : {
        className: 'wm-bb-cell-edit', tabIndex: 0, 'data-col': c.name, 'aria-label': `${c.label || '这一格'}：${shown}，可编辑`,
        onMouseDown: (e) => { press.current = { x: e.clientX, y: e.clientY }; },
        onClick: (e) => { if (picksCell(e, press.current)) { e.stopPropagation(); begin(e.currentTarget); } }, onKeyDown: onKey,
      }),
      wrap: (row, c, draw, shown) => { const id = idFor(row); return id === null ? draw(row[c.name]) : <Slot row={id} column={c} value={row[c.name]} draw={draw} say={shown} />; },
    };
  }, [may, editable, columns, rows, begin]);
  const editing = useMemo(() => ({ open, marks, finish, leave, lost, forget }), [open, marks, leave, lost, forget]);
  return { edit, editing, said };
}

/** 一格：平时照原来的画法；轮到它就换成输入框；改过的带上存没存好 */
function Slot({ row, column, value, draw, say }: { row: string; column: EditableColumn; value: unknown; draw: (v: unknown) => ReactNode; say: (v: unknown) => string }) {
  const { open, marks, forget } = useContext(CellEditing);
  const id = idOf(row, column.name), mark = marks.get(id), shown = draw(pinned(mark) ? mark.value : value);
  if (open?.row === row && open.col === column.name) return <Editor column={column} open={open} under={shown} say={say} />;
  if (!mark) return <>{shown}</>;
  const cell = <span className={`wm-bb-cell-${mark.state}`} aria-busy={mark.state === 'saving' || undefined}>{shown}</span>;
  if (!mark.note) return cell;
  return <Popover open trigger="click" onOpenChange={(o) => { if (!o) forget(id); }}
    content={<span className="wm-bb-cell-why" role="alert">{mark.note}{mark.again ? <Button type="link" size="small" onClick={mark.again}>再试一次</Button> : null}</span>}>{cell}</Popover>;
}

/** 输入框：盖在这一格上面，原来的内容留在下面撑着，列宽不跳 */
function Editor({ column, open, under, say }: { column: EditableColumn; open: Open; under: ReactNode; say: (v: unknown) => string }) {
  const { leave, lost, finish } = useContext(CellEditing);
  const box = useRef<HTMLSpanElement>(null), input = useRef<InputRef & TextAreaRef>(null);
  const closed = useRef(false); // 已经交出去了：随后的失焦、收起下拉都不再算一次
  const first = useMemo(() => draftText(column, open.was), []); // eslint-disable-line react-hooks/exhaustive-deps
  const label = column.label || '这一格', textLike = !column.values && !['boolean', 'date', 'datetime'].includes(column.type);
  const tall = textLike && first.includes('\n');
  const [text, setText] = useState(open.seed ?? first);
  const [error, setError] = useState('');
  // 多行的框比格子宽，靠右的列会伸到表外面被切掉：往左挪回来。后台刷新会改列宽，所以每次重画都量一遍
  useLayoutEffect(() => {
    const area = tall ? box.current?.firstElementChild as HTMLElement : null, edge = box.current?.closest('.ant-table')?.getBoundingClientRect().right;
    if (!area || !edge) return;
    area.style.marginLeft = '0'; area.style.marginLeft = `${Math.min(0, edge - 4 - area.getBoundingClientRect().right)}px`;
  });
  const here = useRef(false), typedNow = useRef(false); typedNow.current = text !== first;
  useEffect(() => {
    // 全选着，直接打就盖掉；多行的内容长，光标落在末尾，免得一打字整段没了
    input.current?.focus({ cursor: open.seed === undefined && !tall ? 'all' : 'end' });
    reveal(box.current);
    here.current = true;
    // 等一拍再判：开发模式下 React 会拆了马上装回来，那不算没了
    return () => { here.current = false; setTimeout(() => { if (!here.current && !closed.current) lost(typedNow.current); }); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const close = (to: Where, next?: { value: unknown }) => {
    const td = box.current?.closest('td');
    if (closed.current || !td) return;
    closed.current = true; leave(td, to, next);
  };
  const give = (raw: unknown, to: Where) => {
    if (closed.current) return;
    const check = precheckValue(column, raw);
    if (!check.ok) setError(check.message);
    else close(to, sameValue(check.value, open.was) ? undefined : check);
  };
  const giveText = (to: Where) => (text === first ? close(to) : give(readDraft(column, text), to));
  // 下拉和日期由控件自己收起：按 Tab 收的接着改下一格；日期点了、打了却没确认就去点别处，也算填好了
  const going = useRef<Where>('here'), picked = useRef<{ value: unknown } | null>(null);
  const done = (to: Where) => { if (picked.current) give(picked.current.value, to); else close(to); };
  finish.current = () => { if (textLike) giveText('away'); else done('away'); };

  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation(); // 输入框里的键不是格子的键
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // 拼音还没选完
    if (e.key === 'Escape') close('here');
    else if (e.key === 'Tab') { e.preventDefault(); if (textLike) giveText(going.current); else done(going.current); }
    else if (e.key === 'Enter' && textLike && (!tall || e.ctrlKey || e.metaKey)) { e.preventDefault(); giveText('here'); }
  };
  const pick = { autoFocus: true, defaultOpen: true, 'aria-label': label, className: 'wm-bb-cell-input', allowClear: column.required !== true, onOpenChange: (o: boolean) => { if (!o) setTimeout(() => done('away')); } };
  const typed = {
    ref: input, 'aria-label': label, className: 'wm-bb-cell-input', value: text, status: error ? 'error' as const : undefined,
    onChange: (e: { target: { value: string } }) => { setText(e.target.value); setError(''); },
    // 切到别的窗口去抄个数，不算离开这一格
    onBlur: () => { if (document.hasFocus()) giveText('away'); },
  };
  // 从下拉里选的：点两下的人，第二下落在刚打开的框上，不算把它合上
  const list = !!column.values || column.type === 'boolean';
  const isTime = column.type === 'datetime', stored = (d: Dayjs | null | undefined) => (d ? (isTime ? d.toISOString() : d.format('YYYY-MM-DD')) : null);
  return <>
    <span className={tall ? 'wm-bb-cell-flat' : 'wm-bb-cell-under'} aria-hidden>{under}</span>
    <Popover open={!!error} content={<span className="wm-bb-cell-why" role="alert">{error}</span>}>
      <span ref={box} className={tall ? 'wm-bb-cell-tall' : 'wm-bb-cell-box'} onKeyDown={onKey}
        onMouseDownCapture={(e) => { if (list && e.detail > 1) { e.preventDefault(); e.stopPropagation(); } }}
        onKeyDownCapture={(e) => { going.current = e.key !== 'Tab' ? 'here' : e.shiftKey ? -1 : 1; }}>
        {list
          ? <Select {...pick} showSearch optionFilterProp="label" popupMatchSelectWidth={false} value={first || undefined}
            options={column.values ? Object.entries(column.values).map(([value, name]) => { const s = say(value); return { value, label: s && s !== value ? s : name || value }; }) : YES_NO}
            onChange={(v?: string) => give(v === undefined ? null : column.type === 'boolean' ? v === 'true' : v, going.current)} />
          : column.type === 'date' || isTime
            ? <DatePicker {...pick} {...(isTime ? TIME : DAY)} defaultValue={first ? dayjs(first) : null} onChange={(d: Dayjs | null) => give(stored(d), going.current)}
              onCalendarChange={(d) => { picked.current = { value: stored(Array.isArray(d) ? d[0] : d) }; }} />
            : tall ? <Input.TextArea {...typed} autoSize={{ minRows: 2, maxRows: 10 }} />
              : <Input {...typed} suffix={numberScale(column).suffix || undefined} inputMode={isNumber(column) ? 'decimal' : undefined} />}
      </span>
    </Popover>
  </>;
}
