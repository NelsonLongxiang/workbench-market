/** 审新枝时的首批词条：新写的和树上相近的那条逐字对着看，要迁入的写明从哪根枝来 */
import { List, Space, Tag, Typography } from 'antd';
import { RightOutlined, WarningOutlined } from '@ant-design/icons';
import type { EnrichedBranchProposal, InitialEntry } from '../../knowledge-tree-api';
import { headText, movedText, nearText, worthLooking } from './proposal-view';

/** 改动直接标在文字里：划掉的是树上那条写的，标出来的是这次写的；数量另外加框 */
function Marked({ k }: { k: InitialEntry }) {
  const pieces = k.near?.same ? null : k.near?.pieces;
  if (!pieces) return <>{k.definition}</>;
  return <>{pieces.map((p, i) => {
    const Tagged = p.kind === 'del' ? 'del' : p.kind === 'add' ? 'ins' : null;
    return Tagged ? <Tagged key={i} className={p.amount ? 'wm-kt-amount' : undefined}>{p.text}</Tagged> : <span key={i}>{p.text}</span>;
  })}</>;
}

function Entry({ k, status }: { k: InitialEntry; status: EnrichedBranchProposal['status'] }) {
  const near = k.near;
  const loud = Boolean(k.problem || k.from?.changed || near?.amounts.length || near?.same);
  const from = k.knowledge_id ? movedText(k, status) : '';
  const says = k.problem ?? (k.from?.changed ? '提请之后又改过，下面是现在的内容' : near ? nearText(near) : '');
  const look = near ? near.knowledge_id : k.from ? k.knowledge_id : 0;
  return (
    <List.Item className="wm-kt-list-flush" data-testid={`kt-initial-${k.knowledge_id ?? k.term}`}>
      <List.Item.Meta
        title={<Space size={8} wrap>{k.term}{k.knowledge_id ? <Tag color="processing">迁入</Tag> : null}</Space>}
        description={(
          <>
            {from && says ? <div>{from}</div> : null}
            {says || from ? (
              <Space size={8} wrap className="wm-kt-near" data-loud={loud || undefined}>
                <span>{loud ? <WarningOutlined /> : null} {says || from}</span>
                {look ? <a className="wm-tap" href={`/knowledge-tree?entry=${look}`} target="_blank" rel="noopener">看那条 <RightOutlined /></a> : null}
              </Space>
            ) : null}
            <Typography.Paragraph className="wm-kt-marked"><Marked k={k} /></Typography.Paragraph>
            {near && near.pieces === null ? <Typography.Paragraph type="secondary" className="wm-kt-marked">那条写的是：{near.definition}</Typography.Paragraph> : null}
          </>
        )}
      />
    </List.Item>
  );
}

export function ProposalEntries({ proposal }: { proposal: EnrichedBranchProposal }) {
  const items = worthLooking(proposal.initial_knowledge);
  const marked = items.some((k) => k.near?.pieces && !k.near.same);
  return (
    <>
      <Typography.Text strong>{headText(items)}</Typography.Text>
      {marked ? <div className="wm-kt-marked" data-testid="kt-initial-legend">和树上相近的已经逐字对过：<del>划掉的</del>是树上那条写的，<ins>标出来的</ins>是这次写的。</div> : null}
      <List size="small" dataSource={items} renderItem={(k) => <Entry k={k} status={proposal.status} />} />
    </>
  );
}
