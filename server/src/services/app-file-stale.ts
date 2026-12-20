/**
 * 台文件「久未使用」的标记（#1587 第 2 片）：Cordis 服务 `appFileStale`。起来 1 分钟后跑一次，之后每天一次；随根上下文停。
 *
 * 每天把「最后下载时间（或起算日）早于阈值、且没被引用」的文件写上 stale_since。只写这一列元数据：
 * 不挪、不删文件，不影响下载。之后被下载时由 AppDataService.fileMarkDownloaded 立即清空。
 *
 * 起算日：上线前就有的文件没有下载记录，从加列那天的起算日算（db.ts 写进 settings，只写一次）。
 *   文件自己的 created_at 比起算日晚的，从 created_at 算（issue「存量回填」：取 max(上线日, created_at)）。
 * 阈值：WM_APP_FILES_STALE_DAYS，默认 90。
 *
 * 引用排除（issue 第 4 节「查不全的宁可少标」）：本片只认台数据行里的 file_ids——仓内唯一结构化指向台文件的引用。
 *   工单事件、知识库条目、视图里没有指向台文件的引用字段，这三处查不到，列在每轮的 uncovered_sources 里。
 *   查引用时只要出一处错，这一轮整体不标并把原因报出来：带着不完整的引用结果往下标，就可能误标正在用的文件。
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, str } from '../config.ts';
import { dataDir, db } from '../db.ts';

export const Config = defineConfig((env) => {
  const raw = str(env.WM_APP_FILES_STALE_DAYS);
  if (raw && !/^[1-9][0-9]{0,5}$/.test(raw)) throw new Error('WM_APP_FILES_STALE_DAYS 要是正整数的天数（不设是 90）');
  const days = raw ? Number(raw) : 90;
  return { staleDays: days };
});

const FIRST_MS = 60_000;
const EVERY_MS = 86_400_000;
const DAY_MS = 86_400_000;
const EPOCH_KEY = 'app_files_stale_since_epoch';
/** 查不到的引用来源，每轮原样报出来（第 3 片的清单和属主看） */
export const UNCOVERED_REFERENCE_SOURCES = ['work-item events', 'knowledge items', 'views'] as const;

export type StaleMarkResult = {
  /** 本轮新打上标记的文件数 */
  marked: number;
  /** 起算日（ISO）；库里没有就是 null（极老的库没走过第 2 片的迁移），这一轮不标 */
  epoch: string | null;
  /** 阈值天数 */
  stale_days: number;
  /** 按引用排除掉、没标的文件数 */
  skipped_referenced: number;
  /** 本片查不到的引用来源 */
  uncovered_sources: readonly string[];
  /** 这一轮没标的原因（有值时 marked 必为 0） */
  skipped_reason: string | null;
};

// SQLite datetime('now') 是 UTC，不带时区后缀。显式解释为 UTC，避免部署机时区改变阈值。
const parseTime = (s: string) => Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? s.replace(' ', 'T') + 'Z' : s);
const isIso = (s: string) => !Number.isNaN(parseTime(s));

export class AppFileStaleService extends Service {
  static Config = Config;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly staleDays: number;
  /** 节奏（毫秒）：起来多久后第一次、之后多久一次。缺省是 1 分钟后第一次、之后每天一次。
   *
   * 这是给测试的注入点，不是配置，也不能走配置：Cordis 装插件时把传入的配置当「环境变量表」读（config.ts 的 defineConfig），
   * 传 { firstMs: 30 } 进去会被读成「没设这个环境变量」而落回缺省。
   * 做成方法而不是字段：构造函数里就要用它排第一次定时器，而子类的字段要到基类构造函数跑完才赋值——
   * 用字段的话基类读到的永远是缺省值；方法走原型链，子类覆盖后构造函数里调到的就是子类的（scripts/app-file-stale-timer-test.mjs） */
  protected cadence(): { firstMs: number; everyMs: number } { return { firstMs: FIRST_MS, everyMs: EVERY_MS }; }

  constructor(ctx: Context, options: ReturnType<typeof Config.read>) {
    super(ctx, 'appFileStale');
    this.staleDays = options.staleDays;
    ctx.effect(() => {
      const { firstMs, everyMs } = this.cadence();
      const tick = (ms: number) => {
        this.timer = setTimeout(() => {
          // run 是同步的：没有 .catch / .finally 可用。出错不能让它冒出定时器回调（那是未捕获异常，会让进程退出），
          // 所以这里接住、记下来；不管成不成，都排下一天。
          try {
            const at = Date.now();
            const result = this.run(at);
            console.log(JSON.stringify({ source: 'app-file-stale', at: new Date(at).toISOString(), ...result }));
            if (!result.skipped_reason) this.writeWeeklyReport(at, result);
          } catch (e) {
            console.error(`[app-file-stale] 标记出错（下一天再试）：${(e as Error)?.message ?? e}`);
          } finally {
            tick(everyMs);
          }
        }, ms);
        this.timer.unref?.();
      };
      tick(firstMs);
      return () => { if (this.timer) clearTimeout(this.timer); this.timer = null; };
    }, 'appFileStale.timer');
  }

