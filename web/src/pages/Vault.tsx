import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useDialog } from '../cordis-shell/ShellContext.tsx';
import type { DialogState, RegisteredDialog } from '../cordis-shell/dialog-plan.ts';
import dayjs from 'dayjs';
import { Alert, App, Button, Card, Descriptions, Drawer, Empty, Form, Input, InputNumber, Modal, Progress, Result, Select, Space, Spin, Switch, Tabs, Tag, Tooltip, Typography, theme } from 'antd';
import { ProTable, type ProColumns } from '@ant-design/pro-components';
import { CopyOutlined, DeleteOutlined, EditOutlined, UndoOutlined, EyeInvisibleOutlined, EyeOutlined, LockOutlined, PlusOutlined, StarFilled, ThunderboltOutlined, UnlockOutlined } from '@ant-design/icons';
import { VAULT_KINDS, VaultError, vaultApi, type MasterCheck, type Strength, type VaultEntry, type VaultEvent, type VaultHealth, type VaultKind, type VaultStats, type VaultStatus, type VaultSummary } from '../vault-api';
import { adminActive, subscribeAdminToken } from '../admin-token';
import { DESIGN_TOKENS as T } from '../design-tokens';
import { paging } from '../paging';
import WmPage from '../components/WmPage';
import RowActions from '../components/RowActions';
import type { VaultEntryTrashParams } from './vault/VaultEntryTrashDialog';
import RelTime from '../components/RelTime';
import type { VaultTrashPurgeParams } from './vault/VaultTrashPurgeDialog';

/** 凭据库（融合 dsh-vault）：读写都要管理员（口令或站内管理员）；与 DSH 插件共用同一个加密库文件 */
const KIND_LABEL: Record<VaultKind, string> = { login: '登录', ssh: 'SSH', 'api-key': 'API Key', secret: 'Secret', oauth: 'OAuth', cookie: 'Cookie 会话', card: '银行卡', custom: '自定义' };
const KIND_COLOR: Record<VaultKind, string> = { login: 'blue', ssh: 'geekblue', 'api-key': 'purple', secret: 'magenta', oauth: 'cyan', cookie: 'gold', card: 'volcano', custom: 'default' };
/** 每类条目在表单里展示哪些字段（其余字段保留但不显示） */
const KIND_FIELDS: Record<VaultKind, (keyof VaultEntry)[]> = {
  login: ['username', 'email', 'phone', 'password', 'url', 'otpSecret'],
  ssh: ['host', 'port', 'username', 'password', 'privateKey'],
  'api-key': ['apiKey', 'secret', 'url'],
  secret: ['secret', 'url'],
  oauth: ['accessToken', 'refreshToken', 'expiresAt', 'url'],
  cookie: ['url'],
  card: ['cardHolder', 'cardNumber', 'cardExpiry', 'cardCvv'],
  custom: ['username', 'password', 'secret', 'url'],
};
const FIELD_LABEL: Partial<Record<keyof VaultEntry, string>> = {
  username: '用户名', email: '邮箱', phone: '手机', password: '密码', url: '网址', otpSecret: 'TOTP 密钥', host: '主机', port: '端口',
  privateKey: 'SSH 私钥', apiKey: 'API Key', secret: 'Secret', accessToken: 'Access Token', refreshToken: 'Refresh Token', expiresAt: '过期时间',
  cardHolder: '持卡人', cardNumber: '卡号', cardExpiry: '有效期（MM/YY）', cardCvv: 'CVV', notes: '备注',
};
const SECRET_FIELDS = new Set<keyof VaultEntry>(['password', 'privateKey', 'apiKey', 'secret', 'accessToken', 'refreshToken', 'otpSecret', 'cardNumber', 'cardCvv']);
const MULTILINE = new Set<keyof VaultEntry>(['privateKey', 'accessToken', 'refreshToken']);
const C = T.colors;
const STRENGTH_COLOR: Record<Strength['verdict'], string> = { weak: C['danger-text'], fair: C['warning-text'], strong: C.success, 'very strong': C['success-text'] };
const STRENGTH_TONE: Record<Strength['verdict'], string> = { weak: 'wm-tone-danger', fair: 'wm-tone-warning', strong: 'wm-tone-success', 'very strong': 'wm-tone-success' };
const STRENGTH_LABEL: Record<Strength['verdict'], string> = { weak: '弱', fair: '一般', strong: '强', 'very strong': '很强' };
const ACTION_LABEL: Record<string, string> = { add: '新增', update: '修改', delete: '移入回收站', restore: '恢复', purge: '永久删除', read: '查看密钥', totp: '取验证码', search: '检索', switch: '切换库', merge: '合并', rollback: '回滚密码' };
const fmtTime = (ms?: number) => (ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '—');
/** 库里的时间是毫秒时间戳；RelTime 吃带时区的串 */
const rel = (ms?: number) => <RelTime value={ms ? new Date(ms).toISOString() : null} />;

export default function VaultPage() {
  const tokenSet = useSyncExternalStore(subscribeAdminToken, adminActive);
  if (!tokenSet) {
    return (
      <WmPage>
        <Result status="warning" title="凭据库只给管理员" subTitle="你是管理员的话，点侧栏底部自己的名字输入管理员口令，或者换有管理员权限的账号登录，再回到这一页。" />
      </WmPage>
    );
  }
  return <VaultBody />;
}

