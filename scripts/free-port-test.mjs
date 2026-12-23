#!/usr/bin/env node
/** scripts/lib/free-port.mjs 的正反例：端口不重复、相邻端口一并预留、被占的端口不会发出、几个进程同时取也不撞、withPortRetry 只对端口原因重试。 */
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { freePort, withPortRetry } from './lib/free-port.mjs';

if (process.argv[2] === '--take') { // 子进程：取够数，一行打出来，等父进程关掉输入再退（取到的端口这期间一直算占着）
  const mine = []; for (let i = 0; i < 100; i++) mine.push(await freePort());
  console.log(`TAKEN ${JSON.stringify(mine)}`);
  process.stdin.resume(); await new Promise((r) => process.stdin.on('end', r)); process.exit(0);
}
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n} ${x}`); } };
const listen = (port) => new Promise((resolve) => { const s = createServer(); s.once('error', () => resolve(null)); s.listen(port, '127.0.0.1', () => resolve(s)); });

const ports = [];
for (let i = 0; i < 40; i++) ports.push(await freePort());
ok('连取 40 次互不重复', new Set(ports).size === 40);
ok('相邻的 +1 也没被别的次发出', ports.every((p) => !ports.includes(p + 1)));
ok('都在 1024–65534 内', ports.every((p) => p > 1024 && p <= 65534));

// 发出的端口 +1 没有监听（脚本里有「业务端口 + 1 没有监听」的断言）
const probe = await listen(ports[0] + 1);
ok('发出端口的 +1 可以被占用（确实空闲）', probe !== null);
probe?.close();

// 反例：被占的端口不会发出——占住一批，再取，结果里不含被占的
const held = [];
for (let i = 0; i < 5; i++) { const s = await listen(0); held.push(s); }
const heldPorts = held.map((s) => s.address().port);
const more = [];
for (let i = 0; i < 20; i++) more.push(await freePort());
ok('被占着的端口不会再发出', more.every((p) => !heldPorts.includes(p) && !heldPorts.includes(p + 1)));
held.forEach((s) => s.close());

// 确定性用例：把随机数钉死，让「随机挑中的端口」每次都是同一个，才能区分「查了已发端口/相邻端口」和「碰巧没撞上」
{
  const realRandom = Math.random;
  try {
    Math.random = () => 0.5; // 候选端口恒为 26000
    const first = await freePort();
    const second = await freePort();
    ok('随机挑中同一个端口时，第二次不会再发出同一个端口，也不发相邻的（已发端口记录有效）', first !== second && Math.abs(first - second) > 1, { first, second });
    Math.random = () => 0.6; // 候选端口恒为 27200
    const blocker = await listen(27201);
    if (blocker) {
      const got = await freePort();
      ok('随机挑中的端口的 +1 被别的进程占着：跳过它，不发出（相邻端口检查有效）', got !== 27200 && got !== 27201, { got });
      blocker.close();
    } else ok('（跳过）27201 本机已被占，无法构造相邻被占的场景', true);
  } finally { Math.random = realRandom; }
}

// 几个进程同时取：CI 里身份套件和变异测试在一台机器上同时起实例，「取到端口」到「实例绑上」之间别的进程不能拿到同一个
{
  const kids = Array.from({ length: 8 }, () => spawn(process.execPath, [import.meta.filename, '--take'], { stdio: ['pipe', 'pipe', 'inherit'] }));
  const lists = await Promise.all(kids.map((k) => new Promise((resolve) => { createInterface({ input: k.stdout }).on('line', (l) => { if (l.startsWith('TAKEN ')) resolve(JSON.parse(l.slice(6))); }); k.once('exit', () => resolve([])); })));
  const owner = new Map(), clash = [];
  lists.forEach((l, k) => l.forEach((p) => { for (const q of [p, p + 1]) { if (owner.has(q) && owner.get(q) !== k) clash.push(q); owner.set(q, k); } }));
  ok('8 个进程同时各取 100 次：端口（连同相邻的 +1）没有一个重了', lists.every((l) => l.length === 100) && clash.length === 0, JSON.stringify({ 取到: lists.map((l) => l.length), 撞了: clash.length }));
  const theirs = lists[0][0], realRandom = Math.random;
  let again = 0;
  try { Math.random = () => (theirs - 20000 + 0.5) / 12000; again = await freePort(); } finally { Math.random = realRandom; } // 随机挑中的恒为别的进程取走、还没绑上的那一个
  ok('别的进程取走、还没绑上的端口，本进程挑中了也不发出', again !== theirs && !owner.has(again), JSON.stringify({ theirs, again }));
  kids.forEach((k) => k.stdin.end());
}

// withPortRetry
let calls = 0;
const r1 = await withPortRetry(async () => { if (++calls < 3) { const e = new Error('listen EADDRINUSE: address already in use'); throw e; } return 'ok'; }, 3, () => {});
ok('端口被占：换端口重试，第 3 次成功', r1 === 'ok' && calls === 3);
calls = 0;
let err1 = null;
try { await withPortRetry(async () => { calls++; throw new Error('隔离实例没起来：{"reason":"surface-not-listening"}'); }, 3, () => {}); } catch (e) { err1 = e; }
ok('一直占着：重试到上限后照实抛出', err1 && calls === 3);
calls = 0;
let err2 = null;
try { await withPortRetry(async () => { calls++; throw new Error('SyntaxError: 代码改坏了'); }, 3, () => {}); } catch (e) { err2 = e; }
ok('别的原因（代码起不来）不重试，直接抛', err2 && calls === 1);

// 原来一百多个脚本各抄了一份「起个空壳服务听 0 端口、记下号、马上关掉」，抄的那份不占住，两套测试同机并行时偶发起不来。都收进共享件，不再各写各的
const picksOwn = (s) => /(\w+) = (?:\w+\.)?\w*[sS]erver\(\)(?:;[\s\S]{0,200}?\b\1)?\.listen\(0\b[\s\S]{0,300}?\b\1\.close\(/.test(s) || /\d{4,5} \+ Math\.floor\(Math\.random\(\)/.test(s);
const own = readdirSync(import.meta.dirname).filter((f) => f.endsWith('.mjs') && f !== 'free-port-test.mjs' && picksOwn(readFileSync(`${import.meta.dirname}/${f}`, 'utf8')));
ok('脚本都用共享件取端口，没有自己抄一份的', own.length === 0, own.join('、'));

console.log(`free-port-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
