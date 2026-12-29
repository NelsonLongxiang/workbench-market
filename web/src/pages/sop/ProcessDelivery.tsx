import { useState } from 'react';
import { ArrowRightOutlined, InboxOutlined } from '@ant-design/icons';
import { Button, Modal } from 'antd';
import type { ProcessNode, SopProcess } from '../../../../server/src/sop-process';
import { deliveryPoints, questions, type FlowKind } from '../../process-directory';
import './process-delivery.css';

interface Props {
  graph: SopProcess;
  version: string;
  locate: (kind: FlowKind, node: ProcessNode) => void;
  showName?: boolean;
}

const layers = { business: '业务流程', work: '工作流程' };

/** 同一份版本说明供目录与图共用。只摘取声明的起点、末端与待确认事项。 */
export default function ProcessDelivery({ graph, version, locate, showName }: Props) {
  const [open, setOpen] = useState(false);
  const jump = (kind: FlowKind, node: ProcessNode) => {
    setOpen(false);
    locate(kind, node);
  };
  const point = (kind: FlowKind, n: ProcessNode) => <button type="button" className="wm-delivery-node"
    onClick={() => jump(kind, n)}>{n.title} <ArrowRightOutlined /></button>;
  const pending = questions(graph);
  return <>
    <Button type="link" icon={<InboxOutlined />} data-testid="flow-delivery" onClick={() => setOpen(true)}>
      交付说明{showName && ' · ' + version}
    </Button>
    <Modal title="交付说明" width={840} centered open={open} onCancel={() => setOpen(false)} footer={null}>
      {open && <div className="wm-delivery" data-testid="delivery-sheet">
        <div className="wm-delivery-title"><b>{version}</b><span>{graph.goal}</span></div>
        {graph.note && <div className="wm-delivery-note">{graph.note}</div>}
        <div className="wm-delivery-lanes">
          {(['business', 'work'] as const).map(kind => {
            const business = kind === 'business';
            const { start, end } = deliveryPoints(graph[kind]);
            const target = business ? graph.catalog?.business.map(b => [b.title, b.output].filter(Boolean).join(' · ')).join('、')
              : graph.catalog?.work?.output;
            return <section key={kind} className={'wm-delivery-' + kind} aria-label={layers[kind]}>
              <h4>{layers[kind]}</h4>
              {target && <strong>{target}</strong>}
              <dl>
                <dt>{business ? '业务输入' : '任务来源与输入'}</dt>
                {start.map(n => <dd key={n.key}>{n.input}<div>{point(kind, n)}{n.owner && '负责 · ' + n.owner}</div></dd>)}
                <dt>{business ? '业务交付与规则' : '工作结果与规则'}</dt>
                {end.map(n => <dd key={n.key}>
                  <b>{n.output}</b><div>{n.rule}</div>
                  <div>{point(kind, n)}{n.owner && '负责 · ' + n.owner}</div>
                </dd>)}
              </dl>
            </section>;
          })}
        </div>
        <div className="wm-delivery-questions">
          <b>{pending.length ? '待确认 ' + pending.length + ' 项' : '本版未标注待确认事项'}</b>
          {pending.map(({ kind, node }) => <div key={kind + node.key}>
            {layers[kind]} · {point(kind, node)}{node.pending}
          </div>)}
        </div>
        <div className="wm-delivery-tip">这里只展示本版规则。接收方和验收条件以业务约定为准，工作回执不能代替验收结论。</div>
      </div>}
    </Modal>
  </>;
}
