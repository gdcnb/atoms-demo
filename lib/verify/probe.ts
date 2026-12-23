// 注入到候选应用里的验收探针：在应用脚本之前执行，保存原生 API，
// 提供 appStorage 测试桥接，并按父页面指令执行操作与断言。
// 只用 ES5 附近语法，避免影响被验证页面本身。

export const VERIFY_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:";

const SCRIPT = `(() => {
  var errors = [];
  var modals = [];
  var parentWin = window.parent;
  var post = function (msg) { try { parentWin.postMessage(msg, "*"); } catch (e) {} };
  var errText = function (v) {
    if (v && typeof v === "object") return String(v.message || v.reason || v.name || v).slice(0, 300);
    return String(v || "未知错误").slice(0, 300);
  };
  var pushError = function (m) { if (m && errors.length < 12) errors.push(String(m).slice(0, 300)); };
  window.addEventListener("error", function (e) {
    if (e && e.message) pushError(e.message);
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    pushError(errText(e && e.reason));
  });
  var nativeAlert = window.alert;
  window.alert = function (m) { modals.push("alert:" + String(m || "").slice(0, 80)); };
  window.confirm = function (m) { modals.push("confirm:" + String(m || "").slice(0, 80)); return true; };
  window.prompt = function (m) { modals.push("prompt:" + String(m || "").slice(0, 80)); return ""; };

  // ---- appStorage：与预览相同的消息协议，由父页面提供内存存储 ----
  var pending = new Map();
  var seq = 0;
  var request = function (type, payload) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      var timer = setTimeout(function () {
        if (pending.delete(id)) reject(new Error("数据读写超时"));
      }, 6000);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      post(Object.assign({ type: type, id: id }, payload));
    });
  };
  window.appStorage = {
    get: function (key) { return request("app-storage-get", { key: key }); },
    set: function (key, value) { return request("app-storage-set", { key: key, value: value }); }
  };
  window.addEventListener("message", function (e) {
    if (e.source !== parentWin) return;
    var d = e.data;
    if (!d || typeof d !== "object") return;
    if (d.type === "app-storage-result") {
      var p = pending.get(d.id);
      if (!p) return;
      pending.delete(d.id);
      clearTimeout(p.timer);
      if (d.ok) p.resolve(d.value); else p.reject(new Error(d.error || "保存失败"));
      return;
    }
    if (d.type === "verify-command") {
      Promise.resolve().then(function () { return handle(d.command, d.payload || {}); }).then(function (result) {
        post({ type: "verify-response", id: d.id, ok: true, result: result });
      }, function (err) {
        post({ type: "verify-response", id: d.id, ok: false, error: errText(err) });
      });
    }
  });

  // ---- 可见性与元素查找 ----
  var norm = function (s) { return String(s == null ? "" : s).replace(/\\s+/g, " ").trim(); };
  var isVisible = function (el) {
    if (!el || !(el instanceof Element)) return false;
    var rects = el.getClientRects();
    var sized = false;
    for (var i = 0; i < rects.length; i++) {
      if (rects[i].width > 0 && rects[i].height > 0) { sized = true; break; }
    }
    if (!sized) return false;
    var cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    if (parseFloat(cs.opacity || "1") === 0) return false;
    return true;
  };
  var attrText = function (el, name) {
    var v = el && el.getAttribute ? el.getAttribute(name) : null;
    return v ? norm(v) : "";
  };
  var accessibleName = function (el) {
    var aria = attrText(el, "aria-label");
    if (aria) return aria;
    var labelledby = attrText(el, "aria-labelledby");
    if (labelledby) {
      var parts = labelledby.split(/\\s+/).map(function (id) {
        var n = document.getElementById(id);
        return n ? norm(n.innerText || n.textContent) : "";
      }).filter(Boolean);
      if (parts.length) return parts.join(" ");
    }
    if (el.labels && el.labels.length) {
      var labelText = Array.prototype.map.call(el.labels, function (l) { return norm(l.innerText || l.textContent); }).filter(Boolean).join(" ");
      if (labelText) return labelText;
    }
    var tag = el.tagName;
    if (tag === "INPUT") {
      var type = (el.getAttribute("type") || "").toLowerCase();
      if (type === "button" || type === "submit" || type === "reset") return norm(el.value || el.getAttribute("aria-label"));
      var ph = attrText(el, "placeholder");
      if (ph) return ph;
      return norm(el.value || "");
    }
    if (tag === "TEXTAREA") return attrText(el, "placeholder") || norm(el.value || "");
    if (tag === "SELECT") return norm(el.innerText || el.textContent);
    if (tag === "OPTION") return norm(el.innerText || el.textContent || el.value);
    return norm(el.innerText || el.textContent || "");
  };
  var ROLE_SELECTORS = {
    button: "button,[role=button],input[type=button],input[type=submit],input[type=reset]",
    link: "a[href],[role=link]",
    textbox: "input:not([type]),input[type=text],input[type=search],input[type=email],input[type=password],input[type=number],input[type=tel],input[type=url],textarea,[contenteditable=true],[role=textbox]",
    checkbox: "input[type=checkbox],[role=checkbox]",
    combobox: "select,[role=combobox]",
    option: "option,[role=option]",
    heading: "h1,h2,h3,h4,h5,h6,[role=heading]",
    listitem: "li,[role=listitem]",
    tab: "[role=tab]",
    radio: "input[type=radio],[role=radio]",
    switch: "input[type=checkbox],[role=switch]"
  };
  var ALL_POOL = "button,a,input,textarea,select,label,[role],li,h1,h2,h3,h4,h5,h6,span,div,p,td,th";
  var tagRank = function (el) {
    var tag = el.tagName;
    if (tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "A") return 0;
    if (el.getAttribute("role")) return 1;
    return 2;
  };
  var depthOf = function (el) { var d = 0; var p = el; while (p && p.parentElement) { d++; p = p.parentElement; } return d; };
  var matchesText = function (name, needle) {
    if (!needle) return true;
    var n = name.toLowerCase();
    var q = norm(needle).toLowerCase();
    return n === q || n.indexOf(q) >= 0;
  };
  var findAll = function (target) {
    target = target || {};
    var pool = [];
    if (target.testId) {
      try { pool = Array.prototype.slice.call(document.querySelectorAll('[data-testid="' + String(target.testId).replace(/"/g, '\\\\"') + '"]')); } catch (e) { pool = []; }
    } else if (target.css) {
      try { pool = Array.prototype.slice.call(document.querySelectorAll(target.css)); } catch (e) { pool = []; }
    } else {
      var selector = (target.role && ROLE_SELECTORS[target.role]) || ALL_POOL;
      try { pool = Array.prototype.slice.call(document.querySelectorAll(selector)); } catch (e) { pool = []; }
    }
    if (target.placeholder) {
      pool = pool.filter(function (el) {
        return (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && matchesText(attrText(el, "placeholder"), target.placeholder);
      });
    }
    if (target.label && !target.text) {
      pool = pool.filter(function (el) { return matchesText(accessibleName(el), target.label); });
    }
    if (target.text) {
      var exact = [];
      var partial = [];
      for (var i = 0; i < pool.length; i++) {
        var name = accessibleName(pool[i]);
        if (!name) continue;
        if (name.toLowerCase() === norm(target.text).toLowerCase()) exact.push(pool[i]);
        else if (name.toLowerCase().indexOf(norm(target.text).toLowerCase()) >= 0) partial.push(pool[i]);
      }
      pool = exact.concat(partial).sort(function (a, b) {
        var ea = accessibleName(a).toLowerCase() === norm(target.text).toLowerCase() ? 0 : 1;
        var eb = accessibleName(b).toLowerCase() === norm(target.text).toLowerCase() ? 0 : 1;
        if (ea !== eb) return ea - eb;
        if (tagRank(a) !== tagRank(b)) return tagRank(a) - tagRank(b);
        var la = accessibleName(a).length, lb = accessibleName(b).length;
        if (la !== lb) return la - lb;
        return depthOf(b) - depthOf(a);
      });
    } else if (target.role) {
      pool.sort(function (a, b) { return tagRank(a) - tagRank(b); });
    }
    pool = pool.filter(function (el, i) { return pool.indexOf(el) === i; });
    return pool;
  };
  // nth 要在“可见元素”里取第几个：单页应用常有隐藏视图里的同名按钮，
  // 如果先在全部匹配里取 nth，会选中隐藏视图里的按钮，误报“找不到”
  var findVisible = function (target) {
    var all = findAll(target).filter(isVisible);
    if (target && target.nth !== undefined) return all[target.nth] || null;
    return all[0] || null;
  };
  // 定位失败时给出匹配证据：同名按钮在隐藏视图里也会被 findAll 找到，方便分辨“应用没有”还是“定位选错”
  var matchStats = function (target) {
    var all = findAll(target);
    var visible = all.filter(isVisible);
    var parts = ["匹配 " + all.length + " 个", "可见 " + visible.length + " 个"];
    if (target && target.nth !== undefined) parts.push("nth=" + target.nth + "（在可见元素中取第 " + (target.nth + 1) + " 个）");
    return parts.join("，");
  };
  var CONTROL_SELECTOR = "button,a[href],input,textarea,select,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[role=combobox],[role=textbox]";
  var controlNames = function () {
    var els = document.querySelectorAll(CONTROL_SELECTOR);
    var out = [];
    for (var i = 0; i < els.length && out.length < 12; i++) {
      if (!isVisible(els[i])) continue;
      var name = accessibleName(els[i]);
      if (name) out.push(els[i].tagName.toLowerCase() + ":" + name.slice(0, 30));
    }
    return out;
  };
  var targetLabel = function (target) {
    target = target || {};
    return target.text || target.label || target.placeholder || target.testId || target.css || target.role || "元素";
  };
  var normKey = function (s) {
    return norm(s).toLowerCase().replace(/[\\s"'“”‘’·,，。.!！?？:：;；、（）()\\[\\]【】「」『』\\-_/\\\\]/g, "");
  };
  var lcsLen = function (a, b) {
    if (!a.length || !b.length) return 0;
    var dp = [];
    for (var i = 0; i <= b.length; i++) dp[i] = 0;
    for (var x = 1; x <= a.length; x++) {
      var prev = 0;
      for (var y = 1; y <= b.length; y++) {
        var tmp = dp[y];
        dp[y] = a.charCodeAt(x - 1) === b.charCodeAt(y - 1) ? prev + 1 : Math.max(dp[y], dp[y - 1]);
        prev = tmp;
      }
    }
    return dp[b.length];
  };
  var textSimilarity = function (q, key) {
    if (!q || !key) return 0;
    if (key === q) return 1;
    if (key.indexOf(q) >= 0) return 0.92;
    if (q.length >= 3 && key.length <= q.length + 8) {
      var l = lcsLen(q, key);
      if (l >= Math.min(3, q.length)) return (2 * l) / (q.length + key.length);
    }
    return 0;
  };
  // 定位失败时找一个“页面上明明存在”的相近可见控件/文案，仅用于人工复核高亮，不参与断言判定
  var findSimilarControl = function (target, name) {
    var q = normKey(name);
    if (!q) return null;
    var els = document.querySelectorAll(CONTROL_SELECTOR);
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < els.length; i++) {
      if (!isVisible(els[i])) continue;
      var text = accessibleName(els[i]);
      var key = normKey(text);
      if (!key || key.length > Math.max(40, q.length + 12)) continue;
      var score = textSimilarity(q, key);
      if (score > bestScore || (score === bestScore && score > 0 && best && text.length < best.text.length)) {
        best = { el: els[i], text: norm(text), control: true };
        bestScore = score;
      }
    }
    return bestScore >= 0.62 ? best : null;
  };
  var findSimilarText = function (want) {
    var q = normKey(want);
    if (!q || q.length < 2) return null;
    var els = document.querySelectorAll("p,li,div,span,button,a,label,h1,h2,h3,h4,h5,h6,td,th,strong,em,small");
    var best = null;
    var bestScore = 0;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!isVisible(el)) continue;
      var raw = norm(el.innerText || el.textContent || "");
      if (!raw || raw.length > Math.max(60, q.length * 4 + 8)) continue;
      var key = normKey(raw);
      var score = textSimilarity(q, key);
      if (score > bestScore || (score === bestScore && score > 0 && best && raw.length < best.text.length)) {
        best = { el: el, text: raw, control: false };
        bestScore = score;
      }
    }
    return bestScore >= 0.62 ? best : null;
  };
  // 目标找不到但页面上明明有同名可见控件/文字：优先怀疑定位约束或验收器问题，不直接判应用坏。
  // 操作类步骤只认同名可见控件；纯文字断言才看页面可见文字，避免页面残留文案掩盖“按钮真没实现”
  var suspectTarget = function (target, name, controlOnly) {
    if (!target || (!target.text && !target.placeholder && !target.label)) return false;
    if (findSimilarControl(target, name)) return true;
    if (controlOnly) return false;
    var q = norm(name).toLowerCase();
    return !!q && visibleText().toLowerCase().indexOf(q) >= 0;
  };
  var similarSpec = function (target, name, controlOnly) {
    var hit = findSimilarControl(target, name) || (controlOnly ? null : findSimilarText(name));
    if (hit) {
      return [{ el: hit.el, kind: "similar", ...(hit.control ? {} : { text: hit.text }), label: "页面相近" + (hit.control ? "控件" : "文案") + "「" + hit.text.slice(0, 24) + "」" }];
    }
    return [{ kind: "page", label: "未找到「" + String(name).slice(0, 24) + "」" }];
  };
  var visibleText = function () {
    var body = document.body;
    if (!body) return "";
    // body 自身被隐藏时 innerText 会退回 textContent，必须先用布局判断它是否真的渲染了
    if (!isVisible(body)) return "";
    return norm(body.innerText || "");
  };
  var hasVisibleContent = function () {
    if (!document.body) return false;
    if (visibleText().length > 0) return true;
    var els = document.querySelectorAll("canvas,svg,input,textarea,select,button,img,video,audio");
    for (var i = 0; i < els.length; i++) if (isVisible(els[i])) return true;
    return false;
  };
  // 文案高亮尽量框住文字本身（不是整行容器）；跨节点/匹配不到时回退到元素矩形
  var tightTextRect = function (el, text) {
    try {
      var target = norm(text);
      if (!target || !el) return null;
      var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
      var node;
      while ((node = walker.nextNode())) {
        var raw = node.nodeValue || "";
        var at = raw.indexOf(target);
        if (at < 0) continue;
        var range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + target.length);
        var rect = range.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) return rect;
      }
    } catch (e) {}
    return null;
  };
  // 失败瞬间的静态页面快照：保留已渲染 DOM/CSS/表单值，剔除脚本与事件，供界面红框定位
  var captureSnapshot = function (specs) {
    try {
      var clone = document.documentElement.cloneNode(true);
      var liveFields = document.querySelectorAll("input,textarea,select,option,details");
      var clonedFields = clone.querySelectorAll("input,textarea,select,option,details");
      for (var fi = 0; fi < liveFields.length && fi < clonedFields.length; fi++) {
        var live = liveFields[fi];
        var copy = clonedFields[fi];
        var tag = live.tagName;
        if (tag === "INPUT") {
          var type = (live.getAttribute("type") || "").toLowerCase();
          if (type === "checkbox" || type === "radio") {
            if (live.checked) copy.setAttribute("checked", ""); else copy.removeAttribute("checked");
          } else {
            copy.setAttribute("value", live.value == null ? "" : String(live.value));
          }
        } else if (tag === "TEXTAREA") {
          copy.textContent = live.value == null ? "" : String(live.value);
        } else if (tag === "OPTION") {
          if (live.selected) copy.setAttribute("selected", ""); else copy.removeAttribute("selected");
        } else if (tag === "DETAILS") {
          if (live.open) copy.setAttribute("open", ""); else copy.removeAttribute("open");
        }
      }
      var dropSelectors = "script,iframe,object,embed,noscript,link,[data-atoms-probe],[data-atoms-settle]";
      var drops = clone.querySelectorAll(dropSelectors);
      for (var di = 0; di < drops.length; di++) {
        if (drops[di].parentNode) drops[di].parentNode.removeChild(drops[di]);
      }
      var metas = clone.querySelectorAll("meta");
      for (var mi = 0; mi < metas.length; mi++) {
        var he = (metas[mi].getAttribute("http-equiv") || "").toLowerCase();
        if (he === "refresh" || he === "content-security-policy") {
          if (metas[mi].parentNode) metas[mi].parentNode.removeChild(metas[mi]);
        }
      }
      var all = [clone].concat(Array.prototype.slice.call(clone.querySelectorAll("*")));
      for (var ai = 0; ai < all.length; ai++) {
        var el = all[ai];
        var attrs = el.attributes;
        if (!attrs) continue;
        for (var bi = attrs.length - 1; bi >= 0; bi--) {
          var attr = attrs[bi];
          var an = attr.name.toLowerCase();
          if (an.indexOf("on") === 0 || an === "srcdoc") { el.removeAttribute(attr.name); continue; }
          if ((an === "href" || an === "src" || an === "action" || an === "xlink:href") && /^\\s*javascript:/i.test(attr.value || "")) {
            el.setAttribute(attr.name, "#");
          }
        }
      }
      var html = "<!DOCTYPE html>" + clone.outerHTML;
      if (html.length > 80000) return null;
      var sx = Math.round(window.scrollX || window.pageXOffset || 0);
      var sy = Math.round(window.scrollY || window.pageYOffset || 0);
      var vw = Math.max(320, Math.round(window.innerWidth || 1280));
      var vh = Math.max(200, Math.round(window.innerHeight || 800));
      var pageRect = { x: Math.max(0, sx), y: Math.max(0, sy), width: vw, height: vh };
      var highlights = [];
      for (var si = 0; si < specs.length && highlights.length < 8; si++) {
        var spec = specs[si] || {};
        var kind = spec.kind || "target";
        var isPage = kind === "page";
        var rect = null;
        if (!isPage && spec.el && spec.el.getBoundingClientRect && isVisible(spec.el)) {
          var r = (spec.text ? tightTextRect(spec.el, spec.text) : null) || spec.el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            rect = {
              x: Math.max(0, Math.round(r.left + sx - 4)),
              y: Math.max(0, Math.round(r.top + sy - 4)),
              width: Math.max(4, Math.round(r.width + 8)),
              height: Math.max(4, Math.round(r.height + 8)),
            };
          }
        }
        if (!rect) { rect = { x: pageRect.x, y: pageRect.y, width: pageRect.width, height: pageRect.height }; isPage = true; }
        highlights.push({
          x: Math.min(rect.x, 200000), y: Math.min(rect.y, 200000),
          width: Math.min(rect.width, 20000), height: Math.min(rect.height, 20000),
          kind: isPage ? "page" : kind,
          ...(spec.label ? { label: String(spec.label).slice(0, 80) } : {}),
          ...(spec.step ? { step: spec.step } : {}),
        });
      }
      if (!highlights.length) highlights.push({ x: pageRect.x, y: pageRect.y, width: pageRect.width, height: pageRect.height, kind: "page" });
      return {
        html: html,
        width: vw,
        height: vh,
        ...(sx ? { scrollX: sx } : {}),
        ...(sy ? { scrollY: sy } : {}),
        highlights: highlights,
      };
    } catch (e) {
      return null;
    }
  };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var poll = function (check, timeoutMs) {
    return new Promise(function (resolve) {
      var start = Date.now();
      var tick = function () {
        var r = check();
        if (r.ok || Date.now() - start >= timeoutMs) { resolve(r); return; }
        setTimeout(tick, 60);
      };
      tick();
    });
  };

  var snapshot = function () {
    var bodyText = visibleText();
    return {
      title: norm(document.title),
      visible: hasVisibleContent(),
      textLength: bodyText.length,
      textSample: bodyText.slice(0, 400),
      controls: controlNames(),
      errors: errors.slice(-5),
      modals: modals.slice(-3)
    };
  };

  var setValue = function (el, value) {
    var tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") {
      var proto = tag === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, value); else el.value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (el.isContentEditable) {
      el.focus();
      el.textContent = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }));
      return;
    }
    throw new Error("这个元素不能输入文字");
  };

  var clickElement = function (el) {
    el.scrollIntoView({ block: "center", inline: "center" });
    if (!isVisible(el)) throw new Error("元素不可见");
    if (el.disabled || el.getAttribute("aria-disabled") === "true") throw new Error("元素被禁用");
    var rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) throw new Error("元素没有可点击区域");
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    var top = document.elementFromPoint(x, y);
    if (top && !(top === el || el.contains(top) || top.contains(el))) {
      var cls = typeof top.className === "string" && top.className.trim()
        ? "." + top.className.trim().split(/\s+/).slice(0, 2).join(".")
        : "";
      var coverText = norm(top.innerText || top.textContent || "").slice(0, 20);
      var cover = top.tagName.toLowerCase() + (top.id ? "#" + top.id : "") + cls + (coverText ? "「" + coverText + "」" : "");
      var blocked = new Error("元素被「" + cover + "」遮挡，无法点击");
      blocked.code = "overlay";
      blocked.targetEl = el;
      blocked.overlayEl = top;
      throw blocked;
    }
    var opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y };
    if (window.PointerEvent) el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    if (window.PointerEvent) el.dispatchEvent(new PointerEvent("pointerup", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.click();
  };

  var runSteps = async function (steps) {
    var overall = Date.now();
    var failures = [];
    var visualSpecs = [];
    // 断言不改变页面状态：继续执行后面的断言，把同一流程里所有未通过项一次报全，
    // 避免“修完第一条才暴露第二条”导致一轮修复永远修不完
    var pushFailure = function (stepIndex, message, code, actual, specs) {
      if (failures.length >= 8) return;
      failures.push({ stepIndex: stepIndex, message: message, code: code || "assertion", actual: actual || "" });
      var chosen = specs && specs.length ? specs : [{ kind: "page", label: message }];
      for (var si = 0; si < chosen.length && visualSpecs.length < 8; si++) {
        visualSpecs.push(Object.assign({ step: stepIndex + 1 }, chosen[si]));
      }
    };
    var failureResult = function (extraErrors) {
      if (!failures.length) return null;
      var first = failures[0];
      var out = { ok: false, stepIndex: first.stepIndex, message: first.message, code: first.code };
      if (first.actual) out.actual = first.actual;
      if (failures.length > 1) {
        out.failures = failures.map(function (f) {
          return { stepIndex: f.stepIndex, message: f.message, code: f.code, actual: f.actual || undefined };
        });
      }
      if (extraErrors) out.errors = extraErrors;
      if (visualSpecs.length) {
        var visual = captureSnapshot(visualSpecs);
        if (visual) out.visual = visual;
      }
      return out;
    };
    var stopWith = function (stepIndex, message, code, actual, errs, specs) {
      pushFailure(stepIndex, message, code, actual, specs);
      return failureResult(errs);
    };
    for (var i = 0; i < steps.length; i++) {
      var step = steps[i] || {};
      var act = step.act;
      var target = step.target || {};
      var name = targetLabel(target);
      try {
        if (errors.length) {
          return stopWith(i, "操作前页面已出现报错", "app-error", "", errors.slice(-3), [{ kind: "page", label: "页面已出现脚本报错" }]);
        }
        if (act === "fill") {
          var el = await poll(function () { var e = findVisible(target); return { ok: !!e, el: e }; }, 1500);
          if (!el.ok) {
            var missFill = suspectTarget(target, name, true);
            return stopWith(i, "找不到可输入的元素「" + name + "」", missFill ? "verifier" : "target", matchStats(target) + "；页面上的控件：" + controlNames().join("、") + (missFill ? "（存在同名可见控件，疑似验收器定位误判）" : ""), null, similarSpec(target, name, true));
          }
          el.el.scrollIntoView({ block: "center" });
          el.el.focus();
          setValue(el.el, String(step.value == null ? "" : step.value));
        } else if (act === "click") {
          var hit = await poll(function () { var e = findVisible(target); return { ok: !!e, el: e }; }, 1500);
          if (!hit.ok) {
            var missClick = suspectTarget(target, name, true);
            return stopWith(i, "找不到可点击的元素「" + name + "」", missClick ? "verifier" : "target", matchStats(target) + "；页面上的控件：" + controlNames().join("、") + (missClick ? "（存在同名可见控件，疑似验收器定位误判）" : ""), null, similarSpec(target, name, true));
          }
          clickElement(hit.el);
        } else if (act === "press") {
          var pEl = target && Object.keys(target).length ? findVisible(target) : (document.activeElement || document.body);
          if (!pEl) {
            var missPress = suspectTarget(target, name, true);
            return stopWith(i, "找不到按键盘的元素「" + name + "」", missPress ? "verifier" : "target", matchStats(target), null, similarSpec(target, name, true));
          }
          pEl.focus();
          var key = String(step.key || "Enter");
          var down = new KeyboardEvent("keydown", { key: key, bubbles: true, cancelable: true });
          pEl.dispatchEvent(down);
          if (key === "Enter" && !down.defaultPrevented && pEl.form && pEl.form.requestSubmit) pEl.form.requestSubmit();
          pEl.dispatchEvent(new KeyboardEvent("keyup", { key: key, bubbles: true }));
        } else if (act === "select") {
          var sEl = await poll(function () { var e = findVisible(target); return { ok: !!e, el: e }; }, 1500);
          if (!sEl.ok) {
            var missSelect = suspectTarget(target, name, true);
            return stopWith(i, "找不到下拉框「" + name + "」", missSelect ? "verifier" : "target", matchStats(target), null, similarSpec(target, name, true));
          }
          var sel = sEl.el;
          if (sel.tagName !== "SELECT") return stopWith(i, "「" + name + "」不是下拉框", "assertion", "", null, [{ el: sel, kind: "target", label: "不是下拉框" }]);
          sel.value = String(step.value || "");
          sel.dispatchEvent(new Event("input", { bubbles: true }));
          sel.dispatchEvent(new Event("change", { bubbles: true }));
        } else if (act === "expectVisible") {
          var vis = await poll(function () { return { ok: !!findVisible(target) }; }, 2500);
          if (!vis.ok) {
            var missVis = suspectTarget(target, name);
            pushFailure(i, "没有看到「" + name + "」", missVis ? "verifier" : "target", matchStats(target) + "；页面文字：" + visibleText().slice(0, 360), similarSpec(target, name, false));
          }
        } else if (act === "expectHidden") {
          var hid = await poll(function () { return { ok: !findVisible(target) }; }, 2500);
          if (!hid.ok) {
            var still = findVisible(target);
            pushFailure(i, "「" + name + "」仍然显示", "assertion", "", still ? [{ el: still, kind: "target", label: "「" + name.slice(0, 24) + "」仍然显示" }] : [{ kind: "page", label: "「" + name.slice(0, 24) + "」仍然显示" }]);
          }
        } else if (act === "expectText") {
          var want = norm(step.contains);
          var tx = await poll(function () {
            var scope = target && Object.keys(target).length ? findVisible(target) : document.body;
            if (!scope) return { ok: false, text: "", missing: true };
            var text = norm(scope.innerText || scope.textContent || "");
            return { ok: text.indexOf(want) >= 0, text: text, missing: false };
          }, 2500);
          if (!tx.ok) {
            var missTarget = tx.missing && target && Object.keys(target).length;
            var txActual = missTarget
              ? matchStats(target) + "；页面文字：" + visibleText().slice(0, 360)
              : tx.text ? "实际看到：" + tx.text.slice(0, 360) : "页面文字：" + visibleText().slice(0, 360);
            var near = findSimilarText(want);
            var scopeEl = target && Object.keys(target).length ? findVisible(target) : null;
            var textSpecs;
            if (near) {
              textSpecs = [{ el: near.el, kind: "similar", text: near.text, label: "页面相近文案「" + near.text.slice(0, 24) + "」" }];
            } else if (scopeEl) {
              textSpecs = [{ el: scopeEl, kind: "scope", label: "该区域未出现「" + want.slice(0, 24) + "」" }];
            } else {
              textSpecs = [{ kind: "page", label: "页面未出现文字「" + want.slice(0, 24) + "」" }];
            }
            pushFailure(
              i,
              tx.missing ? "找不到断言目标「" + name + "」" : "没有看到文字「" + want + "」",
              tx.missing ? (visibleText().indexOf(want) >= 0 ? "verifier" : "target") : "assertion",
              txActual,
              textSpecs
            );
          }
        } else if (act === "expectCount") {
          var cnt = await poll(function () {
            var els = findAll(target).filter(isVisible);
            if (target.nth !== undefined) els = els.slice(target.nth, target.nth + 1);
            var n = els.length;
            var ok = true;
            if (step.equals !== undefined) ok = n === step.equals;
            if (ok && step.min !== undefined) ok = n >= step.min;
            if (ok && step.max !== undefined) ok = n <= step.max;
            return { ok: ok, n: n };
          }, 2500);
          if (!cnt.ok) {
            var expected = step.equals !== undefined ? String(step.equals) : (step.min !== undefined ? "至少 " + step.min : "") + (step.max !== undefined ? " 最多 " + step.max : "");
            var cntEls = findAll(target).filter(isVisible);
            if (target.nth !== undefined) cntEls = cntEls.slice(target.nth, target.nth + 1);
            var cntSpecs = [];
            for (var ci = 0; ci < cntEls.length && ci < 3; ci++) {
              cntSpecs.push({ el: cntEls[ci], kind: "target", label: "匹配到「" + name.slice(0, 24) + "」" });
            }
            if (!cntSpecs.length) cntSpecs = [{ kind: "page", label: "未匹配到「" + name.slice(0, 24) + "」" }];
            pushFailure(i, "「" + name + "」数量不对，期望 " + expected + "，实际 " + cnt.n, "assertion", "", cntSpecs);
          }
        } else {
          return stopWith(i, "不支持的验收步骤：" + act, "assertion", "", null, [{ kind: "page", label: "不支持的验收步骤" }]);
        }
        await sleep(40);
        if (errors.length) {
          return stopWith(i, "操作后页面出现报错", "app-error", "", errors.slice(-3), [{ kind: "page", label: "操作后页面出现报错" }]);
        }
        if (Date.now() - overall > 20000) return stopWith(i, "验收步骤执行超时", "timeout", "", null, [{ kind: "page", label: "验收步骤执行超时" }]);
      } catch (err) {
        var errSpecs;
        if (err && err.overlayEl) {
          errSpecs = [
            { el: err.targetEl, kind: "target", label: "被遮挡的目标" },
            { el: err.overlayEl, kind: "overlay", label: "遮挡元素" },
          ];
        } else if (err && err.targetEl) {
          errSpecs = [{ el: err.targetEl, kind: "target", label: errText(err) }];
        } else {
          errSpecs = [{ kind: "page", label: errText(err) }];
        }
        return stopWith(i, errText(err), (err && err.code) || "unknown", "", errors.slice(-3), errSpecs);
      }
    }
    if (failures.length) return failureResult();
    await sleep(120);
    if (errors.length) {
      pushFailure(steps.length - 1, "操作结束后页面出现报错", "app-error", "", [{ kind: "page", label: "操作结束后页面出现报错" }]);
      return failureResult(errors.slice(-3));
    }
    return { ok: true, steps: steps.length };
  };

  var handle = async function (command, payload) {
    if (command === "snapshot") return snapshot();
    if (command === "run") return runSteps(payload.steps || []);
    if (command === "capture") {
      return captureSnapshot([{ kind: "page", label: (payload && payload.label) ? String(payload.label).slice(0, 80) : "验收未通过" }]);
    }
    if (command === "ping") return { pong: true };
    throw new Error("未知验收指令");
  };

  post({ type: "verify-probe-ready" });
})();`;

export function withVerifyRuntime(html: string) {
  // 隐藏/离屏 iframe 的 CSS 动画可能被暂停或延迟，元素会停在 opacity:0；验收时把动画/过渡归零，保证检查的是最终状态
  const settleCss = "*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;transition-duration:0s!important;transition-delay:0s!important;scroll-behavior:auto!important}";
  const inject = `<meta http-equiv="Content-Security-Policy" content="${VERIFY_CSP}"><style data-atoms-settle>${settleCss}</style><script data-atoms-probe>${SCRIPT}</script>`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => head + inject) : inject + html;
}
