# -*- coding: utf-8 -*-
"""会话页发图端到端浏览器回归（真实后端 + 假节点 + 真实 Chromium）：
  node scripts/sessions-browser.mjs scripts/session-images-browser.py
"""
import base64, json, os, sys, time, traceback, urllib.parse, urllib.request
from playwright.sync_api import sync_playwright
from theme_look import pale as pale_in_both, turn as set_theme

cfg = json.load(open(sys.argv[1]))
M = cfg['base']
SHOT_DIR = os.environ.get('IMAGES_SHOT_DIR', '')
ok = fail = 0

def check(n, c, x=''):
    global ok, fail
    if c:
        ok += 1
        print('  ✓', n)
    else:
        fail += 1
        print('  ✗', n, x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)[:1100])

def ctl(**k):
    return json.load(urllib.request.urlopen(urllib.request.Request(cfg['ctl'], data=json.dumps(k).encode(), method='POST')))

def until(pg, test, ms=7000):
    for _ in range(ms // 100):
        if test():
            return True
        pg.wait_for_timeout(100)
    return bool(test())

def shot(pg, name):
    if SHOT_DIR:
        os.makedirs(SHOT_DIR, exist_ok=True)
        pg.screenshot(path=os.path.join(SHOT_DIR, name))

# 有效 16×16 彩色 PNG（4 张不同内容避免 SHA256 重复）与有效最小 JPEG/WebP
PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAF0lEQVR4nGP4z8BAEiJN9aiGUQ1DSgMAkPn/Afnh+ngAAAAASUVORK5CYII='
PNG_BYTES = base64.b64decode(PNG_B64)
JPEG_BYTES = bytes([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9])
WEBP_BYTES = bytes([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20, 0x18, 0x00, 0x00, 0x00, 0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00])
SVG_BYTES = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'

SAME = ':019b67d2-1071-70a6-b254-0123456789ab'
DSH_IMG = cfg['talk']
DSH_NO_IMG = cfg['ask']
PI_IMG = 'pi-web' + SAME
CODEX_NO_IMG = 'codex' + SAME

def dispatch_paste(pg, name, mime, b64):
    pg.evaluate("""([name, mime, b64]) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], name, { type: mime });
        const dt = new DataTransfer();
        dt.items.add(file);
        const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
        const target = document.querySelector('[data-composer-input]') || document.querySelector('[data-testid="session-conversation"]');
        target.dispatchEvent(ev);
    }""", [name, mime, b64])

def dispatch_drop(pg, name, mime, b64):
    pg.evaluate("""([name, mime, b64]) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], name, { type: mime });
        const dt = new DataTransfer();
        dt.items.add(file);
        const target = document.querySelector('[data-testid="session-conversation"]');
        target.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }""", [name, mime, b64])

def walk(p):
    b = p.chromium.launch()
    outside = []

    def mk_page(who, w=1366, h=768):
        ctx = b.new_context(viewport={'width': w, 'height': h}, locale='zh-CN', timezone_id='Asia/Shanghai')
        ctx.add_cookies([{'name': 'session_id', 'value': who, 'url': M}])
        ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((M + '/', 'data:', 'blob:')) else (outside.append(r.request.url), r.abort()))
        pg = ctx.new_page()
        pg.errors = []
        pg.on('pageerror', lambda e: pg.errors.append(str(e)))
        return pg

    T = lambda pg, name: pg.get_by_test_id(name)
    box = lambda pg: pg.locator('[data-composer-input]').first
    send_btn = lambda pg: pg.locator('[data-composer-card] [aria-label*=发送]:visible').first
    said_el = lambda pg: pg.locator('[data-chat-flow-kind=user], [data-chat-flow-kind=assistant-step]')

    # 配好节点会话能力：DSH_IMG 与 PI_IMG 报 can.image，DSH_NO_IMG 与 CODEX_NO_IMG 不报 can.image
    ctl(recallOn=True, chats=True, native=True, heard=True, allow=True)
    ctl(row=['甲', DSH_IMG, {'can': ['read', 'say', 'image', 'stop', 'recall'], 'status': 'running'}])
    ctl(row=['甲', DSH_NO_IMG, {'can': ['read', 'say', 'stop']}])
    ctl(row=['甲', PI_IMG, {'state': 'working', 'can': ['read', 'say', 'image', 'steer', 'queue', 'stop', 'recall']}])
    ctl(row=['甲', CODEX_NO_IMG, {'state': 'idle', 'can': ['read', 'say', 'steer', 'queue', 'stop', 'recall']}])

    pg = mk_page(cfg['owner'], 1366, 768)

    # —— 1) 收不了图的会话（DSH 无 image 与 Codex 无 image）：不出选图按钮，粘贴和拖拽都写明收不了图，Codex 写出是它 ——
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(CODEX_NO_IMG))
    said_el(pg).first.wait_for()
    check('无 can.image 的 Codex：不出现选图按钮',
          until(pg, lambda: T(pg, 'session-image-pick').count() == 0 and box(pg).is_visible()),
          T(pg, 'session-image-pick').count())

    dispatch_paste(pg, 'shot.png', 'image/png', PNG_B64)
    check('无 can.image 的 Codex 粘贴截图：显示「Codex 收不了图」且不入暂存',
          until(pg, lambda: 'Codex 收不了图' in pg.locator('[data-testid="session-conversation"]').inner_text() and T(pg, 'session-image-draft').count() == 0),
          pg.locator('[data-testid="session-conversation"]').inner_text())

    # 切到另一个同样无 can.image 的 DSH 会话测拖拽
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(DSH_NO_IMG))
    said_el(pg).first.wait_for()
    check('无 can.image 的 DSH：同样不出现选图按钮（不按家名写死）', T(pg, 'session-image-pick').count() == 0)
    dispatch_drop(pg, 'drop.png', 'image/png', PNG_B64)
    check('无 can.image 拖拽图片：显示「这个会话收不了图」且不入暂存',
          until(pg, lambda: '这个会话收不了图' in pg.locator('[data-testid="session-conversation"]').inner_text() and T(pg, 'session-image-draft').count() == 0),
          pg.locator('[data-testid="session-conversation"]').inner_text())

    # —— 2) 能收图的 DSH 会话：按钮选图 + 粘贴截图 + 拖拽图片 + 缩略图单张删除 + 最多 4 张 + 假图拦截 ——
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(DSH_IMG))
    said_el(pg).first.wait_for()
    check('有 can.image 的会话：出现选图按钮', until(pg, lambda: T(pg, 'session-image-pick').count() == 1))

    # 2a) 点击按钮选图（file input）
    T(pg, 'session-image-input').set_input_files({'name': 'pick-1.png', 'mimeType': 'image/png', 'buffer': PNG_BYTES + b'1'})
    check('点按钮选图：输入框上方出现缩略图（1/4）',
          until(pg, lambda: T(pg, 'session-image-draft').count() == 1 and '1/4' in T(pg, 'session-image-count').inner_text()),
          T(pg, 'session-image-draft').count())

    # 2b) 粘贴截图
    dispatch_paste(pg, 'paste-2.png', 'image/png', base64.b64encode(PNG_BYTES + b'2').decode())
    check('粘贴截图：追加为第 2 张缩略图（2/4）',
          until(pg, lambda: T(pg, 'session-image-draft').count() == 2 and '2/4' in T(pg, 'session-image-count').inner_text()),
          T(pg, 'session-image-draft').count())

    # 2c) 拖拽图片
    dispatch_drop(pg, 'drop-3.jpg', 'image/jpeg', base64.b64encode(JPEG_BYTES).decode())
    check('拖拽图片：追加为第 3 张缩略图（3/4）',
          until(pg, lambda: T(pg, 'session-image-draft').count() == 3 and '3/4' in T(pg, 'session-image-count').inner_text()),
          T(pg, 'session-image-draft').count())

    # 2d) 单张删除（点第 2 张的 ×）
    T(pg, 'session-image-remove').nth(1).click()
    check('点缩略图 ×：单独删掉该张，剩 2/4',
          until(pg, lambda: T(pg, 'session-image-draft').count() == 2 and '2/4' in T(pg, 'session-image-count').inner_text()),
          T(pg, 'session-image-draft').count())

    # 2e) 浏览器侧拦截改后缀名的假 PNG（SVG 字节）
    T(pg, 'session-image-input').set_input_files({'name': 'fake.png', 'mimeType': 'image/png', 'buffer': SVG_BYTES})
    check('浏览器侧看文件头：改后缀名的 SVG 被拒，不增加张数',
          until(pg, lambda: 'PNG、JPEG、WebP' in pg.locator('[data-testid="session-conversation"]').inner_text() and T(pg, 'session-image-draft').count() == 2),
          pg.locator('[data-testid="session-conversation"]').inner_text())

    # 2f) 加满 4 张后再加第 5 张被拒
    T(pg, 'session-image-input').set_input_files([
        {'name': 'add-3.png', 'mimeType': 'image/png', 'buffer': PNG_BYTES + b'3'},
        {'name': 'add-4.webp', 'mimeType': 'image/webp', 'buffer': WEBP_BYTES},
    ])
    check('最多可暂存 4 张缩略图（4/4）',
          until(pg, lambda: T(pg, 'session-image-draft').count() == 4 and '4/4' in T(pg, 'session-image-count').inner_text()),
          T(pg, 'session-image-draft').count())
    dispatch_paste(pg, 'fifth.png', 'image/png', base64.b64encode(PNG_BYTES + b'5').decode())
    check('第 5 张被拦：提示「一句话最多发 4 张图」，仍为 4 张',
          until(pg, lambda: '最多发 4 张图' in pg.locator('[data-testid="session-conversation"]').inner_text() and T(pg, 'session-image-draft').count() == 4),
          pg.locator('[data-testid="session-conversation"]').inner_text())

    # 删掉两张剩 2 张，准备测「传到一半失败」
    T(pg, 'session-image-remove').last.click()
    T(pg, 'session-image-remove').last.click()
    until(pg, lambda: T(pg, 'session-image-draft').count() == 2)

    # —— 3) 传到一半断线/失败：绝不发半截，字和图全留在输入框 ——
    box(pg).fill('三号泵现场截图两张，请核对轴承温度。')
    before_prompts = len([g for g in ctl()['got'] if g['path'].endswith('/prompt')])
    # 第 1 张成功，第 2 张断线（lost -> 502/504）
    ctl(imageReplies=[[200, {'ok': True, 'image': '1' * 32, 'bytes': 70}], 'lost'])
    send_btn(pg).click()
    check('传图传到一半断线：字和 2 张图全留在输入框，绝不发半截消息',
          until(pg, lambda: '留在输入框' in pg.locator('[data-testid="session-conversation"]').inner_text()
                and T(pg, 'session-image-draft').count() == 2
                and '三号泵现场截图两张' in box(pg).inner_text()),
          [T(pg, 'session-image-draft').count(), box(pg).inner_text()])
    after_prompts = len([g for g in ctl()['got'] if g['path'].endswith('/prompt')])
    check('传图失败时节点 0 条 prompt 发出（绝不发半截）', after_prompts == before_prompts, [before_prompts, after_prompts])

    # —— 4) 恢复正常后重发（文+图 steer）：发后正文里看得见真实缩略图，点图可放大看清 ——
    T(pg, 'session-how').get_by_text('现在插话', exact=True).click()
    send_btn(pg).click()
    check('文+图插话发出后：输入框清空且正文里看得见 2 张缩略图',
          until(pg, lambda: T(pg, 'session-image-draft').count() == 0
                and T(pg, 'seat-conversation-user-image').count() >= 2),
          [T(pg, 'session-image-draft').count(), T(pg, 'seat-conversation-user-image').count()])

    # 点正文里的缩略图打开放大预览，再点关闭
    T(pg, 'seat-conversation-user-image').first.click()
    check('点击正文缩略图：弹出清晰大图预览', until(pg, lambda: T(pg, 'seat-conversation-image-lightbox').count() == 1))
    T(pg, 'seat-conversation-image-lightbox').click()
    check('点击遮罩关闭放大预览', until(pg, lambda: T(pg, 'seat-conversation-image-lightbox').count() == 0))

    # —— 5) 只发图（空文本）照样能发，且正文里不留空文字气泡、看得见图片 ——
    T(pg, 'session-image-input').set_input_files({'name': 'only-img.png', 'mimeType': 'image/png', 'buffer': PNG_BYTES + b'only'})
    until(pg, lambda: T(pg, 'session-image-draft').count() == 1)
    check('只选图不写字时：发送按钮可用', not send_btn(pg).is_disabled())
    before_img_count = T(pg, 'seat-conversation-user-image').count()
    send_btn(pg).click()
    check('只发图发出成功：正文里新增可见缩略图',
          until(pg, lambda: T(pg, 'session-image-draft').count() == 0
                and T(pg, 'seat-conversation-user-image').count() == before_img_count + 1),
          [T(pg, 'session-image-draft').count(), T(pg, 'seat-conversation-user-image').count()])
    img_only_prompts = [g['body'] for g in ctl()['got'] if g['path'].endswith('/prompt') and g['body'].get('text') == '' and len(g['body'].get('images') or []) == 1]
    check('节点确实收到 text="" 且带 1 个图号的只发图请求', len(img_only_prompts) >= 1, img_only_prompts)

    # —— 6) 排着（queue）+ 撤回（recall）：排队栏看得见图缩略图，点撤回字和图一起回到输入框 ——
    T(pg, 'session-how').get_by_text('排在后面', exact=True).click()
    box(pg).fill('排着等这一轮做完再看图')
    T(pg, 'session-image-input').set_input_files({'name': 'queued.png', 'mimeType': 'image/png', 'buffer': PNG_BYTES + b'queued'})
    until(pg, lambda: T(pg, 'session-image-draft').count() == 1)
    send_btn(pg).click()
    check('带图排队：排队栏显示文字与图片缩略图及撤回按钮',
          until(pg, lambda: T(pg, 'seat-conversation-queued-item').count() == 1
                and T(pg, 'seat-conversation-queued-images').count() == 1
                and T(pg, 'seat-conversation-recall').count() == 1),
          [T(pg, 'seat-conversation-queued-item').count(), T(pg, 'seat-conversation-queued-images').count()])

    # 撤回 -> 字和图一起回到输入框！
    T(pg, 'seat-conversation-recall').first.click()
    check('撤回带图排队消息：字和图一起回到输入框，可改了再发',
          until(pg, lambda: T(pg, 'seat-conversation-queued-item').count() == 0
                and '排着等这一轮做完再看图' in box(pg).inner_text()
                and T(pg, 'session-image-draft').count() == 1),
          [T(pg, 'seat-conversation-queued-item').count(), box(pg).inner_text(), T(pg, 'session-image-draft').count()])

    # —— 7) Pi Web（native + can.image）：照样能选图插话 ——
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(PI_IMG))
    said_el(pg).first.wait_for()
    check('Pi Web 带 can.image：出现选图按钮', until(pg, lambda: T(pg, 'session-image-pick').count() == 1))
    T(pg, 'session-image-input').set_input_files({'name': 'pi-img.png', 'mimeType': 'image/png', 'buffer': PNG_BYTES + b'pi'})
    until(pg, lambda: T(pg, 'session-image-draft').count() == 1)
    T(pg, 'session-how').get_by_text('现在插话', exact=True).click()
    box(pg).fill('Pi Web 带图插话')
    send_btn(pg).click()
    check('Pi Web 带图插话发出成功',
          until(pg, lambda: T(pg, 'session-image-draft').count() == 0
                and any(g['path'].endswith('/prompt') and g['body'].get('id') == PI_IMG and len(g['body'].get('images') or []) == 1 for g in ctl()['got'])),
          'pi prompt not found')

    # —— 8) 视觉与响应式巡检：1366×768 与 1093×614 浅色/深色 4 张完整截图 + 无横滚 + 对比度 + 缩略图确在输入框上方 ——
    pg.goto(M + '/sessions?s=' + urllib.parse.quote(DSH_IMG))
    said_el(pg).first.wait_for()
    # 先发出一条本页带图消息，让正文区同时展示真实可见缩略图（不因刷新丢失内存预览）
    T(pg, 'session-how').get_by_text('现在插话', exact=True).click()
    T(pg, 'session-image-input').set_input_files({'name': 'sent-live.png', 'mimeType': 'image/png', 'buffer': PNG_BYTES + b'live'})
    until(pg, lambda: T(pg, 'session-image-draft').count() == 1)
    box(pg).fill('刚发出的三号泵趋势图，请核对。')
    send_btn(pg).click()
    until(pg, lambda: T(pg, 'session-image-draft').count() == 0 and T(pg, 'seat-conversation-user-image').count() >= 1)
    # 再放 2 张待发缩略图到输入框上方暂存区
    T(pg, 'session-image-input').set_input_files([
        {'name': 'preview-a.png', 'mimeType': 'image/png', 'buffer': PNG_BYTES + b'pa'},
        {'name': 'preview-b.png', 'mimeType': 'image/png', 'buffer': PNG_BYTES + b'pb'},
    ])
    until(pg, lambda: T(pg, 'session-image-draft').count() == 2)
    box(pg).fill('待发两张现场图预览')

    for w, h, tag in [(1366, 768, '1366x768'), (1093, 614, '1093x614')]:
        pg.set_viewport_size({'width': w, 'height': h})
        pg.wait_for_timeout(250)
        set_theme(pg, 'light')
        pg.wait_for_timeout(200)
        overflow_l = pg.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1')
        tray_box = T(pg, 'session-image-tray').bounding_box()
        input_box = box(pg).bounding_box()
        check(f'{tag} 浅色：缩略图位于输入框上方且输入框文案可见、无横滚',
              not overflow_l and tray_box is not None and input_box is not None and tray_box['y'] + tray_box['height'] <= input_box['y'] + 2 and input_box['height'] >= 18,
              {'overflow': overflow_l, 'tray': tray_box, 'input': input_box})
        shot(pg, f'images-{tag}-light.png')

        set_theme(pg, 'dark')
        pg.wait_for_timeout(200)
        overflow_d = pg.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1')
        check(f'{tag} 深色无横向溢出', not overflow_d)
        shot(pg, f'images-{tag}-dark.png')

    set_theme(pg, 'light')
    pale = pale_in_both(pg, '[data-testid="session-image-tray"]')
    check('深浅两套主题下缩略图托盘对比度合格', not pale, pale)
    check('零未捕获页面脚本异常', len(pg.errors) == 0, pg.errors)
    check('零外站网络请求', len(outside) == 0, outside)

    pg.context.close()
    b.close()

try:
    with sync_playwright() as p:
        walk(p)
except Exception:
    traceback.print_exc()
    fail += 1

print(f'\nsession-images-browser: {ok} 过 / {fail} 败')
sys.exit(1 if fail else 0)
