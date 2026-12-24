import os, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

DATASET = 'undo_ds'
MINE, OTHER = 41, 40  # 新的在前：我的批次后写（可撤），别人的批次先写（不可撤）
ORDINARY_MEMBER = 'user:screenshot-member'


def setup(env):
    """#1456 第三片：普通部门成员看「最近写入」并撤销自己的批次。

    合成一个数据集、两批写入：我的可撤、别人的不可撤。退役清单对成员回 403：
    页面要照常画出最近写入（#1556），退役、恢复不出现。
    只拦这个页面用到的三个读接口和撤销写接口；其余请求照常走真实实例。
    """
    pg, base, bench, state = env['pg'], env['base'], env['cfg']['bench'], env['state']
    posts, heads = [], []
    state['posts'], state['heads'] = posts, heads
    writes = [
        {'id': MINE, 'dataset': DATASET, 'op': 'append', 'rows': 3, 'actor': ORDINARY_MEMBER, 'at': 1796000040000,
         'undo_of': None, 'note': None, 'can_undo': True, 'undo_blocked': None},
        {'id': OTHER, 'dataset': DATASET, 'op': 'append', 'rows': 1, 'actor': 'user:screenshot-lead', 'at': 1796000000000,
         'undo_of': None, 'note': None, 'can_undo': False, 'undo_blocked': 'other'},
    ]
    datasets = BASE = base + '/api/bench-views/' + bench

    def reply(body):
        return lambda route: route.fulfill(json=body)

    pg.route(BASE + '/datasets', reply({'datasets': [
        {'name': DATASET, 'title': '可撤写入', 'description': '合成：撤销本批截图场景', 'version': 1,
         'columns': [{'name': 'id', 'type': 'integer'}, {'name': 'v', 'type': 'text'}]},
    ]}))
    # 成员没有范围「全部」的专用授予：退役清单的门照旧（#1556 保留了这道鉴权）
    pg.route(BASE + '/retired-datasets', lambda route: route.fulfill(
        status=403, json={'code': 403, 'message': '需要范围「全部」的专用授予'}))
    pg.route(BASE + '/datasets/' + DATASET + '/writes', lambda route: route.fulfill(json={'writes': writes}))

    def undo(route):
        if route.request.method != 'POST':
            return route.abort()
        heads.append(route.request.headers)
        posts.append(route.request.url)
        # 撤过的那批变 undone；新出的撤销批次排最上、自己不可撤（op）
        writes[1]['undo_blocked'] = 'undone'
        writes[1]['can_undo'] = False
        writes.insert(0, {'id': MINE + 1, 'dataset': DATASET, 'op': 'undo', 'rows': 3, 'actor': ORDINARY_MEMBER,
                          'at': 1796000100000, 'undo_of': MINE, 'note': '写错了，整批撤回',
                          'can_undo': False, 'undo_blocked': 'op'})
        return route.fulfill(json={'ok': True})

    pg.route(BASE + '/datasets/' + DATASET + '/writes/' + str(MINE) + '/undo', undo)


def before_screenshot(env):
    """截图前等清单画出来；场景的 click 负责打开弹窗。"""
    pg = env['pg']
    pg.get_by_test_id('datasets-writes').get_by_test_id('writes-table').wait_for(state='visible')


def after_screenshot(env):
    pg, vp, state = env['pg'], env['vp'], env['state']
    posts, heads = state['posts'], state['heads']
    # 普通成员：在用、最近写入两块照常，已退役、恢复不出现（#1556）
    assert pg.get_by_test_id('datasets-part-active').is_visible(), '成员应看得到在用数据集'
    assert pg.get_by_test_id('datasets-part-retired').count() == 0, '成员不应看到退役清单'
    assert pg.get_by_test_id('dataset-retire').count() == 0 and pg.get_by_test_id('dataset-restore').count() == 0, '成员不应有退役、恢复按钮'
    # 只取数据行：这张表设了 scroll.x，antd 会多渲染一行 aria-hidden 的测量行（.ant-table-measure-row），
    # 里面没有 write-id；按裸的 tbody tr 遍历会在它身上等到超时（#1556 评审）。数据行带 data-row-key（= rowKey "id"）。
    rows = pg.get_by_test_id('writes-table').locator('tbody tr[data-row-key]')
    ids = [rows.nth(i).get_by_test_id('write-id').inner_text() for i in range(rows.count())]
    assert ids[0] == '#' + str(MINE) and ids.index('#' + str(MINE)) < ids.index('#' + str(OTHER)), '只列这个数据集的批次，新的在前：%s' % ids
    mine, other = rows.filter(has_text='#' + str(MINE)).first, rows.filter(has_text='#' + str(OTHER)).first
    assert mine.get_by_test_id('write-undo').count() == 1, '自己的批次应有「撤销本批」按钮'
    assert other.get_by_test_id('write-undo').count() == 0, '别人的批次不应有撤销按钮'
    dialog = pg.get_by_test_id('undo-dialog')
    assert '#' + str(MINE) in dialog.inner_text() and '3' in dialog.inner_text(), '弹窗应写明批次号和行数'
    confirm = dialog.get_by_test_id('undo-confirm')
    assert confirm.is_disabled(), '没填理由时确认不可点'
    dialog.get_by_role('button', name='算了').click()
    dialog.wait_for(state='hidden')
    assert posts == [], '点「算了」不能发出撤销请求'
    mine.get_by_test_id('write-undo').click()
    dialog.get_by_test_id('undo-reason').fill('写错了，整批撤回')
    confirm.click()
    dialog.wait_for(state='hidden')
    assert posts == [env['base'] + '/api/bench-views/' + env['cfg']['bench'] + '/datasets/' + DATASET + '/writes/' + str(MINE) + '/undo'], '确认只发一次 POST 到 …/writes/:id/undo：%s' % posts
    assert all('x-admin-token' not in k.lower() and 'authorization' not in k.lower() for h in heads for k in h), '撤销请求不带管理口令与 Authorization'
    # 确认后弹窗一关，页面要重新拉 …/writes 再重渲染。第一行的 write-id 本来就在，只等它「存在」会立刻返回、
    # 读到刷新前的旧行（#1556 评审）。所以等待条件自己判「第一行已是新批次」，不用 expect：门的单测会在没有
    # playwright 的解释器里逐个执行本目录的模块，模块顶层不能引入它。
    new_id = '#' + str(MINE + 1)
    pg.wait_for_function(
        "(id) => document.querySelector('[data-testid=writes-table] tbody tr[data-row-key] [data-testid=write-id]')?.textContent === id",
        arg=new_id, timeout=10_000)
    first_id = pg.get_by_test_id('writes-table').locator('tbody tr[data-row-key]').first.get_by_test_id('write-id').inner_text()
    assert first_id == new_id, '清单刷新后新出的撤销批次在最上面，实际第一行：%s' % first_id
    top = pg.get_by_test_id('writes-table').locator('tbody tr[data-row-key]').first
    assert '撤销批次' in top.inner_text(), '新出的撤销批次应标为撤销批次：%s' % top.inner_text()
    print(f"  ✓ dataset-undo-write@{vp['id']} 成员看得到最近写入；取消不写入，确认只撤一次且不带口令")
