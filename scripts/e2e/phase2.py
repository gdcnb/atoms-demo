# 阶段二：反馈条件闭环、候选升级、草稿、预算与无改善重来
import json
import re
import time

from common import BASE, create_project, detail_of, main, mock_requests, new_page, run_scenarios, scenario, wait_project  # noqa: F401


def generate_first(page, pid):
    page.goto("about:blank")
    page.goto(BASE + "/#" + pid)
    page.get_by_role("button", name="直接生成").click()
    return wait_project(page, pid, lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]), timeout=45000)


def scenario_progressive_condition(browser):
    ctx, page = new_page(browser)
    try:
        # 目标条件部分改善 + 历史遗留失败不阻塞保存，并标记历史检查
        pid = create_project(page, "渐进应用")
        d = generate_first(page, pid)
        v1 = d["versions"][0]
        old_check = [c for c in v1["verification"]["checks"] if c["id"] == "flow-old-feature"][0]
        assert old_check["status"] == "failed", old_check

        page.get_by_placeholder("描述要修改的地方").fill("补齐 A、B、C 三个标签")
        page.get_by_role("button", name="发送").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]), timeout=90000)
        v2 = d["versions"][1]
        assert '<span class="lbl">A</span>' in v2["html"] and '<span class="lbl">B</span>' in v2["html"] and '<span class="lbl">C</span>' not in v2["html"], v2["html"]
        assert v2["verification"]["verdict"] == "partial", v2["verification"]
        old_v2 = [c for c in v2["verification"]["checks"] if c.get("flowId") == "old-feature"][0]
        assert old_v2["status"] == "failed" and old_v2.get("historical") is True, old_v2
        fb_check = [c for c in v2["verification"]["checks"] if c.get("id", "").startswith("flow-fb-")][0]
        assert fb_check["status"] == "failed" and fb_check.get("progress") == {"passed": 2, "total": 3}, fb_check
        assert "改善" in (v2["verification"].get("note") or ""), v2["verification"]
        assistant_messages = [m for m in d["messages"] if m["role"] == "assistant"]
        assert "目标问题有改善" in assistant_messages[-1]["content"], assistant_messages[-1]
        page.locator('[data-check-status="failed"]').filter(has_text="旧功能展示").first.wait_for(timeout=5000)
        assert page.get_by_text("历史遗留").count() >= 1
        print("1. progressive condition progress saved partial version; historical failure marked, not blocking")
    finally:
        ctx.close()


def scenario_candidate_escalation(browser):
    ctx, page = new_page(browser)
    try:
        # 三次候选升级 —— 单独诊断 + 候选 2 使用增强模型换实现
        pid = create_project(page, "升级应用")
        generate_first(page, pid)
        before_reqs = len(mock_requests())
        page.get_by_placeholder("描述要修改的地方").fill("把目标文字改对")
        page.get_by_role("button", name="发送").click()
        d = wait_project(page, pid, lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]), timeout=120000)
        v2 = d["versions"][1]
        assert "目标正确" in v2["html"], v2["html"]
        assert v2["verification"]["ok"] is True, v2["verification"]
        reqs = mock_requests()[before_reqs:]
        assert any("前端故障诊断专家" in (r["messages"][0].get("content") or "") for r in reqs), "应调用单独诊断"
        strong_reqs = [r for r in reqs if r.get("model") == "mock-pro"]
        assert strong_reqs, "候选 2 应切到增强模型"
        assert any("换一种实现方式" in json.dumps(r, ensure_ascii=False) for r in strong_reqs), "增强模型请求应带换实现策略"
        print("2. third candidate escalated to diagnosis + alternative implementation on strong model")
    finally:
        ctx.close()


