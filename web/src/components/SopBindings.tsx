/** SOP 列表「更多 → 给智能体用」的抽屉（A2A 人工绑定，GH #17 P1）：这条流程给了哪些团队、哪些智能体，各能做到哪一步；加一个、收回一个。
 *  给谁从名册里选，不用手打句柄，也不再另填口令：登录的管理员直接用，用口令的照全站那一处（属主 2026-12-24 的 OA 规范：打字换成选择）。
 *  这里只能加「它能把这条流程叫起来」这一种。「交上来以后通知它」要写明对方的通知地址，页面上从来填不了、选了必然被拒，
 *  那一种照旧由运维走接口加（POST /api/bindings），在这里看得到、收得回。说法在 web/src/sop-binding-view.ts。 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Drawer, Flex, Segmented, Select, Table, Tag, Typography } from 'antd';
import { api, getRosterTeams } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';
import { paging } from '../paging';
import { rosterNames } from '../people';
import { boundText, boundTo, nodeOptions, type BindMode, type SopBinding } from '../sop-binding-view';
import type { SopApp } from '../types';
import type { SopBindingRevokeParams } from './SopBindingRevokeDialog';

const why = (e: unknown): string => ((e as { needAdminToken?: boolean }).needAdminToken ? '要管理员才能看和改：用管理员账号登录，或者点左下角自己的名字填管理员口令。' : (e as Error).message);

export default function SopBindings({ sop, onClose }: { sop: SopApp; onClose: () => void }) {
  const { message } = App.useApp();
  const revokeDialog = useDialog<SopBindingRevokeParams>('sop-binding-revoke');
  const closeRevoke = revokeDialog.close;
  useEffect(() => () => closeRevoke(), [closeRevoke]);
  const [rows, setRows] = useState<SopBinding[] | null>(null);
  const [err, setErr] = useState('');
  const [teams, setTeams] = useState<unknown[] | null>(null);
  const [node, setNode] = useState<string>();
  const [mode, setMode] = useState<BindMode>('read');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.listSopBindings(sop.slug).then((r) => { setRows(r); setErr(''); }).catch((e) => { setRows([]); setErr(why(e)); }), [sop.slug]);
  useEffect(() => { void load(); void getRosterTeams().then(setTeams); }, [load]);

  const roster = rosterNames(teams);
  const options = nodeOptions(teams, (rows ?? []).filter((r) => !r.revoked_at && r.direction !== 'notify').map((r) => r.agent_node));
  const add = async () => {
    if (!node) return;
    setBusy(true);
    try {
      await api.addSopBinding(sop.slug, node, mode);
      message.success(`${boundTo(node, roster)}可以用「${sop.title}」了`);
      setNode(undefined);
      await load();
    } catch (e) { message.error(`没加上：${why(e)}`); } finally { setBusy(false); }
  };
  const revoke = async (id: number) => {
    try { await api.revokeSopBinding(id); message.success('收回了'); await load(); } catch (e) { message.error(`没收回：${why(e)}`); }
  };

  return <Drawer title={`给智能体用：${sop.title}`} size="large" open onClose={() => { closeRevoke(); onClose(); }}>
    <Flex vertical gap="middle">
      <Typography.Text type="secondary">选一个团队或智能体，它就能在自己那边找到并用这条流程。</Typography.Text>
      {err ? <Alert type="warning" showIcon message={err} action={<Button size="small" onClick={() => void load()}>再试一次</Button>} data-testid="sop-binding-err" /> : <>
        <Flex gap="small" wrap align="center">
          <Select className="wm-min-w-220" placeholder="给谁" showSearch optionFilterProp="label" loading={teams === null} value={node} onChange={setNode} options={options}
            notFoundContent={teams === null ? '正在读……' : '名册里没有可选的'} data-testid="sop-binding-node" />
          <Segmented<BindMode> value={mode} onChange={setMode} options={[{ value: 'read', label: '只能看' }, { value: 'run', label: '能执行' }]} data-testid="sop-binding-mode" />
          <Button type="primary" disabled={!node} loading={busy} onClick={() => void add()} data-testid="sop-binding-add">给它用</Button>
        </Flex>
        <Table<SopBinding> rowKey="id" size="small" loading={rows === null} dataSource={rows ?? []} pagination={paging(rows?.length ?? 0)} locale={{ emptyText: '还没给哪个智能体用' }}
          columns={[
            { title: '给了谁', render: (_, r) => boundTo(r.agent_node, roster) },
            { title: '能做什么', render: (_, r) => boundText(r) },
            { title: '状态', width: 90, render: (_, r) => (r.revoked_at ? <Tag>已收回</Tag> : <Tag color="success">有效</Tag>) },
            { title: '操作', width: 90, render: (_, r) => (r.revoked_at ? null
              : <Button size="small" onClick={() => revokeDialog.show({ id: r.id, name: boundTo(r.agent_node, roster), sop: sop.title, revoke })} data-testid="sop-binding-revoke-open">收回</Button>) },
          ]} />
      </>}
    </Flex>
  </Drawer>;
}
