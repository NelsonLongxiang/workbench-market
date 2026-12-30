/** 「开通换模型」「开通重置会话」「开通看文件」的小窗：这台要他点的几样各是什么、要对的短码、点到哪了。「允许」在那台自己的页面上点，点完回来这里自己就好，都开通了小窗自己收起来。
 *  要哪几样、问到哪了在 web/src/open-hands.ts；关了小窗，点了也照样算 */
import { useEffect, useSyncExternalStore } from 'react';
import { App, Button, Modal } from 'antd';
import { askFor, opening, type Use, type Wanted } from '../open-hands';

/** 那台的页面上每一行都写着它准许办什么，这里说的要和那边对得上 */
const WHAT: Record<Use, readonly [what: string, more: string]> = {
  hands: ['你本人说话、换模型、重置会话', '只有你登录着的时候能用'],
  files: ['看会话文件夹里的文件', '只能看，不能改也不能删'],
  handed: ['看会话的文件：文件夹里的，和它在回话里亲手交给你的', '亲手交的放在哪儿都行；只能看，不能改也不能删'],
  deputy: ['帮我盯轮数用完时替你加 20 轮', '只限你亲手开着「帮我盯」、轮数用完又有新成果时，一天最多 3 次'],
  sessions: ['看会话、替人发话', '早就开着的，这次续到一年'],
};
const NOW: Record<Wanted['state'], readonly [tone: string, sign: string, more?: string]> = {
  asking: ['plain', '正在要'], waiting: ['waiting', '等你点'], approved: ['working', '开通了'],
  denied: ['broken', '没有允许', '在那边点了「拒绝」。'], gone: ['broken', '不算了', '十分钟没点，或者市场刚更新过，要再要一次。'], failed: ['broken', '没要成'],
};

/** 他来开的是哪一样。换模型和重置会话是同一份委托，从哪边来的，小窗就叫哪个名字 */
export type Purpose = Use | 'reset';
const FILE = ['开通看文件', '开通了，刚才点的那个文件这就打开。'] as const;
const FOR: Partial<Record<Purpose, readonly [title: string, done: string]>> = {
  hands: ['开通换模型', '开通了。点「发出」旁边的模型名字，就能换。'], reset: ['开通重置会话', '开通了。'],
  deputy: ['开通代办加轮', '开通了。开着「帮我盯」的会话轮数用完、有新成果时，会替你加 20 轮。'],
};
/** where：哪一台；what：他来开的是哪一样；onClose：收起来，done 是都开通了 */
export default function OpenHands({ node, where, what, onClose }: { node: string; where: string; what: Purpose; onClose: (done: boolean) => void }) {
  const { message } = App.useApp(), all = useSyncExternalStore(opening.subscribe, () => opening.get(node)), [title, word] = FOR[what] ?? FILE;
  const next = all.find(({ state }) => state === 'waiting'), done = all.length > 0 && all.every(({ state }) => state === 'approved');
  const close = () => { opening.close(node); onClose(done); };
  useEffect(() => { if (done) { void message.success(word, 6); close(); } }, [done]);
  return <Modal open title={`${title} · ${where}`} width={600} onCancel={close} footer={<>
    <Button onClick={close}>{next ? '先不开' : '关掉'}</Button>
    <Button type="primary" href={next?.url} target="_blank" rel="noopener noreferrer" disabled={!next} data-testid="open-hands-go">去那台点「允许」</Button>
  </>}>
    <p>要你在那台自己的页面上点「允许」，一行一样。短码和这里对得上再点，点完回到这里，自己就开通了。</p>
    <ul className="wm-hands">{all.map(({ use, state, code, text }) => {
      const [does, more] = WHAT[use], [tone, sign, said = text] = NOW[state];
      return <li key={use} className="wm-state wm-state-card" data-tone={tone} data-state={state} data-testid="open-hands-row">
        <div><b>{does}</b><span>{said ?? more}</span></div>
        {state === 'waiting' && <code>{code}</code>}
        {tone === 'broken' && <Button size="small" onClick={() => void askFor(node, [use])}>再要一次</Button>}
        <span className="wm-ss-sign" data-tone={tone}>{sign}</span>
      </li>;
    })}</ul>
    <p className="wm-ss-quiet">十分钟内点有效，那一页要登录的先登录。开通以后都管一年，想收回，随时在那一页下面「已签发的属主委托」里点「吊销」。</p>
  </Modal>;
}
