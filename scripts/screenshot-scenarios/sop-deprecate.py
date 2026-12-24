"""sop-deprecate: SOP 列表「停用「标题」？」确认框（#1108 片 D）。

迁自 Sops.tsx 里经 RowActions 的 modal.confirm。整段 /api/sops 被本场景接管：
GET 只回一条已上架的合成 SOP（只有 published 行才有「停用」），POST 只记账不落库——截图门不产生任何真实状态变更。
"""
import re

SLUG = 'snapshot-sop'
TITLE = '合成 SOP'


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    calls = []
    state['calls'] = calls
    row = {'id': 1, 'slug': SLUG, 'title': TITLE, 'status': 'published',
           'active_version': 1, 'versions': [], 'kind': 'sop',
           'created_at': '2026-01-01 00:00:00', 'updated_at': '2026-01-01 00:00:00'}

    def handle(route):
        method = route.request.method
        if method == 'GET':
            return route.fulfill(json=[row])
        if method == 'POST' and route.request.url.endswith('/deprecate'):
            calls.append(method + ' ' + route.request.url)
            row['status'] = 'deprecated'
            return route.fulfill(json={'ok': True})
        return route.abort()

    pg.route(re.compile(re.escape(base) + r'/api/sops(/|$)'), handle)


def _open_menu(pg):
    pg.get_by_role('row').filter(has_text=TITLE).get_by_role('button', name='更多操作').click()


def before_click(env):
    _open_menu(env['pg'])


def after_screenshot(env):
    pg, vp, name, unsettled, state, base = env['pg'], env['vp'], env['name'], env['unsettled'], env['state'], env['base']
    calls = state['calls']
    try:
        dialog = pg.get_by_role('dialog')
        assert '停用「' + TITLE + '」？' in dialog.inner_text(), '确认框应写要停用的是哪一条（标题）'
        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.wait_for(state='hidden')
        assert not calls, '取消不应发请求'

        _open_menu(pg)
        pg.locator(env['page']['click']).first.click(timeout=5000)
        pg.get_by_test_id('sop-deprecate-submit').click()
        dialog.wait_for(state='hidden')
        assert calls == ['POST ' + base + '/api/sops/' + SLUG + '/deprecate'], '确认应只提交一次 deprecate'
        print(f"  ✓ sop-deprecate@{vp['id']} 取消不请求、确认只提交一次 deprecate")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 交互断言失败：{error}')
