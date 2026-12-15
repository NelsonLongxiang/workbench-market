import json
import re


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    decide_url = base + '/api/a2a/decision-cards/decide'
    ref = {
        'key_fingerprint': 'sha256:' + '0' * 64,
        'team': 'synthetic/canvas/team-a',
        'card_id': 'c-shot-confirm',
        'rev': 3,
    }
    calls = []
    state['decide_url'] = decide_url
    state['ref'] = ref
    state['calls'] = calls

    card = {
        'source': 'a2a-decisions',
        'source_id': 'c-shot-1',
        'category': 'ask',
        'kind': 'a2a-decision',
        'title': '[P1] 观察者（合成团队）：合成问题 c-shot-1',
        'waiting_for': 'team:synthetic.example.invalid/team-a',
        'since': '2026-11-20T08:00:00Z',
        'answers': [],
        'object': '',
        'phase': '',
        'link': '',
        'mine': True,
        'detail': {
            'host': '合成宿主',
            'team': 'team-a',
            'proposer_kind': 'observer',
            'level': 'P1',
            'question': '合成：下周先上哪个版本？',
            'options': ['甲方案', '乙方案'],
            'recommended': '乙方案',
            'reason': '合成理由：用于确认框截图回归',
            'files': [{'name': 'spec.pdf', 'size': 2048}],
            'created_at': '2026-11-20T08:00:00Z',
            'decide_at': 'https://host.example.invalid/decide/1',
            'confirm': ref,
        },
    }

    pg.route(base + '/api/attention', lambda route: route.fulfill(json={
        'items': [card],
        'counts': {'total': 1, 'by_category': {'ask': 1, 'review': 0, 'accept': 0, 'glance': 0, 'grant': 0}},
        'sources': {},
    }))
    pg.route(base + '/api/report-governance/inbox?*', lambda route: route.fulfill(json={
        'proposals': [],
        'next': None,
    }))

    def decide(route):
        if route.request.method != 'POST':
            return route.abort()
        body = json.loads(route.request.post_data or '{}')
        calls.append({
            'method': route.request.method,
            'url': route.request.url,
            'body': body,
            'admin': bool(route.request.headers.get('x-admin-token')),
        })
        route.fulfill(json={'ok': True, 'state': 'decided'})

    pg.route(decide_url, decide)


def before_click(env):
    pg = env['pg']
    confirm_box = pg.get_by_test_id('decision-host-confirm')
    confirm_box.wait_for(state='visible')
    submit = pg.get_by_test_id('decision-host-submit')
    assert submit.is_disabled(), '未选择方案前确认按钮应禁用'
    pg.get_by_test_id('decision-host-options').get_by_text('甲方案', exact=True).click()
    pg.get_by_test_id('decision-host-note').fill('合成补充说明')


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    decide_url = state['decide_url']
    ref = state['ref']
    calls = state['calls']
    try:
        dialog = pg.get_by_role('dialog')
        said = dialog.inner_text()
        assert '确定选「甲方案」？' in said, f'确认框标题缺失：{said}'
        assert '不能撤回' in said and '1 个附件' in said, f'确认框警示文案缺失：{said}'

        dialog.get_by_role('button', name=re.compile(r'^再\s*想\s*想$')).click()
        dialog.wait_for(state='hidden')
        assert not calls, '取消确认框不应发送请求'
        assert pg.get_by_test_id('decision-host-confirm').is_visible(), '取消后确认入口应保留'

        pg.get_by_test_id('decision-host-submit').click()
        dialog.wait_for(state='visible')
        dialog.get_by_test_id('host-decision-confirm-submit').click()
        dialog.wait_for(state='hidden')
        done_el = pg.get_by_test_id('decision-host-done')
        done_el.wait_for(state='visible')
        assert '已确认「甲方案」，等节点回报' in done_el.inner_text(), '确认后应显示等待节点回报提示'
        assert pg.get_by_test_id('decision-host-confirm').count() == 0, '确认后入口应收起'
        expected = [{
            'method': 'POST',
            'url': decide_url,
            'body': {**ref, 'option': '甲方案', 'note': '合成补充说明'},
            'admin': False,
        }]
        assert calls == expected, f'确认请求不符合预期：{calls}'
        print(f"  ✓ host-decision-confirm@{vp['id']} 取消零请求、确认不带管理口令只提交一次并收起入口")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 节点决策卡确认断言失败：{error}')
