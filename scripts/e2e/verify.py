import os
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE_URL", "http://127.0.0.1:3100")


def create_project(page, prompt):
    page.goto(BASE)
    # 等首页自己的 /api/projects 请求完成，避免和首次签发 owner cookie 的请求竞争
    page.wait_for_timeout(600)
    return page.evaluate(
        """async (prompt) => {
            const res = await fetch('/api/projects', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ prompt }),
            });
            return (await res.json()).id;
        }""",
        prompt,
    )


def detail_of(page, pid):
    return page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}`)).json())", pid)


with sync_playwright() as p:
    browser = p.chromium.launch()

    # 场景一：死按钮应用 —— 静态检查通过但核心操作没反应，连续修复失败时不产生版本
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "验收失败应用")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    page.get_by_text("自动验收连续 2 次未通过").first.wait_for(timeout=45000)
    d = detail_of(page, pid)
    assert d["versions"] == [], d["versions"]
    assert d["project"]["current_version_id"] is None
    failed_run = [r for r in d["runs"] if r["kind"] == "generate"][-1]
    assert failed_run["status"] == "failed", failed_run
    assert "保存记录并在刷新后保留" in failed_run["error"], failed_run["error"]
    assert "没有看到文字「saved」" in failed_run["error"], failed_run["error"]
    assert failed_run["verification"]["ok"] is False
    assert any(c["id"] == "flow-save" and c["status"] == "failed" for c in failed_run["verification"]["checks"])
    print("1. dead button caught by acceptance flow; no version after 2 failed attempts")
    ctx.close()

    # 场景二：改坏交互 —— 修改后的候选连续验收失败，当前版本保持上一个可用版本
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "做一个记事本")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    frame = page.frame_locator("iframe[title='应用预览']")
    frame.locator("h1").filter(has_text="v1").wait_for(timeout=20000)
    before = detail_of(page, pid)
    assert [v["seq"] for v in before["versions"]] == [1]
    current_before = before["project"]["current_version_id"]
    page.get_by_placeholder("描述要修改的地方").fill("改坏交互")
    page.get_by_role("button", name="发送").click()
    page.get_by_text("自动验收连续 2 次未通过").first.wait_for(timeout=50000)
    after = detail_of(page, pid)
    assert [v["seq"] for v in after["versions"]] == [1], after["versions"]
    assert after["project"]["current_version_id"] == current_before
    assert frame.locator("h1").inner_text() == "v1"
    failed_run = [r for r in after["runs"] if r["kind"] == "modify"][-1]
    assert failed_run["status"] == "failed"
    assert "自动验收未通过" in failed_run["error"]
    assert page.get_by_role("status", name="自动验收").filter(has_text="自动验收未通过").count() >= 1
    print("2. broken modification rejected; previous usable version stays current")
    ctx.close()

    # 场景三：页面刷新后继续验收，不丢待验收的候选
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "做一个记事本")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    page.get_by_text("正在自动验收").first.wait_for(timeout=15000)
    page.reload()
    frame = page.frame_locator("iframe[title='应用预览']")
    frame.locator("h1").filter(has_text="v1").wait_for(timeout=30000)
    d = detail_of(page, pid)
    assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
    assert d["versions"][0]["verification"]["ok"] is True
    assert d["pendingCandidate"] is None
    assert [r["status"] for r in d["runs"] if r["kind"] == "generate"] == ["succeeded"]
    page.get_by_text("已通过 4 项自动验收").first.wait_for(timeout=5000)
    print("3. reload during verification resumes and accepts the pending candidate")
    ctx.close()

    # 场景四：白屏应用 —— 打开检查就失败，不进入版本
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "白屏应用")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    page.get_by_text("自动验收连续 2 次未通过").first.wait_for(timeout=50000)
    d = detail_of(page, pid)
    assert d["versions"] == [], d["versions"]
    failed = [r for r in d["runs"] if r["kind"] == "generate"][-1]
    assert "打开后没有任何可见内容" in failed["error"], failed["error"]
    print("4. blank page rejected by generic open check")
    ctx.close()

    # 场景五：刷新丢数据 —— 操作生效但刷新后数据没了，验收流程失败
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "刷新丢数据应用")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    page.get_by_text("自动验收连续 2 次未通过").first.wait_for(timeout=50000)
    d = detail_of(page, pid)
    assert d["versions"] == [], d["versions"]
    failed = [r for r in d["runs"] if r["kind"] == "generate"][-1]
    assert "没有看到文字「loaded」" in failed["error"], failed["error"]
    print("5. data loss after reload rejected by flow reload check")
    ctx.close()

    # 场景六：有旧数据就崩 —— 空数据打开正常，写入后刷新崩溃，同样拦下
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "存数据崩应用")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    page.get_by_text("自动验收连续 2 次未通过").first.wait_for(timeout=50000)
    d = detail_of(page, pid)
    assert d["versions"] == [], d["versions"]
    failed = [r for r in d["runs"] if r["kind"] == "generate"][-1]
    assert "刷新页面" in failed["error"] or "打开后" in failed["error"], failed["error"]
    print("6. app that crashes with saved data rejected by reload check")
    ctx.close()

    # 场景七：验收流程定位器写错 —— 先重绑流程，不为了迎合错误测试去改应用
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "错定位应用")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    frame = page.frame_locator("iframe[title='应用预览']")
    frame.locator("h1").filter(has_text="v1").wait_for(timeout=30000)
    d = detail_of(page, pid)
    assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
    assert frame.locator("h1").inner_text() == "v1", "应用不应被修改，只应重新绑定验收定位器"
    generate_run = [r for r in d["runs"] if r["kind"] == "generate"][-1]
    assert generate_run["status"] == "succeeded"
    assert all(c["status"] != "failed" for c in generate_run["verification"]["checks"])
    page.get_by_text("已通过 4 项自动验收").first.wait_for(timeout=5000)
    print("7. wrong flow locator rebound once; app untouched and accepted")
    ctx.close()

    # 场景八：计划已生成但生成被停止，刷新后仍能改计划并重新生成，不会卡在不可输入状态
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    page.goto(BASE)
    page.wait_for_timeout(700)
    page.get_by_placeholder("描述你想做的应用").fill("慢速标记应用")
    page.get_by_placeholder("描述你想做的应用").press("Enter")
    page.get_by_role("textbox", name="步骤 1", exact=True).wait_for(timeout=15000)
    page.get_by_role("button", name="确认并生成").click()
    page.get_by_role("button", name="停止生成").wait_for(timeout=10000)
    page.get_by_role("button", name="停止生成").click()
    page.get_by_text("已停止生成，当前版本保持不变").first.wait_for(timeout=15000)
    page.reload()
    page.get_by_role("textbox", name="步骤 1", exact=True).wait_for(timeout=15000)
    page.get_by_role("button", name="确认并生成").wait_for(timeout=5000)
    print("8. canceled generation restores editable plan instead of locking the composer")
    ctx.close()

    # 场景九：大部分流程通过但有 1 项未通过 —— 先保存为“可用但有待处理项”的版本，并支持一键预填修复要求
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "部分通过应用")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    frame = page.frame_locator("iframe[title='应用预览']")
    frame.locator("h1").filter(has_text="v1").wait_for(timeout=30000)
    d = detail_of(page, pid)
    assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
    assert d["versions"][0]["verification"]["verdict"] == "partial", d["versions"][0]["verification"]
    assert [r["status"] for r in d["runs"] if r["kind"] == "generate"] == ["succeeded"]
    page.get_by_text("当前版本可用，但还有 1 项验收未通过").first.wait_for(timeout=5000)
    page.get_by_role("button", name="修复未通过项").first.click()
    page.wait_for_function(
        "() => Array.from(document.querySelectorAll('textarea')).some(t => t.value.includes('完美结果'))",
        timeout=5000,
    )
    print("9. partial pass saved with warnings and prefilled targeted fix prompt")
    ctx.close()

    # 场景十：应用差一处文案 —— 补丁修复基于已有 HTML，不整份重写
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "需要补丁应用")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    frame = page.frame_locator("iframe[title='应用预览']")
    frame.locator("h1").filter(has_text="v1").wait_for(timeout=30000)
    d = detail_of(page, pid)
    assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
    assert d["versions"][0]["verification"]["verdict"] == "passed"
    assert frame.locator("h1").inner_text() == "v1", "补丁修复不应重写整份 HTML"
    print("10. patch repair preserved the existing artifact and passed")
    ctx.close()

    # 场景十一：隐藏视图里有同名按钮 —— nth 必须只在可见元素中取，不能误选隐藏按钮
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    pid = create_project(page, "隐藏视图应用")
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    frame = page.frame_locator("iframe[title='应用预览']")
    frame.locator("#out").wait_for(timeout=30000)
    d = detail_of(page, pid)
    assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
    assert d["versions"][0]["verification"]["verdict"] == "passed", d["versions"][0]["verification"]
    print("11. nth locator chose the visible duplicate button and passed")
    ctx.close()

    browser.close()
    print("verify e2e 全部通过")
