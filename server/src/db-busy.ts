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

/**
 * 打开库时切 WAL 加建表（#1510）：多个进程同时第一次启动同一个库也不报错。
 * PRAGMA journal_mode = WAL 要独占库，别的连接开着（哪怕只是在读）它就不走 busy_timeout，等满上限直接报 database is locked；
 * 排在后面建表时别的进程又提交了建表，这边还会报 database schema has changed。先排一次写锁（BEGIN IMMEDIATE 按 busy_timeout 排队），
 * 再切、再建表；这两类报错都是「别的进程正同时在建」，退让一下重来，轮到自己时库多半已经建好。单进程启动重试 0 次。
 * 只用传进来的连接和 node:sqlite 的类型，不引别的模块（worker 也要用它，不能把主库带进来）。
 */
export function openWithWAL(handle: DatabaseSync, createSql: string): void {
  for (let attempt = 0; ; attempt++) {
    handle.exec('BEGIN IMMEDIATE; COMMIT;');
    try { handle.exec(`PRAGMA journal_mode = WAL;
${createSql}`); return; } catch (error) {
      const message = String((error as { message?: unknown }).message ?? '');
      if (attempt >= 20 || !/database is locked|database schema has changed/.test(message)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + Math.floor(Math.random() * 100));
    }
  }
}
