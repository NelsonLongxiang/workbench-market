"""报告页（/use/<卡片 id>/reports，报告第 1 步 PR D，#935）浏览器回归；由 scripts/report-page-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
入口和报告的接口用 page.route 截下、换成合成的应答；报告和回应的状态记在这里（未处理的反驳照服务端的算法算），并记下页面发了什么。
  一、入口：服务端没说能看报告（can.reports）：台页面不出「报告」，直接打开报告页说看不到；
  二、清单：按事物分组，被更正过的不出、出更正后的那份；一件事有几个维度给「并排看」；
  三、并排：同一事物的几个维度宽屏并排、窄屏上下排；正文、来源、产出方（AI 标出）、论断类别、未处理的反驳；
  四、回应：立场和理由都有才能交；交上去请求带论断编号、立场、理由，不带回应者；未处理的反驳随之变；
      改主意接在自己的链头上（带 supersedes），旧的划掉；409 照服务端说；AI 的回应另外标出；
  五、单看一份：被更正过的旧报告标出、链到新的；服务端没说能回应（can.respond）时不出回应框；
  六、纯文本、不露内部标识（#937 统筹）：正文、论断、回应理由、名字里带 <script>、<img onerror> 的原样显示成文字、脚本不跑；
      页面上不出维度键、主体串、授予串、论断键、槽名、视图键，只写服务端给的名字，取不到写「未命名」。"""
import json, re, sys
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout

# 固定等待改成等条件（#954 批 E）：等不到不在等待处抛错，照常往下，由后面原来的断言带着当时的值报
def soft(fn):
    try: fn()
    except PWTimeout: pass
def painted(pg):
    """等页面再画两帧"""
    pg.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
cfg = json.load(open(sys.argv[1]))
M, CARD = cfg['base'], cfg['card']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

ENTRY = {'bench': {'slug': 'synth-report-bench', 'title': '合成·经营台', 'workbench_id': 4242}, 'version': 3, 'title': '合成经营总览', 'default_view': 'vk-board',
         'views': [{'key': 'vk-board', 'title': '经营看板'}]}
VIEW = {'title': '合成经营总览', 'version': 3, 'view': {'key': 'vk-board', 'title': '经营看板'}, 'params': {},
        'blocks': [{'type': 'stat', 'title': '本月订单', 'value': 'v', 'span': 3, 'data': {'columns': [{'name': 'v', 'type': 'integer'}], 'rows': [{'v': 3}]}}]}
can = {'rename': False, 'reports': True, 'respond': True}
TEMPLATE = {'stances': ['agree', 'dispute', 'supplement'], 'claims': [{'kind': 'conclusion', 'label': '结论'}, {'kind': 'risk', 'label': '风险'}]}
ME = 'user:alpha'
XSS = '<script>window.__xss=1</script><img src=x onerror="window.__xss=2">'
# 服务端给的名字（#937）：取不到的是 None，页面写「未命名」
DIM_NAMES = {'finance': '合成财务', 'risk': '合成风险', 'xss-dim': XSS}
ACTOR_NAMES = {ME: '合成甲', 'mcp:synth-seat': None, 'user:beta': None}
POSITIONS = {'management@*': [{'role': '管理层', 'scope': '全公司'}], 'mcp': 'mcp', 'area-member@area:zeta': [{'role': '领域成员', 'scope': None}]}

def body_of(title, n):
    return {'schema_version': 2, 'title': title, 'body': [
        {'id': 'cover', 'type': 'cover', 'title': title + ' 2026-11', 'content': '合成摘要'},
        {'id': 'detail', 'type': 'section', 'title': '明细', 'children': [
            {'id': 'tbl', 'type': 'data-view', 'component': 'table', 'props': {'columns': ['id', 'amount']},
             'data': {'columns': [{'name': 'id', 'type': 'integer', 'label': '单号'}, {'name': 'amount', 'type': 'decimal', 'label': '金额'}], 'rows': [{'id': i + 1, 'amount': 100 * (i + 1)} for i in range(n)]}}]}]}

def rep(id, dim, subject, at, kind='human', supersedes=None, title='合成·财务'):
    return {'id': id, 'dimension_id': dim, 'template_version': 2, 'binding_version': 1, 'subject': subject, 'content_sha256': 'x' * 8,
            'producer': 'mcp:synth-seat' if kind == 'ai' else ME, 'producer_kind': kind, 'supersedes': supersedes, 'created_at': at,
            'template_sha256': 'y' * 8, 'inputs': {'parameters': {'period': '2026-11'}, 'fields': {}}, 'body': body_of(title, 2),
            'sources': [{'slot': 'orders', 'view': 'vk-board', 'block': 1, 'view_version': 3, 'view_sha256': 'z' * 8, 'rows': 2, 'completeness': 'all'}],
            'claims': [{'claim_key': 'conclusion-1', 'kind': 'conclusion', 'text': title + '：本月合成结论', 'basis': [{'slot': 'orders', 'key': [1]}]}]}
T0 = 1_763_700_000_000
REPORTS = {
    1: rep(1, 'finance', 'item:7', T0, title='合成·财务旧'),
    2: rep(2, 'risk', 'item:7', T0 + 1000, kind='ai', title='合成·风险'),
    3: rep(3, 'finance', 'item:7', T0 + 2000, supersedes=1, title='合成·财务'),
    4: rep(4, 'finance', 'item:9', T0 - 5000, title='合成·另一件'),
    5: rep(5, 'xss-dim', 'item:x', T0 - 9000, title='合成·纯文本'),
}
REPORTS[3]['subject_name'] = '合成登记对象'
REPORTS[5]['producer'] = 'user:beta'
# 第 5 份：正文的文字、论断都带 XSS；有一条 user:beta 的回应，理由带 XSS，名字和范围名都取不到
REPORTS[5]['body']['body'].append({'id': 'note', 'type': 'text', 'content': XSS})
REPORTS[5]['claims'][0]['text'] = XSS
RESP = [  # 风险那份上已有一条 AI 的反驳（不算未处理）
    {'id': 50, 'report_id': 2, 'claim_key': 'conclusion-1', 'stance': 'dispute', 'reason': '合成：AI 觉得口径不对', 'responder': 'mcp:synth-seat', 'responder_kind': 'ai', 'position': 'mcp', 'supersedes': None, 'created_at': T0 + 3000},
    {'id': 51, 'report_id': 5, 'claim_key': 'conclusion-1', 'stance': 'supplement', 'reason': XSS, 'responder': 'user:beta', 'responder_kind': 'human', 'position': 'area-member@area:zeta', 'supersedes': None, 'created_at': T0 - 8000},
]
RESP.append({'id': 52, 'report_id': 4, 'claim_key': 'conclusion-1', 'stance': 'dispute', 'reason': '合成：待核对口径', 'responder': ME, 'responder_kind': 'human', 'position': 'management@*', 'supersedes': None, 'created_at': T0})
mode = {'respond': 'ok', 'hold_stats': False}
held_stats = []
def release_stats():
    pending = list(held_stats); held_stats.clear()
    for route, body in pending:
        try: fake(route, body)
        except Exception: pass  # 已取消的旧世代请求不再交付
