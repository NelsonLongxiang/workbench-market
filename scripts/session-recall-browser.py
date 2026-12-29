# -*- coding: utf-8 -*-
"""TASK-171 + FIRST-173 + FIRST-174 + FIRST-175 浏览器端到端回归（只用鼠标、双视口截图、减少动效）：
  node scripts/sessions-browser.mjs scripts/session-recall-browser.py
"""
import json, os, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SHOT_DIR = os.environ.get('RECALL_SHOT_DIR', '')
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=7000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())
def shot(pg, name):
    if SHOT_DIR:
        os.makedirs(SHOT_DIR, exist_ok=True)
        pg.screenshot(path=os.path.join(SHOT_DIR, name))

SAME = ':019b67d2-1071-70a6-b254-0123456789ab'
MAC_ID = 'claude-code:c4'
CODEX_ID = 'codex' + SAME
PI_ID = 'pi-web' + SAME
DSH_ID = cfg['talk']
OLD_ID = 'session-00000000-0000-4000-8000-000000000100'
got = lambda sid, what: [g['body'] for g in ctl()['got'] if g['body'].get('id') == sid and g['path'].endswith('/' + what)]

def walk(p):
    b = p.chromium.launch(); outside = []
    def mk_page(who, w=1366, h=768, reduced=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai', reduced_motion='reduce' if reduced else 'no-preference')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page(); pg.clock.install()
        pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg

    T = lambda pg, name: pg.get_by_test_id(name)
    box = lambda pg: pg.locator('[data-composer-input]').first
    send_btn = lambda pg: pg.locator('[data-composer-card] [aria-label*=发送]:visible')
    dock = lambda pg: pg.locator('[data-queue-dock]')
    dock_text = lambda pg: '\n'.join(dock(pg).all_inner_texts())
    q_items = lambda pg: T(pg, 'seat-conversation-queued-item')
    q_texts = lambda pg: [t.strip() for t in pg.locator('[data-testid="seat-conversation-queued-item"] .wm-chat-queue-text').all_inner_texts()]
    rec_btns = lambda pg: T(pg, 'seat-conversation-recall')
    rec_status = lambda pg: T(pg, 'seat-conversation-recall-status').all_inner_texts()
    how = lambda pg: T(pg, 'session-how')
    picked = lambda pg: (lambda a: a[0] if len(a) == 1 else None)(how(pg).locator('.ant-segmented-item-selected').all_inner_texts())
    said_el = lambda pg: pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]')

    def report(pg, sid, state='working', **more):
        at = pg.evaluate('Date.now()') + 31_000
        seen = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(at / 1000))
        ctl(ahead=at - round(time.time() * 1000), live=[sid, {'state': state}], row=['甲', sid, {'machine': {'id': 'm-office', 'name': '合成办公室电脑', 'seenAt': seen}, 'mtimeMs': at - 2_000, 'state': state, **more}])
        pg.clock.fast_forward(31_000); pg.wait_for_timeout(400)

    def send_text(pg, words):
        box(pg).fill(words); send_btn(pg).click(); return words

    def open_session(pg, sid):
        pg.goto(M + '/sessions?s=' + urllib.parse.quote(sid))
        said_el(pg).first.wait_for()

    # 启用假节点撤回与排队模式
    ctl(recallOn=True, chats=True, native=True, away={'state': 'working', 'can': ['read', 'say', 'steer', 'queue', 'stop', 'recall'], 'mtimeMs': round(time.time() * 1000)}, heard=True, allow=True)
    ctl(row=['甲', CODEX_ID, {'state': 'working', 'can': ['read', 'say', 'steer', 'queue', 'stop', 'recall']}])
    ctl(row=['甲', PI_ID, {'state': 'working', 'can': ['read', 'say', 'steer', 'queue', 'stop', 'recall']}])

    # —— 1) FIRST-174：Claude Code 窗口插话/排着都有时默认仍是「现在插话」，选「排在后面」才出提示；Pi Web 不出该提示 ——
    pg = mk_page(cfg['owner'], 1366, 768)
    open_session(pg, MAC_ID)
    report(pg, MAC_ID, can=['read', 'say', 'steer', 'queue', 'stop', 'recall'])
    check('FIRST-174：Claude Code 窗口双模式默认仍是「现在插话」，此时不显示排队窗口提示',
          until(pg, lambda: how(pg).count() == 1 and picked(pg) == '现在插话') and T(pg, 'session-queue-hint').count() == 0,
          [how(pg).count(), picked(pg) if how(pg).count() else None, T(pg, 'session-queue-hint').all_inner_texts()])
    how(pg).get_by_text('排在后面', exact=True).click()
    check('FIRST-174：切到「排在后面」显示提示「等它这一轮做完再给它。你在它窗口里直接打的字会先被读到。」',
          until(pg, lambda: T(pg, 'session-queue-hint').all_inner_texts() == ['等它这一轮做完再给它。你在它窗口里直接打的字会先被读到。']),
          T(pg, 'session-queue-hint').all_inner_texts())

    # —— 2) 忙轮排队 → 「排着」+「撤回」；空框撤回原文放回输入框；框有字撤回不动框、给「放回输入框」 ——
    open_session(pg, CODEX_ID)
    report(pg, CODEX_ID, can=['read', 'say', 'steer', 'queue', 'stop', 'recall'])
    check('Pi/Codex 选「排在后面」不显示 Claude/agy 专属提示',
          until(pg, lambda: how(pg).count() == 1 and picked(pg) == '排在后面') and T(pg, 'session-queue-hint').count() == 0,
          T(pg, 'session-queue-hint').all_inner_texts())

    MSG1 = send_text(pg, '第一句待撤回')
    check('发出排队消息后显示「排着」与「撤回」按钮',
          until(pg, lambda: q_texts(pg) == [MSG1] and rec_btns(pg).count() == 1 and '排着' in dock_text(pg)),
          [q_texts(pg), rec_btns(pg).count(), dock_text(pg)])
    shot(pg, 'recall-queued_1366x768.png')

    # 空输入框点撤回 -> 拿走、写撤回了、原文自动回输入框
    rec_btns(pg).first.click()
    check('空输入框点「撤回」：拿走该句、写「撤回了」、原文放回输入框可改了再发',
          until(pg, lambda: q_items(pg).count() == 0 and any('撤回了' in t for t in rec_status(pg)) and box(pg).inner_text().strip() == MSG1),
          [q_items(pg).count(), rec_status(pg), box(pg).inner_text()])
    shot(pg, 'recall-restored-empty_1366x768.png')

    # 改了再发一句，再在框里打半截字，点撤回 -> 不动输入框，给「放回输入框」按钮
    MSG2 = send_text(pg, '第二句改后再发')
    until(pg, lambda: q_texts(pg) == [MSG2] and rec_btns(pg).count() == 1)
    box(pg).fill('草稿先留着')
    rec_btns(pg).first.click()
    check('输入框有字时点「撤回」：不动框里草稿，给「放回输入框」按钮',
          until(pg, lambda: q_items(pg).count() == 0 and box(pg).inner_text().strip() == '草稿先留着' and T(pg, 'seat-conversation-recall-restore').count() == 1),
          [q_items(pg).count(), box(pg).inner_text(), T(pg, 'seat-conversation-recall-restore').count()])
    shot(pg, 'recall-restore-btn_1366x768.png')
    T(pg, 'seat-conversation-recall-restore').click()
    check('点「放回输入框」把撤回的原文接进输入框',
          until(pg, lambda: MSG2 in box(pg).inner_text() and '草稿先留着' in box(pg).inner_text() and T(pg, 'seat-conversation-recall-restore').count() == 0),
          box(pg).inner_text())
    box(pg).fill('')

    # —— 3) 排着 3 句 → 展开只撤中间一句 → 其余次序不变；刷新与换电脑（新 context 零 localStorage）仍看得到、停下以后仍能撤 ——
    A = send_text(pg, '排队甲-第一'); until(pg, lambda: q_items(pg).count() == 1)
    B = send_text(pg, '排队乙-第二'); until(pg, lambda: T(pg, 'seat-conversation-queue-toggle').count() == 1)
    C = send_text(pg, '排队丙-第三'); until(pg, lambda: any('3' in t for t in T(pg, 'seat-conversation-queue-toggle').all_inner_texts()))
    T(pg, 'seat-conversation-queue-toggle').click()
    check('排着 3 句时展开按次序列出甲→乙→丙', until(pg, lambda: q_texts(pg) == [A, B, C]), q_texts(pg))
    shot(pg, 'recall-multi3_1366x768.png')
    # 只撤中间的乙
    q_items(pg).nth(1).get_by_test_id('seat-conversation-recall').click()
    check('只撤中间一句，甲→丙次序不变',
          until(pg, lambda: q_texts(pg) == [A, C]),
          q_texts(pg))
    box(pg).fill('')

    # 刷新页面 -> 甲→丙仍在
    pg.reload(); said_el(pg).first.wait_for()
    until(pg, lambda: T(pg, 'seat-conversation-queue-toggle').count() == 1)
    T(pg, 'seat-conversation-queue-toggle').click()
    check('刷新页面后排着的甲→丙照样看得到、照样有撤回按钮',
          until(pg, lambda: q_texts(pg) == [A, C] and rec_btns(pg).count() == 2),
          [q_texts(pg), rec_btns(pg).count()])

    # 换一台电脑（全新 browser context，localStorage 完全空白；新浏览器先放行）-> 甲→丙照样看得到！
    ctl(allow=True)
    pg2 = mk_page(cfg['owner'], 1093, 614)
    open_session(pg2, CODEX_ID)
    until(pg2, lambda: T(pg2, 'seat-conversation-queue-toggle').count() == 1)
    T(pg2, 'seat-conversation-queue-toggle').click()
    check('换一台电脑（空 localStorage）打开照样看得到甲→丙且能撤回',
          until(pg2, lambda: q_texts(pg2) == [A, C] and rec_btns(pg2).count() == 2),
          [q_texts(pg2), rec_btns(pg2).count()])
    shot(pg2, 'recall-other-pc_1093x614.png')

    # 停下以后还排着的也能撤！
    ctl(halts=[[200, {'command': 'goes-on', 'resumed': False}]])
    T(pg2, 'session-stop').click(); T(pg2, 'dsh-conversation-stop-submit').click()
    until(pg2, lambda: T(pg2, 'seat-conversation-parked').count() == 1)
    q_items(pg2).first.get_by_test_id('seat-conversation-recall').click()
    check('停下以后还排着的也能撤，只剩丙',
          until(pg2, lambda: q_texts(pg2) == [C] and box(pg2).inner_text().strip() == A),
          [q_texts(pg2), box(pg2).inner_text()])
    pg2.context.close()

    # —— 4) 已读到（read）、断线/503 重核不先删、做不到（no-server / 老节点） ——
    report(pg, CODEX_ID, state='working', can=['read', 'say', 'steer', 'queue', 'stop', 'recall'])
    until(pg, lambda: q_texts(pg) == [C])
    # 503 recall-unconfirmed -> 用同一个 request_id 重试一次仍 503 -> 写「没问到，不知道撤没撤」+ 留着原文与「放回输入框」，绝不先当撤回了
    ctl(recalls=[[503, {'code': 'recall-unconfirmed'}], [503, {'code': 'recall-unconfirmed'}]])
    rec_btns(pg).first.click()
    check('503/断线时写「没问到，不知道撤没撤」，重读后这句仍留着不先当撤回且给放回输入框',
          until(pg, lambda: any('没问到，不知道撤没撤' in t for t in rec_status(pg)) and q_texts(pg) == [C] and T(pg, 'seat-conversation-recall-restore').count() == 1),
          [rec_status(pg), q_texts(pg), T(pg, 'seat-conversation-recall-restore').count()])

    # 已经读到了（why: read）-> 留着并写「它已经读到了，撤不回」
    ctl(recalls=[[200, {'recalled': False, 'why': 'read'}]])
    rec_btns(pg).first.click()
    check('已经读到了：写「它已经读到了，撤不回」',
          until(pg, lambda: any('它已经读到了，撤不回' in t for t in rec_status(pg))),
          rec_status(pg))

    # 那台做不到（cannot.recall: no-server）-> 不给撤回按钮，写原因
    report(pg, CODEX_ID, state='working', can=['read', 'say', 'queue'], cannot={'steer': 'no-server', 'stop': 'no-server', 'recall': 'no-server'})
    check('那台做不到时收起「撤回」按钮并写明原因，不给点了没用的按钮',
          until(pg, lambda: rec_btns(pg).count() == 0 and (lambda a: len(a) == 1 and '共用服务' in a[0])(T(pg, 'seat-conversation-no-recall').all_inner_texts())),
          [rec_btns(pg).count(), T(pg, 'seat-conversation-no-recall').all_inner_texts()])
    shot(pg, 'recall-cannot_1366x768.png')

    # —— 5) FIRST-175：没送进去（lost: busy / unsure）显示原话 + 「放回输入框」 + 「不要了」 ——
    report(pg, CODEX_ID, state='working', can=['read', 'say', 'steer', 'queue', 'stop', 'recall'], cannot=None)
    until(pg, lambda: q_texts(pg) == [C])
    c_said = q_items(pg).first.get_attribute('data-said')
    ctl(markLost=[CODEX_ID, c_said, 'unsure'])
    pg.clock.fast_forward(6_000); pg.wait_for_timeout(400)
    check('FIRST-175：lost=unsure 写「说不准」且不写「没送进去」，给「放回输入框」与「不要了」',
          until(pg, lambda: '说不准' in dock_text(pg) and '没送进去' not in dock_text(pg) and T(pg, 'seat-conversation-lost-put').count() == 1 and T(pg, 'seat-conversation-lost-drop').count() == 1),
          dock_text(pg))
    shot(pg, 'recall-lost-unsure_1366x768.png')
    T(pg, 'seat-conversation-lost-put').click()
    check('lost 项点「放回输入框」把原文放进框里', until(pg, lambda: C in box(pg).inner_text()), box(pg).inner_text())
    box(pg).fill('')
    ctl(markLost=[CODEX_ID, c_said, 'busy'])
    pg.clock.fast_forward(6_000); pg.wait_for_timeout(400)
    check('FIRST-175：lost=busy 写「没送进去：等了一天，它一直没歇下来」',
          until(pg, lambda: '没送进去：等了一天，它一直没歇下来' in dock_text(pg)),
          dock_text(pg))
    T(pg, 'seat-conversation-lost-drop').click()
    check('lost 项点「不要了」走同一个 recall 清掉', until(pg, lambda: q_items(pg).count() == 0), q_items(pg).count())

    # —— 6) 老节点（乙）无 can.recall / cannot.recall → 不给撤回按钮 ——
    open_session(pg, OLD_ID)
    check('老节点无 can.recall 与 cannot.recall 时不显示撤回按钮与无用提示',
          rec_btns(pg).count() == 0 and T(pg, 'seat-conversation-no-recall').count() == 0,
          [rec_btns(pg).count(), T(pg, 'seat-conversation-no-recall').count()])

    # —— 6b) FIRST-195：0.8.42 真实宿主夹具（queued 每行 text/at/request_id 无 said，无 can.recall）——
    # 排一句 → 连读三次页 → 刷新 → 换个浏览器，这句和原文都在且不画「撤回」
    ctl(clearHeld=MAC_ID, legacyQueued=[MAC_ID, '0.8.42'])
    open_session(pg, MAC_ID)
    report(pg, MAC_ID, state='working', can=['read', 'say', 'steer', 'queue', 'stop'], cannot=None)
    until(pg, lambda: how(pg).count() == 1)
    if picked(pg) != '排在后面':
        how(pg).get_by_text('排在后面', exact=True).click()
    MSG_0842 = send_text(pg, '0.8.42真实宿主排一句')
    check('FIRST-195（0.8.42）：发完即显示排队原话，无撤回按钮',
          until(pg, lambda: q_texts(pg) == [MSG_0842] and rec_btns(pg).count() == 0 and T(pg, 'seat-conversation-no-recall').count() == 0),
          [q_texts(pg), rec_btns(pg).count()])
    three_ok = True
    for i in range(3):
        pg.clock.fast_forward(6_000); pg.wait_for_timeout(350)
        if q_texts(pg) != [MSG_0842] or rec_btns(pg).count() != 0:
            three_ok = False; break
    check('FIRST-195（0.8.42）：连着读三次页，这句和原文都在且不画撤回', three_ok, [q_texts(pg), rec_btns(pg).count()])
    pg.reload(); said_el(pg).first.wait_for()
    check('FIRST-195（0.8.42）：刷新页面后这句和原文仍在且不画撤回',
          until(pg, lambda: q_texts(pg) == [MSG_0842] and rec_btns(pg).count() == 0),
          [q_texts(pg), rec_btns(pg).count()])
    ctl(allow=True)
    pg0842 = mk_page(cfg['owner'], 1366, 768)
    open_session(pg0842, MAC_ID)
    check('FIRST-195（0.8.42）：换个浏览器（空 localStorage）打开，这句和原文仍在且不画撤回',
          until(pg0842, lambda: q_texts(pg0842) == [MSG_0842] and rec_btns(pg0842).count() == 0),
          [q_texts(pg0842), rec_btns(pg0842).count()])
    pg0842.context.close()
    ctl(legacyQueued=[MAC_ID, None], clearHeld=MAC_ID)

    # —— 6c) FIRST-195：更老宿主（无 queued 字段、无 can.recall）排一句 → 连读三次 → 刷新都在 ——
    ctl(clearHeld=OLD_ID, legacyQueued=[OLD_ID, 'none'], row=['乙', OLD_ID, {'status': 'running', 'live': True}])
    open_session(pg, OLD_ID)
    MSG_OLDER = send_text(pg, '更老宿主无queued排一句')
    check('FIRST-195（无 queued 更老宿主）：发完显示在排队区且不画撤回',
          until(pg, lambda: MSG_OLDER in dock_text(pg) and rec_btns(pg).count() == 0),
          [dock_text(pg), rec_btns(pg).count()])
    older_three_ok = True
    for _ in range(3):
        pg.clock.fast_forward(6_000); pg.wait_for_timeout(350)
        if MSG_OLDER not in dock_text(pg) or rec_btns(pg).count() != 0:
            older_three_ok = False; break
    check('FIRST-195（无 queued 更老宿主）：连读三次页仍在且原文不丢', older_three_ok, dock_text(pg))
    pg.reload(); said_el(pg).first.wait_for()
    check('FIRST-195（无 queued 更老宿主）：刷新后仍在且不画撤回',
          until(pg, lambda: MSG_OLDER in dock_text(pg) and rec_btns(pg).count() == 0),
          [dock_text(pg), rec_btns(pg).count()])
    ctl(legacyQueued=[OLD_ID, None], clearHeld=OLD_ID, row=['乙', OLD_ID, {'status': 'idle'}])

    # —— 6d) FIRST-192：三种混排（无 said 有字、无 said 无字、非本人有 said、本人有 said）次序不乱、总数算全、只给本人画撤回 ——
    ctl(clearHeld=CODEX_ID)
    now_ms = round(time.time() * 1000)
    ctl(injectQueued=[CODEX_ID, [
        {'text': '窗里手打的第一句', 'at': now_ms - 3000},
        {'at': now_ms - 2000},
        {'said': 'other-person-said-9', 'at': now_ms - 1000},
    ]])
    open_session(pg, CODEX_ID)
    report(pg, CODEX_ID, state='working', can=['read', 'say', 'steer', 'queue', 'stop', 'recall'], cannot=None)
    if picked(pg) != '排在后面':
        how(pg).get_by_text('排在后面', exact=True).click()
    MSG_MIX_OWN = send_text(pg, '本人排在第四句')
    check('FIRST-192：三种混排折叠标题数进全部 4 句',
          until(pg, lambda: any('排着 4 句' in t for t in T(pg, 'seat-conversation-queue-toggle').all_inner_texts())),
          T(pg, 'seat-conversation-queue-toggle').all_inner_texts())
    T(pg, 'seat-conversation-queue-toggle').click()
    check('FIRST-192：三种混排按次序显示，无 said/非本人不画撤回且不露他人原话，仅本人有撤回',
          until(pg, lambda: q_texts(pg) == ['窗里手打的第一句', '在它窗口里打的一句', '别人说的一句', MSG_MIX_OWN] and rec_btns(pg).count() == 1),
          [q_texts(pg), rec_btns(pg).count()])
    ctl(clearHeld=CODEX_ID)

    # —— 6e) 0.8.44：属主的一句 + 定时提醒的一句 + 别的会话的一句排在一起，只有他那句有撤回，另两句写出是谁且带 cut 加省略号 ——
    now_ms2 = round(time.time() * 1000)
    ctl(injectQueued=[CODEX_ID, [
        {'text': '每小时核对一次备件库存', 'at': now_ms2 - 2000, 'from': {'kind': 'schedule'}},
        {'text': '请复核这批出库单号是否齐备', 'at': now_ms2 - 1000, 'cut': True, 'from': {'kind': 'a2a', 'name': '对账席'}},
    ]])
    open_session(pg, CODEX_ID)
    report(pg, CODEX_ID, state='working', can=['read', 'say', 'steer', 'queue', 'stop', 'recall'], cannot=None)
    if picked(pg) != '排在后面':
        how(pg).get_by_text('排在后面', exact=True).click()
    MSG_0844_OWN = send_text(pg, '先把三号台账核完再汇报')
    check('0.8.44：他的一句与定时、别的会话排在一起，折叠标题数进全部 3 句',
          until(pg, lambda: any('排着 3 句' in t for t in T(pg, 'seat-conversation-queue-toggle').all_inner_texts())),
          T(pg, 'seat-conversation-queue-toggle').all_inner_texts())
    T(pg, 'seat-conversation-queue-toggle').click()
    check('0.8.44：定时与别的会话写出是谁且带 cut 末尾加省略号，只有他那句有「撤回」按钮',
          until(pg, lambda: q_texts(pg) == [
              '定时提醒：每小时核对一次备件库存',
              '对账席发来的：请复核这批出库单号是否齐备…',
              MSG_0844_OWN,
          ] and rec_btns(pg).count() == 1
            and q_items(pg).nth(0).get_by_test_id('seat-conversation-recall').count() == 0
            and q_items(pg).nth(1).get_by_test_id('seat-conversation-recall').count() == 0
            and q_items(pg).nth(2).get_by_test_id('seat-conversation-recall').count() == 1),
          [q_texts(pg), rec_btns(pg).count()])
    shot(pg, 'recall-from-mix_1366x768.png')
    mix_pale = pale_in_both(pg, '[data-queue-dock]', shot=os.path.join(SHOT_DIR, 'recall-from-mix-dark_1366x768.png') if SHOT_DIR else None)
    check('0.8.44：混排队列在浅深色下字色对比达标', mix_pale == [], mix_pale)
    ctl(clearHeld=CODEX_ID)

    # —— 7) 两档视口 + 减少动效 + 浅深色对比度 + 鼠标可点面积 + 零横滚 ——
    WIDE = "() => [...document.querySelectorAll('.wm-main, .wm-ss-chat, [data-composer-card], [data-queue-dock]')].every((e) => e.scrollWidth <= e.clientWidth)"
    for w, h, red in [(1366, 768, False), (1093, 614, True)]:
        ctl(allow=True)
        vp = mk_page(cfg['owner'], w, h, reduced=red)
        open_session(vp, PI_ID)
        report(vp, PI_ID, can=['read', 'say', 'steer', 'queue', 'stop', 'recall'])
        M_VP = send_text(vp, f'视口测试-{w}x{h}')
        until(vp, lambda: q_texts(vp) == [M_VP] and rec_btns(vp).count() == 1)
        if w == 1093:
            shot(vp, 'recall-queued-reduced_1093x614.png')
        small = vp.evaluate(SMALL, '[data-queue-dock]')
        pale = pale_in_both(vp, '[data-queue-dock]')
        wide = vp.evaluate(WIDE)
        rec_btns(vp).first.click()
        restored = until(vp, lambda: q_items(vp).count() == 0 and vp.locator('[data-composer-input]').first.inner_text().strip() == M_VP)
        check(f'{w}×{h}（reduced={red}）：排队与撤回按钮 >=32px、浅深色对比达标、无横滚、纯鼠标走通',
              small == [] and pale == [] and wide and restored and not vp.errors,
              [small, pale, wide, restored, vp.errors])
        vp.context.close()

    check('无脚本报错且零外联请求', not pg.errors and outside == [], [pg.errors, outside])
    pg.context.close()
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nsession-recall-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
