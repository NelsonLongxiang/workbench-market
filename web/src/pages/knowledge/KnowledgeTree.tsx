/**
 * 知识树（/knowledge-tree）Cordis 插件主页面：
 *   · 顶部总账条：当前最大深度 d_max、累计年轮 π(S)、当前合值 S 与四类计数、全团队共养统计与里程碑进度；
 *   · 三主视角切换：「知识树视图」（正交树 / 径向植物树 / 大纲词典）、「年轮生长视图」（红杉无限年轮剖面 + 破层流水 + 贡献榜）、「系统元领域」（全员只读、管理员可维护）；
 *   · 节点右侧抽屉：查看绑定的系统元领域知识、全量知识名词解释、就地补充名词解释、发起向下分叉（带实时破层/年轮增量预览）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert, App, Button, Card, Col, Descriptions, Divider, Drawer, Empty, Form, Input, List, Modal, Progress, Row, Segmented, Select, Skeleton, Space, Table, Tag, Typography,
} from 'antd';
import {
  ApartmentOutlined, BranchesOutlined, CompassOutlined, EditOutlined, LockOutlined, PlusOutlined, ReloadOutlined, SearchOutlined, StarFilled, UnorderedListOutlined,
} from '@ant-design/icons';
import WmPage from '../../components/WmPage';
import RelTime from '../../components/RelTime';
import {
  fmtBig, knowledgeTreeApi,
  type BranchPreview, type DomainTreeNode, type GrowthEvent, type KnowledgeRingsResponse, type KnowledgeTreeResponse, type KnowledgeTreeStateResponse, type MetaDomain,
} from '../../knowledge-tree-api';
import TreeCanvas, { type TreeLayoutMode } from './TreeCanvas';
import RingsCanvas from './RingsCanvas';
import './knowledge-tree.css';

type MainTab = 'tree' | 'rings' | 'meta';

export default function KnowledgeTree() {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<KnowledgeTreeStateResponse | null>(null);
  const [tree, setTree] = useState<KnowledgeTreeResponse | null>(null);
  const [rings, setRings] = useState<KnowledgeRingsResponse | null>(null);

  const [tab, setTab] = useState<MainTab>('tree');
  const [layout, setLayout] = useState<TreeLayoutMode>('orthogonal');
  const [query, setQuery] = useState('');
  const [depthFilter, setDepthFilter] = useState<number | undefined>(undefined);
  const [metaFilter, setMetaFilter] = useState<string | undefined>(undefined);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // 分叉弹窗状态
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [branchParentId, setBranchParentId] = useState<number>(0);
  const [branchPreview, setBranchPreview] = useState<BranchPreview | null>(null);
  const [branchSubmitting, setBranchSubmitting] = useState(false);
  const [branchForm] = Form.useForm();

  // 补充知识表单
  const [knowSubmitting, setKnowSubmitting] = useState(false);
  const [knowForm] = Form.useForm();

  // 系统维护元领域弹窗
  const [metaModalOpen, setMetaModalOpen] = useState(false);
  const [metaEditing, setMetaEditing] = useState<MetaDomain | null>(null);
  const [metaSubmitting, setMetaSubmitting] = useState(false);
  const [metaForm] = Form.useForm();

  const loadAll = useCallback(async (opts?: { q?: string; depth?: number; meta_domain_id?: string }) => {
    setError(null);
    try {
      const [s, t, r] = await Promise.all([
        knowledgeTreeApi.getState(),
        knowledgeTreeApi.getTree(opts ?? { q: query || undefined, depth: depthFilter, meta_domain_id: metaFilter }),
        knowledgeTreeApi.getRings(),
      ]);
      setState(s);
      setTree(t);
      setRings(r);
    } catch (e) {
      setError((e as Error).message || '读取知识树失败');
    } finally {
      setLoading(false);
    }
  }, [query, depthFilter, metaFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const metaMap = useMemo(() => new Map((tree?.meta_domains ?? []).map((m) => [m.id, m])), [tree]);
  const activeMeta = useMemo(() => (tree?.meta_domains ?? []).filter((m) => m.status === 'active'), [tree]);
  const selectedDomain = useMemo<DomainTreeNode | null>(
    () => (selectedId && selectedId > 0 ? (tree?.domains ?? []).find((d) => d.id === selectedId) ?? null : null),
    [selectedId, tree],
  );
  const selectedChildren = useMemo(
    () => (selectedId !== null ? (tree?.domains ?? []).filter((d) => d.parent_id === selectedId) : []),
    [selectedId, tree],
  );

  const openNode = (nodeId: number) => {
    setSelectedId(nodeId);
    setDrawerOpen(true);
    knowForm.resetFields();
  };

  const openBranchModal = async (parentId: number) => {
    setBranchParentId(parentId);
    setBranchModalOpen(true);
    setBranchPreview(null);
    branchForm.resetFields();
    branchForm.setFieldsValue({
      meta_domain_id: activeMeta[0]?.id,
      initial_knowledge: [{ term: '', definition: '' }],
    });
    try {
      const p = await knowledgeTreeApi.previewBranch(parentId);
      setBranchPreview(p);
    } catch (e) {
      void message.error((e as Error).message);
    }
  };

  const handleCreateBranch = async () => {
    try {
      const vals = await branchForm.validateFields();
      setBranchSubmitting(true);
      const res = await knowledgeTreeApi.createBranch({
        parent_id: branchParentId,
        name: vals.name,
        meta_domain_id: vals.meta_domain_id,
        initial_knowledge: vals.initial_knowledge,
      });
      setBranchModalOpen(false);
      if (res.growth_event) {
        void message.success(`突破第 ${res.growth_event.depth} 层！合值 ${fmtBig(res.growth_event.sum_value)}，新增 ${fmtBig(res.growth_event.rings_added)} 圈年轮`);
      } else {
        void message.success(`已新增分叉领域「${res.domain.name}」`);
      }
      await loadAll();
      setSelectedId(res.domain.id);
      setDrawerOpen(true);
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return;
      void message.error((e as Error).message);
    } finally {
      setBranchSubmitting(false);
    }
  };

  const handleAddKnowledge = async () => {
    if (!selectedDomain) return;
    try {
      const vals = await knowForm.validateFields();
      setKnowSubmitting(true);
      await knowledgeTreeApi.addKnowledge({
        domain_id: selectedDomain.id,
        term: vals.term,
        definition: vals.definition,
      });
      knowForm.resetFields();
      void message.success(`已为「${selectedDomain.name}」补充名词解释`);
      await loadAll();
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return;
      void message.error((e as Error).message);
    } finally {
      setKnowSubmitting(false);
    }
  };

  const openMetaEditor = (meta: MetaDomain | null) => {
    setMetaEditing(meta);
    setMetaModalOpen(true);
    metaForm.resetFields();
    if (meta) {
      metaForm.setFieldsValue(meta);
    } else {
      metaForm.setFieldsValue({ category: '扩展元领域', status: 'active' });
    }
  };

  const handleSaveMeta = async () => {
    try {
      const vals = await metaForm.validateFields();
      setMetaSubmitting(true);
      await knowledgeTreeApi.upsertMeta(vals);
      setMetaModalOpen(false);
      void message.success(metaEditing ? '系统元领域已更新' : '系统元领域已新增');
      await loadAll();
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return;
      void message.error((e as Error).message);
    } finally {
      setMetaSubmitting(false);
    }
  };

  const canContribute = state?.can.contribute ?? false;
  const canManageMeta = state?.can.manage_meta ?? false;

  return (
    <WmPage
      extra={(
        <Space size={8}>
          <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadAll()}>刷新</Button>
          {canContribute && (
            <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => void openBranchModal(0)}>
              新增分叉
            </Button>
          )}
        </Space>
      )}
    >
      <Space direction="vertical" size={12} className="wm-w-full">
        <Typography.Paragraph className="wm-page-intro wm-kt-intro">
          全团队共养的无限生长知识树：系统维护元领域骨架，领域按层分叉并绑定元领域知识；全树最大深度每突破一层则计数倍增，合值每跨过一个质数阈值即增一圈年轮，不设生长上限。
        </Typography.Paragraph>

        {error && (
          <Alert
            type="warning"
            showIcon
            message={`未读到知识树数据：${error}`}
            action={<Button size="small" onClick={() => void loadAll()}>再试一次</Button>}
          />
        )}

        {loading && !state ? (
          <Card><Skeleton active paragraph={{ rows: 6 }} /></Card>
        ) : state && tree && rings ? (
          <>
            {/* 顶部 4 格总账卡片 */}
            <Row gutter={12}>
              <Col span={6}>
                <Card size="small">
                  <div className="wm-stat-label">当前最大深度 d_max</div>
                  <div className="wm-num wm-display wm-kt-stat-value wm-kt-stat-primary">
                    d = {state.max_depth}
                  </div>
                  <Typography.Text type="secondary" className="wm-caption">
                    下一破层 d={state.max_depth + 1} 将新增 <span className="wm-num">+{fmtBig(state.next_depth_preview.rings_added)}</span> 轮
                  </Typography.Text>
                </Card>
              </Col>
              <Col span={6}>
                <Card size="small">
                  <div className="wm-stat-label">累计年轮 π(S)</div>
                  <div className="wm-num wm-display wm-kt-stat-value wm-kt-stat-success">
                    {fmtBig(state.formula.rings_total)} 轮
                  </div>
                  <Typography.Text type="secondary" className="wm-caption">
                    已跨质数 <span className="wm-num">{fmtBig(state.formula.last_prime)}</span> · 下一质数 <span className="wm-num">{fmtBig(state.formula.next_prime)}</span>
                  </Typography.Text>
                </Card>
              </Col>
              <Col span={6}>
                <Card size="small">
                  <div className="wm-stat-label">当前合值 S_d（无上限）</div>
                  <div className="wm-num wm-display wm-kt-stat-value wm-kt-stat-text">
                    {fmtBig(state.formula.sum_value)}
                  </div>
                  <Typography.Text type="secondary" className="wm-kt-mono-caption">
                    域 {fmtBig(state.formula.domain_count)} + 知 7 + 元 {fmtBig(state.formula.meta_count)} + 元知 10
                  </Typography.Text>
                </Card>
              </Col>
              <Col span={6}>
                <Card size="small">
                  <div className="wm-stat-label">
                    里程碑 · {state.milestone.current.name}
                  </div>
                  <Progress
                    percent={Math.round(state.milestone.ratio * 100)}
                    size="small"
                    status="normal"
                    className="wm-kt-progress"
                  />
                  <Typography.Text type="secondary" className="wm-caption">
                    距「{state.milestone.next.name}」({fmtBig(state.milestone.next.rings)} 轮) 还差 <span className="wm-num">{fmtBig(state.milestone.rings_to_next)}</span> 轮
                  </Typography.Text>
                </Card>
              </Col>
            </Row>

            {/* 视图切换栏 */}
            <Card size="small">
              <Space wrap className="wm-kt-toolbar">
                <Segmented<MainTab>
                  value={tab}
                  onChange={setTab}
                  options={[
                    { label: `知识树视图 (${state.totals.domains})`, value: 'tree', icon: <ApartmentOutlined /> },
                    { label: `年轮生长视图 (${fmtBig(state.formula.rings_total)} 轮)`, value: 'rings', icon: <CompassOutlined /> },
                    { label: `系统元领域 (${state.totals.meta_active})`, value: 'meta', icon: <LockOutlined /> },
                  ]}
                />

                {tab === 'tree' && (
                  <Space wrap size={8}>
                    <Input
                      size="small"
                      allowClear
                      prefix={<SearchOutlined />}
                      placeholder="搜领域、名词解释、元知识、贡献人"
                      className="wm-kt-search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    <Select<number | undefined>
                      size="small"
                      allowClear
                      placeholder="全部层级"
                      className="wm-kt-depth-select"
                      value={depthFilter}
                      onChange={setDepthFilter}
                      options={Array.from({ length: state.max_depth + 1 }, (_, d) => ({ value: d, label: d === 0 ? 'd=0 根' : `第 ${d} 层` }))}
                    />
                    <Select<string | undefined>
                      size="small"
                      allowClear
                      placeholder="按系统元领域筛"
                      className="wm-kt-meta-select"
                      value={metaFilter}
                      onChange={setMetaFilter}
                      options={tree.meta_domains.map((m) => ({ value: m.id, label: m.name }))}
                    />
                    <Segmented<TreeLayoutMode>
                      value={layout}
                      onChange={setLayout}
                      options={[
                        { label: '正交树', value: 'orthogonal', icon: <ApartmentOutlined /> },
                        { label: '径向树', value: 'radial', icon: <CompassOutlined /> },
                        { label: '大纲', value: 'outline', icon: <UnorderedListOutlined /> },
                      ]}
                    />
                  </Space>
                )}

                {tab === 'meta' && canManageMeta && (
                  <Button size="small" type="primary" icon={<PlusOutlined />} onClick={() => openMetaEditor(null)}>
                    新增系统元领域
                  </Button>
                )}
              </Space>

              {/* 主内容区 */}
              {tab === 'tree' && (
                <TreeCanvas
                  mode={layout}
                  domains={tree.domains}
                  metaDomains={tree.meta_domains}
                  maxDepth={tree.max_depth}
                  matchedIds={tree.matched_ids}
                  selectedId={selectedId}
                  canContribute={canContribute}
                  onSelect={openNode}
                  onBranchFrom={(pid) => void openBranchModal(pid)}
                />
              )}

              {tab === 'rings' && (
                <Row gutter={16}>
                  <Col span={12}>
                    <RingsCanvas
                      events={rings.events}
                      onSelectDepth={(d) => {
                        setDepthFilter(d === 0 ? undefined : d);
                        setTab('tree');
                      }}
                    />
                  </Col>
                  <Col span={12}>
                    <Space direction="vertical" size={12} className="wm-w-full">
                      <Card size="small" title="破层年轮流水（点击任一层跳回知识树）">
                        <Table<GrowthEvent>
                          rowKey="depth"
                          size="small"
                          pagination={{ pageSize: 6, showSizeChanger: false }}
                          dataSource={[...rings.events].reverse()}
                          onRow={(e) => ({
                            className: 'wm-kt-row-clickable',
                            onClick: () => {
                              setDepthFilter(e.depth === 0 ? undefined : e.depth);
                              setTab('tree');
                            },
                          })}
                          columns={[
                            { title: '层级', dataIndex: 'depth', width: 64, render: (d: number) => <Tag color="processing">d={d}</Tag> },
                            { title: '合值 S_d', dataIndex: 'sum_value', align: 'right', render: (v: string) => <span className="wm-num">{fmtBig(v)}</span> },
                            {
                              title: '年轮',
                              key: 'rings',
                              align: 'right',
                              render: (_: unknown, e) => (
                                <span className="wm-num">
                                  <strong>{fmtBig(e.rings_total)}</strong> <Typography.Text type="success">(+{fmtBig(e.rings_added)})</Typography.Text>
                                </span>
                              ),
                            },
                            {
                              title: '破层节点 / 破层人',
                              key: 'breaker',
                              render: (_: unknown, e) => (
                                <span>
                                  {e.breaker_domain_name} <Typography.Text type="secondary">· {e.breaker_by_name}</Typography.Text>
                                </span>
                              ),
                            },
                          ]}
                        />
                      </Card>

                      <Card size="small" title={`全团队共养贡献榜（${state.totals.contributors} 人 · ${state.totals.domains} 分叉 · ${state.totals.knowledge} 词条）`}>
                        {rings.contributors.length === 0 ? (
                          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有团队共养记录，去知识树视图发起第一次分叉吧" />
                        ) : (
                          <List
                            size="small"
                            dataSource={rings.contributors.slice(0, 8)}
                            renderItem={(c, idx) => (
                              <List.Item>
                                <Space className="wm-kt-space-between">
                                  <Space size={8}>
                                    <span className={idx === 0 ? 'wm-kt-rank-badge wm-kt-rank-badge-top' : 'wm-kt-rank-badge'}>
                                      {idx + 1}
                                    </span>
                                    <Typography.Text strong>{c.name}</Typography.Text>
                                    {c.breakthroughs > 0 && <Tag color="success"><StarFilled /> 破层 {c.breakthroughs}</Tag>}
                                  </Space>
                                  <Typography.Text type="secondary" className="wm-num">
                                    分叉 {c.branches} · 知识词条 {c.knowledge}
                                  </Typography.Text>
                                </Space>
                              </List.Item>
                            )}
                          />
                        )}
                      </Card>
                    </Space>
                  </Col>
                </Row>
              )}

              {tab === 'meta' && (
                <Space direction="vertical" size={12} className="wm-w-full">
                  <Alert
                    type="info"
                    showIcon
                    message={canManageMeta
                      ? '你拥有系统元领域维护权限：每次更新会自动在台库留存快照；团队成员创建分叉时将从「生效中」的元领域知识池中选绑。'
                      : '元领域与元领域知识由系统/管理员统一维护（全员只读）；你在创建分叉领域时可直接绑定以下生效中的元领域知识。'}
                  />
                  <Table<MetaDomain>
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={tree.meta_domains}
                    columns={[
                      { title: '标识', dataIndex: 'id', width: 150, render: (v: string) => <Typography.Text code>{v}</Typography.Text> },
                      { title: '元领域', dataIndex: 'name', width: 140, render: (v: string) => <Typography.Text strong>{v}</Typography.Text> },
                      { title: '分类', dataIndex: 'category', width: 110, render: (v: string) => <Tag>{v}</Tag> },
                      {
                        title: '元领域知识（名词与解释）',
                        key: 'meta_k',
                        render: (_: unknown, m) => (
                          <div>
                            <Typography.Text strong>{m.meta_term}：</Typography.Text>
                            <Typography.Text type="secondary">{m.meta_def}</Typography.Text>
                          </div>
                        ),
                      },
                      {
                        title: '状态',
                        dataIndex: 'status',
                        width: 84,
                        render: (v: MetaDomain['status']) => <Tag color={v === 'active' ? 'success' : 'default'}>{v === 'active' ? '生效中' : '已归档'}</Tag>,
                      },
                      ...(canManageMeta ? [{
                        title: '操作',
                        key: 'edit',
                        width: 80,
                        render: (_: unknown, m: MetaDomain) => (
                          <Button size="small" type="link" icon={<EditOutlined />} onClick={() => openMetaEditor(m)}>编辑</Button>
                        ),
                      }] : []),
                    ]}
                  />
                </Space>
              )}
            </Card>
          </>
        ) : null}
      </Space>

      {/* 节点详情与知识词条抽屉 */}
      <Drawer
        open={drawerOpen}
        width={480}
        onClose={() => setDrawerOpen(false)}
        title={selectedDomain ? (
          <Space size={8}>
            <span>{selectedDomain.name}</span>
            <Tag color={selectedDomain.is_depth_breaker ? 'success' : 'processing'}>d={selectedDomain.depth}</Tag>
            {selectedDomain.is_depth_breaker && <Tag color="warning"><StarFilled /> 破层节点</Tag>}
          </Space>
        ) : (
          <Space size={8}><LockOutlined /><span>元领域（系统根节点 · d=0）</span></Space>
        )}
        extra={canContribute ? (
          <Button size="small" type="primary" icon={<BranchesOutlined />} onClick={() => void openBranchModal(selectedDomain?.id ?? 0)}>
            向下分叉
          </Button>
        ) : null}
      >
        {selectedDomain ? (
          <Space direction="vertical" size={16} className="wm-w-full">
            <Descriptions size="small" column={2} bordered>
              <Descriptions.Item label="创建人">{selectedDomain.created_by_name}</Descriptions.Item>
              <Descriptions.Item label="创建时间"><RelTime value={new Date(selectedDomain.created_at).toISOString()} /></Descriptions.Item>
              <Descriptions.Item label="直接子分叉">{selectedChildren.length} 个</Descriptions.Item>
              <Descriptions.Item label="知识词条">{selectedDomain.knowledge_count} 条</Descriptions.Item>
            </Descriptions>

            {/* 绑定的系统元领域知识 */}
            {(() => {
              const m = metaMap.get(selectedDomain.meta_domain_id);
              return (
                <Card size="small" className="wm-kt-meta-card">
                  <Space direction="vertical" size={4}>
                    <Typography.Text strong className="wm-kt-meta-title">
                      <LockOutlined /> 绑定元领域知识 · {m ? `${m.name} / ${m.meta_term}` : selectedDomain.meta_domain_id}
                    </Typography.Text>
                    <Typography.Text type="secondary" className="wm-kt-body-sm">
                      {m?.meta_def ?? '（系统元领域定义）'}
                    </Typography.Text>
                  </Space>
                </Card>
              );
            })()}

            <div>
              <Typography.Text strong>领域知识（名词解释 · {selectedDomain.knowledge.length} 条）</Typography.Text>
              <List
                size="small"
                className="wm-mt-2"
                dataSource={selectedDomain.knowledge}
                locale={{ emptyText: '暂无词条' }}
                renderItem={(k) => (
                  <List.Item className="wm-kt-list-flush">
                    <List.Item.Meta
                      title={<Space size={8}><Typography.Text strong>{k.term}</Typography.Text><Typography.Text type="secondary" className="wm-caption">{k.created_by_name}</Typography.Text></Space>}
                      description={k.definition}
                    />
                  </List.Item>
                )}
              />
            </div>

            {canContribute && (
              <>
                <Divider className="wm-kt-divider" />
                <div>
                  <Typography.Text strong>补充知识名词解释</Typography.Text>
                  <Form form={knowForm} layout="vertical" size="small" className="wm-mt-2">
                    <Form.Item name="term" label="名词" rules={[{ required: true, message: '请输入名词' }]}>
                      <Input placeholder="例如：素数定理、上下文边界…" maxLength={120} />
                    </Form.Item>
                    <Form.Item name="definition" label="名词解释" rules={[{ required: true, message: '请输入名词解释' }]}>
                      <Input.TextArea rows={3} placeholder="写清该名词在本领域中的准确定义与适用语境" maxLength={4000} />
                    </Form.Item>
                    <Button type="primary" size="small" loading={knowSubmitting} onClick={() => void handleAddKnowledge()}>
                      写入知识词条
                    </Button>
                  </Form>
                </div>
              </>
            )}
          </Space>
        ) : (
          <Space direction="vertical" size={12} className="wm-w-full">
            <Alert
              type="info"
              showIcon
              message="元领域根节点由系统统一维护（d=0，先天合值 84、年轮 23）。所有一级分叉均从此节点向下生长。"
            />
            <Typography.Text strong>当前已挂载的一级分叉（{selectedChildren.length} 个）</Typography.Text>
            <List
              size="small"
              dataSource={selectedChildren}
              locale={{ emptyText: '尚无一级分叉，点击右上角「向下分叉」开启第一条知识分支' }}
              renderItem={(c) => (
                <List.Item actions={[<Button key="open" size="small" type="link" onClick={() => openNode(c.id)}>查看</Button>]}>
                  <List.Item.Meta title={c.name} description={`创建人：${c.created_by_name} · ${c.knowledge_count} 条知识`} />
                </List.Item>
              )}
            />
          </Space>
        )}
      </Drawer>

      {/* 新建分叉领域弹窗 */}
      <Modal
        open={branchModalOpen}
        title="新建分叉领域"
        okText="确认分叉并落库"
        cancelText="取消"
        width={600}
        confirmLoading={branchSubmitting}
        onCancel={() => setBranchModalOpen(false)}
        onOk={() => void handleCreateBranch()}
      >
        <Space direction="vertical" size={12} className="wm-w-full">
          {branchPreview && (
            <Alert
              type={branchPreview.will_break_depth ? 'success' : 'info'}
              showIcon
              message={branchPreview.will_break_depth && branchPreview.next_formula
                ? `纵向破层预告：在「${branchPreview.parent_name}」下分叉将突破至第 ${branchPreview.new_depth} 层！合值升至 ${fmtBig(branchPreview.next_formula.sum_value)}，全树新增 +${fmtBig(branchPreview.next_formula.rings_added)} 圈年轮（累计 ${fmtBig(branchPreview.next_formula.rings_total)} 轮）。`
                : `横向扩展：在「${branchPreview.parent_name}」下新建第 ${branchPreview.new_depth} 层分叉（当前最大深度 d=${branchPreview.current_max_depth}），丰富知识树结构，不改变全局年轮。`}
            />
          )}

          <Form form={branchForm} layout="vertical" size="middle">
            <Form.Item name="name" label="新分叉领域名称" rules={[{ required: true, message: '请输入新领域名称' }]}>
              <Input placeholder="例如：分布式一致协议、供应链风控指标…" maxLength={80} />
            </Form.Item>

            <Form.Item
              name="meta_domain_id"
              label="绑定系统元领域知识（必选，由系统维护）"
              rules={[{ required: true, message: '每个分叉必须绑定一条系统元领域知识' }]}
            >
              <Select
                placeholder="选择一条生效中的系统元领域知识"
                options={activeMeta.map((m) => ({
                  value: m.id,
                  label: `${m.name} · ${m.meta_term}（${m.category}）`,
                }))}
              />
            </Form.Item>

            <Form.List name="initial_knowledge">
              {(fields, { add, remove }) => (
                <div>
                  <Space className="wm-kt-space-between wm-mb-2">
                    <Typography.Text strong>初始知识（名词解释，至少 1 条）</Typography.Text>
                    <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => add({ term: '', definition: '' })}>
                      再加一条
                    </Button>
                  </Space>
                  {fields.map((field, idx) => (
                    <Card key={field.key} size="small" className="wm-mb-2">
                      <Space direction="vertical" size={8} className="wm-w-full">
                        <Space className="wm-kt-space-between">
                          <Typography.Text type="secondary">知识 #{idx + 1}</Typography.Text>
                          {fields.length > 1 && <Button size="small" type="link" danger onClick={() => remove(field.name)}>移除</Button>}
                        </Space>
                        <Form.Item {...field} name={[field.name, 'term']} rules={[{ required: true, message: '请输入名词' }]} className="wm-kt-form-item-tight">
                          <Input placeholder="名词" maxLength={120} />
                        </Form.Item>
                        <Form.Item {...field} name={[field.name, 'definition']} rules={[{ required: true, message: '请输入名词解释' }]} className="wm-kt-form-item-last">
                          <Input.TextArea rows={2} placeholder="名词解释" maxLength={4000} />
                        </Form.Item>
                      </Space>
                    </Card>
                  ))}
                </div>
              )}
            </Form.List>
          </Form>
        </Space>
      </Modal>

      {/* 系统维护元领域弹窗（仅管理员/属主） */}
      <Modal
        open={metaModalOpen}
        title={metaEditing ? `编辑系统元领域 · ${metaEditing.id}` : '新增系统元领域'}
        okText="保存"
        cancelText="取消"
        confirmLoading={metaSubmitting}
        onCancel={() => setMetaModalOpen(false)}
        onOk={() => void handleSaveMeta()}
      >
        <Form form={metaForm} layout="vertical">
          <Form.Item name="id" label="元领域标识（小写字母/数字/连字符）" rules={[{ required: true, message: '请输入标识，如 meta-security' }]}>
            <Input disabled={Boolean(metaEditing)} placeholder="例如：meta-security" maxLength={48} />
          </Form.Item>
          <Form.Item name="name" label="元领域名称" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="例如：安全与合规" maxLength={64} />
          </Form.Item>
          <Form.Item name="category" label="分类" rules={[{ required: true, message: '请输入分类' }]}>
            <Input placeholder="例如：治理元领域" maxLength={48} />
          </Form.Item>
          <Form.Item name="meta_term" label="元领域知识名词" rules={[{ required: true, message: '请输入元领域知识名词' }]}>
            <Input placeholder="例如：最小权限边界" maxLength={80} />
          </Form.Item>
          <Form.Item name="meta_def" label="元领域知识解释" rules={[{ required: true, message: '请输入元领域知识解释' }]}>
            <Input.TextArea rows={3} placeholder="清晰界定该元概念的含义与约束" maxLength={2000} />
          </Form.Item>
          <Form.Item name="status" label="状态" rules={[{ required: true }]}>
            <Select options={[{ value: 'active', label: '生效中' }, { value: 'archived', label: '已归档' }]} />
          </Form.Item>
        </Form>
      </Modal>
    </WmPage>
  );
}
