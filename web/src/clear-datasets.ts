/** 一次删多个数据集（/bench-datasets/<台> 勾选后）：确认前的检查、一个一个删、最后怎么说。不碰 DOM，单测见 scripts/dataset-lifecycle-page-unit.mjs。
 *  每一个照旧走服务端那两步（预检拿一次性确认票，再带票删），这里只是替人一个一个点，服务端的规矩一条没少。 */
import { asPrecheck, blockerText, dropError } from './dataset-lifecycle-view.ts';

type Reply = { status: number; body: unknown };
/** rows 是页面上看到的行数（读不出来是 null）：真删之前拿它和预检的比，对不上说明刚有人改过 */
export type ClearItem = { name: string; rows: number | null };
export type ClearStep = { name: string; state: 'wait' | 'busy' | 'done' | 'kept' | 'unknown'; text: string };
export const CLEAR_STATE_TEXT: Record<ClearStep['state'], string> = { wait: '还没动', busy: '正在删', done: '删了', kept: '没删', unknown: '没收到应答' };

/** 确认：照着输入个数，免得没看清就点 */
export const countProblem = (count: number, typed: string): string => (typed.trim() === String(count) ? '' : `请输入 ${count} 确认`);

/** 一个一个删。删不了的记下原因，接着删后面的；没收到应答就停，不带着疑问往下删。onStep 每走一步给一份全表 */
export async function clearDatasets(items: readonly ClearItem[], api: { precheck: (name: string) => Promise<Reply>; drop: (name: string, ticket?: string) => Promise<Reply> }, onStep: (steps: ClearStep[]) => void, stopped: () => boolean): Promise<ClearStep[]> {
  const steps: ClearStep[] = items.map((x) => ({ name: x.name, state: 'wait', text: '' }));
  for (const [i, { name, rows }] of items.entries()) {
    if (stopped()) break;
    const set = (state: ClearStep['state'], text = '') => { steps[i] = { name, state, text }; onStep([...steps]); };
    set('busy');
    const p = await api.precheck(name), pre = p.status === 200 ? asPrecheck(p.body) : null;
    if (p.status === 0) { set('kept', '连不上服务端，后面的都没动'); break; }
    if (!pre) {
      set('kept', p.status === 200 ? '预检应答不完整' : dropError(p.status, p.body));
      if (p.status === 401 || p.status === 403) break; // 登录过期、没有权限：后面的也一样，不挨个去碰
      continue;
    }
    if (pre.blockers.length) { set('kept', pre.blockers.map(blockerText).join('；')); continue; }
    if (rows !== null && pre.rows !== rows) { set('kept', `刚有人改过：页面上是 ${rows} 行，现在 ${pre.rows} 行。刷新后再看要不要删`); continue; }
    const r = await api.drop(name, pre.rows > 0 ? pre.ticket ?? undefined : undefined);
    if (r.status === 200) set('done');
    else if (r.status === 0) { set('unknown', '可能已经删了，刷新后核对'); break; }
    else set('kept', dropError(r.status, r.body));
  }
  return steps;
}

/** 办完怎么说。all：全删了，对话框可以关；不然留着让人看原因 */
export function clearSummary(steps: readonly ClearStep[]): { all: boolean; text: string } {
  const n = (s: ClearStep['state']) => steps.filter((x) => x.state === s).length, done = n('done'), kept = n('kept'), unknown = n('unknown'), wait = n('wait');
  if (done === steps.length) return { all: true, text: `删了 ${done} 个，腾出 ${done} 个位置` };
  return { all: false, text: [done ? `删了 ${done} 个` : '一个都没删', kept ? `${kept} 个没删成，原因写在后面` : '', unknown ? `${unknown} 个没收到应答` : '', wait ? `${wait} 个没动` : ''].filter(Boolean).join('，') };
}
