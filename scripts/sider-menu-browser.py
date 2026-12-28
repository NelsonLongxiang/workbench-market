"""外壳浏览器回归（产品化原型 3fbfd0b 的新外壳，#571）；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
断言：旧路由直接打开仍可用 · 侧栏主入口八个按序（原型七个加上先保留的「团队」）、各有专属图标 · 侧栏文字对比度 ≥4.5 · 「全景」角标 = 轮到你且能当场办的条数（别处处理的不算）·
我的驾驶舱只列摆了面板的和正开着的、可跳转 · 「设置 / 管理」只对管理员出现、鼠标停着再点也打得开、点开五项可跳转 · 用户卡点开是弹出层（口令在里面）·
/ 是全景 · 没有「旧版页面」菜单 · 控制面没口令也看不到管理入口。"""
import json, sys, urllib.request
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout

# 固定等待改成等条件（#954 批 E）：等不到不在等待处抛错，照常往下，由后面原来的断言带着当时的值报
def soft(fn):
    try: fn()
    except PWTimeout: pass
def painted(pg):
    """等页面再画两帧"""
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
cfg = json.load(open(sys.argv[1]))
M = cfg['base']; C = cfg['control']; TOK = cfg['token']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def lum(rgb):
    def ch(v):
        v = v / 255; return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = rgb; return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)
def ratio(a, b):
    la, lb = sorted([lum(a), lum(b)], reverse=True); return (la + 0.05) / (lb + 0.05)
def rgb(s): return tuple(int(float(x)) for x in s[s.index('(') + 1:s.index(')')].split(',')[:3])
def attention_count(token=None):
    req = urllib.request.Request(M + '/api/attention', headers={'x-admin-token': token} if token else {})
    # 角标只数「轮到你、而且能当场办」的条目（有答法、mine 不是假）；要到别处处理的不算。返回 (该数的, 全部)
    try:
        items = json.load(urllib.request.urlopen(req)).get('items', [])
        return len([x for x in items if x.get('answers') and x.get('mine') is not False]), len(items)
    except Exception: return 0, 0

# 弹出层、下拉菜单「开好了」：盒子有尺寸、放大 / 滑入动画的类已经摘掉。
# 不用「此刻可见不可见」来判断——动画起点那一帧尺寸是 0，慢机器上正好撞上就误判（CI 上撞上过两次）。
SETTLED = """(sel) => { const e = document.querySelector(sel); if (!e) return false; const r = e.getBoundingClientRect();
  const host = e.closest('.ant-popover, .ant-dropdown'); if (!host || r.width === 0 || r.height === 0) return false;
  return ![...host.classList].some(c => /-(appear|enter|leave)(-|$)/.test(c)) && !host.classList.contains('ant-popover-hidden') && !host.classList.contains('ant-dropdown-hidden'); }"""
def slow(page):
    """本机模拟慢 runner：WM_BROWSER_CPU_THROTTLE=6 把页面 CPU 放慢 6 倍，动画和取数的先后就和 CI 上接近。缺省不放慢。"""
    import os
    rate = float(os.environ.get('WM_BROWSER_CPU_THROTTLE', '0') or 0)
    if rate > 1: page.context.new_cdp_session(page).send('Emulation.setCPUThrottlingRate', {'rate': rate})
def settled(pg, sel, timeout=10000): pg.wait_for_function(SETTLED, arg=sel, timeout=timeout)

# 原型的一级入口是 全景、事项、驾驶舱、领域、谁能做什么、工作台市场、经验库；「团队」先保留（统筹 11-20：领域第 1 步不替换团队），排在领域后面
MAIN = ['全景', '事项', '驾驶舱', '领域', '团队', '谁能做什么', '工作台市场', '经验库', '知识树']
ADMIN = ['MCP 网关', '凭据库', '类型管理', '设置']
SIDE = '[data-testid=wm-side]'
MAIN_JS = """[...document.querySelectorAll('[data-testid=wm-side] nav[aria-label="工作"] .wm-nav-item')].map(e=>{const cs=getComputedStyle(e);return [e.innerText.split('\\n')[0].trim(), cs.color, [...(e.querySelector('.wm-nav-icon .anticon')?.classList||[])].find(c=>c.startsWith('anticon-'))||null]})"""

