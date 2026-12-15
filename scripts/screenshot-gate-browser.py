"""#1108 片 D 截图零差异门的浏览器一侧：由 scripts/screenshot-gate-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
口径和 #1199 的 route-baseline-browser.py 一致：管理员口令在每个文档加载前写进 sessionStorage，浏览器时钟钉在 2026-11-30 10:00（上海），zh-CN，
只放行本实例的请求，等转圈和骨架屏退掉再截。另外固定：简体浅色主题、减少动效、设备像素比 1、关动画、藏光标、等字体就绪。
每页每个视口一张整页截图，图名用 config 里给的（shell 页 <页>@<视口>.png，其余 <页>@<布局>@<视口>.png）。遮罩只认配置里逐条写明原因的那几条。
各场景的路由、夹具、打开步骤与截后断言按场景 ID 分文件放在 scripts/screenshot-scenarios/<id>.py 自动发现，本脚本不含逐场景分支。
没画完的页点名并退出码 1：不裁决不确定的画面。"""
import json, os, sys
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SCENARIOS_DIR = os.path.join(HERE, 'screenshot-scenarios')
sys.path.insert(0, SCENARIOS_DIR)
from _loader import load_scenarios

cfg_path = sys.argv[1]
cfg = json.load(open(cfg_path))
BASE, CARD, OUT = cfg['base'], cfg['card'], cfg['out']
APP, APP_CARD = cfg.get('app', ''), cfg.get('app_card', '')
def fill(url):  # 地址占位：{card} 合成卡片、{app} 合成自产台 slug、{app_card} 那张台的卡片（见 scripts/lib/screenshot-gate.mjs 的 PAGES）
    return url.replace('{app_card}', APP_CARD).replace('{app}', APP).replace('{card}', CARD).replace('{cockpit}', cfg['cockpit']).replace('{bench}', cfg['bench'])
SETTLED = os.environ.get('SHOT_GATE_SETTLED_JS') or "() => !document.querySelector('.ant-spin-spinning, .ant-skeleton-active, [data-testid=use-entry-loading]')"
SETTLE_MS = int(os.environ.get('SHOT_GATE_SETTLE_MS') or '10000')
os.makedirs(OUT, exist_ok=True)

scenarios = load_scenarios(SCENARIOS_DIR, valid_ids={page['id'] for page in cfg['pages']})


def only_self(route):
    if route.request.url.startswith(BASE + '/') or route.request.url == BASE: return route.continue_()
    return route.abort()


