import re

from common import BASE, data_of, detail_of, main, make_context, new_page, run_scenarios, scenario  # noqa: F401


def scenario_publish_lifecycle(browser):
    owner_ctx, page = new_page(browser, console_errors=True)
    va_ctx = vb_ctx = None
    try:
        page.goto(BASE)

        # 生成版本 1 并在所有者预览里写入数据
        composer = page.get_by_placeholder("描述你想做的应用")
        composer.fill("做一个记事本")
        composer.press("Enter")
        page.get_by_role("textbox", name="步骤 1", exact=True).wait_for(timeout=10000)
        page.get_by_role("button", name="确认并生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").wait_for(state="visible", timeout=15000)
        assert frame.locator("h1").inner_text() == "v1"
        frame.locator("#save").click()
        frame.locator("#out").filter(has_text="saved").wait_for(timeout=5000)
        page.wait_for_timeout(300)
        pid = page.evaluate("location.hash.slice(1)")
        owner_data = detail_of(page, pid)
        assert page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}/data`)).json()).data", pid) == {
            "notes": {"text": "hello", "count": 1}
        }
        assert owner_data["publication"] is None
        print("0. owner generated v1 and saved preview data")

        # 发布版本 1
        page.get_by_role("button", name="发布", exact=True).click()
        panel = page.get_by_role("dialog", name="发布设置")
        panel.wait_for(timeout=5000)
        panel.get_by_role("button", name="发布当前版本 v1").click()
        page.get_by_text(re.compile("已发布版本 1")).wait_for(timeout=5000)
        d = detail_of(page, pid)
        pub = d["publication"]
        assert pub and pub["version_seq"] == 1 and len(pub["slug"]) >= 8, pub
        slug = pub["slug"]
        assert page.get_by_role("button", name=re.compile("已发布 v1")).count() == 1
        # 发布后弹层仍打开：点击预览 iframe 应关闭它（iframe 内点击不冒泡到父文档）
        # 弹层锚定预览工具栏右下，点击 iframe 左下角避开遮挡
        page.get_by_role("dialog", name="发布设置").wait_for(timeout=5000)
        iframe_box = page.locator("iframe").bounding_box()
        page.mouse.click(iframe_box["x"] + 40, iframe_box["y"] + iframe_box["height"] - 40)
        page.get_by_role("dialog", name="发布设置").wait_for(state="hidden", timeout=5000)
        print("1. published v1, popover closes on preview click, slug =", slug)

        # 访客 A（无 owner Cookie）：打开公开页，数据为空，写入自己的数据
        va_ctx = make_context(browser, {"width": 390, "height": 844})
        va = va_ctx.new_page()
        va.goto(f"{BASE}/a/{slug}")
        vf = va.frame_locator("iframe")
        vf.locator("h1").filter(has_text="v1").wait_for(timeout=10000)
        assert vf.locator("#out").inner_text() == "loaded:null", vf.locator("#out").inner_text()
        assert vf.locator("#save").is_visible()
        # sandbox / CSP 安全属性
        sandbox = va.locator("iframe").get_attribute("sandbox")
        assert sandbox == "allow-scripts allow-forms allow-modals", sandbox
        assert "allow-same-origin" not in sandbox
        assert vf.locator('meta[http-equiv="Content-Security-Policy"]').get_attribute("content").startswith("default-src 'none'")
        cookies = {c["name"] for c in va_ctx.cookies()}
        assert "owner_id" not in cookies, cookies
        vf.locator("#save").click()
        vf.locator("#out").filter(has_text="saved").wait_for(timeout=5000)
        va.wait_for_timeout(300)
        assert data_of(va, f"/api/apps/{slug}/data") == {"notes": {"text": "hello", "count": 1}}
        robots = va.locator('meta[name="robots"]').get_attribute("content") or ""
        assert "noindex" in robots, robots
        print("2. visitor A opened public page, sandbox/CSP ok, saved own data")

        # 访客 B：独立数据
        vb_ctx = make_context(browser, {"width": 390, "height": 844})
        vb = vb_ctx.new_page()
        vb.goto(f"{BASE}/a/{slug}")
        vbf = vb.frame_locator("iframe")
        vbf.locator("h1").filter(has_text="v1").wait_for(timeout=10000)
        assert vbf.locator("#out").inner_text() == "loaded:null"
        assert data_of(vb, f"/api/apps/{slug}/data") == {}
        print("3. visitor B has isolated empty data")

        # 所有者打开公开页：看到自己的工作台数据
        owner_public = owner_ctx.new_page()
        owner_public.goto(f"{BASE}/a/{slug}")
        opf = owner_public.frame_locator("iframe")
        opf.locator("h1").filter(has_text="v1").wait_for(timeout=10000)
        assert opf.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}', opf.locator("#out").inner_text()
        owner_public.close()
        print("4. owner opening public URL sees owner preview data")

        # 修改成版本 2：线上仍是 v1
        page.bring_to_front()
        modify = page.get_by_placeholder("描述要修改的地方")
        modify.fill("改一下标题")
        page.get_by_role("button", name="发送").click()
        page.get_by_role("button", name="查看版本 2").wait_for(timeout=15000)
        page.wait_for_timeout(300)
        assert detail_of(page, pid)["publication"]["version_seq"] == 1
        va.reload()
        vf.locator("h1").filter(has_text="v1").wait_for(timeout=10000)
        print("5. modify created v2 but public page still serves v1")

        # 重新发布 v2
        trigger = page.get_by_role("button", name=re.compile("已发布 v1"))
        if page.get_by_role("dialog", name="发布设置").count() == 0:
            trigger.click()
        panel = page.get_by_role("dialog", name="发布设置")
        panel.wait_for(timeout=5000)
        panel.get_by_text("有未发布更新").wait_for(timeout=5000)
        panel.get_by_role("button", name="重新发布当前版本 v2").click()
        page.get_by_text(re.compile("已发布版本 2")).wait_for(timeout=5000)
        va.reload()
        vf.locator("h1").filter(has_text="modified").wait_for(timeout=10000)
        assert vf.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}'
        print("6. republish v2 -> public page updated, visitor data kept")

        # 回滚到版本 1（生成版本 3），线上仍为 v2，需要重新发布
        page.get_by_role("button", name="查看版本 1").click()
        page.get_by_role("button", name="回滚到此版本").last.click()
        page.get_by_role("dialog").filter(has_text="回滚到版本 1").get_by_role("button", name="确认回滚").click()
        page.get_by_role("button", name="查看版本 3").wait_for(timeout=10000)
        assert detail_of(page, pid)["publication"]["version_seq"] == 2
        va.reload()
        vf.locator("h1").filter(has_text="modified").wait_for(timeout=10000)
        trigger = page.get_by_role("button", name=re.compile("已发布 v2"))
        if page.get_by_role("dialog", name="发布设置").count() == 0:
            trigger.click()
        panel = page.get_by_role("dialog", name="发布设置")
        panel.get_by_role("button", name="重新发布当前版本 v3").click()
        page.get_by_text(re.compile("已发布版本 3")).wait_for(timeout=5000)
        va.reload()
        vf.locator("h1").filter(has_text="v1").wait_for(timeout=10000)
        assert vf.locator("#out").inner_text() == 'loaded:{"text":"hello","count":1}'
        print("7. rollback v3 did not auto-publish; republish v3 -> public shows v1 content")

        # 取消发布：公开页 404，数据接口 404
        trigger = page.get_by_role("button", name=re.compile("已发布 v3"))
        if page.get_by_role("dialog", name="发布设置").count() == 0:
            trigger.click()
        panel = page.get_by_role("dialog", name="发布设置")
        panel.get_by_role("button", name="取消发布").click()
        panel.get_by_role("button", name="确认取消").click()
        page.get_by_text(re.compile("已取消发布")).wait_for(timeout=5000)
        assert detail_of(page, pid)["publication"] is None
        va.reload()
        va.get_by_text("应用不存在或已取消发布").wait_for(timeout=10000)
        status = va.evaluate("async (s) => (await fetch(`/api/apps/${s}/data`)).status", slug)
        assert status == 404, status
        manifest_status = va.evaluate("async (s) => (await fetch(`/api/apps/${s}`)).status", slug)
        assert manifest_status == 404, manifest_status
        print("8. unpublish -> public page 404, data API 404")

        # 重新发布复用原 slug
        trigger = page.get_by_role("button", name="发布", exact=True)
        if page.get_by_role("dialog", name="发布设置").count() == 0:
            trigger.click()
        panel = page.get_by_role("dialog", name="发布设置")
        panel.get_by_role("button", name="发布当前版本 v3").click()
        page.get_by_text(re.compile("已发布版本 3")).wait_for(timeout=5000)
        assert detail_of(page, pid)["publication"]["slug"] == slug
        va.goto(f"{BASE}/a/{slug}")
        vf.locator("h1").filter(has_text="v1").wait_for(timeout=10000)
        print("9. republish reuses slug and public page works again")
    finally:
        for ctx in (vb_ctx, va_ctx, owner_ctx):
            if ctx:
                try:
                    ctx.close()
                except Exception:
                    pass


def scenario_invalid_slug(browser):
    ctx, bad = new_page(browser)
    try:
        bad.goto(f"{BASE}/a/doesNotExist123")
        bad.get_by_text("应用不存在或已取消发布").wait_for(timeout=10000)
        assert bad.evaluate("async () => (await fetch('/api/apps/doesNotExist123')).status") == 404
        print("10. invalid slug returns friendly not-found page")
    finally:
        ctx.close()


SCENARIOS = [
    scenario("publish-lifecycle", "发布→访客隔离→修改→重新发布→回滚→取消/复用 slug", scenario_publish_lifecycle, tags=["smoke"]),
    scenario("invalid-slug", "无效 slug 返回友好提示页", scenario_invalid_slug),
]

if __name__ == "__main__":
    main("publish", SCENARIOS)
