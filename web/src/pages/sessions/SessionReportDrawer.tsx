import { useState } from 'react';
import { Button, Checkbox, Drawer, Segmented, Select, Typography } from 'antd';
import { ApiOutlined, ReloadOutlined } from '@ant-design/icons';
import RelTime from '../../components/RelTime';
import { HarnessLabel } from '../../components/SessionOrigin';
import { defaultSources, REPORT_SOURCES } from '../../../../server/src/session-sources';
import type { NodeList } from '../../sessions-view';
import { reportCommands, reportStatus } from '../../session-report';

function Command({ text }: { text: string }) {
  return <Typography.Paragraph className="wm-ss-command wm-mono" copyable={{ text, icon: ['复制', '已复制'], tooltips: false }}>{text}</Typography.Paragraph>;
}

/** 只给市场属主。切换来源和节点仅改下方命令，不改配对或上报设置。 */
export default function SessionReportDrawer({ lists, refresh }: { lists: NodeList[]; refresh: (id: string) => Promise<void> | undefined }) {
  const [open, setOpen] = useState(false);
  const [id, setId] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState(defaultSources);
  const [installed, setInstalled] = useState(false);
  const list = lists.find((l) => l.node.id === id);
  // 同一个节点可能有多台电脑。保留默认来源，但不把另一台电脑上报的来源自动勾给当前电脑。
  const chooseNode = (next?: string) => {
    setId(next);
    setSelected(defaultSources);
  };
  const show = () => {
    const paired = lists.filter((l) => l.node.paired);
    if (!list) chooseNode((paired.length === 1 ? paired[0] : lists.length === 1 ? lists[0] : undefined)?.node.id);
    setOpen(true);
  };
  const reload = async () => {
    if (!list?.node.paired) return;
    setLoading(true);
    try { await refresh(list.node.id); } finally { setLoading(false); }
  };
  const commands = list && reportCommands(list, selected, installed);
  return <>
    <Button icon={<ApiOutlined />} onClick={show} data-testid="sessions-connect">接入外部会话</Button>
    <Drawer title="接入外部会话" width="min(100vw, 556px)" open={open} onClose={() => setOpen(false)}
      extra={<Button onClick={() => setOpen(false)}>关闭</Button>}>
      <div className="wm-ss-connect" data-testid="sessions-connect-panel">
        <section>
          <h3>接收会话的节点</h3>
          {!lists.length ? <p>还没有节点。请管理员先登记 A2A 节点，并与市场配对。</p> :
            <div className="wm-ss-node">
              <Select aria-label="接收会话的节点" placeholder="选择你信任的节点" value={list?.node.id} onChange={chooseNode}
                options={lists.map(({ node }) => ({ value: node.id, label: node.address + (node.paired ? '' : '（未配对）') }))} />
              <Button icon={<ReloadOutlined />} disabled={!list?.node.paired} loading={loading} onClick={reload}>刷新清单</Button>
            </div>}
          {list && !list.node.paired ? <p>请管理员先把这个节点与市场配对。</p> : list?.problem && <p>{list.problem}</p>}
          {list?.node.paired && <p><HarnessLabel source="dsh" /> 会话由节点直接提供，无需上报。</p>}
        </section>
        {list && <section>
          <h3>上报来源</h3>
          <p>右侧是这个节点收到的会话。勾选只会更新下方命令。</p>
          <div data-testid="sessions-report-status" aria-live="polite">
            {REPORT_SOURCES.map(({ id: source }) => {
              const status = reportStatus(list, source);
              return <div className="wm-ss-reported" key={source}>
                <Checkbox checked={selected.includes(source)} disabled={!list.node.paired || !!list.problem}
                  onChange={(e) => setSelected((prev) => e.target.checked ? [...prev, source] : prev.filter((s) => s !== source))}>
                  <HarnessLabel source={source} />{source === 'antigravity' && ' (agy)'}
                </Checkbox>
                <span>{status.text}</span>
                {!!status.last && <RelTime value={new Date(status.last).toISOString()} suffix="上报" />}
              </div>;
            })}
          </div>
        </section>}
        {list?.node.paired && !list.problem && <section>
          <h3>更新正在运行的上报程序</h3>
          {!selected.length ? <p>请至少选择一个来源。</p> : !commands ? <p>无法安全生成命令，请管理员核对节点地址。</p> : <>
            {commands.option ? <>
              <p>核对已选来源，保留这台电脑原来要报的每一项。在原 user report 命令中添加或替换下方参数，保留原节点、间隔及其他设置，重启原程序。</p>
              <p role={commands.dropsDefault ? 'alert' : undefined}>未选的来源会从这台电脑的新清单移除。{commands.dropsDefault && '使用 --open 时必须保留 Claude Code 和 Antigravity。'}</p>
              <Command text={commands.option} />
              <p>先确认 --help 里有 --sources。同一用户目录向同一节点只运行一个上报程序，避免清单互相覆盖。</p>
            </> : <p>默认上报 Claude Code 和 Antigravity。只用这两个来源时，已有程序无需改动。勾选要新增的来源，即可复制参数。</p>}
            <p>上报包含标题、状态和最近回复。已有会话读取权限的用户或智能体可按需读取详情。</p>
            <p>Codex 和 Pi Web 默认只读。Windows 上可用 <code>--send-to</code> 单独启用所选来源的文字发送，例如 <code>--send-to codex,pi-web</code>。首次发送请核对网页和本机弹窗的短码。</p>
            {list.node.voice === false && <p>该节点还没有开通市场属主的本人发话权限。</p>}
            <details className="wm-ss-new">
              <summary>首次接入新电脑</summary>
              <Segmented aria-label="使用哪个命令" value={installed ? 'installed' : 'source'} onChange={(v) => setInstalled(v === 'installed')}
                options={[{ value: 'source', label: '源码版' }, { value: 'installed', label: '已安装版' }]} />
              <p>{installed ? '请核对 a2a-net --help 支持所选参数。' : '在已构建的 dsh-open-a2a-net 目录打开终端。'}</p>
              {/^https?:\/\/(?:127\.|localhost\b|\[::1\])/i.test(list.node.url) && <p>本机地址只能在节点所在电脑上使用。</p>}
              <strong>配对一次</strong>
              <p>已有上报委托可跳过。已有其他委托时，为此终端设置独立的 A2A_CLI_HOME 目录，避免覆盖。请在节点核对配对码，只批准上报权限。</p>
              <Command text={commands.pair} />
              <strong>每 30 秒上报</strong>
              <Command text={commands.report} />
              <p>保持终端运行，回到这里刷新清单。按 Ctrl+C 停止上报，节点仍会保留最近的清单。</p>
            </details>
          </>}
        </section>}
      </div>
    </Drawer>
  </>;
}
