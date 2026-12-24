# e2e 公共工具：环境配置、场景注册与筛选、页面助手、结果汇总。
# 每个 e2e 脚本把自己的场景注册成 scenario(...) 列表，由 run_scenarios 负责筛选和逐个隔离执行。
import json
import os
import sys
import time
import traceback
import urllib.request

from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE_URL", "http://127.0.0.1:3100")
MOCK = os.environ.get("MOCK_URL", "http://127.0.0.1:3199")
DEFAULT_VIEWPORT = {"width": 1440, "height": 900}
SCENARIO_LIST_PREFIX = "E2E-SCENARIO\t"


def mock_requests():
    with urllib.request.urlopen(MOCK + "/__requests") as res:
        return json.load(res)


def create_project(page, prompt):
    page.goto(BASE)
    # 等首页自己的 /api/projects 请求完成，避免和首次签发 owner cookie 的请求竞争
    page.wait_for_timeout(600)
    return page.evaluate(
        """async (prompt) => {
            const res = await fetch('/api/projects', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ prompt }),
            });
            return (await res.json()).id;
        }""",
        prompt,
    )


def detail_of(page, pid):
    return page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}`)).json())", pid)


def data_of(page, path):
    return page.evaluate("async (p) => (await (await fetch(p)).json()).data", path)


def wait_project(page, pid, predicate, timeout=60000):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        last = detail_of(page, pid)
        try:
            if predicate(last):
                return last
        except Exception:
            pass
        page.wait_for_timeout(300)
    raise AssertionError(f"等待项目状态超时: {json.dumps(last, ensure_ascii=False)[:1200]}")


def make_context(browser, viewport=None):
    return browser.new_context(viewport=viewport or DEFAULT_VIEWPORT)


def new_page(browser, viewport=None, console_errors=False):
    """新建独立浏览器上下文和页面，返回 (ctx, page)；调用方负责 close。"""
    ctx = make_context(browser, viewport)
    page = ctx.new_page()
    if console_errors:
        page.on("console", lambda m: print("console:", m.type, m.text) if m.type == "error" else None)
    return ctx, page


def scenario(scenario_id, title, fn, tags=()):
    return {"id": scenario_id, "title": title, "fn": fn, "tags": list(tags)}


def _split(value):
    return [item.strip() for item in (value or "").split(",") if item.strip()]


def select_scenarios(script, scenarios):
    names = set(_split(os.environ.get("E2E_NAMES")))
    if names:
        names = {n.split(":", 1)[1] if n.startswith(script + ":") else n for n in names}
    grep = (os.environ.get("E2E_GREP") or "").strip().lower()
    tags = set(_split(os.environ.get("E2E_TAG")))
    selected = []
    for item in scenarios:
        all_tags = set(item["tags"]) | {script}
        if names and item["id"] not in names:
            continue
        if grep and grep not in item["id"].lower() and grep not in item["title"].lower():
            continue
        if tags and not (tags & all_tags):
            continue
        selected.append(item)
    return selected


def _write_result(path, script, scenarios, passed, failed, durations=None, sec=None):
    if not path:
        return
    try:
        with open(path, "w", encoding="utf-8") as f:
            json.dump({
                "script": script,
                "selected": [s["id"] for s in scenarios],
                "passed": passed,
                "failed": failed,
                "durations": durations or {},
                "sec": round(sec, 1) if sec is not None else None,
            }, f, ensure_ascii=False)
    except Exception as exc:
        print(f"[{script}] 写入结果文件失败：{exc}")


def run_scenarios(script, scenarios):
    selected = select_scenarios(script, scenarios)
    if os.environ.get("E2E_LIST") == "1":
        for item in selected:
            print(f"{SCENARIO_LIST_PREFIX}{script}\t{item['id']}\t{','.join(item['tags'])}\t{item['title']}")
        return 0
    result_file = os.environ.get("E2E_RESULT_FILE")
    fail_fast = os.environ.get("E2E_FAIL_FAST") == "1"
    started = time.time()
    passed, failed, durations = [], [], {}
    if not selected:
        _write_result(result_file, script, selected, passed, failed, durations, 0.0)
        print(f"[{script}] 没有匹配的场景")
        return 0
    print(f"\n[{script}] 运行 {len(selected)} 个场景：{', '.join(s['id'] for s in selected)}")
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for item in selected:
                print(f"\n▶ [{script}] {item['id']} — {item['title']}")
                t0 = time.time()
                try:
                    item["fn"](browser)
                except Exception as exc:
                    failed.append(item["id"])
                    durations[item["id"]] = round(time.time() - t0, 1)
                    print(f"✗ [{script}] {item['id']} 失败（{durations[item['id']]:.1f}s）：{exc}")
                    traceback.print_exc()
                    # 场景内可能遗留未关闭的上下文，逐个关闭避免影响后续场景
                    for ctx in list(browser.contexts):
                        try:
                            ctx.close()
                        except Exception:
                            pass
                    if fail_fast:
                        break
                else:
                    passed.append(item["id"])
                    durations[item["id"]] = round(time.time() - t0, 1)
                    print(f"✓ [{script}] {item['id']} 通过（{durations[item['id']]:.1f}s）")
        finally:
            browser.close()
    total = time.time() - started
    _write_result(result_file, script, selected, passed, failed, durations, total)
    summary = f"[{script}] 结果：通过 {len(passed)}，失败 {len(failed)}"
    if failed:
        summary += f"（失败：{', '.join(failed)}）"
    print(f"\n{summary}，用时 {total:.1f}s")
    return 1 if failed else 0


def main(script, scenarios):
    sys.exit(run_scenarios(script, scenarios))