function VaultBody() {
  const { message } = App.useApp();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [err, setErr] = useState<string>('');
  const refreshStatus = useCallback(() => {
    vaultApi.status().then((s) => { setStatus(s); setErr(''); }).catch((e: Error) => setErr(e.message));
  }, []);
  useEffect(refreshStatus, [refreshStatus]);
  /** 任何请求回 423 → 回到解锁界面（闲置自动上锁） */
  const onError = useCallback((e: unknown) => {
    if (e instanceof VaultError && e.status === 423) { message.info('凭据库已自动锁定，请重新解锁'); refreshStatus(); return; }
    message.error((e as Error).message);
  }, [message, refreshStatus]);

  if (err) return <WmPage><Result status="error" title="无法读取凭据库状态" subTitle={err} extra={<Button onClick={refreshStatus}>重试</Button>} /></WmPage>;
  if (!status) return <WmPage><Spin /></WmPage>;
  if (status.control_only) return <WmPage><ElsewhereView host={status.host ?? ''} /></WmPage>;
  if (!status.unlocked && !status.env_password) return <UnlockView status={status} onUnlocked={refreshStatus} />;
  return <UnlockedView status={status} onLocked={refreshStatus} onError={onError} />;
}

/** 主密码放在服务器上、打开的又是平时用的地址：另配了凭据库地址的给一个按钮，没配的说清楚这里为什么看不到（不叫人去一个没有的地方） */
function ElsewhereView({ host }: { host: string }) {
  const { protocol, port } = window.location;
  return <div data-testid="vault-elsewhere">
    {host
      ? <Result status="info" title="凭据库在另一个地址" subTitle="主密码放在服务器上，不用人来解锁；平时用的这个地址还开着外站和流程正文，所以凭据不在这里显示。"
        extra={<Button type="primary" href={`${protocol}//${host}${port ? `:${port}` : ''}/vault`} data-testid="vault-elsewhere-go">去凭据库</Button>} />
      : <Result status="info" title="凭据不在这个网页上看" subTitle="主密码放在服务器上，各功能要用凭据时由服务器自己取，不用人来解锁。平时用的这个地址还开着外站和流程正文，所以凭据不在这里显示。想在网页上看或改，要先由部署的人给凭据库单独配一个地址（WM_VAULT_HOST）。" />}
  </div>;
}

function UnlockView({ status, onUnlocked }: { status: VaultStatus; onUnlocked: () => void }) {
  const { message } = App.useApp();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [check, setCheck] = useState<MasterCheck | null>(null);
  const [rejected, setRejected] = useState<string[]>([]);
  const creating = !status.exists;
  const mismatch = creating && pw2 !== '' && pw !== pw2;
  // 新建：服务端门槛实时校验（和 unlock 同一套规则）；没过不让提交
  useEffect(() => {
    setRejected([]);
    if (!creating || !pw) { setCheck(null); return; }
    const t = window.setTimeout(() => { vaultApi.masterCheck(pw).then(setCheck).catch(() => setCheck(null)); }, 250);
    return () => window.clearTimeout(t);
  }, [creating, pw]);
  const ready = !!pw && (!creating || (pw === pw2 && check?.ok === true));
  const submit = () => {
    if (!ready) return;
    setBusy(true);
    vaultApi.unlock(pw).then(() => { setPw(''); onUnlocked(); }).catch((e: Error) => {
      if (e instanceof VaultError && e.reasons?.length) setRejected(e.reasons); else message.error(e.message);
    }).finally(() => setBusy(false));
  };
  const reasons = rejected.length ? rejected : check && !check.ok ? check.reasons : [];
  return (
    <WmPage subTitle="加密保存账号、密码、TOTP、SSH、API Key 与 OAuth 令牌（dsh-vault 同款加密格式）">
      <Card className="wm-vault-unlock">
        <Space direction="vertical" size={16} className="wm-w-full">
          <Space><LockOutlined className="wm-vault-lock-ic" /><Typography.Title level={4} className="wm-m-0">{status.exists ? '凭据库已锁定' : '创建凭据库'}</Typography.Title></Space>
          <Typography.Text type="secondary">
            {creating
              ? `库文件还不存在：这次输入的主密码会用来创建新库。主密码至少 ${status.master_policy.min_length} 个字符、不能全是数字、不能是常见口令；无法找回，请妥善保管。`
              : `输入主密码解锁。主密码只保存在服务进程内存里${status.idle_lock_minutes > 0 ? `，闲置 ${status.idle_lock_minutes} 分钟后自动锁定` : ''}。`}
          </Typography.Text>
          <div>
            <Input.Password autoFocus placeholder="主密码" value={pw} onChange={(e) => setPw(e.target.value)} onPressEnter={submit} autoComplete={creating ? 'new-password' : 'current-password'} status={reasons.length ? 'error' : undefined} />
            {creating && check ? <StrengthBar s={check.strength} hint={false} /> : null}
          </div>
          {reasons.length ? (
            <Alert type="error" showIcon message={rejected.length ? '主密码不满足新建库要求，没有创建库文件' : '主密码还不满足新建库要求'} description={<ul className="wm-list-compact">{reasons.map((r) => <li key={r}>{r}</li>)}</ul>} />
          ) : null}
          {creating ? <Input.Password placeholder="再输一次主密码" value={pw2} status={mismatch ? 'error' : undefined} onChange={(e) => setPw2(e.target.value)} onPressEnter={submit} autoComplete="new-password" /> : null}
          {mismatch ? <Typography.Text type="danger">两次输入不一致</Typography.Text> : null}
          <Button type="primary" block icon={<UnlockOutlined />} loading={busy} disabled={!ready} onClick={submit}>{creating ? '创建并解锁' : '解锁'}</Button>
          {status.shared_with_dsh ? <SharedWarning /> : null}
          <Typography.Text type="secondary" className="wm-caption">库文件：<Typography.Text code>{status.path}</Typography.Text> · {status.upstream}</Typography.Text>
        </Space>
      </Card>
    </WmPage>
  );
}

