/**
 * 官方「换模型」组件（ui-model-selection）要的三样：有哪些能换（modelCatalog）、换成哪一个（selectModel）、现在用的是哪个（投影 modelSelection）。
 * 菜单怎么画、点一下转圈、换好了收起来，都由它自己管。它开一个窗口问一次目录，以后自己记着；目录旧了，由这里说一声（llm/models-updated），它再来拿。
 */
import { afterText, catalogOf, changedText, heardIn, keptEffort, nextOf, type Changed, type ModelPick, type Models, type Uses } from '../../session-model.ts';
import type { SessionResult } from '../../seat-session.ts';
import type { Waits } from '../conversation-datasource.ts';
import { store, type Observable, type SeatResult } from './sessions.ts';

/** 一个会话的「看有哪些、换成哪一个」。far：开在别的电脑自己的窗口里 */
export interface ModelAccess {
  readonly read: (signal: AbortSignal) => Promise<SessionResult<Models>>;
  readonly change: (to: ModelPick, signal: AbortSignal, waits?: Waits) => Promise<SessionResult<Changed>>;
  readonly far?: boolean;
}

/** 组件把代号和话连起来写成一句：代号也用人看得懂的 */
const no = (code: string, message: string) => ({ ok: false as const, error: { code, message } });

/** note：在输入框上面写一句，留到下一次发；asking：头一次从这个浏览器去动那个窗口，等他在那台电脑上点「允许」；shown：现在用哪个有了新的说法：问来的、换完的、窗口又读到的；那台没说的不带 */
export function createModels({ read, change, far = false }: ModelAccess, note: (words: string) => void, asking: () => Waits | undefined = () => undefined, shown: (now?: Uses) => void = () => {}) {
  const abort = new AbortController(), listening = new Set<() => void>();
  const face = store<ReturnType<typeof nextOf> | undefined>(undefined);
  /** 菜单里写在两行选择下面的那一句 */
  const after = store(afterText(far));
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
  const hold = (now: Models) => { known = now; face.set(nextOf(now.current)); after.set(afterText(far, now.touches)); if (now.current) shown(now.current); return { ok: true as const, value: catalogOf(now, far) }; };

  return {
    face: face as Observable<unknown>,
    after: after as Observable<string>,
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
      async selectModel({ provider, model, reasoningEffort }: { provider: string; model: string; reasoningEffort?: string }): Promise<SeatResult<undefined>> {
        // 组件只在点思考等级的时候带这一样
        const effort = reasoningEffort ?? (known && keptEffort(known, { provider, model }));
        busy = true;
        const made = await change({ provider, model, ...(effort ? { effort } : {}) }, abort.signal, far ? asking() : undefined);
        busy = false;
        if (!made.ok) {
          note(made.text);
          // 清单旧了、委托收回了、没收到答复的：再问一次，写着的和能换的都照现在的
          again();
          // 说不准的也收起菜单，不让组件弹「操作失败」：换没换，输入框上面那一句写着
          return made.unsure ? { ok: true, value: undefined } : no('没有换', '原因写在输入框上面。');
        }
        changedAt = Date.now(); turn++; asked = '';
        const { current } = made.data, was = made.data.was ?? known?.current;
        hold({ models: [], ...known, current });
        note(changedText({ ...made.data, was }, known!.models, far));
        mine = true;
        again();
        return { ok: true, value: undefined };
      },
    },
    on(name: string, run: () => void): () => void {
      if (name === 'llm/models-updated') listening.add(run);
      return () => { listening.delete(run); };
    },
    /** 窗口又读了一页，那时它在用哪个；at：几时去读的。在它自己那边换过的，这里跟着改；在这里换之前就去读的，写的是换之前的，不算数 */
    hear({ model, effort }: { model?: string; effort?: string }, at: number): void {
      if (busy || at <= changedAt) return;
      if (!model) return shown();
      const said: Uses = { model, ...(effort ? { effort } : {}) }, key = JSON.stringify(said);
      shown(said);
      // 目录还没拿到的，拿来的就是这时候的，不用为同一句再问。窗口里写的是全的编号（刚换完的那一小段是名字），和清单上的对不上，每换一次问一遍
      if (!known) { asked = key; return; }
      const { current } = known;
      // 没写哪一档的，是它还没说，不是换了
      if (current && (current.model === model || current.name === model) && (!effort || current.effort === effort)) { asked = ''; return; }
      const to = heardIn(known, said);
      if (to) { hold({ ...known, current: to }); mine = true; again(); } else if (asked !== key) { asked = key; again(); }
    },
    /** 那台刚开通，菜单重新露出来：盖着的时候没读到的、放久了的都不算，重新问一遍 */
    renew(): void { mine = false; again(); },
    dispose(): void { abort.abort(); listening.clear(); },
  };
}
