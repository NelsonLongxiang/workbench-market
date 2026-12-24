/** 设置：一次只看一块（属主 2026-12-24 的 OA 规范），每一块点开才去读自己要的数据。给这个人看哪几块见 settingsCards */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Alert, App, Button, Card, Descriptions, Flex, Form, Input, Radio, Select, Skeleton, Space, Tag, Typography, Upload } from 'antd';
import { DownloadOutlined, SaveOutlined, UploadOutlined } from '@ant-design/icons';
import { useRequest } from 'ahooks';
import { settingsCards } from '../access-view';
import { adminActive, subscribeAdminToken } from '../admin-token';
import { api, getAuthMe } from '../api';
import { aboutBuildInfo } from '../build-info';
import { patrolDisabledNotice } from '../bench-link-view';
import type { ExportPayload } from '../types';
import Parts, { usePart, type Part } from '../components/Parts';
import RelTime from '../components/RelTime';
import WmPage from '../components/WmPage';
import PersonalTokensCard from '../components/PersonalTokensCard';
import PersonalDelegationsCard from '../components/PersonalDelegationsCard';
import { shellBoot, shellSelfCheckRecord } from '../cordis-shell/boot-browser';
import { useDialog } from '../cordis-shell/ShellContext';
import type { SettingsImportReplaceParams } from '../components/SettingsImportReplaceDialog';
import type { SettingsClearTokenParams } from '../components/SettingsClearTokenDialog';

export default function Settings() {
  const admin = useSyncExternalStore(subscribeAdminToken, adminActive);
  const [me, setMe] = useState<unknown>(undefined);
  useEffect(() => { let live = true; void getAuthMe().then((m) => { if (live) setMe(m); }); return () => { live = false; }; }, []);
  const cards = me === undefined ? { tokens: false, admin: false } : settingsCards(me, admin);
  const parts: Part[] = [
    ...(cards.tokens ? [{ key: 'tokens', label: '个人令牌' }] : []),
    { key: 'delegations', label: '代办委托' },
    ...(cards.admin ? [{ key: 'patrol', label: '定期巡检' }, { key: 'backup', label: '备份' }, { key: 'password', label: '管理员口令' }] : []),
    { key: 'about', label: '关于' },
  ];
  const [part, setPart] = usePart(parts, parts[0].key);
  // 认出人之前先不画，免得改不了的表单闪一下
  if (me === undefined) return <WmPage><Skeleton active paragraph={{ rows: 6 }} /></WmPage>;
  return (
    <WmPage subTitle={cards.admin ? '你自己的令牌和委托，还有这套系统的巡检、备份和口令' : '把自己的权限托给助理；系统信息在「关于」里'}>
      <Parts parts={parts} value={part} onChange={setPart} label="看哪一块" testId="settings-parts" />
      <Flex vertical gap={16} align="flex-start" className="wm-w-full">
        {part === 'tokens' && <PersonalTokensCard />}
        {/* #1107 D1：代办委托（普通人把权限托给自己的助理席位；不发令牌）。和个人令牌同属「把身份交出去」 */}
        {part === 'delegations' && <PersonalDelegationsCard />}
        {part === 'patrol' && <PatrolCard />}
        {part === 'backup' && <BackupCard />}
        {part === 'password' && <PasswordCard />}
        {part === 'about' && <AboutCard />}
        {!cards.admin && <Typography.Text type="secondary" className="wm-caption" data-testid="settings-by-admin">定期巡检、备份和管理员口令由管理员设置。</Typography.Text>}
      </Flex>
    </WmPage>
  );
}

/** 几个常用的数点着选；存着的是别的数，也列出来，保存时不会被改掉 */
const pick = (common: number[], now: number, say: (n: number) => string) =>
  [...new Set([...common, now])].sort((a, b) => a - b).map((value) => ({ value, label: say(value) }));
const everyText = (s: number): string => (s < 10 ? '不巡检' : s % 3600 === 0 ? `每 ${s / 3600} 小时` : s % 60 === 0 ? `每 ${s / 60} 分钟` : `每 ${s} 秒`);

