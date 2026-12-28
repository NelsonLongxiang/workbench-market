/**
 * 知识树交互画布：支持「正交层级树」「径向植物树」「大纲词典」三种视角。
 * 全部颜色取自 DESIGN.md 的 --wm-* CSS 变量，自动适配浅色与深色主题，
 * 支持拖拽平移、滚轮缩放、搜索路径高亮与节点点击下钻。
 */
import { useMemo, useRef, useState } from 'react';
import { Button, Empty, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { AimOutlined, BranchesOutlined, LockOutlined, PlusOutlined, StarFilled, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
import type { DomainTreeNode, MetaDomain } from '../../knowledge-tree-api';

export type TreeLayoutMode = 'orthogonal' | 'radial' | 'outline';

interface TreeCanvasProps {
  mode: TreeLayoutMode;
  domains: DomainTreeNode[];
  metaDomains: MetaDomain[];
  maxDepth: number;
  matchedIds: number[] | null;
  selectedId: number | null;
  canContribute: boolean;
  onSelect: (nodeId: number) => void;
  onBranchFrom: (parentId: number) => void;
}

interface PositionedNode {
  id: number;
  parentId: number | null;
  depth: number;
  name: string;
  isRoot: boolean;
  isBreaker: boolean;
  knowledgeCount: number;
  metaName: string;
  metaTerm: string;
  createdBy: string;
  x: number;
  y: number;
}

function buildHierarchy(domains: DomainTreeNode[], metaMap: Map<string, MetaDomain>) {
  const childrenOf = new Map<number, DomainTreeNode[]>();
  for (const d of domains) {
    const arr = childrenOf.get(d.parent_id);
    if (arr) arr.push(d);
    else childrenOf.set(d.parent_id, [d]);
  }
  const activeMetaCount = [...metaMap.values()].filter((m) => m.status === 'active').length;

  // 正交树布局（从左到右，叶子顺序分配纵坐标，父节点居中）
  const orthoNodes: PositionedNode[] = [];
  const colGap = 248;
  const rowGap = 78;
  let leafRow = 0;

  function placeOrtho(id: number, depth: number, node: DomainTreeNode | null): number {
    const kids = childrenOf.get(id) ?? [];
    let y: number;
    if (kids.length === 0) {
      y = leafRow * rowGap + 60;
      leafRow++;
    } else {
      const ys = kids.map((k) => placeOrtho(k.id, k.depth, k));
      y = (ys[0] + ys[ys.length - 1]) / 2;
    }
    const meta = node ? metaMap.get(node.meta_domain_id) : undefined;
    orthoNodes.push({
      id,
      parentId: node ? node.parent_id : null,
      depth,
      name: node ? node.name : '元领域（系统根）',
      isRoot: !node,
      isBreaker: node ? node.is_depth_breaker : false,
      knowledgeCount: node ? node.knowledge_count : activeMetaCount,
      metaName: meta?.name ?? '系统维护',
      metaTerm: meta?.meta_term ?? `${activeMetaCount} 项元知识`,
      createdBy: node?.created_by_name ?? '系统',
      x: depth * colGap + 120,
      y,
    });
    return y;
  }
  placeOrtho(0, 0, null);

  // 径向植物树布局（圆心为元领域根，按叶子数分配角度扇区）
  const radialNodes: PositionedNode[] = [];
  const leafCountCache = new Map<number, number>();
  function leafWeight(id: number): number {
    const hit = leafCountCache.get(id);
    if (hit !== undefined) return hit;
    const kids = childrenOf.get(id) ?? [];
    const w = kids.length === 0 ? 1 : kids.reduce((acc, k) => acc + leafWeight(k.id), 0);
    leafCountCache.set(id, w);
    return w;
  }
  const ringStep = 152;
  const totalLeaves = Math.max(1, leafWeight(0));
  function placeRadial(id: number, depth: number, node: DomainTreeNode | null, startAngle: number, endAngle: number) {
    const midAngle = (startAngle + endAngle) / 2;
    const r = depth * ringStep;
    const x = depth === 0 ? 0 : Math.cos(midAngle) * r;
    const y = depth === 0 ? 0 : Math.sin(midAngle) * r;
    const meta = node ? metaMap.get(node.meta_domain_id) : undefined;
    radialNodes.push({
      id,
      parentId: node ? node.parent_id : null,
      depth,
      name: node ? node.name : '元领域（系统根）',
      isRoot: !node,
      isBreaker: node ? node.is_depth_breaker : false,
      knowledgeCount: node ? node.knowledge_count : activeMetaCount,
      metaName: meta?.name ?? '系统维护',
      metaTerm: meta?.meta_term ?? `${activeMetaCount} 项元知识`,
      createdBy: node?.created_by_name ?? '系统',
      x,
      y,
    });
    const kids = childrenOf.get(id) ?? [];
    let cursor = startAngle;
    const totalW = kids.reduce((acc, k) => acc + leafWeight(k.id), 0) || totalLeaves;
    for (const k of kids) {
      const span = ((endAngle - startAngle) * leafWeight(k.id)) / totalW;
      placeRadial(k.id, k.depth, k, cursor, cursor + span);
      cursor += span;
    }
  }
  placeRadial(0, 0, null, -Math.PI, Math.PI);

  return { orthoNodes, radialNodes, childrenOf };
}

export default function TreeCanvas({
  mode,
  domains,
  metaDomains,
  maxDepth,
  matchedIds,
  selectedId,
  canContribute,
  onSelect,
  onBranchFrom,
}: TreeCanvasProps) {
  const metaMap = useMemo(() => new Map(metaDomains.map((m) => [m.id, m])), [metaDomains]);
  const { orthoNodes, radialNodes } = useMemo(() => buildHierarchy(domains, metaMap), [domains, metaMap]);

  // 命中路径集合（命中节点及其全部祖先，用于搜索高亮）
  const highlightSet = useMemo(() => {
    if (!matchedIds) return null;
    const parentOf = new Map<number, number>();
    for (const d of domains) parentOf.set(d.id, d.parent_id);
    const s = new Set<number>([0]);
    for (const id of matchedIds) {
      let cur: number | undefined = id;
      while (cur !== undefined) {
        s.add(cur);
        cur = parentOf.get(cur);
      }
    }
    return s;
  }, [domains, matchedIds]);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);

  if (mode === 'outline') {
    const shown = matchedIds ? domains.filter((d) => matchedIds.includes(d.id)) : domains;
    return (
      <div className="wm-kt-outline-wrap">
        <Space className="wm-kt-space-between wm-mb-3">
          <Typography.Text type="secondary">大纲词典视图：按层级浏览全部共养领域与名词解释（共 {shown.length} 个分叉领域）</Typography.Text>
          {canContribute && (
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => onBranchFrom(0)}>
              从元领域根新建分叉
            </Button>
          )}
        </Space>
        {shown.length === 0 ? (
          <Empty description="暂无匹配的分叉领域，点击上方按钮开启第一条知识分支" />
        ) : (
          <Table<DomainTreeNode>
            rowKey="id"
            size="small"
            dataSource={shown}
            pagination={{ pageSize: 15, showSizeChanger: false }}
            onRow={(r) => ({ onClick: () => onSelect(r.id), className: 'wm-kt-row-clickable' })}
            columns={[
              {
                title: '层级',
                dataIndex: 'depth',
                width: 82,
                sorter: (a, b) => a.depth - b.depth,
                render: (d: number, r) => (
                  <Space size={4}>
                    <Tag color={r.is_depth_breaker ? 'success' : 'processing'}>d={d}</Tag>
                    {r.is_depth_breaker && <Tooltip title="全树最大深度破层节点"><StarFilled className="wm-kt-star-warning" /></Tooltip>}
                  </Space>
                ),
              },
              { title: '领域名称', dataIndex: 'name', render: (v: string) => <Typography.Text strong>{v}</Typography.Text> },
              {
                title: '绑定系统元领域知识',
                dataIndex: 'meta_domain_id',
                render: (id: string) => {
                  const m = metaMap.get(id);
                  return m ? <Space size={4}><Tag>{m.name}</Tag><Typography.Text type="secondary">{m.meta_term}</Typography.Text></Space> : id;
                },
              },
              {
                title: '知识词条',
                dataIndex: 'knowledge_count',
                width: 96,
                align: 'right',
                render: (n: number) => <span className="wm-num">{n} 条</span>,
              },
              { title: '创建人', dataIndex: 'created_by_name', width: 120 },
              {
                title: '操作',
                key: 'act',
                width: 110,
                render: (_: unknown, r) => canContribute ? (
                  <Button size="small" type="link" icon={<BranchesOutlined />} onClick={(e) => { e.stopPropagation(); onBranchFrom(r.id); }}>
                    向下分叉
                  </Button>
                ) : null,
              },
            ]}
          />
        )}
      </div>
    );
  }

  const nodes = mode === 'radial' ? radialNodes : orthoNodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isRadial = mode === 'radial';

  // 自适应视图框中心
  const maxX = nodes.reduce((m, n) => Math.max(m, n.x), 400);
  const minX = nodes.reduce((m, n) => Math.min(m, n.x), 0);
  const maxY = nodes.reduce((m, n) => Math.max(m, n.y), 300);
  const minY = nodes.reduce((m, n) => Math.min(m, n.y), 0);
  const padX = isRadial ? 460 : 80;
  const padY = isRadial ? 340 : 60;
  const viewOriginX = isRadial ? -padX : Math.min(0, minX - padX);
  const viewOriginY = isRadial ? -padY : Math.min(0, minY - padY);
  const viewW = isRadial ? Math.max(920, (maxX - minX) + 380) : Math.max(920, maxX - minX + 320);
  const viewH = isRadial ? Math.max(660, (maxY - minY) + 320) : Math.max(540, maxY - minY + 180);

  const resetView = () => { setZoom(1); setPan({ x: 0, y: 0 }); };

  return (
    <div className="wm-kt-canvas-stage">
      {/* 左上工具浮条 */}
      <div className="wm-kt-canvas-tools">
        <Tooltip title="放大"><Button size="small" type="text" aria-label="放大" icon={<ZoomInOutlined />} onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.2).toFixed(2)))} /></Tooltip>
        <Tooltip title="缩小"><Button size="small" type="text" aria-label="缩小" icon={<ZoomOutOutlined />} onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.2).toFixed(2)))} /></Tooltip>
        <Tooltip title="重置视野"><Button size="small" type="text" aria-label="重置视野" icon={<AimOutlined />} onClick={resetView} /></Tooltip>
        <Typography.Text type="secondary" className="wm-num wm-kt-zoom-label">
          {Math.round(zoom * 100)}% · 拖拽平移
        </Typography.Text>
      </div>

      {/* 右上快捷建枝 */}
      {canContribute && (
        <div className="wm-kt-canvas-action">
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => onBranchFrom(selectedId ?? 0)}>
            {selectedId && selectedId > 0 ? '在选中节点下分叉' : '从元领域根分叉'}
          </Button>
        </div>
      )}

      {/* 左下图例 */}
      <div className="wm-kt-legend">
        <span><span className="wm-kt-swatch wm-kt-swatch-root" />系统元领域</span>
        <span><span className="wm-kt-swatch wm-kt-swatch-branch" />共养分叉领域</span>
        <span><span className="wm-kt-swatch wm-kt-swatch-breaker" />最大深度破层节点</span>
      </div>

      <svg
        width="100%"
        height="100%"
        viewBox={`${viewOriginX} ${viewOriginY} ${viewW} ${viewH}`}
        className={dragging ? 'wm-kt-svg wm-kt-svg-grabbing' : 'wm-kt-svg'}
        onWheel={(e) => {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.1 : 0.91;
          setZoom((z) => Math.max(0.35, Math.min(2.6, +(z * factor).toFixed(3))));
        }}
        onMouseDown={(e) => {
          dragRef.current = { startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y };
          setDragging(true);
        }}
        onMouseMove={(e) => {
          if (!dragRef.current) return;
          const dx = (e.clientX - dragRef.current.startX) / zoom;
          const dy = (e.clientY - dragRef.current.startY) / zoom;
          setPan({ x: dragRef.current.panX + dx, y: dragRef.current.panY + dy });
        }}
        onMouseUp={() => { dragRef.current = null; setDragging(false); }}
        onMouseLeave={() => { dragRef.current = null; setDragging(false); }}
      >
        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* 径向同心深度引导环 */}
          {isRadial && Array.from({ length: Math.max(1, maxDepth) }, (_, idx) => {
            const d = idx + 1;
            const r = d * 152;
            return (
              <g key={`ring-${d}`}>
                <circle cx={0} cy={0} r={r} fill="none" stroke="var(--wm-color-border-strong)" strokeDasharray="4 4" strokeWidth={1} />
                <text x={6} y={-r + 14} fontSize={11} fill="var(--wm-color-text-secondary)" fontFamily="var(--wm-font-mono)">d={d}</text>
              </g>
            );
          })}

          {/* 正交层级列参考线 */}
          {!isRadial && Array.from({ length: maxDepth + 1 }, (_, d) => (
            <g key={`col-${d}`}>
              <line x1={d * 248 + 120} y1={16} x2={d * 248 + 120} y2={Math.max(480, maxY + 80)} stroke="var(--wm-color-border)" strokeDasharray="3 4" />
              <text x={d * 248 + 120} y={24} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--wm-color-text-secondary)" fontFamily="var(--wm-font-mono)">
                {d === 0 ? 'd=0 系统元领域' : `d=${d} 层`}
              </text>
            </g>
          ))}

          {/* 树干与枝杈曲线 */}
          {nodes.map((n) => {
            if (n.parentId === null) return null;
            const p = byId.get(n.parentId);
            if (!p) return null;
            const dimmed = highlightSet !== null && (!highlightSet.has(n.id) || !highlightSet.has(p.id));
            const pathD = isRadial
              ? `M ${p.x} ${p.y} Q ${(p.x + n.x) * 0.5} ${(p.y + n.y) * 0.5} ${n.x} ${n.y}`
              : `M ${p.x + 86} ${p.y} C ${p.x + 152} ${p.y}, ${n.x - 152} ${n.y}, ${n.x - 86} ${n.y}`;
            return (
              <path
                key={`e-${p.id}-${n.id}`}
                d={pathD}
                fill="none"
                stroke={n.isBreaker ? 'var(--wm-color-success)' : 'var(--wm-color-border-strong)'}
                strokeWidth={n.isBreaker ? 2.4 : 1.5}
                opacity={dimmed ? 0.18 : 0.85}
              />
            );
          })}

          {/* 节点卡片 */}
          {nodes.map((n) => {
            const selected = selectedId === n.id;
            const dimmed = highlightSet !== null && !highlightSet.has(n.id);
            const matchedExact = matchedIds !== null && matchedIds.includes(n.id);
            const w = isRadial ? 148 : 172;
            const h = 54;
            const fill = n.isRoot
              ? 'var(--wm-color-primary-subtle)'
              : n.isBreaker
                ? 'var(--wm-color-success-bg)'
                : 'var(--wm-color-surface)';
            const stroke = selected || n.isRoot
              ? 'var(--wm-color-primary)'
              : matchedExact
                ? 'var(--wm-color-warning)'
                : n.isBreaker
                  ? 'var(--wm-color-success)'
                  : 'var(--wm-color-border-strong)';
            const titleColor = n.isRoot ? 'var(--wm-color-primary)' : 'var(--wm-color-text)';
            const subColor = 'var(--wm-color-text-secondary)';
            const badgeBg = n.isRoot ? 'var(--wm-color-surface)' : 'var(--wm-color-primary-subtle)';
            const badgeText = 'var(--wm-color-primary)';
            const shortName = n.name.length > 10 ? `${n.name.slice(0, 10)}…` : n.name;
            const shortMeta = n.metaTerm.length > 9 ? `${n.metaTerm.slice(0, 9)}…` : n.metaTerm;
            return (
              <g
                key={`n-${n.id}`}
                transform={`translate(${n.x - w / 2}, ${n.y - h / 2})`}
                opacity={dimmed ? 0.25 : 1}
                className="wm-kt-node"
                onClick={(e) => { e.stopPropagation(); onSelect(n.id); }}
              >
                <rect
                  width={w}
                  height={h}
                  rx={8}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={selected || matchedExact || n.isRoot ? 2 : 1.2}
                />
                <text x={10} y={21} fontSize={13} fontWeight={600} fill={titleColor}>
                  {n.isRoot ? '● ' : n.isBreaker ? '★ ' : ''}{shortName}
                </text>
                <text x={10} y={40} fontSize={11} fill={subColor}>
                  {n.isRoot ? `系统维护 · ${n.knowledgeCount} 元领域` : `元:${shortMeta} · ${n.knowledgeCount}词`}
                </text>
                <rect x={w - 34} y={8} width={26} height={18} rx={4} fill={badgeBg} stroke={n.isRoot ? 'var(--wm-color-primary)' : 'none'} strokeWidth={n.isRoot ? 1 : 0} />
                <text x={w - 21} y={21} textAnchor="middle" fontSize={10} fontWeight={600} fontFamily="var(--wm-font-mono)" fill={badgeText}>
                  d{n.depth}
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      {domains.length === 0 && (
        <div className="wm-kt-empty-hint">
          <Space direction="vertical" size={4}>
            <Typography.Text strong><LockOutlined /> 系统元领域已就绪</Typography.Text>
            <Typography.Text type="secondary" className="wm-caption">
              点击「从元领域根分叉」建立第 1 层领域节点，即可触发全树首次破层（S₁=163，新增 15 圈年轮）。
            </Typography.Text>
          </Space>
        </div>
      )}
    </div>
  );
}
