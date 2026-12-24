/** 数据集管理页（/bench-datasets/<台标识>，#1015 首版）：占了几个位置、每张表谁在用、没人用的以前视图用到哪天；在用的可以退役或删除（勾选后一次删多个），已退役的可以恢复，删掉的可以找回。
 *  每次都先预检：有阻断就列出在哪、怎么解，不给确认；没有阻断时服务端发 5 分钟、只能用一次的确认凭据，
 *  确认时点一个理由（删除是勾一下「看过了」），不用打字。谁能做由服务端判（GET retired-datasets 的门；预检、退役、恢复各自再判），页面只照应答显示。
 *  确认没收到应答时不自动重发（凭据可能已用掉），先刷新清单让人核对。
 *  「编辑说明」（#1287）只改说明、带上看到的定义版本；版本变了不覆盖，让人刷新后再改。 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Alert, App, Button, Checkbox, Descriptions, Empty, Input, Modal, Select, Skeleton, Space, Table, Tag, Tooltip, Typography } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { useDialog } from '../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';
import { subscribeAdminToken } from '../admin-token';
import Parts, { usePart } from '../components/Parts';
import { PAGE_SIZE, paging } from '../paging';
import WmPage from '../components/WmPage';
import ReasonPick from '../components/ReasonPick';
import { REASONS } from '../reasons';
import type { ClearParams } from './bench-datasets/ClearDatasets';
import { DroppedDatasets } from './bench-datasets/DroppedDatasets';
import { datasetDrop, datasetDropPrecheck, datasetLifecyclePost, datasetRestoreSnapshot, getBenchDatasets, getDatasetOperationReceipt, getDatasetSnapshots, getDatasetWrites, getRetiredDatasets, putDatasetDescription, undoDatasetWrite } from '../api';
import {
  ACTION_TEXT, DESCRIPTION_HINTS, DESCRIPTION_MAX, UNKNOWN_RESULT_TEXT, asActive, asDropped, asOperationReceipt, asReads, asUsage, idleNote, readsText, slotsText, usersText, asPrecheck, asRetired, beforeText, asSnapshots, asWrites, restoreSnapshotError, blockerText, bytesText, reasonProblem, createReceiptLookupGuard, describeError, descriptionFirstLine, DATASET_TABLE_MIN_WIDTH, descriptionProblem, dropError, emptiedText, insertHint, lifecycleError, mayDescribe, mayDrop, mayRestoreSnapshot, opText, restoreSuccess, undoBlockedText, undoError, undoLine, newOperationId, operationIdProblem, readLastOperation, receiptError, receiptTimeText, ticketLeft, writeLastOperation,
  type ActiveDataset, type DatasetReads, type DatasetUsage, type DatasetWrite, type DroppedDataset, type LifecycleAction, type OperationReceipt, type Precheck, type RetiredDataset, type SubmittedOperation,
} from '../dataset-lifecycle-view';

type RetiredLists = { retired: RetiredDataset[]; dropped: DroppedDataset[]; usage: DatasetUsage | null; reads: DatasetReads; at: number; canDescribe: boolean; canDrop: boolean; canRestoreSnapshot: boolean };
type Done<T> = { phase: 'ok'; data: T } | { phase: 'error'; text: string };
type Load<T> = { phase: 'loading' } | Done<T>;
/** 重新读的时候带着上一份：按钮先收着（权限可能变了），看的还是原来那一块，不跳回「在用」 */
type Reload<T> = { phase: 'loading'; was?: T } | Done<T>;
type Target = { action: LifecycleAction; name: string; title: string };
type ReceiptLoad = { phase: 'idle' } | { phase: 'loading' } | { phase: 'ok'; receipt: OperationReceipt } | { phase: 'error'; text: string };
const TITLE = '数据集管理';

/** 谁直接查过；before 是以前视图用过没有，只有现在没人用的才有 */
type Reads = ReturnType<typeof readsText> & { before: ReturnType<typeof beforeText> };
/** 谁在用：几个视图、几张表指着它、最近什么时候被直接查过；一样都没有就说没看到，再写以前视图用到什么时候。悬停看是哪些 */
function UsedBy({ users, views, reads, name }: { users: string[]; views: number; reads: Reads; name: string }) {
  const others = users.length - views, facts = [[views ? `${views} 个视图` : '', others ? `${others} 张表指着它` : ''].filter(Boolean).join('、'), reads.readers.length ? reads.text : ''].filter(Boolean);
  if (!facts.length) return <Tooltip title={reads.before?.full}>
    <div className="wm-ds-when" tabIndex={0} data-testid="dataset-users" data-name={name}><Typography.Text type="secondary">没看到有人用</Typography.Text>{reads.before ? <span className="wm-ds-n">{reads.before.text}</span> : null}</div>
  </Tooltip>;
  return <Tooltip title={<span className="wm-ds-desc-full">{[...users, ...reads.readers, reads.before?.full ?? ''].filter(Boolean).join('\n')}</span>}>
    <div className="wm-ds-when" tabIndex={0} data-testid="dataset-users" data-name={name}>{facts.map((f) => <span key={f}>{f}</span>)}</div>
  </Tooltip>;
}
/** 退役、删除之前说一句：以前视图用过没有，最近还有谁在直接查它。只提醒，不拦 */
function ReadsNote({ reads, verb }: { reads: Reads; verb: string }) {
  if (!reads.recent) return <Typography.Paragraph type="secondary" className="wm-ds-note" data-testid="dataset-reads-note">{reads.before ? `${reads.before.full}。` : ''}{reads.text}。</Typography.Paragraph>;
  return <Alert type="warning" showIcon className="wm-ds-note" data-testid="dataset-reads-note" message={`最近还有人直接查它，${verb}以后就查不到了，先问一声`}
    description={<ul className="wm-ds-blockers">{reads.readers.slice(0, 5).map((r) => <li key={r}>{r}</li>)}{reads.readers.length > 5 ? <li>还有 {reads.readers.length - 5} 个</li> : null}</ul>} />;
}

type LifecycleParams = { readonly bench: string; readonly target: Target; readonly reads: Reads; readonly onChanged: () => Promise<void>; readonly onSubmitted: (op: SubmittedOperation) => void };

export function DatasetLifecycleDialog({ state, dialog }: { state: DialogState<LifecycleParams>; dialog: RegisteredDialog<LifecycleParams> }) {
  if (!state.open || !state.params) return null;
  const { bench, target } = state.params;
  return <LifecycleDialog key={`${target.action}:${target.name}`} {...state.params} onClose={dialog.close} />;
}