def scenario_unverifiable_question(browser):
    ctx, page = new_page(browser)
    try:
        # 无法自动核对 → 停下问一个具体问题，不改代码、不产生版本
        pid = create_project(page, "做一个记事本")
        generate_first(page, pid)
        before_reqs = len(mock_requests())
        page.get_by_placeholder("描述要修改的地方").fill("无法核对应用")
        page.get_by_role("button", name="发送").click()
        page.get_by_text("你希望具体看到哪个元素").first.wait_for(timeout=30000)
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        failed_run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert failed_run["status"] == "failed" and "需要你补充一个具体信息" in failed_run["error"], failed_run
        reqs = mock_requests()[before_reqs:]
        assert any("自动化验收条件编译工程师" in (r["messages"][0].get("content") or "") for r in reqs)
        assert not any("修改要求" in (r["messages"][0].get("content") or "") or "SEARCH/REPLACE" in (r["messages"][0].get("content") or "") for r in reqs), "不可核对时不应调用代码修改"
        print("3. unverifiable feedback stopped with a concrete question; no code change or version")
    finally:
        ctx.close()


def scenario_working_draft(browser):
    ctx, page = new_page(browser)
    try:
        # 候选验收中人工停止 -> 留作草稿；界面提示并可放弃草稿
        pid = create_project(page, "草稿应用")
        generate_first(page, pid)
        current_before = detail_of(page, pid)["project"]["current_version_id"]
        page.get_by_placeholder("描述要修改的地方").fill("草稿修改")
        page.get_by_role("button", name="发送").click()
        # 等候选已产生且正在验收时再停止，确认确实留下“未验证完”的候选
        deadline = time.time() + 30000
        candidate_ready = False
        while time.time() < deadline:
            try:
                d = detail_of(page, pid)
                mod = [r for r in d["runs"] if r["kind"] == "modify"]
                if mod:
                    cand = page.evaluate(
                        "async (rid) => { const r = await fetch(`/api/runs/${rid}/candidate`); return r.ok ? await r.json() : null; }",
                        mod[-1]["id"],
                    )
                    if cand and "草稿结果" in cand.get("html", ""):
                        candidate_ready = True
                        break
            except Exception:
                pass
            page.wait_for_timeout(150)
        assert candidate_ready, "候选未在验收窗口内产生"
        page.locator('[data-stop-verification]:visible').first.click()
        page.get_by_text("已停止生成").first.wait_for(timeout=5000)
        d = wait_project(page, pid, lambda x: all(r["status"] != "running" for r in x["runs"]) and x.get("pendingCandidate") is None, timeout=10000)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        assert d["project"]["current_version_id"] == current_before
        assert d.get("workingDraft") and d["workingDraft"]["instruction"] == "草稿修改", d.get("workingDraft")
        page.locator('[data-working-draft="1"]').wait_for(timeout=5000)
        page.get_by_role("button", name="放弃草稿").click()
        d = wait_project(page, pid, lambda x: x.get("workingDraft") is None, timeout=10000)
        assert page.locator('[data-working-draft="1"]').count() == 0
        print("4. stopping during candidate verification left a draft; draft banner + discard worked")
    finally:
        ctx.close()


def scenario_token_budget(browser):
    ctx, page = new_page(browser)
    try:
        # 每轮 token 预算上限触发停止
        pid = create_project(page, "做一个记事本")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("预算超限应用")
        page.get_by_role("button", name="发送").click()
        page.get_by_text("本轮模型调用 token 预算已用完").first.wait_for(timeout=30000)
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        failed_run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert failed_run["status"] == "failed" and "token 预算已用完" in failed_run["error"], failed_run
        print("5. per-run token budget stopped further model calls and kept current version")
    finally:
        ctx.close()


