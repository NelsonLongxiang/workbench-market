/** 一件等他的事，画成一张卡：谁、几时；做什么；几行说明；按钮；最下面一行小字。全景的单子和会话窗口最上面用的是同一种 */
import type { ReactNode } from 'react';
import { sessionParams, type Row } from '../sessions-view';
import RelTime from './RelTime';

export const Card = ({ head, when, title, children, acts, foot }: { head: ReactNode; when: ReactNode; title: string; children?: ReactNode; acts: ReactNode; foot?: ReactNode }) => <div className="wm-decision wm-todo-card">
  <div className="wm-decision-head">{head}<span className="wm-talk-at">{when}</span></div>
  <div className="wm-decision-title">{title}</div>
  {children}
  <div className="wm-decision-actions">{acts}</div>
  {foot && <div className="wm-decision-lines">{foot}</div>}
</div>;
export const ago = (at: number) => <RelTime value={new Date(at).toISOString()} />;
export const placeOf = (row: Row): string => `/sessions?${new URLSearchParams(sessionParams(row))}`;
/** 它说的整段这么短，直接摆 */
export const BRIEF = 160;
