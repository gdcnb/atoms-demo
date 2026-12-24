# 自动验收、失败处理、人工关闭与定向验证的 e2e
import json
import time

from common import BASE, create_project, detail_of, main, mock_requests, scenario, wait_project

def scenario_dead_button(browser):
    """场景一：死按钮应用 —— 静态检查通过但核心操作没反应，连续修复失败时不产生版本"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "验收失败应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        page.get_by_text("自动验收连续 3 次未通过").first.wait_for(timeout=90000)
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
    finally:
        ctx.close()


def scenario_broken_modification(browser):
    """场景二：改坏交互 —— 修改后的候选连续验收失败，当前版本保持上一个可用版本"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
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
        page.get_by_text("自动验收连续 3 次未通过").first.wait_for(timeout=90000)
        after = detail_of(page, pid)
        assert [v["seq"] for v in after["versions"]] == [1], after["versions"]
        assert after["project"]["current_version_id"] == current_before
        assert frame.locator("h1").inner_text() == "v1"
        failed_run = [r for r in after["runs"] if r["kind"] == "modify"][-1]
        assert failed_run["status"] == "failed"
        assert "自动验收未通过" in failed_run["error"]
        page.get_by_role("status", name="自动验收").filter(has_text="保存记录并在刷新后保留").first.wait_for(timeout=5000)
        print("2. broken modification rejected; previous usable version stays current")
    finally:
        ctx.close()


def scenario_reload_resume(browser):
    """场景三：页面刷新后继续验收，不丢待验收的候选"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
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
    finally:
        ctx.close()


def scenario_blank_page(browser):
    """场景四：白屏应用 —— 打开检查就失败，不进入版本"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "白屏应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        page.get_by_text("自动验收连续 3 次未通过").first.wait_for(timeout=90000)
        d = detail_of(page, pid)
        assert d["versions"] == [], d["versions"]
        failed = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert "打开后没有任何可见内容" in failed["error"], failed["error"]

        # 硬检查（打开页面）失败时也有失败现场快照与整页红框；人工关闭必须二次确认
        open_check = [c for c in failed["verification"]["checks"] if c["id"] == "open"][0]
        assert open_check.get("visual"), open_check
        assert open_check["visual"]["highlights"][0]["kind"] == "page", open_check["visual"]
        row = page.locator('[data-check-status="failed"]').filter(has_text="打开后正常显示").first
        row.wait_for(timeout=5000)
        row.locator('[data-check-visual="open"]').wait_for(timeout=5000)
        close_btn = row.get_by_role("button", name="确认没问题，关闭此项")
        page.once("dialog", lambda dialog: dialog.dismiss())
        close_btn.click()
        page.wait_for_timeout(400)
        dismissed = detail_of(page, pid)
        open_check = [c for c in dismissed["runs"][-1]["verification"]["checks"] if c["id"] == "open"][0]
        assert open_check.get("waived") is None, open_check

        page.once("dialog", lambda dialog: dialog.accept())
        with page.expect_response(lambda r: r.url.endswith(f"/api/runs/{failed['id']}/accept") and r.request.method == "POST") as resp_info:
            close_btn.click()
        resp = resp_info.value
        body = resp.json()
        assert resp.status == 200 and body["saved"] is False, body
        page.get_by_text("已记录人工关闭，仍有未通过项").first.wait_for(timeout=5000)
        d_hard = detail_of(page, pid)
        assert d_hard["versions"] == [], d_hard["versions"]
        open_check = [c for c in d_hard["runs"][-1]["verification"]["checks"] if c["id"] == "open"][0]
        assert open_check.get("waived", {}).get("at"), open_check
        assert page.get_by_text("人工关闭").count() >= 1
        print("4. blank page rejected by generic open check; hard-check waiver requires confirmation and keeps other blockers")
    finally:
        ctx.close()


