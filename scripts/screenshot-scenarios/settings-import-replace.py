import json

from _helpers import pin_health_uptime


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    state['requests'] = []
    pin_health_uptime(env)

    def import_config(route):
        if route.request.method != 'POST':
            return route.abort()
        state['requests'].append(route.request.post_data_json)
        route.fulfill(json={'ok': True, 'imported': 1, 'skipped': 0})

    pg.route(base + '/api/import', import_config)


def open_replace(pg):
    pg.get_by_text('替换（清空后导入，危险）', exact=True).click()
    pg.locator('input[type=file][accept=".json,application/json"]').set_input_files({
        'name': 'synthetic-workbenches.json',
        'mimeType': 'application/json',
        'buffer': json.dumps({'workbenches': [{'name': 'Synthetic fixture'}]}).encode(),
    })
    pg.get_by_test_id('settings-import-replace-submit').wait_for(state='visible')


def before_click(env):
    open_replace(env['pg'])


def after_screenshot(env):
    pg, state = env['pg'], env['state']
    try:
        dialog = pg.get_by_role('dialog').filter(has=pg.get_by_test_id('settings-import-replace-submit'))
        assert '将导入 1 个工作台' in dialog.inner_text(), '确认框应显示导入数量'
        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.wait_for(state='hidden')
        assert not state['requests'], '取消不应提交导入'

        open_replace(pg)
        with pg.expect_response(lambda r: r.url == env['base'] + '/api/import' and r.request.method == 'POST'):
            dialog.get_by_test_id('settings-import-replace-submit').click()
        dialog.wait_for(state='hidden')
        expected = {'mode': 'replace', 'workbenches': [{'name': 'Synthetic fixture'}]}
        assert state['requests'] == [expected], '确认应原样提交选定的导入数据一次'
        print(f"  ✓ {env['name']} 取消零请求、确认单次替换导入")
    except Exception as error:
        env['unsettled'].append(env['name'])
        print(f"  ! {env['name']} 替换导入断言失败：{error}")
