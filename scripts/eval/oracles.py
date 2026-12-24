"""Independent browser oracles for the repair evaluation cases.

The oracles intentionally do not use the product's verification flows or LLM
reports. They evaluate the raw candidate HTML in a clean browser context with
an isolated window.appStorage shim backed by localStorage (so reload checks
work) and return a deterministic pass/fail + failure reason.
"""

from __future__ import annotations

import json
import re
import time

ORACLE_URL = "http://127.0.0.1:38999/__atoms_oracle_app"

_STORAGE_SHIM = """<script>
(function () {
  var KEY = "__atoms_eval_app_storage__";
  function read() {
    try {
      var raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }
  window.appStorage = {
    async get(key) {
      var data = read();
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    async set(key, value) {
      var data = read();
      data[key] = value;
      try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) {}
    }
  };
})();
</script>"""

_VISIBLE_HELPER = r"""
function checkTextNodeVisible(el, node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 1 && r.height > 1);
  if (!rects.length) return { ok: false, reason: "文字没有可绘制矩形" };
  for (const rect of rects) {
    for (const fx of [0.1, 0.5, 0.9]) {
      for (const fy of [0.25, 0.75]) {
        const x = rect.left + rect.width * fx;
        const y = rect.top + rect.height * fy;
        if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) {
          return { ok: false, reason: "文字超出可视区域" };
        }
        const top = document.elementFromPoint(x, y);
        if (!top) return { ok: false, reason: "文字位置没有可命中的内容（可能被裁切）" };
        if (top === document.body || top === document.documentElement) {
          return { ok: false, reason: "文字位置被裁切或未绘制" };
        }
        const belongs = top === el || el.contains(top) || top.contains(el);
        if (!belongs) {
          const cover = (top.className && typeof top.className === "string"
            ? "." + top.className.split(/\s+/)[0]
            : top.tagName.toLowerCase());
          return { ok: false, reason: "文字被其他元素覆盖（" + cover + "）" };
        }
      }
    }
  }
  return { ok: true };
}
function makeAllPointerEventsAuto() {
  // 只改变真正可见元素的命中测试，避免 pointer-events:none 干扰视觉判定；
  // 不触碰 opacity:0 / display:none 的隐藏弹层（否则会把它错误地变成遮挡物）。
  for (const el of document.querySelectorAll("*")) {
    if (typeof el.checkVisibility === "function") {
      try {
        if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      } catch (e) {}
    }
    el.style.setProperty("pointer-events", "auto", "important");
  }
}
"""


def _inject_storage_shim(html: str, preload=None) -> str:
    scripts = ""
    if preload is not None:
        payload = json.dumps(preload, ensure_ascii=False).replace("</", "<\\/")
        scripts += (
            "<script>try{localStorage.setItem('__atoms_eval_app_storage__',"
            + json.dumps(payload)
            + ");}catch(e){}</script>"
        )
    scripts += _STORAGE_SHIM
    head = re.search(r"<head\b[^>]*>", html, re.I)
    if head:
        return html[: head.end()] + scripts + html[head.end():]
    html_tag = re.search(r"<html\b[^>]*>", html, re.I)
    if html_tag:
        return html[: html_tag.end()] + scripts + html[html_tag.end():]
    return scripts + html


def _new_page(browser, html: str, preload=None, viewport=None):
    viewport = viewport or {"width": 1280, "height": 900}
    context = browser.new_context(viewport=viewport)
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda err: errors.append(str(err)))

    body = _inject_storage_shim(html, preload)
    body_plain = _inject_storage_shim(html, None)
    first_load = [True]

    def handle(route):
        # 预置存储只在首次加载写入；reload 继续用同一份 localStorage，才能验证真实持久化。
        payload = body if first_load[0] else body_plain
        first_load[0] = False
        route.fulfill(status=200, content_type="text/html; charset=utf-8", body=payload)

    page.route("**/__atoms_oracle_app", handle)
    try:
        page.goto(ORACLE_URL, wait_until="load", timeout=15000)
    except Exception as error:  # noqa: BLE001 - surface as oracle failure
        errors.append(f"加载页面失败: {error}")
    return context, page, errors


