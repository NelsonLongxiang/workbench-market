"""#1108 S1 全路由结构基线的浏览器一侧：由 scripts/route-baseline-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
管理员口令在每个文档加载前写进 sessionStorage（离开页面时市场会抹掉它，所以逐页补上）。
浏览器时钟钉在 2026-11-30 10:00（上海），视口 1440×900；只放行本实例的请求，其它地址一律中止。
每条路由打开后等加载转圈、骨架屏都退掉，再记指纹：最终路径（卡片 id 换回 {card}）、标题、主标题（页面顶栏 .wm-top-title/面包屑，没有再取 h1/h2）、data-testid 集合、未捕获的脚本错误数。
字和图标看不看得清也量一遍（pale，不进基线，有就算没过）。
限定时间内没画完的，settled 记 false 并点名（由 mjs 判失败，--record 不写基线）。
ROUTE_BASELINE_SETTLE_MS、ROUTE_BASELINE_SETTLED_JS 只给自测用：改等待时长和「画完」的判定。
配置里带 viewports（mjs 的 --ui，即 pnpm run test:ui）时改走桌面两档视口：先自检量法，再逐页逐档量横向溢出、鼠标点得中的范围、字看不看得清，记脚本错误和画没画完，
每页截图到 shots/<档名>/，不记指纹。"""
import json, os, sys
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1]))
BASE, CARD = cfg['base'], cfg['card']
FINGER = """() => {
  const h = [...document.querySelectorAll('.wm-top-title, .wm-top-crumb, h1, h2, .ant-page-header-heading-title')].find((e) => e.offsetParent !== null && e.textContent.trim());
  const ids = [...new Set([...document.querySelectorAll('[data-testid]')].map((e) => e.getAttribute('data-testid')))].sort();
  return { title: document.title, heading: h ? h.textContent.trim().replace(/\\s+/g, ' ').slice(0, 80) : '', testids: ids };
}"""
SETTLED = os.environ.get('ROUTE_BASELINE_SETTLED_JS') or "() => !document.querySelector('.ant-spin-spinning, .ant-skeleton-active, [data-testid=use-entry-loading]')"
SETTLE_MS = int(os.environ.get('ROUTE_BASELINE_SETTLE_MS') or '10000')

def only_self(route):
    if route.request.url.startswith(BASE + '/') or route.request.url == BASE: return route.continue_()
    return route.abort()

def new_context(b, viewport, scale=1):
    ctx = b.new_context(viewport=viewport, device_scale_factor=scale, locale='zh-CN', timezone_id='Asia/Shanghai')
    # 首页的问候按钟点变（早上好／夜深了）：钉住浏览器时钟，基线不随跑的时刻漂
    ctx.clock.set_fixed_time('2026-11-30T10:00:00+08:00')
    ctx.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(cfg['admin_token']))
    ctx.route('**/*', only_self)
    return ctx

def open_page(ctx, item):
    """打开一条路由，等它画完；返回页面、未捕获的脚本错误、限定时间内画没画完"""
    url = item['url'].replace('{card}', CARD)
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    # 不等 networkidle：「等你拍板」等页面一直开着轮询，网络永远不会静下来。等文档加载完、转圈和骨架屏退掉，再稍等一下让后到的块画完
    pg.goto(BASE + url, wait_until='load')
    pg.wait_for_timeout(500)
    settled = True
    try: pg.wait_for_function(SETTLED, timeout=SETTLE_MS)
    except Exception:
        settled = False
        print('  ! 没画完（%d 毫秒内转圈或骨架屏未退）：%s' % (SETTLE_MS, item['url']))
    pg.wait_for_timeout(700)
    return pg, errors, settled

def shot_name(item):
    return (item['url'].strip('/').replace('/', '_').replace('?', '~').replace('=', '-').replace('&', '+') or 'home') + '.png'

