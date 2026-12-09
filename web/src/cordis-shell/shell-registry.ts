/**
 * #1108 第一步（docs/cordis-client-shell-step1.md §1 / §4 E3 前置薄壳适配层）：
 * 零新增运行时依赖的可撤销外壳贡献注册表（路由 / 插槽 / 非持久化纯呈现 store / 身份世代屏障），
 * 对齐 Cordis 插件 `ctx.effect` 释放语义与 #1273 兼容启用前门，待 E1 依赖准入裁定后可直接桥接真实 Cordis 上下文。
 *
 * 边界与不变式：
 * - 零 React / DOM / localStorage / sessionStorage / 市场 API 依赖，可在 Node 单测直接加载；
 * - `/apps/` 沙箱台页与 `/api/` 服务端路径永不进入客户端路由贡献；
 * - 任意重复注册、越界路径或挂载中途抛错均原子回滚（不留半成品路由、插槽或孤儿监听）；
 * - `dispose()` 幂等，StrictMode 重挂（mount → unmount → mount）零泄漏；
 * - 身份世代切换（`setGeneration`）立即重置所有已登记的非持久化呈现 store 并使旧世代令牌失效。
 */
import {
  BUILT_IN_ROUTE_MANIFEST,
  validateRouteManifest,
  type BuiltInRouteContribution,
  type ShellRouteLayout,
} from './route-manifest.ts';
import type { CandidateShellActivationGate, ClientCordisCheckReport } from './compatibility.ts';

export type ShellDispose = () => void;
export type ShellRouteSource = 'built-in' | 'extension';

export interface ShellRouteContribution {
  readonly id: string;
  readonly path: string;
  readonly layout: ShellRouteLayout;
  readonly source: ShellRouteSource;
  readonly devOnly?: true;
  readonly fallback?: true;
}

export interface ShellSlotContribution<T = unknown> {
  readonly id: string;
  readonly slotId: string;
  readonly order: number;
  readonly payload: T;
}

export interface ShellExtensionRouteLike {
  readonly extensionName: string;
  readonly path: string;
}

export interface ShellPresentationStore<T> {
  readonly getSnapshot: () => T;
  readonly setState: (next: T | ((prev: T) => T)) => void;
  readonly subscribe: (listener: () => void) => ShellDispose;
  readonly reset: () => void;
  readonly listenerCount: () => number;
}

export interface ShellHost {
  readonly registerRoute: (entry: ShellRouteContribution) => ShellDispose;
  readonly registerBuiltInRoutes: (manifest?: readonly BuiltInRouteContribution[]) => ShellDispose;
  readonly registerExtensionRoutes: (extensions: readonly ShellExtensionRouteLike[]) => ShellDispose;
  readonly getRoutes: () => readonly ShellRouteContribution[];
  readonly registerSlot: <T>(slotId: string, item: { id: string; order?: number; payload: T }) => ShellDispose;
  readonly getSlots: <T = unknown>(slotId: string) => readonly ShellSlotContribution<T>[];
  readonly registerStore: <T>(id: string, store: ShellPresentationStore<T>) => ShellDispose;
  readonly generation: () => number;
  readonly setGeneration: (nextGen: number) => void;
  readonly isGenerationCurrent: (gen: number) => boolean;
  readonly mountWithGate: (
    gate: CandidateShellActivationGate,
    registerAll: (host: ShellHost) => readonly ShellDispose[] | ShellDispose | void,
  ) => { readonly activated: boolean; readonly report: ClientCordisCheckReport; readonly dispose: ShellDispose };
  readonly subscribe: (listener: () => void) => ShellDispose;
  readonly listenerCount: () => number;
  readonly dispose: () => void;
}

const VALID_LAYOUTS = new Set<string>(['shell', 'frameless-use']);
const FORBIDDEN_PREFIXES = ['/apps', '/api'];
const EMPTY_SLOTS: readonly ShellSlotContribution<never>[] = Object.freeze([]);

