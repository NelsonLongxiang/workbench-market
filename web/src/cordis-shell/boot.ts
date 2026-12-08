/**
 * #1108 U3b：后台跑启用前门，通过后由一个 Cordis 根上下文接手首屏宿主里的贡献。
 *
 * - 首屏不等它：宿主和内置贡献早就在了；通过后接手的是它们的生命周期。宿主不换，订阅者收不到任何通知，
 *   页面不因自检结果重渲染；
 * - 核不过或过程中出错：什么都不接手（留在现在的外壳）、控制台报一次、本机记一次，不往外抛；
 * - 一个页面实例只启动一次。
 */
import { createCandidateShellActivationGate, type ClientCordisCheckReport, type ExpectedClientCordisManifest } from './compatibility.ts';
import { recordShellSelfCheckFailure, type ShellSelfCheckStorage } from './diagnostics.ts';
import type { ShellEvidence } from './boot-evidence.ts';
import type { CordisShell } from './cordis-root.ts';
import type { SeededShellHost } from './seed.ts';

export interface ShellBootState {
  readonly status: 'pending' | 'active' | 'fallback';
  /** 接手成功时的 Cordis 外壳 */
  readonly shell: CordisShell | null;
  readonly report: ClientCordisCheckReport | null;
}

export interface ShellBootDeps {
  readonly expected: ExpectedClientCordisManifest;
  readonly collect: () => Promise<ShellEvidence>;
  /** 首屏正在用的宿主和它已经登记好的东西 */
  readonly seeded: SeededShellHost;
  readonly storage: ShellSelfCheckStorage | null;
  readonly logError: (message: string) => void;
  readonly now: () => string;
}

export interface ShellBoot {
  readonly start: () => Promise<void>;
  readonly getSnapshot: () => ShellBootState;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createShellBoot({ expected, collect, seeded, storage, logError, now }: ShellBootDeps): ShellBoot {
  let state: ShellBootState = Object.freeze({ status: 'pending', shell: null, report: null });
  let running: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: ShellBootState) => {
    state = Object.freeze(next);
    for (const listener of [...listeners]) listener();
  };
  const fallBack = (status: 'fail' | 'unverified', reasons: readonly string[], report: ClientCordisCheckReport | null) => {
    recordShellSelfCheckFailure(storage, { status, reasons, at: now() });
    logError(`外壳自检未通过（${status}），沿用现在的外壳：${reasons.join(', ')}`);
    publish({ status: 'fallback', shell: null, report });
  };

  const run = async (): Promise<void> => {
    try {
      const { actual, loadedAssetDigests } = await collect();
      const gate = createCandidateShellActivationGate(expected, actual, loadedAssetDigests);
      const { report } = gate;
      if (report.status !== 'pass') return fallBack(report.status, report.reasons, report);
      // 通过之后才装 Cordis 根：这一步装不起来也只是回落
      const { createCordisShell } = await import('./cordis-root.ts');
      const shell = createCordisShell({ gate, host: seeded.host, contributions: seeded.handover, groups: seeded.groups });
      // 接手失败时不能停外壳：停了就把页面正在用的路由撤掉了。走下面的回落，原样留着
      await shell.ready;
      publish({ status: 'active', shell, report });
    } catch {
      fallBack('unverified', ['boot-error'], null);
    }
  };

  return {
    start: () => (running ??= run()),
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