# 横向溢出的量法（--ui）：整页能横向滚动多少像素。外壳的主区 .wm-main 是 overflow:auto，页面内容都在它里面滚，
# 所以主区能横向滚动也算整页溢出，取两者的大值；另找超出右边、又不在横向滚动容器里的最外层元素（被裁掉或撑出去的内容），
# 固定定位的（浮层、抽屉）和不可见的不算。宽表格放在主区以内的 overflow-x:auto 容器里是正常的横向滚动，不算；
# antd 页签条（.ant-tabs-nav-wrap）放不下时把多出的页签收进「⋯」，被它裁掉也是有意的，不算
LAYOUT = """() => {
  const de = document.documentElement, vw = de.clientWidth, main = document.querySelector('.wm-main');
  const scrollsX = (el) => { const s = getComputedStyle(el); return (s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1; };
  const label = (el) => {
    const t = el.closest('[data-testid]');
    const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '';
    return (t ? '[' + t.getAttribute('data-testid') + '] ' : '') + el.tagName.toLowerCase() + cls;
  };
  const hit = [];
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1 || r.right <= vw + 1) continue;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.position === 'fixed') continue;
    let p = el.parentElement, inScroller = false;
    for (; p && p !== document.body && p !== main; p = p.parentElement) if (scrollsX(p) || p.classList.contains('ant-tabs-nav-wrap')) { inScroller = true; break; }
    if (!inScroller) hit.push({ el, by: Math.round(r.right - vw) });
  }
  const set = new Set(hit.map((h) => h.el));
  const outer = hit.filter((h) => { for (let p = h.el.parentElement; p; p = p.parentElement) if (set.has(p)) return false; return true; });
  outer.sort((a, b) => b.by - a.by);
  const pageOverflow = Math.max(de.scrollWidth - vw, main ? main.scrollWidth - main.clientWidth : 0);
  // 页面标题、面包屑被挤成竖排：折了行（高度超过两倍字号）而且宽度不到四个字。长标题占满整行宽度再折行是模板的正常样子，不算；
  // 标题下面那行说明照模板单独占一行，可以折行，不查
  const topWrapped = [...document.querySelectorAll('.wm-top-title, .wm-top-crumb')].filter((el) => {
    const r = el.getBoundingClientRect(), fs = parseFloat(getComputedStyle(el).fontSize);
    return r.width >= 1 && r.height > fs * 2 && r.width < fs * 4;
  }).map((el) => el.className.split(' ')[0] + '「' + el.textContent.trim().slice(0, 8) + '」');
  return { overflow: Math.max(0, pageOverflow), clipped: outer.length, worst: outer.slice(0, 3).map((h) => label(h.el) + ' +' + h.by + 'px'), topWrapped };
}"""

SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
PALE = open('scripts/lib/text-contrast.js', encoding='utf-8').read()

def layout_selftest(b):
    """量法自检（390 宽）：干净页、整页撑宽、宽内容放在横向滚动容器里、被外层 overflow:hidden 裁掉、固定定位的浮层，
    再照外壳的样子（主区 .wm-main 是 overflow:auto）判一次主区被撑宽和主区里的宽表格"""
    ctx = b.new_context(viewport={'width': 390, 'height': 844})
    pg = ctx.new_page()
    cases = [
        ('干净页不报', '<div style="width:100%;height:10px"></div>', lambda m: m['overflow'] == 0 and m['clipped'] == 0),
        ('整页撑宽：能横向滚动、点名一处', '<div style="width:2000px;height:10px"></div>', lambda m: m['overflow'] > 0 and m['clipped'] == 1),
        ('宽内容在横向滚动容器里不报', '<div style="overflow-x:auto"><div style="width:2000px;height:10px"></div></div>', lambda m: m['overflow'] == 0 and m['clipped'] == 0),
        ('被外层裁掉：整页不滚、点名一处', '<div style="overflow:hidden"><div style="width:2000px;height:10px"></div></div>', lambda m: m['overflow'] == 0 and m['clipped'] == 1),
        ('固定定位的浮层不算', '<div style="position:fixed;left:300px;width:400px;height:10px"></div>', lambda m: m['clipped'] == 0),
        ('外壳主区被撑宽：主区能横向滚动也算整页溢出', '<main class="wm-main" style="overflow:auto;height:600px"><div style="width:2000px;height:10px"></div></main>',
         lambda m: m['overflow'] > 0 and m['clipped'] == 1),
        ('antd 页签条把放不下的页签裁掉（收进「⋯」）不报', '<div class="ant-tabs-nav-wrap" style="overflow:hidden"><div style="width:2000px;height:10px"></div></div>',
         lambda m: m['overflow'] == 0 and m['clipped'] == 0),
        ('顶栏标题被挤成多行要报', '<div class="wm-top" style="display:flex;width:60px"><b class="wm-top-title">很长很长的页面标题</b></div>',
         lambda m: len(m['topWrapped']) == 1),
        ('长标题占满整行宽度再折行不报（模板的样子）', '<div class="wm-top" style="display:flex;flex-wrap:wrap;width:300px"><b class="wm-top-title" style="min-width:0">很长很长很长很长很长很长很长很长很长很长的页面标题</b></div>',
         lambda m: m['topWrapped'] == []),
        ('顶栏标题一行放得下不报', '<div class="wm-top" style="display:flex"><b class="wm-top-title">标题</b><span class="wm-top-sub">一句说明</span></div>',
         lambda m: m['topWrapped'] == []),
        ('外壳主区里的宽表格在自己的横向滚动容器里不报', '<main class="wm-main" style="overflow:auto;height:600px"><div style="overflow-x:auto"><div style="width:2000px;height:10px"></div></div></main>',
         lambda m: m['overflow'] == 0 and m['clipped'] == 0),
    ]
    bad = 0
    for name, html, ok in cases:
        pg.set_content('<!doctype html><html><body style="margin:0">%s</body></html>' % html)
        m = pg.evaluate(LAYOUT)
        good = ok(m)
        bad += 0 if good else 1
        print('  %s 量法自检：%s %s' % ('✓' if good else '✗', name, '' if good else json.dumps(m, ensure_ascii=False)))
    ctx.close()
    return bad