def scenario_reload_data_loss(browser):
    """场景五：刷新丢数据 —— 操作生效但刷新后数据没了，验收流程失败"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "刷新丢数据应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        page.get_by_text("自动验收连续 3 次未通过").first.wait_for(timeout=90000)
        d = detail_of(page, pid)
        assert d["versions"] == [], d["versions"]
        failed = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert "没有看到文字「loaded」" in failed["error"], failed["error"]
        print("5. data loss after reload rejected by flow reload check")
    finally:
        ctx.close()


def scenario_crash_with_saved_data(browser):
    """场景六：有旧数据就崩 —— 空数据打开正常，写入后刷新崩溃，同样拦下"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "存数据崩应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        page.get_by_text("自动验收连续 3 次未通过").first.wait_for(timeout=90000)
        d = detail_of(page, pid)
        assert d["versions"] == [], d["versions"]
        failed = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert "刷新页面" in failed["error"] or "打开后" in failed["error"], failed["error"]
        print("6. app that crashes with saved data rejected by reload check")
    finally:
        ctx.close()


def scenario_wrong_locator_rebind(browser):
    """场景七：验收流程定位器写错 —— 先重绑流程，不为了迎合错误测试去改应用"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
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
    finally:
        ctx.close()


def scenario_canceled_plan_restore(browser):
    """场景八：计划已生成但生成被停止，刷新后仍能改计划并重新生成，不会卡在不可输入状态"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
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
    finally:
        ctx.close()


def scenario_partial_pass(browser):
    """场景九：大部分流程通过但有 1 项未通过 —— 先保存为“可用但有待处理项”的版本，并支持一键预填修复要求"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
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
    finally:
        ctx.close()


def scenario_patch_repair_preserves_html(browser):
    """场景十：应用差一处文案 —— 补丁修复基于已有 HTML，不整份重写"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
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
    finally:
        ctx.close()


def scenario_hidden_duplicate_button(browser):
    """场景十一：隐藏视图里有同名按钮 —— nth 必须只在可见元素中取，不能误选隐藏按钮"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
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
    finally:
        ctx.close()


def scenario_verifier_misjudge(browser):
    """场景十二：验收器疑似误判 —— 同名可见控件但定位失败，不触发应用修复，提示人工验证；关闭该项后保存版本"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "误判应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        page.get_by_text("疑似验收器定位误判").first.wait_for(timeout=45000)
        d = detail_of(page, pid)
        assert d["versions"] == [], d["versions"]
        failed_run = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert failed_run["status"] == "failed", failed_run
        assert "疑似验收器定位误判" in failed_run["error"], failed_run["error"]
        flow_check = [c for c in failed_run["verification"]["checks"] if c["id"] == "flow-save"][0]
        assert flow_check["status"] == "failed" and flow_check["code"] == "verifier", flow_check
        assert "疑似验收器定位误判" in flow_check["detail"], flow_check["detail"]
        assert "匹配 " in flow_check["detail"] and "页面上的控件" in flow_check["detail"], flow_check["detail"]
        repair_calls = [
            r for r in mock_requests()
            if "误判应用" in json.dumps(r, ensure_ascii=False)
            and ("运行时错误或验收失败" in r["messages"][0].get("content", "") or "SEARCH/REPLACE" in r["messages"][0].get("content", ""))
        ]
        assert repair_calls == [], f"疑似验收器误判不应调用应用修复: {len(repair_calls)}"
        page.get_by_text("自动验收可能误判").first.wait_for(timeout=5000)
        page.get_by_role("button", name="确认没问题，关闭此项").first.wait_for(timeout=5000)

        # 手动验证：尚未保存的候选打开可交互沙箱预览，使用独立数据
        page.get_by_role("button", name="手动验证").first.click()
        dialog = page.get_by_role("dialog", name="手动验证候选应用")
        dialog.wait_for(timeout=5000)
        candidate_frame = dialog.frame_locator("iframe[title='候选应用手动验证']")
        candidate_frame.locator("h1").filter(has_text="v1").wait_for(timeout=15000)
        candidate_frame.locator("#save").click()
        candidate_frame.locator("#out").filter(has_text="saved").wait_for(timeout=5000)
        page.get_by_role("button", name="关闭候选预览").click()
        dialog.wait_for(state="detached", timeout=5000)

        with page.expect_response(lambda r: r.url.endswith(f"/api/runs/{failed_run['id']}/accept") and r.request.method == "POST") as resp_info:
            page.get_by_role("button", name="确认没问题，关闭此项").first.click()
        resp = resp_info.value
        body = resp.json()
        assert resp.status == 200 and body["saved"] is True, body
        page.get_by_text("已人工关闭该项并保存版本 1").first.wait_for(timeout=5000)
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        version = d["versions"][0]
        assert "<h1>v1</h1>" in version["html"], "人工关闭不应改动应用内容"
        assert version["verification"]["verdict"] == "passed" and version["verification"]["ok"] is True
        waived = [c for c in version["verification"]["checks"] if c["id"] == "flow-save"][0]
        assert waived["status"] == "failed" and waived.get("waived"), waived
        saved_run = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert saved_run["status"] == "succeeded" and saved_run["error"] is None, saved_run
        print("12. suspected verifier misjudgement skipped app repair; manual preview worked and waived check saved version")
    finally:
        ctx.close()


