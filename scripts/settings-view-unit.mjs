#!/usr/bin/env node
/**
 * 设置的两级出口不带内部簿记值（#1587 第 2 片踩过之后加的）。
 *
 * settings 表里既放用户能改的设置，也放进程自己记的事实。管理员那一级是「全部给出」，所以一个内部簿记值
 * 只要写进这张表、又没人剔它，就会出现在设置页和导出文件里——#1587 第 2 片的起算日（app_files_stale_since_epoch）
 * 就是这样漏出去的：功能测试、类型检查、秒级门禁全过，是路线回放报出来的（settings 和 export-import 两个域
 * 的应答多了一个谁也不该动的键）。
 *
 * 这里直接加载 settings-view.ts，不起服务（这个模块只定义函数和常量）：
 *   1. 管理员出口、公开出口、导出用的视图都不给登记在 BOOKKEEPING_KEYS 里的键；
 *   2. 别的键照旧：用户设置在管理员那一级还在，凭据仍然只说有没有，管理口令哈希仍然剔除；
 *   3. 启动自检 settingsViewsLeak 能抓到「故意把簿记键放出去」的出口，并且点名；没漏时是空数组；
 *   4. 剔除是按键名，不是靠值长什么样：换一个值的簿计键一样被剔。
 *
 *   node scripts/settings-view-unit.mjs
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
const check = (ok, label, detail) => { if (ok) pass++; else fail++; console.log(`  ${ok ? '✓' : '✗'} ${label}${ok || detail === undefined ? '' : `（${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 500)}）`}`); };

try {
  const view = await import('../server/src/settings-view.ts');
  const { settingsForAdmin, settingsForPublic, settingsViewsLeak, BOOKKEEPING_KEYS, isSecretKey, PUBLIC_KEYS } = view;
  const { ADMIN_TOKEN_KEY } = await import('../server/src/services/setting.ts');

  check(BOOKKEEPING_KEYS instanceof Set && BOOKKEEPING_KEYS.has('app_files_stale_since_epoch'), '起算日记登记为内部簿记键', [...BOOKKEEPING_KEYS]);
  // PUBLIC_KEYS 是白名单：簿记键不该在里面，否则公开出口会把它给出去
  check([...BOOKKEEPING_KEYS].every((k) => !PUBLIC_KEYS.includes(k)), '簿计键不在公开白名单里', PUBLIC_KEYS);

  const input = {
    health_interval_seconds: '30',
    run_upload_require_token: '1',
    sandbox_bridge_token: 'abcdef123456', // 凭据：只说有没有
    [ADMIN_TOKEN_KEY]: 'sha256:deadbeef', // 管理口令哈希：整项剔除
    app_files_stale_since_epoch: '2026-12-19T00:00:00.000Z', // 这一片的簿记值
    last_wm_skills_rebuild: '2026-12-18 00:00:00', // 别处的簿记值：不在这一片的登记范围里，这里不改变它的既有行为
  };
  const admin = settingsForAdmin(input);
  const pub = settingsForPublic(input);

  // 1. 簿计键不出现在任何一级
  for (const k of BOOKKEEPING_KEYS) {
    check(!(k in admin), `管理员出口不给 ${k}`, Object.keys(admin));
    check(!(k in pub), `公开出口不给 ${k}`, Object.keys(pub));
  }
  check(!JSON.stringify(admin).includes('2026-12-19T00:00:00.000Z'), '起算日的值不在管理员出口里（不是掩码成 ****，是整项没有）', admin);

  // 2. 别的键照旧
  check(admin.health_interval_seconds === '30', '用户设置在管理员那一级还在', admin.health_interval_seconds);
  check(admin.run_upload_require_token === '1', '名字像凭据、其实是开关的键照常给值', admin.run_upload_require_token);
  check(admin.sandbox_bridge_token === '****', '凭据仍然只说有没有', admin.sandbox_bridge_token);
  check(!(ADMIN_TOKEN_KEY in admin), '管理口令哈希仍然剔除', Object.keys(admin));
  check(pub.health_interval_seconds === '30' && !('sandbox_bridge_token' in pub), '公开出口仍然只有白名单', pub);
  // 既有行为不动：另一个簿记值不在这一片的登记范围里，管理员那一级照旧给出（它的处置另行提出，不在这里顺手改）
  check('last_wm_skills_rebuild' in admin, '不在登记范围里的既有簿计值行为不变（这一片不改它）', Object.keys(admin));

  // 3. 启动自检
  check(JSON.stringify(settingsViewsLeak(input)) === '[]', '自检：真实出口没漏簿计键，返回空数组', settingsViewsLeak(input));
  const leaky = (s) => ({ ...settingsForAdmin(s), app_files_stale_since_epoch: s.app_files_stale_since_epoch });
  const found = settingsViewsLeak(input, [leaky]);
  check(found.includes('app_files_stale_since_epoch'), '自检：故意把簿计键放出去的出口被抓到并点名', found);
  // 值很短也算：它不是凭据，不靠「长度 ≥ 4」那一套，按键名认
  const shortInput = { ...input, app_files_stale_since_epoch: 'x' };
  check(settingsViewsLeak(shortInput, [leaky]).includes('app_files_stale_since_epoch'), '自检：簿计键的值很短一样抓（按键名，不看值）', settingsViewsLeak(shortInput, [leaky]));
  check(!isSecretKey('app_files_stale_since_epoch'), '簿计键不是凭据：不走掩码那一路，是整项不给', isSecretKey('app_files_stale_since_epoch'));

  // 4. 换一个值一样被剔
  const other = settingsForAdmin({ ...input, app_files_stale_since_epoch: '1970-01-01T00:00:00.000Z' });
  check(!('app_files_stale_since_epoch' in other) && Object.keys(other).join() === Object.keys(admin).join(), '剔除按键名，与值无关', Object.keys(other));
} catch (e) {
  check(false, '这一节跑完', (e && e.stack) || String(e));
}

console.log(`\nsettings-view-unit: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
