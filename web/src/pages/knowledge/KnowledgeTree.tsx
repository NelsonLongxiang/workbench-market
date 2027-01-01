/**
 * 知识树（/knowledge-tree）Cordis 插件主页面：
 *   · 顶部四张等高总账卡片：树长到第几层、年轮（超过 24 层标「约」）、合值（全中文公式）、里程碑进度；
 *   · 三主视角：「知识树视图」（横着看 / 圆着看 / 大纲）、「年轮生长视图」（首屏完整年轮 + 破层/撤回流水 + 贡献榜）、「系统元领域」（全员只读，管理员可维护与恢复已撤回记录）；
 *   · 节点右侧抽屉：绑定元领域、名词解释、补充词条（带字数统计）、向下分叉、本人/管理员撤回；
 *   · 词条「修改」：改字、挪到别的枝、标「已被哪条取代」、另见和别名在同一个窗里，存一次记一行留底（怎么排、怎么说在 entry-links.ts）。
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Alert, App, Button, Card, Col, Divider, Drawer, Dropdown, Empty, Form, Input, List, Modal, Popconfirm, Progress, Row, Segmented, Select, Skeleton, Space, Table, Tag, Typography,
} from 'antd';
import type { InputRef } from 'antd';
import {
  ApartmentOutlined, BranchesOutlined, CheckOutlined, CompassOutlined, CopyOutlined, DownOutlined, EditOutlined, HistoryOutlined, LockOutlined, MoreOutlined, PlusOutlined, QuestionCircleOutlined, ReadOutlined, ReloadOutlined, RightOutlined, RobotOutlined, RollbackOutlined, SearchOutlined, StarFilled, UndoOutlined, UnlockOutlined, UnorderedListOutlined,
} from '@ant-design/icons';
import WmPage from '../../components/WmPage';
import RelTime from '../../components/RelTime';
import { attentionChanged, getMarketSkillFile } from '../../api';
import { skillHref } from '../../market-view';
import { activeEntry, entryHref, methodHref } from '../../process-terms';
import { REASONS } from '../../reasons';
import ReasonPick from '../../components/ReasonPick';
import { TermAssetLinks } from '../market/AssetLinks';
import { buildAgentGuidePrompt, copyTextWithFallback } from './agent-guide';
import {
  currentFirst, entriesById, entryChoices, entryName, entryPatch, homeChoices, leaning, revisionNotes, savedText, standing, takeChoices, undoText, undoneText, wroteText,
  type EntryForm,
} from './entry-links';
import {
  fmtBig, knowledgeTreeApi,
  type BranchPreview, type DomainTreeNode, type EnrichedBranchProposal, type GrowthEvent, type KnowledgeEntry, type KnowledgeRevision, type KnowledgeRingsResponse, type KnowledgeTreeResponse, type KnowledgeTreeStateResponse, type MetaDomain,
} from '../../knowledge-tree-api';
import { ProposalEntries } from './ProposalEntries';
import { firstBatch, seenVersions } from './proposal-view';
import TreeCanvas, { type TreeLayoutMode } from './TreeCanvas';
import FrontTreeCanvas from './FrontTreeCanvas';
import RingsCanvas from './RingsCanvas';
import { getMotionState } from './motion-pref';
import { getOptedIn3DInSession, probeWebGLCapability, setOptedIn3DInSession } from './webgl-probe';
import './knowledge-tree.css';

// 立体树按需加载：只有打开「正面看」时才下载 three，其余页面体积不变
const FrontTree3DCanvas = lazy(() => import('./FrontTree3DCanvas'));

type MainTab = 'tree' | 'rings' | 'meta';
type TreeViewMode = 'front' | TreeLayoutMode;

function formatRings(rings: string, exact: boolean): string {
  return `${exact ? '' : '约 '}${fmtBig(rings)} 圈`;
}

export default function KnowledgeTree() {
  const { message, modal } = App.useApp();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<KnowledgeTreeStateResponse | null>(null);
  const [tree, setTree] = useState<KnowledgeTreeResponse | null>(null);
  const [rings, setRings] = useState<KnowledgeRingsResponse | null>(null);

  const [tab, setTab] = useState<MainTab>('tree');
  const [layout, setLayout] = useState<TreeViewMode>('front');
  const [webglProbe] = useState(() => probeWebGLCapability());
  const [softwareOptIn, setSoftwareOptIn] = useState<boolean>(() => getOptedIn3DInSession());
  const [ready3D, setReady3D] = useState(false);
  const [fallback2DReason, setFallback2DReason] = useState<string | null>(() => (
    webglProbe.status === 'unavailable' ? '这台电脑带不动立体树，先看平面的' : null
  ));

  useEffect(() => {
    if (tab !== 'tree' || layout !== 'front') {
      setReady3D(false);
    }
  }, [tab, layout]);

  const handleTry3D = useCallback(() => {
    setOptedIn3DInSession(true);
    setSoftwareOptIn(true);
    setReady3D(false);
  }, []);

  const handle3DReady = useCallback(() => {
    setReady3D(true);
  }, []);

  const handleFallback2D = useCallback((reason: string) => {
    setReady3D(false);
    setFallback2DReason(reason);
  }, []);
  const [query, setQuery] = useState('');
  const [depthFilter, setDepthFilter] = useState<number | undefined>(undefined);
  const [metaFilter, setMetaFilter] = useState<string | undefined>(undefined);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideCopied, setGuideCopied] = useState(false);
  const [guideSkillUrl, setGuideSkillUrl] = useState('/market/skill/wm-knowledge-tree');

  const agentGuidePrompt = useMemo(
    () => buildAgentGuidePrompt(typeof window !== 'undefined' ? window.location.origin : ''),
    [guideOpen],
  );

  useEffect(() => {
    if (!guideOpen) return;
    let live = true;
    void getMarketSkillFile('wm-knowledge-tree', 'SKILL.md').then((r) => {
      const slug = r.status === 200 ? (r.body as { slug?: unknown } | null)?.slug : null;
      if (live && typeof slug === 'string' && slug) setGuideSkillUrl(skillHref(slug));
    }).catch(() => undefined);
    return () => { live = false; };
  }, [guideOpen]);

  const handleCopyAgentGuide = async () => {
    const ok = await copyTextWithFallback(agentGuidePrompt);
    if (ok) {
      setGuideCopied(true);
      message.success('已复制，贴给任意会话就行');
    } else {
      message.error('未能自动复制，请手动全选下方提示词复制');
    }
  };

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMetaExpanded, setDrawerMetaExpanded] = useState(false);

  // 分叉弹窗状态
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [branchParentId, setBranchParentId] = useState<number>(0);
  const [branchPreview, setBranchPreview] = useState<BranchPreview | null>(null);
  const [branchSubmitting, setBranchSubmitting] = useState(false);
  const [branchForm] = Form.useForm();
  const watchedBranchMetaId = Form.useWatch('meta_domain_id', branchForm) as string | undefined;
  const branchMoved = (Form.useWatch('moved', branchForm) as number[] | undefined) ?? [];
  const metaTouchedRef = useRef(false);
  const previewSeqRef = useRef(0);

  // 补充知识表单（写完清空并把光标放回名词框，不设快捷键）
  const [knowSubmitting, setKnowSubmitting] = useState(false);
  const [knowForm] = Form.useForm();
  const termInputRef = useRef<InputRef>(null);

  // 跨过质数时的年轮卡短暂回报（两秒内收住；减少动态效果时直接换数）
  const [ringsCelebration, setRingsCelebration] = useState<{ ringsAfter: string; ringsAdded: number; exact: boolean } | null>(null);
  const [animatedRings, setAnimatedRings] = useState<string | null>(null);
  const celebrateRafRef = useRef<number | null>(null);
  const celebrateTimerRef = useRef<number | null>(null);

  // 系统维护元领域弹窗
  const [metaModalOpen, setMetaModalOpen] = useState(false);
  const [metaEditing, setMetaEditing] = useState<MetaDomain | null>(null);
  const [metaSubmitting, setMetaSubmitting] = useState(false);
  const [metaForm] = Form.useForm();

  // 待审分叉弹窗（支持 ?proposal=<id> 直达）
  const [searchParams, setSearchParams] = useSearchParams();
  const entryId = searchParams.has('proposal') ? null : searchParams.get('entry');
  const entry = useMemo(() => tree && entryId && /^[1-9]\d*$/.test(entryId) ? activeEntry(tree, Number(entryId)) : undefined,
    [tree, entryId]);
  const targetEntry = useRef<HTMLDivElement>(null);
  const drawerShown = useRef(false);
  useEffect(() => {
    if (!entry) return;
    setSelectedId(entry.domain_id);
    setDrawerOpen(true);
    setDrawerMetaExpanded(false);
  }, [entry?.id, entry?.domain_id]);
  // 抽屉已经开着、顺着「已被取代」「另见」点到另一条时，也滚到那条（刚打开的由 afterOpenChange 滚）
  useEffect(() => { if (drawerShown.current) targetEntry.current?.scrollIntoView({ block: 'nearest' }); }, [entry?.id, selectedId]);
  // 点到一片叶子就是读了一次；点开一根枝在 openNode 里记
  useEffect(() => { if (entry) knowledgeTreeApi.looked({ knowledge_id: entry.id }); }, [entry?.id]);
  // 搜：停下来不打了才算一次，只报命中了哪几根枝，搜的字不报
  const found = useRef({ q: '', told: '' });
  useEffect(() => {
    const q = query.trim(), ids = tree?.matched_ids;
    if (!q) found.current.told = '';
    if (!q || !ids || found.current.q !== query || found.current.told === q) return;
    const t = window.setTimeout(() => { found.current.told = q; knowledgeTreeApi.looked({ found: ids }); }, 1200);
    return () => window.clearTimeout(t);
  }, [tree, query]);
  const clearEntry = () => {
    if (entryId === null) return;
    const next = new URLSearchParams(searchParams);
    next.delete('entry');
    next.delete('links');
    setSearchParams(next, { replace: true });
  };
  const [proposalModalOpen, setProposalModalOpen] = useState(false);
  const [activeProposal, setActiveProposal] = useState<EnrichedBranchProposal | null>(null);
  const [proposalBusy, setProposalBusy] = useState(false);
  // 逐字对的结果要到详情里取：没到之前「同意」先不让点；没取到的记下是哪一份，写明了照旧能审
  const [proposalReading, setProposalReading] = useState(false);
  const [proposalUnread, setProposalUnread] = useState(0);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState('');

  // 修改词条 / 改领域名弹窗
  const [editEntryTarget, setEditEntryTarget] = useState<KnowledgeEntry | null>(null);
  const [editEntryBusy, setEditEntryBusy] = useState(false);
  const [editEntryForm] = Form.useForm<EntryForm>();
  const [editMore, setEditMore] = useState(false);
  const editedTerm = (Form.useWatch('term', editEntryForm) ?? '').trim();
  const editedAliases = Form.useWatch('aliases', editEntryForm);
  const [renameDomainOpen, setRenameDomainOpen] = useState(false);
  const [renameDomainBusy, setRenameDomainBusy] = useState(false);
  const [renameDomainForm] = Form.useForm();

  // 留底对比弹窗（改过几次 + 管理员退回这一版）
  const [revisionsTarget, setRevisionsTarget] = useState<{ kind: 'knowledge' | 'domain'; id: number; title: string } | null>(null);
  const [revisionsList, setRevisionsList] = useState<KnowledgeRevision[]>([]);
  const [revisionsLoading, setRevisionsLoading] = useState(false);
  const [revertingId, setRevertingId] = useState<number | null>(null);

  const stopCelebration = useCallback(() => {
    if (celebrateRafRef.current !== null) {
      cancelAnimationFrame(celebrateRafRef.current);
      celebrateRafRef.current = null;
    }
    if (celebrateTimerRef.current !== null) {
      window.clearTimeout(celebrateTimerRef.current);
      celebrateTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => stopCelebration(), [stopCelebration]);

  const triggerRingsCelebration = useCallback((
    prevRings: string,
    nextRings: string,
    ringsAdded: number,
    exact: boolean,
  ) => {
    stopCelebration();
    setRingsCelebration({ ringsAfter: nextRings, ringsAdded, exact });

    const reducedMotion = getMotionState().reduced;

    if (reducedMotion || prevRings === nextRings) {
      setAnimatedRings(null);
    } else {
      const fromBig = BigInt(prevRings);
      const toBig = BigInt(nextRings);
      const deltaBig = toBig - fromBig;
      const durationMs = 1100;
      const startedAt = performance.now();
      setAnimatedRings(prevRings);

      const step = (nowTs: number) => {
        const progress = Math.min(1, (nowTs - startedAt) / durationMs);
        const eased = 1 - ((1 - progress) ** 3);
        const scaled = BigInt(Math.round(eased * 1000));
        const cur = fromBig + (deltaBig * scaled) / 1000n;
        if (progress < 1) {
          setAnimatedRings(cur.toString());
          celebrateRafRef.current = requestAnimationFrame(step);
        } else {
          setAnimatedRings(null);
          celebrateRafRef.current = null;
        }
      };
      celebrateRafRef.current = requestAnimationFrame(step);
    }

    celebrateTimerRef.current = window.setTimeout(() => {
      setRingsCelebration(null);
      setAnimatedRings(null);
      celebrateTimerRef.current = null;
    }, 2000);
  }, [stopCelebration]);

  const loadAll = useCallback(async (opts?: { q?: string; depth?: number; meta_domain_id?: string }) => {
    setError(null);
    try {
      const s = await knowledgeTreeApi.getState();
      const [t, r] = await Promise.all([
        knowledgeTreeApi.getTree({
          ...(opts ?? { q: query || undefined, depth: depthFilter, meta_domain_id: metaFilter }),
          include_withdrawn: s.can.manage_meta,
        }),
        knowledgeTreeApi.getRings(),
      ]);
      setState(s);
      found.current.q = opts ? '' : query;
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
  const activeMetaIds = useMemo(() => new Set(activeMeta.map((m) => m.id)), [activeMeta]);
  const domainById = useMemo(() => new Map((tree?.domains ?? []).map((d) => [d.id, d])), [tree]);
  const entryById = useMemo(() => entriesById(tree?.domains ?? []), [tree]);
  const editChoices = useMemo(() => {
    const k = editEntryTarget, domains = tree?.domains ?? [];
    return k && { home: homeChoices(domains), by: entryChoices(k, domains, k.superseded_by ? [k.superseded_by] : [], true), see: entryChoices(k, domains, k.see_also ?? []) };
  }, [tree, editEntryTarget]);
  // 改了名：旧名没留作别名，以后搜旧名就找不到它了
  const oldName = editEntryTarget && editedTerm && editedTerm.toLowerCase() !== editEntryTarget.term.toLowerCase() ? editEntryTarget.term : '';
  const oldNameKept = (editedAliases ?? []).some((a) => a.toLowerCase() === oldName.toLowerCase());
  const branchParentOptions = useMemo(() => {
    const sorted = [...(tree?.domains ?? [])].sort((a, b) => a.depth - b.depth || a.id - b.id);
    return [
      { value: 0, label: '根目录（第 0 层 · 系统元领域）' },
      ...sorted.map((d) => ({ value: d.id, label: `第 ${d.depth} 层 · ${d.name}` })),
    ];
  }, [tree]);
  const branchMetaOptions = useMemo(
    () => activeMeta.map((m) => ({
      value: m.id,
      label: `${m.name} · ${m.meta_term}`,
      title: `${m.name} · ${m.meta_term}`,
      category: m.category,
      desc: m.meta_def,
    })),
    [activeMeta],
  );
  const selectedBranchMeta = watchedBranchMetaId ? metaMap.get(watchedBranchMetaId) : undefined;
  const selectedDomain = useMemo<DomainTreeNode | null>(
    () => (selectedId && selectedId > 0 ? (tree?.domains ?? []).find((d) => d.id === selectedId) ?? null : null),
    [selectedId, tree],
  );
  const selectedChildren = useMemo(
    () => (selectedId !== null ? (tree?.domains ?? []).filter((d) => d.parent_id === selectedId) : []),
    [selectedId, tree],
  );

  const defaultMetaForParent = useCallback((parentId: number): string | undefined => {
    if (parentId > 0) {
      const parent = domainById.get(parentId);
      if (parent && activeMetaIds.has(parent.meta_domain_id)) return parent.meta_domain_id;
    }
    return activeMeta[0]?.id;
  }, [domainById, activeMetaIds, activeMeta]);

  const fetchBranchPreview = useCallback(async (parentId: number) => {
    const seq = ++previewSeqRef.current;
    setBranchPreview(null);
    try {
      const p = await knowledgeTreeApi.previewBranch(parentId);
      if (previewSeqRef.current === seq) setBranchPreview(p);
    } catch (e) {
      if (previewSeqRef.current === seq) void message.error((e as Error).message);
    }
  }, [message]);

  const openNode = (nodeId: number) => {
    knowledgeTreeApi.looked({ domain_id: nodeId });
    setSelectedId(nodeId);
    setDrawerOpen(true);
    setDrawerMetaExpanded(false);
    knowForm.resetFields();
  };

  const openBranchModal = async (parentId: number) => {
    setBranchParentId(parentId);
    setBranchModalOpen(true);
    metaTouchedRef.current = false;
    branchForm.resetFields();
    branchForm.setFieldsValue({
      parent_id: parentId,
      meta_domain_id: defaultMetaForParent(parentId),
      moved: [],
      initial_knowledge: [{ term: '', definition: '' }],
      why: '',
    });
    await fetchBranchPreview(parentId);
  };

  const handleBranchParentChange = (nextParentId: number) => {
    setBranchParentId(nextParentId);
    if (!metaTouchedRef.current) {
      branchForm.setFieldValue('meta_domain_id', defaultMetaForParent(nextParentId));
    }
    void fetchBranchPreview(nextParentId);
  };

  /** 点了才冒出来的一格，窗里的内容长时在底下：露出来 */
  const intoView = useCallback((el: HTMLElement | null) => el?.scrollIntoView({ block: 'nearest' }), []);
  const treeRef = useRef(tree);
  treeRef.current = tree;
  // 关掉了、又点开另一份：先前那次读回来的不算
  const proposalTurn = useRef(0);
  const openProposalModal = useCallback(async (proposalId: number) => {
    const turn = ++proposalTurn.current;
    const localHit = (treeRef.current?.proposals ?? []).find((p) => p.id === proposalId);
    setRejectOpen(false);
    setRejectReason('');
    setProposalUnread(0);
    if (localHit) {
      setActiveProposal(localHit);
      setProposalModalOpen(true);
    }
    setProposalReading(true);
    try {
      const res = await knowledgeTreeApi.getProposal(proposalId);
      if (turn !== proposalTurn.current) return;
      setActiveProposal(res.proposal);
      setProposalModalOpen(true);
    } catch (e) {
      if (turn !== proposalTurn.current) return;
      if (localHit) setProposalUnread(proposalId);
      else void message.error((e as Error).message || '读取分叉申请失败');
    } finally {
      if (turn === proposalTurn.current) setProposalReading(false);
    }
  }, [message]);

  const queryProposalId = searchParams.get('proposal');
  useEffect(() => {
    if (!queryProposalId || loading) return;
    const n = Number(queryProposalId);
    if (Number.isInteger(n) && n > 0) {
      void openProposalModal(n);
    }
  }, [queryProposalId, loading, openProposalModal]);

  const closeProposalModal = () => {
    proposalTurn.current++;
    setProposalReading(false);
    setProposalModalOpen(false);
    setRejectOpen(false);
    setRejectReason('');
    if (searchParams.has('proposal')) {
      const next = new URLSearchParams(searchParams);
      next.delete('proposal');
      setSearchParams(next, { replace: true });
    }
  };

  const handleApproveProposal = async (proposal: EnrichedBranchProposal) => {
    try {
      const prevRings = state?.real_rings.rings_total ?? '23';
      setProposalBusy(true);
      const res = await knowledgeTreeApi.approveProposal(proposal.id, seenVersions(proposal.initial_knowledge));
      closeProposalModal();
      await loadAll();
      attentionChanged();
      if ((res.real_rings_added ?? 0) > 0) {
        triggerRingsCelebration(prevRings, res.state.real_rings.rings_total, res.real_rings_added, res.state.real_rings.exact);
      }
      void message.success(`已同意分叉「${res.domain.name}」，已长出到知识树`);
      setSelectedId(res.domain.id);
      setDrawerMetaExpanded(false);
      setDrawerOpen(true);
    } catch (e) {
      void message.error((e as Error).message || '同意分叉失败');
      await loadAll();
      // 有一条又改过、锁了、撤回了：窗里换成现在的样子，看过再定
      await openProposalModal(proposal.id);
    } finally {
      setProposalBusy(false);
    }
  };

  const handleRejectProposal = async (proposal: EnrichedBranchProposal) => {
    const trimmed = rejectReason.trim();
    if (!trimmed) {
      void message.warning('点一个不同意的原因，或写一句');
      return;
    }
    try {
      setProposalBusy(true);
      await knowledgeTreeApi.rejectProposal(proposal.id, trimmed);
      closeProposalModal();
      await loadAll();
      attentionChanged();
      void message.success(`已退回分叉申请「${proposal.name}」`);
    } catch (e) {
      void message.error((e as Error).message || '退回分叉失败');
    } finally {
      setProposalBusy(false);
    }
  };

  const handleWithdrawProposal = async (proposal: EnrichedBranchProposal) => {
    try {
      setProposalBusy(true);
      await knowledgeTreeApi.withdrawProposal(proposal.id);
      closeProposalModal();
      void message.success(`已撤回申请「${proposal.name}」，管理员不用再看了`);
    } catch (e) {
      void message.error((e as Error).message || '撤回申请失败');
    } finally {
      setProposalBusy(false);
      await loadAll();
      attentionChanged();
    }
  };

  const handleToggleDomainLock = async (domain: DomainTreeNode) => {
    try {
      const nextLocked = !domain.locked;
      await knowledgeTreeApi.setDomainLock(domain.id, nextLocked);
      void message.success(nextLocked ? `已锁上领域「${domain.name}」` : `已解开领域「${domain.name}」`);
      await loadAll();
    } catch (e) {
      void message.error((e as Error).message);
    }
  };

  const handleToggleKnowledgeLock = async (entry: KnowledgeEntry) => {
    try {
      const nextLocked = !entry.locked;
      await knowledgeTreeApi.setKnowledgeLock(entry.id, nextLocked);
      void message.success(nextLocked ? `已锁上词条「${entry.term}」` : `已解开词条「${entry.term}」`);
      await loadAll();
    } catch (e) {
      void message.error((e as Error).message);
    }
  };

  const openEditEntryModal = (entry: KnowledgeEntry) => {
    setEditEntryTarget(entry);
    setEditMore(Boolean(entry.see_also?.length || entry.aliases?.length));
    editEntryForm.resetFields();
    editEntryForm.setFieldsValue({
      term: entry.term, definition: entry.definition, domain_id: entry.domain_id, superseded_by: entry.superseded_by || null,
      see_also: entry.see_also ?? [], aliases: entry.aliases ?? [], why: '',
    });
  };

  const handleSaveEditEntry = async () => {
    if (!editEntryTarget) return;
    try {
      const vals = await editEntryForm.validateFields();
      setEditEntryBusy(true);
      const saved = await knowledgeTreeApi.updateKnowledge(editEntryTarget.id, { version: editEntryTarget.version ?? 1, ...entryPatch(editEntryTarget, vals) });
      const text = savedText(editEntryTarget, saved.entry, tree?.domains ?? []);
      setEditEntryTarget(null);
      if (saved.entry.domain_id === editEntryTarget.domain_id) void message.success(text);
      else {
        const key = `kt-moved-${saved.entry.id}`;
        void message.open({ key, type: 'success', duration: 8, content: (
          <Space size={8}><span>{text}</span>
            <Button size="small" type="link" className="wm-kt-undo-btn" data-testid="kt-moved-open"
              onClick={() => { message.destroy(key); navigate(entryHref(saved.entry.id)); }}>去看看</Button></Space>
        ) });
      }
      await loadAll();
    } catch (e) {
      const missed = (e as { errorFields?: { name: (string | number)[] }[] }).errorFields;
      // 没填的那格滚到中间：它自己看得见，底下那句红字也可能还被挡着
      if (missed) { editEntryForm.scrollToField(missed[0].name, { block: 'center', scrollMode: 'always' }); return; }
      void message.error((e as Error).message);
      await loadAll();
    } finally {
      setEditEntryBusy(false);
    }
  };

  const openRenameDomainModal = (domain: DomainTreeNode) => {
    setRenameDomainOpen(true);
    renameDomainForm.resetFields();
    renameDomainForm.setFieldsValue({ name: domain.name, why: '' });
  };

  const handleSaveRenameDomain = async () => {
    if (!selectedDomain) return;
    try {
      const vals = await renameDomainForm.validateFields();
      setRenameDomainBusy(true);
      await knowledgeTreeApi.renameDomain(selectedDomain.id, {
        version: selectedDomain.version ?? 1,
        name: vals.name,
        why: vals.why,
      });
      setRenameDomainOpen(false);
      void message.success('领域名已更新并留底');
      await loadAll();
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return;
      void message.error((e as Error).message);
      await loadAll();
    } finally {
      setRenameDomainBusy(false);
    }
  };

  const openRevisionsModal = async (kind: 'knowledge' | 'domain', id: number, title: string) => {
    setRevisionsTarget({ kind, id, title });
    setRevisionsLoading(true);
    setRevisionsList([]);
    try {
      const res = await knowledgeTreeApi.listRevisions(kind, id);
      setRevisionsList(res.revisions);
    } catch (e) {
      void message.error((e as Error).message || '读取修改留底失败');
    } finally {
      setRevisionsLoading(false);
    }
  };

  const handleRevertRevision = async (rev: KnowledgeRevision) => {
    if (!revisionsTarget) return;
    try {
      setRevertingId(rev.id);
      const done = await knowledgeTreeApi.revertRevision(rev.id);
      void message.success(undoneText(rev, done.revision, tree?.domains ?? []));
      const res = await knowledgeTreeApi.listRevisions(revisionsTarget.kind, revisionsTarget.id);
      setRevisionsList(res.revisions);
      await loadAll();
    } catch (e) {
      void message.error((e as Error).message || '退回失败');
    } finally {
      setRevertingId(null);
    }
  };

  const handleCreateBranch = async () => {
    try {
      const vals = await branchForm.validateFields();
      const prevRings = state?.real_rings.rings_total ?? '23';
      const chosenParentId = typeof vals.parent_id === 'number' ? vals.parent_id : branchParentId;
      setBranchSubmitting(true);
      if (!(state?.can.direct_branch ?? state?.can.manage_meta)) {
        const res = await knowledgeTreeApi.proposeBranch({
          parent_id: chosenParentId,
          name: vals.name,
          meta_domain_id: vals.meta_domain_id,
          initial_knowledge: firstBatch(vals.initial_knowledge, vals.moved),
          why: vals.why,
        });
        setBranchModalOpen(false);
        await loadAll();
        attentionChanged();
        const alike = res.proposal.initial_knowledge.filter((k) => k.near).length;
        if (alike) {
          // 当场给提的人看逐字对照：抄错的、已经有的，趁还没批就撤回重提
          void message.warning(`已提交「${res.proposal.name}」。有 ${alike} 条和树上已有的很像，核一遍；不对就撤回重提`);
          setActiveProposal(res.proposal);
          setProposalModalOpen(true);
        } else void message.success(`已提交分叉「${res.proposal.name}」，待管理员确认后长出`);
        return;
      }
      const res = await knowledgeTreeApi.createBranch({
        parent_id: chosenParentId,
        name: vals.name,
        meta_domain_id: vals.meta_domain_id,
        initial_knowledge: firstBatch(vals.initial_knowledge, vals.moved),
      });
      setBranchModalOpen(false);
      await loadAll();
      const added = res.real_rings_added ?? 0;
      const ringMsg = added > 0
        ? (added === 1
          ? `树干多了一圈，现在 ${fmtBig(res.state.real_rings.rings_total)} 圈`
          : `树干多了 ${added} 圈，现在 ${fmtBig(res.state.real_rings.rings_total)} 圈`)
        : '';
      if (added > 0) {
        triggerRingsCelebration(prevRings, res.state.real_rings.rings_total, added, res.state.real_rings.exact);
      }
      if (res.growth_event) {
        const layerMsg = `树长到第 ${res.growth_event.depth} 层：枝变 ${fmtBig(res.growth_event.domain_count)}，根变 ${fmtBig(res.growth_event.meta_count)}`;
        void message.success(ringMsg ? `${layerMsg}；${ringMsg}` : layerMsg);
      } else if (ringMsg) {
        void message.success(`已创建领域「${res.domain.name}」，${ringMsg}`);
      } else {
        void message.success(`已创建领域「${res.domain.name}」`);
      }
      setSelectedId(res.domain.id);
      setDrawerMetaExpanded(false);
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
      const prevRings = state?.real_rings.rings_total ?? '23';
      setKnowSubmitting(true);
      const res = await knowledgeTreeApi.addKnowledge({
        domain_id: selectedDomain.id,
        term: vals.term,
        definition: vals.definition,
      });
      knowForm.resetFields();
      if ((res.real_rings_added ?? 0) > 0) {
        triggerRingsCelebration(prevRings, res.real_rings.rings_total, res.real_rings_added, res.real_rings.exact);
        void message.success(`树干多了一圈，现在 ${fmtBig(res.real_rings.rings_total)} 圈`);
      } else {
        void message.success(`已为「${selectedDomain.name}」写入词条`);
      }
      await loadAll();
      requestAnimationFrame(() => termInputRef.current?.focus());
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return;
      void message.error((e as Error).message);
    } finally {
      setKnowSubmitting(false);
    }
  };

  const handleRestoreDomain = async (domainId: number, name: string, reopenDrawer = false) => {
    try {
      await knowledgeTreeApi.restoreDomain(domainId);
      void message.success(`已恢复领域「${name}」`);
      await loadAll();
      if (reopenDrawer) {
        setSelectedId(domainId);
        setDrawerOpen(true);
      }
    } catch (e) {
      void message.error((e as Error).message);
    }
  };

  const handleRestoreKnowledge = async (entryId: number, term: string) => {
    try {
      await knowledgeTreeApi.restoreKnowledge(entryId);
      void message.success(`已恢复词条「${term}」`);
      await loadAll();
    } catch (e) {
      void message.error((e as Error).message);
    }
  };

  const handleWithdrawDomain = async (domain: DomainTreeNode) => {
    try {
      const res = await knowledgeTreeApi.withdrawDomain(domain.id);
      setDrawerOpen(false);
      setSelectedId(null);
      await loadAll();
      const toastKey = `kt-undo-domain-${domain.id}`;
      const label = res.rollback_event
        ? `已撤回「${domain.name}」，树退回第 ${res.state.max_depth} 层`
        : `已撤回领域「${domain.name}」`;
      void message.open({
        key: toastKey,
        type: 'success',
        duration: 8,
        content: (
          <Space size={8}>
            <span>{label}</span>
            <Button
              size="small"
              type="link"
              className="wm-kt-undo-btn"
              onClick={() => {
                message.destroy(toastKey);
                void handleRestoreDomain(domain.id, domain.name, true);
              }}
            >
              撤销
            </Button>
          </Space>
        ),
      });
    } catch (e) {
      void message.error((e as Error).message);
    }
  };

  const confirmWithdrawDomain = (domain: DomainTreeNode) => {
    modal.confirm({
      title: `撤回领域「${domain.name}」？`,
      content: `${domain.knowledge.length ? `枝上的 ${domain.knowledge.length} 条词条跟着一起撤下，搜不到；要留的先挪到别的枝。` : ''}撤回后别人看不到，5 分钟内可点提示条上的「撤销」恢复，超时后管理员仍可恢复。若它是唯一最深层节点，年轮将随层数退回。`,
      okText: '确认撤回',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: () => handleWithdrawDomain(domain),
    });
  };

  const handleWithdrawKnowledge = async (entryId: number, term: string) => {
    try {
      await knowledgeTreeApi.withdrawKnowledge(entryId);
      await loadAll();
      const toastKey = `kt-undo-know-${entryId}`;
      void message.open({
        key: toastKey,
        type: 'success',
        duration: 8,
        content: (
          <Space size={8}>
            <span>已撤回词条「{term}」</span>
            <Button
              size="small"
              type="link"
              className="wm-kt-undo-btn"
              onClick={() => {
                message.destroy(toastKey);
                void handleRestoreKnowledge(entryId, term);
              }}
            >
              撤销
            </Button>
          </Space>
        ),
      });
    } catch (e) {
      void message.error((e as Error).message);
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
  const canDirectBranch = state?.can.direct_branch ?? canManageMeta;
  const canLock = state?.can.lock ?? canManageMeta;
  const canApproveProposals = state?.can.approve_proposals ?? canManageMeta;
  const withdrawMine = activeProposal && activeProposal.status === 'pending' && activeProposal.proposed_by === state?.actor_by ? (
    <Popconfirm
      title="撤回这份申请？" description="管理员不用再看。还想长这根枝，要重新提一份。"
      okText="撤回" cancelText="先留着" onConfirm={() => handleWithdrawProposal(activeProposal)}
    >
      <Button disabled={proposalBusy} data-testid="kt-proposal-withdraw">撤回申请</Button>
    </Popconfirm>
  ) : null;
  const actorBy = state?.actor_by ?? '';
  const pendingProposals = useMemo(
    () => (tree?.proposals ?? []).filter((p) => p.status === 'pending'),
    [tree],
  );
  const canWithdrawSelectedDomain = Boolean(
    selectedDomain
    && !selectedDomain.locked
    && selectedChildren.length === 0
    && (canManageMeta || (canContribute && selectedDomain.created_by === actorBy)),
  );
  const withdrawnDomains = tree?.withdrawn?.domains ?? [];
  const withdrawnKnowledge = tree?.withdrawn?.knowledge ?? [];
  const isFrontView = tab === 'tree' && layout === 'front';
  const nextRingGap = state
    ? (() => {
      try {
        const diff = BigInt(state.real_rings.next_prime) - BigInt(state.real_rings.sum_value);
        return diff > 0n ? diff.toString() : '1';
      } catch {
        return '1';
      }
    })()
    : '1';

  return (
    <WmPage
      className={isFrontView ? 'wm-kt-page-front' : undefined}
      extra={(
        <Space size={8}>
          {pendingProposals.length > 0 && (
            <Button
              size="small"
              type="dashed"
              data-testid="kt-pending-proposals-btn"
              onClick={() => void openProposalModal(pendingProposals[0].id)}
            >
              待审分叉 ({pendingProposals.length})
            </Button>
          )}
          <Button
            size="small"
            icon={<RobotOutlined />}
            data-testid="kt-guide-agent-btn"
            onClick={() => {
              setGuideCopied(false);
              setGuideOpen(true);
            }}
          >
            教智能体用
          </Button>
          <Button size="small" icon={<QuestionCircleOutlined />} onClick={() => setRulesOpen(true)}>玩法</Button>
          <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadAll()}>刷新</Button>
          {canContribute && (
            <Button size="small" type="primary" icon={<PlusOutlined />} data-testid="kt-branch-trigger" onClick={() => void openBranchModal(selectedDomain?.id ?? 0)}>
              {canDirectBranch ? '新增分叉' : '提交分叉'}
            </Button>
          )}
        </Space>
      )}
    >
      <div className={isFrontView ? 'wm-kt-body-front' : 'wm-kt-body-stack'}>
        {!isFrontView && (
          <div className="wm-kt-intro-bar">
            <Typography.Paragraph className="wm-page-intro wm-kt-intro">
              大家一起养的知识树：往下分叉，树长高；写得越多，树干越粗。
            </Typography.Paragraph>
          </div>
        )}

        {entryId !== null && tree && !error && !entry && <Alert type="warning" showIcon
          message="当前找不到该有效词条，请核对词条是否已撤回或不可见。"
          action={<Button size="small" onClick={clearEntry}>返回知识树</Button>} />}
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
            {/* 顶部 4 格等高总账卡片：选「正面看」时收起把高度让给整棵树，其余视图照旧 */}
            {!isFrontView && (
              <Row gutter={12} className="wm-kt-stat-row">
                <Col span={6} className="wm-kt-stat-col">
                  <Card size="small" className="wm-kt-stat-card">
                    <div className="wm-stat-label">树长到第几层</div>
                    <div className="wm-num wm-display wm-kt-stat-value wm-kt-stat-primary">
                      第 {state.max_depth} 层
                    </div>
                    <Typography.Text type="secondary" className="wm-caption">
                      下一层：枝 <span className="wm-num">{fmtBig(state.next_depth_preview.domain_count)}</span> · 根 <span className="wm-num">{fmtBig(state.next_depth_preview.meta_count)}</span>
                    </Typography.Text>
                  </Card>
                </Col>
                <Col span={6} className="wm-kt-stat-col">
                  <Card
                    size="small"
                    className={ringsCelebration ? 'wm-kt-stat-card wm-kt-stat-card-celebrate' : 'wm-kt-stat-card'}
                  >
                    <div className="wm-stat-label">年轮（实长）</div>
                    <div className="wm-num wm-display wm-kt-stat-value wm-kt-stat-success">
                      {formatRings(animatedRings ?? state.real_rings.rings_total, state.real_rings.exact)}
                    </div>
                    {ringsCelebration ? (
                      <Typography.Text className="wm-caption wm-kt-celebrate-note">
                        树干多了 <span className="wm-num">{ringsCelebration.ringsAdded}</span> 圈，现在 <span className="wm-num">{fmtBig(ringsCelebration.ringsAfter)}</span> 圈
                      </Typography.Text>
                    ) : (
                      <Typography.Text type="secondary" className="wm-caption wm-kt-prime-caption">
                        已跨质数 <span className="wm-num">{fmtBig(state.real_rings.last_prime)}</span> · 下一质数 <span className="wm-num">{fmtBig(state.real_rings.next_prime)}</span>
                      </Typography.Text>
                    )}
                  </Card>
                </Col>
                <Col span={6} className="wm-kt-stat-col">
                  <Card size="small" className="wm-kt-stat-card">
                    <div className="wm-stat-label">真写了</div>
                    <div className="wm-num wm-display wm-kt-stat-value wm-kt-stat-text">
                      {fmtBig(state.real_rings.written_total)}
                    </div>
                    <Typography.Text type="secondary" className="wm-caption">
                      {fmtBig(state.totals.domains)} 个领域、{fmtBig(state.totals.knowledge)} 条词，下一圈还差 <span className="wm-num">{fmtBig(nextRingGap)}</span> 条
                    </Typography.Text>
                  </Card>
                </Col>
                <Col span={6} className="wm-kt-stat-col">
                  <Card size="small" className="wm-kt-stat-card">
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
                      距「{state.milestone.next.name}」（{fmtBig(state.milestone.next.rings)} 圈）还差 <span className="wm-num">{fmtBig(state.milestone.rings_to_next)}</span> 圈
                    </Typography.Text>
                  </Card>
                </Col>
              </Row>
            )}

            {/* 视图切换栏 */}
            <Card size="small" className={isFrontView ? 'wm-kt-main-card wm-kt-main-card-front' : 'wm-kt-main-card'}>
              <Space wrap className="wm-kt-toolbar">
                <Segmented<MainTab>
                  value={tab}
                  onChange={setTab}
                  options={[
                    { label: `知识树视图 (${state.totals.domains})`, value: 'tree', icon: <ApartmentOutlined /> },
                    { label: `年轮生长视图 (${formatRings(state.real_rings.rings_total, state.real_rings.exact)})`, value: 'rings', icon: <CompassOutlined /> },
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
                      options={Array.from({ length: state.max_depth + 1 }, (_, d) => ({ value: d, label: d === 0 ? '第 0 层（根）' : `第 ${d} 层` }))}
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
                    <Segmented<TreeViewMode>
                      aria-label="知识树查看方式"
                      value={layout}
                      onChange={setLayout}
                      options={[
                        { label: '正面看', value: 'front', icon: <BranchesOutlined /> },
                        { label: '横着看', value: 'orthogonal', icon: <ApartmentOutlined /> },
                        { label: '圆着看', value: 'radial', icon: <CompassOutlined /> },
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
                layout === 'front' ? (() => {
                  const isSoftGl = webglProbe.status === 'software';
                  const mount3D = !fallback2DReason && (!isSoftGl || softwareOptIn);
                  const show2D = Boolean(fallback2DReason) || (isSoftGl && (!softwareOptIn || !ready3D));
                  const loadingSoft3D = isSoftGl && softwareOptIn && !ready3D && !fallback2DReason;
                  return (
                    <div className="wm-kt-front-host" data-webgl-status={webglProbe.status}>
                      {show2D && (
                        <div className="wm-kt-front-fallback-wrap">
                          <Alert
                            type="info"
                            showIcon
                            className="wm-kt-3d-fallback-banner"
                            data-testid="kt-3d-fallback-banner"
                            message={fallback2DReason ? (
                              fallback2DReason
                            ) : (
                              <div className="wm-kt-3d-fallback-bar">
                                <span>
                                  {loadingSoft3D
                                    ? '这台电脑没有显卡，立体树正在长出来…'
                                    : '这台电脑没有显卡，先看平面的'}
                                </span>
                                <Button
                                  size="small"
                                  type="primary"
                                  loading={loadingSoft3D}
                                  disabled={loadingSoft3D}
                                  data-testid="kt-try-3d-btn"
                                  onClick={handleTry3D}
                                >
                                  {loadingSoft3D ? '正在长出来' : '看立体的'}
                                </Button>
                              </div>
                            )}
                          />
                          <FrontTreeCanvas
                            domains={tree.domains}
                            metaDomains={tree.meta_domains}
                            proposals={pendingProposals}
                            maxDepth={state.max_depth}
                            formula={state.formula}
                            realRings={state.real_rings}
                            knowledgeCount={state.totals.knowledge}
                            milestoneName={state.milestone.current.name}
                            activeBands={rings.active_bands ?? rings.events}
                            matchedIds={tree.matched_ids}
                            selectedId={selectedId}
                            canContribute={canContribute}
                            canDirectBranch={canDirectBranch}
                            onSelect={openNode}
                            onSelectProposal={(pid) => void openProposalModal(pid)}
                            onBranchFrom={(pid) => void openBranchModal(pid)}
                            onOpenMetaTab={() => setTab('meta')}
                          />
                        </div>
                      )}
                      {mount3D && (
                        <div className={show2D ? 'wm-kt-3d-preload-host' : 'wm-kt-3d-live-host'}>
                          <Suspense
                            fallback={show2D ? null : (
                              <div className="wm-kt-front-stage wm-kt-3d-loading" data-testid="kt-3d-loading">
                                立体树正在长出来…
                              </div>
                            )}
                          >
                            <FrontTree3DCanvas
                              domains={tree.domains}
                              metaDomains={tree.meta_domains}
                              proposals={pendingProposals}
                              maxDepth={state.max_depth}
                              formula={state.formula}
                              realRings={state.real_rings}
                              knowledgeCount={state.totals.knowledge}
                              milestoneName={state.milestone.current.name}
                              activeBands={rings.active_bands ?? rings.events}
                              matchedIds={tree.matched_ids}
                              selectedId={selectedId}
                              canContribute={canContribute}
                              canDirectBranch={canDirectBranch}
                              initialLowQuality={isSoftGl}
                              allowSoftwareStay={isSoftGl && softwareOptIn}
                              onReady={handle3DReady}
                              onSelect={openNode}
                              onSelectProposal={(pid) => void openProposalModal(pid)}
                              onBranchFrom={(pid) => void openBranchModal(pid)}
                              onOpenMetaTab={() => setTab('meta')}
                              onFallback2D={handleFallback2D}
                            />
                          </Suspense>
                        </div>
                      )}
                    </div>
                  );
                })() : (
                  <TreeCanvas
                    mode={layout}
                    domains={tree.domains}
                    metaDomains={tree.meta_domains}
                    proposals={pendingProposals}
                    maxDepth={tree.max_depth}
                    matchedIds={tree.matched_ids}
                    selectedId={selectedId}
                    canContribute={canContribute}
                    canDirectBranch={canDirectBranch}
                    onSelect={openNode}
                    onSelectProposal={(pid) => void openProposalModal(pid)}
                    onBranchFrom={(pid) => void openBranchModal(pid)}
                  />
                )
              )}

              {tab === 'rings' && (
                <Row gutter={16}>
                  <Col span={11}>
                    <RingsCanvas
                      events={rings.active_bands ?? rings.events}
                      onSelectDepth={(d) => {
                        setDepthFilter(d === 0 ? undefined : d);
                        setTab('tree');
                      }}
                    />
                  </Col>
                  <Col span={13}>
                    <Space direction="vertical" size={10} className="wm-w-full">
                      <Alert
                        type="info"
                        showIcon
                        message={`实长年轮 ${formatRings(state.real_rings.rings_total, state.real_rings.exact)}（84 + ${fmtBig(state.totals.domains)} 领域 + ${fmtBig(state.totals.knowledge)} 词条 = ${fmtBig(state.real_rings.sum_value)}） · 按层数算的圈数 ${formatRings(state.formula.rings_total, state.formula.exact)}（合值 ${fmtBig(state.formula.sum_value)}）`}
                      />
                      <Card size="small" title="按层数算的圈数流水（点击任一行跳回对应层）">
                        <Table<GrowthEvent>
                          rowKey={(e) => `${e.id}-${e.depth}-${e.event_type}`}
                          size="small"
                          pagination={{ pageSize: 4, showSizeChanger: false }}
                          dataSource={[...rings.events].reverse()}
                          onRow={(e) => ({
                            className: 'wm-kt-row-clickable',
                            onClick: () => {
                              setDepthFilter(e.depth === 0 ? undefined : e.depth);
                              setTab('tree');
                            },
                          })}
                          columns={[
                            {
                              title: '层级',
                              dataIndex: 'depth',
                              width: 112,
                              render: (d: number, e) => (
                                <Space size={4}>
                                  <Tag color={e.event_type === 'withdraw' ? 'warning' : 'processing'}>第 {d} 层</Tag>
                                  {e.event_type === 'withdraw' && <Tag color="warning">撤回</Tag>}
                                  {e.event_type === 'restore' && <Tag color="success">恢复</Tag>}
                                </Space>
                              ),
                            },
                            { title: '合值', dataIndex: 'sum_value', align: 'right', render: (v: string) => <span className="wm-num">{fmtBig(v)}</span> },
                            {
                              title: '年轮',
                              key: 'rings',
                              align: 'right',
                              render: (_: unknown, e) => (
                                <span className="wm-num">
                                  <strong>{fmtBig(e.rings_total)}</strong>{' '}
                                  <Typography.Text type={e.rings_added.startsWith('-') ? 'warning' : 'success'}>
                                    ({e.rings_added.startsWith('-') ? fmtBig(e.rings_added) : `+${fmtBig(e.rings_added)}`})
                                  </Typography.Text>
                                </span>
                              ),
                            },
                            {
                              title: '触发节点 / 操作人',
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
                            dataSource={rings.contributors.slice(0, 6)}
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
                    type="warning"
                    showIcon
                    data-testid="kt-meta-root-hint"
                    message="这里种的是树根，一般不用加。想让树长枝，请点「新增分叉」。"
                    action={canContribute ? (
                      <Button size="small" type="primary" onClick={() => void openBranchModal(0)}>
                        去新增分叉
                      </Button>
                    ) : undefined}
                  />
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

                  {canManageMeta && (withdrawnDomains.length > 0 || withdrawnKnowledge.length > 0) && (
                    <Card size="small" title={`已撤回记录（领域 ${withdrawnDomains.length} 个 · 词条 ${withdrawnKnowledge.length} 条，管理员可恢复）`}>
                      <Space direction="vertical" size={8} className="wm-w-full">
                        {withdrawnDomains.length > 0 && (
                          <List
                            size="small"
                            header={<Typography.Text strong>已撤回领域</Typography.Text>}
                            dataSource={withdrawnDomains}
                            renderItem={(d) => (
                              <List.Item
                                actions={[
                                  <Button key="restore" size="small" type="link" icon={<RollbackOutlined />} onClick={() => void handleRestoreDomain(d.id, d.name)}>
                                    恢复
                                  </Button>,
                                ]}
                              >
                                <List.Item.Meta
                                  title={<Space size={6}><span>{d.name}</span><Tag color="warning">第 {d.depth} 层</Tag></Space>}
                                  description={`创建人：${d.created_by_name} · 撤回人：${d.withdrawn_by || '-'}`}
                                />
                              </List.Item>
                            )}
                          />
                        )}
                        {withdrawnKnowledge.length > 0 && (
                          <List
                            size="small"
                            header={<Typography.Text strong>已撤回知识词条</Typography.Text>}
                            dataSource={withdrawnKnowledge}
                            renderItem={(k) => (
                              <List.Item
                                actions={[
                                  <Button key="restore" size="small" type="link" icon={<RollbackOutlined />} onClick={() => void handleRestoreKnowledge(k.id, k.term)}>
                                    恢复
                                  </Button>,
                                ]}
                              >
                                <List.Item.Meta
                                  title={k.term}
                                  description={`${k.definition}（创建人：${k.created_by_name}）`}
                                />
                              </List.Item>
                            )}
                          />
                        )}
                      </Space>
                    </Card>
                  )}
                </Space>
              )}
            </Card>
          </>
        ) : null}
      </div>

      {/* 玩法说明弹窗 */}
      <Modal
        open={rulesOpen}
        title="知识树怎么养"
        footer={<Button type="primary" onClick={() => setRulesOpen(false)}>知道了</Button>}
        onCancel={() => setRulesOpen(false)}
      >
        <ul className="wm-kt-rules-list">
          <li><strong>大家共养</strong>：每位成员都可以从任意已有领域往下新建分叉，也可以随时往已有领域补充名词解释；系统元领域由管理员统一维护。</li>
          <li><strong>正面看操作与景色</strong>：拖动可绕着树看，指向枝条看领域名，点击打开详情；键盘和读屏请切换上方「大纲」标签。右上可切换天气与时间倍速，天气与昼夜只是景色，不改变领域、词条和年轮数。</li>
          <li><strong>实长年轮（管树干粗细与里程碑）</strong>：从 84 起，每写一个生效领域或生效词条加 1，合值（84 + 领域数 + 词条数）以内有几个质数就是几圈（0 条 23 圈、100 条 42 圈、300 条 76 圈、1,000 条 180 圈），撤回即减、恢复即加。</li>
          <li><strong>按层数算的圈数与架子（管长高、分枝、生根）</strong>：每长深一层，枝位按 12×3^层一分为三、根按 55×2^层一分为二，合值（12×3^层 + 55×2^层 + 17）以内的质数个数为「按层数算的圈数」（当前第 {state?.max_depth ?? 0} 层为 {state ? formatRings(state.formula.rings_total, state.formula.exact) : '23 圈'}）。实长年轮与按层数算的圈数各自独立，谁大谁小都有可能。</li>
          <li><strong>放错枝、说重了</strong>：词条点「修改」，换一根枝就挪过去，编号和改动记录都留着；两条说的是一回事，就在旧的那条上选「被哪一条取代」，搜的时候先给新的；旧名、简称记成别名，搜旧名也找得到。</li>
          <li><strong>撤回与恢复</strong>：本人可以撤回自己写的词条，以及自己新建且下面还没有子分叉的领域；撤回后 5 分钟内可点提示条上的「撤销」自己恢复，超时后管理员仍可在「系统元领域」页恢复。撤回唯一最深的领域时，树的层数会自动退回并在流水里记一行「撤回」；同层若还有别的领域，最早的那个会自动顶上。</li>
        </ul>
      </Modal>

      {/* 节点详情与知识词条抽屉 */}
      <Drawer
        open={drawerOpen}
        width={520}
        afterOpenChange={open => { drawerShown.current = open; if (open) targetEntry.current?.scrollIntoView({ block: 'nearest' }); }}
        onClose={() => { setDrawerOpen(false); clearEntry(); }}
        title={selectedDomain ? (
          <Space size={6} wrap>
            {selectedDomain.locked && <LockOutlined className="wm-kt-lock-icon" />}
            <span>{selectedDomain.name}</span>
            <Tag color={selectedDomain.is_depth_breaker ? 'success' : 'processing'}>第 {selectedDomain.depth} 层</Tag>
            {selectedDomain.locked && <Tag color="warning" data-testid="kt-domain-locked-tag">已锁定</Tag>}
            {selectedDomain.is_depth_breaker && <Tag color="warning"><StarFilled /> 破层节点</Tag>}
          </Space>
        ) : (
          <Space size={8}><LockOutlined /><span>元领域（第 0 层 · 系统根）</span></Space>
        )}
        extra={(
          <Space size={6}>
            {selectedDomain && canLock && (
              <Button
                size="small"
                icon={selectedDomain.locked ? <UnlockOutlined /> : <LockOutlined />}
                data-testid="kt-domain-lock-btn"
                onClick={() => void handleToggleDomainLock(selectedDomain)}
              >
                {selectedDomain.locked ? '解开' : '锁上'}
              </Button>
            )}
            {selectedDomain && canContribute && !selectedDomain.locked && (
              <Button
                size="small"
                icon={<EditOutlined />}
                data-testid="kt-domain-rename-btn"
                onClick={() => openRenameDomainModal(selectedDomain)}
              >
                改名
              </Button>
            )}
            {canWithdrawSelectedDomain && selectedDomain && (
              <Dropdown
                trigger={['click']}
                menu={{
                  items: [{
                    key: 'withdraw-domain',
                    danger: true,
                    icon: <UndoOutlined />,
                    label: '撤回领域',
                    onClick: () => confirmWithdrawDomain(selectedDomain),
                  }],
                }}
              >
                <Button size="small" icon={<MoreOutlined />} aria-label="更多操作" />
              </Dropdown>
            )}
            {canContribute && (
              <Button size="small" type="primary" icon={<BranchesOutlined />} onClick={() => void openBranchModal(selectedDomain?.id ?? 0)}>
                {canDirectBranch ? '向下分叉' : '提交分叉'}
              </Button>
            )}
          </Space>
        )}
      >
        {selectedDomain ? (
          <Space direction="vertical" size={10} className="wm-w-full">
            <div className="wm-kt-drawer-meta">
              <span>{selectedDomain.created_by_name} 建于 <RelTime value={new Date(selectedDomain.created_at).toISOString()} /></span>
              <span>· v{selectedDomain.version ?? 1}</span>
              <span>· {selectedChildren.length} 个子分叉</span>
              <span>· {selectedDomain.knowledge_count} 条词</span>
              {(selectedDomain.revision_count ?? 0) > 0 && (
                <Button
                  size="small"
                  type="link"
                  icon={<HistoryOutlined />}
                  data-testid="kt-domain-revisions-btn"
                  onClick={() => void openRevisionsModal('domain', selectedDomain.id, `领域「${selectedDomain.name}」`)}
                >
                  改过 {selectedDomain.revision_count} 次
                </Button>
              )}
            </div>

            {selectedDomain.locked && (
              <Alert
                type="warning"
                showIcon
                data-testid="kt-domain-locked-alert"
                message="该领域已锁定：领域名与直接词条不可修改、不可新增或撤回；下级子领域不受影响。"
              />
            )}

            {/* 绑定分类折叠条（默认收起一行，不挤占词条与写词区） */}
            {(() => {
              const m = metaMap.get(selectedDomain.meta_domain_id);
              return (
                <div className="wm-kt-meta-strip-wrap">
                  <button
                    type="button"
                    className="wm-kt-meta-strip"
                    aria-expanded={drawerMetaExpanded}
                    onClick={() => setDrawerMetaExpanded((v) => !v)}
                  >
                    <span className="wm-kt-meta-strip-label">
                      <LockOutlined /> 归类：{m ? `${m.name} · ${m.meta_term}` : selectedDomain.meta_domain_id}
                    </span>
                    <span className="wm-kt-meta-strip-toggle">
                      {drawerMetaExpanded ? <DownOutlined /> : <RightOutlined />}
                    </span>
                  </button>
                  {drawerMetaExpanded && (
                    <div className="wm-kt-meta-strip-body">
                      {m?.meta_def ?? '（系统元领域定义）'}
                    </div>
                  )}
                </div>
              );
            })()}

            <div>
              <Typography.Text strong>已有词条（{selectedDomain.knowledge.length} 条）</Typography.Text>
              <List
                size="small"
                className="wm-mt-2 wm-kt-drawer-list"
                dataSource={currentFirst(selectedDomain.knowledge)}
                locale={{ emptyText: '暂无词条' }}
                renderItem={(k) => {
                  const stands = standing(k, entryById);
                  const lockedAny = Boolean(k.locked || selectedDomain.locked);
                  const canWithdrawEntry = !lockedAny && (canManageMeta || (canContribute && k.created_by === actorBy));
                  const canEditEntry = canContribute && !lockedAny;
                  const actions = [];
                  if ((k.revision_count ?? 0) > 0) {
                    actions.push(
                      <Button
                        key="revs"
                        size="small"
                        type="link"
                        icon={<HistoryOutlined />}
                        data-testid={`kt-entry-revisions-btn-${k.id}`}
                        onClick={() => void openRevisionsModal('knowledge', k.id, `词条「${k.term}」`)}
                      >
                        改过 {k.revision_count} 次
                      </Button>,
                    );
                  }
                  if (canEditEntry) {
                    actions.push(
                      <Button
                        key="edit"
                        size="small"
                        type="link"
                        data-testid={`kt-entry-edit-btn-${k.id}`}
                        onClick={() => openEditEntryModal(k)}
                      >
                        修改
                      </Button>,
                    );
                  }
                  if (canLock) {
                    actions.push(
                      <Button
                        key="lock"
                        size="small"
                        type="link"
                        data-testid={`kt-entry-lock-btn-${k.id}`}
                        onClick={() => void handleToggleKnowledgeLock(k)}
                      >
                        {k.locked ? '解开' : '锁上'}
                      </Button>,
                    );
                  }
                  if (canWithdrawEntry) {
                    actions.push(
                      <Popconfirm
                        key="withdraw"
                        title={`撤回词条「${k.term}」？`}
                        description={<>撤回后别人看不到，5 分钟内可点提示条上的「撤销」恢复。{leaning(k.id, tree?.domains ?? [])}</>}
                        classNames={{ root: 'wm-kt-confirm' }}
                        okText="撤回"
                        cancelText="取消"
                        onConfirm={() => void handleWithdrawKnowledge(k.id, k.term)}
                      >
                        <Button size="small" type="link" danger>撤回</Button>
                      </Popconfirm>,
                    );
                  }
                  return (
                    <List.Item ref={k.id === entry?.id ? targetEntry : undefined} actions={actions}
                      className={'wm-kt-list-flush wm-kt-drawer-item' + (k.id === entry?.id ? ' wm-kt-linked' : '')}>
                      <List.Item.Meta
                        title={(
                          <Space size={6} wrap>
                            {k.locked && <LockOutlined className="wm-kt-lock-icon" />}
                            <Typography.Text strong>{k.term}</Typography.Text>
                            {k.locked && <Tag color="warning">已锁</Tag>}
                            <Typography.Text type="secondary" className="wm-caption">
                              #{k.id} · v{k.version ?? 1} · {k.created_by_name}
                            </Typography.Text>
                          </Space>
                        )}
                        description={<div>
                          {stands && <div className="wm-kt-standing" data-testid={`kt-standing-${k.id}`}>
                            {stands.to ? <Link className="wm-tap" to={entryHref(stands.to)}>{stands.text} <RightOutlined /></Link> : stands.text}
                          </div>}
                          {k.definition}
                          {!!k.aliases?.length && <div data-testid={`kt-aliases-${k.id}`}>也叫：{k.aliases.join('、')}</div>}
                          {!!k.see_also?.some((id) => entryById.has(id)) && <Space wrap className="wm-kt-see" data-testid={`kt-see-also-${k.id}`}>
                            <span>另见：</span>
                            {k.see_also.filter((id) => entryById.has(id)).map((id) => <Link key={id} className="wm-tap" to={entryHref(id)}>{entryName(id, entryById)}</Link>)}
                          </Space>}
                          {!stands?.to && activeMetaIds.has(selectedDomain.meta_domain_id) && selectedDomain.status !== 'withdrawn' &&
                            k.status !== 'withdrawn' && k.definition.trim() && k.domain_id === selectedDomain.id &&
                            <Space wrap>
                              <Link className="wm-tap" to={methodHref(k.id)} data-testid={'kt-flow-' + k.id}
                                aria-label={'查引用流程，' + k.term}>查引用流程 <RightOutlined /></Link>
                              <TermAssetLinks id={k.id} term={k.term} />
                            </Space>}
                        </div>}
                      />
                    </List.Item>
                  );
                }}
              />
            </div>

            {canContribute && !selectedDomain.locked && (
              <>
                <Divider className="wm-kt-divider" />
                <div>
                  <Typography.Text strong>补充词条</Typography.Text>
                  <Form form={knowForm} layout="vertical" size="small" className="wm-mt-2">
                    <Form.Item name="term" label="名词（最多 120 字）" rules={[{ required: true, message: '请输入名词' }]} className="wm-kt-drawer-field">
                      <Input ref={termInputRef} placeholder="例如：签收率、补货周期…" maxLength={120} showCount />
                    </Form.Item>
                    <Form.Item name="definition" label="名词解释（最多 4000 字）" rules={[{ required: true, message: '请输入名词解释' }]} className="wm-kt-drawer-field">
                      <Input.TextArea rows={2} placeholder="写清这个词在当前领域的意思和用法" maxLength={4000} showCount />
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
              message="元领域根节点由系统统一维护（第 0 层，先天合值 84、年轮 23 圈）。所有第 1 层分叉均从此节点向下生长。"
            />
            <Typography.Text strong>当前已挂载的第 1 层分叉（{selectedChildren.length} 个）</Typography.Text>
            <List
              size="small"
              dataSource={selectedChildren}
              locale={{ emptyText: '尚无第 1 层分叉，点击右上角「向下分叉」开启第一条知识分支' }}
              renderItem={(c) => (
                <List.Item actions={[<Button key="open" size="small" type="link" onClick={() => openNode(c.id)}>查看</Button>]}>
                  <List.Item.Meta title={c.name} description={`创建人：${c.created_by_name} · ${c.knowledge_count} 条知识`} />
                </List.Item>
              )}
            />
          </Space>
        )}
      </Drawer>

      {/* 新建 / 提交分叉领域弹窗 */}
      <Modal
        open={branchModalOpen}
        centered
        className="wm-kt-branch-modal"
        title={canDirectBranch ? '新建分叉领域' : '提交分叉申请（需管理员确认）'}
        okText={canDirectBranch ? '创建领域' : '提交分叉'}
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
                ? `纵向破层预告：在「${branchPreview.parent_name}」下分叉将长到第 ${branchPreview.new_depth} 层！合值升至 ${fmtBig(branchPreview.next_formula.sum_value)}，全树新增 ${branchPreview.next_formula.exact ? '' : '约 '}+${fmtBig(branchPreview.next_formula.rings_added)} 圈年轮（累计 ${formatRings(branchPreview.next_formula.rings_total, branchPreview.next_formula.exact)}）。`
                : `横向扩展：在「${branchPreview.parent_name}」下新建第 ${branchPreview.new_depth} 层分叉（当前已长到第 ${branchPreview.current_max_depth} 层），丰富知识树结构，不改变全局年轮。`}
            />
          )}

          <Form form={branchForm} layout="vertical" size="middle">
            <Form.Item name="parent_id" label="挂在哪个领域下" rules={[{ required: true, message: '请选择上级领域' }]}>
              <Select<number>
                showSearch
                optionFilterProp="label"
                placeholder="选择挂在根目录还是已有领域下"
                options={branchParentOptions}
                onChange={handleBranchParentChange}
              />
            </Form.Item>

            <Form.Item name="name" label="新分叉领域名称（最多 80 字）" rules={[{ required: true, message: '请输入新领域名称' }]}>
              <Input placeholder="例如：跨境履约、库存盘点、客户回访…" maxLength={80} showCount />
            </Form.Item>

            <Form.Item
              name="meta_domain_id"
              label="归到哪一类（必选）"
              rules={[{ required: true, message: '请选择一个分类' }]}
            >
              <Select
                placeholder="选择最贴近的一类"
                options={branchMetaOptions}
                onChange={() => { metaTouchedRef.current = true; }}
                optionRender={(opt) => (
                  <div className="wm-kt-meta-option">
                    <div className="wm-kt-meta-option-head">
                      <span className="wm-kt-meta-option-title">{opt.data.title}</span>
                      <span className="wm-kt-meta-option-cat">{opt.data.category}</span>
                    </div>
                    <div className="wm-kt-meta-option-desc">{opt.data.desc}</div>
                  </div>
                )}
              />
            </Form.Item>
            {selectedBranchMeta && (
              <div className="wm-kt-meta-selected-desc">
                {selectedBranchMeta.meta_def}
              </div>
            )}

            <Form.Item name="moved" label="把已有的词条迁进来（可不选；编号和改动记录都留着）">
              <Select<number[]> mode="multiple" optionFilterProp="label" placeholder="从树上选" maxTagTextLength={24} options={takeChoices(tree?.domains ?? [])} data-testid="kt-branch-moved" />
            </Form.Item>

            <Form.List name="initial_knowledge">
              {(fields, { add, remove }) => (
                <div>
                  <Space className="wm-kt-space-between wm-mb-2">
                    <Typography.Text strong>{branchMoved.length ? '新写的（名词解释，可以空着）' : '初始知识（名词解释，至少 1 条）'}</Typography.Text>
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
                        <Form.Item {...field} name={[field.name, 'term']} rules={[{ required: !branchMoved.length, message: '请输入名词' }]} className="wm-kt-form-item-tight">
                          <Input placeholder="名词（最多 120 字）" maxLength={120} showCount />
                        </Form.Item>
                        <Form.Item {...field} name={[field.name, 'definition']} rules={[{ required: !branchMoved.length, message: '请输入名词解释' }]} className="wm-kt-form-item-last">
                          <Input.TextArea rows={2} placeholder="名词解释（最多 4000 字）" maxLength={4000} showCount />
                        </Form.Item>
                      </Space>
                    </Card>
                  ))}
                </div>
              )}
            </Form.List>
            {!canDirectBranch && (
              <Form.Item name="why" rules={[{ required: true, message: '点一个原因，或写一句' }]}>
                <ReasonPick options={REASONS.grow} label="为什么要长这根枝（管理员审的时候看）" max={200} testId="kt-branch-why" onChange={() => undefined} />
              </Form.Item>
            )}
          </Form>
        </Space>
      </Modal>

      {/* 待审分叉审批弹窗 */}
      <Modal
        open={proposalModalOpen && Boolean(activeProposal)}
        title={activeProposal ? `${activeProposal.status === 'pending' ? '待审分叉' : '分叉申请'} · 「${activeProposal.name}」` : '待审分叉'}
        width={680}
        onCancel={closeProposalModal}
        footer={activeProposal && activeProposal.status === 'pending' && canApproveProposals ? (
          <Space>
            <Button onClick={closeProposalModal} disabled={proposalBusy}>关闭</Button>
            {withdrawMine}
            {rejectOpen ? (
              <Button
                danger
                loading={proposalBusy}
                data-testid="kt-proposal-reject-confirm"
                onClick={() => void handleRejectProposal(activeProposal)}
              >
                确认不同意
              </Button>
            ) : (
              <Button
                danger
                disabled={proposalBusy}
                data-testid="kt-proposal-reject"
                onClick={() => setRejectOpen(true)}
              >
                不同意
              </Button>
            )}
            <Button
              type="primary"
              loading={proposalBusy || proposalReading}
              data-testid="kt-proposal-approve"
              onClick={() => void handleApproveProposal(activeProposal)}
            >
              同意，长出来
            </Button>
          </Space>
        ) : (
          <Space><Button onClick={closeProposalModal}>关闭</Button>{withdrawMine}</Space>
        )}
      >
        {activeProposal && (
          <Space direction="vertical" size={10} className="wm-w-full" data-testid="kt-proposal-modal">
            <Alert
              type={activeProposal.status === 'approved' ? 'success' : activeProposal.status === 'rejected' ? 'warning' : 'info'}
              showIcon
              message={activeProposal.status === 'pending'
                ? '待管理员确认：批准后会重新核对父领域还在、未锁且无同名，再正式长出到知识树并计入年轮。'
                : activeProposal.status === 'approved'
                  ? `已于 ${activeProposal.decided_by_name || '管理员'} 同意并长出`
                  : activeProposal.status === 'withdrawn'
                    ? '提请人自己撤回了，不用再审'
                    : `未同意：${activeProposal.reject_reason || '无说明'}`}
            />
            {proposalUnread === activeProposal.id && <Alert type="warning" showIcon message="没读到和树上词条的逐字对照，关掉再打开一次就会重读。" />}
            <div><Typography.Text type="secondary">提议人：</Typography.Text><Typography.Text strong>{activeProposal.proposed_by_name}</Typography.Text></div>
            <div><Typography.Text type="secondary">长在路径：</Typography.Text><Typography.Text strong>{(Array.isArray(activeProposal.parent_path) ? activeProposal.parent_path.join(' → ') : activeProposal.parent_path) || '元领域（系统根）'} → {activeProposal.name}</Typography.Text></div>
            <div><Typography.Text type="secondary">绑定元领域：</Typography.Text><Tag>{activeProposal.meta_domain_name || activeProposal.meta_domain_id}</Tag></div>
            <div><Typography.Text type="secondary">为什么：</Typography.Text><Typography.Text>{activeProposal.why}</Typography.Text></div>
            <Divider className="wm-kt-divider" />
            <ProposalEntries proposal={activeProposal} />
            {rejectOpen && activeProposal.status === 'pending' && canApproveProposals && (
              <div ref={intoView}><ReasonPick options={REASONS.branch} label="为什么不同意（提的人看得到，照着改）" disabled={proposalBusy} onChange={setRejectReason} testId="kt-proposal-reject-reason" /></div>
            )}
          </Space>
        )}
      </Modal>

      {/* 修改词条弹窗 */}
      <Modal
        open={Boolean(editEntryTarget)}
        title={editEntryTarget ? `修改词条 · ${editEntryTarget.term}（v${editEntryTarget.version ?? 1}）` : '修改词条'}
        centered
        width={600}
        className="wm-kt-branch-modal"
        okText="保存修改"
        cancelText="取消"
        confirmLoading={editEntryBusy}
        onCancel={() => setEditEntryTarget(null)}
        onOk={() => void handleSaveEditEntry()}
      >
        <Form form={editEntryForm} name="kt-edit-entry" layout="vertical" data-testid="kt-edit-entry-form">
          <Form.Item name="term" label="名词（最多 120 字）" rules={[{ required: true, message: '请输入名词' }]}
            extra={oldName ? <Space size={8} wrap data-testid="kt-old-name">
              <span>{oldNameKept ? `旧名「${oldName}」留作别名，搜它也找得到这条` : `以后搜「${oldName}」就找不到这条了`}</span>
              {!oldNameKept && <Button size="small" onClick={() => editEntryForm.setFieldValue('aliases', [...(editedAliases ?? []), oldName])}>把旧名留作别名</Button>}
            </Space> : undefined}>
            <Input maxLength={120} showCount />
          </Form.Item>
          <Form.Item name="definition" label="名词解释（最多 4000 字）" rules={[{ required: true, message: '请输入解释' }]}>
            <Input.TextArea rows={3} maxLength={4000} showCount />
          </Form.Item>
          <Row gutter={12}>
            <Col span={12}>
              <Form.Item name="domain_id" label="放在哪根枝上（换一根就是挪过去）">
                <Select<number> showSearch optionFilterProp="label" options={editChoices?.home ?? []} data-testid="kt-edit-home" />
              </Form.Item>
            </Col>
            <Col span={12}>
              <Form.Item name="superseded_by" label="被哪一条取代（没有就空着）">
                <Select<number> showSearch allowClear optionFilterProp="label" placeholder="没有" options={editChoices?.by ?? []} popupMatchSelectWidth={360} data-testid="kt-edit-superseded" />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item name="why" rules={[{ required: true, message: '点一个原因，或写一句' }]}>
            <ReasonPick options={REASONS.entry} label="为什么改（会留底）" max={200} testId="kt-edit-why" onChange={() => undefined} />
          </Form.Item>
          <details className="wm-kt-edit-more" open={editMore}>
            <summary data-testid="kt-edit-more" onClick={(e) => { e.preventDefault(); setEditMore((v) => !v); }}>别名和另见（可不填）</summary>
            <Form.Item name="aliases" label="别名：旧名、简称，搜这些也找得到它（打一个按回车，最多 10 个）">
              <Select<string[]> mode="tags" open={false} suffixIcon={null} maxCount={10} placeholder="没有" data-testid="kt-edit-aliases" />
            </Form.Item>
            <Form.Item name="see_also" label="另见：看这条的人还该看哪几条（最多 10 条）">
              <Select<number[]> mode="multiple" optionFilterProp="label" maxCount={10} placeholder="没有" options={editChoices?.see ?? []} data-testid="kt-edit-see" />
            </Form.Item>
          </details>
        </Form>
      </Modal>

      {/* 改领域名弹窗 */}
      <Modal
        open={renameDomainOpen}
        title={selectedDomain ? `修改领域名 · ${selectedDomain.name}（v${selectedDomain.version ?? 1}）` : '修改领域名'}
        okText="保存修改"
        cancelText="取消"
        confirmLoading={renameDomainBusy}
        onCancel={() => setRenameDomainOpen(false)}
        onOk={() => void handleSaveRenameDomain()}
      >
        <Form form={renameDomainForm} layout="vertical" data-testid="kt-rename-domain-form">
          <Form.Item name="name" label="领域新名称（最多 80 字）" rules={[{ required: true, message: '请输入名称' }]}>
            <Input maxLength={80} showCount />
          </Form.Item>
          <Form.Item name="why" label="为什么改（一句，最多 200 字，会留底）" rules={[{ required: true, message: '请写修改原因' }]}>
            <Input maxLength={200} showCount placeholder="例如：与团队最新业务划分保持一致" />
          </Form.Item>
        </Form>
      </Modal>

      {/* 修改留底对比弹窗（改过几次 + 管理员退回这一版） */}
      <Modal
        open={Boolean(revisionsTarget)}
        title={revisionsTarget ? `修改留底 · ${revisionsTarget.title}` : '修改留底'}
        width={680}
        footer={<Button onClick={() => setRevisionsTarget(null)}>关闭</Button>}
        onCancel={() => setRevisionsTarget(null)}
      >
        <div data-testid="kt-revisions-modal">
          {revisionsLoading ? (
            <Skeleton active paragraph={{ rows: 4 }} />
          ) : revisionsList.length === 0 ? (
            <Empty description="暂无修改留底" />
          ) : (
            <List
              size="small"
              dataSource={revisionsList}
              renderItem={(rev) => (
                <List.Item className="wm-kt-list-flush" data-testid={`kt-rev-row-${rev.id}`}>
                  <Space direction="vertical" size={4} className="wm-w-full">
                    <Space className="wm-kt-space-between" wrap>
                      <Space size={6} wrap>
                        <Tag color="processing">v{rev.from_version} → v{rev.to_version}</Tag>
                        <Typography.Text strong>{rev.actor_name}</Typography.Text>
                        <Typography.Text type="secondary" className="wm-caption">
                          <RelTime value={new Date(rev.created_at).toISOString()} />
                        </Typography.Text>
                        {rev.reverted_from_revision_id ? <Tag color="warning">退回生成</Tag> : null}
                      </Space>
                      {canLock && (
                        <Button
                          size="small"
                          type="link"
                          icon={<RollbackOutlined />}
                          loading={revertingId === rev.id}
                          data-testid={`kt-revision-revert-btn-${rev.id}`}
                          onClick={() => void handleRevertRevision(rev)}
                        >
                          {undoText(rev)}
                        </Button>
                      )}
                    </Space>
                    <Typography.Text type="secondary">原因：{rev.why}</Typography.Text>
                    {revisionNotes(rev, entryById).map((line) => <div key={line}>{line}</div>)}
                    {wroteText(rev) && <div className="wm-kt-rev-diff">
                      <div className="wm-kt-rev-box wm-kt-rev-before">
                        <div className="wm-kt-rev-label">改前（v{rev.from_version}）</div>
                        <div><strong>{rev.before_term}</strong></div>
                        {rev.before_definition && <div>{rev.before_definition}</div>}
                      </div>
                      <div className="wm-kt-rev-box wm-kt-rev-after">
                        <div className="wm-kt-rev-label">改后（v{rev.to_version}）</div>
                        <div><strong>{rev.after_term}</strong></div>
                        {rev.after_definition && <div>{rev.after_definition}</div>}
                      </div>
                    </div>}
                  </Space>
                </List.Item>
              )}
            />
          )}
        </div>
      </Modal>

      {/* 教智能体用弹窗（可复制引导提示词 + 看技能全文） */}
      <Modal
        open={guideOpen}
        title="教智能体用知识树"
        footer={null}
        width={620}
        onCancel={() => setGuideOpen(false)}
      >
        <div data-testid="kt-guide-agent-modal">
          <Typography.Paragraph type="secondary" className="wm-mb-2">
            把下面这段话直接贴给任意连上本市场的智能体会话，它会先读技能、看树上现有的枝，再试查一次。
          </Typography.Paragraph>
          <pre className="wm-kt-guide-prompt" data-testid="kt-guide-prompt-text">{agentGuidePrompt}</pre>
          <div className="wm-kt-guide-footer">
            <Button
              type="primary"
              icon={guideCopied ? <CheckOutlined /> : <CopyOutlined />}
              data-testid="kt-guide-copy-btn"
              onClick={() => void handleCopyAgentGuide()}
            >
              {guideCopied ? '已复制，贴给任意会话就行' : '复制'}
            </Button>
            <Button
              type="link"
              icon={<ReadOutlined />}
              href={guideSkillUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="kt-guide-skill-link"
            >
              看技能全文
            </Button>
          </div>
        </div>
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
        {!metaEditing && (
          <Alert
            type="warning"
            showIcon
            className="wm-mb-3"
            data-testid="kt-meta-modal-root-hint"
            message="这里种的是树根，一般不用加。想让树长枝，请点「新增分叉」。"
            action={canContribute ? (
              <Button
                size="small"
                type="primary"
                onClick={() => {
                  setMetaModalOpen(false);
                  void openBranchModal(0);
                }}
              >
                去新增分叉
              </Button>
            ) : undefined}
          />
        )}
        <Form form={metaForm} layout="vertical">
          <Form.Item name="id" label="元领域标识（小写字母/数字/连字符，最多 48 字）" rules={[{ required: true, message: '请输入标识，如 meta-security' }]}>
            <Input disabled={Boolean(metaEditing)} placeholder="例如：meta-security" maxLength={48} showCount />
          </Form.Item>
          <Form.Item name="name" label="元领域名称（最多 64 字）" rules={[{ required: true, message: '请输入名称' }]}>
            <Input placeholder="例如：安全与合规" maxLength={64} showCount />
          </Form.Item>
          <Form.Item name="category" label="分类（最多 48 字）" rules={[{ required: true, message: '请输入分类' }]}>
            <Input placeholder="例如：治理元领域" maxLength={48} showCount />
          </Form.Item>
          <Form.Item name="meta_term" label="元领域知识名词（最多 80 字）" rules={[{ required: true, message: '请输入元领域知识名词' }]}>
            <Input placeholder="例如：最小权限边界" maxLength={80} showCount />
          </Form.Item>
          <Form.Item name="meta_def" label="元领域知识解释（最多 2000 字）" rules={[{ required: true, message: '请输入元领域知识解释' }]}>
            <Input.TextArea rows={3} placeholder="清晰界定该元概念的含义与约束" maxLength={2000} showCount />
          </Form.Item>
          <Form.Item name="status" label="状态" rules={[{ required: true }]}>
            <Select options={[{ value: 'active', label: '生效中' }, { value: 'archived', label: '已归档' }]} />
          </Form.Item>
        </Form>
      </Modal>
    </WmPage>
  );
}