def scenario_waive_saved_partial(browser):
    """场景十三：已保存的部分通过版本 —— 在版本上关闭未通过项，只更新验收记录，不改版本内容"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "部分通过应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=30000)
        before = detail_of(page, pid)
        version_before = before["versions"][0]
        assert version_before["verification"]["verdict"] == "partial"
        html_before = version_before["html"]
        summary_before = version_before["summary"]
        close_btn = page.get_by_role("button", name="确认没问题，关闭此项").first
        close_btn.wait_for(timeout=5000)
        page.get_by_role("button", name="确认「额外检查（模拟未通过项）」没问题").wait_for(timeout=5000)
        with page.expect_response(lambda r: "/waive" in r.url and r.request.method == "POST") as resp_info:
            close_btn.click()
        resp = resp_info.value
        assert resp.status == 200, resp.text()
        page.get_by_text("已人工关闭该项").first.wait_for(timeout=5000)
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        version = d["versions"][0]
        assert version["html"] == html_before and version["summary"] == summary_before
        assert version["verification"]["verdict"] == "passed" and version["verification"]["ok"] is True
        extra = [c for c in version["verification"]["checks"] if c["id"] == "flow-extra-check"][0]
        assert extra["status"] == "failed" and extra.get("waived", {}).get("at"), extra
        run = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert run["status"] == "succeeded" and run["verification"]["verdict"] == "passed"
        page.get_by_text("人工确认 1 项").first.wait_for(timeout=5000)
        assert page.get_by_text("当前版本可用，但还有 1 项验收未通过").count() == 0
        print("13. saved partial version waived in place without changing immutable HTML")
    finally:
        ctx.close()


def scenario_regression_waive_save(browser):
    """场景十四：修改破坏已有流程被拦下 —— 人工确认旧流程误报后可以保存，未关闭时当前版本保持不变"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "做一个记事本")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=20000)
        before = detail_of(page, pid)
        assert [v["seq"] for v in before["versions"]] == [1]
        current_before = before["project"]["current_version_id"]
        page.get_by_placeholder("描述要修改的地方").fill("回归失败场景")
        page.get_by_role("button", name="发送").click()
        page.get_by_text("修复后仍是相同的失败").first.wait_for(timeout=120000)
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        assert d["project"]["current_version_id"] == current_before
        modify_run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert modify_run["status"] == "failed"
        assert "修复后仍是相同的失败" in modify_run["error"]
        checks = {c["id"]: c for c in modify_run["verification"]["checks"]}
        assert checks["flow-save"]["status"] == "failed" and checks["flow-save"]["flowId"] == "save", checks["flow-save"]
        assert checks["flow-extra-pass"]["status"] == "passed", checks.get("flow-extra-pass")
        assert modify_run["verification"]["verdict"] == "partial"

        row = page.locator('[data-check-status="failed"]').filter(has_text="保存记录并在刷新后保留").first
        row.wait_for(timeout=5000)
        with page.expect_response(lambda r: r.url.endswith(f"/api/runs/{modify_run['id']}/accept") and r.request.method == "POST") as resp_info:
            row.get_by_role("button", name="确认没问题，关闭此项").click()
        resp = resp_info.value
        body = resp.json()
        assert resp.status == 200 and body["saved"] is True, body
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1, 2], d["versions"]
        version2 = d["versions"][1]
        assert d["project"]["current_version_id"] == version2["id"]
        assert version2["verification"]["verdict"] == "passed"
        waived = [c for c in version2["verification"]["checks"] if c["id"] == "flow-save"][0]
        assert waived["status"] == "failed" and waived.get("waived", {}).get("at"), waived
        saved_run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert saved_run["status"] == "succeeded" and saved_run["error"] is None, saved_run
        frame.locator("h1").filter(has_text="modified").wait_for(timeout=15000)
        print("14. regression-blocked modification saved only after manually waiving the existing flow")
    finally:
        ctx.close()


