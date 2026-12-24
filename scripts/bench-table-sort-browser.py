"""数据视图的表格点表头排序、在表里找的浏览器回归；由 scripts/bench-table-sort-browser.mjs 起真实例、建真的台以后调用，参数为配置 JSON 路径。
  一、点一下、两下、三下；键盘；整个表头格都点得中；
  二、各种列怎么比：状态要留意的在前，文字里的数当数，空的总在最后；图片列、只有一行的表不能排；
  三、数据没显示全：第一行上面说明只排了显示的这些，表头不挪；来源详情开的是点的那一行；
  四、换筛选：排法留着，从第一页看起（记录卡也是）；别人加了一行，落在该在的位置；
  五、在排过序的表里改格：改完那一行先不挪窝，焦点还在；翻页接着往下看，不跳过哪一行；再点表头、换筛选才按新值排；
  六、换一份视图：不带着上一份的排法；
  七、在表里找：照看得见的字找，几个词都要有；和排序、筛选、改格、别人加行一起用；没显示全、没找到都说清；
  八、一页画几行：视图里写得多的先画 20 行，要多看在页码旁边选，选过的记着；翻了页从头看起；打印不缺行；
  九、搜索筛选点开就能选：换一个不用先清空，打字照旧能找，后退跟着变；日期旁边点一下就填好；
  十、表头的字在一条线上、不被切掉；窄窗口滚到最右也看得见说明，页面不横着溢出。"""
