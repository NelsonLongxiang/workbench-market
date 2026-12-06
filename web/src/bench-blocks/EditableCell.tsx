/**
 * #1285 表格块行内编辑的一格（界面席 2026-12-06 的交互规范）。
 *
 * 平时和普通格一样，悬停才显浅底和铅笔。进入：双击；有焦点时 Enter、F2；或直接输入可打印字符（并用它替换原值）。
 * 保存：Enter（多行框用 Ctrl/⌘+Enter）；Tab／Shift+Tab 存完移到同行下一个／上一个可编辑格；焦点离开格子；
 *       是否（boolean）开关点一下就算一次修改，直接存。
 * 取消：Esc 恢复原值、不发请求。值没变：直接退出、不发请求（判法与 bench-cell-edit.ts 的 sameValue 同一套）。
 * 本地先拦（必填、取值、数字）：不合规留在编辑里、控件下方红字说明，不发请求。
 * 失败：格子先恢复原值并退回可编辑态（焦点回来，可以再改），说法由调用方摆在表上方。
 * 同一时间整表只有一格在编辑（由调用方用 active 控制，这里只认 active）。
 *
 * 这里不取数、不判权限：能不能改由 bench-cell-edit.ts 按取数应答判，真正的校验与授权在服务端。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DatePicker, Input, InputNumber, Select, Switch } from 'antd';
import dayjs from 'dayjs';
import { EditOutlined, LoadingOutlined } from '@ant-design/icons';
import { precheckValue, sameValue, type EditableColumn } from '../bench-cell-edit';

export type CellEditResult = { state: 'saved'; value: unknown } | { state: 'failed'; message: string };

export interface EditableCellProps {
  column: EditableColumn;
  /** 表头用的说明名 */
  label: string;
  row: Record<string, unknown>;
  value: unknown;
  /** 原来的画法：不在编辑中时照它画 */
  children: ReactNode;
  /** 这一格现在能不能进入编辑（已按声明、权限、主键判过） */
  editable: boolean;
  /** 整表只有一格在编辑：调用方说这一格是不是当前那格 */
  active: boolean;
  /** 调用方让这一格进入编辑（Tab 移过来、失败后回到这一格）时变的数 */
  enterToken?: number;
  /** 焦点移到同行下一个／上一个可编辑格 */
  onMove?: (dir: 1 | -1) => void;
  /** 存一格：预检后的值和原值（expect）。结果以服务端为准 */
  onSave: (value: unknown, expect: unknown) => Promise<CellEditResult>;
}

const SAVED_FLASH_MS = 1500;
const PRINTABLE = (e: React.KeyboardEvent) => e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
const text = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const toDate = (v: unknown) => (typeof v === 'string' && v ? dayjs(v) : null);

type Ctrl = { col: EditableColumn; label: string; draft: unknown; setDraft: (v: unknown) => void; onKey: (e: React.KeyboardEvent) => void; commit: () => void; multiline: boolean };

/** 控件按列类型选，和表单块（Form.tsx）同一套。聚焦靠控件自己的 autoFocus（进入编辑时才挂载） */
function CellControl({ col, label, draft, setDraft, onKey, commit, multiline }: Ctrl) {
  const common = { size: 'small' as const, className: 'wm-bb-cell-input', 'aria-label': label, onKeyDown: onKey };
  if (col.values !== undefined) {
    // 取值表的键就是写回的值；键可能是数字，所以按字符串给 Select、写回时转回原类型
    const keys = Object.keys(col.values);
    return <Select {...common} showSearch autoFocus optionFilterProp="label" options={keys.map((k) => ({ value: k, label: col.values?.[k] ?? k }))} value={draft === null || draft === undefined ? undefined : String(draft)} onChange={(v) => setDraft(v)} />;
  }
  if (col.type === 'integer') return <InputNumber {...common} autoFocus precision={0} value={typeof draft === 'number' ? draft : null} onChange={(v) => setDraft(v)} />;
  if (col.type === 'decimal') return <InputNumber {...common} autoFocus value={typeof draft === 'number' ? draft : null} onChange={(v) => setDraft(v)} />;
  if (col.type === 'date') return <DatePicker {...common} autoFocus value={toDate(draft)} onChange={(v) => setDraft(v ? v.format('YYYY-MM-DD') : null)} />;
  if (col.type === 'datetime') return <DatePicker {...common} autoFocus showTime value={toDate(draft)} onChange={(v) => setDraft(v ? v.toISOString() : null)} />;
  if (col.type === 'boolean') return <Switch {...common} autoFocus checked={draft === true} onChange={(v) => { setDraft(v); commit(); }} />;
  return multiline
    ? <Input.TextArea {...common} autoSize autoFocus value={text(draft)} onChange={(e) => setDraft(e.target.value)} />
    : <Input {...common} autoFocus value={text(draft)} onChange={(e) => setDraft(e.target.value)} />;
}

