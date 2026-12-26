/**
 * 会话停下来让他选一个：题目和选项摆在输入框上面。点一个就写进输入框，他看过、点「发出」才算；换着点，输入框里的那句跟着换。
 * 画在上游自己的 React 根里，拿不到 antd 的主题，只用站里的样式（web/src/index.css 的 .wm-chat-*）。
 * 什么时候摆、摆哪一次由页面定（web/src/sessions-view.ts 的 withChoice），这里只管画。
 */
import { useEffect, useReducer, useState } from 'react';
import { chosenText, choiceText, leftText, nameOf, type Choice } from '../../choice-view.ts';
import { clockOf } from '../../sessions-view.ts';
import type { UseSession } from './ChatParts.tsx';

/** 把选了的写进输入框；was 是上一次写进去的那句 */
export type Choose = (words: string, was: string) => void;

export function ChoiceLine({ useSession, choose }: { useSession: UseSession; choose: Choose }) {
  const choice = useSession((s) => s.choice);
  const [, again] = useReducer((n: number) => n + 1, 0), until = choice?.over ? undefined : choice?.until;
  useEffect(() => { if (until) { const timer = setInterval(again, 5_000); return () => clearInterval(timer); } }, [until]);
  if (!choice) return null;
  // 他回过话了，或者点了「不用管了」：它卡在那次调用里，过了时间才往下走
  if (choice.told) return <div className="wm-chat-line"><p role="status" data-testid="seat-conversation-choice-told">{until ? `它停在那道题上等到 ${clockOf(until)}，过了才往下做、才读得到你说的话` : '它还停在那道题上，在它自己的 DSH 里选了才往下做'}</p></div>;
  return <ChoiceCard key={choice.seq} choice={choice} choose={choose} />;
}

function ChoiceCard({ choice, choose }: { choice: Choice; choose: Choose }) {
  const { questions, until, over } = choice, [chosen, setChosen] = useState<readonly (readonly string[])[]>([]), [at, setAt] = useState(0);
  const now = questions[at], many = questions.length > 1;
  const pick = (label: string) => {
    const was = chosen[at] ?? [], on = was.includes(label), mine = now.multiSelect ? (on ? was.filter((x) => x !== label) : [...was, label]) : on ? [] : [label];
    const next = questions.map((_, n) => (n === at ? mine : chosen[n] ?? []));
    setChosen(next); choose(chosenText(questions, next), chosenText(questions, chosen));
    // 单选的点完就到下一道没选的；能选几样的，等他自己换
    const left = next.findIndex((x) => !x.length);
    if (!now.multiSelect && mine.length && left >= 0) setAt(left);
  };
  return <section className="wm-chat-choice" aria-label="它在等你选" data-testid="seat-conversation-choice">
    <header>
      <strong>{over ? '没人答，它已经自己往下做了。要改，点一个发给它' : until ? `在等你选，${leftText(until)}，过了它就自己往下做` : '在等你选，它会一直等：点右上角「在 DSH 打开」，在那边选。在这里说的话，选完它才读得到'}</strong>
      {many && <span>{questions.map((q, n) => <button key={q.id} type="button" className="wm-chat-more" aria-current={n === at} onClick={() => setAt(n)}>{n + 1} {q.header ?? '题'}{chosen[n]?.length ? ' ✓' : ''}</button>)}</span>}
    </header>
    <p>{now?.question ?? choiceText(choice)}{now?.multiSelect ? '（可以选几样）' : ''}</p>
    {now?.detail && <p className="wm-chat-detail">{now.detail}</p>}
    {now ? now.options.map((option) => {
      const { name, best } = nameOf(option), words = <><b>{name}</b>{best && <i>它推荐</i>}{option.description && <span>{option.description}</span>}</>;
      return over || until ? <button key={option.label} type="button" className="wm-chat-option" aria-pressed={!!chosen[at]?.includes(option.label)} onClick={() => pick(option.label)}>{words}</button>
        : <div key={option.label} className="wm-chat-option">{words}</div>;
    }) : <p className="wm-chat-detail">选项在这里读不出来，点右上角「在 DSH 打开」去选。</p>}
  </section>;
}
