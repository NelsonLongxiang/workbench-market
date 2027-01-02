/** 「会话」页清单上的一行，写什么在 web/src/session-line.ts 算好。写着的没变就不重画：清单几秒重读一遍，几十行一起重画，页面要顿一下。 */
import { memo } from 'react';
import { Button } from 'antd';
import dayjs from 'dayjs';
import type { Line } from '../session-line';
import SessionOrigin from './SessionOrigin';
import Sign, { Count } from './Sign';

/** id：哪个会话；when：多久以前动的，跟着钟变；onPick 的 put：只放进输入框，由他点「发出」 */
type Props = Line & { id: string; picked: boolean; when?: string; onPick: (id: string, put?: 'offer' | 'change') => void };
export default memo(function SessionLine({ id, picked, when, onPick, name, harness, where, place, folder, watched, speaker, at, part, sign, tone, quiet, state, words, rest, count, ask, before, answered, about, said, offers, full, skips }: Props) {
  return <li className="wm-state wm-state-card" data-tone={tone} data-quiet={quiet} data-part={part} data-state={state} data-full={full}>
    <button type="button" className="wm-ss-row" aria-current={picked} data-testid="session-row" onClick={() => onPick(id)}>
      <SessionOrigin row={{ harness, where, place, folder }} skips={skips} words={words} heading={<span className="wm-ss-name"><b title={name}>{name}</b>{watched && <span className="wm-ss-watch-tag" data-testid="session-row-watch">盯着</span>}{speaker && <span className="wm-ss-watch-tag" title={`${speaker}可以对他说话`} data-testid="session-row-lets"><span className="wm-ss-lets-name">{speaker}</span></span>}<Sign text={sign} tone={tone} quiet={quiet} state={state} />
        {at && <time className="wm-num" title={dayjs(at).format('YYYY-MM-DD HH:mm:ss')}>{when}</time>}</span>}>{rest}</SessionOrigin>
      {ask !== undefined ? <span className="wm-ss-ask"><Count text={count} />{ask}{before && <i>{before}</i>}</span>
        : answered !== undefined ? <span className="wm-ss-said" data-testid="session-row-answered"><b>{answered}</b><i>问的是：{about}</i></span>
        : said !== undefined && <span className="wm-ss-said">{said}</span>}
    </button>
    {offers && <div className="wm-ss-do" data-testid="session-row-do">
      <Button size="small" onClick={() => onPick(id, 'offer')}>就按这个</Button>
      <Button size="small" onClick={() => onPick(id, 'change')}>改</Button>
    </div>}
  </li>;
});
