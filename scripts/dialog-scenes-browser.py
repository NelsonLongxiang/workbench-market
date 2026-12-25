"""弹窗逐个打开（浏览器一侧，由 scripts/dialog-scenes-browser.mjs 起好合成实例后调用，参数是配置 JSON 的路径）。

一个场景 = scripts/dialog-scenes/<名>.json 写怎么打开（地址、先点什么、再点什么、打开了该看见什么），
要替身或者要接着点的，再加一个同名 .py：
  setup(env)         打开页面之前，放替身接口
  before_click(env)  点开弹窗之前
  verify(env)        开着弹窗接着点：取消不发请求、确认只发一次……断言不过就红；返回一句话写在这一条后面
  SECRET = True      出错只报哪一行、什么错，不印原文

每个场景都查：弹窗真的打开了；「你是谁」晚一步才读到，点开的弹窗还在；页面脚本没报错；整页不比屏幕宽；1366×768 和 125% 缩放（1093×614）下，
弹窗里点得到的都不小于 32 见方、主按钮至多一个、「关掉」和主按钮不用往下翻就看得见（属主 2026-12-24 的 OA 产品设计规范），浅色深色里的字都看得清。
同一个实例上开几个浏览器分着跑，谁闲谁拿下一个。DIALOG_SCENES=<名,名> 只跑几个；DIALOG_SHOTS=<目录> 顺便存图给人看。"""
import importlib.util, json, os, queue, sys, threading, time, traceback
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SCENES = os.path.join(HERE, 'dialog-scenes')
sys.path.insert(0, SCENES)  # 情节文件里 from _helpers import …
from theme_look import pale as pale_in_both
CFG = json.load(open(sys.argv[1], encoding='utf-8'))
BASE = CFG['base']
ONLY = [s for s in os.environ.get('DIALOG_SCENES', '').split(',') if s]
SHOTS = os.environ.get('DIALOG_SHOTS', '')
WORKERS = int(os.environ.get('DIALOG_SCENES_N') or '3')
SIZES = ((1366, 768), (1093, 614))
TARGETS = open(os.path.join(HERE, 'lib', 'mouse-targets.js'), encoding='utf-8').read()
SETTLED = "() => !document.querySelector('.ant-spin-spinning, .ant-skeleton-active, [data-testid=use-entry-loading]')"
# 弹出来的动画走完了没有（一直转的加载图标不算）。antd 先给这一层挂上 …-appear 这类名字，透明地停一会儿才开始动，那一段没有动画在跑，所以两样都看。
# 只认这几层自己：按钮上的水波纹、收成 0 宽的加载图标偶尔会一直留着这种名字
STILL = """() => ![...document.querySelectorAll('.ant-modal, .ant-modal-mask, .ant-drawer-content-wrapper, .ant-drawer-mask, .ant-popover, .ant-dropdown, .ant-select-dropdown')].some((e) => /-(appear|enter|leave)( |$)/.test(e.className))
  && document.getAnimations().every((a) => a.playState === 'finished' || a.playState === 'idle' || a.effect.getComputedTiming().iterations === Infinity)"""
