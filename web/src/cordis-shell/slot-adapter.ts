/**
 * #1108 第二步 S2 · 方案 A 适配层：以 DSH ui-slots 的 `SlotCore` 为底座，
 * 让自研 `shell-registry` 的插槽读写语义落到它上面（属主 16:10Z 裁 A）。
 *
 * 底座：已 vendored 的 `@deepseek-ai/dsh-client-ui-slots@0.2.2-rc.5`，其 `SlotCore` 是**纯运行核**
 *（无 cordis 依赖，`new SlotCore()` 即可用）。
 *
 * 为什么需要一层（而不是直接换接口）：DSH 与自研在三个语义上不同，原样换会让 E3 语义漂移：
 * - 目标槽：DSH 只认「已声明」的槽（register 第一句查 spec，未声明抛 `not declared`），且**没有公开的
 *   declareSlot**——槽只能由父 entry 的 `children` 表声明。自研接受任意非空 slotId。
 * - 重复：DSH `list` 槽同 `id` 同 `priority`（默认 0）才抛；自研同 slotId+id 一律抛 duplicate。
 * - 读面：DSH `single` 槽只渲染最低 priority 一条；自研返回全部、消费者自己挑。
 *
 * 适配层做的三件事：
 * 1. 维护一份**槽声明注册表**（与 SlotCore 的 records 平行），`declareSlot` 惰性为任意 slotId 补一条
 *    `{ kind: 'list', scope: 'root' }` 声明——用 list kind，因为自研的用法是「并列多条、全量读回」
 *    （wm.layout 挂 wm.layout.shell 与 wm.layout.frameless-use 两条），误用 DSH 默认 single 会静默只剩一条。
 * 2. `registerSlot(slotId, item)` → `core.register({ name: slotId, id: item.id, order: item.order ?? 0 }, component)`，
 *    固定 `priority` 缺省 0，于是「同 id 同 priority 即抛」与自研「同 slotId+id 一律抛 duplicate」等价。
 * 3. `getSlots(slotId)` → `core.entriesOfSlot(slotId)` 映射回 `{ id, slotId, order, payload }`。
 *    list 槽里 id 不同即不同格、各自胜出，故全量可读回；顺序按 `(priority, order)` 保插入序（entriesOfSlot
 *    注释「winners keep ledger sequence」），与自研 `(order, seq)` 一致。未声明槽返回冻结空数组。
 */

import { SlotCore } from '@deepseek-ai/dsh-client-ui-slots';
import type { ShellDispose, ShellSlotContribution } from './shell-registry.ts';

/** 自研贡献载荷包一层，标出它来自自研适配层（渲染层据 source 区分 DSH 原生贡献）。 */
export type SelfSlotPayload<T = unknown> = { readonly source: 'self-slot'; readonly payload: T };

/**
 * 造一个「以 SlotCore 为底座」的插槽适配器，接口对齐自研 ShellHost 的 registerSlot/getSlots。
 * 宿主持有它，对外暴露的仍是原 ShellHost 签名——消费者与 E3 测试零改动。
 */
export function createSlotAdapter(core: SlotCore): {
  registerSlot: <T>(slotId: string, item: { id: string; order?: number; payload: T }) => ShellDispose;
  getSlots: <T = unknown>(slotId: string) => readonly ShellSlotContribution<T>[];
} {
  // 与 SlotCore 的 records 平行的声明注册表：记本适配层声明过哪些 slotId（幂等）。
  const declaredByAdapter = new Set<string>();

  // SlotCore 没有公开 declareSlot；槽只能经 entry 的 children 声明。这里用它的 registerFactory
  // 机制：为未声明的 slotId 注册一个占位的「声明工厂」，其 children 表声明该槽为 list kind。
  const declareSlot = (slotId: string): void => {
    if (declaredByAdapter.has(slotId)) return;
    // SlotCore 的泛型在本仓 SlotMap 空表下把 name 收窄成 never；该核本就是类型擦除的运行件，
    // 这里以完全擦除的方式调用（与 ui-renderer 的 plain-JS 消费一致）。
    (core.registerFactory as unknown as (o: unknown, c: unknown) => void)(
      { name: `self-slot-declare:${slotId}`, scope: 'root', children: { [slotId]: { kind: 'list', scope: 'root' } } },
      () => null,
    );
    declaredByAdapter.add(slotId);
  };

  const EMPTY: readonly ShellSlotContribution<never>[] = Object.freeze([]);

  // #1469 评审（React #185）：useShellSlots 走 useSyncExternalStore(subscribe, get)，get 每次渲染都会调本函数。
  // SlotCore.entriesOfSlot 对 list 槽每次返回**新数组**，若这里的投影也每次是新数组引用，
  // React 的 Object.is 快照比较永远判「变了」→ 无限重渲染、整页白屏（SOP 列表页 CI 用例即此）。
  // 这里按槽缓存上次投影：仅当 entries 逐项仍是同一批 entry 对象（id/order 同、component 引用同）时
  // 返回上次的冻结数组；register/dispose 改变了 entries 自然失配，重算。
  const outCache = new Map<string, { entries: readonly unknown[]; out: readonly ShellSlotContribution<unknown>[] }>();
  const sameEntries = (a: readonly unknown[], b: readonly unknown[]): boolean =>
    a.length === b.length && a.every((one, i) => one === b[i]);

  const registerSlot = <T>(slotId: string, item: { id: string; order?: number; payload: T }): ShellDispose => {
    const cleanSlot = typeof slotId === 'string' ? slotId.trim() : '';
    const cleanId = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!cleanSlot) throw new Error('slot-adapter: slotId is required');
    if (!cleanId) throw new Error('slot-adapter: slot item id is required');
    declareSlot(cleanSlot);
    // 固定 priority 缺省 0：DSH list「同 id 同 priority 抛」与自研「同 slotId+id 抛 duplicate」等价。
    return core.register(
      { name: cleanSlot, id: cleanId, order: typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : 0 } as never,
      { source: 'self-slot' as const, payload: item.payload } as never,
    ) as ShellDispose;
  };

  const getSlots = <T = unknown>(slotId: string): readonly ShellSlotContribution<T>[] => {
    const entries = core.entriesOfSlot(slotId);
    if (entries.length === 0) { outCache.delete(slotId); return EMPTY as readonly ShellSlotContribution<T>[]; }
    const hit = outCache.get(slotId);
    if (hit !== undefined && sameEntries(hit.entries, entries as readonly unknown[])) return hit.out as readonly ShellSlotContribution<T>[];
    const out: ShellSlotContribution<T>[] = [];
    for (const entry of entries) {
      const wrapped = entry.component as SelfSlotPayload<T> | undefined;
      out.push(Object.freeze({
        id: entry.options.id ?? '',
        slotId,
        order: entry.options.order ?? 0,
        payload: wrapped && wrapped.source === 'self-slot' ? wrapped.payload : (entry.component as T),
      }));
    }
    const frozen = Object.freeze(out) as readonly ShellSlotContribution<unknown>[];
    outCache.set(slotId, { entries: [...entries] as unknown[], out: frozen });
    return frozen as readonly ShellSlotContribution<T>[];
  };

  return { registerSlot, getSlots };
}
