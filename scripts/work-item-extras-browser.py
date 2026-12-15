"""事项的期限和附件浏览器回归（接口照阶段七 claude/stage7-arrange-due-attach）；由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
事项详情、改期限、传附件、安排都用合成的应答（page.route 截下）：
  · 详情：有期限写日期和离今天多远；过期照服务端的 overdue 标「已过期」；期限是 null 写「不限」；没有 due 这个键（旧服务端）不画这一行；
  · 附件：右栏「附件 N」，文件名取回、写大小；外链不出现；
  · 改期限：照服务端的 can.due 给「改」；保存发 POST /due { due }，清掉发 { due: null }；结束了的事项、不是建立人都没有「改」；被拒说服务端的说法；
  · 优先级（#941 第 1a 步）：摘要里「优先级」一行；照服务端的 can.priority 给「改」，保存发 POST /priority { priority }；被拒说服务端的说法；没有 priority 这个键不画；
  · 安排一件事：选文件就传（PUT /api/work-items/attachments/<名字>，原始字节、带摘要头），传上的写大小、没传上的写原因、能去掉；安排时带 attachments:[id]。
  · #1087 系统审计：批量收口／撤销收口显示中文事实名和已有中文原因，其余事实与未知事实回落不变；只读展示不新增操作。
数据全是合成的。"""
import json, re, sys
from datetime import date, datetime, timedelta, timezone
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

def soft(fn):
    """等条件成立；等不到不在这里抛错，照常往下，由后面原来的断言报（带着当时的值）"""
    try: fn()
    except PWTimeout: pass
