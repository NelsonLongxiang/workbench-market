# -*- coding: utf-8 -*-
"""知识树收拢散落的词条，浏览器回归（只用鼠标走完，词条全是编的）；合成实例由 scripts/knowledge-tree-front-browser.mjs 起：
     node scripts/knowledge-tree-front-browser.mjs scripts/knowledge-tree-move-browser.py
  · 「修改」里换一根枝就是挪过去：锁着的枝看得到、选不了；没点原因不送出去；存好写明挪到了哪，点「去看看」就到那条；
  · 「被哪一条取代」名字最像的排第一；标好以后旧的排到最后、写明以哪条为准，点过去就是那条，要滚的也滚到；
  · 改了名提醒旧名搜不到，点一下留作别名；别名、另见在抽屉里看得到、点得过去；上一条点的原因不带到下一条；
  · 留底写从哪枝挪到哪枝，管理员点一下挪回去；撤回前说清哪条会重新算数，撤回、撤销之后都对得上；
  · 两档桌面视口：「保存修改」一直看得见，漏填的那格会滚到眼前；每一样都点得中、看得清，不横着滚。"""
import json, os, sys, traceback, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1], encoding='utf-8'))
M, SHOTS = cfg['base'], cfg['shotsDir']
SMALL = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'lib', 'mouse-targets.js'), encoding='utf-8').read()
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])
def api(path, body=None):
    req = urllib.request.Request(M + '/api/knowledge-tree' + path, data=None if body is None else json.dumps(body).encode('utf-8'),
                                 headers={'content-type': 'application/json', 'x-admin-token': cfg['adminToken']}, method='GET' if body is None else 'POST')
    with urllib.request.urlopen(req, timeout=15) as r: return json.load(r)
def branch(name, items):
    r = api('/branches', {'parent_id': 0, 'name': name, 'meta_domain_id': 'meta-evidence', 'initial_knowledge': [{'term': t, 'definition': d} for t, d in items]})
    return r['domain']['id'], [k['id'] for k in r['knowledge']]
def entry(i): return next(({**k, 'home': d['name']} for d in api('/tree')['domains'] for k in d['knowledge'] if k['id'] == i), None)
def until(pg, test, ms=6000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())
CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)"
IN = "(e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }"
# 这一条连同它的按钮，在抽屉的词条清单里整个露出来没有（清单自己会滚）
SEEN = "(e) => { const r = e.getBoundingClientRect(), box = e.closest('.wm-kt-drawer-list').getBoundingClientRect(); return r.top > box.top - 1 && r.bottom < box.bottom + 1; }"
WIDE = "() => [...document.querySelectorAll('.wm-main, .ant-modal-body, .ant-drawer-body, .wm-kt-drawer-list')].every((e) => e.scrollWidth <= e.clientWidth)"