function PatrolCard() {
  const { message } = App.useApp();
  const [saving, setSaving] = useState(false);
  const req = useRequest(api.getSettings);
  if (!req.data) return <Card className="wm-w-full wm-max-w-640">{req.error ? <Alert type="error" showIcon message={`读不到设置：${req.error.message}`} action={<Button size="small" onClick={req.refresh}>再试一次</Button>} /> : <Skeleton active />}</Card>;
  const now = { every: Number(req.data.health_interval_seconds) || 0, timeout: Number(req.data.health_timeout_ms) || 5000, at_once: Number(req.data.health_concurrency) || 8 };
  const notice = patrolDisabledNotice(req.data);
  const save = async (v: typeof now) => {
    setSaving(true);
    try {
      await api.putSettings({ health_interval_seconds: String(v.every), health_timeout_ms: String(v.timeout), health_concurrency: String(v.at_once) });
      message.success('巡检设置已保存');
      req.refresh();
    } catch (e) { message.error(`保存失败：${(e as Error).message}`); } finally { setSaving(false); }
  };
  return (
    <Card className="wm-w-full wm-max-w-640">
      {notice && <Typography.Paragraph type="secondary" data-testid="settings-patrol-off-notice">{notice}</Typography.Paragraph>}
      <Form layout="vertical" initialValues={now} onFinish={save}>
        <Form.Item name="every" label="多久巡检一次" extra="启用着的工作台都会测，结果写在管理工作台那一页">
          <Radio.Group options={pick([0, 60, 300, 900, 3600], now.every, everyText)} />
        </Form.Item>
        <Form.Item name="timeout" label="等多久没回应算不通">
          <Radio.Group options={pick([2000, 5000, 10000, 30000], now.timeout, (n) => `${n / 1000} 秒`)} />
        </Form.Item>
        <Form.Item name="at_once" label="一次同时测几个">
          <Radio.Group options={pick([4, 8, 16, 32], now.at_once, (n) => `${n} 个`)} />
        </Form.Item>
        <Button type="primary" htmlType="submit" icon={<SaveOutlined />} loading={saving}>保存</Button>
      </Form>
    </Card>
  );
}