/** 已有库的主密码低于新建库标准：照常可用，只提示（上游 1.10.75 还没有改主密码的功能） */
function WeakMasterNotice({ reasons }: { reasons: string[] }) {
  return (
    <Alert
      type="warning" showIcon closable className="wm-mb-3"
      message="主密码低于新标准，建议更换"
      description={`${reasons.join('；')}。库照常可用；但拿到库文件的人可以离线反复猜主密码，弱主密码撑不了多久。`
        + '当前 dsh-vault 1.10.75 还不能直接修改主密码，要换只能用强主密码新建一个库（WM_VAULT_PATH 指向新文件）再把条目搬过去。'}
    />
  );
}

/** 与 DSH 插件共用库文件时的提醒：上游插件常驻一份内存库、写盘前不重读文件，两边同时写会互相覆盖 */
function SharedWarning() {
  return <Alert type="warning" showIcon message="与 DSH 插件共用同一个库文件" description="DSH 会话进程开着时，插件写入会用它内存里的旧数据覆盖整个文件，这里新增或修改的条目会丢失。请只在一边写；在这里改完后重启 DSH 会话再用 vault_* 工具。" />;
}

const ENTRY_DIALOG = 'vault-entry-editor';
type EntryDialogParams = {
  readonly key: number;
  readonly id: string | null;
  readonly tags: string[];
  readonly onSaved: () => void;
  readonly onLocked: (error: VaultError) => void;
};

// The shared close action preserves params for animations. Drop these first.
function clearEntryDialog(update: (params: null) => void, close: () => void) {
  update(null);
  close();
}

function UnlockedView({ status, onLocked, onError }: { status: VaultStatus; onLocked: () => void; onError: (e: unknown) => void }) {
  const [tab, setTab] = useState('entries');
  const [rows, setRows] = useState<VaultSummary[]>([]);
  const [stats, setStats] = useState<VaultStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<string>('');
  const [viewId, setViewId] = useState<string | null>(null);
  const { show, close, update } = useDialog<EntryDialogParams | null>(ENTRY_DIALOG);
    const trashDialog = useDialog<VaultEntryTrashParams>('vault-entry-trash');
  const nextEdit = useRef(0);
  const closeEdit = useCallback(() => clearEntryDialog(update, close), [update, close]);
  useEffect(() => closeEdit, [closeEdit]);
  const { message } = App.useApp();
  const closeView = useCallback(() => setViewId(null), []);

  const load = useCallback(() => {
    setLoading(true);
    vaultApi.list({ ...(q ? { q } : {}), ...(kind ? { kind } : {}) }).then((r) => { setRows(r.entries); setStats(r.stats); }).catch(onError).finally(() => setLoading(false));
  }, [q, kind, onError]);
  useEffect(load, [load]);

  const lock = () => vaultApi.lock().then(onLocked).catch(onError);
  const openEdit = (id: string | null) => {
    if (!adminActive()) return;
    show({ key: ++nextEdit.current, id, tags: [...new Set(rows.flatMap((r) => r.tags ?? []))].sort(), onSaved: load, onLocked: onError });
  };

  const columns: ProColumns<VaultSummary>[] = [
    {
      title: '标题', dataIndex: 'title', width: 220,
      render: (_, r) => (
        <Space size={6}>
          {r.favorite ? <StarFilled className="wm-vault-star" /> : null}
          {r.icon ? <span>{r.icon}</span> : null}
          <Typography.Link onClick={() => setViewId(r.id)} className="wm-strong">{r.title}</Typography.Link>
        </Space>
      ),
    },
    { title: '类型', dataIndex: 'kind', width: 110, render: (_, r) => <Tag color={KIND_COLOR[r.kind ?? 'login']}>{KIND_LABEL[r.kind ?? 'login']}</Tag> },
    { title: '账号', key: 'who', width: 160, render: (_, r) => r.username || r.email || r.phone || r.cardHolder || <Typography.Text type="secondary">—</Typography.Text> },
    { title: '地址', key: 'where', width: 220, ellipsis: true, render: (_, r) => (r.host ? <Typography.Text className="wm-mono">{r.host}{r.port ? `:${r.port}` : ''}</Typography.Text> : r.url ? <Typography.Text className="wm-mono" ellipsis={{ tooltip: r.url }}>{r.url}</Typography.Text> : <Typography.Text type="secondary">—</Typography.Text>) },
    { title: '标签', dataIndex: 'tags', render: (_, r) => (r.tags?.length ? <Space size={2} wrap>{r.tags.map((x) => <Tag key={x}>{x}</Tag>)}</Space> : null) },
    { title: '2FA', dataIndex: 'hasOtp', width: 64, render: (_, r) => (r.hasOtp ? <Tag color="success">TOTP</Tag> : null) },
    { title: '更新时间', dataIndex: 'updatedAt', width: 120, render: (_, r) => rel(r.updatedAt) },
    {
      title: '操作', key: 'op', width: 110, fixed: 'right',
      render: (_, r) => (
        <RowActions
          primary={[<Button key="edit" type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(r.id)}>编辑</Button>]}
          more={[{ key: 'del', label: '移入回收站', icon: <DeleteOutlined />, danger: true, onClick: () => trashDialog.show({ entry: { id: r.id, title: r.title }, onTrashed: load, onError }) }]}
        />
      ),
    },
  ];

  return (
    <WmPage
      subTitle={<Tooltip title={`库文件：${status.path} · ${status.upstream}`}><span>{status.shared_with_dsh ? '与 DSH 插件共用库文件' : 'dsh-vault 同款加密格式'}</span></Tooltip>}
      extra={[
        status.env_password ? <Tag key="env" color="default">服务端自动解锁（主密码来自 {status.password_source === 'file' ? 'DSH_VAULT_PASSWORD_FILE' : 'DSH_VAULT_PASSWORD'}）</Tag> : <Button key="lock" icon={<LockOutlined />} onClick={lock}>锁定</Button>,
        <Button key="add" type="primary" icon={<PlusOutlined />} onClick={() => openEdit(null)}>新增条目</Button>,
      ]}
    >
      {status.weak_master ? <WeakMasterNotice reasons={status.weak_reasons} /> : null}
      {status.shared_with_dsh ? <div className="wm-mb-3"><SharedWarning /></div> : null}
      <Card>
        <Tabs
          activeKey={tab}
          onChange={setTab}
          destroyInactiveTabPane
          items={[
            {
              key: 'entries', label: `条目${stats ? ` ${stats.total}` : ''}`,
              children: (
                <>
                  <Space wrap className="wm-mb-3">
                    <Input.Search allowClear placeholder="检索标题/账号/主机/网址/标签（不搜密钥）" className="wm-vault-search" onSearch={setQ} />
                    <Select allowClear placeholder="全部类型" className="wm-vault-kind-sel" value={kind || undefined} onChange={(v) => setKind(v ?? '')} options={VAULT_KINDS.map((k) => ({ value: k, label: `${KIND_LABEL[k]}${stats?.byKind[k] ? ` · ${stats.byKind[k]}` : ''}` }))} />
                    {stats ? <Typography.Text type="secondary">含 TOTP {stats.withTotp} · 已过期 {stats.expired} · 回收站 {stats.trashCount}</Typography.Text> : null}
                  </Space>
                  <ProTable<VaultSummary>
                    rowKey="id" size="middle" loading={loading} dataSource={rows} columns={columns} scroll={{ x: 960 }} pagination={paging(rows.length)}
                    search={false} options={false} toolBarRender={false}
                    locale={{ emptyText: <Empty description={q || kind ? '没有匹配的条目' : '还没有凭据'}>{!q && !kind ? <Button type="primary" icon={<PlusOutlined />} onClick={() => openEdit(null)}>新增第一条凭据</Button> : null}</Empty> }}
                  />
                </>
              ),
            },
            { key: 'health', label: '安全体检', children: <HealthTab onError={onError} onOpen={setViewId} /> },
            { key: 'trash', label: `回收站${stats?.trashCount ? ` ${stats.trashCount}` : ''}`, children: <TrashTab onError={onError} onChanged={load} /> },
            { key: 'history', label: '活动记录', children: <HistoryTab onError={onError} /> },
          ]}
        />
      </Card>
      <EntryDrawer id={viewId} onClose={closeView} onEdit={(id) => { setViewId(null); openEdit(id); }} onError={onError} />
    </WmPage>
  );
}

