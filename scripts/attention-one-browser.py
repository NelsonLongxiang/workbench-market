"""「等你拍板」一次处理一条（/attention?view=one，docs/attention-first-pass.md 第 3 节方案 B，#1588 T4 片 2）浏览器回归；
由 scripts/sider-menu-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。「关注」和事项详情用合成的应答（page.route 截下），核对：
  · 左边清单只列轮到你、能当场办的：行数和侧栏角标是同一个数，没有驾驶舱那句「还没按这个驾驶舱筛」；
  · 宽屏进来自动选第一条，选中的写进地址（item）；右边是这一条的答法和时间线；上下键换条；
  · 在右边办完一条：它从清单消失，自动选下一条，角标少一；刷新后还是选着同一条；切回「卡片」时地址里是 view=cards、不留 item，刷新还是卡片；不带参数打开就是一次处理一条（12-19 起的默认）；
  · 没有轮到你的：不摆两个空框，只说一句；报告治理等确认的件默认打开就看得见、当场能办，报告模板的复核在右边直接交，两样都算进角标和全景；别处还有的写出条数、给去「卡片」的按钮；办完最后一条也换成这一句；
  · 有清单、有卡片时每个能点的都点得中（不小于 32 见方）：每页的常规检查（test:ui）用的是空数据，量不到这些；
  · 390 宽：先只看清单、不自动进详情；点一行进详情（清单藏起），「返回清单」回到清单，选中的那行还在、焦点回到它；换成卡片，一行一张。
配置里带 shots 目录时，另按模板三档视口截图（本机看样子用，CI 不传）。数据全是合成的。"""
import json, re, sys
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SHOTS = cfg.get('shots')
MOUSE = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()  # 量鼠标真点得中的范围，返回小于 32 见方的
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def soft(fn):
    """等条件成立；等不到不在这里抛错，照常往下，由后面的断言报（带着当时的值）"""
    try: fn()
    except PWTimeout: pass
def until(pg, pred, timeout=10000):
    for _ in range(timeout // 20):
        if pred(): return
        pg.wait_for_timeout(20)

def acc(i, mine=True):
    return {'source': 'work-items', 'source_id': f'wi-syn-{i}', 'category': 'accept', 'title': f'合成事项 {i}：核对一批到货数量', 'waiting_for': 'person:syn-c', 'waiting_for_name': '合成建立人',
            'since': f'2026-11-12T0{i % 10}:00:00Z', 'answers': ['verify', 'return'], 'object': '', 'phase': '', 'link': f'/work-items/wi-syn-{i}', 'mine': mine,
            'creator': {'principal': 'user:syn-c', 'display_name': '合成建立人'}}
GRANT = {'source': 'relation-proposals', 'source_id': '9001', 'category': 'grant', 'title': '合成：关系的提议', 'waiting_for': 'person:x', 'waiting_for_name': '合成同事甲',
         'since': '2026-11-12T00:00:00Z', 'answers': ['approve', 'reject'], 'object': '', 'phase': '', 'link': '/team', 'mine': True,
         'answer_via': {'method': 'POST', 'path': '/api/relations/proposals/9001/approve', 'answers': {'approve': {'body': {}}}}}
ITEMS = [acc(i) for i in range(1, 7)] + [acc(20, mine=False), GRANT]
MINE_N = 7  # 6 条轮到你的验收 + 1 条核准；别人的那条（wi-syn-20）不进清单
state = {'items': list(ITEMS)}
reads = []
def attention(route, *_):
    reads.append(route.request.url)
    route.fulfill(status=200, content_type='application/json', body=json.dumps({'items': state['items'], 'counts': {'total': len(state['items'])}, 'sources': {}}))
def detail(route, *_):
    i = re.search(r'wi-syn-(\d+)$', route.request.url).group(1)
    body = {'item': {'id': f'wi-syn-{i}', 'title': f'合成事项 {i}：核对一批到货数量', 'state': 'ready', 'seat': ''},
            'log': [{'seq': 1, 'fact': 'create', 'fact_source': 'arrange', 'fact_id': '', 'from_state': '', 'to_state': 'draft', 'actor': 'user:syn-c', 'detail': '{}', 'at': '2026-11-12 01:00:00', 'rejected': ''},
                    {'seq': 2, 'fact': 'receipt', 'fact_source': 'a2a', 'fact_id': '', 'from_state': 'progress', 'to_state': 'ready', 'actor': 'receiver:syn', 'detail': '{}', 'at': '2026-11-12 02:00:00', 'rejected': ''}]}
    route.fulfill(status=200, content_type='application/json', body=json.dumps(body))
decided = []
def decision(route, *_):
    i = re.search(r'wi-syn-(\d+)/decision$', route.request.url).group(1)
    decided.append(i)
    state['items'] = [x for x in state['items'] if x['source_id'] != f'wi-syn-{i}']
    route.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True}))
