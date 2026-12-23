/**
 * 几个一起做、按原来的先后交结果。录制回放用它同时跑几个隔离实例：每个场景自己一个实例，互不相干，打印出来的先后和一个一个做时一样。
 *   · 同时最多 jobs 个；take(i) 给第 i 个的结果，先做完的先等着；
 *   · 哪个抛错就不再开新的，等手上的都收完尾（各自停掉自己起的实例）才把错交出去，不留没停的；
 *   · enough() 说够了，也不再开新的，没做的交 undefined。
 */
export function inOrder(items, jobs, work, enough = () => false) {
  const slots = items.map(() => Promise.withResolvers());
  for (const s of slots) s.promise.catch(() => {}); // 前面已经抛了，后面没人取的那些不算没人管的错
  let next = 0, stop = false, failed = false, error;
  const worker = async () => {
    while (next < items.length && !stop) {
      const i = next++;
      try { slots[i].resolve(await work(items[i], i)); if (enough()) stop = true; }
      catch (e) { if (!failed) { failed = true; error = e; } stop = true; }
    }
  };
  Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, items.length)) }, worker))
    .then(() => { for (const s of slots) { if (failed) s.reject(error); else s.resolve(undefined); } });
  return { take: (i) => slots[i].promise };
}
