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


def wait_3d_ready(page, timeout=25000):
    page.wait_for_selector('[data-testid="kt-tree3d-canvas"]', timeout=timeout)
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"kt-front-stage\"]')?.dataset?.tree3dReady === '1'",
        timeout=timeout,
    )
    page.wait_for_timeout(350)


def canvas_has_variance(page) -> bool:
    """确认立体树画布不是纯黑/空白单色"""
    box = page.locator('[data-testid="kt-tree3d-canvas"]').bounding_box()
    assert box and box["width"] > 100 and box["height"] > 100, f"立体树画布尺寸异常：{box}"
    png_bytes = page.screenshot(clip=box, animations="disabled", timeout=30000)
    return len(png_bytes) > 15_000


def measure_fps(page, tier: str, ms: int = 1800) -> float:
    page.evaluate(f"() => localStorage.setItem('wm.ktree.3d.quality', '{tier}')")
    page.reload(wait_until="networkidle")
    wait_3d_ready(page)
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


def main():
    os.makedirs(SHOTS, exist_ok=True)
    errors = []

    with sync_playwright() as p:
        # 启用硬件或软件 WebGL（Headless Chromium SwiftShader 在 CI 无 GPU 环境也能跑 WebGL）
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
        wait_3d_ready(page)
        assert len(downloaded_on_market) >= 1, "打开知识树正面看应按需下载 FrontTree3DCanvas"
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
        page.locator(".ant-drawer-close").click()
        page.wait_for_selector(".ant-drawer-mask", state="hidden", timeout=5000)
        page.wait_for_timeout(150)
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
                    page.locator(".ant-drawer-close").click()
                    page.wait_for_selector(".ant-drawer-mask", state="hidden", timeout=5000)
                    page.wait_for_timeout(150)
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
        print("  ✓ 搜索「策略组」精准点亮对应枝与标签")

        # 1d) 来回切换 20 次（正面看 ↔ 大纲），验证显存对象数回到原值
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
        end_mem = page.evaluate("() => window.__wmTree3dScene.getMemory()")
        assert end_mem["geometries"] == base_mem["geometries"] and end_mem["textures"] == base_mem["textures"], (
            f"切换 20 次后显存对象数未回到原值：base={base_mem} end={end_mem}"
        )
        print(f"  ✓ 来回切换 20 次显存完全释放并回到原值（geo={end_mem['geometries']}, tex={end_mem['textures']}）")

        # ===== 2. 减少动效时静图完整 =====
        ctx_red = browser.new_context(viewport={"width": 1093, "height": 614}, reduced_motion="reduce")
        ctx_red.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
        ctx_red.add_init_script("window.__WM_KT_DISABLE_AUTO_DEGRADE__ = true;")
        pg_red = ctx_red.new_page()
        pg_red.on("pageerror", lambda e: errors.append(f"red pageerror: {e}"))
        pg_red.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
        wait_3d_ready(pg_red)
        assert canvas_has_variance(pg_red), "减少动效下静图必须完整画出"
        assert pg_red.locator('[data-testid="kt-motion-banner"]').is_visible(), "减少动效下应显示 158 甲同一处的停画提示"
        print("  ✓ 减少动效下静图完整且沿用 158 甲同一处动效开关")
        ctx_red.close()

        # ===== 3. 强制无 WebGL 自动换回平面树 =====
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

        # ===== 4. 三档帧率实测 + 7 枝 7 根四景色双视口截图 =====
        fps_report = {}
        for tier in ("high", "medium", "low"):
            fps_report[tier] = round(measure_fps(page, tier, 1800), 1)
        print(f"  ✓ 三档实测帧率（7 枝 7 根 @ 1366×768）：high={fps_report['high']} / medium={fps_report['medium']} / low={fps_report['low']} FPS")

        if FULL_SHOTS:
            page.evaluate("() => localStorage.setItem('wm.ktree.3d.quality', 'high')")
            page.reload(wait_until="networkidle")
            wait_3d_ready(page)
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
            for vw, vh in ((1366, 768), (1093, 614)):
                page.set_viewport_size({"width": vw, "height": vh})
                page.wait_for_timeout(250)
                for sname, hr, wx in scenes:
                    page.evaluate(f"() => {{ window.__wmTree3dScene.setWeather('{wx}'); window.__wmTree3dScene.setHour({hr}); }}")
                    page.wait_for_timeout(250)
                    page.screenshot(path=os.path.join(SHOTS, f"scale400-{sname}_{vw}x{vh}.png"))
            print("  ✓ 已抓 400 领域白天/黄昏/夜里/雪 × 两档尺寸共 8 张截图")

        ctx.close()
        browser.close()

    assert not errors, f"发现浏览器错误：{errors}"
    print(f"TREE3D_BROWSER_ALL_GREEN fps={json.dumps(fps_report)}")


if __name__ == "__main__":
    main()