def _wait_for_body_text(page, text: str, timeout_ms: int = 5000) -> bool:
    try:
        page.wait_for_function(
            "(t) => !!document.body && (document.body.innerText || '').includes(t)",
            arg=text,
            timeout=timeout_ms,
        )
        return True
    except Exception:
        return False


def _texts_visible(browser, html: str, spec: dict, errors: list[str]):
    context, page, load_errors = _new_page(browser, html, spec.get("preloadStorage"))
    errors.extend(load_errors)
    try:
        selector = spec["selector"]
        texts = spec["texts"]
        try:
            page.wait_for_function(
                "({sel, n}) => document.querySelectorAll(sel).length >= n",
                arg={"sel": selector, "n": len(texts)},
                timeout=3000,
            )
        except Exception:
            pass
        page.wait_for_timeout(200)
        result = page.evaluate(
            """({ selector, texts }) => {
              """ + _VISIBLE_HELPER + """
              makeAllPointerEventsAuto();
              const failures = [];
              const candidates = Array.from(document.querySelectorAll(selector));
              function findElement(text) {
                return candidates.find((el) => (el.textContent || "").trim() === text)
                  || candidates.find((el) => (el.textContent || "").trim().includes(text))
                  || null;
              }
              function checkElement(el, text) {
                if (typeof el.checkVisibility === "function") {
                  try {
                    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
                      return { ok: false, reason: "元素或祖先不可见（display/visibility/opacity）" };
                    }
                  } catch (e) {}
                }
                // 不调用 el.scrollIntoView：overflow:hidden 容器可被程序滚动，
                // 会把本应被裁切的子元素滚进可视区，造成误判；评测页面均按桌面视口设计且完整可见。
                const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                let node = null;
                let current;
                while ((current = walker.nextNode())) {
                  if ((current.textContent || "").trim().includes(text)) {
                    node = current;
                    break;
                  }
                }
                if (!node) return { ok: false, reason: "元素内找不到对应文字节点" };
                return checkTextNodeVisible(el, node);
              }
              for (const text of texts) {
                const el = findElement(text);
                if (!el) {
                  failures.push({ text, reason: "找不到匹配的元素" });
                  continue;
                }
                const checked = checkElement(el, text);
                if (!checked.ok) failures.push({ text, reason: checked.reason });
              }
              return { ok: failures.length === 0, failures };
            }""",
            {"selector": selector, "texts": texts},
        )
        if result["ok"]:
            return {"ok": True, "reason": "", "details": {"visible": texts}}
        failure_text = "；".join(f"{f['text']}: {f['reason']}" for f in result["failures"])
        return {"ok": False, "reason": f"并非所有目标文字都可见：{failure_text}", "details": result}
    except Exception as error:  # noqa: BLE001
        return {"ok": False, "reason": f"可见性检查异常: {error}"}
    finally:
        context.close()


