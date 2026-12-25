/* 在页面里量「字看不看得清」（属主 2026-12-24 的 OA 产品设计规范：状态色、按钮、文字满足可读性；DESIGN.md：写字的颜色对底色不低于 4.5:1，大字 3:1）。
 * 给浏览器脚本用：pg.evaluate(open('scripts/lib/text-contrast.js').read(), '<根的选择器>') → 不够的 [写的什么, 对比度, 字色, 底色, 标签和类名]…
 * 图标和开关也量，按 3:1：按钮、下拉常常只靠一个图标告诉人能点，开关是开是关看底色。表头上「可以排序」的小三角除外，它要比正在排序的那个浅。
 * 照画出来的颜色算：字和底各从里往外叠，半透明的底色、整块调淡的（opacity）都算进去，最外面垫一层白。输入框里填好的字、没填时的提示也量。
 * 看不见的、停用的不量；底是图片、渐变的算不出来，不量。 */
(root) => {
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const once = (f, m = new Map()) => (k) => { if (!m.has(k)) m.set(k, f(k)); return m.get(k); };
  // 浏览器认得的写法都能换成红绿蓝和透明度，不管是 rgb()、color-mix 还是别的
  const rgba = once((s) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = s; pen.fillRect(0, 0, 1, 1); const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data; return [r, g, b, a / 255]; });
  const over = (top, under) => {
    const a = top[3] + under[3] * (1 - top[3]);
    return a ? [0, 1, 2].map((i) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a).concat(a) : [0, 0, 0, 0];
  };
  const fade = (c, k) => [c[0], c[1], c[2], c[3] * k];
  const light = (c) => { const [r, g, b] = c.map((x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const layer = once((e) => { const s = getComputedStyle(e); return { bg: rgba(s.backgroundColor), pic: s.backgroundImage !== 'none', dim: +s.opacity }; });
  const seen = once((e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && !e.closest('.ant-table-measure-row') && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); });
  const skip = once((e) => !!e.closest(':disabled, [aria-disabled=true], [class*="-disabled"], .ant-table-column-sorter'));
  const hex = (c) => '#' + c.slice(0, 3).map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
  const poor = [];
  const look = (e, text, color, need) => {
    if (!text || !seen(e) || skip(e)) return;
    let ink = rgba(color), paper = [0, 0, 0, 0];
    for (let p = e; p; p = p.parentElement) {
      const { bg, pic, dim } = layer(p);
      if (pic && paper[3] < 1) return;
      ink = fade(over(ink, bg), dim);
      paper = fade(over(paper, bg), dim);
    }
    ink = over(ink, [255, 255, 255, 1]); paper = over(paper, [255, 255, 255, 1]);
    const [a, b] = [light(ink), light(paper)], k = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (k < need) poor.push([text.replace(/\s+/g, ' ').slice(0, 20), +k.toFixed(2), hex(ink), hex(paper), e.tagName.toLowerCase() + '.' + String(e.getAttribute('class') ?? '').slice(0, 60)]);
  };
  const word = (e, text, s = getComputedStyle(e)) => {
    const size = parseFloat(s.fontSize), big = size >= 24 || (size >= 18.66 && +s.fontWeight >= 700);
    look(e, text, e instanceof SVGElement ? s.fill : s.color, big ? 3 : 4.5);
  };
  for (const top of document.querySelectorAll(root)) {
    const all = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    while (all.nextNode()) if (all.currentNode.parentElement && !all.currentNode.parentElement.closest('style, script, noscript, title, option')) word(all.currentNode.parentElement, all.currentNode.textContent.trim());
    for (const e of top.querySelectorAll('input:not([type=hidden], [type=checkbox], [type=radio]), textarea')) {
      if (e.value) word(e, e.type === 'password' ? '（盖住的字）' : e.value.trim());
      else word(e, e.placeholder.trim(), getComputedStyle(e, '::placeholder'));
    }
    for (const e of top.querySelectorAll('[role=switch]')) if (seen(e) && !skip(e)) look(e.parentElement, '开关', getComputedStyle(e).backgroundColor, 3);
    for (const e of top.querySelectorAll('svg')) look(e, '图标 ' + (e.closest('button, a, [role=button]')?.getAttribute('aria-label') ?? e.dataset.icon ?? ''), getComputedStyle(e).color, 3);
  }
  return poor;
}