def scenario_multi_assertion_repair(browser):
    """场景十五：同一流程有多条断言失败 —— 一次验收报全，失败项减少时允许再进行一轮修复"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "多项断言应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("#out").filter(has_text="alpha beta").wait_for(timeout=60000)
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        assert d["versions"][0]["verification"]["verdict"] == "passed", d["versions"][0]["verification"]
        run = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert run["status"] == "succeeded" and run["error"] is None, run
        patch_reqs = [
            r for r in mock_requests()
            if "多项断言应用" in json.dumps(r, ensure_ascii=False)
            and "SEARCH/REPLACE" in r["messages"][0].get("content", "")
        ]
        assert len(patch_reqs) >= 2, f"应进行两轮修复，实际 {len(patch_reqs)}"
        def failure_block(req):
            return req["messages"][1]["content"].split("验收未通过项：")[-1].split("请只修复")[0]
        first_block = failure_block(patch_reqs[0])
        assert "没有看到文字「alpha」" in first_block and "没有看到文字「beta」" in first_block, first_block
        second_block = failure_block(patch_reqs[1])
        assert "没有看到文字「beta」" in second_block and "没有看到文字「alpha」" not in second_block, second_block
        print("15. one flow reported all failed assertions together; reduced failures allowed a second repair round")
    finally:
        ctx.close()


def scenario_failure_snapshot_visual(browser):
    """场景十六：失败现场快照 + 红框 —— 近似文案定位、多失败编号标注、问题现场弹层与移动端适配"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "近似文案应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=30000)
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        version = d["versions"][0]
        assert version["verification"]["verdict"] == "partial", version["verification"]
        failed_check = [c for c in version["verification"]["checks"] if c["id"] == "flow-near-copy"][0]
        visual = failed_check.get("visual")
        assert visual, failed_check
        assert visual["html"].find("全天候续航") >= 0, "快照应保留失败现场 DOM"
        assert visual["html"].find("动态内容") >= 0, "快照应保留脚本执行后的 DOM 状态"
        assert 'value="已输入昵称"' in visual["html"], "快照应同步输入框当前值"
        assert "<script" not in visual["html"].lower(), "快照必须剔除脚本"
        assert len(visual["highlights"]) == 2, visual["highlights"]
        similar_hl = visual["highlights"][0]
        assert similar_hl["kind"] == "similar" and similar_hl["step"] == 1, similar_hl
        assert "全天候续航" in similar_hl.get("label", ""), similar_hl
        assert similar_hl["width"] > 10 and similar_hl["height"] > 10, similar_hl
        assert visual["highlights"][1]["kind"] == "page" and visual["highlights"][1]["step"] == 2, visual["highlights"][1]
        assert "没有看到文字「全天续航」" in failed_check["detail"] and "没有看到文字「不存在卖点」" in failed_check["detail"]

        # 失败节点直接显示缩略图、红框和期望/实际对照，长诊断折叠
        thumb = page.locator('[data-check-visual="flow-near-copy"]')
        thumb.wait_for(timeout=5000)
        assert thumb.locator('[data-snapshot-page-highlight="2"]').count() == 1
        failed_node = page.locator('[data-check-status="failed"]').filter(has_text="首页展示续航卖点").first
        assert failed_node.get_by_text("页面相近文案").first.is_visible()
        assert failed_node.get_by_text("全天候续航").first.is_visible()
        assert failed_node.get_by_text("诊断详情").first.is_visible()
        page.get_by_role("button", name="查看问题现场：首页展示续航卖点").click()
        dialog = page.locator('[role="dialog"]').filter(has_text="问题现场：首页展示续航卖点")
        dialog.wait_for(timeout=5000)
        assert dialog.get_by_text("看到文字「全天续航」").first.is_visible()
        assert dialog.get_by_text("页面相近文案").first.is_visible()
        assert dialog.get_by_text("全天候续航").first.is_visible()
        assert dialog.get_by_text("第 1 步：页面相近文案").first.is_visible()
        assert dialog.get_by_text("第 2 步：页面未出现文字「不存在卖点」").first.is_visible()
        assert dialog.locator('[data-snapshot-page-highlight="2"]').count() == 1

        # 快照 iframe 无脚本且红框确实覆盖页面上的相近文案
        snap_frame = dialog.frame_locator("iframe[title='问题现场大图：首页展示续航卖点']")
        snap_frame.locator("p").filter(has_text="全天候续航").wait_for(timeout=10000)
        overlap = snap_frame.locator('[data-atoms-highlight="1"]').evaluate(
            """(el) => {
                const a = el.getBoundingClientRect();
                const p = Array.from(document.querySelectorAll('p')).find(x => (x.textContent || '').includes('全天候续航'));
                if (!p) return null;
                const b = p.getBoundingClientRect();
                return {
                    overlap: a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top,
                    border: getComputedStyle(el).borderTopColor,
                    width: a.width, height: a.height,
                };
            }"""
        )
        assert overlap and overlap["overlap"] is True, overlap
        assert overlap["width"] > 20 and overlap["height"] > 15, overlap
        assert overlap["border"] == "rgb(220, 38, 38)", overlap
        assert dialog.get_by_role("button", name="手动验证").is_visible()
        assert dialog.get_by_role("button", name="确认没问题，关闭此项").is_visible()
        page.keyboard.press("Escape")
        dialog.wait_for(state="detached", timeout=5000)

        # 移动端：缩略图和弹层都不溢出，关闭按钮可用
        page.set_viewport_size({"width": 390, "height": 844})
        page.wait_for_timeout(300)
        box = thumb.bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= 390, box
        page.get_by_role("button", name="查看问题现场：首页展示续航卖点").click()
        dialog = page.locator('[role="dialog"]').filter(has_text="问题现场：首页展示续航卖点")
        dialog.wait_for(timeout=5000)
        dialog_box = dialog.bounding_box()
        assert dialog_box and dialog_box["x"] >= 0 and dialog_box["x"] + dialog_box["width"] <= 390, dialog_box
        dialog.get_by_role("button", name="关闭", exact=True).click()
        dialog.wait_for(state="detached", timeout=5000)
        print("16. failure snapshot with red highlight opened in dialog, showed expected/actual and fit mobile")
    finally:
        ctx.close()


