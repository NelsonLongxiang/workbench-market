/** #941 第 1b 步：冻结新事项的建单目标，后台调用本机 ygl，只在市场保存材料编号。 */
import { Service } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { defineConfig, passEnv, str } from '../config.ts';
import { db } from '../db.ts';
import { outboundOff } from '../outbound-gate.ts';
import { afterStartup } from '../startup-gate.ts';
import { execYgl, yglCliEntry, yglHomeRaw } from '../ygl-cli.ts';

const Config = defineConfig(env => {
  const raw = str(env.WM_WORK_ITEM_VERIFY_MATERIAL);
  if (raw !== '' && raw !== 'off' && raw !== 'on') throw new Error('WM_WORK_ITEM_VERIFY_MATERIAL 只能是 on 或 off');
  const home = str(env.WM_WORK_ITEM_VERIFY_HOME);
  if (home && !isAbsolute(home)) throw new Error('WM_WORK_ITEM_VERIFY_HOME 要是绝对路径');
  return { enabled: raw === 'on', home };
});

const CALL_MS = 10_000;
const LEASE_MS = CALL_MS + 5_000;
const POLL_MS = 1000;
const MAX_ATTEMPTS = 5;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
type Submission = { item_id: string; task_id: number; payload_sha256: string; attempts: number };

export class WorkItemMaterialService extends Service {
  static Config = Config;
  private running = false;
  private readonly enabled: boolean;
  private readonly configuredHome: string;

  constructor(ctx: any, options: ReturnType<typeof Config.read>) {
    super(ctx, 'workItemMaterial');
    this.enabled = options.enabled;
    this.configuredHome = options.home;
    ctx.effect(() => {
      const stop = new AbortController();
      let timer: ReturnType<typeof setInterval> | undefined;
      const cancel = afterStartup(() => {
        if (!options.enabled) return;
        // 启动自检：验收专用工作区不能和服务端自己的 YGL_HOME 是同一个目录
        const unavailable = outboundOff() ? '对外断开' : this.homeProblem();
        if (unavailable) console.warn('[work-item-material] 已启用，等待：' + unavailable);
        else console.log('[work-item-material] 已启用，后台交冻结材料到验收专用工作区');
        const tick = () => { void this.submitNext(stop.signal); };
        tick();
        timer = setInterval(tick, POLL_MS);
        timer.unref();
      });
      return () => { stop.abort(); cancel(); if (timer) clearInterval(timer); };
    });
  }

  /** 在建事项事务内登记，等提交后才可被后台认领。历史事项和只记事件的入口不进队。 */
  enqueue(itemId: string, taskId: number, digest: string): void {
    if (!this.enabled) return;
    db.prepare('INSERT INTO work_item_verify_submissions (item_id, task_id, payload_sha256, next_at) SELECT id, ?, ?, ? FROM work_items WHERE id = ?')
      .run(taskId, digest, Date.now(), itemId);
  }

  materialId(itemId: string): string | null {
    const row = db.prepare('SELECT material_id FROM work_item_verify_submissions WHERE item_id = ?').get(itemId) as { material_id: string | null } | undefined;
    return row?.material_id ?? null;
  }

  /** 验收专用工作区为什么还不能用；能用返回空串 */
  private homeProblem(): string {
    const home = this.configuredHome;
    if (!yglCliEntry()) return '缺 ygl 命令行';
    if (!home) return '没配验收专用工作区（WM_WORK_ITEM_VERIFY_HOME）';
    try {
      if (!statSync(home).isDirectory()) return '验收专用工作区不是目录';
      const own = yglHomeRaw();
      if (own && existsSync(own) && realpathSync(own) === realpathSync(home)) return '验收专用工作区不能是服务端自己的 YGL_HOME';
      accessSync(home, constants.W_OK);
      accessSync(join(home, 'ygl-trees.db'), constants.W_OK);
    } catch { return '验收专用工作区不存在、不可写或还没有库（先 ygl-trees db init）'; }
    return '';
  }

  /** 验收专用工作区；不可用返回 null。判据来源核对（work-item-spec-check）和材料提交用同一个 */
  verifyHome(): string | null {
    return this.enabled && this.homeProblem() === '' ? this.configuredHome : null;
  }

  private async submitNext(signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.running || outboundOff()) return;
    const home = this.verifyHome();
    if (!home) return;
    this.running = true;
    try {
      const now = Date.now();
      // 以前交进别的工作区的材料，在验收工作区里重交一次（同一份正文）；只排一次
      db.prepare("UPDATE work_item_verify_submissions SET workspace = 'requeue', attempts = 0, next_at = ? WHERE workspace = '' AND material_id IS NOT NULL AND next_at IS NULL").run(now);
      const lease = now + LEASE_MS;
      // SQLite 中一个语句拿到排他的短租约。崩溃后可重交同一份内容；旧租约无权写回。
      const row = db.prepare(`UPDATE work_item_verify_submissions SET next_at = ?
        WHERE item_id = (SELECT item_id FROM work_item_verify_submissions WHERE next_at <= ? ORDER BY next_at, item_id LIMIT 1)
        RETURNING item_id, task_id, payload_sha256, attempts`).get(lease, now) as Submission | undefined;
      if (!row) return;
      const submitted = await this.submit(row, home, signal);
      if (signal.aborted) return;
      if ('id' in submitted) {
        db.prepare("UPDATE work_item_verify_submissions SET material_id = ?, workspace = 'verify', next_at = NULL WHERE item_id = ? AND next_at = ?")
          .run(submitted.id, row.item_id, lease);
      } else {
        const attempts = row.attempts + 1;
        const retryAt = attempts < MAX_ATTEMPTS ? Date.now() + 5000 * 2 ** (attempts - 1) : null;
        db.prepare('UPDATE work_item_verify_submissions SET attempts = ?, next_at = ? WHERE item_id = ? AND next_at = ?')
          .run(attempts, retryAt, row.item_id, lease);
        console.warn('[work-item-material] 提交未完成', row.item_id, submitted.error, retryAt === null ? '转人工' : '待重交');
      }
    } catch {
      if (!signal.aborted) console.warn('[work-item-material] 后台队列处理失败，保留人工验收');
    } finally {
      this.running = false;
    }
  }

  private async submit(row: Submission, home: string, signal: AbortSignal): Promise<{ id: string } | { error: string }> {
    const task = db.prepare('SELECT payload_json FROM tasks WHERE id = ?').get(row.task_id) as { payload_json: string } | undefined;
    if (!task || sha256(task.payload_json) !== row.payload_sha256) return { error: 'source_changed' };
    const { intent, deliverable } = JSON.parse(task.payload_json) as Record<string, unknown>;
    if (typeof intent !== 'string' || typeof deliverable !== 'string') return { error: 'bad_source' };
    const text = JSON.stringify({ item_id: row.item_id, intent, deliverable });
    const result = await execYgl(['verify', 'submit', '--title', '事项 ' + row.item_id, '--text', '-', '--json'], {
      home, timeoutMs: CALL_MS, maxBuffer: 64 * 1024, stdin: text, signal,
      env: { ...passEnv(['PATH', 'SystemRoot', 'TMPDIR', 'TEMP', 'TMP']), YGL_VERIFY_ALLOW_CMD: '' },
    });
    if (!result.ok) return { error: result.error };
    const reply = result.json as { material_id?: unknown; text_sha256?: unknown } | null;
    if (typeof reply?.material_id !== 'string' || !/^mat_[a-f0-9]{12}$/.test(reply.material_id) || reply.text_sha256 !== sha256(text)) {
      return { error: 'bad_reply' };
    }
    return { id: reply.material_id };
  }
}