function BackupCard() {
  const { message } = App.useApp();
  const { show: showImportReplace, close: closeImportReplace } = useDialog<SettingsImportReplaceParams>('settings-import-replace');
  useEffect(() => () => closeImportReplace(), [closeImportReplace]);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const downloadExport = async () => {
    try {
      const payload = await api.exportAll();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      a.href = url;
      a.download = `workbench-market-${stamp}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      message.error(`导出失败：${(e as Error).message}`);
    }
  };
  const doImport = async (payload: ExportPayload) => {
    try {
      const r = await api.importAll(payload, importMode);
      message.success(`导入完成：新增 ${r.imported} 个，跳过 ${r.skipped} 个（${importMode === 'merge' ? '合并' : '替换'}模式）`);
    } catch (e) {
      message.error(`导入失败：${(e as Error).message}`);
    }
  };
  const read = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const payload = JSON.parse(String(reader.result));
        if (!Array.isArray(payload.workbenches)) throw new Error('缺少 workbenches 数组，不是 workbench-market 导出文件');
        const proceed = () => doImport(payload);
        if (importMode === 'replace') showImportReplace({ count: payload.workbenches.length, confirm: proceed });
        else void proceed();
      } catch (e) {
        message.error(`文件解析失败：${(e as Error).message}`);
      }
    };
    reader.readAsText(file);
    return false;
  };
  return (
    <Card className="wm-w-full wm-max-w-640">
      <Flex vertical gap={16} className="wm-w-full">
        <Space>
          <Button icon={<DownloadOutlined />} onClick={downloadExport}>导出 JSON</Button>
          <Typography.Text type="secondary">包含全部工作台、类型、设置</Typography.Text>
        </Space>
        <Flex vertical gap={4}>
          <Radio.Group
            value={importMode}
            onChange={(e) => setImportMode(e.target.value)}
            options={[
              { value: 'merge', label: '合并（追加到现有数据）' },
              { value: 'replace', label: '替换（清空后导入，危险）' },
            ]}
          />
          <Upload accept=".json,application/json" maxCount={1} showUploadList={false} beforeUpload={read}>
            <Button icon={<UploadOutlined />}>导入 JSON</Button>
          </Upload>
        </Flex>
      </Flex>
    </Card>
  );
}

/** 管理员口令（控制面：SOP 绑定、MCP 会话、上游配置） */
function PasswordCard() {
  const { message } = App.useApp();
  const { show: showClearToken, close: closeClearToken } = useDialog<SettingsClearTokenParams>('settings-clear-token');
  useEffect(() => () => closeClearToken(), [closeClearToken]);
  const [state, setState] = useState<{ source: 'env' | 'db' | 'none'; settable: boolean } | null>(null);
  const [newToken, setNewToken] = useState('');
  const load = () => { fetch('/api/admin-token/state').then((r) => r.json()).then(setState).catch(() => setState(null)); };
  useEffect(load, []);
  const saveToken = async () => {
    try {
      const r = await fetch('/api/admin-token', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: newToken }) });
      const b = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((b as { error?: string }).error || `HTTP ${r.status}`);
      message.success('管理员口令已设置并立即生效');
      setNewToken('');
      load();
    } catch (e) {
      message.error(`设置失败：${(e as Error).message}`);
    }
  };
  const clearToken = async () => {
    try {
      const r = await fetch('/api/admin-token', { method: 'DELETE' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      message.success('口令已清除（控制面回到休眠）');
      load();
    } catch (e) {
      message.error(`清除失败：${(e as Error).message}`);
    }
  };
  return (
    <Card className="wm-w-full wm-max-w-640">
      {state && <Typography.Paragraph>{state.source === 'env' ? <Tag color="blue">启动环境提供</Tag> : state.source === 'db' ? <Tag color="success">已在页面设置</Tag> : <Tag color="warning">未设置 · 控制面休眠</Tag>}</Typography.Paragraph>}
      <Typography.Paragraph type="secondary" className="wm-caption">
        用于 SOP 绑定、MCP 会话管理、上游聚合配置这些<b>控制面</b>（远程面收口不依赖它）。
        {state?.source === 'env'
          ? ' 口令来自启动环境变量 ADMIN_TOKEN，页面不可改（改环境变量并重启）。'
          : ' 设置后立即生效，库存仅 sha256 不可取回；清除后控制面回到休眠。'}
      </Typography.Paragraph>
      {state?.settable ? (
        <Space.Compact className="wm-w-full wm-set-form">
          <Input.Password placeholder="新口令（4–128 字符）" value={newToken} onChange={(e) => setNewToken(e.target.value)} className="wm-text-body" autoComplete="new-password" />
          <Button type="primary" onClick={saveToken} disabled={newToken.length < 4}>设置口令</Button>
          {state.source === 'db' ? <Button danger data-testid="settings-clear-token-open" onClick={() => showClearToken({ confirm: clearToken })}>清除</Button> : null}
        </Space.Compact>
      ) : null}
    </Card>
  );
}

function AboutCard() {
  const health = useRequest(api.getHealth);
  const build = aboutBuildInfo(health.data);
  return (
    <Card className="wm-w-full wm-max-w-640">
      <Descriptions
        column={1}
        size="small"
        items={[
          { key: 'name', label: '产品', children: 'workbench-market · 工作台市场' },
          { key: 'ver', label: '构建提交', children: (
            <>
              <span className="wm-num">{build.version}</span>
              {build.builtAt && <> · <RelTime value={build.builtAt} suffix="构建" /></>}
            </>
          ) },
          ...(build.batch ? [{ key: 'batch', label: '发布批次', children: <span className="wm-num">{build.batch}</span> }] : []),
          { key: 'arch', label: '架构', children: 'Express + node:sqlite（单文件 SQLite，零原生依赖）· React + antd + pro-components' },
          { key: 'db', label: '数据位置', children: <span className="wm-mono wm-caption">server/data/workbench-market.db（可用 DATA_DIR 环境变量重定向）</span> },
          { key: 'up', label: '服务运行时长', children: <span className="wm-num">{health.data ? `${health.data.uptime_s}s` : '-'}</span> },
        ]}
      />
      <ShellSelfCheckNotice />
    </Card>
  );
}

/** #1108 U3b：本浏览器的外壳自检没通过过才显示（只有次数、原因代号和时刻） */
function ShellSelfCheckNotice() {
  // 只订阅次数：通过时它不变，这一页不重渲染
  const failures = useSyncExternalStore(shellBoot.subscribe, () => shellSelfCheckRecord().failures);
  if (failures === 0) return null;
  const record = shellSelfCheckRecord();
  return (
    <Alert
      type="warning"
      showIcon
      data-testid="settings-shell-selfcheck"
      message={`外壳自检：本浏览器累计 ${record.failures} 次未通过，页面沿用原来的外壳`}
      description={`最近一次 ${record.lastAt ?? '-'}（${record.lastStatus === 'fail' ? '与审定清单不符' : '无法核实'}）：${record.lastReasons.join('、')}`}
    />
  );
}
