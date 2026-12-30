import { useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { Alert, Button, Skeleton, Space } from 'antd';
import { processColumns, type ProcessNode, type SopProcess } from '../../../../server/src/sop-process';
import type { SopApp, SopDefinition } from '../../types';
import { ProcessDiagram, type DiagramLane, type Lane, type ProcessItem } from './ProcessDiagram';
import ProcessTerms from './ProcessTerms';
import ProcessDelivery from './ProcessDelivery';
import AssetLinks from '../market/AssetLinks';
import './sop-process.css';

function diagram(map: SopProcess) {
  const lanes: DiagramLane[] = [];
  const items = new Map<string, ProcessItem>();
  function add(nodes: ProcessNode[], lane: Lane) {
    const columns = processColumns(nodes, lane).map((col, depth) => col.map((n, i) => {
      // 并行节点共用序号，避免把同一层的两项误读成一前一后。
      const branch = col.length === 1 ? '' : col.length <= 26 ? String.fromCharCode(97 + i) : '.' + (i + 1);
      const code = (lane === 'business' ? 'B' : 'W') + (depth + 1) + branch;
      const item: ProcessItem = { ...n, lane, peers: [], id: lane + '.' + n.key, code };
      items.set(item.id, item);
      return item;
    }));
    lanes.push({ lane, columns });
  }
  add(map.business, 'business');
  add(map.work, 'work');
  for (const w of map.work) {
    const work = items.get('work.' + w.key)!;
    for (const id of w.business) {
      const business = items.get('business.' + id)!;
      work.peers.push(business.id);
      business.peers.push(work.id);
    }
  }
  return { lanes, items };
}

function ProcessView({ map, steps, sop }: { map: SopProcess; steps: SopDefinition['steps']; sop: SopApp }) {
  const version = sop.title + ' · 第 ' + sop.active_version + ' 版';
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const { lanes, items } = useMemo(() => diagram(map), [map]);
  const [failed, setFailed] = useState<ProcessItem>();
  const selected = items.get(params.get('node') ?? '') ?? lanes[0].columns[0][0];
  const business = selected.lane === 'business';
  const titles = map.catalog?.business.filter(row => row.nodes.some(key =>
    business ? key === selected.key : selected.peers.includes('business.' + key))).map(row => row.title);
  const pending = [...items.values()].filter(n => n.pending);
  const waiting = new Set<string>();
  if (failed) {
    // 节点已按拓扑序排列。跨层关系只表示支撑，不推断另一层也必须停止。
    for (const n of items.values()) {
      if (n.lane === failed.lane && n.after.some(k => k === failed.key || waiting.has(n.lane + '.' + k))) waiting.add(n.id);
    }
  }
  const choose = (n: ProcessItem) => {
    const next = new URLSearchParams(params);
    next.set('node', n.id);
    setParams(next, { replace: true, state });
  };
  const jump = (n: ProcessItem) => <button type="button" className="wm-proc-jump" key={n.id}
    onClick={() => choose(n)}>{n.code} {n.title}</button>;
  const original = !business && steps.find(s => s.key === selected.key);
  return <div className="wm-proc" data-testid="sop-process">
    <div className="wm-proc-summary">
      <strong>{titles?.length ? titles.join('、') + ' · ' : ''}{map.goal}</strong>
      <span>箭头为依赖，虚线为对应</span>
      <ProcessDelivery graph={map} version={version} locate={(kind, node) => choose(items.get(kind + '.' + node.key)!)} />
      <ProcessTerms />
    </div>
    {map.note && <div className="wm-proc-note">{map.note}</div>}
    {failed && <div className="wm-proc-note wm-proc-trial" role="status">
      <span><b>仅演示 · {failed.title}未通过</b>　{failed.on_failure}</span>
      <Button onClick={() => setFailed(undefined)}>退出演示</Button>
    </div>}
    <ProcessDiagram lanes={lanes} selected={selected} choose={choose} failed={failed?.id} waiting={waiting} />
    <section className={`wm-proc-detail wm-proc-${selected.lane}`} aria-live="polite" aria-label="所选节点">
      <div className="wm-proc-heading">
        <h3><span className="wm-mono">{selected.code}</span> {selected.title}</h3>
        {selected.owner && <span>{selected.owner}</span>}
        {selected.on_failure && failed?.id !== selected.id &&
          <Button onClick={() => setFailed(selected)}>演示此步未通过</Button>}
      </div>
      {selected.pending && <p className="wm-proc-question"><b>待确认</b>　{selected.pending}</p>}
      <div className="wm-proc-pairs">
        <span>{business ? '支撑步骤' : '对应业务'}</span>
        {selected.peers.length ? selected.peers.map(id => jump(items.get(id)!)) : '本版未关联工作步骤'}
      </div>
      <dl>
        <div><dt>{business ? '业务输入' : '工作项'}</dt><dd>{selected.input}</dd></div>
        <div><dt>规则</dt><dd>{selected.rule}</dd></div>
        <div><dt>{business ? '业务输出' : '工作结果'}</dt><dd>{selected.output}</dd></div>
      </dl>
      <div className="wm-proc-meta">
        <AssetLinks key={selected.id} title={selected.title} focus={{ kind: 'flow', lane: selected.lane,
          sources: [{ slug: sop.slug, version: sop.active_version, keys: [selected.key] }] }} />
        {selected.method && <span>方法依据　<ProcessTerms key={selected.id} method={selected.method} /></span>}
        {original && <span>规程步骤　{original.title}</span>}
        {selected.after.length > 0 && <span>前置　{selected.after.map(k => items.get(selected.lane + '.' + k)!.title).join('、')}</span>}
      </div>
    </section>
    {pending.length > 0 && <div className="wm-proc-pending">
      <span>待确认 {pending.length} 项</span>{pending.map(jump)}
    </div>}
  </div>;
}

interface Props {
  sop: SopApp;
  definition: SopDefinition | null;
  error: string;
  retry: () => void;
}

/** 旧书签、请求出错或切版时不拼接两版，也不阻断定义和执行记录。 */
export default function SopProcessMap({ sop, definition, error, retry }: Props) {
  const { state } = useLocation();
  if (!definition && !error) return <Skeleton active paragraph={{ rows: 3 }} />;
  const mismatch = definition && (definition.slug !== sop.slug || definition.version !== sop.active_version
    || definition.active_version !== sop.active_version || definition.status !== sop.status);
  if (definition?.process_map && !mismatch && !error) {
    return <ProcessView key={sop.slug + ':' + definition.version} map={definition.process_map} steps={definition.steps} sop={sop} />;
  }
  const reason = error || (mismatch ? '流程版本已变化，请重新读取当前定义。' : definition?.process_map_error);
  return <Alert type={reason ? 'warning' : 'info'} showIcon message={reason || '本版仅提供步骤，未声明业务与工作的依赖关系。'}
    action={<Space wrap><Button onClick={retry}>重新读取</Button>
      <Link className="wm-tap" to="?tab=definition" state={state} replace>查看原定义</Link></Space>} />;
}
