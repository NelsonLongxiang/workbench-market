/** 「等你拍板」的一张卡（全景首页用；原型首页的卡片）：类型标签、标题、在等谁，答法直接排成按钮，一步到位。
 *  挂在事项上的（席位提问、验收、过目）再读一次事项详情 GET /api/work-items/:id，拿承接席位和派给的团队，按详情页同一套规则显示名字；
 *  带选项的提问把选项做成按钮（同详情页：不预选，席位给的缺省标「席位建议」，点过一个才能答复）。
 *  变更申请（回滚 / 删除工作台或技能，#580）当场办：卡片上写清要动什么、影响多大、申请理由；不通过要写理由，通过删除要再确认一次。
 *  统一待办的条目不是审核：标签按它是哪一类写，只给「去处理」。
 *  答法和要填的东西同「关注」页（各来源自己定）：要填理由的点了才展开输入框；撤回这类不可逆的再确认一次。
 *  条目自带答复入口的（answer_via：方法、地址、每个答法的请求体和要填的一项）照它发，不按来源写死地址；AI 会话申请用工作台的工具就是这样办的。
 *  走哪个入口同「关注」：不是管理员时，自己的「等验收」走建立人入口，其余走答复入口。 */
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { App, Button, Checkbox, Input, Radio, Space, Tag, Typography } from 'antd';
import BindPerson from './BindPerson';
import { apiFetch } from '../admin-token';
import { attentionChanged, canRememberKnowledge, getRememberDefaults, postCreatorDecision, postRememberLater } from '../api';
import { useDialog } from '../cordis-shell/ShellContext';
import type { DecisionActionConfirmParams } from './DecisionActionConfirmDialog';
import ReasonPick from './ReasonPick';
import RememberFields from './RememberFields';
import HostDecisionConfirm from './HostDecisionConfirm';
import { REMEMBER_LABEL, answeredWithRemember, defaultsOf, rememberLaterResult, rememberPayload, rememberProblem, type RememberDefaults, type Visibility } from '../remember-view';
import { answerChoices, answerLabel, confirmButtonText, answerRoute, answerViaOf, viaInputLabel, viaTakesRemember, workItemIdOf, viaBody, viaInput, viaPath, answerFailure, waited, type AttentionItem, isStuck, stuckLabel } from '../attention-view';
import { cardWording, splitAskTitle } from '../home-view';
import { reasonsFor } from '../reasons';
import { seatLabel, teamLabel, waitingLabel } from '../people';
import { fallbackPlace, pageLink } from '../page-paths';
import { REVIEW_NEEDS, branchProposalCard, branchProposalDetailOf, changeCard, changeDetailOf, confirmText, grantCard, grantDetailOf, grantDoneText, marketGrantCard, withDoneText, hostDecisionCard, hostDecisionOf, LEVEL_TONE, reviewAnswerLabel, runCard, runDetailOf, taskKindLabel } from '../review-view';


// 待办类别照模板的状态色（属主 12-19「整体风格和样式都需要跟模版保持一致」）：在问你＝要跟进；验收、审核、核准＝待复核；过目不分状态
const COLOR: Record<string, string> = { ask: 'warning', accept: 'processing', glance: 'default', review: 'processing', grant: 'processing' };
/** 替建立人办的答法 */
const PROXY: Record<string, string> = { answer: '代答', verify: '代为验收', return: '代为打回' };
/** 要先填一句的答法：键是来源 → 答法 → 要填的字段 */
const NEEDS: Record<string, Record<string, { key: string; label: string; max?: number; optional?: boolean }>> = {
  'seat-asks': { answer: { key: 'text', label: '你的答复' } },
  'work-items': { return: { key: 'reason', label: '打回的理由，席位会照这个改' } },
  // 待对接的外部账号：对到哪个人（必填），从名单里点，名单里没有就新建一个（BindPerson）
  'principal-pending': { bind: { key: 'principal', label: '对到哪个人', max: 160 } },
  // MCP 权限申请：不给时可以说一句为什么（可不选），申请的 AI 会话会看到；批的时候不写
  'mcp-access': { reject: { key: 'note', label: '不给的理由（可不选，申请的 AI 会话会看到）', max: 500, optional: true } },
  ...REVIEW_NEEDS,
};
/** 对接外部账号：选人用 BindPerson；勾了新建，服务端要的是 create: true */
const BIND_CREATE = (source: string, answer: string | null) => source === 'principal-pending' && answer === 'bind';

