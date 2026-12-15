import { useCallback, useEffect, useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert, Button, Checkbox, Empty, Input, Modal, Select, Skeleton, Tag } from 'antd';
import { archiveBenchReport, getBenchReport, getReportReview, getReportReviewEvents, getReportSubjectNames, moveReportReview, putReportSubjectNames, saveReportReviewColumns,
  type ReportSubjectNameEntry, type ReviewCard, type ReviewColumnDraft, type ReviewEvents, type ReviewPage } from '../api';
import { useDialog, useShellHost } from '../cordis-shell/ShellContext';
import type { ReportSubjectNamesParams } from './ReportSubjectNamesDialog';
import { nameOr, timeText } from '../report-page-view';
import { columnProblem, filterReview, reviewError, reviewPage, reviewStats, type ReviewStats } from '../report-review-view';

import { useDialog } from '../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

type Editing = { columns: ReviewColumnDraft[]; version: number };
type ReviewDialogParams = {
  latest: ReviewPage;
  busy: boolean;
  loading: boolean;
  save: (editing: Editing) => Promise<string | undefined>;
};

/** 两种呈现共用服务器状态。移动只提交一次，冲突/断网后重读，不自动重试写。 */
export default function ReportReviewList({ cardId }: { cardId: string }) {
  const [query, setQuery] = useSearchParams();
  const board = query.get('display') === 'board', bySubject = query.get('group') === 'subject';
  const archiveScope = query.get('archived') === 'archived' ? 'archived' : 'active';
  const [page, setPage] = useState<ReviewPage | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [stats, setStats] = useState<Record<number, ReviewStats | null>>({});
  const [events, setEvents] = useState<ReviewEvents | null>(null), [eventsError, setEventsError] = useState('');
  const [busy, setBusy] = useState(false), writing = useRef(false), epoch = useRef(0);
  const statsAbort = useRef<AbortController | null>(null);
  const [dragged, setDragged] = useState<number | null>(null), [target, setTarget] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [subject, setSubject] = useState(''), [dimension, setDimension] = useState(''), [producer, setProducer] = useState(''), [disputed, setDisputed] = useState(false);
  const host = useShellHost();
  const { show: showSubjectNames, close: closeSubjectNames } = useDialog<ReportSubjectNamesParams>('report-subject-names');
  const subjectNamesLifetime = useRef(0);
  const canEditSubjectNames = useRef(false);
  useLayoutEffect(() => {
    canEditSubjectNames.current = page?.can.edit_columns === true;
  }, [page]);
  useLayoutEffect(() => () => {
    subjectNamesLifetime.current++;
    closeSubjectNames();
  }, [cardId, closeSubjectNames]);
  const load = useCallback(async () => {
    const generation = ++epoch.current;
    statsAbort.current?.abort();
    statsAbort.current = null;
    setLoading(true); setError('');
    const [result, history] = await Promise.all([getReportReview(cardId, archiveScope), getReportReviewEvents(cardId)]);
    if (epoch.current !== generation) return;
    const next = result.status === 200 ? reviewPage(result.body) : null;
    if (!next) {
      setPage(null); setStats({}); setEvents(null); setLoading(false);
      setError(result.status === 200 ? '审阅信息不完整，请重试' : reviewError(result.status, result.body));
      return;
    }
    setPage(next); setStats({}); setLoading(false);
    const e = history.body as ReviewEvents | null;
    setEvents(history.status === 200 && Array.isArray(e?.events) ? e : null);
    setEventsError(history.status === 200 && Array.isArray(e?.events) ? '' : '移动记录暂时读不到');
    // 补充统计独立于权威看板读回：不让慢统计延长写锁。刷新/离页取消旧任务，最多四个并发。
    const controller = new AbortController();
    statsAbort.current = controller;
    let index = 0;
    void Promise.all(Array.from({ length: Math.min(4, next.cards.length) }, async () => {
      while (epoch.current === generation && !controller.signal.aborted && index < next.cards.length) {
        const card = next.cards[index++];
        const r = await getBenchReport(cardId, card.report_id, controller.signal);
        if (epoch.current !== generation || controller.signal.aborted) return;
        const value = r.status === 200 ? reviewStats(r.body, card.report_id) : null;
        setStats(cur => ({ ...cur, [card.report_id]: value }));
      }
    }));
  }, [cardId, archiveScope]);
  useEffect(() => { void load(); return () => { epoch.current++; statsAbort.current?.abort(); }; }, [load]);
  const display = (key: string, value: string) => { const q = new URLSearchParams(query); if (!value) q.delete(key); else q.set(key, value); setQuery(q); };
  const move = async (card: ReviewCard, column: string) => {
    if (writing.current || loading || !page?.can.move || (column === card.column_id && !card.corrected)) return;
    writing.current = true; setBusy(true); setDragged(null); setTarget(null);
    try {
      const r = await moveReportReview(cardId, { dimension: card.dimension_id, subject: card.subject, report_id: card.report_id, from_column: card.column_id, to_column: column });
      setNotice({ text: r.status === 200 ? '审阅状态已保存' : reviewError(r.status, r.body), ok: r.status === 200 });
      await load();
    } finally { writing.current = false; setBusy(false); }
  };
  const toggleArchive = async (card: ReviewCard, archived: boolean) => {
    if (writing.current || loading || !page?.can.move) return;
    writing.current = true; setBusy(true);
    try {
      const r = await archiveBenchReport(cardId, card.report_id, archived);
      setNotice({ text: r.status === 200 ? (archived ? '已移入历史归档' : '已恢复到现行报告') : reviewError(r.status, r.body), ok: r.status === 200 });
      await load();
    } finally { writing.current = false; setBusy(false); }
  };
  const openSubjectNames = async () => {
    if (!page?.can.edit_columns || busy || writing.current) return;
    const lifetime = subjectNamesLifetime.current;
    const generation = host.generation();
    const isCurrent = () => subjectNamesLifetime.current === lifetime && host.generation() === generation;
    writing.current = true; setBusy(true);
    try {
      const r = await getReportSubjectNames(cardId);
      if (!isCurrent() || !canEditSubjectNames.current) return;
      const saved = r.status === 200 && Array.isArray((r.body as { names?: unknown })?.names)
        ? (r.body as { names: ReportSubjectNameEntry[] }).names : [];
      const bySubj = new Map<string, string>(saved.map((x) => [x.subject, x.display_name]));
      for (const c of page.cards) if (!bySubj.has(c.subject)) bySubj.set(c.subject, '');
      const rows = [...bySubj.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([subject, display_name]) => ({ subject, display_name }));
      showSubjectNames({
        rows,
        error: r.status === 200 ? '' : reviewError(r.status, r.body),
        save: async (names) => {
          if (!isCurrent() || writing.current || !canEditSubjectNames.current) return null;
          writing.current = true; setBusy(true);
          try {
            const result = await putReportSubjectNames(cardId, names);
            if (!isCurrent()) return null;
            if (result.status !== 200) return reviewError(result.status, result.body);
            closeSubjectNames();
            setNotice({ ok: true, text: '对象显示名已保存' });
            await load();
            return null;
          } finally { writing.current = false; setBusy(false); }
        },
      });
    } finally { writing.current = false; setBusy(false); }
  };
  const { open, params, show, close, update } = useDialog<ReviewDialogParams>('report-review-status');
  useEffect(() => () => close(), [cardId, close]);
  const save = async (editing: Editing) => {
    if (writing.current || loading || !page?.can.edit_columns || columnProblem(editing.columns)) return;
    writing.current = true; setBusy(true);
    try {
      const r = await saveReportReviewColumns(cardId, { expected_updated_at: editing.version, columns: editing.columns.map(c => ({ ...c, name: c.name.trim() })) });
      if (r.status === 200) setNotice({ ok: true, text: '审阅状态设置已保存' });
      await load();
      return r.status === 200 ? '' : reviewError(r.status, r.body);
    } finally { writing.current = false; setBusy(false); }
  };
  useEffect(() => {
    if (!open || !params) return;
    if (!page && !loading) { close(); return; }
    if (page && (params.latest !== page || params.busy !== busy || params.loading !== loading)) {
      update({ latest: page, busy, loading, save });
    }
  });
  const refresh = <Button onClick={() => void load()} disabled={busy || loading} data-testid="review-refresh">{error ? '重试' : '刷新'}</Button>;
  if (!page) return <>{refresh}{loading ? <Skeleton active /> : <Alert type="error" showIcon message={error} data-testid="report-page-msg" />}</>;
  const visible = filterReview(page.cards, { subject, dimension, producer, disputed }, stats);
  const dimensions = [...new Set(page.cards.map(c => c.dimension_id))], subjects = [...new Set(page.cards.map(c => c.subject))], producers = [...new Set(page.cards.map(c => c.producer))];
  const subjectName = (s: string) => nameOr(page.cards.find(c => c.subject === s && c.subject_name)?.subject_name);
  const stateName = (id: string) => page.columns.find(c => c.id === id)?.name ?? '已移除的状态';
  const options = (ids: string[], label: (id: string) => string) => ids.map(value => ({ value, label: label(value) }));
  const base = '/use/' + encodeURIComponent(cardId) + '/reports';
  const groupDrop = (id: string) => ({
    onDragOver: (e: DragEvent) => { if (page.can.move && !busy && !loading && dragged !== null) { e.preventDefault(); setTarget(id); } },
    onDrop: (e: DragEvent) => { e.preventDefault(); setTarget(null); if (dragged !== null && e.dataTransfer.getData('text/plain') === String(dragged)) { const c = page.cards.find(c => c.report_id === dragged); if (c) void move(c, id); } },
    onDragLeave: (e: DragEvent) => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setTarget(null); },
  });
  const row = (c: ReviewCard) => {
    const s = stats[c.report_id];
    return <div key={c.report_id} data-testid="review-card" data-report={c.report_id} className={['wm-review-card', board ? 'wm-review-tile' : '', s?.disputes ? 'wm-review-disputed' : '', dragged === c.report_id ? 'wm-review-dragging' : ''].join(' ')}
      draggable={page.can.move && !busy && !loading} onDragStart={e => { e.dataTransfer.setData('text/plain', String(c.report_id)); e.dataTransfer.effectAllowed = 'move'; setDragged(c.report_id); }} onDragEnd={() => { setDragged(null); setTarget(null); }}>
      {!bySubject || board ? <strong title={c.subject}>{subjectName(c.subject)}</strong> : null}
      <Link to={base + '?report=' + c.report_id}>{nameOr(page.names.dimensions[c.dimension_id])}</Link>
      <span className="wm-rp-meta">{page.names.actors[c.producer] || '未署名'} · {timeText(c.created_at)}</span>
      {c.producer_kind === 'ai' ? <Tag color="purple">AI</Tag> : null}
      {bySubject && !board ? <Tag>{stateName(c.column_id)}</Tag> : null}
      {c.corrected ? <Tag color="warning">更正后待重看</Tag> : s?.replacement ? <Tag>更正版</Tag> : null}
      {c.archived ? <Tag data-testid="review-archived-tag">历史归档</Tag> : null}
      {s?.disputes ? <Tag color="error">未处理反驳 {s.disputes}</Tag> : null}
      <span className="wm-rp-meta" data-testid="review-stats">{s === undefined ? '回应统计读取中' : s === null ? '回应统计未读到' : '回应 ' + s.replies + (s.mine ? ' · 我已回应' : ' · 我还没回应')}</span>
      {page.can.move ? <Select<string> size="small" className="wm-review-move" aria-label="移到审阅状态" placeholder="移到…" value={undefined} disabled={busy || loading}
        options={page.columns.filter(col => col.id !== c.column_id || c.corrected).map(col => ({ value: col.id, label: col.id === c.column_id ? col.name + '（确认已重看）' : col.name }))}
        onChange={id => void move(c, id)} data-testid="review-move" /> : null}
      {page.can.move ? <Button size="small" disabled={busy || loading} onClick={() => void toggleArchive(c, !c.archived)} data-testid={c.archived ? 'review-unarchive' : 'review-archive'}>{c.archived ? '恢复现行' : '归档'}</Button> : null}
    </div>;
  };
  const group = (id: string, title: string, cards: ReviewCard[], status: boolean) => <section key={id} className={'wm-rp-group wm-review-group' + (target === id ? ' wm-review-drop' : '')}
    data-testid={status ? 'review-status-group' : 'report-group'} data-status={status ? id : undefined} data-subject={status ? undefined : id} {...(status ? groupDrop(id) : {})}>
    <div className="wm-rp-group-head"><h2 className="wm-rp-group-title"><button type="button" className="wm-review-group-toggle" aria-expanded={!collapsed[id]} onClick={() => setCollapsed(cur => ({ ...cur, [id]: !cur[id] }))}>
      <span aria-hidden="true">{collapsed[id] ? '▸' : '▾'} </span><span title={status ? undefined : id}>{title}</span> <span className="wm-rp-meta">{cards.length} 份</span>
    </button></h2>{!status && cards.length > 1 ? <Link data-testid="report-group-side" to={base + '?subject=' + encodeURIComponent(id)}>{cards.length} 个维度并排看</Link> : null}</div>
    {!collapsed[id] ? <div className="wm-review-rows">{cards.length ? cards.map(c => status ? row(c) : <div key={c.report_id} data-testid="report-group-dim">{row(c)}</div>) : <span className="wm-rp-meta">没有报告</span>}</div> : null}
  </section>;
  return <div data-testid="report-review">
    <div className="wm-review-toolbar">
      <div role="group" aria-label="报告范围">
        <Button type={archiveScope === 'active' ? 'primary' : 'default'} onClick={() => display('archived', '')} data-testid="review-scope-active">现行</Button>
        <Button type={archiveScope === 'archived' ? 'primary' : 'default'} onClick={() => display('archived', 'archived')} data-testid="review-scope-archived">历史归档{page.archived_count ? ` (${page.archived_count})` : ''}</Button>
      </div>
      <div role="group" aria-label="报告呈现方式"><Button type={!board ? 'primary' : 'default'} onClick={() => display('display', 'list')} data-testid="review-list">清单</Button><Button type={board ? 'primary' : 'default'} onClick={() => display('display', 'board')} data-testid="review-board">看板</Button></div>
      <Select allowClear aria-label="事物" placeholder="全部事物" value={subject || undefined} options={options(subjects, subjectName)} onChange={v => setSubject(v ?? '')} />
      <Select allowClear aria-label="维度" placeholder="全部维度" value={dimension || undefined} options={options(dimensions, id => nameOr(page.names.dimensions[id]))} onChange={v => setDimension(v ?? '')} />
      <Select allowClear aria-label="产出方" placeholder="全部产出方" value={producer || undefined} options={options(producers, id => page.names.actors[id] || '未署名')} onChange={v => setProducer(v ?? '')} />
      <Checkbox checked={disputed} onChange={e => setDisputed(e.target.checked)} data-testid="review-disputed-filter">只看有异议</Checkbox>
      {refresh}
      {page.can.edit_columns ? <Button disabled={busy || loading} onClick={() => void openSubjectNames()} data-testid="review-subject-names-open">对象显示名</Button> : null}
      {page.can.edit_columns ? <Button disabled={busy || loading} onClick={() => show({ latest: page, busy, loading, save })} data-testid="review-columns">设置状态</Button> : null}
    </div>
    {!board ? <div className="wm-review-toolbar" role="group" aria-label="清单分组"><span className="wm-rp-meta">分组</span><Button type={!bySubject ? 'primary' : 'default'} size="small" onClick={() => display('group', 'status')} data-testid="review-by-status">按状态</Button><Button type={bySubject ? 'primary' : 'default'} size="small" onClick={() => display('group', 'subject')} data-testid="review-by-subject">按事物</Button></div> : null}
    <p className="wm-rp-meta">审阅状态在这个台上共享；移动只更新审阅进度，不算正式回应。</p>
    {notice ? <Alert type={notice.ok ? 'success' : 'warning'} showIcon message={notice.text} data-testid="review-notice" /> : null}
    {disputed && page.cards.some(c => !stats[c.report_id]) ? <p className="wm-rp-meta">部分报告的异议统计尚未读到，暂未纳入筛选；可刷新重试。</p> : null}
    {!page.cards.length ? <div data-testid="report-page-empty"><Empty description={archiveScope === 'archived' ? '还没有历史归档的报告' : '这个台上还没有报告'} /></div> : !visible.length && bySubject && !board ? <Empty description="当前筛选下没有报告" /> : null}
    <div className={board ? 'wm-review-board' : 'wm-rp-groups'} data-testid={board ? 'review-board-columns' : 'review-list-groups'} aria-busy={loading || busy}>
      {board || !bySubject ? page.columns.map(col => group(col.id, col.name, visible.filter(c => c.column_id === col.id), true))
        : [...new Set(visible.map(c => c.subject))].sort((a, b) => Math.max(...visible.filter(c => c.subject === b).map(c => c.created_at)) - Math.max(...visible.filter(c => c.subject === a).map(c => c.created_at))).map(s => group(s, subjectName(s), visible.filter(c => c.subject === s).sort((a, b) => a.dimension_id.localeCompare(b.dimension_id)), false))}
    </div>
    <details className="wm-review-history"><summary>移动记录</summary>{eventsError ? <Alert type="warning" message={eventsError} /> : null}
      {events ? (events.events.length ? <ol>{events.events.map(e => <li key={e.id}>{timeText(e.at)} · {nameOr(events.names?.actors?.[e.actor])} · {nameOr(events.names?.dimensions?.[e.dimension_id])} · 报告 #{e.report_id} · {e.cause === 'column-deleted' ? '删除状态后移至' : '从「' + stateName(e.from_column) + '」移至'}「{stateName(e.to_column)}」</li>)}</ol> : <p className="wm-rp-meta">还没有移动记录</p>) : null}
    </details>
    <Modal title="对象显示名映射" open={!!nameEdit} onCancel={() => { if (!busy) setNameEdit(null); }} footer={null} closable={!busy} maskClosable={!busy}>
      {nameEdit ? <div data-testid="review-subject-names-modal">
        <p>报告自身没有对象名称时，清单和页眉按此映射显示中文名（不改冻结报告正文）。留空保存即清除映射。</p>
        {nameEdit.rows.map((r, i) => <div className="wm-review-column-row" key={i}>
          <Input aria-label="对象键" placeholder="种类:标识" value={r.subject} disabled={busy} onChange={e => setNameEdit(cur => cur && { ...cur, rows: cur.rows.map((x, n) => n === i ? { ...x, subject: e.target.value } : x) })} />
          <Input aria-label="中文显示名" placeholder="中文显示名（留空清除）" value={r.display_name} disabled={busy} onChange={e => setNameEdit(cur => cur && { ...cur, rows: cur.rows.map((x, n) => n === i ? { ...x, display_name: e.target.value } : x) })} />
        </div>)}
        <Button disabled={busy} onClick={() => setNameEdit(cur => cur && { ...cur, rows: [...cur.rows, { subject: '', display_name: '' }] })} data-testid="review-subject-names-add">新增一条</Button>
        {nameEdit.error ? <Alert type="error" showIcon message={nameEdit.error} data-testid="review-subject-names-error" /> : null}
        <div className="wm-review-editor-actions">
          <Button disabled={busy} onClick={() => setNameEdit(null)}>取消</Button>
          <Button type="primary" loading={busy} disabled={busy} onClick={() => void saveSubjectNames()} data-testid="review-subject-names-save">保存映射</Button>
        </div>
      </div> : null}
    </Modal>
  </div>;
}

function editingFrom(page: ReviewPage): Editing {
  return { columns: page.columns.map(({ id, name }) => ({ id, name })), version: page.updated_at };
}

export function ReportReviewStatusDialog({ state, dialog }: {
  state: DialogState<ReviewDialogParams>;
  dialog: RegisteredDialog<ReviewDialogParams>;
}) {
  if (!state.open || !state.params) return null;
  return <ReviewStatusForm {...state.params} close={dialog.close} />;
}

function ReviewStatusForm({ latest: page, busy, loading, save, close }: ReviewDialogParams & { close: () => void }) {
  const [editing, setEditing] = useState(() => editingFrom(page));
  const [editError, setEditError] = useState('');
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const editColumns = (columns: ReviewColumnDraft[]) => setEditing(current => ({ ...current, columns }));
  const removed = page.columns.filter(column => !editing.columns.some(draft => draft.id === column.id));
  const submit = async () => {
    setEditError('');
    const result = await save(editing);
    if (!active.current || result === undefined) return;
    if (result) setEditError(result);
    else close();
  };
  return (
    <Modal title="设置审阅状态" open onCancel={() => { if (!busy) close(); }} footer={null} closable={!busy} maskClosable={!busy}>
      <div data-testid="review-columns-editor"><p>状态名称和顺序在这个台上共享。新报告和更正版默认归入第一项。</p>
        {editing.columns.map((c, i) => <div className="wm-review-column-row" key={c.id ?? 'new-' + i}>
          <Input aria-label={'第 ' + (i + 1) + ' 个状态名'} value={c.name} disabled={busy} onChange={e => editColumns(editing.columns.map((x, n) => n === i ? { ...x, name: e.target.value } : x))} />
          <Button aria-label="向前移动状态" disabled={busy || i === 0} onClick={() => { const cols = [...editing.columns]; [cols[i - 1], cols[i]] = [cols[i], cols[i - 1]]; editColumns(cols); }}>↑</Button>
          <Button danger disabled={busy || editing.columns.length === 1} onClick={() => editColumns(editing.columns.filter((_, n) => n !== i))}>删除</Button>
        </div>)}
        <Button disabled={busy || editing.columns.length >= 12} onClick={() => editColumns([...editing.columns, { name: '' }])} data-testid="review-add-column">添加状态</Button>
        {removed.length ? <Alert type="warning" showIcon message={'将删除「' + removed.map(c => c.name).join('」「') + '」，其中的报告退回保存后的第一项。更正版仍需重看。'} /> : null}
        {columnProblem(editing.columns) ? <p role="status" className="wm-review-error">{columnProblem(editing.columns)}</p> : null}
        {editError ? <Alert type="error" showIcon message={editError} data-testid="review-columns-error" /> : null}
        {editError ? <Button disabled={busy || loading} onClick={() => { setEditing({ columns: page.columns.map(({ id, name }) => ({ id, name })), version: page.updated_at }); setEditError(''); }}>采用最新设置（放弃本次编辑）</Button> : null}
        <div className="wm-review-editor-actions"><Button disabled={busy} onClick={() => close()}>取消</Button><Button type="primary" loading={busy} disabled={busy || loading || !page.can.edit_columns || !!columnProblem(editing.columns)} onClick={() => void submit()} data-testid="review-save-columns">保存设置</Button></div>
      </div>
    </Modal>
  );
}
