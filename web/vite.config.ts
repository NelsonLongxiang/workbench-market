import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { HOST_ALIAS, wmExtensions } from './vite-extensions.mjs';
import { wmCordisBuildManifest } from './vite-cordis-manifest.mjs';
import { wmLazyHighlighter } from './vite-lazy-highlighter.mjs';
import { VENDOR_SURFACE, wmVendorSurface } from './vite-vendor-surface.mjs';

/** 本机开发时转给哪个服务端（缺省本机 9800）；WM_DEV_SERVER 可以改 */
const SERVER = process.env.WM_DEV_SERVER || 'http://127.0.0.1:9800';

/**
 * 席位会话的 DSH 对话界面与文件预览只在打开它们时加载。一个依赖如果只有经过它们的宿主文件才用得到，就不进首屏的 vendor 块：
 * 上游几个产物一执行就要调 window.__ModuleLoader__.load，进了首屏整页白屏；它们带的高亮、公式、表格与 PDF 库也不该拖慢首屏。
 */
const SEAT_CONVERSATION_HOST = /\/src\/cordis-shell\/(conversation|file)-host\.ts$/;
/** 图表库（echarts/zrender）与知识树立体渲染库（three）不进 vendor：只在使用它们的页面按需加载成单独的块 */
const CHARTS = /^(echarts|zrender|three)(\/|$)/;
type ModuleInfoOf = (id: string) => { isEntry: boolean; importers: readonly string[]; dynamicImporters: readonly string[] } | null;
function onlyForSeatConversation(id: string, getModuleInfo: ModuleInfoOf): boolean {
  const seen = new Set([id]);
  const queue = [id];
  while (queue.length > 0) {
    const current = queue.pop() as string;
    if (SEAT_CONVERSATION_HOST.test(current)) continue;
    const info = getModuleInfo(current);
    if (!info) continue;
    if (info.isEntry) return false;
    for (const next of [...info.importers, ...info.dynamicImporters]) {
      if (!seen.has(next)) { seen.add(next); queue.push(next); }
    }
  }
  return true;
}

export default defineConfig({
  plugins: [react(), wmExtensions(), wmVendorSurface({ entry: '/src/main.tsx', skip: SEAT_CONVERSATION_HOST, lazy: CHARTS }), wmLazyHighlighter(), wmCordisBuildManifest()],
  // 左上角「数据中心」切换的地址：构建时由 WM_DATA_CENTER_URL 给，编进前端；不给是空串（不显示切换）
  define: { 'import.meta.env.WM_DATA_CENTER_URL': JSON.stringify(process.env.WM_DATA_CENTER_URL ?? '') },
  resolve: {
    alias: { '@wm/host': HOST_ALIAS },
    // 扩展源码在仓库外：这些依赖一律从本项目解析，保证与宿主同一份（React/Cordis 双实例会直接破坏隔离契约）
    dedupe: ['react', 'react-dom', 'react-router-dom', 'antd', '@ant-design/icons', 'dayjs', '@deepseek-ai/cordis'],
  },
  build: {
    rollupOptions: {
      output: {
        minifyInternalExports: false, // 导出用原名，不按先后编短号：见 vite-vendor-surface.mjs
        // Keep the dependency graph in one cacheable chunk: hand-picked package buckets
        // produced cross-vendor cycles and TDZ failures in an actual Windows build.
        manualChunks(id, meta) {
          if (id === VENDOR_SURFACE) return 'vendor';
          if (!id.includes('node_modules') || CHARTS.test(id.split('/node_modules/').pop() ?? '')) return undefined;
          return onlyForSeatConversation(id, meta.getModuleInfo) ? undefined : 'vendor';
        },
      },
    },
    // 内网单机工具：antd 生态整桶 >500KB 是有意取舍（LAN 带宽 + 长缓存收益优先），抬高告警线
    chunkSizeWarningLimit: 1700,
  },
  server: {
    port: 5173,
    // 由服务端处理的路径都转过去，不然开发服务器会把它们当前端路由、回 index.html（嵌台里就会画出一个市场）。
    // 用正则只认带分隔的前缀：/sop/ 不能吞掉前端的 /sops，/mcp 不能吞掉 /mcp-gateways
    proxy: {
      '/api': { target: SERVER, changeOrigin: true },
      '^/(go|apps|sop|content|a2a)/': { target: SERVER, changeOrigin: true },
      '^/(mcp|login|sso)([/?]|$)': { target: SERVER, changeOrigin: true },
      '^/(openapi\\.json|\\.well-known/)': { target: SERVER, changeOrigin: true },
      // OA 共享切换器与应用中心的同源代理（server/src/routes/oa-switcher.ts）
      '^/(oa-apps\\.json|oa-switcher\\.(css|js)|oa-app-center\\.(html|js)|app-center)([?]|$)': { target: SERVER, changeOrigin: true },
    },
  },
});
