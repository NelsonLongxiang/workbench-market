"""#1108 U2 验收矩阵「生命周期」行：外壳监听卸载（设计 docs/cordis-client-shell-step1.md §5「无重复监听/轮询……释放后无孤儿」）。
由 scripts/shell-lifecycle-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
片 C 起外壳按路由选布局：进 /use/<卡> 时带侧栏的 Shell 卸掉，回来再装上。Shell 在挂载期间监听 wm-attention-changed（收到就重读角标）。
不数网络请求：getAttention 走 shared 缓存，只有 attentionChanged() 先清缓存再广播；几份监听同时触发也共用一次读，数请求看不出叠了监听。
所以在页面脚本之前给 window 的 add/removeEventListener 套一层，只记这个事件当前还挂着几份监听（同一函数重复 add 按浏览器语义只算一份）。
断言：/team 挂着恰好 1 份；来回切 3 次后仍 1 份（卸掉的 Shell 都摘干净了）；停在 /use/<卡> 时 0 份（Shell 卸掉后不留孤儿监听）。"""
import json, sys
from playwright.sync_api import sync_playwright

cfg = json.load(open(sys.argv[1]))
M, CARD, TOK = cfg['base'], cfg['card'], cfg['token']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

SIDE = '[data-testid=wm-side]'
EVENT = 'wm-attention-changed'
COUNT_JS = """(() => {
  const live = new Set(); const add = window.addEventListener, rm = window.removeEventListener;
  window.addEventListener = function (t, f, o) { if (t === 'wm-attention-changed' && f) live.add(f); return add.call(this, t, f, o); };
  window.removeEventListener = function (t, f, o) { if (t === 'wm-attention-changed') live.delete(f); return rm.call(this, t, f, o); };
  Object.defineProperty(window, '__attnListeners', { get: () => live.size });
})();"""
def settle(pg):
    pg.wait_for_load_state('networkidle')
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    pg.wait_for_timeout(400)
def spa_go(pg, to):
    pg.evaluate("(to) => { history.pushState({}, '', to); dispatchEvent(new PopStateEvent('popstate')); }", to); settle(pg)
def listeners(pg): return pg.evaluate("() => window.__attnListeners")

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1280, 'height': 800})
    ctx.add_init_script(COUNT_JS)
    ctx.add_init_script('try { sessionStorage.setItem("wm-admin-token", %s) } catch (e) {}' % json.dumps(TOK))
    pg = ctx.new_page(); pg.set_default_timeout(10000)
    errors = []
    pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)

    pg.goto(M + '/team'); settle(pg)
    check('前提：/team 带侧栏', pg.locator(SIDE).count() == 1, pg.url)
    n = listeners(pg)
    check('/team：wm-attention-changed 恰好挂着 1 份监听（外壳的角标）', n == 1, n)

    for _ in range(3):
        spa_go(pg, '/use/' + CARD); spa_go(pg, '/team')
    check('前提：来回切 3 次后回到 /team，侧栏在', pg.locator(SIDE).count() == 1, pg.url)
    n = listeners(pg)
    check('带侧栏 ↔ /use/<卡> 来回切 3 次后：仍恰好 1 份监听（卸掉的 Shell 都摘了，不叠）', n == 1, n)

    spa_go(pg, '/use/' + CARD)
    check('前提：/use/<卡> 无侧栏（Shell 已卸）', pg.locator(SIDE).count() == 0, pg.url)
    n = listeners(pg)
    check('停在 /use/<卡>：0 份监听（Shell 卸掉后不留孤儿）', n == 0, n)

    check('#1108 全程无页面脚本异常或 console.error', not errors, errors[:3])
    b.close()

print(f'shell-lifecycle-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)