export function EditableCell({ column, label, row, value, children, editable, active, enterToken = 0, onMove, onSave }: EditableCellProps) {
  const [state, setState] = useState<'idle' | 'editing' | 'saving' | 'saved' | 'failed'>('idle');
  const [draft, setDraft] = useState<unknown>(undefined);
  const [localError, setLocalError] = useState('');
  const alive = useRef(true);
  const seq = useRef(0); // 在途保存的序号：行换了或又存了一次，旧应答就作废
  const committed = useRef<unknown>(undefined); // 刚存成功（或服务端说没变）的值：格子先显示它，等调用方把新数据取回来
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // 行换了（翻页、重新取数）或这一格不再可编辑，或调用方把编辑权收走：退出编辑，丢弃没保存的输入
  const rowId = JSON.stringify(row);
  useEffect(() => { seq.current++; setState('idle'); setLocalError(''); }, [rowId, column.name, editable]);
  useEffect(() => { if (!active && state !== 'idle' && state !== 'saved') { seq.current++; setState('idle'); setLocalError(''); } }, [active]); // eslint-disable-line react-hooks/exhaustive-deps
  // 调用方让这一格进入编辑（Tab 移过来、失败后回来）
  useEffect(() => { if (enterToken > 0 && editable) { committed.current = undefined; setLocalError(''); setDraft(value); setState('editing'); } }, [enterToken]); // eslint-disable-line react-hooks/exhaustive-deps
  // 保存成功的浅绿只亮一下
  useEffect(() => { if (state !== 'saved') return; const t = setTimeout(() => { if (alive.current) setState('idle'); }, SAVED_FLASH_MS); return () => clearTimeout(t); }, [state]);
  // 调用方取回了新数据：这一格的值追上了刚存的值，就不再用本地暂存的
  useEffect(() => { if (committed.current !== undefined && sameValue(value, committed.current)) committed.current = undefined; }, [value]);

  const multiline = column.type === 'text' && !column.values && typeof value === 'string' && value.includes('\n');
  const isDate = column.type === 'date' || column.type === 'datetime';

  const enter = (seed?: string) => {
    if (!editable || !active) return;
    setLocalError('');
    setDraft(seed !== undefined ? seed : value);
    setState('editing');
  };

  const save = async (thenMove?: 1 | -1) => {
    if (state !== 'editing') return;
    const check = precheckValue(column, draft);
    if (!check.ok) { setLocalError(check.message); return; }
    setLocalError('');
    // 值没变：直接退出，不发请求
    if (sameValue(check.value, value)) { setState('idle'); if (thenMove) onMove?.(thenMove); return; }
    setState('saving');
    const mine = ++seq.current;
    const result = await onSave(check.value, value);
    if (!alive.current || mine !== seq.current) return;
    if (result.state === 'saved') {
      committed.current = result.value;
      setState('saved');
      if (thenMove) onMove?.(thenMove);
    } else {
      // 失败：先恢复原值（committed 清掉，格子回到取数时的值），再退回可编辑态，焦点回来可以再改
      committed.current = undefined;
      setState('failed');
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (state !== 'editing' && state !== 'saving') return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); seq.current++; setLocalError(''); committed.current = undefined; setState('idle'); return; }
    if (state === 'saving') return;
    if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); void save(); return; }
    if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); void save(e.shiftKey ? -1 : 1); return; }
    // 日期选择面板开着时 Enter 是选日期，不当成保存：控件自己处理
    if (isDate) return;
  };

  const idleKeys = (e: React.KeyboardEvent) => {
    if (state !== 'idle') return;
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); enter(); }
    else if (PRINTABLE(e)) { e.preventDefault(); enter(e.key); }
  };

  const cls = 'wm-bb-cell' + (editable ? ' wm-bb-cell-editable' : '') + (state === 'editing' || state === 'saving' ? ' wm-bb-cell-on' : '') + (state === 'saved' ? ' wm-bb-cell-saved' : '') + (state === 'failed' ? ' wm-bb-cell-failed' : '');

  if (state === 'editing' || state === 'saving') {
    return (
      <span className={cls} aria-label={label + '，编辑中'} aria-busy={state === 'saving' || undefined} onBlur={(e) => { if (state === 'editing' && !e.currentTarget.contains(e.relatedTarget as Node | null)) void save(); }}>
        <CellControl col={column} label={label} draft={draft} setDraft={setDraft} onKey={onKey} commit={() => void save()} multiline={multiline} />
        {state === 'saving' ? <LoadingOutlined className="wm-bb-cell-spin" aria-label="保存中" /> : null}
        {localError ? <span className="wm-bb-cell-error" role="alert">{localError}</span> : null}
      </span>
    );
  }

  // 平时／刚保存／失败后：照原来的画法；可编辑且没在编辑才给铅笔和进入编辑的入口
  return (
    <span
      className={cls}
      tabIndex={editable && state === 'idle' ? 0 : undefined}
      role={editable ? 'gridcell' : undefined}
      aria-label={editable && state === 'idle' ? label + '，可编辑' : undefined}
      onDoubleClick={() => enter()}
      onKeyDown={idleKeys}
    >
      {/* 平时照原来的画法（标签、人、席位、图片都在里面）；只有「刚存成功、调用方还没把新数据取回来」这一小段，先显示服务端规范化后的值 */}
      {committed.current !== undefined ? <span className="wm-bb-cell-shown">{cellDisplay(committed.current)}</span> : children}
      {editable && state === 'idle' ? <EditOutlined className="wm-bb-cell-pencil" aria-hidden /> : null}
      {state === 'failed' ? <span className="wm-bb-cell-note" role="status">没保存上，已恢复为原值</span> : null}
    </span>
  );
}

// 刚存成功的值：服务端规范化后的原样显示。别的画法（人、席位、图片、取值说法）等调用方把新数据取回来后恢复
function cellDisplay(v: unknown): string {
  if (v === null || v === undefined) return '-';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  return String(v);
}