def scenario_animation_async_ready(browser):
    """场景十七：转盘动画 + 异步加载 —— 不归零 CSS 动画，等待 transitionend 与加载数据 ready 后再断言"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "转盘动画应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]), timeout=70000)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        version = d["versions"][0]
        assert version["verification"]["verdict"] == "passed", version["verification"]
        checks = {c["id"]: c for c in version["verification"]["checks"]}
        assert checks["flow-spin-result"]["status"] == "passed", checks["flow-spin-result"]
        assert checks["flow-record-after-spin"]["status"] == "passed", checks["flow-record-after-spin"]
        page.get_by_text("已通过").first.wait_for(timeout=5000)
        print("17. transition-driven result and delayed data loading both waited for readiness and passed")
    finally:
        ctx.close()


def scenario_human_readable_waived_readonly(browser):
    """场景十八：失败文案人类可读 + 已人工关闭的问题现场只读（只有关闭按钮）"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "人类文案应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]), timeout=45000)
        version = d["versions"][0]
        assert version["verification"]["verdict"] == "partial", version["verification"]
        failed_check = [c for c in version["verification"]["checks"] if c["id"] == "flow-prize-dialog"][0]
        assert failed_check["status"] == "failed"
        assert "#prizeDialog" not in failed_check["detail"], failed_check["detail"]
        assert "恭喜中奖" in failed_check["detail"] and "弹窗" in failed_check["detail"], failed_check["detail"]
        labels = [h.get("label", "") for h in failed_check["visual"]["highlights"]]
        assert all("#prizeDialog" not in label for label in labels), labels
        assert any("恭喜中奖" in label for label in labels), labels

        node = page.locator('[data-check-status="failed"]').filter(has_text="中奖弹窗可显示").first
        node.wait_for(timeout=5000)
        node_text = node.inner_text()
        assert "#prizeDialog" not in node_text, node_text
        assert "恭喜中奖" in node_text and "弹窗" in node_text, node_text

        node.get_by_role("button", name="确认没问题，关闭此项").click()
        page.get_by_text("已人工关闭该项").first.wait_for(timeout=5000)
        waived_node = page.locator('[data-check-status="failed"][data-waived="true"]').filter(has_text="中奖弹窗可显示").first
        waived_node.wait_for(timeout=5000)
        waived_node.get_by_role("button", name="查看问题现场").click()
        dialog = page.locator('[role="dialog"]').filter(has_text="问题现场：中奖弹窗可显示")
        dialog.wait_for(timeout=5000)
        assert dialog.get_by_text("人工关闭").first.is_visible()
        assert dialog.get_by_text("人工确认无需处理").first.is_visible()
        assert dialog.get_by_role("button", name="手动验证").count() == 0
        assert dialog.get_by_role("button", name="确认没问题，关闭此项").count() == 0
        assert dialog.get_by_role("button", name="关闭", exact=True).is_visible()
        page.keyboard.press("Escape")
        dialog.wait_for(state="detached", timeout=5000)
        print("18. failure copy uses natural language; waived problem scene is read-only with only close")
    finally:
        ctx.close()


