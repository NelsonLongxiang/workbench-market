"""视图台页面（/use/<卡片 id>）浏览器回归；由 scripts/bench-page-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
实例里有一张真的卡片（没有台库）。是视图台的那一种：入口、取数、交表单用 page.route 截下、换成合成的应答，并记下页面发了什么。
  一、视图台：进数据视图页，台名、视图标题、两个视图页签；台标识、视图键不写在页面的字上；
  二、换视图、改筛选：地址跟着变（?v=、p.<字段>），按新的视图和筛选取数；拿这个地址重开，看到的是同一份；
      「巡检明细」那份的三张卡没写宽度：平分一整行，最右一张的右边缘和下面整行的表格对齐（统筹 11-13）；
  三、交表单：请求带视图、第几块、版本、填的值；交上去之后整页重新取数，途中换了视图就取眼前那份；版本变了、不让交，各说一句；
  四、取数没成：看不到、数据视图没开、只有一份视图（不出页签）；
  大视图：首屏先出来、其余一步步补，占位不让链接和目录跳走；数据没变不重画，按钮用最新的修订；打印前补齐；
  五、入口：没有台的卡片照原来嵌页面、不存在的卡片照原来说不存在（都走实例里真的入口）；入口 403、读不到（再试一次）。"""
import json, os, re, sys
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright, TimeoutError as PWTimeout
from copy_button import copied_by
cfg = json.load(open(sys.argv[1]))
M, CARD = cfg['base'], cfg['card']
SHOT = os.environ.get('BENCH_PAGE_SHOT')
# 对话框试点的对照截图（#1108）：给了目录就在改名对话框的两个状态各存一张；不给不截、不影响断言
DIALOG_SHOT_DIR = os.environ.get('WM_DIALOG_SHOT_DIR')
def dialog_shot(name):
    if DIALOG_SHOT_DIR:
        os.makedirs(DIALOG_SHOT_DIR, exist_ok=True); pg.screenshot(path=os.path.join(DIALOG_SHOT_DIR, name), animations='disabled')
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

SLUG = 'synth-bench-slug'
ENTRY = {'bench': {'slug': SLUG, 'title': '合成·巡检台', 'workbench_id': 4242}, 'version': 5, 'title': '合成巡检总览', 'default_view': 'vk-board',
         'views': [{'key': 'vk-board', 'title': '巡检看板'}, {'key': 'vk-rows', 'title': '巡检明细'}]}
# #761 页内刷新：席位改了视图描述之后的两个新入口形态——改总标题、加一份视图；把当前那份删掉
ENTRY2 = {**ENTRY, 'version': 6, 'title': '合成巡检总览·二',
          'views': [{'key': 'vk-board', 'title': '巡检看板'}, {'key': 'vk-rows', 'title': '巡检明细'}, {'key': 'vk-extra', 'title': '新加的视角'}]}
ENTRY3 = {**ENTRY, 'version': 7, 'title': '合成巡检总览·三', 'views': [ENTRY['views'][0]]}
# #1099 页签多的台：20 份视图
# 页签总宽要稳稳超出页签条：20 个时贴着边，CI 上没有中文字体、字形变窄就放得下了（#1603 撞过），改成 40 个，换哪种字体都放不下。
# 开着的选靠右的那个（第 33 个）：页签条现在独占一行，字形窄时前二十几个都露得全，选第 20 个就挤不走第一个
MANY = {**ENTRY, 'views': ENTRY['views'] + [{'key': f'vk-x{i}', 'title': f'合成视角{i}'} for i in range(38)]}
SITE = {'name': 'site', 'kind': 'search', 'label': '区域'}
OWNER = {'name': 'owner', 'kind': 'search', 'label': '负责人'}
FORM = {'type': 'form', 'title': '登记一次巡检', 'span': 6, 'columns': [{'name': 'site', 'type': 'text', 'label': '区域', 'required': True}, {'name': 'n', 'type': 'integer', 'label': '件数'}, {'name': 'day', 'type': 'date', 'label': '哪天'}, {'name': 'at', 'type': 'datetime', 'label': '几点'}], 'submit_label': '登记'}
XSS = '<script>window.__xss=1</script><img src=x onerror="window.__xss=2">'
RECORDS = {'type': 'records', 'title': '下一动作', 'title_col': 't', 'badges': ['st'], 'fields': ['who', 'purpose'], 'details': ['note'], 'date_col': 'day',
           'links': [{'col': 'url', 'label': '查看依据'}, {'col': 'url2', 'label': '打开资料'}, {'view': 'vk-rows', 'params': {'site': 'who'}, 'label': '看明细'}], 'value_labels': {'st': {'open': {'text': '进行中', 'tone': 'warning'}}}, 'page_size': 5, 'span': 12,
           'data': {'columns': [{'name': 't', 'type': 'text', 'label': '动作'}, {'name': 'st', 'type': 'text', 'label': '状态'}, {'name': 'who', 'type': 'text', 'label': '负责人'}, {'name': 'purpose', 'type': 'text', 'label': '目的'},
                                {'name': 'note', 'type': 'text', 'label': '说明'}, {'name': 'day', 'type': 'date', 'label': '约定时间'}, {'name': 'url', 'type': 'text', 'label': '来源'}, {'name': 'url2', 'type': 'text', 'label': '资料'}],
                    'rows': [{'t': XSS, 'st': 'open', 'who': None, 'purpose': '长' * 200, 'note': XSS, 'day': None, 'url': 'https://ok.example/doc', 'url2': 'javascript:alert(1)'}]
                            + [{'t': f'合成动作{i}', 'st': 'weird', 'who': '合成乙', 'purpose': '短', 'note': '短', 'day': '2026-11-21', 'url': None, 'url2': None} for i in range(2, 8)], 'truncated': False},
           'link_targets': [[{'href': 'https://ok.example/doc', 'host': 'ok.example'}, None, None]] + [[None, None, None] for _ in range(2, 8)]}
FORMAT_COLUMNS = [
    {'name': 'amount', 'label': '金额', 'type': 'decimal', 'format': {'unit': '万', 'decimals': 2}},
    {'name': 'ratio', 'label': '比例', 'type': 'decimal', 'format': {'percent': True, 'decimals': 2}},
    {'name': 'raw', 'label': '来源校验', 'type': 'text', 'detail_only': True},
]
FORMAT_ROW = {'amount': 7000, 'ratio': 0.15, 'raw': '7000.00000001'}
FORMAT_CONTEXT = {'view': 'vk-board', 'version': 5, 'block': 1, 'revision': 'a' * 64, 'params': {}}

LABELS_COLUMNS = [{'name': 'band', 'type': 'text', 'label': '金额分段'}, {'name': 'n', 'type': 'integer', 'label': '单数'}, {'name': 'avg', 'type': 'decimal', 'label': '平均金额', 'format': {'decimals': 1}}]
LABELS_ROWS = [{'band': 'lt10', 'n': 3, 'avg': 4.25}, {'band': 'ge10', 'n': 2, 'avg': 15}, {'band': 'odd', 'n': 1, 'avg': 7}]
# 大视图：十四张表、每张 120 行，每张都选过一页 200 行，一口气画完会把浏览器卡住。big 里记着修订（别人写了这个台就变）、改过的那一格
BIG_TABLES, BIG_ROWS = 14, 120
BIG_COLS = [{'name': 'id', 'type': 'integer', 'label': '编号'}, {'name': 'sku', 'type': 'text', 'label': '货号'}, {'name': 'n', 'type': 'decimal', 'label': '数量', 'format': {'decimals': 1}},
            {'name': 'm', 'type': 'decimal', 'label': '金额', 'format': {'decimals': 2}}, {'name': 'k', 'type': 'decimal', 'label': '件重', 'format': {'decimals': 3}}]
big = {'rev': 'a', 'cell': None}
def big_context(i): return {'view': 'vk-board', 'version': 5, 'block': i, 'revision': big['rev'] * 64, 'params': {}}
def big_result(view, params):
    rows = lambda i: [{'id': r, 'sku': big['cell'] if big['cell'] and i == 3 and r == 0 else f'SYN-{i}-{r}', 'n': r * 1.5, 'm': r * 12.25, 'k': r / 8} for r in range(BIG_ROWS)]
    blocks = [{'type': 'stat', 'title': '合成总数', 'value': 'v', 'data': {'columns': [{'name': 'v', 'type': 'integer'}], 'rows': [{'v': BIG_TABLES * BIG_ROWS}]}}]
    blocks += [{'type': 'table', 'title': f'合成大表 {i}', 'span': 12, 'page_size': 200, 'data': {'columns': BIG_COLS, 'rows': rows(i)}, 'table_context': big_context(i)} for i in range(1, BIG_TABLES + 1)]
    return {**ENTRY, 'view': {'key': view, 'title': '巡检看板'}, 'params': params, 'blocks': blocks, 'cursor': 'cursor-' + big['rev']}

# 空块：没写条件的、视图里写死条件的、引用筛选栏的，加上有行但没有大于 0 的数的占比图；最后一张有数，用来量上面几块占了多高
NONE = {'columns': [{'name': 'site', 'type': 'text', 'label': '区域'}], 'rows': [], 'truncated': False}
LONG = '合成的一张标题很长的明细表：上半年各仓各周的巡检记录，按区域和负责人排'
ALL_DONE = '都办完了；新的整改单开出来以后会自己出现在这里，不用刷新页面，也不用再去别处找。要看以前办完的，把上面的区域换一个'  # 够长：390 宽时换什么字体都要折行
def where(value): return {'dataset': 'd', 'filter': [{'col': 'site', 'op': '=', 'value': value}]}
def empties(view, params):
    return {'title': ENTRY['title'], 'version': 5, 'view': {'key': view, 'title': '巡检看板'}, 'params': params, 'blocks': [
        {'type': 'filter-bar', 'fields': [SITE], 'span': 12},
        {'type': 'table', 'title': '还没登记的表', 'span': 12, 'query': {'dataset': 'd'}, 'data': NONE},
        {'type': 'table', 'title': LONG, 'span': 12, 'query': where('写死的'), 'data': NONE},
        {'type': 'bar', 'title': '选了区域才有', 'x': 'site', 'y': 'n', 'span': 6, 'query': where('$site'), 'data': NONE},
        {'type': 'pie', 'title': '全是零的占比', 'label': 'site', 'value': 'n', 'span': 6, 'query': {'dataset': 'd'}, 'data': {'columns': NONE['columns'] + [{'name': 'n', 'type': 'integer', 'label': '次数'}], 'rows': [{'site': '东区', 'n': 0}], 'truncated': False}},
        {'type': 'stat', 'title': '最近一次', 'value': 'n', 'span': 3, 'query': {'dataset': 'd'}, 'data': NONE},
        {'type': 'stat', 'title': '本月巡检', 'value': 'n', 'span': 3, 'data': {'columns': [{'name': 'n', 'type': 'integer', 'label': '次数'}], 'rows': [{'n': 4}], 'truncated': False}},
        {'type': 'records', 'title': '自己写了说法的', 'title_col': 'site', 'span': 12, 'query': where('写死的'), 'empty_text': ALL_DONE, 'data': NONE},
        {'type': 'records', 'title': '没写说法的记录', 'title_col': 'site', 'span': 12, 'query': where('写死的'), 'data': NONE},
        {'type': 'table', 'title': '有数的表', 'span': 12, 'query': {'dataset': 'd'}, 'data': {**NONE, 'rows': [{'site': '东区'}]}},
    ]}

# 每块占几栏（None：没写）：前三行正好占满，后面的行都没占满
SPANS = [('stat', 3), ('stat', 3), ('stat', 3), ('stat', 3), ('stat', 3), ('stat', 3), ('bar', 6), ('bar', 6), ('line', 6), ('stat', 3), ('stat', 3), ('stat', 3), ('bar', 6), ('table', 12), ('stat', 3), ('bar', 6), ('table', 12), ('stat', 4), ('stat', 4), ('bar', None), ('stat', None)]
def spans(view, params):
    data = {'columns': [{'name': 'site', 'type': 'text', 'label': '区域'}, {'name': 'n', 'type': 'integer', 'label': '次数'}], 'rows': [{'site': '东区', 'n': 21}, {'site': '西区', 'n': 42}], 'truncated': False}
    of = {'stat': {'value': 'n'}, 'bar': {'x': 'site', 'y': 'n'}, 'line': {'x': 'site', 'y': 'n'}, 'table': {}}
    return {**ENTRY, 'view': {'key': view, 'title': '巡检看板'}, 'params': params, 'blocks': [{'type': t, 'title': f'第 {i + 1} 块', **of[t], **({'span': n} if n else {}), 'data': data} for i, (t, n) in enumerate(SPANS)]}