log = {'respond': []}


REVIEW_COLS = [{'id': k, 'name': n, 'position': i} for i, (k, n) in enumerate([('pending', '待看'), ('reviewing', '审阅中'), ('disputed', '有异议'), ('accepted', '已认可')])]
REVIEW_STATES = {('finance', 'item:7'): {'report_id': 1, 'column_id': 'accepted'}}
REVIEW_EVENTS = []
review = {'can_move': True, 'can_edit': True, 'version': 100, 'mode': 'ok'}
log['moves'] = []; log['columns'] = []
subject_names = {'item:9': '合成原显示名'}
subject_names_fixture = {'save_error': False, 'writes': []}


def subject_names_api(route, method):
    if method == 'GET':
        return fake(route, {'names': [{'subject': key, 'display_name': value} for key, value in subject_names.items()]})
    if method == 'PUT':
        names = json.loads(route.request.post_data or '{}')['names']
        subject_names_fixture['writes'].append(names)
        if subject_names_fixture['save_error']:
            return fake(route, {'message': '对象键格式不正确'}, 400)
        for key, value in names.items():
            if value is None:
                subject_names.pop(key, None)
            else:
                subject_names[key] = value
        return fake(route, {'ok': True})
    return fake(route, {'error': 'not_found'}, 404)

def review_cards():
    heads = {}
    for r in sorted(REPORTS.values(), key=lambda r: r['id']): heads[(r['dimension_id'], r['subject'])] = r
    rows = []
    for (dim, subj), r in heads.items():
        state = REVIEW_STATES.get((dim, subj)); corrected = bool(state and state['report_id'] != r['id'])
        row = {'dimension_id': dim, 'subject': subj, 'report_id': r['id'], 'column_id': REVIEW_COLS[0]['id'] if not state or corrected else state['column_id'], 'corrected': corrected,
               'moved_at': None, 'moved_by': None, 'producer': r['producer'], 'producer_kind': r['producer_kind'], 'created_at': r['created_at']}
        if 'subject_name' in r: row['subject_name'] = r['subject_name']
        elif subj in subject_names: row['subject_name'] = subject_names[subj]
        rows.append(row)
    return rows

def review_api(route, rest, method):
    names = {'dimensions': DIM_NAMES, 'actors': ACTOR_NAMES | {'mcp:synth-seat': '合成报告会话'}}
    if rest == 'report-review' and method == 'GET':
        if review['mode'] == 'read-error': return fake(route, {'error': 'internal'}, 500)
        return fake(route, {'columns': REVIEW_COLS, 'cards': review_cards(), 'updated_at': review['version'], 'names': names, 'can': {'move': review['can_move'], 'edit_columns': review['can_edit']}})
    if rest == 'report-review/events': return fake(route, {'events': REVIEW_EVENTS, 'names': names})
    body = json.loads(route.request.post_data or '{}')
    if rest.endswith('/moves'):
        log['moves'].append(body)
        if not review['can_move']: return fake(route, {'message': '当前账号不能移动'}, 403)
        if review['mode'] == 'move-conflict':
            REVIEW_STATES[(body['dimension'], body['subject'])] = {'report_id': body['report_id'], 'column_id': 'disputed'}
            return fake(route, {'error': 'moved_by_other', 'message': '卡片已移动，先重新读一次'}, 409)
        current = next(c for c in review_cards() if c['report_id'] == body['report_id'])
        REVIEW_STATES[(body['dimension'], body['subject'])] = {'report_id': body['report_id'], 'column_id': body['to_column']}
        REVIEW_EVENTS.insert(0, {'id': len(REVIEW_EVENTS) + 1, 'dimension_id': body['dimension'], 'subject': body['subject'], 'from_column': body['from_column'], 'to_column': body['to_column'], 'report_id': body['report_id'], 'actor': ME, 'at': T0, 'cause': 'move'})
        return fake(route, {'card': current | {'column_id': body['to_column'], 'corrected': False}})
    if rest.endswith('/columns'):
        log['columns'].append(body)
        if review['mode'] == 'columns-conflict':
            review['version'] += 1
            return fake(route, {'error': 'conflict', 'message': '列设置已改变，先重新读一次'}, 409)
        old_ids = {c['id'] for c in REVIEW_COLS}
        new_cols = [dict(c, id=c.get('id', 'custom-' + str(i)), position=i) for i, c in enumerate(body['columns'])]
        remaining = {c['id'] for c in new_cols}
        for c in review_cards():
            if c['column_id'] not in remaining:
                key = (c['dimension_id'], c['subject'])
                REVIEW_STATES[key] = {'column_id': new_cols[0]['id'], 'report_id': REVIEW_STATES.get(key, {}).get('report_id', c['report_id'])}
        REVIEW_COLS[:] = new_cols; review['version'] += 1
        return fake(route, {'columns': REVIEW_COLS, 'updated_at': review['version']})
    return fake(route, {'error': 'not_found'}, 404)

def superseded_by(id):
    return next((r['id'] for r in REPORTS.values() if r['supersedes'] == id), None)
def list_item(r):
    return {k: r[k] for k in ['id', 'dimension_id', 'template_version', 'binding_version', 'subject', 'content_sha256', 'producer', 'producer_kind', 'supersedes', 'created_at']} | {'superseded_by': superseded_by(r['id'])} | ({'subject_name': r['subject_name']} if 'subject_name' in r else {})
