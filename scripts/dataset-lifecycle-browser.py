"""#1015 数据集退役与恢复页的浏览器回归；由 scripts/dataset-lifecycle-browser.mjs 起真实后端后调用，参数为配置 JSON 路径。业务接口不截。
  · 没授予的 beta：只看到要什么授予的说法，没有清单、没有按钮；
  · 编辑说明（#1287）：没定义权没有按钮；内容没变不发请求；超长本地拦；保存成功；别处先改过不覆盖；清空标待补；
  · alpha（管理层·全部）：看得到在用的和已退役的；被视图引用的 used_orders 退役预检列出视图和块，不出确认；
  · 退役 old_orders：没点理由时确认不可点，点一个就能点，全程不打字；成功后移到已退役，行数照旧；
  · 恢复预检拿到票之后视图被改（修订推进）：确认 409、说要重新预检、旧票不再出确认；重新预检后恢复成功，回到在用清单。
  · 占满的台：勾选后一次删多个（用着的勾不上；按钮写着删几个，点了就删；中途能停；刚有人改过的留着写明原因），删错了在「已删除」里找回。
  · 一次看一块：在用、最近写入、已退役、已删除、查回执，选的哪块在地址里，刷新和重读清单都不跳走；一页十个，跨页也能勾。
环境变量 DATASET_SHOTS 指一个目录时（经配置传入），存 1440 宽的截图。"""
import json, os, re, sys
from playwright.sync_api import sync_playwright, expect

cfg = json.load(open(sys.argv[1]))
B, BENCH = cfg['base'], cfg['bench']
URL = f"{B}/bench-datasets/{BENCH}"
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def without_can(name):
    """拦截回调：取真实应答，把 can 里的一项改成 False 再交给页面。

    测试随后会撤掉这个拦截（pg.unroute）。Playwright 撤拦截时不等在途回调：那时还在等真实应答的请求会被放行，
    回调再交应答就报「Route is already handled!」，而且这个错要到下一次调用 Playwright 时才冒出来，会把无关的断言带挂
    （#1599：12-18 在 #1598、12-19 在 #1603 各遇到一次）。那一次请求已经不归这个拦截管，页面拿到的就是真实应答，
    正是撤掉拦截以后要的，所以只放过这一种错，别的照抛。"""
    def handler(route):
        try:
            response = route.fetch()
            body = response.json()
            body['can'][name] = False
            route.fulfill(response=response, json=body)
        except Exception as e:  # noqa: BLE001
            if 'already handled' not in str(e):
                raise
    return handler

MOUSE = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()  # 量鼠标真点得中的范围，返回小于 32 见方的
def tight(pg, root='[role=dialog]'):
    pg.wait_for_timeout(400)  # 对话框展开的动画放完再量，展开时是缩着的
    return pg.evaluate(MOUSE, root)
look = lambda pg, key: pg.get_by_test_id('datasets-part-' + key)  # 一次看一块：换到哪一块的按钮
parts = lambda pg: [t.strip() for t in pg.get_by_test_id('datasets-part').locator('button').all_inner_texts()]
def per(pg, n):  # 一页看几个
    pg.locator('.ant-pagination-options-size-changer').click(); pg.wait_for_timeout(400)
    pg.locator('.ant-select-item-option', has_text=f'{n} 条/页').click(); pg.wait_for_timeout(300)
def shot(pg, name):
    if cfg.get('shots'):
        os.makedirs(cfg['shots'], exist_ok=True)
        pg.wait_for_timeout(400)  # 对话框、确认小窗展开完再拍
        pg.screenshot(path=os.path.join(cfg['shots'], name + '.png'), full_page=True, animations='disabled')

