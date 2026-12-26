/** 新建会话：点一下是什么程序，名字跟着填好（要改还能改）；谁负责二选一。令牌只在建好那一刻给一次，由网关页弹出来 */
import { useState } from 'react';
import { Flex, Input, Modal, Radio, Typography } from 'antd';
import type { DialogState, RegisteredDialog } from '../../cordis-shell/dialog-plan';
import { nextSessionName, SESSION_KINDS, sessionNameProblem } from '../../mcp-gateways-view';

export interface McpSessionNewParams {
  /** 已经占用的名字，吊销了的也算 */
  taken: string[];
  /** 登录着的管理员叫什么；只有口令、没有登录的，只能建系统会话 */
  self: string | null;
  /** 建成了回 true，这里才关 */
  create: (name: string, system: boolean, shown: string) => Promise<boolean>;
}

export default function McpSessionNewDialog({ state, dialog }: { state: DialogState<McpSessionNewParams>; dialog: RegisteredDialog<McpSessionNewParams> }) {
  if (!state.open || !state.params) return null;
  return <NewSession {...state.params} close={dialog.close} />;
}

function NewSession({ taken, self, create, close }: McpSessionNewParams & { close: () => void }) {
  const [name, setName] = useState(() => nextSessionName(SESSION_KINDS[0].key, taken));
  const [shown, setShown] = useState('');
  const [system, setSystem] = useState(!self);
  const [busy, setBusy] = useState(false);
  const problem = sessionNameProblem(name, taken);
  const submit = async () => {
    if (problem || busy) return;
    setBusy(true);
    if (await create(name.trim().toLowerCase(), system, shown.trim())) close(); else setBusy(false);
  };
  return (
    <Modal open title="新建会话" okText="创建" cancelText="取消" width={480} onCancel={() => { if (!busy) close(); }} onOk={() => void submit()} confirmLoading={busy}
      okButtonProps={{ disabled: !!problem, 'data-testid': 'mcp-session-create' }} cancelButtonProps={{ disabled: busy }}>
      <Flex vertical gap="middle">
        <Flex vertical gap="small">
          <Typography.Text>给什么程序用</Typography.Text>
          <div className="wm-parts wm-mb-0" role="group" aria-label="给什么程序用">
            {SESSION_KINDS.map((k) => {
              const next = nextSessionName(k.key, taken);
              return <button key={k.key} type="button" className="wm-pick" aria-pressed={name === next} disabled={busy} onClick={() => setName(next)} data-testid={`mcp-session-kind-${k.key}`}>{k.label}</button>;
            })}
          </div>
        </Flex>
        <Flex vertical gap="small">
          <Typography.Text>名字</Typography.Text>
          <Input value={name} maxLength={64} disabled={busy} status={problem ? 'error' : undefined} onChange={(e) => setName(e.target.value)} className="wm-mono" aria-label="会话名" data-testid="mcp-session-name" />
          <Typography.Text type={problem ? 'danger' : 'secondary'} className="wm-caption" data-testid="mcp-session-name-hint">{problem ?? '调用记录里就写这个名字，建好以后不能改。'}</Typography.Text>
        </Flex>
        <Flex vertical gap="small">
          <Typography.Text>给人看的名字（可以不写）</Typography.Text>
          <Input value={shown} maxLength={24} disabled={busy} placeholder="比如：巡检助理" onChange={(e) => setShown(e.target.value)} aria-label="给人看的名字" data-testid="mcp-session-shown" />
          <Typography.Text type="secondary" className="wm-caption">它在会话里说话、替你拟话时，写的是这个名字。不写就用上面那个。</Typography.Text>
        </Flex>
        <Flex vertical gap="small">
          <Typography.Text>谁负责</Typography.Text>
          {self
            ? <Radio.Group value={system} disabled={busy} onChange={(e) => setSystem(e.target.value === true)} aria-label="谁负责"
                options={[{ value: false, label: `我本人（${self}）` }, { value: true, label: '系统会话，不挂在谁名下' }]} />
            : <Typography.Text type="secondary" className="wm-caption">用口令建的是系统会话，不挂在谁名下。要记在自己名下，先用管理员账号登录。</Typography.Text>}
        </Flex>
      </Flex>
    </Modal>
  );
}