function LifecycleDialog({ bench, target, reads, onClose, onChanged, onSubmitted }: { bench: string; target: Target; reads: Reads; onClose: () => void; onChanged: () => Promise<void>; onSubmitted: (op: SubmittedOperation) => void }) {
  const { message } = App.useApp();
  const { action, name } = target, text = ACTION_TEXT[action];
  const [pre, setPre] = useState<Precheck | null>(null);
  const [preErr, setPreErr] = useState('');
  const [checking, setChecking] = useState(true);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const opId = useRef('');
  const precheck = useCallback(async () => {
    setChecking(true); setPre(null); setPreErr(''); setErr('');
    const r = await datasetLifecyclePost(bench, name, action, 'precheck');
    const p = r.status === 200 ? asPrecheck(r.body) : null;
    setChecking(false);
    if (p) { setPre(p); opId.current = newOperationId(crypto.getRandomValues(new Uint8Array(16))); setNow(Date.now()); }
    else setPreErr(r.status === 200 ? '预检应答不完整，稍后再试' : lifecycleError(r.status, r.body));
  }, [bench, name, action]);
  useEffect(() => { void precheck(); }, [precheck]);
  useEffect(() => {
    if (!pre?.ticket) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [pre]);

  const left = pre?.ticket && pre.expires_at ? ticketLeft(pre.expires_at, now) : null;
  const problem = pre?.ticket ? reasonProblem(reason) : '';
  const confirm = async () => {
    if (!pre?.ticket || !left || problem || busy) return;
    setBusy(true); setErr('');
    const r = await datasetLifecyclePost(bench, name, action, 'confirm', { ticket: pre.ticket, confirm_name: name, reason: reason.trim(), operation_id: opId.current });
    setBusy(false);
    if (r.status === 200) {
      onSubmitted({ operationId: opId.current, dataset: name, action, outcome: 'ok' });
      onClose();
      void message.success(`「${name}」${text.done}`);
      await onChanged();
      return;
    }
    if (r.status === 0) {
      onSubmitted({ operationId: opId.current, dataset: name, action, outcome: 'unknown' });
      onClose();
      await onChanged();
      void message.warning(UNKNOWN_RESULT_TEXT, 8);
      return;
    }
    // 凭据只能用一次：确认被拒后旧凭据不再可用，要重新预检
    setPre((p) => (p ? { ...p, ticket: null, expires_at: null } : p));
    setErr(lifecycleError(r.status, r.body));
  };

  const footer = [
    <Button key="cancel" onClick={onClose} disabled={busy}>取消</Button>,
    ...(!checking && (!pre?.ticket || !left) ? [<Button key="again" onClick={() => void precheck()} data-testid="lifecycle-recheck">重新预检</Button>] : []),
    ...(pre?.ticket && left ? [<Button key="ok" type="primary" danger={action === 'retire'} loading={busy} disabled={!!problem} onClick={() => void confirm()} data-testid="lifecycle-confirm">确认{text.verb}</Button>] : []),
  ];
  return (
    <Modal open title={`${text.verb}数据集「${name}」`} onCancel={busy ? undefined : onClose} maskClosable={false} footer={footer} width={640} destroyOnHidden data-testid="lifecycle-dialog">
      {checking ? <Skeleton active paragraph={{ rows: 3 }} /> : null}
      {preErr ? <Alert type="error" showIcon message={preErr} data-testid="lifecycle-precheck-error" /> : null}
      {pre ? (
        <>
          <Descriptions size="small" column={2} bordered className="wm-ds-summary" items={[
            { key: 'name', label: '数据集', children: <Typography.Text code>{pre.dataset}</Typography.Text> },
            { key: 'title', label: '名称', children: pre.title || '—' },
            { key: 'rows', label: '行数', children: <span data-testid="lifecycle-rows">{pre.rows}</span> },
            { key: 'bytes', label: '占用', children: bytesText(pre.bytes) },
          ]} />
          {action === 'retire' ? <Typography.Paragraph type="secondary" className="wm-ds-note">退役是先收起来：读不到、写不进，数据、列和名字都留着，位置也还占着，随时可以恢复。想腾出位置，直接用「删除…」，删掉的也找得回来。</Typography.Paragraph> : <Typography.Paragraph type="secondary" className="wm-ds-note">恢复后数据集回到普通列表，原数据和列定义不变；视图和报告绑定不会自动改回来。</Typography.Paragraph>}
          {action === 'retire' && !pre.blockers.length ? <ReadsNote reads={reads} verb="退役" /> : null}
          {pre.blockers.length ? (
            <Alert type="warning" showIcon message={`有 ${pre.blockers.length} 项阻断，现在不能${text.verb}`} data-testid="lifecycle-blockers"
              description={<ul className="wm-ds-blockers">{pre.blockers.map((b, i) => <li key={i} data-testid="lifecycle-blocker" data-kind={b.kind}>{blockerText(b)}</li>)}</ul>} />
          ) : null}
          {pre.ticket && left ? (
            <div className="wm-ds-confirm">
              <Typography.Text type="secondary" data-testid="lifecycle-ticket-left">确认凭据 {left} 后失效，只能用一次</Typography.Text>
              <ReasonPick options={action === 'retire' ? REASONS.retire : REASONS.unretire} label={`为什么${text.verb}（会留在审计记录里）`} disabled={busy} onChange={setReason} testId="lifecycle-reason" />
            </div>
          ) : null}
          {pre.expires_at !== null && !left && !pre.blockers.length ? <Alert type="info" showIcon message="确认凭据已过期，请重新预检" data-testid="lifecycle-expired" /> : null}
        </>
      ) : null}
      {err ? <Alert type="error" showIcon message={err} className="wm-ds-err" data-testid="lifecycle-error" /> : null}
    </Modal>
  );
}

/**
 * 删除数据集（#1439 §2）：属主在这里确认。空集没有阻断也不发票，直接删；非空集预检发一张绑行数的一次性票，
 * 勾一下「看过了」后带票删。删前服务端自动留快照，删错了在「已删除」里找回。
 */
type DropParams = { bench: string; name: string; reads: Reads; onChanged: () => Promise<void> };

export function DatasetDropDialog({ state, dialog }: { state: DialogState<DropParams>; dialog: RegisteredDialog<DropParams> }) {
  if (!state.open || !state.params) return null;
  return <DropDialog key={state.params.name} {...state.params} onClose={dialog.close} />;
}

function DropDialog({ bench, name, reads, onClose, onChanged }: { bench: string; name: string; reads: Reads; onClose: () => void; onChanged: () => Promise<void> }) {
  const { message } = App.useApp();
  const [pre, setPre] = useState<Precheck | null>(null);
  const [preErr, setPreErr] = useState('');
  const [checking, setChecking] = useState(true);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const precheck = useCallback(async () => {
    setChecking(true); setPre(null); setPreErr(''); setErr(''); setSure(false);
    const r = await datasetDropPrecheck(bench, name);
    const p = r.status === 200 ? asPrecheck(r.body) : null;
    setChecking(false);
    if (p) { setPre(p); setNow(Date.now()); }
    else setPreErr(r.status === 200 ? '预检应答不完整，稍后再试' : dropError(r.status, r.body));
  }, [bench, name]);
  useEffect(() => { void precheck(); }, [precheck]);
  useEffect(() => {
    if (!pre?.ticket) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [pre]);
  const left = pre?.ticket && pre.expires_at ? ticketLeft(pre.expires_at, now) : null;
  // 非空集要票；空集没有票。两样都要先勾「看过了」（防点错行），预检重做一次就要重新勾
  const needsTicket = !!pre && pre.rows > 0;
  const problem = !pre ? '' : needsTicket && !left ? '确认票已失效，请重新预检' : sure ? '' : '先勾上面那一格';
  const remove = async () => {
    const p = pre;
    if (!p || busy || problem || p.blockers.length) return;
    // 非空集必须有没过期的票；空集不需要票
    if (needsTicket && (!p.ticket || !left)) return;
    setBusy(true); setErr('');
    const r = await datasetDrop(bench, name, needsTicket ? p.ticket ?? undefined : undefined);
    setBusy(false);
    if (r.status === 200) {
      onClose();
      void message.success(`已删除数据集「${name}」，删错了在「已删除」里找回`);
      await onChanged();
      return;
    }
    if (r.status === 0) {
      onClose();
      await onChanged();
      void message.warning('没收到删除结果，可能已经办成了。已刷新清单，请先核对', 8);
      return;
    }
    // 票只能用一次：被拒后旧票不再可用，要重新预检
    setPre((p) => (p ? { ...p, ticket: null, expires_at: null } : p));
    setErr(dropError(r.status, r.body));
  };
  const footer = [
    <Button key="cancel" onClick={onClose} disabled={busy}>取消</Button>,
    ...(!checking && pre && !pre.blockers.length && (!needsTicket || (!pre.ticket || !left)) ? [<Button key="again" onClick={() => void precheck()} data-testid="drop-recheck">重新预检</Button>] : []),
    ...(pre && !pre.blockers.length && (!needsTicket || (pre.ticket && left)) ? [<Button key="ok" type="primary" danger loading={busy} disabled={!!problem} onClick={() => void remove()} data-testid="drop-confirm">确认删除</Button>] : []),
  ];
  return (
    <Modal open title={`删除数据集「${name}」`} onCancel={busy ? undefined : onClose} maskClosable={false} footer={footer} width={640} destroyOnHidden data-testid="drop-dialog">
      {checking ? <Skeleton active paragraph={{ rows: 3 }} /> : null}
      {preErr ? <Alert type="error" showIcon message={preErr} data-testid="drop-precheck-error" /> : null}
      {pre ? (
        <>
          <Descriptions size="small" column={2} bordered className="wm-ds-summary" items={[
            { key: 'name', label: '数据集', children: <Typography.Text code>{pre.dataset}</Typography.Text> },
            { key: 'title', label: '名称', children: pre.title || '—' },
            { key: 'rows', label: '行数', children: <span data-testid="drop-rows">{pre.rows}</span> },
            { key: 'bytes', label: '占用', children: bytesText(pre.bytes) },
          ]} />
          <Typography.Paragraph type="secondary" className="wm-ds-note">删除后腾出一个数据集名额，页面和读写入口都不再有它。删之前会自动留一份，删错了在「已删除」里找回。</Typography.Paragraph>
          {pre.blockers.length ? null : <ReadsNote reads={reads} verb="删除" />}
          {pre.blockers.length ? (
            <Alert type="warning" showIcon message={`有 ${pre.blockers.length} 项阻断，现在不能删除`} data-testid="drop-blockers"
              description={<ul className="wm-ds-blockers">{pre.blockers.map((b, i) => <li key={i} data-testid="drop-blocker" data-kind={b.kind}>{blockerText(b)}</li>)}</ul>} />
          ) : null}
          {!pre.blockers.length ? (
            <div className="wm-ds-confirm">
              {needsTicket && left ? <Typography.Text type="secondary" data-testid="drop-ticket-left">确认票 {left} 后失效，只能用一次</Typography.Text> : null}
              <Checkbox checked={sure} disabled={busy} onChange={(e) => setSure(e.target.checked)} data-testid="drop-sure">看过了，删除「{pre.title || name}」{pre.rows > 0 ? `和里面的 ${pre.rows} 行` : ''}</Checkbox>
            </div>
          ) : null}
          {needsTicket && pre.expires_at !== null && !left ? <Alert type="info" showIcon message="确认票已过期，请重新预检" data-testid="drop-expired" /> : null}
        </>
      ) : null}
      {err ? <Alert type="error" showIcon message={err} className="wm-ds-err" data-testid="drop-error" /> : null}
    </Modal>
  );
}


/** #1456 B：退回到快照。快照清单是读（snapshot-list）；退回复用现有 snapshot-restore 授权（write），服务端退回前自动留 before-restore 快照（bench-store-core restore）。本对话框只照应答显示，不改回退语义。 */
type RestoreParams = { readonly bench: string; readonly dataset: ActiveDataset; readonly onChanged: () => Promise<void> };

export function DatasetRestoreSnapshotDialog({ state, dialog }: { state: DialogState<RestoreParams>; dialog: RegisteredDialog<RestoreParams> }) {
  if (!state.open || !state.params) return null;
  const { bench, dataset } = state.params;
  return <RestoreDialog key={JSON.stringify([bench, dataset.name, dataset.version])} {...state.params} onClose={dialog.close} />;
}

function RestoreDialog({ bench, dataset, onClose, onChanged }: { bench: string; dataset: ActiveDataset; onClose: () => void; onChanged: () => Promise<void> }) {
  const { message } = App.useApp();
  const name = dataset.name;
  const [snaps, setSnaps] = useState<ReturnType<typeof asSnapshots>>(null);
  const [err, setErr] = useState('');
  const [reason, setReason] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await getDatasetSnapshots(bench, name);
      if (!alive) return;
      const list = asSnapshots(r.body);
      if (r.status === 200 && list) setSnaps(list);
      else setErr(restoreSnapshotError(r.status, r.body));
    })();
    return () => { alive = false; };
  }, [bench, name]);
  const reasonBad = reason.trim() === '';
  const doRestore = async () => {
    if (picked === null || reasonBad || busy) return;
    setBusy(true); setErr('');
    const r = await datasetRestoreSnapshot(bench, picked, reason.trim());
    setBusy(false);
    if (r.status === 200) { message.success(restoreSuccess(picked, r.body)); onChanged(); onClose(); }
    else {
      setErr(r.status === 403 ? '没有退回快照的授权（bench-store.snapshot-restore）' : restoreSnapshotError(r.status, r.body));
      if (r.status === 409) {
        const refreshed = await getDatasetSnapshots(bench, name);
        if (refreshed.status === 200) setSnaps(asSnapshots(refreshed.body));
        setPicked(null);
      }
    }
  };
  return (
    <Modal open title={`退回数据集「${dataset.title || name}」到快照`} onCancel={busy ? undefined : onClose} maskClosable={false} width={640} destroyOnHidden footer={[
      <Button key="cancel" disabled={busy} onClick={onClose}>取消</Button>,
      <Button key="ok" type="primary" danger loading={busy} disabled={picked === null || reasonBad} onClick={() => void doRestore()} data-testid="restore-confirm">退回</Button>,
    ]} data-testid="restore-dialog">
      {snaps === null && !err ? <Skeleton active /> : null}
      {err ? <Alert type="error" showIcon message={err} data-testid="restore-error" /> : null}
      {snaps !== null && snaps.length === 0 ? <Alert type="info" showIcon message="这个数据集现在没有任何快照，没有可退回的点。之前谁写过它、为什么没有快照，写在写入应答里（rollback_note）。要留退回点，先在台页做一次手工快照。" data-testid="restore-empty" /> : null}
      {snaps !== null && snaps.length > 0 ? (
        <>
          <Typography.Paragraph type="secondary" className="wm-ds-note">退回会把数据整份换回快照那时的样子；退回前数据集有数据时，服务端会自动留一份「退回前」快照，退错了可以再退回来。退回前数据集为空时，不会留这份快照。只读快照号、留的原因、行数和时间，内容预览请走查询。</Typography.Paragraph>
          <Table<NonNullable<typeof snaps>[number]> rowKey="id" size="small" pagination={false} dataSource={snaps} locale={{ emptyText: <Empty description="没有快照" /> }} columns={[
            { title: '', width: 40, render: (_: unknown, r: { id: number; rollback_ready?: boolean }) => <input type="radio" aria-label={`选快照 ${String(r.id)}`} disabled={r.rollback_ready === false} checked={picked === r.id} onChange={() => setPicked(r.id)} data-testid={`restore-pick-${String(r.id)}`} /> },
            { title: '快照号', dataIndex: 'id', width: 90, render: (v: number) => <Typography.Text code>{v}</Typography.Text> },
            { title: '留快照的原因', dataIndex: 'reason', render: (value: string, row: { rollback_ready?: boolean }) => value === 'before-write' ? (row.rollback_ready ? '可回滚写入前' : '可回滚写入前（已失效）') : value },
            { title: '行数', dataIndex: 'row_count', width: 90, align: 'right' as const },
            { title: '时间', dataIndex: 'at', width: 170, render: (v: number) => new Date(v).toLocaleString() },
          ]} />
          <div style={{ marginTop: 12 }}>
            <ReasonPick options={REASONS.rollback} label="为什么退回（记入台账）" max={300} disabled={busy} onChange={setReason} testId="restore-reason" />
          </div>
        </>
      ) : null}
    </Modal>
  );
}

