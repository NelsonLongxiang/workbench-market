"""在表格里直接改一格（#1285）的浏览器回归；由 scripts/bench-cell-edit-browser.mjs 起真实例、建真的台以后调用，参数为配置 JSON 路径。
改完都从接口读库里的值核对。只有断网、应答丢了、没权限这几种造不出来的应答，用 page.route 换掉。
  一、点一下改、回车存：库里变了，合计跟着变，焦点留在原格，只发一次；列宽行高不动；能改的格看得出来；
  二、Tab 连着改：看到什么就改什么（百分数、万），存的是原来的单位；
  三、键盘：方向键走格子（不躲到钉住的操作列后面）、回车开始改、数字列直接打字；文字列直接打字不开始；
  四、不存的：Esc、没改过；改不了的：主键列、没声明的列、没声明 editable 的表；
  五、选着存的：取值表、是／否、日期、时间，点别处、按 Tab 收起时怎么算；多行文字；
  六、填得不合要求留在原处；拼音选字的回车不算存；
  七、正在改的时候别人在写：填的字还在、还在原来那一行；那一行被挤走了说一声；
  八、没存上：别人刚改过这一格、断网、应答丢了、没权限；
  九、看得到、不能交的人：没有铅笔，点了没反应。"""
import json, os, re, sys
from playwright.sync_api import sync_playwright
cfg = json.load(open(sys.argv[1]))
M, API, HEAD = cfg['base'], cfg['base'] + '/api/bench-views/cells', {'origin': cfg['base'], 'sec-fetch-site': 'same-origin'}
SHOT = os.environ.get('CELL_EDIT_SHOT_DIR')
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1366, 'height': 768}, locale='zh-CN', timezone_id='Asia/Shanghai')
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['session'], 'url': M}])
    pg = ctx.new_page(); pg.set_default_timeout(8000)
    errors, sent = [], []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('request', lambda r: sent.append(r.post_data_json['cell']) if r.url.endswith('/table/cell') else None)

    def api(path, body, method='POST'):
        r = ctx.request.fetch(API + path, method=method, headers=HEAD, data=body)
        if not r.ok: raise Exception(f'{path} → {r.status} {r.text()[:200]}')
        return r.json()
    def row(i): return api('/query', {'query': {'dataset': 'orders', 'filter': [{'col': 'id', 'op': '=', 'value': i}]}})['rows'][0]
    def until(f, seconds=8):
        for _ in range(int(seconds * 10)):
            if f(): return True
            pg.wait_for_timeout(100)
        return bool(f())
    # 库里是想要的值，而且页面已经收到「存好了」
    def saved(i, col, want): return until(lambda: row(i)[col] == want) and until(lambda: pg.locator('.wm-bb-cell-saving').count() == 0)
    def cell(i, col): return pg.locator(f'tr[data-row-key="[{i}]"] td[data-col="{col}"]')
    def text(i, col): return cell(i, col).inner_text().strip()
    # 现在焦点在哪一格、是不是在输入框里、里面的字
    def at(): return pg.evaluate("() => { const a = document.activeElement, td = a.closest('td[data-col]'); return [td ? td.parentElement.dataset.rowKey + td.dataset.col : null, a === td ? null : a.value ?? a.tagName]; }")
    def editors(): return pg.locator('.wm-bb-cell-box, .wm-bb-cell-tall').count()
    def said(t): return pg.get_by_text(t).first
    def type_and(t, key='Enter'): pg.keyboard.type(t); pg.keyboard.press(key)
    def shot(name):
        if SHOT: os.makedirs(SHOT, exist_ok=True); pg.wait_for_timeout(400); pg.screenshot(path=os.path.join(SHOT, name + '.png'))
    SIZES = "() => [...document.querySelectorAll('.wm-bb-table')[0].querySelectorAll('th, tr[data-row-key=\"[24]\"]')].map((e) => { const r = e.getBoundingClientRect(); return Math.round(r.left) + '/' + Math.round(r.width) + '/' + Math.round(r.height); }).join(' ')"
    def total(): return pg.locator('.wm-bb-stat').inner_text()

    print('零、在市场里按名字找到这份视图')
    pg.goto(M + '/market'); pg.get_by_test_id('mkt-search').click(); pg.get_by_test_id('mkt-search').fill('全部 改格'); hit = pg.get_by_test_id('mkt-view'); hit.first.wait_for()
    check('搜「视图名 台名」：正好这一份', hit.count() == 1 and hit.inner_text().split('\n') == ['全部', '合成改格台'], hit.all_inner_texts())
    hit.click(); cell(24, 'qty').wait_for()
    check('点了直接打开那一份', pg.url == f"{M}/use/{cfg['card']}/all", pg.url)

    pg.goto(f"{M}/use/{cfg['card']}"); cell(24, 'qty').wait_for()

    print('一、点一下改、回车存')
    pencils = pg.locator('.wm-bb-table').first.locator('th .wm-bb-editable').all_inner_texts()
    check('能改的列表头带铅笔，编号和货品没有', set(pencils) == {'状态', '数量', '单价', '比例', '库存', '到期', '看过', '加急', '备注', '说明'}, pencils)
    lines = pg.evaluate("() => [...document.querySelectorAll('tr[data-row-key=\"[24]\"]')[0].children].map((td) => [td.dataset.col ?? null, getComputedStyle(td).borderBottomStyle])")
    check('能改的格下面是虚线，不能改的是实线：不用试就看得出', len([1 for c, _ in lines if c]) == 10 and all(b == ('dashed' if c else 'solid') for c, b in lines), lines)
    # 先压住每 5 秒一次的自动刷新：合计变了，只能是存完自己去取的
    held = []; pg.route('**/changes', lambda r: r.continue_() if held is None else held.append(r))
    before = pg.evaluate(SIZES); cell(24, 'qty').click()
    check('点一下出输入框，原来的数在里面、全选着', at() == ['[24]qty', '24'] and pg.evaluate("() => getSelection().toString() || document.activeElement.value.slice(document.activeElement.selectionStart, document.activeElement.selectionEnd)") == '24', at())
    check('打开输入框，列宽、行高都不动', pg.evaluate(SIZES) == before, [before, pg.evaluate(SIZES)])
    check('数字在框里也靠右', pg.evaluate("() => getComputedStyle(document.activeElement).textAlign") == 'right')
    shot('1-edit'); type_and('42')
    check('库里是新数', saved(24, 'qty', 42), row(24)['qty'])
    check('格里是新数，输入框收了，焦点还在这一格', text(24, 'qty') == '42' and editors() == 0 and at() == ['[24]qty', None], [text(24, 'qty'), at()])
    check('上面的合计马上跟着变，不等自动刷新', until(lambda: '318' in total()), total())
    late, held = held, None
    for r in late: r.continue_()
    check('只发一次：主键、列、新值、开始改时的值', sent == [{'key': {'id': 24}, 'column': 'qty', 'value': 42, 'expect': 24}], sent)
    check('读屏听得到存好了', '数量存好了' in pg.locator('[role=status].wm-sr-only').first.text_content())

    print('二、Tab 连着改；看到什么就改什么')
    cell(24, 'price').click(); type_and('9.5', 'Tab')
    check('Tab 到下一格：比例按百分数写，旁边有 %', at() == ['[24]rate', '12.5'] and '%' in pg.locator('.wm-bb-cell-box').inner_text(), at())
    type_and('30', 'Tab')
    check('再下一格：库存按万写', at() == ['[24]stock', '1.2'] and '万' in pg.locator('.wm-bb-cell-box').inner_text(), at())
    type_and('2.5')
    check('三格都存了，存的是原来的单位', until(lambda: [row(24)[k] for k in ('price', 'rate', 'stock')] == [9.5, 0.3, 25000]), row(24))
    check('格里照原来的写法', until(lambda: [text(24, k) for k in ('price', 'rate', 'stock')] == ['9.50', '30.0%', '2.50万']), [text(24, k) for k in ('price', 'rate', 'stock')])
    cell(24, 'stock').click(); pg.keyboard.press('Shift+Tab')
    check('Shift＋Tab 往回一格', at() == ['[24]rate', '30'], at())
    pg.keyboard.press('Escape'); cell(24, 'story').click(); pg.keyboard.press('Tab')
    check('一行改到头，Tab 接着下一行的第一格', until(lambda: at()[0] == '[23]state' and at()[1] is not None), at())
    pg.keyboard.press('Escape')

    print('三、键盘')
    n = len(sent); cell(23, 'qty').focus(); pg.keyboard.press('ArrowDown')
    down = at(); pg.keyboard.press('ArrowRight'); right = at(); pg.keyboard.press('ArrowLeft'); pg.keyboard.press('ArrowLeft')
    check('方向键只在能改的格之间走', [down, right, at()] == [['[22]qty', None], ['[22]price', None], ['[22]state', None]], [down, right, at()])
    pg.keyboard.press('ArrowRight'); type_and('77')
    check('数字列选中就能打，第一个数字不丢', saved(22, 'qty', 77), row(22)['qty'])
    cell(22, 'memo').focus(); pg.keyboard.type('n')
    check('文字列直接打字不开始（拼音的头一个字母会漏进来）', editors() == 0)
    pg.keyboard.press('Enter'); check('按回车开始改', at() == ['[22]memo', '备注 22'], at())
    type_and('键盘改的'); check('……再按回车就存', saved(22, 'memo', '键盘改的') and len(sent) == n + 2, sent[n:])
    pg.keyboard.press('F2'); check('F2 也能开始改', at() == ['[22]memo', '键盘改的'], at()); pg.keyboard.press('Escape')
    pg.set_viewport_size({'width': 1093, 'height': 614}); cell(22, 'stock').focus(); behind = []
    for _ in range(5):
        pg.keyboard.press('ArrowRight'); r = pg.evaluate("() => { const a = document.activeElement; return [a.dataset.col, Math.round(a.getBoundingClientRect().right - a.parentElement.lastElementChild.getBoundingClientRect().left)]; }")
        if r[1] > 1: behind.append(r)
    check('窗口窄、操作列钉在右边：方向键走到的格都露在外面', at() == ['[22]story', None] and behind == [], [at(), behind]); pg.set_viewport_size({'width': 1366, 'height': 768})

    print('四、不存的、改不了的')
    n = len(sent); cell(23, 'memo').click(); type_and('改到一半', 'Escape')
    check('Esc：原样，一次都不发', text(23, 'memo') == '备注 23' and editors() == 0 and at() == ['[23]memo', None], [text(23, 'memo'), at()])
    cell(23, 'memo').click(); pg.keyboard.press('Enter'); cell(23, 'qty').click(); pg.get_by_role('heading', name='合成改格').click()
    check('没改过就回车、点别处：一次都不发', editors() == 0 and len(sent) == n, sent[n:])
    for t, i, what in ((0, 0, '主键列'), (0, 1, '没声明的列'), (1, 2, '没声明 editable 的表')):
        pg.locator('.wm-bb-table').nth(t).locator('tbody tr[data-row-key]').nth(1).get_by_text(['23', '合成货品 23', '23'][i], exact=True).first.click()
        check(f'{what}：点了没反应', editors() == 0)
    cell(23, 'memo').scroll_into_view_if_needed(); box = cell(23, 'memo').bounding_box(); y = box['y'] + box['height'] / 2
    pg.mouse.move(box['x'] + 12, y); pg.mouse.down(); pg.mouse.move(box['x'] + 50, y, steps=4); pg.mouse.up(); picked = pg.evaluate('() => getSelection().toString()')
    check('按住拖着选字：选得中，不当成要改', len(picked) >= 1 and picked in '备注 23' and editors() == 0, [picked, editors()])
    pg.mouse.click(box['x'] + 30, y); check('……字还选着，再点一下就是要改', at() == ['[23]memo', '备注 23'], at()); pg.keyboard.press('Escape'); until(lambda: editors() == 0)
    for col, sign in (('memo', '备注 23'), ('state', None), ('due', None)):
        cell(23, col).dblclick(); pg.wait_for_timeout(500)
        check(f'习惯双击的人：{dict(memo="文字", state="下拉", due="日期")[col]}格打开以后不会又合上', editors() == 1 and (sign is None or at() == ['[23]' + col, sign]), [editors(), at()]); pg.keyboard.press('Escape'); until(lambda: editors() == 0)
    check('……这样点开又退出，一次都不发', len(sent) == n, sent[n:])

    print('五、选着存的')
    cell(23, 'state').click(); pg.locator('.ant-select-item-option', has_text='已完成').click()
    check('取值表：选了就存，标签跟着换', saved(23, 'state', 'done') and until(lambda: text(23, 'state') == '已完成'), row(23)['state'])
    cell(23, 'urgent').click(); pg.locator('.ant-select-item-option-active', has_text='否').wait_for(); pg.wait_for_timeout(100); pg.keyboard.press('ArrowDown'); pg.keyboard.press('Enter')
    check('是／否：用键盘也能选', saved(23, 'urgent', True) and until(lambda: text(23, 'urgent') == '是'), row(23)['urgent'])
    cell(23, 'due').click(); pg.locator('.ant-picker-cell[title="2026-12-25"]').click()
    check('日期：点了就存', saved(23, 'due', '2026-12-25') and until(lambda: text(23, 'due') == '2026-12-25'), row(23)['due'])
    cell(23, 'due').click(); pg.locator('.ant-picker-dropdown').last.wait_for(); pg.keyboard.press('ControlOrMeta+a'); type_and('2026-12-26')
    check('日期：手打、回车也存，焦点回到这一格', saved(23, 'due', '2026-12-26') and at() == ['[23]due', None], [row(23)['due'], at()])
    cell(23, 'seen').click(); pg.locator('.ant-picker-cell[title="2026-12-25"]').click(); pg.locator('.ant-picker-ok button').click()
    check('时间：选好点确定就存，焦点回到这一格', saved(23, 'seen', '2026-12-25T02:00:00.000Z') and at() == ['[23]seen', None], [row(23)['seen'], at()])
    n = len(sent); quick = lambda name: pg.locator('.ant-picker-dropdown:visible .ant-picker-presets li', has_text=name)
    cell(18, 'due').click(); quick('明天').click(); day = pg.evaluate("() => { const d = new Date(Date.now() + 864e5); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((x) => String(x).padStart(2, '0')).join('-'); }")
    check('日期：点一下「明天」就存，焦点回到这一格', saved(18, 'due', day) and at() == ['[18]due', None], [row(18)['due'], day, at()])
    cell(18, 'seen').click(); quick('现在').click(); late = lambda: abs(pg.evaluate('(t) => Date.now() - Date.parse(t)', row(18)['seen'])) < 60000
    check('时间：点一下「现在」就存，不用再点确定；两样各发一次', until(late) and until(lambda: at() == ['[18]seen', None]) and len(sent) == n + 2, [row(18)['seen'], at(), sent[n:]])
    cell(22, 'due').click(); pg.locator('.ant-picker-dropdown').last.wait_for(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.type('2026-12-28'); pg.get_by_role('heading', name='合成改格').click()
    check('日期手打完去点别处：存上，框收了', saved(22, 'due', '2026-12-28') and editors() == 0, [row(22)['due'], at()])
    cell(21, 'due').click(); pg.locator('.ant-picker-dropdown').last.wait_for(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.type('2026-12-30'); cell(20, 'memo').click()
    check('……直接点别的格也存上，那一格打开', saved(21, 'due', '2026-12-30') and at() == ['[20]memo', '备注 20'] and editors() == 1, [row(21)['due'], at()]); pg.keyboard.press('Escape')
    cell(21, 'seen').click(); pg.locator('.ant-picker-cell[title="2026-12-27"]').click(); cell(20, 'memo').click()
    check('时间：点了一天、没点确定就去点别的格，也存上，那一格打开', saved(21, 'seen', '2026-12-27T02:00:00.000Z') and at() == ['[20]memo', '备注 20'], [row(21)['seen'], at()]); pg.keyboard.press('Escape')
    n = len(sent); cell(22, 'seen').click(); pg.locator('.ant-picker-cell[title="2026-12-25"]').click(); pg.keyboard.press('Escape')
    check('……点了一天又按 Esc：不存', until(lambda: editors() == 0) and len(sent) == n, sent[n:])
    cell(22, 'state').click(); pg.locator('.ant-select-item-option').first.wait_for(); cell(20, 'memo').click()
    check('下拉开着，直接点别的格：那一格打开', until(lambda: at() == ['[20]memo', '备注 20'] and editors() == 1), at()); pg.keyboard.press('Escape')
    cell(22, 'due').click(); pg.locator('.ant-picker-dropdown').last.wait_for(); pg.keyboard.press('ControlOrMeta+a'); pg.keyboard.type('2026-12-29'); pg.keyboard.press('Tab')
    check('日期打完按 Tab：存上，接着改下一格', saved(22, 'due', '2026-12-29') and at()[0] == '[22]seen' and editors() == 1, [row(22)['due'], at()]); pg.keyboard.press('Escape'); until(lambda: editors() == 0)
    n = len(sent); cell(23, 'state').click(); pg.locator('.ant-select-item-option').first.wait_for(); pg.keyboard.press('Escape')
    check('下拉按 Esc：不存', until(lambda: editors() == 0) and len(sent) == n, sent[n:])
    cell(23, 'state').click(); pg.locator('.wm-bb-cell-box').hover(); pg.locator('.wm-bb-cell-box .ant-select-clear').click()
    check('不必填的能清空', saved(23, 'state', None) and until(lambda: text(23, 'state') == '-'), [row(23)['state'], text(23, 'state')])
    cell(21, 'story').scroll_into_view_if_needed(); heads = pg.evaluate(SIZES); cell(21, 'story').click()
    check('多行文字：出多行的框，列宽不动', pg.evaluate("() => document.activeElement.tagName") == 'TEXTAREA' and pg.evaluate(SIZES) == heads, [heads, pg.evaluate(SIZES)])
    wide = pg.evaluate("() => { const a = document.activeElement.getBoundingClientRect(), t = document.activeElement.closest('.ant-table').getBoundingClientRect(); return [Math.round(a.width), a.right <= t.right]; }")
    check('……窄列也给够宽，靠右的列不伸出表外', wide == [280, True], wide)
    shot('2-multiline'); pg.keyboard.press('Enter'); pg.keyboard.type('第三行'); pg.keyboard.press('Control+Enter')
    check('……光标在末尾，打字不会盖掉整段；回车是换行，Ctrl＋回车才存', saved(21, 'story', '第一行\n第二行\n第三行'), row(21)['story'])

    print('六、填得不合要求；拼音')
    n = len(sent); cell(20, 'memo').click(); pg.keyboard.press('Backspace'); pg.keyboard.press('Enter')
    check('必填的清空了：说要填，还在原处，不发', said('请填备注').is_visible() and at() == ['[20]memo', ''] and len(sent) == n, at())
    shot('3-invalid'); cell(20, 'qty').click()
    check('……没改好就去点别的格：回到这一格', until(lambda: at() == ['[20]memo', '']), at())
    type_and('改好了'); check('……改好就能存', saved(20, 'memo', '改好了') and editors() == 0, row(20)['memo'])
    n = len(sent); cell(20, 'qty').click(); type_and('12a')
    check('数字列填了字：说要是数字，不发', said('数量要是数字').is_visible() and len(sent) == n); pg.keyboard.press('Escape')
    check('……Esc 就算了', text(20, 'qty') == '20' and editors() == 0)
    cell(19, 'memo').click(); pg.keyboard.press('Backspace'); cdp = ctx.new_cdp_session(pg)
    cdp.send('Input.imeSetComposition', {'text': 'nihao', 'selectionStart': 5, 'selectionEnd': 5})
    cdp.send('Input.dispatchKeyEvent', {'type': 'rawKeyDown', 'windowsVirtualKeyCode': 229, 'key': 'Enter', 'code': 'Enter'}); pg.wait_for_timeout(150)
    check('拼音还没选完时按回车：不存、框还在', editors() == 1 and len(sent) == n, sent[n:])
    cdp.send('Input.insertText', {'text': '你好'}); pg.keyboard.press('Enter')
    check('……选完再按回车才存', saved(19, 'memo', '你好'), row(19)['memo'])

    print('七、正在改的时候别人在写')
    new = {k: v for k, v in row(24).items()}
    cell(22, 'qty').click(); pg.keyboard.type('55'); api('/datasets/orders/rows?op=append', [{**new, 'id': 25, 'item': '合成货品 25'}]); api('/datasets/other/rows?op=append', [{'id': 1}])
    cell(25, 'qty').wait_for(timeout=15000)
    check('页面自己刷新了，上面多了一行：填的字还在，还在原来那一行', at() == ['[22]qty', '55'], at())
    pg.keyboard.press('Enter'); check('……照常存上，存的是这一行', saved(22, 'qty', 55) and row(23)['qty'] == 23, [row(22)['qty'], row(23)['qty']])
    api('/datasets/orders/rows?op=upsert', [{**row(24), 'qty': 43}])
    check('我存过的那一格，别人后来又改了：显示别人改的', until(lambda: text(24, 'qty') == '43', 15), text(24, 'qty'))
    n = len(sent); cell(16, 'qty').click(); pg.keyboard.type('1'); api('/datasets/orders/rows?op=append', [{**new, 'id': 26, 'item': '合成货品 26'}])
    said('正在改的那一行不在这里了').wait_for(timeout=15000)
    check('这一行被挤到下一页：说一声没存，不发', len(sent) == n and row(16)['qty'] == 16 and editors() == 0)

    print('八、没存上')
    cell(21, 'memo').click(); pg.keyboard.type('我改的'); api('/datasets/orders/rows?op=upsert', [{**row(21), 'memo': '别人改的'}]); pg.keyboard.press('Enter')
    said('这一格刚刚有变化').wait_for()
    check('别人刚改过这一格：不覆盖，格里换成最新的', row(21)['memo'] == '别人改的' and until(lambda: text(21, 'memo') == '别人改的'), [row(21)['memo'], text(21, 'memo')])
    cell(21, 'memo').click(); type_and('看过再改'); check('……看过再改一次就能存', saved(21, 'memo', '看过再改'), row(21)['memo'])
    pg.route('**/table/cell', lambda r: r.abort()); cell(20, 'qty').click(); type_and('66'); said('网络或服务暂时不通').wait_for()
    check('断网：格里退回原来的数，说没存上', text(20, 'qty') == '20' and row(20)['qty'] == 20, text(20, 'qty'))
    shot('4-offline'); pg.unroute('**/table/cell'); pg.get_by_role('button', name='再试一次').click()
    check('……点「再试一次」就存上，不用重填', saved(20, 'qty', 66) and until(lambda: text(20, 'qty') == '66') and pg.get_by_role('button', name='再试一次').count() == 0, row(20)['qty'])
    def slow(r): pg.wait_for_timeout(600); r.abort()
    pg.route('**/table/cell', slow); cell(20, 'price').click(); pg.keyboard.type('1'); pg.locator('.ant-pagination-item-2').first.click()
    said('单价没存上').wait_for(); check('改完就翻了页、没存上：在页面顶上说，不悄悄过去', row(20)['price'] == 14.75, row(20)['price'])
    pg.unroute('**/table/cell'); pg.locator('.ant-pagination-item-1').first.click(); cell(20, 'qty').wait_for()
    def lost(r): r.fetch(); r.abort()
    pg.route('**/table/cell', lost); cell(20, 'qty').click(); type_and('67'); pg.get_by_role('button', name='再试一次').wait_for()
    pg.unroute('**/table/cell'); pg.get_by_role('button', name='再试一次').click()
    check('其实存上了、应答丢了：再试一次算存上，不说成被别人改过', until(lambda: text(20, 'qty') == '67' and cell(20, 'qty').locator('.wm-bb-cell-saved').count() == 1) and pg.locator('.wm-bb-cell-why').count() == 0, text(20, 'qty'))
    pg.route('**/table/cell', lambda r: r.fulfill(status=403, content_type='application/json', body='{"error":"forbidden"}')); cell(20, 'qty').click(); type_and('68')
    said('你没有改这张表的权限').wait_for()
    check('没权限：说一声，整张表退回只看', until(lambda: pg.locator('td[data-col]').count() == 0 and pg.locator('.wm-bb-editable').count() == 0) and row(20)['qty'] == 67)
    pg.unroute('**/table/cell')

    print('九、看得到、不能交的人')
    pg2 = ctx.new_page(); pg2.on('pageerror', lambda e: errors.append(str(e)))
    def view_only(r):
        got = r.fetch(); body = got.json()
        for x in body.get('blocks', []):
            if x.get('type') == 'table': x['can_submit'] = False
        r.fulfill(response=got, json=body)
    pg2.route('**/render*', view_only); pg2.goto(f"{M}/use/{cfg['card']}"); pg2.get_by_text('合成货品 22').first.wait_for()
    pg2.locator('tbody tr[data-row-key]').nth(1).locator('td').nth(3).click()
    check('没有铅笔，点了没反应', pg2.locator('.wm-bb-editable').count() == 0 and pg2.locator('.wm-bb-cell-box').count() == 0)
    check('页面没有脚本错误', errors == [], errors[:3])
    b.close()

print(f'\nbench-cell-edit-browser: {ok} passed / {fail} failed')
sys.exit(1 if fail else 0)
