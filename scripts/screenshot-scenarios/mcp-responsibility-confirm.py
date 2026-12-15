import re


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    confirms = []
    state['confirms'] = confirms
    confirm_url = base + '/api/mcp/responsibilities/23/confirm'
    state['confirm_url'] = confirm_url
    proposals = [{'id': 23, 'session': '合成旧会话', 'proposed_by': 'user:proposer'}]

    def respond(body):
        return lambda route: route.fulfill(json=body)

    for endpoint, body in {
        'sessions': [], 'tools': [], 'upstreams': [], 'calls?limit=100': [],
        'access-requests?status=pending': [],
    }.items():
        pg.route(base + '/api/mcp/' + endpoint, respond(body))

    def mine(route):
        return route.fulfill(json={'proposals': [] if confirms else proposals})

    pg.route(base + '/api/mcp/responsibilities/mine', mine)

    def confirm(route):
        confirms.append((route.request.method, route.request.url))
        return route.fulfill(json={'ok': True})

    pg.route(base + '/api/mcp/responsibilities/*/confirm', confirm)


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    dialog = pg.get_by_role('dialog', name='确认担任这个会话的责任人？')
    trigger = pg.get_by_test_id('mcp-responsibility-confirm-open')
    try:
        dialog.wait_for(state='visible')
        assert '合成旧会话' in dialog.inner_text(), '确认框应点出是哪个会话'
        dialog.get_by_role('button', name=re.compile(r'^取\s*消$')).click()
        dialog.wait_for(state='hidden')
        assert state['confirms'] == [] and trigger.count() == 1, '取消不应发请求，待确认项应保留'
        trigger.click()
        with pg.expect_response(lambda response: response.url == state['confirm_url']) as confirmed:
            dialog.get_by_test_id('mcp-responsibility-confirm-submit').click()
        assert confirmed.value.ok, '确认请求应成功'
        dialog.wait_for(state='hidden')
        trigger.wait_for(state='detached')
        pg.get_by_text('待我确认的会话归属', exact=True).wait_for(state='detached')
        assert state['confirms'] == [('POST', state['confirm_url'])], '确认应只发一次目标请求'
        print(f"  ✓ mcp-responsibility-confirm@{vp['id']} 取消不请求、确认只发一次、列表读回移除该项")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 确认归属浏览器断言失败：{error}')