def scenario_no_improvement_restart(browser):
    ctx, page = new_page(browser)
    try:
        # 连续候选均无改善 -> 全部丢弃并从当前版本重新开始；下一轮成功
        pid = create_project(page, "无改善应用")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("把目标文字改对")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: any(r["kind"] == "modify" and r["status"] == "failed" for r in x["runs"])
            and all(r["status"] != "running" for r in x["runs"]) and x.get("pendingCandidate") is None,
            timeout=120000,
        )
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        failed_run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert failed_run["status"] == "failed", failed_run
        assert "自动验收连续 3 次未通过" in failed_run["error"], failed_run
        assert "目标条件满足 0/1 项（修改前 0/1）" in failed_run["error"], failed_run
        assert d.get("workingDraft") is None, d.get("workingDraft")
        fix_reqs = [
            r for r in mock_requests()
            if "无改善应用" in json.dumps(r, ensure_ascii=False)
            and "运行时错误或验收失败" in r["messages"][0].get("content", "")
        ]
        assert len(fix_reqs) >= 2, len(fix_reqs)
        before_second = len(mock_requests())
        page.get_by_placeholder("描述要修改的地方").fill("第二轮修复")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]),
            timeout=90000,
        )
        v2 = d["versions"][1]
        assert "目标正确" in v2["html"] and "无关改动" not in v2["html"], v2["html"]
        assert v2["verification"]["ok"] is True, v2["verification"]
        second_reqs = mock_requests()[before_second:]
        modify_req = next(
            r for r in second_reqs
            if "修改要求" in (r["messages"][0].get("content") or "")
            and "无改善应用" in json.dumps(r, ensure_ascii=False)
        )
        modify_text = modify_req["messages"][1]["content"]
        html_match = re.search(r"当前应用的完整 HTML：\s*(<!DOCTYPE[\s\S]*?</html>)", modify_text)
        assert html_match, modify_text[:500]
        assert "不对" in html_match.group(1) and "无关改动" not in html_match.group(1), html_match.group(1)
        print("6. no-improvement candidates were discarded; next round started from current saved version")
    finally:
        ctx.close()



def scenario_placeholder_script(browser):
    ctx, page = new_page(browser)
    try:
        pid = create_project(page, "占位脚本应用")
        d = generate_first(page, pid)
        assert len(d["versions"]) == 1, d["versions"]
        assert "占位脚本应用已修复" in d["versions"][0]["html"], d["versions"][0]["html"]
        retry_reqs = [
            r for r in mock_requests()
            if "占位脚本应用" in json.dumps(r, ensure_ascii=False)
            and "请修正后重新输出完整 HTML" in json.dumps(r, ensure_ascii=False)
        ]
        assert retry_reqs, "占位脚本应触发静态校验重试"
        last = retry_reqs[-1]["messages"][-1]["content"]
        assert "占位" in last or "脚本为空" in last, last[:400]
        print("7. placeholder/comment-only script rejected by static validation and regenerated")
    finally:
        ctx.close()


def scenario_stuck_loading(browser):
    ctx, page = new_page(browser)
    try:
        pid = create_project(page, "持续加载应用")
        page.on("dialog", lambda d: d.accept())
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        deadline = time.time() + 90000
        saw_manual = False
        d = None
        while time.time() < deadline:
            d = detail_of(page, pid)
            if page.locator('[data-manual-verify="1"]:visible').count() > 0:
                saw_manual = True
            gen_failed = any(r["kind"] == "generate" and r["status"] == "failed" for r in d["runs"])
            if gen_failed and all(r["status"] != "running" for r in d["runs"]) and d.get("pendingCandidate") is None:
                break
            page.wait_for_timeout(120)
        assert d is not None and any(r["kind"] == "generate" and r["status"] == "failed" for r in d["runs"]), d
        assert d["versions"] == [], d["versions"]
        assert saw_manual, "人工验证兜底入口应在自动验收期间可用"
        failed = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert "页面一直停留在加载中" in failed["error"], failed["error"]
        # 自动验收判不可用但不自动保存；失败卡片仍可人工接管（硬检查失败需确认）
        save_btn = page.locator(f'[data-manual-save="{failed["id"]}"]')
        save_btn.wait_for(timeout=5000)
        save_btn.click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]),
            timeout=15000,
        )
        v1 = d["versions"][0]
        assert v1["verification"].get("manual", {}).get("state") == "pending", v1["verification"]
        assert v1["verification"]["verdict"] == "partial", v1["verification"]
        open_check = [c for c in v1["verification"]["checks"] if c["id"] == "open"][0]
        assert open_check["status"] == "failed" and not open_check.get("waived"), open_check
        print("8. stuck loading judged auto-unavailable; manual verification fallback saved pending version after confirm")
    finally:
        ctx.close()


