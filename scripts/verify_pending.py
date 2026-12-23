# 供 bench 使用：打开项目页面，让浏览器里的自动验收继续跑完，再退出。
# 用法：BASE_URL=... PROJECT_ID=... OWNER_COOKIE='owner_id=...' python3 scripts/verify_pending.py
import os
import sys
import time
from playwright.sync_api import sync_playwright

BASE = os.environ["BASE_URL"].rstrip("/")
PID = os.environ["PROJECT_ID"]
COOKIE = os.environ.get("OWNER_COOKIE", "")


def detail(page):
    return page.evaluate("async (id) => (await (await fetch(`/api/projects/${id}`)).json())", PID)


with sync_playwright() as p:
    browser = p.chromium.launch()
    context = browser.new_context(viewport={"width": 1440, "height": 900})
    if COOKIE and "=" in COOKIE:
        name, value = COOKIE.split("=", 1)
        context.add_cookies([{"name": name, "value": value, "url": BASE}])
    page = context.new_page()
    page.goto("about:blank")
    page.goto(f"{BASE}/#{PID}")
    deadline = time.time() + 240
    result = None
    while time.time() < deadline:
        page.wait_for_timeout(500)
        d = detail(page)
        runs = [r for r in d.get("runs", []) if r.get("kind") != "plan"]
        if not runs:
            continue
        run = runs[-1]
        if run["status"] != "running":
            result = (run["status"], run.get("error") or "")
            break
    browser.close()

if result is None:
    print("verify_pending: timeout", file=sys.stderr)
    sys.exit(2)
status, error = result
if status == "succeeded":
    print("verify_pending: succeeded")
    sys.exit(0)
print(f"verify_pending: failed: {error[:300]}", file=sys.stderr)
sys.exit(1)
