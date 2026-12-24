from pathlib import Path

from common import BASE, main, scenario

AXE_PATH = str(Path("node_modules/axe-core/axe.min.js").resolve())


def scan(page, label):
    page.add_script_tag(path=AXE_PATH)
    result = page.evaluate(
        """async () => await axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
            rules: { 'color-contrast': { enabled: true } },
        })"""
    )
    serious = [v for v in result["violations"] if v.get("impact") in ("critical", "serious")]
    for v in serious:
        print(f"  [{v['impact']}] {v['id']}: {v['help']} ({len(v['nodes'])} nodes)")
        for n in v["nodes"][:3]:
            data = (n.get("any") or [{}])[0].get("data") or {}
            print("    ", n.get("target"), "-", data.get("fgColor"), "on", data.get("bgColor"), data.get("contrastRatio"), (n.get("failureSummary") or "").split("\n")[0][:120])
    assert not serious, f"{label} 存在严重可访问性问题: {[v['id'] for v in serious]}"
    print(f"axe {label}: ok ({len(result['violations'])} minor violations)")


def scenario_workspace_a11y(browser):
    page = browser.new_page(viewport={"width": 1440, "height": 900})
    try:
        page.goto(BASE)
        page.get_by_placeholder("描述你想做的应用").wait_for(timeout=10000)
        scan(page, "home")

        # 新建并进入计划确认态（mock 模型）
        composer = page.get_by_placeholder("描述你想做的应用")
        composer.fill("做一个记事本")
        composer.press("Enter")
        page.get_by_role("textbox", name="步骤 1", exact=True).wait_for(timeout=10000)
        scan(page, "plan-confirm")

        # 打开预置项目：对话 + 预览画布
        page.goto(BASE)
        page.locator("button", has_text="记录收支并统计总额").click()
        page.frame_locator("iframe[title='应用预览']").locator("h1").filter(has_text="记账本").wait_for(timeout=10000)
        scan(page, "project-workspace")

        # 键盘：从输入框 Tab 到发送按钮可聚焦，Enter 可发送
        composer = page.get_by_placeholder("描述要修改的地方")
        composer.focus()
        page.keyboard.press("Tab")
        focused = page.evaluate("document.activeElement && (document.activeElement.getAttribute('aria-label') || document.activeElement.tagName)")
        assert focused == "发送", focused
        print("keyboard: composer -> send button focus ok")
    finally:
        page.context.close()


SCENARIOS = [
    scenario("workspace-a11y", "首页/计划/工作台可访问性与键盘焦点", scenario_workspace_a11y),
]

if __name__ == "__main__":
    main("a11y", SCENARIOS)
