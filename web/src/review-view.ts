/** 「等你拍板」里审核类卡片的纯函数（不碰 React，scripts/review-ui-unit.mjs 直接测；只引类型）。
 *  变更申请（回滚 / 删除一个工作台或技能）当场办：数据是「关注」条目上的 detail（#580）。
 *  统一待办的条目不是审核（kind：任务、SOP 执行……），没有当场的答法，按 kind 说清是什么。 */
import { HOST_DECISION_SOURCES, hostDecideAt, type AttentionItem } from './attention-view.ts';
import { benchToolText } from './bench-tool-names.ts';
import type { InitialEntry, NearEntry } from './knowledge-tree-api.ts';
import { nearText } from './pages/knowledge/proposal-view.ts';

export type ChangeDetail = {
  kind: 'app' | 'skill'; op: 'rollback' | 'delete'; slug: string; title: string; exists: boolean;
  current_version: number | null; target_version: number | null; target_changelog: string;
  requested_by: string; reason: string; created_at: string; irreversible: boolean; impact?: { versions: number; files: number };
};

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const part = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' ? v as Record<string, unknown> : null);

/** 取变更申请的 detail：只认 change-requests 来源、kind 和 op 认得的；别的字段形状不对就按空值收，不让卡片崩 */
export function changeDetailOf(item: Pick<AttentionItem, 'source'> & { detail?: unknown }): ChangeDetail | null {
  if (item.source !== 'change-requests' || !item.detail || typeof item.detail !== 'object') return null;
  const d = item.detail as Record<string, unknown>;
  if ((d.kind !== 'app' && d.kind !== 'skill') || (d.op !== 'rollback' && d.op !== 'delete')) return null;
  const imp = d.impact && typeof d.impact === 'object' ? d.impact as Record<string, unknown> : null;
  return {
    kind: d.kind, op: d.op, slug: str(d.slug), title: str(d.title), exists: d.exists !== false,
    current_version: num(d.current_version), target_version: num(d.target_version), target_changelog: str(d.target_changelog),
    requested_by: str(d.requested_by), reason: str(d.reason), created_at: str(d.created_at),
    irreversible: d.irreversible === true || d.op === 'delete',
    ...(imp ? { impact: { versions: num(imp.versions) ?? 0, files: num(imp.files) ?? 0 } } : {}),
  };
}

const KIND: Record<ChangeDetail['kind'], string> = { app: '工作台', skill: '技能' };
const nameOf = (d: ChangeDetail): string => d.title.trim() || d.slug;

/** 卡片上怎么写一条变更申请：一句标题、几行说明（要动什么、影响多大、申请理由）、提醒（对象已经不在了） */
export function changeCard(d: ChangeDetail): { title: string; lines: string[]; warn: string } {
  const what = KIND[d.kind], name = nameOf(d);
  const lines: string[] = [];
  if (d.op === 'rollback') {
    const to = d.target_version === null ? '没写要回到哪一版' : `回到第 ${d.target_version} 版${d.target_changelog ? `（${d.target_changelog}）` : ''}`;
    lines.push(d.current_version === null ? to : `现在是第 ${d.current_version} 版，${to}`);
  } else if (d.impact) {
    lines.push(`会一并删掉 ${d.impact.versions} 个版本、${d.impact.files} 个文件，删了收不回来。`);
  } else {
    lines.push('删了收不回来。');
  }
  lines.push(d.reason.trim() ? `申请理由：${d.reason.trim()}` : '没写申请理由');
  return {
    title: d.op === 'rollback' ? `回滚${what}「${name}」${d.target_version === null ? '' : `到第 ${d.target_version} 版`}` : `删除${what}「${name}」`,
    lines,
    warn: d.exists ? '' : `这个${what}已经不在了，这条申请办不成，可以直接不通过。`,
  };
}