def scenario_setup_blocked(browser):
    ctx, page = new_page(browser)
    try:
        pid = create_project(page, "前置阻塞应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        d = wait_project(
            page, pid,
            lambda x: any(
                r["kind"] == "generate" and r["status"] == "failed"
                and any(c.get("id") == "flow-edit-book" for c in (r.get("verification") or {}).get("checks", []))
                for r in x["runs"]
            )
            and all(r["status"] != "running" for r in x["runs"]) and x.get("pendingCandidate") is None,
            timeout=120000,
        )
        assert d["versions"] == [], d["versions"]
        failed = [r for r in d["runs"] if r["kind"] == "generate"][-1]
        assert "新增图书前置" in failed["error"], failed["error"]
        assert "编辑图书" not in failed["error"], failed["error"]
        checks = {c["id"]: c for c in failed["verification"]["checks"]}
        root = checks["flow-add-book"]
        dep = checks["flow-edit-book"]
        assert root["status"] == "failed", root
        assert dep["status"] == "skipped" and dep.get("blockedBy") == "add-book", dep
        assert "前置步骤" in dep["detail"] and "未执行" in dep["detail"], dep
        page.locator('[data-check-status="skipped"]').filter(has_text="未执行").first.wait_for(timeout=5000)
        page.locator('[data-check-status="skipped"]').filter(has_text="编辑图书").first.wait_for(timeout=5000)
        print("9. failed setup blocked dependent flow as not-executed instead of cascading failures")
    finally:
        ctx.close()


def scenario_manual_verification(browser):
    ctx, page = new_page(browser)
    try:
        pid = create_project(page, "人工验证应用")
        page.goto("about:blank")
        page.goto(BASE + "/#" + pid)
        page.get_by_role("button", name="直接生成").click()
        manual_btn = page.locator('[data-manual-verify-card="1"]:visible').first
        manual_btn.wait_for(timeout=20000)
        manual_btn.click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 1 and all(r["status"] != "running" for r in x["runs"]) and x.get("pendingCandidate") is None,
            timeout=20000,
        )
        v1 = d["versions"][0]
        assert v1["verification"].get("manual", {}).get("state") == "pending", v1["verification"]
        assert v1["verification"]["verdict"] == "partial", v1["verification"]
        assert "人工验证中" in v1["summary"], v1["summary"]
        wait_check = [c for c in v1["verification"]["checks"] if c.get("flowId") == "manual-wait"][0]
        assert wait_check["status"] == "skipped", wait_check
        page.locator('[data-manual-pending="1"]').wait_for(timeout=5000)
        page.locator('[data-confirm-manual="1"]').click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 1 and x["versions"][0]["verification"].get("manual", {}).get("state") == "confirmed",
            timeout=15000,
        )
        confirmed = d["versions"][0]["verification"]
        assert confirmed["verdict"] == "passed" and confirmed["ok"] is True, confirmed
        wait_check = [c for c in confirmed["checks"] if c.get("flowId") == "manual-wait"][0]
        assert wait_check.get("waived", {}).get("note") == "人工验证确认正常", wait_check
        page.wait_for_function("() => !document.querySelector('[data-manual-pending]')", timeout=5000)
        page.get_by_text("人工验证通过").first.wait_for(timeout=5000)
        print("10. manual verification saved version, then confirm closed all pending checks as manual waivers")
    finally:
        ctx.close()


def scenario_focused_manual_verify(browser):
    ctx, page = new_page(browser)
    try:
        # 二次修改只涉及目标条件：首候选失败后进入定向验证（只跑 open + 失败流程），
        # 人工验证仍应可用并保存“人工验证中”版本（缺失的已有流程补未执行占位）
        pid = create_project(page, "无改善应用")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("把目标文字改对")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: any(
                r["kind"] == "modify"
                and (r.get("latestCandidate") or {}).get("attempt") == 1
                for r in x["runs"]
            ) and any(r["status"] == "running" for r in x["runs"]),
            timeout=60000,
        )
        run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert run["latestCandidate"]["attempt"] == 1, run
        # 给客户端接收修复候选并启动定向验证留出时间（目标流程失败前会等待数秒）
        page.wait_for_timeout(700)
        manual_btn = page.locator('[data-manual-verify="1"]:visible').first
        manual_btn.wait_for(timeout=10000)
        manual_btn.click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]),
            timeout=20000,
        )
        v2 = d["versions"][1]
        assert v2["verification"].get("manual", {}).get("state") == "pending", v2["verification"]
        assert v2["verification"]["verdict"] == "partial", v2["verification"]
        assert "人工验证中" in v2["summary"], v2["summary"]
        title_check = [c for c in v2["verification"]["checks"] if c.get("flowId") == "title"][0]
        assert title_check["status"] == "skipped" and not title_check.get("waived"), title_check
        assert "无关改动" in v2["html"], v2["html"]
        run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert run["status"] == "succeeded", run
        page.locator('[data-confirm-manual="1"]').click()
        d = wait_project(
            page, pid,
            lambda x: x["versions"][1]["verification"].get("manual", {}).get("state") == "confirmed",
            timeout=15000,
        )
        assert d["versions"][1]["verification"]["verdict"] == "passed", d["versions"][1]["verification"]
        print("11. focused modify verification allowed manual fallback; missing regression flows saved as skipped placeholders")
    finally:
        ctx.close()


