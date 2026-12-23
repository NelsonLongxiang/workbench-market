#!/usr/bin/env node
/**
 * 上线冷备的两趟拷贝：服务还在跑时先拷一份，停下之后只补改过的。停机只花在补差上，打包和算摘要等新容器就绪之后再对着副本做。
 *
 *   node scripts/volume-copy.mjs --from <数据目录> --stage <暂存目录>           # 热拷贝：服务照常跑，可以反复跑
 *   node scripts/volume-copy.mjs --from <数据目录> --stage <暂存目录> --final   # 停机之后补差：退出码 0 才算冷备成了
 *   node scripts/volume-copy.mjs --stage <暂存目录> --manifest                  # 新容器就绪之后：补上摘要、写出清单（不看源）
 *
 * 暂存目录里是：data/（副本）、state.json（上一趟记下的）、manifest.sha256（停机那趟成了、又跑过 --manifest 才有，`sha256sum -c` 能直接核）。
 *
 * 哪些不用再拷：源文件的 inode、大小、mtime、ctime 都和上一趟记的一样，副本也没被人动过。ctime 改不回去，把 mtime 设回原样的改动也认得出。
 * 两类一律当改过：上一趟拷的时候两秒之内刚改过的（同一个时间刻度里可能又改了一次），和 SQLite 的 -shm（经内存映射写，时间不一定跟着动）。
 * 要拷的一块一块和副本对着比：一样的不动，不一样的写过去、再读回来核，所以副本的每个字节都和源比过。大库只改了几页，就只写那几块。
 * 停机那趟不算摘要（比对着比还慢），留给 --manifest；它最后再把两边整个走一遍，源中途变过、多了少了、大小权限对不上都算没成。
 * 有两样不照原样：硬链接拷成几份一样的文件；扩展属性和 ACL 不带。
 *
 * 只在暂存目录里删东西，而且那里要么是空的、要么是这个脚本自己建的；源目录只读（容器里请挂 :ro）。标准输出只有一行 JSON；没成退出 1，用法不对退出 2。
 */
import { closeSync, constants, existsSync, fchmodSync, fchownSync, fstatSync, ftruncateSync, futimesSync, lchownSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync, writeSync, chmodSync, chownSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, sep } from 'node:path';
import { parseArgs } from 'node:util';

