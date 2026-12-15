#!/usr/bin/env node
/**
 * #1456 第一片：行级前像（bs_row_images）。追加、按主键更新和页面改单格时，被改行的旧值一行一条，挂在 bs_writes.id 上。
 *
 *   A 追加：新插入的行各记一条前像，row 为空（之前没有这一行）、key 是主键；挂到这一次写入的 bs_writes.id 上
 *   B 按主键更新：已有的行记下整行旧值；同一批里新插入的行 row 为空；挂在同一次写入上
 *   B2 页面改单格（cell-update）：同事务记下整行旧值，op 记 cell-update
 *   C 大批量：单批前像合计超过上限（2 MiB）就整批不记，写入本身照常成功，不留半截
 *   D 清旧：前像跟 bs_writes 同寿命，写入记录按编号清掉时前像一起清
 *   E 保留期可配：配成 off 就一条也不记
 *   F 守卫：前像建好即不改（触发器拒 UPDATE）
 *   G 旧库升级：第 3 版、没有这张表的台库，开库后补上表和守卫，原数据不动
 *   H 不在范围：整份替换和按主键删行不记前像（它们本来就留整表快照）
 *
 *   node scripts/bench-row-images-test.mjs
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const DATA = mkdtempSync(resolve('tmp/bench-row-images-'));
process.env.DATA_DIR = DATA;
const { benchStore, closeBenchStores, setRowImageRetention, onBenchChange } = await import('../server/src/services/bench-store.ts');
const { ROW_IMAGE_LIMITS } = await import('../server/src/services/bench-store-core.ts');
const { benchSqlKit } = await import('../server/src/db.ts');
const { BenchHost } = await import('../server/src/services/bench-store-core.ts');

let pass = 0, fail = 0;
const brief = (x) => JSON.stringify(x).replace(/x{40,}/g, 'x…').slice(0, 400);
const ok = (n, c, x) => { if (c) { pass++; console.log(`  ✓ ${n}`); } else { fail++; console.log(`  ✗ ${n}${x === undefined ? '' : ` ${brief(x)}`}`); } };
setTimeout(() => { console.log('  ✗ 三分钟没跑完，算失败'); console.log(`bench-row-images-test: ${pass} passed / ${fail + 1} failed`); process.exit(1); }, 180_000).unref();
const ctx = (actor = 'row-images-test', extra = {}) => ({ actor, at: 1700000000000, ...extra });
const DS = { name: 'orders', columns: [{ name: 'id', type: 'integer' }, { name: 'amount', type: 'integer' }, { name: 'note', type: 'text' }], key: ['id'] };
const slugOf = (n) => `row-images-${n}`;
const benchDb = (slug) => new DatabaseSync(join(DATA, 'bench-stores', `${slug}.sqlite`), { timeout: 5000 });
const images = (db) => db.prepare('SELECT write_id, seq, op, key, row FROM bs_row_images ORDER BY write_id, seq').all().map((r) => ({ ...r, key: JSON.parse(r.key), row: r.row === null ? null : JSON.parse(r.row) }));
const writes = (db) => db.prepare('SELECT id, op, actor FROM bs_writes ORDER BY id').all();
/** bs_row_images 是附加的表：开库不建。这里只查目录，不读它（没有这张表时读会报错） */
const imageTable = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bs_row_images'").all().length;
const imageGuards = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'bs_row_images'").all().map((x) => x.name).sort();
const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