type Ask = { status?: string; options?: unknown; default?: unknown; id?: unknown };
type Detail = { seat: string; team: string; options: string[]; suggested: string; askId: string };
async function loadDetail(id: string): Promise<Detail | null> {
  try {
    const r = await apiFetch(`/api/work-items/${encodeURIComponent(id)}`);
    if (!r.ok) return null;
    const j = await r.json() as { item?: { seat?: unknown; target_team?: unknown; target_team_name?: unknown }; asks?: Ask[] };
    const open = (j.asks ?? []).filter((a) => a.status === 'open').pop() as (Ask & { id?: unknown }) | undefined;
    const options = Array.isArray(open?.options) ? open.options.filter((o): o is string => typeof o === 'string') : [];
    return { seat: typeof j.item?.seat === 'string' ? j.item.seat : '', team: typeof j.item?.target_team_name === 'string' ? j.item.target_team_name : teamLabel(typeof j.item?.target_team === 'string' ? j.item.target_team : ''), options, suggested: typeof open?.default === 'string' ? open.default : '', askId: open?.id !== undefined && open?.id !== null ? String(open.id) : '' };
  } catch { return null; }
}

/** more：卡片底下要不要放「看详情 / 去处理 →」（驾驶舱右栏顶上已经有一个，那里传 false；缺省放） */
/** 答复没办成：给人看的话照 answerFailure（服务端的句子照说，代号不露），带上要不要重读列表 */
function answerError(status: number, body: unknown): Error & { reload: boolean } {
  const f = answerFailure(status, body);
  return Object.assign(new Error(f.text), { reload: f.reload });
}

