# -*- coding: utf-8 -*-
"""知识树提请新枝，浏览器回归（除了枝名和新写的词条，全用鼠标走完；词条全是编的）；合成实例由 scripts/knowledge-tree-front-browser.mjs 起：
     node scripts/knowledge-tree-front-browser.mjs scripts/knowledge-tree-proposal-browser.py
  · 提的人：从树上选已有的迁进来，锁着的看得到、选不了，新写的可以空着；抄了一条很像的，当场给逐字对照，点两下撤回；
  · 管理员：首页那张卡写着先核哪几条；点开逐字对照，数量框出来，要先看的排在前；不同意点现成的原因；
  · 看的时候那条又被改了：这次同意不算，窗里换成现在的内容，再点才长出来；
  · 对照还没读到时「同意」点不动；关了窗，晚到的内容不会又把它打开；没读到就写明，照旧能审；
  · 两档桌面视口：几个按钮一直看得见，每一样都点得中、看得清，不横着滚。"""
import json, os, re, sys, traceback, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1], encoding='utf-8'))
M, SHOTS = cfg['base'], cfg['shotsDir']
SMALL = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'lib', 'mouse-targets.js'), encoding='utf-8').read()
ADMIN, MEMBER = {'x-admin-token': cfg['adminToken']}, {'cookie': f"session_id={cfg['sessionCookie']}"}
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])
def api(path, body=None, who=ADMIN, method=None):
    req = urllib.request.Request(M + '/api/knowledge-tree' + path, data=None if body is None else json.dumps(body).encode('utf-8'),
                                 headers={'content-type': 'application/json', **who}, method=method or ('GET' if body is None else 'POST'))
    with urllib.request.urlopen(req, timeout=15) as r: return json.load(r)
def items(pairs): return [{'term': t, 'definition': d} for t, d in pairs]
def branch(name, pairs):
    r = api('/branches', {'parent_id': 0, 'name': name, 'meta_domain_id': 'meta-evidence', 'initial_knowledge': items(pairs)})
    return r['domain']['id'], [k['id'] for k in r['knowledge']]
def propose(name, first): return api('/proposals', {'parent_id': 0, 'name': name, 'meta_domain_id': 'meta-evidence', 'initial_knowledge': first, 'why': '收拢散落的词条'}, MEMBER)['proposal']['id']
def proposal(i): return api(f'/proposals/{i}')['proposal']
def latest(name): return next(p for p in api('/proposals?status=all')['proposals'] if p['name'] == name)
def entry(i): return next(({**k, 'home': d['name']} for d in api('/tree')['domains'] for k in d['knowledge'] if k['id'] == i), None)
def rewrite(i, text): k = entry(i); api(f'/knowledge/{i}', {'version': k['version'], 'term': k['term'], 'definition': text, 'why': '补一句'}, method='PATCH')
def until(pg, test, ms=6000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())
CALM = "() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect.getComputedTiming().iterations === Infinity)"
IN = "(e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }"
WIDE = "() => [...document.querySelectorAll('.wm-main, .ant-modal-body')].every((e) => e.scrollWidth <= e.clientWidth)"
NEAR = '至少连续三天、每天两次读数都在线内，才放到下一档。'