def page(b, w, h):
    pg = b.new_page(viewport={'width': w, 'height': h}); pg.set_default_timeout(10000)
    pg.route(re.compile(r'/api/attention(\?|$)'), attention)
    pg.route(re.compile(r'/api/work-items/wi-syn-\d+$'), detail)
    pg.route(re.compile(r'/api/work-items/wi-syn-\d+/decision$'), decision)
    return pg
def selected(pg):
    return pg.evaluate("() => [...document.querySelectorAll('[data-testid=ck-row][aria-current=true]')].map(e => e.dataset.key)")
def shot(pg, name):
    if SHOTS: pg.wait_for_timeout(300); pg.screenshot(path=f'{SHOTS}/{name}.png', full_page=True)

with sync_playwright() as p:
    b = p.chromium.launch()
    # 宽屏（模板的 desktop 档 1366×768）
    pg = page(b, 1366, 768)
    pg.goto(M + '/attention?view=one'); pg.wait_for_selector('[data-testid=ck-row]')
    soft(lambda: pg.wait_for_function("() => !!document.querySelector('[data-testid=ck-row][aria-current=true]') && !!document.querySelector('[data-testid=ck-process-timeline]')", timeout=10000))
    rows = pg.locator('[data-testid=attention-one] [data-testid=ck-row]')
    nav = pg.locator('[data-testid=nav-pending]')
    check('清单只列轮到你、能当场办的：行数和侧栏角标同一个数，别人的事不进来，没有驾驶舱那句范围说明',
          rows.count() == MINE_N and nav.count() == 1 and nav.inner_text().strip() == str(MINE_N)
          and pg.locator('[data-testid=ck-row][data-key="work-items:wi-syn-20"]').count() == 0 and pg.locator('[data-testid=ck-attention-scope]').count() == 0,
          (rows.count(), nav.all_inner_texts()))
    check('「关注」只读一次：菜单的角标、总结句、左边的清单用同一份，说法不会打架', len(reads) == 1, reads)
    check('宽屏进来自动选第一条（等得最久的那条），地址里写着它；右边是它的答法和时间线',
          selected(pg) == ['work-items:wi-syn-1'] and 'item=work-items%3Awi-syn-1' in pg.url
          and '合成事项 1' in pg.locator('[data-testid=ck-process-answer]').inner_text() and pg.locator('[data-testid=ck-process-timeline]').count() == 1,
          (selected(pg), pg.url))
    small = pg.evaluate(MOUSE, '.wm-main'); check('一次处理一条：清单、答法、「看详情」都不小于 32 见方', small == [], small)
    shot(pg, 'one-desktop')
    pg.locator('[data-testid=ck-row][data-key="work-items:wi-syn-1"]').focus()
    pg.keyboard.press('ArrowDown')
    soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=ck-row][aria-current=true]')?.dataset.key === 'work-items:wi-syn-2' && location.search.includes('wi-syn-2')", timeout=10000))
    check('下键换到下一条：选中、地址、焦点一起走', selected(pg) == ['work-items:wi-syn-2'] and 'wi-syn-2' in pg.url
          and pg.evaluate("() => document.activeElement?.dataset?.key") == 'work-items:wi-syn-2', (selected(pg), pg.url))
    pg.keyboard.press('ArrowUp')
    soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=ck-row][aria-current=true]')?.dataset.key === 'work-items:wi-syn-1'", timeout=10000))
    check('上键换回上一条；到头不绕', selected(pg) == ['work-items:wi-syn-1'] and (pg.keyboard.press('ArrowUp') or True) and selected(pg) == ['work-items:wi-syn-1'], selected(pg))
    pg.keyboard.press('ArrowDown')
    soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=ck-row][aria-current=true]')?.dataset.key === 'work-items:wi-syn-2' && !!document.querySelector('[data-testid=ck-process-timeline]')", timeout=10000))
    # 在右边办完选中的这一条：它从清单消失，自动选下一条（wi-syn-3），角标少一
    proc = pg.locator('[data-testid=ck-process]')
    proc.get_by_role('button', name=re.compile('验收\\s*通过')).click()
    confirm = pg.locator('[role=dialog]:visible [data-testid=decision-action-confirm-submit], [data-testid=decision-confirm]')
    until(pg, lambda: confirm.count() > 0 or decided)
    if confirm.count(): confirm.first.click()
    soft(lambda: pg.wait_for_function("() => !document.querySelector('[data-testid=ck-row][data-key=\"work-items:wi-syn-2\"]') && document.querySelector('[data-testid=ck-row][aria-current=true]')?.dataset.key === 'work-items:wi-syn-3'", timeout=10000))
    soft(lambda: pg.wait_for_function(f"() => document.querySelector('[data-testid=nav-pending]')?.textContent.trim() === '{MINE_N - 1}'", timeout=10000))
    check('办完一条：发到这件事项的决定入口；它从清单消失，自动选下一条，角标少一',
          decided == ['2'] and rows.count() == MINE_N - 1 and selected(pg) == ['work-items:wi-syn-3'] and 'wi-syn-3' in pg.url
          and '合成事项 3' in pg.locator('[data-testid=ck-process-answer]').inner_text() and nav.inner_text().strip() == str(MINE_N - 1),
          (decided, rows.count(), selected(pg), nav.all_inner_texts()))
    pg.reload(); pg.wait_for_selector('[data-testid=ck-row]')
    soft(lambda: pg.wait_for_function("() => document.querySelector('[data-testid=ck-row][aria-current=true]')?.dataset.key === 'work-items:wi-syn-3'", timeout=10000))
    check('刷新后还是选着同一条（选中的在地址里）', selected(pg) == ['work-items:wi-syn-3'], selected(pg))
    pg.locator('[data-testid=attention-view]').get_by_text('卡片', exact=True).click()
    soft(lambda: pg.wait_for_selector('[data-testid=attention-now]', timeout=10000))
    # 12-19 起默认就是一次处理一条：切到卡片时地址里写 view=cards（刷新还是卡片），不留 item
    check('切回「卡片」：原来的分组卡片回来，地址里是 view=cards、不留 item', pg.locator('[data-testid=attention-now]').count() == 1 and pg.locator('[data-testid=attention-one]').count() == 0
          and 'view=cards' in pg.url and 'item=' not in pg.url, pg.url)
    pg.reload(); soft(lambda: pg.wait_for_selector('[data-testid=attention-now]', timeout=10000))
    check('卡片视图刷新后还是卡片（view=cards 留在地址里）', pg.locator('[data-testid=attention-now]').count() == 1 and pg.locator('[data-testid=attention-one]').count() == 0, pg.url)
    pg.goto(M + '/attention'); soft(lambda: pg.wait_for_selector('[data-testid=attention-one]', timeout=10000))
    check('不带参数打开 /attention：默认就是一次处理一条（属主 12-19「按你的建议做」）', pg.locator('[data-testid=attention-one]').count() == 1 and pg.locator('[data-testid=attention-now]').count() == 0, pg.url)
    pg.close()
    # 没有轮到你的：不摆空框，只说一句；别处还有的给个去处
    NONE = "() => document.querySelector('[data-testid=attention-summary]')?.textContent.trim() === '眼下没有要你拍板的。'"
    def bare(pg):
        """没有空框、没有两栏、没有「卡片／一次处理一条」的切换（没东西可切）"""
        return all(pg.locator(s).count() == 0 for s in ('.wm-home .ant-empty', '[data-testid=attention-one]', '[data-testid=attention-view]', '[data-testid=attention-filter]'))
    keep = state['items']
    state['items'] = []
    # 报告治理的请求：确认、驳回在最上面那一栏里，下面的清单不重复列；角标、总结句都算它（和 /api/attention 同一份）
    proposal = {'id': 'p-7', 'status': 'pending', 'expires_at': 4102444800000, 'snapshot_sha256': 'c' * 64, 'op': 'dimension-create',
                'frozen': {'scope': {'area': 'ops', 'dimension': 'weekly-syn'}, 'args': {'title': '合成周报维度'}}}
    GOV = {'source': 'report-governance', 'source_id': 'p-7', 'category': 'review', 'title': '登记报告维度：合成领域 · 合成周报维度', 'waiting_for': 'user:syn-r', 'waiting_for_name': '合成提请人',
           'since': '2026-11-12T00:00:00Z', 'answers': [], 'object': 'weekly-syn', 'phase': '', 'link': '/attention', 'mine': True}
    left, answered = [], []
    def report_answer(route, *_):
        answered.append((route.request.url.split('/')[-1], json.loads(route.request.post_data or '{}'))); left.clear()
        state['items'] = [x for x in state['items'] if x['source'] != 'report-governance']
        route.fulfill(status=200, content_type='application/json', body=json.dumps({'status': 'confirmed'}))
    pr = page(b, 1366, 768)
    pr.route(re.compile(r'/api/report-governance/inbox\?'), lambda route, *_: route.fulfill(status=200, content_type='application/json', body=json.dumps({'proposals': left, 'next': None})))
    pr.route(re.compile(r'/api/report-governance/inbox/p-7/(confirm|reject)$'), report_answer)
    gov = pr.locator('[data-testid=report-gov-confirm-open]'); badge = pr.locator('[data-testid=nav-pending]'); summary = pr.locator('[data-testid=attention-summary]')
    badge_is = lambda n: soft(lambda: pr.wait_for_function("(n) => (document.querySelector('[data-testid=nav-pending]')?.textContent.trim() ?? '') === n", arg=n, timeout=10000))
    # 页面开着的时候新到一件：办完手上这件就出现，不用刷新
    state['items'] = [acc(1)]
    pr.goto(M + '/attention'); soft(lambda: pr.wait_for_selector('[data-testid=ck-process-answer]', timeout=10000)); before = gov.count()
    left.append(proposal); state['items'].append(GOV); n1 = len(decided)
    pr.locator('[data-testid=ck-process]').get_by_role('button', name=re.compile('验收\\s*通过')).click()
    agree = pr.locator('[role=dialog]:visible [data-testid=decision-action-confirm-submit], [data-testid=decision-confirm]')
    until(pr, lambda: agree.count() > 0 or len(decided) > n1)
    if agree.count(): agree.first.click()
    soft(lambda: gov.wait_for(timeout=10000)); badge_is('1')
    line = summary.inner_text()
    check('报告治理有一件等确认：页面开着时新到的也不用刷新就出现；总结句说有 1 件，角标也是 1，下面的清单不重复列它',
          before == 0 and gov.count() == 1 and '合成周报维度' in pr.locator('.wm-home').inner_text() and '有 1 件' in line and '没有' not in line and badge.all_inner_texts() == ['1']
          and pr.locator('[data-testid=ck-row]').count() == 0 and pr.locator('[data-testid=decision-card]').count() == 0, (before, line, badge.all_inner_texts(), pr.locator('[data-testid=ck-row]').count()))
    pr.goto(M + '/'); soft(lambda: pr.wait_for_selector('[data-testid=decision-card]', timeout=10000))
    onhome = pr.locator('[data-testid=decision-card]')
    check('全景上也有它：一句话说清是哪件事，点「去处理」就到「等你拍板」', onhome.count() == 1 and GOV['title'] in onhome.inner_text() and pr.locator('[data-testid=home-decide-n]').inner_text().strip() == '1', onhome.all_inner_texts())
    small = pr.evaluate(MOUSE, '.wm-main')
    if onhome.count() == 1: onhome.get_by_role('link', name=re.compile('去处理')).click()
    soft(lambda: gov.wait_for(timeout=10000))
    if gov.count() == 1:
        gov.click(); pr.locator('[role=dialog]:visible [data-testid=report-gov-decide-submit]').click()
        soft(lambda: pr.wait_for_function(NONE, timeout=10000)); badge_is('')
    check('在这一页就能确认：请求带着冻结时的摘要；办完这一件，换成「没有要你拍板的」，角标也没了',
          answered == [('confirm', {'snapshot_sha256': 'c' * 64})] and pr.evaluate(NONE) and gov.count() == 0 and badge.count() == 0, (answered, summary.inner_text(), badge.all_inner_texts()))
    # 报告模板的复核：看过正文再交，直接摆在右边，不用跳到别处
    INV = {'source': 'report-review-invitations', 'source_id': 'i-3', 'category': 'review', 'title': '复核报告模板第 2 版', 'waiting_for': 'user:syn-c', 'waiting_for_name': '合成复核人',
           'since': '2026-11-11T00:00:00Z', 'answers': [], 'object': 'weekly-syn', 'phase': '', 'link': '/attention?item=report-review-invitations%3Ai-3', 'mine': True}
    state['items'] = [acc(1), INV]
    reviewed = []
    def review(route, *_):
        reviewed.append((re.search(r'/api/.*$', route.request.url).group(0), json.loads(route.request.post_data or '{}')))
        state['items'] = [x for x in state['items'] if x['source'] != 'report-review-invitations']
        route.fulfill(status=200, content_type='application/json', body=json.dumps({'ok': True}))
    pr.route(re.compile(r'/api/report-governance/review-invites/i-3$'), lambda route, *_: route.fulfill(status=200, content_type='application/json', body=json.dumps(
        {'dimension': 'weekly-syn', 'template': {'version': 2, 'sha256': 'a' * 64, 'criteria_sha256': 'b' * 64, 'body': {'title': '合成周报模板', 'claims': [{'kind': 'conclusion', 'label': f'合成论断 {i}'} for i in range(40)]}}})))
    pr.route(re.compile(r'/api/report-dimensions/weekly-syn/templates/2/review$'), review)
    pr.goto(M + '/attention?view=cards'); soft(lambda: pr.wait_for_selector('[data-testid=attention-now] [data-testid=decision-card]', timeout=10000)); badge_is('2')
    go = pr.locator('[data-testid=attention-now] [data-testid=decision-card]').filter(has_text=INV['title'])
    check('报告模板的复核也算轮到你的：和验收一起在「等你拍板」里，角标是 2', go.count() == 1 and badge.all_inner_texts() == ['2'], (go.count(), badge.all_inner_texts()))
    small += pr.evaluate(MOUSE, '.wm-main'); check('全景和卡片视图：每张卡片上的按钮、「看详情」「去处理」都不小于 32 见方', small == [], small)
    if go.count() == 1: go.get_by_role('link', name=re.compile('去处理')).click()
    pane = pr.locator('[data-testid=ck-process]'); send = pane.locator('[data-testid=report-review-submit-open]')
    soft(lambda: send.wait_for(timeout=10000))
    check('点「去处理」：左边选中这一条，右边直接是模板正文和「提交复核」', selected(pr) == ['report-review-invitations:i-3'] and send.count() == 1 and '合成周报模板' in pane.inner_text(), (selected(pr), pr.url))
    box = send.bounding_box() if send.count() == 1 else None; far = pr.evaluate("() => { const m = document.querySelector('.wm-main'); return [m.scrollTop, m.scrollHeight - m.clientHeight]; }")
    check('正文很长也不用往下翻：「提交复核」贴在底下，第一屏就看得见、点得到', bool(box) and box['y'] + box['height'] <= 768 and far[0] == 0 and far[1] > 768, (box, far))
    if send.count() == 1:
        send.click(); pr.locator('[role=dialog]:visible [data-testid=report-review-submit-confirm]').click()
        soft(lambda: pr.wait_for_function("() => document.querySelector('[data-testid=ck-row][aria-current=true]')?.dataset.key === 'work-items:wi-syn-1'", timeout=10000)); badge_is('1')
    check('交完：这一条从清单里消失，自动选下一条，角标少一；说一声「复核已提交」',
          reviewed == [('/api/report-dimensions/weekly-syn/templates/2/review', {'note': ''})] and selected(pr) == ['work-items:wi-syn-1'] and badge.all_inner_texts() == ['1']
          and pr.get_by_text('复核已提交。', exact=True).count() == 1, (reviewed, selected(pr), badge.all_inner_texts()))
    pr.close(); state['items'] = []
    pe = page(b, 1366, 768); pe.goto(M + '/attention'); soft(lambda: pe.wait_for_function(NONE, timeout=10000))
    said = pe.locator('.wm-home').inner_text()
    check('一条都没有：只有一句话，不摆空框、不摆切换，不再叫人「在左边点一条」', pe.evaluate(NONE) and bare(pe) and '在左边' not in said
          and pe.locator('[data-testid=attention-one-empty-cards]').count() == 0, said)
    shot(pe, 'one-empty')
    state['items'] = [acc(20, mine=False)]
    pe.goto(M + '/attention'); soft(lambda: pe.wait_for_selector('[data-testid=attention-one-empty-cards]', timeout=10000))
    more = pe.locator('[data-testid=attention-one-empty-cards]')
    check('没有轮到你的、别人的还有 1 条：写出条数，给一个去处；不另摆空框和切换', more.count() == 1 and '另外 1 条' in more.inner_text() and bare(pe), pe.locator('.wm-home').inner_text())
    if more.count() == 1:
        more.click(); soft(lambda: pe.wait_for_selector('[data-testid=attention-proxy]', timeout=10000))
    check('点了就到「卡片」，那一条在', pe.locator('[data-testid=attention-proxy] [data-testid=decision-card]').count() == 1 and 'view=cards' in pe.url, pe.url)
    # 办完最后一条：两栏收起来换成那一句，地址里不留办完的那条
    state['items'] = [acc(1)]
    pe.goto(M + '/attention'); soft(lambda: pe.wait_for_selector('[data-testid=ck-process-answer]', timeout=10000))
    had = 'item=' in pe.url
    n0 = len(decided)
    pe.locator('[data-testid=ck-process]').get_by_role('button', name=re.compile('验收\\s*通过')).click()
    sure = pe.locator('[role=dialog]:visible [data-testid=decision-action-confirm-submit], [data-testid=decision-confirm]')
    until(pe, lambda: sure.count() > 0 or len(decided) > n0)
    if sure.count(): sure.first.click()
    soft(lambda: pe.wait_for_function(NONE, timeout=10000)); until(pe, lambda: 'item=' not in pe.url)
    check('办完最后一条：换成那一句，地址里不留办完的那条', had and decided[n0:] == ['1'] and pe.evaluate(NONE) and bare(pe) and 'item=' not in pe.url, (had, decided[n0:], pe.url))
    pe.close(); state['items'] = keep
    if SHOTS:
        pc = page(b, 1093, 614); pc.goto(M + '/attention?view=one'); pc.wait_for_selector('[data-testid=ck-process-timeline]'); shot(pc, 'one-compact'); pc.close()
    # 窄屏（模板的 narrow 档 390×844）：先只看清单；点一行进详情，「返回清单」回到原处
    pn = page(b, 390, 844)
    pn.goto(M + '/attention?view=one'); pn.wait_for_selector('[data-testid=ck-row]')
    soft(lambda: pn.wait_for_function("() => document.querySelectorAll('[data-testid=ck-row]').length > 0", timeout=10000)); pn.wait_for_timeout(200)
    detail_box = pn.locator('[data-testid=attention-one-detail]')
    check('390 宽：先只看清单，不自动进详情（没有选中、详情藏着）', selected(pn) == [] and not detail_box.is_visible() and pn.locator('[data-testid=ck-row]').first.is_visible(), selected(pn))
    shot(pn, 'one-narrow-list')
    pn.locator('[data-testid=ck-row][data-key="work-items:wi-syn-5"]').click()
    soft(lambda: pn.wait_for_selector('[data-testid=attention-one-back]', state='visible', timeout=10000))
    check('点一行进详情：清单藏起，详情里有「返回清单」和这一条的答法', detail_box.is_visible() and pn.locator('[data-testid=attention-one-back]').is_visible()
          and not pn.locator('[data-testid=ck-row]').first.is_visible() and '合成事项 5' in pn.locator('[data-testid=ck-process-answer]').inner_text())
    shot(pn, 'one-narrow-detail')
    pn.locator('[data-testid=attention-one-back]').click()
    soft(lambda: pn.wait_for_function("() => document.activeElement?.dataset?.key === 'work-items:wi-syn-5'", timeout=10000))
    check('「返回清单」：清单原样回来，选中的那行还在，焦点回到它', pn.locator('[data-testid=ck-row]').first.is_visible() and not detail_box.is_visible()
          and selected(pn) == ['work-items:wi-syn-5'] and pn.evaluate("() => document.activeElement?.dataset?.key") == 'work-items:wi-syn-5', selected(pn))
    pn.goto(M + '/attention?view=cards'); soft(lambda: pn.wait_for_selector('[data-testid=attention-now] > *', timeout=10000))
    boxes = pn.evaluate("() => [...document.querySelectorAll('[data-testid=attention-now] > *')].map(e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.width)] })")
    check('390 宽换成卡片：一行一张，占满一行', len(boxes) >= 2 and len({x for x, _ in boxes}) == 1 and min(w for _, w in boxes) >= 320, boxes[:4])
    shot(pn, 'cards-narrow')
    pn.close()
    b.close()

print(f'attention-one-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