def view_result(view, params):
    if mode.get('big'): return big_result(view, params)
    if mode.get('spans'): return spans(view, params)
    if mode.get('empties'): return empties(view, params)
    if mode.get('synced'):
        return {**ENTRY, 'view': {'key': view, 'title': '巡检看板'}, 'params': params, 'blocks': [{'type': 'table', 'title': '合成同步记录', 'data': {'columns': [{'name': 's', 'type': 'text', 'label': '来源'}, {'name': 'at', 'type': 'datetime', 'label': '同步时间'}], 'rows': [{'s': '合成来源', 'at': mode['synced']}]}}]}
    # #1118 1b：柱状图横轴、下拉按 value_labels 显示说法；查询列覆盖的小数位（列的 format.decimals）照写
    if mode.get('labels'):
        data = {'columns': LABELS_COLUMNS, 'rows': LABELS_ROWS}
        return {**ENTRY, 'view': {'key': view, 'title': '巡检看板'}, 'params': params, 'blocks': [
            {'type': 'filter-bar', 'fields': [{'name': 'stage', 'kind': 'select', 'label': '阶段', 'options': ['p0', 'p1', 'p9']}], 'value_labels': {'stage': {'p0': '首单', 'p1': '复购'}}, 'span': 12},
            {'type': 'bar', 'title': '按金额分段', 'x': 'band', 'y': 'n', 'span': 6, 'value_labels': {'band': {'lt10': '少于 10', 'ge10': '10 及以上'}}, 'data': data},
            {'type': 'table', 'title': '分段明细', 'span': 6, 'data': data},
        ]}
    if mode.get('format'):
        data = {'columns': FORMAT_COLUMNS, 'rows': [FORMAT_ROW]}
        return {**ENTRY, 'view': {'key': view, 'title': '巡检看板'}, 'params': params, 'blocks': [
            {'type': 'stat', 'title': '合成金额', 'value': 'amount', 'data': data},
            {'type': 'table', 'title': '合成明细', 'data': data, 'table_context': FORMAT_CONTEXT},
        ]}
    if mode.get('records') in ('on', 'truncated', 'one'):
        block = RECORDS if mode['records'] == 'on' else {**RECORDS, 'data': {**RECORDS['data'], **({'truncated': True} if mode['records'] == 'truncated' else {'rows': RECORDS['data']['rows'][:1]})}}
        return {'title': ENTRY['title'], 'version': 5, 'view': {'key': view, 'title': '巡检看板'}, 'params': params, 'blocks': [block]}
    vt = next((v['title'] for v in MANY['views'] + ENTRY2['views'] if v['key'] == view), view)
    n = 63 if not params.get('site') else 7
    rows = [{'site': '东区', 'n': 21, 'state': '正常'}, {'site': '西区', 'n': 42, 'state': '待查'}] if not params.get('site') else [{'site': params['site'], 'n': 7, 'state': '正常'}]
    blocks = [{'type': 'filter-bar', 'fields': [SITE, OWNER] if mode['filters'] == 'two' else [SITE], 'span': 12},
              {'type': 'stat', 'title': '本月巡检', 'unit': '次', 'value': 'v', 'span': 3, 'data': {'columns': [{'name': 'v', 'type': 'integer'}], 'rows': [{'v': n}]}},
              {'type': 'progress', 'title': '完成度', 'value': 'v', 'total': 80, 'span': 3, 'data': {'columns': [{'name': 'v', 'type': 'integer'}], 'rows': [{'v': n}]}}]
    if view == 'vk-board':
        blocks += [{'type': 'bar', 'title': '各区巡检次数', 'x': 'site', 'y': 'n', 'span': 6, 'data': {'columns': [{'name': 'site', 'type': 'text'}, {'name': 'n', 'type': 'integer'}], 'rows': rows}},
                   {'type': 'table', 'title': '巡检记录', 'span': 6, 'data': {'columns': [{'name': 'site', 'type': 'text', 'label': '区域'}, {'name': 'n', 'type': 'integer', 'label': '次数'}, {'name': 'state', 'type': 'text', 'label': ''}], 'rows': rows}}, {**FORM, 'can_submit': True},
                   {**FORM, 'title': '改巡检计划', 'can_submit': False, 'span': 12}]
    else:
        # 这份视图的卡都不写宽度：统计、进度，再加一张进度，三张平分一整行
        for blk in blocks[1:]: blk.pop('span', None)
        blocks += [{'type': 'progress', 'title': '本周完成度', 'value': 'v', 'total': 20, 'data': {'columns': [{'name': 'v', 'type': 'integer'}], 'rows': [{'v': 5}]}}]
        blocks += [{'type': 'table', 'title': '明细', 'span': 12, 'data': {'columns': [{'name': 'site', 'type': 'text'}, {'name': 'n', 'type': 'integer'}], 'rows': rows}}]
    if mode.get('stat_render') == 'broken':
        del blocks[1]['data']['rows']
    if mode.get('stat_render') == 'recovered':
        blocks[1]['data']['rows'] = [{'v': 71}]
    return {'title': ENTRY['title'], 'version': 5, 'view': {'key': view, 'title': vt}, 'params': params, 'blocks': blocks}

log = {'entry': 0, 'render': [], 'form': [], 'title': []}
mode = {'entry': 'ok', 'render': 'ok', 'form': 'ok', 'title': 'ok', 'filters': 'one'}
held = []  # 压住不回的取数（render 应答由测试自己放行）
held_entry = []  # 压住不回的入口应答
# 改台名（#905）：管理层的入口带 can.rename；台名改了以后入口照新名字回
# 卡片名（#927）：能改名的人的入口里带 card_title（卡片现在的名字），「跟卡片同名」照它出不出
mgr = {'title': ENTRY['bench']['title'], 'card': ENTRY['bench']['title']}
def mgr_entry(): return {**ENTRY, 'bench': {**ENTRY['bench'], 'title': mgr['title'], 'card_title': mgr['card']}, 'can': {'rename': True}}
def fake(route, body, status=200): route.fulfill(status=status, content_type='application/json', body=json.dumps(body))
TIMED_OUT = ({'error': 'timeout', 'message': '台库操作超过时限'}, 504)
def on_bv(route):
    u = urlparse(route.request.url); parts = u.path.split('/')
    if parts[3] not in (str(CARD), SLUG): return route.continue_()  # 别的卡片走实例里真的入口（#1086：按台标识打开的也截下）
    rest = '/'.join(parts[4:])
    if rest == 'entry':
        log['entry'] += 1
        if mode['entry'] == '403': return fake(route, {'error': 'bench_views_forbidden'}, 403)
        if mode['entry'] == '404': return fake(route, {'error': 'bench_not_found'}, 404)
        if mode['entry'] == '500': return fake(route, {'error': 'internal'}, 500)
        if mode['entry'] == '401': return fake(route, {'error': 'auth_required'}, 401)
        if mode['entry'] == 'one': return fake(route, {**ENTRY, 'views': ENTRY['views'][:1]})
        if mode['entry'] == 'v2': return fake(route, ENTRY2)
        if mode['entry'] == 'v3': return fake(route, ENTRY3)
        if mode['entry'] == 'mgr': return fake(route, mgr_entry())
        if mode['entry'] == 'reports': return fake(route, {**ENTRY, 'can': {'reports': True}})
        if mode['entry'] == 'many': return fake(route, MANY)
        if mode['entry'] == 'hold': held_entry.append((route, mgr_entry())); return None  # 应答照发出那一刻的名字，由测试晚些放行
        return fake(route, ENTRY)
    if rest == 'render':
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        params = {k[2:]: v for k, v in q.items() if k.startswith('p.')}
        log['render'].append((q.get('view'), params))
        if mode['render'] == 'hold': held.append((route, q.get('view') or 'vk-board', params)); return None
        if mode['render'] == '403': return fake(route, {'error': 'bench_views_forbidden'}, 403)
        if mode['render'] == 'off': return fake(route, {'error': 'bench_views_off'}, 404)
        if mode['render'] == 'slow': return fake(route, *TIMED_OUT)
        return fake(route, view_result(q.get('view') or 'vk-board', params))
    if rest == 'changes' and mode.get('big'): return fake(route, {'cursor': 'cursor-' + big['rev']})
    if rest == 'table/row' and mode.get('big'):
        body = json.loads(route.request.post_data or '{}'); log.setdefault('row', []).append(body)
        return fake(route, {'error': 'conflict'}, 409)
    if rest == 'table/row' and mode.get('format'):
        return fake(route, {**FORMAT_CONTEXT, 'dataset_title': '合成明细', 'dataset_description': mode.get('dataset_description', ''), 'filter_labels': {},
                            'row': FORMAT_ROW, 'columns': FORMAT_COLUMNS, 'source_status': 'original-row',
                            'source_message': '已找到对应原行', 'source_rows': [], 'source_columns': []})
    if rest == 'form':
        log['form'].append(json.loads(route.request.post_data or '{}'))
        if mode['form'] == '409': return fake(route, {'error': 'conflict', 'message': '版本变了'}, 409)
        if mode['form'] == '403': return fake(route, {'error': 'bench_views_forbidden'}, 403)
        return fake(route, {'ok': True})
    if rest == 'workbench':  # #1086 对应卡片
        body = json.loads(route.request.post_data or '{}'); log.setdefault('link', []).append(body)
        return fake(route, {'bench': {**mgr_entry()['bench'], 'workbench_id': body.get('workbench_id')}, 'changed': True})
    if rest == 'title':
        body = json.loads(route.request.post_data or '{}'); log['title'].append(body)
        if mode['title'] == '409': return fake(route, {'error': 'conflict', 'message': '台的名字已经被改过了，先重新读一次再改'}, 409)
        nt = mgr['card'] if body.get('from_card') is True else body.get('title', mgr['title'])
        changed = nt != mgr['title']; mgr['title'] = nt
        return fake(route, {'bench': mgr_entry()['bench'], 'changed': changed})
    return fake(route, {'error': 'not_found'}, 404)

def q_of(pg): return {k: v[0] for k, v in parse_qs(urlparse(pg.url).query).items()}
def body_text(pg): return pg.locator('body').inner_text()
def chosen(pg, name):
    """筛选栏里这一项现在选的是什么；没选就是空的"""
    at = pg.locator(f'[data-filter={name}] .ant-select-selection-item')
    return at.inner_text() if at.count() else ''
