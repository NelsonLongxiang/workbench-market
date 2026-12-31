/** 会话停下来让他选的几题，在这里点了就真的答上：全景的单子上、它的窗口最上面，用的是同一张。哪一家的会话都一样，照那台给的题目画：几题一起、能选几样、自己写一句。
 *  只有一题、只选一样的，点了就答；别的先一题一题选上，再一次交齐。答出去先留几秒撤回（web/src/todo-send.ts 的 choose）。选到一半去会话里看一眼再回来，选的、写的都还在 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { App, Button, Input } from 'antd';
import { CheckOutlined } from '@ant-design/icons';
import { carry, HALF_CHOSEN } from '../api';
import { answerTo, nameOf, pickOne, skips, writeOne, type Answer, type Picked, type Question } from '../choice-view';
import { far, plain, signOf, talkKey, type Need, type Row } from '../sessions-view';
import { choose, takenOut } from '../todo-send';
import { dueText } from '../todo-view';
import { Told } from './markdown';
import { TalkWho } from './SessionOrigin';
import Sign from './Sign';
import { ago, BRIEF, Card, placeOf } from './TodoCard';

/** 选到一半的，按哪个会话的哪一次记着；只在这一页开着的时候留着，换了人就没了 */
type Picks = Readonly<Record<string, Picked>>;
interface Half { row: string; key: string; name: string; picks: Picks }
const halves = (): Map<string, Half> => { const now = carry.get<Map<string, Half>>(HALF_CHOSEN) ?? new Map<string, Half>(); carry.set(HALF_CHOSEN, now); return now; };
const begun = (picks: Picks): boolean => Object.values(picks).some((p) => p.selected.length > 0 || !!p.words?.trim());
/** 他选到一半，那边先答了、或者过了时间：写一句，不让卡片悄悄没了。out 和 rows 要是同一次画的：没答上、正放回来的那一刻，拿新的 out 去比刚才的清单，会当成那道题过去了 */
export function LostPicks({ rows }: { rows: readonly Row[] }) {
  const { message } = App.useApp(), out = useSyncExternalStore(takenOut.subscribe, takenOut.get);
  useEffect(() => {
    for (const [id, { row, key, name, picks }] of halves()) {
      const now = rows.find((r) => r.key === row);
      if (!now || now.waiting?.some((w) => w.key === key) || out.has(id)) continue;
      halves().delete(id);
      if (begun(picks)) void message.info(`「${name}」问的那道题已经过去了，你选了一半的没有交。`, 8);
    }
  }, [rows, message, out]);
  return null;
}

/** 一题：题目、说明、几样选项，最后一样是自己写。only：只有这一题，题目已经写在卡片上；pick：点了一样，write：写了一句、收起来 */
function One({ q, n, only, picked, pick, write }: { q: Question; n: number; only: boolean; picked?: Picked; pick: (label: string) => void; write: (to: Picked) => void }) {
  const { options, multiSelect, detail } = q, writes = !options.length || !!picked?.writes, many = multiSelect && <span className="wm-ss-quiet">可以选几样</span>;
  return <div role="group" aria-label={q.question} className="wm-choose-one" data-testid="choose-one">
    {only ? many : <div className="wm-choose-title"><b>{n + 1}. {plain(q.question)}</b>{many}</div>}
    {detail && <div className="wm-told"><Told text={detail} /></div>}
    <div className="wm-choose-options">
      {options.map((o, i) => {
        const { name, best } = nameOf(o), on = !!picked?.selected.includes(o.label);
        return <button key={i} type="button" className="wm-pick wm-pick-two" aria-pressed={on} onClick={() => pick(o.label)} data-testid="choose-option">{on && <CheckOutlined />}<b>{name}{best && <i>它推荐</i>}</b>{o.description && <span>{o.description}</span>}</button>;
      })}
      {options.length > 0 && <button type="button" className="wm-pick wm-pick-two" aria-pressed={writes} onClick={() => write(writeOne(q, picked, !writes))} data-testid="choose-own">{writes && <CheckOutlined />}<b>{multiSelect ? '另外写一句' : '都不合适，自己写一句'}</b></button>}
    </div>
    {writes && <Input.TextArea autoSize={{ minRows: 1, maxRows: 6 }} maxLength={8000} value={picked?.words ?? ''} placeholder="写给它的一句" aria-label={`写给它的一句：${q.question}`} onChange={(e) => write({ selected: [], ...picked, words: e.target.value, writes: true })} data-testid="choose-words" />}
  </div>;
}

