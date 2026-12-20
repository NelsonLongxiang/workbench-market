/** 设置页「代办委托」（#1107 D1）：把自己的一部分权限托给分给本人、标了助理的席位——列、签、撤。
 *  只认你本人的登录；这一片不发令牌（凭据怎么拿由裁定另定），所以页面上没有任何原文要存。
 *  候选席位来自 GET /api/teams/mine 里 assistant === true 的成员；这里只是页面插件，不碰 shell-registry（#1108 方案 A：换外壳时整页接手）。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Checkbox, Modal, Popconfirm, Select, Space, Table, Tag, Typography } from 'antd';

import { SafetyCertificateOutlined } from '@ant-design/icons';
import { getMyTeams, listBenchViews } from '../api';
import { issuePersonalDelegation, listPersonalDelegations, revokePersonalDelegation, type SourceResult } from '../personal-delegations-api';
import {
  SELF_ONLY_NOTE, actionProblem, benchesLabel, candidateSeats, dayChoices, delegationRowOf, delegationsOf, draftProblem, expiryLabel, rowSeatLabel,
  issueBody, limitsOf, listProblem, needsBenches, newDraft, noSeatProblem, scopesLabel, scopesOf, seatLabel, stateNote, stateTag, type CandidateSeat, type DelegationRow, type DelegationState,
} from '../personal-delegations-view';

import { useDialog } from '../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';

type IssueParams = {
  benches: { slug: string; title: string }[] | null;
  candidates: CandidateSeat[];
  scopes: ReturnType<typeof scopesOf>;
  limits: ReturnType<typeof limitsOf>;
  issuing: boolean;
  requestIssue: (body: NonNullable<ReturnType<typeof issueBody>>) => Promise<SourceResult | undefined>;
};

type RevokeParams = { seat: string; revoke: () => Promise<void> };

export function PersonalDelegationRevokeDialog({ state, dialog }: { state: DialogState<RevokeParams>; dialog: RegisteredDialog<RevokeParams> }) {
  return state.open && state.params ? <RevokeConfirmation {...state.params} close={dialog.close} /> : null;
}

function RevokeConfirmation({ seat, revoke, close }: RevokeParams & { close: () => void }) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try { await revoke(); }
    finally { close(); }
  }
  return <Modal open title="撤销这条委托？" okText="撤销" cancelText="算了" closable={false} maskClosable={false} keyboard={!busy}
    confirmLoading={busy} cancelButtonProps={{ disabled: busy }} okButtonProps={{ danger: true, 'data-testid': 'pd-revoke-confirm' }}
    onCancel={() => { if (!pending.current) close(); }} onOk={submit}>
    <p>助理席位：{seat}</p>
    <p>撤销后这个席位立刻失去你托给它的权限，不能恢复。</p>
  </Modal>;
}


const TONE: Record<string, string> = { success: 'success', warning: 'warning', default: 'default' };
/** 签成功的应答就是委托本身（服务端 viewOf）；读一行回来只为确认，不存 */
const issuedRow = (body: unknown) => delegationRowOf(body);

