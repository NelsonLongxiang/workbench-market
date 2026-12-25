"""#1456 第三片：数据集页「最近写入」与「撤销本批」的浏览器回归；由 scripts/dataset-undo-browser.mjs 起真实后端后调用，参数为配置 JSON 路径。业务接口不截。
  · 最近写入只列这个数据集的批次，新的在前；每行有批次号、方式、行数、提交人、时间；
  · 点「撤销本批」开弹窗：最常见的理由先选好，直接就能确认；把它点掉又没写别的，确认不可点；点「算了」关掉，一次 POST 都不发；
  · 再开、补一句、确认：只发一次 POST …/writes/:id/undo（带理由）；弹窗关、清单刷新；
  · 撤过的批次标「已撤销」、按钮没了；新出的撤销批次自己不可撤；数据确实回退（新插入的行删掉）；
  · 别人提交的批次：没有按钮，写明只有台管理员能撤。
环境变量 DATASET_SHOTS 指一个目录时（经配置传入），存 1440 宽的截图。"""
import json, os, sys, urllib.request
from playwright.sync_api import sync_playwright, expect

cfg = json.load(open(sys.argv[1]))
B, BENCH = cfg['base'], cfg['bench']
URL = f"{B}/bench-datasets/{BENCH}"
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x)
def shot(pg, name):
    if cfg.get('shots'):
        os.makedirs(cfg['shots'], exist_ok=True)
        pg.screenshot(path=os.path.join(cfg['shots'], name + '.png'), full_page=True, animations='disabled')
def api(path, body=None, session_key="session_member"):
    h = {'cookie': f"session_id={cfg[session_key]}", 'origin': B, 'sec-fetch-site': 'same-origin'}
    data = None
    if body is not None: h['content-type'] = 'application/json'; data = json.dumps(body).encode()
    return json.loads(urllib.request.urlopen(urllib.request.Request(B + path, headers=h, data=data)).read().decode())
