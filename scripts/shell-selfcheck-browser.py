"""#1108 U3b：外壳启动自检（设计 docs/cordis-client-shell-step1.md §3「客户端版本启动自检」）。
由 scripts/shell-selfcheck-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
结果读根元素的 data-wm-shell（active / fallback）。回环地址是安全上下文，有 crypto.subtle；「拿不到」那一支用初始化脚本把它去掉。
「接手时页面不动」的量法：扣住构建清单的应答，页面画好后在 #root 上挂一个 DOM 变动观察器、记下已发出的接口请求，再放行；
Cordis 根接手后一条 DOM 变动都没有、接口请求一条没多。"""
import json, sys
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1]))
M, TOK = cfg['base'], cfg['token']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

SIDE = '[data-testid=wm-side]'
NOTICE = '[data-testid=settings-shell-selfcheck]'
ABOUT = '/settings?v=about'  # 提示在设置页「关于」那一块
MANIFEST = '**/client-cordis-manifest.json'
NO_SUBTLE = "Object.defineProperty(window.crypto, 'subtle', { configurable: true, get: () => undefined });"

def settle(pg):
    pg.wait_for_load_state('networkidle')
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    pg.wait_for_timeout(300)
def status(pg):
    pg.wait_for_function("() => !!document.documentElement.dataset.wmShell", timeout=20000)
    return pg.evaluate("() => document.documentElement.dataset.wmShell")
def spa_go(pg, to):
    pg.evaluate("(to) => { history.pushState({}, '', to); dispatchEvent(new PopStateEvent('popstate')); }", to); settle(pg)

