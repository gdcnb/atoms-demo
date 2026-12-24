# 验收探针的快速回归测试：不依赖 Next 构建/应用服务，直接用 Playwright 加载 fixture HTML，
# 通过探针协议执行流程步骤。用法：python3 scripts/e2e/probe_fixture.py
import subprocess
import sys
import time
import traceback
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
NODE = ["node", "--no-warnings", str(ROOT / "scripts/e2e/probe_html.mjs")]

PARENT_DOC = """<!doctype html><html><body>
<iframe id="f" sandbox="allow-scripts allow-forms allow-modals" style="width:1280px;height:800px"></iframe>
<script>
window.__replies = [];
window.__store = {};
window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || typeof d !== 'object') return;
  if (d.type === 'app-storage-get') {
    e.source.postMessage({ type: 'app-storage-result', id: d.id, ok: true, value: Object.prototype.hasOwnProperty.call(window.__store, d.key) ? window.__store[d.key] : null }, '*');
  } else if (d.type === 'app-storage-set') {
    window.__store[d.key] = d.value;
    e.source.postMessage({ type: 'app-storage-result', id: d.id, ok: true, value: null }, '*');
  } else if (d.type === 'verify-response') {
    window.__replies.push(d);
  }
});
</script></body></html>"""

FORM_HTML = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>活动报名</title></head><body>
<div class="wrap">
<h1>活动报名</h1>
<div class="field"><label for="name">姓名<span>*</span></label><input id="name" placeholder="请输入您的姓名"></div>
<div class="field"><label for="phone">手机号<span>*</span></label><input id="phone" placeholder="请输入 11 位手机号"></div>
<div class="field"><label for="activity">报名项目<span>*</span></label>
<select id="activity"><option value="">请选择</option><option value="全程徒步（10km）">全程徒步（10km）</option><option value="休闲路线（5km）">休闲路线（5km）</option></select></div>
<button id="submitBtn" type="button">提交报名</button>
<div id="result"></div>
<script>
document.getElementById("submitBtn").onclick = function () {
  document.getElementById("result").textContent = "报名成功：" + document.getElementById("name").value + "/" + document.getElementById("phone").value + "/" + document.getElementById("activity").value;
};
</script>
</div></body></html>"""

ARIA_HTML = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>aria 标签</title></head><body>
<div class="wrap">
<span id="phoneLabel">手机号</span>
<input id="phone" aria-labelledby="phoneLabel">
<select id="activity" aria-label="报名项目"><option value="">请选择</option><option value="A">方案A</option><option value="B">方案B</option></select>
<button id="go" type="button">保存</button>
<div id="out"></div>
<script>
document.getElementById("go").onclick = function () {
  document.getElementById("out").textContent = document.getElementById("phone").value + "|" + document.getElementById("activity").value;
};
</script>
</div></body></html>"""

HIDDEN_SELECT_HTML = """<!DOCTYPE html><html><head><meta charset="utf-8"><title>隐藏下拉框</title></head><body>
<div class="wrap">
<h1>报名</h1>
<div class="field"><label for="activity">报名项目</label><select id="activity" style="display:none"><option>徒步</option></select></div>
</div></body></html>"""


