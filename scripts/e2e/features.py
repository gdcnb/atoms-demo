# 预置项目、数据隔离、运行报错修复、侧栏与移动端适配的 e2e
from common import BASE, detail_of, main, make_context, mock_requests, new_page, run_scenarios, scenario  # noqa: F401


def scenario_seed_copy_data(browser):
    ctx, page = new_page(browser, console_errors=True)
    ctx2 = None
    try:
        page.goto(BASE)

        # 预置项目
        page.locator("button", has_text="记录收支并统计总额").wait_for(timeout=5000)
        page.locator("button", has_text="记录收支并统计总额").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="记账本").wait_for(timeout=10000)
        pid = page.evaluate("location.hash.slice(1)")
        detail = detail_of(page, pid)
        assert detail["project"]["title"] == "记账本"
        assert [v["seq"] for v in detail["versions"]] == [1]
        assert detail["versions"][0]["summary"] == "预置示例"
        print("1. seed copy opened with initial version")

        frame.get_by_placeholder("说明，如：午饭").fill("午饭")
        frame.get_by_placeholder("金额").fill("25")
        frame.get_by_role("button", name="添加").click()
        frame.get_by_text("午饭").wait_for(timeout=5000)
        assert "-¥25.00" in frame.locator("body").inner_text()
        page.wait_for_timeout(300)
        data = page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}/data`)).json()).data", pid)
        assert data["entries"][0]["desc"] == "午饭", data
        print("2. seed app uses persistent appStorage:", data)

        # 同一访客重复打开复用同一份
        page.get_by_role("button", name="新建应用").click()
        page.locator("button", has_text="记录收支并统计总额").click()
        frame.locator("h1").filter(has_text="记账本").wait_for(timeout=10000)
        pid2 = page.evaluate("location.hash.slice(1)")
        assert pid2 == pid, (pid, pid2)
        assert frame.get_by_text("午饭").count() == 1
        print("3. same visitor reopens same copy with data")

        # 另一个访客是独立副本
        ctx2 = make_context(browser)
        page2 = ctx2.new_page()
        page2.goto(BASE)
        page2.locator("button", has_text="记录收支并统计总额").wait_for(timeout=5000)
        page2.locator("button", has_text="记录收支并统计总额").click()
        page2.frame_locator("iframe[title='应用预览']").locator("h1").filter(has_text="记账本").wait_for(timeout=10000)
        pid3 = page2.evaluate("location.hash.slice(1)")
        assert pid3 != pid
        data3 = page2.evaluate("async (id) => (await (await fetch(`/api/projects/${id}/data`)).json()).data", pid3)
        assert data3 == {}, data3
        print("4. different visitor gets an isolated copy")
    finally:
        if ctx2:
            ctx2.close()
        ctx.close()


def scenario_runtime_error_repair(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        page.goto(BASE)
        # 一键修复
        broken_id = page.evaluate("async () => (await (await fetch('/api/projects', {method:'POST', body: JSON.stringify({prompt:'做一个出错应用'})})).json()).id")
        page.goto("about:blank")
        page.goto(BASE + "/#" + broken_id)
        page.get_by_role("button", name="直接生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        # 生成的候选运行报错：验收不通过并由模型修复，修好的候选直接成为版本 1
        frame.locator("h1").filter(has_text="fixed").wait_for(timeout=40000)
        print("5. runtime error repaired before version was accepted")
        detail = detail_of(page, broken_id)
        assert [v["seq"] for v in detail["versions"]] == [1], detail["versions"]
        assert detail["versions"][0]["summary"] == "生成版本 1", detail["versions"][0]["summary"]
        assert detail["versions"][0]["verification"]["ok"] is True, detail["versions"][0]["verification"]
        assert any(c["id"] == "flow-save" for c in detail["versions"][0]["verification"]["checks"])
        assert page.get_by_role("alert").filter(has_text="应用运行出错").count() == 0
        reqs = mock_requests()
        fix_req = next(
            r["messages"][1]["content"] for r in reqs
            if "运行时错误" in r["messages"][0]["content"] and "测试报错" in r["messages"][1]["content"]
        )
        assert "<h1>broken</h1>" in fix_req, fix_req[:200]
        print("6. repaired candidate passed verification and became version 1")
    finally:
        ctx.close()


def scenario_seeds_smoke(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        page.goto(BASE)
        # 预置项目番茄钟和习惯打卡冒烟
        page.locator("button", has_text="25 分钟倒计时").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="番茄钟").wait_for(timeout=10000)
        frame.get_by_placeholder("添加一个任务").fill("写代码")
        frame.get_by_role("button", name="添加").click()
        frame.get_by_text("写代码").wait_for(timeout=5000)
        page.get_by_role("button", name="新建应用").click()
        page.locator("button", has_text="每天打卡并统计").click()
        frame.locator("h1").filter(has_text="习惯打卡").wait_for(timeout=10000)
        frame.get_by_placeholder("想坚持的习惯").fill("喝水")
        frame.get_by_role("button", name="添加").click()
        frame.get_by_role("button", name="打卡").click()
        frame.get_by_role("button", name="已打卡").wait_for(timeout=5000)
        assert page.get_by_role("alert").filter(has_text="应用运行出错").count() == 0
        print("7. pomodoro and habit seeds smoke ok")
    finally:
        ctx.close()


def scenario_sidebar_collapse(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        page.goto(BASE)
        page.locator("button", has_text="记录收支并统计总额").click()
        page.frame_locator("iframe[title='应用预览']").locator("h1").filter(has_text="记账本").wait_for(timeout=10000)
        # 桌面端侧栏折叠/展开
        page.get_by_role("button", name="折叠侧栏").click()
        page.get_by_role("button", name="展开侧栏").wait_for(timeout=5000)
        assert page.get_by_role("button", name="折叠侧栏").count() == 0
        page.get_by_role("button", name="展开侧栏").click()
        page.get_by_role("button", name="折叠侧栏").wait_for(timeout=5000)
        print("8. desktop sidebar collapse/expand ok")
    finally:
        ctx.close()


def scenario_mobile_tabs(browser):
    ctx, page = new_page(browser, viewport={"width": 390, "height": 844}, console_errors=True)
    try:
        page.goto(BASE)
        # 移动端：三栏折叠为对话/预览切换
        page.get_by_role("button", name="打开项目列表").wait_for(timeout=5000)
        page.locator("button", has_text="记录收支并统计总额").click()
        tabs = page.get_by_role("tablist", name="工作区视图")
        tabs.get_by_role("tab", name="对话").click()
        tabs.get_by_role("tab", name="预览").click()
        page.frame_locator("iframe[title='应用预览']").locator("h1").filter(has_text="记账本").wait_for(timeout=10000)
        tabs.get_by_role("tab", name="对话").click()
        page.get_by_text("版本 1").first.wait_for(timeout=5000)
        print("9. mobile chat/preview tabs work")
    finally:
        ctx.close()


SCENARIOS = [
    scenario("seed-copy-data", "预置项目副本、数据持久化与访客隔离", scenario_seed_copy_data, tags=["smoke"]),
    scenario("runtime-error-repair", "运行报错候选自动修复后保存版本 1", scenario_runtime_error_repair, tags=["smoke"]),
    scenario("seeds-smoke", "番茄钟与习惯打卡预置项目冒烟", scenario_seeds_smoke),
    scenario("sidebar-collapse", "桌面端侧栏折叠与展开", scenario_sidebar_collapse),
    scenario("mobile-tabs", "移动端对话/预览切换", scenario_mobile_tabs),
]

if __name__ == "__main__":
    main("features", SCENARIOS)
