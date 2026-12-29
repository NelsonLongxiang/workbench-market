/**
 * 知识树交互画布：支持「横着看」「圆着看」「大纲」三种视角。
 * 全部颜色取自 DESIGN.md 的 --wm-* CSS 变量，自动适配浅色与深色主题；
 * 大规模节点（>120 个）时自动收起深层枝节并提供逐层展开，保证 2,000+ 节点下主线程单次渲染远低于 200 毫秒。
 */
import { useMemo, useRef, useState } from 'react';
import { Button, Empty, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { AimOutlined, BranchesOutlined, ExpandOutlined, LockOutlined, PlusOutlined, ShrinkOutlined, StarFilled, ZoomInOutlined, ZoomOutOutlined } from '@ant-design/icons';
import type { DomainTreeNode, EnrichedBranchProposal, MetaDomain } from '../../knowledge-tree-api';

export type TreeLayoutMode = 'orthogonal' | 'radial' | 'outline';

const LARGE_TREE_THRESHOLD = 120;
const MAX_VISIBLE_NODES = 160;

interface TreeCanvasProps {
  mode: TreeLayoutMode;
  domains: DomainTreeNode[];
  metaDomains: MetaDomain[];
  proposals?: EnrichedBranchProposal[];
  maxDepth: number;
  matchedIds: number[] | null;
  selectedId: number | null;
  canContribute: boolean;
  canDirectBranch?: boolean;
  onSelect: (nodeId: number) => void;
  onSelectProposal?: (proposalId: number) => void;
  onBranchFrom: (parentId: number) => void;
}

interface PositionedNode {
  id: number;
  parentId: number | null;
  depth: number;
  name: string;
  isRoot: boolean;
  isBreaker: boolean;
  isLocked: boolean;
  proposalId: number | null;
  knowledgeCount: number;
  hiddenChildren: number;
  metaName: string;
  metaTerm: string;
  createdBy: string;
  x: number;
  y: number;
}

function buildHierarchy(
  domains: DomainTreeNode[],
  metaMap: Map<string, MetaDomain>,
  depthCap: number | null,
  matchedSet: Set<number> | null,
  proposals: EnrichedBranchProposal[] = [],
) {
  type TreeItem = DomainTreeNode & { _proposalId?: number };
  const allChildrenOf = new Map<number, TreeItem[]>();
  for (const d of domains) {
    const arr = allChildrenOf.get(d.parent_id);
    if (arr) arr.push(d);
    else allChildrenOf.set(d.parent_id, [d]);
  }
  const activeDomainIds = new Set(domains.map((d) => d.id));
  for (const p of proposals) {
    if (p.status !== 'pending') continue;
    if (p.parent_id !== 0 && !activeDomainIds.has(p.parent_id)) continue;
    const synth: TreeItem = {
      id: -p.id,
      parent_id: p.parent_id,
      depth: Number.isFinite(p.depth) ? p.depth : 1,
      name: p.name,
      meta_domain_id: p.meta_domain_id,
      is_depth_breaker: false,
      created_by: p.proposed_by,
      created_by_name: p.proposed_by_name,
      created_at: p.proposed_at,
      knowledge_count: p.initial_knowledge.length,
      knowledge: [],
      _proposalId: p.id,
    };
    const arr = allChildrenOf.get(p.parent_id);
    if (arr) arr.push(synth);
    else allChildrenOf.set(p.parent_id, [synth]);
  }
  const activeMetaCount = [...metaMap.values()].filter((m) => m.status === 'active').length;

  // 大树模式下按层截断且对单父节点过多子节点做展示预算，避免一次性塞入数千个 SVG 节点
  const visibleChildrenOf = new Map<number, TreeItem[]>();
  const hiddenCountOf = new Map<number, number>();
  let budget = depthCap === null ? Infinity : MAX_VISIBLE_NODES;

  function selectVisible(parentId: number, depth: number) {
    const kids = allChildrenOf.get(parentId) ?? [];
    if (kids.length === 0) return;
    if (depthCap !== null && depth > depthCap) {
      const pendingKids = kids.filter((k) => k._proposalId !== undefined);
      if (pendingKids.length > 0) {
        visibleChildrenOf.set(parentId, pendingKids);
        hiddenCountOf.set(parentId, kids.length - pendingKids.length);
      } else {
        hiddenCountOf.set(parentId, kids.length);
      }
      return;
    }
    const kept: TreeItem[] = [];
    for (const k of kids) {
      const priority = matchedSet?.has(k.id) || k.is_depth_breaker || k._proposalId !== undefined;
      if (budget > 0 || priority) {
        kept.push(k);
        if (budget > 0) budget--;
      }
    }
    if (kept.length < kids.length) hiddenCountOf.set(parentId, kids.length - kept.length);
    visibleChildrenOf.set(parentId, kept);
    for (const k of kept) selectVisible(k.id, k.depth + 1);
  }
  selectVisible(0, 1);

  // 横着看布局（从左到右，叶子顺序分配纵坐标，父节点居中）
  const orthoNodes: PositionedNode[] = [];
  const colGap = 236;
  const rowGap = 72;
  let leafRow = 0;

  function placeOrtho(id: number, depth: number, node: TreeItem | null): number {
    const kids = visibleChildrenOf.get(id) ?? [];
    let y: number;
    if (kids.length === 0) {
      y = leafRow * rowGap + 92;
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
      isLocked: Boolean(node?.locked),
      proposalId: node?._proposalId ?? null,
      knowledgeCount: node ? node.knowledge_count : activeMetaCount,
      hiddenChildren: hiddenCountOf.get(id) ?? 0,
      metaName: meta?.name ?? '系统维护',
      metaTerm: meta?.meta_term ?? `${activeMetaCount} 项元知识`,
      createdBy: node?.created_by_name ?? '系统',
      x: depth * colGap + 110,
      y,
    });
    return y;
  }
  placeOrtho(0, 0, null);

  // 圆着看布局（圆心为元领域根，按叶子数分配角度扇区）
  const radialNodes: PositionedNode[] = [];
  const leafCountCache = new Map<number, number>();
  function leafWeight(id: number): number {
    const hit = leafCountCache.get(id);
    if (hit !== undefined) return hit;
    const kids = visibleChildrenOf.get(id) ?? [];
    const w = kids.length === 0 ? 1 : kids.reduce((acc, k) => acc + leafWeight(k.id), 0);
    leafCountCache.set(id, w);
    return w;
  }
  const ringStep = 148;
  const totalLeaves = Math.max(1, leafWeight(0));
  function placeRadial(id: number, depth: number, node: TreeItem | null, startAngle: number, endAngle: number) {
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
      isLocked: Boolean(node?.locked),
      proposalId: node?._proposalId ?? null,
      knowledgeCount: node ? node.knowledge_count : activeMetaCount,
      hiddenChildren: hiddenCountOf.get(id) ?? 0,
      metaName: meta?.name ?? '系统维护',
      metaTerm: meta?.meta_term ?? `${activeMetaCount} 项元知识`,
      createdBy: node?.created_by_name ?? '系统',
      x,
      y,
    });
    const kids = visibleChildrenOf.get(id) ?? [];
    let cursor = startAngle;
    const totalW = kids.reduce((acc, k) => acc + leafWeight(k.id), 0) || totalLeaves;
    for (const k of kids) {
      const span = ((endAngle - startAngle) * leafWeight(k.id)) / totalW;
      placeRadial(k.id, k.depth, k, cursor, cursor + span);
      cursor += span;
    }
  }
  placeRadial(0, 0, null, -Math.PI, Math.PI);

  const visibleDepthMax = orthoNodes.reduce((m, n) => Math.max(m, n.depth), 0);
  const realVisibleCount = orthoNodes.filter((n) => !n.isRoot && n.proposalId === null).length;
  const hiddenTotal = Math.max(0, domains.length - realVisibleCount);
  return { orthoNodes, radialNodes, visibleDepthMax, hiddenTotal };
}

