#!/usr/bin/env node
/**
 * server/src 里写死的正则，拿长串去比都要很快答完。写法不巧时（两段重复能配同一个字，或者从每个位置都重数一遍），
 * 长度翻倍、用时翻四倍甚至翻不完，一个请求就能让整个市场不应答。
 * 做法：把正则拆开，对每个会重复的地方造一个串——前面配得上、这里重复很多遍、最后配不上——限时去比；三次都超时才算。
 * 被拦住了怎么改：先限长度再比；或者在重复前面加 (?<!同一类字)，让它只从头数一遍；或者不用正则。
 *   node scripts/regex-linear-unit.mjs            查 server/src
 *   node scripts/regex-linear-unit.mjs --list     连查了多少处一起打出来
 */
import { createRequire } from 'node:module';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OverTime, within } from '../server/src/time-limit.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), N = 24_000, LIMIT = 60;
const ts = createRequire(new URL('../web/package.json', import.meta.url))('typescript');
const CANDIDATES = [...' a0Z-_./,:;"\'<>()[]{}=+*?!@#$%&|~`^\\\t\n\r', '中', '，', '。', '「', '“', '：', '\u0000', '\u00a0', 'é', ...'bcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXY123456789'];

/** 拆成节点：one（配一个字）、group（几个分支）、look（断言，不占字）、rep（重复）。够造样本就行 */
export function parse(src, flags = '') {
  let i = 0;
  const f = flags.replace(/[^iusv]/g, '');
  const one = (text) => { const re = new RegExp(`^(?:${text})$`, f); return { one: text, set: CANDIDATES.filter((c) => re.test(c)) }; };
  const atom = () => {
    const from = i, c = src[i++];
    if (c === '(') {
      const m = /^\?(?:<[=!]|[=!:]|<[^>]*>)/.exec(src.slice(i));
      if (m) i += m[0].length;
      const branches = alt(); i++;
      return m && /[=!]$/.test(m[0]) ? { look: true } : { group: branches };
    }
    if (c === '^' || c === '$') return { look: true };
    if (c === '[') { while (src[i] !== ']') i += src[i] === '\\' ? 2 : 1; i++; return one(src.slice(from, i)); }
    if (c === '\\') {
      const m = /^(?:[bB])/.exec(src.slice(i)); if (m) { i++; return { look: true }; }
      const e = /^(?:u\{[^}]*\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[pP]\{[^}]*\}|k<[^>]*>|c[A-Za-z]|[1-9]|[^])/.exec(src.slice(i)); i += e[0].length;
      return /^(?:[1-9]|k<)/.test(e[0]) ? { look: true } : one(src.slice(from, i));
    }
    return one(c);
  };
  const alt = () => {
    const out = [[]];
    while (i < src.length && src[i] !== ')') {
      if (src[i] === '|') { i++; out.push([]); continue; }
      const a = atom(), q = /^(?:([*+?])|\{(\d+)(,?)(\d*)\})\??/.exec(src.slice(i));
      if (!q) { out.at(-1).push(a); continue; }
      i += q[0].length;
      const min = q[1] ? (q[1] === '+' ? 1 : 0) : Number(q[2]), max = q[1] ? (q[1] === '?' ? 1 : Infinity) : q[3] ? (q[4] ? Number(q[4]) : Infinity) : min;
      out.at(-1).push({ rep: a, min, max });
    }
    return out;
  };
  return alt();
}

/** 一串节点配得上的一个样本；pick 决定每个字挑哪个 */
const sample = (nodes, pick) => nodes.map((n) => n.look ? '' : n.one !== undefined ? pick(n.set) : n.group ? sample(n.group[0], pick) : sample([n.rep], pick).repeat(Math.max(1, Math.min(n.min, 50)))).join('');

/** 每个会重复很多遍的地方：它前面配得上的样本、它自己能重复的样子 */
export function attacks(tree) {
  const ones = [], out = [];
  (function walk(list) { for (const seq of list) for (const n of seq) (function go(x) { if (x.set) ones.push(x.set); if (x.group) walk(x.group); if (x.rep) go(x.rep); })(n); })(tree);
  // 能配的地方完全一样的字，留一个就够
  const kinds = [...new Map(CANDIDATES.map((c) => [ones.map((s) => Number(s.includes(c))).join(''), c])).values()];
  const first = (set) => set[0] ?? '';
  (function walk(list, before) {
    for (const seq of list) for (const [k, n] of seq.entries()) {
      const pre = before + sample(seq.slice(0, k), first), inner = n.rep ?? n;
      if (n.rep && n.max > 1000) {
        const pumps = inner.set ? kinds.filter((c) => inner.set.includes(c)) : inner.group ? inner.group.flatMap((b) => [...new Set(kinds.map((c) => sample([{ group: [b] }], (set) => set.includes(c) ? c : first(set))))]) : [];
        // 「什么字都能配」的重复后面跟着一段固定的字：把那一段重复很多遍，它就不知道该停在哪一段
        if (inner.set?.length > 60) { const next = seq.slice(k + 1), end = next.findIndex((x) => x.rep); pumps.push(sample(end < 0 ? next : next.slice(0, end), first)); }
        for (const pump of new Set(pumps)) if (pump) out.push({ pre, pump });
      }
      if (inner.group) walk(inner.group, pre);
    }
  })(tree, '');
  return out;
}