/** 密钥字段：默认打码，显示/复制要点一下 */
function SecretValue({ value, multiline }: { value: string; multiline?: boolean }) {
  const [shown, setShown] = useState(false);
  const { message } = App.useApp();
  const copy = () => navigator.clipboard.writeText(value).then(() => message.success('已复制')).catch(() => message.error('复制失败（浏览器未授权剪贴板）'));
  return (
    <Space align="start" size={4} className="wm-w-full">
      {shown
        ? <Typography.Text className={multiline ? 'wm-mono wm-caption wm-break wm-prewrap' : 'wm-mono wm-caption wm-break'}>{value}</Typography.Text>
        : <Typography.Text type="secondary">••••••••••</Typography.Text>}
      <Tooltip title={shown ? '隐藏' : '显示'}><Button type="text" size="small" icon={shown ? <EyeInvisibleOutlined /> : <EyeOutlined />} onClick={() => setShown(!shown)} /></Tooltip>
      <Tooltip title="复制"><Button type="text" size="small" icon={<CopyOutlined />} onClick={copy} /></Tooltip>
    </Space>
  );
}

function TotpCode({ id, onError }: { id: string; onError: (e: unknown) => void }) {
  const [code, setCode] = useState<{ code: string; period: number; remaining: number } | null>(null);
  const timer = useRef<number>();
  useEffect(() => {
    let alive = true;
    const tick = () => vaultApi.totp(id).then((c) => {
      if (!alive) return;
      setCode(c);
      timer.current = window.setTimeout(tick, c.remaining * 1000 + 200);
    }).catch(onError);
    tick();
    return () => { alive = false; window.clearTimeout(timer.current); };
  }, [id, onError]);
  const [, force] = useState(0);
  useEffect(() => { const t = window.setInterval(() => force((n) => n + 1), 1000); return () => window.clearInterval(t); }, []);
  if (!code) return <Spin size="small" />;
  const left = Math.max(0, code.period - (Math.floor(Date.now() / 1000) % code.period));
  return (
    <Space>
      <Typography.Text className="wm-mono wm-vault-totp" copyable={{ text: code.code }}>{code.code.slice(0, 3)} {code.code.slice(3)}</Typography.Text>
      <Progress type="circle" size={28} percent={(left / code.period) * 100} format={() => left} />
    </Space>
  );
}

