/** 测试自己造的目录，跑成了就在退出时删掉：一次几十 MB，没人收会把本机的盘占满。
 *  没跑成的留着好查；跑成了也要留，设 KEEP_TMP=1。被中途杀掉的收不到，下次手工清 */
import { rmSync } from 'node:fs';
const made = [];
export const keeps = () => process.env.KEEP_TMP === '1';
/** 记下这个目录，原样还给调用的人 */
export const tidy = (dir) => { made.push(dir); return dir; };
process.on('exit', (code) => {
  if (code || keeps()) return;
  // 里面有指向 node_modules 的链接：只删链接本身，不往里走
  for (const dir of made) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 退出时尽力而为 */ } }
});
