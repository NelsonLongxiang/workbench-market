export interface HealthBuildInfo {
  version: string;
  release_batch?: string;
  built_at?: string;
}

/** 界面显示接口原值，不使用独立的前端构建号或猜测 dev。 */
export function aboutBuildInfo(health?: HealthBuildInfo) {
  return {
    version: health?.version || '—',
    batch: health?.release_batch,
    builtAt: health?.built_at,
  };
}
