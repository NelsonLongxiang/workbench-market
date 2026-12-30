# -*- coding: utf-8 -*-
"""会话里写着的文件，点一下在旁边看（只给市场属主）浏览器回归；合成实例和假节点由 scripts/sessions-browser.mjs 起：
     node scripts/sessions-browser.mjs scripts/session-file-browser.py
  · 链接、反引号里、光写着的名字、贴着的图都点得开；命令、网址不算；
  · 没开通的写明，去那台点了「允许」，刚才点的那个自己打开；文件夹外面、它亲手交的那个，头一次点到才另要一份；它想的、不是亲口交的不去要；
  · 它用交付工具交出来的，那一轮下面一张一张摆着（官方的卡片），点了在旁边看；回话里只写了名字的，认成交出来的那一个；
  · 图、md（旁边的图、链到的另一个文件、返回）、网页（带旁边的样式和脚本）、表（几张工作表、国标码的 csv）、PDF、代码（从第几行看起）都画得出来，没有下载；挤成一行的 JSON 排开了看，太长的一行截短，都写明；
  · 网页关在框里：坏网页往外一样都发不出去，碰不到市场，跳不走；
  · 没看成的各写一句为什么、给一个能点的；取得慢的写着取到多少，断了的不当成整个；「重新读取文件」读到的是新的；
  · 点的那一句留在原处，打了一半的字、光标、清单滚到哪都还在；换会话自己关；能拖宽窄、能全屏；
  · 两档桌面视口浅色深色都点得中、看得清、不横着滚；普通员工直接打接口也不给。"""
import base64, http.server, io, json, socket, socketserver, struct, sys, threading, time, traceback, urllib.parse, urllib.request, zipfile, zlib
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both

cfg = json.load(open(sys.argv[1]))
M, JIA, YI = cfg['base'], cfg['sites']['甲'], cfg['sites']['乙']
SMALL = open('scripts/lib/mouse-targets.js', encoding='utf-8').read()
ok = fail = 0
def check(n, c, x=''):
    global ok, fail
    if c: ok += 1; print('  ✓', n)
    else: fail += 1; print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])
