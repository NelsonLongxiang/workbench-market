"""页面自己出错时不白屏；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
让接口回一份形状不对的数据（数组里第一条是 null），页面代码会抛错：侧栏要还在，主区写明这一页显示不出来；
换页、换筛选、再试一次、返回全景都能恢复；外壳自己出错时最外层接住，刷新能救回来。"""
import json, sys, time
from playwright.sync_api import sync_playwright
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

def spoiled(x, depth=0):
    if isinstance(x, list): return [None] + x[1:]
    if isinstance(x, dict) and depth < 2: return {k: spoiled(v, depth + 1) for k, v in x.items()}
    return x

def open_spoiled(b, url, switch):
    """开一页，接口回的数据按 switch['on'] 决定坏不坏（身份那几个接口不动：要看的是页面出错，不是登录）"""
    pg = b.new_context(viewport={'width': 1366, 'height': 768}).new_page()
    pg.add_init_script(f"sessionStorage.setItem('wm-admin-token', {json.dumps(cfg['token'])})")
    def answer(route):
        if not switch['on'] or route.request.method != 'GET' or '/api/auth' in route.request.url: return route.continue_()
        r = route.fetch()
        try: route.fulfill(response=r, body=json.dumps(spoiled(r.json())))
        except ValueError: route.fulfill(response=r)
    pg.route('**/api/**', answer)
    pg.goto(M + url)
    return pg

def shows(pg, test_id, ms=8000):
    try: pg.get_by_test_id(test_id).wait_for(timeout=ms); return True
    except Exception: return False
def recovered(pg, ms=8000):
    """错误页收掉、主区有这一页自己的字"""
    try: pg.wait_for_function("() => !document.querySelector('[data-testid=page-error]') && (document.querySelector('.wm-main')?.innerText ?? '').trim().length > 10", timeout=ms); return True
    except Exception: return False
def nav(pg, path): return pg.get_by_test_id(f'nav-{path}')

print('== 页面出错不白屏 ==')
t0 = time.time()
with sync_playwright() as p:
    b = p.chromium.launch()
    for path, name in (('/work-items', '事项'), ('/access', '谁能做什么'), ('/sops', '交付空间'), ('/cockpit', '驾驶舱')):
        fine = open_spoiled(b, path, {'on': False})
        check(f'{name}：数据正常时照常打开（对照）', recovered(fine) and fine.get_by_test_id('page-error').count() == 0)
        fine.context.close()
        pg = open_spoiled(b, path, {'on': True})
        check(f'{name}：数据坏了，主区写明这一页显示不出来，侧栏还在', shows(pg, 'page-error') and nav(pg, '/knowledge').is_visible(), pg.evaluate("document.querySelector('#root').innerText.slice(0, 80)"))
        pg.context.close()

    switch = {'on': True}
    pg = open_spoiled(b, '/work-items?x=1', switch); logs = []
    pg.on('console', lambda m: logs.append(m.text) if m.type == 'error' else None)
    shows(pg, 'page-error')
    detail = pg.get_by_test_id('page-error-detail').inner_text()
    check('写明是哪一页、什么错，能复制给管理员；地址里问号后面的不带', detail.startswith('/work-items ') and 'null' in detail and 'x=1' not in detail and pg.get_by_test_id('page-error-detail').get_by_role('button').count() == 1, detail)
    pg.evaluate('window.__same = true')
    nav(pg, '/knowledge').click()
    switch['on'] = False
    check('点侧栏换一页就恢复', recovered(pg) and pg.url.endswith('/knowledge'), pg.url)
    switch['on'] = True
    nav(pg, '/work-items').click()
    check('数据还是坏的，回来还是这句话，不是白的；控制台里记着是哪一页', shows(pg, 'page-error') and any('[/work-items] 显示出错' in x for x in logs), logs[-2:])
    pg.get_by_test_id('page-error-again').click()
    check('还坏着就再试一次：仍是这句话', shows(pg, 'page-error') and nav(pg, '/knowledge').is_visible())
    switch['on'] = False
    pg.get_by_test_id('page-error-again').click()
    check('数据好了再试一次：这一页回来了', recovered(pg) and pg.url.endswith('/work-items'), pg.url)
    switch['on'] = True
    nav(pg, '/access').click()
    shows(pg, 'page-error'); switch['on'] = False
    pg.get_by_test_id('page-error-home').click()
    check('返回全景：站内跳转，不整页重载（重载会清掉管理员口令）', recovered(pg) and pg.evaluate('location.pathname') == '/' and pg.evaluate('window.__same === true'))
    pg.context.close()

    switch = {'on': True}
    pg = open_spoiled(b, '/work-items?x=1', switch); shows(pg, 'page-error'); switch['on'] = False
    nav(pg, '/work-items').click()
    check('同一页换了筛选（地址里问号后面变了）也恢复', recovered(pg) and '?' not in pg.url, pg.url)
    pg.context.close()

    # 外壳对坏数据防得住，只能从它画头像的那一下（没登录时取「?」的第一个字）让它抛错
    pg = b.new_context(viewport={'width': 1366, 'height': 768}).new_page()
    pg.add_init_script("if (!sessionStorage.getItem('fixed')) { const from = Array.from; Array.from = function (...a) { if (a[0] === '?') throw new Error('合成的外壳错误'); return from.apply(this, a); }; }")
    pg.goto(M + '/knowledge')
    check('外壳自己出错：最外层接住，写明页面显示不出来、给刷新', shows(pg, 'page-error-reload') and '合成的外壳错误' in pg.get_by_test_id('page-error-detail').inner_text(), pg.evaluate("document.querySelector('#root').innerText.slice(0, 80)"))
    pg.evaluate("sessionStorage.setItem('fixed', '1')")
    if pg.get_by_test_id('page-error-reload').count(): pg.get_by_test_id('page-error-reload').click()
    check('刷新之后照常', recovered(pg) and nav(pg, '/knowledge').is_visible())
    b.close()
print(f'\n{ok} 通过 / {fail} 失败（{time.time() - t0:.0f} 秒）')
sys.exit(1 if fail else 0)
