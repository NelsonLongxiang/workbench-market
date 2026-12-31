/**
 * 写目标的那一块，点「一直做下去」「改」打开，摆在输入框的位置上：先替他填好一句，改一改，点一下就设上；后面固定接的那一句摆在框下面。
 * 目标的原话，那台自己写着的（A2A-NET 0.8.49 起）就照它的；说不出来的 DSH 会话，一打开就问它一声：记录里常常翻不到，别处也可能改过。
 * 先填哪一句、要对那台说哪几条，判断在 web/src/session-goal.ts；写了一半的记在 web/src/goal-book.ts，收起来再打开还在。
 */
import { useEffect, useRef, useState } from 'react';
import { App, Button, Input } from 'antd';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import type { Waits } from '../cordis-shell/conversation-datasource';
import type { GoalBook } from '../goal-book';
import type { SessionResult } from '../seat-session';
import { ASK_GOAL, GOAL_STOPS, goalChoices, goalIn, goalMost, goalOwn, goalSteps, goalTold, goalWhole, type GoalSaid } from '../session-goal';
import { addPhrase, far, spent, type GoalNow, type Row, type TaskSaid } from '../sessions-view';
import { doneWithUndo } from '../undo-message';
import { Doing, useByHand } from './ByHand';

/** 怎么打开的。撤掉了又点「撤回」的：words 是原来那一句，先填回去；gone：清单可能还没跟上，照没有目标的写 */
export interface GoalOpened { readonly words?: string; readonly gone?: true }

