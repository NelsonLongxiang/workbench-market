import type { DatabaseSync } from 'node:sqlite';

/**
 * 库被别的连接锁着写的时候，这个连接最多等多久（毫秒）：SQLite 的 busy_timeout。
 *
 * 缺省是 0：一碰到写锁当场报 database is locked。部署切换时新旧两个进程短暂重叠、
 * 或者运维工具开了一个连接写一下，市场的写就会直接失败。等一个有上限的时间，短暂重叠不至于失败；超过上限照样报错，不无限等。
 * 这不改变「多个进程同时写同一个库还不支持」的口径：只是让短暂的重叠不直接失败。
 *
 * 市场主库、判定比对库用它；台库（worker 里）每次读写的等待取它和那一次读写时限中较小的一个，免得等锁等过了时限被看门狗强行中止。
 * 不依赖任何模块：worker 也要引它，不能把主库带进来。
 */
export const DB_BUSY_TIMEOUT_MS = 5000;

/** 仅重试尚未开启事务的 BEGIN IMMEDIATE 或幂等 SQL。 */
export function retryStartupWrite(write: () => void): void {
  const deadline = performance.now() + 30_000;
  const sleepCell = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      write();
      return;
    } catch (error) {
      const code = (error as { errcode?: number } | null)?.errcode;
      if (code === undefined || ![5, 17].includes(code & 0xff)) throw error;
      const delay = 25 + Math.floor(Math.random() * 75);
      // 给下一次调用预留 SQLite 的 busy_timeout。
      if (performance.now() + delay + DB_BUSY_TIMEOUT_MS >= deadline) throw error;
      Atomics.wait(sleepCell, 0, 0, delay);
    }
  }
}

/** 切换日志模式时先排写锁。已有 WAL 库可以直接继续初始化。 */
export function openWithWAL(handle: DatabaseSync, createSql: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      if (handle.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'wal') {
        handle.exec('BEGIN IMMEDIATE');
        try {
          handle.exec('COMMIT');
        } catch (error) {
          if (handle.isTransaction) handle.exec('ROLLBACK');
          throw error;
        }
        if (handle.prepare('PRAGMA journal_mode = WAL').get()?.journal_mode !== 'wal') {
          throw new Error('Could not enable WAL journal mode');
        }
      }
      if (createSql) handle.exec(createSql);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (attempt >= 20 || !/database is locked|database schema has changed/.test(message)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + Math.floor(Math.random() * 100));
    }
  }
}