/** #1456 第三片：撤销一个写入批次。能不能撤由服务端在读接口里判（can_undo），这里只照应答出按钮；
 *  真正的核对（前像在不在、目标行有没有被后来的批次改过）在 POST …/undo 的事务里再做一遍。理由必填，记入台账。 */
type UndoParams = { readonly bench: string; readonly dataset: ActiveDataset; readonly write: DatasetWrite; readonly onChanged: () => Promise<void> };

export function DatasetUndoWriteDialog({ state, dialog }: { state: DialogState<UndoParams>; dialog: RegisteredDialog<UndoParams> }) {
  if (!state.open || !state.params) return null;
  const { bench, dataset, write } = state.params;
  return <UndoDialog key={JSON.stringify([bench, dataset.name, write.id])} {...state.params} onClose={dialog.close} />;
}

function UndoDialog({ bench, dataset, write, onClose, onChanged }: UndoParams & { onClose: () => void }) {
  const { message } = App.useApp();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [err, setErr] = useState('');
  const reasonBad = reason.trim() === '';
  const undo = async () => {
    // 同步防重入：连点两下只发一次 POST
    if (pending.current || reasonBad) return;
    pending.current = true;
    setBusy(true); setErr('');
    try {
      const r = await undoDatasetWrite(bench, dataset.name, write.id, reason.trim());
      if (r.status === 200) {
        onClose();
        void message.success(`已撤销「${dataset.title || dataset.name}」的批次 #${write.id}`);
        await onChanged();
        return;
      }
      if (r.status === 0) {
        onClose();
        await onChanged();
        void message.warning('没收到撤销结果，可能已经办成了。已刷新清单，请先核对', 8);
        return;
      }
      setErr(undoError(r.status, r.body));
    } finally { pending.current = false; setBusy(false); }
  };
  return (
    <Modal open title={`撤销「${dataset.title || dataset.name}」的批次 #${write.id}`} onCancel={busy ? undefined : onClose} maskClosable={false} width={640} destroyOnHidden data-testid="undo-dialog"
      footer={[
        <Button key="cancel" onClick={onClose} disabled={busy}>算了</Button>,
        <Button key="ok" type="primary" danger loading={busy} disabled={reasonBad} onClick={() => void undo()} data-testid="undo-confirm">撤销本批</Button>,
      ]}>
      <Descriptions size="small" column={2} bordered className="wm-ds-summary" items={[
        { key: 'op', label: '写入方式', children: opText(write.op) },
        { key: 'rows', label: '行数', children: <span data-testid="undo-rows">{write.rows}</span> },
        { key: 'actor', label: '提交人', children: write.actor },
        { key: 'at', label: '提交时间', children: new Date(write.at).toLocaleString() },
        ...(write.note ? [{ key: 'note', label: '当时说明', span: 2, children: write.note }] : []),
      ]} />
      <Typography.Paragraph type="secondary" className="wm-ds-note">撤销会把这一批改过的行整批恢复成写入前的样子（新插入的行删掉，改过的行改回原值）。只撤这一批：后来的批次照常保留；后来的批次改过这批里的行时，服务端会拒绝。撤销本身也记入台账，理由必填。</Typography.Paragraph>
      <div className="wm-ds-confirm">
        <ReasonPick options={REASONS.undo} label="为什么撤销（会留在审计记录里）" max={300} disabled={busy} onChange={setReason} testId="undo-reason" />
      </div>
      {err ? <Alert type="error" showIcon message={err} className="wm-ds-err" data-testid="undo-error" /> : null}
    </Modal>
  );
}