def scenario_repair_wait_manual_verify(browser):
    ctx, page = new_page(browser)
    try:
        # 修复模型生成期间点击人工验证：立即保存上一候选、中止在途修复，迟到结果不能覆盖版本/任务状态
        pid = create_project(page, "无改善应用")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("把目标文字改对（慢速修复）")
        page.get_by_role("button", name="发送").click()
        page.get_by_text("正在根据未通过的 1 项检查修复").first.wait_for(timeout=40000)
        manual_btn = page.locator('[data-manual-verify-card="1"]:visible').first
        manual_btn.wait_for(timeout=5000)
        manual_btn.click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]),
            timeout=20000,
        )
        v2 = d["versions"][1]
        assert v2["verification"].get("manual", {}).get("state") == "pending", v2["verification"]
        assert "人工验证中" in v2["summary"], v2["summary"]
        assert "无关改动" in v2["html"], v2["html"]
        run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert run["status"] == "succeeded", run
        title_check = [c for c in v2["verification"]["checks"] if c.get("flowId") == "title"][0]
        assert title_check["status"] == "passed", title_check
        # 慢速修复请求稍后结束也不能再产出候选、覆盖版本或把 run 改回 failed
        page.wait_for_timeout(1800)
        d2 = detail_of(page, pid)
        assert len(d2["versions"]) == 2, d2["versions"]
        assert [r for r in d2["runs"] if r["kind"] == "modify"][-1]["status"] == "succeeded", d2["runs"]
        assert d2["versions"][1]["html"] == v2["html"], "迟到修复不应覆盖已保存的人工验证版本"
        print("12. manual verification during repair wait saved previous candidate and cancelled in-flight repair")
    finally:
        ctx.close()


def scenario_failed_run_manual_fallback(browser):
    ctx, page = new_page(browser)
    try:
        # 自动修复最终失败后（刷新页面仍在）可人工验证保存；已有更新版本时保存前提示
        pid = create_project(page, "无改善应用")
        d = generate_first(page, pid)
        v1_id = d["versions"][0]["id"]
        page.get_by_placeholder("描述要修改的地方").fill("把目标文字改对")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: any(r["kind"] == "modify" and r["status"] == "failed" for r in x["runs"])
            and all(r["status"] != "running" for r in x["runs"]) and x.get("pendingCandidate") is None,
            timeout=100000,
        )
        failed_run = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert failed_run["status"] == "failed" and len(d["versions"]) == 1, failed_run
        assert (failed_run.get("latestCandidate") or {}).get("status") == "failed", failed_run
        # 回滚产生一个更新版本（当前版本不再是失败候选的基础版本），刷新后入口仍应存在
        status = page.evaluate(
            """async ([pid, vid]) => {
                const r = await fetch(`/api/projects/${pid}/rollback`, {
                    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ versionId: vid })
                });
                return r.status;
            }""",
            [pid, v1_id],
        )
        assert status in (200, 201), status
        page.reload()
        save_btn = page.locator(f'[data-manual-save="{failed_run["id"]}"]')
        save_btn.wait_for(timeout=10000)
        dialogs = []
        page.on("dialog", lambda dlg: (dialogs.append(dlg.message), dlg.accept()))
        save_btn.click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 3 and all(r["status"] != "running" for r in x["runs"]),
            timeout=20000,
        )
        assert any("更新的版本" in message for message in dialogs), dialogs
        v3 = d["versions"][2]
        assert v3["verification"].get("manual", {}).get("state") == "pending", v3["verification"]
        assert "人工验证中" in v3["summary"], v3["summary"]
        assert "无关改动" in v3["html"], v3["html"]
        assert d["project"]["current_version_id"] == v3["id"], d["project"]
        page.locator('[data-confirm-manual="1"]').click()
        d = wait_project(
            page, pid,
            lambda x: x["versions"][2]["verification"].get("manual", {}).get("state") == "confirmed",
            timeout=15000,
        )
        assert d["versions"][2]["verification"]["verdict"] == "passed", d["versions"][2]["verification"]
        print("13. failed modify run kept manual fallback after refresh and newer version; confirmed as manual version")
    finally:
        ctx.close()


