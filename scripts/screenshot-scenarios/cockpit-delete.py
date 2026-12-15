def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    cockpit_url = base + '/api/cockpits'
    cockpit_deletes = []
    state['cockpit_url'] = cockpit_url
    state['cockpit_deletes'] = cockpit_deletes

    readonly = {'id': 92, 'name': '合成·只读驾驶舱', 'panels': [],
                'updated_at': '2026-11-30 10:00:00', 'can': {'edit': False}}
    editable = {**readonly, 'id': 91, 'name': '合成·驾驶舱', 'can': {'edit': True}}
    pg.route(cockpit_url, lambda route: route.fulfill(json=[readonly] if cockpit_deletes else [editable, readonly]))

    def delete_cockpit(route):
        if route.request.method != 'DELETE':
            return route.abort()
        cockpit_deletes.append(route.request.url)
        route.fulfill(json={'ok': True})

    pg.route(cockpit_url + '/91', delete_cockpit)


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    cockpit_url = state['cockpit_url']
    cockpit_deletes = state['cockpit_deletes']
    try:
        dialog = pg.get_by_role('dialog')
        opens = pg.get_by_test_id('cockpit-delete-open')
        assert opens.count() == 1, '只读驾驶舱不应出现删除入口'
        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.wait_for(state='hidden')
        assert not cockpit_deletes, '取消不应发送删除请求'
        opens.click()
        dialog.get_by_test_id('cockpit-delete-submit').click()
        dialog.wait_for(state='hidden')
        opens.wait_for(state='hidden')
        pg.get_by_text('合成·只读驾驶舱', exact=True).wait_for(state='visible')
        assert cockpit_deletes == [cockpit_url + '/91'], '确认应只删除目标驾驶舱一次'
        print(f"  ✓ cockpit-delete@{vp['id']} 取消不请求、确认只删除一次、只读项保留")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 删除驾驶舱断言失败：{error}')
