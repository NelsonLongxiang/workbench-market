/** 「某某可以对他说话」的开关：button 摆在窗口标题栏的按钮里；line 写在标题栏下面，只有两种：要他去那台电脑上点「允许」，这边关了、那台还没跟着关 */
import type { ReactNode } from 'react';
import { App, Button } from 'antd';
import { letsOf, setLets } from '../session-lets';
import type { Row } from '../sessions-view';
import { Doing, useByHand } from './ByHand';

/** onSet：清单上这一行该写成什么；没收到答复的照原样给，也要再读一遍 */
export function useLetsSwitch(row: Row, onSet: (lets: Row['lets']) => void): { button?: ReactNode; line?: ReactNode } {
  const { message } = App.useApp(), by = useByHand(), lets = letsOf(row);
  if (!lets) return {};
  const { name, on, half, no } = lets, him = <span className="wm-ss-wide">对他</span>, who = <span className="wm-ss-lets-name">{name}</span>;
  const press = () => {
    if (!on && no) return void message.info(`现在开不了：${no}`, 6);
    void by.run('lets', async (hand, signal, waits) => {
      const r = await setLets(row.node, row.id, name, !on, hand, signal, waits);
      if (signal.aborted) return undefined;
      onSet(r.ok ? r.data.lets : row.lets);
      void (r.ok && !r.data.left ? message.success(r.data.text, 6) : message.warning(r.ok ? r.data.text : r.text, 8));
      return undefined;
    });
  };
  return {
    button: <Button size="small" type={on ? 'primary' : 'default'} loading={by.busy} aria-pressed={on} onClick={press} data-testid="session-lets"
      title={on ? '点一下就关，它排着没进去的一起撤下' : `打开以后，${name}说的话写着是它说的；要你点「允许」的框，照旧只认你`}>{on ? <>{who}可以{him}说话</> : <>让{who}{him}说话</>}</Button>,
    line: by.now?.code != null ? <div className="wm-ss-watch-line"><Doing by={by} at="lets">{null}</Doing></div>
      : half && !by.busy ? <div className="wm-ss-watch-line" data-testid="session-lets-half">这边关上了，{name}说不进去了。那台还没跟着关，这里过一会儿自己再去关一次。</div> : undefined,
  };
}
