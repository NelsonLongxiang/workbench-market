/**
 * 经验库「我的选择」只读接口（第 1 片：自动留底）：
 *   GET /api/knowledge/choices       列出登录本人自己的选择记录（新的在前），支持按名字找（q）、按会话筛（session）、
 *                                    按来源（source）、按谁问的（asker）、按哪类事（category）筛选与游标翻页。
 *   GET /api/knowledge/choices/:id   查看单条选择详情（仅本人可见；别人的或不存在的一律回 404）。
 *
 * 权限边界：
 *   - 跨站请求一律 403；
 *   - 带管理口令（X-Admin-Token）一律 403；
 *   - 带 Bearer / 令牌（Authorization）一律 403（智能体令牌、个人令牌均不可读）；
 *   - 未登录或主体已停用、本机命令行一律 401（只认登录会话 cookie 认出的启用的人，requestPerson）；
 *   - 查询恒带 WHERE principal = ?，别的登录人看不到也探不到别人的任何记录。
 */
import type express from 'express';
import type { HttpService } from '../http.ts';
import { svc } from '../context.ts';
import { requestPerson } from '../request-person.ts';
import { CHOICE_ID_RE, CHOICE_LIST_MAX, parseCursor, type ChoiceSource, type OwnerChoiceService } from '../services/owner-choices.ts';

export type OwnerChoiceRouteDeps = {
  wrap: (fn: (req: express.Request, res: express.Response) => Promise<unknown>) => express.RequestHandler;
  crossOriginDenied: (req: express.Request) => boolean;
};

const VALID_SOURCES = new Set<string>(['session-question', 'draft-todo', 'attention']);
const SELF_ONLY_LIST = '只认同源登录的本人，只返回本人的选择记录；管理口令、智能体令牌、本机命令行、跨站一律拒绝';
const SELF_ONLY_READ = '只认同源登录的本人，只返回本人的那一条；别人的与不存在的一律回 404';

/** 只给登录着的本人的几页共用（「我的选择」「我的经验」）：不是的已经回了，返回 null。code 是应答代号的前半截，page 是页上那一格的名字 */
export function selfOnlyFor(crossOriginDenied: OwnerChoiceRouteDeps['crossOriginDenied'], code: string, page: string) {
  return async (req: express.Request, res: express.Response): Promise<string | null> => {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Cookie');
    res.vary('X-Admin-Token');
    res.vary('Authorization');
    if (crossOriginDenied(req)) {
      res.status(403).json({ error: `${code}_cross_origin_denied`, message: '跨站请求被拒' });
      return null;
    }
    if (typeof req.headers['x-admin-token'] === 'string' && req.headers['x-admin-token'].trim() !== '') {
      res.status(403).json({ error: `${code}_admin_token_denied`, message: `${page}只给登录的本人看，管理口令看不了` });
      return null;
    }
    if (typeof req.headers.authorization === 'string' && req.headers.authorization.trim() !== '') {
      res.status(403).json({ error: `${code}_token_denied`, message: `${page}只给登录的本人看，令牌看不了` });
      return null;
    }
    const { principal } = await requestPerson(req);
    if (!principal) {
      res.status(401).json({ error: `${code}_login_required`, message: '请先登录' });
      return null;
    }
    return principal;
  };
}

export function registerOwnerChoiceRoutes(app: HttpService, deps: OwnerChoiceRouteDeps): void {
  const { wrap } = deps;
  const choices = () => svc<OwnerChoiceService>('ownerChoices'), selfOnly = selfOnlyFor(deps.crossOriginDenied, 'owner_choices', '「我的选择」');

  app.get('/api/knowledge/choices', { action: 'knowledge.choices-list', kind: 'read', unauthenticated: 401, statusNotVerdict: SELF_ONLY_LIST }, wrap(async (req, res) => {
    const principal = await selfOnly(req, res);
    if (!principal) return;

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
    if (q !== undefined && [...q].length > 100) {
      return void res.status(400).json({ error: 'q_invalid', message: '搜索词最多 100 字' });
    }
    const session = typeof req.query.session === 'string' ? req.query.session.trim() : undefined;
    if (session !== undefined && session.length > 161) {
      return void res.status(400).json({ error: 'session_invalid', message: '会话筛选参数过长' });
    }
    const rawSource = req.query.source;
    let source: ChoiceSource | undefined;
    if (rawSource !== undefined && rawSource !== '') {
      if (typeof rawSource !== 'string' || !VALID_SOURCES.has(rawSource)) {
        return void res.status(400).json({ error: 'source_invalid', message: '来源筛选参数不正确' });
      }
      source = rawSource as ChoiceSource;
    }
    const asker = typeof req.query.asker === 'string' ? req.query.asker.trim() : undefined;
    if (asker !== undefined && [...asker].length > 200) {
      return void res.status(400).json({ error: 'asker_invalid', message: '提问方筛选参数过长' });
    }
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
    if (category !== undefined && category.length > 64) {
      return void res.status(400).json({ error: 'category_invalid', message: '类别筛选参数过长' });
    }
    const cursor = typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : undefined;
    if (cursor !== undefined && !parseCursor(cursor)) {
      return void res.status(400).json({ error: 'cursor_invalid', message: '分页地址不正确' });
    }
    const rawLimit = req.query.limit;
    let limit: number | undefined;
    if (rawLimit !== undefined && rawLimit !== '') {
      if (typeof rawLimit !== 'string' || !/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > CHOICE_LIST_MAX) {
        return void res.status(400).json({ error: 'limit_invalid', message: '每页条数只能是 1 到 ' + CHOICE_LIST_MAX + ' 的整数' });
      }
      limit = Number(rawLimit);
    }

    res.json(choices().list(principal, { q, session, source, asker, category, cursor, limit }));
  }));

  app.get('/api/knowledge/choices/:id', { action: 'knowledge.choices-read', kind: 'read', unauthenticated: 401, statusNotVerdict: SELF_ONLY_READ }, wrap(async (req, res) => {
    const principal = await selfOnly(req, res);
    if (!principal) return;
    const id = String(req.params.id ?? '');
    if (!CHOICE_ID_RE.test(id)) {
      return void res.status(404).json({ error: 'owner_choice_not_found', message: '没有这一条选择记录' });
    }
    const choice = choices().get(principal, id);
    if (!choice) {
      return void res.status(404).json({ error: 'owner_choice_not_found', message: '没有这一条选择记录' });
    }
    res.json({ choice });
  }));
}
