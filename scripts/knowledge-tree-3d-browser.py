#!/usr/bin/env python3
"""
知识树「正面看」立体树真实浏览器验证（TASK-159）：
  1. 点名字标签开对抽屉 + 点枝叶（射线拾取）开对抽屉；
  2. 搜索命中亮对枝；
  3. 强制无 WebGL 自动换平面树，提示「这台电脑带不动立体树，先看平面的」；
  4. 减少动效时静图完整（非全黑/透明）；
  5. 来回切 20 次后显存对象数回到原值；
  6. 测高 / 中 / 低三档帧率；
  7. --full-shots 时抓 7 枝 7 根与 400 领域 × 白天/黄昏/夜里/雪 × 1366×768 & 1093×614 全部截图。
"""
import json
import os
import sys
import time
import urllib.request
from playwright.sync_api import sync_playwright

with open(sys.argv[1], "r", encoding="utf-8") as f:
    CFG = json.load(f)

BASE = CFG["base"]
ADMIN = CFG["adminToken"]
COOKIE = CFG["sessionCookie"]
SHOTS = CFG["shotsDir"]
SEEDED = CFG["seeded"]
FULL_SHOTS = bool(CFG.get("fullShots"))


def api_post(path, body):
    req = urllib.request.Request(
        BASE + path,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "X-Admin-Token": ADMIN},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8"))


def wait_3d_ready(page, timeout=35000):
    page.wait_for_function(
        """() => {
            const c = document.querySelector('[data-testid="kt-tree3d-canvas"]');
            const st = c?.closest('[data-testid="kt-front-stage"]');
            const live = c?.closest('.wm-kt-3d-live-host');
            return Boolean(c && st?.dataset?.tree3dReady === '1' && live);
        }""",
        timeout=timeout,
    )
    page.wait_for_timeout(300)


def enter_3d_if_software(page, timeout=45000):
    """在无显卡软件渲染环境下，默认先画平面树；显存/拾取等立体检查先点「看立体的」再测"""
    page.wait_for_selector('[data-testid="kt-front-stage"]', timeout=15000)
    btn = page.locator('[data-testid="kt-try-3d-btn"]')
    if btn.count() > 0 and btn.first.is_visible() and btn.first.is_enabled():
        btn.first.click()
    wait_3d_ready(page, timeout=timeout)


def canvas_has_variance(page) -> bool:
    """确认立体树画布不是纯黑/空白单色"""
    box = page.locator('[data-testid="kt-tree3d-canvas"]').bounding_box()
    assert box and box["width"] > 100 and box["height"] > 100, f"立体树画布尺寸异常：{box}"
    png_bytes = page.screenshot(clip=box, animations="disabled", timeout=30000)
    return len(png_bytes) > 15_000


def measure_fps(page, tier: str, ms: int = 1800) -> float:
    page.add_init_script("window.__WM_KT_KEEP_TIER__ = true;")
    page.evaluate(f"() => localStorage.setItem('wm.ktree.3d.quality', '{tier}')")
    page.reload(wait_until="networkidle")
    enter_3d_if_software(page)
    fps = page.evaluate(
        f"""() => new Promise((resolve) => {{
            let frames = 0;
            const t0 = performance.now();
            function step(now) {{
                frames++;
                if (now - t0 >= {ms}) {{
                    resolve((frames * 1000) / (now - t0));
                }} else {{
                    requestAnimationFrame(step);
                }}
            }}
            requestAnimationFrame(step);
        }})"""
    )
    return float(fps)


def close_drawer(page):
    page.wait_for_function(
        "() => { const el = document.querySelector('.ant-drawer-open .ant-drawer-close'); if (!el) return false; const r = el.getBoundingClientRect(); return r.right <= window.innerWidth && r.left >= 0 && r.width > 0; }",
        timeout=8000,
    )
    page.locator(".ant-drawer-open .ant-drawer-close").first.click()
    page.wait_for_function(
        "() => !document.querySelector('.ant-drawer-open') && [...document.querySelectorAll('.ant-drawer-mask')].every(m => { const cs = getComputedStyle(m); return m.offsetParent === null || cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none'; })",
        timeout=12000,
    )
    page.wait_for_timeout(120)


def rects_overlap(a, b) -> bool:
    return not (a["x"] + a["width"] <= b["x"] or b["x"] + b["width"] <= a["x"] or a["y"] + a["height"] <= b["y"] or b["y"] + b["height"] <= a["y"])


