# 预置项目、数据隔离、运行报错修复、侧栏与移动端适配的 e2e
import json

from common import BASE, create_project, detail_of, main, make_context, mock_requests, new_page, run_scenarios, scenario, wait_project  # noqa: F401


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




def _generate_new_project(page, prompt):
    pid = create_project(page, prompt)
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    d = wait_project(page, pid, lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]), timeout=45000)
    return pid, d


def scenario_design_base_contract(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 设计基座 + 规格契约：候选带基座 CSS/JS，toast/confirm 在验收和预览中生效，修改后基座保留
        pid, d = _generate_new_project(page, "设计基座应用")
        v1 = d["versions"][0]
        assert v1["html"].count('data-atoms-design-base="1"') >= 2, v1["html"][:300]
        assert 'name="viewport"' in v1["html"], v1["html"][:300]
        assert "atomsUI.toast" in v1["html"] and "atomsUI.confirm" in v1["html"]
        assert v1["verification"]["ok"] is True, v1["verification"]
        ids = [c.get("flowId") or c.get("id") for c in v1["verification"]["checks"]]
        assert "toast-feedback" in ids and "confirm-delete" in ids, ids
        by_id = {c.get("flowId") or c.get("id"): c for c in v1["verification"]["checks"]}
        assert by_id["toast-feedback"]["status"] == "passed" and by_id["confirm-delete"]["status"] == "passed", by_id
        reqs = mock_requests()
        gen_reqs = [r for r in reqs if "视觉交互设计基座" in (r["messages"][0].get("content") or "") and "设计基座应用" in json.dumps(r, ensure_ascii=False)]
        assert gen_reqs and "页面实现规格（必须逐项实现" in gen_reqs[-1]["messages"][1]["content"], "生成请求应带规格"
        acc_reqs = [r for r in reqs if "自动化验收工程师" in (r["messages"][0].get("content") or "") and "设计基座应用" in json.dumps(r, ensure_ascii=False)]
        assert any("页面实现规格" in r["messages"][1]["content"] for r in acc_reqs), "验收编译请求应带规格"
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("#act").click()
        frame.get_by_text("添加成功").wait_for(timeout=5000)
        assert frame.locator("#out").inner_text() == "已添加"
        print("10. design base injected; spec passed to generation and acceptance; atomsUI toast works in preview")

        # 修改后基座保留（mock 修改输出不含基座，由服务端恢复）
        before = len(mock_requests())
        page.get_by_placeholder("描述要修改的地方").fill("改一下标题")
        page.get_by_role("button", name="发送").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]), timeout=60000)
        v2 = d["versions"][1]
        assert 'data-atoms-design-base="1"' in v2["html"], v2["html"][:300]
        assert "<h1>modified</h1>" in v2["html"]
        mod_reqs = mock_requests()[before:]
        assert any("修改要求" in (r["messages"][0].get("content") or "") for r in mod_reqs)
        print("11. modify keeps design base when model output drops it")
    finally:
        ctx.close()


def scenario_spec_missing_retry(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 规格要求的控件缺失：静态契约校验拦截 → 全量重试补全
        pid, d = _generate_new_project(page, "规格缺失重试应用")
        v1 = d["versions"][0]
        assert 'id="retry-btn"' in v1["html"], v1["html"][:400]
        assert 'data-atoms-design-base="1"' in v1["html"]
        reqs = mock_requests()
        retry_reqs = [
            r for r in reqs
            if "网页应用工程师" in (r["messages"][0].get("content") or "")
            and "请修正后重新输出完整 HTML" in (r["messages"][-1].get("content") or "")
            and "规格缺失重试应用" in json.dumps(r, ensure_ascii=False)
        ]
        assert retry_reqs, "缺少规格控件应触发全量重试"
        retry_msg = retry_reqs[-1]["messages"][-1]["content"]
        assert "页面规格要求的控件" in retry_msg and "#retry-btn" in retry_msg, retry_msg
        print("12. missing spec control id caught by static contract check and fixed by retry")
    finally:
        ctx.close()


def scenario_spec_degrade(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 规格生成非法：重试一次后降级，不阻断生成
        pid, d = _generate_new_project(page, "规格降级应用")
        v1 = d["versions"][0]
        assert "<h1>v1</h1>" in v1["html"] and 'data-atoms-design-base="1"' in v1["html"]
        assert v1["verification"]["ok"] is True, v1["verification"]
        reqs = mock_requests()
        spec_reqs = [
            r for r in reqs
            if "产品与前端架构师" in (r["messages"][0].get("content") or "")
            and "规格降级应用" in json.dumps(r, ensure_ascii=False)
        ]
        assert len(spec_reqs) == 2, f"规格生成失败应重试一次后降级（实际 {len(spec_reqs)} 次）"
        gen_reqs = [
            r for r in reqs
            if "视觉交互设计基座" in (r["messages"][0].get("content") or "")
            and "规格降级应用" in json.dumps(r, ensure_ascii=False)
        ]
        assert gen_reqs, "规格失败后仍应继续生成"
        assert "页面实现规格（必须逐项实现" not in gen_reqs[-1]["messages"][1]["content"]
        print("13. invalid spec degrades after one retry and generation still succeeds")
    finally:
        ctx.close()


def scenario_spec_missing_advisory(browser):
    ctx, page = new_page(browser, console_errors=True)
    try:
        # 规格控件重试后仍缺失：契约检查降级为提示，保留可用页面
        pid, d = _generate_new_project(page, "规格缺失保留应用")
        v1 = d["versions"][0]
        assert "<h1>v1</h1>" in v1["html"] and 'data-atoms-design-base="1"' in v1["html"], v1["html"][:300]
        assert v1["verification"]["ok"] is True, v1["verification"]
        reqs = mock_requests()
        retry_reqs = [
            r for r in reqs
            if "网页应用工程师" in (r["messages"][0].get("content") or "")
            and "请修正后重新输出完整 HTML" in (r["messages"][-1].get("content") or "")
            and "规格缺失保留应用" in json.dumps(r, ensure_ascii=False)
        ]
        assert retry_reqs, "规格缺失应先尝试一次重试"
        assert "页面规格要求的控件" in retry_reqs[-1]["messages"][-1]["content"]
        print("14. missing spec control persisted after retry: usable page still saved (advisory)")
    finally:
        ctx.close()

SCENARIOS = [
    scenario("seed-copy-data", "预置项目副本、数据持久化与访客隔离", scenario_seed_copy_data, tags=["smoke"]),
    scenario("runtime-error-repair", "运行报错候选自动修复后保存版本 1", scenario_runtime_error_repair, tags=["smoke"]),
    scenario("seeds-smoke", "番茄钟与习惯打卡预置项目冒烟", scenario_seeds_smoke),
    scenario("sidebar-collapse", "桌面端侧栏折叠与展开", scenario_sidebar_collapse),
    scenario("mobile-tabs", "移动端对话/预览切换", scenario_mobile_tabs),
    scenario("design-base-contract", "设计基座注入、规格契约传给生成与验收、atomsUI 交互与修改保留基座", scenario_design_base_contract),
    scenario("spec-missing-retry", "规格控件缺失触发静态契约校验并重试补全", scenario_spec_missing_retry),
    scenario("spec-degrade", "规格生成非法时重试一次后降级不阻断生成", scenario_spec_degrade),
    scenario("spec-missing-advisory", "规格控件重试后仍缺失时保留可用页面不阻断生成", scenario_spec_missing_advisory),
]

if __name__ == "__main__":
    main("features", SCENARIOS)
