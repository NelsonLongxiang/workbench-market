/**
 * #1108 第二步 S1：两套插槽的判定与桥接（只做桥，不改任何页面行为）。
 *
 * 现状（main@22872346）：
 * - 自研 `shell-registry.ts` 的插槽是「数据贡献」模型：`registerSlot(slotId, { id, order, payload })`，
 *   按 `(order, seq)` 稳定排序，重复 id 抛错，撤销靠 token（只少自己那一条）。E3 十一组都建在它上面。
 * - DSH 的 `ui-slots` 是「React 组件注册」模型：`SlotRegistry.register({ name }, Component)`，另有 `installScope`。
 *   两者签名不同，不能直接对接——本文件就是那层适配。
 *
 * 选型（issue #1108 第二步的技术前提，见 docs/cordis-client-shell-step2.md）：
 * 本片只提供**并存 + 桥接**所需的最小件，不预设长期选型；长期选型（以 DSH ui-slots 为底座 vs 双份并存）
 * 由属主定（#1108 回帖第四节）。桥接让两种贡献在**同一渲染顺序**下共存且各自可撤销。
 */

import type { ShellDispose, ShellHost, ShellSlotContribution } from './shell-registry.ts';

/** 桥接贡献的 id 前缀：避免与自研插槽里已有的 id 撞车（撞车会抛 duplicate）。 */
export const BRIDGED_SLOT_PREFIX = 'dsh:';

/** DSH `ui-slots` 贡献形状的最小子集（只取桥接要用的字段）。 */
export interface DshSlotEntry {
  /** DSH 侧的插槽名，如 `root`、`session`。 */
  readonly name: string;
  /** DSH 侧给的排序权重（可选）。 */
  readonly order?: number;
  /** 已装载的 React 组件（或任意可渲染载荷），桥接只搬运、不解释。 */
  readonly component: unknown;
}

/** 桥接后的插槽 id 规则：DSH 名 → 自研插槽 id。同名多贡献靠 `#序号` 区分。 */
export function bridgedSlotId(name: string): string {
  return BRIDGED_SLOT_PREFIX + name.trim();
}

export function bridgedContributionId(name: string, index: number): string {
  return BRIDGED_SLOT_PREFIX + name.trim() + '#' + index;
}

/**
 * 把一组 DSH 贡献登记进自研插槽。返回的撤销函数只撤本批登记的那些，
 * 且**重复调用幂等**（与 `registerExtensionRoutes` 的既有语义一致）。
 */
export function registerDshSlots(host: Pick<ShellHost, 'registerSlot'> & Partial<Pick<ShellHost, 'getSlots'>>, entries: readonly DshSlotEntry[]): ShellDispose {
  const disposers: ShellDispose[] = [];
  let released = false;
  const byName = new Map<string, number>();
  // 编号要接着宿主里**已有的**贡献往下走，否则第二批复用 #1 会与第一批撞 duplicate（S1 单测抓到过）
  const seedFrom = (name: string): number => {
    const existing = typeof host.getSlots === 'function' ? host.getSlots(bridgedSlotId(name)).length : 0;
    return existing;
  };
  for (const entry of entries) {
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    // 名字为空的贡献不登记也不报错：DSH 模块可能给出未命名项，首屏不能因此起不来
    if (!name) continue;
    const index = (byName.get(name) ?? seedFrom(name)) + 1;
    byName.set(name, index);
    disposers.push(host.registerSlot(bridgedSlotId(name), {
      id: bridgedContributionId(name, index),
      order: typeof entry.order === 'number' && Number.isFinite(entry.order) ? entry.order : 0,
      payload: Object.freeze({ source: 'dsh-slot' as const, name, component: entry.component }),
    }));
  }
  return () => {
    if (released) return;
    released = true;
    // 逆序撤，与 registerExtensionRoutes 一致
    for (const dispose of [...disposers].reverse()) dispose();
  };
}

/** 读回桥接进自研插槽的贡献（按 `(order, seq)` 已由 shell-registry 排好）。 */
export function readBridgedSlots<T = unknown>(host: Pick<ShellHost, 'getSlots'>, name: string): readonly ShellSlotContribution<T>[] {
  return host.getSlots<T>(bridgedSlotId(name));
}