def walk(p):
    b = p.chromium.launch()
    def page(w=1366, h=768, admin=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': cfg['sessionCookie'], 'url': M}])
        ctx.add_init_script('window.__WM_KT_FORCE_NO_WEBGL__ = true;' + (f"sessionStorage.setItem('wm-admin-token', {json.dumps(cfg['adminToken'])});" if admin else ''))
        pg = ctx.new_page(); pg.errors, pg.sent = [], []
        pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        pg.on('request', lambda r: pg.sent.append((r.method, r.url.split('/api/knowledge-tree')[1], r.post_data_json)) if r.method in ('POST', 'PATCH') and '/api/knowledge-tree/' in r.url else None)
        return pg
    drawer, dialog = lambda pg: pg.locator('.ant-drawer-content'), lambda pg: pg.locator('.ant-modal-content:visible')
    rows = lambda pg: drawer(pg).locator('.wm-kt-drawer-item')
    row = lambda pg, i: rows(pg).filter(has=pg.get_by_test_id(f'kt-entry-edit-btn-{i}'))
    title, toasts = lambda pg: drawer(pg).locator('.ant-drawer-title').inner_text(), lambda pg: ' '.join(pg.locator('.ant-message-notice').all_inner_texts())
    # 下拉冒出来时先整个露一下，再缩成 0，才放大：露着就去念，机器慢一点念到的是空的。等它落定（那几个动画的类都摘了）才算
    options = lambda pg: pg.locator('.ant-select-dropdown:visible:not([class*=ant-slide-]) .ant-select-item-option')
    linked = lambda pg: drawer(pg).locator('.wm-kt-linked')
    def calm(pg): pg.wait_for_timeout(150); until(pg, lambda: pg.evaluate(CALM), 3000)
    def at(pg, i):
        pg.goto(f'{M}/knowledge-tree?entry={i}'); linked(pg).wait_for(); calm(pg)
    def edit(pg, i): pg.get_by_test_id(f'kt-entry-edit-btn-{i}').click(); pg.get_by_test_id('kt-edit-entry-form').wait_for(); calm(pg)
    def opened(pg, key):
        pg.get_by_test_id(key).click(); options(pg).first.wait_for(); return [x.inner_text() for x in options(pg).all()]
    def pick(pg, key, word):
        opened(pg, key); options(pg).filter(has_text=word).first.click(); pg.wait_for_timeout(150)
    def save(pg, why=None):
        if why: dialog(pg).get_by_role('button', name=why).click()
        dialog(pg).get_by_role('button', name='保存修改').click()
    patches = lambda pg: [x for x in pg.sent if x[0] == 'PATCH']

    A, (win, bid, crowd) = branch('投放方法', [['归因窗口', '点击之后多少天内的转化算在它头上。'], ['出价上限', '一次点击最多肯付多少。'], ['人群包', '投放时圈定的一批人。']])
    B, (last, first, even, rule) = branch('归因口径', [['末次点击', '转化全部算给最后一次点击，前面点过的都不算。'], ['首次点击', '转化全部算给第一次点击，后面点过的都不算。'], ['线性分摊', '一路点过的平均分这次转化。'], ['归因窗口期', '先说清从点击算还是从浏览算，再写几天。']])
    C, _ = branch('定稿口径', [['定稿词', '管理员定稿的解释。']]); api(f'/domains/{C}/lock', {'locked': True})

    # —— 挪枝 ——
    pg = page(); at(pg, win)
    check('抽屉里每条写着编号，智能体说的「#几」对得上', f'#{win} · v1' in row(pg, win).inner_text() and title(pg).startswith('投放方法'), row(pg, win).inner_text())
    edit(pg, bid); home = opened(pg, 'kt-edit-home'); off = options(pg).filter(has_text='定稿口径').get_attribute('class')
    check('「放在哪根枝上」列出现有的枝；锁着的写明、选不了', home == ['第 1 层 · 投放方法', '第 1 层 · 归因口径', '第 1 层 · 定稿口径（锁着）'] and 'ant-select-item-option-disabled' in off, [home, off])
    options(pg).filter(has_text='归因口径').click(); pg.wait_for_timeout(150); save(pg)
    until(pg, lambda: dialog(pg).locator('.ant-form-item-explain-error').count() == 1)
    check('没点原因：写明要点一个，一条都没送出去', dialog(pg).locator('.ant-form-item-explain-error').all_inner_texts() == ['点一个原因，或写一句'] and patches(pg) == [], patches(pg))
    save(pg, '放错枝了'); until(pg, lambda: '已挪到' in toasts(pg)); until(pg, lambda: rows(pg).count() == 2)
    now = entry(bid)
    check('点一个原因再存：只送改到的，挪过去了，编号不变；留在原来那根枝上接着看', patches(pg) == [('PATCH', f'/knowledge/{bid}', {'version': 1, 'term': '出价上限', 'definition': '一次点击最多肯付多少。', 'why': '放错枝了', 'domain_id': B})]
          and now['home'] == '归因口径' and now['version'] == 2 and title(pg).startswith('投放方法') and rows(pg).count() == 2 and '「出价上限」已挪到「归因口径」，编号和改动记录都还在' in toasts(pg), [patches(pg), now, toasts(pg)])
    pg.get_by_test_id('kt-moved-open').click(); until(pg, lambda: title(pg).startswith('归因口径') and linked(pg).count() == 1); calm(pg)
    check('「去看看」：换到那根枝，标出这一条', title(pg).startswith('归因口径') and linked(pg).count() == 1 and '出价上限' in linked(pg).inner_text() and linked(pg).evaluate(SEEN), title(pg))
    pg.get_by_test_id(f'kt-entry-revisions-btn-{bid}').click(); pg.get_by_test_id('kt-revisions-modal').get_by_text('放错枝了').wait_for(); calm(pg); said = pg.get_by_test_id('kt-revisions-modal').inner_text()
    check('改动记录写从哪根枝挪到哪根枝，没改字的不摆两栏；不是管理员没有退回', '从「投放方法」挪到「归因口径」' in said and pg.locator('.wm-kt-rev-diff').count() == 0 and dialog(pg).get_by_role('button', name='挪回').count() == 0, said)
    check('这一段没有脚本错误', pg.errors == [], pg.errors); pg.context.close()

    # —— 被取代 ——
    pg = page(); at(pg, win); edit(pg, win); near = opened(pg, 'kt-edit-superseded')
    check('「被哪一条取代」：名字最像的排第一，写着在哪根枝；没有它自己', near[0] == f'#{rule} 归因窗口期 · 归因口径' and not any(x.startswith(f'#{win} ') for x in near), near)
    options(pg).first.click(); pg.wait_for_timeout(150); save(pg, '重复了'); until(pg, lambda: '已标成' in toasts(pg)); until(pg, lambda: pg.get_by_test_id(f'kt-standing-{win}').count() == 1)
    order = [x.split('\n')[0] for x in rows(pg).all_inner_texts()]
    check('标好以后排到最后，写明以哪条为准；不再从它去查引用流程，别的照旧', order[-1] == '归因窗口' and pg.get_by_test_id(f'kt-standing-{win}').inner_text().strip() == f'已被 #{rule}「归因窗口期」取代，以那条为准' and pg.get_by_test_id(f'kt-flow-{win}').count() == 0
          and pg.get_by_test_id(f'kt-flow-{crowd}').count() == 1 and patches(pg)[-1][2].get('superseded_by') == rule and 'domain_id' not in patches(pg)[-1][2], [order, patches(pg)])
    pg.get_by_test_id(f'kt-standing-{win}').get_by_role('link').click(); until(pg, lambda: title(pg).startswith('归因口径')); calm(pg)
    until(pg, lambda: linked(pg).count() == 1 and linked(pg).evaluate(SEEN))
    check('点那句就到取代它的那条：换了枝，清单滚到它', title(pg).startswith('归因口径') and '归因窗口期' in linked(pg).inner_text() and linked(pg).evaluate(SEEN) and drawer(pg).locator('.wm-kt-drawer-list').evaluate('(e) => e.scrollTop') > 0, title(pg))

    # —— 改名、别名、另见 ——
    at(pg, crowd); edit(pg, win); dialog(pg).get_by_role('button', name='口径变了').click(); on = lambda: [x.inner_text() for x in dialog(pg).locator('.wm-pick[aria-pressed=true]').all()]; one = on()
    dialog(pg).get_by_role('button', name='取消').click(); until(pg, lambda: dialog(pg).count() == 0); edit(pg, crowd)
    check('上一条点的原因不带到下一条', one == ['口径变了'] and on() == [], [one, on()])
    hint = pg.get_by_test_id('kt-old-name'); none = hint.count(); pg.get_by_test_id('kt-edit-entry-form').locator('input').first.fill('定向人群'); hint.wait_for(); words = hint.locator('span').first.inner_text()
    hint.get_by_role('button', name='把旧名留作别名').click(); until(pg, lambda: hint.get_by_role('button').count() == 0); kept = hint.inner_text()
    pg.get_by_test_id('kt-edit-more').click(); tags = pg.get_by_test_id('kt-edit-aliases'); tags.wait_for(); tags = tags.locator('.ant-select-selection-item').all_inner_texts()
    check('改了名才提醒旧名搜不到了；点一下就留作别名，当场写明', none == 0 and words == '以后搜「人群包」就找不到这条了' and kept == '旧名「人群包」留作别名，搜它也找得到这条' and tags == ['人群包'], [none, words, kept, tags])
    # 能选几条的，选完下拉还开着，会盖住上面的原因；像人一样点一下别处收起它
    pick(pg, 'kt-edit-see', '末次点击'); dialog(pg).locator('.ant-modal-title').click(); until(pg, lambda: options(pg).count() == 0); save(pg, '说得更清楚些'); until(pg, lambda: pg.get_by_test_id(f'kt-aliases-{crowd}').count() == 1)
    check('存好：抽屉里写「也叫」和「另见」，另见点得过去', pg.get_by_test_id(f'kt-aliases-{crowd}').inner_text() == '也叫：人群包' and pg.get_by_test_id(f'kt-see-also-{crowd}').inner_text().split() == ['另见：', f'#{last}「末次点击」']
          and patches(pg)[-1][2] == {'version': 1, 'term': '定向人群', 'definition': '投放时圈定的一批人。', 'why': '说得更清楚些', 'see_also': [last], 'aliases': ['人群包']}, patches(pg)[-1])
    pg.get_by_test_id(f'kt-see-also-{crowd}').get_by_role('link').click(); until(pg, lambda: title(pg).startswith('归因口径') and linked(pg).count() == 1)
    check('「另见」点过去就是那条', '末次点击' in linked(pg).inner_text(), title(pg))
    check('这一段没有脚本错误', pg.errors == [], pg.errors); pg.context.close()

    # —— 管理员：挪回去、撤回和撤销 ——
    pg = page(admin=True); at(pg, bid); pg.get_by_test_id(f'kt-entry-revisions-btn-{bid}').click(); back = dialog(pg).get_by_role('button', name='挪回原来的枝'); back.wait_for(); calm(pg); back.click()
    until(pg, lambda: '已挪回' in toasts(pg)); until(pg, lambda: pg.get_by_test_id('kt-revisions-modal').locator('.ant-list-item').count() == 2); now = entry(bid)
    check('管理员点「挪回原来的枝」：回到原来那根，又记一行', '已挪回「投放方法」（已记为新一次改动）' in toasts(pg) and now['home'] == '投放方法' and now['version'] == 3 and '从「归因口径」挪到「投放方法」' in pg.get_by_test_id('kt-revisions-modal').inner_text(), [toasts(pg), now])
    at(pg, rule); row(pg, rule).get_by_role('button', name='撤回').click(); pop = pg.locator('.ant-popconfirm:visible'); pop.wait_for(); calm(pg); warn = pop.inner_text(); fits = pop.evaluate(IN)
    check('撤回之前说清：哪条标着被它取代、撤回后重新算数；小窗整个看得见', f'#{win}「归因窗口」标着被它取代，撤回后那条重新算数。' in warn and fits, [warn, fits])
    pop.get_by_role('button', name='撤回').click(); until(pg, lambda: '已撤回词条' in toasts(pg)); one = entry(win)
    undo = pg.locator('.ant-message-notice').get_by_role('button', name='撤销'); undo.click(); until(pg, lambda: '已恢复词条' in toasts(pg)); two = entry(win)
    check('撤回了旧的重新算数，点「撤销」又以那条为准', one['replaced_by'] == 0 and two['replaced_by'] == rule, [one, two])
    check('这一段没有脚本错误', pg.errors == [], pg.errors); pg.context.close()

    # —— 两档桌面视口 ——
    os.makedirs(SHOTS, exist_ok=True)
    for w, h in [(1366, 768), (1093, 614)]:
        pg = page(w, h, admin=True); at(pg, win); small, pale, wide = pg.evaluate(SMALL, '.wm-kt-drawer-list'), pale_in_both(pg, '.wm-kt-drawer-list'), pg.evaluate(WIDE)
        full = row(pg, win).evaluate("(e) => e.querySelector('.ant-list-item-meta').offsetWidth / e.offsetWidth"); calm(pg); pg.screenshot(path=os.path.join(SHOTS, f'move-drawer-{w}.png'))
        check(f'{w}×{h}：抽屉里标着已被取代的那条，字占满一行、按钮另起一行；每一样都点得中、浅色深色都看得清，不横着滚', small == [] and pale == [] and wide and full > .9, [small[:6], pale[:6], wide, full])
        edit(pg, win); key = dialog(pg).get_by_role('button', name='保存修改'); body = dialog(pg).locator('.ant-modal-body'); pg.screenshot(path=os.path.join(SHOTS, f'move-edit-{w}.png'))
        miss = dialog(pg).locator('.ant-form-item-explain-error'); key.click(); until(pg, lambda: miss.count() == 1); pg.wait_for_timeout(300); r, box = miss.bounding_box(), body.bounding_box()
        check(f'{w}×{h}：漏点原因，那一格滚到眼前，写着要点一个', miss.inner_text() == '点一个原因，或写一句' and box['y'] <= r['y'] and r['y'] + r['height'] <= box['y'] + box['height'], [r, box])
        dialog(pg).get_by_role('button', name='取消').click(); until(pg, lambda: dialog(pg).count() == 0); edit(pg, crowd); top = key.evaluate(IN) and dialog(pg).evaluate(IN)
        small, pale, wide = pg.evaluate(SMALL, '.ant-modal'), pale_in_both(pg, '.ant-modal'), pg.evaluate(WIDE); body.evaluate('(e) => { e.scrollTop = e.scrollHeight }'); pg.wait_for_timeout(150); low = key.evaluate(IN)
        pg.screenshot(path=os.path.join(SHOTS, f'move-edit-low-{w}.png'))
        check(f'{w}×{h}：「修改」整个窗看得见，滚到底「保存修改」也一直在；每一样都点得中、看得清，不横着滚', top and low and small == [] and pale == [] and wide, [top, low, small[:6], pale[:6], wide])
        dialog(pg).get_by_role('button', name='取消').click(); until(pg, lambda: dialog(pg).count() == 0); pg.get_by_test_id(f'kt-entry-revisions-btn-{crowd}').click(); pg.get_by_test_id('kt-revisions-modal').get_by_text('说得更清楚些').wait_for(); calm(pg)
        small, pale, wide = pg.evaluate(SMALL, '.ant-modal'), pale_in_both(pg, '.ant-modal'), pg.evaluate(WIDE); pg.screenshot(path=os.path.join(SHOTS, f'move-revisions-{w}.png'))
        check(f'{w}×{h}：改动记录也一样；没有脚本错误', small == [] and pale == [] and wide and pg.errors == [], [small[:6], pale[:6], wide, pg.errors]); pg.context.close()
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nknowledge-tree-move-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