type DescribeParams = { readonly bench: string; readonly dataset: ActiveDataset; readonly onChanged: () => Promise<void> };

export function DatasetDescribeDialog({ state, dialog }: { state: DialogState<DescribeParams>; dialog: RegisteredDialog<DescribeParams> }) {
  if (!state.open || !state.params) return null;
  const { bench, dataset } = state.params;
  return <DescribeDialog key={JSON.stringify([bench, dataset.name, dataset.version])} {...state.params} onClose={dialog.close} />;
}

function DescribeDialog({ bench, dataset, onClose, onChanged }: { bench: string; dataset: ActiveDataset; onClose: () => void; onChanged: () => Promise<void> }) {
  const { message } = App.useApp();
  const [text, setText] = useState(dataset.description);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ text: string; stale: boolean } | null>(null);
  const area = useRef<TextAreaRef>(null);
  const problem = descriptionProblem(text);
  const addHint = (hint: string) => {
    const el = area.current?.resizableTextArea?.textArea;
    const next = insertHint(text, el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length, hint);
    setText(next.text); setFailed(null);
    window.setTimeout(() => { el?.focus(); el?.setSelectionRange(next.cursor, next.cursor); }, 0);
  };
  const save = async () => {
    if (busy || problem) return;
    if (text.trim() === dataset.description) return onClose();
    setBusy(true); setFailed(null);
    const r = await putDatasetDescription(bench, dataset.name, { description: text.trim(), base: dataset.version });
    setBusy(false);
    if (r.status !== 200) return setFailed(describeError(r.status, r.body));
    onClose();
    void message.success('说明已保存');
    await onChanged();
  };
  const refresh = async () => { onClose(); await onChanged(); };
  return (
    <Modal open title={`数据集「${dataset.title || dataset.name}」的说明`} onCancel={busy ? undefined : onClose} maskClosable={false} width={640} destroyOnHidden data-testid="describe-dialog"
      footer={[
        <Button key="cancel" onClick={onClose} disabled={busy}>取消</Button>,
        ...(failed?.stale ? [<Button key="refresh" type="primary" onClick={() => void refresh()} data-testid="describe-refresh">刷新</Button>]
          : [<Button key="ok" type="primary" loading={busy} disabled={!!problem} onClick={() => void save()} data-testid="describe-save">保存</Button>]),
      ]}>
      <div className="wm-ds-confirm">
        <div className="wm-ds-hints">{DESCRIPTION_HINTS.map((h) => <Button key={h} type="link" size="small" disabled={busy} onClick={() => addHint(h)} data-testid="describe-hint">{h}</Button>)}</div>
        <div className="wm-ds-counted"><Input.TextArea ref={area} value={text} onChange={(e) => { setText(e.target.value); setFailed((f) => (f?.stale ? f : null)); }} aria-label="数据集说明" disabled={busy}
          count={{ show: true, max: DESCRIPTION_MAX, strategy: (v) => v.trim().length }} autoSize={{ minRows: 5, maxRows: 12 }} data-testid="describe-text" /></div>
        <Typography.Text type="secondary">从别的台复制来的数据，请写明来源台和复制时间，并注明是一次性快照还是跟随更新。</Typography.Text>
        {!text.trim() && dataset.description ? <Typography.Text type="warning" data-testid="describe-clearing">保存后这个数据集将显示为待补说明</Typography.Text> : null}
        {problem ? <Typography.Text type="danger" data-testid="describe-problem">{problem}</Typography.Text> : null}
        {failed ? <Alert type="error" showIcon message={failed.text} data-testid="describe-error" /> : null}
      </div>
    </Modal>
  );
}

