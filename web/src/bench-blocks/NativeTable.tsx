/** Page-owned table actions; the shared renderer still owns columns, pagination and cell formatting. */
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Collapse, Descriptions, Drawer, Spin, Tooltip, Typography } from 'antd';
import { DownloadOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { TableBlock, type TableBlockProps } from './Table';
import { EditableCell } from './EditableCell';
import { exportBenchTable, readBenchTableRow, updateBenchTableCell, type BenchTableDetail } from '../api';
import { datasetDescriptionOf, tableReadError, type TableContext } from '../bench-table-view';
import { cellEditable, cellKey as cellKeyOf, cellSaveFailure, editableColumn, editableNames, tableEditable, tableGoesReadOnly } from '../bench-cell-edit';
import { cellKind, cellText, type BlockColumn } from './blocks-view';

type Row = Record<string, unknown>;
/** 每行一个「原行／来源详情」。能不能点、点了做什么从这里拿：取数期间只有这些按钮跟着变，表格本体不重画。
 *  用普通按钮：一页几百上千个，组件库的按钮每个都要现算样式 */
const RowDetail = createContext<{ disabled: boolean; show: (row: Row) => void }>({ disabled: true, show: () => {} });
function RowDetailButton({ row }: { row: Row }) {
  const { disabled, show } = useContext(RowDetail);
  return <button type="button" className="wm-bb-row-detail" disabled={disabled} onClick={() => show(row)}>原行／来源详情</button>;
}
const rowDetail = (row: Row) => <RowDetailButton row={row} />;

type NativeTableProps = TableBlockProps & { bench: string; context: TableContext; disabled?: boolean; editable?: unknown; can_submit?: unknown };

export function NativeTable({ bench, context, disabled, editable, can_submit, ...props }: NativeTableProps) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const [open, setOpen] = useState(false), [detail, setDetail] = useState<BenchTableDetail | null>(null), [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const seq = useRef(0), exportSeq = useRef(0), exporting = useRef(false);
  // #1285 行内编辑：整表同时只有一格在编辑；写入后服务端给新修订，继续改下一格时用它
  const [active, setActive] = useState<{ row: number; col: string } | null>(null);
  const [enterToken, setEnterToken] = useState(0);
  const [editNotice, setEditNotice] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const rev = useRef(context.revision);
  rev.current = context.revision;
  const identity = JSON.stringify([bench, context, disabled === true]);
  const identityRef = useRef(identity); identityRef.current = identity;
  useEffect(() => { seq.current++; exportSeq.current++; setOpen(false); setDetail(null); setError(''); setNotice(''); setReading(false); setActive(null); setEditNotice(''); setReadOnly(false); rev.current = context.revision; return () => { seq.current++; exportSeq.current++; }; }, [identity]); // eslint-disable-line react-hooks/exhaustive-deps
  const download = async () => {
    if (disabled || exporting.current) return;
    exporting.current = true; setBusy(true); setNotice(''); const mine = exportSeq.current;
    try {
      const r = await exportBenchTable(bench, context);
      if (mine !== exportSeq.current || identityRef.current !== identity) return;
      if (!r.blob) { setNotice(tableReadError(r.status, r.error)); return; }
      const url = URL.createObjectURL(r.blob), a = document.createElement('a');
      a.href = url; a.download = `table-${context.view}-v${context.version}-${r.count}.csv`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`已生成 ${r.count} 行完整匹配结果（另含表头，不受当前分页限制）。`);
    } finally { exporting.current = false; setBusy(false); }
  };
  // —— #1285 行内编辑 ——
  // 可编辑列与这张表能不能改，都按取数应答判：声明了 editable、块上有 can_submit、页面没禁用、不在只读报告里
  const columns = (props.data?.columns ?? []) as BlockColumn[];
  const declared = editableNames(editable);
  const mayEdit = !readOnly && tableEditable({ editable, can_submit, columns, disabled });
  /** 这一格能不能进入编辑：整表可改、这一列在 editable 里且不是主键／自增列、这一行的主键给得齐 */
  const cellEditableAt = (col: string, row: Record<string, unknown>) => mayEdit && cellEditable({ editable, can_submit, columns, disabled }, col, row);
  const editableCols = declared.filter((n) => editableColumn(columns, n) !== null);
  /** 同行里下一个／上一个可编辑格（Tab／Shift+Tab 存完挪过去）；到边上就绕回去 */
  const move = (rowIndex: number, col: string, dir: 1 | -1, row: Record<string, unknown>) => {
    if (!editableCols.length) return;
    const at = editableCols.indexOf(col);
    const next = editableCols[(at + dir + editableCols.length) % editableCols.length];
    if (!cellEditableAt(next, row)) return;
    setActive({ row: rowIndex, col: next });
    setEnterToken((n) => n + 1);
  };
  /** 存一格：成功后把服务端给的规范化值与新修订留给这一格（不整表刷新，不跳页、不重排） */
  const saveCell = async (row: Record<string, unknown>, col: string, value: unknown, expect: unknown) => {
    const column = editableColumn(columns, col);
    if (!column) return { state: 'failed' as const, message: '这一列不能改' };
    const mine = ++seq.current;
    setEditNotice('');
    const r = await updateBenchTableCell(bench, { ...context, revision: rev.current }, { key: cellKeyOf(columns, row) ?? {}, column: col, value, expect });
    if (mine !== seq.current || identityRef.current !== identity) return { state: 'failed' as const, message: '' };
    if (r.status === 200 && r.body && !r.body.error) {
      if (typeof r.body.revision === 'string') rev.current = r.body.revision;
      return { state: 'saved' as const, value: r.body.value };
    }
    const message = cellSaveFailure(r.status, r.body ? { error: r.body.error, message: r.body.message } : null);
    if (tableGoesReadOnly(r.status)) setReadOnly(true);
    setEditNotice(message);
    return { state: 'failed' as const, message };
  };
  const show = async (row: Row) => {
    if (disabled) return;
    const index = props.data?.rows.indexOf(row) ?? -1; if (index < 0) return;
    const mine = ++seq.current; setOpen(true); setReading(true); setError(''); setDetail(null);
    const r = await readBenchTableRow(bench, context, index, row);
    if (mine !== seq.current || identityRef.current !== identity) return;
    setReading(false);
    if (r.status === 200 && r.body?.row && r.body.revision === context.revision && r.body.version === context.version) setDetail(r.body);
    else setError(tableReadError(r.status, r.body));
  };
  const showRef = useRef(show);
  useEffect(() => { showRef.current = show; });
  const detailAction = useMemo(() => ({ disabled: disabled === true, show: (row: Row) => void showRef.current(row) }), [disabled]);
  const fields = (row: Record<string, unknown>, columns: {name:string;label?:string}[]) => columns.map((c, i) => ({ key: c.name, label: c.label || `第 ${i + 1} 列`, children: <span className="wm-prewrap wm-wrap-any">{row[c.name] === null || row[c.name] === undefined ? '未提供' : String(row[c.name])}</span> }));
  return <RowDetail.Provider value={detailAction}>
    <TableBlock {...props}
      extra={<Button size="small" icon={<DownloadOutlined />} disabled={disabled || !!props.error || !props.data} loading={busy} onClick={() => void download()}>导出全部匹配结果</Button>}
      rowActions={rowDetail}
      // 声明了可编辑列的表头才带铅笔提示；整表只读（没有 can_submit）时不带
      editableHead={mayEdit ? (c) => editableCols.includes(c.name) : undefined}
      renderCell={mayEdit ? (v, row, c) => {
        const index = props.data?.rows.indexOf(row) ?? -1;
        if (index < 0 || !cellEditableAt(c.name, row)) return undefined;
        const isActive = active?.row === index && active?.col === c.name;
        return <EditableCell column={editableColumn(columns, c.name) ?? c} label={String(c.label || c.name)} row={row} value={v}
          editable active={isActive} enterToken={isActive ? enterToken : 0}
          onMove={(dir) => move(index, c.name, dir, row)}
          onSave={(value, expect) => saveCell(row, c.name, value, expect)}>{cellText(v, cellKind(c), c)}</EditableCell>;
      } : undefined} />
    {editNotice && <div role="status" className="wm-grid-full">{editNotice}</div>}
    {notice && <div role="status" className="wm-grid-full">{notice}</div>}
    <Drawer title="原行／来源详情" open={open} width={640} onClose={() => {seq.current++;setOpen(false);}}>
      {reading ? <Spin /> : error ? <Alert type="warning" showIcon message={error} /> : detail ? <>
        <Typography.Paragraph>视图第 {detail.version} 版 · {detail.dataset_title}{datasetDescriptionOf(detail) && <Tooltip title={<span className="wm-ds-desc-full">{datasetDescriptionOf(detail)}</span>}><InfoCircleOutlined className="wm-ml-1" tabIndex={0} aria-label="数据集说明" data-testid="bench-row-dataset-desc" /></Tooltip>} · 当前筛选：{Object.keys(detail.params).length ? Object.entries(detail.params).map(([k,v]) => `${detail.filter_labels[k] ?? "筛选项"}=${v}`).join('；') : '全部'}</Typography.Paragraph>
        <Alert type={detail.source_status === 'original-row' ? 'info' : 'warning'} showIcon message={detail.source_message} />
        <Typography.Title level={5}>当前结果行（同一上下文）</Typography.Title>
        <Descriptions column={1} bordered size="small" items={fields(detail.row, detail.columns)} />
        {detail.source_row && <><Typography.Title level={5}>同上下文原行及来源定位</Typography.Title><Descriptions column={1} bordered size="small" items={fields(detail.source_row, detail.source_columns)} /></>}
        {detail.source_status === 'group-rows' && <><Typography.Title level={5}>本组来源原行</Typography.Title>{detail.source_truncated && <Alert type="warning" message="来源原行超过 200 行，这里只是前 200 行，不是全部原证。" />}<Collapse items={detail.source_rows.map((r,i) => ({key:String(i),label:`来源原行 ${i+1}`,children:<Descriptions column={1} bordered size="small" items={fields(r,detail.source_columns)} />}))} /></>}
        <Typography.Paragraph type="secondary">本次未取得原证文件：这里只展示当前原行及已保存的定位／公式，不是原证已核实。缺少原证请向原来源提供方索取；无权时不会代开权限，也不从文字定位猜测文件地址。</Typography.Paragraph>
      </> : null}
    </Drawer>
  </RowDetail.Provider>;
}
