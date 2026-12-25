/** 设置页「个人令牌」（#1063）：签发（名字、能做的事、台、有效期）、原文只显示一次、清单看最近使用、撤销。
 *  原文只放在这个组件的状态里：不进地址、不进本地存储、不打日志；点「我已保存」或离开页面就没了。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Card, Checkbox, Input, Modal, Radio, Skeleton, Space, Table, Tag, Typography } from 'antd';
import { KeyOutlined } from '@ant-design/icons';
import { listBenchViews } from '../api';
import { issuePersonalToken, listPersonalTokens, revokePersonalToken, type SourceResult } from '../personal-tokens-api';
import {
  ASSISTANT_NOTE, HTTPS_GUIDANCE, SURFACE_DENIED_HERE, personalTokenSurfaceHere, NAME_HINT, NAME_MAX, ONE_TIME_NOTE, SCOPE_NOTE, limitsOf, scopesOf, actionProblem, benchesLabel, draftProblem, expiryLabel, issueBody, issuedOf, lastUsedLabel, listProblem,
  dayChoices, needsBench, newDraft, scopesLabel, stateTag, tokenState, tokensOf, type Limits, type ScopeDef, type TokenRow,
} from '../personal-tokens-view';
import { useDialog } from '../cordis-shell/ShellContext';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan';
import PickFew from './PickFew';
import { useRecent } from './Recent';

type BenchOption = { slug: string; title: string };
type IssueParams = {
  benches: BenchOption[] | null;
  scopes: ScopeDef[];
  limits: Limits;
  issuing: boolean;
  /** 已经用过的名字 */
  taken: string[];
  requestIssue: (body: object) => Promise<SourceResult | undefined>;
  onIssued: (name: string, token: string) => void;
};

type RevokeParams = { name: string; revoke: () => Promise<void> };

const TONE: Record<string, string> = { success: 'success', warning: 'warning', default: 'default' };

