"""Exercise the vault trash confirmation against an entirely synthetic entry."""
import re


ENTRY_ID = 'synthetic-vault-trash-entry'
TITLE = '合成回收站条目'


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    api = base + '/api/vault/'
    row = {'id': ENTRY_ID, 'title': TITLE, 'kind': 'login', 'deletedAt': 1796004000000}
    state['writes'] = writes = []
    state['purged'] = False

    def handle(route):
        request = route.request
        path = request.url.split('?', 1)[0]
        if request.method == 'GET':
            if path == api + 'status':
                return route.fulfill(json={
                    'exists': True, 'unlocked': True, 'path': 'synthetic-vault', 'upstream': 'test',
                })
            if path == api + 'entries':
                return route.fulfill(json={'entries': [], 'stats': {
                    'total': 0, 'byKind': {}, 'byTag': {}, 'withTotp': 0,
                    'trashCount': 0 if state['purged'] else 1, 'favoriteCount': 0, 'expired': 0,
                }})
            if path == api + 'trash':
                return route.fulfill(json=[] if state['purged'] else [row])
        else:
            writes.append((request.method, request.url))
            if request.method == 'DELETE' and path == api + 'trash/' + ENTRY_ID:
                state['purged'] = True
                return route.fulfill(json={'ok': True})
        return route.abort()

    pg.route(re.compile(re.escape(api)), handle)


def _open_menu(pg):
    row = pg.get_by_role('row').filter(has_text=TITLE)
    row.get_by_role('button', name='更多操作').click()


def before_click(env):
    pg = env['pg']
    pg.get_by_role('tab', name=re.compile(r'^回收站(?:\s+1)?$')).click()
    _open_menu(pg)


def after_screenshot(env):
    pg, state = env['pg'], env['state']
    title = '永久删除「' + TITLE + '」？'
    dialog = pg.get_by_role('dialog', name=title)
    dialog.get_by_role('button', name='取消', exact=True).click()
    dialog.wait_for(state='hidden')
    assert not state['writes'], '打开及取消确认不应发出写请求'

    _open_menu(pg)
    pg.locator(env['page']['click']).first.click(timeout=5000)
    button = dialog.get_by_test_id('vault-trash-purge-submit')
    button.evaluate('(button) => { button.click(); button.click(); }')
    dialog.wait_for(state='hidden')
    pg.get_by_text('回收站是空的', exact=True).wait_for()
    expected = ('DELETE', env['base'] + '/api/vault/trash/' + ENTRY_ID)
    assert state['writes'] == [expected], '确认应只删除一次选中的合成条目'
    print(f"  ✓ vault-trash-purge@{env['vp']['id']} 取消零请求、连续确认只删除一次、回收站已刷新")
