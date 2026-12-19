import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useRequest } from 'ahooks';
import { Space, Input, App, Badge, Button, Card, Col, Empty, Flex, Popover, Result, Select, Spin, Tooltip, Typography } from 'antd';
import { DeleteOutlined, EditOutlined, ExportOutlined, PlusOutlined, ReloadOutlined, CloseOutlined } from '@ant-design/icons';
import 'react-resizable/css/styles.css';
import { api, canCreateCockpit } from '../api';
import GoFrame from '../components/GoFrame';
import type { Cockpit as CockpitT, PanelConfig, Workbench } from '../types';
import { useSyncExternalStore } from 'react';
import { adminActive, subscribeAdminToken } from '../admin-token';
import WmPage from '../components/WmPage';
import CockpitFrame from '../components/cockpit/CockpitFrame';
import { AttentionPane, ItemsPane, ProcessPane, StaffPane } from '../components/cockpit/SidePanes';
import ArrangeDrawer from '../components/ArrangeDrawer';
import BenchViewTab from '../components/cockpit/BenchViewTab';
import type { CockpitViewsParams } from '../components/cockpit/BenchViewManage';
import { useDialog } from '../cordis-shell/ShellContext';
import type { CockpitDeleteParams } from '../components/cockpit/CockpitDeleteDialog';
import type { AttentionItem } from '../attention-view';
import { rowKey } from '../cockpit-attention';
import { benchViewRefs, isBenchViewPanel, itemsTabLabel, mainTabKeys, refsOfTab } from '../cockpit-frame-view';

/** 驾驶舱写（/api/cockpits）是管理写：不是管理员（口令或站内管理员）时只读，隐藏新建/删除/改名/加移面板，网格不可拖拽 */
/** 只能看的人的一行说明：只说只能看、谁来调，不教人去拿口令。谁能建、能改由服务端判（#673：管理层授予或管理员） */
const READ_ONLY_LIST = '驾驶舱你只能看，新建和调整由管理层或管理员来。';
const READ_ONLY_HINT = '这个驾驶舱你只能看，布局由管理层或管理员调整。';
const NO_PICKS: Record<string, string> = {};


function PanelHeadActions(props: { wid: number; url?: string; onRefresh: () => void; onRemove?: () => void }) {
  return (
    <span className="wm-panel-actions">
      <Tooltip title="刷新此面板">
        <button type="button" className="wm-panel-act-btn" aria-label="刷新此面板" onClick={props.onRefresh}>
          <ReloadOutlined />
        </button>
      </Tooltip>
      {props.url && (
        <Tooltip title="新窗口打开">
          <a href={props.url} target="_blank" rel="noreferrer" aria-label="新窗口打开">
            <ExportOutlined />
          </a>
        </Tooltip>
      )}
      {props.onRemove && (
        <Tooltip title="移除此面板">
          <button type="button" className="wm-panel-act-btn" aria-label="移除此面板" onClick={props.onRemove}>
            <CloseOutlined />
          </button>
        </Tooltip>
      )}
    </span>
  );
}


