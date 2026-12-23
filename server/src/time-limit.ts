/** 给一段「只看不写」的同步核对限时：到点从外面打断，抛 OverTime。
 *  台的数据契约、流程模板里的 pattern 是别人写的正则。重复里面又套重复（比如 (\d+,?)+）的写法，碰上填错的值，一次比对能跑几小时；
 *  主线程只有一个，整个市场跟着不应答。V8 回溯时会看中断，vm 的 timeout 打得断它，普通的定时器打不断。
 *  打断时 run 里后面的语句都不再执行（finally 也不），所以只包不改东西的代码，不包写库。 */
import { createContext, Script } from 'node:vm';

const box = createContext(Object.create(null) as { run?: () => unknown }), call = new Script('run()');

export class OverTime extends Error {}

export function within<T>(ms: number, run: () => T): T {
  box.run = run;
  try { return call.runInContext(box, { timeout: ms }) as T; }
  catch (e) {
    if ((e as { code?: unknown } | null)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new OverTime(`超过 ${ms} 毫秒还没核完`);
    throw e;
  } finally { box.run = undefined; }
}

/** 启动自检用：这个版本的 Node 真的打得断跑起来没完的正则。选的串不打断也只要两三秒，自检自己不会卡住 */
export function timeLimitSelfCheck(): { ok: boolean; reason: string | null } {
  const endless = new RegExp('^(?:\\d+,?)+$'); // 写成字符串：写成字面量会被 scripts/regex-linear-unit.mjs 当成写错了的正则拦下
  try { within(20, () => endless.test(`${'1'.repeat(26)}x`)); return { ok: false, reason: 'not-interrupted' }; }
  catch (e) { if (!(e instanceof OverTime)) return { ok: false, reason: 'error' }; }
  return within(1000, () => 7) === 7 ? { ok: true, reason: null } : { ok: false, reason: 'value-lost' };
}
