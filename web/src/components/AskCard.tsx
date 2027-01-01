/** 会话用平常的话问过他、他还没答的一件，摆在那个会话的窗口最上面：在对话里要往回翻才找得到，所以它那时说的就在这里看。
 *  现成的回答点了只放进输入框，答的是哪一件写在那句里，由他看过再点「发出」。全景上的同一件在 TodoList.tsx，点了直接发。 */
import { useState } from 'react';
import { Button } from 'antd';
import { matterOf, mattersIn, type Reply } from '../../../server/src/closing-words';
import { plain, type Need } from '../sessions-view';
import { replyText, titleOf } from '../todo-view';
import { Told } from './markdown';
import RelTime from './RelTime';
import { Matters } from './TodoList';

/** says：在这里说得了话；there：说不了的，到哪去答。onPut：放进输入框的一句，was 是同一件上一次放的，换掉它；一段里写着几件的，一件一行接着放 */
export default function AskCard({ need, says, there, onPut, onLetGo }: { need: Need; says: boolean; there?: string; onPut: (words: string, was?: string) => void; onLetGo: () => void }) {
  const { at, about, whole = '', replies = [], past } = need, title = titleOf(need), several = mattersIn(replies).length > 1, [open, setOpen] = useState(false), [put, setPut] = useState<Readonly<Record<string, string>>>({});
  /** 最后那句就在对话末尾，一句话的整段就是标题：都不用再摊开。别的先看它那时说了什么，再给回答 */
  const more = !!past && !!whole && plain(whole) !== title, ready = says && (open || !more);
  const say = (r: Reply) => { const words = replyText(need, [r]); return <Button key={r.text} title={`放进输入框：${words}`} onClick={() => { onPut(words, put[matterOf(r)]); setPut((all) => ({ ...all, [matterOf(r)]: words })); }} data-testid="owed-reply">{r.text}</Button>; };
  return <div className="wm-decision" data-testid="session-owed">
    <div className="wm-decision-title">{title} <RelTime value={new Date(at).toISOString()} /></div>
    {open && <div className="wm-told" data-testid="owed-whole"><Told text={whole} /></div>}
    {several ? <Matters replies={replies} act={ready ? say : undefined} /> : !open && about && <div className="wm-decision-lines"><span>{about}</span></div>}
    {there && <div className="wm-decision-lines"><span>{there}</span></div>}
    <div className="wm-decision-actions">
      {ready && !several && replies.map(say)}
      {more && <Button onClick={() => setOpen(!open)} aria-expanded={open} data-testid="owed-read">{open ? '收起' : '看它那时说的'}</Button>}
      <Button type="text" onClick={onLetGo} data-testid="owed-let-go">不用管了</Button>
      {Object.keys(put).length > 0 && <span className="wm-ss-quiet" role="status">放进输入框了，看过再点「发出」</span>}
    </div>
  </div>;
}
