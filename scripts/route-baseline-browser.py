"""#1108 S1 全路由结构基线的浏览器一侧：由 scripts/route-baseline-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
管理员口令在每个文档加载前写进 sessionStorage（离开页面时市场会抹掉它，所以逐页补上）。
浏览器时钟钉在 2026-11-30 10:00（上海），视口 1440×900；只放行本实例的请求，其它地址一律中止。
每条路由打开后等加载转圈、骨架屏都退掉，再记指纹：最终路径（卡片 id 换回 {card}）、标题、主标题（页面顶栏 .wm-top-title/面包屑，没有再取 h1/h2）、data-testid 集合、未捕获的脚本错误数。
限定时间内没画完的，settled 记 false 并点名（由 mjs 判失败，--record 不写基线）。
ROUTE_BASELINE_SETTLE_MS、ROUTE_BASELINE_SETTLED_JS 只给自测用：改等待时长和「画完」的判定。"""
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

out = []
with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, locale='zh-CN', timezone_id='Asia/Shanghai')
    # 首页的问候按钟点变（早上好／夜深了）：钉住浏览器时钟，基线不随跑的时刻漂
    ctx.clock.set_fixed_time('2026-11-30T10:00:00+08:00')
    ctx.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(cfg['admin_token']))
    ctx.route('**/*', only_self)
    for item in cfg['routes']:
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
        f = pg.evaluate(FINGER)
        path = urlparse(pg.url).path.replace('/' + CARD, '/{card}')
        out.append({'route': item['route'], 'url': item['url'], 'path': path, 'title': f['title'], 'heading': f['heading'], 'testids': f['testids'], 'errors': len(errors), 'settled': settled})
        if errors: print('  ! 未捕获的脚本错误', item['url'], errors[:2])
        if cfg.get('shots'):
            os.makedirs(cfg['shots'], exist_ok=True)
            pg.screenshot(path=os.path.join(cfg['shots'], (item['url'].strip('/').replace('/', '_') or 'home') + '.png'), full_page=True)
        pg.close()
    b.close()
json.dump(out, open(cfg['out'], 'w'), ensure_ascii=False, indent=2)
sys.exit(0)
