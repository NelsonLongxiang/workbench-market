"""数据视图的表格点表头排序的浏览器回归；由 scripts/bench-table-sort-browser.mjs 起真实例、建真的台以后调用，参数为配置 JSON 路径。
  一、点一下、两下、三下；键盘；整个表头格都点得中；
  二、各种列怎么比：状态要留意的在前，文字里的数当数，空的总在最后；图片列、只有一行的表不能排；
  三、数据没显示全：第一行上面说明只排了显示的这些，表头不挪；来源详情开的是点的那一行；
  四、换筛选：排法留着，从第一页看起（记录卡也是）；别人加了一行，落在该在的位置；
  五、在排过序的表里改格：改完那一行先不挪窝，焦点还在；翻页接着往下看，不跳过哪一行；再点表头、换筛选才按新值排；
  六、换一份视图：不带着上一份的排法；
  七、表头的字在一条线上、不被切掉；窄窗口滚到最右也看得见说明，页面不横着溢出。"""
import json, sys
from playwright.sync_api import sync_playwright
cfg = json.load(open(sys.argv[1]))
M, API, HEAD = cfg['base'], cfg['base'] + '/api/bench-views/checks', {'origin': cfg['base'], 'sec-fetch-site': 'same-origin'}
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

def walk(p):
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}, locale='zh-CN', timezone_id='Asia/Shanghai')
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['session'], 'url': M}])
    pg = ctx.new_page(); pg.set_default_timeout(8000); errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    def api(path, body, method='POST'):
        r = ctx.request.fetch(API + path, method=method, headers=HEAD, data=body)
        if not r.ok: raise Exception(f'{path} → {r.status} {r.text()[:200]}')
        return r.json()
    def until(f, seconds=8):
        for _ in range(int(seconds * 10)):
            if f(): return True
            pg.wait_for_timeout(100)
        return bool(f())
    def block(title): return pg.locator('section[data-bb]', has=pg.get_by_role('heading', name=title))
    main, part, one, cards = block('巡检明细'), block('前 12 条'), block('只有一条'), block('巡检卡片')
    def head(t, name): return t.locator('thead th', has_text=name)
    def way(t, name): return head(t, name).get_attribute('aria-sort')
    def ids(t): return [int(x) for x in t.locator('tbody tr[data-row-key]').evaluate_all("(rows) => rows.map((r) => r.children[1].innerText)")]
    def turn(t, n): t.locator(f'.ant-pagination-item-{n}').click()
    def on(t): return t.locator('.ant-pagination-item-active').inner_text()
    def pick(area):
        box = pg.locator('[data-filter=area]')
        if area == '全部': box.hover(); box.locator('.ant-select-clear').click()
        else: box.locator('.ant-select-selector').click(); pg.wait_for_timeout(400); pg.locator('.ant-select-item-option', has_text=area).click()
    def whole(t, pages):
        got = []
        for n in range(1, pages + 1): turn(t, n); got += ids(t)
        turn(t, 1); return got
    rows = api('/query', {'query': {'dataset': 'checks', 'limit': 100, 'sort': [{'col': 'id'}]}})['rows']
    def want(key, down=False):
        full = [r for r in rows if key(r) is not None]
        return [r['id'] for r in sorted(full, key=key, reverse=down)] + [r['id'] for r in rows if key(r) is None]
    # Python 倒着排时一样大的也保持原先后，和页面的规矩一致
    def pct(r): return int(r['rate'][:-1]) if r['rate'] else None

    pg.goto(f"{M}/use/{cfg['card']}"); main.locator('tr[data-row-key]').first.wait_for()

    print('一、点一下、两下、三下')
    check('没点过：照视图给的次序，哪一列都不算在排', ids(main) == [1, 2, 3, 4, 5] and main.locator('th[aria-sort]').count() == 0, ids(main))
    check('悬停说点一下会怎样', head(main, '费用').get_by_role('button').get_attribute('title') == '费用（元）（点一下从大到小排）', head(main, '费用').get_by_role('button').get_attribute('title'))
    turn(main, 3); head(main, '费用').click()
    check('点一下：从大到小，回到第一页', way(main, '费用') == 'descending' and on(main) == '1' and ids(main) == want(lambda r: r['cost'], True)[:5], [on(main), ids(main)])
    got = whole(main, 8)
    check('……是全部 36 行一起排的，没填的在最后', got == want(lambda r: r['cost'], True) and got[-1] == 6, got)
    box = head(main, '费用').bounding_box(); pg.mouse.click(box['x'] + 4, box['y'] + 4)
    check('再点一下（点在表头格的边上）：从小到大，没填的还在最后', way(main, '费用') == 'ascending' and whole(main, 8) == want(lambda r: r['cost']), ids(main))
    head(main, '费用').click()
    check('第三下：回到视图给的次序', main.locator('th[aria-sort]').count() == 0 and whole(main, 8) == list(range(1, 37)), ids(main))
    head(main, '编号').get_by_role('button').focus(); pg.keyboard.press('Enter')
    check('键盘：表头上按回车一样排，焦点还在表头', way(main, '编号') == 'descending' and ids(main) == [36, 35, 34, 33, 32] and pg.evaluate("() => document.activeElement.closest('th')?.innerText.trim()") == '编号', ids(main))

    print('二、各种列怎么比')
    order = {'late': 0, 'wait': 1, 'doing': 2, 'a_done': 3, 'hold': 4}
    head(main, '状态').click()
    check('状态：要留意的在前（已超期），同色按说法（待安排、巡检中），再是按时完成、没配说法的，没填的最后', way(main, '状态') == 'ascending' and whole(main, 8) == want(lambda r: order.get(r['state'])), whole(main, 8))
    head(main, '完成率').click(); got = whole(main, 8)
    check('文字列里全是数：当数比，先看大的（100% 在 99% 前面、9% 在 10% 后面），没填的最后', way(main, '完成率') == 'descending' and got == want(pct, True), got)
    head(main, '计划日期').click(); check('日期：先看新的', way(main, '计划日期') == 'descending' and whole(main, 8) == want(lambda r: r['day'], True), ids(main))
    head(main, '是否超期').click(); check('是否：「是」在前', way(main, '是否超期') == 'descending' and whole(main, 8) == want(lambda r: int(r['late']), True), ids(main))
    head(main, '备注').click(); check('文字：先正序，里面的数认得出来（第 2 次在第 10 次前面）', way(main, '备注') == 'ascending' and whole(main, 8) == list(range(1, 37)), ids(main))
    check('同一时间只有一列在排', main.locator('th[aria-sort]').count() == 1)
    check('图片列、操作列不能排；只有一行的表都不能排', head(main, '照片').get_by_role('button').count() == 0 and head(main, '操作').get_by_role('button').count() == 0 and one.locator('thead button').count() == 0)

    print('三、数据没显示全')
    note = part.locator('.wm-bb-sort-part')
    check('没点表头：不说明', note.count() == 0 and part.locator('tbody tr[data-row-key]').count() == 12)
    th = head(part, '费用'); th.scroll_into_view_if_needed(); was = th.bounding_box(); th.click()
    check('点了：第一行上面说明只排了显示的 12 行', note.all_inner_texts() == ['只在显示出来的 12 行里排，没显示的行不在内。'] and note.bounding_box()['y'] < part.locator('tr[data-row-key]').first.bounding_box()['y'], note.all_inner_texts())
    check('表头没挪，接着点还点得中', th.bounding_box() == was, [was, th.bounding_box()])
    top = max((r for r in rows[:12] if r['cost'] is not None), key=lambda r: r['cost'])
    check('显示的 12 行里最大的在最上面', ids(part)[0] == top['id'], [ids(part), top['id']])
    # 备注不在这张表上，只有原行里有：开错了行就对不上
    part.locator('tr[data-row-key]').first.get_by_role('button', name='原行／来源详情').click(); drawer = pg.locator('.ant-drawer-content')
    check('来源详情开的是点的那一行', until(lambda: top['item'] in drawer.inner_text() and top['memo'] in drawer.inner_text(), 5) if until(lambda: drawer.count() == 1, 3) else False, drawer.all_inner_texts())
    if drawer.count(): pg.keyboard.press('Escape'); drawer.wait_for(state='hidden')
    th.click(); th.click(); check('回到视图给的次序：说明也收了', note.count() == 0 and ids(part) == list(range(1, 13)), ids(part))

    print('四、换筛选、别人加了一行')
    head(main, '次数').click(); turn(main, 2); turn(cards, 3)
    pick('西区')
    west = [i for i in want(lambda r: r['times'], True) if i % 2 == 0]
    check('换了筛选：还按那一列排，从第一页看起', until(lambda: ids(main) == west[:5]) and way(main, '次数') == 'descending' and on(main) == '1', [on(main), ids(main), west[:5]])
    check('记录卡也从第一页看起', on(cards) == '1' and '共 18 条' in cards.inner_text(), on(cards))
    turn(main, 2); before = ids(main); api('/datasets/checks/rows?op=append', [{**rows[1], 'id': 40, 'times': 999, 'memo': '后来的'}])
    check('别人加了一行最大的：别的行往后挪一格，人还在第 2 页', until(lambda: ids(main) == [west[4], *before[:4]], 12) and on(main) == '2', [before, ids(main), on(main)])
    turn(main, 1); check('……新的一行在第一页最上面', ids(main)[0] == 40, ids(main))

    print('五、在排过序的表里改格')
    turn(main, 2); second = ids(main); turn(main, 1)
    cell = main.locator('tr[data-row-key="[40]"] td[data-col=times]'); cell.dblclick(); pg.keyboard.type('0'); pg.keyboard.press('Enter')
    check('改成最小的：存上了', until(lambda: api('/query', {'query': {'dataset': 'checks', 'filter': [{'col': 'id', 'op': '=', 'value': 40}]}})['rows'][0]['times'] == 0))
    pg.wait_for_timeout(1500) # 等页面取回新数据：行要是会挪，这时已经挪了
    check('那一行先不挪窝，焦点还在这一格', ids(main)[0] == 40 and cell.inner_text().strip() == '0' and pg.evaluate("() => document.activeElement.dataset.col") == 'times', [ids(main), cell.count()])
    turn(main, 2); check('翻到第 2 页：接着往下看，没有哪一行被跳过', ids(main) == second, [ids(main), second]); turn(main, 1)
    head(main, '次数').click(); check('再点表头：按新值排，改成最小的在最前', way(main, '次数') == 'ascending' and ids(main)[0] == 40, ids(main))
    head(main, '次数').click(); head(main, '次数').click(); first = ids(main)[0]; cell = main.locator('tr[data-row-key]').first.locator('td[data-col=times]'); cell.dblclick(); pg.keyboard.type('1'); pg.keyboard.press('Enter'); pg.wait_for_timeout(1500)
    stay = ids(main)[0]; pick('全部'); every = until(lambda: any(i % 2 for i in ids(main))); check('换了筛选：按新值排，刚改小的不再占着第一行', first == west[0] and stay == first and every and ids(main)[0] != first, [first, stay, ids(main)])

    print('六、换一份视图')
    head(main, '费用').click(); pg.get_by_role('tab', name='另一份').click(); same = block('同样的列'); same.locator('tr[data-row-key]').first.wait_for()
    check('同样的列、同样的位置：不带着上一份的排法', same.locator('th[aria-sort]').count() == 0 and way(same, '费用') is None, way(same, '费用'))

    print('七、表头的字、窄窗口')
    pg.get_by_role('tab', name='本月巡检').click(); main.locator('tr[data-row-key]').first.wait_for()
    tops = main.locator('thead th').evaluate_all('''(all) => all.map((th) => { const w = document.createTreeWalker(th, NodeFilter.SHOW_TEXT), r = document.createRange(); r.selectNodeContents(w.nextNode()); const b = r.getBoundingClientRect(); return [th.innerText.trim(), Math.round(b.top * 2) / 2]; })''')
    check('能排的、不能排的、带铅笔的，表头的字在一条线上', len(tops) == 12 and len({y for _, y in tops}) == 1, tops)
    check('列宽没有因为多了箭头把表头的字切掉', main.locator('.wm-bb-sort-name').evaluate_all('(all) => all.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.innerText)') == [])
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.goto(f"{M}/use/{cfg['card']}"); part.locator('tr[data-row-key]').first.wait_for()
    head(part, '费用').scroll_into_view_if_needed(); head(part, '费用').click(); part.locator('.ant-table-content').evaluate('(e) => { e.scrollLeft = 9999; }'); pg.wait_for_timeout(200)
    at = note.locator('span').bounding_box()
    check('滚到最右：说明还在看得见的地方；页面不横着溢出', at['x'] >= 0 and at['x'] + at['width'] <= 390 and pg.evaluate('() => document.documentElement.scrollWidth') <= 390, at)
    check('页面没有脚本错误', errors == [], errors[:3])
    b.close()

with sync_playwright() as p:
    try: walk(p)
    except Exception as e: check('用例走到了底', False, str(e)[:400]) # 半路停下也算红，照样报数
print(f'\nbench-table-sort-browser: {ok} passed / {fail} failed')
sys.exit(1 if fail else 0)