def scenario_clipped_wheel_layout_repair(browser):
    """场景十九：转盘扇区互相覆盖导致奖项文字被裁切 —— 自动验收识别 layout 并修复，不再误判通过"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "裁切转盘应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]), timeout=50000)
        version = d["versions"][0]
        assert version["verification"]["verdict"] == "passed", version["verification"]
        checks = {c["id"]: c for c in version["verification"]["checks"]}
        assert checks["flow-prize-labels"]["status"] == "passed", checks["flow-prize-labels"]
        fix_reqs = [
            r for r in mock_requests()
            if "裁切转盘应用" in json.dumps(r, ensure_ascii=False)
            and ("运行时错误或验收失败" in r["messages"][0].get("content", "") or "SEARCH/REPLACE" in r["messages"][0].get("content", ""))
        ]
        assert fix_reqs, "应触发布局修复调用"
        fix_block = fix_reqs[0]["messages"][1]["content"].split("验收未通过项：")[-1].split("请只修复")[0]
        assert "遮挡或裁切" in fix_block and "手机" in fix_block, fix_block
        assert "#wheel" not in fix_block and ".sector" not in fix_block, fix_block
        print("19. clipped wheel labels detected as layout failure and repaired instead of passing")
    finally:
        ctx.close()


def scenario_targeted_verification(browser):
    """场景二十：定向验证 —— 修复候选中失败流程优先；失败时跳过其余流程，通过后再补跑全量并保存"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "暂存应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]), timeout=45000)
        assert d["versions"][0]["verification"]["verdict"] == "passed"
        page.get_by_placeholder("描述要修改的地方").fill("定向修复阶段")
        page.get_by_role("button", name="发送").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]), timeout=70000)
        assert [v["seq"] for v in d["versions"]] == [1, 2], d["versions"]
        v2 = d["versions"][1]
        assert v2["verification"]["verdict"] == "passed", v2["verification"]
        checks = {c["id"]: c for c in v2["verification"]["checks"]}
        for fid in ("flow-a", "flow-b", "flow-c"):
            assert checks[fid]["status"] == "passed", checks.get(fid)
        fix_reqs = [
            r for r in mock_requests()
            if "暂存应用" in json.dumps(r, ensure_ascii=False)
            and "运行时错误或验收失败" in r["messages"][0].get("content", "")
        ]
        blocks = [
            r["messages"][1]["content"].split("验收未通过项：")[-1].split("请只修复")[0]
            for r in fix_reqs
        ]
        assert len(blocks) >= 2, blocks
        assert "手机" in blocks[0] and "B 内容可见" not in blocks[0], blocks[0]
        assert "手机2" in blocks[1] and "遮挡或裁切" in blocks[1], blocks[1]
        assert "B 内容可见" not in blocks[1] and "「B成功」" not in blocks[1], blocks[1]
        print("20. targeted verification skipped non-focus flows on repeat failure, then ran full suite and saved v2")
    finally:
        ctx.close()


