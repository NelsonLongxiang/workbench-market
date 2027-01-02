import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOutlined } from '@ant-design/icons';
import { Alert, Button, Modal, Skeleton, Space, Typography } from 'antd';
import { knowledgeTreeApi } from '../../knowledge-tree-api';
import { entryHref, flowTerms, methodHref, ontology, references, type Reference } from '../../process-terms';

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
      .then(tree => {
        if (!live) return;
        const shown = references(tree, method);
        setEntries(shown);
        for (const e of shown) knowledgeTreeApi.looked({ knowledge_id: e.id });
      })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [open, attempt, method]);

  const missing = entries && (method ? [method] : flowTerms).filter(name => !entries.some(e => e.asked === name));
  return <>
    {method
      ? <button type="button" className="wm-proc-reference" onClick={() => setOpen(true)} data-testid="process-method">{method} <BookOutlined /></button>
      : <Button type="link" icon={<BookOutlined />} onClick={() => setOpen(true)} data-testid="process-terms">两类流程说明</Button>}
    <Modal open={open} title={method ? '方法依据' : '业务流程与工作流程'} width={720} centered onCancel={() => setOpen(false)}
      footer={<Space wrap>
        {method && entries?.length === 1 && <Link className="wm-tap" to={methodHref(entries[0].id)}>查引用流程</Link>}
        <Link className="wm-tap" to={method && entries?.length === 1 ? entryHref(entries[0].id) : '/knowledge-tree'}>打开知识树</Link>
        <Button onClick={() => setAttempt(n => n + 1)} loading={!entries && !failed}>重新读取</Button>
        <Button onClick={() => setOpen(false)}>关闭</Button>
      </Space>}>
      <Typography.Paragraph type="secondary">知识树 / {method ? entries?.[0]?.source || '方法查询' : '概念与本体 / 流程'}</Typography.Paragraph>
      {!entries && !failed && <Skeleton active paragraph={{ rows: 5 }} />}
      {entries?.map(e => <section key={e.id}>
        <Typography.Title level={5}>{e.term}{e.version != null && <Typography.Text type="secondary"> · 词条第 {e.version} 版</Typography.Text>}
          {!method && <Link className="wm-tap" to={entryHref(e.id)}>查看词条</Link>}
        </Typography.Title>
        {e.asked !== e.term && <Typography.Paragraph type="secondary">「{e.asked}」已被这一条取代，以这条为准。</Typography.Paragraph>}
        <Typography.Paragraph>{e.definition.split('\n').map((line, i) => <span key={i}>{i > 0 && <br />}{line}</span>)}</Typography.Paragraph>
      </section>)}
      {method && entries?.length === 1 && <Typography.Text type="secondary">此处显示知识树现行解释。执行时以本版规程的规则为准。</Typography.Text>}
      {failed && <Alert type="warning" showIcon message="知识树暂时无法读取，请检查登录状态或稍后再试。" />}
      {!!missing?.length && <Alert type="warning" showIcon message={'未找到唯一有效的词条，请在知识树核对' + missing.join('、') + '。'} />}
    </Modal>
  </>;
}
