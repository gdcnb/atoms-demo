import json
import os
import urllib.request
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE_URL", "http://127.0.0.1:3100")
MOCK = os.environ.get("MOCK_URL", "http://127.0.0.1:3199")


def mock_requests():
    with urllib.request.urlopen(MOCK + "/__requests") as r:
        return json.loads(r.read())


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context()
    page = ctx.new_page()
    page.on("console", lambda m: print("console:", m.type, m.text) if m.type == "error" else None)
    page.goto(BASE)

    # 预置项目
    page.locator("button", has_text="记录收支并统计总额").wait_for(timeout=5000)
    page.locator("button", has_text="记录收支并统计总额").click()
    frame = page.frame_locator("iframe")
    frame.locator("h1").filter(has_text="记账本").wait_for(timeout=10000)
    pid = page.evaluate("location.hash.slice(1)")
    detail = page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}`)).json())", pid)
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
    ctx2 = browser.new_context()
    page2 = ctx2.new_page()
    page2.goto(BASE)
    page2.locator("button", has_text="记录收支并统计总额").wait_for(timeout=5000)
    page2.locator("button", has_text="记录收支并统计总额").click()
    page2.frame_locator("iframe").locator("h1").filter(has_text="记账本").wait_for(timeout=10000)
    pid3 = page2.evaluate("location.hash.slice(1)")
    assert pid3 != pid
    data3 = page2.evaluate("async (id) => (await (await fetch(`/api/projects/${id}/data`)).json()).data", pid3)
    assert data3 == {}, data3
    print("4. different visitor gets an isolated copy")
    ctx2.close()

    # 一键修复
    broken_id = page.evaluate("async () => (await (await fetch('/api/projects', {method:'POST', body: JSON.stringify({prompt:'做一个出错应用'})})).json()).id")
    page.goto("about:blank")
    page.goto(BASE + "/#" + broken_id)
    page.get_by_role("button", name="开始生成").click()
    frame = page.frame_locator("iframe")
    frame.locator("h1").filter(has_text="broken").wait_for(timeout=10000)
    banner = page.get_by_role("alert").filter(has_text="应用运行出错")
    banner.wait_for(timeout=5000)
    print("5. runtime error captured:", banner.inner_text())
    page.get_by_role("button", name="一键修复").click()
    frame.locator("h1").filter(has_text="fixed").wait_for(timeout=15000)
    detail = page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}`)).json())", broken_id)
    assert [v["seq"] for v in detail["versions"]] == [1, 2], detail["versions"]
    assert detail["versions"][1]["summary"].startswith("修复："), detail["versions"][1]["summary"]
    assert any("修复运行报错" in m["content"] for m in detail["messages"])
    assert page.get_by_role("alert").filter(has_text="应用运行出错").count() == 0
    reqs = mock_requests()
    fix_req = reqs[-1]["messages"][1]["content"]
    assert "测试报错" in fix_req and "<h1>broken</h1>" in fix_req, fix_req[:200]
    print("6. one-click fix created repaired version:", detail["versions"][1]["summary"])

    # 预置项目番茄钟和习惯打卡冒烟
    page.goto("about:blank")
    page.goto(BASE)
    page.locator("button", has_text="25 分钟倒计时").click()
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
    assert "应用运行出错" not in page.locator("aside").inner_text()
    print("7. pomodoro and habit seeds smoke ok")

    browser.close()
