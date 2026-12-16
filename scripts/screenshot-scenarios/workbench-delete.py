"""workbench-delete: 管理工作台「删除工作台」确认框（#1108 片 D）。

迁自 Market.tsx 里经 RowActions 的 modal.confirm。整段 /api/workbenches 被本场景接管：
GET 只回一张合成台，DELETE 只记账不落库，其余方法中止——截图门不产生任何真实删除。
"""
import re

WB_ID = 987654322
WB_NAME = '合成·待删工作台'


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    calls = []
    state['calls'] = calls
    row = {'id': WB_ID, 'name': WB_NAME, 'type': 'web', 'category': 'tools', 'url': base + '/shot', 'enabled': True,
           'last_status': 'up', 'last_checked_at': '2026-12-15 08:00:00', 'tags': [], 'description': '合成·截图用', 'icon': ''}

    def handle(route):
        method = route.request.method
        if method == 'GET':
            return route.fulfill(json=[row])
        if method == 'DELETE':
            calls.append(method + ' ' + route.request.url)
            return route.fulfill(json={'ok': True})
        return route.abort()

    pg.route(re.compile(re.escape(base) + r'/api/workbenches(\?|$|/)'), handle)


def _open(pg):
    """「更多操作 → 删除」，打开确认框。"""
    pg.get_by_role('row').filter(has_text=WB_NAME).get_by_role('button', name='更多操作').click()
    pg.get_by_role('menuitem', name='删除').click()


def before_click(env):
    _open(env['pg'])


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    calls = state['calls']
    try:
        dialog = pg.get_by_role('dialog')
        assert WB_NAME in dialog.inner_text(), '确认框应点名要删的工作台'
        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.wait_for(state='hidden')
        assert not calls, '取消不应发请求'

        _open(pg)
        pg.get_by_test_id('workbench-delete-submit').click()
        dialog.wait_for(state='hidden')
        assert calls == ['DELETE ' + env['base'] + '/api/workbenches/' + str(WB_ID)], '确认应只提交一次 DELETE'
        print(f"  ✓ workbench-delete@{vp['id']} 取消不请求、确认只提交一次 DELETE")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 交互断言失败：{error}')