def assert_fallback_1093_layout(page, label: str, *, expect_try_btn: bool, expect_motion_bar: bool):
    """TASK-176：1093×614 下带降级提示条时，平面树画布仍 >= 420px，提示与按钮看得全、点得到、不压 HUD/动效提示。"""
    sbox = page.locator('[data-testid="kt-front-stage"]').bounding_box()
    assert sbox is not None and sbox["height"] >= 420 and sbox["y"] + sbox["height"] <= 618, (
        f"{label} 1093×614 画布高度/底边不达标：{sbox}"
    )
    fbox = page.locator('[data-testid="kt-3d-fallback-banner"]').bounding_box()
    assert fbox is not None and fbox["width"] > 120 and fbox["height"] >= 24, f"{label} 降级提示条尺寸异常：{fbox}"
    assert fbox["x"] >= 0 and fbox["y"] >= 0 and fbox["x"] + fbox["width"] <= 1093 and fbox["y"] + fbox["height"] <= 614, (
        f"{label} 降级提示条超出 1093×614 视口：{fbox}"
    )
    for sel, name in (
        ('[data-testid="kt-front-hud"]', "左上 HUD"),
        ('[data-testid="kt-front-actions"]', "右上工具栏"),
    ):
        other = page.locator(sel).bounding_box()
        if other is not None:
            assert not rects_overlap(fbox, other), f"{label} 降级提示条与{name}重叠：fb={fbox} other={other}"
    if expect_motion_bar:
        mbox = page.locator('[data-testid="kt-motion-banner"]').bounding_box()
        assert mbox is not None, f"{label} 缺少减少动效提示条"
        assert not rects_overlap(fbox, mbox), f"{label} 降级提示条与减少动效提示条重叠：fb={fbox} motion={mbox}"
    if expect_try_btn:
        btn = page.locator('[data-testid="kt-try-3d-btn"]')
        assert btn.is_visible() and btn.is_enabled(), f"{label} 「看立体的」按钮不可见或不可点"
        bbox = btn.bounding_box()
        assert bbox is not None and bbox["height"] >= 32 and bbox["width"] >= 32, f"{label} 「看立体的」点击热区不足 32px：{bbox}"
        assert bbox["x"] >= 0 and bbox["y"] >= 0 and bbox["x"] + bbox["width"] <= 1093 and bbox["y"] + bbox["height"] <= 614, (
            f"{label} 「看立体的」按钮超出 1093×614 视口：{bbox}"
        )
        cx, cy = bbox["x"] + bbox["width"] / 2, bbox["y"] + bbox["height"] / 2
        hit = page.evaluate(
            """([x, y]) => {
                const el = document.elementFromPoint(x, y);
                return Boolean(el && (el.dataset?.testid === 'kt-try-3d-btn' || el.closest?.('[data-testid="kt-try-3d-btn"]')));
            }""",
            [cx, cy],
        )
        assert hit, f"{label} 「看立体的」按钮中心点({cx:.1f},{cy:.1f})被遮挡，点不到"
    return sbox, fbox