/** 答法的叫法：变更申请叫「通过 / 不通过」，知识树待审分叉叫「同意，长出来 / 不同意」；别的来源用卡片通用的叫法（返回 null） */
export function reviewAnswerLabel(source: string, answer: string, item?: { source: string; detail?: unknown }): string | null {
  if (source === 'sop-runs') return answer === 'finish' ? '验收通过' : null;
  if (source === 'knowledge-tree-proposals') return answer === 'approve' ? '同意，长出来' : answer === 'reject' ? '不同意' : null;
  if (source !== 'change-requests') return null;
  if (answer === 'reject') return '不通过';
  if (answer !== 'approve') return null;
  // 按钮上就写清后果：通过并删除 / 通过并回滚；读不出是哪一种时只写「通过」（点了会先确认）
  const d = item ? changeDetailOf(item) : null;
  return d ? (d.op === 'delete' ? '通过并删除' : '通过并回滚') : '通过';
}

/** 这一步要不要先填一句：变更申请不通过必须写理由（≤500 字，会记在申请上） */
export const REVIEW_NEEDS: Record<string, Record<string, { key: string; label: string; max: number }>> = {
  'change-requests': { reject: { key: 'reason', label: '不通过的理由，会记在这条申请上', max: 500 } },
};

/** 点下去之前要不要再确认一次，以及确认时说什么；不用确认返回 null。
 *  变更申请：通过一条删除申请要确认（写清会删掉什么）；通过回滚、不通过都不用（不通过已经要写理由）。
 *  别的来源：撤回、不给这类收不回来的要确认。 */
export function confirmText(item: Pick<AttentionItem, 'source'> & { detail?: unknown }, answer: string): string | null {
  const d = changeDetailOf(item);
  if (item.source === 'change-requests') {
    if (answer !== 'approve') return null;
    // 读不出这条申请要动什么（可能是删除）：照收不回来的办，先确认
    if (!d) return '读不出这条申请要动什么。通过之后可能收不回来，最好先去看清楚。';
    if (!d.irreversible) return null;
    return d.impact ? `会删掉${KIND[d.kind]}「${nameOf(d)}」的 ${d.impact.versions} 个版本、${d.impact.files} 个文件，删了收不回来。` : `会删掉${KIND[d.kind]}「${nameOf(d)}」，删了收不回来。`;
  }
  return answer === 'withdraw' || answer === 'reject' ? '这一步做了就收不回来。' : null;
}

/** 统一待办条目是哪一类（#580 的 kind）：不是审核，卡片标签按它写；不是统一待办的返回 null */
const TASK_KIND: Record<string, string> = { task: '任务中心的任务', 'sop-run': 'SOP 执行', ygl: '研究待办', a2a: '团队来的待办', other: '待办' };
export function taskKindLabel(item: Pick<AttentionItem, 'source'> & { kind?: unknown }): string | null {
  if (item.source !== 'tasks') return null;
  return TASK_KIND[typeof item.kind === 'string' ? item.kind : 'other'] ?? TASK_KIND.other;
}

/** 别的节点派进来、等验收的流程执行（「关注」来源 sop-runs，#612）：只有「验收通过」，没有打回。
 *  detail 里只有摘要：哪条流程、谁派来的、每一步填了没有、附件的个数和名字、能不能验（ready）和还差什么（problems） */