unsettled, errors_seen, index = [], [], []
with sync_playwright() as p:
    # 渲染噪声开关：圆角抗锯齿、字体亚像素定位、LCD 文字、GPU 光栅化在两次运行之间会差几个像素。两边（基线与候选）用同一组开关，所以不影响「有没有变」的判断。
    b = p.chromium.launch(args=['--disable-gpu', '--disable-lcd-text', '--font-render-hinting=none', '--disable-font-subpixel-positioning', '--disable-skia-runtime-opts', '--force-color-profile=srgb', '--disable-partial-raster', '--disable-threaded-animation', '--run-all-compositor-stages-before-draw'])
    def new_ctx(vp, admin):
        c = b.new_context(viewport={'width': vp['width'], 'height': vp['height']}, device_scale_factor=1, locale='zh-CN', timezone_id='Asia/Shanghai',
                          color_scheme='light', reduced_motion='reduce')
        c.clock.set_fixed_time('2026-11-30T10:00:00+08:00')
        if admin: c.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(cfg['admin_token']))
        c.route('**/*', only_self)
        return c
    ordinary = [page for page in cfg['pages'] if not page.get('seed_mcp_session')]
    seeded_pages = [page for page in cfg['pages'] if page.get('seed_mcp_session')]
    # Both viewports must finish ordinary scenes before a fixture writes to the shared database.
    batches = [(vp, pages) for pages in (ordinary, seeded_pages) if pages for vp in cfg['viewports']]
    seeded_names = set()
    for vp, pages in batches:
        # admin: false 的页另开一个不带管理口令的上下文：本标签页存着口令时 GoFrame 不内嵌（#292 M4），带口令截到的是「暂不内嵌」提示
        with_admin, no_admin = new_ctx(vp, True), new_ctx(vp, False)
        for page in pages:
            ctx = no_admin if page.get('admin') is False else with_admin
            if page.get('person'):  # 业务会话：视图台入口按业务身份判权（见 scripts/lib/screenshot-gate.mjs 的 PAGES）
                ck_name, ck_value = cfg['person_cookie'].split('=', 1)
                ctx.add_cookies([{'name': ck_name, 'value': ck_value, 'url': BASE}])
            pg = ctx.new_page()
            errs = []
            name = page['names'][vp['id']]  # 图名由 scripts/lib/screenshot-gate.mjs 的 imageName 定（带布局），这里不自己拼
            scenario = scenarios.get(page['id'], {})
            format_pageerror = scenario.get('pageerror_message')
            pg.on('pageerror', lambda e, fmt=format_pageerror: errs.append(fmt(e) if fmt else str(e)))
            env = {
                'pg': pg, 'cfg': cfg, 'cfg_path': cfg_path,
                'base': BASE, 'card': CARD, 'out': OUT,
                'page': page, 'vp': vp, 'name': name,
                'settle_ms': SETTLE_MS, 'errs': errs, 'unsettled': unsettled, 'state': {},
            }
            if 'setup' in scenario:
                scenario['setup'](env)
            session_name = page.get('seed_mcp_session')
            if session_name and session_name not in seeded_names:
                seeded = ctx.request.post(BASE + '/api/mcp/sessions', headers={'x-admin-token': cfg['admin_token'], 'sec-fetch-site': 'same-origin'}, data={'name': session_name})
                if not seeded.ok:
                    raise RuntimeError('seed mcp session failed: HTTP %s' % seeded.status)
                seeded_names.add(session_name)
            pg.goto(BASE + fill(page['url']), wait_until='load')
            pg.wait_for_timeout(500)
            try: pg.wait_for_function(SETTLED, timeout=SETTLE_MS)
            except Exception:
                unsettled.append('%s@%s' % (page['id'], vp['id']))
                print('  ! 没画完（%d 毫秒内转圈或骨架屏未退）：%s@%s' % (SETTLE_MS, page['id'], vp['id']))
            if page.get('pre_click'):
                pg.locator(page['pre_click']).click()
            if 'before_click' in scenario:
                scenario['before_click'](env)
            if page.get('click'):  # 对话框这类「点了才出现」的画面：截前点一下，等它画完（弹窗有展开动画）
                pg.locator(page['click']).first.click()
                pg.wait_for_timeout(900)
            if page.get('expect'):  # 等一会儿再数（台页的脚本在 load 之后才写标记）；等不到不在这里报，下一行照数
                try: pg.locator(page['expect']).first.wait_for(timeout=3000)
                except Exception: pass
            if page.get('expect') and pg.locator(page['expect']).count() == 0:
                unsettled.append('%s@%s' % (page['id'], vp['id']))
                print('  ! 没截到该截的画面（缺 %s）：%s@%s' % (page['expect'], page['id'], vp['id']))
            if page.get('frame_expect'):  # 嵌入页：框里的台页也得画出来，不只是外面有个空框
                fr_sel, inner = page['frame_expect']
                try: pg.frame_locator(fr_sel).locator(inner).wait_for(timeout=SETTLE_MS)
                except Exception:
                    unsettled.append('%s@%s' % (page['id'], vp['id']))
                    print('  ! 框里没画出该有的台页（缺 %s）：%s@%s' % (inner, page['id'], vp['id']))
            page_w = pg.evaluate('() => document.documentElement.scrollWidth')
            if page_w > vp['width']:  # 整页被撑得比视口宽（如 390 下 /use 顶栏放不下），基线会把溢出冻进去，当失败
                unsettled.append('%s@%s' % (page['id'], vp['id']))
                print('  ! 页面比视口宽（%d > %d）：%s@%s' % (page_w, vp['width'], page['id'], vp['id']))
            try: pg.evaluate('() => document.fonts.ready')
            except Exception: pass
            if 'before_screenshot' in scenario:
                scenario['before_screenshot'](env)
            pg.wait_for_timeout(700)
            masks = [pg.locator(m['selector']) for m in cfg.get('masks', []) if m['page'] == page['id']]
            options = dict(full_page=True, animations='disabled', caret='hide', scale='css', mask=masks)
            if 'capture' in scenario:
                scenario['capture'](env, options)
            else:
                pg.screenshot(path=os.path.join(OUT, name), **options)
            if 'after_screenshot' in scenario:
                scenario['after_screenshot'](env)
            if errs: errors_seen.append((name, errs[:2]))
            index.append({'name': name, 'finalPath': pg.url.replace(BASE, '').split('?')[0].replace('/' + APP_CARD, '/{app_card}').replace('/' + APP + '/', '/{app}/').replace('/' + CARD, '/{card}')})
            pg.close()
            if page.get('person'): ctx.clear_cookies()
        with_admin.close(); no_admin.close()
    b.close()
json.dump(index, open(os.path.join(OUT, 'index.json'), 'w'), ensure_ascii=False, indent=2)
for name, errs in errors_seen: print('  ! 未捕获的脚本错误', name, errs)
sys.exit(1 if unsettled else 0)