# 最上面那一层（叠着两层时底下的点不到，不算）。主按钮有几个；主按钮、右上角的叉、写着取消或关闭的按钮，是不是都在屏幕里；
# 有没有字或控件贴着弹窗的边、出了边（自己能横着滚的那一块里不算）
SHAPE = """() => {
  const shown = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && e.getBoundingClientRect().width > 0;
  const inside = (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 1 && r.right <= innerWidth + 1; };
  const box = [...document.querySelectorAll('.ant-modal, .ant-drawer-content-wrapper, .ant-popover')].filter(shown).pop();
  for (const e of document.querySelectorAll('[data-top-layer]')) e.removeAttribute('data-top-layer');
  if (!box) return null;
  box.setAttribute('data-top-layer', '');
  if (box.matches('.ant-popover')) return { main: [], mainOut: [], close: true, cancel: true, edge: [] };
  const main = [...box.querySelectorAll('.ant-btn-primary')].filter(shown);
  const words = (e) => e.textContent.replace(/\\s/g, '');
  const frame = (box.querySelector('.ant-modal-content') || box).getBoundingClientRect();
  const slides = (e) => { for (let x = e.parentElement; x && x !== box; x = x.parentElement) if (x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX !== 'visible') return true; return false; };
  const lines = (e) => [...e.childNodes].filter((n) => n.nodeType === 3 && n.data.trim()).flatMap((n) => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()]; });
  const edge = [...box.querySelectorAll('*')].filter((e) => shown(e) && !slides(e)).filter((e) =>
    [...lines(e), ...(/^(button|input|textarea|svg)$/i.test(e.tagName) ? [e.getBoundingClientRect()] : [])].some((r) => r.width > 1 && (r.left < frame.left + 8 || r.right > frame.right - 8)));
  return {
    main: main.map(words), mainOut: main.filter((e) => !inside(e)).map(words),
    close: [...box.querySelectorAll('.ant-modal-close, .ant-drawer-close')].some((e) => shown(e) && inside(e)),
    cancel: box.matches('.ant-drawer-content-wrapper') || [...box.querySelectorAll('button')].some((e) => shown(e) && inside(e) && /^(取消|关闭|算了|再想想|返回|知道了|好)$/.test(words(e))),
    edge: edge.slice(0, 3).map((e) => (words(e) || e.tagName).slice(0, 16)),
  };
}"""


def load(scene_id):
    path = os.path.join(SCENES, scene_id + '.py')
    if not os.path.exists(path):
        return None
    spec = importlib.util.spec_from_file_location('dialog_scene_' + scene_id.replace('-', '_'), path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def scenes():
    out = []
    for f in sorted(os.listdir(SCENES)):
        if f.endswith('.json') and (not ONLY or f[:-5] in ONLY):
            out.append((f[:-5], json.load(open(os.path.join(SCENES, f), encoding='utf-8'))))
    return out


def context(browser, scene):
    c = browser.new_context(viewport={'width': SIZES[0][0], 'height': SIZES[0][1]}, locale='zh-CN', timezone_id='Asia/Shanghai', reduced_motion='reduce')
    if scene.get('admin') is not False:
        c.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(CFG['admin_token']))
    if scene.get('person'):
        name, value = CFG['person_cookie'].split('=', 1)
        c.add_cookies([{'name': name, 'value': value, 'url': BASE}])
    c.route('**/*', lambda route: route.continue_() if route.request.url.startswith(BASE + '/') else route.abort())
    return c


def look(pg, scene_id, wrong):
    """开着弹窗，按两档屏幕看一遍样子。"""
    for w, h in SIZES:
        pg.set_viewport_size({'width': w, 'height': h})
        pg.wait_for_timeout(100)
        pg.wait_for_function(STILL)
        wide = pg.evaluate('() => document.documentElement.scrollWidth')
        if wide > w:
            wrong.append(f'{w} 宽：整页比屏幕宽（{wide}）')
        shape = pg.evaluate(SHAPE)
        if not shape:
            wrong.append(f'{w} 宽：没有弹窗、抽屉或气泡开着')
        else:
            if len(shape['main']) > 1: wrong.append(f"{w} 宽：主按钮不止一个 {shape['main']}")
            if shape['mainOut']: wrong.append(f"{w} 宽：主按钮要往下翻才看得见 {shape['mainOut']}")
            if not shape['close']: wrong.append(f'{w} 宽：右上角没有看得见的叉')
            if not shape['cancel']: wrong.append(f'{w} 宽：没有看得见的「取消」或「关闭」按钮')
            if shape['edge']: wrong.append(f"{w} 宽：贴着弹窗的边 {shape['edge']}")
        if SHOTS:
            pg.screenshot(path=os.path.join(SHOTS, f'{scene_id}-{w}.png'))
        small = pg.evaluate(TARGETS, '[data-top-layer]') if shape else []
        if small:
            wrong.append(f'{w} 宽：小于 32 见方 {small[:4]}')
        pale = pale_in_both(pg, '[data-top-layer]', SHOTS and os.path.join(SHOTS, f'{scene_id}-{w}-dark.png')) if shape else []
        if pale:
            wrong.append(f'{w} 宽：看不清的字 {pale[:4]}')
    pg.set_viewport_size({'width': SIZES[0][0], 'height': SIZES[0][1]})