/** inside：已经在那个会话的窗口里；again：那台的清单再读一遍 */
export default function QuestionCard({ row, need, lead = false, inside = false, again }: { row: Row; need: Need; lead?: boolean; inside?: boolean; again: (node: string) => void }) {
  const { message } = App.useApp(), navigate = useNavigate(), { until, at, stops } = need, { key, questions } = need.choose!, id = talkKey(row, need.key), only = questions.length === 1, [first] = questions;
  const [picks, setPicks] = useState<Picks>(() => halves().get(id)?.picks ?? {}), [read, setRead] = useState(false), [now, setNow] = useState(Date.now);
  useEffect(() => { if (begun(picks)) halves().set(id, { row: row.key, key, name: row.name, picks }); else halves().delete(id); }, [picks]);
  // 等到几时的，隔几秒重写一遍；到点了再读一遍清单：两边的钟可能差一点，过没过去由那台说
  useEffect(() => { if (!until) return; const timer = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(timer); }, [until]);
  const over = !!until && until <= now;
  useEffect(() => { if (over) again(row.node); }, [over]);
  const long = questions.some((q) => plain(q.detail ?? '').length > BRIEF), open = read || !long;
  const answers = questions.map((q) => answerTo(q, picks[q.id])), left = answers.filter(skips).length;
  /** 只有一题、只选一样的，点了就答 */
  const once = only && !first.multiSelect && first.options.length > 0 && !picks[first.id]?.writes;
  const send = (all: readonly Answer[]) => choose(row, need.choose!, all, until, message, () => halves().delete(id), () => again(row.node));
  const set = (q: Question, to: Picked) => setPicks((all) => ({ ...all, [q.id]: to }));
  const main = lead ? 'primary' : 'default', said = !inside && row.said && plain(row.said.text) !== plain(first.question) ? row.said.text : '';
  return <Card head={inside ? <span className="wm-talk-who"><span>{stops ? '停在这里等你答' : '它问了你一件，没停下来等'}</span></span> : <TalkWho row={row} sign={<Sign {...signOf(row)} />} />} when={until ? dueText(until, now) : ago(at)}
    title={only ? plain(first.question) : `有 ${questions.length} 题等你选`}
    foot={<>
      {over && <span>时间到了，它可能已经自己往下做了。</span>}
      {questions.some((q) => q.cut) && <span>{far(row) ? '太长，或者选项带着图，这里只有一部分，完整的在它自己的窗口里。' : '太长，那台只给了前面一部分，完整的在它的 DSH 页面上。'}</span>}
      {inside && stops && <span>{far(row) ? '答了它才往下做，也才能在下面对它说话。在它自己的窗口里答也一样。' : '答了它才往下做。在下面说的话，也要等答了它才读得到。'}</span>}
    </>}
    acts={<>
      {!open && <Button type={main} onClick={() => setRead(true)} data-testid="choose-read">看它说的全文</Button>}
      {open && !once && <Button type={main} disabled={left === questions.length} onClick={() => send(answers)} data-testid="choose-send">{left && left < questions.length ? `就这样答，还有 ${left} 题跳过` : '就这样答'}</Button>}
      {!inside && <Button href={placeOf(row)} onClick={(e) => { e.preventDefault(); navigate(placeOf(row)); }} data-testid="todo-talk">去会话里看</Button>}
      {/* 等他点头的计划不能跳过：跳过了，它不知道做还是不做 */}
      {!questions.some((q) => q.detail) && <Button type="text" onClick={() => send(questions.map((q) => ({ id: q.id, selected: [] })))} data-testid="choose-skip">{only ? '跳过，让它自己定' : '都跳过，让它自己定'}</Button>}
    </>}>
    {said && <details className="wm-choose-said" data-testid="choose-said"><summary>它最后说的</summary><div className="wm-told"><Told text={said} /></div></details>}
    {open && <div className="wm-choose" data-testid="choose">{questions.map((q, n) => <One key={q.id} q={q} n={n} only={only} picked={picks[q.id]} write={(to) => set(q, to)}
      pick={(label) => { const to = pickOne(q, picks[q.id], label); if (once) send([answerTo(q, to)]); else set(q, to); }} />)}</div>}
  </Card>;
}
