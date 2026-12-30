/** 经验库「我的经验」：智能体从他的选择里总结出来的，哪一条现在管不管用、出自哪几次选择、后来几次一致。
 *  左边一条一张卡片，底色说它在哪一档；右边看全，每一次都点得回「我的选择」里的原件。能做的只有一样：删掉。点错了能撤回，过后也能放回来。 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, App, Button, Card, Empty, Segmented, Skeleton, Space, Typography } from 'antd';
import { RightOutlined } from '@ant-design/icons';
import RelTime from '../../components/RelTime';
import { setLessonRemoved } from '../../api';
import { doneWithUndo } from '../../undo-message';
import { STAGES, asLessons, countText, groupOf, inGroup, laterOf, lessonAt, lessonsProblem, roleText, saysOf, sourcesOf, useText, type Lesson, type LessonGroup, type LessonLink, type LessonStage } from '../../owner-lessons-view';

const PAGE = 8;
const Sign = ({ stage, testid }: { stage: LessonStage; testid?: string }) => <span className="wm-state wm-ss-sign" data-tone={STAGES[stage].tone} data-testid={testid}>{STAGES[stage].text}</span>;
const Nothing = ({ text }: { text: string }) => <Card data-testid="kn-lessons-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text} /></Card>;

/** 一次选择：是哪件事、问的什么、凭哪一句。点了到「我的选择」看那一次的全部，那边有一个回来的口子 */
function Records({ title, x, list }: { title: string; x: Lesson; list: readonly LessonLink[] }) {
  return (
    <div className="wm-kn-choice-section">
      <div className="wm-kn-choice-section-title">{title}（{list.length}）</div>
      <ul className="wm-ls-list">
        {list.map((l) => {
          const how = l.role === 'source' ? null : roleText(l);
          return (
            <li key={l.choice}>
              <Link className="wm-ls-from" to={`/knowledge?k=choices&choice=${encodeURIComponent(l.choice)}&lesson=${encodeURIComponent(x.id)}`} data-testid="kn-lesson-from" data-role={l.role}>
                <span className="wm-ls-from-head">
                  {how && <span className="wm-state wm-ss-sign" data-tone={how.tone}>{how.text}</span>}
                  <b className="wm-clamp-1">{l.matter}</b>
                  <RelTime value={l.chosen || l.at} />
                  <RightOutlined aria-hidden />
                </span>
                {l.question && <span className="wm-caption wm-clamp-1">问的是：{l.question}</span>}
                <span className="wm-kn-quote">{l.quote}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Detail({ x, all, busy, onRemove, onJump }: { x: Lesson; all: readonly Lesson[]; busy: boolean; onRemove: (removed: boolean) => void; onJump: () => void }) {
  const gone = x.stage === 'removed', wide = all.find((y) => y.id === x.narrower), kin = wide ?? all.find((y) => y.narrower === x.id), later = laterOf(x);
  const after = later.length > 0 && <Records title="后来又选过的" x={x} list={later} />;
  return (
    <div className="wm-kn-choice-detail" data-testid="kn-lesson-detail" data-lesson-id={x.id}>
      <div className="wm-ls-head wm-state" data-tone={STAGES[x.stage].tone}>
        <Sign stage={x.stage} testid="kn-lesson-stage" />
        <span data-testid="kn-lesson-says">{saysOf(x)}</span>
        <Button loading={busy} onClick={() => onRemove(!gone)} data-testid="kn-lesson-remove">{gone ? '放回来' : '删掉'}</Button>
      </div>
      <div className="wm-kn-choice-section">
        <div className="wm-kn-choice-section-title">什么情况</div>
        <Typography.Title level={4} className="wm-kn-choice-question" data-testid="kn-lesson-applies">{x.applies}</Typography.Title>
      </div>
      <div className="wm-kn-choice-section">
        <div className="wm-kn-choice-section-title">怎么办</div>
        <Typography.Title level={4} className="wm-kn-choice-question" data-testid="kn-lesson-advice">{x.advice}</Typography.Title>
      </div>
      {/* 停用的，先摆把它推翻的那一次 */}
      {x.stage === 'stopped' && after}
      <Records title="出自哪几次选择" x={x} list={sourcesOf(x)} />
      {x.stage !== 'stopped' && after}
      <dl className="wm-kn-choice-meta">
        <div><dt>我在取舍什么</dt><dd>{x.tradeoff}</dd></div>
        <div><dt>哪种事 · 碰的是什么</dt><dd>{[x.action, x.touches].filter(Boolean).join(' · ')}</dd></div>
        {x.how && <div><dt>交给智能体的话</dt><dd data-testid="kn-lesson-how">{x.how}</dd></div>}
        <div><dt>谁写的</dt><dd>{x.author} <RelTime value={x.created} /></dd></div>
        {kin && <div><dt>{wide ? '从停用的这一条改窄来的' : '后来改窄成了这一条'}</dt><dd><Link to={lessonAt(kin.id)} onClick={onJump} className="wm-tap" data-testid="kn-lesson-kin">{kin.applies}</Link></dd></div>}
      </dl>
    </div>
  );
}

export default function OwnerLessonsPanel({ status, all, selectedId, onSelect, onChange, onRetry }: {
  /** 还没读到是 null */
  status: number | null;
  all: readonly Lesson[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** 删掉、放回来以后，服务端给的这一条 */
  onChange: (x: Lesson) => void;
  onRetry: () => void;
}) {
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  // 没动过时，停在地址指着的那一条所在的组和页（点到改窄的那一条也是）；动过以后听他点的：删掉一条，右边还是它，左边不跟着换组
  const [view, setView] = useState<{ group: LessonGroup; page: number } | null>(null);
  if (status === null) return <Card data-testid="kn-lessons-loading"><Skeleton active paragraph={{ rows: 5 }} /></Card>;
  const problem = lessonsProblem(status);
  if (problem) return <Alert type={problem.retry ? 'warning' : 'info'} showIcon data-testid="kn-lessons-problem" message={problem.text} action={problem.retry ? <Button onClick={onRetry}>再试一次</Button> : undefined} />;
  if (!all.length) return <Nothing text="还没有：同类的事要选过两次才写得出一条。" />;

  const picked = all.find((x) => x.id === selectedId), group = view?.group ?? (picked ? groupOf(picked) : 'use'), list = inGroup(all, group), pages = Math.max(1, Math.ceil(list.length / PAGE));
  const page = Math.min(view?.page ?? Math.max(0, Math.floor(list.findIndex((x) => x.id === selectedId) / PAGE)), pages - 1);
  const shown = list.slice(page * PAGE, (page + 1) * PAGE), active = picked ?? shown[0], n = (g: LessonGroup) => inGroup(all, g).length;
  /** 换组、翻页：右边跟着换成那一页的头一条 */
  const turn = (g: LessonGroup, to: number): void => { setView({ group: g, page: to }); const first = inGroup(all, g)[to * PAGE]; if (first) onSelect(first.id); };
  const remove = async (x: Lesson, removed: boolean): Promise<void> => {
    setView({ group, page });
    onSelect(x.id);
    setBusy(true);
    const r = await setLessonRemoved(x.id, removed), now = r.status === 200 ? asLessons({ lessons: [(r.body as { lesson?: unknown } | null)?.lesson] })[0] : undefined;
    setBusy(false);
    if (!now) return void message.error(`${removed ? '没删成' : '没放回来'}：${lessonsProblem(r.status)?.text ?? '稍后再试。'}`);
    onChange(now);
    if (removed) doneWithUndo(message, '删掉了，同一类的以后也不再写', () => remove(x, false)); else void message.success('放回来了');
  };

  return (
    <Space direction="vertical" size={16} className="wm-w-full" data-testid="kn-lessons-panel">
      {n('rest') > 0 && <Segmented<LessonGroup> value={group} onChange={(g) => turn(g, 0)} options={[{ value: 'use', label: `在用的 ${n('use')}` }, { value: 'rest', label: `不在用的 ${n('rest')}` }]} data-testid="kn-lessons-group" />}
      <div className="wm-one wm-wi" data-testid="kn-lessons-workspace">
        <Space direction="vertical" size={16} className="wm-w-full wm-wi-list">
          {shown.length === 0 ? <Nothing text="在用的还没有。" /> : <ul className="wm-ls-list" data-testid="kn-lessons-list">
            {shown.map((x) => (
              <li key={x.id} className="wm-state wm-state-card" data-tone={STAGES[x.stage].tone}>
                <button type="button" className="wm-ls-row" aria-current={active?.id === x.id ? 'true' : undefined} onClick={() => onSelect(x.id)} data-testid="kn-lesson-item" data-lesson-id={x.id} data-stage={x.stage}>
                  <span className="wm-ls-from-head"><b className="wm-clamp-2">{x.applies}</b><Sign stage={x.stage} /></span>
                  <span className="wm-clamp-2">{x.advice}</span>
                  <span className="wm-caption wm-clamp-1">{[useText(x), countText(x)].filter(Boolean).join(' · ')}</span>
                </button>
              </li>
            ))}
          </ul>}
          {pages > 1 && <Space wrap data-testid="kn-lessons-pagination">
            <Typography.Text type="secondary">第 {page + 1} 页 · 共 {list.length} 条</Typography.Text>
            <Button disabled={page === 0} onClick={() => turn(group, page - 1)} data-testid="kn-lessons-prev">上一页</Button>
            <Button disabled={page + 1 >= pages} onClick={() => turn(group, page + 1)} data-testid="kn-lessons-next">下一页</Button>
          </Space>}
        </Space>
        {active && <section className="wm-one-detail wm-wi-detail" aria-label="这一条经验" data-testid="kn-lessons-detail-pane"><Detail key={active.id} x={active} all={all} busy={busy} onRemove={(removed) => void remove(active, removed)} onJump={() => setView(null)} /></section>}
      </div>
    </Space>
  );
}
