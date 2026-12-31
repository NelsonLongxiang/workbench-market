# -*- coding: utf-8 -*-
"""每页最常办的那件事，只用鼠标要点几下；由 scripts/core-tasks-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
属主 2026-12-24 的 OA 产品设计规范，验收十问里能数出来的几条，每件都真的办成（到接口里再读一遍）：
  · 1、5 只用鼠标走完，一个字都不用打：页面自己记下真的按过的键；
  · 4 从全景出发，最多点 5 下；3 每一下按人的平均速度估，写出大约几秒；
  · 6 要点的东西一直看得见：不用悬停、右键、双击；要往下滚才看得见的，记成一次滚动；
  · 8 从全景往里最多两级；
  · 每点一下之前、办完以后，眼前的字和图标都看得清（scripts/lib/text-contrast.js），弹窗、菜单、提示都在内；窄的那一档用深色走。
环境变量 WM_SHOT=<目录>：每点一下之前拍一张，拿来看人在那一步看见什么。"""
import json, os, re, sys, time, traceback
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright
from theme_look import PALE

SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()

cfg = json.load(open(sys.argv[1]))
M, (W, H), SHOT = cfg['base'], cfg.get('size', [1366, 768]), os.environ.get('WM_SHOT')
MOST = 5
# 人点一下大约多久：想一下 1.35、移过去 1.1、按一下 0.2 秒（Card、Moran、Newell 1983 的按键级估算）；滚一次算同样多
ONE = 2.65
# 淡入淡出的走完了没有（一直转的加载图标不算）：走到一半量，字是淡的
CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)"
# 走完了的那一刻接着就量，不分两次问：中间正好冒出一条提示，量到的是它刚开始淡入的字
def poor(pg): return pg.wait_for_function(f'(root) => ({CALM})() && ({PALE})(root)', arg='body').json_value()
HANDS = "for (const [on, what] of [['pointerdown', 'tap'], ['keydown', 'key']]) addEventListener(on, (e) => { if (e.isTrusted) window.wmHand(what); }, true);"
IN_SIGHT = """(e) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  return x >= 0 && y >= 0 && x < innerWidth && y < innerHeight && e.contains(document.elementFromPoint(x, y)); }"""

class Walk:
    """一件事：从全景出发，点到办成为止"""
    def __init__(self, ctx, name):
        self.ctx, self.name, self.hands, self.scrolled, self.paths, self.steps, self.pale = ctx, name, [], 0, [], [], {}
        pg = ctx.new_page()
        pg.expose_function('wmHand', lambda what: self.hands.append(what))
        pg.add_init_script(HANDS)
        self.watch(pg)
        pg.goto(M + '/'); pg.get_by_test_id('home-summary').wait_for()
        pg.wait_for_function("() => !document.querySelector('.ant-skeleton')")
        assert pg.evaluate("document.documentElement.dataset.theme") == ('dark' if H < 700 else None), '深浅没跟着设的走'
        self.paths, self.t0 = ['/'], time.monotonic()
    def watch(self, pg):
        self.pg = pg
        pg.set_default_timeout(8000)
        pg.on('framenavigated', lambda f: f == pg.main_frame and self.paths.append(urlparse(f.url).path))
    def follow(self, tab):
        """点出来一个新标签页：人跟过去，接着数"""
        tab.wait_for_load_state()
        tab.expose_function('wmHand', lambda what: self.hands.append(what))
        tab.evaluate(HANDS)
        self.watch(tab); self.paths.append(urlparse(tab.url).path)
    def read(self):
        self.pale.update({x[4] + x[0]: x[:4] for x in poor(self.pg)})
    def tap(self, target, what):
        target = target.first
        target.wait_for(state='visible')
        self.pg.wait_for_timeout(250)
        self.read()
        if SHOT: self.pg.screenshot(path=f'{SHOT}/{self.name}-{len(self.steps) + 1}.png')
        if not target.evaluate(IN_SIGHT): self.scrolled += 1; self.steps.append('滚')
        target.click(); self.steps.append(what)
    def nav(self, path, name): self.tap(self.pg.get_by_test_id(f'nav-{path}'), name)
    def admin(self, name):
        self.tap(self.pg.get_by_test_id('nav-admin'), '设置 / 管理')
        self.tap(self.pg.locator('.ant-dropdown:visible, .ant-popover:visible').get_by_text(name, exact=True), name)
    def bench(self): self.tap(self.pg.get_by_test_id('home-recent-item').filter(has_text='合成巡检台'), '接着用：合成巡检台')
    def pages(self): return [p for i, p in enumerate(self.paths) if i == 0 or p != self.paths[i - 1]][1:]

