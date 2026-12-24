"""#318 SOP 交付空间浏览器回归；由 scripts/sop-space-browser.mjs 起合成实例后调用，参数为配置 JSON 路径。
业务面（无读授权）：交付空间执行记录只给元数据（复用 #309 assert_metadata_history）、定义不带步骤正文、交付物与单次记录不出现私有值和附件名、
单次记录不请求附件接口、详情与单次记录刷新不丢；控制面（管理员口令）：填写值按文本显示（不解释 HTML）、未填步骤标「未填写」、附件可下载。
给智能体用：给谁从名册里选，不用手打、不另填口令；句柄不写在页面上；收回先确认。不是管理员的看到要谁来办，没有能点的。
作废：只有管理员有按钮，原因必填，作废后内容还在、写明谁和为什么；没作废成留在窗里、原因不丢；「等你拍板」里的执行点得进记录页。"""
import json, re, sys
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
sys.path.insert(0, str(Path(__file__).parent))
from sop_history_assertions import assert_metadata_history

cfg = json.load(open(sys.argv[1]))
M, C, SLUG, RID, PRIV = cfg['base'], cfg['control'], cfg['slug'], cfg['run'], cfg['private']
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def crumbs(pg):
    # 新外壳（#571）：顶栏「页面名 / 详情名 / …」，没有分组那一级
    t = pg.locator('.wm-top-crumb').first
    return [x.strip() for x in t.inner_text().replace('\n', '').split('/')] if t.count() else []
def no_private(text):
    return [v for v in PRIV if v in text]

