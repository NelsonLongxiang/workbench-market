/**
 * 会话窗口最上面的「当前任务」：它自己在回复里写的四行（认法在 server/src/task-lines.ts），一行一件，放不下的点「看全」。
 * 这里不另存一份：要改，就是对它说一句。「改」「就按这个」只把话放进输入框，由人点「发出」；它照着改了，下一条回复里就是新的四行。
 * 收起来只露「下一步」；它建议改成的那一句一直露着，那是在等人回话。
 */
import { useEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import { nextOf } from '../../../server/src/task-lines.ts';
import { clockOf, offerText, plain, taskText, type TaskSaid } from '../sessions-view';

export default function TaskLines({ task, folded, onFold, onPut }: {
  task: TaskSaid; folded: boolean; onFold: (folded: boolean) => void;
  /** 把一句话放进输入框；只能看的会话没有 */
  onPut?: (words: string) => void;
}) {
  const rows = useRef<HTMLDivElement>(null);
  /** cut：有放不下的；full：点了看全 */
  const [cut, setCut] = useState(false), [full, setFull] = useState(false);
  useEffect(() => {
    const box = rows.current;
    if (!box || full) return undefined;
    // 一挂上就先报一次，以后窗口宽窄变了再报
    const watch = new ResizeObserver(() => setCut([...box.querySelectorAll(':scope > div > span')].some((e) => e.scrollWidth > e.clientWidth)));
    watch.observe(box);
    return () => watch.disconnect();
  }, [task, folded, full]);
  const wrote = task.at && <small className="wm-ss-quiet" data-testid="session-task-at">{clockOf(task.at)} 写的</small>;
  const line = ([name, words]: readonly [string, string], after?: React.ReactNode, className?: string) =>
    <div key={name} className={className}><b>{name}</b><span title={full ? undefined : plain(words)}>{plain(words)}</span>{after}</div>;
  return <section className={full && !folded ? 'wm-ss-task full' : 'wm-ss-task'} aria-label="当前任务" data-testid="session-task">
    {!folded && <header><b>当前任务</b>{wrote}<div className="wm-ss-acts">
      {(cut || full) && <Button size="small" type="link" onClick={() => setFull(!full)} data-testid="session-task-full">{full ? '收短' : '看全'}</Button>}
      {onPut && <Button size="small" onClick={() => onPut(taskText(task))} data-testid="session-task-edit">改</Button>}
      <Button size="small" onClick={() => onFold(true)} data-testid="session-task-fold">收起</Button>
    </div></header>}
    <div ref={rows}>
      {folded ? line(nextOf(task), <>{wrote}<Button size="small" type="link" onClick={() => { setFull(true); onFold(false); }} data-testid="session-task-open">展开</Button></>) : task.parts.map((part) => line(part))}
      {task.offer && line(['建议改成', task.offer], onPut && <Button size="small" onClick={() => onPut(offerText(task.offer!))} data-testid="session-task-offer">就按这个</Button>, 'offer')}
    </div>
  </section>;
}
