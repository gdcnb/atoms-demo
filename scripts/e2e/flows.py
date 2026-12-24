# 生成、数据桥接、修改、版本、回滚、刷新还原与停止的 e2e
from common import BASE, detail_of, main, new_page, run_scenarios, scenario  # noqa: F401


def scenario_journey(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        page.goto(BASE)

        # 新建：Enter 发送 → 计划确认卡片
        composer = page.get_by_placeholder("描述你想做的应用")
        composer.fill("做一个记事本")
        composer.press("Enter")

        step1 = page.get_by_role("textbox", name="步骤 1", exact=True)
        step1.wait_for(timeout=10000)
        assert step1.input_value() == "添加记录", step1.input_value()
        assert page.get_by_role("textbox", name="步骤 2", exact=True).input_value() == "展示统计"
        assert page.get_by_role("textbox", name="步骤 3", exact=True).input_value() == "删除记录"
        print("0. plan generated and shown as editable checklist")
        page.get_by_role("button", name="添加步骤").click()
        page.get_by_role("textbox", name="步骤 4", exact=True).fill("按日期筛选")
        page.get_by_role("button", name="确认并生成").click()

        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").wait_for(state="visible", timeout=15000)
        assert frame.locator("h1").inner_text() == "v1", frame.locator("h1").inner_text()
        frame.locator("#out").filter(has_text="loaded:null").wait_for(timeout=5000)
        print("1. generate ok after plan confirm, initial appStorage.get = null")

        # 数据桥接
        frame.locator("#save").click()
        frame.locator("#out").filter(has_text="saved").wait_for(timeout=5000)
        pid = page.evaluate("location.hash.slice(1)")
        data = page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}/data`)).json()).data", pid)
        assert data == {"notes": {"text": "hello", "count": 1}}, data
        print("2. appStorage.set persisted via bridge:", data)

        # 统一 Composer 对话修改
        modify = page.get_by_placeholder("描述要修改的地方")
        modify.fill("改一下标题")
        page.get_by_role("button", name="发送").click()
        frame.locator("h1").filter(has_text="modified").wait_for(timeout=15000)
        assert frame.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}', frame.locator("#out").inner_text()
        print("3. modify ok, data kept across version")

        # 版本时间线切换历史版本
        page.get_by_role("button", name="查看版本 1").click()
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=5000)
        page.get_by_text("正在查看历史版本 v1（只读）").wait_for(timeout=5000)
        assert frame.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}'
        print("4. old version preview works, data shared across versions")

        # 回滚确认对话框
        page.get_by_role("button", name="回滚到此版本").first.click()
        dialog = page.get_by_role("dialog")
        dialog.wait_for(timeout=5000)
        assert "应用数据不会丢失" in dialog.inner_text()
        dialog.get_by_role("button", name="确认回滚").click()
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=5000)
        page.get_by_role("button", name="查看版本 3").wait_for(timeout=5000)
        assert page.get_by_role("button", name="查看版本 3").get_attribute("aria-pressed") == "true"
        assert frame.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}'
        print("5. rollback dialog -> version 3 current, html from v1, data still there")

        # 刷新后：数据、版本、计划、执行步骤都可还原
        page.reload()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=10000)
        assert frame.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}'
        page.get_by_text("按日期筛选").first.wait_for(timeout=5000)
        page.get_by_text("完成标准").first.wait_for(timeout=5000)
        detail = detail_of(page, pid)
        assert [v["seq"] for v in detail["versions"]] == [1, 2, 3], detail["versions"]
        assert any(r["kind"] == "plan" and [s["title"] for s in r["steps"]] == ["添加记录", "展示统计", "删除记录", "按日期筛选"] for r in detail["runs"]), detail["runs"]
        assert any(r["kind"] == "generate" and all(s.get("status") == "success" for s in r["steps"]) for r in detail["runs"]), detail["runs"]
        assert any("已回滚到版本 1" in m["content"] for m in detail["messages"])
        print("6. reload restores plan, run steps, version history and data")
    finally:
        ctx.close()


def scenario_stop_generation(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        page.goto(BASE)
        # 停止：慢速应用
        slow_id = page.evaluate("async () => (await (await fetch('/api/projects', {method:'POST', body: JSON.stringify({prompt:'慢速应用'})})).json()).id")
        page.goto("about:blank")
        page.goto(BASE + "/#" + slow_id)
        page.get_by_role("button", name="直接生成").click()
        page.get_by_role("button", name="停止生成").wait_for(state="visible", timeout=5000)
        page.wait_for_function("document.body.innerText.includes('已接收')", timeout=5000)
        page.get_by_role("button", name="停止生成").click()
        page.get_by_role("alert").filter(has_text="已停止生成").wait_for(timeout=5000)
        detail = detail_of(page, slow_id)
        assert detail["versions"] == [], detail["versions"]
        print("7. stop cancels generation without creating a version")
    finally:
        ctx.close()


SCENARIOS = [
    scenario("journey", "计划确认→生成→数据桥接→修改→版本→回滚→刷新还原", scenario_journey, tags=["smoke"]),
    scenario("stop-generation", "停止生成不产生版本", scenario_stop_generation),
]

if __name__ == "__main__":
    main("flows", SCENARIOS)