with sync_playwright() as p:
    b = p.chromium.launch()
    # ── 业务面：无读授权 ──
    pg = b.new_page(viewport={'width': 1280, 'height': 800}); pg.set_default_timeout(10000)
    reqs = []; pg.on('request', lambda r: reqs.append(r.url))
    with pg.expect_response(lambda r: '/api/sop/runs?' in r.url and f'slug={SLUG}' in r.url) as resp:
        pg.goto(M + f'/sops/{SLUG}')
    history_rows = resp.value.json()
    pg.wait_for_selector('.wm-sop-runs .ant-table-row')
    check('交付空间顶栏 = SOP 交付空间 / SOP 名', crumbs(pg) == ['SOP 交付空间', '机柜验收'], crumbs(pg))
    btn = pg.locator('.wm-top-actions a.ant-btn-primary', has_text=re.compile(r'开始执行'))
    check('头部主操作「开始执行」指向 Runner', btn.count() == 1 and (btn.get_attribute('href') or '').endswith(f'/sop/{SLUG}/'))
    try:
        assert_metadata_history(pg.locator('.wm-sop-runs'), '合成·张工', 2, reqs, history_rows, tuple(PRIV))
        check('执行记录只给元数据（#309 断言：步骤数=2、无展开、无私有值、不请求单 run）', True)
    except AssertionError as e:
        check('执行记录只给元数据（#309 断言）', False, str(e))
    pg.goto(M + f'/sops/{SLUG}?tab=definition')
    pg.wait_for_selector('.ant-tabs-tabpane-active .ant-table-row')
    txt = pg.locator('.ant-tabs-tabpane-active').first.inner_text()
    check('刷新后仍停在「定义」标签（?tab=definition）', pg.locator('.ant-tabs-tab-active').first.inner_text().strip() == '定义')
    check('定义列出 3 个步骤且不含步骤正文 HTML', all(t in txt for t in ['机位确认', '扭矩复核', '通电自检']) and cfg['step_body'] not in pg.content(), txt[:200])
    pg.locator('.ant-tabs-tab', has_text='交付物').click()
    pg.wait_for_selector('.ant-tabs-tabpane-active .ant-table-row')
    txt = pg.locator('.ant-tabs-tabpane-active').first.inner_text()
    check('交付物：无读授权只显示「需要读授权」，不出现附件名', '需要读授权' in txt and not no_private(txt), txt[:200])
    reqs.clear()
    pg.locator('.ant-tabs-tab', has_text=re.compile('执行记录')).click()
    pg.locator('.wm-sop-runs .ant-table-row').first.click()
    pg.wait_for_url(M + f'/sops/{SLUG}/runs/{RID}')
    pg.wait_for_selector('.wm-run-private')
    body = pg.locator('body').inner_text()
    check('点行进入单次记录，顶栏带 SOP 名与记录号', crumbs(pg) == ['SOP 交付空间', '机柜验收', f'记录 #{RID}'], crumbs(pg))
    check('单次记录（无读授权）只显示元数据与提示，不出现任何私有值/附件名', not no_private(body) and '需要读授权' in body, no_private(body))
    check('单次记录（无读授权）不请求附件接口、不渲染步骤', not any(re.search(rf'/api/sop/runs/{RID}/files', u) for u in reqs) and pg.locator('.wm-run-body, .ant-steps').count() == 0)
    pg.reload(); pg.wait_for_selector('.wm-run-private')
    check('单次记录刷新不丢（可分享链接）', pg.evaluate('location.pathname') == f'/sops/{SLUG}/runs/{RID}' and f'记录 #{RID}' in pg.locator('.wm-top-crumb').inner_text())
    pg.goto(M + f'/sops/{SLUG}/runs/99999'); pg.wait_for_selector('.ant-result-404')
    check('不存在的记录 → 404 结果页', pg.locator('.ant-result-404').count() == 1)
    pg.goto(M + '/sops/no-such-sop'); pg.wait_for_selector('.ant-result-404')
    check('不存在的 SOP → 404 结果页', '没有这个 SOP' in pg.locator('body').inner_text())
    pg.goto(M + '/sops'); pg.wait_for_selector('.ant-table-row')
    check('列表页不再有执行记录抽屉', pg.locator('.ant-drawer').count() == 0)
    pg.locator('.ant-table-row', has_text='机柜验收').get_by_role('button', name=re.compile(r'记\s*录')).click()
    pg.wait_for_url(M + f'/sops/{SLUG}')
    check('列表「记录」按钮进入交付空间', True)
    def share(page, title):
        page.locator('.ant-table-row', has_text=title).get_by_role('button', name='更多操作').click()
        page.get_by_role('menuitem', name='给智能体用', exact=True).click()
        box = page.locator('.ant-drawer-content'); box.wait_for(); return box
    pg.goto(M + '/sops'); pg.wait_for_selector('.ant-table-row')
    check('SOP 列表：表格放得下，不用横着滚；一行里没有主色按钮', pg.evaluate("() => { const e = document.querySelector('.ant-table-content, .ant-table-body'); return e.scrollWidth <= e.clientWidth + 1; }") and pg.locator('.ant-table-tbody .ant-btn-primary').count() == 0)
    check('没有派下来等验收的：「待验收任务」整块不出', pg.get_by_test_id('sop-pending').count() == (1 if pg.evaluate("() => fetch('/api/sop/runs?dispatched=1').then(r => r.json()).then(l => l.length > 0)") else 0))
    box = share(pg, '机柜验收'); pg.get_by_test_id('sop-binding-err').wait_for()
    check('给智能体用·不是管理员：写明要管理员，没有能加、能收回的', '管理员' in box.inner_text() and pg.get_by_test_id('sop-binding-add').count() == 0 and pg.get_by_test_id('sop-binding-revoke-open').count() == 0, box.inner_text()[:200])
    V = cfg['cable']; VOID = f"/sops/{V['slug']}/runs/"
    pg.goto(M + VOID + str(V['stuck'])); pg.wait_for_selector('.wm-run-private')
    check('不是管理员：进行中的记录有「继续执行」，没有「作废」', pg.get_by_role('link', name=re.compile('继续执行')).count() == 1 and pg.get_by_test_id('sop-run-void').count() == 0)
    # ── 控制面：管理员口令（输入后只走前端路由，刷新会按 #292 M4 抹口令）──
    cp = b.new_page(viewport={'width': 1280, 'height': 800}, accept_downloads=True); cp.set_default_timeout(10000)
    cp.goto(C + '/sops'); cp.wait_for_selector('[data-testid=wm-side]')
    cp.locator('[data-testid=wm-me]').click()  # 新外壳：口令在用户卡弹出层里
    cp.locator('[data-testid=wm-me][aria-expanded=true]').wait_for()
    cp.locator('.wm-me-pop button', has_text='口令').click()
    cp.locator('.ant-popover input[type=password]').last.fill(cfg['token'])
    cp.locator('.ant-popover button', has_text='保').last.click()
    cp.wait_for_selector('[data-testid=nav-admin]', timeout=10000)  # 口令核对过、存好了，侧栏才出现「设置 / 管理」
    cp.evaluate(f"history.pushState({{}}, '', '/sops/{SLUG}/runs/{RID}'); dispatchEvent(new PopStateEvent('popstate'))")
    cp.wait_for_selector('.wm-run-body .ant-steps')
    body = cp.locator('.wm-run-body').inner_text()
    check('控制面持口令：显示步骤填写值', 'A-12' in body and 'PRIVATE-TORQUE-42' in body, body[:300])
    check('填写值按文本显示（<b> 不被解释成元素）', '<b>SECRET-POS</b>' in body and cp.locator('.wm-run-body b').count() == 0)
    check('未填写的步骤标「未填写」', '通电自检' in body and '未填写' in body)
    cp.wait_for_selector('.wm-run-body .ant-table-row')
    with cp.expect_download() as dl:
        cp.locator('.wm-run-body .ant-table-row', has_text='report-private.txt').get_by_role('button', name=re.compile('下载')).click()
    d = dl.value; path = Path(cfg['downloads']) / d.suggested_filename; d.save_as(path)
    check('附件带口令下载成功（内容一致）', d.suggested_filename == 'report-private.txt' and path.read_text() == 'synthetic deliverable')
    cp.evaluate(f"history.pushState({{}}, '', '/sops/{SLUG}?tab=deliverables'); dispatchEvent(new PopStateEvent('popstate'))")
    cp.wait_for_selector('.ant-tabs-tabpane-active .ant-table-row')
    check('控制面交付物列出附件', 'report-private.txt' in cp.locator('.ant-tabs-tabpane-active').first.inner_text())
    # ── 给智能体用（A2A 绑定）：名册是合成的，绑定走实例里真的接口 ──
    cp.route('**/api/a2a/teams', lambda r: r.fulfill(json={'teams': [{'team': 'dsh/canvas/合成对账队', 'name': '合成对账队', 'seats': [{'seat': 'dsh/0123void', 'name': '合成盘点员'}, {'seat': 'dsh/0456pair', 'name': '合成对账员'}]}]}))
    cp.evaluate("history.pushState({}, '', '/sops'); dispatchEvent(new PopStateEvent('popstate'))")
    cp.locator('.ant-table-row', has_text='线缆盘点').wait_for()
    box = share(cp, '线缆盘点'); rows = box.locator('.ant-table-row')
    rows.first.wait_for(); expect(rows.first).to_contain_text('合成盘点员')
    check('已经给的写着名字和能做到哪一步，不露句柄、不要再填口令', '能执行' in rows.first.inner_text() and '有效' in rows.first.inner_text() and 'dsh/' not in box.inner_text() and box.locator('input[type=password]').count() == 0, box.inner_text())
    add = cp.get_by_test_id('sop-binding-add')
    check('没选给谁：「给它用」点不了', add.is_disabled())
    cp.get_by_test_id('sop-binding-node').click(); cp.wait_for_timeout(400)
    names = [x.strip() for x in cp.locator('.ant-select-dropdown:visible .ant-select-item-option').all_inner_texts()]
    check('给谁从名册里选：团队、智能体两组；已经给过的不再列', names == ['合成对账队', '合成对账员（合成对账队）'], names)
    cp.locator('.ant-select-dropdown:visible .ant-select-item-option', has_text='合成对账员').click()
    add.click(); expect(rows).to_have_count(2)
    saved = [x for x in cp.request.get(M + f"/api/bindings?type=sop&slug={V['slug']}", headers={'x-admin-token': cfg['token']}).json() if x['agent_node'] == 'dsh/0456pair']
    check('选一个、点一下就给上了：缺省只能看，照「它能把这条流程叫起来」存', len(saved) == 1 and saved[0]['mode'] == 'read' and saved[0]['direction'] == 'admits' and not saved[0]['revoked_at'] and '只能看' in rows.filter(has_text='合成对账员').inner_text(), saved)
    rows.filter(has_text='合成对账员').get_by_test_id('sop-binding-revoke-open').click()
    ask = cp.get_by_role('dialog', name='不给合成对账员用了？'); ask.wait_for()
    ask.get_by_test_id('sop-binding-revoke-confirm').click(); ask.wait_for(state='hidden')
    expect(rows.filter(has_text='合成对账员')).to_contain_text('已收回')
    check('收回：先确认，写的是名字；收回以后标「已收回」，没有按钮了', rows.filter(has_text='合成对账员').locator('button').count() == 0 and rows.filter(has_text='合成盘点员').locator('button').count() == 1, rows.all_inner_texts())
    cp.locator('.ant-drawer-close').click(); box.wait_for(state='hidden')
    # ── 作废 ──
    def go(path): cp.evaluate('p => { history.pushState({}, "", p); dispatchEvent(new PopStateEvent("popstate")); }', path)
    go('/attention?view=cards')
    card = lambda text: cp.get_by_test_id('decision-card').filter(has_text=text)
    card(f"线缆盘点 #{V['sent']}").wait_for()
    sent, own = card(f"线缆盘点 #{V['sent']}"), card(f"run#{V['stuck']} ")
    href = lambda c: c.locator('a.wm-decision-more').get_attribute('href')
    check('「等你拍板」：别处派来的能当场验收，也能进记录页；人开的进记录页去办', sent.get_by_role('button', name='验收通过').count() == 1 and href(sent) == VOID + str(V['sent']) and href(own) == VOID + str(V['stuck']))
    go(VOID + str(V['stuck']))
    cp.get_by_test_id('sop-run-void').click()
    dialog, submit, why = cp.get_by_role('dialog'), cp.get_by_test_id('sop-run-void-submit'), cp.get_by_test_id('sop-run-void-reason')
    dialog.wait_for()
    check('作废要先写原因：没写、只有空白都点不了', f"作废执行记录 #{V['stuck']}？" in dialog.inner_text() and submit.is_disabled() and (why.fill('   ') or submit.is_disabled()))
    why.fill('重复开的，用另一条')
    submit.click(); dialog.wait_for(state='hidden')
    line = cp.get_by_test_id('sop-run-closure'); line.wait_for()
    check('作废之后：标「已作废」，写明谁、为什么，按钮都收起，填过的内容还在', '管理口令' in line.inner_text() and '重复开的，用另一条' in line.inner_text() and cp.locator('.ant-tag', has_text='已作废').count() == 1
          and cp.get_by_test_id('sop-run-void').count() == 0 and cp.get_by_role('link', name=re.compile('继续执行')).count() == 0 and '还剩 3 根' in cp.locator('.wm-run-body').inner_text(), line.inner_text())
    go(VOID + str(V['taken']))
    cp.get_by_test_id('sop-run-void').click(); why.fill('这句不能丢')
    cp.request.post(M + f"/api/sop/runs/{V['taken']}/finish", headers={'x-admin-token': cfg['token']})
    submit.click(); cp.get_by_test_id('sop-run-void-error').wait_for()
    check('弹窗开着时别人先完成了：写明没作废成，原因还在', '只能作废进行中的' in cp.get_by_test_id('sop-run-void-error').inner_text() and why.input_value() == '这句不能丢', cp.get_by_test_id('sop-run-void-error').inner_text())
    dialog.get_by_role('button', name=re.compile(r'取\s*消')).click(); dialog.wait_for(state='hidden')
    go(f"/sops/{V['slug']}")
    log = cp.locator('section[aria-label=作废记录]'); log.wait_for()
    check('SOP 页的动态里写着作废了哪一条，点编号回到那条记录', f"#{V['stuck']}" in log.inner_text() and '重复开的，用另一条' in log.inner_text() and log.locator('a').get_attribute('href') == VOID + str(V['stuck']), log.inner_text())
    b.close()
print(f'sop-space-browser: {ok} passed / {fail} failed'); sys.exit(1 if fail else 0)