def scenario_direct_visual_modify(browser):
    ctx, page = new_page(browser)
    try:
        # 具体但无法自动核对的样式反馈：跳过条件基线和追问，直接进入修改
        pid = create_project(page, "直接视觉应用")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("把页面里的按钮颜色改成蓝色")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]),
            timeout=60000,
        )
        v2 = d["versions"][1]
        assert "直接修改完成" in v2["html"], v2["html"]
        assert v2["verification"].get("manual", {}).get("state") != "pending", v2["verification"]
        mod = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert mod["status"] == "succeeded", mod
        reqs = [r for r in mock_requests() if "直接视觉应用" in json.dumps(r, ensure_ascii=False)]
        assert any("直接按用户描述修改" in json.dumps(r, ensure_ascii=False) for r in reqs), "修改请求应带直接修改上下文"
        assert not any("需要你补充" in (r.get("messages", [{}])[-1].get("content") or "") for r in reqs)
        print("14. visual/style feedback skipped condition gate and modified directly")
    finally:
        ctx.close()


def scenario_baseline_satisfied_refine_direct(browser):
    ctx, page = new_page(browser)
    try:
        # 条件在当前版本已满足 -> 一次辨别力重试仍无区分度 -> 自动降级直接修改
        pid = create_project(page, "基线满足应用")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("把按钮样式调整一下")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]),
            timeout=60000,
        )
        mod = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert mod["status"] == "succeeded", mod
        assert "直接修改完成" in d["versions"][1]["html"]
        reqs = mock_requests()
        assert any("上一版自动核对条件" in json.dumps(r, ensure_ascii=False) for r in reqs), "应先做一次辨别力重试"
        assert any("直接按用户描述修改" in json.dumps(r, ensure_ascii=False) for r in reqs), "无法区分时应降级直接修改"
        print("15. baseline-satisfied condition retried once then fell back to direct modify")
    finally:
        ctx.close()


def scenario_condition_discriminating_refine(browser):
    ctx, page = new_page(browser)
    try:
        # 条件当前版本已满足 -> 辨别力重试写出更强条件 -> 重新基线失败 -> 正常条件修改闭环
        pid = create_project(page, "条件辨别应用")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("把目标文字改对")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]),
            timeout=90000,
        )
        v2 = d["versions"][1]
        assert "目标正确" in v2["html"], v2["html"]
        assert v2["verification"]["ok"] is True, v2["verification"]
        mod = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert mod["status"] == "succeeded", mod
        reqs = mock_requests()
        assert any("上一版自动核对条件" in json.dumps(r, ensure_ascii=False) for r in reqs), "应触发辨别力重试"
        print("16. refined discriminating condition re-ran baseline and completed condition modify loop")
    finally:
        ctx.close()


def scenario_clarify_once_then_direct(browser):
    ctx, page = new_page(browser)
    try:
        # 追问一次后用户补充，第二次不再追问，强制降级直接修改
        pid = create_project(page, "做一个记事本")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("无法核对应用")
        page.get_by_role("button", name="发送").click()
        page.get_by_text("你希望具体看到哪个元素").first.wait_for(timeout=30000)
        d = detail_of(page, pid)
        assert [v["seq"] for v in d["versions"]] == [1], d["versions"]
        page.get_by_placeholder("描述要修改的地方").fill("补充：按钮改蓝色")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]),
            timeout=60000,
        )
        mods = [r for r in d["runs"] if r["kind"] == "modify"]
        assert len(mods) == 2, mods
        assert mods[0]["status"] == "failed" and "需要你补充一个具体信息" in mods[0]["error"], mods[0]
        assert mods[1]["status"] == "succeeded" and "需要你补充" not in (mods[1]["error"] or ""), mods[1]
        assert "modified" in d["versions"][1]["html"]
        print("17. clarification asked once; user follow-up forced direct modify without another question")
    finally:
        ctx.close()


