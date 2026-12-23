#!/usr/bin/env node
/**
 * 上线停机之前，让几个大库的主文件先别变：从占住那一刻起，新写的都留在 -wal 里。停机补差（volume-copy.mjs --final）就只拷几 MB 的 -wal，不用把每个大库重读一遍。
 *
 *   docker exec <workbench 容器> node /app/scripts/hold-checkpoint.mjs --data /data [--min-mb 16] [--seconds 600]
 *
 * 在两趟热拷贝之间起，一直开着，别等它结束：标准输出出来那一行 JSON，就是占住了。旧容器一停，它跟着被结束，-wal 原样留着，下一个打开库的进程照常接上。
 *
 * 做法：给每个大库开一个只读事务，再做一次 checkpoint，把这之前写的都并进主文件。SQLite 不会把读着的人还不该看见的改动并进去，所以之后主文件一个字节都不动。
 * 服务照常读写，-wal 会长一点；到了 --seconds 还没停，它自己放开。它只管省时间：没起来、半路没了，补差照样对，只是和原来一样慢。
 * 只碰正开着的 WAL 库（旁边有 -wal、大小够 --min-mb 的）。一个都没占住退出 1，用法不对退出 2。
 */
import { closeSync, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isLibrary = (file) => { const head = Buffer.alloc(16), fd = openSync(file, 'r'); try { readSync(fd, head, 0, 16, 0); } finally { closeSync(fd); } return head.toString('latin1') === 'SQLite format 3\0'; };

/** 目录里正开着的 WAL 库：旁边有 -wal、文件头是 SQLite 的。链接不跟，进不去的目录和看的时候没了的文件跳过 */
function openLibraries(dir, minBytes) {
  const found = [];
  let entries; try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  const names = new Set(entries.map((e) => e.name));
  for (const e of entries) {
    const at = join(dir, e.name);
    if (e.isDirectory()) found.push(...openLibraries(at, minBytes));
    else if (e.isFile() && names.has(`${e.name}-wal`)) try { if (statSync(at).size >= minBytes && isLibrary(at)) found.push(at); } catch { /* 刚好没了 */ }
  }
  return found;
}

/** 占住一个库：先开只读事务，再把那之前写的都并进主文件。返回那个连接，关掉它（或者进程没了）就放开 */
async function hold(file) {
  const reader = new DatabaseSync(file, { readOnly: true }), url = pathToFileURL(file); url.search = '?mode=rw'; // 库刚好被删了就打不开，不许建出一个空的
  let merger;
  try {
    merger = new DatabaseSync(url);
    reader.exec('BEGIN'); reader.prepare('SELECT count(*) AS n FROM sqlite_schema').get(); // 真读了才算占住
    // 并到不能再往前为止：连着三次都停在同一处才算（别的连接正好也在 checkpoint、有更早的读者还没读完，都等它一下）
    for (let i = 0, at = -1, still = 0; i < 60 && still < 3; i++) {
      const { busy, checkpointed } = merger.prepare('PRAGMA wal_checkpoint(PASSIVE)').get();
      still = !busy && checkpointed === at ? still + 1 : 0; at = busy ? -1 : checkpointed;
      await sleep(20);
    }
    return reader;
  } catch (e) { reader.close(); throw e; } finally { merger?.close(); }
}

const usage = '用法：node scripts/hold-checkpoint.mjs --data <数据目录> [--min-mb 16] [--seconds 600]';
let opt;
try {
  const { values: v } = parseArgs({ options: { data: { type: 'string' }, 'min-mb': { type: 'string', default: '16' }, seconds: { type: 'string', default: '600' } } });
  opt = { data: v.data, min: Number(v['min-mb']), seconds: Number(v.seconds) };
  if (!opt.data || !(opt.min >= 0) || !(opt.seconds > 0 && opt.seconds <= 3600)) throw new Error('参数不对');
  if (!statSync(opt.data).isDirectory()) throw new Error(`不是目录：${opt.data}`);
} catch (e) { console.error(`${e.message}\n${usage}`); process.exit(2); }

const held = [], missed = [];
for (const file of openLibraries(opt.data, opt.min * 1024 * 1024)) {
  const name = relative(opt.data, file);
  try { const reader = await hold(file); held.push({ name, reader, bytes: statSync(file).size }); } catch (e) { missed.push([name, e.message]); }
}
console.log(JSON.stringify({ ok: held.length > 0, held: held.map((h) => [h.name, h.bytes]), missed, seconds: opt.seconds }));
if (!held.length) process.exit(1);
await sleep(opt.seconds * 1000);
for (const h of held) h.reader.close();