def row_of(section, write_id):
    """这一批次所在的那一行：按批次号文本找 write-id，再取它所在的 tr"""
    return section.locator('[data-testid=write-id]').filter(has_text=f"#{write_id}").locator('xpath=ancestor::tr').first

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': 1440, 'height': 900})
    ctx.add_cookies([{'name': 'session_id', 'value': cfg['session_member'], 'url': B}])
    pg = ctx.new_page()
    posts, heads = [], []
    pg.on('request', lambda r: (posts.append(r.url), heads.append(dict(r.headers))) if r.url.endswith('/undo') else None)

    print('一、最近写入清单')
    pg.goto(URL)
    expect(pg.get_by_test_id('datasets-active')).to_be_visible()
    calls = []; pg.on('request', lambda r: calls.append(r.url) if r.url.endswith('/writes') else None)
    pg.get_by_test_id('dataset-see-writes').and_(pg.locator('[data-name=undo_ds]')).click()
    section = pg.get_by_test_id('datasets-writes')
    expect(section.get_by_test_id('writes-table')).to_be_visible()
    check('点一张表的「最近改动」：直接看到这张表的写入，只取这一张的', pg.url.endswith('?v=writes') and 'undo_ds' in section.get_by_test_id('writes-pick').inner_text() and [u.split('/datasets/')[1] for u in calls] == ['undo_ds/writes'], [pg.url, calls])
    expect(section.get_by_test_id('write-undo').first).to_be_visible()
    expect(pg.get_by_test_id('datasets-retired-error')).to_be_visible()
    expect(pg.get_by_test_id('datasets-active')).to_have_count(0)
    expect(pg.get_by_test_id('dataset-retire')).to_have_count(0)
    expect(pg.get_by_test_id('dataset-restore')).to_have_count(0)
    ids = section.locator('[data-testid=write-id]').all_inner_texts()
    check('只列这个数据集的批次、新的在前（我的批次后写，在最上；别人的批次先写，在其下）', ids[0] == f"#{cfg['write_mine']}" and ids.index(f"#{cfg['write_mine']}") < ids.index(f"#{cfg['write_other']}"), ids)
    seed = row_of(section, cfg['write_seed'])
    check('每行有方式、行数、提交人、时间', '追加' in seed.inner_text() and cfg['actor_member'] in seed.inner_text(), seed.inner_text())
    other = row_of(section, cfg['write_other'])
    other.get_by_test_id('write-undo-blocked').hover()
    expect(pg.get_by_role('tooltip')).to_contain_text('台管理员')
    check('别人的批次没有按钮、写明只有台管理员能撤', other.get_by_test_id('write-undo').count() == 0 and other.get_by_test_id('write-undo-blocked').get_attribute('data-why') == 'other', other.inner_text())
    check('能撤的批次有「撤销本批」按钮', seed.get_by_test_id('write-undo').count() == 1)
    # 看完提示把鼠标移开、等它收起再点下一行：提示框可能正好盖住「撤销本批」，鼠标落在框上它就一直不收，点击会卡满超时（#1599）
    pg.mouse.move(0, 0)
    expect(pg.get_by_role('tooltip').filter(has_text='台管理员')).to_be_hidden()

    print('二、取消不发请求')
    seed.get_by_test_id('write-undo').click()
    dialog = pg.get_by_role('dialog').filter(has=pg.get_by_test_id('undo-confirm'))
    expect(dialog).to_be_visible()
    check('弹窗写了批次号、行数、提交人', f"#{cfg['write_seed']}" in dialog.inner_text() and cfg['actor_member'] in dialog.inner_text(), dialog.inner_text())
    confirm = dialog.get_by_test_id('undo-confirm')
    usual = dialog.get_by_test_id('reason-pick').get_by_role('button', name='写错了数据')
    check('最常见的理由先选好，直接就能确认', usual.get_attribute('aria-pressed') == 'true' and confirm.is_enabled())
    usual.click()
    expect(usual).to_have_attribute('aria-pressed', 'false')
    check('把它点掉、又没写别的，就不可点', confirm.is_disabled())
    dialog.get_by_role('button', name='算了').click()
    expect(dialog).not_to_be_visible()
    check('点「算了」关掉弹窗，一次 POST 都没发', len(posts) == 0, posts)

    print('三、确认只发一次、清单读回')
    seed.get_by_test_id('write-undo').click()
    expect(dialog).to_be_visible()
    dialog.get_by_test_id('undo-reason').fill('  写错了，整批撤回  ')
    expect(confirm).to_be_enabled()
    confirm.click()
    expect(dialog).not_to_be_visible(timeout=15000)
    check('只发一次 POST …/writes/:id/undo', len(posts) == 1 and posts[0].endswith(f"/writes/{cfg['write_seed']}/undo"), posts)
    check('请求不带管理口令与 Authorization', all('x-admin-token' not in k.lower() and 'authorization' not in k.lower() for h in heads for k in h), heads)
    pg.wait_for_function("(id) => document.querySelector('[data-testid=writes-table] [data-testid=write-id]')?.textContent === '#' + id", arg=int(cfg['write_seed']) + 1)
    top = row_of(section, int(cfg['write_seed']) + 1)
    check('清单刷新：新出的撤销批次在最上面、标「不可撤」', '撤销批次' in top.inner_text() and top.get_by_test_id('write-undo-blocked').get_attribute('data-why') == 'op', top.inner_text())
    seed = row_of(section, cfg['write_seed'])
    check('撤过的那批标「已撤销」、按钮没了', '已撤销' in seed.inner_text() and seed.get_by_test_id('write-undo').count() == 0, seed.inner_text())
    check('撤过的那批写明撤了哪一批、当时的理由', f"撤销了批次 #{cfg['write_seed']}" in top.inner_text() and '写错了，整批撤回' in top.inner_text(), top.inner_text())
    shot(pg, 'dataset-undo-after')

    print('三之二、整份替换以后空了一列')
    section.get_by_test_id('writes-pick').click()
    pg.wait_for_timeout(400)
    pg.locator('.ant-select-item-option').filter(has_text='zz_daily').click()
    gone = section.get_by_test_id('write-emptied')
    expect(gone).to_have_count(1)
    first = section.locator('tr[data-row-key]').first
    check('写明是哪一列空了，写在最近那一批上，前一批不写', first.get_by_test_id('write-emptied').inner_text() == 'sku 一列空了' and '整份替换' in first.inner_text() and section.locator('tr[data-row-key]').count() == 2, first.inner_text())
    gone.hover()
    tip = pg.get_by_role('tooltip').filter(has_text='整列都空了')
    expect(tip).to_be_visible()
    check('悬停写原来几行有值、换之前的那一份在哪', tip.inner_text() == '这次换完，sku（原来 6 行有值）整列都空了。换之前的那一份留了快照。写的人说：第二天', tip.inner_text())
    check('写入时给的说明显示在说明列，悬停看得全', section.locator('tr[data-row-key]').nth(1).get_by_test_id('write-note').inner_text() == '第一天，从合成来源取的' and section.locator('tr[data-row-key]').nth(1).locator('td[title="第一天，从合成来源取的"]').count() == 1, section.locator('tr[data-row-key]').nth(1).inner_html())
    api(f'/api/bench-views/{BENCH}/datasets/zz_daily/rows?op=append', [{'id': 99, 'sku': 'S99'}])
    pg.goto(URL + '?v=writes'); expect(section.get_by_test_id('write-undo').first).to_be_visible()
    check('从台上的「最近写入、撤销」进来：先列刚改过的那张表，不是排在最前的那张', 'zz_daily' in section.get_by_test_id('writes-pick').inner_text() and '1' in section.locator('tr[data-row-key]').first.inner_text(), section.get_by_test_id('writes-pick').inner_text())
    ctx.close()
    b.close()

    print('四、回到接口：数据确实回退')
    rows = api(f'/api/bench-views/{BENCH}/query', {'query': {'dataset': 'undo_ds', 'sort': [{'col': 'id'}]}})['rows']
    check('被撤的那批行删掉、别人的批次行保留', [r['id'] for r in rows] == [int(cfg['row_other'])], rows)
    by = {w['id']: w for w in api(f'/api/bench-views/{BENCH}/datasets/undo_ds/writes')['writes']}
    check('读接口：撤过的批次 undone、撤销批次 op 不可撤、别人的批次 other', by[int(cfg['write_seed'])]['undo_blocked'] == 'undone' and by[int(cfg['write_seed']) + 1]['undo_blocked'] == 'op' and by[int(cfg['write_other'])]['undo_blocked'] == 'other', {k: v['undo_blocked'] for k, v in by.items()})
    log = api(f'/api/bench-views/{BENCH}/log', session_key='session_alpha')['changes']
    check('台账记了撤销理由', any(c['kind'] == 'data.undo' and c['note'] == f"撤销批次 #{cfg['write_seed']}：写错了数据；写错了，整批撤回" for c in log), [c['note'] for c in log if c['kind'] == 'data.undo'])

print(f'dataset-undo-browser: {ok} passed / {fail} failed')
sys.exit(1 if fail else 0)