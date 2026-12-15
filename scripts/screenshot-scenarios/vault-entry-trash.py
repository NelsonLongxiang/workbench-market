"""vault-entry-trash: 凭据库主列表「移入回收站」确认框（#1108 片 D）。

迁自 Vault.tsx 里经 RowActions 的 modal.confirm。整段 /api/vault/ 由本场景接管：
status 回已解锁，GET entries 只回一条合成条目，DELETE 只记账不落库——截图门不产生任何真实删除。
"""
import re

ENTRY_ID = 'synthetic-vault-trash'
ENTRY_TITLE = '合成·待移入回收站条目'


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    calls = []
    state['calls'] = calls
    vault_entries = base + '/api/vault/entries'
    entry = {'id': ENTRY_ID, 'title': ENTRY_TITLE, 'kind': 'login', 'passwordHistoryCount': 0}
    stats = {'total': 1, 'byKind': {'login': 1}, 'byTag': {}, 'withTotp': 0,
             'trashCount': 0, 'favoriteCount': 0, 'expired': 0}

    def handle(route):
        url = route.request.url.split('?', 1)[0]
        method = route.request.method
        if url == base + '/api/vault/status':
            return route.fulfill(json={'exists': True, 'unlocked': True, 'path': 'synthetic-vault', 'upstream': 'test'})
        if url == vault_entries and method == 'GET':
            return route.fulfill(json={'entries': [entry], 'stats': stats})
        if url == vault_entries + '/' + ENTRY_ID and method == 'DELETE':
            calls.append(method + ' ' + url)
            return route.fulfill(json={'ok': True})
        return route.abort()

    pg.route(re.compile(re.escape(base) + r'/api/vault/'), handle)


def _open(pg):
    """行内「更多操作 → 移入回收站」，打开确认框。"""
    pg.get_by_role('row').filter(has_text=ENTRY_TITLE).get_by_role('button', name='更多操作').click()
    pg.get_by_role('menuitem', name='移入回收站').click()


def before_click(env):
    _open(env['pg'])


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    calls = state['calls']
    try:
        dialog = pg.get_by_role('dialog')
        assert ENTRY_TITLE in dialog.inner_text(), '确认框应点名要移走的条目'
        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.wait_for(state='hidden')
        assert not calls, '取消不应发请求'

        _open(pg)
        pg.get_by_test_id('vault-entry-trash-submit').click()
        dialog.wait_for(state='hidden')
        assert calls == ['DELETE ' + env['base'] + '/api/vault/entries/' + ENTRY_ID], '确认应只提交一次 DELETE'
        print(f"  ✓ vault-entry-trash@{vp['id']} 取消不请求、确认只提交一次 DELETE")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 交互断言失败：{error}')