with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1440, 'height': 900})
    slow(pg)
    # 旧路由、新路由直接打开都还在（不被重定向到 /），外壳都在
    for path in ['/', '/work-items', '/sessions', '/cockpit', '/team', '/access', '/market', '/knowledge', '/knowledge-tree', '/attention', '/sops', '/mcp-gateways', '/types', '/settings']:
        pg.goto(M + path); pg.wait_for_selector(SIDE)
        check(f'业务面 {path} 直接打开可用（未被重定向到 /）', pg.evaluate('location.pathname') == path, pg.evaluate('location.pathname'))
    pg.goto(M + '/'); pg.wait_for_selector(SIDE)
    check('/ 是全景（顶栏标题）', pg.locator('.wm-top-title').first.inner_text().strip() == '全景', pg.locator('.wm-top-title').first.inner_text())
    items = pg.evaluate(MAIN_JS); names = [i[0] for i in items]
    check('侧栏主入口八个、按原型顺序（原型七个 +「团队」先保留）', names == MAIN, names)
    icons = [i[2] for i in items]
    check('主入口各有专属图标、不复用', None not in icons and len(set(icons)) == len(icons), icons)
    bg = rgb(pg.evaluate(f"getComputedStyle(document.querySelector('{SIDE}')).backgroundColor"))
    worst = min((ratio(rgb(c), bg), n) for n, c, _ in items)
    check(f'侧栏主入口文字对比度 ≥4.5（最低 {worst[0]:.2f} @{worst[1]}）', worst[0] >= 4.5)
    check('当前页在侧栏有选中态', pg.locator('[data-testid="nav-/"].on').count() == 1)
    check('没有「旧版页面」菜单', '旧版页面' not in pg.locator(SIDE).inner_text())
    check('没口令：侧栏没有「设置 / 管理」', pg.locator('[data-testid=nav-admin]').count() == 0)
    # 我的驾驶舱：合成实例里有两个，一个摆了面板，一个是空的
    ck = pg.locator(f'{SIDE} nav[aria-label="我的驾驶舱"] a')
    soft(lambda: ck.first.wait_for(timeout=10000))  # 驾驶舱列表是进页面后才读的
    check('「我的驾驶舱」只列摆了面板的；没有勾选框、「+」、「· 空」', ck.all_inner_texts() == ['旧布局舱'] and pg.locator(f'{SIDE} input').count() == 0 and '空' not in pg.locator(SIDE).inner_text(), pg.locator(SIDE).inner_text())
    if ck.count(): ck.first.click(); soft(lambda: pg.wait_for_url(M + f"/cockpit/{cfg['legacy_cockpit']}"))
    check('点驾驶舱跳到它的详情，菜单里是选中的', pg.evaluate('location.pathname') == f"/cockpit/{cfg['legacy_cockpit']}" and pg.locator(f'{SIDE} nav[aria-label="我的驾驶舱"] a.on').all_inner_texts() == ['旧布局舱'])
    pg.goto(M + f"/cockpit/{cfg['cockpit']}"); soft(lambda: pg.locator(f'{SIDE} a.wm-nav-sub.on').wait_for(timeout=10000))
    check('空的那个：开着的时候才在菜单里', sorted(ck.all_inner_texts()) == sorted(['旧布局舱', cfg['cockpit_name']]) and pg.locator(f'{SIDE} a.wm-nav-sub.on').all_inner_texts() == [cfg['cockpit_name']], ck.all_inner_texts())
    pg.locator('[data-testid="nav-/cockpit"]').click(); soft(lambda: pg.get_by_role('main').get_by_text(cfg['cockpit_name']).wait_for(timeout=10000))
    check('「驾驶舱」页里两个都在', all(pg.get_by_role('main').get_by_text(n, exact=True).count() == 1 for n in ('旧布局舱', cfg['cockpit_name'])))
    # 用户卡 → 弹出层 → 口令
    pg.goto(M + '/'); pg.wait_for_selector(SIDE)
    pg.locator('[data-testid=wm-me]').click()
    pop = pg.locator('.wm-me-pop'); pg.locator('[data-testid=wm-me][aria-expanded=true]').wait_for(); settled(pg, '.wm-me-pop')
    check('用户卡点开是弹出层（aria-expanded 为真），口令在里面', pop.is_visible() and pg.locator('[data-testid=wm-me]').get_attribute('aria-expanded') == 'true' and pop.locator('button', has_text='管理员口令').count() == 1)
    pop.locator('button', has_text='口令').click()
    pg.locator('.ant-popover input[type=password]').last.fill(TOK)
    pg.locator('.ant-popover button', has_text='保').last.click()
    pg.wait_for_selector('[data-testid=nav-admin]', timeout=10000)
    pg.keyboard.press('Escape'); pg.mouse.click(900, 450)  # 关掉用户卡弹出层：等它真收起来
    soft(lambda: pg.wait_for_function("() => ![...document.querySelectorAll('.ant-popover')].some((e) => !e.classList.contains('ant-popover-hidden') && e.getBoundingClientRect().width > 0)"))
    check('有口令：侧栏底部出现「设置 / 管理」', pg.locator('[data-testid=nav-admin]').count() == 1)
    # 角标 = 轮到这个身份、能当场办的条数；合成实例里的 25 条统一待办没有当场的答法，不该算进去
    want, total = attention_count(TOK)
    # 换了身份，角标要重读一次：等角标的数变成该有的数（等不到由下面的断言带着当时的值报）
    soft(lambda: pg.wait_for_function("(w) => { const e = document.querySelector('[data-testid=nav-pending]'); return (e ? parseInt(e.innerText, 10) || 0 : 0) === w; }", arg=want))
    got = pg.locator('[data-testid=nav-pending]')
    got_n = int(got.inner_text()) if got.count() else 0
    check(f'「全景」角标 = 轮到你且能当场办的条数（{got_n} / {want}；关注共 {total} 条，别处处理的不算）', total > 0 and got_n == want and want < total, (got_n, want, total))
    # 设置 / 管理：五项，点了跳转。鼠标先停在上面一会儿再点（人就是这么点的）：要打开，不是把自己弹出来的又收回去
    pg.locator('[data-testid=nav-admin]').hover(); pg.wait_for_timeout(500)
    pg.locator('[data-testid=nav-admin]').click()
    OPEN_MENU = '.ant-dropdown:not(.ant-dropdown-hidden) .ant-dropdown-menu-item'
    pg.locator(OPEN_MENU, has_text='类型管理').first.wait_for(); settled(pg, OPEN_MENU)
    menu = [t.strip() for t in pg.locator(OPEN_MENU).all_inner_texts()]
    check('「设置 / 管理」里五项', menu == ADMIN, menu)
    pg.locator(OPEN_MENU, has_text='类型管理').click()
    pg.wait_for_url(M + '/types')
    check('点「类型管理」跳到 /types', pg.evaluate('location.pathname') == '/types')
    DELETE = '[data-testid=type-delete-open]'
    soft(lambda: pg.locator(DELETE).first.wait_for(timeout=10000))
    check('有口令：类型页没人用的类型可以删', pg.locator(DELETE).count() > 0 and pg.locator(DELETE).first.is_enabled())
    check('在管理页时「设置 / 管理」是选中态', pg.locator('[data-testid=nav-admin].on').count() == 1)
    # 控制面：没口令看不到管理入口
    pg2 = b.new_page(viewport={'width': 1440, 'height': 900})
    pg2.goto(C + '/types'); pg2.wait_for_selector(SIDE)
    check('控制面没口令：看不到「设置 / 管理」', pg2.locator('[data-testid=nav-admin]').count() == 0)
    soft(lambda: pg2.locator(DELETE).first.wait_for(timeout=10000))
    n = pg2.locator(DELETE).count()
    check(f'没口令直接打开类型页：{n} 个「删除」都按不了，和「编辑」一样', n > 0 and all(pg2.locator(DELETE).nth(i).is_disabled() for i in range(n)))
    b.close()
print(f'sider-menu-browser: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
