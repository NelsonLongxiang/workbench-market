/**
 * 轻量 WebGL 渲染器探测（零 three 依赖）：
 * 在决定是否按需下载 Three.js 建立立体树之前，先用 1×1 离屏画布查明渲染器：
 * - 无 WebGL（unavailable）→ 直接走平面树，零下载 three；
 * - 软件渲染（SwiftShader / llvmpipe / WARP / Software Rasterizer）→ 默认直接走平面树、零下载 three，
 *   待用户主动点「看立体的」再按需加载，并在本次打开内记住选择；
 * - 硬件显卡（hardware）→ 直接走立体树（运行中掉帧仍可自动退回平面树）。
 */

export type WebGLCapabilityStatus = 'hardware' | 'software' | 'unavailable';

export interface WebGLProbeResult {
  readonly status: WebGLCapabilityStatus;
  readonly renderer: string;
}

const SOFTWARE_RENDERER_RE = /swiftshader|llvmpipe|softpipe|lavapipe|software|microsoft basic render|warp|subzero|mesa offscreen|angle.*software/i;

/** 判断 WebGL 渲染器字符串是否属于无独显软件渲染（SwiftShader / llvmpipe / WARP 等） */
export function isSoftwareWebGLRenderer(renderer: string): boolean {
  return SOFTWARE_RENDERER_RE.test(renderer);
}

let cachedProbe: WebGLProbeResult | null = null;
let optedIn3DInSession = false;

export function getOptedIn3DInSession(): boolean {
  return optedIn3DInSession;
}

export function setOptedIn3DInSession(v: boolean): void {
  optedIn3DInSession = v;
}

/** 仅在打开「正面看」前做一次极轻探测并立刻释放临时上下文，避免占用浏览器 16 个 WebGL 上下文额度 */
export function probeWebGLCapability(): WebGLProbeResult {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { status: 'unavailable', renderer: '' };
  }
  const wGlobal = window as unknown as Record<string, unknown>;
  if (wGlobal.__WM_KT_FORCE_NO_WEBGL__) {
    return { status: 'unavailable', renderer: '' };
  }
  if (wGlobal.__WM_KT_FORCE_SOFTWARE_GL__) {
    return { status: 'software', renderer: String(wGlobal.__WM_KT_FORCE_SOFTWARE_GL__) };
  }
  if (cachedProbe) return cachedProbe;

  let canvas: HTMLCanvasElement | null = null;
  let gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  try {
    canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    gl = (canvas.getContext('webgl2', { powerPreference: 'high-performance' })
      || canvas.getContext('webgl', { powerPreference: 'high-performance' })) as WebGLRenderingContext | WebGL2RenderingContext | null;
    if (!gl) {
      cachedProbe = { status: 'unavailable', renderer: '' };
      return cachedProbe;
    }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '')
      : String(gl.getParameter(gl.RENDERER) ?? '');
    const status: WebGLCapabilityStatus = isSoftwareWebGLRenderer(renderer) ? 'software' : 'hardware';
    cachedProbe = { status, renderer };
    return cachedProbe;
  } catch {
    cachedProbe = { status: 'unavailable', renderer: '' };
    return cachedProbe;
  } finally {
    try {
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch { /* ignore */ }
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
}
