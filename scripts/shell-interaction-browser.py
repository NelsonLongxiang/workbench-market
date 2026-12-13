"""#1108 U2「布局与交互」基线：外壳交互浏览器回归（设计 docs/cordis-client-shell-step1.md §5 矩阵「布局与交互」一行）。
由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。U3 把宿主换到 Cordis 上下文时最容易坏的几处，先在旧壳上钉住：
深链与刷新落在正确布局（带侧栏 / 无侧栏）· SPA 内两种布局之间后退前进时侧栏随路由出现、消失 · 退役跳转与未知路径回全景 ·
全程无页面脚本异常或 console.error（浏览器自己对非 2xx 记的 Failed to load resource 不算）。"""
import json, sys, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1]))
M = cfg['base']; TOK = cfg['token']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

# 合成卡片：/use/<卡> 无侧栏布局的入口（只用来看布局，不看正文）
req = urllib.request.Request(M + '/api/workbenches', method='POST', data=json.dumps({'name': '交互合成卡', 'url': M + '/api/health', 'type': 'web', 'category': '合成', 'description': '用途·交互合成卡'}).encode(),
                             headers={'content-type': 'application/json', 'x-admin-token': TOK, 'sec-fetch-site': 'same-origin'})
CARD = str(json.load(urllib.request.urlopen(req))['id'])

SIDE = '[data-testid=wm-side]'
def path(pg): return pg.url.replace(M, '', 1)
def settle(pg):
    pg.wait_for_load_state('networkidle')
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
def has_side(pg): return pg.locator(SIDE).count() == 1
def spa_go(pg, to):
    """react-router 内导航（不整页重载）：pushState 再发 popstate，路由器按新地址重算——和 <Link> 走同一条 history 监听。"""
    pg.evaluate("(to) => { history.pushState({}, '', to); dispatchEvent(new PopStateEvent('popstate')); }", to); settle(pg)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 800})
    pg = ctx.new_page(); pg.set_default_timeout(10000)
    errors = []
    pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)

    # 1. 深链与刷新：每个入口直接打开、再刷新，布局都不变
    for url, side in [('/team', True), ('/market', True), ('/use/' + CARD, False), ('/use/' + CARD + '/reports', False)]:
        pg.goto(M + url); settle(pg); first = has_side(pg)
        pg.reload(); settle(pg); again = has_side(pg)
        check(f'深链 {url.replace(CARD, "<卡>")} {"带" if side else "无"}侧栏，刷新后不变', first == side and again == side and path(pg) == url, (first, again, path(pg)))

    # 2. SPA 内跨布局：带侧栏 → 无侧栏 → 后退 → 前进；侧栏随路由出现、消失，地址对
    pg.goto(M + '/team'); settle(pg)
    spa_go(pg, '/use/' + CARD)
    check('SPA 从 /team 进 /use/<卡>：侧栏消失', not has_side(pg) and path(pg) == '/use/' + CARD, path(pg))
    pg.go_back(); settle(pg)
    check('后退回 /team：侧栏回来', has_side(pg) and path(pg) == '/team', path(pg))
    pg.go_forward(); settle(pg)
    check('前进到 /use/<卡>：侧栏又消失', not has_side(pg) and path(pg) == '/use/' + CARD, path(pg))
    spa_go(pg, '/market')
    check('SPA 从 /use/<卡> 进 /market：侧栏出现', has_side(pg) and path(pg) == '/market', path(pg))

    # 3. 退役跳转与未知路径：落点地址与布局（RETIRED_REDIRECTS 只有纯函数单测，这里核真实路由器里的结果）
    for url, want in [('/skills', '/market?k=' + urllib.parse.quote('技能')), ('/skills/legacy-item', '/market?k=' + urllib.parse.quote('技能')),
                      ('/owner-pending', '/'), ('/synthetic-unknown-page', '/')]:
        pg.goto(M + url); settle(pg)
        got = path(pg)
        check(f'{url} 跳到 {urllib.parse.unquote(want)}，带侧栏', (got == want or urllib.parse.unquote(got) == urllib.parse.unquote(want)) and has_side(pg), got)
    # replace：从 /team 在应用内进旧地址 /skills，跳到落点后后退一步要回 /team。用 push 的话后退先到 /skills、又被跳回落点，回不去。
    pg.goto(M + '/team'); settle(pg); spa_go(pg, '/skills')
    landed = path(pg); pg.go_back(); settle(pg)
    check('退役跳转用 replace：从落点后退一步回到进旧地址之前的 /team', urllib.parse.unquote(landed).startswith('/market?k=技能') and path(pg) == '/team', (urllib.parse.unquote(landed), path(pg)))

    check('#1108 交互全程无页面脚本异常或 console.error', not errors, errors[:3])
    b.close()

print(f'shell-interaction-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)