def scenario_overflow_condition_fix(browser):
    ctx, page = new_page(browser)
    try:
        # 删除按钮文字溢出边框：expectNoOverflow 基线失败 -> 修改 CSS -> 验收通过
        pid = create_project(page, "溢出断言应用")
        generate_first(page, pid)
        page.get_by_placeholder("描述要修改的地方").fill("我的购物车 界面 商品展示栏目 的 删除 按钮宽度不够，导致文字展示出按钮边框了")
        page.get_by_role("button", name="发送").click()
        d = wait_project(
            page, pid,
            lambda x: len(x["versions"]) == 2 and all(r["status"] != "running" for r in x["runs"]),
            timeout=90000,
        )
        v2 = d["versions"][1]
        assert v2["verification"]["ok"] is True, v2["verification"]
        assert ".qty .btn.danger { width: auto" in v2["html"], v2["html"]
        checks = v2["verification"]["checks"]
        overflow_check = [c for c in checks if c.get("flowId") and c.get("title") == "删除按钮文字不超出边框"]
        assert overflow_check and overflow_check[0]["status"] == "passed", checks
        mod = [r for r in d["runs"] if r["kind"] == "modify"][-1]
        assert mod["status"] == "succeeded", mod
        print("18. expectNoOverflow detected text overflow in baseline and CSS fix passed verification")
    finally:
        ctx.close()

SCENARIOS = [
    scenario("progressive-condition", "目标条件部分改善 + 历史遗留失败不阻塞保存", scenario_progressive_condition),
    scenario("candidate-escalation", "三次候选升级：诊断 + 增强模型换实现", scenario_candidate_escalation),
    scenario("unverifiable-question", "无法自动核对时停下问一个具体问题", scenario_unverifiable_question),
    scenario("working-draft", "验收中人工停止留下草稿并可放弃", scenario_working_draft),
    scenario("token-budget", "每轮 token 预算上限触发停止", scenario_token_budget),
    scenario("no-improvement-restart", "无改善候选丢弃并从当前版本重新开始", scenario_no_improvement_restart),
    scenario("placeholder-script", "占位脚本被静态校验拦截并重试", scenario_placeholder_script),
    scenario("stuck-loading", "持续加载判自动不可用但仍可人工验证兜底", scenario_stuck_loading),
    scenario("setup-blocked", "前置失败阻塞依赖流程", scenario_setup_blocked),
    scenario("manual-verification", "人工验证保存并确认等价全部人工关闭", scenario_manual_verification),
    scenario("focused-manual-verify", "修改定向验证期间人工验证兜底", scenario_focused_manual_verify),
    scenario("repair-wait-manual-verify", "修复等待期间人工验证并中止在途修复", scenario_repair_wait_manual_verify),
    scenario("failed-run-manual-fallback", "自动修复失败后刷新仍可人工验证（已有版本提示）", scenario_failed_run_manual_fallback),
    scenario("direct-visual-modify", "样式反馈跳过条件门禁直接修改", scenario_direct_visual_modify),
    scenario("baseline-satisfied-refine-direct", "条件已满足：辨别力重试后降级直接修改", scenario_baseline_satisfied_refine_direct),
    scenario("condition-discriminating-refine", "条件辨别力重试后重新基线并正常修改", scenario_condition_discriminating_refine),
    scenario("clarify-once-then-direct", "追问一次后不再追问直接修改", scenario_clarify_once_then_direct),
    scenario("overflow-condition-fix", "expectNoOverflow 检测文字溢出并修复", scenario_overflow_condition_fix),
]

if __name__ == "__main__":
    main("phase2", SCENARIOS)