  /** 这一天活里写下来的起算日；没有就 null */
  epoch(): string | null {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(EPOCH_KEY) as { value?: string } | undefined;
    return row?.value && isIso(row.value) ? row.value : null;
  }

  /**
   * 跑一轮。at 是「现在」（测试可以往后拨）。
   * 阈值按整天算：最后下载（或起算日）加上 stale_days 天，早于 at 才算超期。
   */
  run(at = Date.now(), staleDays = this.staleDays): StaleMarkResult {
    const out: StaleMarkResult = { marked: 0, epoch: null, stale_days: staleDays, skipped_referenced: 0, uncovered_sources: UNCOVERED_REFERENCE_SOURCES, skipped_reason: null };
    out.epoch = this.epoch();
    if (!out.epoch) { out.skipped_reason = 'no_epoch: 库里没有起算日（没走过 #1587 第 2 片的迁移），这一轮不标'; return out; }
    const cutoff = at - staleDays * DAY_MS;
    const candidates = db.prepare("SELECT id, app_slug, created_at, last_download_at FROM app_files WHERE deleted_at = '' AND stale_since = ''").all() as { id: number; app_slug: string; created_at: string; last_download_at: string }[];
    // 引用：先全量查一次，任何一处出错就整体不标（宁可少标，不误标）
    let referenced: Set<number>;
    try {
      referenced = this.referencedFileIds();
    } catch (e) {
      out.skipped_reason = `reference_lookup_failed: ${(e as Error)?.message ?? e}`;
      return out;
    }
    const mark = db.prepare("UPDATE app_files SET stale_since = ? WHERE id = ? AND stale_since = ''");
    const now = new Date(at).toISOString();
    const due: number[] = [];
    for (const f of candidates) {
      const last = f.last_download_at ? parseTime(f.last_download_at) : -Infinity;
      const created = parseTime(f.created_at);
      if (Number.isNaN(last) || (last === -Infinity && Number.isNaN(created))) continue;
      // 没下载过的从「起算日」算，但文件比起算日晚就是从上传那天算；下载过的只看最后下载时间
      const since = last === -Infinity ? Math.max(parseTime(out.epoch), created) : last;
      if (since >= cutoff) continue;
      if (referenced.has(Number(f.id))) { out.skipped_referenced++; continue; }
      due.push(Number(f.id));
    }
    for (const id of due) if (Number(mark.run(now, id).changes) > 0) out.marked++;
    return out;
  }

  /** 每个 UTC 自然周的首次成功巡检后冻结一份清单，部署机属主可从私有数据目录取阅。 */
  writeWeeklyReport(at: number, result: StaleMarkResult): string | null {
    if (result.skipped_reason) return null;
    const monday = new Date(at);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    const week = monday.toISOString().slice(0, 10);
    const dir = join(dataDir, 'reports', 'app-file-stale');
    const file = join(dir, `${week}.json`);
    if (existsSync(file)) return null;
    const referenced = this.referencedFileIds();
    const items = (db.prepare(`SELECT app_slug, id, original_name, size, last_download_at, created_by, stale_since
      FROM app_files WHERE deleted_at = '' AND stale_since <> '' ORDER BY app_slug, id`).all() as { id: number }[])
      .filter((row) => !referenced.has(row.id));
    const report = { week_start_utc: week, generated_at: new Date(at).toISOString(), stale_days: result.stale_days,
      uncovered_sources: result.uncovered_sources, count: items.length, items };
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const temporary = join(dir, `.${week}.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
      try { linkSync(temporary, file); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return null; throw e; }
      console.log(JSON.stringify({ source: 'app-file-stale-weekly', week_start_utc: week, count: items.length }));
      return file;
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }

  /** 台数据行里引用的文件 id（契约的 file_ids 字段）。软删的行不算引用。 */
  private referencedFileIds(): Set<number> {
    const out = new Set<number>();
    // data 是台自己提交的 JSON；file_ids 约定在顶层（见 app-data-contract.ts）。不在顶层的引用认不出来——
    // 这正是「查不全」的一部分，所以只解析顶层的那个字段，解析不了就抛错让这一轮不标，而不是当成没引用。
    const rows = db.prepare("SELECT data FROM app_data WHERE deleted_at = ''").all() as { data: string }[];
    for (const r of rows) {
      let parsed: unknown;
      try { parsed = JSON.parse(r.data); } catch { continue; } // 存量里存过不是 JSON 的行：契约没要求时允许，它引用不了文件
      if (!parsed || typeof parsed !== 'object') continue;
      const ids = (parsed as { file_ids?: unknown }).file_ids;
      if (!Array.isArray(ids)) continue;
      for (const id of ids) if (Number.isSafeInteger(id) && (id as number) > 0) out.add(id as number);
    }
    return out;
  }
}