function normalizeRoutePath(raw: string): string {
  const path = raw.trim();
  if (path === '*') return '*';
  return path.startsWith('/') ? path : `/${path}`;
}

/** 一条扩展路由在宿主里的 ID。宿主登记和渲染侧「这条归不归宿主」用同一个算法。 */
export function extensionRouteId(extensionName: string, path: string): string {
  const raw = path.trim();
  return `ext:${extensionName.trim()}:${raw ? normalizeRoutePath(raw) : ''}`;
}

function firstSegmentOf(path: string): string {
  if (path === '*') return '*';
  const seg = path.slice(1).split(/[/?#]/)[0]?.toLowerCase() ?? '';
  return `/${seg}`;
}

function assertValidRouteContribution(entry: ShellRouteContribution): void {
  const id = typeof entry?.id === 'string' ? entry.id.trim() : '';
  if (!id) throw new Error('shell-registry: route id is required');
  const path = typeof entry?.path === 'string' ? entry.path : '';
  if (!path || (path !== '*' && (!path.startsWith('/') || /[\s\\\u0000-\u001f]/.test(path)))) {
    throw new Error(`shell-registry: invalid route path: ${String(entry?.path ?? '')}`);
  }
  const firstSeg = firstSegmentOf(path);
  if (FORBIDDEN_PREFIXES.includes(firstSeg)) {
    throw new Error(`shell-registry: forbidden client route prefix (${firstSeg}): ${path}`);
  }
  if (!VALID_LAYOUTS.has(entry.layout)) {
    throw new Error(`shell-registry: invalid layout ${String(entry.layout)} for ${path}`);
  }
  if (path.startsWith('/use/') && entry.layout !== 'frameless-use') {
    throw new Error(`shell-registry: /use/ route must use frameless-use layout: ${path}`);
  }
  if (!path.startsWith('/use/') && entry.layout === 'frameless-use') {
    throw new Error(`shell-registry: non-/use/ route cannot use frameless-use layout: ${path}`);
  }
}

/** 创建非持久化纯呈现 store（严禁写入 localStorage / sessionStorage；支持按身份世代重置）。 */
export function createPresentationStore<T>(initialValue: T): ShellPresentationStore<T> {
  let state: T = initialValue;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    getSnapshot: () => state,
    setState(next) {
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(state) : next;
      if (Object.is(resolved, state)) return;
      state = resolved;
      emit();
    },
    subscribe(listener) {
      listeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
      };
    },
    reset() {
      if (Object.is(state, initialValue)) return;
      state = initialValue;
      emit();
    },
    listenerCount: () => listeners.size,
  };
}

function disposeAll(disposers: readonly ShellDispose[]): void {
  for (let i = disposers.length - 1; i >= 0; i--) {
    try { disposers[i](); } catch { /* 逐条释放不吞后续清理 */ }
  }
}