import json, re, sys
from urllib.parse import parse_qs, urlparse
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
    def ids2(t): return [int(x) for x in t.locator('tbody tr[data-row-key]').evaluate_all("(rows) => rows.map((r) => r.children[0].innerText)")]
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
    small = pg.evaluate(open('scripts/lib/mouse-targets.js', encoding='utf-8').read(), 'body')
    check('表头、找的框、翻页、行里的按钮、目录：鼠标点得中的都不小于 32 见方', small == [], small)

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
    note = part.locator('.wm-bb-note')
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
    cell = main.locator('tr[data-row-key="[40]"] td[data-col=times]'); cell.click(); pg.keyboard.type('0'); pg.keyboard.press('Enter')
    check('改成最小的：存上了', until(lambda: api('/query', {'query': {'dataset': 'checks', 'filter': [{'col': 'id', 'op': '=', 'value': 40}]}})['rows'][0]['times'] == 0))
    pg.wait_for_timeout(1500) # 等页面取回新数据：行要是会挪，这时已经挪了
    check('那一行先不挪窝，焦点还在这一格', ids(main)[0] == 40 and cell.inner_text().strip() == '0' and pg.evaluate("() => document.activeElement.dataset.col") == 'times', [ids(main), cell.count()])
    turn(main, 2); check('翻到第 2 页：接着往下看，没有哪一行被跳过', ids(main) == second, [ids(main), second]); turn(main, 1)
    head(main, '次数').click(); check('再点表头：按新值排，改成最小的在最前', way(main, '次数') == 'ascending' and ids(main)[0] == 40, ids(main))
    head(main, '次数').click(); head(main, '次数').click(); first = ids(main)[0]; cell = main.locator('tr[data-row-key]').first.locator('td[data-col=times]'); cell.click(); pg.keyboard.type('1'); pg.keyboard.press('Enter'); pg.wait_for_timeout(1500)
    stay = ids(main)[0]; pick('全部'); every = until(lambda: any(i % 2 for i in ids(main))); check('换了筛选：按新值排，刚改小的不再占着第一行', first == west[0] and stay == first and every and ids(main)[0] != first, [first, stay, ids(main)])

    print('六、换一份视图')
    head(main, '费用').click(); pg.get_by_role('tab', name='另一份').click(); same = block('同样的列'); same.locator('tr[data-row-key]').first.wait_for()
    check('同样的列、同样的位置：不带着上一份的排法', same.locator('th[aria-sort]').count() == 0 and way(same, '费用') is None, way(same, '费用'))

    print('七、在表里找')
    def find(t, text): t.locator('.wm-bb-find input').fill(text)
    def said(t): return t.locator('.wm-bb-note').all_inner_texts()
    second = block('其二'); find(second, '风机'); few = [r['id'] for r in rows[:12] if '风机' in r['item']]
    check('没显示全的表：找到几行，说清只在显示出来的里找', until(lambda: ids2(second) == few) and said(second) == [f'找到 {len(few)} 行。只在显示出来的 12 行里找，没显示的行不在内。'], [ids2(second), said(second)])
    find(second, '风机20'); check('打字不带空格也找得到', until(lambda: ids2(second) == [r['id'] for r in rows[:12] if r['item'].startswith('风机 20')]) and ids2(second), ids2(second))
    find(second, '第 1 次'); check('页面上没有的列不找；一行也没有时说没有找到', until(lambda: second.locator('tr[data-row-key]').count() == 0) and '没有找到。只在显示出来的 12 行里找' in second.locator('tbody').inner_text(), second.locator('tbody').inner_text())
    third = block('其三'); find(third, '2026-11-06 04:30'); check('时间照悬停看到的那个时刻找（世界时 11-05 20:30 是本地 11-06 04:30）', until(lambda: ids2(third) == [5]), ids2(third))
    half = block('其四'); name, tools, box = half.locator('.wm-dash-card-title'), half.locator('.wm-dash-card-extra').bounding_box(), half.locator('.wm-bb-find').bounding_box()
    check('标题长、只占半行宽：标题看得全，框和按钮让到下一行', name.evaluate('(e) => e.scrollWidth <= e.clientWidth') and tools['y'] >= name.bounding_box()['y'] + name.bounding_box()['height'] and box['width'] == 160, [name.bounding_box(), tools, box])
    pg.get_by_role('tab', name='本月巡检').click(); main.locator('tr[data-row-key]').first.wait_for()
    check('要翻页的表才有「在表里找」；换过视图，框里是空的', main.locator('.wm-bb-find input').input_value() == '' and part.locator('.wm-bb-find').count() == 0 and one.locator('.wm-bb-find').count() == 0)
    rows = api('/query', {'query': {'dataset': 'checks', 'limit': 100, 'sort': [{'col': 'id'}]}})['rows']
    head(main, '费用').click(); turn(main, 2); find(main, '西区  风机'); fans = [i for i in want(lambda r: r['cost'], True) if next(r for r in rows if r['id'] == i)['item'].startswith('风机') and next(r for r in rows if r['id'] == i)['area'] == '西区']
    check('几个词都要有，分在两列也算；还照费用排，从第一页看起', until(lambda: ids(main) == fans[:5]) and said(main) == [f'找到 {len(fans)} 行。'], [ids(main), fans, said(main)])
    find(main, '号西区'); check('一个词不会跨着两格对上', until(lambda: '没有找到。' in main.locator('tbody').inner_text()), said(main))
    big = next(r for r in rows if (r['cost'] or 0) >= 1000 and r['cost'] % 1)
    for text in (f"{big['cost']:,.2f}", str(big['cost'])): find(main, text); check(f'带千分位的和不带的都找得到（{text}）', until(lambda: ids(main) == [r['id'] for r in rows if r['cost'] == big['cost']]), ids(main))
    late = [r['id'] for r in rows if r['state'] == 'late']
    find(main, '已超期'); check('状态照说法找', until(lambda: said(main) == [f'找到 {len(late)} 行。']) and set(ids(main)) <= set(late), said(main))
    find(main, 'a_done'); check('……页面上看不到的代号找不出来', until(lambda: '没有找到。' in main.locator('tbody').inner_text()) and main.locator('tr[data-row-key]').count() == 0)
    find(main, '后来的'); until(lambda: ids(main) == [40]); cell = main.locator('tr[data-row-key="[40]"] td[data-col=memo]'); cell.click(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.type('改过了'); pg.keyboard.press('Enter')
    check('改完对不上了，那一行先留着', until(lambda: api('/query', {'query': {'dataset': 'checks', 'filter': [{'col': 'id', 'op': '=', 'value': 40}]}})['rows'][0]['memo'] == '改过了') and pg.wait_for_timeout(1500) is None and ids(main) == [40] and cell.inner_text().strip() == '改过了', ids(main))
    find(main, '后来'); check('……换了要找的字就按新的来', until(lambda: main.locator('tr[data-row-key]').count() == 0), ids(main))
    find(main, '风机'); every = [r['id'] for r in rows if r['item'].startswith('风机')]; until(lambda: said(main) == [f'找到 {len(every)} 行。'])
    api('/datasets/checks/rows?op=append', [{**rows[1], 'id': 41, 'item': '风机 99 号', 'area': '东区'}]); check('别人加了一行对得上的：自己出来', until(lambda: said(main) == [f'找到 {len(every) + 1} 行。'], 12), said(main))
    pick('西区'); west = [i for i in every if next(r for r in rows if r['id'] == i)['area'] == '西区']; check('换了筛选：要找的字留着，在新的结果里找', until(lambda: said(main) == [f'找到 {len(west)} 行。']) and main.locator('.wm-bb-find input').input_value() == '风机', said(main))
    with pg.expect_download() as d: main.get_by_role('button', name='导出全部匹配结果').click()
    whole_west = len([r for r in rows if r['area'] == '西区']); lines = open(d.value.path(), encoding='utf-8-sig').read().strip().split('\n')
    check('导出的照旧是筛选条件下的全部行，并且说明白', len(lines) == whole_west + 1 and until(lambda: '不受当前分页和「在表里找」限制' in pg.get_by_role('main').inner_text()), [len(lines), whole_west])
    main.locator('.wm-bb-find .ant-input-clear-icon').click(); check('清空：都回来了，说明也收了', until(lambda: said(main) == []) and set(ids(main)) - set(every), [said(main), ids(main)])
    pick('全部')

    print('八、一页画几行')
    small = lambda root='body': pg.evaluate(open('scripts/lib/mouse-targets.js', encoding='utf-8').read(), root)
    pg.get_by_role('tab', name='长表').click(); long, all31, deck = block('全部设备'), block('三十一条'), block('设备卡片'); long.locator('tr[data-row-key]').first.wait_for()
    rows = api('/query', {'query': {'dataset': 'checks', 'limit': 100, 'sort': [{'col': 'id'}]}})['rows']; total = len(rows)
    lines = lambda t: t.locator('tr[data-row-key]').count(); held = lambda: pg.evaluate("() => JSON.parse(localStorage.getItem('wm.rows') || '[]').map((x) => x[1])")
    def per(t, n): t.locator('.ant-pagination-options .ant-select').click(); pg.wait_for_timeout(400); pg.locator('.ant-select-dropdown:visible .ant-select-item-option', has_text=f'{n} 条/页').click()
    check('视图里写着一页 200 行：先画 20 行，写明一共几行；记录卡也是', lines(long) == 20 and f'共 {total} 行' in long.inner_text() and deck.get_by_test_id('rec-card').count() == 20 and f'共 {total} 条' in deck.inner_text(), [lines(long), total, deck.get_by_test_id('rec-card').count()])
    check('整张三十一行：一页放完，不翻页', lines(all31) == 31 and all31.locator('.ant-pagination').count() == 0, lines(all31))
    check('页码、每页几行、筛选：鼠标点得中的都不小于 32 见方', small() == [], small())
    top = lambda: pg.evaluate("() => document.querySelector('.wm-bp-body').getBoundingClientRect().top")
    long.locator('.ant-pagination-item-2').scroll_into_view_if_needed(); gone = long.locator('header').bounding_box()['y'] < top(); turn(long, 2)
    seen = lambda e: e.bounding_box()['y'] >= top() - 1 and e.bounding_box()['y'] + e.bounding_box()['height'] <= 768
    check('在表的末尾翻页：从下一页的头看起', gone and until(lambda: seen(long.locator('header')) and seen(long.locator('tr[data-row-key]').first)) and ids(long)[0] == rows[20]['id'], [gone, long.locator('header').bounding_box(), ids(long)[:2]])
    was = pg.evaluate("() => { const b = document.querySelector('.wm-bp-body'); b.scrollTop -= 60; return b.scrollTop; }"); room = long.locator('header').bounding_box()['y'] - top()
    long.locator('.ant-pagination-item-1').evaluate('(e) => e.click()'); pg.wait_for_timeout(300); now = pg.evaluate("() => document.querySelector('.wm-bp-body').scrollTop")
    check('……表头还看得见时翻页：页面不动，不往上顶', room > 20 and now == was and ids(long)[0] == rows[0]['id'], [room, was, now])
    per(long, 50); check('选一页 50 行：全画出来，页码还在，好换回去；旁边的不跟着变', until(lambda: lines(long) == total) and long.locator('.ant-pagination').count() == 1 and deck.get_by_test_id('rec-card').count() == 20 and held() == [50], [lines(long), held()])
    pg.reload(); long.locator('tr[data-row-key]').first.wait_for(); check('重新打开：还是一页 50 行', until(lambda: lines(long) == total), lines(long))
    pg.evaluate("() => window.dispatchEvent(new Event('beforeprint'))"); paper = [lines(long), lines(all31), deck.get_by_test_id('rec-card').count()]; pg.evaluate("() => window.dispatchEvent(new Event('afterprint'))")
    check('打印：照视图里写的来，纸上不缺行', paper == [total, 31, total] and until(lambda: deck.get_by_test_id('rec-card').count() == 20), paper)
    per(long, 20); check('换回 20 行：不再记着它', until(lambda: lines(long) == 20) and held() == [], [lines(long), held()])
    pg.get_by_role('tab', name='本月巡检').click(); main.locator('tr[data-row-key]').first.wait_for(); turn(main, 5); at = ids(main)[0]; per(main, 20)
    check('换了每页几行：正看的那一行还在这一页上，表格还照 5 行起选', until(lambda: at in ids(main) and len(ids(main)) > 5) and on(main) == '2', [at, on(main), ids(main)])
    per(main, 5); check('……换回去也是', until(lambda: len(ids(main)) == 5) and at in ids(main) and on(main) == '5', [at, on(main), ids(main)])

    print('九、搜索筛选点开就能选')
    pg.get_by_role('tab', name='长表').click(); long.locator('tr[data-row-key]').first.wait_for()
    menu, param = pg.locator('.ant-select-dropdown:visible:not(.ant-slide-up-leave)'), lambda name: parse_qs(urlparse(pg.url).query).get('p.' + name, [''])[0]
    def pull(name): pg.locator(f'[data-filter={name}] .ant-select-selector').click(); menu.wait_for(); pg.wait_for_timeout(400); return menu.locator('.ant-select-item-option').all_inner_texts()
    def take(text): menu.locator('.ant-select-item-option', has_text=re.compile(f'^{re.escape(text)}$')).first.click()
    def shown(name): at = pg.locator(f'[data-filter={name}] .ant-select-selection-item'); return at.inner_text() if at.count() else ''
    def have(f): return [r['id'] for r in rows if f(r)][:20]
    names_ = pg.evaluate("(all) => [...new Set(all)].sort(new Intl.Collator('zh-CN', { numeric: true }).compare)", [r['item'] for r in rows])
    got = pull('item'); check('点开就列着这一列有过的取值，照名字和号数排，不用打字', len(got) >= 6 and got == names_[:len(got)], got)
    a, z = got[1], got[3]; take(a); check('点一个就筛：地址带上，框里写着它', until(lambda: ids(long) == have(lambda r: a in r['item'])) and param('item') == a and shown('item') == a, [ids(long), shown('item'), pg.url])
    again = pull('item'); picked = menu.locator('.ant-select-item-option-selected').evaluate("(e) => { const at = document.body.appendChild(document.createElement('i')); at.style.background = 'var(--wm-color-primary-subtle)'; const want = getComputedStyle(at).backgroundColor; at.remove(); return [e.innerText, getComputedStyle(e).backgroundColor === want]; }")
    check('下拉里选中的那一项：浅青绿，和选中的行一个颜色', picked == [a, True], picked)
    take(z); check('再点开：别的取值都还在；换一个不用先清空', again == got and until(lambda: ids(long) == have(lambda r: z in r['item'])) and param('item') == z, [again, ids(long)])
    pg.go_back(); check('后退：框里和表里都回到上一个', until(lambda: shown('item') == a and ids(long) == have(lambda r: a in r['item'])), [shown('item'), ids(long)])
    pg.locator('[data-filter=item] .ant-select-clear').click(); check('点 ×：都回来了', until(lambda: ids(long) == have(lambda r: True)) and param('item') == '' and shown('item') == '', [ids(long), pg.url])
    type_ = pg.locator('[data-filter=item] input'); pull('item'); type_.fill('风机'); pg.wait_for_timeout(400); near = menu.locator('.ant-select-item-option').all_inner_texts()
    check('打字：第一行是照打的字找，下面是对得上的取值', near[0] == '找「风机」' and len(near) > 2 and all('风机' in x for x in near[1:]), near)
    type_.press('Enter'); check('……按回车就照打的字去库里找', until(lambda: ids(long) == have(lambda r: '风机' in r['item'])) and param('item') == '风机' and shown('item') == '风机', [ids(long), pg.url])
    pull('item'); type_.fill('没有这个设备'); type_.press('Enter'); check('取回来的里没有的字也照样去找，不悄悄换成别的', until(lambda: long.get_attribute('data-bb-state') == 'empty') and param('item') == '没有这个设备', [param('item'), long.get_attribute('data-bb-state')])
    pg.locator('[data-filter=item] .ant-select-clear').click(); until(lambda: lines(long) == 20)
    kinds = pull('state'); check('配了说法的：列的是说法，没配的写原文', set(kinds) == {'已超期', '待安排', '巡检中', '按时完成', 'hold'}, kinds)
    plain = menu.inner_text(); take('已超期'); check('……地址里是代号，框里是说法', until(lambda: ids(long) == have(lambda r: r['state'] == 'late')) and param('state') == 'late' and shown('state') == '已超期', [ids(long), shown('state'), pg.url])
    pg.reload(); long.locator('tr[data-row-key]').first.wait_for(); pull('state'); check('带着筛选重新打开：框里还是说法，并且说明列的不是全部', shown('state') == '已超期' and '这里列的不是全部' in menu.inner_text() and '这里列的不是全部' not in plain, [shown('state'), menu.inner_text()])
    pg.keyboard.press('Escape'); pg.locator('[data-filter=state] .ant-select-clear').click(); until(lambda: lines(long) == 20)
    pull('area'); check('管的那张表没显示全：说明列的不是全部', '这里列的不是全部，没有的打字找' in menu.inner_text(), menu.inner_text()); pg.keyboard.press('Escape')
    pg.locator('[data-filter=day] input').click(); panel = pg.locator('.ant-picker-dropdown:visible'); panel.wait_for(); pg.wait_for_timeout(400); tight = small('.ant-picker-dropdown')
    day = pg.evaluate("() => { const d = new Date(); d.setDate(d.getDate() - 1); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-'); }")
    panel.locator('.ant-picker-presets li', has_text='昨天').click(); check('日期：点一下「昨天」就填好，点得中的都不小于 32 见方', until(lambda: param('day') == day and pg.locator('[data-filter=day] input').input_value() == day) and tight == [], [pg.url, day, tight])

    print('十、表头的字、窄窗口')
    pg.get_by_role('tab', name='本月巡检').click(); main.locator('tr[data-row-key]').first.wait_for()
    tops = main.locator('thead th').evaluate_all('''(all) => all.map((th) => { const w = document.createTreeWalker(th, NodeFilter.SHOW_TEXT), r = document.createRange(); r.selectNodeContents(w.nextNode()); const b = r.getBoundingClientRect(); return [th.innerText.trim(), Math.round(b.top * 2) / 2]; })''')
    check('能排的、不能排的、带铅笔的，表头的字在一条线上', len(tops) == 12 and len({y for _, y in tops}) == 1, tops)
    check('列宽没有因为多了箭头把表头的字切掉', main.locator('.wm-bb-sort-name').evaluate_all('(all) => all.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.innerText)') == [])
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.goto(f"{M}/use/{cfg['card']}"); part.locator('tr[data-row-key]').first.wait_for()
    head(part, '费用').scroll_into_view_if_needed(); head(part, '费用').click(); part.locator('.ant-table-content').evaluate('(e) => { e.scrollLeft = 9999; }'); pg.wait_for_timeout(200)
    at = note.locator('span').bounding_box()
    frame, box, out = (e.bounding_box() for e in (main, main.locator('.wm-bb-find'), main.get_by_role('button', name='导出全部匹配结果')))
    check('窄窗口：框和导出在标题下面一行，都没有出边', box['x'] >= frame['x'] + 8 and box['width'] >= 110 and box['x'] + box['width'] < out['x'] and out['x'] + out['width'] <= frame['x'] + frame['width'] - 8 and box['y'] > main.locator('.wm-dash-card-title').bounding_box()['y'] + 20, [frame, box, out])
    check('滚到最右：说明还在看得见的地方；页面不横着溢出', at['x'] >= 0 and at['x'] + at['width'] <= 390 and pg.evaluate('() => document.documentElement.scrollWidth') <= 390, at)
    check('页面没有脚本错误', errors == [], errors[:3])
    b.close()

with sync_playwright() as p:
    try: walk(p)
    except Exception as e: check('用例走到了底', False, str(e)[:400]) # 半路停下也算红，照样报数
print(f'\nbench-table-sort-browser: {ok} passed / {fail} failed')
sys.exit(1 if fail else 0)