export default function PersonalTokensCard() {
  const [list, setList] = useState<SourceResult | null>(null);
  const [benches, setBenches] = useState<BenchOption[] | null>(null);
  const { open, params, show, close, update } = useDialog<IssueParams>('personal-token-issue');
  const revokeDialog = useDialog<RevokeParams>('personal-token-revoke');
  const closeRevoke = revokeDialog.close;
  const [issuing, setIssuing] = useState(false);
  const issueInFlight = useRef(false);
  const [err, setErr] = useState<string | null>(null);
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  const now = Date.now();

  const reload = () => {
    if (!personalTokenSurfaceHere()) { setList(SURFACE_DENIED_HERE); return; }
    void listPersonalTokens().then(setList);
  };
  useEffect(reload, []);
  useEffect(() => () => closeRevoke(), [closeRevoke]);
  useEffect(() => () => close(), [close]);
  useEffect(() => {
    if (open && params && (params.benches !== benches || params.issuing !== issuing)) {
      update({ ...params, benches, issuing });
    }
  }, [open, params, benches, issuing, update]);
  useEffect(() => {
    if (!open || benches) return;
    void listBenchViews().then((r) => {
      const raw = r.body && typeof r.body === 'object' ? (r.body as { benches?: unknown }).benches : null;
      setBenches((Array.isArray(raw) ? raw : []).filter((b): b is { slug: string; title: string } => !!b && typeof b.slug === 'string').map((b) => ({ slug: b.slug, title: typeof b.title === 'string' && b.title ? b.title : b.slug })));
    });
  }, [open, benches]);

  const ok = !!list && list.status >= 200 && list.status < 300;
  const tokens = useMemo(() => (ok ? tokensOf(list?.body, now) : []), [ok, list]); // eslint-disable-line react-hooks/exhaustive-deps
  const titles = useMemo(() => new Map((benches ?? []).map((b) => [b.slug, b.title])), [benches]);
  const problem = listProblem(list);
  const scopes = useMemo(() => scopesOf(list?.body), [list]);
  const limits = useMemo(() => limitsOf(list?.body), [list]);
  const requestIssue = async (body: object) => {
    if (issueInFlight.current) return;
    issueInFlight.current = true;
    setIssuing(true);
    try {
      return await issuePersonalToken(body);
    } finally {
      issueInFlight.current = false;
      setIssuing(false);
    }
  };
  const openIssue = () => {
    setErr(null);
    show({ benches, limits, scopes, issuing, taken: tokens.map((t) => t.name), requestIssue, onIssued: (name, token) => {
      setFresh({ name, token });
      reload();
    } });
  };
  const revoke = async (t: TokenRow) => {
    setErr(null);
    const r = await revokePersonalToken(t.id);
    const bad = actionProblem(r);
    if (bad) setErr(bad);
    reload();
  };

  const columns = [
    { title: '名字', key: 'name', render: (_: unknown, t: TokenRow) => <span data-testid="pt-name">{t.name}{t.assistant && <Tag className="wm-ml-2" data-testid="pt-assistant">助理代办</Tag>}</span> },
    { title: '能做的事', key: 'scopes', render: (_: unknown, t: TokenRow) => scopesLabel(t, scopes) },
    { title: '台', key: 'benches', render: (_: unknown, t: TokenRow) => benchesLabel(t, titles) },
    { title: '期限', key: 'expiry', render: (_: unknown, t: TokenRow) => expiryLabel(t, now) },
    { title: '最近使用', key: 'used', render: (_: unknown, t: TokenRow) => <span data-testid="pt-last-used">{lastUsedLabel(t)}</span> },
    { title: '状态', key: 'state', render: (_: unknown, t: TokenRow) => { const s = stateTag(t, now); return <Tag color={TONE[s.tone]} data-testid="pt-state">{s.text}</Tag>; } },
    { title: '', key: 'op', render: (_: unknown, t: TokenRow) => tokenState(t, now) === 'revoked' ? null : (
      <Button size="small" danger data-testid="pt-revoke" onClick={() => revokeDialog.show({ name: t.name, revoke: () => revoke(t) })}>撤销</Button>) },
  ];

  return (
    <Card title={<span><KeyOutlined /> 个人令牌</span>} className="wm-w-full wm-pt-card" data-testid="pt-card"
      extra={ok ? <Button type="primary" size="small" data-testid="pt-new" onClick={openIssue}>签发令牌</Button> : null}>
      <Typography.Paragraph type="secondary">在终端里用属主身份办事（wm user …），不借已登录的浏览器。{SCOPE_NOTE}</Typography.Paragraph>
      {problem?.text !== HTTPS_GUIDANCE && <Typography.Paragraph type="secondary" data-testid="pt-https-note">{HTTPS_GUIDANCE}</Typography.Paragraph>}
      {fresh && (
        <Alert className="wm-acc-alert" type="success" showIcon data-testid="pt-fresh"
          message={<span>「{fresh.name}」的令牌：<Typography.Text code copyable data-testid="pt-fresh-token">{fresh.token}</Typography.Text></span>}
          description={<span>{ONE_TIME_NOTE}</span>}
          action={<Button size="small" data-testid="pt-fresh-done" onClick={() => setFresh(null)}>我已保存</Button>} />
      )}
      {err && <Alert className="wm-acc-alert" type="warning" showIcon closable message={err} onClose={() => setErr(null)} data-testid="pt-err" />}
      {problem ? <Alert type={problem.type} showIcon message={problem.text} data-testid="pt-problem" />
        : <Table rowKey="id" size="small" loading={!list} dataSource={tokens} columns={columns} pagination={false} locale={{ emptyText: '还没有签过个人令牌' }} data-testid="pt-list" />}
    </Card>
  );
}

export function PersonalTokenRevokeDialog({ state, dialog }: {
  state: DialogState<RevokeParams>;
  dialog: RegisteredDialog<RevokeParams>;
}) {
  if (!state.open || !state.params) return null;
  return <PersonalTokenRevokeForm {...state.params} onClose={dialog.close} />;
}

function PersonalTokenRevokeForm({ name, revoke, onClose }: RevokeParams & { onClose: () => void }) {
  const pending = useRef(false);
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const confirm = async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await revoke();
      if (active.current) onClose();
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };
  return <Modal open title={`撤销「${name}」？`} okText="撤销" cancelText="算了"
    onCancel={() => { if (!pending.current) onClose(); }} onOk={confirm} confirmLoading={busy}
    closable={!busy} maskClosable={!busy} keyboard={!busy}
    okButtonProps={{ danger: true, 'data-testid': 'pt-confirm-revoke' }}>
    <p data-testid="pt-revoke-warning">撤销后用它的请求立刻失败，不能恢复。</p>
  </Modal>;
}

