from common import BASE, detail_of, main, make_context, new_page, scenario


def scenario_version_strip_history(browser):
    owner_ctx, page = new_page(browser, console_errors=True)
    mobile_ctx = None
    try:
        page.goto(BASE)

        # 生成 v1，再修改出 v2（只需 3 次 mock 模型调用）
        composer = page.get_by_placeholder("描述你想做的应用")
        composer.fill("做一个记事本")
        composer.press("Enter")
        page.get_by_role("textbox", name="步骤 1", exact=True).wait_for(timeout=10000)
        page.get_by_role("button", name="确认并生成").click()
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=15000)

        modify = page.get_by_placeholder("描述要修改的地方")
        modify.fill("改一下标题")
        page.get_by_role("button", name="发送").click()
        page.get_by_role("button", name="查看版本 2").wait_for(timeout=15000)
        pid = page.evaluate("location.hash.slice(1)")
        detail = detail_of(page, pid)
        v1, v2 = detail["versions"][0], detail["versions"][1]

        # 通过回滚 API 循环造出 27 个版本（不消耗模型调用额度）
        page.evaluate(
            """async ([id, v1, v2]) => {
                for (let i = 0; i < 25; i++) {
                    const target = i % 2 === 0 ? v1 : v2;
                    const res = await fetch(`/api/projects/${id}/rollback`, {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ versionId: target }),
                    });
                    if (!res.ok) throw new Error(await res.text());
                }
            }""",
            [pid, v1["id"], v2["id"]],
        )
        # 显式把版本 2 发布，用于检查版本历史的「已发布」标记
        page.evaluate(
            """async ([id, versionId]) => {
                const res = await fetch(`/api/projects/${id}/publish`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ versionId }),
                });
                if (!res.ok) throw new Error(await res.text());
            }""",
            [pid, v2["id"]],
        )
        detail = detail_of(page, pid)
        assert len(detail["versions"]) == 27, len(detail["versions"])
        assert detail["project"]["current_version_id"] == detail["versions"][-1]["id"]
        assert detail["publication"]["version_id"] == v2["id"]

        page.reload(wait_until="networkidle")
        frame = page.frame_locator("iframe[title='应用预览']")
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=15000)
        page.wait_for_timeout(300)

        # 横向版本条只展示最近 3 个 + 更多（更多紧跟在最近版本后面）
        strip = page.get_by_role("group", name="版本时间线")
        assert strip.get_by_role("button").count() == 3, strip.get_by_role("button").count()
        assert strip.get_by_role("button", name="查看版本 1").count() == 0
        labels = [strip.get_by_role("button").nth(i).get_attribute("aria-label") for i in range(3)]
        assert labels == ["查看版本 25", "查看版本 26", "查看版本 27（当前）"], labels
        more = page.get_by_role("button", name="更多", exact=True)
        assert more.count() == 1
        more_box = more.bounding_box()
        last_chip_box = strip.get_by_role("button").nth(2).bounding_box()
        assert more_box and last_chip_box and 0 <= more_box["x"] - (last_chip_box["x"] + last_chip_box["width"]) <= 24, (more_box, last_chip_box)
        print("1. 27 versions: strip shows recent 3 + adjacent More, old version not rendered as chip")

        # 打开版本历史面板，搜索、空结果、已发布标记
        more.click()
        dialog = page.get_by_role("dialog", name="版本历史")
        dialog.wait_for(timeout=5000)
        assert "共 27 个版本" in dialog.inner_text()
        # 点击预览 iframe 时历史面板应关闭（iframe 内点击不冒泡到父文档）
        # 面板锚定工具栏下方，点击 iframe 左下角避开遮挡
        iframe_box = page.locator("iframe").bounding_box()
        page.mouse.click(iframe_box["x"] + 40, iframe_box["y"] + iframe_box["height"] - 40)
        dialog.wait_for(state="hidden", timeout=5000)
        more.click()
        dialog.wait_for(timeout=5000)
        search = dialog.get_by_label("搜索版本")
        search.fill("修改")
        dialog.get_by_text("修改：改一下标题").wait_for(timeout=5000)
        assert dialog.get_by_role("button").count() == 1, dialog.get_by_role("button").count()
        assert dialog.get_by_text("已发布").count() == 1
        search.fill("不存在xyz")
        dialog.get_by_text("没有匹配的版本").wait_for(timeout=5000)
        search.fill("生成版本 1")
        dialog.get_by_text("生成版本 1", exact=True).wait_for(timeout=5000)
        assert dialog.get_by_role("button").count() == 1
        search.fill("修改")
        dialog.get_by_role("button").filter(has_text="修改：改一下标题").click()
        page.get_by_text("正在查看历史版本 v2（只读）").wait_for(timeout=5000)
        frame.locator("h1").filter(has_text="modified").wait_for(timeout=5000)
        print("2. version history panel closes on preview click, search/empty/published marker works, selected v2")

        # 正在查看的早期版本固定显示在最前，横向条仍最多 3 个版本
        assert strip.get_by_role("button").count() == 3, strip.get_by_role("button").count()
        strip_buttons = strip.get_by_role("button")
        assert strip_buttons.nth(0).get_attribute("aria-label") == "查看版本 2（已发布）"
        assert strip_buttons.nth(0).get_attribute("aria-pressed") == "true"
        assert strip_buttons.nth(2).get_attribute("aria-label") == "查看版本 27（当前）"
        print("3. viewed old version pinned first, strip stays at max 3, published state marked")

        # 旧版本卡片紧凑化，当前版本保持完整说明
        assert page.get_by_text("应用数据保留，查看或回滚版本不会丢失已保存的数据。", exact=True).count() == 1
        assert page.get_by_role("button", name="查看 版本 2", exact=True).count() == 1
        assert page.get_by_role("button", name="回滚到版本 2", exact=True).count() == 1
        assert page.get_by_role("button", name="查看此版本").count() >= 1
        print("4. old version card compact, current version card full")

        # 回到当前版本
        page.get_by_role("button", name="回到当前版本").click()
        frame.locator("h1").filter(has_text="v1").wait_for(timeout=5000)
        assert strip.get_by_role("button").count() == 3
        assert strip.get_by_role("button").nth(2).get_attribute("aria-pressed") == "true"
        print("5. back to current version restores recent 3 strip")

        # 移动端视口：版本条不撑破、更多面板不超出屏幕
        mobile_ctx = make_context(browser, {"width": 390, "height": 844})
        mobile_ctx.add_cookies(owner_ctx.cookies())
        mp = mobile_ctx.new_page()
        mp.goto(f"{BASE}/#{pid}", wait_until="networkidle")
        mp.get_by_role("tablist", name="工作区视图").get_by_role("tab", name="预览").click()
        mp.frame_locator("iframe[title='应用预览']").locator("h1").filter(has_text="v1").wait_for(timeout=10000)
        mobile_strip = mp.get_by_role("group", name="版本时间线")
        visible_chips = mobile_strip.locator("button:visible").count()
        assert visible_chips <= 3, visible_chips
        mp.get_by_role("button", name="更多", exact=True).click()
        mdialog = mp.get_by_role("dialog", name="版本历史")
        mdialog.wait_for(timeout=5000)
        box = mdialog.bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= 390, box
        assert mp.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        print("6. mobile: compact strip <=3 chips, history panel fits viewport")
    finally:
        if mobile_ctx:
            mobile_ctx.close()
        owner_ctx.close()


SCENARIOS = [
    scenario("version-strip-history", "多版本横向条、历史面板搜索与移动端适配", scenario_version_strip_history),
]

if __name__ == "__main__":
    main("versions", SCENARIOS)
