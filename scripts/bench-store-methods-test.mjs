#!/usr/bin/env node
/**
 * 台库 RPC 的登记表、核心类、客户端三者对得上（#1587 第 2 片踩过之后加的）。
 *
 * 台库核心跑在工作线程里，只认 BENCH_METHODS 这张表里的名字（bench-store-worker.ts）；客户端 bench-store.ts 按名字转发。
 * 新加一个核心方法、客户端也加了转发，但忘了登记到表里：类型检查发现不了（转发的参数类型只保证「核心类上有这个名字」），
 * main 档下也永远走不到——只有运行到台库档那一步才 500（实测：久未使用筛选在 bench 档下整条 500）。
 *
 * 这里直接加载两个模块、数运行时的原型，不用正则解析源码。
 * 核心类上还有几十个内部方法（serial、tx、load…），本来就不开放，所以不是「全部一一对应」，而是：
 *   1. 表里每个名字在核心类上都有对应的公开方法（登记了不存在的方法，多半是改名后没同步）；
 *   2. 客户端每个转发方法里写的名字，和这个转发方法自己的名字一致（复制上一行忘了改名：方法名对、却转发到别处去）；
 *   3. 客户端的开放面恰好等于表：客户端转发而表里没有的，就是「漏登记」——工作线程拒绝，台库档下 500；
 *      表里有而客户端没转发的，调用处拿不到（少写一个转发）。
 *   「漏登记」正是这一片踩的坑：新方法在核心类上有、客户端也转发了，唯独没进表。
 *
 * 加载这两个模块没有副作用：只定义类和常量，不碰库、不起线程。
 *
 *   node scripts/bench-store-methods-test.mjs
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
void ROOT;
let pass = 0, fail = 0;
const check = (ok, label, detail) => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 700)}）`}`); };

try {
  const coreMod = await import('../server/src/services/bench-store-core.ts');
  const clientMod = await import('../server/src/services/bench-store.ts');
  const { BenchStoreCore, BENCH_METHODS } = coreMod;
  const Client = clientMod.BenchStore;
  check(typeof BenchStoreCore === 'function' && BENCH_METHODS instanceof Map, '核心模块导出 BenchStoreCore 与 BENCH_METHODS');
  check(typeof Client === 'function', '客户端模块导出 BenchStore');

  /** 原型上自己的、除构造外的函数 */
  const publicMethods = (proto) => Object.getOwnPropertyNames(proto).filter((k) => k !== 'constructor' && typeof proto[k] === 'function');
  const coreMethods = publicMethods(BenchStoreCore.prototype);
  const tableNames = [...BENCH_METHODS.keys()];
  const everyKindOk = [...BENCH_METHODS.values()].every((v) => v === 'read' || v === 'write');

  // 1. 表里每个名字都是核心类的公开方法
  const dangling = tableNames.filter((n) => !coreMethods.includes(n));
  check(dangling.length === 0, `表里的 ${tableNames.length} 个名字在核心类上都有`, dangling);
  check(everyKindOk, '表里每一项都标成 read 或 write');

  // 2. 客户端：每个转发方法里写的名字和自己一致
  const clientMethods = publicMethods(Client.prototype);
  const forwards = new Map();
  for (const k of clientMethods) { const m = /this\.rpc\('([A-Za-z0-9]+)'/.exec(String(Client.prototype[k])); if (m) forwards.set(k, m[1]); }
  const mismatched = [...forwards].filter(([k, v]) => k !== v);
  check(mismatched.length === 0, '转发的名字和转发方法自己的名字一致', mismatched);

  // 3. 客户端的开放面恰好等于表
  const forwardedNotInTable = [...forwards.keys()].filter((k) => !BENCH_METHODS.has(k));
  check(forwardedNotInTable.length === 0, `客户端转发的 ${forwards.size} 个方法都登记在表里（漏登记的会在台库档下 500）`, forwardedNotInTable);
  const inTableNotForwarded = tableNames.filter((n) => !forwards.has(n));
  check(inTableNotForwarded.length === 0, '表里每个方法客户端都有转发', inTableNotForwarded);
  const forwardedNotOnCore = [...forwards.values()].filter((v) => !coreMethods.includes(v));
  check(forwardedNotOnCore.length === 0, '客户端转发的名字在核心类上都有', forwardedNotOnCore);
  // 客户端除转发外的公开方法只有这两个：一个是本地标记、一个是转发本身
  const nonForwarding = clientMethods.filter((k) => !forwards.has(k));
  check(JSON.stringify(nonForwarding) === JSON.stringify(['retire', 'rpc']), '客户端不经转发的公开方法只有 retire 和 rpc', nonForwarding);

  // 这一片新加的那个方法在表里（当初就是漏了它）
  check(BENCH_METHODS.get('appFilesByIds') === 'read', 'appFilesByIds 登记为读操作');
  check(coreMethods.includes('appFilesByIds') && forwards.get('appFilesByIds') === 'appFilesByIds', 'appFilesByIds 核心有、客户端也转发');

  const open = coreMethods.filter((m) => BENCH_METHODS.has(m));
  console.log(`  （核心 ${coreMethods.length} 个方法，其中开放 ${open.length} 个 = 表 ${tableNames.length} 项 = 客户端转发 ${forwards.size} 个）`);
} catch (e) {
  check(false, '这一节跑完', (e && e.stack) || String(e));
}

console.log(`\nbench-store-methods: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
