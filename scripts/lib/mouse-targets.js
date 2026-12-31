/* 在页面里量「鼠标点得到的地方够不够大」（属主 2026-12-24 的 OA 产品设计规范：不小于 32×32）。
 * 给浏览器脚本用：pg.evaluate(open('scripts/lib/mouse-targets.js').read(), '<根的选择器>') → 小于 32 的 [是什么, 宽, 高, 标签和类名]…
 * 量的是真能点中的范围（elementFromPoint），不是盒子：盒子小、用内边距或伪元素把可点范围撑到 32 的算够；盒子够大、被旁边的盖住一截的不算够。
 * 停用的、看不见的、此刻被弹窗挡着的不量；表格组件用来量列宽的那一行（看不见，里面照抄了一遍表头）不量；写在正文句子里的链接不量（行高就是它的高）。
 * 盒子本身够 32、只因为落在半个像素上数出 31 的算够。量完滚动位置照原样放回去。
 * 滚到正中恰好被贴着下沿的输入框盖住的（窗口矮，对话只露一百来像素），再往上滚一截量：人也是滚到看得见的地方才点。哪一处都点不满 32 的才算小。
 * 选了东西以后的「清除」要悬停才出现的，表格行里的按钮、行尾的链接落在右边界外、要横着滚才看得见的，都记成 0×0。 */
(root) => {
  const MIN = 32;
  // 组件的外框才是人点的东西：里面的输入框、单选框不单独算
  const WHOLE = '.ant-select, .ant-picker, .ant-checkbox-wrapper, .ant-radio-wrapper, .ant-radio-button-wrapper, .ant-segmented-item, .ant-tabs-tab, .ant-input-affix-wrapper, .ant-input-number, .ant-pagination-item, .ant-pagination-prev, .ant-pagination-next, .ant-select-item-option, .ant-picker-cell, .ant-picker-time-panel-cell, .ant-picker-presets li';
  const TARGET = 'a[href], button, summary, input:not([type=hidden]), textarea, [role=button], [role=link], [role=tab], [role=switch], [role=checkbox], [role=radio], [role=menuitem], ' + WHOLE;
  // 夹在组件里、要单独点的
  const PART = '.ant-select-clear, .ant-picker-clear, .ant-input-clear-icon, .ant-tag-close-icon';
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.closest('.ant-table-measure-row') && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); };
  const off = (e) => e.matches(':disabled, [aria-disabled=true], [class*="-disabled"]') || !!e.querySelector(':scope > input:disabled, :scope > span > input:disabled');
  const inText = (e) => e.matches('a') && getComputedStyle(e).display === 'inline' && [...e.parentElement.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  // 行内操作：行里的按钮，和行尾那一格里的链接。还没滚之前就得在表格的可见范围里
  const beyond = (e) => { const box = e.closest('.ant-table-row') && (e.matches('button') || e.closest('.ant-table-cell:last-child')) && e.closest('.ant-table-content, .ant-table-body'); return !!box && e.getBoundingClientRect().right > box.getBoundingClientRect().right + 1; };
  const targets = new Set(), beside = new Set();
  for (const e of document.querySelectorAll(root + ' :is(' + TARGET + ', ' + PART + ')')) {
    const t = e.matches(PART) ? e : e.closest(WHOLE) ?? e;
    if ((seen(t) || (e === t && e.matches('.ant-select-clear, .ant-picker-clear'))) && !off(t) && !inText(t)) { targets.add(t); if (beyond(t)) beside.add(t); }
  }
  const small = [];
  const was = [...document.querySelectorAll('*')].filter((e) => e.scrollTop || e.scrollLeft).map((e) => [e, e.scrollTop, e.scrollLeft]);
  const short = (n, box) => n < MIN && !(n === MIN - 1 && box >= MIN);
  // 它在哪个框里上下滚
  const rolls = (e) => { for (let box = e.parentElement; box; box = box.parentElement) if (box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box; return null; };
  const measure = (t) => {
    const r = t.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const on = (px, py) => { const e = document.elementFromPoint(px, py); return e !== null && t.contains(e); };
    // 从中间往两头一格一格量，量够 32 就停
    const reach = (dx, dy) => { let n = 0; while (n < MIN && on(x + dx * (n + 0.5), y + dy * (n + 0.5))) n++; return n; };
    return { r, x, y, w: reach(1, 0) + reach(-1, 0), h: reach(0, 1) + reach(0, -1) };
  };
  for (const t of targets) {
    // 滚到正中再量：贴着边的会被吸顶的条、钉住的列盖住
    t.scrollIntoView({ block: 'center', inline: 'center' });
    let { r, x, y, w, h } = measure(t);
    if (!w && !t.closest('[role=dialog]') && document.elementFromPoint(x, y)?.closest('.ant-modal-root, .ant-drawer')) continue;
    if (short(w, r.width) || short(h, r.height)) {
      const box = rolls(t), start = box?.scrollTop ?? 0;
      for (const up of box ? [0.2, 0.35] : []) {
        box.scrollTop = start + up * box.clientHeight;
        const next = measure(t);
        if (short(next.w, next.r.width) || short(next.h, next.r.height)) continue;
        ({ r, x, y, w, h } = next); break;
      }
    }
    const aside = beside.has(t);
    if (aside || !seen(t) || short(w, r.width) || short(h, r.height)) small.push([((t.getAttribute('aria-label') ?? t.innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 20) || t.tagName.toLowerCase() + '.' + String(t.className).split(' ')[0]) + (aside ? '，要横着滚才看得见' : ''), aside ? 0 : Math.min(w, Math.round(r.width) || w), aside ? 0 : h, t.tagName.toLowerCase() + (typeof t.className === 'string' ? t.className.trim().split(/\s+/).slice(0, 3).map((c) => '.' + c).join('') : '')]);
  }
  for (const e of document.querySelectorAll('*')) if (e.scrollTop || e.scrollLeft) { e.scrollTop = 0; e.scrollLeft = 0; }
  for (const [e, top, left] of was) { e.scrollTop = top; e.scrollLeft = left; }
  return small;
}
