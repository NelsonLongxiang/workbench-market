/* 在页面里量「鼠标点得到的地方够不够大」（属主 2026-12-24 的 OA 产品设计规范：不小于 32×32）。
 * 给浏览器脚本用：pg.evaluate(open('scripts/lib/mouse-targets.js').read(), '<根的选择器>') → 小于 32 的 [是什么, 宽, 高]…
 * 量的是真能点中的范围（elementFromPoint），不是盒子：盒子小、用内边距或伪元素把可点范围撑到 32 的算够；盒子够大、被旁边的盖住一截的不算够。
 * 停用的、看不见的不量；写在正文句子里的链接不量（行高就是它的高）。 */
(root) => {
  const MIN = 32;
  // 组件的外框才是人点的东西：里面的输入框、单选框不单独算
  const WHOLE = '.ant-select, .ant-picker, .ant-checkbox-wrapper, .ant-radio-wrapper, .ant-radio-button-wrapper, .ant-segmented-item, .ant-tabs-tab, .ant-input-affix-wrapper, .ant-input-number, .ant-pagination-item, .ant-pagination-prev, .ant-pagination-next';
  const TARGET = 'a[href], button, summary, input:not([type=hidden]), textarea, [role=button], [role=link], [role=tab], [role=switch], [role=checkbox], [role=radio], [role=menuitem], ' + WHOLE;
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); };
  const off = (e) => e.matches(':disabled, [aria-disabled=true], [class*="-disabled"]') || !!e.querySelector(':scope > input:disabled, :scope > span > input:disabled');
  const inText = (e) => e.matches('a') && getComputedStyle(e).display === 'inline' && [...e.parentElement.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const targets = new Set();
  for (const e of document.querySelectorAll(root + ' :is(' + TARGET + ')')) {
    const t = e.closest(WHOLE) ?? e;
    if (seen(t) && !off(t) && !inText(t)) targets.add(t);
  }
  const small = [];
  for (const t of targets) {
    // 滚到中间再量：贴着边的会被吸顶、吸底的条盖住
    t.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = t.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const on = (px, py) => { const e = document.elementFromPoint(px, py); return e !== null && t.contains(e); };
    // 从中间往两头一格一格量，量够 32 就停
    const reach = (dx, dy) => { let n = 0; while (n < MIN && on(x + dx * (n + 0.5), y + dy * (n + 0.5))) n++; return n; };
    const w = reach(1, 0) + reach(-1, 0), h = reach(0, 1) + reach(0, -1);
    if (w < MIN || h < MIN) small.push([(t.getAttribute('aria-label') ?? t.innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 20) || t.tagName.toLowerCase() + '.' + String(t.className).split(' ')[0], Math.min(w, Math.round(r.width) || w), h]);
  }
  return small;
}