function EntryDrawer({ id, onClose, onEdit, onError }: { id: string | null; onClose: () => void; onEdit: (id: string) => void; onError: (e: unknown) => void }) {
  const [entry, setEntry] = useState<VaultEntry | null>(null);
  useEffect(() => {
    setEntry(null);
    if (id) vaultApi.get(id).then(setEntry).catch((e) => { onError(e); onClose(); });
  }, [id, onError, onClose]);
  const fields = entry ? (Object.keys(FIELD_LABEL) as (keyof VaultEntry)[]).filter((k) => entry[k] !== undefined && entry[k] !== '' && k !== 'otpSecret') : [];
  return (
    <Drawer open={!!id} onClose={onClose} width={560} title={entry?.title ?? '凭据'} destroyOnClose extra={entry ? <Button icon={<EditOutlined />} onClick={() => onEdit(entry.id)}>编辑</Button> : null}>
      {!entry ? <Spin /> : (
        <Descriptions column={1} size="small" bordered labelStyle={{ width: 130 }}>
          <Descriptions.Item label="类型"><Tag color={KIND_COLOR[entry.kind ?? 'login']}>{KIND_LABEL[entry.kind ?? 'login']}</Tag>{entry.sensitivity === 'high' ? <Tag color="error">高敏感</Tag> : null}</Descriptions.Item>
          {entry.otpSecret ? <Descriptions.Item label="动态验证码"><TotpCode id={entry.id} onError={onError} /></Descriptions.Item> : null}
          {fields.map((k) => (
            <Descriptions.Item key={k} label={FIELD_LABEL[k]}>
              {SECRET_FIELDS.has(k) ? <SecretValue value={String(entry[k])} multiline={MULTILINE.has(k)} />
                : k === 'expiresAt' ? fmtTime(entry.expiresAt)
                : k === 'url' ? <Typography.Text className="wm-mono" copyable>{entry.url}</Typography.Text>
                : k === 'notes' ? <Typography.Paragraph className="wm-prewrap wm-m-0">{entry.notes}</Typography.Paragraph>
                : <Typography.Text copyable>{String(entry[k])}</Typography.Text>}
            </Descriptions.Item>
          ))}
          {entry.otpSecret ? <Descriptions.Item label="TOTP 密钥"><SecretValue value={entry.otpSecret} /></Descriptions.Item> : null}
          {entry.tags?.length ? <Descriptions.Item label="标签">{entry.tags.map((t) => <Tag key={t}>{t}</Tag>)}</Descriptions.Item> : null}
          {entry.fields && Object.keys(entry.fields).length ? <Descriptions.Item label="自定义字段"><Typography.Text className="wm-mono wm-caption">{JSON.stringify(entry.fields)}</Typography.Text></Descriptions.Item> : null}
          {entry.attachments?.length ? <Descriptions.Item label="附件">{entry.attachments.map((a) => a.name).join('、')}（经 DSH 工具 vault_attachment 读取）</Descriptions.Item> : null}
          {entry.cookieCount ? <Descriptions.Item label="Cookie">{entry.cookieCount} 个（经 DSH 工具 vault_session_export 导出）</Descriptions.Item> : null}
          {entry.passwordHistoryCount ? <Descriptions.Item label="历史密码">{entry.passwordHistoryCount} 条</Descriptions.Item> : null}
          <Descriptions.Item label="创建 / 更新"><span className="wm-num">{fmtTime(entry.createdAt)} / {fmtTime(entry.updatedAt)}</span></Descriptions.Item>
        </Descriptions>
      )}
    </Drawer>
  );
}

function StrengthMeter({ password }: { password?: string }) {
  const [s, setS] = useState<Strength | null>(null);
  useEffect(() => {
    if (!password) { setS(null); return; }
    const t = window.setTimeout(() => { vaultApi.strength(password).then(setS).catch(() => setS(null)); }, 300);
    return () => window.clearTimeout(t);
  }, [password]);
  return s ? <StrengthBar s={s} /> : null;
}

/** hint=false：新建主密码页已有中文原因，不再重复上游的英文提示 */
function StrengthBar({ s, hint = true }: { s: Strength; hint?: boolean }) {
  return (
    <Space size={8} className="wm-mt-1">
      <Progress percent={s.score} steps={10} size="small" strokeColor={STRENGTH_COLOR[s.verdict]} showInfo={false} />
      <Typography.Text className={`wm-caption ${STRENGTH_TONE[s.verdict]}`}>{STRENGTH_LABEL[s.verdict]}（{s.score}）</Typography.Text>
      {hint && s.feedback[0] && s.score < 70 ? <Typography.Text type="secondary" className="wm-caption">{s.feedback[0]}</Typography.Text> : null}
    </Space>
  );
}

const GENERATE_DIALOG = 'vault-password-generator';

type GenerateParams = { owner: string; onPick: (pw: string) => void; onError: (e: unknown) => void };

function GenerateButton({ onPick, onError }: Omit<GenerateParams, 'owner'>) {
  const owner = useId();
  const { show, close, open, params } = useDialog<GenerateParams>(GENERATE_DIALOG);
  const callbacks = useRef<Omit<GenerateParams, 'owner'> | null>(null);
  useLayoutEffect(() => {
    callbacks.current = { onPick, onError };
    return () => { callbacks.current = null; };
  }, [onPick, onError]);
  // 关窗动画期间宿主仍保留参数，避免由此保留已卸载的凭据表单。
  const args = useMemo<GenerateParams>(() => ({
    owner,
    onPick: (password) => callbacks.current?.onPick(password),
    onError: (error) => callbacks.current?.onError(error),
  }), [owner]);
  const ownsOpenDialog = open && params === args;
  useLayoutEffect(() => {
    if (ownsOpenDialog) return close;
  }, [ownsOpenDialog, close]);
  return <Button icon={<ThunderboltOutlined />} onClick={() => { if (adminActive()) show(args); }}>生成</Button>;
}

