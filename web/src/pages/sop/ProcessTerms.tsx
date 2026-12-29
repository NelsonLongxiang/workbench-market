import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOutlined } from '@ant-design/icons';
import { Alert, Button, Modal, Skeleton, Space, Typography } from 'antd';
import { knowledgeTreeApi, type KnowledgeEntry, type KnowledgeTreeResponse } from '../../knowledge-tree-api';

const flowTerms = ['业务流程', '工作流程'];
const ontology = 'meta-ontology';
type Reference = KnowledgeEntry & { source: string };

// 编号随实例变化。流程定义来自约定的根领域，方法名则在全部有效领域中精确匹配。
function references(tree: KnowledgeTreeResponse, method?: string): Reference[] {
  const meta = new Map(tree.meta_domains.filter(m => m.status === 'active').map(m => [m.id, m.name]));
  const domains = tree.domains.filter(d => meta.has(d.meta_domain_id) && d.status !== 'withdrawn'
    && (method || (d.parent_id === 0 && d.name === '流程' && d.meta_domain_id === ontology)));
  if (!method && domains.length !== 1) return [];
  return (method ? [method] : flowTerms).flatMap(term => {
    const found = domains.flatMap(d => d.knowledge
      .filter(k => k.term === term && k.domain_id === d.id && k.status !== 'withdrawn' && k.definition.trim())
      .map(k => ({ ...k, source: [meta.get(d.meta_domain_id), d.name].filter(Boolean).join(' / ') })));
    return found.length === 1 ? found : [];
  });
}

export default function ProcessTerms({ method }: { method?: string }) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [entries, setEntries] = useState<Reference[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setEntries(undefined);
    setFailed(false);
    // 现有接口返回有效领域，搜索仅标记命中项。方法名留在本页比对。
    knowledgeTreeApi.getTree(method ? {} : { q: '流程', meta_domain_id: ontology })
      .then(tree => { if (live) setEntries(references(tree, method)); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [open, attempt, method]);

  const missing = entries && (method ? [method] : flowTerms).filter(name => !entries.some(e => e.term === name));
  return <>
    {method
      ? <button type="button" className="wm-proc-reference" onClick={() => setOpen(true)} data-testid="process-method">{method} <BookOutlined /></button>
      : <Button type="link" icon={<BookOutlined />} onClick={() => setOpen(true)} data-testid="process-terms">两类流程说明</Button>}
    <Modal open={open} title={method ? '方法依据' : '业务流程与工作流程'} width={720} centered onCancel={() => setOpen(false)}
      footer={<Space wrap>
        <Link to="/knowledge-tree">打开知识树</Link>
        <Button onClick={() => setAttempt(n => n + 1)} loading={!entries && !failed}>重新读取</Button>
        <Button onClick={() => setOpen(false)}>关闭</Button>
      </Space>}>
      <Typography.Paragraph type="secondary">知识树 / {method ? entries?.[0]?.source || '方法查询' : '概念与本体 / 流程'}</Typography.Paragraph>
      {!entries && !failed && <Skeleton active paragraph={{ rows: 5 }} />}
      {entries?.map(e => <section key={e.id}>
        <Typography.Title level={5}>{e.term}{e.version != null && <Typography.Text type="secondary"> · 词条第 {e.version} 版</Typography.Text>}</Typography.Title>
        <Typography.Paragraph>{e.definition.split('\n').map((line, i) => <span key={i}>{i > 0 && <br />}{line}</span>)}</Typography.Paragraph>
      </section>)}
      {method && entries?.length === 1 && <Typography.Text type="secondary">此处显示知识树现行解释。执行时以本版规程的规则为准。</Typography.Text>}
      {failed && <Alert type="warning" showIcon message="知识树暂时无法读取，请检查登录状态或稍后再试。" />}
      {!!missing?.length && <Alert type="warning" showIcon message={'未找到唯一有效的词条，请在知识树核对' + missing.join('、') + '。'} />}
    </Modal>
  </>;
}