export default function Cockpit() {
  // 管理身份（口令或站内管理员）：只用在右栏事项的标签上，和驾驶舱无关。
  // 改某一个驾驶舱（改名、加面板、删除……）照服务端在这个驾驶舱上给的 can.edit；新建照 /api/auth/me 的 can.create_cockpit
  const ADMIN = useSyncExternalStore(subscribeAdminToken, adminActive);
  const [canCreate, setCanCreate] = useState(false);
  useEffect(() => {
    let live = true;
    const ask = () => { void canCreateCockpit().then((v) => { if (live) setCanCreate(v); }); };
    ask();
    const off = subscribeAdminToken(ask);
    return () => { live = false; off(); };
  }, []);
  const { id } = useParams();
  const nav = useNavigate();
  const { message } = App.useApp();

  const [panels, setPanels] = useState<PanelConfig[] | null>(null);
  // 驾驶舱改名（监督席 direct-3b98f8c2 用户报障：后端 PUT name 一直在，前端无入口）
  const [attentionCount, setAttentionCount] = useState<number | null>(null);
  const [itemsView, setItemsView] = useState<unknown>(undefined);
  /** 左栏选中的那一条（「关注」的条目）；右栏跟着切到「办理过程」，上面是它的答法 */
  const [picked, setPicked] = useState<AttentionItem | null>(null);
  const [rightTab, setRightTab] = useState<string | null>(null);
  const pick = useCallback((a: AttentionItem | null) => { setPicked(a); if (a) setRightTab('process'); }, []);
  const [arrange, setArrange] = useState(false);
  const { show: showViews, close: closeViews } = useDialog<CockpitViewsParams>('cockpit-views');
  useEffect(() => () => closeViews(), [id, closeViews]);
  const { show: showDelete, close: closeDelete } = useDialog<CockpitDeleteParams>('cockpit-delete');
  useEffect(() => () => closeDelete(), [id, closeDelete]);
  const [editOpen, setEditOpen] = useState(false);
  // 数据视图那排共用筛选里人选的值：一个驾驶舱一份，「看板」「明细」共用；只在这一页的内存里
  const [viewPicks, setViewPicks] = useState<Record<number, Record<string, string>>>({});
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const submitRename = async () => {
    if (!active) return;
    const name = renameValue.trim();
    if (!name) { message.warning('名称不能为空'); return; }
    try {
      await api.updateCockpit(active.id, { name });
      message.success('已重命名');
      setRenaming(false);
      listReq.refresh();
    } catch (e) {
      message.error(`重命名失败：${(e as Error).message}`);
    }
  };
  const [saving, setSaving] = useState(false);
  const [frameKeys, setFrameKeys] = useState<Record<number, number>>({});
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const listReq = useRequest(api.listCockpits);
  const wbsReq = useRequest(api.listWorkbenches, { pollingInterval: 30000 });
  const workbenches = wbsReq.data ?? [];

  const active: CockpitT | undefined = useMemo(
    () => listReq.data?.find((c) => String(c.id) === id),
    [listReq.data, id]
  );
  const viewsParams = useMemo(() => active ? { cockpit: active, onSaved: listReq.refresh } : null, [active, listReq.refresh]);
  // 列表里没有这个编号时，先重读一次列表再下「找不到」的结论：刚新建的驾驶舱跳过来时手上的列表还是旧的。每个编号只重读一次
  const [recheckedId, setRecheckedId] = useState<string | null>(null);
  useEffect(() => {
    if (!id || active || listReq.loading || !listReq.data || recheckedId === id) return;
    setRecheckedId(id);
    listReq.refresh();
  }, [id, active, listReq.loading, listReq.data, recheckedId, listReq.refresh]);
  const READ_ONLY = active?.can?.edit !== true;
  useEffect(() => {
    if (READ_ONLY) closeViews();
  }, [READ_ONLY, closeViews]);
  // 口令输入、清掉、换了站内管理员之后，服务端算的 can 会变：重读一次
  useEffect(() => subscribeAdminToken(() => listReq.refresh()), [listReq.refresh]);

  // 切换驾驶舱时装载其面板布局
  const loadedId = useRef<number | null>(null);
  useEffect(() => {
    const cur = active?.id ?? null;
    if (loadedId.current !== cur) {
      loadedId.current = cur;
      // 数据视图的引用不进面板栅格（它们画在「看板」「明细」页签里）
      setPanels(active ? active.panels.filter((p) => !isBenchViewPanel(p)) : null);
    }
  }, [active]);

  const wbById = useMemo(() => new Map(workbenches.map((w) => [w.id, w])), [workbenches]);
  // #320 读时迁移：渲染用吸附到 3/4/6/12 的布局，不回写；管理员真改动时才存吸附后的值

  const persist = (next: PanelConfig[], immediate = false) => {
    if (READ_ONLY) return; // 业务面只读：网格对重叠布局的自动归一也不能触发保存（否则不点也会 PUT 403 + 报错）
    setPanels(next);
    if (!active) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const doSave = async () => {
      setSaving(true);
      try {
        // 存布局时把数据视图的引用原样带回去，不能因为拖了一下面板就把它们丢掉
        await api.updateCockpit(active.id, { panels: [...next, ...active.panels.filter((p) => isBenchViewPanel(p))] });
      } catch (e) {
        message.error(`布局保存失败：${(e as Error).message}`);
      } finally {
        setSaving(false);
      }
    };
    if (immediate) void doSave();
    else saveTimer.current = setTimeout(doSave, 600);
  };

  const addPanels = (wbIds: number[]) => {
    if (!panels) return;
    const maxY = panels.reduce((m, p) => Math.max(m, p.y + p.h), 0);
    const next = [...panels];
    for (const wid of wbIds) {
      if (panels.some((p) => p.workbenchId === wid)) continue;
      next.push({ i: `wb-${wid}`, workbenchId: wid, x: 0, y: maxY, w: 6, h: 12 });
    }
    persist(next, true);
  };

  const removePanel = (wid: number) => {
    if (!panels) return;
    persist(panels.filter((p) => p.workbenchId !== wid), true);
  };

  const inCockpit = new Set((panels ?? []).map((p) => p.workbenchId));

  // ---------- 列表视图 ----------
  if (!id) {
    return (
      <WmPage
        subTitle="一屏看住一条线或一个工作台：中间是它的看板和明细，左边是等你拍板的，右边是办理过程"
        extra={canCreate && <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={async () => {
              try {
                const c = await api.createCockpit({ name: `驾驶舱 ${(listReq.data?.length ?? 0) + 1}` });
                message.success('已创建，添加工作台面板开始使用');
                nav(`/cockpit/${c.id}`);
              } catch (e) {
                message.error(`创建失败：${(e as Error).message}`);
              }
            }}
          >
            新建驾驶舱
          </Button>}
      >
      <Flex vertical gap={16} className="wm-w-full" align="start">
        {!canCreate && <Typography.Text type="secondary" className="wm-cockpit-readonly wm-caption">{READ_ONLY_LIST}</Typography.Text>}
        {listReq.data?.length ? (
          <Flex gap={16} wrap="wrap" className="wm-w-full">
            {listReq.data.map((c) => (
              <div key={c.id} className="wm-ck-item">
                <Card hoverable onClick={() => nav(`/cockpit/${c.id}`)} styles={{ body: { padding: 16 } }}>
                  <Flex justify="space-between" align="start" gap={8}>
                    <Flex vertical gap={4}>
                      <Typography.Text strong className="wm-text-subtitle">{c.name}</Typography.Text>
                      <Typography.Text type="secondary" className="wm-caption">
                        {/* 空舱说清下一步（前端交互研究第一轮 S6）：进去加第一个面板 */}
                        {c.panels.length === 0 ? <span data-testid="cockpit-empty-hint">空舱，进去加第一个面板</span> : <>{c.panels.length} 个面板</>}
                        {' · '}{c.updated_at.slice(0, 16).replace('T', ' ')}
                      </Typography.Text>
                    </Flex>
                    {/* 危险操作不和打开入口一样显眼（模板的用色规则，研究第一轮 S6）：平时是灰色图标，悬停才变红；点了照旧在对话框里确认 */}
                    {c.can?.edit === true && <Tooltip title="删除这个驾驶舱"><Button size="small" type="text" icon={<DeleteOutlined />}
                      aria-label={`删除驾驶舱「${c.name}」`} className="wm-ck-del" data-testid="cockpit-delete-open"
                      onClick={(event) => {
                        event.stopPropagation();
                        showDelete({ id: c.id, name: c.name, onDeleted: listReq.refresh });
                      }} /></Tooltip>}
                  </Flex>
                </Card>
              </div>
            ))}
          </Flex>
        ) : (
          <Empty description={!canCreate ? '还没有驾驶舱' : '还没有驾驶舱。建一个，就能一屏看住一条线或一个工作台的看板、等你拍板的事和办理过程'} className="wm-mt-12">
            {canCreate && <Button
              type="primary"
              onClick={() => api.createCockpit({ name: '我的驾驶舱' }).then((c) => nav(`/cockpit/${c.id}`))}
            >
              新建驾驶舱
            </Button>}
          </Empty>
        )}
      </Flex>
      </WmPage>
    );
  }

  // ---------- 单驾驶舱视图 ----------
  // 列表没读到：说明白、给「再试一次」，不一直转圈
  if (!listReq.loading && !listReq.data && listReq.error) {
    return (
      <WmPage>
        <div data-testid="ck-list-error"><Result status="warning" title="驾驶舱列表读不到" subTitle="稍后再试。" extra={<Button onClick={() => listReq.refresh()} data-testid="ck-list-retry">再试一次</Button>} /></div>
      </WmPage>
    );
  }
  // 重读过一次列表仍没有这个编号（不存在，或没有权限看）：不当成加载中
  if (!listReq.loading && listReq.data && !active && recheckedId === id) {
    return (
      <WmPage>
        <div data-testid="ck-not-found"><Result status="404" title="找不到这个驾驶舱" subTitle="它可能已经被删掉了，或者你没有权限看它。" extra={<Link to="/cockpit" data-testid="ck-not-found-back"><Button type="primary">回到驾驶舱列表</Button></Link>} /></div>
      </WmPage>
    );
  }
  if (listReq.loading || !active || panels === null) {
    return (
      <WmPage detail={active?.name}>
        <div className="wm-ck-loading">
          <Spin size="large" />
        </div>
      </WmPage>
    );
  }

  // 骨架照原型的驾驶舱：左「等你拍板」；中间的页签——「看板」「明细」留给数据视图的块（这个驾驶舱配了才出现），
  // 内嵌的工作台单独放「工作台」页签，按栏宽单列排、一个台占满栏宽（要并排看的用放大）；右「事项」
  // 顶上一排照原型：左边留给「看的是 …」（现在没有筛选来源，不放）；右边是操作。
  // 改名、加面板不常驻，收进「编辑」；切换驾驶舱在侧栏「我的驾驶舱」里，顶上不再放下拉。
  const editPanel = (
    <Flex vertical gap={8} className="wm-ck-edit" data-testid="ck-edit-panel">
      <Flex align="center" gap={8}>
          {READ_ONLY ? null : renaming ? (
            <Input
              size="small"
              className="wm-w-180"
              defaultValue={active.name}
              onChange={(e) => setRenameValue(e.target.value)}
              onPressEnter={submitRename}
              autoFocus
              suffix={(
                <Space size={2}>
                  <Button type="link" size="small" onClick={submitRename}>确定</Button>
                  <Button type="link" size="small" onClick={() => setRenaming(false)}>取消</Button>
                </Space>
              )}
            />
          ) : (
            <Button size="small" icon={<EditOutlined />} onClick={() => { setRenameValue(active.name); setRenaming(true); }}>改名</Button>
          )}
          {!READ_ONLY && <Typography.Text type="secondary">{saving ? '保存中…' : '布局已自动保存'}</Typography.Text>}
      </Flex>
        {!READ_ONLY && <Select
          mode="multiple"
          placeholder="添加工作台面板"
          className="wm-ck-add-sel"
          value={[]}
          showSearch
          // optionFilterProp 被 antd-cli 标弃用（建议移入 showSearch 对象），但本机
          // antd 5.29.3 类型 showSearch 仅 boolean——spread 绕过静态检查，运行时照常生效
          {...{ optionFilterProp: 'label' }}
          onChange={(vals: number[]) => {
            if (vals.length) addPanels(vals);
          }}
          options={workbenches
            .filter((w) => !inCockpit.has(w.id))
            .map((w: Workbench) => ({
              value: w.id,
              label: `${w.icon || '▢'} ${w.name}（${w.last_status === 'up' ? '在线' : w.last_status === 'down' ? '离线' : '未探测'}）`,
            }))}
        />}
        {!READ_ONLY && <Button onClick={() => { setEditOpen(false); if (viewsParams) showViews(viewsParams); }} data-testid="ck-bv-manage">数据视图</Button>}
    </Flex>
  );
  // 顶上右边：「就这个安排一件事」（原型）；管理员另有「编辑」（改名、加面板），不常驻
  const extra = <>
    {!READ_ONLY && <Popover trigger="click" placement="bottomRight" content={editPanel} open={editOpen} onOpenChange={setEditOpen}>
      <Button icon={<EditOutlined />} data-testid="ck-edit">编辑</Button>
    </Popover>}
    <Button type="primary" icon={<PlusOutlined />} onClick={() => setArrange(true)} data-testid="ck-arrange">就这个安排一件事</Button>
  </>;
  const refs = benchViewRefs(active.panels);
  const board = (
    <Flex vertical gap={12} className="wm-w-full wm-ck-pad" align="start">
      {READ_ONLY && <Typography.Text type="secondary" className="wm-cockpit-readonly wm-caption">{READ_ONLY_HINT}</Typography.Text>}

      {panels.filter((p) => p.kind !== 'tasks').length === 0 ? (
        <Empty description={READ_ONLY ? '这个驾驶舱里还没有要看的东西' : '这个驾驶舱里还没有要看的东西——点右上角「编辑」，加一个工作台进来'} className="wm-mt-12" />
      ) : (
        <div className="wm-ck-benches" data-testid="ck-benches">
          {[...panels].sort((a, b) => a.y - b.y || a.x - b.x).map((p) => {
            // 「统一待办」卡随 /tasks 一起退役（旧页面删除清单第二批）：存着的面板数据不动，页面不再画它；要看事项去右栏「事项」
            if (p.kind === 'tasks') return null;
            const w = wbById.get(p.workbenchId);
            const fk = frameKeys[p.workbenchId] ?? 0;
            return (
              <div key={p.i} className="wm-panel">
                <div className="wm-panel-head">
                  <Badge
                    status={w?.last_status === 'up' ? 'success' : w?.last_status === 'down' ? 'error' : 'default'}
                    text={
                      <Typography.Text strong className="wm-text-body">
                        {w?.icon || '▢'} {w?.name ?? `工作台 #${p.workbenchId}`}
                      </Typography.Text>
                    }
                  />
                  <PanelHeadActions
                    wid={p.workbenchId}
                    url={w?.url}
                    onRefresh={() => setFrameKeys((m) => ({ ...m, [p.workbenchId]: (m[p.workbenchId] ?? 0) + 1 }))}
                    onRemove={READ_ONLY ? undefined : () => removePanel(p.workbenchId)}
                  />
                </div>
                <div className="wm-panel-body">
                  {w ? (
                    <GoFrame wid={w.id} name={w.name} frameKey={fk} url={w.url} />
                  ) : (
                    <Empty description={`工作台 #${p.workbenchId} 已不存在`} className="wm-mt-8" />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Flex>
  );
  return (
    <WmPage detail={active.name} wide>
      <CockpitFrame storageKey={String(active.id)} extra={extra}
        left={{ id: 'attention', tabs: [{ key: 'attention', label: '等你拍板', count: attentionCount, content: <AttentionPane onCount={setAttentionCount} picked={picked ? rowKey(picked) : null} onPick={pick} /> }] }}
        main={{ id: 'board', tabs: mainTabKeys(refs, panels.length).map((k) => (k === 'benches'
          ? { key: 'benches', label: '工作台', content: board }
          : { key: k, label: k === 'board' ? '看板' : '明细', content: <BenchViewTab key={k} refs={refsOfTab(refs, k)} chosen={viewPicks[active.id] ?? NO_PICKS} onChosen={(next) => setViewPicks((cur) => ({ ...cur, [active.id]: next }))} /> })) }}
        right={{ id: 'items', active: rightTab, onTab: setRightTab, tabs: [
          { key: 'process', label: '办理过程', content: <ProcessPane item={picked} /> },
          { key: 'staff', label: 'AI 员工', content: <StaffPane /> },
          { key: 'items', label: itemsTabLabel(itemsView, ADMIN), content: <ItemsPane onView={setItemsView} /> },
        ] }} />
      <ArrangeDrawer open={arrange} onClose={() => setArrange(false)} />
    </WmPage>
  );
}