def until(pg, pred, timeout_ms=10000):
    """等这边记下的状态（请求日志之类，页面看不到）成立：每 20 毫秒看一次，期间照常处理截下的请求；等到了返回 True，到点返回 False（由后面的断言报）"""
    for _ in range(max(1, timeout_ms // 20)):
        if pred(): return True
        pg.wait_for_timeout(20)
    return pred()

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900}, permissions=['clipboard-read'])
    # 切回标签页重新取入口有 30 秒节流：测试里把页面的 Date.now 往后拨（window.__wmShift 毫秒），不真等
    ctx.add_init_script("(() => { const real = Date.now.bind(Date); window.__wmShift = 0; Date.now = () => real() + window.__wmShift; })()")
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['alpha_session'], 'url': M}])
    pg = ctx.new_page(); pg.set_default_timeout(10000)
    pg.route('**/api/bench-views/**', on_bv)

    def manage(item):
        """管台的动作收在「管理」里：点开，点那一件"""
        pg.get_by_test_id('bar-manage').click(); pg.get_by_test_id(item).click()
    def managed():
        """「管理」里现在有哪几件；没有「管理」就是 None"""
        if pg.get_by_test_id('bar-manage').count() == 0: return None
        pg.get_by_test_id('bar-manage').click(); menu = pg.locator('.ant-dropdown:not(.ant-dropdown-hidden) [role=menuitem]'); menu.first.wait_for(); pg.wait_for_timeout(300)
        got = [t.strip() for t in menu.all_inner_texts()]; pg.get_by_test_id('bar-manage').click(); pg.locator('.ant-dropdown:not(.ant-dropdown-hidden)').wait_for(state='detached')
        return got

    print('一、视图台')
    pg.goto(f'{M}/use/{CARD}')
    pg.wait_for_selector('[data-testid=bench-page] [data-bb=stat][data-bb-state=ready]')
    pg.wait_for_selector('[data-bb=bar][data-bb-state=ready]')
    if SHOT: pg.wait_for_timeout(600); pg.screenshot(path=SHOT)  # 只为截图等图表的动画走完，不影响后面的断言
    tabs = [t.inner_text() for t in pg.locator('[data-testid=bench-page-tab]').all()]
    check('进的是数据视图页：顶栏台名「合成·巡检台」，旁边是视图自己的标题「合成巡检总览」', pg.locator('[data-testid=bench-page-name]').inner_text() == '合成·巡检台' and pg.locator('[data-testid=bench-page-title]').inner_text() == '合成巡检总览')
    check('两个视图页签，按入口的次序；默认那一份选中', tabs == ['巡检看板', '巡检明细'] and pg.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检看板', tabs)
    check('第一次取数取的是默认那一份，没带筛选', log['render'][:1] == [('vk-board', {})], log['render'])
    check('块都在：筛选栏、统计、进度、柱图、表格、两张表单，带外框', all(pg.locator(f'[data-bb={k}][data-bb-frame=card]').count() == (2 if k == 'form' else 1) for k in ('filter-bar', 'stat', 'progress', 'bar', 'table', 'form')))
    deny = pg.locator('[data-bb=form]').nth(1)
    check('表单块 can_submit 是 false：那一块按钮不可点、旁边说不能填、找管理层开通；另一块照常能交', deny.locator('button[type=submit]').is_disabled() and '你的账号不能在这个台上填表' in deny.inner_text() and '请管理层为你开通' in deny.inner_text() and not pg.locator('[data-bb=form]').nth(0).locator('button[type=submit]').is_disabled())
    t = body_text(pg)
    check('台标识、视图键、卡片背后的编号不写在页面的字上', SLUG not in t and 'vk-' not in t and '4242' not in t)
    check('浏览器标签页标题：视图标题 · 台名', pg.title() == '合成巡检总览 · 合成·巡检台', pg.title())
    check('「详情」去这张卡片的详情页；只有这一件就不收进「管理」', pg.locator('a[data-testid=bench-page-detail]').get_attribute('href') == f'/market/wb/{CARD}' and managed() is None)
    rows = pg.evaluate("() => ['.wm-use-bar', '.wm-bp-head', '.wm-bp-body'].map((s) => document.querySelector(s).getBoundingClientRect()).map((r) => [Math.round(r.top), Math.round(r.height)])")
    check('顶上只有一条顶栏加一排页签，合起来不到 100 像素，正文紧接着', rows[0][0] == 0 and rows[2][0] == rows[0][1] + rows[1][1] < 100, rows)
    check('没有嵌页面的框', pg.locator('iframe').count() == 0)
    heads = [h.inner_text().strip() for h in pg.locator('[data-bb=table] th').all()]
    # 统筹 11-13 后改定（阶段四验收要求）：没配说明名的列，表头写「第 N 列」，悬停也不露键名；夹具里 state 那一列故意没配说明名
    th_html = pg.locator('[data-bb=table] thead').inner_html()
    check('表头：有列标题用列标题；没配说明名的那一列写「第 3 列」，表头文字和悬停都不露视图定义里的原始键名', heads[:3] == ['区域', '次数', '第 3 列'] and not any(k in heads for k in ('site', 'n', 'state')) and 'state' not in th_html, (heads, th_html[:200]))
    hs = pg.evaluate("() => ['stat','progress','bar'].map(k => document.querySelector(`[data-bb=${k}]`).getBoundingClientRect().height)")
    check('统计卡、进度按内容的高度，不跟同一行的柱图撑高', hs[0] < hs[2] * 0.6 and hs[1] < hs[2] * 0.6, hs)

    print('二、换视图、改筛选')
    n0 = len(log['render'])
    # 换视图时先回骨架：把下一次取数扣住，看新数据回来之前正文不是上一份视图的
    held = []
    pg.route(re.compile(r'/api/bench-views/[^/]+/render'), lambda r: held.append(r))
    pg.locator('[data-testid=bench-page-tab]', has_text='巡检明细').click()
    pg.wait_for_selector('[data-testid=bench-page-loading]')
    check('换视图：新数据回来之前正文是骨架，不留着上一份视图的块', pg.locator('[data-bb]').count() == 0 and pg.locator('[data-testid=bench-page-loading]').count() == 1)
    pg.unroute(re.compile(r'/api/bench-views/[^/]+/render'))
    for r in held: on_bv(r)

    pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-tab][aria-selected=true]')?.textContent === '巡检明细'")
    pg.wait_for_selector('[data-bb=table] >> text=明细')
    check('换到「巡检明细」：地址带 v，按它取数', q_of(pg).get('v') == 'vk-rows' and log['render'][n0:][-1:] == [('vk-rows', {})], (pg.url, log['render'][n0:]))
    pg.wait_for_function("() => document.querySelectorAll('[data-bb=progress][data-bb-state=ready]').length === 2")
    r = pg.evaluate("() => ({ cards: [...document.querySelectorAll('[data-bb=stat],[data-bb=progress]')].map(e => { const b = e.getBoundingClientRect(); return [b.left, b.right, b.top]; }), table: (b => [b.left, b.right])(document.querySelector('[data-bb=table]').getBoundingClientRect()) })")
    ws = [c[1] - c[0] for c in r['cards']]
    check('三张没写宽度的卡同在一行、一样宽，最右一张的右边缘和整行表格的右边缘对齐（左边缘也对齐）',
          len(r['cards']) == 3 and len({round(c[2]) for c in r['cards']}) == 1 and max(ws) - min(ws) <= 1
          and abs(r['cards'][-1][1] - r['table'][1]) <= 1 and abs(r['cards'][0][0] - r['table'][0]) <= 1, r)
    inp = pg.locator('[data-filter=site] input')
    inp.fill('北区'); inp.press('Enter')
    pg.wait_for_function("() => new URLSearchParams(location.search).get('p.site') === '北区'")
    pg.wait_for_selector('[data-bb=stat] >> text=7')
    check('改筛选：地址带 p.site，按新的值取数', log['render'][-1] == ('vk-rows', {'site': '北区'}), log['render'][-3:])
    url = pg.url
    pg2 = ctx.new_page(); pg2.route('**/api/bench-views/**', on_bv)
    n1 = len(log['render'])
    pg2.goto(url); pg2.wait_for_selector('[data-bb=stat][data-bb-state=ready] >> text=7')
    check('拿这个地址重开：同一份视图、同一个筛选', log['render'][n1:][:1] == [('vk-rows', {'site': '北区'})] and pg2.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检明细' and chosen(pg2, 'site') == '北区', log['render'][n1:])
    pg2.close()
    # #1118 5a：直接页签路径；沿原 page.route 合成应答，验证真实浏览器路由与历史。
    deep = ctx.new_page(); deep.route('**/api/bench-views/**', on_bv)
    deep.goto(M + f'/use/{CARD}/vk-rows?p.site=%E5%8C%97%E5%8C%BA')
    deep.wait_for_selector('[data-bb=stat][data-bb-state=ready] >> text=7')
    check('路径页签直接打开：页签和筛选对应，不再空白', deep.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检明细' and chosen(deep, 'site') == '北区' and log['render'][-1] == ('vk-rows', {'site': '北区'}))
    deep.reload(); deep.wait_for_selector('[data-bb=stat][data-bb-state=ready] >> text=7')
    check('路径刷新保留页签与筛选', urlparse(deep.url).path.endswith('/vk-rows') and q_of(deep).get('p.site') == '北区' and log['render'][-1] == ('vk-rows', {'site': '北区'}))
    deep.locator('[data-filter=site] input').fill('东区'); deep.locator('[data-filter=site] input').press('Enter')
    deep.wait_for_function("() => new URLSearchParams(location.search).get('p.site') === '东区'")
    deep.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    check('路径里改筛选仍在该页签，不产生冲突v', urlparse(deep.url).path.endswith('/vk-rows') and 'v' not in q_of(deep) and log['render'][-1] == ('vk-rows', {'site': '东区'}))
    deep.locator('[data-testid=bench-page-tab]', has_text='巡检看板').click(); deep.wait_for_selector('[data-bb=form]')
    check('路径换页签：换路径并清旧筛选', urlparse(deep.url).path.endswith('/vk-board') and 'p.site' not in q_of(deep))
    back = lambda: until(deep, lambda: chosen(deep, 'site') == '东区')  # 两个页签都有这个筛选，换过来之前框就在，所以等的是里面的值
    deep.go_back(); check('路径后退恢复上一页签和筛选', back() and urlparse(deep.url).path.endswith('/vk-rows'))
    deep.go_forward(); deep.wait_for_selector('[data-bb=form]')
    check('路径前进恢复下一页签', urlparse(deep.url).path.endswith('/vk-board'))
    deep.go_back(); back()
    block = deep.locator('[data-testid=copy-anchor]').last.get_attribute('data-anchor')
    deep.goto(deep.url.split('#')[0] + '#' + block); deep.reload(); deep.wait_for_selector('[data-filter=site] input')
    check('路径加块锚点刷新仍能定位该视图的块', urlparse(deep.url).fragment == block and deep.evaluate('(key) => !!document.getElementById(key)', block) and chosen(deep, 'site') == '东区')
    deep.goto(M + f'/use/{CARD}/vk-board?v=vk-rows'); deep.wait_for_selector('[data-bb=form]')
    check('路径优先于旧v参数', deep.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检看板')
    deep.goto(M + f'/use/{CARD}/missing?v=vk-rows'); deep.wait_for_selector('[data-bb=form]')
    check('未知路径页签照入口默认，不被v改成另一页', deep.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检看板')
    deep.goto(M + f'/use/{CARD}/reports'); deep.wait_for_selector('[data-testid=report-page]')
    check('reports保留原报告入口，不当成普通页签', deep.locator('[data-testid=bench-page]').count() == 0)
    deep.close()
    pg.go_back(); pg.wait_for_function("() => !new URLSearchParams(location.search).has('p.site')")
    pg.go_back(); pg.wait_for_function("() => !new URLSearchParams(location.search).has('v')")
    pg.wait_for_selector('[data-bb=form]')
    check('后退两次回到默认那一份（换视图、改筛选各记一步）', pg.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检看板')

    print('三、交表单')
    form = pg.locator('[data-bb=form]').first
    form.locator('textarea').fill('南区'); form.locator('input').first.fill('3')
    n2 = len(log['render'])
    form.locator('button[type=submit]').click()
    form.locator('.ant-alert-success').wait_for()
    until(pg, lambda: len(log['form']) > 0 and len(log['render']) > n2)  # 等交表单的请求记下了、整页的重新取数也发出去了（不固定睡）
    check('请求带视图、第几块（从 0 数）、版本、填的值', log['form'][-1:] == [{'view': 'vk-board', 'block': 5, 'version': 5, 'values': {'site': '南区', 'n': 3}}], log['form'])
    check('交上去了：说「已经交上去了」，整页按现在的视图重新取了一次', '已经交上去了' in form.inner_text() and len(log['render']) > n2 and log['render'][-1] == ('vk-board', {}), log['render'][n2:])
    form.locator('textarea').fill('北区'); sent = len(log['form'])
    for i, name in enumerate(('昨天', '现在')):
        form.locator('.ant-picker').nth(i).click(); pg.locator('.ant-picker-dropdown:visible:not(.ant-slide-up-leave) .ant-picker-presets li', has_text=name).click()
    form.locator('button[type=submit]').click(); until(pg, lambda: len(log['form']) > sent)
    got, now = log['form'][-1]['values'], datetime.now(timezone.utc)
    check('日期和时刻：点一下「昨天」「现在」就填好，不用打字，也不用再点确定', got.get('day') == pg.evaluate("() => { const d = new Date(Date.now() - 864e5); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-'); }")
          and abs((datetime.fromisoformat(got.get('at', '2000-01-01T00:00:00.000Z').replace('Z', '+00:00')) - now).total_seconds()) < 120, got)
    pg.set_viewport_size({'width': 1093, 'height': 614}); form.locator('.ant-picker').nth(1).click(); pg.wait_for_timeout(500)
    room = pg.evaluate("() => { const r = document.querySelector('.ant-picker-dropdown:not(.ant-picker-dropdown-hidden)').getBoundingClientRect(); return [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom].map(Math.round); }")
    small = pg.evaluate(open('scripts/lib/mouse-targets.js', encoding='utf-8').read(), '.ant-picker-dropdown:not(.ant-picker-dropdown-hidden)')
    check('125% 缩放（1093×614）：选时刻的那一块在窗口里（顶多顶上那 4 像素空边贴出去），每一处都点得中', min(room) >= -4 and small == [], [room, small])
    pg.keyboard.press('Escape'); pg.set_viewport_size({'width': 1440, 'height': 900})
    # 交上去的应答还在路上，人已经换到别的视图：回来以后按眼前这份重新取，不把上一份盖回来
    late = []; pg.route(re.compile(r'/api/bench-views/[^/]+/form$'), lambda r: late.append(r))
    form.locator('textarea').fill('南区'); form.locator('button[type=submit]').click(); until(pg, lambda: len(late) == 1)
    pg.locator('[data-testid=bench-page-tab]', has_text='巡检明细').click(); pg.wait_for_selector('[data-bb=table] >> text=明细')
    n2 = len(log['render']); pg.unroute(re.compile(r'/api/bench-views/[^/]+/form$')); on_bv(late[0]); until(pg, lambda: len(log['render']) > n2); pg.wait_for_timeout(400)
    check('交上去的途中换了视图：重新取的是眼前这份，页面还是「巡检明细」', log['render'][n2:] == [('vk-rows', {})] and pg.locator('[data-bb=form]').count() == 0 and pg.locator('[data-bb=table] >> text=明细').count() >= 1, log['render'][n2:])
    pg.locator('[data-testid=bench-page-tab]', has_text='巡检看板').click(); form.locator('textarea').wait_for()
    mode['form'] = '409'
    form.locator('textarea').fill('南区'); form.locator('button[type=submit]').click()
    form.locator('.ant-alert-warning').wait_for()
    check('版本变了（409）：说页面过期了', '这个页面过期了' in form.inner_text(), form.inner_text())
    mode['form'] = '403'
    form.locator('textarea').fill('南区'); form.locator('button[type=submit]').click()
    pg.wait_for_function("() => document.querySelector('[data-bb=form] .ant-alert-warning')?.textContent.includes('没交上去：你的账号不能在这个台上填表')")
    check('不让交（403）：说这个账号不能在这个台上填表、找管理层开通，不露代号', '请管理层为你开通' in form.inner_text() and 'bench_views' not in form.inner_text())
    mode['form'] = 'ok'

    print('四、取数没成')
    mode['render'] = '403'; n = len(log['render']); pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=bench-page-error]')
    check('看不到：说「你看不到这个台的数据」，带「再试一次」', '你看不到这个台的数据' in pg.locator('[data-testid=bench-page-error]').inner_text() and pg.get_by_role('button', name='再试一次').count() == 1)
    check('……没权限只问一次，不多取', len(log['render']) == n + 1, log['render'][n:])
    mode['render'] = 'ok'; pg.get_by_role('button', name='再试一次').click(); pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    check('「再试一次」之后画出来了', pg.locator('[data-testid=bench-page-error]').count() == 0)
    # 大视图隔一阵没人看，数据不在内存里：头两次都算超时，第三次才取到
    slow_line = pg.locator('[data-testid=bench-page-slow]')
    mode['render'] = 'hold'; held.clear(); n = len(log['render']); pg.goto(f'{M}/use/{CARD}'); until(pg, lambda: len(held) == 1)
    before = slow_line.count()
    fake(held[0][0], *TIMED_OUT); until(pg, lambda: len(held) == 2 and slow_line.count() == 1)
    check('算超时：自己接着取，这时写「还在读」，头一次取的时候不写', before == 0 and slow_line.count() == 1 and '还在读' in slow_line.inner_text() and slow_line.get_attribute('role') == 'status', [before, slow_line.count()])
    fake(held[1][0], *TIMED_OUT); until(pg, lambda: len(held) == 3)
    if len(held) == 3: fake(held[2][0], view_result(held[2][1], held[2][2]))
    until(pg, lambda: pg.locator('[data-bb=stat][data-bb-state=ready]').count() > 0)
    check('头两次都超时、第三次取到：画出来，没有报错，「还在读」也收了', len(log['render']) == n + 3 and pg.locator('[data-bb=stat][data-bb-state=ready]').count() > 0 and pg.locator('[data-testid=bench-page-error]').count() == 0 and slow_line.count() == 0, log['render'][n:])
    # 取着的时候人换了页签：旧的那份不再接着取，不占着台库
    held.clear(); pg.goto(f'{M}/use/{CARD}'); until(pg, lambda: len(held) == 1)
    pg.locator('[data-testid=bench-page-tab]').nth(1).click(); until(pg, lambda: len(held) == 2)
    fake(held[0][0], *TIMED_OUT); pg.wait_for_timeout(300)
    check('还没取完就换了页签：旧的那份超时以后不再取', [h[1] for h in held] == ['vk-board', 'vk-rows'] and slow_line.count() == 0, [h[1] for h in held])
    if len(held) > 1: fake(held[1][0], view_result(held[1][1], held[1][2]))
    held.clear(); pg.goto(f'{M}/use/{CARD}'); until(pg, lambda: len(held) == 1)
    pg.locator('[data-testid=bench-page-detail]').click(); pg.wait_for_url(f'**/market/wb/{CARD}')
    fake(held[0][0], *TIMED_OUT); pg.wait_for_timeout(300)
    check('还没取完就离开了这一页：超时以后不再取', len(held) == 1, [h[1] for h in held])
    held.clear()
    mode['render'] = 'slow'; n = len(log['render']); pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=bench-page-error]'); pg.wait_for_timeout(300)
    check('一直超时：一共取四次，照实说取数太慢，不再写「还在读」', len(log['render']) == n + 4 and '取数太慢，这次没取到' in pg.locator('[data-testid=bench-page-error]').inner_text() and slow_line.count() == 0, log['render'][n:])
    mode['render'] = 'ok'
    mode['render'] = 'off'; pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=bench-page-off]')
    check('数据视图没开：中性的一句「数据视图未开启」，不用警示色', '数据视图未开启' in pg.locator('[data-testid=bench-page-off]').inner_text() and pg.locator('.ant-result-warning').count() == 0)
    mode['render'] = 'ok'; mode['entry'] = 'one'; pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    check('只有一份视图：不出页签', pg.locator('[data-testid=bench-page-tab]').count() == 0)

    print('六、页内刷新同步入口（#761）')
    mode['render'] = 'ok'; mode['entry'] = 'ok'
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    e0, r0 = log['entry'], len(log['render'])
    mode['entry'] = 'v2'
    pg.locator('[data-testid=bench-page-refresh]').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-title]')?.textContent === '合成巡检总览·二'")
    tabs = [t.inner_text() for t in pg.locator('[data-testid=bench-page-tab]').all()]
    check('刷新后：入口又问了一次，总标题换成新的，页签变三份（新加的在列）', log['entry'] > e0 and tabs == ['巡检看板', '巡检明细', '新加的视角'], (log['entry'], tabs))
    check('还在当前那份视图，正文按同一份重新取了数；标签页标题也换了', pg.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检看板' and log['render'][-1] == ('vk-board', {}) and pg.title() == '合成巡检总览·二 · 合成·巡检台', (log['render'][r0:], pg.title()))
    pg.locator('[data-testid=bench-page-tab]', has_text='巡检明细').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-tab][aria-selected=true]')?.textContent === '巡检明细'")
    mode['entry'] = 'v3'
    r1 = len(log['render'])
    pg.locator('[data-testid=bench-page-refresh]').click()
    # 只剩一份视图时不出页签（和四里「只有一份视图」同一规则）：等页签消失，正文出现只有看板那份才有的柱图
    pg.wait_for_function("() => document.querySelectorAll('[data-testid=bench-page-tab]').length === 0")
    pg.wait_for_selector('[data-bb=bar][data-bb-state=ready]')
    check('刷新后当前视图被删了：回到默认那一份重新取数，不停在失效键上', ('vk-board', {}) in [tuple(x) for x in log['render'][r1:]] and pg.locator('[data-bb=bar]').count() == 1, log['render'][r1:])
    check('标题换成第三版，页签不再出（只剩一份）', pg.locator('[data-testid=bench-page-title]').inner_text() == '合成巡检总览·三' and pg.locator('[data-testid=bench-page-tab]').count() == 0)
    mode['entry'] = '500'
    r2 = len(log['render'])
    # 这一条要证明的是「没有发生」（页面没被换掉、没出整页错），照 #954 的口径：
    #   先等两件一定会发生的事——入口那次（500）的应答到了，正文的重新取数发了而且画好了；
    #   再留一段固定时间，让「错误晚一点才出来」也有机会出来，然后再看没有发生。等不到的不在这里抛错，交给下面的断言报
    try:
        with pg.expect_response(lambda r: urlparse(r.url).path.endswith('/entry'), timeout=10000): pg.locator('[data-testid=bench-page-refresh]').click()
    except PWTimeout:
        pass
    until(pg, lambda: len(log['render']) > r2)
    try: pg.wait_for_selector('[data-bb=bar][data-bb-state=ready]', timeout=10000)
    except PWTimeout: pass
    pg.wait_for_timeout(800)  # 证明「没有发生」的那段时间（有意的固定等待，见 #954）
    check('入口这次读不到（500）：页面保持现状不换，正文照常重新取数，不整页报错', len(log['render']) > r2 and pg.locator('[data-testid=bench-page-title]').inner_text() == '合成巡检总览·三' and pg.locator('[data-testid=use-entry-error]').count() == 0, (len(log['render']) - r2))
    mode['entry'] = 'ok'

    print('块渲染失败与页内恢复')
    pg.goto(f'{M}/use/{CARD}')
    pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    pg.evaluate('window.renderRecoveryPage = true')
    siblings = pg.locator('[data-bb=progress][data-bb-state=ready]')
    siblings.evaluate('(node) => { window.renderRecoverySibling = node }')
    before = pg.locator('.wm-dash-grid > .wm-bb').count()
    mode['stat_render'] = 'broken'
    pg.locator('[data-testid=bench-page-refresh]').click()
    failed = pg.locator('[data-bb=render-error][data-bb-state=error]')
    failed.wait_for()
    check('坏块在原位置显示提示，健康块仍在', '本月巡检' in failed.inner_text() and '这一块暂时无法显示' in failed.inner_text()
          and pg.locator('.wm-dash-grid > .wm-bb').count() == before and siblings.count() == 1)
    mode['stat_render'] = 'recovered'
    pg.locator('[data-testid=bench-page-refresh]').click()
    pg.wait_for_function("() => document.querySelector('[data-bb=stat][data-bb-state=ready] .wm-num')?.textContent.includes('71')")
    check('原组件类型和序号在同文档内恢复，健康块没有重挂', failed.count() == 0 and pg.evaluate('window.renderRecoveryPage')
          and siblings.evaluate('(node) => node === window.renderRecoverySibling') and pg.locator('.wm-dash-grid > .wm-bb').count() == before)
    mode.pop('stat_render', None)

    print('七、改台名（#905）')
    mode['render'] = 'ok'; mode['entry'] = 'ok'
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    check('入口没给 can.rename（不是管理层）：没有「管理」，也没有「改名」', managed() is None and pg.locator('[data-testid=bench-page-rename]').count() == 0)
    mode['entry'] = 'mgr'; mgr['title'] = ENTRY['bench']['title']
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=bar-manage]'); had = managed()
    check('入口给了 can.rename：「管理」里有改名、对应卡片，「详情」也收在一处', had == ['改名', '对应卡片', '详情'], had)
    manage('bench-page-rename'); inp = pg.locator('[data-testid=bench-rename-input]'); inp.wait_for()
    check('点开：输入框预填现在的台名', inp.input_value() == '合成·巡检台', inp.input_value()); dialog_shot('rename-open.png')
    check('卡片名和台名一样：不出「跟卡片同名」（#927）', pg.locator('[data-testid=bench-rename-from-card]').count() == 0)
    inp.fill('合成·巡检台（新）'); pg.locator('[data-testid=bench-rename-save]').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-name]')?.textContent === '合成·巡检台（新）'")
    # 对话框关的时候有收起动画，输入框在动画结束后才从页面上拿掉：等它真没了再断言（等不到就超时失败）
    pg.wait_for_selector('[data-testid=bench-rename-input]', state='detached')
    check('保存：请求带新名字和点开时看到的名字（base_title）；对话框关了，顶栏和标签页标题换成新名字',
          log['title'][-1:] == [{'title': '合成·巡检台（新）', 'base_title': '合成·巡检台'}] and pg.locator('[data-testid=bench-rename-input]').count() == 0 and pg.title() == '合成巡检总览 · 合成·巡检台（新）', (log['title'][-1:], pg.title()))
    # 409：别人在这之间改过
    mode['title'] = '409'
    manage('bench-page-rename'); inp = pg.locator('[data-testid=bench-rename-input]'); inp.wait_for()
    inp.fill('我想改成这个'); pg.locator('[data-testid=bench-rename-save]').click()
    pg.wait_for_selector('[data-testid=bench-rename-msg]')
    msg = pg.locator('[data-testid=bench-rename-msg]').inner_text()
    check('409：照服务端的说法提示，带「重新读一次」；对话框不关、输入框不动', '台的名字已经被改过了，先重新读一次再改' in msg and pg.locator('[data-testid=bench-rename-reload]').count() == 1 and inp.input_value() == '我想改成这个', msg); dialog_shot('rename-conflict.png')
    mgr['title'] = '合成·别人改的名字'; mode['title'] = 'ok'
    pg.locator('[data-testid=bench-rename-reload]').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-rename-input]')?.value === '合成·别人改的名字'")
    check('「重新读一次」：输入框换成现在的名字，顶栏也跟上', pg.locator('[data-testid=bench-page-name]').inner_text() == '合成·别人改的名字')
    # 「重新读一次」这一次没取到（入口 500）：输入框不动、说一句；之后后台再取到新名字，也不改输入框
    mode['title'] = '409'
    inp.fill('又想改成这个'); pg.locator('[data-testid=bench-rename-save]').click()
    pg.wait_for_selector('[data-testid=bench-rename-reload]')
    mode['entry'] = '500'; mgr['title'] = '合成·读不到时别人又改的'
    pg.locator('[data-testid=bench-rename-reload]').click()
    pg.wait_for_function("() => (document.querySelector('[data-testid=bench-rename-msg]')?.textContent ?? '').includes('读不到现在的名字')")
    check('「重新读一次」没取到：输入框还是自己填的那个，说读不到、还能再点', inp.input_value() == '又想改成这个' and pg.locator('[data-testid=bench-rename-reload]').count() == 1, inp.input_value())
    mode['entry'] = 'mgr'; e1 = log['entry']
    pg.evaluate("() => { window.__wmShift += 31000; window.dispatchEvent(new Event('focus')); }")
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-name]')?.textContent === '合成·读不到时别人又改的'")
    check('……之后后台重取到了新名字：顶栏换了，对话框里的输入仍然不被覆盖', log['entry'] > e1 and inp.input_value() == '又想改成这个', inp.input_value())
    mode['title'] = 'ok'; mgr['title'] = '合成·别人改的名字'
    pg.locator('[data-testid=bench-rename-reload]').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-rename-input]')?.value === '合成·别人改的名字'")
    pg.locator('[data-testid=bench-rename-save]').click()
    pg.wait_for_function("() => (document.querySelector('[data-testid=bench-rename-msg]')?.textContent ?? '').includes('名字没变')")
    check('没改名字就保存：说「名字没变」，请求的 base_title 是重新读到的名字', '名字没变' in pg.locator('[data-testid=bench-rename-msg]').inner_text() and log['title'][-1].get('base_title') == '合成·别人改的名字', log['title'][-1:])
    # 对话框开着时，页面在后台重新取了入口：输入框不被覆盖
    inp.fill('正在输入的名字')
    e0 = log['entry']
    # 证明「没有发生」（切回标签页不到 30 秒不重取入口）：没有一定会发生的事可等，留一段有意的固定时间再看（#954）
    pg.evaluate("() => window.dispatchEvent(new Event('focus'))"); pg.wait_for_timeout(400)
    check('切回标签页不到 30 秒：不重新取入口', log['entry'] == e0, (e0, log['entry']))
    mgr['title'] = '合成·后台又改了'
    pg.evaluate("() => { window.__wmShift += 31000; window.dispatchEvent(new Event('focus')); }")
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-name]')?.textContent === '合成·后台又改了'")
    check('过了 30 秒再切回来：重新取了一次入口，顶栏换成别人改的新名字', log['entry'] == e0 + 1, (e0, log['entry']))
    check('……对话框开着：输入框还是正在输入的那个，没被覆盖', inp.input_value() == '正在输入的名字', inp.input_value())
    # 在同一页面刷新：收回改名权要关闭弹窗、移除触发器，恢复后能再次打开。
    mode['entry'] = 'ok'
    pg.evaluate("() => { window.__wmShift += 31000; window.dispatchEvent(new Event('focus')); }")
    pg.wait_for_selector('[data-testid=bar-manage]', state='detached')
    pg.wait_for_selector('[data-testid=bench-rename-input]', state='detached')
    mode['entry'] = 'mgr'
    pg.evaluate("() => { window.__wmShift += 31000; window.dispatchEvent(new Event('focus')); }")
    manage('bench-page-rename')
    inp.wait_for()
    check('同页收回并恢复改名权：重新打开时预填当前台名', inp.input_value() == mgr['title'])
    inp.press('Escape')
    inp.wait_for(state='detached')
    # 「跟卡片同名」（#927）：没有对应卡片（card_title 为 null）不出；卡片名和台名不同才出，按钮上写着卡片名；点了请求带 from_card 和 base_title
    mgr['card'] = None
    # 等这一次入口真回来再往下（等不到就超时失败），不靠固定时长：机器慢时入口没回来就点开对话框，用的还是旧的 card_title
    with pg.expect_response(lambda r: urlparse(r.url).path.endswith('/entry')): pg.locator('[data-testid=bench-page-refresh]').click()
    manage('bench-page-rename'); pg.locator('[data-testid=bench-rename-input]').wait_for()
    check('台没有对应卡片（card_title 为 null）：不出「跟卡片同名」', pg.locator('[data-testid=bench-rename-from-card]').count() == 0)
    # Esc 要落在对话框里才关（焦点还在顶栏的「管理」上时按 Esc 不关），所以按在输入框上
    pg.locator('[data-testid=bench-rename-input]').press('Escape'); pg.wait_for_selector('[data-testid=bench-rename-input]', state='detached')
    mgr['card'] = '合成·巡检卡片'
    # 等这一次入口真回来再往下（等不到就超时失败），不靠固定时长：机器慢时入口没回来就点开对话框，用的还是旧的 card_title
    with pg.expect_response(lambda r: urlparse(r.url).path.endswith('/entry')): pg.locator('[data-testid=bench-page-refresh]').click()
    manage('bench-page-rename'); fc = pg.locator('[data-testid=bench-rename-from-card]'); fc.wait_for()
    check('卡片名和台名不同：出「跟卡片同名」，按钮上写着卡片名', '合成·巡检卡片' in fc.inner_text(), fc.inner_text()); dialog_shot('rename-from-card.png')
    base = mgr['title']; fc.click()
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-name]')?.textContent === '合成·巡检卡片'")
    pg.wait_for_selector('[data-testid=bench-rename-input]', state='detached')
    check('点了「跟卡片同名」：请求带 from_card 和 base_title，顶栏换成卡片名', log['title'][-1:] == [{'from_card': True, 'base_title': base}], log['title'][-1:])
    manage('bench-page-rename'); pg.locator('[data-testid=bench-rename-input]').wait_for()
    check('同名之后再点开：不再出「跟卡片同名」', pg.locator('[data-testid=bench-rename-from-card]').count() == 0)
    pg.locator('[data-testid=bench-rename-input]').press('Escape'); mode['entry'] = 'ok'

    print('七之二、连着重取两次入口，先发出的那次晚到')
    mode['entry'] = 'mgr'; mgr['title'] = '合成·旧名'; held_entry.clear()
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    mode['entry'] = 'hold'
    pg.locator('[data-testid=bench-page-refresh]').click()
    for _ in range(250):  # 等到第一次重取确实压在半路，等不到就失败
        if held_entry: break
        pg.wait_for_timeout(20)
    check('（前提）第一次重取入口压在半路，它带的还是旧名', len(held_entry) == 1 and held_entry[0][1]['bench']['title'] == '合成·旧名', len(held_entry))
    mgr['title'] = '合成·新名'; mode['entry'] = 'mgr'
    pg.locator('[data-testid=bench-page-refresh]').click()
    pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-name]')?.textContent === '合成·新名'")
    with pg.expect_event('requestfinished', lambda r: urlparse(r.url).path.endswith('/entry')):
        route, body = held_entry.pop(); fake(route, body)
    pg.evaluate("() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))")  # 晚到的应答交给页面以后，再等两帧让它画完
    check('先发出的那次晚到（带旧名）：顶栏仍是后一次的新名字，不退回旧名', pg.locator('[data-testid=bench-page-name]').inner_text() == '合成·新名' and pg.title().endswith('合成·新名'), (pg.locator('[data-testid=bench-page-name]').inner_text(), pg.title()))
    mode['entry'] = 'ok'

    print('八、连着改两个筛选（第一次取数还没回来就改第二个）')
    mode['render'] = 'ok'; mode['entry'] = 'ok'; mode['filters'] = 'two'
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    mode['render'] = 'hold'; held.clear()
    s1 = pg.locator('[data-filter=site] input'); s1.fill('北区'); s1.press('Enter')
    pg.wait_for_function("() => new URLSearchParams(location.search).get('p.site') === '北区'")
    for _ in range(250):  # 等到第一次取数确实压在半路（不回应答），等不到就失败
        if held: break
        pg.wait_for_timeout(20)
    check('（前提）改了第一个筛选：地址带上了，它的取数压在半路还没回来', len(held) == 1 and held[0][2] == {'site': '北区'}, [h[2] for h in held])
    s2 = pg.locator('[data-filter=owner] input'); s2.fill('合成甲'); s2.press('Enter')
    pg.wait_for_function("() => new URLSearchParams(location.search).get('p.owner') === '合成甲'")
    q = q_of(pg)
    check('紧接着改第二个筛选：第一个没被冲掉，地址里两个都在', q.get('p.site') == '北区' and q.get('p.owner') == '合成甲', q)
    for _ in range(250):
        if len(held) >= 2: break
        pg.wait_for_timeout(20)
    check('第二次取数带着两个筛选', len(held) >= 2 and held[-1][2] == {'site': '北区', 'owner': '合成甲'}, [h[2] for h in held])
    link = copied_by(pg, pg.locator('[data-bb=table] [data-testid=copy-anchor] button')); q = parse_qs(urlparse(link).query)
    check('数还没回来就复制本块链接：带的是眼前选的这两个筛选，不是画这一块时的', [q.get('p.site'), q.get('p.owner')] == [['北区'], ['合成甲']], link)
    mode['render'] = 'ok'
    for route, view, params in held: fake(route, view_result(view, params))
    held.clear()
    pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    boxes = lambda: (chosen(pg, 'site'), chosen(pg, 'owner'))
    until(pg, lambda: boxes() == ('北区', '合成甲')); q = q_of(pg)
    check('压着的取数放行以后：地址里两个筛选仍在，筛选栏里两个框都是填的值', q.get('p.site') == '北区' and q.get('p.owner') == '合成甲' and boxes() == ('北区', '合成甲'), (q, boxes()))
    mode['filters'] = 'one'

    print('九、记录卡（#858）')
    mode['render'] = 'ok'; mode['entry'] = 'ok'; mode['records'] = 'on'
    ctx.route('https://ok.example/**', lambda r: r.fulfill(status=200, content_type='text/plain', body='合成的来源页'))
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=records][data-bb-state=ready]')
    cards = pg.locator('[data-testid=rec-card]')
    check('每行一张卡片，按 page_size 分页：7 行这一页 5 张，上方写共 7 条', cards.count() == 5 and pg.locator('[data-testid=rec-count]').inner_text().startswith('共 7 条'), (cards.count(), pg.locator('[data-testid=rec-count]').inner_text()))
    first = cards.first
    check('字段一律当纯文本：带 <script>、<img onerror> 的标题原样当文字显示，页面上没有这两个元素、脚本没跑', XSS in first.inner_text() and first.locator('script, img').count() == 0 and pg.evaluate('() => window.__xss === undefined'), first.inner_text()[:200])
    check('空值写「—」、空日期写「未填」；徽标照说法（进行中）', '—' in first.inner_text() and '未填' in first.inner_text() and '进行中' in first.inner_text())
    fallback = cards.nth(1).locator('.wm-rec-badges').inner_text().strip()
    check('没有中文标签的徽标直接显示原值', fallback == 'weird', fallback)
    link = first.locator('[data-testid=rec-link]')
    check('来源链接只显示说法，不露网址；新窗口打开、带 noopener noreferrer；悬停和读屏给主机名', link.inner_text() == '查看依据' and 'ok.example/doc' not in first.inner_text()
          and link.get_attribute('target') == '_blank' and link.get_attribute('rel') == 'noopener noreferrer' and 'ok.example' in (link.get_attribute('title') or '') and 'ok.example' in (link.get_attribute('aria-label') or ''), (link.get_attribute('title'), link.get_attribute('aria-label')))
    check('javascript: 的来源：标「来源地址无效」，不渲染成链接', '来源地址无效' in first.locator('[data-testid=rec-link-invalid]').inner_text() and first.locator('a[href^="javascript"]').count() == 0)
    check('长字段不撑破卡片：卡片宽度不超过网格的一列', pg.evaluate("() => { const c = document.querySelector('[data-testid=rec-card]'); return c.scrollWidth <= c.clientWidth + 1; }"))
    check('次要字段收在「展开」里：一开始看不到', '说明' not in first.locator('dl').all_inner_texts()[0] and first.locator('.wm-rec-details').count() == 0)
    # 键盘：Tab 走到「展开」，Enter 展开、再 Enter 收起；焦点样式看得见
    toggle = first.locator('[data-testid=rec-toggle]')
    pg.locator('[data-testid=bench-page-title]').click()
    for _ in range(40):
        pg.keyboard.press('Tab')
        if pg.evaluate("() => document.activeElement?.getAttribute('data-testid') === 'rec-toggle'"): break
    check('键盘 Tab 能走到「展开」，焦点样式看得见（有外框）', pg.evaluate("() => document.activeElement?.getAttribute('data-testid') === 'rec-toggle' && getComputedStyle(document.activeElement).outlineStyle !== 'none'"))
    pg.keyboard.press('Enter')
    pg.wait_for_function("() => document.querySelector('[data-testid=rec-toggle]')?.getAttribute('aria-expanded') === 'true'")
    check('Enter 展开：次要字段出来了，长文字不再截断', first.locator('.wm-rec-details').count() == 1 and '说明' in first.inner_text() and first.locator('.wm-rec-clamp').count() == 0)
    pg.keyboard.press('Enter')
    pg.wait_for_function("() => document.querySelector('[data-testid=rec-toggle]')?.getAttribute('aria-expanded') === 'false'")
    check('再 Enter 收起', first.locator('.wm-rec-details').count() == 0)
    pg.keyboard.press('Tab')
    check('再 Tab 走到来源链接，焦点样式看得见', pg.evaluate("() => document.activeElement?.getAttribute('data-testid') === 'rec-link' && getComputedStyle(document.activeElement).outlineStyle !== 'none'"))
    with ctx.expect_page() as popup:
        pg.keyboard.press('Enter')
    newp = popup.value; newp.wait_for_load_state()
    check('Enter 在新窗口打开来源，打开的是这条记录的地址', newp.url == 'https://ok.example/doc', newp.url)
    newp.close()
    check('没截断：不出框架的截断提示', pg.locator('[data-bb=records] .wm-bb-truncated').count() == 0)
    # #1118 5b 行内下钻：这一行的值带成目标页签的筛选；值空的那一行不给这条链接
    drill = cards.nth(1).locator('[data-testid=rec-view-link]')
    href = drill.get_attribute('href') or ''
    check('下钻链接：只显示说法，地址是路径页签并带这一行的筛选，同页打开', drill.inner_text() == '看明细' and urlparse(href).path == f'/use/{CARD}/vk-rows' and parse_qs(urlparse(href).query).get('p.site') == ['合成乙'] and drill.get_attribute('target') is None, href)
    check('筛选列为空的那一行：不给下钻链接（不会跳过去看到没筛的全部）', first.locator('[data-testid=rec-view-link]').count() == 0)
    n_drill = len(log['render'])
    drill.click()
    pg.wait_for_function("() => location.pathname.endsWith('/vk-rows')")
    pg.wait_for_selector('[data-bb=records][data-bb-state=ready]')
    check('点下钻：换到目标页签、按这一行的值取数，地址带上筛选', log['render'][n_drill:][-1:] == [('vk-rows', {'site': '合成乙'})] and q_of(pg).get('p.site') == '合成乙' and pg.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检明细', (pg.url, log['render'][n_drill:]))
    pg.go_back(); pg.wait_for_function("() => !location.pathname.endsWith('/vk-rows')")
    pg.wait_for_selector('[data-bb=records][data-bb-state=ready]')
    check('后退回到下钻前那一页', pg.locator('[data-testid=bench-page-tab][aria-selected=true]').inner_text() == '巡检看板' and 'p.site' not in q_of(pg))
    # 查询被截断：截断只说一次（框架那句），不再写「共 N 条」——那不是总数
    mode['records'] = 'truncated'
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=records][data-bb-state=ready] [data-testid=rec-card]')
    rec = pg.locator('[data-bb=records]')
    check('截断了：框架说一次「数据不止这些，只显示了前 7 行」；不写「共 7 条」，也没有第二处截断提示',
          rec.locator('.wm-bb-truncated').count() == 1 and '只显示了前 7 行' in rec.locator('.wm-bb-truncated').inner_text() and rec.locator('[data-testid=rec-count]').count() == 0 and rec.inner_text().count('只显示') == 1,
          (rec.locator('.wm-bb-truncated').all_inner_texts(), rec.locator('[data-testid=rec-count]').all_inner_texts()))
    # 只有一条：卡片撑满这一行，字段横着分几栏排，不是左边一根细柱子
    mode['records'] = 'one'
    for w, h in [(1366, 768), (1920, 940)]:
        pg.set_viewport_size({'width': w, 'height': h}); pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=rec-card]')
        one = pg.evaluate("() => { const w = (e) => Math.round(e.getBoundingClientRect().width), c = document.querySelectorAll('[data-testid=rec-card]'), f = [...c[0].querySelectorAll('.wm-rec-field')].map((e) => Math.round(e.getBoundingClientRect().left)); return [c.length, w(document.querySelector('.wm-rec')) - w(c[0]), f.length, new Set(f).size]; }")
        check(f'{w} 宽、只有一条记录：卡片占满这一行，字段横着分几栏', one[0] == 1 and one[1] == 0 and one[3] == min(one[2], (3 if w == 1366 else 5)), one)
    pg.set_viewport_size({'width': 1440, 'height': 900}); mode['records'] = 'off'

    print('九之一、一行没占满就撑满')
    mode['spans'] = True
    for w, h in [(1366, 768), (1093, 614), (1920, 940)]:
        pg.set_viewport_size({'width': w, 'height': h}); pg.goto(f'{M}/use/{CARD}'); until(pg, lambda: pg.locator('.wm-dash-grid > [data-bb-state=ready]').count() == len(SPANS))
        W, rows = pg.evaluate("() => { const g = document.querySelector('.wm-dash-grid').getBoundingClientRect(), rows = []; let top = null; for (const e of document.querySelectorAll('.wm-dash-grid > [data-bb]')) { const r = e.getBoundingClientRect(); if (top === null || Math.abs(top - r.top) > 1) { rows.push([]); top = r.top } rows.at(-1).push([Number(e.dataset.span), r.left - g.left, r.width]) } return [g.width, rows]; }")
        cols = [[12 if n == 12 else 6 if w < 1200 else n for n, *_ in r] for r in rows]  # 窗口窄于 1200 时，小卡片一行两张
        # 正好占满的行和 12 栏的栅格一样宽；没占满的按各自的栏数分完，左右都到边
        off = [(c, [round(x[2]) for x in r]) for c, r in zip(cols, rows) if abs(r[0][1]) > 1 or abs(r[-1][1] + r[-1][2] - W) > 1 or any(abs(x[2] - ((W + 12) * n / sum(c) - 12)) > 1 for n, x in zip(c, r))]
        want = [[3, 3, 3, 3], [3, 3, 6], [6, 6], [3, 3, 3], [6], [12], [3, 6], [12], [4, 4], [6, 3]] if w >= 1200 else [[6, 6], [6, 6], [6, 6], [6, 6], [6, 6], [6, 6], [6], [12], [6, 6], [12], [6, 6], [6, 6]]
        check(f'{w} 宽：每一行都占满，右边不留空；正好占满的行，各块还是原来那么宽', cols == want and off == [], (cols, off))
        if w == 1093:
            pg.get_by_test_id('page-toc').click(); m = pg.locator('.wm-toc-menu .ant-dropdown-menu'); m.wait_for(); pg.wait_for_timeout(300)
            low = m.evaluate('(e) => [Math.round(e.getBoundingClientRect().bottom), e.scrollHeight > e.clientHeight]'); m.get_by_test_id('page-toc-item').last.click(); pg.wait_for_timeout(200)
            at = pg.evaluate('() => location.hash'); check('块很多、窗口又矮：目录留在窗口里自己滚，最后一条也点得到', low[0] <= h and low[1] and at == f'#b{len(SPANS) - 1}', (low, at))
    pg.set_viewport_size({'width': 1440, 'height': 900}); mode['spans'] = False

    print('九之二、空块只占一行')
    # 每个空块：外框多高、那句话在哪、有没有画出图来；标题和那句话是不是排在一行
    EMPTY = '''() => [...document.querySelectorAll('[data-bb-state=empty]')].map((x) => { const box = (e) => e?.getBoundingClientRect(), t = box(x.querySelector('.wm-dash-card-title')), d = box(x.querySelector('.ant-empty-description')), p = box(x.querySelector('.ant-empty-image')), l = document.querySelector('.wm-stat-label'), ink = (e) => e && getComputedStyle(e).color;
      return { kind: x.dataset.bb, h: Math.round(box(x).height), text: x.querySelector('.ant-empty-description')?.textContent, pic: p ? Math.round(p.height) : 0, beside: !!t && !!d && Math.abs((t.top + t.bottom) / 2 - (d.top + d.bottom) / 2) < 6 && d.left >= t.right, over: document.documentElement.scrollWidth > innerWidth, ink: !!d && ink(x.querySelector('.ant-empty-description')) === ink(l), left: d && Math.round(d.left - box(x).left), lines: ((r) => { r.selectNodeContents(x.querySelector('.ant-empty-description')); return [...r.getClientRects()].map((c) => Math.round(c.left)); })(document.createRange()) }; })'''
    mode['empties'] = True; mode['entry'] = 'ok'
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=table][data-bb-state=ready]')
    em = pg.evaluate(EMPTY)
    check('空块只占一行：标题旁边一句话，不画图、不留白', len(em) == 7 and all(x['h'] <= 60 and x['beside'] and x['pic'] == 0 for x in em if x['kind'] != 'stat'), em)
    check('那句话用次要文字色，和统计卡的小标题同色，不是更浅的占位色', bool(em) and all(x['ink'] for x in em), em)
    stat_h = pg.evaluate("() => ['empty', 'ready'].map((k) => Math.round(document.querySelector(`[data-bb=stat][data-bb-state=${k}]`)?.getBoundingClientRect().height ?? -1))")
    check('空的统计卡：小标题下面一句话，和旁边有数的统计卡一样高', stat_h[0] == stat_h[1] > 0 and [(x['pic'], x['left']) for x in em if x['kind'] == 'stat'] == [(0, 17)], (stat_h, em))
    check('空块说清为什么：没设条件的说还没有数据，写死条件的说没有符合条件的，全是零的占比说画不出，视图自己写了说法的照写',
          [x['text'] for x in em] == ['还没有数据', '没有符合条件的数据', '还没有数据', '没有大于 0 的数，画不出占比', '还没有数据', ALL_DONE, '没有符合条件的数据'], [x['text'] for x in em])
    pg.goto(f'{M}/use/{CARD}?p.site=北区'); pg.wait_for_selector('[data-bb=table][data-bb-state=ready]')
    picked = {x['kind']: x['text'] for x in reversed(pg.evaluate(EMPTY))}
    check('筛选栏里选了区域：引用它的那一块请人换一个再看，别的块不变', picked.get('bar') == '按现在选的条件没有数据，换一个再看' and picked.get('stat') == '还没有数据' and picked.get('records') == ALL_DONE, picked)
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.wait_for_timeout(200)
    nar = pg.evaluate(EMPTY)
    check('390 宽：标题长的那一块，那句话换到下一行，不横向溢出', nar[1]['h'] <= 96 and not nar[1]['beside'] and not nar[1]['over'] and nar[0]['beside'], nar)
    own = next((x for x in nar if x['text'] == ALL_DONE), {'lines': []})
    check('390 宽：视图自己写的说法长到折行，每一行都从同一处起，不居中', len(own['lines']) >= 2 and len(set(own['lines'])) == 1, own)
    pg.set_viewport_size({'width': 1440, 'height': 900}); mode['empties'] = False

    print('十、顶栏（#1098）')
    mode['render'] = 'ok'; mode['entry'] = 'reports'
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    crumbs = [x.inner_text().strip() for x in pg.locator('.wm-use-crumbs li').all() if x.inner_text().strip() not in ('/', '')]
    check('台页顶栏：「上一页」、市场标识、面包屑「全景 / 台名」', pg.locator('[data-testid=use-top-back]').inner_text().strip() == '上一页' and pg.locator('[data-testid=use-top-logo]').count() == 1
          and pg.locator('[data-testid=use-crumb-home]').inner_text().strip() == '全景' and pg.locator('[data-testid=bench-page-name]').inner_text().strip() == '合成·巡检台', crumbs)
    pg.locator('[data-testid=bench-page-tab]', has_text='巡检明细').click(); pg.wait_for_function("() => new URLSearchParams(location.search).get('v') === 'vk-rows'")
    pg.locator('[data-testid=bench-page-tab]', has_text='巡检看板').click(); pg.wait_for_function("() => new URLSearchParams(location.search).get('v') !== 'vk-rows'")
    pg.locator('[data-testid=bench-page-reports]').click(); pg.wait_for_selector('[data-testid=report-page]')
    # 台名要等入口取完才换上（之前是占位「这个台」）；等不到由下面的断言带着当时的字报
    try: pg.wait_for_function("() => document.querySelector('a[data-testid=use-crumb-bench]')?.textContent.trim() === '合成·巡检台'", timeout=10000)
    except Exception: pass
    crumb = lambda sel: pg.locator(sel).inner_text().strip() if pg.locator(sel).count() else None
    check('报告页面包屑：全景 / 台名 / 报告，当前一级不能点', pg.locator('[data-testid=use-crumb-home]').count() == 1 and crumb('a[data-testid=use-crumb-bench]') == '合成·巡检台'
          and crumb('[data-testid=use-crumb-reports]') == '报告' and pg.locator('a[data-testid=use-crumb-reports]').count() == 0,
          (crumb('[data-testid=use-crumb-home]'), crumb('a[data-testid=use-crumb-bench]'), crumb('[data-testid=use-crumb-reports]')))
    pg.locator('[data-testid=use-crumb-home]').click(); pg.wait_for_function("() => location.pathname === '/'")
    check('切两个页签再进报告，点「全景」一次就回到首页', urlparse(pg.url).path == '/', pg.url)
    pg.goto(f'{M}/use/{CARD}/reports'); pg.wait_for_selector('a[data-testid=use-crumb-bench]')
    pg.locator('a[data-testid=use-crumb-bench]').click(); pg.wait_for_selector('[data-testid=bench-page]')
    check('报告页面包屑的台名：回到这个台的页面', urlparse(pg.url).path == f'/use/{CARD}', pg.url)
    pg.locator('[data-testid=bench-page-tab]', has_text='巡检明细').click(); pg.wait_for_function("() => new URLSearchParams(location.search).get('v') === 'vk-rows'")
    pg.locator('[data-testid=use-top-back]').click(); pg.wait_for_function("() => new URLSearchParams(location.search).get('v') !== 'vk-rows'")
    check('站内有上一页：「上一页」退一步（回到切页签之前）', urlparse(pg.url).path == f'/use/{CARD}' and q_of(pg).get('v') != 'vk-rows', pg.url)
    pgn = ctx.new_page(); pgn.goto(f'{M}/use/{CARD}'); pgn.wait_for_selector('[data-testid=use-top-back]')
    pgn.locator('[data-testid=use-top-back]').hover(); pgn.wait_for_selector('.ant-tooltip >> text=返回上一页')
    check('「上一页」悬停写明是返回上一页', pgn.locator('.ant-tooltip', has_text='返回上一页').count() >= 1)
    # 等它回到全景；等不到不在这里抛错，由下面的断言带着当时的地址报（「上一页」坏了要落成一条 ✗，不是脚本崩掉）
    pgn.locator('[data-testid=use-top-back]').click()
    try: pgn.wait_for_function("() => location.pathname === '/'", timeout=10000)
    except Exception: pass
    check('新标签直接打开 /use/<id>：「上一页」回全景，不离开站点', pgn.url.startswith(M) and urlparse(pgn.url).path == '/', pgn.url)
    pgn.close(); mode['entry'] = 'ok'

    print('十一、对应卡片（#1086）')
    mode['render'] = 'ok'; mode['entry'] = 'ok'
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-bb=stat][data-bb-state=ready]')
    check('没有管理层授予（入口没给 can.rename）：不出「对应卡片」', managed() is None and pg.locator('[data-testid=bench-page-link]').count() == 0)
    mode['entry'] = 'mgr'
    pg.goto(f'{M}/use/{CARD}')
    manage('bench-page-link'); pg.wait_for_selector('[data-testid=bench-link-current]')  # Modal 的 testid 落在零尺寸的外壳上，等对话框里的字
    check('管理层：「管理」里有「对应卡片」，对话框写现在对应的卡片名', mgr['card'] in pg.locator('[data-testid=bench-link-current]').inner_text(), pg.locator('[data-testid=bench-link-current]').inner_text())
    pg.locator('[data-testid=bench-link-select]').click()
    opt = pg.locator('.ant-select-item-option', has_text='合成·本站台卡'); opt.first.wait_for()
    check('选卡片：清单来自市场里登记的卡片，写名字和编号', opt.count() == 1 and f"#{cfg['self_card']}" in opt.first.inner_text(), opt.all_inner_texts())
    opt.first.click()
    n0 = len(log.get('link', [])); pg.locator('[data-testid=bench-link-save]').click()
    try: pg.wait_for_function(f"() => location.pathname === '/use/{SLUG}'", timeout=10000)  # 等不到由下面的断言带着地址报
    except Exception: pass
    # 地址换了以后要等入口重新取完才画台页面（CI 上比本机慢）；等不到由下面的断言报
    try: pg.wait_for_selector('[data-testid=bench-page]', timeout=10000)
    except Exception: pass
    check('保存：发 PUT /workbench { workbench_id: 选的卡片 }；页面换成按台标识打开，留在这个台上', log['link'][n0:] == [{'workbench_id': cfg['self_card']}] and urlparse(pg.url).path == f'/use/{SLUG}' and pg.locator('[data-testid=bench-page]').count() == 1, (log.get('link'), pg.url))
    manage('bench-page-link'); pg.wait_for_selector('[data-testid=bench-link-remove]')
    n0 = len(log['link']); pg.locator('[data-testid=bench-link-remove]').click()
    until(pg, lambda: len(log['link']) > n0)
    check('去掉对应：发 { workbench_id: null }', log['link'][n0:] == [{'workbench_id': None}], log['link'])
    # 卡片地址是本站 /use/<台标识>、还没对应：/use/<卡片 id> 写明下一步，不显示「指向市场本身，请改地址」；管理层有直达按钮
    pg.goto(f"{M}/use/{cfg['self_card']}"); pg.wait_for_selector('[data-testid=use-bench-hint]')
    pg.wait_for_selector('[data-testid=use-bench-go]')
    hint = pg.locator('[data-testid=use-bench-hint]').inner_text()
    check('本站台地址的卡片：说这是数据视图台、写台名和下一步（「对应卡片」），不露台标识', mgr['title'] in hint and '对应卡片' in hint and SLUG not in hint and '请管理员改一下登记的地址' not in hint, hint)
    pg.locator('[data-testid=use-bench-go]').click(); pg.wait_for_function(f"() => location.pathname === '/use/{SLUG}'")
    try: pg.wait_for_selector('[data-testid=bench-page]', timeout=10000)  # 地址换了以后要等入口取完才画台页面；等不到由下面的断言报
    except Exception: pass
    check('管理层点「去台上对应」：到这个台的页面', pg.locator('[data-testid=bench-page]').count() == 1, pg.url)
    mode['entry'] = 'ok'
    pg.goto(f"{M}/use/{cfg['self_card']}"); pg.wait_for_selector('[data-testid=use-bench-hint]')
    pg.wait_for_function("() => document.querySelector('[data-testid=use-bench-hint]')?.innerText.includes('合成·巡检台')")
    check('不是管理层：只有说明，没有「去台上对应」', pg.locator('[data-testid=use-bench-go]').count() == 0)
    # 台本身也读不到（多半没有查看权限）：以前也说「还没对应、请管理层去对应」，照着做没用；现在给一句能转给管理员的话
    mode['entry'] = '404'
    pg.goto(f"{M}/use/{cfg['self_card']}"); pg.wait_for_selector('[data-testid=use-bench-denied]')
    denied = pg.locator('[data-testid=use-bench-denied]').inner_text(); ask = pg.locator('[data-testid=use-bench-ask]').inner_text()
    check('台也读不到：说多半没开通查看权限，不说「还没对应」，不露台标识', '查看权限' in denied and '还没对应' not in denied and pg.locator('[data-testid=use-bench-hint]').count() == 0 and SLUG not in denied, denied)
    pg.locator('[data-testid=use-bench-ask] .ant-typography-copy').click()
    try: pg.wait_for_selector('[data-testid=use-bench-ask] >> text=已复制', timeout=3000); copied = True
    except Exception: copied = False
    check('……给一句能转给管理员的话：写了卡片名、编号，点「复制」有回应', '合成·本站台卡' in ask and str(cfg['self_card']) in ask and copied, (ask, copied))
    mode['entry'] = 'ok'

    print('十二、块锚点、本页目录、页签条（#1099）')
    mode['render'] = 'ok'; mode['entry'] = 'ok'
    # 点开顶栏的「本页目录」：返回 [各条, 标着正在看的那条]，菜单留开着
    def toc_open(p):
        p.get_by_test_id('page-toc').click(); m = p.locator('.wm-toc-menu:not(.ant-dropdown-hidden) .ant-dropdown-menu'); m.wait_for(); p.wait_for_timeout(300)
        return [x.inner_text().strip() for x in m.get_by_test_id('page-toc-item').all()], [x.inner_text().strip() for x in m.locator('.ant-dropdown-menu-item-selected').all()]
    pg.goto(f'{M}/use/{CARD}?v=vk-board#b4'); pg.wait_for_selector('[data-bb=table][data-bb-state=ready]')
    try: pg.wait_for_function("() => document.getElementById('b4')?.classList.contains('wm-anchor-flash')", timeout=5000)
    except Exception: pass
    jump = pg.evaluate("""() => { const m = document.querySelector('.wm-bp-body').getBoundingClientRect(), el = document.getElementById('b4'); if (!el) return null;
      const r = el.getBoundingClientRect(); return { kind: el.dataset.bb, inView: r.top >= m.top - 2 && r.top < m.bottom - 40, flash: el.classList.contains('wm-anchor-flash') }; }""")
    check('打开带 #b4 的链接：第 5 块（巡检记录）有这个锚点，定位到看得见的地方并高亮', bool(jump) and jump['kind'] == 'table' and jump['inView'] and jump['flash'], jump)
    pg.wait_for_timeout(300)
    toc, on = toc_open(pg)
    check('跳到的块靠近页底、滚不到顶：目录里标着的仍是它（巡检记录），不被「滚到底」抢成最后一条', on == ['巡检记录'], on)
    # 期望照这次取数的合成应答算（有标题的块按次序；块键是它在应答里的序号）
    vb = view_result('vk-board', {})['blocks']
    exp_toc = [b['title'] for b in vb if b.get('title')]
    plan = 'b' + str(next(i for i, b in enumerate(vb) if b.get('title') == '改巡检计划'))
    check('超过 3 块：顶栏有「本页目录」，点开是有标题的块（筛选栏没标题不进）', len(vb) > 3 and toc == exp_toc and '' not in toc, (toc, exp_toc))
    small = pg.evaluate(open('scripts/lib/mouse-targets.js', encoding='utf-8').read(), '.wm-toc-menu'); check('目录里每一条都不小于 32×32', small == [], small)
    pg.get_by_test_id('page-toc-item').filter(has_text='改巡检计划').click()
    try: pg.wait_for_function(f"() => location.hash === '#{plan}'", timeout=5000)
    except Exception: pass
    pg.wait_for_timeout(600); at = pg.evaluate('() => location.hash'); _, cur = toc_open(pg)
    check('点目录里的一条：地址换成这一块的 #键；再点开，标着的是它', at == f'#{plan}' and cur == ['改巡检计划'], (at, cur))
    pg.keyboard.press('Escape'); pg.get_by_test_id('page-toc').click(); pg.wait_for_timeout(300)
    wide = {}
    for w, h in [(1093, 614), (1366, 768), (1920, 940)]:
        pg.set_viewport_size({'width': w, 'height': h}); pg.wait_for_timeout(200)
        wide[w] = pg.evaluate("() => { const m = document.querySelector('.wm-bp-body'), b = m.getBoundingClientRect(), g = document.querySelector('.wm-dash-grid').getBoundingClientRect(); return [Math.round(g.left - b.left), Math.round(b.left + m.clientWidth - g.right)]; }")
    pg.set_viewport_size({'width': 1440, 'height': 900})
    check('有目录的视图：内容照样铺满，左右各留 24px', all(x == [24, 24] for x in wide.values()), wide)
    copied = copied_by(pg, pg.locator('[data-testid=copy-anchor][data-anchor=b3] button'))
    want = pg.evaluate("() => location.origin + location.pathname + location.search + '#b3'")
    check('块标题旁「复制本块链接」：按 http 打开也复制得成，是当前地址（保留视图）加 #b3；统计卡没有这个按钮', copied == want and pg.locator('[data-bb=stat] [data-testid=copy-anchor]').count() == 0, (copied, want))
    ps = ctx.new_page(); ps.route('**/api/bench-views/**', on_bv); ps.set_viewport_size({'width': 1440, 'height': 420}); ps.set_default_timeout(10000)
    ps.goto(f'{M}/use/{CARD}?v=vk-board'); ps.wait_for_selector('[data-bb=table][data-bb-state=ready]'); ps.wait_for_selector('[data-testid=page-toc]')
    _, first = toc_open(ps); ps.get_by_test_id('page-toc').click(); ps.wait_for_timeout(300)
    ps.evaluate("() => { const m = document.querySelector('.wm-bp-body'); m.scrollTop = m.scrollHeight; }"); ps.wait_for_timeout(200)
    _, last = toc_open(ps); box = ps.locator('.wm-toc-menu .ant-dropdown-menu').bounding_box(); ps.get_by_test_id('page-toc').click(); ps.wait_for_timeout(300)
    check('打开目录时标着正看到的那一块：在顶上是第一条，滚到底是最后一条；窗口很矮时菜单也在窗口里', first == ['本月巡检'] and last == ['改巡检计划'] and box['y'] >= 0 and box['y'] + box['height'] <= 420, (first, last, box))
    try: ps.wait_for_selector('[data-testid=back-to-top]', timeout=5000)
    except Exception: pass
    check('滚过一屏出现「回到顶部」', ps.locator('[data-testid=back-to-top]').count() == 1)
    if ps.locator('[data-testid=back-to-top]').count(): ps.locator('[data-testid=back-to-top]').click()
    try: ps.wait_for_function("() => document.querySelector('.wm-bp-body').scrollTop === 0", timeout=5000)
    except Exception: pass
    ps.set_viewport_size({'width': 390, 'height': 844}); ps.wait_for_timeout(200)
    nar = ps.evaluate("() => [Math.round(document.querySelector('[data-bb=table]').getBoundingClientRect().width), document.documentElement.scrollWidth - innerWidth]")
    check('390 宽：表格占满整行，不横向溢出', nar[0] >= 330 and nar[1] <= 0, nar); ps.set_viewport_size({'width': 1440, 'height': 420}); ps.wait_for_timeout(100)
    check('点「回到顶部」：回到页首，按钮收起', ps.evaluate("() => document.querySelector('.wm-bp-body').scrollTop") == 0 and ps.locator('[data-testid=back-to-top]').count() == 0)
    ps.close()
    mode['entry'] = 'many'
    pg.goto(f'{M}/use/{CARD}?v=vk-x30'); pg.wait_for_selector('[data-testid=bench-page-tab][aria-selected=true]'); pg.wait_for_timeout(300)
    GEO = """() => { const s = document.querySelector('.wm-bp-tabs').getBoundingClientRect(); const tabs = [...document.querySelectorAll('[data-testid=bench-page-tab]')];
      const c = document.querySelector('[data-testid=bench-page-tab][aria-selected=true]'); const r = c.getBoundingClientRect();
      return { n: tabs.length, rows: new Set(tabs.map((t) => Math.round(t.getBoundingClientRect().top))).size, h: Math.round(s.height), cur: c.textContent, curIn: r.left >= s.left - 1 && r.right <= s.right + 1 }; }"""
    geo = pg.evaluate(GEO)
    check('40 个页签：只占一行，当前页签露在页签条里', geo['n'] == 40 and geo['rows'] == 1 and geo['h'] <= 40 and geo['cur'] == '合成视角30' and geo['curIn'], geo)
    more = pg.locator('[data-testid=bench-page-tabs-more]')
    check('放不下：最右有「更多」', more.count() == 1)
    more.click()
    # 菜单里一条都没有时不在这里抛错，由下面的断言带着当时的清单报
    try: pg.wait_for_selector('[data-testid=bench-page-tabs-more-item]', timeout=5000)
    except Exception: pass
    items = [x.inner_text().strip() for x in pg.locator('[data-testid=bench-page-tabs-more-item]').all()]
    check('「更多」里列出没露全的页签：有第一个「巡检看板」，没有当前这个', '巡检看板' in items and '合成视角30' not in items, items)
    if pg.locator('[data-testid=bench-page-tabs-more-item]', has_text='巡检看板').count(): pg.locator('[data-testid=bench-page-tabs-more-item]', has_text='巡检看板').click()
    try: pg.wait_for_function("() => document.querySelector('[data-testid=bench-page-tab][aria-selected=true]')?.textContent === '巡检看板'", timeout=10000)
    except Exception: pass
    pg.wait_for_timeout(300); geo = pg.evaluate(GEO)
    check('从「更多」选「巡检看板」：换到这份视图，它也露在页签条里', geo['cur'] == '巡检看板' and geo['curIn'], geo)

    pg.goto(f'{M}/use/{CARD}?v=vk-x30')
    pg.wait_for_selector('[data-testid=bench-page-tab][aria-selected=true]')
    more.wait_for()
    pg.set_viewport_size({'width': 1024, 'height': 900})
    try: pg.wait_for_function(f'() => ({GEO})().curIn', timeout=3000)
    except Exception: pass
    geo = pg.evaluate(GEO)
    check('B1：1440 缩到 1024 仍溢出时，当前页签完整可见', more.count() == 1 and geo['cur'] == '合成视角30' and geo['curIn'], geo)

    pg.evaluate("() => { document.querySelector('.wm-bp-tabs').scrollLeft = 0; }")
    pg.wait_for_function(f'() => !({GEO})().curIn')
    more.click()
    current_item = pg.locator('[data-testid=bench-page-tabs-more-item]', has_text='合成视角30')
    current_item.wait_for()
    before = (pg.url, len(log['render']))
    current_item.click()
    try: pg.wait_for_function(f'() => ({GEO})().curIn', timeout=3000)
    except Exception: pass
    geo = pg.evaluate(GEO)
    check('B1：更多里重选当前项只显露页签，不导航或重新取数', geo['cur'] == '合成视角30' and geo['curIn'] and before == (pg.url, len(log['render'])), (geo, before, pg.url, len(log['render'])))
    pg.set_viewport_size({'width': 1440, 'height': 900})
    mode['entry'] = 'ok'

    print('列格式和仅详情列')
    mode['format'] = True
    pg.goto(f'{M}/use/{CARD}')
    table = pg.locator('[data-bb=table][data-bb-state=ready]')
    table.wait_for()
    stat = pg.locator('[data-bb=stat] .wm-dash-display')
    check('表格和统计卡均显示 0.70万，表格比例显示 15.00%', stat.inner_text().strip() == '0.70万'
          and table.get_by_role('cell', name='0.70万', exact=True).count() == 1
          and table.get_by_role('cell', name='15.00%', exact=True).count() == 1, (stat.inner_text(), table.inner_text()))
    check('仅详情列不占主表列', '来源校验' not in table.inner_text() and FORMAT_ROW['raw'] not in table.inner_text(), table.inner_text())
    table.get_by_role('button', name='原行／来源详情').click()
    drawer = pg.get_by_role('dialog', name='原行／来源详情')
    drawer.get_by_text(FORMAT_ROW['raw'], exact=True).wait_for()
    check('行详情显示仅详情列及其原始值', '来源校验' in drawer.inner_text() and FORMAT_ROW['raw'] in drawer.inner_text(), drawer.inner_text())
    check('#1287 数据集没写说明：数据集名称旁不出说明图标', drawer.get_by_test_id('bench-row-dataset-desc').count() == 0)
    pg.keyboard.press('Escape')
    drawer.wait_for(state='hidden')
    mode['dataset_description'] = '用途：合成明细\n维护方：合成组'
    table.get_by_role('button', name='原行／来源详情').click()
    drawer.get_by_text(FORMAT_ROW['raw'], exact=True).wait_for()
    icon = drawer.get_by_test_id('bench-row-dataset-desc')
    icon.hover()
    tip = pg.locator('.wm-ds-desc-full')
    tip.wait_for(state='visible')
    check('#1287 数据集写了说明：名称旁出图标，悬停看到全文（保留换行）', icon.count() == 1 and tip.inner_text() == '用途：合成明细\n维护方：合成组', tip.inner_text())
    mode.pop('dataset_description', None)
    mode['format'] = False

    print('取值说法与小数位（#1118 1b）')
    mode['labels'] = True
    pg.goto(f'{M}/use/{CARD}')
    pg.wait_for_selector('[data-bb=bar][data-bb-state=ready]')
    canvas = pg.locator('[data-bb=bar] .wm-bb-canvas')
    aria = canvas.get_attribute('aria-label') or ''
    check('柱状图横轴照说法：少于 10、10 及以上；没配说法的照原值 odd；不露 lt10、ge10', '少于 10' in aria and '10 及以上' in aria and 'odd' in aria and 'lt10' not in aria and 'ge10' not in aria, aria)
    tbl = pg.locator('[data-bb=table][data-bb-state=ready]')
    check('查询列 format.decimals 为 1：4.25 显示 4.3，15 显示 15.0', tbl.get_by_role('cell', name='4.3', exact=True).count() == 1 and tbl.get_by_role('cell', name='15.0', exact=True).count() == 1, tbl.inner_text())
    pg.locator('[data-filter=stage] .ant-select').click()
    pg.wait_for_selector('.ant-select-item-option')
    opts = [x.inner_text().strip() for x in pg.locator('.ant-select-item-option').all()]
    check('下拉选项照说法：首单、复购；没配的 p9 照原值', opts == ['首单', '复购', 'p9'], opts)
    n_lbl = len(log['render'])
    pg.locator('.ant-select-item-option', has_text='首单').click()
    pg.wait_for_function("() => new URLSearchParams(location.search).get('p.stage') === 'p0'")
    until(pg, lambda: len(log['render']) > n_lbl)
    check('选「首单」：地址和取数参数都是原值 p0，选择框显示说法', q_of(pg).get('p.stage') == 'p0' and log['render'][-1][1] == {'stage': 'p0'} and '首单' in pg.locator('[data-filter=stage]').inner_text(), (pg.url, log['render'][-1:], pg.locator('[data-filter=stage]').inner_text()))
    mode['labels'] = False

    print('大视图：先出首屏、其余一步步补；没变的不重画')
    mode['big'] = True
    ALL = BIG_TABLES * BIG_ROWS
    # 每一帧记一次：画出来几行、是不是还没画完、几张表、整页多高、几块写着还在加载；数每个格子写数字的次数（重画一格就写一次）；每 5 秒一问的变更改成 0.3 秒，每分钟一次的重画改成 0.2 秒
    WATCH = """(() => {
      window.__frames = []; window.__fmt = 0; window.__printed = null;
      const rows = () => document.querySelectorAll('[data-bb=table] tr.ant-table-row').length;
      const nf = Intl.NumberFormat.prototype, get = Object.getOwnPropertyDescriptor(nf, 'format').get;
      Object.defineProperty(nf, 'format', { configurable: true, get() { window.__fmt++; return get.call(this); } });
      const st = window.setTimeout, si = window.setInterval;
      window.setTimeout = (f, ms, ...a) => st(f, ms === 5000 ? 300 : ms, ...a); window.setInterval = (f, ms, ...a) => si(f, ms === 60000 ? 200 : ms, ...a);
      const look = () => { const g = document.querySelector('.wm-dash-grid'); if (g) { const n = rows(), busy = g.getAttribute('aria-busy') === 'true', f = window.__frames, l = f[f.length - 1];
        if (!l || l[0] !== n || l[1] !== busy) f.push([n, busy, document.querySelectorAll('[data-bb=table]').length, document.querySelector('.wm-bp-body').scrollHeight, document.querySelectorAll('.wm-bb-wait').length]);
        if (window.__printing && busy && n && window.__printed === null) { window.dispatchEvent(new Event('beforeprint')); window.__printed = [n, rows()]; } }
        requestAnimationFrame(look); }; requestAnimationFrame(look); })()"""
    PICKED = f";localStorage.setItem('wm.rows', JSON.stringify({json.dumps([[f'{CARD}/vk-board/{i}', 200] for i in range(1, BIG_TABLES + 1)])}))"
    def open_big(hash_='', extra='', picked=PICKED, rows=ALL):
        t = ctx.new_page(); t.set_default_timeout(30000); t.route('**/api/bench-views/**', on_bv); t.add_init_script(WATCH + picked + extra); t.goto(f'{M}/use/{CARD}{hash_}')
        try: t.wait_for_function(f"() => document.querySelectorAll('[data-bb=table] tr.ant-table-row').length === {rows} && !document.querySelector('.wm-dash-grid').getAttribute('aria-busy')")
        except PWTimeout: pass  # 没画完由下面的检查报
        return t
    t = open_big('#b9')
    frames = t.evaluate('window.__frames'); steps = sorted(set(f[0] for f in frames if f[1]))
    check('首屏先出来：第一张表画好时整页还标着没画完，行数一步步加上去，最后一行不少', len([n for n in steps if n]) >= 3 and frames[-1][0] == ALL and frames[-1][1] is False, (steps, frames[-1]))
    tall = [f[3] for f in frames]
    check('没画的表先占着位置：从头到尾都是这么多块，整页的高度前后差不到 3%（滚动条、目录和带锚点的链接不跳）', all(f[2] == BIG_TABLES for f in frames) and max(tall) - min(tall) < tall[-1] * 0.03, (frames[:2], frames[-1]))
    check('没画的每一块都写着还在加载，画好就去掉', all(f[4] == BIG_TABLES - f[0] // BIG_ROWS for f in frames) and frames[-1][4] == 0, (frames[:2], frames[-1]))
    at = t.evaluate("() => { const m = document.querySelector('.wm-bp-body').getBoundingClientRect(), r = document.getElementById('b9').getBoundingClientRect(); return Math.round(r.top - m.top); }")
    check('打开带 #b9 的链接：前面的表陆续画出来以后，第 9 张表仍停在顶上', -2 <= at <= 40, at)
    one = BIG_ROWS * 3  # 一张表有三列数字
    quiet = lambda: (t.wait_for_timeout(500), t.evaluate('window.__fmt'))[1]
    n0 = quiet(); r0 = len(log['render']); t.locator('[data-testid=bench-page-refresh]').click(); until(t, lambda: len(log['render']) > r0); n1 = quiet()
    check('点刷新、数据没变：一格也不重画', n0 >= one * BIG_TABLES and n1 == n0, (n0, n1))
    big['rev'] = 'b'; r0 = len(log['render']); until(t, lambda: len(log['render']) > r0); n2 = quiet()
    check('别人写了这个台里别的数据：页面自己取了新的，一格也不重画', len(log['render']) > r0 and n2 == n1, (n1, n2))
    t.locator('#b9 button', has_text='原行／来源详情').nth(5).click(); until(t, lambda: bool(log.get('row')))
    got = (log.get('row') or [{}])[-1]
    check('……这时点「原行／来源详情」：带的是新修订、点的那一行', got.get('target') == big_context(9) and got.get('index') == 5 and got.get('row', {}).get('sku') == 'SYN-9-5', got)
    t.keyboard.press('Escape')
    big.update(rev='c', cell='改过的货号'); t.wait_for_function("() => document.getElementById('b3').innerText.includes('改过的货号')"); n3 = quiet()
    check('别人改了一张表的一格：新值出来了，只重画那一张表', 0 < n3 - n2 <= one * 2, (n2, n3))
    mode['render'] = 'hold'; held.clear(); t.locator('[data-testid=bench-page-refresh]').click(); until(t, lambda: len(held) > 0)
    offs = lambda: t.evaluate("() => { const b = [...document.querySelectorAll('[data-bb=table] tr.ant-table-row button')]; return [b.length, b.filter((x) => x.disabled).length, [...document.querySelectorAll('[data-bb=table] header button')].filter((x) => x.textContent.includes('导出') && x.disabled).length]; }")
    try: t.wait_for_function("() => document.querySelector('[data-bb=table] tr.ant-table-row button').disabled", timeout=5000)
    except PWTimeout: pass
    was = offs(); mode['render'] = 'ok'
    for route, v, ps_ in held: fake(route, big_result(v, ps_))
    held.clear()
    try: t.wait_for_function("() => !document.querySelector('[data-bb=table] tr.ant-table-row button').disabled", timeout=5000)
    except PWTimeout: pass
    now = offs(); check('取数还在路上：每一行的按钮和「导出」都不能点；取回来以后都能点', was == [ALL, ALL, BIG_TABLES] and now == [ALL, 0, 0], (was, now))
    t.close()
    t = open_big('', ';window.__printing = true'); pr = t.evaluate('window.__printed')
    check('还没画完就打印：打印之前一次补齐，不缺表', bool(pr) and 0 < pr[0] < ALL and pr[1] == ALL, pr); t.close()
    # 没选过每页几行：视图里写着一页 200 行，打开先画 20 行；打印照视图里写的来，纸上不缺行
    first = BIG_TABLES * 20; t = open_big('', '', ';localStorage.removeItem("wm.rows")', first)
    frames = t.evaluate('window.__frames'); tall = [f[3] for f in frames]
    check('没选过的：每张先画 20 行，也是首屏先出来、高度前后不跳', frames[-1][0] == first and frames[-1][1] is False and any(f[1] for f in frames) and max(tall) - min(tall) < tall[-1] * 0.03, (frames[:3], frames[-1]))
    check('……每张都写着共几行、能翻页', t.locator('.ant-pagination-total-text').all_inner_texts() == [f'共 {BIG_ROWS} 行'] * BIG_TABLES, t.locator('.ant-pagination-total-text').all_inner_texts()[:3])
    count = "() => [document.querySelectorAll('[data-bb=table] tr.ant-table-row').length, document.querySelectorAll('.wm-bb .ant-pagination').length]"
    t.locator('#b2 .ant-pagination-item-3').click(); t.wait_for_function("() => document.querySelector('#b2 tr.ant-table-row').innerText.includes('SYN-2-40')")
    t.evaluate("() => window.dispatchEvent(new Event('beforeprint'))"); paper = t.evaluate(count)
    t.evaluate("() => window.dispatchEvent(new Event('afterprint'))"); until(t, lambda: t.evaluate(count)[0] == first)
    check('打印时每张表都是全的，不带页码；打完回到原来那样、停在原来那一页', paper == [ALL, 0] and t.evaluate(count) == [first, BIG_TABLES] and 'SYN-2-40' in t.locator('#b2 tr.ant-table-row').first.inner_text(), (paper, t.evaluate(count)))
    t.close(); mode['big'] = False
    # 不重画以后，「1 小时前」要自己往前走：页面开着不动、数据没变，过两个小时该说 3 小时前
    mode['synced'] = (datetime.now(timezone.utc) - timedelta(minutes=70)).strftime('%Y-%m-%d %H:%M:%S')
    t = ctx.new_page(); t.set_default_timeout(10000); t.route('**/api/bench-views/**', on_bv); t.clock.install(); t.goto(f'{M}/use/{CARD}')
    cell = t.locator('[data-bb=table] tr.ant-table-row'); cell.wait_for(); a = cell.inner_text(); r0 = len(log['render']); t.clock.fast_forward(2 * 3600 * 1000)
    try: t.wait_for_function("() => document.querySelector('[data-bb=table] tr.ant-table-row').innerText.includes('3 小时前')", timeout=5000)
    except PWTimeout: pass
    check('页面开着不动过了两小时：表里的「1 小时前」变成「3 小时前」，没有重新取数', '1 小时前' in a and '3 小时前' in cell.inner_text() and len(log['render']) == r0, (a, cell.inner_text(), len(log['render']) - r0)); t.close()
    mode.pop('synced', None)

    print('五、入口')
    mode['entry'] = '403'; pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('.wm-use-frame')
    check('入口 403（只带管理口令、跨站）：照原来嵌页面，不拦成提示页、不进视图台页面', pg.locator('[data-testid=bench-page]').count() == 0 and pg.locator('.wm-use-frame').count() == 1)
    mode['entry'] = '401'; pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('.wm-use-frame')
    check('入口 401（没登录）：照原来嵌页面，不拦成「去登录」、不进视图台页面', pg.locator('[data-testid=bench-page]').count() == 0 and pg.get_by_role('button', name='去登录').count() == 0)
    mode['entry'] = '500'; pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('[data-testid=use-entry-error]')
    check('入口读不到：说这会儿打不开，带「再试一次」，不提「这个台」', '这会儿打不开' in body_text(pg) and '这个台' not in pg.locator('[data-testid=use-entry-error]').inner_text())
    mode['entry'] = 'ok'; pg.get_by_role('button', name='再试一次').click(); pg.wait_for_selector('[data-testid=bench-page]')
    check('「再试一次」之后进了视图台页面', True)
    pg.unroute('**/api/bench-views/**')
    seen = []
    pg.on('response', lambda r: seen.append((urlparse(r.url).path, r.status)) if '/entry' in r.url else None)
    pg.goto(f'{M}/use/{CARD}'); pg.wait_for_selector('.wm-use-frame')
    check('#1098 嵌入使用页也有顶栏：「上一页」和面包屑「全景」', pg.locator('[data-testid=use-top-back]').count() == 1 and pg.locator('[data-testid=use-crumb-home]').count() == 1)
    check('没有台的卡片：实例里真的入口回 404，照原来嵌页面（顶栏是卡片名）', (f'/api/bench-views/{CARD}/entry', 404) in seen and '合成·嵌页台' in pg.locator('.wm-use-bar').inner_text() and pg.locator('[data-testid=bench-page]').count() == 0, seen)
    pg.goto(f'{M}/use/99999'); pg.wait_for_selector('text=工作台不存在')
    check('不存在的卡片：入口一样回 404，照原来说「工作台不存在」', ('/api/bench-views/99999/entry', 404) in seen, seen)
    b.close()
print(f'\nbench-page-browser: {ok} 过 / {fail} 败'); sys.exit(1 if fail else 0)