def walk(p):
    b = p.chromium.launch()
    def page(w=1366, h=768, admin=False):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': cfg['sessionCookie'], 'url': M}])
        ctx.add_init_script('window.__WM_KT_FORCE_NO_WEBGL__ = true;' + (f"sessionStorage.setItem('wm-admin-token', {json.dumps(cfg['adminToken'])});" if admin else ''))
        pg = ctx.new_page(); pg.errors, pg.sent = [], []
        pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        pg.on('request', lambda r: pg.sent.append((r.url.split('/api/knowledge-tree')[1], r.post_data_json)) if r.method == 'POST' and '/api/knowledge-tree/' in r.url and not r.url.endswith('/trail') else None)
        return pg
    dialog, toasts = lambda pg: pg.locator('.ant-modal-content:visible'), lambda pg: ' '.join(pg.locator('.ant-message-notice').all_inner_texts())
    # 下拉落定了才念（动画的类都摘了），见 knowledge-tree-move-browser.py
    options = lambda pg: pg.locator('.ant-select-dropdown:visible:not([class*=ant-slide-]) .ant-select-item-option')
    first = lambda pg, key: pg.get_by_test_id(f'kt-initial-{key}')
    order = lambda pg: [x.get_attribute('data-testid')[len('kt-initial-'):] for x in dialog(pg).locator('.ant-list-item').all()]
    agree = lambda pg: pg.get_by_test_id('kt-proposal-approve')
    busy = lambda pg: 'ant-btn-loading' in agree(pg).get_attribute('class')
    def calm(pg): pg.wait_for_timeout(150); until(pg, lambda: pg.evaluate(CALM), 3000)
    def review(pg, i):
        pg.goto(f'{M}/knowledge-tree?proposal={i}'); pg.get_by_test_id('kt-proposal-modal').wait_for(); until(pg, lambda: agree(pg).count() == 0 or not busy(pg)); calm(pg)
    def form(pg):
        pg.goto(f'{M}/knowledge-tree'); pg.get_by_test_id('kt-branch-trigger').click(); pg.get_by_test_id('kt-branch-moved').wait_for(); calm(pg)
    def send(pg, name, why=None):
        dialog(pg).get_by_label('新分叉领域名称').fill(name)
        if why: dialog(pg).get_by_role('button', name=why).click()
        dialog(pg).get_by_role('button', name='提交分叉').click()
    looks = lambda pg, box: [pg.evaluate(SMALL, box)[:6], pale_in_both(pg, box)[:6], [] if pg.evaluate(WIDE) else ['横着滚了'], pg.errors]

    A, (win, bid, crowd) = branch('零散说法', [['归因窗口', '点击之后 7 天内的转化算在它头上。'], ['出价上限', '一次点击最多肯付多少。'], ['人群包', '投放时圈定的一批人。']])
    B, (gray, stop) = branch('放量规则', [['灰度放量', NEAR], ['停放条件', '有一项越线就停，先查原因。']])
    C, (done,) = branch('定稿口径', [['定稿词', '管理员定稿的解释。']]); api(f'/domains/{C}/lock', {'locked': True})

    # —— 提的人：从树上选着迁 ——
    pg = page(); form(pg); pg.get_by_test_id('kt-branch-moved').click(); options(pg).first.wait_for(); seen = [x.inner_text() for x in options(pg).all()]
    off = options(pg).filter(has_text='定稿词').get_attribute('class')
    check('「把已有的词条迁进来」列出树上的词条，写着在哪根枝；锁着的写明、选不了', seen == [f'#{win} 归因窗口 · 零散说法', f'#{bid} 出价上限 · 零散说法', f'#{crowd} 人群包 · 零散说法', f'#{gray} 灰度放量 · 放量规则', f'#{stop} 停放条件 · 放量规则', f'#{done} 定稿词 · 定稿口径（锁着）'] and 'ant-select-item-option-disabled' in off, [seen, off])
    for word in ('归因窗口', '停放条件'): options(pg).filter(has_text=word).click()
    dialog(pg).locator('.ant-modal-title').click(); until(pg, lambda: options(pg).count() == 0); empty = dialog(pg).get_by_text('新写的（名词解释，可以空着）').count()
    send(pg, '上线口径'); until(pg, lambda: dialog(pg).locator('.ant-form-item-explain-error').count() == 1); miss = dialog(pg).locator('.ant-form-item-explain-error').all_inner_texts(); none = list(pg.sent)
    dialog(pg).get_by_role('button', name='收拢散落的词条').click(); dialog(pg).get_by_role('button', name='提交分叉').click(); until(pg, lambda: '已提交分叉' in toasts(pg)); until(pg, lambda: dialog(pg).count() == 0)
    check('选了要迁的，新写的可以空着；没点原因只提醒这一格，一条都没送出去', empty == 1 and miss == ['点一个原因，或写一句'] and none == [], [empty, miss, none])
    check('点一个原因就提交：迁入的只送编号，空着的那一行不送；词条原地没动', [x[1] for x in pg.sent] == [{'parent_id': 0, 'name': '上线口径', 'meta_domain_id': latest('上线口径')['meta_domain_id'], 'initial_knowledge': [{'knowledge_id': win}, {'knowledge_id': stop}], 'why': '收拢散落的词条'}]
          and entry(win)['home'] == '零散说法' and entry(win)['version'] == 1 and dialog(pg).count() == 0, [pg.sent, toasts(pg)])

    # —— 提的人：抄了一条很像的，当场看到、撤回 ——
    form(pg); dialog(pg).get_by_placeholder('名词（最多 120 字）').fill('放量条件'); dialog(pg).get_by_placeholder('名词解释（最多 4000 字）').fill(NEAR.replace('三天', '三周')); send(pg, '照抄的枝', '现有的枝都放不下')
    until(pg, lambda: pg.get_by_test_id('kt-proposal-modal').count() == 1); until(pg, lambda: '很像' in toasts(pg)); calm(pg); one = first(pg, '放量条件'); said = one.inner_text()
    check('刚提完当场打开：写明和哪条很像、数量差在哪；没有「同意」，有「撤回申请」', f'和 #{gray}「灰度放量」很像，数量不一样：「三天」→「三周」' in said and one.locator('.wm-kt-amount').all_inner_texts() == ['三天', '三周'] and agree(pg).count() == 0
          and pg.get_by_test_id('kt-proposal-withdraw').is_visible() and '有 1 条和树上已有的很像，核一遍；不对就撤回重提' in toasts(pg), [said, toasts(pg)])
    pg.get_by_test_id('kt-proposal-withdraw').click(); pop = pg.locator('.ant-popconfirm:visible'); pop.wait_for(); calm(pg); ask, fits = pop.inner_text(), pop.evaluate(IN); before = latest('照抄的枝')['status']
    pop.get_by_role('button', name='撤回').click(); until(pg, lambda: '已撤回申请' in toasts(pg)); until(pg, lambda: dialog(pg).count() == 0)
    check('点两下撤回：先问一句（小窗整个看得见），再点才撤；窗关了，管理员那边没了', '要重新提一份' in ask and fits and before == 'pending' and latest('照抄的枝')['status'] == 'withdrawn' and dialog(pg).count() == 0, [ask, fits, before])
    review(pg, latest('照抄的枝')['id']); check('再打开：写着是提请人自己撤回的，没有按钮可点', '提请人自己撤回了，不用再审' in dialog(pg).inner_text() and pg.get_by_test_id('kt-proposal-withdraw').count() == 0, dialog(pg).inner_text())
    check('这一段没有脚本错误', pg.errors == [], pg.errors); pg.context.close()

    # —— 管理员：首页那张卡 ——
    mix = propose('放量口径', [*items([['毫不相干', '写一条树上没有的。'], ['放量条件', NEAR.replace('三天', '三周')]]), {'knowledge_id': bid}, {'knowledge_id': crowd}]); rewrite(bid, '一次点击最多肯付多少，按归因后的价值定。')
    pg = page(admin=True); pg.goto(f'{M}/attention?view=cards'); card = pg.get_by_test_id('decision-card').filter(has_text='放量口径'); card.wait_for(); warns = card.locator('.ant-typography-warning').all_inner_texts()
    check('首页那张卡：点同意之前就写着改过的、很像的，数量差在哪', warns == [f'提请之后又改过：#{bid}「出价上限」。点开看过现在的内容再同意', f'先核一下：「放量条件」和 #{gray}「灰度放量」很像，数量不一样：「三天」→「三周」。点开看逐字对照'], card.inner_text())
    card.get_by_role('button', name='同意，长出来').click(); until(pg, lambda: '又改过了' in toasts(pg)); check('改过的没看过就在首页点同意：不算，写明先点开看', '又改过了' in toasts(pg) and '打开这份申请' in toasts(pg) and proposal(mix)['status'] == 'pending' and entry(bid)['home'] == '零散说法', toasts(pg))
    card.get_by_role('button', name='不同意').click(); picks = card.locator('.wm-pick').all_inner_texts(); card.get_by_test_id('decision-cancel').click()
    check('首页上不同意：点现成的原因', picks == ['和已有的重复了', '数字没核对', '该挂在别的枝下', '解释没写清'], picks)

    # —— 管理员：审核窗 ——
    card.get_by_test_id('decision-kt-proposal-link').click(); pg.get_by_test_id('kt-proposal-modal').wait_for(); until(pg, lambda: not busy(pg)); calm(pg); one, moved = first(pg, '放量条件'), first(pg, bid)
    check('点开：标题写新写几条、迁入几条；数量不一样的、改过的排在前', '首批词条（4 条：新写 2，迁入 2）' in dialog(pg).inner_text() and order(pg) == ['放量条件', str(bid), '毫不相干', str(crowd)], order(pg))
    check('逐字对照：划掉的是树上那条写的，标出来的是这次写的，数量框出来；图例写着怎么看', one.locator('del').all_inner_texts() == ['三天'] and one.locator('ins').all_inner_texts() == ['三周'] and one.locator('.wm-kt-amount').count() == 2 and one.locator('.wm-kt-marked').inner_text() == '至少连续三天三周、每天两次读数都在线内，才放到下一档。'
          and pg.get_by_test_id('kt-initial-legend').inner_text() == '和树上相近的已经逐字对过：划掉的是树上那条写的，标出来的是这次写的。', one.inner_text())
    check('要迁入的：写着第几版、从哪根枝来；提请之后改过的给现在的内容；不是自己提的没有「撤回」', f'#{bid} · 第 2 版 · 从「零散说法」挪过来，编号和改动记录都留着' in moved.inner_text() and '提请之后又改过，下面是现在的内容' in moved.inner_text() and '按归因后的价值定。' in moved.inner_text() and pg.get_by_test_id('kt-proposal-withdraw').count() == 0, moved.inner_text())
    with pg.context.expect_page() as other: one.get_by_role('link', name='看那条').click()
    tab = other.value; tab.locator('.wm-kt-linked').wait_for(); check('「看那条」在新标签里打开树上那条，审核窗还在', '灰度放量' in tab.locator('.wm-kt-linked').inner_text() and dialog(pg).count() == 1, tab.url); tab.close()
    rewrite(crowd, '投放时圈定的一批人，每周更新一次。'); sent = len(pg.sent); agree(pg).click(); until(pg, lambda: '又改过了' in toasts(pg)); until(pg, lambda: '每周更新一次' in first(pg, crowd).inner_text()); until(pg, lambda: not busy(pg))
    check('看的时候那条又被改了：这次同意不算，窗里换成现在的内容', pg.sent[sent:] == [(f'/proposals/{mix}/approve', {'versions': {str(bid): 2, str(crowd): 1}})] and proposal(mix)['status'] == 'pending' and '第 2 版' in first(pg, crowd).inner_text() and '提请之后又改过' in first(pg, crowd).inner_text(), [pg.sent[sent:], first(pg, crowd).inner_text()])
    agree(pg).click(); until(pg, lambda: dialog(pg).count() == 0); now = [entry(i) for i in (bid, crowd)]
    check('看过再点就长出来：两条都在新枝里，编号没变，内容是看到的那一版', pg.sent[-1][1] == {'versions': {str(bid): 2, str(crowd): 2}} and [k['home'] for k in now] == ['放量口径'] * 2 and now[1]['definition'].endswith('每周更新一次。') and proposal(mix)['status'] == 'approved', [pg.sent[-1], now])

    pg.goto(f'{M}/knowledge-tree?entry={bid}'); pg.locator('.wm-kt-linked').wait_for(); calm(pg); pg.locator('.ant-drawer-content').get_by_role('button', name='更多操作').click(); pg.get_by_role('menuitem', name='撤回领域').click(); dialog(pg).wait_for(); calm(pg); said = dialog(pg).inner_text(); dialog(pg).get_by_role('button', name='取消').click(); until(pg, lambda: dialog(pg).count() == 0)
    check('要撤回这根新枝时：先说清枝上的几条跟着一起撤下', '枝上的 4 条词条跟着一起撤下，搜不到；要留的先挪到别的枝' in said and entry(bid)['home'] == '放量口径', said)

    # —— 读得慢、读不到、不同意 ——
    slow = latest('上线口径')['id']; held = []; one = re.compile(rf'/api/knowledge-tree/proposals/{slow}$'); pg.route(one, lambda r: held.append(r)); pg.goto(f'{M}/knowledge-tree')
    pg.get_by_test_id('kt-pending-proposals-btn').click(); pg.get_by_test_id('kt-proposal-modal').wait_for(); until(pg, lambda: held); calm(pg); wait = busy(pg); dialog(pg).get_by_role('button', name='关闭').click(); until(pg, lambda: dialog(pg).count() == 0)
    held[0].continue_(); pg.wait_for_timeout(500)
    check('对照还没读到时「同意」点不动；关了窗，晚到的内容不会又把它打开', wait and dialog(pg).count() == 0, [wait, dialog(pg).count()])
    pg.unroute(one); pg.route(one, lambda r: r.abort()); pg.get_by_test_id('kt-pending-proposals-btn').click(); pg.get_by_text('没读到和树上词条的逐字对照').wait_for(); calm(pg)
    check('没读到对照：写明，照旧能审', not busy(pg) and order(pg) == [str(win), str(stop)], order(pg)); pg.unroute(one)
    pg.get_by_test_id('kt-proposal-reject').click(); pick = dialog(pg).get_by_role('button', name='该挂在别的枝下'); pick.wait_for(); calm(pg); near = pick.evaluate(IN); pg.get_by_test_id('kt-proposal-reject-confirm').click(); until(pg, lambda: '点一个不同意的原因' in toasts(pg)); still = proposal(slow)['status']
    pick.click(); pg.get_by_test_id('kt-proposal-reject-confirm').click(); until(pg, lambda: dialog(pg).count() == 0); told = proposal(slow)
    check('不同意：没点原因先提醒，点一个现成的就退回，提的人看得到', near and still == 'pending' and told['status'] == 'rejected' and told['reject_reason'] == '该挂在别的枝下', [near, still, told])
    check('这一段没有脚本错误', pg.errors == [], pg.errors); pg.context.close()

    # —— 两档桌面视口 ——
    os.makedirs(SHOTS, exist_ok=True)
    long = propose('长一点的枝', [*items([[f'新词{n}', f'第{n}条的解释，写得长一点，看窗里放不放得下，按钮还在不在眼前。'] for n in '甲乙丙丁']), *items([['放量节奏', NEAR.replace('三天', '五天')], ['灰度放量', '另一回事：灰度时谁来看读数。']]), {'knowledge_id': win}, {'knowledge_id': stop}])
    rewrite(win, '点击之后 7 天内的转化算在它头上，浏览不算。')
    for w, h in [(1366, 768), (1093, 614)]:
        pg = page(w, h); form(pg); pg.get_by_test_id('kt-branch-moved').click(); options(pg).first.wait_for(); options(pg).filter(has_text='归因窗口').click(); options(pg).filter(has_text='停放条件').click(); dialog(pg).locator('.ant-modal-title').click(); until(pg, lambda: options(pg).count() == 0); calm(pg)
        key, body = dialog(pg).get_by_role('button', name='提交分叉'), dialog(pg).locator('.ant-modal-body'); top = key.evaluate(IN); pg.screenshot(path=os.path.join(SHOTS, f'proposal-form-{w}.png')); body.evaluate('(e) => { e.scrollTop = e.scrollHeight }'); pg.wait_for_timeout(150); low = key.evaluate(IN); found = looks(pg, '.ant-modal')
        check(f'{w}×{h}：提请的窗，滚到底「提交分叉」也一直在；每一样都点得中、看得清，不横着滚', top and low and found == [[], [], [], []], [top, low, found]); pg.context.close()
        pg = page(w, h, admin=True); pg.goto(f'{M}/attention?view=cards'); card = pg.get_by_test_id('decision-card').filter(has_text='长一点的枝'); card.wait_for(); calm(pg); found = looks(pg, '[data-testid=decision-kt-proposal]'); pg.screenshot(path=os.path.join(SHOTS, f'proposal-home-{w}.png'))
        check(f'{w}×{h}：首页那张卡也一样', found == [[], [], [], []], found)
        review(pg, long); key, body = agree(pg), dialog(pg).locator('.ant-modal-body'); top = key.evaluate(IN) and dialog(pg).evaluate(IN); box = first(pg, '放量节奏').locator('.wm-kt-amount'); near = box.all_inner_texts() == ['三天', '五天'] and all(x.evaluate(IN) for x in box.all()); pg.screenshot(path=os.path.join(SHOTS, f'proposal-review-{w}.png')); found = looks(pg, '.ant-modal')
        pg.get_by_test_id('kt-proposal-reject').click(); pick = dialog(pg).get_by_role('button', name='数字没核对'); pick.wait_for(); calm(pg); seen = pick.evaluate(IN) and key.evaluate(IN); again = looks(pg, '.ant-modal'); pg.screenshot(path=os.path.join(SHOTS, f'proposal-reject-{w}.png'))
        check(f'{w}×{h}：审核窗八条也放得下，「同意」一直看得见，数量差在哪不用滚就看得到；点「不同意」，现成的原因就在眼前；每一样都点得中、看得清，不横着滚', top and near and seen and found == again == [[], [], [], []], [top, near, seen, found, again]); pg.context.close()
    b.close()

try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nknowledge-tree-proposal-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