def overflow_html(fixed=False):
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>按钮溢出</title>
<style>
*{{box-sizing:border-box}}
.btn{{padding:7px 12px;font-size:13px;border:1px solid #f0b3b3;border-radius:8px;background:#fff;color:#d92b2b}}
.qty{{display:flex;align-items:center;gap:6px}}
.qty button{{width:26px;height:26px;border:1px solid #cfd8e3;border-radius:6px;padding:7px 12px;font-size:13px;line-height:1}}
{' .qty .btn.danger { width: auto; height: auto; }' if fixed else ''}
</style></head><body>
<div class="qty"><button type="button">-</button><span>1</span><button type="button">+</button><button type="button" class="btn danger">删除</button></div>
</body></html>"""


def inject(html):
    result = subprocess.run(NODE, input=html, capture_output=True, text=True, cwd=ROOT, check=True)
    return result.stdout


def run_steps(browser, html, steps):
    injected = inject(html)
    ctx = browser.new_context(viewport={"width": 1280, "height": 800})
    page = ctx.new_page()
    try:
        page.set_content(PARENT_DOC)
        page.evaluate("(h) => { document.getElementById('f').srcdoc = h; }", injected)
        page.wait_for_timeout(300)
        page.evaluate("window.__replies = []")
        page.evaluate(
            "(steps) => document.getElementById('f').contentWindow.postMessage({ type: 'verify-command', id: 't1', command: 'run', payload: { steps } }, '*')",
            steps,
        )
        page.wait_for_function("window.__replies.length > 0", timeout=15000)
        reply = page.evaluate("window.__replies[0]")
        assert reply.get("ok") is True, reply
        return reply["result"]
    finally:
        ctx.close()


def test_label_fill_and_select(browser):
    result = run_steps(browser, FORM_HTML, [
        {"act": "fill", "desc": "在姓名输入框输入姓名", "target": {"label": "姓名"}, "value": "张三"},
        {"act": "fill", "desc": "在手机号输入框输入手机号", "target": {"label": "手机号"}, "value": "13800138000"},
        {"act": "select", "desc": "选择报名项目", "target": {"label": "报名项目"}, "value": "全程徒步（10km）"},
        {"act": "click", "desc": "点击提交报名按钮", "target": {"text": "提交报名", "role": "button"}},
        {"act": "expectText", "desc": "看到报名成功结果", "contains": "报名成功：张三/13800138000/全程徒步（10km）"},
        {"act": "expectVisible", "desc": "看到报名项目下拉框", "target": {"label": "报名项目"}},
        {"act": "expectVisible", "desc": "看到手机号输入框", "target": {"label": "手机号"}},
        {"act": "expectValue", "desc": "姓名输入框保留张三", "target": {"label": "姓名"}, "contains": "张三"},
    ])
    assert result.get("ok") is True, result


def test_aria_label_and_option_text(browser):
    result = run_steps(browser, ARIA_HTML, [
        {"act": "fill", "desc": "输入手机号", "target": {"label": "手机号"}, "value": "13900000000"},
        {"act": "select", "desc": "选择方案B（按可见文字匹配选项）", "target": {"label": "报名项目"}, "value": "方案B"},
        {"act": "click", "desc": "点击保存按钮", "target": {"text": "保存", "role": "button"}},
        {"act": "expectText", "desc": "看到保存结果", "contains": "13900000000|B"},
        {"act": "expectVisible", "desc": "看到报名项目下拉框", "target": {"label": "报名项目"}},
    ])
    assert result.get("ok") is True, result


def test_hidden_select_not_masked_by_wrapper(browser):
    result = run_steps(browser, HIDDEN_SELECT_HTML, [
        {"act": "expectVisible", "desc": "看到报名项目下拉框", "target": {"label": "报名项目"}},
    ])
    assert result.get("ok") is False, f"下拉框隐藏时不应被外层容器掩盖为通过: {result}"
    assert result.get("code") in ("target", "verifier"), result


def test_select_type_mismatch_is_verifier(browser):
    result = run_steps(browser, FORM_HTML, [
        {"act": "select", "desc": "选择姓名", "target": {"label": "姓名"}, "value": "张三"},
    ])
    assert result.get("ok") is False, result
    assert result.get("code") == "verifier", result
    assert "不是下拉框" in result.get("message", ""), result
    assert "匹配 " in result.get("actual", ""), result


def test_fill_type_mismatch_is_verifier(browser):
    result = run_steps(browser, FORM_HTML, [
        {"act": "fill", "desc": "在报名项目下拉框输入", "target": {"label": "报名项目"}, "value": "x"},
    ])
    assert result.get("ok") is False, result
    assert result.get("code") == "verifier", result
    assert "不能输入文字" in result.get("message", ""), result
    assert "匹配 " in result.get("actual", ""), result


def test_no_overflow_detects_overflow(browser):
    steps = [{"act": "expectNoOverflow", "desc": "删除按钮文字不超出边框", "target": {"css": ".qty .btn.danger"}}]
    failed = run_steps(browser, overflow_html(False), steps)
    assert failed.get("ok") is False, failed
    assert failed.get("code") == "assertion", failed
    assert "超出边界" in failed.get("message", ""), failed
    passed = run_steps(browser, overflow_html(True), steps)
    assert passed.get("ok") is True, passed


TESTS = [
    ("no-overflow-assertion", test_no_overflow_detects_overflow),
    ("label-fill-and-select", test_label_fill_and_select),
    ("aria-label-and-option-text", test_aria_label_and_option_text),
    ("hidden-select-not-masked-by-wrapper", test_hidden_select_not_masked_by_wrapper),
    ("select-type-mismatch-is-verifier", test_select_type_mismatch_is_verifier),
    ("fill-type-mismatch-is-verifier", test_fill_type_mismatch_is_verifier),
]


def main():
    selected = TESTS
    grep = (sys.argv[1] if len(sys.argv) > 1 else "").strip().lower()
    if grep:
        selected = [item for item in TESTS if grep in item[0].lower()]
    failed = 0
    started = time.time()
    with sync_playwright() as p:
        browser = p.chromium.launch()
        try:
            for name, fn in selected:
                t0 = time.time()
                try:
                    fn(browser)
                except Exception as exc:
                    failed += 1
                    print(f"✗ {name}（{time.time() - t0:.1f}s）：{exc}")
                    traceback.print_exc()
                else:
                    print(f"✓ {name}（{time.time() - t0:.1f}s）")
        finally:
            browser.close()
    print(f"probe fixture：通过 {len(selected) - failed}，失败 {failed}，用时 {time.time() - started:.1f}s")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
