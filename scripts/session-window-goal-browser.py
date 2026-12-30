# -*- coding: utf-8 -*-
"""窗口会话长期目标（0.8.44 can: goal）端到端浏览器回归与深浅截图：
  node scripts/sessions-browser.mjs scripts/session-window-goal-browser.py
"""
import json, os, sys, time, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both, turn as set_theme

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SHOT_DIR = os.environ.get('WINDOW_GOAL_SHOT_DIR', '')
ok = fail = 0

def check(n, c, x=''):
    global ok, fail
    if c:
        ok += 1
        print('  ✓', n)
    else:
        fail += 1
        print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])

def ctl(**k):
    return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))

def until(pg, test, ms=8000):
    for _ in range(ms // 100):
        if test():
            return True
        pg.wait_for_timeout(100)
    return bool(test())

def by_script(pg, sel):
    """页面里的脚本点一下，不是人按的：先等过浏览器 5 秒瞬时激活，再用无 userGesture 的 CDP Runtime.evaluate 点击"""
    time.sleep(5.5)
    pg.context.new_cdp_session(pg).send('Runtime.evaluate', {'expression': f'document.querySelector({json.dumps(sel)}).click()'})
    time.sleep(0.5)

def shot(pg, name):
    if SHOT_DIR:
        os.makedirs(SHOT_DIR, exist_ok=True)
        pg.screenshot(path=os.path.join(SHOT_DIR, name))

def no_overflow(pg):
    return pg.evaluate('() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1')

def hit_ok(pg, sel):
    return pg.evaluate("""(s) => {
        const el = document.querySelector(s);
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 12 || r.height < 12) return false;
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!top && (top === el || el.contains(top));
    }""", sel)

SAME = ':019b67d2-1071-70a6-b254-0123456789ab'
CODEX_GOAL = 'codex' + SAME
PI_NO_GOAL = 'pi-web' + SAME

def walk(p):
    b = p.chromium.launch()
    outside = []

    def mk_page(who, w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page()
        pg.errors = []
        pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg

    T = lambda pg, name: pg.get_by_test_id(name)
    box = lambda pg: pg.locator('[data-composer-input]').first
    send_btn = lambda pg: pg.locator('[data-composer-card] [aria-label*=发送]:visible').first
    said_el = lambda pg: pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]')
    prompts_of = lambda sid: [g for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body']['id'] == sid]

    # 准备：Codex 报 can: goal（停着无目标），Pi Web 不报 goal
    ctl(chats=True, native=True, heard=True, allow=True)
    ctl(row=['甲', CODEX_GOAL, {'state': 'idle', 'can': ['read', 'say', 'steer', 'queue', 'stop', 'goal'], 'delivery': 'native'}])
    ctl(row=['甲', PI_NO_GOAL, {'state': 'idle', 'can': ['read', 'say', 'steer', 'queue', 'stop'], 'delivery': 'native'}])

    pg = mk_page(cfg['owner'], 1366, 768)

    # 1. 没报 goal 的窗口：不出「让它自己一直做」「停目标」「恢复目标」
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(PI_NO_GOAL))
    said_el(pg).first.wait_for()
    check('没报 goal 的窗口：不出「让它自己一直做」「停目标」「恢复目标」',
          until(pg, lambda: T(pg, 'session-phrases').count() == 1)
          and T(pg, 'session-endless').count() == 0
          and T(pg, 'seat-conversation-goal-active').count() == 0
          and T(pg, 'seat-conversation-goal').count() == 0,
          [T(pg, 'session-endless').count(), T(pg, 'seat-conversation-goal-active').count(), T(pg, 'seat-conversation-goal').count()])

    # 2. 报了 can: goal 的 Codex 窗口：停着无目标时，常用的话后面出现「让它自己一直做」
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(CODEX_GOAL))
    said_el(pg).first.wait_for()
    endless = T(pg, 'session-endless')
    check('报了 can: goal 的窗口停着无目标：出现「让它自己一直做」按钮',
          until(pg, lambda: endless.count() == 1 and endless.inner_text().strip() == '让它自己一直做') and hit_ok(pg, '[data-testid=session-endless]'),
          endless.all_inner_texts())

    # 截图 1：1366x768 浅色（停着无目标，可见「让它自己一直做」）
    shot(pg, 'window-goal-idle-1366-light.png')

    # 3. 点「让它自己一直做」：只填进输入框不自动发出；文字以 /goal 开头且写明最多 20 轮；他点发出后发出去的字和他看到的一字不差
    before_set = len(prompts_of(CODEX_GOAL))
    endless.click()
    filled = box(pg).inner_text().strip()
    pg.wait_for_timeout(300)
    check('点「让它自己一直做」先把整段填进输入框不自动发，以 /goal 开头且写明最多 20 轮',
          filled.startswith('/goal ') and '20 轮' in filled and len(prompts_of(CODEX_GOAL)) == before_set,
          [filled, len(prompts_of(CODEX_GOAL)) - before_set])

    send_btn(pg).click()
    active_bar = T(pg, 'seat-conversation-goal-active')
    receipt = T(pg, 'seat-conversation-receipt')
    check('属主看过点发出：发往节点的字一字不差，当场回 1/20 轮，出现「目标在转，第 1/20 轮」和「停目标」，「让它自己一直做」收起',
          until(pg, lambda: active_bar.count() == 1 and '1/20 轮' in active_bar.inner_text() and '停目标' in active_bar.inner_text() and endless.count() == 0)
          and prompts_of(CODEX_GOAL)[-1]['body']['text'] == filled
          and prompts_of(CODEX_GOAL)[-1]['body']['speaker']['kind'] == 'owner'
          and box(pg).inner_text().strip() == ''
          and not any('/goal' in t for t in said_el(pg).all_inner_texts()),
          [active_bar.all_inner_texts(), receipt.all_inner_texts(), prompts_of(CODEX_GOAL)[-1:]])
    # 立完目标后：输入框上方只留带「停目标」按钮的那一行，不同时列出重复回执
    after_set_single = active_bar.count() == 1 and receipt.count() == 0
    after_set_seen = [active_bar.all_inner_texts(), receipt.all_inner_texts()]

    # 校验标题与列表均看到「目标在转 1/20 轮」，且在 1366x768 深浅色无溢出、点得中、对比度过关
    head_text = pg.locator('.wm-ss-head').inner_text()
    check('在转状态：标题看得到第几轮、无横向溢出、停目标点得中且深浅配色过关',
          '目标在转 1/20 轮' in head_text and no_overflow(pg) and hit_ok(pg, '[data-testid=seat-conversation-goal-active] button') and pale_in_both(pg, '[data-testid=seat-conversation-goal-active]') == [],
          [head_text, no_overflow(pg), pale_in_both(pg, '[data-testid=seat-conversation-goal-active]')])

    # 截图 2 & 3：1366x768 浅色 / 深色（目标在转 1/20 轮 + 停目标）
    set_theme(pg, 'light'); pg.wait_for_timeout(150); shot(pg, 'window-goal-active-1366-light.png')
    set_theme(pg, 'dark'); pg.wait_for_timeout(150); shot(pg, 'window-goal-active-1366-dark.png')
    set_theme(pg, 'light'); pg.wait_for_timeout(150)

    # 4. 脚本点「停目标」被拒（不是本人亲手点），节点 0 新增请求
    before_script_pause = len(prompts_of(CODEX_GOAL))
    by_script(pg, '[data-testid=seat-conversation-goal-active] button')
    unsent = T(pg, 'seat-conversation-send-error')
    check('脚本替他点「停目标」被拒：写明只认属主本人亲手点，0 请求发到节点',
          until(pg, lambda: unsent.count() == 1 and '亲手点' in unsent.inner_text())
          and len(prompts_of(CODEX_GOAL)) == before_script_pause and active_bar.count() == 1,
          [unsent.all_inner_texts(), len(prompts_of(CODEX_GOAL)) - before_script_pause])

    # 5. 属主亲手点「停目标」 -> 收到 /goal pause -> 变成停着 + 「恢复目标」
    active_bar.get_by_role('button', name='停目标').click()
    goal_bar = T(pg, 'seat-conversation-goal')
    check('亲手点「停目标」：发 /goal pause，标题变为目标按停了 1/20 轮，下方切换为「恢复目标」',
          until(pg, lambda: goal_bar.count() == 1 and '恢复目标' in goal_bar.inner_text() and active_bar.count() == 0)
          and prompts_of(CODEX_GOAL)[-1]['body']['text'] == '/goal pause'
          and '目标按停了 1/20 轮' in pg.locator('.wm-ss-head').inner_text()
          and endless.count() == 0,
          [goal_bar.all_inner_texts(), pg.locator('.wm-ss-head').inner_text()])
    after_pause_single = goal_bar.count() == 1 and receipt.count() == 0
    after_pause_seen = [goal_bar.all_inner_texts(), receipt.all_inner_texts()]

    # 6. 1093x614（125% 缩放档位）深浅色截图 + 无溢出 + 恢复目标点得中
    pg.set_viewport_size({'width': 1093, 'height': 614}); pg.wait_for_timeout(200)
    check('1093×614 下停着态无横向溢出、「恢复目标」点得中且深浅配色过关',
          no_overflow(pg) and hit_ok(pg, '[data-testid=seat-conversation-goal] button') and pale_in_both(pg, '[data-testid=seat-conversation-goal]') == [],
          [no_overflow(pg), pale_in_both(pg, '[data-testid=seat-conversation-goal]')])
    set_theme(pg, 'light'); pg.wait_for_timeout(150); shot(pg, 'window-goal-paused-1093-light.png')
    set_theme(pg, 'dark'); pg.wait_for_timeout(150); shot(pg, 'window-goal-paused-1093-dark.png')
    set_theme(pg, 'light'); pg.wait_for_timeout(150)

    # 7. 属主亲手点「恢复目标」 -> 回到在转 1/20 轮
    goal_bar.get_by_role('button', name='恢复目标').click()
    check('亲手点「恢复目标」：发 /goal resume，回到「目标在转，第 1/20 轮」与「停目标」',
          until(pg, lambda: active_bar.count() == 1 and '1/20 轮' in active_bar.inner_text() and goal_bar.count() == 0)
          and prompts_of(CODEX_GOAL)[-1]['body']['text'] == '/goal resume',
          [active_bar.all_inner_texts(), goal_bar.all_inner_texts()])
    after_resume_single = active_bar.count() == 1 and receipt.count() == 0
    after_resume_seen = [active_bar.all_inner_texts(), receipt.all_inner_texts()]
    check('立、停、恢复目标后输入框上方只留带按钮那一行，回执与状态两行不同时出现',
          after_set_single and after_pause_single and after_resume_single,
          {'set': after_set_seen, 'pause': after_pause_seen, 'resume': after_resume_seen})

    # 8. 节点拒绝 /goal（422 command）时照实写，不当成普通话发进窗口，且保留输入框内容
    ctl(windows=['command'])
    box(pg).fill('/goal 节点拒绝测试')
    was_said = said_el(pg).count()
    send_btn(pg).click()
    check('节点答办不了（422 command）：照实写拒绝原因，输入框保留原话，不进对话记录',
          until(pg, lambda: unsent.count() == 1 and '没有送过去' in unsent.inner_text())
          and box(pg).inner_text().strip() == '/goal 节点拒绝测试'
          and said_el(pg).count() == was_said,
          [unsent.all_inner_texts(), box(pg).inner_text().strip()])

    # 9. 轮数用完（20/20）：显示「再加 20 轮」与「恢复目标」，点击恢复变成 20/40 轮
    ctl(row=['甲', CODEX_GOAL, {'state': 'idle', 'goal': {'state': 'stopped', 'why': 'round-limit', 'rounds': 20, 'maxRounds': 20}}])
    pg.reload()
    said_el(pg).first.wait_for()
    check('轮数用完（20/20）：写明恢复会再加 20 轮，点「恢复目标」变为 20/40 轮',
          until(pg, lambda: goal_bar.count() == 1 and '20 轮' in goal_bar.inner_text())
          and (goal_bar.get_by_role('button', name='恢复目标').click() or True)
          and until(pg, lambda: active_bar.count() == 1 and '20/40 轮' in active_bar.inner_text())
          and receipt.count() == 0,
          [goal_bar.all_inner_texts(), active_bar.all_inner_texts(), receipt.all_inner_texts()])

    check('全程无前端未捕获异常、无外站请求', not pg.errors and not outside, [pg.errors, outside])
    pg.context.close()
    b.close()

try:
    with sync_playwright() as p:
        walk(p)
except Exception as e:
    fail += 1
    print('  ✗ 异常:', e)

print(f'\nsession-window-goal-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