def run_ui(b):
    if layout_selftest(b): return 2
    for vp in cfg['viewports']:
        ctx = new_context(b, {'width': vp['width'], 'height': vp['height']}, vp.get('scale', 1))
        folder = os.path.join(cfg['shots'], vp['name'])
        os.makedirs(folder, exist_ok=True)
        for item in cfg['routes']:
            pg, errors, settled = open_page(ctx, item)
            m = pg.evaluate(LAYOUT)
            pale = pg.evaluate(PALE, 'body')
            small = pg.evaluate(SMALL, 'body')
            shot = os.path.join(folder, shot_name(item))
            # 照模板的 ui-smoke：截图时停掉动画，免得截到过渡中途
            pg.screenshot(path=shot, full_page=True, animations='disabled')
            out.append({'route': item['route'], 'url': item['url'], 'viewport': vp['name'], 'path': urlparse(pg.url).path.replace('/' + CARD, '/{card}'),
                        'errors': len(errors), 'settled': settled, 'overflow': m['overflow'], 'clipped': m['clipped'], 'worst': m['worst'],
                        'top_wrapped': m['topWrapped'], 'small': small, 'pale': pale, 'shot': shot})
            if errors: print('  ! 未捕获的脚本错误', vp['name'], item['url'], errors[:2])
            pg.close()
        ctx.close()
    return 0

out = []
with sync_playwright() as p:
    b = p.chromium.launch()
    if cfg.get('viewports'):
        rc = run_ui(b)
        b.close()
        json.dump(out, open(cfg['out'], 'w'), ensure_ascii=False, indent=2)
        sys.exit(rc)
    ctx = new_context(b, {'width': 1440, 'height': 900})
    for item in cfg['routes']:
        pg, errors, settled = open_page(ctx, item)
        f = pg.evaluate(FINGER)
        path = urlparse(pg.url).path.replace('/' + CARD, '/{card}')
        out.append({'route': item['route'], 'url': item['url'], 'path': path, 'title': f['title'], 'heading': f['heading'], 'testids': f['testids'], 'errors': len(errors), 'settled': settled, 'pale': pg.evaluate(PALE, 'body')})
        if errors: print('  ! 未捕获的脚本错误', item['url'], errors[:2])
        if cfg.get('shots'):
            os.makedirs(cfg['shots'], exist_ok=True)
            pg.screenshot(path=os.path.join(cfg['shots'], (item['url'].strip('/').replace('/', '_') or 'home') + '.png'), full_page=True)
        pg.close()
    b.close()
json.dump(out, open(cfg['out'], 'w'), ensure_ascii=False, indent=2)
sys.exit(0)
