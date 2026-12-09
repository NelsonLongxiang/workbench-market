/**
 * #1108 第一步 U3a（docs/cordis-client-shell-step1.md §1 / §3 / §4 E3）：
 * 启用前门通过后，一个浏览器侧 Cordis 根上下文承载外壳贡献（内置路由、两个布局插件）。
 *
 * 规则：
 * - 门不通过就什么都不建：没有上下文、没有宿主、不跑任何贡献，只交回自检报告；
 * - 内置贡献经根上下文的 `ctx.effect` 登记，它是同步的。`ctx.plugin` 的装载是异步的（4.1.0 实测），
 *   首屏会取到空路由表、深链被兜底路由带走，所以首屏要用的东西不能经 `ctx.plugin` 登记；
 * - 生命周期归根上下文：停掉它，宿主里的贡献一起撤掉；
 * - 一道门同一时刻只挂一个外壳；`dispose()` 幂等，释放后同一道门可以再挂（StrictMode 装、卸、再装）。
 *
 * 启动流程里（boot.ts）它接手首屏那个已经在用的宿主，不另建一个。
 */
import { Context, type Fiber } from '@deepseek-ai/cordis';
import { createShellHost, type ShellDispose, type ShellHost } from './shell-registry.ts';
import { registerBuiltInLayouts } from './layout-plan.ts';
import type { CandidateShellActivationGate, ClientCordisCheckReport } from './compatibility.ts';

/** 往宿主里登记一组东西，交回撤销它的函数。 */
export type ShellContribution = (host: ShellHost) => ShellDispose;

export const BUILT_IN_SHELL_CONTRIBUTIONS: readonly ShellContribution[] = Object.freeze([
  (host: ShellHost) => host.registerBuiltInRoutes(),
  (host: ShellHost) => registerBuiltInLayouts(host),
]);

/** 一组由自己的 Cordis 插件持有的贡献 */
export interface ShellGroup {
  readonly name: string;
  readonly contribution: ShellContribution;
}

export interface CordisShellOptions {
  readonly gate: CandidateShellActivationGate;
  /** 接手一个已经在用的宿主；不给就新建 */
  readonly host?: ShellHost;
  /** 市场身份世代（sessionGeneration）的当前值，只在新建宿主时用 */
  readonly generation?: number;
  readonly contributions?: readonly ShellContribution[];
  /** 各自成一个插件的组 */
  readonly groups?: readonly ShellGroup[];
}

export interface CordisShell {
  readonly activated: boolean;
  readonly report: ClientCordisCheckReport;
  readonly host: ShellHost | null;
  readonly context: Context | null;
  /** 组名 → 持有它的插件；停掉某一个只撤那一组 */
  readonly groups: ReadonlyMap<string, Fiber>;
  /** 各组插件都装好后完成（`ctx.plugin` 是异步的） */
  readonly ready: Promise<void>;
  /** 贡献在调用当下就撤掉；返回的 Promise 在根上下文下的插件也停完后完成 */
  readonly dispose: () => Promise<void>;
}

export function createCordisShell({ gate, host: existing, generation = 0, contributions = BUILT_IN_SHELL_CONTRIBUTIONS, groups = [] }: CordisShellOptions): CordisShell {
  // 占着的门上 tryActivate 直接回 true、不再执行回调，会交回一个什么都没登记的外壳
  if (gate.activated()) throw new Error('cordis-root: this activation gate already holds a shell');
  let mounted: { readonly host: ShellHost; readonly context: Context; readonly release: () => void } | null = null;
  const activated = gate.tryActivate(() => {
    const host = existing ?? createShellHost(generation);
    const context = new Context();
    // 生成器写法：中途抛错时，Cordis 把已经交出的撤销函数按反序执行，再把错误原样抛出
    const release = context.effect(function* () {
      for (const contribute of contributions) yield contribute(host);
    }, 'wm.shell.contributions');
    mounted = { host, context, release };
  });
  const shell = mounted as { readonly host: ShellHost; readonly context: Context; readonly release: () => void } | null;
  const fibers = new Map<string, Fiber>();
  // 组的撤销函数先拿到手（已登记的组交出来就是撤销函数）：插件还没装好外壳就停了，也撤得掉
  const owned: ShellDispose[] = [];
  if (shell) {
    for (const group of groups) {
      const release = group.contribution(shell.host);
      owned.push(release);
      fibers.set(group.name, shell.context.plugin({ name: group.name, apply(ctx: Context) { ctx.effect(() => release, group.name); } }));
    }
  }
  const ready = Promise.all([...fibers.values()].map((fiber) => fiber.await())).then(() => undefined);
  ready.catch(() => undefined); // 没人等它时不当成未处理的拒绝；等它的人照样收到
  let disposal: Promise<void> | null = null;
  return {
    activated,
    report: gate.report,
    host: shell?.host ?? null,
    context: shell?.context ?? null,
    groups: fibers,
    ready,
    dispose() {
      if (disposal) return disposal;
      if (!shell) return (disposal = Promise.resolve());
      gate.release(() => {
        void shell.release();
        for (const release of owned) release(); // 撤销函数重复调用无害
      });
      return (disposal = Promise.resolve(shell.context.fiber.dispose()).then(() => undefined));
    },
  };
}