export type RunDetail = { sop_title: string; run_id: string; team: string; steps: { title: string; filled: boolean }[]; attachments: { count: number; names: string[] }; ready: boolean; problems: string[] };
export function runDetailOf(item: Pick<AttentionItem, 'source'> & { detail?: unknown }): RunDetail | null {
  if (item.source !== 'sop-runs' || !item.detail || typeof item.detail !== 'object') return null;
  const d = item.detail as Record<string, unknown>;
  const disp = d.dispatcher && typeof d.dispatcher === 'object' ? d.dispatcher as Record<string, unknown> : {};
  const att = d.attachments && typeof d.attachments === 'object' ? d.attachments as Record<string, unknown> : {};
  const steps = (Array.isArray(d.steps) ? d.steps : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object').map((x) => ({ title: str(x.title) || str(x.key), filled: x.filled === true }));
  const names = (Array.isArray(att.names) ? att.names : []).filter((x): x is string => typeof x === 'string');
  return {
    sop_title: str(d.sop_title) || str(d.sop), run_id: d.run_id === undefined || d.run_id === null ? '' : String(d.run_id), team: str(disp.team),
    steps, attachments: { count: num(att.count) ?? names.length, names },
    // 没明说能验就当不能验：不让人点下去才被拒
    ready: d.ready === true, problems: (Array.isArray(d.problems) ? d.problems : []).filter((x): x is string => typeof x === 'string').slice(0, 5),
  };
}

/** 卡片上怎么写一条派进来的执行：标题、几行摘要、还差什么。team：团队怎么显示由页面给（people.ts 的 teamLabel） */
export function runCard(d: RunDetail, team: (t: string) => string = (t) => t): { title: string; lines: string[]; problems: string[] } {
  const filled = d.steps.filter((s) => s.filled).length;
  const lines = [
    d.team ? `${team(d.team)} 派来的` : '别的团队派来的',
    d.steps.length ? `${d.steps.length} 步里填了 ${filled} 步` : '',
    d.attachments.count ? `交了 ${d.attachments.count} 个附件${d.attachments.names.length ? `：${d.attachments.names.slice(0, 3).join('、')}${d.attachments.count > 3 ? ' 等' : ''}` : ''}` : '没有附件',
  ].filter(Boolean);
  // 能验但还有没填的步骤（不是必填）：提醒一句，别让人不知情地点通过
  const left = d.steps.length - filled;
  const problems = d.ready ? (left > 0 ? [`还有 ${left} 步没填（不是必填），现在验收通过也可以`] : []) : d.problems.length ? d.problems : ['还有必填的没填，现在验不了'];
  return { title: `${d.sop_title || '流程'}${d.run_id ? ` #${d.run_id}` : ''}`, lines, problems };
}

/** AI 会话申请用某个工作台的工具（「关注」来源 bench-mcp，#621 / #623）：卡片写清哪个会话、哪个台、要哪些工具（读 / 写分开）、申请理由。
 *  怎么答由条目的 answer_via 说（批准可以留一句，不批必须写理由），这里只管怎么显示 */
export type GrantDetail = { session: string; bench: string; bench_title: string; read: string[]; write: string[]; reason: string;
  /** 台库开没开：申请写的是一张还没开台库的卡片时服务端给 false，批准会顺带为它开台库（release/6，属主 11-18 踩到的那种）；没给字段的旧应答当开过 */
  registered: boolean;
  /** 对应哪张卡片（工作台市场的卡片编号）；能链到卡片详情 */
  workbenchId: number | null };
export function grantDetailOf(item: Pick<AttentionItem, 'source'> & { detail?: unknown }): GrantDetail | null {
  if (item.source !== 'bench-mcp' || !item.detail || typeof item.detail !== 'object') return null;
  const d = item.detail as Record<string, unknown>;
  const tools = (Array.isArray(d.tools) ? d.tools : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).tool === 'string');
  // 没写明是读的一律按写算：宁可多提醒一句
  const wb = d.workbench_id;
  return { session: str(d.session), bench: str(d.bench), bench_title: str(d.bench_title), read: tools.filter((t) => t.category === 'read').map((t) => str(t.tool)), write: tools.filter((t) => t.category !== 'read').map((t) => str(t.tool)), reason: str(d.reason).trim(),
    registered: d.bench_registered !== false, workbenchId: typeof wb === 'number' && Number.isSafeInteger(wb) && wb > 0 ? wb : null };
}
/** 只读的列前四个就够；会改数据的一个不落，批的人得看全 */
const listTools = (names: string[], most = names.length): string => `${names.slice(0, most).map(benchToolText).join('；')}${names.length > most ? ` 等 ${names.length} 个` : ''}`;
export type GrantCard = { title: string; lines: string[]; warn: string; opens: string; cardLink: string | null };
export function grantCard(d: GrantDetail): GrantCard {
  const n = d.read.length + d.write.length;
  const name = d.bench_title || d.bench || '没写是哪个';
  return {
    title: `AI 会话「${d.session || '没写名字'}」想用工作台「${name}」的${n ? ` ${n} 个` : ''}工具`,
    lines: [d.read.length ? `只读：${listTools(d.read, 4)}` : '', d.reason ? `申请理由：${d.reason}` : '没写申请理由'].filter(Boolean),
    warn: d.write.length ? `会改数据：${listTools(d.write)}` : '',
    opens: d.registered ? '' : `这张卡片还没开台库：批准时会顺带为「${name}」开一个，再写上授予；不批就不开`,
    cardLink: d.workbenchId === null ? null : `/market/wb/${d.workbenchId}`,
  };
}

/** AI 会话申请市场自己的工具（「关注」来源 mcp-access）：写法同上一张，要哪些、哪些会改数据、拿去干什么都写在卡上，不用点进去看。
 *  只对一张台生效的，后面写着是哪张。旧应答没带 detail 的给 null，照标题写 */
export function marketGrantCard(item: Pick<AttentionItem, 'source'> & { detail?: unknown }): GrantCard | null {
  if (item.source !== 'mcp-access' || !item.detail || typeof item.detail !== 'object') return null;
  const d = item.detail as Record<string, unknown>, reason = str(d.reason).trim();
  const tools = (Array.isArray(d.tools) ? d.tools : []).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).tool === 'string');
  // 要给的一个不落地列全：这里给出去的是对整个市场的
  const list = (read: boolean): string => tools.filter((t) => (t.category === 'read') === read).map((t) => `${benchToolText(str(t.tool))}${t.at ? `，只在「${str(t.at)}」` : ''}`).join('；');
  return {
    title: `AI 会话「${str(d.session) || '没写名字'}」想用市场的${tools.length ? ` ${tools.length} 个` : ''}工具`,
    lines: [list(true) && `只读：${list(true)}`, reason ? `申请理由：${reason}` : '没写申请理由'].filter(Boolean),
    warn: list(false) && `会改数据：${list(false)}`, opens: '', cardLink: null,
  };
}

