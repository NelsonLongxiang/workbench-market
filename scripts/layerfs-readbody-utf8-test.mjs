// ReadBody must decode a UTF-8 request body as ONE byte stream, not chunk by chunk.
// Pure synthetic byte streams through a real node Readable; no network, no DB, no project data.
// Loads the adapter's real readBody from source text so the test exercises the shipped line.
// Ticket 5bd37f5f. Exit 0 = all pass, 1 = a check failed.
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const src = readFileSync('deploy/layerfs-svc.mjs', 'utf8');
const start = src.indexOf('const readBody =');
assert.ok(start >= 0, 'readBody anchor not found in adapter source');
const end = src.indexOf('\n', src.indexOf('req.on(\'end\'', start)); // single logical line (may span comment-free source lines)
const line = src.slice(start, end);
// The adapter runs as a Node module where Buffer is global; expose it to the sliced line too.
const ctx = vm.createContext({ Buffer });
vm.runInContext(line + '\nglobalThis.__readBody = readBody;', ctx);
const readBody = ctx.__readBody;

// Emit the exact bytes in the given chunk sizes (no decoding anywhere on this side).
const reqOf = (bytes, chunks) => {
  const sizes = [];
  for (let o = 0; o < bytes.length;) { const n = Math.min(chunks, bytes.length - o); sizes.push(n); o += n; }
  const parts = sizes.map((n, i) => { const o = sizes.slice(0, i).reduce((a, b) => a + b, 0); return bytes.subarray(o, o + n); });
  const req = Readable.from(parts);
  return Object.assign(req, { headers: {} });
};
const body = (obj) => Buffer.from(JSON.stringify(obj), 'utf8');
// readBody runs in a vm context: its JSON.parse results have another realm's Object.prototype, so
// strict deepEqual would fail on prototype identity. Compare canonical JSON instead.
const canon = (v) => JSON.stringify(v);
const sameJson = (a, b, msg) => assert.equal(canon(a), canon(b), msg);
const digest = (files) => files.map((f) => f.path + '\0' + Buffer.from(f.content, 'utf8').toString('base64')).join('\n');

let failed = 0;
const check = (name, fn) => { try { fn(); console.log('PASS ' + name); } catch (e) { failed++; console.log('FAIL ' + name + ' :: ' + String(e.message).split('\n')[0].slice(0, 160)); } };
const run = async (name, bytes, sizes, expect) => {
  const out = await readBody(reqOf(bytes, sizes));
  check(name, () => expect(out));
};

const FF1B = Buffer.from([0xEF, 0xBC, 0x9B]); // fullwidth semicolon U+FF1B
const FF1A = Buffer.from([0xEF, 0xBC, 0x9A]); // fullwidth colon    U+FF1A
const A = Buffer.from('a', 'utf8');
const pad = Buffer.from('x'.repeat(64), 'utf8');
const emoji = Buffer.from([0xF0, 0x9F, 0x98, 0x80]); // U+1F600, 4 bytes

// A byte stream whose multi-byte char sits at a chosen offset, so a chunk size cuts it.
// content = <offset filler bytes> + <char>; wrap() adds the JSON around it exactly once.
const streamWithCharAt = (char, offset) => Buffer.concat([Buffer.alloc(offset, 0x78), char]);
const wrap = (inner) => Buffer.concat([Buffer.from('{"files":[{"path":"a","content":"', 'utf8'), inner, Buffer.from('"}],"message":"m"}', 'utf8')]);
const original = (inner) => JSON.parse(wrap(inner).toString('utf8')); // decode once = ground truth

// ── RED on the unmodified implementation: 3-byte char split across chunks ──
for (const [tag, char] of [['U+FF1B', FF1B], ['U+FF1A', FF1A]]) {
  for (const cut of [1, 2]) {
    const inner = streamWithCharAt(char, 64);
    const bytes = wrap(inner);
    const good = original(inner);
    // place the cut inside the 3-byte char: cut = 1 leaves 2 bytes in the next chunk, cut = 2 leaves 1
    const charAt = bytes.indexOf(char);
    assert.ok(charAt > 0, 'multi-byte char not found in body');
    const head = charAt + cut; // cut bytes of the char stay in chunk 0, the rest land in chunk 1
    await run('split ' + tag + ' cut=' + cut + ' (1+2 / 2+1 across chunks) decodes intact', bytes, head, (out) => {
      sameJson(out, good, 'body must equal the once-decoded ground truth');
    });
  }
}

// ── Compatibility controls (must hold before and after the fix) ──
const big = '中'.repeat(40000) + '；：。';
const ascii = A.toString() + pad.toString();
const many = { files: [{ path: 'a', content: '第一；' }, { path: 'b', content: 'x：y' }], message: '目录：文件' };
await run('whole body in one chunk', body({ files: [{ path: 'a', content: '；：' }], message: 'm' }), 1 << 20, (out) => sameJson(out, { files: [{ path: 'a', content: '；：' }], message: 'm' }));
await run('16K-aligned chunks with CJK and fullwidth punctuation', body({ files: [{ path: 'a', content: big }], message: 'm' }), 16384, (out) => sameJson(out, { files: [{ path: 'a', content: big }], message: 'm' }));
await run('emoji (4-byte) split 2+2 across chunks', wrap(streamWithCharAt(emoji, 64)), wrap(streamWithCharAt(emoji, 64)).length - 2 - 2, (out) => sameJson(out, original(streamWithCharAt(emoji, 64))));
await run('pure ASCII, one byte per chunk', body({ files: [{ path: 'a', content: ascii }], message: 'm' }), 1, (out) => sameJson(out, { files: [{ path: 'a', content: ascii }], message: 'm' }));
await run('empty body -> {} (existing contract)', Buffer.alloc(0), 4096, (out) => sameJson(out, {}));
await run('empty file content preserved', body({ files: [{ path: 'e', content: '' }], message: 'm' }), 7, (out) => sameJson(out, { files: [{ path: 'e', content: '' }], message: 'm' }));
await run('invalid JSON -> {} (existing contract, unchanged)', Buffer.from('{not json', 'utf8'), 3, (out) => sameJson(out, {}));
await run('multi-file body, one byte per chunk: per-file digest equals ground truth', body(many), 1, (out) => assert.equal(digest(out.files), digest(many.files), 'every file content must round-trip byte-exact'));

console.log(failed ? 'RESULT FAIL ' + failed : 'RESULT PASS');
process.exit(failed ? 1 : 0);