with sync_playwright() as p:
    b = p.chromium.launch()
    def page_as(session):
        ctx = b.new_context(viewport={'width': 1440, 'height': 900})
        ctx.add_cookies([{'name': 'session_id', 'value': session, 'url': B}])
        return ctx, ctx.new_page()

    print('一、没授予的人')
    ctx, pg = page_as(cfg['session_beta'])
    bench_url = f"{B}/use/{cfg['card_id']}"
    pg.goto(bench_url)
    expect(pg.get_by_test_id('bench-page-name')).to_be_visible()
    if pg.get_by_test_id('bar-manage').count(): pg.get_by_test_id('bar-manage').click(); pg.wait_for_timeout(400)
    check('部门范围可以看视图台，但看不到数据集管理入口', pg.get_by_test_id('bench-page-datasets').count() == 0)
    pg.goto(URL)
    err = pg.get_by_test_id('datasets-retired-error')
    expect(err).to_be_visible()
    check('部门成员可看在用清单，退役、恢复及操作回执仍需专用授予', '专用授予' in err.inner_text()
          and pg.get_by_test_id('datasets-active').is_visible() and pg.get_by_test_id('dataset-retire').count() == 0
          and parts(pg) == ['在用 2', '最近写入'], [err.inner_text(), parts(pg)])
    ctx.close()

    print('一（续）、能进这页但没有定义权的人')
    ctx, pg = page_as(cfg['session_no_define'])
    pg.goto(URL)
    expect(pg.get_by_test_id('datasets-active').get_by_test_id('dataset-retire')).to_have_count(2)
    check('没有定义权：看得到清单，没有「编辑说明」', pg.get_by_test_id('dataset-describe').count() == 0 and '编辑说明' not in pg.inner_text('body'))
    ctx.close()

    print('二、管理层看清单、被引用的阻断')
    ctx, pg = page_as(cfg['session_alpha'])
    pg.goto(bench_url)
    pg.get_by_test_id('bar-manage').click(); link = pg.get_by_role('link', name='数据集管理')
    expect(link).to_have_attribute('href', f'/bench-datasets/{BENCH}')
    link.click()
    expect(pg).to_have_url(URL)
    check('全局管理层从正常视图台入口到达同一台数据集管理页', True)
    active = pg.get_by_test_id('datasets-active'); retired = pg.get_by_test_id('datasets-retired')
    expect(active.get_by_test_id('dataset-retire')).to_have_count(2)
    desc = active.locator('[data-testid=dataset-desc][data-name=used_orders]')
    users = lambda name: active.locator(f'[data-testid=dataset-users][data-name={name}]')
    check('谁在用：视图引用的写几个视图；没人用的写「没看到有人用」，再写以前也没进过视图', users('used_orders').inner_text() == '1 个视图' and users('old_orders').inner_text() == '没看到有人用\n没进过视图', [users('used_orders').inner_text(), users('old_orders').inner_text()])
    row = active.locator('tr.ant-table-row', has=pg.locator('[data-name=old_orders]')).first.inner_text()
    check('行数和最近改动：看得到几行、谁最后改的', '\t2\t' in row and 'user:alpha' in row, row)
    slots = pg.get_by_test_id('datasets-slots')
    check('没占满：只报占了几个，不提醒', slots.inner_text() == '占了 2 个位置，最多 50 个' and 'ant-alert' not in (slots.get_attribute('class') or ''), slots.inner_text())
    check('说明列：写了说明的只显示第一行', desc.inner_text() == '用途：合成对账…', desc.inner_text())
    check('说明列：没写说明的标「待补说明」', active.locator('[data-testid=dataset-desc-missing][data-name=old_orders]').inner_text() == '待补说明'
          and active.get_by_test_id('dataset-desc-missing').count() == 1)
    desc.hover()
    tip = pg.locator('.wm-ds-desc-full')
    expect(tip).to_be_visible()
    check('说明列：悬停看到全文', '维护方：合成组' in tip.inner_text(), tip.inner_text())
    pg.mouse.move(0, 0)
    expect(tip).to_be_hidden()
    check('一次看一块：先看在用的，别的写着各有几个；没删过的不出「已删除」', parts(pg) == ['在用 2', '最近写入', '已退役 0', '查回执'] and look(pg, 'active').get_attribute('aria-pressed') == 'true' and retired.count() == 0, parts(pg))
    look(pg, 'retired').click(); expect(retired).to_be_visible()
    check('点「已退役」：换成那一块，在用的收起来；地址里记着', '没有已退役的数据集' in retired.inner_text() and active.count() == 0 and pg.url == URL + '?v=retired', pg.url)
    look(pg, 'active').click(); expect(active).to_be_visible(); check('点回「在用」：地址回到原样', pg.url == URL, pg.url)
    shot(pg, 'list-1440')
    # #1287 走查：1024 宽时没定宽的那一列（在用的是「说明」，已退役的是「为什么退役」）不被挤成 0 宽、逐字竖排；表格改为横向滚动
    pg.set_viewport_size({'width': 1024, 'height': 768})
    widths = lambda box, col: pg.evaluate("""([id, col]) => {
      const t = document.querySelector('[data-testid=' + id + ']');
      const th = [...t.querySelectorAll('thead th')].find((x) => x.innerText.trim() === col);
      const row = t.querySelector('tbody tr.ant-table-row');
      return [Math.round(th.getBoundingClientRect().width), row ? Math.round(row.getBoundingClientRect().height) : 0]; }""", [box, col])
    wide = widths('datasets-active', '说明')
    check('1024 宽：在用表没定宽的那一列至少 170 宽，行高不被竖排撑高', wide[0] >= 170 and 0 < wide[1] <= 80, wide)
    shot(pg, 'list-1024')
    pg.set_viewport_size({'width': 1440, 'height': 900})
    print('二（续）、编辑说明（#1287）')
    puts = []
    pg.on('request', lambda r: puts.append(r.url) if r.method == 'PUT' and r.url.endswith('/description') else None)
    def edit(name):
        active.locator(f'[data-testid=dataset-describe][data-name={name}]').click()
        d = pg.get_by_role('dialog')
        expect(d.get_by_test_id('describe-text')).to_be_visible()
        return d
    def closed():
        expect(pg.get_by_role('dialog')).to_have_count(0)
    restore = active.locator('[data-testid=dataset-restore-snapshot][data-name=used_orders]')
    restore.click()
    expect(pg.get_by_test_id('restore-dialog').get_by_role('dialog')).to_be_visible()
    readonly_restore = without_can('snapshotRestore')

    pg.route('**/retired-datasets', readonly_restore)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(restore).to_have_count(0)
    closed()
    check('同页撤权关闭退回快照', pg.url == URL)
    pg.unroute('**/retired-datasets', readonly_restore)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(restore).to_be_visible()
    restore.click()
    expect(pg.get_by_test_id('restore-dialog').get_by_role('dialog')).to_be_visible()
    pg.get_by_role('dialog').get_by_role('button', name='取消').click()
    closed()
    drop = active.locator('[data-testid=dataset-drop][data-name=used_orders]')
    drop.click()
    expect(pg.get_by_test_id('drop-blockers')).to_be_visible()

    readonly_drop = without_can('drop')

    pg.route('**/retired-datasets', readonly_drop)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(drop).to_have_count(0)
    closed()
    check('同页撤掉删除权关闭删除对话框', pg.url == URL)
    pg.unroute('**/retired-datasets', readonly_drop)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(drop).to_be_visible()
    dlg = edit('used_orders')
    permission_url = '**/retired-datasets'
    readonly = without_can('describe')

    pg.route(permission_url, readonly)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(active.get_by_test_id('dataset-describe')).to_have_count(0)
    closed()
    check('同页撤权关闭编辑说明且不提交', pg.url == URL and puts == [], puts)
    pg.unroute(permission_url, readonly)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(active.get_by_test_id('dataset-describe').first).to_be_visible()
    closed()
    dlg = edit('used_orders')
    area = dlg.get_by_test_id('describe-text')
    check('弹窗：标题带数据集名称，原说明填好，四条提示和复制来源的提醒', '数据集「在用订单」的说明' in dlg.inner_text()
          and area.input_value() == '用途：合成对账\n维护方：合成组' and dlg.get_by_test_id('describe-hint').count() == 4 and '一次性快照还是跟随更新' in dlg.inner_text(), dlg.inner_text()[:300])
    dlg.get_by_test_id('describe-save').click()
    closed()
    check('内容没变就保存：弹窗关掉，不发请求', puts == [], puts)
    dlg = edit('old_orders')
    area = dlg.get_by_test_id('describe-text')
    dlg.get_by_test_id('describe-hint').nth(0).click()
    expect(area).to_have_value('用途：')
    expect(area).to_be_focused()
    pg.keyboard.type('合成归档')
    dlg.get_by_test_id('describe-hint').nth(3).click()
    expect(area).to_have_value('用途：合成归档\n维护方：')
    check('点提示：插在光标处，另起一行，焦点留在输入框', True)
    area.fill('长' * 1001)
    check('超过 1000 字：本地拦下，保存不可点，不发请求', dlg.get_by_test_id('describe-save').is_disabled() and '最多 1000' in dlg.get_by_test_id('describe-problem').inner_text() and puts == [], puts)
    area.fill('用途：合成归档\n维护方：合成组')
    shot(pg, 'describe-1440')
    dlg.get_by_test_id('describe-save').click()
    closed()
    expect(pg.get_by_text('说明已保存')).to_be_visible()
    saved = active.locator('[data-testid=dataset-desc][data-name=old_orders]')
    expect(saved).to_have_text('用途：合成归档…')
    check('保存成功：提示「说明已保存」，这一行跟着变，只发了一次请求', len(puts) == 1, puts)
    dlg = edit('old_orders')
    area = dlg.get_by_test_id('describe-text')
    area.fill('用途：我这边写的')
    other = pg.evaluate("""async () => {
      const list = await (await fetch('/api/bench-views/%s/datasets', { credentials: 'same-origin' })).json();
      const d = list.datasets.find((x) => x.name === 'old_orders');
      const r = await fetch('/api/bench-views/%s/datasets/old_orders/description', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base: d.version, description: '用途：别人先改的' }) });
      return r.status; }""" % (BENCH, BENCH))
    dlg.get_by_test_id('describe-save').click()
    expect(dlg.get_by_test_id('describe-error')).to_be_visible()
    check('别处先改过：说定义变了请刷新，只给刷新不给保存，自己写的字还在', other == 200 and '数据集定义已经变了，请刷新后再改' in dlg.get_by_test_id('describe-error').inner_text()
          and dlg.get_by_test_id('describe-refresh').count() == 1 and dlg.get_by_test_id('describe-save').count() == 0 and area.input_value() == '用途：我这边写的', [other, dlg.inner_text()[:300]])
    area.fill('用途：我这边又改了几个字')
    check('版本已经对不上：接着打字也不会把保存按钮放回来', dlg.get_by_test_id('describe-refresh').count() == 1 and dlg.get_by_test_id('describe-save').count() == 0)
    shot(pg, 'describe-stale-1440')
    dlg.get_by_test_id('describe-refresh').click()
    closed()
    expect(saved).to_have_text('用途：别人先改的')
    check('刷新后看到别人改的内容，没有被覆盖', True)
    dlg = edit('old_orders')
    dlg.get_by_test_id('describe-text').fill('')
    check('清空：提示会显示为待补说明', '待补说明' in dlg.get_by_test_id('describe-clearing').inner_text())
    dlg.get_by_test_id('describe-save').click()
    closed()
    expect(active.locator('[data-testid=dataset-desc-missing][data-name=old_orders]')).to_be_visible()
    check('清空保存后这一行标「待补说明」', True)
    check('编辑说明期间页面不横向溢出', pg.evaluate('() => document.documentElement.scrollWidth <= window.innerWidth'))

    retire = active.locator('[data-testid=dataset-retire][data-name=used_orders]')
    retire.click()
    expect(pg.get_by_test_id('lifecycle-dialog').get_by_role('dialog')).to_be_visible()

    def readonly_retire(route):
        route.fulfill(status=403, json={'error': 'forbidden'})

    pg.route('**/retired-datasets', readonly_retire)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(retire).to_have_count(0)
    closed()
    check('同页撤掉退役与恢复页访问权限：对话框关闭', pg.url == URL)
    pg.unroute('**/retired-datasets', readonly_retire)
    pg.evaluate("window.dispatchEvent(new Event('wm:admin-token-changed'))")
    expect(retire).to_be_visible()

    active.locator('[data-testid=dataset-retire][data-name=used_orders]').click()
    dlg = pg.get_by_role('dialog')
    expect(dlg.get_by_test_id('lifecycle-blockers')).to_be_visible()
    said = dlg.inner_text()
    check('退役的对话框说清：位置还占着、随时能恢复，想腾位置直接删、删了也找得回来', all(x in said for x in ('位置也还占着', '随时可以恢复', '想腾出位置，直接用「删除…」', '找得回来')), said[:300])
    items = dlg.get_by_test_id('lifecycle-blocker').all_inner_texts()
    check('被视图引用：列出视图「v」第 1 个块，写下一步；不出确认，只有重新预检', len(items) == 1 and '视图「v」第 1 个块' in items[0]
          and dlg.get_by_test_id('lifecycle-confirm').count() == 0 and dlg.get_by_test_id('lifecycle-recheck').count() == 1, items)
    shot(pg, 'blocked-1440')
    dlg.get_by_role('button', name='取消').click()
    expect(pg.get_by_role('dialog')).to_have_count(0)

    print('三、退役：点一个理由')
    active.locator('[data-testid=dataset-retire][data-name=old_orders]').click()
    dlg = pg.get_by_role('dialog')
    confirm = dlg.get_by_test_id('lifecycle-confirm')
    expect(confirm).to_be_visible()
    check('预检通过：行数 2、凭据剩余时间可见', dlg.get_by_test_id('lifecycle-rows').inner_text() == '2' and '后失效' in dlg.get_by_test_id('lifecycle-ticket-left').inner_text())
    pick = lambda text: dlg.get_by_role('button', name=text, exact=True)
    check('没点理由：确认不可点；不用再抄一遍名字', confirm.is_disabled() and dlg.locator('input[type=text]').count() == 0)
    tiny = tight(pg); check('对话框里每样都点得到（不小于 32 见方）', tiny == [], tiny)
    left = pick('换成新的那份了').bounding_box()['x']; pick('没人用了').click(); expect(confirm).to_be_enabled()
    check('点一个理由就能确认；选上的多一个勾，旁边的不挪窝', pick('没人用了').get_attribute('aria-pressed') == 'true' and pick('没人用了').locator('.anticon').count() == 1 and pick('换成新的那份了').bounding_box()['x'] == left)
    pick('没人用了').click(); expect(confirm).to_be_disabled()
    check('再点一下去掉：又不能确认了', pick('没人用了').get_attribute('aria-pressed') == 'false')
    pick('没人用了').click(); pick('测试用的').click(); dlg.get_by_test_id('lifecycle-reason').fill('  合成：旧表 '); expect(confirm).to_be_enabled()
    shot(pg, 'confirm-1440')
    confirm.click()
    expect(pg.get_by_role('dialog')).to_have_count(0)
    expect(look(pg, 'retired')).to_have_text('已退役 1'); expect(active.get_by_test_id('dataset-retire')).to_have_count(1)
    check('退役成功：在用只剩 used_orders，「已退役」多了一个', active.locator('[data-name=old_orders]').count() == 0 and parts(pg)[0] == '在用 1', parts(pg))
    look(pg, 'retired').click(); expect(retired.get_by_test_id('dataset-restore')).to_have_count(1)
    check('退掉的在「已退役」里，行数照旧', '2' in retired.locator('tr', has_text='old_orders').inner_text())
    pg.reload(); expect(retired.get_by_test_id('dataset-restore')).to_have_count(1); check('刷新：还停在「已退役」', look(pg, 'retired').get_attribute('aria-pressed') == 'true')
    when = retired.locator('[data-testid=retired-when][data-name=old_orders]').inner_text()
    check('已退役清单写明为什么退、什么时候退、谁退的', retired.locator('[data-testid=retired-reason][data-name=old_orders]').inner_text() == '没人用了；测试用的；合成：旧表'
          and pg.evaluate('() => new Date().toLocaleDateString()') in when and 'user:alpha' in when, when)
    retired.locator('[data-testid=retired-when][data-name=old_orders] span').first.hover()
    exact = pg.locator('.ant-tooltip:visible').last; exact.wait_for()
    check('退役那一天悬停看得到准确时刻', pg.evaluate("(t) => Math.abs(Date.now() - Date.parse(t)) < 120000 && /:\\d\\d/.test(t)", exact.inner_text()), exact.inner_text())
    pg.mouse.move(0, 0); exact.wait_for(state='hidden')
    pg.set_viewport_size({'width': 1024, 'height': 768})
    low = pg.evaluate("() => Math.round(document.querySelector('[data-testid=datasets-retired] tbody tr.ant-table-row').getBoundingClientRect().height)")
    wide = widths('datasets-retired', '为什么退役')
    check('1024 宽：已退役那一行不被竖排撑高，「为什么退役」至少 170 宽', 0 < low <= 80 and wide[0] >= 170, [low, wide])
    shot(pg, 'retired-1024'); pg.set_viewport_size({'width': 1093, 'height': 614})
    edge = pg.evaluate("() => { const t = document.querySelector('[data-testid=datasets-retired]'); return [t.querySelector('.ant-table-content').getBoundingClientRect().right, t.querySelector('[data-testid=dataset-restore]').getBoundingClientRect().right].map(Math.round) }")
    check('125% 缩放（1093 宽）：「恢复」整个在框里，不用横着拖', edge[1] <= edge[0], edge)
    shot(pg, 'retired-1093'); pg.set_viewport_size({'width': 1440, 'height': 900}); shot(pg, 'retired-1440')

    print('三（续）、按操作号只读查询刚提交的退役回执与未命中提示')
    expect(pg.get_by_test_id('datasets-last-op')).to_be_visible()
    op_id_text = pg.get_by_test_id('last-op-id').inner_text().strip()
    pg.get_by_test_id('last-op-lookup').click()
    rec_box = pg.get_by_test_id('receipt-result')
    expect(rec_box).to_be_visible()
    check('点提醒里的「查询回执」：直接换到「查回执」那一块', look(pg, 'receipt').get_attribute('aria-pressed') == 'true' and retired.count() == 0)
    rec_txt = rec_box.inner_text()
    check('按操作号查到历史退役回执（含数据集、提交时状态、当前代次、理由）',
          op_id_text.startswith('op-') and op_id_text in rec_txt and 'old_orders' in rec_txt and '已退役（提交时点）' in rec_txt and '当前代次' in rec_txt and '没人用了；测试用的；合成：旧表' in rec_txt,
          rec_txt[:240])
    pg.get_by_test_id('receipt-op-id').fill('op-0000000000000000')
    pg.get_by_test_id('receipt-lookup').click()
    rec_err = pg.get_by_test_id('receipt-error')
    expect(rec_err).to_be_visible()
    check('查不存在的操作号：显示 404 未命中提示', '没有这条操作回执' in rec_err.inner_text(), rec_err.inner_text())

    print('四、恢复：预检后视图变了要重新预检')
    look(pg, 'retired').click()
    retired.locator('[data-testid=dataset-restore][data-name=old_orders]').click()
    dlg = pg.get_by_role('dialog')
    confirm = dlg.get_by_test_id('lifecycle-confirm')
    expect(confirm).to_be_visible()
    # 在别处改视图（推进视图修订），旧凭据就对不上了
    bumped = pg.evaluate("""async () => {
      const cur = await (await fetch('/api/bench-views/%s/view', { credentials: 'same-origin' })).json();
      const r = await fetch('/api/bench-views/%s/view', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base: cur.view.version, note: '合成：别处改了视图', doc: { ...cur.view.content, title: '台（改过）' } }) });
      return r.status; }""" % (BENCH, BENCH))
    pick('退役错了').click()
    confirm.click()
    expect(dlg.get_by_test_id('lifecycle-error')).to_be_visible()
    check('预检之后视图被改：确认 409，照服务端说要重新预检；旧凭据不再出确认', bumped == 200 and '重新预检' in dlg.get_by_test_id('lifecycle-error').inner_text()
          and dlg.get_by_test_id('lifecycle-confirm').count() == 0 and dlg.get_by_test_id('lifecycle-recheck').count() == 1, [bumped, dlg.inner_text()[:300]])
    dlg.get_by_test_id('lifecycle-recheck').click()
    confirm = dlg.get_by_test_id('lifecycle-confirm')
    expect(confirm).to_be_visible()
    pick('退役错了').click()
    confirm.click()
    expect(pg.get_by_role('dialog')).to_have_count(0)
    expect(look(pg, 'active')).to_have_text('在用 2')
    check('重新预检后恢复成功：已退役空了，看的还是这一块，不自己跳走', retired.get_by_test_id('dataset-restore').count() == 0 and '没有已退役的数据集' in retired.inner_text() and look(pg, 'retired').get_attribute('aria-pressed') == 'true', parts(pg))
    look(pg, 'active').click(); expect(active.get_by_test_id('dataset-retire')).to_have_count(2)
    shot(pg, 'restored-1440')
    check('1440 宽：页面不横向溢出', pg.evaluate('() => document.documentElement.scrollWidth <= window.innerWidth'))
    ctx.close()

    print('五、占满的台：看得出满了、哪些能删，删一张就建得了新的')
    ctx, pg = page_as(cfg['session_alpha'])
    pg.set_viewport_size({'width': 1366, 'height': 768})
    pg.goto(f"{B}/bench-datasets/{cfg['full']}")
    slots = pg.get_by_test_id('datasets-slots'); expect(slots).to_be_visible()
    check('占满了：提醒写明在用几个、退役几个、建不了新的、怎么腾', 'ant-alert-warning' in (slots.get_attribute('class') or '')
          and all(x in slots.inner_text() for x in ('50 个位置占满了（在用 49、已退役 1）', '建不了新的数据集', '删掉不用的才腾得出来', '要先恢复再删')), slots.inner_text())
    active = pg.get_by_test_id('datasets-active'); rows = active.locator('tr.ant-table-row')
    check('1366 宽：操作按钮一眼看得到，不用横着找', active.locator('.ant-table-content').evaluate('(e) => e.scrollWidth <= e.clientWidth')
          and active.get_by_test_id('dataset-drop').first.evaluate('(e) => e.getBoundingClientRect().right <= innerWidth'))
    pager = active.locator('.ant-pagination')
    check('一页十个，写着一共几个、一页能看几个', rows.count() == 10 and '共 49 条' in pager.inner_text() and pager.locator('.ant-pagination-options-size-changer').count() == 1, [rows.count(), pager.inner_text()])
    per(pg, 50); n_all = rows.count(); pg.get_by_test_id('datasets-idle-only').click()
    names = [x.get_attribute('data-name') for x in active.get_by_test_id('dataset-users').all()]
    note = pg.get_by_test_id('datasets-idle-note').inner_text()
    check('只看没人用的：视图、别的数据集用着的、最近被直接查过的都不在里面', n_all == 49 and len(names) == 45 and not {'t_1', 't_2', 't_3', 't_5'} & set(names)
          and '（45）' in pg.get_by_test_id('datasets-idle-only').locator('xpath=ancestor::label').inner_text(), [n_all, len(names)])
    check('只看没人用的：凭什么说没人用写在旁边，刚开始记就说不作准，并提醒先问一声', '7 天里也没被直接查过' in note and '才开始记，记满 7 天之前不作准' in note and '先问一声最近改它的人' in note, note)
    was = active.locator('[data-testid=dataset-users][data-name=t_6]'); day = pg.evaluate('() => new Date().toLocaleDateString()')
    was.hover(); tip = pg.get_by_role('tooltip'); expect(tip).to_be_visible()
    check('没人用的：以前视图用过的写用到哪天，悬停看是哪个视图、从哪一版起不用了', was.inner_text() == f'没看到有人用\n用到 {day}'
          and re.fullmatch(r'视图「周会」用过它，今天 \d\d:\d\d 存的第 2 版起不用了', tip.inner_text()) is not None, [was.inner_text(), tip.inner_text()])
    pg.mouse.move(0, 0); expect(tip).to_have_count(0)
    active.locator('thead th', has_text='行数').click()
    first = active.get_by_test_id('dataset-users').first.get_attribute('data-name')
    check('点「行数」：空的排在前面', first == 't_4', first)
    shot(pg, 'full-1366')
    active.locator('[data-testid=dataset-drop][data-name=t_4]').click()
    dlg = pg.get_by_role('dialog'); expect(dlg).to_be_visible()
    said = dlg.get_by_test_id('dataset-reads-note')
    check('删没被查过的：只平平说一句，以前进没进过视图也说，不拦也不吓人', '没有哪个视图用过它。' in said.inner_text() and '起没被直接查过' in said.inner_text() and 'ant-alert' not in (said.get_attribute('class') or ''), said.inner_text())
    tiny = tight(pg); go4 = dlg.get_by_test_id('drop-confirm'); expect(go4).to_be_enabled()
    check('删除：按钮上写着删的是哪一个，点它就是确认，不用抄名字、不用先打勾；每样都点得到', go4.inner_text() == '删除「第 4 张」' and tiny == [] and dlg.locator('input').count() == 0, [go4.inner_text(), tiny])
    go4.click()
    expect(pg.get_by_role('dialog')).to_have_count(0)
    check('删掉一张空的：马上腾出一个位置，提醒没了', slots.inner_text() == '占了 49 个位置（在用 48、已退役 1），最多 50 个' and '（44）' in pg.get_by_test_id('datasets-idle-only').locator('xpath=ancestor::label').inner_text(), slots.inner_text())
    pg.get_by_test_id('datasets-idle-only').click()
    used = active.locator('[data-testid=dataset-users][data-name=t_5]')
    check('最近被直接查过：那一行写明什么时候', used.inner_text().startswith('今天 ') and used.inner_text().endswith(' 被直接查过'), used.inner_text())
    used.hover(); tip = pg.locator('.wm-ds-desc-full').last; expect(tip).to_be_visible()
    check('悬停看到是谁、几次', tip.inner_text().startswith('AI 会话「synthetic-reader」查过 1 次，最近一次是今天 '), tip.inner_text())
    pg.mouse.move(0, 0)
    for button, verb in (('dataset-drop', '删除'), ('dataset-retire', '退役')):
        active.locator(f'[data-testid={button}][data-name=t_5]').click(); dlg = pg.get_by_role('dialog'); said = dlg.get_by_test_id('dataset-reads-note'); expect(said).to_be_visible()
        check(f'{verb}还有人在查的：先说是谁，不拦', f'{verb}以后就查不到了，先问一声' in said.inner_text() and 'AI 会话「synthetic-reader」' in said.inner_text() and (dlg.get_by_test_id('drop-confirm').inner_text() == '删除「第 5 张」和里面的 1 行' if verb == '删除' else dlg.get_by_role('button', name=f'确认{verb}').count() == 1), said.inner_text())
        if verb == '删除':
            left = dlg.get_by_test_id('drop-ticket-left').inner_text()
            check('确认票还剩多久：写成人话，没有多出来的符号', left.startswith('确认票 ') and '$' not in left and left.endswith('后失效，只能用一次'), left)
        shot(pg, f'reads-{button}')
        dlg.get_by_role('button', name='取 消').or_(dlg.get_by_role('button', name='取消')).first.click(); expect(pg.get_by_role('dialog')).to_have_count(0)
    # 开着窗口放久了：确认票过期，删除按钮换成「重新预检」，点了再拿一张票
    asked = []
    def nearly_out(route):
        got = route.fetch(); body = got.json(); asked.append(body['ticket'])
        if len(asked) == 1: body['expires_at'] = pg.evaluate('Date.now()') + 1500
        route.fulfill(response=got, json=body)
    pg.route('**/datasets/t_5/drop/precheck', nearly_out)
    active.locator('[data-testid=dataset-drop][data-name=t_5]').click(); dlg = pg.get_by_role('dialog'); go5 = dlg.get_by_test_id('drop-confirm'); again = dlg.get_by_test_id('drop-recheck')
    expect(go5).to_be_visible(); expect(again).to_be_visible(timeout=8000); gone = go5.count(); again.click(); expect(go5).to_be_visible()
    check('确认票过期：删除按钮收走，换成「重新预检」；点它再拿一张票，按钮回来', gone == 0 and again.count() == 0 and len(set(asked)) == 2, [gone, again.count(), len(asked)])
    dlg.get_by_role('button', name=re.compile('^取\\s*消$')).click(); expect(pg.get_by_role('dialog')).to_have_count(0)
    active.locator('[data-testid=dataset-drop][data-name=t_2]').click(); dlg = pg.get_by_role('dialog'); why = dlg.get_by_test_id('drop-blockers'); expect(why).to_be_visible()
    check('别的数据集指着的：打开就说是哪一个指着它，不让人填完才被拒', '数据集 t_3 有一列指着它' in why.inner_text() and dlg.get_by_test_id('drop-confirm').count() == 0, why.inner_text())
    ctx.close()

    print('六、一次删多个，删错了找回')
    ctx, pg = page_as(cfg['session_alpha'])
    pg.set_viewport_size({'width': 1366, 'height': 768})
    pg.goto(f"{B}/bench-datasets/{cfg['full']}")
    active = pg.get_by_test_id('datasets-active'); slots = pg.get_by_test_id('datasets-slots'); expect(slots).to_be_visible()
    box = lambda name: active.locator(f'input[type=checkbox][name={name}]')
    go = pg.get_by_test_id('datasets-clear'); dlg = pg.get_by_role('dialog'); every = active.locator('thead input[type=checkbox]')
    def small():  # 390 宽时对话框里那张表的几列，在屏外的标出来
        pg.set_viewport_size({'width': 390, 'height': 844}); pg.wait_for_timeout(200)
        cols = dlg.evaluate("(e) => { const w = e.querySelector('.ant-table-container').getBoundingClientRect().right + 1; return [...e.querySelectorAll('thead th')].filter((t) => t.innerText.trim()).map((t) => t.innerText.trim() + (t.getBoundingClientRect().right <= w ? '' : '（在屏外）')) }")
        pg.set_viewport_size({'width': 1366, 'height': 768}); pg.wait_for_timeout(200); return cols
    states = lambda: {x.get_attribute('data-name'): (x.get_attribute('data-state'), x.inner_text()) for x in dlg.get_by_test_id('clear-step').all()}
    who = active.locator('.wm-ds-when > :last-child'); who.evaluate_all("(all) => all.forEach((e) => { e.textContent = 'mcp:名字很长的一个会话，格子里放不下' })"); tiny = pg.evaluate(MOUSE, '[data-testid=datasets-active]')
    check('写入人的名字长得放不下时，「最近改动」照样整格点得中', tiny == [] and who.first.evaluate('(e) => e.scrollWidth > e.clientWidth'), [tiny, who.first.evaluate('(e) => [e.scrollWidth, e.clientWidth]')])
    pick_all = pg.get_by_test_id('datasets-all'); pg.get_by_test_id('datasets-idle-only').click(); every.click(); one_page = go.inner_text()
    active.locator('.ant-pagination li[title="2"]').click(); active.locator('tr.ant-table-row input[type=checkbox]').first.check(); two = go.inner_text(); pick_all.click()
    check('一页十个：表头的勾只管这一页，翻一页接着勾不会丢；「全勾上」一下勾全', [one_page, two, go.inner_text(), pick_all.inner_text()] == ['删除选中的 10 个…', '删除选中的 11 个…', '删除选中的 44 个…', '都不勾'], [one_page, two, go.inner_text(), pick_all.inner_text()])
    pick_all.click(); expect(go).to_have_count(0); check('再点一下：都不勾了', pick_all.inner_text() == '全勾上（44）', pick_all.inner_text()); pg.get_by_test_id('datasets-idle-only').click(); per(pg, 50)
    check('视图、别的数据集用着的勾不上，别的都能勾；没勾时没有删除按钮', [box(f't_{i}').is_disabled() for i in (1, 2, 3, 5, 6)] == [True, True, True, False, False] and go.count() == 0)
    check('1366 宽：多了一列勾选，操作按钮还是不用横着找', active.locator('.ant-table-content').evaluate('(e) => e.scrollWidth <= e.clientWidth')
          and active.get_by_test_id('dataset-drop').first.evaluate('(e) => e.getBoundingClientRect().right <= innerWidth'))
    table_top = lambda: active.evaluate("(e) => e.querySelector('.ant-table-wrapper').getBoundingClientRect().top - e.getBoundingClientRect().top")
    top = table_top()
    pg.get_by_test_id('datasets-idle-only').click(); every.click()
    check('只看没人用的，再点表头：眼前这些全勾上', go.inner_text() == '删除选中的 44 个…', go.inner_text())
    pg.get_by_test_id('datasets-idle-only').click(); every.click()
    check('不筛的时候点表头：用着的不算在内', go.inner_text() == '删除选中的 45 个…', go.inner_text())
    pg.get_by_test_id('datasets-idle-only').click()
    check('筛掉的不跟着删：还在用的那张勾着，但眼前没有它', go.inner_text() == '删除选中的 44 个…', go.inner_text())
    pg.get_by_test_id('datasets-idle-only').click(); every.click(); expect(go).to_have_count(0)
    box('t_7').check(); box('t_5').check(); box('t_6').check()
    check('勾上以后表不往下跳', abs(table_top() - top) < 1, [top, table_top()])
    last = active.locator('tbody tr.ant-table-row').last; last.scroll_into_view_if_needed()
    seen = go.evaluate("(e) => { const b = e.getBoundingClientRect(), at = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2); return [b.top >= 0 && b.bottom <= innerHeight, e.contains(at), at?.className] }")
    check('滚到最下面一张：删除的按钮还在屏幕里，没被盖住', seen[0] and seen[1], seen)
    go.click(); expect(dlg).to_be_visible(); shot(pg, 'clear-ask-1366')
    warn = dlg.get_by_test_id('clear-readers'); ok_btn = dlg.get_by_test_id('clear-confirm')
    check('删之前：列出要删哪几个；最近还有人查的排在前面，写明是谁', '删除 3 个数据集' in dlg.inner_text() and '其中 1 个最近还有人直接查' in warn.inner_text() and 'AI 会话「synthetic-reader」' in warn.inner_text()
          and dlg.locator('tbody tr.ant-table-row').first.inner_text().startswith('第 5 张'), dlg.inner_text()[:400])
    cols = small(); check('390 宽：几行、最近谁改的都看得到，不用横着划', cols == ['数据集', '行数', '最近改动'], cols)
    tiny = tight(pg); expect(ok_btn).to_be_enabled()
    check('要删几个写在按钮上，点它就是确认，不用先打勾；每样都点得到', ok_btn.inner_text() == '删除这 3 个' and dlg.locator('input').count() == 0 and tiny == [], [ok_btn.inner_text(), tiny])
    dlg.get_by_role('button', name='取 消').or_(dlg.get_by_role('button', name='取消')).first.click(); expect(dlg).to_have_count(0)
    check('取消：一个都没删，勾着的还在', active.locator('tr.ant-table-row').count() == 48 and go.inner_text() == '删除选中的 3 个…')
    # 第二个的删除请求先扣住，看得到进度，点停下，再放行
    held = []
    pg.route('**/datasets/t_6?*', lambda r: held.append(r) if r.request.method == 'DELETE' else r.continue_())
    go.click(); dlg.get_by_test_id('clear-confirm').click()
    expect(dlg.get_by_test_id('clear-progress')).to_have_text('正在删第 2 个，共 3 个')
    mid = {k: v[0] for k, v in states().items()}; stop = dlg.get_by_test_id('clear-stop'); stop.click()
    check('正在删：看得到第几个、哪个删了；这时候关不掉，只能停', mid == {'t_5': 'done', 't_6': 'busy', 't_7': 'wait'} and dlg.locator('.ant-modal-close').count() == 0 and stop.is_disabled() and '删完这一个就停' in stop.inner_text(), mid)
    while not held: pg.wait_for_timeout(20)
    held[0].continue_(); res = dlg.get_by_test_id('clear-result'); expect(res).to_be_visible()
    check('停下以后：手上那个删完，后面的没动，说清楚', res.inner_text() == '删了 2 个，1 个没动' and {k: v[0] for k, v in states().items()} == {'t_7': 'wait', 't_5': 'done', 't_6': 'done'}, [res.inner_text(), states()])
    pg.unroute('**/datasets/t_6?*'); dlg.get_by_test_id('clear-leave').click(); expect(dlg).to_have_count(0); expect(active.locator('tr.ant-table-row')).to_have_count(46)
    check('回到清单：没删的那个还勾着', go.inner_text() == '删除选中的 1 个…' and box('t_7').is_checked(), go.inner_text())
    box('t_8').check(); box('t_9').check()
    added = pg.evaluate("""async (u) => (await fetch(u, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify([{ id: 2, region: '合成：刚写的' }]) })).status""", f"/api/bench-views/{cfg['full']}/datasets/t_8/rows?op=append")
    go.click(); dlg.get_by_test_id('clear-confirm').click(); expect(res).to_be_visible()
    now = states()
    check('刚有人改过的不删，原因写在它后面，排在最前；另外两个照删', added == 200 and res.inner_text() == '删了 2 个，1 个没删成，原因写在后面' and list(now)[0] == 't_8' and '页面上是 1 行，现在 2 行' in now['t_8'][1] and now['t_7'][0] == now['t_9'][0] == 'done', now)
    shot(pg, 'clear-result-1366'); cols = small(); check('390 宽：每个的结果和原因都看得到', cols == ['数据集', '结果'], cols)
    dlg.get_by_test_id('clear-leave').click(); expect(dlg).to_have_count(0); expect(active.locator('tr.ant-table-row')).to_have_count(44)
    box('t_8').uncheck(); box('t_10').check(); box('t_11').check(); go.click(); dlg.get_by_test_id('clear-confirm').click()
    expect(dlg).to_have_count(0); expect(pg.get_by_text('删了 2 个，腾出 2 个位置')).to_be_visible(); expect(active.locator('tr.ant-table-row')).to_have_count(42)
    check('全删了：对话框自己关上，说腾出几个位置，清单和位置数都跟着变', slots.inner_text() == '占了 43 个位置（在用 42、已退役 1），最多 50 个' and go.count() == 0, slots.inner_text())
    look(pg, 'dropped').click(); gone = pg.get_by_test_id('datasets-dropped'); expect(gone).to_be_visible(); back = lambda name: gone.locator(f'[data-testid=dataset-undrop][data-name={name}]')
    listed = [x.get_attribute('data-name') for x in gone.get_by_test_id('dataset-undrop').all()]
    check('删掉的数据集：后删的在前，写着名称、行数、谁删的', listed == ['t_11', 't_10', 't_9', 't_7', 't_6', 't_5', 't_4'] and all(x in gone.locator('tr.ant-table-row').first.inner_text() for x in ('第 11 张', '\t1\t', 'user:alpha')), [listed, gone.inner_text()[:200]])
    take = lambda name: back(name).click()
    back('t_5').scroll_into_view_if_needed(); shot(pg, 'dropped-1366')
    check('找回会占一个位置：写在清单上面；几行写在行里，点一下就找回，不再多问', '找回来和删之前一样，占一个位置' in gone.inner_text() and back('t_5').inner_text().replace(' ', '') == '找回', back('t_5').inner_text())
    take('t_5'); expect(back('t_5')).to_have_count(0); check('点一下就找回，没有再弹一个确认', pg.locator('.ant-popconfirm').filter(visible=True).count() == 0); expect(look(pg, 'active')).to_have_text('在用 43'); check('找回一个以后，看的还是「已删除」这一块', gone.is_visible() and look(pg, 'dropped').inner_text() == '已删除 6', parts(pg))
    look(pg, 'active').click(); per(pg, 50); expect(active.locator('tr.ant-table-row')).to_have_count(43)
    row = active.locator('tr.ant-table-row', has=pg.locator('[data-name=t_5]')).first.inner_text()
    check('找回来了：回到在用清单，名称、行数都在，位置数跟着变', '第 5 张' in row and '\t1\t' in row and slots.inner_text().startswith('占了 44 个位置'), [row, slots.inner_text()])
    same = pg.evaluate("""async (u) => (await fetch(u, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: '合成：别人刚建的', key: ['id'], columns: [{ name: 'id', type: 'integer' }] }) })).status""", f"/api/bench-views/{cfg['full']}/datasets/t_6")
    look(pg, 'dropped').click(); take('t_6'); err = pg.get_by_test_id('dropped-error'); expect(err).to_be_visible()
    check('同名的已经有人建了：找回被拒，照服务端的说法写出来，那一张没动', same == 200 and '「第 6 张」没找回：现在已经有同名的数据集' in err.inner_text(), [same, err.inner_text()])
    pg.route('**/datasets/t_7/undrop', lambda r: r.abort()); take('t_7'); expect(pg.get_by_text('没收到应答，可能已经找回来了')).to_be_visible(); expect(back('t_7')).to_be_visible(); pg.unroute('**/datasets/t_7/undrop')
    expect(back('t_6')).to_have_count(0); look(pg, 'active').click(); per(pg, 50); expect(active.locator('[data-testid=dataset-drop][data-name=t_6]')).to_have_count(1)
    check('没收到应答：不说成功也不说失败，刷新清单让人核对', True)
    pg.set_viewport_size({'width': 1093, 'height': 614}); shot(pg, 'cleared-1093')
    check('放大到 125%：页面不横向溢出', pg.evaluate('() => document.documentElement.scrollWidth <= window.innerWidth'))
    ctx.close()
    ctx, pg = page_as(cfg['session_no_define']); pg.goto(f"{B}/bench-datasets/{cfg['full']}"); expect(look(pg, 'retired')).to_be_visible(); expect(pg.get_by_test_id('datasets-active').locator('tr.ant-table-row')).to_have_count(10)
    check('不能删的人：没有勾选，也看不到删掉的', pg.get_by_test_id('datasets-active').locator('input[type=checkbox]:not([data-testid=datasets-idle-only])').count() == 0 and look(pg, 'dropped').count() == 0 and pg.get_by_test_id('datasets-clear').count() == 0 and pg.get_by_test_id('datasets-all').count() == 0)
    ctx.close()
    b.close()

print(f'dataset-lifecycle-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
