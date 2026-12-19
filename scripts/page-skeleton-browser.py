"""页面骨架浏览器回归（新外壳 #571）；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
每个页面：页面标题区照 PM-OA 项目模板（属主 12-19 选外壳 B）——25px 大标题一行放下、下面一行说明，标题 = 导航里的页面名（旧入口也有名字），没有 antd 面包屑大标题，右上至多 1 个 primary；
详情页：顶栏「页面名 / 详情名」，页面名可点回列表。"""
import json, sys
from playwright.sync_api import sync_playwright
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
PAGES = [('/', '全景'), ('/work-items', '事项'), ('/cockpit', '驾驶舱'), ('/team', '团队'), ('/access', '谁能做什么'), ('/market', '工作台市场'), ('/knowledge', '经验库'),
         ('/attention', '等你拍板'), ('/sops', 'SOP 交付空间'),
         ('/mcp-gateways', 'MCP 网关'), ('/vault', '凭据库'), ('/types', '类型管理'), ('/settings', '设置')]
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
        # 内容区不能比主区卡片宽（宽表页 wide 在 1440 下曾经向右溢出 64px）
        over = pg.evaluate("(() => { const b = document.querySelector('.wm-page-body'), m = document.querySelector('.wm-main'); if (!b || !m) return 0; return Math.round(b.getBoundingClientRect().right - m.getBoundingClientRect().right); })()")
        check(f'{path} 页面标题区：标题「{name}」一行放下 · 主操作 ≤1 · 无旧面包屑大标题 · 内容区不溢出', title == name and th <= 40 and primaries <= 1 and old == 0 and over <= 0, (title, th, primaries, old, over))
    # 宽表页（WmPage wide）：现在没有页面在用，所以在一个页面上临时加上 wide 的类来量——
    # 内容区含内边距不能超出主区卡片，左右留白对称（1440 下曾经向右溢出 64px）
    pg.goto(M + '/market'); pg.wait_for_selector('.wm-page-body')
    wide = pg.evaluate("""(() => { const b = document.querySelector('.wm-page-body'), m = document.querySelector('.wm-main'); b.classList.add('wm-page-body-wide');
      const rb = b.getBoundingClientRect(), rm = m.getBoundingClientRect(); return [Math.round(rb.left - rm.left), Math.round(rm.right - rb.right), Math.round(rb.width)]; })()""")
    check(f'宽表页内容区不溢出主区、左右对称（左 {wide[0]} 右 {wide[1]} 宽 {wide[2]}）', wide[0] >= 0 and wide[1] >= 0 and abs(wide[0] - wide[1]) <= 2, wide)
    pg.goto(M + f"/cockpit/{cfg['cockpit']}")
    pg.wait_for_selector('.wm-top-crumb')
    pg.wait_for_function(f"document.querySelector('.wm-top-crumb')?.innerText.includes({json.dumps(cfg['cockpit_name'])})")
    crumb = pg.locator('.wm-top-crumb').inner_text().replace('\n', '').replace(' ', '')
    check('驾驶舱详情顶栏 = 驾驶舱 / 详情名', crumb == f"驾驶舱/{cfg['cockpit_name']}".replace(' ', ''), crumb)
    pg.locator('.wm-top-crumb a', has_text='驾驶舱').click()
    pg.wait_for_url(M + '/cockpit')
    check('点「驾驶舱」回到列表', pg.evaluate('location.pathname') == '/cockpit')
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