export function VaultPasswordGeneratorDialog({ state, dialog }: { state: DialogState<GenerateParams>; dialog: RegisteredDialog<GenerateParams> }) {
  const canWrite = useSyncExternalStore(subscribeAdminToken, adminActive);
  useLayoutEffect(() => {
    if (!canWrite && state.open) dialog.close();
  }, [canWrite, state.open, dialog]);
  if (!state.params) return null;
  return <PasswordOptions key={state.params.owner} state={state} dialog={dialog} canWrite={canWrite} />;
}

function PasswordOptions({ state, dialog, canWrite }: {
  state: DialogState<GenerateParams>; dialog: RegisteredDialog<GenerateParams>; canWrite: boolean;
}) {
  const { token } = theme.useToken();
  const [length, setLength] = useState(24);
  const [symbols, setSymbols] = useState(true);
  const [passphrase, setPassphrase] = useState(false);
  const run = async () => {
    if (!state.open || !state.params || !adminActive() || dialog.getSnapshot() !== state) return;
    const { onPick, onError } = state.params;
    try {
      const { password } = await vaultApi.generate(passphrase ? { passphrase: true, words: 5 } : { length, symbols });
      if (!adminActive() || dialog.getSnapshot() !== state) return;
      onPick(password);
      dialog.close();
    } catch (e) {
      if (adminActive() && dialog.getSnapshot() === state) onError(e);
    }
  };
  return (
    <Modal open={state.open && canWrite} title="生成强密码" onCancel={dialog.close} onOk={run} okText="生成并填入" width={380} zIndex={token.zIndexPopupBase + 200}>
      <Space direction="vertical">
        <Space>口令短语（易记单词）<Switch checked={passphrase} onChange={setPassphrase} /></Space>
        {!passphrase ? <>
          <Space>长度 <InputNumber min={8} max={128} value={length} onChange={(v) => setLength(v ?? 24)} /></Space>
          <Space>包含符号 <Switch checked={symbols} onChange={setSymbols} /></Space>
        </> : <Typography.Text type="secondary">5 个单词，用 - 连接，末尾带两位数字</Typography.Text>}
      </Space>
    </Modal>
  );
}

type EntryDialogHandle = Pick<RegisteredDialog<EntryDialogParams | null>, 'update' | 'close' | 'getSnapshot'>;

export function VaultEntryDialog({ state, dialog }: { state: DialogState<EntryDialogParams | null>; dialog: EntryDialogHandle }) {
  const allowed = useSyncExternalStore(subscribeAdminToken, adminActive, () => false);
  useEffect(() => {
    if (!allowed && state.open) clearEntryDialog(dialog.update, dialog.close);
  }, [allowed, state.open, dialog]);
  if (!allowed || !state.open || !state.params) return null;
  return <VaultEntrySession key={state.params.key} params={state.params} dialog={dialog} />;
}

function VaultEntrySession({ params, dialog }: { params: EntryDialogParams; dialog: EntryDialogHandle }) {
  const [entry, setEntry] = useState<VaultEntry | null>(null);
  const { message } = App.useApp();
  const isCurrent = useCallback(() => {
    const state = dialog.getSnapshot();
    return adminActive() && state.open && state.params === params;
  }, [dialog, params]);
  const close = useCallback(() => {
    if (isCurrent()) clearEntryDialog(dialog.update, dialog.close);
  }, [dialog, isCurrent]);
  const onError = useCallback((error: unknown, fallback: string) => {
    if (!isCurrent()) return;
    if (error instanceof VaultError && error.status === 423) {
      close();
      params.onLocked(error);
    } else if (error instanceof VaultError && (error.status === 401 || error.status === 403)) {
      close();
      message.error('需要管理员权限，请重新确认身份');
    } else {
      // Do not echo the body of a credential request in a notification.
      message.error(fallback);
    }
  }, [close, isCurrent, message, params]);

  useEffect(() => {
    if (params.id === null) return;
    let mounted = true;
    vaultApi.get(params.id).then((loaded) => {
      if (mounted && isCurrent()) setEntry(loaded);
    }).catch((error: unknown) => {
      if (!mounted || !isCurrent()) return;
      onError(error, '无法读取凭据，请重试');
      close();
    });
    return () => { mounted = false; };
  }, [close, isCurrent, onError, params.id]);

  if (params.id !== null && !entry) {
    return <Modal open title="编辑凭据" onCancel={close} footer={null} width={600}><Spin /></Modal>;
  }
  return <EntryForm entry={entry} tags={params.tags} onClose={close} isCurrent={isCurrent} onSaved={() => { close(); params.onSaved(); }} onError={onError} />;
}