/** lead：一张单子上排好几张的，只有最前面那张的按钮用主色 */
export default function DecisionCard({ item, admin, onDone, more = true, lead = true }: { item: AttentionItem; admin: boolean; onDone: () => void; more?: boolean; lead?: boolean }) {
  const { message } = App.useApp();
  const choices = answerChoices(admin, item);
  // 席位提问没给选项的，不用先点「答复」：现成的答复直接排出来，点一个再交
  const [open, setOpen] = useState<string | null>(item.source === 'seat-asks' && choices.includes('answer') ? 'answer' : null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // 「把这次的取舍记成经验」（#745）：只给能记的人（can.remember_knowledge）。
  // 走 /api/attention/answer 的随答复一起交（remember）；建立人的验收退回、席位提问的答复也记在同一本答复账上，答完紧接着补记（POST /api/knowledge/remember）；
  // 条目自带答复入口（answer_via）的：入口收 remember 的（#767，body 带 from_attention）随答复一起交，别的入口不给勾选
  const [canRemember, setCanRemember] = useState(false);
  useEffect(() => { let live = true; void canRememberKnowledge().then((v) => { if (live) setCanRemember(v); }); return () => { live = false; }; }, []);
  const [remOn, setRemOn] = useState(false);
  const [lesson, setLesson] = useState('');
  const [cue, setCue] = useState('');
  const [vis, setVis] = useState<Visibility | null>(null);
  const [remDefaults, setRemDefaults] = useState<RememberDefaults | null>(null);
  const toggleRemember = (on: boolean) => {
    setRemOn(on);
    if (on && !remDefaults) void getRememberDefaults(item.source, item.source_id).then((r) => setRemDefaults(defaultsOf(r.status === 200 ? r.body : null)));
  };
  const [detail, setDetail] = useState<Detail | null>(null);
  const [choice, setChoice] = useState('');
  const wid = workItemIdOf(item);
  /** 只有站内真有的页面才做成链接（接口地址、已经没有的页面不显示）；没有可用链接时按来源给缺省去处，实在没有就写一句去哪办 */
  const page = pageLink(item.link);
  const place = page ? { link: page, text: '' } : fallbackPlace(item.source);
  useEffect(() => { if (wid) void loadDetail(wid).then(setDetail); }, [wid]);
  const change = changeDetailOf(item);
  const cc = change ? changeCard(change) : null;
  const taskKind = taskKindLabel(item);
  const run = runDetailOf(item);
  const rc = run ? runCard(run, teamLabel) : null;
  const grant = grantDetailOf(item);
  const gc = grant ? grantCard(grant) : marketGrantCard(item);
  const ktProp = branchProposalDetailOf(item);
  const kpc = ktProp ? branchProposalCard(ktProp) : null;
  const via = answerViaOf(item);
  // 团队的决策卡（T8）：缺省到宿主上拍板；能在市场确认的（#1107 A）另有确认入口
  const hd = hostDecisionOf(item);
  const hc = hd ? hostDecisionCard(hd, teamLabel) : null;
  /** 这个答法要先填的一项：条目自带答复入口的照它说的（可以是选填），其余按来源的表 */
  const needOf = (a: string): { key: string; label: string; max?: number; optional?: boolean; options?: string[] } | null => {
    if (via) { const i = viaInput(via, a); return i ? { key: i.to, label: viaInputLabel(i), max: i.max, optional: !i.required, options: i.options } : null; }
    return NEEDS[item.source]?.[a] ?? null;
  };
  /** 点了要先停下来填一项的那几个答法。批准带的那句是选填的，卡片上已经写全了要批什么：点了就办，不再多问一步 */
  const asksFirst = (a: string) => { const need = needOf(a); return need?.optional && a === 'approve' ? null : need; };
  /** 这个答法有没有现成的理由可点（web/src/reasons.ts）；没有的照旧是一格输入 */
  const reasons = open ? reasonsFor(item.source, open, needOf(open)?.key) : [];
  const isAsk = item.source === 'seat-asks';
  const parsed = isAsk ? splitAskTitle(item.title) : { question: item.title, options: [] };
  // 选项以事项详情里的为准；详情还没带提问列表时用标题里服务端写的「（可选：…）」
  const options = detail?.options.length ? detail.options : parsed.options;
  const seat = detail?.seat ?? '';
  const whoLine = change
    ? `${waitingLabel(change.requested_by, { people: [item.creator ?? {}], name: item.waiting_for_name }) || '有人'} 申请`
    : run
    ? ''
    : gc
    ? ''
    : kpc
    ? kpc.who
    : hc
    ? hc.who
    : isAsk
    ? `${waitingLabel(item.waiting_for, { seat, people: [item.creator ?? {}], name: item.waiting_for_name })} 问`
    : item.source === 'work-items' && detail
      ? [seat && `承接 ${seatLabel(seat)}`, detail.team && `派给 ${detail.team}`].filter(Boolean).join(' · ')
      : waitingLabel(item.waiting_for, { seat, people: [item.creator ?? {}], name: item.waiting_for_name });
  // 建立人的名字：服务端给的 creator_name（#657）优先，没有再看 creator 自带的显示名；都没有就不写名字（不露标识）
  const creatorName = (item.creator_name || '').trim() || (item.creator?.display_name || '').trim();
  const wording = cardWording(item.category, admin, item.mine, creatorName);
  /** 停太久的事项：标签写停了多久（不写「等你过目」），旁边不再写「等了」 */
  const stuck = isStuck(item);
  const label = (a: string) => (wording.proxy && PROXY[a]) || reviewAnswerLabel(item.source, a, item) || answerLabel(a);
  const [create, setCreate] = useState(false);
  const busyRef = useRef(false);
  const ownerId = useId();
  const { params: confirmParams, show: showActionConfirm, close: closeActionConfirm } = useDialog<DecisionActionConfirmParams>('decision-action-confirm');
  const confirmParamsRef = useRef(confirmParams);
  confirmParamsRef.current = confirmParams;
  useEffect(() => () => {
    if (confirmParamsRef.current?.ownerId === ownerId) closeActionConfirm();
  }, [closeActionConfirm, ownerId]);
  const rememberHere = canRemember && choices.length > 0 && (answerRoute(admin, item) !== 'via' || viaTakesRemember(via));
  const rememberOn = rememberHere && remOn;
  /** 勾了记成经验、但还不能交（以后怎么办没填、超长、谁能看还在问）：答法按钮置灰，旁边说为什么 */
  const remBlock = rememberOn ? (remDefaults ? rememberProblem(lesson, cue) : '正在看这件事归哪个领域……') : null;
  const send = async (answer: string, input: Record<string, unknown>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    const later = rememberOn && remDefaults ? rememberPayload(lesson, cue, vis ?? remDefaults.default_visibility) : undefined;
    let doneText = '办好了';
    try {
      const route = answerRoute(admin, item);
      if (route === 'via' && via) {
        // 收 remember 的入口（#767）：remember 和答复同一个请求，应答多一个 remember 字段，形状和答复入口的一样
        const r = await apiFetch(viaPath(via, answer), { method: via.method, body: JSON.stringify({ ...viaBody(via, answer, String(Object.values(input)[0] ?? '')), ...(later ? { remember: later } : {}) }) }, 'return');
        const vb = await r.json().catch(() => null);
        if (later && r.status === 400 && vb?.error === 'remember_invalid') throw Error('没办成：「记成经验」那几项填得不对，看一下再交');
        if (!r.ok) throw answerError(r.status, vb);
        if (gc) doneText = grantDoneText(vb);
        if (later) {
          const m = answeredWithRemember(vb?.remember);
          const t = withDoneText(doneText, m.text);
          void (m.type === 'success' ? message.success(t) : message.warning(t));
          setOpen(null); setText(''); setChoice(''); setRemOn(false); setLesson(''); setCue('');
          attentionChanged(); onDone();
          return;
        }
      } else if (route === 'ask') {
        // 建立人答自己事项上的席位提问：选了选项发 answer，否则发自由文本
        if (!wid || !detail?.askId) throw Error('这条提问已经合上了，刷新看看');
        const r = await apiFetch(`/api/work-items/${encodeURIComponent(wid)}/asks/${encodeURIComponent(detail.askId)}/answer`, { method: 'POST', body: JSON.stringify(choice && input.text === choice ? { answer: choice } : { text: input.text ?? '' }) }, 'return');
        const body = await r.json().catch(() => ({}));
        if (r.status === 401) throw Error('请先登录');
        if (!r.ok) throw answerError(r.status, body);
      } else if (route === 'creator') {
        const { status, body } = await postCreatorDecision(item.source_id, answer, String(input.reason ?? ''));
        if (status === 401) throw Error('请先登录');
        if (status < 200 || status >= 300) throw answerError(status, body);
      } else {
        const remember = later;
        const r = await apiFetch('/api/attention/answer', { method: 'POST', body: JSON.stringify({ source: item.source, source_id: item.source_id, answer, input, ...(remember ? { remember } : {}) }) }, 'return');
        const body = await r.json().catch(() => ({}));
        // remember 不合格时整个答复回 400 remember_invalid、答复没生效：说经验那几项不对（服务端那句带字段名，不原样给人看）
        if (r.status === 400 && body?.error === 'remember_invalid') throw Error('没办成：「记成经验」那几项填得不对，看一下再交');
        if (!r.ok) throw answerError(r.status, body);
        // 答复办完了；经验记没记上另说一句，不拖住答复（统筹 11-14）
        if (remember) {
          const m = answeredWithRemember(body?.remember);
          void (m.type === 'success' ? message.success(m.text) : message.warning(m.text));
          setOpen(null); setText(''); setChoice(''); setRemOn(false); setLesson(''); setCue('');
          attentionChanged(); onDone();
          return;
        }
      }
      if (later) {
        // 建立人的验收退回、席位提问的答复：答复已经办完，紧接着补记成经验；记没记上不影响答复（统筹 11-14）
        const r = await postRememberLater({ source: item.source, source_id: item.source_id, ...later });
        const m = rememberLaterResult(r.status, r.body);
        void (m.ok && m.status === 'written' ? message.success(`办好了，也${m.text}`) : message.warning(`办好了；${m.ok ? m.text : `经验没记上：${m.text}`}`));
        setRemOn(false); setLesson(''); setCue('');
      } else void message.success(doneText);
      setOpen(null); setText(''); setChoice('');
      attentionChanged(); onDone();
    } catch (e) {
      void message.error(e instanceof Error ? e.message : '没办成');
      // 别处已经办过（409）或这一条已经不在了（404）：重读，让过时的卡自己消失（docs/attention-first-pass.md P5）
      if ((e as { reload?: unknown } | null)?.reload === true) attentionChanged();
    }
    finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const click = (a: string) => {
    if (asksFirst(a)) { setOpen(open === a ? null : a); setText(''); return; }
    void send(a, {});
  };
  return <div className="wm-decision" data-testid="decision-card">
    <div className="wm-decision-head">
      {stuck ? <Tag color="warning" data-testid="decision-stuck">{stuckLabel(item.since)}</Tag> : hc ? <Tag>团队的决策卡</Tag> : <Tag color={taskKind ? 'default' : COLOR[item.category] ?? 'default'}>{taskKind ?? wording.label}</Tag>}
      {hd?.level && <Tag color={LEVEL_TONE[hd.level]} data-testid="decision-host-level">{hd.level}</Tag>}
      <Typography.Text type="secondary" className="wm-caption">{[whoLine, !stuck && item.since && `等了 ${waited(item.since)}`].filter(Boolean).join(' · ')}</Typography.Text>
    </div>
    <Typography.Text strong className="wm-decision-title">{cc ? cc.title : rc ? rc.title : gc ? gc.title : kpc ? kpc.title : hc ? hc.title : parsed.question}</Typography.Text>
    {hc && <div className="wm-decision-lines" data-testid="decision-host">
      {hc.lines.map((l, i) => <Typography.Text key={i} type="secondary">{l}</Typography.Text>)}
    </div>}
    {hd?.confirm && <HostDecisionConfirm decision={hd} confirm={hd.confirm} onDone={() => { attentionChanged(); onDone(); }} />}
    {hc && <Space wrap size={8} className="wm-decision-actions">
      {hd?.decideAt
        ? <Button type={hd.confirm || !lead ? 'default' : 'primary'} href={hd.decideAt} target="_blank" rel="noopener noreferrer" data-testid="decision-host-go">去宿主拍板 →</Button>
        : <Typography.Text type="secondary" className="wm-caption" data-testid="decision-where">{hc.where}</Typography.Text>}
    </Space>}
    {rc && <div className="wm-decision-lines" data-testid="decision-run">
      {rc.lines.map((l, i) => <Typography.Text key={i} type="secondary">{l}</Typography.Text>)}
      {rc.problems.map((l, i) => <Typography.Text key={`p${i}`} type="warning">{l}</Typography.Text>)}
    </div>}
    {gc && <div className="wm-decision-lines" data-testid="decision-grant">
      {gc.lines.map((l, i) => <Typography.Text key={i} type="secondary">{l}</Typography.Text>)}
      {gc.warn && <Typography.Text type="warning">{gc.warn}</Typography.Text>}
      {gc.opens && <Typography.Text type="warning" data-testid="decision-grant-opens">{gc.opens}</Typography.Text>}
      {gc.cardLink && <Link to={gc.cardLink} className="wm-tap" data-testid="decision-grant-card">看这张卡片 →</Link>}
    </div>}
    {kpc && <div className="wm-decision-lines" data-testid="decision-kt-proposal">
      {kpc.lines.map((l, i) => <Typography.Text key={i} type="secondary">{l}</Typography.Text>)}
      {kpc.warns.map((l, i) => <Typography.Text key={`w${i}`} type="warning">{l}</Typography.Text>)}
      <Link to={kpc.link} className="wm-tap" data-testid="decision-kt-proposal-link">在知识树中查看 →</Link>
    </div>}
    {cc && <div className="wm-decision-lines" data-testid="decision-change">
      {cc.lines.map((l, i) => <Typography.Text key={i} type="secondary">{l}</Typography.Text>)}
      {cc.warn && <Typography.Text type="warning">{cc.warn}</Typography.Text>}
    </div>}
    {isAsk && options.length > 0 && choices.includes('answer') && <>
      <Radio.Group value={choice} onChange={(e) => setChoice(String(e.target.value))} optionType="button" data-testid="decision-options"
        options={options.map((o) => ({ label: o === detail?.suggested ? `${o}（席位建议）` : o, value: o }))} />
      <Space wrap size={8} className="wm-decision-actions">
        <Button type={lead || choice ? 'primary' : 'default'} loading={busy} disabled={!choice || !!remBlock} onClick={() => void send('answer', { text: choice })}>{label('answer')}</Button>
        {page && <Link to={page} className="wm-decision-more">自己写一句 →</Link>}
      </Space>
    </>}
    {open && !!needOf(open)?.options?.length && <Radio.Group value={text} onChange={(e) => setText(String(e.target.value))} optionType="button" data-testid="decision-via-options"
      options={(needOf(open)?.options ?? []).map((o) => ({ label: o, value: o }))} />}
    {open && !(isAsk && options.length > 0) && !needOf(open)?.options?.length && (BIND_CREATE(item.source, open)
      ? <BindPerson account={item.source_id} create={create} disabled={busy} onCreate={setCreate} onChange={setText} />
      : reasons.length
      ? <ReasonPick key={open} options={reasons} label={needOf(open)?.label ?? ''} max={needOf(open)?.max ?? 4000} disabled={busy} onChange={setText} testId="decision-reason" />
      : <Input.TextArea autoSize={{ minRows: 2, maxRows: 5 }} maxLength={needOf(open)?.max ?? 4000} showCount={!!needOf(open)?.max} placeholder={needOf(open)?.label} value={text} onChange={(e) => setText(e.target.value)} />)}
    {rememberHere && <div className="wm-decision-remember" data-testid="decision-remember">
      <Checkbox checked={remOn} onChange={(e) => toggleRemember(e.target.checked)} data-testid="decision-remember-toggle">{REMEMBER_LABEL}</Checkbox>
      {remOn && <RememberFields defaults={remDefaults} lesson={lesson} cue={cue} visibility={vis} onLesson={setLesson} onCue={setCue} onVisibility={setVis} cuePlaceholder={parsed.question || undefined} />}
      {remBlock && <Typography.Text type="secondary" className="wm-caption" data-testid="decision-remember-block">{remBlock}</Typography.Text>}
    </div>}
    {!hc && !(isAsk && options.length > 0 && choices.includes('answer')) && <Space wrap size={8} className="wm-decision-actions">
      {choices.map((a, i) => {
        const need = needOf(a);
        if (open === a && need) {
          const trimmed = text.trim();
          const createNew = BIND_CREATE(item.source, a) && create;
          const go = () => send(a, { [need.key]: trimmed, ...(createNew ? { create: true } : {}) });
          return <Button
            key={a}
            type="primary"
            loading={busy}
            disabled={(!need.optional && !trimmed) || !!remBlock || busy}
            onClick={() => {
              if (busyRef.current) return;
              // 勾了「新建主体」：建了就多一个人，再确认一次
              if (createNew) {
                showActionConfirm({
                  ownerId,
                  confirmKey: `${ownerId}:${item.source}:${item.source_id}:${a}:create`,
                  title: '会新建一个人',
                  description: `建了就多一个人「${trimmed.replace(/^user:/, '')}」，确定新建并对接？`,
                  okText: '新建并对接',
                  onConfirm: go,
                });
                return;
              }
              void go();
            }}
            data-testid="decision-confirm"
          >{confirmButtonText(label(a))}</Button>;
        }
        // 展开了某个答法要填的一格时，只留它的「确定」和「取消」，别的答法先收起来（免得误点、也看得出理由框是给谁的）
        if (open && open !== a && needOf(open)) return null;
        // 要先填一句的答法不再另外确认一次：填的那一步就是确认
        const confirm = asksFirst(a) ? null : confirmText(item, a);
        const actionText = label(a);
        return <Button
          key={a}
          type={i === 0 && lead ? 'primary' : 'default'}
          danger={!!confirm && !!change}
          loading={busy && !open}
          disabled={(!!run && !run.ready) || !!remBlock || busy}
          onClick={() => {
            if (busyRef.current) return;
            if (confirm) {
              showActionConfirm({
                ownerId,
                confirmKey: `${ownerId}:${item.source}:${item.source_id}:${a}`,
                title: `确定${actionText}？`,
                description: confirm,
                okText: actionText,
                danger: !!change,
                onConfirm: () => send(a, {}),
              });
              return;
            }
            click(a);
          }}
        >{actionText}</Button>;
      })}
      {open && !isAsk && needOf(open) && <Button onClick={() => { setOpen(null); setText(''); setCreate(false); }} data-testid="decision-cancel">取消</Button>}
      {more && (!open || isAsk) && place.link && !((cc || gc || kpc) && choices.length) && <Link to={place.link} className="wm-decision-more">{choices.length ? '看详情' : '去处理'} →</Link>}
      {!open && !place.link && place.text && !choices.length && <Typography.Text type="secondary" className="wm-caption" data-testid="decision-where">{place.text}</Typography.Text>}
    </Space>}
  </div>;
}