def run(browser, scene_id, scene):
    module, said, wrong, errors, held, opened = None, None, [], [], [], []
    c = context(browser, scene)
    pg = c.new_page()
    pg.set_default_timeout(8000)
    pg.on('pageerror', lambda e: errors.append(str(e)[:200]))
    env = {'pg': pg, 'cfg': CFG, 'base': BASE, 'scene': scene, 'state': {}, 'canaries': []}
    hook = lambda name: getattr(module, name)(env) if module and hasattr(module, name) else None
    try:
        module = load(scene_id)
        hook('setup')
        # 「你是谁」常常比页面晚一步读到：先压着，弹窗开了再放行，页面照新身份把该读的重读一遍
        pg.route(BASE + '/api/admin/whoami', lambda route: route.fallback() if opened else held.append(route))
        if scene.get('seed_mcp_session'):
            r = c.request.post(BASE + '/api/mcp/sessions', headers={'x-admin-token': CFG['admin_token'], 'sec-fetch-site': 'same-origin'}, data={'name': scene['seed_mcp_session']})
            assert r.ok, f'建合成会话 HTTP {r.status}'
        url = scene['url'].replace('{card}', CFG['card']).replace('{cockpit}', CFG['cockpit']).replace('{bench}', CFG['bench'])
        pg.goto(BASE + url, wait_until='load')
        pg.wait_for_function(SETTLED)
        if scene.get('pre_click'):
            pg.locator(scene['pre_click']).first.click()
        hook('before_click')
        if scene.get('click'):
            pg.locator(scene['click']).first.click()
        target = pg.locator(scene['expect']).first
        target.wait_for()
        opened.append(True)
        for route in held: route.fallback()
        if held:
            pg.wait_for_load_state('networkidle')
        assert target.is_visible(), '身份晚一步读到，点开的弹窗就没了'
        look(pg, scene_id, wrong)
        said = hook('verify')
    except BaseException as e:
        at = [f for f in traceback.extract_tb(e.__traceback__) if 'site-packages' not in f.filename][-1]
        words = [x.strip(' -') for x in str(e).split('\n') if x.strip()] or [type(e).__name__]
        text = type(e).__name__ if getattr(module, 'SECRET', False) else ' … '.join(dict.fromkeys([words[0], words[-1]]))[:400]
        wrong.append(f'{os.path.basename(at.filename)}:{at.lineno} {text}')
        if SHOTS:
            try: pg.screenshot(path=os.path.join(SHOTS, f'{scene_id}-fail.png'))
            except Exception: pass
    wrong += ['页面脚本报错：' + ('（不印原文）' if getattr(module, 'SECRET', False) else e) for e in errors[:2]]
    c.close()
    return said, wrong, env['canaries']


def worker(todo, done):
    with sync_playwright() as p:
        browser = p.chromium.launch()
        while True:
            try: scene_id, scene = todo.get_nowait()
            except queue.Empty: break
            t0 = time.time()
            said, wrong, canaries = run(browser, scene_id, scene)
            done.append((scene_id, wrong, canaries))
            print(f"  {'✗' if wrong else '✓'} {scene_id} {time.time() - t0:.1f}s {'；'.join(wrong) if wrong else said or ''}", flush=True)
        browser.close()


if SHOTS:
    os.makedirs(SHOTS, exist_ok=True)
todo, done = queue.Queue(), []
listed = scenes()
for item in listed:
    todo.put(item)
threads = [threading.Thread(target=worker, args=(todo, done)) for _ in range(min(WORKERS, len(listed)))]
for t in threads: t.start()
for t in threads: t.join()
json.dump([v for _, _, canaries in done for v in canaries], open(CFG['canaries_file'], 'w', encoding='utf-8'))
bad = sorted(i for i, wrong, _ in done if wrong)
print(f'dialog-scenes-browser: {len(done) - len(bad)} 过 / {len(bad) + len(listed) - len(done)} 败')
sys.exit(1 if bad or len(done) != len(listed) or not listed else 0)
