/**
 * 各台机器上设了哪些定时：在用还是停着，上次、下次几时，送进哪个会话。只看，没有开关；只给市场属主本人。
 *
 * 问的是那台的 GET /__dsh_a2a/user/schedules（A2A-NET 0.8.37 起），走他本人说话的那一份委托（owner-voice.ts）：别的委托，那台不给看。
 * - 认得的几样才交出去。定时要说的那段话、涉及的文件夹，那台本来就不给；哪天给了，这里也不往外递。
 * - 那台说不出的照实说：没装、版本不对、这次没读成，各是一句。有几条它或者这里看不懂，写明几条（unread），不当没有。
 * - 晚没晚、是不是刚被停，页面自己判（web/src/schedule-view.ts），按那台的钟（now）算。
 * 页面打开着才问，不入库，也没有自己跑的定时器。
 */
import { Service } from '@deepseek-ai/cordis';
import type { UserResult } from 'market-a2a-user-sdk/sdk/user';
import { fail, object, PAGE_TIMEOUT_MS, type JsonObject } from './node-delegate.ts';
import { clip, exact, instant, type NodeSessionService } from './node-sessions.ts';
import type { OwnerVoiceService } from './owner-voice.ts';
import { SESSION_ID } from './seat-sessions.ts';

const OLD = fail(409, 'node_schedules_node_version', '那台的 A2A-NET 还没升级，还看不到它的定时');
/** 那台一次最多给两百条 */
const ROWS_MAX = 200;
const STATUS = ['active', 'paused', 'ended'], KINDS = ['after', 'at', 'every', 'daily', 'weekly', 'cron', 'rrule'], TARGETS = ['session', 'new_once', 'new'];
const count = (v: unknown): number => (Number.isSafeInteger(v) && (v as number) > 0 ? v as number : 0);

/** 多久跑一次。写法不对的那一项不带，页面就写「自定义」。cron 的写法、日历规则（分几行）当普通文字显示 */
const ruleOf = ({ kind, everySeconds, time, timeZone, weekdays, expression, rrule }: JsonObject): JsonObject => ({
  kind,
  ...(count(everySeconds) ? { seconds: everySeconds } : {}),
  ...(typeof time === 'string' && /^\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/.test(time) ? { time } : {}),
  ...(typeof timeZone === 'string' && /^[A-Za-z0-9_+/-]{1,64}$/.test(timeZone) ? { zone: timeZone } : {}),
  ...(Array.isArray(weekdays) && weekdays.length > 0 && weekdays.length < 8 && weekdays.every((d) => Number.isInteger(d) && d > 0 && d < 8) ? { days: weekdays } : {}),
  ...(exact(expression) ? { expression } : {}),
  ...(typeof rrule === 'string' && rrule.length <= 1000 && /^[\x20-\x7e\r\n]+$/.test(rrule) ? { expression: rrule } : {}),
});
/** 那台给的一条。认不出是停着还是在用、是哪一种、送去哪的，整条不要，算进看不懂的 */
const rowOf = (v: unknown): JsonObject | null => {
  if (!object(v) || !exact(v.id) || !STATUS.includes(v.status as string) || !KINDS.includes(v.kind as string) || !TARGETS.includes(v.target as string)) return null;
  const title = clip(v.title, 200), session = v.target !== 'new' && typeof v.session === 'string' && SESSION_ID.test(v.session) ? v.session : undefined;
  if (!title) return null;
  return {
    id: v.id, title, status: v.status, ...(v.running === true ? { running: true } : {}), rule: ruleOf(v), target: v.target,
    next_at: v.status === 'active' ? instant(v.nextAt) : undefined, last_at: instant(v.lastAt), last_due: instant(v.lastDue), updated_at: instant(v.updatedAt),
    ...(session ? { session, session_name: clip(v.sessionName, 200), ...(v.archived === true ? { archived: true } : {}) } : {}),
  };
};

export class NodeSchedulesService extends Service {
  constructor(ctx: any) { super(ctx, 'nodeSchedules'); }

  private get sessions(): NodeSessionService { return this.ctx.get('nodeSessions') as NodeSessionService; }
  private get voice(): OwnerVoiceService { return this.ctx.get('ownerVoice') as OwnerVoiceService; }

  async list(person: string, node: string): Promise<UserResult<JsonObject>> {
    const seen = await this.voice.byHand(person, node, '这台现在不认你本人的话，看不到它的定时。', OLD, async (hand) => {
      const got = await hand('/schedules', undefined, PAGE_TIMEOUT_MS);
      if (!got.ok) return got;
      if (!Array.isArray(got.schedules) || !instant(got.now)) return fail(502, 'node_session_node_response', '节点返回的定时清单不成样子');
      const rows = got.schedules.slice(0, ROWS_MAX), schedules = rows.flatMap((x) => rowOf(x) ?? []), odd = rows.length - schedules.length, unread = count(got.unread) + odd;
      // total 只数看得懂的，和 unread 不重：那台自己看不懂的本来就没数进去，这里看不懂的减掉
      return { ok: true, now: instant(got.now), total: Math.max(count(got.total), rows.length) - odd, schedules, ...(unread ? { unread } : {}) };
    });
    return this.sessions.audit(person, node, 'schedules', null, seen);
  }
}
