# -*- coding: utf-8 -*-
"""会话页「改名」浏览器回归（只给市场属主）；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-rename-browser.py
  · 只有行上 can 含 rename 时标题旁才显示「改名」按钮；老版本节点/无 rename 的行不显示（不摆灰按钮）；
  · 点开就地编辑，回车或点「保存」保存，Esc 或点「取消」保留旧名；空名/超 100 字就地拦下；
  · 回来以节点给的 name 为准，标题、左侧清单、首页卡片三处同步换成新名；
  · shows: 'reopen' 时提示「那边的窗口要重开才看得到新名」；
  · 能直接说话的会话首次改名返回 409 browser-asks 带短码时，就地显示短码并自动等待放行，只点一次「保存」就改成；
  · 改失败（409 window/draft）保留旧名并写清原因；暂态 504 重试沿用同一个 request_id 只改一次；
  · 两档桌面视口（1366×768、1093×614）深浅主题下点得中、看得清、不横滚，并输出 4 张截图供评审。"""
import json, os, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, JIA = cfg['base'], cfg['sites']['甲']
SHOTS = os.environ.get('WM_RENAME_SHOTS', '')
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=6000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

DSH_WAIT = 'session-00000000-0000-4000-8000-000000000040'  # 点检排班（有 waiting，也会出现在首页）
DSH_OLD = 'session-00000000-0000-4000-8000-000000000041'   # 夜班交接记录（不给 rename）
SAME = ':019b67d2-1071-70a6-b254-0123456789ab'
CODEX_ID = 'codex' + SAME

def renames_for(sid):
    return [g['body'] for g in ctl()['got'] if g['body'].get('id') == sid and g['path'].endswith('/rename')]

