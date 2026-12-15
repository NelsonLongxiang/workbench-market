"""#1108 U4 整包回退演练的浏览器一侧，由 scripts/shell-rollback-drill.mjs 调用，参数为配置 JSON 路径。
本脚本自己起停两棵树的服务端（同一端口、同一数据目录），一个浏览器标签页从头用到尾：
新版本 → 整包回退到旧版本（标签页里还是新代码） → 刷新拿旧版本 → 再前进到新版本。"""
import json, subprocess, sys, time, urllib.request
from playwright.sync_api import Error, sync_playwright

cfg = json.load(open(sys.argv[1]))
M, TOK = cfg['base'], cfg['token']
SESSION = ('session_id', 'fake-internal-admin-0001')  # 假登录提供方的固定会话
CARD_NAME = '回退演练合成卡'
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

log = open(cfg['log'], 'ab')
running = None
def stop():
    global running
    if running:
        running.terminate()
        try: running.wait(timeout=15)
        except subprocess.TimeoutExpired: running.kill(); running.wait()
        running = None
def start(which):
    global running
    stop()
    s = cfg['servers'][which]
    running = subprocess.Popen(s['argv'], cwd=s['cwd'], env=s['env'], stdout=log, stderr=log)
    end = time.time() + 60
    while time.time() < end:
        if running.poll() is not None: break
        try:
            with urllib.request.urlopen(M + '/api/health', timeout=2) as r:
                if r.status == 200: return
        except Exception: time.sleep(0.25)
    raise RuntimeError('%s 版本的服务端没起来：%s' % (which, open(cfg['log'], 'rb').read()[-1500:].decode('utf8', 'replace')))

def call(path, body=None, headers=None):
    h = {'content-type': 'application/json', 'sec-fetch-site': 'same-origin', **(headers or {})}
    req = urllib.request.Request(M + path, data=json.dumps(body).encode() if body is not None else None, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=10) as r: return r.status, r.headers.get('content-type', ''), r.read()
    except urllib.error.HTTPError as e: return e.code, e.headers.get('content-type', ''), e.read()

def settle(pg):
    pg.wait_for_load_state('networkidle')
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    pg.wait_for_timeout(300)
def entry_script(pg):
    return pg.evaluate("() => new URL(document.querySelector('script[type=module][src]').src).pathname")
def shell_status(pg):
    pg.wait_for_function("() => !!document.documentElement.dataset.wmShell", timeout=20000)
    return pg.evaluate("() => document.documentElement.dataset.wmShell")
def viewer(pg):
    return pg.evaluate("async () => { const r = await fetch('/api/auth/me'); return [r.status, await r.text()] }")

def walk(pg, card, errors, assets, label):
    """代表性页面逐个整页打开（深链），每页看落点、侧栏、脚本错误和静态资产状态。"""
    for path, side, expect in (('/', 1, None), ('/team', 1, None), ('/market', 1, CARD_NAME), ('/settings', 1, '系统'), ('/use/' + card, 0, None), ('/synthetic-unknown', 1, None)):
        del errors[:]; del assets[:]
        pg.goto(M + path); settle(pg)
        landed = pg.evaluate('() => location.pathname')
        want = '/' if path == '/synthetic-unknown' else path
        text_ok = expect is None or expect in pg.locator('body').inner_text()
        check(f'{label} 深链 {path.replace(card, "<卡>")}：落点、布局、内容对，资产都取到（200 或缓存校验 304），无脚本错误',
              landed == want and pg.locator('[data-testid=wm-side]').count() == side and text_ok and assets and all(s in (200, 304) for _, s in assets) and not errors,
              {'landed': landed, 'side': pg.locator('[data-testid=wm-side]').count(), 'text': text_ok, 'assets': [a for a in assets if a[1] not in (200, 304)][:3], 'errors': errors[:2]})

try:
    start('new')
    status, _, body = call('/api/workbenches', {'name': CARD_NAME, 'url': 'http://127.0.0.1:9/', 'type': 'web', 'description': '用途·回滚演练卡'}, {'x-admin-token': TOK})
    if status >= 300: raise RuntimeError('种卡片失败 %s %s' % (status, body[:200]))
    card = str(json.loads(body)['id'])

    with sync_playwright() as p:
        try:
            b = p.chromium.launch()
        except Error as error:
            # Playwright includes the Chromium process exit signal in launch errors.
            if 'signal=SIGSEGV>' not in str(error):
                raise
            print('Chromium launch exited with SIGSEGV. Retrying once.', file=sys.stderr, flush=True)
            b = p.chromium.launch()
        ctx = b.new_context(viewport={'width': 1280, 'height': 800})
        ctx.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(TOK))
        ctx.add_cookies([{'name': SESSION[0], 'value': SESSION[1], 'url': M}])
        pg = ctx.new_page(); pg.set_default_timeout(20000)
        errors, assets = [], []
        pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
        pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        pg.on('response', lambda r: assets.append((r.url.replace(M, ''), r.status)) if '/assets/' in r.url else None)

        # 1. 本次版本
        pg.goto(M + '/team'); settle(pg)
        new_entry = entry_script(pg)
        check('本次版本：外壳自检通过', shell_status(pg) == 'active', errors[:2])
        me_new = viewer(pg)
        walk(pg, card, errors, assets, '本次版本')
        pg.goto(M + '/team'); settle(pg)

        # 2. 整包回退；标签页不刷新，里面还是本次版本的代码
        start('old')
        old_index = call('/index.html')[2].decode('utf8', 'replace')
        check('两组前端产物确实不同（相同的话这次演练量不出任何东西）', new_entry not in old_index, new_entry)
        status, ctype, _ = call(new_entry)
        check('回退后要本次版本的块：404，不是回成 200 的首页 HTML', status == 404 and 'text/html' not in ctype, (status, ctype))
        del errors[:]
        pg.evaluate("() => { history.pushState({}, '', '/market'); dispatchEvent(new PopStateEvent('popstate')); }"); settle(pg)
        check('没刷新的旧标签页站内跳页照常出内容', pg.locator('[data-testid=wm-side]').count() == 1 and CARD_NAME in pg.locator('body').inner_text(), errors[:2])

        # 3. 刷新拿到回退后的版本
        del errors[:]; del assets[:]
        pg.reload(); settle(pg)
        old_entry = entry_script(pg)
        check('刷新后换成回退版本的入口脚本，停在原地址', old_entry != new_entry and pg.evaluate('() => location.pathname') == '/market', (old_entry, new_entry))
        check('身份不变：同一会话在两个版本上认出同一个人', viewer(pg) == me_new and me_new[0] == 200, (me_new[0], viewer(pg)[0]))
        walk(pg, card, errors, assets, '回退版本')

        # 4. 再前进
        start('new')
        del errors[:]
        pg.goto(M + '/team'); settle(pg)
        check('再前进：回到本次版本的入口脚本、自检通过、无脚本错误，数据还在',
              entry_script(pg) == new_entry and shell_status(pg) == 'active' and not errors and CARD_NAME in call('/api/workbenches', headers={'x-admin-token': TOK})[2].decode('utf8'),
              errors[:2])
        b.close()
finally:
    stop(); log.close()

print(f'\nshell-rollback-drill: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