with sync_playwright() as p:
    b = p.chromium.launch()
    def open_ctx(*scripts):
        ctx = b.new_context(viewport={'width': 1280, 'height': 800})
        ctx.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(TOK))
        for s in scripts: ctx.add_init_script(s)
        pg = ctx.new_page(); pg.set_default_timeout(15000)
        errors = []
        pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
        pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        return ctx, pg, errors

    # 通过：Cordis 根接手时页面一点不动
    ctx, pg, errors = open_ctx()
    held, api = [], []
    pg.route(MANIFEST, lambda route: held.append(route))
    pg.on('request', lambda r: api.append(r.url) if '/api/' in r.url else None)
    pg.goto(M + '/team'); pg.locator(SIDE).wait_for(); pg.wait_for_timeout(1500)
    check('前提：清单被扣住时页面已经画好、还没接手', len(held) == 1 and pg.evaluate("() => !document.documentElement.dataset.wmShell"), len(held))
    pg.evaluate("() => { window.__moves = []; new MutationObserver((list) => { for (const m of list) window.__moves.push(m.type + ':' + (m.target.nodeName || '')) }).observe(document.getElementById('root'), { subtree: true, childList: true, attributes: true, characterData: true }) }")
    before = len(api)
    held[0].continue_()
    check('真实构建下自检通过', status(pg) == 'active', errors[:2])
    pg.unroute(MANIFEST)
    settle(pg)
    moves = pg.evaluate("() => window.__moves")
    check('接手时页面一条 DOM 变动都没有', moves == [], moves[:6])
    check('接手不多发接口请求', len(api) == before, api[before:][:4])
    spa_go(pg, '/market')
    check('接手之后照常跳页', pg.url.endswith('/market') and pg.locator(SIDE).count() == 1, pg.url)
    spa_go(pg, ABOUT)
    check('通过时设置页不出现自检提示', pg.locator(NOTICE).count() == 0)
    pg.goto(M + ABOUT); check('深链直接进设置页仍是设置页（首屏不等自检）', status(pg) == 'active' and pg.url.endswith(ABOUT), pg.url)
    check('通过的这一路没有脚本异常或 console.error', not errors, errors[:3])
    del errors[:]
    # #1108 E3：分组接手的页面（分组表见 web/src/cordis-shell/route-groups.ts）深链打开照常
    for path, side in cfg['grouped']:
        pg.goto(M + path)
        took = status(pg) == 'active'
        # 事项这几页一直有挂着的请求，等不到网络空闲（不分组的构建上也一样），所以只等几秒
        try: pg.wait_for_load_state('networkidle', timeout=5000)
        except Exception: pass
        pg.wait_for_timeout(300)
        landed = pg.evaluate('() => location.pathname')
        check(f'接手后深链 {path}：停在原地址、布局对', took and landed == path and pg.locator(SIDE).count() == side, (landed, pg.locator(SIDE).count()))
    pg.goto(M + '/synthetic-unknown-page')
    took = status(pg) == 'active'
    pg.wait_for_timeout(500)
    check('接手后不认识的地址仍由兜底带回首页', took and pg.evaluate('() => location.pathname') == '/' and pg.locator(SIDE).count() == 1, pg.url)
    # 带参数的页用的是不存在的对象，页面把服务端的 404 记在控制台是正常的；这里只认没人接住的异常和外壳自己的报错
    bad = [e for e in errors if e.startswith('pageerror:') or '外壳' in e]
    check('逐页深链没有未捕获的脚本异常，也没有外壳自检报错', not bad, bad[:3])
    ctx.close()

    # 没有 crypto.subtle（纯 HTTP 访问时的情形）
    ctx, pg, errors = open_ctx(NO_SUBTLE)
    pg.goto(M + '/team')
    check('前提：这一页里 crypto.subtle 确实拿不到', pg.evaluate("() => window.crypto.subtle === undefined"))
    check('没有 crypto.subtle 时用仓内 SHA-256，照样通过', status(pg) == 'active' and not errors, errors[:2])
    ctx.close()

    # 清单版本不符：回落，不挡页面，设置页记得住
    def other_version(route):
        resp = route.fetch(); body = resp.json(); body['resolvedCordisVersion'] = '4.0.5'
        route.fulfill(response=resp, body=json.dumps(body))
    ctx, pg, errors = open_ctx()
    pg.route(MANIFEST, other_version)
    pg.goto(M + '/team')
    check('版本不符：留在原外壳', status(pg) == 'fallback')
    settle(pg)
    check('回落时页面照常：侧栏在、地址没变', pg.locator(SIDE).count() == 1 and pg.url.endswith('/team'), pg.url)
    check('控制台报一次，带原因代号', len(errors) == 1 and 'cordis-version-mismatch' in errors[0], errors[:3])
    spa_go(pg, ABOUT)
    text = pg.locator(NOTICE).inner_text()
    check('设置页显示本机累计 1 次和原因', '累计 1 次' in text and 'cordis-version-mismatch' in text, text)
    pg.goto(M + ABOUT); status(pg); settle(pg)
    text = pg.locator(NOTICE).inner_text()
    check('再开一次页面累计到 2 次', '累计 2 次' in text, text)
    ctx.close()

    # #1108 U4：设计 §3 三类合同在生产构建上补齐——没有清单（无法核实）、清单报出两个实例
    def two_instances(route):
        resp = route.fetch(); body = resp.json(); body['cordisInstanceCount'] = 2
        route.fulfill(response=resp, body=json.dumps(body))
    for label, handler, reason in (('没有构建清单', lambda route: route.fulfill(status=404, body='not found'), 'missing-actual-build-manifest'),
                                   ('清单报出两个实例', two_instances, 'invalid-cordis-instance-count:2')):
        ctx, pg, errors = open_ctx()
        pg.route(MANIFEST, handler)
        pg.goto(M + ABOUT)
        stayed = status(pg) == 'fallback'
        settle(pg)
        check(f'{label}：留在原外壳、页面照常、控制台报一次、设置页记下原因',
              stayed and len(errors) == 1 and reason in errors[0] and pg.url.endswith(ABOUT) and reason in pg.locator(NOTICE).inner_text(), errors[:2])
        ctx.close()

    # 资产被换过：页面照常装的是原件，取证读到的是另一份
    def swapped(route):
        if route.request.resource_type != 'fetch': return route.continue_()
        resp = route.fetch(); route.fulfill(response=resp, body=resp.body() + b'\n/* swapped */')
    for label, scripts in (('crypto.subtle', ()), ('仓内实现', (NO_SUBTLE,))):
        ctx, pg, errors = open_ctx(*scripts)
        pg.route('**/assets/*.css', swapped)
        pg.goto(M + '/team')
        check(f'资产被换过（{label}）：判不符、留在原外壳', status(pg) == 'fallback' and len(errors) == 1 and 'asset-digest-mismatch' in errors[0], errors[:2])
        ctx.close()
    b.close()

print(f'\nshell-selfcheck-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