/** 同一次批准还勾了「记成经验」：经验那句以「办好了」开头，把开头换成开台库的那句，两件事都说到（验收 #854 的建议） */
export const withDoneText = (done: string, text: string): string => (done !== '办好了' && text.startsWith('办好了') ? done + text.slice('办好了'.length) : text);

/** 批准以后怎么说：服务端这次顺带开了台库，应答带 opened_bench: { slug, title }，说一句开了哪个；别的照旧「办好了」 */
export function grantDoneText(body: unknown): string {
  const ob = body && typeof body === 'object' ? (body as Record<string, unknown>).opened_bench : null;
  if (!ob || typeof ob !== 'object') return '办好了';
  const t = str((ob as Record<string, unknown>).title).trim() || str((ob as Record<string, unknown>).slug).trim();
  return t ? `办好了：已为「${t}」开了台库，授予也写上了` : '办好了：顺带开了台库，授予也写上了';
}

/** 团队的决策卡（T8，来源 a2a-decisions）：宿主上的观察者或总工提给属主的一道选择题。缺省到宿主上拍板（卡片上的「去宿主拍板 →」）；
 *  条目带了 detail.confirm 的（节点配了决卡委托，且看的人是属主、或卡出自他自己的助理），可以在卡片上直接确认（#1107 A）。
 *  卡片写清：谁提的（观察者 / 总工、哪个宿主上的哪个团队）、多急（P0～P3）、问什么、有哪几个选项、建议选哪个和理由、带了哪些附件 */
export type HostDecision = { host: string; team: string; proposer: string; level: string; question: string; options: string[]; recommended: string; reason: string;
  files: { name: string; size: number }[]; decideAt: string | null; confirm: HostConfirm | null };
/** 确认时指认哪张卡的哪一版：服务端只在能确认时给；缺一项就当没给 */
export type HostConfirm = { key_fingerprint: string; team: string; card_id: string; rev: number };
export const HOST_CONFIRM_PATH = '/api/a2a/decision-cards/decide';
function hostConfirmOf(v: unknown): HostConfirm | null {
  if (!v || typeof v !== 'object') return null;
  const c = v as Record<string, unknown>;
  return str(c.key_fingerprint) && str(c.team) && str(c.card_id) && typeof c.rev === 'number' && Number.isSafeInteger(c.rev) && c.rev > 0
    ? { key_fingerprint: str(c.key_fingerprint), team: str(c.team), card_id: str(c.card_id), rev: c.rev } : null;
}
/** 确认前要说清的话：不能撤回；带附件的卡定了之后节点上可能取不到附件 */
export const hostConfirmWarning = (d: Pick<HostDecision, 'files'>): string =>
  d.files.length ? `确认后不能撤回。卡上有 ${d.files.length} 个附件，定了之后节点上可能取不到，要看请先到宿主上取。` : '确认后不能撤回。';