def open_dispute(rs, key):
    mine = [x for x in rs if x['claim_key'] == key and x['responder_kind'] == 'human']
    replaced = {x['supersedes'] for x in mine if x['supersedes'] is not None}
    return any(x['id'] not in replaced and x['stance'] == 'dispute' for x in mine)
def read(id):
    r = REPORTS[id]; rs = [x | {'mine': x['responder'] == ME} for x in RESP if x['report_id'] == id]
    head = superseded_by(id) is None
    claims = [c | {'responses': [x for x in rs if x['claim_key'] == c['claim_key']], 'open_dispute': head and open_dispute(rs, c['claim_key'])} for c in r['claims']]
    whole = [x for x in rs if x['claim_key'] == '']
    meta = {k: v for k, v in r.items() if k != 'claims'} | {'superseded_by': superseded_by(id)}
    names = {'dimension': DIM_NAMES.get(r['dimension_id']), 'actors': {a: ACTOR_NAMES.get(a) for a in {r['producer'], *[x['responder'] for x in rs]}},
             'producer_label': '合成报告会话' if id == 2 else ACTOR_NAMES.get(r['producer']),
             'positions': {x['position']: POSITIONS.get(x['position'], []) for x in rs}, 'sources': [{'slot': 'orders', 'view': '经营看板', 'block': '本月订单'}]}
    return {'names': names, 'report': meta, 'claims': claims, 'responses': whole, 'gate': {'open_dispute_blocks_acceptance': True}, 'template': TEMPLATE,
            'open_disputes': sum(1 for c in claims if c['open_dispute']) + (1 if head and open_dispute(rs, '') else 0)}

def fake(route, body, status=200): route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
def on_bv(route):
    u = urlparse(route.request.url); parts = u.path.split('/')
    if parts[3] != str(CARD): return route.continue_()
    rest = '/'.join(parts[4:]); method = route.request.method
    if rest == 'entry': return fake(route, ENTRY | {'can': dict(can)})
    if rest == 'render': return fake(route, VIEW)
    if rest == 'report-subject-names': return subject_names_api(route, method)
    if rest.startswith('report-review'): return review_api(route, rest, method)
    if rest == 'reports' and method == 'GET':
        subject = parse_qs(u.query).get('subject', [None])[0]
        items = [list_item(r) for r in sorted(REPORTS.values(), key=lambda r: -r['id']) if subject is None or r['subject'] == subject]
        return fake(route, {'reports': items, 'names': {'dimensions': {i['dimension_id']: DIM_NAMES.get(i['dimension_id']) for i in items}, 'actors': {i['producer']: '合成报告会话' if i['id'] == 2 else ACTOR_NAMES.get(i['producer']) for i in items}}})
    if len(parts) == 6 and parts[4] == 'reports' and method == 'GET':
        id = int(parts[5])
        if id == 3 and mode['hold_stats']:
            snapshot = read(id); snapshot['open_disputes'] = 99  # 旧世代的可区分统计
            held_stats.append((route, snapshot)); return
        return fake(route, read(id)) if id in REPORTS else fake(route, {'error': 'not_found', 'message': '没有这份报告'}, 404)
    if len(parts) == 7 and parts[4] == 'reports' and parts[6] == 'responses' and method == 'POST':
        b = json.loads(route.request.post_data or '{}'); log['respond'].append(b)
        if mode['respond'] == '409': return fake(route, {'error': 'conflict', 'message': '只能接在你自己回应链的链头上'}, 409)
        row = {'id': 100 + len(RESP), 'report_id': int(parts[5]), 'claim_key': b.get('claim_key', ''), 'stance': b['stance'], 'reason': b['reason'], 'responder': ME,
               'responder_kind': 'human', 'position': 'management@*', 'supersedes': b.get('supersedes'), 'created_at': T0 + 9000 + len(RESP)}
        RESP.append(row); return fake(route, {'response': row}, 201)
    return fake(route, {'error': 'not_found'}, 404)