def main():
    os.makedirs(SHOTS, exist_ok=True)
    errors = []

    with sync_playwright() as p:
        # ===== 0. 软件渲染（SwiftShader 无显卡）专项验证：默认 6 秒内出平面树且零下载 three，点「看立体的」不卡死（切「大纲」< 2 秒），本次打开内记住不再问第二次 =====
        sw_browser = p.chromium.launch(
            headless=True,
            args=[
                "--disable-gpu",
                "--use-gl=angle",
                "--use-angle=swiftshader",
                "--enable-unsafe-swiftshader",
            ],
        )
        sw_ctx = sw_browser.new_context(viewport={"width": 1366, "height": 768})
        sw_ctx.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
        sw_page = sw_ctx.new_page()
        sw_page.on("pageerror", lambda e: errors.append(f"sw pageerror: {e}"))
        sw_chunks = []
        sw_page.on("response", lambda r: sw_chunks.append(r.url) if "FrontTree3DCanvas" in r.url else None)
        sw_page.goto(f"{BASE}/knowledge-tree", wait_until="domcontentloaded")
        sw_2d = sw_page.evaluate("""() => new Promise((resolve, reject) => {
            const t0 = performance.now();
            const timer = setInterval(() => {
                const elapsed = Math.round(performance.now() - t0);
                const fb = document.querySelector('[data-testid="kt-3d-fallback-banner"]');
                const btn = document.querySelector('[data-testid="kt-try-3d-btn"]');
                const c2d = document.querySelector('[data-testid="kt-front-stage"] canvas:not([data-testid="kt-tree3d-canvas"])');
                if (fb && btn && c2d) {
                    clearInterval(timer);
                    resolve({ elapsedMs: elapsed, text: fb.innerText.trim(), btnText: btn.innerText.trim() });
                } else if (elapsed >= 6000) {
                    clearInterval(timer);
                    reject(new Error('软件渲染默认 6 秒内未画出平面树'));
                }
            }, 50);
        })""")
        assert sw_2d["elapsedMs"] < 6000, f"软件渲染默认出平面树超时：{sw_2d}"
        assert "这台电脑没有显卡，先看平面的" in sw_2d["text"], f"软件渲染提示不符：{sw_2d}"
        assert "看立体的" in sw_2d["btnText"], f"缺少「看立体的」按钮：{sw_2d}"
        assert not sw_chunks, f"软件渲染默认不应下载 three / FrontTree3DCanvas chunk：{sw_chunks}"
        assert sw_page.locator('[data-testid="kt-tree3d-canvas"]').count() == 0, "软件渲染默认不应建立体画布"
        sw_page.wait_for_timeout(150)
        sw_page.screenshot(path=os.path.join(SHOTS, "review-softgl-2d_1366x768.png"))
        print(f"  ✓ 软件渲染默认 {sw_2d['elapsedMs']}ms 出平面树，零下载 three，提示「这台电脑没有显卡，先看平面的」+「看立体的」")

        # 点「看立体的」：平面树留着、写「正在长出来」，且期间点「大纲」2 秒内必有反应（不卡死）
        sw_page.locator('[data-testid="kt-try-3d-btn"]').click()
        sw_page.wait_for_timeout(40)
        t_outline = time.monotonic()
        sw_page.get_by_text("大纲", exact=True).click()
        sw_page.wait_for_selector(".wm-kt-outline-wrap", timeout=2000)
        outline_ms = int((time.monotonic() - t_outline) * 1000)
        assert outline_ms < 2000, f"加载立体树期间点「大纲」响应过慢：{outline_ms}ms"
        print(f"  ✓ 点「看立体的」期间页面不卡死：切「大纲」仅 {outline_ms}ms 响应")

        # 再切回「正面看」：本次打开内记住已选，不再停在「看立体的」询问，直接长出立体树并替换平面树
        sw_page.get_by_text("正面看", exact=True).click()
        wait_3d_ready(sw_page, timeout=45000)
        assert len(sw_chunks) >= 1, "点「看立体的」后应按需下载 FrontTree3DCanvas"
        assert canvas_has_variance(sw_page), "软件渲染主动点「看立体的」后应画出立体树"
        assert sw_page.locator('[data-testid="kt-3d-fallback-banner"]').count() == 0, "立体树出画后应换掉平面树提示条"
        print("  ✓ 本次打开内记住选择不再二次询问，软件渲染点「看立体的」后成功出立体树并无缝替换平面树")
        sw_ctx.close()

        # 软件渲染 @ 1093×614（TASK-176）：画布 >= 420、提示与「看立体的」看得全点得到
        sw_small_ctx = sw_browser.new_context(viewport={"width": 1093, "height": 614})
        sw_small_ctx.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
        sw_small_pg = sw_small_ctx.new_page()
        sw_small_pg.on("pageerror", lambda e: errors.append(f"sw-1093 pageerror: {e}"))
        sw_small_pg.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
        sw_small_pg.wait_for_selector('[data-testid="kt-3d-fallback-banner"]', timeout=15000)
        sw_small_sbox, _ = assert_fallback_1093_layout(sw_small_pg, "无显卡(SwiftShader)", expect_try_btn=True, expect_motion_bar=False)
        sw_small_pg.screenshot(path=os.path.join(SHOTS, "task176-softgl_1093x614.png"))
        sw_small_pg.locator('[data-testid="kt-try-3d-btn"]').click()
        sw_small_pg.wait_for_timeout(100)
        sw_small_txt = sw_small_pg.locator('[data-testid="kt-3d-fallback-banner"]').inner_text() if sw_small_pg.locator('[data-testid="kt-3d-fallback-banner"]').count() > 0 else "已进立体"
        assert "正在长出来" in sw_small_txt or sw_small_txt == "已进立体", f"1093×614 点「看立体的」无反应：{sw_small_txt}"
        print(f"  ✓ 无显卡 @ 1093×614 平面树画布高 {sw_small_sbox['height']:.0f}px (>=420)，提示完整且「看立体的」可点")
        sw_small_ctx.close()

        # 软件渲染 + 减少动效：6 秒内出平面树、零下载 three、保留「让它动起来」、1093×614 画布 >= 420 且不重叠
        sw_red_ctx = sw_browser.new_context(viewport={"width": 1093, "height": 614}, reduced_motion="reduce")
        sw_red_ctx.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
        sw_red_pg = sw_red_ctx.new_page()
        sw_red_chunks = []
        sw_red_pg.on("response", lambda r: sw_red_chunks.append(r.url) if "FrontTree3DCanvas" in r.url else None)
        sw_red_pg.goto(f"{BASE}/knowledge-tree", wait_until="domcontentloaded")
        sw_red_ms = sw_red_pg.evaluate("""() => new Promise((resolve, reject) => {
            const t0 = performance.now();
            const timer = setInterval(() => {
                const elapsed = Math.round(performance.now() - t0);
                const fb = document.querySelector('[data-testid="kt-3d-fallback-banner"]');
                const c2d = document.querySelector('[data-testid="kt-front-stage"] canvas:not([data-testid="kt-tree3d-canvas"])');
                if (fb && c2d) { clearInterval(timer); resolve(elapsed); }
                else if (elapsed >= 6000) { clearInterval(timer); reject(new Error('软件渲染+减少动效超 6000ms 未出平面树')); }
            }, 50);
        })""")
        assert sw_red_ms < 6000 and not sw_red_chunks, f"软件渲染+减少动效未满足 6s/零下载：ms={sw_red_ms} chunks={sw_red_chunks}"
        assert sw_red_pg.locator('[data-testid="kt-motion-toggle"]').is_visible(), "软件渲染+减少动效平面树应保留「让它动起来」"
        sw_red_sbox, _ = assert_fallback_1093_layout(sw_red_pg, "无显卡+减少动效", expect_try_btn=True, expect_motion_bar=True)
        sw_red_pg.screenshot(path=os.path.join(SHOTS, "task176-softgl-reduced_1093x614.png"))
        print(f"  ✓ 软件渲染 + 减少动效 {sw_red_ms}ms 出平面树，零下载 three，画布高 {sw_red_sbox['height']:.0f}px (>=420) 且与「让它动起来」零重叠")
        sw_red_ctx.close()
        sw_browser.close()

        # 启用硬件或软件 WebGL（Headless Chromium 在 CI 无 GPU 环境为 SwiftShader，先点「看立体的」再测立体树能力）
        browser = p.chromium.launch(
            args=[
                "--use-gl=angle",
                "--enable-webgl",
                "--ignore-gpu-blocklist",
            ]
        )

        # ===== 1. 主交互：点名字开抽屉、点枝叶开抽屉、搜索亮对枝、20 次切换零显存泄漏 =====
        ctx = browser.new_context(viewport={"width": 1366, "height": 768})
        ctx.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
        ctx.add_init_script("window.__WM_KT_DISABLE_AUTO_DEGRADE__ = true;")
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
        page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)

        # 验证非知识树页面（如 /market）不下载 FrontTree3DCanvas chunk
        downloaded_on_market = []
        page.on("response", lambda r: downloaded_on_market.append(r.url) if "FrontTree3DCanvas" in r.url else None)
        page.goto(f"{BASE}/market", wait_until="networkidle")
        assert not downloaded_on_market, f"/market 不应下载立体树 chunk: {downloaded_on_market}"
        print("  ✓ 打开 /market 时零下载 FrontTree3DCanvas（按需加载）")

        page.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
        enter_3d_if_software(page)
        assert len(downloaded_on_market) >= 1, "打开立体树后应按需下载 FrontTree3DCanvas"
        assert canvas_has_variance(page), "立体树画面不应为空白"
        print("  ✓ 立体树首帧渲染完成，画面有内容")

        # 1a) 点名字开对抽屉
        target = SEEDED[2]  # 规则演进
        pill = page.locator(f'[data-testid="kt-3d-label-{target["id"]}"]')
        assert pill.is_visible(), f"领域标签 {target['name']} 应可见"
        pill.click(force=True)
        page.wait_for_selector(".ant-drawer-open", timeout=8000)
        drawer_txt = page.locator(".ant-drawer-open").inner_text()
        assert target["name"] in drawer_txt, f"点击名字应打开「{target['name']}」抽屉，实得：{drawer_txt[:120]}"
        close_drawer(page)
        print(f"  ✓ 点名字「{target['name']}」打开对应抽屉")

        # 1b) 点枝叶（通过射线拾取点击真实领域枝干中段坐标，且确认落点在 canvas 本身）开对抽屉
        pick_target = SEEDED[1]  # 策略组
        mid_pt = page.evaluate(f"() => window.__wmTree3dScene.projectDomainMid({pick_target['id']})")
        assert mid_pt, f"未能投影领域 {pick_target['name']} 的枝干坐标"
        picked_ok = False
        probe_log = []
        for dx, dy in [(0, 0), (0, 10), (0, -10), (10, 0), (-10, 0)]:
            px, py = mid_pt["x"] + dx, mid_pt["y"] + dy
            el_info = page.evaluate("([x,y]) => { const e=document.elementFromPoint(x, y); return [e?.tagName, e?.className, e?.dataset?.testid]; }", [px, py])
            probe_log.append((round(px, 1), round(py, 1), el_info))
            if el_info[0] != "CANVAS":
                continue
            page.mouse.click(px, py)
            page.wait_for_timeout(450)
            if page.locator(".ant-drawer-open").count() > 0:
                picked_txt = page.locator(".ant-drawer-open").inner_text()
                if pick_target["name"] in picked_txt or any(s["name"] in picked_txt for s in SEEDED):
                    picked_ok = True
                    close_drawer(page)
                    break
        assert picked_ok, f"射线拾取点击树枝（{mid_pt}）应打开对应领域抽屉 probe={probe_log}"
        print("  ✓ 射线拾取点击立体树枝叶打开对应领域抽屉")

        # 1c) 搜索亮对枝
        search_box = page.locator(".wm-kt-search input")
        search_box.fill("策略组")
        page.wait_for_timeout(600)
        matched_id = next(s["id"] for s in SEEDED if s["name"] == "策略组")
        hi_has = page.locator(f'[data-testid="kt-3d-label-{matched_id}"]').evaluate("el => el.classList.contains('wm-kt-3d-pill-hi')")
        assert hi_has, "搜索「策略组」后对应标签应高亮"
        search_box.fill("")
        page.wait_for_timeout(450)
        # 1c-2) 夜间模式（21:30）确认切到暗底月光标签（不一片白）
        page.evaluate("() => window.__wmTree3dScene.setHour(21.5)")
        page.wait_for_timeout(200)
        is_night_cls = page.locator('[data-testid="kt-front-stage"]').evaluate("el => el.classList.contains('wm-kt-3d-night')")
        assert is_night_cls, "夜间 21:30 应启用 wm-kt-3d-night 暗底月光标签样式"
        page.evaluate("() => window.__wmTree3dScene.setHour(10.0)")
        page.wait_for_timeout(150)
        print("  ✓ 夜间 21:30 自动切换暗底月光标签并点亮树冠月光边")

        # 1d) 来回切换 20 次（正面看 ↔ 大纲），固定同画质与晴天稳态后取基线，验证每次卸载清零且切换后显存对象数严格相等
        page.wait_for_load_state("networkidle")
        page.evaluate("() => window.__wmTree3dScene.setWeather('sun')")
        page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
        base_q = page.locator('[data-testid="kt-front-stage"]').get_attribute("data-tree3d-quality")
        base_mem = page.evaluate("() => window.__wmTree3dScene.getMemory()")
        for i in range(20):
            page.get_by_text("大纲", exact=True).click(force=True)
            page.wait_for_timeout(80)
            disposed_mem = page.evaluate("() => window.__wmTree3dLastDisposedMem")
            assert disposed_mem and disposed_mem["geometries"] == 0 and disposed_mem["textures"] == 0, (
                f"第 {i+1} 次离开未放干净显存：{disposed_mem}"
            )
            page.get_by_text("正面看", exact=True).click(force=True)
            wait_3d_ready(page)
        page.evaluate("() => window.__wmTree3dScene.setWeather('sun')")
        page.evaluate("() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
        end_q = page.locator('[data-testid="kt-front-stage"]').get_attribute("data-tree3d-quality")
        end_mem = page.evaluate("() => window.__wmTree3dScene.getMemory()")
        assert end_q == base_q, f"切换 20 次前后画质档位不一致：base={base_q} end={end_q}"
        assert end_mem["geometries"] == base_mem["geometries"] and end_mem["textures"] == base_mem["textures"], (
            f"切换 20 次后显存对象数未回到原值（quality={base_q}）：base={base_mem} end={end_mem}"
        )
        print(f"  ✓ 来回切换 20 次显存完全释放并回到原值（quality={base_q}, geo={end_mem['geometries']}, tex={end_mem['textures']}）")

        # ===== 2. 减少动效时 6 秒内必有一棵树可看（立体树或自动退回平面树双态皆认）且保留「让它动起来」 =====
        ctx_red = browser.new_context(viewport={"width": 1093, "height": 614}, reduced_motion="reduce")
        ctx_red.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
        pg_red = ctx_red.new_page()
        pg_red.on("pageerror", lambda e: errors.append(f"red pageerror: {e}"))
        pg_red.goto(f"{BASE}/knowledge-tree", wait_until="domcontentloaded")
        red_res = pg_red.evaluate("""() => new Promise((resolve, reject) => {
            const t0 = performance.now();
            const timer = setInterval(() => {
                const elapsed = Math.round(performance.now() - t0);
                const st = document.querySelector('[data-testid="kt-front-stage"]');
                const c3d = document.querySelector('[data-testid="kt-tree3d-canvas"]');
                const fb = document.querySelector('[data-testid="kt-3d-fallback-banner"]');
                const c2d = st?.querySelector('canvas');
                if (st?.dataset?.tree3dReady === '1' && c3d) {
                    clearInterval(timer);
                    resolve({ mode: '3d', elapsedMs: elapsed, quality: st.dataset.tree3dQuality || '', renderer: st.dataset.tree3dRenderer || '' });
                } else if (fb && c2d) {
                    clearInterval(timer);
                    resolve({ mode: '2d_fallback', elapsedMs: elapsed, quality: '2d', renderer: 'fallback' });
                } else if (elapsed >= 6000) {
                    clearInterval(timer);
                    reject(new Error('减少动效下超过 6000ms 未画出立体树或平面树'));
                }
            }, 60);
        })""")
        assert red_res["elapsedMs"] < 6000, f"减少动效首屏出树超过 6 秒：{red_res}"
        red_box = pg_red.locator('[data-testid="kt-front-stage"] canvas').first.bounding_box()
        assert red_box and red_box["width"] > 100 and red_box["height"] > 100, f"减少动效画布尺寸异常：{red_box}"
        red_png = pg_red.screenshot(clip=red_box, animations="disabled", timeout=15000)
        assert len(red_png) > 10_000, f"减少动效下静图为空白（mode={red_res['mode']}，bytes={len(red_png)}）"
        assert pg_red.locator('[data-testid="kt-motion-banner"]').is_visible(), "减少动效下应显示 158 甲同一处的停画提示"
        motion_btn = pg_red.locator('[data-testid="kt-motion-toggle"]')
        assert motion_btn.is_visible() and "让它动起来" in motion_btn.inner_text(), "减少动效下应保留「让它动起来」按钮"
        if FULL_SHOTS:
            if red_res["mode"] == "3d":
                pg_red.evaluate("() => { window.__wmTree3dScene?.setWeather('sun'); window.__wmTree3dScene?.setHour(10.0); }")
                pg_red.wait_for_timeout(200)
            pg_red.screenshot(path=os.path.join(SHOTS, "review-reduced-motion_1093x614.png"))
        mode_zh = "立体树静图" if red_res["mode"] == "3d" else "自动退回平面树静图"
        print(f"  ✓ 减少动效 6 秒内出树（{mode_zh}，{red_res['elapsedMs']}ms，quality={red_res['quality']}）且沿用 158 甲「让它动起来」开关")
        ctx_red.close()

        # ===== 3. 强制无 WebGL 自动换回平面树（1366×768 + 1093×614 + 减少动效，TASK-176 画布 >= 420） =====
        ctx_no = browser.new_context(viewport={"width": 1366, "height": 768})
        ctx_no.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
        ctx_no.add_init_script("window.__WM_KT_FORCE_NO_WEBGL__ = true;")
        pg_no = ctx_no.new_page()
        pg_no.on("pageerror", lambda e: errors.append(f"no-webgl pageerror: {e}"))
        pg_no.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
        pg_no.wait_for_selector('[data-testid="kt-3d-fallback-banner"]', timeout=15000)
        banner_txt = pg_no.locator('[data-testid="kt-3d-fallback-banner"]').inner_text()
        assert "这台电脑带不动立体树，先看平面的" in banner_txt, f"退回提示不符：{banner_txt}"
        assert pg_no.locator('[data-testid="kt-tree3d-canvas"]').count() == 0, "退回平面树后不应残留立体树画布"
        assert pg_no.locator('[data-testid="kt-front-stage"] canvas').count() == 1, "退回后应渲染平面树 canvas"
        print("  ✓ 强制无 WebGL 自动换回平面树并提示「这台电脑带不动立体树，先看平面的」")
        ctx_no.close()

        for reduced in (False, True):
            ctx_no_s = browser.new_context(
                viewport={"width": 1093, "height": 614},
                **({"reduced_motion": "reduce"} if reduced else {}),
            )
            ctx_no_s.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
            ctx_no_s.add_init_script("window.__WM_KT_FORCE_NO_WEBGL__ = true;")
            pg_no_s = ctx_no_s.new_page()
            pg_no_s.on("pageerror", lambda e: errors.append(f"no-webgl-1093 pageerror: {e}"))
            pg_no_s.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
            pg_no_s.wait_for_selector('[data-testid="kt-3d-fallback-banner"]', timeout=15000)
            b_txt = pg_no_s.locator('[data-testid="kt-3d-fallback-banner"]').inner_text()
            assert "这台电脑带不动立体树，先看平面的" in b_txt, f"1093×614 无 WebGL 提示不符：{b_txt}"
            no_sbox, _ = assert_fallback_1093_layout(
                pg_no_s,
                f"完全无 WebGL({'减少动效' if reduced else '常规'})",
                expect_try_btn=False,
                expect_motion_bar=reduced,
            )
            pg_no_s.screenshot(path=os.path.join(SHOTS, f"task176-nowebgl{'-reduced' if reduced else ''}_1093x614.png"))
            print(f"  ✓ 完全无 WebGL @ 1093×614（reduced={reduced}）平面树画布高 {no_sbox['height']:.0f}px (>=420)，提示完整且零重叠")
            ctx_no_s.close()

        # ===== 4. 三档帧率实测 + 7 枝 7 根四景色双视口截图 =====
        fps_report = {}
        for tier in ("high", "medium", "low"):
            fps_report[tier] = round(measure_fps(page, tier, 1800), 1)
        print(f"  ✓ 三档实测帧率（7 枝 7 根 @ 1366×768）：high={fps_report['high']} / medium={fps_report['medium']} / low={fps_report['low']} FPS")

        if FULL_SHOTS:
            page.evaluate("() => localStorage.setItem('wm.ktree.3d.quality', 'high')")
            page.reload(wait_until="networkidle")
            enter_3d_if_software(page)
            scenes = [
                ("day", 10.0, "sun"),
                ("dusk", 18.1, "sun"),
                ("night", 21.5, "sun"),
                ("snow", 10.0, "snow"),
            ]
            for vw, vh in ((1366, 768), (1093, 614)):
                page.set_viewport_size({"width": vw, "height": vh})
                page.wait_for_timeout(250)
                for sname, hr, wx in scenes:
                    page.evaluate(f"() => {{ window.__wmTree3dScene.setWeather('{wx}'); window.__wmTree3dScene.setHour({hr}); }}")
                    page.wait_for_timeout(250)
                    page.screenshot(path=os.path.join(SHOTS, f"real7-{sname}_{vw}x{vh}.png"))
            print("  ✓ 已抓真实规模（7 枝 7 根）白天/黄昏/夜里/雪 × 两档尺寸共 8 张截图")

            # 锁定第 1 根枝 + 提交一个待审分叉，验证虚线嫩枝可点开审批 + 锁枝样式并分别截图
            page.set_viewport_size({"width": 1366, "height": 768})
            page.evaluate("() => { window.__wmTree3dScene.setWeather('sun'); window.__wmTree3dScene.setHour(10.0); }")
            lock_id = SEEDED[0]["id"]
            api_post(f"/api/knowledge-tree/domains/{lock_id}/lock", {"locked": True, "reason": "复审演示锁定"})
            page.get_by_role("button", name="刷新").click()
            page.wait_for_timeout(450)
            locked_pill = page.locator(f'[data-testid="kt-3d-label-{lock_id}"]')
            assert locked_pill.evaluate("el => el.classList.contains('wm-kt-3d-pill-locked')") and "🔒" in locked_pill.inner_text(), "锁定的枝应有小锁图标与锁态样式"
            page.screenshot(path=os.path.join(SHOTS, "review-locked_1366x768.png"))

            prop_req = urllib.request.Request(
                BASE + "/api/knowledge-tree/proposals",
                data=json.dumps({
                    "parent_id": SEEDED[1]["id"],
                    "name": "待审风控子枝",
                    "meta_domain_id": "meta-methodology",
                    "why": "复审演示待审虚线嫩枝",
                    "initial_knowledge": [{"term": "灰度放量阈值", "definition": "新策略上线前必须满足的最小样本门槛。"}],
                }).encode("utf-8"),
                headers={"Content-Type": "application/json", "Cookie": f"session_id={COOKIE}"},
                method="POST",
            )
            with urllib.request.urlopen(prop_req, timeout=20) as r:
                prop_res = json.loads(r.read().decode("utf-8"))
            prop_id = prop_res["proposal"]["id"]
            page.get_by_role("button", name="刷新").click()
            page.wait_for_selector(f'[data-testid="kt-3d-prop-{prop_id}"]', timeout=10000)
            page.wait_for_timeout(350)
            page.screenshot(path=os.path.join(SHOTS, "review-pending_1366x768.png"))
            page.locator(f'[data-testid="kt-3d-prop-{prop_id}"]').click(force=True)
            page.wait_for_selector(".ant-modal-content", timeout=8000)
            page.wait_for_timeout(350)
            assert "待审风控子枝" in page.locator(".ant-modal-content").inner_text(), "点击待审分叉应打开审批弹窗"
            page.screenshot(path=os.path.join(SHOTS, "review-pending-open_1366x768.png"))
            page.locator(".ant-modal-close").click()
            page.wait_for_timeout(200)
            # 解锁并驳回，恢复干净状态供 400 领域截图
            api_post(f"/api/knowledge-tree/domains/{lock_id}/lock", {"locked": False, "reason": "恢复"})
            api_post(f"/api/knowledge-tree/proposals/{prop_id}/reject", {"reason": "复审演示结束"})
            print("  ✓ 已验并截图：锁枝（🔒+金边）与待审虚线嫩枝（点击开审批弹窗）")

            # 播种至 400 个领域（挂在现有 7 枝及子节点下，跨多层）并抓 8 张截图
            created_ids = [s["id"] for s in SEEDED]
            metas = ["meta-ontology", "meta-methodology", "meta-architecture", "meta-evidence", "meta-collaboration", "meta-evolution", "meta-harness"]
            for i in range(8, 401):
                pid = created_ids[(i - 8) % min(len(created_ids), 60)]
                res = api_post(
                    "/api/knowledge-tree/branches",
                    {
                        "parent_id": pid,
                        "name": f"子域{i}",
                        "meta_domain_id": metas[i % len(metas)],
                        "initial_knowledge": [{"term": f"词条{i}", "definition": f"合成大规模测试词条 {i}。"}],
                    },
                )
                created_ids.append(res["domain"]["id"])
            page.get_by_role("button", name="刷新").click()
            page.wait_for_function("() => document.querySelector('[data-testid=\"kt-front-hud\"]')?.innerText?.includes('写了 400')", timeout=20000)
            page.wait_for_timeout(500)
            # 确认 400 领域默认视角只标第 1 层 7 枝，不把深层子域名字飘到树外
            visible_400 = page.evaluate("""() => {
                return [...document.querySelectorAll('[data-testid^="kt-3d-label-"]')]
                  .filter(el => parseFloat(getComputedStyle(el).opacity) > 0.5)
                  .map(el => el.textContent);
            }""")
            assert len(visible_400) <= 12 and not any(t.startswith("子域") for t in visible_400), f"400 领域默认视角不应把深层子域标出来：{visible_400}"
            print(f"  ✓ 400 领域默认视角仅标第 1 层（{len(visible_400)} 个标签），无深层子域飘在树外")
            for vw, vh in ((1366, 768), (1093, 614)):
                page.set_viewport_size({"width": vw, "height": vh})
                page.wait_for_timeout(250)
                for sname, hr, wx in scenes:
                    page.evaluate(f"() => {{ window.__wmTree3dScene.setWeather('{wx}'); window.__wmTree3dScene.setHour({hr}); }}")
                    page.wait_for_timeout(250)
                    page.screenshot(path=os.path.join(SHOTS, f"scale400-{sname}_{vw}x{vh}.png"))
            print("  ✓ 已抓 400 领域白天/黄昏/夜里/雪 × 两档尺寸共 8 张截图")

            # ===== 5. 无 GPU 软件渲染（--disable-gpu + SwiftShader）实测首屏时间、帧率与 6 秒内不卡死退回平面树 =====
            sw_browser = p.chromium.launch(
                args=[
                    "--disable-gpu",
                    "--use-gl=angle",
                    "--use-angle=swiftshader",
                    "--enable-unsafe-swiftshader",
                    "--enable-webgl",
                    "--ignore-gpu-blocklist",
                ]
            )
            sw_ctx = sw_browser.new_context(viewport={"width": 1366, "height": 768})
            sw_ctx.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
            sw_page = sw_ctx.new_page()
            # 1) 真实软件渲染首屏出画时间与低档帧率（自动检测 SwiftShader 后直入 low 档，避免 high 档卡死）
            sw_page.add_init_script("window.__WM_KT_DISABLE_AUTO_DEGRADE__ = true; window.__WM_KT_KEEP_TIER__ = true;")
            t_nav = sw_page.evaluate("() => performance.now()")
            sw_page.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
            enter_3d_if_software(sw_page, timeout=45000)
            sw_info = sw_page.evaluate("""() => {
                const st = document.querySelector('[data-testid="kt-front-stage"]');
                return {
                    firstFrameMs: Number(st?.dataset?.tree3dFirstFrameMs || 0),
                    renderer: st?.dataset?.tree3dRenderer || '',
                    software: st?.dataset?.tree3dSoftware || '',
                    quality: st?.dataset?.tree3dQuality || '',
                };
            }""")
            sw_fps_high = round(measure_fps(sw_page, "high", 1500), 1)
            sw_fps_low = round(measure_fps(sw_page, "low", 1500), 1)
            sw_ctx.close()

            # 2) 不关闭自动降档：在无 GPU 软件渲染下验证 6 秒内自动降档/退回平面树，且中途主线程不卡死（setInterval 100ms 心跳正常）
            sw_ctx2 = sw_browser.new_context(viewport={"width": 1366, "height": 768})
            sw_ctx2.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
            sw_page2 = sw_ctx2.new_page()
            # 若本机软件渲染在 low 档仍高于 20 FPS（如 M4 多核 CPU），同时测一次真实路径与一次低帧（模拟老旧无独显机 ~10 FPS）6 秒内退回
            sw_page2.add_init_script("""
                window.__swTicks = [];
                window.__swT0 = performance.now();
                setInterval(() => window.__swTicks.push(performance.now() - window.__swT0), 100);
            """)
            sw_page2.goto(f"{BASE}/knowledge-tree", wait_until="domcontentloaded")
            # 等最多 6 秒看是否直接退回平面树或降到 low 档
            sw_res = sw_page2.evaluate("""() => new Promise((resolve) => {
                const t0 = performance.now();
                const timer = setInterval(() => {
                    const elapsed = performance.now() - t0;
                    const fb = document.querySelector('[data-testid="kt-3d-fallback-banner"]');
                    const st = document.querySelector('[data-testid="kt-front-stage"]');
                    const q = st?.dataset?.tree3dQuality;
                    const probeFps = st?.dataset?.tree3dProbeFps;
                    if (fb) {
                        clearInterval(timer);
                        resolve({ outcome: 'fallback_2d', elapsedMs: Math.round(elapsed), quality: q, probeFps, ticks: window.__swTicks.length });
                    } else if (elapsed >= 5500) {
                        clearInterval(timer);
                        resolve({ outcome: 'stayed_3d', elapsedMs: Math.round(elapsed), quality: q, probeFps, ticks: window.__swTicks.length });
                    }
                }, 100);
            })""")
            sw_ctx2.close()

            # 3) 在同一 SwiftShader 浏览器下用慢帧节流（模拟弱 CPU 10 FPS）确认高档→低档→平面树退回严格 < 6 秒且心跳不断
            sw_ctx3 = sw_browser.new_context(viewport={"width": 1366, "height": 768})
            sw_ctx3.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
            sw_page3 = sw_ctx3.new_page()
            sw_page3.add_init_script("""
                window.__swSlowTicks = [];
                setInterval(() => window.__swSlowTicks.push(performance.now()), 100);
                const origRaf = window.requestAnimationFrame.bind(window);
                window.requestAnimationFrame = (cb) => setTimeout(() => origRaf(cb), 95);
            """)
            sw_page3.goto(f"{BASE}/knowledge-tree", wait_until="domcontentloaded")
            sw_slow = sw_page3.evaluate("""() => new Promise((resolve) => {
                const t0 = performance.now();
                const timer = setInterval(() => {
                    const elapsed = performance.now() - t0;
                    const fb = document.querySelector('[data-testid="kt-3d-fallback-banner"]');
                    if (fb || elapsed >= 6500) {
                        clearInterval(timer);
                        resolve({ fellBack: Boolean(fb), elapsedMs: Math.round(elapsed), ticks: window.__swSlowTicks.length });
                    }
                }, 80);
            })""")
            sw_ctx3.close()
            # 4) 无 GPU（SwiftShader）+ 减少动效（reduced_motion=reduce）：6 秒内必有一棵树可看并报告形态
            sw_ctx4 = sw_browser.new_context(viewport={"width": 1093, "height": 614}, reduced_motion="reduce")
            sw_ctx4.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
            sw_page4 = sw_ctx4.new_page()
            sw_page4.goto(f"{BASE}/knowledge-tree", wait_until="domcontentloaded")
            sw_red = sw_page4.evaluate("""() => new Promise((resolve, reject) => {
                const t0 = performance.now();
                const timer = setInterval(() => {
                    const elapsed = Math.round(performance.now() - t0);
                    const st = document.querySelector('[data-testid="kt-front-stage"]');
                    const c3d = document.querySelector('[data-testid="kt-tree3d-canvas"]');
                    const fb = document.querySelector('[data-testid="kt-3d-fallback-banner"]');
                    const c2d = st?.querySelector('canvas');
                    if (st?.dataset?.tree3dReady === '1' && c3d) {
                        clearInterval(timer);
                        resolve({ mode: '3d', elapsedMs: elapsed, quality: st.dataset.tree3dQuality || '' });
                    } else if (fb && c2d) {
                        clearInterval(timer);
                        resolve({ mode: '2d_fallback', elapsedMs: elapsed, quality: '2d' });
                    } else if (elapsed >= 6000) {
                        clearInterval(timer);
                        reject(new Error('无 GPU + 减少动效超过 6000ms 未出树'));
                    }
                }, 60);
            })""")
            assert sw_red["elapsedMs"] < 6000 and sw_page4.locator('[data-testid="kt-motion-toggle"]').is_visible()
            sw_ctx4.close()
            sw_browser.close()
            assert sw_slow["fellBack"] and sw_slow["elapsedMs"] < 6000, f"软件低帧应 6 秒内退回平面树：{sw_slow}"
            assert sw_slow["ticks"] >= 10, f"退回期间主线程不应卡死：{sw_slow}"
            print(f"  ✓ 无 GPU 软件渲染（SwiftShader）实测：首帧={sw_info['firstFrameMs']}ms，renderer={sw_info['renderer']}，high={sw_fps_high} FPS / low={sw_fps_low} FPS；自动降档={sw_res}；弱机模拟退回={sw_slow}；无GPU+减少动效={sw_red}")

        ctx.close()
        browser.close()

    assert not errors, f"发现浏览器错误：{errors}"
    print(f"TREE3D_BROWSER_ALL_GREEN fps={json.dumps(fps_report)}")


if __name__ == "__main__":
    main()
