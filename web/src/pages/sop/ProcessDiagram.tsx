import { useId, useLayoutEffect, useRef, useState } from 'react';
import { AimOutlined, ProfileOutlined } from '@ant-design/icons';
import type { ProcessNode } from '../../../../server/src/sop-process';

export type Lane = 'business' | 'work';
export type ProcessItem = ProcessNode & { id: string; code: string; lane: Lane; peers: string[] };
export type DiagramLane = { lane: Lane; columns: ProcessItem[][] };
type Wire = { from: string; to: string; d: string; cross: boolean };

interface Props {
  lanes: DiagramLane[];
  selected: ProcessItem;
  choose: (item: ProcessItem) => void;
  failed?: string;
  waiting: Set<string>;
}

/** 跨列的边走上方留白。跨层只连当前选中的对应项，不带方向，避免读成前置条件。 */
function measure(root: HTMLElement, lanes: DiagramLane[], selected: ProcessItem): Wire[] {
  const origin = root.getBoundingClientRect();
  const boxes = new Map<string, { l: number; r: number; t: number; b: number; x: number; y: number }>();
  for (const el of root.querySelectorAll<HTMLElement>('[data-flow-id]')) {
    const r = el.getBoundingClientRect();
    const l = r.left - origin.left, t = r.top - origin.top;
    boxes.set(el.dataset.flowId!, { l, t, r: l + r.width, b: t + r.height, x: l + r.width / 2, y: t + r.height / 2 });
  }
  const wires: Wire[] = [];
  const split = root.querySelector('.wm-proc-work')!.getBoundingClientRect().top - origin.top;
  for (const { columns, lane } of lanes) {
    const byKey = new Map(columns.flatMap((col, index) => col.map(n => [n.key, { n, index }] as const)));
    for (const { n, index } of byKey.values()) {
      for (const key of n.after) {
        const prev = byKey.get(key)!;
        const a = boxes.get(prev.n.id)!, b = boxes.get(n.id)!;
        const start = `M${a.r},${a.y}`, end = `H${b.l - 2}`;
        const d = prev.index + 1 === index
          ? `${start} H${(a.r + b.l) / 2} V${b.y} ${end}`
          : `${start} h7 V${lane === 'business' ? 6 : split + 9} H${b.l - 8} V${b.y} ${end}`;
        wires.push({ from: prev.n.id, to: n.id, d, cross: false });
      }
    }
  }
  // 同列有分支时从列间空隙绕过其他节点。
  for (const peer of selected.peers) {
    const [from, to] = selected.lane === 'business' ? [selected.id, peer] : [peer, selected.id];
    const a = boxes.get(from)!, b = boxes.get(to)!;
    const below = [...boxes.values()].some(c => c.l === a.l && c.t > a.b && c.t < split);
    const above = [...boxes.values()].some(c => c.l === b.l && c.b < b.t && c.t > split);
    const start = below ? `M${a.r},${a.y + 9} h5` : `M${a.x},${a.b}`;
    const end = above ? `H${b.l - 5} V${b.y - 9} h5` : `H${b.x} V${b.t}`;
    wires.push({ from, to, d: `${start} V${split - 4} ${end}`, cross: true });
  }
  return wires;
}

export function ProcessDiagram({ lanes, selected, choose, failed, waiting }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const arrow = useId().replaceAll(':', '');
  const [wires, setWires] = useState<Wire[]>([]);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = root.current!;
    // 通过“支撑步骤”、待确认项或分享链接选中画布外节点时，只移动图内滚动条。
    const canvas = el.parentElement!;
    const active = el.querySelector('[aria-pressed=true]')!;
    const box = active.getBoundingClientRect(), win = canvas.getBoundingClientRect();
    if (box.left < win.left || box.right > win.left + canvas.clientWidth) canvas.scrollLeft += box.left - win.left - (canvas.clientWidth - box.width) / 2;
    if (box.top < win.top || box.bottom > win.top + canvas.clientHeight) canvas.scrollTop += box.top - win.top - (canvas.clientHeight - box.height) / 2;
    const draw = () => {
      setWide(canvas.scrollWidth > canvas.clientWidth + 1);
      setWires(measure(el, lanes, selected));
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    observer.observe(el);
    for (const node of el.querySelectorAll('[data-flow-id]')) observer.observe(node);
    return () => observer.disconnect();
  }, [lanes, selected]);
  return <>
    {wide && <div className="wm-proc-guide"><b>B 业务流程</b><b>W 工作流程</b><span>左右滚动查看全图</span></div>}
    <div className="wm-proc-scroll" role="region" tabIndex={wide ? 0 : undefined} aria-label="流程图，实线箭头表示前置依赖，虚线表示两层对应">
      <div ref={root} className="wm-proc-diagram">
        <svg className="wm-proc-lines" aria-hidden="true">
          <defs>
            <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M0 0L8 4L0 8Z" fill="currentColor" />
            </marker>
          </defs>
          {wires.map(({ from, to, d, cross }) => <path key={from + ':' + to} d={d}
            data-flow-link={cross ? 'peer' : 'dependency'} markerEnd={cross ? undefined : `url(#${arrow})`} />)}
        </svg>
        {lanes.map(({ lane, columns }) => {
          const name = lane === 'business' ? '业务流程' : '工作流程';
          return <section className={`wm-proc-lane wm-proc-${lane}`} key={lane} aria-label={name}>
            <div className="wm-proc-rail">{lane === 'business' ? <AimOutlined /> : <ProfileOutlined />}<b>{name}</b>
              <span>{lane === 'business' ? '业务价值' : '任务执行'}</span>
            </div>
            <div className="wm-proc-track">
              {columns.map(col => <div className="wm-proc-column" key={col[0].id}>
                {col.map(n => {
                  const status = failed === n.id ? '未通过' : waiting.has(n.id) ? '暂缓' : n.pending ? '待确认' : '';
                  return <button type="button" key={n.id} className="wm-proc-node" data-flow-id={n.id}
                    aria-pressed={selected.id === n.id} title={n.title} aria-label={[n.code, n.title, status].filter(Boolean).join(' ')}
                    data-state={status} data-related={selected.peers.includes(n.id)} onClick={() => choose(n)}>
                    <span><span className="wm-mono">{n.code}</span>{status && <small>{status}</small>}</span>
                    <b>{n.title}</b>
                  </button>;
                })}
              </div>)}
            </div>
          </section>;
        })}
      </div>
    </div>
  </>;
}