def docs(pg): return pg.locator('[data-testid=report-doc]')
def doc(pg, dim): return pg.locator(f'[data-testid=report-doc][data-dimension={dim}]')
def claim(d, key='conclusion-1'): return d.locator(f'[data-testid=report-claim][data-claim="{key}"]')
def wait_n(pg, sel, n): pg.wait_for_function(f"() => document.querySelectorAll('{sel}').length === {n}")

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['alpha_session'], 'url': M}])
    pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route('**/api/bench-views/**', on_bv)

    print('一、入口')
    can['reports'] = False
    # 证明「没有」：台名画出来说明入口应答已经到了（出不出「报告」也看这份应答），网络静下来、再画两帧再看
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=bench-page-name]'); pg.wait_for_load_state('networkidle'); painted(pg)
    check('入口没说能看报告：台页面顶栏不出「报告」', pg.locator('[data-testid=bench-page-reports]').count() == 0)
    pg.goto(f'{M}/use/{CARD}/reports'); pg.wait_for_selector('[data-testid=report-page-denied]')
    check('直接打开报告页：说看不到这个台的报告，不出清单', '看不到这个台的报告' in pg.locator('[data-testid=report-page-denied]').inner_text() and pg.locator('[data-testid=report-group]').count() == 0)
    can['reports'] = True

    print('二、清单')
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=bench-page-reports]')

    pg.locator('[data-testid=bench-page-reports]').click(); pg.wait_for_selector('[data-testid=review-status-group]')
    check('清单默认按共享状态分四组，空状态保留', pg.locator('[data-testid=review-status-group]').count() == 4 and pg.locator('[data-status=accepted] [data-testid=review-card]').count() == 0)
    pg.wait_for_function("() => [...document.querySelectorAll('[data-testid=review-stats]')].every(e => !e.textContent.includes('读取中'))")
    pg.get_by_role('checkbox', name='只看有异议').check()
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=review-card]').length === 1")
    check('异议筛选按实际未处理反驳，不把AI反驳或其它状态当异议', pg.locator('[data-testid=review-card]').get_attribute('data-report') == '4')
    pg.locator('[data-testid=review-board]').click()
    check('清单与看板共用筛选条件', pg.locator('[data-testid=review-card]').count() == 1)
    pg.locator('[data-testid=review-list]').click()
    pg.get_by_role('checkbox', name='只看有异议').uncheck()
    card = pg.locator('[data-testid=review-card][data-report="3"]')
    check('更正后回待看，明确提示待重看', '更正后待重看' in card.inner_text() and pg.locator('[data-status=pending] [data-report="3"]').count() == 1)
    def move_menu(card, name):
        card.locator('[data-testid=review-move]').click()
        pg.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option', has_text=name).last.click()
    mode['hold_stats'] = True
    move_menu(card, '审阅中')
    pg.wait_for_selector('[data-status=reviewing] [data-report="3"]')
    for _ in range(100):
        if held_stats: break
        pg.wait_for_timeout(20)
    painted(pg)
    unlocked = not pg.locator('[data-testid=review-refresh]').is_disabled()
    check('移动已保存且权威状态已回读：统计GET暂挂不锁刷新、设置或拖拽', bool(held_stats) and unlocked
          and not pg.locator('[data-testid=review-columns]').is_disabled() and card.get_attribute('draggable') == 'true'
          and pg.locator('[data-testid=review-list-groups]').get_attribute('aria-busy') == 'false')
    if unlocked:
        pg.locator('[data-testid=review-refresh]').click()
        pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
        check('统计仍未完成时可以刷新，权威清单正常更新', '读取中' in card.locator('[data-testid=review-stats]').inner_text())
    mode['hold_stats'] = False
    if unlocked:
        pg.locator('[data-testid=review-refresh]').click()
        pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    release_stats()
    pg.wait_for_function("""() => [...document.querySelectorAll('[data-testid=review-card][data-report="3"] [data-testid=review-stats]')].some(e => !e.textContent.includes('读取中'))""")
    if unlocked:
        painted(pg); painted(pg)
        check('已刷新后的旧世代统计不能覆盖新数据', '未处理反驳 99' not in card.inner_text())
    pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    check('清单移到：只提交流程字段，更正标记消失，不写正式回应', log['moves'][-1] == {'dimension': 'finance', 'subject': 'item:7', 'report_id': 3, 'from_column': 'pending', 'to_column': 'reviewing'} and '更正后待重看' not in card.inner_text() and len(log['respond']) == 0, log['moves'])
    pg.locator('[data-testid=review-board]').click()
    check('切到看板仍是同一份状态', pg.locator('[data-status=reviewing] [data-report="3"]').count() == 1)
    mode['hold_stats'] = True
    pg.drag_and_drop('[data-testid=review-card][data-report="3"]', '[data-status=accepted]')
    pg.wait_for_selector('[data-status=accepted] [data-report="3"]')
    pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    for _ in range(100):
        if held_stats: break
        pg.wait_for_timeout(20)
    check('第二次移动后的统计仍暂挂，下一次移动入口可用', bool(held_stats) and card.get_attribute('draggable') == 'true'
          and not card.locator('[data-testid=review-move] input').is_disabled())
    check('看板拖拽提交一次，原来的状态作为并发条件', len(log['moves']) == 2 and log['moves'][-1]['from_column'] == 'reviewing' and log['moves'][-1]['to_column'] == 'accepted', log['moves'])
    review['mode'] = 'move-conflict'
    move_menu(card, '审阅中')
    pg.wait_for_selector('[data-status=disputed] [data-report="3"]')
    pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    check('并发冲突重读实际位置，不盲重试', len(log['moves']) == 3 and '卡片已移动' in pg.locator('[data-testid=review-notice]').inner_text())
    mode['hold_stats'] = False; release_stats()
    review['mode'] = 'ok'
    pg.locator('[data-testid=review-columns]').click(); pg.wait_for_selector('[data-testid=review-columns-editor]')
    pg.locator('[data-testid=review-add-column]').click()
    editor = pg.locator('[data-testid=review-columns-editor]')
    editor.locator('input').last.fill('取消后应丢弃')
    pg.get_by_role('dialog', name='设置审阅状态').get_by_role('button', name=re.compile(r'^取\s*消$')).click()
    editor.wait_for(state='hidden')
    pg.get_by_test_id('review-columns').click()
    editor.wait_for()
    check('取消后重新打开，未保存的状态被丢弃', all(x.input_value() != '取消后应丢弃' for x in editor.locator('input').all()))
    pg.get_by_test_id('review-add-column').click()
    editor.locator('input').last.fill('等作者改')
    version = review['version']
    mode['hold_stats'] = True
    pg.locator('[data-testid=review-save-columns]').click()
    pg.wait_for_selector('[data-testid=review-columns-editor]', state='hidden')
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=review-status-group]').length === 5")
    for _ in range(100):
        if held_stats: break
        pg.wait_for_timeout(20)
    painted(pg)
    check('状态设置已保存：补充统计暂挂也释放写锁', bool(held_stats) and not pg.locator('[data-testid=review-refresh]').is_disabled()
          and not pg.locator('[data-testid=review-columns]').is_disabled() and card.get_attribute('draggable') == 'true')
    mode['hold_stats'] = False; release_stats()
    pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    check('自定义状态同看板列，保存带列版本；新项不伪造id', log['columns'][-1]['expected_updated_at'] == version and log['columns'][-1]['columns'][-1] == {'name': '等作者改'} and '等作者改' in pg.locator('[data-testid=review-board-columns]').inner_text(), log['columns'])
    pg.locator('[data-testid=review-columns]').click(); editor = pg.locator('[data-testid=review-columns-editor]:visible')
    editor.locator('input').last.fill('待看')
    check('状态重名不发请求，保存禁用', pg.locator('[data-testid=review-save-columns]').is_disabled())
    editor.locator('input').last.fill('等作者修改')
    review['mode'] = 'columns-conflict'; ncol = len(log['columns'])
    pg.locator('[data-testid=review-save-columns]').click(); pg.wait_for_selector('[data-testid=review-columns-error]')
    pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    check('状态版本冲突保留输入，不盲重试整组替换', len(log['columns']) == ncol + 1 and editor.locator('input').last.input_value() == '等作者修改')
    review['mode'] = 'ok'
    editor.get_by_role('button', name='采用最新设置（放弃本次编辑）').click()
    editor.locator('.wm-review-column-row').nth(2).get_by_role('button', name='删除', exact=True).click()
    check('删除状态前明确告知卡片退回首项', '退回保存后的第一项' in editor.inner_text())
    pg.locator('[data-testid=review-save-columns]').click()
    pg.wait_for_selector('[data-testid=review-columns-editor]', state='hidden')
    pg.wait_for_selector('[data-status=pending] [data-report="3"]')
    pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    check('删状态后卡片按服务端结果回首项，清单看板共用', len(log['columns'][-1]['columns']) == 4 and pg.locator('[data-status=disputed]').count() == 0)
    review['mode'] = 'read-error'
    pg.locator('[data-testid=review-refresh]').click(); pg.wait_for_selector('[data-testid=report-page-msg]')
    check('读取失败不伪装空板，有原位重试', pg.locator('[data-testid=review-card]').count() == 0 and pg.locator('[data-testid=review-refresh]').inner_text() == '重试')
    review['mode'] = 'ok'
    pg.locator('[data-testid=review-refresh]').click(); pg.wait_for_selector('[data-testid=review-card]')
    pg.set_viewport_size({'width': 390, 'height': 900}); painted(pg)
    check('窄屏看板只在列容器内横向滚动，不撑开整页', pg.evaluate('() => document.documentElement.scrollWidth') <= 390)
    pg.set_viewport_size({'width': 1440, 'height': 900})
    review['can_move'] = False; review['can_edit'] = False
    pg.locator('[data-testid=review-refresh]').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    check('只读能力：不出移动和设置入口，卡片不可拖拽', pg.locator('[data-testid=review-move]').count() == 0 and pg.locator('[data-testid=review-columns]').count() == 0 and all(x.get_attribute('draggable') == 'false' for x in pg.locator('[data-testid=review-card]').all()))
    review['can_move'] = True; review['can_edit'] = True
    pg.locator('[data-testid=review-refresh]').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=review-refresh]')?.disabled === false")
    # 对象显示名映射经对话框宿主打开。同一份草稿验证取消、拒绝、保存与清除。
    names_entry = pg.get_by_test_id('review-subject-names-open')
    names_modal = pg.get_by_role('dialog', name='对象显示名映射')
    names_entry.click(); names_modal.wait_for()
    registered_name = names_modal.locator('.wm-review-column-row').filter(has=pg.locator('input[value="item:9"]')).get_by_role('textbox', name='中文显示名')
    check('对象显示名映射打开时回填已存值', registered_name.input_value() == '合成原显示名')
    registered_name.fill('应丢弃的草稿')
    names_modal.get_by_role('button', name=re.compile(r'^取\s*消$')).click(); names_modal.wait_for(state='hidden')
    names_entry.click(); names_modal.wait_for()
    check('取消后重开回到已存值，未提交草稿', registered_name.input_value() == '合成原显示名' and not subject_names_fixture['writes'])
    registered_name.fill(' 合成新显示名 ')
    subject_names_fixture['save_error'] = True
    names_modal.get_by_test_id('review-subject-names-save').click()
    error = names_modal.get_by_test_id('review-subject-names-error')
    error.wait_for()
    check('保存错误留在映射弹窗并保留草稿', '对象键格式不正确' in error.inner_text() and registered_name.input_value() == ' 合成新显示名 ')
    subject_names_fixture['save_error'] = False
    names_modal.get_by_test_id('review-subject-names-save').click(); names_modal.wait_for(state='hidden')
    pg.get_by_test_id('review-notice').filter(has_text='对象显示名已保存').wait_for()
    pg.locator('[data-testid=review-card] strong[title="item:9"]').filter(has_text='合成新显示名').wait_for()
    check('保存关闭弹窗、去掉首尾空白并回读清单', len(subject_names_fixture['writes']) == 2 and subject_names_fixture['writes'][-1]['item:9'] == '合成新显示名')
    names_entry.click(); names_modal.wait_for()
    registered_name.fill('')
    names_modal.get_by_test_id('review-subject-names-save').click(); names_modal.wait_for(state='hidden')
    pg.locator('[data-testid=review-card] strong[title="item:9"]').filter(has_text='未命名').wait_for()
    check('清空映射按 null 提交并恢复未命名', subject_names_fixture['writes'][-1]['item:9'] is None and not subject_names)
    pg.locator('[data-testid=review-list]').click(); pg.locator('[data-testid=review-by-subject]').click(); pg.wait_for_selector('[data-testid=report-group]')
    groups = pg.locator('[data-testid=report-group]')
    check('按事物分组：最近有新报告的事物在前', groups.count() == 3 and groups.nth(0).get_attribute('data-subject') == 'item:7' and groups.nth(1).get_attribute('data-subject') == 'item:9', [groups.nth(i).get_attribute('data-subject') for i in range(groups.count())])
    dims = groups.nth(0).locator('[data-testid=report-group-dim]')
    pg.wait_for_function("() => [...document.querySelectorAll('[data-testid=report-group-dim]')].some(e => e.innerText.includes('更正版'))")
    texts = [dims.nth(i).inner_text() for i in range(dims.count())]
    check('一件事下每个维度一份：被更正过的旧财务报告不出，出更正版；AI 产出的标出；写维度名和产出方的名字，不写维度键、主体串',
          dims.count() == 2 and '合成财务' in texts[0] and '更正版' in texts[0] and '合成甲' in texts[0] and '合成风险' in texts[1] and 'AI' in texts[1] and '合成报告会话' in texts[1]
          and not any(k in ' '.join(texts) for k in ['finance', 'risk', 'user:', 'mcp:']), texts)
    check('有两个维度：给「并排看」；只有一个维度的事物不给', groups.nth(0).locator('[data-testid=report-group-side]').count() == 1 and groups.nth(1).locator('[data-testid=report-group-side]').count() == 0)

    subject = groups.first.locator('h2 span[title]')
    check('报告清单铺满内容区，对象名优先，悬停可读原键', subject.inner_text() == '合成登记对象'
          and subject.get_attribute('title') == 'item:7' and '未命名' in groups.nth(1).locator('h2').inner_text()
          and groups.first.bounding_box()['width'] >= 1300, groups.first.bounding_box())

    print('三、并排')
    groups.nth(0).locator('[data-testid=report-group-side]').click(); wait_n(pg, '[data-testid=report-doc]', 2)
    check('地址带上事物；两个维度各一份', 'subject=item%3A7' in pg.url and doc(pg, 'finance').get_attribute('data-report') == '3' and doc(pg, 'risk').get_attribute('data-report') == '2', pg.url)
    bf, br = doc(pg, 'finance').bounding_box(), doc(pg, 'risk').bounding_box()
    check('宽屏并排：两列同一行、左右挨着', abs(bf['y'] - br['y']) < 2 and br['x'] > bf['x'] + bf['width'] - 2, (bf, br))
    f = doc(pg, 'finance')
    check('正文：封面标题、明细表两行；来源写视图版本和行数', '合成·财务 2026-11' in f.inner_text() and f.locator('.wm-rp-table tbody tr').count() == 2 and '第 3 版，2 行' in f.locator('[data-testid=report-sources]').inner_text())
    check('产出方：人产出的标「人」，AI 产出的标「AI」', '人' in f.locator('[data-testid=report-producer]').inner_text() and 'AI' in doc(pg, 'risk').locator('[data-testid=report-producer]').inner_text())
    prior = f.locator('[data-testid=report-supersedes] a')
    subj = f.locator('[data-testid=report-dimension] [title="item:7"]')
    check('报告页保留对象键供悬停，并列出可点击的被更正报告编号', subj.all_inner_texts() == ['合成登记对象']
          and prior.inner_text() == '报告 #1' and prior.get_attribute('href').endswith('?report=1'))
    check('论断：类别用模板里的名字（结论）', '结论' in claim(f).inner_text())
    r = doc(pg, 'risk')
    check('AI 的反驳另外标出，但不算未处理的反驳；验收声明照模板说', r.locator('[data-testid=report-response-ai]').count() == 1 and '没有未处理的反驳' in r.locator('[data-testid=report-open-disputes]').inner_text() and '不能验收' in r.locator('[data-testid=report-gate]').inner_text())
    pg.set_viewport_size({'width': 390, 'height': 900}); painted(pg); painted(pg)  # 改了窗口宽度，等重新排版画完
    bf, br = doc(pg, 'finance').bounding_box(), doc(pg, 'risk').bounding_box()
    sw = pg.evaluate('() => document.documentElement.scrollWidth')
    check('窄屏（390）：上下排，不横向滚动', br['y'] >= bf['y'] + bf['height'] - 2 and sw <= 390, (bf, br, sw))
    pg.set_viewport_size({'width': 1440, 'height': 900})

    print('四、回应')
    c = claim(f); c.locator('[data-testid=report-respond-open]').click()
    send = c.locator('[data-testid=report-respond-send]')
    check('立场和理由都没有：「提交」不能点', send.is_disabled())
    c.locator('[data-testid=report-respond-stance] [role=radio]', has_text='反驳').click()
    check('只选了立场、理由空：还是不能点', send.is_disabled())
    c.locator('[data-testid=report-respond-reason]').fill('合成：口径不对')
    send.click()
    pg.wait_for_function("() => (document.querySelector('[data-testid=report-doc][data-dimension=finance] [data-testid=report-open-disputes]')?.textContent ?? '').includes('1 处')")
    check('交上去：请求只带论断编号、立场、理由（不带回应者、类别、位置）；回应出现在论断下，未处理的反驳 1 处，论断标出',
          log['respond'][-1:] == [{'claim_key': 'conclusion-1', 'stance': 'dispute', 'reason': '合成：口径不对'}] and claim(f).locator('[data-testid=report-response]').count() == 1 and claim(f).locator('[data-testid=report-claim-open]').count() == 1, log['respond'][-1:])
    first = RESP[-1]['id']
    btn = claim(f).locator('[data-testid=report-respond-open]')
    check('自己回应过：按钮写「改主意（现在是反驳）」', '改主意（现在是反驳）' in btn.inner_text(), btn.inner_text())
    btn.click(); c = claim(f)
    check('改主意：表单上方先列出自己上一条的全文', '你上一条（反驳）：合成：口径不对' in c.locator('[data-testid=report-respond-prev]').inner_text(), c.locator('[data-testid=report-respond-prev]').inner_text())
    c.locator('[data-testid=report-respond-stance] [role=radio]', has_text='认可').click(); c.locator('[data-testid=report-respond-reason]').fill('合成：看错了')
    c.locator('[data-testid=report-respond-send]').click()
    pg.wait_for_function("() => (document.querySelector('[data-testid=report-doc][data-dimension=finance] [data-testid=report-open-disputes]')?.textContent ?? '').includes('没有未处理的反驳')")
    rows = claim(f).locator('[data-testid=report-response]')
    olds = claim(f).locator('[data-testid=report-response-olds] summary')
    check('改主意：请求带 supersedes（自己上一条）；新的在前照常显示，旧的折进「改过主意 1 次」、划掉；未处理的反驳没了',
          log['respond'][-1].get('supersedes') == first and [rows.nth(i).get_attribute('data-replaced') for i in range(rows.count())] == ['false', 'true']
          and olds.count() == 1 and '改过主意 1 次' in olds.inner_text() and not rows.nth(1).is_visible(), (log['respond'][-1:], rows.count()))
    olds.click()
    old_reason = rows.nth(1).locator('.wm-rp-reason')
    check('展开历史：原理由仍可读，呈删除线', old_reason.is_visible() and old_reason.inner_text() == '合成：口径不对'
          and old_reason.evaluate("(el) => getComputedStyle(el).textDecorationLine") == 'line-through')
    # 409：照服务端说，回应框不关
    mode['respond'] = '409'
    w = f.locator('[data-testid=report-whole]'); w.locator('[data-testid=report-respond-open]').click()
    w.locator('[data-testid=report-respond-stance] [role=radio]', has_text='补充').click(); w.locator('[data-testid=report-respond-reason]').fill('合成：补一句')
    w.locator('[data-testid=report-respond-send]').click(); w.locator('[data-testid=report-respond-msg]').wait_for()
    check('对整份报告回应：请求不带论断编号；409 照服务端的说法提示，回应框不关、填的还在',
          'claim_key' not in log['respond'][-1] and '链头' in w.locator('[data-testid=report-respond-msg]').inner_text() and w.locator('[data-testid=report-respond-reason]').input_value() == '合成：补一句', log['respond'][-1:])
    check('409 之后「提交」还能点（可以再交一次）', not w.locator('[data-testid=report-respond-send]').is_disabled())
    mode['respond'] = 'ok'

    print('四之二、反馈表单、键盘操作与草稿')
    r = doc(pg, 'risk'); c = claim(r)
    c.locator('[data-testid=report-respond-open]').click(); c.locator('[data-testid=report-respond]').wait_for()
    radios = c.locator('[data-testid=report-respond-stance] [role=radio]')
    prob = c.locator('[data-testid=report-respond-problem]')
    focus = pg.evaluate("() => document.activeElement?.getAttribute('role')")
    check('立场是几块带说明的选项（反驳写「这条结论不成立或有错」）；打开时焦点落在立场上；框下直接写「先选一个立场」',
          '这条结论不成立或有错' in c.locator('[data-testid=report-respond-stance]').inner_text() and focus == 'radio' and prob.inner_text() == '先选一个立场', (focus, prob.inner_text()))
    pg.keyboard.press('ArrowRight')
    check('方向键选立场：焦点和选中项一起移到反驳', radios.filter(has_text='反驳').evaluate('(el) => el === document.activeElement')
          and radios.filter(has_text='反驳').get_attribute('aria-checked') == 'true')
    ta = c.locator('[data-testid=report-respond-reason]')
    check('选了反驳：标成选中；理由框提示问哪里不对、依据是什么；框下写「理由还没写」',
          radios.filter(has_text='反驳').get_attribute('aria-checked') == 'true' and '哪里不对' in (ta.get_attribute('placeholder') or '') and prob.inner_text() == '理由还没写', (ta.get_attribute('placeholder'), prob.inner_text()))
    ta.fill('合成：周转口径含寄售')
    n0 = len(log['respond'])
    c.locator('[data-testid=report-respond-close]').click()
    check('收起：草稿还在（按钮旁写「有未提交的草稿」），没发请求', c.locator('[data-testid=report-respond-draft]').count() == 1 and len(log['respond']) == n0)
    c.locator('[data-testid=report-respond-open]').click(); c.locator('[data-testid=report-respond]').wait_for(); painted(pg)
    focus = pg.evaluate("() => document.activeElement?.tagName")
    check('再打开：立场和理由都还在，焦点落在理由框', ta.input_value() == '合成：周转口径含寄售' and radios.filter(has_text='反驳').get_attribute('aria-checked') == 'true' and focus == 'TEXTAREA', focus)
    pg.keyboard.press('Control+Enter')
    c.locator('[data-testid=report-response][data-stance=dispute][data-kind=human]').wait_for()
    check('Ctrl+Enter 提交：请求带立场和理由；新回应高亮；标题行计数「反驳 2」（AI 那条也算一条）',
          len(log['respond']) == n0 + 1 and log['respond'][-1].get('stance') == 'dispute' and log['respond'][-1].get('reason') == '合成：周转口径含寄售'
          and c.locator('.wm-rp-fresh').count() == 1 and '反驳 2' in c.locator('[data-testid=report-claim-counts]').inner_text(), (log['respond'][-1:], c.locator('[data-testid=report-claim-counts]').inner_text()))

    print('五、单看一份')
    can['respond'] = False
    pg.goto(f'{M}/use/{CARD}/reports?report=1'); pg.wait_for_selector('[data-testid=report-superseded]')
    old = docs(pg)
    check('被更正过的旧报告：标出已被更正，链到新的那份', old.count() == 1 and old.get_attribute('data-report') == '1' and pg.locator('[data-testid=report-superseded] a').get_attribute('href').endswith('?report=3'))
    check('服务端没说能回应：不出回应框', pg.locator('[data-testid=report-respond-open]').count() == 0)
    pg.goto(f'{M}/use/{CARD}/reports?report=99'); pg.wait_for_selector('[data-testid=report-page-msg]')
    check('没有这份报告：照服务端说', '没有这份报告' in pg.locator('[data-testid=report-page-msg]').inner_text())

    print('六、纯文本、不露内部标识（#937 统筹）')
    pg.goto(f'{M}/use/{CARD}/reports?report=5'); pg.wait_for_selector('[data-testid=report-doc][data-report="5"] [data-testid=report-response]')
    d5 = docs(pg); t5 = d5.inner_text()
    check('带 <script>、<img onerror> 的维度名、正文文字、论断、回应理由：原样显示成文字（4 处），报告里没有 script、img 元素，脚本没跑',
          t5.count(XSS) == 4 and d5.locator('script, img').count() == 0 and pg.evaluate('() => window.__xss === undefined'), (t5.count(XSS), d5.locator('script, img').count()))
    pg.goto(f'{M}/use/{CARD}/reports?subject=item%3A7'); wait_n(pg, '[data-testid=report-doc]', 2)
    t7 = pg.locator('[data-testid=report-cols]').inner_text()
    check('并排的两份：写维度名、产出方名、位置名（「管理层（全公司）」），来源写视图名和块名；论断写「第 1 条」',
          '合成财务' in t7 and '合成风险' in t7 and '合成甲' in t7 and '经营看板（本月订单） 第 3 版，2 行' in t7 and '第 1 条' in t7 and '依据：经营看板：1' in t7, t7[:400])
    check('页面上不出内部标识：维度键、主体串（user:、mcp:）、授予串（@）、论断键、槽名、视图键都没有；取不到的名字写「未命名」',
          not any(k in t7 for k in ['finance', 'risk', 'user:', 'mcp:', '@', 'conclusion-1', 'orders', 'vk-board']) and '未命名' in t7, t7[:400])
    pg.goto(f'{M}/use/{CARD}/reports?report=5'); pg.wait_for_selector('[data-testid=report-doc][data-report="5"] [data-testid=report-response]')
    t5 = docs(pg).inner_text()
    check('没有产出方显示名时写未署名', '未署名' in docs(pg).locator('[data-testid=report-producer]').inner_text())
    check('回应者名字、范围名取不到：写「未命名」「领域成员（未命名）」，不写 user:beta、area-member@area:zeta、xss-dim',
          '领域成员（未命名）' in t5 and not any(k in t5 for k in ['user:', 'area-member', '@area', 'xss-dim', 'zeta']), t5[-300:])
    REPORTS[4]['body']['body'].append({
        'id': 'frozen-stat', 'type': 'data-view', 'component': 'stat', 'props': {'value': 'amount'},
        'display_text': '21.10%', 'data': {'columns': [{'name': 'amount', 'type': 'decimal', 'label': '比率'}], 'rows': [{'amount': 0.211}]},
    })
    pg.goto(f'{M}/use/{CARD}/reports?report=4')
    stat = docs(pg).locator('[data-node=frozen-stat] strong')
    stat.wait_for()
    check('报告统计卡直接显示冻结文本「21.10%」', stat.inner_text().strip() == '21.10%', stat.inner_text())

    print('七、章节锚点和本页目录（#1099）')
    node_ids = ['sec1', 'sec2', 'sec/%5B1%5D', 'root', 'sec/%5B1%5D']
    REPORTS[4]['body'] = {'schema_version': 2, 'title': '合成·长报告', 'body': [{'id': 'cover', 'type': 'cover', 'title': '合成·长报告', 'content': '合成摘要'}]
        + [{'id': node_id, 'type': 'section', 'title': f'第{i}节', 'children': [{'id': f't{i}', 'type': 'text', 'content': '合成正文。' * 300}]}
           for i, node_id in enumerate(node_ids, start=1)]}
    report_url = f'{M}/use/{CARD}/reports?report=4'
    root_key, nested_key = 'report-section-4-4', 'report-section-4-3'
    def jump_state(key):
        return pg.evaluate("""key => { const m = document.querySelector('.wm-bp-body').getBoundingClientRect(), el = document.getElementById(key);
          if (!el || el.tagName !== 'SECTION') return null;
          const r = el.getBoundingClientRect(); return { inView: r.top >= m.top - 2 && r.top < m.top + 120, flash: el.classList.contains('wm-anchor-flash'), node: el.dataset.node }; }""", key)
    def wait_jump(key):
        soft(lambda: pg.wait_for_function("key => document.getElementById(key)?.classList.contains('wm-anchor-flash')", arg=key, timeout=3000))
        return jump_state(key)
    # 上一组已经打开报告 4。先离开详情，让带锚点的地址重新读取长报告夹具。
    pg.goto(f'{M}/use/{CARD}/reports')
    pg.goto(f'{report_url}#{root_key}')
    pg.wait_for_selector('[data-testid=report-doc][data-report="4"] .wm-rp-body section')
    jump = wait_jump(root_key)
    check('B2：直接访问章节 root 的页面锚点，定位和高亮的是章节，全局 root 唯一', bool(jump) and jump['inView'] and jump['flash']
          and jump['node'] == 'root' and pg.locator('[id=root]').count() == 1, jump)
    links = pg.locator('[data-testid=page-toc] a')
    toc = [x.inner_text().strip() for x in links.all()]
    check('报告超过 3 节：右侧有本页目录，列出各节（封面不进）', toc == ['第1节', '第2节', '第3节', '第4节', '第5节'], toc)
    keys = [x.get_attribute('href') for x in links.all()]
    section_ids = pg.locator('.wm-rp-body section').evaluate_all('(sections) => sections.map(s => s.id)')
    check('B2：重复业务 ID 的两个章节仍有不同 DOM ID，目录和章节一一对应', len(set(section_ids)) == 5
          and keys == ['#' + k for k in section_ids] and section_ids[2] == nested_key and section_ids[4] == 'report-section-4-5', (keys, section_ids))
    links.filter(has_text='第2节').click()
    soft(lambda: pg.wait_for_function("() => location.hash === '#report-section-4-2' && document.querySelector('[data-testid=page-toc] a[aria-current=true]')?.textContent === '第2节'", timeout=5000))
    check('点目录条目：地址换成对应页面锚点，这一条高亮', urlparse(pg.url).fragment == 'report-section-4-2'
          and pg.locator('[data-testid=page-toc] a[aria-current=true]').all_inner_texts() == ['第2节'], pg.url)
    links.filter(has_text='第4节').click()
    soft(lambda: pg.wait_for_function("key => { const e = document.getElementById(key); const body = document.querySelector('.wm-bp-body'); return e && Math.abs(e.getBoundingClientRect().top - body.getBoundingClientRect().top) < 120; }", arg=root_key, timeout=3000))
    check('B2：点 root 章节目录也定位到章节', urlparse(pg.url).fragment == root_key and bool(jump_state(root_key)) and jump_state(root_key)['inView'], pg.url)
    pg.evaluate("() => { window.__copied = null; navigator.clipboard.writeText = (t) => { window.__copied = t; return Promise.resolve(); }; }")
    copy = pg.locator('.wm-rp-body section').nth(2).get_by_test_id('copy-anchor')
    if copy.count(): copy.click()
    soft(lambda: pg.wait_for_function('() => window.__copied !== null', timeout=3000))
    copied = pg.evaluate('() => window.__copied')
    check('B2：复制 repeat 展开章节时用可解析的页面锚点', copied == f'{report_url}#{nested_key}', copied)
    pg.goto(copied or f'{report_url}#{nested_key}')
    pg.wait_for_selector('[data-testid=report-doc][data-report="4"] .wm-rp-body section')
    jump = wait_jump(nested_key)
    check('B2：打开复制的 repeat 章节链接，仍定位和高亮第一处对应章节', bool(jump) and jump['inView'] and jump['flash']
          and jump['node'] == 'sec/%5B1%5D', jump)
    pg.goto(f'{M}/use/{CARD}/reports?subject=item%3A7'); wait_n(pg, '[data-testid=report-doc]', 2)
    check('并排看几份：不出目录、章节不带锚点（几份的章节键会重）', pg.locator('[data-testid=page-toc]').count() == 0 and pg.locator('.wm-rp-body section[id]').count() == 0 and pg.locator('[data-testid=copy-anchor]').count() == 0)
    b.close()
print(f'\nreport-page-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)
