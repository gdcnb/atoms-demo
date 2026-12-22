import os
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE_URL", "http://127.0.0.1:3100")

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page()
    page.on("console", lambda m: print("console:", m.type, m.text) if m.type == "error" else None)
    page.goto(BASE)

    page.get_by_placeholder("描述你想做的应用").fill("做一个记事本")
    page.get_by_role("button", name="生成应用").click()

    # 计划确认
    plan_box = page.get_by_placeholder("每行一步")
    plan_box.wait_for(timeout=10000)
    assert plan_box.input_value() == "添加记录\n展示统计\n删除记录", plan_box.input_value()
    print("0. plan generated and shown for confirmation")
    plan_box.fill("添加记录\n展示统计\n删除记录\n按日期筛选")
    page.get_by_role("button", name="确认并生成").click()

    frame = page.frame_locator("iframe")
    frame.locator("h1").wait_for(state="visible", timeout=15000)
    assert frame.locator("h1").inner_text() == "v1", frame.locator("h1").inner_text()
    frame.locator("#out").filter(has_text="loaded:null").wait_for(timeout=5000)
    print("1. generate ok after plan confirm, initial appStorage.get = null")

    frame.locator("#save").click()
    frame.locator("#out").filter(has_text="saved").wait_for(timeout=5000)
    pid = page.evaluate("location.hash.slice(1)")
    data = page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}/data`)).json()).data", pid)
    assert data == {"notes": {"text": "hello", "count": 1}}, data
    print("2. appStorage.set persisted via bridge:", data)

    page.get_by_placeholder("描述要修改的地方，如：增加按月份筛选").fill("改一下标题")
    page.get_by_role("button", name="发送修改").click()
    frame.locator("h1").filter(has_text="modified").wait_for(timeout=15000)
    assert frame.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}', frame.locator("#out").inner_text()
    print("3. modify ok, data kept across version")

    page.get_by_label("选择版本").select_option(label="版本 1")
    frame.locator("h1").filter(has_text="v1").wait_for(timeout=5000)
    assert frame.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}'
    print("4. old version preview works, data shared across versions")

    page.get_by_role("button", name="回滚到此版本").click()
    frame.locator("h1").filter(has_text="v1").wait_for(timeout=5000)
    page.get_by_label("选择版本").locator("option:checked").filter(has_text="版本 3（当前）").wait_for(state="attached", timeout=5000)
    assert frame.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}'
    print("5. rollback -> version 3 current, html from v1, data still there")

    page.reload()
    frame = page.frame_locator("iframe")
    frame.locator("h1").filter(has_text="v1").wait_for(timeout=10000)
    assert frame.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}'
    detail = page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}`)).json())", pid)
    assert [v["seq"] for v in detail["versions"]] == [1, 2, 3], detail["versions"]
    assert any("已回滚到版本 1" in m["content"] for m in detail["messages"])
    print("6. reload keeps data and version history:", [v["summary"] for v in detail["versions"]])

    # 停止：慢速应用
    slow_id = page.evaluate("async () => (await (await fetch('/api/projects', {method:'POST', body: JSON.stringify({prompt:'慢速应用'})})).json()).id")
    page.goto("about:blank")
    page.goto(BASE + "/#" + slow_id)
    page.get_by_role("button", name="开始生成").click()
    page.get_by_role("button", name="停止生成").wait_for(state="visible", timeout=5000)
    page.wait_for_function("document.body.innerText.includes('已接收')", timeout=5000)
    page.get_by_role("button", name="停止生成").click()
    page.get_by_role("alert").filter(has_text="已停止生成").wait_for(timeout=5000)
    detail = page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}`)).json())", slow_id)
    assert detail["versions"] == [], detail["versions"]
    print("7. stop cancels generation without creating a version")

    browser.close()