function EntryForm({ entry, tags, onClose, onSaved, onError, isCurrent }: {
  entry: VaultEntry | null;
  /** 清单里已经用着的标签 */
  tags: string[];
  onClose: () => void;
  onSaved: () => void;
  onError: (error: unknown, fallback: string) => void;
  isCurrent: () => boolean;
}) {
  const [form] = Form.useForm();
  const fillPassword = useCallback((password: string) => {
    if (isCurrent()) form.setFieldValue('password', password);
  }, [form, isCurrent]);
  const { message } = App.useApp();
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const kind: VaultKind = Form.useWatch('kind', form) ?? entry?.kind ?? 'login';
  const password: string | undefined = Form.useWatch('password', form);
  const shown = useMemo(() => {
    const base = KIND_FIELDS[kind] ?? KIND_FIELDS.custom;
    // 编辑时：类型模板外但已有值的字段也显示，避免改不到
    const extra = entry ? (Object.keys(FIELD_LABEL) as (keyof VaultEntry)[]).filter((k) => k !== 'notes' && !base.includes(k) && entry[k] !== undefined && entry[k] !== '') : [];
    return [...base, ...extra];
  }, [kind, entry]);
  const initial = useMemo(() => (entry ? { ...entry, expiresAt: entry.expiresAt ? dayjs(entry.expiresAt).format('YYYY-MM-DDTHH:mm') : undefined } : { kind: 'login' }), [entry]);

  const submit = async () => {
    if (pending.current || !isCurrent()) return;
    let v;
    try { v = await form.validateFields(); } catch { return; }
    if (pending.current || !isCurrent()) return;
    const data: Record<string, unknown> = { title: v.title, kind: v.kind, tags: v.tags ?? [], notes: v.notes ?? '', favorite: Boolean(v.favorite) };
    for (const k of shown) {
      const val = v[k];
      if (k === 'expiresAt') data.expiresAt = val ? new Date(val).getTime() : 0;
      else if (entry) data[k] = val ?? ''; // 编辑：空串 = 清除该字段
      else if (val !== undefined && val !== '') data[k] = val;
    }
    if (!entry && (data.tags as string[]).length === 0) delete data.tags;
    pending.current = true;
    setSaving(true);
    try {
      if (entry) await vaultApi.update(entry.id, data); else await vaultApi.create(data);
      if (!isCurrent()) return;
      message.success(entry ? '已保存' : '已新增');
      onSaved();
    } catch (error) {
      onError(error, '无法保存凭据，请重试');
    } finally {
      pending.current = false;
      if (isCurrent()) setSaving(false);
    }
  };

  return (
    <Modal open title={entry ? `编辑：${entry.title}` : '新增凭据'} onCancel={onClose} onOk={submit} confirmLoading={saving} okText="保存" width={600} destroyOnClose>
      <Form form={form} layout="vertical" initialValues={initial} autoComplete="off">
        <Space.Compact className="wm-w-full">
          <Form.Item name="title" label="标题" rules={[{ required: true, whitespace: true, message: '标题必填' }]} className="wm-flex-1"><Input placeholder="例如 GitHub 个人账号" /></Form.Item>
          <Form.Item name="kind" label="类型" className="wm-vault-form-kind"><Select options={VAULT_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))} /></Form.Item>
        </Space.Compact>
        {shown.map((k) => {
          const label = FIELD_LABEL[k] ?? k;
          if (k === 'password') {
            return (
              <Form.Item key={k} label={label}>
                <Space.Compact className="wm-w-full">
                  <Form.Item name="password" noStyle><Input.Password autoComplete="new-password" /></Form.Item>
                  <GenerateButton onPick={fillPassword} onError={(error) => onError(error, '无法生成密码，请重试')} />
                </Space.Compact>
                <StrengthMeter password={password} />
              </Form.Item>
            );
          }
          if (k === 'expiresAt') return <Form.Item key={k} name={k} label={label}><Input type="datetime-local" /></Form.Item>;
          if (MULTILINE.has(k)) return <Form.Item key={k} name={k} label={label}><Input.TextArea rows={4} className="wm-mono" spellCheck={false} /></Form.Item>;
          if (SECRET_FIELDS.has(k)) return <Form.Item key={k} name={k} label={label} extra={k === 'otpSecret' ? 'Base32 密钥或 otpauth:// 链接（扫码页面里的「手动输入密钥」）' : undefined}><Input.Password autoComplete="off" /></Form.Item>;
          return <Form.Item key={k} name={k} label={label}><Input /></Form.Item>;
        })}
        <Form.Item name="tags" label="标签"><Select mode="tags" tokenSeparators={[',', ' ']} options={tags.map((value) => ({ value }))} placeholder="点已有的；没有就写一个新的，按回车" /></Form.Item>
        <Form.Item name="notes" label="备注"><Input.TextArea rows={2} /></Form.Item>
        <Form.Item name="favorite" label="收藏（置顶）" valuePropName="checked"><Switch /></Form.Item>
      </Form>
    </Modal>
  );
}

