import json
import re


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    answer_url = base + '/api/attention/answer'
    calls = []
    done_ids = set()
    state['answer_url'] = answer_url
    state['calls'] = calls

    delete_card = {
        'source': 'change-requests',
        'source_id': 'cr-shot-del',
        'category': 'review',
        'title': '合成：删除工作台申请',
        'waiting_for': 'person:x',
        'since': '2026-11-20T08:00:00Z',
        'answers': ['approve', 'reject'],
        'object': '',
        'phase': '',
        'link': '',
        'mine': True,
        'detail': {
            'kind': 'app',
            'op': 'delete',
            'slug': 'synthetic-shot-app',
            'title': '合成删除台',
            'exists': True,
            'requested_by': 'person:x',
            'reason': '合成删除理由：用于决策卡确认框截图回归',
            'created_at': '2026-11-20T08:00:00Z',
            'impact': {'versions': 3, 'files': 4},
        },
    }
    bind_card = {
        'source': 'principal-pending',
        'source_id': 'pp-shot-1',
        'category': 'review',
        'title': '合成外部账号待对接',
        'waiting_for': 'person:y',
        'since': '2026-11-20T08:30:00Z',
        'answers': ['bind'],
        'object': '',
        'phase': '',
        'link': '',
        'mine': True,
    }
    all_cards = [delete_card, bind_card]

    def attention(route):
        items = [c for c in all_cards if (c['source'], c['source_id']) not in done_ids]
        route.fulfill(json={
            'items': items,
            'counts': {'total': len(items), 'by_category': {'ask': 0, 'review': len(items), 'accept': 0, 'glance': 0, 'grant': 0}},
            'sources': {},
        })

    pg.route(base + '/api/attention', attention)
    pg.route(base + '/api/report-governance/inbox?*', lambda route: route.fulfill(json={
        'proposals': [],
        'next': None,
    }))

    def answer(route):
        if route.request.method != 'POST':
            return route.abort()
        body = json.loads(route.request.post_data or '{}')
        calls.append((route.request.method, route.request.url, body))
        done_ids.add((body.get('source'), body.get('source_id')))
        route.fulfill(json={
            'source': body.get('source'),
            'source_id': body.get('source_id'),
            'answer': body.get('answer'),
            'duplicate': False,
            'result': {},
        })

    pg.route(answer_url, answer)


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    answer_url = state['answer_url']
    calls = state['calls']
    try:
        dialog = pg.get_by_role('dialog')
        said = dialog.inner_text()
        assert '确定通过并删除？' in said, f'删除确认标题缺失：{said}'
        assert '3 个版本' in said and '4 个文件' in said, f'删除影响说明缺失：{said}'

        dialog.get_by_role('button', name=re.compile(r'^再\s*想\s*想$')).click()
        dialog.wait_for(state='hidden')
        assert not calls, '取消删除确认框不应发送请求'

        del_card = pg.locator('[data-testid=decision-card]', has_text='合成删除台')
        del_card.get_by_role('button', name='通过并删除').click()
        dialog.wait_for(state='visible')
        dialog.get_by_test_id('decision-action-confirm-submit').click()
        dialog.wait_for(state='hidden')
        del_card.wait_for(state='hidden')
        assert calls == [('POST', answer_url, {
            'source': 'change-requests',
            'source_id': 'cr-shot-del',
            'answer': 'approve',
            'input': {},
        })], f'通过并删除提交不符合预期：{calls}'

        bind_card = pg.locator('[data-testid=decision-card]', has_text='合成外部账号待对接')
        bind_card.get_by_role('button', name=re.compile(r'^对\s*接$')).click()
        bind_card.get_by_test_id('decision-bind-create').click()
        bind_card.get_by_test_id('decision-bind-name').fill('synthetic-new')
        bind_card.get_by_test_id('decision-confirm').click()
        dialog.wait_for(state='visible')
        bind_said = dialog.inner_text()
        assert '会新建一个人' in bind_said and 'synthetic-new' in bind_said, f'新建一个人的确认文案缺失：{bind_said}'

        dialog.get_by_role('button', name=re.compile(r'^再\s*想\s*想$')).click()
        dialog.wait_for(state='hidden')
        assert len(calls) == 1, '取消新建主体确认框不应发送请求'

        bind_card.get_by_test_id('decision-confirm').click()
        dialog.wait_for(state='visible')
        dialog.get_by_test_id('decision-action-confirm-submit').click()
        dialog.wait_for(state='hidden')
        bind_card.wait_for(state='hidden')
        assert len(calls) == 2 and calls[1] == ('POST', answer_url, {
            'source': 'principal-pending',
            'source_id': 'pp-shot-1',
            'answer': 'bind',
            'input': {'principal': 'user:synthetic-new', 'create': True},
        }), f'新建并对接提交不符合预期：{calls}'
        print(f"  ✓ decision-action-confirm@{vp['id']} 删除与新建主体两处确认框取消零请求、确认各只提交一次")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 决策卡确认断言失败：{error}')