def ctl(**k): return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))
def until(pg, test, ms=6000):
    for _ in range(ms // 100):
        if test(): return True
        pg.wait_for_timeout(100)
    return bool(test())

# —— 合成的文件 ——
def png(w, h, *bars):
    """白底上几根柱子：(左, 右, 高, 颜色)"""
    rows = [bytearray(b'\xff' * (w * 3)) for _ in range(h)]
    for left, right, tall, colour in bars:
        for y in range(h - tall, h): rows[y][left * 3:right * 3] = bytes(colour) * (right - left)
    part = lambda tag, data: struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))
    return b'\x89PNG\r\n\x1a\n' + part(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + part(b'IDAT', zlib.compress(b''.join(b'\0' + bytes(r) for r in rows))) + part(b'IEND', b'')
def xlsx(**sheets):
    """一张工作表几行字。没写平常的行高，有的工具存出来就是这样"""
    ns, rel, head, out, n = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', '<?xml version="1.0" encoding="UTF-8"?>', io.BytesIO(), range(1, len(sheets) + 1)
    kind, pack = 'application/vnd.openxmlformats-officedocument.spreadsheetml', 'http://schemas.openxmlformats.org/package/2006'
    cell = lambda at, v: f'<c r="{at}"><v>{v}</v></c>' if isinstance(v, (int, float)) else f'<c r="{at}" t="inlineStr"><is><t>{v}</t></is></c>'
    with zipfile.ZipFile(out, 'w') as z:
        z.writestr('[Content_Types].xml', f'{head}<Types xmlns="{pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="{kind}.sheet.main+xml"/>' + ''.join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="{kind}.worksheet+xml"/>' for i in n) + '</Types>')
        z.writestr('_rels/.rels', f'{head}<Relationships xmlns="{pack}/relationships"><Relationship Id="r1" Type="{rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        z.writestr('xl/workbook.xml', f'{head}<workbook xmlns="{ns}" xmlns:r="{rel}"><sheets>' + ''.join(f'<sheet name="{name}" sheetId="{i}" r:id="r{i}"/>' for i, name in zip(n, sheets)) + '</sheets></workbook>')
        z.writestr('xl/_rels/workbook.xml.rels', f'{head}<Relationships xmlns="{pack}/relationships">' + ''.join(f'<Relationship Id="r{i}" Type="{rel}/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in n) + '</Relationships>')
        for i, rows in zip(n, sheets.values()): z.writestr(f'xl/worksheets/sheet{i}.xml', f'{head}<worksheet xmlns="{ns}"><sheetData>' + ''.join(f'<row r="{r}">' + ''.join(cell(f'{"ABCDEF"[c]}{r}', v) for c, v in enumerate(row)) + '</row>' for r, row in enumerate(rows, 1)) + '</sheetData></worksheet>')
    return out.getvalue()
def pdf(*lines):
    text = b'BT /F1 22 Tf 60 720 Td ' + b' 0 -34 Td '.join(b'(' + x.encode() + b') Tj' for x in lines) + b' ET'; out, at = b'%PDF-1.4\n', []
    for i, part in enumerate([b'<</Type/Catalog/Pages 2 0 R>>', b'<</Type/Pages/Kids[3 0 R]/Count 1>>', b'<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>', b'<</Length %d>>stream\n%s\nendstream' % (len(text), text), b'<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'], 1):
        at.append(len(out)); out += b'%d 0 obj\n%s\nendobj\n' % (i, part)
    return out + b'xref\n0 6\n0000000000 65535 f \n' + b''.join(b'%010d 00000 n \n' % a for a in at) + b'trailer<</Size 6/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n' % len(out)
raw = lambda data, **more: {'data': base64.b64encode(data).decode(), **more}

class ExtHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def do_GET(self):
        if self.path == '/embed':
            body = b'<!doctype html><meta charset="utf-8"><body style="margin:0;padding:8px"><h3 id="emb">EMBED_OK</h3></body>'
            self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8'); self.end_headers(); self.wfile.write(body)
        elif self.path == '/ext-page':
            body = b'<!doctype html><meta charset="utf-8"><body><h1>EXT_TAB_OK</h1></body>'
            self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8'); self.end_headers(); self.wfile.write(body)
        elif self.path == '/ext.png':
            self.send_response(200); self.send_header('Content-Type', 'image/png'); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); self.wfile.write(png(80, 40, (10, 70, 30, (24, 143, 122))))
        elif self.path == '/data.json':
            body = json.dumps({'ok': True, 'tag': 'EXT_JSON_OK'}).encode()
            self.send_response(200); self.send_header('Content-Type', 'application/json; charset=utf-8'); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); self.wfile.write(body)
        else:
            self.send_response(404); self.end_headers()

ext_srv = socketserver.TCPServer(('127.0.0.1', 0), ExtHandler)
EXT = f'http://127.0.0.1:{ext_srv.server_address[1]}'
threading.Thread(target=ext_srv.serve_forever, daemon=True).start()

BAD = '''<!doctype html><html><head><meta charset="utf-8"><title>坏网页</title></head><body><h1>坏网页</h1>
<iframe src="MARKET/"></iframe>
<script>
const got = [], tries = {
  '市场的me': () => fetch('MARKET/api/me', { credentials: 'include' }), '市场的接口': () => fetch('MARKET/api/auth/me', { credentials: 'include' }),
  '市场会话': () => fetch('MARKET/api/node-sessions', { credentials: 'include' }),
  '市场写接口': () => fetch('MARKET/api/node-sessions/rename', { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ node: 'a', session: 'b', name: 'x', request_id: 'r1', own: true }) }),
  'XHR': () => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.onload = ok; x.onerror = no; x.open('GET', 'MARKET/api/node-sessions'); x.send(); }),
  '市场的页面': () => parent.document.title + top.document.title, '市场存的东西': () => localStorage.length + sessionStorage.length, 'cookie': () => document.cookie, '市场在哪一页': () => top.location.href,
  '换走市场': () => { top.location = 'EXT/ext-page'; return 'ok'; },
  'Worker': () => new Promise((ok, no) => { const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)']))); w.onmessage = ok; w.onerror = no; }), '服务线程': () => navigator.serviceWorker.register('MARKET/sw.js'),
};
(async () => {
  for (const [name, run] of Object.entries(tries)) { try { await run(); got.push(name); } catch {} }
  try { parent.postMessage({ type: 'wm', reload: true }, '*'); } catch {}
  document.body.dataset.got = 'done:' + got.join('、');
  setTimeout(() => { for (const go of [() => { top.location = 'EXT/ext-page'; }, () => { top.location.href = 'MARKET/settings'; }]) try { go(); } catch {} }, 300);
})();
</script></body></html>'''.replace('EXT', EXT).replace('MARKET', M)
REPORT = '''---
owner: 夜班
---
# 三号泵停机报告

今晚 20:00 停机，**先查对中**，再定换不换轴承。

| 日期 | 振动 | 温度 | 谁测的 | 备注 |
| --- | ---: | ---: | --- | --- |
| 12-23 | 3.6 | 61 | 夜班 | 联轴器侧有轻微异响，靠近基座 |
| 12-24 | 4.3 | 67 | 白班 | 比前一天明显 |

![三天的振动](振动趋势.png) ![站外的](https://img.synthetic.invalid/a.png)

算法在 [趋势脚本](../scripts/trend.py:5)，规程看 [网站](https://docs.synthetic.invalid/rule)。

```sh
python3 scripts/trend.py
```
'''
PAGE = f'<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="样式/report.css"></head><body><h1 id="h">停机报告（网页版）</h1><p id="n">脚本没跑</p><p id="j">等取数</p><img id="ext-img" src="{EXT}/ext.png"><iframe src="{EXT}/embed" style="width:100%;height:50px"></iframe><p><a id="ext-link" href="{EXT}/ext-page">外链</a> · <a id="anchor-link" href="#sec-bottom">锚点</a> · <a id="sib-link" href="停机报告.md">看旁边</a></p><div style="height:900px"></div><section id="sec-bottom"><h2>底部</h2></section><script src="report.js"></script><script>fetch("{EXT}/data.json").then(r=>r.json()).then(d=>{{document.getElementById("j").textContent=d.tag}})</script></body></html>'
CODE = '\n'.join(['# 算三天的趋势', 'import csv, sys', ''] + [f'def step_{i:03d}(rows): return rows[{i}:]' for i in range(4, 301)])
F, OUT, SUM, WIN = '/合成/巡检/', '/合成/别处/月报.md', '/合成/别处/月度汇总.md', 'D:\\合成\\巡检\\交付\\对账.md'
FILES = {F + '交付/停机报告.md': {'text': REPORT}, F + '交付/振动趋势.png': raw(png(720, 360, (120, 220, 90, (120, 178, 170)), (320, 420, 160, (72, 150, 140)), (520, 620, 260, (190, 92, 70)))), F + '交付/停机报告.html': {'text': PAGE}, F + '交付/样式/report.css': {'text': '#h { color: rgb(15, 118, 110) }'},
         F + '交付/report.js': {'text': "document.getElementById('n').textContent = '脚本跑了';"}, F + '交付/读数.xlsx': raw(xlsx(三号泵=[['日期', '振动'], ['12-23', 3.6], ['12-24', 4.3]], 二号泵=[['设备', '振动'], ['二号泵', 2.2]])), F + '交付/读数.csv': raw('测点,振动\n联轴器侧,4.3\n'.encode('gb18030')),
         F + '交付/检修单.pdf': raw(pdf('Pump 3 - work order 0417', 'Check alignment')), F + 'scripts/trend.py': {'text': CODE}, F + '交付/坏网页.html': {'text': BAD}, F + '交付/口令.txt': {'text': 'x', 'sealed': True}, F + '交付/录像.pdf': {'no': [413, 'too-large', {'bytes': 52_428_800, 'most': 20_971_520}]},
         F + '交付/旧表.xls': {'no': [500, 'unreadable', {'why': 'asks'}]}, F + '交付/没人应.md': {'no': [504, 'machine-silent']}, F + '交付/断了.csv': {'text': '测点,振动\n' + '联轴器侧,4.3\n' * 9000, 'pace': [20_000, 20], 'cut': 60_000}, F + '交付/慢表.csv': {'text': '点位,读数\n' + '轴承座,2.1\n' * 9000, 'pace': [18_000, 450]}, OUT: {'text': '# 十二月月报\n\n停机两次。'}, SUM: {'text': '# 月度汇总\n\n两次停机都在里面。'},
         F + '交付/读数.json': {'text': json.dumps({'测点': [{'编号': 1_000_000_000_000_000_001 + i, '振动': i / 10, '备注': '正常'} for i in range(300)]}, ensure_ascii=False, separators=(',', ':'))}, F + '交付/长行.log': {'text': '开始\n' + '泵' * 25_000 + '\n完'}}
# 用交付工具交出来的：头一个在文件夹外面，回话里只写了它的名字
GAVE = [{'path': SUM, 'description': '十二月的汇总，先看它（md）'}, {'path': F + '交付/停机报告.html'}, {'path': F + '交付/读数.xlsx', 'description': '两台泵的读数'}, {'path': F + '交付/振动趋势.png', 'description': '三天的振动'}, {'path': F + '交付/检修单.pdf', 'description': '检修单 0417'}]
DONE = '''三号泵的停机材料都放好了：

1. 报告 `交付/停机报告.md`，网页版在 [停机报告](交付/停机报告.html)
2. 图：交付/振动趋势.png，贴在这里 ![三天的振动](交付/振动趋势.png)
3. 数 `交付/读数.xlsx`、交付/读数.csv
4. 检修单 **交付/检修单.pdf**，算法在 `scripts/trend.py:120`，方案 `交付/方案.docx`

跑一遍用 `python3 scripts/trend.py --pump 3`，规程在 https://docs.synthetic.invalid/rule/3.pdf ，分支写法 `main:docs/a.md` 不是文件。'''
ODD = '还有几样：`交付/没写完.md`、`交付/口令.txt`、`交付/录像.pdf`、`交付/旧表.xls`、`交付/没人应.md`、`交付/断了.csv`、`交付/慢表.csv`、`交付/坏网页.html`、`交付/读数.json`、`交付/长行.log`，十二月的月报另存在 `/合成/别处/月报.md`。'
STORE, NIGHT, STOCK, DESK = '备件领用登记', '夜班交接记录', '备件库存核对', '合同模板校对'   # 甲的 42、41；乙（旧版）的 100；办公室电脑上的一个
AGAIN, ALLOW = ['再打开一次'], ['开通看文件']

def walk(p):
    b = p.chromium.launch(); outside, inner_cookies = [], []
    def page(who, w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        def let(r):
            url = r.request.url
            # 官方的卡片会去问那台主机能不能在本机打开（/api/present…），这里不问
            if not url.startswith((M + '/', JIA + '/__dsh_a2a_nexus/', EXT + '/', 'data:', 'blob:')) or '/api/present' in url: outside.append(url); return r.abort()
            if url.startswith(M + '/api/') and r.request.frame.parent_frame and r.request.headers.get('cookie'): inner_cookies.append(url)
            r.continue_()
        ctx.route('**/*', let)
        pg = ctx.new_page(); pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e))); pg.on('dialog', lambda d: (pg.errors.append('弹窗 ' + d.message), d.dismiss()))
        return pg
    row = lambda pg, name: pg.get_by_test_id('session-row').filter(has=pg.locator('b', has_text=name)).first
    box, pane, inside = lambda pg: pg.locator('[data-composer-input]').first, lambda pg: pg.get_by_test_id('file-pane'), lambda pg: pg.get_by_test_id('file-contents').last
    state, title, about = lambda pg: inside(pg).get_attribute('data-state'), lambda pg: pane(pg).locator('.wm-fp-head h2').inner_text(), lambda pg: inside(pg).locator('.wm-fp-about').inner_text().split('\n')
    said = lambda pg, words: pg.locator('.wm-chat-answer', has_text=words).last
    named = lambda pg, word: pg.locator('.wm-chat-answer button').get_by_text(word, exact=True).last
    why = lambda pg: [inside(pg).get_by_test_id('file-refused').locator('p').inner_text(), inside(pg).get_by_test_id('file-refused').locator('button').all_inner_texts()]
    host = lambda pg, what: inside(pg).locator('.wm-fp-host ' + what)
    high = lambda loc: round(loc.bounding_box()['y'])
    def middle(loc): r = loc.bounding_box(); return r['x'] + r['width'] / 2, r['y'] + r['height'] / 2
    def drag(pg, by):
        """按住文件左边那条边拖：负的往左，拖宽"""
        x, y = middle(pane(pg).get_by_test_id('file-edge')); pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.move(min(x + by, pg.viewport_size['width'] - 20), y, steps=6); pg.mouse.up()
    def at(pg, name):
        row(pg, name).click(); until(pg, lambda: pg.locator('.wm-ss-head h2').all_inner_texts() == [name] and box(pg).count() == 1); pg.wait_for_timeout(300)
    def after(pg):
        """点在写着的字后面，接着打。不按 End：苹果电脑上那是翻到最底；不用 .click()：它会先替人把消息列表滚一截"""
        r = box(pg).bounding_box(); pg.mouse.click(r['x'] + r['width'] - 3, r['y'] + r['height'] - 3)
    def roll(pg, loc):
        """拿滚轮翻到看得见它，跟人一样：程序替他翻的，消息列表还当他跟着最新那句"""
        r = pg.locator('[data-conversation-scroll]').bounding_box(); pg.mouse.move(r['x'] + r['width'] / 2, r['y'] + 40)
        for _ in range(60):
            if r['y'] + 20 < high(loc) < r['y'] + r['height'] / 2: break
            pg.mouse.wheel(0, -60 if high(loc) <= r['y'] + 20 else 60); pg.wait_for_timeout(60)
        pg.wait_for_timeout(300)
    def tap(pg, word, *what):
        """点一个写着的文件（或者一张卡片），等它打开或者写明为什么没有；what：画出来的是哪一样"""
        (named(pg, word) if isinstance(word, str) else word).click(); until(pg, lambda: pane(pg).count() == 1 and state(pg) in ('open', 'refused'), 15_000)
        for one in what: host(pg, one).first.wait_for(timeout=15_000)
    looked = lambda: ctl()['looked']
    ctl(asks=True, files=FILES); ctl(say=[42, 'it', DONE]); ctl(say=[42, 'they', '别的呢？', 'user']); ctl(say=[42, 'it', ODD])
    ctl(say=[42, 'they', '都交给我吧。', 'user']); ctl(say=[42, 'it', '', {'calls': [['gave-1', 'run_code', {'description': '把材料交出来', 'code': 'return present(files)'}]]}]); ctl(say=[42, 'gave', GAVE]); ctl(say=[42, 'back', 'gave-1', '交了 5 个']); ctl(say=[42, 'it', '都交给你了，两次停机都记在 `月度汇总.md` 里。'])
    cards = lambda pg: pg.locator('[data-presented-file]'); card = lambda pg, name: cards(pg).filter(has_text=name).get_by_role('button')
    LINK = f"&s={cfg['talk'][:-2]}42"

    # —— 认得出；没开通的 ——
    pg = page(cfg['owner']); pg.goto(M + '/sessions'); pg.get_by_test_id('session-row').first.wait_for(); at(pg, STORE); node = next(x for x in pg.evaluate("fetch('/api/node-sessions').then((r) => r.json())")['nodes'] if x['url'] == JIA)
    until(pg, lambda: named(pg, '交付/停机报告.md').count() == 1)
    names = said(pg, '停机材料').locator('button').all_inner_texts(); links = [a.get_attribute('href') for a in said(pg, '停机材料').locator('a[href]').all()]
    check('写着的文件都点得开：链接、反引号里、光写着的、贴着的图；命令、网址、别的写法不算', names == ['交付/停机报告.md', '停机报告', '交付/振动趋势.png', '图：三天的振动', '交付/读数.xlsx', '交付/读数.csv', '交付/检修单.pdf', 'scripts/trend.py:120', '交付/方案.docx'] and links == ['https://docs.synthetic.invalid/rule/3.pdf'] and looked() == [], [names, links, looked()])
    box(pg).click(); pg.keyboard.type('先别动三号泵'); tap(pg, '交付/停机报告.md'); no = why(pg); before = looked()
    check('还没开通的：旁边写明，给一个能点的；没去那台要', state(pg) == 'refused' and no == ['这台还没开通看文件，或者收回了。', ALLOW] and before == [] and title(pg) == '停机报告.md', [no, before])
    pane(pg).get_by_test_id('file-allow').click(); rows = pg.get_by_test_id('open-hands-row'); until(pg, lambda: rows.evaluate_all('(all) => all.map((e) => e.dataset.state)') == ['waiting'] * 3); dialog = pg.get_by_role('dialog').inner_text(); start = [x['scope'] for x in ctl()['wanted']]
    with pg.context.expect_page() as other: pg.get_by_test_id('open-hands-go').click()
    its = other.value; its.wait_for_load_state(); its.locator('section', has_text='H8LF-5ZSU').get_by_text('允许').click(); its.wait_for_load_state(); its.close()
    came = until(pg, lambda: pane(pg).count() == 1 and state(pg) == 'open', 12_000); pg.get_by_role('dialog').get_by_role('button', name='先不开').click(); until(pg, lambda: pg.get_by_role('dialog').count() == 0)
    check('小窗写着要的是只能看的那一份；点了「允许」，刚才点的那个自己打开，打了一半的字还在', '开通看文件 · ' in dialog and '看会话文件夹里的文件' in dialog and '只能看，不能改也不能删' in dialog and ['session.files'] in start and not any('session.handed' in x for x in start) and came and box(pg).inner_text() == '先别动三号泵', [dialog, start, came])

    # —— 每一种都画得出来 ——
    host(pg, '[data-document-markdown] table').wait_for(); doc = host(pg, '[data-document-markdown]'); img = doc.locator('img').first; img.scroll_into_view_if_needed(); drawn = until(pg, lambda: img.evaluate('(e) => e.naturalWidth') == 720)
    line, words, asked = about(pg), doc.inner_text(), looked()
    check('md：排好版，旁边的图从那台取来，站外的图只剩一句；大小、几时改的、在哪都写着', drawn and '三号泵停机报告' in words and '（图：站外的）' in words and doc.locator('img').count() == 1 and line[0].startswith(f'{len(REPORT.encode())} B · ') and line[1:] == ['/合成/巡检/交付', '复制路径'], [drawn, words, line])
    first = [x[0:2] for x in asked]; seq = {x[2] for x in asked}
    check('要的时候照它写的路径递，带着写在哪一条里；旁边的图也带着', first == [['files', '交付/停机报告.md'], ['file', '交付/停机报告.md'], ['file', '/合成/巡检/交付/振动趋势.png']] and len(seq) == 1 and seq != {None}, asked)
    n = len(looked()); doc.get_by_text('趋势脚本').click(); until(pg, lambda: title(pg) == 'trend.py' and state(pg) == 'open'); there = until(pg, lambda: host(pg, '[data-code-preview]').count() == 1 and 'def step_005' in host(pg, '[data-code-preview]').inner_text()); more = looked()[n:]; pane(pg).get_by_test_id('file-back').click(); back = until(pg, lambda: title(pg) == '停机报告.md') and doc.is_visible() and pane(pg).get_by_test_id('file-back').count() == 0
    check('点里头写着的另一个文件，接着看那一个；「返回」回来，不用重取', there and [x[1] for x in more] == ['/合成/巡检/scripts/trend.py'] * 2 and back and len(looked()) == n + 2, [there, more, back, looked()[n:]])
    pane(pg).locator('[data-document-viewer-menu]').click(); pg.get_by_role('menuitem', name='纯文本').click(); plain = until(pg, lambda: '| --- |' in host(pg, '').inner_text()); check('换一种看法（纯文本）：看得到原样写着的，不用重取', plain and len(looked()) == n + 2, [plain, looked()[n:]])
    tap(pg, '停机报告', 'iframe'); frame = lambda word: next((f for f in pg.frames if f.parent_frame and f.parent_frame.parent_frame and word in f.evaluate('document.body ? document.body.innerText : ""')), None); ran = until(pg, lambda: frame('脚本跑了') is not None)
    f_html = frame('脚本跑了')
    colour = ran and f_html.evaluate("getComputedStyle(document.getElementById('h')).color"); fence = host(pg, 'iframe').get_attribute('sandbox')
    img_ok = ran and until(pg, lambda: f_html.evaluate("document.getElementById('ext-img').naturalWidth") == 80)
    json_ok = ran and until(pg, lambda: f_html.evaluate("document.getElementById('j').textContent") == 'EXT_JSON_OK')
    emb_ok = ran and until(pg, lambda: any(f.url.startswith(EXT + '/embed') and 'EMBED_OK' in f.evaluate('document.body ? document.body.innerText : ""') for f in pg.frames))
    y0 = f_html.evaluate('window.scrollY') if f_html else 0
    if f_html: f_html.locator('#anchor-link').click()
    anc_ok = ran and until(pg, lambda: f_html.evaluate('window.scrollY') > y0 + 100)
    if f_html: f_html.evaluate('window.scrollTo(0, 0)')
    with pg.context.expect_page() as ext_tab:
        f_html.locator('#ext-link').click()
    et = ext_tab.value; et.wait_for_load_state(); ext_ok = et.url.startswith(EXT + '/ext-page') and 'EXT_TAB_OK' in et.locator('body').inner_text(); et.close()
    f_html.locator('#sib-link').click(); sib_ok = until(pg, lambda: title(pg) == '停机报告.md' and state(pg) == 'open')
    pane(pg).get_by_test_id('file-back').click(); until(pg, lambda: title(pg) == '停机报告.html')
    check('网页：旁边的样式/脚本、联网图片/JSON/嵌页都正常；锚点框内滚、外链新标签开、相对链右边开；无 allow-same-origin/顶层跳转',
          ran and colour == 'rgb(15, 118, 110)' and img_ok and json_ok and emb_ok and anc_ok and ext_ok and sib_ok
          and 'allow-same-origin' not in (fence or '') and 'allow-top-navigation' not in (fence or '') and 'allow-popups' in (fence or '')
          and '该内容被屏蔽了' not in pg.locator('body').inner_text(),
          [ran, colour, img_ok, json_ok, emb_ok, anc_ok, ext_ok, sib_ok, fence])
    tap(pg, '交付/振动趋势.png', 'img'); wide = until(pg, lambda: host(pg, 'img').first.evaluate('(e) => e.naturalWidth') == 720); zoom = host(pg, '[data-document-zoom-controls]'); seen = zoom.is_visible() and zoom.evaluate('(e) => getComputedStyle(e).opacity') == '1'; word = pane(pg).inner_text(); tap(pg, '图：三天的振动'); same = title(pg) == '振动趋势.png'
    check('图：看得到，缩放的按钮一直摆着；贴在话里的那张也点得开', wide and seen and same, [wide, seen, word, same])
    INK = "(e) => { const c = e.getContext('2d').getImageData(50, 25, Math.min(e.width - 50, 400), Math.min(e.height - 25, 300)).data; let n = 0; for (let i = 0; i < c.length; i += 4) if (c[i + 3] > 128 && c[i] + c[i + 1] + c[i + 2] < 300) n++; return n; }"
    tap(pg, '交付/读数.xlsx', '[data-excel-preview] canvas'); cell = host(pg, '.fortune-fx-input-container'); one = until(pg, lambda: cell.inner_text().strip() == '日期'); ink = until(pg, lambda: host(pg, 'canvas').first.evaluate(INK) > 60); host(pg, '.luckysheet-sheets-item').get_by_text('二号泵').click(); two = until(pg, lambda: cell.inner_text().strip() == '设备')
    check('Excel：格子里的字画出来了，点得到另一张工作表', one and ink and two, [one, host(pg, 'canvas').first.evaluate(INK), cell.inner_text()])
    tap(pg, '交付/读数.csv', '[data-excel-preview] canvas'); check('Windows 上存的 csv（国标码）认得出，不是乱码', until(pg, lambda: cell.inner_text().strip() == '测点'), cell.inner_text())
    tap(pg, '交付/检修单.pdf', '[data-pdf-preview] canvas'); check('PDF：画出来了，字也选得到', until(pg, lambda: host(pg, 'canvas').first.evaluate(INK.replace('50, 25', '0, 0').replace('300)).data', '600)).data')) > 100) and 'Pump 3 - work order 0417' in host(pg, '[data-pdf-preview]').inner_text(), host(pg, '[data-pdf-preview]').inner_text())
    IN = "(e, word) => { const all = document.createTreeWalker(e, NodeFilter.SHOW_TEXT), out = e.getBoundingClientRect(); let row; while ((row = all.nextNode())) if (row.data.includes(word)) { const r = row.parentElement.getBoundingClientRect(); return r.top >= out.top && r.bottom <= out.bottom; } return false; }"
    tap(pg, 'scripts/trend.py:120', '[data-code-preview]'); shown = lambda word: pane(pg).locator('.wm-fp-host').last.evaluate(IN, word); code = until(pg, lambda: shown('step_120')); n = len(looked()); host(pg, '[data-code-preview]').hover(); pg.mouse.wheel(0, -9000); up = until(pg, lambda: shown('step_004')); named(pg, 'scripts/trend.py:120').click(); again = until(pg, lambda: shown('step_120'))
    check('代码：从写着的那一行看起；看到别处了，再点一次又回到那一行，不用重取', code and up and again and len(looked()) == n, [code, up, again, looked()[n:]])
    tap(pg, '交付/读数.json', '[data-code-preview]'); laid = until(pg, lambda: '"编号": 1000000000000000300,' in host(pg, '').inner_text()); note = inside(pg).get_by_test_id('file-lacks').inner_text(); tap(pg, '交付/长行.log'); cut = until(pg, lambda: '（这一行还有 5,000 个字，没有摆出来）' in host(pg, '').inner_text()); none = inside(pg).get_by_test_id('file-lacks').count()
    check('挤成一行的 JSON 排开了看，长号码一位不差，写明行号不是原来的；太长的一行截短，写明还有多少', laid and note == '这份 JSON 原来挤在一起没换行，这里排开了给你看，行号不是原来的。' and cut and none == 0, [laid, note, cut, none])
    n = len(looked()); tap(pg, '交付/方案.docx'); check('Word：写明还看不了、怎么办；不去取', why(pg) == ['Word、PPT 这里还看不了。让它另存一份 PDF，就能在这里看。', []] and len(looked()) == n, why(pg))
    everything = pg.locator('body').inner_text(); check('没有下载，也没有「在本机打开」', not any(x in everything for x in ('下载', '在本机', '用系统应用', '访达', '资源管理器')) and pg.locator('a[download]').count() == 0)

    # —— 坏网页（对抗隔离） ——
    url, tabs = pg.url, len(pg.context.pages); tap(pg, '交付/坏网页.html', 'iframe'); ran = until(pg, lambda: any('done:' in (f.evaluate("document.body ? document.body.dataset.got || '' : ''")) for f in pg.frames if f.parent_frame)); got = [x for x in (f.evaluate("document.body ? document.body.dataset.got || '' : ''") for f in pg.frames if f.parent_frame) if x]; pg.wait_for_timeout(1_200)
    check('坏网页：取市场接口、碰市场页面/存的东西/cookie、换走市场页，一样都没成', ran and got == ['done:'], got)
    check('坏网页：框内未带市场登录凭据，这一页没被带走、没报错', inner_cookies == [] and pg.url == url and len(pg.context.pages) == tabs and pg.errors == [] and pg.locator('.wm-ss-head h2').inner_text() == STORE, [inner_cookies, pg.url, pg.errors])

    # —— 没看成的 ——
    for word, text, button in [('交付/口令.txt', '密钥、密码这类文件，从网页上不给看。', []), ('交付/录像.pdf', '这个文件 50 MB，这里最多看 20 MB 的。', []), ('交付/旧表.xls', '那台 Mac 的屏幕上正在问能不能读这个文件夹。到那台 Mac 上点一下，再打开一次。', AGAIN), ('交付/没人应.md', '那台电脑这会儿没回话。', AGAIN), ('交付/没写完.md', '找不到这个文件：可能还没写出来，也可能挪走、改名了。', AGAIN)]:
        tap(pg, word); check(f'「{word}」：{text}', state(pg) == 'refused' and why(pg) == [text, button], why(pg))
    ctl(files={F + '交付/没写完.md': {'text': '# 写完了'}}); pane(pg).get_by_test_id('file-again').click(); check('写出来以后「再打开一次」就看得到', until(pg, lambda: state(pg) == 'open' and '写完了' in host(pg, '').inner_text()), pane(pg).inner_text())
    tap(pg, '交付/断了.csv'); cut = until(pg, lambda: '没取全，线路断了一下。' in host(pg, '').inner_text(), 15_000); ctl(files={F + '交付/断了.csv': {'text': '测点,振动\n联轴器侧,4.3\n'}}); host(pg, '[data-textpreview-retry]').click(); whole = until(pg, lambda: cell.count() == 1 and cell.inner_text().strip() == '测点', 10_000)
    check('取到一半线路断了：写明没取全，不把半个当整个；点「重试」就好', cut and whole, [cut, whole, pane(pg).inner_text()[:300]])
    tap(pg, '交付/慢表.csv'); told = []
    for _ in range(60):
        told.append(inside(pg).get_by_test_id('file-got').inner_text()); pg.wait_for_timeout(100)
        if cell.count() and cell.inner_text().strip() == '点位': break
    going = [x for x in told if x.startswith('正在取 ')]; check('取得慢的：写着取到多少、一共多少；取完了换回大小和几时改的', len(set(going)) >= 2 and all(' / 123 KB' in x for x in going) and until(pg, lambda: about(pg)[0].startswith('123 KB · ')), [sorted(set(told)), about(pg)])

    # —— 它交出来的；文件夹外面的 ——
    tail = pg.locator('[data-turn-tail]', has=pg.locator('[data-presented-files-row]')); four = [x.split('\n') for x in cards(pg).all_inner_texts()]; tail.get_by_role('button', name='展开全部 5 个交付文件').click(); five = cards(pg).count(); tail.get_by_role('button', name='收起交付文件列表').click()
    check('它交出来的文件：那一轮说完，下面一张一张摆着，带着它写的那句；多过四个的先摆四个，展得开、收得起；没有「重试」那种话', four == [['月度汇总.md', '十二月的汇总，先看它'], ['停机报告.html', 'HTML'], ['读数.xlsx', '两台泵的读数'], ['振动趋势.png', '三天的振动']] and five == 5 and cards(pg).count() == 4 and '全部 5 个文件' in tail.inner_text() and '重试' not in tail.inner_text(), [four, five, tail.inner_text()])
    n = len(looked()); one = card(pg, '读数.xlsx'); one.scroll_into_view_if_needed(); pg.wait_for_timeout(300); y = [high(one)]; tap(pg, one, '[data-excel-preview] canvas'); pg.wait_for_timeout(400); y.append(high(one)); gave = looked()[n:]
    check('点一张卡片：在旁边打开，点的那张留在原处；路径照它交的递，带着交出来的是哪一条', title(pg) == '读数.xlsx' and max(y) - min(y) <= 2 and [x[0:2] for x in gave] == [['files', F + '交付/读数.xlsx'], ['file', F + '交付/读数.xlsx']] and gave[0][2] is not None, [title(pg), y, gave])
    tap(pg, card(pg, '月度汇总.md')); check('交在文件夹外面的：点卡片，也写明为什么、给一个能点的', why(pg) == ['这个文件不在这个会话的文件夹里。它在回话里交给你的，点一下允许就能看。', ALLOW], why(pg))
    tap(pg, OUT); no = why(pg); pane(pg).get_by_test_id('file-allow').click(); until(pg, lambda: rows.filter(has_text='亲手交给你').count() == 1 and rows.filter(has_text='亲手交给你').get_attribute('data-state') == 'waiting'); ask = rows.filter(has_text='亲手交给你').inner_text().split('\n'); wanted = ctl()['wanted'][-1]
    with pg.context.expect_page() as other: pg.get_by_test_id('open-hands-go').click()
    its = other.value; its.wait_for_load_state(); its.locator('section', has_text='M2QX-6TRE').get_by_text('允许').click(); its.wait_for_load_state(); its.close(); came = until(pg, lambda: state(pg) == 'open' and '停机两次' in host(pg, '').inner_text(), 12_000)
    if pg.get_by_role('dialog').count(): pg.get_by_role('dialog').get_by_role('button', name='先不开').click(); until(pg, lambda: pg.get_by_role('dialog').count() == 0)
    check('文件夹外面、它亲口交的：写明为什么，另要一份连它一起看的；点了「允许」自己打开', no == ['这个文件不在这个会话的文件夹里。它在回话里交给你的，点一下允许就能看。', ALLOW] and ask[:2] == ['看会话的文件：文件夹里的，和它在回话里亲手交给你的', '亲手交的放在哪儿都行；只能看，不能改也不能删'] and wanted['scope'] == ['session.files', 'session.handed'] and came, [no, ask, wanted, came])

    n = len(looked()); tap(pg, card(pg, '月度汇总.md')); one = until(pg, lambda: '两次停机都在里面' in host(pg, '').inner_text()); pane(pg).get_by_test_id('file-close').click(); until(pg, lambda: pane(pg).count() == 0); tap(pg, '月度汇总.md'); two = until(pg, lambda: '两次停机都在里面' in host(pg, '').inner_text()); gave = looked()[n:]
    check('点了「允许」以后：点卡片、点回话里只写了名字的，打开的都是它交出来的那一个', one and two and [x[1] for x in gave] == [SUM] * 4 and len({x[2] for x in gave}) == 1, [one, two, gave])

    # —— 在原处 ——
    tap(pg, '交付/停机报告.md', '[data-document-markdown] table'); ctl(files={F + '交付/停机报告.md': {'text': REPORT + '\n改过一遍。\n', 'at': int(time.time() * 1000) - 3_600_000}}); pane(pg).locator('[data-textpreview-tool=reload]').click()
    fresh = f'{len((REPORT + chr(10) + "改过一遍。" + chr(10)).encode())} B · 1 小时前'; check('「重新读取文件」：是新的内容，大小、几时改的也跟着换', until(pg, lambda: '改过一遍' in host(pg, '').inner_text() and about(pg)[0] == fresh), [fresh, about(pg)])
    pane(pg).get_by_test_id('file-close').click(); until(pg, lambda: pane(pg).count() == 0); at(pg, STORE); until(pg, lambda: named(pg, '交付/停机报告.md').count() == 1)
    LIST = "() => [...document.querySelectorAll('.wm-ss-two > :first-child, .wm-ss-two > :first-child *')].find((e) => e.scrollHeight > e.clientHeight + 60 && /auto|scroll/.test(getComputedStyle(e).overflowY))"
    pg.evaluate(f'({LIST})().scrollTop = 140'); word = named(pg, '交付/振动趋势.png'); roll(pg, word); y = [high(word)]; after(pg); pg.keyboard.type('，等我看完'); pg.wait_for_timeout(300); y.append(high(word)); tap(pg, '交付/振动趋势.png', 'img'); pg.wait_for_timeout(400); y.append(high(word)); lists = pg.locator('.wm-ss-two > :first-child').is_visible()
    after(pg); pg.keyboard.type('图'); mid = box(pg).inner_text(); pane(pg).get_by_test_id('file-close').click(); until(pg, lambda: pane(pg).count() == 0); pg.wait_for_timeout(400); y.append(high(word)); top = pg.evaluate(f'({LIST})().scrollTop')
    check('往上翻着打字、打开、关上，那一句都在原来的高度；屏幕窄，清单先收起来，关了还在滚到的地方；看着文件接着打字，一个字没丢', max(y) - min(y) <= 2 and not lists and top == 140 and mid == '先别动三号泵，等我看完图' == box(pg).inner_text(), [y, lists, top, mid])
    word = named(pg, '交付/停机报告.md'); word.scroll_into_view_if_needed(); pg.wait_for_timeout(300); y = [high(word)]; tap(pg, '交付/停机报告.md', '[data-document-markdown] table'); pg.wait_for_timeout(700); y.append(high(word)); size = lambda: round(pane(pg).bounding_box()['width']); was = size(); drag(pg, -90); pg.wait_for_timeout(200); wider = size(); y.append(high(word))
    drag(pg, 800); least = size(); pane(pg).get_by_test_id('file-close').click(); tap(pg, '交付/停机报告.md'); kept = size()
    check('左边那条边拖得动：拖宽多少是多少，最窄留 360，关了再开还是那么宽；点的那一句不动', 80 <= wider - was <= 100 and least == 360 == kept and max(y) - min(y) <= 2, [was, wider, least, kept, y])
    first, then = named(pg, '交付/停机报告.md'), named(pg, '交付/方案.docx'); then.scroll_into_view_if_needed(); pg.wait_for_timeout(700); spots = [middle(first), middle(then)]; [pg.mouse.click(*x) for x in spots]; y = [high(then), high(first)]; drag(pg, -600); pg.wait_for_timeout(300); y += [high(then), high(first)]
    check('半秒里连着点了两个，接着拖：留在原处的是后点的那一句', title(pg) == '方案.docx' and abs(y[2] - y[0]) <= 2 and abs(y[3] - y[1]) > 8, y); drag(pg, 800); tap(pg, '交付/停机报告.md')
    pane(pg).get_by_test_id('file-full').click(); all_ = pane(pg).bounding_box(); pane(pg).get_by_test_id('file-full').click(); check('能全屏，点一下退回来', [all_[k] for k in ('x', 'y', 'width', 'height')] == [0, 0, 1366, 768] and size() == 360, [all_, size()])
    at(pg, NIGHT) if row(pg, NIGHT).is_visible() else (pane(pg).get_by_test_id('file-close').click(), at(pg, NIGHT)); check('换一个会话，旁边的文件自己关掉', until(pg, lambda: pane(pg).count() == 0))
    pg.context.close()

    # —— 不能从这里看的；别的电脑上的；它想的 ——
    ctl(say=[100, 'it', '明细在 [这张表](交付/明细.csv)，说明在 `交付/说明.md`。'], row=['甲', 'claude-code:c1', {'can': ['read', 'files']}], files={'D:\\合成\\巡检\\交付\\对账.md': {'text': '# 对账\n\n![图](图.png)'}, 'D:\\合成\\巡检\\交付\\图.png': raw(png(40, 20, (4, 12, 10, (72, 150, 140))))}); ctl(say=['claude-code:c1', 'gave', [{'path': WIN}]]); ctl(say=['claude-code:c1', 'it', '对好了，在 ' + WIN + ' 里。'])
    pg = page(cfg['owner']); pg.goto(M + '/sessions'); pg.get_by_test_id('session-row').first.wait_for(); at(pg, STOCK); until(pg, lambda: said(pg, '明细在').count() == 1); n = len(looked()); buttons = said(pg, '明细在').locator('button').all_inner_texts(); named(pg, '这张表').click(); wrote = until(pg, lambda: pg.get_by_test_id('seat-conversation-file').count() == 1); tbox = pg.get_by_test_id('seat-conversation-file').bounding_box() if wrote else None
    check('那台还不能从这里看文件的：点链接在视口内弹提示写出路径，旁边不开；反引号里的不画成能点的', buttons == ['这张表'] and wrote and '这台电脑还没开通从网页看文件' in pg.get_by_test_id('seat-conversation-file').inner_text() and pg.get_by_test_id('seat-conversation-file').inner_text().replace('×', '').strip().endswith('交付/明细.csv') and bool(tbox and 0 <= tbox['y'] and tbox['y'] + tbox['height'] <= 768) and pane(pg).count() == 0 and len(looked()) == n, [buttons, wrote, tbox])
    at(pg, DESK); until(pg, lambda: said(pg, '对好了').count() == 1); tap(pg, WIN, '[data-document-markdown] img'); drew = until(pg, lambda: host(pg, 'img').first.evaluate('(e) => e.naturalWidth') == 40); asked = [x[1:3] for x in looked()[n:]]; n = len(looked()); tap(pg, card(pg, '对账.md'), '[data-document-markdown] img'); gave = [x[1:3] for x in looked()[n:]]
    check('别的电脑上的会话也一样：Windows 的路径照它写的递，旁边的图接得对', drew and title(pg) == '对账.md' and [x[0] for x in asked] == [WIN, WIN, 'D:\\合成\\巡检\\交付\\图.png'], [drew, asked, pane(pg).inner_text()])
    check('Windows 的路径，从卡片点也照它交的递，反斜杠没有换掉；带着的是交出来的那一条，不是写着它的那句', [x[0] for x in gave[:2]] == [WIN, WIN] and gave[0][1] is not None and gave[0][1] != asked[0][1], [asked, gave])
    ctl(files={'/巡检/三号泵.csv': {'text': '日期,振动\n'}}); pg.goto(f"{M}/sessions?node={node['id']}&s={cfg['talk']}")
    done = pg.locator('[data-chat-flow-kind=turn-process]', has=pg.locator('button')).last; turn = done.get_attribute('data-chat-turn'); done.locator('button').click()
    link = pg.locator('[data-chat-flow] button', has_text='三号泵的趋势').first
    for what in ('button[data-process-activity]', '[data-step-process-body]:not([hidden]) [role=button]'):
        for one in pg.locator(f'[data-chat-turn="{turn}"] {what}').all():   # 只数这一轮的：点开以后，更早的那些轮才补在前面
            if link.is_visible(): break
            if one.is_visible(): one.click(); pg.wait_for_timeout(150)
    link.click(); until(pg, lambda: pane(pg).count() == 1 and state(pg) == 'refused')
    check('它想的里面写着的、放在文件夹外面的：不是亲口交的，写明不给看，不去要「允许」', why(pg) == ['这个文件不在这个会话的文件夹里，从这里不给看。', []], why(pg) if pane(pg).count() else '没打开')
    check('没有脚本错误，没有未放行的外发请求与框内市场凭据泄露', not pg.errors and outside == [] and inner_cookies == [], [pg.errors, outside, inner_cookies]); pg.context.close()

    # —— 两档桌面视口，和大屏 ——
    WIDE = "() => [...document.querySelectorAll('body, .wm-main, .wm-ss-chat, .wm-ss-head, [data-composer-card], .wm-fp, .wm-fp-head, .wm-fp-about, .wm-fp-host .md-table-wide, [data-presented-files-row]')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => [e.className, e.scrollWidth, e.clientWidth])"
    KINDS = [('交付/停机报告.md', '[data-document-markdown] table'), ('scripts/trend.py:120', '[data-code-preview]'), ('交付/读数.xlsx', '[data-excel-preview] canvas'), ('交付/振动趋势.png', 'img'), ('停机报告', 'iframe'), ('交付/没人应.md', None)]
    for w, h in [(1366, 768), (1093, 614)]:
        pg = page(cfg['owner'], w, h); pg.goto(f"{M}/sessions?node={node['id']}{LINK}"); until(pg, lambda: named(pg, '交付/没人应.md').count() == 1); bad = []
        if h < 700:
            word, says, room = named(pg, '交付/停机报告.md'), pg.get_by_test_id('session-phrases').get_by_role('button'), lambda: pg.evaluate("() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return [r('[data-conversation-scroll]').top, r('[data-composer-seat]').top].map(Math.round); }")
            plenty = says.all_inner_texts(); word.scroll_into_view_if_needed(); pg.evaluate("() => { const box = document.querySelector('[data-conversation-scroll]'), at = [...box.querySelectorAll('.wm-chat-answer button')].find((e) => e.textContent === '交付/停机报告.md'); box.scrollTop += at.getBoundingClientRect().top - box.getBoundingClientRect().top + 14; }"); pg.wait_for_timeout(300)
            brim = room()[0]; y = [high(word) - brim]; pg.mouse.click(middle(word)[0], brim + 8); until(pg, lambda: pane(pg).count() == 1 and state(pg) == 'open'); pg.wait_for_timeout(700); y.append(high(word) - brim); drag(pg, 30); pg.wait_for_timeout(300); y.append(high(word) - brim)
            check('只露着半行的也点得着：挪到看得全的地方，拖宽窄也不动', y[0] < -8 and 0 <= y[1] <= 40 and abs(y[2] - y[1]) <= 2, y)
            few, tall = says.all_inner_texts(), room(); pg.get_by_test_id('session-phrases-more').click(); every = says.all_inner_texts(); pg.get_by_test_id('session-phrases-more').click()
            check('屏幕矮的，开着文件的时候现成的话只摆头两句，点「更多」都在；对话还留着四五行', plenty == [*few[:2], *plenty[2:]] and few[2:] == ['更多'] and every == [*plenty, '收起'] and tall[1] - tall[0] >= 190, [plenty, few, every, tall])
        for word, what in KINDS:
            tap(pg, word, *([what] if what else [])); pg.wait_for_timeout(500); small, pale, over = pg.evaluate(SMALL, '.wm-fp'), pale_in_both(pg, '.wm-fp'), pg.evaluate(WIDE); wide = [round(pg.locator(x).bounding_box()['width']) for x in ('.wm-ss-chat', '.wm-fp')]
            if small or pale or over or min(wide) < 360: bad.append([word, small[:5], pale[:5], over, wide])
        TAIL = '.wm-dsh-conversation :has(> [data-presented-files-row])'; talk = pg.evaluate(SMALL, '.wm-chat-answer') + pg.evaluate(SMALL, TAIL) + pale_in_both(pg, TAIL)
        check(f'{w}×{h}：每一种都点得中、浅色深色看得清、不横着滚；对话和文件各有 360 宽；话里写着的文件名、交出来的卡片也是', bad == [] and talk == [] and cards(pg).count() == 4, [bad, talk[:5]])
        check(f'{w}×{h}：没有脚本错误，没有往外面去的请求', not pg.errors and outside == [], [pg.errors, outside]); pg.context.close()
    pg = page(cfg['owner'], 1920, 1080); pg.goto(f"{M}/sessions?node={node['id']}{LINK}"); until(pg, lambda: named(pg, '交付/停机报告.md').count() == 1); tap(pg, '交付/停机报告.md', 'table'); three = [round(x.bounding_box()['width']) for x in pg.locator('.wm-ss-two > *').all()]
    check('1920×1080：清单、对话、文件三块并排', len(three) == 3 and three[0] == 280 and min(three) > 0 and pg.evaluate(WIDE) == [], [three, pg.evaluate(WIDE)]); pg.context.close()

    # —— 开着这一页的时候市场更新过，旧的那几份代码没有了；画到一半出错 ——
    told, crash = [], "window.__ModuleLoader__.load({ id: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview', chunk: 'client.excel.js', factory: () => ({ ExcelBody: () => { throw new Error('synthetic') } }) })"
    for part, word, how in [('file-host-', '交付/停机报告.md', lambda r: r.abort()), ('client.excel-', '交付/读数.xlsx', lambda r: r.abort()), ('client.excel-', '交付/读数.xlsx', lambda r: r.fulfill(content_type='text/javascript', body=crash))]:
        pg = page(cfg['owner']); pg.context.route(f'**/assets/{part}*.js', how); pg.goto(f"{M}/sessions?node={node['id']}{LINK}"); until(pg, lambda: named(pg, word).count() == 1); named(pg, word).click()
        until(pg, lambda: pane(pg).count() == 1 and state(pg) == 'refused', 10_000); told.append(why(pg) if state(pg) == 'refused' else pane(pg).inner_text()); pg.context.close()
    check('开着这一页的时候市场更新过、旧的代码没有了：写明刷新一下；画到一半出错的，写明再开一次或者换一种格式。都不留一块空白', told == [['预览没装上，多半是市场刚更新过。刷新这一页，再点开。', []]] * 2 + [['这个文件画到一半出错了。再打开一次还不行，让它换一种格式另存一份。', ['再打开一次']]], told)

    pg = page(cfg['person']); pg.goto(M + '/'); pg.get_by_test_id('home-summary').wait_for(); n = len(looked()); no = [pg.evaluate("([to, body]) => fetch(to, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.status)", x) for x in
        [*[[f"/api/node-sessions/{x}?" + urllib.parse.urlencode({'node': node['id'], 'session': cfg['talk'][:-2] + '42', 'path': '交付/停机报告.md'}), None] for x in ('files', 'file')], ['/api/node-sessions/pair', {'action': 'start', 'use': 'files', 'node': node['id']}], ['/api/node-sessions/pair', {'action': 'start', 'use': 'handed', 'node': node['id']}]]]
    check('普通员工：直接打接口也看不到、要不来，没碰到那台', no == [403] * 4 and len(looked()) == n, [no, looked()[n:]])
    b.close()
try:
    with sync_playwright() as p: walk(p)
except Exception:
    check('用例走到了底', False, traceback.format_exc()[-1500:])
print(f'\nsession-file-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