// 只拿网址路径去比的：请求行里不会有换行，末尾的 .* 一路配到底，慢不起来。这几条只用没有换行的串去试
const URL_PATH = new Set(['^\\/go\\/(\\d+)(.*)$', '^\\/apps\\/([a-z0-9][a-z0-9-]*)\\/?(.*)$', '^\\/sop\\/([a-z0-9][a-z0-9-]*)\\/?(.*)$']);
const ENDS = ['\u0000', '', '\n\u0000', ' ', 'x', '"', '<'];
/** 比得慢的话返回让它慢的串的说法，否则返回空串 */
export function slow(src, flags) {
  const re = new RegExp(src, flags.replace(/[gy]/g, ''));
  for (const { pre, pump } of attacks(parse(src, flags))) for (const head of new Set([pre, '', '\u0001'])) for (const end of ENDS) {
    const text = head + pump.repeat(Math.ceil(N / pump.length)) + end;
    if (URL_PATH.has(src) && /[\r\n]/.test(text)) continue;
    let over = 0;
    while (over < 3) { try { within(LIMIT, () => re.test(text)); break; } catch (e) { if (!(e instanceof OverTime)) throw e; over++; } }
    if (over === 3) return `${JSON.stringify(head)} 加 ${N} 个字的 ${JSON.stringify(pump)} 再加 ${JSON.stringify(end)}`;
  }
  return '';
}

function literals(dir) {
  const found = new Map();
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) read(p); } };
  const read = (p) => {
    const sf = ts.createSourceFile(p, readFileSync(p, 'utf8'), ts.ScriptTarget.Latest, true);
    (function visit(n) {
      if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) {
        const at = `${relative(ROOT, p)}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
        found.set(n.text, [...(found.get(n.text) ?? []), at]);
      }
      ts.forEachChild(n, visit);
    })(sf);
  };
  walk(dir);
  return found;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let pass = 0, fail = 0;
  const ok = (name, cond, x = '') => { if (cond) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name} ${x}`); } };
  const t0 = performance.now();
  // 先证明这把尺子量得准：慢的写法都认得出，改好的写法不误报
  const BAD = ['(\\d+,?)+$', '^\\s*(null|none)?\\s*$', '\\/+$', 'x\\s*=\\s*\\s*y', '^(a|a)*$', '^([a-z]+)*$', '<!--.*-->.*-->z', '\\s+WHERE\\s+(.+)$', '^-+|-+$'];
  const GOOD = ['(?<!\\/)\\/+$', '^\\d{4}-\\d{2}$', '^[a-z][a-z0-9-]{0,31}$', '^\\s*\\S+$', '(?:^|;)name=([^;]+)', '^(?:[a-z]+,)*$'];
  ok(`慢的写法 ${BAD.length} 种都认得出`, BAD.every((s) => slow(s, '')), BAD.filter((s) => !slow(s, '')).join('  '));
  ok(`改好的写法 ${GOOD.length} 种不误报`, GOOD.every((s) => !slow(s, '')), GOOD.filter((s) => slow(s, '')).join('  '));
  const all = literals(join(ROOT, 'server/src'));
  if (process.argv.includes('--list')) console.log(`  · ${all.size} 个不同的正则，造了 ${[...all.keys()].reduce((n, k) => { const m = /^\/(.*)\/([a-z]*)$/s.exec(k); return n + attacks(parse(m[1], m[2])).length; }, 0)} 组串`);
  const bad = [];
  for (const [text, at] of all) { const m = /^\/(.*)\/([a-z]*)$/s.exec(text), why = slow(m[1], m[2]); if (why) bad.push(`\n      ${at.join(' ')}\n        ${text}\n        ${why}`); }
  ok(`server/src 里 ${all.size} 个正则拿 ${N} 字的长串去比都在 ${LIMIT} 毫秒内答完`, all.size > 300 && !bad.length, bad.join('') + '\n      改法见本文件开头');
  console.log(`regex-linear-unit: ${pass} 通过 / ${fail} 失败（${((performance.now() - t0) / 1000).toFixed(1)} 秒）`);
  process.exit(fail ? 1 : 0);
}