export default function BenchDatasets() {
  const { bench = '' } = useParams();
  const [s, setS] = useState<Load<ActiveDataset[]>>({ phase: 'loading' });
  const [retirement, setRetirement] = useState<Reload<RetiredLists>>({ phase: 'loading' });
  const loadVersion = useRef(0);
  const { show: showLifecycle, close: closeLifecycle } = useDialog<LifecycleParams>('dataset-lifecycle');
  const canAccessLifecycle = retirement.phase === 'ok';
  useEffect(() => {
    if (!canAccessLifecycle) closeLifecycle();
  }, [canAccessLifecycle, closeLifecycle]);
  useEffect(() => () => closeLifecycle(), [bench, closeLifecycle]);
  const { show: showDescription, close: closeDescription } = useDialog<DescribeParams>('dataset-describe');
  useEffect(() => () => closeDescription(), [bench, closeDescription]);
  const { show: showDrop, close: closeDrop } = useDialog<DropParams>('dataset-drop');
  const mayDelete = retirement.phase === 'ok' && retirement.data.canDescribe && retirement.data.canDrop;
  useEffect(() => () => closeDrop(), [bench, closeDrop]);
  useEffect(() => { if (!mayDelete) closeDrop(); }, [mayDelete, closeDrop]);
  const { show: showClear, close: closeClear } = useDialog<ClearParams>('dataset-clear');
  useEffect(() => () => closeClear(), [bench, closeClear]);
  useEffect(() => { if (!mayDelete) closeClear(); }, [mayDelete, closeClear]);
  const { show: showRestore, close: closeRestore } = useDialog<RestoreParams>('dataset-restore-snapshot');
  useEffect(() => () => closeRestore(), [bench, closeRestore]);
  const canRestore = retirement.phase === 'ok' && retirement.data.canRestoreSnapshot;
  useEffect(() => {
    if (!canRestore) closeRestore();
  }, [canRestore, closeRestore]);
  const { show: showUndo, close: closeUndo } = useDialog<UndoParams>('dataset-undo-write');
  useEffect(() => () => closeUndo(), [bench, closeUndo]);
  // #1456 第三片：最近写入。选中的数据集变了就读它的写入清单；读不到显示一句说法，不显示成「没有写入」
  // 一次只看一块（属主 2026-12-24 的 OA 规范）：在用的、最近写入、已退役、已删除、查回执；没有的、不归他的不出按钮
  const got = retirement.phase === 'ok' ? retirement.data : retirement.phase === 'loading' ? retirement.was ?? null : null;
  const parts = [
    { key: 'active', label: '在用', n: s.phase === 'ok' ? s.data.length : undefined }, { key: 'writes', label: '最近写入' },
    ...(got ? [{ key: 'retired', label: '已退役', n: got.retired.length }] : []),
    ...(got?.dropped.length ? [{ key: 'dropped', label: '已删除', n: got.dropped.length }] : []),
    ...(got ? [{ key: 'receipt', label: '查回执' }] : []),
  ];
  const [part, toPart] = usePart(parts, 'active');
  const asked = useSearchParams()[0].get('v') ?? part;
  const [picked, setPicked] = useState('');
  const [idleOnly, setIdleOnly] = useState(false);
  const [ticked, setTicked] = useState<string[]>([]);
  useEffect(() => setTicked([]), [bench]);
  const [writes, setWrites] = useState<{ phase: 'loading' } | { phase: 'ok'; list: DatasetWrite[] } | { phase: 'error'; text: string }>({ phase: 'loading' });
  const [writesTick, setWritesTick] = useState(0);
  const pickedDataset = s.phase === 'ok' ? s.data.find((d) => d.name === picked) ?? null : null;
  useEffect(() => {
    if (s.phase !== 'ok') return;
    if (!pickedDataset) { const first = s.data[0]; if (first) setPicked(first.name); return; }
  }, [s, pickedDataset]);
  useEffect(() => {
    if (part !== 'writes') return;
    if (!pickedDataset) { setWrites({ phase: 'ok', list: [] }); return; }
    let alive = true;
    setWrites({ phase: 'loading' });
    void (async () => {
      const r = await getDatasetWrites(bench, pickedDataset.name);
      if (!alive) return;
      const list = r.status === 200 ? asWrites(r.body) : null;
      if (list) setWrites({ phase: 'ok', list });
      else setWrites({ phase: 'error', text: r.status === 200 ? '读到的内容不完整，稍后再试' : lifecycleError(r.status, r.body) });
    })();
    return () => { alive = false; };
  }, [bench, part, pickedDataset, writesTick]);
  const [lastOp, setLastOp] = useState<SubmittedOperation | null>(null);
  const [opInput, setOpInput] = useState('');
  const [receiptState, setReceiptState] = useState<ReceiptLoad>({ phase: 'idle' });
  const receiptGuard = useRef(createReceiptLookupGuard());
  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setRetirement((old) => ({ phase: 'loading', was: old.phase === 'ok' ? old.data : old.phase === 'loading' ? old.was : undefined }));
    await Promise.all([
      getBenchDatasets(bench).then((response) => {
        if (version !== loadVersion.current) return;
        const list = response.status === 200 ? asActive(response.body) : null;
        if (list) setS({ phase: 'ok', data: list });
        else setS({ phase: 'error', text: response.status === 200 ? '读到的内容不完整，稍后再试' : lifecycleError(response.status, response.body) });
      }),
      getRetiredDatasets(bench).then((response) => {
        if (version !== loadVersion.current) return;
        const retired = response.status === 200 ? asRetired(response.body) : null;
        if (retired) setRetirement({ phase: 'ok', data: { retired, dropped: asDropped(response.body), usage: asUsage(response.body), reads: asReads(response.body), at: Date.now(), canDescribe: mayDescribe(response.body), canDrop: mayDrop(response.body), canRestoreSnapshot: mayRestoreSnapshot(response.body) } });
        else setRetirement({ phase: 'error', text: response.status === 200 ? '读到的内容不完整，稍后再试' : lifecycleError(response.status, response.body) });
      }),
    ]);
  }, [bench]);
  useEffect(() => {
    const guard = receiptGuard.current;
    guard.cancel();
    const saved = readLastOperation(bench, typeof window !== 'undefined' ? window.sessionStorage : null);
    setS({ phase: 'loading' });
    setLastOp(saved);
    setOpInput(saved?.operationId ?? '');
    setReceiptState({ phase: 'idle' });
    setRetirement({ phase: 'loading' });
    void load();
    return () => { guard.cancel(); loadVersion.current++; };
  }, [bench, load]);
  useEffect(() => subscribeAdminToken(() => { void load(); }), [load]);
  const canEditDescription = retirement.phase === 'ok' && retirement.data.canDescribe;
  useEffect(() => {
    if (!canEditDescription) closeDescription();
  }, [canEditDescription, closeDescription]);

  const lookupReceipt = useCallback(async (raw?: string) => {
    const id = (raw ?? opInput).trim();
    const prob = operationIdProblem(id);
    if (prob) { receiptGuard.current.cancel(); setReceiptState({ phase: 'error', text: prob }); return; }
    const token = receiptGuard.current.start(bench);
    setOpInput(id);
    setReceiptState({ phase: 'loading' });
    const r = await getDatasetOperationReceipt(bench, id, token.signal);
    if (!receiptGuard.current.isCurrent(token)) return;
    if (r.status === 200) {
      const parsed = asOperationReceipt(r.body, bench);
      if (parsed) setReceiptState({ phase: 'ok', receipt: parsed });
      else setReceiptState({ phase: 'error', text: '回执内容不完整，稍后再试' });
      return;
    }
    setReceiptState({ phase: 'error', text: receiptError(r.status, r.body) });
  }, [bench, opInput]);

  const onSubmitted = useCallback((op: SubmittedOperation) => {
    receiptGuard.current.cancel();
    writeLastOperation(bench, op, typeof window !== 'undefined' ? window.sessionStorage : null);
    setLastOp(op);
    setOpInput(op.operationId);
    setReceiptState({ phase: 'idle' });
  }, [bench]);

  const header = { title: TITLE, detail: bench, wide: true as const };
  const rereading = retirement.phase === 'loading';
  // 地址里要看的那一块，等第二份读到才知道有没有：先等着，不拿「在用」顶一下再换掉
  if (s.phase === 'loading' || (rereading && !got && asked !== part)) return <WmPage {...header}><Skeleton active /></WmPage>;
  if (s.phase === 'error') return <WmPage {...header}><Alert type="error" showIcon message={s.text} data-testid="datasets-error" /></WmPage>;
  const active = s.data;
  const { usage, reads, at, canDescribe, canDrop, canRestoreSnapshot } = retirement.phase === 'ok'
    ? retirement.data : { usage: null, reads: asReads(null), at: 0, canDescribe: false, canDrop: false, canRestoreSnapshot: false };
  const { retired, dropped } = got ?? { retired: [], dropped: [] };
  const readsOf = (name: string): Reads => ({ ...readsText(reads, name, at), before: usage ? beforeText(usage, name, at) : null });
  const open = (action: LifecycleAction, d: { name: string; title: string }) => showLifecycle({ bench, target: { action, name: d.name, title: d.title }, reads: readsOf(d.name), onChanged: load, onSubmitted });
  const slots = usage ? slotsText(usage, canDrop) : null;
  /** 从在用清单里点「最近改动」：直接看这张表的写入 */
  const seeWrites = (name: string) => { setPicked(name); toPart('writes'); };
  const idle = usage ? active.filter((d) => !usersText(usage, d.name).length && !readsOf(d.name).recent) : [];
  const shown = usage && idleOnly ? idle : active;
  // 勾选后一次删多个：视图、别的数据集用着的勾不上（服务端也不会放行）；只算眼前看得见的，筛掉的不跟着删
  const canClear = canDescribe && canDrop && !!usage;
  const inUse = (d: ActiveDataset): boolean => !!usage && usersText(usage, d.name).length > 0;
  const can = canClear ? shown.filter((d) => !inUse(d)) : [];
  const picks = can.filter((d) => ticked.includes(d.name));
  const clear = () => showClear({ bench, onChanged: load, items: picks.map((d) => ({ ...d, readers: readsOf(d.name).recent ? readsOf(d.name).readers : [] })).sort((a, b) => Number(b.readers.length > 0) - Number(a.readers.length > 0)) });
  const opProblem = operationIdProblem(opInput);
  const receiptLoading = receiptState.phase === 'loading';
  return (
    <WmPage {...header} content={<Typography.Paragraph type="secondary" className="wm-ds-intro">视图、报告还用着的，退役不了也删不掉；别的数据集指着它的，删不掉。先改掉用它的地方。</Typography.Paragraph>}
      extra={<Button onClick={() => { setS({ phase: 'loading' }); void load(); }} data-testid="datasets-refresh">刷新</Button>}>
      {lastOp ? (
        <Alert
          type={lastOp.outcome === 'ok' ? 'success' : 'warning'}
          showIcon
          className="wm-ds-last-op"
          data-testid="datasets-last-op"
          message={lastOp.outcome === 'ok'
            ? <>已提交{ACTION_TEXT[lastOp.action].verb}数据集「{lastOp.dataset}」，操作号 <Typography.Text code data-testid="last-op-id">{lastOp.operationId}</Typography.Text></>
            : <>确认{ACTION_TEXT[lastOp.action].verb}「{lastOp.dataset}」未收到应答，操作号 <Typography.Text code data-testid="last-op-id">{lastOp.operationId}</Typography.Text>（未自动重发，请先查询回执核对）</>}
          action={<Button size="small" loading={receiptLoading} disabled={receiptLoading} onClick={() => { toPart('receipt'); void lookupReceipt(lastOp.operationId); }} data-testid="last-op-lookup">查询回执</Button>}
        />
      ) : null}
      <Parts parts={parts} value={part} onChange={toPart} label="看哪一块" testId="datasets-part" />
      {part === 'active' ? <section className="wm-ds-section" data-testid="datasets-active">
        {slots?.full ? <Alert type="warning" showIcon className="wm-ds-slots" message={slots.text} data-testid="datasets-slots" />
          : slots ? <Typography.Paragraph type="secondary" className="wm-ds-slots" data-testid="datasets-slots">{slots.text}</Typography.Paragraph> : null}
        {canClear || (usage && idle.length) ? <div className="wm-ds-bar">
          {idle.length ? <Checkbox checked={idleOnly} onChange={(e) => setIdleOnly(e.target.checked)} data-testid="datasets-idle-only">只看没人用的（{idle.length}）</Checkbox> : null}
          {picks.length ? <Button danger onClick={clear} data-testid="datasets-clear">删除选中的 {picks.length} 个…</Button> : canClear ? <Typography.Text type="secondary">不用的勾上，可以一次删掉</Typography.Text> : null}
          {/* 表头那个勾只管眼前这一页；一页放不下的，这里一下勾全 */}
          {can.length > PAGE_SIZE ? <Button type="link" onClick={() => setTicked(picks.length < can.length ? can.map((d) => d.name) : [])} data-testid="datasets-all">{picks.length < can.length ? `全勾上（${can.length}）` : '都不勾'}</Button> : null}
        </div> : null}
        {usage && idleOnly ? <Typography.Paragraph type="secondary" className="wm-ds-note" data-testid="datasets-idle-note">{idleNote(reads, at)}</Typography.Paragraph> : null}
        <Table rowKey="name" size="middle" pagination={paging(shown.length)} dataSource={shown} scroll={{ x: canDescribe ? DATASET_TABLE_MIN_WIDTH.activeDescribe : DATASET_TABLE_MIN_WIDTH.active }} locale={{ emptyText: <Empty description="这个台没有在用的数据集" /> }}
          rowSelection={canClear ? { columnWidth: 36, selectedRowKeys: picks.map((d) => d.name), onChange: (keys) => setTicked(keys.map(String)), getCheckboxProps: (d) => ({ disabled: inUse(d), name: d.name }) } : undefined} columns={[
          { title: '数据集', dataIndex: 'name', width: 220, render: (v: string, d: ActiveDataset) => <div className="wm-ds-name">{d.title ? <span>{d.title}</span> : null}<Typography.Text code>{v}</Typography.Text></div> },
          { title: '说明', dataIndex: 'description', ellipsis: { showTitle: false }, render: (v: string, d: ActiveDataset) => v
            ? <Tooltip title={<span className="wm-ds-desc-full">{v}</span>}><span tabIndex={0} data-testid="dataset-desc" data-name={d.name}>{descriptionFirstLine(v)}</span></Tooltip>
            : <Tag color="warning" data-testid="dataset-desc-missing" data-name={d.name}>待补说明</Tag> },
          { title: '行数', dataIndex: 'rows', width: 70, align: 'right' as const, sorter: (a: ActiveDataset, b: ActiveDataset) => (a.rows ?? 0) - (b.rows ?? 0), render: (v: number | null) => (v === null ? '—' : v.toLocaleString()) },
          { title: '最近改动', dataIndex: 'updatedAt', width: 108, sorter: (a: ActiveDataset, b: ActiveDataset) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0), render: (v: number | null, d: ActiveDataset) => (v
            ? <button type="button" className="wm-ds-when" title={`${d.updatedBy ? `${d.updatedBy} 改的，` : ''}点开看这张表最近的写入`} onClick={() => seeWrites(d.name)} data-testid="dataset-see-writes" data-name={d.name}><span className="wm-ds-day">{new Date(v).toLocaleDateString()}</span><span>{d.updatedBy}</span></button> : '—') },
          ...(usage ? [{ title: '谁在用', key: 'users', width: 112, render: (_: unknown, d: ActiveDataset) => <UsedBy users={usersText(usage, d.name)} views={usage.users.get(d.name)?.views.length ?? 0} reads={readsOf(d.name)} name={d.name} /> }] : []),
          { title: '', key: 'op', width: canDescribe ? 310 : 180, align: 'right' as const, fixed: 'right' as const, render: (_: unknown, d: ActiveDataset) => <Space>
            {canDescribe && d.version >= 1 ? <Button size="small" onClick={() => showDescription({ bench, dataset: d, onChanged: load })} data-testid="dataset-describe" data-name={d.name}>编辑说明</Button> : null}
            {canRestoreSnapshot ? <Button size="small" onClick={() => showRestore({ bench, dataset: d, onChanged: load })} data-testid="dataset-restore-snapshot" data-name={d.name}>退回快照…</Button> : null}
            {canAccessLifecycle ? <Button size="small" onClick={() => open('retire', d)} data-testid="dataset-retire" data-name={d.name}>退役…</Button> : null}
            {/* #1439 §2 删除入口放在「能编辑说明」这一档：这一档操作列本来就留了 200 宽（#1287 窄屏契约按 canDescribe 两档算），删除按钮不另加宽 */}
            {canDescribe && canDrop ? <Button size="small" onClick={() => showDrop({ bench, name: d.name, reads: readsOf(d.name), onChanged: load })} data-testid="dataset-drop" data-name={d.name}>删除…</Button> : null}
          </Space> },
        ]} />
      </section> : null}
      {part === 'writes' ? <section className="wm-ds-section" data-testid="datasets-writes">
        <Typography.Paragraph type="secondary" className="wm-ds-note">每个数据集最近的写入批次，新的在前。能撤的批次在这一行「撤销本批」：撤销只回退这一批改过的行，理由必填并记入台账。别人提交的批次只有台管理员能撤。</Typography.Paragraph>
        {active.length ? (
          <div className="wm-ds-receipt-bar wm-ds-writes-bar">
            <Select value={pickedDataset?.name ?? active[0]?.name} onChange={(v) => setPicked(v)} className="wm-ds-writes-pick" data-testid="writes-pick" options={active.map((d) => ({ value: d.name, label: d.title ? `${d.title}（${d.name}）` : d.name }))} />
            <Button loading={writes.phase === 'loading'} onClick={() => setWritesTick((t) => t + 1)} data-testid="writes-refresh">刷新</Button>
          </div>
        ) : null}
        {writes.phase === 'error' ? <Alert type="error" showIcon message={writes.text} data-testid="writes-error" /> : null}
        {writes.phase === 'ok' ? (
          <Table<DatasetWrite> rowKey="id" size="small" pagination={paging(writes.list.length)} dataSource={writes.list} scroll={{ x: 760 }} data-testid="writes-table" locale={{ emptyText: <Empty description="这个数据集还没有写入记录" /> }} columns={[
            { title: '批次', dataIndex: 'id', width: 90, render: (v: number) => <Typography.Text code data-testid="write-id">#{v}</Typography.Text> },
            { title: '方式', dataIndex: 'op', width: 120, render: (v: string) => opText(v) },
            { title: '行数', dataIndex: 'rows', width: 80, align: 'right' as const },
            { title: '提交人', dataIndex: 'actor', width: 160, ellipsis: true },
            { title: '时间', dataIndex: 'at', width: 170, render: (v: number) => new Date(v).toLocaleString() },
            { title: '说明', key: 'note', width: 200, ellipsis: true, render: (_: unknown, r: DatasetWrite) => {
              const gone = emptiedText(r);
              return gone ? <Tooltip title={gone.full}><span tabIndex={0} data-testid="write-emptied" data-write={String(r.id)}>{gone.text}</span></Tooltip>
                : <span data-testid="write-note">{r.undo_of !== null ? undoLine(r) : (r.note || '—')}</span>;
            } },
            { title: '', key: 'op', width: 150, align: 'right' as const, fixed: 'right' as const, render: (_: unknown, r: DatasetWrite) => (r.can_undo
              ? <Button size="small" danger onClick={() => showUndo({ bench, dataset: pickedDataset!, write: r, onChanged: async () => { setWritesTick((t) => t + 1); await load(); } })} data-testid="write-undo" data-write={String(r.id)}>撤销本批…</Button>
              : <Tooltip title={undoBlockedText(r)}><Typography.Text type="secondary" data-testid="write-undo-blocked" data-write={String(r.id)} data-why={r.undo_blocked ?? ''}>{r.undo_blocked === 'undone' ? '已撤销' : '不可撤'}</Typography.Text></Tooltip>) },
          ]} />
        ) : null}
      </section> : null}
      {retirement.phase === 'error' ? <Alert type="warning" showIcon message={retirement.text} data-testid="datasets-retired-error" /> : null}
      {part === 'retired' ? <section className="wm-ds-section" data-testid="datasets-retired">
        <Table rowKey="name" size="middle" loading={rereading} pagination={paging(retired.length)} dataSource={retired} scroll={{ x: DATASET_TABLE_MIN_WIDTH.retired }} locale={{ emptyText: <Empty description="没有已退役的数据集" /> }} columns={[
          { title: '数据集', dataIndex: 'name', width: 190, render: (v: string, d: RetiredDataset) => <div className="wm-ds-name">{d.title ? <span>{d.title}</span> : null}<Typography.Text code>{v}</Typography.Text></div> },
          { title: '为什么退役', dataIndex: 'reason', ellipsis: { showTitle: false }, render: (v: string, d: RetiredDataset) => (v
            ? <Tooltip title={<span className="wm-ds-desc-full">{v}</span>}><span tabIndex={0} data-testid="retired-reason" data-name={d.name}>{descriptionFirstLine(v)}</span></Tooltip> : '—') },
          { title: '行数', dataIndex: 'row_count', width: 76, align: 'right' as const, render: (v: number) => v.toLocaleString() },
          { title: '占用', dataIndex: 'data_bytes', width: 84, align: 'right' as const, render: (v: number) => bytesText(v) },
          { title: '什么时候退的', dataIndex: 'at', width: 160, sorter: (a: RetiredDataset, b: RetiredDataset) => (a.at ?? 0) - (b.at ?? 0), render: (v: number | null, d: RetiredDataset) => (v
            ? <div className="wm-ds-when" data-testid="retired-when" data-name={d.name}><Tooltip title={new Date(v).toLocaleString()}><span tabIndex={0}>{new Date(v).toLocaleDateString()}</span></Tooltip><Typography.Text type="secondary" ellipsis={{ tooltip: d.by }}>{d.by}</Typography.Text></div> : '—') },
          { title: '', key: 'op', width: 80, align: 'right' as const, fixed: 'right' as const, render: (_: unknown, d: RetiredDataset) => <Button size="small" onClick={() => open('restore', d)} data-testid="dataset-restore" data-name={d.name}>恢复…</Button> },
        ]} />
      </section> : null}
      {part === 'dropped' ? <DroppedDatasets bench={bench} list={dropped} loading={rereading} onChanged={load} /> : null}
      {part === 'receipt' ? <section className="wm-ds-section" data-testid="datasets-receipt">
        <Typography.Paragraph type="secondary" className="wm-ds-note">确认请求未收到应答或需复核历史操作时，可按操作号只读查询已提交回执（不消耗确认凭据，不重发写入）。</Typography.Paragraph>
        <div className="wm-ds-receipt-bar">
          <Input value={opInput} onChange={(e) => setOpInput(e.target.value)} onPressEnter={() => { if (!opProblem && !receiptLoading) void lookupReceipt(); }} placeholder="输入操作号（如 op-...）" autoComplete="off" spellCheck={false} data-testid="receipt-op-id" />
          <Button type="primary" loading={receiptLoading} disabled={!!opProblem || receiptLoading} onClick={() => void lookupReceipt()} data-testid="receipt-lookup">查询回执</Button>
        </div>
        {receiptState.phase === 'error' ? <Alert type="error" showIcon message={receiptState.text} className="wm-ds-err" data-testid="receipt-error" /> : null}
        {receiptState.phase === 'ok' ? (
          <Descriptions size="small" column={2} bordered className="wm-ds-summary wm-ds-receipt-box" data-testid="receipt-result" items={[
            { key: 'op', label: '操作号', children: <Typography.Text code>{receiptState.receipt.operation_id}</Typography.Text> },
            { key: 'action', label: '动作', children: ACTION_TEXT[receiptState.receipt.action].verb },
            { key: 'dataset', label: '数据集', children: <Typography.Text code>{receiptState.receipt.dataset}</Typography.Text> },
            { key: 'state', label: '提交时状态', children: receiptState.receipt.state === 'retired' ? '已退役（提交时点）' : '在用（提交时点）' },
            { key: 'rev', label: '提交修订', children: receiptState.receipt.revision },
            { key: 'gen', label: '代次核对', children: receiptState.receipt.current_generation ? <Tag color="success">当前代次</Tag> : <Tag color="default">非当前代次</Tag> },
            { key: 'actor', label: '执行人', children: receiptState.receipt.actor },
            { key: 'at', label: '提交时间', children: receiptTimeText(receiptState.receipt.at) },
            { key: 'reason', label: '理由', span: 2, children: receiptState.receipt.reason || '—' },
          ]} />
        ) : null}
      </section> : null}

    </WmPage>
  );
}
