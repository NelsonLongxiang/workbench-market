/** Page-owned table actions; the shared renderer still owns columns, pagination and cell formatting. */
import { createContext, useContext, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Collapse, Descriptions, Drawer, Input, Spin, Tooltip, Typography } from 'antd';
import { DownloadOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { TableBlock, type TableBlockProps } from './Table';
import { firstRows } from './page-rows';
import { CellEditProvider, useCellEdit, type CellEditOptions } from './EditableCell';
import { exportBenchTable, readBenchTableRow, type BenchTableDetail } from '../api';
import { datasetDescriptionOf, tableReadError, type TableContext } from '../bench-table-view';

type Row = Record<string, unknown>;
/** 每行一个「原行／来源详情」。能不能点、点了做什么从这里拿：取数期间只有这些按钮跟着变，表格本体不重画。
 *  用普通按钮：一页几百上千个，组件库的按钮每个都要现算样式 */
const RowDetail = createContext<{ disabled: boolean; show: (row: Row) => void }>({ disabled: true, show: () => {} });
function RowDetailButton({ row }: { row: Row }) {
  const { disabled, show } = useContext(RowDetail);
  return <button type="button" className="wm-bb-row-detail" disabled={disabled} onClick={() => show(row)}>原行／来源详情</button>;
}
const rowDetail = (row: Row) => <RowDetailButton row={row} />;

type NativeTableProps = Omit<TableBlockProps, 'edit' | 'find'> & Omit<CellEditOptions, 'data'>;

export function NativeTable({ bench, context, disabled, editable, can_submit, onEdited, ...props }: NativeTableProps) {
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const rows = props.data?.rows.length ?? 0;
  const [open, setOpen] = useState(false), [detail, setDetail] = useState<BenchTableDetail | null>(null), [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  // 在表里找：要翻页的表才给；字打得快时先跟上输入，表格随后跟上
  const [find, setFind] = useState(''), asked = useDeferredValue(find);
  const seq = useRef(0), exportSeq = useRef(0), exporting = useRef(false);
  const { edit, editing, said } = useCellEdit({ bench, context, disabled, editable, can_submit, onEdited, data: props.data });
  const identity = JSON.stringify([bench, context, disabled === true]);
  const identityRef = useRef(identity); identityRef.current = identity;
  useEffect(() => { seq.current++; exportSeq.current++; setOpen(false); setDetail(null); setError(''); setNotice(''); setReading(false); return () => { seq.current++; exportSeq.current++; }; }, [identity]); // eslint-disable-line react-hooks/exhaustive-deps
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
      setNotice(`已生成 ${r.count} 行完整匹配结果（另含表头，不受当前分页${find.trim() ? '和「在表里找」' : ''}限制）。`);
    } finally { exporting.current = false; setBusy(false); }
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
  return <RowDetail.Provider value={detailAction}><CellEditProvider value={editing}>
    <TableBlock {...props}
      find={asked} extra={<>
        {rows > firstRows(rows, props.pageSize) || find ? <Input size="small" allowClear className="wm-bb-find" maxLength={100} placeholder="在表里找" aria-label={typeof props.title === 'string' ? `在「${props.title}」里找` : '在表里找'}
          value={find} onChange={(e) => setFind(e.target.value)} /> : null}
        {/* 一行都没有就没什么可导的 */}
        {props.data?.rows.length !== 0 && <Button size="small" icon={<DownloadOutlined />} disabled={disabled || !!props.error || !props.data} loading={busy} onClick={() => void download()}>导出全部匹配结果</Button>}
      </>}
      rowActions={rowDetail} edit={edit} />
    <span role="status" className="wm-sr-only">{said}</span>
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
  </CellEditProvider></RowDetail.Provider>;
}