def _elements_visible(browser, html: str, spec: dict, errors: list[str]):
    context, page, load_errors = _new_page(browser, html, spec.get("preloadStorage"))
    errors.extend(load_errors)
    try:
        selector = spec["selector"]
        min_count = int(spec.get("minCount", 1))
        try:
            page.wait_for_function(
                "({sel, n}) => document.querySelectorAll(sel).length >= n",
                arg={"sel": selector, "n": min_count},
                timeout=3000,
            )
        except Exception:
            pass
        page.wait_for_timeout(200)
        result = page.evaluate(
            """({ selector, minCount }) => {
              """ + _VISIBLE_HELPER + """
              makeAllPointerEventsAuto();
              const els = Array.from(document.querySelectorAll(selector));
              const failures = [];
              if (els.length < minCount) {
                return { ok: false, failures: [{ text: selector, reason: "只找到 " + els.length + " 个元素，期望至少 " + minCount + " 个" }] };
              }
              for (let i = 0; i < els.length; i++) {
                const el = els[i];
                const text = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();
                if (typeof el.checkVisibility === "function") {
                  try {
                    if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
                      failures.push({ text: text || ("#" + i), reason: "元素或祖先不可见（display/visibility/opacity）" });
                      continue;
                    }
                  } catch (e) {}
                }
                const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
                let node = null;
                let current;
                while ((current = walker.nextNode())) {
                  if ((current.textContent || "").trim()) { node = current; break; }
                }
                if (!node) {
                  failures.push({ text: text || ("#" + i), reason: "元素内没有可见文字" });
                  continue;
                }
                const checked = checkTextNodeVisible(el, node);
                if (!checked.ok) failures.push({ text: text || ("#" + i), reason: checked.reason });
              }
              return { ok: failures.length === 0, failures };
            }""",
            {"selector": selector, "minCount": min_count},
        )
        if result["ok"]:
            return {"ok": True, "reason": "", "details": {"selector": selector, "minCount": min_count}}
        failure_text = "；".join(f"{f['text']}: {f['reason']}" for f in result["failures"][:6])
        return {"ok": False, "reason": f"并非所有目标元素都完整可见：{failure_text}", "details": result}
    except Exception as error:  # noqa: BLE001
        return {"ok": False, "reason": f"可见性检查异常: {error}"}
    finally:
        context.close()


def _actions(browser, html: str, spec: dict, errors: list[str]):
    context, page, load_errors = _new_page(browser, html, spec.get("preloadStorage"), spec.get("viewport"))
    errors.extend(load_errors)
    try:
        for index, step in enumerate(spec.get("steps") or []):
            act = step.get("act")
            timeout = int(step.get("timeout", 5000))
            if act == "fill":
                page.wait_for_selector(step["selector"], state="visible", timeout=timeout)
                page.fill(step["selector"], str(step.get("value", "")))
            elif act == "click":
                page.click(step["selector"], timeout=timeout)
            elif act == "type":
                page.click(step["selector"], timeout=timeout)
                page.keyboard.type(str(step.get("value", "")), delay=int(step.get("delay", 25)))
            elif act == "press":
                page.keyboard.press(step["key"])
            elif act == "expectText":
                if not _wait_for_body_text(page, str(step["text"]), timeout):
                    return {
                        "ok": False,
                        "reason": f"第 {index + 1} 步未通过：页面没有出现文字「{step['text']}」",
                        "details": {"step": step, "pageErrors": list(load_errors)},
                    }
            elif act == "expectVisible":
                page.wait_for_selector(step["selector"], state="visible", timeout=timeout)
            elif act == "expectHidden":
                page.wait_for_selector(step["selector"], state="hidden", timeout=timeout)
            elif act == "expectValue":
                deadline = time.time() + timeout / 1000
                actual = ""
                while time.time() < deadline:
                    actual = page.locator(step["selector"]).input_value(timeout=1000)
                    if str(step["expected"]) in actual:
                        break
                    page.wait_for_timeout(100)
                if str(step["expected"]) not in actual:
                    return {
                        "ok": False,
                        "reason": f"第 {index + 1} 步未通过：输入框值为「{actual}」，不包含「{step['expected']}」",
                        "details": {"step": step, "pageErrors": list(load_errors)},
                    }
            elif act == "reload":
                page.reload(wait_until="load", timeout=10000)
                page.wait_for_timeout(int(step.get("wait", 300)))
            elif act == "wait":
                page.wait_for_timeout(int(step.get("ms", 300)))
            elif act == "assertNoErrors":
                if load_errors:
                    return {
                        "ok": False,
                        "reason": f"页面出现未捕获错误：{load_errors[0]}",
                        "details": {"pageErrors": list(load_errors)},
                    }
            else:
                return {"ok": False, "reason": f"未知的 action: {act}"}
        if spec.get("requireNoErrors") and load_errors:
            return {
                "ok": False,
                "reason": f"页面有未捕获错误：{load_errors[0]}",
                "details": {"pageErrors": list(load_errors)},
            }
        return {"ok": True, "reason": "", "details": {"steps": len(spec.get("steps") or [])}}
    except Exception as error:  # noqa: BLE001
        return {"ok": False, "reason": f"交互检查未通过: {error}", "details": {"pageErrors": list(load_errors)}}
    finally:
        context.close()


