# 步骤级进度与失败重试阶梯的 e2e：慢速标记流、补丁路径、回退路径、双失败、刷新还原
from common import BASE, detail_of, main, mock_requests, new_page, run_scenarios, scenario  # noqa: F401


def new_project_with_plan(page, prompt):
    page.goto("about:blank")
    page.goto(BASE)
    composer = page.get_by_placeholder("描述你想做的应用")
    composer.fill(prompt)
    composer.press("Enter")
    page.get_by_role("textbox", name="步骤 1", exact=True).wait_for(timeout=10000)


def scenario_slow_progress(browser):
    # 矮视口让对话区可滚动，顺便回归「生成中可向上滚动」
    ctx, page = new_page(browser, viewport={"width": 1440, "height": 500}, console_errors=True)
    try:
        new_project_with_plan(page, "慢速标记应用")
        page.get_by_role("button", name="确认并生成").click()
        page.wait_for_function("document.body.innerText.includes('已接收')", timeout=10000)
        # 计划卡当前步骤有实时转圈（RunBlock 头部 1 个 + 计划卡 1 个）
        page.wait_for_function("document.querySelectorAll('.animate-spin').length >= 2", timeout=10000)
        # 生成过程中轻微向上滚动：不应被增量拽回底部
        chat = page.locator('div[aria-label="对话记录"]')
        page.wait_for_function(
            "() => { const el = document.querySelector('div[aria-label=\"对话记录\"]'); return el && el.scrollHeight > el.clientHeight + 100; }",
            timeout=10000,
        )
        bottom = chat.evaluate("el => { el.scrollTop = el.scrollHeight; return el.scrollHeight - el.clientHeight; }")
        chat.evaluate("el => el.scrollTop -= 80")
        page.wait_for_timeout(900)  # 让若干增量流过
        assert chat.evaluate("el => el.scrollTop") <= bottom - 40, (chat.evaluate("el => el.scrollTop"), bottom)
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="slow").wait_for(timeout=40000)
        pid = page.evaluate("location.hash.slice(1)")
        detail = detail_of(page, pid)
        gen = [r for r in detail["runs"] if r["kind"] == "generate"][-1]
        assert gen["status"] == "succeeded", gen
        assert [s["title"] for s in gen["steps"]] == ["添加记录", "展示统计", "删除记录"], gen["steps"]
        assert all(s.get("status") == "success" for s in gen["steps"]), gen["steps"]
        assert "STEP:" not in detail["versions"][0]["html"]
        print("1. live per-step progress during slow stream; steps persisted with success status, markers stripped")
    finally:
        ctx.close()


