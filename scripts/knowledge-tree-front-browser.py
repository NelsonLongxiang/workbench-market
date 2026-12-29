#!/usr/bin/env python3
"""知识树「正面看」真实浏览器验证、天气与昼夜截图、对比度实测与第 5 层刮风 30 倍真机帧率基准。"""
import json
import os
import sys
import urllib.request
from playwright.sync_api import sync_playwright

cfg_path = sys.argv[1]
with open(cfg_path, "r", encoding="utf-8") as f:
    cfg = json.load(f)

BASE = cfg["base"]
COOKIE = cfg["sessionCookie"]
ADMIN = cfg["adminToken"]
SHOTS = cfg["shotsDir"]
SCENARIOS = cfg["scenarios"]


def api_post(path, body):
    req = urllib.request.Request(
        BASE + path,
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json", "X-Admin-Token": ADMIN},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode("utf-8"))


def wait_canvas_painted(page, wait_ms=450):
    page.wait_for_selector('[data-testid="kt-front-stage"] canvas', timeout=15000)
    page.wait_for_timeout(wait_ms)
    painted = page.evaluate(
        """() => {
        const cv = document.querySelector('[data-testid="kt-front-stage"] canvas');
        if (!cv || cv.width === 0 || cv.height === 0) return false;
        const ctx = cv.getContext('2d');
        const d = ctx.getImageData(Math.floor(cv.width * 0.5), Math.floor(cv.height * 0.5), 1, 1).data;
        return d[3] > 0;
    }"""
    )
    assert painted, "正面看画布未绘制像素"


def mock_beijing_time_script(iso_utc):
    """覆盖 Date 初始点以复现指定北京时刻（晴天 10:00、黄昏 18:45、夜晚 22:00），同时保留 performance.now 正常走时"""
    return f"""
    (() => {{
      const baseMs = Date.parse('{iso_utc}');
      const realPerfStart = performance.now();
      const RealDate = Date;
      class FixedStartDate extends RealDate {{
        constructor(...args) {{
          if (args.length === 0) super(baseMs + Math.floor(performance.now() - realPerfStart));
          else super(...args);
        }}
        static now() {{ return baseMs + Math.floor(performance.now() - realPerfStart); }}
      }}
      window.Date = FixedStartDate;
    }})();
    """


def measure_hud_contrast(page):
    """实测左上 HUD 主字、次字、时刻字对其渲染底色的 WCAG 2.1 对比度"""
    return page.evaluate(
        """() => {
        const parseRgb = (s) => {
          const m = /rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/.exec(s || '');
          return m ? [+m[1], +m[2], +m[3]] : [255, 255, 255];
        };
        const lum = ([r, g, b]) => {
          const c = [r, g, b].map((v) => {
            const u = v / 255;
            return u <= 0.03928 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
          });
          return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        };
        const cr = (fg, bg) => {
          const l1 = lum(fg), l2 = lum(bg);
          return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2));
        };
        const hud = document.querySelector('[data-testid="kt-front-hud"]');
        const main = hud.querySelector('.wm-kt-front-hud-main');
        const sub = hud.querySelector('.wm-kt-front-hud-sub');
        const clk = hud.querySelector('.wm-kt-front-hud-clock');
        const bg = parseRgb(getComputedStyle(hud).backgroundColor);
        const cv = document.querySelector('[data-testid="kt-front-stage"] canvas');
        return {
          bg: getComputedStyle(hud).backgroundColor,
          mainCR: cr(parseRgb(getComputedStyle(main).color), bg),
          subCR: cr(parseRgb(getComputedStyle(sub).color), bg),
          clockCR: cr(parseRgb(getComputedStyle(clk).color), bg),
          skyTop: cv?.dataset?.skyTop || '',
          weather: cv?.dataset?.weather || '',
          hour: cv?.dataset?.hour || '',
        };
    }"""
    )


def select_antd(page, testid, option_text):
    page.locator(f'[data-testid="{testid}"]').click()
    page.locator(".ant-select-dropdown:visible .ant-select-item-option").filter(has_text=option_text).first.click()
    page.wait_for_timeout(150)


with sync_playwright() as p:
    browser = p.chromium.launch()
    console_errors = []
    page_errors = []

    def new_ctx(width, height, reduced=False):
        ctx = browser.new_context(
            viewport={"width": width, "height": height},
            reduced_motion="reduce" if reduced else "no-preference",
        )
        ctx.add_cookies([{"name": "session_id", "value": COOKIE, "url": BASE}])
        ctx.add_init_script("window.__WM_KT_FORCE_NO_WEBGL__ = true;")
        pg = ctx.new_page()
        pg.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
        pg.on("pageerror", lambda e: page_errors.append(str(e)))
        return ctx, pg

    # ── 一、真实后端交互验收（正面看收起统计卡与说明、全高铺底、天气/倍速持久化、重放、悬停、切大纲与「真写了」）──
    print("一、真实后端 E2E：全高画布、收起统计卡、天气/倍速持久化、建分叉、悬停开抽屉、大纲与「真写了」")
    ctx, pg = new_ctx(1366, 768)
    pg.add_init_script(mock_beijing_time_script("2026-12-29T02:00:00Z"))  # 北京时间 10:00
    pg.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
    wait_canvas_painted(pg)

    # 1. 默认进入「正面看」：收起四张数字卡与页头说明，画布直铺到窗口底边，无「大纲（键盘/读屏）」按钮和常驻左下提示条
    active_seg = pg.locator(".ant-segmented-item-selected").nth(1).inner_text().strip()
    assert active_seg == "正面看", f"默认视角应为正面看，实际 {active_seg}"
    assert pg.locator(".wm-kt-stat-row").count() == 0, "正面看时应收起四张数字卡"
    assert pg.locator(".wm-kt-intro-bar").count() == 0, "正面看时应收起页头说明"
    assert pg.get_by_role("button", name="大纲（键盘/读屏）").count() == 0, "画布内不应保留「大纲（键盘/读屏）」按钮"
    assert pg.locator(".wm-kt-front-tip").count() == 0, "画布左下不应保留常驻提示条"
    stage_box = pg.locator('[data-testid="kt-front-stage"]').bounding_box()
    assert stage_box is not None and stage_box["height"] >= 540 and stage_box["y"] + stage_box["height"] >= 730, (
        f"1366×768 正面看画布应铺到窗口底边：{stage_box}"
    )

    hud = pg.locator('[data-testid="kt-front-hud"]').inner_text()
    assert "枝位 12，写了 0" in hud and "10:" in hud, f"0 领域 HUD 与北京时间起点不符：{hud}"
    empty_card = pg.locator('[data-testid="kt-front-empty"]').inner_text()
    assert "根已经扎好了，等第一根枝" in empty_card and "种下第一个领域，它就会长出叶子。" in empty_card, f"空树卡片文案不符：{empty_card}"
    empty_btn = pg.locator('[data-testid="kt-front-empty"] button')
    assert empty_btn.is_visible() and empty_btn.inner_text().strip() in ("种下第一个领域", "提交分叉"), (
        f"0 领域应显示空树分叉按钮：{empty_btn.inner_text() if empty_btn.count() else 'missing'}"
    )

    # 2. 天气与倍速下拉持久化（刷新后仍记住，且不改写领域/词条/年轮数）
    select_antd(pg, "kt-weather-select", "下雨")
    select_antd(pg, "kt-speed-select", "5 倍")
    assert pg.evaluate("() => localStorage.getItem('wm.ktree.weather')") == "rain"
    assert pg.evaluate("() => localStorage.getItem('wm.ktree.speed')") == "5"
    pg.reload(wait_until="networkidle")
    wait_canvas_painted(pg)
    assert "下雨" in pg.locator('[data-testid="kt-weather-select"]').inner_text()
    assert "5 倍" in pg.locator('[data-testid="kt-speed-select"]').inner_text()
    assert "枝位 12，写了 0" in pg.locator('[data-testid="kt-front-hud"]').inner_text()
    select_antd(pg, "kt-weather-select", "自己变")
    select_antd(pg, "kt-speed-select", "1 倍")

    # 3. 经真实后端写入第 1 层与第 2 层领域
    b1 = api_post(
        "/api/knowledge-tree/branches",
        {
            "parent_id": 0,
            "name": "清结算域",
            "meta_domain_id": "meta-architecture",
            "initial_knowledge": [{"term": "日终轧差", "definition": "汇总当日应收应付净额结算。"}],
        },
    )
    b2 = api_post(
        "/api/knowledge-tree/branches",
        {
            "parent_id": b1["domain"]["id"],
            "name": "备付金核对",
            "meta_domain_id": "meta-evidence",
            "initial_knowledge": [{"term": "T+1对账", "definition": "次日逐笔核对渠道与总账。"}],
        },
    )
    assert b2["domain"]["depth"] == 2
    pg.get_by_role("button", name="刷新").click()
    pg.wait_for_timeout(700)
    hud2 = pg.locator('[data-testid="kt-front-hud"]').inner_text()
    assert "第 2 层" in hud2 and "枝位 108，写了 2" in hud2, f"写入后 HUD 不符：{hud2}"

    # 4. 拖动旋转 + 悬停浮现领域名 + 点击开抽屉
    cv = pg.locator('[data-testid="kt-front-stage"] canvas')
    box = cv.bounding_box()
    pg.mouse.move(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
    pg.mouse.down()
    pg.mouse.move(box["x"] + box["width"] * 0.62, box["y"] + box["height"] * 0.5, steps=6)
    pg.mouse.up()
    pg.wait_for_timeout(200)

    found_drawer = False
    for ry in [0.18, 0.26, 0.34, 0.42, 0.50, 0.58]:
        for rx in [0.32, 0.40, 0.48, 0.54, 0.62, 0.68]:
            px = box["x"] + box["width"] * rx
            py = box["y"] + box["height"] * ry
            pg.mouse.move(px, py)
            pg.wait_for_timeout(35)
            tip_loc = pg.locator('[data-testid="kt-front-hover-tip"]')
            if tip_loc.count() > 0:
                tip = tip_loc.inner_text()
                if "清结算域" in tip or "备付金核对" in tip:
                    pg.mouse.click(px, py)
                    pg.wait_for_timeout(350)
                    if pg.locator(".ant-drawer-open").is_visible():
                        found_drawer = True
                        pg.keyboard.press("Escape")
                        pg.wait_for_timeout(200)
                        break
        if found_drawer:
            break
    assert found_drawer, "悬停/点击正面看枝条未能打开详情抽屉"
    print("  ✓ 悬停浮现领域名且点击打开现有抽屉")

    # 5. 「从种子长起」启停正常，受倍速控制
    pg.get_by_role("button", name="从种子长起").click()
    pg.wait_for_timeout(180)
    assert pg.get_by_role("button", name="停一下").is_visible()
    pg.get_by_role("button", name="停一下").click()

    # 6. 「玩法」弹窗含操作提示与天气/时间一句说明
    pg.get_by_role("button", name="玩法").click()
    pg.wait_for_timeout(250)
    modal_txt = pg.locator(".ant-modal-body").inner_text()
    assert "拖动可绕着树看" in modal_txt and "天气与昼夜只是景色" in modal_txt, f"玩法说明缺失：{modal_txt}"
    pg.get_by_role("button", name="知道了").click()
    pg.wait_for_timeout(200)

    # 7. 切至「大纲」：统计卡与新页头说明重新出现，第 3 张卡为「真写了」
    pg.locator(".ant-segmented-item").filter(has_text="大纲").first.click()
    pg.wait_for_timeout(250)
    assert pg.locator(".wm-kt-outline-wrap").is_visible()
    assert pg.locator(".wm-kt-stat-row").is_visible(), "非正面看应照旧显示四张数字卡"
    intro_txt = pg.locator(".wm-kt-intro").inner_text().strip()
    assert intro_txt == "大家一起养的知识树：往下分叉，树长高；写得越多，树干越粗。", f"页头说明不符：{intro_txt}"
    stat3 = pg.locator(".wm-kt-stat-card").nth(2).inner_text()
    assert "真写了" in stat3 and "2 个领域、2 条词，下一圈还差" in stat3, f"「真写了」卡不符：{stat3}"
    print("  ✓ 其余视图恢复四张卡（含「真写了」卡与新页头说明）且「大纲」入口正常")
    ctx.close()

    # ── 二、reduced-motion 停画、右下角「让它动起来/停住」持久覆盖、选倍速即动、7 根枝 7 个名字 + 主题解耦 ──
    print("二、reduced-motion 停画与用户「让它动起来」覆盖 + 选倍速即动 + 7 根枝 7 个名字 + 天空与主题解耦")
    ctx_r, pg_r = new_ctx(1093, 614, reduced=True)
    pg_r.add_init_script(mock_beijing_time_script("2026-12-29T02:00:00Z"))  # 北京 10:00 白昼
    pg_r.add_init_script("localStorage.setItem('wm.theme', 'dark');")
    pg_r.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
    wait_canvas_painted(pg_r)

    sbox_1093 = pg_r.locator('[data-testid="kt-front-stage"]').bounding_box()
    assert sbox_1093 is not None and sbox_1093["y"] + sbox_1093["height"] <= 618 and sbox_1093["height"] >= 420, (
        f"1093×614 正面看画布高度/底边异常：{sbox_1093}"
    )
    h_before = pg_r.locator('[data-testid="kt-front-stage"] canvas').get_attribute("data-hour")
    sky_dark_theme_day = pg_r.locator('[data-testid="kt-front-stage"] canvas').get_attribute("data-sky-top")
    hud_bg_dark = pg_r.evaluate("() => getComputedStyle(document.querySelector('[data-testid=\"kt-front-hud\"]')).backgroundColor")

    # 1. 没点之前照系统设置停着：右下角出提示条 + 两帧画布像素完全相同
    banner = pg_r.locator('[data-testid="kt-motion-banner"]')
    assert banner.is_visible(), "reduced-motion 停画时右下角应显示提示条"
    assert "你的电脑关了动画效果，树先停着。" in banner.inner_text(), f"提示条文案不符：{banner.inner_text()}"
    assert pg_r.locator('[data-testid="kt-motion-toggle"]').inner_text().strip() == "让它动起来"

    def snap_canvas(page):
        return page.evaluate("() => document.querySelector('[data-testid=\"kt-front-stage\"] canvas').toDataURL('image/png')")

    f1 = snap_canvas(pg_r)
    raf_ticks = pg_r.evaluate(
        """() => new Promise((resolve) => {
        let n = 0;
        const orig = window.requestAnimationFrame;
        window.requestAnimationFrame = (cb) => { n++; return orig(cb); };
        setTimeout(() => { window.requestAnimationFrame = orig; resolve(n); }, 500);
    })"""
    )
    f2 = snap_canvas(pg_r)
    h_after = pg_r.locator('[data-testid="kt-front-stage"] canvas').get_attribute("data-hour")
    assert raf_ticks <= 2 and h_before == h_after and f1 == f2, (
        f"reduced-motion 点前应完全停画且两帧相同：raf={raf_ticks} {h_before}->{h_after} same={f1 == f2}"
    )

    # 2. 点「让它动起来」后立刻动起来（两帧不同），按钮切为「停住」，刷新后仍然动着
    pg_r.locator('[data-testid="kt-motion-toggle"]').click()
    pg_r.wait_for_timeout(150)
    assert pg_r.locator('[data-testid="kt-motion-toggle"]').inner_text().strip() == "停住"
    f3 = snap_canvas(pg_r)
    pg_r.wait_for_timeout(550)
    f4 = snap_canvas(pg_r)
    assert f3 != f4, "点击「让它动起来」后两帧画布应发生变化"

    pg_r.reload(wait_until="networkidle")
    wait_canvas_painted(pg_r)
    assert pg_r.locator('[data-testid="kt-motion-toggle"]').inner_text().strip() == "停住", "刷新后应记住用户已点开动画"
    f5 = snap_canvas(pg_r)
    pg_r.wait_for_timeout(550)
    f6 = snap_canvas(pg_r)
    assert f5 != f6, "刷新后仍应保持动画运行"

    # 3. 点「停住」恢复停画，再选倍速「5 倍」也算要它动 → 直接动且记住
    pg_r.locator('[data-testid="kt-motion-toggle"]').click()
    pg_r.wait_for_timeout(150)
    assert pg_r.locator('[data-testid="kt-motion-toggle"]').inner_text().strip() == "让它动起来"
    select_antd(pg_r, "kt-speed-select", "5 倍")
    pg_r.wait_for_timeout(150)
    assert pg_r.locator('[data-testid="kt-motion-toggle"]').inner_text().strip() == "停住", "选倍速后应自动开动"
    fs1 = snap_canvas(pg_r)
    pg_r.wait_for_timeout(550)
    fs2 = snap_canvas(pg_r)
    assert fs1 != fs2, "选倍速后两帧画布应发生变化"

    # 4. 7 根枝（含「规则演进」）7 个名字全标
    def route_d1_seven(route):
        url = route.request.url
        sc = SCENARIOS["d1-seven"]
        if "/api/knowledge-tree/state" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["state"], ensure_ascii=False))
        elif "/api/knowledge-tree/tree" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["tree"], ensure_ascii=False))
        elif "/api/knowledge-tree/rings" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["rings"], ensure_ascii=False))
        else:
            route.continue_()

    pg_r.route("**/api/knowledge-tree/*", route_d1_seven)
    pg_r.evaluate("() => localStorage.removeItem('wm.ktree.motion')")
    pg_r.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
    wait_canvas_painted(pg_r)
    lbl_count = int(pg_r.locator('[data-testid="kt-front-stage"] canvas').get_attribute("data-level1-labels") or "0")
    lbl_names = pg_r.locator('[data-testid="kt-front-stage"] canvas').get_attribute("data-level1-label-names") or ""
    assert lbl_count == 7 and "规则演进" in lbl_names, f"1 层 7 根枝应标齐 7 个名字（含规则演进），实际 count={lbl_count} names={lbl_names}"

    # 同为北京 10:00 晴天，切换市场浅色主题：天空不变，HUD 卡片底色变浅
    ctx_l, pg_l = new_ctx(1093, 614, reduced=True)
    pg_l.add_init_script(mock_beijing_time_script("2026-12-29T02:00:00Z"))
    pg_l.add_init_script("localStorage.setItem('wm.theme', 'light');")
    pg_l.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
    wait_canvas_painted(pg_l)
    sky_light_theme_day = pg_l.locator('[data-testid="kt-front-stage"] canvas').get_attribute("data-sky-top")
    hud_bg_light = pg_l.evaluate("() => getComputedStyle(document.querySelector('[data-testid=\"kt-front-hud\"]')).backgroundColor")
    assert sky_light_theme_day == sky_dark_theme_day, f"天空不应受市场浅深主题影响：{sky_light_theme_day} vs {sky_dark_theme_day}"
    assert hud_bg_light != hud_bg_dark, f"HUD 卡片应跟随市场浅深主题：{hud_bg_light} vs {hud_bg_dark}"
    print(f"  ✓ 1093×614 画布高 {sbox_1093['height']:.0f}px，reduced-motion 点前停画→点后动→刷新仍动→选倍速即动，7 根枝 7/7 标名（含规则演进），天空解耦({sky_light_theme_day})")
    ctx_r.close()
    ctx_l.close()

    # ── 三、夜里、下雪、黄昏三种底色上左上文字对比度实测 ──
    print("三、夜里 / 下雪 / 黄昏三种底色对比度实测（浅/深主题）")
    contrast_report = []
    for theme in ["light", "dark"]:
        for tag, utc_iso, wx in [
            ("夜里(22:00)", "2026-12-29T14:00:00Z", "sun"),
            ("下雪(10:00)", "2026-12-29T02:00:00Z", "snow"),
            ("黄昏(18:45)", "2026-12-29T10:45:00Z", "sun"),
        ]:
            ctx_c, pg_c = new_ctx(1366, 768, reduced=True)
            pg_c.add_init_script(mock_beijing_time_script(utc_iso))
            pg_c.add_init_script(f"localStorage.setItem('wm.theme', '{theme}'); localStorage.setItem('wm.ktree.weather', '{wx}');")
            pg_c.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
            wait_canvas_painted(pg_c)
            m = measure_hud_contrast(pg_c)
            assert m["mainCR"] >= 7.0 and m["subCR"] >= 4.5 and m["clockCR"] >= 7.0, f"对比度不达标：{theme} {tag} {m}"
            contrast_report.append((theme, tag, m))
            print(f"  ✓ [{theme}] {tag} 天空={m['skyTop']} | 主字 {m['mainCR']}:1 / 次字 {m['subCR']}:1 / 时刻 {m['clockCR']}:1")
            ctx_c.close()

    # ── 四、第 5 层刮风 + 30 倍速真机帧率实测 ──
    print("四、第 5 层刮风 + 30 倍速真机帧率实测（1366×768）")
    ctx_f, pg_f = new_ctx(1366, 768, reduced=False)
    pg_f.add_init_script(mock_beijing_time_script("2026-12-29T02:00:00Z"))
    pg_f.add_init_script("localStorage.setItem('wm.ktree.weather', 'wind'); localStorage.setItem('wm.ktree.speed', '30');")

    def route_d5(route):
        url = route.request.url
        sc = SCENARIOS["d5-full"]
        if "/api/knowledge-tree/state" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["state"], ensure_ascii=False))
        elif "/api/knowledge-tree/tree" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["tree"], ensure_ascii=False))
        elif "/api/knowledge-tree/rings" in url:
            route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["rings"], ensure_ascii=False))
        else:
            route.continue_()

    pg_f.route("**/api/knowledge-tree/*", route_d5)
    pg_f.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
    wait_canvas_painted(pg_f, wait_ms=800)
    fps_stats = pg_f.evaluate(
        """() => new Promise((resolve) => {
        const stamps = [];
        const start = performance.now();
        const step = (ts) => {
          stamps.push(ts);
          if (ts - start >= 2500) {
            const deltas = [];
            for (let i = 1; i < stamps.length; i++) deltas.push(stamps[i] - stamps[i - 1]);
            deltas.sort((a, b) => a - b);
            const totalMs = stamps[stamps.length - 1] - stamps[0];
            const fps = (deltas.length * 1000) / Math.max(1, totalMs);
            const avgMs = totalMs / Math.max(1, deltas.length);
            const p95Ms = deltas[Math.min(deltas.length - 1, Math.floor(deltas.length * 0.95))] || 0;
            resolve({ frames: deltas.length, totalMs: Math.round(totalMs), fps: Number(fps.toFixed(1)), avgMs: Number(avgMs.toFixed(2)), p95Ms: Number(p95Ms.toFixed(2)) });
            return;
          }
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    })"""
    )
    print(
        f"  ✓ 真机帧率（第 5 层 1,200 域 + 刮风 + 30 倍速）：{fps_stats['fps']} FPS"
        f"（{fps_stats['frames']} 帧 / {fps_stats['totalMs']}ms，均值 {fps_stats['avgMs']}ms，P95 {fps_stats['p95Ms']}ms）"
    )
    ctx_f.close()

    # ── 五、截图：1366×768 & 1093×614 × 晴 / 雨 / 雪 / 夜 + 撑满比例复核（d0 / d1 / d3 / d6）──
    print("五、抓取 1366×768 & 1093×614 × 晴/雨/雪/夜 截图，并校验树撑满比例")
    shot_count = 0
    weather_shots = [
        ("sunny", "2026-12-29T02:00:00Z", "sun", "light", 800),     # 北京 10:00 晴天
        ("rain", "2026-12-29T02:00:00Z", "rain", "light", 1100),    # 北京 10:00 下雨（非 reduced 让雨丝落下）
        ("snow", "2026-12-29T02:00:00Z", "snow", "light", 2400),    # 北京 10:00 下雪（等待覆雪明显变白）
        ("night", "2026-12-29T14:00:00Z", "sun", "dark", 900),      # 北京 22:00 夜空月亮星星
    ]
    for width, height in [(1366, 768), (1093, 614)]:
        vp_tag = f"{width}x{height}"
        for tag, utc_iso, wx, theme, wait_ms in weather_shots:
            ctx_w, pg_w = new_ctx(width, height, reduced=False)
            pg_w.add_init_script(mock_beijing_time_script(utc_iso))
            # 下雪时用 5 倍速让积雪在 2 秒内覆白远山/草地/树冠，截出清晰雪景
            spd_init = "5" if tag == "snow" else "0"
            pg_w.add_init_script(
                f"localStorage.setItem('wm.theme', '{theme}');"
                f"localStorage.setItem('wm.ktree.weather', '{wx}');"
                f"localStorage.setItem('wm.ktree.speed', '{spd_init}');"
            )

            def make_route(sc_key):
                def _h(route):
                    url = route.request.url
                    sc = SCENARIOS[sc_key]
                    if "/api/knowledge-tree/state" in url:
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["state"], ensure_ascii=False))
                    elif "/api/knowledge-tree/tree" in url:
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["tree"], ensure_ascii=False))
                    elif "/api/knowledge-tree/rings" in url:
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["rings"], ensure_ascii=False))
                    else:
                        route.continue_()
                return _h

            pg_w.route("**/api/knowledge-tree/*", make_route("d3-full"))
            pg_w.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
            wait_canvas_painted(pg_w, wait_ms=wait_ms)
            cv_el = pg_w.locator('[data-testid="kt-front-stage"] canvas')
            gy_r = float(cv_el.get_attribute("data-gy-ratio"))
            top_r = float(cv_el.get_attribute("data-crown-top-ratio"))
            cw_r = float(cv_el.get_attribute("data-canopy-width-ratio"))
            assert gy_r >= 0.72, f"{vp_tag} {tag} 地面比例偏小：{gy_r}"
            assert top_r <= 0.06, f"{vp_tag} {tag} 树顶离上沿超 6%：{top_r}"
            out_file = os.path.join(SHOTS, f"weather-{tag}_{vp_tag}.png")
            pg_w.screenshot(path=out_file, full_page=False)
            shot_count += 1
            print(f"  ✓ {os.path.basename(out_file)} (地面={gy_r*100:.1f}%, 树顶={top_r*100:.1f}%, 冠宽={cw_r*100:.1f}%)")
            ctx_w.close()

        # 额外复核 d0 / d1-full / d6-full 取景比例并存图
        ctx_d, pg_d = new_ctx(width, height, reduced=True)
        pg_d.add_init_script(mock_beijing_time_script("2026-12-29T02:00:00Z"))
        pg_d.add_init_script("localStorage.setItem('wm.theme', 'light'); localStorage.setItem('wm.ktree.weather', 'sun'); localStorage.setItem('wm.ktree.speed', '1');")
        cur_sc = {"key": "d0"}

        def handle_depth(route):
            url = route.request.url
            sc = SCENARIOS[cur_sc["key"]]
            if "/api/knowledge-tree/state" in url:
                route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["state"], ensure_ascii=False))
            elif "/api/knowledge-tree/tree" in url:
                route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["tree"], ensure_ascii=False))
            elif "/api/knowledge-tree/rings" in url:
                route.fulfill(status=200, content_type="application/json", body=json.dumps(sc["rings"], ensure_ascii=False))
            else:
                route.continue_()

        pg_d.route("**/api/knowledge-tree/*", handle_depth)
        for sc_key in ["d0", "d0-meta7", "d1-one", "d1-quarter", "d1-full", "d6-full"]:
            cur_sc["key"] = sc_key
            pg_d.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
            wait_canvas_painted(pg_d)
            cv_el = pg_d.locator('[data-testid="kt-front-stage"] canvas')
            gy_r = float(cv_el.get_attribute("data-gy-ratio"))
            top_r = float(cv_el.get_attribute("data-crown-top-ratio"))
            above_r = float(cv_el.get_attribute("data-tree-above-ground-ratio"))
            trunk_r = float(cv_el.get_attribute("data-trunk-width-ratio"))
            cw_r = float(cv_el.get_attribute("data-canopy-width-ratio"))
            tree_h = gy_r - top_r
            if sc_key in ("d0", "d0-meta7"):
                assert 0.55 <= above_r <= 0.65, f"{vp_tag} {sc_key} 小苗高度应占地面以上 55%～65%，实际 {above_r:.3f}"
                assert trunk_r <= 0.05, f"{vp_tag} {sc_key} 树干底宽应不超过树高 5%，实际 {trunk_r:.4f}"
            elif sc_key == "d1-full":
                assert tree_h >= 0.50, f"{vp_tag} {sc_key} 小树高度不足半画布：{tree_h:.3f}"
            elif sc_key == "d6-full":
                assert top_r <= 0.06, f"{vp_tag} {sc_key} 树顶超 6%：{top_r:.3f}"
            out_file = os.path.join(SHOTS, f"framing-{sc_key}_{vp_tag}.png")
            pg_d.screenshot(path=out_file, full_page=False)
            shot_count += 1
            print(f"  ✓ {os.path.basename(out_file)} (地面={gy_r*100:.1f}%, 树顶={top_r*100:.1f}%, 占地上={above_r*100:.1f}%, 干宽/树高={trunk_r*100:.2f}%, 冠宽={cw_r*100:.1f}%)")

        # 额外验证 d0-meta15：悬停顶部元领域出名词+解释，点击「还有 4 个」跳到「系统元领域」
        if width == 1366:
            cur_sc["key"] = "d0-meta15"
            pg_d.goto(f"{BASE}/knowledge-tree", wait_until="networkidle")
            wait_canvas_painted(pg_d)
            box15 = pg_d.locator('[data-testid="kt-front-stage"] canvas').bounding_box()
            saw_meta_tip = False
            for rx in [0.18, 0.24, 0.30, 0.36, 0.42]:
                for ry in [0.76, 0.78, 0.80, 0.82]:
                    pg_d.mouse.move(box15["x"] + box15["width"] * rx, box15["y"] + box15["height"] * ry)
                    pg_d.wait_for_timeout(30)
                    mt = pg_d.locator('[data-testid="kt-front-meta-tip"]')
                    if mt.count() > 0 and "经营底线" in mt.inner_text():
                        saw_meta_tip = True
                        break
                if saw_meta_tip:
                    break
            assert saw_meta_tip, "悬停最新元领域主根标签未浮出名词与解释提示"
            clicked_overflow = False
            for rx in [0.56, 0.62, 0.68, 0.74, 0.80]:
                for ry in [0.92, 0.94, 0.96, 0.98]:
                    px = box15["x"] + box15["width"] * rx
                    py = box15["y"] + box15["height"] * ry
                    pg_d.mouse.move(px, py)
                    pg_d.wait_for_timeout(30)
                    mt = pg_d.locator('[data-testid="kt-front-meta-tip"]')
                    if mt.count() > 0 and "还有 4 个" in mt.inner_text():
                        pg_d.mouse.click(px, py)
                        pg_d.wait_for_timeout(350)
                        if pg_d.locator(".ant-table").is_visible():
                            clicked_overflow = True
                            break
                if clicked_overflow:
                    break
            assert clicked_overflow, "点击「还有 4 个」未能切到「系统元领域」页"
            print("  ✓ 15 元领域悬停显示名词与解释，点击「还有 4 个」切到「系统元领域」")
        ctx_d.close()

    browser.close()
    assert len(console_errors) == 0, f"控制台报错：{console_errors}"
    assert len(page_errors) == 0, f"页面未捕获异常：{page_errors}"
    print(f"  ✓ 全部 {shot_count} 张新截图已写入 {SHOTS}（0 控制台报错，0 页面异常）")