/** 创建单个浏览器侧外壳宿主注册表（路由、插槽、非持久化 store 与身份世代屏障）。 */
export function createShellHost(initialGeneration = 0): ShellHost {
  let currentGeneration = initialGeneration;
  let seq = 0;

  interface RouteRecord {
    readonly token: symbol;
    readonly entry: ShellRouteContribution;
  }
  interface SlotRecord {
    readonly token: symbol;
    readonly seq: number;
    readonly item: ShellSlotContribution<unknown>;
  }

  const routes: RouteRecord[] = [];
  let cachedRoutes: readonly ShellRouteContribution[] = Object.freeze([]);

  const slotsById = new Map<string, SlotRecord[]>();
  const cachedSlots = new Map<string, readonly ShellSlotContribution<unknown>[]>();

  const stores = new Map<string, { token: symbol; store: ShellPresentationStore<unknown> }>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const rebuildRoutes = () => {
    cachedRoutes = Object.freeze(routes.map((r) => r.entry));
    notify();
  };

  const rebuildSlot = (slotId: string) => {
    const list = slotsById.get(slotId);
    if (!list || list.length === 0) {
      slotsById.delete(slotId);
      cachedSlots.delete(slotId);
    } else {
      const sorted = [...list]
        .sort((a, b) => (a.item.order - b.item.order) || (a.seq - b.seq))
        .map((r) => r.item);
      cachedSlots.set(slotId, Object.freeze(sorted));
    }
    notify();
  };

  const registerRoute = (rawEntry: ShellRouteContribution): ShellDispose => {
    const entry: ShellRouteContribution = Object.freeze({
      id: rawEntry.id.trim(),
      path: rawEntry.path,
      layout: rawEntry.layout,
      source: rawEntry.source,
      ...(rawEntry.devOnly ? { devOnly: true as const } : {}),
      ...(rawEntry.fallback ? { fallback: true as const } : {}),
    });
    assertValidRouteContribution(entry);
    if (routes.some((r) => r.entry.id === entry.id)) {
      throw new Error(`shell-registry: duplicate route id: ${entry.id}`);
    }
    // 同路径只在内置页之间算错。扩展和内置页同名、扩展之间同名都允许进宿主，谁生效由渲染时的先后顺序决定（route-plan.ts）
    if (entry.source === 'built-in' && routes.some((r) => r.entry.source === 'built-in' && r.entry.path === entry.path)) {
      throw new Error(`shell-registry: duplicate route path: ${entry.path}`);
    }
    const token = Symbol(entry.id);
    routes.push({ token, entry });
    rebuildRoutes();
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const idx = routes.findIndex((r) => r.token === token);
      if (idx >= 0) {
        routes.splice(idx, 1);
        rebuildRoutes();
      }
    };
  };

  const registerBuiltInRoutes = (manifest: readonly BuiltInRouteContribution[] = BUILT_IN_ROUTE_MANIFEST): ShellDispose => {
    const check = validateRouteManifest(manifest);
    if (!check.ok) {
      throw new Error(`shell-registry: invalid built-in route manifest: ${JSON.stringify(check)}`);
    }
    const disposers: ShellDispose[] = [];
    try {
      for (const item of manifest) {
        disposers.push(registerRoute({
          id: item.pluginId,
          path: item.path,
          layout: item.layout,
          source: 'built-in',
          ...(item.devOnly ? { devOnly: true as const } : {}),
          ...(item.fallback ? { fallback: true as const } : {}),
        }));
      }
    } catch (err) {
      disposeAll(disposers);
      throw err;
    }
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      disposeAll(disposers);
    };
  };

  const registerExtensionRoutes = (extensions: readonly ShellExtensionRouteLike[]): ShellDispose => {
    const disposers: ShellDispose[] = [];
    try {
      for (const ext of extensions) {
        const name = typeof ext?.extensionName === 'string' ? ext.extensionName.trim() : '';
        if (!name) throw new Error('shell-registry: extensionName is required');
        const rawPath = typeof ext?.path === 'string' ? ext.path.trim() : '';
        if (!rawPath) throw new Error(`shell-registry: extension ${name} route path is required`);
        const normalized = normalizeRoutePath(rawPath);
        // lifecycle 特例由内置页 wm.page.lifecycle 承载（与 App.tsx / #1170 同口径）
        if (normalized.replace(/^\/+|\/+$/g, '') === 'lifecycle') continue;
        disposers.push(registerRoute({
          id: extensionRouteId(name, normalized),
          path: normalized,
          layout: normalized.startsWith('/use/') ? 'frameless-use' : 'shell',
          source: 'extension',
        }));
      }
    } catch (err) {
      disposeAll(disposers);
      throw err;
    }
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      disposeAll(disposers);
    };
  };

  const registerSlot = <T>(slotId: string, item: { id: string; order?: number; payload: T }): ShellDispose => {
    const cleanSlot = typeof slotId === 'string' ? slotId.trim() : '';
    const cleanId = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!cleanSlot) throw new Error('shell-registry: slotId is required');
    if (!cleanId) throw new Error('shell-registry: slot item id is required');
    const order = item.order ?? 0;
    if (typeof order !== 'number' || !Number.isFinite(order)) {
      throw new Error(`shell-registry: invalid slot order for ${cleanSlot}:${cleanId}`);
    }
    const list = slotsById.get(cleanSlot) ?? [];
    if (list.some((r) => r.item.id === cleanId)) {
      throw new Error(`shell-registry: duplicate slot contribution ${cleanSlot}:${cleanId}`);
    }
    const token = Symbol(`${cleanSlot}:${cleanId}`);
    const entry: ShellSlotContribution<T> = Object.freeze({
      id: cleanId,
      slotId: cleanSlot,
      order,
      payload: item.payload,
    });
    list.push({ token, seq: ++seq, item: entry });
    slotsById.set(cleanSlot, list);
    rebuildSlot(cleanSlot);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const cur = slotsById.get(cleanSlot);
      if (!cur) return;
      const idx = cur.findIndex((r) => r.token === token);
      if (idx >= 0) {
        cur.splice(idx, 1);
        rebuildSlot(cleanSlot);
      }
    };
  };

  const registerStore = <T>(id: string, store: ShellPresentationStore<T>): ShellDispose => {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) throw new Error('shell-registry: store id is required');
    if (stores.has(cleanId)) throw new Error(`shell-registry: duplicate store id: ${cleanId}`);
    const token = Symbol(cleanId);
    stores.set(cleanId, { token, store: store as ShellPresentationStore<unknown> });
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const cur = stores.get(cleanId);
      if (cur?.token === token) stores.delete(cleanId);
    };
  };

  const host: ShellHost = {
    registerRoute,
    registerBuiltInRoutes,
    registerExtensionRoutes,
    getRoutes: () => cachedRoutes,
    registerSlot,
    getSlots: <T = unknown>(slotId: string) => (cachedSlots.get(slotId) ?? EMPTY_SLOTS) as readonly ShellSlotContribution<T>[],
    registerStore,
    generation: () => currentGeneration,
    setGeneration(nextGen: number) {
      if (!Number.isSafeInteger(nextGen) || nextGen === currentGeneration) return;
      currentGeneration = nextGen;
      for (const { store } of stores.values()) store.reset();
      notify();
    },
    isGenerationCurrent: (gen: number) => gen === currentGeneration,
    mountWithGate(gate, registerAll) {
      let disposers: ShellDispose[] = [];
      const track = (dispose: ShellDispose): ShellDispose => {
        disposers.push(dispose);
        return dispose;
      };
      // 子作用域代理：对齐 Cordis `ctx.effect`，任何中途抛错均自动回滚已注册项
      const scopedHost: ShellHost = {
        ...host,
        registerRoute: (entry) => track(host.registerRoute(entry)),
        registerBuiltInRoutes: (manifest) => track(host.registerBuiltInRoutes(manifest)),
        registerExtensionRoutes: (extensions) => track(host.registerExtensionRoutes(extensions)),
        registerSlot: (slotId, item) => track(host.registerSlot(slotId, item)),
        registerStore: (id, store) => track(host.registerStore(id, store)),
        subscribe: (listener) => track(host.subscribe(listener)),
      };
      const activated = gate.tryActivate(
        () => {
          const out = registerAll(scopedHost);
          if (typeof out === 'function') {
            if (!disposers.includes(out)) disposers.push(out);
          } else if (Array.isArray(out)) {
            for (const fn of out) {
              if (typeof fn === 'function' && !disposers.includes(fn)) disposers.push(fn);
            }
          }
        },
        () => {
          disposeAll(disposers);
          disposers = [];
        },
      );
      let released = false;
      return {
        activated,
        report: gate.report,
        dispose: () => {
          if (released) return;
          released = true;
          gate.release(() => {
            disposeAll(disposers);
            disposers = [];
          });
        },
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        listeners.delete(listener);
      };
    },
    listenerCount: () => listeners.size,
    dispose() {
      routes.length = 0;
      cachedRoutes = Object.freeze([]);
      slotsById.clear();
      cachedSlots.clear();
      for (const { store } of stores.values()) store.reset();
      stores.clear();
      listeners.clear();
    },
  };

  return host;
}