export default function PersonalDelegationsCard() {
  const [list, setList] = useState<SourceResult | null>(null);
  const [mine, setMine] = useState<SourceResult | null>(null);
  const [benches, setBenches] = useState<{ slug: string; title: string }[] | null>(null);
  const { open, params, show, close, update } = useDialog<IssueParams>('personal-delegation-issue');
  const [issuing, setIssuing] = useState(false);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  /** 签没成的原因说在对话框里（对话框盖着卡片） */
  const revokeDialog = useDialog<RevokeParams>('personal-delegation-revoke');
  const closeRevoke = revokeDialog.close;
  useEffect(() => () => closeRevoke(), [closeRevoke]);

  const now = Date.now();

  const reload = () => { void listPersonalDelegations().then(setList); };
  useEffect(reload, []);
  useEffect(() => () => close(), [close]);
  useEffect(() => {
    if (open && params && (params.benches !== benches || params.issuing !== issuing)) {
      update({ ...params, benches, issuing });
    }
  }, [open, params, benches, issuing, update]);
  useEffect(() => { void getMyTeams().then(setMine); }, []);
  useEffect(() => {
    if (!open || benches) return;
    void listBenchViews().then((r) => {
      const raw = r.body && typeof r.body === 'object' ? (r.body as { benches?: unknown }).benches : null;
      setBenches((Array.isArray(raw) ? raw : []).filter((b): b is { slug: string; title: string } => !!b && typeof b.slug === 'string').map((b) => ({ slug: b.slug, title: typeof b.title === 'string' && b.title ? b.title : b.slug })));
    });
  }, [open, benches]);

  const ok = !!list && list.status >= 200 && list.status < 300;
  const rows = useMemo(() => (ok ? delegationsOf(list?.body, now) : []), [ok, list]); // eslint-disable-line react-hooks/exhaustive-deps
  const titles = useMemo(() => new Map((benches ?? []).map((b) => [b.slug, b.title])), [benches]);
  const problem = listProblem(list);
  const scopes = useMemo(() => scopesOf(list?.body), [list]);
  const limits = useMemo(() => limitsOf(list?.body), [list]);
  const candidates = useMemo(() => (mine && mine.status >= 200 && mine.status < 300 ? candidateSeats(mine.body) : []), [mine]);
  const noSeat = useMemo(() => (ok && !candidates.length ? noSeatProblem(mine) : null), [ok, candidates.length, mine]); // eslint-disable-line react-hooks/exhaustive-deps
  const requestIssue: IssueParams['requestIssue'] = async (body) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setIssuing(true);
    try {
      const result = await issuePersonalDelegation(body);
      if (!actionProblem(result) && issuedRow(result.body)) reload();
      return result;
    } finally {
      inFlight.current = false;
      setIssuing(false);
    }
  };
  const openIssue = () => {
    setErr(null);
    show({ benches, candidates, scopes, limits, issuing, requestIssue });
  };
  const revoke = async (row: DelegationRow) => {
    setBusy('revoke:' + row.id); setErr(null);
    const r = await revokePersonalDelegation(row.id);
    setBusy(null);
    const bad = actionProblem(r);
    if (bad) setErr(bad);
    reload();
  };

  const columns = [
    { title: '助理席位', key: 'seat', render: (_: unknown, x: { row: DelegationRow }) => <span data-testid="pd-seat">{rowSeatLabel(x.row, candidates)}</span> },
    { title: '能做的事', key: 'scopes', render: (_: unknown, x: { row: DelegationRow }) => scopesLabel(x.row.scopes, scopes) },
    { title: '台', key: 'benches', render: (_: unknown, x: { row: DelegationRow }) => benchesLabel(x.row.benches, titles) || '—' },
    { title: '期限', key: 'expiry', render: (_: unknown, x: { row: DelegationRow; status: DelegationState }) => expiryLabel(x.row, x.status, now) },
    {
      title: '状态', key: 'state', render: (_: unknown, x: { row: DelegationRow; status: DelegationState }) => {
        const s = stateTag(x.status); const note = stateNote(x.status);
        return <span><Tag color={TONE[s.tone]} data-testid="pd-state">{s.text}</Tag>{note && <Typography.Text type="secondary" className="wm-caption" data-testid="pd-state-note">{note}</Typography.Text>}</span>;
      },
    },
    {
      title: '', key: 'op', render: (_: unknown, x: { row: DelegationRow; status: DelegationState }) => x.status !== 'active' ? null : (
        <Button size="small" danger loading={busy === 'revoke:' + x.row.id} data-testid="pd-revoke"
          onClick={() => revokeDialog.show({ seat: rowSeatLabel(x.row, candidates), revoke: () => revoke(x.row) })}>撤销</Button>),
    },
  ];

  return (
    <Card title={<span><SafetyCertificateOutlined /> 代办委托</span>} className="wm-w-full wm-pt-card" data-testid="pd-card"
      extra={ok && candidates.length ? <Button type="primary" size="small" data-testid="pd-new" onClick={openIssue}>签委托</Button> : null}>
      <Typography.Paragraph type="secondary" data-testid="pd-note">{SELF_ONLY_NOTE}委托的权限不超过你现在能做的；你或席位的情况变了，它当场失效。</Typography.Paragraph>
      {err && <Alert className="wm-acc-alert" type="warning" showIcon closable message={err} onClose={() => setErr(null)} data-testid="pd-err" />}
      {problem ? <Alert type={problem.type} showIcon message={problem.text} data-testid="pd-problem" />
        : <Table rowKey="id" size="small" loading={!list} dataSource={rows} columns={columns} pagination={false}
            // 没有助理席位时，下一步只在下面的提示里说一次；清单空行只说是什么
            locale={{ emptyText: '还没有签过委托' }} data-testid="pd-list" />}
      {ok && noSeat && !problem && (
        <Alert className="wm-acc-alert" type="info" showIcon message={noSeat.text} data-testid="pd-no-seat"
          description={noSeat.hint ? <span data-testid="pd-no-seat-hint">{noSeat.hint}</span> : undefined} />
      )}

    </Card>
  );
}