export default function GoalEditor({ row, now, aim, task, blank, from, book, say, onTold, onAimed, onOpen }: {
  row: Row;
  /** 它没做完的目标走到哪、目标的原话；没有、没读到的是 null */
  now: GoalNow | null; aim: GoalSaid | null;
  task?: TaskSaid;
  /** 还没说过话 */
  blank: boolean;
  from: GoalOpened; book: GoalBook;
  /** 对那台说一条命令 */
  say: (command: string, hand: object, waits: Waits) => Promise<SessionResult<string>>;
  /** 问到了它现在的目标写着什么 */
  onTold: (text: string) => void;
  /** 办成了：目标现在的全文（撤掉了是 null）、那台的答复、点的时候目标走到哪 */
  onAimed: (text: string | null, words: string, was: GoalNow | null) => void;
  /** null 是收起来 */
  onOpen: (to: GoalOpened | null) => void;
}) {
  const { message } = App.useApp(), by = useByHand(), look = useByHand(), field = useRef<TextAreaRef>(null);
  const [typed, setTyped] = useState<string>(), [cleared, setCleared] = useState(false), gone = cleared || !!from.gone;
  useEffect(() => field.current?.focus({ cursor: 'end' }), []);
  const mine = gone ? { ...row, goal: null } : row, goal = mine.goal, stands = goal && goal.why !== 'complete' ? goal : null, window = far(row);
  const whole = aim && !aim.cut ? aim.text : undefined, of = whole ?? '', choices = goalChoices(mine, { said: aim ?? undefined, task, blank });
  /** 从第一眼起就写着正在读，不先闪一下「没读到」 */
  const [asking, setAsking] = useState(!!goal && !window && (!aim?.told || !!aim.cut));
  useEffect(() => {
    if (asking) void look.run('look', async (hand, page, waits) => {
      const r = await say(ASK_GOAL, hand, waits), told = r.ok ? goalTold(r.data) : undefined;
      // 等的工夫里他已经设了新的、收起来了：这一句是旧的
      if (told !== undefined && !page.aborted && !waits.stop.aborted) {
        // 还不知道原话的时候写了一半的，从现在起算照这一句改的
        const half = whole === undefined ? book.half('') : undefined;
        onTold(told);
        if (half !== undefined) book.write(told, half);
      }
      // 那台不认他本人的话了，这一块已经收起：写明为什么
      if (!r.ok && r.unheard) void message.warning(`「${row.name}」的目标没办成。${r.text}`, 8);
      return r.ok ? undefined : r.text;
    }).then(() => setAsking(false));
  }, []);
  /** 有目标、原话没读到的空着：替他填上别的一句，点一下就把原来那句整个换掉了。还在读的也空着，免得刚看清的又换了；还没说过话的，要做什么只有他知道 */
  const reading = asking && whole === undefined, lost = !!stands && whole === undefined, first = reading || lost || blank ? '' : choices[0]?.text ?? '', text = typed ?? book.half(of) ?? from.words ?? first;
  const write = (words: string) => { setTyped(words); book.write(of, words); };
  const send = (at: 'set' | 'clear', steps: readonly string[]) => by.run(at, async (hand, page, { confirm, stop }) => {
    look.quit();
    // 点了就去看别的会话：不再等他点「允许」，已经在办的照样办完
    const waits = { confirm, stop: AbortSignal.any([stop, page]) }, was = now;
    let is: string | null | undefined, answer = '', fault = '';
    for (const command of steps) {
      const r = await say(command, hand, waits);
      if (!r.ok) { fault = `${is === undefined ? '' : is === null ? '旧的撤了，新的没立上：' : '改好了，没接着转：'}${r.text}`; break; }
      const to = goalIn(command);
      answer = r.data;
      if (to !== undefined) is = to;
      if (to === null) setCleared(true);
    }
    if (is !== undefined) onAimed(is, answer, was);
    if (fault) { if (page.aborted) void message.warning(`「${row.name}」的目标没办成。${fault}`, 8); return fault; }
    // 点了就去看别的会话的，也收起来；办的工夫里他回来又写了别的，就留着
    if ([undefined, text].includes(book.half(of))) { book.write(of); onOpen(null); }
    if (at === 'clear') {
      const words = '目标撤掉了，它不会再自己开下一轮';
      if (whole === undefined) void message.success(words); else doneWithUndo(message, words, () => onOpen({ words: goalOwn(whole), gone: true }));
    }
    return undefined;
  });
  const resting = !!stands && stands.state !== 'active', same = !!stands && !resting && goalWhole(text) === whole;
  const note = reading ? `正在读${stands ? '它现在' : '上次'}的目标…` : lost ? `它现在的目标没读到${look.now?.fault ? `：${look.now.fault}` : '。'}写一句新的，会整句换掉它。` : stands && spent(stands) && !window ? '轮数用完了：改好以后，从第 1 轮重新数。' : stands ? '' : `它会一轮接一轮自己做下去，到做完、做不下去，或者你停它。${window ? '一次最多自己接 20 轮，用完了再点一下加。' : ''}`;
  return <section className="wm-ss-aim" aria-label="一直做下去" data-testid="goal-editor">
    <p><b>{stands ? '改目标' : '一直做下去'}</b>{stands && now && <span>{now.line}</span>}{note && <span className="wm-ss-quiet">{note}</span>}</p>
    {/* 只有一句、已经替他填好了的，不再摆出来让他选 */}
    {choices.length + Number(reading) > (first ? 1 : 0) && <div className="wm-open-acts">
      {reading && <button type="button" className="wm-pick" disabled>{stands ? '现在的目标' : '上次的目标'}</button>}
      {choices.map((c) => <button key={c.key} type="button" className="wm-pick" aria-pressed={c.text === text.trim()} disabled={by.busy} onClick={() => write(addPhrase(text, c.text, choices.map((x) => x.text)))} data-testid={`goal-choice-${c.key}`}>{c.label}</button>)}
    </div>}
    <Input.TextArea ref={field} value={text} disabled={by.busy} onChange={(e) => write(e.target.value)} maxLength={goalMost(goalOwn(of))} autoSize={{ minRows: 2, maxRows: 6 }} allowClear aria-label="要的结果" placeholder="写一句要的结果，例如：把这个月的点检表都核完，出一张对照表" data-testid="goal-words" />
    <p className="wm-ss-quiet" data-testid="goal-stops">后面固定接一句：{GOAL_STOPS}</p>
    <Doing by={by} at="set">正在跟它说…</Doing><Doing by={by} at="clear">正在撤…</Doing>
    <div className="wm-open-acts wm-ss-aim-acts">
      <Button type="primary" disabled={!text.trim() || same || by.busy} onClick={() => { void send('set', goalSteps(goal, text, window)); }} data-testid="goal-set">{!stands ? '设上，开始做' : resting ? '改好，接着做' : '改好'}</Button>
      <Button disabled={by.busy} onClick={() => { if (!text.trim()) book.write(of); onOpen(null); }} data-testid="goal-close">取消</Button>
      {stands && <Button type="text" disabled={by.busy} onClick={() => { void send('clear', ['/goal clear']); }} data-testid="goal-clear">不要这个目标了</Button>}
    </div>
  </section>;
}