def until(pg, pred, timeout=10000):
    """等测试这边记下的状态（请求日志）满足 pred：每 20 毫秒看一次，期间照常处理截下的请求；到点就停，不抛错"""
    for _ in range(timeout // 20):
        if pred(): return
        pg.wait_for_timeout(20)
def notice(pg, text):
    """等某句提示出现"""
    soft(lambda: pg.locator('.ant-message-notice', has_text=text).first.wait_for(timeout=10000))
# 选好日期：「保存」可点了（选的日期进了状态）
PICKED = "() => { const s = document.querySelector('[data-testid=work-item-due-save]'); return !!s && !s.disabled; }"

def item(i, state='progress', can_due=True, **extra):
    base = {'id': f'wi-syn-{i}', 'title': f'合成事项 {i}', 'state': state, 'created_by': 'user:syn-a', 'creator_principal': 'user:syn-a', 'created_at': '2026-11-10 08:00:00', 'updated_at': '2026-11-12 08:00:00',
            'source_kind': 'arrange', 'source_ref': '', 'target_team': '', 'seat': '', 'eval': '', 'eval_reason': '', 'progress_summary': '', 'receipt_outcome': '', 'object': '', 'phase': '', 'open_asks': '', 'outputs': '', 'evidence': ''}
    # 和 #733 一样：due / overdue / attachments 在详情应答的最外层，和 item 平级；item 里只有 due_at
    top = {k: extra.pop(k) for k in ('due', 'overdue', 'attachments') if k in extra}
    if top.get('due'): base['due_at'] = top['due'] + 'T00:00:00.000Z'
    base.update(extra)
    return {'item': base, **top, 'log': [], 'messages': [], 'unread': 0, 'progress': None, 'can': {'release': False, 'answer': False, 'verify': False, 'due': can_due and state not in ('done', 'failed', 'dropped', 'cancelled')}, 'turn': {'release': False, 'answer': False, 'verify': False}, 'creator': {'principal': 'user:syn-a', 'display_name': '合成甲'}}
ATT = [{'id': 11, 'name': '合成报价单.xlsx', 'size': 23456, 'mime': 'application/vnd.ms-excel', 'sha256': 'ab', 'url': '/api/work-items/wi-syn-1/attachments/11'},
       {'id': 12, 'name': '合成外链.pdf', 'size': 10, 'mime': 'application/pdf', 'sha256': 'cd', 'url': 'https://example.invalid/a.pdf'},
       {'id': 13, 'name': '合成图片.png', 'size': None, 'mime': 'image/png', 'sha256': 'ef', 'url': '/api/work-items/wi-syn-1/attachments/13'}]
DETAILS = {'1': item(1, due='2099-12-31', overdue=False, attachments=ATT), '2': item(2, can_due=False), '3': item(3, due='2026-01-02', overdue=True),
           '4': item(4, due=None, overdue=False), '5': item(5, state='done', due='2026-01-02', overdue=False), '6': item(6, can_due=False, due='2099-12-31', overdue=False)}
# 优先级（#941 第 1a 步）：7 能改（P1）、8 不能改（P0）、9 能改但服务端会拒（404）
def with_priority(d, pr, can):
    d = dict(d); d['priority'] = pr; d['can'] = {**d['can'], 'priority': can}; return d
DETAILS.update({'7': with_priority(item(7), 'P1', True), '8': with_priority(item(8), 'P0', False), '9': with_priority(item(9), 'P2', True)})
# #1091：期限 7 天前、对方 1 天前放弃（终态，服务端给 overdue=false）——详情要同时写过期天数和放弃时间
DUE7 = (date.today() - timedelta(days=7)).isoformat()
DROPPED_AT = (datetime.now(timezone.utc) - timedelta(days=1, hours=1)).strftime('%Y-%m-%d %H:%M:%S')
DETAILS['10'] = item(10, state='dropped', due=DUE7, overdue=False, updated_at=DROPPED_AT)
# #1087：按后端 #1177 契约造只读日志；不是调用离线服务或普通 Fact 写入口。
DETAILS['11'] = item(11, state='draft', can_due=False, source_kind='app-data')
def audit_row(seq, fact, before, after, detail):
    return {'seq': seq, 'item_id': 'wi-syn-11', 'fact': fact, 'fact_source': 'market:app-data-closure', 'fact_id': f'syn-batch:{seq}',
            'from_state': before, 'to_state': after, 'actor': 'market', 'detail': json.dumps(detail, ensure_ascii=False), 'at': f'2026-11-30 08:00:0{seq}', 'rejected': ''}
DETAILS['11']['log'] = [
    audit_row(1, 'create', '', 'draft', {}),
    audit_row(2, 'batch-close', 'draft', 'dropped', {'batch': 'syn-batch', 'reason': '只通知事件，按 #1087 收口'}),
    audit_row(3, 'batch-undo', 'dropped', 'draft', {'batch': 'syn-batch', 'reason': '撤销 #1087 批次收口'}),
    audit_row(4, 'note', 'draft', 'draft', {'reason': '普通备注原文'}),
    audit_row(5, 'future-ui-fact', 'draft', 'draft', {}),
]
DETAILS['12'] = {**item(12, state='held', created_via='assistant'), 'can_withdraw_delegated': True}
DETAILS['13'] = item(13, state='held', created_via='assistant')
DETAIL = re.compile(r'/api/work-items/wi-syn-(\d+)$')
withdrawals = []


def on_withdraw(route):
    withdrawals.append((route.request.method, route.request.url, json.loads(route.request.post_data or '{}')))
    if len(withdrawals) == 1:
        route.fulfill(status=409, json={'message': '合成·事项已开始派发'})
    else:
        DETAILS['12']['item']['state'] = 'cancelled'
        DETAILS['12']['can_withdraw_delegated'] = False
        route.fulfill(json={'withdrawn': True, 'state': 'cancelled'})

prio_posts = []
def on_priority(route):
    body = json.loads(route.request.post_data or '{}'); prio_posts.append(body)
    if route.request.url.endswith('wi-syn-9/priority'):
        return route.fulfill(status=403, content_type='application/json', body=json.dumps({'error': 'work_item_priority_not_yours'}))
    route.fulfill(status=200, content_type='application/json', body=json.dumps({'item_id': 'wi-syn-7', 'priority': body.get('priority'), 'from': 'P1', 'changed': True, 'as': 'creator'}))
due_posts = []
# 改期限的应答（#773）：notified 是告诉了几个在办的席位，pending_release 是还有没派出去的（等放行或排队）
DUE_REPLY = {'notified': 1, 'pending_release': False}
def on_due(route):
    body = json.loads(route.request.post_data or '{}'); due_posts.append(body)
    if DETAIL.search(route.request.url.replace('/due', '')) and route.request.url.endswith('wi-syn-4/due'):
        return route.fulfill(status=404, content_type='application/json', body=json.dumps({'error': 'work_item_not_found'}))
    route.fulfill(status=200, content_type='application/json', body=json.dumps({'item_id': 'wi-syn-1', 'due': body.get('due'), 'overdue': False, **DUE_REPLY}))

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1440, 'height': 900}); pg.set_default_timeout(10000)
    pg.route(DETAIL, lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(DETAILS[DETAIL.search(r.request.url).group(1)])))
    pg.route(re.compile(r'/api/work-items/wi-syn-\d+/due$'), on_due)
    pg.route(re.compile(r'/api/work-items/wi-syn-\d+/priority$'), on_priority)
    pg.route(re.compile(r'/api/work-items/wi-syn-\d+/withdraw$'), on_withdraw)
    def open_item(i):
        # 期限、附件和摘要卡片来自同一次详情应答、同一次渲染：摘要卡片出来了，它们就都画好了。
        # 后面「没有改」「不画期限、没有附件卡片」这几条证明「没有」的，也以此为准
        pg.goto(M + f'/work-items/wi-syn-{i}'); pg.wait_for_selector('[data-testid=work-item-summary]')
    open_item(13)
    trigger = pg.get_by_test_id('work-item-withdraw-open')
    confirm = pg.get_by_role('dialog', name='撤回这件事项？')
    check('服务端未给撤回权，助理代建事项也没有撤回入口', trigger.count() == 0)
    open_item(12)
    trigger.click(); confirm.wait_for()
    confirm.get_by_role('button', name=re.compile(r'^取\s*消$')).click(); confirm.wait_for(state='hidden')
    check('撤回确认取消后关闭，未发写请求', not withdrawals)
    trigger.click(); confirm.wait_for()
    confirm.get_by_test_id('work-item-withdraw-submit').click(); confirm.wait_for(state='hidden')
    error = pg.locator('.ant-message-notice', has_text='合成·事项已开始派发')
    error.first.wait_for()
    check('服务端拒绝时显示原提示，回读后仍可操作', len(withdrawals) == 1 and trigger.is_visible())
    trigger.click(); confirm.wait_for()
    confirm.get_by_test_id('work-item-withdraw-submit').click(); confirm.wait_for(state='hidden')
    pg.locator('.ant-message-notice', has_text='事项已撤回').first.wait_for()
    pg.get_by_test_id('work-item-summary').get_by_text('已撤回', exact=True).wait_for()
    check('确认每次仅发一次请求，成功后回读并收起撤回入口',
          withdrawals == [('POST', M + '/api/work-items/wi-syn-12/withdraw', {})] * 2 and trigger.count() == 0, withdrawals)
    open_item(11)
    rows = pg.get_by_test_id('timeline-row')
    labels = [row.locator('strong').first.inner_text() for row in rows.all()]
    texts = rows.all_inner_texts()
    check('#1087 时间线：批量收口／撤销收口译成中文，普通与未知事实不变', labels == ['建立', '批量收口', '撤销收口', '备注', 'future-ui-fact'], labels)
    check('#1087 时间线：沿现 describe 显示两条中文 reason，不展示内部事实码或批次字段', len(texts) == 5 and '只通知事件，按 #1087 收口' in texts[1] and '撤销 #1087 批次收口' in texts[2] and 'batch-close' not in texts[1] and 'batch-undo' not in texts[2] and 'syn-batch' not in texts[1] + texts[2], texts)
    check('#1087 只是事实展示：普通备注保留，不新增收口按钮或写请求', len(texts) == 5 and '普通备注原文' in texts[3] and pg.get_by_role('button', name='批量收口', exact=True).count() == 0 and not due_posts and not prio_posts)
    open_item(1)
    due = pg.locator('[data-testid=work-item-due]')
    check('有期限：摘要里「期限」一行，日期加离今天多远；没过期不标', due.inner_text().startswith('2099-12-31（还有') and pg.locator('[data-testid=work-item-overdue]').count() == 0, due.all_inner_texts())
    card = pg.locator('[data-testid=work-item-attachments]')
    names = card.locator('a').all_inner_texts() if card.count() else []
    check('附件：「附件 2」，只列本站链接的两个，外链那个不出现；有大小的写大小', card.count() == 1 and card.locator('.ant-card-head-title').inner_text().strip() == '附件 2' and names == ['合成报价单.xlsx', '合成图片.png'] and '23 KB' in card.inner_text(), names)
    check('附件链接是服务端给的 /api/work-items/<事项>/attachments/<附件>', [card.locator('a').nth(i).get_attribute('href') for i in range(card.locator('a').count())] == ['/api/work-items/wi-syn-1/attachments/11', '/api/work-items/wi-syn-1/attachments/13'])
    # 建立人改期限
    edit = pg.locator('[data-testid=work-item-due-edit]')
    check('建立人：期限后面有「改」', edit.count() == 1 and edit.inner_text().strip() == '改')
    edit.click(); pg.wait_for_selector('[data-testid=work-item-due-editor]')
    inp = pg.locator('[data-testid=work-item-due-editor] input'); inp.click(); inp.fill('2099-12-01'); inp.press('Enter')
    soft(lambda: pg.wait_for_function(PICKED, timeout=10000))
    n = len(due_posts); pg.locator('[data-testid=work-item-due-save]').click()
    until(pg, lambda: len(due_posts) > n); notice(pg, '已告诉在办的席位')
    check('保存：发 POST /due { due: 新日期 }，提示里说已告诉在办的席位', due_posts[-1:] == [{'due': '2099-12-01'}] and pg.locator('.ant-message-notice', has_text='已告诉在办的席位').count() >= 1, due_posts)
    # 等放行（或已放行、排队还没发出）时改：notified 0、pending_release 真——不说「已告诉」，说派出时带上
    DUE_REPLY.update(notified=0, pending_release=True)
    edit.click(); pg.wait_for_selector('[data-testid=work-item-due-clear]')
    n = len(due_posts); pg.locator('[data-testid=work-item-due-clear]').click()
    until(pg, lambda: len(due_posts) > n); notice(pg, '期限清掉了，派出时按不限期发')
    check('清掉期限：发 { due: null }', due_posts[-1:] == [{'due': None}], due_posts)
    msgs = pg.locator('.ant-message-notice').all_inner_texts()
    check('还没派出（pending_release 真、notified 0）：提示「期限清掉了，派出时按不限期发」，不说「已告诉在办的席位」', any(m.strip() == '期限清掉了，派出时按不限期发' for m in msgs) and not any(m.startswith('期限清掉了') and '已告诉' in m for m in msgs), msgs)
    DUE_REPLY.update(notified=2, pending_release=True)
    edit.click(); pg.wait_for_selector('[data-testid=work-item-due-editor]')
    inp = pg.locator('[data-testid=work-item-due-editor] input'); inp.click(); inp.fill('2099-11-30'); inp.press('Enter')
    soft(lambda: pg.wait_for_function(PICKED, timeout=10000))
    n = len(due_posts); pg.locator('[data-testid=work-item-due-save]').click()
    until(pg, lambda: len(due_posts) > n); notice(pg, '期限改成 2099-11-30；已告诉在办的席位，还没派出的派出时会带上新期限')
    msgs = pg.locator('.ant-message-notice').all_inner_texts()
    check('一部分已告诉、一部分还没派出（两个都有）：合成一句说清', any(m.strip() == '期限改成 2099-11-30；已告诉在办的席位，还没派出的派出时会带上新期限' for m in msgs), msgs)
    DUE_REPLY.update(notified=1, pending_release=False)
    open_item(3)
    # #1091：过期那一行写「已过期 N 天（期限 MM-DD）」，不再只是一个「已过期」标签
    ov = pg.locator('[data-testid=work-item-overdue]')
    check('过期了：照服务端的 overdue 写「已过期…（期限 …）」', ov.count() == 1 and ov.inner_text().strip().startswith('已过期') and '（期限 ' in ov.inner_text(), ov.all_inner_texts())
    open_item(4)
    check('期限是 null：写「不限」，建立人能「加一个」', pg.locator('[data-testid=work-item-due]').inner_text().strip() == '不限' and pg.locator('[data-testid=work-item-due-edit]').inner_text().strip() == '加一个')
    pg.locator('[data-testid=work-item-due-edit]').click(); inp = pg.locator('[data-testid=work-item-due-editor] input'); inp.click(); inp.fill('2099-01-01'); inp.press('Enter')
    soft(lambda: pg.wait_for_function(PICKED, timeout=10000))
    n = len(due_posts); pg.locator('[data-testid=work-item-due-save]').click()
    until(pg, lambda: len(due_posts) > n); notice(pg, '只有建立人能改期限')
    check('改期限被拒（404）：说只有建立人能改', pg.locator('.ant-message-notice', has_text='只有建立人能改期限').count() >= 1)
    open_item(5)
    check('事项结束了：期限照写，没有「改」', pg.locator('[data-testid=work-item-due]').count() == 1 and pg.locator('[data-testid=work-item-due-edit]').count() == 0)
    open_item(10)
    ended = pg.locator('[data-testid=work-item-ended]'); ov = pg.locator('[data-testid=work-item-overdue]')
    check('#1091 期限过了、对方放弃：标题旁写「对方 1 天前放弃」，期限写「已过期 7 天（期限 MM-DD）」，两者都在', ended.count() == 1 and ended.inner_text().strip() == '对方 1 天前放弃'
          and ov.count() == 1 and ov.inner_text().strip() == f'已过期 7 天（期限 {DUE7[5:]}）', (ended.all_inner_texts(), ov.all_inner_texts()))
    open_item(6)
    check('服务端说不能改（can.due 为假：不是建立人，或管理员）：期限照写，没有「改」', pg.locator('[data-testid=work-item-due]').count() == 1 and pg.locator('[data-testid=work-item-due-edit]').count() == 0)
    # 优先级（#941 第 1a 步）
    open_item(7)
    pr = pg.locator('[data-testid=work-item-priority]')
    check('优先级：摘要里「优先级」一行写几级；能改的有「改」', pr.count() == 1 and pr.inner_text().strip() == 'P1' and pg.locator('[data-testid=work-item-priority-edit]').inner_text().strip() == '改')
    pg.locator('[data-testid=work-item-priority-edit]').click(); pg.wait_for_selector('[data-testid=work-item-priority-editor]')
    check('优先级：没选别的，「保存」不能点', pg.locator('[data-testid=work-item-priority-save]').is_disabled())
    pg.locator('[data-testid=work-item-priority-pick] label', has_text='P3').click()
    n = len(prio_posts); pg.locator('[data-testid=work-item-priority-save]').click()
    until(pg, lambda: len(prio_posts) > n); notice(pg, '优先级改成 P3')
    check('优先级：保存发 POST /priority { priority }，提示改成几级', prio_posts[-1:] == [{'priority': 'P3'}] and pg.locator('.ant-message-notice', has_text='优先级改成 P3').count() >= 1, prio_posts)
    open_item(9)
    pg.locator('[data-testid=work-item-priority-edit]').click(); pg.wait_for_selector('[data-testid=work-item-priority-editor]')
    pg.locator('[data-testid=work-item-priority-pick] label', has_text='P0').click()
    n = len(prio_posts); pg.locator('[data-testid=work-item-priority-save]').click()
    until(pg, lambda: len(prio_posts) > n); notice(pg, '只有建立人或管理层能改优先级')
    check('优先级：被拒（403）说只有建立人或管理层能改', pg.locator('.ant-message-notice', has_text='只有建立人或管理层能改优先级').count() >= 1)
    open_item(8)
    check('优先级：服务端说不能改（can.priority 为假）：照写几级，没有「改」', pg.locator('[data-testid=work-item-priority]').inner_text().strip() == 'P0' and pg.locator('[data-testid=work-item-priority-edit]').count() == 0)
    open_item(2)
    check('优先级：旧服务端没有 priority 这个键：不画这一行', pg.locator('[data-testid=work-item-priority-line]').count() == 0)
    summary = pg.locator('[data-testid=work-item-summary]').inner_text()
    check('旧服务端（没有 due 这个键）：不画期限、不写「不限」，没有附件卡片', pg.locator('[data-testid=work-item-due]').count() == 0 and '期限' not in summary and '不限' not in summary and pg.locator('[data-testid=work-item-attachments]').count() == 0, summary)

    # 安排一件事：传附件、带着 id 安排
    uploads, posted, accepted = [], [], []
    def on_upload(route):
        name = route.request.url.rsplit('/', 1)[1]
        h = route.request.headers
        uploads.append((name, h.get('content-type', ''), h.get('x-content-sha256', ''), len(route.request.post_data_buffer or b'')))
        if 'big' in name: return route.fulfill(status=413, content_type='application/json', body=json.dumps({'error': 'attachment_too_large', 'max_bytes': 104857600}))
        # The id counts accepted uploads only. The page sends both files at once, so counting every request (len(uploads)) gave the
        # small file id 2 whenever big.bin's request arrived first, and the arrange check below failed at random on CI.
        accepted.append(name)
        route.fulfill(status=201, content_type='application/json', body=json.dumps({'id': len(accepted), 'name': name, 'mime': 'text/plain', 'size': 5, 'sha256': 'x', 'integrity': 'sha256-verified'}))
    pg.route(re.compile(r'/api/work-items/attachments/[^/]+$'), on_upload)
    pg.route(re.compile(r'/api/work-items/teams$'), lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'teams': [{'team': 'syn/canvas/syn-team', 'name': '合成团队'}]})))
    def on_post(route):
        if route.request.method != 'POST': return route.continue_()
        posted.append(json.loads(route.request.post_data or '{}'))
        route.fulfill(status=201, content_type='application/json', body=json.dumps({'item_id': 'wi-syn-1', 'event_id': 'e1', 'state': 'held'}))
    pg.route(re.compile(r'/api/work-items$'), on_post)
    pg.goto(M + '/'); pg.wait_for_load_state('networkidle'); pg.locator('[data-testid=arrange-open]').first.evaluate('e => e.click()')
    pg.wait_for_selector('[data-testid=arrange-attachments]')
    files = pg.locator('[data-testid=arrange-attachments] input[type=file]')
    files.set_input_files([{'name': '合成说明.txt', 'mimeType': 'text/plain', 'buffer': b'hello'}, {'name': 'big.bin', 'mimeType': 'application/octet-stream', 'buffer': b'12345'}])
    pg.wait_for_function("() => [...document.querySelectorAll('[data-testid=arrange-attach]')].every(e => e.dataset.state !== 'uploading') && document.querySelectorAll('[data-testid=arrange-attach]').length === 2")
    rows = pg.locator('[data-testid=arrange-attach]')
    states = [rows.nth(i).get_attribute('data-state') for i in range(rows.count())]
    up = [u for u in uploads if 'txt' in u[0] or '%' in u[0]]
    check('选了就传：PUT 到 /attachments/<文件名（编码过）>，原始字节（一律 application/octet-stream，免得服务端的解析器先读走）、带 64 位十六进制摘要头', len(uploads) == 2 and all(u[1] == 'application/octet-stream' for u in uploads) and any( re.fullmatch(r'[0-9a-f]{64}', u[2] or '') and u[3] == 5 for u in uploads), uploads)
    check('传上的写大小、没传上的写原因（413 说 100 MB）', sorted(states) == ['done', 'error'] and '100 MB' in rows.filter(has_text='big.bin').inner_text(), (states, rows.all_inner_texts()))
    rows.filter(has_text='big.bin').get_by_role('button', name=re.compile('去掉')).click()
    check('没传上的能去掉', pg.locator('[data-testid=arrange-attach]').count() == 1)
    pg.locator('[data-testid=arrange-form] .ant-select').first.click(); pg.locator('.ant-select-item-option', has_text='合成团队').click()
    pg.get_by_placeholder('一句话说清是什么事').fill('合成：带附件的一件事')
    pg.locator('[data-testid=arrange-form] textarea').nth(0).fill('合成：要做什么')
    pg.locator('[data-testid=arrange-form] textarea').nth(1).fill('合成：交什么')
    pg.locator('[data-testid=arrange-submit]').evaluate('e => e.click()')
    until(pg, lambda: posted)  # 等截下安排的 POST
    check('安排：请求体带 attachments:[传上的那个 id]，没传上的不带', posted and posted[-1].get('attachments') == [1], posted)
    b.close()

print(f'work-item-extras-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