def scenario_patch_retry(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 补丁路径（失败修复应用：首次生成带 localStorage，补丁定向修复步骤 2 成功）
        new_project_with_plan(page, "失败修复应用")
        before = len(mock_requests())
        page.get_by_role("button", name="确认并生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=15000)
        reqs = mock_requests()[before:]
        patch_req = [r for r in reqs if "SEARCH/REPLACE" in r["messages"][0]["content"]]
        assert len(patch_req) == 1, [r["messages"][0]["content"] for r in reqs]
        patch_user = patch_req[0]["messages"][1]["content"]
        assert "步骤 2" in patch_user and "使用了浏览器存储" in patch_user, patch_user
        pid2 = page.evaluate("location.hash.slice(1)")
        detail2 = detail_of(page, pid2)
        assert len(detail2["versions"]) == 1
        assert "localStorage" not in detail2["versions"][0]["html"]
        print("2. patch retry targeted step 2, patched version saved")
    finally:
        ctx.close()


def scenario_patch_fallback(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 回退路径（失败回退应用：补丁不可用 → 定向全量重试成功）
        new_project_with_plan(page, "失败回退应用")
        before = len(mock_requests())
        page.get_by_role("button", name="确认并生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="fallback").wait_for(timeout=30000)
        reqs = mock_requests()[before:]
        assert any("SEARCH/REPLACE" in r["messages"][0]["content"] for r in reqs)
        assert any("请修正后重新输出完整 HTML" in r["messages"][-1]["content"] for r in reqs)
        pid3 = page.evaluate("location.hash.slice(1)")
        detail3 = detail_of(page, pid3)
        assert len(detail3["versions"]) == 1
        gen3 = [r for r in detail3["runs"] if r["kind"] == "generate"][-1]
        assert all(s.get("status") == "success" for s in gen3["steps"]), gen3["steps"]
        print("3. patch unavailable -> focused full regen succeeded, version saved")
    finally:
        ctx.close()


def scenario_double_failure(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 双失败应用：补丁失败 + 全量重试仍失败 → run 失败、无版本、报错含步骤名
        new_project_with_plan(page, "双失败应用")
        page.get_by_role("button", name="确认并生成").click()
        alert = page.get_by_role("alert").filter(has_text="步骤 2")
        alert.wait_for(timeout=15000)
        assert "未通过检查" in alert.inner_text()
        pid4 = page.evaluate("location.hash.slice(1)")
        detail4 = detail_of(page, pid4)
        assert detail4["versions"] == [], detail4["versions"]
        gen4 = [r for r in detail4["runs"] if r["kind"] == "generate"][-1]
        assert gen4["status"] == "failed", gen4
        assert "步骤 2" in (gen4["error"] or ""), gen4
        assert gen4["steps"][1]["status"] == "failed", gen4["steps"]
        assert gen4["steps"][0]["status"] == "success", gen4["steps"]
        print("4. double failure: no version, error names step 2, per-step status persisted")

        # 刷新还原失败状态与步骤标记（计划卡步骤 2 标红）
        page.reload()
        alert.wait_for(timeout=10000)
        page.get_by_label("步骤 2 失败").wait_for(timeout=10000)
        page.get_by_text("完成标准：数据不丢失").first.wait_for(timeout=5000)
        print("5. reload restores failed run, plan card marks failed step, error message shown")
    finally:
        ctx.close()


def scenario_dead_link_patch(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 内链死链（死链应用：a 标签指向站内路径 → 校验拦截 → 补丁定向修复步骤 2）
        new_project_with_plan(page, "死链应用")
        before = len(mock_requests())
        page.get_by_role("button", name="确认并生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=15000)
        reqs = mock_requests()[before:]
        patch_req = [r for r in reqs if "SEARCH/REPLACE" in r["messages"][0]["content"]]
        assert len(patch_req) == 1, [r["messages"][0]["content"] for r in reqs]
        patch_user = patch_req[0]["messages"][1]["content"]
        assert "步骤 2" in patch_user and "内链指向不存在的页面" in patch_user, patch_user
        pid5 = page.evaluate("location.hash.slice(1)")
        detail5 = detail_of(page, pid5)
        assert len(detail5["versions"]) == 1
        assert "/product.html" not in detail5["versions"][0]["html"], detail5["versions"][0]["html"]
        print("6. dead internal link caught by validation, patch retry targeted step 2, clean version saved")
    finally:
        ctx.close()


def scenario_modify_patch(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 修改补丁路径（修改流首选最小补丁，只改目标片段）
        new_project_with_plan(page, "修改补丁测试")
        page.get_by_role("button", name="确认并生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=15000)
        before = len(mock_requests())
        modify = page.get_by_placeholder("描述要修改的地方")
        modify.fill("改一下标题")
        page.get_by_role("button", name="发送").click()
        frame.locator("h1").filter(has_text="modified").wait_for(timeout=15000)
        reqs = mock_requests()[before:]
        patch_req = [r for r in reqs if "SEARCH/REPLACE" in r["messages"][0]["content"]]
        assert len(patch_req) == 1, [r["messages"][0]["content"] for r in reqs]
        assert "改一下标题" in patch_req[0]["messages"][1]["content"]
        pid6 = page.evaluate("location.hash.slice(1)")
        detail6 = detail_of(page, pid6)
        assert len(detail6["versions"]) == 2
        assert "<h1>modified</h1>" in detail6["versions"][-1]["html"]
        print("7. modify uses minimal patch, version saved without full regeneration")
    finally:
        ctx.close()


def scenario_modify_fallback(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 修改补丁回退（补丁不可用 → 全量重试成功）
        new_project_with_plan(page, "回退修改测试")
        page.get_by_role("button", name="确认并生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=15000)
        before = len(mock_requests())
        modify = page.get_by_placeholder("描述要修改的地方")
        modify.fill("改坏补丁应用")
        page.get_by_role("button", name="发送").click()
        frame.locator("h1").filter(has_text="modified").wait_for(timeout=15000)
        reqs = mock_requests()[before:]
        assert any("SEARCH/REPLACE" in r["messages"][0]["content"] for r in reqs), [r["messages"][0]["content"] for r in reqs]
        assert any("修改要求" in r["messages"][0]["content"] and "SEARCH/REPLACE" not in r["messages"][0]["content"] for r in reqs)
        pid7 = page.evaluate("location.hash.slice(1)")
        detail7 = detail_of(page, pid7)
        assert len(detail7["versions"]) == 2
        print("8. modify patch unavailable -> full regen fallback succeeded")
    finally:
        ctx.close()


SCENARIOS = [
    scenario("slow-progress", "慢速流式生成时按计划步骤展示进度且可上滚", scenario_slow_progress),
    scenario("patch-retry", "校验失败后补丁定向修复步骤 2", scenario_patch_retry),
    scenario("patch-fallback", "补丁不可用时回退定向全量重试", scenario_patch_fallback),
    scenario("double-failure", "双失败不产生版本并刷新还原失败状态", scenario_double_failure),
    scenario("dead-link-patch", "站内死链被校验拦截并补丁修复", scenario_dead_link_patch),
    scenario("modify-patch", "修改流首选最小补丁", scenario_modify_patch),
    scenario("modify-fallback", "修改补丁不可用时全量回退", scenario_modify_fallback),
]

if __name__ == "__main__":
    main("steps", SCENARIOS)