const MARK = 'wm-volume-copy/1', SETTLED_NS = 2_000_000_000n, ROOT = process.getuid?.() === 0;
const BUF = Buffer.allocUnsafe(1 << 20), BACK = Buffer.allocUnsafe(1 << 20);
const secs = (ns) => Number(ns) / 1e9;
const idOf = (st) => `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;

/** 走一遍目录。路径都是相对的、父目录在前；套接字、管道、设备不拷，只报名字；走的时候没了的记在 gone */
function walk(root) {
  const entries = new Map(), special = [], gone = [];
  const visit = (rel) => {
    let names; try { names = readdirSync(join(root, rel), 'buffer').map((b) => { const s = b.toString(); if (!Buffer.from(s).equals(b)) throw new Error(`有个名字不是 UTF-8，这个脚本拷不了：${join(rel, s)}`); return s; }).sort(); } catch (e) { if (e.code !== 'ENOENT') throw e; gone.push(rel); return; }
    for (const name of names) {
      const r = rel ? `${rel}/${name}` : name, at = join(root, r);
      let st, link; try { st = lstatSync(at, { bigint: true }); if (st.isSymbolicLink()) link = readlinkSync(at); } catch (e) { if (e.code !== 'ENOENT') throw e; gone.push(r); continue; }
      const kind = st.isDirectory() ? 'd' : st.isFile() ? 'f' : link !== undefined ? 'l' : '';
      if (!kind) { special.push(r); continue; }
      entries.set(r, { kind, link, id: idOf(st), size: Number(st.size), mode: Number(st.mode & 0o7777n), uid: Number(st.uid), gid: Number(st.gid), atimeNs: st.atimeNs, mtimeNs: st.mtimeNs });
      if (kind === 'd') visit(r);
    }
  };
  visit('');
  return { entries, special, gone };
}

function hashOf(file) {
  const fd = openSync(file, 'r'), h = createHash('sha256');
  try { for (let n; (n = readSync(fd, BUF, 0, BUF.length, null)) > 0;) h.update(BUF.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest('hex');
}

/** 副本在 pos 处的这一段，是不是正好等于 want */
function sameAt(fd, want, pos) {
  let got = 0;
  for (let n; got < want.length && (n = readSync(fd, BACK, got, want.length - got, pos + got)) > 0;) got += n;
  return got === want.length && want.equals(BACK.subarray(0, got));
}

/**
 * 让副本和源一样，权限、属主、时间也照原样。sha 是源的摘要，不要就不算。
 * steady：拷的前后源文件没变过；settled：而且不是两秒之内刚改的
 */
function copyFile(src, dst, withSha) {
  const from = openSync(src, constants.O_RDONLY | constants.O_NOFOLLOW), h = withSha ? createHash('sha256') : null;
  let before, after, now, pos = 0, written = 0;
  try {
    before = fstatSync(from, { bigint: true });
    const to = openSync(dst, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try {
      for (let n; (n = readSync(from, BUF, 0, BUF.length, pos)) > 0; pos += n) {
        const part = BUF.subarray(0, n);
        h?.update(part);
        if (sameAt(to, part, pos)) continue;
        for (let o = 0; o < n;) o += writeSync(to, part, o, n - o, pos + o);
        if (!sameAt(to, part, pos)) throw new Error(`副本读回来和源不一样：${dst}`);
        written += n;
      }
      ftruncateSync(to, pos);
      if (ROOT) fchownSync(to, Number(before.uid), Number(before.gid));
      fchmodSync(to, Number(before.mode & 0o7777n));
      futimesSync(to, secs(before.atimeNs), secs(before.mtimeNs));
    } finally { closeSync(to); }
    now = BigInt(Date.now()) * 1_000_000n; // 先取时刻再看源文件：看过之后才有的改动，ctime 一定比它晚
    after = fstatSync(from, { bigint: true });
  } finally { closeSync(from); }
  const steady = idOf(before) === idOf(after);
  return { sha: h?.digest('hex') ?? null, written, steady, src: idOf(after), settled: steady && now - after.ctimeNs > SETTLED_NS && !dst.endsWith('-shm') };
}

function takeLock(b) {
  const lock = join(b, 'lock');
  try { closeSync(openSync(lock, 'wx')); } catch (e) { if (e.code !== 'EEXIST') throw e; throw new Error(`另一趟还没完。确认没有在跑，就删掉 ${lock}`); }
  return () => rmSync(lock, { force: true });
}
const readState = (b) => { try { const s = JSON.parse(readFileSync(join(b, 'state.json'), 'utf8')); return s?.mark === MARK ? s : null; } catch { return null; } };
const writeState = (b, s) => { const f = join(b, 'state.json'); writeFileSync(f + '.new', JSON.stringify({ mark: MARK, ...s })); renameSync(f + '.new', f); };

function volumeCopy({ from, stage, final = false }) {
  const t0 = performance.now();
  if (!existsSync(from) || !lstatSync(realpathSync(from)).isDirectory()) throw new Error(`没有这个目录：${from}`);
  mkdirSync(stage, { recursive: true });
  const a = realpathSync(from), b = realpathSync(stage);
  if (a === b || a.startsWith(b.endsWith(sep) ? b : b + sep) || b.startsWith(a.endsWith(sep) ? a : a + sep)) throw new Error('数据目录和暂存目录不能是同一个，也不能一个套着另一个');
  const data = join(b, 'data');
  let known = {};
  if (readdirSync(b).length) {
    const s = readState(b);
    if (!s) throw new Error(`暂存目录里有东西，又没有这个脚本记的 state.json，不动它：${stage}`);
    known = s.files ?? {};
  } else writeState(b, { files: {} });
  chmodSync(b, 0o700); // 副本里有主库和密钥文件：别的用户进不来
  const unlock = takeLock(b);
  try {
    rmSync(join(b, 'manifest.sha256'), { force: true }); // 有这份清单，就说明副本是停机那趟留下的
    const S = walk(a);
    if (![...S.entries.values()].some((e) => e.kind === 'f')) throw new Error(`数据目录里一个文件都没有，多半是卷名写错了：${from}`);
    mkdirSync(data, { recursive: true });
    const D = walk(data).entries;
    let removed = 0;
    for (const [rel, d] of D) if (S.entries.get(rel)?.kind !== d.kind) { rmSync(join(data, rel), { recursive: true, force: true }); D.delete(rel); removed++; }
    const files = {}, unhashed = {}, copied = [], out = { files: 0, bytes: 0, copied_files: 0, copied_bytes: 0, written_bytes: 0, removed, moving: 0 };
    for (const [rel, e] of S.entries) {
      const src = join(a, rel), dst = join(data, rel), d = D.get(rel);
      if (e.kind === 'd') { if (!d) mkdirSync(dst); else if (!ROOT) chmodSync(dst, 0o700); continue; }
      if (e.kind === 'l') { if (d?.link !== e.link) { if (d) unlinkSync(dst); symlinkSync(e.link, dst); } if (ROOT) lchownSync(dst, e.uid, e.gid); continue; }
      const k = known[rel];
      if (k && d && k[0] === e.id && k[1] === d.id) { files[rel] = k; out.files++; out.bytes += e.size; continue; }
      if (d && !ROOT) chmodSync(dst, 0o600);
      let c; try { c = copyFile(src, dst, !final); } catch (x) { if (x.code !== 'ENOENT' || final) throw x; S.gone.push(rel); continue; }
      if (!c.steady) { if (final) throw new Error(`停机这一趟里源还在变：${rel}`); out.moving++; }
      const st = lstatSync(dst, { bigint: true });
      if (final) unhashed[rel] = [c.settled ? c.src : null, idOf(st)];
      else if (c.settled) files[rel] = [c.src, idOf(st), c.sha];
      copied.push([rel, Number(st.size), c.written]);
      out.files++; out.bytes += Number(st.size); out.copied_files++; out.copied_bytes += Number(st.size); out.written_bytes += c.written;
    }
    for (const [rel, e] of [...S.entries].reverse()) if (e.kind === 'd') { const p = join(data, rel); if (ROOT) chownSync(p, e.uid, e.gid); chmodSync(p, e.mode); utimesSync(p, secs(e.atimeNs), secs(e.mtimeNs)); }
    const tCopied = performance.now();
    if (final) {
      const S2 = walk(a), D2 = walk(data).entries, bad = [];
      if (S.gone.length || S2.gone.length) bad.push(...S.gone, ...S2.gone);
      for (const [rel, e] of S.entries) if (S2.entries.get(rel)?.id !== e.id) bad.push(rel);
      for (const rel of S2.entries.keys()) if (!S.entries.has(rel)) bad.push(rel);
      if (bad.length) throw new Error(`停机这一趟里源还在变：${bad.slice(0, 5).join('、')}（共 ${bad.length} 处）`);
      for (const [rel, e] of S.entries) { const d = D2.get(rel); if (!d || d.kind !== e.kind || (e.kind === 'f' && d.size !== e.size) || (e.kind !== 'l' && d.mode !== e.mode) || (ROOT && (d.uid !== e.uid || d.gid !== e.gid)) || d.link !== e.link) bad.push(rel); }
      for (const rel of D2.keys()) if (!S.entries.has(rel)) bad.push(rel);
      if (bad.length) throw new Error(`副本和源对不上：${bad.slice(0, 5).join('、')}（共 ${bad.length} 处）`);
    }
    writeState(b, final ? { files, unhashed } : { files });
    out.largest = copied.sort((x, y) => y[1] - x[1]).slice(0, 5); // [路径, 大小, 其中真写了多少]
    return { ok: true, pass: final ? 'final' : 'hot', ...out, dirs: [...S.entries.values()].filter((e) => e.kind === 'd').length, links: [...S.entries.values()].filter((e) => e.kind === 'l').length, special: S.special, ms: { copy: Math.round(tCopied - t0), check: Math.round(performance.now() - tCopied) } };
  } finally { unlock(); }
}

/** 停机那趟成了之后，给它拷过的文件补上摘要，写出整份清单。副本从那以后被动过一点，就不写 */
function writeManifest({ stage }) {
  const t0 = performance.now(), b = realpathSync(stage), s = readState(b);
  if (!s?.unhashed) throw new Error(`最近一趟不是成了的停机补差，没有可写的清单：${stage}`);
  const unlock = takeLock(b);
  try {
    const data = join(b, 'data'), D = walk(data).entries, shas = {}, bad = [], out = { files: 0, hashed_files: 0, hashed_bytes: 0 };
    for (const [rel, d] of D) {
      if (d.kind !== 'f') continue;
      const k = s.files[rel], u = s.unhashed[rel];
      if (k?.[1] === d.id) shas[rel] = k[2];
      else if (u?.[1] === d.id) { shas[rel] = hashOf(join(data, rel)); if (u[0]) s.files[rel] = [...u, shas[rel]]; out.hashed_files++; out.hashed_bytes += d.size; }
      else bad.push(rel);
      out.files++;
    }
    for (const rel of new Set([...Object.keys(s.files), ...Object.keys(s.unhashed)])) if (!D.has(rel)) bad.push(rel);
    if (bad.length) throw new Error(`停机补差之后副本又被动过：${bad.slice(0, 5).join('、')}（共 ${bad.length} 处）`);
    const line = (rel) => (/[\\\n\r]/.test(rel) ? `\\${shas[rel]}  ${rel.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\r', '\\r')}\n` : `${shas[rel]}  ${rel}\n`);
    const text = Object.keys(shas).sort().map(line).join('');
    writeFileSync(join(b, 'manifest.sha256'), text);
    writeState(b, { files: s.files, unhashed: s.unhashed });
    return { ok: true, pass: 'manifest', ...out, manifest_sha256: createHash('sha256').update(text).digest('hex'), ms: Math.round(performance.now() - t0) };
  } finally { unlock(); }
}

let v = {};
try {
  v = parseArgs({ options: { from: { type: 'string' }, stage: { type: 'string' }, final: { type: 'boolean' }, manifest: { type: 'boolean' } } }).values;
  if (!v.stage || (!v.from && !v.manifest)) throw new Error('--from 和 --stage 都要写（--manifest 只要 --stage）');
  if (v.final && v.manifest) throw new Error('--final 和 --manifest 分两次跑');
} catch (e) { console.error(`${e.message}\n用法：node scripts/volume-copy.mjs --from <数据目录> --stage <暂存目录> [--final]\n      node scripts/volume-copy.mjs --stage <暂存目录> --manifest`); process.exit(2); }
try { console.log(JSON.stringify(v.manifest ? writeManifest(v) : volumeCopy(v))); }
catch (e) { console.log(JSON.stringify({ ok: false, pass: v.manifest ? 'manifest' : v.final ? 'final' : 'hot', error: e.message })); process.exitCode = 1; }