def scenario_manual_stop(browser):
    """场景二十一：自动验收过程中人工终止 —— 立即生效，当前版本保持不变，不保存坏候选"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "暂停应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]), timeout=45000)
        current_before = d["project"]["current_version_id"]
        page.get_by_placeholder("描述要修改的地方").fill("慢验收")
        page.get_by_role("button", name="发送").click()
        stop_btn = page.locator('[data-stop-verification]:visible').first
        stop_btn.wait_for(timeout=15000)
        started = time.time()
        stop_btn.click()
        page.get_by_text("已停止生成").first.wait_for(timeout=5000)
        elapsed = time.time() - started
        assert elapsed < 3, f"终止验收应立即生效，实际 {elapsed:.2f}s"
        d = wait_project(page, pid, lambda x: all(r["status"] != "running" for r in x["runs"]) and x.get("pendingCandidate") is None, timeout=10000)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        assert d["project"]["current_version_id"] == current_before
        modify_run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert modify_run["status"] == "failed" and "已停止" in (modify_run["error"] or ""), modify_run
        page.wait_for_function("() => !document.body.innerText.includes('正在修改应用')", timeout=5000)
        assert page.get_by_text("已停止生成").first.is_visible()
        page.wait_for_timeout(300)
        assert page.locator('[data-verify-stage]').count() == 0
        print(f"21. manual stop terminated verification in {elapsed:.2f}s and kept current version")
    finally:
        ctx.close()


def scenario_form_label_select(browser):
    """场景二十二：表单 label 定位 —— <label for>/aria 关联的下拉框和输入框可正确填写、提交并刷新保留"""
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    try:
        pid = create_project(page, "表单标签应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]), timeout=45000)
        version = d["versions"][0]
        assert version["verification"]["verdict"] == "passed", version["verification"]
        checks = {c["id"]: c for c in version["verification"]["checks"]}
        signup = checks["flow-signup"]
        assert signup["status"] == "passed", signup
        assert signup.get("progress") == {"passed": 5, "total": 5}, signup
        page.get_by_text("已通过").first.wait_for(timeout=5000)
        print("22. form label locators resolved associated select/input; flow passed without waivers")
    finally:
        ctx.close()


SCENARIOS = [
    scenario("dead-button", "死按钮应用连续修复失败不产生版本", scenario_dead_button, tags=["smoke"]),
    scenario("broken-modification", "修改破坏回归门禁时保留当前版本", scenario_broken_modification, tags=["smoke"]),
    scenario("reload-resume", "页面刷新后继续验收待验收候选", scenario_reload_resume),
    scenario("blank-page", "白屏应用被拦截且硬检查关闭需二次确认", scenario_blank_page),
    scenario("reload-data-loss", "刷新丢数据的应用被验收拦截", scenario_reload_data_loss),
    scenario("crash-with-saved-data", "带旧数据刷新崩溃的应用被拦截", scenario_crash_with_saved_data),
    scenario("wrong-locator-rebind", "定位器写错先重绑流程不改应用", scenario_wrong_locator_rebind),
    scenario("canceled-plan-restore", "取消生成后刷新恢复可编辑计划", scenario_canceled_plan_restore),
    scenario("partial-pass", "部分通过先保存可用版本并预填修复", scenario_partial_pass, tags=["smoke"]),
    scenario("patch-repair-preserves-html", "补丁修复不重写整份 HTML", scenario_patch_repair_preserves_html),
    scenario("hidden-duplicate-button", "隐藏视图同名按钮 nth 只取可见元素", scenario_hidden_duplicate_button),
    scenario("verifier-misjudge", "疑似验收器误判不修应用，人工关闭后保存", scenario_verifier_misjudge, tags=["smoke"]),
    scenario("waive-saved-partial", "已保存部分通过版本原地关闭不改 HTML", scenario_waive_saved_partial),
    scenario("regression-waive-save", "回归失败在人工关闭旧流程后保存", scenario_regression_waive_save),
    scenario("multi-assertion-repair", "同一流程多条断言一次报全并允许二轮修复", scenario_multi_assertion_repair),
    scenario("failure-snapshot-visual", "失败现场快照红框与移动端弹层", scenario_failure_snapshot_visual),
    scenario("animation-async-ready", "动画与异步加载等待就绪后断言通过", scenario_animation_async_ready),
    scenario("human-readable-waived-readonly", "失败文案人类可读且关闭后问题现场只读", scenario_human_readable_waived_readonly),
    scenario("clipped-wheel-layout-repair", "转盘裁切识别为 layout 并修复", scenario_clipped_wheel_layout_repair),
    scenario("targeted-verification", "定向验证失败时跳过非重点流程", scenario_targeted_verification),
    scenario("manual-stop", "验收中人工终止立即生效保留当前版本", scenario_manual_stop, tags=["smoke"]),
    scenario("form-label-select", "表单 label 关联控件定位（输入/下拉/刷新保留）", scenario_form_label_select),
]

if __name__ == "__main__":
    main("verify", SCENARIOS)
