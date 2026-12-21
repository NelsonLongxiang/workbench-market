"""身份服务连不上的浏览器回归；由 scripts/identity-down-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
合成员工 alpha 登录着（cookie）。页面里把 /api/attention 截下来回 502 identity_unavailable：
外壳挂整页提示、侧栏角标和全景「等你拍板」写「暂时取不到」（不是 0、不是空态），不跳登录页、登录 cookie 还在；
页面会自己退避重试；放开之后提示自己消失、页面重读；「现在重试」不等计时。
别的 502（error 不是这个代号）和 401 不进这个状态。别的接口回这个代号也会挂提示（请求层统一认）。"""
import json, sys
from os import environ as os_env
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
cfg = json.load(open(sys.argv[1])); M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
DOWN = json.dumps({'error': 'identity_unavailable'})
# 固定等待改成等条件（#954）：等不到不在等待处抛错，照常往下，由后面原来的断言带着当时的值报
def soft(fn):
    try: fn()
    except PWTimeout: pass
def until(pg, pred, timeout=10000):
    """等测试这边记下的状态（截下的请求数）满足 pred：每 20 毫秒看一次，期间照常处理截下的请求；到点就停，不抛错"""
    for _ in range(timeout // 20):
        if pred(): return
        pg.wait_for_timeout(20)
def painted(pg):
    """等页面再画两帧"""
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
def reload_after_attention(pg):
    """证明「没有」用：重新加载，等这一页 /api/attention 的应答连正文收完、总结句画出来、再画两帧——要挂提示的话这时已经挂了"""
    try:
        with pg.expect_response(lambda r: '/api/attention' in r.url) as ri: pg.reload()
        ri.value.finished()
    except PWTimeout: pass
    pg.wait_for_selector('[data-testid=home-summary]'); painted(pg); painted(pg)
probes = []
def down(route):
    probes.append(1)
    route.fulfill(status=502, content_type='application/json', body=DOWN)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['alpha_session'], 'url': M}])
    pg = ctx.new_page(); pg.set_default_timeout(10000)
    ctx.route('**/api/attention', down)
    pg.goto(M + '/')
    banner = pg.locator('[data-testid=wm-identity-down]')
    banner.wait_for(state='visible')
    pg.wait_for_selector('[data-testid=home-decide-down]')
    check('收到 502 identity_unavailable：外壳挂整页提示，说身份服务连不上、会自动重试', '身份服务暂时连不上' in banner.inner_text() and '自动重试' in banner.inner_text(), banner.inner_text())
    check('不跳登录页', pg.url.rstrip('/') == M.rstrip('/'), pg.url)
    check('不清登录态：登录 cookie 还在', any(c['name'] == 'session_id' and c['value'] == cfg['alpha_session'] for c in ctx.cookies()))
    badge = pg.locator('[data-testid=nav-pending]')
    bb = badge.bounding_box() if badge.count() else None
    side = pg.locator('[data-testid=wm-side]').bounding_box()
    check('侧栏角标是中性的「—」，悬停说暂时取不到（不是数字、也不是没有）', badge.count() == 1 and badge.get_attribute('data-state') == 'down' and badge.inner_text().strip() == '—'
          and '暂时取不到' in (badge.get_attribute('title') or '') and '暂时取不到' in (badge.get_attribute('aria-label') or ''), badge.count())
    check('角标没顶到侧栏右缘', bb is not None and bb['x'] + bb['width'] <= side['x'] + side['width'] - 8, (bb, side))
    summary = pg.locator('[data-testid=home-summary]').inner_text()
    check('全景总结句只说暂时取不到（原因由横幅说），不说「没有要你拍板的」', summary.strip() == '等你拍板的事暂时取不到。', summary)
    check('首页不再有「在走的线」（生命周期全景属主 2026-12-21 清退）：没有线路框、表和「这里会显示…」那个空态',
          pg.locator('[data-testid=home-lines-down]').count() == 0 and pg.locator('[data-testid=home-grid]').count() == 0
          and pg.locator('[data-testid=lifecycle-state]').count() == 0 and pg.get_by_text('这里会显示').count() == 0)
    check('「等你拍板」的数写「暂时取不到」，下面不是空态', pg.locator('[data-testid=home-decide-n]').inner_text().strip() == '暂时取不到'
          and '暂时取不到' in pg.locator('[data-testid=home-decide-down]').inner_text() and pg.get_by_text('眼下没有要你拍板的').count() == 0)
    if len(sys.argv) > 2: pg.screenshot(path=sys.argv[2])  # 本机看样子用，CI 不传
    n0 = len(probes)
    until(pg, lambda: len(probes) > n0, timeout=5000)  # 还是 5 秒为限，问到了就不再干等
    check(f'页面自己退避重试（5 秒里又问了 {len(probes) - n0} 次）', len(probes) > n0, (n0, len(probes)))
    # 放开：下一次重试问到正常应答，提示自己消失，页面重读
    ctx.unroute('**/api/attention', down)
    banner.wait_for(state='hidden', timeout=15000)
    pg.wait_for_function("!document.querySelector('[data-testid=home-decide-down]')")
    soft(lambda: pg.wait_for_function("() => { const s = document.querySelector('[data-testid=home-summary]'); return !!s && !s.innerText.includes('暂时取不到'); }"))
    check('连上之后提示自己消失，全景重读（不再写暂时取不到）', banner.count() == 0 and '暂时取不到' not in pg.locator('[data-testid=home-summary]').inner_text()
          and (pg.locator('[data-testid=nav-pending]').count() == 0 or pg.locator('[data-testid=nav-pending]').inner_text().strip() != '暂时取不到'))
    # 生命周期全景已清退（属主 2026-12-21）：就算部署里还挂着生命周期扩展、答得上两条线（合成夹具），首页也不去读、不画表；
    # 等你拍板取不到时，总结句只说取不到
    stages = {'types': [{'type': 'demo', 'name': '合成产品', 'panorama_row': True, 'lane': '合成', 'parent_type': None, 'flags': [],
        'stages': [{'code': f'st_demo_0{i}', 'name': n, 'order': i, 'terminal': False, 'lane': '合成'} for i, n in enumerate(['立项', '打样', '上架'], 1)]}]}
    objects = {'ok': True, 'items': [{'id': f'demo:line-{k}', 'type': 'demo', 'name': f'合成产品 {k}', 'stage': 'st_demo_02', 'since': '2026-11-01T09:00:00+08:00', 'days': 11, 'lane': '合成', 'parents': [], 'flags': []} for k in 'AB'], 'next_cursor': None}
    lc_hits = []
    def lc_ok(r):
        lc_hits.append(r.request.url)
        r.fulfill(status=200, content_type='application/json', body=json.dumps(stages if '/stages' in r.request.url else objects))
    ctx.route('**/api/lifecycle/**', lc_ok)
    ctx.route('**/api/attention', down)
    pg.reload(); banner.wait_for(state='visible'); pg.wait_for_selector('[data-testid=home-decide-down]')
    soft(lambda: pg.wait_for_selector('[data-testid=home-row]', timeout=1500))  # 给旧写法留出画表的时间，表出来了就判败
    summary = pg.locator('[data-testid=home-summary]').inner_text().strip()
    check('生命周期扩展还答得上时首页也不读它、不画「在走的线」：总结句只说「等你拍板的事暂时取不到。」',
          not lc_hits and pg.locator('[data-testid=home-row]').count() == 0 and pg.locator('[data-testid=home-grid]').count() == 0 and summary == '等你拍板的事暂时取不到。', (lc_hits[:2], summary))
    if len(sys.argv) > 3: pg.screenshot(path=sys.argv[3])
    ctx.unroute('**/api/attention', down)
    ctx.unroute('**/api/lifecycle/**', lc_ok)
    banner.get_by_role('button', name='现在重试').click()
    banner.wait_for(state='hidden', timeout=3000)
    # 「现在重试」：不等计时
    ctx.route('**/api/attention', down)
    pg.reload()
    banner.wait_for(state='visible')
    ctx.unroute('**/api/attention', down)
    banner.get_by_role('button', name='现在重试').click()
    banner.wait_for(state='hidden', timeout=3000)
    check('「现在重试」马上问一次，连上就收起提示', banner.count() == 0)
    # 别的接口回这个代号也挂提示：请求层统一认
    ctx.route('**/api/synthetic-other', lambda r: r.fulfill(status=502, content_type='application/json', body=DOWN))
    pg.evaluate("fetch('/api/synthetic-other').catch(() => null)")
    banner.wait_for(state='visible')
    check('别的同源 /api/ 接口回 502 identity_unavailable 也挂提示（不必每页各写）', banner.count() == 1)
    ctx.unroute('**/api/synthetic-other')
    banner.get_by_role('button', name='现在重试').click()
    banner.wait_for(state='hidden', timeout=3000)
    # 别的 502、401 不进这个状态
    other_hits = []
    def other(r):
        other_hits.append(1)
        r.fulfill(status=502, content_type='application/json', body=json.dumps({'error': 'upstream_failed'}))
    ctx.route('**/api/attention', other)
    reload_after_attention(pg)
    check('别的 502（error 不是这个代号）不挂提示、角标不写暂时取不到', banner.count() == 0 and pg.locator('[data-testid=home-decide-down]').count() == 0)
    # 读不到（#1588 T4 片 1，docs/attention-first-pass.md P1）：不显示成 0 或「没有」，写清读不到、给重试；角标是中性的「—」，和身份服务连不上分开标
    soft(lambda: pg.wait_for_selector('[data-testid=home-decide-failed]'))
    nb = pg.locator('[data-testid=nav-pending]')
    hs = pg.locator('[data-testid=home-summary]').inner_text()
    failed_box = ' '.join(pg.locator('[data-testid=home-decide-failed]').all_inner_texts())
    check('别的 502：全景写读不到、给重试，件数写暂时取不到，不写「没有要你拍板的」；角标是中性的「—」（data-state=failed）',
          '这会儿读不到' in failed_box and '这会儿读不到' in hs
          and pg.locator('[data-testid=home-decide-n]').inner_text().strip() == '暂时取不到' and pg.get_by_text('眼下没有要你拍板的').count() == 0
          and nb.count() == 1 and nb.get_attribute('data-state') == 'failed' and nb.inner_text().strip() == '—', (hs, failed_box, nb.count()))
    n_before = len(other_hits)
    if pg.locator('[data-testid=home-decide-retry]').count(): pg.locator('[data-testid=home-decide-retry]').click()
    until(pg, lambda: len(other_hits) > n_before, timeout=5000)
    check('读不到时点「重试」：重新去读', len(other_hits) > n_before, (n_before, len(other_hits)))
    pg.goto(M + '/attention'); soft(lambda: pg.wait_for_selector('[data-testid=attention-retry]'))
    a_sum = pg.locator('[data-testid=attention-summary]').inner_text()
    check('/attention 读不到：写读不到、给重试，不出筛选、不说「没有」', '这会儿读不到' in a_sum and pg.locator('[data-testid=attention-retry]').count() == 1 and pg.locator('[data-testid=attention-filter]').count() == 0
          and pg.get_by_text('眼下没有要你拍板的').count() == 0, a_sum)
    pg.goto(M + '/'); pg.wait_for_selector('[data-testid=home-summary]')
    ctx.unroute('**/api/attention', other)
    unauth = lambda r: r.fulfill(status=401, content_type='application/json', body=json.dumps({'error': 'work_items_auth_required'}))
    ctx.route('**/api/attention', unauth)
    reload_after_attention(pg)
    check('401 不进这个状态（照旧按没登录处理）', banner.count() == 0 and pg.locator('[data-testid=home-decide-down]').count() == 0)
    check('401：全景写请先登录，不写「没有要你拍板的」，侧栏不出角标', pg.locator('[data-testid=home-decide-signed-out]').count() == 1
          and pg.get_by_text('眼下没有要你拍板的').count() == 0 and pg.locator('[data-testid=nav-pending]').count() == 0)
    ctx.close()
    # 真服务端（#639）：合成身份来源在数据目录里有 fake-identity-down 时不回答——服务端自己回 502 identity_unavailable，不是页面里截的
    import os
    marker = os.path.join(cfg['data_dir'], 'fake-identity-down')
    open(marker, 'w').close()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['flaky_session'], 'url': M}])
    pg = ctx.new_page(); pg.set_default_timeout(20000)
    real = []
    pg.on('response', lambda r: real.append(r.status) if '/api/attention' in r.url else None)
    pg.goto(M + '/')
    banner = pg.locator('[data-testid=wm-identity-down]')
    banner.wait_for(state='visible')
    check(f'真服务端：来源不可达时回 502（{sorted(set(real))}），外壳挂提示，不跳登录页', 502 in real and pg.url.rstrip('/') == M.rstrip('/'), real)
    check('真服务端：角标是中性的「—」', pg.locator('[data-testid=nav-pending]').get_attribute('data-state') == 'down')
    os.remove(marker)
    banner.wait_for(state='hidden', timeout=30000)
    check('真服务端：来源恢复后，页面自己重试连上、提示消失（不用刷新）', banner.count() == 0)
    ctx.close(); b.close()
print(f'identity-down-browser: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
