"""#1108 E3 第 11 组的浏览器一侧，由 scripts/shell-extensions-browser.mjs 调用，参数为配置 JSON 路径。"""
import json, mimetypes, os, sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1]))
M, TOK, DIST = cfg['base'], cfg['token'], os.path.realpath(cfg['dist'])
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

def serve(route):
    """静态资产和页面文档换成带夹具的那份产物；接口照常走服务端。"""
    request = route.request
    path = urlsplit(request.url).path
    if path.startswith('/api/'): return route.continue_()
    file = os.path.realpath(os.path.join(DIST, path.lstrip('/')))
    if not (file.startswith(DIST + os.sep) and os.path.isfile(file)):
        if request.resource_type != 'document': return route.continue_()
        file = os.path.join(DIST, 'index.html')
    kind = {'.js': 'application/javascript', '.json': 'application/json'}.get(os.path.splitext(file)[1]) or mimetypes.guess_type(file)[0] or 'application/octet-stream'
    route.fulfill(status=200, content_type=kind, body=open(file, 'rb').read())

def settle(pg):
    pg.wait_for_load_state('networkidle')
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    pg.wait_for_timeout(300)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 800})
    ctx.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(TOK))
    ctx.add_cookies([{'name': 'session_id', 'value': 'fake-internal-admin-0001', 'url': M}])
    ctx.route(M + '/**', serve)
    pg = ctx.new_page(); pg.set_default_timeout(20000)
    errors, warnings = [], []
    pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else (warnings.append(m.text) if m.type == 'warning' else None))

    def count(tag): return pg.locator(f'[data-testid=wm-fixture-{tag}]').count()
    def side(): return pg.locator('[data-testid=wm-side]').count()
    def visit(path):
        del errors[:]
        pg.goto(M + path); settle(pg)
        return pg.evaluate('() => location.pathname')

    visit('/fixture-board')
    pg.wait_for_function("() => !!document.documentElement.dataset.wmShell", timeout=20000)
    state = pg.evaluate("() => document.documentElement.dataset.wmShell")
    check('带扩展的生产构建：外壳自检通过、由 Cordis 根接手', state == 'active', (state, errors[:3]))
    check('扩展页深链可开，带侧栏，无脚本错误', count('board') == 1 and side() == 1 and not errors, (count('board'), side(), errors[:3]))
    check('扩展和内置页同名的两条各打一次提示，写明谁生效',
          sum('/settings 和内置页同名，生效的是扩展页' in w for w in warnings) == 1 and sum('/team 和内置页同名，生效的是内置页' in w for w in warnings) == 1,
          [w for w in warnings if '同名' in w])
    check('没有扩展路由被宿主拒收', not any('没进外壳宿主' in w for w in warnings), [w for w in warnings if '没进外壳宿主' in w])
    landed = visit('/fixture-board/7')
    check('带参数的扩展页（相对写法）深链可开', landed == '/fixture-board/7' and count('item') == 1 and not errors, (landed, count('item'), errors[:3]))
    landed = visit('/settings')
    check('排在插入点（事项详情页）之后的内置页与扩展同名：扩展页生效', landed == '/settings' and count('settings') == 1 and side() == 1 and not errors, (landed, count('settings'), errors[:3]))
    landed = visit('/team')
    check('排在插入点（事项详情页）之前的内置页与扩展同名：内置页生效', landed == '/team' and count('team') == 0 and side() == 1 and not errors, (landed, count('team'), errors[:3]))
    landed = visit('/lifecycle')
    check('生命周期全景已清退（属主 2026-12-21）：扩展还带着 /lifecycle 也不挂，旧链接落回全景', landed == '/' and count('lifecycle') == 0 and side() == 1 and not errors, (landed, count('lifecycle'), errors[:3]))
    nav = pg.locator('[data-testid=wm-side]')
    check('扩展菜单照常进侧栏（对照）；已清退的 /lifecycle 菜单不进，只有清退页的组整组不出',
          nav.locator('[data-testid="nav-/fixture-board"]').count() == 1 and nav.locator('[data-testid="nav-/lifecycle"]').count() == 0
          and nav.get_by_text('合成全景').count() == 0 and nav.get_by_text('只有清退页的组').count() == 0,
          (nav.locator('[data-testid="nav-/fixture-board"]').count(), nav.locator('[data-testid="nav-/lifecycle"]').count()))
    landed = visit('/market')
    check('内置页照常（带扩展时不受影响）', landed == '/market' and side() == 1 and not errors, (landed, errors[:3]))
    del errors[:]
    pg.evaluate("() => { history.pushState({}, '', '/fixture-board'); dispatchEvent(new PopStateEvent('popstate')); }"); settle(pg)
    check('接手之后站内跳到扩展页照常', count('board') == 1 and not errors, (count('board'), errors[:3]))
    landed = visit('/fixture-nope')
    check('不认识的地址仍落回首页', landed == '/' and not errors, (landed, errors[:3]))
    b.close()

print(f'\nshell-extensions-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