function HealthTab({ onError, onOpen }: { onError: (e: unknown) => void; onOpen: (id: string) => void }) {
  const [h, setH] = useState<VaultHealth | null>(null);
  useEffect(() => { vaultApi.health().then(setH).catch(onError); }, [onError]);
  if (!h) return <Spin />;
  const color = h.verdict === 'good' ? C['success-text'] : h.verdict === 'fair' ? C['warning-text'] : C['danger-text'];
  const tone = h.verdict === 'good' ? 'wm-tone-success' : h.verdict === 'fair' ? 'wm-tone-warning' : 'wm-tone-danger';
  const list = (title: string, items: VaultSummary[], hint: string) => (
    <Card size="small" title={`${title}（${items.length}）`} extra={<Typography.Text type="secondary" className="wm-caption">{hint}</Typography.Text>}>
      {items.length === 0 ? <Typography.Text type="secondary">无</Typography.Text> : <Space wrap>{items.map((e) => <Tag key={e.id} className="wm-vault-tag-click" onClick={() => onOpen(e.id)}>{e.title}</Tag>)}</Space>}
    </Card>
  );
  return (
    <Space direction="vertical" size={12} className="wm-w-full">
      <Space size={24} align="center">
        <Progress type="dashboard" percent={h.score} strokeColor={color} format={(p) => <span className={tone}>{p}</span>} />
        <Space direction="vertical" size={2}>
          <Typography.Title level={4} className={`wm-m-0 ${tone}`}>{h.verdict === 'good' ? '良好' : h.verdict === 'fair' ? '一般' : '较差'}</Typography.Title>
          <Typography.Text type="secondary">密码强度：弱 {h.strength.weak} · 一般 {h.strength.fair} · 强 {h.strength.strong}</Typography.Text>
        </Space>
      </Space>
      {list('弱密码', h.weak, '短于 12 位')}
      <Card size="small" title={`复用的密码/密钥（${h.reused.length} 组）`} extra={<Typography.Text type="secondary" className="wm-caption">同一值出现在多个条目</Typography.Text>}>
        {h.reused.length === 0 ? <Typography.Text type="secondary">无</Typography.Text> : h.reused.map((g, i) => <div key={i} className="wm-mb-1"><Typography.Text type="secondary">第 {i + 1} 组 · {g.count} 处：</Typography.Text>{g.entries.map((e) => <Tag key={e.id} className="wm-vault-tag-click" onClick={() => onOpen(e.id)}>{e.title}</Tag>)}</div>)}
      </Card>
      {list('未启用两步验证', h.no2fa, '有密码但没存 TOTP')}
      {list('不安全网址', h.httpSites, 'http:// 明文站点')}
      <Card size="small" title={`到期 / 待轮换（${h.rotation.length}）`}>
        {h.rotation.length === 0 ? <Typography.Text type="secondary">无</Typography.Text> : <Space wrap>{h.rotation.map((e) => <Tag key={e.id} color={e.due === 'expired' ? 'error' : e.due === 'due' ? 'warning' : 'processing'} className="wm-vault-tag-click" onClick={() => onOpen(e.id)}>{e.title} · {e.due === 'expired' ? '已过期' : e.due === 'due' ? '该轮换' : `${e.daysLeft} 天内`}</Tag>)}</Space>}
      </Card>
    </Space>
  );
}

function TrashTab({ onError, onChanged }: { onError: (e: unknown) => void; onChanged: () => void }) {
  const { show: showPurge, close: closePurge, update: updatePurge } = useDialog<VaultTrashPurgeParams | null>('vault-trash-purge');
  useLayoutEffect(() => () => { updatePurge(null); closePurge(); }, [updatePurge, closePurge]);
  const [rows, setRows] = useState<VaultSummary[] | null>(null);
  const { message } = App.useApp();
  const load = useCallback(() => { vaultApi.trash().then(setRows).catch(onError); }, [onError]);
  useEffect(load, [load]);
  const after = (msg: string) => () => { message.success(msg); load(); onChanged(); };
  return (
    <ProTable<VaultSummary>
      rowKey="id" size="middle" loading={rows === null} dataSource={rows ?? []} pagination={paging(rows?.length ?? 0)}
      search={false} options={false} toolBarRender={false}
      locale={{ emptyText: <Empty description="回收站是空的" /> }}
      columns={[
        { title: '标题', dataIndex: 'title' },
        { title: '类型', dataIndex: 'kind', width: 110, render: (_, r) => <Tag color={KIND_COLOR[r.kind ?? 'login']}>{KIND_LABEL[r.kind ?? 'login']}</Tag> },
        { title: '删除时间', dataIndex: 'deletedAt', width: 120, render: (_, r) => rel(r.deletedAt) },
        {
          title: '操作', key: 'op', width: 110, fixed: 'right',
          render: (_, r) => (
            <RowActions
              primary={[<Button key="restore" type="link" size="small" icon={<UndoOutlined />} onClick={() => vaultApi.restore(r.id).then(after('已恢复')).catch(onError)}>恢复</Button>]}
              more={[{
                key: 'purge', label: '永久删除', icon: <DeleteOutlined />, danger: true,
                onClick: () => showPurge({
                  title: r.title,
                  purge: () => vaultApi.purge(r.id).then(after('已永久删除')).catch(onError),
                }),
              }]}
            />
          ),
        },
      ]}
    />
  );
}

function HistoryTab({ onError }: { onError: (e: unknown) => void }) {
  const [rows, setRows] = useState<VaultEvent[] | null>(null);
  useEffect(() => { vaultApi.history().then(setRows).catch(onError); }, [onError]);
  return (
    <ProTable<VaultEvent>
      rowKey={(r) => `${r.at}-${r.action}-${r.id ?? ''}`} size="middle" loading={rows === null} dataSource={rows ?? []} pagination={paging(rows?.length ?? 0)}
      search={false} options={false} toolBarRender={false}
      locale={{ emptyText: <Empty description="暂无活动" /> }}
      columns={[
        { title: '动作', dataIndex: 'action', width: 120, render: (_, r) => <Tag>{ACTION_LABEL[r.action] ?? r.action}</Tag> },
        { title: '条目 / 检索词', dataIndex: 'title', render: (_, r) => r.title ?? '—' },
        { title: '时间', dataIndex: 'at', width: 120, render: (_, r) => rel(r.at) },
      ]}
    />
  );
}
