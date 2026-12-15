import json


def setup(env):
    pg, base, state = env['pg'], env['base'], env['state']
    invite_url = base + '/api/report-governance/review-invites/inv-shot-1'
    review_url = base + '/api/report-dimensions/synth-weekly/templates/2/review'
    reviews = []
    state['review_url'] = review_url
    state['reviews'] = reviews

    pg.route(base + '/api/report-governance/inbox*', lambda route: route.fulfill(json={'proposals': [], 'next': None}))
    pg.route(invite_url, lambda route: route.fulfill(json={
        'dimension': 'synth-weekly',
        'template': {
            'version': 2,
            'sha256': 'a' * 64,
            'criteria_sha256': 'b' * 64,
            'body': {'title': '合成周报模板', 'blocks': ['摘要']},
        },
    }))

    def submit_review(route):
        if route.request.method != 'POST':
            return route.abort()
        payload = json.loads(route.request.post_data or '{}')
        reviews.append({'url': route.request.url, 'note': payload.get('note')})
        route.fulfill(json={'ok': True})

    pg.route(review_url, submit_review)


def before_click(env):
    pg = env['pg']
    pg.get_by_label('复核说明').fill('判据已核对')


def after_screenshot(env):
    pg, vp, name, unsettled, state = env['pg'], env['vp'], env['name'], env['unsettled'], env['state']
    review_url = state['review_url']
    reviews = state['reviews']
    try:
        dialog = pg.get_by_role('dialog')
        open_btn = pg.get_by_test_id('report-review-submit-open')
        dialog.get_by_role('button', name='取消', exact=True).click()
        dialog.wait_for(state='hidden')
        assert not reviews, '取消不应提交复核请求'

        open_btn.click()
        dialog.get_by_test_id('report-review-submit-confirm').click()
        dialog.wait_for(state='hidden')
        open_btn.wait_for(state='hidden')
        pg.get_by_text('复核已提交。', exact=True).wait_for(state='visible')
        assert reviews == [{'url': review_url, 'note': '判据已核对'}], '确认应携带说明只提交一次复核'
        print(f"  ✓ report-review-submit@{vp['id']} 取消不请求、确认携带说明只提交一次")
    except Exception as error:
        unsettled.append(name)
        print(f'  ! {name} 提交复核确认断言失败：{error}')
