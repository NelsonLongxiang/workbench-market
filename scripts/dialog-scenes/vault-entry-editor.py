import re

from _helpers import set_admin_token

SECRET = True  # 出错时只报哪一行、什么错：错误原文里可能带着填进去的值


def vault_entry_fixture(pg, base):
    vault_entries = base + '/api/vault/entries'
    vault_api = re.compile(re.escape(base) + r'/api/vault/')
    entry = {'id': 'synthetic-vault-entry', 'title': '合成条目', 'kind': 'login', 'passwordHistoryCount': 0}
    stats = {'total': 1, 'byKind': {'login': 1}, 'byTag': {}, 'withTotp': 0,
             'trashCount': 0, 'favoriteCount': 0, 'expired': 0}

    def handle(route):
        url = route.request.url.split('?', 1)[0]
        if url == base + '/api/vault/status':
            return route.fulfill(json={'exists': True, 'unlocked': True, 'path': 'synthetic-vault', 'upstream': 'test'})
        if url == vault_entries and route.request.method == 'GET':
            return route.fulfill(json={'entries': [entry], 'stats': stats})
        return route.abort()

    pg.route(vault_api, handle)
    return handle, vault_api, vault_entries


def setup(env):
    state = env['state']
    state['vault_fixture'], state['vault_api'], state['vault_entries'] = vault_entry_fixture(env['pg'], env['base'])


def verify(env):
    pg, base, cfg, vault_entries = env['pg'], env['base'], env['cfg'], env['state']['vault_entries']
    # 打开时用的是替身，从这里起走这个实例的真库
    assert pg.get_by_role('dialog').locator('input[type=password]').first.input_value() == '', '打开时应是空表单'
    pg.unroute(env['state']['vault_api'], env['state']['vault_fixture'])
    pg.reload(wait_until='load')
    dialog = pg.get_by_role('dialog')
    secret = dialog.locator('input[type=password]').first
    title = dialog.get_by_label('标题', exact=True)
    add = pg.get_by_text('新增条目', exact=True)
    save = dialog.get_by_role('button', name=re.compile(r'^保\s*存$'))
    cancel = dialog.get_by_role('button', name=re.compile(r'^取\s*消$'))
    canary = cfg['vault_entry_secret']
    error_canary = cfg['vault_entry_error']
    entry_title = '合成新增'
    headers = {'X-Admin-Token': cfg['admin_token'], 'Origin': base}
    console_leaks = []
    writes = []
    pg.on('console', lambda msg: console_leaks.append(True) if error_canary in msg.text or canary in msg.text else None)

    def track_write(req):
        if req.url.startswith(vault_entries) and req.method in ('POST', 'PUT'):
            writes.append(req.method)

    pg.on('request', track_write)
    add.click()
    secret.fill(canary)
    cancel.click()
    dialog.wait_for(state='hidden')
    add.click()
    assert secret.input_value() == '' and title.input_value() == '', '取消后重开应为空表单'
    title.fill(entry_title)
    secret.fill(canary)

    def refuse_save(route):
        if route.request.method == 'POST':
            return route.fulfill(status=500, json={'error': error_canary})
        return route.fallback()

    pg.route(vault_entries, refuse_save)
    try:
        with pg.expect_response(lambda res: res.url == vault_entries and res.request.method == 'POST') as denied:
            save.click()
        assert denied.value.status == 500, '应收到合成的保存失败响应'
        pg.get_by_text('无法保存凭据，请重试', exact=True).wait_for()
        assert error_canary not in pg.locator('body').inner_text() and dialog.is_visible(), '失败提示不得回显服务端内容'
    finally:
        pg.unroute(vault_entries, refuse_save)

    # 等失败提示收走、按钮不再转圈，再点第二次。认按钮本身，不认名字：antd 偶尔把收成 0 宽的加载图标留在按钮里，名字就一直带着 loading
    retry_save = dialog.locator('.ant-modal-footer .ant-btn-primary:not(.ant-btn-loading)')
    pg.get_by_text('无法保存凭据，请重试', exact=True).wait_for(state='hidden')
    with pg.expect_response(lambda res: res.url == vault_entries and res.request.method == 'POST') as created:
        retry_save.click()
    assert created.value.status == 201, '真实隔离库新增失败'
    entry_id = created.value.json()['id']
    entry_url = vault_entries + '/' + entry_id
    dialog.wait_for(state='hidden')
    readback = pg.request.get(entry_url, headers=headers)
    assert readback.ok and readback.json().get('password') == canary, '真实隔离库未保存合成值'
    edit = pg.get_by_role('row').filter(has_text=entry_title).get_by_text('编辑', exact=True)
    edit.click()
    title.wait_for()
    assert title.input_value() == entry_title and secret.input_value() == canary, '编辑应加载当前合成条目'
    secret.fill('')
    with pg.expect_response(lambda res: res.url == entry_url and res.request.method == 'PUT') as updated:
        save.click()
    assert updated.value.ok, '真实隔离库编辑失败'
    dialog.wait_for(state='hidden')
    readback = pg.request.get(entry_url, headers=headers)
    assert readback.ok and not readback.json().get('password'), '编辑应清除真实隔离库中的密码字段'
    add.click()
    assert secret.input_value() == '', '保存后重开应为空表单'
    secret.fill(canary)
    set_admin_token(env, '')
    dialog.wait_for(state='hidden')
    pg.get_by_text('凭据库只给管理员', exact=True).wait_for()
    assert add.count() == 0 and edit.count() == 0, '同页撤权应移除新增和编辑入口'
    assert writes == ['POST', 'POST', 'PUT'] and pg.url == base + '/vault', '撤权后不得多写或跳转'
    assert not console_leaks, '合成凭据或失败标记进入浏览器日志'
    assert pg.request.delete(entry_url, headers=headers).ok, '合成条目移入回收站失败'
    assert pg.request.delete(base + '/api/vault/trash/' + entry_id, headers=headers).ok, '合成条目清理失败'
    return '真库新增、编辑、清除；撤权后入口收走；失败提示不回显服务端内容'