export function PersonalDelegationIssueDialog({ state, dialog }: {
  state: DialogState<IssueParams>;
  dialog: RegisteredDialog<IssueParams>;
}) {
  if (!state.open || !state.params) return null;
  return <PersonalDelegationIssueForm {...state.params} onClose={dialog.close} />;
}

function PersonalDelegationIssueForm({ benches, candidates, scopes, limits, issuing, requestIssue, onClose }: IssueParams & { onClose: () => void }) {
  const [draft, setDraft] = useState(() => newDraft(limits));
  const [issueErr, setIssueErr] = useState<string | null>(null);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const close = () => {
    active.current = false;
    onClose();
  };
  const draftErr = draftProblem(draft, candidates, limits);
  const issue = async () => {
    if (draftErr || issuing) return;
    const body = issueBody(draft, candidates, scopes);
    if (!body) return;
    setIssueErr(null);
    const result = await requestIssue(body);
    if (!result || !active.current) return;
    const problem = actionProblem(result);
    if (problem || !issuedRow(result.body)) {
      setIssueErr(problem ?? '签发的应答里没有委托，没签成；请重试。');
      return;
    }
    close();
  };

  return (
    <Modal open title="签代办委托" okText="签" cancelText="算了" onCancel={close} onOk={issue} destroyOnClose
      okButtonProps={{ disabled: !!draftErr, loading: issuing, 'data-testid': 'pd-issue' }}>
      <Space direction="vertical" className="wm-w-full">
        {issueErr && <Alert type="warning" showIcon message={issueErr} data-testid="pd-issue-err" />}
        <span>签给哪个助理席位</span>
        <Select className="wm-w-full" data-testid="pd-draft-seat" value={draft.seat || undefined} placeholder="选你的助理席位"
          options={candidates.map((c) => ({ value: c.key, label: seatLabel(c) }))} onChange={(v) => setDraft({ ...draft, seat: v as string })} />
        <span>能做的事</span>
        <Checkbox.Group data-testid="pd-draft-scopes" value={draft.scopes} onChange={(v) => setDraft({ ...draft, scopes: v as string[] })}
          options={scopes.map((s) => ({ value: s.key, label: s.description ? s.label + '（' + s.description + '）' : s.label }))} />
        {(!draft.scopes.length || needsBenches(draft.scopes)) && <>
          <span>台</span>
          <Select mode="tags" className="wm-w-full" data-testid="pd-draft-benches" loading={!benches} value={draft.benches}
            placeholder="选台或输台标识（委托按台给）" onChange={(v) => setDraft({ ...draft, benches: v })} options={(benches ?? []).map((b) => ({ value: b.slug, label: b.title }))} tokenSeparators={[',', ' ']} />
        </>}
        <span>期限（天）</span>
        <Select className="wm-w-full" data-testid="pd-draft-days" value={draft.days} options={dayChoices(limits).map((d) => ({ value: d, label: d + ' 天' }))} onChange={(v) => setDraft({ ...draft, days: v as number })} />
        {draftErr && <Typography.Text type="secondary" data-testid="pd-draft-problem">{draftErr}</Typography.Text>}
      </Space>
    </Modal>
  );
}