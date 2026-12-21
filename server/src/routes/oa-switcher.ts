/**
 * OA 共享切换器与应用中心的 6 条同源只读路由（services/oa-switcher.ts）：
 *
 *   GET /oa-apps.json          集中注册表
 *   GET /oa-switcher.css       切换器样式
 *   GET /oa-switcher.js        切换器脚本（侧栏的挂载点出现以后由页面插进来，见 web/src/components/OaSwitcherMount.tsx）
 *   GET /oa-app-center.html    应用中心页
 *   GET /oa-app-center.js      应用中心页的脚本
 *   GET /app-center            应用中心页的短地址
 *
 * 跟登录门走：没登录先去登录（切换器在登录后的外壳里才出现）。只读、不带请求里的任何东西去上游。
 * app 是 HTTP 服务，不是 Express 应用本身：注册的写法和 Express 一样，注册可以撤销。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { oaSwitcher, type OaPath, type OaReply } from '../services/oa-switcher.ts';

export function registerOaSwitcherRoutes(app: HttpService, get: (path: OaPath) => Promise<OaReply> = oaSwitcher): void {
  const reply = (path: OaPath) => (_req: express.Request, res: express.Response) => {
    void get(path).then((r) => {
      res.status(r.status);
      for (const [k, v] of Object.entries(r.headers)) res.setHeader(k, v);
      res.send(r.body);
    }, () => {
      res.status(502).set({ 'Cache-Control': 'no-store', 'X-OA-Upstream': 'error' }).json({ ok: false, error: '取不到 OA 公共端' });
    });
  };
  // 一条一条写出来（录制回放和快照按字面数路由）；路径和 services/oa-switcher.ts 的 OA_PATHS 一致
  app.get('/oa-apps.json', { action: 'market.oa-switcher', kind: 'read' }, reply('/oa-apps.json'));
  app.get('/oa-switcher.css', { action: 'market.oa-switcher', kind: 'read' }, reply('/oa-switcher.css'));
  app.get('/oa-switcher.js', { action: 'market.oa-switcher', kind: 'read' }, reply('/oa-switcher.js'));
  app.get('/oa-app-center.html', { action: 'market.oa-switcher', kind: 'read' }, reply('/oa-app-center.html'));
  app.get('/oa-app-center.js', { action: 'market.oa-switcher', kind: 'read' }, reply('/oa-app-center.js'));
  app.get('/app-center', { action: 'market.oa-switcher', kind: 'read' }, reply('/app-center'));
}