def until(pg, test, ms=8000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

def selftest(b):
    """量法自检：该报的报、不该报的不报"""
    pg, bad = b.new_page(), 0
    for name, html, want in [
        ('黑字白底不报', '<p>字</p>', []),
        ('45% 的黑写字要报', '<p style="color:rgba(0,0,0,.45)">字</p>', [3.36]),
        ('整块调淡了要报', '<div style="opacity:.4"><p>字</p></div>', [2.85]),
        ('半透明的底照叠出来的颜色算', '<div style="background:rgba(0,0,0,.3)"><p style="color:#fff">字</p></div>', [2.12]),
        ('大字按 3:1', '<p style="color:rgba(0,0,0,.45);font-size:24px">字</p>', []),
        ('输入框里没填时的提示也量', '<style>::placeholder{color:#94a3b8;opacity:1}</style><input placeholder="在表里找">', [2.56]),
        ('只有图标的按钮按 3:1', '<button style="color:#94a3b8;background:#fff"><svg width="16" height="16"><rect width="16" height="16"/></svg></button>', [2.56]),
        ('开关关着时的底色按 3:1', '<button role="switch" style="background:#94a3b8;width:28px;height:16px;border:0"></button>', [2.56]),
        ('停用的、看不见的不量', '<button disabled style="color:#ccc">字</button><p style="color:#eee;visibility:hidden">字</p>', []),
        ('底是图片的不量', '<div style="background:linear-gradient(#000,#fff)"><p style="color:#777">字</p></div>', []),
    ]:
        pg.set_content(f'<!doctype html><body style="color:#000;background:#fff">{html}</body>')
        got = [x[1] for x in pg.evaluate(PALE, 'body')]
        bad += got != want
        if got != want: print('  ✗ 量法自检：', name, '该是', want, '量出', got)
    # 点得中的范围：滚到正中恰好被贴着下沿的条盖住的，人会再滚一截；哪儿都点不中的照样报
    KEY, SPACE = '<button style="width:60px;height:32px;padding:0">点我</button>', '<div style="height:300px"></div>'
    for name, html, want in [
        ('够大的不报', KEY, []),
        ('矮了 8 像素要报', KEY.replace('32px', '24px'), [['点我', 60, 24]]),
        ('滚到正中被下沿的条盖住、再滚一截就点得中的不报', f'{SPACE}{KEY}{SPACE}<div style="position:sticky;bottom:0;height:120px;background:#fff"></div>', []),
        ('怎么滚都被盖着的要报', f'{SPACE}<div style="position:relative">{KEY}<div style="position:absolute;inset:0"></div></div>{SPACE}', [['点我', 0, 0]]),
    ]:
        pg.set_content(f'<!doctype html><body style="margin:0"><div style="height:200px;overflow-y:auto">{html}</div></body>')
        got = [x[:3] for x in pg.evaluate(SMALL, 'body')]
        bad += got != want
        if got != want: print('  ✗ 量法自检：', name, '该是', want, '量出', got)
    pg.close()
    return bad

def main(p):
    b = p.chromium.launch()
    wrong = selftest(b)
    ctx = b.new_context(viewport={'width': W, 'height': H}, locale='zh-CN', timezone_id='Asia/Shanghai')
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['owner'], 'url': M}])
    if H < 700: ctx.add_init_script("localStorage.setItem('wm.theme', 'dark')")
    get = lambda path: ctx.request.get(M + path).json()
    item = lambda key: get(f"/api/work-items/{cfg['items'][key]}")
    state = lambda key: item(key)['item']['state']
    button = lambda scope, name: scope.get_by_role('button', name=re.compile('^' + r'\s*'.join(name) + '$'))
    card = lambda w, title: w.pg.get_by_test_id('decision-card').filter(has_text=title)
    dialog = lambda w: w.pg.locator('[role=dialog]:visible').last
    drop = lambda w: w.pg.locator('.ant-select-dropdown:visible:not(.ant-slide-up-leave)').last

    def grant(w):
        w.tap(button(card(w, 'AI 会话「inspect-bot」'), '批准'), '批准')
        return lambda: len(get('/api/attention')['items']) == 3
    def release(w):
        w.tap(button(card(w, '换三号泵的轴承'), '派出去'), '派出去')
        return lambda: state('release') != 'held'
    def accept(w):
        w.tap(button(card(w, '夜班交接表改版'), '验收通过'), '验收通过')
        return lambda: state('accept') == 'done'
    def redo(w):
        w.tap(button(card(w, '巡检路线图重画'), '打回重做'), '打回重做')
        w.tap(w.pg.get_by_text('数字不对，再核一遍'), '原因')
        w.tap(w.pg.get_by_test_id('decision-confirm'), '确定')
        return lambda: state('redo') != 'ready'
    def due(w):
        w.nav('/work-items', '事项')
        w.tap(w.pg.get_by_test_id('work-item-row').filter(has_text='核对九月的备件'), '那一件')
        w.tap(w.pg.get_by_test_id('work-item-due-edit'), '改期限')
        w.tap(button(w.pg.get_by_test_id('work-item-due-editor'), '明天'), '明天')
        return lambda: item('due')['due'] == cfg['tomorrow']
    def say(w):
        w.nav('/sessions', '会话')
        w.tap(w.pg.get_by_text('按你推荐的做', exact=True), '按你推荐的做')
        w.tap(w.pg.locator('[data-composer-card] [aria-label*=发送]:visible'), '发出')
        return lambda: w.pg.locator('[data-chat-flow-kind=user]').last.inner_text().find('按你推荐的做') >= 0
    def open_bench(w):
        w.nav('/market', '工作台市场')
        w.tap(w.pg.get_by_test_id('mkt-card').filter(has_text='设备巡检').get_by_text('打开'), '打开')
        return lambda: w.pg.locator('tr[data-row-key]').count() > 0
    def only(w):
        w.bench()
        w.tap(w.pg.locator('.ant-select-selector'), '设备')
        w.tap(drop(w).locator('.ant-select-item-option').filter(has_text='三号泵'), '三号泵')
        return lambda: w.pg.locator('tr[data-row-key]').count() == 6
    def today(w):
        w.bench()
        w.tap(w.pg.locator('.ant-picker'), '巡检日')
        w.tap(w.pg.locator('.ant-picker-dropdown:visible .ant-picker-presets li').filter(has_text='今天'), '今天')
        return lambda: w.pg.locator('tr[data-row-key]').count() == 8
    def cell(w):
        w.bench()
        w.tap(w.pg.locator('tr[data-row-key] td[data-col="state"]').nth(1), '那一格')
        w.tap(drop(w).locator('.ant-select-item-option').filter(has_text='停机'), '停机')
        return lambda: '停机' in w.pg.locator('tr[data-row-key] td[data-col="state"]').nth(1).inner_text() and w.pg.locator('.wm-bb-cell-saving').count() == 0
    def cockpit(w):
        w.tap(w.pg.locator('.wm-nav-sub').filter(has_text='维修早会'), '维修早会')
        return lambda: w.pg.get_by_text('按这个驾驶舱筛').count() > 0 or w.pg.locator('.wm-page').get_by_text('维修早会').count() > 0
    def lesson(w):
        w.nav('/knowledge', '经验库')
        w.tap(w.pg.get_by_test_id('kn-item').filter(has_text='振动连涨三天就先停'), '那一条')
        return lambda: '先看，再动手' in w.pg.get_by_test_id('kn-panel').inner_text()
    def revoke(w):
        w.nav('/access', '谁能做什么')
        w.tap(w.pg.locator('tr.ant-table-row').filter(has_text='Synthetic beta').locator('.ant-table-row-expand-icon'), '展开')
        w.tap(w.pg.get_by_test_id('acc-revoke'), '收回')
        w.tap(dialog(w).get_by_text('不再需要了'), '理由')
        w.tap(button(dialog(w), '确认收回'), '确认收回')
        return lambda: '暂无生效权限' in w.pg.locator('tr.ant-table-row').filter(has_text='Synthetic beta').inner_text()
    def lead(w):
        w.nav('/areas', '领域')
        w.tap(w.pg.get_by_test_id('area-lead-open'), '指定负责人')
        w.tap(w.pg.get_by_test_id('area-lead-pick').locator('.wm-pick').filter(has_text='alpha'), '那个人')
        w.tap(w.pg.get_by_test_id('area-lead-save'), '指定并放行')
        return lambda: 'alpha' in w.pg.get_by_test_id('area-leads').first.inner_text()
    def read_process(w):
        before = get('/api/sop/runs?slug=pump-check')
        w.nav('/market', '工作台市场')
        w.tap(w.pg.get_by_test_id('mkt-tab-流程'), '流程')
        target = w.pg.get_by_test_id('flow-directory').get_by_test_id('mkt-card').filter(has_text='水泵点检')
        target.wait_for()
        assert not w.pg.locator('a[href^="/sop/"]').count()
        w.tap(target, '看步骤')
        return lambda: (w.pg.get_by_text('看一遍外观', exact=True).is_visible()
                        and w.pg.get_by_text('听有没有异响', exact=True).is_visible()
                        and not w.pg.locator('a[href^="/sop/"]').count()
                        and get('/api/sop/runs?slug=pump-check') == before)
    def run(w):
        w.tap(w.pg.locator(f'a.wm-decision-more[href="/sops/pump-check/runs/{run_id}"]'), '水泵点检的执行记录')
        with ctx.expect_page() as tab: w.tap(w.pg.locator(f'a[href="/sop/pump-check/?run={run_id}"]'), '继续执行')
        w.follow(tab.value)
        w.tap(w.pg.get_by_text('完成执行', exact=True), '完成执行')
        return lambda: [(r['id'], r['status']) for r in get('/api/sop/runs?slug=pump-check')] == [(run_id, 'finished')]
    def tools(w):
        w.admin('MCP 网关')
        w.tap(w.pg.locator('[data-testid=mcp-grants-edit][data-name=stock-bot]'), '改授权')
        w.tap(w.pg.get_by_test_id('grant-card-read'), '工作台：只看')
        w.tap(w.pg.get_by_test_id('grant-save'), '保存')
        return lambda: sorted(next(s for s in get('/api/mcp/sessions') if s['name'] == 'stock-bot')['grants']) == ['use_url', 'workbench_list', 'workbench_summary', 'workbench_vars_get']
    def failed(w):
        w.admin('MCP 网关')
        w.tap(w.pg.get_by_role('tab', name='调用记录'), '调用记录')
        return lambda: w.pg.get_by_test_id('mcp-call-log').is_visible()
    def token(w):
        w.admin('设置')
        w.tap(w.pg.get_by_test_id('pt-new'), '签发令牌')
        w.tap(w.pg.get_by_test_id('pt-draft-benches').locator('.wm-pick').filter(has_text='合成巡检台'), '合成巡检台')
        w.tap(w.pg.get_by_test_id('pt-issue'), '签发')
        return lambda: w.pg.get_by_test_id('pt-fresh-token').count() == 1
    def clear(w):
        w.bench()
        w.tap(w.pg.locator('.wm-use-bar').get_by_text('管理', exact=True), '管理')
        w.tap(w.pg.get_by_test_id('bench-page-datasets'), '数据集管理')
        w.tap(w.pg.locator('[data-testid=dataset-drop][data-name=trial]'), '删除…')
        w.tap(w.pg.get_by_test_id('drop-confirm'), '删除这张表')
        return lambda: w.pg.locator('tr.ant-table-row').filter(has_text='trial').count() == 0
    def back(w):
        w.bench()
        w.tap(w.pg.locator('.wm-use-bar').get_by_text('管理', exact=True), '管理')
        w.tap(w.pg.get_by_test_id('bench-page-datasets'), '数据集管理')
        w.tap(w.pg.get_by_text(re.compile('^已删除')), '已删除')
        w.tap(w.pg.get_by_test_id('dataset-undrop'), '找回')
        return lambda: w.pg.get_by_text(re.compile('^在用 3')).count() > 0
    def undo(w):
        w.bench()
        w.tap(w.pg.locator('.wm-use-bar').get_by_text('管理', exact=True), '管理')
        w.tap(w.pg.get_by_test_id('bench-page-writes'), '最近写入、撤销')
        w.tap(w.pg.get_by_test_id('write-undo'), '撤销本批…')
        w.tap(w.pg.get_by_test_id('undo-confirm'), '撤销本批')
        return lambda: w.pg.locator('[role=dialog]:visible').count() == 0
    def off(w):
        w.nav('/market', '工作台市场')
        w.tap(w.pg.get_by_test_id('mkt-manage'), '管理')
        w.tap(w.pg.get_by_text('管理工作台', exact=True), '管理工作台')
        w.tap(w.pg.locator('tr.ant-table-row').filter(has_text='会议室').locator('.ant-switch'), '停用')
        if until(w.pg, lambda: dialog(w).count() > 0, 1000): w.tap(dialog(w).locator('.ant-btn-primary, .ant-btn-dangerous').last, '确认')
        return lambda: w.pg.locator('tr.ant-table-row').filter(has_text='会议室').locator('.ant-switch-checked').count() == 0
    def session(w):
        w.admin('MCP 网关')
        w.tap(w.pg.get_by_test_id('mcp-session-new'), '新建会话')
        w.tap(w.pg.get_by_test_id('mcp-session-kind-claude-code'), '什么程序')
        w.tap(w.pg.get_by_test_id('mcp-session-create'), '建')
        return lambda: w.pg.locator('tr.ant-table-row').filter(has_text='claude-code-1').count() > 0
    def board(w):
        w.nav('/cockpit', '驾驶舱')
        w.tap(w.pg.get_by_text('新建驾驶舱', exact=True), '新建驾驶舱')
        return lambda: w.pg.url.endswith('/cockpit/2')
    def urgent(w):
        w.nav('/work-items', '事项')
        w.tap(w.pg.get_by_test_id('work-item-row').filter(has_text='核对九月的备件'), '那一件')
        w.tap(w.pg.get_by_test_id('work-item-priority-edit'), '改优先级')
        w.tap(w.pg.get_by_test_id('work-item-priority-P0'), 'P0')
        return lambda: item('due')['item']['priority'] == 'P0'

    TASKS = [('批准权限申请', grant), ('派出去', release), ('验收通过', accept), ('打回重做', redo), ('改期限', due), ('答会话', say), ('打开一个台', open_bench), ('只看一台设备', only), ('只看今天', today), ('改一格', cell),
             ('看驾驶舱', cockpit), ('看一条经验', lesson), ('收回授予', revoke), ('指定负责人', lead), ('查流程步骤', read_process), ('跑一次流程', run), ('给智能体工具', tools), ('查调用记录', failed), ('签发令牌', token), ('撤销一批写入', undo),
             ('删没人用的表', clear), ('找回删掉的表', back), ('停用一个台', off), ('新建接入会话', session), ('新建驾驶舱', board), ('改优先级', urgent)]
    only_these = os.environ.get('CORE_ONLY', '').split(',') if os.environ.get('CORE_ONLY') else None
    rows, bad = [], 0
    for name, fn in TASKS:
        if only_these and name not in only_these: continue
        w = None
        try:
            if fn is run:
                # 单独准备一条在途记录，避免改变前面拍板用例的首页数量。
                seeded = ctx.request.post(M + '/api/sop/runs', headers={'Origin': M, 'Sec-Fetch-Site': 'same-origin'},
                                          data={'slug': 'pump-check', 'started_by': '合成巡检员'})
                assert seeded.ok, seeded.status
                run_id = seeded.json()['id']
            w = Walk(ctx, name)
            done = until(w.pg, fn(w))
            # 鼠标还停在刚点的那一处，那里是悬停的颜色；移开再量一次
            w.read(); w.pg.mouse.move(1, 1); w.read()
            took = time.monotonic() - w.t0
        except Exception as e:
            done, took = False, 0
            print('  ✗', name, str(e).split('\n')[0][:200], '走到', w and w.steps)
            if SHOT and w: w.pg.screenshot(path=f'{SHOT}/{name}-停在这.png')
        taps, keys, pages = (w.hands.count('tap'), w.hands.count('key'), w.pages()) if w else (0, 0, [])
        pale = list(w.pale.values()) if w else []
        good = done and taps <= MOST and keys == 0 and len(pages) <= 2 and not pale
        bad += not good
        rows.append((name, taps, w.scrolled, keys, len(pages), (taps + w.scrolled) * ONE, took, ' → '.join(w.steps), pages))
        print(f"  {'✓' if good else '✗'} {name}：点 {taps} 下，滚 {w.scrolled} 次，打 {keys} 个字，进了 {len(pages)} 页，约 {(taps + w.scrolled) * ONE:.0f} 秒（机器 {took:.1f}）{'' if done else '，没办成'}{f'，看不清的 {len(pale)} 处 {pale[:4]}' if pale else ''}：{' → '.join(w.steps)}  {pages}", flush=True)
        if SHOT: w.pg.screenshot(path=f'{SHOT}/{name}-办完.png')
        w.pg.close()
    b.close()
    print(f'核心任务（{W}×{H}）：{len(rows) - bad} 过 / {bad} 败{"，量法自检没过" if wrong else ""}')
    return bad + wrong

try:
    with sync_playwright() as p: sys.exit(1 if main(p) else 0)
except Exception:
    traceback.print_exc(); sys.exit(1)