/** 没办成时说什么：服务端给了说法就用它的；没连上的不让人直接重试 */
export function hostConfirmError(status: number, body: unknown): string {
  const b = body && typeof body === 'object' ? body as Record<string, unknown> : {};
  if (status === 401) return '请重新登录后再确认';
  if (status === 0) return '没有收到结果，请到宿主上核对这张卡，不要直接重试';
  return (str(b.message) || (str(b.code) ? str(b.error) : '') || '没办成，请到宿主上拍板').slice(0, 500);
}
export function hostDecisionOf(item: Pick<AttentionItem, 'source'> & { detail?: unknown }): HostDecision | null {
  // 「投给我的决策卡」（a2a-decisions-mine，#1107 B-2）和「团队的决策卡」同一张卡片：收卡人在页面上照样能「去宿主拍板」；
  // 市场页内确认（detail.confirm）给不给由服务端定：收卡人只有在卡出自他自己的助理时才有。
  if (!HOST_DECISION_SOURCES.includes(item.source) || !item.detail || typeof item.detail !== 'object') return null;
  const d = item.detail as Record<string, unknown>;
  const files = (Array.isArray(d.files) ? d.files : []).flatMap((f): { name: string; size: number }[] => {
    if (!f || typeof f !== 'object') return [];
    const x = f as Record<string, unknown>;
    return typeof x.name === 'string' && x.name.trim() ? [{ name: x.name.trim(), size: typeof x.size === 'number' && Number.isFinite(x.size) && x.size >= 0 ? x.size : -1 }] : [];
  });
  return {
    host: str(d.host).trim(), team: str(d.team).trim(), proposer: str(d.proposer_kind), level: /^P[0-3]$/.test(str(d.level)) ? str(d.level) : '',
    question: str(d.question).trim(), options: (Array.isArray(d.options) ? d.options : []).filter((o): o is string => typeof o === 'string' && !!o.trim()).map((o) => o.trim()), // 服务端存的选项已经去过首尾空白，原样可以回传
    recommended: str(d.recommended).trim(), reason: str(d.reason).trim(), files, decideAt: hostDecideAt(item), confirm: hostConfirmOf(d.confirm),
  };
}
/** 附件大小：B / KB / MB；认不出写「大小不明」 */
export const fileSize = (n: number): string => (n < 0 ? '大小不明' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
/** 急的程度给标签的颜色：P0 红、P1 橙、P2 蓝、P3 灰 */
export const LEVEL_TONE: Record<string, string> = { P0: 'error', P1: 'warning', P2: 'processing', P3: 'default' };
export function hostDecisionCard(d: HostDecision, teamName: (t: string) => string): { title: string; who: string; lines: string[]; where: string } {
  const who = d.proposer === 'observer' ? '观察者' : d.proposer === 'router' ? '总工' : d.proposer === 'assistant' ? '助理' : '团队';
  const team = d.team ? teamName(d.team) || d.team : '';
  return {
    title: d.question || '（没写问题）',
    who: `${who}${d.host ? `（${d.host}${team ? ` · ${team}` : ''}）` : team ? `（${team}）` : ''}提的`,
    lines: [
      d.options.length ? `可选：${d.options.map((o) => (o === d.recommended ? `${o}（建议）` : o)).join(' / ')}` : '',
      d.reason ? `理由：${d.reason}` : '',
      d.files.length ? `附件 ${d.files.length} 个：${d.files.slice(0, 3).map((f) => `${f.name}（${fileSize(f.size)}）`).join('、')}${d.files.length > 3 ? ' 等' : ''}` : '',
    ].filter(Boolean),
    where: d.decideAt ? '' : '宿主没给拍板的地址：到宿主上找这张卡拍板',
  };
}

/** 知识树待审分叉（「关注」来源 knowledge-tree-proposals）：卡片写清谁提的、长在哪条路径下、带哪几条解释、为什么 */
export type BranchProposalDetail = {
  id: number;
  name: string;
  parent_path: string;
  meta_domain_name: string;
  initial_knowledge: InitialEntry[];
  why: string;
  proposed_by_name: string;
};

export function branchProposalDetailOf(item: Pick<AttentionItem, 'source'> & { detail?: unknown }): BranchProposalDetail | null {
  if (item.source !== 'knowledge-tree-proposals' || !item.detail || typeof item.detail !== 'object') return null;
  const d = item.detail as Record<string, unknown>;
  const id = num(d.id);
  const name = str(d.name).trim();
  if (!id || !name) return null;
  const rawInit = Array.isArray(d.initial_knowledge) ? d.initial_knowledge : [];
  const initial_knowledge = rawInit
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')
    .map((x): InitialEntry => {
      const id = num(x.knowledge_id), from = part(x.from), near = part(x.near), nearId = num(near?.knowledge_id);
      return {
        term: str(x.term).trim(), definition: str(x.definition).trim(),
        ...(id ? { knowledge_id: id } : {}), ...(str(x.problem) ? { problem: str(x.problem) } : {}),
        ...(from ? { from: { domain_id: num(from.domain_id) ?? 0, domain_name: str(from.domain_name), version: num(from.version) ?? 0, changed: from.changed === true } } : {}),
        ...(near && nearId ? { near: { ...(near as unknown as NearEntry), knowledge_id: nearId, term: str(near.term), amounts: Array.isArray(near.amounts) ? near.amounts : [] } } : {}),
      };
    })
    .filter((x) => x.term);
  const rawPath = d.parent_path;
  const parentPath = Array.isArray(rawPath)
    ? rawPath.filter((x): x is string => typeof x === 'string' && !!x.trim()).join(' → ')
    : str(rawPath).trim();
  return {
    id,
    name,
    parent_path: parentPath,
    meta_domain_name: str(d.meta_domain_name).trim() || str(d.meta_domain_id).trim(),
    initial_knowledge,
    why: str(d.why).trim(),
    proposed_by_name: str(d.proposed_by_name).trim() || '成员',
  };
}

/** warns 是点同意之前要先看一眼的：迁不进来的、和树上已有的很像的、提请之后又改过的 */
export function branchProposalCard(d: BranchProposalDetail): { title: string; who: string; lines: string[]; warns: string[]; link: string } {
  const pathText = d.parent_path ? `${d.parent_path} → ${d.name}` : `元领域（系统根） → ${d.name}`;
  const fresh = d.initial_knowledge.filter((k) => !k.knowledge_id), moved = d.initial_knowledge.filter((k) => k.knowledge_id);
  const few = <T,>(list: T[], say: (x: T) => string): string => `${list.slice(0, 3).map(say).join('；')}${list.length > 3 ? ` 等 ${list.length} 条` : ''}`;
  const like = fresh.flatMap((k) => (k.near ? [{ term: k.term, near: k.near }] : [])), stuck = moved.filter((k) => k.problem), changed = moved.filter((k) => !k.problem && k.from?.changed);
  const named = (k: InitialEntry): string => `#${k.knowledge_id}「${k.term}」`;
  const preview = fresh.slice(0, 3).map((k) => {
    const def = k.definition.length > 36 ? `${k.definition.slice(0, 36)}…` : k.definition;
    return def ? `${k.term}（${def}）` : k.term;
  }).join('；');
  const moreCount = fresh.length > 3 ? ` 等共 ${fresh.length} 条` : '';
  return {
    title: `知识树待审分叉「${d.name}」`,
    who: `${d.proposed_by_name} 提议`,
    lines: [
      `长在路径：${pathText}${d.meta_domain_name ? ` · 归属「${d.meta_domain_name}」` : ''}`,
      fresh.length ? `首批解释：${preview}${moreCount}` : '',
      moved.length ? `迁入已有的：${few(moved, (k) => `${named(k)}${k.from ? `（从「${k.from.domain_name}」）` : ''}`)}` : '',
      d.why ? `为什么：${d.why}` : '',
    ].filter(Boolean),
    warns: [
      stuck.length ? `现在同意不了：${few(stuck, (k) => `${named(k)}${k.problem}`)}` : '',
      changed.length ? `提请之后又改过：${few(changed, named)}。点开看过现在的内容再同意` : '',
      like.length ? `先核一下：${few(like, (x) => `「${x.term}」${nearText(x.near)}`)}。点开看逐字对照` : '',
    ].filter(Boolean),
    link: `/knowledge-tree?proposal=${d.id}`,
  };
}