def walk(p):
    b = p.chromium.launch(); outside = []
    def page(who, w=1366, h=768, dark=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai', color_scheme='dark' if dark else 'light')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page()
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg
    T = lambda pg, name: pg.get_by_test_id(name)
    head_h2 = lambda pg: pg.locator('.wm-ss-head h2').all_inner_texts()
    toasts = lambda pg: [' '.join(t.split()) for t in pg.locator('.ant-message-notice').all_inner_texts()]
    row_by = lambda pg, name: T(pg, 'session-row').filter(has=pg.locator('b', has_text=name))

    # 开启甲节点的 rename 能力（DSH_WAIT 和 Codex）；DSH_OLD 和乙节点不带 rename
    ctl(chats=True, native=True, voice=True, allow=True)
    ctl(row=['甲', DSH_WAIT, {'can': ['read', 'say', 'stop', 'rename']}])
    ctl(row=['甲', DSH_OLD, {'can': ['read', 'say']}])
    ctl(row=['甲', CODEX_ID, {'can': ['read', 'say', 'queue', 'rename']}])

    pg = page(cfg['owner'])
    # 1) 无 rename 的行（老节点/无能力行）：看不到「改名」按钮，也不摆灰按钮
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(DSH_OLD))
    until(pg, lambda: head_h2(pg) == ['夜班交接记录'])
    check('无 rename 能力的会话不显示「改名」按钮（也没有灰按钮）', T(pg, 'session-rename').count() == 0, T(pg, 'session-rename').all_inner_texts())

    # 2) 有 rename 能力的 DSH 会话：点「改名」就地编辑，空名拦截，超长拦截，Esc 取消保旧名
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(DSH_WAIT))
    until(pg, lambda: head_h2(pg) == ['点检排班'] and T(pg, 'session-rename').count() == 1)
    T(pg, 'session-rename').click()
    T(pg, 'session-rename-input').wait_for()
    save_label = T(pg, 'session-rename-save').inner_text().strip()
    check('就地编辑确认按钮文案为「保存」', save_label == '保存', save_label)
    T(pg, 'session-rename-input').fill('   ')
    T(pg, 'session-rename-save').click()
    empty_err = until(pg, lambda: T(pg, 'session-rename-error').count() == 1) and T(pg, 'session-rename-error').inner_text()
    T(pg, 'session-rename-input').fill('长' * 101)
    T(pg, 'session-rename-save').click()
    long_err = until(pg, lambda: '100' in (T(pg, 'session-rename-error').inner_text() if T(pg, 'session-rename-error').count() else ''))
    T(pg, 'session-rename-input').press('Escape')
    check('空名与超 100 字就地拒收，Esc 取消后保留旧名且 0 请求发给节点', bool(empty_err) and long_err and T(pg, 'session-rename-form').count() == 0 and head_h2(pg) == ['点检排班'] and len(renames_for(DSH_WAIT)) == 0, [empty_err, long_err, head_h2(pg), renames_for(DSH_WAIT)])

    # 3) 失败（409 window/draft）：保留旧名并写清原因
    ctl(renames=[[409, {'code': 'window', 'why': 'draft', 'error': 'draft present'}]])
    T(pg, 'session-rename').click(); T(pg, 'session-rename-input').fill('改不成的名字'); T(pg, 'session-rename-save').click()
    err_shown = until(pg, lambda: T(pg, 'session-rename-error').count() == 1 and '打了一半没发的字' in T(pg, 'session-rename-error').inner_text())
    T(pg, 'session-rename-cancel').click()
    check('改名失败保留旧名并写清原因', err_shown and head_h2(pg) == ['点检排班'] and row_by(pg, '点检排班').count() >= 1, [err_shown, head_h2(pg)])

    # 4) 节点返回截断后的实存名（回车保存）→ 标题、左侧列表、首页卡片三处同步换成新名！
    ctl(renames=[{'name': '夜班排班总核对', 'shows': 'now'}])
    T(pg, 'session-rename').click()
    T(pg, 'session-rename-input').fill('  夜班排班总核对-原始长输入  ')
    T(pg, 'session-rename-input').press('Enter')
    synced = until(pg, lambda: head_h2(pg) == ['夜班排班总核对'] and row_by(pg, '夜班排班总核对').count() >= 1)
    check('回车保存：以节点返回名「夜班排班总核对」为准，标题与左侧清单同步更新', synced, [head_h2(pg), row_by(pg, '夜班排班总核对').count()])

    # 切去首页（/）：首页卡片上同样同步显示新名！
    pg.locator('a[href="/"]').first.click()
    home_synced = until(pg, lambda: '夜班排班总核对' in pg.locator('main, .wm-main, .wm-home').first.inner_text(), 8000)
    check('切到首页：首页卡片上的会话名跟着换成「夜班排班总核对」', home_synced, pg.locator('main, .wm-main, .wm-home').first.inner_text()[:400])

    # 5) 别家会话（Codex）改名：暂态 504 后重试用同一 request_id + shows: 'reopen' 提示「那边的窗口要重开才看得到新名」
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(CODEX_ID))
    until(pg, lambda: head_h2(pg) == ['巡检脚本复核'] and T(pg, 'session-rename').count() == 1)
    n0 = len(renames_for(CODEX_ID))
    ctl(renames=[[504, {'code': 'machine-silent', 'error': 'timeout'}], {'name': '巡检脚本总复核', 'shows': 'reopen'}])
    T(pg, 'session-rename').click()
    T(pg, 'session-rename-input').fill('巡检脚本总复核')
    T(pg, 'session-rename-save').click()
    reopen_ok = until(pg, lambda: head_h2(pg) == ['巡检脚本总复核'] and any('那边的窗口要重开才看得到新名' in t for t in toasts(pg)), 12000)
    reqs = renames_for(CODEX_ID)[n0:]
    same_rid = len(reqs) == 2 and reqs[0]['request_id'] == reqs[1]['request_id']
    check('Codex 改名：504 沿用同一 request_id 重试、标题/列表同步且提示「那边的窗口要重开才看得到新名」', reopen_ok and same_rid and row_by(pg, '巡检脚本总复核').count() >= 1, [reopen_ok, reqs, toasts(pg)])

    # 5b) 能说话的会话（can 含 say，非 elsewhere）首次改名先回 409 browser-asks 带短码，再回成功：
    #     页面应显示短码提示并等待重试，只点一次「保存」即改成新名且沿用同一 request_id
    n1 = len(renames_for(CODEX_ID))
    ctl(renames=[[409, {'code': 'browser-asks', 'confirm': 'K7M9'}], {'name': '巡检脚本授权后', 'shows': 'reopen'}])
    T(pg, 'session-rename').click()
    T(pg, 'session-rename-input').fill('巡检脚本授权后')
    T(pg, 'session-rename-save').click()
    saw_code = until(pg, lambda: T(pg, 'session-rename-confirm').count() == 1 and 'K7M9' in T(pg, 'session-rename-confirm').inner_text(), 6000)
    confirm_text = T(pg, 'session-rename-confirm').inner_text() if T(pg, 'session-rename-confirm').count() else ''
    done_after_ask = until(pg, lambda: head_h2(pg) == ['巡检脚本授权后'] and T(pg, 'session-rename-form').count() == 0, 12000)
    reqs_ask = renames_for(CODEX_ID)[n1:]
    same_rid_ask = len(reqs_ask) == 2 and reqs_ask[0]['request_id'] == reqs_ask[1]['request_id']
    check('能说话的会话首次改名遇到 409 browser-asks：显示短码并自动等放行，只点一次就改成', saw_code and done_after_ask and same_rid_ask and row_by(pg, '巡检脚本授权后').count() >= 1, [saw_code, confirm_text, done_after_ask, reqs_ask])

    # 6) 权限对抗：普通员工直接 POST /api/node-sessions/rename 403，且节点 0 请求；跨站 403
    node_id = next(x for x in pg.request.get(M + '/api/node-sessions').json()['nodes'] if x['url'] == JIA)['id']
    before_codex = len(renames_for(CODEX_ID))
    pg_emp = page(cfg['person']); pg_emp.goto(M + '/'); T(pg_emp, 'home-summary').wait_for()
    emp_status = pg_emp.evaluate("(body) => fetch('/api/node-sessions/rename', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)", {'node': node_id, 'session': CODEX_ID, 'name': '越权名', 'own': True, 'request_id': 'emp-rename-1'})
    check('普通员工改不了名（403）且节点未收到请求', emp_status == 403 and len(renames_for(CODEX_ID)) == before_codex, [emp_status, len(renames_for(CODEX_ID)) - before_codex])
    pg_emp.context.close()
    check('主流程无脚本错误且无外链请求', not pg.errors and outside == [], [pg.errors, outside])
    pg.context.close()

    # 7) 两档桌面视口 × 浅色/深色检查与截图（1366×768、1093×614）
    WIDE = "() => [...document.querySelectorAll('.wm-main, .wm-ss-head, .wm-ss-who')].every((e) => e.scrollWidth <= e.clientWidth + 1)"
    if SHOTS: os.makedirs(SHOTS, exist_ok=True)
    for w, h in [(1366, 768), (1093, 614)]:
        for dark in (False, True):
            theme = 'dark' if dark else 'light'
            vp = page(cfg['owner'], w, h, dark=dark)
            if dark:
                vp.add_init_script("localStorage.setItem('wm.theme', 'dark');")
            else:
                vp.add_init_script("localStorage.setItem('wm.theme', 'light');")
            vp.goto(M + '/sessions?s=' + urllib.parse.quote(DSH_WAIT))
            until(vp, lambda: head_h2(vp) == ['夜班排班总核对'] and T(vp, 'session-rename').count() == 1)
            small_view = vp.evaluate(SMALL, '.wm-ss-head')
            wide_view = vp.evaluate(WIDE)
            T(vp, 'session-rename').click(); T(vp, 'session-rename-input').wait_for(); vp.wait_for_timeout(150)
            small_edit = vp.evaluate(SMALL, '.wm-ss-head')
            wide_edit = vp.evaluate(WIDE)
            pale_issues = pale_in_both(vp, '.wm-ss-head') if not dark else []
            if SHOTS:
                vp.screenshot(path=os.path.join(SHOTS, f'rename-{w}x{h}-{theme}.png'))
            check(f'{w}×{h} {theme}：按钮/就地编辑 ≥32px、无横滚、深浅对比达标、无脚本错', small_view == [] and small_edit == [] and wide_view and wide_edit and pale_issues == [] and not vp.errors, [small_view, small_edit, wide_view, wide_edit, pale_issues, vp.errors])
            vp.context.close()
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nsession-rename-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
