import re


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    types_url = base + '/api/types'
    type_deletes = []
    state['types_url'] = types_url
    state['type_deletes'] = type_deletes

    builtin_type = {'id': 1, 'key': 'web', 'name': 'Web 应用', 'icon': '',
                    'default_port': 80, 'health_method': 'GET', 'health_path': '/',
                    'expect_status': None, 'description': '内置类型',
                    'created_at': '2026-11-30 10:00:00'}
    in_use_type = {'id': 98, 'key': 'in-use-type', 'name': '合成·使用中类型', 'icon': '',
                   'default_port': 8080, 'health_method': 'GET', 'health_path': '/healthz',
                   'expect_status': 200, 'description': '仍有工作台使用',
                   'created_at': '2026-11-30 10:00:00'}
    custom_type = {'id': 99, 'key': 'custom-shot', 'name': '合成·自定义类型', 'icon': '',
                   'default_port': 9000, 'health_method': 'HEAD', 'health_path': '/ready',
                   'expect_status': None, 'description': '可删除的合成类型',
                   'created_at': '2026-11-30 10:00:00'}
    pg.route(types_url, lambda route: route.fulfill(
        json=[builtin_type, in_use_type] if type_deletes else [builtin_type, in_use_type, custom_type]
    ) if route.request.method == 'GET' else route.abort())
    pg.route(re.compile(re.escape(base + '/api/workbenches') + r'(?:\?.*)?$'), lambda route: route.fulfill(
        json=[{'id': 501, 'name': '合成·占用台', 'type': 'in-use-type'}]
    ) if route.request.method == 'GET' else route.abort())

    def delete_type(route):
        if route.request.method != 'DELETE':
            return route.abort()
        type_deletes.append(route.request.url)
        route.fulfill(json={'ok': True})

    pg.route(types_url + '/99', delete_type)


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    types_url = state['types_url']
    type_deletes = state['type_deletes']
    try:
        dialog = pg.get_by_role('dialog', name='删除类型「合成·自定义类型」？')
        opens = pg.get_by_test_id('type-delete-open')
        assert opens.count() == 1, '内置类型和使用中类型不应出现可点删除入口'
        dialog.get_by_role('button', name=re.compile(r'^取\s*消$')).click()
        dialog.wait_for(state='hidden')
        assert not type_deletes, '取消不应发送删除请求'
        opens.click()
        dialog.get_by_test_id('type-delete-submit').click()
        dialog.wait_for(state='hidden')
        opens.wait_for(state='hidden')
        pg.get_by_text('合成·使用中类型', exact=True).wait_for(state='visible')
        assert type_deletes == [types_url + '/99'], '确认应只删除目标类型一次'
        print(f"  ✓ type-delete@{vp['id']} 取消不请求、确认只删除一次、内置与使用中类型保留")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 删除类型断言失败：{error}')