export function PersonalTokenIssueDialog({ state, dialog }: {
  state: DialogState<IssueParams>;
  dialog: RegisteredDialog<IssueParams>;
}) {
  if (!state.open || !state.params) return null;
  return <PersonalTokenIssueForm {...state.params} onClose={dialog.close} />;
}

function PersonalTokenIssueForm({ benches, scopes, limits, issuing, taken, requestIssue, onIssued, onClose }: IssueParams & { onClose: () => void }) {
  const [draft, setDraft] = useState(() => newDraft(limits, taken, scopes));
  const recent = useRecent();
  const [issueErr, setIssueErr] = useState<string | null>(null);
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const closeForm = () => {
    active.current = false;
    onClose();
  };
  const draftErr = draftProblem(draft, limits);
  /** 最近开过的排在前面，按打开的先后 */
  const recentAt = (b: { slug: string; title: string }) => (recent ?? []).findIndex((x) => x.name === b.title || x.path.split('/')[2] === b.slug);

  const issue = async () => {
    if (draftErr || issuing) return;
    setIssueErr(null);
    const r = await requestIssue(issueBody(draft, scopes));
    if (!r || !active.current) return;
    const bad = actionProblem(r);
    const got = bad ? null : issuedOf(r.body);
    if (!got) {
      setIssueErr(bad ?? '签发的应答里没有令牌，没签成；请重试。');
      return;
    }
    onIssued(draft.name.trim(), got.token);
    closeForm();
  };

  return (
    <Modal open title="签发个人令牌" width={640} onCancel={closeForm} destroyOnClose footer={[
      ...(draftErr ? [<Typography.Text key="say" type="secondary" className="wm-foot-say" data-testid="pt-draft-problem">{draftErr}</Typography.Text>] : []),
      <Button key="cancel" onClick={closeForm}>算了</Button>,
      <Button key="ok" type="primary" disabled={!!draftErr} loading={issuing} onClick={() => void issue()} data-testid="pt-issue">签发</Button>,
    ]}>
      <Space direction="vertical" className="wm-w-full">
        {issueErr && <Alert type="warning" showIcon message={issueErr} data-testid="pt-issue-err" />}
        <span>哪几个台{needsBench(draft.scopes) ? '' : '（只有报告维度时可以不选）'}</span>
        {benches ? <PickFew many options={benches.map((b) => ({ value: b.slug, label: b.title }))} first={benches.filter((b) => recentAt(b) >= 0).sort((a, b) => recentAt(a) - recentAt(b)).map((b) => b.slug)}
          value={draft.benches} onChange={(v) => setDraft({ ...draft, benches: v })} label="哪几个台" rest="别的台" testId="pt-draft-benches" /> : <Skeleton.Button active size="small" />}
        <span>能做的事</span>
        <Checkbox.Group data-testid="pt-draft-scopes" value={draft.scopes} onChange={(v) => setDraft({ ...draft, scopes: v as string[] })}
          options={scopes.map((s) => ({ value: s.key, label: s.description ? s.label + '（' + s.description + '）' : s.label }))} />
        <span>有效期</span>
        <Radio.Group data-testid="pt-draft-days" value={draft.days} onChange={(e) => setDraft({ ...draft, days: Number(e.target.value) })} options={dayChoices(limits).map((d) => ({ value: d, label: `${d} 天` }))} />
        <Checkbox data-testid="pt-draft-assistant" checked={draft.assistant} onChange={(e) => setDraft({ ...draft, assistant: e.target.checked })}>交给团队助理代办</Checkbox>
        {draft.assistant && <Typography.Text type="secondary" data-testid="pt-draft-assistant-note">{ASSISTANT_NOTE}</Typography.Text>}
        <span>名字</span>
        <Input data-testid="pt-draft-name" value={draft.name} maxLength={NAME_MAX} placeholder={NAME_HINT} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      </Space>
    </Modal>
  );
}
