"""页面骨架浏览器回归（新外壳 #571）；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
每个页面：页面标题区照 PM-OA 项目模板（属主 12-19 选外壳 B）——25px 大标题一行放下、下面一行说明，标题 = 导航里的页面名（旧入口也有名字），没有 antd 面包屑大标题，右上至多 1 个 primary；
详情页：顶栏「页面名 / 详情名」，页面名可点回列表。
浏览器标签：写明是哪一页、哪一条、哪个应用，换页跟着换。"""
import json, sys
from playwright.sync_api import sync_playwright
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
PAGES = [('/', '全景'), ('/work-items', '事项'), ('/sessions', '会话'), ('/cockpit', '驾驶舱'), ('/team', '团队'), ('/access', '谁能做什么'), ('/market', '工作台市场'), ('/knowledge', '经验库'), ('/knowledge-tree', '知识树'),
         ('/attention', '等你拍板'), ('/sops', 'SOP 交付空间'),
         ('/mcp-gateways', 'MCP 网关'), ('/vault', '凭据库'), ('/types', '类型管理'), ('/settings', '设置')]
MARKET = '工作台市场'
def tab_is(pg, *names):  # 标签名在画完以后才写，等一会儿再认
    want = ' · '.join([n for n in names if n != MARKET] + [MARKET])
    try: pg.wait_for_function('t => document.title === t', arg=want, timeout=5000); return True
    except Exception: return False
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={'width': 1440, 'height': 900})
    for path, name in PAGES:
        pg.goto(M + path)
        try: pg.wait_for_selector('.wm-page [data-testid=wm-top]', timeout=10000)
        except Exception: check(f'{path} 有新外壳的顶栏', False); continue
        top = pg.locator('.wm-page [data-testid=wm-top]').first
        title = top.locator('.wm-top-title').first.inner_text().strip() if top.locator('.wm-top-title').count() else ''
        th = round(top.locator('.wm-top-title, .wm-top-crumb').first.bounding_box()['height'])
        primaries = top.locator('.wm-top-actions .ant-btn-primary').count()
        old = pg.locator('.ant-page-header, .ant-pro-page-container .ant-breadcrumb').count()
        # 标题和内容铺满主区，左右各留 24px（属主 2026-12-25「我发现视图没有把宽度完全展开」），窗口多宽都一样
        gaps = {}
        for w, h in [(1920, 940), (1440, 900)]:
            pg.set_viewport_size({'width': w, 'height': h})
            gaps[w] = pg.evaluate("(() => { const m = document.querySelector('.wm-main'), l = m.getBoundingClientRect().left; return ['.wm-page > .wm-top', '.wm-page > .wm-page-body'].flatMap((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.left - l), Math.round(l + m.clientWidth - r.right)]; }); })()")
        check(f'{path} 标题和内容铺满主区，左右各留 24px', all(g == [24] * 4 for g in gaps.values()), gaps)
        # 内容区不能比主区卡片宽（1440 下曾经向右溢出 64px）
        over = pg.evaluate("(() => { const b = document.querySelector('.wm-page-body'), m = document.querySelector('.wm-main'); if (!b || !m) return 0; return Math.round(b.getBoundingClientRect().right - m.getBoundingClientRect().right); })()")
        check(f'{path} 页面标题区：标题「{name}」一行放下 · 主操作 ≤1 · 无旧面包屑大标题 · 内容区不溢出', title == name and th <= 40 and primaries <= 1 and old == 0 and over <= 0, (title, th, primaries, old, over))
        check(f'{path} 浏览器标签写的是「{name}」', tab_is(pg, name), pg.title())
        h1 = [t.strip() for t in pg.get_by_role('heading', level=1).all_inner_texts()]
        check(f'{path} 读屏认得出页面名：一级标题只有「{name}」', h1 == [name], h1)
    pg.goto(M + f"/cockpit/{cfg['cockpit']}")
    pg.wait_for_selector('.wm-top-crumb')
    pg.wait_for_function(f"document.querySelector('.wm-top-crumb')?.innerText.includes({json.dumps(cfg['cockpit_name'])})")
    crumb = pg.locator('.wm-top-crumb').inner_text().replace('\n', '').replace(' ', '')
    pg.wait_for_selector('[data-testid=ck-frame]')
    side = pg.evaluate("() => { const m = document.querySelector('.wm-main'), l = m.getBoundingClientRect().left, c = document.querySelector('[data-testid=ck-frame]').getBoundingClientRect(); return [Math.round(c.left - l), Math.round(l + m.clientWidth - c.right)]; }")
    check('驾驶舱里的几栏也铺满，左右各留 24px', side == [24, 24], side)
    check('驾驶舱详情顶栏 = 驾驶舱 / 详情名', crumb == f"驾驶舱/{cfg['cockpit_name']}".replace(' ', ''), crumb)
    h1 = [t.strip() for t in pg.get_by_role('heading', level=1).all_inner_texts()]; check('详情页的一级标题是这一个的名字', h1 == [cfg['cockpit_name']], h1)
    check('详情页的浏览器标签先写是哪一个', tab_is(pg, cfg['cockpit_name'], '驾驶舱'), pg.title())
    pg.locator('.wm-top-crumb a', has_text='驾驶舱').click()
    pg.wait_for_url(M + '/cockpit')
    check('点「驾驶舱」回到列表', pg.evaluate('location.pathname') == '/cockpit')
    check('回到列表，浏览器标签跟着换，不留详情的名字', tab_is(pg, '驾驶舱'), pg.title())
    # 从市场打开的应用各开各的标签页：标签上写应用名，分得清哪个是哪个；回全景，名字也换回来（合成的这张登记的是市场自己，不嵌，只给回去的按钮）
    app = next(w for w in pg.request.get(M + '/api/workbenches').json() if w['name'] == '列表合成台')
    pg.goto(M + f"/use/{app['id']}"); pg.wait_for_selector('[data-testid=use-self]')
    check('打开的应用：浏览器标签写应用名', tab_is(pg, '列表合成台'), pg.title())
    pg.get_by_test_id('use-self').get_by_role('button', name='返回全景').click(); pg.wait_for_selector('.wm-page [data-testid=wm-top]')
    check('从应用回到全景：浏览器标签换成「全景」', tab_is(pg, '全景'), pg.title())
    # 技能自己的页面（替原来 /skills 那条外壳断言；上一版的技能市场总表 2026-11-14 删了）：合成实例里没有技能，这页说没有这个技能，外壳照样要对
    pg.goto(M + '/market/skill/syn-none'); pg.wait_for_selector('.wm-page [data-testid=wm-top]'); pg.wait_for_selector('[data-testid=skd-problem]')
    top = pg.locator('.wm-page [data-testid=wm-top]').first
    th = round(top.locator('.wm-top-title, .wm-top-crumb').first.bounding_box()['height'])
    crumb = top.inner_text().replace('\n', '').replace(' ', '')
    old = pg.locator('.ant-page-header, .ant-pro-page-container .ant-breadcrumb').count()
    over = pg.evaluate("(() => { const b = document.querySelector('.wm-page-body'), m = document.querySelector('.wm-main'); if (!b || !m) return 0; return Math.round(b.getBoundingClientRect().right - m.getBoundingClientRect().right); })()")
    check('/market/skill/<标识> 页面标题区：从「工作台市场」进来 · 一行放下 · 无旧面包屑大标题 · 内容区不溢出', crumb.startswith('工作台市场') and th <= 40 and old == 0 and over <= 0, (crumb, th, old, over))
    b.close()
print(f'page-skeleton-browser: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