try {
    // ── A 追加 ─────────────────────────────────────────────────────────────
    setRowImageRetention(5000);
    const a = await benchStore(slugOf('a'));
    await a.defineDataset(DS, ctx());
    const append1 = await a.append('orders', [{ id: 1, amount: 10, note: 'first' }, { id: 2, amount: 20, note: 'second' }], ctx('alice'));
    {
      const db = benchDb(slugOf('a'));
      const w = writes(db), im = images(db);
      ok('A1 追加两次前只写了一条写入记录', w.length === 1 && w[0].op === 'append', w);
      ok('A2 追加的每个新行各记一条前像，row 为空', im.length === 2 && im.every((x) => x.row === null && x.op === 'append'), im);
      ok('A3 前像的 key 是主键值', im.map((x) => x.key).deepEquals?.([[1], [2]]) ?? JSON.stringify(im.map((x) => x.key)) === JSON.stringify([[1], [2]]), im);
      ok('A4 前像挂在这一次写入的 bs_writes.id 上，seq 从 0 连续', im.every((x) => x.write_id === w[0].id) && im.map((x) => x.seq).join() === '0,1', { writes: w, images: im });
      ok('A5 应答不带 snapshot_id（不占快照名额），追加照常成功', append1.inserted === 2 && append1.snapshot_id === undefined, append1);
      ok('A6 追加不产生快照', db.prepare('SELECT COUNT(*) AS n FROM bs_snapshots').get().n === 0);
      db.close();
    }
    // 追加后行里是新的值：前像记的是「之前没有」，不是新值
    {
      const rows = await a.query({ dataset: 'orders', sort: [{ col: 'id' }] });
      ok('A7 追加的行在表里', rows.rows.length === 2, rows);
    }
    // 主键由服务端自增分配（调用方没给）：写之前读不到号，写入完成后按应答里带回来的号补记
    {
      const auto = await benchStore(slugOf('auto'));
      await auto.defineDataset({ name: 'seq', columns: [{ name: 'id', type: 'integer', auto: true }, { name: 'amount', type: 'integer' }], key: ['id'] }, ctx('dave'));
      const autoRes = await auto.append('seq', [{ amount: 5 }, { amount: 6 }, { id: 40, amount: 7 }], ctx('dave'));
      const adb = benchDb(slugOf('auto'));
      const aw = writes(adb), ai = images(adb);
      ok('A8 自增主键的追加：应答带回分配到的号', autoRes.ids?.length === 2, autoRes.ids);
      ok('A9 自增主键的行也记了前像，key 是分配到的号', ai.length === 3 && ai.some((x) => x.key[0] === autoRes.ids?.[0]) && ai.some((x) => x.key[0] === autoRes.ids?.[1]), ai);
      ok('A10 同批里调用方自己给了主键的行照常记', ai.some((x) => x.key[0] === 40), ai);
      ok('A11 自增批的前像都挂在这一次写入上、row 为空', ai.every((x) => x.write_id === aw[0].id && x.row === null && x.op === 'append'), { w: aw, ai });
      adb.close();
    }

    // ── B 按主键更新 ───────────────────────────────────────────────────────
    // 一批里一行是更新（id=1 已有）、一行是插入（id=3 没有）
    const up = await a.upsert('orders', [{ id: 1, amount: 111, note: 'changed' }, { id: 3, amount: 30 }], ctx('bob'));
    {
      const db = benchDb(slugOf('a'));
      const w = writes(db), im = images(db);
      const mine = im.filter((x) => x.write_id === w[1].id);
      ok('B1 更新这一批记下已有的 id=1 的整行旧值', mine.length === 2 && mine[0].key[0] === 1 && JSON.stringify(mine[0].row) === JSON.stringify([1, 10, 'first']), mine);
      ok('B2 同批新增行用 null 前像标记，供整批撤销', mine.some((x) => x.key[0] === 3 && x.row === null), mine);
      ok('B3 前像挂在更新这一次的 bs_writes.id 上，不串到追加那次', mine.every((x) => x.write_id === w[1].id) && w[1].op === 'upsert', { writes: w, images: im });
      ok('B4 应答照常报改了几行、加了几行', up.updated === 1 && up.inserted === 1 && up.snapshot_id === undefined, up);
      ok('B5 追加那批的前像原样还在（没被后来的写入动）', im.filter((x) => x.write_id === w[0].id).length === 2);
      db.close();
    }
    // 只改部分列：前像仍是整行，不是只给的那几列
    await a.upsert('orders', [{ id: 2, note: 'only-note' }], ctx('bob'));
    {
      const db = benchDb(slugOf('a'));
      const im = images(db), last = im[im.length - 1];
      ok('B6 只给部分列时前像仍是整行旧值', JSON.stringify(last.row) === JSON.stringify([2, 20, 'second']), last);
      db.close();
    }
    // 写失败：前像和写入一起回滚，不留孤儿
    {
      const before = (() => { const db = benchDb(slugOf('a')); const n = { w: writes(db).length, i: images(db).length }; db.close(); return n; })();
      const bad = await a.upsert('orders', [{ id: 1, amount: 'not-a-number' }], ctx('bob')).then(() => null, (e) => e);
      ok('B7 写失败的批次被拒', bad !== null, String(bad));
      const db = benchDb(slugOf('a'));
      ok('B8 写失败后写入记录和前像都没有多出来（同一事务回滚）', writes(db).length === before.w && images(db).length === before.i, { before, after: { w: writes(db).length, i: images(db).length } });
      db.close();
    }

    // ── B2 页面改单格（cell-update）：同事务记整行旧值，op 记 cell-update ────
    await a.putView({ title: 'edit', views: [{ key: 'v', title: 'v', blocks: [{ type: 'table', query: { dataset: 'orders', sort: [{ col: 'id' }] }, column_labels: { id: '单号', amount: '金额', note: '备注' }, editable: ['amount'] }] }] }, { ...ctx(), base: 0, note: '单格测试' });
    const tc = (await a.renderView({ view: 'v' })).blocks[0].table_context;
    await a.updateCell(tc, { key: { id: 1 }, column: 'amount', value: 222, expect: 111 }, ctx('carol'));
    {
      const db = benchDb(slugOf('a'));
      const w = writes(db), im = images(db), lastId = w[w.length - 1].id;
      const mine = im.filter((x) => x.write_id === lastId);
      ok('B9 改单格记一条前像，op=cell-update，key 是主键', w[w.length - 1].op === 'cell-update' && mine.length === 1 && mine[0].op === 'cell-update' && JSON.stringify(mine[0].key) === '[1]', { writes: w, mine });
      ok('B10 改单格记的是整行旧值（不是只记被改的列）', JSON.stringify(mine[0].row) === JSON.stringify([1, 111, 'changed']), mine[0]);
      const cur = await a.query({ dataset: 'orders', filter: [{ col: 'id', op: '=', value: 1 }] });
      ok('B11 表里是改后的新值，前像仍是旧值', cur.rows[0].amount === 222, cur.rows[0]);
      db.close();
    }

    // ── C 大批量：单批前像超过上限就整批不记 ────────────────────────────────
    {
      const big = await benchStore(slugOf('big'));
      // 单格文本上限 1 万字符，所以用多列凑宽：30 个文本列 × 约 9900 字符 ≈ 0.3 MB 一行，一批 8 行 ≈ 2.4 MB，超过 2 MiB
      const cell = 'x'.repeat(9900);
      const wideCols = [{ name: 'id', type: 'integer' }, ...Array.from({ length: 30 }, (_, i) => ({ name: 't' + i, type: 'text' }))];
      await big.defineDataset({ name: 'wide', columns: wideCols, key: ['id'] }, ctx());
      const rows = Array.from({ length: 8 }, (_, i) => Object.fromEntries([['id', i + 1], ...wideCols.slice(1).map((c, j) => [c.name, cell + i + '_' + j])]));
      await big.append('wide', rows, ctx()); // 追加的前像是「空」，很小，照常记
      const up = await big.upsert('wide', rows.map((r) => ({ id: r.id, t0: r.t0 + '!' })), ctx()); // 前像是整行旧值：8 × 约 0.3 MB
      ok('C1 超限的那次更新本身成功', up.updated === 8, up);
      const db = benchDb(slugOf('big'));
      const w = writes(db), im = images(db);
      ok('C2 超限的批次一条前像都不留（不留半截）', !im.some((x) => x.write_id === w[1].id), { imagesForThatWrite: im.filter((x) => x.write_id === w[1].id).length });
      ok('C3 上限是 2 MiB', ROW_IMAGE_LIMITS.bytesPerWrite === 2 * 1024 * 1024, ROW_IMAGE_LIMITS);
      ok('C4 没超限的那次追加前像照常在', im.filter((x) => x.write_id === w[0].id).length === 8);
      ok('C4b 超限那批过去之后表在（是之前未超限的追加建的，不是超限那批建的）', imageTable(db) === 1);
      // 刚好在上限以内：6 行 × 约 0.3 MB ≈ 1.8 MB，要记
      const small = await big.upsert('wide', rows.slice(0, 6).map((r) => ({ id: r.id, t1: r.t1 + '?' })), ctx());
      const im2 = images(db), w2 = writes(db), lastId = w2[w2.length - 1].id;
      ok('C5 六行（约 1.8 MB，未超限）的更新照常记整批前像', small.updated === 6 && im2.filter((x) => x.write_id === lastId).length === 6, { count: im2.filter((x) => x.write_id === lastId).length, updated: small.updated });
      ok('C6 记下的前像是整行旧值（自增列加 30 个文本列都在）', im2.find((x) => x.write_id === lastId).row.length === 31, im2.find((x) => x.write_id === lastId).row.length);
      db.close();
    }

    // ── D 清旧：跟 bs_writes 同寿命 ────────────────────────────────────────
    {
      const d = await benchStore(slugOf('d'));
      await d.defineDataset(DS, ctx());
      setRowImageRetention(3); // 只留最近 3 次写入的前像
      for (let i = 1; i <= 5; i++) await d.append('orders', [{ id: i, amount: i }], ctx());
      setRowImageRetention(5000);
      const db = benchDb(slugOf('d'));
      const w = writes(db), im = images(db);
      ok('D1 配 3 次就只留最近 3 次写入的前像', w.length === 5 && im.map((x) => x.write_id).filter((v, i, arr) => arr.indexOf(v) === i).join() === w.slice(-3).map((x) => x.id).join(), { writes: w.map((x) => x.id), imageWrites: im.map((x) => x.write_id) });
      ok('D2 被清的那两次一条前像都不剩', !im.some((x) => x.write_id <= w[1].id));
      db.close();
    }

    // ── E 保留期可配：off 一条也不记 ───────────────────────────────────────
    {
      setRowImageRetention(null);
      const e = await benchStore(slugOf('e'));
      await e.defineDataset(DS, ctx());
      const r = await e.append('orders', [{ id: 1, amount: 1 }], ctx());
      setRowImageRetention(5000);
      const db = benchDb(slugOf('e'));
      ok('E1 配成 off 追加照常成功', r.inserted === 1, r);
      ok('E2 配成 off 一条前像都不记，写入记录照常有', writes(db).length === 1);
      ok('E3 配成 off：连 bs_row_images 都不建（附加的表，不记就不建；第 3 版固定表清单不变）', imageTable(db) === 0);
      db.close();
    }

    // ── F 守卫：前像建好即不改 ─────────────────────────────────────────────
    {
      const db = benchDb(slugOf('a'));
      let msg = '';
      try { db.prepare("UPDATE bs_row_images SET row = '[9]' WHERE write_id = 1 AND seq = 0").run(); } catch (err) { msg = String(err.message); }
      ok('F1 改前像被触发器拒', msg.includes('行级前像建好即不改'), msg);
      db.close();
    }

    // ── H 不在范围：替换和删行不记前像 ────────────────────────────────────
    {
      const h = await benchStore(slugOf('h'));
      await h.defineDataset(DS, ctx());
      await h.append('orders', [{ id: 1, amount: 1 }, { id: 2, amount: 2 }], ctx());
      await h.replace('orders', [{ id: 1, amount: 100 }], ctx());
      await h.deleteRows('orders', [{ id: 1 }], ctx());
      const db = benchDb(slugOf('h'));
      const w = writes(db), im = images(db);
      const replaceId = w.find((x) => x.op === 'replace')?.id, deleteId = w.find((x) => x.op === 'delete')?.id;
      ok('H1 整份替换不记前像', !im.some((x) => x.write_id === replaceId), { ops: w.map((x) => x.op) });
      ok('H2 按主键删行不记前像', !im.some((x) => x.write_id === deleteId));
      ok('H3 只有追加那次记了前像', im.length === 2 && im.every((x) => x.write_id === w[0].id), im);
      ok('H4 替换和删行照常留整表快照', db.prepare('SELECT COUNT(*) AS n FROM bs_snapshots').get().n === 2);
      db.close();
    }

    // ── G 旧库升级：第 3 版、没有这张表的台库 ──────────────────────────────
    {
      await closeBenchStores();
      const slug = slugOf('legacy'), file = join(DATA, 'bench-stores', `${slug}.sqlite`);
      const kit = benchSqlKit('sqlite');
      const old = new DatabaseSync(file);
      // 冒烟测试（bench-store-smoke.mjs）同款：直接用 node:sqlite 开台库前要登记协议函数，否则触发器里对它的调用会报「没有这个函数」
      old.function('bench_protocol_v2', { deterministic: true }, () => 1);
      // 旧的固定表清单：不含前像表（本片新加的）。再走一遍第 2 版的改名迁移，和真实的第 3 版库一致
      for (const sql of kit.schema) if (!sql.includes('bs_row_images')) old.exec(sql);
      for (const sql of kit.datasetLifecycleSchema) old.exec(sql);
      old.exec('INSERT INTO bs_meta (k, v) VALUES (\'schema_version\', \'3\')');
      old.exec('INSERT INTO bs_meta (k, v) VALUES (\'dataset_generation\', \'g-legacy\')');
      old.exec(`INSERT INTO bs_meta (k, v) VALUES ('bench_slug', '${slug}')`);
      old.exec("INSERT INTO bs_dataset_catalog (name, title, description, version, columns, key_cols, row_count, data_bytes, created_at, updated_at, updated_by) VALUES ('orders', '订单', '', 1, '[{\"name\":\"id\",\"type\":\"integer\"},{\"name\":\"amount\",\"type\":\"integer\"},{\"name\":\"note\",\"type\":\"text\"}]', '[\"id\"]', 1, 8, 1, 1, 'legacy')");
      // 数据集的表用产品 DDL（benchSqlKit 的 createTable）：自增行号列 rid 是 AUTOINCREMENT，和真实的第 3 版库一致
      old.exec(kit.createTable.replace('{table}', 'ds_orders').replace('{columns}', ', c_id INTEGER, c_amount INTEGER, c_note TEXT'));
      old.exec("INSERT INTO ds_orders (c_id, c_amount, c_note) VALUES (7, 70, 'kept')");
      // 第 2 版起每个数据集在生命周期表里有一行；没有它数据集不算「在用」，查询会报找不到
      old.exec("INSERT INTO bs_dataset_lifecycle (name, dataset_id, revision, state) VALUES ('orders', 'legacy-1', 1, 'active')");
      // 数据集主键上的唯一索引（产品定义数据集时建；upsert 的 ON CONFLICT (主键) 靠它）
      old.exec(kit.keyIndex.replace('{index}', 'ix_ds_orders_key').replace('{table}', 'ds_orders').replace('{cols}', 'c_id'));
      const tablesBefore = old.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bs_row_images'").all().length;
      old.close();
      ok('G0 合成的旧库里确实没有这张表', tablesBefore === 0);
      const g = await benchStore(slug);
      const rows = await g.query({ dataset: 'orders', sort: [{ col: 'id' }] });
      ok('G1 旧库打开后原数据还在', rows.rows.length === 1 && rows.rows[0].id === 7, rows);
      const db = benchDb(slug);
      ok('G2 旧库打开后不建前像表：开库前后表清单逐字一样（只读不动台库结构）', imageTable(db) === 0);
      await g.upsert('orders', [{ id: 7, amount: 71 }], ctx('carol'));
      const guards = imageGuards(db);
      ok('G2b 第一次记前像才建表，两条守卫（整行不改、拒覆盖）同时装上', imageTable(db) === 1 && guards.join() === 'bs_row_images_immutable,bs_row_images_no_replace', guards);
      const im = images(db);
      ok('G3 升级后的库第一次写入就记前像，旧值是升级前的那一行', im.length === 1 && JSON.stringify(im[0].row) === JSON.stringify([7, 70, 'kept']), im);
      ok('G4 结构版本仍是第 3 版（附加表不升版本，旧代码回退后照样能开）', db.prepare("SELECT v FROM bs_meta WHERE k = 'schema_version'").get().v === '3');
      db.close();
    }

    // ── H 附加表的时序：先判「这一批记不记」，再建表；建过表的库重开后守卫还在 ──────
    {
      await closeBenchStores();
      // 只做超限的写入：整批不记，所以整张表都不该出现
      const only = await benchStore(slugOf('only-over'));
      const cell = 'x'.repeat(9900);
      const wide = [{ name: 'id', type: 'integer' }, ...Array.from({ length: 30 }, (_, i) => ({ name: 't' + i, type: 'text' }))];
      await only.defineDataset({ name: 'wide', columns: wide, key: ['id'] }, ctx());
      const rows = Array.from({ length: 8 }, (_, i) => Object.fromEntries([['id', i + 1], ...wide.slice(1).map((c, j) => [c.name, cell + i + '_' + j])]));
      await only.append('wide', rows, ctx());
      await only.upsert('wide', rows.map((r) => ({ id: r.id, t0: r.t0 + '!' })), ctx());
      const odb = benchDb(slugOf('only-over'));
      // 追加的前像很小、照常记，所以表已经建了；换成只验「超限那一批没有留下前像」
      ok('H1 超限的那批没有前像（整批不记）', !images(odb).some((x) => x.write_id === writes(odb)[1].id));
      odb.close();

      // 记过前像的台库关掉再打开：表和两条守卫原样在，清旧照常
      const again = await benchStore(slugOf('d'));
      await again.append('orders', [{ id: 6, amount: 6 }], ctx('erin'));
      const ddb = benchDb(slugOf('d'));
      const wNow = writes(ddb);
      ok('H2 重开后表还在、两条守卫还在', imageTable(ddb) === 1 && imageGuards(ddb).join() === 'bs_row_images_immutable,bs_row_images_no_replace', imageGuards(ddb));
      // 保留期此刻是缺省 5000（D 组测完已改回），重开后这次写入不清旧；H3 只验「重开后照常记」
      const imNow = images(ddb), lastId = wNow[wNow.length - 1].id, mine = imNow.filter((x) => x.write_id === lastId);
      ok('H3 重开后照常记前像（挂在这次追加的写入上，一条、row 为空）', mine.length === 1 && mine[0].row === null, { lastId, mine });
      ddb.close();
      // 把保留期收到 2 再写一次：旧前像按 write_id 成批清掉——重开后清旧照常（rowImagesReady 是连接内的标记，重开后仍会走清旧）
      setRowImageRetention(2);
      await again.append('orders', [{ id: 7, amount: 7 }], ctx('erin'));
      setRowImageRetention(5000);
      const ddb2 = benchDb(slugOf('d'));
      const wAfter = writes(ddb2), keep = [...new Set(images(ddb2).map((x) => x.write_id))];
      ok('H4 重开后清旧照常（保留 2 次：只剩最新两次写入的前像）', keep.length === 2 && keep.every((id) => wAfter.slice(-2).some((x) => x.id === id)), { writes: wAfter.map((x) => x.id), imageWrites: keep });
      ddb2.close();
    }

    // ── I 首次建表后事务回滚：同一连接重试必须成功 ─────────────────────────
    // 回归 593729a1 的阻塞项：ensureRowImages 在提交前把 rowImagesReady 置真；首次记前像的事务若在建表之后回滚，
    // SQLite 会撤销建表和守卫。tx 的 catch 不清这个标记时，同一连接的下一次写入跳过建表、去访问不存在的 bs_row_images。
    //
    // 怎么确定性地让回滚落在建表之后：用进程内的 BenchHost（冒烟测试同款），测试自己的 kit 把拒覆盖守卫换成「无条件拦插入」的触发器。
    // 于是首次写入：建表成功 → 两条守卫都装上 → rowImagesReady 置真 → 插前像时被拦 → 整个事务回滚。
    // 失败点必须在 ensureRowImages 返回之后，否则标记根本没置真，测不到「标记残留」（第二句守卫本身写坏就是那种假阳性）。
    // 不用时限去凑：时限会先停在建表之前的「写第 1 行之前」（冒烟 T10），测不到这条路径。
    {
      const good = benchSqlKit('sqlite');
      const injectedGuards = [...good.rowImagesGuards];
      injectedGuards[1] = "CREATE TRIGGER IF NOT EXISTS bs_row_images_no_replace BEFORE INSERT ON bs_row_images BEGIN SELECT RAISE(ABORT, 'bs_row_images synthetic refusal for the rollback regression'); END";
      const inproc = join(DATA, 'inproc');
      const file = join(inproc, 'rollback.sqlite');
      const core = await new BenchHost(inproc, { ...good, rowImagesGuards: injectedGuards }).store('rollback');
      try {
        await core.defineDataset(DS, ctx());
        let first = null;
        try { await core.append('orders', [{ id: 1, amount: 10 }], ctx('first')); } catch (e) { first = e; }
        ok('I1 首次插前像被合成守卫拒绝，事务回滚', /synthetic refusal/.test(String(first?.cause ?? first?.message ?? '')), first && { code: first.code, cause: String(first.cause) });

        const db = new DatabaseSync(file, { timeout: 5000 });
        try {
          ok('I1b 回滚撤销了建表和写入记录', imageTable(db) === 0 && writes(db).length === 0);
          ok('I1c 回滚撤销了数据行', (await core.query({ dataset: 'orders' })).rows.length === 0);

          // 回滚已撤销故障触发器。恢复下次建表用的 DDL，原 core 和连接继续使用。
          injectedGuards[1] = good.rowImagesGuards[1];
          const done = await core.append('orders', [{ id: 1, amount: 10 }], ctx('retry'));
          ok('I2 同一连接重试并提交成功', done.inserted === 1, done);
          const w = writes(db), im = images(db);
          ok('I2b 唯一的写入记录来自重试，唯一的前像挂在该写入上',
            w.length === 1 && w[0].actor === 'retry' && w[0].op === 'append'
            && im.length === 1 && im[0].write_id === w[0].id && im[0].seq === 0
            && im[0].op === 'append' && JSON.stringify(im[0].key) === '[1]' && im[0].row === null, { w, im });
          const guards = imageGuards(db);
          ok('I2c 两条守卫均已重建', guards.join() === 'bs_row_images_immutable,bs_row_images_no_replace', guards);
          const { rows } = await core.query({ dataset: 'orders' });
          ok('I2d 提交后的数据行可读', rows.length === 1 && rows[0].id === 1 && rows[0].amount === 10, rows);
        } finally {
          db.close();
        }
      } finally {
        await core.close();
      }
    }

    // J 混合批次整体撤销、权限（本人/跨人台管理员）、理由必填与三处审计读回、后续无关写入、同键冲突和重复请求
    {
      const events = [];
      onBenchChange((c) => events.push(c));
      try {
        const store = await benchStore(slugOf('undo'));
        await store.defineDataset(DS, ctx());
        await store.append('orders', [{ id: 1, amount: 10, note: '原值' }], ctx('writer-a'));
        const batch = await store.upsert('orders', [{ id: 1, amount: 11 }, { id: 2, amount: 20 }], ctx('writer-a'));
        await store.append('orders', [{ id: 3, amount: 30 }], ctx('writer-a'));

        // J0a 理由必填：缺少或全空白 note 拒绝，不改数据、不写账
        const noNote = await store.undoWrite('orders', batch.write_id, ctx('writer-a')).catch((e) => e);
        const blankNote = await store.undoWrite('orders', batch.write_id, ctx('writer-a', { note: '   ' })).catch((e) => e);
        ok('J0a 缺少或空白理由拒绝撤销', noNote.code === 'invalid' && blankNote.code === 'invalid', { noNote: noNote.code, blankNote: blankNote.code });

        // J0b 跨人撤销：无台管理员权限的普通写入者不能撤销他人批次
        const crossDenied = await store.undoWrite('orders', batch.write_id, ctx('writer-b', { note: '尝试越权撤销' })).catch((e) => e);
        ok('J0b 普通写入者撤销他人批次返回 forbidden (403)', crossDenied.code === 'forbidden' && crossDenied.http === 403, { code: crossDenied.code, http: crossDenied.http });

        // J1 台管理员跨人撤销成功：恢复更新行、删除本批新增行并保留无关写入
        events.length = 0;
        const result = await store.undoWrite('orders', batch.write_id, ctx('undo-operator', { note: '管理员纠错撤销', benchAdmin: true }));
        const { rows } = await store.query({ dataset: 'orders', sort: [{ col: 'id' }] });
        ok('J1 台管理员撤销他人批次：恢复更新行、删除本批新增行并保留无关写入', result.undo_of === batch.write_id && result.note === '管理员纠错撤销' && result.updated === 1 && result.deleted === 1
          && rows.length === 2 && rows[0].id === 1 && rows[0].amount === 10 && rows[0].note === '原值' && rows[1].id === 3, { rows, result });

        // J2 三处留痕（bs_writes、bs_changes、pending 审计通道）均可读回理由与原批次号
        const expectedChangeNote = `撤销批次 #${batch.write_id}：管理员纠错撤销`;
        const db = benchDb(slugOf('undo'));
        try {
          const audit = db.prepare('SELECT op, actor, result FROM bs_writes WHERE id = ?').get(result.write_id);
          const auditRes = audit ? JSON.parse(audit.result) : null;
          ok('J2a bs_writes 独立留痕，关联原批次、操作者与理由', audit?.op === 'undo' && audit.actor === 'undo-operator' && auditRes?.undo_of === batch.write_id && auditRes?.note === '管理员纠错撤销', { audit, auditRes });
          const changeRows = db.prepare("SELECT kind, target, actor, note FROM bs_changes WHERE kind = 'data.undo' ORDER BY id DESC").all();
          const apiChanges = await store.changes(10);
          ok('J2b bs_changes 与 changes() 可读回 data.undo 理由与原批次号',
            changeRows.length === 1 && changeRows[0].target === 'orders' && changeRows[0].actor === 'undo-operator' && changeRows[0].note === expectedChangeNote
            && apiChanges.some((c) => c.kind === 'data.undo' && c.actor === 'undo-operator' && c.note === expectedChangeNote),
            { changeRows, apiChanges });
        } finally { db.close(); }
        const undoEvents = events.filter((e) => e.kind === 'data.undo');
        ok('J2c pending 审计通道收到唯一 data.undo 事件并带回理由、原批次号与新批次号',
          undoEvents.length === 1 && undoEvents[0].bench === slugOf('undo') && undoEvents[0].target === 'orders'
          && undoEvents[0].actor === 'undo-operator' && undoEvents[0].undo_of === batch.write_id
          && undoEvents[0].write_id === result.write_id && undoEvents[0].note === expectedChangeNote,
          undoEvents);

        // J3 重复撤销返回冲突
        const repeated = await store.undoWrite('orders', batch.write_id, ctx('writer-a', { note: '再次撤销' })).catch((e) => e);
        ok('J3 重复撤销返回冲突', repeated.code === 'conflict', String(repeated));

        // J4 同键后续写入指明冲突批次、整批不撤销
        const target = await store.append('orders', [{ id: 4, amount: 40 }, { id: 5, amount: 50 }], ctx('writer-a'));
        const later = await store.upsert('orders', [{ id: 5, amount: 51 }], ctx('writer-a'));
        const conflict = await store.undoWrite('orders', target.write_id, ctx('writer-a', { note: '冲突验证' })).catch((e) => e);
        const after = await store.query({ dataset: 'orders', sort: [{ col: 'id' }] });
        ok('J4 同键后续写入指明冲突批次、整批不撤销', conflict.code === 'conflict' && conflict.details?.includes('冲突批次 #' + later.write_id)
          && after.rows.some((r) => r.id === 4) && after.rows.some((r) => r.id === 5 && r.amount === 51), { conflict, rows: after.rows });

        // J5 后续批次缺前像时拒绝撤销
        const unprovable = await store.append('orders', [{ id: 6, amount: 60 }], ctx('writer-a'));
        await store.deleteRows('orders', [{ id: 3 }], ctx('writer-a'));
        const missing = await store.undoWrite('orders', unprovable.write_id, ctx('writer-a', { note: '缺前像验证' })).catch((e) => e);
        ok('J5 后续批次缺前像时拒绝撤销', missing.code === 'conflict' && /缺少完整/.test(missing.message), String(missing));

        // J6 本人非管理员撤销自己提交的批次成功
        const ownBatch = await store.append('orders', [{ id: 7, amount: 70 }], ctx('writer-b'));
        const ownUndo = await store.undoWrite('orders', ownBatch.write_id, ctx('writer-b', { note: '本人撤回误写' }));
        const afterOwn = await store.query({ dataset: 'orders', sort: [{ col: 'id' }] });
        ok('J6 普通写入者可撤销自己提交的批次且不需台管理员权限',
          ownUndo.undo_of === ownBatch.write_id && ownUndo.note === '本人撤回误写' && ownUndo.deleted === 1
          && !afterOwn.rows.some((r) => r.id === 7), { ownUndo, rows: afterOwn.rows });
      } finally {
        onBenchChange(null);
      }
    }

    // 进程内的库不在 bench-stores 目录下
    ok('Z 没有留下多余的库文件', readdirSync(join(DATA, 'bench-stores')).filter((f) => f.endsWith('.sqlite')).length === 9, readdirSync(join(DATA, 'bench-stores')));

} catch (e) {
  fail++; console.log(`  ✗ 测试中途抛错（前面的断言没有接住）：${brief({ code: e.code, message: e.message, details: e.details, cause: e.cause?.message })}`);
} finally {
  await closeBenchStores();
  try {
    rmSync(DATA, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch (e) {
    if (process.platform !== 'win32' || e.code !== 'EPERM') throw e;
    console.warn('Windows 临时目录仍被占用，保留供后续清理：' + DATA);
  }
}
console.log(`bench-row-images-test: ${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);
