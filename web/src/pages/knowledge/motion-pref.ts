/**
 * 知识树减少动效单一裁定入口（系统 prefers-reduced-motion + 用户在本浏览器的选择）：
 *   · 知识树下所有组件（FrontTreeCanvas、KnowledgeTree）统一只从这里读 reduced，别处不再直接调 matchMedia；
 *   · 没点之前照系统设置停着；点「让它动起来」、选倍速/天气或点「从种子长起」后记进 localStorage 并即时同步。
 */
import { STORAGE_MOTION_KEY, resolveReducedMotion, type MotionOverride } from './front-tree-layout';

const MOTION_EVENT = 'wm:ktree-motion-change';

export interface MotionState {
  readonly systemReduced: boolean;
  readonly override: MotionOverride;
  readonly reduced: boolean;
}

export function readSystemReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function readMotionOverride(): MotionOverride {
  try {
    const raw = window.localStorage.getItem(STORAGE_MOTION_KEY);
    if (raw === 'play' || raw === 'pause') return raw;
  } catch { /* ignore */ }
  return 'auto';
}

export function writeMotionOverride(next: MotionOverride): void {
  try {
    if (next === 'auto') window.localStorage.removeItem(STORAGE_MOTION_KEY);
    else window.localStorage.setItem(STORAGE_MOTION_KEY, next);
  } catch { /* ignore */ }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(MOTION_EVENT));
  }
}

export function getMotionState(): MotionState {
  const systemReduced = readSystemReducedMotion();
  const override = readMotionOverride();
  return {
    systemReduced,
    override,
    reduced: resolveReducedMotion(systemReduced, override),
  };
}

export function subscribeMotionState(onChange: (state: MotionState) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const emit = () => onChange(getMotionState());
  const mq = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;
  mq?.addEventListener('change', emit);
  window.addEventListener(MOTION_EVENT, emit);
  window.addEventListener('storage', emit);
  return () => {
    mq?.removeEventListener('change', emit);
    window.removeEventListener(MOTION_EVENT, emit);
    window.removeEventListener('storage', emit);
  };
}
