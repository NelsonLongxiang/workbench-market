/**
 * 经验库「我的经验」（services/owner-lessons.ts）：
 *   GET  /api/knowledge/lessons       他名下的每一条：哪一档，凭哪几次选择，后来哪几次一致、哪一次不一样。他删掉的也列，写着几时删的。
 *   POST /api/knowledge/lessons/:id   { removed: true } 删掉，{ removed: false } 放回来。
 *
 * 只认同源登录着的市场属主本人：跨站、管理口令、令牌一律 403，没登录 401，别的人 403；别人名下的、不存在的都是 404。
 * 写一条、判一条只有属主给过授予的智能体经 MCP 工具能做（owner-lesson-mcp-tools.ts），这里没有口子。
 */
import type express from 'express';
import { svc } from '../context.ts';
import { HttpError } from '../errors.ts';
import type { HttpService } from '../http.ts';
import type { GrantService } from '../services/grant.ts';
import { LESSON_ID_RE, type OwnerLessonService } from '../services/owner-lessons.ts';
import { selfOnlyFor, type OwnerChoiceRouteDeps } from './owner-choices.ts';

const JUDGED_HERE = '只认同源登录的市场属主本人，由路由和服务自己判；管理口令、令牌、别的人一律拒';

export function registerOwnerLessonRoutes(app: HttpService, { wrap, crossOriginDenied }: OwnerChoiceRouteDeps): void {
  const lessons = () => svc<OwnerLessonService>('ownerLessons'), self = selfOnlyFor(crossOriginDenied, 'owner_lessons', '「我的经验」');
  const owner = async (req: express.Request, res: express.Response): Promise<string | null> => {
    const person = await self(req, res);
    if (person && !svc<GrantService>('grants').isOwner(person)) throw new HttpError(403, '「我的经验」只给市场属主本人看', { code: 'owner_lessons_owner_only' });
    return person;
  };

  app.get('/api/knowledge/lessons', { action: 'knowledge.lessons', kind: 'read', unauthenticated: 401, statusNotVerdict: JUDGED_HERE }, wrap(async (req, res) => {
    const person = await owner(req, res);
    if (person) res.json(lessons().listFor(person));
  }));

  app.post('/api/knowledge/lessons/:id', { action: 'knowledge.lesson-remove', kind: 'write', unauthenticated: 401, statusNotVerdict: JUDGED_HERE }, wrap(async (req, res) => {
    const person = await owner(req, res);
    if (!person) return;
    const id = String(req.params.id ?? ''), body = req.body as unknown;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'removed' || typeof (body as { removed: unknown }).removed !== 'boolean') throw new HttpError(400, '只收 removed：true 删掉，false 放回来', { code: 'owner_lesson_invalid' });
    if (!LESSON_ID_RE.test(id)) throw new HttpError(404, '没有这一条经验', { code: 'owner_lesson_not_found' });
    res.json(lessons().remove(person, id, (body as { removed: boolean }).removed));
  }));
}