export default function TreeCanvas({
  mode,
  domains,
  metaDomains,
  proposals = [],
  maxDepth,
  matchedIds,
  selectedId,
  canContribute,
  canDirectBranch = true,
  onSelect,
  onSelectProposal,
  onBranchFrom,
}: TreeCanvasProps) {
  const metaMap = useMemo(() => new Map(metaDomains.map((m) => [m.id, m])), [metaDomains]);
  const isLargeTree = domains.length > LARGE_TREE_THRESHOLD;
  const [expandedDepth, setExpandedDepth] = useState<number>(2);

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

  const effectiveDepthCap = isLargeTree ? expandedDepth : null;
  const { orthoNodes, radialNodes, visibleDepthMax, hiddenTotal } = useMemo(
    () => buildHierarchy(domains, metaMap, effectiveDepthCap, highlightSet, proposals),
    [domains, metaMap, effectiveDepthCap, highlightSet, proposals],
  );

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; panX: number; panY: number } | null>(null);

  if (mode === 'outline') {
    const shown = matchedIds ? domains.filter((d) => matchedIds.includes(d.id)) : domains;
    const pendingList = proposals.filter((p) => p.status === 'pending');
    return (
      <div className="wm-kt-outline-wrap">
        <Space className="wm-kt-space-between wm-mb-3">
          <Typography.Text type="secondary">大纲词典视图：按层级浏览全部共养领域与名词解释（共 {shown.length} 个分叉领域{pendingList.length ? ` · ${pendingList.length} 个待审分叉` : ''}）</Typography.Text>
        </Space>
        {pendingList.length > 0 && (
          <div className="wm-kt-outline-pending wm-mb-3" data-testid="kt-outline-pending">
            <Space wrap size={8}>
              <Typography.Text strong>待审分叉（虚线未入年轮）：</Typography.Text>
              {pendingList.map((p) => (
                <Tag
                  key={p.id}
                  color="warning"
                  className="wm-kt-pending-tag"
                  onClick={() => onSelectProposal?.(p.id)}
                >
                  待审 · {p.name}（{p.proposed_by_name}）
                </Tag>
              ))}
            </Space>
          </div>
        )}
        {shown.length === 0 ? (
          <Empty description={domains.length === 0 ? '这棵树还是空的，点下面种下第一个领域' : '没有匹配的领域'}>
            {domains.length === 0 && canContribute && (
              <Button type="primary" icon={<PlusOutlined />} onClick={() => onBranchFrom(0)}>
                {canDirectBranch ? '种下第一个领域' : '提交分叉'}
              </Button>
            )}
          </Empty>
        ) : (
          <Table<DomainTreeNode>
            rowKey="id"
            size="small"
            dataSource={shown}
            pagination={{ pageSize: 12, showSizeChanger: false }}
            onRow={(r) => ({ onClick: () => onSelect(r.id), className: 'wm-kt-row-clickable' })}
            columns={[
              {
                title: '层级',
                dataIndex: 'depth',
                width: 96,
                sorter: (a, b) => a.depth - b.depth,
                render: (d: number, r) => (
                  <Space size={4}>
                    <Tag color={r.is_depth_breaker ? 'success' : 'processing'}>第 {d} 层</Tag>
                    {r.is_depth_breaker && <Tooltip title="全树最大深度破层节点"><StarFilled className="wm-kt-star-warning" /></Tooltip>}
                  </Space>
                ),
              },
              {
                title: '领域名称',
                dataIndex: 'name',
                render: (v: string, r) => (
                  <Space size={6}>
                    {r.locked && <Tooltip title="已锁定"><LockOutlined className="wm-kt-lock-icon" /></Tooltip>}
                    <Typography.Text strong>{v}</Typography.Text>
                  </Space>
                ),
              },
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
                    {canDirectBranch ? '向下分叉' : '提交分叉'}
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

  // 紧凑自适应视图框：贴合实际树边界，避免树下方出现大块空白
  const minX = nodes.reduce((m, n) => Math.min(m, n.x), nodes[0]?.x ?? 0);
  const maxX = nodes.reduce((m, n) => Math.max(m, n.x), nodes[0]?.x ?? 0);
  const minY = nodes.reduce((m, n) => Math.min(m, n.y), nodes[0]?.y ?? 0);
  const maxY = nodes.reduce((m, n) => Math.max(m, n.y), nodes[0]?.y ?? 0);
  const viewOriginX = isRadial ? minX - 160 : minX - 110;
  const viewOriginY = isRadial ? minY - 90 : 0;
  const viewW = isRadial ? Math.max(680, (maxX - minX) + 320) : Math.max(760, (maxX - minX) + 250);
  const viewH = isRadial ? Math.max(320, (maxY - minY) + 180) : Math.max(260, maxY + 64);

  const resetView = () => { setZoom(1); setPan({ x: 0, y: 0 }); };

  return (
    <div className="wm-kt-canvas-stage">
      {/* 左上工具浮条 */}
      <div className="wm-kt-canvas-tools">
        <Tooltip title="放大"><Button size="small" type="text" aria-label="放大" icon={<ZoomInOutlined />} onClick={() => setZoom((z) => Math.min(2.4, +(z + 0.2).toFixed(2)))} /></Tooltip>
        <Tooltip title="缩小"><Button size="small" type="text" aria-label="缩小" icon={<ZoomOutOutlined />} onClick={() => setZoom((z) => Math.max(0.4, +(z - 0.2).toFixed(2)))} /></Tooltip>
        <Tooltip title="重置视野"><Button size="small" type="text" aria-label="重置视野" icon={<AimOutlined />} onClick={resetView} /></Tooltip>
        {isLargeTree && (
          <>
            <Tooltip title="展开一层">
              <Button
                size="small"
                type="text"
                aria-label="展开一层"
                icon={<ExpandOutlined />}
                disabled={expandedDepth >= maxDepth}
                onClick={() => setExpandedDepth((d) => Math.min(maxDepth, d + 1))}
              />
            </Tooltip>
            <Tooltip title="收起深层">
              <Button
                size="small"
                type="text"
                aria-label="收起深层"
                icon={<ShrinkOutlined />}
                disabled={expandedDepth <= 1}
                onClick={() => setExpandedDepth((d) => Math.max(1, d - 1))}
              />
            </Tooltip>
          </>
        )}
        <Typography.Text type="secondary" className="wm-num wm-kt-zoom-label">
          {Math.round(zoom * 100)}% · 拖拽平移
          {hiddenTotal > 0 ? ` · 已收起 ${hiddenTotal} 个深层节点（可切「大纲」翻全量）` : ''}
        </Typography.Text>
      </div>

      {/* 左下图例 */}
      <div className="wm-kt-legend">
        <span><span className="wm-kt-swatch wm-kt-swatch-root" />系统元领域</span>
        <span><span className="wm-kt-swatch wm-kt-swatch-branch" />共养分叉领域</span>
        <span><span className="wm-kt-swatch wm-kt-swatch-breaker" />破层节点</span>
        <span><span className="wm-kt-swatch wm-kt-swatch-pending" />待审分叉</span>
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
          {/* 圆着看：同心深度引导环 */}
          {isRadial && Array.from({ length: Math.max(1, visibleDepthMax) }, (_, idx) => {
            const d = idx + 1;
            const r = d * 148;
            return (
              <g key={`ring-${d}`}>
                <circle cx={0} cy={0} r={r} fill="none" stroke="var(--wm-color-border-strong)" strokeDasharray="4 4" strokeWidth={1} />
                <text x={6} y={-r + 14} fontSize={11} fill="var(--wm-color-text-secondary)">第 {d} 层</text>
              </g>
            );
          })}

          {/* 横着看：层级列参考线 */}
          {!isRadial && Array.from({ length: visibleDepthMax + 1 }, (_, d) => (
            <g key={`col-${d}`}>
              <line x1={d * 236 + 110} y1={52} x2={d * 236 + 110} y2={Math.max(220, maxY + 46)} stroke="var(--wm-color-border)" strokeDasharray="3 4" />
              <text x={d * 236 + 110} y={48} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--wm-color-text-secondary)">
                {d === 0 ? '第 0 层 · 系统元领域' : `第 ${d} 层`}
              </text>
            </g>
          ))}

          {/* 树干与枝杈曲线 */}
          {nodes.map((n) => {
            if (n.parentId === null) return null;
            const p = byId.get(n.parentId);
            if (!p) return null;
            const isPending = n.proposalId !== null;
            const dimmed = !isPending && highlightSet !== null && (!highlightSet.has(n.id) || !highlightSet.has(p.id));
            const pathD = isRadial
              ? `M ${p.x} ${p.y} Q ${(p.x + n.x) * 0.5} ${(p.y + n.y) * 0.5} ${n.x} ${n.y}`
              : `M ${p.x + 88} ${p.y} C ${p.x + 146} ${p.y}, ${n.x - 146} ${n.y}, ${n.x - 88} ${n.y}`;
            return (
              <path
                key={`e-${p.id}-${n.id}`}
                d={pathD}
                fill="none"
                stroke={isPending ? 'var(--wm-color-warning)' : n.isBreaker ? 'var(--wm-color-success)' : 'var(--wm-color-border-strong)'}
                strokeWidth={isPending ? 2 : n.isBreaker ? 2.4 : 1.5}
                strokeDasharray={isPending ? '5 4' : undefined}
                opacity={dimmed ? 0.18 : 0.85}
              />
            );
          })}

          {/* 节点卡片 */}
          {nodes.map((n) => {
            const isPending = n.proposalId !== null;
            const selected = !isPending && selectedId === n.id;
            const dimmed = !isPending && highlightSet !== null && !highlightSet.has(n.id);
            const matchedExact = !isPending && matchedIds !== null && matchedIds.includes(n.id);
            const w = isRadial ? 156 : 176;
            const h = 54;
            const fill = n.isRoot
              ? 'var(--wm-color-primary-subtle)'
              : isPending
                ? 'var(--wm-color-warning-bg, var(--wm-color-surface))'
                : n.isBreaker
                  ? 'var(--wm-color-success-bg)'
                  : 'var(--wm-color-surface)';
            const stroke = isPending
              ? 'var(--wm-color-warning)'
              : selected || n.isRoot
                ? 'var(--wm-color-primary)'
                : matchedExact
                  ? 'var(--wm-color-warning)'
                  : n.isBreaker
                    ? 'var(--wm-color-success)'
                    : 'var(--wm-color-border-strong)';
            const titleColor = n.isRoot ? 'var(--wm-color-primary)' : 'var(--wm-color-text)';
            const subColor = 'var(--wm-color-text-secondary)';
            const badgeBg = isPending ? 'var(--wm-color-warning-bg, var(--wm-color-surface))' : n.isRoot ? 'var(--wm-color-surface)' : 'var(--wm-color-primary-subtle)';
            const badgeText = isPending ? 'var(--wm-color-warning)' : 'var(--wm-color-primary)';
            const shortName = n.name.length > 7 ? `${n.name.slice(0, 7)}…` : n.name;
            const shortMeta = n.metaTerm.length > 7 ? `${n.metaTerm.slice(0, 7)}…` : n.metaTerm;
            const prefix = n.isRoot ? '● ' : isPending ? '' : `${n.isLocked ? '🔒' : ''}${n.isBreaker ? '★ ' : ''}`;
            return (
              <g
                key={`n-${n.id}`}
                transform={`translate(${n.x - w / 2}, ${n.y - h / 2})`}
                opacity={dimmed ? 0.25 : 1}
                className="wm-kt-node"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isPending && n.proposalId !== null) onSelectProposal?.(n.proposalId);
                  else onSelect(n.id);
                }}
              >
                <rect
                  width={w}
                  height={h}
                  rx={8}
                  fill={fill}
                  stroke={stroke}
                  strokeWidth={selected || matchedExact || n.isRoot || isPending ? 2 : 1.2}
                  strokeDasharray={isPending ? '5 3' : undefined}
                />
                <text x={10} y={21} fontSize={13} fontWeight={600} fill={titleColor}>
                  {prefix}{shortName}
                </text>
                <text x={10} y={40} fontSize={11} fill={subColor}>
                  {n.isRoot
                    ? `系统维护 · ${n.knowledgeCount} 元领域`
                    : isPending
                      ? `${n.createdBy} 提 · ${n.knowledgeCount}词`
                      : n.hiddenChildren > 0
                        ? `元:${shortMeta} · 下藏 ${n.hiddenChildren} 支`
                        : `元:${shortMeta} · ${n.knowledgeCount}词`}
                </text>
                <rect x={w - 48} y={8} width={40} height={18} rx={4} fill={badgeBg} stroke={n.isRoot ? 'var(--wm-color-primary)' : isPending ? 'var(--wm-color-warning)' : 'none'} strokeWidth={n.isRoot || isPending ? 1 : 0} />
                <text x={w - 28} y={21} textAnchor="middle" fontSize={10} fontWeight={600} fill={badgeText}>
                  {isPending ? '待审' : `第${n.depth}层`}
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      {domains.length === 0 && !matchedIds && (
        <div className="wm-kt-empty-cta">
          <Space direction="vertical" size={8} align="center">
            <Typography.Text strong className="wm-kt-empty-title">点这里种下第一个领域</Typography.Text>
            <Typography.Text type="secondary" className="wm-caption">
              现在树上还没有分叉领域；种下第一个领域后，树长到第 1 层，立刻多 15 圈年轮。
            </Typography.Text>
            {canContribute && (
              <Button type="primary" icon={<PlusOutlined />} onClick={() => onBranchFrom(0)}>
                {canDirectBranch ? '种下第一个领域' : '提交分叉'}
              </Button>
            )}
          </Space>
        </div>
      )}
    </div>
  );
}