def _interaction_adds_text(browser, html: str, spec: dict, errors: list[str]):
    context, page, load_errors = _new_page(browser, html, spec.get("preloadStorage"))
    errors.extend(load_errors)
    try:
        page.wait_for_selector(spec["fillSelector"], timeout=4000)
        page.fill(spec["fillSelector"], spec["value"])
        page.click(spec["clickSelector"], timeout=4000)
        if not _wait_for_body_text(page, spec["expectText"], 5000):
            return {
                "ok": False,
                "reason": f"点击后页面没有出现文字「{spec['expectText']}」",
                "details": {"pageErrors": load_errors},
            }
        if spec.get("reload"):
            page.reload(wait_until="load", timeout=10000)
            page.wait_for_timeout(300)
            if not _wait_for_body_text(page, spec["expectText"], 5000):
                return {
                    "ok": False,
                    "reason": f"刷新后文字「{spec['expectText']}」消失（数据未持久化）",
                    "details": {"pageErrors": load_errors},
                }
        if spec.get("requireNoErrors") and load_errors:
            return {
                "ok": False,
                "reason": f"页面有未捕获错误：{load_errors[0]}",
                "details": {"pageErrors": load_errors},
            }
        return {"ok": True, "reason": "", "details": {"expectText": spec["expectText"], "reloaded": bool(spec.get("reload"))}}
    except Exception as error:  # noqa: BLE001
        return {"ok": False, "reason": f"交互检查未通过: {error}", "details": {"pageErrors": load_errors}}
    finally:
        context.close()


def _element_text_contains(browser, html: str, spec: dict, errors: list[str]):
    context, page, load_errors = _new_page(browser, html, spec.get("preloadStorage"))
    errors.extend(load_errors)
    try:
        page.wait_for_selector(spec["selector"], timeout=4000)
        expected = spec["expected"]
        deadline = time.time() + 4
        actual = ""
        while time.time() < deadline:
            actual = page.locator(spec["selector"]).inner_text(timeout=1000)
            if expected in actual:
                break
            page.wait_for_timeout(100)
        if expected not in actual:
            return {
                "ok": False,
                "reason": f"「{spec['selector']}」显示「{actual.strip()}」，不包含期望的「{expected}」",
                "details": {"actual": actual.strip()},
            }
        if spec.get("requireNoErrors") and load_errors:
            return {
                "ok": False,
                "reason": f"页面有未捕获错误：{load_errors[0]}",
                "details": {"pageErrors": load_errors},
            }
        return {"ok": True, "reason": "", "details": {"actual": actual.strip()}}
    except Exception as error:  # noqa: BLE001
        return {"ok": False, "reason": f"内容检查未通过: {error}", "details": {"pageErrors": load_errors}}
    finally:
        context.close()


def evaluate_oracle(browser, html: str, spec: dict) -> dict:
    """Evaluate one case oracle against raw HTML; never raises."""
    page_errors: list[str] = []
    kind = spec.get("type")
    if kind == "texts_visible":
        result = _texts_visible(browser, html, spec, page_errors)
    elif kind == "elements_visible":
        result = _elements_visible(browser, html, spec, page_errors)
    elif kind == "actions":
        result = _actions(browser, html, spec, page_errors)
    elif kind == "interaction_adds_text":
        result = _interaction_adds_text(browser, html, spec, page_errors)
    elif kind == "element_text_contains":
        result = _element_text_contains(browser, html, spec, page_errors)
    else:
        result = {"ok": False, "reason": f"未知的 oracle 类型: {kind}"}
    if page_errors and "pageErrors" not in result.get("details", {}):
        result.setdefault("details", {})["pageErrors"] = page_errors
    return result
