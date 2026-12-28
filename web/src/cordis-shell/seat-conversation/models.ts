/**
 * 官方「换模型」组件（ui-model-selection）要的三样：有哪些能换（modelCatalog）、换成哪一个（selectModel）、现在用的是哪个（投影 modelSelection）。
 * 菜单怎么画、点一下转圈、换好了收起来，都由它自己管。它开一个窗口问一次目录，以后自己记着；目录旧了，由这里说一声（llm/models-updated），它再来拿。
 */
import { catalogOf, heardIn, nextOf, usesText, type ModelPick, type Models, type Uses } from '../../session-model.ts';
import type { SessionResult } from '../../seat-session.ts';
import { store, type Observable, type SeatResult } from './sessions.ts';

/** 一个会话的「看有哪些、换成哪一个」。只有能在这里换的会话才给 */
export interface ModelAccess {
  readonly read: (signal: AbortSignal) => Promise<SessionResult<Models>>;
  readonly change: (to: ModelPick, signal: AbortSignal) => Promise<SessionResult<Uses>>;
}

/** 组件把代号和话连起来写成一句：代号也用人看得懂的 */
const no = (code: string, message: string) => ({ ok: false as const, error: { code, message } });
/** 换了以后要让他知道的两件：几时起算、还改了什么 */
export const AFTER = '从它下一次请求起生效，这台以后新开的会话也用它';

/** note：在输入框上面写一句，留到下一次发 */
export function createModels({ read, change }: ModelAccess, note: (words: string) => void) {
  const abort = new AbortController(), listening = new Set<() => void>();
  const face = store<ReturnType<typeof nextOf> | undefined>(undefined);
  let known: Models | undefined;
  /** 目录就用手上的，不去问：刚在这里换过 */
  let mine = false;
  /** 第几次去问的。问的工夫里又换过、又问过一遍，先问的那份就不算了 */
  let turn = 0;
  /** 正在换；换成了的，是几时的事（这个浏览器的钟） */
  let busy = false, changedAt = 0;
  /** 为它重新问过一次的那个：问了还对不上，不一直问 */
  let asked = '';
  const again = () => { for (const on of [...listening]) on(); };
  const hold = (now: Models) => { known = now; face.set(nextOf(now.current)); return { ok: true as const, value: catalogOf(now) }; };

  return {
    face: face as Observable<unknown>,
    remote: {
      async modelCatalog() {
        const held = mine ? known : undefined;
        mine = false;
        if (held) return hold(held);
        const asking = ++turn, r = await read(abort.signal);
        if (asking !== turn && known) return hold(known);
        if (!r.ok) return no('没读到', r.text);
        const { models, missed } = r.data;
        return models.length || !missed?.length ? hold(r.data) : no('没读到', `${missed.join('、')} 没应答。`);
      },
      async selectModel({ provider, model, reasoningEffort: effort }: { provider: string; model: string; reasoningEffort?: string }): Promise<SeatResult<undefined>> {
        busy = true;
        const made = await change({ provider, model, ...(effort ? { effort } : {}) }, abort.signal);
        busy = false;
        if (!made.ok) {
          note(`模型没有换：${made.text}`);
          // 清单旧了、委托收回了、没收到答复的：再问一次，写着的和能换的都照现在的
          again();
          return no('没有换', '原因写在输入框上面。');
        }
        changedAt = Date.now(); turn++;
        hold({ models: known?.models ?? [], current: made.data });
        note(`换好了，现在用 ${usesText(made.data, known!.models)}。${AFTER}。`);
        mine = true;
        again();
        return { ok: true, value: undefined };
      },
    },
    on(name: string, run: () => void): () => void {
      if (name === 'llm/models-updated') listening.add(run);
      return () => { listening.delete(run); };
    },
    /** 窗口又读了一页，那时它在用哪个；at：几时去读的。在它自己那边换过的，这里跟着改 */
    hear({ model, effort }: { model?: string; effort?: string }, at: number): void {
      if (!known || !model || busy || at <= changedAt) return;
      const said: Uses = { model, ...(effort ? { effort } : {}) }, { current } = known, key = JSON.stringify(said);
      if (current?.model === model && current.effort === said.effort) { asked = ''; return; }
      const to = heardIn(known, said);
      if (to) { hold({ ...known, current: to }); mine = true; again(); } else if (asked !== key) { asked = key; again(); }
    },
    /** 那台刚开通，菜单重新露出来：盖着的时候没读到的、放久了的都不算，重新问一遍 */
    renew(): void { mine = false; again(); },
    dispose(): void { abort.abort(); listening.clear(); },
  };
}
