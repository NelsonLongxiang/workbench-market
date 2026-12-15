import json


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    confirm_url = base + '/api/report-governance/inbox/prop-shot-1/confirm'
    reject_url = base + '/api/report-governance/inbox/prop-shot-1/reject'
    digest = 'c' * 64
    calls = []
    state['confirm_url'] = confirm_url
    state['digest'] = digest
    state['calls'] = calls

    proposal = {
        'id': 'prop-shot-1',
        'status': 'pending',
        'expires_at': 1796176800000,
        'snapshot_sha256': digest,
        'op': 'dimension-create',
        'frozen': {
            'scope': {'area': 'ops', 'dimension': 'weekly-digest'},
            'args': {'title': '合成周报维度'},
        },
    }

    pg.route(base + '/api/report-governance/inbox?*', lambda route: route.fulfill(json={
        'proposals': [] if calls else [proposal],
        'next': None,
    }))

    def decide(route):
        if route.request.method != 'POST':
            return route.abort()
        body = json.loads(route.request.post_data or '{}')
        calls.append((route.request.method, route.request.url, body))
        route.fulfill(json={'status': 'confirmed' if route.request.url.endswith('/confirm') else 'rejected'})

    pg.route(confirm_url, decide)
    pg.route(reject_url, decide)


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    confirm_url = state['confirm_url']
    digest = state['digest']
    calls = state['calls']
    try:
        dialog = pg.get_by_role('dialog')
        confirm_btn = pg.get_by_test_id('report-gov-confirm-open')
        reject_btn = pg.get_by_test_id('report-gov-reject-open')

        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.wait_for(state='hidden')
        assert not calls, '取消确认框不应发送请求'

        reject_btn.click()
        dialog.wait_for(state='visible')
        assert '驳回此请求？' in dialog.inner_text(), '驳回弹窗应展示确认标题'
        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.wait_for(state='hidden')
        assert not calls, '取消驳回框不应发送请求'

        confirm_btn.click()
        dialog.get_by_test_id('report-gov-decide-submit').click()
        dialog.wait_for(state='hidden')
        confirm_btn.wait_for(state='hidden')
        pg.get_by_text('报告维度已登记。', exact=True).wait_for(state='visible')
        assert calls == [('POST', confirm_url, {'snapshot_sha256': digest})], '确认应携带摘要只提交一次'
        print(f"  ✓ report-governance-decide@{vp['id']} 确认与驳回取消零请求、确认携带摘要只提交一次")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 报告治理确认断言失败：{error}')
